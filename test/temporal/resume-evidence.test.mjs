import '../require-harness.ts';
import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {readCodexResumeRollout} from '../../src/agents/codex-instructions.ts';
import {setTimeout} from 'node:timers/promises';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {asyncLocalStorage} from '@temporalio/activity';
import {Client} from '@temporalio/client';
import {NativeConnection,Worker} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {claudeTranscriptPath} from '../../src/agents/claude-worker.ts';
import {nativeWorkerJournalPath} from '../../src/agents/native-worker.ts';
import {acquireDispatchSlot,prepareResume,releaseDispatchSlot} from '../../src/temporal/activities.mjs';
import {service} from './service.mjs';

async function proveResumeDispatch(root,invocation,binding){
  const server=await service(root),taskQueue=randomUUID();
  const workflowsPath=fileURLToPath(new URL('../../src/temporal/workflows.ts',import.meta.url));
  let connection;
  try{
    connection=await NativeConnection.connect({address:server.address});
    let attempts=0;
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue,workflowsPath,activities:{acquireDispatchSlot,prepareResume,releaseDispatchSlot,
      async executeInvocation(spec){
        if(++attempts===1){
          assert.deepEqual(spec,invocation);
          return {state:'interrupted',directory:spec.directory};
        }
        assert.equal(attempts,2);
        assert.notEqual(spec.id,invocation.id);
        assert.notEqual(spec.directory,invocation.directory);
        assert.equal(spec.cwd,invocation.cwd);
        assert.deepEqual(spec.nativeResume,binding);
        return {state:'completed',exitCode:0,directory:spec.directory};
      },
    }});
    const workflowId=randomUUID();
    await worker.runUntil(async()=>{
      const client=new Client({connection:server.connection, namespace: server.namespace});
      const run=await client.workflow.start('invocationProof',{workflowId,taskQueue,args:[invocation]});
      const result=await server.connection.withDeadline(Date.now()+20_000,()=>run.result());
      assert.equal(result.state,'completed');
      assert.deepEqual(result.execution.nativeResume,binding);
      const history=await run.fetchHistory();
      const developerRead=invocation.agent?.role==='developer'?['readModelRetryWorktree']:[];
      assert.deepEqual(history.events.flatMap(event=>event.activityTaskScheduledEventAttributes?.activityType?.name??[]),
        // A Developer turn reads its worktree first, so a model retry can tell whether the turn changed it.
        ['acquireDispatchSlot',...developerRead,'executeInvocation','releaseDispatchSlot','prepareResume',
          'acquireDispatchSlot',...developerRead,'executeInvocation','releaseDispatchSlot']);
      await Worker.runReplayHistory({workflowsPath},history,workflowId);
    });
  }finally{
    try{await connection?.close();}finally{await server.close();}
  }
}

test('Temporal keeps the exact stopped Codex author thread when renewing an interrupted invocation',
  {skip:herdrCoreSkip||process.platform!=='win32'},async()=>{
    const root=mkdtempSync(join(tmpdir(),'hf-resume-codex-')),adapter=new HerdrAdapter();
    const id=randomUUID(),directory=join(root,'invocation'),session=randomUUID(),path=join(root,'rollout.jsonl');
    const controlled={id,directory,cwd:root,executable:process.execPath,args:['-e','setInterval(() => {}, 1000)']};
    const invocation={...controlled,backend:{cli:'codex',model:testModel.modelId,reasoning:'low'},
      agent:{role:'developer',name:'Controlled Codex author'}};
    const handle=await adapter.launch(controlled);
    try{
      await adapter.stop(handle);
      assert.equal(adapter.inspectInvocationProcesses(controlled),'NO_LIVE_PROCESSES');
      // A Claude role that the system ended before its transcript existed has nothing to continue: it starts afresh (#1115).
      const claude={...invocation,backend:{...invocation.backend,cli:'claude'}};
      writeFileSync(join(directory,'invocation.json'),JSON.stringify(claude));
      writeFileSync(join(directory,'native-session.json'),JSON.stringify({id,provider:'claude',session:id,version:'2.1.332'}));
      assert.equal((await prepareResume(claude,undefined,true)).nativeResume,undefined);
      writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
      const metadata={type:'session_meta',payload:{id:session,cli_version:'0.166.0',cwd:root}};
      const initial=JSON.stringify(metadata)+'\n'+JSON.stringify({type:'response_item',payload:{text:'first'}})+'\n';
      writeFileSync(path,initial);
      writeFileSync(join(directory,'native-session.json'),JSON.stringify({id,provider:'codex',session,version:'0.166.0',cwd:root}));
      assert.equal((await prepareResume(invocation,undefined,true)).nativeResume,undefined,'Codex session metadata alone precedes turn admission');
      writeFileSync(join(directory,'native-checkpoint.json'),JSON.stringify({id,provider:'codex',session,path,cwd:root}));
      const codexRollout=readCodexResumeRollout(path,session,root);
      writeFileSync(join(directory,'native-context-source.json'),JSON.stringify({session,path,identity:codexRollout.identity,start:0}));
      const binding={provider:'codex',session,path,invocation:id,directory,required:true,codexRollout};
      await proveResumeDispatch(root,invocation,binding);
      assert.deepEqual((await prepareResume(invocation,undefined,true)).nativeResume,binding);
      const unlaunched={...invocation,id:randomUUID(),directory:join(root,'unlaunched'),nativeResume:binding};
      assert.deepEqual((await prepareResume(unlaunched,undefined,true)).nativeResume,binding);
      writeFileSync(path,initial.replace('"first"','"other"'));
      await assert.rejects(prepareResume(unlaunched,undefined,true),/predecessor no longer matches/i);
      const successor={...controlled,id:unlaunched.id,directory:unlaunched.directory};
      const successorHandle=await adapter.launch(successor);
      try{
        await adapter.stop(successorHandle);
        writeFileSync(join(successor.directory,'invocation.json'),JSON.stringify(unlaunched));
        writeFileSync(join(successor.directory,'native-session.json'),JSON.stringify({id:successor.id,provider:'codex',session,version:'0.166.0',cwd:root}));
        writeFileSync(join(successor.directory,'native-checkpoint.json'),JSON.stringify({id:successor.id,provider:'codex',session,path,cwd:root}));
        await assert.rejects(prepareResume(unlaunched,undefined,true),/previously bound history/i);
        writeFileSync(path,initial+JSON.stringify({type:'response_item',payload:{text:'continued'}})+'\n');
        assert.deepEqual((await prepareResume(unlaunched,undefined,true)).nativeResume,
          {...binding,invocation:successor.id,directory:successor.directory,codexRollout:readCodexResumeRollout(path,session,root)});
      }finally{await adapter.stop(successorHandle);}
      writeFileSync(path,JSON.stringify({...metadata,payload:{...metadata.payload,id:randomUUID()}})+'\n');
      await assert.rejects(prepareResume(invocation,undefined,true),/Codex rollout.*identity/i);
      mkdirSync(join(root,'other'));
      writeFileSync(path,JSON.stringify({...metadata,payload:{...metadata.payload,cwd:join(root,'other')}})+'\n');
      await assert.rejects(prepareResume(invocation,undefined,true),/Codex rollout.*workspace/i);
      unlinkSync(path);
      await assert.rejects(prepareResume(invocation,undefined,true),/required native Codex resume checkpoint/i);
    }finally{await adapter.stop(handle);}
  });

test('resume refuses retained process evidence without its launch manifest',{skip:herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-resume-evidence-')),id=randomUUID();
  const invocation={id,directory:root,cwd:root,executable:process.execPath,args:[]};
  writeFileSync(join(root,'started.json'),JSON.stringify({id,wrapperPid:process.pid,wrapperIdentity:processIdentity(process.pid)}));
  await assert.rejects(prepareResume(invocation),/manifest|unacknowledged|unresolved/i);
});

test('resume rejects a changed original brief in a completed native invocation',{skip: herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-resume-brief-')),adapter=new HerdrAdapter();
  const invocation={id:randomUUID(),directory:join(root,'invocation'),cwd:root,executable:process.execPath,
    args:['-e',"console.log('done')"],stdin:'Preserve the agreed contract.'};
  const handle=await adapter.launch(invocation),manifest=join(invocation.directory,'invocation.json');
  try{
    const deadline=Date.now()+10000;
    while((await adapter.observe(handle)).state==='running'&&Date.now()<deadline)await setTimeout(50);
    assert.deepEqual(await adapter.observe(handle), { state: 'completed', exitCode: 0 });
    const original=readFileSync(manifest,'utf8');
    writeFileSync(manifest,JSON.stringify({...invocation,stdin:'Implement an unrelated request.'}));
    await assert.rejects(prepareResume(invocation),/identity|brief|instructions/i);
    writeFileSync(manifest,original);
    assert.equal((await prepareResume(invocation)).observation.exitCode,0);
  }finally{await adapter.stop(handle);}
});

test('a completed Developer whose last turn got missing invariants is found completed, for its own assignment only (#1209)',{skip:herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-resume-hand-in-')),adapter=new HerdrAdapter();
  const assigned={id:randomUUID(),directory:join(root,'invocation'),cwd:root,executable:process.execPath,args:['-e',"console.log('done')"],stdin:'Keep the ledger.'};
  const turn={...assigned,id:randomUUID(),directory:assigned.directory+'-invariants-1',stdin:'Compare your change with this invariant.'};
  const handle=await adapter.launch(turn);
  const resumed=outcome=>asyncLocalStorage.run({cancellationSignal:new AbortController().signal,heartbeat(){},client:{workflow:{getHandle:()=>({describe:async()=>({status:{name:'COMPLETED'}}),
    query:async name=>name==='resumeCheckpoint'?{invocation:assigned}:{},result:async()=>outcome})}}},()=>prepareResume(assigned,'child'));
  try{
    const deadline=Date.now()+10000;
    while((await adapter.observe(handle)).state==='running'&&Date.now()<deadline)await setTimeout(50);
    const outcome={state:'completed',exitCode:0,directory:turn.directory,appliedInvariants:[{index:1,rule:'Append only.'}],execution:{...turn,stdin:assigned.stdin}};
    assert.deepEqual((await resumed(outcome)).observation,outcome);
    await assert.rejects(resumed({...outcome,execution:{...outcome.execution,stdin:'Another assignment.'}}),/instructions/);
  }finally{await adapter.stop(handle);}
});

test('resume retries a failed native attempt while retaining its failure evidence',{skip: herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-resume-failed-')),adapter=new HerdrAdapter();
  const invocation={id:randomUUID(),directory:join(root,'invocation'),cwd:root,executable:process.execPath,
    args:['-e',"console.error('prerequisite unavailable');process.exit(1)"]};
  const handle=await adapter.launch(invocation);
  try{
    const deadline=Date.now()+10000;
    while((await adapter.observe(handle)).state==='running'&&Date.now()<deadline)await setTimeout(50);
    assert.equal((await adapter.observe(handle)).exitCode,1);
    assert.equal((await prepareResume(invocation)).observation,undefined,'Failure is not a reusable completed outcome');
    assert.match(readFileSync(join(invocation.directory,'stderr.log'),'utf8'),/prerequisite unavailable/);
  }finally{await adapter.stop(handle);}
});

test('Temporal resume requires the stopped Copilot checkpoint of the exact predecessor',
  {skip:herdrCoreSkip||process.platform!=='win32'},async()=>{
    const root=mkdtempSync(join(tmpdir(),'hf-resume-copilot-')),adapter=new HerdrAdapter();
    const previousHome=process.env.COPILOT_HOME;
    process.env.COPILOT_HOME=join(root,'copilot');
    const id=randomUUID(),directory=join(root,'invocation');
    const controlled={id,directory,cwd:root,executable:process.execPath,args:['-e','setInterval(() => {}, 1000)']};
    const invocation={...controlled,nativeCopilot:true,codebaseMemory:false};
    let handle;
    try{
      handle=await adapter.launch(controlled);
      await adapter.stop(handle);
      assert.equal(adapter.inspectInvocationProcesses(controlled),'NO_LIVE_PROCESSES');
      writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
      const path=nativeWorkerJournalPath(id);
      mkdirSync(dirname(path),{recursive:true});
      const start={type:'session.start',data:{sessionId:id,copilotVersion:'1.0.105',context:{cwd:root}}};
      const startup=[start,{type:'assistant.idle',data:{}}].map(event=>JSON.stringify(event)+'\n').join('');
      writeFileSync(path,startup);
      assert.equal((await prepareResume(invocation,undefined,true)).nativeResume,undefined,'Metadata-only startup can retry without a binding');
      const nativeFile=join(directory,'native-session.json'),checkpointFile=join(directory,'native-checkpoint.json');
      const checkpoint={id,provider:'copilot',session:id,path,cwd:root};
      writeFileSync(nativeFile,JSON.stringify({id,provider:'copilot',session:id,version:'1.0.105'}));
      writeFileSync(checkpointFile,JSON.stringify(checkpoint));
      assert.equal((await prepareResume(invocation)).nativeResume,undefined,'Historical Activity input preserves the former response');
      const resumed=await prepareResume(invocation,undefined,true);
      assert.deepEqual(resumed.nativeResume,{provider:'copilot',session:id,path,invocation:id,directory,required:true});
      assert.equal(resumed.observation,undefined);
      await proveResumeDispatch(root,invocation,resumed.nativeResume);
      const next={...invocation,id:randomUUID(),directory:join(root,'replacement'),nativeResume:resumed.nativeResume};
      assert.deepEqual((await prepareResume(next,undefined,true)).nativeResume,resumed.nativeResume);
      const continued={...next,id:randomUUID(),directory:join(root,'continued')};
      const continuedHandle=await adapter.launch({...continued,nativeCopilot:false});
      await adapter.stop(continuedHandle);
      writeFileSync(join(continued.directory,'invocation.json'),JSON.stringify(continued));
      writeFileSync(join(continued.directory,'native-checkpoint.json'),JSON.stringify({...checkpoint,id:continued.id}));
      writeFileSync(join(continued.directory,'native-session.json'),JSON.stringify({id:continued.id,provider:'copilot',session:id,version:'1.0.105'}));
      const model={modelId:testModel.modelId,reasoningEffort:'low'};
      writeFileSync(join(continued.directory,'model-selection.json'),JSON.stringify({session:id,...model}));
      const continuedResume=await prepareResume(continued,undefined,true);
      assert.deepEqual(continuedResume.model,model);
      assert.equal(continuedResume.nativeResume.session,id);
      const foreign=randomUUID();
      const foreignPath=nativeWorkerJournalPath(foreign);
      mkdirSync(dirname(foreignPath),{recursive:true});
      writeFileSync(foreignPath,'');
      writeFileSync(nativeFile,JSON.stringify({id,provider:'copilot',session:foreign,version:'1.0.105'}));
      writeFileSync(checkpointFile,JSON.stringify({...checkpoint,session:foreign,path:foreignPath}));
      await assert.rejects(prepareResume(invocation,undefined,true),/checkpoint.*session|checkpoint.*identity/i);
      unlinkSync(nativeFile);
      unlinkSync(checkpointFile);
      writeFileSync(path,startup+JSON.stringify({type:'user.message',data:{content:'The native assignment prompt'}})+'\n');
      await assert.rejects(prepareResume(invocation,undefined,true),error=>error.nonRetryable===true&&/required.*checkpoint/i.test(error.message));
      writeFileSync(nativeFile,JSON.stringify({id,provider:'copilot',session:id,version:'1.0.105'}));
      writeFileSync(checkpointFile,JSON.stringify(checkpoint));
      unlinkSync(path);
      await assert.rejects(prepareResume(invocation,undefined,true),/required.*checkpoint/i);
      const replacement=await adapter.launch(next);
      try{
        const deadline=Date.now()+10_000;
        let observed;
        do{
          observed=await adapter.observe(replacement);
          if(observed.state!=='running')break;
          await setTimeout(50);
        }while(Date.now()<deadline);
        assert.match(observed.failure,/required.*resume journal/i);
        assert.equal(existsSync(join(next.directory,'child.json')),false);
      }finally{await adapter.stop(replacement);}
    }finally{
      try{if(handle)await adapter.stop(handle);}
      finally{
        if(previousHome===undefined)delete process.env.COPILOT_HOME;
        else process.env.COPILOT_HOME=previousHome;
      }
    }
  });

const codexRolloutPath=(session,root)=>join(root,'codex-home',session+'.jsonl');
for(const [provider,home,transcript,version] of [['claude','CLAUDE_CONFIG_DIR',claudeTranscriptPath,'2.1.332'],['copilot','COPILOT_HOME',nativeWorkerJournalPath,'1.0.105'],['codex','CODEX_HOME',codexRolloutPath,'0.166.0']])
test(`a ${provider} continuation that the system ended before it reported its session continues from its predecessor (#1120)`,{skip:herdrCoreSkip},async t=>{
  const root=mkdtempSync(join(tmpdir(),`hf-resume-${provider}-`)),before=process.env[home],adapter=new HerdrAdapter();
  process.env[home]=join(root,provider+'-home');
  t.after(()=>{if(before===undefined)delete process.env[home];else process.env[home]=before;});
  const role=name=>{const id=randomUUID(),directory=join(root,name),controlled={id,directory,cwd:root,executable:process.execPath,args:['-e','setInterval(() => {}, 1000)']};
    return {controlled,invocation:{...controlled,...(provider==='copilot'?{nativeCopilot:true}:{}),backend:{cli:provider,model:'claude-haiku-5-5',reasoning:'low'},agent:{role:'developer',name:'Controlled author'}}};};
  const stopped=async({controlled,invocation})=>{
    const handle=await adapter.launch(controlled);await adapter.stop(handle);
    writeFileSync(join(invocation.directory,'invocation.json'),JSON.stringify(invocation));
  };
  const first=role('first'),session=first.invocation.id,path=transcript(session,root);
  await stopped(first);
  const history=JSON.stringify({type:'session_meta',payload:{id:session,cli_version:version,cwd:root}})+'\n';
  mkdirSync(dirname(path),{recursive:true});writeFileSync(path,history);
  writeFileSync(join(first.invocation.directory,'native-session.json'),JSON.stringify({id:session,provider,session,version}));
  writeFileSync(join(first.invocation.directory,'native-checkpoint.json'),JSON.stringify({id:session,provider,session,path,cwd:root}));
  const {nativeResume}=await prepareResume(first.invocation,undefined,true);
  const rollout=()=>provider==='codex'?{codexRollout:readCodexResumeRollout(path,session,root)}:{};
  assert.deepEqual(nativeResume,{provider,session,path,invocation:session,directory:first.invocation.directory,required:true,...rollout()});
  const second=role('second');second.invocation.nativeResume=nativeResume;
  await stopped(second);
  assert.deepEqual((await prepareResume(second.invocation,undefined,true)).nativeResume,nativeResume);
  // What the ended process already added to its transcript stays. Codex binds the history by its content.
  writeFileSync(path,history+JSON.stringify({type:'response_item',payload:{text:'added'}})+'\n');
  assert.deepEqual((await prepareResume(second.invocation,undefined,true)).nativeResume,{...nativeResume,...rollout()});
  if(provider==='codex'){
    writeFileSync(path,history.replace(version,'0.166.1')+JSON.stringify({type:'response_item',payload:{text:'added'}})+'\n');
    await assert.rejects(prepareResume(second.invocation,undefined,true),/predecessor no longer matches/i);
  }
});
