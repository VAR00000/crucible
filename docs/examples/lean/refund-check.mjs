import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { refund } from './refund.mjs';

export function verify(compare, { random }) {
  const upTo = max => Math.floor(random() * (max + 1));
  // Hand-picked boundaries first, then random payments. Small amounts meet the boundaries often.
  const inputs = [[0, 0, 0], [500, 500, 1], [500, 200, 300], [500, 200, 301]];
  for (let i = 0; i < 500; i++) {
    const paid = upTo(i % 2 ? 20 : 1_000_000);
    inputs.push([paid, upTo(paid), upTo(paid * 2)]);
  }
  const answers = execFileSync('lean', ['--run', 'Refund.lean'],
    { encoding: 'utf8', input: inputs.map(input => input.join(' ')).join('\n') }).trim().split(/\r?\n/);
  assert.equal(answers.length, inputs.length);
  // Compare the input too, so that a failure shows it.
  inputs.forEach((input, i) => compare({ input, pays: refund(...input) }, { input, pays: Number(answers[i]) }));
}

if (import.meta.main) {
  // Run by hand, it tries the same inputs every time. The check gives its own, from the seed.
  let state = 1;
  verify(assert.deepStrictEqual, { random: () => (state = state * 16807 % 2147483647) / 2147483647 });
}
