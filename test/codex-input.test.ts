import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {nativeBootstrap,nativeStopContinuation} from '../src/agents/native-journal.ts';
import {codexInputObserver,syncCodexInput} from '../src/frontend/codex-input.ts';
import {CodexRpcError} from '../src/agents/codex-connection.ts';
import {codexReportText} from '../src/agents/codex-report-context.ts';

function fixture(continuation?:{ready?:boolean;submit:(prompt:string,expectedTurnId?:string,reportId?:string)=>Promise<void>;error:(error:unknown)=>void}){
 const root=mkdtempSync(join(tmpdir(),'hf-codex-input-'));
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 const store=new FactoryStore(join(root,'factory.sqlite'));store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const session=randomUUID(),owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()};
 const backend={cli:'codex',model:testModel.modelId,reasoning:'low'} as const,intake=store.createNativeIntake('p',{session,owner,backend});
 const file=join(root,'binding.json');writeFileSync(file,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,backend,bootstrap:nativeBootstrap}));
 const factory=openNativeFactory(file),owned=new Set(['factory-input']),observer=codexInputObserver(factory,session,owned,continuation);
 const event=(text:string,itemId='item',clientId:string|null='tui-input',threadId:string=session,type='userMessage',method='item/started')=>({method,
  params:{threadId,turnId:'turn',item:{id:itemId,clientId,type,content:[{type:'text',text}]}}});
 return {root,store,intake,factory,observer,event,session,close(){factory.close();store.close();}};
}

test('native activity preserves a concurrent intake update instead of failing its stale revision',()=>{
 const f=fixture({submit:async()=>{},error:()=>{}});
 try{
  const context=f.factory.context;let injected=false;
  f.factory.context=purpose=>{
   const observed=context(purpose);
   if(!injected){injected=true;f.store.updateIntake(observed.intake.id,observed.intake.revision,
    {notes:'newer human context',native:{...observed.intake.native!,input:{id:'new-human',prompt:'Keep this new request',kind:'message',human:true,intentRevisions:{}}}});}
   return observed;
  };
  assert.doesNotThrow(()=>f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}}));
  const current=f.store.intake(f.intake.id);
  assert.equal(current.native!.active,true);assert.equal(current.notes,'newer human context');
  assert.equal(current.native!.input!.id,'new-human');assert.equal(current.native!.input!.prompt,'Keep this new request');
 }finally{f.close();}
});

test('native activity cannot update an owner replaced after its context read',()=>{
 const f=fixture({submit:async()=>{},error:()=>{}});
 try{
  const context=f.factory.context;let injected=false;
  f.factory.context=purpose=>{
   const observed=context(purpose);
   if(!injected){injected=true;f.store.updateIntake(observed.intake.id,observed.intake.revision,
    {native:{...observed.intake.native!,active:false,owner:{...observed.intake.native!.owner!,token:'replacement-owner'}}});}
   return observed;
  };
  assert.throws(()=>f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}}));
  assert.equal(f.store.intake(f.intake.id).native!.active,false);
  assert.equal(f.store.intake(f.intake.id).native!.owner!.token,'replacement-owner');
 }finally{f.close();}
});

test('Codex guidance refresh uses one serialized observed-idle checkpoint without creating human input',async()=>{
 const f=fixture({submit:async()=>{throw Error('Refresh must not start model inference');},error:()=>{}});
 try{
  const before=f.store.intake(f.intake.id);let refreshed=0;
  const refresh=async(eligible:()=>boolean)=>{assert.equal(eligible(),true);refreshed++;};
  await f.observer.atIdle?.(refresh);assert.equal(refreshed,0,'Startup silence is not observed idle');
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
  await f.observer.atIdle?.(refresh);assert.equal(refreshed,0);
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed'}}});
  await f.observer.atIdle?.(refresh);await f.observer.atIdle?.(refresh);
  assert.equal(refreshed,1,'The first verified idle checkpoint must refresh exactly once');
  const after=f.store.intake(f.intake.id);assert.deepEqual(after.messages,before.messages);assert.equal(f.store.list().length,0);
 }finally{f.close();}
});

for(const boundary of ['new-input','new-turn','interrupted','closed','retiring'])test(`queued Codex guidance refresh respects ${boundary}`,async()=>{
 const f=fixture({submit:async()=>{},error:()=>{}});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed'}}});
  let refreshed=false;const pending=f.observer.atIdle(async()=>{refreshed=true;});
  if(boundary==='new-input')f.observer.accept(f.event('Latest human steering.'));
  if(boundary==='new-turn')f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'new'}}});
  if(boundary==='interrupted'){
   f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'new'}}});
   f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'new',status:'interrupted'}}});
  }
  if(boundary==='closed')f.observer.close();
  if(boundary==='retiring'){const current=f.store.intake(f.intake.id);f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,retiring:true}}});}
  await pending;assert.equal(refreshed,false);
 }finally{f.close();}
});

test('handover recovers logged native human input beyond the durable cursor without replaying factory input',()=>{
 const f=fixture();try{
  const first=f.event('Original human request.');f.observer.accept(first);
  const current=f.store.intake(f.intake.id),owner=current.native!.owner!.token;
  f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,retiring:true},
   codexJournal:{intake:current.id,session:f.session,owner}}});
  const directory=join(f.root,'native',current.id);mkdirSync(directory,{recursive:true});
  const late=f.event('Latest steering after callback interruption.','late','late-native-client');
  writeFileSync(join(directory,'codex-events.jsonl'),[first,f.event('Machine instruction.','machine','factory-input'),late].map(value=>JSON.stringify(value)).join('\n')+'\n');
  writeFileSync(join(directory,'factory-inputs.jsonl'),JSON.stringify({session:f.session,clientId:'factory-input'})+'\n');
  syncCodexInput(f.store,f.root,current.id,owner);
  const after=f.store.intake(current.id);
  assert.deepEqual(after.messages.map(message=>message.content),['Original human request.','Latest steering after callback interruption.']);
  assert.equal(after.native!.input!.human,true);
  appendFileSync(join(directory,'codex-events.jsonl'),JSON.stringify(f.event('Latest steering after callback interruption.','late','late-native-client',f.session,'userMessage','item/completed'))+'\n');
  syncCodexInput(f.store,f.root,current.id,owner);assert.deepEqual(f.store.intake(current.id),after);
  assert.throws(()=>syncCodexInput(f.store,f.root,current.id,'replaced-owner'),/owner/i);
  rmSync(join(directory,'factory-inputs.jsonl'));
  assert.throws(()=>syncCodexInput(f.store,f.root,current.id,owner),/provenance is unavailable/);
  assert.deepEqual(f.store.intake(current.id),after,'Missing machine-input provenance cannot be treated as human authority');
 }finally{f.close();}
});

for(const mode of ['continuation','report'])test(`a native pause at final model admission fences ${mode}`,async()=>{
 const sent:string[]=[],errors:unknown[]=[],f=fixture({submit:async text=>{sent.push(text);},error:error=>{errors.push(error);}});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
  if(mode==='continuation')f.observer.accept(f.event('Implement issues.'));
  const original=f.factory.context;
  f.factory.context=purpose=>{
   if(purpose==='model'){const current=f.store.intake(f.intake.id);f.store.updateIntake(current.id,current.revision,{native:{...current.native!,codexGoalPaused:true}});}
   return original(purpose);
  };
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed'}}});
  assert.equal(await f.observer.report(['Workflow update']),false);assert.deepEqual(sent,[]);assert.deepEqual(errors,[]);
 }finally{f.close();}
});

test('native goal pause fences both continuation and workflow-report inference',async()=>{
 const sent:string[]=[],f=fixture({submit:async text=>{sent.push(text);},error:error=>{throw error;}});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
  f.observer.accept(f.event('Implement the issues.'));
  const current=f.store.intake(f.intake.id);f.store.updateIntake(current.id,current.revision,{native:{...current.native!,codexGoalPaused:true}});
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed'}}});
  assert.equal(await f.observer.report(['Retained workflow update']),false);assert.deepEqual(sent,[]);
 }finally{f.close();}
});

test('native workflow reports wait for an idle Codex turn without creating human authority',async()=>{
 const sent:{text:string;turn?:string;id?:string}[]=[],f=fixture({submit:async(text,turn,id)=>{sent.push({text,turn,id});},error:()=>{}});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
  const messages=['Developer returned a tested change.'];
  assert.equal(await f.observer.report(messages,f.intake.id,'owned-report'),false);
  assert.deepEqual(sent,[]);
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed'}}});
  const before=f.store.intake(f.intake.id);
  assert.equal(await f.observer.report(messages,f.intake.id,'owned-report'),true);
  assert.deepEqual(sent,[{text:JSON.stringify({id:'owned-report',observations:messages}),turn:undefined,id:'owned-report'}]);
  assert.deepEqual(f.store.intake(f.intake.id),before,'Reporting cannot capture a human turn, apply controls or change assignments');
 }finally{f.close();}
});

test('Codex report relay batches observed methods and delegates, retaining unseen changes while stopped',async()=>{
 const {relayCodexReports}=await import('../src/frontend/codex-reports.ts');
 const sent:{text:string;turn?:string}[]=[],f=fixture({submit:async(text,turn)=>{sent.push({text,turn});},error:()=>{}});
 try{
  const seen=new Map<string,string>();
  f.factory.observeDelegation({type:'skill.invoked',id:'skill',timestamp:'2026-11-06T12:00:00Z',data:{name:'code-review',path:'C:/bundle/code-review/SKILL.md'}});
  f.factory.observeDelegation({type:'subagent.started',agentId:'reviewer',data:{agentDisplayName:'Standards reviewer'}});
  const before=f.store.intake(f.intake.id);
  const relay=()=>relayCodexReports(f.store,f.intake.id,seen,messages=>f.observer.report(messages));
  await relay();assert.equal(sent.length,0);assert.equal(seen.size,0,'An unobserved or interrupted turn cannot consume report delivery');
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
  await relay();assert.equal(sent.length,0);assert.equal(seen.size,0);
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed'}}});
  await relay();assert.equal(sent.length,1);assert.match(sent[0]!.text,/code-review/);assert.match(sent[0]!.text,/Standards reviewer/);
  await relay();assert.equal(sent.length,1,'Unchanged observed state cannot cause another inference request');
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'report'}}});
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'report',status:'interrupted'}}});
  f.factory.observeDelegation({type:'subagent.failed',agentId:'reviewer',data:{error:'Required source unavailable'}});
  await relay();assert.equal(sent.length,1);
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'new'}}});
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'new',status:'completed'}}});
  await relay();assert.equal(sent.length,2);assert.equal(sent[1]!.turn,undefined);assert.match(sent[1]!.text,/Required source unavailable/);
  assert.deepEqual(f.store.intake(f.intake.id).messages,before.messages);assert.equal(f.store.list().length,0);
 }finally{f.close();}
});

for(const boundary of ['not-ready','interrupted','failed','new-input','new-turn','retiring','owner-replaced','closed'])
test(`Codex workflow reporting preserves the ${boundary} boundary`,async()=>{
 const sent:string[]=[],f=fixture({ready:boundary!=='not-ready',submit:async text=>{sent.push(text);},error:()=>{}});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',
   status:boundary==='interrupted'||boundary==='failed'?boundary:'completed'}}});
  const report=f.observer.report(['Verification — observed check result.']);
  if(boundary==='new-input')f.observer.accept(f.event('Keep the work paused.','new-input'));
  if(boundary==='new-turn')f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'new'}}});
  if(boundary==='closed')f.observer.close();
  if(boundary==='retiring'||boundary==='owner-replaced'){
   const current=f.store.intake(f.intake.id);f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,
    ...(boundary==='retiring'?{retiring:true}:{token:randomUUID()})}}});
  }
  if(boundary==='owner-replaced')await assert.rejects(report,/ownership/);
  else assert.equal(await report,false);
  assert.deepEqual(sent,[]);
 }finally{f.close();}
});

test('idle workflow reports and missing-answer recovery share one pending native turn start',async()=>{
 for(const pendingHuman of [false,true]){
  const sent:string[]=[],f=fixture({submit:async text=>{sent.push(text);},error:()=>{}});
  try{
   f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
   if(pendingHuman)f.observer.accept(f.event('Explain the work.'));
   f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed'}}});
   const delivered=await f.observer.report(['Quality measurement — result retained.']);
   assert.equal(delivered,!pendingHuman);
   assert.equal(sent.length,1,'Report delivery cannot race recovery into two turn/start calls');
   assert.equal(await f.observer.report(['A newer observed phase.']),false,'Wait for native turn acknowledgment before another submission');
   assert.equal(sent.length,1);
  }finally{f.close();}
 }
});

for(const failure of [new Error('Uncertain context acknowledgment'),new CodexRpcError('turn/start',-32600,'Unqualified native rejection')])
test(`workflow reporting never resends ${failure.message}`,async()=>{
 const sent:string[]=[],f=fixture({submit:async text=>{sent.push(text);throw failure;},error:()=>{}});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed'}}});
  const before=f.store.intake(f.intake.id);
  await assert.rejects(f.observer.report(['Developer — running.']),error=>error===failure);
  assert.equal(await f.observer.report(['Developer — running.']),false);assert.equal(sent.length,1);
  assert.deepEqual(f.store.intake(f.intake.id),before);
 }finally{f.close();}
});

test('routine polling sends no report and starts no inference while Codex is active',async()=>{
 let attempts=0;const f=fixture({submit:async()=>{attempts++;},error:()=>{}});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
  assert.equal(await f.observer.report(['Observed implementation phase.']),false);
  assert.equal(await f.observer.report(['Observed implementation phase.']),false);assert.equal(attempts,0);
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed'}}});
  assert.equal(await f.observer.report(['Observed implementation phase.']),true);assert.equal(attempts,1);
 }finally{f.close();}
});

test('a refused context start retains reports until the next successful native turn',async()=>{
 let attempts=0;
 const f=fixture({submit:async()=>{
  if(++attempts===1)throw new CodexRpcError('turn/start',-32603,'failed to submit turn input: EmptyInput');
 },error:()=>{}});
 try{
  const completed=(id:string)=>{
   f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id}}});
   f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id,status:'completed'}}});
  };
  completed('before-race');
  assert.equal(await f.observer.report(['Retained worker status.']),false);
  assert.equal(await f.observer.report(['Retained worker status.']),false);
  assert.equal(attempts,1);
  completed('after-race');
  assert.equal(await f.observer.report(['Retained worker status.']),true);
  assert.equal(attempts,2);
 }finally{f.close();}
});

for(const version of ['0.166.0','0.171.0'])
test(`the native ${version} context journal reconciles an uncertain report without treating human text as evidence`,async()=>{
 const {relayCodexReports}=await import('../src/frontend/codex-reports.ts');
 const f=fixture(),journal=join(f.root,'rollout.jsonl'),seen=new Map<string,string>();
 const append=(row:unknown)=>appendFileSync(journal,JSON.stringify(row)+'\n');
 let sends=0;
 const relay=()=>relayCodexReports(f.store,f.intake.id,seen,async()=>{sends++;throw Error('Lost report response');});
 try{
  append({type:'session_meta',payload:{id:f.session,cli_version:version}});
  const current=f.store.intake(f.intake.id);
  f.store.updateIntake(current.id,current.revision,{native:{...current.native!,codexSession:{id:f.session,path:journal}}});
  f.factory.observeDelegation({type:'subagent.started',agentId:'reviewer',data:{agentDisplayName:'Verifier'}});
  await assert.rejects(relay(),/Lost report response/);
  const held=f.store.intake(f.intake.id).native!.codexReports!.pending!;
  const text=codexReportText(held.id,held.messages),wrapped=`<external_factory_workflow_report>${text}</external_factory_workflow_report>`;
  const message={type:'message',role:'user',content:[{type:'input_text',text:wrapped}]};
  append({type:'response_item',payload:message,metadata:{client_authored:true}});
  await relay();
  assert.equal(sends,1);
  assert.equal(f.store.intake(f.intake.id).native!.codexReports!.pending!.id,held.id);
  if(version==='0.166.0')append({type:'response_item',payload:{...message,internal_chat_message_metadata_passthrough:{
    content_item_kinds:['additional_content.factory_workflow_report'],content_item_metadata:[{provenance:{type:'harness',hook:false}}],
  }}});
  else append({type:'response_item',payload:{type:'function_call_output',name:'factory_workflow_report',namespace:'agent',output:text},
    metadata:{client_authored:false,additional_context_tool_output:true}});
  await relay();
  assert.equal(sends,1);
  const native=f.store.intake(f.intake.id).native!;
  assert.equal(native.codexReports!.lastAccepted,held.id);
  assert.equal(native.codexReports!.pending,undefined);
  assert.equal(native.input,undefined);
 }finally{f.close();}
});

test('an old-goal report cannot enter a new goal in the same native conversation',async()=>{
 const sent:string[]=[],f=fixture({submit:async text=>{sent.push(text);},error:()=>{}});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
  f.observer.accept(f.event('/new goal Assess the export contract.','new-goal'));
  const report=f.observer.report(['Previous goal — implementation running.']);
  const result=await f.factory.tools.find(tool=>tool.name==='factory-new_goal')!.handler({});
  assert.equal(result.resultType,'success',result.textResultForLlm);
  assert.notEqual(f.factory.context().intake.id,f.intake.id);
  assert.equal(await report,false);assert.deepEqual(sent,[]);
 }finally{f.close();}
});

test('retirement replay follows the original controller journal through a same-session new goal',async()=>{
 const f=fixture();try{
  const original=f.store.intake(f.intake.id),owner=original.native!.owner!.token;
  f.store.updateIntake(original.id,original.revision,{native:{...original.native!,codexJournal:{intake:original.id,session:f.session,owner}}});
  const request=f.event('/new goal Assess the export contract.','new-goal');f.observer.accept(request);
  const result=await f.factory.tools.find(tool=>tool.name==='factory-new_goal')!.handler({});assert.equal(result.resultType,'success');
  const next=f.factory.context().intake;assert.notEqual(next.id,original.id);
  f.store.updateIntake(next.id,next.revision,{native:{...next.native!,owner:{...next.native!.owner!,retiring:true}}});
  const directory=join(f.root,'native',original.id);mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'factory-inputs.jsonl'),'');
  writeFileSync(join(directory,'codex-events.jsonl'),[request,f.event('Retain this later human correction.','late-new-goal')].map(value=>JSON.stringify(value)).join('\n')+'\n');
  syncCodexInput(f.store,f.root,next.id,owner);
  assert.equal(f.store.intake(next.id).native!.input!.prompt,'Retain this later human correction.');
 }finally{f.close();}
});

for(const resumed of [false,true])test(`retirement replay excludes older completed inputs with ${resumed?'a resumed controller base cursor':'the retained journal prefix'}`,()=>{
 const f=fixture();try{
  const first=f.event('First human input.','first'),second=f.event('Second human input.','second');
  f.observer.accept(first);f.observer.accept(second);
  const current=f.store.intake(f.intake.id),owner=current.native!.owner!.token;
  f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,retiring:true},
   codexJournal:{intake:current.id,session:f.session,owner,...(resumed?{baseCursor:current.native!.journalCursor}:{})}}});
  const directory=join(f.root,'native',current.id);mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'factory-inputs.jsonl'),'');
  const late=f.event('Latest human input.','latest');
  const events=resumed?[late]:[first,second,f.event('First human input.','first','tui-input',f.session,'userMessage','item/completed'),late];
  writeFileSync(join(directory,'codex-events.jsonl'),events.map(value=>JSON.stringify(value)).join('\n')+'\n');
  syncCodexInput(f.store,f.root,current.id,owner);
  assert.deepEqual(f.store.intake(current.id).messages.map(message=>message.content),['First human input.','Second human input.','Latest human input.']);
 }finally{f.close();}
});

test('actual root TUI input is captured once across native item start and completion',()=>{
 const f=fixture();try{
  f.observer.accept(f.event('Discuss the export behavior.'));const captured=f.store.intake(f.intake.id);
  assert.equal(captured.native!.input!.prompt,'Discuss the export behavior.');assert.equal(captured.native!.input!.recorded,true);
  assert.deepEqual(captured.messages.map(message=>message.content),['Discuss the export behavior.']);
  f.observer.accept(f.event('Discuss the export behavior.','item','tui-input',f.session,'userMessage','item/completed'));
  assert.deepEqual(f.store.intake(f.intake.id),captured);assert.equal(f.store.list().length,0);
  codexInputObserver(f.factory,f.session,new Set()).accept(f.event('Discuss the export behavior.'));
  assert.deepEqual(f.store.intake(f.intake.id),captured,'Reopening the observer retains the durable latest-event cursor');
 }finally{f.close();}
});

test('child, factory-owned, unattributed and assistant-shaped input cannot create human authority',()=>{
 const f=fixture();try{
  const before=f.store.intake(f.intake.id);
  for(const event of [f.event('cancel','a','factory-input'),f.event('cancel','b',null),
   f.event('cancel','c','child-input','child'),f.event('cancel','d','tui-input',f.session,'agentMessage')])f.observer.accept(event);
  assert.deepEqual(f.store.intake(f.intake.id),before);
 }finally{f.close();}
});

test('genuine human input can equal bootstrap text or internal continuation prose',()=>{
 const f=fixture();try{
  for(const [index,text] of [nativeBootstrap,nativeStopContinuation].entries()){
   f.observer.accept(f.event(text,'human-'+index,'tui-'+index));
   const current=f.store.intake(f.intake.id);assert.equal(current.native!.input!.kind,'message');
   assert.equal(current.native!.input!.prompt,text);assert.equal(current.native!.input!.completed,false);
  }
  const before=f.store.intake(f.intake.id);
  f.factory.capture({sessionId:f.session,cwd:f.store.project('p').repo,prompt:nativeBootstrap});
  assert.deepEqual(f.store.intake(f.intake.id),before,'A later machine bootstrap cannot replace captured literal human continuation prose');
 }finally{f.close();}
});

test('a replacement owner fences native event capture',()=>{
 const f=fixture();try{
  const current=f.store.intake(f.intake.id);
  f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,token:randomUUID()}}});
  const before=f.store.intake(f.intake.id);
  assert.throws(()=>f.observer.accept(f.event('Implement the export.')),/ownership/);
  assert.deepEqual(f.store.intake(f.intake.id),before);
 }finally{f.close();}
});

test('a repeated human sentence remains a distinct turn when native item identity changes',()=>{
 const f=fixture();try{
  f.observer.accept(f.event('Explain the status.','one','tui-one'));const first=f.store.intake(f.intake.id).native!.input!.id;
  f.observer.accept(f.event('Explain the status.','two','tui-two'));
  assert.notEqual(f.store.intake(f.intake.id).native!.input!.id,first);assert.equal(f.store.intake(f.intake.id).messages.length,2);
 }finally{f.close();}
});

test('a Codex new goal retains its backend and accepts later context and human input',async()=>{
 const f=fixture();try{
  f.observer.accept(f.event('new goal: discuss exports','new-goal','tui-new'));
  const tool=f.factory.tools.find(item=>item.name==='factory-new_goal')!;
  const result=await tool.handler({});assert.equal(result.resultType,'success',result.textResultForLlm);
  const current=f.factory.context().intake;assert.equal(current.native!.backend!.cli,'codex');
  f.observer.accept(f.event('Keep it discussion-only.','after-new','tui-after'));
  assert.equal(f.factory.context().intake.native!.input!.prompt,'Keep it discussion-only.');
 }finally{f.close();}
});


test('a completed native Codex turn corrects missing structured answers within the retained human request',async()=>{
 const sent:string[]=[],errors:unknown[]=[],f=fixture({submit:async text=>{sent.push(text);},error:error=>errors.push(error)});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});
  f.observer.accept(f.event('Explain the current status.'));
  const before=f.store.intake(f.intake.id),completion={method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed',items:[]}}};
  f.observer.accept(completion);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent.length,1);
  assert.match(sent[0]!,/Correct the same planning turn[\s\S]*Role produced no structured result[\s\S]*"brief":/);
  const after=f.store.intake(f.intake.id);assert.deepEqual(after.messages,before.messages);
  assert.equal(after.native!.input!.id,before.native!.input!.id,'Continuation cannot become a new human request');
  f.observer.accept(completion);await new Promise(resolve=>setImmediate(resolve));assert.equal(sent.length,1,'Repeated completion cannot duplicate a model request');
  for(const id of ['correction-1','correction-2']){
   f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id}}});
   f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id,status:'completed'}}});
   await new Promise(resolve=>setImmediate(resolve));
  }
  assert.match(sent[1]!,/2\. Role produced no structured result/);
  assert.match(sent[2]!,/Planning failed after 3 refusals[\s\S]*3\. Role produced no structured result/);
  assert.equal(f.store.intake(f.intake.id).native!.input!.completed,true);
  assert.deepEqual(f.store.intake(f.intake.id).messages,before.messages);
  assert.deepEqual(errors,[]);
 }finally{f.close();}
});


for(const boundary of ['saved','completed','retiring','new-turn','new-input','interrupted','failed','foreign','old-turn','owner-replaced'])test(`Codex continuation preserves the ${boundary} boundary`,async()=>{
 const sent:string[]=[],errors:unknown[]=[],f=fixture({submit:async text=>{sent.push(text);},error:error=>errors.push(error)});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});f.observer.accept(f.event('Discuss this goal.'));
  if(boundary==='saved'){
   const current=f.store.intake(f.intake.id);
   const result=await f.factory.tools.find(tool=>tool.name==='factory-answer')!.handler({turn:current.native!.input!.id,revision:current.revision,
    result:{message:'What outcome do you want?',notes:'Discussing the goal.',ready:false}});
   assert.equal(result.resultType,'success',result.textResultForLlm);
  }
  if(boundary==='completed'){
   const current=f.store.intake(f.intake.id);f.store.updateIntake(current.id,current.revision,{native:{...current.native!,input:{...current.native!.input!,completed:true}}});
  }
  f.observer.accept({method:'turn/completed',params:{threadId:boundary==='foreign'?'foreign':f.session,
   turn:{id:boundary==='old-turn'?'old':'turn',status:['interrupted','failed'].includes(boundary)?boundary:'completed',items:[]}}});
  if(boundary==='new-turn'){
   f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'newer'}}});f.observer.accept({...f.event('A newer human request.','newer'),params:{...f.event('A newer human request.','newer').params,turnId:'newer'}});
  }
  if(boundary==='new-input')f.observer.accept(f.event('A newer captured input.','new-input'));
  if(boundary==='retiring'||boundary==='owner-replaced'){
   const current=f.store.intake(f.intake.id);f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,
    ...(boundary==='retiring'?{retiring:true}:{token:randomUUID()})}}});
  }
  const retained=f.store.intake(f.intake.id);await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sent,[]);assert.deepEqual(f.store.intake(f.intake.id),retained,'A queued continuation cannot mutate changed authority or current input');
  assert.equal(errors.length,boundary==='owner-replaced'?1:0);
 }finally{f.close();}
});

test('an uncertain Codex continuation acknowledgment retains the human request without replaying the write',async()=>{
 const sent:string[]=[],errors:unknown[]=[],f=fixture({submit:async text=>{sent.push(text);throw Error('RPC acknowledgment timed out');},error:error=>errors.push(error)});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});f.observer.accept(f.event('Retain this request.'));
  const completion={method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed',items:[]}}};
  f.observer.accept(completion);await new Promise(resolve=>setImmediate(resolve));f.observer.accept(completion);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent.length,1);assert.match(String(errors[0]),/acknowledgment timed out/);
  assert.equal(f.store.intake(f.intake.id).native!.input!.prompt,'Retain this request.');assert.equal(f.store.intake(f.intake.id).native!.input!.completed,false);
 }finally{f.close();}
});


test('Codex startup recovery submits retained input once and shutdown fences queued continuation',async()=>{
 for(const closing of [false,true]){
  const sent:string[]=[],errors:unknown[]=[],f=fixture({submit:async text=>{sent.push(text);},error:error=>errors.push(error)});
  try{
   f.observer.accept(f.event('Continue this retained discussion.'));
   const retained=f.store.intake(f.intake.id);
   f.observer.resumePending();f.observer.resumePending();
   if(closing)f.observer.close();
   await new Promise(resolve=>setImmediate(resolve));
   assert.deepEqual(sent,closing?[]:[nativeBootstrap]);assert.deepEqual(errors,[]);
   assert.deepEqual(f.store.intake(f.intake.id),retained);
  }finally{f.close();}
 }
});


for(const stage of ['started','completed','queued'])test(`old-session Codex ${stage} events cannot affect a replacement conversation`,async()=>{
 const sent:string[]=[],errors:unknown[]=[],f=fixture({submit:async text=>{sent.push(text);},error:error=>errors.push(error)});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});f.observer.accept(f.event('Retain the original discussion.'));
  const completion={method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed',items:[]}}};
  if(stage==='queued')f.observer.accept(completion);
  const replacement=randomUUID(),current=f.store.intake(f.intake.id),binding=f.factory.binding();
  f.store.updateIntake(current.id,current.revision,{native:{...current.native!,session:replacement,active:true}});
  writeFileSync(join(f.root,'binding.json'),JSON.stringify({...binding,session:replacement}));
  const retained=f.store.intake(f.intake.id);
  if(stage!=='queued')assert.throws(()=>f.observer.accept(stage==='started'
   ?{method:'turn/started',params:{threadId:f.session,turn:{id:'stale'}}}:completion),/session|conversation/);
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(sent,[]);assert.deepEqual(f.store.intake(f.intake.id),retained);
  assert.equal(errors.length,stage==='queued'?1:0);
 }finally{f.close();}
});


for(const status of ['interrupted','failed','completed','running'])test(`startup readiness preserves a native ${status} turn observed during initialization`,async()=>{
 const sent:string[]=[],errors:unknown[]=[],f=fixture({ready:false,submit:async text=>{sent.push(text);},error:error=>errors.push(error)});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'early'}}});f.observer.accept(f.event('Early real human request.'));
  if(status!=='running')f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'early',status,items:[]}}});
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(sent,[],'No continuation may race provider readiness');
  f.observer.resumePending();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent.length,status==='completed'?1:0);
  if(status==='completed')assert.match(sent[0]!,/Role produced no structured result/);
  assert.deepEqual(errors,[]);
 }finally{f.close();}
});

test('startup recovery does not repeat a continuation already attempted by a ready controller',async()=>{
 const sent:string[]=[],errors:unknown[]=[],f=fixture({submit:async text=>{sent.push(text);throw Error('Uncertain RPC acknowledgment');},error:error=>errors.push(error)});
 try{
  f.observer.accept({method:'turn/started',params:{threadId:f.session,turn:{id:'turn'}}});f.observer.accept(f.event('Real human request.'));
  f.observer.accept({method:'turn/completed',params:{threadId:f.session,turn:{id:'turn',status:'completed',items:[]}}});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(sent.length,1);
  f.observer.resumePending();await new Promise(resolve=>setImmediate(resolve));assert.equal(sent.length,1);assert.equal(errors.length,1);
 }finally{f.close();}
});
