import '../require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ApplicationFailure} from '@temporalio/common';
import {WorkflowUpdateStage} from '@temporalio/client';
import {acceptance,answerOnce,invariant,mechanism,noConflict,ruling,triageScenario} from './orchestrator-triage-case.mjs';
import {recordTicketDecision} from '../../src/temporal/triage-activities.mjs';
import {executeFixtureCommand} from './service.mjs';

const fixtureCommands={executeCheck:executeFixtureCommand,prepareResume:invocation=>{
  // The controlled Node role exited without leaving a Core terminal to reconcile.
  assert.equal(invocation.executable,process.execPath);
  assert.equal(invocation.args[0],'-e');
  return {};
}};

test('orchestrator triage: a conservative ruling the reviewer clears is applied without the owner',{timeout:300_000},async t=>{
  const {result,triages,reviews,seen,developer}=await triageScenario(t,fixtureCommands);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,1500));
  assert.equal(triages.length,1);
  assert.equal(triages[0].stop,'replan');
  assert.equal(triages[0].recurringClass,mechanism);
  assert.equal(reviews.length,1,'an independent reviewer judged the ruling');
  assert.ok(seen.every(reports=>!reports.needs),'the owner was never asked');
  const [decided]=result.reports.decided;
  assert.equal(decided.title,'One accepted pubDate format');
  assert.equal(decided.status,'active');
  assert.equal(decided.by,'orchestrator');
  assert.deepEqual(decided.impact.nowRejected,['two-digit years','named zones']);
  assert.deepEqual(decided.scope,ruling.scope);
  assert.equal(decided.review.verdict,'no-conflict');
  assert.deepEqual(decided.review.overrules,[],'the decision records which earlier findings it overrules');
  assert.match(decided.id,/^D-/);
  assert.equal(developer.length,3,'two rejections, then one repair under the rule');
  assert.match(developer.at(-1),/Settled by Orchestrator \(conservative\), ruling 1 for "boundary: Feed pubDate parsing"/);
  assert.match(developer.at(-1),/Generate tests across the covered input class and its limits through the real entry point/);
  assert.deepEqual(decided.review.citations,[invariant],'architecture invariant past the old excerpt was recognized');
  assert.ok(result.reports.events.some(event=>event.stage==='Decided'&&/Orchestrator decided: One accepted pubDate format/.test(event.detail)));
});

test('orchestrator triage: a weakening ruling becomes one owner question, answered by hold and answer id',{timeout:300_000},async t=>{
  const {result,reviews,seen,developer}=await triageScenario(t,{...fixtureCommands,
    decision:{...ruling,nowAccepted:['Release requests missing a previously required date']},
    passWhen:'Settled by the owner, ruling 1',drive:answerOnce(suggestions=>suggestions.find(item=>item.recommended))});
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,1500));
  assert.equal(reviews.length,0,'a ruling the validator refuses is never offered for automatic review');
  const asked=seen.find(reports=>reports.needs?.ask).needs;
  assert.equal(asked.kind,'replan');
  assert.match(asked.ask.why,/newly accepts/);
  assert.match(asked.ask.ruleCard.summary[2],/Would allow Release requests/i);
  assert.ok(asked.ask.suggestions.every(item=>item.id&&item.amendment));
  assert.match(developer.at(-1),/Settled by the owner, ruling 1/);
  assert.equal(result.reports.decided[0].by,'owner');
});

for(const replacementFails of [false,true])test(`an owner submission waits for the replacement ruling to ${replacementFails?'fail':'finish recording'}`,
  {timeout:60_000},async t=>{
    const recordings=Array.from({length:2},()=>({started:Promise.withResolvers(),release:Promise.withResolvers()}));
    const releaseAll=()=>{for(const recording of recordings)recording.release.resolve();};
    t.after(releaseAll);
    const retried=Promise.withResolvers();
    let failedId,writes=0,answered=false;
    const {result}=await triageScenario(t,{...fixtureCommands,
      decision:{...ruling,nowAccepted:['Release requests missing a previously required date']},
      passWhen:'Settled by the owner, ruling 1',
      recordDecision:async(location,record)=>{
        if(record.id===failedId){
          retried.resolve();
          throw ApplicationFailure.retryable('Could not record the owner ruling');
        }
        const index=writes++;
        if(recordings[index]){
          recordings[index].started.resolve();
          await recordings[index].release.promise;
        }
        if(replacementFails&&index===1){
          failedId=record.id;
          throw ApplicationFailure.retryable('Could not record the owner ruling');
        }
        return recordTicketDecision(location,record);
      },
      drive:async(handle,reports,_root,{ended})=>{
        if(answered||!reports.needs?.ask)return false;
        answered=true;
        assert.notEqual(reports.needs.kind,'recheck');
        const {id:hold,ask}=reports.needs;
        const {id:answer,amendment}=ask.suggestions.find(item=>item.recommended);
        const submit=(expectedRevision,extras={})=>handle.executeUpdate('answerHold',{args:[{hold,answer,expectedRevision,...extras}]});
        const recordingStarted=(index,role)=>Promise.race([recordings[index].started.promise,ended.then(({error})=>{
          throw Error(`The workflow ended before the ${role} ruling began recording`,{cause:error});
        })]);
        try{
          const claimed=await submit(reports.controlRevision,{superagentDecision:amendment});
          await recordingStarted(0,'superagent');
          const replacement=await submit(claimed.controlRevision);
          recordings[0].release.resolve();
          await recordingStarted(1,'owner');
          const submitDuplicate=(command,updateId,answer)=>handle.startUpdate(command,{updateId,waitForStage:WorkflowUpdateStage.ACCEPTED,
            args:[{hold,...answer,expectedRevision:replacement.controlRevision}]});
          const otherAnswer=ask.suggestions.find(item=>item.id!==answer).id;
          const duplicates=[await submitDuplicate('answerHold','duplicate-owner-answer',{answer}),replacementFails
            ?await submitDuplicate('answerHold','duplicate-owner-second-answer',{answer:otherAnswer})
            :await submitDuplicate('amendAssignment','duplicate-owner-amendment',{instruction:'Use a different ruling.'})];
          const history=await handle.fetchHistory();
          for(const {updateId} of duplicates)assert.ok(!history.events.some(event=>event.workflowExecutionUpdateCompletedEventAttributes?.meta?.updateId===updateId),
            `${updateId} must wait for the recording result`);
          recordings[1].release.resolve();
          if(replacementFails){
            const retry=await Promise.race([duplicates[0].result(),retried.promise.then(()=>assert.fail('The failed recording retried while the owner was waiting'))]);
            assert.equal(retry.controlRevision,replacement.controlRevision+1);
            await assert.rejects(duplicates[1].result(),error=>/already answered/.test(error.cause?.message??error.message));
          }else for(const duplicate of duplicates){
            await assert.rejects(duplicate.result(),error=>/already answered/.test(error.cause?.message??error.message));
          }
        }finally{releaseAll();}
        return true;
      },
    });
    assert.equal(result.verification.pass,true);
    assert.deepEqual(result.reports.decided.map(({status})=>status),['revoked','active']);
    assert.equal(writes,replacementFails?3:2);
  });

test('a waiting owner retry uses the same split decision after the filing was unconfirmed',{timeout:60_000},async t=>{
  const filing=Promise.withResolvers(),release=Promise.withResolvers();
  const requests=[],url='https://github.com/acme/widgets/issues/41';
  let answered=false;
  const {result}=await triageScenario(t,{...fixtureCommands,autoApply:false,
    decision:{decision:'split',title:'Keep capture separate',acceptance:[acceptance[0]],
      remainder:{outcome:'Document availability',acceptance:[acceptance[1]]},separable:'The documentation can be delivered separately.'},
    passWhen:'Settled by the owner: split',
    bindRemainder:async(_location,request)=>{
      requests.push(request);
      if(requests.length>1)return {url};
      filing.resolve();
      await release.promise;
      return {unconfirmed:'Tracker acknowledgement was lost'};
    },
    drive:async(handle,reports,_root,{ended})=>{
      if(answered||!reports.needs?.ask)return false;
      answered=true;
      const {id:hold,ask}=reports.needs;
      const answer=ask.suggestions.find(item=>item.decision?.kind==='split').id;
      try{
        const {controlRevision}=await handle.executeUpdate('answerHold',{args:[{hold,answer,expectedRevision:reports.controlRevision}]});
        await Promise.race([filing.promise,ended.then(()=>assert.fail('The workflow ended before filing the remainder'))]);
        const retry=await handle.startUpdate('answerHold',{waitForStage:WorkflowUpdateStage.ACCEPTED,args:[{hold,answer,expectedRevision:controlRevision}]});
        release.resolve();
        await retry.result();
      }finally{release.resolve();}
      return true;
    },
  });
  assert.equal(result.verification.pass,true);
  assert.equal(requests.length,2);
  assert.equal(requests[1].decision,requests[0].decision);
  assert.equal(result.reports.decided[0].remainder.url,url);
});

test('orchestrator triage: a ruling the reviewer objects to goes to the owner with the objection shown',{timeout:300_000},async t=>{
  // The review-1 case: acceptance also requires Z timestamps; classifying them as undated passes the text validator.
  const objection={...noConflict,verdict:'conflict',permitsForbidden:'yes',conflicts:[{source:'acceptance',line:acceptance[0],why:'Z timestamps are dated items the acceptance requires; the ruling refuses them'}],citations:[acceptance[0]]};
  const {result,reviews,seen,developer}=await triageScenario(t,{...fixtureCommands,autoApply:false,review:objection,
    decision:{...ruling,rule:'A dated observation has a numeric offset. Classify Z observations as undated. Judge release requests only for dated observations.'},
    passWhen:'Owner: keep the acceptance as written.',drive:answerOnce(suggestions=>suggestions.find(item=>item.recommended))});
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
  assert.equal(reviews.length,1);
  const {ask:asked,autoApply}=seen.find(reports=>reports.needs?.ask).needs;
  assert.equal(autoApply?.wouldApply,false);
  assert.match(autoApply.reason,/requirement conflict/);
  assert.match(asked.why,/Z timestamps are dated items/);
  assert.equal(asked.review.verdict,'conflict');
  assert.match(asked.suggestions.find(item=>item.recommended).why,/Preserves the current rules/);
  assert.equal(result.reports.decided,undefined,'nothing was decided without the owner');
  assert.doesNotMatch(developer.at(-1),/Classify Z observations/);
});
