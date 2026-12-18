import {mergeCostPolicy,parseCostBudgets,type CostPolicy} from './cost-budget.ts';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {loadProject,projectFileCandidates,type Project} from './project.ts';
import {projectCheckWarnings} from './project-check-warnings.ts';
import {parsePermissions,permissionsSection,resolvePermissionLayers} from './permissions.ts';
import {parseDashboardOrigins} from './dashboard-auth.ts';
import {ConfigurationRuleError,configurationFileProblem,ConfigurationFileError,parseConfigurationJson,withConfigurationFile} from './configuration-file-error.ts';
import {globalConfigFile} from './state-home.ts';
import {projectGitEnvironment} from './project-git-environment.ts';
import {DEFAULT_NARROWING_ROUNDS,parseTriageSettings,type TriageSettings} from './orchestrator-triage.ts';
import {parseCodebaseMemoryLimits,resolveCodebaseMemoryLimits} from './codebase-memory-limits.ts';
import {DEFAULT_OWNER_TIMEOUT_HOURS,parseHoldSettings,type HoldSettings} from './owner-hold.ts';

export type CliBackend='copilot'|'codex'|'claude';
export const CLI_BACKENDS=['copilot','codex','claude'] as const satisfies readonly CliBackend[];
export type FactoryRole='orchestrator'|'developer'|'verifier';
export interface BackendBinding {cli:CliBackend;model:string;reasoning:string}
/** Roles of one turn each: the Orchestrator's triage of a stopped ticket and the independent review of its ruling. */
export type DecisionRole='triage'|'rulingReview';
const ROLES=['orchestrator','developer','verifier'] as const satisfies readonly FactoryRole[];
const DECISION_FALLBACKS={triage:'orchestrator',rulingReview:'verifier'} as const satisfies Record<DecisionRole,FactoryRole>;
const DECISION_ROLES=Object.keys(DECISION_FALLBACKS) as DecisionRole[];
export const BACKEND_ROLES=[...ROLES,...DECISION_ROLES] as const;
/** `triage` and `rulingReview` are present only when configured; they fall back to the orchestrator and the verifier. */
export interface BackendConfiguration {version:1;roles:Record<FactoryRole,BackendBinding>&Partial<Record<DecisionRole,BackendBinding>>}

/** The triage turn's and the ruling review's backends: configured, or the orchestrator's and the verifier's. */
export function triageBindings(configuration:BackendConfiguration):Record<DecisionRole,BackendBinding>{
 return {triage:configuration.roles.triage??configuration.roles.orchestrator,rulingReview:configuration.roles.rulingReview??configuration.roles.verifier};
}

/**
 * A model family is its provider and model line: `codex:astra` for gpt-6.2-astra and gpt-6.3-astra alike, `claude:opus` for
 * opus and claude-opus-5-5. Versions of one line share their training lineage and blind spots; different lines (sol and
 * astra, opus and sonnet) and different providers count as different families.
 */
export function modelFamily(binding:Pick<BackendBinding,'cli'|'model'>&Partial<BackendBinding>):string{
 const model=binding.model.toLowerCase();
 const line=binding.cli==='claude'?/(opus|sonnet|haiku|fable)/.exec(model)?.[1]??model
  :model.replace(/^(gpt|o)-?[\d.]+-?/,'').replace(/-?\d[\d.-]*$/,'')||model;
 return `${binding.cli}:${line}`;
}
export interface BackendSelection {
 configuration?:BackendConfiguration;
 commands:Partial<Record<CliBackend,import('./cli-runtime.ts').CliCommand>>;
 admitted?:true;
 /** A superagent start grant binds the policy before the turn or goal is retained. */
 frozenPermissions?:true;
}

export function sameBackendBinding(a:BackendBinding|undefined,b:BackendBinding|undefined):boolean{
 return a?.cli===b?.cli&&a?.model===b?.model&&a?.reasoning===b?.reasoning;
}

/** Worker permissions carried on a command, with the defaults an older capture leaves implicit. */
function workerPermissionKey(command:import('./cli-runtime.ts').CliCommand|undefined){
 return command?[[...command.network??[]].sort(),command.approvalWaitMinutes??30]:null;
}
export function sameBackendCommand(a:import('./cli-runtime.ts').CliCommand|undefined,b:import('./cli-runtime.ts').CliCommand|undefined):boolean{
 return a?.executable===b?.executable&&a?.codexPermissions?.cwd===b?.codexPermissions?.cwd&&
  a?.codexPermissions?.fingerprint===b?.codexPermissions?.fingerprint&&JSON.stringify(a?.args)===JSON.stringify(b?.args)&&
  JSON.stringify(workerPermissionKey(a))===JSON.stringify(workerPermissionKey(b));
}

export function sameBackendSelection(a:BackendSelection|undefined,b:BackendSelection|undefined):boolean{
 const key=(value:BackendSelection|undefined)=>value===undefined?null:[
  ...BACKEND_ROLES.map(role=>{
   const binding=value.configuration?.roles[role];return binding?[binding.cli,binding.model,binding.reasoning]:null;
  }),...CLI_BACKENDS.map(cli=>{
   const command=value.commands[cli];return command?[command.executable,command.args,command.codexPermissions?.cwd,command.codexPermissions?.fingerprint,workerPermissionKey(command)]:null;
  })];
 return JSON.stringify(key(a))===JSON.stringify(key(b));
}

/** One configuration level: a partial default and partial role settings. */
export interface BackendLayer {default:Partial<BackendBinding>;roles:Partial<Record<FactoryRole|DecisionRole,Partial<BackendBinding>>>;costBudgets?:CostPolicy}
export type BackendSource='project role'|'project default'|'global role'|'global default';
type BindingSources=Record<keyof BackendBinding,BackendSource>;
export type BackendSources=Record<FactoryRole,BindingSources>&Partial<Record<DecisionRole,BindingSources>>;

/** Validate the global file (which carries `version: 1`) or a project config's `backend` section. */
export function parseBackendLayer(value:unknown,level:'global'|'project'):BackendLayer{
 const object=backendFields(value,level);
 const roles=object.roles===undefined?{}:record(object.roles,[...BACKEND_ROLES]);
 const costBudgets=object.costBudgets===undefined?undefined:mergeCostPolicy(parseCostBudgets(object.costBudgets,'global'),{});
 return {...(costBudgets?{costBudgets}:{}),default:object.default===undefined?{}:binding(object.default),
  roles:Object.fromEntries(Object.entries(roles).map(([role,setting])=>[role,binding(setting)]))};
}

function backendFields(value:unknown,level:'global'|'project'){
 const object=record(value,level==='global'?['version','default','roles','permissions','dashboard','triage','holds','projectDefaults','selfTarget','superagentChatCommand','codebaseMemoryLimits','costBudgets']:['default','roles']);
 if(level==='global'&&object.version!==1)throw new ConfigurationRuleError('version must be 1');
 return object;
}

export function readGlobalBackendLayer(localAppData:string):BackendLayer|undefined{
 return readGlobalConfiguration(localAppData)?.backend;
}

export function readTriageAutoApply(localAppData:string|undefined,project?:TriageSettings):boolean{
 return project?.autoApply??(localAppData?readGlobalConfiguration(localAppData)?.triage?.autoApply:undefined)??false;
}

export function resolveNarrowingRounds(localAppData:string|undefined,project?:TriageSettings):number{
 return project?.narrowingRounds??(localAppData?readGlobalConfiguration(localAppData)?.triage?.narrowingRounds:undefined)??DEFAULT_NARROWING_ROUNDS;
}

export function resolveOwnerTimeoutHours(localAppData:string|undefined,project?:HoldSettings):number{
 return project?.ownerTimeoutHours??(localAppData?readGlobalConfiguration(localAppData)?.holds?.ownerTimeoutHours:undefined)??DEFAULT_OWNER_TIMEOUT_HOURS;
}

type ChatCommand={executable:string;args:string[]};

export function readSuperagentChatCommand(localAppData:string):ChatCommand|undefined {
 return readGlobalConfiguration(localAppData)?.superagentChatCommand;
}

function parseSuperagentChatCommand(value:unknown):ChatCommand {
 const {executable,args=[]}=record(value,['executable','args']);
 if(typeof executable!=='string'||!executable.trim()||executable.includes('\0')||!Array.isArray(args)||
   args.some(arg=>typeof arg!=='string'||arg.includes('\0')))
  throw Error('superagentChatCommand requires an executable and optional string arguments');
 return {executable,args};
}

const backendConfigFile=(localAppData:string)=>withConfigurationFile('config.json',()=>globalConfigFile(localAppData));

function readGlobalConfiguration(localAppData:string,file=backendConfigFile(localAppData)){
 const value=readGlobalConfigurationFile(file);
 if(value===undefined)return;
 const context=`Invalid backend configuration ${file}`;
 return withConfigurationFile(file,()=>{
  const layer=parseBackendLayer(value,'global');
  // A file without backend settings leaves the built-in default in force.
  if(value.dashboard!==undefined)parseDashboardOrigins(value.dashboard);
  const triage=value.triage===undefined?undefined:parseTriageSettings(value.triage);
  const holds=value.holds===undefined?undefined:parseHoldSettings(value.holds);
  if(value.codebaseMemoryLimits!==undefined)parseCodebaseMemoryLimits(value.codebaseMemoryLimits);
  const superagentChatCommand=value.superagentChatCommand===undefined?undefined:parseSuperagentChatCommand(value.superagentChatCommand);
  return {file,value,triage,holds,superagentChatCommand,costBudgets:layer.costBudgets,backend:value.default===undefined&&value.roles===undefined?undefined:layer};
 },context);
}

function readGlobalConfigurationFile(file:string){
 let contents:string;
 try{contents=readFileSync(file,'utf8');}
 catch(error){
  if((error as NodeJS.ErrnoException).code==='ENOENT')return;
  throw new ConfigurationFileError(file,error,`Cannot read backend configuration ${file}`);
 }
 return parseConfigurationJson(file,contents,`Invalid backend configuration ${file}`);
}

/** The `backend` section of a project config file (crucible.json, herdr-factory.json or a project.json), if any. */
export function projectBackendLayer(file:string):BackendLayer|undefined{
 return projectLayer(readProjectConfiguration(file),file);
}

function readProjectConfiguration(file:string,required=false):{backend?:unknown;permissions?:unknown;costBudgets?:unknown;id?:unknown;repo?:unknown;target?:unknown;checks?:unknown;cleanChecks?:unknown}|undefined{
 const context=`Cannot read project configuration ${file}`;
 let contents:string;
 try{contents=readFileSync(file,'utf8');}
 catch(error){
  if(!required&&(error as NodeJS.ErrnoException).code==='ENOENT')return;
  throw new ConfigurationFileError(file,error,context);
 }
 return parseConfigurationJson(file,contents,context);
}

function projectLayer(value:{backend?:unknown}|undefined,file:string):BackendLayer|undefined{
 if(value?.backend===undefined)return;
 return withConfigurationFile(file,()=>parseBackendLayer(value.backend,'project'),`Invalid backend configuration in ${file}`);
}

/**
 * Most specific wins, per role and per field: project role > project default > global role > global default.
 * The CLI is chosen first; a model or reasoning setting applies only from a level whose own or inherited CLI is that CLI.
 * Without any configuration the built-in default (the legacy Copilot workflow) stays in force.
 */
export function resolveBackendConfiguration(global:BackendLayer|undefined,project:BackendLayer|undefined):{configuration?:BackendConfiguration;sources?:BackendSources}{
 if(!global&&!project)return {};
 const roles={} as BackendConfiguration['roles'],sources={} as BackendSources;
 for(const role of ROLES){
  const resolved=resolveFactoryRole(role,global,project);
  roles[role]=resolved.binding;
  sources[role]=resolved.sources;
 }
 for(const role of DECISION_ROLES){
  const fallback=DECISION_FALLBACKS[role];
  const resolved=resolveDecisionRole(role,global,project,{binding:roles[fallback],sources:sources[fallback]});
  if(!resolved)continue;
  roles[role]=resolved.binding;
  sources[role]=resolved.sources;
 }
 return {configuration:{version:1,roles},sources};
}

type ResolvedRole={binding:BackendBinding;sources:BindingSources};

function resolveFactoryRole(role:FactoryRole,global:BackendLayer|undefined,project:BackendLayer|undefined):ResolvedRole{
 const levels:[BackendSource,Partial<BackendBinding>|undefined][]=[['project role',project?.roles[role]],['project default',project?.default],
  ['global role',global?.roles[role]],['global default',global?.default]];
 const cli=levels.find(([,setting])=>setting?.cli);
 if(!cli)throw Error(`Backend configuration selects no cli for the ${role}`);
 const choice=cli[1]!.cli!;
 // A level without its own cli refines the cli it would inherit: a role from the default beneath it, the project default from the global default.
 const inherited:Record<BackendSource,CliBackend|undefined>={'project role':choice,'global role':global?.default.cli,
  'project default':global?.default.cli,'global default':undefined};
 const pick=(field:'model'|'reasoning')=>{
  const found=levels.find(([source,setting])=>setting?.[field]&&(setting.cli??inherited[source])===choice);
  if(!found)throw Error(`Backend configuration gives the ${role} (${choice}) no ${field}; set it next to the cli`);
  return found;
 };
 const model=pick('model'),reasoning=pick('reasoning');
 return {binding:{cli:choice,model:model[1]!.model!,reasoning:reasoning[1]!.reasoning!},
  sources:{cli:cli[0],model:model[0],reasoning:reasoning[0]}};
}

function resolveDecisionRole(role:DecisionRole,global:BackendLayer|undefined,project:BackendLayer|undefined,base:ResolvedRole|undefined):ResolvedRole|undefined{
 const levels=[['project role',project?.roles[role]],['global role',global?.roles[role]]] as const;
 if(!levels.some(([,setting])=>setting))return;
 const cli=levels.find(([,setting])=>setting?.cli);
 const choice=cli?.[1]?.cli??base?.binding.cli;
 if(!choice)throw Error(`Backend configuration selects no cli for the ${role}`);
 const pick=(field:'model'|'reasoning')=>levels.find(([,setting])=>setting?.[field]&&(setting.cli??choice)===choice);
 const modelLevel=pick('model'),reasoningLevel=pick('reasoning'),inherited=choice===base?.binding.cli?base.binding:undefined;
 const model=modelLevel?.[1]?.model??inherited?.model,reasoning=reasoningLevel?.[1]?.reasoning??inherited?.reasoning;
 if(!model||!reasoning)throw Error(`Backend configuration gives the ${role} (${choice}) no ${model?'reasoning':'model'}; set it next to the cli`);
 return {binding:{cli:choice,model,reasoning},sources:{cli:cli?.[0]??base!.sources.cli,
  model:modelLevel?.[0]??base!.sources.model,reasoning:reasoningLevel?.[0]??base!.sources.reasoning}};
}

/** Effective backend for one launch: the global file merged with the project's `backend` section. */
export function readBackendConfiguration(localAppData:string,project?:BackendLayer):BackendConfiguration|undefined{
 const global=readGlobalBackendLayer(localAppData);
 try{return resolveBackendConfiguration(global,project).configuration;}
 catch(error){throw Error(`Invalid backend configuration: ${String(error)}`);}
}

/** One read per file so a concurrent edit cannot mix backend and permission settings at admission. */
export function readAdmissionConfiguration(localAppData:string,projectFile?:string,yolo?:boolean,expected?:Pick<Project,'id'|'repo'|'target'>){
 const project=projectFile?readProjectConfiguration(projectFile,true):undefined;
 if(expected&&(!projectFile||project?.id!==expected.id||project.target!==expected.target||
   typeof project.repo!=='string'||resolve(dirname(projectFile),project.repo)!==resolve(expected.repo)))
  throw Error(`Recorded project file ${projectFile} does not match the intake project ID, repository and target`);
 return admissionConfiguration(readGlobalConfiguration(localAppData),projectFile,project,yolo);
}

/** Use the same project bytes for the checks, backend binding and effective worker permissions. */
export function readProjectAdmission(localAppData:string,file:string,state?:string){
 const text=readFileSync(file,'utf8');
 const project=loadProject(file,text,state);
 const global=readGlobalConfiguration(localAppData);
 return {project,...admissionConfiguration(global,file,JSON.parse(text)),
  triageAutoApply:project.triage?.autoApply??global?.triage?.autoApply??false};
}

function admissionConfiguration(global:ReturnType<typeof readGlobalConfiguration>,projectFile:string|undefined,project:ReturnType<typeof readProjectConfiguration>,yolo?:boolean){
 mergeCostPolicy(global?.costBudgets??{},project?.costBudgets===undefined?{}:parseCostBudgets(project.costBudgets,'project'));
 const {configuration}=resolveBackendConfiguration(global?.backend,projectFile?projectLayer(project,projectFile):undefined);
 const permissions=resolvePermissionLayers(global?permissionsSection(global.value,global.file):undefined,
  projectFile?permissionsSection(project,projectFile):undefined,yolo);
 return {configuration,permissions};
}

function record(value:unknown,keys:string[]):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('expected a JSON object');
 const object=value as Record<string,unknown>;
 for(const key of Object.keys(object))if(!keys.includes(key))throw Error(`unsupported field ${key}`);
 return object;
}

/** A setting may name any subset of the fields; the merged result must be complete. */
function binding(value:unknown):Partial<BackendBinding>{
 const choice=record(value,['cli','model','reasoning']);
 if(choice.cli!==undefined&&!(CLI_BACKENDS as readonly unknown[]).includes(choice.cli))throw Error('cli must be copilot, codex or claude');
 for(const key of ['model','reasoning'])if(choice[key]!==undefined&&(typeof choice[key]!=='string'||!choice[key].trim()
  ||choice[key]!==choice[key].trim()||/[\x00-\x1f\x7f]/.test(choice[key])))throw Error(`${key} must be a nonempty single-line selection`);
 return Object.fromEntries(Object.entries(choice).filter(([,item])=>item!==undefined)) as Partial<BackendBinding>;
}

/** The project config whose `backend` section applies: an explicit project.json, else the repository's own config at cwd. */
export function startupProjectFile(projectArgument:string|undefined,cwd=process.cwd()):string|undefined{
 if(projectArgument?.toLowerCase().endsWith('.json'))return resolve(projectArgument);
 let root:string;
 try{root=execFileSync('git',['rev-parse','--show-toplevel'],{cwd,env:projectGitEnvironment(),encoding:'utf8',stdio:['ignore','pipe','ignore'],windowsHide:true}).trim();}catch{return;}
 return repositoryProjectFile(root);
}

export function repositoryProjectFile(repo:string):string|undefined{
 return projectFileCandidates(resolve(repo)).find(file=>existsSync(file));
}

type SetupBackendFields={backend?:unknown;permissions?:unknown;costBudgets?:unknown;triage?:unknown;autonomy?:unknown};

/** Inspect shared configuration bytes once, while keeping validation failures local to each setting. */
export function inspectSetupBackend(localAppData:string,project:SetupBackendFields|undefined,projectFile?:string){
 const read=<T>(file:string,section:()=>T)=>{
  try{return {value:section()};}
  catch(error){return {problem:configurationFileProblem(error,file)};}
 };
 const global=read('config.json',()=>{
  const file=backendConfigFile(localAppData);
  const raw=readGlobalConfigurationFile(file);
  return {file,fields:raw===undefined?undefined:withConfigurationFile(file,()=>backendFields(raw,'global'))};
 });
 if(!global.value)return {problem:global.problem};
 const {file:globalFile,fields}=global.value;
 const budgets=read(project?.costBudgets===undefined?globalFile:projectFile??globalFile,()=>mergeCostPolicy(
  fields?.costBudgets===undefined?{}:withConfigurationFile(globalFile,()=>mergeCostPolicy(parseCostBudgets(fields.costBudgets,'global'),{})),
  project?.costBudgets===undefined?{}:parseCostBudgets(project.costBudgets,'project')));
 const permissions=read(projectFile??globalFile,()=>resolvePermissionLayers(
  withConfigurationFile(globalFile,()=>fields?.permissions===undefined?undefined:parsePermissions(fields.permissions)),
  project?.permissions===undefined?undefined:parsePermissions(project.permissions)));
 const triage=read(projectFile??globalFile,()=>{
  const local=project?.triage===undefined?undefined:parseTriageSettings(project.triage);
  const defaults=fields?.triage===undefined?undefined:withConfigurationFile(globalFile,()=>parseTriageSettings(fields.triage));
  return {autonomy:project?.autonomy==='conservative'?'conservative' as const:'ask' as const,
   autoApply:local?.autoApply??defaults?.autoApply??false,
   narrowingRounds:local?.narrowingRounds??defaults?.narrowingRounds??DEFAULT_NARROWING_ROUNDS};
 });
 const layers=read(projectFile??globalFile,()=>({
  global:withConfigurationFile(globalFile,()=>setupRoleLayer(fields,globalFile,'global')),
  project:setupRoleLayer(project?.backend===undefined?undefined:backendFields(project.backend,'project'),projectFile??globalFile,'project'),
 }));
 return {budgets,permissions,triage,layers};
}

function setupRoleLayer(fields:Record<string,unknown>|undefined,file:string,level:'global'|'project'){
 if(!fields||level==='global'&&fields.default===undefined&&fields.roles===undefined)return;
 const roles=fields.roles===undefined?{}:record(fields.roles,[...BACKEND_ROLES]);
 const defaults=fields.default===undefined?{}:binding(fields.default);
 return (role:FactoryRole|DecisionRole):BackendLayer=>({
  default:defaults,roles:roles[role]===undefined?{}:{[role]:withConfigurationFile(file,()=>binding(roles[role]))},
 });
}

export function inspectSetupRole(role:FactoryRole|DecisionRole,layers:NonNullable<ReturnType<typeof inspectSetupBackend>['layers']>['value'],
 base?:ResolvedRole){
 const global=layers?.global?.(role),project=layers?.project?.(role);
 if(role==='triage'||role==='rulingReview')return resolveDecisionRole(role,global,project,base)??base;
 if(global||project)return resolveFactoryRole(role,global,project);
}

/** Effective per-role backend and worker permissions with the level each value came from, for `config` and `init`. */
export function describeBackendConfiguration(localAppData:string,projectFile?:string,yolo?:boolean){
 const globalFile=backendConfigFile(localAppData);
 const global=readGlobalConfiguration(localAppData,globalFile),project=projectFile?readProjectConfiguration(projectFile):undefined;
 const costBudgets=mergeCostPolicy(global?.costBudgets??{},project?.costBudgets===undefined?{}:parseCostBudgets(project.costBudgets,'project'));
 const layer=projectFile?projectLayer(project,projectFile):undefined;
 const {configuration,sources}=withConfigurationFile(layer&&projectFile?projectFile:globalFile,()=>resolveBackendConfiguration(global?.backend,layer));
 const permissions=resolvePermissionLayers(
  withConfigurationFile(globalFile,()=>permissionsSection(global?.value,globalFile)),
  projectFile?permissionsSection(project,projectFile):undefined,yolo);
 const roles=Object.fromEntries(BACKEND_ROLES.map(role=>{
  const binding=configuration?.roles[role];
  const fallback=role==='triage'||role==='rulingReview'?`falls back to ${DECISION_FALLBACKS[role]}`:'built-in default (Copilot)';
  return [role,binding?{...binding,from:sources?.[role]}:fallback];
 }));
 return {global:globalFile,project:projectFile??null,codebaseMemoryLimits:resolveCodebaseMemoryLimits(localAppData),
  ...(Object.keys(costBudgets).length?{costBudgets}:{}),roles,warnings:projectFile&&project?projectCheckWarnings(projectFile,project):[],
  permissions:{yolo:{value:permissions.yolo,from:permissions.from.yolo},network:{value:permissions.network,from:permissions.from.network},
   approvalWaitMinutes:{value:permissions.approvalWaitMinutes,from:permissions.from.approvalWaitMinutes}}};
}
