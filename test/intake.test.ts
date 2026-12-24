import './require-harness.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FactoryStore } from '../src/store.ts';
import {assertContinuationScope} from '../src/work/continuation-scope.ts';

test('a file answer continues a delegated intake in an idempotent linked intake', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-intake-continuation-'));
  const store = new FactoryStore(join(directory, 'factory.sqlite'));
  try {
    const project = {id:'p',repo:directory,target:'main',checks:[]};
    const original = store.createIntake('p', 'Build capture and then reporting.', {project,backend:null});
    const parent = store.updateIntake(original.id, original.revision, {pending:false,ready:true,notes:'Capture is agreed.',
      brief:{outcome:'Capture',acceptance:['Reads a signal'],dependencies:[]},
      temporalAdmission:{workflowId:'goal',runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0},
      messages:[...original.messages,{role:'assistant',content:'Capture is starting. Which export format should reporting support?'}]});
    const linked = store.continueIntakePlanning(parent.id, parent.revision, 'Use JSON.', project, null);
    assert.equal(linked.continuationOf,parent.id);
    assert.deepEqual(linked.messages.slice(0,-1),parent.messages);
    assert.equal(linked.messages.at(-1)?.content,'Use JSON.');
    assert.match(linked.notes,/Capture is agreed[\s\S]*already assigned[\s\S]*Capture/);
    assert.equal(linked.temporalAdmission,undefined);
    assert.equal(linked.brief,undefined);
    assert.throws(()=>assertContinuationScope(store,{...linked,brief:parent.brief}),/already assigned/);
    assert.doesNotThrow(()=>assertContinuationScope(store,{...linked,brief:{outcome:'Reporting',acceptance:['Exports JSON'],dependencies:[]}}));
    assert.deepEqual(store.intake(parent.id),parent);
    assert.equal(store.continueIntakePlanning(parent.id,parent.revision,'Use JSON.',project,null).id,linked.id);
  } finally {store.close();rmSync(directory,{recursive:true,force:true});}
});
