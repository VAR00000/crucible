import './require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from './fixture-prerequisites.ts';
import {test} from 'node:test';
import {writeFileSync,readFileSync,rmSync,mkdirSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname,delimiter} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {FactoryStore} from '../src/store.ts';
import {HerdrAdapter} from '../src/agents/herdr.ts';
import {retainedCheckEnvironment} from '../src/checks/check-receipt.ts';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';
import {stateTaskQueue} from '../src/runtime/worker-queue.ts';
import {completeNativeLaunchEnvironment,hasCompleteNativeLaunchEnvironment,nativeChildEnvironment,nativeLaunchEnvironment,nativeLaunchIdentity,nativeLaunchMismatch,nativeProbeEnvironment,writeNativeLaunch} from '../src/platform/native-launch-environment.ts';

test('settings that 1.5.1 removed never reach a worker, and records of 1.5.0 that set them stay valid',()=>{
 const retired={CRUCIBLE_READ_GUARD:'enforce',CRUCIBLE_MACHINE_LEASES:'1'};
 const child=nativeChildEnvironment(retired,{...nativeLaunchEnvironment(retired),...retired});
 for(const name of Object.keys(retired)){
  assert.equal(child[name],undefined);
  // 1.5.0 refuses a worker record without the setting, and the owner can go back to it.
  assert.equal(completeNativeLaunchEnvironment(retired)[name],null);
 }
 assert.equal(nativeLaunchFingerprint(retired),nativeLaunchFingerprint({}));
 // A 1.5.0 worker recorded with both on still restarts, and is still the same worker.
 const recorded={...completeNativeLaunchEnvironment({}),...retired};
 assert.equal(hasCompleteNativeLaunchEnvironment(recorded),true);
 const owner=nativeLaunchIdentity({});
 assert.equal(nativeLaunchMismatch({nativeEnvironment:'recorded by 1.5.0',nativeLaunchSettings:{...owner.nativeLaunchSettings,...retired}},{}),undefined);
 assert.match(nativeLaunchMismatch({nativeEnvironment:'recorded by 1.5.0',nativeLaunchSettings:{...owner.nativeLaunchSettings,...retired,CODEX_HOME:'other'}},{})??'',/^CODEX_HOME /);
 const root=mkdtempSync(join(tmpdir(),'hf-retired-settings-')),entry=join(root,'entry.mjs');
 try{
  const file=writeNativeLaunch(join(root,'launch.mjs'),entry,[],{CODEX_HOME:root}),now=readFileSync(file,'utf8');
  assert.doesNotMatch(now,/CRUCIBLE_(?:READ_GUARD|MACHINE_LEASES)/);
  const at=(text:string)=>now.replace(',"PATHEXT":',text+',"PATHEXT":'),end=(text:string)=>now.replace(/\};\n/,text+'};\n');
  // 1.5.0 wrote an unset setting last and a set one between the others. Releases before each setting wrote none.
  for(const old of [end(',"CRUCIBLE_MACHINE_LEASES":null,"CRUCIBLE_READ_GUARD":null'),end(',"CRUCIBLE_MACHINE_LEASES":null'),
   at(',"CRUCIBLE_MACHINE_LEASES":"1","CRUCIBLE_READ_GUARD":"enforce"')]){
   assert.notEqual(old,now);
   writeFileSync(file,old);
   assert.equal(writeNativeLaunch(file,entry,[],{CODEX_HOME:root,...retired}),file);
   assert.equal(readFileSync(file,'utf8'),old);
   assert.throws(()=>writeNativeLaunch(file,entry,[],{CODEX_HOME:join(root,'other')}),/Retained native launch environment changed/);
  }
 }finally{rmSync(root,{recursive:true,force:true});}
});
import {canonicalPath} from '../src/platform/path-identity.ts';
import {workerInstallation} from '../src/worker-ownership.ts';
import {core,fixture,hc,until} from './native-launch-environment-fixture.ts';

const execute=promisify(execFile);
const nativeLaunchFingerprint=(environment?:NodeJS.ProcessEnv)=>nativeLaunchIdentity(environment).nativeEnvironment;

// A start from the shell is the native launch authority: a Temporal Worker started from another environment is
// fenced so the next start uses the human's own environment (no retained run is bound to it here).
test('a start fences a Temporal Worker that runs with another native environment',async t=>{
 const f=fixture(),store=new FactoryStore(join(f.root,'factory.sqlite')),worker=join(f.root,'worker.mjs');
 const taskQueue=stateTaskQueue(store.filename);
 writeFileSync(worker,`import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
 const store=new FactoryStore(${JSON.stringify(store.filename)});store.claimRunner({address:'fixture',namespace:'default',taskQueue:${JSON.stringify(taskQueue)}},
 ${JSON.stringify(canonicalPath(workerInstallation))}, {state:${JSON.stringify(f.root)}});
 setInterval(()=>{},1000);`);
 const other={...f.environment,COPILOT_HOME:join(f.root,'other-home')};
 const child=spawn(process.execPath,[writeNativeLaunch(join(f.root,'runner-'+randomUUID()+'.mjs'),worker,[],other)],{windowsHide:true,stdio:'ignore'});
 let closed=false,spawnError:Error|undefined;
 child.once('close',()=>{closed=true;});
 child.once('error',error=>{spawnError=error;});
 t.after(async()=>{
  try{
   if(child.exitCode===null&&child.signalCode===null&&child.pid)child.kill();
   await until(()=>closed);
  }finally{store.close();cleanupDirectory(f.root);}
 });
 await until(()=>{if(spawnError||closed)throw spawnError??Error('Worker fixture exited before claiming the state');return store.runnerIsAlive();});
 assert.equal(store.runnerOwner()!.nativeEnvironment,nativeLaunchFingerprint(other));
 const {replaceStaleTemporalWorker}=await import(new URL('../src/temporal/worker-startup.mjs',import.meta.url).href) as
  {replaceStaleTemporalWorker(store:FactoryStore,state:string):Promise<boolean>};
 const saved={...process.env};
 t.after(()=>{for(const name of Object.keys(nativeLaunchEnvironment()))restore(name,saved[name]);});
 const restore=(name:string,value:string|null|undefined)=>{if(value===undefined||value===null)delete process.env[name];else process.env[name]=value;};
 const use=(environment:NodeJS.ProcessEnv)=>{for(const [name,value] of Object.entries(nativeLaunchEnvironment(environment)))restore(name,value);};
 use(f.environment);
 assert.equal(await replaceStaleTemporalWorker(store,f.root),true);
 await until(()=>closed);
 assert.equal(store.runnerIsAlive(),false);
 use(other);
 assert.equal(await replaceStaleTemporalWorker(store,f.root),false,'Nothing is left to hand over');
});

function cleanupDirectory(root:string){assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});}

test('optional Temporal CLI preserves historical native fingerprints and binds explicit values',()=>{
 // The historical fingerprint for callers without PATH stays compatible.
 assert.equal(nativeLaunchFingerprint({}),'2358a1984034fe470f68f5c2efd5f190ac47d4ef7fa85685ae97f158ef6a9508');
 const env={PaTh:'C:/bin',COPILOT_AUTO_UPDATE:'false'};
 assert.equal(nativeLaunchMismatch({nativeEnvironment:'d5e375278590056a639e973909f710c4685f5c531c3e2fdd836e2290ce3340e6'},env),undefined);
 const hashes=[undefined,'','C:/tools/temporal.exe','c:/tools/temporal.exe'].map(value=>nativeLaunchFingerprint({...env,temporal_cli:value}));
 assert.equal(new Set(hashes).size,4);
});

test('a hash-only worker must restart to compare its launch environment',()=>{
 const owner={nativeEnvironment:nativeLaunchFingerprint({HERDR_FACTORY_COLOR:'always'})};
 const caller={PaTh:'',HERDR_FACTORY_COLOR:'never',COPILOT_AUTO_UPDATE:'false',GITHUB_TOKEN:'secret'};
 assert.equal(nativeLaunchMismatch(owner,caller),
  'Restart the worker to compare launch environments. The current shell sets PATH, COPILOT_AUTO_UPDATE, HERDR_FACTORY_COLOR.');
 assert.equal(nativeLaunchMismatch(owner,{}),
  'Restart the worker to compare launch environments. The current shell sets none of the tracked launch variables.');
});

test('PATH compares the first resolved file for each native tool', {skip:process.platform!=='win32'},t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-path-'));
 t.after(()=>cleanupDirectory(root));
 const node=join(root,'Node'),git=join(root,'Git'),agents=join(root,'Agents'),shadow=join(root,'Shadow');
 for(const directory of [node,git,agents,shadow])mkdirSync(directory);
 for(const file of [join(node,'node.exe'),join(node,'npm.cmd'),join(git,'git.exe'),
  join(agents,'codex.cmd'),join(agents,'claude.exe')])writeFileSync(file,'fixture');
 const bash={Path:[git,agents,node].join(delimiter)};
 const powershell={PATH:[node.toLowerCase(),git,agents,node].join(delimiter)};
 assert.equal(nativeLaunchFingerprint(bash),nativeLaunchFingerprint(powershell));
 for(const file of ['node.exe','git.exe','codex.cmd','claude.exe','npm.cmd']){
  writeFileSync(join(shadow,file),'fixture');
  const shadowLast=nativeLaunchFingerprint({PATH:[bash.Path,shadow].join(delimiter)});
  assert.equal(nativeLaunchFingerprint(bash),shadowLast,file);
  assert.notEqual(shadowLast,nativeLaunchFingerprint({PATH:[shadow,bash.Path].join(delimiter)}),file);
  rmSync(join(shadow,file));
 }
 writeFileSync(join(agents,'codex.exe'),'fixture');
 assert.notEqual(nativeLaunchFingerprint({...bash,PATHEXT:'.EXE;.CMD'}),
  nativeLaunchFingerprint({...bash,PATHEXT:'.CMD;.EXE'}));
});

test('the verification slot setting reaches Core-launched checks and keeps older launch records valid (#789)',()=>{
 const slots={HERDR_FACTORY_VERIFICATION_SLOTS:'2'};
 assert.equal(nativeChildEnvironment(slots).HERDR_FACTORY_VERIFICATION_SLOTS,'2');
 // A CLI shell without the setting still matches a Runner that sets it, in both directions.
 assert.equal(nativeLaunchFingerprint(slots),nativeLaunchFingerprint({}));
 assert.equal(nativeLaunchMismatch(nativeLaunchIdentity(slots),{}),undefined);
 assert.equal(nativeLaunchMismatch(nativeLaunchIdentity({}),slots),undefined);
 // A worker recorded before the setting was transported keeps the value it inherits on restart.
 const older=nativeLaunchEnvironment({});
 assert.equal(nativeChildEnvironment({HERDR_FACTORY_VERIFICATION_SLOTS:'3'},older).HERDR_FACTORY_VERIFICATION_SLOTS,'3');
 assert.equal(nativeChildEnvironment({HERDR_FACTORY_VERIFICATION_SLOTS:'3'},nativeLaunchEnvironment(slots)).HERDR_FACTORY_VERIFICATION_SLOTS,'2');
 const root=mkdtempSync(join(tmpdir(),'hf-slots-')),entry=join(root,'entry.mjs');
 try{
  const file=writeNativeLaunch(join(root,'launch.mjs'),entry,[],slots);
  assert.match(readFileSync(file,'utf8'),/"HERDR_FACTORY_VERIFICATION_SLOTS":"2"/);
  // An invocation launched before the setting was transported recovers under a Runner that now sets it.
  const before=writeNativeLaunch(join(root,'before.mjs'),entry,[],{});
  assert.equal(writeNativeLaunch(before,entry,[],slots),before);
  assert.throws(()=>writeNativeLaunch(file,entry,[],{HERDR_FACTORY_VERIFICATION_SLOTS:'3'}),/Retained native launch environment changed/);
 }finally{rmSync(root,{recursive:true,force:true});}
 const recorded=completeNativeLaunchEnvironment({});
 assert.equal(hasCompleteNativeLaunchEnvironment(recorded),true);
 delete recorded.HERDR_FACTORY_VERIFICATION_SLOTS;
 assert.equal(hasCompleteNativeLaunchEnvironment(recorded),true,'a worker recorded before the setting existed still restarts');
 delete recorded.PATH;
 assert.equal(hasCompleteNativeLaunchEnvironment(recorded),false);
});

test('a retained worker restart restores the installation state and filters captured environment keys',()=>{
 const state=resolve('fixture-state');
 const capture=nativeLaunchEnvironment({CRUCIBLE_DEFAULT_STATE:state,PATH:'fixture-bin'});
 const child=nativeChildEnvironment({NODE_OPTIONS:'--no-warnings',PATH:'caller-bin'},
  {...capture,NODE_OPTIONS:'--trace-warnings',FIXTURE_SECRET:'discard this field'});
 assert.equal(child.CRUCIBLE_DEFAULT_STATE,state);
 assert.equal(child.PATH,'fixture-bin');
 assert.equal(child.NODE_OPTIONS,'--no-warnings');
 assert.equal(child.FIXTURE_SECRET,undefined);
});

test('owned invocation receives caller native settings paths across the real Herdr service boundary',{skip: herdrCoreSkip},async t=>{
 const f=fixture(),directory=join(f.root,'invocation'),adapter=new HerdrAdapter(core,f.environment),id=randomUUID();
 const script=`const fs=require('node:fs'),path=require('node:path');console.log(JSON.stringify({
  privatePolicy:!!process.env.COPILOT_HOME&&fs.existsSync(path.join(process.env.COPILOT_HOME,'guard.marker')),
  codex:process.env.CODEX_HOME===${JSON.stringify(f.codex)},app:process.env.LOCALAPPDATA===${JSON.stringify(f.app)},
  cbmCache:process.env.CBM_CACHE_DIR===${JSON.stringify(f.cbmCache)},cbmRuntime:process.env.CBM_RUNTIME_DIR===${JSON.stringify(f.cbmRuntime)},
  copilotExe:process.env.COPILOT_EXECUTABLE===${JSON.stringify(f.environment.COPILOT_EXECUTABLE)},ghExe:process.env.GH_EXECUTABLE===${JSON.stringify(f.environment.GH_EXECUTABLE)},
  version:process.env.COPILOT_CLI_VERSION,autoUpdate:process.env.COPILOT_AUTO_UPDATE}));`;
 const handle=await adapter.launch({id,directory,cwd:f.root,executable:process.execPath,args:['-e',script],timeoutMs:30000});
 t.after(async()=>{
  await adapter.stop(handle);const items=(await hc('ls','--all','--json','--label','factory-invocation='+id)).terminals;
  for(const item of items){const detail=await hc('get','--json',item.address);assert.equal(detail.labels['factory-invocation'],id);assert.equal(detail.state,'finished');await hc('rm','--json',item.address);}
  assert.equal(inspectWorkerJob(id),-1);cleanupDirectory(f.root);
 });
 await until(async()=>(await adapter.observe(handle)).state==='completed');
 const result=JSON.parse(readFileSync(join(directory,'stdout.log'),'utf8'));
 assert.equal(result.privatePolicy,true,'The worker must load the same private policy home as preflight');
 assert.equal(result.codex,true);assert.equal(result.app,true);assert.equal(result.cbmCache,true);assert.equal(result.cbmRuntime,true);assert.equal(result.version,'1.0.105');assert.equal(result.autoUpdate,'false');
 assert.equal(result.copilotExe,true);assert.equal(result.ghExe,true);
 const bootstrap=readFileSync(join(directory,'launch.mjs'),'utf8');assert.equal(bootstrap.includes('NEVER_SERIALIZE_THIS_VALUE'),false);
});

test('the check environment probe restores exactly what a native launch restores',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-native-probe-'));
 try{
  for(const environment of [{...process.env,PATHEXT:'.COM;.EXE'},process.env]){
   const source=readFileSync(writeNativeLaunch(join(root,randomUUID()+'.mjs'),join(root,'entry.mjs'),[],environment),'utf8');
   const captured=JSON.parse(/^const environment=(.*);$/m.exec(source)![1]!);
   assert.deepEqual(nativeProbeEnvironment(environment),captured);
  }
 }finally{cleanupDirectory(root);}
});

test('the check environment probe sees the caller PATHEXT that the launched check restored (#787)',{skip: herdrCoreSkip},async t=>{
 // The Herdr Core service keeps its own PATHEXT; a probe without the caller's value never matches a retained check on Windows.
 const f=fixture(),directory=join(f.root,'invocation'),id=randomUUID();
 const adapter=new HerdrAdapter(core,{...f.environment,PATHEXT:'.COM;.EXE;.CRUCIBLE787'});
 const handle=await adapter.launch({id,directory,cwd:f.root,executable:process.execPath,args:['-e','console.log(process.env.PATHEXT)'],timeoutMs:30000});
 t.after(async()=>{
  await adapter.stop(handle);const items=(await hc('ls','--all','--json','--label','factory-invocation='+id)).terminals;
  for(const item of items)await hc('rm','--json',item.address);
  cleanupDirectory(f.root);
 });
 await until(async()=>(await adapter.observe(handle)).state==='completed');
 assert.equal(readFileSync(join(directory,'stdout.log'),'utf8').trim(),'.COM;.EXE;.CRUCIBLE787');
 const retained=retainedCheckEnvironment({id,directory});
 assert.ok(retained,'the launched check records its environment');
 assert.equal(await adapter.checkEnvironment(f.root),retained,'the probe and the launched check see the same environment');
});

test('native launch clears stale selectors and retains its captured environment without serializing credentials',async t=>{
 const f=fixture(),entry=join(f.root,'entry.mjs'),output=join(f.root,'observed.json'),file=join(f.root,'launch.mjs');
 t.after(()=>cleanupDirectory(f.root));
 const relative='relative-native-home',expected=resolve(relative);
 writeFileSync(entry,`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(output)},JSON.stringify({
  cleared:process.env.COPILOT_HOME===undefined,resolved:process.env.CODEX_HOME===${JSON.stringify(expected)},
  executableSelectorsCleared:process.env.COPILOT_EXECUTABLE===undefined&&process.env.GH_EXECUTABLE===undefined}));`);
 const environment={PATH:process.env.PATH,CODEX_HOME:relative,GH_TOKEN:'SYNTHETIC_CALLER_CREDENTIAL'};
 writeNativeLaunch(file,entry,[],environment);const original=readFileSync(file,'utf8');
 assert.equal(original.includes('SYNTHETIC_CALLER_CREDENTIAL'),false);
 await execute(process.execPath,[file],{windowsHide:true,timeout:10000,env:{...process.env,COPILOT_HOME:'stale-service-home',
  CODEX_HOME:'stale-service-home',COPILOT_EXECUTABLE:'stale-copilot',GH_EXECUTABLE:'stale-gh'}});
 assert.deepEqual(JSON.parse(readFileSync(output,'utf8')),{cleared:true,resolved:true,executableSelectorsCleared:true});
 writeNativeLaunch(file,entry,[],{...environment,GH_TOKEN:'DIFFERENT_CREDENTIAL'});
 assert.throws(()=>writeNativeLaunch(file,entry,[],{...environment,COPILOT_HOME:f.home}),/Retained native launch environment changed/);
 assert.equal(readFileSync(file,'utf8'),original);
});

test('native launch preserves the worker provider profiles across a different launcher environment',async t=>{
 const f=fixture(),entry=join(f.root,'profile-entry.mjs'),file=join(f.root,'profile-launch.mjs');
 t.after(()=>cleanupDirectory(f.root));
 const profiles=['CODEX_HOME','COPILOT_HOME','CLAUDE_CONFIG_DIR'];
 writeFileSync(entry,`console.log(JSON.stringify(${JSON.stringify(profiles)}.map(name=>process.env[name]??null)));`);
 const captured=Object.fromEntries(profiles.map(name=>[name,join(f.root,'worker '+name)]));
 const other={...process.env,...Object.fromEntries(profiles.map(name=>[name,join(f.root,'service '+name)]))};
 const options={windowsHide:true,timeout:10000,env:other};
 writeNativeLaunch(file,entry,[],captured);
 const observed=await execute(process.execPath,[file],options);
 assert.deepEqual(JSON.parse(observed.stdout),Object.values(captured));
 const defaultLaunch=writeNativeLaunch(join(f.root,'default-launch.mjs'),entry,[],{});
 const defaults=await execute(process.execPath,[defaultLaunch],options);
 assert.deepEqual(JSON.parse(defaults.stdout),[null,null,null]);
 const historical=readFileSync(defaultLaunch,'utf8').replace('"CLAUDE_CONFIG_DIR":null,','').replace(',"PATHEXT":null','');
 writeFileSync(defaultLaunch,historical);
 writeNativeLaunch(defaultLaunch,entry,[],{});
 assert.equal(readFileSync(defaultLaunch,'utf8'),historical);
 assert.throws(()=>writeNativeLaunch(defaultLaunch,entry,[],{CLAUDE_CONFIG_DIR:captured.CLAUDE_CONFIG_DIR}),
  /Retained native launch environment changed/);
});

test('native launch transports and fingerprints the caller Codebase Memory directories',async t=>{
 const f=fixture(),entry=join(f.root,'cbm-entry.mjs'),output=join(f.root,'cbm-observed.json'),file=join(f.root,'cbm-launch.mjs');
 t.after(()=>cleanupDirectory(f.root));
 const cache='relative-cbm-cache',runtime='relative-cbm-runtime';
 const expectedCache=resolve(cache),expectedRuntime=resolve(runtime);
 const captured=nativeLaunchEnvironment({CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:runtime});
 assert.equal(captured.CBM_CACHE_DIR,expectedCache);assert.equal(captured.CBM_RUNTIME_DIR,expectedRuntime);
 assert.notEqual(nativeLaunchFingerprint({CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:runtime}),
  nativeLaunchFingerprint({CBM_CACHE_DIR:'other-cache',CBM_RUNTIME_DIR:runtime}));
 assert.notEqual(nativeLaunchFingerprint({CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:runtime}),
  nativeLaunchFingerprint({CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:'other-runtime'}));
 writeFileSync(entry,`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(output)},JSON.stringify({
  cache:process.env.CBM_CACHE_DIR,runtime:process.env.CBM_RUNTIME_DIR}));`);
 const environment={PATH:process.env.PATH,CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:runtime,GH_TOKEN:'SYNTHETIC_CALLER_CREDENTIAL'};
 writeNativeLaunch(file,entry,[],environment);const original=readFileSync(file,'utf8');
 assert.equal(original.includes('SYNTHETIC_CALLER_CREDENTIAL'),false);
 await execute(process.execPath,[file],{windowsHide:true,timeout:10000,env:{...process.env,CBM_CACHE_DIR:'stale-cache',CBM_RUNTIME_DIR:'stale-runtime'}});
 assert.deepEqual(JSON.parse(readFileSync(output,'utf8')),{cache:expectedCache,runtime:expectedRuntime});
 assert.throws(()=>writeNativeLaunch(file,entry,[],{...environment,CBM_CACHE_DIR:'other-cache'}),/Retained native launch environment changed/);
 assert.throws(()=>writeNativeLaunch(file,entry,[],{...environment,CBM_RUNTIME_DIR:'other-runtime'}),/Retained native launch environment changed/);
 assert.equal(readFileSync(file,'utf8'),original);
});

// A drafted plan started by hand was refused because the worker had the dashboard's own two settings and the owner's command had not (#1367).
test('the dashboard settings never make a command a different native launch environment',()=>{
 const dashboard={CRUCIBLE_DASHBOARD_STATE:resolve('state'),HERDR_TEMPORAL_UI:'http://127.0.0.1:8233'};
 const owner=nativeLaunchIdentity(dashboard);
 // The worker of an earlier release recorded them in its hash and its settings; one without settings recorded its launch capture.
 for(const recorded of [owner,{nativeEnvironment:owner.nativeEnvironment,launchEnvironment:completeNativeLaunchEnvironment(dashboard),state:resolve('state')}]){
  for(const caller of [{},{CRUCIBLE_DASHBOARD_STATE:resolve('other'),HERDR_TEMPORAL_UI:'http://127.0.0.1:1'}])
   assert.equal(nativeLaunchMismatch(recorded,caller),undefined);
  assert.match(nativeLaunchMismatch(recorded,{CRUCIBLE_DEFAULT_STATE:resolve('state')})??'',/^CRUCIBLE_DEFAULT_STATE \(worker null[^]*\)$/);
 }
 // Both still reach what the worker launches.
 assert.equal(nativeChildEnvironment({},nativeLaunchEnvironment(dashboard)).HERDR_TEMPORAL_UI,dashboard.HERDR_TEMPORAL_UI);
});
