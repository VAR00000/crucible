import './require-harness.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadProject } from '../src/project/project.ts';
import { resolveOwnerTimeoutHours } from '../src/agents/backend-config.ts';

const load = (extra: Record<string, unknown>) => {
  const root = mkdtempSync(join(tmpdir(), 'hf-autonomy-')), file = join(root, 'crucible.json');
  writeFileSync(file, JSON.stringify({ id: 'p', repo: '.', target: 'main', checks: [{ name: 'unit', executable: 'node', args: ['-v'] }], ...extra }));
  return loadProject(file);
};

test('the removed autonomy and triage.autoApply settings load as before or name their removal (#970)', () => {
  // A leftover autonomy loads unchanged and has no effect; start grants approved before #970 hashed it.
  for (const autonomy of ['ask', 'conservative']) assert.equal(load({ autonomy }).autonomy, autonomy);
  assert.deepEqual(load({ triage: { autoApply: false, narrowingRounds: 3 } }).triage, { narrowingRounds: 3 });
  assert.throws(() => load({ triage: { autoApply: true } }), /triage.autoApply was removed/);
});

test('parallelism is auto or explicit positive caps', () => {
  assert.equal(load({ parallelism: 'auto' }).parallelism, 'auto');
  assert.deepEqual(load({ parallelism: { maxParallelTickets: 1, maxLocalJobs: 1 } }).parallelism, { maxParallelTickets: 1, maxLocalJobs: 1 });
  for (const bad of ['fast', { maxParallelTickets: 0 }, { tickets: 2 }, [2]])
    assert.throws(() => load({ parallelism: bad }), /parallelism must be "auto"/);
});

test('owner holds default to seven days and the project file overrides the global setting', () => {
  const project = load({ holds: { ownerTimeoutHours: 2 } });
  assert.equal(project.holds?.ownerTimeoutHours, 2);
  const localAppData = mkdtempSync(join(tmpdir(), 'hf-hold-config-'));
  assert.equal(resolveOwnerTimeoutHours(localAppData), 168);
  const home = join(localAppData, 'crucible');
  mkdirSync(home);
  writeFileSync(join(home, 'config.json'), '{"version":1,"holds":{"ownerTimeoutHours":48}}');
  assert.equal(resolveOwnerTimeoutHours(localAppData), 48);
  assert.equal(resolveOwnerTimeoutHours(localAppData, project.holds), 2);
});
