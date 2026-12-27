import {spawn} from 'node:child_process';
import {appendFileSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import type {CodebaseMemoryExpectation} from './codebase-memory.ts';
import {resolveCodebaseMemoryLimits,type CodebaseMemoryLimits} from './codebase-memory-limits.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {stopOwnedProcess,workerJobMembership} from '../platform/windows-job.ts';
import {indexInvocationCodebaseMemory,previouslyIndexedHead,readHead} from './codebase-memory-hooks.ts';

/**
 * The graph refresh after a Developer's commit. The startup index (codebase-memory-index.json) keeps recording what startup indexed; this file records the
 * latest refresh separately: `running` while the background runner works, then `refreshed` (graph is at `commit`), `failed` (graph stays at `graphCommit`,
 * `error` says why) or `skipped` (another process held the graph lease). A `running` state whose runner is gone reads as `failed`.
 */
export type RefreshStatus='running'|'refreshed'|'failed'|'skipped';
export interface RefreshState {
 status:RefreshStatus;
 /** The commit this refresh was started for. */
 head:string;
 /** The commit the graph is at now: the refreshed commit, or the previous one while running or after a failure. */
 graphCommit?:string;
 startedAt:number;
 finishedAt?:number;
 pid?:number;
 /** The runner's process creation identity, recorded with the pid: a reused pid is another process and is never trusted or stopped. */
 identity?:string;
 error?:string;
}
export const REFRESH_STATE_FILE='codebase-memory-refresh.json';
const shortCommit=(commit:string|undefined)=>commit?commit.slice(0,10):'unknown';

export function readRefreshState(directory:string):RefreshState|undefined{
 try{
  const value=JSON.parse(readFileSync(join(directory,REFRESH_STATE_FILE),'utf8')) as RefreshState;
  return value&&typeof value==='object'&&['running','refreshed','failed','skipped'].includes(value.status)?value:undefined;
 }catch{return;}
}

/** Write a named receipt atomically; the same shape the hook and worker use for their other graph records. */
export function writeInvocationRecord(directory:string,name:string,value:unknown,mode?:number):void{
 const temporary=join(directory,name+'-'+randomUUID()+'.tmp');
 writeFileSync(temporary,JSON.stringify(value),{flag:'wx',...mode===undefined?{}:{mode}});
 // Windows refuses to replace a file another process is reading at that moment (the worker polls the refresh state): retry for up to 2 s.
 for(let attempt=0;;attempt++){
  try{renameSync(temporary,join(directory,name+'.json'));return;}
  catch(error){
   if(attempt>=40||!['EPERM','EBUSY','EACCES'].includes((error as NodeJS.ErrnoException).code??'')){try{unlinkSync(temporary);}catch{}throw error;}
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);
  }
 }
}

/** One line per refresh step in the invocation's refresh log, so a refresh that ended early says how. Never throws. */
export function logRefresh(directory:string,line:string):void{
 try{appendFileSync(join(directory,'codebase-memory-refresh.log'),new Date().toISOString()+' pid '+process.pid+' '+line+'\n');}catch{}
}
const writeState=(directory:string,state:RefreshState)=>writeInvocationRecord(directory,REFRESH_STATE_FILE.replace(/\.json$/,''),state);

/** The creation identity of a process, or undefined when it is absent or cannot be read. Never throws. */
export function runnerIdentity(pid:number|undefined):string|undefined{
 if(pid===undefined)return;
 try{return processIdentity(pid);}catch{return;}
}

/**
 * The recorded runner is alive only when the process with its pid still has the identity recorded with it, and on Windows (given the worker's job)
 * is inside that job. A bare pid proves nothing: pids are reused. Without a recorded identity the runner cannot be told from a stranger, so it is gone.
 */
export function processAlive(pid:number|undefined,identity?:string,job?:string,lookup=processIdentity):boolean{
 if(pid===undefined||identity===undefined)return false;
 // An identity that cannot be read right now (a Windows lookup that timed out under load) does not prove the runner gone: only an absent
 // process or a different identity does. The ceiling still ends a runner that never reports.
 let current:string|undefined;
 try{current=lookup(pid);}catch{return true;}
 if(current!==identity)return false;
 if(process.platform==='win32'&&job!==undefined)try{return workerJobMembership(job,pid,identity)==='owned';}catch{return false;}
 return true;
}
/** The same process for certain. Only this earns it a signal: an identity that cannot be read right now may be a stranger's (#1220). */
export function runnerVerified(pid:number|undefined,identity?:string,job?:string,lookup=processIdentity):boolean{
 if(pid===undefined||identity===undefined)return false;
 try{if(lookup(pid)!==identity)return false;}catch{return false;}
 return processAlive(pid,identity,job);
}
type Alive=(pid:number|undefined,identity?:string,job?:string)=>boolean;

/**
 * A recorded runner that is still the same process (pid and creation identity) but sits outside the worker's job: a hard crash of an earlier worker took its
 * job away and left the runner running, where the job's own shutdown can never reach it. Only a verified runner is stopped, through the identity-matched stop
 * (never a bare pid, never a parent-pid tree); anything else is left alone. Returns whether such a runner was found and stopped. Never throws.
 */
export function stopOrphanedRunner(pid:number|undefined,identity:string|undefined,job:string|undefined,
 membership:(job:string,pid:number,identity:string)=>string=workerJobMembership,
 stop:(pid:number,identity:string)=>string=stopOwnedProcess):boolean{
 if(pid===undefined||identity===undefined||job===undefined)return false;
 try{return membership(job,pid,identity)==='unowned'&&stop(pid,identity)==='stopped';}catch{return false;}
}
const ORPHAN_ERROR='The refresh runner was orphaned by an earlier worker that ended without stopping it; it was stopped (its identity was verified).';

/** A `running` state whose runner has exited, or that outlived the ceiling, was interrupted (restart, kill): it becomes `failed`. */
export function reconcileRefreshState(directory:string,limits:CodebaseMemoryLimits=resolveCodebaseMemoryLimits(),
 alive:Alive=processAlive,now=Date.now(),job?:string,stopOrphan:typeof stopOrphanedRunner=stopOrphanedRunner):RefreshState|undefined{
 const state=readRefreshState(directory);
 if(state?.status!=='running')return state;
 const outlived=now-state.startedAt>limits.ceilingMinutes*60_000+60_000;
 if(alive(state.pid,state.identity,job)&&!outlived)return state;
 // With a worker job (Windows), a live runner outside it is invisible to the check above; stop it rather than leave it holding the graph lease.
 const orphaned=job!==undefined&&stopOrphan(state.pid,state.identity,job);
 const failed:RefreshState={...state,status:'failed',finishedAt:now,error:orphaned?ORPHAN_ERROR:'The refresh runner is gone: it was interrupted before it finished (the worker restarted or stopped it).'};
 writeState(directory,failed);return failed;
}

/**
 * Before a worker indexes: a refresh runner an earlier worker of this invocation left behind (Windows: alive but outside this worker's job)
 * holds the graph lease, which would refuse the new worker's index for its whole life. It is reconciled and, if orphaned, stopped.
 */
export function reconcileStartupRefresh(directory:string,invocation:string,platform:NodeJS.Platform=process.platform,
 alive:Alive=processAlive,stopOrphan:typeof stopOrphanedRunner=stopOrphanedRunner):RefreshState|undefined{
 return reconcileRefreshState(directory,undefined,alive,Date.now(),platform==='win32'?invocation:undefined,stopOrphan);
}

/** What the worker is told after a commit: the graph's commit against HEAD, and what happened to the last refresh. */
export function graphCommitNotice(state:RefreshState|undefined,head:string,graphCommit:string|undefined,previousFailure?:string):string{
 if(graphCommit===head&&state?.status!=='running')return `Codebase Memory graph is current at commit ${shortCommit(head)}.`;
 const when=state?.status==='running'?'A background refresh is running and will update it.':
  state?.status==='failed'?`The refresh failed (${(state.error??'unknown error').slice(0,200)}); the graph stays at the older commit.`:
  state?.status==='skipped'?'The refresh was skipped because another process holds the graph.':'The graph has not been refreshed.';
 return `Codebase Memory graph is from an older commit: graph ${shortCommit(graphCommit)}, HEAD ${shortCommit(head)}. ${when} `+
  'Graph results may not include your latest commit; verify anything you changed in current source.'+(previousFailure?` The previous refresh also failed: ${previousFailure.slice(0,200)}`:'');
}

/**
 * Stops a background refresh. Only a process whose identity still matches the recorded one (and on Windows that is inside the worker's job) is stopped;
 * any other pid is left alone. On Linux the verified runner's own process group goes with it, so the index CLI it started ends too. On Windows only the
 * verified runner is terminated: `taskkill /T` follows parent-pid lineage, which can name unrelated processes after pid reuse, and the job helper has no
 * call that ends one verified process, so what the runner started ends with the worker's job.
 */
export function stopRefreshRunner(pid:number,identity?:string,job?:string,alive:Alive=runnerVerified,platform:NodeJS.Platform=process.platform,
 send:(pid:number,signal:NodeJS.Signals)=>unknown=(target,signal)=>process.kill(target,signal)):Promise<void>{
 if(!alive(pid,identity,job))return Promise.resolve();
 for(const target of platform==='win32'?[pid]:[-pid,pid])try{send(target,'SIGKILL');}catch{/* Already gone, or not a group leader. */}
 return Promise.resolve();
}

export interface RefreshMemory extends CodebaseMemoryExpectation {project:string}
type Indexer=typeof indexInvocationCodebaseMemory;

/**
 * The background runner: bring the graph to HEAD (again if HEAD moved during indexing, at most three passes). It holds the graph lease only inside
 * indexInvocationCodebaseMemory, which releases it in a `finally`. Limited by progress (stallSeconds) and the ceiling, not by a hook timeout.
 */
export async function runCommitRefresh(directory:string,invocation:string,memory:RefreshMemory,limits:CodebaseMemoryLimits=resolveCodebaseMemoryLimits(),
 index:Indexer=indexInvocationCodebaseMemory,pid=process.pid,identity=runnerIdentity(pid)):Promise<RefreshState>{
 let state:RefreshState|undefined;
 for(let pass=0;pass<3;pass++){
  const head=await readHead(memory.workspace,15_000),graphCommit=previouslyIndexedHead(directory);
  if(graphCommit===head){
   state={status:'refreshed',head,graphCommit:head,startedAt:state?.startedAt??Date.now(),finishedAt:Date.now(),pid,identity};
   writeState(directory,state);return state;
  }
  const startedAt=state?.startedAt??Date.now();
  writeState(directory,{status:'running',head,graphCommit,startedAt,pid,identity});
  const attempt=()=>index(directory,invocation,memory,limits.ceilingMinutes*60_000,(name,value)=>writeInvocationRecord(directory,name,value),false,limits);
  logRefresh(directory,`pass ${pass}: graph ${graphCommit??'none'}, HEAD ${head}`);
  let result=await attempt();
  logRefresh(directory,`attempt: ${result.indexed?'indexed '+(result.commit??''):'not indexed: '+(result.reason??'')}`);
  // A lease lock without a live lease file is held only for moments (another hook reading the graph, a retirement): wait for it up to 30 s.
  // A lease another process holds is refused as held, not busy, and is not waited for.
  for(const waitUntil=Date.now()+30_000;!result.indexed&&/graph lease lock is busy/.test(result.reason??'')&&Date.now()<waitUntil;){
   await new Promise(done=>setTimeout(done,500));
   result=await attempt();
   if(result.indexed||!/graph lease lock is busy/.test(result.reason??''))logRefresh(directory,`retry: ${result.indexed?'indexed':'not indexed: '+(result.reason??'')}`);
  }
  const current=previouslyIndexedHead(directory);
  if(!result.indexed){
   // A lease another process holds, or a lease lock it holds right now, means another refresh owns the graph: this one is skipped.
   const skipped=/holds this workspace graph lease|graph lease lock is busy/.test(result.reason??'');
   state={status:skipped?'skipped':'failed',head,graphCommit:current,startedAt,finishedAt:Date.now(),pid,identity,error:result.reason??'The graph refresh failed.'};
   writeState(directory,state);return state;
  }
  state={status:'refreshed',head,graphCommit:result.commit??current??head,startedAt,finishedAt:Date.now(),pid,identity};
  writeState(directory,state);
 }
 return state!;
}

const runnerScript=()=>fileURLToPath(new URL('../codebase-memory-refresh-cli.'+(import.meta.url.endsWith('.ts')?'ts':'js'),import.meta.url));
type Launch=(executable:string,args:string[])=>{pid?:number;unref():void;once(event:'error',listener:(error:Error)=>void):unknown};
const launchRunner:Launch=(executable,args)=>spawn(executable,args,{detached:true,stdio:'ignore',windowsHide:true});

/**
 * Called by the PostToolUse hook after a commit. Starts the detached refresh runner (never run inside the hook) unless one is already running, and returns
 * what the worker is told. The runner inherits the worker's Windows job object, so closing the worker's job also ends it.
 */
export async function beginCommitRefresh(directory:string,policyPath:string,workspace:string,limits:CodebaseMemoryLimits=resolveCodebaseMemoryLimits(),
 launch:Launch=launchRunner,alive=processAlive):Promise<{state?:RefreshState;notice?:string}>{
 const head=await readHead(workspace,5000),graphCommit=previouslyIndexedHead(directory);
 const prior=reconcileRefreshState(directory,limits,alive);
 if(graphCommit===head&&prior?.status!=='running')return {state:prior};
 if(prior?.status==='running')return {state:prior,notice:graphCommitNotice(prior,head,graphCommit)};
 const previousFailure=prior?.status==='failed'?prior.error:undefined;
 const started:RefreshState={status:'running',head,graphCommit,startedAt:Date.now()};
 try{
  writeState(directory,started);
  const child=launch(process.execPath,[runnerScript(),policyPath]);
  child.once('error',error=>{try{writeState(directory,{...started,status:'failed',finishedAt:Date.now(),error:'Could not start the refresh: '+String(error)});}catch{}});
  child.unref();
  if(child.pid!==undefined)writeState(directory,{...started,pid:child.pid,identity:runnerIdentity(child.pid)});
  return {state:started,notice:graphCommitNotice(started,head,graphCommit,previousFailure)};
 }catch(error){
  const failed:RefreshState={...started,status:'failed',finishedAt:Date.now(),error:'Could not start the refresh: '+String(error)};
  try{writeState(directory,failed);}catch{}
  return {state:failed,notice:graphCommitNotice(failed,head,graphCommit)};
 }
}

/** How long worker exit may wait for a background refresh: the budget, less what the recorded deadline leaves (one second is kept to publish the result). Zero stops it at once. */
export function refreshWaitMs(budgetMs:number,deadlineAt:number|null,now=Date.now()):number{
 return Math.max(0,deadlineAt===null?budgetMs:Math.min(budgetMs,deadlineAt-now-1000));
}

/**
 * At worker exit: give a running background refresh up to `budgetMs` to finish, then stop it and record the failure, so no refresh or lease outlives the worker.
 */
export async function settleBackgroundRefresh(directory:string,budgetMs:number,limits:CodebaseMemoryLimits=resolveCodebaseMemoryLimits(),
 alive:Alive=processAlive,stop:(pid:number,identity?:string,job?:string)=>Promise<void>=stopRefreshRunner,pollMs=100,job?:string):Promise<RefreshState|undefined>{
 const deadline=Date.now()+Math.max(0,budgetMs);
 let state=reconcileRefreshState(directory,limits,alive,Date.now(),job);
 while(state?.status==='running'&&Date.now()<deadline){
  await new Promise(accept=>setTimeout(accept,Math.min(pollMs,Math.max(1,deadline-Date.now()))));state=reconcileRefreshState(directory,limits,alive,Date.now(),job);
 }
 if(state?.status!=='running')return state;
 // Only a runner whose identity is verified is stopped; the reconcile above already settled any other as gone.
 if(state.pid!==undefined&&state.identity!==undefined)await stop(state.pid,state.identity,job);
 state={...state,status:'failed',finishedAt:Date.now(),error:`The refresh was still running when the worker finished and was stopped after ${Math.round(Math.max(0,budgetMs)/1000)} s.`};
 writeState(directory,state);return state;
}
