import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FactoryStore} from '../src/store.ts';
import {captureNativeInput,syncNativeInput,nativeUserEvents,pendingNativeQuestion} from '../src/agents/native-journal.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {processIdentity} from '../src/platform/process-identity.ts';

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-human-response-')),session=crypto.randomUUID(),home=join(root,'home'),directory=join(home,'session-state',session);mkdirSync(directory,{recursive:true});
 const previous=process.env.COPILOT_HOME;process.env.COPILOT_HOME=home;
 const store=new FactoryStore(join(root,'factory.sqlite'));store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const intake=store.createNativeIntake('p',{session});captureNativeInput(store,intake.id,'Resolve the branch conflicts','human-request');
 const events:any[]=[{id:'human-request',type:'user.message',data:{source:'user',content:'Resolve the branch conflicts'}},
  {id:'ask',type:'tool.execution_start',data:{toolName:'ask_user',toolCallId:'ask-goal',arguments:{message:'Confirm the repair goal',requestedSchema:{properties:{newGoal:{type:'string',default:'Do not use this default'}}}}}}];
 const response={id:'human-answer',type:'human_response.recorded',data:{requestId:'request-id',toolCallId:'ask-goal',actor:'human_response',
  response:{responseKind:'ask_user',content:{newGoal:'Resolve conflicts and recreate the PR'},message:'Confirm the repair goal'}}};
 const write=()=>writeFileSync(join(directory,'events.jsonl'),events.map(event=>JSON.stringify(event)).join('\n')+'\n');
 return {root,store,intake,events,response,session,write,close(){store.close();if(previous===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=previous;}};
}

test('actual native ask_user response becomes retained human input once',()=>{
 const f=fixture();
 try{
  f.write();assert.equal(pendingNativeQuestion(f.session),'Confirm the repair goal');
  f.events.push(f.response);f.write();syncNativeInput(f.store,f.intake.id);
  assert.equal(pendingNativeQuestion(f.session),undefined);
  const input=f.store.intake(f.intake.id).native!.input!;
  assert.equal(input.event,'human-answer');assert.deepEqual(JSON.parse(input.prompt),{newGoal:'Resolve conflicts and recreate the PR'});
  assert.equal(input.human,true);assert.equal(input.completed,false);
  assert.equal(input.prompt.includes('Do not use this default'),false);
  f.events.push({...f.response,id:'duplicate-answer'});f.write();
  const before=f.store.intake(f.intake.id);syncNativeInput(f.store,f.intake.id);assert.deepEqual(f.store.intake(f.intake.id),before);
 }finally{f.close();}
});

test('a submitted form can start the authorized replacement intake without repeating the answer',async()=>{
 const f=fixture();let factory:ReturnType<typeof openNativeFactory>|undefined;
 try{
  const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:crypto.randomUUID()};
  let current=f.store.intake(f.intake.id);current=f.store.updateIntake(current.id,current.revision,{ready:true,pending:false,
   brief:{outcome:'Earlier goal',acceptance:['Earlier acceptance'],dependencies:[]},native:{...current.native!,owner}});
  const job=f.store.delegateIntake(current.id,current.revision);f.store.update(job.id,job.revision,'cancelled',{phase:'Cancelled'});
  f.events.push(f.response);f.write();
  const binding=join(f.root,'binding.json');writeFileSync(binding,JSON.stringify({state:f.root,project:'p',intake:current.id,session:f.session,...owner,bootstrap:'Bootstrap'}));
  factory=openNativeFactory(binding);
  const result=await factory.tools.find(tool=>tool.name==='factory-new_goal')!.handler({});
  assert.equal(result.resultType,'success',result.textResultForLlm);
  assert.equal(f.store.intakes().length,2);assert.equal(f.store.get(job.id).phase,'Cancelled');
 }finally{factory?.close();f.close();}
});

test('sequential clarifications retain the same originating request',()=>{
 const f=fixture();
 try{
  f.events.push(f.response);f.write();syncNativeInput(f.store,f.intake.id);
  f.events.push({id:'second-ask',type:'tool.execution_start',data:{toolName:'ask_user',toolCallId:'second-question',arguments:{message:'Which branch?'}}},
   {id:'second-answer',type:'human_response.recorded',data:{actor:'human_response',requestId:'second-request',toolCallId:'second-question',response:{responseKind:'ask_user',content:'feature-branch',message:'Which branch?'}}});
  f.write();syncNativeInput(f.store,f.intake.id);
  assert.equal(f.store.intake(f.intake.id).native!.input!.event,'second-answer');
  assert.equal(f.store.intake(f.intake.id).native!.input!.prompt,'feature-branch');
 }finally{f.close();}
});

test('an older form reply is retained without replacing a newer human request',()=>{
 const f=fixture();
 try{
  f.events.push({id:'newer-human',type:'user.message',data:{source:'user',content:'Keep all work paused instead.'}},f.response);f.write();
  syncNativeInput(f.store,f.intake.id);
  const current=f.store.intake(f.intake.id);
  assert.equal(current.native!.input!.event,'newer-human');
  assert.ok(current.messages.some(message=>message.content.includes('Earlier clarification response')&&message.content.includes('recreate the PR')));
 }finally{f.close();}
});

test('an answer to an older question cannot override a newer pause control',()=>{
 const f=fixture();
 try{
  let current=f.store.intake(f.intake.id);current=f.store.updateIntake(current.id,current.revision,{ready:true,pending:false,brief:{outcome:'Repair',acceptance:['Preserve work'],dependencies:[]}});
  const job=f.store.delegateIntake(current.id,current.revision);f.store.requestConversationControl(current.id,{kind:'pause'});
  f.response.data.response.content='resume' as any;f.events.push(f.response);f.write();syncNativeInput(f.store,f.intake.id);
  assert.equal(f.store.get(job.id).control?.kind,'pause');
  assert.equal(f.store.intake(current.id).native!.input!.event,'human-request');
 }finally{f.close();}
});

for(const kind of ['child','forged','permission','missing-request'] as const)test(`nonmatching native answer cannot create authority: ${kind}`,()=>{
 const f=fixture();
 try{
  if(kind==='child')f.events[1].agentId='child';
  if(kind==='forged')f.response.type='tool.execution_complete';
  if(kind==='permission')f.response.data.response.responseKind='permission';
  if(kind==='missing-request')f.response.data.requestId='';
  f.events.push(f.response);f.write();assert.equal(nativeUserEvents(f.session).length,1);
 }finally{f.close();}
});
