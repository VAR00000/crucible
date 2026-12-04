import './require-harness.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { acquireSourceSlot, releaseSourceSlot, type SourceSlot } from '../experiments/temporal/source-slots.mjs';
import { readParallelism, ticketAdmission } from '../src/machine-probe.ts';
import { GB } from '../src/parallelism.ts';
import { goalView, type GoalFacts } from '../src/dashboard-model.ts';

test('the machine limit queues a ready ticket in order and records why; a released slot admits the next', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-machine-slots-')), repo = join(root, 'repo');
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore', windowsHide: true });
  const project = { id: 'p', repo, target: 'main', checks: [] };
  const machine = { cores: 2, totalMemory: 8 * GB, freeMemory: 4 * GB, cpu: 0.2, at: Date.now() };
  const decisions: number[] = [];
  const admission = (granted: SourceSlot[], queued: number) => {
    const decided = ticketAdmission('auto', { tickets: granted.length, agents: granted.length, local: 0 }, queued, { state: root, project: 'p' }, machine);
    decisions.push(decided.limit);
    return decided.limit;
  };
  const acquire = (owner: string) => acquireSourceSlot(project, undefined, owner, admission,
    { execution: { workflowId: owner, runId: owner, address: '127.0.0.1:7233', namespace: 'default' }, isLive: async () => true });
  assert.equal(await acquire('a'), true);
  assert.equal(await acquire('b'), false, 'two cores run one ticket at a time');
  assert.equal(await acquire('c'), false);
  const record = readParallelism(root, 'p')!;
  assert.equal(record.queued, 2);
  assert.match(record.line, /^Parallelism auto: 1 agent, 0 checks running · 2 queued \(CPU 20%\)$/);
  assert.match(record.limits.reason, /^auto; 2 cores/);
  assert.equal(await acquire('c'), false, 'the queue keeps its order');
  await releaseSourceSlot(project, undefined, 'a');
  assert.equal(await acquire('b'), true);
  assert.ok(decisions.every(limit => limit === 1));
});

test('a ticket held by the machine limit says so instead of "Waiting to start"', () => {
  const facts: GoalFacts = { id: 'g', project: 'p', projectName: 'p', title: 'Two fixes', target: 'main', pending: false, noWork: false, turns: [], tickets: [],
    admitted: true, status: 'RUNNING', startedAt: new Date().toISOString(),
    outcomes: [{ key: 'a', title: 'First', dependencies: [], events: [{ stage: 'Working', directory: 'a/developer', at: new Date().toISOString() }], started: true, repairs: [] },
      { key: 'b', title: 'Second', dependencies: [], events: [], repairs: [], queued: 'machine limit' }] };
  assert.equal(goalView(facts).outcomes[1]!.step, 'Queued: machine limit');
});
