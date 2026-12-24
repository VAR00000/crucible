import '../require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {Client} from '@temporalio/client';
import {NativeConnection,Worker} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {ticketStatus} from '../../src/work/ticket-status.ts';
import {testModel} from '../../src/install/test-model.ts';
import {service} from './service.mjs';

// A power-off or Windows stop kills the Developer's process and the worker that observed it. The restarted worker finds the
// invocation gone and reports it interrupted without a result. The ticket must run the Developer again, not end Blocked.
const workflowsPath=fileURLToPath(new URL('../../src/temporal/workflows.ts',import.meta.url));

async function run(cli,{interruptions,hold,role='developer',launchFailure}={}){
  const root=mkdtempSync(join(tmpdir(),'hf-interrupted-developer-')),server=await service(root),taskQueue=randomUUID();
  const invocation={id:randomUUID(),directory:join(root,'invocation'),cwd:root,executable:process.execPath,args:[],stdin:'Implement the assignment.',
    agent:{role,name:role==='developer'?'Developer':'Orchestrator'},
    ...(cli==='copilot'?{nativeCopilot:true}:{backend:{cli,model:testModel.modelId,reasoning:'low'}})};
  const launches=[];
  let connection;
  try{
    connection=await NativeConnection.connect({address:server.address});
    const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,workflowsPath,activities:{
      acquireDispatchSlot:async()=>({admitted:true}),releaseDispatchSlot:async()=>{},readModelRetryWorktree:async()=>null,
      // The activity binds a stopped native session when asked to; a retry then continues it (all three backends).
      prepareResume:async(spec,_workflow,bind)=>bind?{nativeResume:{provider:cli,session:'session-1',required:true,directory:spec.directory,invocation:spec.id}}:{},
      async executeInvocation(spec){
        launches.push(spec);
        // The first launches end with no result record and no recorded failure: the process is gone.
        if(launches.length<=interruptions)return {state:'interrupted',directory:spec.directory,...(launchFailure?{launchFailure}:{})};
        return {state:'completed',exitCode:0,directory:spec.directory};
      },
    }});
    return await worker.runUntil(async()=>{
      const client=new Client({connection:server.connection,namespace:server.namespace});
      const workflowId=randomUUID();
      const handle=await client.workflow.start('invocationProof',{workflowId,taskQueue,args:[invocation]});
      let needs;
      if(hold){
        const deadline=Date.now()+20_000;
        let report;
        while(!report?.needs&&Date.now()<deadline){
          report=await handle.query('workflowReports').catch(()=>undefined);
          if(!report?.needs)await new Promise(resolve=>setTimeout(resolve,100));
        }
        needs=report?.needs;
        assert.ok(needs,'the spent budget holds for the owner');
        await handle.executeUpdate('amendAssignment',{args:[{hold:needs.id,expectedRevision:report.controlRevision,
          instruction:needs.ask.suggestions[0].amendment}]});
      }
      const result=await server.connection.withDeadline(Date.now()+30_000,()=>handle.result());
      const {events}=await handle.query('workflowReports');
      const history=await handle.fetchHistory();
      await Worker.runReplayHistory({workflowsPath},history,workflowId);
      return {result,launches,invocation,history,needs,events};
    });
  }finally{
    try{await connection?.close();}finally{await server.close();}
  }
}

/** The step while the last Developer run works: nothing was sent back in these tests, so it never reads as a repair (#1124). */
const stepOfLastRun=events=>ticketStatus({events:events.slice(0,events.findLastIndex(event=>event.stage==='Working')+1),paused:false,target:'main'}).step;

for(const cli of ['claude','codex','copilot'])
  test(`an interrupted ${cli} Developer runs again in its retained worktree instead of ending Blocked`,async()=>{
    const {result,launches,invocation,events}=await run(cli,{interruptions:1});
    assert.equal(result.state,'completed');
    assert.equal(result.exitCode,0);
    assert.equal(launches.length,2);
    assert.notEqual(launches[1].id,invocation.id,'the old invocation is fenced; the retry is a new one');
    assert.equal(launches[1].cwd,invocation.cwd,'the retry keeps the retained worktree');
    assert.match(launches[1].stdin,/Recover the interrupted native assignment/);
    assert.equal(launches[1].nativeResume?.session,'session-1','the retry continues the stopped native session');
    assert.equal(events.filter(event=>event.stage==='Working').length,2);
    assert.equal(stepOfLastRun(events),'Developer working');
  });

// Three runs in all: the third vanish holds, whatever the backend.
for(const cli of ['claude','codex','copilot'])
  test(`a ${cli} Developer interrupted three times holds for the owner, and the owner answer runs it again`,async()=>{
    const {result,launches,needs,events}=await run(cli,{interruptions:3,hold:true});
    assert.equal(needs.kind,'decision');
    assert.match(needs.reason,/interrupted 3 times without a result/);
    assert.equal(needs.ask.suggestions[0].label,'Run the Developer again');
    assert.equal(result.state,'completed');
    assert.equal(launches.length,4,'three interrupted runs, then the run the owner asked for');
    assert.match(launches[3].stdin,/Owner: the previous Developer runs were interrupted/);
    assert.equal(stepOfLastRun(events),'Developer working');
  });

test('a Developer that never started three times holds with the reason (#1164)',async()=>{
  const {launches,needs}=await run('claude',{interruptions:3,hold:true,launchFailure:'the disk is full'});
  assert.match(needs.reason,/interrupted 3 times without a result.* The last run never started: the disk is full\. Its worktree/);
  assert.equal(launches.length,4);
});

test('a Copilot turn that never started goes back to its owner with the reason instead of resuming for ever (#1164)',async()=>{
  const {result,launches}=await run('copilot',{interruptions:1,role:'orchestrator',launchFailure:'the disk is full'});
  assert.deepEqual([result.state,result.launchFailure,launches.length],['interrupted','the disk is full',1]);
});
