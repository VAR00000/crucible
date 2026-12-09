import './require-harness.ts';
import {testModel} from '../src/test-model.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {openNativeFactory} from '../src/native-tools.ts';
import {processIdentity} from '../src/process-identity.ts';
import {openCodexModelConnection} from '../src/codex-model-connection.ts';
import type {CodexConnection} from '../src/codex-connection.ts';
import {HerdrAdapter} from '../src/herdr.ts';
import {GitDelivery} from '../src/git.ts';

for(const stage of ['connect','read'])test(`retirement during native model ${stage} prevents a setter RPC`,async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-retired-model-')),store=new FactoryStore(join(root,'factory.sqlite'));
 const project={id:'p',repo:root,target:'main',checks:[]};store.registerProject(project);
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
 const backend={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
 const intake=store.createNativeIntake(project.id,{session,owner,backend}),file=join(root,'binding.json');
 writeFileSync(file,JSON.stringify({state:root,project:project.id,intake:intake.id,session,...owner,backend,
  codexServer:{pid:process.pid,identity:owner.identity,endpoint:'ws://127.0.0.1:1',token:'owned'},bootstrap:'Load context.'}));
 const factory=openNativeFactory(file),calls:string[]=[];
 const retire=()=>store.requestSelection(project,{configuration:{version:1,roles:{orchestrator:backend,developer:backend,verifier:backend}},
  commands:{codex:{executable:process.execPath,args:[]}}},true);
 const connection:CodexConnection={userAgent:'native-model-double',ended:new Promise(()=>{}),close(){},notify(){},async request<T>(method:string){
  calls.push(method);if(stage==='read'&&method==='thread/read')retire();
  return {thread:{id:session,model:backend.model,reasoningEffort:backend.reasoning}} as T;
 }};
 const api=openCodexModelConnection(()=>factory.context('model').binding,async()=>{if(stage==='connect')retire();return connection;});
 try{
  await assert.rejects(async()=>{
   const models=api.models;
   if(stage==='read')await models.getCurrent(); // factory-model inspects the current setting before changing it.
   await models.switchTo({modelId:backend.model,reasoningEffort:'medium'});
  },/retir|handover/);
  assert.ok(!calls.includes('thread/settings/update'));
 }finally{api.close();factory.close();store.close();}
});

test('startup retires old factory actions atomically while genuine late human input remains capturable',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-native-retirement-'));
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 const store=new FactoryStore(join(root,'factory.sqlite')),project={id:'p',repo:root,target:'main',checks:[]};store.registerProject(project);
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
 const intake=store.createNativeIntake(project.id,{session,owner}),file=join(root,'binding.json');
 writeFileSync(file,JSON.stringify({state:root,project:project.id,intake:intake.id,session,...owner,bootstrap:'Load context.'}));
 const factory=openNativeFactory(file);
 try{
  factory.capture({sessionId:session,cwd:root,prompt:'Discuss the original request.'});
  const pending=store.intake(intake.id);
  store.updateIntake(pending.id,pending.revision,{native:{...pending.native!,response:{input:pending.native!.input!.id,
   result:{message:'Old queued reply',notes:'Old reply',ready:false}}}});
  const binding={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
  const requested=store.requestSelection(project,{configuration:{version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}},
   commands:{codex:{executable:process.execPath,args:[]}}},true);
  const retired=store.intake(intake.id);
  assert.equal(retired.native!.owner!.retiring,true);assert.equal(retired.native!.response,undefined);
  assert.deepEqual(store.selection(),requested);assert.equal(retired.native!.input!.prompt,'Discuss the original request.');
  const result=await factory.tools.find(tool=>tool.name==='factory-answer')!.handler({turn:retired.native!.input!.id,revision:retired.revision,
   result:{message:'Stale reply',notes:'Stale reply',ready:false}});
  assert.equal(result.resultType,'failure');assert.match(result.textResultForLlm,/retir|handover/i);
  assert.deepEqual(store.intake(intake.id),retired,'The old reply cannot re-enter the Runner queue');
  assert.equal(factory.hooks.onPreToolUse({toolName:'powershell'})?.permissionDecision,'deny','Retiring native tools cannot begin another operation');
  factory.capture({sessionId:session,cwd:root,prompt:'Latest human steering during handover.'});
  assert.equal(store.intake(intake.id).native!.input!.prompt,'Latest human steering during handover.');
  assert.equal(factory.stop('end_turn'),undefined,'Retiring sessions cannot request a new model continuation');
 }finally{factory.close();store.close();}
});

test('invalid native controls fail before saving a reply and leave the human turn available for correction',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-control-contract-')),store=new FactoryStore(join(root,'factory.sqlite'));
 store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
 const intake=store.createNativeIntake('p',{session,owner});
 const settled=store.updateIntake(intake.id,intake.revision,{pending:false,ready:true,
  brief:{outcome:'Retain work',acceptance:['Keep source'],dependencies:[]}});
 store.delegateIntake(settled.id,settled.revision);
 const binding=join(root,'binding.json');writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Load context.'}));
 const factory=openNativeFactory(binding);
 try{
  factory.capture({sessionId:session,cwd:root,prompt:'Correct the current assignment.'});
  const before=store.intake(intake.id),tool=factory.tools.find(t=>t.name==='factory-answer')!;
  for(const action of [false,0,'',[],{type:'amend',outcome:'Updated',acceptance:['Keep source']}]){
  const response=await tool.handler({turn:before.native!.input!.id,revision:before.revision,
   result:{message:'Correcting scope',notes:'Retain source',ready:false,action}});
  assert.equal(response.resultType,'failure');assert.match(response.textResultForLlm,/kind.*pause.*resume.*cancel.*amend/i);
  assert.deepEqual(store.intake(intake.id),before,'Invalid controls must not enqueue a doomed reply or consume the human turn');
  }
  for(const result of [
   {message:'Ready again',notes:'Retain source',ready:true},
   {message:42,notes:'Retain source',ready:false},
   {message:'Status',notes:42,ready:false},
   {message:'Status',notes:'Retain source',ready:'false'},
  ]){
   const response=await tool.handler({turn:before.native!.input!.id,revision:before.revision,result});
   assert.equal(response.resultType,'failure','Malformed replies must fail before enqueue');
   assert.deepEqual(store.intake(intake.id),before,'The human turn must remain available for a corrected reply');
  }
 }finally{factory.close();store.close();}
});

test('the native Orchestrator can correct a plan twice and the third refusal ends the captured turn',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-native-brief-')),repo=join(root,'repo');mkdirSync(repo);
 execFileSync('git',['init','-b','main'],{cwd:repo,windowsHide:true,stdio:'ignore'});
 const store=new FactoryStore(join(root,'factory.sqlite'));store.registerProject({id:'p',repo,target:'main',checks:[]});
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
 const intake=store.createNativeIntake('p',{session,owner}),binding=join(root,'binding.json');
 writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Load context.'}));
 const factory=openNativeFactory(binding);
 try{
  const tool=factory.tools.find(t=>t.name==='factory-answer')!;
  const valid={message:'Settled',notes:'Retain scope',ready:true,brief:{outcome:caseOutcome('Export','The CSV contains an invoice row.'),acceptance:['The CSV contains an invoice row.'],dependencies:[]}};
  const invalid=[
   {...valid,brief:{...valid.brief,acceptance:[]}},
   {...valid,brief:{...valid.brief,inputs:[{input:'Upload'}]}},
   {...valid,brief:{...valid.brief,acceptance:['Deliver to main before starting another ticket.']}},
  ];
  for(const shouldSettle of [false,true]){
   factory.capture({sessionId:session,cwd:repo,prompt:shouldSettle?'Add CSV export.':'Add invoice export.'});
   const before=store.intake(intake.id),turn=before.native!.input!.id;
   let response;
   for(const result of [...invalid.slice(0,2),shouldSettle?valid:invalid[2]]){
    const current=store.intake(intake.id);
    response=await tool.handler({turn,revision:current.revision,result});
    const after=store.intake(intake.id);
    assert.equal(after.native!.input!.id,turn);
    if(result!==valid&&result!==invalid[2]){
     assert.equal(response.resultType,'failure');
     assert.match(response.textResultForLlm,/Correct[\s\S]*"on":"images"[\s\S]*"slice":/);
     assert.equal(after.native!.input!.completed,false);
     assert.equal(after.lastError,undefined);
    }
   }
   const after=store.intake(intake.id);
   if(shouldSettle){
    assert.equal(response?.resultType,'success');
    assert.equal(after.native!.response?.input,turn);
   }else{
    assert.equal(response?.resultType,'failure');
    assert.match(response!.textResultForLlm,/Settled intake needs[\s\S]*inputs needs[\s\S]*only the factory does/);
    assert.equal(after.pending,false);
    assert.equal(after.native!.input!.completed,true);
   }
  }
  assert.equal(store.list().length,0);assert.equal(execFileSync('git',['status','--porcelain'],{cwd:repo,windowsHide:true,encoding:'utf8'}),'');
 }finally{factory.close();store.close();}
});

test('shared resume selects paused outcomes and malformed controls cannot disappear behind an empty target list',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-shared-controls-')),store=new FactoryStore(join(root,'factory.sqlite'));
 try{
  store.registerProject({id:'p',repo:root,target:'main',checks:[]});
  const draft=store.createIntake('p','Two independent outcomes');
  const settled=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,
   brief:{outcome:'Both outcomes',acceptance:['First','Second'],dependencies:[]},
   plan:[0,1].map(index=>({key:String(index),outcome:'Outcome '+index,acceptance:['Done'],covers:[index],dependencies:[]}))});
  store.delegateIntake(settled.id,settled.revision);
  const intake=store.intake(draft.id),[first,second]=store.conversationJobs(intake);
  store.update(first!.id,first!.revision,'fixture-finished',{phase:'Delivered'});
  const paused=store.update(second!.id,second!.revision,'fixture-paused',{phase:'Paused'});
  assert.deepEqual(store.jobConversationActions(intake,{message:'Resume',notes:'Retain delivered outcome',action:{kind:'resume'}}),
   [{job:paused.id,control:{kind:'resume'}}]);
  store.update(paused.id,paused.revision,'fixture-finished',{phase:'Delivered'});
  assert.throws(()=>store.jobConversationActions(intake,{message:'Invalid',notes:'No controls',action:{type:'amend'} as any}),/kind/);
 }finally{store.close();}
});
