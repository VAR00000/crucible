import {createHash} from 'node:crypto';
import {join,relative} from 'node:path';
import {captureArchitectureRules,type ArchitectureRuleSnapshot} from './architecture.ts';
import {readProjectAdmission,repositoryProjectFile,triageBindings,type BackendSelection} from './backend-config.ts';
import {inspectBackendModels} from './backend-model-inspection.ts';
import {findCliExecutable} from './cli-runtime.ts';
import {resolveAdmissionBackend} from './backend-startup.ts';
import {containsDashboardOwnerKey} from './dashboard-auth.ts';
import {captureInstructions} from './engineering-skills.ts';
import {canonicalPath,samePath} from './path-identity.ts';
import type {Project} from './project.ts';
import {nativeOwnerTokens} from './report-output.ts';
import {FactoryStore,type Intake} from './store.ts';
import type {SuperagentActor} from './superagent-queue.ts';
import {invocationTimeouts} from './timeouts.ts';
import {projectTracker} from './tracker.ts';
import {containsRegisteredSuperagentToken,WatchQueue} from './watch-queue.ts';

export interface ProjectStartGrant {
  project:string;
  repo:string;
  target:string;
  checksHash:string;
  permissionsHash:string;
}

type ProjectAdmission=ReturnType<typeof readProjectAdmission>;

function contentHash(content:unknown):string {
  const json=JSON.stringify(content,(_key,value:unknown)=>{
    if(!value||typeof value!=='object'||Array.isArray(value))return value;
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,(value as Record<string,unknown>)[key]]));
  });
  return createHash('sha256').update(json).digest('hex');
}

function snapshot({project,permissions}:ProjectAdmission,backend:BackendSelection,rules:ArchitectureRuleSnapshot):ProjectStartGrant {
  const {id,repo,target,configFile,checks,bootstrap,cleanChecks,checkBudget,timeouts,...policy}=project;
  const {check,...roleTimeouts}=invocationTimeouts({timeouts});
  const {yolo,network,approvalWaitMinutes}=permissions;
  const {configuration,commands}=backend;
  const roles=configuration?{...configuration.roles,...triageBindings(configuration)}:undefined;
  return {project:id,repo:canonicalPath(repo),target,
    checksHash:contentHash({checks,bootstrap,cleanChecks:cleanChecks!==false,timeout:check,checkBudget}),
    permissionsHash:contentHash({configFile:canonicalPath(configFile!),policy,roleTimeouts,rules,yolo,network,approvalWaitMinutes,roles,commands})};
}

const registeredFile=(project:Project)=>project.configFile??repositoryProjectFile(project.repo);

/**
 * Without Codex, whose native permission fingerprint needs its catalog, granting only locates each CLI: it runs no
 * inference and needs no sign-in. The grant still binds the located executables; sign-in is checked when work starts.
 */
const grantInspection:typeof inspectBackendModels=async(configuration,...rest)=>{
  const clis=[...new Set(Object.values(configuration.roles).map(binding=>binding.cli))];
  return clis.includes('codex')?inspectBackendModels(configuration,...rest)
    :{catalogs:[],executables:Object.fromEntries(clis.map(cli=>[cli,findCliExecutable(cli)]))};
};

/** Names each identity field of the project file that differs from the registered project, as `field old -> new`. */
function registrationChanges(registered:Project,project:Pick<Project,'id'|'repo'|'target'>):string[]{
  return [
    ...project.id!==registered.id?[`project ${registered.id} -> ${project.id}`]:[],
    ...!samePath(project.repo,registered.repo)?[`repository ${registered.repo} -> ${project.repo}`]:[],
    ...project.target!==registered.target?[`target ${registered.target} -> ${project.target}`]:[],
  ];
}

/**
 * `followTarget` reads the policy at the project file's target when only the target moved: the owner's re-grant
 * confirms the move, and setup status reports what a re-grant would change.
 */
async function captureStartPolicy(store:FactoryStore,state:string,registered:Project,file:string,{granting=false,followTarget=false}={}){
  const admission=readProjectAdmission(process.env.LOCALAPPDATA!,file,state),project=admission.project;
  const moved=registrationChanges(registered,project);
  if(moved.length&&!(followTarget&&moved.every(change=>change.startsWith('target '))))
    throw Error(`The project file must match the registered project ${registered.id}, its repository and target: ${moved.join(', ')}.`);
  const tracker=projectTracker(project);
  if(tracker.type==='github'&&!tracker.repo)throw Error('Set tracker.repo or a GitHub origin to bind the ticket destination.');
  const captured:ProjectAdmission={...admission,project:{...project,repo:registered.repo,tracker,
    triage:{...project.triage,autoApply:admission.triageAutoApply}}};
  const instructions=captureInstructions(state);
  const backend=await resolveAdmissionBackend(store,captured.project,{},file,instructions,undefined,
    {admission:captured,...(granting?{inspect:grantInspection}:{})});
  if(Object.values(backend.configuration?.roles??{}).some(binding=>binding.cli==='codex')){
    const native=backend.commands.codex?.codexPermissions;
    if(!native||!samePath(native.cwd,captured.project.repo)||!/^[a-f0-9]{64}$/.test(native.fingerprint))
      throw Error('Qualify the native Codex worker permissions for this repository before granting or using start.');
  }
  const rules=captureArchitectureRules(captured.project);
  return {project:captured.project,instructions,backend,rules,grant:snapshot(captured,backend,rules)};
}

/** The owner's grant is the confirmation of a moved target: it registers the project file's target and pins it. */
export async function grantProjectStart(state:string,id:string):Promise<ProjectStartGrant> {
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const registered=store.project(id),file=registeredFile(registered);
    if(!file)throw Error(`Project ${id} needs a project file with configured checks before granting start.`);
    const {grant}=await captureStartPolicy(store,state,registered,file,{granting:true,followTarget:true});
    if(grant.target!==registered.target)store.registerProject({...registered,target:grant.target});
    return grant;
  }finally{store.close();}
}

/** Names each pinned field of a start grant that differs from the captured policy, as `target old -> new`, `checks`. */
function grantChanges(grant:ProjectStartGrant,captured:ProjectStartGrant):string[]{
  return [
    ...grant.repo!==captured.repo?[`repository ${grant.repo} -> ${captured.repo}`]:[],
    ...grant.target!==captured.target?[`target ${grant.target} -> ${captured.target}`]:[],
    ...grant.checksHash!==captured.checksHash?['checks']:[],
    ...grant.permissionsHash!==captured.permissionsHash?['worker permissions']:[],
  ];
}

export type StartGrantFreshness={changes:string[];command:string}|{unverified:string}|undefined;

/**
 * Compares a start grant with the project as it is now, the way the next intake will. Returns undefined when the grant
 * still holds, the changed fields with the owner's re-grant command when it is stale, or why it could not be checked.
 */
export async function startGrantFreshness(state:string,name:string,grant:ProjectStartGrant):Promise<StartGrantFreshness>{
  let store:FactoryStore|undefined;
  try{
    store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
    const registered=store.project(grant.project),file=registeredFile(registered);
    if(!file)throw Error(`Project ${grant.project} has no project file.`);
    const captured=(await captureStartPolicy(store,state,registered,file,{granting:true,followTarget:true})).grant;
    const changes=grantChanges(grant,captured);
    // A registration left on the old target refuses intake even after a matching grant.
    if(!changes.length&&captured.target!==registered.target)changes.push(`target ${registered.target} -> ${captured.target}`);
    return changes.length?{changes,command:approvalCommand(state,name,grant.project)}:undefined;
  }catch(error){
    const reason=error instanceof Error?error.message:String(error);
    const moved=/must match the registered project[^:]*: (.*)\.$/.exec(reason);
    return moved?{changes:moved[1]!.split(', '),command:approvalCommand(state,name,grant.project)}:{unverified:reason};
  }finally{store?.close();}
}

export class SuperagentStartRefused extends Error {}

export function assertSuperagentStartText(state:string,token:string,text:string):void{
  if(text.includes(token)||containsRegisteredSuperagentToken(state,text)||
    nativeOwnerTokens(state).some(owner=>text.includes(owner))||containsDashboardOwnerKey(state,text))
    throw new SuperagentStartRefused('Remove the credential from the request or brief before retrying.');
}

const quote=(value:string)=>"'"+value.replaceAll("'","''")+"'";
const approvalCommand=(state:string,name:string,project:string)=>
  `crucible superagent permissions ${name} --grant start --project ${quote(project)} --state ${quote(state)}`;

function requireStartGrant(queue:WatchQueue,state:string,actor:SuperagentActor,project:string){
  queue.superagents.assertActor(actor);
  const scope=queue.list().find(item=>item.name===actor.name)!;
  if(scope.goal||scope.project&&scope.project!==project)
    throw new SuperagentStartRefused(`Project ${project} is outside this superagent’s start scope.`);
  const grant=queue.superagents.get(actor.name).startGrants?.find(item=>item.project===project);
  if(!grant)throw new SuperagentStartRefused(`Missing permission 'start' for project ${project}. The owner can run ${approvalCommand(state,actor.name,project)}`);
  return grant;
}

function assertStartGrant(queue:WatchQueue,state:string,actor:SuperagentActor,captured:ProjectStartGrant){
  const grant=requireStartGrant(queue,state,actor,captured.project);
  const changes=grantChanges(grant,captured);
  if(changes.length)throw new SuperagentStartRefused(
    `${changes.join(' and ')} changed for project ${captured.project}. After reviewing the project configuration, `+
    `the owner can re-approve with ${approvalCommand(state,actor.name,captured.project)}`);
}

export async function captureSuperagentStart(store:FactoryStore,state:string,actor:SuperagentActor,file:string){
  // The operand selects a registered path. All policy reads use the path from the registered project.
  const selected=store.projects().map(project=>({project,filename:registeredFile(project)}))
    .find(({filename})=>filename!==undefined&&relative(file,filename)==='');
  if(!selected?.filename)throw new SuperagentStartRefused('Use the registered project file to start a request.');
  const {project,filename}=selected;
  const queue=new WatchQueue(state,{busyMs:750});
  try{
    requireStartGrant(queue,state,actor,project.id);
    let captured:Awaited<ReturnType<typeof captureStartPolicy>>;
    try{captured=await captureStartPolicy(store,state,project,filename);}
    catch(error){
      throw new SuperagentStartRefused(`Cannot verify the project configuration and worker permissions. ${error instanceof Error?error.message:String(error)} `+
        `The owner can review the configuration and re-approve with ${approvalCommand(state,actor.name,project.id)}`);
    }
    assertStartGrant(queue,state,actor,captured.grant);
    return {...captured,actor};
  }finally{queue.close();}
}

/** A retry runs with the permissions frozen at admission, so it needs the same approved checks and permissions. */
export function retrySuperagentStart(state:string,captured:Awaited<ReturnType<typeof captureSuperagentStart>>,intake:Intake){
  const {actor,grant}=captured,admitted=intake.superagent;
  const queue=new WatchQueue(state,{busyMs:750});
  try{
    if(admitted?.name!==actor.name||admitted.credential!==actor.credential)throw new SuperagentStartRefused('The start grant opens a fresh intake.');
    if(admitted.checksHash!==grant.checksHash||admitted.permissionsHash!==grant.permissionsHash)
      queue.superagents.refuse(actor.name,'intake',`The checks or worker permissions changed since intake ${intake.id} was admitted. `+
        'Start a fresh request with the approved configuration.',intake.id);
    queue.superagents.record({superagent:actor.name,action:'intake',goal:intake.id,reason:`Project ${intake.project}`,
      decision:`Checks ${grant.checksHash}\nWorker permissions ${grant.permissionsHash}`,result:'retried'});
  }finally{queue.close();}
}

export function retainSuperagentStart(store:FactoryStore,state:string,captured:Awaited<ReturnType<typeof captureSuperagentStart>>,
  message:string,brief?:NonNullable<Intake['brief']>):Intake{
  const {actor,project,grant,instructions,backend,rules}=captured;
  const queue=new WatchQueue(state,{busyMs:750});
  try{
    // Repository setup and validation can wait. Recheck the grant and scope before retaining the request.
    assertStartGrant(queue,state,actor,grant);
    if(!store.temporalRouteForRepository(project.repo))throw Error('The Temporal repository route changed during admission');
    const intake=store.createIntake(project.id,message,{project,brief,instructions,backend:{...backend,frozenPermissions:true},
      planningArchitectureRules:rules,...(actor.credential?{superagent:{name:actor.name,credential:actor.credential,
        checksHash:grant.checksHash,permissionsHash:grant.permissionsHash}}:{})});
    queue.superagents.record({superagent:actor.name,action:brief?'submit':'intake',goal:intake.id,reason:`Project ${project.id}`,
      decision:`Checks ${grant.checksHash}\nWorker permissions ${grant.permissionsHash}`,result:'admitted'});
    return intake;
  }finally{queue.close();}
}
