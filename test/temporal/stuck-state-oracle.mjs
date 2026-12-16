import {deliveryCancelledBeforeStart,deliveryState} from '../../src/delivery-start.ts';
import {isGoAhead} from '../../src/planning.ts';
import {repeatedAnswerLimit,repeatedPlanningRounds} from '../../src/intake-workflow.ts';

/*
 * The stuck-state oracle (#907): properties every owner-visible state keeps, whatever sequence of actions led to it.
 *
 * 15 of the first 38 public bug reports were stuck states: a goal or hold with no working way out for whoever held it
 * (#37, #38, #45, #56, #57, #58, #61, #63, #64 among them). Each fix added a replay of its own steps, but nothing checked
 * the general property, so the next stuck state reached the owner first. The day-in-the-life test runs this oracle after
 * every step it takes.
 *
 * Every rule names the public issues it would have caught. A rule reads only what the owner and the superagent read:
 * the dashboard snapshot, the store the CLI reports from, and the superagent's event queue.
 */

const ended=new Set(['delivered','finished','stopped']);
const stalledSteps=new Set(['Delivery admission stalled','Delivery never started','Delivery start unconfirmed']);
// Each goal once; the Needs you copy carries the needs.
const goalsOf=view=>[...new Map([...view.history,...view.drafts,...view.running,...view.needsYou].map(goal=>[goal.id,goal])).values()];
const describe=goal=>`${goal.id} (${goal.title}; ${goal.state}: ${goal.step})`;

/** The latest request of each continuation chain, as the CLI and the dashboard show it. */
function currentIntakes(store){
  const intakes=store.intakes();
  const continued=new Set(intakes.flatMap(intake=>intake.continuationOf?[intake.continuationOf]:[]));
  return intakes.filter(intake=>!continued.has(intake.id)&&!intake.dashboardDismissedAt);
}

/**
 * Returns one line per violated property; an empty list means nobody is stuck. `view` is a fresh dashboard snapshot,
 * `events` the superagent queue's snapshot at the same time. `settling` names goals the scenario still treats as moving
 * (a planning turn or a start it has just issued), so a transient state is not reported before it could settle. `now` and
 * `checksStartingMs` bound the one rule that reads time.
 */
export function stuckStates({view,store,events,settling=new Set(),now=Date.now(),checksStartingMs=10*60_000}){
  const problems=[];
  const goals=goalsOf(view),byId=new Map(goals.map(goal=>[goal.id,goal]));
  const terminal=id=>{const goal=byId.get(id);return !!goal&&(ended.has(goal.state)||!!goal.result);};

  for(const goal of goals){
    if(settling.has(goal.id))continue;
    // The owner cannot tell what the goal does (dashboard readback failed).
    if(goal.state==='unknown')problems.push(`unknown state: the dashboard cannot say what ${describe(goal)} does`);
    // #64: a start that was approved but never became work. The store rule below names the request; this one catches a
    // stall the dashboard derives from Temporal alone.
    if(stalledSteps.has(goal.step)&&!store.intakes().some(intake=>intake.id===goal.id))problems.push(`silent stall (#64): ${describe(goal)}`);
    // Live run: a power-off killed a role mid-turn and the goal ended Blocked "ended interrupted ... without a result", with no hold.
    // A role whose process vanished runs again or holds for the owner; it never ends the goal.
    if(!goal.needsYou&&!goal.needs?.length&&!goal.need&&['blocked','stopped'].includes(goal.state)&&
      /ended interrupted|(?:Developer|Verifier) ended without a result twice/i.test(`${goal.reason??''} ${goal.headline??''}`))
      problems.push(`ended Blocked by an interrupted role with no hold (live run): ${describe(goal)}`);
    // Live run: a power-off killed the check that was starting and the goal stayed at "Checks starting" for good. The step is a moment between
    // the passed review and the first check's own event; a check that did not report within ten minutes was lost with its process.
    if(goal.state==='running'&&goal.step==='Checks starting'&&Number.isFinite(Date.parse(goal.since))&&now-Date.parse(goal.since)>checksStartingMs)
      problems.push(`stuck at Checks starting (live run): ${describe(goal)} since ${goal.since}`);
    // #38: a goal listed under Needs you with nothing left to answer.
    const needs=goal.needs??(goal.need?[goal.need]:[]),open=needs.filter(need=>!need.answered);
    // An answer the worker has not acknowledged yet still holds the goal under Needs you, briefly.
    if(goal.needsYou&&!open.length&&!needs.some(need=>need.attention))problems.push(`needs you with no open question (#38): ${describe(goal)}`);
    // #37, #45, #56, #61, #63: a need whose only ways out are rare (Dismiss, Discard) or none at all. A provider limit
    // or an external wait resumes by itself, so it may offer nothing.
    for(const need of open){
      if(need.kind==='external-wait'||need.deferred)continue;
      if(!need.suggestions.some(suggestion=>!suggestion.rare))
        problems.push(`no way out (#45, #61, #63): ${describe(goal)} needs "${need.summary}" but offers ${
          need.suggestions.length?need.suggestions.map(item=>item.label).join(', ')+' only':'nothing'}`);
    }
  }

  const projects=new Map(store.projects().map(project=>[project.id,project]));
  for(const intake of currentIntakes(store)){
    if(settling.has(intake.id))continue;
    const state=deliveryState(intake,projects.get(intake.project));
    // #64: the start was approved and recorded, but the admission never reached Temporal.
    if(state.kind==='never-started'||state.kind==='queued'&&state.stalled)
      problems.push(`delivery start ${state.kind==='queued'?'stalled in admission':'never confirmed'} (#64): ${intake.id}`);
    if(state.kind==='ended'&&state.failure&&state.failure!==deliveryCancelledBeforeStart)
      problems.push(`delivery start failed (#64): ${intake.id}: ${state.failure}`);
    // #58/#64: a plan waiting on a goal that already ended keeps waiting. A dependency that left the dashboard counts by its own
    // request's state.
    const dependency=state.kind==='waiting'&&store.intakes().filter(item=>item.id===state.goal||item.continuationOf===state.goal).at(-1);
    if(state.kind==='waiting'&&(terminal(state.goal)||dependency&&dependency.dashboardDismissedAt&&
      deliveryState(dependency,projects.get(dependency.project)).kind==='ended'))
      problems.push(`waits on a goal that already ended (#58, #64): ${intake.id} waits on ${state.goal}`);
    // Live run (round 4): plans that wait on each other, directly or through more goals, never start. Reported once, by the smallest ID.
    const chain=[intake.id];
    for(let next=intake.startWait?.goal;next&&!chain.includes(next);next=store.intakes().find(item=>item.id===chain.at(-1))?.startWait?.goal)chain.push(next);
    const back=store.intakes().find(item=>item.id===chain.at(-1))?.startWait?.goal;
    if(intake.startWait&&back===intake.id&&chain.every(id=>id>=intake.id))problems.push(`waits in a loop (live run): ${[...chain,intake.id].join(' -> ')}`);
    // Live run: the same answer given again and again to the same question. At the limit the question goes to the owner; more is a loop.
    if(repeatedPlanningRounds(intake)>repeatedAnswerLimit)problems.push(`planning loop (live run): ${intake.id} got the same answer ${repeatedPlanningRounds(intake)} times to the same question`);
    // Live run 3: a settled plan nobody started and nobody is asked about (the reply called nothing pending), or a go answer
    // that opened no planning turn and no admission. Both leave "Delivery not started yet" with no hold.
    const last=intake.messages.at(-1);
    if(!intake.pending&&!intake.temporalAdmission&&!intake.dashboardDismissedAt&&!intake.deliveryStartFailure&&!intake.startWait&&!intake.caseHold&&
      !intake.native&&!intake.job&&!intake.jobs?.length&&!intake.continuedDependantsOf&&!intake.lastError){
      if(intake.ready&&!intake.start&&last?.role==='assistant'&&last.ownerPending===false&&intake.brief?.acceptance?.length)
        problems.push(`settled plan with no go and no hold (live run 3): ${intake.id}`);
      if(last?.role==='user'&&isGoAhead(last.content)&&!intake.start)
        problems.push(`go given but no planning turn and no admission (live run 3): ${intake.id}`);
    }
    // #58: planning with no planning turn in flight and nothing asked of anyone.
    const shown=byId.get(intake.id);
    // Between the approval and the admission the goal shows planning too; a start that stalls there is the #64 rule's.
    if(shown?.state==='planning'&&!intake.pending&&!['running','queued','starting'].includes(state.kind))
      problems.push(`planning with no planning turn (#58): ${describe(shown)}`);
  }

  for(const item of events){
    const {event}=item;
    if(item.status==='handled')continue;
    // #50: an open event or escalation about a goal that was already delivered.
    const goal=event.goal&&byId.get(event.goal);
    // A stale start grant notice (#52) names the delivered goal that changed the checks; it is about the grant, not the goal.
    if(goal&&goal.state==='delivered'&&event.kind!=='goal-ended'&&!event.grantHolder&&(event.kind!=='escalation'||item.escalationOpen!==false))
      problems.push(`open ${event.kind} for a delivered goal (#50): ${event.id} on ${describe(goal)}`);
    // #59: an escalation a superagent raised for the owner comes back to that superagent as work.
    if(event.kind==='escalation'&&event.superagent&&item.registrations.includes(event.superagent))
      problems.push(`escalation returned to its raiser (#59): ${event.id} raised by ${event.superagent}`);
    // #38: a hold event still open after its goal left Needs you, so the superagent keeps working on a settled question.
    if(event.kind==='needs-owner'&&goal&&!goal.needsYou&&goal.state==='running'&&!item.deferred&&!event.hold)
      problems.push(`hold event outlives its question (#38): ${event.id} on ${describe(goal)}`);
  }
  return problems;
}

/**
 * Tracks what each way out did. A need that comes back with the same summary after its own suggested action was taken is
 * a loop (#57, #61): the exit the brief offered cannot work.
 */
export class ExitLedger {
  taken=new Map();
  /** Records that `action` was taken on the goal's open need. */
  took(goal,need,action){this.taken.set(goal+'\0'+need.summary,action);}
  /** Lines for needs that returned unchanged after their own action. */
  loops(view){
    const problems=[];
    for(const goal of goalsOf(view))for(const need of goal.needs??(goal.need?[goal.need]:[])){
      const action=!need.answered&&this.taken.get(goal.id+'\0'+need.summary);
      if(action)problems.push(`exit loop (#57, #61): ${describe(goal)} still needs "${need.summary}" after ${action}`);
    }
    return problems;
  }
  /** Forgets actions whose need has gone, so a later, separate hold with the same text is not mistaken for a loop. */
  settle(view){
    const open=new Set(goalsOf(view).flatMap(goal=>(goal.needs??(goal.need?[goal.need]:[])).filter(need=>!need.answered)
      .map(need=>goal.id+'\0'+need.summary)));
    for(const key of this.taken.keys())if(!open.has(key))this.taken.delete(key);
  }
}
