import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import * as realActivities from '../../src/temporal/activities.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {Context} from '@temporalio/activity';
import {NativeConnection} from '@temporalio/worker';
import {readInvocationResult} from '../../src/agents/herdr.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {temporalFixtureCli} from '../../src/platform/temporal-fixture-path.ts';
import {factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();

// The day-in-the-life walk (#61, run 49701735227): a power-off kills the Verifier of a goal, and the Factory pause (each pause and resume in
// a NEW worker) lands around the vanished run. The Verifier runs again and then holds, whenever the pause comes and on every backend: a
// Copilot Verifier used to be resumed in place for ever (a launch record that never came made the resume fail for ever).
// 'unlaunched': the Copilot Verifier's process vanished after its manifest and before any launch record, and the real prepareResume reads it.
for(const copilot of [false,true,'unlaunched'])for(const [name,timing] of [['a pause the moment the first Verifier vanishes','with'],['a pause after the first Verifier vanished','after'],
  ['a pause while the first Verifier runs','during'],['a pause while the first Verifier vanished and a restart of the worker','restart'],['restarts of the worker while the first Verifier runs','running']])
  test('a two-ticket goal whose '+(copilot==='unlaunched'?'Copilot (no launch record) ':copilot?'Copilot ':'')+'Verifier vanishes '+(copilot?'four times':'twice')+' runs the Verifier again across '+name,{timeout:120_000},async t=>{
    if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
    const root=mkdtempSync(join(tmpdir(),'hf-vanished-pause-')),taskQueue=randomUUID(),base='a'.repeat(40);
    const server=await startTemporal(),connection=await NativeConnection.connect({address:server.address});
    t.after(()=>connection.close());
    const client=new Client({connection:server.connection,namespace:server.namespace});
    const project={id:'fixture',repo:root,target:'main',checks:[],maxRepairRounds:1};
    const spec=id=>({id,cwd:root,directory:join(root,id),executable:process.execPath,args:[]});
    const verifierRuns=[];
    const release=Promise.withResolvers();
    const maxVanishes=copilot?4:2;
    let vanishes=0,resumes=0;
    const activities={
      // A native resume of a process that left its manifest and its launch record: nothing to restore. Without a launch record, the real one decides.
      prepareResume:copilot==='unlaunched'?(...args)=>{resumes++;return realActivities.prepareResume(...args);}:()=>{resumes++;return {paused:false,cancelled:false};},
      readGoalPlan:()=>['first','second'].map(key=>({key,effect:'change',dependencies:[]})),
      readGoalConcurrency:()=>2,acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
      prepareGoalOutcome:(_manifest,{key})=>[{...spec(key),stdin:'Complete the assignment.',agent:{role:'developer',name:'Developer'}},[],
        {invocation:{...spec(key+'-verifier'),agent:{role:'verifier',name:'Verifier'},...(copilot?{nativeCopilot:true}:{})},base,project,repair:true,deliver:true}],
      acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
      async executeInvocation(invocation){
        mkdirSync(invocation.directory,{recursive:true});
        if(invocation.agent?.role==='verifier'&&invocation.directory.includes('first')){
          verifierRuns.push(invocation.id);
          if(copilot==='unlaunched')writeFileSync(join(invocation.directory,'invocation.json'),JSON.stringify(invocation));
          // The real wrapper writes started.json before the role runs, so a power-off of a running Verifier leaves it.
          else if(copilot)writeFileSync(join(invocation.directory,'started.json'),JSON.stringify({id:invocation.id,startedAt:new Date().toISOString()}));
          if(vanishes<maxVanishes){
            if(vanishes===0&&timing!=='after'){
              const signal=Context.current().cancellationSignal;
              await Promise.race([release.promise,new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason??Error('Cancelled'))))]);
            }
            vanishes++;return {state:'interrupted',directory:invocation.directory};
          }
        }
        writeFileSync(join(invocation.directory,'result.json'),JSON.stringify({id:invocation.id,exitCode:0}));
        return {...readInvocationResult(invocation),directory:invocation.directory};
      },
      readDeliveryBase:()=>base,reviewCandidate:()=>({candidate:base}),preparePolicy:()=>({checks:[],policyHash:'fixture'}),
      readVerification:invocation=>({candidate:base,base,pass:true,status:'passed',findings:[],evidence:['Reviewed the candidate'],directory:invocation.directory}),
      prepareAggregateGoalReview:(_manifest,_outcomes,_identity,_unpublished,_retained,id)=>({invocation:{...spec(id),cwd:'aggregate'},candidate:base,target:base,fingerprint:id}),
      readAggregateGoalReview:(_manifest,prepared,directory)=>({status:'passed',pass:true,repairable:false,candidate:base,fingerprint:prepared.fingerprint,directory,findings:[],evidence:['Checked the goal']}),
    };
    const generation=()=>createFactoryWorker({connection,namespace:server.namespace,taskQueue,...factoryWorkflowsCache,activities});
    const factoryWorkflowsCache=await factoryWorkflows();
    const until=async(label,read,ms=30_000)=>{
      for(const deadline=Date.now()+ms;Date.now()<deadline;await new Promise(resolve=>setTimeout(resolve,100))){
        const value=await Promise.resolve().then(read).catch(()=>undefined);
        if(value)return value;
      }
      assert.fail('timed out: '+label+' verifier runs '+verifierRuns.length+' vanishes '+vanishes);
    };
    const handle=client.workflow.getHandle(taskQueue);
    const tickets=['first','second'].map(key=>client.workflow.getHandle(taskQueue+'/outcome/'+key));
    const setPaused=async paused=>{
      const control=await handle.query('controlState');
      return handle.executeUpdate('setAssignmentPaused',{args:[{paused,expectedRevision:control.controlRevision}]});
    };
    await (await generation()).runUntil(async()=>{
      await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:root,sha256:'fixture'}]});
      await until('a Verifier running',()=>verifierRuns.length>0||undefined);
      if(timing==='running'){await setPaused(true);}
      else if(timing==='during'){await setPaused(true);release.resolve();}
      else if(timing==='with'){const paused=setPaused(true);release.resolve();await paused;}
      else{release.resolve();await until('the first Verifier vanished',()=>vanishes>0||undefined);await setPaused(true);}
    });
    if(timing==='running')await (await generation()).runUntil(async()=>{
      await until('the goal paused',async()=>(await handle.query('controlState')).pausedByUser||undefined);
      release.resolve();
    });
    if(timing!=='after')await (await generation()).runUntil(async()=>{
      await until('the goal paused',async()=>(await handle.query('controlState')).pausedByUser||undefined);
    });
    await (await generation()).runUntil(async()=>{
      await setPaused(false);
      await until('the Verifier ran again',()=>verifierRuns.length>=2||undefined,30_000);
      let answers=0;
      const seen=new Set();
      const done=handle.result();
      for(let settled=false;!settled;){
        settled=await Promise.race([done.then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),300))]);
        if(settled)break;
        for(const ticket of tickets){
          const report=await ticket.query('workflowReports').catch(()=>undefined);
          const ask=report?.needs?.ask;
          if(!ask||seen.has(report.needs.id))continue;
          seen.add(report.needs.id);
          assert.equal(ask.suggestions[0].label,'Run the review again');
          await ticket.executeUpdate('answerHold',{args:[{hold:report.needs.id,answer:'A1',expectedRevision:report.controlRevision}]}).then(()=>answers++,()=>{});
        }
      }
      const goal=await handle.result();
      assert.deepEqual((goal.outcomes??goal).map(receipt=>receipt.status),['Delivered','Delivered']);
      assert.equal(answers,1);
      // A Copilot Verifier resumes in place once per run (the first vanish), the second vanish goes to the ticket, whose rerun is a new run that
      // resumes in place once more; the fourth vanish goes to the ticket again, which holds.
      assert.ok(verifierRuns.length>maxVanishes,'the Verifier ran after its last vanish: '+verifierRuns.length);
      if(copilot)assert.ok(resumes>0,'the first vanish resumed in place');
    });
  });

// A Copilot Verifier that vanished resumes in place once per run, then goes back to its ticket. One that ended with a recorded failure (its
// deadline, a stop during cleanup) or a stop (the native-interrupt repair cases) still resumes its own native session in place, as before, and the review is not run again by the ticket.
for(const [shape,interrupted] of [['a recorded deadline',{failure:'The invocation deadline passed',failureCode:'INVOCATION_DEADLINE'}],
  ['a recorded cleanup failure',{failure:'Native activity changed during completion cleanup'}],['a recorded stop',{stopRequested:true}]])
test('a Copilot Verifier interrupted with '+shape+' resumes its native session in place',{timeout:120_000},async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const root=mkdtempSync(join(tmpdir(),'hf-failed-verifier-')),taskQueue=randomUUID(),base='a'.repeat(40);
  const server=await startTemporal(),connection=await NativeConnection.connect({address:server.address});
  t.after(()=>connection.close());
  const client=new Client({connection:server.connection,namespace:server.namespace});
  const project={id:'fixture',repo:root,target:'main',checks:[],maxRepairRounds:1};
  const spec=id=>({id,cwd:root,directory:join(root,id),executable:process.execPath,args:[]});
  const verifierRuns=[],resumed=[];
  const activities={
    prepareResume:invocation=>{resumed.push(invocation.id);return {paused:false,cancelled:false};},
    readGoalPlan:()=>[{key:'first',effect:'change',dependencies:[]}],
    readGoalConcurrency:()=>1,acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
    prepareGoalOutcome:(_manifest,{key})=>[{...spec(key),stdin:'Complete the assignment.',agent:{role:'developer',name:'Developer'}},[],
      {invocation:{...spec(key+'-verifier'),agent:{role:'verifier',name:'Verifier'},nativeCopilot:true},base,project,repair:true,deliver:true}],
    acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
    async executeInvocation(invocation){
      mkdirSync(invocation.directory,{recursive:true});
      if(invocation.agent?.role==='verifier'){
        verifierRuns.push(invocation.id);
        if(verifierRuns.length===1){
          writeFileSync(join(invocation.directory,'started.json'),'{}');
          return {state:'interrupted',directory:invocation.directory,...interrupted};
        }
      }
      writeFileSync(join(invocation.directory,'result.json'),JSON.stringify({id:invocation.id,exitCode:0}));
      return {...readInvocationResult(invocation),directory:invocation.directory};
    },
    readDeliveryBase:()=>base,reviewCandidate:()=>({candidate:base}),preparePolicy:()=>({checks:[],policyHash:'fixture'}),
    readVerification:invocation=>({candidate:base,base,pass:true,status:'passed',findings:[],evidence:['Reviewed the candidate'],directory:invocation.directory}),
    prepareAggregateGoalReview:(_manifest,_outcomes,_identity,_unpublished,_retained,id)=>({invocation:{...spec(id),cwd:'aggregate'},candidate:base,target:base,fingerprint:id}),
    readAggregateGoalReview:(_manifest,prepared,directory)=>({status:'passed',pass:true,repairable:false,candidate:base,fingerprint:prepared.fingerprint,directory,findings:[],evidence:['Checked the goal']}),
  };
  const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,...await factoryWorkflows(),activities});
  await worker.runUntil(async()=>{
    const handle=await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:root,sha256:'fixture'}]});
    const goal=await server.connection.withDeadline(Date.now()+90_000,()=>handle.result());
    assert.deepEqual((goal.outcomes??goal).map(receipt=>receipt.status),['Delivered']);
  });
  assert.ok(resumed.length>0,'the interrupted Verifier session was restored: '+resumed);
  assert.equal(verifierRuns.length,2,'the Verifier resumed once and was not re-run by its ticket: '+verifierRuns.length);
});

// What the pause-and-resume tests above cannot reach (the review's own ticket never resumes a reviewer there): the real prepareResume of a
// native reviewer whose process vanished between its manifest and its launch record launched nothing, so there is nothing to restore. It
// used to throw "Resume launch remains unacknowledged" on every retry, for ever. A launch still resolving (a record or a process) still waits.
test('prepareResume of a Copilot Verifier with a manifest and no launch record has nothing to restore; a launch still resolving waits',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-unlaunched-verifier-'));
  const invocation={id:randomUUID(),cwd:root,directory:join(root,'verifier'),executable:process.execPath,args:[],nativeCopilot:true,agent:{role:'verifier',name:'Verifier'}};
  mkdirSync(invocation.directory,{recursive:true});
  writeFileSync(join(invocation.directory,'invocation.json'),JSON.stringify(invocation));
  assert.deepEqual(await realActivities.prepareResume(invocation,undefined),{paused:false,cancelled:false,checkpoint:undefined});
  // A launch still resolving (a child record) is not fenced and not restored: the Activity retries.
  const resolving={...invocation,id:randomUUID(),directory:join(root,'resolving')};
  mkdirSync(resolving.directory,{recursive:true});
  writeFileSync(join(resolving.directory,'invocation.json'),JSON.stringify(resolving));
  writeFileSync(join(resolving.directory,'child.json'),'{}');
  await assert.rejects(realActivities.prepareResume(resolving,undefined),/Resume launch remains unacknowledged/);
});
