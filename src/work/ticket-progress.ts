import {setTimeout as delay} from 'node:timers/promises';
import type {FactoryStore,Intake} from '../store.ts';
import {openUntilShared,requestedOutcome,waitsToBeShared,type TicketBinding,type TicketMarkKind} from '../contracts/ticket-binding.ts';
import type {TemporalReportSnapshot} from './temporal-workflow-reports.ts';
import {waitingFor} from './shared-work.ts';
import {showOnBoard} from './tickets.ts';

const minute=60_000,hour=60*minute;
type Marks=Partial<Record<TicketMarkKind,boolean>>;
export type GoalProgress=Pick<TemporalReportSnapshot,'status'|'receipts'|'progress'|'integrationProgress'|'unavailableOutcomes'|'progressUnavailable'|'ticketHolds'|'aggregateHold'>;
type Waits=Map<string,{tries:number;next:number}>;

/** What a ticket of a running goal shows, or undefined while that is not known. */
function atWork({outcome}:TicketBinding,goal:GoalProgress):Marks|undefined{
  const {integrationProgress=[],ticketHolds={}}=goal;
  // Looking whether the target already has what a ticket asks for is not yet work on it.
  const progress=goal.progress?.filter(item=>!item.workflowId?.includes('/ticket-satisfaction/'))??[];
  // The item the request named stands for the whole goal.
  if(outcome===requestedOutcome)return progress.length||!goal.progressUnavailable?{started:progress.length>0,blocked:!!goal.aggregateHold}:undefined;
  const receipt=goal.receipts?.find(item=>item.key===outcome);
  if(receipt?.cancelled||receipt?.status==='Cancelled')return {started:false,blocked:false};
  // It stopped while the goal goes on with other tickets. One that only waits for another ticket has not started.
  if(receipt?.status==='Blocked'&&!receipt.blockedBy)return {started:true,blocked:true};
  const own=progress.find(item=>item.key===outcome);
  if(!own&&goal.progressUnavailable)return;
  return {started:!!own,blocked:!!own?.needs||Object.hasOwn(ticketHolds,outcome)||integrationProgress.some(item=>item.key===outcome&&!!item.needs)};
}

/** What a ticket shows once its work ended. A stopped one still waits for somebody; a cancelled one is as it was before. */
function ended(store:FactoryStore,{intake,settlement,ticket}:TicketBinding):Marks|undefined{
  if(!settlement||settlement.pending)return;
  if(settlement.outcome==='Blocked')return {started:true,blocked:true};
  // In Azure DevOps both are states, and a type without one for the review stays in progress. GitHub's labels would say two things.
  if(openUntilShared({settlement})){
    // The team has it, and only the close is left: what the ticket shows now stays until then.
    if(!waitsToBeShared({settlement}))return;
    const azure=ticket?.tracker==='azure-devops',unpushed=!azure&&waitingFor(store,intake,settlement.share!)==='push';
    return {started:azure,blocked:false,...(unpushed?{unpushed}:{review:true})};
  }
  // A delivered ticket that is still open keeps its state until the close arrives, or it would look like new work.
  return {started:settlement.outcome!=='Cancelled'&&!settlement.closed,blocked:false};
}

/** The earlier delivery of the same ticket that still waits to reach the team. */
const waiting=(store:FactoryStore,{ticket}:TicketBinding)=>store.openTickets()
  .findLast(item=>item.ticket!.url===ticket!.url&&waitsToBeShared(item)&&openUntilShared(item)&&!item.settlement!.pending);

/**
 * One pass over the tickets that are at work: each shows its team that work has started and whether it is blocked. The marks follow
 * from what the goal says now, so an outage, a restart or an answer given meanwhile needs no step of its own.
 */
export async function showTicketProgress(store:FactoryStore,observe:(intake:Intake)=>Promise<GoalProgress|undefined>,
  {waits=new Map(),signal,now=Date.now(),env}:{waits?:Waits;signal?:AbortSignal;now?:number;env?:NodeJS.ProcessEnv}={}):Promise<void>{
  const tickets=store.boardTickets(),goals=new Map<string,GoalProgress|undefined>();
  const due=(key:string)=>(waits.get(key)?.next??0)<=now;
  const later=(key:string)=>{const tries=(waits.get(key)?.tries??0)+1;waits.set(key,{tries,next:now+Math.min(hour,minute*2**(tries-1))});};
  const progressOf=async(id:string)=>{
    if(goals.has(id))return goals.get(id);
    goals.set(id,undefined);
    if(!due(id))return;
    try{
      const intake=store.intake(id);
      if(intake.temporalAdmission?.workflowType!=='goalWorkflow'||!intake.temporalAdmission.runId)return;
      const goal=await observe(intake);
      // An ended goal settles its tickets, and they show that.
      if(goal?.status!=='RUNNING'){later(id);return;}
      waits.delete(id);goals.set(id,goal);
      return goal;
    }catch{waits.set(id,{tries:0,next:now+2*minute});/* Temporal does not answer. */}
  };
  for(const [index,ticket] of tickets.entries()){
    if(signal?.aborted)return;
    const key=ticket.intake+'/'+ticket.outcome;
    // A follow-up works on the same ticket, and the ticket shows that.
    if(openUntilShared(ticket)&&!ticket.board&&tickets.slice(index+1).some(other=>other.ticket!.url===ticket.ticket!.url&&(!other.settlement||other.board)))continue;
    let marks:Marks|undefined;
    // A follow-up took the marks of a delivery that still waits for its pull request. Called off, it gives them back.
    const delivered=ticket.settlement?.outcome==='Cancelled'&&!ticket.settlement.pending&&waiting(store,ticket);
    if(delivered){
      if(!due(key))continue;
      if(await showOnBoard(store,delivered,ended(store,delivered)!,{env}))waits.delete(key);
      else later(key);
      continue;
    }
    if(ticket.settlement)marks=ended(store,ticket);
    else{
      const goal=await progressOf(ticket.intake);
      marks=goal&&atWork(ticket,goal);
      // It can have ended while the goal was read.
      const now=ticket.outcome===requestedOutcome?store.requestedTicket(ticket.intake):store.tickets(ticket.intake).find(item=>item.outcome===ticket.outcome);
      if(now?.settlement)continue;
    }
    if(!marks||!due(key))continue;
    // Called off in this moment: once that is recorded, its marks go back to the delivery that still waits.
    if(!ticket.settlement&&!marks.started&&!marks.blocked&&ticket.board&&waiting(store,ticket))continue;
    if(await showOnBoard(store,ticket,marks,{env}))waits.delete(key);
    else later(key);
  }
  for(const key of waits.keys())if(!tickets.some(ticket=>key===ticket.intake||key===ticket.intake+'/'+ticket.outcome))waits.delete(key);
}

export async function watchTicketProgress(store:FactoryStore,address:string,signal:AbortSignal,pollMs=30_000):Promise<void>{
  const {inspectTemporalGoalReports}=await import('./temporal-assignment-status.ts');
  const waits:Waits=new Map();
  while(!signal.aborted){
    try{await showTicketProgress(store,intake=>inspectTemporalGoalReports(store,intake.id,address,'dashboard'),{waits,signal});}
    catch(error){if(!signal.aborted)console.warn(`Ticket progress: ${String(error)}`);}
    await delay(pollMs,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error;});
  }
}
