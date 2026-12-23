import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {Context} from '@temporalio/activity';
import {NativeConnection,Runtime,DefaultLogger} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {GB} from '../../src/runtime/parallelism.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {admitDispatch,dispatchTicket} from '../../src/temporal/dispatch-slots.mjs';
import {privateTemporalService,factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();

Runtime.install({logger:new DefaultLogger('WARN')});
const until=async predicate=>{const end=Date.now()+30000;while(Date.now()<end){if(await predicate())return;await setTimeout(50);}assert.fail('Amended execution was not observed');};
const amendmentActivities={...activities,acquireDispatchSlot(invocation,owner,workflowId){
  // Both writers must be active before the fixture sends an amendment.
  return admitDispatch({repo:invocation.cwd,owner,kind:'agent',ticket:dispatchTicket(workflowId),
    sample:{cores:4,totalMemory:16*GB,freeMemory:10*GB,cpu:0.2,at:Date.now()}});
}};
async function stopFixtureInvocations(root){
  const adapter=new HerdrAdapter();
  for(const entry of readdirSync(root,{withFileTypes:true})){
    const manifest=join(root,entry.name,'invocation.json');
    if(!entry.isDirectory()||!existsSync(manifest))continue;
    const invocation=JSON.parse(readFileSync(manifest,'utf8')),handle=await adapter.find(invocation);
    if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
  }
}

export function reviewAmendmentCase(){
test('an amendment during review reaches fresh verification and subsequent repair',{skip:herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-amend-review-')),repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'Baseline');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={repo,target:'main'},base=await git.target(project),workspace=await git.create(project,randomUUID(),join(root,'owner'));
  const started=join(root,'review-started'),release=join(root,'review-release'),launches=join(root,'author-launches');
  const author={id:randomUUID(),directory:join(root,'author'),cwd:workspace.path,executable:process.execPath,timeoutMs:60000,
    stdin:'Document the original contract.',args:['-e',`const fs=require('node:fs'),cp=require('node:child_process'),input=fs.readFileSync(0,'utf8');
      fs.appendFileSync(${JSON.stringify(launches)},'author\\n');
      fs.writeFileSync('README.md',input.includes('Document the revised contract')?'Revised contract.':'Original contract.');
      if(input.includes('Repair attempt'))fs.appendFileSync('README.md',' Usage example.');
      cp.execFileSync('git',['add','.']);cp.execFileSync('git',['commit','-m','candidate']);`]};
  const reviewer={id:randomUUID(),directory:join(root,'reviewer'),cwd:workspace.path,executable:process.execPath,timeoutMs:60000,
    stdin:'Independently verify the documentation.',args:['-e',`const fs=require('node:fs'),assert=require('node:assert/strict'),input=fs.readFileSync(0,'utf8');
      const candidate=JSON.parse(input.split('Verification candidate:\\n')[1]).candidate;
      fs.writeFileSync(${JSON.stringify(started)},'started');
      while(!fs.existsSync(${JSON.stringify(release)}))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);
      assert.match(input,/Document the revised contract/);
      const content=fs.readFileSync('README.md','utf8');assert.match(content,/Revised contract/);
      const pass=content.includes('Usage example');console.log(JSON.stringify({candidate,pass,
        findings:pass?[]:['Required usage example is missing'],evidence:['Inspected revised contract and required example']}));`]};
  const server=await startTemporal(),connection=await NativeConnection.connect({address:server.address}),client=new Client({connection:server.connection, namespace: server.namespace});
  let workflow;
  try{
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:author.id,...await factoryWorkflows(),activities:amendmentActivities});
    await worker.runUntil(async()=>{
      workflow=await client.workflow.start('invocationProof',{workflowId:author.id,taskQueue:author.id,args:[author,[],{invocation:reviewer,base,repair:true}]});
      await until(()=>existsSync(started));await workflow.signal('amend','Document the revised contract.');
      await until(async()=>(await workflow.query('controlState')).revision===1);
      writeFileSync(release,'continue');
      const result=await workflow.result();assert.equal(result.verification.pass,true);assert.equal(result.repairs,1);
      assert.equal(result.amendment.revision,1);assert.notEqual(result.verification.directory,reviewer.directory);
      assert.equal(readFileSync(launches,'utf8'),'author\nauthor\nauthor\n');
      assert.equal(readFileSync(join(workspace.path,'README.md'),'utf8'),'Revised contract. Usage example.');
      assert.equal(result.verification.candidate,await git.candidate(workspace.path));assert.equal(await git.target(project),base);
    });
  }finally{
    writeFileSync(release,'finish');if(workflow)await workflow.cancel().catch(()=>{});
    await stopFixtureInvocations(root);
    await connection.close();
  }
});

}

const scenarios={running:'preserves an unrelated sibling',paused:'retains its pause across worker replacement',
  ancestor:'inherits its parent correction',completed:'reassesses a completed child after a newer parent correction',
  nested:'reassesses a completed subtree after a parent correction','parent-resume':'retains a queued correction across parent replacement',
  'service-restart':'retains a queued correction across service restart and parent replacement',
  'pause-race':'retains a newer pause and both queued corrections during fencing'};
export function contributorAmendmentCase(mode){
test(`amending a contributor ${scenarios[mode]}`,{skip:herdrCoreSkip},async t=>{
  const restart=mode==='service-restart',race=mode==='pause-race',reparent=mode==='parent-resume'||restart,paused=mode==='paused'||reparent||race,nested=mode==='nested',completed=mode==='completed'||nested,ancestor=mode==='ancestor'||completed;
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-amend-')),repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'Baseline');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={repo,target:'main'},base=await git.target(project);
  const changed=await git.create(project,randomUUID(),join(root,'changed')),other=await git.create(project,randomUUID(),join(root,'other'));
  const ready=join(root,'ready'),revised=join(root,'revised'),latest=join(root,'latest'),release=join(root,'release'),adapter=new HerdrAdapter();
  const fenced=join(root,'fenced'),acknowledge=join(root,'acknowledge');
  const child={id:randomUUID(),directory:join(root,'child-invocation'),cwd:changed.path,executable:process.execPath,stdin:'Original assignment',timeoutMs:90000,
    args:['-e',`const fs=require('node:fs'),assert=require('node:assert/strict'),input=fs.readFileSync(0,'utf8');
      if(input.includes('Return corrected output')){assert.equal(fs.readFileSync('draft.txt','utf8'),'preserved draft');
        ${race?"assert.match(input,/Retain the draft and the corrected output after resume/);":''}
        fs.writeFileSync('result.txt',input.includes('Use latest output')?'latest':'corrected');
        fs.writeFileSync(input.includes('Use latest output')?${JSON.stringify(latest)}:${JSON.stringify(revised)},'done');}
      else{fs.writeFileSync('draft.txt','preserved draft');fs.writeFileSync(${JSON.stringify(ready)},'ready');setInterval(()=>{},100);}`]};
  const sibling={id:randomUUID(),directory:join(root,'sibling-invocation'),cwd:other.path,executable:process.execPath,timeoutMs:90000,
    args:['-e',`const fs=require('node:fs');fs.appendFileSync('sibling.txt','once');
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))clearInterval(timer);},100);`]};
  const owner={id:randomUUID(),directory:join(root,'owner-invocation'),cwd:repo,executable:process.execPath,
    args:['-e',`const fs=require('node:fs'),assert=require('node:assert/strict'),input=fs.readFileSync(0,'utf8');
      assert.match(input,/Accepted human corrections/);const returned=JSON.parse(input.split('Returned contributions:\\n')[1]);
      assert.equal(returned[0].amendment.source,'accepted-human-control');
      assert.match(returned[0].amendment.instructions.join(' '),${completed?'/Use latest output/':'/Return corrected output/'});
      ${completed?"assert.match(returned[0].amendment.instructions.join(' '),/Use latest output/);":''}
      assert.equal(fs.readFileSync(${JSON.stringify(join(changed.path,'result.txt'))},'utf8'),${JSON.stringify(completed?'latest':'corrected')})`]};
  const middle={id:randomUUID(),directory:join(root,'middle'),cwd:repo,executable:process.execPath,args:['-e',"console.log('Collected descendant evidence')"]};
  let server=await (restart?privateTemporalService(root):startTemporal()),connection=await NativeConnection.connect({address:server.address}),client=new Client({connection:server.connection, namespace: server.namespace});
  let workflow;
  try{
    const options={connection,namespace:server.namespace,taskQueue:owner.id,...await factoryWorkflows(),
      activities:race?{...amendmentActivities,stopInvocation:async invocation=>{
        await activities.stopInvocation(invocation);
        if(invocation.id===child.id){writeFileSync(fenced,'stopped');await until(()=>{Context.current().heartbeat();return existsSync(acknowledge);});}
      }}:amendmentActivities};
    const worker=await createFactoryWorker(options);
    workflow=await client.workflow.start('invocationProof',{workflowId:owner.id,taskQueue:owner.id,args:[owner,[nested?{invocation:middle,children:[{invocation:child}]}:{invocation:child},{invocation:sibling}]]});
    let previous,siblingRecord;
    let assignment=client.workflow.getHandle(`${owner.id}/${nested?middle.id+'/':''}${child.id}`);
    const finish=async()=>{
      await until(()=>existsSync(completed?latest:revised));
      assert.notEqual(processIdentity(previous.childPid),previous.childIdentity,'Old source writer must be fenced before amendment');
      if(!ancestor&&!reparent){
        assert.equal(readFileSync(join(sibling.directory,'child.json'),'utf8'),siblingRecord);
        assert.equal((await adapter.observe(await adapter.find(sibling))).state,'running');
      }
      writeFileSync(release,'complete sibling');const result=await workflow.result();
      assert.equal(result.exitCode,0);assert.equal(result.contributions[0].exitCode,0);
      const leaf=nested?result.contributions[0].contributions[0]:result.contributions[0];
      assert.notEqual(leaf.directory,child.directory);
      assert.equal(leaf.amendment.revision,completed||race?2:1);
      if(race)assert.deepEqual(leaf.amendment.instructions,['Return corrected output while preserving the draft.','Retain the draft and the corrected output after resume.']);
      assert.equal(readFileSync(join(other.path,'sibling.txt'),'utf8'),ancestor||reparent?'onceonce':'once');
      assert.equal(readFileSync(join(changed.path,'draft.txt'),'utf8'),'preserved draft');
      assert.equal(await git.target(project),base);
    };
    await worker.runUntil(async()=>{
      try{await until(()=>existsSync(ready)&&existsSync(join(child.directory,'child.json'))&&existsSync(join(sibling.directory,'child.json')));}
      catch(error){
        const siblings=[assignment,client.workflow.getHandle(`${owner.id}/${sibling.id}`)];
        const reports=await server.connection.withDeadline(Date.now()+3000,()=>Promise.allSettled(siblings.map(handle=>handle.query('workflowReports'))));
        t.diagnostic(JSON.stringify(reports));
        throw error;
      }
      previous=JSON.parse(readFileSync(join(child.directory,'child.json'),'utf8'));
      siblingRecord=readFileSync(join(sibling.directory,'child.json'),'utf8');
      if(completed){
        await assignment.signal('amend','Return corrected output while preserving the draft.');
        const collected=nested?client.workflow.getHandle(`${owner.id}/${middle.id}`):assignment;
        await until(async()=>(await collected.describe()).status.name==='COMPLETED');
      }
      if(paused&&!race){await assignment.signal('pause');await until(async()=>(await assignment.query('controlState')).phase==='Paused');}
      await (ancestor?workflow:assignment).signal('amend',completed?'Use latest output instead of the earlier correction.':'Return corrected output while preserving the draft.');
      if(race){
        await until(()=>existsSync(fenced));assert.equal((await assignment.query('controlState')).phase,'Pausing');
        await assignment.signal('pause');await assignment.signal('amend','Retain the draft and the corrected output after resume.');
        writeFileSync(acknowledge,'allow cleanup acknowledgment');
      }
      if(paused){
        await until(async()=>{const state=await assignment.query('controlState');return state.phase==='Paused'&&state.pendingAmendments===(race?2:1);});
        assert.equal((await assignment.query('controlState')).phase,'Paused');assert.equal(existsSync(revised),false);
        if(reparent){await workflow.signal('pause');await until(async()=>(await workflow.query('controlState')).phase==='Paused');}
      }else await finish();
    });
    if(restart){
      const runId=(await workflow.describe()).runId;
      await connection.close();await server.close();server=await privateTemporalService(root);
      connection=await NativeConnection.connect({address:server.address});client=new Client({connection:server.connection, namespace: server.namespace});
      options.connection=connection;workflow=client.workflow.getHandle(owner.id);
      assert.equal((await workflow.describe()).runId,runId);
    }
    if(paused){const replacement=await createFactoryWorker(options);await replacement.runUntil(async()=>{
      if(reparent){
        assert.equal((await workflow.query('controlState')).phase,'Paused');await workflow.signal('resume');
        const prior=assignment.workflowId;
        await until(async()=>{const state=await workflow.query('controlState');return state.children[0].workflowId!==prior;});
        assignment=client.workflow.getHandle((await workflow.query('controlState')).children[0].workflowId);
        await until(async()=>{try{return (await assignment.query('controlState')).phase==='Paused';}catch(error){if(error.name==='WorkflowNotFoundError')return false;throw error;}});
        const retained=await assignment.query('controlState');
        assert.equal(retained.pausedByUser,true);assert.equal(retained.pendingAmendments,1);assert.equal(retained.revision,0);
      }
      assert.equal((await assignment.query('controlState')).phase,'Paused');assert.equal(existsSync(revised),false);
      await assignment.signal('resume');await finish();
    });}
  }finally{
    writeFileSync(acknowledge,'finish cleanup');
    writeFileSync(release,'finish');if(workflow)await workflow.cancel().catch(()=>{});
    await stopFixtureInvocations(root);
    await connection.close();if(restart)await server.close();
  }
});
}
