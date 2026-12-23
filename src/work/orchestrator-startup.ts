import {refreshStaleTemporalWorker} from './temporal-delegation.ts';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,realpathSync} from 'node:fs';
import {userInfo} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual,promisify} from 'node:util';
import {assertRunnerNativeEnvironment,attachOrchestrator,inspectFactoryTerminal,launchFactoryProcess,liveCoreTerminal,readFactoryTerminalOutput} from '../agents/chat.ts';
import {nativeChildEnvironment,nativeLaunchFingerprint,nativeLaunchMismatch} from '../platform/native-launch-environment.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {TEMPORAL_WORKER_PROTOCOL,type FactoryStore,type Intake} from '../store.ts';
import {sameBackendBinding,type BackendConfiguration} from '../agents/backend-config.ts';
import type {Project} from '../project/project.ts';
import {repositoryOrchestrator} from '../project/startup.ts';
import {windowsPowerShellEnvironment} from '../platform/windows-powershell.ts';

const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const execute=promisify(execFile);
const factoryRoot=new URL(import.meta.url.endsWith('.ts')?'../../':'../../../',import.meta.url);
const canonical=(path:string)=>realpathSync.native(path).toLowerCase();
const foregroundName=(state:string,project:Project,configuration?:BackendConfiguration)=>
 'factory-'+digest([canonical(state),project.id,canonical(project.repo),project.target,configuration]).slice(0,24);

// Both entry paths use this gate for environment checks, dispatch and ownership.
export async function lockOrchestratorStartup(state:string,project:Project):Promise<()=>void>{
 const database=new DatabaseSync(join(state,foregroundName(state,project)+'-startup.sqlite'));
 const deadline=Date.now()+60000;
 try{
  while(true){
   try{database.exec('BEGIN IMMEDIATE');return ()=>database.close();}
   catch(error){if((error as {errcode?:number}).errcode!==5||Date.now()>=deadline)throw error;}
   await delay(100);
  }
 }catch(error){database.close();throw error;}
}

export function matchingOrchestrator(store:FactoryStore,intake:Intake|undefined,
 configuration:BackendConfiguration|undefined){
 return intake&&isDeepStrictEqual(configuration,store.selection().backend?.configuration)&&
  sameBackendBinding(configuration?.roles.orchestrator,intake.native?.backend)?intake:undefined;
}

export interface RecoveredWorker {
 owner:NonNullable<ReturnType<FactoryStore['runnerOwner']>>;
 route:NonNullable<ReturnType<FactoryStore['temporalRouteForRepository']>>;
}

export interface OrchestratorLaunch {
 name:string;
 context:string;
 worker?:RecoveredWorker;
}

// Core starts from its own environment. Do not substitute its account, auth overrides or explicit Temporal selectors.
function foregroundContext(environment=process.env):string{
 const user=userInfo();
 return digest([user.username,user.homedir,nativeLaunchFingerprint(environment),...[
  'USERPROFILE','HOME','GH_CONFIG_DIR','XDG_CONFIG_HOME','GH_TOKEN','GITHUB_TOKEN','COPILOT_GITHUB_TOKEN',
  'CODEX_API_KEY','OPENAI_API_KEY','HERDR_TEMPORAL_ADDRESS','HERDR_TEMPORAL_NAMESPACE',
 ].map(key=>process.env[key])]);
}

async function recoverWorkerPath(store:FactoryStore,project:Project,state:string){
 const owner=store.runnerOwner(),route=store.temporalRouteForRepository(project.repo);
 if(!route||!owner?.temporal||(owner.protocol??0)<TEMPORAL_WORKER_PROTOCOL||
  !store.runnerIsAlive()||!nativeLaunchMismatch(owner))return;
 if((process.env.HERDR_TEMPORAL_ADDRESS!==undefined&&process.env.HERDR_TEMPORAL_ADDRESS!==owner.temporal.address)||
  (process.env.HERDR_TEMPORAL_NAMESPACE!==undefined&&process.env.HERDR_TEMPORAL_NAMESPACE!==owner.temporal.namespace))return;
 if(!Number.isSafeInteger(owner.pid)||owner.pid<=0)return;
 const powershell=join(process.env.SystemRoot!,'System32/WindowsPowerShell/v1.0/powershell.exe');
 try{
  const {factoryTaskQueue}=await import(new URL('src/temporal/worker-queue.mjs',factoryRoot).href) as {
   factoryTaskQueue(state:string):string;
  };
  if(owner.temporal.taskQueue!==factoryTaskQueue(route.state))return;
  const {stdout}=await execute(powershell,['-NoProfile','-NonInteractive','-Command',
   `(Get-CimInstance Win32_Process -Filter 'ProcessId=${owner.pid}').CommandLine`],
   {env:windowsPowerShellEnvironment(),windowsHide:true,timeout:5000});
  const argument=/(?:"([^"]+)"|(\S+))\s*$/.exec(stdout.trim());
  const file=realpathSync.native(argument?.[1]??argument?.[2]??'');
  if(!/^runner-[a-f0-9-]{36}\.mjs$/i.test(basename(file))||
   dirname(file).toLowerCase()!==canonical(state))return;
  const path:unknown=JSON.parse(/^const environment=(.+);\r?$/m.exec(readFileSync(file,'utf8'))?.[1]??'null')?.PATH;
  if(typeof path!=='string')return;
  const environment={...nativeChildEnvironment(),PATH:path};
  if(nativeLaunchMismatch(owner,environment)||!isDeepStrictEqual(store.runnerOwner(),owner)||
   processIdentity(owner.pid)!==owner.identity||!isDeepStrictEqual(store.temporalRouteForRepository(project.repo),route))return;
  return {path,worker:{owner,route}};
 }catch{
  // If the bound launcher cannot prove a PATH-only difference, keep the normal startup assertion.
 }
}

export async function startupWorkerPath(store:FactoryStore,state:string,project:Project,
 configuration:BackendConfiguration|undefined,allowWorkerPath:boolean){
 const selection=store.selection();
 const registered=allowWorkerPath&&selection.active===project.id&&!selection.requested?store.project(project.id):undefined;
 const recovery=registered&&registered.target===project.target&&canonical(registered.repo)===canonical(project.repo)&&
  isDeepStrictEqual(configuration,selection.backend?.configuration)?await recoverWorkerPath(store,project,state):undefined;
 if(!recovery){await refreshStaleTemporalWorker(store,state);assertRunnerNativeEnvironment(store);}
 return recovery;
}

export async function openOrchestrator(store:FactoryStore,state:string,project:Project,cli:string,args:string[],
 configuration:BackendConfiguration|undefined,allowWorkerPath:boolean):Promise<number>{
 state=canonical(state);
 const name=foregroundName(state,project,configuration);
 let unlock: (()=>void)|undefined=await lockOrchestratorStartup(state,project);
 const release=()=>{unlock?.();unlock=undefined;};
 let context:string,terminal:string;
 try{
  let existing=await repositoryOrchestrator(process.cwd(),store);
  const viewer=matchingOrchestrator(store,existing,configuration);
  if(viewer?.project===project.id){
   const attached=await attachOrchestrator(store,viewer,release);
   if(attached!==undefined)return attached;
   existing=await repositoryOrchestrator(process.cwd(),store);
  }
  const recovery=await startupWorkerPath(store,state,project,configuration,!existing&&allowWorkerPath);
  const environment=recovery?{...nativeChildEnvironment(),PATH:recovery.path}:process.env;
  context=foregroundContext(environment);
  const request:OrchestratorLaunch={name,context,worker:recovery?.worker};
  const pending=await liveCoreTerminal(name);
  terminal=pending?.address??await launchFactoryProcess(state,cli,['chat','--internal-foreground',JSON.stringify(request),'--state',state,...args],
   {name,context,cwd:process.cwd(),environment});
 }finally{
  // The validated Core child takes the same gate before selection and handover.
  release();
 }
 const deadline=Date.now()+60000;
 while(Date.now()<deadline){
  const detail=await inspectFactoryTerminal(state,terminal);
  if(detail.address!==terminal||detail.labels?.['factory-foreground']!==name)throw Error('Orchestrator startup terminal ownership changed');
  if(detail.labels['factory-foreground-context']!==context)throw Error('The pending Orchestrator uses a different native startup environment');
  if(detail.state!=='live'){
   // An already-hosted startup may have won the shared gate. The Core child
   // yields without attaching so only this viewer attaches to the winner.
   if(detail.exit_code===0){
    const winner=matchingOrchestrator(store,await repositoryOrchestrator(process.cwd(),store),configuration);
    if(winner?.project===project.id){
     const attached=await attachOrchestrator(store,winner);
     if(attached!==undefined)return attached;
    }
   }
   throw Error((await readFactoryTerminalOutput(terminal)).trim()||'Orchestrator exited before claiming its terminal');
  }
  const owner=store.nativeFrontends(project.id).find(item=>item.native?.owner?.terminal===terminal&&!item.native?.owner?.retiring);
  if(owner){
   const attached=await attachOrchestrator(store,owner);
   if(attached!==undefined)return attached;
  }
  await delay(250);
 }
 throw Error('Orchestrator startup is still pending in Core terminal '+terminal);
}

export async function validateOrchestratorLaunch(store:FactoryStore,state:string,project:Project,configuration:BackendConfiguration|undefined,
 request:OrchestratorLaunch){
 const terminal=process.env.HC_TERMINAL_ID;
 if(!terminal||!process.stdin.isTTY||!process.stdout.isTTY||request.context!==foregroundContext())
  throw Error('Core Orchestrator startup requires the original native account, authorization and a Core PTY');
 const detail=await inspectFactoryTerminal(state,terminal);
 if(detail.address!==terminal||detail.state!=='live'||detail.pid!==process.pid||
  detail.labels?.['factory-foreground']!==request.name||detail.labels['factory-foreground-context']!==request.context||
  request.name!==foregroundName(state,project,configuration))
  throw Error('Orchestrator startup does not match the selected project and terminal');
}

export function assertRecoveredWorker(store:FactoryStore,project:Project,configuration:BackendConfiguration|undefined,
 {owner,route}:RecoveredWorker):void{
 const selection=store.selection();
 if(processIdentity(owner.pid)!==owner.identity||!isDeepStrictEqual(store.runnerOwner(),owner)||
  nativeLaunchMismatch(owner)||!isDeepStrictEqual(store.temporalRouteForRepository(project.repo),route)||
  selection.active!==project.id||selection.requested||
  !isDeepStrictEqual(configuration,selection.backend?.configuration))
  throw Error('The selected Worker or repository route changed before Orchestrator startup');
}
