import {testModel} from '../../src/install/test-model.ts';
// Replay the controlled native child fixture without launching a provider or model.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const json=file=>JSON.parse(readFileSync(file,'utf8'));
const lines=file=>readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);

export function qualifyChildEvidence(root){
 const directory=join(root,'invocation'),session=json(join(directory,'native-session.json')),family=json(join(directory,'native-family.json'));
 assert.equal(session.model,testModel.modelId);assert.equal(session.reasoning,'low');
 assert.equal(family.root,session.session);assert.equal(family.threads.length,1);const child=family.threads[0];assert.equal(child.parent,session.session);
 assert.equal(child.model,testModel.modelId);assert.equal(child.reasoning,'low');
 const events=lines(join(directory,'codex-events.jsonl')),childRows=lines(child.path),parentRows=lines(json(join(directory,'native-checkpoint.json')).path);
 const childHeader=childRows.find(row=>row.type==='session_meta').payload,parentHeader=parentRows.find(row=>row.type==='session_meta').payload;
 assert.equal(typeof parentHeader.model_provider,'string');assert.ok(parentHeader.model_provider);assert.equal(childHeader.model_provider,parentHeader.model_provider);
 assert.equal(childHeader.cli_version,'0.166.0');assert.equal(parentHeader.cli_version,'0.166.0');
 assert.equal(childHeader.id,child.id);assert.equal(childHeader.parent_thread_id,session.session);assert.equal(parentHeader.id,session.session);
 assert.equal(typeof childHeader.agent_path,'string');assert.ok(childHeader.agent_path);
 const childTurn=events.findLast(event=>event.method==='turn/completed'&&event.params.threadId===child.id).params.turn;
 assert.equal(childTurn.status,'completed');
 const context=childRows.findLast(row=>row.type==='turn_context').payload;assert.equal(context.turn_id,childTurn.id);assert.equal(context.model,testModel.modelId);assert.equal(context.effort,'low');
 const childAnswer=childRows.findLast(row=>row.type==='response_item'&&row.payload.type==='message'&&row.payload.role==='assistant'&&row.payload.phase==='final_answer'&&row.metadata?.client_authored===false);
 assert.ok(childAnswer,'Retained native child final message is required');assert.equal(childAnswer.metadata.retained_source.complete,true);assert.equal(childAnswer.metadata.retained_source.id.turn_id,childTurn.id);
 assert.equal(childAnswer.payload.content.filter(item=>item.type==='output_text').map(item=>item.text).join(''),'child-model-low-ok');
 const expected=`Message Type: FINAL_ANSWER\nTask name: /root\nSender: ${childHeader.agent_path}\nPayload:\nchild-model-low-ok`;
 const receiptIndex=parentRows.findIndex(row=>row.type==='response_item'&&row.payload.type==='agent_message'&&row.metadata?.client_authored===false
  &&row.payload.author===childHeader.agent_path&&row.payload.recipient==='/root'
  &&row.payload.internal_chat_message_metadata_passthrough?.content_item_metadata?.some(item=>item.provenance?.type==='tool'&&item.provenance.namespace==='collaboration')
  &&row.payload.content?.some(item=>item.type==='input_text'&&item.text===expected));
 assert.ok(receiptIndex>=0,'The parent must retain its actual native child-result delivery');
 const parentTurn=events.findLast(event=>event.method==='turn/completed'&&event.params.threadId===session.session).params.turn;assert.equal(parentTurn.status,'completed');
 const finalIndex=parentRows.findLastIndex(row=>row.type==='response_item'&&row.payload.type==='message'&&row.payload.role==='assistant'&&row.payload.phase==='final_answer'
  &&row.metadata?.client_authored===false&&row.metadata.retained_source?.complete===true&&row.metadata.retained_source.id?.turn_id===parentTurn.id);
 assert.ok(finalIndex>receiptIndex,'Parent final answer must follow native delivery and belong to its successful turn');
 assert.equal(JSON.parse(parentRows[finalIndex].payload.content.filter(item=>item.type==='output_text').map(item=>item.text).join('')).message,'codex-native-worker-children-ok');
 assert.equal(parentRows[receiptIndex].payload.internal_chat_message_metadata_passthrough.turn_id,parentTurn.id);
 assert.ok(Date.parse(parentRows[receiptIndex].timestamp)>Date.parse(childAnswer.timestamp));
 const ids=[session.session,child.id],usageByThread=Object.fromEntries(ids.map(id=>[id,events.findLast(event=>event.method==='thread/tokenUsage/updated'&&event.params.threadId===id)?.params.tokenUsage??null]));
 const rootTurns=events.filter(event=>event.method==='turn/started'&&event.params.threadId===session.session).length,childTurns=events.filter(event=>event.method==='turn/started'&&event.params.threadId===child.id).length;
 assert.equal(rootTurns,1);assert.equal(childTurns,1);
 const result={root,rootSession:session.session,childSession:child.id,parentTurn:parentTurn.id,childTurn:childTurn.id,childModel:context.model,childReasoning:context.effort,modelProvider:parentHeader.model_provider,
  nativeResultDelivered:true,parentRespondedAfterDelivery:true,receiptTimestamp:parentRows[receiptIndex].timestamp,rootModelTurnsStarted:rootTurns,childModelTurnsStarted:childTurns,modelTurnsStarted:rootTurns+childTurns,
  usageByThread,totalKnownTokens:Object.values(usageByThread).reduce((sum,usage)=>sum+(usage?.total.totalTokens??0),0),unknownUsageThreads:ids.filter(id=>!usageByThread[id]),
  scope:'Replay of the controlled one-child native fixture. Proves its actual result delivery, model/effort and usage. No new inference, generic nested receipt gate or factory delivery.'};
 writeFileSync(join(root,'child-evidence.json'),JSON.stringify(result,null,2));return result;
}


export function rejectForgedChildEvidence(source){
 const results=[];
 for(const mode of ['untrusted-message','wrong-child-turn','wrong-author','no-parent-reply','forged-content','stale-time','wrong-child-model','wrong-child-provider','failed-parent','interrupted-parent','wrong-parent-turn','parent-final-client-authored']){
  const root=mkdtempSync(join(source,'negative-'+mode+'-')),dir=join(root,'invocation');mkdirSync(dir);
  const family=json(join(source,'invocation/native-family.json')),checkpoint=json(join(source,'invocation/native-checkpoint.json'));
  const parent=lines(checkpoint.path),child=lines(family.threads[0].path),events=lines(join(source,'invocation/codex-events.jsonl'));
  const delivery=parent.find(row=>row.type==='response_item'&&row.payload.type==='agent_message');
  const parentFinal=parent.findLast(row=>row.type==='response_item'&&row.payload.type==='message'&&row.payload.role==='assistant'&&row.payload.phase==='final_answer');
  if(mode==='untrusted-message')delivery.metadata.client_authored=true;
  if(mode==='wrong-author')delivery.payload.author='/root/forged';
  if(mode==='forged-content')delivery.payload.content[0].text='Untrusted wrapper with child-model-low-ok';
  if(mode==='stale-time')delivery.timestamp='2026-01-01T00:00:00.000Z';
  if(mode==='wrong-child-turn')child.findLast(row=>row.type==='response_item'&&row.payload.type==='message'&&row.payload.role==='assistant').metadata.retained_source.id.turn_id='foreign-turn';
  if(mode==='wrong-child-provider')child.find(row=>row.type==='session_meta').payload.model_provider='forged-provider';
  if(mode==='wrong-child-model')child.findLast(row=>row.type==='turn_context').payload.model='forged-model';
  if(mode==='failed-parent'||mode==='interrupted-parent')events.findLast(event=>event.method==='turn/completed'&&event.params.threadId===family.root).params.turn.status=mode==='failed-parent'?'failed':'interrupted';
  if(mode==='wrong-parent-turn')parentFinal.metadata.retained_source.id.turn_id='foreign-parent-turn';
  if(mode==='parent-final-client-authored')parentFinal.metadata.client_authored=true;
  const parentRows=mode==='no-parent-reply'?parent.filter(row=>!(row.payload?.phase==='final_answer'&&(row.type==='event_msg'&&row.payload.type==='agent_message'||row.type==='response_item'&&row.payload.type==='message'&&row.payload.role==='assistant'))):parent;
  checkpoint.path=join(root,'parent.jsonl');family.threads[0].path=join(root,'child.jsonl');
  writeFileSync(checkpoint.path,parentRows.map(JSON.stringify).join('\n')+'\n');writeFileSync(family.threads[0].path,child.map(JSON.stringify).join('\n')+'\n');
  writeFileSync(join(dir,'native-checkpoint.json'),JSON.stringify(checkpoint));writeFileSync(join(dir,'native-family.json'),JSON.stringify(family));
  writeFileSync(join(dir,'native-session.json'),readFileSync(join(source,'invocation/native-session.json')));writeFileSync(join(dir,'codex-events.jsonl'),events.map(JSON.stringify).join('\n')+'\n');
  assert.throws(()=>qualifyChildEvidence(root),undefined,mode+' evidence must be rejected');results.push({mode,root,rejected:true});
 }
 writeFileSync(join(source,'negative-evidence.json'),JSON.stringify(results,null,2));return {cases:results.length,allRejected:true,inference:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){const root=resolve(process.argv[2]);console.log(JSON.stringify(process.argv.includes('--negative')?rejectForgedChildEvidence(root):qualifyChildEvidence(root)));}
