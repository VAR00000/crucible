import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';

type Event={method?:string;params?:any;type?:string;payload?:any};

/** Metadata from the pinned native predecessor, with no executed model turn. */
export function assertMetadataOnlyWorker(events:Event[],journal:Event[]){
 assert.ok(!events.some(event=>event.method?.startsWith('turn/')||event.method?.startsWith('item/')||event.method==='thread/tokenUsage/updated'||event.method==='error'));
 assert.ok(journal.some(event=>event.type==='session_meta'));
 assert.ok(journal.some(event=>event.type==='turn_context'));
 for(const event of journal){
  if(event.type==='turn_context'){
   assert.equal(event.payload.turn_id,'auto-compact-0');assert.equal(event.payload.model,testModel.modelId);assert.equal(event.payload.effort,'high');
  }else if(event.type==='response_item'){
   assert.ok(['message','additional_tools'].includes(event.payload.type));assert.ok(['developer','system','user'].includes(event.payload.role));
  }else if(event.type==='event_msg')assert.equal(event.payload.type,'thread_settings_applied');
  else assert.ok(['session_meta','world_state'].includes(event.type??''),'Unknown native predecessor record');
 }
}

export function assertLowWorkerExecution(events:Event[],journal:Event[],session:string,predecessorRecords:number){
 assert.ok(Number.isSafeInteger(predecessorRecords)&&predecessorRecords>=0&&predecessorRecords<=journal.length);
 const starts=events.filter(event=>event.method==='turn/started');assert.ok(starts.length,'Missing native executed-turn evidence');
 const ids=new Set<string>();
 for(const event of starts){
  assert.equal(event.params.threadId,session);const id=event.params.turn?.id;
  assert.ok(typeof id==='string'&&id&&id!=='auto-compact-0');ids.add(id);
 }
 const contexts=journal.flatMap((event,index)=>event.type==='turn_context'?[{...event,index}]:[]);
 for(const context of contexts){
  assert.equal(context.payload.model,testModel.modelId);
  if(context.payload.turn_id==='auto-compact-0'){
   assert.ok(['high','low'].includes(context.payload.effort));
   if(context.payload.effort==='high')assert.ok(context.index<predecessorRecords,'New High metadata requires separate zero-turn evidence');
  }
  else{assert.ok(ids.has(context.payload.turn_id),'Unbound native execution context');assert.equal(context.payload.effort,'low');}
 }
 for(const id of ids)assert.ok(contexts.some(context=>context.payload.turn_id===id),'Executed turn lacks its actual model context');
 return {turns:[...ids],metadataContexts:contexts.filter(context=>context.payload.turn_id==='auto-compact-0').length};
}
