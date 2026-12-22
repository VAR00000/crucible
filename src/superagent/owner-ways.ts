// The owner's ways out of a Needs you item that are not a hold's own answer (#973). `crucible superagent answer <event>` takes
// each of them as {"answer":"<way>"}, so every owner decision has one answer verb; the per-kind commands run the same code.
import type {FactoryStore} from '../store.ts';

/**
 * Ways out answered by `superagent answer` besides a hold's offered answers and rulings. `recheck` keeps its own permission; the rest are
 * the owner's. Start, Dispatch as is, Discard and Dismiss stay their own commands: they act on a plan revision or retire the goal.
 */
export const ownerWays=['recheck','retry','continue-dependants'] as const;
export type OwnerWay=typeof ownerWays[number];
export const isOwnerWay=(answer:string|undefined):answer is OwnerWay=>ownerWays.includes(answer as OwnerWay);

/** Run again: a ticket stopped by a Crucible fault starts again with the same brief. */
export async function retryFaultedTicket(state:string,store:FactoryStore,intake:string,outcome:string,address:string){
  const {inspectTemporalGoalReceipts}=await import('../work/temporal-assignment-status.ts');
  const {CRUCIBLE_GUARD_DENIED}=await import('../contracts/temporal-evidence-signatures.ts');
  const {performAction}=await import('../dashboard/dashboard-actions.ts');
  const report=await inspectTemporalGoalReceipts(store,intake,address);
  const fault=report.receipts.find(receipt=>receipt.key===outcome&&receipt.status==='Blocked'&&
    !receipt.cancelled&&receipt.failureCode===CRUCIBLE_GUARD_DENIED);
  if(!fault)throw Error('Choose a ticket stopped by a Crucible fault.');
  const result=await performAction(state,{kind:'retry',intake,outcome,text:fault.reason},{report:()=>report});
  if(!result.ok)throw Error(result.message);
  return result.message;
}

/** Continue: the retained plan of a delivered rerun's dependent tickets starts with their original briefs (#76). */
export async function continueDependants(state:string,store:FactoryStore,goal:string,by:string,yolo?:boolean){
  const {performAction}=await import('../dashboard/dashboard-actions.ts'),{dependentOffers}=await import('../work/dependent-tickets.ts');
  const {retainedTicketReports}=await import('../work/ticket-verdict.ts'),{ownerStartsPlan}=await import('./superagent-actions.ts');
  const {delegateSelectedTemporalIntake}=await import('../work/temporal-delegation.ts');
  const rerun=store.intake(goal),reports=retainedTicketReports(state);
  const offer=dependentOffers(store,store.intakes(rerun.project),runId=>reports?.[runId]?.value).get(rerun.id);
  if(!offer||'reason' in offer)throw Error(offer&&'reason' in offer?offer.reason:'This goal has no dependent tickets waiting to continue.');
  const result=await performAction(state,{kind:'continue-dependants',intake:rerun.id,offer:offer.summary.id},{launch:async([,id,revision])=>
    ownerStartsPlan(state,store,id!,false,ownerStart=>delegateSelectedTemporalIntake(store,state,id!,Number(revision),yolo,false,ownerStart),by)});
  if(!result.ok)throw Error(result.message);
  return result.message;
}
