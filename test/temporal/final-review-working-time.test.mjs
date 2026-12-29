import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Context} from '@temporalio/activity';
import {Client} from '@temporalio/client';
import {NativeConnection,Worker} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import {bundleFactoryWorkflows,service} from './service.mjs';

// The whole-goal review counts what the reviewer worked (#1137). Before, a 20-minute clock ran around it, so a machine that was off for longer or
// a usage limit that reset later asked the owner, although nobody had judged anything. Here that old clock is a few seconds, so the tests see that
// only a review from before the change still has it.
const oldClock='4 seconds',base='a'.repeat(40),candidate='b'.repeat(40);
const {code}=await bundleFactoryWorkflows();
assert.ok(code.includes("'20 minutes'")||code.includes('"20 minutes"'));
const bundle=code.replaceAll('20 minutes',oldClock);
/** The same workflows as they were before the change. */
const before=bundle.replace(/\(0,\s*[\w$]+\.patched\)\(['"]final-review-working-time['"]\)/,'false');
assert.notEqual(before,bundle);

const lost={state:'interrupted'},done={state:'completed',exitCode:0};
/** A worker that is gone: no heartbeat, so the server gives up on it after five seconds. */
const gone=async()=>{await delay(7000);return done;};
const waitsFor=async ms=>{
  for(const end=Date.now()+ms;Date.now()<end;){Context.current().heartbeat({});await delay(500,undefined,{signal:Context.current().cancellationSignal});}
  return done;
};

/** A goal of two tickets up to its whole-goal review. `review(n)` is what the n-th run of the reviewer does; undefined passes. */
async function goal(t,review,{workflows=bundle,recorded=true,wholeGoal=false,prepare}={}){
  const server=await service(mkdtempSync(join(tmpdir(),'hf-final-review-time-')));
  t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});
  t.after(()=>connection.close());
  const taskQueue=randomUUID(),client=new Client({connection:server.connection,namespace:server.namespace});
  const project={id:'fixture',repo:'repo',target:'main',checks:[]},reviewers=[],attempts=[],stopped=[],purposes=[];
  const spec=(id,cwd=id)=>({id,cwd,directory:id,executable:'node',args:[]});
  let prepared=0;
  const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,workflowBundle:{code:workflows},activities:{
    readGoalPlan:()=>[{key:'first',effect:'change',dependencies:[]},{key:'second',effect:'change',dependencies:['first']}],
    readGoalConcurrency:()=>1,acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
    prepareGoalOutcome:(_manifest,{key})=>[spec(key),[],{invocation:spec(key+'-verifier',key),base,project,deliver:true,...(recorded?{livePatches:livePatchIds}:{})}],
    acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
    executeInvocation:async invocation=>{
      if(invocation.finalReviewAttempt!=='single')return {...done,directory:invocation.directory};
      if(!reviewers.includes(invocation.id)){reviewers.push(invocation.id);purposes.push(invocation.purpose);}
      attempts.push([reviewers.length,Context.current().info.attempt]);
      return {...await review?.(reviewers.length,Context.current().info.attempt)??done,directory:invocation.directory};
    },
    stopInvocation:invocation=>{stopped.push(invocation.id);return 'stopped';},
    readDeliveryBase:()=>base,workUndoesItself:()=>false,
    // An unchanged last ticket leaves the review to the goal itself.
    reviewCandidate:({cwd})=>({candidate:cwd==='second'&&!wholeGoal?candidate:base}),
    preparePolicy:()=>({checks:[],policyHash:'fixture'}),
    readVerification:(invocation,commit)=>({candidate:commit,base,pass:true,status:'passed',findings:[],evidence:['observed'],directory:invocation.directory}),
    prepareAggregateGoalReview:async(_manifest,_outcomes,_identity,_unpublished,_retain,id)=>{
      await prepare?.(++prepared);
      return {invocation:{...spec(id),timeoutMs:20*60_000},candidate:wholeGoal?base:candidate,target:base,fingerprint:'f',livePatches:livePatchIds,ownerResponseTimeoutMs:3_600_000};
    },
    readAggregateGoalReview:(_manifest,_prepared,directory)=>({status:'passed',pass:true,candidate:wholeGoal?base:candidate,fingerprint:'f',repairable:false,directory,findings:[],evidence:['observed']}),
    deliverCandidate:()=>({status:'delivered',commit:candidate,base,policyHash:'fixture'}),
  }});
  return worker.runUntil(async()=>{
    const handle=await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:'fixture',sha256:'fixture'}]});
    const last=client.workflow.getHandle(taskQueue+'/outcome/second');
    /** The hold that asks the owner, or undefined once the goal ended without one. */
    const settled=async()=>{
      for(const end=Date.now()+90_000;Date.now()<end;await delay(200)){
        const hold=wholeGoal?(await handle.query('controlState')).aggregateHold:(await last.query('workflowReports').catch(()=>undefined))?.needs;
        if(hold)return hold;
        if((await handle.describe()).status.name!=='RUNNING')return;
      }
      assert.fail('The goal neither ended nor asked the owner');
    };
    try{
      const hold=await settled();
      return {hold,reviewers,attempts,stopped,purposes,workflowId:(wholeGoal?handle:last).workflowId,history:await (wholeGoal?handle:last).fetchHistory(),
        ...(hold?{}:{aggregate:(await handle.result()).aggregate})};
    }finally{await handle.terminate('Fixture cleanup').catch(()=>{});}
  });
}

for(const wholeGoal of [false,true]){
  const where=wholeGoal?'on the goal itself':'in the last ticket';
  test(`a machine that is off for longer than the old limit, and off again, only starts the review ${where} again`,{timeout:120_000},async t=>{
    // The first worker never comes back in time. The next one finds no reviewer left; then the machine goes down once more.
    const {hold,reviewers,attempts,purposes,aggregate}=await goal(t,(n,attempt)=>n===1?attempt===1?gone():lost:n===2?lost:undefined,{wholeGoal});
    assert.equal(hold,undefined,JSON.stringify(hold));
    assert.deepEqual(attempts,[[1,1],[1,2],[2,1],[3,1]],'the second attempt asks whether the reviewer outlived its worker');
    assert.equal(aggregate.pass,true);
    assert.deepEqual(purposes,reviewers.map(run=>({run,goalReview:true})),'the usage report counts it as the review of the goal');
  });
}

test('a worker lost while it prepares the review costs no try either',{timeout:120_000},async t=>{
  // The preparation has five minutes; the fixture cuts them short.
  const quick=bundle.replace(/scheduleToCloseTimeout:\s*(['"])5 minutes\1/,"scheduleToCloseTimeout:'6 seconds'");
  assert.notEqual(quick,bundle);
  const {hold,reviewers}=await goal(t,undefined,{workflows:quick,prepare:n=>n<3?delay(7000):undefined});
  assert.equal(hold,undefined,JSON.stringify(hold));
  assert.equal(reviewers.length,1);
  // No reviewer ran, so the owner reads what did not answer.
  const never=await goal(t,undefined,{workflows:quick,prepare:()=>delay(7000)});
  assert.match(never.hold.reason,/^Final review could not run: The review was interrupted 3 times without a result\. The last time a step of it did not report back in time \(.*ToClose timeout.*\): the Crucible worker or the machine was gone, or the step took too long\.$/);
  assert.equal(never.reviewers.length,0);
});

test('a reviewer that waits for its usage limit past the old limit goes on and passes',{timeout:120_000},async t=>{
  const {hold,attempts,stopped}=await goal(t,()=>waitsFor(9000));
  assert.equal(hold,undefined,JSON.stringify(hold));
  assert.ok(attempts.every(([run])=>run===1),JSON.stringify(attempts));
  assert.deepEqual(stopped,[],'the same reviewer, never stopped');
});

test('a reviewer that is gone three times asks the owner, in words that say so',{timeout:120_000},async t=>{
  const {hold,reviewers,stopped}=await goal(t,()=>lost);
  assert.equal(hold.reason,'Final review could not run: The review was interrupted 3 times without a result. The last time the process of the Verifier ended '+
    '(a host restart, a stop, or the system ending it, for example because memory ran out).');
  assert.match(hold.cause.resumeCondition,/then Re-check/);
  assert.deepEqual([reviewers.length,stopped],[3,reviewers],'each lost reviewer is confirmed gone before the next one starts');
});

test('a reviewer that fails still has two tries, whatever was lost before; pausing during its wait costs none',{timeout:120_000},async t=>{
  const failed={...done,exitCode:1,failure:'The model is unknown'},paused={...lost,failureCode:'PROVIDER_WAIT_PAUSED'};
  const {hold,reviewers}=await goal(t,n=>[lost,paused,failed,lost,paused,paused,failed][n-1]);
  assert.equal(hold.reason,'Final review could not run: The Verifier did not complete (The model is unknown).');
  assert.equal(reviewers.length,7);
});

test('a reviewer that worked for its 20 minutes asks the owner at once',{timeout:120_000},async t=>{
  const {hold,reviewers}=await goal(t,()=>({...lost,failureCode:'INVOCATION_DEADLINE',failure:'Invocation deadline exceeded'}));
  assert.equal(hold.reason,'Final review could not run: The final review reached its 20-minute limit.');
  assert.equal(reviewers.length,1);
});

test('a review from before the change replays with its clock, and a new one records its decision without a marker',{timeout:180_000},async t=>{
  const markers=history=>history.events.flatMap(event=>event.markerRecordedEventAttributes
    ?[JSON.parse(Buffer.from(event.markerRecordedEventAttributes.details['patch-data'].payloads[0].data).toString()).id]:[]);
  const replay=({history,workflowId})=>Worker.runReplayHistory({workflowBundle:{code:bundle}},history,workflowId);
  for(const wholeGoal of [false,true]){
    const old=await goal(t,()=>waitsFor(20_000),{workflows:before,recorded:false,wholeGoal});
    assert.equal(old.hold.reason,'Final review could not run: The final review reached its 20-minute limit.','the fault this ticket is about');
    await replay(old);
    const unrecorded=await goal(t,undefined,{recorded:false,wholeGoal});
    assert.ok(markers(unrecorded.history).includes('final-review-working-time'),'a goal prepared by an earlier release decides when its review starts');
    await replay(unrecorded);
    const recorded=await goal(t,undefined,{wholeGoal});
    assert.ok(!markers(recorded.history).includes('final-review-working-time'));
    await replay(recorded);
  }
});
