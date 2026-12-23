import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {assertConfiguredLowContinuation,assertMetadataOnlySuffix,assertSettledLowBootstrap,assertHistoryPrefix,
 type CopilotContinuationCheckpoint,type CopilotEffortEvent} from './live/copilot-effort-continuation.ts';

const session=randomUUID(),checkpoint:CopilotContinuationCheckpoint={id:randomUUID(),provider:'copilot',session,
 path:'C:/isolated/copilot/session-state/'+session+'/events.jsonl',cwd:'C:/isolated/work'};
const bootstrap:CopilotEffortEvent[]=[
 {type:'session.start',data:{sessionId:session,selectedModel:testModel.modelId,reasoningEffort:'low',context:{cwd:checkpoint.cwd}}},
 {type:'user.message',data:{content:'Initial controlled assignment'}},
 {type:'assistant.turn_start',data:{turnId:'low-root'}},
 {type:'tool.execution_start',data:{toolName:'factory_read_startup_observe',toolCallId:'read-draft',turnId:'low-root'}},
 {type:'tool.execution_complete',data:{toolCallId:'read-draft',turnId:'low-root',success:true,result:{content:'Controlled draft'}}},
 {type:'assistant.message',data:{content:'The draft was read.'}},
 {type:'assistant.turn_end',data:{turnId:'low-root'}},
];

test('Low checkpoint requires a completed root turn and every started tool to settle',()=>{
 assert.doesNotThrow(()=>assertSettledLowBootstrap(bootstrap,checkpoint,'factory_read_startup_observe'));
 const roundTrip:CopilotEffortEvent[]=[...bootstrap.slice(0,-2),{type:'assistant.turn_end',data:{turnId:'low-root'}},
  {type:'assistant.turn_start',data:{turnId:'low-final'}},{type:'assistant.message',data:{content:'Structured waiting result'}},
  {type:'assistant.turn_end',data:{turnId:'low-final'}}];
 assert.doesNotThrow(()=>assertSettledLowBootstrap(roundTrip,checkpoint,'factory_read_startup_observe'));
 assert.throws(()=>assertSettledLowBootstrap(bootstrap.slice(0,-1),checkpoint,'factory_read_startup_observe'),/complete before its checkpoint/);
 assert.throws(()=>assertSettledLowBootstrap([...bootstrap.slice(0,4),bootstrap.at(-1)!],checkpoint,'factory_read_startup_observe'),/settle/);
 assert.throws(()=>assertSettledLowBootstrap(bootstrap, {...checkpoint,session:randomUUID()},'factory_read_startup_observe'),/session identity/);
});

test('settled incidental read failures do not invalidate a completed controlled read',()=>{
 const incidental:CopilotEffortEvent[]=[...bootstrap.slice(0,-2),
  {type:'tool.execution_start',data:{toolName:'view',toolCallId:'missing-path',turnId:'low-root'}},
  {type:'tool.execution_complete',data:{toolCallId:'missing-path',turnId:'low-root',success:false,error:{message:'Path does not exist'}}},
  ...bootstrap.slice(-2)];
 assert.doesNotThrow(()=>assertSettledLowBootstrap(incidental,checkpoint,'factory_read_startup_observe'));
 const incomplete=incidental.filter(event=>!(event.type==='tool.execution_complete'&&event.data?.toolCallId==='missing-path'));
 assert.throws(()=>assertSettledLowBootstrap(incomplete,checkpoint,'factory_read_startup_observe'),/settle/);
 const failedRead=structuredClone(bootstrap);failedRead[4]!.data!.success=false;
 assert.throws(()=>assertSettledLowBootstrap(failedRead,checkpoint,'factory_read_startup_observe'),/controlled.*success/i);
});

test('no-prompt Low and High metadata stages bind the same checkpoint and contain zero new work',()=>{
 const suffix:CopilotEffortEvent[]=[{type:'session.model_change',data:{newModel:testModel.modelId,reasoningEffort:'low'}},{type:'assistant.idle',data:{}}];
 assert.doesNotThrow(()=>assertMetadataOnlySuffix(suffix,checkpoint,{session,choice:{modelId:testModel.modelId,reasoningEffort:'low'}},{modelId:testModel.modelId,reasoningEffort:'low'}));
 assert.doesNotThrow(()=>assertMetadataOnlySuffix([{type:'assistant.idle',data:{}}],checkpoint,{session,choice:{modelId:testModel.modelId,reasoningEffort:'high'}},{modelId:testModel.modelId,reasoningEffort:'high'}));
 for(const type of ['user.message','assistant.turn_start','tool.execution_start','subagent.started'])
  assert.throws(()=>assertMetadataOnlySuffix([{type}],checkpoint,{session,choice:{modelId:testModel.modelId,reasoningEffort:'high'}},{modelId:testModel.modelId,reasoningEffort:'high'}),/execution/);
 assert.throws(()=>assertMetadataOnlySuffix([{type:'assistant.usage',data:{tokens:1}}],checkpoint,{session,choice:{modelId:testModel.modelId,reasoningEffort:'high'}},{modelId:testModel.modelId,reasoningEffort:'high'}),/execution/);
 assert.throws(()=>assertMetadataOnlySuffix(suffix,checkpoint,{session:randomUUID(),choice:{modelId:testModel.modelId,reasoningEffort:'low'}},{modelId:testModel.modelId,reasoningEffort:'low'}),/checkpoint session/);
 assert.throws(()=>assertMetadataOnlySuffix(suffix,checkpoint,{session,choice:{modelId:testModel.modelId,reasoningEffort:'medium'}} as never,{modelId:testModel.modelId,reasoningEffort:'medium'} as never),/invalid reasoning effort/);
 assert.throws(()=>assertMetadataOnlySuffix([] as CopilotEffortEvent[],checkpoint,{session,choice:{modelId:testModel.modelId,reasoningEffort:'high'}},{modelId:'gpt-6-sol',reasoningEffort:'high'}),/actual native choice/);
});

test('history prefix and configured Low continuation must stay bound to the checkpoint',()=>{
 const prefix=Buffer.from(bootstrap.map(event=>JSON.stringify(event)).join('\n')+'\n');
 assert.doesNotThrow(()=>assertHistoryPrefix(prefix,Buffer.concat([prefix,Buffer.from('{"type":"assistant.idle","data":{}}\n')])));
 assert.throws(()=>assertHistoryPrefix(prefix,Buffer.from('replaced journal')),/history prefix changed/);
 const invocation={backend:{cli:'copilot',model:testModel.modelId,reasoning:'low'},nativeResume:{provider:'copilot',session,path:checkpoint.path}};
 const continuation:CopilotEffortEvent[]=[...bootstrap,{type:'user.message',data:{content:'Resumed assignment'}},{type:'assistant.turn_start',data:{turnId:'continued'}},
  {type:'tool.execution_start',data:{toolName:'factory_read_startup_observe',toolCallId:'held-read',turnId:'continued'}},
  {type:'tool.execution_complete',data:{toolCallId:'held-read',turnId:'continued',success:true}},{type:'assistant.turn_end',data:{turnId:'continued'}},
  {type:'assistant.turn_start',data:{turnId:'continued-final'}},{type:'assistant.message',data:{content:'Structured waiting result'}},
  {type:'assistant.turn_end',data:{turnId:'continued-final'}}];
 assert.doesNotThrow(()=>assertConfiguredLowContinuation(invocation,checkpoint,continuation,bootstrap.length));
 const resetTurnIds=structuredClone(continuation);
 for(const event of resetTurnIds.slice(bootstrap.length))if(event.data?.turnId==='continued')event.data.turnId='low-root';
 assert.doesNotThrow(()=>assertConfiguredLowContinuation(invocation,checkpoint,resetTurnIds,bootstrap.length));
 const duplicateInEpoch=structuredClone(resetTurnIds);
 for(const event of duplicateInEpoch.slice(bootstrap.length))if(event.data?.turnId==='continued-final')event.data.turnId='low-root';
 assert.throws(()=>assertConfiguredLowContinuation(invocation,checkpoint,duplicateInEpoch,bootstrap.length),/missing or reused/);

 const optionalFailure:CopilotEffortEvent[]=[...continuation,
  {type:'tool.execution_start',data:{toolName:'view',toolCallId:'optional',turnId:'continued'}},
  {type:'tool.execution_complete',data:{toolCallId:'optional',success:false}}];
 assert.doesNotThrow(()=>assertConfiguredLowContinuation(invocation,checkpoint,optionalFailure,bootstrap.length));
 assert.throws(()=>assertConfiguredLowContinuation(invocation,checkpoint,optionalFailure.slice(0,-1),bootstrap.length),/settle/);
 const unknownCompletion=structuredClone(optionalFailure);delete unknownCompletion.at(-1)!.data!.success;
 assert.throws(()=>assertConfiguredLowContinuation(invocation,checkpoint,unknownCompletion,bootstrap.length),/settle/);
 const failedControlled=structuredClone(continuation);failedControlled.find(event=>event.type==='tool.execution_complete'&&event.data?.toolCallId==='held-read')!.data!.success=false;
 assert.throws(()=>assertConfiguredLowContinuation(invocation,checkpoint,failedControlled,bootstrap.length),/controlled.*success/);

 assert.throws(()=>assertConfiguredLowContinuation(invocation,checkpoint,bootstrap,bootstrap.length),/post-checkpoint continuation turn/);
 assert.throws(()=>assertConfiguredLowContinuation({...invocation,backend:{...invocation.backend,reasoning:'high'}},checkpoint,continuation,bootstrap.length),/configured test model\/Low/);
 assert.throws(()=>assertConfiguredLowContinuation({...invocation,nativeResume:{...invocation.nativeResume,session:randomUUID()}},checkpoint,continuation,bootstrap.length),/same native checkpoint/);
 assert.throws(()=>assertConfiguredLowContinuation(invocation,checkpoint,[...bootstrap,{type:'user.message',data:{content:'Resumed assignment'}},
  {type:'assistant.turn_start',data:{turnId:'continued'}},{type:'assistant.turn_end',data:{turnId:'continued'}}],bootstrap.length),/controlled read tool/);
});
