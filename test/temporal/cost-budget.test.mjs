import '../require-harness.ts';
import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {CostLedger,costLedgerFile,normalizedCostState} from '../../src/checks/cost-budget.ts';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {invocationSpendReport} from '../../src/runtime/invocation-cost.ts';
import {FactoryStore} from '../../src/store.ts';
import {requestTemporalRecheck} from '../../src/work/temporal-assignment-status.ts';
import {temporalFixtureCli} from '../../src/platform/temporal-fixture-path.ts';
import {clearCostHold,executeInvocation} from '../../src/temporal/activities.mjs';
import {assignmentFingerprint} from '../../src/temporal/assignment-client.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();

test('the Temporal scheduler starts a blocked invocation only after a raised budget is rechecked',{timeout:60_000},async t=>{
 if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
 const state=mkdtempSync(join(tmpdir(),'crucible-cost-temporal-')),repo=join(state,'repo'),taskQueue=randomUUID();
 mkdirSync(repo);
 await new GitDelivery().command(repo,'init','-b','main');
 const configFile=join(repo,'crucible.json'),globalFile=join(state,'config.json');
 const changeBudget=tokens=>writeFileSync(configFile,JSON.stringify({costBudgets:{goal:{tokens}}}));
 changeBudget(10);
 writeFileSync(globalFile,JSON.stringify({version:1}));
 for(const [name,value] of Object.entries({
  HERDR_TEMPORAL_FACTORY_STATE:state,CRUCIBLE_CONFIG:globalFile,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(state,'machine'),
 })){
  const previous=process.env[name];
  process.env[name]=value;
  t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
 }
 const store=new FactoryStore(join(state,'factory.sqlite')),ledger=new CostLedger(costLedgerFile(state));
 t.after(()=>{store.close();ledger.close();});
 const project={id:'fixture',repo,target:'main',checks:[],configFile},projectKey=normalizedCostState(repo);
 store.registerProject(project);
 assert.deepEqual(store.fenceDrainedRepository(repo,taskQueue),[]);
 assert.deepEqual(store.selectTemporalRoute(repo,taskQueue),[]);
 const brief={outcome:'Verify the fixture',acceptance:['The fixture is verified'],dependencies:[]};
 const intake=store.createIntake(project.id,brief.outcome,{project,brief});
 const scope={state:normalizedCostState(state),project:project.id,repository:projectKey,goal:intake.id,role:'developer'};
 const policy={goal:{tokens:10}};
 ledger.admit('previous',scope,'codex',policy);
 ledger.observe('previous',[{input:8,output:2,cached:0}],policy);

 let starts=0,dispatch=0;
 t.mock.method(HerdrAdapter.prototype,'launch',async (invocation,beforeStart)=>{
  mkdirSync(invocation.directory,{recursive:true});
  await beforeStart();
  starts++;
  return {id:invocation.id,address:'fixture',directory:invocation.directory};
 });
 t.mock.method(HerdrAdapter.prototype,'observe',async ()=>({state:'completed',exitCode:0}));
 const server=await startTemporal(),connection=await NativeConnection.connect({address:server.address});
 t.after(()=>connection.close());
 const client=new Client({connection:server.connection,namespace:server.namespace});
 const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,...await factoryWorkflows(),activities:{
  executeInvocation,clearCostHold,stopInvocation:()=>{},
  acquireDispatchSlot:()=>{dispatch++;return {admitted:true};},releaseDispatchSlot:()=>{dispatch--;},
 }});
 const invocation={id:randomUUID(),directory:join(state,'verifier'),cwd:repo,executable:process.execPath,args:[],
  agent:{role:'verifier',name:'Verifier'},backend:{cli:'codex',model:testModel.modelId,reasoning:'low'}};
 const args=[invocation],fingerprint=assignmentFingerprint(args);
 const admission={revision:intake.revision,address:server.address,namespace:server.namespace,taskQueue,workflowType:'invocationProof',fingerprint};
 const retained=store.recordTemporalAdmission(intake.id,admission);
 assert.ok(store.claimTemporalStart(intake.id,retained.workflowId));
 await worker.runUntil(async ()=>{
  const handle=await client.workflow.start('invocationProof',{workflowId:retained.workflowId,taskQueue,args,memo:{assignmentFingerprint:fingerprint}});
  store.recordTemporalAdmission(intake.id,admission,handle.firstExecutionRunId);
  try{
   for(let attempt=0;attempt<200&&(!ledger.holds(scope.state,intake.id).length||dispatch!==0);attempt++)await delay(50);
   assert.equal(dispatch,0);
   assert.equal(starts,0);
   const report=JSON.parse(JSON.stringify(invocationSpendReport(state,store)));
   assert.equal(report.goals[0].holds.length,1);
   assert.equal(report.goals[0].budgets[0].state,'held');
   changeBudget(20);
   assert.equal(starts,0);
   assert.equal((await requestTemporalRecheck(store,intake.id,server.address)).status,'recheck-requested');
   const result=await server.connection.withDeadline(Date.now()+10_000,()=>handle.result());
   assert.equal(result.exitCode,0);
   assert.equal(starts,1);
   assert.deepEqual(ledger.holds(scope.state,intake.id),[]);
  }finally{await handle.cancel().catch(()=>{});}
 });
});
