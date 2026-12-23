import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {codexSessionModels} from '../src/agents/codex-model.ts';

test('Codex model controls read native settings, paginate models and verify an effort-only update',async()=>{
 const calls:{method:string;params:Record<string,unknown>}[]= [];let effort='low';
 const api=codexSessionModels({async request<T>(method:string,params:Record<string,unknown>):Promise<T>{
  calls.push({method,params});
  if(method==='thread/read')return {thread:{id:'owned',model:testModel.modelId,reasoningEffort:effort}} as T;
  if(method==='thread/settings/update'){effort=params.effort as string;return {} as T;}
  assert.equal(method,'model/list');
  return (params.cursor?{data:[{model:'other',supportedReasoningEfforts:[]}],nextCursor:null}:
   {data:[{model:testModel.modelId,supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'medium'}]}],nextCursor:'next'}) as T;
 }},'owned',()=>{});
 assert.deepEqual(await api.getCurrent(),{modelId:testModel.modelId,reasoningEffort:'low'});
 assert.deepEqual(await api.list({}),{list:[
  {id:testModel.modelId,capabilities:{supports:{reasoning_effort:['low','medium']}}},
  {id:'other',capabilities:{supports:{reasoning_effort:[]}}}
 ]});
 await api.switchTo({modelId:testModel.modelId,reasoningEffort:'medium'});
 assert.deepEqual(calls.slice(-2),[
  {method:'thread/settings/update',params:{threadId:'owned',model:testModel.modelId,effort:'medium'}},
  {method:'thread/read',params:{threadId:'owned',includeTurns:false}}
 ]);
});

test('Codex model changes cannot report success from an empty setter acknowledgment',async()=>{
 const api=codexSessionModels({async request<T>(method:string):Promise<T>{
  return (method==='thread/read'?{thread:{id:'owned',model:testModel.modelId,reasoningEffort:'low'}}:{}) as T;
 }},'owned',()=>{},30);
 await assert.rejects(api.switchTo({modelId:'other',reasoningEffort:'low'}),/not applied/);
});

test('queued Codex settings are read until applied without resending the mutation',async()=>{
 let writes=0,reads=0;
 const api=codexSessionModels({async request<T>(method:string):Promise<T>{
  if(method==='thread/settings/update'){writes++;return {} as T;}
  assert.equal(method,'thread/read');reads++;
  return {thread:{id:'owned',model:testModel.modelId,reasoningEffort:reads<3?'low':'medium'}} as T;
 }},'owned',()=>{});
 await api.switchTo({modelId:testModel.modelId,reasoningEffort:'medium'});
 assert.equal(writes,1);assert.equal(reads,3);
});

test('native model reads reject foreign threads and invalid settings',async()=>{
 for(const thread of [{id:'foreign',model:'m',reasoningEffort:'low'},{id:'owned',model:''},{id:'owned',model:'m',reasoningEffort:3}]){
  const api=codexSessionModels({async request<T>():Promise<T>{return {thread} as T;}},'owned',()=>{});
  await assert.rejects(api.getCurrent(),/Invalid Codex thread model settings/);
 }
});

test('owner replacement during native RPC fences readback and later mutations',async()=>{
 let live=true,calls=0;
 const api=codexSessionModels({async request<T>():Promise<T>{calls++;live=false;return {} as T;}},'owned',()=>{
  if(!live)throw Error('owner replaced');
 });
 await assert.rejects(api.switchTo({modelId:'m',reasoningEffort:'low'}),/owner replaced/);
 assert.equal(calls,1);
 await assert.rejects(api.getCurrent(),/owner replaced/);assert.equal(calls,1);
});
