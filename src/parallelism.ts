// How much the Factory runs at once: sized from the machine, adaptive, and never cutting running work. Pure; the
// caller supplies the machine sample and what is running, so tests inject both.
import type {Parallelism} from './project.ts';
import type {MachineLeaseLoad} from './machine-leases.ts';
import {machineLeasesEnabled} from './machine-lease-settings.ts';
import {localJobLimit} from './machine-limits.ts';

export const GB = 1024**3;
/** Resident memory of one model-bound worker (Developer, Verifier, Orchestrator turn) when none was measured, and the margin kept free. */
export const AGENT_MEMORY = 0.6*GB, MEMORY_MARGIN = 2*GB;
/** How long pressure must last before admission holds, and headroom before it grows again: unequal windows, so it does not flap. */
export const PRESSURE_WINDOW = 60_000, HEADROOM_WINDOW = 120_000;
export const MINIMUM_PRESSURE_PAUSE = PRESSURE_WINDOW;
export const leaseContentionReason='machine lease table is busy or changing';

export interface MachineSample {cores:number; totalMemory:number; freeMemory:number; /** CPU busy share, 0 to 1. */ cpu:number; at:number}
export interface Load {tickets:number; agents:number; local:number; leases?:MachineLeaseLoad;
  /** Checks running longer than 1.5 times their project's recent median. */
  slowChecks?:number;
  /** Workers waiting on a provider rate or usage limit, by backend. */
  waitingByBackend?:Record<string,number>;
  /** Measured resident memory per agent, when known. */
  agentMemory?:number}
export interface SchedulerState {mode:'grow'|'hold'; changedAt:number; pressureSince?:number; pressureClearSince?:number; headroomSince?:number}
export interface Limits {tickets:number; agentsPerTicket:number; agents:number; local:number; mode:'grow'|'hold'; pressure:boolean; reason:string;
  stepDown?:'keep'|'pause'|'resume'; resumeTickets?:number; leaseReason?:string}

export function leaseAdmissionBlocker(load:MachineLeaseLoad|undefined,kind:'local'|'agent'):string|undefined {
  if(load?.contended)return leaseContentionReason;
  if(kind==='agent')return;
  if(load?.exclusive)return 'exclusive machine lease held';
  if(load?.draining)return 'waiting for an exclusive machine lease';
}

const pressure = (sample:MachineSample, load:Load) => sample.cpu>0.85 || sample.freeMemory<MEMORY_MARGIN || (load.slowChecks??0)>0;
const headroom = (sample:MachineSample, load:Load) => sample.cpu<0.5 && sample.freeMemory>2*MEMORY_MARGIN && !(load.slowChecks??0);

/** The next state from one sample: hold after sustained pressure, grow after longer sustained headroom. */
export function nextState(previous:SchedulerState|undefined, sample:MachineSample, load:Load):SchedulerState {
  const state:SchedulerState = previous ? {...previous} : {mode:'grow',changedAt:sample.at};
  const pressed = pressure(sample,load), free = headroom(sample,load);
  state.pressureSince = pressed ? state.pressureSince ?? sample.at : undefined;
  if(machineLeasesEnabled())state.pressureClearSince = pressed ? undefined : state.pressureClearSince ?? sample.at;
  state.headroomSince = free ? state.headroomSince ?? sample.at : undefined;
  if (state.mode==='grow' && state.pressureSince!==undefined && sample.at-state.pressureSince>=PRESSURE_WINDOW) {state.mode = 'hold';state.changedAt = sample.at;}
  else if (state.mode==='hold' && state.headroomSince!==undefined && sample.at-state.headroomSince>=HEADROOM_WINDOW) {state.mode = 'grow';state.changedAt = sample.at;}
  return state;
}

/** What may run: the machine-derived bounds (explicit caps win), held at what already runs while the machine is under pressure. */
export function schedulerLimits(parallelism:Parallelism|undefined, sample:MachineSample, load:Load, state:SchedulerState|undefined):Limits {
  const caps = parallelism && parallelism!=='auto' ? parallelism : {};
  const tickets = caps.maxParallelTickets ?? Math.max(1,Math.round(sample.cores/2));
  const agentsPerTicket = caps.maxAgentsPerTicket ?? Math.min(3,Math.max(1,Math.floor(sample.totalMemory/(5*GB))));
  const local = caps.maxLocalJobs ?? localJobLimit(sample.cores);
  const spare = Math.max(0,Math.floor((sample.freeMemory-MEMORY_MARGIN)/(load.agentMemory??AGENT_MEMORY)));
  const agents = Math.max(1,Math.min(tickets*agentsPerTicket,load.agents+spare));
  const mode = state?.mode ?? 'grow', pressed = pressure(sample,load);
  // Holding never stops running work and never starves an idle machine: at least one of each may run.
  const held = (bound:number, running:number) => mode==='hold' ? Math.max(1,Math.min(bound,running)) : bound;
  const why = mode==='hold' ? `holding: ${sample.cpu>0.85?`CPU ${Math.round(sample.cpu*100)}%`:sample.freeMemory<MEMORY_MARGIN?`${(sample.freeMemory/GB).toFixed(1)} GB free`:(load.slowChecks??0)>0?'a check runs far over its median':'pressure eased, waiting for sustained headroom'}`
    : `${sample.cores} cores, ${(sample.freeMemory/GB).toFixed(1)} of ${(sample.totalMemory/GB).toFixed(0)} GB free`;
  const limits={tickets:held(tickets,load.tickets),agentsPerTicket,agents:held(agents,load.agents),local:held(local,load.local),
    mode,pressure:pressed,reason:`${parallelism&&parallelism!=='auto'?'explicit caps':'auto'}; ${why}`};
  if(!machineLeasesEnabled())return limits;
  const leaseReason=leaseAdmissionBlocker(load.leases,'agent');
  const ticketLimit=leaseReason?0:limits.tickets,agentLimit=leaseReason?0:limits.agents;
  const recovered=!pressed&&state?.pressureClearSince!==undefined&&sample.at-state.pressureClearSince>=PRESSURE_WINDOW;
  const sustained=mode==='hold'&&pressed&&state?.pressureSince!==undefined&&sample.at-state.pressureSince>=PRESSURE_WINDOW+(caps.stepDownAfterSeconds??0)*1000;
  const stepDown=leaseReason?'keep':!caps.stepDownAfterSeconds||recovered?'resume':load.tickets>0&&sustained?'pause':'keep';
  // Recovered pressure can free one slot for the paused ticket before general admission grows again.
  const resumeTickets=leaseReason?0:Math.min(tickets,Math.max(ticketLimit,load.tickets+1));
  // The worker's lease enforces the machine limit. These counts belong to the project.
  return {...limits,tickets:ticketLimit,agents:agentLimit,
    local:leaseAdmissionBlocker(load.leases,'local')?0:held(caps.maxLocalJobs??Number.MAX_SAFE_INTEGER,load.local),stepDown,resumeTickets,leaseReason,
    reason:leaseReason??limits.reason};
}

/** Whether one more ticket, agent or local job may start now, and why not. */
export function admit(kind:'ticket'|'agent'|'local', limits:Limits, load:Load, backend?:string):{admitted:boolean;reason?:string} {
  if(limits.leaseReason)return {admitted:false,reason:`queued: ${limits.leaseReason}`};
  if(kind==='local'&&machineLeasesEnabled()){
    const blocker=leaseAdmissionBlocker(load.leases,'local');
    if(blocker)return {admitted:false,reason:`queued: ${blocker}`};
  }
  if (kind==='agent' && backend && (load.waitingByBackend?.[backend]??0)>0) return {admitted:false,reason:`queued: ${backend} provider limit`};
  const running = kind==='ticket' ? load.tickets : kind==='agent' ? load.agents : load.local;
  const bound = kind==='ticket' ? limits.tickets : kind==='agent' ? limits.agents : limits.local;
  return running<bound ? {admitted:true} : {admitted:false,reason:`queued: machine limit (${limits.reason})`};
}

/** One line for the dashboard: what runs, what waits and why. */
export function parallelismLine(limits:Limits, load:Load, queued:number, sample:MachineSample):string {
  const plural = (count:number, word:string) => `${count} ${word}${count===1?'':'s'}`;
  return `Parallelism auto: ${plural(load.agents,'agent')}, ${plural(load.local,'check')} running`+(queued?` · ${queued} queued`:'')+
    ` (CPU ${Math.round(sample.cpu*100)}%${limits.mode==='hold'?', holding':''})`;
}
