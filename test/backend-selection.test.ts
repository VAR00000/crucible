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
  // Another command opens a request for another project between the two steps: this one starts over by itself (#150).
  const other={...project,id:'other'},request=store.requestSelection.bind(store);
  let between=1;
  store.requestSelection=((...args:Parameters<typeof request>)=>{const mine=request(...args);if(between-->0){const theirs=request(other,initial);store.completeSelection(theirs.revision,other.id);}return mine;}) as typeof request;
  store.select(project,initial);
  assert.deepEqual([store.selection().active,store.selection().requested,store.selection().backend],[project.id,undefined,initial]);
  between=Infinity;
  assert.throws(()=>store.select(project,changed),/Another request came in at the same moment.*Try again/);
  store.requestSelection=request;
  store.select(project,changed);
  const legacy=store.requestSelection(project,{commands:{}});
  store.completeSelection(legacy.revision,project.id);
  assert.deepEqual(store.selection().backend,{commands:{}},'Removing global config explicitly restores legacy selection');
 }finally{store.close();}
});
