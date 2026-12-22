import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {checkIdentityReach} from '../src/superagent/superagent-start-reach.ts';
import {hashSuperagentToken,readGraceMs,superagentDefaults} from '../src/superagent/superagent-queue.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';

function setup(t:import('node:test').TestContext,tool:'claude'|'codex'='claude'){
  const state=mkdtempSync(join(tmpdir(),'crucible-start-reach-'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  queue.installSuperagent({...superagentDefaults,name:'lookout',credential:'fixture',tokenHash:hashSuperagentToken('sa_'+'d'.repeat(43)),tool,project:'fixture'});
  const chat=()=>queue.superagents.registrations().find(item=>item.name==='lookout')!;
  return {state,queue,chat};
}

test('a connected chat whose session the listing no longer has is recorded as unreachable when work starts, with a warning',async t=>{
  const f=setup(t);
  f.queue.connectSuperagentChat({name:'lookout'},'Old session',undefined,'old-id');
  assert.equal(f.chat().reach.state,'chat');
  const warnings=await checkIdentityReach(f.state,'lookout',{lookups:{claude:async()=>[{id:'new-id',name:'New session'}]}});
  assert.equal(f.chat().reach.state,'chat-unreachable');
  assert.match(f.chat().chat!.failure!,/Claude Code session Old session not found\./);
  assert.equal(f.queue.chatUnreachableLines().length,1,'the banner line exists at once');
  assert.equal(warnings.length,1);
  assert.match(warnings[0]!,/crucible superagent connect --session "<this chat's current session name>" --as lookout/);
  assert.match(warnings[0]!,/Old session/);
  // A second start does not record the failure again.
  assert.equal((await checkIdentityReach(f.state,'lookout',{lookups:{claude:async()=>[{id:'other',name:'Other'}]}})).length,1);
});

test('the mark only records the failure and makes the watcher\'s own delivery due; it owes and drops nothing',async t=>{
  const f=setup(t);
  f.queue.connectSuperagentChat({name:'lookout'},'Old session',undefined,'old-id');
  const before=Date.now();
  await checkIdentityReach(f.state,'lookout',{lookups:{claude:async()=>[{id:'new-id',name:'New'}]}});
  const row=(f.queue as unknown as {db:import('node:sqlite').DatabaseSync}).db.prepare('SELECT retry_at,attempts FROM watch_superagent_chats WHERE name=?').get('lookout')!;
  assert.ok(Number(row.retry_at)>=before&&Number(row.retry_at)<=Date.now(),'the next delivery is due now, not in a minute');
  assert.equal(f.queue.superagents.resumePending('lookout'),false,'no catch-up is owed: the delivery path decides that');
});

test('the chat the command runs in, an empty listing and a reconnected chat are never marked',async t=>{
  const f=setup(t);
  f.queue.connectSuperagentChat({name:'lookout'},'Old session',undefined,'old-id');
  const others=async()=>[{id:'new-id',name:'New'}];
  assert.deepEqual(await checkIdentityReach(f.state,'lookout',{env:{CLAUDE_CODE_SESSION_ID:'old-id'},lookups:{claude:others}}),[]);
  assert.deepEqual(await checkIdentityReach(f.state,'lookout',{lookups:{claude:async()=>[]}}),[]);
  assert.equal(f.chat().chat!.failure,null);
  // A reconnect while the lookup runs leaves the new connection alone.
  const warnings=await checkIdentityReach(f.state,'lookout',{lookups:{claude:async()=>{
    f.queue.connectSuperagentChat({name:'lookout'},'New',undefined,'new-id');
    return [{id:'other-id',name:'Other'}];}}});
  assert.deepEqual(warnings,[]);
  assert.equal(f.chat().chat!.failure,null);
  // A send that reached the chat while the listing was read proves it is there.
  const db=(f.queue as unknown as {db:import('node:sqlite').DatabaseSync}).db;
  await checkIdentityReach(f.state,'lookout',{lookups:{claude:async()=>{
    db.prepare('UPDATE watch_superagent_chats SET last_delivery=? WHERE name=?').run(Date.now(),'lookout');
    return [{id:'other-id',name:'Other'}];}}});
  assert.equal(f.chat().chat!.failure,null);
});

test('a chat the listing still has, or a listing that cannot be read, is neither marked nor warned about',async t=>{
  const f=setup(t);
  f.queue.connectSuperagentChat({name:'lookout'},'Chat',undefined,'chat-id');
  for(const lookup of [async()=>[{id:'chat-id',name:'Renamed'}],async()=>undefined,async()=>{throw Error('no claude');},
    ()=>new Promise<undefined>(()=>{})]){
    assert.deepEqual(await checkIdentityReach(f.state,'lookout',{lookups:{claude:lookup},timeoutMs:50}),[]);
    assert.equal(f.chat().reach.state,'chat');
    assert.equal(f.chat().chat!.failure,null);
  }
});

test('an identity with no chat, listener or waking is warned about; a chat on a CLI without a listing is not marked',async t=>{
  const bare=setup(t);
  const warnings=await checkIdentityReach(bare.state,'lookout',{lookups:{}});
  assert.equal(warnings.length,1);
  assert.match(warnings[0]!,/no chat, no listening session and no automatic waking/);
  const codex=setup(t,'codex');
  codex.queue.connectSuperagentChat({name:'lookout'},'thread',undefined,'thread-id');
  assert.deepEqual(await checkIdentityReach(codex.state,'lookout',{lookups:{codex:async()=>undefined}}),[]);
  assert.equal(codex.chat().chat!.failure,null);
  assert.deepEqual(await checkIdentityReach(codex.state,'nobody',{lookups:{}}),[]);
});

test('this command\'s own heartbeat does not count as a listener, a waiting read does',async t=>{
  const f=setup(t);
  f.queue.superagents.heartbeat({name:'lookout'});
  assert.equal(f.chat().superagent!.listening,true,'any command beats the heartbeat');
  assert.equal((await checkIdentityReach(f.state,'lookout',{lookups:{}})).length,1);
  f.queue.superagents.noteListenerRead('lookout',Date.now());
  assert.deepEqual(await checkIdentityReach(f.state,'lookout',{lookups:{}}),[]);
  // A listener busy with an event longer than the listening window is between waits: it is still not warned about.
  f.queue.superagents.noteListenerRead('lookout',Date.now()-superagentDefaults.listeningMs-60_000);
  assert.deepEqual(await checkIdentityReach(f.state,'lookout',{lookups:{}}),[]);
  f.queue.superagents.noteListenerRead('lookout',Date.now()-readGraceMs-1_000);
  assert.equal((await checkIdentityReach(f.state,'lookout',{lookups:{}})).length,1);
});
