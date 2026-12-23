import '../require-harness.ts';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {HerdrAdapter} from '../../src/agents/herdr.ts';

import {sharedTemporalService} from './service.mjs';
import {until,worker,stop} from './recovery-worker.mjs';

const startTemporal=sharedTemporalService();

test('Temporal worker death after native launch reattaches the same writer before recording completion',{skip:herdrCoreSkip},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-recovery-')),server=await startTemporal();
  const client=new Client({connection:server.connection, namespace: server.namespace}),id=randomUUID(),adapter=new HerdrAdapter();
  const release=join(root,'release'),launches=join(root,'launches'),completed=join(root,'completed');
  const invocation={id,directory:join(root,'invocation'),cwd:root,executable:process.execPath,timeoutMs:90000,
    args:['-e',`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(launches)},'writer');
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);fs.writeFileSync(${JSON.stringify(completed)},'one effect');}},100);`]};
  let first,second,handle,workflow;
  try{
    first=await worker(t,root,server.address,id,'first-worker');
    workflow=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[invocation]});
    await until(()=>existsSync(launches)&&existsSync(join(invocation.directory,'child.json')));handle=await adapter.find(invocation);
    assert.equal((await adapter.observe(handle)).state,'running');
    const identity=readFileSync(join(invocation.directory,'child.json'),'utf8');
    await stop(first);
    assert.equal((await adapter.observe(handle)).state,'running','The native writer must outlive its crashed Temporal worker');
    const interruptedHistory=await workflow.fetchHistory();
    const execution=interruptedHistory.events.find(event=>event.activityTaskScheduledEventAttributes?.activityType?.name==='executeInvocation');
    assert.ok(execution,'The native execution Activity was scheduled');
    assert.ok(!interruptedHistory.events.some(event=>
      event.activityTaskCompletedEventAttributes?.scheduledEventId?.toString()===execution.eventId.toString()),
      'The native launch must happen before the execution Activity completion acknowledgement');
    second=await worker(t,root,server.address,id,'replacement-worker');
    await until(async()=>{
      const description=await workflow.describe();
      return description.raw.pendingActivities?.some(activity=>activity.activityType?.name==='executeInvocation'&&activity.attempt>=2);
    });
    assert.equal(readFileSync(join(invocation.directory,'child.json'),'utf8'),identity);
    writeFileSync(release,'continue');
    const result=await workflow.result();assert.equal(result.state,'completed');assert.equal(result.exitCode,0);
    assert.equal(readFileSync(launches,'utf8'),'writer','Retry must reuse the same native writer');
    assert.equal(readFileSync(completed,'utf8'),'one effect');
    assert.equal(readFileSync(join(invocation.directory,'child.json'),'utf8'),identity);
  }finally{
    await Promise.all([stop(first),stop(second)]);
    try{
      handle??=await adapter.find(invocation);
      if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
    }finally{
      if(workflow)await server.connection.withDeadline(Date.now()+5_000,()=>workflow.cancel()).catch(()=>{});
    }
  }
});

test('Temporal cancellation completion waits until the actual Herdr writer has stopped',{skip:herdrCoreSkip},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-cancel-')),server=await startTemporal();
  const client=new Client({connection:server.connection, namespace: server.namespace}),id=randomUUID(),adapter=new HerdrAdapter();
  const ready=join(root,'ready'),invocation={id,directory:join(root,'invocation'),cwd:root,executable:process.execPath,timeoutMs:90000,
    args:['-e',`require('node:fs').writeFileSync(${JSON.stringify(ready)},'running');setInterval(()=>{},100);`]};
  let child,handle,workflow;
  try{
    child=await worker(t,root,server.address,id,'worker');
    workflow=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[invocation]});
    await until(()=>existsSync(ready)&&existsSync(join(invocation.directory,'child.json')));
    handle=await adapter.find(invocation);assert.equal((await adapter.observe(handle)).state,'running');
    await workflow.cancel();await assert.rejects(workflow.result(),/cancel/i);
    assert.notEqual((await adapter.observe(handle)).state,'running',
      'Temporal must not acknowledge completed cancellation while its native source writer is still alive');
  }finally{
    await stop(child);
    try{
      handle??=await adapter.find(invocation);
      if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
    }finally{
      if(workflow)await server.connection.withDeadline(Date.now()+5_000,()=>workflow.cancel()).catch(()=>{});
    }
  }
});

test('cancellation after worker death retains cleanup responsibility until a replacement can stop the native writer',{skip:herdrCoreSkip},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-crash-cancel-')),server=await startTemporal();
  const client=new Client({connection:server.connection, namespace: server.namespace}),id=randomUUID(),adapter=new HerdrAdapter();
  const ready=join(root,'ready'),invocation={id,directory:join(root,'invocation'),cwd:root,executable:process.execPath,timeoutMs:90000,
    args:['-e',`require('node:fs').writeFileSync(${JSON.stringify(ready)},'running');setInterval(()=>{},100);`]};
  let first,workflowWorker,replacement,handle,workflow;
  try{
    first=await worker(t,root,server.address,id,'first-worker');
    workflow=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[invocation]});
    await until(()=>existsSync(ready)&&existsSync(join(invocation.directory,'child.json')));
    handle=await adapter.find(invocation);await stop(first);
    await until(async()=>{
      const description=await workflow.describe();
      return description.raw.pendingActivities?.some(activity=>activity.attempt>=2);
    });
    assert.equal((await adapter.observe(handle)).state,'running');
    await workflow.cancel();
    // Restore Workflow-task processing independently of Activity capacity. The
    // cancelled retry has no executing Activity to run its local catch/finally.
    workflowWorker=await worker(t,root,server.address,id,'workflow-only-worker',true);
    await until(async()=>{
      const history=await workflow.fetchHistory();
      const cancellation=history.events.findIndex(event=>event.workflowExecutionCancelRequestedEventAttributes);
      return cancellation>=0&&history.events.slice(cancellation+1).some(event=>event.workflowTaskCompletedEventAttributes);
    });
    assert.equal((await adapter.observe(handle)).state,'running','The fixture must still require actual native cleanup');
    assert.equal((await workflow.describe()).status.name,'RUNNING',
      'Processing cancellation must retain durable cleanup while no Activity worker can stop the surviving native writer');
    replacement=await worker(t,root,server.address,id,'replacement-worker');
    await assert.rejects(workflow.result(),/cancel/i);
    assert.notEqual((await adapter.observe(handle)).state,'running',
      'Completed cancellation must mean the replacement actually fenced the surviving writer');
  }finally{
    await Promise.all([stop(first),stop(workflowWorker),stop(replacement)]);
    try{
      handle??=await adapter.find(invocation);
      if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
    }finally{
      if(workflow)await server.connection.withDeadline(Date.now()+5_000,()=>workflow.cancel()).catch(()=>{});
    }
  }
});
