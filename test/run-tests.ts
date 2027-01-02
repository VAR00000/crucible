import {spawn,spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {closeSync,existsSync,linkSync,mkdirSync,openSync,readdirSync,readFileSync,realpathSync,rmSync,unlinkSync,writeFileSync,writeSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {attachWorkerJob,workerJobMembership} from '../src/platform/windows-job.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {worktreeTestScratch} from '../src/install/test-leftovers.ts';
import {assertScratchRegistryPath,formatScratchCleanup,pruneTestScratch,scratchRegistries} from '../src/install/test-scratch.ts';
import {createSuiteScratch,finishSuiteScratch,reportBytes} from './suite-scratch.ts';
import {writeSuiteAtomicFile} from './suite-atomic-file.ts';
import {checkLocalDependencies} from './verification-setup.ts';
import {prepareHerdrCore} from '../src/agents/herdr-core-fixture.ts';
import {isTemporalScenario,parseSuiteShard,repeatedShardFiles,runFullSuite,suiteFiles} from './full-suite.ts';
import {verificationSlotPreload} from './verification-slot-fixture.ts';

if(process.platform!=='win32'&&process.platform!=='linux')throw Error('Test scratch containment requires native Windows or Linux');
// Tests keep job records and locks out of the per-user data root. One directory for all runs, so that a later run
// finds the jobs of a stopped one; a harness inside a harness inherits it.
if(process.platform==='linux')process.env.CRUCIBLE_LINUX_JOB_DIRECTORY??=join('/tmp',`crucible-test-jobs-${process.getuid!()}`);
// An agent that runs the tests is a worker of another state than the ones the tests make.
delete process.env.CRUCIBLE_WORKER_INVOCATION;
// Only for this shard, never for a suite that one of its tests starts.
const shardFileList=process.env.CRUCIBLE_CI_SHARD_FILES;
delete process.env.CRUCIBLE_CI_SHARD_FILES;
const options=process.argv.slice(2),fast=options.includes('--fast'),affected=options[0]==='--affected';
const args=(affected?options.slice(1):options).filter(arg=>arg!=='--fast');
const root=realpathSync.native(fileURLToPath(new URL('../',import.meta.url)));
const valueOptions=new Set(['--test-name-pattern','--test-skip-pattern','--test-reporter','--test-reporter-destination','--test-concurrency','--test-timeout','--test-shard','--test-rerun-failures','--test-global-setup','--test-coverage-include','--test-coverage-exclude','--test-coverage-lines','--test-coverage-functions','--test-coverage-branches']);
const files:string[]=[],nodeOptions:string[]=[];
let filtered=false,retryFailed=false;
let shard:ReturnType<typeof parseSuiteShard>|undefined;
for(let n=0;n<args.length;n++){
 const arg=args[n]!;
 if(arg==='--'){files.push(...args.slice(n+1));break;}
 if(arg==='--retry-failed'){retryFailed=true;args.splice(n--,1);continue;}
 if(arg==='--shard'||arg.startsWith('--shard=')){
  if(shard)throw Error('Use --shard once per suite run');
  shard=parseSuiteShard(arg==='--shard'?args.splice(n,2)[1]??'':args.splice(n,1)[0]!.slice('--shard='.length));
  n--;
  continue;
 }
 if(/^--test-name-pattern(?:=|$)/.test(arg))filtered=true;
 if(arg.startsWith('-')){
  nodeOptions.push(arg);
  if(valueOptions.has(arg)&&args[n+1]!==undefined)nodeOptions.push(args[++n]!);
 }else files.push(arg);
}
const atRoot=realpathSync.native(process.cwd()).toLowerCase()===root.toLowerCase();
const full=!files.length&&!filtered&&atRoot;
if(shard&&(!full||affected))throw Error('--shard requires a suite run from the repository root without file or test-name arguments');
const registries=scratchRegistries(root);
const base=process.env.CRUCIBLE_TEST_SCRATCH_WORKTREE==='1'?worktreeTestScratch(root):registries[0]!;
const reap=()=>pruneTestScratch(registries);
if(options[0]==='--reap'){
 if(options.length!==1)throw Error('Use --reap without test arguments');
 console.log(formatScratchCleanup(await reap()));
}else{
 const manifests=['package.json','package-lock.json'].map(name=>join(root,name));
 const before=manifests.map(file=>readFileSync(file));
 try{
  // Borrowed dependencies make executable receipts resolve into another checkout.
  await checkLocalDependencies(root);
  // Hosted CI installs the pinned Herdr Core (or fails), so its tests run instead of skipping.
  const herdrCore=await prepareHerdrCore(root);
  if(herdrCore)process.env.HERDR_CORE_PATH=herdrCore;
  if(affected&&(!files.length||args[0]!=='--'))throw Error('Expected --affected -- followed by test files');
  process.exitCode=await (async()=>{
   const reclaimed=await reap();
   if(reclaimed.removed.length)console.log(formatScratchCleanup(reclaimed));
   if(affected||full)return runFullSuite(root,{fast,passThrough:affected?[]:args,selectedFiles:affected?files:undefined,
    shard,repeatedFiles:shard&&repeatedShardFiles(shardFileList,shard),retryFailed:retryFailed||undefined});
   const focusedFiles=files.length?files.map(file=>relative(root,resolve(file)).replaceAll('\\','/')):suiteFiles(root,true);
   const managedTemporal=process.env.HERDR_FACTORY_TEST_SUITE_CHILD!=='1'&&focusedFiles.some(isTemporalScenario);
   if(retryFailed||managedTemporal){
    return runFullSuite(root,{focusedFiles:[...new Set(focusedFiles)],passThrough:nodeOptions,retryFailed});
   }
   return runFocused();
  })();
 }finally{
  for(const [index,file] of manifests.entries())if(!existsSync(file)||!readFileSync(file).equals(before[index]!)){
   console.error(`Tests changed the repository manifest ${file}. Keep npm installs inside their fixtures.`);
   process.exitCode=1;
  }
 }
}

async function runFocused():Promise<number>{
await assertScratchRegistryPath(base);
const run=createSuiteScratch(base),gate=join(run.root,'start');
// Herdr Core puts its Unix sockets under XDG_RUNTIME_DIR, or else under XDG_STATE_HOME, which is too
// deep in the scratch tree for the 107-byte socket path limit. Give each run a short private one.
const coreRuntime=process.platform==='win32'?undefined:join('/tmp','hc-'+run.id.slice(0,8));
if(coreRuntime)mkdirSync(coreRuntime,{mode:0o700});
// Factory commands under test never start a dashboard for their scratch state.
const env:NodeJS.ProcessEnv={...process.env,TEMP:run.temporary,TMP:run.temporary,TMPDIR:run.temporary,
 SWC_NATIVE_BINDING_CACHE:join(run.temporary,'swc-cache'),HERDR_FACTORY_DASHBOARD:'off',
 CRUCIBLE_TEST_SCRATCH_WORKTREE:'0',
 CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(run.temporary,'machine-leases'),
 HC_SESSION:`factory-test-${run.id}`,HC_SETTLE_MS:'0',XDG_STATE_HOME:join(run.temporary,'core-state'),
 XDG_CONFIG_HOME:join(run.temporary,'core-config'),
 // Off Windows, per-user installs such as Codebase Memory live under the XDG data home.
 ...(process.platform==='win32'?{}:{XDG_DATA_HOME:join(run.temporary,'data-home'),XDG_RUNTIME_DIR:coreRuntime})};
for(const name of ['NODE_TEST_CONTEXT','HERDR_FACTORY_TEST_HARNESS','HC_SOCKET','HC_TERMINAL_ID','SSH_CONNECTION','SSH_CLIENT','SSH_TTY'])delete env[name];
const inheritedPreload=env.HERDR_FACTORY_TEST_VERIFICATION_PRELOAD;
if(inheritedPreload&&env.NODE_OPTIONS)env.NODE_OPTIONS=env.NODE_OPTIONS.replace(inheritedPreload,'').trim();
delete env.HERDR_FACTORY_TEST_VERIFICATION_PRELOAD;
const temporalFiles=files.map(file=>file.replaceAll('\\','/')).filter(file=>/(?:^|\/)test\/temporal\/(?!deploy\/)/.test(file));
// These npm scenarios bind their own native helper so check admission can inspect unmodified NODE_OPTIONS.
const ownCheckHelper=/(?:^|\/)(?:check-fixture(?:-[^/]+)?|repair-rounds(?:-executable|-launcher-recovery)?)\.test\.mjs$/i;
if(temporalFiles.length&&!temporalFiles.some(file=>ownCheckHelper.test(file))){
 const preload=verificationSlotPreload(root,run.temporary,run.id);
 env.NODE_OPTIONS=[env.NODE_OPTIONS,preload].filter(Boolean).join(' ');
 env.HERDR_FACTORY_TEST_VERIFICATION_PRELOAD=preload;
}
const log=openSync(join(run.root,'output.log'),'wx');let bytes=0,code=1;
const child=spawn(process.execPath,[fileURLToPath(new URL('./suite-worker.ts',import.meta.url)),gate,
 ...args,...(files.length?[]:['test/*.test.ts'])],{env,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
const exited=once(child,'close');
const record=(stream:NodeJS.WriteStream)=>(data:Buffer)=>{
 stream.write(data);
 const size=Math.min(data.length,reportBytes-bytes);
 if(size>0){writeSync(log,data,0,size);bytes+=size;}
};
child.stdout!.on('data',record(process.stdout));child.stderr!.on('data',record(process.stderr));
const stop=()=>{
 if(child.connected)child.send('cancel',error=>{if(error)console.warn('Could not signal the test worker. '+error.message);});
};
process.once('SIGINT',stop);process.once('SIGTERM',stop);
try{
 const identity=child.pid&&processIdentity(child.pid);
 if(!child.pid||!identity)throw Error('Test worker identity unavailable');
 attachWorkerJob(run.id,child.pid,identity);
 const owner=`${run.id}|${child.pid}|${identity}`,gateHandshake=process.env.HERDR_FACTORY_TEST_GATE_HANDSHAKE,staging=join(run.root,`${randomUUID()}.gate`);
 const gateOwnerIdentity=processIdentity(child.pid),gateOwnerMembership=workerJobMembership(run.id,child.pid,identity);
 if(gateOwnerIdentity!==identity||gateOwnerMembership!=='owned')throw Error('Test worker ownership changed before gate publication');
 try{
  writeFileSync(staging,owner,{flag:'wx'});
  const partialGate=!!gateHandshake&&process.env.HERDR_FACTORY_TEST_PARTIAL_GATE==='1';
  if(partialGate)writeFileSync(gate,'',{flag:'wx'});
  if(gateHandshake){
   if(partialGate&&process.env.HERDR_FACTORY_TEST_READY_AFTER_OBSERVED==='1'){
    const observationDeadline=Date.now()+5000;
    while(!existsSync(`${gateHandshake}.observed`)){if(Date.now()>observationDeadline)throw Error('Test owner observation handshake timed out');await delay(10);}
   }
   writeSuiteAtomicFile(`${gateHandshake}.ready`,JSON.stringify({gate,owner,gateVisibleAtPause:existsSync(gate),gateOwnerPid:child.pid,gateOwnerIdentity,
    gateOwnerMembership}));
   const deadline=Date.now()+5000;
   while(!existsSync(`${gateHandshake}.release`)){if(Date.now()>deadline)throw Error('Test gate publication handshake timed out');await delay(10);}
  }
  if(partialGate)writeFileSync(gate,owner);
  else{linkSync(staging,gate);unlinkSync(staging);}
 }catch(error){if(existsSync(staging))unlinkSync(staging);throw error;}
 code=(await exited)[0]??1;
}catch(error){
 stop();
 await exited.catch(()=>{});
 console.error(error);
}finally{
 process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);
 closeSync(log);
 if(coreRuntime){
  // Herdr Core servers run outside the worker's process group; stop each one this run started.
  const sockets=join(coreRuntime,'herdr-core'),core=env.HERDR_CORE_PATH??join(homedir(),'.local','bin','herdr-core');
  for(const name of existsSync(sockets)?readdirSync(sockets):[]){
   if(!name.endsWith('.sock')||name.includes('.holder.'))continue;
   spawnSync(core,['server','stop'],{env:{...env,HC_SESSION:name.slice(0,-'.sock'.length)},stdio:'ignore',timeout:15_000});
  }
  rmSync(coreRuntime,{recursive:true,force:true,maxRetries:5,retryDelay:200});
 }
 await finishSuiteScratch(base,run.id,code!==0);
}
return code;
}
