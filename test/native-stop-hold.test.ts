import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {processIdentity} from '../src/platform/process-identity.ts';

function open(){
 const root=mkdtempSync(join(tmpdir(),'hf-stop-hold-'));
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 const store=new FactoryStore(join(root,'factory.sqlite')),project={id:'p',repo:root,target:'main',checks:[]};store.registerProject(project);
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
 const intake=store.createNativeIntake(project.id,{session,owner}),file=join(root,'binding.json');
 writeFileSync(file,JSON.stringify({state:root,project:project.id,intake:intake.id,session,...owner,bootstrap:'Load context.'}));
 const factory=openNativeFactory(file);
 factory.capture({sessionId:session,cwd:root,prompt:'Please plan this.'});
 return {root,store,factory,session,id:intake.id};
}

test('the end-of-turn hold gives up after three blocks, keeps the input open and records why',()=>{
 const {root,store,factory,session,id}=open();
 try{
  // A control input never reaches the planning-refusal limit, so only the hold counter can end the loop.
  const first=store.intake(id);
  store.updateIntake(id,first.revision,{native:{...first.native!,input:{...first.native!.input!,kind:'control'}}});
  for(let i=0;i<3;i++)assert.equal((factory.stop('end_turn') as any)?.decision,'block','hold '+(i+1));
  assert.equal(factory.stop('end_turn'),undefined,'the fourth end of turn is allowed');
  assert.equal(factory.stop('end_turn'),undefined,'and stays allowed');
  const intake=store.intake(id);
  assert.ok(!intake.native!.input!.completed,'the unanswered input stays visible');
  assert.equal(intake.native!.input!.stopGaveUp,true);
  assert.equal(intake.lastError,undefined,'a give-up is not a planning error');
  assert.match(readFileSync(join(root,'claude-stop-hook.log'),'utf8'),/3 times without answering/);
  factory.capture({sessionId:session,cwd:root,prompt:'A new steering message.'});
  assert.equal(store.intake(id).native!.input!.stopBlocks,undefined,'new owner input starts a fresh count');
  assert.equal(store.intake(id).native!.input!.stopGaveUp,undefined);
 }finally{factory.close();store.close();}
});

test('a model that answers on the second continuation is unaffected',async()=>{
 const {store,factory,id}=open();
 try{
  assert.equal((factory.stop('end_turn') as any)?.decision,'block');
  assert.equal((factory.stop('end_turn') as any)?.decision,'block');
  const current=store.intake(id);
  store.updateIntake(id,current.revision,{native:{...current.native!,input:{...current.native!.input!,completed:true}}});
  assert.equal(factory.stop('end_turn'),undefined,'a completed input is never held');
  assert.equal(store.intake(id).native!.input!.stopGaveUp,undefined,'no give-up is recorded');
 }finally{factory.close();store.close();}
});
