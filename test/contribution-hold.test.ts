import assert from 'node:assert/strict';
import { test } from 'node:test';
import {contributionKeepsBlock} from '../src/temporal/ticket-decisions.ts';
import {type InvocationOutcome} from '../src/temporal/invocation-types.ts';

test('a contribution waiting for an owner decision keeps blocking even when its commit is already in the owner candidate', () => {
  const failed = { verification: { base: 'b', pass: false, status: 'rejected', findings: ['x'], evidence: [], directory: 'd' } } as unknown as InvocationOutcome;
  const held = { ...failed, verification: { ...failed.verification!, status: 'unavailable', ownerHold: { kind: 'decision', reason: 'Owner decision needed' } } } as InvocationOutcome;
  const contained = { contained: 'ancestor' as const }, known = { key: 'parser', needed: false };
  assert.equal(contributionKeepsBlock(failed, contained, known), false, 'an ordinary contained failure becomes a note');
  assert.equal(contributionKeepsBlock(held, contained, known), true, 'the decision reaches the ticket owner');
  assert.equal(contributionKeepsBlock(failed, { contained: false }, { key: 'parser', needed: true }), true);
  assert.equal(contributionKeepsBlock(failed, contained, undefined), true);
});
