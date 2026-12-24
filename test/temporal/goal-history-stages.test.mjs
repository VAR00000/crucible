import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import {temporalFixtureCli} from '../../src/platform/temporal-fixture-path.ts';
import {finalReviewTestOptions,withWorkflowProgress} from './goal-history-progress.mjs';

test('current histories replay while running, waiting for the owner, in final review and after completion', finalReviewTestOptions, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const [{Client},{NativeConnection,Worker},{factoryWorkflows,service},{createFactoryWorker}]=await Promise.all([
    import('@temporalio/client'),import('@temporalio/worker'),import('./service.mjs'),import('../../src/temporal/create-worker.mjs'),
  ]);
  const server=await service(mkdtempSync(join(tmpdir(),'hf-review-replay-')));
  t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});
  t.after(()=>connection.close());
  const taskQueue=randomUUID(),workflows=await factoryWorkflows(),client=new Client({connection:server.connection, namespace: server.namespace});
  const authorGate=Promise.withResolvers(),aggregateGate=Promise.withResolvers();
  const entered=Promise.withResolvers(),reviewing=Promise.withResolvers();
  const base='a'.repeat(40),project={id:'fixture',repo:'repo',target:'main',checks:[]};
  const spec=id=>({id,cwd:'repo',directory:id,executable:'node',args:[]});
  const external={kind:'external',reason:'The owner report is missing.',resumeCondition:'The owner uploads the report.',evidence:['Report absent']};
  let reviewCount=0;
  const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue,...workflows,
    activities:{
      readGoalPlan:()=>['first','second'].map(key=>({key,effect:'change',dependencies:[]})),
      readGoalConcurrency:()=>1,acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
      prepareGoalOutcome:(_manifest,{key})=>[spec(key),[],{invocation:spec(key+'-verifier'),base,project,deliver:true,livePatches:livePatchIds}],
      acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
      executeInvocation:async invocation=>{
        if(invocation.id==='first'){entered.resolve();await authorGate.promise;}
        if(invocation.cwd==='aggregate'){reviewing.resolve();await aggregateGate.promise;}
        return {state:'completed',exitCode:0,directory:invocation.directory};
      },
      readDeliveryBase:()=>base,reviewCandidate:()=>({candidate:base}),preparePolicy:()=>({checks:[],policyHash:'fixture'}),
      readVerification:invocation=>{
        const held=invocation.id==='first-verifier';
        return {candidate:base,base,pass:!held,status:held?'unavailable':'passed',findings:[],evidence:[],directory:invocation.directory,
          ...(held?{ownerHold:{kind:'recheck',reason:'The owner report is missing.',resumeCondition:'The owner uploads the report.'}}:{})};
      },
      prepareAggregateGoalReview:(_manifest,_outcomes,_identity,_unpublished,_retained,id)=>
        ({invocation:{...spec(id),cwd:'aggregate'},candidate:base,target:base,fingerprint:id}),
      readAggregateGoalReview:(_manifest,prepared,directory)=>++reviewCount===1?{waiting:external}
        :{status:'passed',pass:true,repairable:false,candidate:base,fingerprint:prepared.fingerprint,directory,findings:[],evidence:['Checked the goal']},
    },
  });
  const histories=[];
  const record=async handle=>{
    const history=await handle.fetchHistory();
    assert.ok(!history.events.some(event=>event.markerRecordedEventAttributes?.details?.['patch-data']));
    histories.push({history,workflowId:handle.workflowId});
  };
  await worker.runUntil(async()=>{
    try{
      await withWorkflowProgress(server.connection,async({observe,until})=>{
        const handle=await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:'fixture',sha256:'fixture'}]});
        observe('goal started');
        const first=client.workflow.getHandle(taskQueue+'/outcome/first');
        await entered.promise;
        observe('author executing');
        assert.equal((await handle.describe()).status.name,'RUNNING');
        await record(handle);
        await record(first);
        authorGate.resolve();
        const needs=await until(async()=>{
          const report=await first.query('workflowReports');
          const stage=report.needs?`owner hold ${report.needs.id}`:report.events.at(-1)?.stage;
          if(stage)observe(`first ticket ${stage}`);
          return report.needs;
        });
        assert.equal(needs.kind,'recheck');
        await record(handle);
        await record(first);
        assert.equal((await first.executeUpdate('recheck')).status,'recheck-requested');
        observe('first ticket Re-check accepted');
        await reviewing.promise;
        observe('final reviewer executing');
        const {children}=await handle.query('activeWorkerViews');
        const reviewId=children.find(id=>id.startsWith(taskQueue+'/aggregate-verifier'));
        assert.ok(reviewId);
        const review=client.workflow.getHandle(reviewId);
        assert.equal((await review.describe()).status.name,'RUNNING');
        await record(handle);
        await record(review);
        aggregateGate.resolve();
        const hold=await until(async()=>(await handle.query('controlState')).aggregateHold);
        observe(`final review owner hold ${hold.id}`);
        assert.equal(hold.id,'H1');
        await record(handle);
        assert.equal((await handle.executeUpdate('recheck',{args:[{hold:hold.id}]})).status,'recheck-requested');
        observe('final review Re-check accepted');
        assert.equal((await handle.result()).aggregate.pass,true);
        await record(handle);
      });
    }finally{authorGate.resolve();aggregateGate.resolve();}
  });
  for(const {history,workflowId} of histories)await Worker.runReplayHistory(workflows,history,workflowId);
});
