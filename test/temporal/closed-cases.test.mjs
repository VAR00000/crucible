import '../require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {amendedValueRule} from '../../src/checks/closed-cases.ts';
import {answerOnce,fixtureTriageCommands,noConflict,ruling,triageScenario} from './orchestrator-triage-case.mjs';

const block=['```crucible-cases','{"cases":[{"id":"pubdate","text":"Read dated items with numeric offsets"}]}','```'].join('\n');
const criteria=[{met:true,note:'Every dated item inside the window requested a release'},
  {met:true,note:'Items with uncertain dates were unavailable'}];

test('a ticket brief turns unlisted findings into delivery notes', {timeout:120_000},async t=>{
  const {result,triages,developer}=await triageScenario(t,{...fixtureTriageCommands,trackedGoal:true,
    ticketOutcome:'Capture dated releases\n\n'+block,
    roundFindings:[{criteria,finding:{summary:'Named zone is refused',case:'none'}}]});
  assert.equal(result.delivery?.status,'delivered');
  assert.deepEqual(result.verification.followUps,['Named zone is refused']);
  assert.deepEqual(result.goal[0].followUps,['Named zone is refused']);
  assert.equal(developer.length,1);
  assert.equal(triages.length,0);
});

for(const [label,brief,finding] of [
  ['an untagged finding',block,{summary:'Named zone is refused'}],
  ['a finding with a listed ID',block,{summary:'A dated item with a numeric offset is refused',case:'pubdate'}],
  ['a finding under an invalid case block',block.replace('"cases"','"casez"'),{summary:'Named zone is refused',case:'none'}],
])test(`${label} requires a repair`,{timeout:120_000},async t=>{
  const {result,developer,seen}=await triageScenario(t,{...fixtureTriageCommands,
    ticketOutcome:'Capture dated releases\n\n'+brief,roundFindings:[{finding}]});
  assert.ok(seen.some(report=>report.events.some(event=>event.stage==='Rejected')));
  assert.equal(result.verification.pass,true);
  assert.equal(developer.length,2);
});

test('a repeated class sends the case block to the owner for approval', {timeout:120_000},async t=>{
  const {result,triages,reviews,seen,developer}=await triageScenario(t,{...fixtureTriageCommands,boundRoles:true,
    decision:{...ruling,caseBlock:block,nowAccepted:['Release requests missing a previously required date']},review:noConflict,
    passWhen:'Fixture never bypasses findings after the ruling',drive:answerOnce(items=>items.find(item=>item.decision)),
    roundFindings:[{},{},{criteria,finding:{summary:'A different date format is refused',case:'none'}}]});
  assert.equal(triages.length,1);
  assert.equal(reviews.length,0,'no ruling review runs (#970)');
  assert.equal(developer.length,3);
  assert.ok(developer.slice(0,2).every(input=>!input.includes(block)));
  const hold=seen.find(report=>report.needs?.ask)?.needs;
  assert.ok(hold?.ask.suggestions.some(item=>item.amendment.includes(block)));
  assert.equal(result.reports.decided[0].by,'owner');
  assert.ok(result.reports.decided[0].text.includes(block));
  assert.ok(developer.at(-1).includes(block));
  assert.deepEqual(result.verification.followUps,['A different date format is refused']);
});

test('a case list the owner does not approve does not change the ticket', {timeout:120_000},async t=>{
  const {result,triages,reviews,seen,developer}=await triageScenario(t,{...fixtureTriageCommands,
    decision:{...ruling,caseBlock:block},
    passWhen:'Owner: keep the acceptance as written.',drive:answerOnce(items=>items.find(item=>!item.decision))});
  assert.equal(triages.length,1);
  assert.equal(reviews.length,0);
  assert.ok(seen.some(report=>report.needs?.ask));
  assert.equal(result.reports.decided?.length??0,0);
  assert.ok(developer.every(input=>!input.includes(block)));
});

test('the rejection limit sends a repeated class directly to the owner', {timeout:120_000},async t=>{
  let answered=false,guarded=false;
  const {result,triages,reviews,seen,developer,verifier}=await triageScenario(t,{...fixtureTriageCommands,maxRepairRounds:2,
    roundFindings:[{finding:'First pubDate failure'},{finding:'Second pubDate failure'}],
    drive:async(handle,report)=>{
      if(answered||!report.needs)return false;
      answered=true;
      await handle.executeUpdate('amendAssignment',{args:[{expectedRevision:report.controlRevision,
        hold:report.needs.id,instruction:'Keep the original acceptance and repair the reported date behavior.'}]});
      // A ticket amended by an older release has no marker, so its running role keeps the input it was started with (#1127).
      while(!guarded){
        guarded=(await handle.fetchHistory()).events.some(({markerRecordedEventAttributes:marker})=>marker?.markerName==='core_patch'&&
          Buffer.from(marker.details?.['patch-data']?.payloads?.[0]?.data??'').toString().includes('"amended-value-rule"'));
        if(!guarded)await delay(100);
      }
      return true;
    }});
  assert.equal(result.verification.pass,true);
  assert.ok(seen.some(report=>report.needs));
  assert.equal(triages.length,0);
  assert.equal(reviews.length,0);
  // Both learn that an example of an older value follows the amendment (#1127).
  for(const inputs of [developer,verifier])assert.deepEqual(inputs.map(input=>input.includes(amendedValueRule)),[...inputs.slice(1).map(()=>false),true]);
});
