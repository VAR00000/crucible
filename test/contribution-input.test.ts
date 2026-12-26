import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
// @ts-expect-error The activity helper is plain JavaScript.
import {assertRetainedContributionInvocation} from '../src/temporal/contribution-input.mjs';

const retained = {id:'i', directory:'output', cwd:'worktree', executable:'node', args:[], stdin:'Original instructions'};

test('changed stdin is a non-retryable retained invocation mismatch', () => {
  assert.throws(() => assertRetainedContributionInvocation(retained, {...retained, stdin:'Changed instructions'}), {
    type:'RetainedInvocationMismatch', nonRetryable:true, message:/instructions differ/,
  });
});

test('a changed working directory is a non-retryable retained invocation mismatch', () => {
  assertRetainedContributionInvocation(retained, {...retained, purpose:{run:retained.id,recovery:true}});
  assert.throws(() => assertRetainedContributionInvocation(retained, {...retained, cwd:'other-worktree'}), {
    type:'RetainedInvocationMismatch', nonRetryable:true, message:/identity does not match/,
  });
});
