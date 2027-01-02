import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {superagentListenerRow} from '../src/install/installer.ts';
import {chatMessage} from '../src/superagent/superagent-chat.ts';
import {chatEndingOwedMs,hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {chatMissedLine,chatSessionLost,dashboardBanner,type WatchCandidate} from '../src/superagent/watch-events.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {fixture,limits} from './superagent-fixture.ts';

// Public #83: a connected chat received needs-owner and escalation events but no goal-ended event, and its cursor passed them.
const start=Date.UTC(2026,11,17,14);
const install=(queue:WatchQueue,name:string,now:number)=>
  queue.installSuperagent({name,tool:'claude',tokenHash:hashSuperagentToken(name),credential:randomUUID(),...limits,project:'sample'},now);
const hold=(goal:string):WatchCandidate=>({key:goal+'-hold',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
  event:{kind:'needs-owner',project:'sample',goal,ticket:'#42',reason:'A ticket needs an owner decision.'}});
const ended=(goal:string,state:'delivered'|'failed'='delivered'):WatchCandidate=>({key:goal+'-ended',
  event:{kind:'goal-ended',project:'sample',goal,ticket:null,state,reason:state==='delivered'?'Goal delivered.':'Goal failed.',
    ...state==='delivered'?{commit:'abc1234'+goal}:{}}});
const observe=(queue:WatchQueue,time:number,active:string[],candidates:WatchCandidate[])=>
  queue.observe({time:new Date(time).toISOString(),complete:true,active,uncertain:[],candidates});
const db=(queue:WatchQueue)=>(queue as unknown as {db:DatabaseSync}).db;
const events=(queue:WatchQueue)=>db(queue).prepare('SELECT seq,id,kind,goal FROM watch_events ORDER BY seq').all() as
  {seq:number;id:string;kind:string;goal:string|null}[];

/** The detector's chat pump, as WatchDelivery runs it: every message the chat stand-in receives, in order. */
function pump(queue:WatchQueue,now:number,sent:{text:string;ids:string[]}[]){
  for(let claim;(claim=queue.reserveChatSend('lookout',now,5_000));now+=1){
    sent.push({text:chatMessage(claim),ids:'summary' in claim?claim.summary.events.map(item=>item.id):'event' in claim?[claim.event.id]:[]});
    queue.settleChatSend(claim,undefined,0,now);
  }
}

/** Every in-scope event at or below the chat cursor was sent or filtered with a recorded reason. */
function assertCursorAccounted(queue:WatchQueue){
  const {cursor}=db(queue).prepare("SELECT cursor FROM watch_superagent_chats WHERE name='lookout'").get() as {cursor:number};
  const passed=db(queue).prepare(`SELECT e.seq,e.id,e.kind FROM watch_events e WHERE e.seq<=? AND e.kind NOT IN ('progress','remote-writer-request','remote-writer-cancelled')
    AND NOT EXISTS (SELECT 1 FROM watch_superagent_chat_sent s WHERE s.name='lookout' AND s.seq=e.seq)
    AND NOT EXISTS (SELECT 1 FROM watch_superagent_chat_filtered f WHERE f.name='lookout' AND f.seq=e.seq)`).all(cursor);
  assert.deepEqual(passed,[],'the cursor passed events that were neither sent nor filtered with a reason');
}

test('a connected chat gets one message per finished goal, in sequence, while a needs-owner is outstanding (public #83)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  const sent:{text:string;ids:string[]}[]=[];
  const goals=['g1','g2','g3','g4','g5'];
  observe(queue,start+1,[...goals,'parked','other'],[hold('parked')]);
  pump(queue,start+1,sent);
  // A goal is delivered while the hold waits for an answer.
  observe(queue,start+2,['g2','g3','g4','g5','parked','other'],[hold('parked'),ended('g1')]);
  pump(queue,start+2,sent);
  // A second hold, and two goals that finish close together.
  observe(queue,start+3,['g4','g5','parked','other'],[hold('parked'),hold('other'),ended('g2'),ended('g3')]);
  pump(queue,start+3,sent);
  // Nobody picks up the first hold: its escalation goes to the chat, after the endings that came before it.
  queue.tickSuperagent(start+limits.pickupMs+5);
  observe(queue,start+limits.pickupMs+6,['parked','other'],[hold('parked'),hold('other'),ended('g4'),ended('g5','failed')]);
  pump(queue,start+limits.pickupMs+6,sent);

  const endings=events(queue).filter(event=>event.kind==='goal-ended');
  assert.equal(endings.length,5);
  for(const ending of endings){
    const messages=sent.filter(item=>item.ids.includes(ending.id));
    assert.equal(messages.length,1,`one chat message for ${ending.goal}`);
    assert.match(messages[0]!.text,new RegExp(`^Crucible: goal-ended \\(event ${ending.id}\\)`),'each ending is its own message');
  }
  const delivered=sent.find(item=>item.ids.includes(endings[0]!.id))!.text;
  assert.match(delivered,/State: delivered/);
  assert.match(delivered,/Commit: abc1234g1/);
  assert.match(delivered,/If the request itself asks for something after its delivery, such as a pull request, that is the owner's order too: read it in Crucible's record with that brief command, then do it now, pushing the branch first\. Otherwise just say that it is delivered\./,'no order that nobody gave (portal fault 421)');
  assert.match(delivered,/a repair that a held ticket waits for, .* answer its hold now, as its brief says, and ask nothing\. Find it with: crucible superagent resume --as /,'the waiting ticket goes on by itself (portal fault 326)');
  assert.doesNotMatch(delivered,/superagent claim/,'a delivered ending is information, nothing to claim');
  assert.match(sent.find(item=>item.ids.includes(endings[4]!.id))!.text,/superagent claim/,'a failed ending still needs a look');
  const order=sent.flatMap(item=>item.ids).map(id=>events(queue).find(event=>event.id===id)!.seq);
  assert.deepEqual(order,[...order].sort((a,b)=>a-b),'the chat receives events in sequence');
  assert.ok(sent.some(item=>item.text.includes('needs-owner')),'the holds still arrive');
  assert.equal(sent.filter(item=>/^Crucible: needs you\. Nobody picked up 2 questions in time/.test(item.text)).length,1,'both escalations arrive, as one message');
  const rows=db(queue).prepare(`SELECT count(*) AS n FROM watch_superagent_chat_sent s JOIN watch_events e USING(seq)
    WHERE s.name='lookout' AND e.kind='goal-ended'`).get() as {n:number};
  assert.equal(Number(rows.n),5,'every ending is recorded as sent to the chat');
  assertCursorAccounted(queue);
  // Once sent, a delivered ending is settled: nothing waits for a pick-up and nothing escalates it.
  const late=start+limits.pickupMs*10;
  queue.tickSuperagent(late);
  const view=queue.superagents.snapshot(late);
  for(const ending of endings.slice(0,4))
    assert.equal(view.events.find(item=>item.event.id===ending.id)?.status,'handled',ending.goal!);
  assert.deepEqual(view.events.filter(item=>item.event.kind==='escalation'&&endings.slice(0,4).some(ending=>ending.id===item.event.relatedEvent)),[]);
  assert.deepEqual(view.registrations.find(item=>item.name==='lookout')?.chat?.missed,undefined,'nothing is flagged as missed');
});

test('several goals that finish in one observation each get their own chat message, not a summary (public #83)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  const goals=['a','b','c','d'];
  observe(queue,start+1,goals,[]);
  observe(queue,start+2,[],goals.map(goal=>ended(goal)));
  const sent:{text:string;ids:string[]}[]=[];
  pump(queue,start+3,sent);
  assert.deepEqual(sent.map(item=>item.ids.length),[1,1,1,1]);
  assert.ok(sent.every(item=>item.text.startsWith('Crucible: goal-ended')));
  assertCursorAccounted(queue);
});

test('the chat cursor records why it passed an event that was never sent (public #83)',t=>{
  const {queue,state}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['first','second'],[hold('first')]);
  // The hold closes before the chat could be told about it, and a later event goes out.
  db(queue).prepare("UPDATE watch_superagent_chats SET retry_at=? WHERE name='lookout'").run(start+100);
  observe(queue,start+2,['second'],[ended('first','failed')]);
  const sent:{text:string;ids:string[]}[]=[];
  pump(queue,start+200,sent);
  const holdEvent=events(queue).find(event=>event.kind==='needs-owner')!;
  assert.ok(!sent.some(item=>item.ids.includes(holdEvent.id)));
  const filtered=db(queue).prepare("SELECT reason FROM watch_superagent_chat_filtered WHERE name='lookout' AND seq=?").get(holdEvent.seq) as {reason:string}|undefined;
  assert.match(filtered?.reason??'',/hold closed/);
  assertCursorAccounted(queue);
  queue.syncLog();
  const log=readFileSync(join(state,'watcher.log'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
    .filter(record=>record.event==='chat-skipped'&&record.id===holdEvent.id);
  assert.equal(log.length,1,'the watcher log records the skip and its reason');
  assert.match(log[0].failure,/hold closed/);
});

test('doctor and the Superagent page flag a subscribed event older than its pick-up time that the chat never got (public #83)',async t=>{
  const {queue,state}=fixture(t);
  // doctor reads the queue at the current time, so this one starts an hour ago.
  const start=Date.now()-3_600_000;
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['g1'],[]);
  // The report's state: the ending was settled without a send and the cursor passed it.
  observe(queue,start+2,[],[ended('g1')]);
  const ending=events(queue).find(event=>event.kind==='goal-ended')!;
  db(queue).prepare(`INSERT OR IGNORE INTO watch_superagent_work(seq,handled,resolution) VALUES (?,?,?)
    ON CONFLICT(seq) DO UPDATE SET handled=excluded.handled,resolution=excluded.resolution`)
    .run(ending.seq,start+2,JSON.stringify({actor:'auto',at:new Date(start+2).toISOString(),decision:'auto: delivered'}));
  db(queue).prepare("UPDATE watch_superagent_chats SET cursor=? WHERE name='lookout'").run(ending.seq+1);
  db(queue).prepare('DELETE FROM watch_superagent_chat_owed').run();
  assert.equal(queue.superagents.snapshot(start+3).registrations.find(item=>item.name==='lookout')?.chat?.missed,undefined,
    'an event inside its pick-up time is not flagged yet');
  const late=Date.now();
  const missed=queue.superagents.snapshot(late).registrations.find(item=>item.name==='lookout')?.chat?.missed;
  assert.deepEqual(missed?.map(item=>item.event),[ending.id]);
  const {row}=await superagentListenerRow(state,async()=>true,true);
  const rows=row.missed??[];
  assert.deepEqual(rows.map(item=>item.event),[ending.id],JSON.stringify(row));
  assert.match(row.note,new RegExp(`lookout: 1 event never reached its chat \\(${ending.id}\\)`));
  assert.match(row.note,/crucible superagent brief/);
});

/** Every message the named chat receives in one pump, as WatchDelivery sends them. */
function pumpChat(queue:WatchQueue,name:string,now:number){
  const sent:{text:string;ids:string[]}[]=[];
  for(let claim;(claim=queue.reserveChatSend(name,now,5_000));now+=1){
    sent.push({text:chatMessage(claim),ids:'summary' in claim?claim.summary.events.map(item=>item.id):'event' in claim?[claim.event.id]:[]});
    queue.settleChatSend(claim,undefined,0,now);
  }
  return sent;
}
const filtered=(queue:WatchQueue,name:string,seq:number)=>(db(queue).prepare('SELECT reason FROM watch_superagent_chat_filtered WHERE name=? AND seq=?')
  .get(name,seq) as {reason:string}|undefined)?.reason;
const blockChat=(queue:WatchQueue,name:string,until:number)=>db(queue).prepare('UPDATE watch_superagent_chats SET retry_at=? WHERE name=?').run(until,name);
const missedIds=(queue:WatchQueue,name:string,now:number)=>queue.superagents.snapshot(now).registrations.find(item=>item.name===name)?.chat?.missed?.map(item=>item.event);

test('every connected chat whose identity subscribes gets a delivered ending, not only the first one (#83 review blocker 1)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  install(queue,'second',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat-a',start);
  queue.connectSuperagentChat({name:'second'},'chat-b',start);
  observe(queue,start+1,['g1'],[]);
  observe(queue,start+2,[],[ended('g1')]);
  const ending=events(queue).find(event=>event.kind==='goal-ended')!;
  const first=pumpChat(queue,'lookout',start+3),second=pumpChat(queue,'second',start+4);
  assert.deepEqual(first.map(item=>item.ids),[[ending.id]]);
  assert.deepEqual(second.map(item=>item.ids),[[ending.id]],'the second chat is sent the ending too');
  assert.equal(filtered(queue,'second',ending.seq),undefined,'it is not filed as handled before the second chat was sent it');
  assert.equal(queue.superagents.snapshot(start+5).events.find(item=>item.event.id===ending.id)?.status,'handled');
});

test('an identity without a chat is not offered a delivered ending because another identity has a chat (#83 review 3)',async t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  install(queue,'quiet',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['g1'],[]);
  observe(queue,start+2,[],[ended('g1')]);
  const ending=events(queue).find(event=>event.kind==='goal-ended')!;
  const read:string[]=[];
  for(let event;(event=await queue.wait('quiet',{timeoutMs:0}));)read.push(event.kind);
  assert.deepEqual(read.filter(kind=>kind==='goal-ended'),[],'the listener without a chat does not read it as open work');
  assert.equal(queue.superagents.snapshot(start+3).events.find(item=>item.event.id===ending.id)?.status,'handled');
  assert.deepEqual(pumpChat(queue,'lookout',start+4).map(item=>item.ids),[[ending.id]],'the chat still gets it');
});

test('a delivered ending owed to a dead chat is dropped with a reason, and one owed too long expires and shows as missed (#83 review 2)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['g1','g2','g3'],[]);
  // The chat's session is gone: the send fails with the session-missing failure.
  observe(queue,start+2,['g2','g3'],[ended('g1')]);
  const claim=queue.reserveChatSend('lookout',start+3,5_000)!;
  queue.settleChatSend(claim,'Session chat not found.',start+4,start+3);
  const [first]=events(queue).filter(event=>event.kind==='goal-ended');
  assert.match(filtered(queue,'lookout',first!.seq)??'',/chat session could not be found/);
  assert.equal(queue.chatRoute('lookout',start+5),'fallback','nothing is left for the chat, so the route is the fallback');
  // An ending raised while the chat is unreachable is never owed to it.
  observe(queue,start+6,['g3'],[ended('g2')]);
  const second=events(queue).filter(event=>event.kind==='goal-ended')[1]!;
  assert.match(filtered(queue,'lookout',second.seq)??'',/chat session could not be found/);
  assert.equal(queue.chatRoute('lookout',start+7),'fallback');
  // The chat comes back, then fails for a different reason for longer than the bound: the ending expires and is flagged.
  queue.connectSuperagentChat({name:'lookout'},'chat-2',start+8);
  observe(queue,start+9,[],[ended('g3')]);
  const third=events(queue).filter(event=>event.kind==='goal-ended')[2]!;
  blockChat(queue,'lookout',start+chatEndingOwedMs*2);
  db(queue).prepare("UPDATE watch_superagent_chats SET failure='The chat CLI timed out.' WHERE name='lookout'").run();
  const late=start+chatEndingOwedMs+limits.pickupMs+20;
  queue.tickSuperagent(late);
  assert.equal(db(queue).prepare('SELECT 1 FROM watch_superagent_chat_owed WHERE seq=?').get(third.seq),undefined,'the owed ending expired');
  assert.deepEqual(missedIds(queue,'lookout',late),[third.id]);
});

test('a delivered ending owed to a chat survives a pause and resume and is sent after the resume (#83 review 6)',t=>{
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['g1','g2'],[]);
  blockChat(queue,'lookout',start+100);
  observe(queue,start+2,['g2'],[ended('g1')]);
  superagents.pause('lookout',true,start+3);
  observe(queue,start+4,[],[ended('g2')]);
  assert.deepEqual(pumpChat(queue,'lookout',start+200),[],'a paused identity sends nothing');
  superagents.pause('lookout',false,start+300);
  const endings=events(queue).filter(event=>event.kind==='goal-ended').map(event=>event.id);
  assert.deepEqual(pumpChat(queue,'lookout',start+301).flatMap(item=>item.ids),endings,'both endings reach the chat after the resume');
});

test('an event the chat cursor passes because a pause closed it says it was raised before the pause (#83 review 6)',t=>{
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['g1','g2'],[]);
  blockChat(queue,'lookout',start+100);
  observe(queue,start+2,['g2'],[ended('g1','failed')]);
  superagents.pause('lookout',true,start+3);
  superagents.pause('lookout',false,start+4);
  observe(queue,start+5,[],[ended('g2','failed')]);
  const sent=pumpChat(queue,'lookout',start+200);
  const [before,after]=events(queue).filter(event=>event.kind==='goal-ended');
  assert.deepEqual(sent.flatMap(item=>item.ids),[after!.id]);
  assert.match(filtered(queue,'lookout',before!.seq)??'',/raised before the superagent was paused/);
});

test('the chat cursor never files an event that is still open: it stays unfiltered and shows as missed (#83 review 5)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['g1'],[]);
  blockChat(queue,'lookout',start+100);
  observe(queue,start+2,[],[ended('g1','failed')]);
  const ending=events(queue).find(event=>event.kind==='goal-ended')!;
  (queue as unknown as {recordPassedChatEvents:(name:string,from:number,to:number,now:number)=>void})
    .recordPassedChatEvents('lookout',0,ending.seq+1,start+3);
  assert.equal(filtered(queue,'lookout',ending.seq),undefined,'an open event is not filed with a reason');
});

test('the cursor records every passed event, not only the first 500 (#83 review nit)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  const goals=Array.from({length:520},(_,n)=>'g'+n);
  observe(queue,start+1,[...goals,'last'],[]);
  blockChat(queue,'lookout',start+100);
  observe(queue,start+2,['last'],goals.map(goal=>ended(goal,'failed')));
  db(queue).prepare("UPDATE watch_superagent_work SET handled=? WHERE seq IN (SELECT seq FROM watch_events WHERE kind='goal-ended')").run(start+3);
  observe(queue,start+4,[],[ended('last','failed')]);
  pumpChat(queue,'lookout',start+200);
  assertCursorAccounted(queue);
});

test('missed chat events are listed per chat, so one chat with many does not hide another (#83 review 7)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  install(queue,'second',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat-a',start);
  queue.connectSuperagentChat({name:'second'},'chat-b',start);
  observe(queue,start+1,['g1','g2','g3'],[]);
  blockChat(queue,'lookout',start+chatEndingOwedMs*10);
  blockChat(queue,'second',start+chatEndingOwedMs*10);
  observe(queue,start+2,[],['g1','g2','g3'].map(goal=>ended(goal,'failed')));
  const missed=queue.superagents.missedChatEvents(start+limits.pickupMs+10,2);
  assert.deepEqual([...missed.keys()].sort(),['lookout','second']);
  assert.equal(missed.get('lookout')?.length,2);
  assert.equal(missed.get('second')?.length,2);
});

test('the missed-chat warning clears with the commands it names, and a migrated chat flags only what it can clear (#83 review 4)',t=>{
  const {queue,state}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['g1','g2','g3'],[]);
  observe(queue,start+2,['g2','g3'],[hold('g1')]);
  pumpChat(queue,'lookout',start+3);
  blockChat(queue,'lookout',start+chatEndingOwedMs*10);
  observe(queue,start+4,['g3'],[hold('g1'),ended('g2','failed')]);
  // A chat from before connected_through existed: the migration counts from its first send.
  db(queue).exec('ALTER TABLE watch_superagent_chats DROP COLUMN connected_through');
  db(queue).prepare(`INSERT INTO watch_superagent_work(seq,handled,resolution) SELECT seq,?,? FROM watch_events WHERE kind='goal-ended' AND goal='g2'
    ON CONFLICT(seq) DO UPDATE SET handled=excluded.handled,resolution=excluded.resolution`)
    .run(start+5,JSON.stringify({actor:'auto',at:new Date(start+5).toISOString(),decision:'auto: delivered'}));
  // The installation restarts on the new release: a fresh queue opens the same file and migrates it.
  // Closed in this test, not in an after hook: hooks run in order, so the fixture's folder removal would run first (EPERM on Windows).
  const reopened=new WatchQueue(state);
  try{
    const ended2=events(reopened).find(event=>event.goal==='g2')!;
    const later=start+limits.pickupMs+10;
    observe(reopened,later-5,[],[hold('g1'),ended('g3','failed')]);
    const ended3=events(reopened).find(event=>event.goal==='g3'&&event.kind==='goal-ended')!;
    const late=later+limits.pickupMs+10;
    assert.deepEqual(missedIds(reopened,'lookout',late),[ended2.id,ended3.id]);
    const line=chatMissedLine('lookout',[ended2.id,ended3.id]);
    assert.match(line,/crucible superagent brief <event> --as lookout/);
    assert.match(line,/crucible superagent resume --as lookout/);
    assert.match(line,/clears this warning/);
    // brief clears the one it read; resume clears the rest.
    assert.deepEqual(reopened.clearMissedChatEvents('lookout','Read with crucible superagent brief.',late,[ended2.id]),[ended2.id]);
    assert.deepEqual(missedIds(reopened,'lookout',late),[ended3.id]);
    assert.deepEqual(reopened.clearMissedChatEvents('lookout','Shown by crucible superagent resume.',late),[ended3.id]);
    assert.equal(missedIds(reopened,'lookout',late),undefined);
    assert.match(filtered(reopened,'lookout',ended3.seq)??'',/Shown by crucible superagent resume/);
  }finally{reopened.close();}
});

test('reconnecting to a new chat counts missed deliveries from the new connection (#83 review gap)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['g1'],[]);
  blockChat(queue,'lookout',start+chatEndingOwedMs*10);
  observe(queue,start+2,[],[ended('g1','failed')]);
  const late=start+limits.pickupMs+10;
  assert.equal(missedIds(queue,'lookout',late)?.length,1);
  const before=Number((db(queue).prepare("SELECT connected_through AS n FROM watch_superagent_chats WHERE name='lookout'").get() as {n:number}).n);
  queue.connectSuperagentChat({name:'lookout'},'chat-new',start+3);
  const after=Number((db(queue).prepare("SELECT connected_through AS n FROM watch_superagent_chats WHERE name='lookout'").get() as {n:number}).n);
  assert.ok(after>before,'the new connection starts its own count');
});

test('an escalation already sent to the chat and then acknowledged is not filed as skipped (#83 review nit)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['g1'],[hold('g1')]);
  pumpChat(queue,'lookout',start+2);
  queue.tickSuperagent(start+limits.pickupMs+5);
  pumpChat(queue,'lookout',start+limits.pickupMs+6);
  const escalation=events(queue).find(event=>event.kind==='escalation')!;
  assert.ok(db(queue).prepare("SELECT 1 FROM watch_superagent_chat_sent WHERE name='lookout' AND seq=?").get(escalation.seq),'the chat was sent it');
  assert.equal(queue.acknowledge('lookout',escalation.id),true);
  assert.equal(filtered(queue,'lookout',escalation.seq),undefined);
});

test('the missed-chat banner keeps one key per identity as the list changes (#83 review nit)',()=>{
  const one=dashboardBanner(chatMissedLine('lookout',['a'])).key,two=dashboardBanner(chatMissedLine('lookout',['a','b'])).key;
  assert.equal(one,two);
  assert.notEqual(one,dashboardBanner(chatMissedLine('second',['a'])).key);
});

test('an ending raised before the identity registered is not owed to its chat and never shows as missed (public #83 follow-up)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  observe(queue,start+1,['g1','g2','g3'],[]);
  // Registration excludes earlier history for every listener, so the chat is not told of g1; g2 ended after it, so it is.
  const before:WatchCandidate={...ended('g1'),history:true,occurredAt:new Date(start-3*60_000).toISOString()};
  // The ending's time is the Temporal server's and the registration's the host's: one within two minutes of it counts as after it.
  const near:WatchCandidate={...ended('g3'),history:true,occurredAt:new Date(start-60_000).toISOString()};
  const after:WatchCandidate={...ended('g2'),history:true,occurredAt:new Date(start+2_000).toISOString()};
  observe(queue,start+3_000,[],[before,after,near]);
  const [old,fresh,close]=events(queue).filter(event=>event.kind==='goal-ended');
  assert.deepEqual(pumpChat(queue,'lookout',start+3_001).map(item=>item.ids).flat().sort(),[fresh!.id,close!.id].sort(),'only the later endings reach the chat');
  assert.match(filtered(queue,'lookout',old!.seq)??'',/before this superagent registered/);
  const late=start+limits.pickupMs+chatEndingOwedMs;
  queue.tickSuperagent(late);
  assert.deepEqual(missedIds(queue,'lookout',late)??[],[],`${old!.id} is excluded from the missed count`);
  assert.deepEqual(queue.superagents.missedChatEvents(late).get('lookout')??[],[]);
});

test('a chat that only shares its name with another still gets the endings that waited, once one is renamed (#1043)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start,'chat-id');
  observe(queue,start+1,['g1','g2'],[]);
  observe(queue,start+2,['g2'],[ended('g1')]);
  const claim=queue.reserveChatSend('lookout',start+2,5_000)!;
  queue.settleChatSend(claim,'Claude Code session chat not found. 2 open sessions have that name, so no message can pick this chat. Rename one of them with /rename.',start+100,start+3);
  assert.equal(queue.chatUnreachableLines().length,1);
  // Another goal ends while the chat is unreachable.
  observe(queue,start+4,[],[ended('g2')]);
  const endings=events(queue).filter(event=>event.kind==='goal-ended').map(event=>event.id);
  assert.deepEqual(pumpChat(queue,'lookout',start+200).flatMap(item=>item.ids),endings);
  assert.deepEqual(queue.chatUnreachableLines(),[]);
});

test('only Crucible\'s own sentence about a lost session counts as one (#1359)',()=>{
  for(const failure of ['Claude Code session my chat not found.','Codex session x not found. Ask the superagent to reconnect its chat.','Copilot CLI session 1-2 not found.'])
    assert.equal(chatSessionLost(failure),true,failure);
  for(const failure of ['Attachment not found.','Claude Code SendMessage failed: Attachment not found.','Message held by permission mode.',undefined])
    assert.equal(chatSessionLost(failure),false,failure);
});

test('a delivered message speaks of a held ticket only when one of the project waits (#1276)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  const sent:{text:string;ids:string[]}[]=[];
  observe(queue,start+1,['g1'],[]);
  observe(queue,start+2,[],[ended('g1')]);
  pump(queue,start+2,sent);
  const delivered=sent.find(item=>item.text.includes('State: delivered'))!.text;
  assert.doesNotMatch(delivered,/held ticket|answer its hold/);
});
