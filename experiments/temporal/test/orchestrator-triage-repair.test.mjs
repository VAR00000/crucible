import '../../../test/require-harness.ts';
import {herdrCoreSkip} from '../../../test/fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {acceptance,answerOnce,ruling,triageScenario} from './orchestrator-triage-case.mjs';

test('orchestrator triage: Override revokes the decision by id, restores the brief and returns the ticket to the owner',{skip:herdrCoreSkip,timeout:300_000},async t=>{
  let revoked=false,answered=false;
  const {result,developer}=await triageScenario(t,{passWhen:'Owner: keep the acceptance as written.',
    drive:async(handle,reports)=>{
      const active=reports.decided?.find(item=>item.status==='active');
      if(!revoked&&active){
        revoked=true;
        await handle.executeUpdate('revokeDecision',{args:[{decision:active.id,expectedRevision:reports.controlRevision}]});
        return true;
      }
      if(revoked&&!answered&&reports.needs?.ask){
        answered=true;
        assert.match(reports.needs.reason,/revoked decision D-/);
        const keep=reports.needs.ask.suggestions.find(item=>item.label==='Keep the acceptance');
        await handle.executeUpdate('answerHold',{args:[{hold:reports.needs.id,answer:keep.id,expectedRevision:reports.controlRevision}]});
        return true;
      }
      return false;
    }});
  assert.equal(revoked&&answered,true);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
  const [decision]=result.reports.decided;
  assert.equal(decision.status,'revoked');
  assert.ok(decision.revokedAt);
  assert.doesNotMatch(developer.at(-1),/Settled by Orchestrator/,'the effective brief no longer contains the revoked ruling');
  assert.match(developer.at(-1),/Owner: keep the acceptance as written\./);
});

test('orchestrator triage: the first rejection after a rule returns its history for a scope decision',{skip:herdrCoreSkip,timeout:300_000},async t=>{
  const scopeAnswer={decision:'ask-owner',question:'Which date formats should we support?',suggestions:[
    {label:'Keep the current formats',consequence:'The supported formats stay the same.',recommended:true,why:'It keeps the limits explicit.',amendment:'Owner: keep the existing date formats.'},
    {label:'Separate the other dates',consequence:'Review the other formats separately.',amendment:'Owner: separate the other date formats.'}]};
  const {result,triages,seen,verifier}=await triageScenario(t,{passWhen:'Owner: keep the existing date formats',contradict:true,
    decision:context=>context.afterRuling?scopeAnswer:ruling,drive:answerOnce(suggestions=>suggestions.find(item=>item.recommended))});
  assert.ok(verifier.some(input=>/Settled by Orchestrator/.test(input)),'the Verifier reviewed under the ruling');
  assert.equal(triages.length,2);
  assert.equal(triages[1].afterRuling,true);
  assert.match(triages[1].ledger,/Z timestamps are refused/);
  assert.equal(triages[1].contradiction?.cites,acceptance[0]);
  assert.match(triages[1].priorRules[0],/Out of scope, not a finding/);
  const asked=seen.find(reports=>reports.needs?.ask).needs;
  assert.match(asked.reason,/same problem returned after a rule was applied/);
  assert.equal(result.reports.decided.length,1);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
});

test('orchestrator triage: an undefined term skips repair and one malformed answer is corrected',{skip:herdrCoreSkip,timeout:300_000},async t=>{
  const {result,triages,developer}=await triageScenario(t,{undefinedTerm:true,
    decision:context=>context.previousError?ruling:{...ruling,nowAccepted:'nothing'}});
  assert.equal(result.verification.pass,true);
  assert.equal(developer.length,2,'initial implementation followed by scoped repair');
  assert.match(triages[0].reason,/does not define "dated item"/);
  assert.match(triages[1].previousError,/impact statement/);
  assert.equal(triages.length,2);
});

test('orchestrator triage: the Developer can request a rule instead of patching one example',{skip:herdrCoreSkip,timeout:300_000},async t=>{
  const {result,triages,developer}=await triageScenario(t,{developerAsks:true});
  assert.equal(result.verification.pass,true);
  assert.equal(triages.length,1);
  assert.match(triages[0].reason,/does not define "dated item"/);
  assert.match(developer[1],/return rulingRequest/);
});

test('unrelated date-reader and amount-writer findings do not stop workflow repair under boundary: validation',{skip:herdrCoreSkip,timeout:120_000},async t=>{
  const {result,triages,developer}=await triageScenario(t,{className:'boundary: validation',roundFindings:[
    {finding:'Date reader accepts invalid dates',readingPoint:'readDate'},
    {finding:'Amount writer emits invalid totals',readingPoint:'writeAmount',repeatOf:'F1'},
  ],drive:(_handle,_reports,_root,{triages})=>assert.equal(triages.length,0,'unrelated findings stopped repair')});
  assert.equal(result.verification.pass,true);
  assert.equal(developer.length,3);
  assert.equal(triages.length,0);
});
