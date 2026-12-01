import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {temporalFixtureCli} from '../../../src/temporal-fixture-path.ts';

test('Temporal replays a recorded goal with release-era admission timers', {timeout:60_000}, async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  let sdk;
  try{sdk=[await import('@temporalio/client'),await import('@temporalio/worker'),await import('./service.mjs'),await import('../create-worker.mjs')];}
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
  try{sdk=[await import('@temporalio/client'),await import('@temporalio/worker'),await import('./service.mjs'),await import('../create-worker.mjs')];}
  catch(error){
    if(['EPERM','EACCES','ERR_MODULE_NOT_FOUND'].includes(error.code)&&/node_modules[\\/]|@temporalio\//.test(error.message))
      return t.skip(`Temporal SDK is unavailable: ${error.message.split('\n')[0]}`);
    throw error;
  }
  const [{Client},{NativeConnection},{factoryWorkflows,service},{createFactoryWorker}]=sdk;
  const {waitForActivityAdmission,notifySlotChange}=await import('../goal-admission.ts');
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
