import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {nativeModelArgs} from '../src/agents/native-model.ts';
import {retainedNativeModel,nativeModelPlugin} from '../src/agents/native-worker-model.ts';
import {execFileSync} from 'node:child_process';

test('restoring the observed model replaces launch defaults without changing assignment arguments',()=>{
  assert.deepEqual(nativeModelArgs(['--model','old','--reasoning-effort=none','--add-dir','workspace','--yolo'],{modelId:'chosen',reasoningEffort:'medium'}),
    ['--add-dir','workspace','--yolo','--model','chosen','--reasoning-effort','medium']);
  assert.deepEqual(nativeModelArgs(['--model=old','--reasoning-effort','high','--no-ask-user'],{modelId:'default-effort'}),
    ['--no-ask-user','--model','default-effort']);
});

test('retained model evidence belongs to the exact native session and exposes observation failure',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-native-model-')),file=join(root,'model-selection.json');
  assert.equal(retainedNativeModel(root,'owned'),undefined);
  writeFileSync(file,JSON.stringify({session:'owned',modelId:'chosen',reasoningEffort:'medium'}));
  assert.deepEqual(retainedNativeModel(root,'owned'),{modelId:'chosen',reasoningEffort:'medium'});
  assert.throws(()=>retainedNativeModel(root,'another'),/identity/);
  writeFileSync(join(root,'model-selection-error.json'),JSON.stringify({session:'owned',error:'session disconnected'}));
  assert.throws(()=>retainedNativeModel(root,'owned'),/unavailable/);
  rmSync(join(root,'model-selection-error.json'));
  writeFileSync(file,JSON.stringify({session:'owned',modelId:'chosen',reasoningEffort:123}));
  assert.throws(()=>retainedNativeModel(root,'owned'),/settings/);
});

test('generated Copilot observer acknowledges unchanged settings only from a read begun after the request',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-copilot-model-receipt-')),sdk=join(root,'node_modules/@github/copilot-sdk');
  mkdirSync(sdk,{recursive:true});
  writeFileSync(join(sdk,'package.json'),JSON.stringify({type:'module',exports:{'./extension':'./extension.mjs'}}));
  const snapshot=join(root,'model-selection.json'),request=join(root,'model-observation-request.json');
  writeFileSync(join(sdk,'extension.mjs'),`
    import assert from 'node:assert/strict';import {writeFileSync,readFileSync} from 'node:fs';
    export async function joinSession(){let calls=0;return {sessionId:'owned',rpc:{model:{async getCurrent(){
      calls++;
      if(calls===1)writeFileSync(${JSON.stringify(request)},JSON.stringify({session:'owned',request:'fresh-startup'}));
      if(calls===2)assert.equal(JSON.parse(readFileSync(${JSON.stringify(snapshot)},'utf8')).request,undefined);
      if(calls===3){assert.equal(JSON.parse(readFileSync(${JSON.stringify(snapshot)},'utf8')).request,'fresh-startup');process.exit(0);}
      return {modelId:'${testModel.modelId}',reasoningEffort:'low'};
    }}}};}
  `);
  const plugin=nativeModelPlugin(root,'owned');
  execFileSync(process.execPath,[join(plugin,'com.github.copilot/extensions/model-observer/extension.mjs')],{windowsHide:true,timeout:5000,stdio:'pipe'});
  assert.deepEqual(retainedNativeModel(root,'owned','fresh-startup'),{modelId:testModel.modelId,reasoningEffort:'low'});
  assert.equal(JSON.parse(readFileSync(snapshot,'utf8')).request,'fresh-startup');
});
