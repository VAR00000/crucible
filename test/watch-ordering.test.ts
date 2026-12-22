import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {hashSuperagentToken,superagentDefaults} from '../src/superagent/superagent-queue.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {type WatchCandidate} from '../src/superagent/watch-events.ts';
import {snapshot,watchState} from './watch-fixtures.ts';

test('released warnings collapse by condition across intervening events',async t=>{
  const queue=new WatchQueue(watchState(t),{autoOwnerWake:false});
  try{
    const actor={name:'listener',run:randomUUID()};
    queue.installSuperagent({...actor,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
      ...superagentDefaults,events:['banner']});
    const sample=snapshot([]);
    const wait=()=>queue.wait(actor.name,{timeoutMs:0,actor});
    const claimed:string[]=[];
    for(const condition of ['A','B','A']){
      queue.observe({...sample,candidates:[{key:condition,event:{
        kind:'banner',project:null,goal:null,ticket:null,reason:condition,
      }}]});
      const event=await wait();
      assert.equal(event?.reason,condition);
      queue.superagents.claim(event.id,actor);
      claimed.push(event.id);
    }
    for(const id of claimed)queue.superagents.release(id,actor);
    const pending:string[]=[];
    for(let event;event=await wait();)pending.push(event.reason);
    assert.deepEqual(pending,['A','B']);
  }finally{queue.close();}
});

test('progress uses each watcher’s ending delivery and the observation order',async t=>{
  const directory=watchState(t);
  let queue=new WatchQueue(directory,{autoOwnerWake:false});
  try{
    for(const name of ['reader','waiting','resumed'])queue.register({name,events:['progress','goal-ended']});
    queue.superagents.pause('resumed',true);
    const sample=snapshot([]);
    const candidate=(kind:'progress'|'goal-ended',reason:string):WatchCandidate=>({
      key:reason,event:{kind,project:'p',goal:'g',ticket:null,reason},
    });
    queue.observe({...sample,candidates:[candidate('progress','Before.'),candidate('goal-ended','Finished.'),
      candidate('progress','Same observation.')]});
    assert.equal((await queue.wait('reader',{timeoutMs:0}))?.kind,'goal-ended');
    await assert.rejects(queue.wait('waiting',{timeoutMs:0,write:()=>{throw Error('output unavailable');}}),/output unavailable/);
    queue.register({name:'registered-after',events:['progress']});
    queue.superagents.pause('resumed',false);
    queue.close();
    queue=new WatchQueue(directory,{autoOwnerWake:false});
    queue.observe({...sample,candidates:[candidate('progress','After.')]});
    const drain=(name:string)=>{
      const progress:string[]=[];
      while(queue.progress(name,event=>progress.push(event.reason))) {/* Drain the separate progress feed. */}
      return progress;
    };
    assert.deepEqual(drain('reader'),['Before.','Same observation.','Goal already ended. After.']);
    assert.deepEqual(drain('waiting'),['Before.','Same observation.','After.']);
    assert.deepEqual(drain('registered-after'),['Goal already ended. After.']);
    assert.deepEqual(drain('resumed'),['Before.','Same observation.','Goal already ended. After.']);
  }finally{queue.close();}
});

test('an activation does not report an ending again unless the goal\'s final state changed',t=>{
  const queue=new WatchQueue(watchState(t),{autoOwnerWake:false});
  try{
    queue.register({name:'reader',events:['goal-ended']});
    const base=Date.now();
    const iso=(offset:number)=>new Date(base+offset).toISOString();
    const ending=(key:string,state:'delivered'|'failed',at:number):WatchCandidate=>({key,stable:true,history:true,occurredAt:iso(at),
      event:{kind:'goal-ended',project:'p',goal:'g1',ticket:null,reason:state==='delivered'?'Goal delivered.':'Goal failed.',state}});
    const observe=(candidate:WatchCandidate[],offset:number)=>queue.observe({...snapshot([]),time:iso(offset),candidates:candidate});
    const ended=()=>queue.wakeEventsAfter(0).events.filter(event=>event.kind==='goal-ended');
    observe([],0);
    observe([ending('end-1','delivered',100)],200);
    assert.equal(ended().length,1);
    // The activation sees the same delivered goal under a changed identity, and its earlier event and dedupe records are gone.
    observe([],300);
    observe([ending('end-after-activation','delivered',100)],400);
    assert.equal(ended().length,1,'The delivered ending was already reported');
    // A real change of state is reported once.
    observe([],500);
    observe([ending('end-after-fix','failed',100)],600);
    assert.deepEqual(ended().map(event=>event.reason),['Goal delivered.','Goal failed.']);
  }finally{queue.close();}
});
