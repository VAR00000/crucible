// @ts-check
import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {FactoryStore} from '../../src/store.ts';
import {GitDelivery} from '../../src/project/git.ts';
import {auditConsistency} from '../../src/install/consistency-audit.ts';
import {retireIntake} from '../../src/work/intake-workflow.ts';
import {reconcileIntakeTurn} from '../../src/temporal/intake-turn-client.ts';
import {WatchQueue} from '../../src/superagent/watch-queue.ts';
import {assignmentFingerprint,startRoutedIntakeTurn} from '../../src/temporal/assignment-client.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {releaseDispatchSlot,retainIntakeReply} from '../../src/temporal/activities.mjs';
import {runTemporalWorker} from '../../src/temporal/worker-host.mjs';
import {assertFixtureConsistency} from '../fixture-consistency.ts';
import {acquireFixtureDispatchSlot,executeFixtureCommand,service} from './service.mjs';

test('worker restart applies a completed planning reply and an evidence-only delivery receipt', {timeout:90_000}, async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-store-recovery-'));
  const taskQueue=randomUUID();
  const server=await service(state);
  t.after(()=>server.close());
  const {address,namespace}=server;
  assert.ok(address);
  const client=new Client({connection:server.connection,namespace}).workflow;
  const connection=await NativeConnection.connect({address});
  t.after(()=>connection.close());
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>store.close());
  const git=new GitDelivery(),project={id:'fixture',repo:state,target:'main',checks:[]};
  await git.command(state,'init','-b','main');
  const author=['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false'];
  await git.command(state,...author,'commit','--allow-empty','-m','Initial');
  const base=await git.target(project);
  writeFileSync(join(state,'change.txt'),'Delivered fixture change\n');
  await git.command(state,'add','change.txt');
  await git.command(state,...author,'commit','-m','Delivery');
  const commit=await git.target(project);
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(state,taskQueue),[]);
  assert.deepEqual(store.selectTemporalRoute(state,taskQueue),[]);
  const intake=store.createIntake('fixture','Plan the fixture change.');
  const failed=store.createIntake('fixture','Plan a second fixture change.');
  const draft=store.createIntake('fixture','Deliver the fixture change.');
  const goal=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,
    brief:{outcome:'Deliver fixture',acceptance:['The change is in Git'],dependencies:[]}});
  assert.equal(store.claimTicket({intake:goal.id,outcome:'outcome',title:'Fixture delivery'}),true);
  const evidenceDirectory=join(state,'native',goal.id,'artifacts','temporal-'+goal.revision,'ticket','verifier');
  mkdirSync(evidenceDirectory,{recursive:true});
  writeFileSync(join(dirname(evidenceDirectory),'outcome-key.txt'),'outcome');
  writeFileSync(join(evidenceDirectory,'invocation.json'),JSON.stringify({
    id:'verifier',directory:evidenceDirectory,agent:{role:'verifier'},
    stdin:'Verify the fixture.\n\nVerification candidate:\n'+JSON.stringify({candidate:commit}),
  }));
  /** @type {Parameters<typeof import('./store-recovery-workflows.mjs').goalWorkflow>} */
  const args=[[{key:'outcome',status:'Delivered',evidenceDirectory}]];
  /** @type {Omit<import('../../src/store.ts').TemporalAdmission,'workflowId'|'runId'|'startIssued'|'routeAttempt'>} */
  const request={revision:goal.revision,address,namespace,taskQueue,workflowType:'goalWorkflow',fingerprint:assignmentFingerprint(args)};
  const {workflowId}=store.recordTemporalAdmission(goal.id,request);
  assert.equal(store.claimTemporalStart(goal.id,workflowId),true);
  const worker=await createFactoryWorker({connection,namespace,taskQueue,identity:'fixture-original',
    workflowsPath:fileURLToPath(new URL('./store-recovery-workflows.mjs',import.meta.url)),
    activities:{acquireDispatchSlot:acquireFixtureDispatchSlot,releaseDispatchSlot,executeInvocation:executeFixtureCommand,retainIntakeReply}});
  await worker.runUntil(async ()=>{
    const reply=JSON.stringify({message:'Which fixture should change?',notes:'Await the owner.',ready:false,ownerPending:true});
    const invocation={id:randomUUID(),directory:join(state,'invocation'),cwd:state,executable:process.execPath,
      args:['-e','console.log(process.argv[1])',reply],timeoutMs:10_000};
    const handle=await startRoutedIntakeTurn(client,store,intake.id,intake.revision,taskQueue,invocation);
    const planned=await handle.result();
    assert.ok('sha256' in planned&&planned.sha256);
    const failure=await startRoutedIntakeTurn(client,store,failed.id,failed.revision,taskQueue,{
      ...invocation,id:randomUUID(),directory:join(state,'failed'),args:['-e','process.exit(1)'],
    });
    const rejected=await failure.result();
    assert.ok('finding' in rejected&&rejected.finding);
    const delivery=await client.start('goalWorkflow',{
      workflowId,taskQueue,args,memo:{assignmentFingerprint:request.fingerprint},
    });
    store.recordTemporalAdmission(goal.id,request,delivery.firstExecutionRunId);
    assert.deepEqual(await delivery.result(),args[0]);
    const stopped=Error('Worker stopped before local apply');
    /** @type {FactoryStore['updateIntake']} */
    const stopPlanning=(id,revision,changes)=>{
      assert.equal(id,intake.id);
      assert.equal(revision,intake.revision);
      assert.equal(changes.messages?.at(-1)?.content,'Which fixture should change?');
      worker.shutdown();
      throw stopped;
    };
    const planningApply=t.mock.method(store,'updateIntake',stopPlanning);
    try{await assert.rejects(reconcileIntakeTurn(client,store,intake.id),error=>error===stopped);}
    finally{planningApply.mock.restore();}
  },{promiseCompletionTimeout:5_000});
  assert.equal(store.intake(intake.id).pending,true);
  assert.equal(store.tickets(goal.id)[0]?.settlement,undefined);
  await git.command(state,'update-ref','refs/heads/main',base,commit);
  const missing=await auditConsistency(store,{address});
  assert.ok(missing.findings.some(item=>item.kind==='delivery-missing'));
  await git.command(state,'update-ref','refs/heads/main',commit,base);
  const watcher=new WatchQueue(state);
  try {watcher.observe({time:new Date().toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:[]});}
  finally {watcher.close();}
  const drift=await auditConsistency(store,{address});
  assert.deepEqual(drift.unavailable,[]);
  assert.deepEqual(drift.findings.map(item=>item.kind).sort(),['goal-closed','intake-closed','intake-closed']);
  const failedTurn=drift.findings.find(item=>item.kind==='intake-closed'&&item.line.includes(failed.id));
  assert.ok(failedTurn?.repair);
  assert.equal(await failedTurn.repair(),true);
  assert.equal(await failedTurn.repair(),false);
  assert.equal(store.intake(failed.id).pending,false);
  assert.match(store.intake(failed.id).lastError??'',/did not complete successfully/);
  const restart=async ({stopAtDelivery=false}={})=>{
    const restarted=new FactoryStore(store.filename);
    const ready=Promise.withResolvers();
    const stop=new AbortController();
    /** @type {{id:string,key:string,commit?:string}[]} */
    const attempted=[];
    /** @type {FactoryStore['claimTicketSettlement']} */
    const stopDelivery=(id,key,settlement)=>{
      attempted.push({id,key,commit:settlement.commit});
      stop.abort();
      throw Error('Worker stopped before applying the delivery receipt');
    };
    const seam=stopAtDelivery?t.mock.method(restarted,'claimTicketSettlement',stopDelivery):undefined;
    const running=runTemporalWorker({address,namespace,taskQueue,identity:'fixture-restart-'+randomUUID(),signal:stop.signal,
      onReady:ready.resolve,store:restarted,state,superviseDashboard:false,recoverCiExports:async()=>{}});
    try {
      await Promise.race([ready.promise,running]);
      if(stopAtDelivery)assert.deepEqual(attempted,[{id:goal.id,key:'outcome',commit}]);
      return restarted.intake(intake.id);
    } finally {
      stop.abort();
      try{await running;}finally{seam?.mock.restore();restarted.close();}
    }
  };
  await restart({stopAtDelivery:true});
  assert.equal(store.tickets(goal.id)[0]?.settlement,undefined);
  const settled=await restart();
  assert.equal(settled.pending,false);
  assert.deepEqual(settled.messages,[...intake.messages,{role:'assistant',content:'Which fixture should change?',ownerPending:true}]);
  const [delivery]=store.tickets(goal.id);
  assert.ok(delivery);
  assert.equal(delivery.settlement?.outcome,'Delivered');
  assert.equal(delivery.settlement?.commit,commit);
  assert.deepEqual((await auditConsistency(store,{address})).findings.map(item=>item.kind),['goal-closed']);
  assert.deepEqual(await restart(),settled);
  assert.deepEqual(store.tickets(goal.id),[delivery]);
  const remaining=await auditConsistency(store,{address});
  assert.deepEqual(remaining.findings.map(item=>item.kind),['goal-closed']);
  const [closed]=remaining.findings;
  assert.ok(closed?.repair);
  assert.equal(await closed.repair(),true);
  assert.equal(await closed.repair(),false);
  await assertFixtureConsistency(store,address);

  const interruptedStart=()=>{
    const draft=store.createIntake('fixture','Deliver a retained plan.');
    const ready=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,start:true,
      brief:{outcome:'Deliver fixture',acceptance:['Verified'],dependencies:[]}});
    const admission=store.recordTemporalAdmission(draft.id,{...request,revision:ready.revision,
      fingerprint:assignmentFingerprint([[]])});
    assert.ok(store.claimTemporalStart(draft.id,admission.workflowId));
    store.updateIntake(draft.id,ready.revision,{deliveryStartAt:0});
    return {id:draft.id,...admission};
  };
  const lost=interruptedStart(),absent=interruptedStart();
  const started=await client.start('goalWorkflow',{workflowId:lost.workflowId,taskQueue,args:[[]],
    memo:{assignmentFingerprint:lost.fingerprint}});
  try{
    const audit=await auditConsistency(store,{address});
    const findings=audit.findings.filter(finding=>finding.kind==='delivery-start');
    assert.equal(findings.length,2);
    const receipt=findings.find(finding=>finding.line.includes(lost.id));
    assert.ok(receipt?.repair);
    assert.equal(await receipt.repair(),true);
    assert.equal(store.intake(lost.id).temporalAdmission?.runId,started.firstExecutionRunId);
    assert.equal(await receipt.repair(),false);
  }finally{await started.terminate('Fixture complete');}
  await restart();
  assert.equal(store.intake(absent.id).temporalAdmission,undefined);
  assert.match(store.intake(absent.id).deliveryStartFailure??'',/No delivery workflow was recorded/);
  assert.ok((await retireIntake(store,store.intake(absent.id),'discard')).ok);
  await assertFixtureConsistency(store,address);
});
