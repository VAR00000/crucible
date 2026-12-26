import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {acquireCodebaseMemoryIndexLease,codebaseMemoryGuidance,prepareCodebaseMemory,releaseCodebaseMemoryIndexLease} from '../src/memory/codebase-memory.ts';
import {DEFAULT_CODEBASE_MEMORY_LIMITS,codebaseMemoryLimitsText,parseCodebaseMemoryLimits,smallRepositoryReason,trackedFileCount,trackedFileListingBudgetMs} from '../src/memory/codebase-memory-limits.ts';
import {processAlive,reconcileRefreshState,reconcileStartupRefresh,readRefreshState,runnerIdentity,stopOrphanedRunner,writeInvocationRecord} from '../src/memory/codebase-memory-refresh.ts';

const scratch=(t:TestContext,name:string,before?:()=>void)=>{const root=mkdtempSync(join(tmpdir(),name));t.after(()=>{before?.();rmSync(root,{recursive:true,force:true});});return root;};
function repository(t:TestContext,files:number){
 const root=scratch(t,'hf-cbm-small-');
 const git=(...args:string[])=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.test',...args],{cwd:root,stdio:'ignore'});
 git('init','-q','-b','main');
 for(let index=0;index<files;index++)writeFileSync(join(root,`file-${index}.txt`),String(index));
 git('add','.');git('commit','-qm','base','--allow-empty');
 return root;
}

test('a repository under the tracked-file threshold is skipped and roles are told there is no graph',async t=>{
 const small=repository(t,3);
 assert.equal(await trackedFileCount(small),3);
 assert.match((await smallRepositoryReason(small,4))!,/^small repo: 3 tracked files, under the 4-file indexing threshold/);
 assert.equal(await smallRepositoryReason(small,3),undefined,'a repository at the threshold is indexed');
 assert.equal(await smallRepositoryReason(small,0),undefined,'zero never skips');
 assert.equal(await smallRepositoryReason(scratch(t,'hf-cbm-not-git-'),4),undefined,'a directory Git cannot list is not judged small');
 const status=await prepareCodebaseMemory(small,true,{localAppData:join(scratch(t,'hf-cbm-local-'),'none'),minTrackedFiles:4});
 assert.equal(status.status,'skipped');
 assert.match(status.reason!,/small repo/);
 const guidance=codebaseMemoryGuidance(status);
 assert.match(guidance,/skipped: small repo/);
 assert.match(guidance,/No graph index exists/);
 assert.doesNotMatch(guidance,/Crucible-indexed graph project/);
});

test('the default threshold and its setting are part of the Codebase Memory limits',()=>{
 assert.ok(DEFAULT_CODEBASE_MEMORY_LIMITS.minTrackedFiles>0);
 assert.deepEqual(parseCodebaseMemoryLimits({minTrackedFiles:0}),{minTrackedFiles:0});
 assert.deepEqual(parseCodebaseMemoryLimits({minTrackedFiles:250}),{minTrackedFiles:250});
 assert.throws(()=>parseCodebaseMemoryLimits({minTrackedFiles:-1}),/minTrackedFiles/);
 assert.throws(()=>parseCodebaseMemoryLimits({minTrackedFiles:1.5}),/minTrackedFiles/);
 assert.match(codebaseMemoryLimitsText(DEFAULT_CODEBASE_MEMORY_LIMITS),/not indexed/);
});

test('concurrent lease attempts in one process each get their own refusal',async t=>{
 // Leases hold files under the root on Windows, so they are released in the same hook, before the root is removed (hooks run first-in first-out).
 const release=()=>{releaseCodebaseMemoryIndexLease(heldDirectory,'held');releaseCodebaseMemoryIndexLease(repeatDirectory,'repeat');};
 const root=scratch(t,'hf-cbm-refusal-',release),executable=join(root,'cbm.exe');writeFileSync(executable,'fixture');
 const environment={CBM_CACHE_DIR:join(root,'cache'),CBM_RUNTIME_DIR:join(root,'runtime')};
 const heldDirectory=join(root,'held'),repeatDirectory=join(root,'repeat');
 const heldWorkspace=join(root,'work','held'),otherWorkspace=join(root,'work','other'),thirdWorkspace=join(root,'work','third');
 const contenderDirectory=join(root,'contender');
 for(const path of [heldDirectory,repeatDirectory,contenderDirectory])mkdirSync(path);
 const held=(await acquireCodebaseMemoryIndexLease(heldDirectory,'held',heldWorkspace,executable,environment)).lease;
 const repeated=(await acquireCodebaseMemoryIndexLease(repeatDirectory,'repeat',otherWorkspace,executable,environment)).lease;
 assert.ok(held&&repeated);
 for(let round=0;round<5;round++){
  const [holder,again]=await Promise.all([
   acquireCodebaseMemoryIndexLease(contenderDirectory,'contender',heldWorkspace,executable,environment),
   acquireCodebaseMemoryIndexLease(repeatDirectory,'repeat',thirdWorkspace,executable,environment)]);
  assert.equal(holder.lease,undefined);assert.equal(again.lease,undefined);
  assert.match(holder.refusal!,/another Crucible process holds this workspace graph lease/);
  assert.equal(again.refusal,'this invocation already records a graph lease');
 }
});

function sleeper(t:TestContext){
 const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
 t.after(()=>{try{child.kill('SIGKILL');}catch{/* already stopped */}});
 const identity=runnerIdentity(child.pid);assert.ok(identity);
 return {child,pid:child.pid!,identity};
}
const ended=async(pid:number,identity:string)=>{for(let attempt=0;attempt<100;attempt++){if(runnerIdentity(pid)!==identity)return true;await new Promise(done=>setTimeout(done,50));}return false;};

test('an orphaned runner outside the worker job is stopped only when its identity matches',async t=>{
 const job='orphan-'+randomUUID();
 const stranger=sleeper(t);
 assert.equal(stopOrphanedRunner(stranger.pid,'1'+stranger.identity,job),false,'a different creation identity is never stopped');
 assert.equal(stopOrphanedRunner(stranger.pid,undefined,job),false,'a runner recorded without an identity is never stopped');
 assert.equal(runnerIdentity(stranger.pid),stranger.identity);
 const orphan=sleeper(t);
 assert.equal(stopOrphanedRunner(orphan.pid,orphan.identity,job),true);
 assert.equal(await ended(orphan.pid,orphan.identity),true);
 assert.equal(runnerIdentity(stranger.pid),stranger.identity,'an unrelated process survives');
});

test('a runner inside the worker job is not treated as an orphan',()=>{
 const stopped:number[]=[];
 assert.equal(stopOrphanedRunner(10,'1','job',()=>'owned',pid=>{stopped.push(pid);return 'stopped';}),false);
 assert.equal(stopOrphanedRunner(10,'1','job',()=>'exited',pid=>{stopped.push(pid);return 'stopped';}),false);
 assert.equal(stopOrphanedRunner(10,'1','job',()=>{throw Error('lookup failed');}),false);
 assert.deepEqual(stopped,[]);
});

test('reconciling a running state stops an orphaned runner and records why',t=>{
 const directory=scratch(t,'hf-cbm-orphan-state-');
 const state={status:'running' as const,head:'a'.repeat(40),startedAt:Date.now(),pid:4242,identity:'77'};
 writeInvocationRecord(directory,'codebase-memory-refresh',state);
 const stops:unknown[][]=[];
 const result=reconcileRefreshState(directory,undefined,()=>false,Date.now(),'job',(...args)=>{stops.push(args);return true;});
 assert.equal(result?.status,'failed');assert.match(result!.error!,/orphaned/);
 assert.deepEqual(stops,[[4242,'77','job']]);
 assert.equal(readRefreshState(directory)?.status,'failed');
 writeInvocationRecord(directory,'codebase-memory-refresh',state);
 assert.match(reconcileRefreshState(directory,undefined,()=>false,Date.now(),'job',()=>false)!.error!,/runner is gone/);
});

test('Windows: a runner left outside a new worker job is stopped by reconcile',{skip:process.platform!=='win32'&&'Windows job objects'},async t=>{
 const directory=scratch(t,'hf-cbm-orphan-win-'),runner=sleeper(t);
 writeInvocationRecord(directory,'codebase-memory-refresh',{status:'running',head:'a'.repeat(40),startedAt:Date.now(),pid:runner.pid,identity:runner.identity});
 assert.equal(processAlive(runner.pid,runner.identity,'job-'+randomUUID()),false,'outside the job it reads as gone');
 const result=reconcileRefreshState(directory,undefined,processAlive,Date.now(),'job-'+randomUUID());
 assert.equal(result?.status,'failed');assert.match(result!.error!,/orphaned/);
 assert.equal(await ended(runner.pid,runner.identity),true);
});

test('a worker starting on an invocation stops a refresh runner an earlier worker left outside its job before it indexes (#927)',t=>{
 const directory=scratch(t,'hf-cbm-startup-orphan-');
 const state={status:'running' as const,head:'a'.repeat(40),startedAt:Date.now(),pid:4242,identity:'77'};
 writeInvocationRecord(directory,'codebase-memory-refresh',state);
 const stops:unknown[][]=[];
 const result=reconcileStartupRefresh(directory,'invocation-1','win32',()=>false,(...args)=>{stops.push(args);return true;});
 assert.equal(result?.status,'failed');assert.match(result!.error!,/orphaned/);
 assert.deepEqual(stops,[[4242,'77','invocation-1']],'the runner is checked against this invocation job');
 assert.equal(readRefreshState(directory)?.status,'failed','the graph lease is free for the new index');
 // Linux has no job: a dead runner is only recorded as interrupted, and nothing is stopped by identity.
 writeInvocationRecord(directory,'codebase-memory-refresh',state);
 assert.match(reconcileStartupRefresh(directory,'invocation-1','linux',()=>false,()=>assert.fail('no job, no orphan stop'))!.error!,/runner is gone/);
 assert.equal(reconcileStartupRefresh(scratch(t,'hf-cbm-startup-none-'),'invocation-1'),undefined,'a fresh invocation has nothing to reconcile');
});

test('the worker bounds its tracked-file listing by what the role deadline leaves (#927)',async t=>{
 const now=Date.UTC(2026,11,18);
 assert.equal(trackedFileListingBudgetMs(null,now),15_000);
 assert.equal(trackedFileListingBudgetMs(now+600_000,now),15_000);
 assert.equal(trackedFileListingBudgetMs(now+60_000,now),6_000);
 assert.equal(trackedFileListingBudgetMs(now+500,now),1_000,'never under one second');
 assert.equal(trackedFileListingBudgetMs(now-5_000,now),1_000,'a passed deadline still gets the minimum');
 const small=repository(t,3);
 assert.match((await smallRepositoryReason(small,4,5_000))!,/^small repo: 3 tracked files/);
});
