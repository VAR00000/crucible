import assert from 'node:assert/strict';
import {test} from 'node:test';
import {unchangedDelivery} from '../experiments/temporal/invocation-workflow.ts';

test('an empty-diff assignment ends delivered at its base without a merge',()=>{
  const commit='a'.repeat(40);
  assert.deepEqual(unchangedDelivery(commit,'p'.repeat(64)),{status:'delivered',unchanged:true,commit,base:commit,policyHash:'p'.repeat(64)});
});
