import {existsSync,readFileSync} from 'node:fs';
import {dirname,join,relative} from 'node:path';
import {contentHash,describeCheckChanges,listChecks,type ProjectStartGrant,type StartCheckPolicy} from '../checks/start-check-policy.ts';
import {captureArchitectureRules,type ArchitectureRuleSnapshot} from '../checks/architecture.ts';
import {ownerOnlyAnswer} from '../contracts/owner-question.ts';
import {readProjectAdmission,repositoryProjectFile,triageBindings,type BackendSelection} from '../agents/backend-config.ts';
import {inspectBackendModels} from '../agents/backend-model-inspection.ts';
import {findCliExecutable} from '../platform/cli-runtime.ts';
import {resolveAdmissionBackend} from '../agents/backend-startup.ts';
import {parseConfigurationJson} from '../platform/configuration-file-error.ts';
import {containsDashboardOwnerKey} from '../platform/dashboard-auth.ts';
import {SuperagentDecisionRefused} from '../contracts/superagent-decision.ts';
import {captureInstructions} from '../contracts/engineering-skills.ts';
import {canonicalPath,samePath} from '../platform/path-identity.ts';
import {localProjectGit} from '../project/project-setup-findings.ts';
import {loadProject,type Project} from '../project/project.ts';
import {nativeOwnerTokens} from '../platform/report-output.ts';
import {ProjectFolderMismatch,unknownProject} from '../state/project-identity.ts';
import {FactoryStore,type Intake} from '../store.ts';
import {withoutCaseBlocks} from '../contracts/case-blocks.ts';
import {shortTitle} from '../work/ticket-status.ts';
import {waitsUnstarted} from '../work/intake-workflow.ts';
import {ticketLabel,type TicketHolder} from '../work/tickets.ts';
import {allProjects,containsSuperagentToken,type SuperagentActor,type SuperagentQueue} from './superagent-queue.ts';
import {invocationTimeouts} from '../platform/timeouts.ts';
import {projectTracker} from '../project/tracker.ts';
import {containsRegisteredSuperagentToken,WatchQueue} from './watch-queue.ts';

export {contentHash,describeCheckChanges};
export type {ProjectStartGrant,StartCheckPolicy};

type ProjectAdmission=ReturnType<typeof readProjectAdmission>;

export function startCheckPolicy({checks,bootstrap,cleanChecks,checkBudget,timeouts}:Project):StartCheckPolicy{
  return JSON.parse(JSON.stringify({checks,bootstrap,cleanChecks:cleanChecks!==false,timeout:invocationTimeouts({timeouts}).check,checkBudget}));
}

function snapshot({project,permissions}:ProjectAdmission,backend:BackendSelection,rules:ArchitectureRuleSnapshot):ProjectStartGrant {
  const {id,repo,target,configFile,checks,bootstrap,cleanChecks,checkBudget,timeouts,...policy}=project;
  const {check,...roleTimeouts}=invocationTimeouts({timeouts});
  const {yolo,network,approvalWaitMinutes}=permissions;
  const {configuration,commands}=backend;
  const roles=configuration?{...configuration.roles,...triageBindings(configuration)}:undefined;
  const checkPolicy=startCheckPolicy(project);
  const approved={configFile:canonicalPath(configFile!),policy,roleTimeouts,rules,yolo,network,approvalWaitMinutes,roles,commands};
  const {policy:_,...rest}=approved,parts=Object.entries({...policy,...rest}).filter(([,value])=>value!==undefined);
  return {project:id,repo:canonicalPath(repo),target,
    checksHash:contentHash(checkPolicy),checkPolicy,
    checksSettings:contentHash({cleanChecks:cleanChecks!==false,timeout:check,checkBudget}),...(bootstrap?{bootstrap:true as const}:{}),
    permissionsHash:contentHash(approved),permissionParts:Object.fromEntries(parts.map(([key,value])=>[key,contentHash(value)]))};
}

/**
 * Recovers the check policy an older grant approved from the project file's recent history on the target branch: the version whose
 * checks hash equals the grant's. Bounded to the last 50 commits that touched the file; undefined when none matches.
 */
export function recoverApprovedChecks(registered:Project,file:string,state:string,hash:string):StartCheckPolicy|undefined{
  try{
    const root=localProjectGit(registered.repo,'rev-parse','--show-toplevel');
    if(!root)return;
    const path=relative(root,file).replaceAll('\\','/');
    const commits=localProjectGit(registered.repo,'log','-n','50','--format=%H','refs/heads/'+registered.target,'--',path)?.split(/\r?\n/).filter(Boolean)??[];
    for(const commit of commits){
      try{
        const text=localProjectGit(registered.repo,'show',`${commit}:${path}`);
        if(!text)continue;
        const old=startCheckPolicy(loadProject(file,text,state));
        if(contentHash(old)===hash)return old;
      }catch{/* An older revision may not load; keep looking. */}
    }
  }catch{/* No history supplies no approved version. */}
}

export const registeredFile=(project:Project)=>project.configFile??repositoryProjectFile(project.repo);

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

/** The project file no longer names the registered project's id, repository or target. */
export class ProjectRegistrationMoved extends Error {
  readonly registered:Project;
  readonly changes:string[];
  constructor(registered:Project,changes:string[]){
    super(`The project file must match the registered project ${registered.id}, its repository and target: ${changes.join(', ')}.`);
    this.registered=registered;
    this.changes=changes;
  }
}

/**
 * Says how the owner brings the start grant back after the project file moved. A target move re-registers the same
 * project through the owner's re-grant; an id or repository change means the file now belongs to another project.
 */
function moveGuidance(store:FactoryStore,state:string,name:string,{registered,changes}:ProjectRegistrationMoved,file?:string):string{
  if(changes.every(change=>change.startsWith('target ')))
    return `After reviewing the project configuration, the owner can move project ${registered.id} to the new target and `+
      `re-approve with ${approvalCommand(state,name,registered.id)}`;
  const owner=file&&projectFileId(file);
  if(owner&&owner!==registered.id&&store.projects().some(project=>project.id===owner))
    return `The project file now belongs to project ${owner}. The owner can revoke start for ${registered.id} with `+
      `crucible superagent permissions ${name} --revoke start --project ${quote(registered.id)} --state ${quote(state)}`;
  return `Restore the project's "id" and "repo" in the project file, or register the changed file with crucible init.`;
}

/** A Codex grant inspection launches the CLI, so status reads report it as unverified instead of probing. */
class UnverifiedInspection extends Error {}

async function captureStartPolicy(store:FactoryStore,state:string,registered:Project,file:string,
  {granting=false,followTarget=false,inspect}:{granting?:boolean;followTarget?:boolean;inspect?:typeof inspectBackendModels}={}){
  const admission=readProjectAdmission(process.env.LOCALAPPDATA!,file,state),project=admission.project;
  const moved=registrationChanges(registered,project);
  // The owner's grant may follow a target move; status reads and intake always refuse it.
  if(moved.length&&!(followTarget&&moved.every(change=>change.startsWith('target '))))throw new ProjectRegistrationMoved(registered,moved);
  const tracker=projectTracker(project);
  if(tracker.type==='github'&&!tracker.repo)throw Error('Set tracker.repo or a GitHub origin to bind the ticket destination.');
  // triage.autoApply was removed (#970); start grants made before it hashed autoApply:false, so it stays in the captured policy.
  const captured:ProjectAdmission={...admission,project:{...project,repo:registered.repo,tracker,
    triage:{...project.triage,autoApply:false}}};
  const instructions=captureInstructions(state);
  const selected=inspect??(granting?grantInspection:undefined);
  const backend=await resolveAdmissionBackend(store,captured.project,{},file,instructions,undefined,
    {admission:captured,...(selected?{inspect:selected}:{})});
  if(Object.values(backend.configuration?.roles??{}).some(binding=>binding.cli==='codex')){
    const native=backend.commands.codex?.codexPermissions;
    if(!native||!samePath(native.cwd,captured.project.repo)||!/^[a-f0-9]{64}$/.test(native.fingerprint))
      throw Error('Qualify the native Codex worker permissions for this repository before granting or using start.');
  }
  const rules=captureArchitectureRules(captured.project);
  return {project:captured.project,instructions,backend,rules,grant:snapshot(captured,backend,rules)};
}

/**
 * Captures the policy the owner approves. When only the target moved, the grant follows the project file: `register`
 * moves the same project to the new target and must run once the grant is saved. Admitted goals keep their own target.
 */
export async function grantProjectStart(state:string,id:string,name:string):Promise<{grant:ProjectStartGrant;register?:()=>string}> {
  const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  try{
    const projects=store.projects();
    if(!projects.some(project=>project.id===id))
      throw Error(`Project ${id} is not registered in this Crucible state yet. ${unknownProject(id,projects)} crucible init <repository> registers a new one; `+
        'then grant start.');
    const registered=store.project(id),file=registeredFile(registered);
    if(!file)throw Error(`Project ${id} needs a project file with configured checks before granting start.`);
    let captured;
    try{captured=await captureStartPolicy(store,state,registered,file,{granting:true,followTarget:true});}
    catch(error){
      if(error instanceof ProjectRegistrationMoved)throw Error(`${error.message} ${moveGuidance(store,state,name,error,file)}`);
      throw error;
    }
    const {grant}=captured;
    if(grant.target===registered.target)return {grant};
    if(store.list(id).length)throw Error(`Project ${id} has legacy Runner assignments, so it cannot move from target `+
      `${registered.target} to ${grant.target}. Restore "target": "${registered.target}" in the project file.`);
    return {grant,register:()=>{
      const writable=new FactoryStore(join(state,'factory.sqlite'));
      try{
        // Re-read the record so a concurrent registration is neither lost nor overwritten with the old copy.
        const current=writable.project(id);
        if(!samePath(current.repo,registered.repo)||current.target!==registered.target)
          throw Error(`Project ${id} changed while granting start. The grant was saved for target ${grant.target}; run the grant again.`);
        writable.registerProject({...current,target:grant.target});
        return `Moved project ${id} from target ${registered.target} to ${grant.target}.`;
      }finally{writable.close();}
    }};
  }finally{store.close();}
}

/** Names each pinned field of a start grant that differs from the captured policy, as `target old -> new`, `checks`. */
function grantChanges(grant:ProjectStartGrant,captured:ProjectStartGrant,carried=false):string[]{
  return [
    ...grant.repo!==captured.repo?[`repository ${grant.repo} -> ${captured.repo}`]:[],
    ...grant.target!==captured.target?[`target ${grant.target} -> ${captured.target}`]:[],
    ...grant.checksHash!==captured.checksHash&&!carried?['checks']:[],
    ...grant.permissionsHash!==captured.permissionsHash?['worker permissions']:[],
  ];
}

/**
 * Whether the grant's only checks change is the bootstrap carry-over (#42): the grant was approved while the project was a bootstrap
 * repository, the project no longer is one, the check settings besides the commands, the repository, target and worker permissions
 * are unchanged (a carry-over stores the captured grant whole, so it must never replace any of them), the project's own setup ticket
 * (the Crucible-assigned `gateSetup` ticket of one of its goals) was delivered, so the declared checks passed independent verification, and the project file is exactly the file that
 * delivery committed. Any other change to the checks, such as an edit after the delivery, still makes the grant stale, and so does
 * any later change to the file. The next start capture replaces the stored grant once (`carryStartGrant`).
 */
export function carriesBootstrapChecks(store:FactoryStore,grant:ProjectStartGrant,captured:ProjectStartGrant):boolean{
  if(!grant.bootstrap||captured.bootstrap||grant.checksHash===captured.checksHash)return false;
  if(!grant.checksSettings||grant.checksSettings!==captured.checksSettings)return false;
  // Only the checks carry over: the caller stores the captured grant whole, so every other pinned field must already match.
  if(grant.project!==captured.project||grant.repo!==captured.repo||grant.target!==captured.target||grant.permissionsHash!==captured.permissionsHash)return false;
  try{
    const registered=store.project(grant.project),file=registeredFile(registered);
    if(!file)return false;
    const commits=store.intakes(grant.project).flatMap(intake=>(intake.plan??[]).filter(item=>item.gateSetup).flatMap(item=>
      store.tickets(intake.id).filter(binding=>binding.outcome===item.key&&binding.settlement?.outcome==='Delivered'&&!binding.settlement.pending)
        .map(binding=>binding.settlement!.commit??binding.settlement!.deliveredCommits?.at(-1))));
    const path=relative(registered.repo,file).replaceAll('\\','/'),current=readFileSync(file,'utf8').trim();
    return commits.some(commit=>!!commit&&localProjectGit(registered.repo,'show',`${commit}:${path}`)===current);
  }catch{return false;}
}


/** Which check differs, old against new, for a grant whose checks changed; undefined when the checks still hold. */
function checkChangeLines(state:string,grant:ProjectStartGrant,captured:ProjectStartGrant,registered?:Project,file?:string):string[]|undefined{
  if(grant.checksHash===captured.checksHash||!captured.checkPolicy)return;
  const approved=grant.checkPolicy??(registered&&file?recoverApprovedChecks(registered,file,state,grant.checksHash):undefined);
  if(!approved)return [`The approved check commands were not recorded with this grant. Current checks: ${listChecks(captured.checkPolicy.checks)}.`];
  return describeCheckChanges(approved,captured.checkPolicy);
}

const partNames:Record<string,string>={configFile:'place of the project file',roleTimeouts:'time limits',rules:'architecture rule files',yolo:'yolo',network:'allowed hosts',
  approvalWaitMinutes:'approval wait',roles:'agents and models',commands:'place of the agent programs',costBudgets:'cost budget'};
/** Which approved things "worker permissions" stands for here: any project setting besides the checks is among them. */
function permissionChangeNames(grant:ProjectStartGrant,captured:ProjectStartGrant):string[]{
  const old=grant.permissionParts,now=captured.permissionParts;
  return old&&now?[...new Set([...Object.keys(old),...Object.keys(now)])].filter(key=>old[key]!==now[key]).map(key=>partNames[key]??key):[];
}

/** The stale grant's changes as one sentence part: `checks (lint added (npm run lint); timeout 600 -> 900), worker permissions (cost budget)`. */
export const staleChangeText=(changes:string[],checkChanges?:string[],permissionChanges?:string[])=>
  changes.map(change=>change==='checks'&&checkChanges?.length?`checks (${checkChanges.join('; ')})`
    :change==='worker permissions'&&permissionChanges?.length?`worker permissions (${permissionChanges.join(', ')})`:change).join(', ');

export type StartGrantFreshness={changes:string[];checkChanges?:string[];/** What "worker permissions" stands for, when the grant recorded it. */permissionChanges?:string[];fix:string}|{unverified:string;deferred?:true}|undefined;

/**
 * Compares a start grant with the project as the next intake will see it. Returns undefined when the grant still holds,
 * the changed fields with the owner's fix when it is stale, or why it could not be checked. It never launches Codex.
 */
export async function startGrantFreshness(state:string,name:string,grant:ProjectStartGrant):Promise<StartGrantFreshness>{
  let store:FactoryStore|undefined;
  try{
    store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
    const registered=store.project(grant.project),file=registeredFile(registered);
    if(!file)return {unverified:`Project ${grant.project} has no project file.`};
    const inspect:typeof inspectBackendModels=async(configuration,...rest)=>{
      if(Object.values(configuration.roles).some(binding=>binding.cli==='codex'))
        throw new UnverifiedInspection('Codex worker permissions are checked when work starts.');
      return grantInspection(configuration,...rest);
    };
    try{
      const captured=(await captureStartPolicy(store,state,registered,file,{inspect})).grant;
      const changes=grantChanges(grant,captured,carriesBootstrapChecks(store,grant,captured));
      const checkChanges=changes.includes('checks')?checkChangeLines(state,grant,captured,registered,file):undefined;
      const permissionChanges=changes.includes('worker permissions')?permissionChangeNames(grant,captured):[];
      return changes.length?{changes,...(checkChanges?.length?{checkChanges}:{}),...(permissionChanges.length?{permissionChanges}:{}),fix:`After reviewing the project configuration, the owner can re-approve with ${approvalCommand(state,name,grant.project)}`+selfApprovalHint(state,name,grant.project)}:undefined;
    }catch(error){
      if(error instanceof ProjectRegistrationMoved)return {changes:error.changes,fix:moveGuidance(store,state,name,error,file)};
      throw error;
    }
  }catch(error){
    // Only the deferred Codex check can still pass at intake; any other failure refuses the next request too.
    return {unverified:error instanceof Error?error.message:String(error),...(error instanceof UnverifiedInspection?{deferred:true as const}:{})};
  }finally{store?.close();}
}

/** Names the self-approval route (public #67) when the identity holds owner authority for the project, or says the owner can grant it. */
function selfApprovalHint(state:string,name:string,project:string):string{
  try{
    const queue=new WatchQueue(state,{busyMs:750});
    try{
      const identity=queue.superagents.get(name);
      if(identity.ownerProjects?.includes(project)||identity.ownerProjects?.includes(allProjects))
        return `. ${name} holds owner authority for ${project}, so it can also approve it itself from its connected chat: crucible superagent permissions ${name} --grant start `+
          `--project ${quote(project)} --reason "<why>" --as ${name} --state ${quote(state)}`;
      return `. Or the owner can grant ${name} owner authority for ${project} (crucible superagent permissions ${name} --grant owner --project ${quote(project)}), so ${name} approves check changes itself`;
    }finally{queue.close();}
  }catch{/* The hint is optional. */}
  return '';
}

export class SuperagentStartRefused extends Error {}

/** Whether text holds a superagent token or an owner credential, which must never reach a superagent's request or chat. */
function containsStartCredential(state:string,text:string):boolean{
  return containsSuperagentToken(text)||containsRegisteredSuperagentToken(state,text)||
    nativeOwnerTokens(state).some(owner=>text.includes(owner))||containsDashboardOwnerKey(state,text);
}

export function assertSuperagentStartText(state:string,token:string,text:string):void{
  if(text.includes(token)||containsStartCredential(state,text))
    throw new SuperagentStartRefused('Remove the credential from the request or brief before retrying.');
}

const quote=(value:string)=>"'"+value.replaceAll("'","''")+"'";
export const approvalCommand=(state:string,name:string,project:string)=>
  `crucible superagent permissions ${name} --grant start --project ${quote(project)} --state ${quote(state)}`;

function requireStartGrant(queue:WatchQueue,state:string,actor:SuperagentActor,project:string){
  queue.superagents.assertActor(actor);
  const scope=queue.list().find(item=>item.name===actor.name)!;
  if(scope.goal||scope.project&&scope.project!==project)
    throw new SuperagentStartRefused(`Project ${project} is outside this superagent’s start scope.`);
  const grant=queue.superagents.get(actor.name).startGrants?.find(item=>item.project===project);
  if(!grant)throw new SuperagentStartRefused(`Missing permission 'start' for project ${project}. The owner can grant it with ${approvalCommand(state,actor.name,project)}`+
    (ownsProject(queue.superagents,actor.name,project)?`. ${actor.name} holds owner authority for ${project}, so it grants it itself: crucible superagent permissions ${actor.name} --grant start --project ${quote(project)} --as ${actor.name}`:''));
  return grant;
}

function assertStartGrant(queue:WatchQueue,state:string,actor:SuperagentActor,captured:ProjectStartGrant){
  const grant=requireStartGrant(queue,state,actor,captured.project);
  const changes=grantChanges(grant,captured);
  const named=[...changes.includes('checks')&&grant.checkPolicy&&captured.checkPolicy?describeCheckChanges(grant.checkPolicy,captured.checkPolicy):[],
    ...changes.includes('worker permissions')?permissionChangeNames(grant,captured):[]];
  if(changes.length)throw new SuperagentStartRefused(
    `${changes.join(' and ')} changed${named.length?` (${named.join('; ')})`:''} for project ${captured.project}. After reviewing the project configuration, `+
    `the owner can re-approve with ${approvalCommand(state,actor.name,captured.project)}`);
}

function projectFileId(file:string):string|undefined{
  try{
    const value=parseConfigurationJson(file,readFileSync(file,'utf8'));
    return value&&typeof value==='object'&&!Array.isArray(value)&&typeof value.id==='string'?value.id:undefined;
  }catch{return undefined;}
}

/** The registered project a project file names, or undefined when no single registered project claims it. */
export function registeredProjectFor(store:FactoryStore,file:string,strict=false){
  const claims=store.projects().map(project=>({project,filename:registeredFile(project)}))
    .filter(({filename})=>filename!==undefined&&relative(file,filename)==='');
  if(!claims.length)return;
  const id=projectFileId(claims[0]!.filename!);
  return (claims.find(({project})=>project.id===id)??(claims.length===1&&!strict?claims[0]:undefined))?.project.id;
}

export async function captureSuperagentStart(store:FactoryStore,state:string,actor:SuperagentActor,file:string){
  // The operand selects a registered path. All policy reads use the path from the registered project. Several records
  // can share one file after the owner registers a new target as a new project, so the file's own id picks among them.
  const claims=store.projects().map(project=>({project,filename:registeredFile(project)}))
    .filter(({filename})=>filename!==undefined&&relative(file,filename)==='');
  if(!claims.length){
    const named=projectFileId(file),taken=store.projects().find(project=>project.id===named);
    throw new SuperagentStartRefused('Use the registered project file to start a request.'+
      (taken?' '+new ProjectFolderMismatch(taken,{id:taken.id,repo:dirname(file)}).message:''));
  }
  const id=projectFileId(claims[0]!.filename!);
  const selected=claims.find(({project})=>project.id===id)??(claims.length===1?claims[0]:undefined);
  if(!selected)throw new SuperagentStartRefused(`Projects ${claims.map(({project})=>project.id).join(', ')} are registered for this `+
    `project file, and none has its id ${id??'(unreadable)'}. Register the file's project with crucible init, or restore its id.`);
  const {project,filename}=selected as {project:Project;filename:string};
  const queue=new WatchQueue(state,{busyMs:750});
  try{
    requireStartGrant(queue,state,actor,project.id);
    let captured:Awaited<ReturnType<typeof captureStartPolicy>>;
    try{captured=await captureStartPolicy(store,state,project,filename);}
    catch(error){
      if(error instanceof ProjectRegistrationMoved)
        throw new SuperagentStartRefused(`${error.message} ${moveGuidance(store,state,actor.name,error,filename)}`);
      throw new SuperagentStartRefused(`Cannot verify the project configuration and worker permissions. ${error instanceof Error?error.message:String(error)} `+
        `The owner can review the configuration and re-approve with ${approvalCommand(state,actor.name,project.id)}`);
    }
    // Checks that the project's own delivered setup ticket declared carry the grant over once (#42); anything else stays stale.
    const stored=queue.superagents.get(actor.name).startGrants?.find(item=>item.project===project.id);
    if(stored&&carriesBootstrapChecks(store,stored,captured.grant))queue.superagents.carryStartGrant(actor.name,stored,captured.grant);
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

/** The request's title as the dashboard shows it, without a first line that only names the project. */
export const requestTitle=({brief,messages,retryFrom}:Pick<Intake,'brief'|'messages'|'retryFrom'>)=>
  shortTitle(withoutProjectLine(withoutCaseBlocks(brief?.outcome??retryFrom?.title??messages.find(message=>message.role==='user')?.content??'')),Infinity);
const withoutProjectLine=(text:string)=>text.trim().replace(/^project:[^\n]*\n\s*/i,'');
const sameWords=(text:string)=>text.replace(/`/g,'').replace(/\s+/g,' ').trim().replace(/[.!?]+$/,'').toLowerCase();

const quotedTitle=(intake:Intake)=>{const title=requestTitle(intake);return `"${title.length>120?title.slice(0,119)+'…':title}"`;};
const standing=(intake:Intake)=>intake.temporalAdmission?'runs':intake.pending?'is being planned':'waits';

/** The exact command that answers what an open request asks, or the one that shows its status when it only runs. Without `name` it is the owner's. */
export function goOnWith(state:string,intake:Intake,name?:string):string{
  const as=name?` --as ${name}`:'',queue=existsSync(join(state,'watcher','queue.sqlite'))||name?new WatchQueue(state,{busyMs:750}):undefined;
  try{
    const hold=queue?.superagents.answerableHold(name,intake.id);
    if(hold)return `If the owner's words answer it, run crucible superagent ${name?`claim ${hold.id}${as}, read crucible superagent `:''}brief ${hold.id}${as}, then crucible superagent answer ${hold.id} <decision.json>${as}.`;
    return `Look at it with crucible status --intake ${intake.id}${as}`+(name?`; when it asks something, crucible superagent resume${as} names the event to answer (it only lists).`:'.');
  }finally{queue?.close();}
}

/** Why a new request may not take a ticket that another open request works on: its title, and the command that goes on with it (portal fault 142). */
export function ticketHeldRefusal(state:string,{goal,ticket}:TicketHolder,name?:string):string{
  const as=name?` --as ${name}`:'';
  return `Nothing was opened: ${ticketLabel(ticket)} already belongs to the request ${quotedTitle(goal)} (goal ${goal.id}), which ${standing(goal)}. Two requests never work on one ticket. ${goOnWith(state,goal,name)} `+
    `To replace that request, first end it with crucible cancel --intake ${goal.id}${as}, then send this one again. If this is other work, such as a repair that ${ticketLabel(ticket)} waits for, begin with that work, name ${ticketLabel(ticket)} only after it and leave out --issue.`;
}

/**
 * Refuses a superagent's new request when one with the same text or title already waits or runs in its project: the owner's words were
 * an answer to it, or a repeat of it. `running` asks the workflow of a started goal, and `sees` says which goals the identity may read. A request whose approved checks or permissions changed
 * since cannot go on, so the fresh one that Crucible asks for then passes. A text that only names another open request passes too: it can be
 * the repair which that one waits for (portal fault 320). Whether it takes that request's ticket is known once it is planned (planTicketHolder).
 * Returns the check for the moment the request is stored: another submission can have stored the same one in between (#1359).
 */
export async function assertRequestIsNew(store:FactoryStore,state:string,actor:SuperagentActor,project:string,text:string,
  {running,sees,grant}:{running:(intake:string)=>Promise<boolean>;sees:(intake:Intake)=>boolean;grant?:ProjectStartGrant}):Promise<()=>void>{
  const title=sameWords(requestTitle({messages:[{role:'user',content:text}]})),words=sameWords(text);
  const same=(intake:Intake)=>sees(intake)&&(words===sameWords(intake.messages.find(message=>message.role==='user')?.content??'')||title===sameWords(requestTitle(intake)));
  const refused=(intake:Intake)=>new SuperagentStartRefused(`Nothing was opened: the request ${quotedTitle(intake)} is already there as goal ${intake.id} and ${standing(intake)}. ${goOnWith(state,intake,actor.name)} `+
    `If the owner wants other work, say in the first sentence of the request what is different.`);
  const known=new Set<string>();
  for(const intake of store.intakes(project).toReversed()){
    known.add(intake.id);
    if(!same(intake))continue;
    const admitted=intake.superagent;
    if(intake.temporalAdmission){
      if(intake.temporalAdmission.cancelStartRequested||!await running(intake.id))continue;
    }else if(!waitsUnstarted(intake)||grant&&admitted&&
      (admitted.checksHash!==grant.checksHash||admitted.permissionsHash!==grant.permissionsHash))continue;
    throw refused(intake);
  }
  return ()=>{for(const intake of store.intakes(project))if(!known.has(intake.id)&&same(intake))throw refused(intake);};
}

export function retainSuperagentStart(store:FactoryStore,state:string,captured:Awaited<ReturnType<typeof captureSuperagentStart>>,
  message:string,brief?:NonNullable<Intake['brief']>,requestedIssue?:Intake['requestedIssue'],stillNew?:()=>void):Intake{
  const {actor,project,grant,instructions,backend,rules}=captured;
  const queue=new WatchQueue(state,{busyMs:750});
  try{
    // Repository setup and validation can wait. Recheck the grant and scope before retaining the request.
    assertStartGrant(queue,state,actor,grant);
    if(!store.temporalRouteForRepository(project.repo))throw Error('The Temporal repository route changed during admission');
    const intake=store.atomically(()=>{stillNew?.();return store.createIntake(project.id,message,{project,brief,instructions,backend:{...backend,frozenPermissions:true},
      planningArchitectureRules:rules,...(requestedIssue?{requestedIssue}:{}),...(actor.credential?{superagent:{name:actor.name,credential:actor.credential,
        checksHash:grant.checksHash,permissionsHash:grant.permissionsHash}}:{})});});
    queue.superagents.record({superagent:actor.name,action:brief?'submit':'intake',goal:intake.id,reason:`Project ${project.id}`,
      decision:`Checks ${grant.checksHash}\nWorker permissions ${grant.permissionsHash}`,result:'admitted'});
    return intake;
  }finally{queue.close();}
}

/**
 * Whether this identity's start grant admitted the request behind a planning conversation and still holds with the checks and
 * worker permissions frozen at admission. Its replies there may then start the work, as the owner's would.
 */
export function holdsAdmittingStartGrant(store:FactoryStore,grants:ProjectStartGrant[]|undefined,actor:SuperagentActor|undefined,
  intake:Intake,scope?:{project?:string;goal?:string}){
  if(!actor?.credential||scope?.goal||scope?.project&&scope.project!==intake.project)return false;
  const root=firstRequest(store,intake),admitted=root.superagent,grant=grants?.find(item=>item.project===intake.project);
  return root.project===intake.project&&admitted?.name===actor.name&&admitted.credential===actor.credential&&
    (grant?.checksHash===admitted.checksHash||!!grant?.carried?.includes(admitted.checksHash))&&grant?.permissionsHash===admitted.permissionsHash;
}

/**
 * Whether a start that came with the planner's own reply still has what a "proceed" of this identity would need now: owner authority,
 * or the start grant that admitted the request. The grant can end while the plan is made.
 */
export function mayStartItself(store:FactoryStore,state:string,actor:SuperagentActor,intake:Intake,scope?:{project?:string;goal?:string}):boolean{
  const queue=new WatchQueue(state,{busyMs:750});
  try{
    return ownsProject(queue.superagents,actor.name,intake.project)||
      holdsAdmittingStartGrant(store,queue.superagents.get(actor.name).startGrants,actor,intake,scope);
  }finally{queue.close();}
}

function firstRequest(store:FactoryStore,intake:Intake){
  let root=intake;
  for(const seen=new Set([root.id]);root.continuationOf&&!seen.has(root.continuationOf);seen.add(root.id))root=store.intake(root.continuationOf);
  return root;
}

/**
 * What to do with a plan that was asked for without its execution, instead of starting it by a judgement of one's own, or undefined (#1125). The
 * identity that sent the request held it back itself and may start it; for every other one the owner kept the start. `asOwner`
 * says that owner authority covers the project, so the identity starts it itself on the owner's word.
 */
export function planOnlyRefusal(store:FactoryStore,actor:SuperagentActor|undefined,intake:Intake,asOwner=false):string|undefined{
  if(!actor||!intake.planOnly||firstRequest(store,intake).superagent?.name===actor.name)return;
  const start=`crucible delegate ${intake.id} ${intake.revision} --as ${actor.name}`;
  return 'The owner asked for this plan only and kept its start. '+(asOwner
    ?`Your owner authority covers it: when the owner has said to start it, in any words, answer its hold now with {"decision":"start","reason":"The owner said: <their words>"}, or run ${start}, and do not ask them again. `+
      `When they want to keep it for later ("Not now"), answer with {"answer":"not-now","reason":"The owner said: <their words>"}: the plan then waits under Drafts for a week, or until the day they name with crucible superagent defer --until. Until they say either, leave the hold for them.`
    :`An answer does not start it. Leave the hold for the owner. Once they tell you to start it, ${start} needs owner authority for the project; without it, the owner runs it.`);
}

/** Why a superagent may not choose this offered answer, or undefined. */
export function ownerOnlyAnswerRefusal(superagents:SuperagentQueue,actor:SuperagentActor|undefined,project:string|null|undefined,
  answer:Parameters<typeof ownerOnlyAnswer>[0],cause?:Parameters<typeof ownerOnlyAnswer>[1]){
  const owners=ownerOnlyAnswer(answer,cause);
  if(!actor||!owners||project&&ownsProject(superagents,actor.name,project))return;
  return `${owners} is the owner's answer. Escalate it with crucible notify escalate${answer.acceptFinalReview?', or Re-check':''}; the owner can delegate owner authority with crucible superagent permissions <name> --grant owner [--project <id>].`;
}

/** Whether this identity may pass on that neither passage of a contradiction has to change: the owner's decision, like a ruling on a ticket. */
export const passesOwnerDecision=(superagents:SuperagentQueue,name:string,project:string|null|undefined)=>
  superagents.get(name).permissions.includes('amend')||!!project&&ownsProject(superagents,name,project);

/** The check before a Re-check lets a ticket that contradicts itself go on, and its entry in the action log as the owner's decision. */
export function neitherPassageChanges(superagents:SuperagentQueue,actor:SuperagentActor,at:{project?:string|null;goal?:string;outcome?:string;event?:string}){
  return ()=>{
    const {project,...about}=at;
    if(!passesOwnerDecision(superagents,actor.name,project))
      throw new SuperagentDecisionRefused(`This ticket contradicts itself. That neither passage has to change is the owner's decision, so permission 'recheck' is not enough. Ask the owner, or escalate it with crucible notify escalate. The owner can run: crucible superagent permissions ${actor.name} --grant amend, or --grant owner --project ${project??'<id>'}.`);
    superagents.record({superagent:actor.name,...about,action:'recheck',decision:'Neither passage of the ticket has to change.',
      ...(project?{reason:`Project ${project}`}:{}),result:'requested',authority:'owner'});
  };
}

/** Whether owner authority the owner delegated to this identity covers a project (#826). */
export function ownsProject(superagents:SuperagentQueue,name:string,project:string){
  const projects=superagents.get(name).ownerProjects??[];
  return projects.includes(allProjects)||projects.includes(project);
}
