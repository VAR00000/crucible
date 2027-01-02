import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {ApplicationFailure,Context} from '@temporalio/activity';
import {Client} from '@temporalio/client';
import * as activities from '../../src/temporal/activities.mjs';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {connectTemporalWorker} from '../../src/temporal/worker-connection.mjs';
import {formatCaseBlock} from '../../src/checks/closed-cases.ts';
import {reviewedCandidate} from '../../src/checks/invariant-verdict.ts';
import {DashboardData} from '../../src/dashboard/dashboard-data.ts';
import {loadProject} from '../../src/project/project.ts';
import {FactoryStore} from '../../src/store.ts';
import {hashSuperagentToken,superagentDefaults} from '../../src/superagent/superagent-queue.ts';
import {watchObservation} from '../../src/superagent/watch-events.ts';
import {cliDouble,fixture,fixtureGit} from '../superagent-fixture.ts';
import {acquireFixtureGoalSlot,factoryWorkflows,service} from './service.mjs';

/*
 * The harness of the production scenarios (prod-scenarios*.test.mjs) and the day-in-the-life tests (day-in-the-life*.test.mjs):
 * the real CLI, a real Temporal service and worker, the real planning-turn reader and delivery admission, the dashboard
 * snapshot and the watcher queue that the superagent reads. Only the model replies are scripted, and a delivery role waits
 * instead of launching a CLI unless the scenario finishes it.
 */

/** A Verifier's answer that the ticket needs each change to what it is judged by (#1183); nothing when its input lists none. */
export const neededMeasures=input=>{
  const paths=(reviewedCandidate(input)?.measureChanges??[]).map(change=>change.path);
  return paths.length?{measureChanges:[{paths,status:'needed',why:'The ticket asks for it'}]}:{};
};
export const src=name=>JSON.stringify(new URL('../../src/'+name,import.meta.url).href);
export const cases=[{id:'json',text:'The response is JSON.'}];
export const brief={outcome:'Use JSON.\n\n'+formatCaseBlock(cases),acceptance:[cases[0].text],dependencies:[]};
export const routeQuestion='Suggested route: none (direct ticket). Reply proceed, skip, or name another route.';
export const goAsk='Plan settled; waiting for your go. Reply "start" to start it.';

export async function scenario(t,{tool='codex',modules={}}={}){
  // Close everything before the fixture removes its directory: open handles block that removal on Windows.
  const closers=[];
  t.after(async()=>{for(const close of closers.reverse())await close();});
  // A scenario polls while its commands write to the same queue, so its connection waits its turn like theirs.
  const {state,queue}=fixture(t,undefined,750),{repo,git}=fixtureGit(state);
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
  queue.installSuperagent({name,tool,credential:randomUUID(),tokenHash:hashSuperagentToken(token),...superagentDefaults});
  // The CLI runs as installed.
  const run=cliDouble(state,{
    './backend-model-inspection.ts':`export async function inspectBackendModels(){ throw Error('Unexpected provider probe'); }`,
    // The CLI starts no worker of its own: planning turns and delivery go to this test's worker.
    ...Object.fromEntries(['temporal/console-turn.mjs','temporal/delegate-intake.mjs'].map(parent=>[parent+'|./worker-startup.mjs',`
      export * from ${src('temporal/worker-startup.mjs')};
      export async function ensureTemporalWorker(){ return ${JSON.stringify(binding)}; }`])),
    ...modules,
  },token,state,{HERDR_TEMPORAL_ADDRESS:server.address,HERDR_TEMPORAL_NAMESPACE:server.namespace});

  // Scripted Orchestrator replies, one per planning turn (or a function that returns one, or an invocation failure); delivery roles wait until the scenario ends.
  const replies=[],prompts=[],roles=[],deliver=[];
  // For a wait that runs out: when each role and check began, so that a slow machine and a stalled step look different.
  const opened=Date.now(),begun=[];
  const executeInvocation=async invocation=>{
    const context=Context.current();
    mkdirSync(invocation.directory,{recursive:true});
    // Planning turns run in <state>/invocations/<id>; delivery roles run under the goal's artifacts.
    if(basename(dirname(invocation.directory))==='invocations'){
      const scripted=replies.shift(),reply=typeof scripted==='function'?await scripted(invocation):scripted;
      if(reply?.failureCode)return reply;
      if(!reply)throw ApplicationFailure.nonRetryable('No scripted planning reply is left');
      prompts.push(invocation.stdin??'');
      writeFileSync(join(invocation.directory,'stdout.log'),JSON.stringify(reply));
      return {state:'completed',directory:invocation.directory,exitCode:0};
    }
    roles.push(invocation);
    begun.push(`${invocation.agent?.role??invocation.checkName??'command'} ${((Date.now()-opened)/1000).toFixed(0)} s`);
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
  /** A decision file that takes a way out of a Needs you item, such as {"answer":"recheck"} (#973). */
  const wayFile=(answer,reason)=>{
    const file=join(state,randomUUID()+'.json');
    writeFileSync(file,JSON.stringify({answer,reason}));
    return file;
  };
  // A timeout names the last machine admission decision for the project, which can queue a goal.
  const admissionNote=()=>{try{return '\nadmission: '+readFileSync(join(state,'parallelism','sample.json'),'utf8');}catch{return '';}};
  const waitFor=async(label,check,timeoutMs=60_000)=>{
    const deadline=Date.now()+timeoutMs;
    for(;;){
      const value=await check();
      if(value)return value;
      if(Date.now()>deadline)assert.fail(`Timed out waiting for ${label} after ${((Date.now()-opened)/1000).toFixed(0)} s. Began: ${begun.join(', ')}`+admissionNote());
      await delay(250);
    }
  };
  const goalOf=(view,id)=>[...view.needsYou,...view.running,...view.drafts,...view.history].find(goal=>goal.id===id);
  return {binding,state,store,queue,git,run,token,data,client:new Client({connection:server.connection,namespace:server.namespace}).workflow,worker,config,request,name,
    /** Another worker on the same task queue, as the activated release starts after an update. */
    newWorker:()=>createFactoryWorker(workerOptions),
    replies,prompts,roles,deliver,poll,owner,superagent,planningEvent,decide,wayFile,waitFor,goalOf};
}

/** Runs the scenario with the worker polling, then stops every goal it started, so the worker shuts down cleanly. */
export async function withWorker(s,work){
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
export async function grantedRequest(s){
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
export async function assertDelivering(s,request,current){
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
  assert.equal(s.goalOf(view,started.id)?.planningQuestion,undefined);
  assert.equal(s.planningEvent(request.id),undefined,'the route question event is handled');
  assert.equal(s.planningEvent(started.id),undefined,'the plan event is handled');
}
