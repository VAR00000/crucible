import './require-harness.ts';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FactoryStore } from '../src/store.ts';

test('explicit delegation retains every planned outcome and prerequisite exactly once across restart', () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-plan-')), filename = join(root, 'factory.sqlite');
  let store = new FactoryStore(filename);
  try {
    store.registerProject({ id: 'p', repo: root, target: 'delivery', checks: [] });
    const intake = store.createIntake('p', 'Document the API and a worked client example.');
    const settled = store.updateIntake(intake.id, intake.revision, { pending: false, ready: true,
      notes: 'The example must use the delivered API contract.',
      brief: { outcome: 'Document API usage', acceptance: ['API contract is documented', 'Client example follows that contract'], dependencies: [] },
      plan: [
        { key: 'contract', outcome: 'Document the API contract', acceptance: ['API.md defines total as an integer'], covers: [0], dependencies: [] },
        { key: 'example', outcome: 'Document a working client example', acceptance: ['EXAMPLE.md uses the delivered API contract'], covers: [1], dependencies: ['contract'] },
      ],
    } as Parameters<FactoryStore['updateIntake']>[2]);
    assert.equal(store.list().length, 0, 'Settled planning does not authorize execution');
    store.delegateIntake(intake.id, settled.revision);
    assert.equal(store.list().length, 2, 'Delegation must preserve both independently verifiable outcomes');
    const [contract, example] = store.list();
    assert.equal(contract!.outcome, 'Document the API contract');
    assert.equal(example!.outcome, 'Document a working client example');
    assert.deepEqual(example!.dependencies, [contract!.id]);
    assert.equal(example!.context, settled.notes);
    store.close(); store = new FactoryStore(filename);
    assert.equal(store.delegateIntake(intake.id, settled.revision).id, contract!.id);
    assert.deepEqual(store.list().map(job => job.id), [contract!.id, example!.id]);
    for (const job of store.list()) assert.equal(store.history(job.id)[0]!.details.intake, intake.id);
  } finally { store.close(); }
});

test('a goal control includes unfinished siblings and rejects a stale response after either sibling changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-plan-controls-')), store = new FactoryStore(join(root, 'factory.sqlite'));
  try {
    store.registerProject({ id: 'p', repo: root, target: 'delivery', checks: [] });
    const draft = store.createIntake('p', 'Two documents');
    const settled = store.updateIntake(draft.id, draft.revision, { pending: false, ready: true,
      brief: { outcome: 'Two documents', acceptance: ['First', 'Second'], dependencies: [] },
      plan: [0, 1].map(index => ({ key: String(index), outcome: String(index), acceptance: ['Document'], covers: [index], dependencies: [] })) });
    store.delegateIntake(draft.id, settled.revision);
    const [first, second] = store.list();
    store.requestConversationControl(draft.id, { kind: 'pause' });
    assert.ok(store.list().every(job => job.control?.kind === 'pause'));
    for (const job of store.list()) store.update(job.id, job.revision, 'paused', { phase: 'Paused', control: undefined });
    const pending = store.requestIntakeMessage(draft.id, 'Resume both');
    const invoked = store.updateIntake(draft.id, pending.revision, { invocation: {
      spec: { id: 'conversation', directory: root, cwd: root, executable: 'fixture', args: [] },
      jobRevisions: Object.fromEntries(store.list().map(job => [job.id, job.revision])),
    } });
    assert.throws(() => store.completeJobConversation(draft.id, invoked.revision, { message: 'Resume', notes: '', actions: [
      { job: first!.id, control: { kind: 'resume' } }, { job: 'another-goal', control: { kind: 'cancel' } },
    ] }), /goal/i);
    assert.equal(store.get(first!.id).control, undefined, 'Invalid second action rolls back the first');
    store.requestControl(second!.id, { kind: 'cancel' });
    const finished = store.completeJobConversation(draft.id, invoked.revision, { message: 'Resume', notes: '', action: { kind: 'resume' } });
    assert.match(finished.messages.at(-1)!.content, /newer/i);
    assert.equal(store.get(first!.id).control, undefined);
    assert.equal(store.get(second!.id).control?.kind, 'cancel');
  } finally { store.close(); }
});

test('invalid plans cannot lose acceptance or create partially delegated work', () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-plan-invalid-')), store = new FactoryStore(join(root, 'factory.sqlite'));
  const valid = [
    { key: 'api', outcome: 'API contract', acceptance: ['Integer total'], covers: [0], dependencies: [] },
    { key: 'client', outcome: 'Client example', acceptance: ['Uses API'], covers: [1], dependencies: ['api'] },
  ];
  try {
    store.registerProject({ id: 'p', repo: root, target: 'delivery', checks: [] });
    const cases = [
      [valid[0]!], [],
      [valid[0]!, { ...valid[1]!, key: 'api' }],
      [valid[0]!, { ...valid[1]!, dependencies: ['missing'] }],
      [{ ...valid[0]!, dependencies: ['client'] }, valid[1]!],
      [valid[0]!, { ...valid[1]!, covers: [2] }],
      [valid[0]!, { ...valid[1]!, acceptance: [] }],
    ];
    for (const plan of cases) {
      const draft = store.createIntake('p', 'Document API and client');
      const settled = store.updateIntake(draft.id, draft.revision, { pending: false, ready: true, plan,
        brief: { outcome: 'Document usage', acceptance: ['API documented', 'Client documented'], dependencies: [] } });
      assert.throws(() => store.delegateIntake(draft.id, settled.revision), /plan/i, JSON.stringify(plan));
      assert.equal(store.list().length, 0);
      assert.equal(store.intake(draft.id).job, undefined);
    }
  } finally { store.close(); }
});
