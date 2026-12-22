import assert from 'node:assert/strict';
import {nativeStopContinuation} from '../../src/agents/native-journal.ts';
type Event={id?:string;type:string;agentId?:string;data:any};
type Expected={input:{id:string;event?:string;prompt:string};job:string;phase:string;generation:number;
 actions:{job:string;kind:string;execution?:string}[];status?:{method:'TDD';subject?:string};
 appliedActions?:(revision:number)=>{job:string;control:any}[]};

/** Live fixture evidence only: native events must bind the current human turn. */
export function copilotControlEvidence(events:Event[],expected:Expected){
 const index=events.findIndex(event=>event.type==='user.message'&&!event.agentId&&event.id===expected.input.event
  &&event.data.content===expected.input.prompt&&(!event.data.source||event.data.source==='user'));
 assert.ok(index>=0,'The actual root human event must be retained');
 const human=events[index]!,after=events.slice(index+1),later=after.filter(event=>event.type==='user.message'&&!event.agentId);
 assert.equal(typeof human.data.interactionId,'string');
 assert.ok(later.every(event=>event.data.content===nativeStopContinuation),'A newer human turn supersedes this observation');
 const interactions=new Set([human.data.interactionId,...later.map(event=>event.data.interactionId)]);
 const turns=new Set(after.filter(event=>event.type==='assistant.turn_start'&&!event.agentId&&interactions.has(event.data.interactionId)).map(event=>event.data.turnId));
 const root=after.filter(event=>!event.agentId&&turns.has(event.data?.turnId));
 const completed=(id:string)=>root.find(event=>event.type==='tool.execution_complete'&&event.data.toolCallId===id&&event.data.success===true);
 assert.ok(root.some(event=>{
  if(event.type!=='tool.execution_start'||!/factory[-_]context$/.test(event.data.toolName))return false;
  const reply=completed(event.data.toolCallId);if(!reply)return false;
  const context=JSON.parse(reply.data.result.content),job=context.jobs?.find((item:any)=>item.id===expected.job);
  return context.turn===expected.input.id&&job?.phase===expected.phase&&job.generation===expected.generation;
 }),'A successful current context must describe the observed assignment');
 const answer=root.find(event=>event.type==='tool.execution_start'&&/factory[-_]answer$/.test(event.data.toolName)
  &&event.data.arguments?.turn===expected.input.id&&completed(event.data.toolCallId));
 assert.ok(answer,'The current human answer must actually succeed');
 const acknowledgement=JSON.parse(completed(answer.data.toolCallId)!.data.result.content);
 assert.ok(acknowledgement.message==='Answer retained.'||acknowledgement.queued===true&&acknowledgement.turn===expected.input.id
  &&acknowledgement.message==='Answer saved. Runner processing is pending; inspect factory context for the resulting job state.');
 const result=answer.data.arguments.result;
 assert.ok(!result.action||result.actions===undefined,'A reply cannot combine shared and targeted controls');
 let actions=result.actions??[];
 if(result.action){
  assert.ok(Number.isSafeInteger(answer.data.arguments.revision)&&expected.appliedActions,'Shared controls need actual applied-job history');
  actions=expected.appliedActions!(answer.data.arguments.revision);
  assert.ok(actions.length>0&&actions.every((action:any)=>action.control.kind===result.action.kind));
 }
 const summarize=(items:any[])=>items.map(item=>({job:item.job,kind:item.control.kind,
  ...(item.control.kind==='amend'&&item.control.execution?{execution:item.control.execution}:{})})).sort((a,b)=>a.job.localeCompare(b.job));
 assert.deepEqual(summarize(actions),[...expected.actions].sort((a,b)=>a.job.localeCompare(b.job)),'Only the requested scopes may change');
 const final=root.findLast(event=>event.type==='assistant.message'&&event.data.content&&!event.data.toolRequests?.length&&interactions.has(event.data.interactionId));
 assert.ok(final);assert.ok(root.some(event=>event.type==='assistant.turn_end'&&event.data.turnId===final.data.turnId));
 if(expected.status){
  const text=final.data.content.replace(/[*`]/g,'');
  assert.ok(text.includes(expected.job.slice(0,8))||expected.status.subject&&text.toLowerCase().includes(expected.status.subject.toLowerCase()),
   'The status must identify the assignment by its captured ID or specific subject');
  const phase=/\b(?:phase|state)\s*:\s*(\w+)/i.exec(text)?.[1];assert.equal(phase?.toLowerCase(),expected.phase.toLowerCase());
  assert.match(text,/\b(?:method|skill)\s*:\s*(?:(?:observed|applied)[^\n]*?)?(?:TDD|test.driven development)\b/i);
  assert.match(text,/\bnext(?: outcome)?\s*:[^\n]*independent[^\n]*verif/i);
 }
 return {actions,text:final.data.content as string};
}
