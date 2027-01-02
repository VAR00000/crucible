import {commandFailure} from '../checks/command-failure.ts';
import {existsSync,lstatSync,readFileSync} from 'node:fs';
import {dirname,join,resolve,win32} from 'node:path';
import {BACKEND_ROLES,inspectSetupBackend,inspectSetupRole,type BackendBinding,type FactoryRole} from '../agents/backend-config.ts';
import {parseCheckBudget} from '../checks/check-budget.ts';
import {ConfigurationRuleError,configurationFileProblem,parseConfigurationJson} from '../platform/configuration-file-error.ts';
import {contractPurpose,latestContractCoverage,noContract,optionalProjectContract,
  type InvariantCoverage} from '../checks/contract-coverage.ts';
import type {DashboardView} from './dashboard-model.ts';
import {readProjectRules} from './dashboard-rules-data.ts';
import {trayInstalled} from './dashboard-tray.ts';
import {resolveCodebaseMemoryLimits,smallRepositoryReason} from '../memory/codebase-memory-limits.ts';
import {dashboardConfig,dashboardCredentials} from '../platform/dashboard-auth.ts';
import {samePath} from '../platform/path-identity.ts';
import {modelSelection} from '../agents/copilot-session.ts';
import {normalizedCostState,readCostLedger} from '../checks/cost-budget.ts';
import {projectFile} from './dashboard-actions.ts';
import {DEFAULT_MAX_REPAIR_ROUNDS} from '../work/loop-controller.ts';
import {checkBudget,loadProject,missingChecks,parseProjectChecks,parseProjectOptions,type Project} from '../project/project.ts';
import {hasProjectCode,localProjectGit,projectSetupFiles,projectSetupFindings} from '../project/project-setup-findings.ts';
import {suggestQualityChecks,type QualitySuggestion} from '../checks/quality-suggestions.ts';
import {personalDeclines} from '../project/personal-choices.ts';
import {declinedFeature,lintMissing,projectRecommendations,type Installation,type Recommendations} from '../project/recommendations.ts';
import {inspectOwnerNotifications} from '../superagent/owner-notifications.ts';
import {readSuperagentUse} from '../superagent/watch-queue.ts';
import {inferChecks} from '../project/startup.ts';
import {FactoryStore} from '../store.ts';
import {invocationTimeouts} from '../platform/timeouts.ts';
import {parseTrackerConfig,projectTracker} from '../project/tracker.ts';

/** The program of a check, and of a task runner the script it runs: "npm run lint" or "npm test". No other argument is shown, as it can hold a secret. */
function commandName(executable:string,args:readonly string[]){
  const program=win32.basename(executable),words=[program];
  if(/^(npm|npx|pnpm|yarn|bun|cargo|go|dotnet|make)(\.(cmd|exe))?$/i.test(program))
    if(args[0]==='test')words.push('test');
    else if(args[0]==='run'&&/^[a-z][\w:-]*$/i.test(args[1]??''))words.push('run',args[1]!);
  return words.join(' ');
}
function displayTracker(tracker:ReturnType<typeof projectTracker>){
  if(tracker.type!=='azure-devops')return tracker;
  try{
    const url=new URL(tracker.organization);
    return {...tracker,organization:url.origin+url.pathname};
  }catch{return {...tracker,organization:undefined};}
}

type SetupOptions={copiedState?:boolean;at?:string;localAppData?:string;
  /** How many devices get notifications, from the store that the dashboard has open: a new look at it starts slow checks on Windows. */
  devices?:()=>number;
  /** The dashboard snapshot the Rules section reads verdicts and check runs from (#989). */
  view?:Pick<DashboardView,'running'|'needsYou'|'history'>};
type SetupConfiguration=NonNullable<Parameters<typeof inspectSetupBackend>[1]>&Parameters<typeof parseProjectChecks>[0]&
  Parameters<typeof parseProjectOptions>[0]&Pick<Project,'timeouts'>&
  {tracker?:unknown;id?:unknown;repo?:unknown;target?:unknown;checkBudget?:unknown;setup?:{declined?:unknown}};
type SetupRole={role:typeof BACKEND_ROLES[number];backend:BackendBinding['cli'];model:string;effort?:string};

/** What the installation uses for a project. A part that can't be read is left out, never called unused. */
function readInstallation(state:string,project:string,localAppData:string,copiedState:boolean,devices?:()=>number):Partial<Installation>{
  const found:Partial<Installation>={};
  try{Object.assign(found,readSuperagentUse(state,project,{copiedState}));}catch{found.unread=true;}
  // A preview shows another installation's data, whose private credential directory is not here.
  if(copiedState)return {...found,unread:true};
  try{found.phone=dashboardConfig(localAppData).origins.length>0&&(devices?.()??inspectOwnerNotifications(dashboardCredentials(state,localAppData)).devices.length)>0;}catch{found.unread=true;}
  if(process.platform==='win32')try{found.tray=trayInstalled({env:{LOCALAPPDATA:localAppData}},state);}catch{found.unread=true;}
  return found;
}

export async function readProjectSetup(repo:string,file:string|undefined,registered:Project|undefined,
  {localAppData=process.env.LOCALAPPDATA??'.',state,copiedState=false,devices}:{localAppData?:string;state?:string;copiedState?:boolean;devices?:()=>number}={}){
  let config:SetupConfiguration|undefined;
  let text:string|undefined;
  let configurationProblem:string|undefined;
  if(file)try{
    text=readFileSync(file,'utf8');
    const value=parseConfigurationJson(file,text);
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid project configuration');
    config=value;
  }catch(error){configurationProblem=configurationFileProblem(error,file);}
  if(file&&!registered&&typeof config?.repo==='string')repo=resolve(dirname(file),config.repo);

  const remotes=localProjectGit(repo,'remote')?.split(/\r?\n/).filter(Boolean);
  const git=remotes!==undefined;
  const listing=!registered&&!existsSync(repo)?{files:[]}:await projectSetupFiles(repo,undefined,git);
  const repository={path:repo,git,remotes,containsCode:listing.files?hasProjectCode(listing.files):undefined};
  const identity=typeof config?.id==='string'&&config.id.trim()&&typeof config.repo==='string'&&typeof config.target==='string'&&
    (!registered||registered.id===config.id)?{id:config.id,target:config.target}:!config?registered:undefined;

  let configured:Pick<Project,'checks'|'ciChecks'>|undefined;
  let checksProblem:string|undefined;
  try{
    if(config){
      const parsed=parseProjectChecks(config,{allowEmptyChecks:true});
      const timeouts=invocationTimeouts(config);
      for(const check of parsed.checks)checkBudget(check,timeouts.check);
      if(config.checkBudget!==undefined)parseCheckBudget(config.checkBudget);
      configured=parsed;
    }else if(!file)configured=registered;
  }catch(error){checksProblem=configurationFileProblem(error,file??'config.json');}
  const checks=[
    ...(configured?.checks??[]).map(checkDetails),
    ...(configured?.ciChecks??[]).map(check=>({name:check.name,stage:check.export?'CI export':'Hosted CI'})),
  ];
  const candidates:ReturnType<typeof candidateDetails>[]=[];
  if(listing.files)try{
    candidates.push(...inferChecks(repo,listing.files,{portable:true}).checks.map(candidateDetails));
  }catch{/* An uncertain inference needs an explicit command. */}
  // These checks are opt-in: offered until configured (the running-app check also until turned off), never added on their own.
  const configuredChecks=configured?.checks??[];
  const read=(path:string)=>{
    const full=join(repo,path);
    // A link may lead out of the repository.
    try{const found=lstatSync(full);return found.isFile()&&found.size<=262_144?readFileSync(full,'utf8'):undefined;}catch{return;}
  };
  const unused:QualitySuggestion[]=listing.files&&!checksProblem?suggestQualityChecks(repo,listing.files).filter(suggestion=>
    suggestion.kind==='coverage'?!configuredChecks.some(check=>check.coverage):
    suggestion.kind==='property tests'?!configuredChecks.some(check=>check.property):
    suggestion.kind==='app evidence'?config?.appEvidence===undefined&&!configuredChecks.some(check=>check.appEvidence):
      lintMissing({checks:configuredChecks,files:listing.files!,read})):[];
  const suggestions=unused.filter(({kind})=>!declinedFeature(config?.setup?.declined,kind.replace(' ','-')));

  let trackerConfig:Project['tracker'];
  let trackerProblem:string|undefined;
  try{trackerConfig=config?.tracker===undefined?(file?undefined:registered?.tracker):parseTrackerConfig(config.tracker);}
  catch(error){trackerProblem=configurationFileProblem(error,file??'config.json');}
  const tracker=displayTracker(projectTracker({repo,tracker:trackerConfig}));
  const trackerDeclined=trackerConfig?.type==='none';
  const readiness=projectSetupFindings({repo,checks,tracker:trackerConfig},listing,{includeReady:true});
  const backend=inspectSetupBackend(localAppData,config??(!file?{triage:registered?.triage}:undefined),file);
  const roles:SetupRole[]=[],roleProblems:{role:SetupRole['role'];reason:string}[]=[];
  const bindings=new Map<FactoryRole,ReturnType<typeof inspectSetupRole>>();
  if(!configurationProblem&&backend.layers?.value)for(const role of BACKEND_ROLES)try{
    const fallback=role==='triage'?'orchestrator':role==='rulingReview'?'verifier':undefined;
    const resolved=inspectSetupRole(role,backend.layers.value,fallback&&bindings.get(fallback));
    if(role!=='triage'&&role!=='rulingReview')bindings.set(role,resolved);
    if(resolved){
      const {cli,model,reasoning}=resolved.binding;
      roles.push({role,backend:cli,model,effort:reasoning});
    }else if(fallback){
      const inherited=roles.find(choice=>choice.role===fallback);
      if(inherited)roles.push({...inherited,role});
      else roleProblems.push({role,reason:`The ${fallback} settings could not be read.`});
    }else if(role!=='triage'&&role!=='rulingReview'){
      const choice=modelSelection(role,registered?.modelPreferences);
      roles.push({role,backend:'copilot',model:choice.modelId,effort:choice.reasoningEffort});
    }
  }catch(error){roleProblems.push({role,reason:configurationFileProblem(error,file??'config.json')});}
  const availableBudgets=configurationProblem?undefined:backend.budgets?.value;
  const {prices,...budgets}=availableBudgets??{};
  const permissions=configurationProblem?undefined:backend.permissions?.value;
  const modelsProblem=backend.layers?.problem;
  const budgetsProblem=backend.budgets?.problem;
  const permissionsProblem=backend.permissions?.problem;

  let optionsProblem:string|undefined;
  let remoteWriters=!file?registered?.remoteWriters:undefined;
  if(config&&file)try{
    if(!identity)throw Error('Invalid project identity');
    ({remoteWriters}=parseProjectOptions(config));
  }catch(error){optionsProblem=configurationFileProblem(error,file);}
  const emptyChecksProblem=file&&config&&!checksProblem&&!checks.length&&!config.bootstrap?
    configurationFileProblem(new ConfigurationRuleError(missingChecks),file):undefined;
  const settingsProblem=configurationProblem??optionsProblem??backend.problem??backend.triage?.problem??checksProblem??trackerProblem??budgetsProblem??modelsProblem??roleProblems[0]?.reason;
  const configurationProblems=[configurationProblem,optionsProblem??emptyChecksProblem,backend.problem,backend.triage?.problem]
    .filter((problem):problem is string=>problem!==undefined);
  const intakeWorkflow=config?.intake?.workflow??(!file?registered?.intake?.workflow:undefined);
  // A setting that could not be read would look unused, so then there is no list. A project without checks still gets one: that is the first advice.
  const ready=(kind:string)=>readiness.some(finding=>finding.kind===kind&&finding.ready),project=registered?.id??identity?.id;
  const indexed=!!state&&await Promise.resolve().then(()=>smallRepositoryReason(repo,resolveCodebaseMemoryLimits(localAppData).minTrackedFiles)).then(small=>!small,()=>false);
  const personal=state&&project?personalDeclines(state,project):[],shared=config??registered;
  const answered=personal.length&&shared?{...shared,setup:{...config?.setup,declined:[...(Array.isArray(config?.setup?.declined)?config.setup.declined:[]),...personal]}}:shared;
  const recommendations:Recommendations|undefined=settingsProblem||!listing.files||!configured?undefined:
    projectRecommendations({config:answered,checks:configured.checks,ciChecks:configured.ciChecks??[],suggestions:unused,files:listing.files,read,tracker:tracker.type,budgets,
      hostedDevelopers:remoteWriters?.enabled===true,invariants:ready('architecture'),indexed,decisions:ready('decisions'),
      models:Object.fromEntries(roles.map(({role,backend,model})=>[role,{backend,model}])),
      ...(state&&project?{installation:readInstallation(state,project,localAppData,copiedState,devices)}:{})});
  return {readiness,candidates,suggestions,recommendations,repository,identity,config,tracker,trackerDeclined,checks,roles,roleProblems,budgets,prices,permissions,
    configurationProblems,text,triage:backend.triage?.value,checksProblem,trackerProblem,modelsProblem,budgetsProblem,permissionsProblem,
    configurationUnavailable:!!configurationProblem,budgetsAvailable:!!availableBudgets,remoteWriters,
    intakeWorkflow:intakeWorkflow==='auto'||intakeWorkflow==='skip'?intakeWorkflow:'suggest'};
}

function candidateDetails(check:Project['checks'][number]){
  return {...checkDetails(check),args:check.args};
}

function checkDetails(check:Project['checks'][number]){
  if(check.environment){
    // The Runner launches an environment check through its wrapper; show the declared command's program instead.
    let executable:string|undefined;
    try{const spec=JSON.parse(check.args[1]??'') as {command?:{executable?:string};declared?:{executable?:string}};
      executable=(check.appEvidence?spec.declared:spec.command)?.executable;}catch{/* shown without it */}
    return {name:check.name,stage:`environment ${check.environment}`,...(executable?{executable:win32.basename(executable)}:{})};
  }
  return {name:check.name,stage:check.tier??'fast',executable:commandName(check.executable,check.args)};
}

export function registeredProjects(state:string,copiedState=false):Project[]{
  const file=join(state,'factory.sqlite');
  if(!existsSync(file))return [];
  const store=new FactoryStore(file,{readOnly:true,copiedState});
  try{return store.projects();}finally{store.close();}
}

interface DashboardContractCoverage {
  unavailable?:true;
  summary: string;
  goal?: string | null;
  detail?: string;
  invariants?: InvariantCoverage[];
}

function readCoverage(store: FactoryStore, state: string, project: ReturnType<FactoryStore['project']>,
  registered: ReturnType<FactoryStore['project']>): DashboardContractCoverage {
  try {
    const contract=optionalProjectContract(project.repo);
    if (!contract) return {summary:noContract,detail:contractPurpose};
    const matches=project.target===registered.target&&samePath(project.repo,registered.repo);
    const {summary,goal,invariants}=latestContractCoverage(contract,project,state,store,matches?project.id:undefined);
    return {summary,goal,invariants};
  } catch {
    // Cause left out: the command that the page names prints it.
    return {unavailable:true,summary:'Contract coverage is unavailable.',detail:'Run crucible contract check for details.'};
  }
}

export async function readDashboardProject(state:string,id:string,{copiedState=false,at=new Date().toISOString(),localAppData=process.env.LOCALAPPDATA??'.',view,devices}:SetupOptions={}){
  const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true,copiedState});
  try {
    const details=await dashboardProject(store,state,id,at,localAppData,copiedState,devices);
    return view?{...details,rules:projectRules(store.project(id),details.contractCoverage,view,Date.parse(at))}:details;
  } finally {store.close();}
}

/** The project's Invariants section at its registered repository and target; contract coverage supplies tagged-test enforcement. */
function projectRules(project:Project,coverage:DashboardContractCoverage,view:NonNullable<SetupOptions['view']>,now:number){
  try{
    if(coverage.unavailable)return {problem:'Contract configuration is unavailable. Check the project contract.'};
    const contract=coverage.invariants?.map(({id,status,tagEvidence})=>({id,status,...tagEvidence}));
    return readProjectRules({project,view,...(contract?{contract}:{}),now});
  }catch(error){return {problem:commandFailure('The invariants could not be read.',{error:(error as Error).message})};}
}

async function dashboardProject(store:FactoryStore,state:string,id:string,at:string,localAppData:string,copiedState:boolean,devices?:()=>number) {
  const registered=store.project(id);
  const file=projectFile(state,registered);
  const details=await readProjectSetup(registered.repo,file,registered,{localAppData,state,copiedState,devices});
  const {text,configurationProblems:[problem],prices,triage,roles,tracker,checks,budgets,recommendations}=details;
  const readiness=details.readiness.map(({kind,line})=>({kind,line}));
  // The full dashboard setup and spending view requires a runnable project.
  const sectionProblem=details.checksProblem??details.trackerProblem??details.modelsProblem??details.roleProblems[0]?.reason??
    details.budgetsProblem??details.permissionsProblem;
  if(problem||sectionProblem||!triage)return {problem:problem??sectionProblem,readiness,recommendations,
    contractCoverage:readCoverage(store,state,registered,registered)};
  let project:Project;
  try{
    project=file?loadProject(file,text,state):registered;
    if(project.id!==registered.id)throw Error('The project configuration ID does not match the registered project.');
  }catch(error){return {problem:configurationFileProblem(error,file??'config.json'),readiness,
    contractCoverage:readCoverage(store,state,registered,registered)};}
  const setup={repo:project.repo,target:project.target,tracker,roles:roles.filter(({role})=>role!=='triage'&&role!=='rulingReview'),
    checks,budgets,parallelism:project.parallelism??'auto',concurrency:project.concurrency,
    maxRepairRounds:project.maxRepairRounds??DEFAULT_MAX_REPAIR_ROUNDS,triage,caseListRequired:false};
  // Preview data can come from another installation. Its spend ledger is not part of the preview.
  let spend;
  if(!copiedState)try{
    spend=readCostLedger(state,ledger=>ledger.projectSpend(normalizedCostState(state),id,at,{prices,...setup.budgets}));
  }catch{/* Usage is unavailable; the setup stays readable. */}
  return {setup,readiness,recommendations,spend,contractCoverage:readCoverage(store,state,project,registered)};
}
