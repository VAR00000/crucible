import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FactoryStore} from '../src/store.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {processIdentity} from '../src/platform/process-identity.ts';

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-followup-goal-')),store=new FactoryStore(join(root,'factory.sqlite'));
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:crypto.randomUUID()},session=crypto.randomUUID();
 const intake=store.createNativeIntake('p',{session,owner});
 const ready=store.updateIntake(intake.id,intake.revision,{ready:true,brief:{outcome:'Old implementation',acceptance:['Old acceptance'],dependencies:[]}});
 const job=store.delegateIntake(ready.id,ready.revision),binding=join(root,'binding.json');
 writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Bootstrap'}));
 const factory=openNativeFactory(binding);
 return {root,store,intake,job,binding,factory,session,tool:factory.tools.find(tool=>tool.name==='factory-new_goal')!};
}

test('a captured follow-up work request can replace a cancelled goal without a keyword',async()=>{
 const f=fixture();
 try{
  f.store.update(f.job.id,f.job.revision,'cancelled',{phase:'Cancelled'});
  f.factory.capture({sessionId:f.session,cwd:f.root,prompt:'Resolve the branch conflicts and create a comprehensive replacement PR without reviewers.'});
  const result=await f.tool.handler({});assert.equal(result.resultType,'success',result.textResultForLlm);
  const binding=JSON.parse(readFileSync(f.binding,'utf8')),created=f.store.intake(binding.intake);
  assert.notEqual(created.id,f.intake.id);assert.equal(f.store.get(f.job.id).phase,'Cancelled');
  assert.equal(created.job,undefined);assert.equal(created.ready,false,'a new intake alone does not start execution');
  assert.equal((await f.tool.handler({})).resultType,'failure','the same request cannot create repeated intakes');
 }finally{f.factory.close();f.store.close();}
});

test('ordinary active-goal steering cannot silently fork or resume the existing assignment',async()=>{
 const f=fixture();
 try{
  f.store.update(f.job.id,f.job.revision,'paused',{phase:'Paused'});
  f.factory.capture({sessionId:f.session,cwd:f.root,prompt:'Explain the current blocker.'});
  assert.equal((await f.tool.handler({authorized:true})).resultType,'failure');
  assert.equal(f.store.intakes().length,1);assert.equal(f.store.get(f.job.id).phase,'Paused');
 }finally{f.factory.close();f.store.close();}
});

test('a natural explicit separate-task request preserves a paused earlier job',async()=>{
 const f=fixture();
 try{
  f.store.update(f.job.id,f.job.revision,'paused',{phase:'Paused'});
  f.factory.capture({sessionId:f.session,cwd:f.root,prompt:'Please start a separate task to review the export contract.'});
  const result=await f.tool.handler({});assert.equal(result.resultType,'success',result.textResultForLlm);
  assert.equal(f.store.get(f.job.id).phase,'Paused');assert.equal(f.store.list().length,1);
 }finally{f.factory.close();f.store.close();}
});
