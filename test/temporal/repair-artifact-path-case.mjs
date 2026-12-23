import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {caseAssignmentInput,caseOutcome} from '../case-fixture.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Context } from '@temporalio/activity';
import { Client, defaultPayloadConverter } from '@temporalio/client';
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { GitDelivery } from '../../src/project/git.ts';
import { FactoryStore } from '../../src/store.ts';
import { controlRoutedAssignment, routedAssignmentStatus, routedTemporalWorkerViews } from '../../src/work/temporal-assignment-status.ts';
import { HerdrAdapter } from '../../src/agents/herdr.ts';
import { RECOVERED_VERIFIER_PAUSED, VERIFIER_TRANSPORT_STOPPED } from '../../src/contracts/temporal-evidence-signatures.ts';
import { temporalFixtureCli } from '../../src/platform/temporal-fixture-path.ts';
import * as activities from '../../src/temporal/activities.mjs';
import { startRoutedAssignment, startRoutedIntakeTurn } from '../../src/temporal/assignment-client.ts';
import { reconcileIntakeTurn } from '../../src/temporal/intake-turn-client.ts';
import { evidenceReferences } from '../../src/temporal/evidence-references.mjs';
import { factoryWorkflows, sharedTemporalService } from './service.mjs';

const startTemporal = sharedTemporalService();

Runtime.install({ logger: new DefaultLogger('ERROR') });

const recoveryCases = new Map([
  ['retry', 'Windows retries an immutable overlong verifier dispatch and retains its source verdict'],
  ['after-claim', 'Windows retries the same Verifier after Worker loss following its dispatch claim'],
  ['after-claim-pause', 'Windows settles a Verifier pause after the dispatch claim and before native launch'],
  ['before-preparation', 'Windows pauses an overlong Verifier before preparation and resumes its source review'],
  ['before-retry-update', 'Windows settles an accepted outcome pause before the overlong Verifier retries'],
  ['held-activity-update', 'Windows settles an outcome pause over an exact directory-failure Activity hold'],
  ['after-admission-update', 'Windows fences delayed Core dispatch after an accepted outcome pause'],
  ['before-startup-update', 'Windows fences role startup after the recovered wrapper publishes started.json'],
  ['after-startup-update', 'Windows confirms the recovered Verifier stopped before acknowledging an outcome pause'],
  ['observation-stop-update', 'Windows retains the Verifier pause across an in-flight native observation'],
  ['status-before-stop-update', 'Windows reports Pausing until the recovered Verifier stop is confirmed'],
  ['overlapping-pause-update', 'Windows makes both outcome pauses wait for the same Verifier stop'],
  ['before-dispatch', 'Windows pauses an overlong Verifier with a prepared manifest and resumes its source review'],
]);

export function repairArtifactPathCase(scenario) {
test(recoveryCases.get(scenario), { skip: herdrCoreSkip || process.platform !== 'win32' }, async t => {
  const updatePause = scenario.endsWith('-update');
  const activityHold = scenario === 'held-activity-update';
  const startupPending = scenario === 'before-startup-update';
  const statusBeforeStop = scenario === 'status-before-stop-update';
  const observationRace = scenario === 'observation-stop-update' || statusBeforeStop;
  const overlappingPause = scenario === 'overlapping-pause-update';
  const startupWon = scenario === 'after-startup-update' || observationRace || overlappingPause;
  const heldObservation = Promise.withResolvers();
  const releaseObservation = Promise.withResolvers();
  const heldStop = Promise.withResolvers();
  const releaseStop = Promise.withResolvers();
  let rawObservation, firstPauseResult;
  const pause = updatePause || scenario.startsWith('before-') || scenario === 'after-claim-pause';
  const root = mkdtempSync(join(tmpdir(), 'hf-path-'));
  const repo = join(root, 'repo');
  const queue = randomUUID();
  t.diagnostic(`Private evidence directory ${root}`);
  const environment = {
    HC_SESSION: `factory-test-${queue}`, HC_SETTLE_MS: '0',
    XDG_STATE_HOME: join(root, 'core-state'), XDG_CONFIG_HOME: join(root, 'core-config'),
    HC_SOCKET: undefined, HC_TERMINAL_ID: undefined, SSH_CONNECTION: undefined, SSH_CLIENT: undefined, SSH_TTY: undefined,
  };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  const setEnvironment = values => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  setEnvironment(environment);
  t.after(() => setEnvironment(previous));

  mkdirSync(repo);
  const git = new GitDelivery();
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Windows path fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  await git.command(repo, 'commit', '--allow-empty', '-m', 'Base');
  const base = await git.candidate(repo);
  writeFileSync(join(repo, 'README.md'), 'Verified source');
  await git.command(repo, 'add', 'README.md');
  await git.command(repo, 'commit', '-m', 'Candidate');
  const candidate = await git.candidate(repo);
  const runs = join(root, 'verifier-runs');
  const authorRun = join(root, 'author-run');
  const release = join(root, 'release-verifier');
  const releaseStartup = join(root, 'release-startup');
  const owner = { id: randomUUID(), directory: join(root, 'developer'), cwd: repo, executable: process.execPath,
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(authorRun)}, '', { flag: 'wx' });`] };
  const lineage = ('-resume-2-' + randomUUID() + '-repair-9').repeat(4) + '-repair-10-resume-123-repair-9-resume-2';
  const verifier = {
    ...owner, id: randomUUID() + lineage, directory: join(root, 'verifier-' + lineage),
    agent: { role: 'verifier', name: 'Verifier' },
    args: ['-e', `const fs = require('node:fs'), assert = require('node:assert/strict');
      const context = JSON.parse(fs.readFileSync(0, 'utf8').split('Verification candidate:\\n').at(-1));
      assert.equal(context.candidate, ${JSON.stringify(candidate)});
      assert.equal(context.base, ${JSON.stringify(base)});
      assert.equal(fs.readFileSync('README.md', 'utf8'), 'Verified source');
      fs.appendFileSync(${JSON.stringify(runs)}, 'verifier\\n');
      const release = ${JSON.stringify(release)}, deadline = Date.now() + 12_000;
      while (!fs.existsSync(release) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      assert.ok(fs.existsSync(release));
      console.log(JSON.stringify({candidate: context.candidate, pass:true, findings:[], evidence:['Reviewed README.md']}));`],
  };
  assert.equal(basename(verifier.directory).length, 268);
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  t.after(() => store.close());
  const project = { id: 'windows-path-fixture', repo, target: 'main', checks: [] };
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo, queue), []);
  assert.deepEqual(store.selectTemporalRoute(repo, queue), []);
  const intake = store.createIntake(project.id, 'Review the existing candidate', {
    brief: { outcome: caseOutcome('Review the existing source','Verify README.md.'), acceptance: ['Verify README.md'], dependencies: [] }, backend: null,
  });
  const server = await startTemporal();
  const connection = await NativeConnection.connect({ address: server.address });
  const client = new Client({ connection: server.connection, namespace: server.namespace });
  const workflows = await factoryWorkflows();
  const workerWith = executeInvocation => createFactoryWorker({
    connection, namespace: server.namespace, taskQueue: queue, ...workflows,
    activities: { ...activities, executeInvocation, async stopInvocation(spec, ...args) {
      try {
        if (overlappingPause && spec.id === verifier.id && args[0] === true) {
          heldStop.resolve();
          await releaseStop.promise;
        }
        const result = await activities.stopInvocation(spec, ...args);
        if (statusBeforeStop && spec.id === verifier.id && args[0] === true) {
          assert.equal(result, 'stopped');
          heldStop.resolve();
          await releaseStop.promise;
        }
        if (pause) t.diagnostic(`Stop ${spec.id}: ${result ?? 'stopped'}`);
        return result;
      } catch (error) {
        if (pause) t.diagnostic(`Stop ${spec.id}: ${error.message}`);
        throw error;
      }
    } },
  });
  const waitFor = async (check, description = 'verifier evidence') => {
    const end = Date.now() + 12_000;
    while (Date.now() < end) {
      const observed = await check();
      if (observed) return observed;
      await delay(100);
    }
    assert.fail(`Timed out waiting for ${description}`);
  };
  try {
    const before = await workerWith(spec => {
      // The previous Worker fails before it can write a manifest or launch Core.
      // Skip the new Verifier mapping to exercise the existing directory-failure hold.
      if (spec.id === verifier.id && activityHold) return activities.executeInvocation({ ...spec, agent: undefined });
      if (spec.id === verifier.id) mkdirSync(spec.directory, { recursive: true });
      return activities.executeInvocation(spec);
    });
    const workflow = await startRoutedAssignment(client.workflow, store, intake.id, intake.revision, queue,
      [{ ...owner, stdin: caseAssignmentInput(intake.brief) }, [], { invocation: verifier, base }, undefined, false, undefined, false, true]);
    const child = client.workflow.getHandle(`${workflow.workflowId}/review/${verifier.id}`);
    const blocked = await before.runUntil(() => waitFor(async () => {
      const state = await child.describe().catch(error => {
        if (error.name !== 'WorkflowNotFoundError') throw error;
      });
      const activity = state?.raw.pendingActivities?.find(item => item.activityType?.name === 'executeInvocation');
      return activity?.lastFailure && (!activityHold || activity.paused) && { activity, runId: state.runId };
    }));
    t.diagnostic(`Before replacement: ${blocked.activity.lastFailure.message}`);
    assert.match(blocked.activity.lastFailure.message, /ENOENT|ENAMETOOLONG/);
    assert.equal(existsSync(runs), false);
    const runId = store.intake(intake.id).temporalAdmission.runId;
    await waitFor(async () => {
      for await (const item of client.workflow.list({ query: `RunId = '${runId}'` })) {
        if (item.workflowId === workflow.workflowId) return true;
      }
      return false;
    });

    const acknowledgeCancellation = async () => {
      const context = Context.current();
      while (!context.cancellationSignal.aborted) {
        context.heartbeat();
        await delay(50);
      }
      context.cancellationSignal.throwIfAborted();
    };
    let prepared;
    let lostDispatch = false;
    if (scenario.startsWith('after-claim')) {
      const launch = HerdrAdapter.prototype.launch;
      t.mock.method(HerdrAdapter.prototype, 'launch', function(spec, beforeStart, retryDispatch) {
        if (spec.id !== verifier.id || lostDispatch) return launch.call(this, spec, beforeStart, retryDispatch);
        return launch.call(this, spec, async () => {
          await beforeStart();
          assert.deepEqual(JSON.parse(readFileSync(join(spec.directory, 'verifier-transport-dispatch.json'), 'utf8')),
            { id: spec.id, decision: 'launch' });
          assert.equal(existsSync(join(spec.directory, 'started.json')), false);
          assert.equal(await this.find(spec), undefined);
          lostDispatch = true;
          if (scenario === 'after-claim-pause') {
            prepared = spec;
            await acknowledgeCancellation();
          }
          t.diagnostic('Worker lost after its dispatch claim, before a Core terminal or native process existed');
          throw Error('Fixture lost the Worker before native launch');
        }, retryDispatch);
      });
    }
    if (scenario === 'after-claim-pause') {
      const find = HerdrAdapter.prototype.find;
      t.mock.method(HerdrAdapter.prototype, 'find', function(spec) {
        let activityType;
        try { activityType = Context.current().info.activityType; }
        catch { /* Test readback is outside an Activity. */ }
        if (spec.id === verifier.id && activityType === 'stopInvocation') throw Error('Core lookup is unavailable');
        return find.call(this, spec);
      });
    }
    if (scenario === 'before-dispatch') {
      const launch = HerdrAdapter.prototype.launch;
      t.mock.method(HerdrAdapter.prototype, 'launch', function(spec, beforeStart, retryDispatch) {
        if (spec.id !== verifier.id || prepared) return launch.call(this, spec, beforeStart, retryDispatch);
        return launch.call(this, spec, async () => {
          assert.deepEqual(JSON.parse(readFileSync(join(spec.directory, 'invocation.json'), 'utf8')), spec);
          prepared = spec;
          await acknowledgeCancellation();
        }, retryDispatch);
      });
    }
    let lostCompletion = false;
    let scheduledRetry;
    const retryReady = Promise.withResolvers();
    const releaseRetry = Promise.withResolvers();
    if (scenario === 'after-admission-update') {
      const launch = HerdrAdapter.prototype.launch;
      t.mock.method(HerdrAdapter.prototype, 'launch', function(spec, beforeStart, retryDispatch) {
        if (spec.id !== verifier.id) return launch.call(this, spec, beforeStart, retryDispatch);
        return launch.call(this, spec, async () => {
          await beforeStart();
          retryReady.resolve();
          await releaseRetry.promise;
        }, retryDispatch);
      });
    }
    let originalExecution;
    if (observationRace) {
      const observe = HerdrAdapter.prototype.observe;
      t.mock.method(HerdrAdapter.prototype, 'observe', async function(handle) {
        if (handle.id !== verifier.id || rawObservation) return observe.call(this, handle);
        await waitFor(() => existsSync(runs), 'the role to begin before the observation');
        heldObservation.resolve();
        await releaseObservation.promise;
        rawObservation = await observe.call(this, handle);
        return rawObservation;
      });
    }
    if (startupPending || startupWon) {
      const command = HerdrAdapter.prototype.command;
      t.mock.method(HerdrAdapter.prototype, 'command', function(args, ...options) {
        if (args[0] === 'run' && args.includes(`factory-invocation=${verifier.id}`)) {
          const launcher = args.at(-1), directory = dirname(launcher);
          originalExecution = JSON.parse(readFileSync(join(directory, 'invocation.json'), 'utf8'));
          if (startupPending) {
            const hook = `import fs from 'node:fs';
            import { syncBuiltinESMExports } from 'node:module';
            const rename = fs.renameSync;
            fs.renameSync = (from, to) => {
              rename(from, to);
              if (to !== ${JSON.stringify(join(directory, 'started.json'))}) return;
              const gate = ${JSON.stringify(releaseStartup)}, deadline = Date.now() + 12_000;
              while (!fs.existsSync(gate) && Date.now() < deadline)
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
              if (!fs.existsSync(gate)) throw Error('Fixture startup gate expired');
            };
            syncBuiltinESMExports();
          `;
            writeFileSync(launcher, hook + readFileSync(launcher, 'utf8'));
          }
        }
        return command.call(this, args, ...options);
      });
    }
    if (scenario === 'after-claim') {
      const interrupted = await workerWith(activities.executeInvocation);
      await interrupted.runUntil(() => waitFor(async () => (await child.describe()).raw.pendingActivities
        ?.some(item => item.lastFailure?.message === 'Fixture lost the Worker before native launch'), 'the lost dispatch attempt'));
    }
    const after = await workerWith(async spec => {
      if (spec.id === verifier.id) scheduledRetry = spec;
      if (scenario === 'before-retry-update' && spec.id === verifier.id) {
        retryReady.resolve();
        await releaseRetry.promise;
      }
      if (scenario === 'before-preparation' && spec.id === verifier.id) await acknowledgeCancellation();
      if (prepared && spec.id !== verifier.id && spec.agent?.role === 'verifier') {
        const lateRetry = await activities.executeInvocation(scheduledRetry);
        assert.equal(lateRetry.failureCode, VERIFIER_TRANSPORT_STOPPED);
        assert.deepEqual(lateRetry.execution, prepared);
        t.diagnostic('A late retry of the original Verifier read the cancellation receipt and did not launch');
      }
      const observed = await activities.executeInvocation(spec);
      if (spec.id === verifier.id && !lostCompletion) {
        if (updatePause) {
          firstPauseResult = observed;
          assert.equal(existsSync(runs), startupWon, 'Role starts must match the observed startup order');
          if (statusBeforeStop) return observed;
        } else assert.equal(observed.state, 'completed');
        lostCompletion = true;
        throw Error('Fixture lost the activity acknowledgement');
      }
      return observed;
    });
    if (scenario === 'before-preparation') await workflow.signal('pause');
    const result = await after.runUntil(async () => {
      if (pause) {
        if (updatePause) {
          if (startupPending) {
            await waitFor(() => originalExecution && existsSync(join(originalExecution.directory, 'started.json')),
              'the recovered wrapper to publish started.json');
            assert.equal(existsSync(join(originalExecution.directory, 'verifier-transport-startup.json')), false);
            assert.equal(existsSync(runs), false);
            t.diagnostic('The wrapper published started.json and is held before the startup decision');
          } else if (startupWon) {
            await waitFor(() => existsSync(runs), 'the recovered role to begin');
            assert.equal(new HerdrAdapter().inspectInvocationProcesses(originalExecution), 'LIVE');
            if (observationRace) await heldObservation.promise;
          } else if (!activityHold) await retryReady.promise;
          try {
            const requestPause = expectedRevision => client.withDeadline(Date.now() + 5_000, () =>
              workflow.executeUpdate('setAssignmentPaused', {
                updateId: `fixture-pause-${expectedRevision}`, args: [{ paused: true, expectedRevision }],
              }));
            const first = activityHold
              ? controlRoutedAssignment(client.workflow, store, intake.id, {
                kind: 'pause', updateId: 'fixture-hold-pause', expectedRevision: 0,
              })
              : requestPause(0);
            if (statusBeforeStop) {
              // The status assertion can fail before the pause update completes.
              void first.catch(() => {});
              await heldStop.promise;
              releaseObservation.resolve();
              assert.equal((await child.result()).failureCode, RECOVERED_VERIFIER_PAUSED);
              await waitFor(async () => (await workflow.fetchHistory()).events.some(event =>
                event.childWorkflowExecutionCompletedEventAttributes?.workflowExecution?.workflowId === child.workflowId),
              'the parent to receive the original Verifier result');
              const status = await routedAssignmentStatus(client.workflow, store, intake.id);
              assert.equal(status.control.phase, 'Pausing', 'the stop Activity has yet to confirm the pause');
              assert.equal(status.control.pausedByUser, true);
              t.diagnostic('Routed status remained Pausing after the original Verifier completed and before stop acknowledgement');
              releaseStop.resolve();
            }
            if (overlappingPause) {
              await heldStop.promise;
              const second = requestPause(1);
              await waitFor(async () => (await workflow.query('controlState')).controlRevision === 2,
                'the second pause to be accepted');
              assert.equal(new HerdrAdapter().inspectInvocationProcesses(originalExecution), 'LIVE');
              releaseStop.resolve();
              assert.deepEqual(await second, { controlRevision: 2, pausedByUser: true, phase: 'Pausing' });
            }
            const accepted = await first;
            assert.deepEqual(accepted, { controlRevision: 1, pausedByUser: true, phase: 'Pausing' });
            if (activityHold) {
              const exactChild = client.workflow.getHandle(child.workflowId, blocked.runId);
              const pending = (await exactChild.describe()).raw.pendingActivities;
              assert.equal(pending.length, 1);
              assert.equal(pending[0].activityId, blocked.activity.activityId);
              assert.equal(pending[0].paused, true);
              assert.ok(pending[0].pauseInfo.manual.reason.includes(verifier.directory));
              assert.match(pending[0].pauseInfo.manual.reason, /ENOENT|ENAMETOOLONG/);
              assert.equal((await routedAssignmentStatus(client.workflow, store, intake.id)).control.phase, 'Pausing');
              assert.equal(existsSync(runs), false);
              t.diagnostic(`Exact directory-failure hold on ${child.workflowId}/${blocked.runId}/${pending[0].activityId}; outcome is Pausing with zero role starts`);
              const cli = temporalFixtureCli(fileURLToPath(new URL('../../', import.meta.url)), process.cwd());
              const output = execFileSync(cli, ['activity', 'unpause', '--address', server.address,
                '--namespace', server.namespace, '--workflow-id', child.workflowId, '--run-id', blocked.runId,
                '--activity-id', pending[0].activityId], {
                encoding: 'utf8', timeout: 5_000, windowsHide: true,
              });
              t.diagnostic(`Temporal CLI released the exact Activity hold: ${output.trim()}`);
            }
            if (startupWon) {
              assert.equal(new HerdrAdapter().inspectInvocationProcesses(originalExecution), 'NO_LIVE_PROCESSES');
              assert.ok(existsSync(join(originalExecution.directory, 'stop-requested.json')));
              t.diagnostic('Pause acknowledgement followed confirmed stop of the original contained role');
            }
          } finally {
            releaseRetry.resolve();
            releaseObservation.resolve();
            releaseStop.resolve();
            if (startupPending) writeFileSync(releaseStartup, '');
          }
        }
        if (observationRace) {
          await waitFor(() => firstPauseResult, 'the in-flight observation to return');
          assert.equal(rawObservation.state, 'interrupted');
          assert.equal(firstPauseResult.failureCode, RECOVERED_VERIFIER_PAUSED,
            'The confirmed pause must take precedence over the native interruption');
          t.diagnostic('An in-flight observation returned interrupted after stop and retained the pause result');
        }
        if (scenario === 'before-dispatch' || scenario === 'after-claim-pause') {
          await waitFor(() => prepared, 'the recovered manifest before native launch');
          assert.notEqual(prepared.directory, verifier.directory);
          assert.equal(existsSync(join(prepared.directory, 'verifier-transport-dispatch.json')), scenario === 'after-claim-pause');
          assert.equal(await new HerdrAdapter().find(prepared), undefined);
          t.diagnostic(`Recovered manifest prepared before native launch at ${prepared.directory}`);
          await workflow.signal('pause');
        }
        try {
          await waitFor(async () => {
            assert.equal(existsSync(runs), startupWon, 'A Verifier started while the pause was pending');
            return (await workflow.query('controlState')).phase === 'Paused';
          }, 'the Verifier pause to settle');
        } catch (error) {
          for (const handle of [workflow, child]) {
            const state = await handle.describe();
            t.diagnostic(JSON.stringify({ workflow: handle.workflowId, status: state.status.name,
              pending: state.raw.pendingActivities?.map(item => ({ activity: item.activityType?.name, attempt: item.attempt,
                state: item.state, failure: item.lastFailure?.message })) }));
          }
          throw error;
        }
        if (updatePause) {
          const deferred = await child.result();
          assert.equal(lostCompletion, !statusBeforeStop);
          assert.equal(firstPauseResult.failureCode, RECOVERED_VERIFIER_PAUSED);
          assert.equal(deferred.failureCode, RECOVERED_VERIFIER_PAUSED);
          assert.equal(deferred.execution.id, verifier.id);
          if (scenario === 'after-admission-update') {
            assert.ok(existsSync(join(deferred.directory, 'started.json')), 'The delayed Core request reached its wrapper');
            assert.deepEqual(JSON.parse(readFileSync(join(deferred.directory, 'verifier-transport-startup.json'), 'utf8')),
              { id: verifier.id, decision: 'cancel' });
          }
          if (startupPending) {
            assert.equal(deferred.directory, originalExecution.directory);
            const adapter = new HerdrAdapter();
            const handle = { id: verifier.id, directory: deferred.directory, address: `retained:${verifier.id}` };
            const stopped = await waitFor(async () => {
              const observed = await adapter.observe(handle);
              return observed.state === 'completed' && observed;
            }, 'the held wrapper to finish without running the role');
            assert.equal(stopped.failureCode, VERIFIER_TRANSPORT_STOPPED);
            t.diagnostic('The released wrapper returned the startup stop result without running the Verifier');
          }
          assert.equal((await child.describe()).runId, blocked.runId);
          const history = await child.fetchHistory();
          const scheduled = history.events.flatMap(event =>
            event.activityTaskScheduledEventAttributes?.activityType?.name === 'executeInvocation' ? [event.activityTaskScheduledEventAttributes] : []);
          assert.equal(scheduled.length, 1);
          const original = defaultPayloadConverter.fromPayload(scheduled[0].input.payloads[0]);
          assert.equal(original.id, verifier.id);
          assert.equal(original.directory, verifier.directory);
          assert.ok(history.events.some(event => event.activityTaskStartedEventAttributes?.attempt === (statusBeforeStop ? 2 : 3)));
          if (!statusBeforeStop) t.diagnostic('The pause survived a lost acknowledgement and a retry of the original Activity');
          if (activityHold) {
            assert.deepEqual(JSON.parse(readFileSync(join(deferred.directory, 'verifier-transport-startup.json'), 'utf8')),
              { id: verifier.id, decision: 'cancel' });
            const status = await routedAssignmentStatus(client.workflow, store, intake.id);
            assert.equal(status.runId, runId);
            assert.equal(status.control.phase, 'Paused');
            assert.equal(status.control.pausedByUser, true);
            assert.equal(status.control.controlRevision, 1);
            t.diagnostic('The same Activity settled the startup fence and routed status reached Paused with the outcome hold retained');
          }
        } else assert.equal((await child.describe()).status.name, 'CANCELLED');
        assert.equal(existsSync(runs), startupWon);
        assert.equal(await new HerdrAdapter().find(verifier), undefined);
        if (scenario === 'after-claim-pause') {
          // A Core request already in transit can still reach the wrapper.
          const adapter = new HerdrAdapter();
          const lateHandle = await adapter.launch(prepared, undefined, true);
          const stopped = await waitFor(async () => {
            const observed = await adapter.observe(lateHandle);
            return observed.state === 'completed' && observed;
          }, 'the late wrapper to stop at startup');
          assert.equal(stopped.failureCode, VERIFIER_TRANSPORT_STOPPED);
          assert.equal(existsSync(runs), false);
          t.diagnostic('Pause settled with Core lookup unavailable. The startup receipt fenced a delayed Core request.');
        }
        if (!startupWon)
          assert.equal((await activities.prepareResume(scheduledRetry ?? verifier)).observation, undefined);
        t.diagnostic('The original Verifier is fenced and the parent is Paused');
        if (activityHold) {
          await controlRoutedAssignment(client.workflow, store, intake.id,
            { kind: 'resume', updateId: 'fixture-hold-resume', expectedRevision: 1 });
        } else if (updatePause) {
          await workflow.executeUpdate('setAssignmentPaused', { args: [{ paused: false, expectedRevision: overlappingPause ? 2 : 1 }] });
        } else await workflow.signal('resume');
      }
      await waitFor(() => existsSync(runs) && readFileSync(runs, 'utf8') === 'verifier\n'.repeat(startupWon ? 2 : 1));
      try {
        const current = await routedAssignmentStatus(client.workflow, store, intake.id);
        assert.equal(current.runId, runId);
        assert.equal(current.control.phase, 'Running');
        const view = (await routedTemporalWorkerViews(client.workflow, store, intake.id))
          .find(item => pause ? item.id !== owner.id : item.id === verifier.id);
        assert.ok(view, 'The acknowledged run locates its active Verifier');
        assert.notEqual(view.directory, verifier.directory);
        const adapter = new HerdrAdapter();
        assert.equal((await adapter.observe(await adapter.find(view))).state, 'running');
      } finally {
        writeFileSync(release, '');
      }
      return waitFor(async () => (await workflow.describe()).status.name === 'COMPLETED' ? workflow.result() : undefined);
    });
    assert.equal(result.verification.pass, true, JSON.stringify(result.verification));
    assert.equal(result.verification.candidate, candidate);
    assert.equal(result.verification.base, base);
    assert.equal(existsSync(authorRun), true);
    assert.equal(readFileSync(runs, 'utf8'), 'verifier\n'.repeat(startupWon ? 2 : 1));
    if (updatePause) {
      const history = await workflow.fetchHistory();
      if (overlappingPause) {
        const stops = history.events.filter(event => event.activityTaskScheduledEventAttributes?.activityType?.name === 'stopInvocation');
        assert.equal(stops.length, 1, 'Both pause updates share one stop Activity');
        const stopped = history.events.findIndex(event =>
          event.activityTaskCompletedEventAttributes?.scheduledEventId?.equals(stops[0].eventId));
        assert.ok(stopped >= 0, 'The shared stop completed');
        for (const id of ['fixture-pause-0', 'fixture-pause-1']) {
          const acknowledged = history.events.findIndex(event =>
            event.workflowExecutionUpdateCompletedEventAttributes?.meta?.updateId === id);
          assert.ok(acknowledged > stopped, `${id} must acknowledge after the shared stop`);
        }
        t.diagnostic('Both pause updates acknowledged after the same completed stop Activity');
      }
      await Worker.runReplayHistory(workflows, history, workflow.workflowId);
    }
    if (pause) {
      const outputDirectory = result.verification.directory;
      const manifest = JSON.parse(readFileSync(join(outputDirectory, 'invocation.json'), 'utf8'));
      assert.notEqual(manifest.id, verifier.id);
      assert.ok(basename(outputDirectory).length <= 180);
      assert.deepEqual(evidenceReferences(await workflow.describe(), result, { artifactRoot: root }).verification.artifact,
        { directory: outputDirectory, available: true });
      assert.equal((await activities.readVerification(manifest, base, base)).pass, false);
      t.diagnostic(`Resumed with one Verifier at ${outputDirectory}, candidate ${candidate}, base ${base}`);
      return;
    }
    assert.equal(result.directory, owner.directory);
    if (scenario === 'after-claim') assert.equal(lostDispatch, true);
    assert.equal(lostCompletion, true);
    assert.equal((await child.describe()).runId, blocked.runId);
    const history = await child.fetchHistory();
    assert.ok(history.events.some(event => event.activityTaskStartedEventAttributes?.attempt >= (lostDispatch ? 4 : 3)),
      'Temporal retried after the original mkdir error and the lost acknowledgement');
    const schedules = history.events.flatMap(event =>
      event.activityTaskScheduledEventAttributes?.activityType?.name === 'executeInvocation' ? [event.activityTaskScheduledEventAttributes] : []);
    assert.equal(schedules.length, 1, 'Recovery retries the existing Activity');
    const input = defaultPayloadConverter.fromPayload(schedules[0].input.payloads[0]);
    assert.equal(input.id, verifier.id);
    assert.equal(input.directory, verifier.directory);
    const outputDirectory = result.verification.directory;
    assert.ok(basename(outputDirectory).length <= 255);
    const manifest = JSON.parse(readFileSync(join(outputDirectory, 'invocation.json'), 'utf8'));
    assert.equal(manifest.id, verifier.id);
    assert.equal(manifest.directory, outputDirectory);
    const retained = evidenceReferences(await workflow.describe(), result, { artifactRoot: root });
    assert.deepEqual(retained.verification.artifact, { directory: outputDirectory, available: true });
    assert.equal(retained.verification.candidate, candidate);
    assert.equal(retained.verification.base, base);
    const resumed = await activities.prepareResume(input);
    assert.equal(resumed.observation?.state, 'completed');
    assert.deepEqual(resumed.observation.execution, manifest);
    assert.equal((await activities.readVerification(manifest, base, base)).pass, false, 'Evidence for another candidate cannot pass');
    t.diagnostic(`Recovered run ${blocked.runId} at ${outputDirectory}, candidate ${candidate}, base ${base}`);
  } finally {
    if (startupPending) writeFileSync(releaseStartup, '');
    await connection.close();
  }
});

}
export function repairedPathRecoveryCase(longPrefix) {
test(longPrefix
  ? 'a planning resume with a 230-character registered prefix retains bounded readback'
  : 'a long planning resume retains the registered readback lineage', { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-path-planning-'));
  const queue = randomUUID();
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  t.after(() => store.close());
  await new GitDelivery().command(root, 'init', '-b', 'main');
  const project = { id: 'planning-path-fixture', repo: root, target: 'main', checks: [] };
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(root, queue), []);
  assert.deepEqual(store.selectTemporalRoute(root, queue), []);
  const intake = store.createIntake(project.id, 'Plan using fixture evidence');
  const original = {
    id: randomUUID(), directory: join(root, ('planning-' + randomUUID()).padEnd(longPrefix ? 230 : 0, 'x')), cwd: root,
    executable: process.execPath, args: [], nativeCopilot: true,
  };
  const message = 'The retained planning reply.';
  const attempts = [];
  const server = await startTemporal();
  const connection = await NativeConnection.connect({ address: server.address });
  const client = new Client({ connection: server.connection, namespace: server.namespace }).workflow;
  try {
    const workflows = await factoryWorkflows();
    const worker = await createFactoryWorker({
      connection, namespace: server.namespace, taskQueue: queue, ...workflows,
      activities: {
        acquireDispatchSlot: activities.acquireDispatchSlot,
        releaseDispatchSlot: activities.releaseDispatchSlot,
        prepareResume: () => ({}),
        async executeInvocation(spec) {
          attempts.push(spec);
          if (attempts.length < 5) return { state: 'interrupted', directory: spec.directory };
          try { mkdirSync(spec.directory, { recursive: true }); }
          catch (error) {
            t.diagnostic(`${error.code}: mkdir ${spec.directory}`);
            return { state: 'completed', exitCode: 1, directory: spec.directory };
          }
          writeFileSync(join(spec.directory, 'stdout.log'), JSON.stringify({ message, notes: 'Retained notes', ready: false }));
          return { state: 'completed', exitCode: 0, directory: spec.directory };
        },
        retainIntakeReply: activities.retainIntakeReply,
      },
    });
    const workflow = await startRoutedIntakeTurn(client, store, intake.id, intake.revision, queue, original);
    const reply = await worker.runUntil(() => workflow.result());
    assert.equal(typeof reply.path, 'string', JSON.stringify(reply));
    const settled = await reconcileIntakeTurn(client, store, intake.id);
    assert.equal(settled.pending, false);
    assert.equal(settled.messages.at(-1).content, message);
    assert.equal(attempts[0].directory, original.directory);
    assert.equal(new Set(attempts.map(spec => spec.directory)).size, 5);
    if (!longPrefix) assert.ok(attempts.at(-1).directory.startsWith(original.directory + '-resume-'));
    assert.ok(attempts.slice(1).every(spec => basename(spec.directory).length <= 180));
    if (longPrefix) await Worker.runReplayHistory(workflows, await workflow.fetchHistory(), workflow.workflowId);
    assert.ok(basename(attempts.at(-1).directory).length <= 180);
  } finally {
    await connection.close();
  }
});
}
