import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {setTimeout} from 'node:timers/promises';
import {Client} from '@temporalio/client';
import {asyncLocalStorage} from '@temporalio/activity';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {HerdrAdapter} from '../../src/herdr.ts';
import {retainInvocationInput} from '../../src/invocation-input.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {service,factoryWorkflows} from './service.mjs';

test('invocation Activity heartbeats during pending native launch and observation', async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const id=randomUUID(),invocation={id,directory:'fixture-directory'};
  const launched=Promise.withResolvers(),observing=Promise.withResolvers(),observed=Promise.withResolvers();
  const beats=[];
  t.mock.method(HerdrAdapter.prototype,'launch',()=>launched.promise);
  t.mock.method(HerdrAdapter.prototype,'observe',()=>{
    observing.resolve();
    return observed.promise;
  });
  const context={info:{attempt:1},cancellationSignal:new AbortController().signal,heartbeat:details=>beats.push(details)};
  const running=asyncLocalStorage.run(context,()=>activities.executeInvocation(invocation));
  let launchBeats,observeBeats;
  try{
    t.mock.timers.tick(2000);
    launchBeats=beats.length;
    launched.resolve({...invocation,address:'fixture'});
    await observing.promise;
    const before=beats.length;
    t.mock.timers.tick(2000);
    observeBeats=beats.length-before;
  }finally{
    launched.resolve({...invocation,address:'fixture'});
    observed.resolve({state:'completed',exitCode:0});
    await running;
  }
  assert.ok(launchBeats>=2,'Heartbeats begin before native launch returns');
  assert.ok(observeBeats>=2,'Heartbeats continue while native observation is pending');
  const completedBeats=beats.length;
  t.mock.timers.tick(2000);
  assert.equal(beats.length,completedBeats,'The Activity releases its heartbeat timer on completion');
  assert.ok(beats.every(beat=>beat.invocation===id&&beat.directory===invocation.directory));
});

test('a pause racing a successful native completion retains an open paused workflow',{skip: herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-pause-completion-')),server=await service(root);
  const connection=await NativeConnection.connect({address:server.address}),id=randomUUID();
  const client=new Client({connection:server.connection, namespace: server.namespace}),ready=join(root,'ready'),release=join(root,'release');
  const invocation={id,directory:join(root,'owner'),cwd:root,executable:process.execPath,args:['-e','console.log("completed once")']};
  let workflow;
  try{
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),
      activities:{...activities,executeInvocation:async spec=>{
        const result=await activities.executeInvocation(spec);writeFileSync(ready,'observed');
        while(!existsSync(release))await setTimeout(50);
        return result;
      }}});
    workflow=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[invocation]});
    await worker.runUntil(async()=>{
      const until=async check=>{const end=Date.now()+20000;while(Date.now()<end){if(await check())return;await setTimeout(50);}assert.fail('Expected control state');};
      await until(()=>existsSync(ready));await workflow.signal('pause');
      await until(async()=>(await workflow.query('controlState')).phase==='Pausing');
      writeFileSync(release,'acknowledge completion');
      await until(async()=>(await workflow.describe()).status.name!=='RUNNING'||(await workflow.query('controlState')).phase==='Paused');
      assert.equal((await workflow.describe()).status.name,'RUNNING','A successful completion cannot discard an accepted pause');
      assert.equal((await workflow.query('controlState')).phase,'Paused');
      assert.equal((await new HerdrAdapter().observe(await new HerdrAdapter().find(invocation))).state,'completed');
      await workflow.cancel();await assert.rejects(workflow.result(),/cancel/i);
    });
  }finally{
    writeFileSync(release,'finish');if(workflow)await workflow.cancel().catch(()=>{});
    await connection.close();await server.close();
  }
});

for(const cancel of [false,true])test(`a Temporal parent receives its child result before ${cancel?'cancellation':'executing collection'}`,{skip: herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-child-')),server=await service(root);
  const connection=await NativeConnection.connect({address:server.address});
  const client=new Client({connection:server.connection, namespace: server.namespace}),id=randomUUID(),evidence=join(root,'contribution');
  const child={id:randomUUID(),directory:join(root,'child'),cwd:root,executable:process.execPath,timeoutMs:15000,
    args:['-e',`require('node:fs').writeFileSync(${JSON.stringify(evidence)},'child evidence');console.log('child evidence')`]};
  const parent={id,directory:join(root,'parent'),cwd:root,executable:process.execPath,timeoutMs:15000,
    stdin:'Assess returned evidence.',
    args:['-e',`const fs=require('node:fs'),assert=require('node:assert/strict');
      const input=fs.readFileSync(0,'utf8');assert.ok(input.startsWith('Assess returned evidence.'));
      const reports=JSON.parse(input.split('Returned contributions:\\n')[1]);
      assert.equal(reports.length,1);assert.equal(reports[0].state,'completed');assert.equal(reports[0].exitCode,0);
      assert.match(fs.readFileSync(require('node:path').join(reports[0].directory,'stdout.log'),'utf8'),/child evidence/);
      assert.equal(fs.readFileSync(${JSON.stringify(evidence)},'utf8'),'child evidence');
      ${cancel?`fs.writeFileSync(${JSON.stringify(join(root,'collecting'))},'ready');setInterval(()=>{},100);`:''}`]};
  try{
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),activities});
    const workflow=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[parent,[{invocation:child}]]});
    if(cancel){
      await worker.runUntil(async()=>{
        const deadline=Date.now()+30000;
        while(!existsSync(join(root,'collecting'))&&Date.now()<deadline)await setTimeout(50);
        assert.ok(existsSync(join(root,'collecting')),'The parent must consume child evidence before cancellation');
        await workflow.cancel();await assert.rejects(workflow.result(),/cancel/i);
        const adapter=new HerdrAdapter(),handle=await adapter.find(parent);
        assert.notEqual((await adapter.observe(handle)).state,'running','Cleanup must use the actual augmented parent manifest');
      });
      return;
    }
    const result=await worker.runUntil(()=>workflow.result());
    assert.equal(result.exitCode,0,'Collection requires the child effect before the parent executes');
    assert.equal(result.contributions.length,1);assert.equal(result.contributions[0].directory,child.directory);
    assert.equal(result.contributions[0].state,'completed');assert.equal(result.contributions[0].exitCode,0);
    const history=await workflow.fetchHistory();
    assert.equal(history.events.filter(e=>e.childWorkflowExecutionCompletedEventAttributes).length,1,
      'The contribution must be a real retained Child Workflow');
  }finally{
    const adapter=new HerdrAdapter();
    for(const invocation of [parent,child])if(existsSync(join(invocation.directory,'invocation.json'))){
      const handle=await adapter.find(invocation);if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
    }
    await connection.close();await server.close();
  }
});

test('Temporal activity completion requires observed Herdr execution, not a launch receipt',{skip: herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-invocation-')),server=await service(root);
  const connection=await NativeConnection.connect({address:server.address});
  const client=new Client({connection:server.connection, namespace: server.namespace}),id=randomUUID(),marker=join(root,'completed');
  const invocation=retainInvocationInput({id,directory:join(root,'invocation'),cwd:root,executable:process.execPath,stdin:'observed completion',
    args:['-e',`setTimeout(()=>{const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(marker)},fs.readFileSync(0));},500)`],timeoutMs:15000});
  let worker;
  try{
    worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),activities});
    const result=await worker.runUntil(()=>client.workflow.execute('invocationProof',{workflowId:id,taskQueue:id,args:[invocation]}));
    assert.equal(result.state,'completed','A launch receipt cannot complete the Temporal assignment activity');
    assert.equal(result.exitCode,0);assert.equal(readFileSync(marker,'utf8'),'observed completion');
    assert.equal(result.directory,invocation.directory);
    assert.equal(readFileSync(join(invocation.directory,'invocation.json'),'utf8'),JSON.stringify(invocation));
    const handle=await new HerdrAdapter().find(invocation);
    assert.equal((await new HerdrAdapter().observe(handle)).state,'completed');
  }finally{
    if(existsSync(join(invocation.directory,'invocation.json'))){
      const adapter=new HerdrAdapter(),handle=await adapter.find(invocation);
      if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
    }
    await connection.close();await server.close();
  }
});

test('Temporal retries a lost Core launch acknowledgement without another writer', {skip: herdrCoreSkip}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-launch-ack-'));
  const id = randomUUID(), launched = join(root, 'launched'), release = join(root, 'release');
  const invocation = { id, directory: join(root, 'invocation'), cwd: root, executable: process.execPath, timeoutMs: 60_000,
    args: ['-e', `const fs = require('node:fs'); fs.appendFileSync(${JSON.stringify(launched)}, 'writer');
      const timer = setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) clearInterval(timer); }, 100);`] };
  const adapter = new HerdrAdapter(), command = HerdrAdapter.prototype.command;
  let launches = 0, lostAddress;
  t.mock.method(HerdrAdapter.prototype, 'command', async function (args) {
    const result = await command.call(this, args);
    if (args[0] === 'run' && args.includes(`factory-invocation=${id}`) && ++launches === 1) {
      lostAddress = result.address;
      throw Error('Fixture dropped the Core launch acknowledgement');
    }
    return result;
  });

  const server = await service(root);
  try {
    const connection = await NativeConnection.connect({ address: server.address });
    try {
      const client = new Client({ connection: server.connection, namespace: server.namespace }).workflow;
      const worker = await createFactoryWorker({ connection, namespace: server.namespace, taskQueue: id, activities,
        ...await factoryWorkflows() });
      const waitFor = async predicate => {
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          if (await predicate()) return;
          await setTimeout(100);
        }
        assert.fail('Expected launch recovery evidence did not arrive');
      };
      await worker.runUntil(async () => {
        const workflow = await client.start('invocationProof', { workflowId: id, taskQueue: id, args: [invocation] });
        const childReceipt = join(invocation.directory, 'child.json');
        await waitFor(() => lostAddress && existsSync(launched) && existsSync(childReceipt));
        const identity = readFileSync(childReceipt, 'utf8');
        await waitFor(async () => (await workflow.describe()).raw.pendingActivities?.some(activity =>
          activity.activityType?.name === 'executeInvocation' && activity.attempt >= 2 &&
          activity.heartbeatDetails?.payloads?.some(payload => {
            const receipt = JSON.parse(Buffer.from(payload.data).toString());
            return receipt.invocation === id && receipt.directory === invocation.directory;
          })));
        const handle = await adapter.find(invocation);
        assert.equal(handle?.address, lostAddress);
        assert.equal((await adapter.observe(handle)).state, 'running');
        assert.equal(readFileSync(childReceipt, 'utf8'), identity);
        writeFileSync(release, 'continue');
        const result = await workflow.result();
        assert.equal(result.state, 'completed');
        assert.equal(result.exitCode, 0);
        assert.equal(launches, 1);
        assert.equal(readFileSync(launched, 'utf8'), 'writer');
      });
    } finally {
      try {
        const handle = await adapter.find(invocation);
        if (handle) await adapter.stop(handle);
      } finally { await connection.close(); }
    }
  } finally { await server.close(); }
});
