import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {expiredDashboardSessions} from '../src/platform/dashboard-auth.ts';
import {queueBootResume} from '../src/superagent/superagent-boot.ts';
import {FactoryStore} from '../src/store.ts';
import {completeResumeDigest} from '../src/superagent/superagent-resume-sources.ts';
import {hashSuperagentToken,type SuperagentTool} from '../src/superagent/superagent-queue.ts';
import {recordAppliedUpdate} from '../src/platform/update-applied.ts';
import {WatchDelivery} from '../src/superagent/watch-delivery.ts';
import {fixture,limits} from './superagent-fixture.ts';
import {exemptFixtureConsistency} from './suite-consistency.ts';

const hour=3_600_000,start=Date.UTC(2026,11,14,18);
const install=(queue:ReturnType<typeof fixture>['queue'],name:string,tool:SuperagentTool,now:number)=>
  queue.installSuperagent({name,tool,tokenHash:hashSuperagentToken(name),credential:randomUUID(),...limits},now);

function boot(t:TestContext,tool:SuperagentTool,sendFailure?:string){
  // t.after hooks run first-in first-out: stop delivery (which reads the queue) before the fixture closes the queue and removes the state.
  let delivery:WatchDelivery|undefined;
  t.after(()=>delivery?.stop());
  const {queue,state}=fixture(t);
  queue.verifyHooks=async()=>true;
  install(queue,'lookout',tool,start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  queue.superagents.heartbeat({name:'lookout'},start+1_000);
  queue.reportDetector(start);
  const sent:{session:string;text:string}[]=[];
  let now=start+10*hour;
  delivery=new WatchDelivery(queue,{now:()=>now,retryMs:10,lookupSessions:async()=>[],
    sendChat:async(session,text)=>{if(sendFailure)return sendFailure;sent.push({session,text});return undefined;}});
  return {queue,state,sent,delivery,at:(value:number)=>{now=value;}};
}

for(const tool of ['claude','codex','copilot'] as const){
  test(`the boot step sends one resume digest to a connected ${tool} chat; the next contact sends no second (public #55 item E)`,async t=>{
    const {queue,sent,delivery,at}=boot(t,tool);
    const later=start+10*hour;
    // The Factory was off for ten hours; the dashboard comes up, reports, and the autostart boot step runs.
    queue.reportDetector(later);
    assert.deepEqual(queue.bootResume('instance-1',later),['lookout']);
    assert.deepEqual(queue.bootResume('instance-1',later+1),[],'the same boot queues nothing twice');
    await delivery.pump();
    await delivery.pump();
    assert.equal(sent.length,1,sent.map(item=>item.text).join('\n---\n'));
    assert.match(sent[0]!.text,/^Crucible: resume for lookout/);
    assert.match(sent[0]!.text,/Crucible was down/);
    assert.equal(sent[0]!.session,'chat');
    // The chat's next contact finds nothing left to send for this boot.
    queue.superagents.heartbeat({name:'lookout'},later+60_000);
    queue.connectSuperagentChat({name:'lookout'},'chat',later+60_000);
    await delivery.pump();
    assert.equal(sent.length,1,'the next contact does not send a second copy');
    // A hold raised after that contact is sent as itself: the heartbeat and the reconnect do not measure the silence before the
    // digest again, so no second "resume ... away since <same time>" goes out (#905).
    queue.observe({time:new Date(later+120_000).toISOString(),complete:true,active:[],uncertain:[],candidates:[{
      key:'late-hold',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
      event:{kind:'needs-owner',project:'sample',goal:'g1',ticket:'#42',reason:'A ticket needs an owner decision.'}}]});
    queue.superagents.heartbeat({name:'lookout'},later+180_000);
    queue.connectSuperagentChat({name:'lookout'},'chat',later+180_000);
    at(later+240_000);
    await delivery.pump();
    await delivery.pump();
    assert.equal(sent.filter(item=>/^Crucible: resume/.test(item.text)).length,1,sent.map(item=>item.text).join('\n---\n'));
    assert.equal(queue.superagents.resumePending('lookout'),false);
  });
}

test('reading the digest with superagent resume --as covers the same absence (#905)',t=>{
  const {queue}=boot(t,'claude');
  const later=start+10*hour;
  queue.reportDetector(later);
  queue.bootResume('instance-1',later);
  assert.equal(queue.superagents.resumePending('lookout'),true);
  queue.superagents.clearResumePending('lookout',later+1_000);
  queue.superagents.heartbeat({name:'lookout'},later+60_000);
  queue.connectSuperagentChat({name:'lookout'},'chat',later+120_000);
  assert.equal(queue.superagents.resumePending('lookout'),false,'neither the heartbeat nor the reconnect owes it again');
  // A real absence after the covered time is still caught up.
  queue.reportDetector(later+30*hour);
  queue.superagents.heartbeat({name:'lookout'},later+30*hour+1);
  assert.equal(queue.superagents.resumePending('lookout'),true);
});

test('an unreachable chat does not fail the boot step and still gets one digest on reconnect (public #55 item E)',async t=>{
  const {queue,state,sent,delivery}=boot(t,'claude','Session not found.');
  const later=start+10*hour;
  queue.reportDetector(later);
  const log:string[]=[];
  mkdirSync(join(state,'watcher'),{recursive:true});
  assert.doesNotThrow(()=>queueBootResume(state,'instance-2',line=>log.push(line),later));
  assert.deepEqual(queue.superagents.resumePending('lookout'),true);
  await delivery.pump();
  assert.equal(sent.length,0);
  const chat=(queue as unknown as {db:{prepare:(sql:string)=>{get:(...args:string[])=>unknown}}}).db.prepare('SELECT failure FROM watch_superagent_chats WHERE name=?').get('lookout') as {failure:string|null};
  assert.match(String(chat.failure),/Session not found/,'the failed send is recorded');
  assert.equal(queue.superagents.bootResumeDue('lookout'),true,'the digest stays owed');
});

test('the boot step never throws and logs when the queue cannot open',t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-boot-resume-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  mkdirSync(join(state,'watcher'),{recursive:true});
  writeFileSync(join(state,'watcher','queue.sqlite'),'not a database');
  exemptFixtureConsistency(state,'The fixture deliberately plants a non-database queue.sqlite to prove the boot step survives an unreadable queue.');
  const log:string[]=[];
  assert.deepEqual(queueBootResume(state,'instance-3',line=>log.push(line)),[]);
  assert.match(log.join('\n'),/could not be queued/);
  assert.deepEqual(queueBootResume(state,undefined,line=>log.push(line)),[]);
});

test('the digest says which update was applied and that the dashboard sign-in expired (public #55 item D)',async t=>{
  const {queue,state}=fixture(t);
  install(queue,'lookout','codex',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  const digest=queue.resumeDigest('lookout',start+hour);
  recordAppliedUpdate(state,{from:'1.2.0',to:'1.3.0',channel:'stable',at:new Date(start+hour/2).toISOString()});
  recordAppliedUpdate(state,{from:'1.1.0',to:'1.2.0',at:new Date(start-hour).toISOString()});
  const completed=await completeResumeDigest(state,digest);
  assert.deepEqual(completed.updates?.map(item=>`${item.from} -> ${item.to}`),['1.2.0 -> 1.3.0'],'only updates since the superagent was away');
  const {renderResume}=await import('../src/superagent/superagent-resume.ts');
  assert.match(renderResume(completed),/Update applied: 1\.2\.0 -> 1\.3\.0\./);
  const directory=join(state,'credentials');
  mkdirSync(directory);
  const session=(expires:number)=>({[randomUUID().replaceAll('-','').repeat(2)]:{origin:'http://127.0.0.1:1',expires,proof:'a'.repeat(64)}});
  writeFileSync(join(directory,'sessions.json'),JSON.stringify(session(start+hour/2)));
  assert.equal(expiredDashboardSessions(directory,start,start+hour),true);
  writeFileSync(join(directory,'sessions.json'),JSON.stringify({...session(start+hour/2),...session(start+30*hour)}));
  assert.equal(expiredDashboardSessions(directory,start,start+hour),false,'a session that is still valid means the owner is signed in');
});

test('the digest names the branch a goal was delivered to and asks for the rest of the request (#1248)',async t=>{
  const {queue,state}=fixture(t);
  install(queue,'lookout','codex',start-1);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  const store=new FactoryStore(join(state,'factory.sqlite')),repo=join(state,'repo');
  const project={id:'shop',repo,target:'main',deliveryBranches:['feature/*'],checks:[]};
  store.registerProject(project);
  const goal=(branch?:string)=>store.createIntake('shop','Empty the cart',branch?{project:{...project,target:branch,delivery:{branch,integration:'main',base:'a',head:'a',policyFiles:[]}}}:{}).id;
  const branched=goal('feature/empty-cart'),plain=goal();
  // Both asked for a pull request, but the second one's work changed nothing.
  for(const id of [branched,plain])store.recordPullRequest(id,{wanted:{at:new Date(start).toISOString(),by:'owner'}});
  for(const [id,extra] of [[branched,{}],[plain,{unchanged:true}]] as const){
    const binding={intake:id,outcome:'a',title:'a'} as Parameters<FactoryStore['saveTicket']>[0];
    store.claimTicket(binding);
    store.saveTicket({...binding,settlement:{outcome:'Delivered',commit:'abc1234',at:new Date(start).toISOString(),...extra} as never});
  }
  store.close();
  const digest=await completeResumeDigest(state,{...queue.resumeDigest('lookout',start+hour),ended:[branched,plain].map((id,index)=>
    ({event:'event-'+index,goal:id,project:'shop',state:'delivered',time:new Date(start).toISOString()}))});
  assert.deepEqual(digest.ended.map(item=>item.branch),['feature/empty-cart',undefined]);
  const {renderResume}=await import('../src/superagent/superagent-resume.ts'),text=renderResume(digest);
  assert.match(text,/ended on a branch may ask for more, such as a pull request\. Read its request with crucible conversation <goal> --as lookout/);
  assert.ok(text.includes(`event-0 ${branched} abc1234 on feature/empty-cart (pull request still to open)`),text);
  assert.deepEqual(digest.ended.map(item=>item.pullRequest?.state),['wanted',undefined]);
  assert.doesNotMatch(renderResume({...digest,ended:digest.ended.slice(1)}),/pull request/);
});

test('boot resume measures the absence from what the chat already read, and skips a chat that read the digest after the downtime (#905)',t=>{
  const covered=boot(t,'claude');
  const later=start+10*hour;
  // The chat read a digest with `superagent resume --as` while Crucible was down: the boot digest starts there.
  covered.queue.superagents.clearResumePending('lookout',start+4*hour);
  covered.queue.reportDetector(later);
  assert.deepEqual(covered.queue.bootResume('instance-1',later),['lookout']);
  assert.equal(covered.queue.superagents.resumeSince('lookout'),start+4*hour,'not the older delivery or registration time');
  const read=boot(t,'claude');
  read.queue.reportDetector(later);
  // A digest read after the downtime ended already covers it.
  read.queue.superagents.clearResumePending('lookout',later+1_000);
  assert.deepEqual(read.queue.bootResume('instance-1',later),[],'nothing is queued for a chat that has read it');
  assert.equal(read.queue.superagents.resumePending('lookout'),false);
});
