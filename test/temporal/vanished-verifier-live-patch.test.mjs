import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {bundleWorkflowCode,NativeConnection,Worker} from '@temporalio/worker';
import {readInvocationResult} from '../../src/agents/herdr.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import {temporalFixtureCli} from '../../src/platform/temporal-fixture-path.ts';
import {factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();
const markers=history=>history.events.flatMap(event=>event.markerRecordedEventAttributes?.markerName==='core_patch'
  ?[Buffer.from(event.markerRecordedEventAttributes.details?.['patch-data']?.payloads?.[0]?.data??'').toString().match(/"id":"([^"]+)"/)?.[1]]:[]);

// #920: patched() answers false in any activation the SDK flags as replaying, and the query activations of a dashboard leave that flag set while
// a continuation after a child's completion runs, so a live task could take the old path for good and end the goal Blocked with no hold. The
// preparing Activity now records the decision in the Review input; the workflow never asks patched() for it, so no marker is written either.
// A Review prepared before that (no recorded decision) still uses the marker, which replays from its place in the history.
// 'verifier': one vanish, the Verifier runs again. 'hold': two vanishes, the ticket holds for the owner, whose answer runs the review once more.
// 'developer': the Developer's process vanishes once and runs again in its worktree. Each names the patch its decision used to ask for.
const scenarios={verifier:'retry-vanished-verifier',hold:'hold-vanished-verifier',developer:'resume-vanished-developer'};
for(const [scenario,patch] of Object.entries(scenarios))for(const recorded of [true,false])
  test(`a ${scenario==='developer'?'Developer':'Verifier'} that vanished ${scenario==='hold'?'twice holds for the owner':'once runs again'} `+(recorded?'on the decision the preparing Activity recorded, without a patch marker':'on the patch marker of a Review without one, and both histories replay'),
    {timeout:120_000},async t=>{
    if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
    const root=mkdtempSync(join(tmpdir(),'hf-live-patch-')),taskQueue=randomUUID(),base='a'.repeat(40);
    const server=await startTemporal(),connection=await NativeConnection.connect({address:server.address});
    t.after(()=>connection.close());
    const client=new Client({connection:server.connection,namespace:server.namespace});
    const project={id:'fixture',repo:root,target:'main',checks:[],maxRepairRounds:1};
    const spec=id=>({id,cwd:root,directory:join(root,id),executable:process.execPath,args:[]});
    const verifierRuns=[],developerRuns=[];
    const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,...await factoryWorkflows(),activities:{
      prepareResume:()=>({paused:false,cancelled:false}),
      readGoalPlan:()=>[{key:'only',effect:'change',dependencies:[]}],
      readGoalConcurrency:()=>1,acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
      prepareGoalOutcome:(_manifest,{key})=>[{...spec(key),stdin:'Complete the assignment.',agent:{role:'developer',name:'Developer'}},[],
        {invocation:{...spec(key+'-verifier'),agent:{role:'verifier',name:'Verifier'}},base,project,repair:true,deliver:true,
          ...(recorded?{livePatches:livePatchIds}:{})}],
      acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
      async executeInvocation(invocation){
        mkdirSync(invocation.directory,{recursive:true});
        if(invocation.agent?.role==='developer'){
          developerRuns.push(invocation.id);
          if(scenario==='developer'&&developerRuns.length===1)return {state:'interrupted',directory:invocation.directory};
        }
        if(invocation.agent?.role==='verifier'){
          verifierRuns.push(invocation.id);
          if(verifierRuns.length<=(scenario==='hold'?2:scenario==='verifier'?1:0))return {state:'interrupted',directory:invocation.directory};
        }
        writeFileSync(join(invocation.directory,'result.json'),JSON.stringify({id:invocation.id,exitCode:0}));
        return {...readInvocationResult(invocation),directory:invocation.directory};
      },
      readDeliveryBase:()=>base,reviewCandidate:()=>({candidate:base}),preparePolicy:()=>({checks:[],policyHash:'fixture'}),
      readVerification:invocation=>({candidate:base,base,pass:true,status:'passed',findings:[],evidence:['Reviewed the candidate'],directory:invocation.directory}),
      prepareAggregateGoalReview:(_manifest,_outcomes,_identity,_unpublished,_retained,id)=>({invocation:{...spec(id),cwd:'aggregate'},candidate:base,target:base,fingerprint:id}),
      readAggregateGoalReview:(_manifest,prepared,directory)=>({status:'passed',pass:true,repairable:false,candidate:base,fingerprint:prepared.fingerprint,directory,findings:[],evidence:['Checked the goal']}),
    }});
    const histories=await worker.runUntil(async()=>{
      const goal=await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:root,sha256:'fixture'}]});
      const ticket=client.workflow.getHandle(taskQueue+'/outcome/only');
      const done=goal.result();
      let answered=0;
      if(scenario==='hold')for(let settled=false;!settled;){
        settled=await Promise.race([done.then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),300))]);
        if(settled)break;
        const report=await ticket.query('workflowReports').catch(()=>undefined);
        const ask=report?.needs?.ask;
        if(!ask)continue;
        assert.equal(ask.suggestions[0].label,'Run the review again');
        await ticket.executeUpdate('answerHold',{args:[{hold:report.needs.id,answer:'A1',expectedRevision:report.controlRevision}]}).then(()=>answered++,()=>{});
      }
      const receipts=await done;
      if(scenario==='hold')assert.equal(answered,1,'the owner was asked once');
      assert.deepEqual((receipts.outcomes??receipts).map(receipt=>receipt.status),['Delivered']);
      return {goal:await goal.fetchHistory(),ticket:await client.workflow.getHandle(taskQueue+'/outcome/only').fetchHistory()};
    });
    if(scenario==='developer')assert.equal(developerRuns.length,2,'the Developer ran again after it vanished');
    else assert.equal(verifierRuns.length,scenario==='hold'?3:2,'the Verifier ran again after it vanished: '+verifierRuns.length);
    const asked=markers(histories.ticket);
    if(recorded)assert.ok(!asked.some(id=>livePatchIds.includes(id)),'no marker for a recorded decision: '+asked);
    else assert.ok(asked.includes(patch),'the marker is in the history: '+asked);
    const workflowBundle=await bundleWorkflowCode({workflowsPath:fileURLToPath(new URL('../../src/temporal/workflows.ts',import.meta.url))});
    await Worker.runReplayHistory({workflowBundle},histories.ticket,taskQueue+'/outcome/only');
    await Worker.runReplayHistory({workflowBundle},histories.goal,taskQueue);
  });
