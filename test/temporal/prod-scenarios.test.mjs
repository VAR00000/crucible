import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {formatCaseBlock} from '../../src/checks/closed-cases.ts';
import {withSuperagentDashboard} from '../../src/dashboard/dashboard-superagent.ts';
import {loadProject} from '../../src/project/project.ts';
import {hashSuperagentToken,superagentDefaults} from '../../src/superagent/superagent-queue.ts';
import {watchObservation} from '../../src/superagent/watch-events.ts';
import {formatWhatsNew,fragmentNotes,parseChangelog,precedingCommit,precedingVersion,releaseNotes,withFragmentNotes} from '../../src/install/changelog.ts';
import {activeRelease,recordRelease} from '../../src/platform/release.ts';
import {lastWorkerExit,recordSupervisedWorkerExit,workerEvents,workerLogger} from '../../src/runtime/worker-log.ts';
import {openWorkflows,replayOnRelease,temporalReader} from '../../src/install/update-carry-over.ts';
import {cliDouble,insideClaudeCode} from '../superagent-fixture.ts';
import {removeSuperagent} from '../../src/superagent/superagent-install.ts';
/*
 * Production scenarios: the flows the owner and a connected superagent run, end to end through the real CLI, a real
 * Temporal service and worker, the real planning-turn reader and delivery admission, the dashboard snapshot, and the
 * watcher queue that the superagent reads. Only the model replies are scripted, and a delivery role waits instead of
 * launching a CLI.
 *
 * The superagent tests elsewhere replace planning and delivery with stubs and hand-build each hold, and the dashboard
 * tests leave the superagent out. Each half passed while the joined flow failed for the owner (public #37, #38), so
 * these scenarios keep every join real.
 */
import {assertDelivering,brief,cases,goAsk,grantedRequest,scenario,withWorker} from './prod-harness.mjs';

// Public #37: a superagent with a start grant answers the route question with "proceed", and the plan settles. Its
// "proceed" is the go-ahead, so delivery starts without the owner.
test('prod scenario: a start grant\'s "proceed" on the route question starts the settled plan',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {request,route,current}=await grantedRequest(s);
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(route,'proceed');
    await assertDelivering(s,request,current);
  });
});

// Public #37, the longer conversation: after the route question the Orchestrator asks one more question, then settles
// the plan and asks for the go. The superagent replies "start", as the hold tells it to, and delivery starts.
test('prod scenario: a start grant answers the Orchestrator\'s questions and its "start" begins delivery',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {request,route,current}=await grantedRequest(s);
    const question='Should error responses be JSON too?';
    s.replies.push({message:question,notes:'Use JSON.',ready:false,ownerPending:true});
    await s.decide(route,'proceed');
    await s.poll();
    const asked=s.planningEvent(current().id);
    assert.ok(asked,'the follow-up question reaches the superagent');
    await s.superagent(['superagent','claim',asked]);
    s.replies.push({message:goAsk,notes:'Use JSON, errors included.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(asked,'Yes, errors are JSON too.');
    const plan=current();
    assert.deepEqual([plan.ready,plan.start,plan.temporalAdmission],[true,false,undefined],'a settled plan asks for the go');
    let view=await s.poll();
    assert.equal(s.goalOf(view,plan.id)?.step,'Plan settled; waiting for your go');
    const go=s.planningEvent(plan.id);
    assert.ok(go,'the go question reaches the superagent');
    const read=JSON.parse((await s.superagent(['superagent','brief',go,'--json'])).stdout);
    assert.ok(read.commands.some(command=>command.startsWith('crucible superagent answer '+go)),JSON.stringify(read.commands));
    await s.superagent(['superagent','claim',go]);
    // Models often repeat the settled plan instead of starting it; the go-ahead starts it anyway.
    s.replies.push({message:goAsk,notes:'Use JSON, errors included.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(go,'start');
    await assertDelivering(s,request,current);
  });
});

// Public #38, as the owner saw it: the superagent claims the plan's hold, the owner presses Start on the dashboard.
test('prod scenario: the owner starts a plan the superagent was asked about, and both sides see it settled',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    // Without a start grant the superagent may plan, but the settled plan waits for the owner's go.
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [plan]=s.store.intakes();
    let view=await s.poll();
    assert.equal(s.goalOf(view,plan.id)?.step,'Plan settled; waiting for your go');
    const event=s.planningEvent(plan.id);
    assert.ok(event,'the plan reaches the superagent');
    await s.superagent(['superagent','claim',event]);

    // The owner presses Start: the dashboard runs `crucible delegate` for the plan's revision.
    const current=s.store.intake(plan.id);
    await s.owner(['delegate',plan.id,String(current.revision)]);
    await s.waitFor('the Developer to start',()=>s.roles.length>0);
    view=await s.waitFor('the dashboard to show the goal running',async()=>{
      const polled=await s.poll();
      return polled.running.some(goal=>goal.id===plan.id)?polled:undefined;
    });
    assert.ok(!view.needsYou.some(goal=>goal.id===plan.id),JSON.stringify([view.needsYou.map(goal=>[goal.id,goal.step,goal.question]),
      s.store.intake(plan.id).messages,s.store.intake(plan.id).temporalAdmission]));
    const read=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
    assert.equal(read.handled,true,'the superagent is told the hold is settled');
    assert.equal(s.planningEvent(plan.id),undefined);
  });
});

// Public #48, as the owner saw it with several projects on one machine: the grids named no project for a goal, so a goal in
// one project could not be told from another's. Each goal in the dashboard data carries its own project's id and name (the repository folder).
test('prod scenario: goals of two projects each carry the project ID that commands take for the dashboard grids',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const repo=join(s.state,'second-repo');
    mkdirSync(repo);
    const git=(...args)=>{
      const result=spawnSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:repo,encoding:'utf8',windowsHide:true});
      assert.equal(result.status,0,result.stderr);
    };
    git('init','-b','main');
    writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'second',repo:'.',target:'main',checks:[{name:'check',executable:process.execPath,args:['-v']}]}));
    git('add','crucible.json');
    git('commit','-m','Configure Crucible');
    const second=loadProject(join(repo,'crucible.json'));
    s.store.registerProject(second);
    for(const [config,id] of [[s.config,'sample'],[join(repo,'crucible.json'),'second']]){
      s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
      await s.owner(['intake',config,s.request,'--json']);
      assert.ok(s.store.intakes().some(intake=>intake.project===id),id+' has a goal');
    }
    const view=await s.poll();
    const goals=s.store.intakes().map(intake=>s.goalOf(view,intake.id));
    assert.deepEqual(goals.map(goal=>[goal?.project,goal?.projectName]).sort(),[['sample','sample'],['second','second']]);
  });
});

// Public #46: the superagent parks a settled plan behind another goal. It claimed the hold, read it and released it, and the
// missed handling deadline then escalated to the owner, an alarm the chat could not acknowledge. Now the hold is deferred
// until the goal it waits for ends: no escalation, the dashboard shows the wait, and the hold returns when that goal ends.
test('prod scenario: a plan parked behind a running goal does not escalate, waits on that goal and returns when it ends',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    // Goal X runs.
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [running]=s.store.intakes();
    await s.owner(['delegate',running.id,String(s.store.intake(running.id).revision)]);
    await s.waitFor('the Developer to start',()=>s.roles.length>0);
    await s.waitFor('the dashboard to show goal X running',async()=>(await s.poll()).running.some(goal=>goal.id===running.id));

    // The follow-up is opened plan-only and settles.
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const plan=s.store.intakes().find(item=>item.id!==running.id);
    let view=await s.poll();
    assert.equal(s.goalOf(view,plan.id)?.step,'Plan settled; waiting for your go');
    const event=s.planningEvent(plan.id);
    assert.ok(event,'the plan reaches the superagent');
    const brief_=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
    assert.ok(brief_.commands.some(command=>command.startsWith('crucible superagent defer '+event)),JSON.stringify(brief_.commands));
    await s.superagent(['superagent','claim',event]);
    // A mistyped goal would park the plan for good, so it is refused.
    const typo=await s.run.async(['superagent','defer',event,'--reason','Waits for X to land','--until-goal',running.id+'x'],s.name);
    assert.notEqual(typo.status,0,typo.stdout);
    assert.match(typo.stderr,/is not running/);
    await s.superagent(['superagent','defer',event,'--reason','Waits for X to land','--until-goal',running.id]);

    // Hours later the handling deadline would have escalated the hold to the owner.
    const late=Date.now()+3*superagentDefaults.handlingMs;
    s.queue.tickSuperagent(late);
    const snapshot=s.queue.superagents.snapshot(late);
    assert.equal(snapshot.events.some(item=>item.event.kind==='escalation'&&item.event.relatedEvent===event),false,'a deferred hold does not escalate');
    assert.equal(snapshot.events.find(item=>item.event.id===event)?.deferred?.reason,'Waits for X to land');
    view=withSuperagentDashboard(await s.poll(),s.queue.superagents.snapshot());
    assert.equal(view.needsYou.some(goal=>goal.id===plan.id),false,'a parked plan is not waiting for the owner');
    const parked=view.drafts.find(goal=>goal.id===plan.id);
    assert.equal(parked?.step,`Plan settled; waiting on goal ${running.id} to land`);
    assert.match(parked?.need?.superagentHandling??'',/^Deferred: Waits for X to land/);

    // Goal X ends: the hold is a normal event again and the plan asks the owner.
    await s.owner(['cancel','--intake',running.id]);
    await s.waitFor('the dashboard to show goal X ended',async()=>!(await s.poll()).running.some(goal=>goal.id===running.id));
    assert.equal(s.queue.superagents.snapshot().events.find(item=>item.event.id===event)?.deferred,undefined);
    view=withSuperagentDashboard(await s.poll(),s.queue.superagents.snapshot());
    assert.ok(view.needsYou.some(goal=>goal.id===plan.id),'the plan asks the owner again once goal X ended');

    // Nobody picks it up now: it escalates, the chat acknowledges the escalation for itself, and the owner keeps the alarm.
    const back=late+superagentDefaults.pickupMs+1;
    s.queue.tickSuperagent(back);
    const escalation=s.queue.superagents.snapshot(back).events.find(item=>item.event.relatedEvent===event);
    assert.ok(escalation,'an unattended returned hold escalates normally');
    await s.superagent(['watch','ack','--name',s.name,escalation.event.id]);
    assert.equal(s.queue.superagents.snapshot(back).events.find(item=>item.event.id===escalation.event.id)?.status,'unhandled');
  });
});

// #867, as the owner saw it on a fresh install: setup never asked whether the superagent may act as owner, so it could not
// cancel a goal for them once its chat was connected. Setup status now asks before the chat connects, and the yes applies.
test('prod scenario: setup asks owner authority before the chat connects, and the superagent then cancels a goal as owner',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    const setup=async()=>JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout).superagent;
    let status=await setup();
    assert.equal(status.owner.status,'missing',JSON.stringify(status));
    assert.match(status.owner.reason,/^Before connecting the chat, ask the owner whether lookout should act as them.*--grant owner --project sample/);
    assert.match(status.chat.reason,/Settle owner authority first/);

    // A running goal the owner later wants cancelled.
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [plan]=s.store.intakes();
    await s.owner(['delegate',plan.id,String(s.store.intake(plan.id).revision)]);
    await s.waitFor('the Developer to start',()=>s.roles.length>0);
    await s.waitFor('the dashboard to show the goal running',async()=>(await s.poll()).running.some(goal=>goal.id===plan.id));

    // Without owner authority the superagent's cancel is refused, as the owner saw.
    const refused=await s.run.async(['cancel','--intake',plan.id],s.name);
    assert.notEqual(refused.status,0,refused.stdout);
    assert.match(refused.stderr,/Missing permission 'cancel'/,refused.stderr);

    // The owner's yes to the setup question, applied from their terminal before the chat connects.
    await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
    status=await setup();
    assert.equal(status.owner.status,'done');
    assert.match(status.owner.reason,/lookout may act as owner for this project/);
    await s.superagent(['cancel','--intake',plan.id]);
    const view=await s.waitFor('the dashboard to show the goal ended',async()=>{
      const polled=await s.poll();
      return polled.running.some(goal=>goal.id===plan.id)?undefined:polled;
    });
    assert.ok(!view.needsYou.some(goal=>goal.id===plan.id));
    assert.ok(s.queue.superagents.log().some(row=>row.superagent===s.name&&row.authority==='owner'&&row.action==='cancel'),
      JSON.stringify(s.queue.superagents.log().slice(0,6)));
  });
});

// Public #40: a connected Claude Code chat is renamed (same session ID). The watcher's goal events must reach it under the
// new name with one retry and no escalation; once the session is gone for good, the owner gets one banner that names the
// reconnect command, not one "Pick-up deadline missed" escalation per event, and a restart does not report the ending again.
test('prod scenario: a renamed connected chat keeps receiving events, and a vanished one raises one banner with the reconnect command',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const {WatchDelivery}=await import('../../src/superagent/watch-delivery.ts');
  const {chatUnreachableLine}=await import('../../src/superagent/watch-events.ts');
  const token='sa_'+randomBytes(32).toString('base64url'),chat='chatty';
  s.queue.installSuperagent({...superagentDefaults,name:chat,credential:randomUUID(),tokenHash:hashSuperagentToken(token),tool:'claude',
    project:'sample',events:['goal-ended','banner']});
  const sessions={id:'stable-id',name:'Old name',title:'Old name'};
  // The CLI connects through a Claude Code double whose listing and sender follow the session's current name.
  const connect=cliDouble(s.state,{'./superagent-chat.ts':`
    export const claudeChatSessions=()=>async()=>[${JSON.stringify(sessions)}];
    export const claudeChatSender=()=>async session=>session==='Old name'?undefined:'Claude Code session '+session+' not found.';
  `},token,s.state,{CLAUDE_CODE_SESSION_ID:undefined});
  const connected=connect(['superagent','connect','--session','Old name','--json'],chat);
  assert.equal(connected.status,0,connected.stderr);
  assert.equal(JSON.parse(connected.stdout).sessionId,'stable-id');
  s.queue.verifyHooks=async()=>true;
  const sent=[];
  let listing=[{id:'stable-id',name:'Old name',names:['New name']}],current='Old name';
  const delivery=new WatchDelivery(s.queue,{retryMs:10,lookupSessions:async()=>listing,
    sendChat:async session=>{sent.push(session);return session===current?undefined:`Claude Code session ${session} not found.`;}});
  t.after(()=>delivery.stop());
  await withWorker(s,async()=>{
    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    const cancelGoal=async()=>{
      s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
      await s.owner(['intake',s.config,s.request,'--json']);
      const plan=s.store.intakes().at(-1);
      await s.owner(['delegate',plan.id,String(s.store.intake(plan.id).revision)]);
      await s.waitFor('the Developer to start',()=>s.roles.some(role=>role.directory.includes(plan.id)));
      await s.owner(['cancel','--intake',plan.id]);
      await s.waitFor('the dashboard to show the goal ended',async()=>!(await s.poll()).running.some(goal=>goal.id===plan.id));
      return plan;
    };
    // The chat is renamed. Its session ID is unchanged and the first name the listing offers is stale.
    current='New name';
    const first=await cancelGoal();
    await delivery.pump();
    assert.deepEqual(sent,['Old name','New name'],'one retry under the current name');
    assert.equal(s.queue.superagents.registrations().find(item=>item.name===chat).chat.session,'New name');
    assert.equal(s.queue.chatUnreachableLines().length,0);
    const events=()=>s.queue.superagents.snapshot().events.map(item=>item.event);
    assert.ok(events().some(event=>event.kind==='goal-ended'&&event.goal===first.id));
    assert.equal(events().filter(event=>event.kind==='escalation').length,0);
    // Another poll after a restart of the watcher reports no ending a second time.
    const endings=()=>events().filter(event=>event.kind==='goal-ended').length;
    const before=endings();
    await s.poll();
    assert.equal(endings(),before);

    // The chat is closed for good: the listing no longer knows its ID. Further endings fold into one banner.
    listing=[{id:'other-id',name:'Another chat'}];
    sent.length=0;
    await cancelGoal();
    await cancelGoal();
    for(let attempt=0;attempt<3;attempt++){await delivery.pump();await delay(20);}
    assert.deepEqual(sent,[],'a session the listing no longer knows is never addressed by its old name');
    const lines=s.queue.chatUnreachableLines();
    assert.equal(lines.length,1);
    assert.equal(lines[0],chatUnreachableLine(chat,'Claude Code session New name not found. Ask the superagent to reconnect its chat.'));
    assert.ok(lines[0].includes(`crucible superagent connect --as ${chat}`));
    // The dashboard poll (with the queue's chat warning, as the watcher adds it) raises exactly one banner for it.
    const view=await s.poll();
    s.queue.observe(watchObservation({...view,banners:[...view.banners,...lines]}));
    s.queue.observe(watchObservation({...view,banners:[...view.banners,...lines]}));
    const banners=s.queue.superagents.snapshot().events.map(item=>item.event)
      .filter(event=>event.kind==='banner'&&event.warningKey==='chat-unreachable:'+chat);
    assert.equal(banners.length,1);
    assert.match(banners[0].detail,/crucible superagent connect --as chatty/);
    s.queue.tickSuperagent(Date.now()+24*60*60_000);
    assert.equal(s.queue.superagents.snapshot().events.filter(item=>item.event.kind==='escalation'&&item.event.superagent===chat).length,0,
      'pick-up deadlines fold into the banner');
  });
});

// Public #34: the owner moves a project with a running goal to a new target branch. The superagent's start grant goes
// stale and says why, one re-grant moves the project in place, the running goal keeps its target, and new work starts.
test('prod scenario: moving a project with a running goal to a new target keeps the superagent working after one re-grant',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    // A closed request settles and starts at once under the grant.
    s.replies.push({message:'Starting: Use JSON.',notes:'Use JSON.',brief,ready:true,start:true,ownerPending:false});
    await s.superagent(['intake',s.config,s.request,'--json']);
    const [first]=s.store.intakes();
    await s.waitFor('the first goal to start',()=>s.store.intake(first.id).temporalAdmission?.runId);
    await s.waitFor('the first Developer to start',()=>s.roles.length>0);

    // The owner moves the project to dev: the project file on dev names the new target and the checkout follows it.
    s.git('switch','-c','dev');
    writeFileSync(s.config,JSON.stringify({...JSON.parse(readFileSync(s.config,'utf8')),target:'dev'}));
    s.git('commit','-am','Target dev');
    const stale=JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout).superagent.registration;
    assert.equal(stale.status,'missing');
    assert.match(stale.reason,/target main -> dev/);
    const refused=await s.run.async(['intake',s.config,s.request,'--json'],s.name);
    assert.equal(refused.status,1,refused.stdout);
    assert.match(refused.stderr,/target main -> dev/);

    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    assert.equal(s.store.project('sample').target,'dev');
    assert.equal(JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout).superagent.registration.status,'done');
    s.replies.push({message:'Starting: Use JSON.',notes:'Use JSON.',brief,ready:true,start:true,ownerPending:false});
    // The same words would be refused as a repeat of the running goal.
    writeFileSync(s.request,'Then use JSON in the export too.');
    await s.superagent(['intake',s.config,s.request,'--json']);
    const second=s.store.intakes().find(item=>item.id!==first.id);
    await s.waitFor('the second goal to start',()=>s.store.intake(second.id).temporalAdmission?.runId);
    await s.waitFor('the second Developer to start',()=>s.roles.length>1);
    assert.deepEqual([first,second].map(item=>s.store.intake(item.id).temporalProject?.target),['main','dev']);
    const view=await s.poll();
    assert.deepEqual([first.id,second.id].map(id=>view.running.some(goal=>goal.id===id)),[true,true],
      JSON.stringify(view.needsYou.map(goal=>[goal.id,goal.step])));
  });
});

// Public #42: the owner clears the Claude Code window the chat connected from and approves a new identity there. The guard
// still counts the window as the connected chat (the same process), so setup status says so too and the refusal points to
// the dashboard, where the owner grants start with one action. The project's own setup ticket then declares its checks,
// which must not leave the chat's start grant stale.
test('prod scenario: after /clear the owner grants start on the dashboard, and the bootstrap setup ticket\'s checks keep the grant',{timeout:300_000},async t=>{
  const s=await scenario(t);
  // The chat is a Claude Code window, so its identity is a Claude one (the scenario's lookout is a Codex identity).
  const who='chatter';
  removeSuperagent(s.queue,s.state,s.name);
  s.queue.installSuperagent({name:who,tool:'claude',project:'sample',credential:randomUUID(),tokenHash:hashSuperagentToken(s.token),...superagentDefaults});
  const sender=join(s.state,'chat-sender.mjs'),chatConfig=join(s.state,'chat-config.json');
  writeFileSync(sender,`const [to,message]=process.argv.slice(2),line=value=>process.stdout.write(JSON.stringify(value)+'\\n');
line({type:'assistant',message:{content:[{type:'tool_use',name:'SendMessage',id:'send-1',input:{to,message}}]}});
line({type:'user',message:{content:[{type:'tool_result',tool_use_id:'send-1',content:'Delivered to inbox.'}]}});
line({type:'result',is_error:false,result:'CRUCIBLE_MESSAGE_DELIVERED'});`);
  writeFileSync(chatConfig,JSON.stringify({version:1,superagentChatCommand:{executable:process.execPath,args:[sender]}}));
  const before=randomUUID(),cleared=randomUUID();
  const chat=sessionId=>cliDouble(s.state,{},s.token,s.state,{CRUCIBLE_CONFIG:chatConfig,CLAUDECODE:'1',CLAUDE_CODE_SESSION_ID:sessionId});
  const localAppData=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=s.state;
  t.after(()=>{if(localAppData===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=localAppData;});
  await withWorker(s,async()=>{
    // The bootstrap project: its checks are still empty and the project file says so.
    const bootstrap={id:'sample',repo:'.',target:'main',bootstrap:true,checks:[],parallelism:{maxParallelTickets:3}};
    writeFileSync(s.config,JSON.stringify(bootstrap));
    s.git('commit','-am','Bootstrap project');

    // One Claude Code process runs the whole window: it connects, then the owner types /clear (a new session ID) and the
    // new conversation tries the owner command the owner approved in the chat.
    const [connected,refused,statusAfterClear]=insideClaudeCode(s.state,[
      chat(before).command(['superagent','connect','--session','owner-chat','--json'],who),
      chat(cleared).command(['superagent','permissions',who,'--grant','start','--project','sample']),
      chat(cleared).command(['setup','status','sample','--json'])]);
    assert.equal(connected.status,0,connected.stderr);
    assert.equal(refused.status,1,refused.stdout);
    assert.match(refused.stderr,/connected superagent chat cannot act as owner/);
    assert.match(refused.stderr,/counts as the connected chat of chatter.*same .*process.*After \/clear.*owner runs it in their own terminal/s);
    assert.equal(statusAfterClear.status,0,statusAfterClear.stderr);
    const cleared_=JSON.parse(statusAfterClear.stdout).superagent;
    assert.equal(cleared_.agents[0].chatHere,true,'setup status agrees with the guard');
    assert.equal(cleared_.agents[0].chatMatch,'process');
    assert.equal(s.queue.superagents.get(who).startGrants,undefined);

    // The owner approves from their own terminal, outside the chat.
    await s.owner(['superagent','permissions',who,'--grant','start','--project','sample']);
    assert.equal(s.queue.superagents.get(who).startGrants[0].bootstrap,true);

    // The chat's first goal carries the Crucible-assigned setup ticket, which then declares the checks in the project file.
    const goal=s.store.createIntake('sample','Set up the project and use JSON.');
    const setupTicket={key:'gate-setup',gateSetup:true,outcome:'Set up project checks',acceptance:[],covers:[],dependencies:[]};
    s.store.updateIntake(goal.id,goal.revision,{plan:[setupTicket]});
    writeFileSync(s.config,JSON.stringify({...bootstrap,bootstrap:undefined,checks:[{name:'check',executable:process.execPath,args:['-v']}]}));
    s.git('commit','-am','Declare checks');
    const delivered=spawnSync('git',['rev-parse','HEAD'],{cwd:dirname(s.config),encoding:'utf8'}).stdout.trim();
    const registration=async()=>JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout).superagent.registration;
    // Until the setup ticket is delivered the declared checks are an unapproved change, and the fix names the dashboard.
    let status=await registration();
    assert.equal(status.status,'missing');
    assert.match(status.reason,/stale: checks.*re-approve with crucible superagent permissions \S+ --grant start --project 'sample'/s);
    // Its delivery settles the ticket; the grant holds without the owner leaving the chat.
    s.store.claimTicket({intake:goal.id,outcome:setupTicket.key,title:setupTicket.outcome,reason:'local',
      settlement:{outcome:'Delivered',commit:delivered,closed:true,at:new Date().toISOString()}});
    status=await registration();
    assert.equal(status.status,'done',JSON.stringify(status));
    // The carry-over covers only that change: any other checks change makes the grant stale again.
    writeFileSync(s.config,JSON.stringify({...bootstrap,bootstrap:undefined,checks:[{name:'check',executable:process.execPath,args:['--help']}]}));
    s.git('commit','-am','Change checks');
    assert.equal((await registration()).status,'missing');
  });
});

test('prod scenario: a start grant keeps same-PR follow-ups on the selected feature branch',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    writeFileSync(s.config,JSON.stringify({...JSON.parse(readFileSync(s.config,'utf8')),deliveryBranches:['feature/*']}));
    s.git('commit','-am','Approve feature branches');
    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    const branch=['--delivery-branch','feature/json'];
    s.replies.push({message:'Starting: Use JSON.',notes:'Use JSON.',brief,ready:true,start:true,ownerPending:false});
    await s.superagent(['intake',s.config,s.request,'--json',...branch]);
    await s.waitFor('the first Developer to start',()=>s.roles.length>0);
    const file=join(s.state,'follow-up.json');
    writeFileSync(file,JSON.stringify({...brief,outcome:'Keep JSON on the same branch.\n\n'+formatCaseBlock(cases)}));
    await s.superagent(['submit',s.config,file,...branch]);
    await s.waitFor('the follow-up Developer to start',()=>s.roles.length>1);
    const direct=await s.owner(['submit',s.config,file,...branch]);
    assert.equal(JSON.parse(direct.stdout).deliveryBranch,'feature/json');
    await s.waitFor('the owner follow-up to start',()=>s.roles.length>2);
    const intakes=s.store.intakes();
    assert.equal(intakes.length,3);
    for(const goal of intakes){
      assert.ok(goal.temporalAdmission?.runId);
      assert.equal(goal.temporalProject.target,'feature/json');
      assert.equal(goal.temporalProject.delivery.integration,'main');
      const manifest=JSON.parse(readFileSync(goal.temporalGoalManifest.path,'utf8'));
      assert.equal(manifest.project.target,'feature/json');
      assert.deepEqual(manifest.project.checks,s.store.project('sample').checks);
    }
    assert.equal(s.store.project('sample').target,'main');
    const view=await s.poll();
    assert.ok(intakes.every(({id})=>view.running.some(goal=>goal.id===id)));
  });
});

// Public #47: the owner's work is planned in Azure DevOps, but the project's crucible.json says tracker "none". A request for one
// existing work item could not name it, and nothing said the request would stay unlinked.
test('prod scenario: a request names an existing work item on a project with tracker none and the goal keeps and shows its link',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    writeFileSync(s.config,JSON.stringify({...JSON.parse(readFileSync(s.config,'utf8')),tracker:{type:'none'}}));
    s.git('commit','-am','Keep tickets local');
    s.git('remote','add','origin','https://dev.azure.com/acme/Shop/_git/sample');
    const status=JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout);
    assert.match(status.repository.tracker.reason,/remote supports azure-devops.*not linked.*--issue/s);

    // A bare id cannot be resolved without a tracker: refused before anything is retained.
    const bare=await s.run.async(['intake',s.config,s.request,'--json','--issue','123']);
    assert.notEqual(bare.status,0);
    assert.match(bare.stderr,/full https URL/);
    assert.equal(s.store.intakes().length,0);

    const item='https://dev.azure.com/acme/Shop/_workitems/edit/123';
    // Crucible first tries to read the item, as it does a GitHub issue (#933). Without a sign-in it cannot, and planning goes on with the link.
    s.replies.push(invocation=>{assert.ok(invocation.args.includes(item));return {unread:true};},
      {message:'Starting: Use JSON.',notes:'Use JSON.',brief,ready:true,start:true,ownerPending:false});
    const reply=JSON.parse((await s.owner(['intake',s.config,s.request,'--json','--issue',item])).stdout);
    assert.match(reply.trackerNotice,/external link.*no comments or state changes.*not linked/s);
    const [goal]=s.store.intakes();
    assert.deepEqual(goal.requestedIssue,{url:item});
    assert.deepEqual(goal.sources.map(({url,status})=>({url,status})),[{url:item,status:'unavailable'}]);
    assert.match(goal.messages[0].content,new RegExp('Existing work item named for this request: '+item.replaceAll('.','\\.')),'the Orchestrator plans with the named item');
    await s.waitFor('the Developer to start',()=>s.roles.length>0);
    const shown=s.goalOf(await s.poll(),goal.id);
    assert.deepEqual(shown?.tickets.map(({label,url,external})=>({label,url,external})),[{label:'#123',url:item,external:true}]);
    assert.deepEqual(s.store.tickets(goal.id).filter(ticket=>ticket.ticket),[],'a project without a tracker binds nothing');
  });
});

// Owner report (#869): the first Developer of "Set up project checks" left files outside its commit. The Factory sent the
// attempt back before any review, and the dashboard showed round 1 as a bare Developer step: no duration, no reason, and
// no sign why the Verifier never ran.
test('prod scenario: an attempt sent back before review shows how long it ran and why it went to repair',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const startedAt=new Date(Date.now()-5*60_000).toISOString();
    s.deliver.push(invocation=>{
      // The worker's own receipts, as a real Developer run leaves them, and a file the Developer never committed.
      writeFileSync(join(invocation.directory,'started.json'),JSON.stringify({id:invocation.id,startedAt}));
      writeFileSync(join(invocation.directory,'stdout.log'),JSON.stringify({message:'Configured the project checks.'}));
      writeFileSync(join(invocation.cwd,'checks.log'),'local output');
      writeFileSync(join(invocation.directory,'result.json'),JSON.stringify({id:invocation.id,completedAt:new Date().toISOString(),exitCode:0}));
      return {state:'completed',directory:invocation.directory,exitCode:0};
    });
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [plan]=s.store.intakes();
    await s.owner(['delegate',plan.id,String(s.store.intake(plan.id).revision)]);
    await s.waitFor('the repair Developer to start',()=>s.roles.length>1);
    const ticket=await s.waitFor('the dashboard to show the repair',async()=>{
      const goal=s.goalOf(await s.poll(),plan.id),item=goal?.outcomes[0];
      return item?.pipeline.some(step=>step.name==='Repair 1'&&step.state==='current')?item:undefined;
    });
    const first=ticket.pipeline.find(step=>step.name==='Developer');
    assert.equal(first.state,'failed',JSON.stringify(ticket.pipeline));
    assert.match(first.note,/^sent back before review: Commit these files or add them to \.gitignore/);
    assert.match(first.findings[0],/checks\.log/);
    assert.ok(Date.parse(first.end)-Date.parse(first.at)>=4*60_000,JSON.stringify(first));
    assert.ok(!ticket.pipeline.some(step=>step.name==='Verifier'&&step.state!=='todo'),'no review ran');
    assert.deepEqual(ticket.repairKinds,{verifier:0,check:0,merge:0,submission:1});
  });
});

// #870, as the owner hit it: a goal with work in flight blocked the update, so the owner cancelled a 26-ticket plan.
// Update now lists every open workflow of the goal, replays each history on the new release's workflow code, stops
// the worker and starts the new one; the goal continues there and the role that was running starts again.
test('prod scenario: update keeps a running goal: its workflows replay on the release and continue on the new worker',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const reader=await temporalReader();
  t.after(()=>reader.close());
  const root=fileURLToPath(new URL('../../',import.meta.url));
  let request,current,open;
  await s.worker.runUntil(async()=>{
    let route;
    ({request,route,current}=await grantedRequest(s));
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(route,'proceed');
    await assertDelivering(s,request,current);
    open=await openWorkflows([s.state],reader);
    const goal=current().temporalAdmission;
    assert.ok(open.some(workflow=>workflow.workflowId===goal.workflowId&&workflow.runId===goal.runId),JSON.stringify(open));
    assert.ok(open.some(workflow=>workflow.workflowId!==goal.workflowId),'the ticket\'s child workflow is listed too');
    const histories=await Promise.all(open.map(async workflow=>({workflow,json:await reader.history(workflow)})));
    assert.deepEqual(replayOnRelease(root,histories).filter(result=>result.error),[],'the same code replays every history');

    // A release whose workflow code cannot replay these histories keeps the goal where it is.
    const changed=mkdtempSync(join(tmpdir(),'hf-carry-over-release-'));
    // Remove the link itself before the directory, so cleanup never reaches the repository's node_modules.
    t.after(()=>{try{unlinkSync(join(changed,'node_modules'));}catch{}rmSync(changed,{recursive:true,force:true});});
    mkdirSync(join(changed,'scripts'));
    mkdirSync(join(changed,'src','temporal'),{recursive:true});
    copyFileSync(join(root,'scripts','replay-history.mjs'),join(changed,'scripts','replay-history.mjs'));
    symlinkSync(join(root,'node_modules'),join(changed,'node_modules'),'junction');
    writeFileSync(join(changed,'src','temporal','workflows.ts'),
      [...new Set(open.map(workflow=>workflow.workflowType))].map(type=>`export async function ${type}(){}`).join('\n'));
    const refused=replayOnRelease(changed,histories);
    assert.equal(refused.length,open.length);
    assert.ok(refused.every(result=>/determinism/i.test(result.error??'')),JSON.stringify(refused));
  });
  // The old worker has stopped, as activation stops it; the new release's worker takes the goal over.
  const before=s.roles.length;
  const next=await s.newWorker();
  await next.runUntil(async()=>{
    try{
      await s.waitFor('the running role to start again on the new worker',()=>s.roles.length>before,120_000);
      const goal=current().temporalAdmission;
      const execution=await s.client.getHandle(goal.workflowId,goal.runId).describe();
      assert.equal(execution.status.name,'RUNNING','the goal keeps running on the new worker');
      assert.equal(s.store.intakes().filter(intake=>intake.temporalAdmission).length,1,'no goal was cancelled or resubmitted');
    }finally{
      for(const intake of s.store.intakes()){
        const admission=intake.temporalAdmission;
        if(admission?.runId)await s.client.getHandle(admission.workflowId,admission.runId).terminate('Scenario finished').catch(()=>{});
      }
      await s.poll().catch(error=>console.error('Final dashboard poll failed:',error));
    }
  });
});

// Public #51: update 1.4.1-canary.20261214 -> 1.4.1-canary.20261214.2 printed "No release notes for this version range." and
// doctor then reported the worker the update stopped as "exited with code 1, cause unknown". Both are replayed on a real
// Git history of two canaries and the worker log the activator writes. (The 6-minute silence is covered by test/update-progress.test.ts:
// the progress lines come from a worker thread while a blocking npm ci runs, which this suite cannot observe without npm and a registry.)
test('prod scenario: after a canary update whatsnew lists the new changes and doctor does not call the update\'s worker stop unknown',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-prod-update-state-')),repo=mkdtempSync(join(tmpdir(),'hf-prod-update-repo-'));
  t.after(()=>{rmSync(state,{recursive:true,force:true});rmSync(repo,{recursive:true,force:true});});
  const git=(...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:repo,encoding:'utf8'}).trim();
  git('init','-q');
  mkdirSync(join(repo,'docs','changes'),{recursive:true});
  writeFileSync(join(repo,'CHANGELOG.md'),'# Changelog\n\n## 1.4.1\n');
  writeFileSync(join(repo,'docs','changes','old.md'),'- A change both canaries share.\n');
  git('add','.');git('commit','-q','-m','canary 20261214');
  const first=git('rev-parse','HEAD');
  writeFileSync(join(repo,'docs','changes','pub51-new.md'),'- A change only the second canary has.\n');
  git('add','.');git('commit','-q','-m','canary 20261214.2');
  const second=git('rev-parse','HEAD');
  const at=new Date('2026-12-15T07:40:00Z');
  recordRelease(state,{version:'1.4.1-canary.20261214',channel:'canary',commit:first,now:()=>at,changes:()=>[],print:()=>{}});
  recordRelease(state,{version:'1.4.1-canary.20261214.2',channel:'canary',updatedFrom:'1.4.1-canary.20261214',commit:second,now:()=>new Date(at.getTime()+360_000),changes:()=>[],print:()=>{}});
  const release=activeRelease(state,state);
  assert.equal(release.version,'1.4.1-canary.20261214.2');
  const sections=parseChangelog(readFileSync(join(repo,'CHANGELOG.md'),'utf8'));
  const notes=withFragmentNotes(releaseNotes(sections,release.version,precedingVersion(state,release)),
    fragmentNotes(args=>{try{return execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim();}catch{return undefined;}},precedingCommit(state,release),release.commit,release.version));
  const text=formatWhatsNew(notes);
  assert.doesNotMatch(text,/^No release notes/);
  assert.match(text,/A change only the second canary has\./);
  assert.doesNotMatch(text,/A change both canaries share/);

  // The activator records the stop it asks for; the OS then reports the forced stop as exit code 1.
  workerLogger(state)('start',{pid:5151,identity:'91',terminal:'worker'});
  workerLogger(state)('stop-request',{pid:5151,identity:'91',reason:'activation',detail:'Stopped by crucible update to '+release.version+'.'});
  await recordSupervisedWorkerExit(state,'worker',5151,'91',1,undefined,'',360_000);
  assert.equal(lastWorkerExit(workerEvents(state),{includeClean:false}),undefined,'doctor reports no failed worker exit');
  assert.match(lastWorkerExit(workerEvents(state)),/activation — Stopped by crucible update to 1\.4\.1-canary\.20261214\.2/);
});

// Public #43: an identity installed without --project listens across every project, and the owner narrows it in place.
test('prod scenario: the owner narrows an installed superagent to one project without reinstalling it',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const hold=(key,goal,project)=>s.queue.observe({time:new Date().toISOString(),complete:true,active:[goal],uncertain:[],candidates:[{
      key,stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
      event:{kind:'needs-owner',project,goal,ticket:'#42',reason:'A ticket needs an owner decision.'}}]});
    const refused=async(args,as)=>{const result=await s.run.async(args,as);assert.notEqual(result.status,0,args.join(' '));return result.stderr;};
    const before=s.queue.superagents.credential(s.name),permissions=s.queue.superagents.get(s.name).permissions;
    hold('other','g-other','unrelated');
    // The connected chat already took another project's hold it must not answer.
    const other=s.queue.superagents.snapshot().events.find(item=>item.event.goal==='g-other').event.id;
    await s.superagent(['superagent','claim',other]);

    // Every in-place route the owner tried named only `superagent remove`; each now names the scope command.
    assert.match(await refused(['watch','unregister','--name',s.name]),/crucible superagent scope/);
    assert.match(await refused(['watch','register','--name',s.name,'--project','sample','--events','needs-owner','--wake','wait']),
      /crucible superagent scope lookout/);
    // The connected chat acts through its identity and cannot change the scope, even delegated nothing.
    assert.match(await refused(['superagent','scope',s.name,'--project','sample'],s.name),/permission/i);
    assert.equal(s.queue.list().find(item=>item.name===s.name).project,undefined);

    const result=JSON.parse((await s.owner(['superagent','scope',s.name,'--project','sample','--json'])).stdout);
    assert.deepEqual([result.project,result.goal],['sample',null]);
    // The narrowing releases that claim, and the identity can no longer take the other project's hold.
    assert.equal(s.queue.superagents.event(other).work?.claim_name??null,null);
    assert.match(await refused(['superagent','claim',other],s.name),/outside this superagent’s scope/);
    const listed=JSON.parse((await s.owner(['watch','list'])).stdout).find(item=>item.name===s.name);
    assert.equal(listed.project,'sample');

    // Token, grants and history stay: the same credential still authenticates, and the log records the change.
    const after=s.queue.superagents.credential(s.name);
    assert.deepEqual([after.credential,after.token_hash],[before.credential,before.token_hash]);
    assert.deepEqual(s.queue.superagents.get(s.name).permissions,permissions);
    await s.superagent(['superagent','heartbeat','--json']);
    assert.ok(s.queue.superagents.snapshot().log.some(entry=>entry.action==='change scope'&&entry.reason===s.name));

    // Only the chosen project's hold reaches the identity afterwards.
    hold('mine','g-mine','sample');
    const delivered=(await s.superagent(['watch','wait','--name',s.name,'--timeout','5'])).stdout;
    assert.match(delivered,/g-mine/);
    assert.doesNotMatch(delivered,/g-other/);
    // Widening again is also in place.
    await s.owner(['superagent','scope',s.name,'--all-projects']);
    assert.equal(s.queue.list().find(item=>item.name===s.name).project,undefined);
  });
});

// Public #44: in PowerShell the owner ran `crucible watch register --name my-sa --project my-project --events a,b,c,... --wake wait`.
// PowerShell turns the unquoted list into an array, and npm's crucible.ps1 shim hands it to Node as one space-joined argument
// (or as separate arguments). Crucible rejected every event name as invalid. Windows CI runs this scenario too; on Linux it passes
// the arguments exactly as the shim delivers them, since Linux has no PowerShell shim.
test('prod scenario: a comma list pasted into PowerShell registers the watcher and grants the permissions',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const reported='needs-owner,stalled,banner,goal-ended,idle,escalation,scheduled,hold-resolved'.split(',');
    // `--events needs-owner,stalled,...` as the shim forwards it, and the same list as separate arguments.
    await s.owner(['watch','register','--name','my-sa','--project','sample','--events',reported.join(' '),'--wake','wait']);
    await s.owner(['watch','register','--name','my-sb','--project','sample','--events',...reported,'--wake','wait']);
    const listed=JSON.parse((await s.owner(['watch','list'])).stdout);
    for(const name of ['my-sa','my-sb'])
      assert.deepEqual(listed.find(item=>item.name===name)?.events,reported,name);
    // The superagent permissions follow the same forms and keep the identity name as the operand.
    await s.owner(['superagent','permissions',s.name,'--grant','pause','resume','cancel','--json']);
    await s.owner(['superagent','permissions',s.name,'--revoke','pause cancel','--json']);
    const permissions=s.queue.superagents.get(s.name).permissions;
    assert.ok(permissions.includes('resume')&&!permissions.includes('pause')&&!permissions.includes('cancel'),permissions.join());
    // A wrong name is named in the error the owner sees, not the whole list.
    const refused=await s.run.async(['watch','register','--name','my-sc','--project','sample','--events','needs-owner stalled bogus','--wake','wait']);
    assert.notEqual(refused.status,0);
    assert.match(refused.stderr,/Unknown watcher event "bogus"\./,refused.stderr);
  });
});
