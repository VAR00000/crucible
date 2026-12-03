import '../../../test/require-harness.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { waitForFixtureNamespace } from './service.mjs';

const notFound = Object.assign(new Error("Namespace not found: 'default'"),
  { code: 5, details: "Namespace not found: 'default'", metadata: {} });

test('fixture readiness waits until the namespace accepts a workflow start', async () => {
  const calls = [], deadline = Date.now() + 5_000;
  let probeId;
  const connection = {
    withDeadline(observed, read) { assert.equal(observed, deadline); return read(); },
    workflowService: {
      async describeNamespace({ namespace }) {
        assert.equal(namespace, 'default');
        calls.push('describe');
        if (calls.length === 1) throw notFound;
      },
      async listWorkflowExecutions({ namespace }) {
        assert.equal(namespace, 'default');
        calls.push('list');
        if (calls.length === 3) throw notFound;
      },
      async startWorkflowExecution({ namespace, workflowId, requestId, taskQueue }) {
        assert.equal(namespace, 'default');
        assert.ok(requestId);
        assert.equal(taskQueue.name, workflowId);
        calls.push('start');
        if (!probeId) { probeId = workflowId; throw notFound; }
        assert.equal(workflowId, probeId);
        return { runId: 'probe-run' };
      },
      async terminateWorkflowExecution({ namespace, workflowExecution }) {
        assert.equal(namespace, 'default');
        assert.deepEqual(workflowExecution, { workflowId: probeId, runId: 'probe-run' });
        calls.push('terminate');
      },
    },
  };
  await waitForFixtureNamespace(connection, deadline);
  assert.deepEqual(calls, ['describe', 'describe', 'list', 'describe', 'list', 'start',
    'describe', 'list', 'start', 'terminate']);
});

test('fixture readiness reports the namespace when its deadline expires', async () => {
  const connection = {
    withDeadline(_deadline, read) { return read(); },
    workflowService: { async describeNamespace() { throw notFound; } },
  };
  await assert.rejects(waitForFixtureNamespace(connection, Date.now()), {
    message: /Temporal fixture namespace 'default' did not become ready/,
    cause: notFound,
  });
});

test('a failed case joins its worker and replaces its service before the next case', async () => {
  // Keep the nested harness's native Windows compiler paths short.
  using scratch = mkdtempDisposableSync(join(homedir(), 'AppData', 'Local', 'Temp', 'hf-sfc-'));
  const fixture = join(scratch.path, 'cases.test.mjs');
  writeFileSync(fixture, `
    import ${JSON.stringify(new URL('../../../test/require-harness.ts', import.meta.url).href)};
    import assert from 'node:assert/strict';
    import { test } from 'node:test';
    import { sharedTemporalService } from ${JSON.stringify(new URL('./service.mjs', import.meta.url).href)};
    const start = sharedTemporalService({});
    let first, workerExit, serviceSurvivedCaseCleanup;
    test('fixture case fails', async t => {
      first = await start();
      workerExit = first.run(() => new Promise(() => {})).catch(error => error);
      t.after(() => {
        serviceSurvivedCaseCleanup = first.child.exitCode === null && first.child.signalCode === null;
      });
      assert.fail('intentional case failure');
    });
    test('fixture case gets a fresh worker and service', async () => {
      assert.equal(serviceSurvivedCaseCleanup, true);
      assert.ok(first.child.exitCode !== null || first.child.signalCode !== null);
      assert.match((await workerExit).message, /worker exited early/i);
      const replacement = await start();
      assert.notEqual(replacement, first);
      assert.equal(await replacement.run(async () => 'ready'), 'ready');
    });
  `);
  const harness = fileURLToPath(new URL('../../../test/run-tests.ts', import.meta.url));
  await assert.rejects(promisify(execFile)(process.execPath, [harness, '--test-reporter=tap', fixture], {
    timeout: 90_000, windowsHide: true,
    env: { ...process.env, TEMP: scratch.path, TMP: scratch.path, TMPDIR: scratch.path },
  }), error => {
    assert.equal(error.code, 1, error.stderr);
    assert.match(error.stdout, /^not ok 1 - fixture case fails\r?$/m, error.stderr);
    assert.match(error.stdout, /intentional case failure/);
    assert.match(error.stdout, /^ok 2 - fixture case gets a fresh worker and service\r?$/m);
    assert.match(error.stdout, /^# fail 1\r?$/m);
    return true;
  });
});
