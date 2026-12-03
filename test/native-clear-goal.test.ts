import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FactoryStore} from '../src/store.ts';
import {openNativeFactory} from '../src/native-tools.ts';
import {processIdentity} from '../src/process-identity.ts';
import {GitDelivery} from '../src/git.ts';
import {HerdrAdapter} from '../src/herdr.ts';

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-clear-goal-')),database=join(root,'factory.sqlite'),store=new FactoryStore(database);
 store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:crypto.randomUUID()},session=crypto.randomUUID();
 const intake=store.createNativeIntake('p',{session,owner});
 const ready=store.updateIntake(intake.id,intake.revision,{ready:true,brief:{outcome:'Old goal',acceptance:['Old acceptance'],dependencies:[]}});
 const job=store.delegateIntake(ready.id,ready.revision),binding=join(root,'binding.json');
 writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Bootstrap'}));
 const factory=openNativeFactory(binding);
 const clear=async()=>{
  const tool=factory.tools.find(tool=>tool.name==='factory-clear_goal');assert.ok(tool,'Factory needs a real clear-current-goal operation');
  const current=factory.context().intake;return tool.handler({turn:current.native!.input!.id,revision:current.revision});
 };
 return {root,database,store,intake,job,binding,factory,session,clear,capture:(prompt:string)=>factory.capture({sessionId:session,cwd:root,prompt})};
}

test('clear current goal creates a blank current conversation while retaining cancelled history',async()=>{
 const f=fixture();
 try{
  f.store.update(f.job.id,f.job.revision,'cancelled',{phase:'Cancelled'});f.capture('clear that current goal.');
  const result=await f.clear();assert.equal(result.resultType,'success',result.textResultForLlm);
  const id=JSON.parse(readFileSync(f.binding,'utf8')).intake,current=f.store.intake(id);
  assert.notEqual(id,f.intake.id);assert.equal(current.job,undefined);assert.equal(current.brief,undefined);assert.equal(current.pending,false);
  assert.equal(f.store.get(f.job.id).phase,'Cancelled');assert.equal(f.store.intake(f.intake.id).brief!.outcome,'Old goal');
  assert.equal((await f.clear()).resultType,'success');assert.equal(f.store.intakes().length,2,'repeated clear is idempotent');
  const reopened=new FactoryStore(f.database);
  try{assert.equal(reopened.intakes('p').at(-1)!.id,id);assert.equal(reopened.goalStatus(id).total,0);}finally{reopened.close();}
 }finally{f.factory.close();f.store.close();}
});

test('status or withdrawn clear intent cannot detach a goal',async()=>{
 const f=fixture();
 try{
  f.capture('What is the status?');assert.equal((await f.clear()).resultType,'failure');
  f.capture('Clear the current goal.');const current=f.store.intake(f.intake.id);
  f.store.updateIntake(current.id,current.revision,{messages:[{role:'user',content:'Clear the current goal.'}]});
  f.capture('Keep the current goal.');assert.equal((await f.clear()).resultType,'failure');
  assert.equal(f.store.intakes().length,1);assert.equal(f.store.get(f.job.id).control,undefined);
 }finally{f.factory.close();f.store.close();}
});

test('a consumed clear request cannot pause a new job in the blank conversation',async()=>{
 const f=fixture();
 try{
  f.store.update(f.job.id,f.job.revision,'cancelled',{phase:'Cancelled'});f.capture('Clear the current goal.');await f.clear();
  f.capture('Implement a new guide.');let current=f.factory.context().intake;
  current=f.store.updateIntake(current.id,current.revision,{pending:false,ready:true,brief:{outcome:'New guide',acceptance:['New acceptance'],dependencies:[]}});
  const job=f.store.delegateIntake(current.id,current.revision);
  assert.equal((await f.clear()).resultType,'failure');assert.equal(f.store.get(job.id).control,undefined);
 }finally{f.factory.close();f.store.close();}
});

test('clearing preserves a newer follow-up request and earlier paused work',async()=>{
 const f=fixture();
 try{
  f.store.update(f.job.id,f.job.revision,'paused',{phase:'Paused'});f.capture('Clear the current goal.');
  const first=f.store.intake(f.intake.id);f.store.updateIntake(first.id,first.revision,{messages:[...first.messages,{role:'user',content:'Clear the current goal.'}]});
  f.capture('Once done, create the PR without reviewers.');
  const result=await f.clear();assert.equal(result.resultType,'success',result.textResultForLlm);
  const current=f.factory.context().intake;
  assert.equal(current.native!.input!.prompt,'Once done, create the PR without reviewers.');assert.equal(current.native!.input!.completed,false);
  assert.equal(f.store.get(f.job.id).phase,'Paused');assert.equal(current.job,undefined);
 }finally{f.factory.close();f.store.close();}
});
