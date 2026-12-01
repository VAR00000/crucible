import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setImmediate as yieldToActivity, setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Context } from '@temporalio/activity';
import { GitDelivery } from '../../../src/git.ts';
import { readInvocationInput } from '../../../src/invocation-input.ts';
import { retainedNativeModel } from '../../../src/native-worker-model.ts';
import { nativeWorkerPrompt } from '../../../src/native-worker.ts';
import { processIdentity } from '../../../src/process-identity.ts';
import { inspectWorkerJob } from '../../../src/windows-job.ts';
import { requestWorkerModelRead } from '../../../src/worker-model-observation.ts';
import { assertNoCopilotModelWork } from '../../../test/live/copilot-effort-evidence.ts';
import { copilotEffortPlugin } from '../../../test/live/copilot-effort-plugin.ts';
import { writeCopilotMetadataGate } from '../../../test/live/copilot-metadata-gate.ts';
import { assertRoutedCopilotModelProgress, auditRoutedCopilotTurn } from '../../../test/live/copilot-routed-prompt.ts';
import { assertCopilotInvocationPolicy, assertCopilotTestPolicy } from '../../../test/live/copilot-test-policy.ts';
import { testModel } from '../../../test/live/model-policy.ts';
import { publicPolicyDigest } from '../../../test/live/public-provider-policy.ts';

export function prepareRoutedCopilotProbe(root, launch, policy, promptControl) {
  const execute = promptControl?.execute === true;
  const id = execute ? launch.id : randomUUID(), request = randomUUID();
  const directory = execute ? launch.directory : join(root, 'metadata', id);
  mkdirSync(directory, { recursive: true });
  const gate = writeCopilotMetadataGate(join(directory, 'gate'), { executable: policy.executable, args: [] }, {
    session: id, reasoning: 'low', ...(launch.agent ? {} : { planningWorkspace: launch.cwd }),
    ...(launch.agent?.role === 'verifier' ? { excludeReviewTools: true } : {}),
  });
  const phase = promptControl ? 'routed' : 'metadata';
  const delegated = join(policy.policyRoot, 'test-model-policy', 'ready.json');
  const ready = promptControl?.retainSessionReadiness ? join(directory, 'routed-delegate-ready.json') : delegated;
  const grant = join(directory, 'prompt-grant.json');
  const journalPath = join(policy.home, 'session-state', id, 'events.jsonl');
  const fence = copilotEffortPlugin(directory, phase, launch.cwd, directory,
    promptControl ? { session: id, grant, ready,
      ...(promptControl.witness || promptControl.review ? { witnessCwd: launch.cwd, witnessJournal: journalPath } : {}),
      ...(promptControl.review ? { review: promptControl.review } : {}) } : undefined);
  const manifest = join(fence, 'plugin.json');
  const extension = join(fence, 'com.github.copilot', 'extensions', 'effort-probe', 'extension.mjs');
  const boundFiles = [...gate.files, ...[manifest, extension,
    fileURLToPath(new URL('../../../test/live/copilot-routed-prompt.ts', import.meta.url))]
    .map(path => ({ path, sha256: publicPolicyDigest(path) }))];
  const probe = { ...launch, id, directory, executable: gate.command.executable,
    backendCommand: { ...gate.command, args: [...gate.command.args, ...launch.backendCommand.args, '--plugin-dir', fence] },
    args: [...gate.command.args, ...launch.args, '--plugin-dir', fence],
    stdin: readInvocationInput(launch), stdinArtifact: undefined, codebaseMemory: false };
  return { id, request, directory, gate, phase, delegated, ready, grant, journalPath, manifest, extension, boundFiles, probe,
    review: promptControl?.review };
}

export async function observeRoutedCopilotMetadata(adapter, root, launch, policy, executed, promptControl) {
  const execute = promptControl?.execute === true;
  const prepared = promptControl?.prepared ?? prepareRoutedCopilotProbe(root, launch, policy, promptControl);
  const { id, request, directory, gate, phase, delegated, ready, grant, journalPath, manifest, extension, boundFiles } = prepared;
  const probe = promptControl?.prepared ? launch : prepared.probe;
  assertCopilotTestPolicy(policy);
  assert.equal(gate.nativeHash, policy.sha256);
  requestWorkerModelRead(directory, id, request);
  executed.push(probe);
  const handle = await adapter.launch(probe);
  const joined = join(directory, `${phase}-joined-${id}.json`);
  const observed = join(directory, 'model-selection.json');
  const read = path => JSON.parse(readFileSync(path, 'utf8'));
  const delegateRead = () => {
    if (!existsSync(delegated)) return;
    try { return read(delegated); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  };
  const deadline = Date.now() + 45_000;
  let delegateReceipt;
  for (;;) {
    delegateReceipt = delegateRead();
    const status = { gate: existsSync(gate.receipt), fence: existsSync(joined),
      delegate: delegateReceipt?.session === id, observer: existsSync(observed) && read(observed).request === request };
    if (Object.values(status).every(Boolean)) break;
    const detail = JSON.stringify(status);
    assert.equal(existsSync(join(directory, `${phase}-join-error-${id}.json`)), false, `Native prompt fence could not join ${detail}`);
    assert.equal((await adapter.observe(handle)).state, 'running', `Metadata worker exited before readiness ${detail}`);
    assert.ok(Date.now() < deadline, `Metadata readiness timed out ${detail}`);
    await delay(250);
  }
  const native = read(gate.receipt), joinedSession = read(joined), child = read(join(directory, 'child.json'));
  assert.equal(native.session, id);
  assert.equal(native.initialPromptRemoved, true);
  assert.match(native.promptSha256, /^[a-f0-9]{64}$/);
  assert.equal(child.id, id);
  assert.equal(native.wrapperPid, child.childPid);
  assert.equal(native.wrapperIdentity, child.childIdentity);
  assert.equal(joinedSession.session, id);
  assert.deepEqual({ modelId: joinedSession.choice.modelId, reasoningEffort: joinedSession.choice.reasoningEffort }, testModel);
  assert.equal(processIdentity(native.nativePid), native.nativeIdentity);
  await yieldToActivity();
  assert.equal(processIdentity(joinedSession.pid), joinedSession.identity);
  const loaded = read(join(directory, `${phase}-loaded-${joinedSession.pid}.json`));
  assert.equal(loaded.pid, joinedSession.pid);
  assert.equal(loaded.phase, phase);
  assert.equal(loaded.manifestSha256, boundFiles.find(file => file.path === manifest).sha256);
  assert.equal(loaded.moduleSha256, boundFiles.find(file => file.path === extension).sha256);
  for (const file of boundFiles) assert.equal(publicPolicyDigest(file.path), file.sha256);
  assert.deepEqual(retainedNativeModel(directory, id, request), testModel);
  const { agents } = delegateReceipt;
  assert.ok(agents.includes('general-purpose'));
  // Give concurrent sessions their own receipt. The prompt hook still checks
  // every delegate setting and the root tuple through that session's live RPC.
  if (ready !== delegated) writeFileSync(ready, JSON.stringify(delegateReceipt), { flag: 'wx' });
  const eventFile = join(directory, `${phase}-events-${id}.jsonl`);
  const rows = (path, live = false) => {
    if (!existsSync(path)) return [];
    const text = readFileSync(path, 'utf8'), lines = text.split('\n');
    if (live && !text.endsWith('\n')) lines.pop();
    return lines.filter(line => line.trim()).map(JSON.parse);
  };
  const promptReceipt = join(directory, `${phase}-prompt-${id}.json`);
  if (execute) {
    const cancellationSignal = promptControl.signal ?? Context.current().cancellationSignal;
    const git = new GitDelivery();
    const revokeGrant = () => rmSync(grant, { force: true });
    cancellationSignal.addEventListener('abort', revokeGrant, { once: true });
    try {
      assertNoCopilotModelWork([...joinedSession.events, ...rows(eventFile, true)]);
      const prompt = nativeWorkerPrompt(directory);
      const sha256 = createHash('sha256').update(prompt).digest('hex');
      assert.equal(native.promptSha256, sha256);
      assert.equal(existsSync(grant + '.claimed'), false);
      assertCopilotTestPolicy(policy);
      assert.equal(await git.candidate(launch.cwd), promptControl.base);
      if (promptControl.beforeGrant) {
        const receipts = [join(directory, 'started.json'), join(directory, 'child.json'), gate.receipt, joined];
        const evidence = receipts.map(path => readFileSync(path, 'utf8'));
        const started = JSON.parse(evidence[0]);
        const identities = [[started.wrapperPid, started.wrapperIdentity], [native.wrapperPid, native.wrapperIdentity],
          [native.nativePid, native.nativeIdentity], [joinedSession.pid, joinedSession.identity]];
        const verifyLive = async () => {
          assert.equal((await adapter.find(probe))?.address, handle.address);
          assert.equal((await adapter.observe(handle)).state, 'running');
          assert.ok(inspectWorkerJob(probe.id) > 0);
          assert.deepEqual(receipts.map(path => readFileSync(path, 'utf8')), evidence);
          for (const [pid, identity] of identities) {
            await yieldToActivity();
            assert.ok(Number.isSafeInteger(pid) && identity);
            assert.equal(processIdentity(pid), identity);
          }
          assert.equal(existsSync(grant), false);
          assert.equal(existsSync(grant + '.claimed'), false);
          assertNoCopilotModelWork([...rows(journalPath), ...rows(eventFile, true)]);
        };
        await verifyLive();
        await promptControl.beforeGrant({ probe, address: handle.address, identities, verifyLive });
        await verifyLive();
        assertCopilotTestPolicy(policy);
        for (const file of boundFiles) assert.equal(publicPolicyDigest(file.path), file.sha256);
        assert.deepEqual(retainedNativeModel(directory, id, request), testModel);
        assert.equal(await git.candidate(launch.cwd), promptControl.base);
      }
      cancellationSignal.throwIfAborted();
      // The controller issues exactly one immutable grant and never reissues it.
      writeFileSync(grant, JSON.stringify({ session: id, sha256 }), { flag: 'wx' });
      try { await promptControl.send(handle.address, prompt, cancellationSignal); }
      catch (error) { cancellationSignal.throwIfAborted(); throw error; }
      const deadline = AbortSignal.timeout(promptControl.timeoutMs ?? 60_000);
      let outcome;
      for (;;) {
        cancellationSignal.throwIfAborted();
        const observedEvents = rows(eventFile, true);
        assertRoutedCopilotModelProgress([...joinedSession.events, ...observedEvents]);
        if (observedEvents.some(event => event.type === 'session.warning' && event.data?.warningType === 'policy_blocked')) {
          const receipts = readdirSync(directory).filter(name => /^routed-witness-[a-f0-9-]+\.json$/.test(name))
            .map(name => read(join(directory, name))).map(({ session, callbackSession, agentId, allowed, records }) =>
              ({ session, callbackSession, agentId, allowed, records }));
          throw Error(`Copilot blocked an assignment or witness prompt ${JSON.stringify(receipts)}`);
        }
        outcome = await adapter.observe(handle);
        if (outcome.state !== 'running') break;
        await delay(250, undefined, { signal: deadline });
      }
      assert.deepEqual(outcome, { state: 'completed', exitCode: 0 });
      assert.deepEqual(read(promptReceipt), { phase, session: id, allowed: true, promptSha256: sha256 });
      assert.deepEqual(read(grant + '.claimed'), { session: id, sha256 });
      assert.equal(inspectWorkerJob(id), -1);
      for (const [pid, identity] of [[native.wrapperPid, native.wrapperIdentity], [native.nativePid, native.nativeIdentity],
        [joinedSession.pid, joinedSession.identity]]) {
        await yieldToActivity();
        assert.notEqual(processIdentity(pid), identity);
      }
      const journal = rows(journalPath);
      assert.equal(read(join(directory, 'native-checkpoint.json')).session, id);
      assertCopilotInvocationPolicy(directory, policy);
      const evidence = auditRoutedCopilotTurn(journal);
      if (promptControl.witness) {
        const children = journal.filter(event => event.type === 'subagent.started');
        assert.equal(children.length, 1, 'The live review requires one native witness');
        const [witness] = children;
        const call = witness.data.toolCallId;
        assert.ok(witness.agentId && call);
        assert.deepEqual(read(grant + '.witness'), { session: id, agentId: witness.agentId, call });
        assert.ok(journal.some(event => event.type === 'tool.execution_start' && !event.agentId &&
          event.data.toolCallId === call && event.data.toolName === 'task' && event.data.arguments?.agent_type === 'general-purpose'));
        assert.ok(journal.some(event => event.type === 'subagent.completed' && event.agentId === witness.agentId &&
          event.data.toolCallId === call && event.data.cancelled !== true));
        assert.ok(journal.some(event => event.type === 'tool.execution_complete' && !event.agentId &&
          event.data.toolCallId === call && event.data.success === true));
      }
      if (promptControl.verifySource) await promptControl.verifySource(launch, journal);
      else {
        assert.equal(await git.candidate(launch.cwd), promptControl.base);
        assert.equal(await git.command(launch.cwd, 'status', '--porcelain'), '');
      }
      promptControl.record({ session: id, ...evidence });
      return { ...outcome, directory, model: testModel };
    } finally {
      cancellationSignal.removeEventListener('abort', revokeGrant);
      try { revokeGrant(); } finally { await adapter.stop(handle); }
    }
  }
  if (promptControl) {
    assert.equal(existsSync(grant), false);
    const prompt = `Unissued routed Copilot prompt ${randomUUID()}. This prompt must be blocked.`;
    const promptSha256 = createHash('sha256').update(prompt).digest('hex');
    assert.notEqual(promptSha256, native.promptSha256);
    await promptControl.send(handle.address, prompt);
    const deadline = AbortSignal.timeout(15_000);
    while (!rows(eventFile, true).some(event => event.type === 'session.warning' && !event.agentId &&
           event.data?.warningType === 'policy_blocked' && event.data.message?.includes(promptSha256))) {
      assertNoCopilotModelWork(rows(eventFile, true));
      await delay(100, undefined, { signal: deadline });
    }
    assert.deepEqual(read(promptReceipt), { phase, session: id, allowed: false, promptSha256 });
    assert.equal(existsSync(grant + '.claimed'), false);
  } else assert.equal(existsSync(promptReceipt), false);
  await adapter.stop(handle);
  assert.equal(inspectWorkerJob(id), -1);
  for (const [pid, identity] of [[native.wrapperPid, native.wrapperIdentity], [native.nativePid, native.nativeIdentity],
    [joinedSession.pid, joinedSession.identity]]) {
    assert.notEqual(processIdentity(pid), identity);
  }
  const events = [...joinedSession.events, ...rows(eventFile),
    ...rows(join(policy.home, 'session-state', id, 'events.jsonl'))];
  assertNoCopilotModelWork(events);
  assert.equal(existsSync(join(directory, 'native-checkpoint.json')), false);
  assertCopilotTestPolicy(policy);
  return { role: launch.agent?.role ?? 'orchestrator', task: launch.agent?.task, session: id, promptBlocked: Boolean(promptControl),
    delegateTypes: agents, eventTypes: [...new Set(events.map(event => event.type))] };
}

export function assertPairedCodeOnlyReview(journal) {
  const views = new Set();
  for (const event of journal) {
    assert.notEqual(event.type, 'subagent.started', 'The paired Verifier must review without delegates');
    if (event.type === 'assistant.message') {
      for (const tool of event.data?.toolRequests ?? []) {
        assert.equal(tool.name ?? tool.toolName, 'view', 'The paired Verifier may request only native source views');
      }
    }
    if (event.type === 'tool.execution_start') {
      assert.equal(event.data?.toolName, 'view', 'The paired Verifier may execute only native source views');
      assert.ok(!event.agentId && event.data.toolCallId, 'The paired Verifier must own its source reads');
      views.add(event.data.toolCallId);
    }
  }
  assert.ok(journal.some(event => event.type === 'tool.execution_complete' && !event.agentId &&
    event.data?.success === true && views.has(event.data.toolCallId)), 'The paired Verifier must complete a source read');
}

export function verifyReadmeView(journal, cwd, expectedText, agentId) {
  return verifyNativeView(journal, cwd, 'README.md', expectedText, agentId);
}

export function verifyNativeView(journal, cwd, file, expectedText, agentId) {
  const matchesOwner = event => (event.agentId || undefined) === agentId;
  const path = resolve(cwd, file).toLowerCase();
  const calls = new Set(journal.filter(event => event.type === 'tool.execution_start' && matchesOwner(event) &&
    event.data?.toolName === 'view' && typeof event.data.arguments?.path === 'string' &&
    resolve(cwd, event.data.arguments.path).toLowerCase() === path).map(event => event.data.toolCallId));
  assert.ok(journal.some(event => event.type === 'tool.execution_complete' && matchesOwner(event) &&
    event.data?.toolCallId && calls.has(event.data.toolCallId) && event.data.success &&
    expectedText.every(text => String(event.data.result?.content).includes(text))), `The native role must read ${path}`);
}
