import assert from 'node:assert/strict';
import { test } from 'node:test';
import { legacyRepairEvidence, type InvocationOutcome } from '../experiments/temporal/invocation-workflow.ts';
// @ts-expect-error Plain JavaScript activity helper.
import { assertRetainedContributionInvocation } from '../experiments/temporal/contribution-input.mjs';

test('a repair begun under the previous worker protocol keeps its exact serialized evidence', () => {
  // The bytes the previous worker wrote into a Developer repair prompt for a failed check and a failed merge.
  const legacyCheck = { state: 'completed', exitCode: 0, directory: 'd', checks: [{ invocation: 'c', candidate: 'a', base: 'b', state: 'completed', exitCode: 1, directory: 'x' }],
    verification: { candidate: 'a', base: 'b', pass: false, status: 'rejected', findings: ['Required check c did not pass'], evidence: ['Observed completed, exit code 1'], directory: 'x' } };
  const current = { ...legacyCheck, checks: [{ ...legacyCheck.checks[0]!, flakyRetryOf: 'y' }],
    verification: { candidate: 'a', base: 'b', pass: false, status: 'rejected', checkFailure: { name: 'full', tier: 'full', stage: 'integration' },
      findings: ['Required check c did not pass'], evidence: ['Observed completed, exit code 1'], directory: 'x' },
    authoredCandidate: 'z', environmentalRecheck: true, repairKinds: { verifier: 0, check: 1, merge: 0 } } as unknown as InvocationOutcome;
  assert.equal(JSON.stringify(legacyRepairEvidence(current)), JSON.stringify(legacyCheck));
  const legacyMerge = { state: 'completed', exitCode: 0, directory: 'd', verification: { base: 't', pass: false, status: 'rejected', directory: 'm',
    findings: ['Reconcile the candidate with the current target; the retained Git merge needs repair'], evidence: ['m'] } };
  const merge = { ...legacyMerge, verification: { base: 't', pass: false, status: 'rejected', reconciliation: true, directory: 'm',
    findings: legacyMerge.verification.findings, evidence: ['m'] } } as unknown as InvocationOutcome;
  assert.equal(JSON.stringify(legacyRepairEvidence(merge)), JSON.stringify(legacyMerge));
});

test('a retained invocation that differs is a permanent failure, not a retry loop', () => {
  const retained = { id: 'i', directory: 'd', cwd: 'c', executable: 'e', args: [], stdin: 'old' };
  assert.throws(() => assertRetainedContributionInvocation({ ...retained, stdin: 'new' }, retained),
    (error: Error & { nonRetryable?: boolean }) => error.nonRetryable === true && /instructions differ/.test(error.message));
  assert.throws(() => assertRetainedContributionInvocation({ ...retained, cwd: 'other' }, retained),
    (error: Error & { nonRetryable?: boolean }) => error.nonRetryable === true);
});

test('the repair-loops workflow code requires a replacement worker on activation', async () => {
  const { TEMPORAL_WORKER_PROTOCOL } = await import('../src/store.ts');
  // The previous worker advertised protocol 94; a worker still running that code must not keep serving new tickets.
  assert.ok(TEMPORAL_WORKER_PROTOCOL >= 95);
});
