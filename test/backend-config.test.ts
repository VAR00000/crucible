import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {parseBackendLayer,projectBackendLayer,readBackendConfiguration,resolveBackendConfiguration} from '../src/agents/backend-config.ts';

test('global configuration preserves a saved model and applies complete role overrides',()=>{
 const localAppData=mkdtempSync(join(tmpdir(),'hf-backends-'));
 mkdirSync(join(localAppData,'herdr-factory'));
 const file=join(localAppData,'herdr-factory','config.json'),configuredModel='gpt-6-luna';
 const contents=JSON.stringify({
  version:1,default:{cli:'copilot',model:configuredModel,reasoning:'low'},
  roles:{developer:{cli:'codex',model:'codex-test-model',reasoning:'medium'}}
 });
 writeFileSync(file,contents);
 const config=readBackendConfiguration(localAppData);
 assert.deepEqual(config?.roles,{
  orchestrator:{cli:'copilot',model:configuredModel,reasoning:'low'},
  developer:{cli:'codex',model:'codex-test-model',reasoning:'medium'},
  verifier:{cli:'copilot',model:configuredModel,reasoning:'low'}
 });
 assert.equal(readFileSync(file,'utf8'),contents);
});

test('missing global configuration preserves legacy startup while malformed and partial selections fail',()=>{
 const localAppData=mkdtempSync(join(tmpdir(),'hf-backends-'));
 assert.equal(readBackendConfiguration(localAppData),undefined);
 mkdirSync(join(localAppData,'herdr-factory'));
 const file=join(localAppData,'herdr-factory','config.json');
 const valid={version:1,default:{cli:'copilot',model:testModel.modelId,reasoning:'low'}};
 for(const value of [null,[],{}, {...valid,version:2}, {...valid,default:{cli:'other',model:'m',reasoning:'low'}},
  {...valid,roles:{developer:{cli:'codex',model:'m'}}}, {...valid,roles:{develper:valid.default}},
  {...valid,roles:null}, {...valid,default:{...valid.default,model:' '}},
  {...valid,default:{...valid.default,reasoning:'low\n'}}, {...valid,backend:'codex'}]){
  writeFileSync(file,JSON.stringify(value));
  assert.throws(()=>readBackendConfiguration(localAppData),/backend configuration/i,JSON.stringify(value));
 }
 writeFileSync(file,'{broken');
 assert.throws(()=>readBackendConfiguration(localAppData),/backend configuration/i);
});

test('claude is a selectable role backend with its own model and effort',()=>{
 const localAppData=mkdtempSync(join(tmpdir(),'hf-backends-'));
 mkdirSync(join(localAppData,'herdr-factory'));
 writeFileSync(join(localAppData,'herdr-factory','config.json'),JSON.stringify({
  version:1,default:{cli:'copilot',model:testModel.modelId,reasoning:'low'},
  roles:{developer:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'},verifier:{cli:'claude',model:'claude-sonnet-5-5',reasoning:'high'}}
 }));
 const config=readBackendConfiguration(localAppData);
 assert.deepEqual(config?.roles.developer,{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'});
 assert.deepEqual(config?.roles.verifier,{cli:'claude',model:'claude-sonnet-5-5',reasoning:'high'});
});

test('project backend settings win over global ones per role and per field, most specific first',()=>{
 const global=parseBackendLayer({version:1,default:{cli:'claude',model:'claude-opus-5-5',reasoning:'high'},
  roles:{verifier:{cli:'codex',model:'gpt-6',reasoning:'medium'},orchestrator:{reasoning:'low'}}},'global');
 const project=parseBackendLayer({default:{model:'claude-sonnet-5-5',reasoning:'medium'},roles:{developer:{reasoning:'low'}}},'project');
 const {configuration,sources}=resolveBackendConfiguration(global,project);
 assert.deepEqual(configuration?.roles,{
  orchestrator:{cli:'claude',model:'claude-sonnet-5-5',reasoning:'medium'},
  developer:{cli:'claude',model:'claude-sonnet-5-5',reasoning:'low'},
  // The global verifier override names codex, so the project's claude model does not apply to it.
  verifier:{cli:'codex',model:'gpt-6',reasoning:'medium'}
 });
 assert.deepEqual(sources?.developer,{cli:'global default',model:'project default',reasoning:'project role'});
 assert.deepEqual(sources?.orchestrator,{cli:'global default',model:'project default',reasoning:'project default'});
 assert.deepEqual(sources?.verifier,{cli:'global role',model:'global role',reasoning:'global role'});
});

test('a project can select every role without any global configuration, and incomplete results fail',()=>{
 const project=parseBackendLayer({default:{cli:'copilot',model:testModel.modelId,reasoning:'low'},roles:{verifier:{cli:'claude',model:'claude-sonnet-5-5',reasoning:'medium'}}},'project');
 const {configuration}=resolveBackendConfiguration(undefined,project);
 assert.equal(configuration?.roles.developer.cli,'copilot');assert.equal(configuration?.roles.verifier.cli,'claude');
 assert.equal(resolveBackendConfiguration(undefined,undefined).configuration,undefined,'no configuration keeps the built-in default');
 const switched=parseBackendLayer({roles:{developer:{cli:'claude'}}},'project');
 assert.throws(()=>resolveBackendConfiguration(parseBackendLayer({version:1,default:{cli:'copilot',model:testModel.modelId,reasoning:'low'}},'global'),switched),/developer.*model/);
 assert.throws(()=>parseBackendLayer({default:{cli:'other'}},'project'),/cli must be/);
 assert.throws(()=>parseBackendLayer({version:1,default:{cli:'copilot',model:'m',reasoning:'low'}},'project'),/unsupported field version/);
});

test('the project config file carries the backend section',()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-project-backend-')),file=join(directory,'project.json');
 writeFileSync(file,JSON.stringify({id:'p',repo:'.',target:'main',checks:[{name:'t',executable:'node',args:['--test']}],
  backend:{default:{cli:'claude',model:'claude-sonnet-5-5',reasoning:'medium'}}}));
 assert.deepEqual(projectBackendLayer(file)?.default,{cli:'claude',model:'claude-sonnet-5-5',reasoning:'medium'});
 writeFileSync(file,JSON.stringify({id:'p',repo:'.',target:'main'}));
 assert.equal(projectBackendLayer(file),undefined);
});

test('config reports decision role bindings and their fallbacks',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-backend-report-')),file=join(root,'project.json');
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const report=()=>JSON.parse(execFileSync(process.execPath,[resolve('src/cli.ts'),'config',file],
  {encoding:'utf8',windowsHide:true,env:{...process.env,LOCALAPPDATA:root}})).roles;
 const project={id:'p',repo:'.',target:'main'};
 const fallback={triage:'falls back to orchestrator',rulingReview:'falls back to verifier'};
 writeFileSync(file,JSON.stringify(project));
 const plain=report();
 assert.deepEqual({triage:plain.triage,rulingReview:plain.rulingReview},fallback);
 const backend={default:{cli:'codex',model:testModel.modelId,reasoning:'low'}};
 const triage={cli:'claude',model:'opus',reasoning:'high'};
 writeFileSync(file,JSON.stringify({...project,backend:{...backend,roles:{triage}}}));
 const configured=report();
 assert.deepEqual(configured.triage,{...triage,from:{cli:'project role',model:'project role',reasoning:'project role'}});
 assert.equal(configured.rulingReview,fallback.rulingReview);
 writeFileSync(file,JSON.stringify({...project,backend:{...backend,roles:{rulingReview:{reasoning:'high'}}}}));
 const reviewed=report();
 assert.equal(reviewed.triage,fallback.triage);
 assert.deepEqual(reviewed.rulingReview,{...backend.default,reasoning:'high',
  from:{cli:'project default',model:'project default',reasoning:'project role'}});
});
