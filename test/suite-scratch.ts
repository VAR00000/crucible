import {randomUUID} from 'node:crypto';
import {copyFileSync,lstatSync,mkdirSync,readdirSync,realpathSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {inspectWorkerJob,stopVerifiedTestJob} from '../src/windows-job.ts';
import {processIdentity} from '../src/process-identity.ts';
import {checkedTestRunRoot,describeTestServices,ifPresent,inspectTestRun,testEvidenceWarning,testRunId,testRunOwner,testRunRoots,
 testWrapperReceipts,type TestRun} from '../src/test-leftovers.ts';
import {writeSuiteAtomicFile} from './suite-atomic-file.ts';

export const reportLimit=5,reportBytes=1024*1024;
export function createSuiteScratch(base:string){
 mkdirSync(base,{recursive:true});
 if(lstatSync(base).isSymbolicLink())throw Error('Test scratch registry is a reparse point');
 const identity=processIdentity(process.pid);if(!identity)throw Error('Test controller identity unavailable');
 const id=randomUUID(),root=join(realpathSync.native(base),id),temporary=join(root,'tmp');
 mkdirSync(root);mkdirSync(temporary);
 const run:TestRun={version:1,id,pid:process.pid,identity};
 writeSuiteAtomicFile(join(root,'owner.json'),JSON.stringify(run));
 return {root,temporary,...run};
}

export async function finishSuiteScratch(base:string,id:string,failed:boolean,stoppedRun?:TestRun){
 const root=ifPresent(()=>checkedTestRunRoot(base,id));
 if(root===undefined)return;
 try{
  const run=testRunOwner(root,id);
  if(!run)throw Error('Missing test scratch owner (owner.json)');
  if(stoppedRun&&(run.pid!==stoppedRun.pid||run.identity!==stoppedRun.identity||processIdentity(run.pid)===run.identity))
   throw Error('Test controller ownership changed');
  const before=await inspectTestRun(root,run);
  if(before.issues.length)throw Error(before.issues.join('. '));
  if(!stoppedRun&&before.jobs.length)throw Error('Test jobs are still active: '+before.jobs.map(job=>job.id).join(', '));
  for(const job of before.jobs){
   stopVerifiedTestJob(job.id,job.owner,job.anchor,job.members);
  }
  if(before.jobs.length){
   const after=await inspectTestRun(root,run);
   if(after.issues.length||after.jobs.length||after.services.length)
    throw Error(['Test shutdown could not be verified',...after.issues,...describeTestServices(after.services)].join('. '));
  }
 }catch(error){
  console.warn(testEvidenceWarning(root,error));
  return;
 }
 const output=join(root,'output.log');
 if(failed&&ifPresent(()=>statSync(output)))ifPresent(()=>{
  const reports=join(base,'reports');mkdirSync(reports,{recursive:true});
  if(lstatSync(reports).isSymbolicLink())throw Error('Test reports directory changed');
  copyFileSync(output,join(reports,id+'.log'));
  const logs=readdirSync(reports).filter(name=>name.endsWith('.log')&&testRunId.test(name.slice(0,-4))).flatMap(name=>{
   const path=join(reports,name),stat=ifPresent(()=>statSync(path));
   return stat?[{path,mtime:stat.mtimeMs}]:[];
  }).sort((a,b)=>b.mtime-a.mtime);
  for(const {path} of logs.slice(reportLimit))ifPresent(()=>rmSync(path,{force:true}));
 });
 // Node's recursive remover unlinks junctions/symlinks instead of following them.
 // Beside parallel suites a just-exited child can hold a handle for a moment; Windows then reports EPERM or EBUSY.
 if(ifPresent(()=>checkedTestRunRoot(base,id))===root)ifPresent(()=>rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:250}));
}
const ABANDONED_MS=86400_000;
/** Reclaim old empty preparations only when no launch evidence was published. */
function abandoned(root:string,id:string,now:number):boolean{
 const stat=ifPresent(()=>statSync(root)),names=ifPresent(()=>readdirSync(root));
 if(!stat||!names)return false;
 let touched=stat.mtimeMs;
 for(const name of names)touched=Math.max(touched,ifPresent(()=>lstatSync(join(root,name)))?.mtimeMs??0);
 return now-touched>ABANDONED_MS&&!names.includes('start')&&inspectWorkerJob(id)<=0&&!!testWrapperReceipts(root).next().done;
}
export async function reapStoppedSuites(base:string,now=Date.now()){
 try{
  for(const {id,root} of testRunRoots(base,console.warn)){
   try{
    const run=testRunOwner(root,id);
    if(!run){
     if(abandoned(root,id,now)&&ifPresent(()=>checkedTestRunRoot(base,id))===root){
      ifPresent(()=>rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:100}));
      console.warn('Removed abandoned test preparation at '+root+' with no owner.json or launch evidence.');
     }else console.warn(testEvidenceWarning(root,'Missing test scratch owner (owner.json)'));
     continue;
    }
    if(processIdentity(run.pid)===run.identity)continue;
    await finishSuiteScratch(base,id,true,run);
   }catch(error){console.warn(testEvidenceWarning(root,error));}
  }
 }catch(error){console.warn(testEvidenceWarning(base,error));}
}
