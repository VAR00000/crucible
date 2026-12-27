import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {recordAppliedUpdate} from '../src/platform/update-applied.ts';
import {hashSuperagentToken,superagentDefaults} from '../src/superagent/superagent-queue.ts';
import {WatchDelivery} from '../src/superagent/watch-delivery.ts';
import type {WatchCandidate} from '../src/superagent/watch-events.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {cliDouble,fixture} from './superagent-fixture.ts';

const token='sa_'+'t'.repeat(43),minute=60_000,hour=60*minute;

/** A connected chat whose messages arrive, whether or not anyone there acts on them, and a dashboard that looks every minute. */
function chat(t:TestContext,start=Date.UTC(2026,11,23,8)){
  let delivery:WatchDelivery|undefined;
  t.after(()=>delivery?.stop());
  const {queue,state,superagents}=fixture(t),actor={name:'lookout',run:randomUUID()};
  queue.verifyHooks=async()=>true;
  // The deadlines count while the dashboard reports, in the test's own clock.
  superagents.frozen=()=>false;
  queue.installSuperagent({name:actor.name,tool:'claude',tokenHash:hashSuperagentToken(token),credential:randomUUID(),...superagentDefaults},start-1);
  superagents.heartbeat(actor,start);
  queue.connectSuperagentChat(actor,'chat',start);
  const sent:{at:number;text:string}[]=[];
  let now=start,failure:string|undefined,during:(()=>void)|undefined;
  // By goal, or by `goal/ticket` for a goal with several tickets that wait.
  const holds=new Map<string,string>();
  delivery=new WatchDelivery(queue,{now:()=>now,retryMs:minute,lookupSessions:async()=>[],
    sendChat:async(_session,text)=>{during?.();during=undefined;if(failure)return failure;sent.push({at:(now-start)/minute,text});return undefined;}});
  const observe=(...more:WatchCandidate[])=>queue.observe({time:new Date(now).toISOString(),complete:true,active:[...new Set([...holds.keys()].map(key=>key.split('/')[0]!))],uncertain:[],candidates:[...[...holds].map(([key,hold])=>{
    const [goal,outcome='o']=key.split('/') as [string,string?];
    return {key:hold,stable:true as const,hold,outcome,holdType:'ticket' as const,event:{kind:'needs-owner' as const,project:'sample',goal,ticket:outcome==='o'?'#1':outcome,reason:'Use JSON or CSV?'}};
  }),...more]});
  return {queue,state,superagents,actor,sent,
    hold:(key:string)=>{
      const [goal,outcome]=key.split('/');
      holds.set(key,'H-'+key);observe();
      return superagents.snapshot(now).events.find(item=>item.event.goal===goal&&item.event.kind==='needs-owner'&&(!outcome||item.event.ticket===outcome))!.event.id;
    },
    settle:(goal:string)=>{holds.delete(goal);observe();},
    end:(goal:string)=>observe({key:goal+'-ended',event:{kind:'goal-ended',project:'sample',goal,ticket:null,state:'failed',reason:'Goal failed.'}}),
    warn:(reason:string)=>observe({key:reason,event:{kind:'banner',project:null,goal:null,ticket:null,reason}}),
    escalation:(event:string)=>superagents.snapshot(now).events.find(item=>item.event.kind==='escalation'&&item.event.relatedEvent===event)!.event,
    /** Something that happens while the next message is on its way. */
    duringSend:(work:()=>void)=>{during=work;},
    fail:(reason?:string)=>{failure=reason;},
    now:()=>now,
    async pass(minutes:number){
      for(let count=0;count<minutes;count++){
        now+=minute;
        queue.tickSuperagent(now);
        await delivery!.pump();
      }
    }};
}
const reminders=(sent:{at:number;text:string}[])=>sent.filter(item=>/^Crucible: still waiting/.test(item.text));

const over=(sent:{at:number;text:string}[])=>sent.filter(item=>/^Crucible: over/.test(item.text));
// Portal fault 68: the chat listed four open holds of which three were gone, and asked the owner about them.
test('a chat hears once, and in one message, that what it was told about is over',async t=>{
  const {state,superagents,actor,sent,hold,settle,pass}=chat(t);
  const first=hold('g1'),second=hold('g2');
  await pass(2);
  const unheard=hold('g3');
  settle('g3');
  superagents.pause('lookout',true);
  settle('g1');settle('g2');
  await pass(3);
  assert.equal(over(sent).length,0,'a paused listener is sent nothing');
  superagents.pause('lookout',false);
  // The waiting idle notice goes first.
  await pass(2);
  assert.equal(over(sent).length,1);
  const {text}=over(sent)[0]!;
  assert.match(text,new RegExp(`^Crucible: over \\(2\\)\\. Answered or gone.*: ${first} g1, ${second} g2\nDo not ask the owner about them again\\.`));
  assert.ok(!text.includes(unheard)&&!text.includes('JSON'),'only what it heard of, by ids');
  // A new process has only the database: nothing is said twice.
  const again=new WatchQueue(state,{autoOwnerWake:false});
  // Closed here: Windows removes no folder with an open database, and the fixture's own hook, registered first, runs first.
  try{assert.deepEqual(again.superagents.chatOver(actor.name),{news:[],own:[]});}finally{again.close();}
  await pass(60);
  assert.equal(over(sent).length,1);
});

test('the chat that ended a hold itself is not told that it is over, and one that read a question is',async t=>{
  const {superagents,actor,sent,hold,settle,pass,now}=chat(t);
  hold('g1');
  await pass(1);
  superagents.noteChatActed(actor.name,'g1',undefined,'succeeded',now());
  settle('g1');
  const read=hold('g2');
  // It read the question before any message about it arrived.
  superagents.chatTold(actor.name,[read]);
  settle('g2');
  await pass(2);
  assert.deepEqual(over(sent).map(item=>/: (\S+) g2\n/.exec(item.text)?.[1]),[read]);
  assert.ok(!over(sent)[0]!.text.includes('g1'));
});

// The chat amends one ticket; what someone else does to another ticket of the same goal is not its own doing.
test('only a command that succeeded, on that ticket, keeps the chat from hearing that a hold is over, and a record of who settled it comes first',async t=>{
  const {superagents,actor,hold,settle,pass,now}=chat(t);
  const a=hold('g1/a'),b=hold('g1/b'),c=hold('g1/c'),d=hold('g1/d');
  await pass(2);
  const act=(outcome:string,phase:'started'|'succeeded'|'failed')=>superagents.noteChatActed(actor.name,'g1',outcome,phase,now());
  const over=()=>Object.fromEntries(Object.entries(superagents.chatOver(actor.name,now())).map(([whose,items])=>[whose,items.map(item=>item.event)]));
  act('a','succeeded');
  superagents.ownerAnswered(b,'answer','Use CSV.',undefined,now());
  act('c','started');act('c','failed');
  settle('g1/a');settle('g1/b');settle('g1/c');
  act('d','started');
  settle('g1/d');
  assert.deepEqual(over(),{news:[b,c],own:[a]},'what ends while the command on it runs waits for the result');
  act('d','succeeded');
  assert.deepEqual(over(),{news:[b,c],own:[a,d]});
  // The owner's answer is on record, so the chat's own command on that ticket changes nothing.
  act('b','succeeded');
  assert.deepEqual(over().news,[b,c]);
});

test('a chat that took a hold and did nothing is told again, at growing intervals, until it reads what waits (#1110)',async t=>{
  const {superagents,actor,sent,hold,pass}=chat(t);
  const event=hold('g1');
  await pass(1);
  assert.match(sent[0]!.text,new RegExp(`^Crucible: needs-owner \\(event ${event}\\)`));
  await pass(11);
  // The missed pick-up goes to the owner; without a phone the chat hears of it, and how to answer.
  assert.equal(sent.length,2);
  assert.match(sent[1]!.text,/^Crucible: needs you \(escalation .* for event /);
  assert.match(sent[1]!.text,new RegExp(`crucible superagent claim ${event} --as lookout\\ncrucible superagent brief ${event} --as lookout$`));
  await pass(12*60);
  const times=reminders(sent).map(item=>item.at-sent[1]!.at);
  assert.deepEqual(times,[15,45,105,225,465,705],'15 minutes, then twice as long each time, at most 4 hours');
  assert.equal(sent.length,2+times.length,'nothing else is sent');
  const text=reminders(sent)[0]!.text;
  assert.match(text,new RegExp(`Decide now, oldest first \\(1\\): ${event} g1`));
  assert.match(text,/Run crucible superagent resume --as lookout now: it shows the title, question and choices of each\. It only lists: it answers, claims and changes no request\. Once you have read them there, these reminders stop\.$/);
  assert.ok(Buffer.byteLength(text)<=1024);
  // Reading the digest is the answer: the chat knows, and the owner may take their time.
  superagents.heartbeat(actor,sent.at(-1)!.at*minute+Date.UTC(2026,11,23,8));
  superagents.settleChatReminders('lookout');
  await pass(24*60);
  assert.equal(reminders(sent).length,times.length);
  assert.deepEqual(superagents.chatReminders('lookout',Number.MAX_SAFE_INTEGER),[]);
});

test('a chat that acts on a hold is never reminded of it, and one that is at work is left alone (#1110)',async t=>{
  const {superagents,actor,sent,hold,settle,now,pass}=chat(t);
  const first=hold('g1');
  await pass(2);
  superagents.claim(first,actor,now());
  // The chat asks its owner, so the claim lapses.
  await pass(50);
  assert.deepEqual(reminders(sent),[]);
  const second=hold('g2');
  settle('g1');
  await pass(1);
  assert.match(sent.at(-1)!.text,new RegExp(second));
  // It runs commands on other work and will read the message when it is done.
  for(let count=0;count<8;count++){superagents.heartbeat(actor,now());await pass(5);}
  assert.deepEqual(reminders(sent),[]);
  await pass(20);
  assert.equal(reminders(sent).length,1,'after it went quiet without a word about the second hold');
  settle('g2');
  await pass(12*60);
  assert.equal(reminders(sent).length,1,'a settled hold is never mentioned again');
});

test('a reminder that cannot be sent is tried again, and a paused superagent gets none (#1110)',async t=>{
  const {superagents,sent,hold,fail,now,pass}=chat(t);
  hold('g1');
  await pass(12);
  fail('Chat send command exited with code 1.');
  await pass(60);
  assert.deepEqual(reminders(sent),[]);
  fail();
  await pass(40);
  assert.equal(reminders(sent).length,1);
  superagents.pause('lookout',true,now());
  await pass(12*60);
  assert.equal(reminders(sent).length,1);
});

test('a hold whose pick-up was missed can still be claimed and answered from the chat (#1144)',async t=>{
  const {superagents,actor,sent,hold,now,pass}=chat(t);
  const event=hold('g1');
  await pass(30);
  assert.equal(superagents.snapshot(now()).events.find(item=>item.event.id===event)!.escalation,'Pick-up deadline missed.');
  assert.equal(superagents.claim(event,actor,now()).name,'lookout');
  // The owner takes their time in the chat; the answer renews the claim that lapsed meanwhile, as it does for any other hold.
  await pass(20);
  assert.equal(superagents.beginOwnerWay(event,actor,now()).id,event);
  superagents.finishOwnerWay(event,'lookout','recheck','The owner said so.',false,now());
  const messages=sent.length;
  await pass(6*60);
  assert.equal(sent.length,messages);
  assert.equal(superagents.snapshot(now()).events.some(item=>item.status==='unhandled'),false,'the escalation closes with its hold');
});

test('a hold handed to the owner after a missed deadline says what they decide, and is theirs from then on (#1144)',async t=>{
  const {queue,superagents,actor,sent,hold,escalation,now,pass}=chat(t);
  const event=hold('g1');
  await pass(12);
  const raised=escalation(event).id,messages=sent.length;
  superagents.claim(event,actor,now());
  queue.escalateSuperagent(event,actor,'The owner chose CSV before; is that still so?',now());
  assert.deepEqual([escalation(event).id,escalation(event).reason],[raised,'The owner chose CSV before; is that still so?']);
  assert.throws(()=>superagents.beginOwnerWay(event,actor,now()),/Claim this event/);
  await pass(24*60);
  assert.equal(sent.length,messages,'the owner was told once');
});

test('the reminders end with the escalation too, and wait for a claim, a digest and a hold that left the scope (#1110)',async t=>{
  const {queue,superagents,actor,hold,escalation,now,pass}=chat(t);
  const due=(after=hour)=>superagents.chatReminders('lookout',now()+after).map(item=>item.goal);
  const first=hold('g1');
  await pass(12);
  assert.deepEqual(due(),['g1']);
  queue.acknowledge('lookout',escalation(first).id);
  assert.deepEqual(due(),[]);
  hold('g2');
  const third=hold('g3');
  await pass(3);
  assert.deepEqual(due(),['g2','g3']);
  // Another superagent works on it: nothing to remind of until its claim lapses.
  queue.installSuperagent({name:'second',tool:'claude',tokenHash:hashSuperagentToken('sa_'+'u'.repeat(43)),credential:randomUUID(),...superagentDefaults},now()-hour);
  superagents.claim(third,{name:'second',run:randomUUID()},now());
  assert.deepEqual(superagents.chatReminders('lookout',now()+minute).map(item=>item.goal),[]);
  assert.deepEqual(due(),['g2','g3']);
  // A digest names everything that waits, so the next reminder starts its wait again.
  superagents.noteBoot('lookout',now(),now());
  await pass(1);
  assert.deepEqual(due(14*minute),[]);
  assert.deepEqual(due(16*minute),['g2','g3']);
  superagents.heartbeat(actor,now());
  queue.changeSuperagentScope('lookout',{project:'other'});
  assert.deepEqual(due(),[]);
});

test('reminders leave the catch-up alone: what ended meanwhile is still new to the chat (#1110)',async t=>{
  const {queue,superagents,actor,sent,hold,end,now,pass}=chat(t);
  hold('g1');
  await pass(5);
  end('g2');
  await pass(8*60);
  assert.ok(reminders(sent).length>3);
  superagents.heartbeat(actor,now());
  assert.deepEqual(queue.resumeDigest('lookout',now()).ended.map(item=>item.goal),['g2']);
});

test('a deferred hold that returns reaches the chat that deferred it (#1110)',async t=>{
  const {superagents,actor,sent,hold,now,pass}=chat(t);
  const event=hold('g1');
  await pass(2);
  superagents.claim(event,actor,now());
  superagents.defer(event,actor,{reason:'The owner is away.',until:now()+3*hour},now());
  await pass(3*60-1);
  assert.equal(sent.length,1);
  // The return is news, so it does not wait until a chat at work goes quiet, and it comes before the new pick-up deadline.
  superagents.heartbeat(actor,now());
  await pass(2);
  assert.match(sent[1]!.text,/^Crucible: still waiting for lookout\. .*or its deferral ended\.\nDecide now, oldest first \(1\): /);
});

test('every connected chat hears once of an applied update, even when nothing was down (#1143)',async t=>{
  const {queue,state,superagents,sent,warn,now,pass}=chat(t);
  // The update that brought this notice records itself after the first look, which finds only the one before.
  recordAppliedUpdate(state,{from:'1.4.0',to:'1.5.0',at:new Date(now()-24*hour).toISOString()});
  assert.deepEqual(queue.noteUpdates(now()),[]);
  await pass(5);
  recordAppliedUpdate(state,{from:'1.5.0',to:'1.6.0',channel:'stable',at:new Date(now()).toISOString()});
  // A message that reached the chat between the update and the first look does not hide the update.
  warn('Disk is almost full.');
  await pass(1);
  assert.equal(sent.length,1);
  assert.deepEqual(queue.noteUpdates(now()),['lookout']);
  assert.deepEqual(queue.noteUpdates(now()),[]);
  await pass(2);
  assert.equal(sent.length,2);
  assert.match(sent[1]!.text,/Update applied: 1\.5\.0 -> 1\.6\.0\. Run crucible whatsnew and tell the owner .* read them again before you use them\./);
  assert.match(sent[1]!.text,/Next: Read what is new and tell the owner\./);
  // Two updates before the next look: the notes start at the first of them. A chat that read the digest itself is not told again.
  recordAppliedUpdate(state,{from:'1.6.0',to:'1.6.1',at:new Date(now()).toISOString()});
  recordAppliedUpdate(state,{from:'1.6.1',to:'1.7.0',at:new Date(now()+1).toISOString()});
  assert.deepEqual(queue.noteUpdates(now()+2),['lookout']);
  await pass(1);
  assert.match(sent[2]!.text,/1\.6\.0 -> 1\.6\.1; 1\.6\.1 -> 1\.7\.0\. Run crucible whatsnew --since 1\.6\.0 and tell/);
  recordAppliedUpdate(state,{from:'1.7.0',to:'1.8.0',at:new Date(now()+1).toISOString()});
  superagents.clearResumePending('lookout',now()+2);
  assert.deepEqual(queue.noteUpdates(now()+3),[]);
  await pass(6*60);
  assert.deepEqual(sent.slice(3).map(item=>item.text.split('\n')[0]!.replace(/[0-9a-f]{8}-[-0-9a-f]+/g,'<id>')),
    ['Crucible: needs you (escalation <id> for event <id>)'],'the warning nobody picked up is no question, so it is not repeated');
});

test('superagent resume --as ends the reminders (#1110)',async t=>{
  const {state,superagents,hold,now,pass}=chat(t,Date.now()-hour);
  hold('g1');
  await pass(2);
  assert.equal(superagents.chatReminders('lookout',now()+hour).length,1);
  const result=cliDouble(state,{},token,state)(['superagent','resume'],'lookout');
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/Decide now, oldest first \(1\)/);
  assert.deepEqual(superagents.chatReminders('lookout',Date.now()+hour),[]);
});

test('an update noted while another message is on its way still reaches every chat (#1143)',async t=>{
  const {queue,state,superagents,actor,sent,fail,end,duringSend,now,pass}=chat(t);
  const second={name:'second',run:randomUUID()};
  queue.installSuperagent({name:second.name,tool:'claude',tokenHash:hashSuperagentToken('sa_'+'u'.repeat(43)),credential:randomUUID(),...superagentDefaults},now()-1);
  superagents.heartbeat(second,now());
  queue.connectSuperagentChat(second,'chat-2',now());
  end('g0');
  await pass(1);
  sent.length=0;
  // The new dashboard sends its boot digest while `crucible update` finishes.
  superagents.noteBoot('lookout',now()-hour,now());
  duringSend(()=>{
    recordAppliedUpdate(state,{from:'1.5.0',to:'1.6.0',at:new Date(now()+1).toISOString()});
    assert.deepEqual(queue.noteUpdates(now()+2),['lookout','second']);
  });
  await pass(1);
  // The chats cannot be reached for a while, and one of them runs a command after a quiet spell.
  fail('Chat send command exited with code 1.');
  await pass(30);
  superagents.heartbeat(actor,now());
  fail();
  await pass(20);
  const updates=sent.filter(item=>/Update applied: 1\.5\.0 -> 1\.6\.0/.test(item.text)).map(item=>item.text);
  assert.deepEqual(updates.map(text=>/^Crucible: resume for (\w+)/.exec(text)?.[1]).sort(),['lookout','second']);
  assert.match(sent[0]!.text,/Ended while away \(1\)/);
  assert.doesNotMatch(updates.find(text=>text.includes('for lookout'))!,/Ended while away/,'the first digest told it already');
  // The first digest was written before the update, so it leaves the update to the second.
  assert.doesNotMatch(sent[0]!.text,/Update applied/);
  // One unreadable look at the record does not make old updates news.
  const record=join(state,'update-applied.json'),kept=readFileSync(record,'utf8');
  writeFileSync(record,'');
  assert.deepEqual(queue.noteUpdates(now()),[]);
  writeFileSync(record,kept);
  assert.deepEqual(queue.noteUpdates(now()),[]);
});

test('a digest that waits keeps what the chat missed before it, and settles also when the clock was set back (#1143)',async t=>{
  const {queue,superagents,actor,sent,fail,end,now,pass}=chat(t);
  await pass(20);
  end('g0');
  await pass(1);
  assert.equal(sent.length,1);
  fail('Chat send command exited with code 1.');
  superagents.noteBoot('lookout',now(),now()+30*minute);
  await pass(1);
  superagents.heartbeat(actor,now());
  assert.deepEqual(queue.resumeDigest('lookout',now()).ended.map(item=>item.goal),['g0'],'its own message may have been lost');
  fail();
  await pass(20);
  const digests=sent.filter(item=>item.text.startsWith('Crucible: resume'));
  assert.equal(digests.length,1);
  assert.match(digests[0]!.text,/Ended while away \(1\)/);
});

// Portal faults 80 and 193: the same alarm came ten times, five came at once, and all were about questions the chat had already passed on.
test('questions nobody picked up make one message, one the chat has read makes none, and one without a receipt is not sent for ever',async t=>{
  const {superagents,actor,sent,hold,now,pass}=chat(t);
  const read=hold('g1');
  await pass(1);
  superagents.record({superagent:actor.name,action:'brief',event:read,result:'ok'},now());
  const events=[hold('g2'),hold('g3'),hold('g4')];
  await pass(14);
  const alarms=()=>sent.filter(item=>/^Crucible: needs you/.test(item.text));
  assert.equal(alarms().length,1,sent.map(item=>item.text).join('\n---\n'));
  assert.match(alarms()[0]!.text,/^Crucible: needs you\. Nobody picked up 3 questions in time/);
  for(const event of events)assert.ok(alarms()[0]!.text.includes(event));
  assert.ok(!alarms()[0]!.text.includes(read));
  assert.match(alarms()[0]!.text,/crucible superagent resume --as lookout/);

  const second=chat(t),lost=second.hold('h1');
  await second.pass(9);
  let tries=0;
  second.fail('Claude Code did not confirm delivery.');
  const send=second.queue.reserveChatSend.bind(second.queue);
  second.queue.reserveChatSend=(...args)=>{const claim=send(...args);if(claim&&'event' in claim&&claim.event.relatedEvent===lost)tries++;return claim;};
  await second.pass(60);
  assert.equal(tries,2,'twice at most');
});
