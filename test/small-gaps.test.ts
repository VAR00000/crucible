// Small gaps around holds, starts and budgets (#1273, and comments of #1276).
import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {CostLedger,costLedgerFile,normalizedCostState} from '../src/checks/cost-budget.ts';
import {goalView,type GoalFacts} from '../src/dashboard/dashboard-model.ts';
import {clearInvocationCost,costHeldWorkflows,invocationCost} from '../src/runtime/invocation-cost.ts';
import type {Invocation} from '../src/agents/herdr.ts';
import {FactoryStore} from '../src/store.ts';
import {dashboardBanner} from '../src/superagent/watch-events.ts';
import {validateIntakeReply} from '../src/work/planning.ts';

const stateFolder=(t:TestContext)=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-small-gaps-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  return state;
};

test('a missing price is a budget warning, which never waits for the owner (#1273)',()=>{
  const line='Cost budget [2026-12-27/abc123] Goal 11111111-1111-1111-1111-111111111111 budget has no price for claude-new-5.5, so its dollar limit counts only priced usage. '+
    'Add costBudgets.prices for the model or set a token limit.';
  const {key,event}=dashboardBanner(line);
  assert.equal(key,'cost-budget:2026-12-27/abc123');
  assert.equal(event.warningKey,key);
  assert.match(event.reason,/has no price for claude-new-5\.5, so its dollar limit counts only priced usage\.$/);
});

test('a refusal for a left-out field shows the whole form to return (#1273)',()=>{
  assert.throws(()=>validateIntakeReply({message:'Done.'},false),
    /needs a message, retained notes and readiness.*\{"message":.*"notes":.*"ready":/);
  assert.throws(()=>validateIntakeReply({message:'Done.',notes:'n',ready:true},false),
    /needs an outcome, acceptance and dependencies.*"brief":\{"outcome":.*"acceptance":\[.*"dependencies":\[\]/);
});

const facts:GoalFacts={id:'g',project:'p',projectName:'p',title:'Reports',target:'main',pending:false,noWork:false,turns:[],tickets:[],outcomes:[],admitted:false};

test('cancelled work says the reason given, and a start that no command finished says who goes on (#1273)',()=>{
  const at='2026-12-27T10:00:00.000Z';
  assert.match(goalView({...facts,withdrawn:{at,by:'owner',why:'We buy it instead.'}}).headline??'',/Nothing was built\. The reason given: We buy it instead\./);
  const cancelled=goalView({...facts,admitted:true,status:'RUNNING',outcomes:[{key:'a',title:'Export',dependencies:[],events:[],repairs:[],cancelled:true,
    cancellation:{at,by:'owner',why:'We buy it instead'}}]});
  assert.match(cancelled.outcomes[0]!.headline??'',/Nothing was merged\. The reason given: We buy it instead\./);
  const waiting=goalView({...facts,ready:true,starting:true,deliveryStartUnissued:true});
  assert.match(waiting.next??'',/Crucible starts the plan by itself, 5 minutes after it was asked/);
});

test('a failed run says why (#1276)',async t=>{
  const source=`export const Connection={lazy:()=>({ensureConnected:async()=>{},withDeadline:async(_d,read)=>read(),close:async()=>{}})};
    export class Client {constructor({namespace}){this.workflow={options:{namespace},getHandle:workflowId=>({
      describe:async()=>({workflowId,runId:'run',status:{name:'FAILED'},type:'invocationProof',taskQueue:'q',startTime:new Date(),memo:{assignmentFingerprint:'f'},raw:{}}),
      result:async()=>{if(globalThis.lostConnection)throw Object.assign(Error('Failed to get history'),{cause:Error('14 UNAVAILABLE: connection dropped')});throw Object.assign(Error('Workflow execution failed'),{name:'WorkflowFailedError',cause:Object.assign(Error('Activity task failed'),{cause:Error('The target branch release is gone.')})});},
    })};}}`;
  const moduleUrl=new URL('../src/work/temporal-assignment-status.ts?failed-run',import.meta.url).href;
  const hooks=registerHooks({resolve(specifier,context,next){
    if(context.parentURL===moduleUrl&&specifier==='@temporalio/client')
      return {url:'data:text/javascript,'+encodeURIComponent('export * from '+JSON.stringify(next(specifier,context).url)+';'+source),shortCircuit:true};
    return next(specifier,context);
  }});
  t.after(()=>hooks.deregister());
  const {inspectTemporalGoalReports}=await import(moduleUrl) as typeof import('../src/work/temporal-assignment-status.ts');
  const store={intake:()=>({temporalAdmission:{runId:'run',workflowId:'goal',namespace:'default',taskQueue:'q',fingerprint:'f',routeAttempt:'a'}}),
    project:()=>({repo:tmpdir()}),temporalRouteForIntake:()=>({attempt:'a'})} as unknown as FactoryStore;
  const report=await inspectTemporalGoalReports(store,'g','127.0.0.1:1','dashboard');
  assert.equal(report.failure,'The target branch release is gone.');
  assert.equal(goalView({...facts,admitted:true,status:'FAILED',failure:report.failure}).reason,'The run failed: The target branch release is gone.');
  const world=globalThis as {lostConnection?:boolean};
  world.lostConnection=true;
  t.after(()=>{delete world.lostConnection;});
  await assert.rejects(inspectTemporalGoalReports(store,'g','127.0.0.1:1','dashboard'),/Failed to get history/);
});

test('limits that the owner removes end the recorded budget stop (#1276)',t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-small-gaps-')),previous=process.env.CRUCIBLE_CONFIG;
  process.env.CRUCIBLE_CONFIG=join(state,'global.json');
  const store=new FactoryStore(join(state,'factory.sqlite')),ledger=new CostLedger(costLedgerFile(state));
  // Windows removes a folder only once the databases in it are closed.
  t.after(()=>{
    if(previous===undefined)delete process.env.CRUCIBLE_CONFIG;else process.env.CRUCIBLE_CONFIG=previous;
    ledger.close();store.close();
    rmSync(state,{recursive:true,force:true});
  });
  const project={id:'sample',repo:state,target:'main',checks:[]};
  store.registerProject(project);
  const intake=store.createIntake(project.id,'Measure usage'),workflowId=`factory-intake-${intake.id}-1`;
  store.updateIntake(intake.id,intake.revision,{temporalAdmission:{workflowId,revision:intake.revision,namespace:'fixture',taskQueue:'fixture',
    workflowType:'goalWorkflow',fingerprint:'fixture'}});
  mkdirSync(join(state,'invocation'));
  const invocation={id:randomUUID(),directory:join(state,'invocation'),agent:{role:'developer',name:'Fixture'}} as unknown as Invocation;
  writeFileSync(process.env.CRUCIBLE_CONFIG,JSON.stringify({costBudgets:{goal:{tokens:1}}}));
  const admit=()=>invocationCost(store,{workflowId,runId:'run'},invocation,'claude')!;
  assert.equal(admit().admitted,true);
  const {binding}=admit();
  ledger.observe(binding.id,[{input:100,output:1,cached:0,cacheCreation:0}],{goal:{tokens:1}});
  clearInvocationCost(state,invocation);
  assert.equal(admit().admitted,false);
  assert.equal(ledger.holds(normalizedCostState(state)).length,1);
  writeFileSync(process.env.CRUCIBLE_CONFIG,'{}');
  assert.equal(admit().admitted,true);
  assert.deepEqual(ledger.holds(normalizedCostState(state)),[]);
});

test('only a budget wait that stops the next ticket too lets other requests pass a goal (#1276)',t=>{
  const state=stateFolder(t),identity=normalizedCostState(state),ledger=new CostLedger(costLedgerFile(state));
  const day='2026-12-27T10:00:00.000Z';
  const hold=(goal:string,role:'developer'|'verifier',policy:object)=>{
    const scope={state:identity,project:goal,repository:goal,goal,role},wake={workflowId:goal+'/outcome/a',runId:'r',invocationId:'i'};
    ledger.admit(goal+'-spent',scope,'claude',policy,day);
    ledger.observe(goal+'-spent',[{input:900,output:1,cached:0,cacheCreation:0}],policy,day);
    assert.equal(ledger.admit(goal,scope,'claude',policy,day,true,wake).admitted,false);
  };
  hold('whole','verifier',{goal:{tokens:10}});
  hold('developer','developer',{goal:{tokens:100_000},roleShares:{developer:0.001}});
  hold('verifier','verifier',{goal:{tokens:100_000},roleShares:{verifier:0.001}});
  hold('daily','developer',{projectDay:{tokens:10}});
  ledger.close();
  const next=(at:string)=>costHeldWorkflows(state,true,at).map(workflow=>workflow.split('/')[0]).sort();
  assert.deepEqual(next(day),['daily','developer','whole']);
  assert.deepEqual(next('2026-12-28T10:00:00.000Z'),['developer','whole'],'yesterday’s daily budget holds no new ticket');
  assert.equal(costHeldWorkflows(state).length,4);
});
