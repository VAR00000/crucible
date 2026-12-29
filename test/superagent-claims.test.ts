import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {cliDouble,fixture,hold,install,limits,start} from './superagent-fixture.ts';
import {fixtureStates} from './dashboard-fixtures.ts';
import {requireHookFixtureRoot,watchState} from './watch-fixtures.ts';

test('a claim fences a second run and a second superagent, expires after a crash, and is overridden by the owner',t=>{
  const {queue,superagents}=fixture(t);
  const first=install(queue,'first'),second=install(queue,'second'),event=hold(queue);
  const a={name:first.name,run:randomUUID()},b={name:second.name,run:randomUUID()};
  superagents.claim(event,a,start);
  assert.throws(()=>superagents.claim(event,{...a,run:randomUUID()},start+1),/being handled by first since/);
  assert.throws(()=>superagents.claim(event,b,start+1),/being handled by first since/);
  superagents.heartbeat(a,start+4_000);
  assert.throws(()=>superagents.claim(event,b,start+5_001),/being handled by first/);
  superagents.claim(event,b,start+9_001);
  assert.throws(()=>superagents.assertClaim(event,a,start+9_002),/being handled by second/);
  superagents.ownerAnswered(event,'answer','Use line breaks.','Owner choice.',start+9_002);
  assert.equal(superagents.snapshot(start+9_002).events.find(item=>item.event.id===event)?.status,'handled');
  assert.deepEqual(superagents.log().slice(0,2).map(row=>[row.superagent,row.action,row.decision]),
    [['owner','answer','Use line breaks.'],['owner','override claim',null]]);
});

test('a crashed claimant is offered the same event again after lease expiry (intended, test updated: waits settle deadlines by the clock)',async t=>{
  const {queue,superagents}=fixture(t);
  let now=start;
  t.mock.method(Date,'now',()=>now);
  install(queue,'lookout');
  const event=hold(queue);
  assert.equal((await queue.wait('lookout',{timeoutMs:0}))?.id,event);
  superagents.claim(event,{name:'lookout',run:randomUUID()},start);
  assert.equal(await queue.wait('lookout',{timeoutMs:0}),undefined);
  now+=limits.leaseMs+1;
  queue.tickSuperagent(now);
  assert.equal((await queue.wait('lookout',{timeoutMs:0}))?.id,event);
  assert.equal(await queue.wait('lookout',{timeoutMs:0}),undefined);
  assert.equal(superagents.claim(event,{name:'lookout',run:randomUUID()},now).name,'lookout');
  assert.equal(queue.wakeEventsAfter(0).events.some(row=>row.kind==='escalation'),false);
});

test('a retry after claimant expiry reuses the accepted Temporal update',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {queue,superagents,state}=fixture(t);
  install(queue,'first');install(queue,'second');
  const event=hold(queue),first={name:'first',run:randomUUID()},second={name:'second',run:randomUUID()};
  const decision={action:'answer' as const,answer:'json',decision:'Use JSON.',reason:'The API reads JSON.'};
  const received=new Set<string>(),accepted=Promise.withResolvers<void>(),response=Promise.withResolvers<void>();
  const receive=(key:string,fence:()=>void)=>{fence();received.add(key);};
  superagents.claim(event,first,start);
  const interrupted=runSuperagentDecision(superagents,event,first,decision,async(key,_decision,_target,fence)=>{
    receive(key,fence);
    accepted.resolve();
    await response.promise;
  },()=>start);
  const superseded=assert.rejects(interrupted,/Already resolved by second at .*: Use JSON\./);
  try{
    await accepted.promise;
    const now=start+limits.leaseMs+1;
    const restarted=new WatchQueue(state);
    try{
      restarted.tickSuperagent(now);
      restarted.superagents.claim(event,second,now);
      const retry=await runSuperagentDecision(restarted.superagents,event,second,decision,async(key,_decision,_target,fence)=>{
        receive(key,fence);
      },()=>now);
      assert.equal(received.size,1,'the workflow must recognise the retry while recording the original answer');
      assert.equal(retry.key,[...received][0]);
    }finally{restarted.close();}
  }finally{response.resolve();await superseded;}
  assert.equal(superagents.log().filter(row=>row.event===event&&row.action==='answer'&&row.result==='handled').length,1);
});

test('only a refusal or an error before submission reads as "nothing changed"; a failure while applying is marked as recorded (public #50)',async t=>{
  const {runSuperagentDecision,SuperagentDecisionRefused,recordedDecisionFailures}=await import('../src/superagent/superagent-actions.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'lookout');
  const actor={name:'lookout',run:randomUUID()},event=hold(queue);
  superagents.claim(event,actor,start);
  const decision={action:'answer' as const,answer:'json',decision:'Use JSON.',reason:'The API reads JSON.'};
  const refused=new SuperagentDecisionRefused('The hold changed.'),broken=Error('Temporal is unreachable.');
  await assert.rejects(runSuperagentDecision(superagents,event,actor,decision,async()=>{throw refused;},()=>start),refused);
  assert.equal(recordedDecisionFailures.has(refused),false,'a refusal changed nothing');
  superagents.claim(event,actor,start+1);
  await assert.rejects(runSuperagentDecision(superagents,event,actor,decision,async()=>{throw broken;},()=>start),broken);
  assert.equal(recordedDecisionFailures.has(broken),true,'an error after the intent was recorded may have changed state');
});

for(const submission of ['saved','failed','accepted'] as const)test(
  'the owner can replace a claimant decision and the override is recorded ('+submission+')',async t=>{
    const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
    const {queue,superagents}=fixture(t);
    install(queue,'lookout');
    const actor={name:'lookout',run:randomUUID()},event=hold(queue);
    const original={action:'answer' as const,answer:'json',decision:'Use JSON.',reason:'The API reads JSON.'};
    const owner={...original,answer:'xml',decision:'Use XML.',reason:'The owner confirmed the contract.'};
    superagents.claim(event,actor,start);
    let originalKey:string|undefined;
    if(submission==='saved')superagents.beginDecision(event,actor,original,start);
    else {
      const sent=runSuperagentDecision(superagents,event,actor,original,async (key,_decision,_target,fence)=>{
        fence();
        originalKey=key;
        if(submission==='failed')throw Error('Connection lost before sending.');
      },()=>start);
      if(submission==='failed')await assert.rejects(sent,/Connection lost/);
      else await sent;
    }
    const result=await runSuperagentDecision(superagents,event,undefined,owner,async (key,decision,_target,fence)=>{
      fence();
      assert.deepEqual(decision,owner);
      assert.notEqual(key,originalKey);
    },()=>start+1);
    assert.equal(result.status,'handled');
    const actions=superagents.log().filter(row=>row.event===event&&row.superagent==='owner');
    assert.deepEqual(actions.find(row=>row.action.startsWith('override '))?.reason,actor.name);
    assert.deepEqual(actions.filter(row=>row.action==='answer'&&row.result==='handled').map(row=>row.decision),[owner.decision]);
});

test('an expired claimant’s saved intent is abandoned and fenced before the owner or a new claimant answers',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'first');install(queue,'second');
  const first={name:'first',run:randomUUID()},second={name:'second',run:randomUUID()};
  const old={action:'answer' as const,answer:'json',decision:'Use JSON.',reason:'The first claimant chose JSON.'};
  const replacement={...old,answer:'xml',decision:'Use XML.',reason:'The contract calls for XML.'};
  for(const [n,answerer] of [undefined,second].entries()){
    const begun=start+n*60_000,expired=begun+limits.leaseMs+1;
    const event=hold(queue,begun,'hold-'+n,'goal-'+n);
    superagents.claim(event,first,begun);
    const saved=superagents.beginDecision(event,first,old,begun)!;
    if(n===0)queue.tickSuperagent(expired);
    assert.equal(buildSuperagentBrief(superagents,event,answerer,fixtureStates(begun).idle!,[],expired).pendingDecision,null);
    if(answerer)superagents.claim(event,answerer,expired);
    let appliedKey:string|undefined;
    const result=await runSuperagentDecision(superagents,event,answerer,replacement,async (key,decision,_target,fence)=>{
      fence();
      appliedKey=key;
      assert.deepEqual(decision,replacement);
      assert.throws(()=>superagents.assertAttempt(event,saved.attempt,first,'answer',expired),
        new RegExp('being handled by '+(answerer?.name??'owner'),'i'));
    },()=>expired);
    assert.equal(result.status,'handled');
    assert.notEqual(appliedKey,'superagent-event-'+event);
    const audit=superagents.log().find(row=>row.event===event&&row.result==='abandoned');
    assert.deepEqual([audit?.superagent,audit?.decision,audit?.reason],['first',old.decision,old.reason]);
  }
});

test('a hold closed by the answer itself still counts as applied, while a claim displaced by another fails (live run)',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'scout');install(queue,'rival');
  const actor={name:'scout',run:randomUUID()},rival={name:'rival',run:randomUUID()};
  const input={action:'answer' as const,answer:'proceed',decision:'proceed',reason:'The owner approved.'};
  const closeHold=(time:number)=>queue.observe({time:new Date(time).toISOString(),complete:true,active:['t1'],uncertain:[],candidates:[]});
  const event=hold(queue,start,'hold-close');
  superagents.claim(event,actor,start);
  const result=await runSuperagentDecision(superagents,event,actor,input,async(_key,_decision,_target,fence)=>{
    fence();
    closeHold(start+1_000);
    fence();
  },()=>start+2_000);
  assert.equal(result.status,'handled');
  const row=superagents.event(event,undefined,start+3_000).work!;
  assert.ok(row.applied!=null&&row.handled!=null);
  const other=hold(queue,start+10_000,'hold-other','t2');
  superagents.claim(other,actor,start+10_000);
  await assert.rejects(runSuperagentDecision(superagents,other,actor,input,async(_key,_decision,_target,fence)=>{
    superagents.takeOver(other,start+11_000);
    fence();
  },()=>start+12_000),/Claim this event|being handled|superseded/i);
  void rival;
});

test('a saved 1.4.0 needs-owner subscription receives the same escalation as an explicit subscription',async t=>{
  const {state,queue}=fixture(t,requireHookFixtureRoot());
  queue.register({name:'legacy',project:'sample',events:['needs-owner'],
    wake:{method:'command',cwd:state,command:{executable:process.execPath,args:[]}}});
  queue.register({name:'outside',project:'other',events:['needs-owner']});
  queue.register({name:'explicit',events:['escalation']});
  const db=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  try {
    db.prepare(`UPDATE watch_registrations SET document=json_set(document,'$.events',json('["needs-owner"]')) WHERE name='legacy'`).run();
  }finally{db.close();}
  install(queue,'lookout');
  const upgraded=new WatchQueue(state);
  try{
    const event=hold(queue);
    const request=upgraded.claim('legacy',start,5000);
    assert.ok(request);
    assert.equal(request.event.id,event);
    upgraded.settle(request,{},start);
    queue.tickSuperagent(start+limits.pickupMs);
    const escalation=await queue.wait('explicit',{timeoutMs:0});
    assert.equal(escalation?.relatedEvent,event);
    assert.equal(upgraded.claim('legacy',start+limits.pickupMs,5000)?.event.id,escalation?.id);
    assert.equal(await queue.wait('outside',{timeoutMs:0}),undefined);
    assert.equal(queue.superagents.snapshot(start+limits.pickupMs).events.find(row=>row.event.id===event)?.status,'unhandled');
  }finally{upgraded.close();}
});

test('a 1.4.0 wait registration keeps receiving events without credentials after adoption',t=>{
  const {state,queue}=fixture(t),name='legacy',now=Date.now();
  queue.register({name,project:'sample',events:['needs-owner']});
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(name),...limits},now,true);
  const event=hold(queue,now);
  const run=cliDouble(state,{},'');
  const wait=run(['watch','wait','--name',name,'--timeout','0','--no-detector-check']);
  assert.equal(wait.status,0,wait.stderr);
  assert.equal(JSON.parse(wait.stdout).id,event);
});

test('an adopted 1.4.0 watcher can acknowledge holds and read progress without credentials',t=>{
  const {state,queue}=fixture(t),name='legacy',now=Date.now();
  const events=['needs-owner','progress'] as const;
  queue.register({name,project:'sample',events:[...events]});
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(name),...limits},now,true);
  queue.installSuperagent({name:'new',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('new'),...limits,events:[...events]},now);
  queue.observe({time:new Date(now).toISOString(),complete:true,active:['t1'],uncertain:[],candidates:['sample','other'].map(project=>({
    key:`progress:${project}`,stable:true,event:{kind:'progress' as const,project,goal:'t1',ticket:null,reason:'Review progress'},
  }))});
  const event=hold(queue,now);
  const run=cliDouble(state,{},''),ack=['watch','ack',event,'--name'],progress=['watch','list','--progress','--name'];
  const acknowledged=run([...ack,name]);
  assert.equal(acknowledged.status,0,acknowledged.stderr);
  const read=run([...progress,name]);
  assert.equal(read.status,0,read.stderr);
  assert.equal(JSON.parse(read.stdout).project,'sample');
  assert.equal(run([...progress,name]).stdout,'');
  const wait=run(['watch','wait','--name',name,'--timeout','0','--no-detector-check']);
  assert.equal(wait.status,0,wait.stderr);
  assert.equal(wait.stdout,'');
  for(const args of [ack,progress])assert.match(run([...args,'new']).stderr,/credential/);
});

test('removing an adopted identity preserves the original 1.4.0 registration and delivery position',async t=>{
  const {state,queue}=fixture(t),name='legacy',now=Date.now();
  queue.register({name,project:'sample',goal:'t1',events:['needs-owner']});
  const first=hold(queue,now,'acknowledged');
  assert.equal((await queue.wait(name,{timeoutMs:0}))?.id,first);
  assert.equal(queue.acknowledge(name,first),true);
  queue.superagents.addSchedule({registration:name,name:'Existing reminder',cron:'0 9 * * *'},now);
  const file=join(state,'watcher','queue.sqlite'),db=new DatabaseSync(file,{readOnly:true});
  try{
    const registration=()=>db.prepare('SELECT * FROM watch_registrations WHERE name=?').get(name);
    const acknowledgements=()=>db.prepare('SELECT seq FROM watch_acknowledged WHERE name=?').all(name);
    const before=registration(),delivered=acknowledgements(),scoped=queue.list(),schedules=queue.superagents.schedules(name);
    queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(name),...limits},now+1,true);
    queue.superagents.pause(name,true,now+2);
    const run=cliDouble(state,{},'');
    const removed=run(['superagent','remove',name]);
    assert.equal(removed.status,0,removed.stderr);
    assert.equal(queue.superagents.isSuperagent(name),false);
    assert.deepEqual(registration(),before);
    assert.deepEqual(acknowledgements(),delivered);
    assert.deepEqual(queue.list(),scoped);
    assert.deepEqual(queue.superagents.schedules(name),schedules);
    assert.match(removed.stdout,/Removed the superagent identity for legacy\./);
    assert.equal(queue.superagents.paused(name),false);
    const next=hold(queue,now+3,'remaining');
    assert.equal((await queue.wait(name,{timeoutMs:0}))?.id,next);
  }finally{db.close();}
});

test('two wait registrations wake for the same hold and one answer reaches the workflow (intended, test updated: both waits run before pick-up expires)',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {queue,state}=fixture(t),second=new WatchQueue(state);
  try{
    t.mock.method(Date,'now',()=>start);
    install(queue,'first');install(queue,'second');
    const event=hold(queue),applied:string[]=[];
    const decision={action:'answer' as const,decision:'Use JSON.',reason:'The API reads JSON.'};
    const watchers=[[queue,'first'],[second,'second']] as const;
    const wakes=await Promise.all(watchers.map(([active,name])=>active.wait(name,{timeoutMs:0})));
    assert.deepEqual(wakes.map(wake=>wake?.id),[event,event]);
    const outcome=await Promise.allSettled(watchers.map(async([active,name])=>{
      const actor={name,run:randomUUID()};
      active.superagents.claim(event,actor,start);
      await runSuperagentDecision(active.superagents,event,actor,decision,async key=>{
        await Promise.resolve();
        applied.push(key);
      },()=>start);
    }));
    assert.equal(outcome.filter(item=>item.status==='fulfilled').length,1);
    assert.match(String(outcome.find(item=>item.status==='rejected')?.reason),/being handled by|already handled/);
    assert.equal(applied.length,1);
    assert.ok(applied[0]?.startsWith('superagent-event-'+event));
  }finally{second.close();}
});

test('a failed attempt releases its lease and a retry uses the same durable decision and key',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {queue,superagents}=fixture(t);
  const identity=install(queue,'lookout'),event=hold(queue),actor={name:identity.name,run:randomUUID()};
  const decision={action:'answer' as const,answer:'json',decision:'Use JSON. Preserve line breaks.',reason:'The API reads JSON.'};
  const applied=new Set<string>();
  const apply=async (key:string)=>{applied.add(key);throw Error('Connection lost after the server accepted the answer.');};
  superagents.claim(event,actor,start);
  await assert.rejects(runSuperagentDecision(superagents,event,actor,decision,apply,()=>start),/Connection lost/);
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  assert.deepEqual(buildSuperagentBrief(superagents,event,actor,fixtureStates(start).idle!,[],start).pendingDecision,decision);
  const retry={...actor,run:randomUUID()};
  superagents.claim(event,retry,start+1);
  await assert.rejects(runSuperagentDecision(superagents,event,retry,{...decision,answer:'xml'},async()=>{},()=>start+1),/original decision/i);
  await runSuperagentDecision(superagents,event,retry,decision,async key=>{applied.add(key);},()=>start+2);
  await runSuperagentDecision(superagents,event,retry,decision,async key=>{applied.add(key);},()=>start+3);
  assert.equal(applied.size,1);
  const answers=superagents.log().filter(row=>row.action==='answer'&&row.result==='handled');
  assert.deepEqual(answers.map(row=>[row.event,row.decision,row.reason]),[[event,decision.decision,decision.reason]]);
});

test('removing an automatic superagent preserves a deferred wake and stops covering new holds',t=>{
  const {queue,state}=fixture(t),now=Date.now();
  queue.installSuperagent({name:'lookout',tool:'codex',tokenHash:hashSuperagentToken('lookout'),credential:randomUUID(),
    ...limits,launcher:{executable:process.execPath,args:[],cwd:state,protocol:true}},now);
  queue.reportDetector(now);
  const event=hold(queue,now);
  assert.equal(queue.ownerWakeTarget(event).event,null);
  queue.removeSuperagent('lookout');
  const deadline=now+limits.pickupMs;
  queue.tickSuperagent(deadline-1);
  assert.equal(queue.ownerWakeTarget(event).event,null);
  queue.tickSuperagent(deadline);
  const escalated=queue.superagents.snapshot(deadline).events.find(item=>item.event.relatedEvent===event);
  assert.equal(escalated?.event.reason,'Pick-up deadline missed.');
  assert.equal(queue.ownerWakeTarget(event).event,escalated?.event.id);
  const next=hold(queue,deadline+1,'second','t2');
  assert.equal(queue.ownerWakeTarget(next).event,next);
});

test('the supervised tick durably escalates missed pick-up and abandoned handling once and preserves healthy claims',async t=>{
  const {queue,superagents,state}=fixture(t);
  install(queue,'helper');install(queue,'lookout');
  queue.register({name:'owner-watch',events:['escalation']});
  const actor={name:'lookout',run:randomUUID()},event=hold(queue);
  const escalation=()=>queue.wait('owner-watch',{timeoutMs:0});
  const tick=(time:number)=>queue.tickSuperagent(time);
  superagents.claim(event,actor,start+9_000);
  for(let offset=13_000;offset<=69_000;offset+=4_000){
    superagents.heartbeat(actor,start+offset);
    tick(start+offset);
  }
  assert.equal(await escalation(),undefined);
  assert.equal(superagents.get('lookout',start+69_000).listening,true);
  tick(start+74_001);
  tick(start+129_000);
  tick(start+130_000);
  const abandoned=await escalation();
  assert.equal(abandoned?.relatedEvent,event);
  assert.equal(abandoned.superagent,'lookout');
  assert.equal(await escalation(),undefined);
  assert.equal(superagents.snapshot(start+130_000).events.find(item=>item.event.id===event)?.status,'unhandled');
  assert.equal(superagents.get('lookout',start+130_000).listening,false);
  const next=hold(queue,start+131_000,'second','t2');
  tick(start+141_000);
  assert.equal((await escalation())?.relatedEvent,next);
  const {auditStateConsistency}=await import('../src/install/consistency-audit.ts');
  assert.deepEqual((await auditStateConsistency(state,undefined,{offline:true})).findings,[]);
});

test('cron and once schedules persist, pause, and target only their registration (intended, test updated: reminders are read before pick-up expires)',async t=>{
  const {queue,superagents,state}=fixture(t);
  let now=start;
  t.mock.method(Date,'now',()=>now);
  install(queue,'lookout'); install(queue,'other');
  superagents.addSchedule({name:'health',registration:'lookout',cron:'*/5 * * * *',note:'Review health.'},start);
  superagents.addSchedule({name:'once',registration:'lookout',at:new Date(start+60_000).toISOString()},start);
  superagents.pauseSchedule('once',true);
  const reopened=new WatchQueue(state);
  try{
    now=start+300_000;
    reopened.tickSuperagent(now);
    assert.equal(await reopened.wait('other',{timeoutMs:0}),undefined);
    const scheduled=await reopened.wait('lookout',{timeoutMs:0});
    assert.deepEqual([scheduled?.kind,scheduled?.schedule,scheduled?.note],['scheduled','health','Review health.']);
    reopened.tickSuperagent(now);
    assert.equal(await reopened.wait('lookout',{timeoutMs:0}),undefined);
    reopened.superagents.pauseSchedule('once',false);
    now=start+301_000;
    reopened.tickSuperagent(now);
    assert.equal(await reopened.wait('other',{timeoutMs:0}),undefined);
    assert.equal((await reopened.wait('lookout',{timeoutMs:0}))?.schedule,'once');
    assert.deepEqual(reopened.superagents.schedules().map(item=>[item.name,item.nextRun,item.lastRun]),[
      ['health',new Date(start+600_000).toISOString(),new Date(start+300_000).toISOString()],
      ['once',null,new Date(start+301_000).toISOString()],
    ]);
    assert.throws(()=>reopened.superagents.addSchedule({name:'invalid',registration:'lookout',cron:'echo broken'},now),/cron/i);
  }finally{reopened.close();}
});

test('the brief is scoped to the event, includes the named hold and presents newest personal notes first',async t=>{
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'sample'}); install(queue,'other');
  const event=hold(queue),actor={name:'lookout',run:randomUUID()};
  superagents.note('lookout','First note.',start);
  superagents.note('lookout','Latest note.',start+1);
  superagents.note('other','Private to the other superagent.',start+1);
  const view=structuredClone(fixtureStates(start)['phone-hold-after-replan']!);
  const goal=view.needsYou[0]!;
  goal.project='sample';
  goal.outcomes[0]!.hold='H2';
  const brief=buildSuperagentBrief(superagents,event,actor,view,['CONTEXT.md'],start+1);
  assert.equal(brief.ticket?.key,'capture');
  assert.deepEqual(brief.notes.map(note=>note.text),['Latest note.','First note.']);
  assert.ok(brief.ways.some(way=>way.answer==='recheck'));
  assert.ok(!JSON.stringify(brief).includes('Private to the other superagent'));
  const foreign=hold(queue,start+2,'foreign','t2','different');
  assert.throws(()=>buildSuperagentBrief(superagents,foreign,actor,view,[],start+2),/scope/i);
});

// Public #45: a goal ticket refuses a superagent's free-form ruling, which could cut scope past the reviewed narrowing path.
// The owner's own ruling still applies, and so does one from an identity the owner delegated owner authority over the project.
test('a hold that refuses a superagent ruling offers it only to the owner and to delegated owner authority',async t=>{
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'sample'});
  superagents.setPermissionsAndOwnerProjects('lookout',['amend'],[],[],start);
  const event=hold(queue),actor={name:'lookout',run:randomUUID()};
  const view=structuredClone(fixtureStates(start)['phone-hold-after-replan']!);
  const goal=view.needsYou[0]!;
  goal.project='sample';
  Object.assign(goal.outcomes[0]!,{asks:{id:'H2',kind:'recheck',cause:{kind:'check-failed'},reason:'It failed.',rulingRefused:true}});
  const answers=(brief:{commands:string[]})=>brief.commands.some(command=>command.startsWith('crucible superagent answer '));
  const scoped=buildSuperagentBrief(superagents,event,actor,view,[],start+1);
  assert.equal(scoped.rulingRefused,true);
  // Its only answer is the Re-check way out (#973): no offered answer and no ruling.
  assert.deepEqual(scoped.ways.map(way=>way.answer),['recheck'],JSON.stringify(scoped.ways));
  assert.equal(scoped.proposal,null);
  assert.match(scoped.ruling??'',/owner/);
  assert.match(scoped.ruling??'',/crucible notify escalate/);
  assert.doesNotMatch(scoped.ruling??'',/--grant amend/);
  const owner=buildSuperagentBrief(superagents,event,undefined,view,[],start+1);
  assert.equal(owner.rulingRefused,false,'the owner\'s own ruling applies');
  assert.ok(answers(owner));
  superagents.setPermissionsAndOwnerProjects('lookout',[],['amend'],['sample'],start+2);
  const delegated=buildSuperagentBrief(superagents,event,actor,view,[],start+3);
  assert.equal(delegated.rulingRefused,false);
  assert.ok(answers(delegated));
  assert.match(delegated.ruling??'',/owner authority/);
  // Portal fault 84: the owner's first plain words are the ruling.
  assert.match(delegated.ruling??'',/also when it changes the scope or the acceptance: pass it on now, and never ask them to call it a ruling/);
  // Their own words for a changed invariant brought the same question back (#1271).
  assert.match(delegated.ruling??'',/When their words change a recorded invariant, that is the permission: add a line "Change the recorded invariant </);
  // The page says beforehand which chat cannot take the owner's own words.
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  goal.outcomes[0]!.need=goal.need={...goal.need!,kind:'owner-decision',outcome:goal.outcomes[0]!.key};
  const chat=(ownerProjects:string[])=>withSuperagentDashboard(view,{events:[],log:[],registrations:[{name:'lookout',project:'sample',events:['needs-owner'],
    chat:{session:'c'},reach:{chatConnected:true},superagent:{tool:'claude',ownerProjects}}]} as unknown as Parameters<typeof withSuperagentDashboard>[1]).needsYou[0]!.need!.chats![0]!.offeredOnly;
  assert.deepEqual([chat([]),chat(['other']),chat(['sample']),chat(['*'])],['sample','sample',undefined,undefined]);
});

// Public #61: the answer that integrates on a reviewer pass without its evidence arrays is the owner's. A default superagent is not
// offered it and `superagent answer` refuses it; the owner and an identity with owner authority over the project give it.
test('an answer that is the owner\'s alone is offered to and accepted from the owner only, and integrating on the reviewer pass is not recommended',async t=>{
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const {ownerOnlyAnswerRefusal}=await import('../src/superagent/superagent-start.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'sample'});
  const event=hold(queue),actor={name:'lookout',run:randomUUID()};
  const view=structuredClone(fixtureStates(start)['phone-hold-after-replan']!);
  const goal=view.needsYou[0]!;
  goal.project='sample';
  const accept={id:'A1',label:'Integrate on the reviewer pass and the recorded evidence',acceptFinalReview:true as const,consequence:'Delivers.',amendment:'Owner: integrate.'};
  Object.assign(goal.outcomes[0]!,{asks:{id:'H2',kind:'recheck',reason:'It could not run.',rulingRefused:true,ask:{question:'Integrate?',why:'Re-check asks again.',suggestions:[accept]},
    cause:{kind:'final-review',resumeCondition:'Re-checking again fails the same way: the reviewer left out the same fields.'}}});
  const answers=(brief:{commands:string[]})=>brief.commands.some(command=>command.startsWith('crucible superagent answer '));
  const scoped=buildSuperagentBrief(superagents,event,actor,view,[],start+1);
  assert.deepEqual(scoped.ways.map(way=>way.answer),['recheck'],JSON.stringify(scoped.ways));
  assert.deepEqual(scoped.proposal?.suggestions??[],[],'a superagent without owner authority is not offered it');
  assert.match(scoped.resumeCondition??'',/fails the same way/,'the brief carries the final review hold\'s resume condition');
  assert.equal((accept as {recommended?:true}).recommended,undefined);
  const owner=buildSuperagentBrief(superagents,event,undefined,view,[],start+1);
  assert.deepEqual(owner.proposal?.suggestions.map(item=>item.id),['A1']);
  assert.ok(answers(owner));
  assert.equal(owner.proposal?.suggestions[0]?.recommended,undefined);
  assert.match(ownerOnlyAnswerRefusal(superagents,actor,'sample',accept)??'',/owner/i);
  assert.equal(ownerOnlyAnswerRefusal(superagents,undefined,'sample',accept),undefined);
  assert.equal(ownerOnlyAnswerRefusal(superagents,actor,'sample',{}),undefined);
  // An answer that changes a recorded rule is the owner's too (#1119).
  const rule={id:'A1',label:'Use the proposed ruling',consequence:'Changes the recorded invariant 6.',amendment:'Settled by the owner, ruling 1 for "rounding": Round to even.\nRule: Change the recorded invariant 6: round half to even.'};
  const keep={id:'A2',label:'Keep trying under the current wording',consequence:'Work may stop again.',amendment:'Owner: keep the current acceptance.'};
  goal.outcomes[0]!.asks!.ask!.suggestions=[rule,keep];
  const withheld=buildSuperagentBrief(superagents,event,actor,view,[],start+1);
  assert.deepEqual(withheld.proposal?.suggestions,[keep]);
  assert.match(withheld.ruling??'',/One answer of this hold is the owner's and is not listed here\. Escalate/);
  assert.match(ownerOnlyAnswerRefusal(superagents,actor,'sample',rule)??'',/Changing a recorded invariant is the owner's answer\. Escalate it with crucible notify escalate; /);
  assert.equal(ownerOnlyAnswerRefusal(superagents,actor,'sample',keep),undefined);
  goal.outcomes[0]!.asks!.ask!.suggestions=[accept];
  superagents.setPermissionsAndOwnerProjects('lookout',[],['amend'],['sample'],start+2);
  const delegated=buildSuperagentBrief(superagents,event,actor,view,[],start+3);
  assert.deepEqual(delegated.proposal?.suggestions.map(item=>item.id),['A1']);
  assert.ok(answers(delegated));
  assert.equal(ownerOnlyAnswerRefusal(superagents,actor,'sample',accept),undefined);
});

test('only the owner says that neither passage of a contradiction has to change: the recheck permission alone does not offer it',async t=>{
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'sample'});
  const event=hold(queue),actor={name:'lookout',run:randomUUID()};
  const view=structuredClone(fixtureStates(start)['phone-hold-after-replan']!);
  const goal=view.needsYou[0]!;
  goal.project='sample';
  Object.assign(goal.outcomes[0]!,{asks:{id:'H2',kind:'decision',reason:'Two prices.',goOn:true,rulingRefused:true,cause:{kind:'contradiction',passages:['It costs 33 cents.','It costs 50 cents.']}}});
  const read=(who?:typeof actor)=>buildSuperagentBrief(superagents,event,who,view,[],start+3),offered=(who?:typeof actor)=>read(who).ways.some(way=>way.answer==='recheck');
  assert.equal(offered(),true,'the owner');
  assert.equal(offered(actor),false);
  assert.doesNotMatch(read(actor).ruling??'',/recheck/);
  superagents.setPermissionsAndOwnerProjects('lookout',['amend'],[],[],start);
  assert.equal(offered(actor),true);
  assert.match(read(actor).ruling??'',/"recheck"\} when the owner says that neither passage has to change/);
  superagents.setPermissionsAndOwnerProjects('lookout',[],['amend'],['sample'],start+1);
  assert.equal(offered(actor),true);
  superagents.setPermissionsAndOwnerProjects('lookout',[],[],['another'],start+2);
  assert.equal(offered(actor),false,'owner authority for another project');
  // What is missing outside the code keeps the recheck permission.
  Object.assign(goal.outcomes[0]!,{asks:{...goal.outcomes[0]!.asks,kind:'recheck',cause:{kind:'outside-missing'}}});
  assert.equal(offered(actor),true);
});

// Public #57 follow-up (#906): a Re-check that would fail the same way is neither listed nor offered to a superagent.
test('a hold that withholds Re-check lists no recheck command in the brief',async t=>{
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'sample'});
  const event=hold(queue),actor={name:'lookout',run:randomUUID()};
  const view=structuredClone(fixtureStates(start)['phone-hold-after-replan']!);
  const goal=view.needsYou[0]!;
  goal.project='sample';
  Object.assign(goal.outcomes[0]!,{asks:{id:'H2',kind:'recheck',reason:'It could not run.',cause:{kind:'final-review',resumeCondition:'Re-check is not offered: it would fail the same way.'}}});
  const rechecks=(brief:{ways:{answer:string|null}[]})=>brief.ways.filter(way=>way.answer==='recheck');
  assert.equal(rechecks(buildSuperagentBrief(superagents,event,actor,view,[],start+1)).length,1,'offered while nothing is withheld');
  Object.assign(goal.outcomes[0]!.asks!,{recheckWithheld:true});
  for(const who of [actor,undefined]){
    const brief=buildSuperagentBrief(superagents,event,who,view,[],start+1);
    assert.deepEqual(rechecks(brief),[]);
    assert.equal(brief.recheckWithheld,true);
    assert.match(brief.resumeCondition??'',/Re-check is not offered/);
  }
});

test('bounded notes and audit retain complete decisions on the answered ticket',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {queue,superagents,state}=fixture(t);
  install(queue,'lookout');
  const event=hold(queue),actor={name:'lookout',run:randomUUID()};
  superagents.claim(event,actor,start);
  await runSuperagentDecision(superagents,event,actor,{action:'answer',decision:'Use JSON.\nKeep line breaks.',reason:'The API reads JSON.'},async()=>{},()=>start);
  for(let n=0;n<270;n++)superagents.note(actor.name,`Note ${n}`,start+n+1);
  const reader=new WatchQueue(state);
  try{
    assert.equal(reader.superagents.log().length,256);
    assert.equal(reader.superagents.log().at(0)?.decision,'Note 269');
    assert.equal(reader.superagents.notes(actor.name).length,32);
    assert.equal(reader.superagents.notes(actor.name).at(-1)?.text,'Note 238');
    assert.equal(reader.superagents.snapshot(start+271,['t1']).answers?.[0]?.decision,'Use JSON.\nKeep line breaks.');
    queue.removeSuperagent(actor.name);
    install(queue,actor.name,{project:'another-project'});
    assert.deepEqual(reader.superagents.log(actor.name),[]);
    assert.deepEqual(reader.superagents.notes(actor.name),[]);
  }finally{reader.close();}
});

test('the owner and a superagent with manage pause and resume a listener, others are refused, and the log names who did it (#691)',t=>{
  const {state,queue}=fixture(t,requireHookFixtureRoot()),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const home=watchState(t);
  const run=(args:string[],token?:string)=>spawnSync(process.execPath,['--no-warnings',cli,...args,'--state',state],{
    cwd:state,encoding:'utf8',env:{...process.env,LOCALAPPDATA:home,USERPROFILE:home,CODEX_HOME:join(home,'.codex'),CRUCIBLE_SUPERAGENT_TOKEN:token,CRUCIBLE_SUPERAGENT_RUN:undefined,
      CLAUDECODE:undefined,CLAUDE_CODE_SESSION_ID:undefined,HF_DASHBOARD_PREVIEW:undefined},windowsHide:true});
  const installed=(name:string)=>{
    const result=run(['superagent','install',name,'--tool','codex','--json']);
    assert.equal(result.status,0,result.stderr);
    return readFileSync(JSON.parse(result.stdout).tokenFile,'utf8').trim();
  };
  installed('lookout');
  const helper=installed('helper');
  assert.ok(!queue.superagents.get('helper').permissions.includes('manage'),'manage is off by default');

  const paused=run(['superagent','pause','lookout','--json']);
  assert.equal(paused.status,0,paused.stderr);
  assert.deepEqual((({name,paused,pausedBy})=>({name,paused,pausedBy}))(JSON.parse(paused.stdout)),{name:'lookout',paused:true,pausedBy:'owner'});
  assert.equal(queue.superagents.paused('lookout'),true);
  assert.equal(queue.superagents.get('lookout').pause?.by,'owner');
  assert.match(run(['superagent','pause','lookout']).stdout,/lookout is already paused/);
  const unknown=run(['superagent','resume','ghost']);
  assert.equal(unknown.status,1);
  assert.match(unknown.stderr,/ghost/);

  const refused=run(['superagent','resume','lookout','--as','helper'],helper);
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/Missing permission 'manage'.*--grant manage/s);
  assert.equal(queue.superagents.paused('lookout'),true,'a refused resume leaves the listener paused');

  assert.equal(run(['superagent','permissions','helper','--grant','manage']).status,0);
  const resumed=run(['superagent','resume','lookout','--as','helper','--json'],helper);
  assert.equal(resumed.status,0,resumed.stderr);
  assert.equal(JSON.parse(resumed.stdout).paused,false);
  assert.equal(queue.superagents.paused('lookout'),false);
  assert.equal(queue.superagents.get('lookout').pause,undefined);

  const self=run(['superagent','pause','helper','--as','helper'],helper);
  assert.equal(self.status,0,self.stderr);
  assert.match(self.stdout,/Paused helper/);
  assert.equal(queue.superagents.get('helper').pause?.by,'helper');
  assert.equal(run(['superagent','resume','helper','--as','helper'],helper).status,0,'a paused identity can resume itself');
  assert.equal(queue.superagents.paused('helper'),false);

  const log=queue.superagents.log().filter(entry=>entry.action==='pause watcher'||entry.action==='resume watcher')
    .map(entry=>[entry.superagent,entry.action,entry.reason]);
  assert.deepEqual(log.reverse(),[['owner','pause watcher','lookout'],['helper','resume watcher','lookout'],
    ['helper','pause watcher','helper'],['helper','resume watcher','helper']]);
});

test('a superagent resume leaves a wake safety stop for the owner to lift (#691 review)',t=>{
  const {state,queue}=fixture(t);
  queue.installSuperagent({name:'lookout',tool:'codex',tokenHash:hashSuperagentToken('lookout'),credential:randomUUID(),...limits,
    launcher:{executable:process.execPath,args:[],cwd:state,protocol:true}},start);
  const db=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  try{db.prepare("UPDATE watch_superagent_waking SET paused_reason='The superagent exceeded its maximum run duration and was stopped.',failures=3 WHERE name='lookout'").run();}
  finally{db.close();}
  assert.equal(queue.superagents.pause('lookout',false,start+1,'helper'),false);
  assert.match(queue.superagents.get('lookout',start+1).waking?.pausedReason??'',/maximum run duration/);
  assert.equal(queue.superagents.pause('lookout',false,start+2),true);
  assert.equal(queue.superagents.get('lookout',start+2).waking?.pausedReason,null);
});

function deferralFixture(t:Parameters<typeof fixture>[0]){
  const {queue,state}=fixture(t),token='sa_'+randomBytes(32).toString('base64url'),name='lookout',now=Date.now();
  queue.installSuperagent({name,tool:'codex',tokenHash:hashSuperagentToken(token),credential:randomUUID(),...limits},now);
  queue.register({name:'chat',events:['escalation']});
  // The goals a deferral may wait for are running.
  queue.observe({time:new Date(now).toISOString(),complete:true,active:['plan-1','goal-x','g','done-goal'],uncertain:[],candidates:[{
    key:'parked',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
    event:{kind:'needs-owner',project:'sample',goal:'plan-1',ticket:'#42',reason:'A ticket needs an owner decision.'}}]});
  const event=queue.superagents.snapshot(now).events.find(item=>item.event.goal==='plan-1')!.event.id;
  return {queue,state,name,now,event,run:cliDouble(state,{},token,queue.state)};
}
const claimedBy=(run:ReturnType<typeof cliDouble>,event:string)=>{
  const claim=run(['superagent','claim',event],'lookout');
  assert.equal(claim.status,0,claim.stderr);
};

test('a claimed hold deferred until a goal lands does not escalate, shows as deferred, and returns when the goal ends (#46)',async t=>{
  const {queue,now,event,run}=deferralFixture(t);
  claimedBy(run,event);
  const deferred=run(['superagent','defer',event,'--reason','Waits for goal-x to land','--until-goal','goal-x','--json'],'lookout');
  assert.equal(deferred.status,0,deferred.stderr);
  const late=now+limits.handlingMs*3;
  queue.tickSuperagent(late);
  let view=queue.superagents.snapshot(late).events.find(item=>item.event.id===event)!;
  assert.equal(view.escalation,undefined,'a deferred hold must not escalate');
  assert.equal(queue.superagents.snapshot(late).events.some(item=>item.event.kind==='escalation'),false);
  assert.equal(view.deferred?.reason,'Waits for goal-x to land');
  assert.equal(view.deferred?.goal,'goal-x');
  assert.equal(view.status,'pending');
  // An unrelated goal ending leaves it deferred.
  const parked=(time:number)=>({key:'parked',stable:true as const,hold:'H2',outcome:'capture',holdType:'ticket' as const,
    event:{kind:'needs-owner' as const,project:'sample',goal:'plan-1',ticket:'#42',reason:'A ticket needs an owner decision.'}});
  queue.observe({time:new Date(late).toISOString(),complete:true,active:['plan-1','goal-x'],uncertain:[],candidates:[parked(late),
    {key:'other-ended',event:{kind:'goal-ended',project:'sample',goal:'other',ticket:null,reason:'Goal delivered.'}}]});
  assert.ok(queue.superagents.snapshot(late).events.find(item=>item.event.id===event)!.deferred);
  // The awaited goal ends: the hold is a normal pending hold with fresh deadlines.
  const landed=late+1000;
  queue.observe({time:new Date(landed).toISOString(),complete:true,active:['plan-1'],uncertain:[],candidates:[parked(landed),
    {key:'goal-x-ended',event:{kind:'goal-ended',project:'sample',goal:'goal-x',ticket:null,reason:'Goal delivered.'}}]});
  view=queue.superagents.snapshot(landed).events.find(item=>item.event.id===event)!;
  assert.equal(view.deferred,undefined);
  assert.equal(view.escalation,undefined);
  assert.equal((await queue.wait('lookout',{timeoutMs:0}))?.id,event);
  queue.tickSuperagent(landed+limits.pickupMs+1);
  assert.equal(queue.superagents.snapshot(landed+limits.pickupMs+1).events.find(item=>item.event.id===event)!.escalation,'Pick-up deadline missed.');
});

test('a hold deferred until a time returns when the time passes, and a claim overrides a deferral (#46)',t=>{
  const {queue,now,event,run}=deferralFixture(t);
  claimedBy(run,event);
  const until=new Date(now+limits.handlingMs*2).toISOString();
  assert.equal(run(['superagent','defer',event,'--reason','Wait for the fix','--until',until],'lookout').status,0);
  queue.tickSuperagent(now+limits.handlingMs*2-1);
  assert.ok(queue.superagents.snapshot(now+limits.handlingMs*2-1).events.find(item=>item.event.id===event)!.deferred);
  const back=now+limits.handlingMs*2+1;
  queue.tickSuperagent(back);
  const view=queue.superagents.snapshot(back).events.find(item=>item.event.id===event)!;
  assert.equal(view.deferred,undefined);
  assert.equal(view.escalation,undefined);
  const again=run(['superagent','claim',event],'lookout');
  assert.equal(again.status,0,again.stderr);
  assert.equal(run(['superagent','defer',event,'--reason','Again','--until-goal','g'],'lookout').status,0);
  assert.equal(run(['superagent','claim',event],'lookout').status,0);
  assert.equal(queue.superagents.snapshot(back).events.find(item=>item.event.id===event)!.deferred,undefined);
});

test('a deferred hold returns and escalates also when its superagent was paused meanwhile (#1152)',async t=>{
  const {queue,now,event,run}=deferralFixture(t);
  claimedBy(run,event);
  const until=now+limits.handlingMs*2;
  assert.equal(run(['superagent','defer',event,'--reason','Wait for the fix','--until',new Date(until).toISOString()],'lookout').status,0);
  queue.superagents.pause('lookout',true,now+1000);
  queue.superagents.pause('lookout',false,now+2000);
  const view=(time:number)=>queue.superagents.snapshot(time).events.find(item=>item.event.id===event)!;
  queue.tickSuperagent(until-1);
  assert.ok(view(until-1).deferred,'a pause does not end the deferral');
  const back=until+1;
  queue.tickSuperagent(back);
  assert.deepEqual([view(back).deferred,view(back).escalation],[undefined,undefined]);
  assert.equal((await queue.wait('lookout',{timeoutMs:0}))?.id,event,'the superagent gets the question again');
  queue.tickSuperagent(back+limits.pickupMs+1);
  assert.equal(view(back+limits.pickupMs+1).escalation,'Pick-up deadline missed.');
});

test('defer needs a live claim, a reason and exactly one condition, and the owner can answer a deferred hold (#46)',t=>{
  const {queue,now,event,run}=deferralFixture(t);
  assert.match(run(['superagent','defer',event,'--reason','x','--until-goal','g'],'lookout').stderr,/Claim this event/);
  claimedBy(run,event);
  assert.notEqual(run(['superagent','defer',event,'--reason','x'],'lookout').status,0);
  assert.notEqual(run(['superagent','defer',event,'--reason','x','--until-goal','g','--until',new Date(now+1e6).toISOString()],'lookout').status,0);
  assert.match(run(['superagent','defer',event,'--reason','x','--until','2020-01-01T00:00:00Z'],'lookout').stderr,/future/i);
  assert.equal(run(['superagent','defer',event,'--reason','x','--until-goal','g'],'lookout').status,0);
  queue.superagents.ownerAnswered(event,'answer','Use JSON.',undefined,now+5);
  assert.equal(queue.superagents.snapshot(now+6).events.find(item=>item.event.id===event)!.status,'handled');
});

test('defer waits only for a running goal other than its own, and --until needs a time zone (#46)',t=>{
  const {queue,now,event,run}=deferralFixture(t);
  queue.observe({time:new Date(now+1).toISOString(),complete:true,active:['plan-1','goal-x','g'],uncertain:[],candidates:[
    {key:'parked',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
      event:{kind:'needs-owner',project:'sample',goal:'plan-1',ticket:'#42',reason:'A ticket needs an owner decision.'}},
    {key:'done-goal-ended',event:{kind:'goal-ended',project:'sample',goal:'done-goal',ticket:null,reason:'Goal delivered.'}}]});
  claimedBy(run,event);
  const refused=(args:string[],message:RegExp)=>{
    const result=run(['superagent','defer',event,'--reason','x',...args],'lookout');
    assert.notEqual(result.status,0,result.stdout);
    assert.match(result.stderr,message);
  };
  // A typo or an ended goal would never return the hold.
  refused(['--until-goal','goal-y'],/Goal goal-y is not running/);
  refused(['--until-goal','done-goal'],/Goal done-goal is not running/);
  refused(['--until-goal','plan-1'],/its own goal/);
  // A time without a zone means different instants on different hosts.
  refused(['--until','2099-01-31 09:00'],/time zone/);
  refused(['--until','2099-01-31'],/time zone/);
  refused(['--until','tomorrow'],/time zone/);
  assert.equal(queue.superagents.snapshot(now+2).events.find(item=>item.event.id===event)!.deferred,undefined);
  const deferred=run(['superagent','defer',event,'--reason','x','--until','2099-01-31T09:00:00+01:00','--json'],'lookout');
  assert.equal(deferred.status,0,deferred.stderr);
  assert.equal(JSON.parse(deferred.stdout).until,'2099-01-31T08:00:00.000Z');
});

test('a project-scoped identity defers only behind goals of its own project (#46)',t=>{
  const {queue,state}=fixture(t),token='sa_'+randomBytes(32).toString('base64url'),now=Date.now();
  queue.installSuperagent({name:'lookout',tool:'codex',tokenHash:hashSuperagentToken(token),credential:randomUUID(),...limits,project:'sample'},now);
  queue.observe({time:new Date(now).toISOString(),complete:true,active:['plan-1','mine','theirs'],uncertain:[],
    goals:{'plan-1':{project:'sample',ticket:null},mine:{project:'sample',ticket:null},theirs:{project:'other',ticket:null}},candidates:[{
      key:'parked',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
      event:{kind:'needs-owner',project:'sample',goal:'plan-1',ticket:'#42',reason:'A ticket needs an owner decision.'}}]});
  const event=queue.superagents.snapshot(now).events.find(item=>item.event.goal==='plan-1')!.event.id;
  const run=cliDouble(state,{},token,queue.state);
  claimedBy(run,event);
  assert.match(run(['superagent','defer',event,'--reason','x','--until-goal','theirs'],'lookout').stderr,/Goal theirs is not running/);
  const deferred=run(['superagent','defer',event,'--reason','x','--until-goal','mine'],'lookout');
  assert.equal(deferred.status,0,deferred.stderr);
});

test('a superagent acknowledges an escalation its chat received for itself, and the owner keeps the alarm and the hold (#46)',async t=>{
  const {queue,now,event,run}=deferralFixture(t);
  const late=now+limits.pickupMs+1;
  queue.tickSuperagent(late);
  const escalation=queue.superagents.snapshot(late).events.find(item=>item.event.relatedEvent===event)!;
  assert.ok(escalation);
  const ack=run(['watch','ack',escalation.event.id,'--name','lookout'],'lookout');
  assert.equal(ack.status,0,ack.stderr);
  // Only the owner closes the owner's escalation. The identity's acknowledgement does not speak for the owner.
  const after=queue.superagents.snapshot(late+1);
  const shown=after.events.find(item=>item.event.id===escalation.event.id)!;
  assert.equal(shown.status,'unhandled');
  assert.equal(shown.handledBy,undefined);
  assert.ok(after.events.find(item=>item.event.id===event));
  assert.ok(after.log.some(row=>row.superagent==='lookout'&&row.action==='watch ack'&&row.event===escalation.event.id));
  assert.equal(after.log.some(row=>row.superagent==='owner'&&row.event===escalation.event.id),false);
  // The acknowledged escalation is not delivered to that registration again; another registration still gets it.
  const read:string[]=[];
  for(let item;(item=await queue.wait('lookout',{timeoutMs:0}));)read.push(item.id);
  assert.equal(read.includes(escalation.event.id),false,read.join(','));
  assert.equal((await queue.wait('chat',{timeoutMs:0}))?.id,escalation.event.id);
  // The owner closes it as before.
  assert.equal(queue.superagents.markWarningHandled(escalation.event.id,late+2),true);
  assert.equal(queue.superagents.snapshot(late+3).events.find(item=>item.event.id===escalation.event.id)?.handledBy,'owner');
  assert.match(run(['watch','ack','missing-id','--name','lookout'],'lookout').stderr,/No watcher event has that ID/);
});
