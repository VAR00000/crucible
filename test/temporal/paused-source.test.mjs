import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { Client } from '@temporalio/client';
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { captureInstructions } from '../../src/contracts/engineering-skills.ts';
import { GitDelivery } from '../../src/project/git.ts';
import { HerdrAdapter } from '../../src/agents/herdr.ts';
import * as activities from '../../src/temporal/activities.mjs';
import { privateTemporalService } from './service.mjs';

Runtime.install({ logger: new DefaultLogger('WARN') });
const workflowsPath = fileURLToPath(new URL('../../src/temporal/workflows.ts', import.meta.url));
const read = file => JSON.parse(readFileSync(file, 'utf8'));

async function waitFor(description, inspect) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const value = await inspect();
    if (value) return value;
    await setTimeout(100);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

function* containedLaunchDirectories(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.isSymbolicLink() && entry.name !== '.git') {
      yield* containedLaunchDirectories(join(directory, entry.name));
    }
  }
  if (existsSync(join(directory, 'containment-required.json'))) yield directory;
}

test('a paused native source assignment reopens its stopped session after Temporal restart', { skip: herdrCoreSkip }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-paused-source-'));
  const repo = join(root, 'repo'), home = join(root, 'copilot'), git = new GitDelivery(), adapter = new HerdrAdapter();
  const previousHome = process.env.COPILOT_HOME;
  process.env.COPILOT_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.COPILOT_HOME;
    else process.env.COPILOT_HOME = previousHome;
  });
  mkdirSync(repo);
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Proof');
  await git.command(repo, 'config', 'user.email', 'proof@example.invalid');
  await git.command(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'README.md'), 'Baseline');
  await git.command(repo, 'add', 'README.md');
  await git.command(repo, 'commit', '-m', 'baseline');
  const draft = 'Draft with a human edit made during the verified pause';
  const complete = `${draft}\nComplete usage example`;
  const check = `require('node:assert/strict').equal(require('node:fs').readFileSync('README.md','utf8'),${JSON.stringify(complete)});`;
  const project = { id: 'paused-source', repo, target: 'main', checks: [
    { name: 'documentation', kind: 'test', executable: process.execPath, args: ['-e', check] },
  ] };
  const base = await git.target(project);
  const workspace = await git.create(project, randomUUID(), join(root, 'owner'));
  const source = join(workspace.path, 'README.md');
  const id = randomUUID(), script = join(root, 'author.cjs'), launches = join(root, 'launches');
  const directory = join(root, 'author'), journal = join(home, 'session-state', id, 'events.jsonl');
  const owner = { id, directory, cwd: workspace.path, executable: process.execPath, args: [script],
    stdin: 'Complete the documentation.', nativeCopilot: true, codebaseMemory: false, timeoutMs: 60_000,
    // A native role guard needs the captured instructions (mvp-native-hooks.ts).
    instructions: captureInstructions(root),
    agent: { role: 'developer', name: 'Native source fixture' } };
  writeFileSync(script, String.raw`
    const fs = require('node:fs'), path = require('node:path'), git = require('node:child_process');
    const assert = require('node:assert/strict');
    const arg = name => process.argv[process.argv.indexOf(name) + 1];
    const session = arg('--session-id'), prompt = arg('-i');
    const journal = path.join(process.env.COPILOT_HOME, 'session-state', session, 'events.jsonl');
    const event = (type, data) => fs.appendFileSync(journal, JSON.stringify({ type, data }) + '\n');
    const initial = process.argv.includes('--name');
    fs.appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ initial, session, directory: arg('--add-dir') }) + '\n');
    assert.equal(session, ${JSON.stringify(id)});
    if (initial) {
      assert.equal(fs.existsSync(journal), false);
      fs.mkdirSync(path.dirname(journal), { recursive: true });
      event('session.start', { sessionId: session, copilotVersion: '1.0.105', context: { cwd: process.cwd() } });
      event('user.message', { content: prompt });
      fs.writeFileSync('README.md', 'Draft');
    } else {
      assert.equal(fs.readFileSync('README.md', 'utf8'), ${JSON.stringify(draft)});
      assert.equal(fs.readFileSync(journal, 'utf8'), fs.readFileSync(${JSON.stringify(join(root, 'stopped-journal'))}, 'utf8'));
      assert.match(fs.readFileSync(path.join(arg('--add-dir'), 'stdin.txt'), 'utf8'), /Recover the interrupted native assignment/);
      event('session.resume', { sessionId: session });
      event('user.message', { content: prompt });
      fs.writeFileSync('README.md', ${JSON.stringify(complete)});
      git.execFileSync('git', ['add', 'README.md']);
      git.execFileSync('git', ['commit', '-m', 'Complete the usage example']);
      const candidate = git.execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      event('assistant.message', { content: JSON.stringify({ candidate }) });
      event('assistant.turn_end', { turnId: 'documented' });
    }
    process.stdin.setRawMode(true);
    process.stdin.on('data', data => { if (data.toString().includes('/exit')) process.exit(0); });
  `);
  const verifier = { id: randomUUID(), directory: join(root, 'reviewer'), cwd: workspace.path, executable: process.execPath,
    args: ['-e', `${check}const candidate=require('node:child_process').execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
      console.log(JSON.stringify({candidate,pass:true,findings:[],evidence:['Inspected the example and retained edit']}));`] };

  let server, connection, workflow, runId;
  const openWorker = async port => {
    server = await privateTemporalService(root, { port });
    connection = await NativeConnection.connect({ address: server.address });
    const client = new Client({ connection: server.connection });
    const worker = await createFactoryWorker({ connection, taskQueue: id, workflowsPath, activities });
    return { client, worker };
  };
  const setPaused = (paused, expectedRevision) => workflow.executeUpdate('setAssignmentPaused', { args: [{ paused, expectedRevision }] });
  const initialLaunch = { initial: true, session: id, directory };
  const observedLaunches = () => readFileSync(launches, 'utf8').trim().split('\n').map(JSON.parse);
  try {
    const first = await openWorker();
    await first.worker.runUntil(async () => {
      workflow = await first.client.workflow.start('invocationProof', { workflowId: id, taskQueue: id,
        args: [owner, [], { invocation: verifier, project, base, deliver: true }] });
      runId = workflow.firstExecutionRunId;
      await waitFor('the dirty source and its native checkpoint', () => existsSync(join(directory, 'native-checkpoint.json')) && readFileSync(source, 'utf8') === 'Draft');
      assert.deepEqual(observedLaunches(), [initialLaunch]);
      const handle = await adapter.find(owner);
      assert.ok(handle);
      assert.equal((await adapter.observe(handle)).state, 'running');
      assert.deepEqual(await setPaused(true, 0), { controlRevision: 1, pausedByUser: true, phase: 'Pausing' });
      assert.equal((await adapter.observe(handle)).state, 'running', 'Pause waits for the reviewed leaf to reach a safe boundary');
      await adapter.stop(handle);
      await waitFor('the explicit pause', async () => (await workflow.query('controlState')).phase === 'Paused');
      assert.equal(adapter.inspectInvocationProcesses(owner), 'NO_LIVE_PROCESSES');
      assert.equal((await adapter.observe(handle)).state, 'interrupted');
      writeFileSync(join(root, 'stopped-journal'), readFileSync(journal));
      writeFileSync(source, draft);
      assert.equal(await git.target(project), base);
    });
    assert.equal((await workflow.describe()).status.name, 'RUNNING');
    await Worker.runReplayHistory({ workflowsPath }, await workflow.fetchHistory(), id);
    const port = server.port;
    await connection.close();
    connection = undefined;
    await server.close();
    server = undefined;

    const replacement = await openWorker(port);
    workflow = replacement.client.workflow.getHandle(id, runId, { followRuns: false });
    await replacement.worker.runUntil(async () => {
      assert.equal((await workflow.describe()).runId, runId);
      const { phase, pausedByUser, controlRevision } = await workflow.query('controlState');
      assert.deepEqual({ phase, pausedByUser, controlRevision }, { phase: 'Paused', pausedByUser: true, controlRevision: 1 });
      assert.equal((await workflow.query('resumeCheckpoint')).invocation.id, id);
      await assert.rejects(setPaused(false, 0), error => error.cause?.message === 'stale revision: current is 1');
      assert.deepEqual(observedLaunches(), [initialLaunch]);
      assert.equal(readFileSync(source, 'utf8'), draft);
      assert.equal(await git.target(project), base);
      assert.equal(existsSync(verifier.directory), false);
      assert.equal((await setPaused(false, 1)).controlRevision, 2);

      const result = await server.connection.withDeadline(Date.now() + 30_000, () => workflow.result());
      assert.equal(result.delivery?.status, 'delivered', JSON.stringify(result));
      const renewed = read(join(result.directory, 'invocation.json'));
      assert.notEqual(renewed.id, id);
      assert.equal(renewed.cwd, workspace.path);
      assert.deepEqual(renewed.nativeResume, { provider: 'copilot', session: id, path: journal, invocation: id, directory, required: true });
      assert.deepEqual(observedLaunches(), [initialLaunch, { initial: false, session: id, directory: renewed.directory }]);
      assert.equal(adapter.inspectInvocationProcesses(renewed), 'NO_LIVE_PROCESSES');
      assert.equal(result.verification.status, 'passed');
      assert.equal(result.checks[0].exitCode, 0);
      assert.equal(result.integrationChecks[0].exitCode, 0);
      assert.equal(result.verification.candidate, await git.target(project));
      assert.equal(await git.command(repo, 'rev-list', '--count', `${base}..main`), '1');
      assert.deepEqual((await git.command(repo, 'reflog', '--format=%H', 'refs/heads/main')).split(/\r?\n/),
        [result.verification.candidate, base]);
      assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), complete);
      await Worker.runReplayHistory({ workflowsPath }, await workflow.fetchHistory(), id);
    });
  } finally {
    if (workflow && connection) {
      await server.connection.withDeadline(Date.now() + 5_000, () => workflow.cancel()).catch(() => {});
    }
    try {
      const failures = [];
      for (const directory of containedLaunchDirectories(root)) {
        try {
          const invocation = read(join(directory, 'invocation.json'));
          assert.equal(invocation.directory, directory);
          const handle = await adapter.find(invocation) ?? { ...invocation, address: `retained:${invocation.id}` };
          await adapter.stop(handle);
          assert.equal(adapter.inspectInvocationProcesses(invocation), 'NO_LIVE_PROCESSES');
        } catch (error) {
          failures.push(new Error(`Could not verify teardown of ${directory}`, { cause: error }));
        }
      }
      if (failures.length) throw new AggregateError(failures, 'Owned fixture teardown failed');
    } finally {
      try { await connection?.close(); }
      finally { await server?.close(); }
    }
  }
});
