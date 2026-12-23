import '../require-harness.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { evidenceReferences, historicalEvidenceReferences, matchingEvidenceReferences } from '../../src/temporal/evidence-references.mjs';
import { GitDelivery } from '../../src/project/git.ts';
import { temporalEvidenceLookup } from '../../src/checks/recovery-evidence.ts';
import { matchDiagnosis } from '../../src/work/temporal-diagnosis.ts';

test('outcome evidence reports a known source launch failure without its raw diagnostic', () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-launch-failure-'));
  try {
    const identity = { workflowId: 'goal/outcome/blocked', runId: 'child' };
    const outcome = { directory: root, state: 'completed', exitCode: -1,
      failureCode: 'TEMPORAL_ISSUE_SOURCE_UNAVAILABLE', failure: 'private source diagnostic' };
    const visible = evidenceReferences(identity, outcome);
    assert.equal(visible.failureCode, outcome.failureCode);
    assert.equal(evidenceReferences(identity, { ...outcome, exitCode: 0 }).failureCode, outcome.failureCode);
    assert.equal(JSON.stringify(visible).includes(outcome.failure), false);
    assert.equal(evidenceReferences(identity, { ...outcome, failureCode: 'custom-code' }).failureCode, undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('outcome evidence names the running-app screenshots of the delivered commit', () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-screenshots-'));
  try {
    const identity = { workflowId: 'goal/outcome/ui', runId: 'child' };
    const capture = (directory, value) => {
      mkdirSync(directory, { recursive: true });
      if (value) writeFileSync(join(directory, 'evidence.json'), JSON.stringify(value));
      return directory;
    };
    const check = (directory, candidate) => ({ stage: 'candidate', invocation: directory, candidate, base: 'base', exitCode: 0, directory });
    // More checks than the report lists: the capture runs last and would be cut from the list.
    const plain = Array.from({ length: 11 }, (_, index) => check(capture(join(root, 'plain-' + index)), 'ticket'));
    const own = capture(join(root, 'developer', 'check-11-integration'), { candidate: 'ticket', images: ['evidence/1-list.png'], files: [] });
    const outcome = { directory: root, checks: plain, integrationChecks: [check(own, 'ticket')],
      verification: { directory: root, status: 'passed', candidate: 'ticket', base: 'base' },
      delivery: { status: 'delivered', commit: 'ticket', base: 'base' } };
    const shown = value => evidenceReferences(identity, value).screenshots;
    // One long path, not one per image: evidence_for refuses a report above 12,000 bytes.
    assert.deepEqual(shown(outcome), { commit: 'ticket', directory: own, images: ['evidence/1-list.png'] });
    assert.equal(shown({ ...outcome, delivery: { status: 'refresh' } }), undefined);
    assert.equal(shown({ ...outcome, delivery: undefined }), undefined);

    // Tickets merged together are delivered as another commit, which the joint run captured itself.
    const joint = join(root, 'joint', 'developer');
    const together = capture(join(joint, 'check-11-integration'), { candidate: 'joint', images: ['evidence/1-list.png'], files: [] });
    capture(join(joint, 'check-0'));
    const merged = { ...outcome, delivery: { ...outcome.delivery, commit: 'joint' },
      ticketIntegration: { state: 'delivered', workflowId: 'goal/integration/1', keys: ['ui'], files: [], directory: joint } };
    assert.deepEqual(shown(merged), { commit: 'joint', directory: together, images: ['evidence/1-list.png'] });
    capture(together, { candidate: 'joint', skipped: 'No changed file is under appEvidence paths (src/ui/).', images: [], files: [] });
    assert.equal(shown(merged), undefined);

    // A joint Developer that stopped and resumed writes beside its first directory, which the ticket still names.
    const resumed = capture(join(root, 'joint', 'developer-resume-1-id', 'check-11-integration'), { candidate: 'joint', images: ['evidence/1-list.png'], files: [] });
    assert.deepEqual(shown(merged), { commit: 'joint', directory: resumed, images: ['evidence/1-list.png'] });
    assert.deepEqual(evidenceReferences(identity, merged, { artifactRoot: realpathSync.native(root) }).screenshots?.images, ['evidence/1-list.png']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('outcome evidence attributes a blocked verifier launch to the verifier artifact', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-verifier-source-'));
  try {
    const directory = join(root, 'verifier');
    mkdirSync(directory);
    const identity = { workflowId: 'goal/outcome/review', runId: 'child' };
    const outcome = { directory: root, state: 'completed', exitCode: 0,
      verification: { directory, status: 'unavailable', candidate: 'candidate', base: 'base',
        failureCode: 'TEMPORAL_ISSUE_SOURCE_UNAVAILABLE', findings: ['private verifier diagnostic'] } };
    const visible = evidenceReferences(identity, outcome);
    assert.equal(visible.failureCode, undefined);
    assert.deepEqual(visible.verification, { status: 'unavailable', candidate: 'candidate', base: 'base',
      artifact: { directory, available: true }, failureCode: outcome.verification.failureCode });
    assert.equal(JSON.stringify(visible).includes('private verifier diagnostic'), false);
    const historical = await historicalEvidenceReferences(identity, outcome, {
      artifactRoot: root, errorSignature: `failure:${outcome.verification.failureCode}`,
    });
    assert.equal(historical.facets.errorSignature, 'matched');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('outcome evidence attributes a blocked aggregate launch to the aggregate artifact', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-aggregate-source-'));
  try {
    const directory = join(root, 'aggregate');
    mkdirSync(directory);
    const identity = { workflowId: 'goal/outcome/final', runId: 'child' };
    const outcome = { directory: root, exitCode: 0, verification: { directory: root, status: 'passed', candidate: 'candidate', base: 'base' },
      aggregate: { directory, pass: false, failureCode: 'TEMPORAL_ISSUE_SOURCE_UNAVAILABLE', findings: ['private aggregate diagnostic'] } };
    const report = await historicalEvidenceReferences(identity, outcome, {
      artifactRoot: root, errorSignature: `failure:${outcome.aggregate.failureCode}`,
    });
    assert.equal(report.verification.status, 'passed');
    assert.deepEqual(report.aggregate, { pass: false, failureCode: outcome.aggregate.failureCode, artifact: { directory, available: true } });
    assert.equal(report.facets.errorSignature, 'matched');
    assert.equal(JSON.stringify(report).includes('private aggregate diagnostic'), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('evidence references retain exact revision identities and expose missing artifacts', t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-refs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const review = join(root, 'missing-review');
  const result = {
    directory: root,
    verification: { status: 'passed', candidate: 'candidate', base: 'base', directory: review, evidence: ['private transcript'] },
    checks: [
      { invocation: 'old', candidate: 'stale', base: 'base', directory: root, exitCode: 0 },
      { invocation: 'current', candidate: 'candidate', base: 'base', directory: root, exitCode: 0 },
    ],
    delivery: { status: 'delivered', commit: 'target', base: 'base', policyHash: 'policy' },
  };
  const identity = { workflowId: 'assignment', runId: 'run' };
  const observed = evidenceReferences(identity, result);
  assert.deepEqual(observed.execution, identity);
  assert.deepEqual(observed.verification, { status: 'passed', candidate: 'candidate', base: 'base', artifact: { directory: review, available: false } });
  assert.deepEqual(observed.checks.map(check => [check.invocation, check.matchesVerification]), [['current', true], ['old', false]]);
  assert.deepEqual(observed.delivery, result.delivery);
  assert.equal(observed.remainingChecks, 0);
  assert.doesNotMatch(JSON.stringify(observed), /private transcript/);
  const unchanged = { status: 'delivered', unchanged: true, commit: 'candidate', base: 'candidate', policyHash: 'policy' };
  assert.deepEqual(evidenceReferences(identity, { ...result, delivery: unchanged }).delivery, unchanged);
});

test('evidence readback caps checks and distinguishes integration receipts', () => {
  const directory = tmpdir();
  const checks = Array.from({ length: 12 }, (_, i) => ({
    invocation: String(i), candidate: 'stale', base: 'base', directory,
  }));
  const observed = evidenceReferences({ workflowId: 'assignment', runId: 'run' }, {
    directory,
    verification: { status: 'unavailable', candidate: 'current', base: 'base', directory },
    checks,
    integrationChecks: [{ invocation: 'integration', candidate: 'current', base: 'base', directory }],
  });
  assert.equal(observed.checks.length, 10);
  assert.equal(observed.remainingChecks, 3);
  assert.equal(observed.checks[0].stage, 'integration');
  assert.equal(observed.checks[0].matchesVerification, true);
  assert.equal(observed.verification.status, 'unavailable');
});

test('evidence readback exposes superseded and current repair identities without raw history', () => {
  const directory = tmpdir();
  const attempts = ['rejected', 'passed'].map((status, index) => ({
    sequence: index + 3, invocation: `attempt-${index}`, directory, briefRevision: 2,
    candidate: `candidate-${index}`, base: 'base', policyHash: 'policy',
    verification: { status, directory, findings: ['private finding'] },
    aggregate: { pass: index === 1, directory, evidence: ['private evidence'] },
    stdin: 'private prompt',
  }));
  const observed = evidenceReferences({ workflowId: 'assignment', runId: 'run' }, {
    directory, repairHistory: { attempts, omitted: 2 },
  });
  assert.equal(observed.omittedAttempts, 2);
  assert.deepEqual(observed.attempts.map(attempt => [
    attempt.sequence, attempt.invocation, attempt.superseded, attempt.briefRevision, attempt.candidate,
    attempt.base, attempt.policyHash, attempt.verification.status, attempt.aggregate.pass,
  ]), [
    [3, 'attempt-0', true, 2, 'candidate-0', 'base', 'policy', 'rejected', false],
    [4, 'attempt-1', false, 2, 'candidate-1', 'base', 'policy', 'passed', true],
  ]);
  assert.deepEqual(observed.attempts[0].verification.artifact, { directory, available: true });
  assert.doesNotMatch(JSON.stringify(observed), /private/);
});

test('evidence readback links a failed check to the exact rejected repair attempt', () => {
  const directory = tmpdir();
  const check = { stage: 'candidate', invocation: 'failed-test', candidate: 'candidate', base: 'base', state: 'completed', exitCode: 1, directory };
  const attempt = { sequence: 1, invocation: 'author', directory, briefRevision: 1, candidate: 'candidate', base: 'base',
    policyHash: 'policy', verification: { status: 'rejected', directory }, checks: [check], remainingChecks: 2 };
  const observe = value => evidenceReferences({ workflowId: 'repair', runId: 'run' },
    { directory, repairHistory: { attempts: [value], omitted: 0 } }).attempts[0];
  assert.deepEqual(observe(attempt).checks, [{ stage: 'candidate', invocation: 'failed-test', candidate: 'candidate', base: 'base',
    state: 'completed', exitCode: 1, matchesRevision: true, triggeredRepair: true, artifact: { directory, available: true } }]);
  assert.equal(observe(attempt).remainingChecks, 2);
  assert.equal(observe({ ...attempt, verification: { status: 'unavailable', directory } }).checks[0].triggeredRepair, false);
  assert.equal(observe({ ...attempt, checks: [{ ...check, candidate: 'old' }] }).checks[0].triggeredRepair, false);
});

test('historical evidence validates artifact containment and ranks exact revision matches', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'hf-temporal-scope-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const root = join(scratch, 'goal');
  const directory = join(root, 'author');
  const outside = join(scratch, 'other-goal');
  const redirect = join(root, 'redirect');
  mkdirSync(directory, { recursive: true });
  mkdirSync(outside);
  symlinkSync(outside, redirect, 'junction');
  const revision = { candidate: 'previous', base: 'base', policyHash: 'policy' };
  const observed = evidenceReferences({ workflowId: 'assignment', runId: 'run' }, {
    directory, verification: { status: 'passed', candidate: 'latest', base: 'base', directory: outside },
    checks: [{ directory: redirect, candidate: 'latest', base: 'base', invocation: 'check' }],
    repairHistory: { omitted: 0, attempts: [
      { sequence: 1, invocation: 'old', directory: outside, ...revision, candidate: 'older' },
      { sequence: 2, invocation: 'exact', directory, ...revision },
      { sequence: 3, invocation: 'current', directory: join(root, 'deleted'), ...revision, candidate: 'latest' },
    ] },
    delivery: { status: 'delivered', commit: 'latest', base: 'base', policyHash: 'policy' },
  }, { artifactRoot: root, revision });
  assert.deepEqual(observed.verification.artifact, { available: false });
  assert.deepEqual(observed.checks[0].artifact, { available: false });
  assert.equal(observed.matchesRevision, false);
  assert.deepEqual(observed.attempts.map(attempt => [attempt.invocation, attempt.superseded, attempt.matchesRevision]), [
    ['exact', true, true], ['current', false, false], ['old', true, false],
  ]);
  assert.deepEqual(observed.attempts[0].author, { directory, available: true });
  assert.deepEqual(observed.attempts[1].author, { directory: join(root, 'deleted'), available: false });
  assert.doesNotMatch(JSON.stringify(observed), /other-goal|redirect/);
});

test('historical evidence matches both Git rename paths and structured errors without returning raw findings', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'hf-temporal-rename-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = new GitDelivery();
  await git.command(repo, 'init', '-b', 'main');
  const commit = async message => {
    await git.command(repo, '-c', 'user.name=Evidence Fixture', '-c', 'user.email=evidence@example.invalid', 'commit', '-m', message);
    return git.command(repo, 'rev-parse', 'HEAD');
  };
  writeFileSync(join(repo, 'old name.txt'), 'retained content');
  await git.command(repo, 'add', '--', 'old name.txt');
  const base = await commit('Base');
  await git.command(repo, 'mv', '--', 'old name.txt', 'new name.txt');
  const candidate = await commit('Rename');
  const identity = { workflowId: 'assignment', runId: 'run' };
  const result = {
    directory: repo,
    verification: { status: 'passed', candidate, base, directory: repo, findings: ['private reasoning'] },
    repairHistory: { attempts: [
      { sequence: 1, invocation: 'legacy', directory: repo, candidate: 'missing', base, verification: { status: 'rejected', directory: repo } },
      { sequence: 2, invocation: 'rejected', directory: repo, candidate, base, errorSignatures: ['check-exit:1'] },
      { sequence: 3, invocation: 'accepted', directory: repo, candidate, base, errorSignatures: [] },
    ], omitted: 0 },
  };
  const matchPath = (from, to, path) => git.changedPath(repo, from, to, path, AbortSignal.timeout(4_000));
  for (const path of ['old name.txt', 'new name.txt']) {
    const report = await historicalEvidenceReferences(identity, result, { path, errorSignature: 'check-exit:1', matchPath });
    assert.deepEqual(report.facets, { path: 'matched', errorSignature: 'absent' });
    assert.deepEqual(report.attempts.map(attempt => attempt.facets), [
      { path: 'unavailable', errorSignature: 'unavailable' },
      { path: 'matched', errorSignature: 'matched' },
      { path: 'matched', errorSignature: 'absent' },
    ]);
    assert.doesNotMatch(JSON.stringify(report), /private reasoning/);
  }
  assert.equal(await matchPath(base, candidate, 'unrelated.txt'), 'absent');
  assert.equal(await matchPath(base, 'a'.repeat(40), 'old name.txt'), 'unavailable');
  const discovery = await matchingEvidenceReferences(identity, result, {
    path: 'old name.txt', errorSignature: 'check-exit:1', matchPath,
  });
  assert.deepEqual(discovery.matches.map(match => [match.invocation, match.runId, match.superseded]), [['rejected', 'run', true]]);
  assert.equal(discovery.incomplete, true);
  const query = { intake: 'cebf59c9-926c-480d-a5ae-0a563ab47728', outcome: 'result' };
  assert.throws(() => temporalEvidenceLookup({ ...query, path: '../outside' }), /repository path/);
  assert.throws(() => temporalEvidenceLookup({ ...query, errorSignature: 'some raw diagnosis' }), /error signature/);
  assert.throws(() => temporalEvidenceLookup({}), /exact goal and outcome/);
  assert.throws(() => temporalEvidenceLookup({ outcome: 'result', path: 'new name.txt' }), /exact goal and outcome/);
  assert.deepEqual(temporalEvidenceLookup({ path: 'old name.txt' }), { path: 'old name.txt' });
  assert.equal(matchDiagnosis(['Focus on the failing check.'], 'FAILING   check'), 'matched');
  assert.equal(matchDiagnosis([], 'failing check'), 'absent');
  assert.equal(matchDiagnosis(['x'.repeat(3000)], 'failing check'), 'unavailable');
  assert.throws(() => temporalEvidenceLookup({ diagnosis: 'ab' }), /diagnosis/);
});
