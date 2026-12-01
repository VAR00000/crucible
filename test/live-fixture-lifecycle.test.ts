import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fixtureMayStop} from './live/fixture-lifecycle.ts';

test('an owner awaiting contributions keeps its fixture running until collection advances',()=>{
 assert.equal(fixtureMayStop({phase:'Waiting',waitingFor:'contributions'},1),false);
 assert.equal(fixtureMayStop({phase:'Waiting',waitingFor:'contributions'},0),false);
});

test('finished and externally waiting fixtures settle only after all owned invocations stop',()=>{
 for(const phase of ['Delivered','Completed','Paused','Cancelled','Waiting'] as const){
  assert.equal(fixtureMayStop({phase},1),false);
  assert.equal(fixtureMayStop({phase},0),true);
 }
 assert.equal(fixtureMayStop({phase:'Working'},0),false);
});

test('a retained pause with an acknowledged amendment waits for its pending resume control',()=>{
 assert.equal(fixtureMayStop({phase:'Paused',control:{kind:'amend',outcome:'Implement corrected +3 contract',
  acceptance:['Corrected behavior independently verified'],execution:'resume'}},0),false);
 assert.equal(fixtureMayStop({phase:'Paused',control:{kind:'resume'}},0),false);
 assert.equal(fixtureMayStop({phase:'Paused'},0),true);
});
