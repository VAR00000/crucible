import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-backend-native-')),repo=join(root,'repo');mkdirSync(repo);
 execFileSync('git',['init','-b','main'],{cwd:repo,windowsHide:true,stdio:'ignore'});
 const store=new FactoryStore(join(root,'factory.sqlite')),project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
 const backend={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
 const intake=store.createNativeIntake(project.id,{session,owner,backend}),binding=join(root,'binding.json');
 writeFileSync(binding,JSON.stringify({state:root,project:project.id,intake:intake.id,session,...owner,backend,bootstrap:'Load factory context.'}));
 const factory=openNativeFactory(binding);
 return {root,repo,store,intake,binding,session,factory,close:()=>{factory.close();store.close();}};
}

test('a Codex frontend never imports human intent from a Copilot journal with the same opaque session ID',async()=>{
 const f=fixture(),previous=process.env.COPILOT_HOME;
 try{
  process.env.COPILOT_HOME=join(f.root,'copilot');
  const directory=join(process.env.COPILOT_HOME,'session-state',f.session);mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'events.jsonl'),JSON.stringify({id:randomUUID(),type:'user.message',data:{source:'user',content:'cancel'}})+'\n');
  f.factory.capture({sessionId:f.session,cwd:f.repo,prompt:'Explain the current status.'});
  const before=f.store.intake(f.intake.id);
  const tool=f.factory.tools.find(tool=>tool.name==='factory-context')!;
  const result=await tool.handler({});assert.equal(result.resultType,'success');
  assert.deepEqual(f.store.intake(f.intake.id),before,'Foreign-provider journal must not create a captured turn or controls');
 }finally{if(previous===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=previous;f.close();}
});

test('an old provider binding is fenced even when its session, process and owner token still match',async()=>{
 const f=fixture();try{
  const original=f.factory.binding();
  writeFileSync(f.binding,JSON.stringify({...original,backend:{cli:'copilot',model:testModel.modelId,reasoning:'low'}}));
  const result=await f.factory.tools.find(tool=>tool.name==='factory-context')!.handler({});
  assert.equal(result.resultType,'failure');assert.match(result.textResultForLlm,/backend|provider/i);
 }finally{f.close();}
});
