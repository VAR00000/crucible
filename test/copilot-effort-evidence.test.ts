import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertNoCopilotModelWork} from './live/copilot-effort-evidence.ts';

test('native blocked-prompt idle acknowledgments do not imply model execution',()=>{
 assert.doesNotThrow(()=>assertNoCopilotModelWork([
  {type:'session.start'},{type:'session.warning',data:{warningType:'policy_blocked'}},
  {type:'assistant.idle',data:{}},{type:'session.idle',data:{}},
 ]));
});

for(const type of ['assistant.turn_start','assistant.message','assistant.usage','tool.execution_start','tool.execution_complete','subagent.started','user.message'])
 test(`metadata audit rejects actual work: ${type}`,()=>assert.throws(()=>assertNoCopilotModelWork([{type}]),/execution/));

test('idle metadata cannot conceal content or descendant execution',()=>{
 assert.throws(()=>assertNoCopilotModelWork([{type:'assistant.idle',data:{content:'unexpected'}}]));
 assert.throws(()=>assertNoCopilotModelWork([{type:'assistant.idle',agentId:'child',data:{}}]));
});
