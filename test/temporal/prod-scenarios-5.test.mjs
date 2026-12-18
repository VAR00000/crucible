import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fakeTrackerTools} from '../fake-tracker.ts';
import {cliDouble} from '../superagent-fixture.ts';
import {formatCaseBlock} from '../../src/closed-cases.ts';
import {readProjectTrackerQueue} from '../../src/dashboard-tracker.ts';
import {initRepository} from '../../src/init.ts';
import {loadProject} from '../../src/project.ts';
import {FactoryStore} from '../../src/store.ts';
import {superagentDefaults} from '../../src/superagent-queue.ts';
import {assertDelivering,brief,cases,goAsk,grantedRequest,scenario,withWorker} from './prod-harness.mjs';

// Production scenarios, continued from prod-scenarios-4.test.mjs.

// Public #78 (2026-12-17, Windows Server 2022): a project was registered with an Azure DevOps tracker and a bootstrap. The owner ran
// `crucible setup tracker none`, saved checks and committed crucible.json, and `setup status` reported the tracker declined. Two goals
// later the dashboard still listed the Azure DevOps queue ("dozens of unrelated work items as Queued"): the stored record kept
// `tracker.type: "azure-devops"` and `bootstrap: true`, and no command refreshed it. Goals approved under the old setting kept running.
test('prod scenario: setup commands refresh the stored project record, so a removed tracker leaves the dashboard while an earlier goal runs',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const azure={type:'azure-devops',organization:'https://dev.azure.com/contoso',project:'Sample'};
  const saved=JSON.parse(readFileSync(s.config,'utf8'));
  // The registered project as the owner first set it up: an Azure DevOps tracker.
  writeFileSync(s.config,JSON.stringify({...saved,tracker:azure}));
  s.git('add','crucible.json');
  s.git('commit','-m','Bind Azure DevOps');
  s.store.registerProject(loadProject(s.config));
  assert.equal(s.store.project('sample').tracker.type,'azure-devops');
  await withWorker(s,async()=>{
    // A goal approved under the old setting is running.
    const {request,route,current}=await grantedRequest(s);
    s.replies.push({message:'Should error responses be JSON too?',notes:'Use JSON.',ready:false,ownerPending:true});
    await s.decide(route,'proceed');
    await s.poll();
    const asked=s.planningEvent(current().id);
    await s.superagent(['superagent','claim',asked]);
    s.replies.push({message:goAsk,notes:'Use JSON, errors included.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(asked,'Yes, errors are JSON too.');
    const go=await s.waitFor('the go question to reach the superagent',async()=>{await s.poll();return s.planningEvent(current().id);});
    await s.superagent(['superagent','claim',go]);
    s.replies.push({message:goAsk,notes:'Use JSON, errors included.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(go,'start');
    await assertDelivering(s,request,current);
    const captured=current().temporalProject;

    // The owner removes the tracker.
    const done=await s.owner(['setup','tracker','none','--project','sample']);
    assert.match(done.stdout,/stored project record now matches/);
    assert.equal(JSON.parse(readFileSync(s.config,'utf8')).tracker.type,'none');
    assert.equal(s.store.project('sample').tracker.type,'none');
    assert.deepEqual(await readProjectTrackerQueue(s.state,'sample',{...process.env,PATH:''}),{issues:[]});
    const status=JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout);
    assert.equal(status.repository.tracker.status,'missing','the change is not committed yet');
    assert.equal(status.repository.recordDrift,null);

    // The running goal keeps what it was approved with, and neither it nor the dashboard polls bring the old setting back.
    await s.poll();
    await s.poll();
    assert.deepEqual(current().temporalProject,captured);
    assert.equal(s.store.project('sample').tracker.type,'none');
    assert.deepEqual(await readProjectTrackerQueue(s.state,'sample',{...process.env,PATH:''}),{issues:[]});

    // A file edited without a setup command (by hand, or by an older release) is reported with the command that resyncs it.
    writeFileSync(s.config,JSON.stringify({...JSON.parse(readFileSync(s.config,'utf8')),tracker:azure}));
    const drifted=JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout).repository.recordDrift;
    assert.deepEqual(drifted,{fields:['tracker'],fix:'crucible setup sync'});
    await s.owner(['setup','sync','--project','sample']);
    assert.equal(s.store.project('sample').tracker.type,'azure-devops');
  });
});

/** The owner's Azure DevOps tracker on a fake az (a .cmd shim on Windows, as the real CLI is), reached by the CLI and the in-process worker. */
function azureProject(s,t,tracker,types){
  const {env,calls}=fakeTrackerTools(mkdtempSync(join(tmpdir(),'hf-prod-az-')));
  for(const key of ['AZ_EXECUTABLE','FAKE_TRACKER_LOG','FAKE_AZ_TYPES','FAKE_AZ_PROJECT']){
    const previous=process.env[key];
    t.after(()=>previous===undefined?delete process.env[key]:process.env[key]=previous);
  }
  Object.assign(process.env,{AZ_EXECUTABLE:env.AZ_EXECUTABLE,FAKE_TRACKER_LOG:env.FAKE_TRACKER_LOG,FAKE_AZ_TYPES:types,FAKE_AZ_PROJECT:tracker.project});
  writeFileSync(s.config,JSON.stringify({...JSON.parse(readFileSync(s.config,'utf8')),tracker}));
  s.git('commit','-am','Bind the Azure DevOps tracker');
  return calls;
}

const tracker={type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'};
const longSpec=Array.from({length:120},(_,index)=>`Requirement ${index}: the response for case ${index} is JSON with a version field.`).join('\n');
const longBrief={outcome:longSpec+'\n\n'+formatCaseBlock(cases),acceptance:[cases[0].text],dependencies:[]};

// Public #80 and #81 (2026-12-17, Windows Server 2022): a Scrum project (Product Backlog Item, not Issue) and an 8 KB specification. Every
// ticket failed to bind: type Issue does not exist, then "The command line is too long" once the type was right.
test('prod scenario: a goal with a long specification binds a Product Backlog Item on a Scrum project, through a body file',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const calls=azureProject(s,t,tracker,'Epic,Feature,Product Backlog Item,Task,Bug');
  await withWorker(s,async()=>{
    const status=JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout);
    assert.match(status.repository.tracker.reason,/creates Product Backlog Item work items/,'setup status checks the type at bind time');
    assert.ok(calls().every(call=>call.action!=='create'),'the check creates nothing');
    s.replies.push({message:'Starting: Use JSON.',notes:'Use JSON.',brief:longBrief,ready:true,start:true,ownerPending:false});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    await s.waitFor('the Developer to start',()=>s.roles.length>0);
    const [ticket]=s.store.tickets(goal.id);
    assert.equal(ticket.ticket?.url,'https://dev.azure.com/acme/Shop/_workitems/edit/7',JSON.stringify(ticket));
    const [create]=calls().filter(call=>call.action==='create');
    assert.ok(create.args.includes('type=Product Backlog Item'));
    assert.ok(create.fields['System.Description'].length>8191,'the body is longer than a cmd.exe line');
    assert.ok(create.args.every(arg=>arg.length<400),'no field text is a command-line argument');
  });
});

test('prod scenario: a work item type the project lacks is reported once for the goal with the fix, and the goal continues with a local ticket',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const calls=azureProject(s,t,{...tracker,workItemType:'Story'},'Epic,Feature,Product Backlog Item,Task,Bug');
  await withWorker(s,async()=>{
    const status=JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout);
    assert.equal(status.repository.tracker.status,'missing');
    assert.match(status.repository.tracker.reason,/'Story' does not exist.*Product Backlog Item.*tracker\.workItemType/s);
    s.replies.push({message:'Starting: Use JSON.',notes:'Use JSON.',brief:longBrief,ready:true,start:true,ownerPending:false});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    await s.waitFor('the Developer to start',()=>s.roles.length>0);
    const [ticket]=s.store.tickets(goal.id);
    assert.equal(ticket.ticket,undefined);
    assert.match(ticket.reason,/crucible setup status/);
    assert.doesNotMatch(ticket.reason,/does not exist/,'the ticket carries a pointer, the cause and fix are reported once');
    assert.equal(calls().filter(call=>call.action==='create').length,0);
  });
});

// #79 (2026-12-17, Windows Server 2022): init bound a repository's tracker to a shared Azure DevOps project inferred from origin. The
// dashboard's tracker queue then listed every open work item of the whole project as Queued: other teams' epics and features with
// people's names. The owner wants the queue scoped to the repository: inferred at bind time from the work items linked to the
// repository, shown and changeable in setup status, and empty (with a note) when no scope can be inferred. GitHub is unchanged.
test('prod scenario #79: an Azure DevOps tracker queue lists only the repository\'s scope and Crucible\'s own work items, never the shared project',{timeout:120_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-prod-79-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const {env:tools}=fakeTrackerTools(root),items=join(root,'items.json'),state=join(root,'state');
  mkdirSync(state);
  // The shared project: dozens of other teams' items, and this repository's Feature 500 with its stories.
  writeFileSync(items,JSON.stringify([
    ...Array.from({length:40},(_,index)=>({id:index+1,title:`Payments epic ${index+1} (owner: A. Person)`,area:'Shop\\Payments'})),
    {id:500,title:'Widgets feature',type:'Feature',area:'Shop\\Widgets'},
    {id:501,title:'Widget sizes',parent:500,area:'Shop\\Widgets',description:'<div>Offer small and large widgets.</div>'},
    {id:502,title:'Widget colours',parent:500,area:'Shop\\Widgets'},
    {id:600,title:'Ticket Crucible filed',area:'Shop',description:'<div>Filed for request one.</div>'},
  ]));
  const env={...process.env,...tools,FAKE_AZ_ITEMS_FILE:items};
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const repository=(name,message)=>{
    const repo=join(root,name);
    mkdirSync(repo);
    git(repo,'init','-q','-b','main');
    // Windows runners have no global Git identity; init commits crucible.json with the repository's own.
    git(repo,'config','user.name','Factory Test');git(repo,'config','user.email','factory@example.invalid');
    git(repo,'commit','-q','--allow-empty','-m',message);
    git(repo,'remote','add','origin',`https://dev.azure.com/acme/Shop/_git/${name}`);
    return repo;
  };
  const register=async(repo,extra={})=>{
    await initRepository({directory:repo,env:{...env,...extra}});
    const project=loadProject(join(repo,'crucible.json'));
    const store=new FactoryStore(join(state,'factory.sqlite'));
    try{store.registerProject(project);}finally{store.close();}
    return project;
  };
  const queue=id=>readProjectTrackerQueue(state,id,env);

  // A repository whose pull request links story 501: init binds the queue to Feature 500's subtree.
  const widgets=await register(repository('widgets','Initial commit'),{FAKE_AZ_PR_ITEMS:'{"8":[501]}'});
  assert.deepEqual(widgets.tracker,{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop',
    scope:{kind:'parent',value:'500',inferred:true}});
  const scoped=await queue('widgets');
  assert.deepEqual(scoped.issues.map(issue=>[issue.label,issue.title,issue.summary]),[
    ['AB#501','Widget sizes','Offer small and large widgets.'],['AB#502','Widget colours',undefined]]);
  assert.equal(scoped.note,undefined);

  // A repository with no linked work items: the queue is empty, never the shared project, and says how to set a scope.
  const tools2=await register(repository('tools','Initial commit'));
  assert.equal(tools2.tracker.scope,undefined);
  const empty=await queue('tools');
  assert.deepEqual(empty.issues,[]);
  assert.match(empty.note,/no scope.*crucible setup tracker scope/);

  // A ticket Crucible files for the project shows in the queue with its description.
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const intake=store.createIntake('tools','File the widget ticket');
    store.claimTicket({intake:intake.id,outcome:'outcome',title:'Filed',created:true,
      ticket:{tracker:'azure-devops',id:'600',url:'https://dev.azure.com/acme/Shop/_workitems/edit/600'}});
  }finally{store.close();}
  assert.deepEqual((await queue('tools')).issues.map(issue=>[issue.label,issue.summary]),[['AB#600','Filed for request one.']]);

  // The owner sets the scope in setup; setup status shows it, and the queue lists that area plus Crucible's ticket.
  const run=cliDouble(state,{},undefined,undefined,env);
  const saved=run(['setup','tracker','scope','area:Shop\\Widgets','--project',join(root,'tools')]);
  assert.equal(saved.status,0,saved.stderr||saved.stdout);
  git(join(root,'tools'),'commit','-q','-m','Crucible setup: Tracker','--','crucible.json');
  const store2=new FactoryStore(join(state,'factory.sqlite'));
  try{store2.registerProject(loadProject(join(root,'tools','crucible.json')));}finally{store2.close();}
  const status=run(['setup','status','tools','--json']);
  assert.equal(status.status,0,status.stderr||status.stdout);
  assert.deepEqual(JSON.parse(status.stdout).repository.tracker.scope,{kind:'area',value:'Shop\\Widgets'});
  assert.deepEqual((await queue('tools')).issues.map(issue=>issue.label),['AB#500','AB#501','AB#502','AB#600']);
  assert.ok(!JSON.stringify(await queue('tools')).includes('A. Person'),'Other teams\' items never reach the dashboard');
  assert.ok(readFileSync(join(root,'tools','crucible.json'),'utf8').includes('"scope"'));
});

// Public #83 (2026-12-17, Windows Server 2022): an identity registered with the default events and a connected Claude Code chat. Over three
// hours five goals of its project were delivered. The chat was sent the needs-owner and escalation events but no goal-ended event; the
// chat cursor moved past the endings, nothing recorded why, and the owner's next steps waited until the owner noticed by hand.
test('prod scenario #83: a connected chat gets one message per delivered goal, in sequence, while a planning question waits',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const {WatchDelivery}=await import('../../src/watch-delivery.ts');
  const {superagentListenerRow}=await import('../../src/installer.ts');
  s.queue.verifyHooks=async()=>true;
  // The connected chat, as a stand-in that records every message it is sent.
  const sent=[];
  const delivery=new WatchDelivery(s.queue,{retryMs:10,lookupSessions:async()=>[],sendChat:async(session,text)=>{sent.push({session,text});}});
  t.after(()=>delivery.stop());
  const drain=async()=>{for(let before=-1;before!==sent.length;){before=sent.length;await delivery.pump();}};
  const delivered=goal=>s.queue.observe({time:new Date().toISOString(),complete:false,active:[],uncertain:[],candidates:[{key:'ended-'+goal,
    event:{kind:'goal-ended',goal,project:'sample',ticket:null,reason:'Goal delivered.',state:'delivered',commit:'c0ffee'+goal.slice(0,4)},stable:true,history:true}]});
  await withWorker(s,async()=>{
    // Three goals run for real.
    const goals=[];
    for(let n=0;n<3;n++){
      s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
      await s.owner(['intake',s.config,s.request,'--json']);
      const goal=s.store.intakes().at(-1);
      await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
      await s.waitFor(`Developer ${n+1} to start`,()=>s.roles.length>n);
      goals.push(goal);
    }
    // A fourth request asks the owner a planning question, which stays unanswered while the goals finish.
    s.replies.push({message:'Should error responses be JSON too?',notes:'Use JSON.',ready:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const asking=s.store.intakes().at(-1);
    // The chat connects once the owner's own commands ran: owner commands from below a connected chat are refused.
    s.queue.connectSuperagentChat({name:s.name},'owner-chat',Date.now());
    await s.waitFor('the planning question to reach the superagent',async()=>{await s.poll();return s.planningEvent(asking.id);});
    await drain();
    assert.ok(sent.some(item=>item.text.startsWith('Crucible: needs-owner')),sent.map(item=>item.text).join('\n---\n'));

    // The first goal is delivered, then two more close together.
    delivered(goals[0].id);
    await drain();
    delivered(goals[1].id);
    delivered(goals[2].id);
    await drain();

    const events=s.queue.db.prepare("SELECT seq,id,goal FROM watch_events WHERE kind='goal-ended' ORDER BY seq").all();
    assert.deepEqual(events.map(event=>event.goal),goals.map(goal=>goal.id));
    for(const event of events){
      const messages=sent.filter(item=>item.text.includes(`(event ${event.id})`));
      assert.equal(messages.length,1,`one chat message for ${event.goal}`);
      assert.match(messages[0].text,/^Crucible: goal-ended/);
      assert.match(messages[0].text,/State: delivered/);
      assert.equal(messages[0].session,'owner-chat');
    }
    // In sequence, and every event the chat cursor passed was sent or recorded with a reason.
    const order=sent.flatMap(item=>[.../\(event ([^)]+)\)/.exec(item.text)?.slice(1)??[]])
      .map(id=>s.queue.db.prepare('SELECT seq FROM watch_events WHERE id=?').get(id)?.seq).filter(seq=>seq!==undefined);
    assert.deepEqual(order,[...order].sort((a,b)=>a-b));
    const {cursor}=s.queue.db.prepare('SELECT cursor FROM watch_superagent_chats WHERE name=?').get(s.name);
    const silent=s.queue.db.prepare(`SELECT e.id,e.kind FROM watch_events e WHERE e.seq<=? AND e.kind='goal-ended'
      AND NOT EXISTS (SELECT 1 FROM watch_superagent_chat_sent c WHERE c.name=? AND c.seq=e.seq)
      AND NOT EXISTS (SELECT 1 FROM watch_superagent_chat_filtered f WHERE f.name=? AND f.seq=e.seq)`).all(cursor,s.name,s.name);
    assert.deepEqual(silent,[]);
    // Once sent, each ending is settled: no pick-up waits and nothing escalates, and doctor finds nothing missed.
    const view=s.queue.superagents.snapshot(Date.now()+3*superagentDefaults.pickupMs);
    for(const event of events)assert.equal(view.events.find(item=>item.event.id===event.id)?.status,'handled');
    assert.ok(!view.events.some(item=>item.event.kind==='escalation'&&events.some(event=>event.id===item.event.relatedEvent)));
    const {row}=await superagentListenerRow(s.state,async()=>true,true);
    assert.equal(row.missed,undefined,row.note);
    // The planning question still waits for the owner's answer.
    assert.ok(s.planningEvent(asking.id));
  });
});

