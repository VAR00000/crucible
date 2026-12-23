import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {restrictTestCatalog,verifyNativeTestPolicy,guardNativeTestLaunch,guardNativeTestInvocation} from './live/codex-test-policy.ts';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {assertConfiguredModelFreeCommand} from './live/codex-python-delivery-policy.ts';

test('isolated test catalog excludes other models, higher effort and cache account metadata',()=>{
 const cache={identity:{account:'must never leave the cache'},models:[
  {slug:'gpt-6.1-sol',supported_reasoning_levels:[{effort:'low'}]},
  {slug:testModel.modelId,default_reasoning_level:'medium',supported_reasoning_levels:[
   {effort:'low',description:'Fast'},{effort:'medium',description:'More reasoning'}],base_instructions:'Native instructions',multi_agent_version:'v2'},
 ]};
 const before=JSON.stringify(cache),catalog=restrictTestCatalog(cache);
 assert.deepEqual(catalog,{models:[{slug:testModel.modelId,default_reasoning_level:'low',supported_reasoning_levels:[
  {effort:'low',description:'Fast'}],base_instructions:'Native instructions',multi_agent_version:'v2'}]});
 assert.equal(JSON.stringify(cache),before,'Do not modify the user cache');
});

test('a workspace-only custom role blocks dispatch at the actual launch boundary, including resumed invocations',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-test-policy-')),catalog=join(root,'catalog.json');writeFileSync(catalog,'native catalog');
 const policy={catalog,sha256:createHash('sha256').update('native catalog').digest('hex')};
 let launched=false,checked='';
 const invocation={id:'owner',directory:root,cwd:join(root,'state/work/owner'),executable:'node',args:[],backend:{cli:'codex',model:testModel.modelId,reasoning:'low'},
  backendCommand:{executable:'codex.exe',args:['-c',`agents.default_subagent_model="${testModel.modelId}"`,'-c','agents.default_subagent_reasoning_effort="low"','-c','model_catalog_json='+JSON.stringify(catalog)]}} as const;
 const probe=async(cwd:string)=>{
  checked=cwd;
  await verifyNativeTestPolicy({async request<T>():Promise<T>{return {config:{model_catalog_json:catalog,agents:{default_subagent_model:testModel.modelId,default_subagent_reasoning_effort:'low',
   ...(cwd===invocation.cwd?{reviewer:{config_file:'workspace-only.toml'}}:{})}}} as T;}},cwd,catalog);
 };
 await assert.rejects(guardNativeTestLaunch({...invocation,args:[],backendCommand:{...invocation.backendCommand,args:[...invocation.backendCommand.args]}},policy,probe,async()=>{launched=true;}),/custom native agent role/i);
 assert.equal(checked,invocation.cwd);assert.equal(launched,false);
});

test('test preflight rejects a native role file that can override child models after catalog validation',async()=>{
 const connection={async request<T>(method:string):Promise<T>{
  return (method==='model/list'?{data:[{model:testModel.modelId,defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}]}],nextCursor:null}
   :{config:{model_catalog_json:'catalog.json',agents:{default_subagent_model:testModel.modelId,default_subagent_reasoning_effort:'low',
    reviewer:{config_file:'personal-reviewer.toml'}}}}) as T;
 }};
 await assert.rejects(verifyNativeTestPolicy(connection,'repo','catalog.json'),/custom native agent role.*reviewer/i);
});

test('single-turn preflight requires native delegation to be disabled',async()=>{
 const connection={async request<T>(method:string):Promise<T>{
  return (method==='model/list'?{data:[{model:testModel.modelId,supportedReasoningEfforts:[{reasoningEffort:'low'}]}]}
   :{config:{model_catalog_json:'catalog.json',agents:{default_subagent_model:testModel.modelId,default_subagent_reasoning_effort:'low'},
    features:{multi_agent:true}}}) as T;
 }};
 await verifyNativeTestPolicy(connection,'repo','catalog.json');
 await assert.rejects(verifyNativeTestPolicy(connection,'repo','catalog.json',true),/native continuation must disable delegation/);
});

test('an unbound model worker cannot bypass the guard as a deterministic command',async()=>{
 let launched=false;
 await assert.rejects(guardNativeTestInvocation({id:'owner',directory:'dir',cwd:'repo',executable:'copilot.exe',args:[],nativeCopilot:true},
  {catalog:'unused',sha256:'unused'},async()=>{},async()=>{launched=true;}),/model.*binding/i);
 assert.equal(launched,false);
});

test('a configured model-free check is admitted through the guarded invocation wrapper without model preflight',async()=>{
 let probes=0,authorized=0;
 const executable=process.execPath,args=['--version'];
 const result=await guardNativeTestInvocation({id:'check',directory:'dir',cwd:'repo',executable,args},
  {catalog:'unused',sha256:'unused'},async()=>{probes++;},async()=>{
   const checked=await promisify(execFile)(executable,args,{windowsHide:true});return checked.stdout.trim();
  },()=>{authorized++;assertConfiguredModelFreeCommand({executable,args},{executable:process.execPath,args:['--version']});});
 assert.match(result,/^v\d+/);assert.equal(probes,0);assert.equal(authorized,1);
});

for(const cache of [{}, {models:[]}, {models:[{slug:testModel.modelId}]},
 {models:[{slug:testModel.modelId,supported_reasoning_levels:[{effort:'high'}]}]},
 {models:[{slug:testModel.modelId},{slug:testModel.modelId}]}])test('unavailable or ambiguous native metadata cannot prepare a test catalog',()=>{
 assert.throws(()=>restrictTestCatalog(cache),/unavailable|exactly one|explicitly support low/);
});

for(const fault of ['none','catalog-path','model-default','effort-default','extra-model','higher-effort','next-page'])test(`effective native test policy: ${fault}`,async()=>{
 const config={model_catalog_json:fault==='catalog-path'?'other.json':'catalog.json',agents:{
  default_subagent_model:fault==='model-default'?'gpt-6.1-sol':testModel.modelId,default_subagent_reasoning_effort:fault==='effort-default'?'high':'low'}};
 const catalog={data:[{model:testModel.modelId,supportedReasoningEfforts:[{reasoningEffort:'low'},
  ...(fault==='higher-effort'?[{reasoningEffort:'high'}]:[])]},...(fault==='extra-model'?[{model:'gpt-6.1-sol',supportedReasoningEfforts:[]}]:[])],
  nextCursor:fault==='next-page'?'more':null};
 const connection={async request<T>(method:string):Promise<T>{return (method==='config/read'?{config}:catalog) as T;}};
 if(fault==='none')await verifyNativeTestPolicy(connection,'repo','catalog.json');
 else await assert.rejects(verifyNativeTestPolicy(connection,'repo','catalog.json'));
});
