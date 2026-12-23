import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {appendFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FactoryStore} from '../src/store.ts';
import {relayTemporalGoalReports} from '../src/frontend/native-notifications.ts';
import {observeCodexFactory,relayCodexReports} from '../src/frontend/codex-reports.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {Connection,WorkflowClient} from '@temporalio/client';
import {collectRunnerApprovalReports} from '../src/work/temporal-workflow-reports.ts';
import {wakeCopilotReports} from '../src/agents/copilot-reports.ts';

function fixture(temporalRoute=false){
 const root=mkdtempSync(join(tmpdir(),'hf-temporal-reports-')),database=join(root,'factory.sqlite');
 const store=new FactoryStore(database),session=crypto.randomUUID();
 store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 if(temporalRoute){
  execFileSync('git',['init','-qb','main'],{cwd:root});
  assert.deepEqual(store.fenceDrainedRepository(root,'report-fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(root,'report-fixture'),[]);
 }
 const source=store.createNativeIntake('p',{session});
 store.updateIntake(source.id,source.revision,{temporalAdmission:{workflowType:'goalWorkflow',workflowId:'goal-one',runId:'run-one',
  namespace:'default',taskQueue:'q',fingerprint:'source',revision:0}});
 const current=store.createNativeIntake('p',{session,owner:{pid:process.pid,identity:'fixture',token:'owner'},
  input:{id:'human',prompt:'Work on a separate goal',kind:'message',completed:true,intentRevisions:{}}});
 return {root,database,store,source,current};
}

function snapshot(events=[{sequence:1,revision:0,stage:'Submitted',invocation:'author',directory:'author-evidence',candidate:'candidate'},
 {sequence:2,revision:0,stage:'Verifying',invocation:'reviewer',directory:'review-evidence',candidate:'candidate'}]){
 return {runId:'run-one',status:'RUNNING',receipts:[],progress:[{key:'guide',workflowId:'goal-one/outcome/guide',runId:'child-run',
  revision:0,controlRevision:0,paused:false,events}]};
}

test('Temporal returns reach the current foreground from its earlier goal without a human turn',async()=>{
 const f=fixture(),messages:string[]=[],seen=new Map<string,string>(),reads:string[]=[];
 try{
  const human=f.store.intake(f.current.id).native!.input;
  const read=async(_store:FactoryStore,id:string)=>{reads.push(id);return snapshot();};
  await relayTemporalGoalReports(f.store,f.current.id,seen,async(message:string)=>messages.push(message),()=>true,read);
  assert.deepEqual(reads,[f.source.id]);
  assert.equal(messages.length,2);
  assert.match(messages[0]!,/Submitted/);assert.match(messages[1]!,/Verifying/);
  assert.ok(messages.every(message=>message.includes(f.source.id)&&message.includes('guide')));
  assert.doesNotMatch(messages.join('\n'),/Delivered|Independent.*passed/);
  assert.deepEqual(f.store.intake(f.current.id).native!.input,human);
  assert.equal(f.store.list().length,0,'reporting must not create another assignment');
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('Temporal query outages surface once and recover the deferred handoff',async()=>{
 const f=fixture(),messages:string[]=[],seen=new Map<string,string>();let available=false;
 try{
  const read=async()=>{if(!available)throw Error('Temporal query deadline');return snapshot();};
  const relay=()=>relayTemporalGoalReports(f.store,f.current.id,seen,async(message:string)=>messages.push(message),()=>true,read);
  await relay();await relay();
  assert.equal(messages.length,1);assert.match(messages[0]!,/unavailable/i);
  assert.doesNotMatch(messages[0]!,/Verified|Delivered/);
  available=true;await relay();await relay();
  assert.equal(messages.filter(message=>message.includes('Submitted')).length,1);
  assert.equal(messages.filter(message=>message.includes('Verifying')).length,1);
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('a completed outcome stays visible during a child progress outage',async()=>{
 const f=fixture(),messages:string[]=[],seen=new Map<string,string>();let childAvailable=false;
 try{
  const receipt={key:'guide',status:'Delivered' as const,workflowId:'goal-one/outcome/guide'};
  const verified=snapshot([{sequence:3,revision:0,stage:'Verified',invocation:'reviewer',directory:'review',candidate:'candidate'}]);
  const read=async()=>({...verified,status:'COMPLETED',receipts:[receipt],progressUnavailable:!childAvailable,
   progress:childAvailable?verified.progress:[]});
  const relay=()=>relayTemporalGoalReports(f.store,f.current.id,seen,async(message:string)=>messages.push(message),()=>true,read);
  await relay();await relay();
  assert.equal(messages.filter(message=>message.includes('Delivered')).length,1);
  assert.equal(messages.filter(message=>message.includes('status unavailable')).length,1);
  assert.doesNotMatch(messages.join('\n'),/Verified|COMPLETED/);
  childAvailable=true;await relay();await relay();
  assert.equal(messages.filter(message=>message.includes('Delivered')).length,1);
  assert.equal(messages.filter(message=>message.includes('Verified')).length,1);
  assert.equal(messages.filter(message=>message.includes('COMPLETED')).length,1);
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('Temporal reporting defers paused or superseded progress and keeps distinct later transitions',async()=>{
 const f=fixture(),messages:string[]=[],seen=new Map<string,string>();let paused=true,revision=0;
 try{
  const read=async()=>{const result=snapshot();Object.assign(result.progress[0]!,{paused,revision});return result;};
  const relay=()=>relayTemporalGoalReports(f.store,f.current.id,seen,async(message:string)=>messages.push(message),()=>true,read);
  await relay();assert.deepEqual(messages,[]);
  paused=false;revision=1;await relay();assert.deepEqual(messages,[],'old amendment events cannot wake current work');
  revision=0;await relay();assert.equal(messages.length,2);
  await relay();assert.equal(messages.length,2,'unchanged state must cause no further wake');
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('an idle Codex foreground displays a prior goal outage without turn admission and across reopen',async t=>{
 const f=fixture(),messages:string[]=[],binding=join(f.root,'binding.json');
 const backend={cli:'codex' as const,model:testModel.modelId,reasoning:'low' as const};
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:'owner'};
 const current=f.store.updateIntake(f.current.id,f.current.revision,{native:{...f.current.native!,backend,owner}});
 writeFileSync(binding,JSON.stringify({state:f.root,project:'p',intake:current.id,session:current.native!.session,backend,...owner}));
 t.mock.method(Connection,'lazy',()=>{throw Error('Fixture Temporal readback unavailable');});
 try{
  for(let attempt=0;attempt<2;attempt++){
   const factory=openNativeFactory(binding),stop=new AbortController();let polled=false;
   try{
    await observeCodexFactory(factory,{signal:stop.signal,refreshInstructions:()=>{if(polled)stop.abort();polled=true;},
     reportReady:()=>false,report:async()=>assert.fail('Passive status must not submit a turn'),
     logTemporal:message=>{messages.push(message);},reportingFailed:error=>{throw error;}});
   }finally{factory.close();}
  }
  assert.equal(messages.length,1);
  assert.match(messages[0]!,/status unavailable/);
  assert.ok(messages[0]!.includes(f.source.id));
  assert.deepEqual(f.store.intake(current.id).native!.input,current.native!.input);
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('an idle Codex foreground retries unwritten lifecycle notices after reopening',async t=>{
 const f=fixture(),messages:string[]=[];
 t.after(()=>rmSync(f.root,{recursive:true,force:true}));
 const submitted=`Temporal goal ${f.source.id}: outcome guide Submitted at candidate.`;
 const verifying=`Temporal goal ${f.source.id}: outcome guide Verifying at candidate.`;
 const read=async()=>({...snapshot(),status:'COMPLETED'});
 const relay=(store:FactoryStore,log:(message:string)=>Promise<void>)=>relayCodexReports(store,f.current.id,new Map(),
  async()=>assert.fail('Passive status must not submit a turn'),undefined,read,()=>false,{log,eligible:()=>true});
 try{
  await assert.rejects(relay(f.store,async message=>{
   if(message===verifying)throw Error('Terminal write interrupted');
   messages.push(message);
  }),/Terminal write interrupted/);
  assert.deepEqual(messages,[submitted]);
 }finally{f.store.close();}
 const reopened=new FactoryStore(f.database);
 try{
  const log=async(message:string)=>{messages.push(message);};
  await relay(reopened,log);
  await relay(reopened,log);
  assert.deepEqual(messages,[submitted,verifying,`Temporal goal ${f.source.id}: COMPLETED.`]);
 }finally{reopened.close();}
});

test('a turn-ready Codex foreground admits a blocked prior outcome once across reopen',async t=>{
 const f=fixture(true),displayed:string[]=[],batches:string[][]=[],binding=join(f.root,'binding.json');
 const backend={cli:'codex' as const,model:testModel.modelId,reasoning:'low' as const};
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:'owner'};
 const current=f.store.updateIntake(f.current.id,f.current.revision,{native:{...f.current.native!,backend,owner}});
 writeFileSync(binding,JSON.stringify({state:f.root,project:'p',intake:current.id,session:current.native!.session,backend,...owner}));
 t.mock.method(Connection,'lazy',()=>({ensureConnected:async()=>{},close:async()=>{},
  withDeadline:(_deadline:number,read:()=>unknown)=>read()}));
 t.mock.method(WorkflowClient.prototype,'getHandle',()=>({
  describe:async()=>({workflowId:'goal-one',runId:'run-one',type:'goalWorkflow',taskQueue:'q',
   status:{name:'COMPLETED'},memo:{assignmentFingerprint:'source'}}),
  result:async()=>[{key:'guide',status:'Delivered'},{key:'follow-up',status:'Blocked'}],
 }));
 try{
  for(const ready of [false,true,true]){
   const factory=openNativeFactory(binding),stop=new AbortController();let polled=false;
   try{
    await observeCodexFactory(factory,{signal:stop.signal,refreshInstructions:()=>{if(polled)stop.abort();polled=true;},
     reportReady:()=>ready,report:async(messages,id)=>{assert.ok(ready);assert.equal(id,current.id);batches.push([...messages]);return true;},
     logTemporal:message=>{displayed.push(message);},reportingFailed:error=>{throw error;}});
   }finally{factory.close();}
  }
  assert.deepEqual(displayed.filter(message=>message.includes('guide Delivered')),
   [`Temporal goal ${f.source.id}: outcome guide Delivered.`],displayed.join('\n'));
  assert.deepEqual(batches,[[`Temporal goal ${f.source.id}: outcome follow-up Blocked.`,
   `Temporal goal ${f.source.id}: COMPLETED.`]]);
  assert.deepEqual(displayed,[`Temporal goal ${f.source.id}: outcome guide Delivered.`]);
  assert.deepEqual(f.store.intake(current.id).native!.input,current.native!.input);
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('accepted Codex cross-goal reports retain their cursors across reconnect and another foreground goal',async()=>{
 const f=fixture(),batches:string[][]=[];
 try{
  const report=async(messages:readonly string[])=>{batches.push([...messages]);return true;};
  await relayCodexReports(f.store,f.current.id,new Map(),report,undefined,async()=>snapshot());
  assert.equal(batches.length,1);assert.equal(batches[0]!.length,2);
  const reopened=new FactoryStore(f.database);
  try{
   await relayCodexReports(reopened,f.current.id,new Map(),report,undefined,async()=>snapshot());
   assert.equal(batches.length,1,'reopening the database cannot replay accepted observations');
   const latest=reopened.intake(f.current.id),next=reopened.newNativeGoal(latest.id,latest.revision);
   reopened.updateIntake(next.id,next.revision,{pending:false,native:{...next.native!,input:{...next.native!.input!,completed:true}}});
   await relayCodexReports(reopened,next.id,new Map(),report,undefined,async()=>snapshot());
   assert.equal(batches.length,1,'moving foreground goals in one native conversation preserves acknowledged origins');
  }finally{reopened.close();}
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('an intake update during Codex status output does not replay the transition after reopen',async()=>{
 const f=fixture(),messages:string[]=[];
 const writer=new FactoryStore(f.database);
 try{
  const poll=(store:FactoryStore,log:(message:string)=>void)=>relayCodexReports(store,f.current.id,new Map(),
   async()=>assert.fail('Passive status must not submit a turn'),undefined,async()=>snapshot(),()=>false,{log,eligible:()=>true});
  const [first]=await Promise.allSettled([poll(f.store,message=>{
   messages.push(message);
   const current=writer.intake(f.current.id);
   writer.updateIntake(current.id,current.revision,{messages:[{role:'assistant',content:'Concurrent intake update'}]});
  })]);
  assert.deepEqual(messages,[`Temporal goal ${f.source.id}: outcome guide Submitted at candidate.`],
   'the rest of the snapshot waits for the new intake revision to be read');
  const reopened=new FactoryStore(f.database);
  try{
   await poll(reopened,message=>messages.push(message));
   await poll(reopened,message=>messages.push(message));
   assert.deepEqual(messages,[
    `Temporal goal ${f.source.id}: outcome guide Submitted at candidate.`,
    `Temporal goal ${f.source.id}: outcome guide Verifying at candidate.`,
   ]);
   assert.deepEqual(reopened.intake(f.current.id).messages,[{role:'assistant',content:'Concurrent intake update'}]);
   assert.equal(first?.status,'fulfilled');
  }finally{reopened.close();}
 }finally{writer.close();f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('a completed Codex status write survives a same-session goal switch and reopen',async()=>{
 const f=fixture(),messages:string[]=[];
 const writer=new FactoryStore(f.database);
 let foreground=f.current.id;
 const poll=(store:FactoryStore,log:(message:string)=>void)=>{
  const id=foreground;
  return relayCodexReports(store,id,new Map(),async()=>assert.fail('Passive status must not submit a turn'),
   undefined,async()=>snapshot(),()=>false,{log,eligible:()=>id===foreground});
 };
 const submitted=`Temporal goal ${f.source.id}: outcome guide Submitted at candidate.`;
 try{
  await poll(f.store,message=>{
   messages.push(message);
   const current=writer.intake(foreground);
   const next=writer.newNativeGoal(current.id,current.revision);
   foreground=next.id;
   writer.updateIntake(next.id,next.revision,{pending:false,native:{...next.native!,input:{...next.native!.input!,completed:true}}});
  });
  assert.deepEqual(messages,[submitted],'the old foreground must stop after the goal switch');
  const reopened=new FactoryStore(f.database);
  try{
   const log=(message:string)=>{messages.push(message);};
   await poll(reopened,log);
   await poll(reopened,log);
   assert.deepEqual(messages,[submitted,`Temporal goal ${f.source.id}: outcome guide Verifying at candidate.`]);
  }finally{reopened.close();}
 }finally{writer.close();f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('a confirmed non-admitted Codex report releases its exact copied pending state after a goal handoff',async()=>{
 const f=fixture();let foreground=f.current.id,attempts=0;
 try{
  await relayCodexReports(f.store,foreground,new Map(),async()=>{
   attempts++;
   const current=f.store.intake(foreground),next=f.store.newNativeGoal(current.id,current.revision);
   foreground=next.id;
   f.store.updateIntake(next.id,next.revision,{pending:false,native:{...next.native!,input:{...next.native!.input!,completed:true}}});
   return false;
  },undefined,async()=>snapshot());
  assert.equal(f.store.intake(foreground).native!.codexReports!.pending,undefined,
   'confirmed non-admission cannot leave the current goal waiting for native evidence that cannot exist');
  const report=async(messages:readonly string[])=>{attempts++;assert.equal(messages.length,2);return true;};
  await relayCodexReports(f.store,foreground,new Map(),report,undefined,async()=>snapshot());
  await relayCodexReports(f.store,foreground,new Map(),report,undefined,async()=>snapshot());
  assert.equal(attempts,2,'the deferred batch is admitted once by the new foreground');
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

for(const boundary of ['uncertain','replaced-owner','different-report'] as const)
test(`Codex non-admission cleanup preserves a copied ${boundary} report`,async()=>{
 const f=fixture();let foreground=f.current.id;
 try{
  const delivery=relayCodexReports(f.store,foreground,new Map(),async()=>{
   const current=f.store.intake(foreground),next=f.store.newNativeGoal(current.id,current.revision);foreground=next.id;
   const native=next.native!;
   f.store.updateIntake(next.id,next.revision,{pending:false,native:{...native,input:{...native.input!,completed:true},
    ...(boundary==='replaced-owner'?{owner:{...native.owner!,token:'replacement'}}:{}),
    ...(boundary==='different-report'?{codexReports:{...native.codexReports!,pending:{...native.codexReports!.pending!,id:'another-report'}}}:{})}});
   if(boundary==='uncertain')throw Error('native acknowledgment lost');
   return false;
  },undefined,async()=>snapshot());
  if(boundary==='uncertain')await assert.rejects(delivery,/native acknowledgment lost/);else await delivery;
  assert.ok(f.store.intake(foreground).native!.codexReports!.pending,'old admission cannot clear an uncertain or differently owned pending report');
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

for(const displayStatus of [false,true])
test(`uncertain Codex report admission reconciles its exact native journal before ${displayStatus?'displaying status':'sending a later report'}`,async()=>{
 const f=fixture(),seen=new Map<string,string>(),displayed:string[]=[];let sends=0;
 try{
  await assert.rejects(relayCodexReports(f.store,f.current.id,seen,async()=>{sends++;throw Error('acknowledgment lost');},f.database,async()=>snapshot()),/acknowledgment lost/);
  const held=f.store.intake(f.current.id).native!.codexReports!.pending!;
  assert.equal(held.status,'uncertain');assert.equal(sends,1);
  const current=f.store.intake(f.current.id);
  f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,token:'replacement'}}});
  const journal=join(f.root,'native',f.current.id,'codex-events.jsonl');mkdirSync(join(f.root,'native',f.current.id),{recursive:true});
  const admission={method:'item/started',params:{threadId:held.session,item:{type:'userMessage',clientId:held.id,
   content:[{type:'text',text:'Factory workflow observations\n'+JSON.stringify(held.messages)}]}}};
  appendFileSync(journal,JSON.stringify({...admission,params:{...admission.params,threadId:'wrong-session'}})+'\n');
  const later=()=>snapshot([...snapshot().progress[0]!.events,{sequence:3,revision:0,stage:'Verified',invocation:'reviewer',directory:'review-evidence',candidate:'candidate'}]);
  const report=async(messages:readonly string[])=>{sends++;assert.equal(messages.length,1);assert.match(messages[0]!,/Verified/);return true;};
  const display=displayStatus?{log:(message:string)=>{displayed.push(message);},eligible:()=>true}:undefined;
  await relayCodexReports(f.store,f.current.id,seen,report,f.database,async()=>later(),()=>!displayStatus,display);
  assert.equal(sends,1,'a different native conversation cannot consume the held batch');
  assert.deepEqual(displayed,[],'status waits for proof from the exact native conversation');
  appendFileSync(journal,JSON.stringify(admission)+'\n');
  const reopened=new FactoryStore(f.database);
  try{
   for(let poll=0;poll<2;poll++)
    await relayCodexReports(reopened,f.current.id,new Map(),report,f.database,async()=>later(),()=>!displayStatus,display);
  }finally{reopened.close();}
  if(displayStatus){
   assert.deepEqual(displayed,[`Temporal goal ${f.source.id}: outcome guide Verified at candidate.`]);
   assert.equal(sends,1,'an idle foreground displays the distinct transition without another send');
  }else assert.equal(sends,2,'native admission proof consumes the first batch and permits one distinct later return');
  assert.equal(f.store.intake(f.current.id).native!.codexReports!.pending,undefined);
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

function approvalFixture(root:string){
 const invocation={id:'worker-invocation',directory:join(root,'worker'),cwd:root,executable:'must-not-launch',args:[]};
 mkdirSync(invocation.directory);
 writeFileSync(join(invocation.directory,'native-session.json'),JSON.stringify({id:invocation.id,session:'worker-thread'}));
 const retain=(status:string,observedAt='first')=>writeFileSync(join(invocation.directory,'native-approvals.json'),JSON.stringify({
  version:1,invocation:invocation.id,requests:[{invocation:invocation.id,thread:'worker-thread',turn:'worker-turn',item:'command-item',
   requestId:9,method:'item/commandExecution/requestApproval',status,command:'git fetch --dry-run origin main',observedAt}]}));
 retain('pending');return {invocation,retain};
}

for(const provider of ['copilot','codex'] as const)
test(`${provider} delivers a retained Runner approval from an earlier foreground goal`,async()=>{
 const f=fixture(),messages:string[]=[];
 try{
  execFileSync('git',['init','-q',f.root]);
  const source=f.store.intake(f.source.id);
  const ready=f.store.updateIntake(source.id,source.revision,{temporalAdmission:undefined,ready:true,pending:false,
   brief:{outcome:'Finish the source change',acceptance:['Retain the actual result'],dependencies:[]}});
  const job=f.store.delegateIntake(ready.id,ready.revision),approval=approvalFixture(f.root);
  f.store.update(job.id,job.revision,'developer-reserved',{phase:'Working',invocation:{kind:'developer',spec:approval.invocation}});
  const human=f.store.intake(f.current.id).native!.input;
  if(provider==='codex'){
   const report=async(batch:readonly string[])=>{messages.push(...batch);return true;};
   await relayCodexReports(f.store,f.current.id,new Map(),report);
   await relayCodexReports(f.store,f.current.id,new Map(),report);
  }else{
   const session={sessionId:f.current.native!.session,log:async()=>{},send:async({prompt}:{prompt:string})=>{messages.push(prompt);return 'accepted-report';}};
   await wakeCopilotReports(f.store,f.current.id,session,()=>true,collectRunnerApprovalReports(f.store,f.current.id,new Map()));
   await wakeCopilotReports(f.store,f.current.id,session,()=>true,collectRunnerApprovalReports(f.store,f.current.id,new Map()));
  }
  assert.equal(messages.length,1);assert.match(messages[0]!,/git fetch --dry-run origin main/);
  assert.ok(messages[0]!.includes(f.source.id));
  assert.deepEqual(f.store.intake(f.current.id).native!.input,human);
  const latest=f.store.get(job.id);f.store.update(job.id,latest.revision,'pause-requested',{control:{kind:'pause'}});
  assert.deepEqual(collectRunnerApprovalReports(f.store,f.current.id,new Map()),[],'paused work cannot be revived by an approval report');
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

test('Temporal native approval identity survives reconnect and distinguishes an issued decision from completion',async()=>{
 const f=fixture(),messages:string[]=[];
 try{
  const approval=approvalFixture(f.root),report=async(batch:readonly string[])=>{messages.push(...batch);return true;};
  const read=async()=>({...snapshot([]),invocations:[approval.invocation]});
  await relayCodexReports(f.store,f.current.id,new Map(),report,undefined,read);
  assert.equal(messages.length,1);assert.match(messages[0]!,/native approval pending/);
  approval.retain('pending','a later observation timestamp');
  await relayCodexReports(f.store,f.current.id,new Map(),report,undefined,read);
  assert.equal(messages.length,1,'observation timestamps cannot create a repeated wake');
  approval.retain('decision-issued');
  await relayCodexReports(f.store,f.current.id,new Map(),report,undefined,read);
  assert.equal(messages.length,2);assert.match(messages[1]!,/completion remains unconfirmed/);
  approval.retain('resolved');
  await relayCodexReports(f.store,f.current.id,new Map(),report,undefined,read);
  assert.equal(messages.length,2,'resolved native approval is not another pending wait');
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});

for(const boundary of ['human-input','paused','owner-retired','different-session'] as const)
test(`Temporal reporting preserves the ${boundary} boundary`,async()=>{
 const f=fixture();let reads=0,sends=0;
 try{
  const current=f.store.intake(f.current.id),native=current.native!;
  f.store.updateIntake(current.id,current.revision,{native:{...native,
   ...(boundary==='human-input'?{input:{...native.input!,completed:false}}:{}),
   ...(boundary==='paused'?{codexGoalPaused:true}:{}),
   ...(boundary==='owner-retired'?{owner:{...native.owner!,retiring:true}}:{}),
   ...(boundary==='different-session'?{session:'another-session'}:{})}});
  await relayCodexReports(f.store,f.current.id,new Map(),async()=>{sends++;return true;},undefined,async()=>{reads++;return snapshot();});
  assert.equal(reads,0);assert.equal(sends,0);
 }finally{f.store.close();rmSync(f.root,{recursive:true,force:true});}
});
