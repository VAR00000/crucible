import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {LoopController,type RejectionSignals} from '../src/work/loop-controller.ts';

const cases: {name:string;limit?:number;prior?:number;signals?:RejectionSignals;narrowing?:boolean;action:string;rung:string}[]=[
  {name:'first rejection',action:'repair',rung:'repair'},
  {name:'second rejection',prior:1,action:'focused-repair',rung:'focused'},
  ...(['class-note','rebuttal','check-note'] as const).map(focus=>({
    name:focus,signals:{focus},action:'focused-repair',rung:'focused',
  })),
  {name:'default triage at three',prior:2,action:'triage',rung:'triaged'},
  {name:'configured triage at four',limit:6,prior:3,action:'triage',rung:'triaged'},
  {name:'repair after triage',prior:3,action:'focused-repair',rung:'triaged'},
  {name:'fifth rejection holds',prior:4,action:'owner-hold',rung:'owner-hold'},
  {name:'zero repair budget holds on the first rejection',limit:0,action:'owner-hold',rung:'owner-hold'},
  {name:'spent takes precedence over triage',limit:1,signals:{triage:'recurring'},action:'owner-hold',rung:'owner-hold'},
  {name:'a two-round limit has no automatic triage rejection',limit:2,action:'repair',rung:'repair'},
  ...(['recurring','after-ruling','undefined-term'] as const).map(triage=>({
    name:triage,signals:{triage},action:'triage',rung:'triaged',
  })),
  {name:'new defects trigger narrowing consideration',narrowing:true,action:'triage',rung:'triaged'},
  {name:'no second triage on a new signal',prior:3,signals:{triage:'after-ruling'},action:'focused-repair',rung:'triaged'},
  {name:'narrowing and a class signal use the same turn',narrowing:true,signals:{triage:'recurring'},action:'triage',rung:'triaged'},
  {name:'narrowing still uses an available turn at the limit',limit:1,narrowing:true,action:'triage',rung:'triaged'},
  {name:'narrowing after triage goes to the owner',prior:3,narrowing:true,action:'owner-hold',rung:'owner-hold'},
  {name:'narrowing after a re-check goes to the owner',prior:1,narrowing:true,signals:{recheck:true},action:'owner-hold',rung:'owner-hold'},
  ...(['contradiction','historical-only'] as const).map(owner=>({
    name:owner,signals:{owner,triage:'after-ruling' as const},action:'owner-hold',rung:'owner-hold',
  })),
];
for(const {name,limit=5,prior=0,signals={},narrowing,action,rung} of cases)test(name,()=>{
  const loop=new LoopController(limit);
  for(let n=0;n<prior;n++)loop.reject({});
  if(narrowing)loop.requestNarrowing(request);
  assert.equal(loop.reject(signals),action);
  assert.equal(loop.round,prior+1);
  assert.equal(loop.rung,rung);
});

test('a Developer ruling request uses the triage turn without charging a rejection',()=>{
  const loop=new LoopController(5);
  loop.reject({});
  assert.equal(loop.requestRuling(),'triage');
  assert.equal(loop.round,1);
  assert.equal(loop.requestRuling(),'owner-hold');
});

test('a direct owner request enters the hold rung and prevents repeat triage',()=>{
  const loop=new LoopController(5);
  assert.equal(loop.requestRuling(true),'owner-hold');
  assert.equal(loop.rung,'owner-hold');
  assert.equal(loop.requestRuling(),'owner-hold');
  assert.equal(loop.round,0);
});

test('check guidance focuses the repair without charging a Verifier rejection',()=>{
  const loop=new LoopController(5);
  loop.focus();
  assert.equal(loop.round,0);
  assert.equal(loop.rung,'focused');
  assert.equal(loop.reject({}),'focused-repair');
});

for(const reason of ['asks owner','unavailable'])test('triage '+reason+' enters the owner rung',()=>{
  const loop=new LoopController(5);
  loop.requestRuling();
  assert.equal(loop.unresolvedTriage(true),'owner-hold');
  assert.equal(loop.rung,'owner-hold');
});

test('a ticket without an owner ends at its rejection limit',()=>{
  const loop=new LoopController(5);
  for(let n=0;n<3;n++)loop.reject({});
  assert.equal(loop.unresolvedTriage(false),'focused-repair');
  assert.equal(loop.reject({}),'focused-repair');
  assert.equal(loop.reject({}),'owner-hold');
  loop.end();
  assert.equal(loop.rung,'ended');
});

test('revocation enters the owner rung and the deadline ends the loop',()=>{
  const loop=new LoopController(5);
  loop.requestRuling();
  loop.hold();
  assert.equal(loop.rung,'owner-hold');
  loop.end();
  assert.equal(loop.rung,'ended');
});

test('an owner answer grants two Developer attempts and skips triage even at the configured cap',()=>{
  const loop=new LoopController(1);
  assert.equal(loop.reject({}),'owner-hold');
  loop.answer();
  assert.equal(loop.round,0);
  assert.equal(loop.reject({triage:'undefined-term',focus:'class-note'}),'repair');
  assert.equal(loop.reject({triage:'recurring'}),'owner-hold');
  assert.equal(loop.round,2);
  loop.answer();
  assert.equal(loop.reject({}),'repair');
});

test('a brief amendment resets round and rung',()=>{
  const loop=new LoopController(5);
  loop.requestRuling();
  loop.reject({});
  loop.amend();
  assert.equal(loop.round,0);
  assert.equal(loop.rung,'repair');
  assert.equal(loop.reject({triage:'recurring'}),'triage');
});

const request={by:'developer' as const,acceptance:['Capture releases'],deferred:['Publish releases'],
  evidence:{rounds:1,findings:[{id:'F1',summary:'Publishing duplicates releases',acceptance:'Publish releases'}]}};

for(const {name,candidates,actions} of [
  {name:'same candidate',candidates:['a','a'],actions:['recheck','owner-hold']},
  {name:'changed candidate',candidates:['a','b','b'],actions:['recheck','recheck','owner-hold']},
])test(`environmental ladder on a ${name}`,()=>{
  const loop=new LoopController(5);
  assert.deepEqual(candidates.map(candidate=>loop.environmentalFailure(candidate)),actions);
  assert.equal(loop.round,0);
});

test('check triage is available once for each required check on the current candidate',()=>{
  const loop=new LoopController(5);
  assert.equal(loop.checkTriage('a','candidate:system'),true);
  assert.equal(loop.checkTriage('a','candidate:system'),false);
  assert.equal(loop.checkTriage('a','candidate:smoke'),true);
  assert.equal(loop.checkTriage('b','candidate:system'),true);
  assert.equal(loop.checkTriage('a','candidate:system'),false);
});

for(const disposition of [{kind:'applied'},{kind:'declined',reason:'Capture and publication must ship together.'},
  {kind:'shown-to-owner'}] as const)test(`pending narrowing is cleared by ${disposition.kind}`,()=>{
  const loop=new LoopController(5);
  loop.requestNarrowing(request);
  assert.equal(loop.requestRuling(),'triage');
  assert.equal(loop.reject({}),'owner-hold');
  loop.answer();
  loop.amend();
  assert.deepEqual(loop.pendingNarrowing,request);
  assert.equal(loop.requestRuling(),'owner-hold');
  assert.deepEqual(loop.disposeNarrowing(disposition),{request,...disposition});
  assert.equal(loop.pendingNarrowing,undefined);
});

test('only source rejections spend the budget; merges and check failures have their own bounds', () => {
  const budget = new LoopController(2);
  assert.equal(budget.recordRepair('check',false, 'a'), false, 'a check failure costs nothing');
  assert.equal(budget.recordRepair('check',false, 'a'), false, 'nor does an unchanged answer to it');
  assert.equal(budget.recordRepair('merge',false, 'm1', 'a'), false);
  assert.equal(budget.recordRepair('check',false, 'm1', 'm1'), false, 'the Runner merge is not a source change');
  assert.equal(budget.recordRepair('verifier',false, 'b'), false, 'a source change after a check failure is charged, then the rejection: 2 of 2');
  assert.equal(budget.recordRepair('verifier',false, 'c'), true);
  assert.deepEqual(budget.recordedRepairs, { verifier: 2, check: 3, merge: 1 });
});

test('an amendment restarts the merge limit and the round ceiling, not only the source budget', () => {
  const merges = new LoopController(2);
  assert.equal(merges.recordRepair('merge',false, 'a'), false);
  assert.equal(merges.recordRepair('merge',false, 'b'), false);
  merges.resetExecutionRepairs();
  assert.equal(merges.recordRepair('merge',false, 'c'), false, 'the merge limit counts under the current brief');
  assert.equal(merges.recordRepair('merge',false, 'd'), false);
  assert.equal(merges.recordRepair('merge',false, 'e'), true);
  const ceiling = new LoopController(1);
  for (let round = 0; round < 6; round++) assert.equal(ceiling.recordRepair('check',false, 'a'), false);
  ceiling.resetExecutionRepairs();
  assert.equal(ceiling.recordRepair('check',false, 'a'), false, 'the 3 x max + 3 ceiling restarts with the amended brief');
  for (let round = 0; round < 5; round++) ceiling.recordRepair('check',false, 'a');
  assert.equal(ceiling.recordRepair('check',false, 'a'), true, 'the ceiling still binds under one brief');
  assert.deepEqual(ceiling.recordedRepairs, { verifier: 0, check: 13, merge: 0 }, 'lifetime counts continue');
});

test('merge conflicts between two reviews charge no rejection, advance no rung and keep their own bound',()=>{
  // Review 1 rejected, two repairs ended in a merge conflict with the target, then review 2 rejected.
  const loop=new LoopController(5);
  assert.equal(loop.reject({}),'repair');
  loop.recordRepair('verifier',true,'c1');
  assert.equal(loop.recordRepair('merge',false,undefined,'c2'),false);
  assert.equal(loop.recordRepair('merge',false,undefined,'c3'),false);
  assert.deepEqual([loop.round,loop.rung],[1,'repair'],'a conflict is not a Verifier round');
  assert.equal(loop.reject({}),'focused-repair','the second review is the second rejection, not the fourth');
  loop.recordRepair('verifier',true,'c4');
  assert.equal(loop.round,2);
  assert.deepEqual(loop.recordedRepairs,{verifier:2,check:0,merge:2});
  const bounded=new LoopController(2);
  assert.deepEqual([1,2,3].map(()=>bounded.recordRepair('merge',false)),[false,false,true],'merge repairs stop after the repair limit');
  assert.deepEqual([bounded.round,bounded.rung],[0,'repair']);
});

test('gate failures and independent rejections share the same review allowance',()=>{
  const loop=new LoopController(5);
  loop.recordRepair('check',true,'first');
  assert.equal(loop.reject({}),'repair');
  loop.recordRepair('check',true,'second');
  assert.equal(loop.reject({}),'focused-repair');
  assert.equal(loop.rung,'focused');
  loop.recordRepair('check',true,'third');
  assert.equal(loop.reject({}),'triage');
  assert.equal(loop.rung,'triaged');
  loop.recordRepair('verifier',true);
  assert.equal(loop.reject({}),'focused-repair');
  loop.recordRepair('check',true,'fifth');
  assert.equal(loop.reject({}),'owner-hold');
  assert.equal(loop.round,5);
  assert.deepEqual(loop.recordedRepairs,{check:4,verifier:1,merge:0});
});
