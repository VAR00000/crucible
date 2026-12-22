import assert from 'node:assert/strict';
import {test} from 'node:test';
import {bindSourceMvpReview} from '../src/agents/copilot.ts';

const evidence='\n\nBefore returning the role\'s JSON result, complete its evidence array with the name and supplied revision of each method actually applied, and the observed action/result that substantiates that use. Report unexecuted guidance as supplied only. This provenance accompanies the behavioral and quality evidence; it cannot substitute for it.';

test('a captured verifier assignment binds its review contract without a legacy effect field',()=>{
 const task={role:'verifier',outcome:'Docs',acceptance:['old'],reviewBinding:{candidate:'a',base:'b',briefRevision:1,policyHash:''}};
 const input='Role text\n\nAssignment:\n'+JSON.stringify(task)+evidence;
 const binding={candidate:'c'.repeat(40),base:'d'.repeat(40),briefRevision:2,policyHash:'p'};
 const bound=bindSourceMvpReview(input,binding as never,['new']);
 const start=bound.indexOf('\n\nAssignment:\n')+'\n\nAssignment:\n'.length;
 const result=JSON.parse(bound.slice(start,bound.lastIndexOf(evidence)));
 assert.deepEqual(result.reviewBinding,binding);
 assert.deepEqual(result.acceptance,['new']);
 assert.equal(result.candidate,binding.candidate);
});
