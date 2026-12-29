import type {BudgetRaise} from '../checks/planning-budget.ts';
import type {DashboardView,GoalView,Need,OutcomeView,StepView} from './dashboard-model.ts';

/** An agent turn that a cost budget stopped before it started: the goal waits until the owner raises the limit and re-checks. */
export interface CostHold {id:string; since?:string; goal:string; ticket?:string; reason:string;
  /** The limits that still stop it, as they are set now; empty when there is room again, absent when they could not be read. */
  limits?:{/** Whose limit it is. */of?:string;daily:boolean;used:string;limit:string}[];
  /** The new limit to offer, as an answer and why that much. */
  raise?:BudgetRaise}

const step='Cost budget reached';

/** What the wait says now: the limit may have been raised, or a new day begun, since the turn was held. */
function budgetWords({reason,limits,goal,raise}:CostHold):{summary:string;why:string;room?:true} {
  if(limits&&!limits.length)return {room:true,summary:'A cost budget stopped this, and there is room in it again. Only your Re-check is missing.',
    why:'Starts the turn that was held.'};
  const amounts=limits?.map(item=>`${item.used} used of ${item.limit}${item.daily?' a day':''}${item.of?`, ${item.of}`:''}`).join('; ');
  // The card stands on the goal, so its long name says nothing here; the ledger's figures are left out where today's are known.
  const said=reason.replaceAll(`Goal ${goal} `,"This goal's ").replace(/ ?Raise the budget and Re-check, or stop the goal\.$/,'');
  const unknown=[...said.matchAll(/\d+ invocations?[^;().]*\bunknown\b[^;().]*|(?:partly )?unknown (?:cost|usage) across \d+ invocations?/g)].map(match=>match[0]);
  const names=[...said.matchAll(/([A-Z][^.]*? reached its limit\.)/g)].map(match=>match[1]!);
  return {summary:amounts&&names.length?`${names.join(' ')} Now: ${amounts}${unknown.length?` (${unknown.join('; ')})`:''}.`:said+(amounts?` Now: ${amounts}.`:''),
    why:(raise?`Raise the limit first. The offered answer has a new one in it. ${raise.why} Or run ${raise.command}. `
      :'Raise the limit above what is used first: ask your superagent, or run crucible setup budget in the project folder. ')+
      (limits?.every(item=>item.daily)?'Or wait: a daily budget starts again at 00:00 UTC. ':'')+
      'Then Re-check starts the held turn. At the same limit it is held again. To give up instead, ask your superagent to cancel the goal. What is delivered already stays.'};
}

/** The whole answer a card offers, for a chat. The page has its own line for it. */
export const suggestedAnswer=(card?:Need)=>card?.say?` Suggested answer: “${card.say}”.`:'';

/**
 * The reason and way out that the page shows now for a request that a cost budget holds: a superagent says the same, not what was
 * recorded when the budget stopped it (the limit may have been raised since).
 */
export function costHoldNow(goal:GoalView|undefined,outcome?:string):{reason:string;wayOut:string}|undefined{
  const cards=(goal?.needs??[]).filter(need=>need.kind==='cost-budget'&&!need.answered);
  // Another ticket's card says nothing about this one; only a hold of the goal as a whole takes any.
  const card=cards.find(need=>need.outcome===outcome)??(outcome===undefined?cards[0]:undefined);
  return card&&{reason:card.summary,wayOut:`Re-check.${suggestedAnswer(card)} ${card.suggestions[0]?.why??''}`};
}

/** The step the budget holds has not failed and does not run. */
const onHold=(steps:StepView[])=>steps.map(item=>item.state==='current'?{...item,neutral:true as const,note:step}:item);

/**
 * Shows every cost budget wait under Needs you (#1015). The held turn waits inside its workflow, which reports no stage for it, so the
 * wait is read from the cost ledger and laid over the view. A ticket's own decision or approval keeps its place.
 */
export function withCostHolds(view:DashboardView,holds:readonly CostHold[]):DashboardView {
  if(!holds.length)return view;
  const project=(goal:GoalView):GoalView=>{
    const held=holds.filter(hold=>hold.goal===goal.id);
    if(!goal.active||!held.length)return goal;
    // A goal with one ticket runs it as the goal itself, so its holds name no ticket.
    const concerns=(hold:CostHold,outcome:OutcomeView)=>outcome.key===hold.ticket||goal.outcomes.length===1;
    const outcomeOf=(hold:CostHold)=>goal.outcomes.find(outcome=>concerns(hold,outcome));
    const cards=held.map((hold):Need=>{
      const outcome=outcomeOf(hold),words=budgetWords(hold);
      // Held again after a re-check at too low a limit is a new wait, with its own event.
      return {kind:'cost-budget',wait:{kind:'budget',...(words.room?{room:true}:{})},id:hold.since?hold.id+'@'+hold.since:hold.id,attention:true,summary:(outcome?.ticket?outcome.ticket.label+': ':'')+words.summary,
        ...(outcome?.ticket?{ticket:outcome.ticket.label}:{}),...(outcome?{outcome:outcome.key}:{}),
        ...(hold.raise&&!words.room?{say:hold.raise.say,command:hold.raise.command}:{}),suggestions:[{label:'Re-check',action:'recheck',primary:true,...(outcome?{outcome:outcome.key}:{}),
          why:words.why}]};
    });
    const shownFor=(hold:CostHold)=>{
      const words=budgetWords(hold);
      // What the last agent said is over: nothing runs while the budget holds the goal.
      return {state:'waiting' as const,step,wait:undefined,tail:undefined,reason:words.summary,next:words.room?'Re-check, or cancel the goal.':'Raise the budget and Re-check, or cancel the goal.'};
    };
    const outcomes=goal.outcomes.map((outcome):OutcomeView=>{
      const index=held.findIndex(hold=>concerns(hold,outcome));
      if(index<0||outcome.asks||outcome.approval&&!outcome.approval.answered||outcome.terminalPrompt||outcome.paused)return outcome;
      return {...outcome,...shownFor(held[index]!),phase:'needs-owner',resumingAfterHold:undefined,need:cards[index]!,pipeline:onHold(outcome.pipeline)};
    });
    // The same wait read from the ticket's own events says less and offers no way out.
    const covered=(need:Need)=>need.kind==='external-wait'&&outcomes.some(outcome=>outcome.key===need.outcome&&outcome.need?.kind==='cost-budget');
    const others=(goal.needs??(goal.need?[goal.need]:[])).filter(need=>!covered(need));
    const lead=others.find(need=>need.attention&&!need.answered);
    const whole=!lead&&!goal.paused&&!outcomes.some(outcome=>outcome.state==='running');
    return {...goal,...(whole?{...shownFor(held[0]!),pipeline:onHold(goal.pipeline)}:{}),outcomes,needsYou:true,need:lead??cards[0]!,needs:[...others,...cards]};
  };
  const running=view.running.map(project);
  const needsYou=view.needsYou.map(project);
  for(const goal of running)if(goal.needs?.some(need=>need.kind==='cost-budget')&&!needsYou.some(item=>item.id===goal.id))needsYou.push(goal);
  return {...view,running,needsYou};
}
