import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {LoopController,type RejectionSignals} from '../src/loop-controller.ts';

const cases: {name:string;limit?:number;prior?:number;signals?:RejectionSignals;action:string;rung:string}[]=[
  {name:'first rejection',action:'repair',rung:'repair'},
  {name:'second rejection',prior:1,action:'focused-repair',rung:'focused'},
  ...(['class-note','rebuttal','check-note'] as const).map(focus=>({
    name:focus,signals:{focus},action:'focused-repair',rung:'focused',
  })),
  {name:'default triage at three',prior:2,action:'triage',rung:'triaged'},
  {name:'configured triage at four',limit:6,prior:3,action:'triage',rung:'triaged'},
  {name:'repair after triage',prior:3,action:'focused-repair',rung:'triaged'},
  {name:'fifth rejection holds',prior:4,action:'owner-hold',rung:'owner-hold'},
  {name:'spent takes precedence over triage',limit:1,signals:{triage:'recurring'},action:'owner-hold',rung:'owner-hold'},
  {name:'a two-round limit has no automatic triage rejection',limit:2,action:'repair',rung:'repair'},
  ...(['recurring','after-ruling','undefined-term'] as const).map(triage=>({
    name:triage,signals:{triage},action:'triage',rung:'triaged',
  })),
  {name:'new defects trigger narrowing consideration',signals:{narrowing:true},action:'triage',rung:'triaged'},
  {name:'no second triage on a new signal',prior:3,signals:{triage:'after-ruling'},action:'focused-repair',rung:'triaged'},
  {name:'narrowing and a class signal use the same turn',signals:{narrowing:true,triage:'recurring'},action:'triage',rung:'triaged'},
  {name:'narrowing still uses an available turn at the limit',limit:1,signals:{narrowing:true},action:'triage',rung:'triaged'},
  {name:'narrowing after triage goes to the owner',prior:3,signals:{narrowing:true},action:'owner-hold',rung:'owner-hold'},
  ...(['contradiction','historical-only'] as const).map(owner=>({
    name:owner,signals:{owner,triage:'after-ruling' as const},action:'owner-hold',rung:'owner-hold',
  })),
];
for(const {name,limit=5,prior=0,signals={},action,rung} of cases)test(name,()=>{
  const loop=new LoopController(limit);
  for(let n=0;n<prior;n++)loop.reject({});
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
