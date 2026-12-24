// How much the Factory runs at once: sized from the machine, adaptive, and never cutting running work. Pure; the
// caller supplies the machine sample and what is running, so tests inject both.
import type {Parallelism} from '../project/project.ts';

export const GB = 1024**3;
/** Resident memory of one model-bound worker (Developer, Verifier, Orchestrator turn), and the margin kept free. */
export const AGENT_MEMORY = 0.6*GB, MEMORY_MARGIN = 2*GB;
/** How long pressure must last before admission holds, and headroom before it grows again: unequal windows, so it does not flap. */
export const PRESSURE_WINDOW = 60_000, HEADROOM_WINDOW = 120_000;
/** Busy above PRESSURE_CPU is pressure. An average below HEADROOM_CPU is headroom: one agent's own tests can keep half of a small machine busy (#1192). */
export const PRESSURE_CPU = 0.85, HEADROOM_CPU = 0.7;

export interface MachineSample {cores:number; totalMemory:number; freeMemory:number; /** CPU busy share, 0 to 1. */ cpu:number; at:number}
export interface Load {tickets:number; agents:number; local:number}
export interface SchedulerState {mode:'grow'|'hold'; changedAt:number; pressureSince?:number;
  /** While holding: since when the CPU has averaged below HEADROOM_CPU, and by how much in all (share times milliseconds). */
  headroom?:{since:number; at:number; spare:number}}
export interface Limits {tickets:number; agentsPerTicket:number; agents:number; local:number; mode:'grow'|'hold'; pressure:boolean; reason:string}

export const localJobLimit=(cores:number)=>Math.max(1,Math.floor(cores/2));

const pressure = (sample:MachineSample) => sample.cpu>PRESSURE_CPU || sample.freeMemory<MEMORY_MARGIN;

/** The stretch of headroom after this sample. A busy moment uses up spare time instead of starting the stretch again. */
function headroomAfter(previous:SchedulerState['headroom'], sample:MachineSample):SchedulerState['headroom'] {
  const start = {since:sample.at,at:sample.at,spare:0};
  if (!previous || sample.freeMemory<=2*MEMORY_MARGIN) return start;
  const spare = previous.spare+(HEADROOM_CPU-sample.cpu)*Math.max(0,sample.at-previous.at);
  return spare>0 ? {since:previous.since,at:sample.at,spare} : start;
}

/** The next state from one sample: hold after sustained pressure, grow after longer sustained headroom. */
export function nextState(previous:SchedulerState|undefined, sample:MachineSample):SchedulerState {
  const state:SchedulerState = previous ? {...previous} : {mode:'grow',changedAt:sample.at};
  state.pressureSince = pressure(sample) ? state.pressureSince ?? sample.at : undefined;
  state.headroom = state.mode==='hold' ? headroomAfter(state.headroom,sample) : undefined;
  if (state.mode==='grow' && state.pressureSince!==undefined && sample.at-state.pressureSince>=PRESSURE_WINDOW) {state.mode = 'hold';state.changedAt = sample.at;}
  else if (state.mode==='hold' && state.pressureSince===undefined && state.headroom && sample.at-state.headroom.since>=HEADROOM_WINDOW) {state.mode = 'grow';state.changedAt = sample.at;}
  return state;
}

/** What may run: the machine-derived bounds (explicit caps win), held at what already runs while the machine is under pressure. */
export function schedulerLimits(parallelism:Parallelism|undefined, sample:MachineSample, load:Load, state:SchedulerState|undefined):Limits {
  const caps = parallelism && parallelism!=='auto' ? parallelism : {};
  const tickets = caps.maxParallelTickets ?? Math.max(1,Math.round(sample.cores/2));
  const agentsPerTicket = caps.maxAgentsPerTicket ?? Math.min(3,Math.max(1,Math.floor(sample.totalMemory/(5*GB))));
  const local = caps.maxLocalJobs ?? localJobLimit(sample.cores);
  const spare = Math.max(0,Math.floor((sample.freeMemory-MEMORY_MARGIN)/AGENT_MEMORY));
  const agents = Math.max(1,Math.min(tickets*agentsPerTicket,load.agents+spare));
  const mode = state?.mode ?? 'grow', pressed = pressure(sample);
  // Holding never stops running work and never starves an idle machine: at least one of each may run.
  const held = (bound:number, running:number) => mode==='hold' ? Math.max(1,Math.min(bound,running)) : bound;
  const why = mode==='hold' ? `holding: ${sample.cpu>PRESSURE_CPU?`CPU ${Math.round(sample.cpu*100)}%`:sample.freeMemory<MEMORY_MARGIN?`${(sample.freeMemory/GB).toFixed(1)} GB free`:'pressure eased, waiting for sustained headroom'}`
    : `${sample.cores} cores, ${(sample.freeMemory/GB).toFixed(1)} of ${(sample.totalMemory/GB).toFixed(0)} GB free`;
  return {tickets:held(tickets,load.tickets),agentsPerTicket,agents:held(agents,load.agents),local:held(local,load.local),
    mode,pressure:pressed,reason:`${parallelism&&parallelism!=='auto'?'explicit caps':'auto'}; ${why}`};
}

/** Whether one more ticket, agent or local job may start now, and why not. */
export function admit(kind:'ticket'|'agent'|'local', limits:Limits, load:Load):{admitted:boolean;reason?:string} {
  const running = kind==='ticket' ? load.tickets : kind==='agent' ? load.agents : load.local;
  const bound = kind==='ticket' ? limits.tickets : kind==='agent' ? limits.agents : limits.local;
  return running<bound ? {admitted:true} : {admitted:false,reason:`queued: machine limit (${limits.reason})`};
}

/** One line for the dashboard: how many tickets run, what waits and why. */
export function parallelismLine(limits:Limits, load:Load, queued:number, sample:MachineSample):string {
  return `Parallelism auto: ${load.tickets} ticket${load.tickets===1?'':'s'} running`+(queued?` · ${queued} queued`:'')+
    ` (CPU ${Math.round(sample.cpu*100)}%${limits.mode==='hold'?', holding':''})`;
}
