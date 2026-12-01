// The machine side of the parallelism scheduler: samples the local host and records what the scheduler allowed and why.
import {cpus,freemem,totalmem} from 'node:os';
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {nextState,parallelismLine,schedulerLimits,type Limits,type Load,type MachineSample,type SchedulerState} from './parallelism.ts';
import type {Parallelism} from './project.ts';

let previous:{idle:number;total:number}|undefined;
let state:SchedulerState|undefined;

/** CPU busy share since the previous sample (os.loadavg is always 0 on Windows), free and total memory. */
export function sampleMachine(at=Date.now()):MachineSample {
  const times = cpus().reduce((sum,cpu)=>({idle:sum.idle+cpu.times.idle,total:sum.total+Object.values(cpu.times).reduce((a,b)=>a+b,0)}),{idle:0,total:0});
  const delta = previous ? {idle:times.idle-previous.idle,total:times.total-previous.total} : undefined;
  previous = times;
  const cpu = delta && delta.total>0 ? Math.min(1,Math.max(0,1-delta.idle/delta.total)) : 0;
  return {cores:cpus().length,totalMemory:totalmem(),freeMemory:freemem(),cpu,at};
}

export interface ParallelismRecord {at:string;project:string;line:string;limits:Limits;load:Load;queued:number}

/** The tickets one more may start beside, for this sample; records the decision under the Factory state for the dashboard. */
export function ticketAdmission(parallelism:Parallelism|undefined,load:Load,queued:number,record?:{state:string;project:string},
  sample:MachineSample=sampleMachine()):{limit:number;record:ParallelismRecord} {
  state = nextState(state,sample,load);
  const limits = schedulerLimits(parallelism,sample,load,state);
  const entry:ParallelismRecord = {at:new Date(sample.at).toISOString(),project:record?.project??'',line:parallelismLine(limits,load,queued,sample),limits,load,queued};
  if (record) try {
    const directory = join(record.state,'parallelism'),path = join(directory,encodeURIComponent(record.project)+'.json');
    mkdirSync(directory,{recursive:true});
    writeFileSync(path+'.tmp',JSON.stringify(entry));renameSync(path+'.tmp',path);
  } catch {/* The record is for the dashboard only. */}
  return {limit:limits.tickets,record:entry};
}

/** The last decision recorded for a project, or undefined. */
export function readParallelism(stateDirectory:string,project:string):ParallelismRecord|undefined {
  try {return JSON.parse(readFileSync(join(stateDirectory,'parallelism',encodeURIComponent(project)+'.json'),'utf8')) as ParallelismRecord;}
  catch {return undefined;}
}
