import {normalizedCostState,readCostLedger} from '../checks/cost-budget.ts';
import type {DashboardView,GoalView,Need,OutcomeView} from './dashboard-model.ts';

/** An agent turn that a cost budget stopped before it started: the goal waits until the owner raises the limit and re-checks. */
export interface CostHold {id:string; since?:string; goal:string; ticket?:string; reason:string}

/** The open budget waits of a state. A foreground Orchestrator session shows its own wait in its terminal; a re-checked one resumes. */
export const openCostHolds=(state:string):CostHold[]=>readCostLedger(state,ledger=>ledger.holds(normalizedCostState(state))
  .filter(hold=>!hold.recheck&&!hold.id.startsWith('foreground:'))
  .map(hold=>({id:hold.id,...(hold.since?{since:hold.since}:{}),goal:hold.scope.goal,...(hold.scope.ticket?{ticket:hold.scope.ticket}:{}),reason:hold.reason})))??[];

const step='Cost budget reached';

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
      const outcome=outcomeOf(hold);
      // Held again after a re-check at too low a limit is a new wait, with its own event.
      return {kind:'cost-budget',id:hold.since?hold.id+'@'+hold.since:hold.id,attention:true,summary:(outcome?.ticket?outcome.ticket.label+': ':'')+hold.reason,
        ...(outcome?.ticket?{ticket:outcome.ticket.label}:{}),...(outcome?{outcome:outcome.key}:{}),
        suggestions:[{label:'Re-check',action:'recheck',primary:true,...(outcome?{outcome:outcome.key}:{}),
          why:'Raise the limit first (crucible setup budget), then Re-check starts the held turn. At the same limit it is held again.'}]};
    });
    const shown={state:'waiting' as const,step,reason:held[0]!.reason,next:'Raise the budget and Re-check, or cancel the goal.'};
    const outcomes=goal.outcomes.map((outcome):OutcomeView=>{
      const index=held.findIndex(hold=>concerns(hold,outcome));
      if(index<0||outcome.needsOwner||outcome.approval&&!outcome.approval.answered||outcome.terminalPrompt||/^Paus/.test(outcome.step))return outcome;
      return {...outcome,...shown,reason:held[index]!.reason,phase:'needs-owner',need:cards[index]!};
    });
    // The same wait read from the ticket's own events says less and offers no way out.
    const covered=(need:Need)=>need.kind==='external-wait'&&outcomes.some(outcome=>outcome.key===need.outcome&&outcome.need?.kind==='cost-budget');
    const others=(goal.needs??(goal.need?[goal.need]:[])).filter(need=>!covered(need));
    const lead=others.find(need=>need.attention&&!need.answered);
    const whole=!lead&&!/^Paus/.test(goal.step)&&!outcomes.some(outcome=>outcome.state==='running');
    return {...goal,...(whole?shown:{}),outcomes,needsYou:true,need:lead??cards[0]!,needs:[...others,...cards]};
  };
  const running=view.running.map(project);
  const needsYou=view.needsYou.map(project);
  for(const goal of running)if(goal.needs?.some(need=>need.kind==='cost-budget')&&!needsYou.some(item=>item.id===goal.id))needsYou.push(goal);
  return {...view,running,needsYou};
}
