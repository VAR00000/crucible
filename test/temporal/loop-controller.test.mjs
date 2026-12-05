import '../require-harness.ts';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {Worker} from '@temporalio/worker';
import {recordFindingsRejection} from '../../src/temporal/activities.mjs';
import {fixtureTriageCommands,triageScenario} from './orchestrator-triage-case.mjs';
import {factoryWorkflows} from './service.mjs';

const passWhen='Accept the fixture candidate.';
const countReviews=root=>readFileSync(join(root,'verifier-inputs.jsonl'),'utf8').trim().split('\n').length;
const countDevelopers=root=>readFileSync(join(root,'developer-inputs.jsonl'),'utf8').trim().split('\n').length;
const findings=Array.from({length:12},(_,i)=>({finding:`Independent finding ${i+1}`,class:'unclassified'}));
async function replayAtHold(handle,markerCount){
  const history=await handle.fetchHistory();
  const markers=history.events.flatMap(event=>event.markerRecordedEventAttributes?.details?.['patch-data']?.payloads??[]);
  assert.equal(markers.filter(payload=>Buffer.from(payload.data).toString().includes('loop-controller')).length,markerCount);
  await Worker.runReplayHistory(await factoryWorkflows(),history,handle.workflowId);
}

test('five Verifier rejections use one triage turn and open one owner hold', {timeout:120_000},async t=>{
  const holds=new Set();
  const result=await triageScenario(t,{...fixtureTriageCommands,roundFindings:findings,passWhen,trackedGoal:true,
    drive:async(handle,{needs},root,{triages})=>{
      if(!needs||holds.has(needs.id))return false;
      holds.add(needs.id);
      assert.equal(needs.kind,'decision');
      assert.equal(countReviews(root),5);
      assert.equal(triages.length,1);
      assert.equal(triages[0].stop,'replan');
      await replayAtHold(handle,1);
      await handle.signal('amend',passWhen);
      return true;
    }});
  assert.equal(holds.size,1);
  assert.equal(result.result.verification.pass,true);
});

test('an owner answer allows one further repair before the next hold', {timeout:120_000},async t=>{
  const counts=[];
  const holds=new Set();
  const result=await triageScenario(t,{...fixtureTriageCommands,roundFindings:findings,passWhen,autoApply:false,trackedGoal:true,
    drive:async(handle,reports,root)=>{
      const {needs}=reports;
      if(!needs||holds.has(needs.id))return false;
      holds.add(needs.id);
      counts.push(countReviews(root));
      if(counts.length===1){
        assert.ok(needs.ask?.suggestions.length);
        await handle.executeUpdate('answerHold',{args:[{hold:needs.id,answer:needs.ask.suggestions[0].id,expectedRevision:reports.controlRevision}]});
      }else await handle.signal('amend',passWhen);
      return true;
    }});
  assert.deepEqual(counts,[3,5]);
  assert.equal(result.triages.length,1);
  assert.doesNotMatch(result.developer[4],/what the last repair missed/);
  assert.equal(result.result.verification.pass,true);
});

test('amending during an owner hold restarts the ladder with triage available', {timeout:120_000},async t=>{
  const counts=[];
  const holds=new Set();
  const result=await triageScenario(t,{...fixtureTriageCommands,roundFindings:findings,passWhen,autoApply:false,trackedGoal:true,
    drive:async(handle,{needs},root)=>{
      if(!needs||holds.has(needs.id))return false;
      holds.add(needs.id);
      counts.push(countReviews(root));
      await handle.signal('amend',counts.length===1?'Review the amended fixture brief.':passWhen);
      return true;
    }});
  assert.deepEqual(counts,[3,6]);
  assert.deepEqual(result.triages.map(({stop})=>stop),['replan','replan']);
  assert.equal(result.result.verification.pass,true);
});

for(const historical of [false,true])test(historical
  ?'a historical-only contribution hold goes straight to the owner'
  :'a repeated spent contribution goes to the owner after one automatic triage', {timeout:120_000},async t=>{
  const finding=historical?'The original RED run was never captured':'The helper still needs a source fix';
  const {result,triages}=await triageScenario(t,{...fixtureTriageCommands,passWhen,trackedGoal:true,
    contributionFinding:{finding,note:{finding:1,...(historical?{historicalUnavailable:true,class:'criterion: RED'}:{})}},
    drive:async(handle,{needs,decided},_root,{triages})=>{
      if(!needs)return false;
      assert.equal(needs.kind,'decision');
      assert.match(needs.reason,/^Contribution helper:/);
      assert.deepEqual(needs.findings,[finding]);
      assert.equal(triages.length,historical?0:1);
      assert.equal(decided?.length??0,historical?0:1);
      await handle.signal('amend',passWhen);
      return true;
    }});
  assert.equal(triages.length,historical?0:1);
  assert.equal(result.verification.pass,true);
});

test('marker false preserves the sixth-rejection triage and one-attempt reopen', {timeout:120_000},async t=>{
  const counts=[];
  const holds=new Set();
  const result=await triageScenario(t,{...fixtureTriageCommands,roundFindings:findings,passWhen,autoApply:false,trackedGoal:true,
    patchActivationCallback:({patchId})=>patchId!=='loop-controller',
    drive:async(handle,{needs},root)=>{
      if(!needs||holds.has(needs.id))return false;
      holds.add(needs.id);
      counts.push(countReviews(root));
      if(counts.length===1)await replayAtHold(handle,0);
      await handle.signal('amend',counts.length===1?'Continue the fixture.':passWhen);
      return true;
    }});
  assert.deepEqual(counts,[6,7]);
  assert.equal(result.triages.length,1);
  assert.equal(result.result.verification.pass,true);
});

for(const marker of [false,true])test(`an environmental hold permits one attempt after an amendment (marker ${marker})`,
  {timeout:120_000},async t=>{
    const holds=new Set();
    let attempts;
    const finding='The reopened candidate still needs a source fix.';
    const result=await triageScenario(t,{...fixtureTriageCommands,roundFindings:[null,{finding,class:'unclassified'}],
      passWhen,trackedGoal:true,autoApply:false,environmentalCheck:true,unchangedDuringRepair:true,
      patchActivationCallback:({patchId})=>marker||patchId!=='loop-controller',
      drive:async(handle,{needs},root,{triages})=>{
        if(holds.size===1)assert.ok(countDevelopers(root)<=attempts+1,'an environmental reopen allows only one Developer attempt');
        if(!needs||holds.has(needs.id))return false;
        holds.add(needs.id);
        if(holds.size===1){
          assert.equal(needs.kind,'recheck');
          assert.match(needs.reason,/port is busy/);
          attempts=countDevelopers(root);
          await handle.signal('amend','Reopen the check while the environment is unavailable.');
        }else{
          assert.equal(needs.kind,'decision');
          assert.deepEqual(needs.findings,[finding]);
          assert.equal(countDevelopers(root),attempts+1);
          assert.equal(countReviews(root),2);
          assert.deepEqual(triages.map(({stop})=>stop),marker?[]:['recheck']);
          writeFileSync(join(root,'environment-ready'),'ready');
          await handle.signal('amend',passWhen);
        }
        return true;
      }});
    assert.equal(holds.size,2);
    assert.equal(result.result.verification.pass,true);
  });

test('a repeated unchanged rebuttal sends historical findings directly to the owner', {timeout:120_000},async t=>{
  const reason='The original RED run was never captured.';
  let recordedRounds=0,held=false;
  const result=await triageScenario(t,{...fixtureTriageCommands,passWhen,trackedGoal:true,autoApply:false,
    roundFindings:findings,unchangedDuringRepair:true,
    recordRejection:async(location,rejection,algorithm)=>{
      const recorded=await recordFindingsRejection(location,rejection,algorithm);
      recordedRounds++;
      if(recordedRounds!==3)return recorded;
      assert.equal(rejection.notes[0]?.finding,1);
      // Exercise the historical-only ledger classification on reuse of the second verdict.
      return {...recorded,historicalOnly:true,decision:reason};
    },
    drive:async(handle,{needs},root,{triages})=>{
      if(!needs||held)return false;
      held=true;
      assert.equal(needs.reason,reason);
      assert.equal(countReviews(root),2);
      assert.equal(countDevelopers(root),3);
      assert.equal(triages.length,0);
      await handle.signal('amend',passWhen);
      return true;
    }});
  assert.ok(held);
  assert.equal(recordedRounds,3);
  assert.equal(result.result.verification.pass,true);
});
