import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openCodexModelConnection} from '../src/frontend/codex-model-connection.ts';
import type {CodexConnection,CodexConnectionEnd} from '../src/agents/codex-connection.ts';

function fixture(){
 let binding={intake:'intake',session:'old',codexServer:{pid:1,identity:'1',endpoint:'ws://127.0.0.1:12345',token:'capability'}};
 const connection:CodexConnection={userAgent:'codex-test',ended:new Promise(()=>{}),
  async request<T>(){return {thread:{id:'old',model:testModel.modelId,reasoningEffort:'low'}} as T;},
  notify(){},close(){}};
 return {binding:()=>binding,replace:()=>{binding={...binding,session:'new',intake:'new-intake'};},connection};
}

test('a coherent binding/store replacement while model RPC awaits fences the captured old session',async()=>{
 const f=fixture();
 f.connection.request=async<T>()=>{f.replace();return {thread:{id:'old',model:testModel.modelId,reasoningEffort:'low'}} as T;};
 const api=openCodexModelConnection(f.binding,async()=>f.connection);
 try{await assert.rejects(api.models.getCurrent(),/conversation.*changed/);}finally{api.close();}
});

test('a conversation replacement during connection initialization cannot start an old-thread RPC',async()=>{
 const f=fixture();let requests=0;f.connection.request=async<T>()=>{requests++;return {} as T;};
 const api=openCodexModelConnection(f.binding,async()=>{f.replace();return f.connection;});
 try{await assert.rejects(api.models.getCurrent(),/conversation.*changed/);assert.equal(requests,0);}finally{api.close();}
});

test('one tool request cannot rebind its later catalog operation to a replacement conversation',async()=>{
 const f=fixture(),api=openCodexModelConnection(f.binding,async()=>f.connection);
 try{
  const models=api.models;await models.getCurrent();f.replace();
  await assert.rejects(models.list({}),/conversation.*changed/);
 }finally{api.close();}
});

test('failed initialization can be retried by a later tool request without replaying mutations',async()=>{
 const f=fixture();let attempts=0;
 const api=openCodexModelConnection(f.binding,async()=>{if(++attempts===1)throw Error('native connection unavailable');return f.connection;});
 try{
  await assert.rejects(api.models.getCurrent(),/unavailable/);
  assert.deepEqual(await api.models.getCurrent(),{modelId:testModel.modelId,reasoningEffort:'low'});assert.equal(attempts,2);
 }finally{api.close();}
});

test('an ended observer is replaced on the next call without retrying an uncertain mutation',async()=>{
 const f=fixture();let ended!:(value:CodexConnectionEnd)=>void,attempts=0,writes=0;
 const first={...f.connection,ended:new Promise<CodexConnectionEnd>(resolve=>{ended=resolve;}),
  async request(){writes++;ended({reason:Error('disconnected')});throw Error('uncertain write');}};
 const api=openCodexModelConnection(f.binding,async()=>++attempts===1?first:f.connection);
 try{
  await assert.rejects(api.models.switchTo({modelId:testModel.modelId,reasoningEffort:'low'}),/uncertain write/);
  assert.equal(writes,1);assert.equal(attempts,1);
  assert.deepEqual(await api.models.getCurrent(),{modelId:testModel.modelId,reasoningEffort:'low'});assert.equal(attempts,2);
 }finally{api.close();}
});
