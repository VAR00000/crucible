import './require-harness.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { FactoryStore } from '../src/store.ts';
import { GitDelivery } from '../src/git.ts';
import { HerdrAdapter } from '../src/herdr.ts';


test('dependency replans reject cycles including pending controls and accept an atomic edge reversal', () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-replan-graph-')), store = new FactoryStore(join(root, 'factory.sqlite'));
  store.registerProject({ id: 'p', repo: root, target: 'delivery', checks: [] });
  try {
    const draft = store.createIntake('p', 'Two outcomes');
    const settled = store.updateIntake(draft.id, draft.revision, { pending: false, ready: true,
      brief: { outcome: 'Two outcomes', acceptance: ['A', 'B'], dependencies: [] },
      plan: [{ key: 'a', outcome: 'a', acceptance: ['A'], covers: [0], dependencies: ['b'] },
        { key: 'b', outcome: 'b', acceptance: ['B'], covers: [1], dependencies: [] }] });
    store.delegateIntake(draft.id, settled.revision); const [a, b] = store.list();
    assert.throws(() => store.requestControl(b!.id, { kind: 'amend', outcome: 'b', acceptance: ['B'], dependencies: [a!.id] }), /cycle/i);
    assert.equal(store.get(b!.id).control, undefined);
    const pending = store.requestIntakeMessage(draft.id, 'A supplies B now; reverse their dependency.');
    const invoked = store.updateIntake(draft.id, pending.revision, { invocation: {
      spec: { id: 'replan', cwd: root, directory: root, executable: 'fixture', args: [] },
      jobRevisions: Object.fromEntries(store.list().map(job => [job.id, job.revision])),
    } });
    store.completeJobConversation(draft.id, invoked.revision, { message: 'Reverse prerequisites', notes: 'A now supplies B', actions: [
      { job: b!.id, control: { kind: 'amend', outcome: 'b', acceptance: ['B'], dependencies: [a!.id] } },
      { job: a!.id, control: { kind: 'amend', outcome: 'a', acceptance: ['A'], dependencies: [] } },
    ] });
    assert.throws(() => store.requestControl(a!.id, { kind: 'amend', outcome: 'a', acceptance: ['A'], dependencies: [b!.id] }), /cycle/i);
    assert.deepEqual(store.get(a!.id).control, { kind: 'amend', outcome: 'a', acceptance: ['A'], dependencies: [] });
    assert.deepEqual(store.get(b!.id).control, { kind: 'amend', outcome: 'b', acceptance: ['B'], dependencies: [a!.id] });
    store.requestConversationControl(draft.id, { kind: 'pause' });
    store.requestConversationControl(draft.id, { kind: 'resume' });
    for (const job of store.list()) {
      assert.equal(job.control?.kind, 'amend');
      assert.equal(job.control?.kind === 'amend' && job.control.execution, 'resume', 'Latest execution intent also applies before queued amendments reconcile');
    }
  } finally { store.close(); }
});
