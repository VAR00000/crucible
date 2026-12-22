import {testModel} from '../../src/install/test-model.ts';
// Replay retained native tool evidence without inference; original fixture failures stay failures.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';

const root=resolve(process.argv[2]),read=file=>JSON.parse(readFileSync(file,'utf8'));
const events=readFileSync(join(root,'native-events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
const binding=read(join(root,'state/binding.json')),session=binding.session;
const started=events.find(event=>event.method==='thread/started'&&event.params.thread.id===session)?.params.thread;
assert.ok(started?.path,'The native root rollout path must be observed');
const ids=[...new Set(events.filter(event=>event.method==='turn/started').map(event=>event.params.threadId))];
assert.equal(ids.length,3,'This retained diagnostic requested one root and two nested children');
const headers=new Map(),turns=[];
for(const id of ids){
 const files=readdirSync(dirname(started.path)).filter(file=>file.endsWith(id+'.jsonl'));assert.equal(files.length,1);
 const rows=readFileSync(join(dirname(started.path),files[0]),'utf8').trim().split('\n').map(JSON.parse);
 const header=rows.find(row=>row.type==='session_meta')?.payload;assert.equal(header?.id,id);assert.equal(header.cli_version,'0.166.0');headers.set(id,header);
 const observed=events.filter(event=>event.method==='turn/started'&&event.params.threadId===id).map(event=>event.params.turn.id);
 for(const turn of observed){
  const context=rows.findLast(row=>row.type==='turn_context'&&row.payload.turn_id===turn)?.payload;
  assert.equal(context?.model,testModel.modelId);assert.equal(context.effort,'low');turns.push({thread:id,turn,model:context.model,reasoning:context.effort});
 }
}
const calls=events.filter(event=>event.method==='item/completed'&&event.params.item?.type==='mcpToolCall'
 &&event.params.item.server==='herdr_factory'&&event.params.item.tool==='factory-context');assert.equal(calls.length,1);
const call=calls[0],witness=call.params.threadId,lead=headers.get(witness)?.parent_thread_id;
assert.notEqual(witness,session);assert.notEqual(lead,session);assert.equal(headers.get(lead)?.parent_thread_id,session);
assert.equal(headers.get(witness).model_provider,headers.get(session).model_provider);assert.equal(headers.get(lead).model_provider,headers.get(session).model_provider);
assert.equal(call.params.item.status,'completed');assert.ok(!call.params.item.error);assert.ok(!call.params.item.result.isError);
assert.ok(turns.some(turn=>turn.thread===witness&&turn.turn===call.params.turnId));
const context=JSON.parse(call.params.item.result.content[0].text);
assert.equal(context.intake.id,binding.intake);assert.equal(context.intake.native.session,session);assert.equal(context.intake.native.backend.cli,'codex');
assert.deepEqual(context.jobs,[]);assert.equal(context.turn,undefined);
const usageByThread=Object.fromEntries(ids.map(id=>[id,events.findLast(event=>event.method==='thread/tokenUsage/updated'&&event.params.threadId===id)?.params.tokenUsage??null]));
const proof={root,session,lead,witness,turns,nativeNestedFactoryContext:true,intake:binding.intake,
 usageByThread,totalKnownTokens:Object.values(usageByThread).reduce((sum,usage)=>sum+(usage?.total.totalTokens??0),0),
 unknownUsageThreads:ids.filter(id=>!usageByThread[id]),sourcePreservation:'unverified',userConfigPreservation:'unverified',inference:false,
 scope:'Replay establishes native nested MCP tool inheritance and observed test model/Low turns. Original probe failed on an active intermediate child; parent collection and application delivery are not qualified.'};
writeFileSync(join(root,'reconciled-child-tool-evidence.json'),JSON.stringify(proof,null,2));
console.log(JSON.stringify({root,nativeNestedFactoryContext:true,totalKnownTokens:proof.totalKnownTokens,modelTurns:turns.length,inference:false}));
