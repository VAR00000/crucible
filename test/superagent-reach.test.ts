import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {hashSuperagentToken,superagentDefaults} from '../src/superagent/superagent-queue.ts';
import {inspectWatchSuperagents,WatchQueue} from '../src/superagent/watch-queue.ts';
import {superagentReach} from '../src/superagent/superagent-reach.ts';
import {superagentListenerRow} from '../src/install/installer.ts';

const credential='11111111-1111-4111-8111-111111111111';

test('a connected chat is reachable without a heartbeat until a delivery fails, as the Superagent page decides it (#72)',t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-reach-'));
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  queue.installSuperagent({name:'lookout',tool:'claude',credential,tokenHash:hashSuperagentToken('test credential'),...superagentDefaults});
  const read=()=>inspectWatchSuperagents(state);
  assert.equal(read().reach.get('lookout')?.reachable,false);
  assert.equal(read().reach.get('lookout')?.state,'none');
  queue.connectSuperagentChat({name:'lookout',credential},'owner-chat',Date.now());
  let result=read();
  assert.equal(result.superagents[0]!.listening,false,'a connected chat sends no heartbeat');
  assert.equal(result.reach.get('lookout')?.reachable,true);
  assert.equal(result.reach.get('lookout')?.state,'chat');
  const db=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  try{db.prepare("UPDATE watch_superagent_chats SET failure='Message held by permission mode.' WHERE name='lookout'").run();}finally{db.close();}
  result=read();
  assert.equal(result.reach.get('lookout')?.reachable,false);
  assert.equal(result.reach.get('lookout')?.state,'chat-unreachable');
  queue.superagents.heartbeat({name:'lookout'});
  assert.equal(read().reach.get('lookout')?.reachable,true,'a listening session still reaches it');
  queue.superagents.pause('lookout',true,Date.now(),'owner');
  assert.equal(read().reach.get('lookout')?.state,'paused');
  assert.equal(read().reach.get('lookout')?.reachable,false);
});

test('superagentReach matches the page statuses for every state',()=>{
  const waking=(extra={})=>({limits:{},session:null,pausedReason:null,cooldownUntil:null,...extra});
  const state=(entry:Parameters<typeof superagentReach>[0])=>superagentReach(entry).state;
  const identity=(extra={})=>({listening:false,...extra});
  assert.equal(state({paused:true,chat:{failure:null},superagent:identity({listening:true})}),'paused');
  assert.equal(state({chat:{failure:null},superagent:identity()}),'chat');
  assert.equal(state({chat:{failure:'x'},superagent:identity()}),'chat-unreachable');
  assert.equal(state({superagent:identity({listening:true})}),'listening');
  assert.equal(state({superagent:identity({waking:waking({run:{}})})}),'awake');
  assert.equal(state({superagent:identity({waking:waking()})}),'wakes');
  assert.equal(superagentReach({superagent:identity({waking:waking()})}).reachable,true);
  assert.equal(state({superagent:identity({waking:waking({pausedReason:'cap'})})}),'stuck');
  assert.equal(superagentReach({superagent:identity({waking:waking({pausedReason:'cap'})})}).reachable,false);
  assert.equal(state({superagent:identity()}),'none');
  assert.equal(state({}),'registered');
});

test('the doctor row passes for a connected chat while a goal runs, and fails with the right fix after a failed delivery (#72)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-reach-row-'));
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  queue.installSuperagent({name:'lookout',tool:'claude',credential,tokenHash:hashSuperagentToken('test credential'),...superagentDefaults});
  const running=async()=>true;
  const before=await superagentListenerRow(state,running);
  assert.equal(before.row.ok,false);
  assert.match(before.row.note,/Goals are running and no superagent is reachable.*lookout: no chat is connected and no listener is running\. Connect a chat/);
  queue.connectSuperagentChat({name:'lookout',credential},'owner-chat',Date.now());
  const connected=await superagentListenerRow(state,running);
  assert.equal(connected.row.ok,true);
  assert.equal(connected.row.note,'1 of 1 reachable (chat connected).');
  assert.deepEqual(connected.health,{configured:1,listening:0,reachable:1,activeGoals:false});
  const db=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  try{db.prepare("UPDATE watch_superagent_chats SET failure='Message held by permission mode.' WHERE name='lookout'").run();}finally{db.close();}
  const failed=await superagentListenerRow(state,running);
  assert.equal(failed.row.ok,false);
  assert.equal(failed.row.required,true);
  assert.match(failed.row.note,/lookout: its chat is unreachable\. Reconnect it from the chat with crucible superagent connect --session "<current name>" --as lookout/);
  queue.superagents.pause('lookout',true,Date.now(),'helper');
  const paused=await superagentListenerRow(state,running);
  assert.equal(paused.row.ok,false);
  assert.match(paused.row.note,/lookout paused by helper.*Resume with crucible superagent resume <name>/);
  // With no running goal an unreachable superagent is a warning, not a failure.
  assert.equal((await superagentListenerRow(state,async()=>false)).row.ok,true);
});
