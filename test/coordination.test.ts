import './require-harness.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { FactoryStore } from '../src/store.ts';
import { GitDelivery } from '../src/git.ts';
import { HerdrAdapter } from '../src/herdr.ts';


test('internal coordination cannot cancel work or resume an explicitly paused sibling', () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-coordinate-controls-')), store = new FactoryStore(join(root, 'factory.sqlite'));
  store.registerProject({ id: 'p', repo: root, target: 'delivery', checks: [] });
  try {
    const draft = store.createIntake('p', 'Two outcomes');
    const settled = store.updateIntake(draft.id, draft.revision, { pending: false, ready: true,
      brief: { outcome: 'Two outcomes', acceptance: ['A', 'B'], dependencies: [] },
      plan: [0, 1].map(index => ({ key: String(index), outcome: String(index), acceptance: ['Document'], covers: [index], dependencies: [] })) });
    const first = store.delegateIntake(draft.id, settled.revision), second = store.list()[1]!;
    store.update(second.id, second.revision, 'paused', { phase: 'Paused' });
    const author = store.update(first.id, first.revision, 'author-started', { phase: 'Working', invocation: { kind: 'developer',
      spec: { id: 'author', cwd: root, directory: root, executable: 'fixture', args: [] } } });
    store.requestCoordination(first.id, author.revision, { reason: 'The other outcome owns the shared contract', evidence: ['Current assignments'] });
    const pending = store.intake(draft.id), invoked = store.updateIntake(draft.id, pending.revision, { invocation: {
      spec: { id: 'coordination', cwd: root, directory: root, executable: 'fixture', args: [] },
      jobRevisions: Object.fromEntries(store.list().map(job => [job.id, job.revision])),
    } });
    const amendment = { kind: 'amend' as const, outcome: first.outcome, acceptance: first.acceptance, dependencies: [second.id] };
    for (const control of [{ kind: 'cancel' as const }, { ...amendment, execution: 'resume' as const }]) {
      assert.throws(() => store.completeJobConversation(draft.id, invoked.revision, { message: 'Coordinate', notes: 'Preserve scope', actions: [
        { job: first.id, control: amendment }, { job: second.id, control },
      ] }), /explicit execution controls/i);
      assert.equal(store.get(first.id).control, undefined);
      assert.equal(store.get(second.id).phase, 'Paused');
    }
    store.completeJobConversation(draft.id, invoked.revision, { message: 'Wait for the paused prerequisite', notes: 'Dependency recorded; explicit pause retained',
      actions: [{ job: first.id, control: amendment }] });
    assert.equal(store.get(second.id).phase, 'Paused');
    assert.deepEqual(store.get(first.id).dependencies, [second.id]);
  } finally { store.close(); }
});
