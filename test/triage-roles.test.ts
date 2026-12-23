import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelFamily, parseBackendLayer, resolveBackendConfiguration, triageBindings } from '../src/agents/backend-config.ts';
import { GitDelivery } from '../src/project/git.ts';
// @ts-expect-error The activities are plain JavaScript.
import { observedRulingModel, prepareOrchestratorTriage } from '../src/temporal/triage-activities.mjs';

const global = parseBackendLayer({ version: 1, default: { cli: 'codex', model: testModel.modelId, reasoning: 'medium' },
  roles: { orchestrator: { model: 'gpt-6.2-astra' }, verifier: { model: 'gpt-6.2-astra' } } }, 'global');

test('triage falls back to the orchestrator and ruling review to the verifier; each can be set like any role', () => {
  const plain = resolveBackendConfiguration(global, undefined).configuration!;
  assert.deepEqual(triageBindings(plain), { triage: plain.roles.orchestrator, rulingReview: plain.roles.verifier });
  const project = parseBackendLayer({ roles: { triage: { cli: 'claude', model: 'opus', reasoning: 'high' }, rulingReview: { reasoning: 'high' } } }, 'project');
  const configured = resolveBackendConfiguration(global, project).configuration!;
  assert.deepEqual(triageBindings(configured), { triage: { cli: 'claude', model: 'opus', reasoning: 'high' },
    rulingReview: { cli: 'codex', model: 'gpt-6.2-astra', reasoning: 'high' } }, 'a partial setting refines the role it falls back to');
  assert.throws(() => resolveBackendConfiguration(global, parseBackendLayer({ roles: { triage: { cli: 'claude' } } }, 'project')), /triage \(claude\) no model/);
  assert.throws(() => parseBackendLayer({ roles: { triager: { cli: 'claude' } } }, 'project'), /unsupported field triager/);
});

test('a model family is its provider and model line: versions of one line are one family, different lines are not', () => {
  const codex = (model: string) => modelFamily({ cli: 'codex', model, reasoning: 'medium' });
  assert.equal(codex('gpt-6.2-astra'), codex('gpt-6.3-astra'), 'two versions of the astra line');
  assert.notEqual(codex(testModel.modelId), codex('gpt-6.2-astra'), 'sol and astra are different lines');
  assert.equal(modelFamily({ cli: 'claude', model: 'opus', reasoning: 'high' }), modelFamily({ cli: 'claude', model: 'claude-opus-5-5', reasoning: 'low' }));
  assert.notEqual(modelFamily({ cli: 'claude', model: 'claude-opus-5-5', reasoning: 'high' }), codex('gpt-6.2-astra'));
  assert.notEqual(modelFamily({ cli: 'claude', model: 'sonnet', reasoning: 'high' }), modelFamily({ cli: 'claude', model: 'opus', reasoning: 'high' }));
});

test('a rebound proposer and a reviewer using the same actual model family are not independent',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-ruling-receipts-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const spec={directory:root,id:'proposer',backend:{cli:'claude',model:'claude-haiku-5-5'}};
  const write=(name:string,value:unknown)=>writeFileSync(join(root,name+'.json'),JSON.stringify(value));
  assert.equal(observedRulingModel(spec),undefined,'configuration is not execution evidence');
  write('backend-rebind',{version:1,id:spec.id,backend:{cli:'codex',model:testModel.modelId},executable:'fixture',args:[]});
  write('native-session',{id:spec.id,provider:'codex',session:'session',model:testModel.modelId});
  write('model-selection',{session:'session',modelId:`openai/${testModel.modelId}`});
  assert.equal(observedRulingModel(spec),undefined,'launch and session selection are not evidence of the answering turn');
  const path=join(root,'rollout.jsonl');
  writeFileSync(path,[{type:'session_meta',payload:{id:'session'}},
    {type:'turn_context',payload:{turn_id:'answer',model:`openai/${testModel.modelId}`}}].map(row=>JSON.stringify(row)).join('\n'));
  write('native-checkpoint',{id:spec.id,provider:'codex',session:'session',path});
  write('native-receipts',{thread:'session',turn:'answer'});
  assert.equal(observedRulingModel(spec),modelFamily({cli:'codex',model:'gpt-6.1-sol'}));
  write('native-receipts',{thread:'different-session',turn:'answer'});
  assert.equal(observedRulingModel(spec),undefined,'a receipt from another invocation cannot clear a ruling');
});

test('triage pins the project requirements to the reviewed base',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-ruling-requirements-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=new GitDelivery(),run=(...args:string[])=>git.command(root,...args);
  await run('init','-b','main');
  await run('config','user.name','Fixture');
  await run('config','user.email','fixture@example.invalid');
  mkdirSync(join(root,'docs','adr'),{recursive:true});
  const documents={'ARCHITECTURE.md':'Use the public host only.','CONTEXT.md':'Use decimal totals.',
    'docs/data-contract.md':'Keep credential material out of public text.','docs/adr/001.md':'Use one shared reader.'};
  for(const [name,content] of Object.entries(documents))writeFileSync(join(root,name),content);
  await run('add','.');
  await run('commit','-m','Capture project requirements');
  const base=await run('rev-parse','HEAD');
  writeFileSync(join(root,'ARCHITECTURE.md'),'A draft change to the host rule.');
  const {context}=await prepareOrchestratorTriage({owner:{cwd:root},bounded:true,base,stop:'replan',reason:'The term is undefined.',
    verdicts:[],team:{outcome:'Read the records',acceptance:['Read the date field'],project:{repo:root,architecture:{rules:'./docs/data-contract.md'}}},
    location:{state:join(root,'factory.sqlite'),intake:'fixture',key:'reader'}});
  assert.deepEqual(Object.fromEntries(context.requirements.map((requirement:{source:string;text:string})=>[requirement.source,requirement.text])),documents);
});
