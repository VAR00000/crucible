import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {EventEmitter,once} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {hostname,tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {Context} from '@temporalio/activity';
import {WorkflowNotFoundError} from '@temporalio/client';
import {ApplicationFailure} from '@temporalio/common';
import {temporalFixtureCli} from '../../src/platform/temporal-fixture-path.ts';
import {FactoryStore} from '../../src/store.ts';
import {GitDelivery} from '../../src/project/git.ts';
import {DashboardData} from '../../src/dashboard/dashboard-data.ts';
import {watchObservation} from '../../src/superagent/watch-events.ts';
import {assignmentFingerprint} from '../../src/temporal/assignment-client.ts';
import {finalReviewTestOptions,withWorkflowProgress,workflowTimeoutMs} from './goal-history-progress.mjs';

const legacyHistory=new URL('./fixtures/goal-before-outcome-control.json',import.meta.url);
test('the current goal workflow replays a recorded child cancellation from main', {timeout:60_000}, async()=>{
  // Recorded with this file's isolated service and the workflow bundle from main at 3fca1172.
  const contents=readFileSync(legacyHistory,'utf8');
  const localNames=[hostname(),userInfo().username].filter(Boolean).map(name=>name.toLowerCase());
  const checkForLocalNames=text=>assert.ok(
    localNames.every(name=>!text.toLowerCase().includes(name)),
    'Recorded history contains the local hostname or username. Scrub it before committing.',
  );
  checkForLocalNames(contents);
  const history=JSON.parse(contents,(key,value)=>{
    if(key==='data'&&typeof value==='string')checkForLocalNames(Buffer.from(value,'base64').toString('utf8'));
    return value;
  });
  const [{Worker},{factoryWorkflows}]=await Promise.all([import('@temporalio/worker'),import('./service.mjs')]);
  assert.ok(history.events.some(event=>event.childWorkflowExecutionCanceledEventAttributes));
  assert.ok(!history.events.some(event=>event.markerRecordedEventAttributes?.markerName==='core_patch'));
  await Worker.runReplayHistory(await factoryWorkflows(),history,'goal-before-outcome-control');
});

test('real CLI controls pending and dispatched outcomes while a cancelled planning check is still running', {timeout:60_000}, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const [{Client},{NativeConnection},{factoryWorkflows,service},{createFactoryWorker}]=await Promise.all([
    import('@temporalio/client'),import('@temporalio/worker'),import('./service.mjs'),import('../../src/temporal/create-worker.mjs'),
  ]);
  const root=mkdtempSync(join(tmpdir(),'hf-pending-controls-')),repo=join(root,'repo'),state=join(root,'state');
  mkdirSync(repo);mkdirSync(state);
  await new GitDelivery().command(repo,'init','-b','main');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>store.close());
  const project={id:'fixture',repo,target:'main',checks:[]};
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const brief={outcome:'Control pending outcomes',acceptance:['Controls take effect'],dependencies:[]};
  const intake=store.createIntake(project.id,brief.outcome,{project,brief});
  const server=await service(root,{persistent:false});
  t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});
  t.after(()=>connection.close());
  const taskQueue=randomUUID(),client=new Client({connection:server.connection,namespace:server.namespace});
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const prepared=[],executed=[];
  const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,...await factoryWorkflows(),activities:{
    readGoalPlan:()=>[
      {key:'cancelled',effect:'change',dependencies:[],trackerTicket:true},
      {key:'dependent',effect:'change',dependencies:['cancelled']},
      {key:'paused',effect:'change',dependencies:[]},
      {key:'resumed',effect:'change',dependencies:[]},
      {key:'unwanted',effect:'change',dependencies:[]},
      {key:'unwanted-too',effect:'change',dependencies:['unwanted']},
    ],
    readGoalConcurrency:()=>2,acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},
    prepareGoalTicketCheck:async(_manifest,key,phase)=>{
      assert.deepEqual([key,phase],['cancelled','planning']);
      entered.resolve();
      await release.promise;
      return {acceptance:[]};
    },
    recordGoalTicketChecks:()=>true,
    prepareGoalOutcome:(_manifest,{key})=>{
      prepared.push(key);
      return [{id:key,directory:key,cwd:repo,executable:'node',args:[]},[],undefined,undefined,key==='resumed'];
    },
    acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
    executeInvocation:invocation=>{
      executed.push(invocation);
      return {state:'completed',directory:invocation.directory,exitCode:0};
    },
  }});
  const cli=fileURLToPath(new URL('../../src/cli.ts',import.meta.url)),instruction=join(root,'amend.txt'),additional=join(root,'additional.txt');
  const goalInstruction=join(root,'goal-amend.txt');
  writeFileSync(instruction,'Apply the corrected acceptance.');
  writeFileSync(additional,'Keep the result available.');
  writeFileSync(goalInstruction,'Retain the goal-wide correction.');
  const run=async(command,...args)=>{
    const {stdout}=await promisify(execFile)(process.execPath,[cli,command,'--intake',intake.id,'--state',state,...args],
      {windowsHide:true,signal:t.signal,env:{...process.env,LOCALAPPDATA:root,HERDR_TEMPORAL_ADDRESS:server.address,
        HERDR_FACTORY_DASHBOARD:'off',NODE_COMPILE_CACHE:join(root,'cli-cache')}});
    if(command==='status')assert.equal([...stdout.matchAll(/"\w*revision"\s*:/gi)].length,1,stdout);
    return JSON.parse(stdout);
  };
  await worker.runUntil(async()=>{
    const args=[{path:'fixture',sha256:'fixture'}],fingerprint=assignmentFingerprint(args);
    const admission={revision:intake.revision,address:server.address,namespace:server.namespace,taskQueue,workflowType:'goalWorkflow',fingerprint};
    const retained=store.recordTemporalAdmission(intake.id,admission);
    assert.ok(store.claimTemporalStart(intake.id,retained.workflowId));
    const handle=await client.workflow.start('goalWorkflow',{workflowId:retained.workflowId,taskQueue,args,memo:{assignmentFingerprint:fingerprint}});
    store.recordTemporalAdmission(intake.id,admission,handle.firstExecutionRunId);
    try{
      await entered.promise;
      const [goal,pending]=await Promise.all([run('status'),run('status','paused')]);
      assert.equal(goal.controlRevision,0);
      assert.equal(pending.controlRevision,0);
      assert.equal(pending.outcomeDispatch,'pending');
      assert.equal((await run('pause','0','goal-pause')).controlRevision,1);
      await assert.rejects(run('resume','0','stale-goal-resume'),/stale revision: current is 1/);
      assert.equal((await run('status')).control.pausedByUser,true);
      assert.equal((await run('resume','1','goal-resume')).controlRevision,2);
      assert.equal((await run('amend','0','pending-amend',instruction,'paused')).controlRevision,1);
      await assert.rejects(run('pause','0','stale-pause','paused'),/stale revision: current is 1/);
      const afterStale=await run('status','paused');
      assert.equal(afterStale.controlRevision,1);
      assert.equal(afterStale.control.pendingAmendments,1);
      assert.equal(afterStale.control.pausedByUser,false);
      assert.equal((await run('pause','1','pending-pause','paused')).controlRevision,2);
      assert.equal((await run('pause','0','pause-before-resume','resumed')).controlRevision,1);
      assert.equal((await run('resume','1','pending-resume','resumed')).controlRevision,2);
      assert.deepEqual((await run('cancel','unwanted','--dependents','cancel')).dependents,{choice:'cancel',outcomes:['unwanted-too'],tickets:['unwanted-too']});
      // The command names what waits and cancels nothing without an answer. A client that never asked leaves the dependent held (#1246).
      await assert.rejects(run('cancel','cancelled'),/This ticket waits for cancelled, so nothing was cancelled yet: dependent\./);
      assert.equal((await run('status','cancelled')).outcomeDispatch,'pending');
      assert.equal((await handle.executeUpdate('controlOutcome',{args:[{kind:'cancel',key:'cancelled'}]})).status,'cancellation-requested');
      while(!executed.some(invocation=>invocation.id==='resumed'))await delay(50,undefined,{signal:t.signal});
      assert.ok(!executed.some(invocation=>invocation.id==='paused'));
      const controlStatus=({controlRevision,control,outcome})=>({controlRevision,control,outcome});
      const dispatched=await run('status','paused');
      assert.equal(dispatched.controlRevision,2);
      assert.equal(dispatched.control.pausedByUser,true);
      await assert.rejects(run('amend','1','stale-child-amend',instruction,'paused'),/stale revision: current is 2/);
      assert.deepEqual(controlStatus(await run('status','paused')),controlStatus(dispatched));
      assert.equal((await run('amend','2','child-amend',additional,'paused')).controlRevision,3);
      assert.equal((await run('pause','3','child-pause','paused')).controlRevision,4);
      const [,currentGoal]=await Promise.all([
        assert.rejects(run('resume','3','stale-child-resume','paused'),/stale revision: current is 4/),
        run('status'),
      ]);
      assert.equal((await run('amend',String(currentGoal.controlRevision),'goal-amend',goalInstruction)).controlRevision,
        currentGoal.controlRevision+1);
      const [amendedGoal,amendedChild]=await Promise.all([run('status'),run('status','paused')]);
      assert.equal(amendedGoal.controlRevision,currentGoal.controlRevision+1);
      assert.equal(amendedChild.controlRevision,5);
      assert.equal(amendedChild.control.pausedByUser,true);
      await assert.rejects(run('amend',String(currentGoal.controlRevision),'stale-goal-amend',instruction),
        new RegExp('stale revision: current is '+amendedGoal.controlRevision));
      const [afterGoal,afterChild]=await Promise.all([run('status'),run('status','paused')]);
      assert.deepEqual(controlStatus(afterGoal),controlStatus(amendedGoal));
      assert.deepEqual(controlStatus(afterChild),controlStatus(amendedChild));
      assert.equal((await run('resume','5','child-resume','paused')).controlRevision,6);
    }finally{release.resolve();}
    const result=await handle.result(),receipts=Array.isArray(result)?result:result.outcomes;
    assert.equal(receipts.find(receipt=>receipt.key==='cancelled')?.status,'Cancelled');
    assert.deepEqual(receipts.find(receipt=>receipt.key==='dependent')?.blockedBy,['cancelled']);
    assert.deepEqual(['unwanted','unwanted-too'].map(key=>receipts.find(receipt=>receipt.key===key)?.status),['Cancelled','Cancelled']);
    const data=new DashboardData(state,'http://127.0.0.1','fixture',()=>undefined);
    t.after(()=>data.close());
    const view=await data.refresh(undefined,undefined,{readOnly:true,mode:'observe'});
    const goal=[...view.history,...view.needsYou].find(goal=>goal.id===intake.id);
    assert.equal(goal?.outcomes.find(outcome=>outcome.key==='dependent')?.state,'held');
    assert.deepEqual(watchObservation(view).candidates.filter(candidate=>candidate.event.kind==='needs-owner').map(candidate=>candidate.outcome),
      ['dependent']);
    assert.deepEqual(prepared.sort(),['paused','resumed']);
    const input=executed.find(invocation=>invocation.id==='paused')?.stdin??'';
    assert.match(input,/Apply the corrected acceptance/);
    assert.match(input,/Keep the result available/);
    assert.match(input,/Retain the goal-wide correction/);
  });
});

test('cancelling a ticket during its dispatch observation lets an independent sibling take the slot', {timeout:60_000}, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const [{Client},{NativeConnection,Worker},{factoryWorkflows,service},{createFactoryWorker}]=await Promise.all([
    import('@temporalio/client'),import('@temporalio/worker'),import('./service.mjs'),import('../../src/temporal/create-worker.mjs'),
  ]);
  const root=mkdtempSync(join(tmpdir(),'hf-dispatch-cancel-'));
  const server=await service(root,{persistent:false});
  t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});
  t.after(()=>connection.close());
  const taskQueue=randomUUID(),client=new Client({connection:server.connection,namespace:server.namespace});
  const recording=Promise.withResolvers(),release=Promise.withResolvers(),siblingSlot=Promise.withResolvers();
  const workflows=await factoryWorkflows();
  const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,...workflows,activities:{
    readGoalPlan:()=>[
      {key:'cancelled',effect:'change',dependencies:[],trackerTicket:true},
      {key:'sibling',effect:'change',dependencies:[]},
    ],
    readGoalConcurrency:()=>1,
    prepareGoalTicketCheck:()=>({acceptance:[]}),
    recordGoalTicketChecks:async(_manifest,key,checks)=>{
      assert.equal(key,'cancelled');
      if(checks.at(-1).phase==='dispatch'){
        recording.resolve();
        await release.promise;
      }
      return true;
    },
    acquireGoalSlot:(_manifest,owner)=>{
      assert.ok(owner.endsWith('/sibling'),owner);
      siblingSlot.resolve(true);
      return true;
    },
    releaseGoalSlot:()=>{},
    prepareGoalOutcome:(_manifest,{key})=>[{id:key,directory:key,cwd:root,executable:'node',args:[]},[],
      undefined,{state:'completed',exitCode:0,directory:key}],
  }});
  const history=await worker.runUntil(async()=>{
    const handle=await client.workflow.start('goalWorkflow',{
      workflowId:taskQueue,taskQueue,args:[{path:'fixture',sha256:'fixture'}],
    });
    try{
      await recording.promise;
      assert.equal((await handle.executeUpdate('controlOutcome',{args:[{kind:'cancel',key:'cancelled'}]})).status,'cancellation-requested');
      const deadline=new AbortController();
      try{
        assert.equal(await Promise.race([siblingSlot.promise,delay(8_000,false,{signal:deadline.signal})]),true,
          'An independent sibling must acquire the slot before the cancelled dispatch observation returns');
      }finally{deadline.abort();}
    }finally{release.resolve();}
    const result=await handle.result(),receipts=Array.isArray(result)?result:result.outcomes;
    assert.equal(receipts.find(receipt=>receipt.key==='cancelled')?.status,'Cancelled');
    assert.ok(receipts.find(receipt=>receipt.key==='sibling')?.workflowId);
    return handle.fetchHistory();
  });
  await Worker.runReplayHistory(workflows,history,taskQueue);
});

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
        cause:{kind:'final-review',resumeCondition:'The owner uploads the report.'}});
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

test('a Re-check after the target moved integrates the candidate onto it and runs the final review once (#57)', finalReviewTestOptions, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const [{Client},{NativeConnection},{factoryWorkflows,service},{createFactoryWorker}]=await Promise.all([
    import('@temporalio/client'),import('@temporalio/worker'),import('./service.mjs'),import('../../src/temporal/create-worker.mjs'),
  ]);
  const server=await service(mkdtempSync(join(tmpdir(),'hf-final-review-moved-')));
  let connection;
  try{
    connection=await NativeConnection.connect({address:server.address});
    const taskQueue=randomUUID(),client=new Client({connection:server.connection, namespace: server.namespace});
    const base='a'.repeat(40),moved='c'.repeat(40),first='b'.repeat(40),integrated='d'.repeat(40),policyHash='fixture';
    const project={id:'fixture',repo:'repo',target:'main',checks:[]};
    const spec=(id,cwd=id)=>({id,cwd,directory:id,executable:'node',args:[]});
    const reviews=[],reconciled=[];
    let head=base,candidate=first,published=0;
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue,...await factoryWorkflows(),activities:{
      readGoalPlan:()=>[{key:'first',effect:'change',dependencies:[]},{key:'second',effect:'change',dependencies:['first']}],
      readGoalConcurrency:()=>1,
      acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
      prepareGoalOutcome:(_manifest,{key})=>[spec(key),[],{invocation:spec(key+'-verifier',key),base,project,deliver:true,concurrentDelivery:true}],
      acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
      executeInvocation:invocation=>{
        if(invocation.id.startsWith('reconcile'))candidate=integrated;
        return {state:'completed',exitCode:0,directory:invocation.directory};
      },
      readDeliveryBase:()=>head,
      prepareReconciledReview:()=>undefined,
      prepareSourceReconciliation:(_invocation,_project,target)=>{reconciled.push(target);return spec('reconcile-'+target.slice(0,4));},
      reviewCandidate:invocation=>({candidate:invocation.cwd==='second'?candidate:head}),
      preparePolicy:()=>({checks:[],policyHash}),
      readVerification:(invocation,commit)=>({candidate:commit,base:head,pass:true,status:'passed',findings:[],evidence:[],directory:invocation.directory}),
      prepareAggregateGoalReview:(_manifest,outcomes,_identity,unpublished,_retained,id,options)=>{
        reviews.push({outcomes,unpublished,options});
        return {invocation:spec(id),candidate:unpublished.candidate,target:unpublished.base,fingerprint:id,ownerResponseTimeoutMs:workflowTimeoutMs};
      },
      readAggregateGoalReview:(_manifest,prepared,directory)=>reviews.length===1
        ?{waiting:{kind:'external',reason:'The owner report is missing.',resumeCondition:'The owner uploads the report.',evidence:['Report absent']}}
        :{status:'passed',pass:true,candidate:prepared.candidate,fingerprint:prepared.fingerprint,repairable:false,directory,findings:[],evidence:['Read the owner report']},
      deliverCandidate:()=>{published++;return {status:'delivered',commit:candidate,base:head,policyHash};},
    }});
    await worker.runUntil(()=>withWorkflowProgress(server.connection,async({observe,until})=>{
      const handle=await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:'fixture',sha256:'fixture'}]});
      const ticket=client.workflow.getHandle(taskQueue+'/outcome/second');
      const held=await until(async()=>{
        const report=await ticket.query('workflowReports').catch(error=>{
          if(!(error instanceof WorkflowNotFoundError))throw error;
        });
        return report?.needs;
      });
      assert.equal(held.id,'H1');
      head=moved;// another goal delivered while the review waited
      assert.deepEqual(await ticket.executeUpdate('recheck',{args:[{hold:held.id}]}),{status:'recheck-requested'});
      observe('second ticket Re-check accepted');
      const result=await handle.result();
      assert.equal(result.aggregate.pass,true);
      assert.deepEqual(reconciled,[moved],'the candidate was integrated onto the moved target by the Runner');
      assert.equal(reviews.length,2,'one stale review attempt before the hold, one on the integrated candidate');
      assert.equal(reviews[1].unpublished.base,moved);
      assert.equal(reviews[1].unpublished.candidate,integrated);
      assert.equal(published,1);
    }));
  }finally{
    try{await connection?.close();}
    finally{await server.close();}
  }
});

// Two Re-checks of one unpublished candidate on one target that each fail for the same reason; `fail` shapes what the reviewer does.
async function repeatedRecheck(t,fail){
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const [{Client},{NativeConnection},{factoryWorkflows,service},{createFactoryWorker}]=await Promise.all([
    import('@temporalio/client'),import('@temporalio/worker'),import('./service.mjs'),import('../../src/temporal/create-worker.mjs'),
  ]);
  const server=await service(mkdtempSync(join(tmpdir(),'hf-final-review-moved-')));
  let connection;
  try{
    connection=await NativeConnection.connect({address:server.address});
    const taskQueue=randomUUID(),client=new Client({connection:server.connection, namespace: server.namespace});
    const base='a'.repeat(40),first='b'.repeat(40),integrated='d'.repeat(40),policyHash='fixture';
    const project={id:'fixture',repo:'repo',target:'main',checks:[]};
    const spec=(id,cwd=id)=>({id,cwd,directory:id,executable:'node',args:[]});
    const reviews=[],reconciled=[];
    let head=base,candidate=first,published=0;
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue,...await factoryWorkflows(),activities:{
      readGoalPlan:()=>[{key:'first',effect:'change',dependencies:[]},{key:'second',effect:'change',dependencies:['first']}],
      readGoalConcurrency:()=>1,
      acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
      prepareGoalOutcome:(_manifest,{key})=>[spec(key),[],{invocation:spec(key+'-verifier',key),base,project,deliver:true,concurrentDelivery:true}],
      acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
      executeInvocation:invocation=>{
        if(invocation.id.startsWith('reconcile'))candidate=integrated;
        if(invocation.directory.endsWith('-correction'))assert.deepEqual(invocation.purpose,{run:invocation.id,recovery:true,goalReview:true});
        if(fail.correctionFails&&invocation.directory.endsWith('-correction'))return {state:'completed',exitCode:1,failure:'The reviewer stopped',directory:invocation.directory};
        if(invocation.finalReviewAttempt==='single'&&fail.unavailable)return {state:'completed',exitCode:1,failure:'The reviewer is unavailable',directory:invocation.directory};
        return {state:'completed',exitCode:0,directory:invocation.directory};
      },
      readDeliveryBase:()=>head,
      prepareReconciledReview:()=>undefined,
      prepareSourceReconciliation:(_invocation,_project,target)=>{reconciled.push(target);return spec('reconcile-'+target.slice(0,4));},
      reviewCandidate:invocation=>({candidate:invocation.cwd==='second'?candidate:head}),
      preparePolicy:()=>({checks:[],policyHash}),
      readVerification:(invocation,commit)=>({candidate:commit,base:head,pass:true,status:'passed',findings:[],evidence:[],directory:invocation.directory}),
      prepareAggregateGoalReview:(_manifest,outcomes,_identity,unpublished,_retained,id,options)=>{
        reviews.push({outcomes,unpublished,options});
        return {invocation:spec(id),candidate:unpublished.candidate,target:unpublished.base,fingerprint:id,ownerResponseTimeoutMs:workflowTimeoutMs};
      },
      readAggregateGoalReview:(_manifest,prepared,directory)=>fail.waiting
        ?{waiting:{kind:'external',reason:'The owner report is missing.',resumeCondition:'The owner uploads the report.',evidence:['Report absent']}}
        :{status:'invalid',candidate:prepared.candidate,fingerprint:prepared.fingerprint,directory,correctable:true,fields:['evidence','goalEvidence'],
          reason:'The final review passed without observed evidence: nonempty "evidence" and "goalEvidence" arrays are required.'},
      deliverCandidate:()=>{published++;return {status:'delivered',commit:candidate,base:head,policyHash};},
    }});
    await worker.runUntil(()=>withWorkflowProgress(server.connection,async({observe,until})=>{
      const handle=await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:'fixture',sha256:'fixture'}]});
      const ticket=client.workflow.getHandle(taskQueue+'/outcome/second');
      const held=await until(async()=>{
        const report=await ticket.query('workflowReports').catch(error=>{
          if(!(error instanceof WorkflowNotFoundError))throw error;
        });
        return report?.needs;
      });
      assert.equal(held.id,'H1');
      assert.equal(held.recheckWithheld,undefined,'the first hold offers Re-check');
      assert.deepEqual(await ticket.executeUpdate('recheck',{args:[{hold:'H1'}]}),{status:'recheck-requested'});
      const again=await until(async()=>{
        const report=await ticket.query('workflowReports').catch(error=>{
          if(!(error instanceof WorkflowNotFoundError))throw error;
        });
        return report?.needs?.id==='H2'?report.needs:undefined;
      });
      assert.equal(again.kind,'recheck');
      const afterSecond=reviews.length;
      assert.ok(afterSecond>=2);
      const refused=await ticket.executeUpdate('recheck',{args:[{hold:'H2'}]});
      if(fail.withheld){
        assert.equal(again.recheckWithheld,true);
        assert.match(again.cause.resumeCondition,/Re-check is not offered because it would fail the same way: the reviewer is reachable, but its verdict keeps missing evidence, goalEvidence\. Amend the ticket \(an amendment with no code change runs the review again\), or change the reviewer's model or backend/);
        assert.equal(refused.status,'not-applicable');
        assert.match(refused.reason,/Re-check is not offered/);
        await assert.rejects(ticket.executeUpdate('recheck',{args:[{hold:'H2',rejectIfUnavailable:true}]}),error=>/Re-check is not offered/.test(error.cause?.message??error.message));
        assert.equal(reviews.length,afterSecond,'a refused Re-check runs no review');
      }else{
        assert.equal(again.recheckWithheld,undefined,'an environment failure keeps Re-check: the reviewer or its evidence may be back');
        assert.match(again.cause.resumeCondition,/Re-checking again fails the same way/);
        assert.deepEqual(refused,{status:'recheck-requested'});
      }
      assert.equal(published,0);
      await handle.terminate('test done');
    }));
  }finally{
    try{await connection?.close();}
    finally{await server.close();}
  }
}

test('a Re-check refused again for the same verdict after the reviewer\'s correction turn leaves a hold that withholds Re-check (#906)', finalReviewTestOptions, async t=>{
  await repeatedRecheck(t,{withheld:true});
});

test('a correction turn that fails twice does not withhold Re-check: the refusal was the first read, not a repeat (#906)', finalReviewTestOptions, async t=>{
  await repeatedRecheck(t,{correctionFails:true});
});

test('a Re-check that fails again because the reviewer is unavailable still offers Re-check (#906)', finalReviewTestOptions, async t=>{
  await repeatedRecheck(t,{unavailable:true});
});

test('a Re-check that finds the same evidence wait again still offers Re-check (#906)', finalReviewTestOptions, async t=>{
  await repeatedRecheck(t,{waiting:true});
});

test('a merge conflict while a Re-check integrates the moved target reaches Developer repair (#906)', finalReviewTestOptions, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const [{Client},{NativeConnection},{factoryWorkflows,service},{createFactoryWorker}]=await Promise.all([
    import('@temporalio/client'),import('@temporalio/worker'),import('./service.mjs'),import('../../src/temporal/create-worker.mjs'),
  ]);
  const server=await service(mkdtempSync(join(tmpdir(),'hf-final-review-moved-')));
  let connection;
  try{
    connection=await NativeConnection.connect({address:server.address});
    const taskQueue=randomUUID(),client=new Client({connection:server.connection, namespace: server.namespace});
    const base='a'.repeat(40),moved='c'.repeat(40),first='b'.repeat(40),policyHash='fixture';
    const project={id:'fixture',repo:'repo',target:'main',checks:[]};
    const spec=(id,cwd=id)=>({id,cwd,directory:id,executable:'node',args:[]});
    const reviews=[],reconciled=[];
    let head=base,candidate=first,published=0;
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue,...await factoryWorkflows(),activities:{
      readGoalPlan:()=>[{key:'first',effect:'change',dependencies:[]},{key:'second',effect:'change',dependencies:['first']}],
      readGoalConcurrency:()=>1,
      acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
      prepareGoalOutcome:(_manifest,{key})=>[spec(key),[],{invocation:spec(key+'-verifier',key),base,project,deliver:true,concurrentDelivery:true}],
      acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
      executeInvocation:invocation=>{
        if(invocation.id.startsWith('reconcile'))return {state:'completed',exitCode:1,failure:'Automatic merge failed; fix conflicts',directory:invocation.directory};
        return {state:'completed',exitCode:0,directory:invocation.directory};
      },
      readDeliveryBase:()=>head,
      prepareReconciledReview:()=>undefined,
      prepareSourceReconciliation:(_invocation,_project,target)=>{reconciled.push(target);return spec('reconcile-'+target.slice(0,4));},
      reviewCandidate:invocation=>({candidate:invocation.cwd==='second'?candidate:head}),
      preparePolicy:()=>({checks:[],policyHash}),
      readVerification:(invocation,commit)=>({candidate:commit,base:head,pass:true,status:'passed',findings:[],evidence:[],directory:invocation.directory}),
      prepareAggregateGoalReview:(_manifest,outcomes,_identity,unpublished,_retained,id,options)=>{
        reviews.push({outcomes,unpublished,options});
        return {invocation:spec(id),candidate:unpublished.candidate,target:unpublished.base,fingerprint:id,ownerResponseTimeoutMs:workflowTimeoutMs};
      },
      readAggregateGoalReview:(_manifest,prepared,directory)=>reviews.length===1
        ?{waiting:{kind:'external',reason:'The owner report is missing.',resumeCondition:'The owner uploads the report.',evidence:['Report absent']}}
        :{status:'passed',pass:true,candidate:prepared.candidate,fingerprint:prepared.fingerprint,repairable:false,directory,findings:[],evidence:['Read the owner report']},
      deliverCandidate:()=>{published++;return {status:'delivered',commit:candidate,base:head,policyHash};},
    }});
    await worker.runUntil(()=>withWorkflowProgress(server.connection,async({observe,until})=>{
      const handle=await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:'fixture',sha256:'fixture'}]});
      const ticket=client.workflow.getHandle(taskQueue+'/outcome/second');
      const held=await until(async()=>{
        const report=await ticket.query('workflowReports').catch(error=>{
          if(!(error instanceof WorkflowNotFoundError))throw error;
        });
        return report?.needs;
      });
      assert.equal(held.id,'H1');
      head=moved;// another goal delivered while the review waited
      assert.deepEqual(await ticket.executeUpdate('recheck',{args:[{hold:held.id}]}),{status:'recheck-requested'});
      const conflict=await until(async()=>{
        const report=await ticket.query('workflowReports').catch(()=>undefined);
        return report?.events.find(item=>item.stage==='Merge conflict');
      });
      const reviewsAtConflict=reviews.length;
      // The Developer repair loop may retry the merge, so read what the first conflict showed, not a later count.
      assert.equal(reconciled[0],moved,'the Runner tried to integrate the candidate onto the moved target');
      assert.ok(reconciled.every(target=>target===moved));
      assert.match(conflict.detail,/Reconcile the candidate with the current target/,'the existing merge repair wording reaches the Developer');
      assert.equal(reviewsAtConflict,1,'no final review ran on the conflicted candidate');
      assert.equal(published,0);
      const report=await ticket.query('workflowReports');
      assert.ok(!report.events.some(item=>item.stage==='Rejected'),'no review ran, so nothing was rejected');
      assert.ok(!report.needs?.recheckWithheld,'a conflict is a repair, not a withheld Re-check');
      // The fixture's goal ends by itself soon after the conflict (no delivery); a slow runner can reach this line after that end.
      await handle.terminate('test done').catch(error=>{if(!(error instanceof WorkflowNotFoundError))throw error;});
      assert.equal(published,0,'the conflicted candidate was never delivered');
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
  const {requestTemporalSuperagentDecision,requestTemporalRecheck}=await import('../../src/work/temporal-assignment-status.ts');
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
    const stale=await requestTemporalRecheck(store,external.intake.id,server.address,undefined,'H1');
    assert.deepEqual(stale,{status:'not-applicable',reason:'That final review hold is no longer open.'});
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
    // Two reviewers, each asked for twice: the second attempt takes over a reviewer that outlived its worker.
    assert.deepEqual(crashAttempts.map(([,attempt])=>attempt),[1,2,1,2]);
    const crashed=[...new Set(crashAttempts.map(([id])=>id))];
    assert.equal(crashed.length,2);
    assert.deepEqual(stopped,crashed);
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

/**
 * Public #61: the final reviewer passed but left out its "evidence" and "goalEvidence" arrays. The same reviewer is asked once to
 * resubmit; a corrected verdict delivers. A verdict still missing them holds with the fields and the reviewer run named, a second
 * identical Re-check says so, and the offered answer integrates on the reviewer's pass and the Verifier's recorded evidence.
 */
async function missingEvidenceGoal(t,{correctable,parallel=false,staleAccept=false}){
  const [{Client},{NativeConnection},{factoryWorkflows,service},{createFactoryWorker}]=await Promise.all([
    import('@temporalio/client'),import('@temporalio/worker'),import('./service.mjs'),import('../../src/temporal/create-worker.mjs'),
  ]);
  const server=await service(mkdtempSync(join(tmpdir(),'hf-final-review-evidence-')));
  const connection=await NativeConnection.connect({address:server.address});
  const taskQueue=randomUUID(),client=new Client({connection:server.connection,namespace:server.namespace});
  const base='a'.repeat(40),candidate='b'.repeat(40),policyHash='fixture',sourceEvidence=['Source Verifier observed the feature'];
  const project={id:'fixture',repo:'repo',target:'main',checks:[]};
  const spec=(id,cwd=id)=>({id,cwd,directory:id,executable:'node',args:[]});
  const reviewers=[],reads=[];
  let published=0;
  const missing={status:'invalid',candidate,fingerprint:'f',correctable:true,fields:['evidence','goalEvidence'],acceptable:true,
    reason:'The final review passed without observed evidence: nonempty "evidence" and "goalEvidence" arrays are required.'};
  const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,...await factoryWorkflows(),activities:{
    readGoalPlan:()=>[{key:'first',effect:'change',dependencies:[]},{key:'second',effect:'change',dependencies:parallel?[]:['first']}],
    readGoalConcurrency:()=>1,acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
    prepareGoalOutcome:(_manifest,{key})=>[spec(key),[],{invocation:spec(key+'-verifier',key),base,project,deliver:true}],
    acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
    executeInvocation:invocation=>{
      if(invocation.finalReviewAttempt==='single')reviewers.push(invocation);
      return {state:'completed',exitCode:0,directory:invocation.directory};
    },
    bindReviewerSession:completed=>({provider:'claude',session:'11111111-1111-4111-8111-111111111111',path:completed.directory+'/t.jsonl',
      invocation:completed.id,directory:completed.directory,required:true}),
    readDeliveryBase:()=>base,
    reviewCandidate:invocation=>({candidate:invocation.cwd==='second'?candidate:base}),
    preparePolicy:()=>({checks:[],policyHash}),
    readVerification:(invocation,commit)=>({candidate:commit,base,pass:true,status:'passed',findings:[],evidence:sourceEvidence,directory:invocation.directory}),
    prepareAggregateGoalReview:(_manifest,_outcomes,_identity,_unpublished,_retained,id)=>
      ({invocation:spec(id),candidate,target:base,fingerprint:'f',ownerResponseTimeoutMs:workflowTimeoutMs}),
    readAggregateGoalReview:(_manifest,prepared,directory,accepted)=>{
      reads.push({id:prepared.invocation.id,directory,accepted});
      if(accepted&&staleAccept)return {status:'invalid',candidate,fingerprint:'f',directory,reason:'The target branch moved during the final review.'};
      if(accepted)return {status:'passed',pass:true,candidate,fingerprint:'f',repairable:false,directory,findings:[],evidence:accepted};
      if(correctable&&reads.length===2)return {status:'passed',pass:true,candidate,fingerprint:'f',repairable:false,directory,findings:[],evidence:['Reviewer observed it','It meets the goal']};
      return {...missing,directory};
    },
    deliverCandidate:()=>{published++;return {status:'delivered',commit:candidate,base,policyHash};},
  }});
  return {server,connection,client,taskQueue,worker,reviewers,reads,sourceEvidence,published:()=>published,
    close:async()=>{try{await connection.close();}finally{await server.close();}}};
}

test('a final reviewer that left out its evidence arrays is asked once to resubmit, and the corrected verdict delivers (#61)', finalReviewTestOptions, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const f=await missingEvidenceGoal(t,{correctable:true});
  try{
    await f.worker.runUntil(()=>withWorkflowProgress(f.server.connection,async()=>{
      const handle=await f.client.workflow.start('goalWorkflow',{workflowId:f.taskQueue,taskQueue:f.taskQueue,args:[{path:'fixture',sha256:'fixture'}]});
      const result=await handle.result();
      assert.equal(result.aggregate.pass,true);
      assert.equal(f.published(),1);
      assert.equal(f.reviewers.length,2,'the reviewer and its correction turn, no fresh reviewer');
      const [first,correction]=f.reviewers;
      assert.notEqual(first.id,correction.id);
      assert.equal(correction.nativeResume.invocation,first.id,'the correction continues the reviewer\'s own session');
      assert.match(correction.stdin,/Missing or malformed: evidence, goalEvidence/);
      assert.equal(correction.stdinArtifact,undefined,'a resumed session is not given the review input again');
    }));
  }finally{await f.close();}
});

// Public #61, the multi-outcome goal: two independent outcomes reach the whole-goal final review on the goal workflow itself, whose hold
// also offers the answer, says so on the repeat, and integrates on the outcomes' recorded evidence labelled as the owner's acceptance.
test('a whole-goal final review still missing its evidence offers the owner answer, says so on the repeat and integrates on the labelled recorded evidence (#61)', finalReviewTestOptions, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const f=await missingEvidenceGoal(t,{correctable:false,parallel:true});
  try{
    await f.worker.runUntil(()=>withWorkflowProgress(f.server.connection,async({until})=>{
      const handle=await f.client.workflow.start('goalWorkflow',{workflowId:f.taskQueue,taskQueue:f.taskQueue,args:[{path:'fixture',sha256:'fixture'}]});
      const holdWith=id=>until(async()=>{
        const state=await handle.query('controlState').catch(()=>undefined);
        return state?.aggregateHold?.id===id?state.aggregateHold:undefined;
      });
      const first=await holdWith('H1');
      assert.equal(f.reviewers.length,2,'one reviewer and one correction, then the hold');
      assert.match(first.reason,/Missing or malformed: evidence, goalEvidence\./);
      assert.deepEqual(first.ask.suggestions.map(item=>[item.id,item.acceptFinalReview,item.recommended]),[['A1',true,undefined]]);
      assert.deepEqual(await handle.executeUpdate('recheck',{args:[{hold:'H1'}]}),{status:'recheck-requested'});
      const second=await holdWith('H2');
      assert.match(second.cause.resumeCondition,/fails the same way/);
      assert.match(second.cause.resumeCondition,/Accept the reviewer pass/);
      const delivered=f.published();
      await assert.rejects(handle.executeUpdate('answerFinalReview',{args:[{hold:'H1',answer:'A1'}]}),error=>/no longer open/.test(error.cause?.message??error.message));
      assert.equal((await handle.executeUpdate('answerFinalReview',{args:[{hold:'H2',answer:'A1'}]})).status,'answer-accepted');
      const result=await handle.result();
      assert.equal(result.aggregate.pass,true);
      assert.deepEqual(result.aggregate.evidence,f.sourceEvidence.flatMap(line=>['first','second'].map(key=>`Accepted by owner on Verifier evidence of ${key}: ${line}`)));
      assert.equal(f.published(),delivered,'the accepted review delivers nothing again');
    }));
  }finally{await f.close();}
});

test('an accepted reviewer pass that no longer reads as passed says why in the next hold (#61)', finalReviewTestOptions, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const f=await missingEvidenceGoal(t,{correctable:false,staleAccept:true});
  try{
    await f.worker.runUntil(()=>withWorkflowProgress(f.server.connection,async({until})=>{
      const handle=await f.client.workflow.start('goalWorkflow',{workflowId:f.taskQueue,taskQueue:f.taskQueue,args:[{path:'fixture',sha256:'fixture'}]});
      const ticket=f.client.workflow.getHandle(f.taskQueue+'/outcome/second');
      const holdWith=id=>until(async()=>{
        const report=await ticket.query('workflowReports').catch(error=>{if(!(error instanceof WorkflowNotFoundError))throw error;});
        return report?.needs?.id===id?report:undefined;
      });
      const first=await holdWith('H1');
      await ticket.executeUpdate('answerHold',{args:[{hold:'H1',answer:'A1',expectedRevision:first.controlRevision}]});
      const next=await holdWith('H2');
      assert.match(next.needs.reason,/The accepted answer no longer applied: The target branch moved during the final review\./);
      assert.match(next.needs.reason,/Missing or malformed: evidence, goalEvidence\./);
      assert.equal(f.published(),0);
      void handle;
    }));
  }finally{await f.close();}
});

test('a reviewer still missing its evidence holds with the fields and run named; the repeat says so and the answer integrates on the recorded evidence (#61)', finalReviewTestOptions, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const f=await missingEvidenceGoal(t,{correctable:false});
  try{
    await f.worker.runUntil(()=>withWorkflowProgress(f.server.connection,async({until})=>{
      const handle=await f.client.workflow.start('goalWorkflow',{workflowId:f.taskQueue,taskQueue:f.taskQueue,args:[{path:'fixture',sha256:'fixture'}]});
      const ticket=f.client.workflow.getHandle(f.taskQueue+'/outcome/second');
      const holdWith=id=>until(async()=>{
        const report=await ticket.query('workflowReports').catch(error=>{if(!(error instanceof WorkflowNotFoundError))throw error;});
        return report?.needs?.id===id?report:undefined;
      });
      const first=await holdWith('H1');
      assert.equal(f.reviewers.length,2,'one reviewer and one correction, then the hold');
      const correction=f.reviewers[1];
      assert.match(first.needs.reason,/^Final review could not run: The final review passed without observed evidence/);
      assert.match(first.needs.reason,/Missing or malformed: evidence, goalEvidence\./);
      assert.ok(first.needs.reason.includes('Reviewer run '+correction.id),first.needs.reason);
      assert.ok(first.needs.reason.includes(correction.directory),first.needs.reason);
      assert.deepEqual(first.needs.ask.suggestions.map(item=>[item.id,item.acceptFinalReview]),[['A1',true]]);
      assert.deepEqual(await ticket.executeUpdate('recheck',{args:[{hold:'H1'}]}),{status:'recheck-requested'});
      const second=await holdWith('H2');
      assert.match(second.needs.cause.resumeCondition,/would fail the same way/);
      assert.match(second.needs.cause.resumeCondition,/accept the reviewer pass/);
      assert.equal(second.needs.recheckWithheld,true,'the repeat withholds Re-check; the offered answer stays');
      assert.equal(f.published(),0);
      await ticket.executeUpdate('answerHold',{args:[{hold:'H2',answer:'A1',expectedRevision:second.controlRevision}]});
      const result=await handle.result();
      assert.equal(result.aggregate.pass,true);
      assert.deepEqual(result.aggregate.evidence,f.sourceEvidence.map(line=>`Accepted by owner on Verifier evidence of second: ${line}`),'the verdict stands on the Verifier\'s recorded evidence, labelled as the owner\'s acceptance');
      assert.equal(f.published(),1);
    }));
  }finally{await f.close();}
});
