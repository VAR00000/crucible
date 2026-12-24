import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProject } from '../src/project/project.ts';
import {combineFirstPasses} from '../src/temporal/ticket-decisions.ts';

// The signed verdict stays byte-identical to what the Verifier wrote; a missing second opinion is reported beside it.
test('an unavailable extra pass leaves the passing verdict untouched and is reported beside it', () => {
  const verdict = { candidate: 'c', base: 'b', pass: true, status: 'passed' as const, findings: [], evidence: ['read the diff'], directory: 'v' };
  const combined = combineFirstPasses(verdict, [undefined]);
  assert.deepEqual(combined.verification, verdict);
  assert.equal(combined.secondOpinion, 'Second opinion unavailable: 1 of 1 extra first-review pass failed twice.');
  const rejected = { ...verdict, pass: false, status: 'rejected' as const, findings: ['x'], ledger: [{ finding: 1, class: 'criterion: x' }] };
  const unioned = combineFirstPasses(verdict, [rejected, undefined]);
  assert.equal(unioned.verification.status, 'rejected');
  assert.match(unioned.secondOpinion!, /1 of 2 extra first-review passes/);
});

test('a passing second opinion adds its case notes beside the unchanged primary verdict',()=>{
  const primary={candidate:'c',base:'b',pass:true,status:'passed' as const,findings:[],evidence:[],directory:'first',followUps:['first note']};
  const extra={...primary,directory:'second',followUps:['first note','second note']};
  const combined=combineFirstPasses(primary,[extra]);
  assert.equal(combined.verification,primary);
  assert.deepEqual(combined.followUps,['first note','second note']);
  const rejected={...extra,pass:false,status:'rejected' as const,findings:['Acceptance failed']};
  assert.deepEqual(new Set(combineFirstPasses(primary,[rejected]).followUps),new Set(['first note','second note']),'a rejection keeps the notes of both (#1146)');
});

test('a first review needs its configured Verifiers unless partial reviews are allowed',()=>{
  const primary={candidate:'c',base:'b',pass:true,status:'passed' as const,findings:[],evidence:[],directory:'first'};
  const missing={reason:'Exit code 7'};
  const blocked=combineFirstPasses(primary,[missing],{allowPartial:false});
  assert.equal(blocked.verification.status,'unavailable');
  assert.equal(blocked.verification.pass,false);
  assert.match(blocked.verification.findings[0]!,/1 of 2 Verifiers completed.*Exit code 7/);
  const allowed=combineFirstPasses(primary,[missing],{allowPartial:true});
  assert.equal(allowed.verification,primary);
  assert.equal(allowed.secondOpinion,blocked.secondOpinion);
  const rejected={...primary,pass:false,status:'rejected' as const,findings:['Acceptance failed']};
  const mixed=combineFirstPasses(primary,[rejected,missing],{allowPartial:true});
  assert.equal(mixed.verification,rejected);
  assert.match(mixed.secondOpinion!,/2 of 3 Verifiers completed/);
});

test('project config accepts only a boolean partial Verifier setting',()=>{
  const file=join(tmpdir(),'crucible-review-config-fixture','crucible.json');
  const load=(review:unknown)=>loadProject(file,JSON.stringify({id:'review-fixture',repo:'.',target:'main',checks:[],bootstrap:true,review}));
  assert.deepEqual(load({firstPassVerifiers:2}).review,{firstPassVerifiers:2});
  assert.deepEqual(load({firstPassVerifiers:2,allowPartialVerifiers:false}).review,{firstPassVerifiers:2,allowPartialVerifiers:false});
  assert.deepEqual(load({allowPartialVerifiers:true}).review,{allowPartialVerifiers:true});
  for(const allowPartialVerifiers of ['true',1,null,{}])
    assert.throws(()=>load({firstPassVerifiers:2,allowPartialVerifiers}),/review\.allowPartialVerifiers must be a boolean/);
});
