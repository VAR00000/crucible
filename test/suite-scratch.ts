import {randomUUID} from 'node:crypto';
import {copyFileSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {inspectWorkerJob,workerJobMembership} from '../src/windows-job.ts';
import {processIdentity} from '../src/process-identity.ts';

const uuid=/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/;
export const reportLimit=5,reportBytes=1024*1024;
interface Run {version:1;id:string;pid:number;identity:string}

function checkedRoot(base:string,id:string){
 if(!uuid.test(id))throw Error('Invalid test scratch identity');
 if(lstatSync(base).isSymbolicLink())throw Error('Test scratch registry changed; preserve it');
 const root=join(realpathSync.native(base),id);
 if(lstatSync(root).isSymbolicLink()||realpathSync.native(root).toLowerCase()!==resolve(root).toLowerCase())
  throw Error('Test scratch root changed; preserve it');
 return root;
}
export function createSuiteScratch(base:string){
 mkdirSync(base,{recursive:true});
 if(lstatSync(base).isSymbolicLink())throw Error('Test scratch registry is a reparse point');
 const identity=processIdentity(process.pid);if(!identity)throw Error('Test controller identity unavailable');
 const id=randomUUID(),root=join(realpathSync.native(base),id),temporary=join(root,'tmp');
 mkdirSync(root);mkdirSync(temporary);
 const run:Run={version:1,id,pid:process.pid,identity};
 writeFileSync(join(root,'owner.json'),JSON.stringify(run),{flag:'wx'});
 return {root,temporary,...run};
}
export async function finishSuiteScratch(base:string,id:string,failed:boolean){
 const root=checkedRoot(base,id);
 if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);
 for(let n=0;n<50&&inspectWorkerJob(id)>0;n++)await delay(50);
 if(inspectWorkerJob(id)>0)throw Error('Test processes still alive; preserve scratch for recovery');
 // Core creates invocation workers outside the suite's OS process tree. Their
 // existing check-owner watcher binds them to the contained suite worker.
 const owner=existsSync(join(root,'start'))?readFileSync(join(root,'start'),'utf8'):undefined;
 const reconcile=async(directory:string):Promise<void>=>{
  for(const entry of readdirSync(directory,{withFileTypes:true})){
   if(entry.isSymbolicLink())continue;
   const path=join(directory,entry.name);
   if(entry.isDirectory()){await reconcile(path);continue;}
   if(entry.name!=='started.json')continue;
   let started:any;try{started=JSON.parse(readFileSync(path,'utf8'));}catch{continue;}
   if(!uuid.test(started.id)||!Number.isSafeInteger(started.wrapperPid)||started.wrapperPid<=0||!/^\d+$/.test(started.wrapperIdentity))continue;
   if(processIdentity(started.wrapperPid)!==started.wrapperIdentity&&inspectWorkerJob(started.id)<=0)continue;
   const watcher=join(directory,'check-owner.json');
   const binding=existsSync(watcher)?JSON.parse(readFileSync(watcher,'utf8')):undefined;
   if(!owner||binding?.owner!==owner)throw Error('Unproven external test worker remains; preserve scratch');
   if(processIdentity(started.wrapperPid)===started.wrapperIdentity&&workerJobMembership(started.id,started.wrapperPid,started.wrapperIdentity)!=='owned')
    throw Error('External test containment changed; preserve scratch');
   if(inspectWorkerJob(started.id)>0)inspectWorkerJob(started.id,true);
   for(let n=0;n<50&&(processIdentity(started.wrapperPid)===started.wrapperIdentity||inspectWorkerJob(started.id)>0);n++)await delay(50);
   if(processIdentity(started.wrapperPid)===started.wrapperIdentity||inspectWorkerJob(started.id)>0)
    throw Error('External test worker remains alive; preserve scratch');
  }
 };
 await reconcile(root);
 if(failed&&existsSync(join(root,'output.log'))){
  const reports=join(base,'reports');mkdirSync(reports,{recursive:true});
  if(lstatSync(reports).isSymbolicLink())throw Error('Test reports directory changed');
  copyFileSync(join(root,'output.log'),join(reports,id+'.log'));
  const logs=readdirSync(reports).filter(name=>uuid.test(name.slice(0,-4))&&name.endsWith('.log'))
   .sort((a,b)=>statSync(join(reports,b)).mtimeMs-statSync(join(reports,a)).mtimeMs);
  for(const name of logs.slice(reportLimit))rmSync(join(reports,name),{force:true});
 }
 // Node's recursive remover unlinks junctions/symlinks instead of following them.
 // Beside parallel suites a just-exited child can hold a handle for a moment; Windows then reports EPERM or EBUSY.
 rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:250});
}
/** A worker wrapper recorded under this scratch directory that is still running. */
function liveWrapper(directory:string):boolean{
 for(const entry of readdirSync(directory,{withFileTypes:true})){
  if(entry.isSymbolicLink())continue;
  const path=join(directory,entry.name);
  if(entry.isDirectory()){if(liveWrapper(path))return true;continue;}
  if(entry.name!=='started.json')continue;
  try{
   const started=JSON.parse(readFileSync(path,'utf8'));
   if(Number.isSafeInteger(started.wrapperPid)&&processIdentity(started.wrapperPid)===started.wrapperIdentity)return true;
   if(uuid.test(started.id)&&inspectWorkerJob(started.id)>0)return true;
  }catch{/* An unreadable receipt proves no live worker. */}
 }
 return false;
}
const ABANDONED_MS=86400_000;
/** Older than a day, no live owner and no live worker: nothing can still need it. */
function abandoned(root:string,id:string,now=Date.now()):boolean{
 let touched:number;
 try{touched=Math.max(statSync(root).mtimeMs,...readdirSync(root).map(name=>{try{return lstatSync(join(root,name)).mtimeMs;}catch{return 0;}}));}
 catch{return false;} // Already gone: a concurrent suite finished it.
 return now-touched>ABANDONED_MS&&inspectWorkerJob(id)<=0&&!liveWrapper(root);
}
export async function reapStoppedSuites(base:string,now=Date.now()){
 mkdirSync(base,{recursive:true});
 for(const entry of readdirSync(base,{withFileTypes:true})){
  if(!entry.isDirectory()||entry.isSymbolicLink()||!uuid.test(entry.name))continue;
  // A concurrent suite may finish and remove its own scratch between the listing and this read.
  if(!existsSync(join(base,entry.name)))continue;
  let root:string;
  try{root=checkedRoot(base,entry.name);}catch(error){if(!existsSync(join(base,entry.name)))continue;throw error;}
  const owner=join(root,'owner.json');
  const remove=()=>{if(abandoned(root,entry.name,now))rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:100});};
  if(!existsSync(owner)||lstatSync(owner).isSymbolicLink()){remove();continue;}
  let run:Run;try{run=JSON.parse(readFileSync(owner,'utf8'));}catch{remove();continue;}
  if(!run||run.version!==1||run.id!==entry.name||!Number.isSafeInteger(run.pid)||run.pid<=0||!/^\d+$/.test(run.identity)){remove();continue;}
  if(processIdentity(run.pid)===run.identity)continue;
  try{await finishSuiteScratch(base,run.id,true);}catch(error){
   if(!existsSync(root))continue;
   if(abandoned(root,run.id,now)){rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:100});continue;}
   throw error;
  }
 }
}
