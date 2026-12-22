import './require-harness.ts';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {test} from 'node:test';
import {auditCodexResultReceipts} from '../src/agents/codex-receipts.ts';
import {receiptFixture} from './codex-receipt-fixture.ts';

for(const problem of ['none','partial-text','summary-view'])test(`incomplete child receipt requires full completed native result: ${problem}`,async()=>{
 const native=receiptFixture({child:'root'},()=> 'owner-turn',()=> 'Owner result');
 const connection={request:async<T>(_method:string,params:Record<string,unknown>):Promise<T>=>{
  const result=native.read(params.threadId as string);
  if(params.threadId==='child'){
   const rows=readFileSync(result.thread.path,'utf8').trim().split('\n').map(line=>JSON.parse(line));
   rows.at(-1).metadata.retained_source.complete=false;
   writeFileSync(result.thread.path,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
   Object.assign(result.thread.turns[0]!,{itemsView:problem==='summary-view'?'summary':'full',
    items:[{type:'agentMessage',id:'reloaded-child',phase:'final_answer',text:problem==='partial-text'?'Result':'Result from child'}]});
  }
  return result as T;
 }};
 const audit=()=>auditCodexResultReceipts(connection,'root','owner-turn','Owner result',[{id:'child',parent:'root',active:false}]);
 if(problem==='none')assert.deepEqual((await audit()).receipts.map(receipt=>receipt.state),['collected']);
 else await assert.rejects(audit(),/Native completed child result evidence is unavailable/);
});

for(const problem of ['none','partial-text','summary-view','wrong-turn','in-progress','client-authored','wrong-role','missing-final','conflicting-finals'])
test(`incomplete retained final requires full completed native turn evidence: ${problem}`,async()=>{
 const native=receiptFixture({child:'root'},()=> 'owner-turn',()=> 'Owner result');
 const connection={request:async<T>(_method:string,params:Record<string,unknown>):Promise<T>=>{
  const result=native.read(params.threadId as string);
  if(params.threadId==='root'){
   const rows=readFileSync(result.thread.path,'utf8').trim().split('\n').map(line=>JSON.parse(line)),final=rows.at(-1);
   final.metadata.retained_source.complete=false;
   if(problem==='client-authored')final.metadata.client_authored=true;
   if(problem==='wrong-role')final.metadata.retained_source.id.role='user';
   writeFileSync(result.thread.path,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
   const turn=result.thread.turns[0]!;
   // Native reload rewrites item IDs; completed turn identity and exact text bind the final.
   Object.assign(turn,{itemsView:problem==='summary-view'?'summary':'full',status:problem==='in-progress'?'inProgress':'completed',
    id:problem==='wrong-turn'?'foreign-turn':'owner-turn',items:problem==='missing-final'?[]:
     [{type:'agentMessage',id:'reloaded-item-31',phase:'final_answer',text:problem==='partial-text'?'Owner':'Owner result'},
      ...(problem==='conflicting-finals'?[{type:'agentMessage',id:'reloaded-item-32',phase:'final_answer',text:'Changed result'}]:[])]});
  }
  return result as T;
 }};
 const audit=()=>auditCodexResultReceipts(connection,'root','owner-turn','Owner result',[{id:'child',parent:'root',active:false}]);
 if(problem==='none')assert.deepEqual((await audit()).outstanding,[]);
 else await assert.rejects(audit(),/Native owner result changed before receipt verification/);
});

test('nested native receipts retain the canonical header when fork history copies ancestor headers',async()=>{
 const native=receiptFixture({lead:'root',witness:'lead'},()=> 'owner-turn',()=> 'Owner result');
 const parents:Record<string,string>={lead:'root',witness:'lead'};
 const connection={request:async<T>(_method:string,params:Record<string,unknown>):Promise<T>=>{
  const id=params.threadId as string,result=native.read(id),file=result.thread.path;
  const rows=readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const inherited=[];let ancestor=parents[id];
  while(ancestor){
   const header=JSON.parse(readFileSync(native.read(ancestor).thread.path,'utf8').split('\n')[0]!);
   inherited.push(header);ancestor=parents[ancestor];
  }
  rows.splice(1,0,...inherited);writeFileSync(file,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  return result as T;
 }};
 const report=await auditCodexResultReceipts(connection,'root','owner-turn','Owner result',[
  {id:'lead',parent:'root',active:false},{id:'witness',parent:'lead',active:false}]);
 assert.deepEqual(report.outstanding,[]);assert.deepEqual(report.receipts.map(r=>r.state),['collected','collected']);
 assert.deepEqual(report.receipts.map(r=>r.actor),['/root/lead','/root/lead/witness']);
});

for(const problem of ['foreign','wrong-parent','wrong-version'])test(`copied native receipt headers reject ${problem} ancestry`,async()=>{
 const native=receiptFixture({child:'root'},()=> 'owner-turn',()=> 'Owner result');
 const connection={request:async<T>(_method:string,params:Record<string,unknown>):Promise<T>=>{
  const result=native.read(params.threadId as string);
  if(params.threadId==='child'){
   const rows=readFileSync(result.thread.path,'utf8').trim().split('\n').map(line=>JSON.parse(line));
   rows.splice(1,0,{type:'session_meta',payload:{id:problem==='foreign'?'unrelated':'root',
    cli_version:problem==='wrong-version'?'unknown':'0.166.0',...(problem==='wrong-parent'?{parent_thread_id:'unrelated'}:{})}});
   writeFileSync(result.thread.path,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  }
  return result as T;
 }};
 await assert.rejects(auditCodexResultReceipts(connection,'root','owner-turn','Owner result',
  [{id:'child',parent:'root',active:false}]),/Native result receipt session identity changed/);
});

for(const phase of ['normal','late-active-after-failure','late-active-no-turn'])test(`native receipt audit preserves ${phase} ownership`,async()=>{
 const native=receiptFixture({child:'root'},()=> 'owner-turn',()=> 'Owner result');
 const connection={request:async<T>(_method:string,params:Record<string,unknown>):Promise<T>=>{
  const result=native.read(params.threadId as string);
  if(params.threadId==='child'&&phase!=='normal'){
   result.thread.status.type='active';if(phase==='late-active-no-turn')result.thread.turns=[];else result.thread.turns[0]!.status='failed';
  }
  return result as T;
 }};
 const report=await auditCodexResultReceipts(connection,'root','owner-turn','Owner result',[{id:'child',parent:'root',active:false}]);
 assert.deepEqual(report.outstanding,phase==='normal'?[]:['child'],'A last-known terminal turn cannot hide a currently active child');
});


for(const problem of ['missing-delivery','stale-delivery','forged-delivery','wrong-actor','wrong-recipient','wrong-receiving-turn','wrong-content','foreign-parent-final','failed-parent','interrupted-parent','wrong-child-turn','untrusted-child-final','missing-header','wrong-session','wrong-native-parent','invalid-status','missing-file','invalid-file-tail','same-text-new-turn','owner-changed'])test(`native result receipts reject ${problem}`,async()=>{
 const native=receiptFixture({child:'root'},()=> 'owner-turn',()=> 'Owner result');if(problem==='missing-delivery')native.uncollected.add('child');
 const connection={request:async<T>(_method:string,params:Record<string,unknown>):Promise<T>=>{
  const result=native.read(params.threadId as string),file=result.thread.path,rows=readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const final=rows.findLast(row=>row.type==='response_item'&&row.payload.type==='message'),delivery=rows.find(row=>row.type==='response_item'&&row.payload.type==='agent_message');
  if(params.threadId==='root'){
   if(problem==='stale-delivery')delivery.timestamp='2025-01-01T00:00:00.000Z';
   if(problem==='forged-delivery')delivery.metadata.client_authored=true;
   if(problem==='wrong-actor')delivery.payload.author='/root/foreign';
   if(problem==='wrong-recipient')delivery.payload.recipient='/root/foreign';
   if(problem==='wrong-receiving-turn')delivery.payload.internal_chat_message_metadata_passthrough.turn_id='foreign-turn';
   if(problem==='wrong-content')delivery.payload.content[0].text='Mentioning Result from child is not a receipt';
   if(problem==='foreign-parent-final')final.metadata.retained_source.id.turn_id='foreign-turn';
   if(problem==='failed-parent')result.thread.turns[0]!.status='failed';
   if(problem==='interrupted-parent')result.thread.turns[0]!.status='interrupted';
   if(problem==='owner-changed')result.thread.turns[0]!.id='newer-owner-turn';
  }else{
   if(problem==='wrong-child-turn')final.metadata.retained_source.id.turn_id='foreign-turn';
   if(problem==='untrusted-child-final')final.metadata.client_authored=true;
   if(problem==='missing-header')rows.shift();
   if(problem==='wrong-session')rows[0]!.payload.id='foreign';
   if(problem==='wrong-native-parent')rows[0]!.payload.parent_thread_id='foreign';
   if(problem==='invalid-status')result.thread.status.type='unknown';
   if(problem==='missing-file')result.thread.path=file+'.missing';
   if(problem==='same-text-new-turn'){
    final.metadata.retained_source.id.turn_id='new-child-turn';final.timestamp='2027-01-01T00:00:00.000Z';result.thread.turns[0]!.id='new-child-turn';
   }
  }
  writeFileSync(file,rows.map(row=>JSON.stringify(row)).join('\n')+'\n'+(problem==='invalid-file-tail'&&params.threadId==='child'?'{"type":':''));return result as T;
 }};
 const running=auditCodexResultReceipts(connection,'root','owner-turn','Owner result',[{id:'child',parent:'root',active:false}]);
 if(['missing-delivery','stale-delivery','forged-delivery','wrong-actor','wrong-recipient','wrong-receiving-turn','wrong-content','same-text-new-turn'].includes(problem)){
  const report=await running;assert.deepEqual(report.outstanding,['child']);assert.equal(report.receipts[0]!.state,'uncollected');
 }else await assert.rejects(running,/Native/);
});

for(const status of ['failed','interrupted'])test(`native ${status} child turn is recorded without inventing a successful result receipt`,async()=>{
 const native=receiptFixture({child:'root'},()=> 'owner-turn',()=> 'Owner result');
 const connection={request:async<T>(_method:string,params:Record<string,unknown>):Promise<T>=>{const result=native.read(params.threadId as string);if(params.threadId==='child')result.thread.turns[0]!.status=status;return result as T;}};
 const report=await auditCodexResultReceipts(connection,'root','owner-turn','Owner result',[{id:'child',parent:'root',active:false}]);
 assert.equal(report.receipts[0]!.state,'no-result-'+status);assert.notEqual(report.receipts[0]!.state,'collected');
});
