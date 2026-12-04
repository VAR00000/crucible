import '../require-harness.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { probeTemporalStartup, workerReady } from '../../src/temporal/worker-readiness.ts';

const binding = { namespace: 'factory', taskQueue: 'source', identity: 'worker-123' };

test('fresh startup bypasses visibility and retained startup reads the exact recorded execution', async () => {
  const calls = [];
  const retained = { workflowId: 'recorded-workflow', runId: 'recorded-run' };
  const connection = {
    withDeadline: (_deadline, operation) => operation(),
    workflowService: {
      listWorkflowExecutions: async () => assert.fail('Startup does not require workflow visibility'),
      describeNamespace: async request => calls.push(request),
      getWorkflowExecutionHistory: async request => calls.push(request),
    },
  };
  await probeTemporalStartup(connection, binding.namespace);
  await probeTemporalStartup(connection, binding.namespace, retained);
  assert.deepEqual(calls, [
    { namespace: binding.namespace },
    { namespace: binding.namespace, execution: retained, maximumPageSize: 1 },
  ]);
});

test('Temporal readiness identifies a failed namespace probe before looking for pollers', async () => {
  const unavailable = Error('DEADLINE_EXCEEDED');
  const connection = {
    withDeadline: (_deadline, operation) => operation(),
    workflowService: {
      describeNamespace: async () => { throw unavailable; },
      describeTaskQueue: async () => assert.fail('Poller lookup must wait for the namespace'),
    },
  };
  await assert.rejects(workerReady(connection, binding), error => {
    assert.match(error.message, /describeNamespace.*factory.*DEADLINE_EXCEEDED/);
    assert.equal(error.cause, unavailable);
    return true;
  });
});

test('Temporal readiness requires both poller types at the exact worker identity', async () => {
  const queueReads = [];
  const connection = {
    withDeadline: (_deadline, operation) => operation(),
    workflowService: {
      describeNamespace: async request => assert.deepEqual(request, { namespace: binding.namespace }),
      describeTaskQueue: async request => {
        assert.equal(request.taskQueue.name, binding.taskQueue);
        queueReads.push(request.taskQueueType);
        return { pollers: [{ identity: queueReads.length === 1 ? binding.identity : 'stale-worker' }] };
      },
    },
  };
  assert.equal(await workerReady(connection, binding), false);
  assert.equal(new Set(queueReads).size, 2);
});
