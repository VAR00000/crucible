import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {chatMessage,chatMessageLimit} from '../src/superagent-chat.ts';
import {hashSuperagentToken,superagentDefaults} from '../src/superagent-queue.ts';
import {WatchDelivery} from '../src/watch-delivery.ts';
import {WatchQueue} from '../src/watch-queue.ts';
import {buildSuperagentBrief} from '../src/superagent-brief.ts';
import {dashboardStartRequest} from '../src/dashboard-superagent.ts';
import {loadProject} from '../src/project.ts';
import {FactoryStore} from '../src/store.ts';
import {cliDouble,fixtureGit} from './superagent-fixture.ts';

const grant={project:'sample',repo:'repo',target:'main',checksHash:'a'.repeat(64),permissionsHash:'b'.repeat(64)};

function setup(t:{after(fn:()=>void):void},tool:'claude'|'codex'|'copilot'='claude'){
  const state=mkdtempSync(join(tmpdir(),'hf-start-request-'));
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const token='sa_'+randomBytes(32).toString('base64url'),actor={name:'helper'};
  queue.installSuperagent({...superagentDefaults,name:actor.name,credential:randomUUID(),tokenHash:hashSuperagentToken(token),tool});
  return {state,queue,actor,token,run:{...actor,run:'11111111-1111-4111-8111-111111111111'}};
}

for(const tool of ['claude','codex','copilot'] as const)
  test(`a start-request reaches a connected ${tool} chat with its source, is claimed and completes with the intake id`,t=>{
    const {queue,actor,run}=setup(t,tool);
    queue.superagents.permissions(actor.name,['start'],[],{project:'sample',snapshot:grant});
    queue.connectSuperagentChat(actor,'chat-session');
    const text='Plan the remaining tickets.\n'+'More detail. '.repeat(200);
    const event=queue.requestStart({superagent:actor.name,project:'sample',text,goal:'goal-1',ticket:'#7'});
    assert.equal(event.kind,'start-request');
    assert.deepEqual(event.startRequest,{text:text.trim(),goal:'goal-1',ticket:'#7'});
    const message=chatMessage({name:actor.name,tool,session:'chat-session',lease:'l',generation:'g',attempt:1,seq:1,event});
    assert.ok(Buffer.byteLength(message)<chatMessageLimit,`${Buffer.byteLength(message)} bytes`);
    assert.match(message,/start-request \(event .+\)\nProject: sample\nRequest: Plan the remaining tickets\./);
    assert.match(message,/From goal: goal-1 \(ticket #7\)/);
    assert.match(message,/superagent complete .+ --intake <id>/);
    const view=queue.superagents.snapshot(Date.now(),[]).events.find(item=>item.event.id===event.id)!;
    assert.equal(view.status,'pending');
    assert.deepEqual(view.registrations,[actor.name]);
    queue.superagents.claim(event.id,run);
    const brief=buildSuperagentBrief(queue.superagents,event.id,run,{state:'',at:'',build:'',temporalUi:'',banners:[],projects:[],running:[],needsYou:[],history:[],recent:[],drafts:[]},[]);
    assert.ok(brief.commands.some(command=>command.includes('--intake <intake-id>')),brief.commands.join('\n'));
    assert.throws(()=>queue.superagents.complete(event.id,run,'Started.',Date.now(),'bad id'),/intake it started/);
    queue.superagents.complete(event.id,run,'Started the intake.',Date.now(),'intake-9');
    const done=queue.superagents.snapshot(Date.now(),[]).events.find(item=>item.event.id===event.id)!;
    assert.equal(done.status,'handled');
    assert.equal(done.event.startRequest?.intake,'intake-9','the dashboard links the request to its goal');
  });

test('a start-request is refused without a start grant, a connected chat or a matching scope, and an intake id only fits a start-request',t=>{
  const {queue,actor,run}=setup(t);
  const send=()=>queue.requestStart({superagent:actor.name,project:'sample',text:'Start something.'});
  assert.throws(send,/holds no start grant for sample/);
  queue.superagents.permissions(actor.name,['start'],[],{project:'sample',snapshot:grant});
  assert.throws(send,/no connected chat/);
  queue.connectSuperagentChat(actor,'chat-session');
  assert.throws(()=>queue.requestStart({superagent:actor.name,project:'other',text:'x'}),/no start grant for other/);
  assert.throws(()=>queue.requestStart({superagent:actor.name,project:'sample',text:'  '}),/Describe the goal/);
  queue.superagents.pause(actor.name,true);
  assert.throws(send,/paused/);
  queue.superagents.pause(actor.name,false);
  const note=queue.superagents.snapshot(Date.now(),[]).events.length;
  const event=send();
  assert.equal(queue.superagents.snapshot(Date.now(),[]).events.length,note+1);
  queue.superagents.claim(event.id,run);
});

test('a start-request nobody picks up escalates at the pick-up deadline so the dashboard can offer the direct route',t=>{
  const {queue,actor}=setup(t);
  queue.superagents.permissions(actor.name,['start'],[],{project:'sample',snapshot:grant});
  queue.connectSuperagentChat(actor,'chat-session');
  const now=Date.now();
  const event=queue.requestStart({superagent:actor.name,project:'sample',text:'Start something.'},now);
  queue.superagents.settleEventDeadlines(event.id,now+superagentDefaults.pickupMs+1);
  const snapshot=queue.superagents.snapshot(now+superagentDefaults.pickupMs+2,[]);
  const row=snapshot.events.find(item=>item.event.id===event.id)!;
  assert.equal(row.status,'unhandled');
  assert.equal(row.escalation,'Pick-up deadline missed.');
  const escalation=snapshot.events.find(item=>item.event.kind==='escalation'&&item.event.relatedEvent===event.id);
  assert.ok(escalation,'the watcher records an escalation that names the request');
});

for(const tool of ['claude','codex','copilot'] as const)
  test(`a start-request is delivered to the connected ${tool} chat like other events`,async t=>{
    const {state,queue,actor}=setup(t,tool);
    const messages:{session:string;text:string}[]=[];
    t.mock.method(queue,'verifyHooks',async()=>true);
    const delivery=new WatchDelivery(queue,{retryMs:10,lookupSessions:async()=>[{id:'chat-id',name:'chat-session'}],
      sendChat:async(session:string,text:string)=>{messages.push({session,text});return undefined;}});
    t.after(()=>delivery.stop());
    queue.superagents.permissions(actor.name,['start'],[],{project:'sample',snapshot:grant});
    queue.connectSuperagentChat(actor,'chat-session',undefined,'chat-id');
    const event=queue.requestStart({superagent:actor.name,project:'sample',text:'Plan the remaining tickets.',goal:'goal-1'});
    await delivery.pump();
    assert.equal(messages.length,1,state);
    assert.match(messages[0]!.text,new RegExp(`start-request \\(event ${event.id}\\)`));
    assert.match(messages[0]!.text,/Request: Plan the remaining tickets\./);
  });

test('a start-request completes only with an intake this superagent started in the request\'s project',t=>{
  const {state,queue,actor,token}=setup(t,'codex');
  const {repo,git}=fixtureGit(state),config=join(repo,'crucible.json');
  writeFileSync(config,JSON.stringify({id:'sample',repo:'.',target:'main',checks:[{name:'check',executable:process.execPath,args:['-v']}]}));
  git('add','crucible.json');
  git('commit','-m','Configure Crucible');
  // Close the store inside the test: setup's after hook removes the state directory first, and Windows refuses to delete an open database.
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
  store.registerProject(loadProject(config));
  const admitted=(name:string,credential:string=randomUUID())=>({name,credential,checksHash:'a'.repeat(64),permissionsHash:'b'.repeat(64)});
  const owners=store.createIntake('sample','The owner asked for this.');
  const others=store.createIntake('sample','Another superagent started this.',{superagent:admitted('someone-else')});
  // An earlier identity of the same name (removed and installed again) does not count.
  const earlier=store.createIntake('sample','An earlier identity started this.',{superagent:admitted(actor.name)});
  const own=store.createIntake('sample','Shaped request.',{superagent:admitted(actor.name,queue.superagents.credential(actor.name).credential)});
  queue.superagents.permissions(actor.name,['start'],[],{project:'sample',snapshot:grant});
  queue.connectSuperagentChat(actor,'chat-session');
  const event=queue.requestStart({superagent:actor.name,project:'sample',text:'Plan the remaining tickets.'});
  const run=cliDouble(state,{},token,queue.state);
  const claim=run(['superagent','claim',event.id],actor.name);
  assert.equal(claim.status,0,claim.stderr);
  // Linking another goal would attribute the owner's (or another superagent's) work to this request on the dashboard.
  for(const intake of [owners,others,earlier]){
    const refused=run(['superagent','complete',event.id,'--intake',intake.id,'--reason','Started.'],actor.name);
    assert.notEqual(refused.status,0,refused.stdout);
    assert.match(refused.stderr,/not started by helper|No intake/);
  }
  const done=run(['superagent','complete',event.id,'--intake',own.id,'--reason','Started.'],actor.name);
  assert.equal(done.status,0,done.stderr);
  assert.equal(queue.superagents.snapshot(Date.now(),[]).events.find(item=>item.event.id===event.id)!.event.startRequest?.intake,own.id);
  }finally{store.close();}
});

test('a start-request never carries a credential into the superagent chat',async t=>{
  const {state,queue,actor,token}=setup(t);
  queue.superagents.permissions(actor.name,['start'],[],{project:'sample',snapshot:grant});
  queue.connectSuperagentChat(actor,'chat-session');
  const other='sa_'+randomBytes(32).toString('base64url');
  for(const text of ['Use '+token+' to sign in.','Try '+other+' too.']){
    const result=await dashboardStartRequest(state,{kind:'start-request',name:actor.name,project:'sample',text});
    assert.equal(result.ok,false);
    assert.match(result.message,/credential/);
  }
  assert.equal(queue.superagents.snapshot(Date.now(),[]).events.filter(item=>item.event.kind==='start-request').length,0);
  assert.throws(()=>queue.requestStart({superagent:actor.name,project:'sample',text:'Plan it.',goal:'g'.repeat(300)}),/goal/);
});

test('the owner sending a missed start-request directly closes it, so a late superagent cannot start it twice',t=>{
  const {queue,actor,run}=setup(t);
  queue.superagents.permissions(actor.name,['start'],[],{project:'sample',snapshot:grant});
  queue.connectSuperagentChat(actor,'chat-session');
  const now=Date.now();
  const event=queue.requestStart({superagent:actor.name,project:'sample',text:'Start something.'},now);
  queue.superagents.settleEventDeadlines(event.id,now+superagentDefaults.pickupMs+1);
  const escalation=queue.superagents.snapshot(now+superagentDefaults.pickupMs+2,[]).events
    .find(item=>item.event.kind==='escalation'&&item.event.relatedEvent===event.id)!;
  assert.equal(queue.superagents.markWarningHandled(escalation.event.id,now+superagentDefaults.pickupMs+3),true);
  assert.throws(()=>queue.superagents.claim(event.id,run,now+superagentDefaults.pickupMs+4),/already handled/);
});

// Public #47 named an existing work item on Start work; the start-request route (#41) carries it to the superagent's intake.
test('Start work through the superagent carries the existing work item to the intake command as --issue',async t=>{
  const {grantProjectStart}=await import('../src/superagent-start.ts');
  const {state,queue,actor}=setup(t,'codex');
  const localAppData=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=state;
  t.after(()=>{if(localAppData===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=localAppData;});
  const check={name:'check',executable:process.execPath,args:['-v']},config=join(state,'crucible.json');
  writeFileSync(config,JSON.stringify({id:'sample',repo:'.',target:'main',tracker:{type:'none'},checks:[check]}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject({id:'sample',repo:state,target:'main',configFile:config,tracker:{type:'none'},checks:[{kind:'test' as const,...check}]});}finally{store.close();}
  const {grant:fresh}=await grantProjectStart(state,'sample',actor.name);
  queue.superagents.permissions(actor.name,['start'],[],{project:'sample',snapshot:fresh});
  queue.connectSuperagentChat(actor,'chat-session');
  const send=(issue?:string)=>dashboardStartRequest(state,{kind:'start-request',name:actor.name,project:'sample',text:'Do work item 123.',...issue===undefined?{}:{issue}});
  const requests=()=>queue.superagents.snapshot(Date.now(),[]).events.filter(item=>item.event.kind==='start-request');
  // What the direct route refuses is refused here too, where the owner sees it, and never reaches the chat.
  for(const issue of ['123','--state=elsewhere','javascript:alert(1)']){
    const refused=await send(issue);
    assert.equal(refused.ok,false,issue);
    assert.match(refused.message,/https URL/,issue);
  }
  assert.equal(requests().length,0);
  const item='https://dev.azure.com/acme/Shop/_workitems/edit/123';
  const sent=await send(` ${item}#comments `);
  assert.equal(sent.ok,true,sent.message);
  assert.equal((await send()).ok,true);
  const [named,plain]=requests().map(row=>row.event).sort((a,b)=>a.startRequest!.issue?-1:b.startRequest!.issue?1:0);
  assert.equal(named!.startRequest!.issue,item,'the resolved URL is kept, as on the direct route');
  assert.equal(plain!.startRequest!.issue,undefined);
  const message=chatMessage({name:actor.name,tool:'codex',session:'chat-session',lease:'l',generation:'g',attempt:1,seq:1,event:named!});
  assert.match(message,new RegExp(`Existing work item: ${item.replaceAll('.','\\.')} \\(pass --issue`));
  assert.doesNotMatch(chatMessage({name:actor.name,tool:'codex',session:'chat-session',lease:'l',generation:'g',attempt:1,seq:2,event:plain!}),/Existing work item/);
  const run={...actor,run:'22222222-2222-4222-8222-222222222222'};
  const brief=(event:typeof named)=>{
    queue.superagents.claim(event!.id,run);
    return buildSuperagentBrief(queue.superagents,event!.id,run,{state,at:'',build:'',temporalUi:'',banners:[],projects:[],running:[],needsYou:[],history:[],recent:[],drafts:[]},[]).commands
      .find(command=>command.startsWith('crucible intake '));
  };
  assert.match(brief(named)!,new RegExp(`^crucible intake <project\\.json> message\\.txt --issue "${item.replaceAll('.','\\.')}" --as "helper"`));
  assert.doesNotMatch(brief(plain)!,/--issue/);
  // The queue keeps only a resolved https link, whatever reaches it.
  for(const issue of ['123','https://example.test/a b','https://'+'x'.repeat(3000)])
    assert.throws(()=>queue.requestStart({superagent:actor.name,project:'sample',text:'Plan it.',issue}),/https URL/,issue);
});
