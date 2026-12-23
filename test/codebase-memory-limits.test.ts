import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {EventEmitter} from 'node:events';
import type {spawn} from 'node:child_process';
import {test,type TestContext} from 'node:test';
import {admitIndexedCodebaseMemory,codebaseMemoryGuidance,codebaseMemoryProjectId,codebaseMemoryProviderArgs,inspectCodebaseMemoryGraphs,
 observeCodebaseMemoryProject,pruneCodebaseMemoryGraphs,refreshCodebaseMemoryIndex,retireCodebaseMemoryProject} from '../src/memory/codebase-memory.ts';
import {DEFAULT_CODEBASE_MEMORY_LIMITS,parseCodebaseMemoryLimits,resolveCodebaseMemoryLimits,killTree,runWithProgress,startupIndexBudgetMs,storedGraphCount} from '../src/memory/codebase-memory-limits.ts';
import {resolveCodebaseMemoryLimits as resolved} from '../src/memory/codebase-memory-limits.ts';

const scratch=(t:TestContext)=>{const root=mkdtempSync(join(tmpdir(),'hf-cbm-limits-'));t.after(()=>rmSync(root,{recursive:true,force:true}));return root;};
const envelope=(value:unknown)=>({stdout:JSON.stringify({content:[{type:'text',text:JSON.stringify(value)}]})});
const fast={...DEFAULT_CODEBASE_MEMORY_LIMITS,attempts:3};

test('a slow call that keeps printing is not cut off, a silent one is stopped at the stall limit',async()=>{
 const progressing=`let n=0;const t=setInterval(()=>{console.log('tick');if(++n===8){clearInterval(t);console.log('{}');}},100);`;
 const started=Date.now();
 const result=await runWithProgress(process.execPath,['-e',progressing],{stallMs:400,ceilingMs:20_000,pollMs:50});
 assert.ok(Date.now()-started>=700,'ran longer than the stall limit');assert.match(result.stdout,/tick/);
 await assert.rejects(runWithProgress(process.execPath,['-e','setInterval(()=>{},1000)'],{stallMs:400,ceilingMs:20_000,pollMs:50}),/no progress for/);
});

test('cache file activity counts as progress and the ceiling still stops a call that never ends',async t=>{
 const cache=scratch(t);
 const writer=`const {writeFileSync}=require('node:fs');let n=0;const t=setInterval(()=>{writeFileSync(${JSON.stringify(join(cache,'a.db'))},'x'.repeat(++n));if(n===8){clearInterval(t);}},100);setTimeout(()=>{},1200);`;
 await runWithProgress(process.execPath,['-e',writer],{stallMs:400,ceilingMs:20_000,cacheDir:cache,pollMs:50});
 await assert.rejects(runWithProgress(process.execPath,['-e','setInterval(()=>{console.log(1)},50)'],{stallMs:5000,ceilingMs:500,pollMs:50}),/ceiling/);
});

test('the stall limit grows with the stored graphs and the limits are configurable and validated',async t=>{
 const root=scratch(t),cache=join(root,'cache');mkdirSync(cache);
 for(let i=0;i<40;i++)writeFileSync(join(cache,`g${i}.db`),'');
 assert.equal(storedGraphCount(cache),40);
 const seen:Record<string,unknown>[]=[];
 await observeCodebaseMemoryProject('cbm',join(root,'work'),{CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:join(root,'rt')},async(_exe,_args,options)=>{seen.push(options!);return envelope({projects:[]});});
 assert.equal(seen[0]!.stallMs,(60+40)*1000);assert.equal(seen[0]!.ceilingMs,30*60_000);
 assert.deepEqual(parseCodebaseMemoryLimits({stallSeconds:120,attempts:2}),{stallSeconds:120,attempts:2});
 assert.throws(()=>parseCodebaseMemoryLimits({stallSeconds:0}),/stallSeconds/);
 assert.throws(()=>parseCodebaseMemoryLimits({attempts:1.5}),/attempts/);
 assert.throws(()=>parseCodebaseMemoryLimits({timeout:5}),/not a setting/);
 const local=join(root,'local'),config=join(root,'config.json');mkdirSync(local);writeFileSync(config,JSON.stringify({codebaseMemoryLimits:{stallSeconds:90}}));
 const previous=process.env.CRUCIBLE_CONFIG;process.env.CRUCIBLE_CONFIG=config;
 try{assert.equal(resolved(local).stallSeconds,90);assert.equal(resolveCodebaseMemoryLimits(local).ceilingMinutes,30);}
 finally{if(previous===undefined)delete process.env.CRUCIBLE_CONFIG;else process.env.CRUCIBLE_CONFIG=previous;}
});

test('a failed existing-graph check is retried and only then reported',async t=>{
 const root=scratch(t),workspace=join(root,'work'),env={CBM_CACHE_DIR:join(root,'c'),CBM_RUNTIME_DIR:join(root,'r')};
 let calls=0;
 const flaky=async()=>{if(++calls<3)throw Error('Command failed: list_projects');return envelope({projects:[]});};
 assert.equal((await observeCodebaseMemoryProject('cbm',workspace,env,flaky,undefined,fast,1)).status,'absent');assert.equal(calls,3);
 calls=0;
 await assert.rejects(observeCodebaseMemoryProject('cbm',workspace,env,async()=>{calls++;throw Error('stalled');},undefined,{...fast,attempts:2},1),/stalled/);
 assert.equal(calls,2);
});

test('retirement lists a large cache across pages and deletes the graph with scaled limits',async t=>{
 const root=scratch(t),workspace=join(root,'work'),project=codebaseMemoryProjectId(workspace),env={CBM_CACHE_DIR:join(root,'c'),CBM_RUNTIME_DIR:join(root,'r')};
 mkdirSync(env.CBM_CACHE_DIR);for(let i=0;i<120;i++)writeFileSync(join(env.CBM_CACHE_DIR,`p${i}.db`),'');
 const stored=[...Array.from({length:1100},(_,i)=>({name:'other-'+i,root_path:join(root,'other',String(i))})),{name:project,root_path:workspace}];
 const stalls:number[]=[];let deleted:string|undefined;
 const outcome=await retireCodebaseMemoryProject('cbm',workspace,env,async(_exe,args,options)=>{
  stalls.push(Number(options!.stallMs));
  if(args[3]==='delete_project'){deleted=JSON.parse(args[4]!).project;return envelope({status:'deleted'});}
  return envelope({projects:stored.slice(Number(args[9]),Number(args[9])+500)});
 });
 assert.equal(outcome,'deleted');assert.equal(deleted,project);
 assert.ok(stalls.every(stall=>stall>=(60+120)*1000),'a listing of a large cache is not held to 15 s');
});

test('orphaned Factory graphs are pruned, user graphs and live worktrees are never touched',async t=>{
 const root=scratch(t),state=join(root,'state'),env={CBM_CACHE_DIR:join(root,'c'),CBM_RUNTIME_DIR:join(root,'r')};
 const live=join(state,'worktrees','live','work'),gone=join(state,'worktrees','gone','work'),outside=join(root,'elsewhere','work'),userPath=join(state,'worktrees','mine');
 mkdirSync(live,{recursive:true});mkdirSync(env.CBM_CACHE_DIR);writeFileSync(join(env.CBM_CACHE_DIR,codebaseMemoryProjectId(gone)+'.db'),'x'.repeat(2048));
 const stored=[{name:codebaseMemoryProjectId(live),root_path:live},{name:codebaseMemoryProjectId(gone),root_path:gone},
  {name:codebaseMemoryProjectId(outside),root_path:outside},{name:'my-own-graph',root_path:gone},{name:codebaseMemoryProjectId(userPath),root_path:resolve(userPath)+'-renamed'}];
 const removed:string[]=[];
 const run=async(_exe:string,args:string[])=>{
  if(args[3]==='delete_project'){removed.push(JSON.parse(args[4]!).project);return envelope({status:'deleted'});}
  return envelope({projects:stored});
 };
 const report=await inspectCodebaseMemoryGraphs('cbm',[state],env,run);
 assert.equal(report.total,5);assert.deepEqual(report.orphans.map(item=>item.name),[codebaseMemoryProjectId(gone)]);assert.equal(report.orphanBytes,2048);
 assert.deepEqual(removed,[],'inspection never deletes');
 const result=await pruneCodebaseMemoryGraphs('cbm',[state],env,run);
 assert.deepEqual(result.deleted,[codebaseMemoryProjectId(gone)]);assert.deepEqual(removed,[codebaseMemoryProjectId(gone)]);
});

test('the index call is capped by the caller budget and a failed index withdraws the tools for every backend',async()=>{
 const seen:Record<string,unknown>[]=[];
 const result=await refreshCodebaseMemoryIndex('cbm',resolve('work'),{},5000,async(_exe,_args,options)=>{seen.push(options!);throw Error('stalled');});
 assert.equal(result.status,'failed');assert.equal(seen[0]!.ceilingMs,5000);
 const ready={status:'ready' as const,version:'0.12.1',executable:'cbm',workspace:resolve('work')};
 for(const cli of ['claude','codex','copilot'] as const){
  const args=codebaseMemoryProviderArgs(cli,ready.workspace,ready.executable);assert.ok(args.length>0);
  const admitted=admitIndexedCodebaseMemory(cli,ready,{indexed:false,reason:'Command failed: list_projects'},args);
  assert.equal(admitted.memory.status,'degraded');assert.deepEqual(admitted.providerArgs,[]);
  const brief=codebaseMemoryGuidance(admitted.memory);
  assert.match(brief,/unavailable in this session; do not call them/);assert.doesNotMatch(brief,/search_graph/);
  assert.equal(admitIndexedCodebaseMemory(cli,ready,{indexed:true},args).providerArgs,args);
 }
});

test('the startup index is bounded by a quarter of the role\'s remaining deadline',()=>{
 const now=1_000_000;
 assert.equal(startupIndexBudgetMs(30*60_000,now+20*60_000,now),5*60_000);
 assert.equal(startupIndexBudgetMs(60_000,now+20*60_000,now),60_000,'the configured ceiling still applies');
 assert.equal(startupIndexBudgetMs(30*60_000,null,now),5*60_000,'no deadline (a verifier role, whose window lives in the workflow) gets a modest ceiling');
 assert.equal(startupIndexBudgetMs(60_000,null,now),60_000,'a smaller configured ceiling still applies without a deadline');
 assert.equal(startupIndexBudgetMs(30*60_000,now-5,now),1,'a passed deadline leaves no time');
});

test('on Windows the tree is stopped with taskkill.exe and a failed or missing taskkill falls back to a direct kill',async()=>{
 const make=(behavior:'ok'|'fail'|'error'|'throw')=>{
  const calls:{exe:string;args:string[]}[]=[];
  const launch=((exe:string,args:string[])=>{
   calls.push({exe,args});
   if(behavior==='throw')throw Object.assign(Error('spawn taskkill.exe ENOENT'),{code:'ENOENT'});
   const emitter=new EventEmitter();
   setImmediate(()=>behavior==='error'?emitter.emit('error',Error('ENOENT')):emitter.emit('close',behavior==='ok'?0:1));
   return emitter;
  }) as unknown as typeof spawn;
  return {calls,launch};
 };
 for(const behavior of ['ok','fail','error','throw'] as const){
  const {calls,launch}=make(behavior);const kills:string[]=[];
  await killTree(4242,{kill:signal=>{kills.push(String(signal));return true;}},'win32',launch);
  assert.equal(calls[0]!.exe,'taskkill.exe');assert.deepEqual(calls[0]!.args,['/PID','4242','/T','/F']);
  assert.deepEqual(kills,behavior==='ok'?[]:['SIGKILL'],behavior);
 }
 const kills:string[]=[];
 await killTree(4242,{kill:signal=>{kills.push(String(signal));return true;}},'linux');
 assert.deepEqual(kills,['SIGKILL']);
});

test('a failed graph check does not retry once the refresh budget is spent',async t=>{
 const root=scratch(t);let calls=0,remaining=2000;
 await assert.rejects(observeCodebaseMemoryProject('cbm',join(root,'work'),{CBM_CACHE_DIR:join(root,'c'),CBM_RUNTIME_DIR:join(root,'r')},async()=>{
  calls++;remaining=0;throw Error('stalled');
 },()=>{if(remaining<=0)throw Error('Codebase Memory budget exhausted');return remaining;},fast,1),/budget exhausted/);
 assert.equal(calls,1);
});
