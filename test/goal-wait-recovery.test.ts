import './require-harness.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {deliveryState} from '../src/project/delivery-start.ts';
import {unresolvedGoalDependencies} from '../src/work/goal-dependencies.ts';
import {startGoalWaiters} from '../src/temporal/planning-recovery.ts';
import {startRoutedIntakeTurn} from '../src/temporal/assignment-client.ts';
import {CostLedger,costLedgerFile,normalizedCostState} from '../src/checks/cost-budget.ts';
import {fixtureGit} from './superagent-fixture.ts';

const binding={namespace:'fixture',taskQueue:'fixture',address:'127.0.0.1:7233'};

function setup(t:TestContext){
  const state=mkdtempSync(join(tmpdir(),'hf-goal-wait-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'fixture',repo,target:'main',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const planned=(text:string,dependencies:string[],start:boolean,extra:Record<string,unknown>={})=>{
    const intake=store.createIntake('fixture',text,extra as never);
    const request={...binding,revision:intake.revision,workflowType:'intakeTurnWorkflow' as const,fingerprint:'planning-'+text};
    const turn=store.recordTemporalAdmission(intake.id,request);
    assert.ok(store.claimTemporalStart(intake.id,turn.workflowId));
    const time=Date.now().toString(16).padStart(12,'0');
    store.recordTemporalAdmission(intake.id,request,time.slice(0,8)+'-'+time.slice(8)+'-7000-8000-'+randomBytes(6).toString('hex'));
    return store.updateIntake(intake.id,intake.revision,{ready:true,pending:false,start,
      messages:[...store.intake(intake.id).messages,{role:'assistant',content:'Plan settled.',ownerPending:!start}],
      temporalBackend:{commands:{},frozenPermissions:true},
      brief:{outcome:caseOutcome(text,'Verified'),acceptance:['Verified'],dependencies}});
  };
  const running=planned('Land the library',[],true);
  const admission=store.recordTemporalAdmission(running.id,{...binding,revision:running.revision,workflowType:'goalWorkflow',fingerprint:'delivery'});
  assert.ok(store.claimTemporalStart(running.id,admission.workflowId));
  const wait=(id:string)=>store.updateIntake(id,store.intake(id).revision,{startWait:{goal:running.id,title:'Land the library',since:new Date().toISOString()},start:true});
  const deliver=()=>{
    const queue=new WatchQueue(state);
    try{
      queue.observe({time:new Date().toISOString(),complete:false,active:[running.id],uncertain:[],candidates:[]});
      queue.observe({time:new Date().toISOString(),complete:false,active:[],uncertain:[],candidates:[{key:'ended-'+running.id,
        event:{kind:'goal-ended',goal:running.id,project:'fixture',ticket:null,reason:'Goal delivered.',state:'delivered'},stable:true,history:true}]});
    }finally{queue.close();}
  };
  return {state,repo,store,planned,running,wait,deliver};
}

test('a reply to a waiting plan ends the wait: it does not start by itself and logs no error loop (public #58)',async t=>{
  const {state,store,planned,wait,deliver}=setup(t);
  const plan=wait(planned('Use the library',[store.intakes()[0]!.id],true).id);
  assert.equal(deliveryState(plan).kind,'waiting');
  const replied=store.requestIntakeMessage(plan.id,'Actually, change the approach.');
  assert.equal(replied.startWait,undefined);
  assert.equal(replied.start,false);
  assert.notEqual(deliveryState(replied).kind,'waiting');
  deliver();
  const errors:unknown[]=[];
  // Re-planning (pending), then settled again without a start: neither starts nor errors once the goal is delivered.
  await startGoalWaiters(store,state,binding,new AbortController().signal,(_event,detail)=>errors.push(detail.detail!));
  store.updateIntake(plan.id,store.intake(plan.id).revision,{pending:false,ready:true,start:false,
    brief:{...store.intake(plan.id).brief!,dependencies:[]}});
  await startGoalWaiters(store,state,binding,new AbortController().signal,(_event,detail)=>errors.push(detail.detail!));
  assert.equal(store.intake(plan.id).temporalAdmission,undefined);
  assert.deepEqual([...errors],[]);
  // Defence in depth: leftover wait on a plan that is re-planning or not asked to start is skipped, not retried.
  store.updateIntake(plan.id,store.intake(plan.id).revision,{startWait:{goal:'x',title:'x',since:'now'},ready:false});
  await startGoalWaiters(store,state,binding,new AbortController().signal,(_event,detail)=>errors.push(detail.detail!));
  assert.deepEqual([...errors],[]);
  assert.notEqual(deliveryState(store.intake(plan.id)).kind,'waiting');
});

test('a plan waiting on a goal resolves it from the store ticket settlement when the watcher has no record (public #58)',async t=>{
  const {state,repo,store,planned,running}=setup(t);
  const plan=planned('Use the library',[running.id],true);
  // No watcher queue file at all: the goal has an admission and no end, so the plan waits.
  assert.deepEqual(unresolvedGoalDependencies(store,state,plan).map(item=>item.kind),['wait']);
  assert.equal(store.claimTicket({intake:running.id,outcome:'o1',title:'t',ticket:{url:'https://example.test/1',number:1} as never}),true);
  const binding=store.tickets(running.id)[0]!;
  store.saveTicket({...binding,settlement:{outcome:'Delivered',closed:true,commit:execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim(),at:new Date().toISOString()}});
  assert.deepEqual(unresolvedGoalDependencies(store,state,plan),[]);
});

test('the waiting-start retry returns a superagent-admitted plan to the owner when its start grant no longer holds (public #58)',async t=>{
  const {state,store,planned,running,wait,deliver}=setup(t);
  const admitted=planned('Use the library',[running.id],true,{superagent:{name:'lookout',credential:'c1',checksHash:'a',permissionsHash:'b'}});
  const plan=wait(admitted.id);
  deliver();
  await startGoalWaiters(store,state,binding,new AbortController().signal);
  const returned=store.intake(plan.id);
  assert.equal(returned.startWait,undefined);
  assert.equal(returned.start,false);
  assert.equal(returned.temporalAdmission,undefined);
  assert.match(returned.messages.at(-1)?.content??'',/start grant of superagent lookout that admitted it no longer holds/);
  assert.equal(returned.messages.at(-1)?.ownerPending,true);
});

// Public #64: the dependency landed, the start was tried and failed (an update was activating), and the plan never started.
test('a plan whose dependency landed keeps retrying its start until it is admitted (public #64)',async t=>{
  const {state,store,planned,running,wait,deliver}=setup(t);
  const plan=wait(planned('Use the library',[running.id],true).id);
  deliver();
  const errors:string[]=[];
  const pass=()=>startGoalWaiters(store,state,{...binding,address:'127.0.0.1:1'},new AbortController().signal,(_event,detail)=>errors.push(detail.detail!));
  await pass();
  assert.equal(errors.length,1,'the start was tried and failed');
  const after=store.intake(plan.id);
  assert.equal(after.temporalAdmission?.runId,undefined);
  assert.equal(after.start,true);
  assert.ok(after.startWait?.landed,'the retry marker stays until the start is admitted');
  assert.notEqual(deliveryState(after).kind,'waiting','the dashboard no longer says it waits for the goal');
  assert.notEqual(deliveryState(after).kind,'ended');
  await pass();
  assert.equal(errors.length,2,'the next pass tries again');
});

test('a stalled start is re-issued before it ends, and the end names the command that starts it (public #64)',async t=>{
  const {state,store,planned}=setup(t);
  const plan=planned('Use the library',[],true);
  store.updateIntake(plan.id,plan.revision,{deliveryStartAt:Date.now()-60*60_000});
  assert.equal(deliveryState(store.intake(plan.id)).kind,'queued');
  const {recoverPlanningTurns}=await import('../src/temporal/planning-recovery.ts');
  const warned:unknown[]=[];
  t.mock.method(console,'warn',(...args:unknown[])=>warned.push(args));
  const client={options:{namespace:binding.namespace},connection:{options:{address:binding.address}},withDeadline:(_:number,read:()=>unknown)=>read()};
  const recover=()=>recoverPlanningTurns(store,client as never,binding,new AbortController().signal,{state,reported:new Map(),startTried:new Map()} as never);
  await recover();
  assert.ok(store.intake(plan.id).deliveryStartReissued,'the first stall re-issues the start instead of ending it');
  const queue=new WatchQueue(state),events=queue.superagents.snapshot().events;
  // Windows can't remove the folder of a queue that is open.
  queue.close();
  assert.deepEqual(events.filter(item=>item.event.goal===plan.id),[],'nobody is asked for a planning reply about a start that is tried again');
  assert.equal(store.intake(plan.id).deliveryStartFailure,undefined);
  store.updateIntake(plan.id,store.intake(plan.id).revision,{deliveryStartAt:Date.now()-60*60_000});
  await recover();
  const ended=store.intake(plan.id);
  assert.match(ended.deliveryStartFailure??'',/no record of an issued workflow start/);
  assert.match(ended.deliveryStartFailure??'',/Starting it again failed/,'the re-issue was tried first');
  assert.match(ended.deliveryStartFailure??'',/crucible run --intake /);
});

// Live run, day 6: a chat stopped its answer command after 60 seconds. The plan was settled, and its start then waited 45 minutes for the stall rule.
test('a start whose command ended before it was admitted is picked up after five minutes (#1128)',async t=>{
  const {state,store,planned}=setup(t);
  const {recoverPlanningTurns}=await import('../src/temporal/planning-recovery.ts');
  const warned:unknown[][]=[];
  t.mock.method(console,'warn',(...args:unknown[])=>warned.push(args));
  const client={options:{namespace:binding.namespace},connection:{options:{address:binding.address}},withDeadline:(_:number,read:()=>unknown)=>read()};
  const recover=()=>recoverPlanningTurns(store,client as never,binding,new AbortController().signal);
  const plan=planned('Use the library',[],true),settled=(minutes:number)=>{
    const at=Date.now()-minutes*60_000;
    store.updateIntake(plan.id,store.intake(plan.id).revision,{deliveryStartAt:at});
    return at;
  };
  settled(4);
  const young=store.intake(plan.id).revision;
  await recover();
  assert.equal(store.intake(plan.id).revision,young,'the command may still be on it');
  assert.equal(warned.length,0);
  const at=settled(6);
  await recover();
  const tried=store.intake(plan.id);
  assert.ok(tried.revision>young+1,'the start is issued from the settled plan');
  assert.equal(warned.length,1,'a refused start is reported');
  assert.deepEqual([tried.start,tried.deliveryStartAt,tried.deliveryStartReissued,tried.deliveryStartFailure],[true,at,undefined,undefined],
    'it keeps its age and stays open for the stall rule');
  // A superagent's start whose grant is gone goes back to the owner instead.
  const admitted=planned('Use it again',[],true,{superagent:{name:'lookout',credential:'c1',checksHash:'a',permissionsHash:'b'}});
  store.updateIntake(admitted.id,admitted.revision,{deliveryStartAt:Date.now()-6*60_000});
  await recover();
  const returned=store.intake(admitted.id);
  assert.deepEqual([returned.start,returned.temporalAdmission,returned.messages.at(-1)?.ownerPending],[false,undefined,true]);
  assert.match(returned.messages.at(-1)!.content,/cannot start by itself: the superagent lookout that admitted it cannot be checked/);
  await recover();
  assert.equal(store.intake(admitted.id).revision,returned.revision,'it is given back once');

  // The owner starts it and that command is cut off: the start is theirs, so it stays.
  const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href);
  store.updateIntake(admitted.id,returned.revision,{planOnly:true});
  await assert.rejects(delegateTemporalIntake(store,state,admitted.id,store.intake(admitted.id).revision,async()=>{throw Error('cut off');},undefined,undefined,false,true),/cut off/);
  const own=store.intake(admitted.id);
  assert.deepEqual([own.start,own.ownerStart,own.planOnly],[true,'command',undefined]);
  store.updateIntake(own.id,own.revision,{deliveryStartAt:Date.now()-6*60_000});
  await recover();
  assert.equal(store.intake(own.id).start,true);
  assert.equal(store.requestIntakeMessage(own.id,'Wait, change the scope.').ownerStart,undefined);
});

// The command ends at the budget hold, so there is nobody to leave the five minutes to.
test('a plan that settled after a budget hold starts at once',async t=>{
  const {state,store,planned}=setup(t);
  const {recoverPlanningTurns}=await import('../src/temporal/planning-recovery.ts');
  t.mock.method(console,'warn',()=>{});
  const client={options:{namespace:binding.namespace},connection:{options:{address:binding.address}},withDeadline:async()=>store.intake(plan.id)};
  const watched={state,reported:new Map<string,number>(),startTried:new Map<string,number>(),heldTurns:new Map<string,string>()};
  const recover=()=>recoverPlanningTurns(store,client as never,binding,new AbortController().signal,watched);
  const plan=planned('Use the library',[],true),other=planned('Use it too',[],true);
  const settle=()=>{for(const {id} of [plan,other])store.updateIntake(id,store.intake(id).revision,{pending:false,start:true,deliveryStartAt:Date.now()});};
  store.updateIntake(plan.id,store.intake(plan.id).revision,{pending:true,start:false});
  const ledger=new CostLedger(costLedgerFile(state)),workflowId=store.intake(plan.id).temporalTurn!.workflowId;
  const scope={state:normalizedCostState(state),project:'fixture',repository:'repo',goal:plan.id,role:'orchestrator' as const};
  const policy={projectDay:{tokens:1}};
  // The spend ledger is one file for the whole machine, so another test file may already hold a run called "first" with its own scope.
  const first=plan.id+'-first',held=plan.id+'-held';
  try{
    ledger.admit(first,scope,'claude',policy);
    ledger.observe(first,[{input:8000,output:200,cached:0,cacheCreation:0}],policy);
    assert.equal(ledger.admit(held,scope,'claude',policy,undefined,true,{workflowId,runId:'r',invocationId:'i'}).admitted,false);
  }finally{ledger.close();}
  await recover();
  settle();
  const left=store.intake(other.id).revision;
  await recover();
  assert.ok(watched.startTried.has(plan.id),'the start is tried in the next look, not after five minutes');
  assert.equal(store.intake(other.id).revision,left,'a plan whose command may still be at work is left to it');
});

// Portal fault 427: the command stopped with an error, and the page said "Delivery not started yet" with nothing to read or do.
test('a start whose command failed is tried again at once, and the page says why it does not run',async t=>{
  const {state,store,planned}=setup(t);
  const {recoverPlanningTurns}=await import('../src/temporal/planning-recovery.ts');
  const {delegateSelectedTemporalIntake}=await import('../src/work/temporal-delegation.ts');
  const {DashboardData}=await import('../src/dashboard/dashboard-data.ts');
  t.mock.method(console,'warn',()=>{});
  const client={options:{namespace:binding.namespace},connection:{options:{address:binding.address}},withDeadline:async()=>undefined};
  const watched={state,reported:new Map<string,number>(),startTried:new Map<string,number>(),heldTurns:new Map<string,string>()};
  const recover=(at=Date.now())=>recoverPlanningTurns(store,client as never,binding,new AbortController().signal,watched,at);
  const plan=planned('Use the library',[],true),only=planned('Only a plan',[],false);
  store.updateIntake(plan.id,plan.revision,{deliveryStartAt:Date.now()});
  store.updateIntake(only.id,only.revision,{planOnly:true});
  await recover();
  assert.equal(watched.startTried.size,0,'the command may still be at work');
  const late=store.intake(plan.id);
  await assert.rejects(delegateSelectedTemporalIntake(store,state,plan.id,late.revision-1));
  assert.equal(store.intake(plan.id).temporalTurn?.startProblem,undefined,'a command that came too late says nothing of the start');
  t.mock.method(store,'assertTemporalDispatchOpen',()=>{throw Error('The disk is full.');});
  await assert.rejects(delegateSelectedTemporalIntake(store,state,plan.id,late.revision),/disk is full/);
  assert.equal(store.intake(plan.id).temporalTurn?.startProblem,'The disk is full.');
  await recover();
  assert.ok(watched.startTried.has(plan.id),'the worker goes on with it at its next look');
  assert.ok(!watched.startTried.has(only.id),'a plan the owner did not order stays a plan');
  assert.deepEqual([store.intake(plan.id).start,store.intake(only.id).start,store.intake(only.id).temporalTurn?.startProblem],[true,false,undefined]);
  const data=new DashboardData(state,'http://127.0.0.1:8233','',()=>undefined);
  data.observeTemporal=async()=>{};
  const shown=(await data.refresh(undefined,undefined,{readOnly:true})).running.find(goal=>goal.id===plan.id);
  assert.deepEqual([shown?.step,shown?.reason,shown?.next],['Delivery not started yet','The last try to start it failed: The disk is full.',
    'Crucible tries again by itself every 5 minutes. If it still cannot start it, it asks you here.']);
  const tried=watched.startTried.get(plan.id)!;
  await recover(tried+60_000);
  assert.equal(watched.startTried.get(plan.id),tried,'not over and over');
  await recover(tried+5*60_000);
  assert.equal(watched.startTried.get(plan.id),tried+5*60_000);
});

test('a plan given back to the owner drops an admission that never issued its start (#1128)',async t=>{
  const {state,store,planned}=setup(t);
  const {recoverPlanningTurns}=await import('../src/temporal/planning-recovery.ts');
  const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href);
  const plan=planned('Use the library',[],true,{superagent:{name:'lookout',credential:'c1',checksHash:'a',permissionsHash:'b'}});
  store.updateIntake(plan.id,plan.revision,{deliveryStartAt:Date.now()-6*60_000});
  store.recordTemporalAdmission(plan.id,{...binding,revision:store.intake(plan.id).revision,workflowType:'goalWorkflow',fingerprint:'delivery'});
  assert.equal(store.intake(plan.id).temporalAdmission?.startIssued,false);
  const client={options:{namespace:binding.namespace},connection:{options:{address:binding.address}},withDeadline:(_:number,read:()=>unknown)=>read()};
  const recover=()=>recoverPlanningTurns(store,client as never,binding,new AbortController().signal);
  await recover();
  const returned=store.intake(plan.id);
  assert.deepEqual([returned.start,returned.temporalAdmission,deliveryState(returned).kind],[false,undefined,'idle']);
  await recover();
  assert.equal(store.intake(plan.id).revision,returned.revision,'it is given back once');
  await assert.rejects(delegateTemporalIntake(store,state,plan.id,returned.revision,async()=>{throw Error('worker reached');},undefined,undefined,false,true),/worker reached/);
});

test('a start that is issued while it is given back stays issued (#1128)',t=>{
  const {store,planned}=setup(t);
  const plan=planned('Use the library',[],true);
  store.recordTemporalAdmission(plan.id,{...binding,revision:plan.revision,workflowType:'goalWorkflow',fingerprint:'delivery'});
  const seen=store.intake(plan.id);
  assert.equal(store.claimTemporalStart(plan.id,seen.temporalAdmission!.workflowId),true);
  assert.equal(store.intake(plan.id).revision,seen.revision,'issuing a start does not advance the revision');
  assert.equal(store.returnStart(seen,'Start it as the owner.'),false);
  assert.equal(store.intake(plan.id).temporalAdmission?.startIssued,true);
});

// Round-2 review of #64: every retry rewrote the start time, so a start that kept failing never stalled, was never re-issued and never ended.
test('a landed start that keeps failing ages, so it stalls, is re-issued and ends instead of retrying forever (public #64)',async t=>{
  const {state,store,planned,running,wait,deliver}=setup(t);
  const plan=wait(planned('Use the library',[running.id],true).id);
  deliver();
  const pass=()=>startGoalWaiters(store,state,{...binding,address:'127.0.0.1:1'},new AbortController().signal,()=>{});
  await pass();
  const first=store.intake(plan.id).deliveryStartAt;
  assert.ok(first);
  await new Promise(resolve=>setTimeout(resolve,15));
  await pass();
  assert.equal(store.intake(plan.id).deliveryStartAt,first,'a retry keeps the time the start was first tried');
  // A start that failed for the stall window is re-issued once, then ends and leaves the retry loop.
  const {recoverPlanningTurns}=await import('../src/temporal/planning-recovery.ts');
  t.mock.method(console,'warn',()=>{});
  const client={options:{namespace:binding.namespace},connection:{options:{address:binding.address}},withDeadline:(_:number,read:()=>unknown)=>read()};
  for(let attempt=0;attempt<2;attempt++){
    store.updateIntake(plan.id,store.intake(plan.id).revision,{deliveryStartAt:Date.now()-60*60_000});
    await recoverPlanningTurns(store,client as never,binding,new AbortController().signal);
  }
  const ended=store.intake(plan.id);
  assert.match(ended.deliveryStartFailure??'',/crucible run --intake /,JSON.stringify({...ended,messages:undefined,brief:undefined}));
  assert.equal(ended.start,false);
});

test('a start refused only by an activation in progress does not age while the update runs (public #64)',async t=>{
  const {store,planned,running,wait}=setup(t);
  const plan=wait(planned('Use the library',[running.id],true).id);
  const {startRetryTime}=await import('../src/temporal/planning-recovery.ts');
  const old=Date.now()-60*60_000;
  store.updateIntake(plan.id,plan.revision,{startWait:{...store.intake(plan.id).startWait!,landed:true},deliveryStartAt:old});
  startRetryTime(store,plan.id,Error('Crucible activation is in progress'));
  assert.ok(store.intake(plan.id).deliveryStartAt!>old,'the update window is not counted against the start');
  const stamped=store.intake(plan.id).deliveryStartAt;
  startRetryTime(store,plan.id,Error('connect ECONNREFUSED'));
  assert.equal(store.intake(plan.id).deliveryStartAt,stamped);
});

// Live run: "Once subtract is delivered, add divide" in the same project; the planner never saw the other goal and asked for its job ID every turn.
test('the planning context lists the project\'s other open and recent goals with their status (live run)',async t=>{
  const {state,store,planned,running,deliver}=setup(t);
  const {projectGoalsContext}=await import('../src/work/goal-dependencies.ts');
  const request=planned('Add divide, once subtract is delivered',[],false);
  const listed=()=>projectGoalsContext(store,state,store.intake(request.id));
  assert.deepEqual(listed()?.map(({id,status})=>({id,status})),[{id:running.id,status:'running'}],'the request itself is not listed');
  assert.equal(listed()![0]!.title,'Land the library'.slice(0,100));
  deliver();
  assert.equal(listed()![0]!.status,'delivered');
  const draft=planned('Another draft',[],false);
  assert.equal(listed()?.find(goal=>goal.id===draft.id)?.status,'planning');
  const made=planned('proceed',[],false),continued=store.updateIntake(made.id,made.revision,{continuationOf:request.id});
  assert.ok(!projectGoalsContext(store,state,continued)?.some(goal=>goal.id===request.id),'a continuation of the same request is not another goal');
  assert.ok(!listed()?.some(goal=>goal.id===continued.id),'nor is the request listed with its own continuation');
  const open=Array.from({length:20},(_,index)=>planned('Goal '+index,[],false).id);
  assert.deepEqual(open.filter(id=>!listed()!.some(goal=>goal.id===id)),[],'the request may wait for any open goal, also the newest (#1050)');
  for(const id of open)store.updateIntake(id,store.intake(id).revision,{deliveryStartFailure:{} as never});
  const ended=listed()!.filter(goal=>goal.status==='ended').map(goal=>goal.id);
  assert.ok(ended.length<=8&&ended.includes(open.at(-1)!)&&!ended.includes(open[0]!),'of the finished goals only the newest are listed');
});

// Round-3 review of #61-64 (L2): the planner depends on a goal the context lists as planning; it has no admission yet.
test('a plan that depends on a goal that is still planning waits for it and starts once it is delivered (live run)',async t=>{
  const {state,store,planned,running,deliver}=setup(t);
  const {projectGoalsContext}=await import('../src/work/goal-dependencies.ts');
  const draft=planned('Subtract two numbers',[],false);
  const plan=planned('Divide, once subtract is delivered',[draft.id],true);
  assert.equal(projectGoalsContext(store,state,plan)?.find(goal=>goal.id===draft.id)?.status,'planning');
  const [dependency]=unresolvedGoalDependencies(store,state,plan);
  assert.equal(dependency?.kind,'wait',JSON.stringify(dependency));
  assert.match(dependency!.reason,/has not started/);
  // It cannot land when the owner dismissed it, its start was cancelled, or it waits on this very plan.
  const dismissed=store.updateIntake(draft.id,draft.revision,{dashboardDismissedAt:new Date().toISOString()});
  assert.equal(unresolvedGoalDependencies(store,state,plan)[0]?.kind,'never');
  store.updateIntake(draft.id,dismissed.revision,{dashboardDismissedAt:undefined,brief:{...draft.brief!,dependencies:[plan.id]}});
  assert.equal(unresolvedGoalDependencies(store,state,plan)[0]?.kind,'never','a cycle never lands');
  assert.equal(running.id!==draft.id,true);
  deliver();
});

// #1467: the ticket was blocked and started again as a new request, and the plan that waited for it stayed stuck for good.
test('a plan follows the later request that took over the ticket of the goal it waits for',async t=>{
  const {state,store,planned,running,wait,deliver}=setup(t);
  const end=(goal:string,result:'blocked'|'failed')=>{
    const queue=new WatchQueue(state);
    try{
      queue.observe({time:new Date().toISOString(),complete:false,active:[goal],uncertain:[],candidates:[]});
      queue.observe({time:new Date().toISOString(),complete:false,active:[],uncertain:[],candidates:[{key:'ended-'+goal,
        event:{kind:'goal-ended',goal,project:'fixture',ticket:null,reason:'Ended.',state:result},stable:true,history:true}]});
    }finally{queue.close();}
  };
  const started=(intake:{id:string;revision:number})=>{
    const admission=store.recordTemporalAdmission(intake.id,{...binding,revision:intake.revision,workflowType:'goalWorkflow',fingerprint:'delivery-'+intake.id});
    assert.ok(store.claimTemporalStart(intake.id,admission.workflowId));
    return intake.id;
  };
  const ticket=(number:number)=>({tracker:'github' as const,id:String(number),url:`https://github.com/acme/widgets/issues/${number}`});
  const works=(intake:string,number:number,outcome='outcome')=>store.claimTicket({intake,outcome,title:'Library',ticket:ticket(number)});
  const delivered=(intake:string,outcome='outcome')=>store.saveTicket({...store.tickets(intake).find(item=>item.outcome===outcome)!,
    settlement:{outcome:'Delivered',closed:true,at:new Date().toISOString()} as never});
  works(running.id,7);works(running.id,8,'docs');delivered(running.id,'docs');
  const plan=wait(planned('Use the library',[running.id],true).id);
  const open=()=>unresolvedGoalDependencies(store,state,store.intake(plan.id));
  end(running.id,'blocked');
  works(started(planned('Another ticket',[],true)),9);
  const [stuck]=open();
  assert.equal(stuck?.kind,'never');
  const {returnedPlanQuestion}=await import('../src/work/goal-dependencies.ts');
  assert.match(returnedPlanQuestion([stuck!]),/ended as blocked and never landed\. Run that work again, or send a new request for the same ticket, and then start this plan: .*name another goal.*remove the dependency/);
  // A draft for the same item counts already, before its tickets are bound.
  const asked=planned('Build #7',[],false,{requestedIssue:ticket(7)});
  assert.deepEqual(open().map(({id,kind})=>({id,kind})),[{id:asked.id,kind:'wait'}]);
  await startGoalWaiters(store,state,binding,new AbortController().signal);
  const waiting=store.intake(plan.id);
  assert.equal(waiting.startWait?.goal,asked.id,'the page names the request that the plan waits for now');
  assert.equal(waiting.messages.at(-1)?.content,plan.messages.at(-1)?.content,'nobody was asked');
  started(asked);works(asked.id,7);
  assert.equal(open()[0]?.id,asked.id);
  end(asked.id,'blocked');
  assert.equal(open()[0]?.kind,'never');
  // A later request that waits for this very plan can never land first.
  const loop=planned('Build #7 after the plan',[plan.id],false,{requestedIssue:ticket(7)});
  assert.equal(open()[0]?.kind,'never',loop.id);
  // A Run again names the goal and ticket it repeats; that one is delivered together with other work that is not.
  const again=planned('Deliver #7 again',[],true,{retryFrom:{intake:asked.id,outcome:'outcome'}});
  assert.deepEqual(open().map(({id,kind})=>({id,kind})),[{id:again.id,kind:'wait'}]);
  const idea=planned('Maybe build #7',[],false,{requestedIssue:ticket(7)});
  started(again);works(again.id,7);works(again.id,10,'more');
  assert.deepEqual(open().map(({id,kind})=>({id,kind})),[{id:again.id,kind:'wait'}],'the one that runs, not a newer draft');
  store.updateIntake(idea.id,store.intake(idea.id).revision,{dashboardDismissedAt:new Date().toISOString()});
  assert.deepEqual(open().map(({id,kind})=>({id,kind})),[{id:again.id,kind:'wait'}],'a dismissed draft ends nothing');
  delivered(again.id);
  assert.deepEqual(open(),[],'the ticket that the plan needs has landed');
  const more=planned('More on #7',[],false,{requestedIssue:ticket(7)});
  assert.deepEqual(open(),[],'what landed stays landed when somebody asks for the ticket again: '+more.id);
  deliver();
});

// Round-4 review (a4bc0fc): only a direct two-goal cycle was caught; a longer one waited for ever.
test('a plan that waits through three or more goals that wait on it never lands (live run)',async t=>{
  const {state,store,planned}=setup(t);
  const first=planned('First',[],false),second=planned('Second',[],false),third=planned('Third',[],false);
  const plan=planned('Plan, once first is delivered',[first.id],true);
  // plan -> first -> second -> third -> plan, through a brief dependency, a wait and a dependency again.
  store.updateIntake(first.id,first.revision,{brief:{...first.brief!,dependencies:[second.id]}});
  store.updateIntake(second.id,second.revision,{startWait:{goal:third.id,title:'Third',since:new Date().toISOString()},start:true});
  assert.equal(unresolvedGoalDependencies(store,state,plan)[0]?.kind,'wait','an open chain still waits');
  store.updateIntake(third.id,third.revision,{brief:{...third.brief!,dependencies:[plan.id]}});
  const [dependency]=unresolvedGoalDependencies(store,state,plan);
  assert.equal(dependency?.kind,'never',JSON.stringify(dependency));
  assert.match(dependency!.reason,/depends on itself through/);
  assert.match(dependency!.reason,new RegExp(second.id));
  // The same loop through waits only.
  store.updateIntake(third.id,store.intake(third.id).revision,{brief:{...third.brief!,dependencies:[]},startWait:{goal:plan.id,title:'Plan',since:new Date().toISOString()},start:true});
  assert.equal(unresolvedGoalDependencies(store,state,plan)[0]?.kind,'never');
});

// Round-4 review: a wait already on this goal skipped the answer, so the go question stayed open under a recorded answer.
test('the owner starting a plan that already waits on the goal answers its go question (live run)',async t=>{
  const {state,store,planned,running}=setup(t);
  const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href);
  const plan=planned('Use the library',[running.id],false);
  const since=new Date().toISOString();
  const waiting=store.updateIntake(plan.id,plan.revision,{startWait:{goal:running.id,title:'Land the library',since}});
  assert.equal(waiting.messages.at(-1)?.ownerPending,true);
  const receipt=await delegateTemporalIntake(store,state,plan.id,waiting.revision,async()=>{throw Error('no worker for a waiting plan');},undefined,undefined,false,true);
  assert.equal(receipt.status,'waiting');
  const after=store.intake(plan.id);
  assert.equal(after.messages.at(-1)?.ownerPending,false,'the go question is answered');
  assert.equal(after.startWait?.goal,running.id);
});

test('the planning context shows a goal whose delivery start was cancelled as ended, not running (live run)',async t=>{
  const {state,store,planned}=setup(t);
  const {projectGoalsContext}=await import('../src/work/goal-dependencies.ts');
  const other=planned('Another goal',[],true),request=planned('Dependent',[],false);
  const admission=store.recordTemporalAdmission(other.id,{...binding,revision:other.revision,workflowType:'goalWorkflow',fingerprint:'cancelled'});
  assert.ok(store.claimTemporalStart(other.id,admission.workflowId));
  assert.ok(store.markDeliveryStartCancellation(store.intake(other.id)));
  assert.equal(store.intake(other.id).temporalAdmission?.cancelStartRequested,true,admission.workflowId);
  assert.equal(projectGoalsContext(store,state,store.intake(request.id))?.find(goal=>goal.id===other.id)?.status,'ended');
});

// A delivery holds this lock across awaits in the worker process that also starts goals. Each step of a start that waited
// for it synchronously kept the delivery from ever releasing it (#1013).
test('every step of a start lets a delivery holding the repository lock in the same process finish',async t=>{
  const {repo,store}=setup(t);
  using holder=new DatabaseSync(join(repo,'.git','herdr-factory-owner.sqlite'));
  let released=0,timer:NodeJS.Timeout|undefined;
  const hold=()=>{
    holder.exec('BEGIN IMMEDIATE');
    timer=setTimeout(()=>{holder.exec('COMMIT');released++;},100);
  };
  t.after(()=>{clearTimeout(timer);});
  const {recordTemporalAdmission}=store;
  let record=0;
  store.recordTemporalAdmission=(...args)=>{
    const recorded=recordTemporalAdmission.apply(store,args);
    // The claim that follows the first record meets a new holder.
    if(!record++)hold();
    return recorded;
  };
  const runId='01920000-0000-7000-8000-000000000001';
  let started:{workflowId:string;taskQueue:string;memo:unknown}|undefined;
  const handle={describe:async()=>{hold();return {workflowId:started!.workflowId,runId,type:'intakeTurnWorkflow',taskQueue:started!.taskQueue,
    memo:started!.memo,status:{name:'RUNNING'}};}};
  const client={options:{namespace:'fixture'},connection:{options:{address:binding.address}},withDeadline:(_:number,run:()=>unknown)=>run(),
    start:async(_type:string,request:NonNullable<typeof started>)=>{started=request;return handle;},getHandle:()=>handle,
  } as unknown as Parameters<typeof startRoutedIntakeTurn>[0];
  const intake=store.createIntake('fixture','Plan while another ticket delivers');
  hold();
  await startRoutedIntakeTurn(client,store,intake.id,intake.revision,'fixture',{id:'turn',directory:join(repo,'turn'),cwd:repo,executable:process.execPath,args:[],timeoutMs:1000});
  assert.equal(released,3);
  assert.equal(store.intake(intake.id).temporalTurn?.startIssued,true);
  assert.equal(store.intake(intake.id).temporalTurn?.runId,runId);
});
