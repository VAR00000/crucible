import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {registerHooks} from 'node:module';
import * as preflight from '../src/agents/backend-preflight.ts';
import {validateBackendModels,validateBackendStartup,validateCodexStartup,assertQualifiedBackendVersion,type BackendCatalog} from '../src/agents/backend-preflight.ts';
import type {BackendConfiguration} from '../src/agents/backend-config.ts';
import {claudeCatalogFrom} from '../src/agents/claude-catalog.ts';

test('startup accepts untested versions but rejects missing, foreign or blocked cwd hook evidence',()=>{
 const binding={cli:'codex',model:'m',reasoning:'low'} as const;
 const configuration:BackendConfiguration={version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}};
 const catalog:BackendCatalog={cli:'codex',version:'0.166.0',authenticated:true,models:[{id:'m',enabled:true,reasoning:['low']}],
  startup:{cwd:process.cwd(),hookReviews:0,hookErrors:0,factoryBridgeEnabled:true,...{factoryBridgeMissingTools:[]}}};
 validateBackendStartup(configuration,[catalog],process.cwd());
 validateBackendStartup(configuration,[{...catalog,version:'0.167.0'}],process.cwd());
 for(const invalid of [
  {...catalog,startup:undefined},
  {...catalog,startup:{cwd:'C:/missing-foreign-factory-cwd',hookReviews:0,hookErrors:0}},
  {...catalog,startup:{...catalog.startup!,hookReviews:1}},
  {...catalog,startup:{...catalog.startup!,hookErrors:1}},
  {...catalog,startup:{...catalog.startup!,factoryBridgeEnabled:undefined}},
  {...catalog,startup:{...catalog.startup!,...{factoryBridgeMissingTools:['factory-answer']}}},
 ])assert.throws(()=>validateBackendStartup(configuration,[invalid],process.cwd()),/qualified|hook|scope|bridge/i);
});

test('a disabled required Codex foreground bridge rejects startup rather than broadening native policy',()=>{
 const binding={cli:'codex',model:'m',reasoning:'low'} as const;
 const configuration:BackendConfiguration={version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}};
 const catalog:BackendCatalog={cli:'codex',version:'0.166.0',authenticated:true,models:[{id:'m',enabled:true,reasoning:['low']}],
  startup:{cwd:process.cwd(),hookReviews:0,hookErrors:0,...{factoryBridgeEnabled:false}}};
 assert.throws(()=>validateBackendStartup(configuration,[catalog],process.cwd()),/factory.*bridge.*disabled/i);
 assert.doesNotThrow(()=>validateCodexStartup(catalog,process.cwd(),false));
 assert.throws(()=>validateCodexStartup({...catalog,startup:{...catalog.startup!,hookReviews:1}},process.cwd(),false),/provider review/);
});

test('preflight rejects unsupported provider-specific model and effort without substituting a choice',()=>{
 const configuration:BackendConfiguration={version:1,roles:{
  orchestrator:{cli:'copilot',model:'copilot-model',reasoning:'low'},
  developer:{cli:'codex',model:'codex-model',reasoning:'low'},
  verifier:{cli:'copilot',model:'copilot-model',reasoning:'low'}
 }};
 const catalogs:BackendCatalog[]=[
  {cli:'copilot',version:'1.0.105',authenticated:true,models:[{id:'copilot-model',reasoning:['low','max'],enabled:true}]},
  {cli:'codex',version:'0.166.0',authenticated:true,models:[{id:'codex-model',reasoning:['low','medium'],enabled:true}]}
 ];
 assert.doesNotThrow(()=>validateBackendModels(configuration,catalogs));
 for(const selection of [
  {cli:'codex',model:'copilot-model',reasoning:'low'},
  {cli:'codex',model:'codex-model',reasoning:'none'},
  {cli:'codex',model:'codex-model',reasoning:'max'}
 ] as const){
  assert.throws(()=>validateBackendModels({...configuration,roles:{...configuration.roles,developer:selection}},catalogs),/developer.*(model|reasoning)/i);
 }
});

test('unauthenticated, missing or ambiguous provider catalogs cannot pass preflight',()=>{
 const choice={cli:'codex',model:'test-model',reasoning:'low'} as const;
 const configuration:BackendConfiguration={version:1,roles:{orchestrator:choice,developer:choice,verifier:choice}};
 const catalog:BackendCatalog={cli:'codex',version:'0.166.0',authenticated:true,
  models:[{id:'test-model',reasoning:['low'],enabled:true}]};
 for(const catalogs of [[],[{...catalog,authenticated:false}],[catalog,catalog],
  [{...catalog,version:''}],[{...catalog,models:[{...catalog.models[0]!,enabled:false}]}]]){
  assert.throws(()=>validateBackendModels(configuration,catalogs),/orchestrator.*(catalog|authenticat|version|unavailable)/i);
 }
});

test('startup prints no version notice while acceptance fixtures can still require an exact qualification pin',()=>{
 assert.equal('backendVersionWarning' in preflight,false);
 assert.throws(()=>assertQualifiedBackendVersion('codex','0.167.0'),/not been qualified/);
});

const codexBinding={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
const decisionConfiguration:BackendConfiguration={version:1,roles:{
 orchestrator:codexBinding,developer:codexBinding,verifier:codexBinding,
 triage:{cli:'claude',model:'opus',reasoning:'high'},rulingReview:{cli:'claude',model:'sonnet',reasoning:'low'}
}};
const codexCatalog:BackendCatalog={cli:'codex',version:'0.166.0',authenticated:true,
 models:[{id:codexBinding.model,reasoning:['low'],enabled:true}]};
const claudeCatalog=claudeCatalogFrom('2.1.354 (Claude Code)','{"loggedIn":true}');

test('model inspection discovers a provider used only by decision roles and inspects it once',async()=>{
 const inspection=new URL('../src/agents/backend-model-inspection.ts',import.meta.url).href;
 const catalogs=`const catalogs=${JSON.stringify({codex:codexCatalog,claude:claudeCatalog})};
  const seen=new Set();
  function inspect(cli,command) {
   if(seen.has(cli)||command.executable!==cli+'.exe')throw Error('Unexpected inspection '+cli);
   seen.add(cli);return catalogs[cli];
  }
  export const inspectCodexCatalog=command=>inspect('codex',command);
  export const inspectClaudeCatalog=command=>inspect('claude',command);`;
 const fixtures:Record<string,string>={'./cli-runtime.ts':`export const findCliExecutable=cli=>cli+'.exe';`,
  './codex-catalog.ts':catalogs,'./claude-catalog.ts':catalogs};
 const hooks=registerHooks({resolve(specifier,context,nextResolve){
  const fixture=context.parentURL===inspection?fixtures['./'+specifier.slice(specifier.lastIndexOf('/')+1)]:undefined;
  return nextResolve(fixture?'data:text/javascript,'+encodeURIComponent(fixture):specifier,context);
 }});
 try{
  const {inspectBackendModels}=await import('../src/agents/backend-model-inspection.ts');
  const observed=await inspectBackendModels(decisionConfiguration,'unused');
  assert.deepEqual(observed,{catalogs:[codexCatalog,claudeCatalog],executables:{codex:'codex.exe',claude:'claude.exe'}});
 }finally{hooks.deregister();}
});

test('decision role models and reasoning are validated against their provider catalog',()=>{
 const catalogs=[codexCatalog,claudeCatalog];
 validateBackendModels(decisionConfiguration,catalogs);
 const roles=decisionConfiguration.roles;
 assert.throws(()=>validateBackendModels({...decisionConfiguration,roles:{...roles,triage:{...roles.triage!,model:'unknown'}}},catalogs),
  /triage: claude model unknown is unavailable.*accepted model ids:.*claude-opus-5-6.*claude-opus-5-5.*claude-sonnet-5-6.*opus.*sonnet/i);
 assert.throws(()=>validateBackendModels({...decisionConfiguration,roles:{...roles,rulingReview:{...roles.rulingReview!,reasoning:'extreme'}}},catalogs),
  /rulingReview: claude model sonnet does not support reasoning extreme/);
});
