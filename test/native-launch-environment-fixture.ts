import {testModel} from '../src/install/test-model.ts';
import './require-harness.ts';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {cpSync,mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {FactoryStore} from '../src/store.ts';
import {GitDelivery} from '../src/project/git.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';
import {nativeLaunchEnvironment,nativeLaunchFingerprint,writeNativeLaunch} from '../src/platform/native-launch-environment.ts';
import {rememberState} from '../src/project/startup.ts';
import {canonicalPath} from '../src/platform/path-identity.ts';
import {workerInstallation} from '../src/worker-ownership.ts';
import {defaultHerdrCorePath} from '../src/agents/herdr-core-path.ts';

const execute=promisify(execFile);
export const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
export const hc=async(...args:string[])=>JSON.parse((await execute(core,args,{windowsHide:true,timeout:10000})).stdout);
export async function until(predicate:()=>Promise<boolean>|boolean){
 const end=Date.now()+60_000;
 while(Date.now()<end){
  if(await predicate())return;
  await delay(50);
 }
 throw Error('Owned test process observation incomplete');
}

export function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-native-env-')),home=join(root,'copilot'),codex=join(root,'codex'),app=join(root,'appdata'),cbmCache=join(root,'cbm-cache'),cbmRuntime=join(root,'cbm-runtime');
 for(const path of [home,codex,app,cbmCache,cbmRuntime])mkdirSync(path);writeFileSync(join(home,'guard.marker'),'private native policy');
 return {root,home,codex,app,cbmCache,cbmRuntime,environment:{...process.env,COPILOT_HOME:home,CODEX_HOME:codex,LOCALAPPDATA:app,
  CBM_CACHE_DIR:cbmCache,CBM_RUNTIME_DIR:cbmRuntime,
  HERDR_CORE_PATH:core,COPILOT_EXECUTABLE:join(root,'qualified-copilot.exe'),GH_EXECUTABLE:join(root,'qualified-gh.exe'),
  COPILOT_CLI_VERSION:'1.0.105',COPILOT_AUTO_UPDATE:'false',HF_CREDENTIAL_CANARY:'NEVER_SERIALIZE_THIS_VALUE'}};
}

export async function projectStartupFixture(t:TestContext,address='fixture'){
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
 const backend={cli:'copilot',model:testModel.modelId,reasoning:'low'} as const;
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
 async listModels(){return [{id:'${testModel.modelId}',supportedReasoningEfforts:['low']}];} async stop(){return [];}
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
 writeFileSync(staleOwner,`import {attachWorkerJob,readProcessIdentity} from ${JSON.stringify(new URL('../src/platform/windows-job.ts',import.meta.url).href)};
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
 const binding={address,namespace:'default',taskQueue:'herdr-factory-'+createHash('sha256').update(route.state).digest('hex').slice(0,24),identity:'fixture'};
 writeFileSync(worker,`import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
 const store=new FactoryStore(${JSON.stringify(join(f.root,'factory.sqlite'))});
 store.claimRunner(JSON.parse(process.argv[2]), ${JSON.stringify(canonicalPath(workerInstallation))},
  {state:${JSON.stringify(f.root)}});
 setInterval(()=>{},1000);`);
 const startWorker=(runtime:typeof binding)=>launch(repo,process.execPath,
  writeNativeLaunch(join(f.root,'runner-'+randomUUID()+'.mjs'),worker,[JSON.stringify(runtime)],environment));
 const originalWorkerTerminal=await startWorker(binding);
 await until(()=>store.runnerIsAlive());
 const originalWorker=store.runnerOwner()!;
 assert.equal(originalWorker.nativeEnvironment,nativeLaunchFingerprint(environment));
 const differentPath=join(f.root,'different-path');
 mkdirSync(differentPath);
 // Shadow an unused tool so recovery still exercises a genuine PATH mismatch.
 writeFileSync(join(differentPath,'claude.exe'),'unexecuted fixture');
 const caller=join(f.root,'caller.ps1');
 writeFileSync(caller,`param([switch]$Yolo,[switch]$MatchingPath,[switch]$OtherHome,[switch]$ExplicitState,[switch]$InsideHerdr,[switch]$OtherTemporal,[string]$InheritedTerminal)
 ${Object.entries(nativeLaunchEnvironment(environment)).map(([key,value])=>`\$env:${key} = ${value===null?'$null':ps(value)}`).join('\n ')}
 if (!$MatchingPath) { \$env:Path = ${ps(differentPath+';')} + \$env:Path }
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
 return {f,repo,git,store,project,route,draft,hold,settledSelection,backend,configFile,configContents,preflightHold,preflightEntered,
  binding,startWorker,originalWorker,originalWorkerTerminal,start,transcript,detach,observeCoreOwners,owners,list,coreState,stale,staleTerminal};
}
