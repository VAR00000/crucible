import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,existsSync,openSync,closeSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout} from 'node:timers/promises';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {Worker} from '@temporalio/worker';
import {GitDelivery} from '../../../src/git.ts';
import {HerdrAdapter} from '../../../src/herdr.ts';
import {FactoryStore} from '../../../src/store.ts';
import {startRoutedIntakeTurn} from '../assignment-client.ts';
import {processConsoleTurn} from '../console-turn.mjs';
import {reconcileIntakeTurn} from '../intake-turn-client.ts';
import {postgresService,service} from './service.mjs';

async function until(check){
  const deadline=Date.now()+40000;
  while(Date.now()<deadline){if(await check())return;await setTimeout(100);}
  assert.fail('The expected native effect was not observed within the test observation window');
}
function worker(root,address,queue,name,workflowOnly=false){
  const logfile=openSync(join(root,name+'.log'),'a');
  const args=[fileURLToPath(new URL('./worker.mjs',import.meta.url)),address,queue,
    fileURLToPath(new URL('../workflows.ts',import.meta.url)),...(workflowOnly?['workflow-only']:[])];
  const child=spawn(process.execPath,args,
    {windowsHide:true,stdio:['ignore',logfile,logfile]});closeSync(logfile);return child;
}
async function stop(child){
  if(child&&child.exitCode===null&&child.signalCode===null){const exited=new Promise(done=>child.once('exit',done));child.kill('SIGKILL');await exited;}
}

for(const mode of ['cancel','resume','independent-pause','independent-cancel','nested','twice','child-self-resume','nested-self-resume','nested-self-cancel'])test(`a parent pause survives restart before ${mode}`,async()=>{
  const resume=mode!=='cancel';
  const nestedSelf=mode.startsWith('nested-self'),withdrawn=mode==='independent-cancel'||mode==='nested-self-cancel';
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-pause-')),id=randomUUID(),adapter=new HerdrAdapter();
  let server=await service(root),runner,workflow;
  const launched=join(root,'child-launched'),collected=join(root,'parent-collected'),release=join(root,'release'),finished=join(root,'finished');
  const childRelease=mode==='child-self-resume'||nestedSelf?join(root,'child-release'):release;
  const completed={id:randomUUID(),directory:join(root,'completed-child'),cwd:root,executable:process.execPath,
    args:['-e',`require('node:fs').appendFileSync(${JSON.stringify(finished)},'once')`]};
  const child={id:randomUUID(),directory:join(root,'child'),cwd:root,executable:process.execPath,timeoutMs:120000,
    args:['-e',`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(launched)},'child');
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(childRelease)}))clearInterval(timer);},100);`]};
  const parent={id,directory:join(root,'parent'),cwd:root,executable:process.execPath,timeoutMs:120000,
    args:['-e',`require('node:fs').writeFileSync(${JSON.stringify(collected)},'collected')`]};
  const blocker={...child,id:randomUUID(),directory:join(root,'blocker'),args:['-e',`const fs=require('node:fs');
    const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))clearInterval(timer);},100);`]};
  const middle={...parent,id:randomUUID(),directory:join(root,'middle'),args:['-e',"console.log('nested collection')"]};
  const tree=[{invocation:completed},{invocation:child},...(['independent-cancel','child-self-resume'].includes(mode)||nestedSelf?[{invocation:blocker}]:[])];
  let handle;
  try{
    runner=worker(root,server.address,id,'initial-worker');
    workflow=await new Client({connection:server.connection}).workflow.start('invocationProof',{
      workflowId:id,taskQueue:id,args:[parent,mode.startsWith('nested')?[{invocation:middle,children:tree}]:tree]});
    await until(()=>existsSync(launched));handle=await adapter.find(child);
    await until(async()=>{const candidate=await adapter.find(completed);return candidate&&(await adapter.observe(candidate)).state==='completed';});
    assert.equal((await adapter.observe(handle)).state,'running');
    if(nestedSelf){
      const independent=new Client({connection:server.connection}).workflow.getHandle(`${id}/${middle.id}`);
      await independent.signal('pause');await until(async()=>(await independent.query('controlState')).phase==='Paused');
      await independent.signal('resume');await until(()=>readFileSync(launched,'utf8')==='childchild');
      const current=(await independent.query('controlState')).children[1].workflowId;
      const descendant=new Client({connection:server.connection}).workflow.getHandle(current);
      if(withdrawn){await descendant.cancel();await assert.rejects(descendant.result(),/cancel/i);}
      writeFileSync(childRelease,'finish nested child');
      if(!withdrawn)assert.equal((await descendant.result()).exitCode,0);
    }
    if(mode==='child-self-resume'){
      const independent=new Client({connection:server.connection}).workflow.getHandle(`${id}/${child.id}`);
      await independent.signal('pause');await until(async()=>(await independent.query('controlState')).phase==='Paused');
      await independent.signal('resume');await until(()=>readFileSync(launched,'utf8')==='childchild');
      await independent.signal('pause');await until(async()=>(await independent.query('controlState')).phase==='Paused');
      writeFileSync(childRelease,'finish child');await independent.signal('resume');
      assert.equal((await independent.result()).exitCode,0);
      assert.equal(readFileSync(launched,'utf8'),'childchildchild');
    }
    if(mode==='independent-pause'){
      const independent=new Client({connection:server.connection}).workflow.getHandle(`${id}/${child.id}`);
      await independent.signal('pause');
      await until(async()=>(await independent.query('controlState')).phase==='Paused');
    }
    if(mode==='independent-cancel'){
      const independent=new Client({connection:server.connection}).workflow.getHandle(`${id}/${child.id}`);
      await independent.cancel();await assert.rejects(independent.result(),/cancel/i);
      await until(()=>existsSync(join(blocker.directory,'started.json')));
    }
    const runId=(await workflow.describe()).runId;
    await workflow.signal('pause');
    await until(async()=>{
      try{return (await workflow.query('controlState')).phase==='Paused';}
      catch(error){if(error.name==='QueryNotRegisteredError'||String(error).includes('not registered'))return false;throw error;}
    });
    assert.notEqual((await adapter.observe(handle)).state,'running','Acknowledged pause must fence the descendant');
    assert.equal(existsSync(collected),false,'Pausing children cannot release parent collection');
    await stop(runner);await server.close();server=await service(root);
    workflow=new Client({connection:server.connection}).workflow.getHandle(id);
    runner=worker(root,server.address,id,'replacement-worker');
    await until(async()=>(await workflow.query('controlState')).phase==='Paused');
    assert.equal((await workflow.describe()).runId,runId);
    assert.equal(readFileSync(launched,'utf8'),mode==='child-self-resume'?'childchildchild':nestedSelf?'childchild':'child','Recovery cannot restart explicitly paused work');
    assert.notEqual((await adapter.observe(handle)).state,'running');
    assert.equal(existsSync(collected),false);
    if(resume){
      if(mode==='twice'){
        await workflow.signal('resume');await until(()=>readFileSync(launched,'utf8')==='childchild');
        await workflow.signal('pause');await until(async()=>(await workflow.query('controlState')).phase==='Paused');
        assert.equal(existsSync(collected),false);assert.equal(readFileSync(finished,'utf8'),'once');
      }
      writeFileSync(release,'continue');await workflow.signal('resume');
      if(mode==='independent-pause'){
        await until(async()=>(await workflow.query('controlState')).children[1].workflowId!==`${id}/${child.id}`);
        const resumedChild=new Client({connection:server.connection}).workflow.getHandle((await workflow.query('controlState')).children[1].workflowId);
        await until(async()=>{
          try{return (await resumedChild.describe()).status.name==='COMPLETED'||(await resumedChild.query('controlState')).phase==='Paused';}
          catch(error){if(error.name==='WorkflowNotFoundError')return false;throw error;}
        });
        assert.equal((await resumedChild.query('controlState')).phase,'Paused','Parent resume must preserve the independent child pause');
        assert.equal(readFileSync(launched,'utf8'),'child');assert.equal(existsSync(collected),false);
        await resumedChild.signal('resume');
      }
      await until(()=>existsSync(collected));
      const result=await workflow.result();assert.equal(result.exitCode,0);
      assert.equal(readFileSync(finished,'utf8'),'once','Completed contribution must not execute twice');
      assert.equal(readFileSync(launched,'utf8'),mode==='independent-cancel'?'child':['twice','child-self-resume'].includes(mode)?'childchildchild':'childchild','Only unfinished authorized effects restart');
      const returned=mode.startsWith('nested')?result.contributions[0].contributions:result.contributions;
      assert.equal(returned.length,['independent-cancel','child-self-resume'].includes(mode)||nestedSelf?3:2);
      if(withdrawn)assert.equal(returned[1].state,'cancelled');
      else assert.ok(returned.every(item=>item.state==='completed'&&item.exitCode===0));
      if(!withdrawn)assert.notEqual(returned[1].directory,child.directory,'Restart uses a fresh invocation artifact directory');
    }else{await workflow.cancel();await assert.rejects(workflow.result(),/cancel/i);}
  }finally{
    if(workflow)await workflow.cancel().catch(()=>{});
    if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
    await stop(runner);await server.close();
  }
});

test('persisted Temporal history survives service restart without replaying the native effect',()=>nativeServiceRecovery(false));
test('a routed planning turn recovers its original Workflow and settles one reply after service restart',
  {skip:process.platform!=='win32'},async t=>{
    const externalAddress=process.env.HERDR_TEMPORAL_ADDRESS;
    delete process.env.HERDR_TEMPORAL_ADDRESS;
    try{await nativeServiceRecovery(false,t);}
    finally{if(externalAddress!==undefined)process.env.HERDR_TEMPORAL_ADDRESS=externalAddress;}
  });
test('a running native writer survives PostgreSQL loss and Temporal service recreation',
  {skip:process.env.HERDR_TEMPORAL_NATIVE_POSTGRES!=='1'&&'opt-in: replaces a private PostgreSQL service; set HERDR_TEMPORAL_NATIVE_POSTGRES=1',timeout:180_000},()=>nativeServiceRecovery(true));

async function nativeServiceRecovery(usePostgres,planning){
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-service-restart-')),id=randomUUID(),adapter=new HerdrAdapter();
  const postgres=usePostgres?postgresService(root,`herdr-temporal-test-${id}`):undefined;
  let port,server,child,handle,workflow,store,intake;
  const start=()=>postgres?.start()??service(root,{port});
  const release=join(root,'release'),launches=join(root,'launches');
  const repo=join(root,'repo'),storePath=join(root,'factory.sqlite');
  const reply={message:'The disposable README is ready for review.',notes:'Keep the source unchanged.',ready:true,
    brief:{outcome:'Review fixture README',acceptance:['Read the committed README'],dependencies:[]},
    plan:[{key:'read',outcome:'Read the committed README',effect:'result',acceptance:['Cite the README'],covers:[0],dependencies:[]}]};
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
    child=worker(root,server.address,id,'initial-worker');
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
    child=worker(root,server.address,id,'replacement-worker');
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
      assert.deepEqual(settled.messages,[...intake.messages,{role:'assistant',content:reply.message}]);
      assert.deepEqual(settled.brief,reply.brief);
      assert.deepEqual(settled.plan,reply.plan);
      assert.deepEqual(await resumeConsole(),settled);
      assert.deepEqual(history.events.flatMap(event=>event.activityTaskScheduledEventAttributes?.activityType?.name??[]),
        ['acquireDispatchSlot','executeInvocation','releaseDispatchSlot','retainIntakeReply']);
      assert.equal(await git.target(project),base);
      assert.equal(await git.command(repo,'status','--porcelain'),'');
      assert.equal(adapter.inspectInvocationProcesses(invocation),'NO_LIVE_PROCESSES');
      planning.diagnostic(JSON.stringify({workflowId,runId,invocation:id,terminal:handle.address,
        attempts:[originalActivity.attempt,reattached.attempt],reply:result.sha256,launches:1,recoveries}));
    }else{assert.equal(result.state,'completed');assert.equal(result.exitCode,0);}
    assert.equal(readFileSync(launches,'utf8'),'writer');
    assert.equal(readFileSync(join(invocation.directory,'child.json'),'utf8'),identity);
    const workflowsPath=fileURLToPath(new URL('../workflows.ts',import.meta.url));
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
      }finally{try{await server?.close();}finally{try{store?.close();}finally{postgres?.close();}}}
    }
  }
}

test('Temporal worker death after native launch reattaches the same writer before recording completion',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-recovery-')),server=await service(root);
  const client=new Client({connection:server.connection}),id=randomUUID(),adapter=new HerdrAdapter();
  const release=join(root,'release'),launches=join(root,'launches'),completed=join(root,'completed');
  const invocation={id,directory:join(root,'invocation'),cwd:root,executable:process.execPath,timeoutMs:90000,
    args:['-e',`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(launches)},'writer');
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);fs.writeFileSync(${JSON.stringify(completed)},'one effect');}},100);`]};
  let first,second,handle,workflow;
  try{
    first=worker(root,server.address,id,'first-worker');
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
    second=worker(root,server.address,id,'replacement-worker');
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
    if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
    if(workflow)await workflow.cancel().catch(()=>{});
    await stop(first);await stop(second);await server.close();
  }
});

test('Temporal cancellation completion waits until the actual Herdr writer has stopped',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-cancel-')),server=await service(root);
  const client=new Client({connection:server.connection}),id=randomUUID(),adapter=new HerdrAdapter();
  const ready=join(root,'ready'),invocation={id,directory:join(root,'invocation'),cwd:root,executable:process.execPath,timeoutMs:90000,
    args:['-e',`require('node:fs').writeFileSync(${JSON.stringify(ready)},'running');setInterval(()=>{},100);`]};
  let child,handle,workflow;
  try{
    child=worker(root,server.address,id,'worker');
    workflow=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[invocation]});
    await until(()=>existsSync(ready)&&existsSync(join(invocation.directory,'child.json')));
    handle=await adapter.find(invocation);assert.equal((await adapter.observe(handle)).state,'running');
    await workflow.cancel();await assert.rejects(workflow.result(),/cancel/i);
    assert.notEqual((await adapter.observe(handle)).state,'running',
      'Temporal must not acknowledge completed cancellation while its native source writer is still alive');
  }finally{
    if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
    if(workflow)await workflow.cancel().catch(()=>{});
    await stop(child);await server.close();
  }
});

test('cancellation after worker death retains cleanup responsibility until a replacement can stop the native writer',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-crash-cancel-')),server=await service(root);
  const client=new Client({connection:server.connection}),id=randomUUID(),adapter=new HerdrAdapter();
  const ready=join(root,'ready'),invocation={id,directory:join(root,'invocation'),cwd:root,executable:process.execPath,timeoutMs:90000,
    args:['-e',`require('node:fs').writeFileSync(${JSON.stringify(ready)},'running');setInterval(()=>{},100);`]};
  let first,workflowWorker,replacement,handle,workflow;
  try{
    first=worker(root,server.address,id,'first-worker');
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
    workflowWorker=worker(root,server.address,id,'workflow-only-worker',true);
    await until(async()=>{
      const history=await workflow.fetchHistory();
      const cancellation=history.events.findIndex(event=>event.workflowExecutionCancelRequestedEventAttributes);
      return cancellation>=0&&history.events.slice(cancellation+1).some(event=>event.workflowTaskCompletedEventAttributes);
    });
    assert.equal((await adapter.observe(handle)).state,'running','The fixture must still require actual native cleanup');
    assert.equal((await workflow.describe()).status.name,'RUNNING',
      'Processing cancellation must retain durable cleanup while no Activity worker can stop the surviving native writer');
    replacement=worker(root,server.address,id,'replacement-worker');
    await assert.rejects(workflow.result(),/cancel/i);
    assert.notEqual((await adapter.observe(handle)).state,'running',
      'Completed cancellation must mean the replacement actually fenced the surviving writer');
  }finally{
    if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
    if(workflow)await workflow.cancel().catch(()=>{});
    await stop(first);await stop(workflowWorker);await stop(replacement);await server.close();
  }
});
