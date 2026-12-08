import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
// @ts-expect-error The CI fixture is plain JavaScript. Only import its command helpers.
import {command, runStableSetup} from './fixtures/ci-release-upgrade.mjs';

const lock = 'database is locked';
const child = (stream: 'log' | 'error', output: string, exitCode: number) => command(process.execPath,
  ['-e', `console.${stream}(${JSON.stringify(output)}); process.exitCode = ${exitCode};`]);

for (const stream of ['log', 'error'] as const) {
  test(`stable setup retries a database lock on ${stream}`, async t => {
    const print = t.mock.method(console, 'log', (..._args: unknown[]) => {});
    let attempts = 0;
    await runStableSetup(() => {
      if (++attempts === 1) child(stream, lock, 1);
    });
    assert.equal(attempts, 2);
    assert.equal(print.mock.callCount(), 1);
    assert.match(String(print.mock.calls[0]!.arguments[0]), /retry.*stable setup.*database is locked/i);
  });
}

test('stable setup stops after a second database lock', async () => {
  let attempts = 0;
  await assert.rejects(runStableSetup(() => {
    attempts++;
    child('error', lock, 1);
  }), /Command failed \(1\)/);
  assert.equal(attempts, 2);
});

test('stable setup retries listener readiness once and surfaces a repeated failure', async () => {
  const readiness = 'The dashboard could not verify ownership of its listener.';
  let attempts = 0;
  await runStableSetup(() => {
    if (++attempts === 1) child('log', readiness, 1);
  });
  assert.equal(attempts, 2);

  attempts = 0;
  await assert.rejects(runStableSetup(() => {
    attempts++;
    child('log', readiness, 1);
  }), /Command failed \(1\)/);
  assert.equal(attempts, 2);
});

test('stable setup does not retry another error or a successful command', async () => {
  let attempts = 0;
  await assert.rejects(runStableSetup(() => {
    attempts++;
    child('error', 'access denied', 1);
  }), /Command failed \(1\)/);
  assert.equal(attempts, 1);

  attempts = 0;
  await runStableSetup(() => {
    attempts++;
    child('log', lock, 0);
  });
  assert.equal(attempts, 1);
});
