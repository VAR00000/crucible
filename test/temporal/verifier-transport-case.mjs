import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client, WorkflowClient } from '@temporalio/client';
import { Context } from '@temporalio/activity';
import { DefaultLogger, NativeConnection, Runtime } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { GitDelivery } from '../../src/git.ts';
import { HerdrAdapter, readInvocationResult } from '../../src/herdr.ts';
import { FactoryStore } from '../../src/store.ts';
import { routedAssignmentStatus } from '../../src/temporal-assignment-status.ts';
import * as activities from '../../src/temporal/activities.mjs';
import { startRoutedAssignment } from '../../src/temporal/assignment-client.ts';
import { evidenceReferences, matchingEvidenceReferences } from '../../src/temporal/evidence-references.mjs';
import {acquireFixtureDispatchSlot,executeFixtureCommand,sharedTemporalService,factoryWorkflows} from './service.mjs';

Runtime.install({ logger: new DefaultLogger('WARN') });
const startTemporal = sharedTemporalService();
const retryClock = fileURLToPath(new URL('./verifier-retry-clock.mjs', import.meta.url));
const git = new GitDelivery();
let seed;

before(() => {
  // The harness gives each file a private Core session. Reuse it and its Node compilation cache.
  process.env.NODE_COMPILE_CACHE = join(tmpdir(), 'verifier-node-cache');
  process.env.CRUCIBLE_MACHINE_LEASES = '0';
});

async function seedRepository() {
  const repo = mkdtempSync(join(tmpdir(), 'hf-vt-seed-'));
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Temporal fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(repo, 'README.md'), 'Before');
  await git.command(repo, 'add', '.');
  await git.command(repo, 'commit', '-m', 'Base');
  return { repo, base: await git.target({ repo, target: 'main' }) };
}

async function waitForArtifact(root, path, signal) {
  signal.throwIfAborted();
  const ready = Promise.withResolvers();
  const check = () => { if (existsSync(path)) ready.resolve(); };
  const watcher = watch(root, { recursive: true, signal }, check);
  watcher.once('error', ready.reject);
  watcher.once('close', () => ready.reject(new Error('Could not observe ' + path, { cause: signal.reason })));
  try {
    check();
    await ready.promise;
  } finally { watcher.close(); }
}

export function verifierTransportCase(mode){
test(`Windows Temporal verifier transport: ${mode}`,
  { skip: herdrCoreSkip || process.platform !== 'win32', timeout: 120_000 }, async t => {
    const root = mkdtempSync(join(process.env.HERDR_TEMPORAL_SCRATCH ?? tmpdir(), 'hf-vt-'));
    t.diagnostic(`Evidence directory ${root}`);
    const repo = join(root, 'repo'), adapter = new HerdrAdapter(), id = randomUUID();
    const { repo: template, base } = await (seed ??= seedRepository());
    cpSync(template, repo, { recursive: true });
    const project = { id: 'transport', repo, target: 'main', checks: [
      { name: 'Documentation', kind: 'test', executable: process.execPath,
        args: ['-e', "require('node:assert/strict').match(require('node:fs').readFileSync('README.md','utf8'),/^After/)"] },
    ] };
    const sourceFirst = mode === 'source-first-hold';
    const movedDuringChecks = mode === 'source-first-check-reconciliation';
    const repair = mode === 'rejection-then-repair';
    if (sourceFirst || movedDuringChecks)
      project.qualityPolicy = { mode: 'project-checks', reason: 'No configured language collector' };
    const obsoleteCommandMarker = join(root, 'obsolete-command-ran');
    if (movedDuringChecks) project.checks.push({ name: 'Obsolete command', kind: 'test', executable: process.execPath,
      args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(obsoleteCommandMarker)}, '')`] });
    const changedCandidate = mode === 'candidate-changed-after-assessment';
    const changedTarget = mode === 'target-changed-after-assessment';
    const mergeConflict = mode === 'reconciliation-conflict' || movedDuringChecks;
    // These outcomes stay undelivered even if a candidate check finishes beside the review.
    const undelivered = repair || changedCandidate || mode === 'stop-during-assessment';
    let movedTarget;
    const workspace = await git.create(project, randomUUID(), join(root, 'owner'), base);
    const spec = (name, script) => ({ id: randomUUID(), directory: join(root, name), cwd: workspace.path,
      executable: process.execPath, timeoutMs: 20_000, args: ['-e', script] });
    const author = spec('author', `const fs=require('node:fs'), cp=require('node:child_process');
      const repairing=fs.readFileSync(0,'utf8').includes('Repair evidence:');
      fs.writeFileSync('README.md',repairing?'After repair':'After');
      cp.execFileSync('git',['commit','-am','Candidate']);`);
    const verifier = { ...spec('verifier', String.raw`const fs=require('node:fs');
      const input=JSON.parse(fs.readFileSync(0,'utf8').split('Verification candidate:\n').at(-1));
      ` + (mode === 'malformed' ? "console.log('verdict unavailable');" : `
      const rejected = ${mode === 'rejected'} || process.env.FACTORY_FIXTURE_REJECTION === '1';
      console.log(JSON.stringify({candidate:input.candidate,pass:!rejected,
        findings:rejected?['Required example is missing']:[],
        evidence:['Reviewed the retained documentation'],
        genericQualityReview:input.genericQualityReview&&{fingerprint:input.genericQualityReview.fingerprint,
          evidence:['Reviewed the project checks and unavailable collector metrics']}}));`)),
      backend: { cli: 'codex' }, agent: { role: 'verifier', name: 'Verifier' } };
    const runs = [], losses = [];
    const firstCheckCompleted = Promise.withResolvers(), replacementReviewed = Promise.withResolvers();
    const waitForReconciliation = async (ready, description) => {
      const context = Context.current(), timeout = new AbortController();
      const heartbeat = setInterval(() => context.heartbeat(description), 1000);
      try {
        await Promise.race([ready, context.cancelled, delay(25_000, undefined, { signal: timeout.signal })
          .then(() => assert.fail('Timed out waiting for ' + description))]);
      } finally {
        clearInterval(heartbeat);
        timeout.abort();
      }
    };
    const pauseAfterAssessment = ['stop-during-pause', 'candidate-changed-during-pause', 'exhausted-with-child'].includes(mode);
    const hasChild = mode === 'exhausted-with-child';
    const child = spec('child', 'process.exit(0)');
    const candidateBeforePause = Promise.withResolvers();
    let assessmentPaused = false, heldRevision, originalRevision;
    const closureReady = Promise.withResolvers(), releaseClosure = Promise.withResolvers();
    const pauseDuringLaunch = mode === 'pause-during-launch';
    const pauseDuringGitRead = mode === 'pause-during-final-git-read';
    const gitReadCancelled = Promise.withResolvers();
    const pauseGoal = mode === 'inherited-pause-with-unconfirmed-replacement-stop';
    const cancelAfterStart = mode === 'cancel-with-unconfirmed-replacement-stop';
    const cancelDuringStop = mode === 'cancel-during-replacement-stop';
    const cancelOutcome = cancelAfterStart || cancelDuringStop;
    const pauseWithoutStop = pauseGoal || mode === 'pause-with-unconfirmed-replacement-stop';
    const stopUnavailable = pauseWithoutStop || cancelOutcome;
    const pauseAfterDispatch = mode === 'pause-after-dispatch-without-startup' || pauseWithoutStop;
    const targetAfterDispatch = mode === 'target-changed-after-dispatch';
    const candidateDuringStartup = mode === 'candidate-changed-during-startup-target-read';
    const targetDuringStartup = mode === 'target-changed-during-startup-candidate-read';
    const revisionDuringStartup = candidateDuringStartup || targetDuringStartup;
    const lookupBeforeDispatch = mode === 'lookup-unavailable-before-dispatch';
    const lookupAfterDispatch = mode === 'lookup-unavailable-after-dispatch';
    const lookupDuringObservation = mode === 'lookup-unavailable-during-observation' || cancelDuringStop;
    const lookupFailed = Promise.withResolvers();
    const lostDispatchResponse = mode === 'lost-dispatch-response' || lookupAfterDispatch;
    const pauseAtAdmission = pauseDuringLaunch || pauseDuringGitRead || pauseAfterDispatch;
    const pauseAfterStart = cancelAfterStart || mode === 'pause-during-started-replacement';
    const candidateDuringQuery = mode === 'candidate-changed-during-control-query';
    const targetDuringQuery = mode === 'target-changed-during-control-query';
    const unavailableQuery = mode === 'control-query-unavailable';
    let admissionQueries = 0, deliverLateLaunch, failedLookups = 0, replacementDispatched = false, stopAttempts = 0;
    if (pauseAfterDispatch || targetAfterDispatch || revisionDuringStartup || lostDispatchResponse || lookupBeforeDispatch || lookupDuringObservation) {
      const command = HerdrAdapter.prototype.command;
      t.mock.method(HerdrAdapter.prototype, 'command', async function (args) {
        const replacement = runs.find(run => run.directory === verifier.directory + '-transport-retry');
        if (!replacement || !args.includes(`factory-invocation=${replacement.id}`))
          return command.call(this, args);
        if (args[0] === 'ls' && (lookupBeforeDispatch || (lookupAfterDispatch && deliverLateLaunch) || (lookupDuringObservation && replacementDispatched))) {
          failedLookups++;
          lookupFailed.resolve();
          throw Error('Fixture Core lookup unavailable');
        }
        if (args[0] !== 'run') return command.call(this, args);
        if (lookupDuringObservation) {
          const terminal = await command.call(this, args);
          replacementDispatched = true;
          return terminal;
        }
        if (revisionDuringStartup) {
          const launcher = args.at(-1);
          const method = candidateDuringStartup ? 'target' : 'candidate';
          const movedRepo = candidateDuringStartup ? workspace.path : repo;
          writeFileSync(launcher, `
            import { GitDelivery } from ${JSON.stringify(new URL('../../src/git.ts', import.meta.url).href)};
            const read = GitDelivery.prototype.${method};
            GitDelivery.prototype.${method} = async function (...args) {
              const result = await read.apply(this, args);
              await this.command(${JSON.stringify(movedRepo)}, 'commit', '--allow-empty', '-m', 'Move source during wrapper lookup');
              return result;
            };
          ` + readFileSync(launcher, 'utf8'));
          return command.call(this, args);
        }
        if (targetAfterDispatch) {
          await git.command(repo, 'commit', '--allow-empty', '-m', 'Move target after Core dispatch claim');
          movedTarget = await git.target(project);
          return command.call(this, args);
        }
        // Model a Core request with an uncertain response and deliberately deliver
        // that request after the workflow acknowledges a pause or reports a hold.
        deliverLateLaunch = () => command.call(this, args);
        if (lostDispatchResponse) throw Error('Fixture lost the Core launch response');
        const signal = Context.current().cancellationSignal;
        const dispatchError = new Error('Fixture Core request timed out after cancellation');
        closureReady.resolve();
        await new Promise((_, reject) => {
          if (signal.aborted) reject(dispatchError);
          else signal.addEventListener('abort', () => reject(dispatchError), { once: true });
        });
      });
    }
    const assertLateLaunchFenced = async () => {
      const replacement = runs.find(run => run.directory === verifier.directory + '-transport-retry');
      await deliverLateLaunch();
      await waitForArtifact(replacement.directory, join(replacement.directory, 'result.json'),
        AbortSignal.any([t.signal, AbortSignal.timeout(15_000)]));
      const receipt = readInvocationResult(replacement);
      assert.equal(receipt.exitCode, -1, 'A late Core request ran the held Verifier');
      assert.equal(existsSync(join(replacement.directory, 'child.json')), false);
      assert.equal(readFileSync(join(replacement.directory, 'stdout.log'), 'utf8'), '');
    };
    if (pauseDuringGitRead) {
      const target = GitDelivery.prototype.target;
      let held = false;
      t.mock.method(GitDelivery.prototype, 'target', async function (project, options) {
        if (!held && admissionQueries === 1 && project.repo === repo &&
          Context.current().info.workflowExecution.workflowId === id && Context.current().info.activityType === 'executeInvocation') {
          held = true;
          Context.current().cancellationSignal.addEventListener('abort', gitReadCancelled.resolve, { once: true });
          closureReady.resolve();
          await releaseClosure.promise;
        }
        return target.call(this, project, options);
      });
    }
    if (pauseDuringLaunch) {
      const launch = HerdrAdapter.prototype.launch;
      let held = false;
      t.mock.method(HerdrAdapter.prototype, 'launch', function (invocation, beforeStart, ...options) {
        if (held || invocation.directory !== verifier.directory + '-transport-retry')
          return launch.call(this, invocation, beforeStart, ...options);
        held = true;
        return launch.call(this, invocation, async () => {
          closureReady.resolve();
          await releaseClosure.promise;
          await beforeStart();
        }, ...options);
      });
    }
    const server = await startTemporal(), client = new Client({ connection: server.connection, namespace: server.namespace });
    let connection;
    try {
      connection = await NativeConnection.connect({ address: server.address });
      if (mode === 'recover' || candidateDuringQuery || targetDuringQuery || unavailableQuery || pauseDuringGitRead) {
        const getHandle = WorkflowClient.prototype.getHandle;
        t.mock.method(WorkflowClient.prototype, 'getHandle', function (workflowId, ...args) {
          const handle = getHandle.call(this, workflowId, ...args);
          if (workflowId !== id) return handle;
          const query = handle.query;
          handle.query = async function (name, ...params) {
            if (name !== 'verifierTransportAdmission') return query.call(this, name, ...params);
            admissionQueries++;
            if (unavailableQuery && admissionQueries <= 2) throw Error('Fixture control query unavailable');
            const revision = await query.call(this, name, ...params);
            if (admissionQueries === 1 && (candidateDuringQuery || targetDuringQuery)) {
              await git.command(candidateDuringQuery ? workspace.path : repo, 'commit', '--allow-empty', '-m', 'Move Git revision during admission query');
              if (targetDuringQuery) movedTarget = await git.target(project);
            }
            return revision;
          };
          return handle;
        });
      }
      const proofArgs = [author, hasChild ? [{ invocation: child }] : [], {
        invocation: verifier, base, project, deliver: !undelivered, repair,
        ...(mergeConflict ? { concurrentDelivery: true } : {}),
      }, null, false, undefined, false, true];
      const worker = await createFactoryWorker({ connection, namespace: server.namespace, taskQueue: id,
        maxHeartbeatThrottleInterval: '1 second',
        ...await factoryWorkflows([retryClock]),
        activities: { ...activities, acquireDispatchSlot: acquireFixtureDispatchSlot, ...(pauseGoal ? {
          readGoalPlan: () => [{ key: 'review', effect: 'change', dependencies: [] }],
          readGoalConcurrency: () => 1,
          acquireGoalSlot: () => true,
          releaseGoalSlot: () => {},
          prepareGoalOutcome: () => [...proofArgs.slice(0, 5), { instructions: [], applied: 0 }],
        } : {}), async stopInvocation(invocation) {
          if (!invocation.verifierTransportPredecessor) return activities.stopInvocation(invocation);
          const { backend, ...local } = invocation;
          const stopped = await activities.stopInvocation(pauseAfterStart ? { ...local, args: ['-e', 'setInterval(() => {}, 1000)'] } : local);
          if (stopUnavailable) {
            stopAttempts++;
            if (cancelDuringStop && stopAttempts === 1) {
              closureReady.resolve();
              await releaseClosure.promise;
            }
            lookupFailed.resolve();
            throw Error('Fixture cannot confirm the exact replacement stop');
          }
          return stopped;
        }, async readVerification(...args) {
          const verdict = await activities.readVerification(...args);
          if (verdict.pass && args[0].directory === verifier.directory + '-transport-retry') replacementReviewed.resolve();
          return verdict;
        }, preparePolicy(invocation, candidate, base, project, _slot, admission) {
          // Private repositories need the real admission checks but no shared machine slot.
          return activities.preparePolicy(invocation, candidate, base, project, undefined, admission);
        }, async assessVerifierTransport(invocation, cause, scope) {
          const assessed = await activities.assessVerifierTransport(invocation, cause, scope);
          if (mergeConflict) originalRevision = { candidate: scope.candidate, base: scope.base, policyHash: scope.policyHash };
          if (mode === 'stop-during-assessment') {
            assert.equal(assessed.reason, undefined);
            writeFileSync(join(invocation.directory, 'stop-requested.json'), JSON.stringify({ id: invocation.id }));
          }
          if (changedCandidate || changedTarget) {
            assert.equal(assessed.reason, undefined);
            await git.command(changedCandidate ? workspace.path : repo, 'commit', '--allow-empty', '-m', 'Source changed after assessment');
            if (changedTarget) movedTarget = await git.target(project);
          }
          if (sourceFirst) heldRevision = { candidate: scope.candidate, base: scope.base, policyHash: scope.policyHash };
          if (pauseAfterAssessment && !assessmentPaused && losses.length === (hasChild ? 2 : 1)) {
            assert.equal(assessed.reason, undefined);
            assessmentPaused = true;
            candidateBeforePause.resolve(scope.candidate);
            closureReady.resolve();
            await releaseClosure.promise;
          }
          return assessed;
        }, async executeInvocation(invocation) {
          runs.push(invocation);
          if (invocation.agent?.role !== 'verifier') {
            // Author and contribution commands establish the fixture tree. The verifier and every check
            // still go through Herdr, including the obsolete-input fence inside the native check wrapper.
            const observed = await (invocation.id === author.id || invocation.id === child.id
              ? executeFixtureCommand(invocation) : activities.executeInvocation(invocation));
            if (mergeConflict && invocation.id === `${author.id}-check-0`) {
              assert.equal(observed.exitCode, 0);
              firstCheckCompleted.resolve();
              if (movedDuringChecks && !movedTarget) {
                await waitForReconciliation(replacementReviewed.promise, 'the replacement review');
                writeFileSync(join(repo, 'README.md'), 'Competing target change');
                await git.command(repo, 'commit', '-am', 'Move target between source-first checks');
                movedTarget = await git.target(project);
              }
            }
            return observed;
          }
          const { backend, ...local } = invocation;
          if (invocation.directory === verifier.directory + '-transport-retry') {
            assert.equal(adapter.inspectInvocationProcesses({ id: verifier.id, directory: verifier.directory }), 'NO_LIVE_PROCESSES');
            if (pauseAfterStart) return activities.executeInvocation({ ...local, args: ['-e', 'setInterval(() => {}, 1000)'] });
          }
          const loseTransport = (pauseAfterAssessment || pauseAtAdmission || pauseAfterStart || ['recover', 'paused', 'exhausted', 'stopped',
            'stop-during-assessment', 'rejection-then-repair', 'source-first-hold'].includes(mode) ||
            changedCandidate || changedTarget || mergeConflict || candidateDuringQuery || targetDuringQuery || unavailableQuery ||
            targetAfterDispatch || revisionDuringStartup || lostDispatchResponse || lookupBeforeDispatch || lookupDuringObservation) &&
            (invocation.id === verifier.id || mode === 'exhausted' || hasChild);
          if (!loseTransport) {
            const run = repair && invocation.directory === verifier.directory + '-transport-retry'
              ? { ...local, args: ['-e', "process.env.FACTORY_FIXTURE_REJECTION = '1';" + local.args[1]] } : local;
            const observed = await activities.executeInvocation(run);
            if (existsSync(join(invocation.directory, 'started.json')))
              writeFileSync(join(invocation.directory, 'invocation.json'), JSON.stringify(invocation));
            if (mergeConflict && !movedDuringChecks && invocation.directory === verifier.directory + '-transport-retry') {
              assert.equal(observed.exitCode, 0);
              await waitForReconciliation(firstCheckCompleted.promise, 'the speculative check to complete');
              writeFileSync(join(repo, 'README.md'), 'Competing target change');
              await git.command(repo, 'commit', '-am', 'Move target before integration');
              movedTarget = await git.target(project);
            }
            return observed;
          }
          // Inject the historical Codex closure at the worker receipt seam.
          // The real Windows wrapper and Job Object still own this process.
          const session = randomUUID(), rollout = join(invocation.directory, 'rollout.jsonl');
          await activities.executeInvocation({ ...local, args: ['--input-type=module', '-e', `
            import { connectCodex } from ${JSON.stringify(new URL('../../src/codex-connection.ts', import.meta.url).href)};
            class FixtureSocket extends EventTarget {
              send(text) {
                const { id, method } = JSON.parse(text);
                if (method === 'initialize') queueMicrotask(() => this.dispatchEvent(new MessageEvent('message',
                  { data: JSON.stringify({ id, result: { userAgent: 'codex/0.166.0' } }) })));
              }
              close() {}
            }
            const socket = new FixtureSocket();
            queueMicrotask(() => socket.dispatchEvent(new Event('open')));
            const connection = await connectCodex({ endpoint: 'ws://127.0.0.1:9876', token: 'fixture' }, () => socket);
            socket.dispatchEvent(new Event('error'));
            console.error(String((await connection.ended).reason));
          `] });
          const failure = readFileSync(join(invocation.directory, 'stderr.log'), 'utf8').trim();
          assert.equal(failure, 'Error: Codex connection failed');
          writeFileSync(rollout, '');
          writeFileSync(join(invocation.directory, 'invocation.json'), JSON.stringify(invocation));
          writeFileSync(join(invocation.directory, 'native-session.json'),
            JSON.stringify({ id: invocation.id, provider: 'codex', session, version: '0.166.0' }));
          writeFileSync(join(invocation.directory, 'native-checkpoint.json'),
            JSON.stringify({ id: invocation.id, provider: 'codex', session, path: rollout, cwd: invocation.cwd }));
          writeFileSync(join(invocation.directory, 'native-checkpoint-outcome.json'),
            JSON.stringify({ invocation: invocation.id, session, status: 'acknowledged' }));
          writeFileSync(join(invocation.directory, 'result.json'),
            JSON.stringify({ id: invocation.id, exitCode: -1, failure }));
          if (mode === 'stopped' || sourceFirst)
            writeFileSync(join(invocation.directory, 'stop-requested.json'), JSON.stringify({ id: invocation.id }));
          losses.push({ cause: 'Codex connection failed', invocation: invocation.id, directory: invocation.directory, session });
          if (mode === 'paused') {
            closureReady.resolve();
            await releaseClosure.promise;
          }
          return { ...readInvocationResult(invocation), directory: invocation.directory };
        } } });
      const outcome = await worker.runUntil(async () => {
        const store = cancelOutcome ? new FactoryStore(join(root, 'factory.sqlite')) : undefined;
        if (store) t.after(() => store.close());
        let intake;
        if (store) {
          store.registerProject(project);
          assert.deepEqual(store.fenceDrainedRepository(repo, id), []);
          assert.deepEqual(store.selectTemporalRoute(repo, id), []);
          intake = store.createIntake(project.id, 'Retain Verifier stop evidence after cancellation', {
            brief: { outcome: 'Review the fixture source', acceptance: ['Report results'], dependencies: [] }, backend: null,
          });
        }
        const workflow = intake ? await startRoutedAssignment(client.workflow, store, intake.id, intake.revision, id, proofArgs)
          : await client.workflow.start(pauseGoal ? 'goalWorkflow' : 'invocationProof', {
          workflowId: id, taskQueue: id, args: pauseGoal ? [{ path: root, sha256: 'fixture' }] : proofArgs,
        });
        const awaitSettled = async (handle = workflow) => {
          const abortDeadline = new AbortController();
          // Cancel the isolated workflow on RED so no RPC is left pending when
          // the test stops its Temporal service.
          try {
            return await Promise.race([handle.result(), lookupFailed.promise.then(() =>
              delay(8000, undefined, { signal: abortDeadline.signal })).then(async () => {
                await workflow.terminate('Isolated fixture exceeded its recovery bound');
                assert.fail(`Replacement remained pending after ${failedLookups} failed Core lookups and ${stopAttempts} stop failures`);
              })]);
          } finally { abortDeadline.abort(); }
        };
        if (mode === 'paused' || pauseAfterAssessment || pauseAtAdmission || pauseAfterStart || cancelDuringStop) {
          const stopWatching = new AbortController();
          try {
            const ready = pauseAfterStart
              ? waitForArtifact(root, join(verifier.directory + '-transport-retry', 'child.json'),
                AbortSignal.any([t.signal, stopWatching.signal, AbortSignal.timeout(35_000)]))
              : closureReady.promise;
            await Promise.race([ready, workflow.result().then(() => assert.fail('Workflow ended before the transport closure'))]);
            if (cancelOutcome) {
              await workflow.cancel();
              releaseClosure.resolve();
              await assert.rejects(awaitSettled());
              const { status, memo } = await workflow.describe();
              const readback = await routedAssignmentStatus(client.workflow, store, intake.id);
              const replacement = runs.find(run => run.directory === verifier.directory + '-transport-retry');
              const target = await git.target(project);
              writeFileSync(join(root, 'history.json'), JSON.stringify(await workflow.fetchHistory()));
              writeFileSync(join(root, 'proof.json'), JSON.stringify({ status: status.name, memo, readback, base, target, stopAttempts }));
              assert.equal(status.name, 'CANCELLED');
              assert.equal(stopAttempts, 2);
              assert.equal(new Set(runs.filter(run => run.agent?.role === 'verifier').map(run => run.id)).size, 2);
              assert.equal(target, base);
              const unresolved = memo?.unconfirmedVerifierStop;
              assert.ok(unresolved, 'Cancellation discarded the unconfirmed replacement stop');
              assert.deepEqual(unresolved.replacement, { id: replacement.id, directory: replacement.directory });
              assert.deepEqual(unresolved.verifierTransportFailures, losses);
              assert.equal(unresolved.candidate, await git.command(workspace.path, 'rev-parse', 'HEAD'));
              assert.equal(unresolved.base, base);
              assert.equal(unresolved.authorDirectory, author.directory);
              assert.ok(!unresolved.checks?.length, 'Cancellation cannot retain speculative checks as delivery evidence');
              assert.match(unresolved.resumeCondition, new RegExp(replacement.id));
              assert.equal(readback.status, 'CANCELLED');
              assert.deepEqual(readback.unconfirmedVerifierStop, unresolved);
              return;
            }
            const requested = await workflow.executeUpdate('setAssignmentPaused', { args: [{ paused: true, expectedRevision: 0 }] });
            assert.equal(requested.phase, 'Pausing');
            if (stopUnavailable) {
              const handle = pauseGoal ? client.workflow.getHandle(`${id}/outcome/review`) : workflow;
              const result = await awaitSettled(handle);
              writeFileSync(join(root, 'history.json'), JSON.stringify(await handle.fetchHistory()));
              if (pauseGoal) {
                let receipts = [];
                const deadline = Date.now() + 5000;
                while (receipts.length === 0 && Date.now() < deadline) {
                  receipts = await workflow.query('outcomeReceipts');
                  if (receipts.length === 0) await delay(50);
                }
                assert.equal(receipts[0]?.status, 'Blocked');
                const state = await workflow.query('controlState');
                assert.equal(state.phase, 'Pausing', 'Goal acknowledged a pause before confirming containment');
                await workflow.executeUpdate('setAssignmentPaused', { args: [{ paused: false, expectedRevision: state.controlRevision }] });
                assert.equal((await workflow.result())[0].status, 'Blocked');
                writeFileSync(join(root, 'goal-history.json'), JSON.stringify(await workflow.fetchHistory()));
              }
              await assertLateLaunchFenced();
              return result;
            }
            if (pauseDuringGitRead) {
              assert.equal(await Promise.race([gitReadCancelled.promise.then(() => true), delay(6000, false, { ref: false })]), true,
                'Temporal did not cancel the pending replacement before the final Git read returned');
              assert.equal((await workflow.query('controlState')).phase, 'Pausing');
            }
            releaseClosure.resolve();
            const deadline = Date.now() + 15_000;
            let state = await workflow.query('controlState');
            while (state.phase !== 'Paused' && Date.now() < deadline) {
              await delay(100);
              state = await workflow.query('controlState');
            }
            assert.equal(state.phase, 'Paused');
            assert.equal(runs.filter(run => run.agent?.role === 'verifier' && existsSync(join(run.directory, 'started.json'))).length,
              hasChild || pauseAfterStart ? 2 : 1);
            if (pauseAfterStart) {
              const replacement = runs.find(run => run.directory === verifier.directory + '-transport-retry');
              assert.equal(adapter.inspectInvocationProcesses({ id: replacement.id, directory: replacement.directory }), 'NO_LIVE_PROCESSES');
            }
            assert.equal(await git.target(project), base);
            if (pauseAfterDispatch) await assertLateLaunchFenced();
            if (mode === 'stop-during-pause')
              writeFileSync(join(verifier.directory, 'stop-requested.json'), JSON.stringify({ id: verifier.id }));
            if (mode === 'candidate-changed-during-pause')
              await git.command(workspace.path, 'commit', '--allow-empty', '-m', 'Candidate changed while paused');
            await workflow.executeUpdate('setAssignmentPaused', { args: [{ paused: false, expectedRevision: state.controlRevision }] });
          } finally {
            stopWatching.abort();
            releaseClosure.resolve();
          }
        }
        const result = await (lookupBeforeDispatch || lookupAfterDispatch || lookupDuringObservation ? awaitSettled() : workflow.result());
        writeFileSync(join(root, 'history.json'), JSON.stringify(await workflow.fetchHistory()));
        if (lostDispatchResponse) await assertLateLaunchFenced();
        return result;
      });
      if (cancelOutcome) return;
      const target = await git.target(project);
      writeFileSync(join(root, 'proof.json'), JSON.stringify({ outcome, base, target, runs: runs.map(({ id, directory }) => ({ id, directory })) }));
      const reviewers = runs.filter(run => run.agent?.role === 'verifier');
      const assertUnverified = () => {
        assert.equal(outcome.verification.pass, false);
        assert.equal(outcome.delivery, undefined);
        assert.ok(!outcome.integrationChecks?.length, 'Only a passed review permits integration checks');
        if (outcome.verification.status === 'unavailable') {
          assert.deepEqual(outcome.checks ?? [], [], 'An unavailable review retains no speculative receipts');
        } else {
          for (const check of outcome.checks ?? []) {
            assert.ok(check.state !== 'completed' || check.exitCode !== 0 || check.failure || check.failureCode,
              'Discard passing speculative checks on a rejected revision');
            const finding = `Also, a check ran beside the review and failed: Required check ${check.execution?.id ?? check.invocation} did not pass`;
            assert.ok(outcome.verification.findings.some(item => item.startsWith(finding) && (!check.failure || item.includes(check.failure))),
              `The retained check ${check.invocation} must have its failure in the combined findings`);
            assert.ok(outcome.verification.evidence.includes(`Observed ${check.state}, exit code ${check.exitCode ?? 'unavailable'}`));
          }
        }
        assert.equal(outcome.repairs ?? 0, 0, 'An unverified candidate does not spend a repair round');
      };
      if (mode === 'recover') assert.equal(admissionQueries, 1);
      if (lostDispatchResponse || lookupBeforeDispatch || lookupDuringObservation || stopUnavailable) {
        assert.equal(outcome.verification.status, 'unavailable');
        assert.match(outcome.verification.resumeCondition, stopUnavailable
          ? /Confirm the exact replacement verifier.*stopped/ : /Reconcile the exact replacement verifier dispatch/);
        assert.deepEqual(outcome.verifierTransportFailures, losses);
        assert.equal(target, base);
        assertUnverified();
        if (lookupBeforeDispatch || lookupAfterDispatch || lookupDuringObservation)
          assert.equal(reviewers.length, 3, 'Temporal exceeded the two attempts for the exact replacement');
        if (lookupBeforeDispatch) {
          assert.equal(failedLookups, 2);
          assert.equal(existsSync(join(reviewers[1].directory, 'started.json')), false);
        }
        if (lookupDuringObservation) {
          assert.equal(replacementDispatched, true);
          const { id, directory } = reviewers[1];
          assert.equal(adapter.inspectInvocationProcesses({ id, directory }), 'NO_LIVE_PROCESSES');
        }
        if (stopUnavailable) {
          assert.equal(stopAttempts, 2);
          assert.match(outcome.verification.resumeCondition, new RegExp(reviewers[1].id));
        }
        return;
      }
      if (targetAfterDispatch || revisionDuringStartup) {
        assert.equal(reviewers.length, 2);
        if (targetDuringStartup) {
          assert.notEqual(target, base, 'The wrapper did not encounter the competing target commit');
          assert.equal(await git.command(repo, 'rev-parse', 'HEAD^'), base);
          assert.equal(await git.command(repo, 'log', '-1', '--format=%s'), 'Move source during wrapper lookup');
        }
        assert.equal(existsSync(join(reviewers[1].directory, 'child.json')), false, 'A delayed Core launch started a Verifier against stale source');
        assert.equal(outcome.verification.status, 'unavailable');
        assert.match(outcome.verification.resumeCondition, /Reconcile the candidate and target base/);
        assert.deepEqual(outcome.verifierTransportFailures, losses);
        assertUnverified();
        if (!targetDuringStartup) assert.equal(target, movedTarget ?? base);
        return;
      }
      if (candidateDuringQuery || targetDuringQuery || unavailableQuery) {
        assert.equal(reviewers.filter(run => existsSync(join(run.directory, 'started.json'))).length, 1);
        assert.equal(admissionQueries, 1);
        assert.equal(outcome.verification.status, 'unavailable');
        assert.match(outcome.verification.resumeCondition, unavailableQuery
          ? /Restore the Temporal outcome control query/ : /Reconcile the candidate and target base/);
        assert.deepEqual(outcome.verifierTransportFailures, losses);
        assert.equal(outcome.directory, author.directory);
        assertUnverified();
        assert.equal(target, movedTarget ?? base);
        return;
      }
      if (mergeConflict) {
        assert.equal(reviewers.length, 2);
        assert.notEqual(movedTarget, base);
        assert.equal(target, movedTarget);
        assert.equal(outcome.verification.status, 'rejected');
        assert.equal(outcome.verification.base, movedTarget);
        assert.match(outcome.verification.findings[0], /retained Git merge needs repair/);
        assert.deepEqual(outcome.verifierTransportFailures, losses);
        const identity = { workflowId: id, runId: 'fixture' };
        const report = evidenceReferences(identity, outcome);
        assert.deepEqual(report.verifierTransportFailures.map(item => item.session), losses.map(item => item.session));
        if (movedDuringChecks) assert.equal(existsSync(obsoleteCommandMarker), false);
        const original = await matchingEvidenceReferences(identity, outcome, { revision: originalRevision });
        assert.equal(original.matches.length, 1);
        assert.equal(original.matches[0].superseded, true);
        const retained = report.attempts.find(attempt => attempt.sequence === original.matches[0].sequence);
        assert.equal(retained.verification.status, 'passed');
        const check = runs.find(run => run.id.endsWith('-check-0')).id;
        if (movedDuringChecks) {
          assert.deepEqual(retained.checks.map(item => [item.stage, item.invocation, item.base, item.matchesRevision]),
            [['candidate', check, base, true], ['candidate', `${author.id}-check-1`, base, true]]);
          assert.equal(retained.checks[0].exitCode, 0);
          const obsolete = runs.find(run => run.id === retained.checks[1].invocation);
          assert.equal(readInvocationResult(obsolete).failureCode, 'OBSOLETE_CHECK_INPUT');
        } else {
          // The candidate check finished beside the review. Its receipt stays with the superseded attempt.
          assert.deepEqual(retained.checks.map(item => [item.stage, item.invocation, item.base, item.exitCode, item.matchesRevision]),
            [['candidate', check, base, 0, true]]);
          assert.ok(!outcome.integrationChecks?.length);
        }
        return;
      }
      if (mode === 'stop-during-assessment' || changedCandidate || changedTarget) {
        assertUnverified();
        assert.equal(reviewers.filter(run => existsSync(join(run.directory, 'started.json'))).length, 1);
        assert.match(outcome.verification.resumeCondition,
          changedCandidate || changedTarget ? /Reconcile the candidate and target base/ : /recorded verifier stop/);
        assert.deepEqual(outcome.verifierTransportFailures, losses);
        assert.equal(target, movedTarget ?? base);
        return;
      }
      if (repair) {
        assert.equal(outcome.repairs, 1);
        assert.equal(outcome.verification.status, 'passed');
        assert.equal(target, base);
        assert.equal(reviewers.length, 3);
        const report = evidenceReferences({ workflowId: id, runId: 'fixture' }, outcome);
        assert.equal(report.attempts[0].verification.status, 'rejected');
        assert.notEqual(report.attempts[0].candidate, outcome.verification.candidate);
        assert.deepEqual(report.verifierTransportFailures?.map(item => item.session), losses.map(item => item.session));
        assert.deepEqual(report.attempts[0].verifierTransportFailures?.map(item => item.session), losses.map(item => item.session));
        return;
      }
      if (sourceFirst) {
        const identity = { workflowId: id, runId: 'fixture' };
        assert.ok(heldRevision?.policyHash);
        assert.equal(outcome.verification.status, 'unavailable');
        assertUnverified();
        assert.equal(target, base);
        const report = await matchingEvidenceReferences(identity, outcome, { revision: heldRevision });
        assert.deepEqual(report.matches, [{ ...identity, ...heldRevision, superseded: false, matchesRevision: true }]);
        const unrelated = await matchingEvidenceReferences(identity, outcome, {
          revision: { ...heldRevision, policyHash: '0'.repeat(64) },
        });
        assert.deepEqual(unrelated.matches, []);
        return;
      }
      if (pauseAtAdmission) {
        assert.equal(reviewers.length, 3);
        assert.equal(existsSync(join(reviewers[1].directory, pauseAfterDispatch ? 'child.json' : 'started.json')), false);
        assert.equal(existsSync(join(reviewers[2].directory, 'started.json')), true);
      } else {
        assert.equal(reviewers.length, pauseAfterStart || ['recover', 'paused', 'exhausted', 'exhausted-with-child'].includes(mode) ? 2 : 1);
      }
      assert.equal(outcome.directory, author.directory);
      assert.equal(runs.filter(run => run.id === author.id).length, 1);
      if (hasChild) assert.equal(runs.filter(run => run.directory === child.directory).length, 1);
      if (outcome.verification?.pass) {
        assert.equal(outcome.checks.length, 1);
        assert.equal(outcome.checks[0].exitCode, 0);
        assert.equal(outcome.checks[0].candidate, pauseAfterAssessment ? await candidateBeforePause.promise : await git.candidate(workspace.path));
        assert.equal(outcome.checks[0].base, base);
        assert.equal(runs.filter(run => run.id === outcome.checks[0].invocation).length, 1);
      } else assertUnverified();
      assert.deepEqual(outcome.verifierTransportFailures ?? [], losses);
      if (losses.length) {
        const report = evidenceReferences({ workflowId: id, runId: 'fixture' }, outcome);
        assert.deepEqual(report.verifierTransportFailures.map(item => item.session), losses.map(item => item.session));
        assert.equal(readFileSync(join(verifier.directory, 'stdout.log'), 'utf8'), '');
      }
      if (!pauseAtAdmission && !['recover', 'paused'].includes(mode)) {
        assert.equal(outcome.delivery, undefined);
        assert.equal(target, base);
        assert.equal(outcome.verification.status, mode === 'rejected' ? 'rejected' : 'unavailable');
        if (['stopped', 'stop-during-pause'].includes(mode)) assert.match(outcome.verification.resumeCondition, /recorded verifier stop/);
        if (mode === 'candidate-changed-during-pause') assert.match(outcome.verification.resumeCondition, /Reconcile the candidate and target base/);
        if (pauseAfterStart) assert.match(outcome.verification.resumeCondition, /Reconcile the stopped replacement verifier/);
        if (mode === 'exhausted' || hasChild) assert.match(outcome.verification.resumeCondition, /replacement verifier also lost transport/);
        return;
      }
      assert.equal(outcome.delivery?.status, 'delivered', JSON.stringify(outcome.delivery));
      assert.equal(outcome.verification.candidate, target);
      assert.equal(outcome.delivery.commit, target);
      assert.notEqual(target, base);
      assert.ok(existsSync(join(outcome.verification.directory, 'result.json')));
    } finally {
      await connection?.close();
    }
  });
}
