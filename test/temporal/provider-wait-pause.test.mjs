import '../require-harness.ts';
import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@temporalio/client';
import {Context} from '@temporalio/activity';
import {DefaultLogger,NativeConnection,Runtime} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {PROVIDER_WAIT_PAUSED} from '../../src/contracts/temporal-evidence-signatures.ts';
import {acquireDispatchSlot,executeInvocation,releaseDispatchSlot} from '../../src/temporal/activities.mjs';
import {service} from './service.mjs';

Runtime.install({logger:new DefaultLogger('WARN')});

for(const [cli,native] of [['Codex',{backend:{cli:'codex',model:testModel.modelId,reasoning:'low'}}],['Copilot',{nativeCopilot:true}]])
test(`a ready ${cli} retry stays held through a failed control read and stops on pause`,{timeout:5000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-provider-wait-control-'));
  const spec={id:randomUUID(),directory:root,cwd:root,executable:process.execPath,args:[],
    agent:{role:'developer',name:'Provider wait fixture'},...native};
  const control=()=>JSON.parse(readFileSync(join(root,'provider-wait-control.json'),'utf8'));
  let queries=0,stopped=false;
  t.mock.method(Context,'current',()=>({
    info:{workflowExecution:{workflowId:'owner',runId:'run'}},cancellationSignal:t.signal,heartbeat(){},
    client:{withDeadline:(_deadline,read)=>read(),workflow:{getHandle:(workflowId,runId)=>({
      query:async query=>{
        assert.deepEqual([workflowId,runId,query],['owner','run','controlState']);
        assert.equal(control().decision,undefined);
        if(++queries===1)throw Error('Controls temporarily unavailable');
        return {pausedByGoal:true,phase:'Pausing'};
      },
    })}},
  }));
  t.mock.method(HerdrAdapter.prototype,'launch',async (invocation,start)=>{
    await start();
    for(const suffix of ['','-ready'])writeFileSync(join(root,'provider-wait'+suffix+'.json'),JSON.stringify({id:spec.id,attempt:1}));
    return invocation;
  });
  t.mock.method(HerdrAdapter.prototype,'observe',async()=>({state:'running'}));
  t.mock.method(HerdrAdapter.prototype,'stop',async invocation=>{
    assert.equal(invocation.id,spec.id);
    assert.equal(control().decision,'pause');
    stopped=true;
  });
  const result=await executeInvocation(spec);
  assert.equal(result.failureCode,PROVIDER_WAIT_PAUSED);
  assert.equal(queries,2);
  assert.equal(stopped,true);
});

test('pausing a provider wait stops the invocation before reset and resumes through a new invocation', {timeout:60_000}, async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-provider-wait-pause-'));
  const owner={id:randomUUID(),directory:join(root,'invocation'),cwd:root,executable:process.execPath,args:[],
    agent:{role:'developer',name:'Provider wait fixture'},backend:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'}};
  const taskQueue=randomUUID(),started=Promise.withResolvers();
  let runs=0,stopped=false,cleaning=false;
  t.mock.method(HerdrAdapter.prototype,'launch',async (spec,beforeStart)=>{
    runs++;
    if(spec.id===owner.id){
      mkdirSync(spec.directory,{recursive:true});
      await beforeStart?.();
      writeFileSync(join(spec.directory,'provider-wait.json'),JSON.stringify({id:spec.id,provider:'claude',attempt:1,
        resumeAt:new Date(Date.now()+60*60_000).toISOString()}));
      started.resolve();
    }else{
      assert.equal(stopped,true);
      assert.notEqual(spec.directory,owner.directory);
    }
    return {...spec,address:'fixture'};
  });
  t.mock.method(HerdrAdapter.prototype,'observe',async spec=>spec.id===owner.id&&!stopped&&!cleaning
    ? {state:'running'} : {state:'completed',exitCode:0,directory:spec.directory});
  t.mock.method(HerdrAdapter.prototype,'stop',async spec=>{
    assert.equal(spec.id,owner.id);stopped=true;
  });
  const server=await service(root);
  let connection;
  try{
    connection=await NativeConnection.connect({address:server.address});
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue,workflowsPath:fileURLToPath(new URL('../../src/temporal/workflows.ts',import.meta.url)),
      activities:{acquireDispatchSlot,executeInvocation,releaseDispatchSlot,
        prepareResume:async spec=>{assert.equal(spec.id,owner.id);assert.equal(stopped,true);return {};}}});
    const client=new Client({connection:server.connection, namespace: server.namespace});
    await worker.runUntil(async()=>{
      const handle=await client.workflow.start('invocationProof',{workflowId:taskQueue,taskQueue,args:[owner]});
      try{
        await started.promise;
        await handle.executeUpdate('setAssignmentPaused',{args:[{paused:true,expectedRevision:0}]});
        const deadline=Date.now()+4000;
        do{
          if((await handle.query('controlState')).phase==='Paused')break;
          await delay(50);
        }while(Date.now()<deadline);
        assert.equal((await handle.query('controlState')).phase,'Paused');
        assert.equal(stopped,true);
        assert.equal(runs,1);
        assert.equal(JSON.parse(readFileSync(join(owner.directory,'provider-wait-control.json'),'utf8')).decision,'pause');
        await handle.executeUpdate('setAssignmentPaused',{args:[{paused:false,expectedRevision:1}]});
        assert.equal((await handle.result()).state,'completed');
        assert.equal(runs,2);
      }finally{cleaning=true;await handle.terminate('Fixture cleanup').catch(()=>{});}
    });
  }finally{await connection?.close();await server.close();}
});
