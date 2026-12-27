import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {assertRetainedContributionInvocation} from '../../src/temporal/contribution-input.mjs';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import {temporalFixtureCli} from '../../src/platform/temporal-fixture-path.ts';
import {factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();
const base='a'.repeat(40),candidates=['b'.repeat(40),'c'.repeat(40)],note='An empty projection prints null';

// #1146 took a reviewer's notes out of the repair input. An update stops the Developer of a running repair, and the ticket then
// compares the input it builds again with the one that Developer was launched with. A ticket from before #1146 must build the old one,
// or it fails for good with RetainedInvocationMismatch. Its recorded Review lacks the id 'keep-review-notes', which tells the two apart.
for(const older of [true,false])
  test(`a repair that ${older?'a worker before #1146':'the current worker'} started goes on after an update stops its Developer`,{timeout:120_000},async t=>{
    if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
    const root=mkdtempSync(join(tmpdir(),'hf-review-notes-upgrade-')),taskQueue=randomUUID();
    const server=await startTemporal(),connection=await NativeConnection.connect({address:server.address});
    t.after(()=>connection.close());
    const client=new Client({connection:server.connection,namespace:server.namespace});
    const project={id:'fixture',repo:root,target:'main',checks:[],maxRepairRounds:2,review:{firstPassVerifiers:2}};
    const spec=(id,role)=>({id,cwd:root,directory:join(root,id),executable:process.execPath,args:[],...(role?{agent:{role,name:role}}:{})});
    const manifest=directory=>join(directory,'invocation.json');
    const repairs=[];
    let candidate=base,reviewed=false,stopWorker;
    const activities={
      acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},readModelRetryWorktree:()=>null,stopInvocation:()=>'unstarted',
      prepareResume(invocation){
        // The comparison of the real activity.
        if(existsSync(manifest(invocation.directory)))
          assertRetainedContributionInvocation(invocation,JSON.parse(readFileSync(manifest(invocation.directory),'utf8')));
        return {paused:false,cancelled:false};
      },
      async executeInvocation(invocation){
        const {directory}=invocation;
        mkdirSync(directory,{recursive:true});
        writeFileSync(manifest(directory),JSON.stringify(invocation));
        // The check fails at integration, after both reviews of the first candidate passed.
        if(invocation.checkName)return {state:'completed',exitCode:reviewed&&candidate===candidates[0]?1:0,directory};
        if(invocation.agent?.role==='developer'){
          if(candidate!==base)repairs.push(invocation.stdin);
          if(repairs.length===1){
            stopWorker();
            return {state:'interrupted',directory};
          }
          candidate=candidates[repairs.length?1:0];
        }
        return {state:'completed',exitCode:0,directory};
      },
      readDeliveryBase:()=>base,workUndoesItself:()=>false,reviewCandidate:()=>({candidate}),
      preparePolicy:()=>({policyHash:'fixture',checks:[{...spec('unit'),checkName:'unit',checkTier:'full',runOnIntegration:true}]}),
      readVerification(invocation){
        reviewed=true;
        return {candidate,base,pass:true,status:'passed',findings:[],evidence:['Reviewed the candidate'],directory:invocation.directory,followUps:[note]};
      },
      deliverCandidate:()=>({status:'delivered',commit:candidate}),
    };
    const worker=async()=>createFactoryWorker({connection,namespace:server.namespace,taskQueue,...await factoryWorkflows(),activities});
    const before=await worker();
    stopWorker=()=>before.shutdown();
    const running=before.run();
    const ticket=await client.workflow.start('invocationProof',{workflowId:taskQueue,taskQueue,args:[
      {...spec('developer','developer'),stdin:'Complete the assignment.'},[],
      {invocation:spec('verifier','verifier'),base,project,repair:true,deliver:true,
        livePatches:livePatchIds.filter(id=>!older||id!=='keep-review-notes')}]});
    await running;
    assert.equal(repairs.length,1,'the update stopped the Developer of the repair');
    assert.equal(repairs[0].includes(note),older,'only a repair from before #1146 reads the notes');
    const result=await (await worker()).runUntil(()=>server.connection.withDeadline(Date.now()+60_000,()=>ticket.result()));
    assert.equal(result.delivery?.status,'delivered',JSON.stringify(result.verification));
    assert.equal(repairs.length,2);
    assert.equal(repairs[1].includes(note),older,'the repair goes on with the input it was started with');
    assert.deepEqual(result.followUps,[note]);
  });
