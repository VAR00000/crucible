import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {DashboardData} from '../../src/dashboard/dashboard-data.ts';
import {GitDelivery} from '../../src/project/git.ts';
import {retireIntake} from '../../src/work/intake-workflow.ts';
import {FactoryStore} from '../../src/store.ts';
import {startRoutedIntakeTurn} from '../../src/temporal/assignment-client.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {retainIntakeReply} from '../../src/temporal/activities.mjs';
import {runTemporalWorker} from '../../src/temporal/worker-host.mjs';
import {WatchQueue} from '../../src/superagent/watch-queue.ts';
import {watchObservation} from '../../src/superagent/watch-events.ts';
import {nowBoard,projectBlocks} from '../../tools/dashboard/view.js';
import {executeFixtureCommand,factoryWorkflows,service} from './service.mjs';

test('the worker settles completed planning turns without opening the dashboard',{timeout:120_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-dashboard-planning-recovery-')),taskQueue=randomUUID();
  const server=await service(root);
  t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});
  t.after(()=>connection.close());
  await new GitDelivery().command(root,'init','-b','main');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  const data=new DashboardData(root,'http://127.0.0.1/');
  t.after(()=>{data.close();store.close();});
  store.registerProject({id:'fixture',repo:root,target:'main',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(root,taskQueue),[]);
  assert.deepEqual(store.selectTemporalRoute(root,taskQueue),[]);
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,...await factoryWorkflows(),
    activities:{executeInvocation:async invocation=>{
      entered.resolve();
      await release.promise;
      return executeFixtureCommand(invocation);
    },retainIntakeReply,
      acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{}}});
  const client=new Client({connection:server.connection,namespace:server.namespace}).workflow;
  const completed=[];
  await worker.runUntil(async()=>{
    for (const missing of [false,true]) {
      const intake=store.createIntake('fixture',missing?'Broken planning artifact':'Recoverable planning reply');
      const id=randomUUID(),directory=join(data.artifactRoot(intake.id),'planning',id);
      const reply={message:'Which format should I use?',notes:'Waiting on format',ready:false};
      const invocation={id,directory,cwd:root,executable:process.execPath,
        args:['-e','console.log('+JSON.stringify(JSON.stringify(reply))+')'],stdin:'Plan this.',timeoutMs:15000};
      const handle=await startRoutedIntakeTurn(client,store,intake.id,intake.revision,taskQueue,invocation);
      if(!missing)try{
        await entered.promise;
        const snapshot=await data.refresh();
        assert.deepEqual(snapshot.running.map(goal=>[goal.id,goal.state]),[[intake.id,'planning']]);
      }finally{release.resolve();}
      const result=await handle.result();
      assert.equal((await handle.describe()).status.name,'COMPLETED');
      assert.ok(result.path,JSON.stringify(result));
      if(missing)unlinkSync(result.path);
      assert.deepEqual([store.intake(intake.id).pending,store.intake(intake.id).messages.length],[true,1]);
      completed.push(intake.id);
    }
  });
  const stop=new AbortController();
  const ready=Promise.withResolvers();
  const recovering=runTemporalWorker({store,state:root,address:server.address,namespace:server.namespace,taskQueue,
    identity:randomUUID(),signal:stop.signal,onReady:ready.resolve,superviseDashboard:false});
  try{
    await Promise.race([ready.promise,recovering]);
    const deadline=AbortSignal.timeout(15_000);
    await Promise.race([recovering,(async()=>{
      const queue=new WatchQueue(root);
      try {
        while(completed.some(id=>store.intake(id).pending||
          !queue.wakeEventsAfter(0).events.some(event=>event.kind==='needs-owner'&&queue.superagents.event(event.id).event.goal===id)))
          await delay(100,undefined,{signal:deadline});
      }finally{queue.close();}
    })()]);
  }finally{stop.abort();await recovering;}
  const preview=await data.refresh(undefined,undefined,{readOnly:true});
  assert.deepEqual(preview.running,[],'a read-only preview stops the timers for closed turns');
  const snapshot=preview;
  const [recoverable,missing]=completed.map(id=>store.intake(id));
  assert.deepEqual(snapshot.running,[]);
  assert.equal(recoverable.pending,false);
  assert.equal(recoverable.messages.at(-1)?.content,'Which format should I use?');
  assert.equal(snapshot.needsYou.find(goal=>goal.id===recoverable.id)?.step,'Waiting for your reply');
  assert.equal(missing.pending,false);
  assert.match(missing.lastError,/planning reply could not be recovered/i);
  assert.equal(snapshot.needsYou.find(goal=>goal.id===missing.id)?.step,'Planning failed');
  const board=nowBoard(snapshot,projectBlocks(snapshot));
  assert.equal(board[0].rows.filter(row=>row.goal.id===missing.id).length,1);
  const queue=new WatchQueue(root);
  try{
    const ownerEvents=id=>queue.wakeEventsAfter(0).events.filter(event=>event.kind==='needs-owner'&&queue.superagents.event(event.id).event.goal===id);
    for(const id of completed)assert.equal(ownerEvents(id).length,1);
    queue.observe(watchObservation(snapshot));
    for(const id of completed)assert.equal(ownerEvents(id).length,1);
  }finally{queue.close();}
  assert.equal((await retireIntake(store,missing,'discard')).ok,true);
  await data.refresh();
  assert.equal(store.intake(recoverable.id).messages.length,2,'repeated reads apply the reply once');
});
