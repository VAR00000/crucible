import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@temporalio/client';
import { availableFixturePort, connectFixture, waitForFixtureNamespace } from '../../temporal/service.mjs';
import { localTemporalDeployment, restartRetainedTemporalDeployment } from '../../../deploy/temporal/compose-service.mjs';

export async function persistenceFixture(t) {
  const projectName = `herdr-temporal-test-${randomBytes(8).toString('hex')}`;
  const directory = mkdtempSync(join(tmpdir(), 'hf-temporal-credentials-'));
  const port = await availableFixturePort();
  const address = `127.0.0.1:${port}`;
  const env = { ...process.env, HERDR_TEMPORAL_PORT: String(port), HERDR_TEMPORAL_UI_PORT: '' };
  delete env.HERDR_TEMPORAL_DB_PASSWORD;
  const options = { projectName, directory, env };
  const { run: compose, ensureReady } = localTemporalDeployment(options);
  const stop = (...services) => compose('stop', '--timeout', '1', ...services);
  let connection, removed = false;
  const down = (...args) => {
    compose('down', '--timeout', '1', ...args);
    removed = args.includes('--volumes');
  };
  t.after(async () => {
    try { await connection?.close(); }
    finally {
      try { if (!removed) down('--volumes'); }
      finally { rmSync(directory, { recursive: true, force: true }); }
    }
  });
  let phaseStarted = performance.now();
  const phase = label => {
    const now = performance.now();
    t.diagnostic(`${label} took ${((now - phaseStarted) / 1000).toFixed(1)} s`);
    phaseStarted = now;
  };
  assert.equal(await ensureReady(), address);
  connection = await connectFixture(address);
  const workflows = new Client({ connection }).workflow;
  const rpc = call => connection.withDeadline(Date.now() + 5_000, call);
  const startWorkflow = workflowId => rpc(() => workflows.start('PersistenceFixture', { workflowId, taskQueue: projectName }));
  const readExecution = async workflowId => {
    const description = await rpc(() => workflows.getHandle(workflowId).describe());
    return { execution: { workflowId: description.workflowId, runId: description.runId }, status: description.status.name };
  };
  const workflowId = 'persistence-fixture';
  await startWorkflow(workflowId);
  const original = await readExecution(workflowId);
  assert.ok(original.execution.runId);
  assert.equal(original.status, 'RUNNING');
  const describe = (clientConnection, runId) => clientConnection.withDeadline(Date.now() + 4_000, () =>
    new Client({ connection: clientConnection }).workflow.getHandle(workflowId, runId, { followRuns: false }).describe());
  const verify = async clientConnection => {
    const observed = await describe(clientConnection, original.execution.runId);
    assert.equal(observed.runId, original.execution.runId);
    return { workflowId, runId: observed.runId };
  };
  const restart = overrides => restartRetainedTemporalDeployment({ ...options, address, ...overrides });
  const assertRetainedExecution = async () => {
    await waitForFixtureNamespace(connection, Date.now() + 35_000);
    assert.deepEqual(await readExecution(workflowId), original);
  };
  return { options, compose, address, stop, down, phase, workflowId, original, startWorkflow, readExecution,
    describe, verify, restart, assertRetainedExecution };
}
