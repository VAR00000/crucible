import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {FactoryStore} from '../src/store.ts';
import {GitDelivery} from '../src/project/git.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';
import {handoverNativeFrontends} from '../src/agents/native-handover.ts';
import {captureNativeInput} from '../src/agents/native-journal.ts';
import type {CliBackend} from '../src/agents/backend-config.ts';

async function owned(store:FactoryStore,state:string,projectId:string,cli:CliBackend='codex',published=true){
 const repo=join(state,projectId);mkdirSync(repo);const git=new GitDelivery();
 await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Test');
 await git.command(repo,'config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'README.md'),'baseline\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
 writeFileSync(join(repo,'human-notes.txt'),'Unfinished human notes\n');
 const project={id:projectId,repo,target:'main',checks:[]};store.registerProject(project);
 const job=randomUUID(),token=randomUUID(),session=randomUUID(),backend={cli,model:testModel.modelId,reasoning:'low'} as const;
 const intake=store.createNativeIntake(projectId,{session,backend}),directory=join(state,'native',intake.id);mkdirSync(directory,{recursive:true});
 const script=join(state,job+'.mjs'),ready=join(directory,'ready.json');
 writeFileSync(script,`
  import {attachWorkerJob} from ${JSON.stringify(new URL('../src/platform/windows-job.ts',import.meta.url).href)};
  import {processIdentity} from ${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)};
  import {writeFileSync} from 'node:fs';import {spawn} from 'node:child_process';
  const identity=processIdentity(process.pid);attachWorkerJob(${JSON.stringify(job)},process.pid,identity);
  writeFileSync(${JSON.stringify(join(directory,'frontend-owner.json'))},JSON.stringify({job:${JSON.stringify(job)},pid:process.pid,identity}));
  const child=spawn(process.execPath,['-e',${JSON.stringify(`setInterval(()=>require('node:fs').appendFileSync(${JSON.stringify(join(repo,'frontend-writes.txt'))},${JSON.stringify('owned\n')}),50)`)}],{windowsHide:true,stdio:'ignore'});
  writeFileSync(${JSON.stringify(ready)},JSON.stringify({pid:process.pid,identity,childPid:child.pid,childIdentity:processIdentity(child.pid)}));
  setInterval(()=>{},1000);
 `);
 const process=spawn(globalThis.process.execPath,[script],{windowsHide:true,stdio:'ignore'});
 const spawnedIdentity=process.pid?processIdentity(process.pid):undefined;
 try{
 const deadline=Date.now()+5000;while((!existsSync(ready)||!existsSync(join(repo,'frontend-writes.txt')))&&Date.now()<deadline)await delay(25);
 assert.ok(existsSync(ready));assert.ok(existsSync(join(repo,'frontend-writes.txt')));
 const record=JSON.parse(readFileSync(ready,'utf8')),owner={pid:record.pid,identity:record.identity,job,token,origin:intake.id,inputReady:published};
 const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native!,owner,
  codexJournal:cli==='codex'&&published?{intake:intake.id,session,owner:token}:undefined}});
 writeFileSync(join(directory,'factory-inputs.jsonl'),'');
 writeFileSync(join(directory,'codex-events.jsonl'),JSON.stringify({method:'item/started',params:{threadId:session,turnId:'turn',item:{type:'userMessage',id:'late-input',clientId:'native-client',content:[{type:'text',text:'Latest retained human steering.'}]}}})+'\n');
 return {project,intake,job,owner,record,process,repo,directory,async close(){
  inspectWorkerJob(job,true);const until=Date.now()+5000;while(inspectWorkerJob(job)>0&&Date.now()<until)await delay(25);
  assert.notEqual(processIdentity(owner.pid),owner.identity);assert.equal(inspectWorkerJob(job),-1);
 }};
 }catch(error){
  inspectWorkerJob(job,true);
  if(process.pid&&spawnedIdentity&&processIdentity(process.pid)===spawnedIdentity)process.kill();
  throw error;
 }
}

test('native handover stops the exact owned tree, drains late input and leaves another repository untouched',async()=>{
 const state=mkdtempSync(join(tmpdir(),'hf-native-handover-')),store=new FactoryStore(join(state,'factory.sqlite'));
 const first=await owned(store,state,'p'),other=await owned(store,state,'q');
 try{
  store.requestSelection(first.project,{commands:{}},true);
  await handoverNativeFrontends(store,state,first.project.id);
  assert.notEqual(processIdentity(first.owner.pid),first.owner.identity);
  assert.notEqual(processIdentity(first.record.childPid),first.record.childIdentity);assert.equal(inspectWorkerJob(first.job),-1);
  const stopped=readFileSync(join(first.repo,'frontend-writes.txt'),'utf8');await delay(100);
  assert.equal(readFileSync(join(first.repo,'frontend-writes.txt'),'utf8'),stopped);
  assert.equal(store.intake(first.intake.id).native!.input!.prompt,'Latest retained human steering.');
  assert.deepEqual(store.nativeFrontends(first.project.id),[]);
  assert.equal(store.intake(first.intake.id).native!.owner,undefined,'Ownership releases only after shutdown and input recovery');
  assert.equal(readFileSync(join(first.repo,'human-notes.txt'),'utf8'),'Unfinished human notes\n');
  assert.equal(processIdentity(other.owner.pid),other.owner.identity);assert.equal(store.intake(other.intake.id).native!.owner!.retiring,undefined);
 }finally{await first.close();await other.close();store.close();}
});

test('a proven pre-input startup failure can hand over, while missing established journal evidence remains unavailable',async()=>{
 const state=mkdtempSync(join(tmpdir(),'hf-native-handover-')),store=new FactoryStore(join(state,'factory.sqlite'));
 const first=await owned(store,state,'p','codex',false);
 try{
  store.requestSelection(first.project,{commands:{}},true);
  await handoverNativeFrontends(store,state,first.project.id);
  assert.equal(inspectWorkerJob(first.job),-1);assert.equal(store.intake(first.intake.id).native!.input,undefined);
  const current=store.intake(first.intake.id);
  store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...first.owner,retiring:true,inputReady:true}}});
  await assert.rejects(handoverNativeFrontends(store,state,first.project.id),/journal.*unavailable/i);
 }finally{await first.close();store.close();}
});

test('Copilot handover retains the original owner process evidence and late journal input after a new goal',async()=>{
 const state=mkdtempSync(join(tmpdir(),'hf-native-handover-')),store=new FactoryStore(join(state,'factory.sqlite'));
 const first=await owned(store,state,'p','copilot'),previous=process.env.COPILOT_HOME;
 try{
  process.env.COPILOT_HOME=join(state,'copilot');
  const before=store.intake(first.intake.id),session=before.native!.session;
  captureNativeInput(store,before.id,'/new goal Assess imports.','prompt-start');
  const captured=store.intake(before.id),next=store.newNativeGoal(captured.id,captured.revision);
  const journal=join(process.env.COPILOT_HOME,'session-state',session);mkdirSync(journal,{recursive:true});
  writeFileSync(join(journal,'events.jsonl'),[
   {id:'prompt-start',type:'user.message',data:{source:'user',content:'/new goal Assess imports.'}},
   {id:'prompt-late',type:'user.message',data:{source:'user',content:'Latest Copilot steering during handover.'}},
  ].map(value=>JSON.stringify(value)).join('\n')+'\n');
  store.requestSelection(first.project,{commands:{}},true);
  await handoverNativeFrontends(store,state,first.project.id);
  assert.equal(store.intake(next.id).native!.input!.prompt,'Latest Copilot steering during handover.');
  assert.notEqual(processIdentity(first.owner.pid),first.owner.identity);assert.equal(inspectWorkerJob(first.job),-1);
 }finally{if(previous===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=previous;await first.close();store.close();}
});

test('native handover refuses an uncontained or mismatched owner without killing its process',async()=>{
 const state=mkdtempSync(join(tmpdir(),'hf-native-handover-')),store=new FactoryStore(join(state,'factory.sqlite'));
 const first=await owned(store,state,'p');
 try{
  store.requestSelection(first.project,{commands:{}},true);let current=store.intake(first.intake.id);
  store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,job:undefined}}});
  await assert.rejects(handoverNativeFrontends(store,state,first.project.id),/containment|contained/i);
  assert.equal(processIdentity(first.owner.pid),first.owner.identity);
  current=store.intake(first.intake.id);
  store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,job:randomUUID()}}});
  await assert.rejects(handoverNativeFrontends(store,state,first.project.id),/ownership|identity/i);
  assert.equal(processIdentity(first.owner.pid),first.owner.identity);
  current=store.intake(first.intake.id);
  store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,job:first.job,identity:undefined as any}}});
  writeFileSync(join(first.directory,'frontend-owner.json'),JSON.stringify({job:first.job,pid:first.owner.pid}));
  await assert.rejects(handoverNativeFrontends(store,state,first.project.id),/identity/i);
  assert.equal(processIdentity(first.owner.pid),first.owner.identity,'Absent matching identity fields are not process ownership');
 }finally{await first.close();store.close();}
});
