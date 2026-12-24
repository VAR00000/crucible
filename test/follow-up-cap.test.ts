import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {capFollowUps,FOLLOW_UP_CAP,wrongResults} from '../src/checks/findings-ledger.ts';
import {verdictView} from '../src/dashboard/dashboard-model.ts';
import {collectReviewNotes} from '../src/temporal/ticket-decisions.ts';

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

test('only a noted wrong result leaves the verdict, while the dashboard shows every note (#1146)',()=>{
  const followUps=[{kind:'wrong-result',note:' lcm(0, NaN) returns 0 '},{kind:'test-gap',note:'Test one row'},{kind:'idea',summary:'Rename it'},{note:'Kind left out'},{kind:'wrong result',summary:'Kind misspelt'},
    {kind:'wrong-result'},null];
  assert.deepEqual(wrongResults({followUps}),['lcm(0, NaN) returns 0','Kind left out','Kind misspelt'],'only a known minor kind keeps a note back');
  assert.deepEqual(wrongResults({followUps:['An older note']}),['An older note']);
  assert.deepEqual(verdictView({pass:true,summary:'ok',followUps})?.followUps,['lcm(0, NaN) returns 0','Test one row','Rename it','Kind left out','Kind misspelt']);
  const mvpReview={findings:[{classification:'BLOCKER',summary:'Refused'},{classification:'FOLLOW-UP',kind:'wrong-result',summary:'Wrong total'},
    {classification:'FOLLOW-UP',summary:'Rename it'},{classification:'SPECULATIVE',kind:'wrong-result',summary:'Maybe slow'}]};
  assert.deepEqual(wrongResults({mvpReview}),['Wrong total']);
  assert.deepEqual(wrongResults({followUps:[{kind:'idea',note:'Rename it'}],mvpReview}),['Wrong total']);
  assert.deepEqual(wrongResults({followUps:[{kind:'wrong-result',note:'A wrong total'}],mvpReview}),['A wrong total'],'the plain list wins over its copy in other words');
  assert.deepEqual(wrongResults({}),[]);
});

test('a ticket keeps the notes of every review once and says which ones the last review did not repeat (#1146)',()=>{
  const notes=new Set<string>(),earlier=' (From an earlier review; the last one did not repeat it.)';
  assert.deepEqual(collectReviewNotes(notes,['a','b']),['a','b']);
  assert.deepEqual(collectReviewNotes(notes,['b','c']),['b','c','a'+earlier]);
  assert.deepEqual(collectReviewNotes(notes),['a'+earlier,'b'+earlier,'c'+earlier],'a silent pass settles nothing');
  // A final review repeats what it was given, word for word.
  assert.deepEqual(collectReviewNotes(notes,wrongResults({followUps:[{kind:'wrong-result',note:'a'+earlier}]})),['a','b'+earlier,'c'+earlier]);
});
