import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {appendFileSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import {codexInstructionObserver,codexInstructionJournal} from '../src/agents/codex-instructions.ts';
import {codexInstructionFixture as fixture} from './codex-instruction-fixture.ts';

for(const kind of ['application','disabled','hook','foreign-turn','wrong-key'])test(`native application assignment context requires explicit scope and current provider provenance: ${kind}`,()=>{
 const f=fixture();try{
  let evidence:any;
  const observer=codexInstructionJournal(f.source,{validate:()=>{},publish:value=>{evidence=value;},applicationAssignment:kind!=='disabled'});
  const assignment='Current resumed role assignment.',row:any=f.context(`<herdr-factory-assignment>${assignment}</herdr-factory-assignment>`),meta=row.payload.internal_chat_message_metadata_passthrough;
  meta.turn_id=kind==='foreign-turn'?'older-turn':'turn';
  meta.content_item_kinds=[kind==='wrong-key'?'additional_content.other':'additional_content.herdr-factory-assignment'];
  meta.content_item_metadata=[{provenance:{type:'harness',hook:kind==='hook'}}];
  observer.accept(f.event());f.append(f.turn(),row,f.response());observer.refresh();
  if(kind==='application'){
   assert.equal(evidence?.text,assignment);assert.equal(evidence.transport,'additionalContext');assert.equal(evidence.turn,'turn');
   observer.accept(f.event('collection'));assert.equal(evidence,undefined);
   f.append(f.turn('collection'),f.response('collection'));observer.refresh();
   assert.equal((evidence as any)?.text,assignment);assert.equal((evidence as any)?.turn,'collection','Collection requires new output while retaining this invocation’s acknowledged application context');
  }
  else assert.equal(evidence,undefined);
  observer.close();
 }finally{f.close();}
});

for(const kind of ['acknowledged','provider-unannotated','unacknowledged','wrong-id','wrong-hash','client-authored','malformed-client-flag','hook-source','turn-before-ack','context-before-ack','partial-context-before-ack','old-history'])test(`refreshed factory context requires its acknowledged producer and a later native turn: ${kind}`,()=>{
 const f=fixture();try{
  const observer=codexInstructionObserver(f.factory,f.source),checkpoint={id:randomUUID(),sha256:createHash('sha256').update(f.prompt).digest('hex')};
  if(kind==='wrong-hash')checkpoint.sha256='0'.repeat(64);
  const row:any=f.context(`<herdr-factory-guidance id="${kind==='wrong-id'?randomUUID():checkpoint.id}">\n${f.prompt}\n</herdr-factory-guidance>`);
  const meta=row.payload.internal_chat_message_metadata_passthrough;meta.content_item_kinds=['unknown'];delete meta.content_item_metadata;
  row.metadata={client_authored:kind==='client-authored'};
  if(kind==='provider-unannotated')delete row.metadata;
  if(kind==='malformed-client-flag')row.metadata.client_authored='false';
  if(kind==='hook-source')meta.content_item_metadata=[{provenance:{type:'harness',hook:true}}];
  if(kind==='old-history')f.append(row);
  observer.expectInjection(checkpoint);
  if(kind!=='old-history')f.append(row);observer.refresh();
  if(kind==='turn-before-ack'){observer.accept(f.event());f.append(f.turn(),f.response());observer.refresh();}
  if(kind==='context-before-ack')f.append(f.turn());
  const context=JSON.stringify(f.turn()),split=Math.floor(context.length/2);
  if(kind==='partial-context-before-ack')appendFileSync(f.file,context.slice(0,split));
  if(kind!=='unacknowledged')observer.acknowledgeInjection(checkpoint.id);
  if(kind!=='turn-before-ack'){
   observer.accept(f.event());
   if(kind==='partial-context-before-ack')appendFileSync(f.file,context.slice(split)+'\n');
   else if(kind!=='context-before-ack')f.append(f.turn());
   f.append(f.response());observer.refresh();
  }
  else observer.refresh();
  const loaded=f.store.intake(f.intake.id).native!.loadedInstructions;
  if(['acknowledged','provider-unannotated'].includes(kind)){
   assert.equal(loaded?.revision,f.snapshot.revision);assert.equal(loaded.transport,'factoryInjection');assert.equal(loaded.source?.checkpoint,checkpoint.id);
  }else assert.equal(loaded?.revision,undefined);
  observer.close();
 }finally{f.close();}
});
