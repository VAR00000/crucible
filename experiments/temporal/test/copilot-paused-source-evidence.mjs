import assert from 'node:assert/strict';
import { testModel } from '../../../test/live/model-policy.ts';

export function verifySourcePause({ firstEvents, resumedEvents, first, reopened, session, draft, humanEdit }) {
  for (const [events, receipt, expected] of [[firstEvents, first, draft], [resumedEvents, reopened, humanEdit]]) {
    assert.equal(receipt.session, session);
    assert.equal(receipt.content, expected);
    assert.deepEqual({ modelId: receipt.choice.modelId, reasoningEffort: receipt.choice.reasoningEffort }, testModel);
    const starts = events.filter(event => event.type === 'tool.execution_start');
    const scoped = starts.filter(event => event.data?.toolCallId === receipt.toolCallId);
    assert.equal(scoped.length, 1, 'Each prompt has one scoped source tool call');
    const [call] = scoped;
    assert.equal(call.agentId, undefined);
    assert.match(call.data?.toolName, /(?:^|[._-])factory_pause_source$/);
    for (const rejected of starts.filter(event => event !== call)) {
      assert.equal(rejected.agentId, undefined);
      const result = events.filter(event => event.type === 'tool.execution_complete' && !event.agentId &&
        event.data?.toolCallId === rejected.data?.toolCallId);
      assert.equal(result.length, 1, 'An out-of-scope tool request needs one observed denial');
      assert.equal(result[0].data?.success, false);
      assert.equal(result[0].data?.error?.code, 'denied');
    }
  }
  assert.notEqual(first.toolCallId, reopened.toolCallId);
  assert.ok(resumedEvents.some(event => event.type === 'tool.execution_complete' && !event.agentId &&
    event.data?.toolCallId === first.toolCallId && event.data.success === false && event.data.error?.code === 'interrupted'),
    'The reopened provider reconciled the interrupted draft call');
  assert.ok(resumedEvents.some(event => event.type === 'tool.execution_complete' && !event.agentId &&
    event.data?.toolCallId === reopened.toolCallId && event.data.success === true), 'Native author observed the current worktree read');
}
