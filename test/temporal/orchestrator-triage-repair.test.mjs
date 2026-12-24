import '../require-harness.ts';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {acceptance,answerOnce,fixtureTriageCommands,ruling,triageScenario} from './orchestrator-triage-case.mjs';
import {recordFindingsRulings,revokeTicketDecision} from '../../src/temporal/activities.mjs';
import {LEDGER_HEADER} from '../../src/checks/findings-ledger.ts';
import {livePatchIds} from '../../src/temporal/live-patches.ts';

test('Developer and Verifier prompts retain old owner rulings on a rerun and repair',{timeout:120_000},async t=>{
  const rulings=Array.from({length:25},(_,index)=>`Apply export rule ${index+1}.`);
  const {result,developer,verifier}=await triageScenario(t,{...fixtureTriageCommands,
    roundFindings:[{finding:'The export drops a column.',readingPoint:'writeExport'}],
    seedLedger:async location=>{
      for(const [index,summary] of rulings.entries())
        await recordFindingsRulings(location,{instructions:[summary],briefRevision:index+2,run:'earlier-run',decision:`D${index+1}`});
      // The owner superseded rules 2 and 3 with rules 24 and 25.
      await revokeTicketDecision(location,'D2');
      await revokeTicketDecision(location,'D3');
    }});
  assert.equal(result.verification.pass,true);
  assert.equal(developer.length,2);
  assert.equal(verifier.length,2);
  for(const prompt of [...developer,...verifier]){
    const view=JSON.parse(prompt.split('\n').find(line=>line.startsWith('{"omitted":')));
    assert.deepEqual(view.entries.filter(entry=>entry.status==='settled-by-owner').map(entry=>entry.summary),
      rulings.filter((_,index)=>index!==1&&index!==2));
    assert.doesNotMatch(prompt,/Apply export rule [23]\./);
  }
});

// Polling every millisecond revokes the decision before its amendment is applied (#799); the default revokes it later.
for(const [timing,pollMs] of [['',200],[' before its ruling is applied',1]])
test(`orchestrator triage: Override revokes the decision by id${timing}, restores the brief and returns the ticket to the owner`,{skip:herdrCoreSkip,timeout:300_000},async t=>{
  let revoked=false,answered=false;
  const {result,developer}=await triageScenario(t,{acceptProposals:true,passWhen:'Owner: keep the acceptance as written.',pollMs,
    drive:async(handle,reports)=>{
      const active=reports.decided?.find(item=>item.status==='active');
      if(!revoked&&active){
        revoked=true;
        // Shows whether the revoke raced the ruling's amendment (the #799 path) or followed it.
        const {pendingAmendments}=await handle.query('controlState');
        t.diagnostic(`pending amendments at revoke: ${pendingAmendments}`);
        if(pollMs===1)assert.ok(pendingAmendments>0,'the revoke lands before the ruling is applied');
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
  const last=developer.at(-1),at=last.indexOf('Settled by the owner');
  assert.equal(at,-1,`the effective brief no longer contains the revoked ruling: ${JSON.stringify(last.slice(Math.max(0,at-400),at+400))}`);
  assert.match(developer.at(-1),/Owner: keep the acceptance as written\./);
});

test('a contradiction after a ruling goes directly to the owner without a second triage turn',{timeout:300_000},async t=>{
  const {result,triages,seen,verifier}=await triageScenario(t,{acceptProposals:true,...fixtureTriageCommands,
    passWhen:'stands; judge its class by it.',contradict:true,
    drive:answerOnce(suggestions=>suggestions.find(item=>item.label==='Keep the decision'))});
  assert.ok(verifier.some(input=>/Settled by the owner/.test(input)),'the Verifier reviewed under the ruling');
  assert.equal(triages.length,1);
  // The first question is the ruling itself (#970); the contradiction is the next one.
  const asked=seen.find(reports=>reports.needs?.ask&&reports.needs.kind!=='replan').needs;
  assert.equal(asked.kind,'decision');
  assert.ok(asked.reason.includes(acceptance[0]));
  assert.match(asked.ask.question,/Keep or revoke decision/);
  assert.equal(result.reports.decided.length,1);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
});

test('orchestrator triage: an undefined term skips repair and one malformed answer is corrected',{timeout:120_000},async t=>{
  const {result,triages,developer}=await triageScenario(t,{...fixtureTriageCommands,undefinedTerm:true,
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

test('a decision revoked after its ruling was applied leaves the contribution input too (#816)',{skip:herdrCoreSkip,timeout:300_000},async t=>{
  let revoked=false,answered=false;
  const {result,contributor}=await triageScenario(t,{acceptProposals:true,passWhen:'Owner: keep the acceptance as written.',contributionFinding:{pass:true},
    drive:async(handle,reports,root)=>{
      const active=reports.decided?.find(item=>item.status==='active');
      // Revoke only once the contribution has run with the ruling; slow runners apply it before the contribution starts.
      const received=()=>{
        const file=join(root,'contributor-inputs.jsonl');
        return existsSync(file)&&readFileSync(file,'utf8').includes('Settled by the owner');
      };
      if(!revoked&&active&&(await handle.query('controlState')).pendingAmendments===0&&received()){
        revoked=true;
        await handle.executeUpdate('revokeDecision',{args:[{decision:active.id,expectedRevision:reports.controlRevision}]});
        return true;
      }
      if(revoked&&!answered&&reports.needs?.ask){
        answered=true;
        const keep=reports.needs.ask.suggestions.find(item=>item.label==='Keep the acceptance');
        await handle.executeUpdate('answerHold',{args:[{hold:reports.needs.id,answer:keep.id,expectedRevision:reports.controlRevision}]});
        return true;
      }
      return false;
    }});
  assert.equal(revoked&&answered,true);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
  assert.ok(contributor.some(input=>input.includes('Settled by the owner')),'the contribution received the ruling before the revoke');
  const last=contributor.at(-1);
  assert.doesNotMatch(last,/Settled by the owner/,'the revoked ruling stays out of the contribution input');
  assert.match(last,/Owner: keep the acceptance as written\./);
  assert.equal(result.amendment.instructions.some(text=>/Settled by the owner/.test(text)),false,'the ticket outcome omits the revoked ruling (#817)');
});

for(const [variant,contributionFinding] of [['',undefined],[' of a contribution',{pass:true}]])
test(`a pause and resume keeps the open revoked-decision hold${variant} (#834)`,{skip:herdrCoreSkip,timeout:300_000},async t=>{
  let revoked=false,paused=false,answered=false,revokedHold;
  const {result,developer,contributor}=await triageScenario(t,{acceptProposals:true,passWhen:'Owner: keep the acceptance as written.',contributionFinding,
    drive:async(handle,reports)=>{
      const active=reports.decided?.find(item=>item.status==='active');
      if(!revoked&&active&&(await handle.query('controlState')).pendingAmendments===0){
        revoked=true;
        await handle.executeUpdate('revokeDecision',{args:[{decision:active.id,expectedRevision:reports.controlRevision}]});
        return true;
      }
      if(paused&&!answered&&reports.needs)assert.match(reports.needs.reason,/revoked decision D-/,'after resume the ticket asks the revoke question again');
      if(!revoked||answered||!/revoked decision D-/.test(reports.needs?.reason??''))return false;
      if(!paused){
        paused=true;revokedHold=reports.needs.id;
        await handle.signal('pause');
        for(let i=0;i<200&&(await handle.query('controlState')).phase!=='Paused';i++)await new Promise(resolve=>setTimeout(resolve,50));
        assert.equal((await handle.query('controlState')).phase,'Paused');
        await handle.signal('resume');
        return true;
      }
      answered=true;
      const keep=reports.needs.ask.suggestions.find(item=>item.label==='Keep the acceptance');
      await handle.executeUpdate('answerHold',{args:[{hold:reports.needs.id,answer:keep.id,expectedRevision:reports.controlRevision}]});
      return true;
    }});
  assert.equal(revoked&&paused,true);
  assert.equal(answered,true,'after resume the ticket still asks the revoke question');
  assert.ok(revokedHold);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
  assert.match((contributionFinding?contributor:developer).at(-1),/Owner: keep the acceptance as written\./);
});

// #1156: a contribution keeps its ledger itself, so a restart lost the owner's approval and its Verifier refused the rule change.
for(const [release,livePatches,told,automatic] of [['a current',livePatchIds,true],['an older',['keep-review-notes'],false],['a current',livePatchIds,false,true]])
test(`a contribution of ${release} release that restarts ${told?'still tells':'does not tell'} its Verifier which rule the owner let it change${automatic?' when the Orchestrator ruled it itself':''} (#1156)`,{timeout:180_000},async t=>{
  const instruction='Change the recorded rule 10: the helper may write too.';
  const {result,contributionVerifier}=await triageScenario(t,{roundFindings:[],contributionFinding:{pass:true,livePatches,amendments:{instructions:[instruction],applied:1,...(automatic?{automatic:[instruction]}:{})}}});
  assert.equal(result.verification.pass,true);
  const ledger=contributionVerifier[0].split(LEDGER_HEADER)[1]?.split('\n',1)[0];
  assert.equal(!!ledger&&JSON.parse(ledger).entries.some(entry=>entry.summary===instruction&&entry.status==='settled-by-owner'),told);
});
