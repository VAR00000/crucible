import {withFileLockSync} from '../platform/file-lock.ts';
import {mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

/**
 * Installation-wide pause and resume (public #60). `crucible pause` stops the whole Factory without cancelling,
 * discarding or replaying any work: goals stay Temporal workflows (paused through their control signal), and the
 * worker, dashboard and autostart stop. `crucible resume` reverses exactly what pause did and nothing else.
 *
 * `<state>/factory-pause.json` is the record. Other code (deadline clocks, doctor, uninstall) reads it as downtime,
 * so its path and its `since` field are a contract. It is written BEFORE anything is paused and removed LAST, so a crash
 * or power-off at any point leaves a record from which `resume` (or a second `pause`) finishes the job.
 */
export interface PausedGoal {state:string;intake:string;title?:string}
export interface FactoryPauseRecord {
  version:1;
  /** When the first pause began. A repeated pause keeps it. */
  since:string;
  by:string;
  /** `pausing` until every process is stopped; then `paused`. */
  phase:'pausing'|'paused';
  /** Goals this pause paused. Goals the owner paused individually earlier are never listed. */
  goals:PausedGoal[];
  schedules:string[];
  /** Superagent listeners (and so their waking) that this pause paused. */
  listeners:string[];
  stopped:string[];
  autostart:string[];
  /** Every state this pause was written to, so resume clears and restores them all even when run with fewer named states. */
  states:string[];
}

export const factoryPauseFile = (state:string) => join(state,'factory-pause.json');

/** What every command says that keeps a request while Crucible is paused. */
export const pausedNote='Crucible is paused. This is kept and starts after crucible resume.';

/** Nothing but `crucible resume` starts a worker while a pause record is there. */
export class FactoryPausedError extends Error {
  override name='FactoryPausedError';
  constructor(){super('Crucible is paused, so no worker starts. Run crucible resume to go on.');}
}

/** The answer for a start that is kept until `crucible resume`. */
export interface PausedReceipt {engine:'temporal';status:'paused';intake:string;message:string}
export const pausedReceipt=(intake:string):PausedReceipt=>({engine:'temporal',status:'paused',intake,message:pausedNote});
export const isPausedReceipt=(value:unknown):value is PausedReceipt=>!!value&&typeof value==='object'&&(value as {status?:unknown}).status==='paused';

/** Who paused one goal and when (`crucible pause --intake`), so its page can say it. */
export interface GoalPauseNote {by:string;at:string}
const goalPauseFile=(state:string)=>join(state,'goal-pauses.json');
export function readGoalPauses(state:string):Record<string,GoalPauseNote> {
  try{return JSON.parse(readFileSync(goalPauseFile(state),'utf8')) as Record<string,GoalPauseNote>;}
  catch{return {};}
}
/** Keeps the first pause of a goal; `undefined` forgets it on resume. */
export function noteGoalPause(state:string,intake:string,by:string|undefined,now=new Date()):void {
  const temp=`${goalPauseFile(state)}.${process.pid}.tmp`;
  // Only the page's words: the goal is paused or resumed by now, so a full disk or a locked file does not report that as failed.
  try{
    withFileLockSync(join(state,'locks','goal-pauses'),()=>{
      const notes=readGoalPauses(state);
      if(by===undefined)delete notes[intake];
      else notes[intake]??={by,at:now.toISOString()};
      writeFileSync(temp,JSON.stringify(notes,null,2)+'\n',{flush:true});
      renameSync(temp,goalPauseFile(state));
    });
  }catch(error){console.warn(`Could not record who paused ${intake}: ${(error as Error).message}`);}
}

export function readFactoryPause(state:string):FactoryPauseRecord|undefined {
  let text:string;
  try{text=readFileSync(factoryPauseFile(state),'utf8');}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  let raw:Partial<FactoryPauseRecord>;
  try{raw=JSON.parse(text);}
  catch{raw={};}
  // A torn or foreign file still means "paused": keep the contract field and let resume finish the job.
  const strings=(value:unknown)=>Array.isArray(value)?value.filter((item):item is string=>typeof item==='string'):[];
  const goals=Array.isArray(raw.goals)?raw.goals.filter((goal):goal is PausedGoal=>
    !!goal&&typeof goal.state==='string'&&typeof goal.intake==='string'):[];
  return {version:1,since:typeof raw.since==='string'&&!Number.isNaN(Date.parse(raw.since))?raw.since:new Date(0).toISOString(),
    by:typeof raw.by==='string'?raw.by:'unknown',phase:raw.phase==='paused'?'paused':'pausing',goals,
    schedules:strings(raw.schedules),listeners:strings(raw.listeners),stopped:strings(raw.stopped),autostart:strings(raw.autostart),states:strings(raw.states)};
}

export function writeFactoryPause(state:string,record:FactoryPauseRecord):void {
  mkdirSync(state,{recursive:true});
  const file=factoryPauseFile(state),temp=`${file}.${process.pid}.${randomUUID().slice(0,8)}.tmp`;
  writeFileSync(temp,JSON.stringify(record,null,2)+'\n',{flush:true});
  renameSync(temp,file);
}

export function clearFactoryPause(state:string):void {
  rmSync(factoryPauseFile(state),{force:true});
}

/** The line doctor shows while the Factory is paused instead of listener and worker failures. */
export function factoryPausedLine(record:Pick<FactoryPauseRecord,'since'|'by'>):string {
  return `Crucible paused since ${record.since} by ${record.by}`;
}


export interface GoalControl {state:string;intake:string;title?:string;pausedByUser:boolean}
export interface OnceOnlyStep {intake:string;title?:string;step:string}
export interface NamedPause {name:string;paused:boolean}

/** Everything pause and resume touch. The installer supplies the Windows implementation; tests supply fakes. */
export interface FactoryHost {
  state:string;
  /** Every state this pause covers (default: just `state`). The record is written to and cleared from each, so each one's deadline clocks freeze. */
  states?:string[];
  actor:string;
  now():Date;
  sleep(ms:number):Promise<void>;
  print(line:string):void;
  /** Every running goal and whether the owner (or an earlier pause) has paused it. */
  goals():Promise<GoalControl[]>;
  pauseGoal(goal:PausedGoal,updateId:string):Promise<void>;
  resumeGoal(goal:PausedGoal,updateId:string):Promise<void>;
  /** Steps running now without another attempt, so they are lost if the worker stops (preparing a joint merge, a CI read, an agent's run that a restart already interrupted). */
  onceOnly():Promise<OnceOnlyStep[]>;
  schedules():NamedPause[];
  setSchedule(name:string,paused:boolean):void;
  listeners():NamedPause[];
  setListener(name:string,paused:boolean):void;
  /** Stops the dashboard, the worker and its Herdr terminal; names what it stopped. */
  stopProcesses():Promise<string[]>;
  /** Starts what is not running; names what it started. The worker starts first, so goal updates are served. */
  startProcesses():Promise<string[]>;
  /** Disables (never deletes) or re-enables the autostart tasks; names the tasks it changed. */
  setAutostart(enabled:boolean):Promise<string[]>;
}

export interface FactoryPauseOptions {timeoutMs:number;pollMs?:number}
export interface FactorySummary {
  status:'paused'|'already-paused'|'resumed'|'not-paused';
  since?:string;by?:string;goals:string[];waitedFor:string[];stopped:string[];schedules:string[];listeners:string[];autostart:string[];started:string[];
  summary:string;
}

const recordStates=(host:Pick<FactoryHost,'state'|'states'>)=>[...new Set([host.state,...(host.states??[])])];
const label=(goal:{intake:string;title?:string})=>goal.title?`"${goal.title}" (${goal.intake})`:goal.intake;
const union=<T>(first:T[],second:T[],key:(item:T)=>string)=>[...new Map([...first,...second].map(item=>[key(item),item])).values()];
const count=(n:number,noun:string)=>`${n} ${noun}${n===1?'':'s'}`;

function describe(parts:{goals:number;waited:number;stopped:string[];started:string[];schedules:number;listeners:number;autostart:number},verb:'paused'|'resumed'){
  const list=verb==='paused'?parts.stopped:parts.started;
  return `${verb==='paused'?'Paused':'Resumed'}: ${count(parts.goals,'goal')}`+
    (verb==='paused'?`, ${count(parts.waited,'once-only step')} waited for`:'')+
    `, ${count(parts.schedules,'schedule')}, ${count(parts.listeners,'superagent listener')}, `+
    `${count(parts.autostart,'autostart task')} ${verb==='paused'?'disabled':'enabled'}, `+
    `${verb==='paused'?'stopped':'started'}: ${list.length?list.join(', '):'nothing (already so)'}.`;
}

/**
 * Pauses the Factory. Safe to repeat and to run after a crash: it records what it is about to pause first, pauses only goals
 * that are running and not already paused, waits for once-only steps by name, and stops processes last.
 * Throws, leaving the record, when a goal cannot be paused or a once-only step outlives the timeout; run it again to continue.
 */
export async function pauseFactory(host:FactoryHost,{timeoutMs,pollMs=5_000}:FactoryPauseOptions):Promise<FactorySummary> {
  const existing=readFactoryPause(host.state);
  const record:FactoryPauseRecord=existing??{version:1,since:host.now().toISOString(),by:host.actor,phase:'pausing',goals:[],
    schedules:[],listeners:[],stopped:[],autostart:[],states:[]};
  const wasPaused=existing?.phase==='paused';
  const goals=await host.goals();
  const toPause=goals.filter(goal=>!goal.pausedByUser);
  const schedules=host.schedules().filter(item=>!item.paused).map(item=>item.name);
  const listeners=host.listeners().filter(item=>!item.paused).map(item=>item.name);
  record.goals=union(record.goals,toPause.map(({state,intake,title})=>({state,intake,...(title?{title}:{})})),goal=>goal.state+'\0'+goal.intake);
  record.schedules=union(record.schedules,schedules,name=>name);
  record.listeners=union(record.listeners,listeners,name=>name);
  record.states=[...new Set([...record.states,...recordStates(host)])];
  record.phase='pausing';
  // Written before anything changes: after a crash the record already names what resume must restore.
  for(const state of recordStates(host))writeFactoryPause(state,record);

  const failures:string[]=[];
  for(const goal of toPause){
    try{await host.pauseGoal(goal,`factory-pause-${record.since}-${goal.intake}`);}
    catch(error){failures.push(`${label(goal)}: ${(error as Error).message}`);}
  }
  if(failures.length)throw Error(`Could not pause every goal, so nothing was stopped:\n${failures.join('\n')}\nRun crucible pause again.`);

  // Goals no longer start new once-only steps; wait for the ones in flight, naming each, never leaving one half-done.
  const waited=new Set<string>(),deadline=host.now().getTime()+timeoutMs;
  for(;;){
    const steps=await host.onceOnly();
    if(!steps.length)break;
    for(const step of steps){
      const text=`${step.step} for ${label(step)}`;
      if(!waited.has(text)){waited.add(text);host.print(`Waiting for ${text} to finish before the worker stops.`);}
    }
    if(host.now().getTime()>=deadline)
      throw Error(`Still running after ${Math.round(timeoutMs/1000)} s: ${steps.map(step=>`${step.step} for ${label(step)}`).join(', ')}. ` +
        'Nothing was stopped and the goals stay paused. Run crucible pause again in a few minutes.');
    await host.sleep(pollMs);
  }

  for(const name of schedules)host.setSchedule(name,true);
  for(const name of listeners)host.setListener(name,true);
  // Autostart goes first so the five-minute task cannot start the dashboard again.
  const autostart=await host.setAutostart(false);
  const stopped=await host.stopProcesses();
  record.autostart=union(record.autostart,autostart,name=>name);
  record.stopped=union(record.stopped,stopped,name=>name);
  record.phase='paused';
  for(const state of recordStates(host))writeFactoryPause(state,record);

  const nothing=!toPause.length&&!schedules.length&&!listeners.length&&!autostart.length&&!stopped.length;
  const text=wasPaused&&nothing?`Crucible is already paused since ${record.since} by ${record.by}. Nothing to do.`:
    describe({goals:record.goals.length,waited:waited.size,stopped:record.stopped,started:[],schedules:record.schedules.length,
      listeners:record.listeners.length,autostart:record.autostart.length},'paused')+
    ` Resume with crucible resume.`;
  return {status:wasPaused&&nothing?'already-paused':'paused',since:record.since,by:record.by,goals:record.goals.map(label),
    waitedFor:[...waited],stopped:record.stopped,schedules:record.schedules,listeners:record.listeners,autostart:record.autostart,started:[],summary:text};
}

/**
 * Resumes the Factory: autostart, dashboard and worker first (a goal update needs a worker), then exactly the goals,
 * schedules and listeners that pause paused and that are still paused. The record goes last, so an interrupted resume is repeated safely.
 * With no record (a hard power-off, or a repeated resume) it only starts what is not running.
 */
export async function resumeFactory(host:FactoryHost):Promise<FactorySummary> {
  const record=readFactoryPause(host.state);
  const autostart=await host.setAutostart(true);
  const started=await host.startProcesses();
  const resumed:string[]=[];
  if(record){
    const current=new Map((await host.goals()).map(goal=>[goal.state+'\0'+goal.intake,goal]));
    const failures:string[]=[];
    for(const goal of record.goals){
      const live=current.get(goal.state+'\0'+goal.intake);
      // Closed or already resumed (including by the owner): nothing to restore. A goal the owner paused first was never listed.
      if(!live?.pausedByUser)continue;
      try{await host.resumeGoal(goal,`factory-resume-${record.since}-${goal.intake}`);resumed.push(label(goal));}
      catch(error){failures.push(`${label(goal)}: ${(error as Error).message}`);}
    }
    if(failures.length)throw Error(`Could not resume every goal; the pause record is kept so crucible resume can finish:\n${failures.join('\n')}`);
    const schedules=new Map(host.schedules().map(item=>[item.name,item.paused]));
    for(const name of record.schedules)if(schedules.get(name))host.setSchedule(name,false);
    const listeners=new Map(host.listeners().map(item=>[item.name,item.paused]));
    for(const name of record.listeners)if(listeners.get(name))host.setListener(name,false);
    for(const state of new Set([...recordStates(host),...record.states]))clearFactoryPause(state);
  }
  const nothing=!record&&!autostart.length&&!started.length;
  const text=nothing?'Crucible is not paused and everything is running. Nothing to do.':
    describe({goals:resumed.length,waited:0,stopped:[],started,schedules:record?.schedules.length??0,listeners:record?.listeners.length??0,
      autostart:autostart.length},'resumed')+(record?'':' No pause record was found (an unplanned shutdown): no goal was paused by Crucible, so none was changed.');
  return {status:nothing?'not-paused':'resumed',since:record?.since,by:record?.by,goals:resumed,waitedFor:[],stopped:[],
    schedules:record?.schedules??[],listeners:record?.listeners??[],autostart,started,summary:text};
}

const pausedChecks=/^(Superagent listeners|Worker|Worker log|Dashboard|Dashboard autostart.*|Watcher detector|Both dashboard.*|Port .*dashboard.*)$/i;
/**
 * Doctor while paused: the rows a pause switches off report the pause instead of failing, and a line leads with who paused and since when.
 * The rows are changed in place; Temporal and every other check still count.
 */
export function pausedDoctorRows<R extends {name:string;ok:boolean;note:string;required:boolean;info?:true;warning?:true}>(rows:R[],record:Pick<FactoryPauseRecord,'since'|'by'>,workerRunning=false):R[] {
  const line=factoryPausedLine(record);
  for(const row of rows){
    if(!pausedChecks.test(row.name)||row.ok)continue;
    row.ok=true;row.required=false;row.info=true;delete row.warning;
    row.note=`${line}. ${row.note}`;
  }
  rows.unshift({name:'Crucible pause',ok:true,note:line+(workerRunning
    ?'. A worker is still running, so work can go on. Run crucible pause again to stop it, or crucible resume to go on.'
    :'. Resume with crucible resume.'),required:false,info:true,...(workerRunning?{warning:true}:{})} as R);
  return rows;
}
