import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FactoryStore} from '../src/store.ts';
import type {BackendSelection,CliBackend} from '../src/agents/backend-config.ts';

function selection(cli:CliBackend,model='native-model'):BackendSelection{
 const binding={cli,model,reasoning:'low'};
 return {configuration:{version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}},
  commands:{[cli]:{executable:`qualified-${cli}.exe`,args:[]}}};
}

test('requested and effective startup selections survive SQLite reopen and a same-project model change',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-backend-selection-')),file=join(root,'factory.sqlite');
 let store=new FactoryStore(file);
 const project={id:'p',repo:root,target:'main',checks:[]},initial=selection('codex');
 try{
  const requested=store.requestSelection(project,initial);
  assert.deepEqual(requested.requestedBackend,initial);assert.equal(requested.backend,undefined);
  store.close();store=new FactoryStore(file);
  assert.deepEqual(store.selection(),requested);
  store.completeSelection(requested.revision,project.id);
  const effective=store.selection();assert.deepEqual(effective.backend,initial);assert.equal(effective.requestedBackend,undefined);
  assert.deepEqual(store.requestSelection(project,initial),effective,'Identical startup is not a new cutover');
  const changed=selection('codex','different-native-model');
  const pending=store.requestSelection(project,changed);
  assert.equal(pending.requested,project.id);assert.deepEqual(pending.backend,initial);assert.deepEqual(pending.requestedBackend,changed);
  assert.deepEqual(store.requestSelection(project).requestedBackend,changed,'Ordinary selection cannot erase a pending startup');
  store.close();store=new FactoryStore(file);
  store.completeSelection(store.selection().revision,project.id);assert.deepEqual(store.selection().backend,changed);
  const legacy=store.requestSelection(project,{commands:{}});
  store.completeSelection(legacy.revision,project.id);
  assert.deepEqual(store.selection().backend,{commands:{}},'Removing global config explicitly restores legacy selection');
 }finally{store.close();}
});
