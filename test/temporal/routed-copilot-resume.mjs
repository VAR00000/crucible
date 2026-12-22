import '../require-harness.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Context } from '@temporalio/activity';
import { Client } from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { GitDelivery } from '../../src/project/git.ts';
import { HerdrAdapter } from '../../src/agents/herdr.ts';
import { retainedNativeModel } from '../../src/agents/native-worker-model.ts';
import { processIdentity } from '../../src/platform/process-identity.ts';
import { nativeWorkerPrompt } from '../../src/agents/native-worker.ts';
import { roleResult } from '../../src/checks/role-result.ts';
import { requestWorkerModelRead } from '../../src/agents/worker-model-observation.ts';
import { inspectWorkerJob } from '../../src/platform/windows-job.ts';
import { assertHistoryPrefix } from '../live/copilot-effort-continuation.ts';
import { assertNoCopilotModelWork } from '../live/copilot-effort-evidence.ts';
import { copilotEffortPlugin } from '../live/copilot-effort-plugin.ts';
import { writeCopilotMetadataGate } from '../live/copilot-metadata-gate.ts';
import { assertRoutedCopilotModelProgress, auditRoutedCopilotTurn } from '../live/copilot-routed-prompt.ts';
import { assertCopilotSettingsPreserved, copyCopilotTestSettings } from '../live/copilot-settings.ts';
import { assertCopilotInvocationPolicy, assertCopilotTestPolicy, prepareCopilotTestPolicy, readCopilotTestPolicy } from '../live/copilot-test-policy.ts';
import { testModel } from '../live/model-policy.ts';
import { publicPolicyDigest } from '../live/public-provider-policy.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {service,factoryWorkflows} from './service.mjs';

const session = '6f46ebbd-cc01-47a7-ab12-7776a945dfd0';
const journalDigest = '49d0d07013dca92009d4a794338427609c0e1908d4e5c1ab322424dfc25bc2df';
const candidate = '36a9fe7ea0263cc4d462efe3cecc1606fd8b7f3e';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const rows = bytes => bytes.toString('utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const run = promisify(execFile);
const milliseconds = stamp => Number(stamp.seconds) * 1000 + Number(stamp.nanos ?? 0) / 1e6;

async function invocationHeartbeat(describe, spec, previous) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const state = await describe();
    assert.equal(state.status.name, 'RUNNING');
    const activity = state.raw.pendingActivities?.find(item => item.activityType?.name === 'executeInvocation');
    if (activity?.lastStartedTime && activity.lastHeartbeatTime &&
        milliseconds(activity.lastHeartbeatTime) > milliseconds(activity.lastStartedTime) &&
        (!previous || (activity.attempt > previous.attempt &&
          milliseconds(activity.lastStartedTime) > milliseconds(previous.lastStartedTime) &&
          milliseconds(activity.lastHeartbeatTime) > milliseconds(previous.lastHeartbeatTime))) &&
        activity.heartbeatDetails?.payloads?.some(payload => {
          const receipt = JSON.parse(Buffer.from(payload.data).toString('utf8'));
          return receipt.invocation === spec.id && receipt.directory === spec.directory;
        })) return activity;
    await delay(100);
  }
  assert.fail(`The ${previous ? 'replacement' : 'initial'} Worker did not heartbeat the native invocation`);
}

test('a copied routed planner session survives Temporal Worker replacement and preserves its native context', async t => {
  assert.equal(process.platform, 'win32');
  const executable = process.env.HERDR_TEMPORAL_COPILOT_EXECUTABLE;
  const proof = process.env.HERDR_TEMPORAL_COPILOT_POLICY_PROOF;
  const core = process.env.HERDR_CORE_PATH;
  const scratch = process.env.HERDR_TEMPORAL_COPILOT_SCRATCH;
  const cacheProof = process.env.HERDR_TEMPORAL_COPILOT_RESUME_CACHE_PROOF;
  const validateOnly = process.argv.includes('--validate-only');
  const continuation = process.argv.includes('--continue');
  const rehearse = process.argv.includes('--rehearse-continuation');
  const submit = continuation && !rehearse;
  assert.ok(!rehearse || continuation, 'The rehearsal requires the guarded continuation path');
  assert.ok(!continuation || !validateOnly, 'Choose either validation or continuation');
  if (continuation) assert.ok(!process.env.NODE_TEST_CONTEXT && !process.env.HERDR_FACTORY_CHECK_OWNER,
    'Run guarded continuation directly with fresh policy preparation');
  assert.ok(executable && proof && core && scratch && isAbsolute(scratch));
  assert.ok(validateOnly || continuation || cacheProof, 'Supply a separate metadata fixture cache proof');
  const policy = readCopilotTestPolicy(executable, proof);
  const cache = validateOnly || continuation ? undefined : readCopilotTestPolicy(executable, cacheProof);
  if (cache) assert.notEqual(realpathSync.native(cache.app).toLowerCase(), realpathSync.native(policy.app).toLowerCase(),
    'Use a separate fixture AppData cache so the retained planner profile remains untouched');
  const source = join(policy.home, 'session-state', session);
  const journal = join(source, 'events.jsonl');
  const original = readFileSync(journal);
  assert.equal(digest(original), journalDigest);
  const prior = rows(original), start = prior.find(event => event.type === 'session.start' && !event.agentId);
  assert.equal(start.data.sessionId, session);
  const root = join(realpathSync.native(scratch), 'rp-0VbQuz');
  const repo = join(root, 'repo');
  assert.equal(start.data.context.cwd, repo, 'Recreate only the retired fixture workspace');
  assert.equal(existsSync(root), false, 'The original fixture path must be unoccupied');
  mkdirSync(root);
  t.diagnostic(`Owned resume scratch ${root}`);
  let adapter, spec, coreEnvironment, server, connection;
  const environment = { ...process.env };
  t.after(async () => {
    try {
      if (spec) {
        const handle = await adapter.find(spec);
        if (handle || existsSync(join(spec.directory, 'containment-required.json'))) {
          await adapter.stop(handle ?? { ...spec, address: `retained:${spec.id}` });
          assert.equal(inspectWorkerJob(spec.id), -1);
        }
      }
    } finally {
      try {
        const cleanup = await Promise.allSettled([
          connection?.close(), server?.close(),
          coreEnvironment && run(core, ['server', 'stop'], { env: coreEnvironment, timeout: 15_000, windowsHide: true }),
        ]);
        const errors = cleanup.filter(result => result.status === 'rejected').map(result => result.reason);
        if (errors.length) throw new AggregateError(errors, 'Resume fixture cleanup failed');
      } finally {
        for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name];
        Object.assign(process.env, environment);
      }
    }
    assert.equal(realpathSync.native(root), root);
    await rm(root, { recursive: true, force: true });
  });

  const fresh = continuation ? await prepareCopilotTestPolicy(executable) : undefined;
  if (fresh) {
    t.diagnostic(`Fresh continuation policy ${fresh.policyRoot}`);
    assert.notEqual(realpathSync.native(fresh.home), realpathSync.native(policy.home));
    assert.notEqual(realpathSync.native(fresh.app), realpathSync.native(policy.app));
  }
  const home = fresh?.home ?? join(root, 'home'), copy = join(home, 'session-state', session);
  assert.equal(existsSync(copy), false);
  mkdirSync(copy, { recursive: true });
  const settings = fresh ? undefined : copyCopilotTestSettings(policy.home, home);
  for (const name of ['events.jsonl', 'workspace.yaml', 'checkpoints', 'files', 'research', 'rewind-file-snapshots']) {
    const path = join(source, name);
    if (existsSync(path)) cpSync(path, join(copy, name), { recursive: true, force: false, errorOnExist: true,
      filter: entry => { assert.equal(lstatSync(entry).isSymbolicLink(), false); return true; } });
  }
  const clonedJournal = join(copy, 'events.jsonl');
  const workspaceDigest = publicPolicyDigest(join(source, 'workspace.yaml'));
  assert.equal(publicPolicyDigest(clonedJournal), journalDigest);
  assert.equal(publicPolicyDigest(join(copy, 'workspace.yaml')), workspaceDigest);
  const git = new GitDelivery();
  mkdirSync(repo);
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(repo, 'README.md'), '# Fixture\n\nSummary and example.\n');
  await git.command(repo, 'add', 'README.md');
  await run('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture'], { cwd: repo, windowsHide: true, timeout: 15_000,
    env: { ...process.env, GIT_AUTHOR_DATE: '1795194923 +0100', GIT_COMMITTER_DATE: '1795194923 +0100' } });
  assert.equal(await git.candidate(repo), candidate);
  const validateOriginal = () => {
    assert.equal(publicPolicyDigest(journal), journalDigest);
    assert.equal(publicPolicyDigest(join(source, 'workspace.yaml')), workspaceDigest);
    if (settings) assertCopilotSettingsPreserved(settings);
    if (fresh) assertCopilotTestPolicy(fresh);
    assertCopilotTestPolicy(policy);
  };
  if (validateOnly) { validateOriginal(); return; }

  coreEnvironment = { ...process.env, HC_SESSION: 'factory-test-' + randomUUID(), HC_SETTLE_MS: '0',
    XDG_STATE_HOME: join(root, 'hc-state'), XDG_CONFIG_HOME: join(root, 'hc-config') };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) {
    delete coreEnvironment[key];
    delete process.env[key];
  }
  const nativeEnvironment = { ...coreEnvironment, COPILOT_HOME: home, LOCALAPPDATA: (fresh ?? cache).app };
  Object.assign(process.env, nativeEnvironment);
  adapter = new HerdrAdapter(core, nativeEnvironment);
  const id = randomUUID(), directory = join(root, 'resume'), request = randomUUID();
  mkdirSync(directory);
  const gate = writeCopilotMetadataGate(join(root, 'gate'), { executable: policy.executable, args: [] }, { session, reasoning: 'low' });
  const phase = fresh ? 'routed' : 'metadata';
  const grant = join(directory, 'prompt-grant.json');
  const delegate = fresh && join(fresh.policyRoot, 'test-model-policy');
  const ready = delegate && join(delegate, 'ready.json');
  const plugin = copilotEffortPlugin(directory, phase, repo, directory, fresh ? { session, grant, ready } : undefined);
  const manifest = join(plugin, 'plugin.json');
  const module = join(plugin, 'com.github.copilot', 'extensions', 'effort-probe', 'extension.mjs');
  const manifestHash = publicPolicyDigest(manifest);
  const moduleHash = publicPolicyDigest(module);
  const guardFiles = [...gate.files, ...[manifest, module,
    fileURLToPath(new URL('../live/copilot-routed-prompt.ts', import.meta.url))]
    .map(path => ({ path, sha256: publicPolicyDigest(path) }))];
  const command = { executable: gate.command.executable, args: [...gate.command.args, '--no-auto-update',
    ...(delegate ? ['--plugin-dir', delegate] : []), '--plugin-dir', plugin] };
  spec = { id, directory, cwd: repo, executable: command.executable,
    args: [...command.args, '--model', testModel.modelId, '--reasoning-effort', 'low', '--no-ask-user', '--yolo'],
    nativeCopilot: true, backend: { cli: 'copilot', model: testModel.modelId, reasoning: 'low' }, backendCommand: command,
    nativeResume: { provider: 'copilot', session, path: clonedJournal, invocation: session, directory: join(root, 'invocations', session), required: true },
    modelObservation: 1, codebaseMemory: false, timeoutMs: 0,
    stdin: continuation ? 'Continue the read-only planning conversation. From your preceding answer, return JSON with only the properties "priorMessage" (the exact message string you gave the user) and "outcomes" (the ordered array of outcome labels). Use the retained conversation, do not change files or delegate, and do not look up anything outside this assigned input.' :
      'This metadata fixture strips the initial prompt before native entry.' };
  assert.equal(gate.nativeHash, policy.sha256);
  requestWorkerModelRead(directory, session, request);
  server = await service(root);
  connection = await NativeConnection.connect({ address: server.address });
  let replacing = false, grantSignal;
  const options = { connection, namespace: server.namespace, taskQueue: id, activities: { ...activities,
    async executeInvocation(input) {
      if (replacing) grantSignal = Context.current().cancellationSignal;
      return activities.executeInvocation(input);
    },
  },
    ...await factoryWorkflows() };
  const client = new Client({ connection: server.connection, namespace: server.namespace });
  let worker = await createFactoryWorker(options);
  let running = worker.run();
  void running.catch(() => {});
  try {
    const workflow = await client.workflow.start('invocationProof', { workflowId: id, taskQueue: id, args: [spec] });
    const describe = () => server.connection.withDeadline(Date.now() + 5_000, () => workflow.describe());
    const fetchHistory = () => server.connection.withDeadline(Date.now() + 10_000, () => workflow.fetchHistory());
    const cancel = () => server.connection.withDeadline(Date.now() + 5_000, () => workflow.cancel());
    try {
      const joined = join(directory, `${phase}-joined-${session}.json`), selection = join(directory, 'model-selection.json');
      const deadline = AbortSignal.timeout(45_000);
      while (!existsSync(gate.receipt) || !existsSync(joined) || !existsSync(selection) || read(selection).request !== request ||
          (ready && (!existsSync(ready) || read(ready).session !== session))) {
        const state = await describe();
        assert.equal(state.status.name, 'RUNNING', 'Metadata resume stopped before fresh readback');
        await delay(250, undefined, { signal: deadline });
      }
      const launch = read(gate.receipt), sdk = read(joined);
      const launchRecords = [join(directory, 'started.json'), join(directory, 'child.json'), gate.receipt, joined];
      const launchEvidence = launchRecords.map(path => readFileSync(path, 'utf8'));
      const [started, child] = launchEvidence.slice(0, 2).map(JSON.parse);
      assert.equal(launch.session, session);
      assert.equal(launch.initialPromptRemoved, true);
      assert.equal(launch.wrapperPid, child.childPid);
      assert.equal(launch.wrapperIdentity, child.childIdentity);
      assert.equal(sdk.session, session);
      const loaded = read(join(directory, `${phase}-loaded-${sdk.pid}.json`));
      assert.equal(loaded.pid, sdk.pid);
      assert.equal(loaded.manifestSha256, manifestHash);
      assert.equal(loaded.moduleSha256, moduleHash);
      const identities = [[started.wrapperPid, started.wrapperIdentity], [launch.wrapperPid, launch.wrapperIdentity],
        [launch.nativePid, launch.nativeIdentity], [sdk.pid, sdk.identity]];
      assert.deepEqual(retainedNativeModel(directory, session, request), testModel);
      const past = new Set(prior.map(event => event.id));
      assert.ok([...past].every(id => typeof id === 'string'));
      const final = prior.findLast(event => event.type === 'assistant.message' && !event.agentId &&
        event.data?.content && !event.data.toolRequests?.length);
      assert.ok(final);
      assert.equal(sdk.events.find(event => event.id === final.id)?.data?.content, final.data.content,
        'The reopened provider must read the retained final planning reply');
      assertNoCopilotModelWork(sdk.events.filter(event => !past.has(event.id)));
      assert.deepEqual(read(join(directory, 'invocation.json')).nativeResume, spec.nativeResume);
      const handle = await adapter.find(spec);
      assert.ok(handle, 'The reopened invocation must have an owned terminal');
      const runId = (await describe()).runId;
      assert.equal(runId, workflow.firstExecutionRunId);
      const assertSameInvocation = async () => {
        const state = await describe();
        assert.equal(state.runId, runId);
        assert.equal(state.status.name, 'RUNNING');
        assert.equal((await adapter.find(spec))?.address, handle.address);
        assert.equal((await adapter.observe(handle)).state, 'running');
        assert.ok(inspectWorkerJob(id) > 0);
        assert.deepEqual(launchRecords.map(path => readFileSync(path, 'utf8')), launchEvidence);
        for (const [pid, identity] of identities) {
          assert.ok(Number.isSafeInteger(pid) && identity);
          assert.equal(processIdentity(pid), identity);
        }
        assertHistoryPrefix(original, readFileSync(clonedJournal));
      };
      const before = await invocationHeartbeat(describe, spec);
      await assertSameInvocation();
      worker.shutdown();
      await running;
      await assertSameInvocation();
      replacing = true;
      worker = await createFactoryWorker(options);
      running = worker.run();
      void running.catch(() => {});
      const replacement = await invocationHeartbeat(describe, spec, before);
      await assertSameInvocation();
      const prompt = nativeWorkerPrompt(directory), sha256 = digest(prompt);
      const promptReceipt = join(directory, `${phase}-prompt-${session}.json`);
      const observedFile = join(directory, `${phase}-events-${session}.jsonl`);
      const receipt = { session, sha256 };
      assert.equal(launch.promptSha256, sha256);
      assert.equal(existsSync(grant), false);
      assert.equal(existsSync(grant + '.claimed'), false);
      assertNoCopilotModelWork(rows(readFileSync(clonedJournal)).slice(prior.length));
      let usage;
      if (submit) {
        assert.ok(read(ready).agents.includes('general-purpose'));
        assert.deepEqual(retainedNativeModel(directory, session, request), testModel);
        for (const file of guardFiles) assert.equal(publicPolicyDigest(file.path), file.sha256);
        assert.equal(await git.candidate(repo), candidate);
        validateOriginal();
        const history = await fetchHistory();
        assert.ok(!history.events.some(event => event.workflowExecutionCancelRequestedEventAttributes));
        await assertSameInvocation();
        assert.ok(grantSignal, 'The resumed Activity owns any prompt grant');
        const completion = AbortSignal.any([grantSignal, AbortSignal.timeout(55_000)]);
        const revoke = () => rmSync(grant, { force: true });
        completion.addEventListener('abort', revoke, { once: true });
        try {
          completion.throwIfAborted();
          writeFileSync(grant, JSON.stringify(receipt), { flag: 'wx' });
          await run(core, ['send', '--json', '--force', handle.address, prompt],
            { env: coreEnvironment, windowsHide: true, timeout: 15_000, signal: completion });
          while ((await describe()).status.name === 'RUNNING') {
            if (existsSync(observedFile)) {
              const events = readFileSync(observedFile, 'utf8');
              const complete = events.endsWith('\n') ? events : events.slice(0, events.lastIndexOf('\n') + 1);
              assertRoutedCopilotModelProgress([start, ...rows(Buffer.from(complete)).filter(event => !past.has(event.id))]);
            }
            await delay(250, undefined, { signal: completion });
          }
        } finally {
          completion.removeEventListener('abort', revoke);
          revoke();
        }
        const result = await server.connection.withDeadline(Date.now() + 10_000, () => workflow.result());
        t.diagnostic(JSON.stringify({ continuationRun: runId, state: result.state, model: result.model,
          retainedSession: result.execution?.nativeResume?.session }));
        assert.equal(result.state, 'completed');
        assert.equal(result.exitCode, 0);
        assert.deepEqual(result.model, testModel);
        assert.deepEqual(result.execution.nativeResume, spec.nativeResume);
        assert.deepEqual(read(grant + '.claimed'), receipt);
        assert.deepEqual(read(promptReceipt), { phase, session, promptSha256: sha256, allowed: true });
        assertCopilotInvocationPolicy(directory, fresh);
        const answer = JSON.parse(final.data.content);
        assert.deepEqual(roleResult(directory), { priorMessage: answer.message, outcomes: answer.plan.map(item => item.outcome) });
      } else {
        await cancel();
        await assert.rejects(server.connection.withDeadline(Date.now() + 15_000, () => workflow.result()), /cancel/i);
        assert.equal(existsSync(promptReceipt), false);
        assert.equal(existsSync(grant + '.claimed'), false);
        assert.equal(existsSync(join(directory, 'native-checkpoint.json')), false);
      }
      const finished = await describe();
      assert.equal(finished.status.name, submit ? 'COMPLETED' : 'CANCELLED');
      assert.equal(finished.runId, runId);
      const history = await fetchHistory();
      const scheduled = history.events.flatMap(event => event.activityTaskScheduledEventAttributes?.activityType?.name ?? []);
      assert.deepEqual(scheduled, submit ? ['executeInvocation'] : ['executeInvocation', 'stopInvocation']);
      if (submit) await Worker.runReplayHistory({ workflowBundle: options.workflowBundle }, history, id);
      assert.equal(inspectWorkerJob(id), -1);
      for (const [pid, identity] of identities) {
        assert.notEqual(processIdentity(pid), identity);
      }
      const after = readFileSync(clonedJournal);
      assertHistoryPrefix(original, after);
      const suffix = rows(after).slice(prior.length);
      if (submit) {
        assert.equal(suffix.find(event => event.type === 'user.message' && !event.agentId)?.data.content, prompt);
        usage = auditRoutedCopilotTurn([start, ...suffix]);
        assert.equal(usage.delegates, 0);
      } else {
        assertNoCopilotModelWork(suffix);
        if (existsSync(observedFile)) assertNoCopilotModelWork(rows(readFileSync(observedFile)).filter(event => !past.has(event.id)));
      }
      assert.equal(await git.candidate(repo), candidate);
      assert.equal(await git.command(repo, 'status', '--porcelain'), '');
      validateOriginal();
      t.diagnostic(JSON.stringify({ session, invocation: id, runId, terminal: handle.address,
        processes: identities, heartbeats: [before, replacement].map(activity => ({
          attempt: activity.attempt, at: milliseconds(activity.lastHeartbeatTime),
        })), historyPrefixBytes: original.length, appended: suffix.map(event => event.type),
        workflow: finished.status.name, activities: scheduled, ...(usage ?? { turns: 0 }) }));
    } finally {
      if ((await describe()).status.name === 'RUNNING') {
        await cancel();
        if (worker.getState() === 'RUNNING') {
          await assert.rejects(server.connection.withDeadline(Date.now() + 15_000, () => workflow.result()), /cancel/i);
        }
      }
    }
  } finally {
    if (worker.getState() === 'RUNNING') worker.shutdown();
    await running;
  }
});
