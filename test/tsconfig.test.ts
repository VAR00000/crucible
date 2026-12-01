import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';

test('type checking is deterministic: TypeScript 7 runs a single checker', () => {
  // Parallel checkers partition files by count, and a new file could flip inference results between runs.
  const config = JSON.parse(readFileSync(new URL('../tsconfig.json', import.meta.url), 'utf8'));
  assert.equal(config.compilerOptions.checkers, 1);
});
