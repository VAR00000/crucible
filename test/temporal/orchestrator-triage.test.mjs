import '../require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {acceptance,answerOnce,ruling,triageScenario} from './orchestrator-triage-case.mjs';
import {recordTicketDecision} from '../../src/temporal/triage-activities.mjs';

test('triage brings the owner the proposed ruling with no ruling review and no dry run (#970)',{skip: herdrCoreSkip, timeout:120_000},async t=>{
  const answer=answerOnce(suggestions=>{
    const recommended=suggestions.find(item=>item.recommended);
    assert.equal(recommended?.decision?.kind,'rule');
    assert.equal(recommended.decision.ruling.title,ruling.title);
    return recommended;
  });
  const {result,seen,developer,reviews,triages}=await triageScenario(t,{autoApply:null,passWhen:'Settled by the owner, ruling 1',
    // The stand-in Developer works for less than the default poll on a fast machine, and its status must be seen.
    pollMs:20,
    drive:async(handle,reports)=>{
      assert.ok(reports.decided?.every(decision=>decision.by==='owner')??true,'the Orchestrator applied the rule');
      if(reports.decided?.length||!reports.needs)return false;
      assert.equal(reports.needs.ask.ruleCard.summary[1],ruling.proposalSummary);
      assert.equal(reports.needs.autoApply,undefined);
      assert.equal(reports.needs.ask.review,undefined);
      // The workflow serves one status for the portal and the watcher (#972).
      assert.deepEqual({...reports.status,since:undefined},{state:'waiting',step:'Waiting for your decision',since:undefined,waitingOn:'owner',
        hold:{id:reports.needs.id,kind:reports.needs.kind,reason:reports.needs.reason}});
      const {memo}=await handle.describe();
      assert.equal(memo.triageAutoApply,undefined);
      return answer(handle,reports);
    }});
  assert.ok(seen.some(reports=>reports.needs?.ask),'the owner saw the proposal before it applied');
  assert.ok(seen.some(reports=>reports.status?.state==='running'&&reports.status.waitingOn==='agent'&&reports.status.step==='Developer working'));
  assert.equal(result.verification.pass,true);
  assert.equal(result.reports.decided[0].by,'owner');
  assert.ok(developer.every(input=>!input.includes('Settled by Orchestrator')));
  assert.equal(reviews.length,0,'no ruling review runs');
  assert.ok(triages.every(context=>context.ownerDecides===true&&!('autoApply' in context)));
});

test('the owner can replace a superagent answer while the workflow records its ruling',{skip:herdrCoreSkip,timeout:120_000},async t=>{
  const recorded=Promise.withResolvers(),release=Promise.withResolvers();
  const ownerText='Owner: keep the acceptance as written.';
  let answered=false;
  const {result,developer}=await triageScenario(t,{autoApply:false,passWhen:'Accepted assignment amendments',
    recordDecision:async(location,record)=>{
      const decisions=await recordTicketDecision(location,record);
      recorded.resolve();
      await release.promise;
      return decisions;
    },
    drive:async(handle,reports)=>{
      if(answered||!reports.needs?.ask)return false;
      answered=true;
      const {needs:hold,controlRevision}=reports;
      assert.match(hold.kind,/^(decision|replan)$/);
      const proposed=hold.ask.suggestions.find(answer=>answer.decision?.kind==='rule');
      const replacement=hold.ask.suggestions.find(answer=>answer.amendment.startsWith(ownerText));
      assert.ok(proposed&&replacement);
      try{
        const updateId='agent-ruling-'+hold.id;
        const request={hold:hold.id,answer:proposed.id,expectedRevision:controlRevision,superagentDecision:proposed.amendment};
        const receipt=await handle.executeUpdate('answerHold',{updateId,args:[request]});
        await recorded.promise;
        const replay={...request,expectedRevision:receipt.controlRevision};
        assert.deepEqual(await handle.executeUpdate('answerHold',{updateId,args:[replay]}),receipt);
        await assert.rejects(handle.executeUpdate('answerHold',{args:[replay]}),
          error=>/already answered/.test(error.cause?.message??error.message));
        await handle.executeUpdate('answerHold',{args:[{hold:hold.id,answer:replacement.id,expectedRevision:receipt.controlRevision}]});
      }finally{release.resolve();}
      return true;
    }});
  assert.ok(answered);
  assert.equal(result.verification.pass,true);
  assert.ok(developer.some(input=>input.includes(ownerText)));
  assert.ok(developer.every(input=>!input.includes('Settled by the owner, ruling 1')));
  assert.equal(result.reports.decided.find(decision=>decision.title===ruling.title)?.status,'revoked');
});

const split={decision:'split',title:'Keep the capture separate',acceptance,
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
