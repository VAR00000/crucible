import './require-harness.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {testModelPreferences,assertTestPreferences,assertTestModelEvents,assertTestLaunch,installedVersion,configureTestDelegates,testDelegateToolPolicy,assertTestModelTree} from './live/model-policy.ts';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';

test('native worker model audit reads the bound source journal when the invocation stream omits startup',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-native-model-audit-')),directory=join(root,'invocation');mkdirSync(directory);
 const manifest={id:'invocation',cwd:root,nativeCopilot:true,args:['--model','gpt-6-luna','--reasoning-effort','low']};
 const source=join(root,'native-source.jsonl'),checkpoint={id:manifest.id,provider:'copilot',session:manifest.id,cwd:root,path:source};
 const header={type:'session.start',data:{sessionId:manifest.id,selectedModel:'gpt-6-luna',reasoningEffort:'low',context:{cwd:root}}};
 const put=(file:string,value:unknown)=>writeFileSync(join(directory,file),JSON.stringify(value));
 try{
  put('invocation.json',manifest);put('native-checkpoint.json',checkpoint);
  writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.turn_start'})+'\n');
  writeFileSync(source,JSON.stringify(header)+'\n');
  assertTestModelTree(root);
  put('native-checkpoint.json',{...checkpoint,id:'foreign'});
  assert.throws(()=>assertTestModelTree(root),/checkpoint|identity/i);
  put('native-checkpoint.json',checkpoint);
  for(const data of [{...header.data,sessionId:'foreign'},{...header.data,context:{cwd:directory}},
   {...header.data,selectedModel:'gpt-6.1-sol'},{...header.data,reasoningEffort:'max'}]){
   writeFileSync(source,JSON.stringify({...header,data})+'\n');
   assert.throws(()=>assertTestModelTree(root),/identity|workspace|Luna\/Low/i);
  }
  writeFileSync(source,JSON.stringify(header)+'\n{"type":"session.model_change",\n');
  assert.throws(()=>assertTestModelTree(root),/malformed/i);
 }finally{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});}
});

test('installed CLI version excludes sentence punctuation from the SDK directory',()=>{
  assert.equal(installedVersion("GitHub Copilot CLI 1.0.105.\nRun 'copilot update' to check for updates."),'1.0.105');
  assert.equal(installedVersion('unrecognized executable'),undefined);
});

test('inference fixtures isolate every role to Luna Low',()=>{
  const preferences=testModelPreferences();
  for(const role of ['orchestrator','developer','verifier'] as const)
    assert.deepEqual(preferences[role],{modelId:'gpt-6-luna',reasoningEffort:'low'});
  preferences.developer!.reasoningEffort='max';
  assert.equal(testModelPreferences().developer!.reasoningEffort,'low');
});

test('retained inference fixtures cannot resume with inherited or historical role preferences',()=>{
  assertTestPreferences(testModelPreferences());
  assert.throws(()=>assertTestPreferences(undefined),/Luna\/Low/);
  const legacy=testModelPreferences();legacy.verifier!.reasoningEffort='none';
  assert.throws(()=>assertTestPreferences(legacy),/Luna\/Low/);
  assert.equal(legacy.verifier!.reasoningEffort,'none','Checking a historical fixture must not rewrite it');
});

test('inference proof rejects missing, inherited and downgraded runtime selections',()=>{
  assert.throws(()=>assertTestLaunch(['--model','gpt-6-luna']),/Luna\/Low/);
  assert.throws(()=>assertTestLaunch(['--model','gpt-6-luna','--reasoning-effort','max']),/Luna\/Low/);
  assertTestLaunch(['--model','gpt-6-luna','--reasoning-effort','low']);
  assert.throws(()=>assertTestModelEvents([]),/session evidence/);
  for(const effort of ['none','max',undefined])assert.throws(()=>assertTestModelEvents([
    {type:'session.start',data:{selectedModel:'gpt-6-luna',reasoningEffort:effort}}
  ]),/Luna\/Low/);
  assertTestModelEvents([{type:'session.start',data:{selectedModel:'gpt-6-luna',reasoningEffort:'low'}}]);
  assert.throws(()=>assertTestModelEvents([
    {type:'session.start',data:{selectedModel:'gpt-6-luna',reasoningEffort:'low'}},
    {type:'session.model_change',data:{newModel:'gpt-6.1-sol',reasoningEffort:'medium'}}
  ]),/Luna\/Low/);
});

test('native delegate model evidence is required independently of its parent',()=>{
  const parent={type:'session.start',data:{selectedModel:'gpt-6-luna',reasoningEffort:'low'}};
  const child={type:'subagent.started',agentId:'child'};
  assert.throws(()=>assertTestModelEvents([parent,child]),/Missing resolved native delegate/);
  for(const effort of ['none','max',undefined])assert.throws(()=>assertTestModelEvents([
    parent,child,{type:'subagent.configured',agentId:'child',data:{model:'gpt-6-luna',reasoningEffort:effort}}
  ]),/Luna\/Low/);
  assertTestModelEvents([parent,child,{type:'subagent.configured',agentId:'child',data:{model:'gpt-6-luna',reasoningEffort:'low'}}]);
});

test('delegate setup requires discovery and verifies a session-local override before dispatch',async()=>{
  const original={agents:{explore:{model:'other',effortLevel:'max',autoInvoke:false}},contextManagementTools:true};
  let current=structuredClone(original),updates=0;
  const session={rpc:{agent:{list:async()=>({agents:[{id:'builtin:explore',name:'explore'}]})},tools:{
    getBuiltinDescriptors:async()=>({tools:[]}),
    getSubagentSettings:async()=>({subagents:current}),
    updateSubagentSettings:async({subagents}:any)=>{updates++;current=subagents;},
  }}};
  assert.deepEqual(await configureTestDelegates(session),['builtin:explore','explore']);
  assert.equal(updates,1);assert.equal(current.contextManagementTools,true);
  assert.deepEqual(current.agents.explore,{model:'gpt-6-luna',effortLevel:'low',modelPolicy:'required',autoInvoke:false});
  assert.equal(original.agents.explore.model,'other');
  session.rpc.agent.list=async()=>({agents:[]});
  await assert.rejects(configureTestDelegates(session),/discovery is empty/);
  assert.equal(updates,1);
});

test('delegate setup uses native task types before built-in agent listing is populated',async()=>{
  let current:any=null;
  const session={rpc:{agent:{list:async()=>({agents:[]})},tools:{
    getBuiltinDescriptors:async()=>({tools:[{name:'task',inputSchema:{properties:{agent_type:{enum:['general-purpose','research']}}}}]}),
    getSubagentSettings:async()=>({subagents:current}),
    updateSubagentSettings:async({subagents}:any)=>{current=subagents;},
  }}};
  assert.deepEqual(await configureTestDelegates(session),['general-purpose','research']);
  assert.equal(current.agents.research.effortLevel,'low');
  current=null;session.rpc.tools.updateSubagentSettings=async()=>{};
  await assert.rejects(configureTestDelegates(session),/did not retain/);
});

test('model-driven tasks get explicit settings before dispatch and configuration failures deny dispatch',async()=>{
  let current:any=null,updates=0;
  const session={rpc:{agent:{list:async()=>({agents:[]})},tools:{
    getBuiltinDescriptors:async()=>({tools:[{name:'task',inputSchema:{properties:{agent_type:{enum:['general-purpose']}}}}]}),
    getSubagentSettings:async()=>({subagents:current}),
    updateSubagentSettings:async({subagents}:any)=>{updates++;current=subagents;},
  }}};
  assert.equal(await testDelegateToolPolicy(session,{toolName:'powershell',toolArgs:{}}),undefined);
  assert.equal(updates,0);
  const args={agent_type:'general-purpose',model:'other',reasoning_effort:'max',prompt:'Preserve this task',mode:'background'};
  assert.deepEqual(await testDelegateToolPolicy(session,{toolName:'task',toolArgs:args}),
    {modifiedArgs:{...args,model:'gpt-6-luna',reasoning_effort:'low'}});
  assert.equal(args.model,'other');assert.equal(updates,1);
  assert.equal((await testDelegateToolPolicy(session,{toolName:'task',toolArgs:{agent_type:'unknown'}}))?.permissionDecision,'deny');
  session.rpc.tools.updateSubagentSettings=async()=>{throw Error('unavailable');};
  assert.equal((await testDelegateToolPolicy(session,{toolName:'task',toolArgs:args}))?.permissionDecision,'deny');
});
