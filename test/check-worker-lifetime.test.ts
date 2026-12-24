import './require-harness.ts';
import {checkRecordPath} from '../src/checks/check-records.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from './fixture-prerequisites.ts';
import {test} from 'node:test';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {HerdrAdapter,type Handle} from '../src/agents/herdr.ts';
import {serializedCheck,checkWorkspaceKey} from '../src/checks/serialized-check.ts';
import {inspectWorkerJob,stopOwnedProcess} from '../src/platform/windows-job.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {nativeLaunchIdentity,writeNativeLaunch} from '../src/platform/native-launch-environment.ts';
import {claimFixtureController,prepareFixtureController} from './live/fixture-controller.ts';
import {FactoryStore} from '../src/store.ts';
import {assertRunnerNativeEnvironment} from '../src/agents/chat.ts';
import {defaultHerdrCorePath} from '../src/agents/herdr-core-path.ts';

const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
const coreSkip=herdrCoreSkip||(process.platform!=='win32'?'Requires native Windows':!existsSync(core)&&`Herdr Core CLI is missing at ${core}`);

const wait=async(done:()=>boolean)=>{const end=Date.now()+10000;while(!done()&&Date.now()<end)await delay(20);assert.ok(done());};
async function ownerFixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-check-watch-')),workspace=join(root,'repo');mkdirSync(workspace);
 const marker=join(root,'owner'),release=join(root,'release'),payload=join(root,'owner.cjs');
 writeFileSync(payload,`const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(marker)},process.env.HERDR_FACTORY_CHECK_OWNER);
 const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(t);}},20);`);
 const spec=serializedCheck(workspace,{executable:process.execPath,args:[payload]});
 const parent=spawn(spec.executable,spec.args,{windowsHide:true,stdio:'ignore'}),identity=processIdentity(parent.pid!);
 await wait(()=>existsSync(marker));const owner=readFileSync(marker,'utf8'),[id,pid,created]=owner.split('|');
 const finish=async()=>{writeFileSync(release,'done');await wait(()=>processIdentity(parent.pid!)!==identity);};
 const cleanup=async()=>{
  if(processIdentity(Number(pid))===created&&inspectWorkerJob(id!)>0)inspectWorkerJob(id!,true);
  await wait(()=>processIdentity(parent.pid!)!==identity);
 };
 return {root,workspace,owner,id:id!,pid:Number(pid),created:created!,finish,cleanup};
}
function externalWorker(f:Awaited<ReturnType<typeof ownerFixture>>,owner:string,complete=false,codex=false){
 const id=crypto.randomUUID(),directory=join(f.root,id);mkdirSync(directory);
 const marker=join(directory,'executed'),manifest=join(directory,'invocation.json');
 writeFileSync(manifest,JSON.stringify({id,directory,cwd:f.workspace,executable:process.execPath,
  args:['-e',`require('fs').writeFileSync(${JSON.stringify(marker)},'executed');${complete?'':'setInterval(()=>{},1000)'}`],timeoutMs:0,
  ...(codex?{backend:{cli:'codex',model:testModel.modelId,reasoning:'low'}}:{})}));
 const launch=writeNativeLaunch(join(directory,'launch.mjs'),fileURLToPath(new URL('../src/invocation-worker.ts',import.meta.url)),[manifest],
  {...process.env,HERDR_FACTORY_CHECK_OWNER:owner});
 const child=spawn(process.execPath,[launch],{windowsHide:true,stdio:'ignore'});
 return {id,directory,marker,child,identity:processIdentity(child.pid!)};
}

test('an externally created worker follows normal check completion and watcher loss without retaining helpers',async()=>{
 const f=await ownerFixture();let worker:ReturnType<typeof externalWorker>|undefined;
 try{
  worker=externalWorker(f,f.owner,true);await wait(()=>existsSync(join(worker!.directory,'result.json')));
  await wait(()=>processIdentity(worker!.child.pid!)!==worker!.identity);
  assert.equal(JSON.parse(readFileSync(join(worker.directory,'result.json'),'utf8')).exitCode,0);
  const firstWatcher=JSON.parse(readFileSync(join(worker.directory,'check-owner.json'),'utf8'));
  // The watcher exits after its worker; off Windows no Job Object closes them together.
  await wait(()=>processIdentity(firstWatcher.pid)!==firstWatcher.identity);assert.ok(inspectWorkerJob(worker.id)<=0);
  assert.equal(processIdentity(f.pid),f.created,'Normal worker completion must preserve its check owner');
  worker=externalWorker(f,f.owner);await wait(()=>existsSync(join(worker!.directory,'child.json')));
  const watcher=JSON.parse(readFileSync(join(worker.directory,'check-owner.json'),'utf8'));
  stopOwnedProcess(watcher.pid,watcher.identity);
  await wait(()=>inspectWorkerJob(worker!.id)<=0);await wait(()=>processIdentity(worker!.child.pid!)!==worker!.identity);
  assert.equal(processIdentity(f.pid),f.created,'Watcher loss must stop only its invocation');
  worker=externalWorker(f,f.owner);await wait(()=>existsSync(join(worker!.directory,'child.json')));
  await f.finish();await wait(()=>inspectWorkerJob(worker!.id)<=0);
  await wait(()=>processIdentity(worker!.child.pid!)!==worker!.identity);
 }finally{if(worker&&inspectWorkerJob(worker.id)>0)inspectWorkerJob(worker.id,true);await f.cleanup();}
});

test('invalid or stale check ownership denies ordinary and Codex payloads before execution',async()=>{
 const f=await ownerFixture();
 try{
  for(const owner of ['invalid',`${f.id}|${f.pid}|1`,`${crypto.randomUUID()}|${f.pid}|${f.created}`,`${f.id}|${process.pid}|${processIdentity(process.pid)}`]){
   for(const codex of [false,true]){
    const worker=externalWorker(f,owner,false,codex);
    try{
     await wait(()=>existsSync(join(worker.directory,'result.json')));await wait(()=>processIdentity(worker.child.pid!)!==worker.identity);
     assert.notEqual(JSON.parse(readFileSync(join(worker.directory,'result.json'),'utf8')).exitCode,0);
     assert.equal(existsSync(worker.marker),false);assert.ok(inspectWorkerJob(worker.id)<=0);
    }finally{if(inspectWorkerJob(worker.id)>0)inspectWorkerJob(worker.id,true);}
   }
  }
  await f.finish();const worker=externalWorker(f,f.owner);
  await wait(()=>existsSync(join(worker.directory,'result.json')));assert.equal(existsSync(worker.marker),false);
  await wait(()=>processIdentity(worker.child.pid!)!==worker.identity);assert.ok(inspectWorkerJob(worker.id)<=0);
 }finally{await f.cleanup();}
});

test('stopping a check also contains its Core-created worker and preserves an unrelated worker',
 {skip:coreSkip},async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-check-core-')),workspace=join(root,'repo');mkdirSync(workspace);
 const marker=join(root,'worker.json'),payload=join(root,'payload.mjs');
 writeFileSync(payload,`import {HerdrAdapter} from ${JSON.stringify(new URL('../src/agents/herdr.ts',import.meta.url).href)};
 import {writeFileSync} from 'node:fs';
 const handle=await new HerdrAdapter(${JSON.stringify(core)}).launch({id:crypto.randomUUID(),directory:${JSON.stringify(join(root,'worker'))},
 cwd:${JSON.stringify(workspace)},executable:process.execPath,args:['-e','setInterval(()=>{},1000)'],timeoutMs:0});
 writeFileSync(${JSON.stringify(marker)},JSON.stringify(handle));setInterval(()=>{},1000);`);
 const adapter=new HerdrAdapter(core,{...process.env,HERDR_FACTORY_CHECK_OWNER:undefined});
 const unrelated=await adapter.launch({id:crypto.randomUUID(),directory:join(root,'unrelated'),cwd:workspace,
  executable:process.execPath,args:['-e','setInterval(()=>{},1000)'],timeoutMs:0});
 const spec=serializedCheck(workspace,{executable:process.execPath,args:[payload]});
 const parent=spawn(spec.executable,spec.args,{windowsHide:true,stdio:'ignore'}),identity=processIdentity(parent.pid!);
 let handle:Handle|undefined,owner:string[]|undefined;
 try{
  const deadline=Date.now()+15000;
  while((!existsSync(marker)||!existsSync(join(root,'worker','child.json'))||!existsSync(join(root,'unrelated','child.json')))&&Date.now()<deadline)await delay(20);
  assert.ok(existsSync(marker),'The check must launch its actual Core worker');handle=JSON.parse(readFileSync(marker,'utf8'));
  assert.ok(existsSync(join(root,'worker','child.json')));assert.ok(existsSync(join(root,'unrelated','child.json')));
  owner=readFileSync(checkRecordPath(checkWorkspaceKey(workspace)+'.owner'),'utf8').trim().split(/\r?\n/);
  assert.equal(processIdentity(Number(owner[1])),owner[2]);assert.ok(inspectWorkerJob(handle!.id)>0);
  inspectWorkerJob(owner[0]!,true);
  const stopped=Date.now()+3000;while(inspectWorkerJob(handle!.id)>0&&Date.now()<stopped)await delay(20);
  assert.ok(inspectWorkerJob(handle!.id)<=0,'A stopped check must not leave its Core-created worker alive');
  assert.ok(inspectWorkerJob(unrelated.id)>0,'The independent Core worker must remain alive');
 }finally{
  if(!handle&&existsSync(marker))handle=JSON.parse(readFileSync(marker,'utf8'));
  const ownerFile=checkRecordPath(checkWorkspaceKey(workspace)+'.owner');
  if(!owner&&existsSync(ownerFile))owner=readFileSync(ownerFile,'utf8').trim().split(/\r?\n/);
  if(owner&&inspectWorkerJob(owner[0]!)>0)inspectWorkerJob(owner[0]!,true);
  if(handle)await adapter.stop(handle);
  await adapter.stop(unrelated);
  for(let n=0;n<100&&processIdentity(parent.pid!)===identity;n++)await delay(20);
  assert.notEqual(processIdentity(parent.pid!),identity,'The exact check launcher must exit');
 }
});

test('an abruptly exited live fixture controller stops its Core worker without stopping an unrelated worker',
 {skip:coreSkip},async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-fixture-controller-')),workspace=join(root,'repo');mkdirSync(workspace);
 const marker=join(root,'controller-worker.json'),script=join(root,'fixture-controller.mjs'),control={id:'lifecycle-test',mode:'codex'};
 writeFileSync(join(root,'control.json'),JSON.stringify(control,null,2));
 const workerId=crypto.randomUUID(),workerDirectory=join(root,'fixture-worker');
 writeFileSync(script,`import {HerdrAdapter} from ${JSON.stringify(new URL('../src/agents/herdr.ts',import.meta.url).href)};
 import {claimFixtureController,prepareFixtureController} from ${JSON.stringify(new URL('./live/fixture-controller.ts',import.meta.url).href)};
 import {nativeLaunchIdentity} from ${JSON.stringify(new URL('../src/platform/native-launch-environment.ts',import.meta.url).href)};
 import {writeFileSync} from 'node:fs';
 const root=${JSON.stringify(root)},control=${JSON.stringify(control)},launchFingerprint=nativeLaunchIdentity().nativeEnvironment,claim=prepareFixtureController(root,control);claimFixtureController(claim);const workerFingerprint=nativeLaunchIdentity(claim.environment).nativeEnvironment;
 if(nativeLaunchIdentity().nativeEnvironment!==launchFingerprint)throw Error('Fixture controller changed the native launch environment');
 const handle=await new HerdrAdapter(${JSON.stringify(core)},claim.environment).launch({id:${JSON.stringify(workerId)},directory:${JSON.stringify(workerDirectory)},
  cwd:${JSON.stringify(workspace)},executable:process.execPath,args:['-e',${JSON.stringify(`setInterval(()=>{},1000)`)}],timeoutMs:0});
 writeFileSync(${JSON.stringify(marker)},JSON.stringify({handle,claim,launchFingerprint,workerFingerprint}));setInterval(()=>{},1000);`);
 const unrelatedId=crypto.randomUUID(),unrelatedDirectory=join(root,'unrelated');
 const env:NodeJS.ProcessEnv={...process.env,HERDR_CORE_PATH:core};delete env.HERDR_FACTORY_CHECK_OWNER;
 const unrelated=await new HerdrAdapter(core,{...env,HERDR_FACTORY_CHECK_OWNER:undefined}).launch({id:unrelatedId,directory:unrelatedDirectory,
  cwd:workspace,executable:process.execPath,args:['-e','setInterval(()=>{},1000)'],timeoutMs:0});
 const driver=spawn(process.execPath,['--experimental-strip-types',script],{cwd:workspace,env,windowsHide:true,stdio:'ignore'}),driverIdentity=processIdentity(driver.pid!);
 assert.ok(driverIdentity);let handle:Handle|undefined;
 try{
  const deadline=Date.now()+15000;
  while((!existsSync(marker)||!existsSync(join(workerDirectory,'child.json'))||!existsSync(join(unrelatedDirectory,'child.json')))&&Date.now()<deadline)await delay(20);
  assert.ok(existsSync(marker),'The fixture controller must launch its actual Core worker');
  const actual=JSON.parse(readFileSync(marker,'utf8'));handle=actual.handle;assert.ok(handle);assert.equal(handle.id,workerId);
  assert.equal(actual.claim.pid,driver.pid);assert.equal(actual.claim.identity,driverIdentity);
  assert.ok(existsSync(join(workerDirectory,'check-owner.json')),'The Core worker must confirm the exact fixture controller watcher');
  const watcher=JSON.parse(readFileSync(join(workerDirectory,'check-owner.json'),'utf8'));
  assert.equal(watcher.owner,`${actual.claim.id}|${actual.claim.pid}|${actual.claim.identity}`,'Core must receive the exact controller identity metadata');
  assert.equal(processIdentity(watcher.pid),watcher.identity,'The watcher file must identify its own helper process');
  assert.equal(actual.launchFingerprint,nativeLaunchIdentity(env).nativeEnvironment,'The caller native launch environment must remain unchanged');
  assert.equal(actual.workerFingerprint,nativeLaunchIdentity({...env,HERDR_FACTORY_CHECK_OWNER:`${actual.claim.id}|${actual.claim.pid}|${actual.claim.identity}`}).nativeEnvironment,
   'The worker launch fingerprint must bind only the exact controller identity metadata');
  assert.ok(inspectWorkerJob(workerId)>0);
  assert.ok(inspectWorkerJob(unrelatedId)>0,'The unrelated worker must be live before the controller exits');
  assert.equal(stopOwnedProcess(driver.pid!,driverIdentity),'stopped');
  const stopped=Date.now()+2000;while(inspectWorkerJob(workerId)>0&&Date.now()<stopped)await delay(20);
  assert.ok(inspectWorkerJob(workerId)<=0,'The Core worker must stop when its exact fixture controller exits');
  assert.ok(inspectWorkerJob(unrelatedId)>0,'Controller cleanup must preserve the unrelated Core worker');
 }finally{
  if(processIdentity(driver.pid!)===driverIdentity)stopOwnedProcess(driver.pid!,driverIdentity);
  if(inspectWorkerJob(workerId)>0)inspectWorkerJob(workerId,true);
  await new HerdrAdapter(core,{...env,HERDR_FACTORY_CHECK_OWNER:undefined}).stop(unrelated);
  for(let n=0;n<100&&processIdentity(driver.pid!)===driverIdentity;n++)await delay(20);
  assert.notEqual(processIdentity(driver.pid!),driverIdentity,'The exact fixture controller must exit');
 }
});

test('malformed or stale fixture control is rejected before claiming a controller or launching workers',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-fixture-controller-admission-')),control={id:'admission-test'};
 writeFileSync(join(root,'control.json'),JSON.stringify({...control,stale:true},null,2));
 assert.throws(()=>prepareFixtureController(root,control),/control changed/i);
 assert.equal(existsSync(join(root,'controller-claim.json')),false,'Rejected control must not claim a controller');
 const claimPath=join(root,'controller-claim.json'),stale={version:1,id:crypto.randomUUID(),pid:process.pid,identity:processIdentity(process.pid),controlSha256:'stale'};
 writeFileSync(claimPath,JSON.stringify(stale));
 assert.throws(()=>claimFixtureController(prepareFixtureController(root,{...control,stale:true})),/already exists|EEXIST/i);
 assert.equal(readFileSync(claimPath,'utf8'),JSON.stringify(stale),'Stale claim evidence must be preserved');
 assert.equal(inspectWorkerJob(stale.id),-1,'Rejected stale admission must not create or launch a worker job');
});

test('normal fixture controller completion leaves no Core worker or watcher behind',
 {skip:coreSkip},async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-fixture-controller-complete-')),workspace=join(root,'repo');mkdirSync(workspace);
 const control={id:'normal-completion-test'},script=join(root,'fixture-controller.mjs'),done=join(root,'done.json');
 writeFileSync(join(root,'control.json'),JSON.stringify(control,null,2));
 const workerId=crypto.randomUUID(),workerDirectory=join(root,'fixture-worker'),payload=join(root,'payload.txt');
 writeFileSync(script,`import {HerdrAdapter} from ${JSON.stringify(new URL('../src/agents/herdr.ts',import.meta.url).href)};
 import {claimFixtureController,prepareFixtureController} from ${JSON.stringify(new URL('./live/fixture-controller.ts',import.meta.url).href)};
 import {writeFileSync} from 'node:fs';import {setTimeout as delay} from 'node:timers/promises';
 const root=${JSON.stringify(root)},control=${JSON.stringify(control)},claim=prepareFixtureController(root,control);claimFixtureController(claim);
 const adapter=new HerdrAdapter(${JSON.stringify(core)},claim.environment),handle=await adapter.launch({id:${JSON.stringify(workerId)},directory:${JSON.stringify(workerDirectory)},
  cwd:${JSON.stringify(workspace)},executable:process.execPath,args:['-e',${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(payload)},'completed')`)}],timeoutMs:0});
 let result,deadline=Date.now()+10000;do{result=await adapter.observe(handle);if(result.state==='running')await delay(20);}while(result.state==='running'&&Date.now()<deadline);
 if(result.state!=='completed'||result.exitCode!==0)throw Error('Core worker did not complete normally: '+JSON.stringify(result));
 await adapter.stop(handle);writeFileSync(${JSON.stringify(done)},JSON.stringify({claim,handle,result}));`);
  const env:NodeJS.ProcessEnv={...process.env,HERDR_CORE_PATH:core};delete env.HERDR_FACTORY_CHECK_OWNER;
 const driver=spawn(process.execPath,['--experimental-strip-types',script],{cwd:workspace,env,windowsHide:true,stdio:['ignore','ignore','pipe']}),identity=processIdentity(driver.pid!);
 let errors='';driver.stderr?.on('data',(data:Buffer)=>{errors=(errors+data.toString('utf8')).slice(-4000);});
 try{
  const deadline=Date.now()+40000;while(!existsSync(done)&&processIdentity(driver.pid!)===identity&&Date.now()<deadline)await delay(20);
  assert.ok(existsSync(done),`Normal fixture completion failed: ${errors}`);
  const result=JSON.parse(readFileSync(done,'utf8'));assert.equal(result.handle.id,workerId);assert.equal(result.result.exitCode,0);
  await wait(()=>processIdentity(driver.pid!)!==identity);
  assert.ok(existsSync(payload));assert.ok(inspectWorkerJob(workerId)<=0,'Normal completion must close the invocation worker job');
  const watcher=JSON.parse(readFileSync(join(workerDirectory,'check-owner.json'),'utf8'));
  assert.notEqual(processIdentity(watcher.pid),watcher.identity,'Normal completion must not retain its controller watcher');
 }finally{
  if(processIdentity(driver.pid!)===identity)stopOwnedProcess(driver.pid!,identity!);
  if(inspectWorkerJob(workerId)>0)inspectWorkerJob(workerId,true);
  for(let n=0;n<100&&processIdentity(driver.pid!)===identity;n++)await delay(20);
  assert.notEqual(processIdentity(driver.pid!),identity,'The exact fixture controller must exit');
 }
});

test('Runner lease fingerprints the exact controller-bound worker environment',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-fixture-controller-lease-')),control={id:'lease-test'};
 writeFileSync(join(root,'control.json'),JSON.stringify(control,null,2));
 const controller=prepareFixtureController(root,control),store=new FactoryStore(join(root,'factory.sqlite'));
 const previous=process.env.HERDR_FACTORY_CHECK_OWNER;
 process.env.HERDR_FACTORY_CHECK_OWNER=`${controller.id}|${controller.pid}|${controller.identity}`;
 try{
  const release=store.claimRunner();
  try{claimFixtureController(controller);assert.equal(nativeLaunchIdentity().nativeEnvironment,nativeLaunchIdentity(controller.environment).nativeEnvironment,
   'Controller and Runner native launch environments must match');
   assert.equal(store.runnerOwner()?.nativeEnvironment,nativeLaunchIdentity(controller.environment).nativeEnvironment,
   'The Runner lease must bind the exact controller/MCP worker environment');assertRunnerNativeEnvironment(store);}
  finally{release();}
 }finally{if(previous===undefined)delete process.env.HERDR_FACTORY_CHECK_OWNER;else process.env.HERDR_FACTORY_CHECK_OWNER=previous;store.close();}
});
