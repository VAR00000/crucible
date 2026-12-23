import './require-harness.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readRecoveryEvidence, recoveryEvidence } from '../src/checks/recovery-evidence.ts';
import { type Job } from '../src/store.ts';


test('recovery shortcuts point to the author of the current candidate and brief', t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-verifier-report-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const author = join(root, 'author'), old = join(root, 'old-author'), check = join(root, 'check');
  for (const directory of [author, old, check]) mkdirSync(directory);
  writeFileSync(join(author, 'stdout.log'), '{"type":"assistant.message","data":{"content":"current report"}}\n');
  writeFileSync(join(old, 'stdout.log'), '{"type":"assistant.message","data":{"content":"old report"}}\n');
  writeFileSync(join(check, 'stdout.log'), 'passed\n');
  const common = { summary: 'proof', evidence: ['completed prerequisite proof'], assumptions: [] };
  const current = { ...common, candidate: 'candidate', briefRevision: 2, invocation: 'current', directory: author };
  const job: Job = { id: 'job', project: 'project', outcome: 'Review', acceptance: ['Verified'], dependencies: [],
    generation: 1, revision: 1, phase: 'Verifying', candidate: 'candidate', briefRevision: 2,
    instructions: { directory: join(root, 'instructions', 'snapshot'), revision: 'fixture' },
    workspace: { path: root, base: 'base', branch: 'main' },
    development: [current, { ...current, directory: old, invocation: 'old', briefRevision: 1 }],
    evidence: [{ invocation: 'check', directory: check, candidate: 'candidate', base: 'base', check: 'test' }],
  };
  const reader = recoveryEvidence(job, { role: 'verifier' });
  const request = (command: string) => JSON.parse(Buffer.from(command.split("'").at(-2)!, 'base64').toString());
  const search = readRecoveryEvidence(reader.binding, request(reader.description.findRoleResults!));
  assert.equal(search.kind, 'search');
  assert.deepEqual(search.kind === 'search' && search.matches.length, 1);
  const file = readRecoveryEvidence(reader.binding, { id: search.id });
  assert.equal(file.kind, 'slice');
  assert.match(file.kind === 'slice' ? file.content : '', /current report/);
  const report = reader.description.currentAuthorReport!;
  assert.equal(report.invocation, current.invocation);
  const receipt = readRecoveryEvidence(reader.binding, request(report.read));
  assert.equal(receipt.kind, 'slice');
  assert.deepEqual(receipt.kind === 'slice' && JSON.parse(receipt.content), current);

  const stale = recoveryEvidence({ ...job, briefRevision: 3 }, { role: 'verifier' });
  assert.equal(stale.description.currentAuthorReport, undefined);
  assert.equal(stale.description.findRoleResults, undefined);
});
