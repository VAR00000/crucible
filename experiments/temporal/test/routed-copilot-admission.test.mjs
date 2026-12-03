import '../../../test/require-harness.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertPairedCodeOnlyReview, prepareRoutedCopilotProbe } from './routed-copilot-admission.mjs';

test('paired Copilot preflight prepares separate readiness and grant files with code-only Verifier admission', () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-paired-admission-'));
  const policy = { executable: process.execPath, policyRoot: join(root, 'policy'), home: join(root, 'home') };
  const prepare = role => {
    const id = randomUUID();
    return prepareRoutedCopilotProbe(root, {
      id, directory: join(root, id), cwd: root, agent: { role },
      backendCommand: { executable: policy.executable, args: [] }, args: [],
    }, policy, { execute: true, retainSessionReadiness: true });
  };
  const developer = prepare('developer');
  const verifier = prepare('verifier');

  assert.equal(developer.delegated, verifier.delegated);
  assert.notEqual(developer.directory, verifier.directory);
  for (const prepared of [developer, verifier]) {
    assert.equal(prepared.ready, join(prepared.directory, 'routed-delegate-ready.json'));
    assert.equal(prepared.grant, join(prepared.directory, 'prompt-grant.json'));
    assert.equal(existsSync(prepared.grant), false);
    assert.equal(prepared.gate.binding.reasoning, 'low');
  }
  assert.equal(developer.gate.binding.excludeReviewTools, undefined);
  assert.equal(verifier.gate.binding.excludeReviewTools, true);
});

test('paired Copilot review evidence requires native source reads and excludes attempted check tools', () => {
  const view = { type: 'tool.execution_start', data: { toolName: 'view', toolCallId: 'source' } };
  const done = { type: 'tool.execution_complete', data: { toolCallId: 'source', success: true } };
  assert.doesNotThrow(() => assertPairedCodeOnlyReview([view, done]));
  assert.throws(() => assertPairedCodeOnlyReview([view]), /complete a source read/);
  assert.throws(() => assertPairedCodeOnlyReview([view, done, { type: 'assistant.message', data: { toolRequests: [{ name: 'powershell' }] } }]), /may request only/);
  assert.throws(() => assertPairedCodeOnlyReview([view, done, { type: 'tool.execution_start', data: { toolName: 'powershell' } }]), /may execute only/);
  assert.throws(() => assertPairedCodeOnlyReview([view, done, { type: 'subagent.started' }]), /without delegates/);
});
