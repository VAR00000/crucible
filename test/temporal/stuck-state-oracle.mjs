import {deliveryCancelledBeforeStart,deliveryState} from '../../src/project/delivery-start.ts';
import {isGoAhead} from '../../src/work/planning.ts';
import {ownerRoundOf,planningQuestion} from '../../src/state/planning-question.ts';
import {failedPlanningAnswers,repeatedAnswerLimit,repeatedPlanningRounds} from '../../src/work/intake-workflow.ts';
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';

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
const short=commit=>String(commit??'unknown').slice(0,10);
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
 * `checksStartingMs` bound the one rule that reads time. `audit` (optional) carries the consistency audit's findings with
 * `accepts(goal,outcome)`, the refusal `crucible land` would give (undefined when it accepts), and `recorded(goal,outcome)`,
 * whether a Delivered settlement is on record: it turns on the delivery-warning rules. `staleGrants` lists each stale start grant as
 * `{name,project,fix,owner}`: the printed fix, and whether the identity holds owner authority for the project.
 * `graphs` are the worker graph receipts of finished worker runs (`readGraphRecord`).
 * `costHolds` are the open budget waits of the cost ledger (`openCostHolds`).
 * `health` (optional) is what the health commands said at the same time:
 * `doctor` is `{row,chats}`, the "Superagent listeners" row and the superagents whose chat is connected and reachable;
 * `verify` is `{failing,passedInDelivery}`, the configured checks `setup status --verify-checks` reported failing and the
 * checks a delivery has passed; `projectFile` is `{error}` when the project's delivered config no longer loads (#923).
 */
export function stuckStates({view,store,events,settling=new Set(),now=Date.now(),checksStartingMs=10*60_000,audit,staleGrants,graphs=[],health,costHolds=[]}){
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
    // A role whose process vanished runs again or holds for the owner; it never ends the goal. Live run 2 of public #65-#74: a Verifier killed at
    // the power-off came back "Independent verifier did not complete successfully" (no verdict read) and the goal ended Blocked without a rerun.
    if(!goal.needsYou&&!goal.needs?.length&&!goal.need&&['blocked','stopped'].includes(goal.state)&&
      /ended interrupted|(?:Developer|Verifier) ended without a result twice|Independent verifier did not complete successfully|The Verifier stopped before it gave a verdict/i.test(`${goal.reason??''} ${goal.headline??''}`))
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

  // #71: the graph a worker's receipts record as current must be at the worktree's commit. A refresh that failed or is running says so
  // and is honest about the older commit; a refresh recorded as running with nothing running it, or a lease left behind, is not.
  for(const graph of graphs){
    const name=graph.label;
    if(graph.refresh?.status==='refreshed'&&graph.refresh.graphCommit!==graph.head)
      problems.push(`graph recorded as refreshed at ${short(graph.refresh.graphCommit)} but the worktree is at ${short(graph.head)} (#71): ${name}`);
    if(!graph.refresh&&graph.startup?.status==='indexed'&&graph.startup.commit&&graph.startup.commit!==graph.head&&graph.ended)
      problems.push(`graph recorded as ready at ${short(graph.startup.commit)} but the worktree is at ${short(graph.head)} and no refresh was recorded (#71): ${name}`);
    if(graph.refresh?.status==='failed'&&!graph.refresh.error)problems.push(`graph refresh failed with no recorded error (#71): ${name}`);
    if(graph.refresh?.status==='running'&&graph.ended&&!graph.runnerAlive)problems.push(`graph refresh recorded as running but nothing runs it (#71): ${name}`);
    if(graph.leaseLeft&&graph.ended&&!graph.runnerAlive)problems.push(`graph lease left behind after the worker ended (#71): ${name}`);
    // The reported bug: a refresh that ran out of time overwrote the startup receipt, so a graph that was ready at startup read `failed`.
    if(graph.startedReady&&graph.startup?.status==='failed')
      problems.push(`startup graph receipt says failed for a graph that was ready at startup; a refresh must record its own state (#71): ${name}`);
  }

  // #1015: an agent turn a cost budget stopped waited with the last step on show, no need and no event.
  for(const hold of costHolds){
    const goal=byId.get(hold.goal);
    if(goal&&!settling.has(goal.id)&&!terminal(goal.id)&&!(goal.needsYou&&goal.needs?.some(need=>need.kind==='cost-budget')))
      problems.push(`cost budget wait not under Needs you (#1015): ${describe(goal)}: ${hold.reason}`);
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
    if(!ownerRoundOf(planningQuestion(intake))&&failedPlanningAnswers(intake)>repeatedAnswerLimit)problems.push(`planning loop (#1199): ${intake.id} failed ${failedPlanningAnswers(intake)} times on the same answer`);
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
    // #1196: the turn of a superagent's answer runs on whatever CLI the answer captured, so an answer without one runs on the wrong CLI.
    if(intake.temporalBackend===undefined&&intake.messages.some(message=>message.superagentDecision))
      problems.push(`a superagent's answer planned without a chosen CLI (#1196): ${intake.id}`);
    // #1014: a stored message whose planning turn no command issued, or whose issued start has no recorded run.
    if(shown?.state==='planning'&&intake.pending&&!intake.temporalTurn?.runId&&!intake.temporalAdmission&&!intake.native&&!intake.invocation)
      problems.push(`a planning turn that never started (#1014): ${describe(shown)}`);
  }

  // #65, #66: every delivery warning offers a way out that Crucible accepts, and the dashboard and the consistency audit (crucible
  // doctor) agree on whether a delivery is on the target. #66: the audit used the ancestry check alone and called squash merges
  // missing, which the dashboard confirmed. #65: `crucible land` refused the local goal the warning named.
  if(audit){
    const missing=audit.findings.filter(finding=>finding.kind==='delivery-missing');
    const outcomeOf=(goal,key)=>byId.get(goal)?.outcomes?.find(outcome=>outcome.key===key);
    for(const finding of missing){
      if(settling.has(finding.goal))continue;
      if(!/crucible land \S+ <base>\.\.<tip> --outcome \S+/.test(finding.line))
        problems.push(`delivery warning without a way out (#66): the audit names no \`crucible land\` command: ${finding.line}`);
      const refusal=audit.accepts(finding.goal,finding.outcome);
      if(refusal)problems.push(`delivery warning whose way out is refused (#65): crucible land on ${finding.goal} --outcome ${finding.outcome}: ${refusal}`);
      const shown=outcomeOf(finding.goal,finding.outcome);
      if(shown&&shown.step!=='Delivery not confirmed')
        problems.push(`audit and dashboard disagree (#66): the audit reports ${finding.outcome} of ${finding.goal} missing on the target, the dashboard shows "${shown.step}"`);
    }
    for(const goal of goals){
      if(settling.has(goal.id))continue;
      for(const outcome of goal.outcomes??[]){
        if(outcome.step!=='Delivery not confirmed'||!audit.recorded(goal.id,outcome.key))continue;
        if(!missing.some(finding=>finding.goal===goal.id&&finding.outcome===outcome.key))
          problems.push(`audit and dashboard disagree (#66): the dashboard warns "Delivery not confirmed" for ${outcome.key} of ${goal.id}, the audit reports nothing`);
        const refusal=audit.accepts(goal.id,outcome.key);
        if(refusal)problems.push(`delivery warning whose way out is refused (#65): crucible land on ${goal.id} --outcome ${outcome.key}: ${refusal}`);
      }
    }
  }
  // #67: a stale start grant always names the owner's own command, and the self-approval route when the identity holds owner authority
  // for the project, or says the owner can grant owner authority when it does not. Otherwise the superagent is stuck in its chat.
  for(const grant of staleGrants??[]){
    if(!/owner can re-approve with crucible superagent permissions \S+ --grant start/.test(grant.fix))problems.push(`stale start grant for ${grant.project} names no way out for the owner (#52): ${grant.fix}`);
    if(grant.owner&&!(grant.fix.includes(`--grant start --project`)&&grant.fix.includes(`--as ${grant.name}`)&&/--reason/.test(grant.fix)&&/--state /.test(grant.fix)))
      problems.push(`${grant.name} holds owner authority for ${grant.project} but its stale start grant does not name the self-approval route (#67): ${grant.fix}`);
    if(!grant.owner&&!/--grant owner/.test(grant.fix))
      problems.push(`${grant.name} holds no owner authority for ${grant.project} but its stale start grant does not say the owner can grant it (#67): ${grant.fix}`);
  }

  for(const item of events){
    const {event}=item;
    if(item.status==='handled')continue;
    // #50: an open event or escalation about a goal that was already delivered.
    const goal=event.goal&&byId.get(event.goal);
    // A stale start grant notice (#52) names the delivered goal that changed the checks; it is about the grant, not the goal.
    if(goal&&goal.state==='delivered'&&event.kind!=='goal-ended'&&!event.grantHolder&&(event.kind!=='escalation'||item.escalationOpen!==false))
      problems.push(`open ${event.kind} for a delivered goal (#50): ${event.id} on ${describe(goal)}`);
    // #1018: the owner approved the start grant again, and the notice that it went stale stayed open. Judged only when the caller read the grants.
    if(event.grantHolder&&staleGrants&&!staleGrants.some(grant=>grant.name===event.grantHolder&&grant.project===event.project))
      problems.push(`stale start grant notice outlives the re-approval (#1018): ${event.id} for ${event.grantHolder}`);
    // #59: an escalation a superagent raised for the owner comes back to that superagent as work.
    if(event.kind==='escalation'&&event.superagent&&item.registrations.includes(event.superagent))
      problems.push(`escalation returned to its raiser (#59): ${event.id} raised by ${event.superagent}`);
    // #38: a hold event still open after its goal left Needs you, so the superagent keeps working on a settled question.
    if(event.kind==='needs-owner'&&goal&&!goal.needsYou&&goal.state==='running'&&!item.deferred&&!event.hold)
      problems.push(`hold event outlives its question (#38): ${event.id} on ${describe(goal)}`);
  }
  // "Health checks agree with reality" (#72, #74): the commands that report health must not contradict what the owner can see work.
  const {row,chats=[]}=health?.doctor??{};
  // #72: doctor failed the listener row, counting heartbeats alone, while a superagent's chat was connected and delivering.
  if(row&&row.required&&row.ok===false&&chats.length)
    problems.push(`health checks disagree with reality (#72): doctor fails "Superagent listeners" (${row.note}) while the chat of ${chats.join(', ')} is connected and reachable`);
  // #74: setup status --verify-checks reported a check failing that a delivery passes (a mutation command run without its environment).
  for(const name of health?.verify?.failing??[])
    if(health.verify.passedInDelivery?.includes(name))
      problems.push(`health checks disagree with reality (#74): setup status --verify-checks reports "${name}" failing, but a delivery passed it`);
  // #923: a delivered project file that does not load refuses every start, with nothing in the walk to show why.
  if(health?.projectFile?.error)problems.push(`project file does not load (#923): ${health.projectFile.error}`);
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

/**
 * Tracks goals that show the external wait "Pausing." with no way out. A pause finishes within seconds, by itself, once the running
 * step has stopped; a goal that still reads Pausing after `checkpoints` checkpoints and `ms` has a step that never received its
 * cancellation (a revoked decision or an Override on a running Developer left it so, #934). Call `checkpoint` once per checkpoint.
 */
export class PausingLedger {
  since=new Map();
  constructor({checkpoints=3,ms=60_000}={}){this.checkpoints=checkpoints;this.ms=ms;}
  checkpoint(view,now=Date.now()){
    const problems=[],seen=new Set();
    for(const goal of goalsOf(view))for(const need of goal.needs??(goal.need?[goal.need]:[])){
      if(need.answered||need.kind!=='external-wait'||!/^Pausing\.?$/.test(need.summary)||need.suggestions?.length)continue;
      seen.add(goal.id);
      const first=this.since.get(goal.id)??{at:now,count:0};
      first.count++;this.since.set(goal.id,first);
      if(first.count>=this.checkpoints&&now-first.at>=this.ms)
        problems.push(`stuck at Pausing (#934): ${describe(goal)} has shown "${need.summary}" with no way out for ${first.count} checkpoints (${Math.round((now-first.at)/1000)} s)`);
    }
    for(const id of this.since.keys())if(!seen.has(id))this.since.delete(id);
    return problems;
  }
}

/**
 * What a worker's receipts say about its graph, for the oracle: the startup receipt, the refresh state, the worktree's own commit, whether the
 * worker has ended and whether an index lease receipt is left. `runnerAlive` is supplied when the caller knows a refresh runner is still working.
 * `head` is the commit the worker ended at, when the worktree may have moved on since (#943); by default the worktree's current commit.
 */
export function readGraphRecord(label,directory,workspace,{ended=true,runnerAlive=false,head}={}){
  const read=name=>{try{return JSON.parse(readFileSync(join(directory,name),'utf8'));}catch{return undefined;}};
  return {label,startup:read('codebase-memory-index.json'),refresh:read('codebase-memory-refresh.json'),ended,runnerAlive,
    startedReady:read('codebase-memory.json')?.status==='ready',
    head:head??execFileSync('git',['rev-parse','HEAD'],{cwd:workspace,encoding:'utf8'}).trim(),
    leaseLeft:existsSync(join(directory,'codebase-memory-index-lease.json'))};
}
