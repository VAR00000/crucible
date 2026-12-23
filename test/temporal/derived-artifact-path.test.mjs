import '../require-harness.ts';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@temporalio/client';
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { CHECK_FIXTURE_PREREQUISITE } from '../../src/contracts/temporal-evidence-signatures.ts';
import { readInvocationInput, retainInvocationInput } from '../../src/contracts/invocation-input.ts';
import { suffixedArtifactDirectory } from '../../src/work/temporal-planning-artifact.ts';
import { acquireFixtureDispatchSlot, factoryWorkflows, service } from './service.mjs';
import { releaseDispatchSlot } from '../../src/temporal/activities.mjs';

Runtime.install({ logger: new DefaultLogger('ERROR') });

test('overflowed artifact siblings retain input binding and distinct deterministic names', () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-retained-path-'));
  for (const component of ['v'.repeat(250), 'w'.repeat(250), '\u00e1'.repeat(250)]) {
    const original = retainInvocationInput({ id: randomUUID(), directory: join(root, component), cwd: root,
      executable: process.execPath, args: [], stdin: 'The original independently bound verification input' });
    const names = new Set();
    for (const suffix of ['-transport-retry', '-integration', '-base-' + randomUUID(), '-validation-' + randomUUID()]) {
      const directory = suffixedArtifactDirectory(original.directory, suffix);
      assert.equal(readInvocationInput({ ...original, directory }), 'The original independently bound verification input');
      assert.equal(dirname(directory), root);
      const digest = createHash('sha256').update(JSON.stringify([component, suffix]), 'utf16le').digest('hex');
      assert.equal(basename(directory), 'invocation-' + digest);
      names.add(directory);
    }
    assert.equal(names.size, 4);
  }
});

for (const scenario of ['integration', 'fixture recovery and integration', 'integration prerequisite failure']) test(
  `Temporal ${scenario} preserves valid long check artifacts`,
  // The outer guard also covers service startup, Worker creation, and replay.
  { timeout: 120_000 }, async t => {
    const fixtureRetry = scenario === 'fixture recovery and integration';
    const fixtureFailure = scenario === 'integration prerequisite failure';
    const root = mkdtempSync(join(tmpdir(), 'hf-derived-path-'));
    const queue = randomUUID(), candidate = 'a'.repeat(40), base = 'b'.repeat(40);
    const owner = { id: randomUUID(), directory: join(root, 'author'), cwd: root, executable: process.execPath, args: [] };
    const verifier = { ...owner, id: randomUUID(), directory: join(root, 'reviewer') };
    const check = retainInvocationInput({ ...owner, id: randomUUID(), directory: join(root, 'c'.repeat(250)),
      stdin: 'Retained required-check input', ...(fixtureRetry || fixtureFailure ? { checkAdmission: { candidate, base } } : {}) });
    const attempts = [];
    const server = await service(root, { persistent: false });
    let connection;
    t.after(async () => {
      try { await connection?.close(); }
      finally { await server.close(); }
    }, { timeout: 30_000 });
    connection = await NativeConnection.connect({ address: server.address });
    const client = new Client({ connection: server.connection, namespace: server.namespace });
    const workflows = await factoryWorkflows();
    const worker = await createFactoryWorker({ connection, namespace: server.namespace, taskQueue: queue, ...workflows, activities: {
      acquireDispatchSlot: acquireFixtureDispatchSlot, releaseDispatchSlot,
      async executeInvocation(spec) {
        attempts.push(spec);
        if (fixtureRetry && spec.id === owner.id + '-repair-1')
          assert.match(spec.stdin, /Fixture prerequisite restored before the next attempt/);
        if (spec.stdinArtifact) assert.equal(readInvocationInput(spec), 'Retained required-check input');
        try { mkdirSync(spec.directory, { recursive: true }); }
        catch (error) {
          return { state: 'completed', exitCode: 1, directory: spec.directory,
            failure: `${error.code}: ${spec.directory}`, failureCode: error.code };
        }
        writeFileSync(join(spec.directory, 'invocation.json'), JSON.stringify(spec));
        if ((fixtureRetry && spec.id === check.id) || (fixtureFailure && spec.id === check.id+'-integration'))
          return { state: 'completed', exitCode: 1, directory: spec.directory,
          failure: 'Fixture prerequisite restored before the next attempt', failureCode: CHECK_FIXTURE_PREREQUISITE };
        return { state: 'completed', exitCode: 0, directory: spec.directory };
      },
      reviewCandidate: async () => ({ candidate }),
      changedFailedCheckInputs: async () => true,
      readVerification: async spec => ({ candidate, base, pass: true, status: 'passed',
        findings: [], evidence: ['Reviewed the retained candidate'], directory: spec.directory }),
      deliverCandidate: async () => ({ status: 'delivered', commit: candidate, base }),
    } });
    await worker.runUntil(() => server.connection.withAbortSignal(t.signal, async () => {
      const workflow = await client.workflow.start('invocationProof', { workflowId: queue, taskQueue: queue,
        args: [owner, [], { invocation: verifier, base, checks: [check], deliver: true, ...(fixtureRetry ? { repair: true } : {}) }] });
      const result = await workflow.result();
      if(fixtureFailure){
        assert.equal(result.verification.status,'rejected');
        assert.equal(result.verification.checkFailure.stage,'integration');
        assert.match(result.verification.findings[0],/Fixture prerequisite restored before the next attempt/);
        assert.equal(result.delivery.status,'unavailable');
      }else assert.equal(result.delivery?.status,'delivered',JSON.stringify(result));
      const checkedId = fixtureRetry ? check.id + '-repair-1' : check.id;
      assert.equal(result.checks[0].invocation, checkedId);
      assert.equal(result.integrationChecks[0].invocation, checkedId + '-integration');
      assert.equal(result.checks[0].candidate, candidate);
      assert.equal(result.integrationChecks[0].base, base);
      assert.equal(dirname(result.integrationChecks[0].directory), dirname(check.directory));
      assert.equal(JSON.parse(readFileSync(join(check.directory, 'invocation.json'), 'utf8')).id, check.id,
        'The original check evidence must remain intact');
      if (fixtureRetry) {
        assert.match(result.checks[0].execution.id, /-fixture-/);
        assert.equal(dirname(result.checks[0].directory), dirname(check.directory));
        assert.equal(result.repairs, 1);
      } else assert.equal(result.checks[0].directory, check.directory);
      assert.equal(attempts.filter(spec=>spec.id.startsWith(checkedId+'-integration')).length,1);
      assert.ok(attempts.every(spec => basename(spec.directory).length <= 255));
      const history = await workflow.fetchHistory();
      await Worker.runReplayHistory(workflows, history, queue);
    }));
  },
);
