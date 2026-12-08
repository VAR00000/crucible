import assert from 'node:assert/strict';
import { test } from 'node:test';
import { combineFirstPasses } from '../src/temporal/invocation-workflow.ts';

// The signed verdict stays byte-identical to what the Verifier wrote; a missing second opinion is reported beside it.
test('an unavailable extra pass leaves the passing verdict untouched and is reported beside it', () => {
  const verdict = { candidate: 'c', base: 'b', pass: true, status: 'passed' as const, findings: [], evidence: ['read the diff'], directory: 'v' };
  const combined = combineFirstPasses(verdict, [undefined]);
  assert.deepEqual(combined.verification, verdict);
  assert.equal(combined.secondOpinion, 'Second opinion unavailable: 1 of 1 extra first-review pass failed twice.');
  const rejected = { ...verdict, pass: false, status: 'rejected' as const, findings: ['x'], ledger: [{ finding: 1, class: 'criterion: x' }] };
  const unioned = combineFirstPasses(verdict, [rejected, undefined]);
  assert.equal(unioned.verification.status, 'rejected');
  assert.match(unioned.secondOpinion!, /1 of 2 extra first-review passes/);
});

test('a passing second opinion adds its case notes beside the unchanged primary verdict',()=>{
  const primary={candidate:'c',base:'b',pass:true,status:'passed' as const,findings:[],evidence:[],directory:'first',followUps:['first note']};
  const extra={...primary,directory:'second',followUps:['first note','second note']};
  const combined=combineFirstPasses(primary,[extra]);
  assert.equal(combined.verification,primary);
  assert.deepEqual(combined.followUps,['first note','second note']);
});
