import '../require-harness.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { asyncLocalStorage } from '@temporalio/activity';
import { executeFixtureCommand, waitForFixtureNamespace } from './service.mjs';

const notFound = Object.assign(new Error("Namespace not found: 'default'"),
  { code: 5, details: "Namespace not found: 'default'", metadata: {} });

test('a fixture command can exit without reading its input', async t => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'hf-fixture-input-'));
  const directory = join(scratch.path, 'invocation');
  const result = await asyncLocalStorage.run({ heartbeat() {}, cancellationSignal: t.signal }, () => executeFixtureCommand({
    id: 'command', cwd: scratch.path, directory, executable: process.execPath,
    args: ['-e', 'console.log("receipt")'], stdin: 'input'.repeat(1_000_000),
  }));
  assert.equal(result.exitCode, 0);
  assert.equal(readFileSync(join(directory, 'stdout.log'), 'utf8').trim(), 'receipt');
});

test('fixture readiness bounds each RPC and retries transient startup failures', async () => {
  const deadline = Date.now() + 30_000;
  const transient = [4, 14].map(code => Object.assign(new Error('Listener is still starting'),
    { code, details: 'Listener is still starting', metadata: {} }));
  let described = 0;
  const connection = {
    withDeadline(observed, read) {
      assert.ok(observed < deadline, 'One RPC must not consume the whole startup budget');
      return read();
    },
    workflowService: {
      async describeNamespace() { if (described < transient.length) throw transient[described++]; },
      async listWorkflowExecutions() {},
      async startWorkflowExecution() { return { runId: 'probe-run' }; },
      async terminateWorkflowExecution() {},
    },
  };
  await waitForFixtureNamespace(connection, deadline);
  assert.equal(described, transient.length);
});

test('fixture readiness waits until the namespace accepts a workflow start', async () => {
  const calls = [], deadline = Date.now() + 5_000;
  let probeStart;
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
        if (!probeStart) { probeStart = { workflowId, requestId }; throw notFound; }
        assert.deepEqual({ workflowId, requestId }, probeStart);
        return { runId: 'probe-run' };
      },
      async terminateWorkflowExecution({ namespace, workflowExecution }) {
        assert.equal(namespace, 'default');
        assert.deepEqual(workflowExecution, { workflowId: probeStart.workflowId, runId: 'probe-run' });
        calls.push('terminate');
      },
    },
  };
  await waitForFixtureNamespace(connection, deadline);
  assert.deepEqual(calls, ['describe', 'describe', 'list', 'list', 'start', 'start', 'terminate']);
});

test('fixture readiness reports the last failure when its deadline expires', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const deadline = now + 1_000;
  let probes = 0;
  const connection = {
    withDeadline(_deadline, read) { return read(); },
    workflowService: { async describeNamespace() { probes++; now = deadline; throw notFound; } },
  };
  await assert.rejects(waitForFixtureNamespace(connection, deadline), {
    message: /Temporal fixture namespace 'default' did not become ready \(describe namespace\)/,
    cause: notFound,
  });
  assert.equal(probes, 1);
});

test('a failed case joins its worker and replaces its service before the next case', async () => {
  // Keep the nested harness's native Windows compiler paths short.
  using scratch = mkdtempDisposableSync(join(process.platform === 'win32' ? join(homedir(), 'AppData', 'Local', 'Temp') : tmpdir(), 'hf-sfc-'));
  const fixture = join(scratch.path, 'cases.test.mjs');
  writeFileSync(fixture, `
    import ${JSON.stringify(new URL('../require-harness.ts', import.meta.url).href)};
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
  const harness = fileURLToPath(new URL('../run-tests.ts', import.meta.url));
  await assert.rejects(promisify(execFile)(process.execPath, [harness, '--test-reporter=tap', fixture], {
    timeout: 90_000, windowsHide: true,
    env: { ...process.env, TEMP: scratch.path, TMP: scratch.path, TMPDIR: scratch.path },
  }), error => {
    for (const [line] of error.stdout?.matchAll(/^# Temporal dev server start: [^\r\n]+/gm) ?? []) {
      console.log(line.slice(2));
    }
    assert.equal(error.code, 1, error.stderr);
    assert.match(error.stdout, /^not ok 1 - fixture case fails\r?$/m, error.stderr);
    assert.match(error.stdout, /intentional case failure/);
    assert.match(error.stdout, /^ok 2 - fixture case gets a fresh worker and service\r?$/m);
    assert.match(error.stdout, /^# fail 1\r?$/m);
    return true;
  });
});
