import '../require-harness.ts';
import {caseOutcome} from '../case-fixture.ts';
import {herdrCoreSkip, dockerCiSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {Worker} from '@temporalio/worker';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {FactoryStore} from '../../src/store.ts';
import {startRoutedIntakeTurn} from '../../src/temporal/assignment-client.ts';
import {processConsoleTurn} from '../../src/temporal/console-turn.mjs';
import {reconcileIntakeTurn} from '../../src/temporal/intake-turn-client.ts';

import {postgresService,privateTemporalService} from './service.mjs';
import {until,worker,stop} from './recovery-worker.mjs';

test('persisted Temporal history survives service restart without replaying the native effect',{skip:herdrCoreSkip},t=>nativeServiceRecovery(t,false));
test('a routed planning turn recovers its original Workflow and settles one reply after service restart',
  {skip:herdrCoreSkip||process.platform!=='win32'},async t=>{
    const externalAddress=process.env.HERDR_TEMPORAL_ADDRESS;
    delete process.env.HERDR_TEMPORAL_ADDRESS;
    try{await nativeServiceRecovery(t,false,true);}
    finally{if(externalAddress!==undefined)process.env.HERDR_TEMPORAL_ADDRESS=externalAddress;}
  });
test('a running native writer survives PostgreSQL loss and Temporal service recreation',
  {skip:herdrCoreSkip||dockerCiSkip||process.env.HERDR_TEMPORAL_NATIVE_POSTGRES!=='1'&&'opt-in: replaces a private PostgreSQL service; set HERDR_TEMPORAL_NATIVE_POSTGRES=1',timeout:180_000},t=>nativeServiceRecovery(t,true));

async function nativeServiceRecovery(t,usePostgres,planning=false){
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-service-restart-')),id=randomUUID(),adapter=new HerdrAdapter();
  const postgres=usePostgres?postgresService(root,`herdr-temporal-test-${id}`):undefined;
  let port,server,child,handle,workflow,store,intake;
  const start=()=>postgres?.start()??privateTemporalService(root,{port});
  const release=join(root,'release'),launches=join(root,'launches');
  const repo=join(root,'repo'),storePath=join(root,'factory.sqlite');
  const reply={message:'The disposable README is ready for review.',notes:'Keep the source unchanged.',ready:true,
    brief:{outcome:'Review fixture README',acceptance:['Read the committed README'],dependencies:[]},
    plan:[{key:'read',outcome:caseOutcome('Read the committed README','Cite the README'),effect:'result',acceptance:['Cite the README'],covers:[0],dependencies:[]}]};
  const invocation={id,directory:join(root,'invocation'),cwd:planning?repo:root,executable:process.execPath,timeoutMs:usePostgres?150000:90000,
    args:['-e',`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(launches)},'writer');
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);
        if(process.argv[1])console.log(process.argv[1]);}},100);`,...(planning?[JSON.stringify(reply)]:[])]};
  const milliseconds=stamp=>Number(stamp.seconds)*1000+Number(stamp.nanos??0)/1e6;
  const identifies=activity=>activity.activityType?.name==='executeInvocation'&&activity.heartbeatDetails?.payloads?.some(payload=>{
    try{
      const details=JSON.parse(Buffer.from(payload.data??[]).toString());
      return details.invocation===id&&details.directory===invocation.directory;
    }catch{return false;}
  });
  try{
    const git=new GitDelivery(),project={id:'fixture',repo,target:'main',checks:[]};
    let base;
    if(planning){
      mkdirSync(repo);
      await git.command(repo,'init','-b','main');
      writeFileSync(join(repo,'README.md'),'# Recovery fixture\n');
      await git.command(repo,'add','README.md');
      await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid',
        '-c','commit.gpgsign=false','commit','-m','fixture');
      base=await git.target(project);
      store=new FactoryStore(storePath);
      store.registerProject(project);
      assert.deepEqual(store.fenceDrainedRepository(repo,'planning-recovery'),[]);
      assert.deepEqual(store.selectTemporalRoute(repo,'planning-recovery'),[]);
      intake=store.createIntake(project.id,'Plan a read-only README review');
    }
    server=await start();
    port=server.port;
    child=await worker(t,root,server.address,id,'initial-worker');
    let client=new Client({connection:server.connection}).workflow;
    workflow=planning?await startRoutedIntakeTurn(client,store,intake.id,intake.revision,id,invocation):
      await client.start('invocationProof',{workflowId:id,taskQueue:id,args:[invocation]});
    const workflowId=workflow.workflowId;
    await until(()=>existsSync(launches)&&existsSync(join(invocation.directory,'child.json')));
    handle=await adapter.find(invocation);const identity=readFileSync(join(invocation.directory,'child.json'),'utf8');
    const runId=(await workflow.describe()).runId;
    assert.equal(typeof runId,'string');assert.ok(runId.length>0);
    const admitted=planning?store.intake(intake.id).temporalTurn:undefined;
    if(planning){
      assert.equal(admitted.runId,runId);
      assert.equal(admitted.workflowId,workflowId);
      assert.equal((await reconcileIntakeTurn(client,store,intake.id)).pending,true);
    }
    let originalActivity;
    await until(async()=>{
      originalActivity=(await workflow.describe()).raw.pendingActivities?.find(identifies);
      return originalActivity?.lastStartedTime&&originalActivity.lastHeartbeatTime;
    });
    await stop(child);
    const previousContainer=postgres?.temporalContainer();
    postgres?.stopPostgres();
    await server.close();server=undefined;
    assert.equal((await adapter.observe(handle)).state,'running');
    assert.equal(readFileSync(join(invocation.directory,'child.json'),'utf8'),identity);
    assert.equal(readFileSync(launches,'utf8'),'writer');
    await postgres?.removeContainers();
    if(store){store.close();store=undefined;}
    server=await start();
    if(postgres)assert.notEqual(postgres.temporalContainer(),previousContainer);
    client=new Client({connection:server.connection}).workflow;
    workflow=client.getHandle(workflowId,runId,{followRuns:false});
    assert.equal((await workflow.describe()).runId,runId,'Restart must recover the existing workflow history');
    if(planning){
      assert.equal(server.address,admitted.address);
      store=new FactoryStore(storePath);
      assert.deepEqual(store.intake(intake.id).temporalTurn,admitted);
      assert.equal((await reconcileIntakeTurn(client,store,intake.id)).pending,true);
    }
    child=await worker(t,root,server.address,id,'replacement-worker');
    let reattached;
    await until(async()=>{
      reattached=(await workflow.describe()).raw.pendingActivities?.find(identifies);
      return reattached?.attempt>originalActivity.attempt&&reattached.lastStartedTime&&reattached.lastHeartbeatTime&&
        milliseconds(reattached.lastStartedTime)>milliseconds(originalActivity.lastStartedTime)&&
        milliseconds(reattached.lastHeartbeatTime)>milliseconds(reattached.lastStartedTime)&&
        milliseconds(reattached.lastHeartbeatTime)>milliseconds(originalActivity.lastHeartbeatTime);
    });
    assert.equal((await adapter.find(invocation))?.address,handle.address);
    assert.equal((await adapter.observe(handle)).state,'running');
    assert.equal(readFileSync(join(invocation.directory,'child.json'),'utf8'),identity);
    writeFileSync(release,'continue');
    const result=await server.connection.withDeadline(Date.now()+20_000,()=>workflow.result());
    const history=await workflow.fetchHistory();
    if(planning){
      await stop(child);child=undefined;
      await server.close();server=undefined;
      let recoveries=0;
      const resumed=await processConsoleTurn(store,root,intake.id,AbortSignal.timeout(30_000),async()=>{
        recoveries++;
        assert.deepEqual(store.intake(intake.id).temporalTurn,admitted);
        server=await start();
        assert.equal(server.address,admitted.address);
        return {address:server.address,namespace:admitted.namespace,taskQueue:admitted.taskQueue};
      });
      assert.equal(recoveries,1);
      const resumeConsole=()=>processConsoleTurn(store,root,intake.id,AbortSignal.timeout(10_000),
        async()=>assert.fail('Readback of the retained run must not start another Worker'));
      const settled=store.intake(intake.id);
      assert.equal(resumed.pending,false);
      assert.deepEqual(resumed.messages,settled.messages);
      assert.equal(settled.pending,false);
      assert.equal(settled.ready,true);
      assert.deepEqual(settled.temporalTurn,admitted);
      assert.equal(settled.temporalAdmission,undefined);
      assert.deepEqual(settled.messages,[...intake.messages,{role:'assistant',content:reply.message,ownerPending:true}]);
      assert.deepEqual(settled.brief,reply.brief);
      assert.deepEqual(settled.plan,reply.plan);
      assert.deepEqual(await resumeConsole(),settled);
      assert.deepEqual(history.events.flatMap(event=>event.activityTaskScheduledEventAttributes?.activityType?.name??[]),
        ['acquireDispatchSlot','executeInvocation','releaseDispatchSlot','retainIntakeReply']);
      assert.equal(await git.target(project),base);
      assert.equal(await git.command(repo,'status','--porcelain'),'');
      assert.equal(adapter.inspectInvocationProcesses(invocation),'NO_LIVE_PROCESSES');
      t.diagnostic(JSON.stringify({workflowId,runId,invocation:id,terminal:handle.address,
        attempts:[originalActivity.attempt,reattached.attempt],reply:result.sha256,launches:1,recoveries}));
    }else{assert.equal(result.state,'completed');assert.equal(result.exitCode,0);}
    assert.equal(readFileSync(launches,'utf8'),'writer');
    assert.equal(readFileSync(join(invocation.directory,'child.json'),'utf8'),identity);
    const workflowsPath=fileURLToPath(new URL('../../src/temporal/workflows.ts',import.meta.url));
    await Worker.runReplayHistory({workflowsPath},history,workflowId);
    writeFileSync(join(root,'proof.json'),JSON.stringify({workflow:workflowId,runId,invocation:id,identity:JSON.parse(identity),
      address:handle.address,storage:usePostgres?'postgresql':'sqlite',originalActivity,reattached,result,launches:1,replayed:true}));
  }finally{
    try{
      await stop(child);
    }finally{
      try{
        if(existsSync(join(invocation.directory,'invocation.json'))){
          handle??=await adapter.find(invocation);
          const retained=handle??{...invocation,address:`retained:${id}`};
          if((await adapter.observe(retained)).state==='running')await adapter.stop(retained);
        }
      // biome-ignore lint/nursery/noFloatingPromises: postgresService().close() is synchronous.
      }finally{try{await server?.close();}finally{try{store?.close();}finally{postgres?.close();}}}
    }
  }
}
