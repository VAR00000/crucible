import '../../../test/require-harness.ts';
import {herdrCoreSkip} from '../../../test/fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {triageScenario} from './orchestrator-triage-case.mjs';

for(const [name,options,problem] of [
  ['an oversized pinned ADR',{oversizedAdr:true},/docs\/adr\/oversized\.md.*8 MiB/],
  ['a missing configured rules file',{missingRules:'rules/required.md'},/rules\/required\.md.*pinned/],
])test(`${name} reaches the owner after a single triage preparation`,{skip:herdrCoreSkip,timeout:120_000},async t=>{
  const instruction='Owner: proceed with the readable requirement sources.';
  let answered=false;
  const {prepareAttempts,seen,result}=await triageScenario(t,{...options,undefinedTerm:true,passWhen:instruction,
    drive:async(handle,reports,_root,{prepareAttempts})=>{
      assert.ok(prepareAttempts<=1,'the unreadable ADR retried triage preparation');
      if(answered||!reports.needs)return false;
      assert.match(reports.needs.reason,problem);
      assert.match(reports.needs.findings[0],problem);
      assert.equal(reports.decided?.length??0,0);
      answered=true;
      await handle.executeUpdate('amendAssignment',{args:[{instruction,expectedRevision:reports.controlRevision}]});
      return true;
    }});
  assert.equal(prepareAttempts,1);
  assert.ok(seen.some(reports=>reports.needs));
  assert.equal(result.verification.pass,true);
});

test('a main workflow replays and continues its live repair with legacy triage rules',{skip:herdrCoreSkip,timeout:120_000},async t=>{
  const {result,repairAdmissions,triages}=await triageScenario(t,{upgrade:true,roundFindings:[
    {finding:'Date reader accepts invalid dates',readingPoint:'readDate'},
  ],drive:(_handle,_reports,_root,{repairAdmissions})=>{
    assert.deepEqual(repairAdmissions.filter(Boolean),[],'a replayed legacy workflow enabled rulingRequest in a live repair');
  }});
  assert.ok(repairAdmissions.length);
  assert.equal(result.verification.pass,true);
  assert.equal(triages.length,0);
});
