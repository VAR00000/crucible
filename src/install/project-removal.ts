// Removing a project completely (public #69): preview what goes and what stays, then remove it in ordered, repeatable steps.
// The repository folder, its files, other branches, remote, pull requests and tracker items are never touched, and neither is
// anything another project uses, also one registered on the same repository.
import {forgetPersonalChoices} from '../project/personal-choices.ts';
import {existsSync,lstatSync,mkdirSync,readdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {lstat,readdir} from 'node:fs/promises';
import {basename,join,resolve} from 'node:path';
import {backup} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {costLedgerFile,CostLedger} from '../checks/cost-budget.ts';
import {goalProject} from '../work/dependent-tickets.ts';
import {deliveryState} from '../project/delivery-start.ts';
import {fileLocked,projectRemovalLock,withFileLock} from '../platform/file-lock.ts';
import {isLocked} from '../platform/repository-lock.ts';
import {GitDelivery,KeepWorktreeError,UncommittedChangesError} from '../project/git.ts';
import {canonicalPath,insidePath,samePath} from '../platform/path-identity.ts';
import {repositoryFolder,repositoryKey} from '../platform/repository-folder.ts';
import {removeOwnedDirectory} from '../platform/remove-owned-directory.ts';
import {releaseBackupDirectory} from '../platform/release.ts';
import {openReadOnlyDatabase} from '../platform/sqlite-read-only.ts';
import {ProjectWorkAdded,unansweredPlannerChat,type FactoryStore,type Intake,type Job} from '../store.ts';
import {ticketLedgerName} from '../work/ticket-verdict.ts';

const settledPhases=['Delivered','Completed','Contributed','Cancelled'];
const ownerCommand='crucible';

export class RemovalRefused extends Error {}

export type GoalEnd='running'|'starting'|'waiting'|'planning'|'draft'|'finished';
export interface RemovalGoal {id:string;title:string;state:GoalEnd;/** The exact command that ends it, for a goal that blocks removal. */end?:string}
export interface RemovalPath {path:string;bytes:number;kind:string}
export interface UnlandedBranch {branch:string;commit:string;commits:number;kind:'delivered'|'candidate';subjects:string[]}
export interface RemovalPreview {
  project:{id:string;repo:string;target:string;archived:boolean};
  goals:RemovalGoal[];
  /** Goals that are planning, running, waiting or held: removal is refused until each ends. */
  blocking:RemovalGoal[];
  removes:{goals:number;assignments:number;tickets:number;landings:number;events:number;queuedEvents:number;openHolds:number;
    evidence:RemovalPath[];worktrees:RemovalPath[];branches:string[];bytes:number;
    /** Worktrees with uncommitted changes to tracked files: removal is refused unless --discard-unlanded, which discards them. */dirty:{path:string;files:string[]}[];
    /** Worktrees with untracked or ignored files other than the disposable directories: refused unless --discard-unlanded, which deletes them. */leftovers:{path:string;files:string[]}[];
    /** Registered worktrees that are no longer Crucible worktrees (their .git file is gone): never read, and removal is refused whatever the flags. */broken:{path:string;reason:string}[];
    /** Work folders whose repository is gone, cannot be read or does not know them, so nobody can say what they hold: refused unless --discard-unlanded, which deletes them (#1212). */unchecked:{path:string;repo:string}[];
    /** Branches that a rebase, bisect or checkout in a folder that stays still needs, each with the folder: removal is refused until it ends. */inUse:string[];
    watchers:string[];grants:{identity:string;kind:'owner'|'start'}[];reminders:{name:string;note:string}[];scopes:number;answers:number};
  /** Reminders and notes of other scopes that only mention the project by name: kept. */
  mentioned:{name:string;note:string}[];
  /** Superagent identities scoped to this project: the owner chooses whether each is removed. */
  identities:{name:string;note:string}[];
  keeps:{repository:string;text:string;shared:{kind:string;item:string;reason:string}[]};
  /** Delivered or candidate commits that exist only on a branch to be removed. */
  unlanded:UnlandedBranch[];
  backup:string;
}

export interface RemovalOptions {
  removeIdentities?:string[];
  discardUnlanded?:boolean;
  /** The identity that runs the removal with owner authority delegated to it, for the action log. */
  actor?:string;
  /** Whether a goal's delivery workflow has finished; defaults to asking Temporal. */
  finished?:(store:FactoryStore,intake:Intake)=>Promise<boolean>;
}

const day=(text:string)=>text.replace(/\s+/g,' ').trim().slice(0,80);
/** Folders and files one measurement reads at once: a shared limit for the whole walk, however wide or deep the tree is. */
export const treeConcurrency=8;
/**
 * Disk use of a folder, read without blocking the event loop. One bounded pool walks the whole tree (at most `treeConcurrency` entries
 * in flight, each yielding to the event loop first), so a deep tree cannot flood the file system queue or freeze the dashboard.
 * `observe` is told how many entries are being read each time one starts.
 */
export async function treeBytes(path:string,observe?:(inFlight:number)=>void):Promise<number>{
  const queue=[path],idle:(()=>void)[]=[];
  let total=0,active=0;
  const wake=()=>{for(const resume of idle.splice(0))resume();};
  const visit=async(entry:string)=>{
    let found;
    try{found=await lstat(entry);}catch{return;}
    if(found.isSymbolicLink()||!found.isDirectory()){if(found.isFile())total+=found.size;return;}
    await new Promise<void>(resume=>setImmediate(resume));
    try{for(const name of await readdir(entry))queue.push(join(entry,name));}catch{/* Unreadable: counted as far as read. */}
  };
  const worker=async()=>{
    for(;;){
      const next=queue.pop();
      if(next===undefined){
        if(!active)return;
        await new Promise<void>(resume=>idle.push(resume));
        continue;
      }
      active++;observe?.(active);
      try{await visit(next);}finally{active--;wake();}
    }
  };
  await Promise.all(Array.from({length:treeConcurrency},worker));
  return total;
}
/** How many worktrees and folders the survey reads at once. */
export const surveyConcurrency=4;
/** Runs `work` over `items` with at most `limit` in flight; results keep the order of `items`. */
async function mapLimit<T,R>(items:T[],limit:number,work:(item:T)=>Promise<R>):Promise<R[]>{
  const results=new Array<R>(items.length);
  let next=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{
    while(next<items.length){const index=next++;results[index]=await work(items[index]!);}
  }));
  return results;
}
const withinOrSame=(root:string,path:string)=>samePath(root,path)||insidePath(root,path);
const stamp=()=>new Date().toISOString().replaceAll(':','-')+'-'+randomUUID().slice(0,8);
const safeName=(id:string)=>id.replace(/[^A-Za-z0-9_-]/g,'_');

async function defaultFinished(store:FactoryStore,intake:Intake){
  const {temporalIntakeFinished}=await import('../work/temporal-assignment-status.ts');
  return temporalIntakeFinished(store,intake);
}

/** Where each goal stands, and for one that blocks removal the command that ends it. */
export async function removalGoals(store:FactoryStore,intakes:Intake[],finished=defaultFinished):Promise<RemovalGoal[]>{
  const goals:RemovalGoal[]=[];
  for(const intake of intakes){
    const title=day(intake.messages.find(message=>message.role==='user')?.content??intake.id);
    const cancel=`${ownerCommand} cancel --intake ${intake.id}`,discard=`${ownerCommand} discard ${intake.id}`;
    const add=(state:GoalEnd,end?:string)=>goals.push({id:intake.id,title,state,...end?{end}:{}});
    const delivery=deliveryState(intake);
    if(intake.dashboardDismissedAt){add('finished');continue;}
    if(delivery.kind==='ended'){add('finished');continue;}
    if(delivery.kind==='running'){
      let done=false;
      try{done=await finished(store,intake);}
      catch(error){
        throw new RemovalRefused(`Cannot confirm that goal ${intake.id} has ended: ${(error as Error).message} Start the Temporal service (crucible doctor) and try again.`);
      }
      if(done)add('finished');else add('running',cancel);
      continue;
    }
    if(delivery.kind==='waiting'){add('waiting',cancel);continue;}
    if(delivery.kind==='queued'||delivery.kind==='starting'||delivery.kind==='never-started'){add('starting',cancel);continue;}
    // Idle: a conversation or draft, or a goal of the legacy runner.
    const jobs=[...new Set([intake.job,...intake.jobs??[]].filter((id):id is string=>!!id))].flatMap(id=>{try{return [store.get(id)];}catch{return [];}});
    if(jobs.some(job=>!settledPhases.includes(job.phase)||job.invocation||job.control)){add('running',cancel);continue;}
    if(unansweredPlannerChat(intake)){add('draft',discard);continue;}
    if(intake.pending||intake.invocation){add('planning',cancel);continue;}
    if(intake.messages.at(-1)?.role==='assistant'&&!jobs.length||intake.ready||intake.start){add('draft',discard);continue;}
    add('finished');
  }
  return goals;
}

interface Survey {
  project:ReturnType<FactoryStore['project']>;
  intakes:Intake[];jobs:Job[];goals:RemovalGoal[];
  evidence:RemovalPath[];files:string[];ledgers:string[];
  /** Each entry names the repository it was found in: a goal's captured repository can differ from the project's. `dirty` lists tracked files with uncommitted changes. */
  worktrees:(RemovalPath&{branch:string;commit:string;repo:string;dirty:string[];leftovers:string[];broken?:string})[];branches:{branch:string;commit:string;repo:string}[];
  shared:RemovalPreview['keeps']['shared'];unlanded:UnlandedBranch[];unchecked:RemovalPreview['removes']['unchecked'];inUse:string[];
  counts:{assignments:number;tickets:number;landings:number;events:number};
}

/** Directories a job names that live in the Factory state. */
function jobDirectories(state:string,job:Job){
  const found=[job.artifactDirectory,job.verification?.directory,...(job.evidence??[]).map(item=>item.directory),
    ...(job.development??[]).map(item=>item.directory),job.invocation?.spec&&(job.invocation.spec as {directory?:string}).directory];
  return found.filter((path):path is string=>typeof path==='string'&&path.length>0&&insidePath(state,path));
}

function assignmentDirectories(state:string,intake:string){
  const found:string[]=[],root=join(state,'native',intake,'artifacts');
  const dirs=(path:string)=>{try{return readdirSync(path,{withFileTypes:true}).filter(entry=>entry.isDirectory()).map(entry=>join(path,entry.name));}catch{return [];}};
  const visit=(directory:string)=>{found.push(directory);for(const member of dirs(join(directory,'team')))visit(member);};
  for(const run of dirs(root))for(const directory of dirs(run))visit(directory);
  return found;
}
const assignmentIds=(state:string,intake:string)=>assignmentDirectories(state,intake).map(path=>basename(path));

/** The checkouts of a project's assignments, wherever its platform keeps them: below the state's worktrees folder or in the assignment's own evidence. */
function workFolders(state:string,intakes:Intake[],jobs:Job[]){
  const found=[...jobs.flatMap(job=>job.workspace?.path??[]),
    ...intakes.flatMap(intake=>assignmentDirectories(state,intake.id).flatMap(path=>[join(state,'worktrees',basename(path),'work'),join(path,'work')]))];
  // Most folders are gone after delivery, so the cheap look comes first.
  return found.filter(path=>holdsFiles(path)&&insidePath(state,path));
}
function holdsFiles(path:string){
  const entry=lstatSync(path,{throwIfNoEntry:false});
  if(!entry?.isDirectory())return false;
  try{return readdirSync(path).length>0;}catch{return true;}
}

/** The worktrees that the removal deletes itself, so what goes on there keeps no branch. */
const leaving=({worktrees,unchecked}:Pick<Survey,'worktrees'|'unchecked'>)=>[...worktrees,...unchecked].map(item=>item.path);

async function survey(state:string,store:FactoryStore,id:string,options:RemovalOptions,git:GitDelivery):Promise<Survey>{
  const project=store.project(id),intakes=store.intakes(id);
  const jobs=store.list(id),goals=await removalGoals(store,intakes,options.finished);
  const others=store.intakes().filter(intake=>intake.project!==id),otherJobs=store.list().filter(job=>job.project!==id);
  const shared:Survey['shared']=[];
  // What other projects use: their goal directories, assignment directories, ledgers, worktrees and branches.
  const otherPaths=[...others.map(intake=>join(state,'native',intake.id)),...otherJobs.flatMap(job=>jobDirectories(state,job))];
  const otherBranches=new Set([...otherJobs.flatMap(job=>job.workspace?.branch??[]),...others.flatMap(intake=>assignmentIds(state,intake.id).map(item=>'factory/'+item))]);
  const otherWorkspaces=otherJobs.flatMap(job=>job.workspace?.path??[]);
  const usedElsewhere=(path:string)=>otherPaths.some(other=>withinOrSame(path,other)||withinOrSame(other,path));

  const evidence:RemovalPath[]=[],seen:string[]=[];
  const add=(path:string,kind:string)=>{
    if(!existsSync(path)||seen.some(item=>samePath(item,path)))return;
    if(usedElsewhere(path)){shared.push({kind,item:path,reason:'another project uses it'});return;}
    seen.push(path);evidence.push({path,bytes:0,kind});
  };
  for(const intake of intakes)add(join(state,'native',intake.id),'goal evidence');
  for(const job of jobs)for(const path of jobDirectories(state,job))if(!seen.some(item=>withinOrSame(item,path)))add(path,'assignment evidence');
  await mapLimit(evidence,surveyConcurrency,async item=>{item.bytes=await treeBytes(item.path);});
  const files:string[]=[],drafts=join(state,'project-setup-drafts');
  if(existsSync(drafts))for(const name of readdirSync(drafts))
    if(intakes.some(intake=>name.startsWith(intake.id+'-'))){files.push(join(drafts,name));}
  const ledgers:string[]=[];
  const identityOf=(intake:Intake,binding:{outcome:string;ticket?:{url:string}})=>binding.ticket?.url??intake.id+'/'+binding.outcome;
  const otherIdentities=new Set(others.flatMap(intake=>store.tickets(intake.id).map(binding=>identityOf(intake,binding))));
  let tickets=0;
  for(const intake of intakes)for(const binding of store.tickets(intake.id)){
    tickets++;
    const identity=identityOf(intake,binding),path=join(state,'ledgers',ticketLedgerName(identity));
    if(!existsSync(path))continue;
    if(otherIdentities.has(identity)){shared.push({kind:'ticket ledger',item:path,reason:'another project binds the same ticket'});continue;}
    if(!ledgers.includes(path))ledgers.push(path);
  }

  // Branches and worktrees: this project's assignments only, in each repository its goals ran on.
  // A branch is known by its repository and its name together: another repository can hold the same name (#1451).
  // A goal can have run in a linked worktree that is gone by now; the route it was accepted with then tells whether that was this repository.
  const captured=(intake:Intake)=>{try{return goalProject(store,intake,state).repo;}catch{return project.repo;}};
  let recorded:Set<string>|undefined;
  const routesHere=()=>{if(!recorded)try{recorded=store.temporalRoutes(project.repo);}catch{recorded=new Set();}return recorded;};
  const places=new Map(intakes.map(intake=>{
    const repo=captured(intake),readable=repositoryFolder(repo)!==undefined;
    const routes=[intake.repositoryRoute,intake.temporalAdmission?.routeAttempt,intake.temporalTurn?.routeAttempt].filter(route=>route!==undefined);
    const moved=!readable&&existsSync(project.repo)&&routes.some(route=>routesHere().has(route));
    return [intake.id,{repo:moved?project.repo:repo,readable:readable||moved}] as const;
  }));
  const ranIn=(intake:Intake,repo:string)=>repositoryKey(places.get(intake.id)!.repo)===repositoryKey(repo);
  const namesOf=(goals:Intake[])=>goals.flatMap(intake=>assignmentIds(state,intake.id)).map(item=>'factory/'+item);
  const untold=new Set(namesOf(intakes.filter(intake=>!places.get(intake.id)!.readable)));
  const repos:string[]=[];
  for(const repo of [project.repo,...[...places.values()].map(place=>place.repo)])if(!repos.some(item=>repositoryKey(item)===repositoryKey(repo)))repos.push(repo);
  const worktrees:Survey['worktrees']=[],branches:Survey['branches']=[],unlanded:UnlandedBranch[]=[],unchecked:Survey['unchecked']=[];
  for(const repo of repos){
    if(!existsSync(repo))continue;
    let refs:string[]=[],records:string[]=[];
    try{
      refs=(await git.command(repo,'for-each-ref','--format=%(refname:lstrip=2) %(objectname) %(symref)','refs/heads/factory/')).split(/\r?\n/).filter(Boolean);
      records=(await git.command(repo,'worktree','list','--porcelain','-z')).split('\0\0');
    }catch{continue;}
    const byBranch=new Map<string,string>();
    for(const record of records){
      const fields=record.split('\0'),branch=fields.find(field=>field.startsWith('branch refs/heads/factory/'));
      // Git lists worktrees with forward slashes; resolve gives the native form the owner sees and the guarded removal compares.
      if(branch&&fields[0]?.startsWith('worktree '))byBranch.set(branch.slice('branch refs/heads/'.length),resolve(fields[0].slice(9)));
    }
    const owned=new Set(namesOf(intakes.filter(intake=>ranIn(intake,repo))));
    if(repositoryKey(project.repo)===repositoryKey(repo))for(const job of jobs){owned.add('factory/'+job.id);if(job.workspace?.branch)owned.add(job.workspace.branch);}
    const delivering=store.deliveryTargets(repo,id);
    const candidates:{path:string;branch:string;commit:string}[]=[];
    for(const entry of refs){
      const [branch,commit,symbolic]=entry.split(' ') as [string,string,string?];
      if(!owned.has(branch)){
        if(untold.has(branch))shared.push({kind:'branch',item:branch,reason:'the folder where this project used that name is gone, so Crucible cannot tell whether it is the same branch'});
        continue;
      }
      if(symbolic){shared.push({kind:'branch',item:branch,reason:'it is a symbolic ref'});continue;}
      if(otherBranches.has(branch)){shared.push({kind:'branch',item:branch,reason:'another project uses it'});continue;}
      const worktree=byBranch.get(branch);
      if(worktree){
        if(otherWorkspaces.some(path=>samePath(path,worktree))){shared.push({kind:'worktree',item:worktree,reason:'another project uses it'});continue;}
        if(!insidePath(state,worktree)){shared.push({kind:'worktree',item:worktree,reason:'it is outside the Crucible state, so Crucible does not own it'});continue;}
        candidates.push({path:worktree,branch,commit});
      }
      // The worktree is this project's own and goes; the branch stays for the project that delivers to it (#1444).
      const user=delivering.get(branch);
      if(user){
        shared.push({kind:'branch',item:branch,reason:user.unread?`project ${user.project} delivers to a branch of this name, and its folder ${user.unread} cannot be read now`:`project ${user.project} delivers to it`});
        continue;
      }
      branches.push({branch,commit,repo});
    }
    // Read only after Git confirms the folder is this repository's own worktree: a folder that lost its .git file would show an enclosing repository.
    // A bounded number at a time, and the sizes are read asynchronously, so a project with many large worktrees neither takes minutes nor freezes the dashboard.
    worktrees.push(...await mapLimit(candidates,surveyConcurrency,async ({path,branch,commit})=>{
      const {dirty,leftovers,broken}=await git.inspectAssignmentWorktree(repo,path);
      return {path,bytes:await treeBytes(path),kind:'worktree',branch,commit,repo,dirty,leftovers,...broken?{broken}:{}};
    }));
    // Which of the branches hold commits found nowhere else.
    const unlandedHere=await unlandedBranches(git,repo,branches.filter(item=>item.repo===repo&&refs.some(ref=>ref.startsWith(item.branch+' '))),store,intakes);
    unlanded.push(...unlandedHere);
  }
  // Every other work folder: its repository is gone or unreadable, or another clone or an enclosing repository answers at that path and does
  // not know the folder. Nobody can say what it holds, and removal would delete it.
  // Each path is resolved once: comparing every pair took seconds in a project with hundreds of assignments.
  const known=new Set([...worktrees.map(item=>item.path),...otherWorkspaces,...shared.map(item=>item.item)].map(canonicalPath));
  for(const repo of repos)for(const path of workFolders(state,intakes.filter(intake=>ranIn(intake,repo)),repositoryKey(project.repo)===repositoryKey(repo)?jobs:[])){
    const key=canonicalPath(path);
    if(known.has(key)||usedElsewhere(path))continue;
    known.add(key);unchecked.push({path,repo});
  }
  // A branch that a rebase or bisect elsewhere returns to would stop the removal after its worktrees are gone.
  const inUse:string[]=[];
  for(const repo of new Set(branches.map(item=>item.repo)))
    inUse.push(...await git.branchesInUse(repo,branches.filter(item=>item.repo===repo).map(item=>item.branch),leaving({worktrees,unchecked})));
  const events=jobs.reduce((total,job)=>total+store.history(job.id).length,0);
  return {project,intakes,jobs,goals,evidence,files,ledgers,worktrees,branches,inUse,shared,unlanded,unchecked,
    counts:{assignments:jobs.length+intakes.reduce((total,intake)=>total+assignmentIds(state,intake.id).length,0),tickets,
      landings:store.ticketLandings(id).size,events}};
}
async function unlandedBranches(git:GitDelivery,repo:string,branches:{branch:string;commit:string}[],store:FactoryStore,intakes:Intake[]){
  const result:UnlandedBranch[]=[];
  if(!branches.length)return result;
  const delivered=new Set<string>();
  for(const intake of intakes)for(const binding of store.tickets(intake.id)){
    const settlement=binding.settlement;
    for(const commit of [settlement?.commit,settlement?.verifiedCandidate,...settlement?.deliveredCommits??[]])if(commit)delivered.add(commit);
  }
  for(const job of store.list(intakes[0]?.project))if(job.deliveredCommit)delivered.add(job.deliveredCommit);
  const excludes=branches.map(item=>'--exclude='+item.branch);
  for(const {branch,commit} of branches){
    try{
      const count=Number((await git.command(repo,'rev-list','--count',commit,...excludes,'--not','--branches','--remotes','--tags')));
      if(!count)continue;
      const subjects=(await git.command(repo,'log','--format=%h %s','-n','3',commit,...excludes,'--not','--branches','--remotes','--tags')).split(/\r?\n/).filter(Boolean);
      let kind:'delivered'|'candidate'='candidate';
      for(const sha of delivered)if(await git.hasCommitAncestor(repo,sha,commit).catch(()=>false)){kind='delivered';break;}
      result.push({branch,commit,commits:count,kind,subjects});
    }catch{
      // Cannot tell: treat the branch as holding unlanded work.
      result.push({branch,commit,commits:1,kind:'candidate',subjects:[]});
    }
  }
  return result;
}

function backupPaths(state:string,id:string,at:string){
  const directory=releaseBackupDirectory(state),prefix=`project-remove-${safeName(id)}-${at}`;
  return {directory,factory:join(directory,prefix+'-factory.sqlite'),watcher:join(directory,prefix+'-queue.sqlite')};
}

/** Everything removing the project would do and keep. Changes nothing. */
export async function previewProjectRemoval(state:string,store:FactoryStore,id:string,options:RemovalOptions={}):Promise<RemovalPreview>{
  return previewFrom(state,id,await survey(state,store,id,options,new GitDelivery()));
}
async function previewFrom(state:string,id:string,found:Survey):Promise<RemovalPreview>{
  const goals=found.intakes.map(intake=>intake.id);
  let footprint:import('../project/project-removal-queue.ts').WatchFootprint|undefined;
  if(existsSync(join(state,'watcher','queue.sqlite'))){
    const {WatchQueue}=await import('../superagent/watch-queue.ts');
    const queue=new WatchQueue(state,{busyMs:750,autoOwnerWake:false});
    try{footprint=queue.projectFootprint(id,goals);}finally{queue.close();}
  }
  const {archivedProjects}=await import('../project/dashboard-archive.ts');
  const identities=(footprint?.scopedIdentities??[]).map(name=>({name,note:'scoped to this project only'}));
  const worktreeBytes=found.worktrees.reduce((total,item)=>total+item.bytes,0);
  const evidenceBytes=found.evidence.reduce((total,item)=>total+item.bytes,0);
  return {
    project:{id,repo:found.project.repo,target:found.project.target,archived:archivedProjects(state).includes(id)},
    goals:found.goals,
    blocking:found.goals.filter(goal=>goal.end),
    removes:{goals:found.intakes.length,assignments:found.counts.assignments,tickets:found.counts.tickets,landings:found.counts.landings,
      events:found.counts.events,queuedEvents:footprint?.events??0,openHolds:footprint?.openHolds??0,
      evidence:found.evidence,worktrees:found.worktrees.map(({path,bytes,kind})=>({path,bytes,kind})),branches:found.branches.map(item=>item.branch),bytes:evidenceBytes+worktreeBytes,
      dirty:found.worktrees.filter(item=>item.dirty.length).map(item=>({path:item.path,files:item.dirty})),
      leftovers:found.worktrees.filter(item=>item.leftovers.length).map(item=>({path:item.path,files:item.leftovers})),
      broken:found.worktrees.filter(item=>item.broken).map(item=>({path:item.path,reason:item.broken!})),
      unchecked:found.unchecked,inUse:found.inUse,
      watchers:footprint?.watchers??[],grants:footprint?.grants??[],reminders:footprint?.reminders??[],
      scopes:(footprint?.watchers.length??0)+identities.length,answers:footprint?.answers??0},
    mentioned:footprint?.mentioned??[],
    identities,
    keeps:{repository:found.project.repo,
      text:'The repository folder and its files (including crucible.json), its other branches, remote, pull requests and tracker items are never touched.',
      shared:found.shared},
    unlanded:found.unlanded,
    backup:backupPaths(state,id,'<time>').directory,
  };
}

const sizeText=(bytes:number)=>bytes<1024?`${bytes} bytes`:bytes<1024**2?`${(bytes/1024).toFixed(1)} KiB`:bytes<1024**3?`${(bytes/1024**2).toFixed(1)} MiB`:`${(bytes/1024**3).toFixed(2)} GiB`;

const listed=(files:string[])=>`${files.slice(0,5).join(', ')}${files.length>5?` and ${files.length-5} more`:''}`;

/** The preview as the owner reads it, in the CLI and the dashboard. */
export function formatRemovalPreview(preview:RemovalPreview):string{
  const {removes}=preview,lines:string[]=[];
  lines.push(`Remove project ${preview.project.id}${preview.project.archived?' (archived)':''} from ${preview.project.repo} (${preview.project.target}).`);
  lines.push('Removes:');
  lines.push(`  ${removes.goals} goal(s), ${removes.assignments} assignment(s), ${removes.tickets} ticket binding(s), ${removes.events} recorded event(s), ${removes.landings} landing record(s)`);
  lines.push(`  ${removes.queuedEvents} queued watcher event(s) (${removes.openHolds} open hold(s)), ${removes.answers} recorded superagent answer(s)`);
  lines.push(`  ${removes.evidence.length} evidence folder(s), ${removes.worktrees.length} Crucible worktree(s), ${removes.branches.length} local factory/* branch(es): ${sizeText(removes.bytes)} on disk`);
  if(removes.grants.length)lines.push(`  Superagent grants: ${removes.grants.map(grant=>`${grant.identity} (${grant.kind})`).join(', ')}`);
  if(removes.watchers.length)lines.push(`  Watchers scoped to it: ${removes.watchers.join(', ')}`);
  if(removes.reminders.length)lines.push(`  Reminders and notes scoped to it: ${removes.reminders.map(item=>item.name).join(', ')}`);
  for(const identity of preview.identities)
    lines.push(`  Superagent identity ${identity.name} is scoped only to this project. It is kept unless you also pass --remove-identity ${identity.name}; kept, it has no projects until you scope it again.`);
  lines.push('Stays:');
  lines.push(`  ${preview.keeps.text}`);
  for(const item of preview.mentioned)lines.push(`  Kept, it mentions the project but belongs to another scope: ${item.name} (${item.note.slice(0,80)})`);
  for(const item of preview.keeps.shared)lines.push(`  Kept, ${item.reason}: ${item.kind} ${item.item}`);
  if(preview.unlanded.length){
    lines.push('Warning: commits that exist only on a branch to be removed:');
    for(const item of preview.unlanded)
      lines.push(`  ${item.branch} (${item.kind}, ${item.commits} commit(s)): ${item.subjects.join('; ')||item.commit}`);
    lines.push('  Removal needs --discard-unlanded to delete them.');
  }
  if(removes.dirty.length){
    lines.push('Warning: worktrees with uncommitted changes to tracked files:');
    for(const item of removes.dirty)lines.push(`  ${item.path}: ${listed(item.files)}`);
    lines.push('  Commit or copy that work first, or run the removal with --discard-unlanded to discard the changes. Without it removal refuses before anything is removed.');
  }
  if(removes.leftovers.length){
    lines.push('Warning: worktrees with untracked or ignored files (other than node_modules, .venv, caches and similar):');
    for(const item of removes.leftovers)lines.push(`  ${item.path}: ${listed(item.files)}`);
    lines.push('  Copy what you need first, or run the removal with --discard-unlanded to delete those files. Without it removal refuses before anything is removed.');
  }
  if(removes.broken.length){
    lines.push('Refused: worktrees that are not a Crucible worktree any more:');
    for(const item of removes.broken)lines.push(`  ${item.path}: ${item.reason}`);
    lines.push('  Crucible does not read or change them. Check the folder, copy anything you need, delete it yourself and run \'git worktree prune\' in the repository, then run the removal again. --discard-unlanded does not override this.');
  }
  if(removes.unchecked.length){
    lines.push('Warning: work folders that cannot be checked for uncommitted files or unlanded commits, because their repository is gone, cannot be read or does not know them:');
    for(const item of removes.unchecked)lines.push(`  ${item.path} (repository ${item.repo})`);
    lines.push('  Put the original repository back at that path, or check out the factory/ branch of that folder again, or copy what you need first, or run the removal with --discard-unlanded to delete those folders. Without it removal refuses before anything is removed.');
  }
  if(removes.inUse.length){
    lines.push('Refused until these branches are free:');
    for(const reason of removes.inUse)lines.push(`  ${reason}`);
    lines.push('  Finish or abort that work there, or check out another branch, then run the removal again.');
  }
  if(preview.blocking.length){
    lines.push('Refused until these goals end:');
    for(const goal of preview.blocking)lines.push(`  ${goal.id} (${goal.state}): ${goal.end}`);
  }
  lines.push(`A database backup is saved in ${preview.backup} first.`);
  return lines.join('\n');
}

export interface RemovalResult {
  project:string;backups:string[];goals:number;branches:string[];worktrees:string[];directories:string[];identitiesRemoved:string[];
  /** Identities kept that were scoped to this project: they have no projects now. */
  identitiesKept:string[];
  records:{intakes:number;jobs:number;events:number;tickets:number;landings:number};resumed?:true;
}

interface Journal {id:string;startedAt:string;directories:string[];files:string[];runs:string[];goals:string[]}
/** Named by the whole ID: `shop.api` and `shop_api` are two projects. */
const journalFile=(state:string,id:string)=>join(state,'project-removals',`${safeName(id)}-${createHash('sha256').update(id).digest('hex').slice(0,16)}.json`);
/** The unfinished removal of exactly this project. Older versions named the file by the ID's letters only, so the ID inside decides. */
function readJournal(state:string,id:string):{file:string;journal:Journal}|undefined{
  for(const file of [journalFile(state,id),join(state,'project-removals',safeName(id)+'.json')]){
    if(!existsSync(file))continue;
    let journal:Journal;
    try{journal=JSON.parse(readFileSync(file,'utf8')) as Journal;}
    catch(error){
      // Nobody can say whose the older file was, so it stops no removal.
      if(file===journalFile(state,id))throw error;
      continue;
    }
    if(journal.id===id)return {file,journal};
  }
}

function snapshot(source:string,destination:string){
  mkdirSync(join(destination,'..'),{recursive:true});
  const database=openReadOnlyDatabase(source);
  try{writeFileSync(destination,'',{flag:'wx'});return backup(database,destination);}finally{database.close();}
}

function editJson(file:string,change:(value:Record<string,unknown>)=>boolean){
  if(!existsSync(file))return;
  let value:Record<string,unknown>;
  try{value=JSON.parse(readFileSync(file,'utf8'));}catch{return;}
  if(!value||typeof value!=='object'||!change(value))return;
  const temporary=file+'.'+process.pid+'.tmp';
  writeFileSync(temporary,JSON.stringify(value,null,2));
  renameSync(temporary,file);
}

async function removeState(state:string,id:string,journal:Journal,done:{directories:string[]}){
  for(const path of journal.directories){
    if(!insidePath(state,path))continue;
    if(!existsSync(path)&&!lstatSync(path,{throwIfNoEntry:false}))continue;
    await removeOwnedDirectory(state,path);
    done.directories.push(path);
  }
  for(const file of journal.files)if(insidePath(state,file))rmSync(file,{force:true});
  const {setArchived}=await import('../project/dashboard-archive.ts');
  setArchived(state,id,false);
  editJson(join(state,'dashboard','projects.json'),value=>{if(!(id in value))return false;delete value[id];return true;});
  editJson(join(state,'dashboard','retained-reports.json'),value=>{
    let changed=false;
    for(const table of [value,value.reports as Record<string,unknown>|undefined,value.turns as Record<string,unknown>|undefined])
      if(table&&typeof table==='object')for(const run of journal.runs)if(run in table){delete table[run];changed=true;}
    return changed;
  });
}

/** Finishes the on-disk part of a removal that was interrupted after the project's records were deleted. */
async function resumeRemoval(state:string,id:string):Promise<RemovalResult|undefined>{
  const unfinished=readJournal(state,id);
  if(!unfinished)return;
  const {file,journal}=unfinished,done={directories:[] as string[]};
  await removeState(state,id,journal,done);
  rmSync(file,{force:true});
  return {project:id,backups:[],goals:journal.goals.length,branches:[],worktrees:[],directories:done.directories,identitiesRemoved:[],identitiesKept:[],
    records:{intakes:0,jobs:0,events:0,tickets:0,landings:0},resumed:true};
}

/**
 * Removes the project. Ordered and repeatable: backup, then worktrees and branches, evidence folders and state files, the watcher's
 * records, and last the registration and its records, so an interruption leaves a project that removal finishes when run again.
 */
export async function removeProject(state:string,store:FactoryStore,id:string,options:RemovalOptions={}):Promise<RemovalResult>{
  // A second click or command while one removal runs would survey and delete the same folders at once.
  const key=resolve(state)+'\0'+id;
  if(removing.has(key))throw new RemovalRefused(`Removal of project ${id} is already running. Wait for it to finish.`);
  removing.add(key);
  try{
    // Other processes accept no new work for the project from here on, so the survey, the backup and the deletion see the same goals.
    return await withFileLock(projectRemovalLock(state,id),()=>removeRegisteredProject(state,store,id,options),2000);
  }catch(error){
    if(error instanceof ProjectWorkAdded)throw new RemovalRefused(error.message);
    if(isLocked(error)&&fileLocked(projectRemovalLock(state,id)))throw new RemovalRefused(`Removal of project ${id} is already running in another process. Wait for it to finish.`);
    throw error;
  }finally{removing.delete(key);}
}
/** The projects being removed right now in this process, by state folder and ID. */
const removing=new Set<string>();
async function removeRegisteredProject(state:string,store:FactoryStore,id:string,options:RemovalOptions):Promise<RemovalResult>{
  if(!store.projects().some(item=>item.id===id)){
    const resumed=await resumeRemoval(state,id);
    if(resumed)return resumed;
    throw new RemovalRefused(`Project ${id} is not registered.`);
  }
  // One survey serves both the checks and the removal: the folders are measured once.
  const work=store.projectWork(id);
  const git=new GitDelivery(),found=await survey(state,store,id,options,git),preview=await previewFrom(state,id,found);
  if(preview.blocking.length)
    throw new RemovalRefused(`Project ${id} has goals that are not finished, so it is not removed. End them first:\n`+
      preview.blocking.map(goal=>`  ${goal.id} is ${goal.state}: run ${goal.end}`).join('\n'));
  if(preview.unlanded.length&&!options.discardUnlanded)
    throw new RemovalRefused(`Project ${id} has commits that exist only on a branch that removal deletes:\n`+
      preview.unlanded.map(item=>`  ${item.branch} (${item.kind}): ${item.subjects.join('; ')||item.commit}`).join('\n')+
      '\nKeep them by merging or copying the branch first, or run the removal again with --discard-unlanded to delete them.');
  if(preview.removes.broken.length)
    throw new RemovalRefused(`Project ${id} has worktrees that are not a Crucible worktree any more, so removal does not touch them:\n`+
      preview.removes.broken.map(item=>`  ${item.path}: ${item.reason}`).join('\n')+
      '\nNothing was removed. Check the folder, copy anything you need, delete it yourself and run \'git worktree prune\' in the repository, then run the removal again.');
  // A worktree with uncommitted changes would stop the guarded removal part way: refuse before any backup, journal or step.
  if(preview.removes.dirty.length&&!options.discardUnlanded)
    throw new RemovalRefused(`Project ${id} has worktrees with uncommitted changes that removal deletes:\n`+
      preview.removes.dirty.map(item=>`  ${item.path}: ${listed(item.files)}`).join('\n')+
      '\nNothing was removed. Commit or copy that work first, or run the removal again with --discard-unlanded to discard the changes.');
  // Untracked and ignored files also stop the guarded removal.
  if(preview.removes.leftovers.length&&!options.discardUnlanded)
    throw new RemovalRefused(`Project ${id} has worktrees with untracked or ignored files that removal deletes:\n`+
      preview.removes.leftovers.map(item=>`  ${item.path}: ${listed(item.files)}`).join('\n')+
      '\nNothing was removed. Copy those files first, or run the removal again with --discard-unlanded to delete them.');
  if(preview.removes.unchecked.length&&!options.discardUnlanded)
    throw new RemovalRefused(`Project ${id} has work folders that cannot be checked for uncommitted files or unlanded commits, because their repository is gone, cannot be read or does not know them:\n`+
      preview.removes.unchecked.map(item=>`  ${item.path} (repository ${item.repo})`).join('\n')+
      '\nNothing was removed. Put the original repository back at that path, or check out the factory/ branch of that folder again, or copy what you need first, or run the removal again with --discard-unlanded to delete those folders.');
  const named=options.removeIdentities??[];
  for(const name of named)if(!preview.identities.some(item=>item.name===name))
    throw new RemovalRefused(`${name} is not a superagent identity scoped only to project ${id}. Identities that can be removed with it: ${preview.identities.map(item=>item.name).join(', ')||'none'}.`);
  const goals=found.intakes.map(intake=>intake.id);
  if(preview.removes.inUse.length)
    throw new RemovalRefused(`Project ${id} has branches that are still in use, and removal deletes them:\n`+preview.removes.inUse.map(reason=>`  ${reason}`).join('\n')+
      '\nNothing was removed. Finish or abort that work there, or check out another branch, then run the removal again.');

  // 1. Backup.
  const at=stamp(),paths=backupPaths(state,id,at),backups:string[]=[];
  mkdirSync(paths.directory,{recursive:true});
  await snapshot(join(state,'factory.sqlite'),paths.factory);backups.push(paths.factory);
  if(existsSync(join(state,'watcher','queue.sqlite'))){await snapshot(join(state,'watcher','queue.sqlite'),paths.watcher);backups.push(paths.watcher);}

  // An older Crucible process knows nothing of the lock. Refuse before the first deletion when it added work that this survey or backup lacks.
  const added=store.projectWork(id).filter(item=>!work.includes(item));
  if(added.length)throw new ProjectWorkAdded(id,added);

  // 2. The journal names what is left to delete on disk, so a run after an interruption finishes it.
  const runs=found.intakes.flatMap(intake=>[intake.temporalAdmission?.runId,intake.temporalTurn?.runId,
    ...(intake.temporalTurnHistory??[]).map(turn=>turn.runId)].filter((run):run is string=>!!run));
  const journal:Journal={id,startedAt:new Date().toISOString(),directories:[...found.evidence.map(item=>item.path),
      // Git cannot remove these, so they go like the evidence; one inside an evidence folder is already covered.
      ...found.unchecked.map(item=>item.path).filter(path=>!found.evidence.some(item=>withinOrSame(item.path,path)))
        .map(path=>samePath(join(path,'..','..'),join(state,'worktrees'))?join(path,'..'):path)],
    files:[...found.files,...found.ledgers],runs,goals};
  mkdirSync(join(state,'project-removals'),{recursive:true});
  writeFileSync(journalFile(state,id)+'.tmp',JSON.stringify(journal,null,2));
  renameSync(journalFile(state,id)+'.tmp',journalFile(state,id));

  // 3. Worktrees, then branches: the guarded removal, never a raw delete.
  const removedWorktrees:string[]=[],removedBranches:string[]=[];
  for(const worktree of found.worktrees){
    // Also when the folder is gone: an earlier removal can have stopped before Git forgot it, and then Git keeps the branch.
    const repo=worktree.repo;
    try{
      // --discard-unlanded: the guarded removal discards changes and leftover files itself, after its ownership checks and under its lock.
      const result=await git.removeWorktree(repo,worktree.path,state,worktree.branch,worktree.commit,undefined,undefined,options.discardUnlanded===true);
      if(result==='busy')throw new RemovalRefused(`The worktree ${worktree.path} is in use right now. Try again in a moment.`);
      removedWorktrees.push(worktree.path);
      const parent=join(worktree.path,'..');
      if(basename(worktree.path)==='work'&&insidePath(state,parent)&&existsSync(parent)&&!readdirSync(parent).length)await removeOwnedDirectory(state,parent);
    }catch(error){
      if(error instanceof RemovalRefused)throw error;
      if(error instanceof UncommittedChangesError||error instanceof KeepWorktreeError)
        throw new RemovalRefused(`The worktree ${worktree.path} cannot be removed: ${error.message} Nothing else was removed yet except earlier worktrees; run the removal again after fixing it.`);
      throw error;
    }
  }
  for(const {branch,commit,repo} of found.branches){
    // The repository the branch was found in, which a goal's captured repository can make another than the project's.
    try{if(await git.deleteFactoryBranch(repo,branch,commit,leaving(found))==='deleted')removedBranches.push(branch);}
    catch(error){
      if(error instanceof KeepWorktreeError)throw new RemovalRefused(`The branch ${branch} cannot be removed: ${error.message}`);
      if(/not a git repository|ENOENT/i.test(String(error)))continue;
      throw error;
    }
  }

  // 4. Evidence folders and state files.
  const done={directories:[] as string[]};
  await removeState(state,id,journal,done);

  // 5. Cost ledger holds and spend names (the machine-wide ledger keeps the spend itself).
  try{
    const ledger=costLedgerFile(state);
    if(existsSync(ledger)){const costs=new CostLedger(ledger);try{costs.forgetGoals(state,goals);}finally{costs.close();}}
  }catch{/* The ledger is another file with its own owner; a failure there does not stop the removal. */}

  // 6. The watcher: identities the owner chose, then the project's events, grants, scopes and reminders.
  const identitiesRemoved:string[]=[];
  let identitiesKept:string[]=[];
  if(existsSync(join(state,'watcher','queue.sqlite'))){
    const {WatchQueue}=await import('../superagent/watch-queue.ts');
    const queue=new WatchQueue(state,{busyMs:750,autoOwnerWake:false});
    try{
      for(const name of named){
        try{queue.removeSuperagent(name);identitiesRemoved.push(name);}
        catch(error){if(!/No superagent|not installed|Unknown/i.test(String(error)))throw error;}
      }
      const actor=options.actor??'owner';
      identitiesKept=queue.removeProjectData(id,goals,{actor,authority:options.actor?'owner':undefined,reason:`Project ${id}`,
        decision:`Removed ${goals.length} goal(s); backup ${paths.factory}`+(identitiesRemoved.length?`; removed identity ${identitiesRemoved.join(', ')}`:'')}).keptIdentities;
    }finally{queue.close();}
  }

  // 7. The registration and every record of it.
  const records=store.removeProjectRecords(id,goals,work);
  await forgetPersonalChoices(state,id);
  rmSync(journalFile(state,id),{force:true});
  // One that an older version left when it was interrupted.
  const older=readJournal(state,id);
  if(older)rmSync(older.file,{force:true});
  return {project:id,backups,goals:goals.length,branches:removedBranches,worktrees:removedWorktrees,directories:done.directories,identitiesRemoved,identitiesKept,records};
}

/** The sentence that tells the owner which identities were kept without a project. */
export function keptIdentityNotice(project:string,kept:string[]):string{
  return kept.map(name=>`${name} is kept but has no projects now: its project ${project} was removed. Scope it again with crucible superagent scope ${name} --project <id> (or remove it with crucible superagent remove ${name}).`).join('\n');
}
