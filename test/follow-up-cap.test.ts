import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {capFollowUps,FOLLOW_UP_CAP} from '../src/checks/findings-ledger.ts';
import {verdictView} from '../src/dashboard/dashboard-model.ts';

test('capFollowUps keeps the first five distinct notes and counts the rest',()=>{
  assert.deepEqual(capFollowUps(['a','a',' b ','c','d','e','f','g']),{followUps:['a','b','c','d','e'],dropped:2});
  assert.deepEqual(capFollowUps(['a']),{followUps:['a'],dropped:0});
  assert.equal(FOLLOW_UP_CAP,5);
});

test('the dashboard shows at most five follow-ups and the count of the rest',()=>{
  const view=verdictView({pass:true,summary:'ok',followUps:Array.from({length:9},(_,index)=>'note '+(index+1))});
  assert.equal(view?.followUps.length,5);
  assert.equal(view?.droppedFollowUps,4);
  assert.equal(verdictView({pass:true,summary:'ok',followUps:['one']})?.droppedFollowUps,undefined);
});

test('mvpReview FOLLOW-UP entries count toward the dashboard cap',()=>{
  const view=verdictView({pass:true,summary:'ok',followUps:['a','b','c'],mvpReview:{findings:Array.from({length:4},(_,index)=>({classification:'FOLLOW-UP',summary:'idea '+(index+1)}))}});
  assert.equal(view?.followUps.length,5);
  assert.equal(view?.droppedFollowUps,2);
});
