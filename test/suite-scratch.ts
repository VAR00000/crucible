import {randomUUID} from 'node:crypto';
import {copyFileSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,rmSync,statSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {inspectWorkerJob,workerJobMembership} from '../src/windows-job.ts';
import {processIdentity} from '../src/process-identity.ts';
import {writeSuiteAtomicFile} from './suite-atomic-file.ts';

const uuid=/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/;
export const reportLimit=5,reportBytes=1024*1024;
interface Run {version:1;id:string;pid:number;identity:string}

// Concurrent suites can remove paths that have already been listed.
function ifPresent<T>(operation:()=>T):T|undefined{
 try{return operation();}
 catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
}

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
 writeSuiteAtomicFile(join(root,'owner.json'),JSON.stringify(run));
 return {root,temporary,...run};
}

function* wrapperReceipts(directory:string):Generator<{directory:string;started:any}>{
 for(const entry of ifPresent(()=>readdirSync(directory,{withFileTypes:true}))??[]){
  if(entry.isSymbolicLink())continue;
  const path=join(directory,entry.name);
  if(entry.isDirectory())yield* wrapperReceipts(path);
  else if(entry.name==='started.json'){
   const contents=ifPresent(()=>readFileSync(path,'utf8'));
   if(contents!==undefined)yield {directory,started:JSON.parse(contents)};
  }
 }
}

export async function finishSuiteScratch(base:string,id:string,failed:boolean,{reaping=false}={}){
 const root=reaping?ifPresent(()=>checkedRoot(base,id)):checkedRoot(base,id);
 if(root===undefined)return;
 if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);
 for(let n=0;n<50&&inspectWorkerJob(id)>0;n++)await delay(50);
 if(inspectWorkerJob(id)>0)throw Error('Test processes still alive; preserve scratch for recovery');
 // Core creates invocation workers outside the suite's OS process tree. Their
 // existing check-owner watcher binds them to the contained suite worker.
 const owner=ifPresent(()=>readFileSync(join(root,'start'),'utf8'));
 for(const {directory,started} of wrapperReceipts(root)){
  if(!uuid.test(started?.id)||!Number.isSafeInteger(started.wrapperPid)||started.wrapperPid<=0||!/^\d+$/.test(started.wrapperIdentity))continue;
  if(processIdentity(started.wrapperPid)!==started.wrapperIdentity&&inspectWorkerJob(started.id)<=0)continue;
  const contents=ifPresent(()=>readFileSync(join(directory,'check-owner.json'),'utf8'));
  const binding=contents===undefined?undefined:JSON.parse(contents);
  if(reaping&&(owner===undefined||contents===undefined))return; // Preserve scratch while worker ownership is uncertain.
  if(!owner||binding?.owner!==owner)throw Error('Unproven external test worker remains; preserve scratch');
  if(processIdentity(started.wrapperPid)===started.wrapperIdentity&&workerJobMembership(started.id,started.wrapperPid,started.wrapperIdentity)!=='owned')
   throw Error('External test containment changed; preserve scratch');
  if(inspectWorkerJob(started.id)>0)inspectWorkerJob(started.id,true);
  for(let n=0;n<50&&(processIdentity(started.wrapperPid)===started.wrapperIdentity||inspectWorkerJob(started.id)>0);n++)await delay(50);
  if(processIdentity(started.wrapperPid)===started.wrapperIdentity||inspectWorkerJob(started.id)>0)
   throw Error('External test worker remains alive; preserve scratch');
 }
 const output=join(root,'output.log');
 if(failed&&ifPresent(()=>statSync(output)))ifPresent(()=>{
  const reports=join(base,'reports');mkdirSync(reports,{recursive:true});
  if(lstatSync(reports).isSymbolicLink())throw Error('Test reports directory changed');
  copyFileSync(output,join(reports,id+'.log'));
  const logs=readdirSync(reports).filter(name=>name.endsWith('.log')&&uuid.test(name.slice(0,-4))).flatMap(name=>{
   const path=join(reports,name),stat=ifPresent(()=>statSync(path));
   return stat?[{path,mtime:stat.mtimeMs}]:[];
  }).sort((a,b)=>b.mtime-a.mtime);
  for(const {path} of logs.slice(reportLimit))ifPresent(()=>rmSync(path,{force:true}));
 });
 // Node's recursive remover unlinks junctions/symlinks instead of following them.
 // Beside parallel suites a just-exited child can hold a handle for a moment; Windows then reports EPERM or EBUSY.
 ifPresent(()=>rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:250}));
}
/** A worker wrapper recorded under this scratch directory that is still running. */
function liveWrapper(directory:string):boolean{
 for(const {started} of wrapperReceipts(directory)){
  if(Number.isSafeInteger(started?.wrapperPid)&&started.wrapperPid>0&&/^\d+$/.test(started.wrapperIdentity)&&
   processIdentity(started.wrapperPid)===started.wrapperIdentity)return true;
  if(uuid.test(started?.id)&&inspectWorkerJob(started.id)>0)return true;
 }
 return false;
}
const ABANDONED_MS=86400_000;
/** Older than a day, no live owner and no live worker: nothing can still need it. */
function abandoned(root:string,id:string,now:number):boolean{
 const stat=ifPresent(()=>statSync(root)),names=ifPresent(()=>readdirSync(root));
 if(!stat||!names)return false;
 let touched=stat.mtimeMs;
 for(const name of names)touched=Math.max(touched,ifPresent(()=>lstatSync(join(root,name)))?.mtimeMs??0);
 return now-touched>ABANDONED_MS&&inspectWorkerJob(id)<=0&&!liveWrapper(root);
}
export async function reapStoppedSuites(base:string,now=Date.now()){
 const entries=ifPresent(()=>{
  mkdirSync(base,{recursive:true});
  return readdirSync(base,{withFileTypes:true});
 });
 for(const entry of entries??[]){
  if(!entry.isDirectory()||entry.isSymbolicLink()||!uuid.test(entry.name))continue;
  const root=ifPresent(()=>checkedRoot(base,entry.name));
  if(root===undefined)continue;
  const owner=join(root,'owner.json'),stat=ifPresent(()=>lstatSync(owner));
  if(!stat||stat.isSymbolicLink()){
   if(abandoned(root,entry.name,now))ifPresent(()=>rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:100}));
   continue;
  }
  const contents=ifPresent(()=>readFileSync(owner,'utf8'));
  if(contents===undefined)continue;
  const run:Run=JSON.parse(contents);
  if(!run||run.version!==1||run.id!==entry.name||!Number.isSafeInteger(run.pid)||run.pid<=0||typeof run.identity!=='string'||!/^\d+$/.test(run.identity))
   throw Error(`Invalid test scratch owner (${owner})`);
  if(processIdentity(run.pid)===run.identity)continue;
  await finishSuiteScratch(base,run.id,true,{reaping:true});
 }
}
