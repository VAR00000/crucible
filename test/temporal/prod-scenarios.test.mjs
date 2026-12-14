import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {ApplicationFailure,Context} from '@temporalio/activity';
import {Client} from '@temporalio/client';
import * as activities from '../../src/temporal/activities.mjs';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {connectTemporalWorker} from '../../src/temporal/worker-connection.mjs';
import {formatCaseBlock} from '../../src/closed-cases.ts';
import {DashboardData} from '../../src/dashboard-data.ts';
import {dashboardStartRequest,withSuperagentDashboard} from '../../src/dashboard-superagent.ts';
import {loadProject} from '../../src/project.ts';
import {FactoryStore} from '../../src/store.ts';
import {hashSuperagentToken,superagentDefaults} from '../../src/superagent-queue.ts';
import {watchObservation} from '../../src/watch-events.ts';
import {openWorkflows,replayOnRelease,temporalReader} from '../../src/update-carry-over.ts';
import {suppliedAssignment} from '../../src/invariant-verdict.ts';
import {readInvocationInput} from '../../src/invocation-input.ts';
import {cliDouble,fixture,fixtureGit,insideClaudeCode} from '../superagent-fixture.ts';
import {dashboardSuperagentStartGrant} from '../../src/dashboard-superagent.ts';
import {removeSuperagent} from '../../src/superagent-install.ts';
import {acquireFixtureGoalSlot,factoryWorkflows,service} from './service.mjs';
import {decisionKey,findDecision,startRoute} from '../../tools/dashboard/superagent-view.js';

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

const src=name=>JSON.stringify(new URL('../../src/'+name,import.meta.url).href);
const cases=[{id:'json',text:'The response is JSON.'}];
const brief={outcome:'Use JSON.\n\n'+formatCaseBlock(cases),acceptance:[cases[0].text],dependencies:[]};
const routeQuestion='Suggested route: none (direct ticket). Reply proceed, skip, or name another route.';
const goAsk='Plan settled; waiting for your go. Reply "start" to start it.';

async function scenario(t){
  // Close everything before the fixture removes its directory: open handles block that removal on Windows.
  const closers=[];
  t.after(async()=>{for(const close of closers.reverse())await close();});
  const {state,queue}=fixture(t),{repo,git}=fixtureGit(state);
  // The worker runs in this process with the state its production launcher sets: check checkouts go under <state>/c, not
  // under the nested artifact paths, which pass the Windows path limit.
  const factoryState=process.env.HERDR_TEMPORAL_FACTORY_STATE;
  process.env.HERDR_TEMPORAL_FACTORY_STATE=state;
  closers.push(()=>{if(factoryState===undefined)delete process.env.HERDR_TEMPORAL_FACTORY_STATE;else process.env.HERDR_TEMPORAL_FACTORY_STATE=factoryState;});
  // The Temporal service keeps its files outside the state directory, in the harness's scratch space.
  const server=await service(mkdtempSync(join(tmpdir(),'hf-prod-scenario-temporal-')));
  closers.push(()=>server.close());
  const connection=await connectTemporalWorker(server.address);
  closers.push(()=>connection.close());
  const taskQueue='prod-scenario-'+randomUUID(),binding={address:server.address,namespace:server.namespace,taskQueue};
  const config=join(repo,'crucible.json'),request=join(state,'request.txt');
  // Up to three Developers wait for teardown. Auto capacity on a small runner would queue a follow-up forever.
  writeFileSync(config,JSON.stringify({id:'sample',repo:'.',target:'main',parallelism:{maxParallelTickets:3},
    checks:[{name:'check',executable:process.execPath,args:['-v']}]}));
  git('add','crucible.json');
  git('commit','-m','Configure Crucible');
  writeFileSync(request,'Use JSON.');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  closers.push(()=>store.close());
  const project=loadProject(config);
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(project.repo,taskQueue),[]);
  assert.deepEqual(store.selectTemporalRoute(project.repo,taskQueue),[]);
  const token='sa_'+randomBytes(32).toString('base64url'),name='lookout';
  // The short leases in the queue unit tests can expire while a real CLI process starts under coverage.
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...superagentDefaults});
  // The CLI runs as installed.
  const run=cliDouble(state,{
    './backend-model-inspection.ts':`export async function inspectBackendModels(){ throw Error('Unexpected provider probe'); }`,
    // The CLI starts no worker of its own: planning turns and delivery go to this test's worker.
    ...Object.fromEntries(['temporal/console-turn.mjs','temporal/delegate-intake.mjs'].map(parent=>[parent+'|./worker-startup.mjs',`
      export * from ${src('temporal/worker-startup.mjs')};
      export async function ensureTemporalWorker(){ return ${JSON.stringify(binding)}; }`])),
  },token,state,{HERDR_TEMPORAL_ADDRESS:server.address,HERDR_TEMPORAL_NAMESPACE:server.namespace});

  // Scripted Orchestrator replies, one per planning turn; delivery roles wait until the scenario ends.
  const replies=[],prompts=[],roles=[],deliver=[];
  const executeInvocation=async invocation=>{
    const context=Context.current();
    mkdirSync(invocation.directory,{recursive:true});
    // Planning turns run in <state>/invocations/<id>; delivery roles run under the goal's artifacts.
    if(basename(dirname(invocation.directory))==='invocations'){
      const reply=replies.shift();
      if(!reply)throw ApplicationFailure.nonRetryable('No scripted planning reply is left');
      prompts.push(invocation.stdin??'');
      writeFileSync(join(invocation.directory,'stdout.log'),JSON.stringify(reply));
      return {state:'completed',directory:invocation.directory,exitCode:0};
    }
    roles.push(invocation);
    // The worker keeps each role's input beside its receipts, where the dashboard reads repair evidence.
    if(invocation.stdin!==undefined)writeFileSync(join(invocation.directory,'stdin.txt'),invocation.stdin);
    // A scenario can finish a delivery role itself; the others wait until the scenario ends.
    const finished=deliver.shift()?.(invocation);
    if(finished)return finished;
    while(!context.cancellationSignal.aborted){
      context.heartbeat({invocation:invocation.id,directory:invocation.directory});
      await delay(500,undefined,{signal:context.cancellationSignal}).catch(()=>{});
    }
    throw context.cancellationSignal.reason??Error('Cancelled');
  };
  const workerOptions={connection,namespace:server.namespace,taskQueue,...await factoryWorkflows(),
    // Goals take the real admission on a calm machine: the shared host's load would hold every goal after the first.
    activities:{...activities,executeInvocation,acquireGoalSlot:acquireFixtureGoalSlot,acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{}}};
  const worker=await createFactoryWorker(workerOptions);

  const data=new DashboardData(state,'http://127.0.0.1/');
  closers.push(()=>data.close());
  /** One dashboard poll: the owner's view, and the watcher events the superagent reads. */
  const poll=async()=>{
    const view=await data.refresh();
    queue.observe(watchObservation(view));
    return view;
  };
  const ok=async(promise,label)=>{
    const result=await promise;
    assert.equal(result.status,0,`${label}\n${result.stdout}\n${result.stderr}`);
    return result;
  };
  const owner=args=>ok(run.async(args),'owner: crucible '+args.join(' '));
  const superagent=args=>ok(run.async(args,name),'superagent: crucible '+args.join(' '));
  const planningEvent=goal=>queue.superagents.snapshot().events
    .filter(item=>item.event.kind==='needs-owner'&&item.event.goal===goal&&item.status!=='handled').at(-1)?.event.id;
  const decide=async(event,decision)=>{
    const file=join(state,randomUUID()+'.json');
    writeFileSync(file,JSON.stringify({decision,reason:'The person asked for it in the chat.'}));
    return superagent(['superagent','answer',event,file,'--json']);
  };
  // A timeout names the last machine admission decision for the project, which can queue a goal.
  const admissionNote=()=>{try{return '\nadmission: '+readFileSync(join(state,'parallelism','sample.json'),'utf8');}catch{return '';}};
  const waitFor=async(label,check,timeoutMs=60_000)=>{
    const deadline=Date.now()+timeoutMs;
    for(;;){
      const value=await check();
      if(value)return value;
      if(Date.now()>deadline)assert.fail('Timed out waiting for '+label+admissionNote());
      await delay(250);
    }
  };
  const goalOf=(view,id)=>[...view.needsYou,...view.running,...view.drafts,...view.history].find(goal=>goal.id===id);
  return {state,store,queue,git,run,token,client:new Client({connection:server.connection,namespace:server.namespace}).workflow,worker,config,request,name,
    /** Another worker on the same task queue, as the activated release starts after an update. */
    newWorker:()=>createFactoryWorker(workerOptions),
    replies,prompts,roles,deliver,poll,owner,superagent,planningEvent,decide,waitFor,goalOf};
}

/** Runs the scenario with the worker polling, then stops every goal it started, so the worker shuts down cleanly. */
async function withWorker(s,work){
  await s.worker.runUntil(async()=>{
    try{await work();}
    finally{
      for(const intake of s.store.intakes()){
        const admission=intake.temporalAdmission;
        if(admission?.runId)await s.client.getHandle(admission.workflowId,admission.runId).terminate('Scenario finished').catch(()=>{});
      }
      // The dashboard records the ended runs, as it does in production. A poll error must not hide the scenario's own failure.
      await s.poll().catch(error=>console.error('Final dashboard poll failed:',error));
    }
  });
}

/** The superagent, holding a start grant, opens a request and answers the Orchestrator's route question in the chat. */
async function grantedRequest(s){
  await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
  const setup=JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout);
  assert.equal(setup.superagent.registration.status,'done',JSON.stringify(setup.superagent));
  s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
  await s.superagent(['intake',s.config,s.request,'--json']);
  const [request]=s.store.intakes();
  const view=await s.poll();
  assert.equal(s.goalOf(view,request.id)?.question,routeQuestion);
  const route=s.planningEvent(request.id);
  assert.ok(route,'the route question reaches the superagent');
  await s.superagent(['superagent','claim',route]);
  return {request,route,current:()=>s.store.intakes().filter(item=>item.id===request.id||item.continuationOf===request.id).at(-1)};
}

/** Delivery runs, the owner's dashboard shows it running with nothing to answer, and every planning event is settled. */
async function assertDelivering(s,request,current){
  const started=await s.waitFor('the delivery workflow to start',()=>current().temporalAdmission?.runId?current():undefined,30_000)
    .catch(error=>{
      const intake=current();
      assert.fail(`${error.message}: ready=${intake.ready} start=${intake.start} admission=${JSON.stringify(intake.temporalAdmission)} `+
        `failure=${intake.deliveryStartFailure} last=${JSON.stringify(intake.messages.at(-1))}`);
    });
  await s.waitFor('the Developer to start',()=>s.roles.length>0);
  const view=await s.waitFor('the dashboard to show the goal running',async()=>{
    const polled=await s.poll();
    return polled.running.some(goal=>goal.id===started.id)?polled:undefined;
  });
  assert.ok(!view.needsYou.some(goal=>goal.id===started.id||goal.id===request.id),
    JSON.stringify(view.needsYou.map(goal=>[goal.id,goal.step,goal.question])));
  assert.equal(s.goalOf(view,started.id)?.openPlanningQuestion,undefined);
  assert.equal(s.planningEvent(request.id),undefined,'the route question event is handled');
  assert.equal(s.planningEvent(started.id),undefined,'the plan event is handled');
}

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
test('prod scenario: goals of two projects each carry their project name for the dashboard grids',{timeout:300_000},async t=>{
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
    assert.deepEqual(goals.map(goal=>[goal?.project,goal?.projectName]).sort(),[['sample','repo'],['second','second-repo']]);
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
  const {WatchDelivery}=await import('../../src/watch-delivery.ts');
  const {chatUnreachableLine}=await import('../../src/watch-events.ts');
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
    assert.ok(lines[0].includes(`crucible superagent connect --session "<current name>" --as ${chat}`));
    // The dashboard poll (with the queue's chat warning, as the watcher adds it) raises exactly one banner for it.
    const view=await s.poll();
    s.queue.observe(watchObservation({...view,banners:[...view.banners,...lines]}));
    s.queue.observe(watchObservation({...view,banners:[...view.banners,...lines]}));
    const banners=s.queue.superagents.snapshot().events.map(item=>item.event)
      .filter(event=>event.kind==='banner'&&event.warningKey==='chat-unreachable:'+chat);
    assert.equal(banners.length,1);
    assert.match(banners[0].detail,/crucible superagent connect --session "<current name>" --as chatty/);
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
    assert.match(refused.stderr,/counts as the connected chat of chatter.*same .*process.*After \/clear.*dashboard Superagent page/s);
    assert.equal(statusAfterClear.status,0,statusAfterClear.stderr);
    const cleared_=JSON.parse(statusAfterClear.stdout).superagent;
    assert.equal(cleared_.agents[0].chatHere,true,'setup status agrees with the guard');
    assert.equal(cleared_.agents[0].chatMatch,'process');
    assert.equal(s.queue.superagents.get(who).startGrants,undefined);

    // The owner approves on the dashboard, with no terminal: the same action as the Superagent page's button.
    const granted=await dashboardSuperagentStartGrant(s.state,{kind:'superagent-start-grant',name:who,project:'sample'});
    assert.equal(granted.ok,true,granted.message);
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
    assert.match(status.reason,/stale: checks.*Superagent page.*--grant start --project 'sample'/s);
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
    s.replies.push({message:'Starting: Use JSON.',notes:'Use JSON.',brief,ready:true,start:true,ownerPending:false});
    const reply=JSON.parse((await s.owner(['intake',s.config,s.request,'--json','--issue',item])).stdout);
    assert.match(reply.trackerNotice,/external link.*no comments or state changes.*not linked/s);
    const [goal]=s.store.intakes();
    assert.deepEqual(goal.requestedIssue,{url:item});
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
    // Widening again is also in place, and the owner dashboard action does the same.
    await s.owner(['superagent','scope',s.name,'--all-projects']);
    assert.equal(s.queue.list().find(item=>item.name===s.name).project,undefined);
    const {dashboardSuperagentAction}=await import('../../src/dashboard-superagent.ts');
    assert.equal(dashboardSuperagentAction(s.state,{kind:'superagent-scope',name:s.name,project:'sample'}).ok,true);
    assert.equal(s.queue.list().find(item=>item.name===s.name).project,'sample');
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

// Public #45, third fault, as the owner saw it: a ticket held for a re-check, the superagent's brief said a ruling was accepted,
// and answering with one was refused ("Choose an offered answer for this ticket."). A goal ticket takes no free-form ruling from a
// scoped superagent, so the brief no longer offers one and the answer command refuses it before recording anything. The identity
// in the report also held owner authority over the project: under it the ruling applies as the owner's. The first two
// faults (the final review's empty checks list, and the unusable verdicts that followed) need a delivered setup ticket, which
// this Linux scenario host cannot confirm; test/final-review.test.ts covers them against the real preparation activity.
test('prod scenario: a ticket held for a re-check takes a ruling only from the owner or delegated owner authority',{timeout:600_000},async t=>{
  const s=await scenario(t);
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  // The project's check cannot reach its port, which the Runner reports as an environment problem: the ticket waits for a re-check.
  writeFileSync(s.config,JSON.stringify({id:'sample',repo:'.',target:'main',parallelism:{maxParallelTickets:3},
    checks:[{name:'check',executable:process.execPath,args:['-e','console.error("Error: port 8080 is already in use");process.exit(1)']}]}));
  git(dirname(s.config),'add','crucible.json');
  git(dirname(s.config),'commit','-m','Use a check that needs a busy port');
  s.store.registerProject(loadProject(s.config));
  const respond=invocation=>{
    const role=invocation.agent?.role;
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
    // The worker keeps the invocation beside its receipts, where delivery reads it back.
    write('invocation.json',invocation);
    if(role==='developer'){
      writeFileSync(join(invocation.cwd,'feature.txt'),'feature');
      git(invocation.cwd,'add','-A');
      git(invocation.cwd,'commit','-m','Add the feature');
      write('stdout.log',{message:'Done.'});
    }else if(role==='verifier'){
      const task=suppliedAssignment(readInvocationInput(invocation));
      write('stdout.log',{candidate:git(invocation.cwd,'rev-parse','HEAD'),pass:true,findings:[],evidence:['Observed the change'],
        criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))});
    }else return activities.executeInvocation(invocation);
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  for(let n=0;n<6;n++)s.deliver.push(respond);
  await withWorker(s,async()=>{
    await s.owner(['superagent','permissions',s.name,'--grant','answer','--project','sample']);
    await s.owner(['superagent','permissions',s.name,'--grant','recheck','--project','sample']);
    await s.owner(['superagent','permissions',s.name,'--grant','amend','--project','sample']);
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [plan]=s.store.intakes();
    await s.owner(['delegate',plan.id,String(s.store.intake(plan.id).revision)]);
    const held=await s.waitFor('the ticket to wait for a re-check',async()=>{
      const view=await s.poll();
      return s.goalOf(view,plan.id)?.outcomes.find(item=>item.needsOwner==='recheck');
    },240_000).catch(async error=>assert.fail(error.message+'\n'+JSON.stringify(s.goalOf(await s.poll(),plan.id)?.outcomes.map(item=>[item.key,item.state,item.step,item.reason,
      item.pipeline.map(step=>[step.name,step.state,step.note])]))));
    assert.equal(held.rulingRefused,true,'the hold takes only its offered answers');
    const event=await s.waitFor('the hold reaches the superagent',()=>s.planningEvent(plan.id)??
      s.queue.superagents.snapshot().events.find(item=>item.event.kind==='needs-owner'&&item.event.goal===plan.id&&item.status!=='handled')?.event.id);
    await s.superagent(['superagent','claim',event]);
    const read=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
    assert.equal(read.rulingRefused,true);
    assert.match(read.ruling,/offers no answer and takes no ruling from a superagent/);
    assert.ok(!read.commands.some(command=>command.startsWith('crucible superagent answer ')),JSON.stringify(read.commands));
    assert.ok(read.commands.some(command=>command.startsWith('crucible superagent recheck ')),JSON.stringify(read.commands));
    // A stale ruling is refused with the hold's own sentence, and nothing is recorded for it.
    const file=join(s.state,'ruling.json');
    writeFileSync(file,JSON.stringify({decision:'The check tool is optional.',reason:'The person asked for it in the chat.'}));
    const refused=await s.run.async(['superagent','answer',event,file,'--json'],s.name);
    assert.equal(refused.status,1,refused.stdout);
    assert.match(refused.stderr,/Choose an offered answer for this ticket\./);
    assert.match(read.ruling,/crucible notify escalate/);
    // The owner delegates owner authority over the project, as in the report: the same ruling now applies as the owner's.
    await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
    const delegated=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
    assert.equal(delegated.rulingRefused,false);
    assert.match(delegated.ruling,/owner authority/);
    const applied=await s.run.async(['superagent','answer',event,file,'--json'],s.name);
    assert.equal(applied.status,0,applied.stderr);
    assert.ok(s.queue.superagents.snapshot().log.some(entry=>entry.action==='superagent answer'&&entry.event===event&&entry.authority==='owner'),
      'the audit names the delegated owner authority');
  });
});

// Public #41, as the owner asked for it: Start work on a project whose connected superagent holds the start grant goes to
// the superagent, which starts the goal under its grant and links it back. The goal's "Superagent decision" link then
// opens that decision on the Superagent page, and keeps opening it as the action log grows.
test('prod scenario: Start work goes through the connected superagent, its goal links back, and its decision link opens the decision',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    s.queue.connectSuperagentChat({name:s.name},'chat-session');
    // What the dashboard serves: the snapshot the composer routes by, and goals decorated with superagent attribution.
    const dashboard=async()=>{
      const view=await s.poll();
      const ids=[...view.running,...view.needsYou,...view.drafts,...view.history].map(goal=>goal.id);
      const superagent=s.queue.superagents.snapshot(Date.now(),ids);
      return {view:withSuperagentDashboard(view,superagent),superagent};
    };
    assert.deepEqual(startRoute((await dashboard()).superagent,'sample'),{superagent:s.name},'the composer sends to the superagent');
    const sent=await dashboardStartRequest(s.state,{kind:'start-request',project:'sample',name:s.name,text:'Use JSON.'});
    assert.equal(sent.ok,true,sent.message);
    assert.deepEqual(s.store.intakes(),[],'no owner intake is created');
    const request=s.queue.superagents.snapshot().events.find(item=>item.event.kind==='start-request')?.event;
    assert.ok(request,'the request reaches the superagent');

    // The superagent follows its brief: claim, start the goal under its grant, complete with the intake it started.
    await s.superagent(['superagent','claim',request.id]);
    const read=JSON.parse((await s.superagent(['superagent','brief',request.id,'--json'])).stdout);
    assert.ok(read.commands.some(command=>command.includes(`superagent complete ${request.id} --intake <intake-id>`)),JSON.stringify(read.commands));
    writeFileSync(s.request,request.startRequest.text);
    s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
    await s.superagent(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    assert.equal(goal.superagent?.name,s.name,'the goal is the superagent\'s, so its holds go to the superagent');
    await s.superagent(['superagent','complete',request.id,'--intake',goal.id,'--reason','Started the goal.']);
    let {view}=await dashboard();
    assert.deepEqual(s.goalOf(view,goal.id)?.startRequest,{superagent:s.name,event:request.id});

    // The superagent answers the route question; the goal shows its decision, linked by a key that outlives the log.
    const route=s.planningEvent(goal.id);
    assert.ok(route,'the route question reaches the superagent');
    await s.superagent(['superagent','claim',route]);
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(route,'proceed');
    const answered=await s.waitFor('the goal to show the superagent decision',async()=>{
      const polled=(await dashboard()).view;
      return [...polled.running,...polled.needsYou,...polled.drafts,...polled.history].find(item=>item.superagentAnswer?.event===route);
    });
    const key=decisionKey(answered.superagentAnswer);
    const opened=()=>{
      const {log,answers}=s.queue.superagents.snapshot(Date.now(),[goal.id]);
      return findDecision([...log,...answers],key);
    };
    assert.equal(opened()?.id,answered.superagentAnswer.id,'/superagent?decision=<key> selects the decision');
    for(let index=0;index<40;index++)s.queue.superagents.record({superagent:s.name,action:'note',result:'ok',reason:'Filler '+index});
    assert.equal(opened()?.id,answered.superagentAnswer.id,'the link still opens the same decision after the log grows');
    assert.equal(opened()?.goal,answered.superagentAnswer.goal);
  });
});
