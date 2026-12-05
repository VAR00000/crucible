import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {mkdtempSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {HerdrAdapter} from '../../src/herdr.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {service,factoryWorkflows} from './service.mjs';

test('graceful Temporal worker replacement preserves the authorized native writer and reuses its result',{skip: herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-worker-shutdown-')),server=await service(root);
  const connection=await NativeConnection.connect({address:server.address});
  const client=new Client({connection:server.connection, namespace: server.namespace}),adapter=new HerdrAdapter(),id=randomUUID();
  const ready=join(root,'ready'),release=join(root,'release'),completed=join(root,'completed');
  const invocation={id,directory:join(root,'invocation'),cwd:root,executable:process.execPath,timeoutMs:90000,
    args:['-e',`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(ready)},'one writer');
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);fs.writeFileSync(${JSON.stringify(completed)},'finished');}},100);`]};
  let first,firstRun,firstStopped=false,handle,workflow;
  try{
    const options={connection,namespace:server.namespace,taskQueue:id,...await factoryWorkflows(),activities};
    first=await createFactoryWorker(options);firstRun=first.run();
    workflow=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[invocation]});
    const deadline=Date.now()+40000;
    while((!existsSync(ready)||!existsSync(join(invocation.directory,'child.json')))&&Date.now()<deadline)await setTimeout(100);
    assert.ok(existsSync(ready),'The real Herdr writer must start before its Temporal worker is replaced');
    handle=await adapter.find(invocation);assert.equal((await adapter.observe(handle)).state,'running');
    const identity=readFileSync(join(invocation.directory,'child.json'),'utf8');
    first.shutdown();await firstRun;firstStopped=true;
    assert.equal((await adapter.observe(handle)).state,'running',
      'Worker shutdown is infrastructure recovery, not authorization to cancel its native assignment');
    assert.equal((await workflow.describe()).status.name,'RUNNING');
    const replacement=await createFactoryWorker(options);
    const result=await replacement.runUntil(async()=>{
      writeFileSync(release,'continue');return workflow.result();
    });
    assert.equal(result.state,'completed');assert.equal(result.exitCode,0);
    assert.equal(readFileSync(ready,'utf8'),'one writer','Replacement must reconcile the same invocation instead of replaying its launch');
    assert.equal(readFileSync(completed,'utf8'),'finished');
    assert.equal(readFileSync(join(invocation.directory,'child.json'),'utf8'),identity);
  }finally{
    if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
    if(workflow)await workflow.cancel().catch(()=>{});
    if(first&&!firstStopped){first.shutdown();await firstRun;}
    await connection.close();await server.close();
  }
});
