import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir,uptime} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {registerHooks} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {FactoryStore,TEMPORAL_WORKER_PROTOCOL} from '../src/store.ts';
import {stateTaskQueue} from '../src/runtime/worker-queue.ts';
import {lastWorkerExit,recordMissingWorkerExit,recordSupervisedWorkerExit,workerEvents,workerLogger,workerTerminalExit} from '../src/runtime/worker-log.ts';
import {recoverMissingWorker,restartStatus,WorkerSupervisor} from '../src/runtime/worker-supervision.ts';
import {activationInProgress,lockInstallationStartup,lockWorkerStartup,ownsWorker,workerInstallation} from '../src/worker-ownership.ts';
import {canonicalPath} from '../src/platform/path-identity.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {workerPaneName} from '../src/agents/chat.ts';
import {factoryTaskQueue} from '../src/runtime/worker-queue.ts';
import {writeNativeLaunch} from '../src/platform/native-launch-environment.ts';
import {stopOwnedProcess} from '../src/platform/windows-job.ts';

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.ts',import.meta.url));
const workerStartup = new URL('../src/temporal/worker-startup.mjs',import.meta.url);

test('Core receives one executable and one launcher for a supervised worker',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-worker-core-launch-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const entry=join(state,'worker.mjs');
  writeFileSync(entry,"import {writeSync} from 'node:fs'; writeSync(2,'fixture native stderr\\n');");
  writeFileSync(join(state,'run'),`
    const {spawnSync} = require('node:child_process');
    const [node, launcher] = process.argv.slice(-2);
    if (node !== process.execPath || !launcher.endsWith('.mjs')) throw Error('Expected Node and its launcher');
    const child = spawnSync(node,[launcher],{stdio:'ignore',timeout:10000});
    if (child.status !== 0) throw child.error ?? Error('Launcher failed');
    console.log(JSON.stringify({address:'fixture'}));
  `);
  const {stdout}=await execute(process.execPath,['--input-type=module','-e',`
    import {launchFactoryProcess} from ${JSON.stringify(new URL('../src/agents/chat.ts',import.meta.url).href)};
    const [state, entry] = process.argv.slice(1);
    console.log(await launchFactoryProcess(state,entry,[state],{...process.env,HERDR_CORE_PATH:process.execPath}));
  `,state,entry],{cwd:state,windowsHide:true});
  assert.equal(stdout.trim(),'fixture');
  const exit=workerEvents(state).find(event=>event.event==='exit');
  assert.equal(exit?.code,0);
  assert.equal(exit.stderr,'fixture native stderr');
});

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

test('a copied main-era worker record cannot fence the original worker',async()=>{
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

test('startup replaces an owned worker that runs an older protocol',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-worker-protocol-')),state=join(root,'state');
  mkdirSync(state);
  const file=join(state,'factory.sqlite');
  const store=new FactoryStore(file);
  const binding={address:'127.0.0.1:1',namespace:'default',taskQueue:stateTaskQueue(store.filename),identity:'fixture'};
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
    new FactoryStore(${JSON.stringify(file)}).claimRunner(${JSON.stringify(binding)},${JSON.stringify(canonicalPath(workerInstallation))},{state:${JSON.stringify(state)}});
    console.log('ready');setInterval(()=>{},1000);
  `],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  const exited=once(child,'exit');
  let release:(()=>void)|undefined;
  const launches:string[][]=[],key=Symbol.for('protocol replacement launch');
  (globalThis as Record<symbol,unknown>)[key]=(args:string[])=>{
    launches.push(args);
    release=store.claimRunner(binding,canonicalPath(workerInstallation),{state});
  };
  const startup=new URL(workerStartup.href+'?protocol').href;
  const stubs=new Map([
    ['@temporalio/client','export const Connection={lazy:()=>({ensureConnected:async()=>{},close:async()=>{}})};export const Client=class{};'],
    ['./worker-readiness.ts','export async function probeTemporalStartup(){};export async function waitForWorkerReady(){};'],
    ['../agents/chat.ts',`export function assertRunnerNativeEnvironment(){};export function inspectFactoryTerminal(){};
      export function runnerNativeEnvironmentError(){return Error('mismatch');};
      export async function launchFactoryProcess(state,entry,args){globalThis[Symbol.for('protocol replacement launch')](args);return 'fixture';}`],
  ]);
  const hooks=registerHooks({resolve(specifier,context,nextResolve){
    const stub=context.parentURL===startup?stubs.get(specifier):undefined;
    return stub?nextResolve('data:text/javascript,'+encodeURIComponent(stub),context):nextResolve(specifier,context);
  }});
  t.after(async()=>{
    hooks.deregister();release?.();store.close();
    delete (globalThis as Record<symbol,unknown>)[key];
    child.kill();await exited;
    rmSync(root,{recursive:true,force:true});
  });
  await Promise.race([once(child.stdout!,'data'),exited.then(()=>{throw Error('Worker fixture exited early');})]);
  const database=new DatabaseSync(file);
  database.exec("UPDATE runner_lock SET owner = json_set(owner, '$.protocol', "+(TEMPORAL_WORKER_PROTOCOL-1)+")");
  database.close();
  const {ensureTemporalWorker}=await import(startup);
  const worker=await ensureTemporalWorker(store,state,'',{environment:{...process.env,
    HERDR_TEMPORAL_ADDRESS:binding.address,HERDR_TEMPORAL_NAMESPACE:binding.namespace}});
  assert.equal(worker.address,binding.address);
  assert.equal(launches.length,1);
  await exited;
  assert.ok(workerEvents(state).some(event=>event.event==='stop-request'&&event.pid===child.pid));
});

test('an activation marker stops blocking worker start after its owner dies',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-dead-activation-'));
  const marker=join(root,'.factory','activate.lock');
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {writeFileSync} from 'node:fs';
    import {lockInstallationStartup} from ${JSON.stringify(new URL('../src/worker-ownership.ts',import.meta.url).href)};
    import {processIdentity} from ${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)};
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
    const supervisor=new WorkerSupervisor();
    assert.match(supervisor.update(state,store,'paused')??'',banner);
    assert.equal(supervisor.start.restarts,undefined,'nothing restarts it');
    assert.match(supervisor.start.command??'',/^crucible run --intake paused /);
    assert.equal(supervisor.start.reason,'The Crucible worker was stopped on request.');
    assert.ok(!workerEvents(state).some(event=>event.event==='restart'));
    release();
  } finally {store.close();}
});

test('a worker that a normal shutdown ended restarts after the computer starts again (#1231)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-worker-shutdown-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try {
    const release=store.claimRunner({address:'127.0.0.1:1',namespace:'default',taskQueue:'fixture',identity:'test'},
      canonicalPath(workerInstallation),{state});
    const {pid,identity}=store.runnerOwner()!;
    release();
    const stop=(at:number)=>writeFileSync(join(state,'worker.log'),JSON.stringify({at:new Date(at).toISOString(),event:'exit',pid,identity,reason:'requested stop'})+'\n');
    const booted=Date.now()-uptime()*1000;
    stop(booted+(Date.now()-booted)/2);
    assert.match(await recoverMissingWorker(store,state,'open')??'',/stopped on request/,'a stop since the start of the computer counts');
    stop(booted-60_000);
    assert.doesNotMatch(await recoverMissingWorker(store,state,'open')??'',/stopped on request/);
    assert.equal(workerEvents(state).filter(event=>event.event==='restart').length,1);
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

test('read-only commands and foreign checkout or state cannot replace a live worker', async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-worker-guard-'));
  const state=join(root,'state'), other=join(root,'other'), foreign=join(root,'foreign');
  for(const path of [state,other,foreign])mkdirSync(path);
  const file=join(state,'factory.sqlite'),store=new FactoryStore(file);
  const environment={...process.env,LOCALAPPDATA:root,HERDR_FACTORY_DASHBOARD:'off',CRUCIBLE_STATE:other,CRUCIBLE_DASHBOARD_PORT:'18241'};
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
    const store=new FactoryStore(${JSON.stringify(file)});
    store.claimRunner({address:'127.0.0.1:1',namespace:'default',taskQueue:'fixture',identity:'fixture'},${JSON.stringify(canonicalPath(foreign))});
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
  const readback=new URL('../src/work/temporal-assignment-status.ts',import.meta.url).href;
  const rpc=new URL('../src/work/temporal-rpc.ts',import.meta.url).href;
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
      if(context.parentURL===${JSON.stringify(pathToFileURL(cli).href)} && specifier.endsWith('/temporal-assignment-status.ts'))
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
  assert.match(active.stderr,/^Crucible worker restarts are failing.*fixture restart failed/m);
  assert.match(active.stderr,new RegExp(`^No worker is running for this state.*crucible run --intake ${id} --state`,'m'));
  assert.match(active.stderr,/^Last Crucible worker exit at .*fixture worker stopped/m);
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

for(const retained of [true,false])test(`an externally killed worker has one exit record ${retained?'with its owner row':'after releasing its owner row'}`,async()=>{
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
    if(retained)workerLogger(root)('stop-request',{pid,identity,reason:'activation'});
    await recordMissingWorkerExit(root,retained?owner:undefined);
    assert.equal(lastWorkerExit(workerEvents(root)),undefined);
    child.kill();
    await exited;
    await recordMissingWorkerExit(root,retained?owner:undefined);
    await recordMissingWorkerExit(root,retained?owner:undefined);
    const events=workerEvents(root);
    const [exit,...duplicates]=events.filter(item=>item.event==='exit');
    assert.equal(duplicates.length,0);
    assert.equal(exit?.stopRequested,retained);
    // A recorded activation stop explains the exit (public #51); without one the cause stays unknown.
    if(retained)assert.equal(exit?.reason,'activation');
    else assert.match(lastWorkerExit(events)!,/cause unknown: OS exit code and termination evidence unavailable/);
  }finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exited;
    rmSync(root,{recursive:true,force:true});
  }
});

test('only explicit kill evidence identifies external termination when the terminal lost the exit code',()=>{
  assert.match(workerTerminalExit({exit_code:-1}).reason,/^cause unknown:/);
  assert.equal(workerTerminalExit({exit_code:-1,signal:'SIGKILL'}).reason,'killed externally');
});

// A native status is a Windows NTSTATUS exit code such as an access violation; other systems truncate it.
for(const mode of ['exit','kill','requested stop','exception','native status','early'])test(`worker supervision records a real worker after ${mode}`,
  {timeout:20_000,skip:mode==='native status'&&process.platform!=='win32'&&'NTSTATUS exit codes exist only on Windows'},async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-worker-evidence-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const entry=fileURLToPath(new URL('../src/temporal/run-worker.mjs',import.meta.url));
  const supervisor=fileURLToPath(new URL('../src/temporal/worker-process.mjs',import.meta.url));
  const module=join(state,'host.mjs'),preload=join(state,'preload.mjs'),launcher=join(state,'launcher.mjs');
  writeFileSync(module,`
    import {writeSync} from 'node:fs';
    export async function runTemporalWorker({onReady,signal}){
      onReady({});
      const mode=process.env.FIXTURE_EXIT_MODE;
      if(mode==='exception')setImmediate(()=>{throw Error('uncaught fixture exception');});
      else if(mode==='native status')process.exit(0xc0000005|0);
      else {
        writeSync(2,'older line\\n'.repeat(13)+'diagnostic first\\ndiagnostic last\\n');
        if(mode==='exit')process.exit(37);
        if(mode==='requested stop'){
          process.emit('SIGTERM');
          return;
        }
        console.log('ready');
      }
      await new Promise(resolve=>{
        const keepAlive=setInterval(()=>{},1000);
        signal.addEventListener('abort',()=>{clearInterval(keepAlive);resolve();},{once:true});
      });
    }
  `);
  writeFileSync(preload,`
    import {writeSync} from 'node:fs';
    import {registerHooks} from 'node:module';
    if(process.argv[1]===${JSON.stringify(launcher)}&&process.env.FIXTURE_EXIT_MODE==='early'){
      writeSync(2,'diagnostic before ownership\\n');
      process.exit(17);
    }
    registerHooks({resolve(specifier,context,nextResolve){
      if(context.parentURL===${JSON.stringify(pathToFileURL(entry).href)}&&specifier==='./worker-host.mjs')
        return {url:${JSON.stringify(pathToFileURL(module).href)},shortCircuit:true};
      return nextResolve(specifier,context);
    }});
  `);
  const environment={...process.env,LOCALAPPDATA:state,HC_TERMINAL_ID:'fixture-terminal',FIXTURE_EXIT_MODE:mode,
    NODE_OPTIONS:[process.env.NODE_OPTIONS,`--import="${pathToFileURL(preload).href}"`].filter(Boolean).join(' ')};
  writeNativeLaunch(launcher,entry,[state,'','127.0.0.1:1','fixture','--diagnostic-start'],environment,true);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const parent=spawn(process.execPath,[supervisor,launcher],
    {env:environment,stdio:['ignore','pipe','pipe'],windowsHide:true});
  const closed=once(parent,'close');
  let errors='';
  parent.stderr.setEncoding('utf8').on('data',chunk=>{errors=(errors+chunk).slice(-4096);});
  try{
    if(mode==='kill'){
      const ready=new Promise<void>(resolve=>{
        let output='';
        parent.stdout.setEncoding('utf8').on('data',chunk=>{output+=chunk;if(output.includes('ready'))resolve();});
      });
      await Promise.race([ready,closed.then(([code])=>{throw Error(`Fixture worker exited early (${code}): ${errors}`);})]);
      const owner=store.runnerOwner()!;
      assert.equal(stopOwnedProcess(owner.pid,owner.identity),'stopped');
    }
    await closed;
    await recoverMissingWorker(store,state,undefined);
    const events=workerEvents(state);
    const exits=events.filter(event=>event.event==='exit');
    assert.equal(exits.length,1);
    const exit=exits[0]!;
    assert.ok(exit.pid&&exit.pid!==parent.pid);
    assert.equal(exit.terminal,'fixture-terminal');
    assert.equal(exit.stopRequested,mode==='requested stop');
    assert.ok(typeof exit.uptimeMs==='number'&&exit.uptimeMs>0);
    if(mode==='early'){
      assert.ok(!events.some(event=>event.event==='start'||event.event==='exit-report'));
      assert.equal(exit.code,17);
      assert.equal(exit.reason,'exited with code 17, cause unknown');
      assert.equal(exit.stderr,'diagnostic before ownership');
      const peak=exit.peakWorkingSetBytes;
      assert.ok(peak==='not available'||typeof peak==='number'&&peak>0);
      return;
    }
    assert.ok(typeof exit.peakWorkingSetBytes==='number'&&exit.peakWorkingSetBytes>0);
    if(mode==='exception'||mode==='native status'){
      assert.equal(exit.reason,'crash');
      if(mode==='exception')assert.match(exit.stderr!,/uncaught fixture exception/);
      else assert.equal(exit.code,0xc0000005);
    }else{
      if(mode==='exit')assert.equal(exit.code,37);
      // Windows reports only TerminateProcess's exit code; elsewhere the supervisor sees the kill signal itself.
      const killed=mode==='kill'&&process.platform!=='win32';
      assert.equal(exit.reason,mode==='requested stop'?'requested stop':killed?'killed externally':`exited with code ${exit.code}, cause unknown`);
      assert.equal(exit.stderr?.split('\n').length,12);
      assert.match(exit.stderr!,/diagnostic first\ndiagnostic last$/);
    }
  }finally{
    if(parent.exitCode===null&&parent.signalCode===null)parent.kill();
    await closed;
    store.close();
  }
});

// Public #51: the worker that `crucible update` stops exits with code 1 (a forced stop), and doctor reported it as "cause unknown".
test('a worker the update stopped is recorded as an expected restart, not an unknown exit',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-worker-update-stop-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const log=workerLogger(state);
  log('start',{pid:4242,identity:'77',terminal:'t1'});
  log('stop-request',{pid:4242,identity:'77',reason:'activation',detail:'Stopped by crucible update to 1.4.1-canary.20261214.2.'});
  await recordSupervisedWorkerExit(state,'t1',4242,'77',1,undefined,'',1000);
  const exit=workerEvents(state).findLast(event=>event.event==='exit');
  assert.equal(exit?.code,1);
  assert.equal(exit?.reason,'activation');
  assert.match(exit?.detail??'',/Stopped by crucible update to 1\.4\.1-canary\.20261214\.2/);
  // Doctor leaves a clean stop out, and still names it when asked for every exit.
  assert.equal(lastWorkerExit(workerEvents(state),{includeClean:false}),undefined);
  assert.doesNotMatch(lastWorkerExit(workerEvents(state))??'',/cause unknown/);
});

test('a worker that exits non-zero without a recorded stop keeps its unknown cause',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-worker-unknown-exit-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  workerLogger(state)('start',{pid:4243,identity:'78',terminal:'t1'});
  await recordSupervisedWorkerExit(state,'t1',4243,'78',1,undefined,'',1000);
  assert.match(lastWorkerExit(workerEvents(state),{includeClean:false})??'',/exited with code 1, cause unknown/);
});
