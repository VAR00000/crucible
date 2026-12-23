import {randomUUID} from 'node:crypto';
import {copyFileSync,lstatSync,mkdirSync,readdirSync,realpathSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {processIdentity} from '../src/platform/process-identity.ts';
import {checkedTestRunRoot,ifPresent,testEvidenceWarning,testRunId,testRunOwner,type TestRun} from '../src/install/test-leftovers.ts';
import {pruneTestScratch,verifyTestShutdown} from '../src/install/test-scratch.ts';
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
  await verifyTestShutdown(root,run,!!stoppedRun);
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

export const reapStoppedSuites=(base:string,now=Date.now())=>pruneTestScratch([base],{now});
