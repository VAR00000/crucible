import './require-harness.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { asyncLocalStorage, type Context } from '@temporalio/activity';
import { HerdrAdapter, type Invocation } from '../src/agents/herdr.ts';
import { claimInvocationStartup } from '../src/agents/invocation-startup.ts';

const activitiesModule = '../src/temporal/activities.mjs';

for (const retained of [false, true]) {
  test(`Temporal stops an unstarted check ${retained ? 'with' : 'without'} a retained launch manifest`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'hf-invocation-stop-'));
    const invocation: Invocation = { id: randomUUID(), directory: join(root, 'check'), cwd: root,
      executable: process.execPath, args: ['-e', 'throw Error("Cancelled check ran")'], checkName: 'test' };
    if (retained) {
      mkdirSync(invocation.directory);
      writeFileSync(join(invocation.directory, 'invocation.json'), JSON.stringify(invocation));
    }
    t.mock.method(HerdrAdapter.prototype, 'find', async () => undefined);
    const stop = t.mock.method(HerdrAdapter.prototype, 'stop', async () => assert.fail('No worker was launched'));
    const activities = await import(activitiesModule);
    const context = { info: { activityType: 'stopInvocation' }, heartbeat: () => {} } as unknown as Context;
    const cancel = () => asyncLocalStorage.run(context, () => activities.stopInvocation(invocation));
    assert.equal(await cancel(), 'unstarted');
    assert.equal(await cancel(), 'unstarted', 'A lost cancellation acknowledgement is safe to retry');
    assert.deepEqual(await activities.prepareResume(invocation), {paused: false, cancelled: false, checkpoint: undefined});
    await assert.rejects(new HerdrAdapter().launch(invocation), /cancel/i);
    assert.equal(existsSync(join(invocation.directory, 'started.json')), false);
    assert.equal(stop.mock.callCount(), 0);
  });
}

test('cancelling between dispatch and startup fences the late wrapper', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-invocation-stop-'));
  const invocation: Invocation = { id: randomUUID(), directory: join(root, 'check'), cwd: root,
    executable: process.execPath, args: ['-e', 'throw Error("Cancelled check ran")'], checkName: 'test' };
  t.mock.method(HerdrAdapter.prototype, 'find', async () => undefined);
  const ready = Promise.withResolvers(), release = Promise.withResolvers();
  const launching = new HerdrAdapter().launch(invocation, async () => {
    ready.resolve(undefined);
    await release.promise;
  });
  const rejected = assert.rejects(launching, /startup was cancelled/);
  const activities = await import(activitiesModule);
  const context = { info: { activityType: 'stopInvocation' }, heartbeat: () => {} } as unknown as Context;
  try {
    await Promise.race([ready.promise, launching]);
    assert.equal(await asyncLocalStorage.run(context, () => activities.stopInvocation(invocation)), 'unstarted');
    assert.equal(new HerdrAdapter().workspaceWritersStopped(invocation.directory, root), true);
    const late = spawnSync(process.execPath, [join(invocation.directory, 'launch.mjs')], { cwd: root });
    assert.ifError(late.error);
    assert.equal(late.status, 1, late.stderr.toString());
    assert.equal(late.stderr.toString(), '');
    assert.equal(existsSync(join(invocation.directory, 'started.json')), false);
  } finally {
    release.resolve(undefined);
    await rejected;
  }
});

test('Temporal stops the retained check if startup won before launch acknowledgement', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-invocation-stop-'));
  const invocation: Invocation = { id: randomUUID(), directory: join(root, 'check'), cwd: root,
    executable: process.execPath, args: [], checkName: 'test' };
  mkdirSync(invocation.directory);
  writeFileSync(join(invocation.directory, 'invocation.json'), JSON.stringify(invocation));
  writeFileSync(join(invocation.directory, 'containment-required.json'), JSON.stringify({id: invocation.id, version: 2}));
  writeFileSync(join(invocation.directory, 'started.json'), JSON.stringify({id: invocation.id}));
  assert.equal(claimInvocationStartup(invocation, 'launch'), true);
  t.mock.method(HerdrAdapter.prototype, 'find', async () => undefined);
  const stop = t.mock.method(HerdrAdapter.prototype, 'stop', async () => { throw Error('Core acknowledgement was lost'); });
  t.mock.method(HerdrAdapter.prototype, 'inspectInvocationProcesses', () => 'NO_LIVE_PROCESSES');
  const activities = await import(activitiesModule);
  const context = { info: { activityType: 'stopInvocation' }, heartbeat: () => {} } as unknown as Context;
  assert.equal(await asyncLocalStorage.run(context, () => activities.stopInvocation(invocation)), 'stopped');
  assert.deepEqual(stop.mock.calls[0]?.arguments, [{id: invocation.id, directory: invocation.directory, address: `retained:${invocation.id}`}]);
});
