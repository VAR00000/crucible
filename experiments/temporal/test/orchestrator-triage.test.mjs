import '../../../test/require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {herdrCoreSkip} from '../../../test/fixture-prerequisites.ts';
import {acceptance,answerOnce,ruling,triageScenario} from './orchestrator-triage-case.mjs';

test('default-off triage recommends the cleared narrowing ruling and records its dry-run outcome',{skip: herdrCoreSkip, timeout:120_000},async t=>{
  const answer=answerOnce(suggestions=>{
    const recommended=suggestions.find(item=>item.recommended);
    assert.equal(recommended?.decision?.kind,'rule');
    assert.equal(recommended.decision.ruling.title,ruling.title);
    return recommended;
  });
  const {result,seen,developer}=await triageScenario(t,{autoApply:null,passWhen:'Settled by the owner, ruling 1',
    drive:async(handle,reports)=>{
      assert.ok(reports.decided?.every(decision=>decision.by==='owner')??true,'the Orchestrator applied the rule');
      if(reports.decided?.length||!reports.needs)return false;
      assert.equal(reports.needs.ask.ruleCard.summary[1],ruling.proposalSummary);
      assert.equal(reports.needs.autoApply?.wouldApply,true);
      assert.match(reports.needs.autoApply.reason,/cleared/);
      const {memo}=await handle.describe();
      assert.deepEqual(memo.triageAutoApply,{hold:reports.needs.id,...reports.needs.autoApply});
      return answer(handle,reports);
    }});
  assert.ok(seen.some(reports=>reports.needs?.ask),'the owner saw the proposal before it applied');
  assert.equal(result.verification.pass,true);
  assert.equal(result.reports.decided[0].by,'owner');
  assert.ok(developer.every(input=>!input.includes('Settled by Orchestrator')));
});

const split={decision:'split',title:'Keep the capture separate',acceptance:[acceptance[0]],
  remainder:{outcome:'Document availability',acceptance:[acceptance[1]]},separable:'The documentation can be delivered separately.'};

test('off triage recommends the split without binding a remainder',{skip: herdrCoreSkip, timeout:120_000},async t=>{
  const instruction='Owner: proceed on the current ticket.';
  let inspected=false;
  const {result,remainderBindings}=await triageScenario(t,{autoApply:false,decision:split,passWhen:instruction,drive:async(handle,reports)=>{
    if(inspected)return false;
    assert.equal(reports.decided?.length??0,0,'triage must wait for the owner');
    if(!reports.needs?.ask)return false;
    assert.equal(reports.needs.ask.suggestions.find(item=>item.recommended).decision?.kind,'split');
    assert.ok(reports.needs.ask.ruleCard?.fullRule.includes(split.remainder.outcome));
    assert.equal(reports.needs.autoApply?.wouldApply,true);
    assert.match(reports.needs.autoApply.reason,/cleared/);
    inspected=true;
    await handle.executeUpdate('amendAssignment',{args:[{instruction,expectedRevision:reports.controlRevision}]});
    return true;
  }});
  assert.equal(result.verification.pass,true);
  assert.ok(inspected);
  assert.equal(remainderBindings,0);
});

test('a failed owner split reopens the hold with the filing error and can be retried',{skip: herdrCoreSkip, timeout:120_000},async t=>{
  const reason='The tracker is unavailable';
  let firstHold,answerId,attempts=0,retried=false;
  const {result,remainderBindings}=await triageScenario(t,{autoApply:false,decision:split,passWhen:'Settled by the owner: split',
    bindRemainder:()=>++attempts===1?{unconfirmed:reason}:{local:true},
    drive:async(handle,reports)=>{
      const hold=reports.needs;
      if(!hold?.ask||retried||hold.id===firstHold)return false;
      assert.equal(reports.decided?.length??0,0);
      if(firstHold){
        assert.deepEqual(hold.ask.failedAnswer,{id:answerId,reason});
        retried=true;
      }else{
        assert.equal(attempts,0);
        assert.equal(hold.ask.failedAnswer,undefined);
        firstHold=hold.id;
        answerId=hold.ask.suggestions.find(item=>item.decision?.kind==='split').id;
      }
      await handle.executeUpdate('answerHold',{args:[{hold:hold.id,answer:answerId,expectedRevision:reports.controlRevision}]});
      return true;
    }});
  assert.equal(remainderBindings,2);
  assert.equal(result.verification.pass,true);
  assert.equal(result.reports.decided[0].by,'owner');
});
