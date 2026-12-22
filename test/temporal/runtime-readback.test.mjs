import '../require-harness.ts';
import {testModel} from '../../src/install/test-model.ts';
import {caseAssignmentInput,caseOutcome} from '../case-fixture.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client, Connection, WorkflowNotFoundError } from '@temporalio/client';
import { Metadata } from '@grpc/grpc-js';
import { Context } from '@temporalio/activity';
import { NativeConnection } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { FactoryStore } from '../../src/store.ts';
import { GitDelivery } from '../../src/project/git.ts';
import { captureNativeInput, nativeBootstrap } from '../../src/agents/native-journal.ts';
import { temporalNativeEnvironment } from '../../src/platform/native-launch-environment.ts';
import { openNativeFactory } from '../../src/frontend/native-tools.ts';
import { processIdentity } from '../../src/platform/process-identity.ts';
import { client as mcpClient } from '../mcp-client.ts';
import { inspectTemporalIntake, requestTemporalControl } from '../../src/work/temporal-assignment-status.ts';
import { startRoutedAssignment } from '../../src/temporal/assignment-client.ts';
import { connectWorker } from '../../src/temporal/worker-startup.mjs';
import { factoryTaskQueue } from '../../src/temporal/worker-queue.mjs';
import { restartRetainedTemporalDeployment } from '../../deploy/temporal/compose-service.mjs';
import {connectFixture,service,factoryWorkflows} from './service.mjs';
import { acquireDispatchSlot, releaseDispatchSlot } from '../../src/temporal/activities.mjs';

const execute = promisify(execFile);
const lostResponse = () => Object.assign(new Error('4 DEADLINE_EXCEEDED: injected lost response'),
  { code: 4, details: 'injected lost response', metadata: new Metadata() });

function selectEndpoint(t, address, namespace = 'default') {
  const configured = process.env.HERDR_TEMPORAL_ADDRESS, configuredNamespace = process.env.HERDR_TEMPORAL_NAMESPACE;
  process.env.HERDR_TEMPORAL_ADDRESS = address;
  process.env.HERDR_TEMPORAL_NAMESPACE = namespace;
  t.after(() => {
    if (configured === undefined) delete process.env.HERDR_TEMPORAL_ADDRESS;
    else process.env.HERDR_TEMPORAL_ADDRESS = configured;
    if (configuredNamespace === undefined) delete process.env.HERDR_TEMPORAL_NAMESPACE;
    else process.env.HERDR_TEMPORAL_NAMESPACE = configuredNamespace;
  });
}

// Keep real SDK deadlines, workflow history and server state. Delay or drop one
// response at the SDK transport so the other operations hit the same service.
function observeConnections(t, hooks) {
  const lazy = Connection.lazy;
  return t.mock.method(Connection, 'lazy', options => {
    const connection = lazy.call(Connection, options);
    for (const [name, hook] of Object.entries(hooks)) {
      const rpc = connection.workflowService[name].bind(connection.workflowService);
      connection.workflowService[name] = request => hook(() => rpc(request), request);
    }
    return connection;
  });
}

async function fixtureService(root) {
  const address = process.env.HERDR_TEMPORAL_REPAIR_PROOF_ADDRESS;
  if (!address) return service(root);
  const connection = await connectFixture(address);
  return { address, namespace: 'default', connection, close: () => connection.close() };
}

function observeEffect(promise, description) {
  return Promise.race([promise, delay(30_000, undefined, { ref: false }).then(() => { throw Error(description); })]);
}

async function closeFixture(connection, store, intake) {
  if (!intake) return;
  const admission = store.intake(intake.id).temporalAdmission;
  if (!admission?.startIssued) return;
  const client = new Client({ connection, namespace: admission.namespace }).workflow;
  const handle = client.getHandle(admission.workflowId, admission.runId, { followRuns: false });
  await connection.withDeadline(Date.now() + 25_000, async () => {
    const description = await handle.describe().catch(error => {
      if (!admission.runId && error instanceof WorkflowNotFoundError) return;
      throw error;
    });
    if (description?.status.name !== 'RUNNING') return;
    const exact = client.getHandle(admission.workflowId, description.runId, { followRuns: false });
    const failure = await exact.terminate('Disposable Factory fixture finished').catch(error => error);
    if ((await exact.describe()).status.name === 'RUNNING') {
      throw failure ?? new Error(`Fixture ${admission.workflowId}/${description.runId} is still running`);
    }
  });
}

test('startup waits for namespace readiness without requiring visibility', { timeout: 70_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-readiness-'));
  const server = await fixtureService(root);
  let namespaces = 0;
  const observed = observeConnections(t, {
    listWorkflowExecutions: async rpc => { await delay(5_200); return rpc(); },
    describeNamespace: async rpc => { if (++namespaces === 1) await delay(5_200); return rpc(); },
  });
  try {
    const connection = await connectWorker(server.address, server.namespace);
    await connection.close();
    await assert.rejects(connectWorker(server.address, 'unknown-' + randomUUID()), /DescribeNamespace.*(unknown|not found)/i);
    assert.equal(namespaces, 2);
  } finally {
    observed.mock.restore();
    await server.close();
  }
});

test('unavailable retained endpoint reports its connection failure when Docker is absent', { timeout: 35_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-temporal-no-docker-'));
  const address = '127.0.0.1:1';
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'));
  env.PATH = directory;
  env.HERDR_TEMPORAL_DB_PASSWORD = 'fixture-credential';
  await assert.rejects(
    connectWorker(address, 'default', () => restartRetainedTemporalDeployment({ address, directory, env })),
    /Temporal connection\/GetSystemInfo at 127\.0\.0\.1:1/,
  );
});

test('pause readback survives a slow describe and reuses the exact update after a lost response', { timeout: 120_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-control-'));
  const server = await fixtureService(root);
  selectEndpoint(t, server.address, server.namespace);
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  const arrived = Promise.withResolvers(), priorityArrived = Promise.withResolvers(), finished = Promise.withResolvers();
  const releaseFile = join(root, 'release');
  const priorityRelease = join(root, 'release-priority');
  let native, workerRun;
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    await new GitDelivery().command(repo, 'init', '-b', 'main');
    store.registerProject({ id: 'fixture', repo, target: 'main', checks: [] });
    assert.deepEqual(store.fenceDrainedRepository(repo, 'control-proof'), []);
    assert.deepEqual(store.selectTemporalRoute(repo, 'control-proof'), []);
    const intake = store.createIntake('fixture', 'Retain the pause', {
      brief: { outcome: caseOutcome('Hold this assignment','Read back the hold.'), acceptance: ['Read back the hold'], dependencies: [] }, backend: null,
    });
    const priority = store.createIntake('fixture', 'Keep the priority goal running', {
      brief: { outcome: caseOutcome('Continue priority work','Leave the writer live.'), acceptance: ['Leave the writer live'], dependencies: [] }, backend: null,
    });
    const queue = 'factory-control-proof-' + randomUUID();
    const client = new Client({ connection: server.connection, namespace: server.namespace }).workflow;
    native = await NativeConnection.connect({ address: server.address });
    let invocations = 0;
    const worker = await createFactoryWorker({ connection: native, namespace: server.namespace, taskQueue: queue, shutdownForceTime: 15_000,
      ...await factoryWorkflows(),
      activities: { acquireDispatchSlot, releaseDispatchSlot, executeInvocation: async invocation => {
        invocations++;
        const context = Context.current();
        context.heartbeat();
        const heartbeat = setInterval(() => context.heartbeat(), 500);
        const child = spawn(invocation.executable, invocation.args, { cwd: repo, windowsHide: true, stdio: 'ignore' });
        const exited = once(child, 'exit');
        try {
          const started = invocation.args.at(-1) === priorityRelease ? priorityArrived : arrived;
          started.resolve({ pid: child.pid, identity: processIdentity(child.pid) });
          const [exitCode] = await exited;
          return { state: 'completed', exitCode, directory: root };
        } finally { clearInterval(heartbeat); }
      } },
    });
    workerRun = worker.runUntil(finished.promise);
    try {
      const startWriter = (assignment, release) => server.connection.withDeadline(Date.now() + 25_000, () =>
        startRoutedAssignment(client, store, assignment.id, assignment.revision, queue,
        [{ id: randomUUID(), directory: root, cwd: repo, executable: process.execPath, stdin: caseAssignmentInput(assignment.brief), args: ['-e',
          "const fs = require('node:fs'); const timer = setInterval(() => { if (fs.existsSync(process.argv[1])) clearInterval(timer); }, 100);",
          release] }]));
      await startWriter(intake, releaseFile);
      const writer = await observeEffect(arrived.promise, 'Temporal did not dispatch the controlled Windows writer');
      assert.ok(writer.identity);
      await startWriter(priority, priorityRelease);
      const priorityWriter = await observeEffect(priorityArrived.promise, 'Temporal did not dispatch the priority writer');
      assert.ok(priorityWriter.identity);
      const priorityStatus = await inspectTemporalIntake(store, priority.id, server.address);
      const receipt = store.intake(intake.id).temporalAdmission;
      const request = { kind: 'pause', expectedRevision: 0, updateId: randomUUID() };
      const updates = [];
      let slow = true;
      const observed = observeConnections(t, {
        describeWorkflowExecution: async rpc => {
          if (slow) { slow = false; await delay(5_200); }
          return rpc();
        },
        updateWorkflowExecution: async (rpc, input) => {
          updates.push({ id: input.request.meta.updateId, ...input.workflowExecution });
          const response = await rpc();
          if (updates.length === 1) throw lostResponse();
          if (updates.length === 2) return { ...response, outcome: undefined };
          return response;
        },
        pollWorkflowExecutionUpdate: async rpc => { await rpc(); throw lostResponse(); },
      });
      try {
        await assert.rejects(requestTemporalControl(store, intake.id, server.address, request), /unconfirmed.*UpdateWorkflowExecution.*same request/i);
        const pending = await inspectTemporalIntake(store, intake.id, server.address);
        assert.deepEqual(pending.control, { controlRevision: 1, pausedByUser: true, revision: 0, pendingAmendments: 0, phase: 'Pausing', children: [] });
        assert.equal(processIdentity(writer.pid), writer.identity);
        await assert.rejects(requestTemporalControl(store, intake.id, server.address, request), /unconfirmed.*PollWorkflowExecutionUpdate.*same request/i);
        const ack = await requestTemporalControl(store, intake.id, server.address, request);
        assert.deepEqual(ack, { controlRevision: 1, pausedByUser: true, phase: 'Pausing' });
        assert.deepEqual(updates, Array.from({ length: 3 }, () => ({
          id: request.updateId, workflowId: receipt.workflowId, runId: receipt.runId,
        })));
      } finally { observed.mock.restore(); }
      writeFileSync(releaseFile, '');
      const deadline = Date.now() + 25_000;
      let status;
      do {
        status = await inspectTemporalIntake(store, intake.id, server.address);
        if (status.control?.phase === 'Paused') break;
        await delay(100);
      } while (Date.now() < deadline);
      assert.equal(status.control?.phase, 'Paused');
      assert.equal(status.control?.controlRevision, 1);
      assert.equal(invocations, 2);
      assert.notEqual(processIdentity(writer.pid), writer.identity);
      assert.equal(store.intake(intake.id).temporalAdmission.runId, receipt.runId);
      assert.equal(processIdentity(priorityWriter.pid), priorityWriter.identity);
      const unchanged = await inspectTemporalIntake(store, priority.id, server.address);
      assert.equal(unchanged.status, 'RUNNING');
      assert.deepEqual(unchanged.control, priorityStatus.control);
      assert.equal(unchanged.runId, priorityStatus.runId);
    } finally {
      writeFileSync(releaseFile, '');
      writeFileSync(priorityRelease, '');
      try {
        const cleanup = await Promise.allSettled([closeFixture(server.connection, store, intake), closeFixture(server.connection, store, priority)]);
        for (const result of cleanup) if (result.status === 'rejected') throw result.reason;
      } finally { finished.resolve(); await workerRun; }
    }
  } finally {
    try { await native?.close(); } finally { store.close(); await server.close(); }
  }
});

test('native delegation retains the ready brief through unavailability and reconciles a lost start on the same endpoint as the CLI',
  { timeout: 180_000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'hf-temporal-native-dispatch-'));
    const server = await fixtureService(root);
    selectEndpoint(t, '127.0.0.1:1');
    const store = new FactoryStore(join(root, 'factory.sqlite'));
    const stop = Promise.withResolvers();
    let factory, native, workerRun, releaseOwner, intake;
    try {
      const repo = join(root, 'repo');
      mkdirSync(repo);
      await new GitDelivery().command(repo, 'init', '-b', 'main');
      store.registerProject({ id: 'fixture', repo, target: 'main', checks: [] });
      assert.deepEqual(store.fenceDrainedRepository(repo, 'native-dispatch-proof'), []);
      assert.deepEqual(store.selectTemporalRoute(repo, 'native-dispatch-proof'), []);
      const owner = { pid: process.pid, identity: processIdentity(process.pid), token: randomUUID() };
      const session = randomUUID(), backend = { cli: 'codex', model: testModel.modelId, reasoning: 'low' };
      intake = store.createNativeIntake('fixture', { session, owner, backend });
      const bindingFile = join(root, 'binding.json');
      writeFileSync(bindingFile, JSON.stringify({ state: root, project: 'fixture', intake: intake.id, session, backend, ...owner }));
      factory = openNativeFactory(bindingFile);
      const tool = (name, args = {}) => factory.tools.find(tool => tool.name === 'factory-' + name).handler(args);
      captureNativeInput(store, intake.id, 'Implement the fixture.', 'human-goal', undefined, { human: true });
      const captured = store.intake(intake.id);
      const answer = await tool('answer', { turn: captured.native.input.id, revision: captured.revision,
        result: { message: 'The brief is ready.', notes: 'Keep this request.', ready: true,
          brief: { effect: 'result', outcome: caseOutcome('Read the fixture','Return the fixture result.'), acceptance: ['Return the fixture result'], dependencies: [] } },
      });
      assert.equal(answer.resultType, 'failure');
      assert.match(answer.textResultForLlm, /connection\/GetSystemInfo at 127\.0\.0\.1:1/i);
      const ready = store.intake(intake.id);
      assert.equal(ready.ready, true);
      assert.equal(ready.pending, false);
      assert.equal(ready.temporalAdmission, undefined);
      const held = store.setTemporalAdmissionControl(intake.id, 'native-dispatch-proof', 0, true);
      const denied = await tool('delegate');
      assert.equal(denied.resultType, 'failure');
      assert.match(denied.textResultForLlm, /New Temporal admission is held/);
      assert.equal(store.intake(intake.id).temporalAdmission, undefined);
      const opened = store.setTemporalAdmissionControl(intake.id, held.attempt, held.revision, false);

      process.env.HERDR_TEMPORAL_ADDRESS = server.address;
      process.env.HERDR_TEMPORAL_NAMESPACE = server.namespace;
      const queue = factoryTaskQueue(store.temporalRouteForIntake(intake.id).state);
      const workerIdentity = randomUUID();
      native = await NativeConnection.connect({ address: server.address });
      let developers = 0;
      const worker = await createFactoryWorker({ connection: native, namespace: server.namespace, taskQueue: queue, identity: workerIdentity, shutdownForceTime: 15_000,
        ...await factoryWorkflows(),
        activities: {
          acquireDispatchSlot, releaseDispatchSlot,
          readGoalPlan: async () => [{ key: 'outcome', effect: 'result', dependencies: [] }],
          readGoalConcurrency: async () => 1,
          acquireGoalSlot: async () => true,
          releaseGoalSlot: async () => {},
          prepareGoalOutcome: async () => [{ id: randomUUID(), directory: root, cwd: repo,
            executable: process.execPath, args: ['-e', 'process.stdout.write(process.argv[1])', 'developer-fixture'] }],
          executeInvocation: async invocation => {
            developers++;
            const child = await execute(invocation.executable, invocation.args, { cwd: invocation.cwd,
              windowsHide: true, timeout: 10_000, signal: Context.current().cancellationSignal });
            assert.equal(child.stdout, 'developer-fixture');
            return { state: 'completed', exitCode: 0, directory: invocation.directory };
          },
        },
      });
      workerRun = worker.runUntil(stop.promise);
      releaseOwner = store.claimRunner({ address: server.address, namespace: server.namespace, taskQueue: queue, identity: workerIdentity });
      let starts = 0;
      const observed = observeConnections(t, {
        startWorkflowExecution: async rpc => { starts++; await rpc(); throw lostResponse(); },
      });
      try {
        const lost = await tool('delegate');
        assert.equal(lost.resultType, 'failure', lost.textResultForLlm);
        assert.equal(starts, 1);
        const issued = store.intake(intake.id).temporalAdmission;
        assert.equal(issued.startIssued, true);
        assert.equal(issued.runId, undefined);
        assert.equal(issued.address, server.address);
        const readbackHold = store.setTemporalAdmissionControl(intake.id, opened.attempt, opened.revision, true);
        const client = new Client({ connection: server.connection, namespace: server.namespace }).workflow;
        // Reopening may advance the conversation revision while the request's
        // admission revision and manifest remain bound to the original start.
        const current = store.intake(intake.id);
        store.updateIntake(current.id, current.revision, { native: {
          ...current.native, owner: { ...current.native.owner, space: 'reopened' },
        } });
        captureNativeInput(store, intake.id, nativeBootstrap);
        writeFileSync(bindingFile, JSON.stringify({ state: root, project: 'fixture', intake: intake.id, session,
          backend, ...owner, codexServer: { pid: owner.pid, identity: owner.identity },
          temporalEnvironment: temporalNativeEnvironment(),
        }));
        const bridge = fileURLToPath(new URL('../../src/codex-mcp.ts', import.meta.url));
        const child = spawn(process.execPath, [bridge, bindingFile], { cwd: repo, windowsHide: true, stdio: 'pipe',
          signal: AbortSignal.timeout(115_000),
          env: { ...process.env, CBM_RUNTIME_DIR: join(root, 'filtered'), HERDR_TEMPORAL_ADDRESS: '127.0.0.1:1' },
        });
        let bridgeFailure;
        child.once('error', error => { bridgeFailure = error; });
        const closed = new Promise(resolve => child.once('close', resolve));
        let nativeReceipt;
        try {
          const protocol = mcpClient(child, 100_000);
          await protocol.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'native-dispatch-proof', version: '1' } });
          protocol.notify('notifications/initialized');
          const nativeRetry = await protocol.request('tools/call', { name: 'factory-delegate', arguments: {},
            _meta: { threadId: session, sessionId: randomUUID() } });
          assert.equal(nativeRetry.isError ?? false, false, nativeRetry.content[0].text);
          nativeReceipt = JSON.parse(nativeRetry.content[0].text).status;
        } finally {
          child.stdin.end();
          await closed;
          if (bridgeFailure) throw bridgeFailure;
        }
        assert.equal(nativeReceipt.workflowId, issued.workflowId);
        assert.ok(nativeReceipt.runId);
        const env = { ...process.env };
        delete env.HERDR_TEMPORAL_ADDRESS;
        const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
        const { stdout } = await execute(process.execPath, [cli, '--state', root, 'delegate', intake.id, String(store.intake(intake.id).revision)],
          { windowsHide: true, env, timeout: 70_000 });
        assert.deepEqual(JSON.parse(stdout), nativeReceipt);
        assert.deepEqual(store.temporalAdmissionControl(intake.id), readbackHold);
        assert.equal(starts, 1);
        const handle = client.getHandle(issued.workflowId, nativeReceipt.runId, { followRuns: false });
        await server.connection.withDeadline(Date.now() + 35_000, () => handle.result());
        const history = await server.connection.withDeadline(Date.now() + 25_000, () => handle.fetchHistory());
        const children = history.events.flatMap(event => event.childWorkflowExecutionStartedEventAttributes?.workflowExecution ?? []);
        assert.equal(children.length, 1);
        const [outcome] = children;
        assert.equal(outcome.workflowId, `${issued.workflowId}/outcome/outcome`);
        assert.ok(outcome.runId);
        const childHistory = await server.connection.withDeadline(Date.now() + 25_000, () =>
          client.getHandle(outcome.workflowId, outcome.runId, { followRuns: false }).fetchHistory());
        const schedule = childHistory.events.filter(event =>
          event.activityTaskScheduledEventAttributes?.activityType?.name === 'executeInvocation');
        assert.equal(schedule.length, 1);
        const completion = childHistory.events.filter(event =>
          event.activityTaskCompletedEventAttributes?.scheduledEventId?.toString() === schedule[0].eventId.toString());
        assert.equal(completion.length, 1);
        assert.equal(developers, 1);
        t.diagnostic(JSON.stringify({ nativeReceipt, outcome, developerActivity: schedule[0].eventId.toString() }));
      } finally { observed.mock.restore(); }
    } finally {
      try { await closeFixture(server.connection, store, intake); }
      finally {
        stop.resolve();
        try { await workerRun; } finally {
          try { await native?.close(); } finally {
            releaseOwner?.();
            factory?.close();
            store.close();
            await server.close();
          }
        }
      }
    }
  });
