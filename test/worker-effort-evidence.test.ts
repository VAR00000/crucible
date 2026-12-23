import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertMetadataOnlyWorker,assertLowWorkerExecution} from './live/worker-effort-evidence.ts';

// Reduced from the real c5mVq4 checkpoint: inject_items emits this bootstrap
// context while the production UI-ready fence still withholds turn/start.
const metadata=[{type:'session_meta',payload:{}},{type:'response_item',payload:{type:'message',role:'developer'}},
 {type:'turn_context',payload:{turn_id:'auto-compact-0',model:testModel.modelId,effort:'high'}},
 {type:'event_msg',payload:{type:'thread_settings_applied'}}];

test('a native bootstrap High context is metadata, while actual turn or assistant evidence rejects zero-inference claims',()=>{
 assert.doesNotThrow(()=>assertMetadataOnlyWorker([{method:'thread/started'}],metadata));
 assert.throws(()=>assertMetadataOnlyWorker([{method:'turn/started',params:{turn:{id:'real-turn'}}}],metadata));
 assert.throws(()=>assertMetadataOnlyWorker([],[...metadata,{type:'response_item',payload:{type:'message',role:'assistant'}}]));
});

test('Low continuation binds executed turn IDs and retains the predecessor metadata context without hiding High execution',()=>{
 const events=[{method:'turn/started',params:{threadId:'session',turn:{id:'executed-turn'}}}];
 const low={type:'turn_context',payload:{turn_id:'executed-turn',model:testModel.modelId,effort:'low'}};
 assert.doesNotThrow(()=>assertLowWorkerExecution(events,[...metadata,low],'session',metadata.length));
 assert.throws(()=>assertLowWorkerExecution(events,[...metadata,{...low,payload:{...low.payload,effort:'high'}}],'session',metadata.length));
 assert.throws(()=>assertLowWorkerExecution(events,metadata,'session',metadata.length));
 assert.throws(()=>assertLowWorkerExecution(events,[...metadata,low],'other-session',metadata.length));
 assert.throws(()=>assertLowWorkerExecution(events,[...metadata,low,metadata[2]!],'session',metadata.length));
});
