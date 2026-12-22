import '../require-harness.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Context } from '@temporalio/activity';
import { Client } from '@temporalio/client';
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { RECOVERED_VERIFIER_PAUSED } from '../../src/contracts/temporal-evidence-signatures.ts';
import { factoryWorkflows, sharedTemporalService } from './service.mjs';

Runtime.install({ logger: new DefaultLogger('ERROR') });
const startTemporal = sharedTemporalService();

async function waitFor(description, read) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const result = await read();
    if (result) return result;
    await delay(20);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

async function heldActivity(gate) {
  const context = Context.current();
  const heartbeat = setInterval(() => context.heartbeat(), 1000);
  try { return await gate; }
  finally { clearInterval(heartbeat); }
}

for (const inherited of [false, true]) test(
  `a recovered Verifier keeps public ${inherited ? 'inherited and outcome' : 'outcome'} pause pending until stop confirmation`,
  { timeout: 30_000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'hf-pause-boundary-'));
    const queue = randomUUID();
    const owner = { id: randomUUID(), directory: join(root, 'author'), cwd: root, executable: process.execPath, args: [] };
    const parentOwner = { ...owner, id: randomUUID(), directory: join(root, 'parent') };
    const verifier = { ...owner, id: randomUUID(), directory: join(root, 'v'.repeat(268)),
      agent: { role: 'verifier', name: 'Independent verifier' } };
    const recovered = { ...verifier, directory: join(root, 'recovered-verifier') };
    const candidate = 'a'.repeat(40), base = 'b'.repeat(40);
    const verifierStarted = Promise.withResolvers();
    const releaseObservation = Promise.withResolvers();
    const stopStarted = Promise.withResolvers();
    const releaseStop = Promise.withResolvers();
    let authorRuns = 0, resumedReviews = 0, stopCalls = 0, stopped = false;
    const workflows = await factoryWorkflows();
    const server = await startTemporal();
    const connection = await NativeConnection.connect({ address: server.address });
    const client = new Client({ connection: server.connection, namespace: server.namespace });
    let workflow, parent;
    const worker = await createFactoryWorker({ connection, namespace: server.namespace, taskQueue: queue, ...workflows, activities: {
      acquireDispatchSlot: async () => ({ admitted: true }),
      releaseDispatchSlot: async () => {},
      async executeInvocation(spec) {
        if (spec.id === parentOwner.id) return { state: 'completed', exitCode: 0, directory: spec.directory };
        if (spec.id === owner.id) {
          authorRuns++;
          return { state: 'completed', exitCode: 0, directory: spec.directory };
        }
        if (spec.id === verifier.id) {
          verifierStarted.resolve();
          await heldActivity(releaseObservation.promise);
          return { state: 'unavailable', directory: recovered.directory, execution: recovered,
            failure: 'Recovered verifier was paused', failureCode: RECOVERED_VERIFIER_PAUSED };
        }
        assert.equal(stopped, true, 'The resumed Verifier must wait for confirmed stop');
        assert.equal(spec.cwd, owner.cwd);
        resumedReviews++;
        return { state: 'completed', exitCode: 0, directory: spec.directory };
      },
      async stopInvocation(spec, holdRecovered) {
        assert.equal(spec.id, verifier.id);
        assert.equal(spec.directory, verifier.directory, 'Stop must retain the original scheduled invocation');
        assert.equal(holdRecovered, true);
        stopCalls++;
        stopStarted.resolve();
        await heldActivity(releaseStop.promise);
        stopped = true;
        return 'stopped';
      },
      reviewCandidate: async () => ({ candidate }),
      prepareResume: async spec => spec.agent?.role === 'verifier' ? {} : {
        observation: { state: 'completed', exitCode: 0, directory: owner.directory },
      },
      readVerification: async spec => ({ candidate, base, pass: true, status: 'passed',
        findings: [], evidence: ['Reviewed the retained candidate'], directory: spec.directory }),
    } });
    try {
      await worker.runUntil(async () => {
        const args = inherited
          ? [parentOwner, [{ invocation: owner, review: { invocation: verifier, base } }], undefined, undefined, false, undefined, false, true]
          : [owner, [], { invocation: verifier, base }];
        parent = await client.workflow.start('invocationProof', { workflowId: queue, taskQueue: queue, args });
        workflow = inherited ? client.workflow.getHandle(`${queue}/${owner.id}`) : parent;
        try {
          await verifierStarted.promise;
          const pause = workflow.executeUpdate('setAssignmentPaused', {
            updateId: 'pause-original-verifier', args: [{ paused: true, expectedRevision: 0 }],
          });
          await stopStarted.promise;
          const review = client.workflow.getHandle(`${workflow.workflowId}/review/${verifier.id}`);
          if (inherited) {
            await parent.signal('inheritGoalPause', { paused: true, revision: 1 });
            await waitFor('the review to inherit pause before its observation returns', async () =>
              (await review.query('controlState')).pausedByGoal === true);
          }
          releaseObservation.resolve();
          if (inherited) {
            try { await waitFor('the leaf review to pause', async () => (await review.query('controlState')).phase === 'Paused'); }
            catch (error) {
              for (const handle of [parent, workflow, review]) t.diagnostic(JSON.stringify({ id: handle.workflowId,
                state: await handle.query('controlState'), reports: await handle.query('workflowReports') }));
              throw error;
            }
          }
          else await review.result();
          await waitFor('the outcome to consume the original review observation', async () => {
            const history = await workflow.fetchHistory();
            const completed = history.events.findIndex(event => inherited
              ? event.workflowExecutionSignaledEventAttributes?.signalName === 'acknowledgeGoalPause'
              : event.childWorkflowExecutionCompletedEventAttributes);
            return completed >= 0 && history.events.slice(completed + 1)
              .some(event => event.workflowTaskCompletedEventAttributes);
          });
          const state = await workflow.query('controlState');
          assert.equal(stopped, false, 'Stop acknowledgement is deliberately held');
          assert.equal(state.phase, 'Pausing', 'Public status must wait for the exact stop Activity');
          assert.equal(state.pausedByUser, true);
          assert.equal(resumedReviews, 0);
          if (inherited) assert.equal((await parent.fetchHistory()).events.some(event =>
            event.workflowExecutionSignaledEventAttributes?.signalName === 'acknowledgeGoalPause'), false,
          'The outcome must not acknowledge inherited pause while its stop is pending');

          releaseStop.resolve();
          await pause;
          await waitFor('the confirmed pause', async () => (await workflow.query('controlState')).phase === 'Paused');
          if (inherited) await parent.signal('inheritGoalPause', { paused: false, revision: 2 });
          await workflow.executeUpdate('setAssignmentPaused', { args: [{ paused: false, expectedRevision: 1 }] });
          const result = await workflow.result();
          assert.equal(result.verification.candidate, candidate);
          assert.equal(result.verification.base, base);
          assert.equal(result.verification.pass, true);
          assert.equal(authorRuns, 1, 'The completed source work is retained');
          assert.equal(resumedReviews, 1, 'One authorized resume runs one new review');
          assert.equal(stopCalls, 1);
          await Worker.runReplayHistory(workflows, await workflow.fetchHistory(), workflow.workflowId);
          if (inherited) await parent.result();
          t.diagnostic('Original invocation retained; public pause follows confirmed stop; one review resumes');
        } finally {
          releaseObservation.resolve();
          releaseStop.resolve();
          if ((await parent.describe()).status.name === 'RUNNING') await parent.cancel();
        }
      });
    } finally {
      await connection.close();
    }
  },
);
