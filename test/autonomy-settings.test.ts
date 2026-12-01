import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadProject } from '../src/project.ts';

const load = (extra: Record<string, unknown>) => {
  const root = mkdtempSync(join(tmpdir(), 'hf-autonomy-')), file = join(root, 'crucible.json');
  writeFileSync(file, JSON.stringify({ id: 'p', repo: '.', target: 'main', checks: [{ name: 'unit', executable: 'node', args: ['-v'] }], ...extra }));
  return loadProject(file);
};

test('autonomy defaults to conservative handling and accepts ask; anything else is rejected', () => {
  assert.equal(load({}).autonomy, undefined, 'absent means the conservative default');
  assert.equal(load({ autonomy: 'ask' }).autonomy, 'ask');
  assert.equal(load({ autonomy: 'conservative' }).autonomy, 'conservative');
  assert.throws(() => load({ autonomy: 'always' }), /autonomy must be "ask" or "conservative"/);
});

test('parallelism is auto or explicit positive caps', () => {
  assert.equal(load({ parallelism: 'auto' }).parallelism, 'auto');
  assert.deepEqual(load({ parallelism: { maxParallelTickets: 1, maxLocalJobs: 1 } }).parallelism, { maxParallelTickets: 1, maxLocalJobs: 1 });
  for (const bad of ['fast', { maxParallelTickets: 0 }, { tickets: 2 }, [2]])
    assert.throws(() => load({ parallelism: bad }), /parallelism must be "auto"/);
});
