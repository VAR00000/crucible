import '../require-harness.ts';
import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { Client } from '@temporalio/client';
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { assertQualifiedBackendVersion } from '../../src/agents/backend-preflight.ts';
import { GitDelivery } from '../../src/project/git.ts';
import { HerdrAdapter } from '../../src/agents/herdr.ts';
import { publishInvocationArtifact } from '../../src/contracts/invocation-input.ts';
import { processIdentity } from '../../src/platform/process-identity.ts';
import { roleResult } from '../../src/checks/role-result.ts';
import { probeNativeTestPolicy, writeNativeTestPolicy } from '../live/codex-test-policy.ts';
import { assertGuardedPublicCodex, writeGuardedCodexMetadataOnly } from '../live/codex-public-policy.ts';
import * as activities from '../../src/temporal/activities.mjs';
import { protectPrivateHome } from './codex-private-home.mjs';
import { privateTemporalService } from './service.mjs';

const executable = process.env.HERDR_TEMPORAL_NATIVE_CODEX;
const live = process.argv.includes('--live');
const qualifyRemote = live || process.argv.includes('--prepare');
const workflowsPath = fileURLToPath(new URL('../../src/temporal/workflows.ts', import.meta.url));
const sourceTool = fileURLToPath(new URL('./codex-source-tool.mjs', import.meta.url));
const exec = promisify(execFile);
const read = file => JSON.parse(readFileSync(file, 'utf8'));
Runtime.install({ logger: new DefaultLogger('WARN') });

async function waitFor(label, inspect) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const result = await inspect();
    if (result) return result;
    await setTimeout(75);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

function nativeReadiness(invocation, held = true) {
  const dir = invocation.directory;
  const files = ['native-session', 'native-checkpoint', 'native-context-source', 'native-ui'];
  if (!files.every(name => existsSync(join(dir, `${name}.json`)))) return;
  const [session, checkpoint, source, remoteFence] = files.map(name => read(join(dir, `${name}.json`)));
  assert.equal(session.id, invocation.id);
  assert.deepEqual({ provider: session.provider, model: session.model, reasoning: session.reasoning },
    { provider: 'codex', model: testModel.modelId, reasoning: 'low' });
  assertQualifiedBackendVersion('codex', session.version);
  assert.equal(checkpoint.id, invocation.id);
  assert.equal(checkpoint.session, session.session);
  assert.equal(source.path, checkpoint.path);
  assert.equal(source.session, session.session);
  if (held) {
    assert.equal(processIdentity(remoteFence.childPid), remoteFence.childIdentity);
    assert.equal(existsSync(join(dir, 'native-ui-ready.json')), false, 'The remote-client fence must withhold turn readiness');
  }
  return { session, source, checkpoint };
}

function verifyZeroTurns(invocation) {
  const rows = nativeEvents(invocation);
  assert.equal(rows.some(event => event.method.startsWith('turn/') || event.method === 'thread/tokenUsage/updated'), false);
  assert.equal(existsSync(join(invocation.directory, 'native-ui-ready.json')), false);
}

function nativeEvents(invocation) {
  return readFileSync(join(invocation.directory, 'codex-events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
}

function sourceToolReady(invocation, session) {
  return nativeEvents(invocation).some(event => event.method === 'mcpServer/startupStatus/updated' &&
    (event.params.name ?? event.params.serverName) === 'fixture_source' && event.params.status === 'ready' &&
    (event.params.threadId === undefined || event.params.threadId === session));
}

function removeNativeScratch(invocation) {
  const receipt = join(invocation.directory, 'native-environment.json');
  if (!existsSync(receipt)) return;
  const { temporary } = read(receipt);
  if (!existsSync(temporary)) return;
  const target = realpathSync.native(temporary);
  assert.equal(dirname(target).toLowerCase(), realpathSync.native(join(homedir(), 'AppData', 'Local', 'Temp')).toLowerCase());
  assert.match(basename(target), /^hf-cdx-[a-zA-Z0-9]+$/);
  assert.equal(basename(target).toLowerCase(), basename(temporary).toLowerCase());
  assert.equal(realpathSync.native(dirname(temporary)).toLowerCase(), dirname(target).toLowerCase());
  rmSync(target, { recursive: true, force: true });
}

test('Temporal reopens an interrupted Developer on the pinned native Codex app-server',
  { skip: herdrCoreSkip || (process.platform !== 'win32' ? 'needs native Windows' : !executable && 'opt-in: set HERDR_TEMPORAL_NATIVE_CODEX to a native Codex executable'), timeout: 180_000 }, async t => {
    assert.ok(process.env.HERDR_CORE_PATH, 'Set HERDR_CORE_PATH to the pinned Core executable');
    if (live) assert.ok(!process.env.NODE_TEST_CONTEXT && !process.env.HERDR_FACTORY_CHECK_OWNER,
      'Run the guarded live continuation directly, outside the deterministic test runner');
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'hf-temporal-codex-')));
    let safeToClean = true;
    t.after(() => {
      if (live && existsSync(join(root, 'codex/auth.json'))) rmSync(join(root, 'codex/auth.json'));
      if (!safeToClean) return;
      assert.equal(realpathSync.native(root), root);
      rmSync(root, { recursive: true, force: true });
    });
    const policy = writeNativeTestPolicy(root), repo = join(root, 'repo'), home = join(root, 'codex');
    const id = randomUUID(), git = new GitDelivery();
    mkdirSync(repo);
    mkdirSync(home);
    await git.command(repo, 'init', '-b', 'main');
    writeFileSync(join(repo, 'README.md'), 'Temporal Codex checkpoint fixture.\n');
    await git.command(repo, 'add', 'README.md');
    await git.command(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
    const base = await git.candidate(repo);
    const workspace = await git.create({ id, repo, target: 'main' }, id, join(root, 'source'));
    const source = join(workspace.path, 'README.md');
    const humanEdit = `Codex retained worktree note ${randomUUID()}.\n`;
    const scopedTool = qualifyRemote ? `\n[mcp_servers.fixture_source]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify([sourceTool, workspace.path])}\ncwd = ${JSON.stringify(workspace.path)}\nenabled_tools = ["read_readme"]\n` : '';
    writeFileSync(join(home, 'config.toml'), `cli_auth_credentials_store = 'file'\n[features]\nmulti_agent = false\n[projects.${JSON.stringify(workspace.path)}]\ntrust_level = 'trusted'\n${scopedTool}`);
    if (qualifyRemote) await protectPrivateHome(home);
    if (live) copyFileSync(join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json'), join(home, 'auth.json'), constants.COPYFILE_EXCL);
    Object.assign(process.env, { CODEX_HOME: home, HC_SESSION: 'factory-test-' + id, HC_SETTLE_MS: '0',
      XDG_STATE_HOME: join(root, 'hc-state'), XDG_CONFIG_HOME: join(root, 'hc-config') });
    for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) delete process.env[key];
    const adapter = new HerdrAdapter();
    const pinned = realpathSync.native(executable);
    const version = await exec(pinned, ['--version'], { windowsHide: true, timeout: 15_000 });
    assertQualifiedBackendVersion('codex', version.stdout.trim().replace(/^codex-cli /, ''));
    const grant = join(root, 'remote-grant.json');
    const guarded = await writeGuardedCodexMetadataOnly(root, policy, { executable: pinned, args: [] },
      qualifyRemote ? { path: grant, workspace: workspace.path, home, sourceTool } : undefined);
    if (qualifyRemote) await probeNativeTestPolicy(workspace.path, { executable: pinned, args: policy.args }, policy.catalog, true);
    await assert.rejects(exec(guarded.command.executable, ['exec', '--help'], { windowsHide: true, timeout: 15_000 }),
      /Metadata-only launch admits only version and authenticated app-server startup/);
    const owner = { id, directory: join(root, 'author'), cwd: workspace.path, ...guarded.command,
      backend: { cli: 'codex', model: testModel.modelId, reasoning: 'low' }, backendCommand: guarded.command, codexViewerRequired:true,
      stdin: live ? 'Call the read_readme tool from fixture_source exactly once. Return a JSON object with one key observed whose value is the exact returned text, including the final newline. Use no shell or other tools. Do not edit files, delegate or publish.' : 'Inspect the fixture session metadata only.',
      timeoutMs: 0, codebaseMemory: false,
      agent: { role: 'developer', name: 'Codex metadata-only Developer' } };
    const launched = new Map();
    let server, connection, workflow, runId, requiredBinding;
    const open = async port => {
      server = await privateTemporalService(root, { port });
      connection = await NativeConnection.connect({ address: server.address });
      const worker = await createFactoryWorker({ connection, taskQueue: id, workflowsPath, activities: {
        ...activities,
        async executeInvocation(invocation) {
          assertGuardedPublicCodex(guarded);
          assert.equal(invocation.executable, guarded.command.executable);
          assert.deepEqual(invocation.args, guarded.command.args);
          assert.deepEqual(invocation.backend, owner.backend);
          assert.equal(invocation.cwd, owner.cwd);
          assert.ok(!launched.has(invocation.id) && launched.size < 2, 'Unexpected repeated Codex launch');
          if (invocation.id !== id) assert.deepEqual(invocation.nativeResume, requiredBinding);
          launched.set(invocation.id, invocation);
          return activities.executeInvocation(invocation);
        },
      } });
      return { client: new Client({ connection: server.connection }), worker };
    };
    const stop = async invocation => {
      if (!existsSync(join(invocation.directory, 'containment-required.json'))) return;
      const handle = await adapter.find(invocation) ?? { ...invocation, address: `retained:${invocation.id}` };
      await adapter.stop(handle);
      assert.equal(adapter.inspectInvocationProcesses(invocation), 'NO_LIVE_PROCESSES');
      return handle;
    };
    const bounded = (callback, ms = 10_000) => server.connection.withDeadline(Date.now() + ms, callback);
    const update = (paused, expectedRevision) => bounded(() => workflow.executeUpdate('setAssignmentPaused', { args: [{ paused, expectedRevision }] }));
    const query = () => bounded(() => workflow.query('controlState'));
    const replay = async () => Worker.runReplayHistory({ workflowsPath }, await bounded(() => workflow.fetchHistory()), id);
    let original, stoppedBytes, renewed;
    safeToClean = false;
    try {
      const first = await open();
      await first.worker.runUntil(async () => {
        workflow = await bounded(() => first.client.workflow.start('invocationProof', { workflowId: id, taskQueue: id, args: [owner] }));
        runId = workflow.firstExecutionRunId;
        original = await waitFor('the initial native Codex checkpoint', () => nativeReadiness(owner));
        if (qualifyRemote) await waitFor('the native read-only source tool', () => sourceToolReady(owner, original.session.session));
        assert.equal(adapter.inspectInvocationProcesses(owner), 'LIVE');
        assert.deepEqual(await update(true, 0), { controlRevision: 1, pausedByUser: true, phase: 'Pausing' });
        const handle = await stop(owner);
        assert.equal((await adapter.observe(handle)).state, 'interrupted');
        await waitFor('the verified pause', async () => (await query()).phase === 'Paused');
        verifyZeroTurns(owner);
        stoppedBytes = readFileSync(original.source.path);
        requiredBinding = { provider: 'codex', session: original.session.session, path: original.source.path,
          invocation: id, directory: owner.directory, required: true, codexRollout: { identity: original.source.identity,
            bytes: stoppedBytes.length, sha256: createHash('sha256').update(stoppedBytes).digest('hex') } };
        if (live) writeFileSync(source, humanEdit);
      });
      await replay();
      const port = server.port;
      await connection.close();
      connection = undefined;
      await server.close();
      server = undefined;
      const replacement = await open(port);
      workflow = replacement.client.workflow.getHandle(id, runId, { followRuns: false });
      await replacement.worker.runUntil(async () => {
        assert.equal((await bounded(() => workflow.describe())).runId, runId);
        const control = await query();
        assert.equal(control.phase, 'Paused');
        assert.equal(control.pausedByUser, true);
        assert.equal(control.controlRevision, 1);
        assert.equal(launched.size, 1);
        if (qualifyRemote) {
          assert.equal(adapter.inspectInvocationProcesses(owner), 'NO_LIVE_PROCESSES');
          if (live) assert.equal(readFileSync(source, 'utf8'), humanEdit);
          assertGuardedPublicCodex(guarded);
          writeFileSync(grant + '.arm', JSON.stringify({ session: original.session.session }), { flag: 'wx' });
        }
        await update(false, 1);
        renewed = await waitFor('the one renewed dispatch', () => [...launched.values()].find(item => item.id !== id));
        assert.deepEqual(renewed.nativeResume, requiredBinding);
        const reopened = await waitFor('the native Codex reopen', () => nativeReadiness(renewed));
        assert.equal(reopened.session.session, original.session.session);
        assert.equal(reopened.source.identity, original.source.identity);
        assert.equal(reopened.source.start, stoppedBytes.length);
        assert.deepEqual(readFileSync(reopened.source.path).subarray(0, stoppedBytes.length), stoppedBytes);
        if (qualifyRemote) {
          const serverBinding = read(grant + '.server');
          assert.match(serverBinding.endpoint, /^ws:\/\/127\.0\.0\.1:\d+$/);
          assert.match(serverBinding.capabilityHash, /^[\da-f]{64}$/);
          await waitFor('the resumed native read-only source tool', () => sourceToolReady(renewed, reopened.session.session));
          assert.equal(existsSync(grant + '.claimed'), false);
          verifyZeroTurns(renewed);
        }
        let modelTurns = 0, usage;
        if (live) {
          assertGuardedPublicCodex(guarded);
          assert.equal(publishInvocationArtifact(grant, JSON.stringify({ session: reopened.session.session })), true);
          const result = await bounded(() => workflow.result(), 65_000);
          await replay();
          assert.equal(result.state, 'completed', JSON.stringify(result));
          assert.equal(result.exitCode, 0, JSON.stringify(result));
          assert.deepEqual(result.execution?.nativeResume, requiredBinding);
          assert.deepEqual(read(grant + '.claimed'), { session: reopened.session.session });
          assert.deepEqual(roleResult(renewed.directory), { observed: humanEdit });
          const ui = read(join(renewed.directory, 'native-ui-ready.json'));
          assert.equal(ui.session, reopened.session.session);
          const received = read(join(renewed.directory, 'native-instruction-evidence.json'));
          assert.equal(received.status, 'observed');
          assert.equal(received.transport, 'factoryInjection');
          assert.deepEqual(read(join(renewed.directory, 'native-family.json')).threads, []);
          const events = nativeEvents(renewed);
          const turns = events.filter(event => event.method === 'turn/started');
          assert.equal(turns.length, 1);
          assert.equal(turns[0].params.threadId, reopened.session.session);
          const tool = events.filter(event => event.method === 'item/completed' && event.params.item?.type === 'mcpToolCall');
          assert.equal(tool.length, 1);
          assert.equal(tool[0].params.item.server, 'fixture_source');
          assert.equal(tool[0].params.item.tool, 'read_readme');
          assert.equal(tool[0].params.item.status, 'completed');
          assert.equal(tool[0].params.item.result?.content?.[0]?.text, humanEdit);
          modelTurns = turns.length;
          usage = events.findLast(event => event.method === 'thread/tokenUsage/updated')?.params.tokenUsage?.last;
          assert.ok(usage, 'The completed native turn needs usage evidence');
        } else {
          await bounded(() => workflow.cancel());
          await assert.rejects(bounded(() => workflow.result(), 15_000), /cancel/i);
          verifyZeroTurns(renewed);
        }
        assert.equal(adapter.inspectInvocationProcesses(renewed), 'NO_LIVE_PROCESSES');
        assert.deepEqual(readFileSync(reopened.source.path).subarray(0, stoppedBytes.length), stoppedBytes);
        assert.equal(launched.size, 2);
        assert.equal(await git.candidate(repo), base);
        assert.equal(await git.command(workspace.path, 'rev-parse', 'HEAD'), base);
        assert.equal(await git.command(workspace.path, 'status', '--porcelain'), live ? 'M README.md' : '');
        if (live) assert.equal(readFileSync(source, 'utf8'), humanEdit);
        if (!live) await replay();
        console.log(JSON.stringify({ runId, session: original.session.session, first: id, resumed: renewed.id,
          modelTurns, usage, nativeVersion: original.session.version, preservedRolloutBytes: stoppedBytes.length }));
      });
    } finally {
      const failures = [];
      try {
        if (existsSync(grant)) rmSync(grant);
        for (const invocation of launched.values()) {
          try { await stop(invocation); removeNativeScratch(invocation); }
          catch (error) { failures.push(error); }
        }
        await exec(process.env.HERDR_CORE_PATH, ['server', 'stop'], { windowsHide: true, timeout: 15_000 });
      } finally {
        try { await connection?.close(); }
        finally { await server?.close(); }
      }
      if (failures.length) throw new AggregateError(failures, 'Could not stop all owned Codex invocations');
      safeToClean = true;
    }
  });
