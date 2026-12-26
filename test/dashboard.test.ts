import './require-harness.ts';
import {exemptFixtureConsistency} from './suite-consistency.ts';
import {checkRecordDirectory} from '../src/checks/check-records.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {createECDH,createHash,randomBytes,randomUUID} from 'node:crypto';
import {test,type TestContext} from 'node:test';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,utimesSync,writeFileSync} from 'node:fs';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {dirname,join,relative} from 'node:path';
import {Connection,WorkflowNotFoundError,WorkflowClient} from '@temporalio/client';
import {CostLedger,costLedgerFile,normalizedCostState} from '../src/checks/cost-budget.ts';
import {superagentReach} from '../src/superagent/superagent-reach.ts';
import {withCostHolds} from '../src/dashboard/cost-hold-view.ts';
import {GitDelivery} from '../src/project/git.ts';
import {FactoryStore} from '../src/store.ts';
import {dashboardView,goalView,needOf,outcomeView,verdictView,type DashboardView,type GoalFacts,type NeedKind,type OutcomeFacts,type OutcomePhase,type OutcomeState,type TimedEvent} from '../src/dashboard/dashboard-model.ts';
import {DashboardData,ticketLink,ticketRelatedSteps,timedEvents} from '../src/dashboard/dashboard-data.ts';
import {branchTickets,readProjectTrackerQueue} from '../src/dashboard/dashboard-tracker.ts';
import {boundTicketIdentity} from '../src/contracts/ticket-binding.ts';
import {performAction} from '../src/dashboard/dashboard-actions.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../src/checks/invariant-verdict.ts';
import {dashboardCredentials} from '../src/platform/dashboard-auth.ts';
import {OwnerNotifications} from '../src/superagent/owner-notifications.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {checkRuns,checkTiming} from '../src/checks/check-budget.ts';
import {attemptLabel,dashboardTickets,ticketAttempts,ticketRuns,figure,goalStatus,graphNode,liveRows,nowBoard,outcomeCase,outcomeStatus,ownerCases,graphLayout,pipelineLanes,projectBlocks,projectGraph,projectTickets,releaseFooter,stepDuration,trackerLinks} from '../tools/dashboard/view.js';
import {superagentPanel,superagentWarnings} from '../tools/dashboard/superagent-view.js';
import {projectStats} from '../tools/dashboard/project-view.js';
import {openTickets,settleObservedTickets,settleTicket} from '../src/work/tickets.ts';
import {fakeTrackerTools} from './fake-tracker.ts';
import {dashboardFixturePort,fixtureStates} from './dashboard-fixtures.ts';
import {nextIssue} from '../src/project/issues.ts';
import {finalReviewReport} from '../src/work/final-review.ts';
import {requestTemporalControl,routedAssignmentStatus,temporalConversationStatus} from '../src/work/temporal-assignment-status.ts';
import {watchObservation,type StallSample,type WatchCandidate} from '../src/superagent/watch-events.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {collectStalls,failingSamples} from '../src/dashboard/dashboard-stall-data.ts';
import {withStallNotices} from '../src/dashboard/dashboard-stall-view.ts';
import {cliDouble,fixtureGit,limits} from './superagent-fixture.ts';
import {verificationSlotPreload} from './verification-slot-fixture.ts';
import {assertFixtureConsistency} from './fixture-consistency.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {loadProject,type StallSettings} from '../src/project/project.ts';
import type {TemporalReportSnapshot} from '../src/work/temporal-workflow-reports.ts';
import {assignmentFingerprint} from '../src/temporal/assignment-client.ts';
import {deliveryState} from '../src/project/delivery-start.ts';
import {openIntakeQuestion,retireIntake} from '../src/work/intake-workflow.ts';
import {watchAcl,watchHookState} from './watch-fixtures.ts';
import {assertContinuationScope} from '../src/work/continuation-scope.ts';
import {NOW,at,ticket,event,outcome,goal,context} from './dashboard-facts.ts';

test('outcome status reports a queued delivery before its start is issued',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-queued-outcome-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'fixture',repo,target:'main',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const draft=store.createIntake('fixture','Deliver a fixture');
  const ready=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,
    brief:{outcome:'Deliver fixture',acceptance:['Verified'],dependencies:[]}});
  const address='127.0.0.1:1';
  const admission=store.recordTemporalAdmission(draft.id,{address,namespace:'fixture',taskQueue:'fixture',
    revision:ready.revision,fingerprint:'fixture',workflowType:'goalWorkflow'});
  const connection=t.mock.method(Connection.prototype,'ensureConnected',async()=>assert.fail('Queued delivery needs no connection'));
  assert.deepEqual(await temporalConversationStatus(store,draft.id,address,'outcome'),{
    engine:'temporal',workflowId:admission.workflowId,runId:undefined,status:'START_NOT_ISSUED',
    diagnostic:'queued, start not issued',
  });
  assert.equal(connection.mock.callCount(),0);

  const preload=`
    import assert from 'node:assert/strict';
    import {createRequire} from 'node:module';
    const {Connection}=createRequire(process.argv[1])('@temporalio/client');
    let connections=0;
    Connection.lazy=Connection.connect=()=>{
      connections++;
      throw Error('Queued delivery needs no connection');
    };
    process.on('exit',()=>assert.equal(connections,0,'Queued delivery needs no connection'));
  `;
  const cli=spawnSync(process.execPath,['--no-warnings','--import','data:text/javascript,'+encodeURIComponent(preload),
    fileURLToPath(new URL('../src/cli.ts',import.meta.url)),'status','--intake',draft.id,'outcome','--state',state],
    {cwd:state,encoding:'utf8',windowsHide:true,timeout:15_000,
      env:{...process.env,LOCALAPPDATA:state,USERPROFILE:state,CRUCIBLE_INSTALL_STATE:state,HERDR_FACTORY_DASHBOARD:'off'}});
  assert.ifError(cli.error);
  assert.equal(cli.status,0,cli.stderr);
  const {workflowId,status,diagnostic}=JSON.parse(cli.stdout);
  assert.deepEqual({workflowId,status,diagnostic},
    {workflowId:admission.workflowId,status:'START_NOT_ISSUED',diagnostic:'queued, start not issued'});
});

test('the dashboard shows a wayfinder suggestion while intake is waiting',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-wayfinder-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'fixture',repo:state,target:'main',checks:[]});
  const draft=store.createIntake('fixture','Plan the migration across several modules.');
  const suggestion='Suggested route: wayfinder - several decisions block the migration. Reply proceed, skip, or name another route.';
  const intake=store.updateIntake(draft.id,draft.revision,{ready:false,pending:false,
    messages:[...draft.messages,{role:'assistant',content:suggestion,ownerPending:true}]});
  const data=new DashboardData(state,'');
  const facts=await data.goalFacts(store,intake,'fixture');
  assert.equal(facts.route,'wayfinder');
  assert.equal(facts.lastReply,suggestion);
  assert.equal(facts.ready,false);
  assert.equal(facts.ownerPending,true);
});

test('dashboard data includes hosted Developer requests and refreshes their state and session link',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-remote-writer-'));
  new FactoryStore(join(state,'factory.sqlite')).close();
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  const data=new DashboardData(state,'','',()=>undefined);
  t.after(()=>{data.close();queue.close();rmSync(state,{recursive:true,force:true});});
  data.observeTemporal=async()=>{};
  const read=()=>data.refresh(undefined,undefined,{readOnly:true,mode:'publish'});
  assert.deepEqual((await read()).remoteWriterRequests,[]);
  const token='sa_'+'a'.repeat(43),actor={name:'writer-chat'};
  queue.installSuperagent({...limits,name:actor.name,credential:'fixture',tokenHash:hashSuperagentToken(token),tool:'claude'});
  queue.connectSuperagentChat(actor,'connected-chat');
  const request=queue.requestRemoteWriter({project:'fixture',goal:'goal',ticket:'ticket-1',attempt:1,superagent:actor.name,invocation:'developer-turn',
    runBranch:'runs/ticket-1',repositoryUrl:'file:///fixture/repository',brief:'Make the requested change.'});
  assert.deepEqual((await read()).remoteWriterRequests,[{...request,provider:'Claude cloud'}]);
  const sessionUrl='https://192.0.2.1/session';
  const started=queue.reportRemoteWriter(request.id,{state:'started',sessionId:'cloud-session',sessionUrl},actor);
  assert.deepEqual((await read()).remoteWriterRequests,[{...started,provider:'Claude cloud'}]);
  assert.equal(started.sessionUrl,sessionUrl);
  const finished=queue.reportRemoteWriter(request.id,{state:'finished'},actor);
  assert.deepEqual((await read()).remoteWriterRequests,[{...finished,provider:'Claude cloud'}]);
  const pending=queue.requestRemoteWriter({...request,ticket:'ticket-2',invocation:'developer-two'});
  const failed=queue.reportRemoteWriter(pending.id,{state:'failed',reason:'Hosted creation refused'},actor);
  const third=queue.requestRemoteWriter({...request,ticket:'ticket-3',invocation:'developer-three'});
  queue.reportRemoteWriter(third.id,{state:'started',sessionId:'cancelled-session',sessionUrl},actor);
  const cancelled=queue.reportRemoteWriter(third.id,{state:'cancelled'});
  assert.deepEqual((await read()).remoteWriterRequests,[finished,failed,cancelled].map(item=>({...item,provider:'Claude cloud'})));
  assert.throws(()=>queue.reportRemoteWriter(finished.id,{state:'cancelled'}),/finished/);
  const reason='The Claude cloud writer exceeded its invocation deadline';
  const expired=queue.reportRemoteWriter(finished.id,{state:'cancelled',reason},undefined,Date.now(),'expired');
  assert.equal(expired.state,'cancelled');
  assert.equal(expired.reason,reason);
  assert.deepEqual((await read()).remoteWriterRequests,[expired,failed,cancelled].map(item=>({...item,provider:'Claude cloud'})));
});

// #619: the detail panels show recorded spend per goal, per ticket and per repair round.
test('the dashboard carries recorded spend per goal, ticket and repair round',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-spend-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'fixture',repo,target:'main',checks:[]});
  const intake=store.createIntake('fixture','Deliver the export');
  const scope={state:normalizedCostState(state),project:'fixture',repository:repo,goal:intake.id,role:'developer' as const};
  const ledger=new CostLedger(costLedgerFile(state));
  const now=new Date().toISOString();
  try{
    ledger.record(randomUUID(),{...scope,role:'orchestrator'},'claude',{},now,[{input:100,output:20,cached:0,cacheCreation:0,model:'claude-sonnet-5-5'}],undefined,undefined,true);
    ledger.record(randomUUID(),{...scope,ticket:'outcome'},'claude',{},now,[{input:1000,output:200,cached:0,cacheCreation:0,model:'claude-sonnet-5-5'}],undefined,undefined,true);
    ledger.record(randomUUID(),{...scope,ticket:'outcome',repair:1},'claude',{},now,[{input:400,output:100,cached:0,cacheCreation:0,model:'claude-sonnet-5-5'}],undefined,undefined,true);
    ledger.record(randomUUID(),{...scope,ticket:'outcome',repair:2},'claude',{},now,[]);
  }finally{ledger.close();}
  const data=new DashboardData(state,context.temporalUi,'',()=>undefined);
  data.observeTemporal=async()=>{};
  const spend=data.spendByGoal(store,store.intakes(),Date.now());
  const recorded=spend?.[intake.id];
  assert.equal(recorded?.spend.tokens,1820);
  assert.equal(recorded?.spend.inFlight,1,'the running repair has not reported yet');
  const ticket=recorded?.tickets.find(item=>item.ticket==='outcome');
  assert.equal(ticket?.spend.tokens,1700);
  assert.deepEqual(ticket?.repairs.map(({round,spend})=>[round,spend.tokens,spend.inFlight]),[[1,500,0],[2,0,1]]);
  assert.ok(ticket!.spend.usd>0,'dollars are estimated from list prices');
  // The view model hands the same numbers to the goal and its ticket.
  const view=dashboardView([goalView(goal({id:intake.id,outcomes:[outcome({key:'outcome',events:[event('Working',2)]})]}),NOW)],{...context,spend});
  const shown=view.running[0]!;
  assert.equal(shown.spend?.tokens,1820);
  assert.deepEqual(shown.outcomes[0]!.spend?.repairs.map(item=>item.round),[1,2]);
  const none=dashboardView([goalView(goal({id:'other',outcomes:[outcome({key:'outcome',events:[event('Working',2)]})]}),NOW)],{...context,spend});
  assert.equal(none.running[0]!.spend,undefined);
  assert.equal(none.running[0]!.outcomes[0]!.spend,undefined);
});

// Public #64: a settled plan whose start ended shows "Delivery admission stalled" and offers the start that works.
test('a settled plan whose start ended offers a start in the dashboard and in the planning hold (public #64)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-start-ended-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'fixture',repo,target:'main',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const {deliveryStartAgain}=await import('../src/project/delivery-start.ts');
  const draft=store.createIntake('fixture','Deliver it');
  const ended=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,start:false,temporalBackend:{commands:{},frozenPermissions:true},
    brief:{outcome:caseOutcome('Deliver it','Verified'),acceptance:['Verified'],dependencies:[]},
    messages:[...draft.messages,{role:'assistant',content:'Settled. Starting delivery now.',ownerPending:false}],
    deliveryStartFailure:deliveryStartAgain(draft.id,'The worker is unreachable.')});
  const data=new DashboardData(state,context.temporalUi,'',()=>undefined);
  data.observeTemporal=async()=>{};
  t.after(()=>data.close());
  const view=await data.refresh(undefined,undefined,{readOnly:true});
  const goal=view.needsYou.find(item=>item.id===ended.id);
  assert.equal(goal?.step,'Delivery admission stalled');
  assert.match(goal?.reason??'',/crucible run --intake /);
  assert.deepEqual(ownerCases(goal!).flatMap(card=>card.controls.map(control=>control.label)).sort(),['Discard','Run again']);
  // The watcher raises one planning event for it, with a hold a start answer can name.
  const {watchObservation,planningWatchHold}=await import('../src/superagent/watch-events.ts');
  const candidate=watchObservation(view).candidates.find(item=>item.holdType==='planning'&&item.event.goal===ended.id);
  assert.equal(candidate?.hold,planningWatchHold(ended.id,ended.messages.length-1,ended.messages.at(-1)!.content));
});

test('the worker recovers stalled delegation on its route and the dashboard offers one way back',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-delegation-recovery-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'fixture',repo,target:'main',checks:[],stall:{activityMinutes:1}});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const binding={namespace:'fixture',taskQueue:'fixture',address:'127.0.0.1:7233'};
  const draft=(kind:'local'|'unissued'|'missing'|'matching'|'mismatched'|'unavailable'|'recent'|'queued')=>{
    const intake=store.createIntake('fixture','Deliver '+kind);
    const planning={...binding,revision:intake.revision,workflowType:'intakeTurnWorkflow' as const,fingerprint:'planning'};
    const turn=store.recordTemporalAdmission(intake.id,planning);
    assert.ok(store.claimTemporalStart(intake.id,turn.workflowId));
    const age=kind==='recent'||kind==='queued'?0:kind==='missing'?2*60_000:9*60*60_000;
    const time=(Date.now()-age).toString(16).padStart(12,'0');
    store.recordTemporalAdmission(intake.id,planning,time.slice(0,8)+'-'+time.slice(8)+'-7000-8000-000000000000');
    const settled=store.updateIntake(intake.id,intake.revision,{ready:true,pending:false,start:true,
      temporalBackend:{commands:{},frozenPermissions:true},
      brief:{outcome:caseOutcome('Deliver '+kind,'Verified'),acceptance:['Verified'],dependencies:[]}});
    if(kind!=='local'&&kind!=='recent'){
      const admission=store.recordTemporalAdmission(intake.id,{...binding,revision:settled.revision,
        workflowType:'goalWorkflow',fingerprint:'delivery'});
      assert.equal(admission.startIssued,false);
      if(kind!=='unissued'&&kind!=='queued'){
        assert.ok(store.claimTemporalStart(intake.id,admission.workflowId));
        store.updateIntake(intake.id,settled.revision,{deliveryStartAt:Date.now()-age});
      }
    }
    return store.intake(intake.id);
  };
  const local=draft('local'),unissued=draft('unissued'),missing=draft('missing'),matching=draft('matching'),mismatched=draft('mismatched');
  const unavailable=draft('unavailable'),recent=draft('recent'),queued=draft('queued');
  const runId=randomUUID();
  let routeUnavailable=true;
  const client={options:{namespace:binding.namespace},connection:{options:{address:binding.address}},
    withDeadline:(_deadline:number,read:()=>unknown)=>read(),
    getHandle:(workflowId:string)=>({describe:async()=>{
      if(workflowId===missing.temporalAdmission?.workflowId)throw new WorkflowNotFoundError('missing',workflowId,undefined);
      if(workflowId===unavailable.temporalAdmission?.workflowId){
        if(routeUnavailable)throw Error('Fixture connection failed');
        throw new WorkflowNotFoundError('missing',workflowId,undefined);
      }
      assert.ok([matching.temporalAdmission?.workflowId,mismatched.temporalAdmission?.workflowId].includes(workflowId),workflowId);
      return {workflowId,runId,type:'goalWorkflow',taskQueue:binding.taskQueue,
        memo:{assignmentFingerprint:workflowId===matching.temporalAdmission?.workflowId?'delivery':'different'}};
    }})} as unknown as WorkflowClient;
  const data=new DashboardData(state,context.temporalUi,'',()=>undefined);
  data.observeTemporal=async()=>{};
  const read=()=>data.refresh(undefined,undefined,{readOnly:true});
  const before=await read();
  const queuedGoal=before.running.find(goal=>goal.id===queued.id);
  assert.equal(queuedGoal?.step,'Delivery not started yet');
  assert.equal(queuedGoal?.pipeline[1]?.state,'todo');
  assert.deepEqual(queuedGoal?.actions,['cancel']);
  assert.equal(nowBoard(before,projectBlocks(before)).flatMap(section=>section.rows)
    .find(row=>row.goal?.id===queued.id)?.currentStep,'Delivery not started yet');
  for(const [intake,step] of [[local,'Delivery admission stalled'],[unissued,'Delivery admission stalled'],
    [missing,'Delivery start unconfirmed']] as const){
    assert.ok(!before.running.some(goal=>goal.id===intake.id));
    assert.equal(before.needsYou.find(goal=>goal.id===intake.id)?.step,step);
  }
  const {auditConsistency}=await import('../src/install/consistency-audit.ts');
  const audit=await auditConsistency(store,{offline:true});
  const localFinding=audit.findings.find(finding=>finding.line.includes(local.id));
  assert.match(localFinding?.line??'',/delivery admission stalled/i);
  assert.match(audit.findings.find(finding=>finding.line.includes(unissued.id))?.line??'',/delivery admission stalled/i);
  assert.ok(localFinding?.repair);
  assert.equal(await localFinding.repair(),true);
  assert.equal(await localFinding.repair(),false);
  assert.ok(audit.findings.some(finding=>finding.line.includes(missing.id)));
  assert.ok(!audit.findings.some(finding=>finding.line.includes(recent.id)));
  const {recoverPlanningTurns}=await import('../src/temporal/planning-recovery.ts');
  const signal=new AbortController().signal;
  await recoverPlanningTurns(store,client,{...binding,taskQueue:'other'},signal);
  assert.equal(store.intake(matching.id).temporalAdmission?.runId,undefined);
  t.mock.method(console,'warn',()=>{});
  await recoverPlanningTurns(store,client,binding,signal);
  assert.equal(store.intake(matching.id).temporalAdmission?.runId,runId);
  assert.equal(store.intake(mismatched.id).temporalAdmission,undefined);
  assert.match(store.intake(mismatched.id).deliveryStartFailure??'',/did not match/);
  assert.deepEqual(store.intake(unavailable.id),unavailable);
  const view=await read();
  const board=nowBoard(view,projectBlocks(view));
  for(const [intake,step] of [[local,'Delivery admission stalled'],[unissued,'Delivery admission stalled'],
    [missing,'Delivery never started']] as const){
    const rows=view.needsYou.filter(goal=>goal.id===intake.id);
    assert.equal(rows.length,1);
    assert.equal(rows[0]?.step,step);
    assert.equal(rows[0]?.since,undefined);
    assert.deepEqual(ownerCases(rows[0]!).flatMap(card=>card.controls.map(control=>control.label)).sort(),['Discard','Run again']);
    assert.ok(!view.running.some(goal=>goal.id===intake.id));
    assert.deepEqual(board.find(section=>section.id==='needs')?.rows.filter(row=>row.goal?.id===intake.id)
      .map(row=>[row.currentStep,row.chip.label]),[[step,step]]);
  }
  const cancelDraft=draft('local'),discardDraft=draft('local');
  const cli=(...args:string[])=>spawnSync(process.execPath,['--no-warnings',fileURLToPath(new URL('../src/cli.ts',import.meta.url)),
    ...args,'--state',state],{cwd:state,encoding:'utf8',windowsHide:true,timeout:15_000,
    env:{...process.env,LOCALAPPDATA:state,USERPROFILE:state,HERDR_FACTORY_DASHBOARD:'off'}});
  const status=cli('status','--intake',queued.id);
  assert.equal(status.status,0,status.stderr);
  assert.equal(JSON.parse(status.stdout).diagnostic,'Delivery not started yet');
  const conversation=cli('conversation',queued.id);
  assert.equal(conversation.status,0,conversation.stderr);
  assert.equal(JSON.parse(conversation.stdout).status.diagnostic,'Delivery not started yet');
  const cancelledUnissued=cli('cancel','--intake',unissued.id);
  assert.equal(cancelledUnissued.status,0,cancelledUnissued.stderr);
  assert.equal(JSON.parse(cancelledUnissued.stdout).status,'cancelled-before-delivery-started');
  const cancelledQueued=cli('cancel','--intake',queued.id);
  assert.equal(cancelledQueued.status,0,cancelledQueued.stderr);
  assert.equal(JSON.parse(cancelledQueued.stdout).status,'cancelled-before-delivery-started');
  assert.equal(store.claimTemporalStart(queued.id,queued.temporalAdmission!.workflowId),false);
  assert.equal(deliveryState(store.intake(queued.id)).kind,'ended');
  assert.equal(cli('discard',queued.id).status,0);
  const cancelledIssued=cli('cancel','--intake',missing.id);
  assert.equal(cancelledIssued.status,0,cancelledIssued.stderr);
  assert.equal(JSON.parse(cancelledIssued.stdout).status,'delivery-never-started');
  const cancelled=cli('cancel','--intake',cancelDraft.id);
  assert.equal(cancelled.status,0,cancelled.stderr);
  assert.equal(JSON.parse(cancelled.stdout).status,'cancelled-before-delivery-started');
  assert.equal(cli('discard',cancelDraft.id).status,0);
  const discarded=cli('discard',discardDraft.id);
  assert.equal(discarded.status,0,discarded.stderr);
  assert.ok(store.intake(discardDraft.id).dashboardDismissedAt);
  for(const intake of [local,unissued,mismatched])
    assert.equal((await retireIntake(store,store.intake(intake.id),'discard')).ok,true);
  routeUnavailable=false;
  await recoverPlanningTurns(store,client,binding,signal);
  assert.equal((await retireIntake(store,store.intake(unavailable.id),'discard')).ok,true);
  const savedTicket={intake:missing.id,outcome:'outcome',title:'Retained ticket',reason:'Tracker disabled'};
  assert.ok(store.claimTicket(savedTicket));
  const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href);
  const retriedRun=randomUUID();
  const launch=async(args:string[])=>{
    assert.deepEqual(args,['delegate',missing.id,String(store.intake(missing.id).revision)]);
    const retryClient={options:client.options,connection:client.connection,
      start:async(type:string,request:{workflowId:string;taskQueue:string;memo:unknown})=>({
        describe:async()=>({...request,type,runId:retriedRun}),
      }),getHandle:()=>({})};
    await delegateTemporalIntake(store,state,args[1],Number(args[2]),async()=>binding,retryClient);
  };
  const retry=await performAction(state,{kind:'retry',intake:missing.id},{launch});
  assert.equal(retry.ok,true,retry.message);
  const retried=store.intake(missing.id);
  assert.equal(retried.deliveryStartFailure,undefined);
  assert.equal(retried.temporalAdmission?.runId,retriedRun);
  assert.notEqual(retried.temporalAdmission?.workflowId,missing.temporalAdmission?.workflowId);
  assert.deepEqual(store.tickets(missing.id),[savedTicket]);
  store.updateIntake(recent.id,recent.revision,{start:false});
  assert.deepEqual((await auditConsistency(store,{offline:true})).findings,[]);
});

test('delivery state and cancellation follow the retained start and run records',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-delivery-cancel-'));
  const {repo}=fixtureGit(root);
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const project={id:'fixture',repo,target:'main',checks:[],stall:{activityMinutes:1}};
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const address='127.0.0.1:7233',namespace='fixture',taskQueue='fixture',fingerprint='fixture';
  const {readGoalPlan}=await import('../src/temporal/goal-preparation.ts');
  const executions=new Map<string,{runId:string;status:{name:string}}>();
  const cancellations:string[]=[];
  t.mock.method(Connection.prototype,'ensureConnected',async()=>{});
  t.mock.method(WorkflowClient.prototype,'getHandle',(workflowId:string,runId?:string)=>({
    describe:async()=>{
      const execution=executions.get(workflowId);
      if(!execution)throw new WorkflowNotFoundError('missing',workflowId,runId);
      return {...execution,workflowId,type:'goalWorkflow',taskQueue,memo:{assignmentFingerprint:fingerprint}};
    },
    cancel:async()=>{
      const execution=executions.get(workflowId)!;
      assert.equal(runId,execution.runId);
      execution.status={name:'CANCELLED'};
      cancellations.push(workflowId);
    },
  }));
  for(const [kind,exists] of [
    ['queued',false],['starting',false],['starting',true],['never-started',false],['never-started',true],
    ['running',true],['ended',true],
  ] as const){
    const draft=store.createIntake(project.id,'Deliver a fixture');
    const ready=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,
      brief:{outcome:'Deliver fixture',acceptance:['Verified'],dependencies:[]}});
    const route=store.temporalRouteForIntake(draft.id)!;
    const goal=JSON.stringify({intake:ready,route}),manifest={path:join(root,draft.id+'.json'),
      sha256:createHash('sha256').update(goal).digest('hex')};
    writeFileSync(manifest.path,goal);
    store.bindTemporalGoalManifest(draft.id,ready.revision,manifest.path,manifest.sha256,route.attempt);
    const request={address,namespace,taskQueue,fingerprint,revision:ready.revision,workflowType:'goalWorkflow' as const};
    const admission=store.recordTemporalAdmission(draft.id,request);
    const id=admission.workflowId,runId=randomUUID();
    if(kind!=='queued')assert.ok(store.claimTemporalStart(draft.id,id));
    if(kind==='never-started')store.updateIntake(draft.id,ready.revision,{deliveryStartAt:Date.now()-60_000});
    if(exists)executions.set(id,{runId,status:{name:kind==='ended'?'COMPLETED':'RUNNING'}});
    if(kind==='running'||kind==='ended')store.recordTemporalAdmission(draft.id,request,runId);
    const current=store.intake(draft.id);
    const observed=kind==='ended'?{runId,status:'COMPLETED'}:undefined;
    assert.equal(deliveryState(current,project,Date.now(),observed).kind,kind);
    if(kind==='ended')assert.equal(deliveryState(current,project,Date.now(),{runId:'other',status:'COMPLETED'}).kind,'running');
    if(kind==='starting'){
      assert.equal(deliveryState(current,project,current.deliveryStartAt!+59_999).kind,'starting');
      assert.equal(deliveryState(current,project,current.deliveryStartAt!+60_000).kind,'never-started');
    }

    const result=await requestTemporalControl(store,draft.id,address,{kind:'cancel'});
    assert.ok(result&&typeof result==='object'&&'status' in result);
    assert.equal(result.status,kind==='ended'?'already-ended':exists?'cancellation-requested':
      kind==='queued'?'cancelled-before-delivery-started':'delivery-never-started');
    const settled=store.intake(draft.id);
    const execution=executions.get(id);
    assert.equal(deliveryState(settled,project,Date.now(),execution&&{runId,status:execution.status.name}).kind,'ended');
    assert.equal(cancellations.includes(id),exists&&kind!=='ended');
    assert.equal(settled.temporalAdmission?.cancelStartRequested,undefined);
    assert.equal(store.claimTemporalStart(draft.id,id),false);
    if(!exists)await assert.rejects(readGoalPlan(manifest,true),/start is no longer admitted/);
  }
  const {auditConsistency}=await import('../src/install/consistency-audit.ts');
  assert.deepEqual((await auditConsistency(store,{offline:true})).findings,[]);
});

test('consistency audit keeps delivery receipts and recognizes their changes on target or main',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-audit-delivery-'));
  const {repo,git}=fixtureGit(state);
  const command=new GitDelivery();
  const base=await command.target({repo,target:'main'});
  writeFileSync(join(repo,'delivered.txt'),'Verified change\n');
  git('add','delivered.txt');
  git('commit','-m','Original delivery');
  const delivered=await command.target({repo,target:'main'});
  const tree=await command.command(repo,'rev-parse',delivered+'^{tree}');
  const equivalent=await command.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid',
    'commit-tree',tree,'-p',base,'-m','Equivalent delivery');
  git('branch','release',base);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'fixture',repo,target:'release',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const draft=store.createIntake('fixture','Deliver the fixture change.');
  const intake=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,
    brief:{outcome:'Deliver fixture',acceptance:['The change is in Git'],dependencies:[]}});
  const run=randomUUID();
  const request={revision:intake.revision,namespace:'fixture',taskQueue:'fixture',workflowType:'goalWorkflow' as const,fingerprint:'fixture'};
  const admission=store.recordTemporalAdmission(intake.id,request);
  assert.equal(store.claimTemporalStart(intake.id,admission.workflowId),true);
  store.recordTemporalAdmission(intake.id,request,run);
  const directory=join(state,'native',intake.id,'artifacts','temporal-'+admission.revision,'ticket','verifier');
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(dirname(directory),'outcome-key.txt'),'outcome');
  writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:'verifier',directory,agent:{role:'verifier'},
    stdin:'Verify the fixture.\n\nVerification candidate:\n'+JSON.stringify({candidate:delivered})}));
  const {auditConsistency}=await import('../src/install/consistency-audit.ts');
  const reports=join(state,'dashboard','retained-reports.json');
  mkdirSync(dirname(reports));
  const workflowId=admission.workflowId+'/outcome/outcome';
  const retain=(evidenceDirectory?:string,publication?:string)=>writeFileSync(reports,JSON.stringify({[run]:{value:{
    runId:run,status:'COMPLETED',receipts:[{key:'outcome',status:'Delivered',workflowId,evidenceDirectory}],
    ...(publication?{progress:[{key:'outcome',workflowId,executionStatus:'COMPLETED',
      events:[{stage:'Delivered',candidate:publication}]}]}:{}),
  }}}));
  retain();
  const unverified=await auditConsistency(store,{offline:true});
  assert.deepEqual(unverified.findings,[]);
  assert.match(unverified.unavailable[0]??'',/delivery not verifiable/i);
  retain(directory);
  await assertFixtureConsistency(store,undefined,repo);
  retain(undefined,delivered);
  await assertFixtureConsistency(store,undefined,repo);
  retain(directory);
  const settlement={outcome:'Delivered' as const,commit:delivered,closed:true,at:'2026-01-15T12:00:00.000Z'};
  assert.equal(store.claimTicket({intake:intake.id,outcome:'outcome',title:'Fixture delivery',settlement}),true);
  await assertFixtureConsistency(store,undefined,repo);
  git('update-ref','refs/heads/main',base,delivered);
  git('update-ref','refs/heads/release',delivered,base);
  await assertFixtureConsistency(store,undefined,repo);
  git('update-ref','refs/heads/release',base,delivered);
  git('update-ref','refs/heads/main',equivalent,base);
  assert.notEqual(equivalent,delivered);
  await assertFixtureConsistency(store,undefined,repo);
  git('update-ref','refs/heads/main',base,equivalent);
  try{
    const {findings}=await auditConsistency(store);
    assert.deepEqual(findings.map(({kind})=>kind),['delivery-missing']);
    assert.equal(findings[0]?.repair,undefined);
    assert.deepEqual(store.tickets(intake.id)[0]?.settlement,settlement);
  }finally{git('update-ref','refs/heads/main',equivalent,base);}
});

test('superagent claim and completion retry after a stop before local apply and close the dashboard warning',async t=>{
  const {superagentWarnings}=await import(new URL('../tools/dashboard/superagent-view.js',import.meta.url).href);
  const state=mkdtempSync(join(tmpdir(),'hf-audit-watch-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),actor={name:'lookout',run:randomUUID()};
  const withQueue=<T>(fn:(queue:WatchQueue)=>T)=>{
    const queue=new WatchQueue(state,{autoOwnerWake:false});
    try{return fn(queue);}finally{queue.close();}
  };
  const publish=(queue:WatchQueue,kind:'banner'|'escalation',time:number,relatedEvent?:string)=>{
    queue.observe({time:new Date(time).toISOString(),complete:true,active:[],uncertain:[],candidates:[{
      key:kind,event:{kind,project:null,goal:null,ticket:null,reason:'Fixture warning',relatedEvent},
    }]});
    return queue.superagents.snapshot(time).events.find(item=>item.event.kind===kind)!.event.id;
  };
  const {source,escalation}=withQueue(queue=>{
    queue.installSuperagent({name:actor.name,credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),tool:'codex',...limits},now);
    const source=publish(queue,'banner',now);
    return {source,escalation:publish(queue,'escalation',now+1,source)};
  });
  const stopBeforeApply=async(operation:'claim'|'complete',time:number)=>{
    const child=spawn(process.execPath,[fileURLToPath(new URL('./fixtures/superagent-before-apply.mjs',import.meta.url)),
      state,source,operation,actor.run,String(time)],{windowsHide:true,stdio:['ignore','pipe','inherit']});
    const closed=once(child,'close');
    try{
      const observed=once(child.stdout,'data').then(([data])=>String(data).trim());
      assert.equal(await Promise.race([observed,closed]),'before-apply');
    }finally{child.kill();await closed;}
  };
  await stopBeforeApply('claim',now+2);
  assert.equal(withQueue(queue=>queue.superagents.snapshot(now+2).events.find(item=>item.event.id===source)?.claim),undefined);
  const claim=withQueue(queue=>queue.superagents.claim(source,actor,now+3));
  assert.equal(claim.name,actor.name);
  assert.equal(withQueue(queue=>superagentWarnings(()=>null,queue.superagents.snapshot(now+3)).length),1);
  await stopBeforeApply('complete',now+4);
  assert.equal(withQueue(queue=>queue.superagents.snapshot(now+4).events.find(item=>item.event.id===source)?.status),'claimed');
  withQueue(queue=>queue.superagents.complete(source,actor,'Checked the fixture.',now+4));
  withQueue(queue=>{
    const snapshot=queue.superagents.snapshot(now+5);
    assert.equal(snapshot.events.find(item=>item.event.id===escalation)?.status,'handled');
    assert.equal(superagentWarnings(()=>null,snapshot).length,0);
    assert.throws(()=>queue.superagents.complete(source,actor,'Checked the fixture.',now+5),/Claim this event/);
    assert.equal(queue.superagents.log(actor.name).filter(item=>item.action==='claim'&&item.result==='ok').length,1);
    assert.equal(queue.superagents.log(actor.name).filter(item=>item.action==='complete'&&item.result==='handled').length,1);
  });
  await assertFixtureConsistency(store);
});

test('the dashboard clears an escalated warning when its source hold closes',async t=>{
  const {superagentWarnings}=await import(new URL('../tools/dashboard/superagent-view.js',import.meta.url).href);
  const state=mkdtempSync(join(tmpdir(),'hf-closed-escalation-'));
  const store=new FactoryStore(join(state,'factory.sqlite')),queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();store.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now();
  queue.installSuperagent({name:'lookout',credential:randomUUID(),tokenHash:hashSuperagentToken('lookout'),
    tool:'codex',events:['needs-owner'],...limits},now);
  const observe=(offset:number,candidates:WatchCandidate[])=>
    queue.observe({time:new Date(now+offset).toISOString(),complete:true,active:['goal'],uncertain:[],candidates});
  const hold:WatchCandidate={key:'hold',hold:'H1',stable:true,event:{kind:'needs-owner',goal:'goal',project:null,ticket:null,reason:'Decide'}};
  observe(0,[hold]);
  const source=queue.wakeEventsAfter(0).events[0]!;
  observe(1,[hold,{key:'escalation',event:{...hold.event,kind:'escalation',relatedEvent:source.id}}]);
  const warnings=()=>superagentWarnings(()=>null,queue.superagents.snapshot(now+2));
  assert.equal(warnings().length,1);
  observe(2,[]);
  assert.equal(warnings().length,0);
  await assertFixtureConsistency(store);
});

test('the watcher retains and clears each stall episode and projects its evidence to Needs you', async t=>{
  const start=Date.UTC(2026,0,15,12);
  const at=(minutes:number)=>new Date(start+minutes*60_000).toISOString();
  const view=structuredClone(fixtureStates(start).running!);
  const goal=view.running[0]!;
  const outcome=goal.outcomes[0]!;
  outcome.ticket={label:'#31',title:'Watch stall evidence',url:'https://example.test/tickets/31'};
  const state=mkdtempSync(join(tmpdir(),'hf-watch-stalls-'));
  let queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  queue.register({name:'reader',events:['needs-owner']});
  const shared={attempt:'attempt-1',outcome:outcome.key,since:at(0)};
  const cases=[
    {sample:{...shared,case:'stranded',step:'Dispatching tickets',waitsFor:'Work to resume on open tickets'},limit:0},
    {sample:{...shared,case:'ci',step:'Waiting for CI',waitsFor:'Check for candidate',provider:'absent',timeoutAt:at(60)},limit:20},
    {sample:{...shared,case:'resource',step:'Waiting for machine slot',waitsFor:'Check held by PID 123'},limit:30},
    {sample:{...shared,case:'activity',step:'Running check',waitsFor:'Output or a state change'},limit:45},
  ] as const;
  const poll=(minutes:number,samples:StallSample[],thresholds?:StallSettings)=>{
    const snapshot={...view,at:at(minutes)};
    queue.observe(watchObservation(snapshot,undefined,new Map([[goal.id,{samples,thresholds}]])));
    return snapshot;
  };
  const events=()=>queue.wakeEventsAfter(0).events.filter(event=>String(event.kind)==='stalled');
  const wait=()=>queue.wait('reader',{timeoutMs:0});
  const checkCard=(snapshot:typeof view,summary:string)=>{
    const projected=withStallNotices(snapshot,queue.openStalls());
    assert.ok(projected.banners.includes(summary));
    const card=projected.needsYou.flatMap(ownerCases).find(card=>card.content.summary===summary);
    assert.equal(card?.outcome?.key,outcome.key);
    assert.deepEqual(card?.controls,[]);
    assert.equal(projected.running[0],snapshot.running[0]);
    const board=nowBoard(projected,projectBlocks(projected));
    assert.equal(board.find(section=>section.id==='running')?.rows.find(row=>row.goal?.id===goal.id)?.chip.label,'Stuck');
    assert.ok(!board.find(section=>section.id==='needs')?.rows.some(row=>row.goal?.id===goal.id));
  };
  let count=0;
  for(const {sample,limit} of cases){
    if(limit)poll(limit,[sample]);
    assert.equal(events().length,count);
    const snapshot=poll(limit+1,[sample]);
    assert.equal(events().length,++count,sample.case);
    const raised=await wait();
    assert.equal(raised?.ticket,'#31');
    assert.deepEqual(raised?.stall,{case:sample.case,step:sample.step,since:at(0),waitsFor:sample.waitsFor});
    assert.equal(queue.ownerWakeTarget(raised!.id).event,raised!.id);
    checkCard(snapshot,raised!.reason);
    queue.close();
    queue=new WatchQueue(state,{autoOwnerWake:false});
    poll(limit-1,[]);
    checkCard(snapshot,raised!.reason);
    poll(limit+2,[{...sample,since:undefined,provider:undefined}]);
    poll(limit+3,[sample]);
    assert.equal(events().length,count);
    checkCard(snapshot,raised!.reason);
    const cleared=poll(limit+4,[]);
    assert.deepEqual(withStallNotices(cleared,queue.openStalls()).needsYou,view.needsYou);
    poll(limit+5,[sample]);
    assert.equal(events().length,++count);
    assert.notEqual((await wait())?.id,raised!.id);
    poll(limit+6,[]);
  }
  const ci=cases[1].sample;
  poll(59,[{...ci,provider:'active'}]);
  assert.equal(events().length,count);
  poll(61,[{...ci,provider:'active'}]);
  assert.equal(events().length,++count);
  poll(62,[]);
  poll(64,[{...ci,since:at(62),timeoutAt:at(122)}],{ciMinutes:1});
  assert.equal(events().length,++count);
  poll(65,[]);
  poll(66,[{...cases[2].sample,since:at(64)},{...cases[3].sample,since:at(64)}],{resourceMinutes:1,activityMinutes:1});
  assert.equal(events().length,count+2);
  const first=queue.openStalls().find(({event})=>event.stall?.case==='activity')!.event;
  queue.close();
  queue=new WatchQueue(state,{autoOwnerWake:false});
  const second=poll(120,[{...cases[3].sample,since:at(70)}]);
  assert.equal(queue.openStalls().length,1);
  const resumed=queue.openStalls()[0]!.event;
  assert.notEqual(resumed.id,first.id);
  assert.equal(resumed.stall?.since,at(70));
  checkCard(second,resumed.reason);
  poll(121,[{...cases[3].sample,since:undefined}]);
  poll(122,[{...cases[3].sample,since:at(70)}]);
  assert.equal(queue.openStalls()[0]?.event.id,resumed.id);
  queue.register({name:'observer'});
  assert.equal(queue.acknowledge('observer',resumed.id),true);
  assert.deepEqual(withStallNotices(second,queue.openStalls()).banners,second.banners);
  assert.ok(queue.wakeEventsAfter(0).events.some(event=>event.id===resumed.id));
});

test('connected superagent chat reports send failure and keeps the owner phone deadline after delivery',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-chat-phones-'));
  const start=Date.UTC(2026,0,15,12);
  const view=structuredClone(fixtureStates(start).running!);
  const goal=view.running[0]!;
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  let now=start;
  t.mock.method(Date,'now',()=>now);
  const sent:string[]=[];
  const phones=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,send:async (_device,message)=>{sent.push(message.body);return 201;}});
  const phone=phones.subscribe({endpoint:'https://fcm.googleapis.com/fcm/send/chat-phone',keys:{
    auth:randomBytes(16).toString('base64url'),p256dh:createECDH('prime256v1').generateKeys().toString('base64url'),
  }});
  phones.setKinds(phone,['needs-owner','escalation']);
  const actor={name:'lookout',run:randomUUID()};
  queue.installSuperagent({name:actor.name,credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),tool:'claude',
    project:goal.project,events:['needs-owner'],...limits},now);
  const sample:StallSample={case:'activity',attempt:'developer',outcome:goal.outcomes[0]!.key,step:'Developing',
    since:new Date(now-46*60_000).toISOString(),waitsFor:'Waiting for output or a state change.'};
  const poll=(samples:StallSample[])=>{
    queue.reportDetector();
    queue.observe(watchObservation({...view,at:new Date(now).toISOString()},undefined,new Map([[goal.id,{samples}]])));
    phones.observe(queue);
  };
  queue.connectSuperagentChat(actor,'owner-chat');
  t.mock.method(queue,'verifyHooks',async()=>true);
  const {WatchDelivery}=await import('../src/superagent/watch-delivery.ts');
  const {renderSuperagentPage}=await import(new URL('../tools/dashboard/superagent-view.js',import.meta.url).href);
  let failure:string|undefined='Message held by permission mode.';
  const chatMessages:string[]=[];
  const delivery=new WatchDelivery(queue,{now:()=>now,retryMs:10,sendChat:async(_session,text)=>{
    chatMessages.push(text);
    return failure;
  }});
  t.after(async()=>{await delivery.stop();phones.close();queue.close();rmSync(state,{recursive:true,force:true});});
  poll([sample]);
  const event=queue.openStalls()[0]!.event;
  assert.equal(queue.superagents.event(event.id,actor,now).event.kind,'stalled');
  await delivery.pump();
  const render=()=>{
    let contents:unknown[]=[];
    const page={dataset:{},ownerDocument:{activeElement:null},contains:()=>false,querySelector:()=>null,querySelectorAll:()=>[],
      replaceChildren:(...children:unknown[])=>{contents=children;}};
    renderSuperagentPage(page,queue.superagents.snapshot(now),false,{},
      {h:(_tag:string,_attrs:unknown,...children:unknown[])=>children,kept:(_key:string,_attrs:unknown,...children:unknown[])=>children});
    return contents.flat(Infinity).filter(value=>typeof value==='string');
  };
  assert.ok(render().includes('chat unreachable: Message held by permission mode.'));
  failure=undefined;
  now+=10;
  await delivery.pump();
  const recovered=render();
  assert.ok(recovered.includes('owner-chat'));
  assert.ok(recovered.includes('Chat connected'));
  assert.ok(!recovered.includes('chat unreachable: Message held by permission mode.'));
  queue.connectSuperagentChat(actor,'new-owner-chat');
  failure='Claude Code SendMessage addressed a different session.';
  await delivery.pump();
  const replacement=chatMessages.at(-1);
  assert.match(replacement??'',/was replaced.*\(event [^)]+\)/);
  assert.ok(render().includes('Previous chat owner-chat unreachable: '+failure));
  assert.ok(render().includes('Chat connected'));
  failure=undefined;
  now+=10;
  await delivery.pump();
  assert.equal(chatMessages.at(-1),replacement);
  assert.ok(!render().some(value=>value.startsWith('Previous chat owner-chat unreachable:')));
  assert.equal(queue.superagents.ownerEvent(goal.id,goal.outcomes[0]!.key,undefined,undefined,now),undefined);
  assert.equal(queue.ownerWakeTarget(event.id).event,null);
  assert.equal((await phones.deliver()).sent,0);
  now=start+limits.pickupMs;
  queue.tickSuperagent(now);
  phones.observe(queue);
  const wake=queue.ownerWakeTarget(event.id).event!;
  assert.notEqual(wake,event.id);
  assert.deepEqual(queue.superagents.event(wake,undefined,now).event.stall,event.stall);
  assert.equal((await phones.deliver()).sent,1);
  assert.equal(sent.length,1);
});

test('a connected chat whose session cannot be found shows as unreachable with one warning and the reconnect command',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-chat-missing-'));
  const start=Date.UTC(2026,0,15,12);
  const view=structuredClone(fixtureStates(start).running!);
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  let now=start;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(queue,'verifyHooks',async()=>true);
  const actor={name:'lookout'};
  queue.installSuperagent({name:actor.name,credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),tool:'claude',
    events:['banner'],...limits},now);
  queue.connectSuperagentChat(actor,'old-chat',undefined,'gone-id');
  const {WatchDelivery}=await import('../src/superagent/watch-delivery.ts');
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const {renderSuperagentPage}=await import(new URL('../tools/dashboard/superagent-view.js',import.meta.url).href);
  const delivery=new WatchDelivery(queue,{now:()=>now,retryMs:10,lookupSessions:async()=>[{id:'other',name:'other-chat'}],
    sendChat:async()=>{throw Error('A session that is not listed is never addressed');}});
  t.after(async()=>{await delivery.stop();queue.close();rmSync(state,{recursive:true,force:true});});
  queue.observe({time:new Date(now).toISOString(),complete:true,active:[],uncertain:[],candidates:[{key:'one',
    event:{kind:'banner',project:null,goal:null,ticket:null,reason:'First event'}}]});
  await delivery.pump();
  const text=(snapshot:ReturnType<typeof queue.superagents.snapshot>)=>{
    let contents:unknown[]=[];
    const page={dataset:{},ownerDocument:{activeElement:null},contains:()=>false,querySelector:()=>null,querySelectorAll:()=>[],
      replaceChildren:(...children:unknown[])=>{contents=children;}};
    renderSuperagentPage(page,snapshot,false,{},
      {h:(_tag:string,_attrs:unknown,...children:unknown[])=>children,kept:(_key:string,_attrs:unknown,...children:unknown[])=>children});
    return contents.flat(Infinity).filter(value=>typeof value==='string') as string[];
  };
  // The first failed send is enough for the page: it no longer claims the chat is connected.
  const page=text(queue.superagents.snapshot(now));
  assert.ok(page.includes('Chat unreachable'));
  assert.ok(!page.includes('Chat connected'));
  assert.ok(page.some(line=>line.includes('crucible superagent connect --as lookout')));
  // One dashboard warning names the failure and the command; the detector sees the same line.
  const dashboard=withSuperagentDashboard(view,queue.superagents.snapshot(now));
  const warnings=dashboard.banners.filter(line=>line.startsWith('Superagent lookout chat is unreachable.'));
  assert.equal(warnings.length,1);
  assert.match(warnings[0]!,/Claude Code session old-chat not found\..*crucible superagent connect --as lookout/);
  assert.deepEqual(queue.chatUnreachableLines(),warnings);
});

test('stall notices use scoped superagent deferral and the existing owner phone category',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-stall-phones-'));
  const start=Date.UTC(2026,0,15,12);
  const view=structuredClone(fixtureStates(start).running!);
  const goal=view.running[0]!;
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  let now=start;
  t.mock.method(Date,'now',()=>now);
  const sent:string[]=[];
  const phones=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,send:async (_device,message)=>{sent.push(message.body);return 201;}});
  t.after(()=>{phones.close();queue.close();rmSync(state,{recursive:true,force:true});});
  const phone=phones.subscribe({endpoint:'https://fcm.googleapis.com/fcm/send/stall-phone',keys:{
    auth:randomBytes(16).toString('base64url'),p256dh:createECDH('prime256v1').generateKeys().toString('base64url'),
  }});
  phones.setKinds(phone,['needs-owner','escalation']);
  const actor={name:'lookout',run:randomUUID()};
  queue.installSuperagent({name:actor.name,credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),tool:'codex',
    project:goal.project,events:['needs-owner'],...limits},now);
  const sample:StallSample={case:'activity',attempt:'developer',outcome:goal.outcomes[0]!.key,step:'Developing',
    since:new Date(now-46*60_000).toISOString(),waitsFor:'Waiting for output or a state change.'};
  const poll=(samples:StallSample[])=>{
    queue.reportDetector();
    queue.observe(watchObservation({...view,at:new Date(now).toISOString()},undefined,new Map([[goal.id,{samples}]])));
    phones.observe(queue);
  };
  queue.superagents.heartbeat(actor,now);
  poll([sample]);
  const event=queue.openStalls()[0]!.event;
  assert.equal(queue.superagents.event(event.id,actor,now).event.kind,'stalled');
  assert.equal((await queue.wait(actor.name,{actor,timeoutMs:0}))?.id,event.id);
  assert.equal(queue.superagents.ownerEvent(goal.id,goal.outcomes[0]!.key,undefined,undefined,now),undefined);
  assert.equal(queue.ownerWakeTarget(event.id).event,null);
  assert.equal((await phones.deliver()).sent,0);
  now+=limits.pickupMs;
  queue.tickSuperagent(now);
  phones.observe(queue);
  const wake=queue.ownerWakeTarget(event.id).event!;
  assert.notEqual(wake,event.id);
  assert.deepEqual(queue.superagents.event(wake,undefined,now).event.stall,event.stall);
  assert.equal((await phones.deliver()).sent,1);
  poll([]);
  now+=60_000;
  poll([sample]);
  assert.equal((await phones.deliver()).sent,1);
  assert.equal(sent.length,2);
});

test('ending a goal withdraws its stall and any pending owner escalation',async t=>{
  for(const ending of ['disappeared','cancelled','completed'] as const)for(const queued of [false,true]){
    await t.test(`${ending} with ${queued?'a queued escalation':'a pickup deadline'}`,async t=>{
      const state=mkdtempSync(join(tmpdir(),'hf-stall-ended-'));
      const start=Date.UTC(2026,0,15,12);
      let now=start;
      t.mock.method(Date,'now',()=>now);
      const view=structuredClone(fixtureStates(start).running!);
      const goal=view.running[0]!;
      const queue=new WatchQueue(state,{autoOwnerWake:false});
      const sent:string[]=[];
      const phones=new OwnerNotifications(dashboardCredentials(state,state),{now:()=>now,send:async (_device,message)=>{sent.push(message.body);return 201;}});
      t.after(()=>{phones.close();queue.close();rmSync(state,{recursive:true,force:true});});
      const phone=phones.subscribe({endpoint:'https://fcm.googleapis.com/fcm/send/ended-stall',keys:{
        auth:randomBytes(16).toString('base64url'),p256dh:createECDH('prime256v1').generateKeys().toString('base64url'),
      }});
      phones.setKinds(phone,['escalation']);
      const actor={name:'lookout',run:randomUUID()};
      queue.installSuperagent({name:actor.name,credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),tool:'codex',
        project:goal.project,events:['needs-owner'],...limits},now);
      queue.superagents.heartbeat(actor,now);
      const sample:StallSample={case:'resource',attempt:'check',step:'Checking',
        since:new Date(now-31*60_000).toISOString(),waitsFor:'Waiting for the check lock.'};
      queue.reportDetector();
      queue.observe(watchObservation({...view,at:new Date(now).toISOString()},undefined,new Map([[goal.id,{samples:[sample]}]])));
      const {event}=queue.openStalls()[0]!;
      assert.equal(queue.ownerWakeTarget(event.id).event,null);
      now+=limits.pickupMs;
      if(queued){
        queue.tickSuperagent(now);
        phones.observe(queue);
        assert.ok(queue.ownerWakeTarget(event.id).event);
      }
      const snapshot={...view,at:new Date(now).toISOString(),running:[],needsYou:[],drafts:[],
        history:ending==='disappeared'?[]:[{...goal,active:false,result:ending,endedAt:new Date(now).toISOString()}]};
      queue.observe(watchObservation(snapshot));
      assert.deepEqual(queue.openStalls(),[]);
      assert.deepEqual(withStallNotices(snapshot,queue.openStalls()),snapshot);
      queue.tickSuperagent(now);
      const events=queue.wakeEventsAfter(0).events;
      assert.equal(events.filter(item=>item.kind==='escalation').length,Number(queued));
      assert.ok(events.some(item=>item.kind==='goal-ended'));
      phones.observe(queue);
      await phones.deliver();
      assert.deepEqual(sent,[]);
    });
  }
});

test('the dashboard stall collector binds current provider, process and goal evidence before the watcher opens a notice',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-stall-evidence-'));
  const {repo}=fixtureGit(state);
  const candidate=await new GitDelivery().command(repo,'rev-parse','HEAD');
  const published='1'.repeat(40);
  const invocation=randomUUID(),runId=randomUUID();
  const directory=join(state,'artifacts'),lockDirectory=join(state,'lock-check');
  mkdirSync(directory);
  mkdirSync(lockDirectory);
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const start=Date.UTC(2026,0,15,12);
  const at=(minutes:number)=>new Date(start+minutes*60_000).toISOString();
  const view=structuredClone(fixtureStates(start).running!);
  const goal=view.running[0]!;
  const outcome=goal.outcomes[0]!;
  outcome.ticket={label:'#31',title:'Watch stall evidence',url:'https://example.test/tickets/31'};
  const report:TemporalReportSnapshot={runId,status:'RUNNING',startedAt:at(0),invocations:[],receipts:[],progress:[]};
  const project=loadProject(join(repo,'crucible.json'),JSON.stringify({id:goal.project,repo:'.',target:'main',checks:[
    {name:'local',executable:process.execPath,args:[]},
    {kind:'ci',name:'remote',provider:'github-actions',branchPrefix:'factory-ci',workflow:'check.yml',
      export:{repository:'example/public-ci',base:'main',author:'CI <ci@example.test>'}},
  ]}));
  const ref=`refs/heads/factory-ci/${invocation}`;
  const ci={sequence:1,revision:0,stage:'Waiting for CI',invocation,directory,candidate,base:candidate,at:at(0),ci:{name:'remote'}};
  const child={key:outcome.key,workflowId:'ticket',runId,revision:0,controlRevision:0,paused:false,executionStatus:'RUNNING',events:[ci]};
  report.progress=[child];
  let provider='active';
  const nonExport=structuredClone(project);
  nonExport.ciChecks=[{kind:'ci',name:'remote',provider:'github-actions',branchPrefix:'factory-ci',workflow:'check.yml',remote:'ci'}];
  await new GitDelivery().command(repo,'remote','add','ci','https://github.com/example/private-ci.git');
  let exported=true;
  const reads:string[]=[];
  const fetcher:typeof fetch=async input=>{
    const url=new URL(String(input));
    reads.push(url.pathname);
    assert.equal(url.hostname,'api.github.com');
    if(url.pathname.includes('/git/matching-refs/'))return Response.json(exported?[{ref,object:{type:'commit',sha:published}}]:[]);
    if(url.searchParams.has('head_sha'))assert.equal(url.searchParams.get('head_sha'),exported?published:candidate);
    assert.equal(url.searchParams.get('branch'),ref.slice('refs/heads/'.length));
    if(provider==='failed')return new Response(null,{status:503});
    if(provider==='incomplete')return Response.json({});
    if(provider==='missing-count')return Response.json({workflow_runs:[]});
    if(provider==='truncated')return Response.json({total_count:1,workflow_runs:[]});
    const row={head_sha:exported?published:candidate,head_branch:ref.slice('refs/heads/'.length),event:'push',id:10,run_attempt:1};
    const completed={...row,status:'completed',conclusion:'success'};
    if(provider==='completed')return Response.json({total_count:1,workflow_runs:[completed]});
    if(provider==='mixed')return Response.json({total_count:2,workflow_runs:[completed,{...row,id:11,status:'queued'}]});
    return Response.json({total_count:provider==='absent'?0:1,workflow_runs:provider==='absent'?[]:[{...row,status:'in_progress'}]});
  };
  const poll=async (minutes:number)=>{
    const snapshot={...view,at:at(minutes)};
    const sample=await collectStalls(goal,report,exported?project:nonExport,{state:join(state,'factory.sqlite'),now:Date.parse(snapshot.at),
      directory:path=>[directory,lockDirectory].includes(path)?path:undefined,fetcher});
    queue.observe(watchObservation(snapshot,undefined,sample?new Map([[goal.id,sample]]):undefined));
    return queue.openStalls().map(({event})=>event.stall);
  };
  assert.deepEqual(await poll(22),[]);
  await t.test('export observation reads only the configured workflow run list',()=>{
    assert.deepEqual(reads,['/repos/example/public-ci/actions/workflows/check.yml/runs']);
  });
  for(const partial of ['incomplete','missing-count','truncated']){
    provider=partial;
    await t.test(`incomplete listing: ${partial}`,async()=>assert.deepEqual(await poll(23),[]));
  }
  provider='completed';
  await t.test('a completed-only listing for the export branch prevents a stall',async()=>{
    assert.deepEqual(await poll(24),[]);
  });
  provider='absent';
  await poll(24);
  provider='failed';
  assert.equal((await poll(25))[0]?.case,'ci');
  provider='active';
  assert.deepEqual(await poll(26),[]);
  exported=false;
  assert.deepEqual(await poll(27),[]);
  assert.equal(reads.at(-1),'/repos/example/private-ci/actions/workflows/check.yml/runs');
  provider='missing-count';
  await t.test('a candidate-scoped empty listing requires a count',async()=>{
    assert.deepEqual(await poll(27),[]);
  });
  provider='completed';
  await t.test('a completed candidate run prevents a stall',async()=>{
    assert.deepEqual(await poll(28),[]);
  });
  provider='mixed';
  assert.deepEqual(await poll(29),[]);
  assert.match((await poll(61))[0]?.waitsFor??'',/exceeded its timeout/);
  report.progress=[{...child,events:[{...ci,at:at(62),stage:'Checking',ci:undefined,check:{name:'Local check',position:1,total:1,phase:'candidate'}}]}];
  report.invocations=[{id:invocation,directory}];
  writeFileSync(join(directory,'verification-started.json'),JSON.stringify({id:invocation,startedAt:at(94)}));
  assert.deepEqual(await poll(95),[]);
  assert.equal((await poll(140))[0]?.case,'activity');
  const checking=report.progress;
  report.progress=[];
  report.unavailableOutcomes=[outcome.key];
  assert.equal((await poll(141))[0]?.case,'activity');
  await t.test('a notice about a step that nobody takes outlives a restart of the worker and of the dashboard (#1171)',async()=>{
    const own=new WatchQueue(mkdtempSync(join(tmpdir(),'hf-untaken-')),{autoOwnerWake:false});
    t.after(()=>own.close());
    const look=(minutes:number,workerSince?:number,partial?:true)=>{
      const samples=partial?[]:failingSamples([{id:'run/7',step:'Resuming an agent',since:at(0),kind:'unclaimed'}],workerSince===undefined?undefined:Date.parse(at(workerSince)));
      own.observe(watchObservation({...view,at:at(minutes)},undefined,new Map([[goal.id,{samples,...(partial?{partial}:{})}]])));
      return own.openStalls().map(({event})=>event.id);
    };
    assert.deepEqual(look(29,0),[]);
    const [told]=look(31,0);
    assert.ok(told);
    assert.deepEqual([look(32),look(33,33),look(64,33),look(65,33,true)],[[told],[told],[told],[told]]);
    own.observe(watchObservation({...view,at:at(66)},undefined,new Map([[goal.id,{samples:[]}]])));
    assert.deepEqual(own.openStalls(),[],'it closes once the step is taken');
    const fail=(minutes:number,workerLost?:true)=>{
      const samples=failingSamples([{id:'run/8',step:'Resuming an agent',since:at(minutes),kind:'failing',attempts:30,...(workerLost?{workerLost}:{})}],Date.parse(at(minutes)));
      own.observe(watchObservation({...view,at:at(minutes)},undefined,new Map([[goal.id,{samples}]])));
      return own.openStalls().map(({event})=>event.id);
    };
    const [failed]=fail(67);
    assert.ok(failed);
    assert.deepEqual([fail(68,true),fail(69)],[[failed],[failed]],'a restart while a failing step runs neither closes its notice nor raises it again');
  });
  await t.test('a goal that answers nothing but its failing step keeps the notice it had and raises that step once (#1171)',async()=>{
    const kept=queue.openStalls()[0]!.event.id;
    const answered={progress:report.progress,invocations:report.invocations};
    Object.assign(report,{progress:undefined,invocations:undefined,
      failing:[{id:'run/workflow',step:'Crucible\'s own workflow',since:at(142),kind:'failing',attempts:5,detail:'secret failure text'}]});
    assert.deepEqual((await poll(141)).map(stall=>stall?.case),['activity','failing']);
    await poll(142);
    const failed=queue.openStalls().map(({event})=>event);
    assert.deepEqual([failed.length,failed[0]?.id],[2,kept]);
    assert.doesNotMatch(failed[1]!.reason,/secret/);
    assert.equal(failed[1]!.detail,'secret failure text');
    Object.assign(report,answered);
    delete report.failing;
  });
  report.progress=checking;
  delete report.unavailableOutcomes;
  const stream=join(directory,'claude-stream.jsonl');
  writeFileSync(stream,'Progress');
  utimesSync(stream,new Date(at(143)),new Date(at(143)));
  await t.test('Claude stream output clears a reported inactivity stall',async()=>{
    assert.deepEqual(await poll(144),[]);
  });
  report.progress=[];
  report.invocations=[];
  report.queued=[outcome.key];
  assert.deepEqual(await poll(200),[]);
  report.queued=[];
  await t.test('stranded time starts at the confirmed idle observation',async()=>{
    assert.equal((await poll(201))[0]?.since,at(201));
  });
  report.workPending=true;
  assert.deepEqual(await poll(202),[]);

  delete report.workPending;
  const check=randomUUID(),holder=randomUUID(),identity=processIdentity(process.pid)!;
  const key=createHash('sha256').update(check).digest('hex');
  const ownerDirectory=checkRecordDirectory();
  const lock=join(ownerDirectory,`exclusive-${key}.owner`);
  t.after(()=>rmSync(lock,{force:true}));
  writeFileSync(lock,`${holder}\n${process.pid}\n${identity}\n`);
  writeFileSync(join(lockDirectory,'invocation.json'),JSON.stringify({id:check,exclusiveCheck:key}));
  writeFileSync(join(lockDirectory,'started.json'),JSON.stringify({id:check,wrapperPid:process.pid,wrapperIdentity:identity}));
  writeFileSync(join(lockDirectory,'verification-queued.json'),JSON.stringify({id:check,queuedAt:at(153)}));
  report.progress=[{...child,events:[{sequence:1,revision:0,stage:'Checking',invocation:check,directory:lockDirectory,at:at(153)}]}];
  assert.match((await poll(204))[0]?.waitsFor??'',new RegExp(`lock held by PID ${process.pid}`));
  writeFileSync(join(lockDirectory,'result.json'),JSON.stringify({id:check}));
  assert.deepEqual(await poll(205),[]);
});

test('the watcher identifies a Windows verification-slot holder for both check classes',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-stall-native-slot-'));
  t.after(()=>rmSync(state,{recursive:true,force:true,maxRetries:5,retryDelay:25}));
  const root=fileURLToPath(new URL('../',import.meta.url));
  const preload=verificationSlotPreload(root,state,randomUUID());
  const invocation=randomUUID(),identity=processIdentity(process.pid)!;
  const now=Date.UTC(2026,0,15,12);
  const at=new Date(now-31*60_000).toISOString();
  const directory=join(state,'check');
  mkdirSync(directory);
  writeFileSync(join(directory,'started.json'),JSON.stringify({id:invocation,wrapperPid:process.pid,wrapperIdentity:identity}));
  writeFileSync(join(directory,'verification-queued.json'),JSON.stringify({id:invocation,queuedAt:at}));
  const view=structuredClone(fixtureStates(now).running!);
  view.at=new Date(now).toISOString();
  const goal=view.running[0]!,outcome=goal.outcomes[0]!;
  const report:TemporalReportSnapshot={runId:'goal',status:'RUNNING',receipts:[],invocations:[],progress:[{
    key:outcome.key,workflowId:'ticket',runId:'child',revision:0,controlRevision:0,paused:false,events:[
      {sequence:1,revision:0,stage:'Checking',invocation,directory,at},
    ],
  }]};
  const script=join(state,'slot.mjs');
  writeFileSync(script,`
    import {acquireVerificationSlot} from ${JSON.stringify(new URL('../src/platform/windows-job.ts',import.meta.url).href)};
    import {collectStalls} from ${JSON.stringify(new URL('../src/dashboard/dashboard-stall-data.ts',import.meta.url).href)};
    import {watchObservation} from ${JSON.stringify(new URL('../src/superagent/watch-events.ts',import.meta.url).href)};
    const short=process.argv[2]==='short'?'short':undefined;
    await acquireVerificationSlot(undefined,short);
    const sample=await collectStalls(${JSON.stringify(goal)},${JSON.stringify(report)},undefined,{
      state:${JSON.stringify(state)},now:${now},directory:path=>path,
    });
    const {candidates}=watchObservation(${JSON.stringify(view)},undefined,new Map([[${JSON.stringify(goal.id)},sample]]));
    console.log(JSON.stringify({pid:process.pid,stall:candidates.find(item=>item.event.kind==='stalled')?.event.stall}));
  `);
  for(const kind of ['short','long']){
    await t.test(kind,()=>{
      writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:invocation,verificationSlot:true,
        ...(kind==='short'?{verificationClass:kind}:{})}));
      const {status,stdout,stderr,error}=spawnSync(process.execPath,[preload,script,kind],{cwd:state,encoding:'utf8',
        env:{...process.env,HERDR_FACTORY_VERIFICATION_SLOTS:'1'},windowsHide:true,timeout:10_000});
      assert.equal(status,0,error?.message??stderr);
      const {pid,stall}=JSON.parse(stdout);
      assert.equal(stall?.case,'resource',stdout);
      assert.match(stall.waitsFor,/verification slot held by PID/);
      assert.match(stall.waitsFor,new RegExp(`\\b${pid}\\b`));
    });
  }
});

test('ticket tiles partition the retained tickets by phase and owner attention',()=>{
  const view = fixtureStates(Date.UTC(2026,0,15,12)).running!;
  const goal = {...view.running[0]!,needs:[]};
  const phases = {
    delivered:['delivered','delivered'],running:['running','running'],repairing:['running','running'],
    'in-progress':['running','running'],blocked:['blocked','needs'],'needs-owner':['waiting','needs'],
    'waits-for-ticket':['queued','queued'],'not-started':['held','queued'],'external-wait':['waiting','queued'],
    paused:['waiting','queued'],stopped:['stopped','queued'],
  } as const satisfies Record<OutcomePhase,readonly [OutcomeState,string]>;
  const examples = [
    ...Object.entries(phases).map(([phase,[state,bucket]])=>({phase:phase as OutcomePhase,state,step:phase,bucket})),
    {state:'running',step:'Reviewing ruling',bucket:'running'},
    {state:'running',step:'Orchestrator triage',bucket:'running'},
    {state:'running',step:'Integration check 2 of 3',bucket:'running'},
    {state:'waiting',step:'Waiting for CI',bucket:'running'},
    {state:'waiting',step:'Waiting for provider limit, resumes ~12:00',bucket:'running'},
    {state:'waiting',step:'Waiting for the provider connection, next try ~12:00',bucket:'running'},
    {state:'waiting',step:'Final review waiting for provider limit, resumes ~12:00',bucket:'running'},
    {state:'waiting',step:'Leaving joint integration',bucket:'running'},
    {state:'waiting',step:'Waiting to resume',resumingAfterHold:true,bucket:'running'},
    {state:'waiting',step:'Waiting for CI',needsOwner:'recheck',bucket:'needs'},
    {state:'waiting',step:'Developer waiting for your approval',bucket:'needs'},
    {state:'waiting',step:'Waiting: Command approval needed',bucket:'needs'},
    {state:'waiting',step:'Waiting for subscription access',bucket:'queued'},
    {state:'waiting',step:'Waiting for overlapping tickets',bucket:'queued'},
    {state:'queued',step:'Queued: machine limit',bucket:'queued'},
    {state:'queued',step:'Paused by the scheduler under sustained machine pressure',bucket:'queued'},
    {state:'stopped',step:'Cancelled',bucket:'queued'},
    {state:'delivered',step:'Superseded',bucket:'queued'},
    {state:'stopped',step:'Report ready',bucket:'queued'},
  ] as const;
  const outcomes = examples.map(({bucket,...status},index)=>({...status,key:'ticket-'+index,title:status.step,
    ticket:{label:'#'+index,url:'https://github.com/example/ticket-tiles/issues/'+index,title:status.step,closed:bucket==='running'},
    rounds:0,pipeline:[],repairs:[]}));
  const older = {...goal,id:'old',startedAt:'2026-01-01',outcomes:[{...outcomes[1]!,state:'delivered' as const,phase:'delivered' as const}]};
  const current = {...goal,startedAt:'2026-01-15',outcomes,needs:[
    {kind:'question' as const,outcome:outcomes.find(item=>item.step==='Reviewing ruling')!.key,
      attention:true,question:'A question from the planning conversation',summary:'Planning question',suggestions:[]},
    {kind:'external-wait' as const,outcome:outcomes.find(item=>item.step==='Waiting for overlapping tickets')!.key,
      attention:true,summary:'Waiting for overlapping tickets',suggestions:[]},
  ]};
  const draft = {...goal,id:'draft',draft:true as const};
  const planning = {...goal,id:'planning',state:'planning' as const,outcomes:[]};
  const snapshot = {...view,running:[current,planning],needsYou:[current],history:[older],drafts:[draft]};
  assert.deepEqual(dashboardTickets(snapshot).map(({outcome,bucket})=>[outcome.key,bucket]),
    examples.map(({bucket},index)=>['ticket-'+index,bucket]));
});

test('superagent dashboard shows the escalation and the exact answer on the affected ticket only',async()=>{
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const {superagentDashboardSnapshot}=await import('./superagent-dashboard-fixture.ts');
  const {fixtureStates}=await import('./dashboard-fixtures.ts');
  const now=Date.UTC(2026,0,15,12);
  const view=structuredClone(fixtureStates(now)['phone-hold-after-replan']!);
  const seeded=superagentDashboardSnapshot(structuredClone(view),now),goal=view.needsYou[0]!;
  goal.outcomes[0]!.decided={id:'D-fixture',kind:'rule',title:'Use JSON',text:'Use JSON for the response.',at:new Date(now).toISOString(),by:'owner',status:'active'};
  goal.outcomes.push({...goal.outcomes[0]!,key:'another-ticket'});
  const dashboard=withSuperagentDashboard(view,seeded.superagent!);
  assert.equal(dashboard.superagent?.events[0]?.status,'unhandled');
  assert.equal(dashboard.needsYou[0]?.outcomes[0]?.superagentAnswer?.decision,'Use JSON for the response.');
  assert.equal(dashboard.needsYou[0]?.outcomes[0]?.decided?.superagent,'lookout');
  assert.equal(dashboard.needsYou[0]?.outcomes[1]?.superagentAnswer,undefined);
});

test('the superagent panel reads connection, chat, backend, last contact, authority and last actions from the superagent records (#978)',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {hashSuperagentToken,superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const {windowLog}=await import('../src/superagent/superagent-log-page.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-panel-')),queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),panel=(at:number)=>superagentPanel(windowLog(queue.superagents.snapshot(at)))!;
  // Nothing set up: the one line says so, and where the owner answers meanwhile.
  assert.match(panel(now).down,/^Superagent: none connected\./);
  const actor={name:'lookout',run:randomUUID()};
  queue.installSuperagent({name:actor.name,tool:'copilot',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
    events:['needs-owner'],...superagentDefaults},now);
  queue.superagents.setPermissionsAndOwnerProjects(actor.name,['answer'],[],['sample'],now);
  assert.match(panel(now).down,/^Superagent: not connected\. lookout: /);
  queue.connectSuperagentChat(actor,'Crucible owner chat',undefined,'chat-id');
  queue.observe({time:new Date(now).toISOString(),complete:true,active:['goal-1'],uncertain:[],candidates:[{
    key:'hold',stable:true,hold:'H2',outcome:'ticket-1',holdType:'ticket',
    event:{kind:'needs-owner',goal:'goal-1',project:'sample',ticket:'#42',reason:'A ticket needs an owner decision.'},
  }]});
  const event=queue.superagents.snapshot(now).events[0]!.event.id;
  queue.superagents.claim(event,actor,now);
  await runSuperagentDecision(queue.superagents,event,actor,{action:'answer',decision:'Use JSON.',reason:'The API reads JSON.'},
    async(_key,_decision,_target,fence)=>fence(),()=>now);
  queue.superagents.heartbeat(actor,now);
  const up=panel(now),[agent]=up.agents;
  assert.equal(up.down,'');
  assert.equal(agent?.name,'lookout');
  assert.equal(agent?.connected,true);
  assert.equal(agent?.chat,'Crucible owner chat');
  assert.equal(agent?.backend,'Copilot');
  assert.equal(agent?.lastSeen,new Date(now).toISOString());
  assert.ok(agent?.permissions.includes('answer'));
  assert.deepEqual(agent?.ownerProjects,['sample']);
  // Its own last actions, newest first, without read-only calls; the owner's grant is not the superagent's action.
  assert.deepEqual(agent?.actions.map(row=>[row.action,row.result]),[['answer','handled'],['answer','submitted'],['claim','ok']]);
  assert.ok(agent!.actions.length<=3);
  // #1020: the chat ended while its identity still ran commands, which kept "listening" true. The page points at no dead chat.
  const ended=windowLog(queue.superagents.snapshot(now)),entry=ended.registrations[0]!;
  assert.equal(entry.superagent?.listening,true);
  entry.chat!.failure='Claude Code session Crucible owner chat not found.';
  entry.reach=superagentReach(entry);
  const dead=superagentPanel(ended)!;
  assert.deepEqual([dead.agents[0]?.connected,dead.agents[0]?.unreachable],[false,true]);
  assert.equal(dead.down,'Superagent: not connected. lookout: Chat unreachable. Claude Code session Crucible owner chat not found. '+
    'Reconnect it from the chat: crucible superagent connect --as lookout');
  entry.chat!.failure='Message held by permission mode.';
  assert.equal(superagentPanel(ended)!.down,'Superagent: not connected. lookout: Chat unreachable. Message held by permission mode.');
  // A connected chat that has not reached Crucible for a day is not seen recently: the panel says so in one line.
  const quiet=panel(now+25*3_600_000);
  assert.match(quiet.down,/^Superagent: not seen recently\. lookout last reached Crucible /);
  assert.equal(quiet.agents[0]?.recent,false);
});

test('cancelling a goal before its delivery run exists says what it does and what works (#1018)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-cancel-early-')),store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'sample',repo:state,target:'main',checks:[]});
  const planning=store.createIntake('sample','Use JSON.');
  assert.ok(planning.pending);
  await assert.rejects(requestTemporalControl(store,planning.id,'127.0.0.1:1',{kind:'cancel'}),/still being planned.*Try again in a minute/);
  const created=store.createIntake('sample','Use YAML.'),draft=store.updateIntake(created.id,created.revision,{pending:undefined});
  await assert.rejects(requestTemporalControl(store,draft.id,'127.0.0.1:1',{kind:'cancel'}),
    new RegExp(`has not started delivery.*crucible discard ${draft.id}$`));
});

test('install and resume offer open holds and new events after a day of handled events',async t=>{
  const {hashSuperagentToken,superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-resume-'));
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const start=Date.now()-86_400_000;
  const install=(name:string,now:number)=>queue.installSuperagent({
    name,tool:'codex',credential:name,tokenHash:hashSuperagentToken(name),...superagentDefaults
  },now);
  const observe=(now:number,holds:string[],banner:string)=>queue.observe({
    time:new Date(now).toISOString(),complete:true,active:[],uncertain:[],
    candidates:[
      ...holds.map(key=>({key,hold:key,event:{kind:'needs-owner' as const,project:'sample',goal:key,ticket:null,reason:key}})),
      {key:banner,event:{kind:'banner',project:null,goal:null,ticket:null,reason:banner}}
    ]
  });
  queue.register({name:'owner-watch'});
  install('lookout',start);
  observe(start+1,['acknowledged','answered','open'],'old warning');
  queue.superagents.pause('lookout',true,start+2);
  assert.equal(queue.acknowledge('owner-watch','acknowledged'),true);
  observe(start+3_600_000,['acknowledged','open'],'new warning');
  install('new-lookout',start+86_400_000);
  queue.superagents.pause('lookout',false,start+86_400_000);
  const offered=async(name:string)=>{
    const reasons:string[]=[];
    for(let i=0;i<10;i++){
      const event=await queue.wait(name,{timeoutMs:0,actor:{name}});
      if(!event)break;
      reasons.push(event.reason);
    }
    return reasons;
  };
  assert.deepEqual(await offered('lookout'),['open','new warning']);
  assert.deepEqual(await offered('new-lookout'),['open']);
  queue.superagents.pause('lookout',true,start+86_400_001);
  queue.superagents.pause('lookout',false,start+86_400_002);
  assert.deepEqual(await offered('lookout'),[],'resuming must not requeue a hold the listener already read');
});

test('the dashboard records an owner override and clears the superseded superagent answer',async t=>{
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const {recordOwnerHold,runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {hashSuperagentToken,superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-owner-override-')),queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),view=structuredClone(fixtureStates(now)['phone-hold-after-replan']!);
  const goal=view.needsYou[0]!,outcome=goal.outcomes[0]!,actor={name:'lookout',run:randomUUID()};
  queue.installSuperagent({name:actor.name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),...superagentDefaults},now);
  queue.observe({time:new Date(now).toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:[{
    key:'hold',stable:true,hold:'H2',outcome:outcome.key,holdType:'ticket',
    event:{kind:'needs-owner',goal:goal.id,project:goal.project,ticket:'#42',reason:'A ticket needs an owner decision.'},
  }]});
  const snapshot=()=>queue.superagents.snapshot(Date.now(),[goal.id]);
  const event=snapshot().events[0]!.event.id;
  queue.superagents.claim(event,actor,now);
  await runSuperagentDecision(queue.superagents,event,actor,{action:'answer',decision:'Use JSON.',reason:'The API reads JSON.'},
    async(_key,_decision,_target,fence)=>fence(),()=>now);
  assert.equal(withSuperagentDashboard(view,snapshot()).needsYou[0]?.outcomes[0]?.superagentAnswer?.decision,'Use JSON.');
  recordOwnerHold(state,goal.id,outcome.key,'H2','ticket')('answer','Use XML.','The owner confirmed the contract.');
  const dashboard=withSuperagentDashboard(view,snapshot());
  assert.equal(dashboard.needsYou[0]?.outcomes[0]?.superagentAnswer,undefined);
  assert.equal(dashboard.superagent?.events[0]?.status,'handled');
  const audit=dashboard.superagent?.log.filter(row=>row.superagent==='owner'&&row.event===event);
  assert.equal(audit?.find(row=>row.action.startsWith('override '))?.reason,actor.name);
  assert.equal(audit?.find(row=>row.action==='answer'&&row.result==='handled')?.decision,'Use XML.');
});

test('Needs you names the connected superagent chat that holds each need, from the superagent records (#977)',async()=>{
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const {superagentDashboardSnapshot}=await import('./superagent-dashboard-fixture.ts');
  const {superagentReach}=await import('../src/superagent/superagent-reach.ts');
  const now=Date.now(),view=structuredClone(fixtureStates(now)['phone-hold-after-replan']!);
  const snapshot=superagentDashboardSnapshot(structuredClone(view),now).superagent!;
  const chatsOf=(dashboard:DashboardView)=>{
    const goal=dashboard.needsYou[0]!;
    return [goal.need?.chats,...(goal.needs??[]).map(need=>need.chats),...goal.outcomes.flatMap(outcome=>outcome.need?[outcome.need.chats]:[])];
  };
  // Nothing connected: no need names a chat, so the page says no superagent is connected.
  for(const chats of chatsOf(withSuperagentDashboard(view,snapshot)))assert.deepEqual(chats,[]);
  const connect=(name:string,chat:{session:string;failure:string|null},project?:string)=>{
    const entry=snapshot.registrations.find(row=>row.name===name)!;
    Object.assign(entry,{chat,...(project?{project}:{})});
    entry.reach=superagentReach(entry);
  };
  connect('lookout',{session:'planning',failure:null});
  // A chat scoped to another project, and a chat Crucible cannot reach, hold nothing here.
  connect('backup',{session:'elsewhere',failure:null},'another-project');
  connect('sentinel',{session:'closed',failure:'Claude Code session closed not found.'});
  const chats=chatsOf(withSuperagentDashboard(view,snapshot));
  assert.ok(chats.length>1);
  for(const each of chats)assert.deepEqual(each,[{superagent:'lookout',tool:'codex',session:'planning'}]);
  // Without superagent records the view carries no chat, and the page says so.
  assert.equal(view.needsYou[0]!.need?.chats,undefined);
});

test('Needs you marks the claimed hold until the superagent releases it',async t=>{
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const {hashSuperagentToken,superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-claimed-hold-')),queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),view={...fixtureStates(now)['two-holds']!,at:new Date(now).toISOString()};
  const goal=view.needsYou[0]!,name='lookout',token='sa_'+randomBytes(32).toString('base64url');
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...superagentDefaults},now);
  queue.observe(watchObservation(view));
  const event=queue.superagents.snapshot(now).events.find(row=>row.event.kind==='needs-owner'&&row.event.goal===goal.id)!;
  const cards=()=>ownerCases(withSuperagentDashboard(view,queue.superagents.snapshot()).needsYou[0]!);
  const handling=()=>cards().filter(card=>'superagentHandling' in card.content&&card.content.superagentHandling);
  const run=cliDouble(state,{},token,queue.state);
  const claim=run(['superagent','claim',event.event.id,'--json'],name);
  assert.equal(claim.status,0,claim.stderr);
  assert.equal(cards().filter(card=>card.attention).length,2);
  assert.equal(handling().length,1);
  assert.equal(handling()[0]?.attention,true);
  const content=handling()[0]!.content;
  assert.ok('superagentHandling' in content);
  assert.equal(content.superagentHandling,`superagent is handling, claimed at ${JSON.parse(claim.stdout).since}`);
  const release=run(['superagent','release',event.event.id],name);
  assert.equal(release.status,0,release.stderr);
  assert.equal(handling().length,0);
});

test('a deferred ticket hold stays in Needs you for the owner and shows its reason (#46)',async t=>{
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const {hashSuperagentToken,superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-deferred-ticket-')),queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),view={...fixtureStates(now)['two-holds']!,at:new Date(now).toISOString()};
  const goal=view.needsYou[0]!,name='lookout',token='sa_'+randomBytes(32).toString('base64url');
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...superagentDefaults},now);
  queue.observe(watchObservation(view));
  const event=queue.superagents.snapshot(now).events.find(row=>row.event.kind==='needs-owner'&&row.event.goal===goal.id)!;
  const decorated=()=>withSuperagentDashboard(view,queue.superagents.snapshot());
  const run=cliDouble(state,{},token,queue.state);
  assert.equal(run(['superagent','claim',event.event.id],name).status,0);
  const until=new Date(now+86_400_000).toISOString();
  const deferred=run(['superagent','defer',event.event.id,'--reason','The owner waits for the fix','--until',until],name);
  assert.equal(deferred.status,0,deferred.stderr);
  const shown=decorated();
  assert.ok(shown.needsYou.some(item=>item.id===goal.id));
  const cards=ownerCases(shown.needsYou.find(item=>item.id===goal.id)!);
  // The owner still sees both holds as theirs; the deferred one says why it waits.
  assert.equal(cards.filter(card=>card.attention).length,2);
  const marked=cards.filter(card=>'superagentHandling' in card.content&&card.content.superagentHandling);
  assert.equal(marked.length,1);
  assert.equal((marked[0]!.content as {superagentHandling:string}).superagentHandling,`Deferred: The owner waits for the fix (until ${until})`);
  assert.equal(projectBlocks(shown).find(item=>item.id===goal.project)!.needsCount,projectBlocks(view).find(item=>item.id===goal.project)!.needsCount);
});

test('a deferred hold shows its reason, and a settled plan waiting on a goal leaves Needs you until that goal ends (#46)',async t=>{
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const {hashSuperagentToken,superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-deferred-')),queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),view={...fixtureStates(now).question!,at:new Date(now).toISOString()};
  const plan=view.needsYou.find(goal=>goal.id==='q3')!,name='lookout',token='sa_'+randomBytes(32).toString('base64url');
  assert.ok(plan.needsYou);
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...superagentDefaults},now);
  // goal-x is running elsewhere; the plan waits for it.
  const observed=()=>{const observation=watchObservation(view);
    return {...observation,active:[...observation.active,'goal-x'],goals:{...observation.goals,'goal-x':{project:plan.project,ticket:null}}};};
  queue.observe(observed());
  const hold=queue.superagents.snapshot(now).events.find(row=>row.event.kind==='needs-owner'&&row.event.goal==='q3')!;
  const run=cliDouble(state,{},token,queue.state),dashboard=()=>withSuperagentDashboard(view,queue.superagents.snapshot());
  assert.equal(run(['superagent','claim',hold.event.id],name).status,0);
  const deferred=run(['superagent','defer',hold.event.id,'--reason','Waits for goal-x','--until-goal','goal-x'],name);
  assert.equal(deferred.status,0,deferred.stderr);
  const waiting=dashboard();
  assert.equal(waiting.needsYou.some(goal=>goal.id==='q3'),false);
  const parked=waiting.drafts.find(goal=>goal.id==='q3')!;
  assert.match(parked.step,/waiting on goal goal-x to land/);
  assert.equal(parked.waitsForGoal,'goal-x');
  assert.equal(parked.need?.attention,false);
  assert.equal(parked.need?.superagentHandling,'Deferred: Waits for goal-x (waits for goal goal-x to land)');
  // A failed planning turn is no settled plan: deferred, it stays the owner's to see (#1197).
  const failed={...view,needsYou:view.needsYou.map(goal=>goal.id==='q3'?{...goal,step:'Planning failed',planningReadbackFailed:true as const,actions:['reply','discard'] as typeof goal.actions}:goal)};
  const shown=withSuperagentDashboard(failed,queue.superagents.snapshot()).needsYou.find(goal=>goal.id==='q3')!;
  assert.deepEqual([shown.step,shown.need?.superagentHandling],['Planning failed','Deferred: Waits for goal-x (waits for goal goal-x to land)']);
  // Nor is an open question, such as the one about acceptance (#1199).
  const withNeed=(facts:Partial<GoalFacts>)=>{const shown=goalView(goal({id:'q3',project:plan.project,...facts}),now);return {...shown,need:needOf(shown)};};
  for(const facts of [{caseHold:{key:'k',question:'What counts as acceptance?'}},{lastSpeaker:'assistant' as const,ownerPending:true,lastReply:'CSV or JSON?',turns:[{at:new Date(now).toISOString(),end:new Date(now).toISOString()}]}]){
    const open=withNeed({admitted:false,outcomes:[],tickets:[],...facts});
    const kept=withSuperagentDashboard({...view,needsYou:[open]},queue.superagents.snapshot());
    assert.deepEqual([kept.needsYou.map(item=>item.step),kept.drafts.some(item=>item.id==='q3')],[[open.step],false]);
    assert.match(kept.needsYou[0]!.need!.superagentHandling!,/^Deferred: /);
    assert.notEqual(kept.needsYou[0]!.need!.attention,false);
  }
  // A delivery start that failed keeps its place too, and says that it was put off.
  const unstarted=withNeed({admitted:false,outcomes:[],tickets:[],ready:true,
    deliveryStartProblem:{step:'Delivery could not start',reason:'The worker is unreachable.'}});
  assert.equal(unstarted.deliveryStartNeedsOwner,true);
  const put=withSuperagentDashboard({...view,needsYou:[unstarted]},queue.superagents.snapshot()).needsYou[0]!;
  assert.deepEqual([put.step,put.need?.kind],[unstarted.step,'crucible-fault']);
  assert.match(put.need!.superagentHandling!,/^Deferred: /);
  // The parked plan is a draft the owner can still open, not a case that needs them.
  const block=projectBlocks(waiting).find(item=>item.id===plan.project)!;
  assert.ok(block.drafts.some(goal=>goal.id==='q3'));
  assert.equal(block.attention.some(card=>card.goal.id==='q3'),false);
  assert.equal(projectBlocks(view).find(item=>item.id===plan.project)!.needsCount-block.needsCount,1);
  // The goal it waits for ends, so the plan asks the owner again.
  queue.observe({...observed(),candidates:[...watchObservation(view).candidates,
    {key:'goal-x-ended',event:{kind:'goal-ended',project:plan.project,goal:'goal-x',ticket:null,reason:'Goal delivered.'}}]});
  const back=dashboard();
  assert.ok(back.needsYou.some(goal=>goal.id==='q3'));
  assert.equal(back.drafts.some(goal=>goal.id==='q3'&&/waiting on goal/.test(goal.step)),false);
});

test('a late pick-up leaves the hold unhandled in the dashboard before the next tick',async t=>{
  const {hashSuperagentToken,superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-late-claim-')),queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),actor={name:'lookout',run:randomUUID()};
  queue.installSuperagent({name:actor.name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
    ...superagentDefaults,pickupMs:10_000},now);
  queue.reportDetector(now);
  queue.superagents.heartbeat(actor,now);
  queue.observe({time:new Date(now).toISOString(),complete:true,active:['goal'],uncertain:[],candidates:[{
    key:'hold',hold:'H1',stable:true,event:{kind:'needs-owner',project:'project',goal:'goal',ticket:'#13',reason:'Decision needed'},
  }]});
  const event=queue.superagents.snapshot(now).events[0]!.event.id,late=now+10_001;
  assert.throws(()=>queue.superagents.assertClaim(event,actor,late),/Claim this event/);
  const snapshot=queue.superagents.snapshot(late);
  const hold=snapshot.events.find(item=>item.event.id===event);
  assert.equal(hold?.status,'unhandled');
  assert.equal(hold?.claim,undefined);
  assert.equal(snapshot.events.find(item=>item.event.relatedEvent===event)?.event.reason,'Pick-up deadline missed.');
});

test('the dashboard drops acknowledged and handled escalation banners while retaining their event records',async t=>{
  const {superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-escalation-')),queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),actor={name:'lookout',run:randomUUID()};
  queue.installSuperagent({name:actor.name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
    ...superagentDefaults,pickupMs:10_000},now);
  queue.register({name:'observer',events:['needs-owner']});
  queue.register({name:'reader',events:['escalation']});
  queue.reportDetector(now);
  queue.superagents.heartbeat(actor,now);
  queue.observe({time:new Date(now).toISOString(),complete:true,active:['goal'],uncertain:[],candidates:[{
    key:'hold',hold:'H1',stable:true,event:{kind:'needs-owner',project:'project',goal:'goal',ticket:null,reason:'Decision needed'},
  }]});
  const source=queue.superagents.snapshot(now).events.find(item=>item.event.kind==='needs-owner')!.event.id;
  const late=now+10_001;
  assert.throws(()=>queue.superagents.assertClaim(source,actor,late),/Claim this event/);
  const snapshot=()=>queue.superagents.snapshot(late);
  const escalation=snapshot().events.find(item=>item.event.relatedEvent===source)!.event.id;
  const banners=()=>superagentWarnings((_tag:unknown,_attrs:unknown,...contents:unknown[])=>contents,snapshot());
  assert.match(JSON.stringify(banners()),/Pick-up deadline missed/);
  assert.equal(queue.acknowledge('observer',source),true);
  assert.equal(snapshot().events.find(item=>item.event.id===escalation)?.status,'pending');
  assert.deepEqual(banners(),[]);
  queue.superagents.ownerAnswered(source,'answer','Use CSV.',undefined,late);
  queue.superagents.ownerAnswered(escalation,'acknowledge',undefined,undefined,late);
  assert.deepEqual(banners(),[]);
  assert.equal(snapshot().events.find(item=>item.event.id===escalation)?.status,'handled');
});

test('an owner hold answer records the escalation resolution and reports a refused second answer',async t=>{
  const {Connection,WorkflowClient,WorkflowUpdateFailedError}=await import('@temporalio/client');
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const {superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-owner-answer-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const queue=new WatchQueue(state,{autoOwnerWake:false}),{superagents}=queue;
  t.after(()=>{queue.close();store.close();rmSync(state,{recursive:true,force:true});});
  await new GitDelivery().command(state,'init','-b','main');
  const project={id:'p',repo:state,target:'main',checks:[]};
  store.registerProject(project);
  store.fenceDrainedRepository(state,'fixture');
  store.selectTemporalRoute(state,'fixture');
  const intake=store.createIntake(project.id,'Deliver a ticket',{project});
  const admission={workflowId:'goal',runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0,workflowType:'goalWorkflow' as const};
  store.updateIntake(intake.id,intake.revision,{temporalAdmission:admission});
  const child='goal/outcome/a',refusal='This question was already answered',decision='Use CSV.';
  const goalExecution={workflowId:admission.workflowId,runId:admission.runId,taskQueue:admission.taskQueue,type:'goalWorkflow',
    memo:{assignmentFingerprint:admission.fingerprint},status:{name:'RUNNING'}};
  const childExecution={...goalExecution,workflowId:child,runId:'child-run',type:'invocationProof',
    parentExecution:{workflowId:goalExecution.workflowId,runId:goalExecution.runId}};
  t.mock.method(Connection.prototype,'ensureConnected',async()=>{});
  let answered=false;
  const getHandle=(id:string)=>({
    describe:async()=>id===child?childExecution:goalExecution,
    query:async()=>id===child?{controlRevision:2,needs:{ask:{suggestions:[{id:'A1',amendment:decision}]}}}:[{key:'a',workflowId:child}],
    executeUpdate:async()=>{
      if(answered)throw new WorkflowUpdateFailedError('Workflow Update failed',new Error(refusal));
      answered=true;
    },
  });
  t.mock.method(WorkflowClient.prototype,'getHandle',getHandle as unknown as typeof WorkflowClient.prototype.getHandle);
  const actor={name:'lookout',run:randomUUID()},now=Date.now();
  queue.installSuperagent({name:actor.name,credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
    tool:'codex',events:['needs-owner'],...superagentDefaults},now);
  queue.observe({time:new Date(now).toISOString(),complete:true,active:[intake.id],uncertain:[],candidates:[{
    key:'hold',hold:'H2',holdType:'ticket',outcome:'a',stable:true,
    event:{kind:'needs-owner',project:project.id,goal:intake.id,ticket:null,reason:'Choose an export format.'},
  }]});
  const source=superagents.snapshot(now).events.find(item=>item.event.kind==='needs-owner')!.event.id;
  assert.equal((await queue.wait(actor.name,{actor,timeoutMs:0}))?.id,source);
  superagents.claim(source,actor,now);
  const {seq,event}=superagents.event(source,undefined,now);
  superagents.escalateOwner(seq,event,now);
  const warning=superagents.snapshot(now).events.find(item=>item.event.relatedEvent===source);
  assert.equal(warning?.status,'unhandled');
  const escalation=warning!.event.id;
  queue.connectSuperagentChat(actor,'fixture-chat');
  // The owner's answer, as the owner's own command records it: the hold, then the Temporal answer.
  const {recordOwnerHold}=await import('../src/superagent/superagent-actions.ts');
  const {requestTemporalAnswer}=await import('../src/work/temporal-assignment-status.ts');
  const answer=async()=>{
    const record=recordOwnerHold(state,intake.id,'a','H2','ticket');
    return requestTemporalAnswer(store,intake.id,'127.0.0.1:7233','a',{hold:'H2',answer:'A1'},(action,decision)=>record(action,decision));
  };
  await answer();
  assert.equal(superagents.snapshot().events.find(item=>item.event.id===escalation)?.status,'handled');
  const audit=superagents.log().find(row=>row.event===source&&row.result==='handled');
  assert.ok(audit);
  const resolution={actor:'owner',at:audit.time,decision};
  const view={...context,state,running:[],needsYou:[],history:[],recent:[],drafts:[],banners:[]};
  const brief=buildSuperagentBrief(superagents,escalation,undefined,view,[]);
  assert.equal(brief.handled,true);
  assert.deepEqual(brief.resolution,resolution);
  const notice=await queue.wait(actor.name,{actor,timeoutMs:0});
  assert.deepEqual([notice?.kind,notice?.relatedEvent,notice?.reason,notice?.resolution],
    ['hold-resolved',source,'Hold resolved by owner.',resolution]);
  const chat=queue.reserveChatSend(actor.name,Date.now(),1_000);
  assert.ok(chat&&'event' in chat);
  assert.equal(chat.event.id,notice?.id);
  const {chatMessage}=await import('../src/superagent/superagent-chat.ts');
  const message=chatMessage(chat);
  assert.ok(message.includes(`Resolved by owner at ${audit.time}`));
  assert.ok(message.includes(`Decision: ${decision}`));
  assert.doesNotMatch(message,/crucible superagent (?:claim|answer)/);
  await assert.rejects(answer(),new RegExp(refusal));
});

test('the dashboard API redacts credentials pasted into goal and superagent report text',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-redaction-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const fixture=join(state,'fixture.json'),view=structuredClone(fixtureStates(NOW)['phone-hold-after-replan']!);
  const native=randomUUID(),superagent='sa_'+randomBytes(32).toString('base64url'),bearer=randomBytes(32).toString('base64url');
  const reason='Copied '+[native,superagent,bearer].join(' / ');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject({id:'sample',repo:state,target:'main',checks:[]});
  // 1.5.0 recorded a planner chat's owner token on its intake.
  const chat=store.createIntake('sample','A planner chat of 1.5.0');
  store.updateIntake(chat.id,chat.revision,{native:{session:randomUUID(),owner:{pid:process.pid,identity:'1234',token:native}}});
  store.close();
  view.needsYou[0]!.title=reason;
  const {superagentDashboardSnapshot}=await import('./superagent-dashboard-fixture.ts');
  const seeded=superagentDashboardSnapshot(view,NOW);
  seeded.superagent!.log[0]!.reason=reason;
  writeFileSync(fixture,JSON.stringify(seeded));
  const child=spawn(process.execPath,['--no-warnings',fileURLToPath(new URL('../src/dashboard.ts',import.meta.url)),
    '--state',state,'--fixture',fixture,'--port','0'],{
    env:{...process.env,LOCALAPPDATA:state,USERPROFILE:state},windowsHide:true,stdio:['ignore','pipe','inherit'],
  });
  const exited=once(child,'close');
  try{
    const address=await Promise.race([
      once(child.stdout,'data').then(([chunk])=>/http:\/\/127\.0\.0\.1:\d+/.exec(String(chunk))?.[0]),
      exited.then(()=>undefined),
    ]);
    assert.ok(address);
    const response=await fetch(address+'/api/dashboard',{signal:AbortSignal.timeout(5000)});
    assert.equal(response.status,200);
    const output=await response.text();
    assert.ok([native,superagent,bearer].every(token=>!output.includes(token)),'dashboard exposed a planted credential');
    assert.equal(JSON.parse(output).snapshot.needsYou[0].id,view.needsYou[0]!.id);
  }finally{child.kill();await exited;}
});

function previewState(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'crucible-preview-')),state=join(root,'state # copy'),app=join(root,'local-app-data');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(state);mkdirSync(app);
  new FactoryStore(join(state,'factory.sqlite')).close();
  async function serve(read:(port:number)=>Promise<void>,env:NodeJS.ProcessEnv=process.env){
    const child=spawn(process.execPath,['--no-warnings',fileURLToPath(new URL('../src/dashboard.ts',import.meta.url)),
      '--state',state,'--port','0'],{env:{...env,LOCALAPPDATA:app,CRUCIBLE_CONFIG:join(root,'config.json'),
      HF_DASHBOARD_PREVIEW:'1',HF_DASHBOARD_ROUTE_STATE:undefined,HF_DASHBOARD_ORIGINS:undefined,
      HF_DASHBOARD_TAILSCALE_USERS:undefined,HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1'},
      windowsHide:true,stdio:['ignore','pipe','inherit']});
    const exited=once(child,'close');
    try{await read(await dashboardFixturePort(child));}
    finally{
      if(child.exitCode===null&&child.signalCode===null)child.kill();
      await exited;
    }
  }
  return {state,app,serve};
}

test('a read-only preview leaves every served state file byte-identical after refresh and shutdown',async t=>{
  const {state,app,serve}=previewState(t);
  const file=join(state,'factory.sqlite'),source=join(dirname(state),'source.sqlite');
  writeFileSync(source,readFileSync(file));
  {
    using db=new DatabaseSync(source);
    db.exec('PRAGMA wal_autocheckpoint=0');
    db.prepare('INSERT INTO projects VALUES (?,?)').run('copied',JSON.stringify({id:'copied',repo:state,target:'main',checks:[]}));
    writeFileSync(file,readFileSync(source));
    writeFileSync(file+'-wal',readFileSync(source+'-wal'));
  }
  const retained=join(state,'dashboard','retained-reports.json');
  mkdirSync(dirname(retained));
  const saved='{\n  "reports": {},\n  "turns": {}\n}\n';
  writeFileSync(retained,saved);
  const files=()=>new Map(readdirSync(state,{recursive:true,withFileTypes:true}).map(entry=>{
    const file=join(entry.parentPath,entry.name);
    return [relative(state,file),entry.isFile()?readFileSync(file):null];
  }));
  const original=files();
  await serve(async port=>{
    const response=await fetch(`http://127.0.0.1:${port}/api/dashboard`,{signal:AbortSignal.timeout(10_000)});
    assert.equal(response.status,200);
    const {snapshot}=await response.json();
    assert.match(snapshot.banners[0],/^Read-only preview/);
    assert.equal(snapshot.projects[0].id,'copied','the preview reads committed rows from the copied WAL');
    assert.deepEqual(readdirSync(app),[],'preview must leave local app data empty while running');
  });
  assert.equal(readFileSync(retained,'utf8'),saved);
  const after=files();
  assert.deepEqual([...after.keys()].sort(),[...original.keys()].sort());
  for(const [file,bytes] of original)assert.deepEqual(after.get(file),bytes,file);
  assert.deepEqual(readdirSync(app),[]);
});

for(const hasReplayOnly of [true,false])test(`a read-only preview keeps open warnings after 300 newer events in a legacy queue ${hasReplayOnly?'with':'without'} replay_only`,async t=>{
  const {state,serve}=previewState(t),directory=join(state,'watcher'),file=join(directory,'queue.sqlite');
  mkdirSync(directory);
  const event={id:'legacy-banner',kind:'banner',time:'2026-01-02T00:00:00.000Z',project:null,goal:null,ticket:null,reason:'Fixture banner.'};
  const escalation={...event,id:'legacy-escalation',kind:'escalation',reason:'Fixture escalation.'};
  const related={...escalation,id:'related-escalation',relatedEvent:event.id};
  const acknowledged={...event,id:'acknowledged-banner'};
  const resolved={...escalation,id:'resolved-escalation',relatedEvent:acknowledged.id};
  const registration={name:'legacy-reader',events:['banner'],wake:{method:'wait'}};
  {
    using db=new DatabaseSync(file);
    db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE watch_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE watch_registrations (name TEXT PRIMARY KEY, document TEXT, created TEXT, cursor INTEGER, progress_cursor INTEGER);
      CREATE TABLE watch_events (seq INTEGER PRIMARY KEY, id TEXT, kind TEXT, project TEXT, goal TEXT,
        hold TEXT, body TEXT${hasReplayOnly?', replay_only INTEGER DEFAULT 0':''});
      CREATE TABLE watch_open_holds (key TEXT PRIMARY KEY, seq INTEGER);
      CREATE TABLE watch_pending_holds (name TEXT, seq INTEGER);
      CREATE TABLE watch_acknowledged (name TEXT, seq INTEGER);
    `);
    db.prepare('INSERT INTO watch_meta VALUES (?,?)').run('detector',String(Date.parse(event.time)));
    db.prepare('INSERT INTO watch_registrations VALUES (?,?,?,0,0)').run(registration.name,JSON.stringify(registration),'2026-01-01T00:00:00.000Z');
    const insert=db.prepare('INSERT INTO watch_events (id,kind,body) VALUES (?,?,?)');
    for(const warning of [acknowledged,resolved,event,escalation,related])insert.run(warning.id,warning.kind,JSON.stringify(warning));
    db.prepare('INSERT INTO watch_acknowledged VALUES (?,1)').run(registration.name);
    for(let i=0;i<300;i++){
      const progress={...event,id:'progress-'+i,kind:'progress',time:'2026-01-03T00:00:00.000Z'};
      insert.run(progress.id,progress.kind,JSON.stringify(progress));
    }
  }
  const original=readFileSync(file);
  await serve(async port=>{
    const response=await fetch(`http://127.0.0.1:${port}/api/dashboard`,{signal:AbortSignal.timeout(5000)});
    assert.equal(response.status,200);
    const {snapshot}=await response.json();
    assert.ok(snapshot.superagent,'preview should include the legacy watcher snapshot');
    assert.equal(snapshot.superagent.detectorHeartbeat,event.time);
    assert.deepEqual(snapshot.superagent.registrations.map((item:{name:string;lastEvent:string})=>[item.name,item.lastEvent]),
      [[registration.name,event.id]]);
    assert.equal(snapshot.superagent.events.length,260);
    assert.deepEqual(snapshot.superagent.events.filter((row:{event:{kind:string}})=>row.event.kind!=='progress'),[
      {event:related,status:'unhandled',registrations:[]},
      {event:escalation,status:'unhandled',registrations:[]},
      {event,status:'pending',registrations:[registration.name]},
      {event:resolved,status:'handled',registrations:[]},
    ]);
  });
  assert.deepEqual(readFileSync(file),original);
  assert.deepEqual(readdirSync(directory),['queue.sqlite']);
});

test('the dashboard attributes a delegated owner decision to the identity',async t=>{
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const {recordOwnerHold}=await import('../src/superagent/superagent-actions.ts');
  const {hashSuperagentToken,superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-delegated-')),queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),view=structuredClone(fixtureStates(now)['phone-hold-after-replan']!);
  const goal=view.needsYou[0]!,outcome=goal.outcomes[0]!;
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('lookout'),...superagentDefaults},now);
  queue.observe({time:new Date(now).toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:[{
    key:'hold',stable:true,hold:'H2',outcome:outcome.key,holdType:'ticket',
    event:{kind:'needs-owner',goal:goal.id,project:goal.project,ticket:'#42',reason:'A ticket needs an owner decision.'},
  }]});
  recordOwnerHold(state,goal.id,outcome.key,'H2','ticket','lookout')('amend','Use XML.','The person asked for XML.');
  const answer=withSuperagentDashboard(view,queue.superagents.snapshot(Date.now(),[goal.id])).needsYou[0]?.outcomes[0]?.superagentAnswer;
  assert.deepEqual([answer?.superagent,answer?.authority,answer?.decision],['lookout','owner','Use XML.']);
});

test('the Superagent page shows self-approvals as notices, and no selfapprove permission exists (#67)',async t=>{
  const {superagentDefaults,hashSuperagentToken,superagentPermissions}=await import('../src/superagent/superagent-queue.ts');
  const {readSuperagentSnapshot}=await import('../src/superagent/watch-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-selfapprove-')),queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('test credential'),...superagentDefaults});
  assert.ok(!(superagentPermissions as readonly string[]).includes('selfapprove'));
  queue.superagents.append({superagent:'lookout',action:'self-approve start',reason:'Checks changed',
    decision:'Project sample\nChecks before: a; b\nChecks after: a\nChanges: b removed\nWeakened: b removed',result:'ok'},Date.now());
  const snapshot=readSuperagentSnapshot(state,[])!;
  assert.ok(snapshot.log.some(row=>row.action==='self-approve start'&&/Checks after: a/.test(row.decision??'')));
  assert.match(snapshot.notices?.[0]??'',/lookout used owner authority: re-approved its own start grant for sample\. Checks weakened: b removed\./);
  assert.throws(()=>queue.superagents.permissions('lookout',['selfapprove' as never],[]),/Choose/);
});

test('the Superagent page snapshot exposes a project start grant and its audit',async t=>{
  const {superagentDefaults,hashSuperagentToken}=await import('../src/superagent/superagent-queue.ts');
  const {readSuperagentSnapshot}=await import('../src/superagent/watch-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-start-')),config=join(state,'crucible.json');
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const project={id:'sample',repo:state,target:'main',configFile:config,checks:[{kind:'test' as const,name:'check',executable:process.execPath,args:['-v']}]};
  writeFileSync(config,JSON.stringify(project));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject(project);}finally{store.close();}
  queue.installSuperagent({name:'lookout',project:project.id,tool:'codex',credential:randomUUID(),
    tokenHash:hashSuperagentToken('test credential'),...superagentDefaults});
  const run=(flag:string)=>spawnSync(process.execPath,['--no-warnings',fileURLToPath(new URL('../src/cli.ts',import.meta.url)),
    'superagent','permissions','lookout',flag,'start','--project',project.id,'--state',state],
    {cwd:state,encoding:'utf8',windowsHide:true,timeout:15_000,env:{...process.env,LOCALAPPDATA:state,USERPROFILE:state,HERDR_FACTORY_DASHBOARD:'off'}});
  const granted=run('--grant');
  assert.equal(granted.status,0,granted.stderr);
  const snapshot=readSuperagentSnapshot(state,[])!;
  const identity=snapshot.registrations[0]!.superagent!;
  assert.ok(identity.permissions.includes('start'));
  assert.deepEqual(identity.startGrants?.map(grant=>grant.project),['sample']);
  assert.match(identity.startGrants![0]!.checksHash,/^[0-9a-f]{64}$/);
  assert.equal(snapshot.log[0]?.action,'grant start');
  writeFileSync(config,JSON.stringify({...project,triage:{narrowingRounds:4}}));
  const reapproved=run('--grant');
  assert.equal(reapproved.status,0,reapproved.stderr);
  const refreshed=readSuperagentSnapshot(state,[])!;
  const grant=refreshed.registrations[0]!.superagent!.startGrants![0]!;
  assert.equal(grant.checksHash,identity.startGrants![0]!.checksHash);
  assert.notEqual(grant.permissionsHash,identity.startGrants![0]!.permissionsHash);
  assert.ok(refreshed.log[0]?.decision?.includes(grant.permissionsHash));
  const revoked=run('--revoke');
  assert.equal(revoked.status,0,revoked.stderr);
  const updated=readSuperagentSnapshot(state,[])!;
  assert.ok(!updated.registrations[0]?.superagent?.permissions.includes('start'));
  assert.equal(updated.registrations[0]?.superagent?.startGrants,undefined);
  assert.equal(updated.log[0]?.action,'revoke start');
});

for(const change of [{FAKE_TRACKER_OWNER_EDIT:'Keep this note.'},{FAKE_TRACKER_CHANGE_UPDATED_AT:'1'}])
test('a concurrent GitHub '+(change.FAKE_TRACKER_OWNER_EDIT?'body edit':'timestamp change')+' leaves a delivered ticket closed on the dashboard',async()=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-ticket-')),{env,calls}=fakeTrackerTools(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    store.registerProject({id:'reports',repo:state,target:'main',checks:[],tracker:{type:'github',repo:'acme/widgets'}});
    const intake=store.createIntake('reports','Export reports',{brief:{outcome:'Export reports',
      acceptance:['CSV includes a header'],dependencies:[]}});
    await openTickets(store,intake.id,{env});
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true]},{env:{...env,...change}});
    const binding=store.tickets(intake.id)[0];
    assert.equal(binding?.settlement?.outcome,'Delivered');
    assert.equal(ticketLink(binding)?.closed,true);
    assert.ok(!calls().some(call=>call.args[1]==='edit'));
    assert.deepEqual(calls().slice(-2).map(call=>call.args[1]),['comment','close']);
    assert.match(calls().at(-2)!.stdin,/(?:issue|description was) changed/);
  }finally{store.close();}
});

test('a parallel check does not pass a Verifier that has no verdict yet',()=>{
  const events = [event('Working',30),event('Submitted',20),event('Verifying',15,'a/verifier'),
    event('Checking',10,'a/check',{check:{phase:'candidate',position:1,total:1,startedAt:at(10)}})];
  const live = outcomeView(outcome({events}),{status:'RUNNING',target:'main'},new Map(),new Set());
  const steps = pipelineLanes(live).flatMap(lane=>lane.steps);
  assert.deepEqual(steps.filter(step=>['Verifier','Checks'].includes(step.name)).map(step=>[step.name,step.marker,step.current,step.currentStatus]),
    [['Verifier','running',true,'Reviewing'],['Checks','running',true,'Running']]);
});

test('a first-pass verdict leaves the Verifier step running while another review and a check run',()=>{
  const check = {phase:'candidate',tier:'fast',checkWorkspace:'clean',position:1,total:1,startedAt:at(2)} as const;
  const events = [event('Working',7),event('Submitted',5),event('Verifying',4,'a/verifier'),
    event('Verifying',3.5,'a/verifier-pass-2'),event('Verified',3,'a/verifier'),event('Checking',2,'a/check',{check})];
  const view = (events:TimedEvent[]) => outcomeView(outcome({events,tail:{role:'Verifier',text:'Running git diff',at:at(1)}}),
    {status:'RUNNING',target:'main'},new Map(),new Set());
  const live = view(events);
  const steps = pipelineLanes(live).flatMap(lane=>lane.steps);
  const verifier = steps.find(step=>step.name==='Verifier')!;
  assert.deepEqual([verifier.marker,verifier.note,verifier.end,stepDuration(verifier,NOW)],['running','1 of 2 passed',undefined,'4 min 00 s']);
  assert.equal(steps.find(step=>step.name==='Developer')?.marker,'passed');
  assert.equal(steps.find(step=>step.name==='Checks')?.marker,'running');
  assert.equal(live.step,'Fast check (clean checkout) running');
  assert.equal(live.tail?.role,'Verifier');

  for (const [result,state] of [['Verified','done'],['Rejected','failed']] as const) {
    const finished = view([...events,event(result,1,'a/verifier-pass-2')]).pipeline.find(step=>step.name==='Verifier');
    assert.deepEqual([finished?.state,finished?.end],[state,at(1)]);
  }
  const rejectedFirst = [...events.slice(0,4),event('Rejected',3,'a/verifier'),events[5]!];
  assert.equal(view(rejectedFirst).pipeline.find(step=>step.name==='Verifier')?.state,'current');
  assert.equal(view([...rejectedFirst,event('Verified',1,'a/verifier-pass-2')]).pipeline.find(step=>step.name==='Verifier')?.state,'failed');
});

test('one finished Verifier receipt counts toward first-pass progress before the round verdict',t=>{
  const root = mkdtempSync(join(tmpdir(),'hf-dashboard-parallel-review-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const candidate = 'a'.repeat(40);
  const first = join(root,'verifier'), second = join(root,'verifier-pass-2');
  for (const [directory,id,start] of [[first,'v1',at(4)],[second,'v2',at(3)]] as const) {
    mkdirSync(directory);
    writeFileSync(join(directory,'started.json'),JSON.stringify({id,startedAt:start}));
    writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',data:{content:JSON.stringify({candidate,pass:true})}})+'\n');
  }
  writeFileSync(join(first,'result.json'),JSON.stringify({id:'v1',completedAt:at(2),exitCode:0}));
  const reviews = [{directory:first,invocation:'v1'},{directory:second,invocation:'v2'}]
    .map((invocation,sequence)=>({...invocation,sequence,revision:0,stage:'Verifying',candidate}));
  const view = (reported:typeof reviews) => outcomeView(outcome({events:[event('Working',6),event('Submitted',5),...timedEvents(root,reported)]}),
    {status:'RUNNING',target:'main'},new Map(),new Set()).pipeline.find(step=>step.name==='Verifier');
  const verifier = view(reviews);
  assert.deepEqual([verifier?.state,verifier?.note],['current','1 of 2 passed']);

  writeFileSync(join(second,'result.json'),JSON.stringify({id:'v2',completedAt:at(1),exitCode:0}));
  // The workflow records one verdict for the round against the first Verifier's directory.
  const finished = view([...reviews,{...reviews[0]!,sequence:2,stage:'Verified'}]);
  assert.deepEqual([finished?.state,finished?.end],['done',at(1)]);
});

test('a passed check cannot finish the Checks step while another check is running',()=>{
  const check = {phase:'integration',tier:'fast',position:1,total:2,startedAt:at(2)} as const;
  const events = [event('Working',7),event('Submitted',5),event('Verifying',4,'a/verifier'),event('Verified',3,'a/verifier'),
    event('Checking',2,'a/check-1',{check}),event('CheckPassed',1,'a/check-2',{check:{...check,position:2}})];
  const view = (events:TimedEvent[]) => outcomeView(outcome({events}),{status:'RUNNING',target:'main'},new Map(),new Set())
    .pipeline.find(step=>step.name==='Checks');
  assert.deepEqual([view(events)?.state,view(events)?.note],['current','Fast check running']);
  assert.equal(view([...events,event('CheckPassed',0.5,'a/check-1',{check})])?.state,'done');
});

test('unlabelled sibling needs carry the requesting outcome key',()=>{
  const states = fixtureStates(NOW);
  for (const [state,key] of [['sibling-recheck','capture'],['sibling-approval','outcome']] as const) {
    const request = states[state]!.needsYou[0]!;
    const owner = request.outcomes.find(item=>item.key===key)!;
    assert.ok(request.outcomes.every(item=>!item.ticket));
    assert.equal(request.need?.outcome,key);
    assert.ok(request.need?.summary.includes(owner.title));
    assert.equal(request.outcomes.find(item=>item.key==='sibling')?.need,undefined);
  }
});

test('the dashboard retains a ruling review while it runs and after the owner is asked',()=>{
  const events = [event('Working',30),event('Rejected',20,'a/verifier'),event('Triage',15,'a/developer-triage-1',{end:at(12)}),
    event('Reviewing ruling',12,'a/developer-ruling-review-1')];
  const run = {status:'RUNNING',target:'main'};
  const live = outcomeView(outcome({events}),run,new Map(),new Set());
  assert.deepEqual(live.rulingSteps?.map(({name,state})=>[name,state]),[['Orchestrator triage','done'],['Ruling review','current']]);
  const held = outcomeView(outcome({events:[...events,event('NeedsOwner',10)],needs:{kind:'replan',reason:'Waiting for your decision',
    ask:{question:'Apply the rule?',suggestions:[],review:{verdict:'conflict',objection:'The rule changes a promised output.'}}}}),run,new Map(),new Set());
  assert.deepEqual(held.rulingSteps?.map(({state,note})=>[state,note]),[['done','Prepared a proposal'],['failed','The rule changes a promised output.']]);
});

test('goals of several projects carry their project id and name for the grids (public #48)',()=>{
  const view = dashboardView([goalView(goal({id:'a',project:'p',projectName:'testbed'}),NOW),
    goalView(goal({id:'b',project:'q',projectName:'billing'}),NOW)],{...context,projects:[...context.projects,{id:'q',name:'billing'}]});
  assert.deepEqual(view.running.map(item=>[item.id,item.project,item.projectName]).sort(),[['a','p','testbed'],['b','q','billing']]);
});

test('the project graph joins tracker issues to the newest retained run by issue identity',()=>{
  const issue = (id:number,repo='acme/widgets') => {
    const ref={tracker:'github' as const,id:String(id),url:'https://github.com/'+repo+'/issues/'+id};
    const link=ticketLink({title:'Issue '+id,intake:'fixture',outcome:'work',ticket:ref})!;
    return {...link,identity:link.identity!};
  };
  const retained = (id:number,phase:OutcomePhase,ref:NonNullable<ReturnType<typeof ticketLink>>=issue(id)) => ({
    key:'work-'+id+'-'+ref.identity,title:ref.title,ticket:{...ref,closed:true},phase,
    state:phase==='delivered'?'delivered' as const:'running' as const,step:'',rounds:0,pipeline:[],repairs:[],
  });
  const base = goalView(goal(),NOW);
  const old = {...base,id:'old',startedAt:at(30),outcomes:[retained(8,'delivered'),retained(9,'delivered')]};
  const newest = {...base,id:'new',startedAt:at(10),outcomes:[
    retained(8,'repairing',{...ticketLink({title:'Issue 8',intake:'new',outcome:'work',ticket:{
      tracker:'github',id:'008',url:'https://api.github.com/repos/ACME/widgets/issues/008',
    }})!}),
    retained(10,'running'),retained(8,'delivered',issue(8,'old/repo')),
  ]};
  const view = {running:[newest],needsYou:[],history:[old]};
  const counted = dashboardTickets(view);
  assert.deepEqual(counted.filter(entry=>entry.bucket==='running').map(entry=>entry.outcome.ticket?.identity),
    [issue(8).identity,issue(10).identity]);
  assert.deepEqual(counted.filter(entry=>entry.bucket==='delivered').map(entry=>entry.outcome.ticket?.identity),
    [issue(8,'old/repo').identity,issue(9).identity]);
  const {tickets} = projectTickets(view,'p',{issues:[
    {...issue(9),dependencies:[]}, {...issue(11),dependencies:[issue(8).identity,issue(99).identity]},
    {...issue(12),dependencies:[issue(11).identity]},
  ]});
  assert.deepEqual(tickets.map(entry=>[entry.outcome.ticket?.identity,entry.outcome.phase,entry.runs]),[
    [issue(8).identity,'repairing',2], [issue(10).identity,'running',1], [issue(8,'old/repo').identity,'delivered',1],
    [issue(9).identity,'open',1], [issue(11).identity,'tracker-queued',0], [issue(12).identity,'tracker-queued',0],
  ]);
  assert.deepEqual(tickets.slice(-2).map(entry=>entry.deps),[[tickets[0]!.key],[tickets[4]!.key]]);
  assert.equal(old.outcomes[1]!.phase,'delivered');
});

test('684 the attempt badge counts only runs that worked on the ticket and says how each earlier one ended',()=>{
  const ref={label:'#41',url:'https://github.com/acme/widgets/issues/41',identity:'github:acme/widgets#41',title:'Registry adapter'};
  const base=goalView(goal(),NOW);
  const run=(id:string,minutes:number,outcome:Record<string,unknown>,status:Record<string,unknown>={})=>({...base,...status,id,title:'Request '+id,startedAt:at(minutes),tickets:[ref],
    outcomes:[{key:'registry',title:'Registry adapter',ticket:ref,rounds:0,repairs:[],...outcome}]});
  const worked=[{name:'Developer',state:'done',at:at(1)},{name:'Verifier',state:'failed',at:at(1)}];
  const unstarted=[{id:'ticket-need',name:'Still needed?',state:'done',at:at(1)},{name:'Developer',state:'todo'},{name:'Merged',state:'todo'}];
  const blocked=run('blocked',50,{phase:'blocked',state:'blocked',step:'Blocked',reason:'The Verifier rejected the adapter three times.',pipeline:worked});
  const cancelled=run('cancelled',40,{phase:'stopped',state:'stopped',step:'Cancelled',pipeline:unstarted},{state:'stopped'});
  const waiting=run('waiting',35,{phase:'waits-for-ticket',state:'held',step:'Not started: waits for #40',pipeline:[]});
  const stopped=run('stopped',30,{phase:'stopped',state:'stopped',step:'Stopped',reason:'You stopped the run.',pipeline:[{name:'Developer',state:'stopped',at:at(30)}]},{state:'stopped'});
  const current=run('current',10,{phase:'repairing',state:'running',step:'Developer repairing',rounds:1,pipeline:worked});
  // Outcome fixtures carry only the fields the badge reads.
  const view={running:[current],needsYou:[],history:[stopped,waiting,cancelled,blocked]} as unknown as DashboardView;
  const shown=view.running[0]!;
  assert.equal(ticketRuns(view,shown).get('#41'),3,'the cancelled and the waiting run never worked on the ticket');
  assert.deepEqual(ticketAttempts(view,shown).get('#41')?.map(item=>[item.word,item.reason,item.request]),[
    ['Blocked','The Verifier rejected the adapter three times.','Request blocked'],['Stopped','You stopped the run.','Request stopped']]);
  const {tickets}=projectTickets(view,base.project);
  assert.deepEqual(tickets.map(entry=>[entry.goal?.id,entry.runs,entry.earlier?.map(item=>item.word)]),[['current',3,['Blocked','Stopped']]]);
  // A newest run that never started the ticket is the node but no attempt of its own.
  const later={...run('later',5,{phase:'stopped',state:'stopped',step:'Cancelled',pipeline:unstarted},{state:'stopped'})};
  const after={running:[],needsYou:[],history:[later,stopped,cancelled,blocked]} as unknown as DashboardView;
  assert.deepEqual(projectTickets(after,base.project).tickets.map(entry=>[entry.goal?.id,entry.runs]),[['later',2]]);
  assert.equal(ticketRuns(after,after.history[0]!).get('#41'),2);
  assert.deepEqual([1,2,3,4,11,12,13,21,22].map(attemptLabel),
    ['1st attempt','2nd attempt','3rd attempt','4th attempt','11th attempt','12th attempt','13th attempt','21st attempt','22nd attempt']);
});

test('the project graph draws every resolved dependency in retained tracker cycles',()=>{
  const base=goalView(goal(),NOW);
  for(const length of [2,3,5]){
    const issues=Array.from({length},(_,index)=>{
      const id=String(index+1);
      return ticketLink({title:'Issue '+id,intake:base.id,outcome:id,
        ticket:{tracker:'github',id,url:'https://github.com/acme/widgets/issues/'+id}})!;
    });
    const prerequisite=(index:number)=>(index+1)%length;
    const tracker={issues:issues.map((issue,index)=>({...issue,identity:issue.identity!,dependencies:[issues[prerequisite(index)]!.identity!]}))};
    const retained={...base,outcomes:issues.map((ticket,index)=>({...base.outcomes[0]!,key:String(index),ticket}))};
    const expected=issues.map((issue,index)=>issues[prerequisite(index)]!.label+'>'+issue.label).sort();
    const graph=projectGraph({running:[retained],needsYou:[],history:[]},'p',tracker);
    for(const width of [390,1156]){
      const {links}=graphLayout(graph,{width,height:600,narrow:width===390});
      assert.deepEqual(links.map(link=>link.from.label+'>'+link.to.label).sort(),expected,`${length}-issue cycle, ${width} px wide`);
    }
  }
});

test('the project graph reads the configured tracker queue with priority fallbacks and no writes',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-project-tracker-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const {env,calls}=fakeTrackerTools(state);
  const fixtures=join(state,'open-issues.json');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const project={id:'p',repo:state,target:'main',checks:[],tracker:{type:'github' as const,repo:'acme/widgets'}};
  store.registerProject(project);
  store.registerProject({...project,id:'untracked',tracker:{type:'none'}});
  store.registerProject({...project,id:'azure',tracker:{type:'azure-devops',organization:'https://dev.azure.com/acme',
    project:'Shop',workItemType:'Issue',areaPath:'Shop',closedState:'Closed'}});
  store.close();
  const row=(id:number,body?:string,labels?:{name:string}[])=>({number:id,title:'Issue '+id,
    html_url:'https://github.com/acme/widgets/issues/'+id,body,labels});
  writeFileSync(fixtures,JSON.stringify([
    row(1,'Queue position 1.5'),row(2,'Queue position 0'),row(10,'Queue position 2'),row(11,'Queue position 2'),
    row(14,'Queue position 1\nDepends on #10\nDepends on #999x\nDepends on #10'),
    row(30,'Queue position 90',[{name:'priority: P1'}]),row(38,undefined,[{name:'P1'}]),
    row(41,undefined,[{name:'P0'}]),row(30),{...row(50),pull_request:{}},null,
    {...row(60),html_url:'https://github.com/elsewhere/widgets/issues/60'},
    ...Array.from({length:89},(_,index)=>({...row(index+100),pull_request:{}})),row(3),
  ]));
  const read=(id='p',override:NodeJS.ProcessEnv={})=>readProjectTrackerQueue(state,id,{...env,FAKE_GH_OPEN_ISSUES_FILE:fixtures,...override});
  const queue=await read();
  assert.deepEqual(queue.issues.map(item=>item.label),['#41','#30','#38','#14','#10','#11','#1','#2','#3']);
  assert.deepEqual(queue.issues[3]!.dependencies,[queue.issues[4]!.identity]);
  assert.equal(queue.note,undefined);
  const lists=()=>calls().filter(call=>/\/issues$/.test(call.args[1]!));
  assert.deepEqual(lists().map(({tool,args,stdin})=>[tool,args.slice(0,6),args.at(-1),stdin]),[1,2].map(page=>[
    'gh',['api','repos/acme/widgets/issues','--hostname','github.com','--method','GET'],'page='+page,'',
  ]));
  assert.ok(calls().every(({args})=>args[0]==='api'&&args.includes('GET')));
  assert.deepEqual(await read('untracked'),{issues:[]});
  assert.match((await read('unknown')).note??'',/retained work/);
  assert.equal(lists().length,2);
  assert.match((await read('p',{FAKE_TRACKER_FAIL:'fixture unavailable'})).note??'',/retained work/);
  writeFileSync(fixtures,'{}');
  assert.match((await read()).note??'',/retained work/);
  writeFileSync(fixtures,JSON.stringify([null,{...row(60),title:''}]));
  assert.match((await read()).note??'',/retained work/);
  const az=(id:number,project='Shop',state='Active')=>({id,title:'Work item '+id,project,state,area:'Shop',
    description:'<div>Depends on <b>#7</b></div>',...(id===8?{tags:'feature; Priority: High'}:{})});
  const azItems=join(state,'az-items.json');
  writeFileSync(azItems,JSON.stringify([az(7),az(8),az(10,'Other'),az(12,'Shop','Closed')]));
  const azure=await read('azure',{FAKE_AZ_ITEMS_FILE:azItems});
  assert.deepEqual(azure.issues.map(item=>[item.label,item.url]),[
    ['AB#8','https://dev.azure.com/acme/Shop/_workitems/edit/8'],['AB#7','https://dev.azure.com/acme/Shop/_workitems/edit/7'],
  ]);
  assert.deepEqual(azure.issues[0]!.dependencies,[azure.issues[1]!.identity]);
  const azRead=calls().findLast(call=>call.action==='wiql')!;
  assert.deepEqual(azRead.args.slice(0,4),['devops','invoke','--area','wit']);
  assert.match((azRead.patch as unknown as {query:string}).query,/\[System.State\] NOT IN \([^)]*'Closed'[^)]*\).*\[System.AreaPath\] = 'Shop'/);
  assert.deepEqual(azRead.args.slice(-6),['--org','https://dev.azure.com/acme','--query','to_string(@)','--output','json']);
});

test('after a GitHub rename the queue stays readable and joins the tickets goals recorded under the old name (#1047)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-project-tracker-renamed-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const {env}=fakeTrackerTools(state),rows=join(state,'open-issues.json');
  writeFileSync(rows,JSON.stringify([1,2].map(id=>({html_url:'https://github.com/acme/widgets/issues/'+id,title:'Issue '+id,body:id===2?'Depends on #1':''}))));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const project={id:'p',repo:state,target:'main',checks:[],tracker:{type:'github' as const,repo:'acme/widgets'}};
  store.registerProject(project);
  store.registerProject({...project,id:'behind',tracker:{type:'github',repo:'acme/gadgets'}});
  const ticket={tracker:'github' as const,id:'1',url:'https://github.com/acme/gadgets/issues/1'};
  store.claimTicket({intake:store.createIntake('p','Issue 1').id,outcome:'outcome',title:'Issue 1',ticket});
  store.recordTicketLanding('p',ticket.url,{identity:'someone',at:new Date().toISOString()} as never);
  store.close();
  const read=(id:string,renamed:object)=>readProjectTrackerQueue(state,id,{...env,FAKE_GH_OPEN_ISSUES_FILE:rows,FAKE_GH_RENAMED:JSON.stringify(renamed)});
  const queue=await read('p',{'acme/gadgets':'acme/widgets'});
  assert.deepEqual(queue.issues.map(issue=>issue.label),['#1','#2']);
  assert.equal(queue.issues[0]!.identity,boundTicketIdentity(ticket),'the goal and the queue show one ticket');
  assert.equal(queue.issues[0]!.inProgressElsewhere,true,'and its landing still counts');
  assert.deepEqual(queue.issues[1]!.dependencies,[boundTicketIdentity(ticket)]);
  // The project still has the old name: GitHub lists the issues under the new one.
  assert.deepEqual((await read('behind',{'acme/gadgets':'acme/widgets'})).issues.map(issue=>issue.label),['#1','#2']);
  // The old name belongs to someone else now, so its ticket is another one.
  assert.notEqual((await read('p',{})).issues[0]!.identity,boundTicketIdentity(ticket));
});

test('a branch name marks a ticket only when its number can mean one (#1049)',()=>{
  const numbers=(branch:string)=>branchTickets(branch).map(({number,word})=>number+(word?':'+word:''));
  for(const branch of ['work-12','work/12-login','issue-012','issues/12','ticket#12','gh-12','ab12','#12','fix/12','fix-12','feature/12','12'])
    assert.deepEqual(numbers(branch),['12'],branch);
  for(const branch of ['release/24','release/24-1','releases/2','version/3','2026-12-22','v2','feature/oauth2','node-24','main'])assert.deepEqual(numbers(branch),[],branch);
  assert.deepEqual(numbers('feature/2-factor-login'),['2:factor']);
  assert.deepEqual(numbers('fix/404-page'),['404:page']);
  assert.deepEqual(numbers('12-fix-the-login-form'),['12:login']);
});

test('the queue marks a ticket In progress elsewhere for its branch, not for a number inside a name (#1049)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-project-tracker-branches-')),repo=join(state,'repo');
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  mkdirSync(repo);
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=T','-c','user.email=t@example.invalid',...args],{cwd:repo,stdio:'ignore',windowsHide:true});
  git('init','-b','main');git('commit','--allow-empty','-m','base');
  for(const branch of ['feature/2-factor-login','fix/404-page','release/24-1','7-reset-password','fix/8','work-9-anything'])git('branch',branch);
  const {env}=fakeTrackerTools(state),rows=join(state,'open-issues.json');
  writeFileSync(rows,JSON.stringify([[2,'Export the report'],[404,'Slow start'],[24,'Totals'],[7,'Reset a forgotten password'],[8,'Rounding'],[9,'Colors']]
    .map(([id,title])=>({html_url:'https://github.com/acme/widgets/issues/'+id,title}))));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[],tracker:{type:'github',repo:'acme/widgets'}});
  store.close();
  const queue=await readProjectTrackerQueue(state,'p',{...env,FAKE_GH_OPEN_ISSUES_FILE:rows});
  assert.deepEqual(queue.issues.filter(issue=>issue.inProgressElsewhere).map(issue=>issue.label),['#7','#8','#9']);
});

// #79: a shared Azure DevOps project is never listed whole. Without a scope the queue holds only the work items Crucible filed or bound,
// says how to set a scope, and each row carries a short description.
test('an Azure DevOps tracker queue lists its scope and the work items Crucible filed or bound, with descriptions',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-project-tracker-scope-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const {env,calls}=fakeTrackerTools(state);
  const items=join(state,'items.json');
  writeFileSync(items,JSON.stringify([
    {id:1,title:'Other team epic',area:'Shop\\Payments',description:'<div>Owned by someone else</div>'},
    {id:10,title:'Widgets feature',area:'Shop\\Widgets'},
    {id:11,title:'Widget sizes',parent:10,area:'Shop\\Widgets',description:'<div>Add <b>small</b> &amp; large sizes.</div><div>Queue position 1</div>'},
    {id:30,title:'Filed by Crucible',description:'x'.repeat(400)},
    {id:31,title:'Bound by the superagent'},
  ]));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const azure={type:'azure-devops' as const,organization:'https://dev.azure.com/acme',project:'Shop'};
  const project={id:'p',repo:state,target:'main',checks:[],tracker:azure};
  store.registerProject(project);
  store.registerProject({...project,id:'scoped',tracker:{...azure,scope:{kind:'parent',value:'10',inferred:true}}});
  const filed=store.createIntake('p','File a ticket');
  store.claimTicket({intake:filed.id,outcome:'outcome',title:'Filed',ticket:{tracker:'azure-devops',id:'30',url:'https://dev.azure.com/acme/Shop/_workitems/edit/30'}});
  store.createIntake('p','Work on AB#31',{requestedIssue:{url:'https://dev.azure.com/acme/Shop/_workitems/edit/31',id:'31',tracker:'azure-devops'}});
  store.close();
  const read=(id:string)=>readProjectTrackerQueue(state,id,{...env,FAKE_AZ_ITEMS_FILE:items});
  const unscoped=await read('p');
  assert.deepEqual(unscoped.issues.map(issue=>issue.label),['AB#30','AB#31'],'Never the other teams\' items');
  assert.match(unscoped.note??'',/no scope.*crucible setup tracker scope/i);
  assert.equal(unscoped.issues[0]!.summary,'x'.repeat(199)+'…');
  assert.equal(unscoped.issues[1]!.summary,undefined);
  const scoped=await read('scoped');
  assert.deepEqual(scoped.issues.map(issue=>[issue.label,issue.summary]),[['AB#11','Add small & large sizes.']]);
  assert.equal(scoped.note,undefined);
  assert.ok(calls().filter(call=>call.action==='wiql').every(call=>/\[Source\]\.\[System\.Id\] = 10/.test((call.patch as unknown as {query:string}).query)),
    'No listing queries the whole project: only the scope\'s subtree, and named work items read by id');
});

test('the project graph endpoint reads only the selected registered tracker',async t=>{
  const {state,app,serve}=previewState(t),fake=fakeTrackerTools(app);
  const rows=join(app,'open-issues.json');
  writeFileSync(rows,JSON.stringify([{html_url:'https://github.com/acme/widgets/issues/8',title:'A queued issue'}]));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const project={id:'p',repo:state,target:'main',checks:[],tracker:{type:'github' as const,repo:'acme/widgets'}};
  store.registerProject(project);
  store.registerProject({...project,id:'other',tracker:{type:'github',repo:'another/project'}});
  store.close();
  await serve(async port=>{
    const fetchDashboard=(path:string,method='GET')=>fetch('http://127.0.0.1:'+port+path,{method,signal:AbortSignal.timeout(10_000)});
    const main=await fetchDashboard('/api/dashboard');
    assert.equal(main.status,200);
    await main.json();
    assert.equal(fake.calls().length,0);
    assert.equal((await fetchDashboard('/api/project-tracker?project=unknown')).status,404);
    assert.equal((await fetchDashboard('/api/project-tracker?project=p','POST')).status,405);
    const response=await fetchDashboard('/api/project-tracker?project=p&repo=another%2Fproject');
    assert.equal(response.status,200);
    const data=await response.json();
    assert.deepEqual(data.issues.map((issue:{label:string})=>issue.label),['#8']);
    assert.deepEqual(fake.calls().map(({tool,args,stdin})=>[tool,args[0],args[1],args[5],stdin]),[
      ['gh','api','repos/acme/widgets/issues','GET',''],
    ]);
  },{...fake.env,FAKE_GH_OPEN_ISSUES_FILE:rows});
});

test('a rejected final review is a goal-level need and leaves every delivered ticket delivered',()=>{
  const request = fixtureStates(NOW)['final-review-rejected']!.needsYou[0]!;
  const summary = 'All 5 tickets were delivered. The final review of the whole goal did not pass: The reports use different totals.';
  const [card] = ownerCases(request);
  assert.ok(card && card.content.kind==='blocked');
  assert.equal(card.title,'Make reports consistent');
  assert.equal(card.ticketKey,undefined);
  assert.equal(card.trackerLabel,undefined);
  assert.equal(card.content.ticket,undefined);
  assert.equal(card.content.summary,summary);
  assert.equal(card.controls.find(item=>item.action==='compose')?.text,'Make reports consistent: '+summary);
  assert.equal(goalStatus(request,card).currentText,summary);
  for (const ticket of request.outcomes) {
    assert.equal(outcomeCase(request,ticket),undefined);
    assert.equal(outcomeStatus(ticket).label,'Delivered');
  }
});

test('a whole-goal rejection with no review evidence says no reason was recorded',()=>{
  const tickets = [ticket('4'),ticket('5')];
  const completed = goalView(goal({status:'COMPLETED',closedAt:at(1),aggregatePassed:false,tickets,
    outcomes:tickets.map(item=>outcome({key:item.label,ticket:item,receipt:{status:'Delivered'}}))}),NOW);
  assert.equal(needOf(completed)?.summary,
    'All 2 tickets were delivered. The final review of the whole goal did not pass: no reason was recorded');
});

test('the watcher reads dashboard attention, ticket and terminal states without copying project content',()=>{
  const secret='secret project text';
  const current=goalView(goal({openPlanningQuestion:secret+'?',outcomes:[
    outcome({key:'held',ticket:ticket('8',secret),events:[event('NeedsOwner',1)],needs:{id:'H1',kind:'recheck',reason:secret}}),
    outcome({key:'asking',ticket:ticket('9',secret),events:[event('Working',1)],approval:{invocation:'worker',thread:'thread',requestId:1,method:'approval',role:'Developer',command:secret}}),
    outcome({key:'done',ticket:ticket('10',secret),receipt:{status:'Delivered'},deliveryMatch:'exact',events:[event('Delivered',1)]}),
    outcome({key:'report',ticket:ticket('11',secret),receipt:{status:'Completed'}})
  ]}),NOW);
  const ended=goalView(goal({id:'stopped',status:'TERMINATED',closedAt:at(1)}),NOW);
  const view=dashboardView([current,ended],{...context,health:{temporal:'down',worker:'down',lastWorkerExit:'Last Crucible worker exit at '+at(1)+': '+secret}});
  const observed=watchObservation(view);
  assert.deepEqual(observed.active,['g1']);
  assert.deepEqual(observed.candidates.map(item=>[item.event.kind,item.event.ticket,item.event.reason]).sort(),[
    ['banner',null,'Temporal is unreachable.'],['banner',null,'The Crucible worker is down.'],
    ['needs-owner','#8','A ticket needs a re-check decision.'],['needs-owner','#8','An Orchestrator planning reply is needed.'],
    ['needs-owner','#9','A worker needs approval.'],['progress','#10','Ticket delivered.'],['goal-ended','#8','Goal terminated.']
  ].sort());
  assert.equal(observed.candidates.find(item=>item.hold==='H1')?.event.goal,'g1');
  assert.ok(observed.candidates.some(item=>item.key.startsWith('banner:worker-down:')));
  assert.ok(!JSON.stringify(observed).includes(secret));
});

// The portal words a delivery in several ways. The events come from the ticket's state, never from that wording (#1011).
test('every delivered ticket is announced, whatever its step label says',()=>{
  const delivered:Partial<OutcomeFacts>={receipt:{status:'Delivered'},deliveryMatch:'exact',events:[event('Delivered',1)]};
  const view=goalView(goal({status:'COMPLETED',closedAt:at(2),aggregatePassed:true,outcomes:[
    outcome({key:'plain',ticket:ticket('10'),...delivered}),
    outcome({key:'open',ticket:ticket('11'),...delivered,trackerCloseFailure:{at:at(1),reason:'HTTP 502',satisfied:false}}),
    outcome({key:'hand',ticket:ticket('12'),events:[event('Working',1)],
      manualLanding:{goal:'g1',outcome:'hand',base:'b'.repeat(40),commit:'c'.repeat(40),branch:'main',at:at(1),by:'owner'}}),
    outcome({key:'replaced',ticket:ticket('13'),receipt:{status:'Superseded'}}),
    outcome({key:'done-before',ticket:ticket('14'),...delivered,needChecks:[{phase:'dispatch',outcome:'already-done',applied:true,at:at(1),
      remaining:[],covered:[],detail:'Already on main'}]}),
    outcome({key:'unverified',ticket:ticket('15'),receipt:{status:'Delivered'},events:[event('Delivered',1)]}),
  ]}),NOW);
  assert.deepEqual(view.outcomes.map(item=>[item.state,item.step]),[['delivered','Delivered'],['delivered','Tracker close failed'],
    ['delivered','Delivered (landed by hand)'],['delivered','Superseded'],['delivered','Already satisfied'],
    ['delivered','Delivered (not verified)']]);
  assert.deepEqual(watchObservation(dashboardView([view],context)).candidates.filter(item=>item.event.kind==='progress')
    .map(item=>[item.event.ticket,item.event.reason]),['#10','#11','#12','#14','#15'].map(label=>[label,'Ticket delivered.']));
});

test('a worker terminal prompt raises its event from the recorded prompt, not from the step label',()=>{
  const view=goalView(goal({outcomes:[outcome({ticket:ticket('8'),events:[event('Working',1)],
    prompt:{role:'Developer',kind:'permission',at:at(1)}})]}),NOW);
  const reasons=()=>watchObservation(dashboardView([view],context)).candidates.map(item=>item.event.reason);
  assert.ok(reasons().includes('A worker needs a reply at its terminal.'));
  view.outcomes[0]!.step='Developer needs you';
  assert.ok(reasons().includes('A worker needs a reply at its terminal.'));
});

test('queued ticket progress keeps its original wording when the dashboard later reports the goal ending',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-progress-'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const start=Date.now();
  t.mock.timers.enable({apis:['Date'],now:start});
  const delivered=outcome({key:'done',ticket:ticket('10'),receipt:{status:'Delivered'},deliveryMatch:'exact',events:[
    event('Delivered',1,'fixture',{at:new Date(start+1000).toISOString()}),
  ]});
  const running=goal({outcomes:[delivered]});
  const observe=(facts:GoalFacts,offset:number)=>{
    const time=start+offset;
    queue.observe(watchObservation(dashboardView([goalView(facts,time)],{...context,at:new Date(time).toISOString()})));
  };
  queue.register({name:'early-reader',events:['progress']});
  queue.register({name:'late-reader',events:['progress','goal-ended']});
  observe(running,1000);
  assert.equal(queue.progress('early-reader',event=>assert.equal(event.reason,'Ticket delivered.')),true);
  observe({...running,status:'COMPLETED',closedAt:new Date(start+2000).toISOString()},2000);
  assert.equal((await queue.wait('late-reader',{timeoutMs:0}))?.kind,'goal-ended');
  assert.equal(queue.progress('late-reader',event=>{
    assert.equal(event.ticket,'#10');
    assert.equal(event.reason,'Ticket delivered.');
  }),true);
  assert.equal(queue.progress('late-reader',()=>assert.fail('Ticket progress was delivered twice.')),false);
});

test('every dashboard owner card kind has one matching watcher event across repeated refreshes',async t=>{
  const blocked=outcome({ticket:ticket('8'),receipt:{status:'Blocked'},events:[event('Working',1)]});
  const running=outcome({key:'other',ticket:ticket('9'),events:[event('Working',1)]});
  const hold=(kind:'decision'|'recheck'|'replan')=>outcome({ticket:ticket('8'),events:[event('NeedsOwner',1)],
    needs:{id:'H1',kind,reason:'A decision is due.'}});
  const cases={
    question:{admitted:false,lastSpeaker:'assistant',lastReply:'Which input?'},
    're-check':{outcomes:[hold('recheck')]},
    approval:{outcomes:[outcome({ticket:ticket('8'),events:[event('Working',1)],
      approval:{invocation:'worker',thread:'thread',requestId:1,method:'approval',role:'Developer'}})]},
    'owner-decision':{outcomes:[hold('decision')]},
    're-planning':{outcomes:[hold('replan')]},
    'blocked-after-repairs':{outcomes:[{...blocked,events:[...blocked.events,event('Working',1,'a/developer-repair-1')],
      repairs:[{round:1,cause:'Check',findings:['The check failed.']}]},running]},
    blocked:{outcomes:[blocked,running]},
    'crucible-fault':{outcomes:[{...blocked,receipt:{status:'Blocked',failureCode:'CRUCIBLE_GUARD_DENIED'}},running]},
    'external-wait':{workerRecovery:{reason:'Worker recovery stopped.',command:'crucible worker'}},
    'cost-budget':{outcomes:[{...running,key:'main',ticket:ticket('8')}]},
    'dependent-continuation':{admitted:false,ready:true,continuedDependants:true},
  } satisfies Record<NeedKind,Partial<GoalFacts>>;
  for(const [kind,facts] of Object.entries(cases))await t.test(kind,()=>{
    const state=mkdtempSync(join(tmpdir(),'hf-card-event-')),queue=new WatchQueue(state);
    try{
      const base=goalView(goal(facts),NOW);
      const view=withCostHolds(dashboardView([base],context),kind==='cost-budget'?[{id:'C1',goal:base.id,ticket:'main',reason:'Goal limit reached.'}]:[]);
      const current=[...view.needsYou,...view.running].find(item=>item.id===base.id)??base;
      const [card,...rest]=ownerCases(current).filter(item=>item.attention);
      assert.equal(card?.content.kind,kind);
      assert.deepEqual(rest,[]);
      queue.observe(watchObservation(dashboardView([],{...context,at:at(2)})));
      const observation=watchObservation(view);
      queue.observe(observation);
      queue.observe({...observation,time:new Date(NOW+1000).toISOString()});
      assert.deepEqual(observation.candidates.filter(row=>row.event.goal===current.id).map(row=>[row.event.kind,row.event.ticket]),
        [['needs-owner',card?.trackerLabel??'#8']]);
      assert.equal(queue.wakeEventsAfter(0).events.filter(row=>row.kind==='needs-owner').length,1);
    }finally{queue.close();rmSync(state,{recursive:true,force:true});}
  });
});

for(const status of ['blocked','failed','cancelled','goal ended blocked'] as const)test(`the watcher handles ${status} once`,t=>{
  const other=outcome({key:'working',ticket:ticket('9'),events:[event('Working',1)]});
  const failed=status==='failed', cancelled=status==='cancelled', ended=status==='goal ended blocked';
  const stopped=outcome({ticket:ticket('8'),events:[event('Working',2),...(ended?[event('CI failed',1,'a/ci',{
    ci:{name:'Required CI',conclusion:'failure'},
  })]:[])],receipt:{
    status:'Blocked',reason:failed?"The outcome's workflow failed: fixture failure":'Fixture stop',
  },...(cancelled?{cancelled:true}:{})});
  const facts=goal({outcomes:ended?[stopped]:[stopped,other],...(ended?{status:'COMPLETED',closedAt:at(1)}:{})});
  const current=goalView(facts,NOW);
  const view=dashboardView([current],context);
  if(cancelled){
    assert.equal(current.outcomes[0]?.step,'Cancelled');
    assert.equal(view.needsYou.length,0);
    assert.deepEqual(ownerCases(current),[]);
  }else assert.equal(view.needsYou.length,1);
  const state=mkdtempSync(join(tmpdir(),'hf-ticket-event-')),queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  queue.observe(watchObservation(dashboardView([],{...context,at:at(2)})));
  const observation=watchObservation(view);
  queue.observe(observation);
  queue.observe({...observation,time:new Date(NOW+1000).toISOString()});
  const expected=ended?'goal-ended':'needs-owner';
  assert.deepEqual(observation.candidates.filter(row=>row.event.goal===current.id).map(row=>[row.event.kind,row.event.ticket]),
    cancelled?[]:[[expected,'#8']]);
  assert.equal(queue.wakeEventsAfter(0).events.filter(row=>row.kind===expected).length,cancelled?0:1);
});

test('a completed split goal with a rejected aggregate is blocked even when all tickets were delivered',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-rejected-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try {
    const project={id:'p',repo:state,target:'main',checks:[],configFile:join(state,'crucible.json')};
    const draft=store.createIntake('p','Split the work into two tickets.',{project});
    const intake=store.updateIntake(draft.id,draft.revision,{pending:false,
      temporalAdmission:{workflowId:'goal',runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0}});
    const data=new DashboardData(state,'http://localhost:8233/');
    data.reports.set('run',{value:{runId:'run',status:'COMPLETED',closedAt:at(1),aggregate:false,aggregateFinding:'The two reports disagree.',
      receipts:[{key:'a',status:'Delivered'},{key:'b',status:'Delivered'}]}});
    const finished=goalView(await data.goalFacts(store,intake,'testbed'),NOW);
    const view=dashboardView([finished],context);
    assert.deepEqual(finished.outcomes.map(item=>item.state),['delivered','delivered']);
    assert.deepEqual([finished.state,finished.result],['blocked','blocked']);
    assert.equal(view.needsYou[0]?.need?.summary,
      'All 2 tickets were delivered. The final review of the whole goal did not pass: The two reports disagree.');
    assert.equal(watchObservation(view).candidates.find(item=>item.event.kind==='goal-ended')?.event.reason,'Goal blocked.');

    // Older retained reports can recover the finding from the accepted revision's local review.
    const report = data.reports.get('run')!.value!;
    data.reports.set('run',{value:{...report,aggregateFinding:undefined}});
    for (const [revision,minutes,finding] of [[0,3,'The totals differ.'],[1,2,'A different review failed.']] as const) {
      const base = join(data.artifactRoot(intake.id),'temporal-'+revision,'review');
      const directory = join(base,'verifier');
      mkdirSync(directory,{recursive:true});
      writeFileSync(join(base,'aggregate-base.txt'),'fixture');
      writeFileSync(join(directory,'started.json'),JSON.stringify({startedAt:at(minutes)}));
      writeFileSync(join(directory,'result.json'),JSON.stringify({completedAt:at(1)}));
      writeFileSync(join(directory,'stdout.log'),JSON.stringify({candidate:'fixture',pass:false,findings:[finding]}));
    }
    const retained = goalView(await data.goalFacts(store,intake,'testbed'),NOW);
    assert.equal(needOf(retained)?.summary,
      'All 2 tickets were delivered. The final review of the whole goal did not pass: The totals differ.');
  } finally {store.close();}
});

test('the watcher permission banner requires an existing hook registration',async t=>{
  const state=watchHookState(t);
  if(!state)return;
  const watcher=join(state,'watcher'),file=join(watcher,'queue.sqlite');
  watchAcl(state);
  const queue=new WatchQueue(state);
  const banners=()=>dashboardView([],{...context,health:{...context.health,watcherWarning:queue.hookWarning}}).banners;
  const hook={name:'hook',wake:{method:'command' as const,cwd:state,command:{line:'echo fixture'}}};
  try {
    watchAcl(watcher,{reset:'private',grant:'Modify'});
    assert.throws(()=>queue.register(hook),/Watcher hooks/i);
    assert.deepEqual(banners(),[]);
    queue.register({name:'reader'});
    const db=new DatabaseSync(file);
    try {db.exec("INSERT OR REPLACE INTO watch_meta VALUES ('hooks-disabled','yes')");}
    finally {db.close();}
    assert.deepEqual(banners(),[],'older queues may retain a stale disabled flag');

    watchAcl(watcher);
    queue.register(hook);
    assert.deepEqual(banners(),[]);
    watchAcl(watcher,{grant:'Modify'});
    assert.equal(await queue.verifyHooks(),false);
    assert.match(banners().join('\n'),/Watcher hooks are disabled/);
    queue.unregister(hook.name);
    assert.deepEqual(banners(),[]);
  } finally {queue.close();}
});

test('a completed split goal without a passing final review is blocked in the dashboard and watcher',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-rejected-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try {
    await new GitDelivery().command(state,'init','-b','main');
    const project={id:'p',repo:state,target:'main',checks:[],configFile:join(state,'crucible.json')};
    store.registerProject(project);
    assert.deepEqual(store.fenceDrainedRepository(state,'fixture'),[]);
    assert.deepEqual(store.selectTemporalRoute(state,'fixture'),[]);
    const draft=store.createIntake('p','Split the work into two tickets.',{project});
    const intake=store.updateIntake(draft.id,draft.revision,{pending:false,
      temporalAdmission:{workflowId:'goal',runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0,
        workflowType:'goalWorkflow'}});
    for (const [outcome,id] of [['a','8'],['b','9']] as const)
      assert.ok(store.claimTicket({intake:intake.id,outcome,title:`Ticket ${id}`,ticket:{tracker:'github',id,url:`https://github.com/acme/widgets/issues/${id}`}}));
    const data=new DashboardData(state,'http://localhost:8233/');
    const report={runId:'run',status:'COMPLETED',closedAt:at(1),
      receipts:[{key:'a',status:'Delivered' as const},{key:'b',status:'Delivered' as const}]};
    const read=async (aggregate:{aggregate?:boolean;aggregateUnavailable?:string;aggregateFindings?:string[];aggregateContractCoverage?:string})=>{
      data.reports.set('run',{value:{...report,...aggregate}});
      const finished=goalView(await data.goalFacts(store,intake,'testbed'),NOW);
      const view=dashboardView([finished],context);
      const ended=watchObservation(view).candidates.find(item=>item.event.kind==='goal-ended')?.event;
      assert.deepEqual(finished.outcomes.map(item=>item.state),['delivered','delivered']);
      return {finished,view,ended};
    };
    const unavailable=await read({aggregateUnavailable:'The Verifier produced no structured result.'});
    assert.deepEqual([unavailable.finished.state,unavailable.ended?.state],['blocked','blocked']);
    assert.equal(unavailable.finished.pipeline.find(step=>step.id==='final-review')?.state,'failed');
    assert.match(unavailable.view.needsYou[0]?.need?.findings?.[0]??'',
      /^Final review could not run: The Verifier produced no structured result\.$/i);
    assert.match(unavailable.finished.headline??'',/^All 2 tickets were delivered\. Final review could not run/i);

    const missing=await read({});
    assert.deepEqual([missing.finished.state,missing.ended?.state],['blocked','blocked']);
    const pendingCoverage='0 of 1 invariants proven; pending: INV-2; missing: none';
    const passed=await read({aggregate:true,aggregateContractCoverage:pendingCoverage});
    assert.deepEqual([passed.finished.state,passed.ended?.state],['delivered','delivered']);
    assert.equal(passed.finished.pipeline.find(step=>step.id==='final-review')?.note,pendingCoverage);

    const coverageFinding='INV-4: No recorded test tagged ordered.';
    const failedCoverage=await read({aggregate:false,aggregateFindings:[coverageFinding],
      aggregateContractCoverage:'0 of 1 invariants proven; pending: none; missing: INV-4'});
    assert.deepEqual([failedCoverage.finished.state,failedCoverage.ended?.state],['blocked','blocked']);
    assert.deepEqual(failedCoverage.finished.pipeline.find(step=>step.id==='final-review')?.findings,[coverageFinding]);

    const legacyFinding='Aggregate review needs a matching candidate and independent goal evidence';
    const legacyResult={outcomes:report.receipts,aggregate:{pass:false,repairable:false,directory:'review',
      candidate:'candidate',fingerprint:'fixture',findings:[legacyFinding],evidence:[]}};
    const client={options:{namespace:'default'},getHandle:()=>({
      describe:async()=>({workflowId:'goal',runId:'run',type:'goalWorkflow',taskQueue:'fixture',
        memo:{assignmentFingerprint:'fixture'},status:{name:'COMPLETED'}}),result:async()=>legacyResult,
    })} as unknown as Parameters<typeof routedAssignmentStatus>[0];
    const status=await routedAssignmentStatus(client,store,intake.id);
    assert.ok('aggregate' in status && status.aggregate);
    assert.equal(status.aggregate.status,'unavailable');
    assert.ok(!('pass' in status.aggregate));
    const projected=await read(finalReviewReport(status.aggregate));
    assert.deepEqual([projected.finished.state,projected.ended?.state],['blocked','blocked']);
    assert.match(projected.finished.headline??'',/Final review could not run/);

    const findings=['The combined change drops the export header.','The merged archive omits its manifest.'];
    const rejected=await read({aggregate:false,aggregateFindings:findings});
    assert.deepEqual([rejected.finished.state,rejected.ended?.state],['blocked','blocked']);
    assert.equal(rejected.ended?.reason,'Goal blocked.');
    assert.deepEqual(rejected.view.needsYou[0]?.need?.findings,findings);
    assert.equal(rejected.view.needsYou[0]?.need?.ticket,undefined);
    assert.match(rejected.view.needsYou[0]?.need?.summary??'',/all 2 tickets.*delivered/i);
    assert.match(rejected.view.needsYou[0]?.need?.suggestions[0]?.text??'',/^Split the work into two tickets/);

    const expiredReason='The owner response window expired. Final review could not run: The Verifier returned no usable verdict.';
    const expired=await read(finalReviewReport({status:'blocked',reason:expiredReason}));
    assert.deepEqual([expired.finished.state,expired.ended?.state],['blocked','blocked']);
    assert.equal(expired.view.needsYou[0]?.need?.findings?.[0],expiredReason);

    const retained=join(data.artifactRoot(intake.id),'temporal-'+intake.temporalAdmission!.revision,'final');
    const verifier=join(retained,'verifier');
    mkdirSync(verifier,{recursive:true});
    writeFileSync(join(retained,'aggregate-base.txt'),'candidate');
    writeFileSync(join(verifier,'started.json'),JSON.stringify({startedAt:at(2)}));
    writeFileSync(join(verifier,'result.json'),JSON.stringify({exitCode:0,completedAt:at(1)}));
    writeFileSync(join(verifier,'stdout.log'),JSON.stringify({waiting:{kind:'external',reason:'Tracker evidence was unavailable.'}}));
    const legacy=await read({aggregate:false});
    assert.deepEqual([legacy.finished.state,legacy.ended?.state],['blocked','blocked']);
    assert.match(legacy.finished.headline??'',/Final review could not run/);
  } finally {store.close();}
});

test('a goal without a required final review can still be delivered with a note',()=>{
  const finished=goalView(goal({status:'COMPLETED',closedAt:at(1),outcomes:[outcome({receipt:{status:'Delivered'},deliveryMatch:'exact'})],
    aggregateUnavailable:'The Verifier was unavailable.'}),NOW);
  assert.equal(finished.state,'delivered');
  assert.equal(finished.reason,'Final review could not run: The Verifier was unavailable.');
  assert.equal(finished.outcomes[0]?.headline,'Delivered to main. Final review could not run: The Verifier was unavailable.');
});

test('a standalone final review that could not run shows the goal owner a Re-check card',()=>{
  const aggregateHold={id:'H1',kind:'recheck' as const,
    reason:'Final review could not run: The staging service is down.',resumeCondition:'Staging responds again.'};
  const facts={...goal({title:'Deliver the export and archive',tickets:[ticket('8'),ticket('9')],outcomes:[
    outcome({key:'export',receipt:{status:'Delivered'}}),outcome({key:'archive',receipt:{status:'Delivered'}}),
  ]}),aggregateHold};
  const current=goalView(facts,NOW);
  const view=dashboardView([current],context);
  assert.equal(current.state,'waiting');
  assert.equal(current.pipeline.find(step=>step.id==='final-review')?.note,aggregateHold.reason);
  const card=view.needsYou[0]?.need;
  assert.equal(card?.kind,'re-check');
  assert.equal(card.ticket,undefined);
  assert.match(card.summary,/Final review could not run: The staging service is down/i);
  assert.match(card.summary,/staging responds again/i);
  assert.equal(card.suggestions.find(suggestion=>suggestion.primary)?.action,'recheck');
  assert.equal(card.suggestions.find(suggestion=>suggestion.primary)?.hold,'H1');
  const notices=watchObservation(view).candidates;
  assert.equal(notices.find(item=>item.hold==='H1')?.event.ticket,null);
  assert.ok(notices.every(item=>item.event.kind!=='goal-ended'));

  const pending=goalView({...facts,aggregateHold:undefined,outcomes:[facts.outcomes[0]!,
    outcome({key:'archive',ticket:ticket('9'),events:[event('NeedsOwner',1)],needs:aggregateHold}),
  ]},NOW);
  const pendingCard=dashboardView([pending],context).needsYou[0]?.need;
  assert.equal(pendingCard?.kind,card.kind);
  assert.equal(pendingCard?.summary,card.summary);
  assert.equal(pendingCard?.suggestions.find(suggestion=>suggestion.primary)?.outcome,'archive');
  assert.equal(pendingCard?.suggestions.find(suggestion=>suggestion.primary)?.hold,'H1');
});

test('the watcher permission warning is visible on the dashboard even when no goals are active',()=>{
  const health={...context.health,watcherWarning:'Watcher hooks are disabled because the state and queue are not owner-writable only.'};
  assert.ok(dashboardView([],{...context,health}).banners.includes(health.watcherWarning));
});

test('an explicit owner-pending false settles a conversation outside Needs you',()=>{
  const reply=goalView(goal({admitted:false,lastSpeaker:'assistant',lastReply:'Nothing is pending in this conversation.',ownerPending:false}),NOW);
  const view=dashboardView([reply],context);
  assert.deepEqual(view.needsYou,[]);
  assert.equal(view.history[0]?.step,'Conversation settled');
  assert.deepEqual(view.history[0]?.actions,['discard']);
  const admission={revision:0,namespace:'p',taskQueue:'q',fingerprint:'f',workflowId:'g',runId:'g1'};
  const questions=[{role:'assistant' as const,content:'Which export format should we use?'}];
  assert.equal(openIntakeQuestion({temporalAdmission:admission,messages:questions}),questions[0]!.content);
  assert.equal(openIntakeQuestion({temporalAdmission:admission,
    messages:[...questions,{role:'assistant',content:'Nothing is pending in this conversation.',ownerPending:false}]}),undefined);
});

test('the dashboard shows the active release and retains the release each goal started on',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-release-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const release={id:'2026.12.01',commit:'3fcb2e4'+'0'.repeat(33),activatedAt:'2026-12-01T19:40:00.000Z',previous:null,changes:['Fix delivery']};
  const next={...release,id:'2026.12.01.2',version:'3.4.0-canary.20261202.2',channel:'canary',previous:release.id,
    activatedAt:'2026-12-02T19:40:00.000Z'};
  const file=join(state,'releases.json');
  writeFileSync(file,JSON.stringify([release]));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:state,target:'main',checks:[]});
    const intake=store.createIntake('p','Start a goal.');
    assert.equal(intake.release,release.id);
    const data=new DashboardData(state,'http://localhost:8233','build',()=>undefined);
    data.observeTemporal=async()=>{};
    const {version}=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
    const initial=await data.refresh();
    assert.equal(initial.versionLabel,`Crucible ${version} (commit 3fcb2e4, activated 2026-12-01 19:40 UTC)`);
    assert.match(releaseFooter(initial.release,initial.versionLabel),/stable channel/);
    const intermediate={...next,id:'2026.12.02',activatedAt:'2026-12-02T08:00:00.000Z'};
    writeFileSync(file,JSON.stringify([release,intermediate,next]));
    const guard=join(state,'native','sample','mvp-guard');
    mkdirSync(guard,{recursive:true});
    writeFileSync(join(guard,'events.jsonl'),[release,intermediate,next,next].map(({activatedAt},i)=>JSON.stringify({
      type:'tool.guard_denied',invocation:'sample',at:activatedAt,reason:'fixture',rule:'WRITE_SCOPE',observed:i===3,
    })).join('\n'));
    const view=await data.refresh();
    assert.deepEqual(view.banners.filter(line=>line.startsWith('Worker guard')),[]);
    assert.equal(view.guardInfo,'Worker guard, 3.4.0-canary.20261202.2 (2026.12.01.2): 1 refused · 1 observed');
    assert.deepEqual(watchObservation(view).candidates,watchObservation(initial).candidates);
    assert.deepEqual(view.release,next);
    assert.equal(view.running[0]?.release,release.id);
    assert.equal(view.versionLabel,'Crucible 3.4.0-canary.20261202.2 (commit 3fcb2e4, activated 2026-12-02 19:40 UTC)');
    assert.match(releaseFooter(view.release,view.versionLabel),/canary channel/);
    assert.match(releaseFooter(view.release,view.versionLabel,'3.4.0-canary.20261202.10'),
      /Crucible 3\.4\.0-canary\.20261202\.2 .*Update available 3\.4\.0-canary\.20261202\.10$/);
    writeFileSync(file,JSON.stringify([release,intermediate,next,{...next,id:'2026.12.03',activatedAt:'2026-12-03T19:40:00.000Z'}]));
    const empty=await data.refresh();
    assert.equal(empty.guardInfo,undefined);
    assert.deepEqual(empty.banners.filter(line=>line.startsWith('Worker guard')),[]);
  }finally{store.close();}
});

test('release notes persist across dashboard refreshes for each activation; dismissing them is the browser\'s own (#976)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-whats-new-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  new FactoryStore(join(state,'factory.sqlite')).close();
  const file=join(state,'releases.json');
  const previous={id:'2026.12.01',version:'1.1.1',commit:'a'.repeat(40),activatedAt:'2026-12-01T12:00:00Z',previous:null,changes:[]};
  const latest={...previous,id:'2026.12.02',previous:previous.id,version:'1.3.0',commit:'b'.repeat(40)};
  const dashboard=()=>{
    const data=new DashboardData(state,'http://localhost:8233','build',()=>undefined);
    data.observeTemporal=async()=>{};
    return data;
  };
  writeFileSync(file,JSON.stringify([previous]));
  assert.equal((await dashboard().refresh()).whatsNew,undefined);
  writeFileSync(file,JSON.stringify([previous,latest]));
  const notes=(await dashboard().refresh()).whatsNew;
  assert.deepEqual(notes?.sections.map(section=>section.version),['1.2.0','1.2.1','1.3.0']);
  assert.deepEqual((await dashboard().refresh()).whatsNew,notes);
  assert.equal(notes?.releaseId,latest.id,'the page keys its dismissal by the activation');
  const next={...latest,id:'2026.12.03',version:'1.3.1-canary.20261203',channel:'canary',updatedFrom:'1.2.1'};
  writeFileSync(file,JSON.stringify([previous,latest,next]));
  assert.equal((await dashboard().refresh()).whatsNew?.releaseId,next.id);
});

test('an ambiguous Orchestrator reply stays under Needs you',()=>{
  const view=goalView(goal({admitted:false,status:undefined,tickets:[],outcomes:[],
    lastSpeaker:'assistant',lastReply:'Please select CSV or JSON',ready:false,turns:[{at:at(61),end:at(60)}]}),NOW);
  assert.equal(view.needsYou,true);
  assert.ok(view.actions.includes('reply'));
});

test('legacy replies retain unanswered drafts and explicit replies honor ownerPending',()=>{
  const delivered=outcome({receipt:{status:'Delivered'}});
  const blocked=outcome({receipt:{status:'Blocked'},repairs:[{round:1,cause:'Check',at:at(16000),findings:['Check failed.']}]});
  const cases:Record<string,Partial<GoalFacts>>={
    delivered:{status:'COMPLETED',closedAt:at(1),outcomes:[delivered],lastReply:'The change was delivered.'},
    cancelled:{status:'CANCELLED',closedAt:at(2)},
    terminated:{status:'TERMINATED',closedAt:at(3)},
    timeout:{status:'TIMED_OUT',closedAt:at(4)},
    'blocked after repairs':{status:'COMPLETED',closedAt:at(15000),outcomes:[blocked]},
    'final review blocked':{status:'COMPLETED',closedAt:at(14000),aggregatePassed:false,
      outcomes:[{...delivered,key:'first'},{...delivered,key:'second'}]},
    'recent block':{status:'COMPLETED',closedAt:at(10),outcomes:[blocked]},
    draft:{admitted:false,turns:[{end:at(120)}]},
    question:{admitted:false,turns:[{end:at(119)}]},
    'older draft':{admitted:false,turns:[{end:at(1440)}]},
    settled:{admitted:false,noWork:true,turns:[{end:at(5)}],lastReply:'Nothing is pending in this conversation.'},
  };
  const terminalHistory=[['delivered','delivered'],['cancelled','stopped'],['terminated','stopped'],['timeout','stopped'],
    ['settled','finished'],['final review blocked','blocked'],['blocked after repairs','blocked']];
  const lists=(items:{id:string;state:string}[])=>items.map(({id,state})=>[id,state]);
  for(const ownerPending of [undefined,true,false]){
    const views=Object.entries(cases).map(([id,facts])=>{
      const request=goal({id,lastSpeaker:'assistant',lastReply:'Which format should reporting use?',...facts,
        ...(ownerPending===undefined?{}:{ownerPending})});
      const admission={revision:0,namespace:'p',taskQueue:'q',fingerprint:'f',workflowId:id,runId:id};
      const question=openIntakeQuestion({...(request.admitted?{temporalAdmission:admission}:{}),messages:[{
        role:'assistant',content:request.lastReply!,...(ownerPending===undefined?{}:{ownerPending})}]});
      return goalView({...request,openPlanningQuestion:question},NOW);
    });
    const view=dashboardView(views,context);
    const history=ownerPending===false?[...terminalHistory.slice(0,5),['question','finished'],['draft','finished'],['older draft','finished'],
      ...terminalHistory.slice(5)]:terminalHistory;
    assert.deepEqual({needsYou:lists(view.needsYou),drafts:lists(view.drafts),recent:lists(view.recent),history:lists(view.history)},
      {needsYou:[['recent block','blocked'],...(ownerPending===false?[]:[['question','question']])],
        drafts:ownerPending===false?[]:[['draft','question'],['older draft','question']],recent:history.slice(0,5),history},`ownerPending=${ownerPending}`);
    assert.deepEqual(view.needsYou[0]?.actions,['retry','dismiss']);
    assert.equal(view.history.find(item=>item.id==='final review blocked')?.step,'Final review blocked');
  }
});

test('planning questions remain answerable while another ticket is delivering',()=>{
  const question='Which export format should the second stage support?';
  const current=goalView(goal({lastSpeaker:'assistant',lastReply:question,openPlanningQuestion:question,
    outcomes:[outcome({events:[event('Working',1)]})]}),NOW);
  const view=dashboardView([current],context);
  assert.equal(view.running[0]?.id,'g1');
  assert.equal(view.needsYou[0]?.need?.kind,'question');
  assert.equal(view.needsYou[0]?.question,question);
  assert.equal(view.needsYou[0]?.need?.suggestions.find(item=>item.primary)?.action,'answer');
  assert.ok(current.actions.includes('reply'));
  for (const ownerPending of [undefined,true]) {
    const older=goalView(goal({openPlanningQuestion:question,turns:[{end:at(120)}],
      ...(ownerPending===undefined?{}:{ownerPending})}),NOW);
    const snapshot=dashboardView([older],context);
    assert.deepEqual(nowBoard(snapshot,projectBlocks(snapshot))[0]?.rows.map(row=>row.goal?.id),[older.id]);
    assert.ok(older.actions.includes('reply'));
  }
  const settled=goalView(goal({openPlanningQuestion:question,ownerPending:false}),NOW);
  assert.deepEqual(dashboardView([settled],context).needsYou,[]);
  assert.ok(!settled.actions.includes('reply'));
});

test('a planning answer by intake ID while delivery is active continues planning in a linked intake', async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-linked-intake-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const file=join(state,'crucible.json');
  try{
    const project={id:'p',repo:state,target:'main',checks:[],configFile:file,tracker:{type:'github' as const,repo:'acme/widgets'}};
    const assigned={...ticket('8'),url:'https://github.com/acme/widgets/issues/8'},{env}=fakeTrackerTools(state);
    const draft=store.createIntake('p',`Build capture in ${assigned.url} and plan reporting.`,{project});
    const intake=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,
      brief:{outcome:'Capture records',acceptance:['Records captured'],dependencies:[]},
      sources:[{url:assigned.url,message:0,status:'read',observedAt:'now',invocation:'i',directory:state}],
      temporalAdmission:{workflowId:'goal',runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0},
      messages:[...draft.messages,{role:'assistant',content:'Capture is starting. Which export format should reporting support?'}]});
    assert.equal((await openTickets(store,intake.id,{env})).tickets[0]?.ticket?.url,assigned.url);
    const linked=store.continueIntakePlanning(intake.id,intake.revision,'Use JSON.',project,null);
    assert.equal(linked.sources,undefined);
    assert.equal(nextIssue(linked),undefined,'the inherited conversation does not reread the parent issue');
    const data=new DashboardData(state,'http://localhost:8233/');
    const facts=await data.goalFacts(store,linked,'Fixture');
    assert.equal(facts.continuationOf,intake.id);
    assert.equal(facts.title,'Use JSON');
    assert.deepEqual(facts.tickets,[],'copied context does not bind the running ticket to the linked intake');
    const brief={outcome:'Export reporting as JSON',acceptance:['JSON reports'],dependencies:[]};
    assert.doesNotThrow(()=>assertContinuationScope(store,{...linked,brief}));
    assert.throws(()=>assertContinuationScope(store,{...linked,brief:{...brief,ticket:{ref:'#8'}}}),/repeats work/);
    const planned=store.updateIntake(linked.id,linked.revision,{pending:false,ready:true,brief,sources:intake.sources});
    const bound=await openTickets(store,planned.id,{env});
    assert.equal(bound.tickets[0]?.created,true,'the differently titled single outcome opens its own ticket');
    assert.notEqual(bound.tickets[0]?.ticket?.url,assigned.url);
    assert.equal(store.tickets(intake.id)[0]?.settlement,undefined,'the parent ticket is still running');
    assert.throws(()=>assertContinuationScope(store,{...linked,brief:{...brief,ticket:{ref:'#9'}}}),/explicitly name/);
    assert.doesNotThrow(()=>assertContinuationScope(store,{...linked,messages:[...linked.messages,{role:'user',content:'Use #9.'}],brief:{...brief,ticket:{ref:'#9'}}}));
  }finally{store.close();}
});

test('check contention shows one suggestion without a check repair or flaky check',t=>{
  const suggestion='Concurrent runs of system were observed. Mark this check exclusive.';
  const events=[event('Working',30),event('CheckContention',20,'a/check',{detail:suggestion}),
    event('CheckContention',19,'a/check-retry',{detail:suggestion}),event('CheckPassed',18,'a/check-retry')];
  const item=goalView(goal({outcomes:[outcome({events})]}),NOW).outcomes[0]!;
  assert.deepEqual(item.pipeline.filter(step=>step.name==='Shared check resource').map(step=>step.note),[suggestion]);
  assert.equal(item.rounds,0);
  const directory=mkdtempSync(join(tmpdir(),'hf-contended-receipts-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  for(const [name,result] of [['check-0',{exitCode:1,checkContention:{peers:[{pid:123,identity:'123'}]}}],
    ['check-0-busy-abcdef',{exitCode:0}]] as const){
    const path=join(directory,name);mkdirSync(path);
    writeFileSync(join(path,'invocation.json'),JSON.stringify({checkName:'system',checkAdmission:{candidate:'candidate',base:'base'}}));
    writeFileSync(join(path,'result.json'),JSON.stringify({...result,verificationTiming:{runMs:1000}}));
  }
  assert.deepEqual(checkTiming(checkRuns(directory),[{name:'system'}]),{fast:1,over:[],flaky:[]});
});

test('an answerable repair cap offers re-check before any other action',()=>{
  const stopped=outcome({key:'first',ticket:ticket('13'),needs:{kind:'recheck',reason:'Stopped after 1 repair round; the check still fails.'},
    events:[event('Working',10),event('Verified',5),event('NeedsOwner',1)]});
  const dependent=outcome({key:'second',ticket:ticket('14'),dependencies:['first']});
  const current=goalView(goal({outcomes:[stopped,dependent]}),NOW);
  const view=dashboardView([current],context);
  assert.equal(view.needsYou[0]?.need?.suggestions.find(item=>item.primary)?.action,'recheck');
  assert.equal(view.needsYou[0]?.need?.ticket,'#13');
  assert.equal(current.outcomes[1]?.phase,'waits-for-ticket');
  assert.equal(current.active,true);
  const withQuestion=goalView(goal({openPlanningQuestion:'Which format is next?',outcomes:[stopped,dependent]}),NOW);
  const combined=dashboardView([withQuestion],context).needsYou[0]!;
  assert.equal(combined.need?.suggestions.find(item=>item.primary)?.action,'recheck');
  assert.equal(combined.question,'Which format is next?');
  assert.ok(combined.actions.includes('reply'));
  assert.deepEqual(combined.needs?.map(need=>[need.kind,need.outcome,need.question]),[
    ['re-check','first',undefined],['question',undefined,'Which format is next?']
  ]);
  assert.equal(combined.needs?.[1]?.summary,'The Orchestrator asks: Which format is next?','the ticket\'s reason stays with the ticket');
  const single=goalView(goal({openPlanningQuestion:'Which format is next?',outcomes:[stopped]}),NOW);
  const oneTicket=dashboardView([single],context).needsYou[0]!;
  assert.deepEqual(oneTicket.needs?.map(need=>[need.kind,need.outcome,need.question]),[
    ['re-check','first',undefined],['question','first','Which format is next?']
  ]);
});

test('a retained hold message cannot offer Re-check after the workflow clears it',()=>{
  const history=outcome({ticket:ticket('13'),events:[event('Working',10),event('NeedsOwner',1,'a/developer',
    {detail:'The check failed. Re-check?'})]});
  const current=goalView(goal({outcomes:[history]}),NOW);
  assert.ok(!current.actions.includes('recheck'));
  assert.ok(!needOf(current)?.suggestions.some(item=>item.action==='recheck'));
});

// #677: a finished owner hold names what was decided, not a placeholder.
test('a finished owner hold step names the decision the owner took',()=>{
  const decision={id:'D-00000002',kind:'rule',title:'Accept alternate evidence\nThe retained fixture stands in for the live service.',
    text:'Use the retained fixture as evidence.',at:at(4),by:'owner',status:'active'} as const;
  const events=[event('Working',10),event('NeedsOwner',6,'a/developer',{detail:'The Verifier and the Developer disagree.'}),
    event('Working',2,'a/developer-resume-1')];
  const decided=goalView(goal({outcomes:[outcome({ticket:ticket('19'),events,decided:[decision]})]}),NOW).outcomes[0]!;
  assert.deepEqual(decided.pipeline.filter(step=>step.owner).map(step=>step.note),['decided: Accept alternate evidence']);
  const unrecorded=goalView(goal({outcomes:[outcome({ticket:ticket('19'),events})]}),NOW).outcomes[0]!;
  assert.deepEqual(unrecorded.pipeline.filter(step=>step.owner).map(step=>step.note),['answered']);
});

test('an answered owner hold shows as waiting and keeps the answer without asking again',()=>{
  const decision={id:'D-00000001',kind:'rule',title:'Accept alternate evidence',text:'Use the retained fixture as evidence.',
    at:at(2),by:'owner',status:'active'} as const;
  const history=outcome({ticket:ticket('13'),events:[event('Working',10),event('NeedsOwner',3)],decided:[decision]});
  const queuedCheck=event('Checking',1,'a/check',{check:{position:1,total:1,phase:'candidate'}});
  for(const events of [history.events,[...history.events,event('Waiting',1,'a/check',{detail:'Waiting for the check slot'})],
    [...history.events,queuedCheck]]){
    const current=goalView(goal({outcomes:[{...history,events}]}),NOW);
    const view=dashboardView([current],context);
    assert.deepEqual(view.needsYou,[]);
    const item=view.running[0]?.outcomes[0];
    assert.equal(item?.phase,'external-wait');
    assert.equal(item?.state,'waiting');
    assert.deepEqual(item?.decisions,[decision]);
    assert.equal(item?.pipeline.findLast(step=>step.owner)?.state,'done');
  }
  const cleared=goalView(goal({outcomes:[{...history,decided:undefined,needs:null}]}),NOW);
  assert.equal(cleared.needsYou,false,'a live workflow can clear a hold without recording a rule');
  const newHold=goalView(goal({outcomes:[{...history,events:[...history.events,event('NeedsOwner',1)]}]}),NOW);
  assert.equal(newHold.needsYou,true,'an old answer does not clear a later question');
});

test('contribution verdicts and an owner hold appear across dashboard views',t=>{
  const directory = mkdtempSync(join(tmpdir(),'hf-dash-contribution-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  // Minimal receipts and replies for a contribution that stops for an owner decision.
  const stamp = (time:string) => '2024-06-15T'+time+'Z';
  const run = (name:string,start:string,end:string,reply:object) => {
    const path = join(directory,'ticket',name);
    mkdirSync(path,{recursive:true});
    writeFileSync(join(path,'invocation.json'),'{}');
    writeFileSync(join(path,'started.json'),JSON.stringify({id:name,startedAt:stamp(start)}));
    writeFileSync(join(path,'result.json'),JSON.stringify({id:name,completedAt:stamp(end),exitCode:0}));
    writeFileSync(join(path,'stdout.log'),JSON.stringify({type:'assistant.message',data:{content:'```json\n'+JSON.stringify(reply)+'\n```'}}));
    return path;
  };
  const developer = run('developer','03:25:02.858','03:26:12.127',{candidate:'a123abc',assignments:[{key:'dashboard-projections'}]});
  const collect = run('developer-collect-1','03:46:40.533','03:48:17.022',{coordination:{reason:'The projection contribution is on a replan hold.'}});
  const title = 'Calculate the purchase threshold once in the balance record using exact integer arithmetic, and show it on the dashboard';
  const triage = run('developer-collect-1-triage-1','03:48:18.643','03:49:37.862',{decision:'rule',title});
  const verdicts = [
    ['verifier','03:32:29.869','03:35:34.678','The read-only projections preserve the published values, but the candidate cannot expose the active purchase threshold required by criterion 2.'],
    ['verifier-repair-1','03:37:47.986','03:40:10.411','Round 2 confirms F1: the repair probe reproduced the missing active EUR trigger through the public dashboard reader on the unchanged candidate.'],
    ['verifier-repair-2','03:43:40.738','03:46:19.191','The repair adds one Factory lesson, but the published balance record still lacks the active EUR trigger required by criterion 2.']
  ] as const;
  for (const [name,start,end,summary] of verdicts) {
    const path=run('team/helper-id/'+name,start,end,{candidate:'b234bcd',pass:false,summary});
    writeFileSync(join(path,'stdin.txt'),ROLE_ASSIGNMENT+JSON.stringify({assignment:{key:'dashboard-projections'}})+ROLE_EVIDENCE);
  }
  const holdAt = stamp('03:50:00.000'), now = Date.parse(stamp('03:59:42.000'));
  const reason = 'Needs re-planning: the Verifier has rejected 3 rounds for one class of finding (boundary). Source repair stops here.';
  const events = timedEvents(directory,[
    {stage:'Working',directory:developer},{stage:'Unavailable',directory:developer},
    {stage:'Working',directory:collect},{stage:'Unavailable',directory:collect},
    {stage:'Triage',directory:triage},{stage:'NeedsOwner',directory:collect,at:holdAt,detail:reason}
  ].map((entry,sequence)=>({sequence,revision:0,invocation:'',...entry})));
  const owner = outcome({key:'owner',ticket:ticket('33'),events,relatedSteps:ticketRelatedSteps(directory,events),needs:{kind:'replan',reason},activityWait:holdAt});
  const repair = outcome({key:'repair',ticket:ticket('34'),events:[event('Working',20),event('Working',10,'b/developer-repair-1')]});
  const delivered = (label:number) => outcome({key:'done'+label,ticket:ticket(String(label)),receipt:{status:'Delivered'},deliveryMatch:'exact'});
  const current = goalView(goal({outcomes:[owner,repair,...[29,30,31,32].map(delivered),outcome({key:'next',ticket:ticket('35'),dependencies:['owner','repair']})]}),now);
  const older = goalView(goal({id:'older',status:'COMPLETED',aggregatePassed:true,outcomes:Array.from({length:28},(_,index)=>delivered(index+1))}),now);
  const view = dashboardView([current,older],context);
  const held = current.outcomes.find(item=>item.key==='owner')!;
  assert.equal(held.phase,'needs-owner');
  assert.equal(held.step,'Waiting for your decision');
  assert.equal(held.since,holdAt);
  assert.equal(outcomeStatus(held).label,'Waiting for you');
  const row = liveRows(current).find(item=>item.ticket==='#33')!;
  assert.deepEqual([row.phase,row.role],['needs-owner','']);
  const node = graphNode(held,current);
  assert.deepEqual([node.phase,node.word,node.now],['needs-owner','Needs you',false]);
  assert.equal(graphNode(current.outcomes.find(item=>item.key==='repair')!,current).now,true);
  assert.equal(view.needsYou[0]?.need?.ticket,'#33');
  const block = projectBlocks(view,now)[0]!;
  assert.equal(block.line,'1 goal · 1 ticket in progress · 1 waiting · 1 needs you');
  assert.deepEqual([block.tickets,projectGraph(view,block.id).counts.find(item=>item.kind==='done')?.count],[35,32]);
  assert.deepEqual([block.nowCount,block.needsCount],[1,1]);
  assert.equal(figure(current,now),'4 of 7 delivered · 1 waiting for #33, #34');
  assert.equal(figure(current,now,true),'4 of 7 delivered');
  assert.deepEqual(held.pipeline.slice(0,1).map(step=>[step.name,step.state,stepDuration(step,now)]),[['Developer','done','1 min 09 s']]);
  assert.ok(held.pipeline.some(step=>step.state==='done'&&step.at===stamp('03:46:40.533')&&step.end===stamp('03:48:17.022')));
  assert.deepEqual(held.pipeline.filter(step=>step.name==='Helper dashboard-projections · Verifier').map(step=>[step.note,stepDuration(step,now)]),
    verdicts.map(([,start,end,summary])=>['rejected: '+summary,stepDuration({name:'Verifier',state:'failed',at:stamp(start),end:stamp(end)},now)]));
  assert.ok(held.pipeline.some(step=>step.name==='Orchestrator triage'&&step.note==='proposed: '+title));
  assert.deepEqual(held.pipeline.filter(step=>step.state==='current'),[]);
  assert.ok(held.pipeline.findIndex(step=>step.name==='Waited for you')<held.pipeline.findIndex(step=>step.state==='todo'));
  assert.ok(!held.pipeline.some(step=>step.note==='no valid verdict'));
  assert.equal(held.repairKinds?.verifier,3);
  const implicitHold = goalView(goal({outcomes:[{...owner,needs:undefined}]}),now).outcomes[0]!;
  assert.deepEqual([implicitHold.phase,implicitHold.step],['needs-owner','Waiting for your decision']);
  const teamOnly = goalView(goal({outcomes:[{...owner,events:[events[0]!,events.at(-1)!]}]}),now);
  assert.equal(teamOnly.outcomes[0]!.rounds,0);
  assert.equal(graphNode(teamOnly.outcomes[0]!,teamOnly).round,'rejected by Verifier 3');
  const directReason='Contribution dashboard-projections: The original RED evidence is unavailable.';
  const direct=goalView(goal({outcomes:[{...owner,needs:{id:'H1',kind:'decision',reason:directReason},
    events:[events[0]!,{...events.at(-1)!,detail:directReason}]}]}),now);
  assert.equal(direct.outcomes[0]!.phase,'needs-owner');
  assert.equal(direct.outcomes[0]!.step,'Waiting for your decision');
  assert.equal(needOf(direct)?.ticket,'#33');
  assert.ok(!direct.actions.includes('recheck'));
});

test('the dashboard labels graph calls as attempted and compares them with shell reads',()=>{
  const renderer=readFileSync(new URL('../tools/dashboard/dashboard.js',import.meta.url),'utf8');
  const usage=renderer.split('\n').find(line=>line.includes("entry.graphCalls+' graph calls"));
  // Graph calls sit beside native and shell reads, once per role, and a ready graph nobody queried is said so (#71).
  assert.match(usage??'',/entry\.graphCalls\+' graph calls \(attempted\) · '\+entry\.nativeReads\+' native reads · '\+entry\.shellReads\+' shell reads'/);
  assert.match(renderer,/The graph was ready but never queried in '\+usage\.unusedRuns\+' of '\+usage\.readyRuns/);
  assert.match(renderer,/function memoryUsageLine\(usage,byRole\)/);
});

test('the dashboard shows why a remote Developer ran locally on the same attempt',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-dashboard-remote-fallback-')),directory=join(root,'developer');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(directory);
  const reason='GitHub reports the origin repository is public.';
  writeFileSync(join(directory,'remote-writer-fallback.json'),JSON.stringify(reason));
  const events=timedEvents(root,['Working','Working','Submitted'].map((stage,sequence)=>
    ({stage,sequence,revision:0,invocation:'author',directory,at:at(20-sequence)})));
  const developers=goalView(goal({outcomes:[outcome({events})]}),NOW).pipeline.filter(step=>step.name==='Developer'||step.name.startsWith('Repair '));
  assert.deepEqual(developers.map(step=>[step.name,step.note]),[['Developer','Local fallback. '+reason]]);
});

test('a running ticket links the cloud session as soon as the chat reports its address (#1251)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-hosted-goal-')),store=new FactoryStore(join(state,'factory.sqlite'));
  const queue=new WatchQueue(state,{autoOwnerWake:false}),data=new DashboardData(state,'http://localhost:8233/','',()=>undefined);
  t.after(()=>{data.close();queue.close();store.close();rmSync(state,{recursive:true,force:true});});
  data.observeTemporal=async()=>{};
  store.registerProject({id:'fixture',repo:state,target:'main',checks:[]});
  const draft=store.createIntake('fixture','Change one file.');
  const intake=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,brief:{outcome:'Change one file',acceptance:['It is changed'],dependencies:[]},
    temporalAdmission:{workflowId:'goal',runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0}});
  const directory=join(data.artifactRoot(intake.id),'developer'),runBranch='crucible/run/T-1-1',sessionUrl='https://192.0.2.1/session';
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'remote-writer-guard.json'),JSON.stringify({branch:runBranch,guardCommit:'a'.repeat(40)}));
  data.reports.set('run',{value:{status:'RUNNING',runId:'run',receipts:[],progress:[{key:'outcome',workflowId:'goal/outcome',runId:'child',revision:0,controlRevision:0,paused:false,
    events:[{stage:'Working',sequence:0,revision:0,invocation:'developer-turn',directory,at:at(5)}]}]}});
  const actor={name:'writer-chat'};
  queue.installSuperagent({...limits,name:actor.name,credential:'fixture',tokenHash:hashSuperagentToken('sa_'+'a'.repeat(43)),tool:'claude'});
  queue.connectSuperagentChat(actor,'connected-chat');
  const request=queue.requestRemoteWriter({project:'fixture',goal:intake.id,ticket:'ticket-1',attempt:1,superagent:actor.name,invocation:'developer-turn',
    runBranch,repositoryUrl:'file:///fixture/repository',brief:'Make the requested change.'});
  const step=async()=>{
    const view=await data.refresh(undefined,undefined,{readOnly:true,mode:'publish'});
    const found=[...view.running,...view.needsYou].find(goal=>goal.id===intake.id)?.outcomes[0]?.pipeline.find(item=>item.name==='Developer');
    return [found?.note,found?.runLabel,found?.runUrl];
  };
  assert.deepEqual(await step(),['Claude cloud',undefined,undefined]);
  queue.reportRemoteWriter(request.id,{state:'started',sessionId:'cloud-session',sessionUrl},actor);
  assert.deepEqual(await step(),['Claude cloud','Session',sessionUrl]);
});

test('the step of a hosted Developer names its cloud and links the session once the address is known (#1251)',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-dashboard-hosted-step-')),url='https://192.0.2.1/session';
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const turn=(name:string,branch?:string)=>{
    const directory=join(root,name);
    mkdirSync(directory);
    if(branch)writeFileSync(join(directory,'remote-writer-guard.json'),JSON.stringify({branch,guardCommit:'a'.repeat(40)}));
    return directory;
  };
  const first=turn('first','crucible/run/T-1-1'),repair=turn('repair','crucible/run/T-1-2'),local=turn('local');
  const request=(runBranch:string,extra:object)=>({runBranch,...extra}) as Parameters<typeof timedEvents>[4] extends readonly (infer R)[]|undefined?R:never;
  // Events rebuilt after the goal ended carry no invocation; the folder still names the run.
  const events=timedEvents(root,([['Working',first],['Submitted',first],['Rejected',first],['Working',repair],['Submitted',repair],['Rejected',repair],['Working',local]] as const)
    .map(([stage,directory],sequence)=>({stage,sequence,revision:0,invocation:'',directory,at:at(20-sequence)})),undefined,undefined,
  [request('crucible/run/T-1-1',{sessionUrl:url}),request('crucible/run/T-1-2',{runner:'codex'})]);
  const steps=goalView(goal({outcomes:[outcome({events})]}),NOW).outcomes[0]!.pipeline.filter(step=>step.name==='Developer'||step.name.startsWith('Repair '));
  assert.deepEqual(steps.map(step=>[step.name,step.note?.match(/\w+ cloud/)?.[0],step.runLabel,step.runUrl]),
    [['Developer','Claude cloud','Session',url],['Repair 1','Codex cloud',undefined,undefined],['Repair 2',undefined,undefined,undefined]]);
});

test('a running goal shows its ticket, current step with its start, and the whole pipeline with planning folded in',()=>{
  const view = goalView(goal({outcomes:[outcome({events:[event('Working',20),event('Submitted',12),event('Verifying',11,'a/verifier')],
    tail:{role:'Verifier',text:'Reading src/cli.js',at:at(0.2)}})]}),NOW);
  assert.equal(view.state,'running');
  assert.equal(view.active,true);
  assert.equal(view.step,'Verifier reviewing');
  assert.equal(view.since,at(11));
  assert.deepEqual(view.tickets.map(item=>item.label),['#8']);
  assert.deepEqual(view.pipeline.map(step=>[step.name,step.state]),
    [['Planning','done'],['Ticket filed','done'],['Developer','done'],['Verifier','current'],['Checks','todo'],['Merged','todo']]);
  assert.equal(view.pipeline[0]!.note,'1 Orchestrator turn');
  assert.deepEqual([view.pipeline[2]!.at,view.pipeline[2]!.end],[at(20),at(12)]);
  assert.equal(view.tail?.text,'Reading src/cli.js');
});

test('a ticket shows its scope check before the Developer, with the satisfied acceptance and evidence',()=>{
  const acceptance=['Export CSV','Export JSON'];
  const facts={...outcome({acceptance,events:[event('Working',20)]}),needChecks:[
    {phase:'planning' as const,outcome:'still-needed' as const,at:at(40),remaining:acceptance,covered:[],detail:'Both exports need work'},
    {phase:'dispatch' as const,outcome:'partly-done' as const,at:at(30),commit:'a'.repeat(40),remaining:[acceptance[1]!],
      covered:[{index:0,path:'src/csv.ts',reason:'The earlier export ticket delivered CSV'}]},
  ]};
  const view=outcomeView(facts,{status:'RUNNING',target:'main'},new Map(),new Set());
  const first=view.pipeline[0]!;
  assert.equal(first.name,'Still needed?');
  assert.equal(first.state,'done');
  assert.match(first.note!,/Partly done/);
  assert.match(first.note!,/Export CSV.*src\/csv\.ts.*earlier export ticket/);
  assert.equal(view.pipeline[1]!.name,'Developer');

  const existing=outcomeView({...facts,events:[event('Verifying',20,'a/verifier'),event('Verified',18,'a/verifier')],
    receipt:{status:'Delivered'},deliveryMatch:'exact',needChecks:[{...facts.needChecks[1]!,outcome:'already-done',remaining:[],applied:true}]},
  {status:'COMPLETED',target:'main'},new Map(),new Set());
  assert.equal(existing.step,'Already satisfied');
  assert.equal(existing.pipeline[0]!.name,'Still needed?');
  assert.ok(existing.pipeline.every(step=>!['Developer','Merged'].includes(step.name)));
});

test('a superseded ticket names its replacement and leaves its acceptance unticked',()=>{
  const replacement='https://github.com/acme/widgets/issues/44';
  const observation={phase:'dispatch',outcome:'superseded',at:at(30),covered:[],remaining:['Export CSV'],
    replacement:{url:replacement,quote:'Superseded by #44'}} as const;
  const facts={...outcome({acceptance:['Export CSV']}),needChecks:[{...observation,covered:[],remaining:['Export CSV']}]};
  const receipt={status:'Superseded',replacement};
  const view=outcomeView({...facts,receipt},{status:'COMPLETED',target:'main'},new Map(),new Set());
  assert.equal(view.step,'Superseded');
  const superseded = goalView(goal({status:'COMPLETED',outcomes:[{...facts,receipt}]}),NOW);
  assert.deepEqual(dashboardTickets(dashboardView([superseded],context)).map(item=>item.bucket),['queued']);
  assert.deepEqual(trackerLinks(goalView(goal(),NOW),view).map(({text,url})=>[text,url]),[['Replacement #44',replacement]]);
  assert.equal(view.pipeline[0]?.name,'Still needed?');
  assert.match(view.pipeline[0]?.note??'',/Superseded.*44/s);
  assert.ok(view.pipeline.every(step=>step.name!=='Developer'));
  assert.equal(view.checklist?.[0]?.met,undefined);
  const ask={question:'Close this ticket as superseded by '+replacement+'?',suggestions:[
    {id:'close',label:'Close as superseded',consequence:'Closes the original ticket.',amendment:'Close it.'},
    {id:'dispatch',label:'Run original ticket',consequence:'Uses the original acceptance.',amendment:'Run it.'},
  ]};
  const held=goalView(goal({outcomes:[{...facts,started:false,needs:{kind:'decision',id:'supersession-fixture',reason:ask.question,ask}}]}),NOW);
  assert.equal(held.outcomes[0]?.phase,'needs-owner');
  assert.equal(held.outcomes[0]?.hold,'supersession-fixture');
  assert.equal(held.outcomes[0]?.ask?.question,ask.question);
});

test('a ticket keeps its inconclusive dispatch reason in the dashboard after delivery',async()=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-ticket-check-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const project={id:'p',repo:state,target:'main',checks:[]};
    const draft=store.createIntake('p','Export CSV',{project});
    const intake=store.updateIntake(draft.id,draft.revision,{pending:false,brief:{outcome:'Export CSV',acceptance:['CSV has a header'],dependencies:[]},
      temporalAdmission:{workflowId:'goal',runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0}});
    for(const detail of ['The ticket check observation could not be saved.','no files named or located']){
      const data=new DashboardData(state,'http://localhost:8233/');
      data.reports.set('run',{value:{runId:'run',status:'COMPLETED',closedAt:at(1),receipts:[{key:'outcome',status:'Delivered',needChecks:[
        {phase:'dispatch',outcome:'unchecked',at:at(10),remaining:['CSV has a header'],covered:[],detail},
      ]}]},at:at(1)});
      const finished=goalView(await data.goalFacts(store,intake,'fixture'),NOW);
      const first=finished.outcomes[0]?.pipeline[0];
      assert.equal(first?.name,'Still needed?');
      assert.match(first?.note??'',/Could not confirm/);
      assert.ok(first?.note?.includes(detail));
      assert.equal(first?.neutral,true);
      assert.equal(finished.outcomes[0]?.step,'Delivered (not verified)');
    }
  }finally{store.close();}
});

test('a satisfied ticket shows the tracker close failure and keeps its dispatch pipeline visible',async()=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-ticket-close-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const draft=store.createIntake('p','Export CSV',{project:{id:'p',repo:state,target:'main',checks:[]}});
    const intake=store.updateIntake(draft.id,draft.revision,{pending:false,brief:{outcome:'Export CSV',acceptance:['CSV has a header'],dependencies:[]},
      temporalAdmission:{workflowId:'goal',runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0}});
    const error='gh issue close failed: HTTP 422: close rejected';
    store.claimTicket({intake:intake.id,outcome:'outcome',title:'Export CSV',ticket:{tracker:'github',id:'41',url:'https://github.com/acme/widgets/issues/41'},
      settlement:{outcome:'CloseFailed',alreadySatisfied:true,closed:false,at:at(10),error}});
    const data=new DashboardData(state,'http://localhost:8233/');
    data.reports.set('run',{value:{runId:'run',status:'COMPLETED',closedAt:at(1),receipts:[{key:'outcome',status:'Delivered',needChecks:[
      {phase:'dispatch',outcome:'unchecked',at:at(10),remaining:['CSV has a header'],covered:[],detail:'Tracker rejected the close.'},
    ]}]},at:at(1)});
    const ticket=goalView(await data.goalFacts(store,intake,'fixture'),NOW).outcomes[0]!;
    assert.equal(ticket.ticket?.closed,undefined);
    assert.equal(ticket.step,'Delivered (not verified)');
    assert.ok(ticket.headline?.includes(error));
    assert.equal(ticket.pipeline[0]?.name,'Still needed?');
    assert.equal(ticket.pipeline[0]?.neutral,true);
    assert.ok(ticket.pipeline.some(step=>step.name==='Developer'));
  }finally{store.close();}
});

test('the dashboard shows a delivered ticket closed after its tracker close is retried',async()=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-recovered-close-')),{env}=fakeTrackerTools(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const project={id:'p',repo:state,target:'main',checks:[],tracker:{type:'github' as const,repo:'acme/widgets'}};
    const draft=store.createIntake('p','Export CSV',{project});
    const intake=store.updateIntake(draft.id,draft.revision,{pending:false,brief:{outcome:'Export CSV',acceptance:['CSV has a header'],dependencies:[]},
      temporalAdmission:{workflowId:'goal',runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0}});
    const {tickets:[binding]}=await openTickets(store,intake.id,{env});
    const data=new DashboardData(state,'http://localhost:8233/');
    data.reports.set('run',{value:{runId:'run',status:'COMPLETED',closedAt:at(1),receipts:[{key:'outcome',status:'Delivered'}]},at:at(1)});
    const observed={status:'COMPLETED',outcomeReceipts:[{key:'outcome',status:'Delivered'}]};
    await settleObservedTickets(store,intake.id,observed,{env:{...env,FAKE_TRACKER_REJECT_CLOSE:binding?.ticket?.url}});
    const before=goalView(await data.goalFacts(store,intake,'fixture'),NOW).outcomes[0]!;
    assert.equal(before.ticket?.closed,undefined);
    await settleObservedTickets(store,intake.id,observed,{env});
    const after=goalView(await data.goalFacts(store,intake,'fixture'),NOW).outcomes[0]!;
    assert.equal(after.ticket?.closed,true);
    assert.equal(after.step,'Delivered (not verified)');
  }finally{store.close();}
});

test('planning turns are the first step of their goal, never a goal of their own',()=>{
  const planning = goalView(goal({admitted:false,status:undefined,pending:true,tickets:[],outcomes:[],
    turns:[{at:at(10),end:at(9)},{at:at(2)}],planningTail:{role:'Orchestrator',text:'Reading README.md'}}),NOW);
  assert.equal(planning.state,'planning');
  assert.equal(planning.step,'Orchestrator planning (turn 2)');
  assert.equal(planning.since,at(2));
  assert.equal(planning.pipeline[0]!.state,'current');
  assert.equal(planning.tail?.role,'Orchestrator');
  const view = dashboardView([planning,goalView(goal(),NOW)],context);
  assert.equal(view.running.length,2,'one row per goal, however many turns it took');
});

test('the dashboard keeps planning active during corrections and surfaces a stopped turn',async()=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-planning-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const data=new DashboardData(state,'http://localhost:8233');
    store.registerProject({id:'p',repo:state,target:'main',checks:[]});
    const intake=store.createIntake('p','Publish articles');
    const planning=goalView(await data.goalFacts(store,intake,'testbed'),NOW);
    assert.deepEqual([planning.state,planning.needsYou],['planning',false]);
    for(const lastError of ['Planning failed after 3 refusals.\n1. Dependency\n2. Input\n3. Team',
      'Architecture house rules differ from the start snapshot. changed project-rules.md.']){
      const stopped=store.updateIntake(intake.id,store.intake(intake.id).revision,{pending:false,lastError});
      const failed=goalView(await data.goalFacts(store,stopped,'testbed'),NOW);
      assert.equal(failed.needsYou,true);
      assert.equal(failed.question,lastError);
      assert.equal(failed.pipeline[0]?.state,'failed');
    }
  }finally{store.close();}
});

test('an unanswered Orchestrator question stays visible as a draft until discarded',()=>{
  const asked = goal({admitted:false,status:undefined,tickets:[],outcomes:[],lastSpeaker:'assistant',
    lastReply:'Suggested route: architecture. Reply proceed, skip, or name another route.',ownerPending:true,turns:[{at:at(6),end:at(5)}]});
  const fresh = goalView(asked,NOW);
  assert.deepEqual([fresh.state,fresh.needsYou,fresh.active,fresh.draft],['question',true,false,undefined]);
  assert.match(fresh.question!,/Suggested route/);
  assert.deepEqual(fresh.replies,['proceed','skip']);
  assert.deepEqual(fresh.actions,['reply','discard']);
  assert.equal(JSON.stringify(fresh).includes('<project.json>'),false,'no command syntax as the action');
  const draft = goalView({...asked,turns:[{at:at(300),end:at(299)}]},NOW);
  assert.deepEqual([draft.needsYou,draft.draft,draft.hidden],[false,true,undefined]);
  assert.equal(goalView({...asked,turns:[{at:at(1500),end:at(1499)}]},NOW).draft,true);
  assert.equal(goalView({...asked,superseded:true},NOW).hidden,true,'a repeated request shows once');
  assert.equal(goalView({...asked,dismissed:true},NOW).hidden,true,'a discarded draft is gone');
  const settled = goalView({...asked,ready:true,revision:4,lastReply:'Settled. Nothing starts until you say go.'},NOW);
  assert.deepEqual([settled.step,settled.actions,settled.revision],['Plan settled; waiting for your go',['start','reply','discard'],4]);
  const grilling = goalView({...asked,lastReply:'**Q1**: CSV? Recommended: yes.\nAnswer Q1, or say "as recommended".'},NOW);
  assert.deepEqual(grilling.replies,['as recommended']);
  const closed = goalView({...asked,noWork:true,ownerPending:false},NOW);
  assert.deepEqual([closed.state,closed.step],['finished','Closed without work']);
  const view = dashboardView([fresh,draft,closed,goalView({...asked,id:'gone',turns:[{at:at(1500),end:at(1499)}]},NOW)],context);
  assert.deepEqual([view.needsYou.map(item=>item.id),view.drafts.length,view.history.map(item=>item.state)],[['g1'],2,['finished']]);
});

test('a project with running work counts an unanswered draft in Needs you',()=>{
  const running = goalView(goal({outcomes:[outcome({ticket:ticket('8'),events:[event('Working',4)]})]}),NOW);
  const draft = goalView(goal({id:'draft',admitted:false,status:undefined,tickets:[],outcomes:[],
    lastSpeaker:'assistant',lastReply:'Which export format should we use?',ownerPending:true,
    turns:[{at:at(300),end:at(299)}]}),NOW);
  const block = projectBlocks(dashboardView([running,draft],context),NOW)[0]!;
  assert.equal(block.line,'1 goal · 1 ticket in progress · 1 needs you');
  assert.equal(block.needsCount,1);
  assert.deepEqual(block.attention.map(card=>card.goal.id),[draft.id]);
});

test('the Now cards classify running planning and unanswered drafts from SQLite just like the list',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-card-drafts-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const data=new DashboardData(state,context.temporalUi);
  t.after(()=>{data.close();store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'p',repo:state,target:'main',checks:[]});
  const running=store.createIntake('p','Still planning');
  const waiting=store.createIntake('p','Choose an export format');
  const turn={namespace:'fixture',taskQueue:'fixture',workflowId:'draft',runId:randomUUID(),revision:0,fingerprint:'fixture'};
  data.turnEnds.set(turn.runId,new Date(Date.now()-25*3600_000).toISOString());
  store.updateIntake(waiting.id,waiting.revision,{pending:false,temporalTurn:turn,
    messages:[...waiting.messages,{role:'assistant',content:'Which export format?',ownerPending:true}]});
  const snapshot=await data.refresh(undefined,undefined,{mode:'publish',readOnly:true});
  const board=nowBoard(snapshot,projectBlocks(snapshot));
  assert.deepEqual(board.map(({id,count,rows})=>[id,count,rows.map(row=>row.goal?.id)]),[
    ['needs',1,[waiting.id]],['running',1,[running.id]],['queued',0,[]],['delivered',0,[]]]);
});

test('a recovered planning question has one owner event across worker restarts and dashboard observations',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-recovered-question-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const data=new DashboardData(state,context.temporalUi);
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();data.close();store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'p',repo:state,target:'main',checks:[]});
  const intake=store.createIntake('p','Export reports');
  const binding={address:'fixture',taskQueue:'fixture'};
  const turn={...binding,namespace:'fixture',workflowId:intake.id,runId:randomUUID(),revision:intake.revision,fingerprint:'fixture'};
  store.updateIntake(intake.id,intake.revision,{pending:false,temporalTurn:turn,
    messages:[...intake.messages,{role:'assistant',content:'Which export format?',ownerPending:true}]});
  const {watchPlanningTurns}=await import('../src/temporal/planning-recovery.ts');
  const client={options:{namespace:'fixture'}} as import('@temporalio/client').WorkflowClient;
  for(let restart=0;restart<2;restart++){
    const stop=new AbortController();
    const recovery=watchPlanningTurns(store,state,client,binding,stop.signal);
    await new Promise<void>(resolve=>setImmediate(resolve));
    stop.abort();
    await recovery;
    assert.equal(queue.wakeEventsAfter(0).events.filter(event=>event.kind==='needs-owner'&&queue.superagents.event(event.id).event.goal===intake.id).length,1);
    queue.observe(watchObservation(await data.refresh(undefined,undefined,{readOnly:true})));
    assert.equal(queue.wakeEventsAfter(0).events.filter(event=>event.kind==='needs-owner'&&queue.superagents.event(event.id).event.goal===intake.id).length,1);
  }
});

test('completed issue intake turns apply recorded results or expose a discardable failed draft',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-issue-turn-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const data=new DashboardData(state,context.temporalUi);
  t.after(()=>{data.close();store.close();rmSync(state,{recursive:true,force:true});});
  await new GitDelivery().command(state,'init','-b','main');
  store.registerProject({id:'p',repo:state,target:'main',checks:[]});
  store.fenceDrainedRepository(state,'fixture');
  store.selectTemporalRoute(state,'fixture');
  const completed=new Map();
  const drafts=['recorded','missing','mismatched'].map((result,index)=>{
    const issue={url:'https://github.com/example/project/issues/'+(42+index),message:0};
    const draft=store.createIntake('p',`Read the ${result} issue at ${issue.url}`);
    const id=randomUUID(),directory=join(state,'invocations',id);
    const invocation={id,directory,cwd:state,executable:process.execPath,args:[],timeoutMs:1000};
    const source={...issue,invocation:id,directory,status:'read' as const,observedAt:at(1),file:join(directory,'issue.json')};
    const bytes=JSON.stringify({title:'Fixture issue'});
    mkdirSync(directory,{recursive:true});
    writeFileSync(source.file,bytes);
    const fingerprint=assignmentFingerprint([invocation,issue]);
    const retained=store.updateIntake(draft.id,draft.revision,{temporalTurnInvocation:invocation,temporalTurnIssue:issue});
    const turn={namespace:'fixture',taskQueue:'fixture',workflowId:id,runId:randomUUID(),revision:retained.revision+1,fingerprint};
    const execution={workflowId:id,runId:turn.runId,taskQueue:turn.taskQueue,type:'intakeTurnWorkflow',
      memo:{assignmentFingerprint:result==='mismatched'?'different':fingerprint},status:{name:'COMPLETED'}};
    completed.set(id,{describe:async()=>execution,result:async()=>result!=='missing'?{source:{...source,sha256:createHash('sha256').update(bytes).digest('hex')}}:undefined});
    store.updateIntake(draft.id,retained.revision,{temporalTurn:turn});
    return draft.id;
  });
  data.observeTemporal=async(_bindings,turns,reconcile)=>{
    const workflow={options:{namespace:'fixture'},getHandle:(id:string)=>completed.get(id)} as unknown as import('@temporalio/client').WorkflowClient;
    for(const turn of turns){
      data.turnEnds.set(turn.runId!,new Date().toISOString());
      await reconcile?.(workflow,turn);
    }
  };
  await data.refresh(undefined,undefined,{readOnly:true});
  assert.ok(drafts.every(id=>store.intake(id).pending));
  const snapshot=await data.refresh();
  const [recovered,...failed]=drafts.map(id=>store.intake(id));
  assert.equal(recovered!.sources?.[0]?.status,'read');
  assert.equal(recovered!.temporalTurnIssue,undefined);
  for(const item of failed){
    assert.equal(item.pending,false);
    const card=snapshot.needsYou.find(goal=>goal.id===item.id);
    assert.equal(card?.step,'Planning failed');
    assert.ok(card?.actions.includes('discard'));
    assert.equal((await retireIntake(store,store.intake(item.id),'discard')).ok,true);
  }
  await data.refresh();
  assert.equal(store.intake(recovered!.id).sources?.length,1);
});

test('the dashboard confirms every delivery commit across the target and a separate installation',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-patch-delivery-')),git=new GitDelivery(),repo=join(state,'repo');
  exemptFixtureConsistency(state,'The delivery is confirmed through a separate installation that only this dashboard reads; the suite audit reads the real installation.');
  const install=join(state,'install');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const data=new DashboardData(state,context.temporalUi,'',undefined,install);
  t.after(()=>{data.close();store.close();rmSync(state,{recursive:true,force:true});});
  mkdirSync(repo);
  await git.command(repo,'init','-b','main');
  const commit=async (path:string,contents:string,cwd=repo)=>{
    writeFileSync(join(cwd,path),contents);
    await git.command(cwd,'add',path);
    await git.command(cwd,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-m',path);
    return git.command(cwd,'rev-parse','HEAD');
  };
  const base=await commit('base.txt','base');
  await git.command(state,'clone','--no-local',repo,install);
  const first=await commit('first.txt','first delivery change');
  const candidate=await commit('second.txt','second delivery change');
  await git.command(repo,'update-ref','refs/heads/target',candidate);
  await git.command(repo,'restore','--source='+base,'--staged','--worktree','--','.');
  await git.command(repo,'update-ref','refs/heads/main',base,candidate);
  const mainBase=await commit('main.txt','unrelated main change');
  const project={id:'p',repo,target:'target',checks:[],ciChecks:[],tracker:{type:'github' as const,repo:'acme/widgets'}};
  store.registerProject(project);
  const intake=store.createIntake('p','Deliver both changes',{project});
  const runId=randomUUID();
  store.updateIntake(intake.id,intake.revision,{pending:false,brief:{outcome:'Deliver both changes',acceptance:['Both files exist'],dependencies:[]},
    temporalAdmission:{workflowId:'goal',runId,taskQueue:'fixture',namespace:'fixture',fingerprint:'fixture',revision:0}});
  store.claimTicket({intake:intake.id,outcome:'outcome',title:'Deliver both changes',ticket:{tracker:'github',id:'41',
    url:'https://github.com/acme/widgets/issues/41'},settlement:{outcome:'Delivered',closed:true,commit:candidate,at:at(1)}});
  const dispatchPrefix=Date.parse(at(33)).toString(16).padStart(12,'0');
  const ticketRun=dispatchPrefix.slice(0,8)+'-'+dispatchPrefix.slice(8)+'-7000-8000-000000000000';
  const report=(stage:'Submitted'|'Delivered',recordedBase?:string,deliveredCommits?:string[],sha=candidate)=>data.reports.set(runId,{value:{runId,status:'COMPLETED',closedAt:at(1),receipts:[{key:'outcome',status:'Delivered',deliveredCommit:sha,deliveredCommits}],
    progress:[{key:'outcome',workflowId:'goal/outcome',runId:ticketRun,revision:0,controlRevision:0,paused:false,
      events:[{stage,sequence:1,revision:0,invocation:'fixture',directory:data.artifactRoot(intake.id),candidate:sha,base:recordedBase,at:at(1)}]}]}});
  report('Submitted',base);
  const read=async(selected=store.intake(intake.id))=> {
    const snapshot=dashboardView([goalView(await data.goalFacts(store,selected,'fixture'),NOW)],context);
    return {goal:snapshot.history[0]!,ticket:dashboardTickets(snapshot)[0]!};
  };
  assert.equal((await read()).goal.state,'delivered');
  const root=await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit-tree',base+'^{tree}','-m','Equivalent root');
  report('Delivered',undefined,[root],root);
  assert.match((await read()).ticket.outcome.headline??'',/landed by hand/);
  report('Submitted',base);
  await git.command(repo,'update-ref','refs/heads/target',mainBase,candidate);
  const pick=async (sha:string)=> {
    await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','cherry-pick',sha);
    return git.command(repo,'rev-parse','HEAD');
  };
  await pick(candidate);
  assert.equal((await read()).goal.step,'Delivery not confirmed','a partial patch series cannot confirm delivery');
  await git.command(repo,'update-ref','refs/heads/target',await git.command(repo,'rev-parse','HEAD'),mainBase);
  for(const recordedBase of [undefined,'f'.repeat(40)]){
    report('Delivered',recordedBase,[first,candidate]);
    assert.equal((await read()).goal.step,'Delivery not confirmed','the receipt requires both commits');
  }
  await git.command(install,'fetch','--no-tags',repo,candidate);
  await git.command(install,'update-ref','refs/heads/main',first,base);
  assert.match((await read()).ticket.outcome.headline!,/landed by hand/,'each commit can match on a different branch');
  report('Delivered');
  assert.equal((await read()).goal.step,'Delivery not confirmed','a receipt without a commit list cannot confirm the range');
  await git.command(install,'update-ref','refs/heads/main',base,first);
  await commit('install.txt','installation-only change',install);
  await git.command(install,'-c','user.name=Fixture','-c','user.email=fixture@example.test','cherry-pick',first);
  await git.command(install,'-c','user.name=Fixture','-c','user.email=fixture@example.test','cherry-pick',candidate);
  const landed=await git.target({repo:install,target:'main'});
  await assert.rejects(git.command(repo,'cat-file','-e',landed),'the installation head is absent from the target repository');
  const target=await git.target(project);
  await git.command(repo,'update-ref','refs/heads/target',mainBase,target);
  report('Delivered',undefined,[first,candidate]);
  const hand=await read();
  assert.deepEqual([hand.goal.state,hand.ticket.bucket],['delivered','delivered']);
  assert.match(hand.ticket.outcome.headline!,/landed by hand/);
  const branch='feature/report';
  const scoped={...store.intake(intake.id),temporalProject:{...project,target:branch,deliveryBranches:['feature/*'],
    delivery:{branch,integration:project.target,base,head:base,policyFiles:['ARCHITECTURE.md']}}};
  await git.command(repo,'branch',branch,base);
  assert.equal((await read(scoped)).goal.step,'Delivery not confirmed','installation main cannot confirm a scoped branch');
  await git.command(repo,'update-ref','refs/heads/'+branch,candidate,base);
  assert.equal((await read(scoped)).goal.state,'delivered');
  const integrated=await git.target(project);
  await git.command(repo,'update-ref','-d','refs/heads/'+branch,candidate);
  await git.command(repo,'update-ref','refs/heads/'+project.target,candidate,integrated);
  assert.equal((await read(scoped)).goal.state,'delivered','merging the feature into the integration branch and deleting it keeps the delivery');
  await git.command(repo,'update-ref','refs/heads/'+project.target,integrated,candidate);
  const stopped=store.createIntake('p','Stopped delivery');
  const cancelled=store.createIntake('p','Cancelled delivery');
  const running=store.createIntake('p','Running delivery');
  for(const [item,status,number] of [[stopped,'FAILED','42'],[cancelled,'CANCELLED','43'],[running,'RUNNING','44']] as const){
    const id=randomUUID();
    store.updateIntake(item.id,item.revision,{pending:false,brief:{outcome:item.messages[0]!.content,acceptance:['A result'],dependencies:[]},
      temporalAdmission:{workflowId:id,runId:id,taskQueue:'fixture',namespace:'fixture',fingerprint:'fixture',revision:0}});
    store.claimTicket({intake:item.id,outcome:'outcome',title:item.messages[0]!.content,ticket:{tracker:'github',id:number,
      url:'https://github.com/acme/widgets/issues/'+number}});
    data.reports.set(id,{value:{runId:id,status,startedAt:at(5),closedAt:status==='RUNNING'?undefined:at(1),receipts:[],
      progress:status==='RUNNING'?[{key:'outcome',workflowId:id+'/outcome',runId:randomUUID(),revision:0,controlRevision:0,paused:false,
        events:[{stage:'Working',sequence:1,revision:0,invocation:'fixture',directory:data.artifactRoot(item.id),at:at(3)}]}]:[]}});
  }
  const draft=store.createIntake('p','Waiting on the owner');
  const turn={namespace:'fixture',taskQueue:'fixture',workflowId:'draft',runId:randomUUID(),revision:0,fingerprint:'fixture'};
  data.turnEnds.set(turn.runId,at(180));
  store.updateIntake(draft.id,draft.revision,{pending:false,temporalTurn:turn,
    messages:[...draft.messages,{role:'assistant',content:'Which export format?',ownerPending:true}]});
  const snapshot=dashboardView(await Promise.all(store.intakes().map(async item=>goalView(await data.goalFacts(store,item,'fixture'),NOW))),context);
  assert.ok(snapshot.history.some(item=>item.id===cancelled.id));
  assert.ok(snapshot.history.some(item=>item.id===stopped.id));
  const {env}=fakeTrackerTools(state);
  const issues=join(state,'open-issues.json');
  writeFileSync(issues,JSON.stringify([['45','P1'],['42','P0'],['46','P0']].map(([id,priority])=>({
    number:Number(id),title:'Issue '+id,html_url:'https://github.com/acme/widgets/issues/'+id,updated_at:at(2),labels:[{name:priority}],
    body:'Export the **monthly** totals.\n\nMore detail.'}))));
  const tracker=await readProjectTrackerQueue(state,'p',{...env,FAKE_GH_OPEN_ISSUES_FILE:issues});
  const boards=(view:DashboardView,now=NOW)=>nowBoard(view,projectBlocks(view,now),new Map([['p',tracker]]),now);
  assert.deepEqual(boards(snapshot).map(({id,count,rows})=>[id,count,rows.map(row=>row.goal?.id??row.ticket)]),[
    ['needs',1,[draft.id]],['running',1,[running.id]],['queued',2,['#46','#45']],['delivered',1,[intake.id]]]);
  assert.equal(boards(snapshot).find(section=>section.id==='queued')?.rows[0]?.updated,at(2));
  assert.equal(boards(snapshot).find(section=>section.id==='queued')?.rows[0]?.summary,'Export the monthly totals.','A queued row carries its short description as plain text (#79)');
  assert.equal(boards(snapshot,NOW+86400_000).at(-1)?.count,0);
  const projectMetrics=(days:7|30,now=NOW)=>Object.fromEntries(projectStats(snapshot,'p',days,now).map(metric=>[metric.id,metric]));
  const stats=projectMetrics(7);
  assert.equal(stats.delivered?.value,'1');
  assert.deepEqual(stats.delivered?.tickets.map(row=>[row.goal.id,row.status]),[[intake.id,'Delivered']]);
  assert.equal(stats.stopped?.value,'2');
  assert.deepEqual(new Map(stats.stopped?.tickets.map(row=>[row.goal.id,row.status])),
    new Map([[stopped.id,'Stopped'],[cancelled.id,'Stopped']]));
  assert.equal(stats.cancelled?.value,'0');
  assert.equal(projectMetrics(7,NOW+8*86400_000).delivered?.value,'0');
  assert.equal(projectMetrics(30,NOW+8*86400_000).delivered?.value,'1');
  const delivered=snapshot.history.find(goal=>goal.id===intake.id)!.outcomes[0]!;
  assert.equal(delivered.dispatchedAt,at(33));
  const rejected=verdictView({pass:false,findings:['The header could be blank.'],
    ledger:[{finding:1,class:'boundary: empty header'}]})!;
  assert.deepEqual(rejected.rejectionClasses,['boundary: empty header']);
  delivered.pipeline.unshift({name:'Developer',state:'done',at:at(31)});
  delivered.reviews=[
    {review:1,pass:false,by:'Checks',end:at(20),summary:'Unit test failed',rejectionClasses:['unit']},
    {review:1,pass:false,by:'Verifier',end:at(10),summary:'Empty header',rejectionClasses:rejected.rejectionClasses},
    {review:2,pass:true,by:'Verifier',end:at(5),summary:'Passed'},
  ];
  const reviewed=projectMetrics(7);
  for(const [id,value] of [['median-rounds','2'],['max-rounds','2'],['delivery-time','32 min 00 s'],['Checks','50%'],['Verifier','50%']]){
    assert.equal(reviewed[id!]?.value,value);
    assert.deepEqual(reviewed[id!]?.tickets.map(row=>row.goal.id),[intake.id]);
  }
  assert.deepEqual(Object.values(reviewed).filter(item=>item.label.startsWith('boundary:')).map(item=>item.value),['1']);
});

test('39 a squash merge of one or several goals confirms their delivery without writing the repository',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-squash-delivery-')),git=new GitDelivery(),repo=join(state,'repo');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const data=new DashboardData(state,context.temporalUi,'',undefined,repo);
  t.after(()=>{data.close();store.close();rmSync(state,{recursive:true,force:true});});
  mkdirSync(repo);
  const identity=['-c','user.name=Fixture','-c','user.email=fixture@example.test'];
  await git.command(repo,'init','-b','main');
  const commit=async (path:string,contents:string)=>{
    writeFileSync(join(repo,path),contents);
    await git.command(repo,'add',path);
    await git.command(repo,...identity,'commit','-m',path);
    return git.command(repo,'rev-parse','HEAD');
  };
  const base=await commit('shared.txt','one\ntwo\nthree\nfour\nfive\nsix\nseven\n');
  await git.command(repo,'switch','-c','delivery');
  const first=await commit('first.txt','first goal, first commit');
  const second=await commit('shared.txt','one changed by the first goal\ntwo\nthree\nfour\nfive\nsix\nseven\n');
  const third=await commit('shared.txt','one changed by the first goal\ntwo\nthree\nfour\nfive\nsix\nseven changed by the second goal\n');
  await git.command(repo,'switch','main');
  const project={id:'p',repo,target:'main',checks:[],ciChecks:[]};
  store.registerProject(project);
  const goals=[{name:'First goal',base,candidate:second,commits:[first,second]},{name:'Second goal',base:second,candidate:third,commits:[third]}]
    .map(item=>{
      const intake=store.createIntake('p',item.name,{project});
      const runId=randomUUID();
      store.updateIntake(intake.id,intake.revision,{pending:false,brief:{outcome:item.name,acceptance:['The change is on main'],dependencies:[]},
        temporalAdmission:{workflowId:runId,runId,taskQueue:'fixture',namespace:'fixture',fingerprint:'fixture',revision:0}});
      data.reports.set(runId,{value:{runId,status:'COMPLETED',closedAt:at(1),
        receipts:[{key:'outcome',status:'Delivered',deliveredCommit:item.candidate,deliveredCommits:item.commits}],
        progress:[{key:'outcome',workflowId:runId+'/outcome',runId:randomUUID(),revision:0,controlRevision:0,paused:false,
          events:[{stage:'Delivered',sequence:1,revision:0,invocation:'fixture',directory:data.artifactRoot(intake.id),
            candidate:item.candidate,base:item.base,at:at(1)}]}]}});
      return intake.id;
    });
  const read=async()=>Promise.all(goals.map(async id=>goalView(await data.goalFacts(store,store.intake(id),'fixture'),NOW).outcomes[0]!));
  const objects=async()=>(await git.command(repo,'count-objects','-v')).split('\n').filter(line=>/^(count|in-pack|size-pack|size):/.test(line));
  assert.deepEqual((await read()).map(item=>item.step),['Delivery not confirmed','Delivery not confirmed']);
  const unrelated=await commit('main.txt','target moved before the merge');
  // One squash commit for the first goal's two commits, after the target moved on.
  await git.command(repo,...identity,'merge','--squash',second);
  await git.command(repo,...identity,'commit','-m','Squash first goal');
  const squashed=await git.command(repo,'rev-parse','HEAD');
  const after=await objects();
  let views=await read();
  assert.equal(views[0]!.state,'delivered');
  assert.match(views[0]!.headline??'',/^Delivered to main \(squash-merged\)/);
  assert.equal(views[1]!.step,'Delivery not confirmed','the second goal is not on main yet');
  assert.deepEqual(await objects(),after,'confirming a squash merge writes nothing to the repository');
  // Both goals squashed into a single commit: each goal's own range is held by the combined commit.
  await git.command(repo,'reset','--hard',unrelated);
  await git.command(repo,...identity,'merge','--squash',third);
  await git.command(repo,...identity,'commit','-m','Squash both goals');
  views=await read();
  assert.deepEqual(views.map(item=>item.state),['delivered','delivered']);
  // A squash that drops part of a range, or a target that changed a delivered line again, confirms nothing.
  await git.command(repo,'reset','--hard',unrelated);
  await git.command(repo,...identity,'merge','--squash',second);
  await git.command(repo,'rm','-q','--cached','first.txt');
  await git.command(repo,...identity,'commit','-m','Partial squash');
  rmSync(join(repo,'first.txt'));
  assert.deepEqual((await read()).map(item=>item.step),['Delivery not confirmed','Delivery not confirmed']);
  await git.command(repo,'reset','--hard',unrelated);
  await commit('shared.txt','one changed differently on main\ntwo\nthree\nfour\nfive\nsix\nseven\n');
  await commit('first.txt','first goal, first commit');
  assert.equal((await read())[0]!.step,'Delivery not confirmed','a conflicting target change is not the delivery');
  // A later edit of a delivered line keeps the squash commit's confirmation.
  await git.command(repo,'reset','--hard',squashed);
  await commit('shared.txt','one rewritten later on main\ntwo\nthree\nfour\nfive\nsix\nseven\n');
  assert.equal((await read())[0]!.state,'delivered');
});

test('39 a stacked goal that rewrote the first goal\'s lines confirms both goals squashed into one commit',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-stacked-squash-')),git=new GitDelivery(),repo=join(state,'repo');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const data=new DashboardData(state,context.temporalUi,'',undefined,repo);
  t.after(()=>{data.close();store.close();rmSync(state,{recursive:true,force:true});});
  mkdirSync(repo);
  const identity=['-c','user.name=Fixture','-c','user.email=fixture@example.test'];
  await git.command(repo,'init','-b','main');
  const commit=async (path:string,contents:string)=>{
    writeFileSync(join(repo,path),contents);
    await git.command(repo,'add',path);
    await git.command(repo,...identity,'commit','-m',path);
    return git.command(repo,'rev-parse','HEAD');
  };
  const base=await commit('shared.txt','one\ntwo\nthree\n');
  await git.command(repo,'switch','-c','stack');
  // Goal A changes line one; goal B, stacked on A, rewrites that same line.
  const first=await commit('shared.txt','one changed by goal A\ntwo\nthree\n');
  const second=await commit('shared.txt','one rewritten by goal B\ntwo\nthree changed by goal B\n');
  await git.command(repo,'switch','main');
  const project={id:'p',repo,target:'main',checks:[],ciChecks:[]};
  store.registerProject(project);
  const goal=(name:string,from:string,candidate:string)=>{
    const intake=store.createIntake('p',name,{project});
    const runId=randomUUID();
    store.updateIntake(intake.id,intake.revision,{pending:false,brief:{outcome:name,acceptance:['The change is on main'],dependencies:[]},
      temporalAdmission:{workflowId:runId,runId,taskQueue:'fixture',namespace:'fixture',fingerprint:'fixture',revision:0}});
    data.reports.set(runId,{value:{runId,status:'COMPLETED',closedAt:at(1),
      receipts:[{key:'outcome',status:'Delivered',deliveredCommit:candidate,deliveredCommits:[candidate]}],
      progress:[{key:'outcome',workflowId:runId+'/outcome',runId:randomUUID(),revision:0,controlRevision:0,paused:false,
        events:[{stage:'Delivered',sequence:1,revision:0,invocation:'fixture',directory:data.artifactRoot(intake.id),candidate,base:from,at:at(1)}]}]}});
    return intake.id;
  };
  const goals=[goal('Goal A',base,first),goal('Goal B',first,second)];
  const read=async()=>Promise.all(goals.map(async id=>goalView(await data.goalFacts(store,store.intake(id),'fixture'),NOW).outcomes[0]!));
  await commit('main.txt','target moved before the merge');
  const moved=await git.command(repo,'rev-parse','HEAD');
  // One pull request for the stack, squash-merged: the target holds B's tree, and merging A alone conflicts.
  await git.command(repo,...identity,'merge','--squash',second);
  await git.command(repo,...identity,'commit','-m','Squash the stack');
  const merged=await git.command(repo,'merge-tree','--write-tree','HEAD',first).then(()=>true,()=>false);
  assert.equal(merged,false,'the fixture reproduces the conflicting trial merge of goal A');
  let views=await read();
  assert.deepEqual(views.map(item=>item.state),['delivered','delivered']);
  assert.match(views[0]!.headline??'',/^Delivered to main \(squash-merged\)/);
  // A held delivery that does not descend from A confirms nothing for A.
  await git.command(repo,'reset','--hard',moved);
  await git.command(repo,'switch','-c','sibling',base);
  const sibling=await commit('shared.txt','one rewritten by a sibling\ntwo\nthree\n');
  await git.command(repo,'switch','main');
  goals.push(goal('Sibling',base,sibling));
  await git.command(repo,...identity,'merge','--squash',sibling);
  await git.command(repo,...identity,'commit','-m','Squash the sibling');
  views=await read();
  assert.deepEqual(views.map(item=>item.state==='delivered'),[false,false,true]);
  goals.pop();
  // A descendant that is not on the target confirms nothing: B squashed without its first line leaves A unconfirmed.
  await git.command(repo,'reset','--hard',moved);
  await commit('shared.txt','one\ntwo\nthree changed by goal B\n');
  views=await read();
  assert.deepEqual(views.map(item=>item.step),['Delivery not confirmed','Delivery not confirmed']);
});
