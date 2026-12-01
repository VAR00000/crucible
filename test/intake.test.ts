import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FactoryStore } from '../src/store.ts';
import { GitDelivery } from '../src/git.ts';
import { HerdrAdapter } from '../src/herdr.ts';

import { setTimeout } from 'node:timers/promises';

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
