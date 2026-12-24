import type {FactoryStore,Intake} from '../store.ts';
import type {Project} from '../project/project.ts';
import {recordedProjectFile} from '../project/project-file.ts';
import {BACKEND_ROLES,readAdmissionConfiguration,repositoryProjectFile,sameBackendBinding,sameBackendSelection,type BackendConfiguration,type BackendSelection} from './backend-config.ts';
import type {CliCommand} from '../platform/cli-runtime.ts';
import {inspectBackendModels,type BackendSkillContext} from './backend-model-inspection.ts';
import {captureInstructions} from '../contracts/engineering-skills.ts';

interface QualifyOptions {
 inspect?:typeof inspectBackendModels;yolo?:boolean;
 /** The project's worker network hosts and approval wait, carried on each launch command for its workers. */
 permissions?:WorkerPermissions;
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
 {inspect,verifyProject,admission}:Pick<QualifyOptions,'inspect'>&{verifyProject?:boolean;admission?:ReturnType<typeof readAdmissionConfiguration>}={}):Promise<BackendSelection>{
 const app=process.env.LOCALAPPDATA!;
 const {configuration,permissions}=admission??readAdmissionConfiguration(app,projectFile,yolo,verifyProject?project:undefined);
 const active=store.selection();
 const registered=store.project(project.id);
 const fromProject=active.active===project.id&&!active.requested&&registered.repo===project.repo&&registered.target===project.target;
 const qualified=[intake.temporalBackend,fromProject?active.backend:undefined].find(selection=>
  selection&&matchesQualifiedRoles(selection,configuration));
 const selection=qualified??{configuration,commands:configuration
  ?await qualifyBackendCommands(configuration,app,project.repo,[{cwd:project.repo,snapshot}],{inspect})
  :{copilot:{executable:process.env.COPILOT_EXECUTABLE??(process.platform==='win32'?'copilot.exe':'copilot'),args:[]}}};
 return {...withPermissionOverride(selection,permissions.yolo,permissions),admitted:true};
}

/** The backend and project file an intake runs on when nothing captured them yet, as delivery resolves them at admission. */
export async function resolveIntakeBackend(store:FactoryStore,state:string,project:Project,intake:Pick<Intake,'temporalBackend'|'projectConfigFile'>,
 snapshot:ReturnType<typeof captureInstructions>,yolo?:boolean){
 const recorded=intake.projectConfigFile===undefined?recordedProjectFile(state,project.id):undefined;
 const projectConfigFile=intake.projectConfigFile??recorded??repositoryProjectFile(project.repo);
 return {projectConfigFile,temporalBackend:await resolveAdmissionBackend(store,project,intake,projectConfigFile,snapshot,yolo,{verifyProject:!!recorded})};
}

export function matchesQualifiedRoles(selection:BackendSelection,configuration:BackendConfiguration|undefined):boolean{
 if(!configuration)return !selection.configuration&&!!selection.commands.copilot?.executable?.trim();
 return BACKEND_ROLES.every(role=>{
  const binding=configuration.roles[role];
  return sameBackendBinding(selection.configuration?.roles[role],binding)&&
   (!binding||!!selection.commands[binding.cli]?.executable?.trim());
 });
}

export function withPermissionOverride(selection:BackendSelection,yolo:boolean|undefined,permissions?:WorkerPermissions):BackendSelection{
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

export async function qualifyBackendCommands(configuration:BackendConfiguration,app:string,repo:string,skills:BackendSkillContext[],
 options:QualifyOptions):Promise<BackendSelection['commands']>{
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
