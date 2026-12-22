import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {codexReceiptForProvider,createCodexExecutionBinding,assertCodexExecutionBinding,assertConfiguredModelFreeCommand,assertFixtureSourceBinding} from './live/codex-python-delivery-policy.ts';

test('Copilot fixture setup does not read or require a Codex receipt',()=>{
 let reads=0;
 assert.equal(codexReceiptForProvider('copilot',()=>{reads++;throw Error('receipt missing');}),undefined);
 assert.equal(reads,0);
});

test('Codex launch binding rejects changed selected and invoked executables or arguments',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-delivery-binding-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const executable=join(root,'codex.exe'),catalog=join(root,'catalog.json');
 writeFileSync(executable,'qualified codex bytes');writeFileSync(catalog,'qualified test model at low effort catalog');
 const sha256=createHash('sha256').update('qualified codex bytes').digest('hex');
 const receipt={executable,version:'codex-cli 0.166.0',expectedSha256:sha256,observedSha256:sha256};
 const args=['-c',`agents.default_subagent_model="${testModel.modelId}"`,'-c','agents.default_subagent_reasoning_effort="low"','-c','model_catalog_json='+JSON.stringify(resolve(catalog))];
 const binding=createCodexExecutionBinding(receipt,executable,args);
 const selected={executable,args:[...args]},invocation={executable,args:[...args],backend:{cli:'codex'},backendCommand:{executable,args:[...args]}};
 assert.equal(assertCodexExecutionBinding(binding,selected,invocation),true);
 for(const changed of [
  {...selected,executable:process.execPath},
  {...selected,args:[...args,'--yolo']},
 ])assert.throws(()=>assertCodexExecutionBinding(binding,changed,invocation),/executable|arguments/i);
 for(const changed of [
  {...invocation,executable:process.execPath},
  {...invocation,args:[...args,'--yolo']},
  {...invocation,backendCommand:{executable:process.execPath,args:[...args]}},
  {...invocation,backendCommand:{executable,args:[...args,'--yolo']}},
 ])assert.throws(()=>assertCodexExecutionBinding(binding,selected,changed),/executable|arguments/i);
 writeFileSync(executable,'replacement codex bytes');
 assert.throws(()=>assertCodexExecutionBinding(binding,selected,invocation),/bytes changed/i);
});

test('a configured model-free check is permitted while an unbound agent remains rejected',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-model-free-command-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const executable=process.execPath,args=['--version'];
 const binding={executable,sha256:createHash('sha256').update(readFileSync(executable)).digest('hex'),version:'codex-cli 0.166.0',args:['codex-only']};
 const selected={executable:binding.executable,args:binding.args};
 const modelFree={executable,args};
 assert.equal(assertCodexExecutionBinding(binding,selected,modelFree,()=>assertConfiguredModelFreeCommand(modelFree,{executable,args})),true);
 assert.throws(()=>assertCodexExecutionBinding(binding,selected,{...modelFree,agent:{role:'developer'}},
  ()=>assertConfiguredModelFreeCommand({...modelFree,agent:{role:'developer'}},{executable,args})),/unbound agent/i);
 assert.throws(()=>assertConfiguredModelFreeCommand({...modelFree,args:['--help']},{executable,args}),/arguments differ/i);
});

test('fresh provider profiles bind the actual Factory store, job workspace, candidate, base and policy',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-provider-source-binding-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const store=join(root,'factory.sqlite');writeFileSync(store,'factory store identity');
 const source={store,job:'job-1',project:'herdr',repository:root,workspace:root,branch:'factory/job-1',candidate:'a'.repeat(40),base:'b'.repeat(40),policy:'c'.repeat(64),target:'main',targetCommit:'d'.repeat(40)};
 assert.equal(assertFixtureSourceBinding(source,{...source,store:resolve(store),repository:resolve(root),workspace:resolve(root)}),true);
 for(const change of [
  {candidate:'d'.repeat(40)},{base:'e'.repeat(40)},{policy:'f'.repeat(64)},{job:'job-2'},{project:'other'},
 ])assert.throws(()=>assertFixtureSourceBinding(source,{...source,...change}),/source/i);
});
