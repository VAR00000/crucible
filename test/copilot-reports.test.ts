import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FactoryStore} from '../src/store.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import type {NativeDelegationEvent} from '../src/agents/native-helpers.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {wakeCopilotReports,observeCopilotReport,reconcileCopilotReports,copilotWorkflowReportInput} from '../src/agents/copilot-reports.ts';

function fixture(ownerIdentity?:string,plan?:import('../src/store.ts').Intake['plan']){
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-report-')),db=join(root,'factory.sqlite'),store=new FactoryStore(db);
 execFileSync('git',['init','-q'],{cwd:root});
 store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const owner={pid:process.pid,identity:ownerIdentity??processIdentity(process.pid)!,token:crypto.randomUUID()},session=crypto.randomUUID();
 const intake=store.createNativeIntake('p',{session,owner,input:{id:'human',prompt:'Deliver the guide',kind:'message',completed:true,intentRevisions:{}}});
 const ready=store.updateIntake(intake.id,intake.revision,{ready:true,brief:{outcome:'Deliver the guide',acceptance:['Guide correct'],dependencies:[]},plan});
 const job=store.delegateIntake(ready.id,ready.revision);
 store.update(job.id,job.revision,'external-waiting',{phase:'Waiting',waitingFor:'external',feedback:['Unavailable edit tool']});
 const binding=join(root,'binding.json');writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Bootstrap'}));
 return {root,db,store,owner,session,intake,job,binding};
}

test('accepted workflow reports survive reconnect and cannot become captured human input',async()=>{
 const f=fixture();let store=f.store;const sent:any[]=[];const factory=openNativeFactory(f.binding);
 const transport={sessionId:f.session,log:async()=>{},send:async(options:any)=>{
  sent.push(options);factory.capture({sessionId:f.session,cwd:f.root,prompt:options.prompt});return 'native-report';
 }};
 try{
  const human=store.intake(f.intake.id).native!.input;
  await wakeCopilotReports(store,f.intake.id,transport,()=>true);
  assert.deepEqual(store.intake(f.intake.id).native!.input,human);
  assert.equal(store.intake(f.intake.id).native!.workflowReports!.pending!.status,'accepted');
  observeCopilotReport(store,f.intake.id,{type:'assistant.message',agentId:'child',data:{originatingMessageId:'native-report',content:'Child is not root'}});
  observeCopilotReport(store,f.intake.id,{type:'session.idle'});
  assert.equal(store.intake(f.intake.id).native!.workflowReports!.pending!.status,'accepted');
  observeCopilotReport(store,f.intake.id,{type:'assistant.message',data:{originatingMessageId:'native-report',content:'The edit tool is blocked.',turnId:'report-turn'}});
  observeCopilotReport(store,f.intake.id,{type:'session.idle',data:{aborted:false}});
  assert.equal(store.intake(f.intake.id).native!.workflowReports!.pending!.status,'accepted','Idle alone cannot prove this report finished');
  observeCopilotReport(store,f.intake.id,{type:'assistant.turn_end',data:{turnId:'report-turn'}});
  assert.equal(store.intake(f.intake.id).native!.workflowReports!.pending!.status,'processed');
  store.close();store=new FactoryStore(f.db);
  await wakeCopilotReports(store,f.intake.id,transport,()=>true);
  assert.equal(sent.length,1,'reconnect cannot resubmit the same return');
 }finally{factory.close();store.close();}
});

test('uncertain report admission is retained without duplicate inference after restart',async()=>{
 const f=fixture();let calls=0,store=f.store;
 const transport={sessionId:f.session,log:async()=>{},send:async()=>{calls++;throw Error('Disconnected after write');}};
 try{
  await wakeCopilotReports(store,f.intake.id,transport,()=>true);
  assert.equal(store.intake(f.intake.id).native!.workflowReports!.pending!.status,'uncertain');
  store.close();store=new FactoryStore(f.db);
  await wakeCopilotReports(store,f.intake.id,transport,()=>true);assert.equal(calls,1);
 }finally{store.close();}
});

for(const reconnect of [false,true])test(`a confirmed native abort releases the slot without replaying the same return (${reconnect?'reconnect':'live'})`,async()=>{
 const f=fixture(),sent:string[]=[];
 const transport={sessionId:f.session,log:async()=>{},send:async({prompt}:{prompt:string})=>{
  sent.push(prompt);return 'native-'+sent.length;
 }};
 try{
  await wakeCopilotReports(f.store,f.intake.id,transport,()=>true);
  const intake=f.store.intake(f.intake.id),report=intake.native!.workflowReports!.pending!;
  const events:NativeDelegationEvent[]=[
   {type:'user.message',data:{source:'system',clientTurnId:report.id,content:report.prompt,messageId:'native-1'}},
   {type:'assistant.turn_start',data:{turnId:'report-turn'}},
   {type:'session.idle',data:{aborted:true}}
  ];
  observeCopilotReport(f.store,intake.id,events[2]!);
  assert.notEqual(f.store.intake(intake.id).native!.workflowReports!.pending!.status,'aborted',
   'an unrelated idle signal cannot settle a report with only an RPC receipt');
  if(reconnect){
   const owner={...f.owner,token:crypto.randomUUID()},current=f.store.intake(intake.id);
   f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner}});
   await reconcileCopilotReports(f.store,intake.id,{...transport,getEvents:async()=>[
    {type:'session.start',data:{sessionId:f.session}},...events
   ]},owner.token);
  }else for(const event of events)observeCopilotReport(f.store,intake.id,event,f.owner.token);
  await wakeCopilotReports(f.store,intake.id,transport,()=>true);
  assert.equal(sent.length,1,'the aborted return cannot spend another turn');
  const job=f.store.get(f.job.id);
  f.store.update(job.id,job.revision,'verification-rejected',{phase:'Working',feedback:['New independent finding']});
  await wakeCopilotReports(f.store,intake.id,transport,()=>true);
  await wakeCopilotReports(f.store,intake.id,transport,()=>true);
  assert.equal(sent.length,2,'a later durable return can wake the foreground');
  assert.match(sent[1]!,/"event":"verification-rejected"/);
  assert.doesNotMatch(sent[1]!,/"event":"external-waiting"/);
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('human capture during wake eligibility defers the report without losing the observer',async()=>{
 const f=fixture(),factory=openNativeFactory(f.binding);let calls=0;
 try{
  await wakeCopilotReports(f.store,f.intake.id,{sessionId:f.session,log:async()=>{},send:async()=>{calls++;return 'message';}},()=>{
   factory.capture({sessionId:f.session,cwd:f.root,prompt:'Retain this newer clarification.'});return true;
  });
  assert.equal(calls,0);
  assert.equal(f.store.intake(f.intake.id).native!.input!.prompt,'Retain this newer clarification.');
 }finally{factory.close();f.store.close();}
});

test('reconnect reconciles a report completed while disconnected and admits the next return once',async()=>{
 const f=fixture();let store=f.store;const sent:any[]=[];
 const transport={sessionId:f.session,log:async()=>{},send:async(options:any)=>{sent.push(options);return 'report-'+sent.length;}};
 try{
  await wakeCopilotReports(store,f.intake.id,transport,()=>true);
  const pending=store.intake(f.intake.id).native!.workflowReports!.pending!;
  store.close();store=new FactoryStore(f.db);
  const events=[{type:'session.start',data:{sessionId:f.session}},
   {type:'user.message',data:{source:'system',clientTurnId:pending.id,content:pending.prompt,messageId:'report-1'}},
   {type:'assistant.message',data:{originatingMessageId:'report-1',content:'Observed worker blocker',turnId:'returned-turn'}},
   {type:'assistant.turn_end',data:{turnId:'returned-turn'}}];
  await reconcileCopilotReports(store,f.intake.id,{...transport,getEvents:async()=>events});
  assert.equal(store.intake(f.intake.id).native!.workflowReports!.pending!.status,'processed');
  let job=store.get(f.job.id);job=store.update(job.id,job.revision,'external-waiting',{feedback:['A new observed blocker']});
  await wakeCopilotReports(store,f.intake.id,transport,()=>true);
  await wakeCopilotReports(store,f.intake.id,transport,()=>true);
  assert.equal(sent.length,2,'the old admission is not resent and the new return is delivered once');
 }finally{store.close();}
});

test('retained partial report answer cannot consume an older idle or reused turn ID',async()=>{
 const f=fixture();
 try{
  await wakeCopilotReports(f.store,f.intake.id,{sessionId:f.session,log:async()=>{},send:async()=> 'report-message'},()=>true);
  const report=f.store.intake(f.intake.id).native!.workflowReports!.pending!;
  const answer={type:'assistant.message',data:{originatingMessageId:'report-message',content:'Current answer',turnId:'0'}};
  observeCopilotReport(f.store,f.intake.id,answer);
  await reconcileCopilotReports(f.store,f.intake.id,{sessionId:f.session,log:async()=>{},getEvents:async()=>[
   {type:'session.start',data:{sessionId:f.session}},
   {type:'assistant.turn_end',data:{turnId:'0'}},{type:'session.idle'},
   {type:'user.message',data:{source:'system',clientTurnId:report.id,content:report.prompt,messageId:'report-message'}},answer
  ]});
  assert.equal(f.store.intake(f.intake.id).native!.workflowReports!.pending!.status,'accepted');
 }finally{f.store.close();}
});

test('pinned native history without clientTurnId binds system text and actual admission ID',async()=>{
 const f=fixture();
 try{
  await wakeCopilotReports(f.store,f.intake.id,{sessionId:f.session,log:async()=>{},send:async()=> 'native-id'},()=>true);
  const report=f.store.intake(f.intake.id).native!.workflowReports!.pending!;
  const admission={type:'user.message',data:{source:'system',content:report.prompt,messageId:'native-id'}};
  const ending=[{type:'assistant.message',data:{originatingMessageId:'native-id',content:'Current native reply',turnId:'0'}},{type:'assistant.turn_end',data:{turnId:'0'}}];
  const history=(event:any)=>[{type:'session.start',data:{sessionId:f.session}},event,...ending];
  for(const data of [{...admission.data,source:'user'},{...admission.data,messageId:'wrong-id'},{...admission.data,clientTurnId:'wrong-caller'}]){
   await reconcileCopilotReports(f.store,f.intake.id,{sessionId:f.session,log:async()=>{},getEvents:async()=>history({type:'user.message',data})});
   assert.equal(f.store.intake(f.intake.id).native!.workflowReports!.pending!.status,'accepted');
  }
  await reconcileCopilotReports(f.store,f.intake.id,{sessionId:f.session,log:async()=>{},getEvents:async()=>history(admission)});
  assert.equal(f.store.intake(f.intake.id).native!.workflowReports!.pending!.status,'processed');
 }finally{f.store.close();}
});

test('a pause arriving during native admission blocks the machine turn before inference',async()=>{
 const f=fixture(),factory=openNativeFactory(f.binding);
 try{
  await wakeCopilotReports(f.store,f.intake.id,{sessionId:f.session,log:async()=>{},send:async(options)=>{
   const job=f.store.get(f.job.id);f.store.update(job.id,job.revision,'paused',{phase:'Paused'});
   const result=factory.capture({sessionId:f.session,cwd:f.root,prompt:options.prompt});
   assert.equal(result?.decision,'block');throw Error('Native host refused blocked input');
  }},()=>true);
  assert.equal(f.store.intake(f.intake.id).native!.workflowReports!.pending!.status,'superseded');
  const report=f.store.intake(f.intake.id).native!.workflowReports!.pending!;
  const delayed={type:'user.message',data:{source:'system',clientTurnId:report.id,content:report.prompt,messageId:'delayed-id'}};
  observeCopilotReport(f.store,f.intake.id,delayed);
  await reconcileCopilotReports(f.store,f.intake.id,{sessionId:f.session,log:async()=>{},getEvents:async()=>[
   {type:'session.start',data:{sessionId:f.session}},delayed
  ]});
  assert.equal(f.store.intake(f.intake.id).native!.workflowReports!.pending!.status,'superseded','Delayed admission cannot revive a blocked report');
  assert.equal(f.store.intake(f.intake.id).native!.input!.id,'human');
 }finally{factory.close();f.store.close();}
});

test('a replacement owner blocks the queued old prompt and wakes once for the new return',async()=>{
 const f=fixture(),sent:string[]=[];
 const transport={sessionId:f.session,log:async()=>{},send:async({prompt}:{prompt:string})=>{
  sent.push(prompt);return 'native-'+sent.length;
 }};
 try{
  await wakeCopilotReports(f.store,f.intake.id,transport,()=>true);
  const intake=f.store.intake(f.intake.id),owner={...f.owner,token:crypto.randomUUID()};
  f.store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,owner}});
  writeFileSync(f.binding,JSON.stringify({state:f.root,project:'p',intake:intake.id,session:f.session,...owner,bootstrap:'Bootstrap'}));
  const factory=openNativeFactory(f.binding);
  try{
   assert.equal(factory.capture({sessionId:f.session,cwd:f.root,prompt:sent[0]!})?.decision,'block');
   const job=f.store.get(f.job.id);
   f.store.update(job.id,job.revision,'verification-rejected',{phase:'Working',feedback:['New independent finding']});
   await wakeCopilotReports(f.store,intake.id,transport,()=>true);
   await wakeCopilotReports(f.store,intake.id,transport,()=>true);
   assert.equal(sent.length,2,'the blocked admission releases the report slot for a later return');
   assert.match(sent[1]!,/"event":"verification-rejected"/);
   assert.equal(f.store.intake(intake.id).native!.input!.id,'human');
  }finally{factory.close();}
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

for(const hold of ['busy','human','paused','cancelled','retired'] as const)test(`workflow wake preserves ${hold} activity`,async()=>{
 const f=fixture();let calls=0;
 try{
  const current=f.store.intake(f.intake.id);
  if(hold==='human')f.store.updateIntake(current.id,current.revision,{native:{...current.native!,input:{...current.native!.input!,completed:false}}});
  if(hold==='retired')f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...f.owner,retiring:true}}});
  if(hold==='paused'||hold==='cancelled'){
   const job=f.store.get(f.job.id);f.store.update(job.id,job.revision,hold,{phase:hold==='paused'?'Paused':'Cancelled'});
  }
  await wakeCopilotReports(f.store,f.intake.id,{sessionId:f.session,log:async()=>{},send:async()=>{calls++;return 'message';}},()=>hold!=='busy');
  assert.equal(calls,0);
 }finally{f.store.close();}
});

test('a workflow wake ignores superseded generations and admits the next current return once', async () => {
 const root=mkdtempSync(join(tmpdir(),'hf-wake-generation-'));
 execFileSync('git',['init','-q'],{cwd:root});
 const database=join(root,'factory.sqlite');
 let store=new FactoryStore(database);
 try {
  store.registerProject({id:'project',repo:root,target:'main',checks:[]});
  const session=crypto.randomUUID(), owner={pid:process.pid,identity:'fixture',token:crypto.randomUUID()};
  const intake=store.createNativeIntake('project',{session,owner});
  const ready=store.updateIntake(intake.id,intake.revision,{ready:true,brief:{outcome:'Fix a report',acceptance:['Correct report'],dependencies:[]}});
  let job=store.delegateIntake(ready.id,ready.revision);
  job=store.update(job.id,job.revision,'verification-rejected',{phase:'Working',feedback:['Old finding']});
  job=store.update(job.id,job.revision,'amended',{generation:job.generation+1,phase:'Working',outcome:'Use the new brief',feedback:[]});
  const prompts: string[]=[];
  const transport={sessionId:session,log:async()=>{},send:async({prompt}:{prompt:string})=>{
   prompts.push(prompt);
   return 'native-workflow-report';
  }};
  await wakeCopilotReports(store,intake.id,transport,()=>true);
  assert.deepEqual(prompts,[],'a prior generation must not wake the Orchestrator after amendment');
  job=store.update(job.id,job.revision,'verification-rejected',{phase:'Working',feedback:['Current finding'],suspended:true});
  await wakeCopilotReports(store,intake.id,transport,()=>true);
  assert.deepEqual(prompts,[],'suspended work cannot wake the Orchestrator');
  store.update(job.id,job.revision,'project-resumed',{suspended:false});
  await wakeCopilotReports(store,intake.id,transport,()=>true);
  store.close();
  store=new FactoryStore(database);
  await wakeCopilotReports(store,intake.id,transport,()=>true);
  assert.equal(prompts.length,1);
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('a queued workflow report cannot start a turn after its assignment is amended',async()=>{
 const f=fixture('fixture-owner',[
  {key:'guide',outcome:'Write the guide',acceptance:['Guide correct'],covers:[0],dependencies:[]},
  {key:'example',outcome:'Write the example',acceptance:['Example matches the guide'],covers:[0],dependencies:[]}
 ]);
 const prompts:string[]=[];
 const transport={sessionId:f.session,log:async()=>{},send:async({prompt}:{prompt:string})=>{
  prompts.push(prompt);
  return 'native-report-'+prompts.length;
 }};
 try{
  const sibling=f.store.conversationAssignments(f.store.intake(f.intake.id)).find(job=>job.id!==f.job.id)!;
  f.store.update(sibling.id,sibling.revision,'external-waiting',{phase:'Waiting',waitingFor:'external',feedback:['Example tool unavailable']});
  await wakeCopilotReports(f.store,f.intake.id,transport,()=>true);
  assert.ok(prompts[0]!.includes(sibling.id));
  let job=f.store.get(f.job.id);
  job=f.store.update(job.id,job.revision,'amended',{generation:job.generation+1,phase:'Working',feedback:[]});
  const capture=(prompt:string)=>copilotWorkflowReportInput(f.store,f.store.intake(f.intake.id),f.session,prompt);
  assert.match(capture(prompts[0]!).blocked??'',/superseded/i);
  assert.equal(f.store.intake(f.intake.id).native!.workflowReports!.pending!.status,'superseded');
  assert.match(capture(prompts[0]!).blocked??'',/superseded/i);
  f.store.update(job.id,job.revision,'verification-rejected',{feedback:['Current finding']});
  await wakeCopilotReports(f.store,f.intake.id,transport,()=>true);
  assert.equal(prompts.length,2);
  assert.ok(prompts[1]!.includes(sibling.id),'the unaffected sibling was never processed and must still be reported');
  assert.deepEqual(capture(prompts[1]!),{known:true});
  assert.equal(f.store.intake(f.intake.id).native!.input!.id,'human');
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('a coalesced workflow report retains distinct returns and does not replay them after restart',async()=>{
 const f=fixture('fixture-owner');
 let store=f.store;
 const prompts:string[]=[];
 const transport={sessionId:f.session,log:async()=>{},send:async({prompt}:{prompt:string})=>{
  prompts.push(prompt);
  return 'native-report-'+prompts.length;
 }};
 const finish=(number:number)=>{
  observeCopilotReport(store,f.intake.id,{type:'assistant.message',data:{
   originatingMessageId:'native-report-'+number,content:'Reported the results',turnId:'turn-'+number
  }});
  observeCopilotReport(store,f.intake.id,{type:'assistant.turn_end',data:{turnId:'turn-'+number}});
 };
 try{
  let job=store.get(f.job.id);
  job=store.update(job.id,job.revision,'verification-rejected',{phase:'Working',feedback:['A different actionable result']});
  await wakeCopilotReports(store,f.intake.id,transport,()=>true);
  assert.equal(prompts.length,1);
  assert.match(prompts[0]!,/"event":"external-waiting"/);
  assert.match(prompts[0]!,/"event":"verification-rejected"/);
  finish(1);
  job=store.update(job.id,job.revision,'quality-rejected',{feedback:['A separate quality finding']});
  await wakeCopilotReports(store,f.intake.id,transport,()=>true);
  store.update(job.id,job.revision,'quality-diagnosis-required',{feedback:['Quality diagnosis is now required']});
  const admission=copilotWorkflowReportInput(store,store.intake(f.intake.id),f.session,prompts[1]!);
  assert.match(admission.blocked??'',/superseded/i);
  await wakeCopilotReports(store,f.intake.id,transport,()=>true);
  assert.equal(prompts.length,3);
  assert.match(prompts[2]!,/"event":"quality-rejected"/);
  assert.match(prompts[2]!,/"event":"quality-diagnosis-required"/);
  assert.doesNotMatch(prompts[2]!,/"event":"(?:external-waiting|verification-rejected)"/);
  finish(3);
  store.close();
  store=new FactoryStore(f.db);
  await wakeCopilotReports(store,f.intake.id,transport,()=>true);
  assert.equal(prompts.length,3);
 }finally{store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('bounded workflow batches deliver remaining worker returns in the next report',async()=>{
 const f=fixture('fixture-owner'),prompts:string[]=[];
 const transport={sessionId:f.session,log:async()=>{},send:async({prompt}:{prompt:string})=>{
  prompts.push(prompt);
  return 'native-report-'+prompts.length;
 }};
 try{
  let job=f.store.get(f.job.id);
  for(let i=0;i<21;i++)job=f.store.update(job.id,job.revision,'verification-rejected',{feedback:['Finding '+i]});
  await wakeCopilotReports(f.store,f.intake.id,transport,()=>true);
  assert.equal(copilotWorkflowReportInput(f.store,f.store.intake(f.intake.id),f.session,prompts[0]!).blocked,undefined);
  assert.equal(prompts[0]!.match(/"event":/g)?.length,20);
  observeCopilotReport(f.store,f.intake.id,{type:'assistant.message',data:{
   originatingMessageId:'native-report-1',content:'Reported the first batch',turnId:'turn-1'
  }});
  observeCopilotReport(f.store,f.intake.id,{type:'assistant.turn_end',data:{turnId:'turn-1'}});
  await wakeCopilotReports(f.store,f.intake.id,transport,()=>true);
  assert.equal(prompts[1]!.match(/"event":/g)?.length,2);
  assert.doesNotMatch(prompts[1]!,/"event":"external-waiting"/);
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('a replacement owner reconciles a proven completed native report before sending a later return',async()=>{
 const f=fixture('fixture-owner'),prompts:string[]=[];
 let store=f.store;
 const transport={sessionId:f.session,log:async()=>{},send:async({prompt}:{prompt:string})=>{
  prompts.push(prompt);
  return 'native-report-'+prompts.length;
 }};
 try{
  await wakeCopilotReports(store,f.intake.id,transport,()=>true);
  const intake=store.intake(f.intake.id),report=intake.native!.workflowReports!.pending!;
  const replacement={...f.owner,token:crypto.randomUUID()};
  store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,owner:replacement}});
  store.close();
  store=new FactoryStore(f.db);
  const events:NativeDelegationEvent[]=[
   {type:'session.start',data:{sessionId:f.session}},
   {type:'user.message',data:{source:'system',content:report.prompt,clientTurnId:report.id,messageId:'native-report-1'}},
   {type:'assistant.message',data:{originatingMessageId:'native-report-1',content:'Observed the first result',turnId:'first-report'}}
  ];
  await reconcileCopilotReports(store,intake.id,{...transport,getEvents:async()=>events},replacement.token);
  await wakeCopilotReports(store,intake.id,transport,()=>true);
  assert.equal(prompts.length,1,'incomplete proof must not replay a native report');
  events.push({type:'assistant.turn_end',data:{turnId:'first-report'}});
  await reconcileCopilotReports(store,intake.id,{...transport,getEvents:async()=>events},f.owner.token);
  assert.equal(store.intake(intake.id).native!.workflowReports!.pending!.status,'accepted','a stale observer cannot reconcile the new owner');
  const currentOwner={...replacement,token:crypto.randomUUID()};
  await reconcileCopilotReports(store,intake.id,{...transport,getEvents:async()=>{
   const current=store.intake(intake.id);
   store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:currentOwner}});
   return events;
  }},replacement.token);
  assert.equal(store.intake(intake.id).native!.workflowReports!.pending!.status,'accepted','a handover during replay fences its result');
  await reconcileCopilotReports(store,intake.id,{...transport,getEvents:async()=>events},currentOwner.token);
  assert.equal(store.intake(intake.id).native!.workflowReports!.pending!.status,'processed');
  const job=store.get(f.job.id);
  store.update(job.id,job.revision,'verification-rejected',{feedback:['A later actionable finding']});
  await wakeCopilotReports(store,intake.id,transport,()=>true);
  assert.equal(prompts.length,2);
  assert.doesNotMatch(prompts[1]!,/"event":"external-waiting"/);
 }finally{store.close();rmSync(f.root,{recursive:true,force:true});}
});
