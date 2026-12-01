import assert from 'node:assert/strict';
import { hostname } from 'node:os';
import { test } from 'node:test';
import { waitingTaskQueue } from '../experiments/temporal/waiting-queue.ts';

test('both factory queues pass defined worker options to the native bridge', async () => {
  const module = '../experiments/temporal/create-worker.mjs';
  const { factoryWorkerOptions } = await import(module);
  for (const identity of [undefined, 'installed-worker']) {
    const namespace = identity ? 'installed' : undefined;
    const { main, admission } = factoryWorkerOptions({ identity, namespace, taskQueue: 'factory', activities: { acquireGoalSlot() {} } });
    for (const [options, queue] of [[main, 'factory'], [admission, waitingTaskQueue('factory')]]) {
      assert.equal(options.identity, identity ?? `${process.pid}@${hostname()}`);
      assert.equal(options.namespace, namespace ?? 'default');
      assert.equal(options.taskQueue, queue);
    }
  }
});
