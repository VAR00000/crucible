import '../require-harness.ts';
import {testModel} from '../../src/test-model.ts';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {noConflict,ruling,triageScenario} from './orchestrator-triage-case.mjs';

const rulingCases=[
  {term:'fast architecture check name resolution',finding:'The lint missed an annotated assignment.',
    criterion:'An adapter owns external access. The fast architecture check guards the ordinary Python binding forms.',
    rule:'Resolve names using Python symtable scopes.',
    forms:['direct import','import alias','annotated assignment','enclosing-scope binding','parameter binding'],
    outOfScope:'Adversarial dynamic indirection is outside static lint coverage and still subject to the behavioral check.',
    result:'The fast check resolves the annotated assignment in its Python scope.'},
  {term:'labelled wire credit',finding:'A Northwire credit after the story body was counted as independent corroboration.',
    criterion:'Credited Northwire or Metro Press wire copy counts as one source.',
    rule:'Recognize bounded Northwire and Metro Press credit tokens. Position, label, delimiter, prefix and suffix no longer matter.',
    predicate:'The normalized credit contains the standalone token Northwire or the adjacent tokens Metro Press',
    outOfScope:'Lookalike substrings do not count as credits.',
    result:'The Northwire copy after the body counts as one wire source.'},
  {term:'one sentence',finding:'A standfirst with an abbreviation passed as one sentence.',
    criterion:'A standfirst must be one sentence.',
    rule:'Require one terminal mark. Refuse internal full stops except between digits.',
    predicate:'The standfirst has one terminal punctuation mark and no other full stops outside digit pairs',
    outOfScope:'Abbreviations with a full stop outside digit pairs are refused.',
    result:'The standfirst with an abbreviation is rejected.'},
];
for(const example of rulingCases)test(`A conservative ruling clears ${example.term} on distinct executed model families`,{skip:herdrCoreSkip,timeout:120_000},async t=>{
  const proposal={...ruling,title:example.term,mechanism:`boundary: ${example.term}`,rule:example.rule,
    readingPoint:`One reader for ${example.term}.`,test:`Generate cases through the real entry point. ${example.result}`,
    verifier:example.result,verifierScope:`Check the stated scope of ${example.term}.`,narrows:`the cases covered by ${example.term}`,
    nowRejected:[],acceptanceLinesTouched:[example.criterion],problemSummary:example.finding,proposalSummary:example.rule,
    scope:{risk:'ordinary',outOfScope:example.outOfScope,...(example.forms?{forms:example.forms}:{test:{domain:example.term,predicate:example.predicate}})}};
  const {result,reviews,launched,developer}=await triageScenario(t,{decision:proposal,boundRoles:true,undefinedTerm:true,
    className:proposal.mechanism,term:example.term,finding:example.finding,ticketOutcome:example.criterion,ticketAcceptance:[example.criterion],
    review:{...noConflict,citations:[example.criterion],cases:[{finding:'F1',decided:example.result}]},
    drive:(_handle,reports)=>{assert.equal(reports.needs,undefined,JSON.stringify(reports.needs));}});
  assert.equal(result.verification.pass,true);
  assert.deepEqual(launched.map(({cli,model})=>[cli,model]),[['codex',testModel.modelId],['claude','claude-haiku-5-5']]);
  assert.ok(launched[1].args.includes('--model')&&launched[1].args.includes('claude-haiku-5-5'));
  const [record]=result.reports.decided;
  assert.ok(reviews[0].prompt.includes(record.text)&&developer.at(-1).includes(record.text));
  assert.deepEqual(record.review.models,{proposer:'codex:sol',reviewer:'claude:haiku'});
});
