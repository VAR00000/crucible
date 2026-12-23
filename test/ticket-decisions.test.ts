import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InvocationOutcome } from '../src/temporal/invocation-types.ts';
import { dependsOnFailed, incompleteModelTurn, isEnvironmentalCheckFailure, repairKind, repairableCheckFailure }
  from '../src/temporal/ticket-decisions.ts';

// The ticket workflow's decisions are plain functions (#971): these run without a Temporal service.
const outcome = (extra: Partial<InvocationOutcome>): InvocationOutcome => ({ state: 'completed', directory: '/tmp/run', ...extra });

test('a contribution depends on a failed one only through its declared dependencies', () => {
  const failed = [outcome({ contribution: { key: 'a', dependencies: [] } })];
  assert.equal(dependsOnFailed(outcome({ contribution: { key: 'b', dependencies: ['a'] } }), failed), true);
  assert.equal(dependsOnFailed(outcome({ contribution: { key: 'c', dependencies: ['x'] } }), failed), false);
  assert.equal(dependsOnFailed(outcome({}), failed), false);
});

test('a repair is a check, merge or Verifier repair by what failed', () => {
  assert.equal(repairKind({ checkFailure: {} as never }), 'check');
  assert.equal(repairKind({ reconciliation: {} as never }), 'merge');
  assert.equal(repairKind({}), 'verifier');
});

test('only an unexplained incomplete model response counts as an incomplete turn', () => {
  assert.equal(incompleteModelTurn(outcome({ failure: 'Error: incomplete response returned' })), true);
  assert.equal(incompleteModelTurn(outcome({ failure: 'Claude worker turn failed (max_tokens): stop' })), true);
  assert.equal(incompleteModelTurn(outcome({ failure: 'incomplete response', failureCode: 'INVOCATION_DEADLINE' })), false);
  assert.equal(incompleteModelTurn(outcome({ failure: 'incomplete response', stopRequested: true } as Partial<InvocationOutcome>)), false);
  assert.equal(incompleteModelTurn(outcome({ state: 'interrupted', failure: 'incomplete response' })), false);
  assert.equal(incompleteModelTurn(outcome({ failure: 'Tests failed' })), false);
});

test('a check failure is repairable when the check itself failed, not when it could not run', () => {
  assert.equal(repairableCheckFailure({ state: 'completed', exitCode: 1 }), true);
  assert.equal(repairableCheckFailure({ state: 'completed', exitCode: 1, failure: 'spawn failed' }), false);
  assert.equal(repairableCheckFailure({ state: 'completed', exitCode: 0 }), false);
  assert.equal(repairableCheckFailure({ state: 'interrupted', failureCode: 'INVOCATION_DEADLINE' }), false);
  assert.equal(repairableCheckFailure({ state: 'interrupted', failureCode: 'INVOCATION_DEADLINE' }, {} as never), true);
  assert.equal(repairableCheckFailure({ state: 'completed', failureCode: 'ENOENT' }, {} as never), true);
});

test('a busy port or missing exit code is environmental; a plain assertion failure is not', () => {
  assert.equal(isEnvironmentalCheckFailure({ state: 'completed' }, []), true);
  assert.equal(isEnvironmentalCheckFailure({ state: 'completed', exitCode: 1 }, ['unit failed. Its output ends:\nAssertionError: 1 !== 2']), false);
  assert.equal(isEnvironmentalCheckFailure({ state: 'completed', exitCode: 1, failureCode: 'INVOCATION_DEADLINE' }, []), false);
  assert.equal(isEnvironmentalCheckFailure({ state: 'completed', exitCode: 1, contentionExhausted: true } as never, []), true);
});
