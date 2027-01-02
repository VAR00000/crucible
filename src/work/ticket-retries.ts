import {setTimeout as delay} from 'node:timers/promises';
import type {FactoryStore,Intake} from '../store.ts';
import type {TicketBinding} from '../contracts/ticket-binding.ts';
import {serviceUnreachable} from '../platform/unreachable-service.ts';
import {completeRequestedItems,unconfirmedEnd} from './tickets.ts';

const minute=60_000,hour=60*minute,day=24*hour;

/** What the retries read and do. `settle` observes the goal and writes what its tickets still miss. */
export interface TicketSettler {
  observe(intake:Intake):Promise<{active:boolean;closedAt?:number}|undefined>;
  settle(intake:Intake):Promise<unknown>;
}
interface Wait {tries:number;next:number}
type Waits=Map<string,Wait>;

/**
 * One pass over the tickets whose tracker does not know the outcome yet: a close that failed, a comment that was interrupted, or a goal that
 * ended without telling its ticket (#1243). Each ticket is tried after a minute, then at growing gaps of up to an hour, also over a restart (#1359). A service that can't be
 * reached is tried every 2 minutes, because it can be back at any time (portal fault 209).
 */
export async function retryTicketSettlements(store:FactoryStore,settler:TicketSettler,waits:Waits=new Map(),signal?:AbortSignal,now=Date.now()):Promise<void>{
  const open=new Map<string,TicketBinding[]>();
  for(const binding of store.unsettledTickets()){
    const failed=unconfirmedEnd(binding);
    if(binding.settlement&&!failed)continue;
    open.set(binding.intake,[...open.get(binding.intake)??[],...failed?[binding]:[]]);
  }
  // A goal's own wait goes by its ID, that of a ticket whose end failed by both names.
  const name=(binding:TicketBinding)=>JSON.stringify([binding.intake,binding.outcome]);
  const current=new Set([...open].flatMap(([id,failed])=>[id,...failed.map(name)]));
  for(const key of waits.keys())if(!current.has(key))waits.delete(key);
  for(const [id,ended] of open){
    if(signal?.aborted)return;
    const due=ended.filter(binding=>now>=waitOf(binding,waits.get(name(binding))).next);
    if(ended.length?!due.length:now<(waits.get(id)?.next??0))continue;
    const later=(gap:number)=>{for(const key of ended.length?due.map(name):[id])waits.set(key,{tries:waits.get(key)?.tries??0,next:now+gap});};
    const before=new Map(ended.map(binding=>[binding.outcome,waitOf(binding,waits.get(name(binding)))]));
    try{
      const intake=store.intake(id);
      // The tickets are made just before the run is recorded, so a request without one can have it at the next look.
      if(intake.temporalAdmission?.workflowType!=='goalWorkflow'||!intake.temporalAdmission.runId){later(minute);continue;}
      if(!ended.length){
        const goal=await settler.observe(intake);
        if(!goal){later(hour);continue;}
        if(goal.active||goal.closedAt===undefined){later(minute);continue;}
        if(now<goal.closedAt+minute){later(minute);continue;}
        // A goal that ended before this version ran keeps its tickets as they are: nobody expects a comment on them now.
        if(now>goal.closedAt+day){later(Infinity);continue;}
      }
      await settler.settle(intake);
    }catch{/* The tracker or Temporal does not answer. The next try comes later. */}
    const waitAgain=(key:string,tries:number,away=false)=>{
      const wait={tries:away?0:tries+1,next:now+(away?2*minute:Math.min(hour,minute*2**(tries+1)))};
      waits.set(key,wait);
      return wait;
    };
    if(!ended.length)waitAgain(id,waits.get(id)?.tries??0);
    const requested=store.requestedTicket(id);
    const still=[...store.tickets(id),...requested?[requested]:[]].filter(unconfirmedEnd);
    for(const binding of still){
      const {outcome,settlement}=binding,own=before.get(outcome),failure=settlement!.error;
      // Settling a goal writes to all its tickets, but a ticket that was not due keeps its time.
      const wait=own&&!due.some(item=>item.outcome===outcome)?own:waitAgain(name(binding),own?.tries??0,!!failure&&serviceUnreachable(failure));
      waits.set(name(binding),wait);
      if(failure)store.recordTicketRetry(id,outcome,settlement!.at,new Date(wait.next).toISOString());
    }
  }
}

/** When a ticket whose end failed is due. After a restart only its record knows: the length of the last gap says how often it was tried. */
function waitOf({settlement}:TicketBinding,wait:Wait|undefined):Wait{
  if(wait)return wait;
  const failedAt=Date.parse(settlement!.at)||0,next=Date.parse(settlement!.nextTry??'');
  if(Number.isNaN(next))return {tries:0,next:failedAt+minute};
  const tries=Math.round(Math.log2(Math.max(1,(next-failedAt)/minute)));
  return {tries:settlement!.error&&serviceUnreachable(settlement!.error)?0:Math.min(6,tries),next};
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
