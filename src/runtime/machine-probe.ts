// The machine side of the parallelism scheduler: samples the local host and records what the scheduler allowed and why.
import {cpus,freemem,totalmem} from 'node:os';
import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {nextState,parallelismLine,schedulerLimits,type Limits,type Load,type MachineSample,type SchedulerState} from './parallelism.ts';
import type {Parallelism} from '../project/project.ts';
import {MachineLeases} from './machine-leases.ts';
import {machineLeasesEnabled} from './machine-lease-settings.ts';

let previous:{idle:number;total:number;cpu:number}|undefined;
let state:SchedulerState|undefined;

/** CPU busy share since the previous sample (os.loadavg is always 0 on Windows), free and total memory. */
export function sampleMachine(at=Date.now()):MachineSample {
  const processors=cpus();
  const times = processors.reduce((sum,cpu)=>({idle:sum.idle+cpu.times.idle,total:sum.total+Object.values(cpu.times).reduce((a,b)=>a+b,0)}),{idle:0,total:0});
  const delta = previous ? {idle:times.idle-previous.idle,total:times.total-previous.total} : undefined;
  const cpu = delta && delta.total>0 ? Math.min(1,Math.max(0,1-delta.idle/delta.total)) :
    (machineLeasesEnabled()?previous?.cpu:undefined)??0;
  previous = {...times,cpu};
  return {cores:processors.length,totalMemory:totalmem(),freeMemory:freemem(),cpu,at};
}

export interface PressurePause {owner:string;at:string}
export interface ParallelismRecord {at:string;project:string;line:string;limits:Limits;load:Load;queued:number;paused?:PressurePause[]}

function recordParallelism(stateDirectory:string,entry:ParallelismRecord) {
  try {
    const directory=join(stateDirectory,'parallelism'),path=join(directory,encodeURIComponent(entry.project)+'.json');
    const temporary=join(directory,randomUUID()+'.tmp');
    mkdirSync(directory,{recursive:true});
    writeFileSync(temporary,JSON.stringify(entry),{flag:'wx'});
    try {renameSync(temporary,path);}finally{rmSync(temporary,{force:true});}
  } catch {/* The record is for the dashboard only. */}
}

/** The ticket limit for this sample. The experiment reports pressure pauses after the slot decision. */
export function ticketAdmission(parallelism:Parallelism|undefined,load:Load,queued:number,record?:{state:string;project:string},
  sample:MachineSample=sampleMachine()) {
  if(machineLeasesEnabled())load={...load,leases:new MachineLeases().load()};
  state = nextState(state,sample,load);
  const limits = schedulerLimits(parallelism,sample,load,state);
  const entry:ParallelismRecord = {at:new Date(sample.at).toISOString(),project:record?.project??'',line:parallelismLine(limits,load,queued,sample),limits,load,queued};
  if(limits.resumeTickets===undefined){
    if(record)recordParallelism(record.state,entry);
    return {limit:limits.tickets,record:entry};
  }
  const report=(paused:PressurePause[])=>{
    if(record)recordParallelism(record.state,{...entry,...(paused.length?{paused}:{}),
      line:entry.line+(paused.length?` · ${paused.length} paused by sustained machine pressure`:'')});
  };
  return {limit:limits.tickets,resumeLimit:limits.resumeTickets,stepDown:limits.stepDown,report};
}

/** The last decision recorded for a project, or undefined. */
export function readParallelism(stateDirectory:string,project:string):ParallelismRecord|undefined {
  try {
    const entry=JSON.parse(readFileSync(join(stateDirectory,'parallelism',encodeURIComponent(project)+'.json'),'utf8')) as ParallelismRecord;
    if(machineLeasesEnabled()||!entry.load?.leases&&!entry.paused?.length)return entry;
  }
  catch {return undefined;}
}
