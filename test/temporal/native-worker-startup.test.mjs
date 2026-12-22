import '../require-harness.ts';
import {caseAssignmentInput,caseOutcome} from '../case-fixture.ts';
import assert from 'node:assert/strict';
import {dockerCiSkip, herdrCoreSkip} from '../fixture-prerequisites.ts';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@temporalio/client';
import { NativeConnection } from '@temporalio/worker';
import { FactoryStore, TEMPORAL_WORKER_PROTOCOL } from '../../src/store.ts';
import { GitDelivery } from '../../src/project/git.ts';
import { HerdrAdapter } from '../../src/agents/herdr.ts';
import { processIdentity } from '../../src/platform/process-identity.ts';
import { localTemporalDeployment } from '../../deploy/temporal/compose-service.mjs';
import { startRoutedAssignment, startRoutedIntakeTurn } from '../../src/temporal/assignment-client.ts';
import { retainIntakeReply } from '../../src/temporal/activities.mjs';
import { processConsoleTurn } from '../../src/temporal/console-turn.mjs';
import { createFactoryWorker } from '../../src/temporal/create-worker.mjs';
import { reconcileIntakeTurn } from '../../src/temporal/intake-turn-client.ts';
import { factoryTaskQueue } from '../../src/temporal/worker-queue.mjs';
import { workerReady } from '../../src/temporal/worker-readiness.ts';
import { connectFixture, executeFixtureCommand, factoryWorkflows, service } from './service.mjs';

const execute = promisify(execFile);

async function until(predicate, description) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await delay(100);
  }
  assert.fail(description);
}

test('PowerShell PATH dispatches intake to a worker started with Git Bash PATH', { skip: process.platform !== 'win32' && 'PowerShell and Git Bash PATH dispatch is a Windows operation' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-intake-path-'));
  const repo = join(root, 'repo'), projectFile = join(root, 'project.json'), messageFile = join(root, 'message.txt');
  const gitBashBin = join(root, 'Git', 'usr', 'bin'), powershellBin = join(root, 'PowerShell');
  mkdirSync(repo);
  mkdirSync(gitBashBin, { recursive: true });
  mkdirSync(powershellBin);
  await new GitDelivery().command(repo, 'init', '-b', 'main');
  const project = { id: 'fixture', repo, target: 'main', checks: [{ name: 'Node', executable: process.execPath, args: ['--version'] }] };
  const message = 'Plan a change in the fixture';
  writeFileSync(projectFile, JSON.stringify(project));
  writeFileSync(messageFile, message);
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  t.after(() => store.close());
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo, 'intake-path'), []);
  assert.deepEqual(store.selectTemporalRoute(repo, 'intake-path'), []);
  const intake = store.createIntake(project.id, message, { backend: null, project, projectConfigFile: projectFile });
  const reply = { message: 'A reply from the selected worker', notes: '', ready: false };
  store.updateIntake(intake.id, intake.revision, { temporalTurnInvocation: {
    id: randomUUID(), directory: join(root, 'invocation'), cwd: repo, executable: process.execPath,
    args: ['-e', 'console.log(process.argv[1]);', JSON.stringify(reply)],
  } });

  const server = await service(root);
  t.after(() => server.close());
  const connection = await NativeConnection.connect({ address: server.address });
  t.after(() => connection.close());
  const binding = { address: server.address, namespace: server.namespace, identity: randomUUID(),
    taskQueue: factoryTaskQueue(store.temporalRouteForIntake(intake.id).state) };
  const path = process.env.PATH;
  process.env.PATH = [gitBashBin, powershellBin, path].join(delimiter);
  let release;
  try {
    release = store.claimRunner(binding);
    const owner = store.runnerOwner();
    const worker = await createFactoryWorker({ connection, ...binding, ...await factoryWorkflows(),
      activities: { executeInvocation: executeFixtureCommand, retainIntakeReply,
        acquireDispatchSlot: () => ({ admitted: true }), releaseDispatchSlot: () => {} } });
    await worker.runUntil(async () => {
      const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
      const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const args = [process.execPath, cli, 'intake', projectFile, messageFile, intake.id, '--state', root, '--json'];
      const command = '& ' + args.map(arg => "'" + arg.replaceAll("'", "''") + "'").join(' ') + '\nexit $LASTEXITCODE';
      const { stdout } = await execute(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
        env: { ...process.env, PATH: [powershellBin, gitBashBin, path].join(delimiter) }, windowsHide: true, timeout: 35_000,
      });
      const dispatched = JSON.parse(stdout);
      assert.ok(dispatched.temporalTurn?.runId);
      assert.equal(dispatched.pending, false);
      assert.deepEqual(dispatched.messages.at(-1), { role: 'assistant', content: reply.message });
      assert.deepEqual(store.runnerOwner(), owner);
    });
  } finally {
    release?.();
    process.env.PATH = path;
  }
});

test('CLI recovery starts, reuses and replaces the owned native Temporal worker', { skip: herdrCoreSkip || (process.platform !== 'win32' && 'Runner worker replacement is a Windows operation (worker-startup.mjs replaces old-protocol workers only on win32)') }, async () => {
  const core = process.env.HERDR_CORE_PATH;
  assert.ok(core, 'Native recovery needs the verified Herdr Core executable');
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-startup-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  const recoveryEnvironment = { ...process.env, HC_SESSION: `factory-test-${randomUUID()}`,
    XDG_STATE_HOME: join(root, 'hc-state'), XDG_CONFIG_HOME: join(root, 'hc-config'), HC_SETTLE_MS: '0' };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY',
    'HERDR_TEMPORAL_ADDRESS', 'HERDR_TEMPORAL_NAMESPACE']) delete recoveryEnvironment[key];
  const label = 'factory-state=' + root;
  const coreCommand = async (...args) => JSON.parse((await execute(core, [...args, '--json'],
    { env: recoveryEnvironment, windowsHide: true, timeout: 15_000 })).stdout);
  let server, workflow, planning, planningInvocation, activeRun, activeInvocation, passed = false, stopped = false;
  try {
    const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
    await new GitDelivery().command(repo, 'init', '-b', 'main');
    store.registerProject({ id: 'fixture', repo, target: 'main', checks: [] });
    assert.deepEqual(store.fenceDrainedRepository(repo, 'native-worker-proof'), []);
    assert.deepEqual(store.selectTemporalRoute(repo, 'native-worker-proof'), []);
    const intake = store.createIntake('fixture', 'Retain a paused run');
    const ready = store.updateIntake(intake.id, intake.revision, {
      ready: true, pending: false, brief: { outcome: caseOutcome('Stay paused until a human resumes','No launch before resume.'), acceptance: ['No launch'], dependencies: [] },
    });
    const route = store.temporalRouteForIntake(intake.id);
    server = await service(root);
    const client = new Client({ connection: server.connection, namespace: server.namespace });
    const marker = join(root, 'unexpected-role-launch');
    const invocation = { id: randomUUID(), directory: join(root, 'invocation'), cwd: repo, executable: process.execPath, stdin: caseAssignmentInput(ready.brief),
      args: ['-e', 'require("node:fs").writeFileSync(process.argv[1], "unexpected");', marker] };
    workflow = await startRoutedAssignment(client.workflow, store, intake.id, ready.revision, factoryTaskQueue(route.state),
      [invocation, [], undefined, undefined, true]);
    const admittedRun = store.intake(intake.id).temporalAdmission.runId;
    const turn = store.createIntake('fixture', 'Retain a pending planning turn');
    const reply = { message: 'Review the fixture before delegating', notes: '', ready: false };
    planningInvocation = {
      id: randomUUID(), directory: join(root, 'planning-invocation'), cwd: repo, executable: process.execPath,
      args: ['-e', 'console.log(process.argv[1]);', JSON.stringify(reply)],
    };
    planning = await startRoutedIntakeTurn(client.workflow, store, turn.id, turn.revision, factoryTaskQueue(route.state), planningInvocation);
    const planningRun = store.intake(turn.id).temporalTurn.runId;
    store.setTemporalAdmissionControl(turn.id, 'native-worker-proof', 0, true);
    const recover = async (id, env = recoveryEnvironment) => JSON.parse((await execute(process.execPath, [cli, 'run', '--intake', id, '--state', root], {
      env,
      windowsHide: true, timeout: 35_000,
    })).stdout);
    assert.equal((await recover(turn.id)).worker, 'ready');
    const owner = store.runnerOwner();
    assert.equal(owner?.temporal?.address, server.address);
    await server.connection.withDeadline(Date.now() + 20_000, () => planning.result());
    assert.equal((await planning.describe()).runId, planningRun);
    const reconciled = await reconcileIntakeTurn(client.workflow, store, turn.id);
    assert.equal(reconciled.pending, false);
    assert.deepEqual(reconciled.messages.at(-1), { role: 'assistant', content: reply.message });
    assert.equal((await workflow.query('controlState')).phase, 'Paused');
    assert.equal((await recover(intake.id)).worker, 'ready');
    assert.deepEqual(store.runnerOwner(), owner);
    assert.equal((await workflow.describe()).runId, admittedRun);
    assert.throws(() => store.claimRunner(), /already running/);

    const writes = join(root, 'writes'), releaseWriter = join(root, 'release-writer');
    activeInvocation = { id: randomUUID(), directory: join(root, 'active-invocation'), cwd: repo, executable: process.execPath,
      args: ['-e', `const fs=require('node:fs');fs.appendFileSync(process.argv[1],'write');
        const wait=setInterval(()=>{if(fs.existsSync(process.argv[2]))clearInterval(wait);},100);`, writes, releaseWriter] };
    activeRun = await client.workflow.start('invocationProof', { workflowId: activeInvocation.id, taskQueue: owner.temporal.taskQueue,
      args: [activeInvocation] });
    const childFile = join(activeInvocation.directory, 'child.json');
    await until(() => existsSync(writes) && existsSync(childFile), 'The original native writer did not start');
    const child = readFileSync(childFile, 'utf8'), { childPid, childIdentity } = JSON.parse(child);
    const activityFor = async () => (await activeRun.describe()).raw.pendingActivities?.find(activity =>
      activity.activityType?.name === 'executeInvocation' && activity.lastHeartbeatTime);
    const originalActivity = await until(activityFor, 'The original Activity sent no heartbeat');

    // Retain the real worker's process and queue ownership with the protocol used before worker recovery was introduced.
    const previous = { ...owner, protocol: 91 };
    const database = new DatabaseSync(join(root, 'factory.sqlite'));
    try {
      assert.equal(database.prepare('UPDATE runner_lock SET owner = ? WHERE id = 1 AND owner = ?')
        .run(JSON.stringify(previous), JSON.stringify(owner)).changes, 1);
    } finally { database.close(); }
    assert.equal(processIdentity(previous.pid), previous.identity);
    await assert.rejects(recover(intake.id, { ...recoveryEnvironment, HERDR_TEMPORAL_ADDRESS: '127.0.0.1:1' }),
      /owned Factory worker is bound to a different runtime/);
    assert.equal(processIdentity(previous.pid), previous.identity);
    await assert.rejects(recover(intake.id, { ...recoveryEnvironment, COPILOT_HOME: join(root, 'other-provider-home') }),
      /different native launch environment/);
    assert.equal(processIdentity(previous.pid), previous.identity);
    assert.equal(processIdentity(childPid), childIdentity);
    assert.equal((await recover(intake.id)).worker, 'ready');
    const replacement = store.runnerOwner();
    assert.equal(replacement.protocol, TEMPORAL_WORKER_PROTOCOL);
    assert.notEqual(replacement.temporal.identity, previous.temporal.identity);
    assert.notEqual(processIdentity(previous.pid), previous.identity);
    assert.equal((await workflow.describe()).runId, admittedRun);
    assert.equal((await workflow.query('controlState')).phase, 'Paused');
    assert.equal(existsSync(marker), false);
    await until(async () => {
      const activity = await activityFor();
      return activity?.activityId === originalActivity.activityId && activity.attempt > originalActivity.attempt;
    }, 'The replacement did not retry the retained Activity');
    assert.equal(processIdentity(childPid), childIdentity);
    assert.equal(readFileSync(childFile, 'utf8'), child);
    writeFileSync(releaseWriter, 'continue');
    assert.equal((await server.connection.withDeadline(Date.now() + 20_000, () => activeRun.result())).exitCode, 0);
    assert.equal(readFileSync(writes, 'utf8'), 'write');
    const planningStatus = async (env = recoveryEnvironment) => JSON.parse((await execute(process.execPath,
      [cli, 'status', '--intake', turn.id, '--state', root], { env, windowsHide: true, timeout: 15_000 })).stdout);
    const selectedPlanning = await planningStatus();
    assert.equal(selectedPlanning.workflowType, 'intakeTurnWorkflow');
    assert.equal(selectedPlanning.runId, planningRun);
    assert.equal(selectedPlanning.status, 'COMPLETED');
    assert.ok(selectedPlanning.history.events > 0);
    await workflow.cancel();
    await assert.rejects(workflow.result(), error => error.cause?.name === 'CancelledFailure');
    console.log(JSON.stringify({ worker: replacement.temporal.identity, goal: admittedRun, planning: planningRun }));
    passed = true;
  } finally {
    try {
      for (const run of [workflow, passed ? undefined : planning, passed ? undefined : activeRun]) {
        if (run) await server.connection.withDeadline(Date.now() + 5_000, () => run.cancel())
          .catch(error => console.error('Fixture cancellation:', error.message));
      }
      const { terminals } = await coreCommand('ls', '--all', '--label', label);
      for (const { address } of terminals) {
        let detail = await coreCommand('get', address);
        assert.equal(detail.labels?.['factory-state'], root);
        if (detail.state === 'live') await coreCommand('kill', address);
        const deadline = Date.now() + 10_000;
        while (detail.state !== 'finished' && Date.now() < deadline) {
          await delay(100);
          detail = await coreCommand('get', address);
        }
        assert.equal(detail.state, 'finished');
        await coreCommand('rm', address);
      }
      for (const invocation of [planningInvocation, activeInvocation].filter(Boolean)) {
        const adapter = new HerdrAdapter(core, recoveryEnvironment);
        const observed = await adapter.find(invocation);
        if (existsSync(join(invocation.directory, 'invocation.json'))) {
          await adapter.stop(observed ?? { id: invocation.id, directory: invocation.directory, address: '' });
        }
        if (observed) await coreCommand('rm', observed.address);
      }
      stopped = true;
    } finally {
      try {
        try { await execute(core, ['server', 'stop'], { env: recoveryEnvironment, windowsHide: true, timeout: 15_000 }); }
        finally { await server?.close(); }
      }
      finally {
        store.close();
        if (passed && stopped) rmSync(root, { recursive: true, force: true });
        else console.error('Native recovery fixture retained at', root);
      }
    }
  }
});

test('native console cold-start provisions Compose and reuses the ready Worker', {
  skip: herdrCoreSkip || dockerCiSkip || (process.platform !== 'win32' ? 'needs native Windows' : process.env.HERDR_TEMPORAL_NATIVE_COMPOSE_STARTUP !== '1' && 'opt-in: needs a dedicated empty Docker engine (DOCKER_HOST) and HERDR_TEMPORAL_NATIVE_COMPOSE_STARTUP=1'),
  timeout: 240_000,
}, async t => {
  const core = process.env.HERDR_CORE_PATH;
  assert.ok(core, 'Use the pinned Herdr Core executable');
  assert.match(process.env.DOCKER_HOST ?? '', /^tcp:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
  assert.equal(process.env.DOCKER_CONTEXT, undefined);
  const docker = async (...args) => (await execute('docker', args, { windowsHide: true, timeout: 20_000 })).stdout.trim();
  assert.equal(await docker('info', '--format', '{{.OSType}}'), 'linux');
  assert.equal(await docker('ps', '--all', '--quiet'), '', 'Use a dedicated empty Docker engine');
  assert.equal(await docker('volume', 'ls', '--quiet'), '', 'Use a dedicated empty Docker volume store');

  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-compose-startup-'));
  const repo = join(root, 'repo');
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  const previousEnvironment = process.env;
  const label = 'factory-state=' + root;
  process.env = { ...previousEnvironment, HC_SESSION: `factory-test-${randomUUID()}`, XDG_STATE_HOME: join(root, 'hc-state'),
    XDG_CONFIG_HOME: join(root, 'hc-config'), LOCALAPPDATA: join(root, 'localappdata') };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY',
    'HERDR_TEMPORAL_ADDRESS', 'HERDR_TEMPORAL_NAMESPACE', 'HERDR_TEMPORAL_DB_PASSWORD', 'COMPOSE_PROJECT_NAME']) delete process.env[key];
  const directory = join(process.env.LOCALAPPDATA, 'crucible', 'temporal');
  const credential = join(directory, 'postgres-password');
  const coreCommand = async (...args) => JSON.parse((await execute(core, [...args, '--json'],
    { windowsHide: true, timeout: 15_000 })).stdout);
  try {
    mkdirSync(repo);
    const git = new GitDelivery();
    await git.command(repo, 'init', '-b', 'main');
    store.registerProject({ id: 'cold-start', repo, target: 'main', checks: [] });
    assert.deepEqual(store.fenceDrainedRepository(repo, 'cold-start'), []);
    assert.deepEqual(store.selectTemporalRoute(repo, 'cold-start'), []);
    assert.equal(existsSync(credential), false);
    assert.equal(store.runnerOwner(), undefined);

    const plan = async sequence => {
      const intake = store.createIntake('cold-start', `Read the fixture ${sequence}`);
      const reply = { message: `Planning reply ${sequence}`, notes: '', ready: false };
      const id = randomUUID();
      store.updateIntake(intake.id, intake.revision, { temporalTurnInvocation: {
        id, directory: join(root, 'invocations', id), cwd: repo, executable: process.execPath,
        args: ['-e', 'console.log(process.argv[1]);', JSON.stringify(reply)],
      } });
      const result = await processConsoleTurn(store, root, intake.id, AbortSignal.timeout(200_000));
      assert.equal(result.pending, false);
      assert.deepEqual(result.messages.at(-1), { role: 'assistant', content: reply.message });
      assert.ok(result.temporalTurn?.runId);
      return result.temporalTurn;
    };

    const first = await plan(1);
    const owner = store.runnerOwner();
    assert.equal(processIdentity(owner.pid), owner.identity);
    assert.equal(first.address, owner.temporal.address);
    assert.equal(first.taskQueue, factoryTaskQueue(store.temporalRouteForRepository(repo).state));
    const connection = await connectFixture(first.address);
    try { assert.equal(await workerReady(connection, owner.temporal), true); }
    finally { await connection.close(); }

    const { run } = localTemporalDeployment({ directory });
    const containers = () => ['postgres', 'temporal'].map(service => run('ps', '--quiet', service).trim());
    const initial = containers();
    for (const container of initial) {
      assert.match(container, /^[a-f0-9]{64}$/);
      assert.equal(await docker('container', 'inspect', '--format', '{{.State.Health.Status}}', container), 'healthy');
    }
    const password = readFileSync(credential, 'utf8');
    assert.match(password, /^[a-f0-9]{64}$/);
    const second = await plan(2);
    assert.notEqual(second.runId, first.runId);
    assert.equal(second.address, first.address);
    assert.deepEqual(store.runnerOwner(), owner);
    assert.deepEqual(containers(), initial);
    assert.ok(readFileSync(credential, 'utf8') === password, 'Reuse the retained database credential');
    assert.equal(await git.command(repo, 'status', '--porcelain'), '');
    t.diagnostic(JSON.stringify({ runs: [first.runId, second.runId], worker: owner.temporal.identity, containers: initial }));
  } finally {
    try {
      const { terminals } = await coreCommand('ls', '--all', '--label', label);
      for (const { address } of terminals) {
        const detail = await coreCommand('get', address);
        assert.equal(detail.labels?.['factory-state'], root);
        if (detail.state === 'live') await coreCommand('keys', address, 'ctrl+c');
        await until(async () => (await coreCommand('get', address)).state === 'finished', 'Worker did not exit');
        await coreCommand('rm', address);
      }
    } finally {
      try { await execute(core, ['server', 'stop'], { windowsHide: true, timeout: 15_000 }); }
      finally {
        try { if (existsSync(credential)) localTemporalDeployment({ directory }).run('down', '--volumes'); }
        finally { store.close(); process.env = previousEnvironment; }
      }
    }
  }
});
