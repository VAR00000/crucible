import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renewedInvocationId} from '../experiments/temporal/session-identity.ts';

// A repair round starts a fresh worker session: Claude and native Copilot sessions are named by a UUID,
// so a renewed Claude Developer or Verifier must get one too (a suffixed id is refused at launch).
test('repair renewal gives Claude and native Copilot workers a fresh session UUID and keeps process ids readable',()=>{
  const uuid='11111111-2222-4333-8444-555555555555',fresh=()=>uuid;
  assert.equal(renewedInvocationId({id:uuid.replace(/1/g,'9'),backend:{cli:'claude',model:'sonnet',reasoning:'medium'}},'-repair-1',fresh),uuid);
  assert.equal(renewedInvocationId({id:'a',nativeCopilot:true},'-repair-1',fresh),uuid);
  assert.equal(renewedInvocationId({id:'author'},'-repair-1',fresh),'author-repair-1');
});
