import {ensureTemporalRoute} from './temporal-route.ts';
import {refreshStaleTemporalWorker} from './temporal-delegation.ts';
import type {FactoryStore,Intake} from './store.ts';
import type {Project} from './project.ts';
import {BACKEND_ROLES,readAdmissionConfiguration,sameBackendBinding,sameBackendCommand,sameBackendSelection,type BackendConfiguration,type BackendSelection} from './backend-config.ts';
import type {CliCommand} from './cli-runtime.ts';
import {inspectBackendModels,type BackendSkillContext} from './backend-model-inspection.ts';
import {existsSync} from 'node:fs';
import {nextIssue} from './issues.ts';
import {inspectCopilotCatalog} from './copilot-catalog.ts';
import {findCliExecutable} from './cli-runtime.ts';
import {modelSelection} from './copilot-session.ts';
import {captureInstructions} from './engineering-skills.ts';
import {validateNativeFrontendHandover,handoverNativeFrontends} from './native-handover.ts';
import {assertRunnerNativeEnvironment} from './chat.ts';
import {assertRecoveredWorker,type RecoveredWorker} from './orchestrator-startup.ts';

interface StartupBackendOptions {
 inspect?:typeof inspectBackendModels;intake?:string;native?:boolean;resume?:string;yolo?:boolean;
 /** The project's worker network hosts and approval wait, carried on each launch command for its workers. */
 permissions?:WorkerPermissions;
 retainedForegroundCommand?:CliCommand;
 recoveredWorker?:RecoveredWorker;
 /** Secondary admission retains this project's qualified launch, including stricter test profiles. */
 inheritSelection?:boolean;
}

export type WorkerPermissions=Pick<CliCommand,'network'|'approvalWaitMinutes'>;

export function retainedIntakeBackend(intake:Pick<Intake,'pending'|'temporalBackend'|'temporalTurnInvocation'>,
 yolo?:boolean,permissions?:WorkerPermissions):Intake['temporalBackend']{
 const captured=intake.temporalBackend;
 if(yolo===undefined||captured===undefined&&!intake.temporalTurnInvocation)return captured;
 const selected=captured?withPermissionOverride(captured,yolo,intake.pending?undefined:permissions):undefined;
 if(intake.pending&&(!selected||!sameBackendSelection(captured??undefined,selected)))
  throw Error('The pending intake turn cannot change its captured permissions; wait until it settles');
 if(!selected)throw Error('Changing retained intake permissions requires a qualified backend selection');
 return selected;
}

export async function resolveAdmissionBackend(store:FactoryStore,project:Project,intake:Pick<Intake,'temporalBackend'>,projectFile:string|undefined,
 snapshot:ReturnType<typeof captureInstructions>,yolo?:boolean,
 {inspect,verifyProject,admission}:Pick<StartupBackendOptions,'inspect'>&{verifyProject?:boolean;admission?:ReturnType<typeof readAdmissionConfiguration>}={}):Promise<BackendSelection>{
 const app=process.env.LOCALAPPDATA!;
 const {configuration,permissions}=admission??readAdmissionConfiguration(app,projectFile,yolo,verifyProject?project:undefined);
 const active=store.selection();
 const registered=store.project(project.id);
 const fromProject=active.active===project.id&&!active.requested&&registered.repo===project.repo&&registered.target===project.target;
 const qualified=[intake.temporalBackend,fromProject?active.backend:undefined].find(selection=>
  selection&&matchesQualifiedRoles(selection,configuration));
 const selection=qualified??{configuration,commands:configuration
  ?await qualifyBackendCommands(configuration,app,project.repo,[{cwd:project.repo,snapshot,foreground:false}],{inspect})
  :{copilot:{executable:process.env.COPILOT_EXECUTABLE??'copilot.exe',args:[]}}};
 return {...withPermissionOverride(selection,permissions.yolo,permissions),admitted:true};
}

function matchesQualifiedRoles(selection:BackendSelection,configuration:BackendConfiguration|undefined):boolean{
 if(!configuration)return !selection.configuration&&!!selection.commands.copilot?.executable?.trim();
 return BACKEND_ROLES.every(role=>{
  const binding=configuration.roles[role];
  return sameBackendBinding(selection.configuration?.roles[role],binding)&&
   (!binding||!!selection.commands[binding.cli]?.executable?.trim());
 });
}

function withPermissionOverride(selection:BackendSelection,yolo:boolean|undefined,permissions?:WorkerPermissions):BackendSelection{
 const inherited=structuredClone(selection);
 for(const command of Object.values(inherited.commands)){
  if(yolo===false)command.args=command.args.filter(arg=>arg!=='--yolo');
  else if(yolo===true&&!command.args.includes('--yolo'))command.args.push('--yolo');
  // The current permissions replace the retained ones; an empty host list removes earlier hosts.
  if(permissions){delete command.network;delete command.approvalWaitMinutes;Object.assign(command,workerPermissions(permissions));}
 }
 return inherited;
}
function workerPermissions(permissions:WorkerPermissions|undefined):WorkerPermissions{
 return permissions?{...(permissions.network?.length?{network:[...permissions.network]}:{}),
  ...(permissions.approvalWaitMinutes!==undefined?{approvalWaitMinutes:permissions.approvalWaitMinutes}:{})}:{};
}

export async function prepareStartupBackend(store:FactoryStore,project:Project,state:string,
 configuration:BackendConfiguration|undefined,options:StartupBackendOptions={}):Promise<BackendSelection|undefined>{
 await refreshStaleTemporalWorker(store,state);
 assertRunnerNativeEnvironment(store);
 ensureTemporalRoute(store,project);
 if(!configuration&&!store.selection().backend&&!store.selection().requestedBackend)return; // Untouched legacy startup remains the qualified path.
 const selectedIntake=options.intake?store.intake(options.intake):undefined;
 if(selectedIntake&&selectedIntake.project!==project.id)throw Error('Conversation belongs to another project');
 if(options.native){
  if((project.concurrency??Infinity)<2)throw Error('The configured model capacity cannot host a native foreground and its worker');
  if(!process.stdin.isTTY||!process.stdout.isTTY||!process.env.HC_TERMINAL_ID)throw Error('Configured foreground requires a native Herdr PTY');
 }else if(options.native===false&&selectedIntake?.native)
  throw Error('A retained native conversation cannot resume in the controlled console; reopen its native frontend');
 const previous=store.projects().find(item=>item.id===project.id);
 if(previous&&(previous.repo!==project.repo||previous.target!==project.target)&&store.list(project.id).length)
  throw Error('An existing assignment repository or target cannot change during startup');
 if(options.inheritSelection){
  const selection=store.selection();
  if(selection.requested&&(selection.active===project.id||selection.requested===project.id))
   throw Error('The startup selection is still reconciling; retain the assignment until it settles');
  if(selection.active===project.id&&selection.backend&&(!configuration||matchesQualifiedRoles(selection.backend,configuration))){
   if(previous?.repo!==project.repo||previous.target!==project.target)
    throw Error('The active launch belongs to a different repository or target');
   return withPermissionOverride(selection.backend,options.yolo,options.permissions);
  }
 }
 let commands:BackendSelection['commands'];
 const snapshot=captureInstructions(state);
 if(configuration){
  const foreground=configuration.roles.orchestrator.cli==='codex';
  const skills:BackendSkillContext[]=[{cwd:project.repo,snapshot,foreground}];
  const resumed=new Set(options.resume?[options.resume,...store.descendants(options.resume).filter(job=>job.pausedBy===options.resume).map(job=>job.id)]:[]);
  if(configuration.roles.developer.cli==='codex'||configuration.roles.verifier.cli==='codex'){
   for(const job of store.list(project.id)){
    if(['Delivered','Completed','Contributed','Cancelled'].includes(job.phase)||job.phase==='Paused'&&!resumed.has(job.id))continue;
    skills.push({cwd:job.workspace&&existsSync(job.workspace.path)?job.workspace.path:project.repo,snapshot:job.instructions??snapshot,foreground:false});
   }
  }
  if(foreground)for(const intake of store.intakes(project.id))if((intake.invocation||intake.pending&&(!intake.native||intake.coordination))&&!intake.invocation?.issue&&!nextIssue(intake)){
   const assigned=store.conversationJobs(intake)[0]?.instructions??intake.instructions??snapshot;
   skills.push({cwd:project.repo,snapshot:intake.invocation?.spec.instructions??assigned,foreground:true});
  }
  const unique:BackendSkillContext[]=[];
  for(const context of skills){
   const prior=unique.find(other=>other.cwd===context.cwd&&other.snapshot.directory===context.snapshot.directory&&other.snapshot.revision===context.snapshot.revision);
   if(prior)prior.foreground||=context.foreground;else unique.push({...context});
  }
  commands=await qualifyBackendCommands(configuration,process.env.LOCALAPPDATA!,project.repo,unique,options);
 }else{
  // Removing the global file restores actual legacy model preferences/defaults,
  // while retaining the managed foreground lifetime of this upgraded instance.
  const command={executable:process.env.COPILOT_EXECUTABLE??findCliExecutable('copilot'),args:[]};
  const catalog=await inspectCopilotCatalog(command,process.env.LOCALAPPDATA!);
  if(!catalog.authenticated)throw Error('Legacy Copilot authentication is unavailable');
  for(const role of ['orchestrator','developer','verifier'] as const){
   const choice=modelSelection(role,previous?.modelPreferences??project.modelPreferences),model=catalog.models.find(item=>item.id===choice.modelId&&item.enabled);
   if(!model||choice.reasoningEffort&&!model.reasoning.includes(choice.reasoningEffort))throw Error(`Legacy ${role} model/effort is unavailable`);
  }
  commands={copilot:command};
 }
 validateNativeFrontendHandover(store,state,project.id);
 return {configuration,commands};
}

async function qualifyBackendCommands(configuration:BackendConfiguration,app:string,repo:string,skills:BackendSkillContext[],
 options:Pick<StartupBackendOptions,'inspect'|'yolo'|'permissions'>):Promise<BackendSelection['commands']>{
 const observed=await (options.inspect??inspectBackendModels)(configuration,app,repo,skills);
 const commands:BackendSelection['commands']={};
 for(const [role,binding] of Object.entries(configuration.roles)){
  const executable=observed.executables[binding.cli];
  if(typeof executable!=='string'||!executable.trim())throw Error(`${role}: No qualified ${binding.cli} executable is available`);
  const startup=observed.catalogs.find(catalog=>catalog.cli===binding.cli)?.startup;
  commands[binding.cli]={executable,args:options.yolo?['--yolo']:[],...workerPermissions(options.permissions),
   ...(startup?.codexPermissionFingerprint?{codexPermissions:{cwd:startup.cwd,fingerprint:startup.codexPermissionFingerprint}}:{})};
 }
 return commands;
}

export async function configureStartupBackend(store:FactoryStore,project:Project,state:string,cli:string,
 configuration:BackendConfiguration|undefined,options:StartupBackendOptions={}):Promise<{selection:BackendSelection;revision:number;intake?:string}|undefined>{
 const ownerToken=options.intake?store.intake(options.intake).native?.owner?.token:undefined;
 ensureTemporalRoute(store,project);
 const route=store.temporalRouteForRepository(project.repo)!;
 {
  if(options.native===undefined)throw Error('This repository uses Temporal; open its native foreground or use the Temporal controls');
  if(options.native===false&&options.intake&&store.intake(options.intake).native)
   throw Error('A retained native conversation cannot resume in the controlled console; reopen its native frontend');
  if(store.runnerIsAlive()&&!store.runnerOwner()?.temporal)throw Error('The legacy Runner still owns this Factory state');
  if(store.list().some(job=>!['Delivered','Completed','Contributed','Cancelled'].includes(job.phase)||job.invocation||job.control)
    ||store.intakes().some(item=>item.invocation||item.coordination||item.native?.response))
   throw Error('Reconcile retained legacy work before configuring the Temporal foreground');
 }
 const selection=await prepareStartupBackend(store,project,state,configuration,options);
 if(options.recoveredWorker)assertRecoveredWorker(store,project,configuration,options.recoveredWorker);
 if(!selection)return;
 if(configuration&&options.retainedForegroundCommand&&
  !sameBackendCommand(selection.commands[configuration.roles.orchestrator.cli],options.retainedForegroundCommand))
  throw Error('The retained Orchestrator launch policy changed during startup preflight');
 {
  assertRunnerNativeEnvironment(store);
  const current=store.temporalRouteForRepository(project.repo);
  if(current?.attempt!==route.attempt||current.state!==route.state)throw Error('The Temporal repository route changed during startup');
  if(store.runnerIsAlive()&&!store.runnerOwner()?.temporal)throw Error('The legacy Runner still owns this Factory state');
 }
 const request=store.requestSelection(project,selection,true);
 const recovered=await handoverNativeFrontends(store,state,project.id);
 const intake=ownerToken?recovered.get(ownerToken)??options.intake:options.intake;
 const current=store.temporalRouteForRepository(project.repo);
 if(current?.attempt!==route.attempt||current.state!==route.state||store.intakes(project.id).some(item=>item.native?.owner?.retiring))
  throw Error('Temporal foreground ownership is unresolved');
 store.completeSelection(request.revision,project.id);
 return {selection,revision:request.revision+1,...(intake?{intake}:{})};
}
