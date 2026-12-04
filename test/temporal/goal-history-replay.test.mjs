import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {Context} from '@temporalio/activity';
import {WorkflowNotFoundError} from '@temporalio/client';
import {ApplicationFailure} from '@temporalio/common';
import {temporalFixtureCli} from '../../src/temporal-fixture-path.ts';
import {FactoryStore} from '../../src/store.ts';
import {GitDelivery} from '../../src/git.ts';
import {performAction} from '../../src/dashboard-actions.ts';
import {assignmentFingerprint} from '../../src/temporal/assignment-client.ts';

const workflowTimeoutMs=120_000;
// Allow extra time for fixture startup, shutdown and history replay.
const finalReviewTestOptions={timeout:workflowTimeoutMs+60_000};

async function withWorkflowProgress(connection,run){
  const controller=new AbortController();
  const {signal}=controller;
  let lastStage='no workflow progress observed',timer;
  const timeout=new Promise((_,reject)=>{
    timer=setTimeout(()=>{
      reject(new Error(`Workflow timed out after ${workflowTimeoutMs/1_000} s. Last observed stage: ${lastStage}`));
      controller.abort();
    },workflowTimeoutMs);
  });
  const observe=stage=>{lastStage=stage;};
  const until=async read=>{
    for(;;){
      signal.throwIfAborted();
      const observed=await read();
      if(observed)return observed;
      await delay(50,undefined,{signal});
    }
  };
  try{
    return await Promise.race([timeout,connection.withAbortSignal(signal,()=>run({observe,until,signal}))]);
  }finally{
    clearTimeout(timer);
  }
}

test('Temporal replays a recorded goal with release-era admission timers', {timeout:60_000}, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  let sdk;
  try{sdk=[await import('@temporalio/client'),await import('@temporalio/worker'),await import('./service.mjs'),await import('../../src/temporal/create-worker.mjs')];}
  catch(error){
    if(['EPERM','EACCES','ERR_MODULE_NOT_FOUND'].includes(error.code)&&/node_modules[\\/]|@temporalio\//.test(error.message))
      return t.skip(`Temporal SDK is unavailable: ${error.message.split('\n')[0]}`);
    throw error;
  }
  const [{Client},{NativeConnection,Worker},{factoryWorkflows,service},{createFactoryWorker}]=sdk;
  const server=await service(mkdtempSync(join(tmpdir(),'hf-goal-replay-')));
  let connection;
  try{
    connection=await NativeConnection.connect({address:server.address});
    const workflows=await factoryWorkflows(),id=randomUUID();
    const client=new Client({connection:server.connection});
    const releasePatches=new Set(['goal-admission-activity','goal-hold-wakes-admission','dispatch-admission-activity','publication-retry-backoff']);
    let probes=0;
    const worker=await createFactoryWorker({connection,taskQueue:id,...workflows,
      patchActivationCallback:({patchId})=>!releasePatches.has(patchId),
      activities:{
        readGoalPlan:()=>[{key:'first',effect:'change',dependencies:[]}],
        readGoalConcurrency:()=>1,
        acquireGoalSlot:()=>++probes>2,
        releaseGoalSlot:()=>{},
        prepareGoalOutcome:()=>[{id:'author',directory:'author',cwd:'repo',executable:'node',args:[]},[],
          undefined,{state:'completed',exitCode:0,directory:'author'}],
      },
    });
    const history=await worker.runUntil(async()=>{
      const handle=await client.workflow.start('goalWorkflow',{workflowId:id,taskQueue:id,args:[{path:'fixture',sha256:'fixture'}]});
      await handle.result();
      return handle.fetchHistory();
    });
    assert.equal(history.events.filter(event=>event.timerStartedEventAttributes).length,2);
    assert.equal(history.events.filter(event=>event.activityTaskScheduledEventAttributes?.activityType?.name==='acquireGoalSlot').length,3);
    await Worker.runReplayHistory(workflows,history,id);
  }finally{
    try{await connection?.close();}
    finally{await server.close();}
  }
});

test('a full admission queue leaves execution and slot release free', {timeout:60_000}, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  let sdk;
  try{sdk=[await import('@temporalio/client'),await import('@temporalio/worker'),await import('./service.mjs'),await import('../../src/temporal/create-worker.mjs')];}
  catch(error){
    if(['EPERM','EACCES','ERR_MODULE_NOT_FOUND'].includes(error.code)&&/node_modules[\\/]|@temporalio\//.test(error.message))
      return t.skip(`Temporal SDK is unavailable: ${error.message.split('\n')[0]}`);
    throw error;
  }
  const [{Client},{NativeConnection},{factoryWorkflows,service},{createFactoryWorker}]=sdk;
  const {waitForActivityAdmission,notifySlotChange}=await import('../../src/temporal/goal-admission.ts');
  const server=await service(mkdtempSync(join(tmpdir(),'hf-waiting-queue-')));
  t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});
  t.after(()=>connection.close());
  const taskQueue=randomUUID(),occupied=Promise.withResolvers();
  let claimed=false;
  const acquireGoalSlot=(_manifest,_owner,wait)=>{
    const grant=async()=>{
      if(claimed){occupied.resolve();return false;}
      claimed=true;return true;
    };
    return wait?waitForActivityAdmission(grant):grant();
  };
  const {workflowBundle}=await factoryWorkflows();
  const worker=await createFactoryWorker({connection,taskQueue,workflowBundle,maxConcurrentActivityTaskExecutions:1,activities:{
    readGoalPlan:()=>[{key:'one',effect:'change',dependencies:[]}],readGoalConcurrency:()=>1,acquireGoalSlot,
    prepareGoalOutcome:manifest=>[{id:manifest.path,directory:manifest.path,cwd:'repo',executable:'node',args:[]},
      [],undefined,undefined,manifest.path==='first'],
    acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
    executeInvocation:invocation=>({state:'completed',exitCode:0,directory:invocation.directory}),
    releaseGoalSlot:()=>{claimed=false;notifySlotChange();},
  }},1);
  const client=new Client({connection:server.connection});
  const begin=key=>client.workflow.start('goalWorkflow',{workflowId:taskQueue+'-'+key,taskQueue,args:[{path:key,sha256:'fixture'}]});
  await worker.runUntil(async()=>{
    const within=promise=>Promise.race([promise,delay(12_000,undefined,{ref:false}).then(()=>assert.fail('Activity did not advance'))]);
    const first=await begin('first');
    const child=client.workflow.getHandle(first.workflowId+'/outcome/one');
    await within((async()=>{
      while(!(await child.query('controlState').catch(()=>undefined))?.pausedByUser)await delay(50,undefined,{ref:false});
    })());
    const second=await begin('second');
    await within(occupied.promise);
    await child.signal('resume');
    await within(Promise.all([first.result(),second.result()]));
  });
});

test('a final review before publication yields its ticket slot and Re-check resumes only the review', finalReviewTestOptions, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const [{Client},{NativeConnection},{factoryWorkflows,service},{createFactoryWorker}]=await Promise.all([
    import('@temporalio/client'),import('@temporalio/worker'),import('./service.mjs'),import('../../src/temporal/create-worker.mjs'),
  ]);
  const server=await service(mkdtempSync(join(tmpdir(),'hf-final-review-owner-')));
  let connection;
  try{
    connection=await NativeConnection.connect({address:server.address});
    const taskQueue=randomUUID(),client=new Client({connection:server.connection});
    const base='a'.repeat(40),candidate='b'.repeat(40),policyHash='fixture';
    const project={id:'fixture',repo:'repo',target:'main',checks:[]};
    const spec=(id,cwd=id)=>({id,cwd,directory:id,executable:'node',args:[]});
    const authors=[],reviews=[];
    const slotYielded=Promise.withResolvers();
    let published=0;
    const worker=await createFactoryWorker({connection,taskQueue,...await factoryWorkflows(),activities:{
      readGoalPlan:()=>[{key:'first',effect:'change',dependencies:[]},{key:'second',effect:'change',dependencies:['first']}],
      readGoalConcurrency:()=>1,
      acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>slotYielded.resolve(),
      prepareGoalOutcome:(_manifest,{key})=>[spec(key),[],{invocation:spec(key+'-verifier',key),base,project,deliver:true}],
      acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
      executeInvocation:invocation=>{
        if(['first','second'].includes(invocation.id))authors.push(invocation.id);
        return {state:'completed',exitCode:0,directory:invocation.directory};
      },
      readDeliveryBase:()=>base,
      reviewCandidate:invocation=>({candidate:invocation.cwd==='second'?candidate:base}),
      preparePolicy:()=>({checks:[],policyHash}),
      readVerification:(invocation,commit)=>({candidate:commit,base,pass:true,status:'passed',findings:[],evidence:[],directory:invocation.directory}),
      prepareAggregateGoalReview:(_manifest,outcomes,_identity,unpublished,_retained,id,options)=>{
        reviews.push({outcomes,unpublished,options});
        return {invocation:spec(id),candidate,target:base,fingerprint:id,ownerResponseTimeoutMs:workflowTimeoutMs};
      },
      readAggregateGoalReview:(_manifest,prepared,directory)=>reviews.length===1
        ?{waiting:{kind:'external',reason:'The owner report is missing.',resumeCondition:'The owner uploads the report.',evidence:['Report absent']}}
        :{status:'passed',pass:true,candidate,fingerprint:prepared.fingerprint,repairable:false,directory,findings:[],evidence:['Read the owner report']},
      deliverCandidate:()=>{published++;return {status:'delivered',commit:candidate,base,policyHash};},
    }});
    await worker.runUntil(()=>withWorkflowProgress(server.connection,async({observe,until})=>{
      const handle=await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:'fixture',sha256:'fixture'}]});
      observe('goal started');
      const ticket=client.workflow.getHandle(taskQueue+'/outcome/second');
      const [held]=await Promise.all([
        until(async()=>{
          const report=await ticket.query('workflowReports').catch(error=>{
            if(!(error instanceof WorkflowNotFoundError))throw error;
          });
          if(!report)return;
          const stage=report.needs?`owner hold ${report.needs.id}`:report.events.at(-1)?.stage??'running';
          observe(`second ticket ${stage}`);
          return report.needs;
        }),
        slotYielded.promise.then(()=>observe('second ticket slot yielded')),
      ]);
      assert.deepEqual(held,{id:'H1',kind:'recheck',reason:'Final review could not run: The owner report is missing.',
        resumeCondition:'The owner uploads the report.'});
      assert.equal(published,0);
      assert.deepEqual(await ticket.executeUpdate('recheck',{args:[{hold:held.id}]}),{status:'recheck-requested'});
      observe('second ticket Re-check accepted');
      const result=await handle.result();
      assert.deepEqual(result.outcomes.map(outcome=>outcome.status),['Delivered','Delivered']);
      assert.equal(result.aggregate.pass,true);
      assert.deepEqual(authors,['first','second']);
      assert.equal(published,1);
      assert.equal(reviews.length,2);
      assert.deepEqual(reviews[0].outcomes.map(({key,status})=>[key,status]),[['first','Delivered'],['second','Verified']]);
      assert.deepEqual(reviews[0].unpublished,reviews[1].unpublished);
      assert.equal(reviews[1].options.expectedTarget,base);
    }));
  }finally{
    try{await connection?.close();}
    finally{await server.close();}
  }
});

for(const protocol of [101,102,103])test(`protocol ${protocol} histories replay while running, waiting for the owner, and in final review`, finalReviewTestOptions, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const [{Client},{NativeConnection,Worker},{factoryWorkflows,service},{createFactoryWorker}]=await Promise.all([
    import('@temporalio/client'),import('@temporalio/worker'),import('./service.mjs'),import('../../src/temporal/create-worker.mjs'),
  ]);
  const server=await service(mkdtempSync(join(tmpdir(),'hf-review-101-')));
  t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});
  t.after(()=>connection.close());
  const taskQueue=randomUUID(),workflows=await factoryWorkflows(),client=new Client({connection:server.connection});
  const authorGate=Promise.withResolvers(),aggregateGate=Promise.withResolvers();
  const entered=Promise.withResolvers(),reviewing=Promise.withResolvers();
  const base='a'.repeat(40),project={id:'fixture',repo:'repo',target:'main',checks:[]};
  const spec=id=>({id,cwd:'repo',directory:id,executable:'node',args:[]});
  const external={kind:'external',reason:'The owner report is missing.',resumeCondition:'The owner uploads the report.',evidence:['Report absent']};
  let reviewCount=0;
  const nextPatch={101:'final-review-evidence',102:'bounded-final-review',103:'require-final-review-verdict'}[protocol];
  const worker=await createFactoryWorker({connection,taskQueue,...workflows,
    patchActivationCallback:({patchId})=>patchId!==nextPatch,
    activities:{
      readGoalPlan:()=>['first','second'].map(key=>({key,effect:'change',dependencies:[]})),
      readGoalConcurrency:()=>1,acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
      prepareGoalOutcome:(_manifest,{key})=>[spec(key),[],{invocation:spec(key+'-verifier'),base,project,deliver:true}],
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
      readAggregateGoalReview:(_manifest,prepared,directory)=>protocol>=102&&++reviewCount===1?{waiting:external}
        :{pass:true,repairable:false,candidate:base,fingerprint:prepared.fingerprint,directory,findings:[],evidence:['Checked the goal']},
    },
  });
  const histories=[];
  const record=async handle=>{
    const history=await handle.fetchHistory();
    const markers=history.events.flatMap(event=>event.markerRecordedEventAttributes?.details?.['patch-data']?.payloads??[])
      .map(payload=>Buffer.from(payload.data).toString());
    assert.ok(markers.every(marker=>!marker.includes('require-final-review-verdict')));
    if(handle.workflowId===taskQueue){
      assert.equal(markers.some(marker=>marker.includes('final-review-evidence')),protocol>=102);
      assert.equal(markers.some(marker=>marker.includes('bounded-final-review')),protocol>=103);
    }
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
        if(protocol>=102){
          const hold=await until(async()=>(await handle.query('controlState')).aggregateHold);
          observe(`final review owner hold ${hold.id}`);
          assert.equal(hold.id,'H1');
          await record(handle);
          const request=protocol===103?{args:[{hold:'H1'}]}:undefined;
          assert.equal((await handle.executeUpdate('recheck',request)).status,'recheck-requested');
          observe('final review Re-check accepted');
        }
        assert.equal((await handle.result()).aggregate.pass,true);
      });
    }finally{authorGate.resolve();aggregateGate.resolve();}
  });
  for(const {history,workflowId} of histories)await Worker.runReplayHistory(workflows,history,workflowId);
});

test('an unchanged last ticket still gets a final review, with CLI Re-check and bounded crash recovery', finalReviewTestOptions, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const [{Client},{NativeConnection},{factoryWorkflows,service},{createFactoryWorker}]=await Promise.all([
    import('@temporalio/client'),import('@temporalio/worker'),import('./service.mjs'),import('../../src/temporal/create-worker.mjs'),
  ]);
  const {requestTemporalSuperagentDecision}=await import('../../src/temporal-assignment-status.ts');
  const root=mkdtempSync(join(tmpdir(),'hf-review-cli-')),repo=join(root,'repo'),state=join(root,'state');
  mkdirSync(repo);mkdirSync(state);
  await new GitDelivery().command(repo,'init','-b','main');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>store.close());
  const project={id:'fixture',repo,target:'main',checks:[]};
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const server=await service(root);
  t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});
  t.after(()=>connection.close());
  const taskQueue=randomUUID(),client=new Client({connection:server.connection});
  const base='a'.repeat(40),spec=(id,cwd=repo)=>({id,cwd,directory:id,executable:'node',args:[]});
  const reviews=new Map(),crashAttempts=[],stopped=[],preparations=[];
  let phase='external',reviewCount=0;
  const worker=await createFactoryWorker({connection,taskQueue,...await factoryWorkflows(),activities:{
    readGoalPlan:()=>[{key:'first',effect:'change',dependencies:[]},{key:'second',effect:'change',dependencies:['first']}],
    readGoalConcurrency:()=>1,acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},
    prepareGoalOutcome:(_manifest,{key})=>[spec(key),[],{invocation:spec(key+'-verifier'),base,project,deliver:true}],
    acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
    executeInvocation:invocation=>{
      if(reviews.get(invocation.id)==='crash'){
        crashAttempts.push([invocation.id,Context.current().info.attempt]);
        throw ApplicationFailure.retryable('Fixture reviewer crashed');
      }
      return {state:'completed',directory:invocation.directory,exitCode:0};
    },
    stopInvocation:invocation=>{stopped.push(invocation.id);return 'stopped';},
    readDeliveryBase:()=>base,reviewCandidate:()=>({candidate:base}),preparePolicy:()=>({checks:[],policyHash:'fixture'}),
    readVerification:invocation=>({candidate:base,base,pass:true,status:'passed',findings:[],evidence:[],directory:invocation.directory}),
    deliverCandidate:()=>assert.fail('Reviewing the delivered commit must never publish it again'),
    prepareAggregateGoalReview:(_manifest,outcomes,_identity,unpublished,_retained,id,binding)=>{
      assert.equal(unpublished,undefined);
      assert.equal(binding.delivered,true);
      assert.deepEqual(outcomes.map(outcome=>outcome.status),['Delivered','Delivered']);
      preparations.push(outcomes.map(outcome=>outcome.candidate));
      reviewCount++;
      if(phase==='unavailable')throw ApplicationFailure.nonRetryable('Fixture could not create the review worktree');
      reviews.set(id,phase);
      return {invocation:spec(id),candidate:base,target:base,fingerprint:id,ownerResponseTimeoutMs:workflowTimeoutMs};
    },
    readAggregateGoalReview:(_manifest,prepared,directory)=>['external','external again'].includes(reviews.get(prepared.invocation.id))
      ?{waiting:{kind:'external',reason:'The owner report is missing.',resumeCondition:'The owner uploads the report.',evidence:['Report absent']}}
      :{status:'passed',pass:true,candidate:base,fingerprint:prepared.fingerprint,repairable:false,directory,findings:[],evidence:['Read the owner report']},
  }});
  const begin=async()=>{
    const brief={outcome:'Deliver both tickets',acceptance:['Both present'],dependencies:[]};
    const intake=store.createIntake(project.id,brief.outcome,{project,brief});
    const args=[{path:'fixture',sha256:'fixture'}],fingerprint=assignmentFingerprint(args);
    const admission={revision:intake.revision,address:server.address,namespace:'default',taskQueue,workflowType:'goalWorkflow',fingerprint};
    const retained=store.recordTemporalAdmission(intake.id,admission);
    assert.ok(store.claimTemporalStart(intake.id,retained.workflowId));
    const handle=await client.workflow.start('goalWorkflow',{workflowId:retained.workflowId,taskQueue,args,memo:{assignmentFingerprint:fingerprint}});
    store.recordTemporalAdmission(intake.id,admission,handle.firstExecutionRunId);
    return {intake,handle};
  };
  await worker.runUntil(()=>withWorkflowProgress(server.connection,async({observe,until,signal})=>{
    const hold=(handle,id)=>until(async()=>{
      const {aggregateHold}=await handle.query('controlState');
      if(aggregateHold)observe(`${phase} final review owner hold ${aggregateHold.id}`);
      return aggregateHold?.id===id?aggregateHold:undefined;
    });
    const recheck=async intake=>{
      const {stdout}=await promisify(execFile)(process.execPath,[fileURLToPath(new URL('../../src/cli.ts',import.meta.url)),
        'recheck','--intake',intake.id,'--state',state],{windowsHide:true,signal,
        env:{...process.env,LOCALAPPDATA:root,HERDR_TEMPORAL_ADDRESS:server.address,HERDR_FACTORY_DASHBOARD:'off'}});
      assert.equal(JSON.parse(stdout).status,'recheck-requested');
      observe(`${phase} final review Re-check accepted`);
    };
    const external=await begin();
    observe('external evidence goal started');
    assert.match((await hold(external.handle,'H1')).reason,/owner report/);
    phase='external again';
    await recheck(external.intake);
    await hold(external.handle,'H2');
    const stale=await performAction(state,{kind:'recheck',intake:external.intake.id,hold:'H1'});
    assert.deepEqual(stale,{ok:false,message:'That final review hold is no longer open.'});
    const decide=(hold,updateId)=>requestTemporalSuperagentDecision(store,external.intake.id,server.address,undefined,hold,updateId,
      {action:'recheck',decision:'Re-check',reason:'The report is available.'},true,()=>{});
    await external.handle.executeUpdate('setAssignmentPaused',{args:[{paused:true,expectedRevision:0}]});
    await assert.rejects(()=>decide('H2','recheck-final-review-H2'),/There is no final review ready for Re-check/);
    await external.handle.executeUpdate('setAssignmentPaused',{args:[{paused:false,expectedRevision:1}]});
    await decide('H2','recheck-final-review-H2');
    const retriedHistory=await external.handle.fetchHistory();
    assert.equal(retriedHistory.events.filter(event=>event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest?.meta?.updateId===
      'recheck-final-review-H2').length,1,'only the applied Re-check enters history');
    await hold(external.handle,'H3');

    const legacyId='legacy-refused-recheck-H3';
    await external.handle.executeUpdate('setAssignmentPaused',{args:[{paused:true,expectedRevision:2}]});
    assert.equal((await external.handle.executeUpdate('recheck',{updateId:legacyId,args:[{hold:'H3'}]})).status,'not-applicable');
    await external.handle.executeUpdate('setAssignmentPaused',{args:[{paused:false,expectedRevision:3}]});
    phase='pass';
    await decide('H3',legacyId);
    assert.equal((await external.handle.result()).aggregate.pass,true);
    await decide('H3',legacyId);
    assert.equal(preparations.length,4,'a retry of the successful decision does not start another review');

    phase='crash';
    const crashing=await begin();
    observe('crashing reviewer goal started');
    assert.match((await hold(crashing.handle,'H1')).reason,/^Final review could not run: Fixture reviewer crashed/);
    assert.deepEqual(crashAttempts.map(([,attempt])=>attempt),[1,1]);
    assert.notEqual(crashAttempts[0][0],crashAttempts[1][0]);
    assert.deepEqual(stopped,crashAttempts.map(([id])=>id));
    phase='pass';
    await recheck(crashing.intake);
    assert.equal((await crashing.handle.result()).aggregate.pass,true);

    phase='unavailable';
    const previous=reviewCount,unavailable=await begin();
    observe('unavailable reviewer goal started');
    assert.match((await hold(unavailable.handle,'H1')).reason,/^Final review could not run: Fixture could not create the review worktree/);
    assert.equal(reviewCount-previous,2);
    phase='pass';
    await recheck(unavailable.intake);
    const result=await unavailable.handle.result();
    assert.equal(reviewCount-previous,3);
    assert.deepEqual(preparations.slice(previous),[[base,base],[base,base],[base,base]]);
    assert.deepEqual(result.outcomes.map(outcome=>outcome.status),['Delivered','Delivered']);
    assert.equal(result.aggregate.status,'passed');
  }));
});
