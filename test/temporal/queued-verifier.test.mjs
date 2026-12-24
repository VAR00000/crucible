import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {readInvocationResult} from '../../src/agents/herdr.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {temporalFixtureCli} from '../../src/platform/temporal-fixture-path.ts';
import {observeTemporalCheckStarts} from '../../src/work/temporal-workflow-reports.ts';
import {factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();

// The live run's steps (#1124): the system ends the Verifier, and its next run waits for a place on the machine. A Copilot Verifier
// resumes inside its review workflow, so the ticket's last event still names the directory of the run that ended.
for(const copilot of [false,true])test(`a ${copilot?'Copilot':'Claude or Codex'} Verifier that waits for a place after an interruption reads queued, and reviewing once it runs`,{timeout:120_000},async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const root=mkdtempSync(join(tmpdir(),'hf-queued-verifier-')),taskQueue=randomUUID(),base='a'.repeat(40);
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const server=await startTemporal(),connection=await NativeConnection.connect({address:server.address});
  t.after(()=>connection.close());
  const client=new Client({connection:server.connection,namespace:server.namespace});
  const project={id:'fixture',repo:root,target:'main',checks:[],maxRepairRounds:1};
  const spec=id=>({id,cwd:root,directory:join(root,id),executable:process.execPath,args:[]});
  const waits=Promise.withResolvers(),runs=Promise.withResolvers(),finish=Promise.withResolvers();
  let reviews=0,open=false;
  const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,...await factoryWorkflows(),activities:{
    prepareResume:()=>({paused:false,cancelled:false}),
    readGoalPlan:()=>[{key:'only',effect:'change',dependencies:[]}],
    readGoalConcurrency:()=>1,acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
    prepareGoalOutcome:(_manifest,{key})=>[{...spec(key),stdin:'Complete the assignment.',agent:{role:'developer',name:'Developer'}},[],
      {invocation:{...spec(key+'-verifier'),agent:{role:'verifier',name:'Verifier'},...(copilot?{nativeCopilot:true}:{})},base,project,repair:true,deliver:true}],
    acquireDispatchSlot:invocation=>{
      if(invocation.agent?.role!=='verifier'||!reviews||open)return {admitted:true};
      waits.resolve();
      return {admitted:false,reason:'All places are taken.'};
    },releaseDispatchSlot:()=>{},
    async executeInvocation(invocation){
      mkdirSync(invocation.directory,{recursive:true});
      if(invocation.agent?.role==='verifier'){
        writeFileSync(join(invocation.directory,'started.json'),JSON.stringify({id:invocation.id,startedAt:new Date().toISOString()}));
        if(++reviews===1)return {state:'interrupted',directory:invocation.directory};
        runs.resolve();
        await finish.promise;
      }
      writeFileSync(join(invocation.directory,'result.json'),JSON.stringify({id:invocation.id,exitCode:0}));
      return {...readInvocationResult(invocation),directory:invocation.directory};
    },
    readDeliveryBase:()=>base,reviewCandidate:()=>({candidate:base}),preparePolicy:()=>({checks:[],policyHash:'fixture'}),
    readVerification:invocation=>({candidate:base,base,pass:true,status:'passed',findings:[],evidence:['Reviewed the candidate'],directory:invocation.directory}),
    prepareAggregateGoalReview:(_manifest,_outcomes,_identity,_unpublished,_retained,id)=>({invocation:{...spec(id),cwd:'aggregate'},candidate:base,target:base,fingerprint:id}),
    readAggregateGoalReview:(_manifest,prepared,directory)=>({status:'passed',pass:true,repairable:false,candidate:base,fingerprint:prepared.fingerprint,directory,findings:[],evidence:['Checked the goal']}),
  }});
  await worker.runUntil(async()=>{
    const goal=await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:root,sha256:'fixture'}]});
    const active=async workflowId=>{
      const view=await client.workflow.getHandle(workflowId).query('activeWorkerViews');
      return [...(view.invocation?[view.invocation]:[]),...(await Promise.all(view.children.map(active))).flat()];
    };
    const step=async()=>observeTemporalCheckStarts(await client.workflow.getHandle(taskQueue+'/outcome/only').query('workflowReports'),await active(taskQueue)).status.step;
    await waits.promise;
    assert.equal(await step(),'Verifier queued');
    open=true;
    await runs.promise;
    assert.equal(await step(),'Verifier reviewing');
    finish.resolve();
    await goal.result();
  });
});
