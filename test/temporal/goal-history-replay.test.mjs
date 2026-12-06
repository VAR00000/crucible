import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {EventEmitter,once} from 'node:events';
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
import {finalReviewTestOptions,withWorkflowProgress,workflowTimeoutMs} from './goal-history-progress.mjs';

test('Temporal replays current goals while waiting for admission and after completion', {timeout:60_000}, async t=>{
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
    const client=new Client({connection:server.connection, namespace: server.namespace});
    const entered=Promise.withResolvers(),grant=Promise.withResolvers();
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...workflows,
      activities:{
        readGoalPlan:()=>[{key:'first',effect:'change',dependencies:[]}],
        readGoalConcurrency:()=>1,
        acquireGoalSlot:async()=>{entered.resolve();await grant.promise;return true;},
        releaseGoalSlot:()=>{},
        prepareGoalOutcome:()=>[{id:'author',directory:'author',cwd:'repo',executable:'node',args:[]},[],
          undefined,{state:'completed',exitCode:0,directory:'author'}],
      },
    });
    const histories=await worker.runUntil(async()=>{
      const handle=await client.workflow.start('goalWorkflow',{workflowId:id,taskQueue:id,args:[{path:'fixture',sha256:'fixture'}]});
      let waiting;
      try{
        await entered.promise;
        waiting=await handle.fetchHistory();
      }finally{grant.resolve();}
      await handle.result();
      return [waiting,await handle.fetchHistory()];
    });
    for(const history of histories){
      const admission=history.events.filter(event=>event.activityTaskScheduledEventAttributes?.activityType?.name==='acquireGoalSlot');
      assert.equal(admission.length,1);
      assert.equal(admission[0].activityTaskScheduledEventAttributes.taskQueue.name,id+'-waiting');
      assert.ok(!history.events.some(event=>event.timerStartedEventAttributes));
      await Worker.runReplayHistory(workflows,history,id);
    }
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
  const server=await service(mkdtempSync(join(tmpdir(),'hf-waiting-queue-')),{persistent:false});
  t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});
  t.after(()=>connection.close());
  const taskQueue=randomUUID(),admission=new EventEmitter(),executed=[];
  let claimed=false;
  const acquireGoalSlot=(manifest,_owner,wait)=>{
    const grant=async()=>{
      if(claimed){
        if(manifest.path==='second')admission.emit('occupied');
        return false;
      }
      claimed=true;return true;
    };
    return wait?waitForActivityAdmission(grant):grant();
  };
  const {workflowBundle}=await factoryWorkflows();
  const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue,workflowBundle,maxConcurrentActivityTaskExecutions:1,activities:{
    readGoalPlan:()=>[{key:'one',effect:'change',dependencies:[]}],readGoalConcurrency:()=>1,acquireGoalSlot,
    prepareGoalOutcome:manifest=>[{id:manifest.path,directory:manifest.path,cwd:'repo',executable:'node',args:[]},
      [],undefined,undefined,manifest.path==='first'],
    acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
    executeInvocation:invocation=>{
      executed.push(invocation.id);
      return {state:'completed',exitCode:0,directory:invocation.directory};
    },
    releaseGoalSlot:()=>{claimed=false;notifySlotChange();},
  }},1);
  const client=new Client({connection:server.connection, namespace: server.namespace});
  const begin=key=>client.workflow.start('goalWorkflow',{workflowId:taskQueue+'-'+key,taskQueue,args:[{path:key,sha256:'fixture'}]});
  await worker.runUntil(()=>server.connection.withAbortSignal(t.signal,async()=>{
    const first=await begin('first');
    const childId=first.workflowId+'/outcome/one';
    const child=client.workflow.getHandle(childId);
    for(;;){
      const {events}=await first.fetchHistory();
      if(events.some(event=>event.childWorkflowExecutionStartedEventAttributes?.workflowExecution?.workflowId===childId))break;
      await delay(50,undefined,{signal:t.signal});
    }
    assert.equal((await child.query('controlState')).pausedByUser,true);
    const [second]=await Promise.all([begin('second'),once(admission,'occupied',{signal:t.signal})]);
    await child.signal('resume');
    await Promise.all([first.result(),second.result()]);
    assert.deepEqual(executed,['first','second']);
    assert.equal(claimed,false);
  }));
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
    const taskQueue=randomUUID(),client=new Client({connection:server.connection, namespace: server.namespace});
    const base='a'.repeat(40),candidate='b'.repeat(40),policyHash='fixture';
    const project={id:'fixture',repo:'repo',target:'main',checks:[]};
    const spec=(id,cwd=id)=>({id,cwd,directory:id,executable:'node',args:[]});
    const authors=[],reviews=[];
    const slotYielded=Promise.withResolvers();
    let published=0;
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue,...await factoryWorkflows(),activities:{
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
  const taskQueue=randomUUID(),client=new Client({connection:server.connection, namespace: server.namespace});
  const base='a'.repeat(40),spec=(id,cwd=repo)=>({id,cwd,directory:id,executable:'node',args:[]});
  const reviews=new Map(),crashAttempts=[],stopped=[],preparations=[];
  let phase='external',reviewCount=0;
  const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue,...await factoryWorkflows(),activities:{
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
    const admission={revision:intake.revision,address:server.address,namespace:server.namespace,taskQueue,workflowType:'goalWorkflow',fingerprint};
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
