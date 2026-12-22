import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Context } from '@temporalio/activity';
import { Client } from '@temporalio/client';
import { DefaultLogger, NativeConnection, Runtime } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import * as activities from '../../src/temporal/activities.mjs';
import { HerdrAdapter } from '../../src/agents/herdr.ts';
import { suffixedArtifactDirectory } from '../../src/work/temporal-planning-artifact.ts';
import { service } from './service.mjs';

Runtime.install({ logger: new DefaultLogger('ERROR') });
const workflowsPath = fileURLToPath(new URL('../../src/temporal/workflows.ts', import.meta.url));

test('Windows holds a proven launch directory failure on the exact Activity until repair or cancellation',
  { skip: herdrCoreSkip || (process.platform !== 'win32' && 'Launch directory failures come from Windows path length limits') }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'hf-launch-hold-')), queue = randomUUID();
    const server = await service(root), connection = await NativeConnection.connect({ address: server.address });
    const client = new Client({ connection: server.connection, namespace: server.namespace });
    const attempts = new Map(), handles = [];
    function spec(directory) {
      const id = randomUUID(), marker = join(root, id);
      return { id, directory, cwd: root, executable: process.execPath,
        args: ['-e', `require('fs').appendFileSync(${JSON.stringify(marker)},'once')`] };
    }
    async function start(invocation) {
      const handle = await client.workflow.start('invocationProof', {
        workflowId: invocation.id, taskQueue: queue, args: [invocation],
      });
      handles.push(handle);
      return handle;
    }
    async function waitPending(handle, predicate) {
      let pending;
      const deadline = Date.now() + 7000;
      do {
        [pending] = (await handle.describe()).raw.pendingActivities;
        if (pending && predicate(pending)) return pending;
        await delay(50);
      } while (Date.now() < deadline);
      assert.fail(`Activity ${pending?.activityId}, attempt ${pending?.attempt}, paused=${pending?.paused}: ${pending?.lastFailure?.message}`);
    }
    const owner = spec(join(root, 'v'.repeat(256)));
    const impossible = spec(join(root, 'a'.repeat(256), 'review'));
    const createWorker = (installMapping = false) => createFactoryWorker({ connection, namespace: server.namespace, taskQueue: queue, workflowsPath, activities: {
      ...activities, async executeInvocation(input) {
        const info = Context.current().info;
        attempts.set(input.id, [...(attempts.get(input.id) ?? []), info.attempt]);
        // The replacement Worker can resolve the same immutable input to a valid native location.
        if (installMapping && input.id === owner.id) {
          assert.deepEqual(input, owner);
          return activities.executeInvocation({ ...input, directory: suffixedArtifactDirectory(input.directory, '') });
        }
        return activities.executeInvocation(input);
      },
    } });
    let workflow, cancelled, paused, other;
    const held = handle => waitPending(handle, activity => activity.paused);
    try {
      await (await createWorker()).runUntil(async () => {
        workflow = await start(owner);
        paused = await held(workflow);
        const reason = paused.pauseInfo?.manual?.reason;
        assert.equal(paused.activityType.name, 'executeInvocation');
        assert.ok(reason?.includes(owner.directory));
        assert.match(reason, /ENOENT/);
        assert.match(reason, /unpause/i);
        cancelled = await start(impossible);
        other = await held(cancelled);
        assert.equal(other.activityId, paused.activityId);
        assert.match(other.pauseInfo.manual.reason, /ENOENT/);
        await delay(2200);
        assert.deepEqual(attempts.get(owner.id), [1]);
        assert.deepEqual(attempts.get(impossible.id), [1]);
        assert.equal(await new HerdrAdapter().find(owner), undefined);
        assert.equal(existsSync(join(root, owner.id)), false);
        const obstruction = join(root, 'occupied');
        writeFileSync(obstruction, 'preserve this file');
        const transient = spec(join(obstruction, 'invocation')), retrying = await start(transient);
        const retry = await waitPending(retrying, p => p.attempt > 1 && p.lastFailure);
        assert.equal(retry.paused, false);
        assert.match(retry.lastFailure.message, /ENOTDIR/);
        assert.equal(readFileSync(obstruction, 'utf8'), 'preserve this file');
        unlinkSync(obstruction);
        assert.equal((await retrying.result()).exitCode, 0);
        assert.equal(readFileSync(join(root, transient.id), 'utf8'), 'once');
        assert.deepEqual(attempts.get(owner.id), [1]);

        const adapter = new HerdrAdapter(), known = spec(join(root, 'previously-launched'));
        known.args = ['-e', 'setInterval(()=>{},100)'];
        const running = await adapter.launch(known);
        let unknown;
        try {
          unknown = await start({ ...known, directory: owner.directory });
          const prior = await waitPending(unknown, p => p.attempt > 1 && p.lastFailure);
          assert.equal(prior.paused, false, 'A named native execution still owns this identity');
          await unknown.cancel();
          const cleanup = await waitPending(unknown, p => p.activityType.name === 'stopInvocation' && p.lastFailure);
          assert.match(cleanup.lastFailure.message, /needs reconciliation/);
          assert.equal((await adapter.observe(running)).state, 'running');
        } finally {
          if (unknown) await unknown.terminate('fixture inspected the reconciliation hold').catch(() => {});
          await adapter.stop(running);
        }
      });
      await (await createWorker(true)).runUntil(async () => {
        await client.connection.workflowService.unpauseActivity({
          namespace: server.namespace, execution: { workflowId: owner.id, runId: workflow.firstExecutionRunId },
          id: paused.activityId, noWait: true, identity: 'test-owner',
        });
        assert.equal((await workflow.result()).exitCode, 0);
        assert.deepEqual(attempts.get(owner.id), [1, 2]);
        assert.equal(readFileSync(join(root, owner.id), 'utf8'), 'once');
        assert.equal((await held(cancelled)).paused, true);
        await cancelled.cancel();
        await assert.rejects(Promise.race([cancelled.result(), delay(8000, undefined, { ref: false }).then(() => {
          throw Error('Held workflow did not close before the cleanup deadline');
        })]), /Workflow execution cancelled/i);
        assert.equal(existsSync(join(root, impossible.id)), false);
        assert.deepEqual(attempts.get(impossible.id), [1]);
        t.diagnostic(`Recovered ${owner.id}/${workflow.firstExecutionRunId}/${paused.activityId}; cancelled ${impossible.id}/${cancelled.firstExecutionRunId}/${other.activityId}`);
      });
    } finally {
      for (const handle of handles) await handle.terminate('fixture cleanup').catch(() => {});
      await connection.close(); await server.close();
    }
  });
