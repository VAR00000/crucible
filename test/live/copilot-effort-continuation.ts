import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {assertNoCopilotModelWork} from './copilot-effort-evidence.ts';

export interface CopilotContinuationCheckpoint {
 id:string;provider:'copilot';session:string;path:string;cwd:string;
}
export interface CopilotEffortEvent {type:string;data?:Record<string,any>;agentId?:string;}
type Choice={modelId:string;reasoningEffort:'low'|'high'};

const eventSession=(event:CopilotEffortEvent)=>event.data?.sessionId??event.data?.session;
const assertSession=(events:CopilotEffortEvent[],session:string)=>{
 const starts=events.filter(event=>event.type==='session.start'&&!event.agentId);
 assert.equal(starts.length,1,'Expected exactly one native root session');
 assert.equal(eventSession(starts[0]!),session,'Native root session identity changed');
};

/** Accept a Low checkpoint only after the exact root turn and its startup read settled. */
export function assertSettledLowBootstrap(events:CopilotEffortEvent[],checkpoint:CopilotContinuationCheckpoint,toolName:string):void{
 assert.ok(checkpoint.id&&checkpoint.provider==='copilot'&&checkpoint.session&&checkpoint.path&&checkpoint.cwd,'Incomplete Copilot checkpoint');
 assertSession(events,checkpoint.session);
 const start=events.find(event=>event.type==='session.start'&&!event.agentId)!;
 assert.deepEqual({model:start.data?.selectedModel,effort:start.data?.reasoningEffort},{model:testModel.modelId,effort:'low'},'Bootstrap root must be configured test model/Low');
 assert.equal(start.data?.context?.cwd,checkpoint.cwd,'Bootstrap root workspace changed');
 const turns=events.filter(event=>!event.agentId&&event.type==='assistant.turn_start');
 assert.ok(turns.length>=1,'Expected a completed Low root turn');
 const turnIds=new Set(turns.map(event=>event.data?.turnId));
 assert.ok(turnIds.size===turns.length&&![...turnIds].some(id=>id===undefined),'Low root turn identity is missing or reused');
 for(const id of turnIds)assert.ok(events.some(event=>!event.agentId&&event.type==='assistant.turn_end'&&event.data?.turnId===id),
  'Every Low root turn must complete before its checkpoint');
 const calls=events.filter(event=>event.type==='tool.execution_start'&&turnIds.has(event.data?.turnId));
 assert.ok(calls.some(event=>event.data?.toolName===toolName),'Expected the controlled startup read tool');
 for(const call of calls){
  const id=call.data?.toolCallId;
  assert.ok(id&&events.some(event=>event.type==='tool.execution_complete'&&event.data?.toolCallId===id&&typeof event.data?.success==='boolean'),
   'Every started Low root tool must settle');
  if(call.data?.toolName===toolName)assert.ok(events.some(event=>event.type==='tool.execution_complete'&&event.data?.toolCallId===id&&event.data?.success===true),
   'Every controlled read must complete successfully');
 }
}

/** Verify a reopening appended only metadata, without a prompt, turn, tool or delegate. */
export function assertMetadataOnlySuffix(events:CopilotEffortEvent[],checkpoint:CopilotContinuationCheckpoint,
 expected:{session:string;choice:Choice},actualChoice:Choice):void{
 assert.equal(expected.session,checkpoint.session,'Metadata session must reopen the exact checkpoint session');
 assert.ok(['low','high'].includes(expected.choice.reasoningEffort),'Metadata stage has an invalid reasoning effort');
 assert.deepEqual(expected.choice,{modelId:testModel.modelId,reasoningEffort:expected.choice.reasoningEffort},'Metadata stage must bind the exact test model tuple');
 assert.deepEqual(actualChoice,expected.choice,'Metadata stage actual native choice differs from the expected tuple');
 assertNoCopilotModelWork(events);
 for(const event of events){
  if(event.type==='session.start')assert.equal(eventSession(event),checkpoint.session,'Metadata session differs from checkpoint');
  if(event.type==='session.model_change'){
   const model=event.data?.newModel??event.data?.modelId;
   if(model!==undefined)assert.equal(model,expected.choice.modelId,'Metadata model tuple changed');
   const effort=event.data?.reasoningEffort??event.data?.effortLevel;
   if(effort!==undefined)assert.equal(effort,expected.choice.reasoningEffort,'Metadata effort tuple changed');
  }
 }
}

/** A native journal may grow, but every pre-checkpoint byte must remain unchanged. */
export function assertHistoryPrefix(before:Buffer,after:Buffer):void{
 assert.ok(after.length>=before.length,'Native history prefix changed: checkpoint history was truncated');
 assert.deepEqual(after.subarray(0,before.length),before,'Native history prefix changed');
}

/** Require Runner's real configured Low native resume to execute its continuation read. */
export function assertConfiguredLowContinuation(invocation:any,checkpoint:CopilotContinuationCheckpoint,events:CopilotEffortEvent[],checkpointEventCount:number):void{
 assert.deepEqual(invocation.backend,{cli:'copilot',model:testModel.modelId,reasoning:'low'},'Continuation must use configured test model/Low');
 assert.equal(invocation.nativeResume?.provider,'copilot');
 assert.equal(invocation.nativeResume?.session,checkpoint.session,'Continuation must resume the same native checkpoint');
 assert.equal(invocation.nativeResume?.path,checkpoint.path,'Continuation checkpoint path changed');
 assertSession(events,checkpoint.session);
 assert.ok(Number.isInteger(checkpointEventCount)&&checkpointEventCount>0&&checkpointEventCount<=events.length,'Invalid checkpoint event boundary');
 const suffix=events.slice(checkpointEventCount);
 const turns=suffix.filter(event=>!event.agentId&&event.type==='assistant.turn_start');
 // Native Copilot restarts turn numbering on process reopen; the retained
 // journal boundary and new prompt bind this epoch, not cross-epoch turn IDs.
 assert.ok(turns.length>=1,'Expected a post-checkpoint continuation turn');
 const turnIds=new Set(turns.map(event=>event.data?.turnId));
 assert.ok(turnIds.size===turns.length&&![...turnIds].some(id=>id===undefined),'Continuation turn identity is missing or reused');
 for(const id of turnIds){
  const start=turns.find(event=>event.data?.turnId===id)!;
  assert.ok(suffix.some(event=>event.type==='user.message'&&suffix.indexOf(event)<suffix.indexOf(start)),'Configured continuation prompt was not submitted');
  assert.ok(suffix.some(event=>event.type==='assistant.turn_end'&&event.data?.turnId===id),'Every post-checkpoint root turn must complete');
 }
 const calls=suffix.filter(event=>event.type==='tool.execution_start'&&turnIds.has(event.data?.turnId));
 assert.ok(calls.some(event=>event.data?.toolName==='factory_read_startup_observe'),'Configured continuation did not execute the controlled read tool');
 for(const call of calls){
  const id=call.data?.toolCallId;
  assert.ok(typeof id==='string'&&suffix.some(event=>event.type==='tool.execution_complete'&&event.data?.toolCallId===id&&typeof event.data?.success==='boolean'),
   'Every post-checkpoint continuation tool must settle');
  if(call.data?.toolName==='factory_read_startup_observe')assert.ok(suffix.some(event=>event.type==='tool.execution_complete'&&event.data?.toolCallId===id&&event.data?.success===true),
   'Every controlled continuation read must complete successfully');
 }
}
