import '../require-harness.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindsSourceMvpReview } from '../../src/temporal/source-mvp-binding.ts';

test('Copilot, Codex and Claude source verifiers receive the captured MVP review binding', () => {
  for (const invocation of [{ mvpMode: 'review', nativeCopilot: true }, { mvpMode: 'review', backend: { cli: 'codex' } }, { mvpMode: 'review', backend: { cli: 'claude' } }])
    assert.equal(bindsSourceMvpReview(invocation), true);
});

test('non-review and unsupported verifiers receive no binding', () => {
  for (const invocation of [{ mvpMode: 'off', backend: { cli: 'claude' } }, { mvpMode: 'review', backend: { cli: 'copilot' } }, { mvpMode: 'review' }])
    assert.equal(bindsSourceMvpReview(invocation), false);
});
