import './require-harness.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FactoryStore } from '../src/store.ts';
import { GitDelivery } from '../src/git.ts';
import { HerdrAdapter } from '../src/herdr.ts';

import { setTimeout } from 'node:timers/promises';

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
    assert.throws(()=>store.assertContinuationScope({...linked,brief:parent.brief}),/already assigned/);
    assert.doesNotThrow(()=>store.assertContinuationScope({...linked,brief:{outcome:'Reporting',acceptance:['Exports JSON'],dependencies:[]}}));
    assert.deepEqual(store.intake(parent.id),parent);
    assert.equal(store.continueIntakePlanning(parent.id,parent.revision,'Use JSON.',project,null).id,linked.id);
  } finally {store.close();rmSync(directory,{recursive:true,force:true});}
});

test('settled intake survives restart without executing, and explicit delegation accepts its exact revision once', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-intake-'));
  const filename = join(directory, 'factory.sqlite');
  let store = new FactoryStore(filename);
  try {
    store.registerProject({ id: 'p', repo: directory, target: 'delivery', checks: [] });
    const draft = store.createIntake('p', 'Document the export format. Let us settle the details first.');
    assert.throws(() => store.delegateIntake(draft.id, draft.revision), /settled/i);
    const settled = store.updateIntake(draft.id, draft.revision, {
      pending: false, ready: true,
      messages: [...draft.messages, { role: 'assistant', content: 'The format is JSON; examples preserve integer totals.' }],
      brief: { outcome: 'Document the JSON export format', acceptance: ['README contains a valid JSON example with an integer total'], dependencies: [] },
      notes: 'Export means serializing an invoice total. Preserve existing numeric behavior. Scope: documentation only.',
    });
    assert.deepEqual(store.list(), [], 'Shared understanding is not delegation');
    store.close(); store = new FactoryStore(filename);
    assert.deepEqual(store.intake(draft.id), settled);
    const revised = store.requestIntakeMessage(draft.id, 'Use total 42 in the example.');
    assert.throws(() => store.delegateIntake(draft.id, settled.revision), /Stale/);
    assert.throws(() => store.delegateIntake(draft.id, revised.revision), /settled/i);
    const final = store.updateIntake(draft.id, revised.revision, { pending: false, ready: true,
      brief: { ...settled.brief!, acceptance: ['README contains a valid JSON example with total 42'] } });
    const accepted = store.delegateIntake(draft.id, final.revision);
    store.close(); store = new FactoryStore(filename);
    assert.equal(store.delegateIntake(draft.id, final.revision).id, accepted.id, 'Lost delegation response cannot create a second job');
    assert.equal(store.list().length, 1);
    assert.equal(accepted.phase, 'Queued');
    assert.deepEqual(accepted.acceptance, ['README contains a valid JSON example with total 42']);
    assert.equal(accepted.context, settled.notes);
    assert.equal(store.intake(draft.id).job, accepted.id);
    assert.equal(store.history(accepted.id)[0]?.details.intake, draft.id);
    const followup = store.requestIntakeMessage(draft.id, 'A new goal');
    assert.equal(followup.pending, true);
    assert.equal(store.list().length, 1, 'A follow-up cannot itself delegate another job');
    assert.throws(() => store.updateIntake(draft.id, followup.revision, { ready: true, brief: settled.brief }), /delegated/i);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
