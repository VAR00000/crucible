import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {classRepairInstruction,lessonInstruction} from '../src/checks/findings-ledger.ts';
import {eligibleNarrowing,LoopController,nextLoopAction,submissionRejection,type LoopAction} from '../src/work/loop-controller.ts';

type Inputs=Parameters<typeof nextLoopAction>[0];

const hold={kind:'replan' as const,reason:'The Developer requests a ruling'};
const outcome={stage:'outcome' as const,answerableStops:true};
const repairable={needsRepair:true,hasRepairContext:true};
const ledger={stage:'ledger' as const,hasReview:true,
  recorded:{historicalOnly:false,rulings:false}};
const recurring={class:'boundary: parser',count:2};
const contradiction={decision:'D1',cites:'Read both fields',finding:'Only one field was read'};
const narrowing={rounds:2,findings:[]};
const repair={stage:'execution-repair' as const,exhausted:true,hasReview:true};

const verifier={stage:'verifier' as const,rung:'repair' as const,rejection:1,limit:5,signals:{},pendingNarrowing:false};
const rows:[string,Inputs,LoopAction['kind']][]=[
  ['first Verifier rejection requests a repair',verifier,'repair'],
  ['second Verifier rejection focuses the repair',{...verifier,rejection:2},'focused-repair'],
  ['Verifier rejection at the triage rung requests a ruling',{...verifier,rejection:3},'triage'],
  ['Verifier rejection at the limit waits for the owner',{...verifier,rejection:5},'owner-hold'],
  ['attempt hold goes to triage',{stage:'attempt-hold',hold,hasReview:true},'triage-attempt-hold'],
  ['attempt hold goes to the contribution lead',{stage:'attempt-hold',hold,hasReview:true,sourceContribution:true},'nested-attempt-hold'],
  ['attempt hold requires both reviews',{stage:'attempt-hold',hold,hasReview:false},'assess-outcome'],
  ['empty attempt hold falls through',{stage:'attempt-hold',hasReview:true},'assess-outcome'],
  ['an amended check hold stops before repair',{...outcome,...repairable,checkHoldAmended:true},'hold-blocked'],
  ['reviewed check with an owner recheck stops even when reopened triage applies',
    {...outcome,...repairable,checkHoldAmended:true,sourceRejected:true,reviewedCheckFailed:true,ownerRecheck:true},'hold-blocked'],
  ['reviewed unavailable check stops',{...outcome,status:'unavailable',reviewedCheckFailed:true},'hold-blocked'],
  ['unavailable outcome with a resume condition stops',{...outcome,status:'unavailable',resumeCondition:'Amend'},'hold-blocked'],
  ['guard denial bypasses the blocked stop',{...outcome,guardDenied:true,status:'unavailable',resumeCondition:'Amend'},'return-outcome'],
  ['unconfirmed Verifier stop bypasses the blocked stop',
    {...outcome,unconfirmedVerifierStop:true,status:'unavailable',resumeCondition:'Amend'},'return-outcome'],
  ['verified delivery bypasses the reopened stop',{...outcome,verifiedDelivery:true,checkHoldAmended:true,status:'passed'},'return-outcome'],
  ['pass returns the outcome',{...outcome,status:'passed'},'return-outcome'],
  ['plain unavailable returns the outcome',{...outcome,status:'unavailable'},'return-outcome'],
  ['rejection outside the repair scope returns the outcome',{...outcome,status:'rejected'},'return-outcome'],
  ['check failure or rebuttal rejection enters repair',{...outcome,...repairable,status:'rejected'},'charge-repair'],
  ['a reviewed check failure without an owner recheck enters repair',{...outcome,...repairable,reviewedCheckFailed:true},'charge-repair'],
  ['an owner recheck without a reviewed check failure enters repair',{...outcome,...repairable,ownerRecheck:true},'charge-repair'],
  ['an unavailable outcome that the Developer can repair enters repair',
    {...outcome,...repairable,status:'unavailable',resumeCondition:'Amend'},'charge-repair'],
  ['a rejection outside the repair scope does not wait for its resume condition',{...outcome,status:'rejected',resumeCondition:'Amend'},'return-outcome'],
  ['a repair without its context returns the outcome',{...outcome,needsRepair:true},'return-outcome'],
  ['context without a needed repair returns the outcome',{...outcome,hasRepairContext:true},'return-outcome'],
  ['reopened Verifier rejection enters repair with triage enabled',
    {...outcome,...repairable,checkHoldAmended:true,sourceRejected:true},'charge-repair'],
  ['contradiction wins over historical evidence',
    {...ledger,contradictionEnabled:true,recorded:{...ledger.recorded,contradicted:contradiction,historicalOnly:true}},'contradiction'],
  ['disabled contradiction falls through to historical evidence',
    {...ledger,recorded:{...ledger.recorded,contradicted:contradiction,historicalOnly:true}},'historical-only'],
  ['after-ruling wins over contradiction',
    {...ledger,contradictionEnabled:true,recorded:{...ledger.recorded,contradicted:contradiction,
      triage:{kind:'after-ruling',class:recurring.class,reason:'The failure returned'}}},'after-ruling'],
  ['historical evidence wins over classified rejection',
    {...ledger,recorded:{...ledger.recorded,historicalOnly:true,
      triage:{kind:'undefined-term',class:recurring.class,reason:'The term is undefined'}}},'historical-only'],
  ['an undefined term goes to triage',
    {...ledger,recorded:{...ledger.recorded,triage:{kind:'undefined-term',class:recurring.class,reason:'The term is undefined'}}},'undefined-term'],
  ['classified recurrence goes to triage',
    {...ledger,recorded:{...ledger.recorded,recurring,triage:{kind:'recurring',class:recurring.class,reason:'Repeated finding'}}},'recurring'],
  ['ledger hold without a review falls through',{...ledger,hasReview:false,recorded:{...ledger.recorded,historicalOnly:true}},'continue-repair'],
  ['spent budget with a ticket review looks for a repeated check',repair,'assess-spent-check'],
  ['spent contribution budget stops',{...repair,sourceContribution:true},'stop-spent'],
  ['spent budget without current review stops',{...repair,hasReview:false},'stop-spent'],
  ['remaining budget renews for repair',{...repair,exhausted:false},'repair'],
  ['repeated check wins over spent-budget triage',{stage:'spent-check',repeated:true},'hold-repeated-check'],
  ['spent budget falls through to triage',{stage:'spent-check',repeated:false},'triage-spent'],
  ['applied triage wins over the answerable hold',{stage:'spent-settlement',applied:true,answerableStops:true,settled:true},'applied'],
  ['answerable spent budget wins over the ordinary owner hold',
    {stage:'spent-settlement',answerableStops:true,settled:true},'hold-spent-blocked'],
  ['answerable spent budget holds even without settlement',{stage:'spent-settlement',answerableStops:true},'hold-spent-blocked'],
  ['spent triage question goes to the owner',{stage:'spent-settlement',settled:true},'hold-spent-owner'],
  ['spent budget without settlement or answerable stops ends',{stage:'spent-settlement'},'stop-spent'],
];

for(const [name,inputs,kind] of rows)test(name,()=>assert.equal(nextLoopAction(inputs).kind,kind));

test('the decision table covers every action',()=>{
  const expected={
    'triage-attempt-hold':true,'nested-attempt-hold':true,'assess-outcome':true,'hold-blocked':true,
    'charge-repair':true,'return-outcome':true,'contradiction':true,'historical-only':true,'after-ruling':true,
    'undefined-term':true,'recurring':true,'continue-repair':true,'repair':true,'focused-repair':true,'triage':true,
    'owner-hold':true,'assess-spent-check':true,'stop-spent':true,'hold-repeated-check':true,'triage-spent':true,
    'applied':true,'hold-spent-blocked':true,'hold-spent-owner':true,
  } satisfies Record<LoopAction['kind'],true>;
  assert.deepEqual(new Set(rows.map(([,inputs])=>nextLoopAction(inputs).kind)),new Set(Object.keys(expected)));
});

test('narrowing needs evidence and configured rounds, and an explicit request can bring it forward',()=>{
  assert.equal(eligibleNarrowing(narrowing,2,false,false),narrowing);
  assert.equal(eligibleNarrowing(narrowing,3,false,false),undefined);
  assert.equal(eligibleNarrowing(narrowing,3,false,true),narrowing);
  assert.equal(eligibleNarrowing(narrowing,2,true,true),undefined);
  assert.equal(eligibleNarrowing(narrowing,undefined,false,true),undefined);
  assert.equal(eligibleNarrowing(undefined,2,false,true),undefined);
});

test('second recurrence adds class guidance before the lesson fallback',()=>{
  assert.deepEqual(nextLoopAction({...ledger,recorded:{...ledger.recorded,recurring,rulings:true}}),
    {kind:'continue-repair',classNote:classRepairInstruction(recurring)+lessonInstruction});
});
test('prior rulings alone add only the lesson',()=>{
  assert.deepEqual(nextLoopAction({...ledger,recorded:{...ledger.recorded,rulings:true}}),
    {kind:'continue-repair',classNote:lessonInstruction});
});
test('a check-hold amendment is consumed by a hold, verified delivery, or recorded source rejection',()=>{
  assert.deepEqual(nextLoopAction({...outcome,checkHoldAmended:true,verifiedDelivery:true}),
    {kind:'return-outcome',clearCheckAmendment:true});
  assert.deepEqual(nextLoopAction({...outcome,...repairable,checkHoldAmended:true,sourceRejected:true}),
    {kind:'charge-repair',clearCheckAmendment:true,holdAfterRecording:true});
  assert.deepEqual(nextLoopAction({...outcome,...repairable,checkHoldAmended:true}),
    {kind:'hold-blocked',clearCheckAmendment:true});
  assert.deepEqual(nextLoopAction({...outcome,checkHoldAmended:true,guardDenied:true}),
    {kind:'return-outcome',clearCheckAmendment:false});
});
test('after-ruling triage retains its contradiction and contribution ledger',()=>{
  const reason='The failure returned',className=recurring.class;
  assert.deepEqual(nextLoopAction({...ledger,contributionLedger:{version:1,entries:[]},
    recorded:{...ledger.recorded,contradicted:contradiction,triage:{kind:'after-ruling',class:className,reason}}}),
    {kind:'after-ruling',hold:{kind:'replan',cause:{kind:'ruling-did-not-hold'},reason,class:className,afterRuling:true,contradiction,ledger:'{"omitted":0,"entries":[]}'}});
});
test('a repair after an amended check hold goes on to the owner only when all four conditions hold',()=>{
  const all={...outcome,...repairable,checkHoldAmended:true,sourceRejected:true};
  const next=(change:object)=>nextLoopAction({...all,...change});
  assert.deepEqual(next({answerableStops:false}),{kind:'charge-repair',clearCheckAmendment:false,holdAfterRecording:false});
  assert.deepEqual(next({checkHoldAmended:false}),{kind:'charge-repair',clearCheckAmendment:false,holdAfterRecording:false});
  assert.deepEqual(next({needsRepair:false}),{kind:'hold-blocked',clearCheckAmendment:true});
});
test('the owner is told why the ledger stops the loop',()=>{
  const reason='The failure returned',className=recurring.class;
  const stop=(recorded:object)=>nextLoopAction({...ledger,recorded:{...ledger.recorded,...recorded}});
  assert.deepEqual(stop({historicalOnly:true,decision:'The run is gone',unprovable:'Old run'}),
    {kind:'historical-only',hold:{kind:'decision',reason:'The run is gone',cause:{kind:'evidence-lost',finding:'Old run'}}});
  assert.deepEqual(stop({recurring:{class:className,count:3},triage:{kind:'recurring',class:className,reason}}),
    {kind:'recurring',hold:{kind:'replan',reason,class:className,cause:{kind:'repeated-finding',rounds:3}}});
  const unclear={term:'price',inputClass:'an empty list'};
  assert.deepEqual(stop({triage:{kind:'undefined-term',class:className,reason,undefinedTerm:unclear}}),
    {kind:'undefined-term',hold:{kind:'replan',reason,class:className,cause:{kind:'undefined-term',...unclear}}});
});
test('only a rejection from the Developer directory with nothing behind it counts as sent back before review',()=>{
  const sent={status:'rejected',directory:'/state/runs/developer-2'};
  for(const directory of ['/state/runs/developer','/state/runs/developer-2/','C:\\state\\runs\\developer-2'])
    assert.equal(submissionRejection({...sent,directory}),true,directory);
  for(const other of [undefined,{},{...sent,status:'passed'},{...sent,directory:undefined},{...sent,directory:'/state/developer-2/verifier'},
    {...sent,directory:'/state/runs/developers'},{...sent,checkFailure:{}},{...sent,gateRejected:true},{...sent,reconciliation:{}}])
    assert.equal(submissionRejection(other),false,JSON.stringify(other));
});
test('a check hold and its amendment start closed, and each opens and closes by itself',()=>{
  const loop=new LoopController(5),state=()=>[loop.waitingOnCheck,loop.checkHoldAmended];
  assert.deepEqual(state(),[false,false]);
  loop.beginCheckHold();assert.deepEqual(state(),[true,false]);
  loop.markCheckHoldAmended();assert.deepEqual(state(),[true,true]);
  loop.endCheckHold();assert.deepEqual(state(),[false,true]);
  loop.clearCheckHoldAmendment();assert.deepEqual(state(),[false,false]);
});
test('an environmental recheck belongs to its own candidate, and triage turns count up from one',()=>{
  const loop=new LoopController(5);
  loop.environmentalFailure('a');
  assert.deepEqual([loop.hasEnvironmentalRecheck('a'),loop.hasEnvironmentalRecheck('b')],[true,false]);
  assert.deepEqual([loop.nextTriageSequence(),loop.nextTriageSequence()],[1,2]);
});
test('a rejection that the review ladder handles never spends the execution repairs',()=>{
  const loop=new LoopController(1);
  for(let round=0;round<20;round++)assert.equal(loop.recordRepair('verifier',true,'c'+round),false);
  assert.equal(loop.recordRepair('verifier',false,'d'),false);
  assert.equal(loop.recordRepair('verifier',false,'e'),true);
});
