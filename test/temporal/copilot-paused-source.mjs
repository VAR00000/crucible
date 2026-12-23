import '../require-harness.ts';
// Opt-in qualification. Only the explicit live mode can issue one prompt per owned invocation.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { Context } from '@temporalio/activity';
import { Client } from '@temporalio/client';
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { GitDelivery } from '../../src/project/git.ts';
import { HerdrAdapter } from '../../src/agents/herdr.ts';
import { nativeWorkerPrompt } from '../../src/agents/native-worker.ts';
import { nativeModelArgs } from '../../src/agents/native-model.ts';
import { retainedNativeModel } from '../../src/agents/native-worker-model.ts';
import { processIdentity } from '../../src/platform/process-identity.ts';
import { roleResult } from '../../src/checks/role-result.ts';
import { requestWorkerModelRead } from '../../src/agents/worker-model-observation.ts';
import { assertHistoryPrefix } from '../live/copilot-effort-continuation.ts';
import { assertNoCopilotModelWork } from '../live/copilot-effort-evidence.ts';
import { copilotEffortPlugin } from '../live/copilot-effort-plugin.ts';
import { writeCopilotMetadataGate } from '../live/copilot-metadata-gate.ts';
import { verifySourcePause } from './copilot-paused-source-evidence.mjs';
import { assertRoutedCopilotModelProgress, auditRoutedCopilotTurn } from '../live/copilot-routed-prompt.ts';
import { assertCopilotInvocationPolicy, assertCopilotTestPolicy, prepareCopilotTestPolicy } from '../live/copilot-test-policy.ts';
import { testModel } from '../live/model-policy.ts';
import { publicPolicyDigest } from '../live/public-provider-policy.ts';
import * as activities from '../../src/temporal/activities.mjs';
import { service } from './service.mjs';

const exec = promisify(execFile);
const workflowsPath = fileURLToPath(new URL('../../src/temporal/workflows.ts', import.meta.url));
const inputMode = process.argv.includes('--live');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const digest = value => createHash('sha256').update(value).digest('hex');
Runtime.install({ logger: new DefaultLogger('WARN') });

function rows(bytes, live = false) {
  const lines = bytes.toString('utf8').split(/\r?\n/);
  if (live) lines.pop();
  return lines.filter(Boolean).map(JSON.parse);
}

async function waitFor(label, predicate, signal = AbortSignal.timeout(35_000)) {
  try {
    for (;;) {
      signal.throwIfAborted();
      const item = await predicate();
      if (item) return item;
      await setTimeout(100, undefined, { signal });
    }
  } catch (cause) { throw new Error(`Could not observe ${label}`, { cause }); }
}

test('a guarded native Copilot source session reopens after a durable pause', { timeout: 240_000 }, async t => {
  const { HERDR_TEMPORAL_COPILOT_EXECUTABLE: binary, HERDR_TEMPORAL_COPILOT_SCRATCH: scratch, HERDR_CORE_PATH: core } = process.env;
  assert.ok(process.platform === 'win32' && binary && core && scratch && isAbsolute(scratch));
  if (inputMode) assert.ok(!process.env.NODE_TEST_CONTEXT && !process.env.HERDR_FACTORY_CHECK_OWNER,
    'Run live mode directly with fresh guarded preparation');
  const root = mkdtempSync(join(realpathSync.native(scratch), 'cp-'));
  const priorEnv = { ...process.env };
  const launched = new Map();
  let policy, server, connection, coreEnvironment, adapter;
  t.after(async () => {
    const failures = [];
    for (const { invocation } of launched.values()) {
      try { await stop(invocation); } catch (error) { failures.push(error); }
    }
    await Promise.allSettled([connection?.close(), server?.close(), coreEnvironment &&
      exec(core, ['server', 'stop'], { env: coreEnvironment, timeout: 15_000, windowsHide: true })])
      .then(settled => failures.push(...settled.filter(result => result.status === 'rejected').map(result => result.reason)));
    for (const name of Object.keys(process.env)) if (!(name in priorEnv)) delete process.env[name];
    Object.assign(process.env, priorEnv);
    if (failures.length) throw new AggregateError(failures, `Owned stop unresolved; scratch retained at ${root}`);
    assert.equal(realpathSync.native(root), root);
    rmSync(root, { recursive: true, force: true });
  });

  policy = await prepareCopilotTestPolicy(binary);
  t.diagnostic(`Fresh Copilot policy ${policy.policyRoot}`);
  const id = randomUUID(), repo = join(root, 'repo'), git = new GitDelivery();
  const baseline = 'Original documentation.\n', draft = 'Draft written by the native source tool.\n';
  const humanEdit = `${draft}Human note made while the assignment was paused ${randomUUID()}.\n`;
  mkdirSync(repo);
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'README.md'), baseline);
  await git.command(repo, 'add', 'README.md');
  await git.command(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
  const base = await git.candidate(repo);
  const work = await git.create({ id, repo, target: 'main' }, id, join(root, 'source'));
  const source = join(work.path, 'README.md');
  const journal = join(policy.home, 'session-state', id, 'events.jsonl');
  const grant = join(root, 'grant.json'), control = join(root, 'tool-control.json'), receipt = join(policy.policyRoot, 'paused-source');
  const ready = join(policy.policyRoot, 'test-model-policy', 'ready.json');
  coreEnvironment = { ...process.env, HC_SESSION: 'factory-test-' + id, HC_SETTLE_MS: '0',
    XDG_STATE_HOME: join(root, 'hc-state'), XDG_CONFIG_HOME: join(root, 'hc-config'), COPILOT_HOME: policy.home, LOCALAPPDATA: policy.app };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) {
    delete coreEnvironment[key];
    delete process.env[key];
  }
  Object.assign(process.env, coreEnvironment);
  adapter = new HerdrAdapter(core, coreEnvironment);
  const gate = writeCopilotMetadataGate(join(root, 'gate'), { executable: binary, args: [] }, { session: id, reasoning: 'low' });
  const fence = copilotEffortPlugin(root, 'routed', work.path, root, { session: id, grant, ready,
    sourcePause: { control, receipt, baseline, draft } });
  const manifest = join(fence, 'plugin.json'), module = join(fence, 'com.github.copilot/extensions/effort-probe/extension.mjs');
  const guardFiles = [...gate.files, ...[manifest, module, fileURLToPath(new URL('../live/copilot-routed-prompt.ts', import.meta.url))]
    .map(path => ({ path, sha256: publicPolicyDigest(path) }))];
  const verifyGuard = () => {
    assertCopilotTestPolicy(policy);
    assert.equal(gate.nativeHash, policy.sha256);
    for (const file of guardFiles) assert.equal(publicPolicyDigest(file.path), file.sha256);
  };
  const command = { executable: gate.command.executable, args: [...gate.command.args, '--no-auto-update', '--plugin-dir',
    join(policy.policyRoot, 'test-model-policy'), '--plugin-dir', fence] };
  const owner = { id, directory: join(root, 'author'), cwd: work.path, executable: command.executable,
    args: nativeModelArgs([...command.args, '--no-ask-user', '--yolo'], testModel),
    nativeCopilot: true, backend: { cli: 'copilot', model: testModel.modelId, reasoning: 'low' }, backendCommand: command,
    modelObservation: 1, codebaseMemory: false, timeoutMs: 0, agent: { role: 'developer', name: 'Guarded source fixture' },
    stdin: 'Call factory_pause_source exactly once. Its first call writes the controlled draft, then the controller stops that invocation. ' +
      'If this assignment includes Recovery evidence, call the same tool once to read the current worktree and return its exact structured result. ' +
      'Use no other tools. Do not delegate, commit or publish.' };

  async function stop(invocation) {
    if (!existsSync(join(invocation.directory, 'containment-required.json'))) return;
    const handle = await adapter.find(invocation) ?? { ...invocation, address: `retained:${invocation.id}` };
    await adapter.stop(handle);
    assert.equal(adapter.inspectInvocationProcesses(invocation), 'NO_LIVE_PROCESSES');
    return handle;
  }

  const open = async port => {
    server = await service(root, { port });
    connection = await NativeConnection.connect({ address: server.address });
    const worker = await createFactoryWorker({ connection, taskQueue: id, workflowsPath, activities: {
      ...activities,
      async executeInvocation(invocation) {
        verifyGuard();
        assert.equal(invocation.cwd, owner.cwd);
        assert.equal(invocation.executable, owner.executable);
        assert.deepEqual(invocation.args, invocation.id === id ? owner.args : nativeModelArgs(owner.args, testModel));
        assert.deepEqual(invocation.backend, owner.backend);
        assert.ok(!launched.has(invocation.id) && launched.size < 2, 'Unexpected repeated source launch');
        const request = randomUUID();
        mkdirSync(invocation.directory, { recursive: true });
        requestWorkerModelRead(invocation.directory, id, request);
        launched.set(invocation.id, { invocation, request, signal: Context.current().cancellationSignal });
        return activities.executeInvocation(invocation);
      },
    } });
    return { client: new Client({ connection: server.connection }), worker };
  };

  async function readyOwner(invocation) {
    const entry = launched.get(invocation.id), child = join(invocation.directory, 'child.json');
    const joinedPath = join(root, `routed-joined-${id}.json`);
    if (!entry || ![gate.receipt, child, joinedPath, ready].every(existsSync)) return;
    const [launch, childInfo, joined, delegate] = [gate.receipt, child, joinedPath, ready].map(read);
    const model = retainedNativeModel(invocation.directory, id, entry.request);
    const prompt = nativeWorkerPrompt(invocation.directory);
    if (launch.wrapperPid !== childInfo.childPid || launch.promptSha256 !== digest(prompt) ||
        !model || processIdentity(joined.pid) !== joined.identity || delegate.session !== id) return;
    assert.equal(launch.session, id);
    assert.equal(launch.initialPromptRemoved, true);
    assert.equal(processIdentity(launch.nativePid), launch.nativeIdentity);
    assert.equal(launch.wrapperIdentity, childInfo.childIdentity);
    assert.deepEqual(model, testModel);
    assert.deepEqual({ modelId: joined.choice.modelId, reasoningEffort: joined.choice.reasoningEffort }, testModel);
    assert.ok(delegate.agents.includes('general-purpose'));
    const loaded = read(join(root, `routed-loaded-${joined.pid}.json`));
    assert.equal(loaded.manifestSha256, publicPolicyDigest(manifest));
    assert.equal(loaded.moduleSha256, publicPolicyDigest(module));
    const handle = await adapter.find(invocation);
    if (!handle || adapter.inspectInvocationProcesses(invocation) !== 'LIVE') return;
    return { entry, handle, joined, prompt };
  }

  async function issuePrompt(native, stage, observe) {
    assert.equal(inputMode, true);
    verifyGuard();
    assert.equal(existsSync(grant + '.claimed'), false);
    assert.equal(await git.command(work.path, 'rev-parse', 'HEAD'), base);
    assert.equal(readFileSync(source, 'utf8'), stage === 'draft' ? baseline : humanEdit);
    assert.equal((await adapter.find(native.entry.invocation))?.address, native.handle.address);
    assert.equal(adapter.inspectInvocationProcesses(native.entry.invocation), 'LIVE');
    const signal = AbortSignal.any([native.entry.signal, AbortSignal.timeout(65_000)]);
    const revoke = () => rmSync(grant, { force: true });
    signal.addEventListener('abort', revoke, { once: true });
    try {
      signal.throwIfAborted();
      const sha256 = digest(native.prompt);
      writeFileSync(control, JSON.stringify({ stage, sha256 }));
      writeFileSync(grant, JSON.stringify({ session: id, sha256 }), { flag: 'wx' });
      await exec(core, ['send', '--json', '--force', native.handle.address, native.prompt],
        { env: coreEnvironment, windowsHide: true, timeout: 15_000, signal });
      await observe(signal);
      assert.deepEqual(read(grant + '.claimed'), { session: id, sha256 });
    } finally { signal.removeEventListener('abort', revoke); revoke(); }
  }

  let workflow, runId, stopped, firstNative, renewed;
  const bounded = (callback, ms = 7000) => server.connection.withDeadline(Date.now() + ms, callback);
  const update = (paused, expectedRevision) => bounded(() => workflow.executeUpdate('setAssignmentPaused', { args: [{ paused, expectedRevision }] }));
  const describe = () => bounded(() => workflow.describe());
  const query = () => bounded(() => workflow.query('controlState'));
  const replay = async label => {
    const history = await bounded(() => workflow.fetchHistory(), 10_000);
    if (inputMode) writeFileSync(`${receipt}-${label}-history.json`, JSON.stringify(history));
    await Worker.runReplayHistory({ workflowsPath }, history, id);
  };
  const first = await open();
  await first.worker.runUntil(async () => {
    workflow = await bounded(() => first.client.workflow.start('invocationProof', { workflowId: id, taskQueue: id, args: [owner] }));
    runId = workflow.firstExecutionRunId;
    firstNative = await waitFor('the first pinned native source owner', () => readyOwner(owner));
    assertNoCopilotModelWork(firstNative.joined.events);
    assertNoCopilotModelWork(rows(readFileSync(journal), true));
    if (!inputMode) {
      await bounded(() => workflow.cancel());
      await assert.rejects(server.connection.withDeadline(Date.now() + 15_000, () => workflow.result()), /cancel/i);
      assert.equal(existsSync(grant + '.claimed'), false);
      assertNoCopilotModelWork(rows(readFileSync(journal)));
      return;
    }
    await issuePrompt(firstNative, 'draft', signal => waitFor('the live draft and provider checkpoint', () => {
      assertRoutedCopilotModelProgress(rows(readFileSync(journal), true));
      return existsSync(receipt + '-draft.json') && existsSync(join(owner.directory, 'native-checkpoint.json'));
    }, signal));
    assert.equal(readFileSync(source, 'utf8'), draft);
    assert.deepEqual(await update(true, 0), { controlRevision: 1, pausedByUser: true, phase: 'Pausing' });
    assert.equal((await adapter.observe(firstNative.handle)).state, 'running');
    const handle = await stop(owner);
    assert.equal((await adapter.observe(handle)).state, 'interrupted');
    await waitFor('the explicit pause', async () => (await query()).phase === 'Paused');
    stopped = readFileSync(journal);
    assertCopilotInvocationPolicy(owner.directory, policy);
    renameSync(grant + '.claimed', receipt + '-first-claim.json');
    writeFileSync(source, humanEdit);
    assert.equal(await git.candidate(repo), base);
  });
  await replay('paused');
  if (!inputMode) return;
  const port = server.port;
  await connection.close();
  connection = undefined;
  await server.close();
  server = undefined;

  const replacement = await open(port);
  workflow = replacement.client.workflow.getHandle(id, runId, { followRuns: false });
  await replacement.worker.runUntil(async () => {
    assert.equal((await describe()).runId, runId);
    const { phase, pausedByUser, controlRevision } = await query();
    assert.deepEqual({ phase, pausedByUser, controlRevision }, { phase: 'Paused', pausedByUser: true, controlRevision: 1 });
    assert.equal(launched.size, 1);
    assert.equal(readFileSync(source, 'utf8'), humanEdit);
    await update(false, 1);
    renewed = await waitFor('one renewed invocation', () => [...launched.values()].find(item => item.invocation.id !== id)?.invocation);
    assert.deepEqual(renewed.nativeResume, { provider: 'copilot', session: id, path: journal, invocation: id, directory: owner.directory, required: true });
    const resumed = await waitFor('the reopened native source owner', () => readyOwner(renewed));
    assert.notEqual(resumed.joined.identity, firstNative.joined.identity);
    assertHistoryPrefix(stopped, readFileSync(journal));
    assertNoCopilotModelWork(rows(readFileSync(journal).subarray(stopped.length), true));
    assert.match(readFileSync(join(renewed.directory, 'stdin.txt'), 'utf8'), /Recovery evidence/);
    await issuePrompt(resumed, 'reopen', signal => waitFor('the retained source readback', async () => {
      assertRoutedCopilotModelProgress([rows(stopped)[0], ...rows(readFileSync(journal).subarray(stopped.length), true)]);
      return (await describe()).status.name !== 'RUNNING';
    }, signal));
    const result = await server.connection.withDeadline(Date.now() + 10_000, () => workflow.result());
    assert.equal(result.state, 'completed');
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.execution.nativeResume, renewed.nativeResume);
    assert.equal(adapter.inspectInvocationProcesses(renewed), 'NO_LIVE_PROCESSES');
    assertCopilotInvocationPolicy(renewed.directory, policy);
    assert.deepEqual(roleResult(renewed.directory), { observed: humanEdit });
    assert.equal(readFileSync(source, 'utf8'), humanEdit);
    assert.equal(await git.candidate(repo), base);
    assert.equal(await git.command(work.path, 'rev-parse', 'HEAD'), base);
    assert.equal(await git.command(work.path, 'status', '--porcelain'), 'M README.md');
    assert.equal(launched.size, 2);
    const final = readFileSync(journal);
    assertHistoryPrefix(stopped, final);
    const firstEvents = rows(stopped), resumedEvents = rows(final.subarray(stopped.length));
    const initialAudit = auditRoutedCopilotTurn(firstEvents), resumedAudit = auditRoutedCopilotTurn([firstEvents[0], ...resumedEvents]);
    assert.equal(initialAudit.delegates + resumedAudit.delegates, 0);
    await replay('completed');
    verifySourcePause({ firstEvents, resumedEvents, first: read(receipt + '-draft.json'), reopened: read(receipt + '-reopen.json'),
      session: id, draft, humanEdit });
    writeFileSync(receipt + '-proof.json', JSON.stringify({ runId, session: id, first: owner.id, resumed: renewed.id,
      source: base, stoppedBytes: stopped.length, sha256: digest(final), initialAudit, resumedAudit }));
    t.diagnostic(readFileSync(receipt + '-proof.json', 'utf8'));
  });
});
