import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FactoryStore} from '../src/store.ts';
import {captureNativeInput} from '../src/agents/native-journal.ts';

for(const prompt of ['stop everything','STOP EVERYTHING!','please stop everything now','stop all workers','stop all work','/stop'])test(`trusted human control pauses immediately: ${prompt}`,()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-stop-phrase-')),store=new FactoryStore(join(root,'factory.sqlite'));
 try{
  store.registerProject({id:'p',repo:root,target:'main',checks:[]});
  const intake=store.createNativeIntake('p',{session:crypto.randomUUID()});
  const ready=store.updateIntake(intake.id,intake.revision,{ready:true,brief:{outcome:'Document guide',acceptance:['Guide correct'],dependencies:[]}});
  const job=store.delegateIntake(ready.id,ready.revision);
  captureNativeInput(store,intake.id,prompt,'human-stop');
  assert.equal(store.get(job.id).control?.kind,'pause','control must be durable before any model turn');
  assert.equal(store.intake(intake.id).native!.input!.kind,'control');
 }finally{store.close();}
});

for(const prompt of ['do not stop everything','what happens if I say stop everything?','the log says "stop everything"','stop everything and deploy it'])test(`informational or compound text is not a direct control: ${prompt}`,()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-not-stop-')),store=new FactoryStore(join(root,'factory.sqlite'));
 try{
  store.registerProject({id:'p',repo:root,target:'main',checks:[]});
  const intake=store.createNativeIntake('p',{session:crypto.randomUUID()});
  captureNativeInput(store,intake.id,prompt,'human-question');
  assert.equal(store.intake(intake.id).native!.input!.kind,'message');
  assert.equal(store.list().length,0);
 }finally{store.close();}
});
