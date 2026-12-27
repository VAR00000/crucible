import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import childProcess,{execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {closeSync,mkdirSync,mkdtempSync,openSync,rmSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {runClaudeWorker} from '../src/agents/claude-worker.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {CostLedger,budgetStatus,bundledPrice,costBanners,costLedgerFile,normalizedCostState,parseCostBudgets,priceSources,readCostLedger,readCostPolicy,recommendCostBudgets,unpricedRoles,type CostPolicy,type CostScope} from '../src/checks/cost-budget.ts';
import {ProviderUsage} from '../src/agents/provider-usage.ts';
import {CodexRoleEvents} from '../src/agents/codex-role-events.ts';
import {parseBackendLayer} from '../src/agents/backend-config.ts';
import {costBindingFile,costInvocationId,invocationCost,recordHostedDeveloper,invocationSpendReport,planningBudgetLine,workerUsage} from '../src/runtime/invocation-cost.ts';
import type {Invocation} from '../src/agents/herdr.ts';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';
import {copilotIntakeCommand} from '../src/agents/copilot.ts';
import {canonicalPath} from '../src/platform/path-identity.ts';

test('unlimited invocation admission and worker dispatch leave SQLite alone and usage is recorded',async t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-unlimited-cost-'));
 const store=new FactoryStore(join(state,'factory.sqlite'));
 t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
 for(const [name,value] of Object.entries({CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:state,CRUCIBLE_CONFIG:join(state,'global.json'),
  CLAUDE_CONFIG_DIR:join(state,'claude-home'),FAKE_CLAUDE_SCENARIO:'complete',FAKE_CLAUDE_ARGS:join(state,'args.json')})){
  const previous=process.env[name];process.env[name]=value;
  t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
 }
 execFileSync('git',['init','-b','main'],{cwd:state,stdio:'ignore'});
 const project={id:'sample',repo:state,target:'main',checks:[]};
 store.registerProject(project);
 const intake=store.createIntake(project.id,'Measure usage');
 const workflowId=`factory-intake-${intake.id}-1`;
 store.updateIntake(intake.id,intake.revision,{temporalAdmission:{workflowId,revision:intake.revision,
  namespace:'fixture',taskQueue:'fixture',workflowType:'goalWorkflow',fingerprint:'fixture'}});
 const directory=join(state,'invocation');
 mkdirSync(directory);
 const fake=fileURLToPath(new URL('./fixtures/fake-claude.mjs',import.meta.url));
 const invocation:Invocation={id:randomUUID(),directory,cwd:state,executable:process.execPath,
  args:[fake,'--model','claude-haiku-5-5','--effort','low','--permission-mode','bypassPermissions'],
  backend:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'},stdin:'ROLE PROMPT',instructions:captureInstructions(state),
  agent:{role:'developer',name:'Fixture'},mvpMode:'change'};
 const sql=t.mock.method(DatabaseSync.prototype,'exec');
 const admission=invocationCost(store,{workflowId,runId:'fixture'},invocation,'claude');
 assert.equal(admission?.admitted,true);
 assert.deepEqual(sql.mock.calls,[]);
 // The workflow says why a run started. A run built from a retry later is a new one.
 const purposeOf=(run:Partial<Invocation>)=>{
  const {recovery,pass}=invocationCost(store,{workflowId,runId:'fixture'},{...invocation,...run},'claude')!.binding.scope!;
  return {recovery,pass};
 };
 assert.deepEqual(purposeOf({purpose:{run:invocation.id,recovery:true,pass:2}}),{recovery:true,pass:2});
 assert.deepEqual(purposeOf({purpose:{run:'an earlier run',recovery:true}}),{recovery:undefined,pass:undefined});
 writeFileSync(costBindingFile(invocation),JSON.stringify(admission!.binding));
 // A hosted Developer has the same binding, but nobody reports its tokens: its run shows as unknown, not as nothing (#1251).
 const cloud={...invocation,id:randomUUID(),directory:join(state,'cloud')};
 mkdirSync(cloud.directory);
 const hosted=invocationCost(store,{workflowId,runId:'fixture'},cloud,'codex')!;
 writeFileSync(costBindingFile(cloud),JSON.stringify(hosted.binding));
 recordHostedDeveloper(cloud,'codex');
 const ledger=new CostLedger(costLedgerFile(state));
 try{
  const rows=ledger.usagePage(hosted.binding.scope!.state,{}).rows;
  assert.deepEqual(rows.map(row=>[row.role,row.provider,row.model,row.usageStatus,row.tokens,row.running]),[['developer','codex','Codex cloud','unknown',null,false]]);
 }finally{ledger.close();}
 rmSync(costLedgerFile(state));
 sql.mock.resetCalls();
 const meter=workerUsage(invocation)!;
 const spawn=childProcess.spawn;
 const dispatch=t.mock.method(childProcess,'spawn',(...args:Parameters<typeof spawn>)=>{
  assert.deepEqual(sql.mock.calls.map(call=>call.arguments[0]),[],'SQLite was written before provider dispatch');
  assert.equal(args[0],process.execPath);
  assert.equal(args[1]?.[0],fake);
  return spawn(...args);
 });
 syncBuiltinESMExports();
 const stdout=openSync(join(directory,'stdout.log'),'w'),stderr=openSync(join(directory,'stderr.log'),'w');
 try{
  await runClaudeWorker(invocation,stdout,stderr,(name,value)=>{
   if(name==='model-selection')meter.selection(value);
  },{usage:meter.usage});
 }finally{
  dispatch.mock.restore();
  syncBuiltinESMExports();
  closeSync(stdout);
  closeSync(stderr);
 }
 assert.equal(dispatch.mock.callCount(),1);
 meter.finish();
 assert.equal(invocationSpendReport(state,store).goals.find(goal=>goal.goal===intake.id)?.spend.tokens,10);
});

test('provider token samples preserve reported counts, deduplicate snapshots, and expose missing usage',()=>{
 const codex=new ProviderUsage('codex'),events=new CodexRoleEvents('thread',()=>{},false,undefined,codex);
 events.accept({method:'thread/tokenUsage/updated',params:{threadId:'thread',turnId:'turn',
  tokenUsage:{last:{inputTokens:10,cachedInputTokens:3,outputTokens:4},total:{inputTokens:100,cachedInputTokens:30,outputTokens:40}}}});
 events.accept({method:'thread/tokenUsage/updated',params:{threadId:'thread',turnId:'turn',
  tokenUsage:{last:{inputTokens:12,cachedInputTokens:4,outputTokens:5},total:{inputTokens:112,cachedInputTokens:34,outputTokens:45}}}});
 assert.deepEqual(codex.samples(),[{input:112,output:45,cached:34}]);
 const copilot=new ProviderUsage('copilot');
 const event={apiCallId:'call',inputTokens:10,cacheReadTokens:3,outputTokens:4,model:'fixture-model'};
 copilot.copilot(event);copilot.copilot(event);
 assert.deepEqual(copilot.samples(),[{input:10,output:4,cached:3,model:'fixture-model'}]);
 const claude=new ProviderUsage('claude');
 claude.claude({type:'stream_event',event:{type:'message_start',message:{id:'message',model:'fixture-model',
  usage:{input_tokens:10,cache_creation_input_tokens:2,cache_read_input_tokens:3,output_tokens:1}}}},0);
 claude.claude({type:'stream_event',event:{type:'message_delta',usage:{output_tokens:4}}},0);
 assert.deepEqual(claude.samples(),[{input:10,output:4,cached:3,cacheCreation:2,model:'fixture-model'}]);
 claude.claude({type:'result',usage:{input_tokens:10,cache_creation_input_tokens:2,cache_read_input_tokens:3,output_tokens:4}},0);
 assert.deepEqual(claude.samples(),[{input:10,output:4,cached:3,cacheCreation:2}]);
 assert.deepEqual(new ProviderUsage('codex').samples(),[]);
});

test('budget validation explains invalid limits, shares and prices',()=>{
 assert.throws(()=>loadProject('crucible.json',JSON.stringify({id:'sample',repo:'.',target:'main',checks:[],bootstrap:true,
  costBudgets:{goal:{tokens:0}}})),/goal.tokens must be a positive integer/);
 assert.equal(parseBackendLayer({version:1,costBudgets:{machineDay:{tokens:100}}},'global').costBudgets?.machineDay?.tokens,100);
 assert.equal(parseBackendLayer({version:1,costBudgets:{machineDay:{usd:1}}},'global').costBudgets?.machineDay?.usd,1);
 assert.throws(()=>parseCostBudgets({machineDay:{tokens:10}},'project'),/machineDay/);
 assert.throws(()=>parseCostBudgets({roleShares:{verifier:1.5}},'global'),/roleShares.verifier/);
 assert.throws(()=>parseCostBudgets({prices:{codex:{model:{input:-1,output:1,cached:1}}}},'global'),/prices.codex.model.input/);
});

test('SQLite admission warns once, holds before dispatch, and rechecks from edited config',t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-cost-'));
 const file=join(state,'crucible.json');
 const ledger=new CostLedger(join(state,'spend.sqlite'));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const at='2026-12-08T12:00:00Z';
 const scope:CostScope={state,project:'sample',repository:'sample',goal:'goal',ticket:'ticket',role:'verifier',repair:1};
 const config=(tokens:number)=>writeFileSync(file,JSON.stringify({costBudgets:{goal:{tokens},projectDay:{tokens:200},roleShares:{verifier:0.4}}}));
 config(250);
 const policy=()=>readCostPolicy(file,join(state,'config.json'));
 const admit=(id:string)=>ledger.admit(id,scope,'codex',policy(),at);
 assert.equal(admit('unreported').admitted,true);
 assert.equal(admit('one').admitted,true);
 ledger.observe('one',[{input:60,output:20,cached:5}],policy(),at);
 assert.equal(ledger.notices(state,at).length,1);
 assert.match(costBanners(ledger,state,at)[0]??'',/verifier budget reached 80%/);
 ledger.observe('one',[{input:60,output:20,cached:5}],policy(),at);
 assert.equal(ledger.notices(state,at).length,1);
 ledger.observe('one',[{input:80,output:20,cached:5}],policy(),at);
 let starts=0;
 const start=()=>{const decision=admit('two');if(decision.admitted)starts++;return decision;};
 const held=start();
 assert.equal(held.admitted,false);
 assert.match(held.reason!,/100 tokens recorded, 0 tokens left \(2 invocations still in flight\)/);
 assert.doesNotMatch(held.reason!,/unknown/,'an admitted run that has not reported yet is not unknown usage');
 assert.equal(starts,0);
 assert.match(costBanners(ledger,state,at)[0]??'',/Goal goal is held.*still in flight/);
 config(500);
 assert.equal(start().admitted,false);
 assert.equal(admit('third').admitted,false);
 assert.equal(ledger.recheckHolds(state,'goal').length,2);
 assert.equal(start().admitted,true);
 assert.equal(starts,1);
 const status=JSON.parse(JSON.stringify(budgetStatus(ledger,state,[{scope,policy:policy()}],at))) as ReturnType<typeof budgetStatus>;
 assert.equal(status.goals[0]?.spend.tokens,100);
 assert.equal(status.goals[0]?.tickets[0]?.repairs[0]?.spend.tokens,100);
 assert.equal(status.projects[0]?.spend.unknown,0);
 assert.equal(status.projects[0]?.spend.inFlight,3,'unreported, one and two are admitted and still running');
 assert.equal(status.goals[0]?.budgets.find(budget=>budget.role==='verifier')?.state,'open');
 assert.equal(ledger.notices(state,'2026-12-09T00:00:00Z').length,0);
});

test('machine budgets share reported spend across states and reset the day without resetting goal spend',t=>{
 const root=mkdtempSync(join(tmpdir(),'crucible-cost-machine-'));
 const path=join(root,'spend.sqlite'),first=new CostLedger(path),second=new CostLedger(path);
 t.after(()=>{first.close();second.close();rmSync(root,{recursive:true,force:true});});
 const today='2026-12-08T23:59:59Z',tomorrow='2026-12-09T00:00:00Z';
 const developer:CostScope={state:'first',project:'sample',repository:'sample',goal:'goal',role:'developer'};
 const verifier:CostScope={state:'second',project:'other',repository:'other',goal:'goal',role:'verifier'};
 const policy=parseCostBudgets({goal:{tokens:200},projectDay:{tokens:70},machineDay:{tokens:100,usd:0.0001},
  prices:{codex:{'example-model':{input:1,output:2,cached:0}}}},'global');
 assert.equal(first.admit('one',developer,'codex',policy,today).admitted,true);
 first.observe('one',[{input:60,output:40,cached:30}],policy,today,'example-model','low');
 const [row]=first.goalRows(developer.state,developer.goal);
 assert.equal(row?.model,'example-model');
 assert.equal(row?.effort,'low');
 assert.equal(first.notices(developer.state,today).length,2);
 assert.equal(second.notices(verifier.state,today).length,1);
 assert.equal(second.admit('two',verifier,'codex',policy,today).admitted,false);
 assert.equal(second.admit('three',verifier,'codex',policy,tomorrow).admitted,true);
 const report=JSON.parse(JSON.stringify(budgetStatus(first,developer.state,[{scope:developer,policy}],tomorrow)));
 assert.equal(report.machine.budget.state,'open');
 assert.equal(report.projects[0].spend.tokens,0);
 assert.equal(report.goals[0].spend.tokens,100);
 assert.equal(second.goalRows(verifier.state,verifier.goal)[0]?.usage,'unknown');
});

test('Claude usage missing cache creation contributes known spend and marks both totals partly unknown',t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-partial-cost-'));
 const ledger=new CostLedger(join(state,'spend.sqlite'));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const scope:CostScope={state,project:'sample',repository:'sample',goal:'goal',role:'orchestrator'};
 const policy={goal:{tokens:10,usd:0.00001},prices:{claude:{'fixture-model':{input:1,output:1,cached:1,cacheCreation:2}}}};
 ledger.admit('first',scope,'claude',policy);
 ledger.observe('first',[{input:6,output:3,cached:1,model:'fixture-model'}],policy);
 const spend=budgetStatus(ledger,state,[{scope,policy}]).goals[0]!.spend;
 assert.deepEqual([spend.tokens,spend.usd,spend.unknown,spend.unknownCost],[10,0.00001,1,1]);
 assert.match(JSON.stringify(spend),/"partly unknown"/);
 assert.match(ledger.admit('next',scope,'claude',policy).reason!,/partly unknown usage.*partly unknown cost/);
});


test('a dollar goal limit warns and holds Claude workers from their reported token usage (#765)',t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-claude-cost-'));
 const ledger=new CostLedger(join(state,'spend.sqlite'));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const scope:CostScope={state,project:'sample',repository:'sample',goal:'goal',ticket:'ticket',role:'developer'};
 const policy={goal:{usd:0.1}};
 const at='2026-12-10T12:00:00Z';
 // Claude Code print mode reports token usage and the model, but no cost under a subscription.
 let samples:ReturnType<ProviderUsage['samples']>=[];
 const usage=new ProviderUsage('claude',value=>{samples=value;});
 usage.claude({type:'result',total_cost_usd:undefined,usage:{input_tokens:20_000,output_tokens:20_000,
  cache_read_input_tokens:400_000,cache_creation_input_tokens:20_000},
  modelUsage:{'claude-haiku-5-5':{inputTokens:20_000,outputTokens:20_000,cacheReadInputTokens:400_000,cacheCreationInputTokens:20_000}}},1);
 assert.equal(ledger.admit('first',scope,'claude',policy,at).admitted,true);
 ledger.observe('first',samples,policy,at,undefined,undefined,'claude');
 const spend=budgetStatus(ledger,state,[{scope,policy}],at).goals[0]!.spend;
 // 20k input at 0.5, 20k output at 2.5, 400k cache reads at 0.05 and 20k cache writes at 0.625 USD per million tokens.
 assert.equal(Number(spend.usd.toFixed(6)),0.0925);
 assert.deepEqual([spend.costStatus,spend.unknownCost,spend.unpriced],['complete',0,0]);
 assert.match(costBanners(ledger,state,at).join(' '),/Goal goal budget reached 80% of its limit/);
 assert.equal(ledger.admit('second',scope,'claude',policy,at).admitted,true);
 ledger.observe('second',[{input:10_000,output:10_000,cached:0,cacheCreation:0,model:'claude-haiku-5-5-20261101'}],policy,at);
 const held=ledger.admit('third',scope,'claude',policy,at);
 assert.equal(held.admitted,false);
 assert.match(held.reason!,/Goal goal budget reached its limit\. USD 0\.1225 estimated, USD 0 left/);
});

test('a Claude result with several models prices each model from its own breakdown (#765)',()=>{
 let samples:ReturnType<ProviderUsage['samples']>=[];
 const usage=new ProviderUsage('claude',value=>{samples=value;});
 // The top-level totals cover the main loop only; the breakdown adds a Haiku background call.
 usage.claude({type:'result',usage:{input_tokens:100,output_tokens:50,cache_read_input_tokens:1000,cache_creation_input_tokens:10},
  modelUsage:{'claude-sonnet-5-5':{inputTokens:100,outputTokens:50,cacheReadInputTokens:1000,cacheCreationInputTokens:10},
   'claude-haiku-5-5':{inputTokens:40,outputTokens:20,cacheReadInputTokens:0,cacheCreationInputTokens:0}}},1);
 assert.deepEqual(samples.map(sample=>[sample.model,sample.input,sample.output]),[['claude-sonnet-5-5',100,50],['claude-haiku-5-5',40,20]]);
 usage.claude({type:'result',usage:{input_tokens:100,output_tokens:50,cache_read_input_tokens:1000,cache_creation_input_tokens:10},
  modelUsage:{'claude-sonnet-5-5':{inputTokens:100,outputTokens:50},'claude-haiku-5-5':{inputTokens:40,outputTokens:20}}},2);
 assert.equal(samples.find(sample=>sample.input===100&&sample.model!=='claude-sonnet-5-5')?.model,'unknown',
  'an incomplete breakdown keeps the totals');
});

const claudeResult=(usage:number[],models:Record<string,number[]>)=>({type:'result',
 usage:{input_tokens:usage[0],output_tokens:usage[1],cache_read_input_tokens:usage[2],cache_creation_input_tokens:usage[3]},
 modelUsage:claudeModels(models)});
const claudeModels=(models:Record<string,number[]>)=>Object.fromEntries(Object.entries(models).map(([model,[input,output,cached,created]])=>
 [model,{inputTokens:input,outputTokens:output,cacheReadInputTokens:cached,cacheCreationInputTokens:created}]));
const claudeMessage=(id:string,input:number,parent:string|null=null)=>({type:'assistant',parent_tool_use_id:parent,
 message:{id,model:'claude-sonnet-5-6',usage:{input_tokens:input,output_tokens:1,cache_read_input_tokens:100,cache_creation_input_tokens:10}}});
const counts=(usage:ProviderUsage)=>usage.samples().map(({model,input,output,cached,cacheCreation})=>[model,input,output,cached,cacheCreation]);

test('every result of a Claude process counts, with its sub-agents (#1205)',()=>{
 const usage=new ProviderUsage('claude');
 usage.beginClaude(0);
 usage.claude(claudeResult([56,49008,4315332,187629],{'claude-sonnet-5-6':[56,49008,4315332,187629]}),0);
 // A background command ended after the final answer, so Claude Code ran one more turn.
 usage.claude(claudeMessage('late',4),0);
 assert.equal(counts(usage).length,2,'the turn after a result counts while it runs');
 usage.claude(claudeResult([4,2250,202140,2658],{'claude-sonnet-5-6':[60,51258,4517472,190287]}),0);
 assert.deepEqual(counts(usage),[['claude-sonnet-5-6',60,51258,4517472,190287]]);
 usage.claude(claudeMessage('late',4),0);
 assert.equal(counts(usage).length,1,'a message that a result covers is not counted again');
 const agents=new ProviderUsage('claude');
 agents.claude(claudeResult([54,44321,3431598,171588],{'claude-sonnet-5-6':[90,92779,5343644,542658]}),0);
 assert.deepEqual(counts(agents),[['claude-sonnet-5-6',90,92779,5343644,542658]]);
 const plain=new ProviderUsage('claude');
 plain.claude(claudeResult([10,5,100,1],{}),0);
 plain.claude(claudeResult([2,1,50,0],{}),0);
 assert.deepEqual(counts(plain),[[undefined,10,5,100,1],[undefined,2,1,50,0]],'without a breakdown the turns add up');
});

test('a resumed Claude process counts only its own usage, whether or not Claude Code restored the earlier totals (#1205)',()=>{
 const before=claudeModels({'claude-sonnet-5-6':[100,50,1000,10],'claude-haiku-5-5':[40,20,0,0]});
 const run=(models:Record<string,number[]>)=>{
  const usage=new ProviderUsage('claude');
  usage.beginClaude(1,before);
  usage.claude(claudeResult([7,3,1200,5],models),1);
  return counts(usage);
 };
 assert.deepEqual(run({'claude-sonnet-5-6':[107,53,2200,15],'claude-haiku-5-5':[40,20,0,0]}),[['claude-sonnet-5-6',7,3,1200,5]]);
 assert.deepEqual(run({'claude-sonnet-5-6':[7,3,1200,5]}),[['claude-sonnet-5-6',7,3,1200,5]]);
 // A retry that ends without an answer, such as a connection still down, used nothing.
 const failed=new ProviderUsage('claude');
 failed.beginClaude(1,before);
 failed.claude({type:'assistant',parent_tool_use_id:null,message:{id:'error',model:'<synthetic>',
  usage:{input_tokens:0,output_tokens:0,cache_read_input_tokens:0,cache_creation_input_tokens:0}}},1);
 assert.deepEqual(failed.samples(),[{}],'an error message of Claude Code itself is not usage of a model');
 failed.claude({...claudeResult([0,0,0,0],{}),modelUsage:before},1);
 assert.deepEqual(counts(failed),[['claude-sonnet-5-6',0,0,0,0],['claude-haiku-5-5',0,0,0,0]]);
});

test('a sub-agent message that a result does not cover yet still counts (#1206)',()=>{
 const background=(usage:ProviderUsage,tasks:string[])=>usage.claude({type:'system',subtype:'background_tasks_changed',tasks:tasks.map(task_id=>({task_id}))},0);
 const start=()=>{
  const usage=new ProviderUsage('claude');
  usage.beginClaude(0);
  background(usage,['agent']);
  usage.claude(claudeMessage('main',4),0);
  usage.claude(claudeMessage('done',5,'agent'),0);
  usage.claude(claudeMessage('running',6,'agent'),0);
  return usage;
 };
 const total=['claude-sonnet-5-6',9,20,200,20],running=['claude-sonnet-5-6',6,undefined,100,10];
 const usage=start();
 usage.claude(claudeResult([4,10,100,10],{'claude-sonnet-5-6':[9,20,200,20]}),0);
 const sorted=(value:ProviderUsage)=>counts(value).toSorted((a,b)=>Number(b[1])-Number(a[1]));
 assert.deepEqual(sorted(usage),[total,running]);
 usage.claude(claudeResult([0,0,0,0],{'claude-sonnet-5-6':[9,20,200,20]}),0);
 assert.deepEqual(sorted(usage),[total,running],'it stays while its sub-agent runs');
 background(usage,[]);
 usage.claude(claudeResult([2,1,100,0],{'claude-sonnet-5-6':[17,40,400,30]}),0);
 assert.deepEqual(counts(usage),[['claude-sonnet-5-6',17,40,400,30]],'a result without background work covers everything');
 const covered=start();
 covered.claude(claudeResult([4,10,100,10],{'claude-sonnet-5-6':[15,30,300,30]}),0);
 // The breakdown holds as much as was seen, perhaps with a call the stream never showed: nothing counts twice, but the output stays unknown.
 assert.deepEqual(sorted(covered),[['claude-sonnet-5-6',15,30,300,30],['claude-sonnet-5-6',0,undefined,0,0]]);
 const parallel=start();
 parallel.claude(claudeMessage('other',1,'quick'),0);
 parallel.claude(claudeResult([4,10,100,10],{'claude-sonnet-5-6':[10,30,300,30]}),0);
 assert.ok(counts(parallel).some(([,input])=>input===6),'the message of the running sub-agent is kept, not the newest one');
});

test('a turn that used nothing never warns about a missing price (#1206)',t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-offline-cost-'));
 const ledger=new CostLedger(join(state,'agent-spend.sqlite'));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const scope:CostScope={state,project:'sample',repository:'sample',goal:'goal',role:'developer'};
 const at='2026-12-10T12:00:00Z',policy={goal:{usd:1}};
 assert.equal(ledger.admit('offline',scope,'claude',policy,at).admitted,true);
 const usage=new ProviderUsage('claude',samples=>{ledger.observe('offline',samples,policy,at,undefined,undefined,'claude');});
 usage.beginClaude(0);
 usage.claude(claudeResult([0,0,0,0],{}),0);
 const spend=()=>budgetStatus(ledger,state,[{scope,policy}],at).goals[0]!.spend;
 assert.deepEqual([spend().unpriced,spend().costStatus,costBanners(ledger,state,at)],[0,'complete',[]]);
 usage.claude(claudeResult([1,0,0,0],{}),0);
 assert.equal(spend().unpriced,1);
 assert.match(costBanners(ledger,state,at).join(' '),/has no price/);
});

test('a Claude worker that is stopped keeps the usage it had shown until then (#1205)',t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-stopped-cost-'));
 const ledger=new CostLedger(join(state,'agent-spend.sqlite'));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const scope:CostScope={state,project:'sample',repository:'sample',goal:'goal',role:'developer'};
 const at='2026-12-10T12:00:00Z',start={scope,provider:'claude' as const,at};
 // Without a limit there is no admitted row; the first message creates it.
 const usage=new ProviderUsage('claude',(samples,pending)=>{if(!pending)ledger.observe('run',samples,{},at,undefined,undefined,'claude',start);});
 usage.beginClaude(0);
 usage.claude(claudeMessage('one',5),0);
 usage.claude(claudeMessage('one',5),0);
 usage.claude(claudeMessage('two',6,'agent'),0);
 const spend=()=>budgetStatus(ledger,state,[{scope,policy:{}}],at).goals[0]!.spend;
 assert.deepEqual([spend().tokens,spend().usageStatus,spend().inFlight],[231,'complete',1]);
 ledger.finishInvocation('run');
 assert.deepEqual([spend().tokens,spend().usageStatus,spend().costStatus,spend().inFlight],[231,'partly unknown','partly unknown',0],
  'the output of its last messages was never reported');
});

test('Claude prices cover dated, long-context and alias model names, and setup can recommend dollar limits',()=>{
 const roles=[{backend:'claude' as const,model:'sonnet'},{backend:'claude' as const,model:'claude-opus-5-5[1m]'},
  {backend:'claude' as const,model:'claude-haiku-4-5-20251001'}];
 assert.deepEqual(unpricedRoles(roles,undefined),[]);
 for(const model of ['claude-opus-5-6','claude-sonnet-5-6','opus','sonnet'])assert.ok(bundledPrice('claude',model),model);
 assert.deepEqual(recommendCostBudgets(roles,undefined),{goal:{usd:3},projectDay:{usd:10}});
 const unknown={backend:'claude' as const,model:'claude-unreleased-9'};
 assert.deepEqual(unpricedRoles([...roles,unknown],undefined),[unknown]);
 assert.equal(recommendCostBudgets([...roles,unknown],undefined),undefined);
 assert.deepEqual(unpricedRoles([unknown],{claude:{'claude-unreleased-9':{input:1,output:2,cached:0}}}),[]);
});

test('Copilot is priced at its own AI Credit rates, including its Claude models, and Codex covers its catalog (#781)',()=>{
 const copilot=(model:string)=>({backend:'copilot' as const,model});
 // Copilot reports dotted IDs; display names with spaces resolve too.
 assert.deepEqual(unpricedRoles([copilot('claude-opus-5.6'),copilot('claude-opus-5.5'),copilot('Claude Sonnet 5.6'),copilot('Claude Sonnet 5.5'),copilot('gpt-6.2-astra'),
  copilot('gemini-4-neon')],undefined),[]);
 // GitHub does not offer GPT-6.3 Astra in Copilot, so it has no Copilot price; Codex prices it at the OpenAI rate.
 assert.deepEqual(unpricedRoles([copilot('gpt-6.3-astra')],undefined),[copilot('gpt-6.3-astra')]);
 assert.deepEqual(unpricedRoles([{backend:'codex' as const,model:'gpt-6.3-astra'},{backend:'codex' as const,model:'gpt-6.1-terra'}],undefined),[]);
 assert.deepEqual(recommendCostBudgets([copilot('claude-opus-5.5')],undefined),{goal:{usd:3},projectDay:{usd:10}});
 assert.deepEqual(priceSources([copilot('claude-opus-5.5'),{backend:'claude' as const,model:'opus'},copilot('unknown-1')],{claude:{opus:{input:1,output:2,cached:0}}}),
  ['GitHub Copilot AI Credit rates','configured prices']);
});

test('a dollar limit warns once a day about usage it cannot price instead of treating it as free',t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-unpriced-cost-'));
 const ledger=new CostLedger(join(state,'spend.sqlite'));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const scope:CostScope={state,project:'sample',repository:'sample',goal:'goal',role:'developer'};
 const at='2026-12-10T12:00:00Z';
 for(const policy of [{goal:{tokens:1_000_000}},{goal:{usd:2}}]){
  // A running invocation has no usage yet; that is not unpriced usage.
  assert.equal(ledger.admit('pending-'+Object.keys(policy.goal)[0],scope,'claude',policy,at).admitted,true);
 }
 assert.deepEqual(ledger.notices(state,at),[]);
 const tokenPolicy={goal:{tokens:1_000_000}};
 ledger.observe('pending-tokens',[{input:5,output:5,cached:0,cacheCreation:0,model:'claude-unreleased-9'}],tokenPolicy,at);
 assert.deepEqual(ledger.notices(state,at),[],'a token limit counts the usage');
 const policy={goal:{usd:2}};
 ledger.observe('pending-usd',[{input:5,output:5,cached:0,cacheCreation:0,model:'claude-unreleased-9'}],policy,at);
 ledger.observe('pending-usd',[{input:9,output:9,cached:0,cacheCreation:0,model:'claude-unreleased-9'},
  {input:1,output:1,cached:0,cacheCreation:0,model:'claude-unreleased-10'}],policy,at);
 assert.equal(ledger.admit('next',scope,'claude',policy,at).admitted,true);
 const banners=costBanners(ledger,state,at);
 assert.equal(banners.length,1);
 assert.match(banners[0]!,/Goal goal budget has no price for claude-unreleased-9, claude-unreleased-10, so its dollar limit counts only priced usage\. Add costBudgets\.prices/);
 const spend=budgetStatus(ledger,state,[{scope,policy}],at).goals[0]!.spend;
 assert.deepEqual([spend.unpriced,spend.unpricedModels],[2,['claude-unreleased-9','claude-unreleased-10']]);
});

test('worker readmission waits for the owner and keeps spending on the same invocation',async t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-follow-up-cost-'));
 for(const [name,value] of Object.entries({
  CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:state,CRUCIBLE_CONFIG:join(state,'global.json'),
 })){
  const previous=process.env[name];process.env[name]=value;
  t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
 }
 const ledger=new CostLedger(costLedgerFile(state));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const projectFile=join(state,'crucible.json');
 const policy=(tokens:number)=>({goal:{tokens}});
 writeFileSync(projectFile,JSON.stringify({costBudgets:policy(10)}));
 const spec:Invocation={id:'fixture',directory:state,cwd:state,executable:process.execPath,args:[],
  backend:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'}};
 const id=costInvocationId(spec),scope:CostScope={state,project:'sample',repository:'sample',goal:'goal',role:'developer'};
 ledger.admit(id,scope,'claude',policy(10));
 writeFileSync(costBindingFile(spec),JSON.stringify({id,state,projectFile}));
 const cost=workerUsage(spec)!;
 cost.usage.claude({type:'result',usage:{input_tokens:7,output_tokens:2,cache_read_input_tokens:0,cache_creation_input_tokens:1}},0);
 const lifetime=new AbortController();
 t.after(()=>lifetime.abort());
 const waiting=cost.followUp(lifetime.signal);
 assert.ok(waiting,'the second provider turn is held at 100%');
 assert.equal(ledger.holds(state,'goal').length,1);
 assert.equal(ledger.usagePage(state,undefined).rows[0]?.running,false,'the wait is not agent time');
 writeFileSync(projectFile,JSON.stringify({costBudgets:policy(30)}));
 assert.equal(ledger.holds(state,'goal')[0]?.recheck,0);
 ledger.recheckHolds(state,'goal');
 await waiting;
 assert.deepEqual(ledger.holds(state,'goal'),[]);
 cost.usage.claude({type:'result',usage:{input_tokens:4,output_tokens:1,cache_read_input_tokens:0,cache_creation_input_tokens:0}},1);
 const spend=budgetStatus(ledger,state,[{scope,policy:policy(30)}]).goals[0]!.spend;
 assert.deepEqual([spend.tokens,spend.usageStatus],[15,'complete']);
 assert.equal(ledger.goalRows(state,'goal').length,1);
});

test('worker follow-ups split usage at UTC midnight and enforce the new daily limit',async t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-midnight-cost-'));
 t.mock.method(Date.prototype,'toISOString',()=> '2026-12-08T23:59:59.000Z');
 for(const [name,value] of Object.entries({
  CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:state,CRUCIBLE_CONFIG:join(state,'global.json'),
 })){
  const previous=process.env[name];process.env[name]=value;
  t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
 }
 const ledger=new CostLedger(costLedgerFile(state));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const projectFile=join(state,'crucible.json'),policy={projectDay:{tokens:10}};
 writeFileSync(projectFile,JSON.stringify({costBudgets:policy}));
 const spec:Invocation={id:'fixture',directory:state,cwd:state,executable:process.execPath,args:[],
  backend:{cli:'codex',model:testModel.modelId,reasoning:'low'}};
 const id=costInvocationId(spec),scope:CostScope={state,project:'sample',repository:'sample',goal:'goal',role:'developer'};
 ledger.admit(id,scope,'codex',policy);
 writeFileSync(costBindingFile(spec),JSON.stringify({id,state,projectFile}));
 const cost=workerUsage(spec)!;
 const report=(turnId:string,inputTokens:number,outputTokens:number)=>cost.usage.codex({threadId:'fixture',turnId,
  tokenUsage:{total:{inputTokens,outputTokens,cachedInputTokens:0}}});
 cost.usage.beginCodex();
 cost.usage.bindCodex('fixture','first');
 report('first',8,2);
 t.mock.restoreAll();
 t.mock.method(Date.prototype,'toISOString',()=> '2026-12-09T00:00:01.000Z');
 assert.equal(cost.followUp(),undefined);
 cost.pause();
 assert.ok(ledger.usagePage(state,undefined).rows.at(-1)?.finishedAt,'a provider wait is not agent time');
 assert.equal(cost.followUp(),undefined);
 assert.equal(ledger.usagePage(state,undefined).rows.at(-1)?.finishedAt,undefined,'the next turn is');
 cost.usage.beginCodex();
 cost.usage.bindCodex('fixture','second');
 report('second',15,5);
 assert.equal(budgetStatus(ledger,state,[{scope,policy}]).projects[0]?.spend.tokens,10);
 assert.equal(ledger.dailyRows('2026-12-08').length,1);
 assert.equal(ledger.goalRows(state,'goal').length,2);
 const controller=new AbortController();
 const waiting=cost.followUp(controller.signal);
 assert.ok(waiting,'a third turn must wait at the new day’s limit');
 controller.abort();
 await assert.rejects(waiting,{name:'AbortError'});
 cost.finish();
 writeFileSync(projectFile,'{}');
 cost.pause();
 assert.equal(cost.followUp(),undefined);
 assert.equal(ledger.usagePage(state,undefined).rows.at(-1)?.finishedAt,undefined,'also without a limit');
});

test('a run that ends without reported usage counts as usage unknown, apart from runs still in flight (#795)',t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-unreported-cost-'));
 const ledger=new CostLedger(join(state,'spend.sqlite'));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const at='2026-12-08T12:00:00Z',policy={goal:{tokens:100}};
 const scope:CostScope={state,project:'sample',repository:'sample',goal:'goal',ticket:'ticket',role:'developer'};
 const spend=()=>budgetStatus(ledger,state,[{scope,policy}],at).goals[0]!.spend;
 for(const id of ['succeeded','failed','cancelled','running','reported'])assert.equal(ledger.admit(id,scope,'claude',policy,at).admitted,true);
 assert.deepEqual([spend().inFlight,spend().unreported,spend().unknown,spend().usageStatus],[5,0,0,'complete'],'admitted runs are only in flight');
 // The worker finishes every run, whatever its outcome, with the samples it saw.
 for(const id of ['succeeded','failed','cancelled'])ledger.observe(id,[],policy,at,undefined,undefined,'claude',undefined,true);
 ledger.observe('reported',[{input:10,output:5,cached:0,cacheCreation:0}],policy,at,undefined,undefined,'claude',undefined,true);
 const ended=spend();
 assert.equal(ended.inFlight,1,'only the running invocation is still in flight');
 assert.equal(ended.unreported,3);
 assert.equal(ended.unknown,3);
 assert.equal(ended.tokens,15);
 assert.equal(ended.usageStatus,'partly unknown');
 ledger.record('foreground',scope,'codex',policy,at,[],undefined,undefined,true);
 assert.equal(spend().unreported,4,'a foreground turn that ends without usage is unknown too');
 ledger.finish('running');
 assert.deepEqual([spend().inFlight,spend().unreported],[0,5]);
 // Rows from before the run state was recorded keep counting as unknown, as they did.
 // Close it before the test's cleanup: an open SQLite file cannot be removed on Windows.
 const legacy=join(state,'legacy.sqlite'),old=new CostLedger(legacy);
 old.admit('legacy',scope,'claude',policy,at);
 const db=new DatabaseSync(legacy);
 const document=JSON.parse(String(db.prepare('SELECT document FROM cost_usage').get()!.document));
 delete document.run;
 db.prepare('UPDATE cost_usage SET document=?').run(JSON.stringify(document));
 db.close();
 let legacySpend;
 try{legacySpend=budgetStatus(old,state,[{scope,policy}],at).goals[0]!.spend;}finally{old.close();}
 assert.deepEqual([legacySpend.inFlight,legacySpend.unknown],[0,1]);
 // A hold names both kinds separately.
 const tight={goal:{tokens:15}};
 const held=ledger.admit('next',scope,'claude',tight,at);
 assert.equal(held.admitted,false);
 assert.match(held.reason!,/5 invocations finished with usage unknown/);
 assert.doesNotMatch(held.reason!,/unknown usage across/,'runs without any usage are counted once');
 // A stopped worker, a hosted Developer or a run split at UTC midnight ends every row of its invocation.
 const next='2026-12-09T01:00:00Z';
 const other={...scope,goal:'other-goal'};
 assert.equal(ledger.admit('stopped',other,'claude',{},at).admitted,true);
 const split=ledger.readmit('stopped',{},next);
 assert.notEqual(split.id,'stopped','the new UTC day gets its own row');
 const later=()=>budgetStatus(ledger,state,[{scope,policy:{}}],next).machine.spend;
 assert.equal(later().inFlight,1);
 ledger.finishInvocation('stopped');
 assert.deepEqual([later().inFlight,later().unreported],[0,1]);
 // Resuming it admits it again, and its next usage keeps it running until its worker finishes.
 ledger.readmit('stopped',{},next);
 assert.equal(later().inFlight,1);
 ledger.observe(split.id,[{input:1,output:1,cached:0,cacheCreation:0}],{},next);
 assert.equal(later().inFlight,1);
 ledger.observe(split.id,[{input:1,output:1,cached:0,cacheCreation:0}],{},next,undefined,undefined,undefined,undefined,true);
 assert.equal(later().inFlight,0);
});

// #619: the Orchestrator plans within the goal budget, so its planning turn names the budget and the spend so far.
test('a planning turn names the goal budget, the spend so far and what to do when a plan probably exceeds it',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-planning-budget-')),store=new FactoryStore(join(root,'factory.sqlite'));
 const projectFile=join(root,'crucible.json'),config=process.env.CRUCIBLE_CONFIG;
 process.env.CRUCIBLE_CONFIG=join(root,'global.json');
 t.after(()=>{
  if(config===undefined)delete process.env.CRUCIBLE_CONFIG;else process.env.CRUCIBLE_CONFIG=config;
  store.close();rmSync(root,{recursive:true,force:true});
 });
 writeFileSync(projectFile,JSON.stringify({}));
 store.registerProject({id:'sample',repo:root,target:'main',checks:[],configFile:projectFile});
 const intake=store.createIntake('sample','Add an export');
 assert.equal(planningBudgetLine(store,intake),undefined,'no budget, no line');
 writeFileSync(projectFile,JSON.stringify({costBudgets:{goal:{tokens:2_000_000,usd:20},projectDay:{usd:50}}}));
 const scope={state:normalizedCostState(root),project:'sample',repository:canonicalPath(root),goal:intake.id,role:'orchestrator' as const};
 const ledger=new CostLedger(costLedgerFile(root));
 try{ledger.record(randomUUID(),scope,'claude',{},new Date().toISOString(),[{input:100_000,output:20_000,cached:0,cacheCreation:0,model:'claude-sonnet-5-5'}],undefined,undefined,true);}
 finally{ledger.close();}
 const line=planningBudgetLine(store,intake)!;
 assert.match(line,/^Cost budget: this goal may spend 2,000,000 tokens and USD 20; it has used 120,000 tokens and USD 0\.4 so far\./);
 assert.match(line,/This project may spend USD 50 per UTC day; USD 0\.4 used today\. Dollar amounts are estimated from tokens\./);
 assert.match(line,/Plan within what is left\. When the plan probably needs more, say so in your reply/);
 // A broken budget file never fails the planning turn; it only drops the line.
 writeFileSync(projectFile,'{"costBudgets":');
 assert.equal(planningBudgetLine(store,intake),undefined);
 writeFileSync(projectFile,JSON.stringify({costBudgets:{goal:{tokens:2_000_000,usd:20},projectDay:{usd:50}}}));
 // The planning turn of every backend carries it under "This turn".
 const turn=copilotIntakeCommand(intake,store.project('sample'),undefined,undefined,store).stdin!;
 assert.ok(turn.split('\n\nPinned methods:')[0]!.includes(line));
 // Another request of the project is named as what it is, so the planner does not compare this one with it (#156).
 assert.doesNotMatch(turn,/OTHER requests/);
 const other=store.createIntake('sample','Project: sample\n\nAdd square(x)');
 const beside=copilotIntakeCommand(intake,store.project('sample'),undefined,undefined,store).stdin!;
 assert.match(beside.split('\n\nPinned methods:')[0]!,/`projectGoals` lists the OTHER requests of this project, not this one\./);
 assert.match(beside,new RegExp(`"id": "${other.id}",\\s+"title": "Add square\\(x\\)"`));
 // A queued turn starts only once its budget has room again, so it does not tell the owner to raise a limit that they raised (#1121).
 writeFileSync(projectFile,JSON.stringify({costBudgets:{goal:{tokens:100_000}}}));
 assert.match(copilotIntakeCommand(intake,store.project('sample'),undefined,undefined,store).stdin!,/it has used 120,000 tokens so far\. These amounts are from when the request came in\..*do not report it as used up\./);
 assert.doesNotMatch(planningBudgetLine(store,intake)!,/when the request came in/,'a live chat reads the amounts as they are now');
});

// #1215: an amount that nobody reported is not an amount of zero.
test('the planning turn says unknown for a spend nobody reported, and zero only when nothing was spent',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-planning-unknown-')),store=new FactoryStore(join(root,'factory.sqlite'));
 const projectFile=join(root,'crucible.json'),config=process.env.CRUCIBLE_CONFIG;
 process.env.CRUCIBLE_CONFIG=join(root,'global.json');
 t.after(()=>{
  if(config===undefined)delete process.env.CRUCIBLE_CONFIG;else process.env.CRUCIBLE_CONFIG=config;
  store.close();rmSync(root,{recursive:true,force:true});
 });
 writeFileSync(projectFile,JSON.stringify({costBudgets:{goal:{tokens:2_000_000,usd:20}}}));
 store.registerProject({id:'sample',repo:root,target:'main',checks:[],configFile:projectFile});
 const intake=store.createIntake('sample','Add an export');
 const scope={state:normalizedCostState(root),project:'sample',repository:canonicalPath(root),goal:intake.id,role:'orchestrator' as const};
 const record=(usage:Parameters<CostLedger['record']>[5])=>{
  const ledger=new CostLedger(costLedgerFile(root));
  try{ledger.record(randomUUID(),scope,'claude',{},new Date().toISOString(),usage,undefined,undefined,true);}finally{ledger.close();}
 };
 assert.match(planningBudgetLine(store,intake)!,/it has used 0 tokens and USD 0 so far\./);
 record([]);
 assert.match(planningBudgetLine(store,intake)!,/it has used unknown tokens and unknown dollars so far\./);
 record([{input:100_000,output:20_000,cached:0,cacheCreation:0,model:'claude-sonnet-5-5'}]);
 assert.match(planningBudgetLine(store,intake)!,/it has used at least 120,000 tokens and at least USD 0\.4 so far\./);
});

test('a removed project takes the warnings of its own goals along, and its spend stays in the totals (#1093)',t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-removed-cost-'));
 const ledger=new CostLedger(join(state,'spend.sqlite'));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const at='2026-12-08T12:00:00Z',policy:CostPolicy={goal:{tokens:10},projectDay:{tokens:20}};
 for(const goal of ['removed-goal','other-goal']){
  const scope:CostScope={state,project:'shop',repository:'shop',goal,role:'developer'};
  ledger.admit(goal,scope,'claude',policy,at);
  ledger.observe(goal,[{input:7,output:2,cached:0,cacheCreation:0}],policy,at);
 }
 assert.equal(costBanners(ledger,state,at,['shop']).length,3);
 ledger.forgetGoals(state,['removed-goal']);
 const left=costBanners(ledger,state,at,['shop']);
 assert.equal(left.length,2,left.join('\n'));
 assert.match(left.join(' '),/Goal other-goal budget reached 80%/);
 assert.match(left.join(' '),/Project shop daily budget reached 80%/);
});

// Portal fault 427: a reader opened the new file between two of its tables, and the request it was starting stopped for good.
test('a ledger gets all its tables in one step, and one without them yet reads as nothing recorded',t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-new-ledger-')),previous=process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY;
 process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY=state;
 t.after(()=>{if(previous===undefined)delete process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY;else process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY=previous;rmSync(state,{recursive:true,force:true});});
 const path=costLedgerFile(state),half=new DatabaseSync(path);
 half.exec('CREATE TABLE cost_usage(id TEXT PRIMARY KEY, day TEXT NOT NULL, state TEXT NOT NULL, goal TEXT NOT NULL, document TEXT NOT NULL)');
 half.close();
 assert.equal(readCostLedger(state,ledger=>ledger.holds(state).length),undefined);
 const exec=DatabaseSync.prototype.exec,open:boolean[]=[];
 t.mock.method(DatabaseSync.prototype,'exec',function(this:DatabaseSync,sql:string){
  if(/CREATE TABLE/.test(sql))open.push(this.isTransaction||/BEGIN IMMEDIATE[^]*CREATE TABLE/.test(sql));
  return exec.call(this,sql);
 });
 new CostLedger(path).close();
 new FactoryStore(join(state,'factory.sqlite')).close();
 assert.deepEqual(open,[true,true],'the ledger and the store create their tables inside one transaction');
 assert.equal(readCostLedger(state,ledger=>ledger.holds(state).length),0);
});
