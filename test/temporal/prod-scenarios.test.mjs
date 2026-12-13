import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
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
import {loadProject} from '../../src/project.ts';
import {FactoryStore} from '../../src/store.ts';
import {hashSuperagentToken,superagentDefaults} from '../../src/superagent-queue.ts';
import {watchObservation} from '../../src/watch-events.ts';
import {openWorkflows,replayOnRelease,temporalReader} from '../../src/update-carry-over.ts';
import {cliDouble,fixture,fixtureGit} from '../superagent-fixture.ts';
import {factoryWorkflows,service} from './service.mjs';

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
    activities:{...activities,executeInvocation,acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{}}};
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
  const waitFor=async(label,check,timeoutMs=60_000)=>{
    const deadline=Date.now()+timeoutMs;
    for(;;){
      const value=await check();
      if(value)return value;
      if(Date.now()>deadline)assert.fail('Timed out waiting for '+label);
      await delay(250);
    }
  };
  const goalOf=(view,id)=>[...view.needsYou,...view.running,...view.drafts,...view.history].find(goal=>goal.id===id);
  return {state,store,queue,git,run,client:new Client({connection:server.connection,namespace:server.namespace}).workflow,worker,config,request,name,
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
