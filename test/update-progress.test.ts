import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {closeSync, mkdtempSync, openSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {elapsedText, startHeartbeat} from '../src/install/update-progress.ts';

test('elapsed time reads as seconds, then minutes and seconds', () => {
  assert.equal(elapsedText(7), '7s');
  assert.equal(elapsedText(65), '1m 05s');
});

// Public #51: a blocking step such as npm ci must not leave the caller without a sign of life.
test('the heartbeat writes progress lines while the main thread is blocked', t => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-heartbeat-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const file = join(directory, 'out.txt');
  const fd = openSync(file, 'w');
  try {
    const stop = startHeartbeat('preparing its workflow code', fd as 1, 50);
    spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},700)']);
    stop();
  } finally { closeSync(fd); }
  const lines = readFileSync(file, 'utf8').trim().split('\n');
  assert.ok(lines.length >= 2, lines.join('|'));
  assert.match(lines[0]!, /^Still preparing its workflow code \(\d+s elapsed\)\.$/);
});
