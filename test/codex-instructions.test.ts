import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,appendFileSync,renameSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/process-identity.ts';
import {openNativeFactory} from '../src/native-tools.ts';
import {captureInstructions,nativeAgentPrompt} from '../src/engineering-skills.ts';
import {codexInstructionObserver,codexInstructionBoundary,codexInstructionJournal} from '../src/codex-instructions.ts';
import {observeCodexFactory} from '../src/codex-reports.ts';
import {captureNativeInput} from '../src/native-journal.ts';

function fixture(suffix=''){
 const root=mkdtempSync(join(tmpdir(),'hf-codex-guidance-'+suffix));
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 const store=new FactoryStore(join(root,'factory.sqlite'));store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const session=randomUUID(),owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()};
 const backend={cli:'codex',model:'gpt-6-luna',reasoning:'low'} as const,snapshot=captureInstructions(root);
 const intake=store.createNativeIntake('p',{session,owner,backend,suppliedInstructions:snapshot}),file=join(root,'rollout.jsonl'),binding=join(root,'binding.json');
 writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,backend,bootstrap:'fixture'}));
 writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id:session,cli_version:'0.167.0'}})+'\n');
 store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,codexSession:{id:session,path:file}}});
 const factory=openNativeFactory(binding),prompt=nativeAgentPrompt(snapshot),append=(...rows:unknown[])=>appendFileSync(file,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
 const context=(text=prompt,time=1793999456.7799728)=>({type:'response_item',payload:{type:'message',role:'developer',content:[{type:'input_text',text}],
  internal_chat_message_metadata_passthrough:{turn_id:'auto-compact-0',create_time:time,content_item_kinds:['generic.developer_instructions'],
   content_item_metadata:[{provenance:{type:'developer_instructions',from_additional_requirements:false}}]}}});
 const turn=(id='turn')=>({type:'turn_context',payload:{turn_id:id}});
 let messages=0;
 const response=(id='turn')=>({type:'response_item',payload:{type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'Observed progress.'}]},
  metadata:{client_authored:false,retained_source:{complete:true,id:{turn_id:id,message_id:'message-'+(++messages),role:'assistant'}}}});
 const boundary=codexInstructionBoundary(file),source={session,path:file,start:0,identity:boundary.identity};
 const event=(id='turn')=>({method:'turn/started',params:{threadId:session,turn:{id}}});
 return {root,store,factory,intake,snapshot,session,owner,file,prompt,source,append,context,turn,response,event,close(){factory.close();store.close();}};
}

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

test('a loaded Codex revision requires native guidance and a canonical response in the observed turn',()=>{
 const f=fixture();try{
  const observer=codexInstructionObserver(f.factory,f.source);
  f.append(f.context());observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined);
  observer.accept(f.event());f.append(f.turn());observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions?.revision,undefined);
  f.append(f.response());observer.refresh();
  const loaded=f.store.intake(f.intake.id).native!.loadedInstructions!;
  assert.equal(loaded.revision,f.snapshot.revision);assert.equal(loaded.session,f.session);assert.equal(loaded.owner,f.owner.token);
  assert.equal(loaded.turn,'turn');assert.equal(loaded.source?.path,f.file);
  const before=f.store.intake(f.intake.id);observer.refresh();assert.deepEqual(f.store.intake(f.intake.id),before);
  f.append(f.response());observer.refresh();assert.deepEqual(f.store.intake(f.intake.id),before,'Repeated model output cannot churn intake revisions or stale the next answer');
  assert.equal(f.store.list().length,0);assert.deepEqual(before.messages,[]);
 }finally{f.close();}
});

test('invalidating instruction evidence fences cached and unread old context until a new context and turn respond',()=>{
 const f=fixture();try{
  const observer=codexInstructionObserver(f.factory,f.source);observer.accept(f.event());f.append(f.context(),f.turn(),f.response());observer.refresh();
  assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,f.snapshot.revision);
  f.append(f.context(),f.response());observer.invalidate();observer.refresh();observer.accept(f.event());
  assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined);
  observer.accept(f.event('new'));f.append(f.turn('new'),f.response('new'));observer.refresh();
  assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined,'A new response cannot revive context retained before invalidation');
  f.append(f.context(),f.response('new'));observer.refresh();
  assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,f.snapshot.revision);observer.close();
 }finally{f.close();}
});

test('guidance partially persisted before invalidation cannot qualify when its old record finishes later',()=>{
 const f=fixture();try{
  const observer=codexInstructionObserver(f.factory,f.source);observer.accept(f.event());f.append(f.context(),f.turn(),f.response());observer.refresh();
  const row=JSON.stringify(f.context()),split=Math.floor(row.length/2);appendFileSync(f.file,row.slice(0,split));observer.refresh();
  observer.invalidate();appendFileSync(f.file,row.slice(split)+'\n');
  observer.accept(f.event('new'));f.append(f.turn('new'),f.response('new'));observer.refresh();
  assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined);
  f.append(f.context(),f.response('new'));observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,f.snapshot.revision);observer.close();
 }finally{f.close();}
});

test('a resumed observer cannot reuse matching guidance from before its startup boundary',()=>{
 const f=fixture();try{
  f.append(f.context(),f.turn('old'),f.response('old'));
  const baseline=codexInstructionBoundary(f.file),observer=codexInstructionObserver(f.factory,{...f.source,start:baseline.offset});
  observer.accept(f.event('new'));f.append(f.turn('new'),f.response('new'));observer.refresh();
  assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined);
  f.append(f.context(),f.response('new'));observer.refresh();
  const loaded=f.store.intake(f.intake.id).native!.loadedInstructions!;
  assert.equal(loaded.revision,f.snapshot.revision);assert.equal(loaded.turn,'new');assert.ok(loaded.source!.offset>baseline.offset);
 }finally{f.close();}
});

for(const outputEarly of [false,true])test(`persisted ${outputEarly?'context and response':'context'} can precede its turn notification`,()=>{
 const f=fixture();try{
  const observer=codexInstructionObserver(f.factory,f.source);f.append(f.context(),f.turn());
  if(outputEarly)f.append(f.response());observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined);
  observer.accept(f.event());if(!outputEarly)f.append(f.response());observer.refresh();
  assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,f.snapshot.revision);
 }finally{f.close();}
});

test('unclassified, client-authored and misaligned guidance cannot establish native loading',()=>{
 const f=fixture();try{
  const observer=codexInstructionObserver(f.factory,f.source);observer.accept(f.event());f.append(f.turn());
  for(const kind of ['unknown','client','misaligned','requirements','wrong-source']){
   const row:any=f.context();
   if(kind==='unknown')row.payload.internal_chat_message_metadata_passthrough.content_item_kinds=['unknown'];
   if(kind==='client')row.metadata={client_authored:true};
   if(kind==='misaligned')row.payload.internal_chat_message_metadata_passthrough.content_item_kinds=['host_skills.instructions','generic.developer_instructions'];
   if(kind==='requirements')row.payload.internal_chat_message_metadata_passthrough.content_item_metadata[0].provenance.from_additional_requirements=true;
   if(kind==='wrong-source')row.payload.internal_chat_message_metadata_passthrough.content_item_metadata[0].provenance.type='harness';
   f.append(row,f.response());observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions?.revision,undefined,kind);
  }
 }finally{f.close();}
});

test('a new turn, changed context and compaction invalidate earlier native response evidence',()=>{
 const f=fixture();try{
  const observer=codexInstructionObserver(f.factory,f.source);observer.accept(f.event());f.append(f.context(),f.turn(),f.response());observer.refresh();
  assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,f.snapshot.revision);
  observer.accept(f.event('next'));assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined);
  f.append(f.turn('next'),f.response());observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined,'An older turn cannot supply the new response');
  observer.accept(f.event());f.append(f.response('next'));observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.turn,'next');
  f.append(f.context('A different native instruction profile.'));observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined);
  f.append(f.response('next'));observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,undefined);
  f.append({type:'compacted',payload:{}});observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined);
 }finally{f.close();}
});

for(const compacted of [false,true])test(`replaying an older canonical response cannot qualify restored guidance${compacted?' after compaction':''}`,()=>{
 const f=fixture();try{
  const observer=codexInstructionObserver(f.factory,f.source),earlier=f.response();observer.accept(f.event());
  f.append(f.context(),f.turn(),earlier);observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,f.snapshot.revision);
  f.append(f.context('A different native profile.'),f.response());observer.refresh();
  if(compacted)f.append({type:'compacted',payload:{}},f.turn());
  f.append(f.context(),earlier);observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions?.revision,undefined);
  f.append(f.response());observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,f.snapshot.revision);
 }finally{f.close();}
});

for(const failure of ['replacement','truncation','foreign-header','foreign-appended-header','invalid-json'])test(`a ${failure} makes guidance unavailable without changing the human goal`,()=>{
 const f=fixture();try{
  const observer=codexInstructionObserver(f.factory,f.source);observer.accept(f.event());f.append(f.context(),f.turn(),f.response());observer.refresh();
  const before=f.store.intake(f.intake.id);
  if(failure==='replacement'){renameSync(f.file,f.file+'.old');writeFileSync(f.file,'{}\n');}
  if(failure==='truncation')writeFileSync(f.file,'');
  if(failure==='foreign-header'){
   const fresh=join(f.root,'foreign.jsonl');writeFileSync(fresh,JSON.stringify({type:'session_meta',payload:{id:'foreign',cli_version:'0.167.0'}})+'\n');
   const current=f.store.intake(f.intake.id);f.store.updateIntake(current.id,current.revision,{native:{...current.native!,codexSession:{id:f.session,path:fresh}}});
   const source={...f.source,path:fresh,identity:codexInstructionBoundary(fresh).identity};
   assert.throws(()=>codexInstructionObserver(f.factory,source).refresh(),/session identity/);return;
  }
  if(failure==='invalid-json')appendFileSync(f.file,'{broken}\n');
  if(failure==='foreign-appended-header')f.append({type:'session_meta',payload:{id:'foreign',cli_version:'0.167.0'}},f.response());
  assert.throws(()=>observer.refresh());assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined);
  assert.deepEqual(f.store.intake(f.intake.id).messages,before.messages);assert.equal(f.store.list().length,0);
  assert.throws(()=>observer.refresh(),'A corrupted journal must not skip the failed record and restore an older match');
 }finally{f.close();}
});

test('partial UTF-8 records wait for completion and a replacement owner is never mutated',()=>{
 const f=fixture('π-');try{
  const observer=codexInstructionObserver(f.factory,f.source);observer.accept(f.event());
  const bytes=Buffer.from(JSON.stringify(f.context())+'\n'),split=bytes.indexOf(Buffer.from('π'))+1;
  assert.ok(split>0);appendFileSync(f.file,bytes.subarray(0,split));observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined);
  appendFileSync(f.file,bytes.subarray(split));f.append(f.turn(),f.response());observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,f.snapshot.revision);
  const current=f.store.intake(f.intake.id);f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...f.owner,token:randomUUID()}}});
  const retained=f.store.intake(f.intake.id);f.append(f.response());assert.throws(()=>observer.refresh(),/ownership/);assert.deepEqual(f.store.intake(f.intake.id),retained);
 }finally{f.close();}
});

test('a temporary SQLite lock retains native evidence for retry without rereading old owner history',()=>{
 const f=fixture();let lock:DatabaseSync|undefined;
 try{
  const observer=codexInstructionObserver(f.factory,f.source);observer.accept(f.event());f.append(f.context(),f.turn(),f.response());
  lock=new DatabaseSync(join(f.root,'factory.sqlite'));lock.exec('BEGIN IMMEDIATE');
  assert.throws(()=>observer.refresh(),/locked/);lock.exec('ROLLBACK');lock.close();lock=undefined;
  observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,f.snapshot.revision);
 }finally{if(lock){lock.exec('ROLLBACK');lock.close();}f.close();}
});

test('a partially persisted startup header waits for completion',()=>{
 const f=fixture();try{
  const bytes=readFileSync(f.file);writeFileSync(f.file,bytes.subarray(0,8));
  const observer=codexInstructionObserver(f.factory,f.source);
  assert.doesNotThrow(()=>observer.accept(f.event()));assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined);
  appendFileSync(f.file,bytes.subarray(8));f.append(f.context(),f.turn(),f.response());observer.refresh();
  assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,f.snapshot.revision);
 }finally{f.close();}
});

test('temporarily unavailable history recovers only when the same owned file returns',()=>{
 const f=fixture();try{
  const observer=codexInstructionObserver(f.factory,f.source);observer.accept(f.event());f.append(f.context(),f.turn(),f.response());observer.refresh();
  renameSync(f.file,f.file+'.hidden');assert.throws(()=>observer.refresh(),/ENOENT/);
  assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions,undefined);
  renameSync(f.file+'.hidden',f.file);observer.refresh();assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,f.snapshot.revision);
 }finally{f.close();}
});

test('a failed report does not strand instruction evidence persisted after the last native event',async()=>{
 const f=fixture(),stop=new AbortController();let attempts=0,failures=0;
 try{
  const observer=codexInstructionObserver(f.factory,f.source);observer.accept(f.event());f.append(f.context(),f.turn());
  f.factory.observeDelegation({type:'skill.invoked',id:'method',timestamp:'2026-11-06T12:00:00Z',data:{name:'review-method',path:'C:/fixture/review/SKILL.md'}});
  await observeCodexFactory(f.factory,{signal:stop.signal,
   refreshInstructions:()=>{observer.refresh();if(f.store.intake(f.intake.id).native!.loadedInstructions?.revision)stop.abort();},
   report:async()=>{attempts++;throw Error('Uncertain native report acknowledgment');},
   reportingFailed:()=>{failures++;f.append(f.response());}});
  assert.equal(attempts,1);assert.equal(failures,1);
  assert.equal(f.store.intake(f.intake.id).native!.loadedInstructions!.revision,f.snapshot.revision);
 }finally{stop.abort();f.close();}
});

test('publishing loaded guidance preserves an already queued human reply and its authority',async()=>{
 const f=fixture();try{
  const observer=codexInstructionObserver(f.factory,f.source);observer.accept(f.event());
  captureNativeInput(f.store,f.intake.id,'Explain the current status.','native-human','fixture',{human:true});
  const captured=f.store.intake(f.intake.id),result=await f.factory.tools.find(tool=>tool.name==='factory-answer')!.handler({
   turn:captured.native!.input!.id,revision:captured.revision,result:{message:'No execution was requested.',notes:'Read-only status reply.',ready:false,discussionOnly:true}});
  assert.equal(result.resultType,'success',result.textResultForLlm);
  const pending=f.store.intake(f.intake.id);assert.ok(pending.native!.response);
  f.append(f.context(),f.turn(),f.response());observer.refresh();const loaded=f.store.intake(f.intake.id);
  assert.equal(loaded.native!.loadedInstructions!.revision,f.snapshot.revision);
  assert.deepEqual(loaded.native!.response,pending.native!.response);assert.deepEqual(loaded.native!.input,pending.native!.input);
  assert.deepEqual(loaded.messages,pending.messages);assert.equal(loaded.pending,true);assert.equal(f.store.list().length,0);
 }finally{f.close();}
});
