import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { release } from './escrow.mjs';

export function verify(compare) {
  const output = execFileSync('lean', ['--run', 'Escrow.lean'], { encoding: 'utf8' });
  const cases = output.trim().split(/\r?\n/);
  assert.equal(cases.length, 2);
  for (const [index, pending] of [false, true].entries()) {
    const { next, paid } = release(pending);
    compare([pending, next, paid].join(' '), cases[index]);
  }
}

if (import.meta.main) verify(assert.strictEqual);
