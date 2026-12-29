import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {answersTo,ownerQuestion,questionKinds,type EarlierQuestion,type OpenQuestion} from '../src/contracts/owner-question.ts';
import {dashboardView,goalView,type DashboardView,type Need} from '../src/dashboard/dashboard-model.ts';
import {buildSuperagentBrief} from '../src/superagent/superagent-brief.ts';
import {watchObservation} from '../src/superagent/watch-events.ts';
import {nextLoopAction} from '../src/work/loop-controller.ts';
import {givesOwnerAnswer} from '../src/work/temporal-assignment-status.ts';
import {ownerCases} from '../tools/dashboard/view.js';
import {NOW,context,event,goal,outcome,ticket} from './dashboard-facts.ts';
import {nonsense,samples,type QuestionSample} from './owner-question-samples.ts';
import {fixture,install} from './superagent-fixture.ts';
// @ts-expect-error The oracle is a plain module shared with the Temporal scenarios.
import {questionProblems} from './temporal/owner-question-oracle.mjs';

/** The page of a request that asks this, as the workflow reports it. */
function shown(sample:QuestionSample,question:EarlierQuestion&{id:string}):DashboardView{
  if(sample.by==='goal')return dashboardView([goalView(goal({aggregateHold:{...question,wholeGoal:true},outcomes:[outcome({key:'capture',ticket:ticket('42'),events:[event('Working',9)]})]}),NOW)],context);
  return dashboardView([goalView(goal({outcomes:[outcome({key:'capture',ticket:ticket('42'),events:[event('Working',9),event('NeedsOwner',1,'a/developer',{detail:question.reason})],
    needs:question,...(sample.by==='goal-ticket'?{parentHold:{kind:question.kind,id:question.id}}:{})})]}),NOW)],context);
}
const needOf=(view:DashboardView):Need=>view.needsYou[0]!.need!;
const ways=(need:Need)=>need.suggestions.map(item=>[item.action,item.outcome,item.hold,item.answer]);

test('the list of kinds is whole, and each kind says who may answer it and how',()=>{
  assert.deepEqual(samples.map(([kind])=>kind).toSorted(),questionKinds.toSorted());
  for(const [kind,{now,again,words}] of samples){
    assert.equal(now.cause.kind,kind);
    const answers=answersTo(now);
    assert.deepEqual(answers.filter(item=>item.way==='offered').map(item=>item.id),(now.ask?.suggestions??[]).map(item=>item.id),kind);
    assert.deepEqual(answers.flatMap(item=>item.way==='recheck'||item.way==='go-on'?[item.way]:[]),again?[again]:[],kind);
    assert.equal(answers.some(item=>item.way==='ruling'),words,kind);
    assert.ok(answers.length,kind+' can be answered');
  }
});

for(const [kind,sample] of samples)test(`the page, the event and the brief say the same about a question: ${kind}`,t=>{
  const view=shown(sample,sample.now),need=needOf(view),{id}=sample.now,offered=(sample.now.ask?.suggestions??[]).map(item=>item.id);
  const others=answersTo(sample.now).flatMap(item=>item.way==='offered'&&item.by!=='owner'?[item.id]:[]);
  assert.equal(need.id,id);
  assert.deepEqual(questionProblems(view),[],'the check that the day in the life makes agrees');
  // The page: every offered answer and the Re-check it takes, no other, and always a way to talk about it.
  const actions=(name:string)=>need.suggestions.filter(item=>item.action===name);
  assert.deepEqual(actions('amend').map(item=>item.answer).toSorted(),offered.toSorted());
  assert.equal(actions('recheck').length,sample.again?1:0,JSON.stringify(need.suggestions));
  assert.ok(actions('compose').length,'the owner can ask about it');
  for(const item of [...actions('amend'),...actions('recheck')])assert.equal(item.hold,id,item.label+' names the question it answers');
  const [card]=ownerCases(view.needsYou[0]!);
  assert.equal(card?.attention,true);
  // The event.
  const {candidates}=watchObservation(view),asked=candidates.find(item=>item.hold===id)!;
  assert.ok(asked,JSON.stringify(candidates));
  assert.deepEqual([asked.holdType,asked.event.kind],[sample.by==='goal'?'final-review':'ticket','needs-owner']);
  // The brief, for the owner and for each kind of superagent.
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'p'});
  const at=NOW,actor={name:'lookout',run:randomUUID()};
  queue.observe({time:new Date(at).toISOString(),complete:true,active:['g1'],uncertain:[],candidates:[asked]});
  const name=superagents.snapshot(at).events.find(item=>item.event.goal==='g1')!.event.id;
  const read=(who?:typeof actor)=>buildSuperagentBrief(superagents,name,who,view,[],at+1);
  const contradicts=kind==='contradiction';
  const check=(who:typeof actor|undefined,rights:{own:boolean;amend:boolean},label:string)=>{
    const brief=read(who);
    assert.deepEqual(brief.waitsFor,sample.now.cause,label);
    assert.deepEqual(brief.proposal?.suggestions.map(item=>item.id)??[],rights.own?offered:others,label+': offered answers');
    if(sample.by==='ticket'&&!rights.own&&others.length<offered.length)assert.match(brief.ruling??'',/is not listed here\. Escalate the hold/,label+': it hears that the owner has more answers');
    assert.equal(brief.ways.some(way=>way.answer==='recheck'),!!sample.again&&(!contradicts||rights.own||rights.amend),label+': Re-check');
    assert.equal(brief.recheckWithheld,false);
    if(sample.by!=='goal')assert.equal(brief.rulingRefused,!sample.words,label+': words of the owner');
    if(rights.own&&!sample.words&&sample.by!=='goal')assert.match(brief.ruling??'',/takes one of its offered answers/);
  };
  check(undefined,{own:true,amend:true},'the owner');
  check(actor,{own:false,amend:false},'a superagent without authority');
  superagents.setPermissionsAndOwnerProjects('lookout',['amend'],[],[],at);
  check(actor,{own:false,amend:true},'a superagent that may amend');
  superagents.setPermissionsAndOwnerProjects('lookout',[],['amend'],['p'],at);
  check(actor,{own:true,amend:false},'a superagent with owner authority');
});

test('a Re-check that would fail the same way is offered nowhere',t=>{
  const sample={...samples.find(([kind])=>kind==='final-review')![1],by:'ticket' as const},question:OpenQuestion={...sample.now,recheckWithheld:true,wholeGoal:undefined,
    ask:{question:'Integrate on its pass?',why:'It asks again.',suggestions:[{id:'A1',label:'Integrate',consequence:'Delivers.',amendment:'Owner: integrate.',acceptFinalReview:true}]}};
  const view=shown(sample,question),need=needOf(view);
  assert.deepEqual(need.suggestions.filter(item=>item.action==='recheck'),[]);
  assert.deepEqual(need.suggestions.filter(item=>item.action==='amend').map(item=>item.answer),['A1']);
  assert.ok(!view.needsYou[0]!.actions.includes('recheck'));
  const asked=watchObservation(view).candidates.find(item=>item.hold===question.id)!;
  assert.match(asked.event.reason!,/Re-check would fail the same way/);
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'p'});
  queue.observe({time:new Date(NOW).toISOString(),complete:true,active:['g1'],uncertain:[],candidates:[asked]});
  const brief=buildSuperagentBrief(superagents,superagents.snapshot(NOW).events[0]!.event.id,undefined,view,[],NOW+1);
  assert.deepEqual([brief.recheckWithheld,brief.ways.filter(way=>way.answer==='recheck')],[true,[]]);
});

test('the answers of a triage question that change more than the ticket are the owner\'s',()=>{
  const offered=(id:string,extra={})=>({id,label:id,consequence:'.',amendment:'Owner: '+id+'.',...extra});
  const question:OpenQuestion={id:'H1',kind:'replan',cause:{kind:'repeated-finding',rounds:3},reason:'Again.',ask:{question:'Which?',suggestions:[offered('rule',{decision:{kind:'rule'}}),offered('go on'),
    offered('narrow',{decision:{kind:'narrow'}}),offered('split',{decision:{kind:'split'}}),offered('revoke',{revoke:'D-12345678',amendment:''}),
    offered('invariant',{amendment:'Change the recorded invariant 3: rounded up.'}),offered('accept',{acceptFinalReview:true})]}};
  assert.deepEqual(answersTo(question).flatMap(item=>item.way==='offered'?[[item.id,item.by]]:[]),[['rule','answer'],['go on','answer'],
    ['narrow','owner'],['split','owner'],['revoke','owner'],['invariant','owner'],['accept','owner']]);
  // Owner authority sends such an answer as the owner's, and only the one that was read.
  assert.equal(givesOwnerAnswer(question,'H1',{answer:'rule',decision:'Owner: rule.'}),false);
  assert.equal(givesOwnerAnswer(question,'H1',{answer:'narrow',decision:'Owner: narrow.'}),true);
  assert.equal(givesOwnerAnswer(question,'H1',{answer:'revoke',decision:'revoke'}),true);
  assert.equal(givesOwnerAnswer(question,'H2',{answer:'narrow',decision:'Owner: narrow.'}),false,'another question');
  assert.throws(()=>givesOwnerAnswer(question,'H1',{answer:'narrow',decision:'Owner: something else.'}),/The answer changed/);
});

test('a part of a ticket that waits for something outside says what has to be true, and offers no Go on that would be refused',()=>{
  const question:OpenQuestion={id:'H1',kind:'decision',cause:{kind:'outside-missing',condition:'shelf-lint runs.'},reason:'Contribution part: shelf-lint is not installed.',
    findings:['shelf-lint is not installed.'],ask:{question:'Run this part again?',suggestions:[{id:'A1',label:'Run the part again',consequence:'It runs again.',amendment:'Owner: run it again.'}]}};
  const view=shown({now:question,before:question,words:true,by:'ticket'},question),need=needOf(view);
  assert.deepEqual(need.findings,['Not there yet. Before you answer, this has to be true: shelf-lint runs.']);
  assert.deepEqual(need.suggestions.filter(item=>item.action==='recheck'),[]);
  assert.doesNotMatch(view.needsYou[0]!.outcomes[0]!.next??'',/Go on/);
  const {ask:_ask,...unasked}=question,bare=needOf(shown({now:unasked,before:unasked,words:true,by:'ticket'},unasked));
  assert.deepEqual(bare.suggestions.filter(item=>item.action==='recheck'),[]);
});

test('a proof that is lost is named, also where a workflow of release 1.5.8 recorded it only in the reason',()=>{
  const recorded={historicalOnly:true,decision:'Owner decision needed: the only remaining finding is evidence that no candidate change can produce (F3: the 2019 filing is no longer served). Accept another.'};
  const action=(extra={})=>nextLoopAction({stage:'ledger',hasReview:true,contradictionEnabled:true,recorded:{...recorded,...extra}} as unknown as Parameters<typeof nextLoopAction>[0]) as unknown as {hold:OpenQuestion};
  assert.deepEqual(action().hold.cause,{kind:'evidence-lost',finding:'F3: the 2019 filing is no longer served'});
  assert.deepEqual(action({unprovable:'F4: gone'}).hold.cause,{kind:'evidence-lost',finding:'F4: gone'});
});

test('a question in words that mean nothing is answered in the same ways: only its wording changes',()=>{
  for(const [kind,sample] of samples){
    const plain=needOf(shown(sample,sample.now)),odd=needOf(shown(sample,nonsense(sample.now)));
    assert.deepEqual([odd.kind,odd.id,odd.ticket,ways(odd)],[plain.kind,plain.id,plain.ticket,ways(plain)],kind);
  }
});

test('a question that release 1.5.8 asked is read as the same question, once and in one place',()=>{
  // These kept no fact of their own in 1.5.8; the ways to answer them are the same.
  const unnamed=new Set(['merge-not-started','rejected','ruling-did-not-hold','decision-contradicted','decision-revoked','narrowing','target-conflict','nothing-to-deliver','verifier-lost','developer-lost']);
  for(const [kind,sample] of samples){
    const read=ownerQuestion({...sample.before,...(sample.by==='goal'?{wholeGoal:true as const}:{})});
    if(!unnamed.has(kind))assert.deepEqual(read.cause,sample.now.cause,kind);
    assert.deepEqual(answersTo(read),answersTo(sample.now),kind);
    assert.deepEqual(ownerQuestion(read),read,kind+': read again, it stays the same');
    const now=needOf(shown(sample,sample.now)),before=needOf(shown(sample,sample.before));
    assert.deepEqual(ways(before),ways(now),kind);
    if(!unnamed.has(kind)&&kind!=='check-failed')assert.deepEqual(before,now,kind);
  }
});

test('nothing but the shared record decides how a question is answered, and the places that still look at its fields only get fewer',()=>{
  const root=fileURLToPath(new URL('../',import.meta.url));
  const files=['src/dashboard','src/superagent','src/work','src/contracts','src/checks','src/temporal','tools/dashboard'].flatMap(folder=>readdirSync(join(root,folder),{recursive:true,encoding:'utf8'})
    .filter(file=>/\.(?:ts|js|mjs)$/.test(file)&&!file.includes('node_modules')).map(file=>folder+'/'+file.replaceAll('\\','/')))
    .filter(file=>file!=='src/contracts/owner-question.ts'&&file!=='src/contracts/owner-wait.ts');
  // Only owner-question.ts reads the old fields of a question. The `goOn` of owner-wait.ts is a wait's own.
  const earlier=/(?<!cause\??)\.(?:needsOwner|finalReviewResumeCondition|conflictRules|lastAnswer)\b/;
  // A look at one of these fields decides again what answersTo says already. Lower a number when you remove one; never raise it.
  const allowed:Record<string,number>={'src/superagent/superagent-brief.ts':3,'src/superagent/superagent-cli.ts':1,'src/superagent/watch-events.ts':2,'src/work/temporal-assignment-status.ts':1,'src/dashboard/dashboard-superagent.ts':1};
  const found:Record<string,number>={};
  for(const file of files){
    const text=readFileSync(join(root,file),'utf8');
    if(file.startsWith('src/temporal/'))continue;
    assert.ok(!earlier.test(text),file+' reads a question of an earlier release');
    const count=text.match(/\.(?:recheckWithheld|goOn|rulingRefused)\b/g)?.length;
    if(count)found[file]=count;
  }
  assert.deepEqual(found,allowed);
});
