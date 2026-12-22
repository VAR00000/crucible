import {readFileSync} from 'node:fs';
import {join} from 'node:path';

export const codebaseMemoryLifecyclePath=(directory:string)=>join(directory,'codebase-memory-lifecycle.jsonl');
export const codebaseMemoryStderrPath=(directory:string)=>join(directory,'codebase-memory-stderr.log');
export const codebaseMemoryHookUsagePath=(directory:string)=>join(directory,'codebase-memory-usage.jsonl');

function usageLines(path:string):unknown[]|undefined{
 let data:string;
 try{data=readFileSync(path,'utf8');}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
 return data.split('\n').flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
}

export function readCodebaseMemoryLifecycle(directory:string){
 return usageLines(codebaseMemoryLifecyclePath(directory))?.filter((line):line is {event:string;at:number}=>
  !!line&&typeof line==='object'&&'event' in line&&typeof line.event==='string'&&'at' in line&&typeof line.at==='number');
}

export interface CodebaseMemoryUsage {
 graphCalls:number;
 shellReads:number;
 nativeReads:number;
 graphToShellRatio:number|null;
 graphCompleted?:number;
 graphFailed?:number;
 graphRestarts?:number;
 shellFallbackReads?:number;
 /** Graph calls the guard rejected or flagged (wrong project or arguments); they still count in graphCalls when the guard let them run. */
 graphRejected?:number;
 /** The worker started with a ready graph. */
 graphReady?:boolean;
 /** Workers (summed records) that started with a ready graph, and how many of those read source natively or by shell without one graph call. */
 readyRuns?:number;
 unusedRuns?:number;
}

/** A worker that had a ready graph, read source and never called the graph. */
export const graphUnused=(usage:CodebaseMemoryUsage)=>usage.graphReady===true&&usage.graphCalls===0&&usage.nativeReads+usage.shellReads>0;

export function readCodebaseMemoryUsage(directory?:string,invocationDirectory?:string):CodebaseMemoryUsage{
 const usage:CodebaseMemoryUsage={graphCalls:0,shellReads:0,nativeReads:0,graphToShellRatio:null};
 const shellReads:number[]=[];
 const lines=directory?usageLines(codebaseMemoryHookUsagePath(directory)):undefined;
 for(const line of lines??[]){
  const {kind,at}=typeof line==='string'?{kind:line,at:undefined}:line&&typeof line==='object'?line as {kind?:string;at?:number}:{};
  if(kind==='graphCalls')usage.graphCalls++;
  if(kind==='shellReads'){
   usage.shellReads++;
   if(typeof at==='number')shellReads.push(at);
  }
  if(kind==='nativeReads')usage.nativeReads++;
  if(kind==='graphRejected')usage.graphRejected=(usage.graphRejected??0)+1;
 }
 if(usage.shellReads)usage.graphToShellRatio=usage.graphCalls/usage.shellReads;
 const lifecycle=invocationDirectory&&readCodebaseMemoryLifecycle(invocationDirectory);
 if(!lifecycle)return usage;
 usage.graphCompleted=0;usage.graphFailed=0;usage.graphRestarts=0;usage.shellFallbackReads=0;
 // Shell reads are observed fallback after an error until the next successful graph call.
 const changes:{at:number;fallback:boolean}[]=[];
 for(const {event,at} of lifecycle){
  if(event==='call-completed')usage.graphCompleted++;
  if(event==='call-failed')usage.graphFailed++;
  if(event==='restart')usage.graphRestarts++;
  if(['call-completed','call-failed','unavailable'].includes(event))changes.push({at,fallback:event!=='call-completed'});
 }
 changes.sort((a,b)=>a.at-b.at);
 let next=0,fallback=false;
 for(const at of shellReads.sort((a,b)=>a-b)){
  while(next<changes.length&&changes[next]!.at<=at)fallback=changes[next++]!.fallback;
  if(fallback)usage.shellFallbackReads++;
 }
 return usage;
}

export function sumCodebaseMemoryUsage(records:CodebaseMemoryUsage[]):CodebaseMemoryUsage|undefined {
 if(!records.length)return;
 const total:CodebaseMemoryUsage={graphCalls:0,shellReads:0,nativeReads:0,graphToShellRatio:null};
 for(const record of records){
  total.graphCalls+=record.graphCalls;
  total.shellReads+=record.shellReads;
  total.nativeReads+=record.nativeReads;
  if(record.graphReady){total.readyRuns=(total.readyRuns??0)+1;total.unusedRuns=(total.unusedRuns??0)+(graphUnused(record)?1:0);}
  else if(record.readyRuns!==undefined){total.readyRuns=(total.readyRuns??0)+record.readyRuns;total.unusedRuns=(total.unusedRuns??0)+(record.unusedRuns??0);}
  for(const key of ['graphCompleted','graphFailed','graphRestarts','shellFallbackReads','graphRejected'] as const){
   if(record[key]!==undefined)total[key]=(total[key]??0)+record[key];
  }
 }
 if(total.shellReads)total.graphToShellRatio=total.graphCalls/total.shellReads;
 return total;
}
