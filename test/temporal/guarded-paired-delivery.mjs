import assert from 'node:assert/strict';
import {caseOutcome} from '../case-fixture.ts';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ApplicationFailure, Context } from '@temporalio/activity';
import { Client } from '@temporalio/client';
import { connectTemporalWorker } from '../../src/temporal/worker-connection.mjs';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { GitDelivery } from '../../src/project/git.ts';
import { HerdrAdapter } from '../../src/agents/herdr.ts';
import { readInvocationInput } from '../../src/contracts/invocation-input.ts';
import { temporalPublicationProcess } from '../../src/state/repository-ownership.ts';
import { roleResult } from '../../src/checks/role-result.ts';
import { FactoryStore } from '../../src/store.ts';
import { assertCopilotRoleLaunchPolicy, prepareCopilotTestPolicy } from '../live/copilot-test-policy.ts';
import { testModel } from '../live/model-policy.ts';
import * as activities from '../../src/temporal/activities.mjs';
import { delegateTemporalIntake } from '../../src/temporal/delegate-intake.mjs';
import { assertPairedCodeOnlyReview, observeRoutedCopilotMetadata } from './routed-copilot-admission.mjs';
import {service,factoryWorkflows} from './service.mjs';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

assert.equal(process.platform, 'win32');
const [mode, ...extra] = process.argv.slice(2);
assert.ok(['--preflight', '--live'].includes(mode) && extra.length === 0, 'Choose --preflight or --live');
const preflightOnly = mode === '--preflight';
const rehearsalStop = new Error('Closed prompt grant rehearsal');
assert.ok(!process.env.NODE_TEST_CONTEXT && !process.env.HERDR_FACTORY_CHECK_OWNER,
  'Run this qualification outside the deterministic test wrapper');
const scratch = process.env.HERDR_TEMPORAL_COPILOT_SCRATCH;
const executable = process.env.HERDR_TEMPORAL_COPILOT_EXECUTABLE;
const temporal = process.env.TEMPORAL_CLI;
for (const path of [scratch, executable, temporal]) assert.ok(path && isAbsolute(path) && existsSync(path),
  'Supply an existing absolute scratch parent, qualified Copilot executable and Temporal CLI');

const root = mkdtempSync(join(scratch, 'p428-'));
console.log('EVIDENCE', root);
const repo = join(root, 'repo');
const core = process.env.HERDR_CORE_PATH ?? defaultHerdrCorePath();
const run = promisify(execFile);
const temp = join(root, 'temp');
mkdirSync(temp);
Object.assign(process.env, { HERDR_CORE_PATH: core, HC_SESSION: `factory-test-${randomUUID()}`,
  HC_SETTLE_MS: '0', XDG_STATE_HOME: join(root, 'hc-state'), XDG_CONFIG_HOME: join(root, 'hc-config'),
  TMP: temp, TEMP: temp });
for (const name of ['HC_SOCKET', 'HC_TERMINAL_ID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY', 'COPILOT_CONFIG_ROOT']) delete process.env[name];

const git = new GitDelivery();
const fixtureText = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const checks = [], roles = [], publications = [], effects = [], probes = [];
const ready = new Map();
const nativeTurns = new Map();
const authorGate = Promise.withResolvers();
let nextAdmission = Promise.resolve();
let policy, adapter, nativeAdapter, server, connection, store, handle, result, budget, writers = 0, maxWriters = 0;
const errors = [];
try {
  mkdirSync(repo);
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Paired fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  await git.command(repo, 'config', 'commit.gpgsign', 'false');
  await git.command(repo, 'config', 'core.autocrlf', 'false');
  await git.command(repo, 'config', 'core.hooksPath', join(root, 'no-hooks'));
  writeFileSync(join(repo, '.gitattributes'), '*.txt text eol=lf\n');
  writeFileSync(join(repo, 'README.md'), 'Baseline\n');
  const items = ['first', 'second'].map((key, index) => ({ key, contents: `${key} delivery\n`, index }));
  const task = item => `Add ${item.key}.txt with ${item.key} delivery`;
  const check = { name: 'fixture file contents', kind: 'test', executable: process.execPath, timeoutMs: 10_000,
    args: ['-e', `const a=require('node:assert/strict'),f=require('node:fs');
      a.equal(f.readFileSync('README.md','utf8'),'Baseline\\n');
      const expected=${JSON.stringify(items)};
      const present=expected.filter(({key})=>f.existsSync(key+'.txt'));
      a.ok(present.length>0);
      for (const {key,contents} of present) a.equal(f.readFileSync(key+'.txt','utf8').replaceAll('\\r\\n','\\n'),contents);`] };
  await git.command(repo, 'add', '.gitattributes', 'README.md');
  await git.command(repo, 'commit', '-m', 'Baseline');
  const project = { id: 'guarded-pair', repo, target: 'main', concurrency: 2, checks: [check],
    qualityPolicy: { mode: 'project-checks', reason: 'One configured file-content check' }, codebaseMemory: false };
  const base = await git.target(project);
  for (const { key, contents } of items) writeFileSync(join(repo, `${key}.txt`), contents);
  const measured = [];
  for (let sample = 0; sample < 3; sample++) {
    const started = performance.now();
    await run(check.executable, check.args, { cwd: repo, windowsHide: true, timeout: check.timeoutMs });
    measured.push(Math.ceil(performance.now() - started));
  }
  for (const { key } of items) unlinkSync(join(repo, `${key}.txt`));
  assert.equal(await git.command(repo, 'status', '--porcelain'), '');
  budget = { command: check, measured, recordedAt: new Date().toISOString(), checksMs: 2 * Math.max(...measured),
    reviewMs: 3 * 120_000, queueMs: 30_000, reconcileAndPublishMs: 30_000 };
  budget.readyToDeliveryMs = budget.checksMs + budget.reviewMs + budget.queueMs + budget.reconcileAndPublishMs;
  writeFileSync(join(root, 'budget.json'), JSON.stringify(budget, null, 2), { flag: 'wx' });

  policy = await prepareCopilotTestPolicy(executable, undefined, root);
  process.env.COPILOT_HOME = policy.home;
  const nativeEnvironment = { ...process.env, LOCALAPPDATA: policy.app };
  adapter = new HerdrAdapter(core);
  nativeAdapter = new HerdrAdapter(core, nativeEnvironment);
  const tuple = { cli: 'copilot', model: testModel.modelId, reasoning: testModel.reasoningEffort };
  const backend = { configuration: { version: 1, roles: { orchestrator: tuple, developer: tuple, verifier: tuple } },
    commands: { copilot: { executable, args: ['--no-auto-update', '--plugin-dir', join(policy.policyRoot, 'test-model-policy')] } } };
  const projectConfigFile = join(root, 'launch.json');
  writeFileSync(projectConfigFile, JSON.stringify({ backend: { roles: backend.configuration.roles }, permissions: { yolo: true } }));
  store = new FactoryStore(join(root, 'factory.sqlite'));
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo, 'pair'), []);
  assert.deepEqual(store.selectTemporalRoute(repo, 'pair'), []);
  const brief = { outcome: 'Deliver both fixture files', effect: 'change', dependencies: [], acceptance: items.map(task) };
  let intake = store.createIntake(project.id, brief.outcome, { brief, backend, projectConfigFile });
  intake = store.updateIntake(intake.id, intake.revision, { plan: items.map(item => ({ key: item.key,
    outcome: caseOutcome(task(item),task(item)), acceptance: [task(item)], covers: [item.index], effect: 'change', dependencies: [] })) });
  server = await service(root);
  process.env.HERDR_TEMPORAL_ADDRESS = server.address;
  connection = await connectTemporalWorker(server.address);
  const client = new Client({ connection: server.connection, namespace: server.namespace });
  const taskQueue = randomUUID();
  const admitted = await delegateTemporalIntake(store, root, intake.id, intake.revision,
    async () => ({ address: server.address, namespace: server.namespace, taskQueue }));
  handle = client.workflow.getHandle(admitted.workflowId, admitted.runId);
  const runGuardedRole = async (spec, signal) => {
    const previousAdmission = nextAdmission, admitted = Promise.withResolvers();
    nextAdmission = admitted.promise;
    let entry;
    try {
      entry = { id: spec.id, role: spec.agent.role, task: spec.agent.task, cwd: spec.cwd,
        directory: spec.directory, startedAt: Date.now() };
      roles.push(entry);
      await previousAdmission;
      signal.throwIfAborted();
      assertCopilotRoleLaunchPolicy(spec, policy, nativeEnvironment);
      assert.ok(['developer', 'verifier'].includes(spec.agent.role));
      const item = items.find(item => task(item) === spec.agent.task);
      const developer = spec.agent.role === 'developer';
      assert.ok(item || (!developer && spec.agent.task === brief.outcome), 'Unexpected native role');
      assert.ok(!roles.some(role => role !== entry && role.role === entry.role && role.task === entry.task), 'Unexpected repeated role');
      if (!developer) assert.equal(spec.mvpMode, 'review');
      const head = await git.candidate(spec.cwd);
      entry.head = head;
      const retainedResults = developer ? [] : roles
        .filter(role => role.audit && (!item || role.task === entry.task))
        .map(({ id, role, task, directory }) => {
          const { candidate, summary, pass, evidence } = roleResult(directory);
          return { id, role, task, candidate, summary, pass, evidence };
        });
      const guidance = developer
        ? [
          `This is a documentation-only fixture. Create and commit only ${item.key}.txt containing ${JSON.stringify(item.contents)}.`,
          'The listed project check is Runner-owned. Leave it for Temporal after review. This fixture requests no author-side commands.',
          `Use native file tools and simple Git commands: git add -- ${item.key}.txt, git commit -m "Add ${item.key}.txt", and git rev-parse HEAD.`,
          'Finish with one JSON object containing candidate, summary, evidence and assumptions. Use your observed commit and file evidence. Do not delegate.',
        ].join('\n')
        : [
          'Review the candidate yourself using native view for the listed source files. The retained results below supply the role evidence.',
          `Review files: ${[join(spec.cwd, 'README.md'), ...(item ? [item] : items).map(({ key }) => join(spec.cwd, `${key}.txt`))].join(' and ')}.`,
          'Use the captured candidate, base and fingerprints from this assignment in your verdict. Read no other paths for this fixture.',
          'Return the requested bound JSON. Leave project checks to the Runner. Do not delegate.',
        ].join('\n');
      const launch = { ...spec, args: [...spec.args.filter(arg => arg !== '--yolo'), '--add-dir', spec.directory],
        stdin: `${guidance}\n\n${readInvocationInput(spec)}\n\n${guidance}${
          developer ? '' : `\n\nRetained role results for this fixture\n${JSON.stringify(retainedResults)}`
        }`, stdinArtifact: undefined };
      return await observeRoutedCopilotMetadata(nativeAdapter, root, launch, policy, probes, {
        execute: true, base: head, timeoutMs: 90_000, retainSessionReadiness: true, signal,
        send: (address, prompt, signal) => run(core, ['send', '--json', '--force', address, prompt],
          { env: nativeEnvironment, windowsHide: true, timeout: 15_000, signal }),
        async beforeGrant({ address, identities }) {
          entry.preflight = { address, identities, at: Date.now(), model: testModel, promptGranted: false };
          writeFileSync(join(spec.directory, 'paired-preflight.json'), JSON.stringify(entry.preflight), { flag: 'wx' });
          admitted.resolve();
          if (developer) {
            assert.equal(head, base);
            if (roles.filter(role => role.role === 'developer' && role.preflight).length === 2) authorGate.resolve();
            await Promise.race([authorGate.promise, new Promise((_, reject) => {
              if (signal.aborted) reject(signal.reason);
              else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            })]);
          }
          if (preflightOnly) throw rehearsalStop;
        },
        async verifySource(_, journal) {
          assert.ok(!journal.some(event => event.type === 'subagent.started'));
          const candidate = await git.candidate(spec.cwd);
          assert.equal(await git.command(spec.cwd, 'status', '--porcelain'), '');
          if (developer) {
            assert.equal(await git.command(spec.cwd, 'diff', '--name-only', base, candidate), `${item.key}.txt`);
            assert.equal(fixtureText(join(spec.cwd, `${item.key}.txt`)), item.contents);
            ready.set(item.key, Date.now());
          } else {
            assertPairedCodeOnlyReview(journal);
            assert.equal(candidate, head);
          }
        },
        record(audit) { entry.audit = audit; },
      });
    } catch (error) {
      if (error === rehearsalStop) throw ApplicationFailure.nonRetryable(error.message, 'PairedPreflightClosed');
      throw ApplicationFailure.nonRetryable(`Guarded role ${spec.agent.task} failed: ${error.message}`);
    } finally { admitted.resolve(); }
  };
  const worker = await createFactoryWorker({ connection, namespace: server.namespace, taskQueue, maxHeartbeatThrottleInterval: '1s',
    ...await factoryWorkflows(), activities: {
      ...activities,
      async executeInvocation(spec) {
        if (!spec.agent) {
          effects.push(spec);
          const observed = await activities.executeInvocation(spec);
          if (spec.checkAdmission) checks.push({ id: spec.id, directory: spec.directory,
            args: spec.args, admission: spec.checkAdmission, observed });
          return observed;
        }
        const context = Context.current();
        const pulse = () => context.heartbeat({ invocation: spec.id, directory: spec.directory });
        const signal = context.cancellationSignal;
        pulse();
        let turn = nativeTurns.get(spec.id);
        if (!turn) {
          const controller = new AbortController();
          turn = { spec, controller, result: runGuardedRole(spec, controller.signal) };
          nativeTurns.set(spec.id, turn);
        } else assert.deepEqual(turn.spec, spec, 'Activity observation must retain the exact invocation');
        const heartbeat = setInterval(pulse, 1_000);
        const cancelled = Promise.withResolvers();
        const abort = () => {
          // An expired Activity token loses observation. The next attempt
          // attaches to the same turn and cannot issue another prompt.
          if (!['TIMED_OUT', 'NOT_FOUND'].includes(signal.reason?.message)) turn.controller.abort(signal.reason);
          cancelled.reject(signal.reason);
        };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        try { return await Promise.race([turn.result, cancelled.promise]); }
        finally { clearInterval(heartbeat); signal.removeEventListener('abort', abort); }
      },
      async stopInvocation(spec) {
        const turn = nativeTurns.get(spec.id);
        turn?.controller.abort();
        await turn?.result.catch(() => {});
        return activities.stopInvocation(probes.find(probe => probe.id === spec.id) ?? spec);
      },
      async deliverCandidate(...args) {
        const publication = temporalPublicationProcess(args[0]);
        effects.push(publication);
        maxWriters = Math.max(maxWriters, ++writers);
        try {
          args[4] = probes.find(probe => probe.id === args[4]?.id) ?? args[4];
          const delivery = await activities.deliverCandidate(...args);
          publications.push({ publication, at: Date.now(), delivery, verification: args[2].verification });
          return delivery;
        } finally { writers--; }
      },
    } });

  await worker.runUntil(async () => {
    const observed = await server.connection.withDeadline(Date.now() + budget.readyToDeliveryMs + 180_000,
      () => handle.result()).catch(async error => { await handle.cancel(); throw error; });
    result = { admitted, observed, outcomes: [] };
    writeFileSync(join(root, 'goal-history.json'), JSON.stringify(await handle.fetchHistory()));
    for (const outcome of observed.outcomes) {
      const child = client.workflow.getHandle(outcome.workflowId);
      const execution = await child.describe();
      writeFileSync(join(root, `${outcome.key}-history.json`), JSON.stringify(await child.fetchHistory()));
      const outcomeResult = await child.result().catch(error => {
        if (!preflightOnly || error.cause?.cause?.type !== 'PairedPreflightClosed') throw error;
        return { state: 'prompt grant closed' };
      });
      result.outcomes.push({ key: outcome.key, runId: execution.runId, ...outcomeResult });
    }
    if (preflightOnly) {
      assert.equal(roles.length, 2);
      assert.ok(roles.every(role => role.role === 'developer' && role.preflight &&
        !existsSync(join(role.directory, 'prompt-grant.json.claimed')) &&
        JSON.parse(readFileSync(join(role.directory, 'routed-delegate-ready.json'), 'utf8')).session === role.id));
      assert.deepEqual(result.outcomes.map(outcome => outcome.state), ['prompt grant closed', 'prompt grant closed']);
      assert.equal(checks.length, 0);
      assert.equal(publications.length, 0);
      assert.equal(await git.target(project), base);
      return;
    }
    assert.deepEqual(observed.outcomes.map(outcome => outcome.status), ['Delivered', 'Delivered']);
    assert.equal(observed.aggregate?.pass, true);
    const [first, second] = publications;
    assert.equal(publications.length, 2);
    assert.equal(maxWriters, 1);
    assert.equal(first.delivery.base, base);
    assert.equal(second.delivery.base, first.delivery.commit);
    assert.equal(await git.target(project), second.delivery.commit);
    for (const { publication, delivery } of publications) {
      const parse = name => JSON.parse(readFileSync(join(publication.directory, name), 'utf8'));
      const receipt = parse('stdout.log');
      assert.equal(receipt.base, delivery.base);
      assert.equal(receipt.candidate, delivery.commit);
      publication.startedAt = Date.parse(parse('started.json').startedAt);
      publication.completedAt = Date.parse(parse('result.json').completedAt);
      assert.ok(publication.completedAt >= publication.startedAt);
    }
    assert.ok(second.publication.startedAt >= first.publication.completedAt);
    assert.deepEqual((await git.command(repo, 'reflog', 'show', '--format=%H', 'main')).split('\n'),
      [second.delivery.commit, first.delivery.commit, base]);
    assert.equal(checks.length, 2);
    assert.ok(checks.every(check => check.observed.exitCode === 0 && !check.observed.failureCode));
    assert.deepEqual(checks.map(check => [check.admission.base, check.admission.candidate]),
      publications.map(({ delivery }) => [delivery.base, delivery.commit]));
    assert.equal(roles.length, 5);
    for (const [index, { key }] of items.entries()) assert.ok(publications[index].at - ready.get(key) <= budget.readyToDeliveryMs);
    for (const { key, contents } of items) assert.equal(fixtureText(join(repo, `${key}.txt`)), contents);
  });
} catch (error) {
  errors.push(error);
} finally {
  const shutdown = [];
  for (const { controller } of nativeTurns.values()) controller.abort();
  await Promise.allSettled([...nativeTurns.values()].map(turn => turn.result));
  for (const [owner, specs] of [[adapter, effects], [nativeAdapter, probes]]) for (const spec of specs) {
    if (!existsSync(join(spec.directory, 'containment-required.json'))) continue;
    try {
      if (owner.inspectInvocationProcesses(spec) !== 'NO_LIVE_PROCESSES') {
        const live = await owner.find(spec);
        await owner.stop(live ?? { ...spec, address: `retained:${spec.id}` });
      }
      assert.equal(owner.inspectInvocationProcesses(spec), 'NO_LIVE_PROCESSES');
      shutdown.push({ id: spec.id, directory: spec.directory, state: 'NO_LIVE_PROCESSES' });
    } catch (error) { errors.push(error); }
  }
  for (const closed of await Promise.allSettled([connection?.close(), server?.close(),
    Promise.resolve().then(() => store?.close()), run(core, ['server', 'stop'], { windowsHide: true, timeout: 15_000 })])) {
    if (closed.status === 'rejected') errors.push(closed.reason);
  }
  const scriptSha256 = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
  writeFileSync(join(root, 'proof.json'), JSON.stringify({ mode, scriptSha256, result, budget, ready: Object.fromEntries(ready), roles,
    checks, publications, maxWriters, shutdown, errors: errors.map(String) }, null, 2));
}
if (errors.length) throw new AggregateError(errors, 'Guarded paired delivery remains unqualified');
