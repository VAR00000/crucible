import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {launchFixtureSync} from './fixture-process.ts';
import {codebaseMemoryGuidance,codebaseMemoryProjectId,codebaseMemoryToolName,CODEBASE_MEMORY_SERVER} from '../src/memory/codebase-memory.ts';
import {DEFAULT_CODEBASE_MEMORY_LIMITS,codebaseMemoryLimitsText,parseCodebaseMemoryLimits} from '../src/memory/codebase-memory-limits.ts';
import {indexInvocationCodebaseMemory} from '../src/memory/codebase-memory-hooks.ts';
import {beginCommitRefresh,graphCommitNotice,readRefreshState,reconcileRefreshState,runCommitRefresh,settleBackgroundRefresh,
 writeInvocationRecord,processAlive,refreshWaitMs,runnerIdentity,runnerVerified,stopRefreshRunner,type RefreshState} from '../src/memory/codebase-memory-refresh.ts';
import {graphUnused,sumCodebaseMemoryUsage} from '../src/memory/codebase-memory-usage.ts';
import {graphUseNote,recentGraphUse} from '../src/memory/codebase-memory-unused.ts';
import {FactoryStore} from '../src/store.ts';
import {isCodebaseMemoryGraphTool} from '../src/memory/codebase-memory-hooks.ts';

/** A real worktree with a fake graph CLI (the executable is node, `cli` is the script in the worktree): the test double the #62 tests use. */
function fixture(t:TestContext,delayMs=0){
 const root=mkdtempSync(join(tmpdir(),'hf-cbm-refresh-'));t.after(()=>{process.chdir(originalDirectory);rmSync(root,{recursive:true,force:true});});
 const workspace=join(root,'work'),directory=join(root,'invocation'),cache=join(root,'cache'),runtime=join(root,'runtime');
 for(const path of [workspace,directory,cache,runtime])mkdirSync(path);
 const git=(...args:string[])=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.test',...args],{cwd:workspace,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('init','-q','-b','main');git('commit','-qm','base','--allow-empty');
 const project=codebaseMemoryProjectId(workspace);
 writeFileSync(join(workspace,'cli'),`const command=process.argv[4];
 const data=command==='list_projects'?{projects:[{name:${JSON.stringify(project)},root_path:${JSON.stringify(workspace)}}]}:{status:'indexed'};
 const done=()=>process.stdout.write(JSON.stringify({content:[{type:'text',text:JSON.stringify(data)}]}));
 if(command==='index_repository'&&${delayMs}>0)setTimeout(done,${delayMs});else done();`);
 const memory={executable:process.execPath,workspace,project,cache,runtime};
 return {root,workspace,directory,memory,project,git,head:()=>git('rev-parse','HEAD'),
  commit:(message:string)=>{git('commit','-qm',message,'--allow-empty');return git('rev-parse','HEAD');}};
}
const originalDirectory=process.cwd();
// The fake CLI is `node cli` relative to the working directory, as in the #62 worker fixture.
const environment=(f:{memory:{cache:string;runtime:string;workspace:string}},t:TestContext)=>{
 process.env.CBM_CACHE_DIR=f.memory.cache;process.env.CBM_RUNTIME_DIR=f.memory.runtime;process.chdir(f.memory.workspace);t.after(()=>process.chdir(originalDirectory));
};
const sha=createHash('sha256').update(readFileSync(process.execPath)).digest('hex');void sha;

test('the default refresh budget is long enough for a normal repository and the setting is described honestly',()=>{
 assert.ok(DEFAULT_CODEBASE_MEMORY_LIMITS.hookRefreshSeconds>=30,'a Verifier startup index took 4 to 7 s on a small repository; the old 5.5 s default could not cover lease, check and index');
 const text=codebaseMemoryLimitsText({...DEFAULT_CODEBASE_MEMORY_LIMITS,hookRefreshSeconds:120});
 assert.match(text,/exit refresh 120s/);assert.match(text,/background and is not held by a hook timeout/);
 assert.doesNotMatch(text,/capped/);
 assert.match(codebaseMemoryLimitsText({...DEFAULT_CODEBASE_MEMORY_LIMITS,ceilingMinutes:1,hookRefreshSeconds:120}),/capped by the 1 min ceiling/,'a value that cannot take effect is reported');
 assert.throws(()=>parseCodebaseMemoryLimits({hookRefreshSeconds:0}),/positive number/);
});

test('refresh state machine: running, then refreshed at HEAD, with the startup receipt untouched',async t=>{
 const f=fixture(t);environment(f,t);
 writeFileSync(join(f.directory,'codebase-memory-index.json'),JSON.stringify({status:'indexed',project:f.project,commit:f.head()}));
 const startup=readFileSync(join(f.directory,'codebase-memory-index.json'),'utf8');
 writeFileSync(join(f.directory,'codebase-memory-head'),f.head());
 const second=f.commit('work');
 const states:string[]=[];
 const state=await runCommitRefresh(f.directory,'invocation-1',f.memory,DEFAULT_CODEBASE_MEMORY_LIMITS,(...args)=>{
  states.push(readRefreshState(f.directory)?.status??'none');return indexInvocationCodebaseMemory(...args);
 },4242);
 assert.deepEqual(states,['running']);
 assert.equal(state.status,'refreshed',JSON.stringify(state));assert.equal(state.graphCommit,second);assert.equal(readRefreshState(f.directory)?.graphCommit,second);
 assert.equal(readFileSync(join(f.directory,'codebase-memory-index.json'),'utf8'),startup,'the startup state keeps its own record');
 assert.equal(readFileSync(join(f.directory,'codebase-memory-head'),'utf8'),second);
 assert.equal(existsSync(join(f.directory,'codebase-memory-index-lease.json')),false,'no lease is left');
});

test('a refresh that runs out of its budget is recorded as failed at the older commit and leaves no lease',async t=>{
 const f=fixture(t,1500);environment(f,t);
 const first=f.head();writeFileSync(join(f.directory,'codebase-memory-head'),first);
 const second=f.commit('work');
 const state=await runCommitRefresh(f.directory,'invocation-1',f.memory,{...DEFAULT_CODEBASE_MEMORY_LIMITS,ceilingMinutes:0.01},undefined,4242);
 assert.equal(state.status,'failed');assert.match(state.error!,/budget exhausted|ceiling|no progress/i);
 assert.equal(state.head,second);assert.equal(state.graphCommit,first,'the graph is still at the older commit');
 assert.equal(readFileSync(join(f.directory,'codebase-memory-head'),'utf8'),first);
 assert.equal(existsSync(join(f.directory,'codebase-memory-index-lease.json')),false);
 // The next refresh with enough time succeeds and the record follows.
 const retry=await runCommitRefresh(f.directory,'invocation-1',f.memory,DEFAULT_CODEBASE_MEMORY_LIMITS,undefined,4242);
 assert.equal(retry.status,'refreshed');assert.equal(retry.graphCommit,second);
});

test('a refresh while another process holds the graph lease is skipped, not failed',async t=>{
 const f=fixture(t);
 writeFileSync(join(f.directory,'codebase-memory-head'),f.head());f.commit('work');
 const state=await runCommitRefresh(f.directory,'invocation-1',f.memory,DEFAULT_CODEBASE_MEMORY_LIMITS,
  async()=>({indexed:false,reason:'another Crucible process holds this workspace graph lease'}),4242);
 assert.equal(state.status,'skipped');
});

test('a running refresh whose runner is gone reads as failed (restart during a refresh)',t=>{
 const f=fixture(t);
 const running:RefreshState={status:'running',head:'b'.repeat(40),graphCommit:'a'.repeat(40),startedAt:Date.now(),pid:999999,identity:'111'};
 writeInvocationRecord(f.directory,'codebase-memory-refresh',running);
 assert.equal(reconcileRefreshState(f.directory,DEFAULT_CODEBASE_MEMORY_LIMITS,()=>true)?.status,'running');
 const settled=reconcileRefreshState(f.directory,DEFAULT_CODEBASE_MEMORY_LIMITS,()=>false)!;
 assert.equal(settled.status,'failed');assert.match(settled.error!,/interrupted/);assert.equal(settled.graphCommit,running.graphCommit);
 assert.equal(readRefreshState(f.directory)?.status,'failed');
 const old:RefreshState={...running,startedAt:Date.now()-3*3600_000};writeInvocationRecord(f.directory,'codebase-memory-refresh',old);
 assert.equal(reconcileRefreshState(f.directory,DEFAULT_CODEBASE_MEMORY_LIMITS,()=>true)?.status,'failed','a runner that outlived the ceiling is not trusted');
});

test('the commit hook starts the refresh detached and tells the worker its graph is older than HEAD',async t=>{
 const f=fixture(t);
 const first=f.head();writeFileSync(join(f.directory,'codebase-memory-head'),first);
 // Nothing new to refresh: the graph is at HEAD.
 let launched:string[][]=[];
 const launch=(_exe:string,args:string[])=>{launched.push(args);return {pid:777,unref(){},once(){return this;}};};
 assert.equal((await beginCommitRefresh(f.directory,'policy.json',f.workspace,DEFAULT_CODEBASE_MEMORY_LIMITS,launch)).notice,undefined);
 assert.equal(launched.length,0);
 const second=f.commit('work');
 const begun=await beginCommitRefresh(f.directory,'policy.json',f.workspace,DEFAULT_CODEBASE_MEMORY_LIMITS,launch,()=>true);
 assert.equal(launched.length,1);assert.match(launched[0]![0]!,/codebase-memory-refresh-cli\.(ts|js)$/);assert.equal(launched[0]![1],'policy.json');
 assert.match(begun.notice!,new RegExp(`older commit: graph ${first.slice(0,10)}, HEAD ${second.slice(0,10)}`));
 assert.match(begun.notice!,/background refresh is running/);
 assert.deepEqual([readRefreshState(f.directory)?.status,readRefreshState(f.directory)?.pid],['running',777]);
 // A second commit while the runner lives does not start a second runner.
 const third=f.commit('more');
 const again=await beginCommitRefresh(f.directory,'policy.json',f.workspace,DEFAULT_CODEBASE_MEMORY_LIMITS,launch,()=>true);
 assert.equal(launched.length,1);assert.match(again.notice!,new RegExp(`HEAD ${third.slice(0,10)}`));
});

test('a refresh that cannot be started is recorded as failed and the worker is told',async t=>{
 const f=fixture(t);writeFileSync(join(f.directory,'codebase-memory-head'),f.head());f.commit('work');
 const begun=await beginCommitRefresh(f.directory,'policy.json',f.workspace,DEFAULT_CODEBASE_MEMORY_LIMITS,()=>{throw Error('spawn EPERM');});
 assert.equal(begun.state?.status,'failed');assert.match(begun.notice!,/refresh failed \(Could not start the refresh: Error: spawn EPERM\)/);
 assert.equal(readRefreshState(f.directory)?.status,'failed');
});

test('worker exit waits for a running refresh, then stops it and records the failure so no lease outlives the worker',async t=>{
 const f=fixture(t);
 const running:RefreshState={status:'running',head:'b'.repeat(40),graphCommit:'a'.repeat(40),startedAt:Date.now(),pid:31337,identity:'111'};
 writeInvocationRecord(f.directory,'codebase-memory-refresh',running);
 const stopped:number[]=[];
 const result=await settleBackgroundRefresh(f.directory,150,DEFAULT_CODEBASE_MEMORY_LIMITS,()=>true,async(pid)=>{stopped.push(pid);},20);
 assert.deepEqual(stopped,[31337]);assert.equal(result?.status,'failed');assert.match(result!.error!,/still running when the worker finished/);
 // A runner that finishes inside the wait is left alone.
 writeInvocationRecord(f.directory,'codebase-memory-refresh',running);
 setTimeout(()=>writeInvocationRecord(f.directory,'codebase-memory-refresh',{...running,status:'refreshed',graphCommit:running.head}),60);
 const finished=await settleBackgroundRefresh(f.directory,2000,DEFAULT_CODEBASE_MEMORY_LIMITS,()=>true,async(pid)=>{stopped.push(pid);},20);
 assert.equal(finished?.status,'refreshed');assert.equal(stopped.length,1);
});

test('a reused pid is never trusted or stopped: the runner is alive and stopped only while its recorded identity matches (#71)',async t=>{
 const f=fixture(t);
 const gone=(identity:string|undefined)=>({status:'running',head:'b'.repeat(40),graphCommit:'a'.repeat(40),startedAt:Date.now(),pid:process.pid,identity}) as RefreshState;
 const real=runnerIdentity(process.pid);
 assert.ok(real,'this process has a readable identity');
 // The pid is alive, but it is another process: the identity recorded with the runner no longer matches.
 assert.equal(processAlive(process.pid,real),true);
 assert.equal(processAlive(process.pid,real+'0'),false);
 assert.equal(processAlive(process.pid,undefined),false,'a state without an identity cannot be told from a stranger');
 writeInvocationRecord(f.directory,'codebase-memory-refresh',gone('1'));
 const settled=reconcileRefreshState(f.directory)!;
 assert.equal(settled.status,'failed');assert.match(settled.error!,/runner is gone/);
 // The exit wait never stops an unverified pid, and records the failure.
 const stopped:number[]=[];
 writeInvocationRecord(f.directory,'codebase-memory-refresh',gone('1'));
 const result=await settleBackgroundRefresh(f.directory,200,DEFAULT_CODEBASE_MEMORY_LIMITS,undefined,async pid=>{stopped.push(pid);},20);
 assert.equal(result?.status,'failed');assert.equal(stopped.length,0);
 writeInvocationRecord(f.directory,'codebase-memory-refresh',gone(undefined));
 assert.equal((await settleBackgroundRefresh(f.directory,200,DEFAULT_CODEBASE_MEMORY_LIMITS,undefined,async pid=>{stopped.push(pid);},20))?.status,'failed');
 assert.equal(stopped.length,0);
 // stopRefreshRunner itself checks the identity first: a mismatched one returns without a signal.
 const killed:unknown[]=[];
 const kill=process.kill;process.kill=((...args:unknown[])=>{killed.push(args);return true;}) as typeof process.kill;
 try{await stopRefreshRunner(process.pid,'1');}finally{process.kill=kill;}
 assert.deepEqual(killed,[]);
 // An identity that cannot be read right now keeps the runner in the state, but never earns it a signal (#1220).
 const unreadable=()=>{throw Error('lookup timed out');};
 assert.equal(processAlive(process.pid,real,undefined,unreadable),true);
 const signalled:number[]=[];
 await stopRefreshRunner(process.pid,real,undefined,(pid,identity,job)=>runnerVerified(pid,identity,job,unreadable),'linux',target=>{signalled.push(target);});
 assert.deepEqual(signalled,[]);
 assert.equal(runnerVerified(process.pid,real),true);
 // A verified runner: Linux signals its process group then the pid; Windows terminates only the verified pid (no taskkill /T, no lineage kill).
 const sent:Record<string,number[]>={linux:[],win32:[]};
 for(const platform of ['linux','win32'] as const)await stopRefreshRunner(4242,'1','job',()=>true,platform,target=>{sent[platform]!.push(target);});
 assert.deepEqual(sent.linux,[-4242,4242]);
 assert.deepEqual(sent.win32,[4242]);
});

test('worker exit waits for a refresh no longer than the deadline leaves, and stops it at once when no time is left (#71)',async t=>{
 const f=fixture(t);
 assert.equal(refreshWaitMs(120_000,null,1000),120_000);
 assert.equal(refreshWaitMs(120_000,1000+60_000,1000),59_000);
 assert.equal(refreshWaitMs(120_000,1000+600_000,1000),120_000);
 assert.equal(refreshWaitMs(120_000,1500,1000),0,'less than a second left');
 assert.equal(refreshWaitMs(120_000,500,1000),0,'already past the deadline');
 const running:RefreshState={status:'running',head:'b'.repeat(40),graphCommit:'a'.repeat(40),startedAt:Date.now(),pid:31337,identity:'111'};
 writeInvocationRecord(f.directory,'codebase-memory-refresh',running);
 const stopped:number[]=[],began=Date.now();
 const result=await settleBackgroundRefresh(f.directory,refreshWaitMs(120_000,Date.now()+500),DEFAULT_CODEBASE_MEMORY_LIMITS,()=>true,async pid=>{stopped.push(pid);},50);
 assert.deepEqual(stopped,[31337]);assert.equal(result?.status,'failed');assert.ok(Date.now()-began<1000,'it did not wait');
});

test('the notice names both commits, the failure and the stale graph',()=>{
 const state:RefreshState={status:'failed',head:'b'.repeat(40),graphCommit:'a'.repeat(40),startedAt:1,error:'Error: Codebase Memory budget exhausted'};
 assert.match(graphCommitNotice(state,'b'.repeat(40),'a'.repeat(40)),/graph aaaaaaaaaa, HEAD bbbbbbbbbb.*budget exhausted.*older commit/s);
 assert.match(graphCommitNotice({...state,status:'refreshed'},'b'.repeat(40),'b'.repeat(40)),/current at commit bbbbbbbbbb/);
});

test('graph tool names and the project argument are in the brief for every CLI',()=>{
 const status={status:'ready' as const,workspace:join(tmpdir(),'w'),executable:'x'};
 for(const [cli,name] of [['claude',`mcp__${CODEBASE_MEMORY_SERVER}__search_graph`],['codex',`mcp__${CODEBASE_MEMORY_SERVER}__search_graph`],['copilot',`${CODEBASE_MEMORY_SERVER}-search_graph`]] as const){
  assert.equal(codebaseMemoryToolName(cli,'search_graph'),name);
  const brief=codebaseMemoryGuidance(status,'factory-worktree-1',true,cli);
  assert.ok(brief.includes(name),cli);assert.match(brief,/pass project "factory-worktree-1" in every graph call/);
  assert.ok(isCodebaseMemoryGraphTool(name),'the name in the brief is the name the hook counts');
 }
});

test('usage: a ready graph that read source and was never called is unused; summed per role',()=>{
 const unused={graphCalls:0,shellReads:9,nativeReads:5,graphToShellRatio:0,graphReady:true};
 const used={graphCalls:2,shellReads:1,nativeReads:0,graphToShellRatio:2,graphReady:true,graphRejected:1};
 assert.equal(graphUnused(unused),true);assert.equal(graphUnused(used),false);assert.equal(graphUnused({...unused,graphReady:false}),false);
 const total=sumCodebaseMemoryUsage([unused,used,{...unused,graphReady:false}])!;
 assert.deepEqual([total.readyRuns,total.unusedRuns,total.graphRejected],[2,1,1]);
 const nested=sumCodebaseMemoryUsage([total,unused])!;assert.deepEqual([nested.readyRuns,nested.unusedRuns],[3,2]);
 assert.equal(graphUseNote({workers:4,ready:4,unused:4,graphCalls:0,rejected:0}).warning,true);
 assert.equal(graphUseNote({workers:4,ready:4,unused:3,graphCalls:2,rejected:0}).warning,false);
 assert.equal(graphUseNote({workers:2,ready:2,unused:2,graphCalls:0,rejected:0}).warning,false,'two workers are not a pattern');
});

test('the PostToolUse hook of every CLI returns at once after a commit while a detached, lease-guarded runner refreshes the graph',async t=>{
 const f=fixture(t,1500);
 const guard=join(f.directory,'mvp-guard');mkdirSync(guard);
 const policy=join(guard,'policy.json');
 writeFileSync(policy,JSON.stringify({version:1,invocation:'refresh-e2e',mode:'change',cwd:f.workspace,snapshot:{directory:f.root},allowedPaths:null,refreshCodebaseMemory:true,
  codebaseMemory:{server:CODEBASE_MEMORY_SERVER,project:f.project,workspace:f.workspace,executable:process.execPath,cache:f.memory.cache,runtime:f.memory.runtime,providerArgs:['--bound']}}));
 const cli=fileURLToPath(new URL('../src/mvp-hook-cli.ts',import.meta.url));
 const settle=async()=>{
  for(let waited=0;waited<20_000;waited+=100){
   if(readRefreshState(f.directory)?.status!=='running')return;
   await new Promise(accept=>setTimeout(accept,100));
  }
 };
 writeFileSync(join(f.directory,'codebase-memory-head'),f.head());
 for(const provider of ['claude','codex','copilot'] as const){
  const head=f.commit('work '+provider);
  const command='git commit -m "work"';
  const input=provider==='copilot'?{toolName:'bash',toolArgs:JSON.stringify({command}),cwd:f.workspace}
   :{hook_event_name:'PostToolUse',tool_name:'Bash',tool_input:{command},cwd:f.workspace};
  const started=Date.now();
  const run=launchFixtureSync(process.execPath,[cli,provider,policy,...(provider==='copilot'?['PostToolUse']:[])],{input:JSON.stringify(input),cwd:f.workspace,
   env:{...process.env,CBM_CACHE_DIR:f.memory.cache,CBM_RUNTIME_DIR:f.memory.runtime}});
  assert.equal(run.status,0,run.diagnostic);
  assert.ok(Date.now()-started<1400,provider+' hook returned before the 1.5 s index could finish');
  const answer=JSON.parse(run.stdout),context=provider==='copilot'?answer.additionalContext:answer.hookSpecificOutput.additionalContext;
  assert.match(context,new RegExp(`older commit: graph \\w{10}, HEAD ${head.slice(0,10)}`));
  assert.equal(readRefreshState(f.directory)?.status,'running',provider);
  await settle();
  const done=readRefreshState(f.directory)!;
  assert.equal(done.status,'refreshed',JSON.stringify(done));assert.equal(done.graphCommit,head);
  assert.equal(existsSync(join(f.directory,'codebase-memory-index-lease.json')),false,'no lease is left after '+provider);
 }
 assert.equal(existsSync(join(f.directory,'codebase-memory-index.json')),false,'the refresh never wrote the startup receipt');
});

test('a graph lease lock another hook holds for a moment delays the refresh instead of skipping it (Windows CI #71)',async t=>{
 const f=fixture(t);environment(f,t);
 writeFileSync(join(f.directory,'codebase-memory-head'),f.head());
 const second=f.commit('work');
 let busy=2;
 const state=await runCommitRefresh(f.directory,'invocation-1',f.memory,DEFAULT_CODEBASE_MEMORY_LIMITS,async(...args)=>{
  if(busy-->0)return {indexed:false,reason:'the graph lease lock is busy'};
  return indexInvocationCodebaseMemory(...args);
 },4242);
 assert.equal(state.status,'refreshed',JSON.stringify(state));assert.equal(state.graphCommit,second);
});

test('doctor warns when three or more recent workers had a ready graph and made no graph call, naming the projects and roles (#82)',t=>{
 const state=mkdtempSync(join(tmpdir(),'hf-cbm-unused-'));t.after(()=>rmSync(state,{recursive:true,force:true}));
 const worker=(id:string,workspace:string,role:string,usage:Record<string,unknown>)=>{
  const directory=join(state,'invocations',id);mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'codebase-memory.json'),JSON.stringify({status:'ready',workspace}));
  writeFileSync(join(directory,'result.json'),JSON.stringify({id,codebaseMemoryRole:role,codebaseMemoryUsage:{graphCalls:0,shellReads:0,nativeReads:0,graphToShellRatio:null,graphReady:true,...usage}}));
 };
 // Seven workers read source without a graph call; one read nothing at all (the shape of the #82 report, which said ok).
 for(let index=0;index<7;index++)worker('u'+index,index<4?'C:\\work\\docs-site':'/srv/api',index%2?'Developer':'Verifier',{shellReads:2});
 worker('quiet','C:\\work\\docs-site','Orchestrator',{});
 const none=graphUseNote(recentGraphUse(state)!);
 assert.equal(none.warning,true);
 assert.match(none.note,/8 recent workers had a ready graph; 7 read source without one graph call \(0 graph calls in total\)/);
 assert.match(none.note,/docs-site \(Verifier\)/);assert.match(none.note,/api \(Developer\)/);assert.match(none.note,/docs-site \(Orchestrator\)/);
 worker('u0','C:\\work\\docs-site','Verifier',{shellReads:2,graphCalls:1});
 const used=graphUseNote(recentGraphUse(state)!);
 assert.equal(used.warning,false);
 assert.equal(graphUseNote({workers:2,ready:2,unused:2,graphCalls:0,rejected:0}).warning,false,'two workers are not a pattern');
});

test('doctor names the registered project of goal workers, whose graph workspace is always a worktree called work (review of #82)',t=>{
 const state=mkdtempSync(join(tmpdir(),'hf-cbm-projects-'));t.after(()=>rmSync(state,{recursive:true,force:true}));
 const store=new FactoryStore(join(state,'factory.sqlite'));
 let intake:string;
 try{
  store.registerProject({id:'docs-site',repo:join(state,'repos','docs-site'),target:'main',checks:[]});
  intake=store.createIntake('docs-site','Fix the docs').id;
 }finally{store.close();}
 // The shape Temporal goal workers leave: native/<intake>/artifacts/<run>/<assignment>/<role>, the workspace under <state>/worktrees.
 const worker=(assignment:string,role:string)=>{
  const directory=join(state,'native',intake,'artifacts','temporal-1',assignment,role);mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:assignment+'-'+role,cwd:join(state,'worktrees',assignment,'work')}));
  writeFileSync(join(directory,'codebase-memory.json'),JSON.stringify({status:'ready',workspace:join(state,'worktrees',assignment,'work')}));
  writeFileSync(join(directory,'result.json'),JSON.stringify({id:assignment+'-'+role,codebaseMemoryRole:role,
   codebaseMemoryUsage:{graphCalls:0,shellReads:3,nativeReads:0,graphToShellRatio:null,graphReady:true}}));
 };
 worker('0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0','developer');worker('0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0','verifier');
 worker('1f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0','developer');
 const report=recentGraphUse(state)!;
 assert.equal(report.ready,3);
 assert.deepEqual(report.readyWorkers?.sort(),['docs-site (developer) x2','docs-site (verifier)']);
 assert.doesNotMatch(graphUseNote(report).note,/\bwork \(/);
});
