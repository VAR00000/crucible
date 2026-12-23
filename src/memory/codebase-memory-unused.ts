import {existsSync,lstatSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {basename,join} from 'node:path';
import {graphUnused,type CodebaseMemoryUsage} from './codebase-memory-usage.ts';
import {insidePath,samePath} from '../platform/path-identity.ts';
import {FactoryStore} from '../store.ts';

/** Levels below native/<intake>/artifacts where a worker's directory can sit (<run>/<assignment>/team/<member>/<role> and deeper teams). */
const ARTIFACT_DEPTH=9;

/** Worker result receipts: console turns under invocations/, and goal workers under native/<intake>/artifacts with their intake. */
function workerResults(state:string):{file:string;intake?:string}[]{
 const found:{file:string;intake?:string}[]=[];
 const invocations=join(state,'invocations');
 if(existsSync(invocations))for(const name of readdirSync(invocations))found.push({file:join(invocations,name,'result.json')});
 const native=join(state,'native');
 const children=(path:string)=>{try{return readdirSync(path,{withFileTypes:true}).filter(entry=>entry.isDirectory()&&!entry.isSymbolicLink());}catch{return [];}};
 for(const intake of children(native)){
  const pending:[string,number][]=[[join(native,intake.name,'artifacts'),0]];
  while(pending.length){
   const [directory,depth]=pending.pop()!;
   if(existsSync(join(directory,'result.json'))&&existsSync(join(directory,'invocation.json')))found.push({file:join(directory,'result.json'),intake:intake.name});
   // Never walk a worktree, a Git directory or the guard's records.
   if(depth<ARTIFACT_DEPTH)for(const entry of children(directory))
    if(!['work','mvp-guard','.git','node_modules','codex-skills'].includes(entry.name)&&!existsSync(join(directory,entry.name,'.git')))pending.push([join(directory,entry.name),depth+1]);
  }
 }
 return found;
}

/** Names a worker's project: its goal's registered project, else the project whose repository it ran in, never a worktree's `work`. */
function projectNamer(state:string){
 let store:FactoryStore|undefined;
 try{if(existsSync(join(state,'factory.sqlite')))store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});}catch{/* names fall back below */}
 const projects=(()=>{try{return store?.projects()??[];}catch{return [];}})();
 const name=(file:string,intake:string|undefined)=>{
  if(intake)try{const project=store?.intake(intake).project;if(project)return project;}catch{/* an intake removed since */}
  let cwd:unknown,workspace:unknown;
  try{cwd=JSON.parse(readFileSync(join(file,'..','invocation.json'),'utf8')).cwd;}catch{/* optional */}
  try{workspace=JSON.parse(readFileSync(join(file,'..','codebase-memory.json'),'utf8')).workspace;}catch{/* optional */}
  for(const path of [cwd,workspace])if(typeof path==='string'&&path){
   const project=projects.find(item=>samePath(item.repo,path));
   if(project)return project.id;
  }
  const path=typeof workspace==='string'&&workspace?workspace:typeof cwd==='string'?cwd:'';
  // A goal worktree (<state>/worktrees/<id>/work) says nothing about its project.
  if(!path||insidePath(join(state,'worktrees'),path))return 'unknown project';
  return basename(path.replace(/[\\/]+$/,'').replace(/\\/g,'/'));
 };
 return {name,close:()=>store?.close()};
}

export interface GraphUseReport {workers:number;ready:number;unused:number;graphCalls:number;rejected:number;
 /** Ready-graph workers as `project (Role)`, with how many of each; the owner reads them to tell a small repository from a broken setup. */
 readyWorkers?:string[]}

/**
 * Looks at the most recent finished workers of a state (their result receipts) and counts those that started with a ready graph and read
 * source without one graph call. Undefined when no recent worker had a ready graph.
 */
export function recentGraphUse(state:string,limit=20):GraphUseReport|undefined{
 const results=workerResults(state).flatMap(({file,intake})=>{
  try{return lstatSync(file).isFile()?[{file,intake,at:statSync(file).mtimeMs}]:[];}catch{return [];}
 }).sort((a,b)=>b.at-a.at).slice(0,limit);
 if(!results.length)return;
 const report:GraphUseReport={workers:0,ready:0,unused:0,graphCalls:0,rejected:0,readyWorkers:[]};
 const seen=new Map<string,number>();
 const namer=projectNamer(state);
 try{for(const {file,intake} of results){
  let usage:CodebaseMemoryUsage|undefined,role:unknown;
  try{const result=JSON.parse(readFileSync(file,'utf8'));usage=result.codebaseMemoryUsage;role=result.codebaseMemoryRole;}catch{continue;}
  if(!usage)continue;
  report.workers++;
  if(!usage.graphReady)continue;
  report.ready++;
  const label=namer.name(file,intake)+' ('+(typeof role==='string'&&role?role:'unknown role')+')';
  seen.set(label,(seen.get(label)??0)+1);
  report.graphCalls+=usage.graphCalls;report.rejected+=usage.graphRejected??0;
  if(graphUnused(usage))report.unused++;
 }}finally{namer.close();}
 report.readyWorkers=[...seen].map(([label,count])=>count>1?label+' x'+count:label);
 return report.ready?report:undefined;
}

/** The doctor line for a report: a warning when several recent workers had a ready graph and none used it. */
export function graphUseNote(report:GraphUseReport):{warning:boolean;note:string}{
 const base=`${report.ready} recent worker${report.ready===1?'':'s'} had a ready graph; ${report.unused} read source without one graph call (${report.graphCalls} graph calls in total${report.rejected?`, ${report.rejected} rejected by the guard`:''}).`;
 // Zero graph calls is the signal: a worker that read no source at all is not "unused" but still never queried the graph.
 const warning=report.ready>=3&&report.graphCalls===0;
 const who=report.readyWorkers?.length?` Workers: ${report.readyWorkers.join(', ')}.`:'';
 return {warning,note:warning?base+who+' The graph tools are connected but nobody queries them: check the worker brief and the guard events (events.jsonl in a worker\'s mvp-guard folder), or set codebaseMemory to false for the project.':base};
}
