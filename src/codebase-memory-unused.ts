import {existsSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {graphUnused,type CodebaseMemoryUsage} from './codebase-memory-usage.ts';

export interface GraphUseReport {workers:number;ready:number;unused:number;graphCalls:number;rejected:number}

/**
 * Looks at the most recent finished workers of a state (their result receipts) and counts those that started with a ready graph and read
 * source without one graph call. Undefined when no recent worker had a ready graph.
 */
export function recentGraphUse(state:string,limit=20):GraphUseReport|undefined{
 const root=join(state,'invocations');
 if(!existsSync(root))return;
 const results=readdirSync(root).flatMap(name=>{
  const file=join(root,name,'result.json');
  try{return [{file,at:statSync(file).mtimeMs}];}catch{return [];}
 }).sort((a,b)=>b.at-a.at).slice(0,limit);
 const report:GraphUseReport={workers:0,ready:0,unused:0,graphCalls:0,rejected:0};
 for(const {file} of results){
  let usage:CodebaseMemoryUsage|undefined;
  try{usage=JSON.parse(readFileSync(file,'utf8')).codebaseMemoryUsage;}catch{continue;}
  if(!usage)continue;
  report.workers++;
  if(!usage.graphReady)continue;
  report.ready++;report.graphCalls+=usage.graphCalls;report.rejected+=usage.graphRejected??0;
  if(graphUnused(usage))report.unused++;
 }
 return report.ready?report:undefined;
}

/** The doctor line for a report: a warning when several recent workers had a ready graph and none used it. */
export function graphUseNote(report:GraphUseReport):{warning:boolean;note:string}{
 const base=`${report.ready} recent worker${report.ready===1?'':'s'} had a ready graph; ${report.unused} read source without one graph call (${report.graphCalls} graph calls in total${report.rejected?`, ${report.rejected} rejected by the guard`:''}).`;
 const warning=report.ready>=3&&report.unused===report.ready;
 return {warning,note:warning?base+' The graph tools are connected but nobody queries them: check the worker brief and the guard events (events.jsonl in a worker\'s mvp-guard folder), or set codebaseMemory to false for the project.':base};
}
