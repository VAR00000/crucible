// The machine side of the parallelism scheduler: samples the local host and records what the scheduler allowed and why.
import {cpus,freemem,totalmem} from 'node:os';
import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {nextState,parallelismLine,schedulerLimits,type Limits,type Load,type MachineSample,type SchedulerState} from './parallelism.ts';
import type {Parallelism} from '../project/project.ts';

let previous:{idle:number;total:number}|undefined;
let state:SchedulerState|undefined;

/** CPU busy share since the previous sample (os.loadavg is always 0 on Windows), free and total memory. */
export function sampleMachine(at=Date.now()):MachineSample {
  const processors=cpus();
  const times = processors.reduce((sum,cpu)=>({idle:sum.idle+cpu.times.idle,total:sum.total+Object.values(cpu.times).reduce((a,b)=>a+b,0)}),{idle:0,total:0});
  const delta = previous ? {idle:times.idle-previous.idle,total:times.total-previous.total} : undefined;
  const cpu = delta && delta.total>0 ? Math.min(1,Math.max(0,1-delta.idle/delta.total)) : 0;
  previous = times;
  return {cores:processors.length,totalMemory:totalmem(),freeMemory:freemem(),cpu,at};
}

/** The scheduler's state after this sample. One for the process: a CPU share covers only the time since the previous sample, whoever took it. */
export function schedulerState(sample:MachineSample):SchedulerState {
  return state = nextState(state,sample);
}

function writeRecord(path:string,entry:unknown) {
  const directory=dirname(path),temporary=join(directory,randomUUID()+'.tmp');
  mkdirSync(directory,{recursive:true});
  writeFileSync(temporary,JSON.stringify(entry),{flag:'wx'});
  try {renameSync(temporary,path);}finally{rmSync(temporary,{force:true});}
}

/** A ticket with nothing running that waits for a place on the machine. A waiting step asks again within 20 seconds, so an older record is over. */
export interface SlotWait {reason:string;since:string;at:string}
const slotWaitLasts=60_000;
const slotWaitPath=(stateDirectory:string,ticket:string)=>
  join(stateDirectory,'parallelism','waits',createHash('sha256').update(ticket).digest('hex')+'.json');

/** Why this ticket waits for a place on the machine, or undefined. */
export function readSlotWait(stateDirectory:string,ticket:string,now=Date.now()):SlotWait|undefined {
  try {
    const entry=JSON.parse(readFileSync(slotWaitPath(stateDirectory,ticket),'utf8')) as SlotWait;
    if(now-Date.parse(entry.at)<slotWaitLasts)return entry;
  } catch {/* Nothing waits. */}
  return undefined;
}

/** Records for the dashboard that a ticket waits, or with no reason that it no longer does. */
export function recordSlotWait(stateDirectory:string,ticket:string,reason:string|undefined,now=Date.now()) {
  const path=slotWaitPath(stateDirectory,ticket);
  try {
    if(reason===undefined){rmSync(path,{force:true});return;}
    const at=new Date(now).toISOString();
    writeRecord(path,{reason,since:readSlotWait(stateDirectory,ticket,now)?.since??at,at});
  } catch {/* The record is for the dashboard only. */}
}

export interface ParallelismRecord {at:string;project:string;line:string;limits:Limits;load:Load;queued:number}

function recordParallelism(stateDirectory:string,entry:ParallelismRecord) {
  try {
    writeRecord(join(stateDirectory,'parallelism',encodeURIComponent(entry.project)+'.json'),entry);
  } catch {/* The record is for the dashboard only. */}
}

/** The ticket limit for this sample, recorded for the dashboard. */
export function ticketAdmission(parallelism:Parallelism|undefined,load:Load,queued:number,record?:{state:string;project:string},
  sample:MachineSample=sampleMachine()) {
  const limits = schedulerLimits(parallelism,sample,load,schedulerState(sample));
  const entry:ParallelismRecord = {at:new Date(sample.at).toISOString(),project:record?.project??'',line:parallelismLine(limits,load,queued,sample),limits,load,queued};
  if(record)recordParallelism(record.state,entry);
  return {limit:limits.tickets,record:entry};
}

/** The last decision recorded for a project, or undefined. */
export function readParallelism(stateDirectory:string,project:string):ParallelismRecord|undefined {
  try {
    const entry=JSON.parse(readFileSync(join(stateDirectory,'parallelism',encodeURIComponent(project)+'.json'),'utf8')) as ParallelismRecord&{load?:{leases?:unknown};paused?:unknown[]};
    // 1.5.0 and older wrote these with machine leases on; their limits no longer apply.
    if(!entry.load?.leases&&!entry.paused?.length)return entry;
  }
  catch {return undefined;}
}
