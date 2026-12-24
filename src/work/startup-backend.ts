import {existsSync} from 'node:fs';
import {matchesQualifiedRoles,qualifyBackendCommands,withPermissionOverride,type WorkerPermissions} from '../agents/backend-startup.ts';
import type {BackendConfiguration,BackendSelection} from '../agents/backend-config.ts';
import type {BackendSkillContext,inspectBackendModels} from '../agents/backend-model-inspection.ts';
import {assertRunnerNativeEnvironment} from '../agents/chat.ts';
import {inspectCopilotCatalog} from '../agents/copilot-catalog.ts';
import {modelSelection} from '../agents/copilot-session.ts';
import {captureInstructions} from '../contracts/engineering-skills.ts';
import {findCliExecutable} from '../platform/cli-runtime.ts';
import type {Project} from '../project/project.ts';
import {ensureTemporalRoute} from '../project/temporal-route.ts';
import type {FactoryStore} from '../store.ts';
import {refreshStaleTemporalWorker} from './temporal-delegation.ts';

interface StartupBackendOptions {
 inspect?:typeof inspectBackendModels;yolo?:boolean;
 /** The project's worker network hosts and approval wait, carried on each launch command for its workers. */
 permissions?:WorkerPermissions;
 /** Secondary admission retains this project's qualified launch, including stricter test profiles. */
 inheritSelection?:boolean;
}

export async function prepareStartupBackend(store:FactoryStore,project:Project,state:string,
 configuration:BackendConfiguration|undefined,options:StartupBackendOptions={}):Promise<BackendSelection|undefined>{
 await refreshStaleTemporalWorker(store,state);
 assertRunnerNativeEnvironment(store);
 ensureTemporalRoute(store,project);
 if(!configuration&&!store.selection().backend&&!store.selection().requestedBackend)return; // Untouched legacy startup remains the qualified path.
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
  const skills:BackendSkillContext[]=[{cwd:project.repo,snapshot}];
  if(configuration.roles.developer.cli==='codex'||configuration.roles.verifier.cli==='codex'){
   for(const job of store.list(project.id)){
    if(['Delivered','Completed','Contributed','Cancelled'].includes(job.phase)||job.phase==='Paused')continue;
    skills.push({cwd:job.workspace&&existsSync(job.workspace.path)?job.workspace.path:project.repo,snapshot:job.instructions??snapshot});
   }
  }
  const unique:BackendSkillContext[]=[];
  for(const context of skills){
   if(!unique.some(other=>other.cwd===context.cwd&&other.snapshot.directory===context.snapshot.directory&&other.snapshot.revision===context.snapshot.revision))unique.push(context);
  }
  commands=await qualifyBackendCommands(configuration,process.env.LOCALAPPDATA!,project.repo,unique,options);
 }else{
  // Removing the global file restores actual legacy model preferences/defaults.
  const command={executable:process.env.COPILOT_EXECUTABLE??findCliExecutable('copilot'),args:[]};
  const catalog=await inspectCopilotCatalog(command,process.env.LOCALAPPDATA!);
  if(!catalog.authenticated)throw Error('Legacy Copilot authentication is unavailable');
  for(const role of ['orchestrator','developer','verifier'] as const){
   const choice=modelSelection(role,previous?.modelPreferences??project.modelPreferences),model=catalog.models.find(item=>item.id===choice.modelId&&item.enabled);
   if(!model||choice.reasoningEffort&&!model.reasoning.includes(choice.reasoningEffort))throw Error(`Legacy ${role} model/effort is unavailable`);
  }
  commands={copilot:command};
 }
 return {configuration,commands};
}
