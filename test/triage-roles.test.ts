import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelFamily, parseBackendLayer, resolveBackendConfiguration, triageBindings } from '../src/backend-config.ts';

const global = parseBackendLayer({ version: 1, default: { cli: 'codex', model: 'gpt-6.2-sol', reasoning: 'medium' },
  roles: { orchestrator: { model: 'gpt-6.2-astra' }, verifier: { model: 'gpt-6.2-astra' } } }, 'global');

test('triage falls back to the orchestrator and ruling review to the verifier; each can be set like any role', () => {
  const plain = resolveBackendConfiguration(global, undefined).configuration!;
  assert.deepEqual(triageBindings(plain), { triage: plain.roles.orchestrator, rulingReview: plain.roles.verifier });
  const project = parseBackendLayer({ roles: { triage: { cli: 'claude', model: 'opus', reasoning: 'high' }, rulingReview: { reasoning: 'high' } } }, 'project');
  const configured = resolveBackendConfiguration(global, project).configuration!;
  assert.deepEqual(triageBindings(configured), { triage: { cli: 'claude', model: 'opus', reasoning: 'high' },
    rulingReview: { cli: 'codex', model: 'gpt-6.2-astra', reasoning: 'high' } }, 'a partial setting refines the role it falls back to');
  assert.throws(() => resolveBackendConfiguration(global, parseBackendLayer({ roles: { triage: { cli: 'claude' } } }, 'project')), /triage \(claude\) no model/);
  assert.throws(() => parseBackendLayer({ roles: { triager: { cli: 'claude' } } }, 'project'), /unsupported field triager/);
});

test('a model family is its provider and model line: versions of one line are one family, different lines are not', () => {
  const codex = (model: string) => modelFamily({ cli: 'codex', model, reasoning: 'medium' });
  assert.equal(codex('gpt-6.2-astra'), codex('gpt-6.3-astra'), 'two versions of the astra line');
  assert.notEqual(codex('gpt-6.2-sol'), codex('gpt-6.2-astra'), 'sol and astra are different lines');
  assert.equal(modelFamily({ cli: 'claude', model: 'opus', reasoning: 'high' }), modelFamily({ cli: 'claude', model: 'claude-opus-5-5', reasoning: 'low' }));
  assert.notEqual(modelFamily({ cli: 'claude', model: 'claude-opus-5-5', reasoning: 'high' }), codex('gpt-6.2-astra'));
  assert.notEqual(modelFamily({ cli: 'claude', model: 'sonnet', reasoning: 'high' }), modelFamily({ cli: 'claude', model: 'opus', reasoning: 'high' }));
});
