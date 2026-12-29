import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {waitAnswers,waitKinds,type WaitCause} from '../src/contracts/owner-wait.ts';
import {withCostHolds,type CostHold} from '../src/dashboard/cost-hold-view.ts';
import {dashboardView,goalView,type GoalFacts,type Need} from '../src/dashboard/dashboard-model.ts';
import {withStallNotices} from '../src/dashboard/dashboard-stall-view.ts';
import {planningQuestion} from '../src/state/planning-question.ts';
import {goalStatus} from '../tools/dashboard/view.js';
import {buildSuperagentBrief} from '../src/superagent/superagent-brief.ts';
import {isOwnerWay} from '../src/superagent/owner-ways.ts';
import {waitReason,waitsOn,watchObservation} from '../src/superagent/watch-events.ts';
import {NOW,at,context,event,goal,outcome,ticket} from './dashboard-facts.ts';
import {planningSamples,shown as planningShown,storedRequest} from './planning-asks.ts';
import {fixture,install} from './superagent-fixture.ts';
// @ts-expect-error The oracle is a plain module shared with the Temporal scenarios.
import {waitProblems} from './temporal/owner-question-oracle.mjs';

type Facts=(says:string)=>Partial<GoalFacts>;
const working=outcome({key:'other',ticket:ticket('9'),events:[event('Working',1)]}),mine=outcome({key:'main',ticket:ticket('8'),events:[event('Working',1)]});
const blocked=(says:string)=>outcome({key:'main',ticket:ticket('8'),receipt:{status:'Blocked',reason:says},events:[event('Working',1)]});
const approval={invocation:'worker',thread:'thread',requestId:1,method:'approval',role:'Developer',command:'npm view left-pad'};
const over={status:'COMPLETED',closedAt:at(1)},offer=(without?:string[])=>({id:'offer',count:1,tickets:[ticket('31')],...(without?{without}:{}),source:{id:without?'g1':'before',title:'Before'}}) as unknown as NonNullable<GoalFacts['dependentContinuation']>;
const cancelled=(more:Partial<GoalFacts>)=>({...over,...more,outcomes:[outcome({key:'root',ticket:ticket('30'),cancelled:true,receipt:{status:'Blocked'}}),
  outcome({key:'next',ticket:ticket('31'),dependencies:['root'],receipt:{status:'Blocked',blockedBy:['root']}})]});
const build=(state:string,minutes:number,detail='')=>event('Waiting for CI',minutes,'a/ci',{detail,ci:{url:'https://github.com/o/r/actions/runs/1',state}} as never);
/** What waits, as the workflow and the records on this computer give it. `says` is what somebody wrote; no way to answer may depend on it. */
const samples:[string,WaitCause,Facts,Partial<CostHold>?][]=[
  ['a used budget',{kind:'budget'},()=>({outcomes:[mine]}),{}],
  ['a budget with room again',{kind:'budget',room:true},()=>({outcomes:[mine]}),{limits:[]}],
  ['a permission request',{kind:'worker-approval'},says=>({outcomes:[{...mine,approval:{...approval,reason:says} as never}]})],
  ['a permission request that is not shown whole',{kind:'worker-approval',declineOnly:true},says=>({outcomes:[{...mine,approval:{...approval,reason:says,declineOnly:true} as never}]})],
  ['a prompt at the terminal',{kind:'worker-prompt'},()=>({outcomes:[{...mine,prompt:{role:'Developer',kind:'permission',at:at(1)}}]})],
  ['a CLI that is signed out',{kind:'signed-out',cli:'claude'},says=>({outcomes:[{...mine,events:[event('Working',30),event('Waiting',9,'a/developer',{detail:says,offline:undefined,signedOut:'claude'})]}]})],
  ['a hosted build that was cancelled',{kind:'build-ended'},says=>({outcomes:[{...mine,events:[event('Working',30),event('Submitted',20),build('running',9),build('ended',5,says)]}]})],
  ['a goal that no worker runs',{kind:'worker-missing'},says=>({workerRecovery:{reason:says,command:'crucible worker'}})],
  ['a paused goal',{kind:'paused'},()=>({paused:'user',outcomes:[mine]})],
  ['work that waits for a provider',{kind:'outside'},says=>({outcomes:[{...mine,events:[event('Waiting',1,'a/developer',{detail:says,resumeAt:at(-20)})]}]})],
  ['a stopped ticket beside others',{kind:'ticket-stopped'},says=>({outcomes:[blocked(says),working]})],
  ['a goal that ended with a stopped ticket',{kind:'ticket-stopped',ended:true,again:true},says=>({...over,outcomes:[blocked(says)]})],
  ['a fault of Crucible',{kind:'crucible-fault',again:true},says=>({outcomes:[{...blocked(says),receipt:{status:'Blocked',reason:says,failureCode:'CRUCIBLE_GUARD_DENIED'}},working]})],
  ['a goal that ended with a fault of Crucible',{kind:'crucible-fault',again:true,ended:true},says=>({...over,outcomes:[{...blocked(says),receipt:{status:'Blocked',reason:says,failureCode:'CRUCIBLE_GUARD_DENIED'}}]})],
  ['a rejected final review',{kind:'final-review-stopped',ended:true},()=>({...over,aggregatePassed:false,outcomes:['first','second'].map(key=>outcome({key,receipt:{status:'Delivered'}}))})],
  ['a ticket behind a cancelled one',{kind:'prerequisite-cancelled',ended:true},()=>cancelled({})],
  ['a ticket that can go on without the cancelled one',{kind:'prerequisite-cancelled',ended:true,goOn:true},()=>cancelled({dependentContinuation:offer(['#30'])})],
  ['the dependants of a delivery',{kind:'dependants-ready'},()=>({...over,outcomes:[outcome({key:'main',ticket:ticket('8'),receipt:{status:'Delivered'}})],dependentContinuation:offer()})],
];
const shown=(facts:Facts,hold?:Partial<CostHold>,says='The words of somebody else.')=>withCostHolds(dashboardView([goalView(goal(facts(says)),NOW)],context),
  hold?[{id:'C1',goal:'g1',ticket:'main',since:at(1),reason:says,...hold}]:[]);
const goalOf=(view:ReturnType<typeof shown>)=>[...view.needsYou,...view.running,...view.history].find(item=>item.id==='g1')!;
const cardsOf=(view:ReturnType<typeof shown>):Need[]=>{const item=goalOf(view);return item.needs??(item.need?[item.need]:[]);};
const ways=(card:Need)=>card.suggestions.map(item=>item.action).filter(action=>action!=='compose'&&action!=='open').map(action=>action==='review'?'approve or decline':action).toSorted();
const listed=(wait:WaitCause)=>[...new Set(waitAnswers(wait).map(item=>item.way==='approve'||item.way==='decline'?'approve or decline':item.way))].toSorted();

test('the list of waits is whole, and each says how it is answered and by whom',()=>{
  assert.deepEqual([...new Set(samples.map(([,wait])=>wait.kind)),'stalled'].toSorted(),waitKinds.toSorted());
  const by=(wait:WaitCause)=>waitAnswers(wait).map(item=>item.way+' by '+item.by);
  assert.deepEqual(by({kind:'budget'}),['recheck by recheck']);
  assert.deepEqual(by({kind:'worker-approval'}),['approve by owner','decline by owner']);
  assert.deepEqual(by({kind:'worker-approval',declineOnly:true}),['decline by owner']);
  assert.deepEqual(by({kind:'ticket-stopped',ended:true,again:true,goOn:true}),['retry by owner','continue-dependants by owner','dismiss by dismiss']);
  // These end elsewhere, so nobody is offered an answer that settles nothing.
  for(const kind of ['worker-prompt','build-ended','worker-missing','paused','stalled','outside'] as const)assert.deepEqual(by({kind}),[],kind);
  assert.deepEqual(by({kind:'signed-out',cli:'codex'}),[]);
});

for(const [name,wait,facts,hold] of samples)test(`the page, the event and the brief say the same: ${name}`,t=>{
  const view=shown(facts,hold),current=goalOf(view),cards=cardsOf(view),card=cards.find(item=>item.wait?.kind===wait.kind)!;
  assert.deepEqual(card?.wait,wait,JSON.stringify(cards));
  assert.deepEqual(ways(card),listed(wait));
  assert.deepEqual(waitProblems(view),[]);
  // Other words change neither the wait nor the answers.
  const odd=cardsOf(shown(facts,hold,'Xq zzv. Paused; Crucible fault, delivered.')).find(item=>item.wait?.kind===wait.kind);
  assert.deepEqual([odd?.wait,odd&&ways(odd)],[wait,ways(card)]);
  const raised=watchObservation(view).candidates.filter(item=>item.event.goal==='g1'&&(item.event.kind==='goal-ended'||waitsOn(item.event,wait)));
  if(!card.attention)return assert.deepEqual(raised.filter(item=>item.event.kind==='needs-owner'),[],'nobody is woken for what ends by itself');
  assert.ok(raised.length,`no event says "${waitReason(wait)}"`);
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'p'});
  queue.observe({time:at(3),complete:true,active:['g1'],uncertain:[],candidates:[]});
  queue.observe({...watchObservation(view),time:at(1)});
  const events=superagents.snapshot(NOW).events.filter(item=>item.event.goal==='g1'&&(item.event.kind==='goal-ended'||waitsOn(item.event,wait)));
  assert.ok(events.length);
  const id=events[0]!.event.id,actor={name:'lookout',run:randomUUID()};
  for(const authority of ['none','recheck','owner'] as const){
    if(authority==='none')superagents.permissions('lookout',[],['recheck']);
    if(authority==='recheck')superagents.permissions('lookout',['recheck'],[]);
    if(authority==='owner')superagents.permissions('lookout',['owner','answer'],[],{project:'p'});
    const brief=buildSuperagentBrief(superagents,id,actor,view,[],NOW,{projectFile:'/p/crucible.json'});
    assert.deepEqual(brief.waitsFor,wait,authority);
    const mayGive=waitAnswers(wait).filter(item=>isOwnerWay(item.way)&&(authority==='owner'||authority==='recheck'&&item.by==='recheck')).map(item=>item.way);
    assert.deepEqual(brief.ways.map(item=>item.answer).toSorted(),mayGive.toSorted(),authority);
  }
  assert.equal(current.id,'g1');
});

test('what the page adds itself says what it is too: a stall, a second goal behind the same sign-in, a plan kept for later',()=>{
  const [,,signedOut]=samples.find(([,wait])=>wait.kind==='signed-out')!,facts=signedOut('Sign in.');
  const two=dashboardView(['g1','g2'].map(id=>goalView(goal({...facts,id}),NOW)),context);
  const cards=[...two.needsYou,...two.running].flatMap(item=>item.needs??(item.need?[item.need]:[]));
  assert.ok(cards.length>1);
  for(const card of cards)assert.deepEqual(card.wait,{kind:'signed-out',cli:'claude'});
  const stalled=withStallNotices(shown(()=>({outcomes:[mine]})),[{event:{id:'S1',goal:'g1',reason:'Nothing changed.'} as never,outcome:'main'}]);
  assert.deepEqual(cardsOf(stalled).map(card=>card.wait),[{kind:'stalled'}]);
  assert.deepEqual(waitProblems(stalled),[]);
  const intake=storedRequest(planningSamples.find(([,kind])=>kind==='continuation-ready')![2]('')),kept=planningShown(planningQuestion(intake)!,intake);
  assert.deepEqual(cardsOf(kept).map(card=>card.wait),[{kind:'dependants-ready'}]);
});

test('a request that a fault of Crucible ended keeps that name where no card stands beside it',()=>{
  const [,,facts]=samples.find(([,wait])=>wait.kind==='crucible-fault'&&wait.ended)!;
  assert.equal(goalStatus(goalOf(shown(facts))).label,'Crucible fault');
  assert.equal(goalStatus(goalView(goal({...facts('x'),dismissed:true} as never),NOW)).label,'Crucible fault');
});

test('nothing but the shared record says what waits: no other reader decides from a step or from the words of an event',()=>{
  const root=fileURLToPath(new URL('../',import.meta.url)),found:string[]=[];
  for(const folder of ['src/dashboard','src/superagent','src/work','tools/dashboard'])for(const file of readdirSync(join(root,folder),{recursive:true,encoding:'utf8'})){
    if(!/\.(?:ts|js|mjs)$/.test(file)||file.includes('node_modules'))continue;
    const text=readFileSync(join(root,folder,file),'utf8');
    if(/\/\^Paus|step\s*===\s*'(?:Crucible fault|Final review blocked|Waits for a cancelled ticket|Paused)'|reason\s*===\s*waitReason/.test(text)&&!(file==='watch-events.ts'))found.push(folder+'/'+file);
  }
  assert.deepEqual(found,[]);
});
