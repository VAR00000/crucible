import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFileSync,appendFileSync,renameSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {codexInstructionBoundary} from '../src/agents/codex-instructions.ts';
import {codexInstructionFixture as fixture} from './codex-instruction-fixture.ts';

test('a loaded Codex revision requires native guidance and a canonical response in the observed turn',()=>{
 const f=fixture();try{
  const observer=f.observe();
  f.append(f.context());observer.refresh();assert.equal(f.loaded(),undefined);
  observer.accept(f.event());f.append(f.turn());observer.refresh();assert.equal(f.loaded()?.matches,undefined);
  f.append(f.response());observer.refresh();
  const loaded=f.loaded()!;
  assert.equal(loaded.matches,true);assert.equal(loaded.session,f.session);
  assert.equal(loaded.turn,'turn');assert.equal(loaded.source?.path,f.file);
  observer.refresh();assert.deepEqual(f.loaded(),loaded);
  f.append(f.response());observer.refresh();assert.deepEqual(f.loaded(),loaded,'Repeated model output does not change the evidence');
 }finally{f.close();}
});

test('invalidating instruction evidence fences cached and unread old context until a new context and turn respond',()=>{
 const f=fixture();try{
  const observer=f.observe();observer.accept(f.event());f.append(f.context(),f.turn(),f.response());observer.refresh();
  assert.equal(f.loaded()!.matches,true);
  f.append(f.context(),f.response());observer.invalidate();observer.refresh();observer.accept(f.event());
  assert.equal(f.loaded(),undefined);
  observer.accept(f.event('new'));f.append(f.turn('new'),f.response('new'));observer.refresh();
  assert.equal(f.loaded(),undefined,'A new response cannot revive context retained before invalidation');
  f.append(f.context(),f.response('new'));observer.refresh();
  assert.equal(f.loaded()!.matches,true);observer.close();
 }finally{f.close();}
});

test('guidance partially persisted before invalidation cannot qualify when its old record finishes later',()=>{
 const f=fixture();try{
  const observer=f.observe();observer.accept(f.event());f.append(f.context(),f.turn(),f.response());observer.refresh();
  const row=JSON.stringify(f.context()),split=Math.floor(row.length/2);appendFileSync(f.file,row.slice(0,split));observer.refresh();
  observer.invalidate();appendFileSync(f.file,row.slice(split)+'\n');
  observer.accept(f.event('new'));f.append(f.turn('new'),f.response('new'));observer.refresh();
  assert.equal(f.loaded(),undefined);
  f.append(f.context(),f.response('new'));observer.refresh();assert.equal(f.loaded()!.matches,true);observer.close();
 }finally{f.close();}
});

test('a resumed observer cannot reuse matching guidance from before its startup boundary',()=>{
 const f=fixture();try{
  f.append(f.context(),f.turn('old'),f.response('old'));
  const baseline=codexInstructionBoundary(f.file),observer=f.observe({...f.source,start:baseline.offset});
  observer.accept(f.event('new'));f.append(f.turn('new'),f.response('new'));observer.refresh();
  assert.equal(f.loaded(),undefined);
  f.append(f.context(),f.response('new'));observer.refresh();
  const loaded=f.loaded()!;
  assert.equal(loaded.matches,true);assert.equal(loaded.turn,'new');assert.ok(loaded.source!.offset>baseline.offset);
 }finally{f.close();}
});

for(const outputEarly of [false,true])test(`persisted ${outputEarly?'context and response':'context'} can precede its turn notification`,()=>{
 const f=fixture();try{
  const observer=f.observe();f.append(f.context(),f.turn());
  if(outputEarly)f.append(f.response());observer.refresh();assert.equal(f.loaded(),undefined);
  observer.accept(f.event());if(!outputEarly)f.append(f.response());observer.refresh();
  assert.equal(f.loaded()!.matches,true);
 }finally{f.close();}
});

test('unclassified, client-authored and misaligned guidance cannot establish native loading',()=>{
 const f=fixture();try{
  const observer=f.observe();observer.accept(f.event());f.append(f.turn());
  for(const kind of ['unknown','client','misaligned','requirements','wrong-source']){
   const row:any=f.context();
   if(kind==='unknown')row.payload.internal_chat_message_metadata_passthrough.content_item_kinds=['unknown'];
   if(kind==='client')row.metadata={client_authored:true};
   if(kind==='misaligned')row.payload.internal_chat_message_metadata_passthrough.content_item_kinds=['host_skills.instructions','generic.developer_instructions'];
   if(kind==='requirements')row.payload.internal_chat_message_metadata_passthrough.content_item_metadata[0].provenance.from_additional_requirements=true;
   if(kind==='wrong-source')row.payload.internal_chat_message_metadata_passthrough.content_item_metadata[0].provenance.type='harness';
   f.append(row,f.response());observer.refresh();assert.equal(f.loaded()?.matches,undefined,kind);
  }
 }finally{f.close();}
});

test('a new turn, changed context and compaction invalidate earlier native response evidence',()=>{
 const f=fixture();try{
  const observer=f.observe();observer.accept(f.event());f.append(f.context(),f.turn(),f.response());observer.refresh();
  assert.equal(f.loaded()!.matches,true);
  observer.accept(f.event('next'));assert.equal(f.loaded(),undefined);
  f.append(f.turn('next'),f.response());observer.refresh();assert.equal(f.loaded(),undefined,'An older turn cannot supply the new response');
  observer.accept(f.event());f.append(f.response('next'));observer.refresh();assert.equal(f.loaded()!.turn,'next');
  f.append(f.context('A different native instruction profile.'));observer.refresh();assert.equal(f.loaded(),undefined);
  f.append(f.response('next'));observer.refresh();assert.equal(f.loaded()!.matches,undefined);
  f.append({type:'compacted',payload:{}});observer.refresh();assert.equal(f.loaded(),undefined);
 }finally{f.close();}
});

for(const compacted of [false,true])test(`replaying an older canonical response cannot qualify restored guidance${compacted?' after compaction':''}`,()=>{
 const f=fixture();try{
  const observer=f.observe(),earlier=f.response();observer.accept(f.event());
  f.append(f.context(),f.turn(),earlier);observer.refresh();assert.equal(f.loaded()!.matches,true);
  f.append(f.context('A different native profile.'),f.response());observer.refresh();
  if(compacted)f.append({type:'compacted',payload:{}},f.turn());
  f.append(f.context(),earlier);observer.refresh();assert.equal(f.loaded()?.matches,undefined);
  f.append(f.response());observer.refresh();assert.equal(f.loaded()!.matches,true);
 }finally{f.close();}
});

for(const failure of ['replacement','truncation','foreign-header','foreign-appended-header','invalid-json'])test(`a ${failure} makes guidance unavailable`,()=>{
 const f=fixture();try{
  const observer=f.observe();observer.accept(f.event());f.append(f.context(),f.turn(),f.response());observer.refresh();
  if(failure==='replacement'){renameSync(f.file,f.file+'.old');writeFileSync(f.file,'{}\n');}
  if(failure==='truncation')writeFileSync(f.file,'');
  if(failure==='foreign-header'){
   const fresh=join(f.root,'foreign.jsonl');writeFileSync(fresh,JSON.stringify({type:'session_meta',payload:{id:'foreign',cli_version:'0.167.0'}})+'\n');
   const source={...f.source,path:fresh,identity:codexInstructionBoundary(fresh).identity};
   assert.throws(()=>f.observe(source).refresh(),/session identity/);return;
  }
  if(failure==='invalid-json')appendFileSync(f.file,'{broken}\n');
  if(failure==='foreign-appended-header')f.append({type:'session_meta',payload:{id:'foreign',cli_version:'0.167.0'}},f.response());
  assert.throws(()=>observer.refresh());assert.equal(f.loaded(),undefined);
  assert.throws(()=>observer.refresh(),'A corrupted journal must not skip the failed record and restore an older match');
 }finally{f.close();}
});

test('partial UTF-8 records wait for completion, and a lost owner stops the observation',()=>{
 const f=fixture();let owned=true;try{
  const observer=f.observe(f.source,{validate:()=>{if(!owned)throw Error('Session ownership changed');}});observer.accept(f.event());
  const bytes=Buffer.from(JSON.stringify(f.context())+'\n'),split=bytes.indexOf(Buffer.from('π'))+1;
  assert.ok(split>0);appendFileSync(f.file,bytes.subarray(0,split));observer.refresh();assert.equal(f.loaded(),undefined);
  appendFileSync(f.file,bytes.subarray(split));f.append(f.turn(),f.response());observer.refresh();assert.equal(f.loaded()!.matches,true);
  owned=false;f.append(f.response());assert.throws(()=>observer.refresh(),/ownership/);
 }finally{f.close();}
});

test('evidence whose publication failed is kept for the next refresh',()=>{
 const f=fixture();let locked=false;try{
  const observer=f.observe(f.source,{publish:()=>{if(locked)throw Error('database is locked');}});observer.accept(f.event());f.append(f.context(),f.turn(),f.response());
  locked=true;assert.throws(()=>observer.refresh(),/locked/);assert.equal(f.loaded(),undefined);
  locked=false;observer.refresh();assert.equal(f.loaded()!.matches,true);
 }finally{f.close();}
});

test('a partially persisted startup header waits for completion',()=>{
 const f=fixture();try{
  const bytes=readFileSync(f.file);writeFileSync(f.file,bytes.subarray(0,8));
  const observer=f.observe();
  assert.doesNotThrow(()=>observer.accept(f.event()));assert.equal(f.loaded(),undefined);
  appendFileSync(f.file,bytes.subarray(8));f.append(f.context(),f.turn(),f.response());observer.refresh();
  assert.equal(f.loaded()!.matches,true);
 }finally{f.close();}
});

test('temporarily unavailable history recovers only when the same owned file returns',()=>{
 const f=fixture();try{
  const observer=f.observe();observer.accept(f.event());f.append(f.context(),f.turn(),f.response());observer.refresh();
  renameSync(f.file,f.file+'.hidden');assert.throws(()=>observer.refresh(),/ENOENT/);
  assert.equal(f.loaded(),undefined);
  renameSync(f.file+'.hidden',f.file);observer.refresh();assert.equal(f.loaded()!.matches,true);
 }finally{f.close();}
});
