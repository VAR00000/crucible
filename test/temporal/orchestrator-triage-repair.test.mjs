import '../require-harness.ts';
import {herdrCoreSkip,herdrCoreTestSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {acceptance,answerOnce,fixtureTriageCommands,ruling,triageScenario} from './orchestrator-triage-case.mjs';
import {recordFindingsRulings,revokeTicketDecision} from '../../src/temporal/activities.mjs';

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

test('orchestrator triage: Override revokes the decision by id, restores the brief and returns the ticket to the owner',{skip:herdrCoreTestSkip('orchestrator triage: Override revokes the decision by id, restores the brief and returns the ticket to the owner'),timeout:300_000},async t=>{
  let revoked=false,answered=false;
  const {result,developer}=await triageScenario(t,{passWhen:'Owner: keep the acceptance as written.',
    drive:async(handle,reports,root)=>{
      const active=reports.decided?.find(item=>item.status==='active');
      const fs=await import('node:fs'),path=await import('node:path');
      const file=path.join(root,process.env.DIAG_SLOW==='verifier'?'verifier-inputs.jsonl':'developer-inputs.jsonl');
      if(process.env.DIAG_SLOW&&!(fs.existsSync(file)&&fs.readFileSync(file,'utf8').includes('Settled by Orchestrator')))return false;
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
  for(const [i,brief] of developer.entries()){const at=brief.indexOf('Settled by Orchestrator');t.diagnostic(`DIAG dev ${i} len ${brief.length} settled ${at} owner ${brief.indexOf('Owner: keep')} ctx ${JSON.stringify(at<0?'':brief.slice(Math.max(0,at-300),at+80))}`);}
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
  const [decision]=result.reports.decided;
  assert.equal(decision.status,'revoked');
  assert.ok(decision.revokedAt);
  const last=developer.at(-1),at=last.indexOf('Settled by Orchestrator');
  assert.equal(at,-1,`the effective brief no longer contains the revoked ruling (brief ${developer.length} of ${developer.length}, `+
    `decisions ${JSON.stringify(result.reports.decided.map(item=>[item.id,item.status]))}): ${JSON.stringify(last.slice(Math.max(0,at-400),at+600))}`);
  assert.match(developer.at(-1),/Owner: keep the acceptance as written\./);
});

test('a contradiction after a ruling goes directly to the owner without a second triage turn',{timeout:300_000},async t=>{
  const {result,triages,seen,verifier}=await triageScenario(t,{...fixtureTriageCommands,
    passWhen:'stands; judge its class by it.',contradict:true,
    drive:answerOnce(suggestions=>suggestions.find(item=>item.label==='Keep the decision'))});
  assert.ok(verifier.some(input=>/Settled by Orchestrator/.test(input)),'the Verifier reviewed under the ruling');
  assert.equal(triages.length,1);
  const asked=seen.find(reports=>reports.needs?.ask).needs;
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
