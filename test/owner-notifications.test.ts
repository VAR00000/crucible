import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createECDH,createHash,randomBytes,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {checkDashboardCredentials,dashboardCredentials,dashboardNotificationsFile,ownerKey} from '../src/dashboard-auth.ts';
import {GitDelivery} from '../src/git.ts';
import {inspectOwnerNotifications,OwnerNotifications} from '../src/owner-notifications.ts';
import {rememberState} from '../src/startup.ts';
import {FactoryStore} from '../src/store.ts';
import {hashSuperagentToken} from '../src/superagent-queue.ts';
import {generateVapidKeys,sendWebPush,vapidAuthorization,type PushMessage} from '../src/web-push.ts';
import type {WatchCandidate} from '../src/watch-events.ts';
import {WatchQueue} from '../src/watch-queue.ts';
import {database,watchState} from './watch-fixtures.ts';

const subscription=(label:string)=>({endpoint:'https://fcm.googleapis.com/fcm/send/'+label,keys:{
  auth:randomBytes(16).toString('base64url'),p256dh:createECDH('prime256v1').generateKeys().toString('base64url'),
}});

test('phone delivery follows real watcher events with device switches, rate limits and durable deduplication',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  let now=Date.now();
  const sent:{endpoint:string;message:PushMessage}[]=[];
  const options={now:()=>now,send:async({endpoint}:ReturnType<typeof subscription>,message:PushMessage)=>{
    sent.push({endpoint,message});return 201;
  }};
  let store=new OwnerNotifications(directory,options);
  try{
    const phone=subscription('phone'),tablet=subscription('tablet');
    const phoneId=store.subscribe(phone,'Phone'),tabletId=store.subscribe(tablet,'Tablet');
    const publicKey=store.settings().publicKey;
    store.setKinds(tabletId,['goal-ended']);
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
    assert.match(sent.find(row=>row.endpoint===phone.endpoint)!.message.body,/needs your attention/);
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
    assert.equal(sent.filter(row=>row.endpoint===phone.endpoint).length,4);
    assert.equal(sent.filter(row=>row.endpoint===tablet.endpoint).length,1);
    for(const {message} of sent){
      assert.deepEqual(Object.keys(message).sort(),['body','url']);
      assert.equal(message.url,'/');
      assert.doesNotMatch(JSON.stringify(message),/Example|#12/);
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
    observe(hold);
    now++;
    const source=queue.wakeEventsAfter(0).events[0]!;
    observe(hold,{key:'escalation',event:{...hold.event,kind:'escalation',relatedEvent:source.id}});
    const started=now;
    delivery=store.deliver();
    assert.deepEqual([...attempts].sort(),stalled.map(({device})=>device.endpoint).sort());

    now+=10_000;
    stalled[0]!.send.reject(new Error('Push request timed out'));
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.deepEqual(received,[{at:started+10_000,body:'Crucible needs your attention.'}]);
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
    observe(Array.from({length:25},(_,i)=>item(`old-${i}`,'banner')));
    await store.deliver();
    now+=10_000;
    observe([item('hold','needs-owner')]);
    await store.deliver();
    assert.deepEqual(messages,['Crucible has a warning.','Crucible needs your attention.']);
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
    assert.deepEqual(messages,['Crucible needs your attention.']);
    now+=10_000;
    assert.equal((await store.deliver()).sent,1);
    assert.deepEqual(messages,['Crucible needs your attention.','A Crucible event needs your attention.']);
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
  const store=new OwnerNotifications(directory,{now:()=>now,send:async({endpoint},message)=>{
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
    const source=queue.wakeEventsAfter(0).events[0]!;
    const escalation=item('escalation','escalation');
    escalation.event.relatedEvent=source.id;
    now+=1000;
    observe(['g'],[hold,escalation]);
    now+=1000;
    observe(['g'],[hold,item('end','goal-ended'),item('warning','banner')]);
    await store.deliver();
    now+=10_000;
    observe(['g'],[hold,item('newer warning','banner')]);
    await store.deliver();
    for(const device of [phone,tablet])assert.deepEqual(messages.get(device.endpoint),[
      'Crucible needs your attention.','A Crucible event needs your attention.',
    ]);
    assert.deepEqual(messages.get(muted.endpoint),['Crucible has a warning.','Crucible has a warning.']);
  }finally{store.close();queue.close();}
});

test('phone collapses a wake in backoff with a new identical warning',async t=>{
  const state=watchState(t),queue=new WatchQueue(state);
  let now=Date.now();
  const messages:string[]=[];
  const store=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,send:async(_subscription,message)=>{
    messages.push(message.body);return messages.length===1?503:201;
  }});
  const warn=(key:string)=>{
    queue.observe({time:new Date(now).toISOString(),complete:true,active:[],uncertain:[],candidates:[
      {key,event:{kind:'banner',project:null,goal:null,ticket:null,reason:'Same warning'}},
    ]});
    store.observe(queue);
  };
  try{
    store.subscribe(subscription('backoff-collapse'));
    warn('first');
    assert.equal((await store.deliver()).failed,1);
    now++;
    warn('second');
    assert.equal((await store.deliver()).queued,1);
    now+=30_000;
    assert.equal((await store.deliver()).sent,1);
    now+=10_000;
    assert.equal((await store.deliver()).sent,0);
    assert.deepEqual(messages,['Crucible has a warning.','Crucible has a warning. (2 events)']);
  }finally{store.close();queue.close();}
});

test('phone offers an escalation of a warning in feed order',async t=>{
  const state=watchState(t),queue=new WatchQueue(state);
  let now=Date.now();
  const messages:string[]=[];
  const store=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,send:async(_subscription,message)=>{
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
    assert.deepEqual(messages,['Crucible has a warning.','A Crucible event needs your attention.']);
  }finally{store.close();queue.close();}
});

test('phone scans past the backlog for open holds, skips resolved holds, and counts repeated wakes',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  let now=Date.now();
  const messages:string[]=[];
  const store=new OwnerNotifications(directory,{now:()=>now,send:async(_subscription,message)=>{
    messages.push(message.body);return 201;
  }});
  const item=(key:string,kind:WatchCandidate['event']['kind'],reason=key):WatchCandidate=>({
    key,event:{kind,project:'p',goal:'g',ticket:null,reason},
  });
  const observe=(candidates:WatchCandidate[])=>queue.observe({
    time:new Date(now).toISOString(),complete:true,active:['g'],uncertain:[],candidates,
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
    observe([...backlog,item('idle-one','idle','Same idle'),item('idle-two','idle','Same idle'),item('open','needs-owner')]);
    store.observe(queue);
    assert.equal((await store.deliver()).sent,1);
    assert.deepEqual(messages,['Crucible needs your attention.']);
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
      'Crucible needs your attention.','Crucible has a warning. (260 events)','Crucible is idle. (2 events)',
    ]);
    observe([item('later-idle-one','idle','Later idle')]);
    store.observe(queue);
    now++;
    observe([item('later-idle-two','idle','Later idle')]);
    store.observe(queue);
    assert.equal((await store.deliver()).sent,1);
    assert.deepEqual(messages.slice(3),['Crucible is idle. (2 events)']);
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
  const db=new DatabaseSync(file);
  try{
    db.exec(`CREATE TABLE push_events (device TEXT, event TEXT, kind TEXT, at INTEGER, claimed INTEGER);
      INSERT INTO push_events VALUES ('device','wake','needs-owner',100,101);`);
    assert.throws(()=>new OwnerNotifications(directory).close(),/no such column: status/);
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row=>row.name),['push_events']);
    assert.deepEqual(Object.values(db.prepare('SELECT * FROM push_events').get()!),['device','wake','needs-owner',100,101]);
  }finally{db.close();}
});

test('a missed superagent pick-up sends a private escalation wake ahead of newer routine wakes',async t=>{
  const state=watchState(t),directory=dashboardCredentials(state,state),queue=new WatchQueue(state);
  const pickupMs=10_000,sent=new Map<string,PushMessage>();
  let now=Date.now();
  const store=new OwnerNotifications(directory,{now:()=>now,send:async({endpoint},message)=>{sent.set(endpoint,message);return 201;}});
  try{
    queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(randomUUID()),
      events:['needs-owner'],pickupMs,handlingMs:60_000,leaseMs:5_000,listeningMs:12_000},now);
    queue.register({name:'owner-watch',events:['escalation']});
    const phone=subscription('escalation-phone'),muted=subscription('routine-only');
    store.setKinds(store.subscribe(phone),['banner','escalation']);
    store.setKinds(store.subscribe(muted),['banner']);
    const hold:WatchCandidate={key:'hold',stable:true,hold:'H1',event:{kind:'needs-owner',project:'private',goal:'private',
      ticket:'#13',reason:'Private diagnostic'}};
    const observe=(candidates:WatchCandidate[])=>queue.observe({time:new Date(now).toISOString(),complete:true,
      active:['private'],uncertain:[],candidates});
    observe([hold]);
    const original=queue.wakeEventsAfter(0).events[0]!;
    store.observe(queue);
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
    assert.deepEqual(sent.get(phone.endpoint),{body:'A Crucible event needs your attention.',url:'/'});
    assert.deepEqual(sent.get(muted.endpoint),{body:'Crucible has a warning.',url:'/'});
    assert.equal((await store.escalate(escalation.id,queue)).sent,0);
  }finally{store.close();queue.close();}
});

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
