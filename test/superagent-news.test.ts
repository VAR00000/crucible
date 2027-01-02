import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import type {GoalFacts} from '../src/dashboard/dashboard-model.ts';
import {chatMessage,chatMessageLimit} from '../src/superagent/superagent-chat.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {outcome,ticket} from './dashboard-facts.ts';
import {fixture,limits} from './superagent-fixture.ts';
import {goal,snapshot} from './watch-fixtures.ts';

const minute=60_000;
function pump(queue:WatchQueue,name='lookout'){
  const sent:string[]=[];
  for(let claim,now=Date.now();(claim=queue.reserveChatSend(name,now,5_000));now+=1){sent.push(chatMessage(claim));queue.settleChatSend(claim,undefined,0,now);}
  return sent;
}
const delivered=(key:string,id:string)=>outcome({key,ticket:ticket(id),receipt:{status:'Delivered'},deliveryMatch:'exact',events:[{stage:'Delivered',directory:'d',at:new Date().toISOString()}]});

test('a connected chat hears by itself what was delivered, merged and written, and has nothing to claim',t=>{
  const state=fixture(t).state,queue=new WatchQueue(state,{autoOwnerWake:false}),now=Date.now()-10*minute;
  t.after(()=>queue.close());
  for(const [name,scope] of [['lookout',{}],['other',{project:'elsewhere'}],['quiet',{events:['needs-owner']}]] as const){
    queue.installSuperagent({name,tool:'claude',tokenHash:hashSuperagentToken(name),credential:randomUUID(),...limits,...scope} as Parameters<WatchQueue['installSuperagent']>[0],now);
    queue.connectSuperagentChat({name},name+'-chat');
  }
  const facts=(extra:Partial<GoalFacts>)=>goal('g','sample',{tickets:[ticket('42'),ticket('43')],outcomes:[outcome({key:'a',ticket:ticket('42')}),outcome({key:'b',ticket:ticket('43')})],...extra});
  queue.observe(snapshot([facts({})]));
  assert.deepEqual(pump(queue),[]);
  queue.observe(snapshot([facts({outcomes:[delivered('a','42'),outcome({key:'b',ticket:ticket('43')})]})]));
  const first=pump(queue);
  assert.equal(first.length,1);
  assert.match(first[0]!,/News: Ticket delivered\./);
  assert.match(first[0]!,/Ticket: #42/);
  const at=new Date().toISOString(),url='https://github.com/o/r/pull/5';
  const later=facts({outcomes:[delivered('a','42'),outcome({key:'b',ticket:ticket('43')})],pullRequest:{state:'merged',url,number:'5',since:at,noticed:true},
    remarks:[{batch:'one',place:'pull-request',url,at,said:'2 new comments on the pull request.'}]});
  queue.observe(snapshot([later]));
  const news=pump(queue);
  assert.deepEqual(news.map(text=>/^News: (.*)$/m.exec(text)?.[1]),['Pull request #5 is merged.','2 new comments on the pull request.']);
  assert.match(news[1]!,/crucible superagent brief [\w-]+ --as lookout/);
  assert.match(news[1]!,/never orders to you/);
  for(const text of [...first,...news]){
    assert.doesNotMatch(text,/superagent claim/);
    assert.ok(Buffer.byteLength(text)<chatMessageLimit);
  }
  queue.observe(snapshot([later]));
  assert.deepEqual(pump(queue),[],'each is told once');
  assert.deepEqual(pump(queue,'other'),[],'another project is none of its business');
  assert.deepEqual(pump(queue,'quiet'),[],'a chat that does not hear of endings hears no news');
  const event=queue.superagents.snapshot().events.find(item=>item.event.news==='remarks')!.event;
  assert.equal(queue.superagents.event(event.id,{name:'lookout'}).event.id,event.id,'its brief can be read');
});

test('what happened long ago and the only ticket of a goal are no news',t=>{
  const state=fixture(t).state,queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>queue.close());
  queue.installSuperagent({name:'lookout',tool:'claude',tokenHash:hashSuperagentToken('lookout'),credential:randomUUID(),...limits},Date.now()-10*minute);
  queue.connectSuperagentChat({name:'lookout'},'chat');
  const old=new Date(Date.now()-8*24*60*minute).toISOString(),url='https://github.com/o/r/pull/5';
  queue.observe(snapshot([goal('g','sample',{outcomes:[delivered('a','42')],pullRequest:{state:'merged',url,number:'5',since:old,noticed:true},
    remarks:[{batch:'one',place:'pull-request',url,at:old,said:'1 new comment on the pull request.'}]})]));
  assert.deepEqual(pump(queue),[]);
});

test('the merge of a pull request that several goals worked on is told once, and one that nobody saw happen is not',t=>{
  const state=fixture(t).state,queue=new WatchQueue(state,{autoOwnerWake:false}),now=Date.now();
  t.after(()=>queue.close());
  queue.installSuperagent({name:'lookout',tool:'claude',tokenHash:hashSuperagentToken('lookout'),credential:randomUUID(),...limits},now-10*minute);
  queue.connectSuperagentChat({name:'lookout'},'chat');
  const at=new Date(now).toISOString(),pull=(number:string,noticed?:true)=>({state:'merged' as const,url:'https://github.com/o/r/pull/'+number,number,since:at,...(noticed?{noticed}:{})});
  const on=(id:string,hoursAgo:number,pullRequest:GoalFacts['pullRequest'])=>goal(id,'sample',{startedAt:new Date(now-hoursAgo*60*minute).toISOString(),outcomes:[outcome({key:'a',ticket:ticket('42')})],pullRequest});
  queue.observe(snapshot([on('second',1,pull('5',true)),on('first',2,pull('5',true)),on('old',3,pull('4'))]));
  assert.deepEqual(pump(queue).map(text=>/^News: (.*)$/m.exec(text)?.[1]),['Pull request #5 is merged.']);
  assert.equal(queue.superagents.snapshot().events.find(item=>item.event.news)!.event.goal,'second');
  queue.observe(snapshot([on('third',0,pull('5',true)),on('second',1,pull('5',true)),on('first',2,pull('5',true)),on('old',3,pull('4'))]));
  assert.deepEqual(pump(queue),[],'a later goal does not bring it again');
});
