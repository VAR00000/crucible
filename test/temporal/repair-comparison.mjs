import '../require-harness.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client, defaultPayloadConverter } from '@temporalio/client';
import { NativeConnection } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { GitDelivery } from '../../src/git.ts';
import { HerdrAdapter } from '../../src/herdr.ts';
import { FactoryStore } from '../../src/store.ts';
import { inspectTemporalIntake } from '../../src/temporal-assignment-status.ts';
import { FixtureRunner } from '../mvp-fixture.ts';
import { herdrCoreSkip } from '../fixture-prerequisites.ts';
import * as activities from '../../src/temporal/activities.mjs';
import { processConsoleTurn } from '../../src/temporal/console-turn.mjs';
import {service,factoryWorkflows} from './service.mjs';
import {defaultHerdrCorePath} from '../../src/herdr-core-path.ts';

function isolateCore(t) {
  const core = process.env.HERDR_CORE_PATH ?? (process.platform === 'win32'
    ? defaultHerdrCorePath() : 'hc');
  const coreState = mkdtempSync(join(tmpdir(), 'hf-repair-comparison-core-'));
  const savedEnvironment = process.env;
  process.env = { ...savedEnvironment, HC_SESSION: `factory-test-${randomUUID()}`, HC_SETTLE_MS: '0',
    XDG_STATE_HOME: join(coreState, 'state'), XDG_CONFIG_HOME: join(coreState, 'config') };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY', 'HERDR_TEMPORAL_ADDRESS']) delete process.env[key];
  t.after(async () => {
    try { await promisify(execFile)(core, ['server', 'stop'], { windowsHide: true, timeout: 15_000 }); }
    finally { process.env = savedEnvironment; }
  });
}

test('Runner and Temporal each repair and deliver the same failed required check', {skip: herdrCoreSkip}, async t => {
  isolateCore(t);
  const counts = [];
  for (const engine of ['runner', 'temporal']) {
    const root = mkdtempSync(join(tmpdir(), 'hf-repair-pair-'));
    const repo = join(root, 'repo'), script = join(root, 'fixture.cjs'), log = join(root, 'effects.jsonl');
    const held = join(root, 'check-held'), release = join(root, 'check-release'), failed = join(root, 'check-failed.json');
    const git = new GitDelivery(), adapter = new HerdrAdapter();
    mkdirSync(repo);
    await git.command(repo, 'init', '-b', 'main');
    await git.command(repo, 'config', 'user.name', 'Fixture');
    await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
    writeFileSync(join(repo, 'README.md'), 'baseline');
    await git.command(repo, 'add', '.');
    await git.command(repo, 'commit', '-m', 'baseline');
    const base = await git.candidate(repo);
    const start = Date.now();
    writeFileSync(script, `const assert = require('node:assert/strict'), fs = require('node:fs'), cp = require('node:child_process');
      const git = (...args) => cp.execFileSync('git', args, { encoding: 'utf8' }).trim();
      const role = process.argv[2], documentation = fs.readFileSync('README.md', 'utf8'), candidate = git('rev-parse', 'HEAD');
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ role, candidate, documentation, at: Date.now() }) + '\\n');
      if (role === 'developer') {
        fs.writeFileSync('README.md', documentation === 'baseline' ? 'incomplete' : 'complete');
        git('add', 'README.md'); git('commit', '-m', 'fixture documentation');
        console.log(JSON.stringify({ candidate: git('rev-parse', 'HEAD'), summary: 'Updated documentation' }));
      } else if (role === 'check') {
        if (documentation === 'incomplete') {
          fs.writeFileSync(${JSON.stringify(held)}, '', { flag: 'wx' });
          const timer = setInterval(() => {
            if (!fs.existsSync(${JSON.stringify(release)})) return;
            clearInterval(timer);
            fs.writeFileSync(${JSON.stringify(failed)}, JSON.stringify({ candidate, exitCode: 1, at: Date.now() }), { flag: 'wx' });
            process.exitCode = 1;
          }, 20);
          return;
        }
        assert.equal(documentation, 'complete');
      } else {
        assert.equal(role, 'verifier');
        assert.equal(documentation, 'complete');
        assert.equal(git('rev-parse', 'refs/heads/main'), ${JSON.stringify(base)});
        console.log(JSON.stringify({ candidate, pass: true, findings: [], evidence: ['Read the committed documentation'] }));
      }`);
    const command = role => ({ executable: process.execPath, args: [script, role] });
    const project = { id: 'fixture', repo, target: 'main',
      checks: [{ name: 'Complete documentation', kind: 'test', ...command('check') }] };
    const brief = { project: project.id, outcome: 'Document the fixture', acceptance: ['README says complete'], dependencies: [] };
    const statusReads = 5;
    const observations = () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const observeHeldCheck = async (advance, observe) => {
      const until = Date.now() + 30_000;
      while (!existsSync(held) && Date.now() < until) {
        await advance?.();
        await delay(30);
      }
      assert.ok(existsSync(held), `${engine} did not reach the first required check`);
      const before = observations();
      assert.deepEqual(before.map(item => item.role), ['developer', 'check']);
      const began = performance.now();
      const status = await observe();
      for (let read = 1; read < statusReads; read++) {
        await delay(125);
        assert.deepEqual(await observe(), status);
        assert.deepEqual(observations(), before);
        assert.equal(existsSync(failed), false);
      }
      writeFileSync(release, '', { flag: 'wx' });
      return Math.round(performance.now() - began);
    };
    let coordinatorInvocations = 0;
    let heldCheckMs;
    if (engine === 'runner') {
      const store = new FactoryStore(join(root, 'factory.sqlite'));
      const runner = new FixtureRunner(store, adapter, git, root, command, () => {
        coordinatorInvocations++;
        throw Error('A settled first-attempt brief must not launch another Coordinator');
      });
      const job = store.accept(brief);
      try {
        const tick = () => runner.tick(project);
        heldCheckMs = await observeHeldCheck(tick, async () => {
          await tick();
          const { phase, invocation } = store.get(job.id);
          assert.ok(invocation?.spec.id);
          return { phase, invocation: invocation.spec.id };
        });
        const deadline = Date.now() + 45_000;
        while (store.get(job.id).phase !== 'Delivered' && Date.now() < deadline) {
          await runner.tick(project);
          await delay(30);
        }
        const result = store.get(job.id);
        assert.equal(result.phase, 'Delivered', JSON.stringify(result));
        const failures = store.history(job.id).filter(event => event.type === 'invocation-unsuccessful');
        assert.equal(failures.length, 1);
        assert.match(JSON.stringify(failures[0].details), /check completed, exit 1/);
        assert.equal(result.verification.candidate, await git.target(project));
      } finally {
        try {
          const invocation = store.get(job.id).invocation;
          if (invocation?.handle) await adapter.stop(invocation.handle);
        } finally { store.close(); }
      }
    } else {
      const id = randomUUID(), workspace = await git.create(project, id, join(root, 'work'));
      const author = { ...command('developer'), id, cwd: workspace.path, directory: join(root, 'author') };
      const verifier = { ...command('verifier'), id: randomUUID(), cwd: workspace.path, directory: join(root, 'verifier') };
      const server = await service(root);
      try {
        const connection = await NativeConnection.connect({ address: server.address });
        try {
          const client = new Client({ connection: server.connection, namespace: server.namespace }).workflow;
          const worker = await createFactoryWorker({ connection, namespace: server.namespace, taskQueue: id, activities,
            ...await factoryWorkflows() });
          const result = await worker.runUntil(async () => {
            const handle = await client.start('invocationProof', { workflowId: id, taskQueue: id,
              args: [author, [], { invocation: verifier, base, project, repair: true, deliver: true }] });
            try {
              heldCheckMs = await observeHeldCheck(undefined, async () => {
                const control = await handle.query('controlState');
                const { events } = await handle.fetchHistory();
                const dispatches = events.filter(event => event.activityTaskScheduledEventAttributes ||
                  event.startChildWorkflowExecutionInitiatedEventAttributes).map(event => event.eventId.toString());
                return { control, dispatches };
              });
              const result = await handle.result();
              const { events } = await handle.fetchHistory();
              const completedChecks = events.flatMap(event => {
                const completed = event.childWorkflowExecutionCompletedEventAttributes;
                const payload = completed?.result?.payloads?.[0];
                return completed?.workflowExecution?.workflowId?.includes('/check/') && payload
                  ? [defaultPayloadConverter.fromPayload(payload)] : [];
              });
              assert.deepEqual(completedChecks.map(check => check.exitCode), [1, 0, 0]);
              return result;
            } catch (error) {
              if ((await handle.describe()).status.name === 'RUNNING') {
                await handle.cancel();
                await assert.rejects(handle.result(), failure => failure.cause?.name === 'CancelledFailure');
              }
              throw error;
            }
          });
          assert.equal(result.repairs, 1);
          assert.equal(result.delivery?.status, 'delivered', result.delivery?.finding);
          assert.equal(result.verification.candidate, await git.target(project));
        } finally {
          try {
            for (const entry of readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
              const manifest = join(root, entry.name, 'invocation.json');
              if (!existsSync(manifest)) continue;
              const invocation = JSON.parse(readFileSync(manifest, 'utf8'));
              const handle = await adapter.find(invocation);
              if (handle && (await adapter.observe(handle)).state === 'running') await adapter.stop(handle);
            }
          } finally { await connection.close(); }
        }
      } finally { await server.close(); }
    }
    const effects = observations();
    assert.deepEqual(effects.map(item => item.role), ['developer', 'check', 'developer', 'check', 'verifier', 'check']);
    const authors = effects.filter(item => item.role === 'developer');
    const checks = effects.filter(item => item.role === 'check');
    const verifiers = effects.filter(item => item.role === 'verifier');
    assert.deepEqual(authors.map(item => item.documentation), ['baseline', 'incomplete']);
    assert.deepEqual(checks.map(item => item.documentation), ['incomplete', 'complete', 'complete']);
    assert.equal(checks[0].candidate, authors[1].candidate);
    const failure = JSON.parse(readFileSync(failed, 'utf8'));
    assert.equal(failure.candidate, checks[0].candidate);
    assert.equal(failure.exitCode, 1);
    assert.ok(failure.at >= checks[0].at && authors[1].at >= failure.at);
    assert.equal(verifiers.length, 1);
    const target = await git.target(project);
    assert.notEqual(target, base);
    const targetHistory = (await git.command(repo, 'reflog', 'show', '--format=%H', 'refs/heads/main')).split(/\r?\n/);
    assert.deepEqual(targetHistory, [target, base]);
    assert.equal(await git.command(repo, 'show', 'main:README.md'), 'complete');
    assert.equal(verifiers[0].candidate, target);
    assert.ok(checks.slice(1).every(item => item.candidate === target));
    counts.push({ engine, coordinatorInvocations, authors: authors.length, requiredChecks: checks.length,
      verifiers: verifiers.length, targetUpdates: targetHistory.length - 1, heldCheckMs, statusReads, extraEffectsWhileHeld: 0,
      checkFailureToRepairStartMs: authors[1].at - failure.at, coldFixtureMs: Date.now() - start });
  }
  t.diagnostic(JSON.stringify(counts));
});

test('Runner and Temporal each dispatch once per human planning input and stay quiet during status reads', {skip: herdrCoreSkip}, async t => {
  isolateCore(t);
  const counts = [];
  for (const engine of ['runner', 'temporal']) {
    const root = mkdtempSync(join(tmpdir(), 'hf-planning-comparison-'));
    const repo = join(root, 'repo'), log = join(root, 'launches'), release = join(root, 'release');
    const git = new GitDelivery(), adapter = new HerdrAdapter();
    const project = { id: 'planning', repo, target: 'main', checks: [] };
    const script = `const fs = require('node:fs');
      const [log, release, input] = process.argv.slice(1);
      fs.appendFileSync(log, input + '\\n');
      const timer = setInterval(() => {
        if (input === 'First input' && !fs.existsSync(release)) return;
        clearInterval(timer);
        console.log(JSON.stringify({ message: 'Reply to ' + input, notes: '', ready: false }));
      }, 20);`;
    const command = intake => ({ executable: process.execPath,
      args: ['-e', script, log, release, intake.messages.at(-1).content] });
    const launches = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    mkdirSync(repo);
    await git.command(repo, 'init', '-b', 'main');
    const store = new FactoryStore(join(root, 'factory.sqlite'));
    try {
      store.registerProject(project);
      if (engine === 'temporal') {
        assert.deepEqual(store.fenceDrainedRepository(repo, 'planning-comparison'), []);
        assert.deepEqual(store.selectTemporalRoute(repo, 'planning-comparison'), []);
      }
      const intake = store.createIntake(project.id, 'First input');
      const exercise = async ({ begin, advance, status }) => {
        const waitFor = async condition => {
          const deadline = Date.now() + 20_000;
          while (!condition() && Date.now() < deadline) {
            await advance();
            await delay(40);
          }
          assert.ok(condition(), 'Planning did not reach its expected checkpoint');
        };
        const settled = () => !store.intake(intake.id).pending;
        const snapshots = async expected => {
          const started = performance.now();
          const current = await status();
          for (let i = 0; i < 5; i++) {
            await advance();
            await delay(125);
            assert.deepEqual(await status(), current);
            assert.deepEqual(launches(), expected);
          }
          return Math.round(performance.now() - started);
        };
        begin(intake);
        await waitFor(() => launches().length === 1);
        const heldMs = await snapshots(['First input']);
        writeFileSync(release, '', { flag: 'wx' });
        await waitFor(settled);
        const idleMs = await snapshots(['First input']);
        begin(store.requestIntakeMessage(intake.id, 'Second input'));
        await waitFor(settled);
        assert.deepEqual(store.intake(intake.id).messages, [
          { role: 'user', content: 'First input' }, { role: 'assistant', content: 'Reply to First input' },
          { role: 'user', content: 'Second input' }, { role: 'assistant', content: 'Reply to Second input' },
        ]);
        assert.deepEqual(launches(), ['First input', 'Second input']);
        counts.push({ engine, planningLaunches: launches().length, heldMs, idleMs, statusReads: 12, extraLaunches: 0 });
      };
      if (engine === 'runner') {
        const runner = new FixtureRunner(store, adapter, git, root, () => assert.fail('No delivery role expected'), command);
        try {
          await exercise({ begin() {}, advance: () => runner.tick(project), status: () => {
            const current = store.intake(intake.id);
            return { pending: current.pending, invocation: current.invocation?.spec.id };
          } });
        } finally {
          const current = store.intake(intake.id);
          if (current.invocation?.handle) await adapter.stop(current.invocation.handle);
        }
      } else {
        const server = await service(root);
        try {
          const connection = await NativeConnection.connect({ address: server.address });
          try {
            const binding = { address: server.address, namespace: server.namespace, taskQueue: randomUUID() };
            const worker = await createFactoryWorker({ connection, namespace: server.namespace, taskQueue: binding.taskQueue, activities,
              ...await factoryWorkflows() });
            await worker.runUntil(async () => {
              const controller = new AbortController();
              let pending;
              try {
                await exercise({ begin(current) {
                  const id = randomUUID();
                  store.updateIntake(current.id, current.revision, { temporalTurnInvocation: {
                    ...command(current), id, directory: join(root, 'invocations', id), cwd: repo,
                  } });
                  pending = processConsoleTurn(store, root, current.id, controller.signal, async () => binding);
                  pending.catch(() => {});
                }, advance() {}, async status() {
                  const { runId, status } = await inspectTemporalIntake(store, intake.id, server.address);
                  return { runId, status };
                } });
                await pending;
              } finally {
                if (!existsSync(release)) writeFileSync(release, '', { flag: 'wx' });
                controller.abort();
                await pending?.catch(() => {});
                const spec = store.intake(intake.id).temporalTurnInvocation;
                if (spec && existsSync(join(spec.directory, 'invocation.json'))) {
                  const handle = await adapter.find(spec);
                  if (handle && (await adapter.observe(handle)).state === 'running') await adapter.stop(handle);
                }
              }
            });
          } finally { await connection.close(); }
        } finally { await server.close(); }
      }
      assert.deepEqual(store.list(project.id), []);
      assert.equal(await git.command(repo, 'status', '--porcelain'), '');
    } finally { store.close(); }
  }
  t.diagnostic(JSON.stringify(counts));
});
