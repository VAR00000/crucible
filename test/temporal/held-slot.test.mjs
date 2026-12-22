import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {ApplicationFailure,defaultPayloadConverter} from '@temporalio/common';
import {Client} from '@temporalio/client';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {factoryWorkflows,service} from './service.mjs';
import {admitGoalSlot} from '../../src/temporal/goal-preparation.ts';
import {waitForActivityAdmission} from '../../src/temporal/goal-admission.ts';
import {releaseSourceSlot} from '../../src/temporal/source-slots.mjs';
import {connectTemporalWorker} from '../../src/temporal/worker-connection.mjs';

// With concurrency 1, a ticket waiting for the owner runs nothing, so an independent sibling runs meanwhile; the held
// ticket takes the slot back when it resumes.
test('a held ticket gives its slot to an independent sibling and takes it back on resume',{skip: herdrCoreSkip, timeout:300_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-held-slot-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'a.txt'),'a');await command('add','.');await command('commit','-m','base');
  const project={id:'held',repo,target:'main',checks:[{name:'unit',kind:'test',executable:process.execPath,args:['-e','']}],maxRepairRounds:3,concurrency:1};
  const base=await git.target(project),id=randomUUID();
  const common="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
  const outcome=async(name,verifierScript)=>{
    const workspace=await git.create(project,randomUUID(),join(root,name+'-workspace'));
    const role=(role,script)=>({id:id+'-'+name+'-'+role,directory:join(root,name+'-'+role),cwd:workspace.path,executable:process.execPath,args:['-e',common+script],timeoutMs:15000});
    return [role('developer',`fs.appendFileSync('${name}.txt','x');git('add','.');git('commit','-m','work');`),[],{
      invocation:role('verifier',verifierScript),base,project,repair:true,
      temporalRoute:{state:root,admission:'temporal',attempt:'fixture'},
    }];
  };
  // The first ticket's only finding is evidence no change can produce: it waits for the owner.
  const first=await outcome('first',`const input=fs.readFileSync(0,'utf8'),head=git('rev-parse','HEAD');
    console.log(JSON.stringify(input.includes('Accepted assignment amendments')?{candidate:head,pass:true,findings:[],evidence:['amended']}
      :{candidate:head,pass:false,findings:['The original RED run was never captured'],ledger:[{finding:1,historicalUnavailable:true,class:'criterion: RED'}],evidence:['read']}));`);
  const second=await outcome('second',"console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass:true,findings:[],evidence:['ok']}));");
  const server=await service(root);t.after(()=>server.close());
  const connection=await connectTemporalWorker(server.address);t.after(()=>connection.close());
  let firstRequests=0;
  const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),activities:{...activities,
    readGoalPlan:async()=>[{key:'first',effect:'change',dependencies:[]},{key:'second',effect:'change',dependencies:[]}],
    readGoalConcurrency:async()=>1,
    // The real repository slots: concurrency 1 for the project, with the held-ticket discount.
    acquireGoalSlot:async(_manifest,owner,wait)=>{
      const acquire=async()=>{
        // A ticket refused admission must keep its place even before it has a repository reservation.
        if(owner.endsWith('/first')&&++firstRequests<=2)return false;
        return admitGoalSlot(project,undefined,owner);
      };
      return wait?waitForActivityAdmission(acquire):acquire();
    },releaseGoalSlot:async(_manifest,owner)=>releaseSourceSlot(project,undefined,owner),
    prepareGoalOutcome:async(_manifest,item)=>({first,second})[item.key],
    prepareAggregateGoalReview:async()=>{throw ApplicationFailure.nonRetryable('no aggregate in this fixture');}}});
  const client=new Client({connection:server.connection, namespace: server.namespace});
  await worker.runUntil(async()=>{
    const handle=await client.workflow.start('goalWorkflow',{workflowId:id,taskQueue:id,args:[{path:'fixture',sha256:'fixture'}]});
    const held=client.workflow.getHandle(id+'/outcome/first');
    // The plan order puts the first ticket first; wait until it holds, then the sibling must finish meanwhile.
    let holding=false,siblingDone=false;
    for(let attempt=0;attempt<600&&!holding;attempt++){
      await delay(200);
      holding=(await held.query('workflowReports').catch(()=>undefined))?.needs?.kind==='decision';
    }
    assert.ok(holding,'the first ticket waits for the owner');
    for(let attempt=0;attempt<600&&!siblingDone;attempt++){
      await delay(200);
      const receipts=await handle.query('outcomeReceipts').catch(()=>[]);
      siblingDone=receipts.some(receipt=>receipt.key==='second');
    }
    assert.ok(siblingDone,'the sibling finished while the first ticket waited for the owner');
    assert.equal((await held.query('workflowReports')).needs?.kind,'decision','the first ticket still waits');
    const {events}=await handle.fetchHistory();
    const firstStart=events.findIndex(event=>event.startChildWorkflowExecutionInitiatedEventAttributes?.workflowId===held.workflowId);
    const yieldSlot=events.findIndex(event=>{
      const signal=event.workflowExecutionSignaledEventAttributes;
      const payload=signal?.input?.payloads?.[0];
      if(signal?.signalName!=='outcomeHold'||!payload)return false;
      const request=defaultPayloadConverter.fromPayload(payload);
      return request.workflowId===held.workflowId&&request.held===true;
    });
    const siblingStart=events.findIndex(event=>event.startChildWorkflowExecutionInitiatedEventAttributes?.workflowId===id+'/outcome/second');
    assert.ok(firstStart>=0&&firstStart<yieldSlot&&yieldSlot<siblingStart,
      `Expected the first ticket to yield before its sibling started (first=${firstStart}, hold=${yieldSlot}, sibling=${siblingStart})`);
    await held.signal('amend','A failing run on the pre-fix commit is accepted as RED evidence.');
    const receipts=await handle.result();
    assert.equal((Array.isArray(receipts)?receipts:receipts.outcomes).length,2);
    const resumed=(await held.fetchHistory()).events;
    const grant=resumed.findIndex(event=>event.workflowExecutionSignaledEventAttributes?.signalName==='holdResumeGranted');
    const executions=resumed.flatMap((event,index)=>event.activityTaskScheduledEventAttributes?.activityType?.name==='executeInvocation'?[index]:[]);
    assert.equal(executions.length,2);
    assert.ok(executions[0]<grant&&grant<executions[1],'the resumed Developer waits for its slot to be granted');
  });
});
