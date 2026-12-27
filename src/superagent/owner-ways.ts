// The owner's ways out of a Needs you item that are not a hold's own answer (#973). `crucible superagent answer <event>` takes
// each of them as {"answer":"<way>"}, so every owner decision has one answer verb; the per-kind commands run the same code.
import {blockedRoots} from '../platform/outcome-text.ts';
import type {FactoryStore} from '../store.ts';
import {ticketCloseFailure} from '../work/tickets.ts';

/**
 * Ways out answered by `superagent answer` besides a hold's offered answers and rulings. `recheck` keeps its own permission; the rest are
 * the owner's, and `not-now` keeps a settled plan under Drafts. Start, Dispatch as is, Discard and Dismiss stay their own commands: they act on a plan revision or retire the goal.
 */
export const ownerWays=['recheck','retry','continue-dependants','not-now'] as const;
export type OwnerWay=typeof ownerWays[number];
export const isOwnerWay=(answer:string|undefined):answer is OwnerWay=>ownerWays.includes(answer as OwnerWay);

type Receipts=Awaited<ReturnType<typeof import('../work/temporal-assignment-status.ts').inspectTemporalGoalReceipts>>['receipts'];

/** The stopped ticket Run again starts. The dashboard offers Run again for the same tickets (#1237). */
export function stoppedTicket(receipts:Receipts,outcome:string):Receipts[number]{
  const stopped=receipts.filter(receipt=>receipt.status==='Blocked'&&!receipt.cancelled);
  const receipt=stopped.find(item=>item.key===outcome);
  const roots=receipt?blockedRoots(receipts,receipt.key):[];
  const cancelled=roots.filter(key=>receipts.some(item=>item.key===key&&(item.cancelled||item.status==='Cancelled')));
  if(cancelled.length)throw Error(`${receipt!.key} did not start because it waits for ${cancelled.join(' and ')}, which was cancelled. Once the goal has ended, crucible continue-dependants <intake-id> builds ${receipt!.key} without ${cancelled.length>1?'them':'it'}.`);
  if(roots.length)throw Error(`${receipt!.key} did not start because it waits for ${roots.join(' and ')}. Run ${roots.length>1?'those':'that'} again first; its dependents can continue after that delivery.`);
  if(receipt)return receipt;
  const own=stopped.filter(item=>!blockedRoots(receipts,item.key).length);
  throw Error(own.length?`Choose a stopped ticket: ${own.map(item=>item.key).join(', ')}.`:'This goal has no stopped ticket to run again.');
}

/** Run again: a stopped ticket starts again with the same brief. For a delivered ticket whose close failed, the close is tried again. */
export async function retryStoppedTicket(state:string,store:FactoryStore,intake:string,outcome:string,address:string){
  const {inspectTemporalGoalReceipts,inspectTemporalIntake}=await import('../work/temporal-assignment-status.ts');
  const {performAction}=await import('../dashboard/dashboard-actions.ts');
  const failed=store.tickets(intake).filter(binding=>binding.outcome===outcome&&ticketCloseFailure(binding));
  if(failed.length){
    await inspectTemporalIntake(store,intake,address);
    const binding=store.tickets(intake).find(item=>item.outcome===outcome)!,name=binding.ticket?.url??outcome;
    if(!binding.settlement?.closed)throw Error(binding.settlement?.pending?`Crucible is already closing ${name}. Look again in a minute.`
      :`The tracker still refuses to close ${name}: ${ticketCloseFailure(binding)}. Crucible keeps trying by itself.`);
    return `Closed ${name}.`;
  }
  const report=await inspectTemporalGoalReceipts(store,intake,address);
  const receipt=stoppedTicket(report.receipts,outcome);
  const result=await performAction(state,{kind:'retry',intake,outcome:receipt.key,text:receipt.reason},{report:()=>report});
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
    ownerStartsPlan(state,store,id!,false,()=>delegateSelectedTemporalIntake(store,state,id!,Number(revision),yolo,false,true),by)});
  if(!result.ok)throw Error(result.message);
  return result.message;
}
