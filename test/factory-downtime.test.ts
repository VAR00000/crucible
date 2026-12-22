import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import type {WatchCandidate} from '../src/superagent/watch-events.ts';
import {factoryPaused,resumeGraceMs} from '../src/superagent/factory-downtime.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {renderResume} from '../src/superagent/superagent-resume.ts';
import type {WatchQueue} from '../src/superagent/watch-queue.ts';
import {fixture,limits} from './superagent-fixture.ts';

const hour=3_600_000,start=Date.UTC(2026,11,14,18);
const install=(queue:WatchQueue,name:string,now:number)=>
  queue.installSuperagent({name,tool:'codex',tokenHash:hashSuperagentToken(name),credential:randomUUID(),...limits},now);
const hold=(goal:string):WatchCandidate=>({key:goal+'-hold',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
  event:{kind:'needs-owner',project:'sample',goal,ticket:'#42',reason:'A ticket needs an owner decision.'}});
const ended=(goal:string):WatchCandidate=>({key:goal+'-ended',event:{kind:'goal-ended',project:'sample',goal,ticket:null,state:'delivered',reason:'Goal delivered.'}});
const observe=(queue:WatchQueue,time:number,active:string[],candidates:WatchCandidate[])=>
  queue.observe({time:new Date(time).toISOString(),complete:true,active,uncertain:[],candidates});
/** The test's wall clock: the detector's staleness is judged by it, as in production. */
let wall=start;
const clock=(t:TestContext)=>{wall=start;t.mock.method(Date,'now',()=>wall);};
const report=(queue:WatchQueue,at:number)=>{wall=at;queue.reportDetector(at);};
const tick=(queue:WatchQueue,at:number)=>{wall=at;queue.tickSuperagent(at);};
/** The dashboard reports every minute while it runs. */
const running=(queue:WatchQueue,from:number,to:number)=>{
  for(let at=from+60_000;at<to;at+=60_000)report(queue,at);
  report(queue,to);
};
const escalations=(queue:WatchQueue,now:number)=>queue.superagents.snapshot(now).events.filter(item=>item.event.kind==='escalation');

test('time the Factory was down is not lateness: deadlines resume after boot plus the grace period (public #55)',t=>{
  clock(t);
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  observe(queue,start,['parked'],[hold('parked')]);
  report(queue,start+1000);
  // Worker and dashboard stay off for ten hours, the VM boots; a command runs before the dashboard reports.
  const boot=start+10*hour;
  tick(queue,boot);
  assert.equal(escalations(queue,boot).length,0,'a stale detector means the Factory is down: nothing is late');
  report(queue,boot);
  tick(queue,boot+limits.pickupMs+1);
  assert.equal(escalations(queue,boot+limits.pickupMs+1).length,0,'no escalation for the time the machine was off');
  running(queue,boot,boot+resumeGraceMs-2000);
  tick(queue,boot+resumeGraceMs-1);
  assert.equal(escalations(queue,boot+resumeGraceMs-1).length,0,'the grace period after boot is not lateness either');
  const later=boot+resumeGraceMs+limits.pickupMs+1;
  running(queue,boot+resumeGraceMs-2000,later-1000);
  tick(queue,later);
  assert.equal(escalations(queue,later).length,1,'an unattended hold still escalates once the deadline runs again');
});

test('a deliberate pause stops deadlines and its time counts as downtime (public #55, #60)',t=>{
  clock(t);
  const {queue,state}=fixture(t);
  install(queue,'lookout',start-1);
  observe(queue,start,['parked'],[hold('parked')]);
  report(queue,start+1000);
  assert.equal(factoryPaused(state),undefined,'works when the pause file never appears');
  writeFileSync(join(state,'factory-pause.json'),JSON.stringify({since:new Date(start+2000).toISOString(),by:'owner',phase:'pausing'}));
  assert.equal(factoryPaused(state),undefined,'a pause that has not finished (or failed) does not freeze deadlines');
  writeFileSync(join(state,'factory-pause.json'),JSON.stringify({since:new Date(start+2000).toISOString(),by:'owner',phase:'paused'}));
  assert.equal(factoryPaused(state)?.by,'owner');
  const during=start+5*hour;
  running(queue,start+1000,during);
  tick(queue,during);
  assert.equal(escalations(queue,during).length,0,'deadlines do not run while paused');
  rmSync(join(state,'factory-pause.json'));
  report(queue,during+1000);
  tick(queue,during+limits.pickupMs+2000);
  assert.equal(escalations(queue,during+limits.pickupMs+2000).length,0);
  const later=during+resumeGraceMs+limits.pickupMs+2000;
  running(queue,during+1000,later-1000);
  tick(queue,later);
  assert.equal(escalations(queue,later).length,1);
});

test('the resume digest lists endings, holds by age with claim commands, waiting holds and downtime (public #55)',t=>{
  clock(t);
  const {queue,state}=fixture(t);
  mkdirSync(state,{recursive:true});
  install(queue,'lookout',start-1);
  observe(queue,start,['a','b','p1','p2'],[hold('p1')]);
  observe(queue,start+1000,['p1','p2'],[hold('p1'),hold('p2'),ended('a'),ended('b')]);
  report(queue,start+2000);
  const boot=start+10*hour;
  report(queue,boot);
  const digest=queue.resumeDigest('lookout',boot);
  assert.equal(digest.ended.length,2);
  assert.deepEqual(digest.decisions.map(item=>item.goal),['p1','p2'],'oldest first');
  for(const item of digest.decisions)assert.match(item.claim,/crucible superagent claim \S+ --as lookout/);
  assert.equal(digest.factory.downtime.length,1);
  const text=renderResume(digest);
  assert.match(text,/^Crucible: resume/);
  assert.ok(Buffer.byteLength(text)<=1024,text);
  for(const item of [...digest.ended,...digest.decisions])assert.ok(text.includes(item.event),text);
});

test('the first contact after a gap gets one resume message even for a short backlog; connecting again is idempotent (public #55)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',start-1);
  const actor={name:'lookout'};
  queue.superagents.heartbeat(actor,start);
  queue.connectSuperagentChat(actor,'chat',start);
  observe(queue,start+1000,['p1','p2'],[hold('p1'),hold('p2')]);
  const back=start+10*hour;
  queue.superagents.heartbeat(actor,back);
  queue.connectSuperagentChat(actor,'chat',back);
  queue.connectSuperagentChat(actor,'chat',back+1);
  assert.equal(queue.resumeDigest('lookout',back).since,new Date(start).toISOString(),'away since the last heartbeat before the gap');
  const claim=queue.reserveChatSend('lookout',back+2,5_000)!;
  assert.ok('summary' in claim,'two events after a gap are still one message');
  queue.settleChatSend(claim,undefined,0,back+2);
  observe(queue,back+10,['p3'],[hold('p3')]);
  const next=queue.reserveChatSend('lookout',back+11,5_000)!;
  assert.ok('event' in next,'later events arrive one by one again');
});
