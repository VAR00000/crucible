import assert from 'node:assert/strict';

export function nativeSendLifetimeEvidence(events:any[],rollout:any[],thread:string,expectedTurns:string[],
 backend:{model:string;reasoning:string}){
 const contexts=rollout.filter(row=>row.type==='turn_context');
 for(const row of contexts){
  assert.equal(row.payload.model,backend.model);assert.equal(row.payload.effort,backend.reasoning);
 }
 for(const id of expectedTurns)assert.ok(contexts.some(row=>row.payload.turn_id===id),'Each native turn must record its actual model and effort');
 const turns=events.filter(event=>event.method==='turn/started');
 assert.deepEqual(turns.map(event=>[event.params.threadId,event.params.turn.id]),expectedTurns.map(id=>[thread,id]));
 const taskIds=(type:string)=>rollout.filter(row=>row.type==='event_msg'&&row.payload.type===type).map(row=>row.payload.turn_id);
 assert.deepEqual(taskIds('task_started'),expectedTurns,'Unexpected durable turn starts');
 assert.deepEqual(taskIds('task_complete'),expectedTurns,'Unexpected durable turn completions');
 return turns.map(event=>event.params.turn.id);
}

// Shared by the live producer and retained-observation reconciliation.
export function nativeDiscussionEvidence(events:any[],thread:string,inputEvent:string){
 const turns=events.filter(event=>event.method==='turn/started'&&event.params.threadId===thread);
 assert.equal(turns.length,1);const turn=turns[0].params.turn.id;
 assert.ok(events.some(event=>event.method==='turn/completed'&&event.params.threadId===thread&&event.params.turn.id===turn&&event.params.turn.status==='completed'));
 const root=events.filter(event=>event.params?.threadId===thread&&event.params?.turnId===turn);
 const items=root.filter(event=>event.method==='item/completed').map(event=>event.params.item);
 for(const tool of ['factory-context','factory-answer'])assert.ok(items.some(item=>item.type==='mcpToolCall'&&item.server==='herdr_factory'&&item.tool===tool&&item.status==='completed'&&!item.error&&!item.result?.isError));
 const human=root.find(event=>event.method==='item/started'&&event.params.item?.type==='userMessage');
 assert.ok(human?.params.item.clientId);assert.ok(inputEvent.endsWith(':'+human.params.item.id));
 assert.ok(items.some(item=>item.type==='agentMessage'&&item.phase==='final_answer'&&item.text?.trim()));
 return turn;
}

/** A visible machine input alone cannot establish an assistant progress report. */
export function nativeWorkflowReportEvidence(events:any[],thread:string,inputs:{session:string;clientId:string}[],job:string,screen:string){
 const owned=new Set(inputs.filter(input=>input.session===thread).map(input=>input.clientId)),short=job.slice(0,8);
 const report=events.findIndex(event=>event.method==='item/started'&&event.params?.threadId===thread
  &&event.params.item?.type==='userMessage'&&owned.has(event.params.item.clientId)
  &&event.params.item.content?.some((part:any)=>part.type==='text'&&part.text.includes('Factory workflow observations')&&part.text.includes(short)&&part.text.includes('Paused')));
 assert.ok(report>=0,'Factory-authored report input must be observed in the actual native session');
 const turn=events[report].params.turnId;
 assert.ok(typeof turn==='string'&&turn);
 const normalize=(text:string)=>text.replace(/[*`]/g,'').replace(/\s+/g,' ').trim();
 const blocks=screen.split(/(?=^[•›] )/m).filter(block=>block.startsWith('• ')&&!/^• (Called|Explored|Ran)\b/.test(block)).map(normalize);
 for(let index=report+1;index<events.length;index++){
  const event=events[index],params=event.params,item=params?.item;
  if(event.method!=='item/completed'||params?.threadId!==thread||params.turnId!==turn||item?.type!=='agentMessage'
   ||typeof item.id!=='string'||typeof item.text!=='string'||!item.text.includes(short)||!/paused/i.test(item.text))continue;
  const started=events.slice(report+1,index).some(value=>value.method==='item/started'&&value.params?.threadId===thread
   &&value.params.turnId===turn&&value.params.item?.type==='agentMessage'&&value.params.item.id===item.id);
  const completed=events.slice(index+1).some(value=>value.method==='turn/completed'&&value.params?.threadId===thread
   &&value.params.turn?.id===turn&&value.params.turn.status==='completed');
  const identical=new Set(events.slice(0,index+1).filter(value=>value.method==='item/completed'&&value.params?.threadId===thread
   &&value.params.item?.type==='agentMessage'&&typeof value.params.item.text==='string'&&normalize(value.params.item.text).includes(normalize(item.text)))
   .map(value=>value.params.item.id));
  if(started&&completed&&blocks.filter(block=>block.includes(normalize(item.text))).length>=identical.size)
   return {turn,report:events[report].params.item.id,item:item.id,text:item.text};
 }
 throw Error('No subsequent successful native assistant report was rendered in an assistant screen block');
}
