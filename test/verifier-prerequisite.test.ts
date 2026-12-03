import './require-harness.ts';
import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { GitDelivery } from '../src/git.ts';
import { HerdrAdapter, INVOCATION_DEADLINE, readInvocationResult, type Handle, type Invocation, type Observation } from '../src/herdr.ts';
import { verificationPolicyHash } from '../src/verification-policy.ts';
import { readRecoveryEvidence, recoveryEvidence } from '../src/recovery-evidence.ts';
import { FactoryStore, type Job } from '../src/store.ts';
import { serializedCheck } from '../src/serialized-check.ts';
import { checkInputFiles, failedCheckInputs } from '../src/check-environment.ts';
import { CHECK_FIXTURE_PREREQUISITE } from '../src/temporal-evidence-signatures.ts';
import {lockFixtureFile} from './fixture-file-lock.ts';
import {temporalFixtureCli} from '../src/temporal-fixture-path.ts';
import { copilotCommand } from '../src/copilot.ts';

class FixtureStore extends FactoryStore {}

class CompletedVerifier extends HerdrAdapter {
  readonly launches: Invocation[] = [];
  override async launch(spec: Invocation): Promise<Handle> {
    this.launches.push(spec);
    if(spec.checkAdmission){
      mkdirSync(spec.directory,{recursive:true});
      writeFileSync(join(spec.directory,'invocation.json'),JSON.stringify(spec));
      writeFileSync(join(spec.directory,'started.json'),JSON.stringify({id:spec.id,checkEnvironment:this.checkEnvironmentFingerprint}));
      const checkInputs=checkInputFiles(spec);
      const exitCode=this.runCheck?.(spec)??0;
      writeFileSync(join(spec.directory,'result.json'),JSON.stringify({id:spec.id,exitCode,checkInputs}));
    }
    return { id: spec.id, address: 'fixture', directory: spec.directory };
  }

  override async observe(handle: Handle): Promise<Observation> {
    const path=join(handle.directory,'result.json');
    return {state:'completed',exitCode:existsSync(path)?JSON.parse(readFileSync(path,'utf8')).exitCode:0};
  }

  checkEnvironmentFingerprint = 'a'.repeat(64);
  runCheck?: (spec: Invocation) => number | void;
  override async checkEnvironment(): Promise<string> { return this.checkEnvironmentFingerprint; }
}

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
