import {setTimeout as delay} from 'node:timers/promises';
import type {FactoryStore,Intake} from '../store.ts';
import {serviceUnreachable} from '../platform/unreachable-service.ts';
import {completeRequestedItems,unconfirmedEnd} from './tickets.ts';

const minute=60_000,hour=60*minute,day=24*hour;

/** What the retries read and do. `settle` observes the goal and writes what its tickets still miss. */
export interface TicketSettler {
  observe(intake:Intake):Promise<{active:boolean;closedAt?:number}|undefined>;
  settle(intake:Intake):Promise<unknown>;
}
type Waits=Map<string,{tries:number;next:number}>;

/**
 * One pass over the tickets whose tracker does not know the outcome yet: a close that failed, a comment that was interrupted, or a goal that
 * ended without telling its ticket (#1243). Each goal is tried after a minute, then at growing gaps of up to an hour. A service that can't be
 * reached is tried every 2 minutes, because it can be back at any time (portal fault 209).
 */
export async function retryTicketSettlements(store:FactoryStore,settler:TicketSettler,waits:Waits=new Map(),signal?:AbortSignal,now=Date.now()):Promise<void>{
  const open=new Map<string,{failedAt?:number}>();
  for(const binding of store.unsettledTickets()){
    const failed=unconfirmedEnd(binding);
    if(binding.settlement&&!failed)continue;
    const item=open.get(binding.intake)??{};
    if(failed)item.failedAt=Math.max(item.failedAt??0,Date.parse(binding.settlement!.at)||0);
    open.set(binding.intake,item);
  }
  for(const id of waits.keys())if(!open.has(id))waits.delete(id);
  for(const [id,{failedAt}] of open){
    if(signal?.aborted)return;
    const wait=waits.get(id);
    if(wait&&now<wait.next||!wait&&failedAt!==undefined&&now<failedAt+minute)continue;
    const later=(gap:number,tries=wait?.tries??0)=>waits.set(id,{tries,next:now+gap});
    try{
      const intake=store.intake(id);
      // The tickets are made just before the run is recorded, so a request without one can have it at the next look.
      if(intake.temporalAdmission?.workflowType!=='goalWorkflow'||!intake.temporalAdmission.runId){later(minute);continue;}
      if(failedAt===undefined){
        const goal=await settler.observe(intake);
        if(!goal){later(hour);continue;}
        if(goal.active||goal.closedAt===undefined){later(minute);continue;}
        if(now<goal.closedAt+minute){later(minute);continue;}
        // A goal that ended before this version ran keeps its tickets as they are: nobody expects a comment on them now.
        if(now>goal.closedAt+day){later(Infinity);continue;}
      }
      await settler.settle(intake);
    }catch{/* The tracker or Temporal does not answer. The next try comes later. */}
    const failed=store.tickets(id).filter(binding=>binding.settlement?.error&&unconfirmedEnd(binding));
    const away=failed.length>0&&failed.every(binding=>serviceUnreachable(binding.settlement!.error!)),tries=away?0:(wait?.tries??0)+1;
    const gap=away?2*minute:Math.min(hour,minute*2**tries);
    later(gap,tries);
    for(const {outcome,settlement} of failed)store.recordTicketRetry(id,outcome,settlement!.at,new Date(now+gap).toISOString());
  }
}

/** The worker keeps retrying, so a short outage of the tracker never needs the owner. */
export async function watchTicketSettlements(store:FactoryStore,address:string,signal:AbortSignal,pollMs=30_000):Promise<void>{
  const {inspectTemporalIntake,observeCleanupGoal}=await import('./temporal-assignment-status.ts');
  const settler:TicketSettler={observe:intake=>observeCleanupGoal(store,intake),settle:intake=>inspectTemporalIntake(store,intake.id,address)};
  const waits:Waits=new Map();
  await completeRequestedItems(store);
  while(!signal.aborted){
    try{await retryTicketSettlements(store,settler,waits,signal);}
    catch(error){if(!signal.aborted)console.warn(`Ticket retries: ${String(error)}`);}
    await delay(pollMs,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error;});
  }
}
