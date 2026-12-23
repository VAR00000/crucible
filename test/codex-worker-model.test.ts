import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {observeCodexWorkerModel} from '../src/agents/codex-worker-model.ts';
import {retainedNativeModel} from '../src/agents/native-worker-model.ts';
import {requestWorkerModelRead} from '../src/agents/worker-model-observation.ts';

async function until(predicate:()=>boolean){
 const deadline=Date.now()+5000;
 while(!predicate()&&Date.now()<deadline)await delay(10);
 assert.ok(predicate(),'Expected model observation was not published');
}

test('Codex worker records native picker changes, exposes unavailable observation and fences late readback on close',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-worker-model-')),lifetime=new AbortController();
 let effort='low',failure=false,hold=false,held=false,release!:(value:unknown)=>void;
 let calls=0;
 const record=(name:string,value:unknown)=>{
  const file=join(root,name+'.json');writeFileSync(file+'.tmp',JSON.stringify(value));renameSync(file+'.tmp',file);
 };
 const observer=observeCodexWorkerModel({async request<T>(method:string,params:Record<string,unknown>):Promise<T>{
  assert.equal(method,'thread/read');assert.deepEqual(params,{threadId:'owned',includeTurns:false});calls++;
  if(hold){held=true;return await new Promise<unknown>(resolve=>{release=resolve;}) as T;}
  if(failure)throw Error('Native connection unavailable');
  return {thread:{id:'owned',model:testModel.modelId,reasoningEffort:effort}} as T;
 }},'owned',root,record,lifetime.signal);
 try{
  const snapshot=join(root,'model-selection.json'),error=join(root,'model-selection-error.json');
  await until(()=>existsSync(snapshot));
  assert.deepEqual(retainedNativeModel(root,'owned'),{modelId:testModel.modelId,reasoningEffort:'low'});
  effort='high';await until(()=>JSON.parse(readFileSync(snapshot,'utf8')).reasoningEffort==='high');
  failure=true;await until(()=>existsSync(error));
  assert.throws(()=>retainedNativeModel(root,'owned'),/Native connection unavailable/);
  assert.equal(JSON.parse(readFileSync(snapshot,'utf8')).reasoningEffort,'high','A failure cannot fabricate matching settings');
  effort='low';failure=false;await until(()=>!existsSync(error));
  assert.deepEqual(retainedNativeModel(root,'owned'),{modelId:testModel.modelId,reasoningEffort:'low'});
  hold=true;await until(()=>held);
  const before=readFileSync(snapshot,'utf8'),beforeCalls=calls;
  lifetime.abort();release({thread:{id:'owned',model:'late-model',reasoningEffort:'high'}});await observer;
  assert.equal(readFileSync(snapshot,'utf8'),before);assert.equal(calls,beforeCalls);assert.equal(existsSync(error),false);
 }finally{lifetime.abort();release?.({});await observer;}
});

test('worker model evidence publication failure is surfaced instead of silently ending observation',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-model-write-'));
 await assert.rejects(observeCodexWorkerModel({async request<T>():Promise<T>{
  return {thread:{id:'owned',model:testModel.modelId,reasoningEffort:'low'}} as T;
 }},'owned',root,()=>{throw Error('Evidence store unavailable');},new AbortController().signal),/Evidence store unavailable/);
});

test('a settings read begun before startup cannot acknowledge its fresh request even when the choice is unchanged',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-fresh-model-')),lifetime=new AbortController();
 const pending:((value:unknown)=>void)[]=[],choice={thread:{id:'owned',model:testModel.modelId,reasoningEffort:'low'}};
 const observer=observeCodexWorkerModel({async request<T>():Promise<T>{
  return await new Promise<unknown>(resolve=>pending.push(resolve)) as T;
 }},'owned',root,(name,value)=>writeFileSync(join(root,name+'.json'),JSON.stringify(value)),lifetime.signal);
 try{
  await until(()=>pending.length===1);pending[0]!(choice);
  await until(()=>existsSync(join(root,'model-selection.json')));
  await until(()=>pending.length===2);
  requestWorkerModelRead(root,'owned','fresh-startup');
  pending[1]!(choice);
  await until(()=>pending.length===3);
  assert.throws(()=>retainedNativeModel(root,'owned','fresh-startup'),/awaiting the current startup readback/);
  pending[2]!(choice);
  await until(()=>JSON.parse(readFileSync(join(root,'model-selection.json'),'utf8')).request==='fresh-startup');
  assert.deepEqual(retainedNativeModel(root,'owned','fresh-startup'),{modelId:testModel.modelId,reasoningEffort:'low'});
 }finally{lifetime.abort();for(const resolve of pending)resolve(choice);await observer;}
});
