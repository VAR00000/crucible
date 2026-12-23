import './require-harness.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import fs,{closeSync,mkdtempSync,mkdirSync,openSync,statSync,writeFileSync,appendFileSync,existsSync,truncateSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout} from 'node:timers/promises';
import {HerdrAdapter,type Invocation} from '../src/agents/herdr.ts';
import {nativeCompletion} from '../src/agents/native-worker-completion.ts';
import {NativeWorkerJournal} from '../src/agents/native-worker.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {attachWorkerJob,inspectWorkerJob} from '../src/platform/windows-job.ts';

const observation=(path:string,content:string)=>({path,bytes:Buffer.byteLength(content),sha256:createHash('sha256').update(content).digest('hex')});

test('completion staging waits for an appended native journal record to be observed',()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-native-staging-')),id=crypto.randomUUID();
 const journal=join(directory,'events.jsonl');
 const final='{"type":"assistant.turn_end"}\n';
 const checkpoint='{"type":"session.usage_checkpoint"}\n';
 writeFileSync(journal,final);
 writeFileSync(join(directory,'stdout.log'),final);
 const invocation={id,directory,cwd:directory,executable:process.execPath,args:[],nativeCopilot:true};
 const owner={pid:process.pid,identity:processIdentity(process.pid)!};
 const sampled=observation(journal,final);
 appendFileSync(journal,checkpoint);
 assert.equal(nativeCompletion(invocation,id,sampled,owner),undefined);
 appendFileSync(join(directory,'stdout.log'),checkpoint);
 const staged=nativeCompletion(invocation,id,observation(journal,final+checkpoint),owner);
 assert.equal(staged?.journal.bytes,Buffer.byteLength(final+checkpoint));
});

test('completion staging rejects an observed truncation even if the journal grows during the read',t=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-native-truncation-')),id=crypto.randomUUID();
 const journal=join(directory,'events.jsonl');
 const final='{"type":"assistant.turn_end"}\n';
 writeFileSync(journal,final);
 writeFileSync(join(directory,'stdout.log'),final);
 const invocation={id,directory,cwd:directory,executable:process.execPath,args:[],nativeCopilot:true};
 const owner={pid:process.pid,identity:'fixture-owner'};
 const sampled=observation(journal,final);
 truncateSync(journal,0);
 const read=fs.readFileSync;
 const restore=t.mock.method(fs,'readFileSync',(path:string)=>{
  if(path===journal)appendFileSync(journal,final.repeat(2));
  return read(path);
 });
 syncBuiltinESMExports();
 try{
  assert.throws(()=>nativeCompletion(invocation,id,sampled,owner),/journal shrank before staging/);
 }finally{
  restore.mock.restore();
  syncBuiltinESMExports();
 }
});

test('completion staging rejects a rewritten journal that regrew after an append retry',()=>{
 const home=mkdtempSync(join(tmpdir(),'hf-native-regrowth-')),id=crypto.randomUUID();
 const previous=process.env.COPILOT_HOME;
 process.env.COPILOT_HOME=home;
 const directory=join(home,'session-state',id);mkdirSync(directory,{recursive:true});
 const journal=join(directory,'events.jsonl'),output=openSync(join(directory,'stdout.log'),'w');
 try{
  const invocation={id,directory,cwd:directory,executable:process.execPath,args:[],nativeCopilot:true};
  const owner={pid:process.pid,identity:'fixture-owner'};
  const worker=new NativeWorkerJournal(id,output);
  const original=[{type:'session.start',data:{sessionId:id}},{type:'user.message'},
   {type:'assistant.message',data:{content:'original answer'}},{type:'assistant.turn_end'}].map(event=>JSON.stringify(event)+'\n').join('');
  const checkpoint='{"type":"session.usage_checkpoint"}\n';
  writeFileSync(journal,original);
  const inode=statSync(journal).ino;
  worker.capture();
  const sampled=worker.completionSource;
  assert.ok(sampled);
  appendFileSync(journal,checkpoint);
  assert.equal(nativeCompletion(invocation,id,sampled,owner),undefined);
  writeFileSync(journal,original.replace('original answer','rewritten reply')+checkpoint);
  assert.equal(statSync(journal).ino,inode);
  assert.ok(statSync(journal).size>sampled.bytes);
  assert.throws(()=>{
   worker.capture();
   const next=worker.completionSource;
   assert.ok(next);
   nativeCompletion(invocation,id,next,owner);
  },/journal rewrote observed bytes/);
 }finally{
  closeSync(output);
  if(previous===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=previous;
 }
});

for(const failed of [false,true])test(`settled native child close drains the complete journal tail (${failed?'failure':'success'})`,()=>{
 const home=mkdtempSync(join(tmpdir(),'hf-native-settled-')),id=crypto.randomUUID(),previous=process.env.COPILOT_HOME;
 process.env.COPILOT_HOME=home;
 const directory=join(home,'session-state',id);mkdirSync(directory,{recursive:true});
 const journal=join(directory,'events.jsonl'),output=openSync(join(directory,'stdout.log'),'w');
 const line=(event:unknown)=>JSON.stringify(event)+'\n';
 try{
  const worker=new NativeWorkerJournal(id,output);
  const final=[{type:'session.start',data:{sessionId:id}},{type:'user.message'},
   {type:'assistant.message',data:{content:'assigned answer'}},{type:'assistant.turn_end'}].map(line).join('');
  writeFileSync(journal,final);
  worker.capture();
  assert.ok(worker.completionSource);
  const checkpoint=line({type:'session.usage_checkpoint',data:{fixture:'x'.repeat(600_000)}}).repeat(3);
  const tail=checkpoint+(failed?line({type:'session.error',data:{message:'failure after final reply'}}):'');
  appendFileSync(journal,tail);
  worker.capture('settled');
  if(failed){
   assert.match(worker.error??'',/failure after final reply/);
   assert.equal(worker.completionSource,undefined);
  }else{
   assert.deepEqual(worker.completionSource,observation(journal,final+tail));
  }
 }finally{
  closeSync(output);
  if(previous===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=previous;
 }
});

for(const change of ['none','journal','output','during-stop','owner'] as const)test(`staged native completion reconciles physical ownership: ${change}`,async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-native-result-')),id=crypto.randomUUID(),directory=join(root,'invocation');mkdirSync(directory);
 const home=join(root,'home'),session=join(home,'session-state',id);mkdirSync(session,{recursive:true});
 const journal=join(session,'events.jsonl'),output=join(directory,'stdout.log');
 writeFileSync(journal,'acknowledged native final\n');writeFileSync(output,'{"candidate":"fixture"}\n');
 const process=spawn(globalThis.process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
 const identity=processIdentity(process.pid!)!,owner={pid:process.pid!,identity};
 const invocation:Invocation={id,directory,cwd:root,executable:globalThis.process.execPath,args:[],nativeCopilot:true};
 const handle={id,directory,address:'retained:'+id};
 const adapter=new HerdrAdapter(undefined,{...globalThis.process.env,COPILOT_HOME:home});
 // Herdr terminal presentation is absent; kernel job/process ownership is real.
 (adapter as unknown as {terminal:()=>Promise<undefined>}).terminal=async()=>undefined;
 try{
  attachWorkerJob(id,owner.pid,identity);
  writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
  writeFileSync(join(directory,'started.json'),JSON.stringify({id,wrapperPid:owner.pid,wrapperIdentity:identity}));
  writeFileSync(join(directory,'containment.json'),JSON.stringify({version:1,id,wrapperPid:owner.pid,wrapperIdentity:identity}));
  const staged=nativeCompletion(invocation,id,observation(journal,'acknowledged native final\n'),owner);
  assert.ok(staged);
  if(change==='owner')staged.owner={...owner,identity:'other-owner'};
  writeFileSync(join(directory,'native-completion.json'),JSON.stringify(staged));
  if(change==='journal')appendFileSync(journal,'new active native turn\n');
  if(change==='output')appendFileSync(output,'changed output\n');
  if(change==='during-stop'){
   const stop=adapter.stop.bind(adapter);adapter.stop=async value=>{await stop(value);appendFileSync(journal,'new turn during cleanup\n');};
  }
  if(change==='owner')await assert.rejects(adapter.observe(handle),/does not belong/);
  else{
   const observed=await adapter.observe(handle);
   assert.equal(observed.state,change==='none'?'completed':change==='during-stop'?'interrupted':'running');
   if(change==='none'){
    assert.equal(observed.exitCode,0);
    assert.notEqual(processIdentity(owner.pid),identity,'writer stopped before result publication');
    assert.equal(existsSync(join(directory,'result.json')),false,'does not require process-exit result file');
   }else if(change!=='during-stop')assert.equal(processIdentity(owner.pid),identity,'new activity must retain ownership');
  }
 }finally{
  inspectWorkerJob(id,true);
  for(let i=0;i<50&&processIdentity(owner.pid)===identity;i++)await setTimeout(20);
  assert.notEqual(processIdentity(owner.pid),identity);
 }
});
