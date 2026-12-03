import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {inspectWorkerJob,launchContainedProcess,workerJobMembership} from '../src/windows-job.ts';
import {InstalledGlassboxLauncher,type GlassboxReviewRecord} from '../src/glassbox-review.ts';
import {processIdentity} from '../src/process-identity.ts';

test('Glassbox process execution begins only after its exact process is in an owned Job Object',async t=>{
 assert.equal(process.platform,'win32');
 const root=mkdtempSync(join(tmpdir(),'hf-glassbox-contained-')),id=randomUUID(),marker=join(root,'started'),script=join(root,'probe.mjs'),receiptPath=join(root,'glassbox-process.json');
 let shutdownConfirmed=false;t.after(()=>{if(shutdownConfirmed)rmSync(root,{recursive:true,force:true});});
 const identityModule=new URL('../src/process-identity.ts',import.meta.url).href,jobModule=new URL('../src/windows-job.ts',import.meta.url).href;
 writeFileSync(script,`import {writeFileSync} from 'node:fs';import {processIdentity} from ${JSON.stringify(identityModule)};import {workerJobMembership} from ${JSON.stringify(jobModule)};
  const identity=processIdentity(process.pid);if(!identity||workerJobMembership(${JSON.stringify(id)},process.pid,identity)!=='owned')process.exit(31);
  writeFileSync(${JSON.stringify(marker)},'contained-before-first-effect');setInterval(()=>{},1000);`);
 let launched:{pid:number;identity:string}|undefined;
 try{
  launched=launchContainedProcess(id,process.execPath,['--experimental-strip-types',script],root,join(root,'glassbox.log'),receiptPath);
  assert.equal(workerJobMembership(id,launched.pid,launched.identity),'owned');
  assert.deepEqual(JSON.parse(readFileSync(receiptPath,'utf8')),{version:1,id,pid:launched.pid,identity:launched.identity,job:id});
  const deadline=Date.now()+5000;while(!existsSync(marker)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(readFileSync(marker,'utf8'),'contained-before-first-effect');
  assert.ok(inspectWorkerJob(id)>0);
 }finally{
  if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);
  const deadline=Date.now()+5000;while(inspectWorkerJob(id)>0&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
  if(launched)assert.notEqual(processIdentity(launched.pid),launched.identity,'the exact launched process must be stopped before fixture deletion');
  assert.ok(inspectWorkerJob(id)<=0,'the owned containment group must be empty before fixture deletion');
  shutdownConfirmed=true;
 }
});

test('a Glassbox bookkeeping failure drains the already contained server before returning',async t=>{
 assert.equal(process.platform,'win32');
 const root=mkdtempSync(join(tmpdir(),'hf-glassbox-bookkeeping-')),id=randomUUID(),snapshotDirectory=join(root,'snapshot'),dataDirectory=join(root,'data');
 mkdirSync(snapshotDirectory);mkdirSync(dataDirectory);let shutdownConfirmed=false,launched:{pid:number;identity:string}|undefined;
 t.after(()=>{if(shutdownConfirmed)rmSync(root,{recursive:true,force:true});});
 const entrypoint=join(root,'glassbox-fixture.mjs');writeFileSync(entrypoint,`import http from 'node:http';
  const server=http.createServer((request,response)=>{response.setHeader('content-type','application/json');response.end(JSON.stringify([{id:'fixture-review'}]));});
  server.listen(0,'127.0.0.1',()=>console.log('Glassbox running at http://localhost:'+server.address().port));setInterval(()=>{},1000);`);
 const record:GlassboxReviewRecord={id,intake:'intake',session:'session',project:'project',repo:root,mode:'working',base:'base',head:'head',snapshotId:'snapshot',
  snapshotDirectory,dataDirectory,comparisonKey:id,status:'starting',revisions:[],createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
 const launcher=new InstalledGlassboxLauncher(false),error=new Error('review record persistence failed');
 try{
  await assert.rejects(launcher.launch({record,resume:false,executable:{entrypoint,version:'fixture'},completionScript:entrypoint,database:join(root,'factory.sqlite'),
   onProcess:(pid,identity)=>{launched={pid,identity};throw error;}}),/review record persistence failed/);
  assert.ok(launched,'the launched PID and creation identity reach bookkeeping before it fails');
  assert.notEqual(processIdentity(launched.pid),launched.identity,'the exact server process has shut down');
  assert.ok(inspectWorkerJob(id)<=0,'no server descendant remains in its owned Job Object');
  assert.notEqual(workerJobMembership(id,launched.pid,launched.identity),'owned');
  shutdownConfirmed=true;
 }finally{
  if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);
  const deadline=Date.now()+5000;while(inspectWorkerJob(id)>0&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
  if(launched&&processIdentity(launched.pid)!==launched.identity&&inspectWorkerJob(id)===0)shutdownConfirmed=true;
 }
});
