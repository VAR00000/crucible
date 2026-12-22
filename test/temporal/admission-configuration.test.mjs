import '../require-harness.ts';
import {testModel} from '../../src/install/test-model.ts';
import {caseOutcome} from '../case-fixture.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@temporalio/client';
import { NativeConnection } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { GitDelivery } from '../../src/project/git.ts';
import { FactoryStore } from '../../src/store.ts';
import { loadProject } from '../../src/project/project.ts';
import { delegateTemporalIntake } from '../../src/temporal/delegate-intake.mjs';
import { prepareGoalOutcome, readGoalPlan, readGoalConcurrency } from '../../src/temporal/goal-preparation.ts';
import { acquireDispatchSlot, releaseDispatchSlot } from '../../src/temporal/activities.mjs';
import { factoryWorkflows, service } from './service.mjs';

test('Temporal uses the admitted launch and status reads its live Developer model', { timeout: 90_000 }, async () => {
  const state = mkdtempSync(join(tmpdir(), 'hf-temporal-admission-config-'));
  const repo = join(state, 'repo'), app = join(state, 'app');
  const savedApp = process.env.LOCALAPPDATA;
  const store = new FactoryStore(join(state, 'factory.sqlite'));
  let server, connection;
  try {
    const git = new GitDelivery();
    await git.command(state, 'init', '-b', 'main', repo);
    await git.command(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'Base');
    const configFile = join(state, 'custom-project.json');
    const settings = { id: 'fixture', repo, target: 'main', checks: [{ name: 'node', executable: process.execPath, args: ['--version'] }] };
    const binding = { cli: 'codex', model: testModel.modelId, reasoning: 'low' };
    const previous = { ...binding, model: 'old-fixture-model' };
    const configuration = { version: 1, roles: { orchestrator: binding, developer: binding, verifier: binding } };
    const commands = { codex: { executable: process.execPath, args: ['--yolo'] } };
    writeFileSync(configFile, JSON.stringify({ ...settings, backend: { default: previous }, permissions: { yolo: true } }));
    const project = loadProject(configFile);
    const selected = store.requestSelection(project, { configuration, commands });
    store.completeSelection(selected.revision, project.id);
    assert.deepEqual(store.fenceDrainedRepository(repo, 'config-fixture'), []);
    assert.deepEqual(store.selectTemporalRoute(repo, 'config-fixture'), []);
    const intake = store.createIntake(project.id, 'A settled plan', { project,
      brief: { outcome: caseOutcome('Run the Developer fixture','Launch is observed'), acceptance: ['Launch is observed'], dependencies: [] },
      backend: { configuration: { ...configuration, roles: { ...configuration.roles, developer: previous } }, commands },
    });
    writeFileSync(configFile, JSON.stringify({ ...settings, backend: { default: binding },
      permissions: { yolo: false, network: ['pypi.org'], approvalWaitMinutes: 9 } }));
    server = await service(state);
    process.env.LOCALAPPDATA = app;
    connection = await NativeConnection.connect({ address: server.address });
    const client = new Client({ connection: server.connection, namespace: server.namespace }).workflow, taskQueue = randomUUID();
    const launched = Promise.withResolvers(), finish = Promise.withResolvers();
    const worker = await createFactoryWorker({ connection, namespace: server.namespace, taskQueue, ...await factoryWorkflows(), activities: {
      acquireDispatchSlot, releaseDispatchSlot,
      prepareGoalOutcome, readGoalPlan, readGoalConcurrency, acquireGoalSlot: async () => true, releaseGoalSlot: async () => {},
      executeInvocation: async invocation => {
        mkdirSync(invocation.directory, { recursive: true });
        writeFileSync(join(invocation.directory, 'invocation.json'), JSON.stringify(invocation));
        writeFileSync(join(invocation.directory, 'started.json'), '{}');
        writeFileSync(join(invocation.directory, 'native-session.json'), JSON.stringify({ id: invocation.id, provider: 'codex',
          session: randomUUID(), model: binding.model, reasoning: binding.reasoning }));
        launched.resolve(invocation);
        await finish.promise;
        return { state: 'completed', exitCode: 0, directory: invocation.directory };
      },
    } });
    await worker.runUntil(async () => {
      let handle;
      try {
        const receipt = await delegateTemporalIntake(store, state, intake.id, intake.revision,
          async () => ({ address: server.address, namespace: server.namespace, taskQueue }), client);
        handle = client.getHandle(receipt.workflowId, receipt.runId);
        const invocation = await Promise.race([launched.promise, delay(20_000, undefined, { ref: false }).then(() => {
          throw new Error('The Developer activity did not start');
        })]);
        assert.deepEqual(invocation.backend, binding);
        assert.equal(invocation.backendAdmitted, true);
        assert.deepEqual(invocation.backendCommand, { executable: process.execPath, args: [], network: ['pypi.org'], approvalWaitMinutes: 9 });
        writeFileSync(configFile, 'The issued run does not read this file again');
        const status = await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../../src/cli.ts', import.meta.url)),
          'status', '--intake', intake.id, '--state', state], {
          env: { ...process.env, HERDR_TEMPORAL_ADDRESS: server.address }, windowsHide: true, timeout: 20_000,
        });
        assert.match(status.stderr, /^No worker is running for this state/m);
        assert.deepEqual(JSON.parse(status.stdout).workers, [{ id: invocation.id, role: 'developer', name: invocation.agent.name, ...binding }]);
      } finally {
        try { if (handle) await handle.terminate('Completed fixture observations'); }
        finally { finish.resolve(); }
      }
    });
  } finally {
    if (savedApp === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = savedApp;
    store.close();
    try { await connection?.close(); }
    finally { await server?.close(); rmSync(state, { recursive: true, force: true }); }
  }
});
