import './require-harness.ts';
import {testModel} from '../src/test-model.ts';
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
import {runClaudeWorker} from '../src/claude-worker.ts';
import {captureInstructions} from '../src/engineering-skills.ts';
import {CostLedger,budgetStatus,costBanners,costLedgerFile,parseCostBudgets,readCostPolicy,type CostScope} from '../src/cost-budget.ts';
import {ProviderUsage} from '../src/provider-usage.ts';
import {CodexRoleEvents} from '../src/codex-role-events.ts';
import {parseBackendLayer} from '../src/backend-config.ts';
import {costBindingFile,costInvocationId,invocationCost,invocationSpendReport,workerUsage} from '../src/invocation-cost.ts';
import type {Invocation} from '../src/herdr.ts';
import {loadProject} from '../src/project.ts';
import {FactoryStore} from '../src/store.ts';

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
 writeFileSync(costBindingFile(invocation),JSON.stringify(admission!.binding));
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
 assert.match(held.reason!,/100.*0.*unknown/i);
 assert.equal(starts,0);
 assert.match(costBanners(ledger,state,at)[0]??'',/Goal goal is held.*unknown/);
 config(500);
 assert.equal(start().admitted,false);
 assert.equal(admit('third').admitted,false);
 assert.equal(ledger.recheckHolds(state,'goal').length,2);
 assert.equal(start().admitted,true);
 assert.equal(starts,1);
 const status=JSON.parse(JSON.stringify(budgetStatus(ledger,state,[{scope,policy:policy()}],at))) as ReturnType<typeof budgetStatus>;
 assert.equal(status.goals[0]?.spend.tokens,100);
 assert.equal(status.goals[0]?.tickets[0]?.repairs[0]?.spend.tokens,100);
 assert.equal(status.projects[0]?.spend.unknown,2);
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
});
