import '../require-harness.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, Connection, WorkflowNotFoundError } from '@temporalio/client';
import { GitDelivery } from '../../src/project/git.ts';
import { nativeLaunchIdentity } from '../../src/platform/native-launch-environment.ts';
import { FactoryStore, TEMPORAL_WORKER_PROTOCOL } from '../../src/store.ts';
import { factoryTaskQueue } from '../../src/temporal/worker-queue.mjs';
import { ensureTemporalWorker } from '../../src/temporal/worker-startup.mjs';
import { runTemporalWorker } from '../../src/temporal/worker-host.mjs';
import { connectFixture } from './service.mjs';

test('the host worker announces actual polling and shuts down on request', async t => {
  const address = process.env.HERDR_TEMPORAL_ADDRESS;
  if (!address) return t.skip('An isolated Compose fixture via HERDR_TEMPORAL_ADDRESS is required');
  const state = realpathSync(mkdtempSync(join(tmpdir(), 'hf-temporal-host-')));
  const factory = new FactoryStore(join(state, 'factory.sqlite'));
  t.after(() => {
    try { factory.close(); }
    finally { rmSync(state, { recursive: true, force: true }); }
  });
  const repo = join(state, 'repo');
  mkdirSync(repo);
  await new GitDelivery().command(repo, 'init', '-b', 'main');
  factory.registerProject({ id: 'fixture', repo, target: 'main', checks: [] });
  const select = attempt => {
    assert.deepEqual(factory.fenceDrainedRepository(repo, attempt), []);
    assert.deepEqual(factory.selectTemporalRoute(repo, attempt), []);
  };
  select('first-attempt');
  const intake = factory.createIntake('fixture', 'Keep the selected route', {
    brief: { effect: 'result', outcome: 'Read the fixture', acceptance: ['Read the fixture'], dependencies: [] }, backend: null,
  });
  const initialRoute = factory.temporalRouteForIntake(intake.id);
  const binding = { address, namespace: 'default', taskQueue: factoryTaskQueue(initialRoute.state), identity: 'host-' + randomUUID() };
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  const connection = await connectFixture(address);
  const running = runTemporalWorker({ ...binding, signal: controller.signal, onReady: ready.resolve });
  try {
    const startup = await Promise.race([ready.promise, running]);
    assert.deepEqual(startup, binding);
    const owner = { pid: process.pid, identity: 'fixture-identity', token: randomUUID(), nativeEnvironment: nativeLaunchIdentity().nativeEnvironment, protocol: TEMPORAL_WORKER_PROTOCOL,
      temporal: binding };
    const store = { temporalRouteForIntake: () => initialRoute, intake: () => ({}),
      runnerIsAlive: () => true, runnerOwner: () => owner };
    assert.deepEqual(await ensureTemporalWorker(store, state, 'fixture'), binding);
    const outdated = { ...store, runnerOwner: () => ({ ...owner, protocol: TEMPORAL_WORKER_PROTOCOL - 1 }) };
    await assert.rejects(ensureTemporalWorker(outdated, state, 'fixture'), /incompatible Crucible protocol/);
    let currentOwner = owner;
    const renewedOwner = { ...owner, token: randomUUID() };
    const renewing = { ...store, runnerOwner: () => currentOwner };
    const routed = { ...store, intake: id => factory.intake(id), temporalRouteForIntake: id => factory.temporalRouteForIntake(id) };
    let afterPoll = () => { currentOwner = renewedOwner; };
    const withDeadline = Connection.prototype.withDeadline;
    const poll = t.mock.method(Connection.prototype, 'withDeadline', async function (...args) {
      const result = await withDeadline.apply(this, args);
      if (result === true) {
        const apply = afterPoll;
        afterPoll = undefined;
        apply?.();
      }
      return result;
    });
    try {
      await assert.rejects(ensureTemporalWorker(renewing, state, 'fixture'), /ownership changed during readiness/);
      assert.equal(currentOwner, renewedOwner);
    } finally { poll.mock.restore(); }
    assert.deepEqual(await ensureTemporalWorker(renewing, state, 'fixture'), binding);
    assert.deepEqual(await ensureTemporalWorker(routed, state, intake.id), binding);
    const unacknowledged = { ...store, intake: () => ({ temporalAdmission: { address: '127.0.0.1:1', namespace: binding.namespace } }) };
    await assert.rejects(ensureTemporalWorker(unacknowledged, state, 'fixture'), /endpoint differs from the unacknowledged assignment/);
    const legacy = { ...store, runnerOwner: () => ({ ...owner, temporal: undefined }) };
    await assert.rejects(ensureTemporalWorker(legacy, state, 'fixture'), /legacy Runner still owns/);
    const client = new Client({ connection, namespace: binding.namespace });
    const id = 'paused-worker-host';
    const invocation = { id, directory: id, cwd: '.', executable: 'must-not-launch', args: [] };
    await connection.withDeadline(Date.now() + 10_000, async () => {
      const workflow = await client.workflow.start('invocationProof', {
        workflowId: binding.taskQueue, taskQueue: binding.taskQueue,
        memo:{assignmentFingerprint:'owned-fixture'},
        args: [invocation, [], undefined, undefined, true],
      });
      assert.equal((await workflow.query('controlState')).phase, 'Paused');
      const execution=await workflow.describe();
      const previouslyBound={...store,intake:()=>({temporalAdmission:{
        address:'127.0.0.1:1',namespace:binding.namespace,taskQueue:binding.taskQueue,workflowId:workflow.workflowId,
        runId:execution.runId,fingerprint:'owned-fixture',workflowType:'invocationProof',
      }})};
      assert.deepEqual(await ensureTemporalWorker(previouslyBound,state,'fixture'),binding);
      const retainedAddress = { ...store, intake: () => ({ temporalAdmission: {
        ...previouslyBound.intake().temporalAdmission, address,
      } }) };
      const missingHistory = { ...store, runnerIsAlive: () => false, runnerOwner: () => undefined, intake: () => ({ temporalAdmission: {
        ...retainedAddress.intake().temporalAdmission, runId: randomUUID(),
      } }) };
      await assert.rejects(ensureTemporalWorker(missingHistory, state, 'fixture'), WorkflowNotFoundError);
      delete process.env.HERDR_TEMPORAL_ADDRESS;
      try {
        assert.deepEqual(await ensureTemporalWorker(retainedAddress, state, 'fixture'), binding);
        assert.deepEqual(await ensureTemporalWorker(store, state, 'fixture'), binding);
        const mismatchedOwner = { ...retainedAddress, runnerOwner: () => ({
          ...owner, temporal: { ...binding, address: '127.0.0.1:1' },
        }) };
        await assert.rejects(ensureTemporalWorker(mismatchedOwner, state, 'fixture'), /owned Crucible worker is bound to a different runtime/);
      } finally { process.env.HERDR_TEMPORAL_ADDRESS = address; }
      await workflow.cancel();
      await assert.rejects(workflow.result(), error => error.cause?.name === 'CancelledFailure');
    });
  } finally {
    controller.abort();
    try { await running; }
    finally { await connection.close(); }
  }
});
