import {existsSync,lstatSync,readdirSync,readFileSync,rmdirSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {GitDelivery,KeepWorktreeError,UncommittedChangesError} from '../project/git.ts';
import {HerdrAdapter} from '../agents/herdr.ts';
import {sweepEnvironmentMcpDirectories} from '../checks/environment-mcp.ts';
import {insidePath,samePath} from '../platform/path-identity.ts';
import type {Project} from '../project/project.ts';
import type {FactoryStore,Intake} from '../store.ts';
import {goalProject} from './dependent-tickets.ts';
import type {GoalOutcomeReceipt} from './assignment-result.ts';

const day=86_400_000;
export const defaultRetainDays=3;

export interface AssignmentGoal {
 active:boolean;
 cancelled:boolean;
 settledAt?:number;
 delivered?:boolean;
 superseded?:boolean;
 reclaimable?:boolean;
 /** Branches the goal delivers to, first its own (a feature branch or the target it was admitted with). Defaults to the project target. */
 targets?:string[];
}

export interface CleanupResult {
 id:string;
 branch?:string;
 worktree?:string;
 status:'removed'|'kept'|'failed';
 reason:string;
 bytesFreed:number;
}

function directories(path:string){
 return lstatSync(path,{throwIfNoEntry:false})?.isDirectory()
  ?readdirSync(path,{withFileTypes:true}).filter(entry=>entry.isDirectory()).map(entry=>join(path,entry.name)):[];
}

const worktreeId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function removeEmptyWorktreeParent(state:string,parent:string){
 const root=join(state,'worktrees');
 if(!worktreeId.test(basename(parent))||!samePath(dirname(parent),root)||
    !lstatSync(root,{throwIfNoEntry:false})?.isDirectory()||!insidePath(state,root)||
    !lstatSync(parent,{throwIfNoEntry:false})?.isDirectory()||!insidePath(root,parent))return;
 // The filesystem checks emptiness at deletion, including files created by another worker.
 try{rmdirSync(parent);}
 catch(error){if(!['ENOENT','ENOTEMPTY','EEXIST'].includes((error as NodeJS.ErrnoException).code??''))throw error;}
}

/** Index assignment artifacts only. Never walk worktrees or generated outputs. */
function assignmentOwners(state:string) {
 const owners=new Map<string,{intake:string;directory:string;outcomeDirectory:string}>();
 for(const intake of directories(join(state,'native'))){
  const name=intake.slice(dirname(intake).length+1);
  for(const run of directories(join(intake,'artifacts'))){
   const visit=(directory:string,outcomeDirectory:string)=>{
    const id=directory.slice(dirname(directory).length+1);
    owners.set(id,{intake:name,directory,outcomeDirectory});
    for(const member of directories(join(directory,'team')))visit(member,outcomeDirectory);
   };
   for(const directory of directories(run))visit(directory,directory);
  }
 }
 return owners;
}

export async function cleanupFactoryWorktrees(options:{repo:string;target:string;state:string;
 retainDays?:number;now?:()=>number;
 goal:(intake:string,id:string,directory:string,outcomeDirectory:string)=>Promise<AssignmentGoal|undefined>;
 retire?:(worktree:string,remove:()=>Promise<void>)=>Promise<'busy'|void>;
 git?:GitDelivery}):Promise<CleanupResult[]>{
 const {repo,target,state}=options,git=options.git??new GitDelivery();
 const records=(await git.command(repo,'worktree','list','--porcelain','-z')).split('\0\0');
 const worktrees=new Map<string,string>();
 for(const record of records){
  const fields=record.split('\0'),branch=fields.find(field=>field.startsWith('branch refs/heads/factory/'));
  if(branch&&fields[0]?.startsWith('worktree '))worktrees.set(branch.slice('branch refs/heads/'.length),resolve(fields[0].slice(9)));
 }
 const branches=(await git.command(repo,'for-each-ref','--format=%(refname:lstrip=2) %(objectname) %(symref)','refs/heads/factory/')).split(/\r?\n/).filter(Boolean);
 if(!branches.length)return [];
 const owners=assignmentOwners(state),results:CleanupResult[]=[],adapter=new HerdrAdapter();
 for(const entry of branches){
  const [branch,commit,symbolic]=entry.split(' ') as [string,string,string?];
  const id=branch.slice('factory/'.length);
  let worktree=worktrees.get(branch);
  let bytesFreed=0;
  const result=(status:CleanupResult['status'],reason:string)=>results.push({id,branch,worktree,status,reason,bytesFreed});
  try{
   if(branch===target){result('kept','it is the project target');continue;}
   if(symbolic){result('kept','the assignment branch is symbolic');continue;}
   const owner=owners.get(id);
   if(!worktree&&owner){
    // An interrupted removal can leave files after Git's registration is gone.
    worktree=[join(state,'worktrees',id,'work'),join(owner.directory,'work')].find(path=>
     insidePath(state,path+'.cleanup')&&lstatSync(path+'.cleanup',{throwIfNoEntry:false})?.isFile());
   }
   if(worktree&&(!insidePath(state,worktree)||lstatSync(worktree,{throwIfNoEntry:false})?.isSymbolicLink())){
    result('kept','worktree is outside this Crucible state');continue;
   }
   if(!owner){result('kept','no goal in this Crucible state owns it');continue;}
   const goal=await options.goal(owner.intake,id,owner.directory,owner.outcomeDirectory);
   if(!goal){result('kept','goal status unavailable');continue;}
   if(goal.reclaimable===false){result('kept','the goal has no confirmed safe stop');continue;}
   if(goal.active&&!goal.delivered){result('kept','its goal is still active');continue;}
   // A goal from before a target move, or on a feature branch that was merged and deleted, delivered elsewhere.
   let landed:string|undefined;
   if(goal.delivered)for(const branch of goal.targets??[target]){
    const tip=await git.featureHead(repo,branch).catch(()=>undefined);
    if(tip&&await git.hasCommitAncestor(repo,commit,tip)){landed=branch;break;}
   }
   const merged=!!landed,goalTarget=landed??goal.targets?.[0]??target;
   if(goal.delivered&&!merged){result('kept',`delivered commits are no longer on ${goalTarget}`);continue;}
   let reason=`delivered: commits are on ${goalTarget}`;
   if(!merged){
    if(!worktree){result('kept','committed candidate retained on the branch');continue;}
    const outcome=goal.cancelled?'cancelled':'blocked';
    const retainUntil=(goal.settledAt??Infinity)+(options.retainDays??defaultRetainDays)*day;
    const days=Math.ceil((retainUntil-(options.now??Date.now)())/day);
    if(!goal.superseded&&days>0){
     result('kept',Number.isFinite(days)?`${outcome}, ${days} day${days===1?'':'s'} left`:`${outcome}, settlement time unavailable`);
     continue;
    }
    reason=goal.superseded?'a later run delivered the ticket; branch retained':`${outcome} retention elapsed; branch retained`;
   }
   if(worktree){
    const path=worktree;
    const removed=await git.removeWorktree(repo,path,state,branch,commit,options.retire,()=>{
     if(!adapter.workspaceWritersStopped(owner.outcomeDirectory,path))throw new KeepWorktreeError('an invocation can still own the worktree');
    },false,merged);
    if(removed==='busy'){result('kept','its cleanup lock or Codebase Memory graph lease is held');continue;}
    bytesFreed=removed;
    if(basename(path)==='work')removeEmptyWorktreeParent(state,dirname(path));
   }
   if(merged)await git.deleteDeliveredBranch({repo,target:goalTarget},branch,commit);
   result('removed',reason);
  }catch(error){
   if(error instanceof UncommittedChangesError)result('kept','the worktree has uncommitted tracked edits');
   else if(error instanceof KeepWorktreeError){
    bytesFreed=error.bytesFreed;result('kept',error.message);
   }else result('failed',error instanceof Error?error.message:String(error));
  }
 }
 return results;
}

type CleanupProject=Pick<Project,'repo'|'target'|'cleanup'|'codebaseMemory'> & {id?:string};
export interface CleanupGoalObservation {
 active:boolean;
 cancelled:boolean;
 startedAt?:number;
 closedAt?:number;
 reclaimable?:boolean;
 receipts:GoalOutcomeReceipt[];
}

type ObserveGoal=(intake:Intake)=>Promise<CleanupGoalObservation|undefined>;

async function cleanupObserver(store:FactoryStore):Promise<ObserveGoal>{
 const {observeCleanupGoal}=await import('./temporal-assignment-status.ts');
 return async intake=>observeCleanupGoal(store,intake).catch(()=>undefined);
}

function projectIntakes(store:FactoryStore,project:CleanupProject){
 // Every goal of the project in this repository, also those admitted before an in-place target move.
 return store.intakes(project.id).filter(intake=>samePath(goalProject(store,intake).repo,project.repo));
}

async function cleanupRetiredChecks(repo:string,state:string,git:GitDelivery):Promise<CleanupResult[]>{
 const root=join(state,'c'),results:CleanupResult[]=[];
 if(!insidePath(state,root)||!existsSync(root))return results;
 for(const name of readdirSync(root)){
  if(!/^[a-f0-9]{24}-[a-zA-Z0-9]{6}\.retired$/.test(name))continue;
  const id=name.slice(0,-'.retired'.length),worktree=join(root,id),marker=worktree+'.retired';
  try{
   if(!lstatSync(marker,{throwIfNoEntry:false})?.isFile())continue;
   const owner=JSON.parse(readFileSync(marker,'utf8'));
   if(!samePath(owner.repository,repo))continue;
   const bytesFreed=await git.removeDetachedWorktree(repo,worktree,undefined,state);
   if(bytesFreed!==undefined)results.push({id,worktree,bytesFreed,status:'removed',reason:'retired check checkout'});
  }catch(error){
   results.push({id,worktree,bytesFreed:0,status:error instanceof KeepWorktreeError?'kept':'failed',reason:error instanceof Error?error.message:String(error)});
  }
 }
 return results;
}

export async function cleanupProjectWorktrees(store:FactoryStore,state:string,project:CleanupProject,observe?:ObserveGoal):Promise<CleanupResult[]>{
 sweepEnvironmentMcpDirectories();
 const git=new GitDelivery(),results=await cleanupRetiredChecks(project.repo,state,git);
 observe??=await cleanupObserver(store);
 const {installedCodebaseMemory,retireCodebaseMemoryProject}=await import('../memory/codebase-memory.ts');
 const memory=project.codebaseMemory===false?undefined:await installedCodebaseMemory();
 const intakes=projectIntakes(store,project),known=new Map(intakes.map(intake=>[intake.id,intake]));
 const observations=new Map<string,Promise<CleanupGoalObservation|undefined>>();
 const status=(intake:Intake)=>{
  const prior=observations.get(intake.id);
  if(prior!==undefined)return prior;
  const next=observe!(intake);
  observations.set(intake.id,next);
  return next;
 };
 const tickets=new Map(intakes.map(intake=>[intake.id,store.tickets(intake.id)]));
 const ticketKey=(intake:string,key:string)=>tickets.get(intake)?.find(binding=>binding.outcome===key)?.ticket?.url.toLowerCase().replace(/\/$/,'');
 return results.concat(await cleanupFactoryWorktrees({...project,state,git,retainDays:project.cleanup?.retainDays,
  retire:memory?async(worktree,remove)=>{
   if(await retireCodebaseMemoryProject(memory.executable,worktree,process.env,undefined,remove)==='busy')return 'busy';
  }:undefined,
  goal:async(id,_assignment,directory,outcomeDirectory)=>{
   const intake=known.get(id),goal=intake&&await status(intake);
   if(!intake||!goal)return;
   const receipt=goal.receipts.find(item=>item.evidenceDirectory&&
    (insidePath(outcomeDirectory,item.evidenceDirectory)||samePath(outcomeDirectory,item.evidenceDirectory)));
   const keyPath=join(outcomeDirectory,'outcome-key.txt');
   const capturedKey=lstatSync(keyPath,{throwIfNoEntry:false})?.isFile()?readFileSync(keyPath,'utf8'):undefined;
   const outcome=receipt?.key??(!intake.plan?'outcome':intake.plan.find(item=>item.key===capturedKey)?.key);
   const key=outcome&&ticketKey(id,outcome);
   // A cancelled multi-ticket goal may have delivered a ticket before its final receipts were lost.
   const settlement=tickets.get(id)?.find(item=>item.outcome===outcome)?.settlement;
   const delivered=(receipt?.status==='Delivered'||!goal.active&&settlement?.outcome==='Delivered')&&samePath(directory,outcomeDirectory);
   const settledAt=goal.closedAt;
   let superseded=false;
   if(!goal.active&&!delivered&&settledAt!==undefined){
    for(const later of intakes){
     if(later.id===id)continue;
     const recovery=later.automaticRecovery;
     const binding=key?tickets.get(later.id)?.find(item=>ticketKey(later.id,item.outcome)===key):undefined;
     const matchingOutcome=binding?.outcome??(recovery?.intake===id&&recovery.outcome===outcome?'outcome':undefined);
     if(!matchingOutcome)continue;
     const newer=await status(later).catch(()=>undefined);
     if(newer?.receipts.some(item=>item.key===matchingOutcome&&item.status==='Delivered')&&
       (newer.startedAt??0)>(goal.startedAt??settledAt)){superseded=true;break;}
    }
   }
   const captured=goalProject(store,intake);
   const targets=[...new Set([captured.target,captured.delivery?.integration??captured.target])];
   return {active:goal.active,cancelled:goal.cancelled,settledAt,delivered,superseded,targets,
    reclaimable:goal.reclaimable!==false&&!receipt?.unconfirmedVerifierStop&&
     !receipt?.waiting?.resumeCondition.startsWith('Confirm the exact replacement verifier')};
  }}));
}

/** Delete graphs of Factory worktrees that no longer exist, so a failed retirement never leaves them behind. Never throws. */
export async function pruneOrphanCodebaseMemory(state:string,report:(message:string)=>void=message=>console.warn(`Cleanup: ${message}`)):Promise<string[]>{
 try{
  const {installedCodebaseMemory,pruneCodebaseMemoryGraphs}=await import('../memory/codebase-memory.ts');
  const memory=await installedCodebaseMemory();
  if(!memory)return [];
  const result=await pruneCodebaseMemoryGraphs(memory.executable,[state],process.env);
  if(result.failed.length)report(`could not remove ${result.failed.length} orphaned Codebase Memory graph${result.failed.length===1?'':'s'}; the next sweep retries`);
  return result.deleted;
 }catch(error){report(`Codebase Memory graph pruning: ${String(error)}`);return [];}
}

/** Watch exact admitted goal runs. Keep cleanup outside Workflow completion and its retry policy. */
export async function watchWorkerCleanup(store:FactoryStore,state:string,signal:AbortSignal,
 observe?:ObserveGoal,pollMs=3_000):Promise<void>{
 observe??=await cleanupObserver(store);
 const terminal=new Map<string,{goal?:CleanupGoalObservation;retryAt:number}>();
 const delivered=new Map<string,number>();
 let nextSweep=0,sweepNeeded=true;
 const report=(message:string)=>console.warn(`Cleanup: ${message}`);
 while(!signal.aborted){
  try{
   const cycle=new Map<string,Promise<CleanupGoalObservation|undefined>>();
   const status=(intake:Intake)=>{
    const run=intake.temporalAdmission?.runId;
    if(!run)return Promise.resolve(undefined);
    const closed=terminal.get(run);
    if(closed&&Date.now()<closed.retryAt)return Promise.resolve(closed.goal);
    const prior=cycle.get(run);
    if(prior!==undefined)return prior;
    const current=observe!(intake).then(goal=>{
     if(!goal){terminal.set(run,{retryAt:Date.now()+60_000});return;}
     const count=goal.receipts.filter(item=>item.status==='Delivered').length;
     if(count>(delivered.get(run)??0)){delivered.set(run,count);sweepNeeded=true;}
     if(!goal.active){
      terminal.set(run,{goal,retryAt:goal.reclaimable===false?Date.now()+60*60_000:Infinity});
      delivered.delete(run);sweepNeeded=true;
     }else terminal.delete(run);
     return goal;
    });
    cycle.set(run,current);
    return current;
   };
   const intakes=store.intakes().filter(intake=>intake.temporalAdmission?.workflowType==='goalWorkflow');
   for(let start=0;start<intakes.length&&!signal.aborted;start+=4){
    await Promise.allSettled(intakes.slice(start,start+4).map(status));
   }
   if(!signal.aborted&&(sweepNeeded||Date.now()>=nextSweep)){
    sweepNeeded=false;nextSweep=Date.now()+60*60_000;
    const root=join(state,'worktrees');
    if(insidePath(state,root))for(const parent of directories(root)){
     try{removeEmptyWorktreeParent(state,parent);}
     catch(error){report(`${parent}: ${String(error)}`);}
    }
    for(const project of store.projects()){
     if(signal.aborted)break;
     try{
      const results=await cleanupProjectWorktrees(store,state,project,status);
      for(const item of results){
       if(item.status==='failed')report(`${item.worktree??item.branch}: ${item.reason}`);
       if(item.status==='kept'&&item.reason.startsWith('has files that exist nowhere else'))
        report(`${item.worktree??item.branch} kept: ${item.reason}`);
      }
     }catch(error){report(`${project.id}: ${String(error)}`);}
    }
    if(!signal.aborted&&store.projects().some(project=>project.codebaseMemory!==false))await pruneOrphanCodebaseMemory(state,report);
   }
  }catch(error){report(String(error));}
  await delay(pollMs,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error;});
 }
}

export function formatCleanupResults(results:CleanupResult[]):string{
 const lines=results.map(item=>`${item.status} ${[item.branch,item.worktree].filter(Boolean).join(' ')} — ${item.reason}`);
 const sum=results.reduce((bytes,item)=>bytes+item.bytesFreed,0);
 return [...lines,`${sum.toLocaleString('en-US')} bytes freed`].join('\n');
}
