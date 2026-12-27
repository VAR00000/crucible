import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {dashboardBanner,type WatchCandidate,type WatchEvent} from '../src/superagent/watch-events.ts';
import {chatMessage} from '../src/superagent/superagent-chat.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import type {WatchQueue} from '../src/superagent/watch-queue.ts';
import {superagentWarningEvents} from '../tools/dashboard/superagent-view.js';
import {fixture,limits} from './superagent-fixture.ts';

const day=86_400_000,yesterday=Date.UTC(2026,11,14,12),connect=yesterday+day;
const install=(queue:WatchQueue,name:string,now:number,opts:{project?:string}={})=>
  queue.installSuperagent({name,tool:'codex',tokenHash:hashSuperagentToken(name),credential:randomUUID(),...limits,...opts},now);
const ended=(goal:string,state:'delivered'|'failed'='delivered',project='sample'):WatchCandidate=>({key:goal+'-ended',
  event:{kind:'goal-ended',project,goal,ticket:null,state,reason:state==='delivered'?'Goal delivered.':'Goal failed.'}});
const hold=(goal:string,project='sample'):WatchCandidate=>({key:goal+'-hold',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
  event:{kind:'needs-owner',project,goal,ticket:'#42',reason:'A ticket needs an owner decision.'}});
const observe=(queue:WatchQueue,time:number,active:string[],candidates:WatchCandidate[])=>
  queue.observe({time:new Date(time).toISOString(),complete:true,active,uncertain:[],candidates});
const events=(queue:WatchQueue,now:number)=>queue.superagents.snapshot(now).events.map(item=>item.event);
const idOf=(queue:WatchQueue,now:number,kind:string,goal:string)=>
  events(queue,now).find(event=>event.kind===kind&&event.goal===goal)!.id;

test('a delivered goal-ended event needs no pick-up and is never escalated (public #50)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',yesterday-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',yesterday);
  observe(queue,yesterday,['done','failing'],[]);
  observe(queue,yesterday+1,[],[ended('done'),ended('failing','failed')]);
  const late=yesterday+limits.pickupMs*3;
  queue.tickSuperagent(late);
  const endings=new Set(events(queue,late).filter(event=>event.kind==='goal-ended').map(event=>event.id));
  const escalated=events(queue,late).filter(event=>event.kind==='escalation'&&endings.has(event.relatedEvent!)).map(event=>event.relatedEvent);
  assert.deepEqual(escalated,[idOf(queue,late,'goal-ended','failing')],'only the failed ending still needs attention');
  assert.equal(queue.superagents.snapshot(late).events.find(item=>item.event.goal==='done'&&item.event.kind==='goal-ended')?.escalation,undefined);
});

test('an escalation closes once its goal ended or its event was handled (public #50)',async t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',yesterday-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',yesterday);
  observe(queue,yesterday,['parked'],[hold('parked')]);
  const source=idOf(queue,yesterday,'needs-owner','parked');
  queue.tickSuperagent(yesterday+limits.pickupMs+1);
  const escalation=events(queue,yesterday+limits.pickupMs+1).find(event=>event.kind==='escalation')!;
  assert.equal(escalation.relatedEvent,source);
  // The goal ends and the hold closes: the escalation is not offered again and shows as handled.
  observe(queue,connect,[],[ended('parked')]);
  const view=queue.superagents.snapshot(connect).events.find(item=>item.event.id===escalation.id)!;
  assert.equal(view.status,'handled');
  const waited:WatchEvent[]=[];
  for(let event;(event=await queue.wait('lookout',{timeoutMs:0}));)waited.push(event);
  assert.deepEqual(waited.filter(event=>event.kind==='escalation'),[]);
});

test('the escalation of a warning closes when the warning clears, and a warning that is over never escalates (#1092)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',yesterday-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',yesterday);
  const budget=(goal:string)=>dashboardBanner(`Goal ${goal} has a setting that Crucible cannot read.`);
  const outage=dashboardBanner('Temporal is not reachable at 127.0.0.1:1.');
  // An outage is told once it lasted a minute.
  observe(queue,yesterday-60_000,['a','b'],[outage]);
  observe(queue,yesterday,['a','b'],[budget('a'),budget('b'),outage]);
  const late=yesterday+limits.pickupMs+1;
  // Request b ends before anyone picked up its warning: there is nothing left to escalate.
  observe(queue,yesterday+1,['a'],[budget('a'),outage]);
  queue.tickSuperagent(late);
  const rows=(now:number)=>queue.superagents.snapshot(now).events;
  const warning=(goal:string)=>rows(late).find(({event})=>event.detail?.includes(`Goal ${goal} `))!;
  const escalations=(now:number)=>rows(now).filter(({event})=>event.kind==='escalation');
  assert.deepEqual(new Set(escalations(late).map(({event})=>event.relatedEvent)),
    new Set([warning('a').event.id,rows(late).find(({event})=>event.reason==='Temporal is unreachable.')!.event.id]));
  assert.equal(warning('b').status,'handled');
  assert.equal(superagentWarningEvents(queue.superagents.snapshot(late)).length,2);
  // A view the dashboard could not refresh says nothing about the warnings.
  queue.observe({time:new Date(late+1).toISOString(),complete:false,active:[],uncertain:[],candidates:[]});
  assert.equal(superagentWarningEvents(queue.superagents.snapshot(late+1)).length,2);
  // Request a ends too, while Temporal is still away: only the escalation of its warning closes.
  observe(queue,late+2,[],[outage]);
  assert.deepEqual(superagentWarningEvents(queue.superagents.snapshot(late+2)).map(event=>event.relatedEvent),
    [rows(late).find(({event})=>event.reason==='Temporal is unreachable.')!.event.id]);
  assert.equal(warning('a').status,'handled');
  assert.equal(escalations(late+2).find(({event})=>event.relatedEvent===warning('a').event.id)?.status,'handled');
  // A warning that was only out of sight for a moment, as when the cost records cannot be read, is reported and escalates again.
  observe(queue,late+3,['a'],[budget('a'),outage]);
  queue.tickSuperagent(late+3+limits.pickupMs+1);
  assert.equal(superagentWarningEvents(queue.superagents.snapshot(late+3+limits.pickupMs+1))
    .filter(event=>rows(late+3).some(row=>row.event.id===event.relatedEvent&&row.event.detail?.includes('Goal a '))).length,1);
});

test('a budget warning asks nothing, so it never escalates (portal fault 426)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',yesterday-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',yesterday);
  const lines=['a','b'].map(goal=>dashboardBanner(`Cost budget [2026-12-23/goal/${goal}] Goal ${goal} budget reached 80% of its limit.`));
  observe(queue,yesterday,['a','b'],lines);
  // One is claimed and left, the other never picked up.
  queue.superagents.claim(events(queue,yesterday).find(event=>event.warningKey===lines[0]!.key)!.id,{name:'lookout',run:randomUUID()},yesterday+1);
  for(const late of [yesterday+limits.pickupMs+1,yesterday+24*3_600_000]){
    observe(queue,late,['a','b'],lines);
    queue.tickSuperagent(late);
    assert.deepEqual(events(queue,late).filter(event=>event.kind==='escalation'),[]);
  }
});

test('watch ack applies one scope rule to escalations and a refusal names what excluded it (public #50)',t=>{
  const {queue}=fixture(t);
  install(queue,'helper',yesterday-1);
  queue.connectSuperagentChat({name:'helper'},'helper-chat',yesterday);
  observe(queue,yesterday,['a','b','c'],[hold('a'),hold('b','other'),hold('c')]);
  queue.tickSuperagent(yesterday+limits.pickupMs+1);
  const all=events(queue,yesterday+limits.pickupMs+1).filter(event=>event.kind==='escalation');
  assert.equal(all.length,3);
  // The identity connects the next day: the escalations predate its registration.
  install(queue,'lookout',connect,{project:'sample'});
  const actor={name:'lookout'};
  for(const escalation of all.filter(event=>event.project==='sample'))
    assert.equal(queue.superagents.event(escalation.id,actor).event.id,escalation.id,'a matching escalation is in scope whatever its age');
  const other=all.find(event=>event.project==='other')!;
  assert.throws(()=>queue.superagents.event(other.id,actor),/outside this superagent’s scope \(lookout\): its project is other, not sample/);
});

test('a connect backlog is one chat summary and every event stays claimable (public #50)',async t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',yesterday-1);
  observe(queue,yesterday,['g1','g2','g3','g4','g5','parked'],[hold('parked')]);
  observe(queue,yesterday+1,['parked'],[hold('parked'),...['g1','g2','g3','g4','g5'].map(goal=>ended(goal,'failed'))]);
  queue.connectSuperagentChat({name:'lookout'},'chat',connect);
  const claim=queue.reserveChatSend('lookout',connect,5_000)!;
  assert.ok('summary' in claim,'several queued events go out as one message');
  const text=chatMessage(claim);
  assert.ok(Buffer.byteLength(text)<=1024,text);
  assert.match(text,/^Crucible: resume for lookout/);
  assert.match(text,/Ended while away \(5\)/);
  assert.match(text,/Decide now, oldest first \(1\)/);
  assert.deepEqual(claim.summary.digest,queue.resumeDigest('lookout',connect),'the chat message and `superagent resume --json` carry one digest');
  for(const event of events(queue,connect).filter(event=>event.kind==='goal-ended'))assert.ok(text.includes(event.id),text);
  assert.match(text,/crucible superagent claim <event> --as lookout/);
  queue.settleChatSend(claim,undefined,0,connect);
  // Pick-ups that lapsed while no chat was connected may escalate now; the events already summarized are not sent again.
  const again=queue.reserveChatSend('lookout',connect+1,5_000);
  const sent=new Set(claim.summary.events.map(event=>event.id));
  const next='summary' in (again??{})?(again as {summary:{events:{id:string}[]}}).summary.events:[];
  assert.ok(next.every(event=>!sent.has(event.id)),'the backlog is sent once');
  if(again)queue.settleChatSend(again,undefined,0,connect+1);
  const event=idOf(queue,connect,'goal-ended','g1');
  assert.equal(queue.superagents.claim(event,{name:'lookout',run:randomUUID()},connect+2).name,'lookout');
  // A short queue still goes out one event at a time.
  observe(queue,connect+10,['n1'],[hold('n1')]);
  const single=queue.reserveChatSend('lookout',connect+11,5_000)!;
  assert.ok('event' in single||'summary' in single);
});

const emitRaw=(queue:WatchQueue,candidate:WatchCandidate&{recipient?:string},time:number)=>
  (queue as unknown as {change:(run:()=>void)=>void;emit:(candidate:unknown,time:string)=>void}).change(()=>
    (queue as unknown as {emit:(candidate:unknown,time:string)=>void}).emit(candidate,new Date(time).toISOString()));

test('a chat summary never takes an escalation, warning or reminder with it; they arrive one by one (public #50, #55)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',yesterday-1);
  observe(queue,yesterday,['g1','g2','g3','parked'],[hold('parked')]);
  observe(queue,yesterday+1,['parked'],[hold('parked'),...['g1','g2','g3'].map(goal=>ended(goal,'failed'))]);
  queue.noticeStaleStartGrant({id:'stale-1',superagent:'lookout',project:'sample',goal:'g1',reason:'The start grant is stale.'},yesterday+2);
  emitRaw(queue,{key:'warn-1',event:{kind:'banner',project:'sample',goal:null,ticket:null,reason:'Worker down',detail:'Worker is down.'}},yesterday+3);
  emitRaw(queue,{key:'sched-1',recipient:'lookout',event:{kind:'scheduled',project:'sample',goal:null,ticket:null,reason:'Reminder'}},yesterday+4);
  queue.connectSuperagentChat({name:'lookout'},'chat',connect);
  const claim=queue.reserveChatSend('lookout',connect,5_000)!;
  assert.ok('summary' in claim);
  const kinds=new Set(claim.summary.events.map(event=>event.kind));
  for(const kind of ['escalation','banner','scheduled'])assert.ok(!kinds.has(kind as never),`${kind} stays out of the summary`);
  queue.settleChatSend(claim,undefined,0,connect);
  const seen=new Set<string>();
  for(let at=connect+1;at<connect+20;at++){
    const next=queue.reserveChatSend('lookout',at,5_000);
    if(!next)break;
    assert.ok('event' in next,'the rest goes out one by one');
    seen.add(next.event.kind);
    queue.settleChatSend(next,undefined,0,at);
  }
  for(const kind of ['escalation','banner','scheduled'])assert.ok(seen.has(kind),`${kind} reaches the chat on its own`);
});

test('a chat summary skips no event raised before the summarized endings (review B1)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',yesterday-1,{project:'sample'});
  queue.noticeStaleStartGrant({id:'stale-0',superagent:'lookout',project:'sample',goal:'g1',reason:'The start grant is stale.'},yesterday);
  emitRaw(queue,{key:'warn-0',event:{kind:'banner',project:'sample',goal:null,ticket:null,reason:'Worker down',detail:'Worker is down.'}},yesterday+1);
  emitRaw(queue,{key:'req-0',recipient:'lookout',event:{kind:'start-request',project:'sample',goal:null,ticket:null,reason:'Start'}},yesterday+2);
  observe(queue,yesterday+3,['g1','g2','g3','parked'],[hold('parked')]);
  observe(queue,yesterday+4,['parked'],[hold('parked'),...['g1','g2','g3'].map(goal=>ended(goal,'failed'))]);
  queue.connectSuperagentChat({name:'lookout'},'chat',connect);
  const delivered=new Set<string>();
  let summaries=0;
  for(let at=connect;at<connect+40;at++){
    const next=queue.reserveChatSend('lookout',at,5_000);
    if(!next)continue;
    if('summary' in next){summaries++;for(const item of next.summary.events)delivered.add(item.id)}
    else if('event' in next)delivered.add(next.event.id);
    queue.settleChatSend(next,undefined,0,at);
  }
  assert.equal(summaries,1);
  const all=events(queue,connect);
  assert.ok(delivered.has('stale-0'),'the escalation raised before the endings is delivered');
  for(const kind of ['banner','start-request'])assert.ok(all.filter(e=>e.kind===kind).every(e=>delivered.has(e.id)),kind+' delivered');
  // Escalations for goals that ended meanwhile are closed, not skipped; every other open event was delivered.
  assert.ok(all.filter(e=>e.kind==='goal-ended'||e.kind==='needs-owner').every(e=>delivered.has(e.id)));
});

test('silence between a chat’s own commands does not turn the next event into a resume; downtime, an unreachable chat or a reconnect does (public #55)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',yesterday-1);
  const actor={name:'lookout'};
  queue.connectSuperagentChat(actor,'chat',yesterday);
  queue.superagents.heartbeat(actor,yesterday);
  observe(queue,yesterday+1,['p1'],[hold('p1')]);
  queue.superagents.heartbeat(actor,connect);
  assert.equal(queue.superagents.resumePending('lookout'),false,'a 24 hour silence alone is not an absence');
  assert.ok('event' in queue.reserveChatSend('lookout',connect+1,5_000)!);
  // Recorded Factory downtime over the gap is.
  queue.superagents.heartbeat(actor,connect+1000);
  queue.superagents.recordDowntime(connect+1500,connect+3_600_000,'factory stopped');
  queue.superagents.heartbeat(actor,connect+2*day);
  assert.equal(queue.superagents.resumePending('lookout'),true);
  // `superagent resume --as` clears it.
  queue.superagents.clearResumePending('lookout',connect+2*day+1);
  assert.equal(queue.superagents.resumePending('lookout'),false);
  // A chat that failed to receive a message was away.
  const claim=queue.reserveChatSend('lookout',connect+3*day,5_000);
  if(claim)queue.settleChatSend(claim,'Claude Code session chat not found.',connect+3*day+1,connect+3*day);
  assert.equal(queue.superagents.resumePending('lookout'),!!claim);
  // A reconnect after a long silence is the identity coming back.
  queue.superagents.clearResumePending('lookout',connect+3*day+2);
  queue.superagents.heartbeat(actor,connect+10*day);
  assert.equal(queue.superagents.resumePending('lookout'),false);
  queue.connectSuperagentChat(actor,'chat',connect+10*day);
  assert.equal(queue.superagents.resumePending('lookout'),true);
});

test('a normal delivery after one old silence clears the gap, so a much later reconnect is not a resume (review M4)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',yesterday-1);
  const actor={name:'lookout'};
  queue.connectSuperagentChat(actor,'chat',yesterday);
  queue.superagents.heartbeat(actor,yesterday);
  observe(queue,yesterday+1,['p1'],[hold('p1')]);
  queue.superagents.heartbeat(actor,connect);
  const claim=queue.reserveChatSend('lookout',connect+1,5_000)!;
  assert.ok('event' in claim);
  queue.settleChatSend(claim,undefined,0,connect+1);
  queue.connectSuperagentChat(actor,'chat',connect+20*day);
  assert.equal(queue.superagents.resumePending('lookout'),false,'the old gap was cleared by the delivery');
});

test('an identity cannot brief or claim an event addressed to another identity (public #50)',t=>{
  const {queue}=fixture(t);
  install(queue,'alice',yesterday-1,{project:'sample'});
  install(queue,'bob',yesterday-1,{project:'sample'});
  queue.connectSuperagentChat({name:'alice'},'a-chat',yesterday);
  queue.connectSuperagentChat({name:'bob'},'b-chat',yesterday);
  emitRaw(queue,{key:'req',recipient:'bob',event:{kind:'start-request',project:'sample',goal:null,ticket:null,reason:'Start'}},yesterday+1);
  const id=events(queue,yesterday+2).find(event=>event.kind==='start-request')!.id;
  assert.throws(()=>queue.superagents.event(id,{name:'alice'},yesterday+2),/addressed to bob/);
  assert.throws(()=>queue.superagents.claim(id,{name:'alice',run:randomUUID()},yesterday+2),/addressed to bob|outside/);
  assert.equal(queue.superagents.event(id,{name:'bob'},yesterday+2).event.id,id);
  // The same goes for the stale start grant notice.
  queue.noticeStaleStartGrant({id:'stale-b',superagent:'bob',project:'sample',goal:'g',reason:'Stale.'},yesterday+3);
  assert.throws(()=>queue.superagents.event('stale-b',{name:'alice'},yesterday+4),/addressed to bob/);
});

test('the stale start grant notice is the owner’s news, not the holder’s own escalation (public #52)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',yesterday-1,{project:'sample'});
  queue.connectSuperagentChat({name:'lookout'},'chat',yesterday);
  queue.noticeStaleStartGrant({id:'stale-1',superagent:'lookout',project:'sample',goal:'g1',reason:'Lint added to the checks.'},yesterday+1);
  const body=events(queue,yesterday+2).find(event=>event.id==='stale-1')!;
  assert.equal(body.superagent,undefined,'the holder did not raise it');
  assert.equal(body.grantHolder,'lookout');
  const claim=queue.reserveChatSend('lookout',yesterday+2,5_000)!;
  assert.ok('event' in claim);
  const text=chatMessage(claim);
  assert.doesNotMatch(text,/handed this decision to the owner/);
  assert.match(text,/start grant went stale/);
  assert.match(text,/Lint added to the checks/);
  assert.match(text,/re-approve it with the permissions command in their own terminal/);
  assert.match(text,/With owner authority for this project, re-approve it yourself/);
  assert.equal(queue.superagents.event('stale-1',{name:'lookout'},yesterday+3).event.id,'stale-1','the holder can brief it');
  assert.equal(queue.isOwnEscalation('stale-1','lookout'),false);
});
