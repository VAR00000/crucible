import assert from 'node:assert/strict';
import {nativeStopContinuation} from '../../src/agents/native-journal.ts';
type Event={id?:string;type:string;agentId?:string;data:any};
type Expected={job:string;candidate:string;fingerprint:string;input:{id:string;event?:string;prompt:string}};
export function copilotForegroundReplyRendered(text:string,screen:string,copies=1){
 const normalize=(value:string)=>value.replace(/[^\p{L}\p{N}]+/gu,' ').trim().toLowerCase();
 return Number.isSafeInteger(copies)&&copies>0&&screen.split(/(?=^ ● )/m).filter(block=>/^ ● /.test(block)
  &&normalize(block.replace(/^ ● /,'')).startsWith(normalize(text))).length>=copies;
}
export function copilotForegroundReplyEvidence(events:Event[],expected:Expected){
 const submitted=events.findIndex(event=>event.type==='user.message'&&!event.agentId&&event.id===expected.input.event&&event.data?.content===expected.input.prompt
  &&(!event.data.source||event.data.source==='user'));
 assert.ok(submitted>=0);const human=events[submitted]!,after=events.slice(submitted+1);
 assert.equal(typeof human.data.interactionId,'string');
 const later=after.filter(event=>event.type==='user.message'&&!event.agentId);
 assert.ok(later.every(event=>event.data?.content===nativeStopContinuation),'A later human input supersedes this reply observation');
 const interactions=new Set([human.data.interactionId,...later.map(event=>event.data.interactionId)]);
 const turns=new Set(after.filter(event=>event.type==='assistant.turn_start'&&!event.agentId&&interactions.has(event.data.interactionId)).map(event=>event.data.turnId));
 const root=after.filter(event=>!event.agentId&&turns.has(event.data?.turnId));
 const completed=(id:string)=>root.find(event=>event.type==='tool.execution_complete'&&event.data.toolCallId===id&&event.data.success===true);
 const contexts=root.filter(event=>event.type==='tool.execution_start'&&/factory[-_]context$/.test(event.data.toolName));
 assert.ok(contexts.some(event=>{
  const reply=completed(event.data.toolCallId);if(!reply)return false;
  const context=JSON.parse(reply.data.result.content),job=context.jobs?.find((job:any)=>job.id===expected.job);
  return context.turn===expected.input.id&&job?.phase==='Completed'&&job.result?.fingerprint===expected.fingerprint
   &&job.evidence?.verification?.candidate===expected.candidate&&job.evidence.verification.resultFingerprint===expected.fingerprint;
 }),'Current root context must contain the actual retained result and independent verdict');
 const answer=root.find(event=>event.type==='tool.execution_start'&&/factory[-_]answer$/.test(event.data.toolName)
  &&event.data.arguments?.turn===expected.input.id&&event.data.arguments.result?.discussionOnly===true&&completed(event.data.toolCallId));
 assert.ok(answer,'A successful answer must bind the current captured input');
 const final=root.filter(event=>event.type==='assistant.message'&&interactions.has(event.data.interactionId)&&event.data?.content&&!event.data.toolRequests?.length).at(-1);
 assert.ok(final);const plain=final.data.content.replace(/[*`]/g,'');
 assert.match(plain,/Completed/i);assert.match(plain,/code[\s-]+review/i);assert.ok(plain.includes(expected.job.slice(0,8)));
 assert.match(plain,/2\.5/);assert.match(plain,/heading|sentence.case/i);
 assert.match(plain,/Independent verification:\s*accepted/i);
 assert.ok(root.some(event=>event.type==='assistant.turn_end'&&event.data.turnId===final.data.turnId));
 return {text:final.data.content as string};
}

export function copilotForegroundUsage(events:Event[]){
 const records=events.filter(event=>event.type==='session.usage_record'),identified=records.filter(event=>typeof event.data?.usage?.apiCallId==='string'&&event.data.usage.apiCallId);
 const usage=new Map(identified.map(event=>[event.data.usage.apiCallId,event.data.usage]));
 const sum=(key:string)=>usage.size&&identified.length===records.length&&[...usage.values()].every(item=>typeof item[key]==='number'&&Number.isFinite(item[key]))
  ?[...usage.values()].reduce((total,item)=>total+item[key],0):null;
 const input=sum('inputTokens'),cached=sum('cacheReadTokens'),output=sum('outputTokens');
 return {available:usage.size>0,complete:input!==null&&cached!==null&&output!==null,calls:usage.size,input,cached,output};
}
