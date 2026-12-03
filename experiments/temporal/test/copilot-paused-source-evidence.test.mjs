import '../../../test/require-harness.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testModel } from '../../../test/live/model-policy.ts';
import { verifySourcePause } from './copilot-paused-source-evidence.mjs';

test('paused source audit separates denied requests from native effects', () => {
  const session = 'owned', draft = 'draft', humanEdit = 'human edit';
  const start = (toolCallId, toolName = 'factory_pause_source') => ({ type: 'tool.execution_start', data: { toolName, toolCallId } });
  const complete = (toolCallId, success, code) => ({ type: 'tool.execution_complete', data: { toolCallId, success, error: { code } } });
  const first = { session, toolCallId: 'draft-call', content: draft, choice: testModel };
  const reopened = { session, toolCallId: 'read-call', content: humanEdit, choice: testModel };
  const firstEvents = [start('view-call', 'view'), complete('view-call', false, 'denied'), start(first.toolCallId)];
  const resumedEvents = [complete(first.toolCallId, false, 'interrupted'), start(reopened.toolCallId), complete(reopened.toolCallId, true)];
  const evidence = { firstEvents, resumedEvents, first, reopened, session, draft, humanEdit };
  assert.doesNotThrow(() => verifySourcePause(evidence));
  firstEvents[1].data.success = true;
  assert.throws(() => verifySourcePause(evidence));
  firstEvents.splice(1, 1);
  assert.throws(() => verifySourcePause(evidence), /needs one observed denial/);
});
