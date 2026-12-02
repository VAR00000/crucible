import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cpSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,realpathSync,rmSync,symlinkSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {FactoryStore} from '../src/store.ts';
import {HerdrAdapter} from '../src/herdr.ts';
import {GitDelivery} from '../src/git.ts';
import {processIdentity} from '../src/process-identity.ts';
import {inspectWorkerJob} from '../src/windows-job.ts';
import {stateTaskQueue} from '../src/worker-queue.ts';
import {nativeChildEnvironment,nativeLaunchEnvironment,nativeLaunchFingerprint,restoreTemporalNativeEnvironment,temporalNativeEnvironment,writeNativeLaunch} from '../src/native-launch-environment.ts';
import {rememberState} from '../src/startup.ts';
import {claimTestRunner} from './runner-fixture.ts';

const execute=promisify(execFile),core=process.env.HERDR_CORE_PATH??join(process.env.LOCALAPPDATA!,'Programs/herdr-core/hc.exe');
const hc=async(...args:string[])=>JSON.parse((await execute(core,args,{windowsHide:true,timeout:10000})).stdout);
const until=async(predicate:()=>Promise<boolean>|boolean)=>{/* A condition wait, not a timing assertion: parallel suites slow process startup. */const end=Date.now()+60000;while(Date.now()<end){if(await predicate())return;await delay(50);}throw Error('Owned test process observation incomplete');};

test('PowerShell startup recovers a missing project Orchestrator with a live Worker and a different PATH',async t=>{
 const f=fixture(),repo=join(f.root,'repo'),git=new GitDelivery(),label=randomUUID();
 const powershell=join(process.env.SystemRoot!,'System32/WindowsPowerShell/v1.0/powershell.exe');
 const store=new FactoryStore(join(f.root,'factory.sqlite'));
 const owners=new Map<string,{pid:number;identity:string}>();
 const list=async(key:string)=> (await hc('ls','--all','--json','--label',key)).terminals as {address:string}[];
 let coreState=f.root;
 const observeCoreOwners=async()=>{
  for(const {address} of await list('factory-state='+coreState)){
   const {pid}=await hc('get','--json',address),identity=processIdentity(pid);
   if(identity)owners.set(address,{pid,identity});
  }
 };
 t.after(async()=>{
  // Every terminal carrying this test's labels is stopped, also ones a failed assertion left unobserved.
  const errors:unknown[]=[];
  try{
   await observeCoreOwners().catch(error=>errors.push(error));
   const terminals=[...await list('factory-recovery-test='+label),...await list('factory-state='+coreState)];
   for(const {address} of terminals){
    try{
     const detail=await hc('get','--json',address);
     assert.ok(detail.labels['factory-recovery-test']===label||detail.labels['factory-state']===coreState);
     const owner=owners.get(address);
     if(detail.state==='live'){
      if(owner){assert.equal(detail.pid,owner.pid);assert.equal(processIdentity(owner.pid),owner.identity);}
      await hc('kill','--json',address);
     }
     await until(async()=>(await hc('get','--json',address)).state==='finished'&&(!owner||processIdentity(owner.pid)!==owner.identity));
     await hc('rm','--json',address);
    }catch(error){errors.push(error);}
   }
   if(errors.length)throw new AggregateError(errors,'Fixture terminal cleanup incomplete');
  }finally{store.close();}
 });
 const launch=async(cwd:string,executable:string,...args:string[])=>{
  const {address}=await hc('run','--json','--bg','--no-parent','--label','factory-recovery-test='+label,'--cwd',cwd,executable,...args);
  const {pid}=await hc('get','--json',address),identity=processIdentity(pid);
  if(identity)owners.set(address,{pid,identity});
  return address as string;
 };
 mkdirSync(repo);
 await git.command(repo,'init','-b','main');
 await git.command(repo,'-c','user.name=Factory Test','-c','user.email=factory@example.invalid','commit','--allow-empty','-m','baseline');
 const project={id:'recovery-fixture',repo,target:'main',targetSource:'checkout' as const,checks:[],codebaseMemory:false};
 store.registerProject(project);await rememberState(repo,f.root);
 assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
 assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
 const route=store.temporalRouteForRepository(repo)!;
 coreState=dirname(route.state);
 const backend={cli:'copilot',model:'gpt-6-luna',reasoning:'low'} as const;
 const configuration={version:1 as const,roles:{orchestrator:backend,developer:backend,verifier:backend}};
 const configDirectory=join(f.app,'crucible'),bin=join(f.root,'bin'),copilot=join(bin,'copilot.exe');
 mkdirSync(configDirectory,{recursive:true});mkdirSync(bin);
 const configFile=join(configDirectory,'config.json'),configContents=JSON.stringify({version:1,default:backend,permissions:{yolo:false}}); // Normal starts are sandboxed here; -Yolo elevates one start.
 writeFileSync(configFile,configContents);
 const sdk=join(f.app,'copilot/pkg','win32-'+process.arch,'1.0.105','copilot-sdk');
 const preflightHold=join(f.root,'preflight-hold'),preflightEntered=join(f.root,'preflight-entered');
 mkdirSync(sdk,{recursive:true});
 writeFileSync(join(sdk,'index.js'),`import {existsSync,readFileSync,writeFileSync} from 'node:fs';
 import {setTimeout as delay} from 'node:timers/promises';
 export class CopilotClient{
 async start(){
  let hold;
  try{hold=readFileSync(${JSON.stringify(preflightHold)},'utf8');}
  catch(error){if(error.code!=='ENOENT')throw error;}
  const hosted=process.env.HERDR_TEMPORAL_ADDRESS==='replacement-fixture';
  if(hold===''||(hold==='external'&&!hosted)||(hold==='hosted'&&hosted)){
   writeFileSync(${JSON.stringify(preflightEntered)},'');
   while(existsSync(${JSON.stringify(preflightHold)}))await delay(25);
  }
 }
 async getAuthStatus(){return {isAuthenticated:true};}
 async listModels(){return [{id:'gpt-6-luna',supportedReasoningEfforts:['low']}];} async stop(){return [];}
 }`);
 const ps=(value:string)=>"'"+value.replaceAll("'","''")+"'";
 await execute(powershell,['-NoProfile','-NonInteractive','-Command',`Add-Type -OutputType ConsoleApplication -OutputAssembly ${ps(copilot)} -TypeDefinition @'
 using System;
 public class Fixture {
  public static void Main(string[] args) {
   if(System.IO.Path.GetFileName(Environment.GetCommandLineArgs()[0]).Equals("docker.exe",StringComparison.OrdinalIgnoreCase)){
    if(args.Length==3 && args[0]=="info" && args[1]=="--format"){ Console.WriteLine("fixture"); return; }
    Environment.Exit(91);
   }
   if(Array.IndexOf(args, "--version") >= 0) { Console.WriteLine("GitHub Copilot CLI 1.0.105."); return; }
   Console.WriteLine("Fixture Orchestrator " + Environment.GetEnvironmentVariable("HC_TERMINAL_ID")
    + "; yolo=" + Array.Exists(args, a => a == "--yolo"));
   Console.WriteLine("Temporal address=" + Environment.GetEnvironmentVariable("HERDR_TEMPORAL_ADDRESS"));
   while(Console.ReadLine() != null) {}
  }
 }
'@`],{windowsHide:true,timeout:15000});
 cpSync(copilot,join(bin,'docker.exe'));
 const selection=store.requestSelection(project,{configuration,commands:{copilot:{executable:copilot,args:[]}}});
 store.completeSelection(selection.revision,project.id);
 const settledSelection=store.selection();
 const waiting=join(f.root,'waiting.mjs');writeFileSync(waiting,'setInterval(()=>{},1000);');
 const staleTerminal=await launch(repo,process.execPath,waiting),staleCore=owners.get(staleTerminal)!;
 const staleJob=randomUUID(),staleOwner=join(f.root,'stale-owner.mjs');
 writeFileSync(staleOwner,`import {attachWorkerJob,readProcessIdentity} from ${JSON.stringify(new URL('../src/windows-job.ts',import.meta.url).href)};
 attachWorkerJob(${JSON.stringify(staleJob)},process.pid,readProcessIdentity(process.pid));
 setInterval(()=>{},1000);`);
 const survivingTerminal=await launch(repo,process.execPath,staleOwner),stale=owners.get(survivingTerminal)!;
 await until(()=>inspectWorkerJob(staleJob)>0);
 const intake=store.createNativeIntake(project.id,{session:randomUUID(),backend,backendCommand:{executable:copilot,args:[]},
  owner:{...stale,terminal:staleTerminal,job:staleJob,token:randomUUID(),inputReady:false}});
 const draft=store.updateIntake(intake.id,intake.revision,{notes:'Retained project draft'});
 const hold=store.setTemporalAdmissionControl(draft.id,route.attempt,0,true);
 mkdirSync(join(f.root,'native',intake.id),{recursive:true});
 writeFileSync(join(f.root,'native',intake.id,'frontend-owner.json'),JSON.stringify({job:intake.native!.owner!.job,...stale}));
 await hc('kill','--json',staleTerminal);
 await until(async()=>(await hc('get','--json',staleTerminal)).state==='finished'&&processIdentity(staleCore.pid)!==staleCore.identity);
 assert.equal(processIdentity(stale.pid),stale.identity);
 const environment:NodeJS.ProcessEnv={...f.environment,PATH:bin+';'+process.env.PATH};
 const worker=join(f.root,'run-worker.mjs');
 const binding={address:'fixture',namespace:'default',taskQueue:'herdr-factory-'+createHash('sha256').update(route.state).digest('hex').slice(0,24),identity:'fixture'};
 writeFileSync(worker,`import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
 const store=new FactoryStore(${JSON.stringify(join(f.root,'factory.sqlite'))});
 store.claimRunner(JSON.parse(process.argv[2]), ${JSON.stringify(realpathSync.native(fileURLToPath(new URL('../',import.meta.url))).toLowerCase())},
  {state:${JSON.stringify(f.root)}});
 setInterval(()=>{},1000);`);
 const startWorker=(runtime:typeof binding)=>launch(repo,process.execPath,
  writeNativeLaunch(join(f.root,'runner-'+randomUUID()+'.mjs'),worker,[JSON.stringify(runtime)],environment));
 const originalWorkerTerminal=await startWorker(binding);
 await until(()=>store.runnerIsAlive());
 const originalWorker=store.runnerOwner()!;
 assert.equal(originalWorker.nativeEnvironment,nativeLaunchFingerprint(environment));
 const caller=join(f.root,'caller.ps1');
 writeFileSync(caller,`param([switch]$Yolo,[switch]$MatchingPath,[switch]$OtherHome,[switch]$ExplicitState,[switch]$InsideHerdr,[switch]$OtherTemporal,[string]$InheritedTerminal)
 ${Object.entries(nativeLaunchEnvironment(environment)).map(([key,value])=>`\$env:${key} = ${value===null?'$null':ps(value)}`).join('\n ')}
 if (!$MatchingPath) { \$env:Path += ${ps(';'+join(f.root,'different-path'))} }
 if ($OtherHome) { \$env:COPILOT_HOME = ${ps(join(f.root,'other-home'))} }
 Remove-Item Env:HERDR_FACTORY_STATE,Env:CRUCIBLE_STATE,Env:HERDR_TEMPORAL_ADDRESS,Env:HERDR_TEMPORAL_NAMESPACE -ErrorAction SilentlyContinue
 if ($InsideHerdr) { \$env:HERDR_TEMPORAL_ADDRESS = 'replacement-fixture' }
 else { Remove-Item Env:HC_TERMINAL_ID -ErrorAction SilentlyContinue }
 if ($InheritedTerminal) { \$env:HC_TERMINAL_ID = $InheritedTerminal }
 if ($OtherTemporal) { \$env:HERDR_TEMPORAL_ADDRESS = 'alternate' }
 function herdr-factory { & ${ps(process.execPath)} ${ps(resolve('src/cli.ts'))} @args }
 if ($ExplicitState) { herdr-factory --state ${ps(f.root)} }
 elseif ($Yolo) { herdr-factory --yolo } else { herdr-factory }
 exit $LASTEXITCODE
`);
 const start=(cwd:string,...flags:string[])=>launch(cwd,powershell,'-NoProfile','-File',caller,...flags);
 writeFileSync(preflightHold,'');
 const firstViewer=await start(repo);
 let workerTerminal:string;
 try{
  await until(async()=>{
   const detail=await hc('get','--json',firstViewer);
   assert.equal(detail.state,'live',(await hc('read','--json',firstViewer)).text);
   return existsSync(preflightEntered);
  });
  assert.equal((await hc('get','--json',originalWorkerTerminal)).pid,originalWorker.pid);
  assert.equal(processIdentity(originalWorker.pid),originalWorker.identity);
  await hc('kill','--json',originalWorkerTerminal);
  await until(async()=>(await hc('get','--json',originalWorkerTerminal)).state==='finished'&&!store.runnerIsAlive());
  workerTerminal=await startWorker({...binding,address:'replacement-fixture'});
  await until(()=>store.runnerIsAlive());
  assert.equal(store.runnerOwner()?.nativeEnvironment,originalWorker.nativeEnvironment);
  assert.notDeepEqual(store.runnerOwner()?.temporal,originalWorker.temporal);
 }finally{
  rmSync(preflightHold);
  await observeCoreOwners();
 }
 let failedRecovery='';
 await until(async()=>{
  failedRecovery=(await hc('read','--json',firstViewer)).text;
  return (await hc('get','--json',firstViewer)).state==='finished'||failedRecovery.includes('Fixture Orchestrator');
 });
 assert.match(failedRecovery,/selected Worker or repository route changed before Orchestrator startup/);
 assert.equal((await hc('get','--json',firstViewer)).exit_code,1);
 assert.deepEqual(store.selection(),settledSelection);
 assert.deepEqual(store.intake(draft.id),draft);
 assert.deepEqual(store.temporalAdmissionControl(draft.id),hold);
 const workerOwner=store.runnerOwner()!;
 for(const {flags,error} of [
  {flags:['-MatchingPath','-OtherTemporal'],error:/original native account, authorization and a Core PTY/},
 ]){
  const viewer=await start(repo,...flags);
  await until(async()=>(await hc('get','--json',viewer)).state==='finished')
   .catch(async error=>{throw Error(`${error.message}: ${flags.join(' ')} viewer screen:
${(await hc('read','--json',viewer)).text}`);});
  assert.match((await hc('read','--json',viewer)).text,error);
  assert.equal((await hc('get','--json',viewer)).exit_code,1);
  assert.deepEqual(store.intake(draft.id),draft);
  assert.deepEqual(store.runnerOwner(),workerOwner);
 }
 const viewers=await Promise.all([start(repo),start(repo,'-Yolo')]);
 const transcript=async(viewer:string)=>{
  let output='';
  await until(async()=>{
   const result=await hc('read','--json',viewer);output=result.text;
   assert.equal((await hc('get','--json',viewer)).state,'live',output);
   return output.includes('Fixture Orchestrator');
  });
  return output;
 };
 const detach=async(viewer:string)=>{
  await hc('keys','--json',viewer,'ctrl+\\');
  await until(async()=>(await hc('get','--json',viewer)).state==='finished');
  assert.equal((await hc('get','--json',viewer)).exit_code,0);
 };
 let transcripts:string[];
 try{transcripts=await Promise.all(viewers.map(transcript));}
 finally{await observeCoreOwners();}
 const [recovered]=store.nativeFrontends(project.id);
 assert.ok(recovered);assert.equal(recovered.id,draft.id);assert.equal(recovered.notes,draft.notes);
 assert.notEqual(processIdentity(stale.pid),stale.identity);
 assert.deepEqual(recovered.native?.backendCommand?.args,[]);
 assert.equal(store.nativeFrontends(project.id).length,1);
 const startupTerminals=await Promise.all((await list('factory-state='+coreState)).map(item=>hc('get','--json',item.address)));
 assert.equal(startupTerminals.filter(item=>item.state==='live').length,1);
 const recoveredTerminal=recovered.native!.owner!.terminal!;
 for(const output of transcripts)assert.ok(output.includes('Fixture Orchestrator '+recoveredTerminal+'; yolo=True'),output);
 for(const viewer of viewers)await detach(viewer);
 for(const flags of [[],['-Yolo']]){
  const repeat=await start(repo,...flags);
  assert.ok((await transcript(repeat)).includes('Fixture Orchestrator '+recoveredTerminal));
  await detach(repeat);
 }
 assert.deepEqual(store.intake(draft.id),recovered);
 assert.deepEqual(store.temporalAdmissionControl(draft.id),hold);
 const runningSelection=store.selection();
 writeFileSync(configFile,JSON.stringify({version:1,default:backend,roles:{developer:{...backend,model:'unavailable-model'}}}));
 try{
  const edited=await start(repo,'-MatchingPath');
  try{await until(async()=>(await hc('get','--json',edited)).state==='finished');}
  finally{await observeCoreOwners();}
  assert.match((await hc('read','--json',edited)).text,/unavailable-model/);
  assert.equal((await hc('get','--json',edited)).exit_code,1);
  assert.deepEqual(store.selection(),runningSelection);
  assert.deepEqual(store.intake(draft.id),recovered);
 }finally{writeFileSync(configFile,configContents);}

 const recoveredCore=owners.get(recoveredTerminal)!;
 assert.equal((await hc('get','--json',recoveredTerminal)).pid,recoveredCore.pid);
 assert.equal(processIdentity(recoveredCore.pid),recoveredCore.identity);
 await hc('kill','--json',recoveredTerminal);
 await until(async()=>(await hc('get','--json',recoveredTerminal)).state==='finished'&&!store.nativeFrontends(project.id).length);
 rmSync(preflightEntered);
 writeFileSync(preflightHold,'external');
 const externalRecovery=await start(repo);
 let hostedRecovery:string;
 try{
  await until(()=>existsSync(preflightEntered));
  hostedRecovery=await start(repo,'-InsideHerdr','-Yolo');
  // A second launcher used to reach preflight and claim its own terminal while the first was held.
  const deadline=Date.now()+5000;
  while(Date.now()<deadline&&!store.nativeFrontends(project.id).length)await delay(50);
 }finally{
  rmSync(preflightHold);
  await observeCoreOwners();
 }
 const mixedTranscripts=await Promise.all([externalRecovery,hostedRecovery].map(transcript));
 const shared=store.nativeFrontends(project.id)[0];
 assert.ok(shared);
 const sharedTerminal=shared.native!.owner!.terminal!;
 assert.notEqual(sharedTerminal,hostedRecovery);
 for(const output of mixedTranscripts)assert.ok(output.includes('Fixture Orchestrator '+sharedTerminal),output);
 for(const viewer of [externalRecovery,hostedRecovery])await detach(viewer);
 assert.deepEqual(store.intake(draft.id),shared);
 await hc('kill','--json',sharedTerminal);
 await until(async()=>(await hc('get','--json',sharedTerminal)).state==='finished'&&!store.nativeFrontends(project.id).length);
 rmSync(preflightEntered);
 writeFileSync(preflightHold,'hosted');
 const hostedFirst=await start(repo,'-InsideHerdr','-Yolo');
 let externalFollower:string;
 try{
  await until(()=>existsSync(preflightEntered));
  externalFollower=await start(repo);
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){
   const launched=(await hc('ls','--json','--label','factory-state='+coreState)).terminals;
   assert.equal(launched.length,0,'PowerShell must wait for the hosted startup before dispatching a Core terminal');
   assert.equal((await hc('get','--json',externalFollower)).state,'live',(await hc('read','--json',externalFollower)).text);
   await delay(50);
  }
 }finally{
  rmSync(preflightHold);
  await observeCoreOwners();
 }
 const hostedTranscripts=await Promise.all([hostedFirst,externalFollower].map(transcript));
 for(const output of hostedTranscripts)assert.ok(output.includes('Fixture Orchestrator '+hostedFirst),output);
 const resumed=store.nativeFrontends(project.id)[0];
 assert.ok(resumed);assert.equal(resumed.id,draft.id);
 assert.equal(resumed.native?.owner?.terminal,hostedFirst);
 assert.deepEqual(resumed.native?.backendCommand?.args,[]);
 assert.deepEqual(store.temporalAdmissionControl(draft.id),hold);
 await detach(externalFollower);
 assert.deepEqual(store.intake(draft.id),resumed);

 for(const [branch,flags,inherited,terminalState] of [['normal',[],staleTerminal,'finished'],['elevated',['-Yolo'],workerTerminal,'live']] as const){
  const checkout=join(f.root,branch);
  await git.command(repo,'worktree','add','-b',branch,checkout,'HEAD');
  assert.equal((await hc('get','--json',inherited)).state,terminalState);
  const viewer=await start(checkout,'-MatchingPath','-InheritedTerminal',inherited,...flags);
  try{await transcript(viewer);}finally{await observeCoreOwners();}
  const id=store.selection().active!,fresh=store.nativeFrontends(id)[0]!,freshTerminal=fresh.native!.owner!.terminal!;
  assert.equal(store.project(id).target,branch);
  assert.notEqual(freshTerminal,inherited,'PowerShell must open a Core terminal it owns');
  assert.notEqual(freshTerminal,recoveredTerminal);
  assert.deepEqual(fresh.native!.backendCommand!.args,flags.length?['--yolo']:[]);
  await detach(viewer);
 }
 const hostedCheckout=join(f.root,'hosted');
 await git.command(repo,'worktree','add','-b','hosted',hostedCheckout,'HEAD');
 const hosted=await start(hostedCheckout,'-MatchingPath','-InsideHerdr');
 try{
  await transcript(hosted);
  await until(async()=>(await hc('read','--json',hosted)).text.includes('Temporal address=replacement-fixture'));
 }finally{await observeCoreOwners();}
 const hostedProject=store.project(store.selection().active!);
 assert.equal(hostedProject.target,'hosted');
 assert.equal(store.nativeFrontends(hostedProject.id)[0]?.native?.owner?.terminal,hosted);
 assert.deepEqual(store.runnerOwner(),workerOwner);
 assert.equal((await hc('get','--json',workerTerminal)).pid,workerOwner.pid);
 assert.deepEqual(store.temporalRouteForRepository(repo),route);
});

// Interactive startup is the native launch authority: a Temporal Worker started from another environment is
// fenced so the next start uses the human's own environment (no retained run is bound to it here).
test('interactive startup fences a Temporal Worker that runs with another native environment',async t=>{
 const f=fixture(),store=new FactoryStore(join(f.root,'factory.sqlite')),worker=join(f.root,'worker.mjs');
 const taskQueue=stateTaskQueue(store.filename);
 writeFileSync(worker,`import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
 const store=new FactoryStore(${JSON.stringify(store.filename)});store.claimRunner({address:'fixture',namespace:'default',taskQueue:${JSON.stringify(taskQueue)}},
 ${JSON.stringify(realpathSync.native(fileURLToPath(new URL('../',import.meta.url))).toLowerCase())}, {state:${JSON.stringify(f.root)}});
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
 const {replaceStaleTemporalWorker}=await import(new URL('../experiments/temporal/worker-startup.mjs',import.meta.url).href) as
  {replaceStaleTemporalWorker(store:FactoryStore,state:string):Promise<boolean>};
 const previous=temporalNativeEnvironment();
 t.after(()=>restoreTemporalNativeEnvironment(previous));
 restoreTemporalNativeEnvironment({...temporalNativeEnvironment(f.environment)});
 assert.equal(await replaceStaleTemporalWorker(store,f.root),true);
 await until(()=>closed);
 assert.equal(store.runnerIsAlive(),false);
 restoreTemporalNativeEnvironment({...temporalNativeEnvironment(other)});
 assert.equal(await replaceStaleTemporalWorker(store,f.root),false,'Nothing is left to hand over');
});

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-native-env-')),home=join(root,'copilot'),codex=join(root,'codex'),app=join(root,'appdata'),cbmCache=join(root,'cbm-cache'),cbmRuntime=join(root,'cbm-runtime');
 for(const path of [home,codex,app,cbmCache,cbmRuntime])mkdirSync(path);writeFileSync(join(home,'guard.marker'),'private native policy');
 return {root,home,codex,app,cbmCache,cbmRuntime,environment:{...process.env,COPILOT_HOME:home,CODEX_HOME:codex,LOCALAPPDATA:app,
  CBM_CACHE_DIR:cbmCache,CBM_RUNTIME_DIR:cbmRuntime,
  HERDR_CORE_PATH:core,COPILOT_EXECUTABLE:join(root,'qualified-copilot.exe'),GH_EXECUTABLE:join(root,'qualified-gh.exe'),
  COPILOT_CLI_VERSION:'1.0.105',COPILOT_AUTO_UPDATE:'false',HF_CREDENTIAL_CANARY:'NEVER_SERIALIZE_THIS_VALUE'}};
}
function cleanupDirectory(root:string){assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});}

test('optional Temporal CLI preserves historical native fingerprints and binds explicit values',()=>{
 // Fixed vectors from the protocol-79 serializer, including its null fields and Windows key normalization.
 assert.equal(nativeLaunchFingerprint({}),'2358a1984034fe470f68f5c2efd5f190ac47d4ef7fa85685ae97f158ef6a9508');
 const env={PaTh:'C:/bin',COPILOT_AUTO_UPDATE:'false'};
 assert.equal(nativeLaunchFingerprint(env),'d5e375278590056a639e973909f710c4685f5c531c3e2fdd836e2290ce3340e6');
 const hashes=[undefined,'','C:/tools/temporal.exe','c:/tools/temporal.exe'].map(value=>nativeLaunchFingerprint({...env,temporal_cli:value}));
 assert.equal(new Set(hashes).size,4);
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

test('optional Temporal CLI restores historical, explicitly absent and configured snapshots',t=>{
 const original=temporalNativeEnvironment();
 t.after(()=>restoreTemporalNativeEnvironment(original));
 const captured={...original};delete captured.TEMPORAL_CLI;
 for(const snapshot of [captured,{...captured,TEMPORAL_CLI:null},{...captured,TEMPORAL_CLI:'fixture.exe'}]){
  process.env.TEMPORAL_CLI='other.exe';
  restoreTemporalNativeEnvironment(snapshot);
  assert.equal(process.env.TEMPORAL_CLI,snapshot.TEMPORAL_CLI??undefined);
 }
});

test('owned invocation receives caller native settings paths across the real Herdr service boundary',async t=>{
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
 await execute(process.execPath,[file],{windowsHide:true,timeout:10000,env:{...process.env,COPILOT_HOME:'stale-service-home',CODEX_HOME:'stale-service-home',COPILOT_EXECUTABLE:'stale-copilot',GH_EXECUTABLE:'stale-gh'}});
 assert.deepEqual(JSON.parse(readFileSync(output,'utf8')),{cleared:true,resolved:true,executableSelectorsCleared:true});
 writeNativeLaunch(file,entry,[],{...environment,GH_TOKEN:'DIFFERENT_CREDENTIAL'});
 assert.throws(()=>writeNativeLaunch(file,entry,[],{...environment,COPILOT_HOME:f.home}),/Retained native launch environment changed/);
 assert.equal(readFileSync(file,'utf8'),original);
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
