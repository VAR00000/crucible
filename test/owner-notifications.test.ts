import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createECDH,createHash,randomBytes,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {checkDashboardCredentials,dashboardCredentials,dashboardNotificationsFile,ownerKey} from '../src/platform/dashboard-auth.ts';
import {GitDelivery} from '../src/project/git.ts';
import {inspectOwnerNotifications,OwnerNotifications} from '../src/superagent/owner-notifications.ts';
import {rememberState} from './remembered-state.ts';
import {runSuperagentDecision} from '../src/superagent/superagent-actions.ts';
import {FactoryStore} from '../src/store.ts';
import {hashSuperagentToken,type Decision} from '../src/superagent/superagent-queue.ts';
import {generateVapidKeys,sendWebPush,vapidAuthorization,type PushMessage} from '../src/platform/web-push.ts';
import type {WatchCandidate} from '../src/superagent/watch-events.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {database,requireHookFixtureRoot,watchState} from './watch-fixtures.ts';

const subscription=(label:string)=>({endpoint:'https://fcm.googleapis.com/fcm/send/'+label,keys:{
  auth:randomBytes(16).toString('base64url'),p256dh:createECDH('prime256v1').generateKeys().toString('base64url'),
}});

const deadlineDecision:Decision={action:'answer',decision:'Use JSON',reason:'The API reads JSON'};
test('hold operations durably settle both deadlines before acting',async t=>{
  const state=watchState(t),queue=new WatchQueue(state,{autoOwnerWake:false});
  let now=Date.now(),sent=0;
  const pushes=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,send:async()=>{sent++;return 201;}});
  try{
    pushes.subscribe(subscription('deadline-phone'));
    const actor={name:'lookout',run:randomUUID()},superagents=queue.superagents;
    queue.installSuperagent({name:actor.name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
      events:['needs-owner'],pickupMs:10_000,handlingMs:60_000,leaseMs:5_000,listeningMs:12_000},now);
    for(const deadline of ['Pick-up','Handling'])for(const entry of [
      'assertClaim','claim','release','beginDecision','assertAttempt','finishDecision','heartbeat','event',
      'pendingDecision','observeEvent','reconcileClosedHolds','tick','acknowledge',
    ] as const)await t.test(`${entry} after the ${deadline} deadline`,async()=>{
      now+=60_001;
      queue.observe({time:new Date(now).toISOString(),complete:true,active:['goal'],uncertain:[],candidates:[]});
      pushes.observe(queue);
      await pushes.deliver();
      now+=60_001;
      const beforeSends=sent;
      const cursor=queue.wakeEventsAfter(0).cursor;
      superagents.heartbeat(actor,now);
      queue.reportDetector();
      const candidate:WatchCandidate={key:`${deadline}-${entry}`,hold:'H1',holdType:'ticket',event:{
        kind:'needs-owner',project:'project',goal:'goal',ticket:'#13',reason:'Decision needed',
      }};
      queue.observe({time:new Date(now).toISOString(),complete:true,active:['goal'],uncertain:[],candidates:[candidate]});
      const {seq,event,work}=superagents.event(queue.wakeEventsAfter(cursor).events[0]!.id,actor,now);
      const id=event.id;
      let attempt='missing';
      if(deadline==='Handling'){
        superagents.claim(id,actor,++now);
        if(entry==='finishDecision'||entry==='assertAttempt')attempt=superagents.beginDecision(id,actor,deadlineDecision,now)!.attempt;
      }
      const before=superagents.event(id,actor,now).work??work;
      now+=deadline==='Handling'?60_000:10_000;
      const at=new Date(now).toISOString();
      const operations={
        claim:()=>superagents.claim(id,actor,now),
        assertClaim:()=>superagents.assertClaim(id,actor,now),
        release:()=>superagents.release(id,actor,now),
        beginDecision:()=>superagents.beginDecision(id,actor,deadlineDecision,now),
        assertAttempt:()=>superagents.assertAttempt(id,attempt,actor,'answer',now),
        finishDecision:()=>superagents.finishDecision(id,actor,attempt,deadlineDecision,'handled',now),
        heartbeat:()=>superagents.heartbeat(actor,now),
        event:()=>superagents.event(id,actor,now),
        pendingDecision:()=>superagents.pendingDecision(before,now),
        observeEvent:()=>superagents.observeEvent(seq,{...candidate,event},now,true),
        reconcileClosedHolds:()=>queue.observe({time:at,complete:true,active:['goal'],uncertain:[],candidates:[]}),
        tick:()=>queue.tickSuperagent(now),
        acknowledge:()=>{
          queue.register({name:'owner-watch'},true);
          // Stale in the mocked clock below, which is later than the wall clock: written directly so it is not a Factory restart.
          const db=new DatabaseSync(join(state,'watcher','queue.sqlite'));
          try{db.prepare("UPDATE watch_meta SET value=? WHERE key='detector'").run(String(now-15_001));}finally{db.close();}
          assert.equal(queue.detectorRunning(),false);
          const clock=t.mock.method(Date,'now',()=>now);
          try{assert.equal(queue.acknowledge('owner-watch',id),true);}
          finally{clock.mock.restore();}
        },
      };
      // The session that claimed the hold in time renews its lapsed claim, so the owner's late answer still goes through (#1144).
      if(entry==='assertAttempt'||deadline==='Pick-up'&&['assertClaim','release','beginDecision'].includes(entry))
        assert.throws(operations[entry],/Claim this event/);
      else operations[entry]();
      const related=()=>queue.wakeEventsAfter(cursor).events.filter(row=>row.kind==='escalation');
      assert.equal(related().length,1,'the operation durably recorded the escalation before the detector tick');
      const mark=()=>superagents.snapshot(now).events.find(item=>item.event.id===id);
      assert.equal(mark()?.escalatedAt,at);
      assert.equal(mark()?.escalation,`${deadline} deadline missed.`);
      pushes.observe(queue);
      assert.equal((await pushes.deliver()).sent,1);
      if(entry==='claim')
        for(let retry=0;retry<3;retry++)superagents.claim(id,actor,now+=60_000);
      queue.tickSuperagent(now+=60_000);
      pushes.observe(queue);
      await pushes.deliver();
      assert.equal(sent,beforeSends+1);
      assert.equal(related().length,1);
      assert.equal(mark()?.escalatedAt,at);
    });
    const {auditStateConsistency}=await import('../src/install/consistency-audit.ts');
    assert.deepEqual((await auditStateConsistency(state,undefined,{offline:true})).findings,[]);
  }finally{pushes.close();queue.close();}
});

for(const mode of ['superagent offline','owner offline','owner online','reclaim offline','ack offline'] as const)
test(`the CLI delivers a deferred hold once with ${mode}`,async t=>{
  const state=watchState(t,requireHookFixtureRoot()),queue=new WatchQueue(state);
  const reclaim=mode==='reclaim offline',ack=mode==='ack offline',now=Date.now()-(reclaim||ack?60_001:0);
  const token='sa_'+randomBytes(32).toString('base64url'),actor={name:'lookout',run:randomUUID()};
  const phone=subscription('cli-hold'),preload=join(state,'push-double.mjs'),receipt=join(state,'push-receipt');
  const store=new OwnerNotifications(dashboardCredentials(state,state));
  let event:string;
  try{
    store.subscribe(phone);
    if(ack)queue.register({name:'owner-watch'});
    queue.installSuperagent({name:actor.name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),
      events:['needs-owner'],pickupMs:10_000,handlingMs:60_000,leaseMs:60_000,listeningMs:12_000},now);
    queue.superagents.heartbeat(actor,now);
    queue.reportDetector();
    queue.observe({time:new Date(now).toISOString(),complete:true,active:['goal'],uncertain:[],candidates:[{
      key:'hold',hold:'H1',stable:true,event:{kind:'needs-owner',project:'project',goal:'goal',ticket:'#13',reason:'Decision needed'},
    }]});
    event=queue.superagents.event(queue.wakeEventsAfter(0).events[0]!.id,actor,now).event.id;
    if(mode==='superagent offline'||reclaim)queue.superagents.claim(event,actor,now);
    if(mode!=='owner online')queue.reportDetector(Date.now()-15_001);
  }finally{store.close();queue.close();}
  writeFileSync(preload,`import {appendFileSync} from 'node:fs';
    globalThis.fetch=async endpoint=>{
      if(endpoint!==${JSON.stringify(phone.endpoint)})throw Error('Wrong endpoint');
      appendFileSync(${JSON.stringify(receipt)},'accepted\\n');
      return new Response(null,{status:201});
    };`);
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const asAgent=mode==='superagent offline'||reclaim;
  const invoke=()=>{
    if(mode==='owner online'){
      const detector=new WatchQueue(state);
      try {detector.reportDetector();}finally{detector.close();}
    }
    const command=ack?['watch','ack',event,'--name','owner-watch']:reclaim?['superagent','claim',event]:['notify','escalate',event];
    const output=execFileSync(process.execPath,[`--import=${pathToFileURL(preload).href}`,cli,
      ...command,...(asAgent?['--as',actor.name]:[]),
      '--state',state,...(ack?[]:['--json'])],{encoding:'utf8',windowsHide:true,env:{...process.env,
      LOCALAPPDATA:state,CRUCIBLE_SUPERAGENT_TOKEN:asAgent?token:undefined,CRUCIBLE_SUPERAGENT_RUN:asAgent?actor.run:undefined}});
    return ack?output:JSON.parse(output);
  };
  if(reclaim){
    assert.equal(invoke().event,event);
    assert.equal(invoke().event,event);
  }else if(ack){
    invoke();
    invoke();
  }else{
    assert.equal(invoke().sent,mode==='owner online'?0:1);
    assert.equal(invoke().sent,0);
  }
  if(mode==='owner online'){
    const detector=new WatchQueue(state);
    const pushes=new OwnerNotifications(dashboardCredentials(state,state),{send:async()=>{
      writeFileSync(receipt,'accepted\n',{flag:'a'});
      return 201;
    }});
    try{
      assert.equal(existsSync(receipt),false);
      pushes.observe(detector);
      assert.equal((await pushes.deliver()).sent,1);
      pushes.observe(detector);
      assert.equal((await pushes.deliver()).sent,0);
    }finally{pushes.close();detector.close();}
  }
  assert.equal(readFileSync(receipt,'utf8'),'accepted\n');
});

for(const retry of ['watch list','detector','watch list only'] as const)
test(retry==='watch list only'?'watch list settles an overdue hold and wakes the owner once with the detector offline (regression fixed)':
  `watch ack reports a failed offline wake and ${retry} delivers it once`,async t=>{
  const state=watchState(t,requireHookFixtureRoot()),queue=new WatchQueue(state,{autoOwnerWake:false});
  const now=Date.now(),actor={name:'lookout',run:randomUUID()},directory=dashboardCredentials(state,state);
  const phone=subscription('ack-retry'),preload=join(state,'push-double.mjs'),receipt=join(state,'push-receipt');
  const store=new OwnerNotifications(directory,{now:()=>now});
  let event:string;
  try{
    store.subscribe(phone);
    queue.register({name:'owner-watch'});
    queue.installSuperagent({name:actor.name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
      events:['needs-owner'],pickupMs:10_000,handlingMs:60_000,leaseMs:5_000,listeningMs:12_000},now);
    queue.superagents.heartbeat(actor,now);
    queue.reportDetector();
    queue.observe({time:new Date(now).toISOString(),complete:true,active:['goal'],uncertain:[],candidates:[{
      key:'hold',hold:'H1',stable:true,event:{kind:'needs-owner',project:'project',goal:'goal',ticket:'#13',reason:'Decision needed'},
    }]});
    event=queue.wakeEventsAfter(0).events[0]!.id;
    queue.reportDetector(now-15_001);
  }finally{store.close();queue.close();}

  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const invoke=(at:number,status:number,...args:string[])=>{
    writeFileSync(preload,`import {appendFileSync} from 'node:fs';
      Date.now=()=>${at};
      globalThis.fetch=async endpoint=>{
        if(endpoint!==${JSON.stringify(phone.endpoint)})throw Error('Wrong endpoint');
        appendFileSync(${JSON.stringify(receipt)},'${status}\\n');
        return new Response(null,{status:${status}});
      };`);
    const result=spawnSync(process.execPath,[`--import=${pathToFileURL(preload).href}`,cli,...args,'--state',state],
      {encoding:'utf8',windowsHide:true,env:{...process.env,LOCALAPPDATA:state}});
    assert.ifError(result.error);
    return result;
  };
  if(retry==='watch list only'){
    const early=invoke(now+9_999,201,'watch','list');
    assert.equal(early.status,0,early.stderr);
    assert.equal(existsSync(receipt),false,'the owner wake stays deferred before pick-up expires');
    for(const at of [now+10_000,now+10_001]){
      const result=invoke(at,201,'watch','list');
      assert.equal(result.status,0,result.stderr);
    }
    assert.ok(existsSync(receipt),'watch list delivered the overdue wake');
    assert.equal(readFileSync(receipt,'utf8'),'201\n');
    const reader=new WatchQueue(state,{autoOwnerWake:false});
    try {
      const notices=reader.wakeEventsAfter(0).events.filter(row=>row.kind==='escalation');
      assert.deepEqual(notices.map(row=>[row.reason,row.time]),[['Pick-up deadline missed.',new Date(now+10_000).toISOString()]]);
      assert.equal(reader.ownerWakeTarget(event).event,notices[0]!.id);
    }finally{reader.close();}
    return;
  }
  const failed=invoke(now+10_001,503,'watch','ack',event,'--name','owner-watch');
  const recovered=now+40_002;
  if(retry==='watch list'){
    const backedOff=invoke(now+10_002,201,'watch','list');
    assert.equal(backedOff.status,1,backedOff.stderr);
    assert.match(backedOff.stderr,/\b1 undelivered\b/i);
    for(let n=0;n<2;n++){
      const result=invoke(recovered,201,'watch','list');
      assert.equal(result.status,0,result.stderr);
    }
  }else{
    const detector=new WatchQueue(state),pushes=new OwnerNotifications(directory,{now:()=>recovered,send:async()=>{
      writeFileSync(receipt,'201\n',{flag:'a'});
      return 201;
    }});
    try{
      detector.reportDetector(recovered);
      pushes.observe(detector);
      assert.equal((await pushes.deliver()).sent,1);
      pushes.observe(detector);
      assert.equal((await pushes.deliver()).sent,0);
    }finally{pushes.close();detector.close();}
  }
  assert.equal(readFileSync(receipt,'utf8'),'503\n201\n');
  assert.equal(failed.status,1,failed.stderr||failed.stdout);
  assert.match(failed.stderr,/\b1 undelivered\b/i);
});

for(const status of [201,503])
test(`offline notify drains two escalations with push status ${status}`,t=>{
  const state=watchState(t,requireHookFixtureRoot()),queue=new WatchQueue(state,{autoOwnerWake:false});
  const now=Date.now(),actor={name:'lookout',run:randomUUID()};
  const store=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now});
  const phone=subscription('offline-drain'),preload=join(state,'push-double.mjs'),receipt=join(state,'push-receipt');
  let event:string;
  try{
    store.subscribe(phone);
    queue.installSuperagent({name:actor.name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
      events:['needs-owner'],pickupMs:10_000,handlingMs:60_000,leaseMs:5_000,listeningMs:12_000},now);
    queue.superagents.heartbeat(actor,now);
    queue.reportDetector();
    queue.observe({time:new Date(now).toISOString(),complete:true,active:['goal'],uncertain:[],candidates:[1,2].map(n=>({
      key:`hold-${n}`,hold:`H${n}`,stable:true,event:{kind:'needs-owner',project:'project',goal:'goal',ticket:`#${n}`,reason:'Decision needed'},
    }))});
    event=queue.wakeEventsAfter(0).events[0]!.id;
    queue.reportDetector(Date.now()-15_001);
    assert.equal(queue.wakeEventsAfter(0).events.filter(row=>row.kind==='escalation').length,0);
  }finally{store.close();queue.close();}
  writeFileSync(preload,`import {appendFileSync} from 'node:fs';
    Date.now=()=>${now+10_001};
    globalThis.fetch=async endpoint=>{
      if(endpoint!==${JSON.stringify(phone.endpoint)})throw Error('Wrong endpoint');
      appendFileSync(${JSON.stringify(receipt)},'attempted\\n');
      return new Response(null,{status:${status}});
    };`);
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const result=spawnSync(process.execPath,[`--import=${pathToFileURL(preload).href}`,cli,'notify','escalate',event,'--state',state],
    {encoding:'utf8',windowsHide:true,env:{...process.env,LOCALAPPDATA:state}});
  assert.ifError(result.error);
  assert.equal(result.status,status===201?0:1,result.stderr||result.stdout);
  // Two holds are two things, even with the same reason.
  if(status===201)assert.equal(readFileSync(receipt,'utf8'),'attempted\nattempted\n');
  else{
    assert.equal(readFileSync(receipt,'utf8'),'attempted\n');
    assert.match(result.stdout,/\b2 undelivered\b/i);
  }
});

test('phone delivery follows real watcher events with device switches, rate limits and durable deduplication',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  let now=Date.now();
  const sent:{endpoint:string;message:PushMessage}[]=[];
  const options={now:()=>now,gather:0,send:async({endpoint}:ReturnType<typeof subscription>,message:PushMessage)=>{
    sent.push({endpoint,message});return 201;
  }};
  let store=new OwnerNotifications(directory,options);
  try{
    const phone=subscription('phone'),tablet=subscription('tablet');
    const phoneId=store.subscribe(phone,'Phone'),tabletId=store.subscribe(tablet,'Tablet');
    const publicKey=store.settings().publicKey;
    store.setKinds(tabletId,['goal-ended'],true);
    assert.equal(store.settings().devices.find(device=>device.id===tabletId)?.privateText,true);
    const item=(kind:WatchCandidate['event']['kind']):WatchCandidate=>({key:kind,event:{kind,project:'Example project',goal:'Example goal',
      ticket:'#12',reason:'Example private reason'}});
    queue.observe({time:new Date(now).toISOString(),complete:true,active:['Example goal'],uncertain:[],candidates:[item('needs-owner'),item('banner'),item('progress')]});
    const end={time:new Date(now).toISOString(),complete:true,active:['Example goal'],uncertain:[],
      candidates:[item('needs-owner'),{...item('goal-ended'),event:{...item('goal-ended').event,goal:'Other goal'}}]};
    queue.observe(end);
    queue.observe(end);
    store.observe(queue);
    await store.deliver();
    assert.deepEqual(sent.map(row=>row.endpoint).sort(),[phone.endpoint,tablet.endpoint]);
    // A push names the goal and its need, and opens that goal (#955).
    assert.deepEqual(sent.find(row=>row.endpoint===phone.endpoint)!.message,
      {title:'Needs you: Example goal',body:'Example private reason (#12)',url:'/#detail=Example%20goal'});
    await store.deliver();
    assert.equal(sent.length,2,'each device sends only one wake within the cooldown');
    queue.observe({...end,active:[],candidates:[]});

    store.close();
    store=new OwnerNotifications(directory,options);
    assert.equal(store.settings().publicKey,publicKey);
    store.observe(queue);
    const first=queue.wakeEventsAfter(0).events.find(event=>event.kind==='needs-owner')!;
    assert.equal((await store.escalate(first.id,queue)).sent,0,'the delivered event is already deduplicated and the tablet muted escalations');
    for(let i=0;i<4;i++){now+=60_000;await store.deliver();}
    // The warning cleared before it was due, and the ending and the idle notice went out as one digest.
    assert.equal(sent.filter(row=>row.endpoint===phone.endpoint).length,2);
    assert.equal(sent.filter(row=>row.endpoint===tablet.endpoint).length,1);
    // A device that keeps its lock screen private gets the fixed sentence, and the link still opens the goal.
    for(const {message} of sent.filter(row=>row.endpoint===tablet.endpoint)){
      assert.deepEqual(Object.keys(message).sort(),['body','url']);
      assert.doesNotMatch(message.body,/Example|#12/);
    }
    assert.equal((await store.escalate('superagent.example-outage',queue)).sent,1);
    assert.equal((await store.escalate('superagent.example-outage',queue)).sent,0);
    assert.equal((await store.test()).sent,2,'a test reaches every device regardless of event switches');
    assert.equal((await store.test()).skipped,2);
    assert.deepEqual(inspectOwnerNotifications(directory).devices.map(item=>item.label).sort(),['Phone','Tablet']);
    assert.equal(inspectOwnerNotifications(directory).lastDelivery?.status,'accepted');
    store.remove(phoneId);
    assert.deepEqual(store.settings().devices.map(item=>item.id),[tabletId]);
  }finally{store.close();queue.close();}
});

test('a passing warning never pushes, a lasting one pushes after two minutes, and news that arrives together is one push',async t=>{
  const state=watchState(t),queue=new WatchQueue(state);
  let now=Date.now();
  const sent:PushMessage[]=[];
  const store=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,send:async(_subscription,message)=>{sent.push(message);return 201;}});
  const titles=new Map([['a','Use JSON'],['b','Add CSV']]);
  const observe=(active:string[],candidates:WatchCandidate[])=>{
    queue.observe({time:new Date(now).toISOString(),complete:true,active,uncertain:[],candidates});
    store.observe(queue,goal=>titles.get(goal));
  };
  const down:WatchCandidate={key:'worker-down',event:{kind:'banner',project:null,goal:null,ticket:null,reason:'The Crucible worker is down.'}};
  const ending=(goal:string):WatchCandidate=>({key:'end-'+goal,event:{kind:'goal-ended',project:'p',goal,ticket:null,state:'delivered',reason:'Goal delivered.'}});
  try{
    store.subscribe(subscription('quiet-phone'));
    // #952: a restart's worker comes up within a minute.
    observe(['a','b'],[down]);
    now+=50_000;
    await store.deliver();
    observe(['a','b'],[]);
    now+=2*60_000;
    await store.deliver();
    assert.deepEqual(sent,[],'the warning cleared before it was due');
    // A warning that is still there after two minutes needs the owner.
    observe(['a','b'],[down]);
    now+=2*60_000-1;
    await store.deliver();
    assert.equal(sent.length,0);
    now++;
    observe(['a','b'],[down]);
    await store.deliver();
    assert.deepEqual(sent,[{title:'Warning',body:'The Crucible worker is down.',url:'/'}]);
    // #954: two goals end in one poll and nothing runs: one digest.
    now+=60_000;
    observe([],[down,ending('a'),ending('b')]);
    assert.equal((await store.deliver()).sent,0,'endings wait a minute for the goals that end with them');
    now+=60_000;
    observe([],[down]);
    assert.equal((await store.deliver()).sent,1);
    now+=60_000;
    assert.equal((await store.deliver()).sent,0);
    assert.deepEqual(sent[1],{title:'2 goals ended',body:'2 goals delivered: Use JSON, Add CSV. Nothing is running.',url:'/'});
    assert.equal(sent.length,2);
    // A worker whose restarts fail pushes at once, also when a version that said Factory recorded the warning.
    const failed=['The Crucible worker cannot restart.','The Factory worker cannot restart.'];
    for(const [index,reason] of failed.entries()){
      now+=60*60_000;
      observe([],[{key:'worker-recovery-'+index,event:{...down.event,reason}}]);
      await store.deliver();
    }
    assert.deepEqual(sent.slice(2),failed.map(body=>({title:'Warning',body,url:'/'})));
  }finally{store.close();queue.close();}
});

test('an escalation and its goal-less copy with the same reason are one push that opens the goal',async t=>{
  const state=watchState(t),queue=new WatchQueue(state);
  let now=Date.now();
  const sent:PushMessage[]=[];
  const store=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,send:async(_subscription,message)=>{sent.push(message);return 201;}});
  try{
    store.subscribe(subscription('one-escalation'));
    queue.observe({time:new Date(now).toISOString(),complete:true,active:['a'],uncertain:[],candidates:[
      {key:'goal',event:{kind:'escalation',project:'p',goal:'a',ticket:'#4',reason:'Pick-up deadline missed.'}},
      {key:'request',event:{kind:'escalation',project:'p',goal:null,ticket:null,reason:'Pick-up deadline missed.'}},
    ]});
    store.observe(queue,goal=>goal==='a'?'Use JSON':undefined);
    assert.equal((await store.deliver()).sent,1);
    now+=60_000;
    assert.equal((await store.deliver()).sent,0);
    assert.deepEqual(sent,[{title:'Escalation: Use JSON',body:'Pick-up deadline missed. (#4)',url:'/#detail=a'}]);
  }finally{store.close();queue.close();}
});

test('a failed or timed-out wake backs off from completion and can be retried after reopening',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state),id='superagent.retry';
  let now=Date.now(),attempts=0;
  const accepted=Promise.withResolvers<number>();
  const options={now:()=>now,send:async()=>{
    attempts++;
    if(attempts<=2)now+=10_000;
    if(attempts===1)return 503;
    if(attempts===2)throw new Error('Push request timed out');
    return accepted.promise;
  }};
  let store=new OwnerNotifications(directory,options);
  try{
    store.subscribe(subscription('retry'));
    assert.equal((await store.escalate(id,queue)).failed,1);
    assert.equal(inspectOwnerNotifications(directory).lastDelivery?.code,503);
    store.close();
    store=new OwnerNotifications(directory,options);
    now+=29_999;
    assert.equal((await store.escalate(id,queue)).queued,1,'backoff starts when the send fails');
    now++;
    assert.equal((await store.escalate(id,queue)).failed,1,'a transient service failure leaves the event retryable');
    now+=59_999;
    assert.equal((await store.escalate('superagent.newer-hold',queue)).queued,1,'consecutive failures delay other wakes for this device too');
    now++;
    const retry=store.escalate(id,queue),other=new OwnerNotifications(directory,options);
    try{
      assert.equal(inspectOwnerNotifications(directory).lastDelivery?.status,'unconfirmed');
      const competing=other.escalate(id,queue);
      accepted.resolve(201);
      assert.equal((await competing).queued,1,'a concurrent dispatch waits for the active claim');
    }finally{accepted.resolve(201);other.close();}
    assert.equal((await retry).sent,1,'a timeout also leaves the event retryable');
    assert.equal((await store.escalate(id,queue)).skipped,1,'an accepted event is deduplicated');
    assert.equal(attempts,3);
  }finally{store.close();queue.close();}
});

test('device backoff stops growing at ten minutes and resets after an accepted wake',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  let now=Date.now(),code=503;
  const store=new OwnerNotifications(directory,{now:()=>now,send:async()=>code});
  const wake=(index:number)=>store.escalate(`fixture.backoff-${index}`,queue);
  try{
    store.subscribe(subscription('backoff-cap'));
    const delays=[30_000,60_000,120_000,240_000,480_000,600_000,600_000];
    for(const [index,delay] of delays.entries()){
      assert.equal((await wake(index)).failed,1);
      now+=delay-1;
      assert.equal((await wake(index+1)).queued,1);
      now++;
    }
    code=201;
    assert.equal((await wake(delays.length)).sent,1);
    now+=10_000;
    code=503;
    assert.equal((await wake(delays.length+1)).failed,1);
    now+=30_000;
    code=201;
    assert.equal((await wake(delays.length+1)).sent,1);
  }finally{store.close();queue.close();}
});

test('four stalled devices free a slot for an older hold on a healthy phone within one timeout',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  let now=Date.now();
  const healthy=subscription('healthy');
  const stalled=Array.from({length:4},(_,i)=>({device:subscription(`stalled-${i}`),send:Promise.withResolvers<number>()}));
  const attempts:string[]=[],received:{at:number;body:string}[]=[];
  const store=new OwnerNotifications(directory,{now:()=>now,send:async({endpoint},message)=>{
    attempts.push(endpoint);
    if(endpoint===healthy.endpoint){received.push({at:now,body:message.body});return 201;}
    return stalled.find(({device})=>device.endpoint===endpoint)!.send.promise;
  }});
  const hold:WatchCandidate={key:'hold',event:{kind:'needs-owner',project:'p',goal:'g',ticket:null,reason:'Hold'}};
  const observe=(...candidates:WatchCandidate[])=>{
    queue.observe({time:new Date(now).toISOString(),complete:true,active:['g'],uncertain:[],candidates});
    store.observe(queue);
  };
  let delivery:ReturnType<OwnerNotifications['deliver']>|undefined;
  try{
    for(const {device} of stalled)store.setKinds(store.subscribe(device),['escalation']);
    store.setKinds(store.subscribe(healthy),['needs-owner']);
    queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('lookout'),
      project:'deferred',events:['needs-owner'],pickupMs:10_000,handlingMs:60_000,leaseMs:5_000,listeningMs:12_000},now);
    queue.reportDetector();
    queue.superagents.heartbeat({name:'lookout'},now);
    const deferred={...hold,key:'deferred',event:{...hold.event,project:'deferred'}};
    observe(deferred);
    const source=queue.wakeEventsAfter(0).events[0]!;
    now++;
    observe(deferred,hold,{key:'escalation',event:{...deferred.event,kind:'escalation',relatedEvent:source.id}});
    const started=now;
    delivery=store.deliver();
    assert.deepEqual([...attempts].sort(),stalled.map(({device})=>device.endpoint).sort());

    now+=10_000;
    stalled[0]!.send.reject(new Error('Push request timed out'));
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.deepEqual(received,[{at:started+10_000,body:'Hold'}]);
    assert.equal(attempts.length,5,'the freed slot went to the fifth device');
  }finally{
    for(const {send} of stalled)send.resolve(503);
    try{await delivery;}finally{store.close();queue.close();}
  }
});

test('a pending hold on another device can use the slot while a test push is in flight',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  const now=Date.now(),slow=subscription('slow-test'),healthy=subscription('healthy-hold');
  const pending=Promise.withResolvers<number>(),wakes:string[]=[];
  const options={now:()=>now,send:async({endpoint}:ReturnType<typeof subscription>,message:PushMessage)=>{
    if(message.body==='This is a Crucible test notification.')return pending.promise;
    wakes.push(endpoint);return 201;
  }};
  const store=new OwnerNotifications(directory,options),other=new OwnerNotifications(directory,options);
  let testing:ReturnType<OwnerNotifications['test']>|undefined;
  try{
    store.subscribe(slow);
    testing=store.test();
    other.subscribe(healthy);
    queue.observe({time:new Date(now).toISOString(),complete:true,active:['g'],uncertain:[],candidates:[
      {key:'hold',event:{kind:'needs-owner',project:'p',goal:'g',ticket:null,reason:'Fixture hold'}},
    ]});
    other.observe(queue);
    assert.equal((await other.deliver()).queued,1);
    assert.deepEqual(wakes,[healthy.endpoint]);
  }finally{
    pending.resolve(201);
    try{await testing;}finally{store.close();other.close();queue.close();}
  }
});

test('a new hold bypasses the wake backlog and stale wakes are counted and pruned',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  let now=Date.now();
  const messages:string[]=[];
  const store=new OwnerNotifications(directory,{now:()=>now,send:async(_subscription,message)=>{
    messages.push(message.body);return 201;
  }});
  try{
    store.subscribe(subscription('backlog'));
    const item=(key:string,kind:'banner'|'needs-owner'):WatchCandidate=>({key,event:{kind,project:'p',goal:'g',ticket:null,reason:key}});
    const observe=(candidates:WatchCandidate[])=>{
      queue.observe({time:new Date(now).toISOString(),complete:true,active:['g'],uncertain:[],candidates});
      store.observe(queue);
    };
    const old=Array.from({length:25},(_,i)=>item(`old-${i}`,'banner'));
    observe(old);
    await store.deliver();
    assert.equal(messages.length,0,'a warning pushes only once it has shown for two minutes (#952)');
    now+=2*60_000;
    observe(old);
    await store.deliver();
    now+=10_000;
    observe([...old,item('hold','needs-owner')]);
    await store.deliver();
    assert.deepEqual(messages,['old-0','hold']);
    now+=5*60_000;
    assert.equal((await store.deliver()).dropped,24);
    assert.equal((await store.deliver()).dropped,0);
    assert.equal(inspectOwnerNotifications(directory).dropped,24);
    assert.equal(messages.length,2);
    const db=new DatabaseSync(dashboardNotificationsFile(directory),{readOnly:true});
    try{
      assert.equal(db.prepare('SELECT count(*) AS total FROM push_events').get()?.total,2);
      now+=7*24*60*60_000;
      await store.deliver();
      assert.equal(db.prepare('SELECT count(*) AS total FROM push_events').get()?.total,0);
      assert.equal(inspectOwnerNotifications(directory).dropped,24);
    }finally{db.close();}
  }finally{store.close();queue.close();}
});

for(const closes of [false,true])test(closes?'a failed phone wake is dropped when its hold closes':
  'a failed phone wake for an open hold can be delivered after five minutes',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  let now=Date.now(),attempts=0;
  const store=new OwnerNotifications(directory,{now:()=>now,send:async()=>++attempts===1?503:201});
  const hold:WatchCandidate={key:'hold',event:{kind:'needs-owner',project:'p',goal:'g',ticket:null,reason:'Hold'}};
  const observe=(open:boolean)=>{
    queue.observe({time:new Date(now).toISOString(),complete:true,active:['g'],uncertain:[],candidates:open?[hold]:[]});
    store.observe(queue);
  };
  try{
    store.subscribe(subscription('hold-retry'));
    observe(true);
    assert.equal((await store.deliver()).failed,1);
    now+=29_999;
    assert.equal((await store.deliver()).queued,1);
    now+=5*60_000;
    observe(!closes);
    const result=await store.deliver();
    assert.equal(result.dropped,0);
    assert.equal(result.sent,closes?0:1);
    assert.equal(result.queued,0);
    assert.equal(attempts,closes?1:2);
    const db=new DatabaseSync(dashboardNotificationsFile(directory),{readOnly:true});
    try{assert.deepEqual(db.prepare('SELECT status FROM push_events').all().map(row=>row.status),closes?[]:['delivered']);}
    finally{db.close();}
  }finally{store.close();queue.close();}
});

test('direct escalation waits behind a queued open hold',async t=>{
  const state=watchState(t),queue=new WatchQueue(state);
  let now=Date.now();
  const messages:string[]=[];
  const store=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,send:async(_subscription,message)=>{
    messages.push(message.body);return 201;
  }});
  try{
    store.subscribe(subscription('direct-priority'));
    queue.observe({time:new Date(now).toISOString(),complete:true,active:['g'],uncertain:[],candidates:[
      {key:'hold',event:{kind:'needs-owner',project:'p',goal:'g',ticket:null,reason:'Hold'}},
    ]});
    store.observe(queue);
    now++;
    await store.escalate('fixture.direct',queue);
    assert.deepEqual(messages,['Hold']);
    now+=10_000;
    assert.equal((await store.deliver()).sent,1);
    assert.deepEqual(messages,['Hold','A Crucible event needs your attention.']);
  }finally{store.close();queue.close();}
});

test('direct escalation skips both a resolved hold and its related escalation',async t=>{
  const state=watchState(t),queue=new WatchQueue(state);
  let now=Date.now(),attempts=0;
  const store=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,send:async()=>{attempts++;return 201;}});
  const hold:WatchCandidate={key:'hold',event:{kind:'needs-owner',project:'p',goal:'g',ticket:null,reason:'Hold'}};
  const observe=(candidates:WatchCandidate[])=>queue.observe({
    time:new Date(now).toISOString(),complete:true,active:['g'],uncertain:[],candidates,
  });
  try{
    store.subscribe(subscription('direct-resolved'));
    observe([hold]);
    const source=queue.wakeEventsAfter(0).events[0]!;
    now++;
    observe([hold,{key:'escalation',event:{...hold.event,kind:'escalation',relatedEvent:source.id}}]);
    const escalation=queue.wakeEventsAfter(source.seq).events[0]!;
    store.observe(queue);
    now++;
    observe([]);
    for(const id of [source.id,escalation.id]){
      const {sent,queued}=await store.escalate(id,queue);
      assert.deepEqual({sent,queued},{sent:0,queued:0});
      now+=10_000;
    }
    assert.equal((await store.deliver()).sent,0);
    assert.equal(attempts,0);
  }finally{store.close();queue.close();}
});

test('direct escalation skips pruned hold-related events and still sends a standalone wake',async t=>{
  const state=watchState(t),queue=new WatchQueue(state);
  let now=Date.now(),attempts=0;
  const store=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,send:async()=>{attempts++;return 201;}});
  const hold:WatchCandidate={key:'hold',event:{kind:'needs-owner',project:'p',goal:'g',ticket:null,reason:'Hold'}};
  const observe=(candidates:WatchCandidate[])=>queue.observe({
    time:new Date(now).toISOString(),complete:true,active:['g'],uncertain:[],candidates,
  });
  try{
    store.subscribe(subscription('pruned-hold'));
    observe([hold]);
    const source=queue.wakeEventsAfter(0).events[0]!;
    now++;
    observe([hold,{key:'escalation',event:{...hold.event,kind:'escalation',relatedEvent:source.id}}]);
    const escalation=queue.wakeEventsAfter(source.seq).events[0]!;
    now++;
    observe([]);
    now+=8*24*60*60_000;
    observe([]);
    observe([]);
    const db=new DatabaseSync(database(state),{readOnly:true});
    try{assert.deepEqual(db.prepare('SELECT id FROM watch_events').all(),[]);}
    finally{db.close();}
    for(const id of [source.id,escalation.id]){
      const {sent,queued}=await store.escalate(id,queue);
      assert.deepEqual({sent,queued},{sent:0,queued:0});
    }
    assert.equal(attempts,0);
    assert.equal((await store.escalate(randomUUID(),queue)).sent,1);
  }finally{store.close();queue.close();}
});

test('every device gets older holds and escalations before newer routine wakes',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  let now=Date.now();
  const messages=new Map<string,string[]>();
  const store=new OwnerNotifications(directory,{now:()=>now,settle:0,send:async({endpoint},message)=>{
    (messages.get(endpoint)??messages.set(endpoint,[]).get(endpoint)!).push(message.body);
    return 201;
  }});
  try{
    const phone=subscription('priority-phone'),tablet=subscription('priority-tablet'),muted=subscription('routine-only');
    store.subscribe(phone);store.subscribe(tablet);
    store.setKinds(store.subscribe(muted),['banner']);
    const item=(key:string,kind:WatchCandidate['event']['kind']):WatchCandidate=>({key,event:{kind,project:'p',goal:'g',ticket:null,reason:key}});
    const observe=(active:string[],candidates:WatchCandidate[])=>{
      queue.observe({time:new Date(now).toISOString(),complete:true,active,uncertain:[],candidates});
      store.observe(queue);
    };
    const hold=item('hold','needs-owner');
    observe(['g'],[hold]);
    const escalation=item('escalation','escalation');
    now+=1000;
    observe(['g'],[hold,escalation]);
    now+=1000;
    observe(['g'],[hold,item('end','goal-ended'),item('warning','banner')]);
    await store.deliver();
    now+=10_000;
    observe(['g'],[hold,item('newer warning','banner')]);
    await store.deliver();
    for(const device of [phone,tablet])assert.deepEqual(messages.get(device.endpoint),['hold','escalation']);
    assert.deepEqual(messages.get(muted.endpoint),['warning','newer warning']);
  }finally{store.close();queue.close();}
});

test('phone collapses a wake in backoff with a new identical warning',async t=>{
  const state=watchState(t),queue=new WatchQueue(state);
  let now=Date.now();
  const messages:string[]=[];
  const store=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,settle:0,send:async(_subscription,message)=>{
    messages.push(message.body);return messages.length===1?503:201;
  }});
  const warn=(...keys:string[])=>{
    queue.observe({time:new Date(now).toISOString(),complete:true,active:[],uncertain:[],candidates:keys.map(key=>
      ({key,event:{kind:'banner',project:null,goal:null,ticket:null,reason:'Same warning'}}))});
    store.observe(queue);
  };
  try{
    store.subscribe(subscription('backoff-collapse'));
    warn('first');
    assert.equal((await store.deliver()).failed,1);
    now++;
    warn('first','second');
    assert.equal((await store.deliver()).queued,1);
    now+=30_000;
    assert.equal((await store.deliver()).sent,1);
    now+=10_000;
    assert.equal((await store.deliver()).sent,0);
    assert.deepEqual(messages,['Same warning','Same warning (2 events)']);
  }finally{store.close();queue.close();}
});

test('phone offers an escalation of a warning in feed order',async t=>{
  const state=watchState(t),queue=new WatchQueue(state);
  let now=Date.now();
  const messages:string[]=[];
  const store=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,settle:0,send:async(_subscription,message)=>{
    messages.push(message.body);return 201;
  }});
  const observe=(candidate:WatchCandidate)=>queue.observe({
    time:new Date(now).toISOString(),complete:true,active:[],uncertain:[],candidates:[candidate],
  });
  try{
    store.subscribe(subscription('ordinary-escalation'));
    observe({key:'warning',event:{kind:'banner',project:null,goal:null,ticket:null,reason:'Warning'}});
    const source=queue.wakeEventsAfter(0).events[0]!;
    observe({key:'escalation',event:{kind:'escalation',project:null,goal:null,ticket:null,
      relatedEvent:source.id,reason:'Escalated warning'}});
    store.observe(queue);
    assert.equal((await store.deliver()).sent,1);
    now+=10_000;
    assert.equal((await store.deliver()).sent,1);
    assert.deepEqual(messages,['Warning','Escalated warning']);
  }finally{store.close();queue.close();}
});

test('phone scans past the backlog for open holds, skips resolved holds, and counts repeated wakes',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  let now=Date.now();
  const messages:string[]=[];
  const store=new OwnerNotifications(directory,{now:()=>now,settle:0,gather:0,send:async(_subscription,message)=>{
    messages.push(message.body);return 201;
  }});
  const item=(key:string,kind:WatchCandidate['event']['kind'],reason=key):WatchCandidate=>({
    key,event:{kind,project:'p',goal:'g',ticket:null,reason},
  });
  // A complete look at running work closes an idle notice, so these come with an incomplete one.
  const observe=(candidates:WatchCandidate[],complete=true)=>queue.observe({
    time:new Date(now).toISOString(),complete,active:['g'],uncertain:[],candidates,
  });
  try{
    queue.register({name:'keep-unread'});
    store.subscribe(subscription('live-only'));
    observe([item('queued','needs-owner')]);
    store.observe(queue);
    now++;
    const backlog=Array.from({length:260},(_,i)=>item('banner-'+i,'banner','Same warning'));
    observe([item('resolved','needs-owner'),...backlog.slice(0,258)]);
    // Close the second hold before the phone sees it, with the open hold beyond the old batch limit.
    observe([...backlog,item('open','needs-owner')]);
    store.observe(queue);
    assert.equal((await store.deliver()).sent,1);
    assert.deepEqual(messages,['open']);
    observe([item('idle-one','idle','Same idle'),item('idle-two','idle','Same idle')],false);
    const open=queue.wakeEventsAfter(0).holds.find(event=>event.hold)!;
    const db=new DatabaseSync(dashboardNotificationsFile(directory),{readOnly:true});
    try{
      assert.deepEqual(db.prepare("SELECT event FROM push_events WHERE status='delivered'").all().map(row=>row.event),
        [createHash('sha256').update(open.id).digest('hex')]);
    }finally{db.close();}
    for(let i=0;i<4;i++){
      now+=10_000;
      store.observe(queue);
      await store.deliver();
    }
    assert.deepEqual(messages,[
      'open','Same warning (260 events)','Nothing is running.',
    ]);
    observe([item('later-idle-one','idle','Later idle')],false);
    store.observe(queue);
    now++;
    observe([item('later-idle-two','idle','Later idle')],false);
    store.observe(queue);
    assert.equal((await store.deliver()).sent,1);
    assert.deepEqual(messages.slice(3),['Nothing is running.']);
  }finally{store.close();queue.close();}
});

test('the first notification store is added beside the 1.4.0 credentials and state',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),file=dashboardNotificationsFile(directory);
  const key=ownerKey(directory),database=join(state,'factory.sqlite');
  const factory=new FactoryStore(database),queue=new WatchQueue(state);
  factory.registerProject({id:'retained',repo:state,target:'main',checks:[]});
  const watchToken=queue.register({name:'retained'});
  factory.close();queue.close();
  assert.equal(existsSync(file),false);

  const first=new OwnerNotifications(directory,{send:async()=>201});
  const device=first.subscribe(subscription('new-phone'));
  const firstQueue=new WatchQueue(state);
  try{assert.equal((await first.escalate('fixture.first-wake',firstQueue)).sent,1);}
  finally{first.close();firstQueue.close();}

  checkDashboardCredentials(directory);
  assert.equal(ownerKey(directory),key);
  const reopened=new FactoryStore(database),retainedQueue=new WatchQueue(state);
  try{
    assert.equal(reopened.project('retained').repo,state);
    assert.equal(retainedQueue.register({name:'retained'},true),watchToken);
    assert.equal(inspectOwnerNotifications(directory).devices[0]?.id,device);
  }finally{reopened.close();retainedQueue.close();}
});

test('opening an incompatible notification database fails without rewriting its tables',t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),file=dashboardNotificationsFile(directory);
  ownerKey(directory);
  // Off Windows the directory ACL is not inherited, so create the database private like the store does.
  writeFileSync(file,'',{mode:0o600});
  const db=new DatabaseSync(file);
  try{
    db.exec(`CREATE TABLE push_events (device TEXT, event TEXT, kind TEXT, at INTEGER, claimed INTEGER);
      INSERT INTO push_events VALUES ('device','wake','needs-owner',100,101);`);
    assert.throws(()=>new OwnerNotifications(directory).close(),/no such column: status/);
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row=>row.name),['push_events']);
    assert.deepEqual(Object.values(db.prepare('SELECT * FROM push_events').get()!),['device','wake','needs-owner',100,101]);
  }finally{db.close();}
});

for(const mode of ['listening','automatic'] as const)
test(`a superagent in ${mode} mode suppresses the initial wake and a missed pick-up sends an escalation`,async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  const pickupMs=10_000,sent=new Map<string,PushMessage>();
  let now=Date.now();
  const store=new OwnerNotifications(directory,{now:()=>now,settle:0,send:async({endpoint},message)=>{sent.set(endpoint,message);return 201;}});
  try{
    queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(randomUUID()),
      ...(mode==='automatic'?{launcher:{executable:process.execPath,args:[],cwd:state,protocol:true}}:{}),
      project:'private',events:['needs-owner'],pickupMs,handlingMs:60_000,leaseMs:5_000,listeningMs:12_000},now);
    if(mode==='listening')queue.superagents.heartbeat({name:'lookout'},now);
    queue.reportDetector(now);
    queue.register({name:'owner-watch',events:['escalation']});
    const phone=subscription('escalation-phone'),muted=subscription('routine-only');
    store.setKinds(store.subscribe(phone),['needs-owner','banner','escalation']);
    store.setKinds(store.subscribe(muted),['banner']);
    const hold:WatchCandidate={key:'hold',stable:true,hold:'H1',event:{kind:'needs-owner',project:'private',goal:'private',
      ticket:'#13',reason:'Private diagnostic'}};
    const observe=(candidates:WatchCandidate[])=>queue.observe({time:new Date(now).toISOString(),complete:true,
      active:['private'],uncertain:[],candidates});
    observe([hold]);
    const original=queue.superagents.snapshot(now).events[0]!.event;
    store.observe(queue);
    assert.equal((await store.deliver()).sent,0);
    queue.superagents.pause('lookout',true,now);
    now+=pickupMs-1;
    queue.tickSuperagent(now);
    assert.equal(await queue.wait('owner-watch',{timeoutMs:0}),undefined);
    queue.tickSuperagent(++now);
    const escalation=await queue.wait('owner-watch',{timeoutMs:0});
    assert.equal(escalation?.kind,'escalation');
    assert.equal(escalation.relatedEvent,original.id);
    assert.equal(escalation.reason,'Pick-up deadline missed.');

    now++;
    observe([hold,{key:'warning',event:{kind:'banner',project:null,goal:null,ticket:null,reason:'Private warning'}}]);
    store.observe(queue);
    assert.equal((await store.deliver()).sent,2);
    assert.deepEqual(sent.get(phone.endpoint),{title:'Escalation: private',body:'Pick-up deadline missed. (#13)',url:'/#detail=private'});
    assert.deepEqual(sent.get(muted.endpoint),{title:'Warning',body:'Private warning',url:'/'});
    assert.equal((await store.escalate(escalation.id,queue)).sent,0);
  }finally{store.close();queue.close();}
});

for(const resolution of ['completed','overdue','explicit','detector offline','late claim','expired heartbeat','outside scope','restart'] as const){
  test(`owner wake for a superagent hold with ${resolution}`,async t=>{
    const state=watchState(t);
    let queue=new WatchQueue(state);
    let now=Date.now();
    const sent:PushMessage[]=[];
    const directory=dashboardCredentials(state,state);
    const options={now:()=>now,send:async(_device:ReturnType<typeof subscription>,message:PushMessage)=>{sent.push(message);return 201;}};
    let store=new OwnerNotifications(directory,options);
    try{
      store.subscribe(subscription('hold-phone'));
      const actor={name:'lookout',run:randomUUID()};
      queue.installSuperagent({name:actor.name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
        goal:resolution==='outside scope'?'other':'goal',events:['needs-owner'],pickupMs:10_000,handlingMs:60_000,leaseMs:5_000,listeningMs:12_000},now);
      queue.superagents.heartbeat(actor,now);
      if(resolution==='expired heartbeat'||resolution==='restart')now+=12_000;
      if(resolution!=='detector offline')queue.reportDetector();
      queue.observe({time:new Date(now).toISOString(),complete:true,active:['goal'],uncertain:[],candidates:[{
        key:'hold',hold:'H1',holdType:'ticket',outcome:'ticket',event:{kind:'needs-owner',project:'project',goal:'goal',ticket:'#13',reason:'Private diagnostic'},
      }]});
      const {id}=queue.superagents.snapshot(now).events[0]!.event;
      store.observe(queue);
      await store.deliver();
      if(resolution==='expired heartbeat'||resolution==='outside scope'||resolution==='detector offline'||resolution==='restart'){
        assert.deepEqual(sent.map(message=>message.body),['Private diagnostic (#13)']);
        if(resolution==='expired heartbeat'||resolution==='restart'){
          now+=10_001;
          if(resolution==='restart'){
            store.close();queue.close();
            queue=new WatchQueue(state);
            store=new OwnerNotifications(directory,options);
          }
          queue.tickSuperagent(now);
          store.observe(queue);
          await store.deliver();
          queue.tickSuperagent(now+=10_001);
          store.observe(queue);
          await store.deliver();
          assert.equal(sent.length,1);
          if(resolution==='restart'){
            now+=8*24*60*60_000;
            assert.equal((await store.escalate(id,queue)).sent,0);
            assert.equal(sent.length,1);
          }
        }
        return;
      }
      assert.equal(sent.length,0);
      if(resolution==='late claim'){
        now+=10_001;
        // The late claim holds, so the owner's answer can go through the chat, and the owner still hears of the miss once (#1144).
        assert.equal(queue.superagents.claim(id,actor,now).name,actor.name);
        store.observe(queue);
        assert.equal((await store.deliver()).sent,1);
        assert.equal(sent[0]?.body,'Pick-up deadline missed. (#13)');
        return;
      }
      queue.superagents.claim(id,actor,++now);
      if(resolution==='completed'){
        await runSuperagentDecision(queue.superagents,id,actor,{action:'answer',decision:'Use JSON.',reason:'The API reads JSON.'},
          async(_key,_decision,_target,fence)=>fence(),()=>now);
      }
      if(resolution==='explicit'){
        queue.escalateSuperagent(id,actor,'The owner must decide.',now);
        store.observe(queue);
        await store.deliver();
        assert.deepEqual(sent.map(message=>message.body),['The owner must decide. (#13)']);
      }
      now+=60_000;
      queue.tickSuperagent(now);
      store.observe(queue);
      await store.deliver();
      assert.deepEqual(sent.map(message=>message.body),resolution==='completed'?[]:
        [resolution==='overdue'?'Handling deadline missed. (#13)':'The owner must decide. (#13)']);
    }finally{store.close();queue.close();}
  });
}

test('an expired endpoint is removed while doctor keeps a redacted delivery result',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state);
  const store=new OwnerNotifications(directory,{send:async()=>410});
  try{
    const phone=subscription('expired-phone');
    store.subscribe(phone,'Phone');
    assert.equal((await store.test()).failed,1);
    assert.deepEqual(store.settings().devices,[]);
    const status=inspectOwnerNotifications(directory);
    assert.equal(status.lastDelivery?.status,'expired');
    assert.equal(status.lastDelivery?.code,410);
    assert.doesNotMatch(JSON.stringify(status),/expired-phone|p256dh|privateKey/);
  }finally{store.close();}
});

test('real Web Push request construction encrypts the payload and authorizes only the browser endpoint',async t=>{
  const phone=subscription('transport'),keys=generateVapidKeys();
  const fetch=t.mock.method(globalThis,'fetch',async(endpoint:URL|string,request?:RequestInit)=>{
    assert.equal(endpoint,phone.endpoint);
    assert.equal(request?.redirect,'error');
    const headers=new Headers(request?.headers);
    assert.equal(headers.get('content-encoding'),'aes128gcm');
    const authorization=headers.get('authorization')!;
    assert.ok(authorization.startsWith('vapid t='));
    assert.ok(authorization.endsWith(', k='+keys.publicKey));
    const claims=JSON.parse(Buffer.from(authorization.split('.')[1]!,'base64url').toString('utf8'));
    assert.equal(claims.aud,'https://fcm.googleapis.com');
    assert.equal(Buffer.from(request?.body as Uint8Array).includes('This is a Crucible test notification.'),false);
    return new Response(null,{status:201});
  });
  const message={body:'This is a Crucible test notification.',url:'/'} as const;
  const authorization=vapidAuthorization('https://fcm.googleapis.com',keys);
  assert.equal(await sendWebPush(phone,message,authorization),201);
  await assert.rejects(sendWebPush({...phone,endpoint:'https://other.example.invalid/push'},message,authorization),/Unsupported/);
  assert.equal(fetch.mock.callCount(),1);
});

test('a stalled Web Push request is aborted and leaves its wake retryable',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  const timeout=AbortSignal.timeout;
  const timer=t.mock.method(AbortSignal,'timeout',()=>timeout(25));
  let stalled=true;
  t.mock.method(globalThis,'fetch',async(_endpoint:URL|string,request?:RequestInit)=>{
    if(!stalled)return new Response(null,{status:201});
    const signal=request?.signal;
    assert.ok(signal);
    await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
    throw Error('Expected the request to be aborted.');
  });
  let now=Date.now();
  const store=new OwnerNotifications(directory,{now:()=>now});
  const keepAlive=setTimeout(()=>{},1000);
  try{
    store.subscribe(subscription('stalled'));
    assert.equal((await store.escalate('fixture.timeout',queue)).failed,1);
    assert.deepEqual(timer.mock.calls[0]?.arguments,[10_000]);
    stalled=false;
    assert.equal((await store.escalate('fixture.timeout',queue)).queued,1);
    now+=30_000;
    assert.equal((await store.escalate('fixture.timeout',queue)).sent,1);
  }finally{clearTimeout(keepAlive);store.close();queue.close();}
});

test('successive sends through an Apple push origin reuse the VAPID token across restart',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),authorizations:string[]=[];
  const phone={...subscription('apple'),endpoint:'https://web.push.apple.com/fixture'};
  t.mock.method(globalThis,'fetch',async(endpoint:URL|string,request?:RequestInit)=>{
    assert.equal(endpoint,phone.endpoint);
    authorizations.push(new Headers(request?.headers).get('authorization')!);
    return new Response(null,{status:201});
  });
  let now=Date.now();
  for(let attempt=0;attempt<2;attempt++){
    const store=new OwnerNotifications(directory,{now:()=>now});
    try{
      store.subscribe(phone,'Phone');
      assert.equal((await store.test()).sent,1);
    }finally{store.close();}
    now+=60_000;
  }
  assert.equal(authorizations.length,2);
  assert.ok(authorizations[0]===authorizations[1],'the signed token stays stable inside its refresh window');
});

test('notify test and escalate report an empty state without starting the dashboard or creating credentials',t=>{
  const base=watchState(t),state=join(base,'state'),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  for(const args of [['test'],['escalate','superagent.detection-1']]){
    const output=execFileSync(process.execPath,[cli,'notify',...args,'--state',state,'--json'],
      {encoding:'utf8',windowsHide:true,env:{...process.env,LOCALAPPDATA:base}});
    assert.deepEqual(JSON.parse(output),{subscribed:0,sent:0,failed:0,queued:0,skipped:0,dropped:0});
  }
  assert.equal(existsSync(dashboardNotificationsFile(dashboardCredentials(state,base))),false);
});

test('notify follows the repository state binding and honors an explicit state override',async t=>{
  const base=watchState(t),state=join(base,'custom-state'),repo=join(base,'repo'),fallback=join(base,'fallback');
  mkdirSync(repo);mkdirSync(state);
  await new GitDelivery().command(repo,'init','-b','main');
  const factory=new FactoryStore(join(state,'factory.sqlite'));
  try{factory.registerProject({id:'bound',repo,target:'main',checks:[]});}finally{factory.close();}
  await rememberState(repo,state);
  const notifications=new OwnerNotifications(dashboardCredentials(state,base));
  const phone=subscription('bound');
  try{notifications.subscribe(phone);}finally{notifications.close();}
  const preload=join(base,'push-double.mjs'),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  writeFileSync(preload,`globalThis.fetch=async endpoint=>{if(endpoint!==${JSON.stringify(phone.endpoint)})throw Error('Wrong endpoint');return new Response(null,{status:201});};`);
  const invoke=(...flags:string[])=>JSON.parse(execFileSync(process.execPath,[`--import=${pathToFileURL(preload).href}`,cli,'notify','escalate','superagent.bound','--json',...flags],
    {cwd:repo,encoding:'utf8',windowsHide:true,env:{...process.env,LOCALAPPDATA:base,CRUCIBLE_DEFAULT_STATE:fallback,CRUCIBLE_STATE:undefined,HERDR_FACTORY_STATE:undefined}}));
  assert.equal(invoke().sent,1);
  assert.equal(invoke('--state',fallback).subscribed,0);
});
