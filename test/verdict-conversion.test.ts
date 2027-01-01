// The two places where Crucible itself turns a rejection into a pass: each condition alone has to keep the rejection.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {applyFileScope,classifyCaseFindings,hasFileScopeFinding,emptyLedger,recordRejection} from '../src/checks/findings-ledger.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../src/checks/invariant-verdict.ts';
import {LESSONS_FILE} from '../src/checks/lessons.ts';
import {sourceVerdict} from '../src/checks/source-verdict.ts';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {ledgerFindings,mergeRejections,withCheckFailure} from '../src/temporal/ticket-decisions.ts';
import {repairMark} from '../src/temporal/ticket-run-steps.ts';
import type {Verification} from '../src/temporal/invocation-types.ts';

const lesson={summary:'Changed files',scopeFiles:[LESSONS_FILE]};

test('only a rejection for nothing but an allowed lesson becomes a pass',()=>{
  const rejected={pass:false,summary:'Changed files',findings:[lesson],criteria:[{met:true}]};
  const passed=applyFileScope(rejected,true);
  assert.deepEqual([passed.pass,passed.findings,passed.summary],[true,[],'Passed independent verification.']);
  assert.equal(applyFileScope({...rejected,criteria:undefined},true).pass,true);
  assert.equal(applyFileScope({...rejected,mvpReview:{findings:[{classification:'FOLLOW-UP',summary:'Later'}]}},true).pass,true,'a note does not hold it back');
  assert.equal(applyFileScope({...rejected,findings:[lesson,' ']},true).pass,true,'a blank line says nothing');
  const blocker={classification:'BLOCKER',summary:'It fails'};
  for(const [name,change] of [
    ['another finding',{findings:[lesson,'The total is wrong']}],
    ['a finding without readable words',{findings:[lesson,{files:['src/a.ts'],detail:{text:'broken'}}]}],['an empty finding',{findings:[lesson,{}]}],['no finding at all',{findings:[lesson,null]}],
    ['findings that are no list',{findings:'The total is wrong',mvpReview:{findings:[{classification:'BLOCKER',...lesson}]}}],
    ['another file',{findings:[{...lesson,scopeFiles:[LESSONS_FILE,'extra.txt']}]}],
    ['an unmet criterion',{criteria:[{met:true},{met:false}]}],
    ['a blocker in the review',{mvpReview:{findings:[blocker]}}],
  ] as const)assert.equal(applyFileScope({...rejected,...change},true).pass,false,name);
  assert.equal(applyFileScope(rejected,false).pass,false,'the lesson is not allowed here');
  const plain={pass:false,findings:['The total is wrong',{scopeFiles:[]},{scopeFiles:[' ']},{scopeFiles:'a'},{scopeFiles:['a',' ']},{scopeFiles:['a',7]}]};
  assert.equal(applyFileScope(plain,true),plain,'a verdict without such a finding stays as it is');
});

test('the finding that stays names only the files outside the scope, and its notes keep pointing at it',()=>{
  const files=[LESSONS_FILE,'extra.txt','extra.txt'],text='Files outside the brief scope: extra.txt';
  const result=applyFileScope({pass:false,summary:'old',findings:[lesson,'First',{summary:'old',scopeFiles:files}],
    ledger:[{finding:1,class:'gone'},{finding:2,class:'kept'},{finding:3,class:'scope'}],
    mvpReview:{version:1,findings:[{classification:'BLOCKER',summary:'old',scopeFiles:files},{classification:'FOLLOW-UP',summary:'note',scopeFiles:files}]}},true);
  assert.deepEqual(result.findings,['First',{summary:text,scopeFiles:['extra.txt']}]);
  assert.deepEqual((result.ledger as {finding:number;class:string}[]).map(note=>[note.finding,note.class]),[[1,'kept'],[2,'scope']]);
  assert.deepEqual(result.mvpReview,{version:1,findings:[{classification:'BLOCKER',summary:text,scopeFiles:['extra.txt']},{classification:'FOLLOW-UP',summary:'note',scopeFiles:files}]});
  assert.equal(result.summary,'First');
  assert.equal(applyFileScope({pass:false,findings:[{summary:'old',scopeFiles:['extra.txt']}]},false).summary,text,'its words come from the files, not from the Verifier');
  assert.equal(applyFileScope({pass:false,findings:[lesson],mvpReview:{findings:[{classification:'BLOCKER',summary:'It fails'}]}},true).summary,'It fails');
  for(const [verdict,found] of [[{findings:['x',lesson]},true],[{mvpReview:{findings:[lesson]}},true],[{findings:['x'],mvpReview:null},false],[{findings:lesson},false],[{},false]] as const)
    assert.equal(hasFileScopeFinding(verdict),found,JSON.stringify(verdict));
});

test('findings become notes only when every condition holds, and each one alone keeps the rejection',()=>{
  const cases='```crucible-cases\n{"cases":[{"id":"expected","text":"Read it"}]}\n```';
  const input=(outcome=cases,acceptance:unknown=['Read it','Report it'])=>ROLE_ASSIGNMENT+JSON.stringify({role:'verifier',outcome,acceptance})+ROLE_EVIDENCE;
  const note={summary:'Another input is refused',case:'none'},criteria=[{met:true},{met:true}];
  const verdict={pass:false,summary:'Rejected',findings:[note],criteria};
  const converted=classifyCaseFindings(verdict,input());
  assert.deepEqual(converted.notes,[note.summary]);
  assert.deepEqual(converted.verdict,{pass:true,summary:undefined,findings:[],ledger:[],criteria});
  const same={...note,classification:'BLOCKER',basis:'mechanics'},later={classification:'FOLLOW-UP',summary:'Later'};
  assert.deepEqual(classifyCaseFindings({...verdict,mvpReview:{version:1,findings:[same,later]}},input()).verdict.mvpReview,{version:1,findings:[later]});
  for(const [name,change] of [
    ['no result',{pass:undefined}],['no criteria',{criteria:undefined}],['empty criteria',{criteria:[]}],['a missing criterion',{criteria:[{met:true}]}],
    ['an unmet criterion',{criteria:[{met:true},{met:false}]}],['an unknown criterion',{criteria:[{met:true},{}]}],['an empty criterion',{criteria:[{met:true},null]}],
    ['no findings',{findings:[]}],['findings that are no list',{findings:'x'}],['a sentence',{findings:[note,'It fails']}],['a listed case',{findings:[note,{...note,case:'expected'}]}],
    ['no case',{findings:[{summary:'x'}]}],['nothing said',{findings:[{case:'none'}]}],['a cited criterion',{findings:[note,{...note,summary:'Second'}],ledger:[{finding:1,acceptance:'Read it'}]}],
    ['an acceptance blocker',{mvpReview:{findings:[later,{...same,basis:'acceptance'}]}}],['a blocker of its own',{mvpReview:{findings:[{...same,summary:'Something else'}]}}],
    ['a blocker for a listed case',{mvpReview:{findings:[{...same,case:'expected'}]}}],
  ] as const){
    const changed={...verdict,...change},result=classifyCaseFindings(changed,input());
    assert.equal(result.verdict,changed,name);assert.deepEqual(result.notes,[],name);
  }
  for(const [name,other] of [['no input',undefined],['no cases',input('Read it')],['no acceptance',input(cases,'Read it')],['more acceptance',input(cases,['a','b','c'])],
    ['a case named none',input(cases.replace(']}',',{"id":"none","text":"Other"}]}'))]] as const)assert.equal(classifyCaseFindings(verdict,other).verdict,verdict,name);
});

test('the ledger notes of a large verdict, or of one with findings of the Runner, stay with their own findings',t=>{
  const directory=mkdtempSync(join(tmpdir(),'large-verdict-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  writeFileSync(join(directory,'stdout.log'),'verdict');
  const big=' detail'.repeat(1000),notes=[{finding:1,class:'criterion: run log',readingPoint:'log',historicalUnavailable:true},{finding:2,class:'state: total',readingPoint:'sum'}];
  const result={findings:['Lost log'+big,'Wrong total'+big],ledger:notes},small={findings:['Late date'],ledger:[{finding:1,class:'boundary: date',readingPoint:'date'}]};
  const read=(findings:string[],from:Record<string,unknown>,extra={})=>sourceVerdict({directory},'c1','b',false,findings,from,true,false,extra) as unknown as Verification;
  const record=(verdict:Verification)=>recordRejection(emptyLedger(),{run:'r',round:1,briefRevision:1,candidate:'c1',findings:ledgerFindings(verdict),notes:verdict.ledger??[]});
  const seen=(verdict:Verification)=>record(verdict).ledger.entries.map(entry=>[entry.class,entry.summary.slice(0,11).trim(),entry.status]);
  const large=read(result.findings,result),lost=['criterion: run log','Lost log de','historical-unavailable'],wrong=['state: total','Wrong total','open'];
  assert.deepEqual(large.findings.length,1,'the workflow still carries only a fixed sentence');
  assert.deepEqual(seen(large),[lost,wrong]);
  assert.equal(record(large).view.historicalOnly,false);
  assert.deepEqual(seen(mergeRejections(large,read(small.findings,small))),[lost,wrong,['boundary: date','Late date','open']]);
  assert.deepEqual(seen(mergeRejections(read(small.findings,small),large)),[['boundary: date','Late date','open'],lost,wrong]);
  const own=read(['Invariant 2 is violated',...small.findings],small,{runnerFindings:1});
  assert.deepEqual(seen(own),[['unclassified: Invariant 2 is violated','Invariant 2','open'],['boundary: date','Late date','open']]);
  const repeat={...result,ledger:[{...notes[0],repeatOf:'F1'},notes[1]]};
  assert.equal(repairMark(read(repeat.findings,repeat),'verifier').repeats,undefined,'the second finding is new');
  // A failed check beside the review is a finding too, and so is what a very long list leaves out.
  const long='Lost log'+big+big,only=read([long],{findings:[long],ledger:[{...notes[0],repeatOf:'F1'}]});
  assert.deepEqual([record(only).view.historicalOnly,repairMark(only,'verifier').repeats],[true,true]);
  const checked=withCheckFailure(only,{...only,findings:['unit failed'],evidence:[]});
  assert.deepEqual([record(checked).view.historicalOnly,repairMark(checked,'verifier').repeats,checked.ledgerFindings?.length],[false,undefined,2]);
  const many=Array.from({length:60},(_,index)=>`Finding ${index+1}`+big),noted=read(many,{findings:many,ledger:[40,41].map(finding=>({finding,class:`state: ${finding}`}))});
  assert.deepEqual([noted.ledgerFindings?.length,noted.ledgerFindings?.at(-1),noted.ledger?.length],[41,'20 more findings are retained in the verifier invocation.',1]);
});
