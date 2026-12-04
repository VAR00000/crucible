import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {FactoryStore} from '../src/store.ts';
import {lastWorkerExit,recordMissingWorkerExit,workerEvents,workerLogger} from '../src/worker-log.ts';
import {recoverMissingWorker,restartStatus,WorkerSupervisor} from '../src/worker-supervision.ts';
import {activationInProgress,lockInstallationStartup,lockWorkerStartup,ownsWorker,workerInstallation} from '../src/worker-ownership.ts';
import {canonicalPath} from '../src/path-identity.ts';
import {processIdentity} from '../src/process-identity.ts';
import {workerPaneName} from '../src/chat.ts';
import {factoryTaskQueue} from '../src/worker-queue.ts';

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.ts',import.meta.url));
const workerStartup = new URL('../src/temporal/worker-startup.mjs',import.meta.url);

test('every generated worker pane name fits the Herdr name rules',()=>{
  const states=['state','has spaces / Unicode-é',...Array.from({length:256},(_,index)=>join(tmpdir(),String(index)))];
  const names=states.map(workerPaneName);
  for(const name of names){
    assert.match(name,/^[a-z0-9][a-z0-9._-]{0,31}$/);
    assert.doesNotMatch(name,/^[a-z]\d+$/);
  }
  assert.equal(new Set(names).size,states.length);
  assert.equal(workerPaneName(states[0]!),names[0]);
});

test('a copied main-era worker record cannot fence the original worker',async t=>{
  if(process.platform!=='win32') return t.skip('Windows process identity is required');
  const root=mkdtempSync(join(tmpdir(),'hf-worker-copy-')), state=join(root,'state'), copy=join(root,'copy');
  mkdirSync(state);mkdirSync(copy);
  const file=join(state,'factory.sqlite'), database=join(copy,'factory.sqlite');
  new FactoryStore(file).close();
  const environment={...process.env,PATH:root};
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {DatabaseSync} from 'node:sqlite';
    import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
    const file=${JSON.stringify(file)};
    const store=new FactoryStore(file);
    store.claimRunner({address:'127.0.0.1:1',namespace:'default',taskQueue:${JSON.stringify(factoryTaskQueue(canonicalPath(file)))},identity:'fixture'},${JSON.stringify(canonicalPath(workerInstallation))});
    const db=new DatabaseSync(file);db.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close();
    console.log('ready');setInterval(()=>{},1000);
  `],{env:environment,windowsHide:true,stdio:['ignore','pipe','inherit']});
  const exited=once(child,'exit');
  try{
    await Promise.race([once(child.stdout,'data'),exited.then(()=>{throw Error('Legacy worker fixture exited early');})]);
    copyFileSync(file,database);
    const original=new FactoryStore(file,{readOnly:true}), replica=new FactoryStore(database);
    try {
      assert.equal(ownsWorker(state,original.runnerOwner()),true);
      const {replaceStaleTemporalWorker}=await import(workerStartup.href);
      await assert.rejects(replaceStaleTemporalWorker(replica,copy),/ownership could not be verified/);
      assert.equal(original.runnerIsAlive(),true);
      assert.equal(ownsWorker(copy,replica.runnerOwner()),false);
    } finally {original.close();replica.close();}
  }finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exited;
    rmSync(root,{recursive:true,force:true});
  }
});

test('an activation marker stops blocking worker start after its owner dies',async t=>{
  if(process.platform!=='win32') return t.skip('Windows process identity is required');
  const root=mkdtempSync(join(tmpdir(),'hf-dead-activation-'));
  const marker=join(root,'.factory','activate.lock');
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {writeFileSync} from 'node:fs';
    import {lockInstallationStartup} from ${JSON.stringify(new URL('../src/worker-ownership.ts',import.meta.url).href)};
    import {processIdentity} from ${JSON.stringify(new URL('../src/process-identity.ts',import.meta.url).href)};
    const gate=await lockInstallationStartup(${JSON.stringify(root)});
    writeFileSync(${JSON.stringify(marker)},JSON.stringify({pid:process.pid,identity:processIdentity(process.pid)}));
    console.log('marked');setInterval(()=>{},1000);
  `],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  const exited=once(child,'exit');
  try {
    await Promise.race([once(child.stdout,'data'),exited.then(()=>{throw Error('Activation fixture exited early');})]);
    assert.equal(activationInProgress(root),true);
    assert.equal(await lockInstallationStartup(root,false),undefined);
    child.kill();await exited;
    assert.equal(activationInProgress(root),false);
    const gate=await lockInstallationStartup(root,false);
    assert.ok(gate);gate.close();
    assert.equal(existsSync(marker),true,'startup must preserve a marker created by another process');
  }finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exited;
    rmSync(root,{recursive:true,force:true});
  }
});

for(const reason of ['requested stop','activation'])test(`a paused goal does not restart after ${reason}`,async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-worker-stopped-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try {
    const release=store.claimRunner({address:'127.0.0.1:1',namespace:'default',taskQueue:'fixture',identity:'test'},
      canonicalPath(workerInstallation),{state});
    const {pid,identity}=store.runnerOwner()!;
    release();
    workerLogger(state)('exit',{pid,identity,reason});
    const banner=/stopped on request.*crucible run --intake paused/;
    assert.match(await recoverMissingWorker(store,state,'paused')??'',banner);
    assert.match(new WorkerSupervisor().update(state,store,'paused')??'',banner);
    assert.ok(!workerEvents(state).some(event=>event.event==='restart'));
    release();
  } finally {store.close();}
});

test('a running goal is eligible for recovery after a legacy worker releases its row',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-worker-released-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try {
    store.registerProject({id:'fixture',repo:state,target:'main',checks:[]});
    const intake=store.createIntake('fixture','Retain the goal');
    const release=store.claimRunner({address:'127.0.0.1:1',namespace:'default',taskQueue:factoryTaskQueue(canonicalPath(store.filename)),identity:'test'},
      canonicalPath(workerInstallation));
    release();
    assert.equal(store.runnerOwner(),undefined);
    assert.equal(await recoverMissingWorker(store,state,undefined),undefined);
    assert.deepEqual(workerEvents(state),[]);
    assert.match(await recoverMissingWorker(store,state,intake.id)??'',/Waiting to retry.*no longer has a recovery route/);
    assert.equal(workerEvents(state).filter(event=>event.event==='restart').length,1);
  }finally{store.close();}
});

test('a startup refused by the old activation marker does not pause recovery of a legacy worker',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-worker-upgrade-recovery-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try {
    store.registerProject({id:'fixture',repo:state,target:'main',checks:[]});
    const intake=store.createIntake('fixture','Retain the goal');
    const release=store.claimRunner({address:'127.0.0.1:1',namespace:'default',taskQueue:factoryTaskQueue(canonicalPath(store.filename)),identity:'test'},
      canonicalPath(workerInstallation));
    release();
    workerLogger(state)('exit',{pid:process.pid,reason:'activation'});
    assert.equal(await recoverMissingWorker(store,state,undefined),undefined);
    assert.match(await recoverMissingWorker(store,state,intake.id)??'',/Waiting to retry.*no longer has a recovery route/);
    assert.equal(workerEvents(state).filter(event=>event.event==='restart').length,1);
  }finally{store.close();}
});

test('read-only commands and foreign checkout or state cannot replace a live worker', async t=>{
  if(process.platform!=='win32') return t.skip('Windows process identity is required');
  const root=mkdtempSync(join(tmpdir(),'hf-worker-guard-'));
  const state=join(root,'state'), other=join(root,'other'), foreign=join(root,'foreign');
  for(const path of [state,other,foreign])mkdirSync(path);
  const file=join(state,'factory.sqlite'),store=new FactoryStore(file);
  const environment={...process.env,LOCALAPPDATA:root,HERDR_FACTORY_DASHBOARD:'off',CRUCIBLE_STATE:other,CRUCIBLE_DASHBOARD_PORT:'18241'};
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
    const store=new FactoryStore(${JSON.stringify(file)});
    store.claimRunner({address:'127.0.0.1:1',namespace:'default',taskQueue:'fixture',identity:'fixture'},${JSON.stringify(foreign.toLowerCase())});
    console.log('ready');setInterval(()=>{},1000);
  `],{env:{...environment,PATH:root},windowsHide:true,stdio:['ignore','pipe','inherit']});
  const exited=once(child,'exit');
  try{
    await Promise.race([once(child.stdout,'data'),exited.then(()=>{throw Error('Worker fixture exited before claiming the state');})]);
    const owner=store.runnerOwner();
    assert.ok(owner && store.runnerIsAlive());
    const run=(...args:string[])=>execute(process.execPath,[cli,...args],{cwd:root,env:environment,timeout:15_000,windowsHide:true});
    const project=join(root,'project.json');
    writeFileSync(project,JSON.stringify({id:'fixture',repo:root,target:'main',checks:[]}));
    await run('config');
    await run('config','--state',state);
    await run('config',project);
    workerLogger(state)('exit',{reason:'previous worker disappeared'});
    assert.equal((await run('status','--state',state)).stderr,'');
    await run('conversation','--state',state);
    await assert.rejects(run('dashboard','--no-open','--state',state),{code:1,stderr:/owned by another checkout/});
    assert.equal((await run('status','--state',other)).stderr,'');
    assert.deepEqual(store.runnerOwner(),owner);
    assert.ok(store.runnerIsAlive());
    const {replaceStaleTemporalWorker}=await import(workerStartup.href);
    await assert.rejects(replaceStaleTemporalWorker(store,other),/different state/);
    await assert.rejects(replaceStaleTemporalWorker(store,state),/another checkout/);
    const missingState={code:1,stderr:/--state requires a value/};
    await assert.rejects(run('config','--state'),missingState);
    await assert.rejects(run('--state'),missingState);
    assert.deepEqual(store.runnerOwner(),owner);
    assert.ok(store.runnerIsAlive());
  }finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exited;
    store.close();
    rmSync(root,{recursive:true,force:true});
  }
});

test('status advises a worker only when the selected work needs one',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-worker-status-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const id=(()=>{
    try{
      store.registerProject({id:'fixture',repo:state,target:'main',checks:[]});
      assert.equal(store.runnerIsAlive(),false);
      return store.createIntake('fixture','Check a retained goal').id;
    }finally{store.close();}
  })();
  workerLogger(state)('exit',{reason:'fixture worker stopped'});
  const readback=new URL('../src/temporal-assignment-status.ts',import.meta.url).href;
  const rpc=new URL('../src/temporal-rpc.ts',import.meta.url).href;
  const temporal=import.meta.resolve('@temporalio/client');
  const fixture=join(state,'readback.mjs');
  writeFileSync(fixture,`
    export * from ${JSON.stringify(readback)};
    import {TemporalRpcError} from ${JSON.stringify(rpc)};
    import {WorkflowNotFoundError} from ${JSON.stringify(temporal)};
    export async function activeWorkerIntake(){
      if(process.env.FIXTURE_TEMPORAL_STATUS==='RUNNING')return ${JSON.stringify(id)};
    }
    export async function inspectTemporalIntake(_store,_id,_address,outcome,{onGoalRunning}){
      const status=process.env.FIXTURE_TEMPORAL_STATUS;
      if(status==='UNAVAILABLE')throw new TemporalRpcError('Describe',new Error('fixture outage'));
      if(status==='HISTORY_UNAVAILABLE')throw new WorkflowNotFoundError('history expired','fixture');
      if(status==='PLANNING')return {status:'RUNNING',workflowType:'intakeTurnWorkflow'};
      if(outcome==='completed-outcome'){
        onGoalRunning?.(true);
        return {status:'COMPLETED'};
      }
      return {status};
    }
  `);
  const preload=join(state,'preload.mjs');
  writeFileSync(preload,`
    import {registerHooks} from 'node:module';
    registerHooks({resolve(specifier,context,nextResolve){
      if(context.parentURL===${JSON.stringify(pathToFileURL(cli).href)} && specifier==='./temporal-assignment-status.ts')
        return nextResolve(${JSON.stringify(pathToFileURL(fixture).href)},context);
      return nextResolve(specifier,context);
    }});
  `);
  const runStatus=(status:string,...args:string[])=>execute(process.execPath,
    ['--no-warnings','--import',pathToFileURL(preload).href,cli,'status',...args,'--state',state],{
      cwd:state,env:{...process.env,LOCALAPPDATA:state,HERDR_FACTORY_DASHBOARD:'off',FIXTURE_TEMPORAL_STATUS:status},
      windowsHide:true,timeout:15_000,
    });
  for(const status of ['COMPLETED','CANCELLED','RUNNING','PLANNING','UNAVAILABLE','COMPLETED_OUTCOME','HISTORY_UNAVAILABLE']){
    const outcome=status==='COMPLETED_OUTCOME'?['completed-outcome']:[];
    const {stdout,stderr}=await runStatus(status,'--intake',id,...outcome);
    assert.equal(JSON.parse(stdout).status,status==='PLANNING'?'RUNNING':outcome.length?'COMPLETED':status);
    if(['COMPLETED','CANCELLED','HISTORY_UNAVAILABLE'].includes(status))assert.doesNotMatch(stderr,/worker/i);
    else {
      assert.match(stderr,/^No worker is running for this state/m);
      assert.match(stderr,/fixture worker stopped/);
    }
  }
  const idle=await runStatus('COMPLETED');
  assert.equal(JSON.parse(idle.stdout).goals[0].intake,id);
  assert.equal(idle.stderr,'');

  const log=workerLogger(state);
  for(let n=0;n<3;n++)log('restart');
  log('restart-failed',{detail:'fixture restart failed'});
  const active=await runStatus('RUNNING');
  assert.match(active.stderr,/^Factory worker restarts are failing.*fixture restart failed/m);
  assert.match(active.stderr,new RegExp(`^No worker is running for this state.*crucible run --intake ${id} --state`,'m'));
  assert.match(active.stderr,/^Last Factory worker exit at .*fixture worker stopped/m);
});

test('the restart limit and exponential delay survive a fresh read of the worker log',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-worker-log-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const log=workerLogger(root);
  log('exit',{pid:42,code:17,reason:'crash',detail:'last error\ncontinued'});
  log('restart');
  log('restart-failed',{detail:'Herdr refused launch'});
  const events=workerEvents(root), first=Date.parse(events.at(-2)!.at);
  assert.match(lastWorkerExit(events)!,/\(code 17\): crash .*last error continued$/);
  assert.match(restartStatus(events,first+4_999)!,/Waiting to retry.*Herdr refused launch/);
  assert.equal(restartStatus(events,first+5_000),undefined);
  log('restart');
  const two=workerEvents(root), second=Date.parse(two.at(-1)!.at);
  assert.match(restartStatus(two,second+9_999)!,/Waiting to retry/);
  assert.equal(restartStatus(two,second+10_000),undefined);
  log('restart');
  log('restart-failed',{detail:'worker exited before claiming ownership'});
  const three=workerEvents(root), third=Date.parse(three.at(-2)!.at);
  assert.match(restartStatus(three,third)!,/restarts are failing.*3 attempts.*worker exited before claiming/);
  assert.equal(restartStatus(three,third+5*60_000),undefined);

  const gate=await lockWorkerStartup(root);
  assert.ok(gate);
  try {assert.equal(await lockWorkerStartup(root,false),undefined);}
  finally {gate.close();}
  (await lockWorkerStartup(root,false))?.close();
});

test('the checkout-wide startup gate excludes activation while a worker claims and starts',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-worker-activation-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const startup=await lockInstallationStartup(root);
  assert.ok(startup);
  try {assert.equal(await lockInstallationStartup(root,false),undefined);}
  finally {startup.close();}
  const activation=await lockInstallationStartup(root,false);
  assert.ok(activation);
  activation.close();
});

for(const retained of [true,false])test(`an externally killed worker has one exit record ${retained?'with its owner row':'after releasing its owner row'}`,async t=>{
  if(process.platform!=='win32') return t.skip('Windows process identity is required');
  const root=mkdtempSync(join(tmpdir(),'hf-worker-exit-'));
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
  const exited=once(child,'exit');
  try{
    const pid=child.pid!;
    const identity=processIdentity(pid)!;
    assert.ok(identity);
    const owner={pid,identity,installation:canonicalPath(workerInstallation),state:canonicalPath(root),
      temporal:{address:'fixture',namespace:'default',taskQueue:'fixture',identity:'test'}};
    workerLogger(root)('start',{pid,identity});
    workerLogger(root)('stop-request',{pid,identity,reason:'activation'});
    await recordMissingWorkerExit(root,retained?owner:undefined);
    assert.equal(lastWorkerExit(workerEvents(root)),undefined);
    child.kill();
    await exited;
    await recordMissingWorkerExit(root,retained?owner:undefined);
    await recordMissingWorkerExit(root,retained?owner:undefined);
    const events=workerEvents(root);
    assert.equal(events.filter(item=>item.event==='exit').length,1);
    assert.match(lastWorkerExit(events)!,/exit code unavailable\): activation$/);
  }finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exited;
    rmSync(root,{recursive:true,force:true});
  }
});
