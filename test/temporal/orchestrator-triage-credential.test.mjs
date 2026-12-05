import '../require-harness.ts';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ruling,triageScenario} from './orchestrator-triage-case.mjs';

const credential={...ruling,title:'Bound credential representations',mechanism:'boundary: credential reader',
  rule:'Inspect only plain text, escaped JSON and UTF-32.',readingPoint:'The credential reader owns the covered formats.',
  test:'Check the three formats through import and inspect the resulting diagnostic.',verifier:'Confirm a credential does not enter a diagnostic.',
  verifierScope:'Check the listed inbound formats through import.',narrows:'the set of inbound encodings',nowRejected:[],
  problemSummary:'A credential reached an import diagnostic.',proposalSummary:'Check three inbound encodings.',
  scope:{risk:'security',forms:['plain text','escaped JSON','UTF-32'],outOfScope:'Other encodings are refused.',
    residualRisk:'Unsupported encodings could contain credential-like text.'}};
const credentialTicket={className:credential.mechanism,term:'credential encoding',finding:'An encoded credential reached an import diagnostic.',
  ticketOutcome:'Import credentials safely',ticketAcceptance:['Imported credentials stay out of diagnostics.']};

test('Triage rejects an open-ended credential rule twice before holding for the owner',{skip:herdrCoreSkip,timeout:120_000},async t=>{
  let held=false;
  const {result,triages,reviews,developer}=await triageScenario(t,{boundRoles:true,undefinedTerm:true,...credentialTicket,
    decision:{...credential,rule:'Inspect any representation the application reads.'},passWhen:'Owner: keep the current credential limits.',
    drive:async(handle,reports)=>{
      if(held||!reports.needs)return false;
      held=true;
      await handle.signal('amend','Owner: keep the current credential limits.');
      return true;
    }});
  assert.equal(held,true);
  assert.equal(result.verification.pass,true);
  assert.equal(triages.length,2);
  assert.equal(triages[1].previousError,'unbounded');
  assert.deepEqual(reviews,[]);
  assert.ok(developer.every(input=>!input.includes('Inspect any representation')));
});

test('a repeated credential finding after a ruling uses the remaining rounds before asking the owner',{skip:herdrCoreSkip,timeout:120_000},async t=>{
  let answered=false;
  const {result,triages,reviews,verifier}=await triageScenario(t,{boundRoles:true,undefinedTerm:true,...credentialTicket,
    decision:context=>context.afterRuling?{...credential,scopeDecision:true,nowAccepted:['CSV quote doubling'],
      rule:'Inspect plain text, escaped JSON, UTF-32 and CSV with doubled quotation marks.',
      scope:{...credential.scope,forms:[...credential.scope.forms,'CSV quote doubling']}}:credential,
    passWhen:'Owner: keep the acceptance as written.',drive:async(handle,reports)=>{
      const needs=reports.needs;
      if(!needs||answered)return false;
      assert.equal(needs.kind,'replan');
      assert.equal(needs.ask,undefined);
      answered=true;
      await handle.signal('amend','Owner: keep the acceptance as written.');
      return true;
    }});
  assert.equal(result.verification.pass,true);
  assert.deepEqual(triages.map(ctx=>ctx.afterRuling===true),[false]);
  assert.equal(verifier.length,6,'five rejections and a pass under the owner amendment');
  assert.equal(reviews.length,1);
  assert.equal(result.reports.decided.length,1);
});
