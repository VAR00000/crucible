import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {copilotCommand,copilotIntakeCommand} from '../src/agents/copilot.ts';
import type {BackendConfiguration} from '../src/agents/backend-config.ts';

function fixture(backendConfiguration?:BackendConfiguration){
  const root=mkdtempSync(join(tmpdir(),'hf-model-')),store=new FactoryStore(join(root,'factory.sqlite'));
  const project={id:'p',repo:root,target:'delivery',checks:[]};store.registerProject(project);
  const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
  const backend=backendConfiguration?.roles.orchestrator;
  const intake=store.createNativeIntake('p',{session,owner,backend}),binding=join(root,'binding.json');
  writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,backend,backendConfiguration,bootstrap:'Load context.'}));
  let selected={modelId:testModel.modelId,reasoningEffort:'none'};
  const api={getCurrent:async()=>({...selected}),list:async()=>({list:[
    {id:testModel.modelId,capabilities:{supports:{reasoning_effort:['none','medium','max']}}},
    {id:'gpt-6.1-sol',capabilities:{supports:{reasoning_effort:['low','medium','high']}}},
  ]}),switchTo:async(selection:any)=>{selected={...selection};return {...selected};}};
  const factory=openNativeFactory(binding,()=>api);
  factory.capture({sessionId:session,cwd:root,prompt:'Use Sol with medium reasoning for this conversation.'});
  const call=async(args:any)=>{
    const tool=factory.tools.find(t=>t.name==='factory-model');assert.ok(tool,'The orchestrator needs a native model-setting command');
    return tool.handler(args);
  };
  return {store,factory,project,intake,binding,api,call,selected:()=>selected,close:()=>{factory.close();store.close();}};
}

test('global backend tuples stay authoritative while conversation model changes remain temporary',async()=>{
 for(const cli of ['codex','copilot'] as const){
  const configuration:BackendConfiguration={version:1,roles:{
   orchestrator:{cli,model:testModel.modelId,reasoning:'medium'},
   developer:{cli:'codex',model:'gpt-6.1-sol',reasoning:'high'},
   verifier:{cli:'copilot',model:testModel.modelId,reasoning:'max'}
  }};
  const f=fixture(configuration);try{
   f.store.setModelPreference('p','orchestrator',{modelId:'legacy-project-model',reasoningEffort:'invalid'});
   const before=f.store.project('p'),turn=f.store.intake(f.intake.id).native!.input!.id;
   const info=JSON.parse((await f.call({})).textResultForLlm);
   assert.deepEqual(info.roles.developer,{cli:'codex',modelId:'gpt-6.1-sol',reasoningEffort:'high'});
   assert.deepEqual(info.roles.orchestrator,{cli,modelId:testModel.modelId,reasoningEffort:'medium'});
   for(const args of [{scope:'developer',model:'gpt-6.1-sol',reasoning:'medium'},{scope:'orchestrator',reset:true}]){
    const response=await f.call({turn,...args});assert.equal(response.resultType,'failure');
    assert.match(response.textResultForLlm,/global.*config/i);
   }
   assert.equal((await f.call({turn,model:'gpt-6.1-sol',reasoning:'medium'})).resultType,'success');
   const response=await f.call({turn,reset:true});assert.equal(response.resultType,'success',response.textResultForLlm);
   assert.deepEqual(f.selected(),{modelId:testModel.modelId,reasoningEffort:'medium'});
   assert.deepEqual(f.store.project('p'),before,'Global mode must not rewrite legacy preferences');
  }finally{f.close();}
 }
});

test('a captured request can change the current model and reasoning together without changing the goal',async()=>{
  const f=fixture();try{
    const before=f.store.intake(f.intake.id),turn=before.native!.input!.id;
    const response=await f.call({turn,scope:'session',model:'gpt-6.1-sol',reasoning:'medium'});
    assert.equal(response.resultType,'success',response.textResultForLlm);
    assert.deepEqual(f.selected(),{modelId:'gpt-6.1-sol',reasoningEffort:'medium'});
    assert.deepEqual(f.store.intake(f.intake.id),before,'Changing settings must not amend or consume the goal conversation');
    assert.deepEqual(f.store.list(),[]);
    const invalid=await f.call({turn,scope:'session',reasoning:'none'});
    assert.equal(invalid.resultType,'failure');assert.match(invalid.textResultForLlm,/supported|supports/i);
    assert.deepEqual(f.selected(),{modelId:'gpt-6.1-sol',reasoningEffort:'medium'});
  }finally{f.close();}
});

test('requested role choices persist across startup and affect subsequent launches without restarting work',async()=>{
  const f=fixture(),model=process.env.HERDR_FACTORY_MODEL,reasoning=process.env.HERDR_FACTORY_REASONING_EFFORT;
  process.env.HERDR_FACTORY_MODEL=testModel.modelId;process.env.HERDR_FACTORY_REASONING_EFFORT='none';
  try{
    f.factory.capture({sessionId:f.store.intake(f.intake.id).native!.session,cwd:f.project.repo,prompt:'Use Sol with high reasoning for developers and background coordination.'});
    const turn=f.store.intake(f.intake.id).native!.input!.id;
    const queued=f.store.accept({project:'p',outcome:'Retain running work',acceptance:['No restart'],dependencies:[]});
    const job=f.store.update(queued.id,queued.revision,'running-fixture',{phase:'Working',workspace:{path:f.project.repo,branch:'factory/fixture',base:'base'},invocation:{kind:'developer',spec:{id:'existing-writer',cwd:f.project.repo,directory:f.project.repo,executable:process.execPath,args:[]}}});
    const result=await f.call({turn,scope:'developer',model:'gpt-6.1-sol',reasoning:'high'});
    assert.equal(result.resultType,'success',result.textResultForLlm);
    assert.equal((await f.call({turn,scope:'orchestrator',model:'gpt-6.1-sol',reasoning:'medium'})).resultType,'success');
    f.store.registerProject(f.project); // Ordinary startup must preserve the saved conversational choice.
    const reopened=new FactoryStore(join(f.project.repo,'factory.sqlite'));
    try{
      const project=reopened.project('p'),selection=(args:string[])=>[args[args.indexOf('--model')+1],args[args.indexOf('--reasoning-effort')+1]];
      assert.deepEqual(selection(copilotCommand('developer',job,project).args),['gpt-6.1-sol','high']);
      assert.deepEqual(selection(copilotIntakeCommand(reopened.intake(f.intake.id),project).args),['gpt-6.1-sol','medium']);
      assert.deepEqual(selection(copilotCommand('verifier',job,project).args),[testModel.modelId,'none']);
      assert.deepEqual(reopened.get(job.id),job);assert.deepEqual(f.selected(),{modelId:testModel.modelId,reasoningEffort:'none'});
      assert.equal((await f.call({turn,scope:'developer',reset:true})).resultType,'success');
      assert.deepEqual(selection(copilotCommand('developer',job,reopened.project('p')).args),[testModel.modelId,'none']);
    }finally{reopened.close();}
  }finally{
    if(model===undefined)delete process.env.HERDR_FACTORY_MODEL;else process.env.HERDR_FACTORY_MODEL=model;
    if(reasoning===undefined)delete process.env.HERDR_FACTORY_REASONING_EFFORT;else process.env.HERDR_FACTORY_REASONING_EFFORT=reasoning;
    f.close();
  }
});

test('model inspection is read-only and stale or bootstrap requests cannot change settings',async()=>{
  const f=fixture();try{
    const turn=f.store.intake(f.intake.id).native!.input!.id;
    const info=await f.call({list:true});assert.equal(info.resultType,'success');
    assert.deepEqual(JSON.parse(info.textResultForLlm).available[1].reasoning,['low','medium','high']);
    assert.equal((await f.call({turn:'invented',scope:'session',model:'gpt-6.1-sol'})).resultType,'failure');
    const listing=f.api.list;
    f.api.list=async()=>{
      f.factory.capture({sessionId:f.store.intake(f.intake.id).native!.session,cwd:f.project.repo,prompt:'Keep the current model instead.'});
      return listing();
    };
    assert.equal((await f.call({turn,scope:'session',model:'gpt-6.1-sol'})).resultType,'failure');
    assert.deepEqual(f.selected(),{modelId:testModel.modelId,reasoningEffort:'none'});
    const current=f.store.intake(f.intake.id);
    f.store.updateIntake(current.id,current.revision,{native:{...current.native!,input:{...current.native!.input!,kind:'bootstrap',completed:true}}});
    assert.equal((await f.call({turn:current.native!.input!.id,scope:'developer',reset:true})).resultType,'failure');
  }finally{f.close();}
});

test('a model-only request selects compatible reasoning instead of carrying an incompatible level',async()=>{
  const f=fixture();try{
    const turn=f.store.intake(f.intake.id).native!.input!.id;
    assert.equal((await f.call({turn,model:'gpt-6.1-sol'})).resultType,'success');
    assert.deepEqual(f.selected(),{modelId:'gpt-6.1-sol',reasoningEffort:'medium'});
  }finally{f.close();}
});

test('a runtime that declines a model change cannot produce a false success',async()=>{
  const f=fixture();try{
    f.api.switchTo=async()=>({...f.selected(),status:'declined'});
    const result=await f.call({turn:f.store.intake(f.intake.id).native!.input!.id,model:'gpt-6.1-sol',reasoning:'medium'});
    assert.equal(result.resultType,'failure');assert.match(result.textResultForLlm,/not appl|declin/i);
    assert.deepEqual(f.selected(),{modelId:testModel.modelId,reasoningEffort:'none'});
  }finally{f.close();}
});
