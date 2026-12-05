import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {classRepairInstruction,lessonInstruction} from '../src/findings-ledger.ts';
import {classifyLoopAction,nextLoopAction,type LoopAction} from '../src/temporal/loop-action.ts';

type Inputs=Parameters<typeof nextLoopAction>[0];

const hold={kind:'replan' as const,reason:'The Developer requests a ruling'};
const outcome={stage:'outcome' as const,answerableStops:true};
const repairable={needsRepair:true,hasRepairContext:true};
const ledger={stage:'ledger' as const,hasReview:true,boundedTriage:true,
  recorded:{historicalOnly:false,rulings:false}};
const recurring={class:'boundary: parser',count:2};
const contradiction={decision:'D1',cites:'Read both fields',finding:'Only one field was read'};
const narrowing={rounds:2,findings:[]};
const repair={stage:'repair' as const,exhausted:true,hasReview:true};

const rows:[string,Inputs,LoopAction['kind']][]=[
  ['attempt hold goes to triage',{stage:'attempt-hold',hold,hasReview:true},'triage-attempt-hold'],
  ['attempt hold goes to the contribution lead',{stage:'attempt-hold',hold,hasReview:true,sourceContribution:true},'nested-attempt-hold'],
  ['attempt hold requires both reviews',{stage:'attempt-hold',hold,hasReview:false},'assess-outcome'],
  ['empty attempt hold falls through',{stage:'attempt-hold',hasReview:true},'assess-outcome'],
  ['reopened round stops before repair',{...outcome,...repairable,reopenedRound:true},'hold-blocked'],
  ['reviewed check with an owner recheck stops even when reopened triage applies',
    {...outcome,...repairable,reopenedRound:true,triageReopened:true,reviewedCheckFailed:true,ownerRecheck:true},'hold-blocked'],
  ['reviewed unavailable check stops',{...outcome,status:'unavailable',reviewedCheckFailed:true},'hold-blocked'],
  ['unavailable outcome with a resume condition stops',{...outcome,status:'unavailable',resumeCondition:'Amend'},'hold-blocked'],
  ['guard denial bypasses the blocked stop',{...outcome,guardDenied:true,status:'unavailable',resumeCondition:'Amend'},'return-outcome'],
  ['unconfirmed Verifier stop bypasses the blocked stop',
    {...outcome,unconfirmedVerifierStop:true,status:'unavailable',resumeCondition:'Amend'},'return-outcome'],
  ['verified delivery bypasses the reopened stop',{...outcome,verifiedDelivery:true,reopenedRound:true,status:'passed'},'return-outcome'],
  ['pass returns the outcome',{...outcome,status:'passed'},'return-outcome'],
  ['plain unavailable returns the outcome',{...outcome,status:'unavailable'},'return-outcome'],
  ['rejection outside the repair scope returns the outcome',{...outcome,status:'rejected'},'return-outcome'],
  ['check failure or rebuttal rejection enters repair',{...outcome,...repairable,status:'rejected'},'charge-repair'],
  ['reopened Verifier rejection enters repair with triage enabled',
    {...outcome,...repairable,reopenedRound:true,triageReopened:true},'charge-repair'],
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
  ['undefined term wins over narrowing',
    {...ledger,narrowingRounds:2,recorded:{...ledger.recorded,narrowing,
      triage:{kind:'undefined-term',class:recurring.class,reason:'The term is undefined'}}},'undefined-term'],
  ['classified recurrence goes to triage',
    {...ledger,recorded:{...ledger.recorded,triage:{kind:'recurring',class:recurring.class,reason:'Repeated finding'}}},'recurring'],
  ['legacy third recurrence wins over narrowing',
    {...ledger,boundedTriage:false,narrowingRounds:2,recorded:{...ledger.recorded,narrowing,recurring:{...recurring,count:3}}},'legacy-recurring'],
  ['narrowing triggers at its threshold',{...ledger,narrowingRounds:2,recorded:{...ledger.recorded,narrowing}},'consider-narrowing'],
  ['explicit narrowing request bypasses threshold and prior consideration',
    {...ledger,narrowingRounds:3,consideredNarrowing:true,narrowingRequested:true,recorded:{...ledger.recorded,narrowing}},'consider-narrowing'],
  ['already narrowed suppresses even an explicit request',
    {...ledger,narrowed:true,narrowingRounds:2,narrowingRequested:true,recorded:{...ledger.recorded,narrowing}},'continue-repair'],
  ['previous consideration suppresses automatic narrowing',
    {...ledger,consideredNarrowing:true,narrowingRounds:2,recorded:{...ledger.recorded,narrowing}},'continue-repair'],
  ['narrowing request still requires configured rounds and evidence',
    {...ledger,narrowingRequested:true,recorded:{...ledger.recorded,narrowing}},'continue-repair'],
  ['applied narrowing cancels the round',{stage:'narrowing-settlement',applied:true,asksOwner:false},'applied'],
  ['narrowing question goes to the owner',{stage:'narrowing-settlement',applied:false,asksOwner:true},'hold-narrowing'],
  ['narrowing without an owner question resumes the ladder',{stage:'narrowing-settlement',applied:false,asksOwner:false},'resume-after-narrowing'],
  ['ledger hold without a review falls through',{...ledger,hasReview:false,recorded:{...ledger.recorded,historicalOnly:true}},'continue-repair'],
  ['reopened hold wins over spent budget',{...repair,triageReopened:true},'hold-reopened'],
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

test('every loop action has a marker-true classification',()=>{
  const expected={
    controller:['triage-attempt-hold','contradiction','historical-only','after-ruling','undefined-term','recurring','legacy-recurring',
      'continue-repair','repair','stop-spent','triage-spent','hold-spent-blocked','hold-spent-owner',
      'consider-narrowing','hold-narrowing','resume-after-narrowing','nested-attempt-hold','assess-outcome','hold-blocked',
      'applied','hold-reopened','assess-spent-check','hold-repeated-check'],
    outside:['charge-repair','return-outcome'],
  } as const;
  const covered=new Set<LoopAction['kind']>();
  for(const classification of ['controller','outside'] as const){
    for(const kind of expected[classification]){
      assert.equal(classifyLoopAction(kind),classification,kind);
      assert.equal(covered.has(kind),false,kind);
      covered.add(kind);
    }
  }
  assert.deepEqual(covered,new Set(rows.map(([,inputs])=>nextLoopAction(inputs).kind)));
});

test('second recurrence adds class guidance before the lesson fallback',()=>{
  assert.deepEqual(nextLoopAction({...ledger,recorded:{...ledger.recorded,recurring,rulings:true}}),
    {kind:'continue-repair',classNote:classRepairInstruction(recurring)+lessonInstruction});
});
test('prior rulings alone add only the lesson',()=>{
  assert.deepEqual(nextLoopAction({...ledger,recorded:{...ledger.recorded,rulings:true}}),
    {kind:'continue-repair',classNote:lessonInstruction});
});
test('only blocked, delivered or triaged reopened outcomes clear the reopened round',()=>{
  assert.deepEqual(nextLoopAction({...outcome,reopenedRound:true,verifiedDelivery:true}),
    {kind:'return-outcome',clearReopened:true});
  assert.deepEqual(nextLoopAction({...outcome,...repairable,reopenedRound:true,triageReopened:true}),
    {kind:'charge-repair',clearReopened:true});
  assert.deepEqual(nextLoopAction({...outcome,...repairable,reopenedRound:true}),
    {kind:'hold-blocked',clearReopened:true});
  assert.deepEqual(nextLoopAction({...outcome,reopenedRound:true,guardDenied:true}),
    {kind:'return-outcome',clearReopened:false});
});
test('after-ruling triage retains its contradiction and contribution ledger',()=>{
  const reason='The failure returned',className=recurring.class;
  assert.deepEqual(nextLoopAction({...ledger,contributionLedger:{version:1,entries:[]},
    recorded:{...ledger.recorded,contradicted:contradiction,triage:{kind:'after-ruling',class:className,reason}}}),
    {kind:'after-ruling',hold:{kind:'replan',reason,class:className,afterRuling:true,contradiction,ledger:'{"omitted":0,"entries":[]}'}});
});
