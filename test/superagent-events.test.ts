import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import type {WatchCandidate,WatchEvent} from '../src/superagent/watch-events.ts';
import {chatMessage} from '../src/superagent/superagent-chat.ts';
import {chatSessionRun} from '../src/superagent/superagent-cli.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import type {WatchQueue} from '../src/superagent/watch-queue.ts';
import {fixture,limits} from './superagent-fixture.ts';

const start=Date.UTC(2026,11,15,8);
const install=(queue:WatchQueue,name:string,now:number,opts:{project?:string;events?:never}={})=>
  queue.installSuperagent({name,tool:'codex',tokenHash:hashSuperagentToken(name),credential:randomUUID(),...limits,...opts},now);
const hold=(goal:string,project='sample'):WatchCandidate=>({key:goal+'-hold',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
  event:{kind:'needs-owner',project,goal,ticket:'#42',reason:'A ticket needs an owner decision.'}});
const ended=(goal:string,state:'delivered'|'failed'='failed',project='sample',commit?:string):WatchCandidate=>({key:goal+'-ended',
  event:{kind:'goal-ended',project,goal,ticket:null,state,reason:state==='delivered'?'Goal delivered.':'Goal failed.',...commit?{commit}:{}}});
const observe=(queue:WatchQueue,time:number,active:string[],candidates:WatchCandidate[])=>
  queue.observe({time:new Date(time).toISOString(),complete:true,active,uncertain:[],candidates});
const events=(queue:WatchQueue,now:number)=>queue.superagents.snapshot(now).events.map(item=>item.event);
const idOf=(queue:WatchQueue,now:number,kind:string,goal:string)=>events(queue,now).find(event=>event.kind===kind&&event.goal===goal)!.id;
const forget=(queue:WatchQueue)=>(queue as unknown as {db:{prepare(sql:string):{run():unknown}}}).db.prepare('DELETE FROM watch_superagent_deliveries').run();

test('a hold raised while the identity had no delivery row is enrolled at its heartbeat and can be claimed (public #50)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1,{project:'sample'});
  observe(queue,start,['g'],[hold('g')]);
  const id=idOf(queue,start,'needs-owner','g'),actor={name:'lookout',run:randomUUID()};
  forget(queue);
  queue.superagents.heartbeat(actor,start+1);
  assert.equal(queue.superagents.claim(id,actor,start+2).name,'lookout');
  assert.equal(queue.superagents.event(id,actor).event.id,id);
  forget(queue);
  const other={name:'lookout',run:randomUUID()};
  assert.equal(queue.superagents.event(id,other,start+3).event.id,id,'an in-scope event is enrolled when it is read');
});

test('a project the identity owns is in scope and a refusal names the rule and the identity (public #50)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1,{project:'sample'});
  observe(queue,start,['g'],[hold('g','elsewhere')]);
  const id=idOf(queue,start,'needs-owner','g'),actor={name:'lookout',run:randomUUID()};
  assert.throws(()=>queue.superagents.event(id,actor,start+1),/outside this superagent’s scope \(lookout\): its project is elsewhere, not sample/);
  observe(queue,start+2,['h'],[hold('h','sample')]);
  const own=idOf(queue,start+2,'needs-owner','h');
  queue.superagents.setPermissionsAndOwnerProjects('lookout',[],[],['sample']);
  forget(queue);
  assert.equal(queue.superagents.claim(own,actor,start+3).name,'lookout','an event of a project the identity owns is in scope');
});

test('no chat message is sent for an event claim would refuse (property over kinds and scopes)',t=>{
  const projects=[undefined,'sample','other'];
  for(const scope of projects){
    const {queue}=fixture(t);
    install(queue,'lookout',start-1,scope?{project:scope}:{});
    queue.connectSuperagentChat({name:'lookout'},'chat',start);
    observe(queue,start+1,['a','b','c','d'],[hold('a'),hold('b','other'),hold('c')]);
    observe(queue,start+2,['d'],[hold('c'),hold('d','other'),hold('a'),ended('x','failed','sample'),ended('y','failed','other'),ended('z','failed','nowhere')]);
    forget(queue);
    const pushed:string[]=[];
    for(let now=start+3,claim;(claim=queue.reserveChatSend('lookout',now,5_000));now+=10){
      const sent='summary' in claim?claim.summary.events.map(item=>item.id):'event' in claim?[claim.event.id]:[];
      pushed.push(...sent);
      queue.settleChatSend(claim,undefined,0,now);
    }
    for(const id of pushed){
      const actor={name:'lookout',run:randomUUID()};
      assert.doesNotThrow(()=>queue.superagents.claim(id,actor,start+1000),`a chat that was told about ${id} (scope ${scope??'all'}) can claim it`);
    }
    if(scope==='other')assert.ok(pushed.every(id=>events(queue,start+10).find(event=>event.id===id)?.project==='other'));
  }
});

test('an escalation S raised never reaches S as an event and reaches its chat once as a plain notice (public #59)',async t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['g'],[hold('g')]);
  const source=idOf(queue,start+1,'needs-owner','g'),actor={name:'lookout',run:randomUUID()};
  queue.superagents.claim(source,actor,start+2);
  queue.escalateSuperagent(source,actor,'The owner must decide the narrowing.',start+3);
  const escalation=events(queue,start+4).find(event=>event.kind==='escalation')!;
  assert.equal(escalation.superagent,'lookout');
  assert.throws(()=>queue.superagents.event(escalation.id,actor),/own escalation/);
  const waited:WatchEvent[]=[];
  for(let event;(event=await queue.wait('lookout',{timeoutMs:0}));)waited.push(event);
  assert.deepEqual(waited.filter(event=>event.kind==='escalation'),[],'never enters the queue of S');
  const sent:string[]=[];
  for(let now=start+5,claim;(claim=queue.reserveChatSend('lookout',now,5_000));now+=10){
    sent.push('summary' in claim?'summary':chatMessage(claim));
    queue.settleChatSend(claim,undefined,0,now);
  }
  const notices=sent.filter(text=>text.includes('needs you'));
  assert.equal(notices.length,1,'the owner channel gets exactly one message');
  assert.doesNotMatch(notices[0]!,/superagent claim|superagent answer/);
  assert.match(notices[0]!,/narrowing/);
  assert.equal(queue.acknowledge('lookout',escalation.id),true);
});

test('a delivered goal-ended event is settled automatically and never escalated; a connected chat is still sent it once (public #55, #83)',async t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['g','h'],[]);
  observe(queue,start+2,['h'],[ended('g','delivered','sample','abc1234')]);
  assert.equal(queue.superagents.snapshot(start+3).events.find(item=>item.event.kind==='goal-ended')!.status,'handled','nothing waits for a pick-up');
  const pushed=queue.reserveChatSend('lookout',start+4,5_000)!;
  assert.ok('event' in pushed&&pushed.event.kind==='goal-ended','the ending is pushed to the connected chat');
  queue.settleChatSend(pushed,undefined,0,start+4);
  assert.equal(queue.superagents.snapshot(start+5).events.find(item=>item.event.kind==='goal-ended')!.status,'handled');
  assert.equal(queue.reserveChatSend('lookout',start+6,5_000),undefined,'it is sent once');
  queue.tickSuperagent(start+limits.pickupMs*3);
  const ending=idOf(queue,start+limits.pickupMs*3,'goal-ended','g');
  assert.deepEqual(events(queue,start+limits.pickupMs*3).filter(event=>event.kind==='escalation'&&event.relatedEvent===ending),[]);
  const settled=queue.superagents.autoSettledEndings(start);
  assert.equal(settled.length,1);
  assert.equal(settled[0]!.goal,'g');
  assert.match(settled[0]!.decision,/^auto: delivered, commit abc1234/);
});

test('a delivered goal-ended event with no connected chat is settled at once and not offered (public #55)',async t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  observe(queue,start+1,['g'],[]);
  observe(queue,start+2,[],[ended('g','delivered','sample','abc1234')]);
  assert.equal(queue.superagents.snapshot(start+3).events.find(item=>item.event.kind==='goal-ended')!.status,'handled');
  const waited:WatchEvent[]=[];
  for(let event;(event=await queue.wait('lookout',{timeoutMs:0}));)waited.push(event);
  assert.deepEqual(waited.filter(event=>event.kind==='goal-ended'),[]);
  queue.tickSuperagent(start+limits.pickupMs*3);
  const ending=idOf(queue,start+limits.pickupMs*3,'goal-ended','g');
  assert.deepEqual(events(queue,start+limits.pickupMs*3).filter(event=>event.kind==='escalation'&&event.relatedEvent===ending),[]);
  assert.match(queue.superagents.autoSettledEndings(start)[0]!.decision,/^auto: delivered, commit abc1234/);
});

test('a plain watcher or hook still reads a delivered ending the superagent queue settled automatically (public #55)',async t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.register({name:'plain',events:['goal-ended']});
  observe(queue,start+1,['g'],[]);
  observe(queue,start+2,[],[ended('g','delivered','sample','abc1234')]);
  assert.equal(queue.superagents.snapshot(start+3).events.find(item=>item.event.kind==='goal-ended')!.status,'handled');
  const waited:WatchEvent[]=[];
  for(let event;(event=await queue.wait('plain',{timeoutMs:0}));)waited.push(event);
  assert.deepEqual(waited.filter(event=>event.kind==='goal-ended').map(event=>event.goal),['g']);
});

test('the run comes from the chat session, and an explicit one is not derived from it (public #50)',()=>{
  const env={CLAUDE_CODE_SESSION_ID:'11111111-2222-3333-4444-555555555555'};
  const first=chatSessionRun('lookout',undefined,env,'claude');
  assert.match(first!,/^[0-9a-f-]{36}$/);
  assert.equal(chatSessionRun('lookout',undefined,env,'claude'),first,'every shell of the chat gets the same run');
  const explicit=randomUUID();
  assert.equal(chatSessionRun('lookout',explicit,env,'claude'),explicit);
});
