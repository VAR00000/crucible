import './require-harness.ts';
import {escapedDefectSuggestion} from '../src/checks/check-resource-output.ts';
import {exemptFixtureConsistency} from './suite-consistency.ts';
import {checkRecordDirectory} from '../src/checks/check-records.ts';
import {testModel} from '../src/install/test-model.ts';
import {caseOutcome} from './case-fixture.ts';
import {assertCaseDispatch,caseTickets} from '../src/checks/case-dispatch.ts';
import assert from 'node:assert/strict';
import {createECDH,createHash,randomBytes,randomUUID} from 'node:crypto';
import {test,type TestContext} from 'node:test';
import fs,{appendFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,truncateSync,utimesSync,writeFileSync} from 'node:fs';
import childProcess,{execFileSync,spawn,spawnSync} from 'node:child_process';
import {createServer,request as httpRequest} from 'node:http';
import {on,once} from 'node:events';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {basename,dirname,join,relative} from 'node:path';
import {Connection,QueryNotRegisteredError,WorkflowNotFoundError,WorkflowClient} from '@temporalio/client';
import {CostLedger,costBanners,costLedgerFile,normalizedCostState,type CostScope} from '../src/checks/cost-budget.ts';
import {superagentReach} from '../src/superagent/superagent-reach.ts';
import {withCostHolds} from '../src/dashboard/cost-hold-view.ts';
import {GitDelivery} from '../src/project/git.ts';
import {ciEvidenceText} from '../src/checks/remote-ci.ts';
import {FactoryStore,localLandingKey} from '../src/store.ts';
import {WorkerSupervisor} from '../src/runtime/worker-supervision.ts';
import {workerInstallation} from '../src/worker-ownership.ts';
import {lastWorkerExit as readLastWorkerExit,recordSupervisedWorkerExit,workerEvents,workerLogger} from '../src/runtime/worker-log.ts';
import {dashboardView,goalView,needOf,outcomeView,shortTitle,verdictView,type DashboardView,type GoalFacts,type NeedKind,type OutcomeFacts,type OutcomePhase,type OutcomeState,type Repair,type TimedEvent} from '../src/dashboard/dashboard-model.ts';
import {DashboardData,measuredChecks,providerWait,readPriority,repairEvidence,runNotFound,runStartedAt,ticketLink,ticketRelatedSteps,timedEvents} from '../src/dashboard/dashboard-data.ts';
import {branchTickets,readProjectTrackerQueue} from '../src/dashboard/dashboard-tracker.ts';
import {boundTicketIdentity} from '../src/contracts/ticket-binding.ts';
import {rulesFacts,rulesFixture} from './dashboard-rules-fixture.ts';
import {rulesView} from '../src/dashboard/dashboard-rules.ts';
import {packageScript,readProjectRules,readProjectRulesSettled,rulesGitCalls,ruleChecks} from '../src/dashboard/dashboard-rules-data.ts';
import {readDashboardProject} from '../src/dashboard/dashboard-project.ts';
import {projectSetupFiles,projectSetupFindings} from '../src/project/project-setup-findings.ts';
import {verificationPolicyHash} from '../src/checks/verification-policy.ts';
import {performAction} from '../src/dashboard/dashboard-actions.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../src/checks/invariant-verdict.ts';
import {dashboardCredentials,dashboardNotificationsFile,dashboardRecordFile,dashboardRequestConfig,ownerKey,ownerLink} from '../src/platform/dashboard-auth.ts';
import {OwnerNotifications} from '../src/superagent/owner-notifications.ts';
import {autostartTemporalRetry,codeIdentity,ensureDashboard,ensureServingDashboard} from '../src/dashboard-launch.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {attachWorkerViews,finishedWorkerMessage} from '../src/agents/herdr-view.ts';
import {terminalEvents} from '../src/work/temporal-workflow-reports.ts';
import {codexLog} from '../src/dashboard/dashboard-activity.ts';
import {windowsLongPathWarning} from '../src/platform/windows-long-paths.ts';
import {checkRuns,checkTiming} from '../src/checks/check-budget.ts';
import {attemptLabel,checkResults,dashboardTickets,ticketAttempts,ticketRuns,figure,goalStatus,graphNode,liveRows,nowBoard,outcomeCase,outcomeStatus,ownerCases,graphLayout,pipelineLanes,projectBlocks,projectGraph,projectTickets,releaseFooter,staleness,statusHint,stepDuration,ticketFindings,trackerLinks} from '../tools/dashboard/view.js';
import {dashboardWarnings,readableWarning,superagentPanel,superagentWarnings,warningSettleMs} from '../tools/dashboard/superagent-view.js';
import {contractCheckRecord,projectPage,projectStats} from '../tools/dashboard/project-view.js';
import {landTicket} from '../src/work/land-cli.ts';
import {addGateSetup,openTickets,settleObservedTickets,settleTicket} from '../src/work/tickets.ts';
import {fakeTrackerTools} from './fake-tracker.ts';
import {dashboardFixturePort,deliveredDetailFacts,fixtureStates,longRequestTitle,narrowingReply} from './dashboard-fixtures.ts';
import {dispatchedIssueLocation,nextIssue} from '../src/project/issues.ts';
import {finalReviewReport} from '../src/work/final-review.ts';
import {requestTemporalControl,routedAssignmentStatus,temporalConversationStatus} from '../src/work/temporal-assignment-status.ts';
import {dashboardBanner,watchObservation,type StallSample,type WatchCandidate} from '../src/superagent/watch-events.ts';
import {inspectWatchQueue,WatchQueue} from '../src/superagent/watch-queue.ts';
import {collectStalls,failingSamples} from '../src/dashboard/dashboard-stall-data.ts';
import {withStallNotices} from '../src/dashboard/dashboard-stall-view.ts';
import {cliDouble,fixtureGit,limits} from './superagent-fixture.ts';
import {verificationSlotPreload} from './verification-slot-fixture.ts';
import {assertFixtureConsistency} from './fixture-consistency.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {loadProject,type StallSettings} from '../src/project/project.ts';
import type {TemporalReportSnapshot} from '../src/work/temporal-workflow-reports.ts';
import type {TicketStatus} from '../src/work/ticket-status.ts';
import {assignmentFingerprint} from '../src/temporal/assignment-client.ts';
import {deliveryState} from '../src/project/delivery-start.ts';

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

test('dashboard data includes remote writer requests and refreshes their state and session link',async t=>{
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
import {openIntakeQuestion,retireIntake} from '../src/work/intake-workflow.ts';
import {watchAcl,watchHookState} from './watch-fixtures.ts';
import {assertContinuationScope} from '../src/work/continuation-scope.ts';

const NOW = Date.parse('2026-11-27T12:00:00Z');
const at = (minutes:number) => new Date(NOW-minutes*60_000).toISOString();
const ticket = (id:string,title='Add --version option to the CLI') =>
  ({label:'#'+id,url:'https://github.com/o/r/issues/'+id,title});
const event = (stage:string,minutes:number,directory='a/developer',extra:Partial<TimedEvent>={}):TimedEvent =>
  ({stage,directory,at:at(minutes),...extra});
const outcome = (extra:Partial<OutcomeFacts>={}):OutcomeFacts =>
  ({key:'outcome',title:'Add --version option to the CLI',dependencies:[],events:[],repairs:[],...extra});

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
    assert.match(calls().at(-2)!.stdin,/issue (?:body )?changed/i);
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
const goal = (extra:Partial<GoalFacts>={}):GoalFacts => ({id:'g1',project:'p',projectName:'testbed',title:'Add --version option to the CLI',
  target:'main',pending:false,noWork:false,turns:[{at:at(30),end:at(29)}],tickets:[ticket('8')],ticketsAt:at(28),
  admitted:true,status:'RUNNING',startedAt:at(28),outcomes:[outcome()],...extra});
const context = {at:new Date(NOW).toISOString(),state:'S',build:'b',temporalUi:'http://localhost:8233/',projects:[{id:'p',name:'testbed'}],
  health:{temporal:'up' as const,worker:'up' as const}};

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
  assert.deepEqual(azRead.args.slice(-4),['--org','https://dev.azure.com/acme','--output','json']);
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
  const view=dashboardView([current,ended],{...context,health:{temporal:'down',worker:'down',lastWorkerExit:'Last Factory worker exit at '+at(1)+': '+secret}});
  const observed=watchObservation(view);
  assert.deepEqual(observed.active,['g1']);
  assert.deepEqual(observed.candidates.map(item=>[item.event.kind,item.event.ticket,item.event.reason]).sort(),[
    ['banner',null,'Temporal is unreachable.'],['banner',null,'The Factory worker is down.'],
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
  assert.equal(boards(snapshot).find(section=>section.id==='queued')?.rows[0]?.summary,'Export the **monthly** totals.','A queued row carries its short description (#79)');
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

test('a completed goal without tickets never claims a delivery',()=>{
  const view=goalView(goal({status:'COMPLETED',outcomes:[]}),NOW);
  assert.deepEqual([view.state,view.result,view.step],['stopped','completed','Delivery not confirmed']);
});

test('a candidate-less legacy delivery is labeled unverified and only counts after workflow completion',()=>{
  const facts=outcome({ticket:ticket('41'),receipt:{status:'Delivered'},events:[event('Delivered',1)]});
  for(const ciChecks of [undefined,[]])for(const status of ['RUNNING','FAILED','COMPLETED']){
    const view=goalView(goal({status,ciChecks,outcomes:[facts]}),NOW);
    assert.equal(view.outcomes[0]?.step,'Delivered (not verified)');
    if(status==='COMPLETED'){
      // The goal keeps the ticket's unverified label and still counts as delivered once the run completed.
      assert.equal(view.step,'Delivered (not verified)');
      assert.equal(watchObservation(dashboardView([view],context)).candidates.find(c=>c.event.kind==='goal-ended')?.event.state,'delivered');
    }
    assert.equal(outcomeStatus(view.outcomes[0]!).rowStatus,'Delivered (not verified)');
    assert.notEqual(view.outcomes[0]?.pipeline.find(step=>step.name==='Merged')?.state,'done');
    assert.equal(dashboardTickets(dashboardView([view],context))[0]?.bucket==='delivered',status==='COMPLETED');
  }
  const unmatched=goalView(goal({outcomes:[{...facts,deliveryMatch:'missing'}]}),NOW);
  assert.notEqual(unmatched.outcomes[0]?.state,'delivered');
});

test('a project counts one live ticket when two active goals share its tracker URL',()=>{
  const shared = ticket('8');
  const running = ['first','second'].map(id=>goalView(goal({id,tickets:[shared],
    outcomes:[outcome({key:id,ticket:shared,events:[event('Working',4)]})]}),NOW));
  const block = projectBlocks(dashboardView(running,context),NOW)[0]!;
  assert.equal(block.line,'2 goals · 1 ticket in progress · nothing needs you');
});

test('a project counts both live outcomes with the same key and no tracker URL',()=>{
  const running = ['first','second'].map(id=>goalView(goal({id,tickets:[],
    outcomes:[outcome({key:'build',events:[event('Working',4)]})]}),NOW));
  const block = projectBlocks(dashboardView(running,context),NOW)[0]!;
  assert.equal(block.line,'2 goals · 2 tickets in progress · nothing needs you');
});

test('a multi-outcome goal shows each outcome with its own ticket, step and dependency wait',()=>{
  const outcomes = [
    outcome({key:'foundation',title:'Foundation',ticket:ticket('10','Foundation'),events:[event('Working',30),event('Delivered',5)],
      receipt:{status:'Delivered'},deliveryMatch:'exact',commit:{sha:'abc1234567'}}),
    outcome({key:'rates',title:'Rates',ticket:ticket('12','Rates'),dependencies:['foundation'],
      events:[event('Working',4,'r/developer'),event('Submitted',3,'r/developer'),event('Verifying',2,'r/verifier'),event('Verified',1,'r/verifier'),
        event('Checking',1,'r/check',{check:{phase:'candidate',position:2,total:3,startedAt:at(0.5)}})]}),
    outcome({key:'integration',title:'Integration',ticket:ticket('13','Integration'),dependencies:['rates']}),
  ];
  const view = goalView(goal({title:'Multi-currency',tickets:outcomes.map(item=>item.ticket!),outcomes}),NOW);
  assert.equal(view.state,'running');
  assert.equal(view.step,'#12: check 2 of 3 running','the headline names the outcome');
  assert.equal(view.since,at(0.5));
  assert.deepEqual(view.outcomes.map(item=>[item.ticket?.label,item.state,item.step]),[
    ['#10','delivered','Delivered'],['#12','running','Check 2 of 3 running'],['#13','queued','Waiting for #12 Rates']]);
  assert.equal(view.outcomes[1]!.pipeline.find(step=>step.name==='Checks')?.note,'check 2 of 3 running');
  assert.deepEqual(view.pipeline.map(step=>step.name),['Planning','Tickets filed','Tickets','Final review']);
  assert.equal(view.pipeline[2]!.note,'1 of 3 delivered');
  assert.deepEqual(view.outcomes.map(item=>[item.ticket?.label,item.order,item.after]),[['#10',1,[]],['#12',2,['#10']],['#13',3,['#12']]],'tickets in dependency order');
});

test('the dashboard shows the outcome at repository admission and the sibling waiting its turn',()=>{
  const view = goalView(goal({outcomes:[
    outcome({key:'first',queued:'machine limit'}),
    outcome({key:'second'}),
  ]}),NOW);
  assert.deepEqual(view.outcomes.map(({key,state,step,since})=>[key,state,step,since]),[
    ['first','queued','Queued: machine limit',undefined],['second','queued','Waiting to start',undefined],
  ]);
  assert.equal(view.needsYou,false);
  // #677: a goal runs only while a ticket is worked; all tickets queued is a wait, named by the first ticket's wait.
  assert.deepEqual([view.state,view.step],['waiting','Queued: machine limit']);
  const working = goalView(goal({outcomes:[outcome({key:'first',events:[event('Working',2)]}),outcome({key:'second',queued:'machine limit'})]}),NOW);
  assert.equal(working.state,'running');
});

test('a repair round counts, keeps what the Developer received and shows the repairing Developer',()=>{
  const view = goalView(goal({outcomes:[outcome({
    events:[event('Working',20),event('Submitted',15),event('Verifying',14,'a/verifier'),event('Rejected',10,'a/verifier'),
      event('Working',9,'a/developer-repair-1')],
    repairs:[{round:1,cause:'Verifier',at:at(9),findings:['Summary average uses floating point; ARCHITECTURE.md requires integer cents.']}]})]}),NOW);
  assert.equal(view.step,'Developer repairing (round 1)');
  assert.equal(view.rounds,1);
  assert.equal(view.outcomes[0]!.repairs[0]!.cause,'Verifier');
  assert.deepEqual(view.pipeline.slice(2).map(step=>[step.name,step.state]),[['Developer','done'],['Verifier','failed'],['Repair 1','current'],['Verifier','todo'],['Checks','todo'],['Merged','todo']],
    'every attempt shows in order');
  assert.match(view.pipeline[3]!.note!,/^rejected: Summary average uses floating point/);
  assert.deepEqual(view.pipeline[3]!.findings,['Summary average uses floating point; ARCHITECTURE.md requires integer cents.']);
});

test('blocked and waiting work lands in Needs you with a reason and a next action; a later run on the ticket clears it',()=>{
  const blocked = goal({status:'COMPLETED',closedAt:at(60),outcomes:[outcome({events:[event('Working',90),event('Rejected',61,'a/verifier')],
    receipt:{status:'Blocked'},stop:{status:'unavailable',findings:['Stopped after 3 repair rounds; the Verifier\'s last findings follow.','x'],
      resumeCondition:'Amend the accepted requirement or repair the candidate, then resume.'}})]});
  const view = goalView(blocked,NOW);
  assert.deepEqual([view.state,view.needsYou,view.active],['blocked',true,false]);
  assert.match(view.reason!,/^Still rejected after 3 repair rounds: x/);
  assert.match(view.next!,/Amend the accepted requirement/);
  assert.equal(view.outcomes[0]!.findings?.length,2);
  assert.equal(view.pipeline.find(step=>step.name==='Verifier')?.state,'failed');
  assert.equal(goalView({...blocked,superseded:true},NOW).needsYou,false);
  const prerequisite = goalView(goal({outcomes:[outcome({events:[event('Working',5),
    event('Waiting',1,'a/check',{detail:'Required check fixture is missing'})]})]}),NOW);
  assert.deepEqual([prerequisite.state,prerequisite.needsYou],['waiting',true]);
  assert.match(prerequisite.reason!,/fixture/);
});

test('an expired owner hold shows the terminal blocker and the next attempt',()=>{
  const reason='Commit the outstanding README edit.';
  const resumeCondition='The owner response window expired. Start a new attempt on this ticket when its blocker is resolved.';
  const view=goalView(goal({status:'COMPLETED',closedAt:at(60),outcomes:[outcome({
    events:[event('NeedsOwner',90),event('Unavailable',61,'a/developer',{detail:resumeCondition})],
    receipt:{status:'Blocked'},stop:{status:'unavailable',findings:[reason],resumeCondition},
  })]}),NOW);
  assert.deepEqual([view.state,view.active,view.needsYou],['blocked',false,true]);
  assert.equal(view.reason,reason);
  assert.equal(view.next,resumeCondition);
});

test('a missing project check step shows its build command or artefact and the configuration fix',()=>{
  for(const step of ['npm run build','npm run compile','the build that produces bundle.js']){
    const reason=`Project checks are missing a step. Add ${step} as a project check after Install and before the check that needs it.`;
    const view=goalView(goal({outcomes:[outcome({
      events:[event('Working',30),event('NeedsOwner',1,'a/developer',{detail:reason})],
      needs:{kind:'decision',reason},
    })]}),NOW);
    assert.equal(view.outcomes[0]?.step,'Project checks are missing a step');
    assert.equal(view.outcomes[0]?.reason,reason);
    assert.ok(view.outcomes[0]?.next?.includes(`${step} as a project check after Install`));
    assert.equal(view.needsYou,true);
  }
});

for(const status of ['RUNNING','COMPLETED'] as const)test(`a Crucible guard fault offers Run again in a ${status} goal`,()=>{
  const command='git commit -q -m "Commit the fixture"';
  const reason=`Crucible fault. The worker guard denied ${command}. Read scope requires a supported Git operation and literal path arguments`;
  const view=goalView(goal({status,...(status==='COMPLETED'?{closedAt:at(60)}:{}),outcomes:[outcome({
    ticket:ticket('8'),
    events:[event('Working',90),event('Unavailable',61,'a/developer',{detail:reason})],
    receipt:{status:'Blocked',reason,failureCode:'CRUCIBLE_GUARD_DENIED'},
    stop:{status:'unavailable',findings:[reason]},
  })]}),NOW);
  assert.equal(view.step,'Crucible fault');
  assert.equal(view.outcomes[0]?.step,'Crucible fault');
  assert.ok(view.reason?.includes(command));
  assert.equal(view.outcomes[0]?.needsOwner,undefined);
  assert.doesNotMatch(view.next??'',/amend|cancel/i);
  const need=needOf(view);
  assert.equal(need?.kind,'crucible-fault');
  const [card]=ownerCases({...view,needs:[need!]});
  assert.equal(card?.chipStatus,'Crucible fault');
  assert.ok(card?.content.summary.includes(command));
  assert.deepEqual(card?.controls.filter(item=>item.action==='retry').map(({label,outcome,primary})=>({label,outcome,primary})),
    [{label:'Run again',outcome:'outcome',primary:true}]);
  assert.ok(card?.controls.every(item=>!/amend|cancel/i.test(item.label)));
});

test('a provider usage limit is a wait with its resume time, not a failure and not a request for the owner',()=>{
  const resumeAt = new Date(NOW+70*60_000).toISOString();
  const view = goalView(goal({outcomes:[outcome({events:[event('Working',30),
    event('Waiting',2,'a/developer',{detail:'Provider usage limit: You\'ve hit your 5-hour limit',resumeAt})]})]}),NOW);
  assert.equal(view.state,'waiting');
  assert.match(view.step,/^Waiting for provider limit, resumes ~\d\d:\d\d$/);
  assert.equal(view.needsYou,false);
  assert.match(view.next!,/resumes it automatically/);
});

test('a ticket without a connection to its provider waits and says when it tries again (#1109)',()=>{
  const resumeAt = new Date(NOW+4*60_000).toISOString();
  const view = goalView(goal({outcomes:[outcome({events:[event('Working',30),
    event('Waiting',2,'a/developer',{detail:'Claude cannot be reached: API Error: Connection refused (ECONNREFUSED).',resumeAt,offline:true})]})]}),NOW);
  assert.equal(view.state,'waiting');
  assert.match(view.step,/^Waiting for the provider connection, next try ~\d\d:\d\d$/);
  assert.equal(view.needsYou,false,'it goes on by itself');
  assert.match(view.next!,/Nothing to do/);
});

test('the wait that a worker recorded reaches the dashboard until it ends (#1109)',t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-wait-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const write=(name:string,value:object)=>writeFileSync(join(directory,name),JSON.stringify(value));
  const since='2026-12-23T06:33:00.000Z',resumeAt='2026-12-23T06:34:00.000Z';
  assert.equal(providerWait(directory),undefined);
  write('provider-wait.json',{provider:'codex',reason:'unexpected status 503',offline:true,since,resumeAt,attempt:1});
  assert.deepEqual(providerWait(directory),{stage:'Waiting',directory,at:since,detail:'Codex cannot be reached: unexpected status 503',offline:true,resumeAt});
  write('provider-wait.json',{provider:'copilot',reason:'503',offline:true,attempt:1});
  assert.equal(providerWait(directory)?.detail,'Copilot cannot be reached: 503');
  write('provider-wait-ended.json',{attempt:1});
  assert.equal(providerWait(directory),undefined);
  write('provider-wait.json',{provider:'claude',reason:"You've hit your limit",attempt:2});
  assert.deepEqual(providerWait(directory),{stage:'Waiting',directory,detail:"Provider usage limit: You've hit your limit"});
});

test('planning shows only the current goal’s bound tickets or its own title',()=>{
  const planning = goal({admitted:false,pending:true,outcomes:[],tickets:[]});
  const labels = (inputs:GoalFacts) => liveRows(goalView(inputs,NOW)).map(row=>[row.ticket,row.title]);
  assert.deepEqual(labels(planning),[['',planning.title]]);
  assert.deepEqual(labels({...planning,tickets:[ticket('14','Export reports'),ticket('16','Check totals')]}),
    [['#14 #16','Export reports · Check totals']]);
});

test('goal facts read the planning policy and ticket labels from the same retained capture',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-ci-capture-'));
  const git=new GitDelivery(),repo=join(state,'repo');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  mkdirSync(repo);
  await git.command(repo,'init','-b','main');
  const commit=async (message:string)=>{
    await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--allow-empty','-m',message);
    return git.command(repo,'rev-parse','HEAD');
  };
  const originalBase=await commit('Original workspace base');
  const base=await commit('Concurrent target delivery');
  const candidate=await commit('Reconciled delivery');
  const check={kind:'ci',name:'Captured GitHub suites',provider:'github-actions',workflow:'test.yml',remote:'origin',branchPrefix:'ci'} as const;
  const secondCheck={...check,name:'Public build',workflow:'build.yml'};
  const project={id:'p',repo,target:'main',checks:[{kind:'test' as const,name:'Lint',executable:process.execPath,args:[]}],ciChecks:[check,secondCheck]};
  store.registerProject({...project,ciChecks:[{...check,name:'Current GitHub suites'}]});
  const older=store.createIntake('p','Earlier unrelated work');
  const ref=(id:string)=>({tracker:'github' as const,id,url:`https://github.com/acme/widgets/issues/${id}`});
  store.claimTicket({intake:older.id,outcome:'outcome',title:'Unrelated earlier ticket',ticket:ref('1')});
  const intake=store.createIntake('p',`Export the reports. Related discussion is on ${ref('1').url}`);
  const data=new DashboardData(state,context.temporalUi);
  const directory=join(data.artifactRoot(intake.id),'temporal-'+intake.revision);
  mkdirSync(directory,{recursive:true});
  const path=join(directory,'goal.json');
  const capture=JSON.stringify({intake,project});
  writeFileSync(path,capture);
  const bound={...intake,temporalGoalManifest:{revision:intake.revision,path,sha256:createHash('sha256').update(capture).digest('hex'),routeAttempt:'fixture'}};
  const unbound=await data.goalFacts(store,bound,'testbed');
  assert.deepEqual([unbound.title,unbound.tickets,unbound.ciChecks],['Export the reports',[],[check.name,secondCheck.name]]);
  for(const [id,title] of [['14','Export reports'],['16','Check totals']] as const)
    store.claimTicket({intake:intake.id,outcome:id,title,ticket:ref(id)});
  const view=goalView(await data.goalFacts(store,bound,'testbed'),NOW);
  assert.deepEqual(view.tickets.map(ticket=>[ticket.label,ticket.title]),[['#14','Export reports'],['#16','Check totals']]);
  assert.deepEqual(view.pipeline.filter(step=>step.id?.startsWith('ci-')).map(step=>step.name),['CI · Captured GitHub suites','CI · Public build']);

  const runId='capture-run',identity=randomUUID(),ciDir=join(directory,'developer-ci-'+identity);
  const admitted={...bound,plan:[{key:'14',outcome:'Export reports',acceptance:[],dependencies:[],covers:[]}],
    temporalAdmission:{revision:intake.revision,namespace:'default',taskQueue:'q',fingerprint:'f',workflowId:'goal',runId}};
  data.reports.set(runId,{value:{status:'COMPLETED',runId,closedAt:at(1),receipts:[{key:'14',status:'Delivered'}]}});
  const binding=store.tickets(intake.id).find(binding=>binding.outcome==='14')!;
  store.saveTicket({...binding,settlement:{outcome:'Delivered',closed:true,commit:candidate,at:at(1)}});
  const read=async()=>goalView(await data.goalFacts(store,admitted,'testbed'),NOW).outcomes[0]!;
  assert.equal((await read()).state,'stopped','the settlement alone cannot stand in for CI evidence');
  mkdirSync(ciDir);
  store.recordTicketCi(intake.id,'14',identity,{candidate,name:check.name,conclusion:'success',directory:ciDir});
  const receipt={identity,check,candidate,base,policyHash:verificationPolicyHash(project),status:'passed',conclusion:'success',startedAt:at(3),completedAt:at(2)};
  const secondIdentity=randomUUID(),secondDirectory=join(directory,'developer-ci-'+secondIdentity);
  const secondReceipt={...receipt,identity:secondIdentity,check:secondCheck,startedAt:at(2),completedAt:at(1)};
  mkdirSync(secondDirectory);
  writeFileSync(join(secondDirectory,'ci-evidence.json'),JSON.stringify(secondReceipt));
  store.recordTicketCi(intake.id,'14',secondIdentity,{candidate,name:secondCheck.name,conclusion:'success',directory:secondDirectory});
  const lifecycle=(stage:string,sequence:number,fields:Partial<TimedEvent>={})=>({
    sequence,revision:0,stage,invocation:'fixture',directory,...fields,
  });
  const merge=lifecycle('Delivered',2,{candidate,base,at:at(1)});
  const progress=(events:ReturnType<typeof lifecycle>[])=>({key:'14',workflowId:'goal/14',runId:'child-run',revision:0,controlRevision:0,paused:false,events});
  const report=(events:ReturnType<typeof lifecycle>[])=>data.reports.set(runId,{value:{
    status:'COMPLETED',runId,closedAt:at(1),progress:[progress(events)],receipts:[{key:'14',status:'Delivered'}],
  }});
  report([merge]);
  for(const scope of [{candidate:'c'.repeat(40)},{base:'c'.repeat(40)},{policyHash:'different-policy'}]) await t.test('rejects mismatched '+Object.keys(scope)[0],async()=>{
    writeFileSync(join(ciDir,'ci-evidence.json'),JSON.stringify({...receipt,...scope}));
    assert.equal((await read()).state,'stopped',JSON.stringify(scope));
  });
  writeFileSync(join(ciDir,'ci-evidence.json'),JSON.stringify(receipt));
  const delivered=await read();
  assert.deepEqual([delivered.state,delivered.pipeline.find(step=>step.name==='Merged')?.state],['delivered','done']);
  const pending=lifecycle('Waiting for CI',1,{candidate,base,directory:ciDir,at:at(3),ci:{name:check.name}});
  await t.test('recovers the terminal receipt within a partial lifecycle window',async()=>{
    report([pending,merge]);
    assert.equal((await read()).state,'delivered');
    const secondPassed=lifecycle('CI passed',2,{candidate,base,directory:secondDirectory,at:at(1),ci:{name:secondCheck.name,conclusion:'success'}});
    report([secondPassed,{...merge,at:at(0),sequence:3}]);
    const items=(await read()).pipeline.filter(step=>step.id?.startsWith('ci-'));
    assert.deepEqual(items.map(step=>[step.name,step.note]),[['CI · Captured GitHub suites','passed'],['CI · Public build','passed']]);
    assert.equal((await read()).state,'delivered');
  });
  await t.test('a wrong-policy workflow result cannot qualify delivery',async()=>{
    rmSync(join(ciDir,'ci-evidence.json'));
    try {
      const observed=lifecycle('CI passed',1,{candidate,base,policyHash:'wrong-policy',directory:ciDir,
        at:at(2),ci:{name:check.name,conclusion:'success'}});
      report([observed,merge]);
      assert.equal((await read()).state,'stopped');
      report([{...observed,policyHash:receipt.policyHash},merge]);
      assert.equal((await read()).state,'delivered');
    } finally {writeFileSync(join(ciDir,'ci-evidence.json'),JSON.stringify(receipt));}
  });
  const failed=lifecycle('CI failed',2,{candidate,base,directory:ciDir+'-retry',at:at(2),ci:{name:check.name,conclusion:'failure'}});
  report([failed,{...merge,sequence:3}]);
  assert.equal((await read()).state,'stopped','an older passing receipt cannot override the retry result');
  await t.test('same-commit Re-check starts with fresh CI rows after a hold and after history eviction',async()=>{
    const settled=store.tickets(intake.id).find(binding=>binding.outcome==='14')!;
    store.saveTicket({...settled,settlement:undefined});
    const url='https://github.com/acme/widgets/actions/runs/42';
    const priorFailure={...lifecycle('CI failed',2,{candidate,base,directory:secondDirectory,at:at(1),
      ci:{name:secondCheck.name,conclusion:'failure',url}}),invocation:secondIdentity};
    writeFileSync(join(secondDirectory,'ci-evidence.json'),JSON.stringify({
      ...secondReceipt,status:'failed',conclusion:'failure',run:{url},
    }));
    const hold=lifecycle('NeedsOwner',3,{candidate,base,at:at(1)});
    const resubmitted=lifecycle('Submitted',4,{candidate,base});
    const retryIdentity=randomUUID();
    const retry={...lifecycle('Waiting for CI',5,{candidate,base,directory:join(directory,'developer-recheck-1-ci-'+retryIdentity),
      at:at(0),ci:{name:check.name}}),invocation:retryIdentity};
    const local=lifecycle('Checking',25,{candidate,base,at:at(0),directory:join(directory,'check-recheck-1'),
      check:{name:'Lint',phase:'integration',position:1,total:20}});
    try {
      for(const [events,firstNote] of [
        [[priorFailure,hold,resubmitted],'Not started'],
        [[priorFailure,hold,resubmitted,retry],'starting'],
        [[retry],'starting'],
        [[{...retry,directory:join(directory,'invocation-'+'d'.repeat(64))}],'starting'],
        [[local],'Not started'],
        [[{...local,stage:'CheckPassed'}],'Not started'],
        [[local,{...local,stage:'CheckPassed',sequence:26}],'Not started'],
      ] as const){
        data.reports.set(runId,{value:{status:'RUNNING',runId,progress:[progress([...events])],receipts:[]}});
        const facts=await data.goalFacts(store,admitted,'testbed');
        const item=goalView(facts,NOW).outcomes[0]!;
        assert.deepEqual(item.pipeline.filter(step=>step.id?.startsWith('ci-')).map(step=>[step.note,step.runUrl]),
          [[firstNote,undefined],['Not started',undefined]]);
        assert.deepEqual(item.pipeline.find(step=>step.id==='ci-1')?.earlierCiRuns,[{note:'failed',url}]);
      }
    } finally {
      store.saveTicket(settled);
      writeFileSync(join(secondDirectory,'ci-evidence.json'),JSON.stringify(secondReceipt));
    }
  });
  await t.test('reads live public export progress from the matching CI invocation',async()=>{
    const url='https://github.com/acme/widgets/actions/runs/43';
    const exportIdentity=randomUUID(),exportDirectory=join(directory,'developer-ci-'+exportIdentity);
    mkdirSync(exportDirectory);
    const exported={...pending,directory:exportDirectory,detail:'Waiting for the public CI export and matching push run.',invocation:exportIdentity};
    const progressPath=join(exportDirectory,'ci-progress.json');
    const live=async (events:ReturnType<typeof lifecycle>[])=>{
      data.reports.set(runId,{value:{status:'RUNNING',runId,progress:[progress(events)],receipts:[]}});
      const step=pipelineLanes(await read()).flatMap(lane=>lane.steps).filter(step=>step.id==='ci-0');
      assert.equal(step.length,1);
      return step[0]!;
    };
    assert.equal((await live([exported])).note,'starting');
    const queued={identity:exportIdentity,candidate,base,name:check.name,url,state:'queued',at:at(2)};
    const lockWait='waiting for the export lock (held by #30, since 2026-01-15T11:00:00.000Z)';
    writeFileSync(progressPath,JSON.stringify({...queued,url:undefined,state:undefined,lockWait}));
    assert.deepEqual([(await live([exported])).note,(await live([exported])).runUrl],[lockWait,undefined]);
    for (const mismatch of [{identity:secondIdentity},{candidate:originalBase},{base:originalBase},{name:secondCheck.name},
      {at:at(10)},{url:'https://example.test/actions/runs/43'}]) {
      writeFileSync(progressPath,JSON.stringify({...queued,...mismatch}));
      assert.equal((await live([exported])).note,'starting');
    }
    writeFileSync(progressPath,JSON.stringify(queued));
    const waiting=await live([exported]);
    assert.deepEqual([waiting.note,waiting.marker,waiting.runUrl],['Queued on GitHub','running',url]);
    writeFileSync(progressPath,JSON.stringify({...queued,state:'running',at:at(1)}));
    const running=await live([exported]);
    assert.deepEqual([running.note,running.marker,running.runUrl,running.at],['CI running','running',url,at(1)]);
    for (const [status,conclusion,note,marker] of [
      ['waiting',undefined,'Queued on GitHub','neutral'],
      ['requested',undefined,'requested','neutral'],
      ['in_progress',undefined,'CI running','running'],
      ['completed','success','passed','passed'],
      ['completed','failure','failed','failed'],
      ['completed','timed_out','failed','failed'],
      ['completed','cancelled','cancelled','neutral'],
      ['completed','skipped','skipped','neutral'],
    ]) {
      writeFileSync(progressPath,JSON.stringify({...queued,github:{status,conclusion,startedAt:at(3)}}));
      const step=await live([exported]);
      assert.deepEqual([step.note,step.marker,step.runUrl],[note,marker,url]);
      if(status==='in_progress')assert.equal(step.at,at(3));
    }
    for (const previous of [queued,{...queued,state:'running',at:at(1)}]) {
      writeFileSync(progressPath,JSON.stringify(previous));
      assert.equal((await live([exported])).marker,'running');
      writeFileSync(progressPath,JSON.stringify({...previous,state:'unavailable',at:at(0)}));
      const unavailable=await live([exported]);
      assert.deepEqual([unavailable.note,unavailable.marker,unavailable.runUrl],['Result unavailable','neutral',url]);
    }
    const terminal=lifecycle('CI passed',2,{candidate,base,directory:exportDirectory,at:at(0),ci:{name:check.name,conclusion:'success',url}});
    assert.equal((await live([exported,terminal])).note,'passed');
  });
  report([]);
  assert.equal((await read()).state,'stopped','a retained result cannot supply its own base');
  await t.test('recovers the reconciled delivery from the bound review and observed target',async()=>{
    const verifier=join(directory,'verifier-base-reconciled');
    mkdirSync(verifier);
    const writeReview=(scope:object)=>writeFileSync(join(verifier,'invocation.json'),JSON.stringify({
      directory:verifier,mvpGit:{base:originalBase},stdin:'Verifier input\n\nVerification candidate:\n'+JSON.stringify(scope),
    }));
    const scope={candidate,base,policyHash:receipt.policyHash};
    writeReview(scope);
    store.saveTicket({...store.tickets(intake.id).find(binding=>binding.outcome==='14')!,
      settlement:{outcome:'Delivered',closed:true,commit:candidate,evidenceDirectory:verifier,at:at(1)}});
    assert.equal((await read()).state,'delivered');
    for(const mismatch of [{candidate:base},{base:originalBase},{policyHash:'wrong-policy'}]){
      writeReview({...scope,...mismatch});
      assert.equal((await read()).state,'stopped',JSON.stringify(mismatch));
    }
    writeReview(scope);
    const priorHash='b'.repeat(64);
    writeReview({...scope,policyHash:priorHash});
    writeFileSync(join(ciDir,'ci-evidence.json'),JSON.stringify({...receipt,policyHash:priorHash}));
    writeFileSync(join(secondDirectory,'ci-evidence.json'),JSON.stringify({...secondReceipt,policyHash:priorHash}));
    assert.equal((await read()).state,'delivered','retained Runner policy survives a helper upgrade');
    writeReview(scope);
    writeFileSync(join(ciDir,'ci-evidence.json'),JSON.stringify(receipt));
    writeFileSync(join(secondDirectory,'ci-evidence.json'),JSON.stringify(secondReceipt));
    const later=await commit('Later target delivery');
    assert.equal((await read()).state,'delivered','delivery is recovered through target ancestry');
    await git.command(repo,'update-ref','refs/heads/main',base,later);
    try {assert.equal((await read()).state,'stopped','the settlement cannot prove delivery off the target');}
    finally {await git.command(repo,'update-ref','refs/heads/main',candidate,base);}
  });

  const member='d'.repeat(40);
  const other=store.tickets(intake.id).find(binding=>binding.outcome==='16')!;
  store.saveTicket({...binding,ciEvidence:{},settlement:{outcome:'Delivered',closed:true,commit:candidate,verifiedCandidate:member,at:at(1)}});
  store.saveTicket({...other,settlement:{outcome:'Delivered',closed:true,commit:candidate,verifiedCandidate:'e'.repeat(40),at:at(1)}});
  store.recordTicketCi(intake.id,'16',identity,{candidate,name:check.name,conclusion:'success',directory:ciDir});
  store.recordTicketCi(intake.id,'16',secondIdentity,{candidate,name:secondCheck.name,conclusion:'success',directory:secondDirectory});
  report([merge]);
  await t.test('recovers joint delivery CI for the shared candidate from the same goal',async()=>{
    assert.equal((await read()).state,'delivered');
  });
});

test('a ticket whose next step waits for a place on the machine says so, with the reason (#1192)',()=>{
  const reason='machine limit (auto; holding: CPU 90%)';
  const superseded=event('CheckSuperseded',2,'a/developer',{check:{tier:'fast',phase:'candidate',position:1,total:1} as never});
  const read=(more:Partial<OutcomeFacts>)=>goalView(goal({outcomes:[outcome({events:[superseded],...more})]}),NOW).outcomes[0]!;
  const waiting=read({slotWait:{reason,since:at(1)}});
  assert.deepEqual([waiting.state,waiting.step,waiting.since,waiting.reason,waiting.next],['waiting','Waiting for a free place on this machine',at(1),
    'Machine limit (auto; holding: CPU 90%)','Nothing to do; it starts when a place is free.']);
  const view=goalView(goal({outcomes:[outcome({events:[superseded],slotWait:{reason,since:at(1)}})]}),NOW);
  assert.equal(view.needsYou,false,'it ends by itself, so it does not ask for the owner');
  assert.match(read({}).step,/superseded; rechecking$/);
  assert.equal(read({events:[event('Queued',1)]}).step,'Waiting for a free place on this machine');
});

test('repository contention is visible in the dashboard and intake status before a re-check opens',async t=>{
  const reason='Goal goal-a holds the repository for ticket A-1, candidate candidate-a.';
  const waiting=event('Waiting for repository',1,'a/developer',{detail:reason});
  const item=goalView(goal({outcomes:[outcome({events:[waiting]})]}),NOW).outcomes[0]!;
  assert.equal(item.state,'waiting');
  assert.equal(item.step,'Waiting for repository');
  assert.equal(item.reason,reason);
  const hold=goalView(goal({outcomes:[outcome({events:[waiting],needs:{kind:'recheck',id:'H1',reason}})]}),NOW).outcomes[0]!;
  assert.equal(hold.needsOwner,'recheck');
  assert.match(hold.next??'',/retry publication/i);

  const repo=mkdtempSync(join(tmpdir(),'hf-waits-repo-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  await new GitDelivery().command(repo,'init','-b','main');
  const store=new FactoryStore(join(repo,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[]};
    store.registerProject(project);
    assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
    assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
    const draft=store.createIntake('p','Second goal',{project});
    const intake=store.updateIntake(draft.id,draft.revision,{temporalAdmission:{workflowId:'goal-b',runId:'root',
      taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0,workflowType:'goalWorkflow'}});
    const childId='goal-b/outcome/B-1',phase='waiting for repository (held by goal-a)';
    const client={options:{namespace:'default'},getHandle:(workflowId:string)=>{
      const child=workflowId===childId;
      return {
        describe:async()=>({workflowId,taskQueue:'fixture',status:{name:'RUNNING'},...(child?
          {runId:'child',type:'invocationProof',parentExecution:{workflowId:'goal-b',runId:'root'}}:
          {runId:'root',type:'goalWorkflow',memo:{assignmentFingerprint:'fixture'}})}),
        query:async(name:string)=>name==='activeWorkerViews'?(child?{children:[],phase}:{children:[childId]}):
          name==='outcomeExecutions'?[{key:'B-1',workflowId:childId}]:{state:'dispatched',workflowId:childId,runId:'child'},
      };
    }} as unknown as Parameters<typeof routedAssignmentStatus>[0];
    assert.equal((await routedAssignmentStatus(client,store,intake.id)).phase,phase);
    assert.equal((await routedAssignmentStatus(client,store,intake.id,'B-1')).phase,phase);
  }finally{store.close();}
});

test('an acceptance question whose last answer ended in a failed planning turn stays open and says so (#1196)',()=>{
  const question='What observable result should count as acceptance for “Use JSON”?';
  const held=(extra:Partial<GoalFacts>)=>goalView(goal({admitted:false,outcomes:[],tickets:[],caseHold:{key:'k',question},conversation:[{role:'assistant',text:question}],...extra}),NOW);
  assert.equal(held({}).reason,undefined);
  const failed=held({planningError:'The intake role did not complete successfully',planningReadbackFailed:true,
    conversation:[{role:'assistant',text:question},{role:'user',text:'JSON'}]});
  assert.deepEqual([failed.state,failed.needsYou,failed.question,failed.planningReadbackFailed],['question',true,question,undefined]);
  // A turn can fail between two looks: the failed answer alone makes the next event, on the same hold.
  const conversation=(...answers:string[])=>[{role:'assistant' as const,text:question},...answers.map(text=>({role:'user' as const,text}))];
  const notice=(extra:Partial<GoalFacts>)=>watchObservation(dashboardView([held(extra)],context)).candidates.find(item=>item.holdType==='planning')!;
  const [asked,again,third]=[notice({conversation:conversation()}),...[['JSON'],['JSON','JSON']].map(answers=>notice({conversation:conversation(...answers),planningError:'It failed.'}))];
  assert.equal(new Set([asked!.key,again!.key,third!.key]).size,3);
  assert.ok(asked!.hold);
  assert.deepEqual([again!.hold,third!.hold],[asked!.hold,asked!.hold]);
  assert.match(needOf(failed)!.summary,/^The planning turn after the last answer failed, so the question is still open\. The intake role did not complete successfully\. The Orchestrator asks: What observable result/);
  // The brief reads the reason, so it carries the whole error; the card keeps the first sentence (#1199).
  const long=held({planningError:'The CLI is signed out. Run claude auth login in a terminal. Then answer again.',conversation:conversation('JSON')});
  assert.match(long.reason!,/signed out\. Run claude auth login in a terminal\. Then answer again\.$/);
  assert.match(needOf(long)!.summary,/still open\. The CLI is signed out\. The Orchestrator asks: /);
});

test('a question that starts with a number keeps its first sentence on the card (#1197)',()=>{
  const asks=(lastReply:string)=>needOf(goalView(goal({admitted:false,outcomes:[],tickets:[],lastSpeaker:'assistant',ownerPending:true,lastReply}),NOW))!.summary;
  assert.equal(asks('1. Confirm the architecture draft below. Then start.'),'The Orchestrator asks: 1. Confirm the architecture draft below.');
  assert.equal(asks('1. Confirm the architecture draft below'),'The Orchestrator asks: 1. Confirm the architecture draft below.');
  assert.equal(asks('1. Confirm the draft below\n2. Choose a format'),'The Orchestrator asks: 1. Confirm the draft below.');
  assert.equal(asks('1. Upgrade Node to 22. Use the LTS build.'),'The Orchestrator asks: 1. Upgrade Node to 22.');
  assert.equal(asks('Which format? CSV or JSON.'),'The Orchestrator asks: Which format?');
});

test('configured CI is planned once and delivery requires its results and an observed merge',async t=>{
  const ci = {name:'Windows build',url:'https://github.com/example/project/actions/runs/42'};
  const other = {name:'Public build'};
  const configured = {ciChecks:[ci.name,other.name]};
  const planning = goalView(goal({...configured,admitted:false,pending:true,outcomes:[]}),NOW);
  assert.deepEqual(planning.pipeline.filter(step=>step.id?.startsWith('ci-')).map(step=>step.note),['Not started','Not started']);
  for(const stage of [{ready:true,starting:true},{planningError:'Planning failed'}]) await t.test(stage.starting?'creating tickets keeps planned CI':'failed planning keeps planned CI',()=>{
    const view=goalView(goal({...configured,...stage,admitted:false,pending:false,outcomes:[]}),NOW);
    assert.deepEqual(view.pipeline.filter(step=>step.id?.startsWith('ci-')).map(step=>step.note),['Not started','Not started']);
  });
  const start = event('Waiting for CI',5,'a/ci',{ci,detail:'The configured pipeline is waiting for a runner.'});
  const running = event('Waiting for CI',4,'a/ci',{ci,detail:'The configured pipeline is running.'});
  const passed = event('CI passed',3,'a/ci',{ci:{...ci,conclusion:'success'}});
  const second = event('CI passed',2,'a/ci-2',{ci:{...other,conclusion:'success'}});
  const merged = event('Delivered',1);
  const failedLocal = event('CheckFailed',6,'a/local',{check:{name:'Lint',phase:'integration',position:1,total:1}});
  for(const detail of ['Waiting for the configured CI remote.','Waiting for the matching push run.','Waiting for the public CI export and matching push run.']) await t.test(detail,()=>{
    const view=goalView(goal({...configured,outcomes:[outcome({events:[{...start,detail,ci:{name:ci.name}}]})]}),NOW);
    const step=view.outcomes[0]?.pipeline.find(step=>step.id==='ci-0');
    assert.deepEqual([step?.note,step?.runUrl],['starting',undefined]);
  });
  for (const [events,status,marker,isDelivered] of [
    [[start],'Queued on GitHub','running',false],
    [[start,running],'CI running','running',false],
    [[start,running,{...passed,stage:'CI failed',ci:{...ci,conclusion:'failure'}},merged],'failed','failed',false],
    [[start,running,passed,second],'passed','passed',false],
    [[failedLocal,start,running,passed,second,merged],'passed','passed',false],
    [[start,running,passed,second,merged],'passed','passed',true],
  ] as const) {
    const finished = goalView(goal({...configured,status:isDelivered?'COMPLETED':'RUNNING',outcomes:[outcome({
      ticket:{...ticket('14','Export reports'),closed:true},events:[event('Working',30),...events],receipt:{status:'Delivered'},
    })]}),NOW);
    const item = finished.outcomes[0]!;
    const steps = pipelineLanes(item).flatMap(lane=>lane.steps).filter(step=>step.id?.startsWith('ci-'));
    assert.equal(steps.length,2);
    assert.deepEqual([steps[0]?.note,steps[0]?.marker,steps[0]?.runUrl],[status,marker,ci.url]);
    assert.equal(graphNode(item,finished).phase==='delivered',isDelivered);
    const view = dashboardView([finished],context);
    assert.equal(dashboardTickets(view)[0]?.bucket==='delivered',isDelivered);
    assert.equal(projectTickets(view,'p').tickets[0]?.outcome.phase==='delivered',isDelivered);
  }
  const retry=goalView(goal({...configured,outcomes:[outcome({events:[start,running,passed,second,
    event('Submitted',1,'a/developer',{candidate:'new candidate'}),event('Waiting for CI',0,'b/ci',{ci:{name:ci.name}})]})]}),NOW).outcomes[0]!;
  assert.deepEqual(retry.pipeline.filter(step=>step.id?.startsWith('ci-')).map(step=>[step.note,step.runUrl]),
    [['starting',undefined],['Not started',undefined]],'a new submission clears earlier CI outcomes and run links');
  const report=goalView(goal({status:'COMPLETED',outcomes:[outcome({receipt:{status:'Completed'},events:[event('Completed',1)]})]}),NOW);
  assert.deepEqual([report.state,report.step,report.result],['finished','Report ready','completed']);
  assert.equal(graphNode(report.outcomes[0]!,report).phase,'stopped');
  assert.equal(report.pipeline.find(step=>step.name==='Merged')?.state,'todo');
  const unconfirmed=goalView(goal({...configured,status:'COMPLETED',outcomes:[outcome({
    ticket:ticket('14','Export reports'),events:[passed,merged],receipt:{status:'Delivered'},
  })]}),NOW);
  assert.deepEqual([unconfirmed.state,unconfirmed.step,unconfirmed.result],['stopped','Delivery not confirmed','completed']);
  const unconfirmedView=dashboardView([unconfirmed],context);
  assert.notEqual(dashboardTickets(unconfirmedView)[0]?.bucket,'delivered');
  assert.notEqual(graphNode(unconfirmed.outcomes[0]!,unconfirmed).phase,'delivered');
  assert.deepEqual(watchObservation(unconfirmedView).candidates.map(item=>[item.event.kind,item.event.state]),
    [['goal-ended','completed']]);
});

test('a completed goal updates its existing wake when CI delivery evidence arrives',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(at(4))});
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-goal-wake-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const queue=new WatchQueue(state);
  try {
    const ci={name:'Windows build',url:'https://github.com/example/project/actions/runs/42',conclusion:'success'};
    const merged=event('Delivered',1);
    const finished=(events:TimedEvent[])=>goalView(goal({ciChecks:[ci.name],status:'COMPLETED',closedAt:at(1),
      outcomes:[outcome({ticket:{...ticket('8'),closed:true},events,receipt:{status:'Delivered'}})]}),NOW);
    const completed=finished([merged]);
    const delivered=finished([event('CI passed',2,'a/ci',{ci}),merged]);
    assert.deepEqual([completed.result,delivered.result],['completed','delivered']);
    queue.register({name:'owner',events:['goal-ended']});
    queue.observe(watchObservation(dashboardView([],{...context,at:at(3)})));
    queue.observe(watchObservation(dashboardView([completed],context)));
    const first=queue.wakeEventsAfter(0);
    assert.deepEqual(first.events.map(({kind,reason})=>[kind,reason]),[['goal-ended','Goal run completed.']]);
    queue.observe(watchObservation(dashboardView([delivered],context)));
    assert.deepEqual(queue.wakeEventsAfter(first.cursor).events,[]);
    assert.deepEqual(queue.wakeEventsAfter(0).events.map(item=>({...item})),[{...first.events[0],reason:'Goal delivered.',state:'delivered'}]);
    const updated=await queue.wait('owner',{timeoutMs:0,write:()=>{}});
    assert.deepEqual([updated?.id,updated?.state],[first.events[0]?.id,'delivered']);
  } finally {queue.close();}
});

test('remote CI waits visibly with a run link and an ended blocked goal sends one wake',()=>{
  const ci={name:'Windows build',url:'https://github.com/example/project/actions/runs/42'};
  const events=[event('Working',30),event('Submitted',20),event('Verifying',18,'a/verifier'),event('Verified',15,'a/verifier'),
    event('Waiting for CI',3,'a/ci',{ci,detail:'The configured pipeline is running.'}),
    event('Waiting for CI',2,'a/ci',{ci,detail:'GitHub Actions is unavailable. Waiting to read the same workflow run.'})];
  const running=goalView(goal({outcomes:[outcome({events})]}),NOW);
  assert.equal(running.state,'running');
  assert.equal(running.needsYou,false);
  const waiting=running.outcomes[0]!;
  assert.deepEqual([waiting.step,waiting.pipeline.find(step=>step.name==='CI · Windows build')?.runUrl],['CI running',ci.url]);
  const steps=pipelineLanes(waiting).flatMap(lane=>lane.steps).filter(step=>step.name==='CI · Windows build');
  assert.deepEqual(steps.map(step=>[step.current,step.runUrl]),[[true,ci.url]]);
  const view=dashboardView([goalView(goal({status:'COMPLETED',closedAt:at(1),outcomes:[outcome({events:[...events,
    event('CI failed',1,'a/ci',{ci:{...ci,conclusion:'failure'}})],receipt:{status:'Blocked'},
    stop:{status:'unavailable',findings:['Stopped after 1 repair rounds; the Windows build check still fails.','The build job failed.']}})]}),NOW)],context);
  const stopped=view.needsYou[0]!.outcomes[0]!;
  assert.equal(stopped.pipeline.find(step=>step.runUrl===ci.url)?.state,'failed');
  assert.equal(stopped.pipeline.find(step=>step.name==='Verifier')?.state,'done');
  assert.deepEqual(watchObservation(view).candidates.map(item=>[item.event.kind,item.event.reason]),[['goal-ended','Goal blocked.']]);
});

test('a refused public scan displays hits and dropped workflow changes without a workflow run',()=>{
  const reason='public scan refused the candidate (2 hits). Candidate .github/ changes were dropped.';
  const events=[event('Working',30),event('Submitted',20),event('Verified',15,'a/verifier'),
    event('Waiting for CI',2,'a/ci',{ci:{name:'Public build'}}),
    event('CI failed',1,'a/ci',{ci:{name:'Public build',conclusion:'scan_refused'},detail:reason})];
  const view=goalView(goal({status:'COMPLETED',closedAt:at(1),outcomes:[outcome({events,receipt:{status:'Blocked'},
    stop:{status:'unavailable',findings:[reason]}})]}),NOW).outcomes[0]!;
  assert.equal(view.pipeline.find(step=>step.name==='CI · Public build')?.state,'failed');
  assert.ok(view.pipeline.every(step=>!step.runUrl));
  assert.ok(JSON.stringify(view).includes(reason));
});

test('a public CI retry keeps one row and a failed retry exposes the attempt evidence in the owner hold',()=>{
  const firstUrl='https://github.com/example/project/actions/runs/50',url='https://github.com/example/project/actions/runs/51';
  const ci={name:'Public build',url};
  const detail='Retrying public CI once on the same candidate after a setup failure.';
  const events=[event('Working',30),event('Verified',15,'a/verifier'),
    event('Waiting for CI',10,'a/ci',{ci:{...ci,url:firstUrl},github:{status:'completed',conclusion:'failure'}}),
    event('Waiting for CI',5,'a/ci-retry',{ci:{name:ci.name},detail})];
  const retry=goalView(goal({outcomes:[outcome({events})]}),NOW);
  assert.equal(retry.needsYou,false);
  assert.equal(retry.outcomes[0]?.step,'starting');
  assert.equal(retry.outcomes[0]?.reason,detail);
  const rows=(view:typeof retry)=>view.outcomes[0]?.pipeline.filter(step=>step.id==='ci-0');
  assert.equal(rows(retry)?.length,1);
  const starting=rows(retry)?.[0];
  assert.deepEqual([starting?.note,starting?.runUrl,starting?.earlierCiRuns],['starting',undefined,[{note:'failed',url:firstUrl}]]);

  const running=goalView(goal({outcomes:[outcome({events:[...events,
    event('Waiting for CI',4,'a/ci-retry',{ci,github:{status:'in_progress',startedAt:at(4)}})]})]}),NOW);
  assert.equal(rows(running)?.length,1);
  const runningOutcome=running.outcomes[0];
  assert.ok(runningOutcome);
  const active=pipelineLanes(runningOutcome).flatMap(lane=>lane.steps).find(step=>step.id==='ci-0');
  assert.deepEqual([active?.note,active?.marker,active?.runUrl,active?.at],['CI running','running',url,at(4)]);

  const initialFailure={status:'failed' as const,conclusion:'cancelled',reason:'GitHub Actions reported an execution timeout.',
    branch:'ci/first',run:{id:50,attempt:1,url:firstUrl},
    jobs:[{name:'Windows suite',steps:['Run actions/checkout@v6'],tail:'could not lock config'},
      {name:'ci',steps:['Require each CI job to succeed']}]};
  for(const conclusion of ['failure','unavailable','cancelled'] as const){
    const status=conclusion==='failure'?'failed':'unavailable';
    const reason=conclusion==='unavailable'?'The public CI wait deadline expired while reading job evidence.':
      conclusion==='cancelled'?'GitHub Actions cancelled the run.':undefined;
    const jobs=[{id:81,name:'Windows suite',steps:['Run actions/setup-node@v6'],...(conclusion==='unavailable'?{tail:'registry unavailable',
      logGap:'Log reading stopped before the end of the response.'}:{})}];
    const evidence=ciEvidenceText({check:{name:ci.name,kind:'ci',provider:'github-actions',branchPrefix:'ci',workflow:'ci.yml',remote:'origin'},
      candidate:'candidate',base:'base',policyHash:'policy',directory:'a/ci',identity:'ci',branch:'ci/retry',status,conclusion,reason,
      run:{id:51,attempt:1,url},startedAt:at(10),completedAt:at(3),jobs,initialFailure});
    const held=goalView(goal({outcomes:[outcome({events:[...events,
      event(status==='failed'?'CI failed':'CI unavailable',3,'a/ci-retry',{ci:{...ci,conclusion}}),event('NeedsOwner',2)],
      needs:{id:'CI2',kind:'recheck',reason:reason??'The retry failed.',findings:[evidence]}})]}),NOW);
    assert.equal(held.needsYou,true);
    const check=held.outcomes[0]?.pipeline.find(step=>step.runUrl===url);
    assert.equal(check?.state,status==='failed'?'failed':'done');
    assert.equal(Boolean(check?.neutral),status==='unavailable');
    const findings=held.outcomes[0]?.holdFindings?.join('\n')??'';
    assert.match(findings,/execution timeout[\s\S]*checkout@v6[\s\S]*could not lock config[\s\S]*Failed job: ci[\s\S]*setup-node@v6/);
    if(conclusion==='unavailable')assert.match(findings,/deadline expired[\s\S]*registry unavailable[\s\S]*Log reading stopped/);
    else if(conclusion==='cancelled')assert.match(findings,/concluded cancelled[\s\S]*GitHub Actions cancelled the run/);
    else assert.match(findings,/setup-node@v6[\s\S]*Log tail unavailable/);
  }
});

test('a CI runner still queued at the deadline leaves a visible Re-check wait',()=>{
  const ci={name:'Windows build',url:'https://github.com/example/project/actions/runs/43'};
  const reason='The pipeline was still waiting for a runner at the CI wait deadline.';
  const events=[event('Working',30),event('Submitted',20),event('Verifying',18,'a/verifier'),event('Verified',15,'a/verifier'),
    event('Waiting for CI',10,'a/ci',{ci}),
    event('CI unavailable',5,'a/ci',{ci:{...ci,conclusion:'queued'},detail:reason}),event('NeedsOwner',4)];
  const goalState=goalView(goal({outcomes:[outcome({events,needs:{id:'CI1',kind:'recheck',reason}})]}),NOW);
  const waiting=goalState.outcomes[0]!;
  assert.deepEqual([waiting.state,waiting.step,waiting.rounds,waiting.reason],['waiting','Waiting for your Re-check',0,reason]);
  assert.equal(waiting.pipeline.find(step=>step.runUrl===ci.url)?.neutral,true);
  assert.equal(needOf(goalState,waiting)?.suggestions[0]?.action,'recheck');
  assert.equal(waiting.pipeline.some(step=>step.state==='failed'),false);
});

test('finished work is history, newest first per project; with nothing running the latest results lead',()=>{
  const delivered = goalView(goal({id:'old',status:'COMPLETED',closedAt:at(300),outcomes:[outcome({events:[event('Working',320),event('Delivered',300)],
    receipt:{status:'Delivered'},deliveryMatch:'exact'})]}),NOW);
  const newer = goalView(goal({id:'new',status:'COMPLETED',closedAt:at(10),outcomes:[outcome({events:[event('Working',30),event('Delivered',10)],
    receipt:{status:'Delivered'},deliveryMatch:'exact'})]}),NOW);
  const view = dashboardView([delivered,newer],context);
  assert.deepEqual(view.running,[]);
  assert.deepEqual(view.history.map(item=>item.id),['new','old']);
  assert.deepEqual(view.recent.map(item=>item.id),['new','old']);
  assert.equal(newer.step,'Delivered');
  assert.deepEqual(newer.pipeline.map(step=>step.state),['done','done','done','done','done','done']);
});

test('banners name an unreachable Temporal and a missing worker only while work is running',()=>{
  const running = goalView(goal(),NOW);
  assert.match(dashboardView([running],{...context,health:{temporal:'down',temporalAddress:'127.0.0.1:7262',worker:'down'}}).banners.join(),/Temporal is not reachable at 127\.0\.0\.1:7262; /);
  assert.match(dashboardView([running],{...context,health:{temporal:'up',worker:'down'}}).banners.join(),/No Factory worker is running/);
  assert.deepEqual(dashboardView([],{...context,health:{temporal:'up',worker:'down'}}).banners,[]);
  const stale = goalView(goal({unavailable:true}),NOW);
  assert.equal(stale.stale,true);
});

test('a provider wait and an owner question carry independent attention flags',()=>{
  const provider = outcome({events:[event('Waiting',1,'a/developer',{detail:'Provider usage limit',resumeAt:at(-20)})]});
  const model = dashboardView([goalView(goal({outcomes:[provider],openPlanningQuestion:'Which format?'}),NOW)],context);
  const current = model.running[0]!;
  assert.deepEqual(current.needs?.map(need=>[need.kind,need.attention]),[['external-wait',false],['question',true]]);
  assert.deepEqual(ownerCases(model.needsYou[0]!).filter(card=>card.attention).map(card=>card.question),['Which format?']);
  const paused = dashboardView([goalView(goal({paused:'user',outcomes:[provider]}),NOW)],context);
  assert.equal(paused.running[0]?.step,'Paused');
  assert.equal(paused.running[0]?.needs?.[0]?.attention,false);
  assert.deepEqual(paused.needsYou,[]);
  // The board follows the data: a pause is the owner's own choice and asks nothing (#1035).
  for(const outcomes of [[provider],[provider,outcome({key:'second',ticket:ticket('43')})]]){
    const view=dashboardView([goalView(goal({paused:'user',outcomes}),NOW)],context);
    const sections=nowBoard(view,projectBlocks(view));
    assert.deepEqual(sections.find(section=>section.id==='needs')?.rows,[]);
    assert.deepEqual(sections.find(section=>section.id==='running')?.rows.map(row=>row.chip.label),['Paused']);
  }
});

test('an old worker exit is silent while the dashboard is idle',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-worker-exit-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  new FactoryStore(join(state,'factory.sqlite')).close();
  workerLogger(state)('exit',{reason:'process disappeared'});
  const data=new DashboardData(state,context.temporalUi,'',()=>undefined);
  data.observeTemporal=async()=>{};
  const view=await data.refresh();
  assert.deepEqual(view.banners,[]);
  assert.ok(!watchObservation(view).candidates.some(item=>item.event.kind==='banner'));
});

test('only a missing worker during a running goal shows its exit in the worker banner',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-exit-cause-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  workerLogger(state)('exit',{code:37,reason:'crash'});
  assert.match(readLastWorkerExit(workerEvents(state))!,/exited with code 37, cause unknown$/);
  workerLogger(state)('exit',{code:37,reason:'exited with code 37, cause unknown',detail:'fixture\nworker'});
  const running=goalView(goal(),NOW);
  const lastWorkerExit=readLastWorkerExit(workerEvents(state));
  assert.match(lastWorkerExit!,/exited with code 37, cause unknown.*fixture worker$/);
  const up={...context.health,lastWorkerExit};
  assert.deepEqual(dashboardView([running],{...context,health:up}).banners,[]);
  const view=dashboardView([running],{...context,health:{...up,worker:'down'}});
  assert.equal(view.banners.length,1);
  assert.match(view.banners[0]!,/^No Factory worker is running.*crucible run --intake g1/);
  assert.ok(view.banners[0]!.includes(lastWorkerExit!));
  assert.doesNotMatch(view.banners[0]!,/[\r\n]/);
});

test('the worker-down banner closes when the worker is back',async t=>{
  const {hashSuperagentToken,superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-worker-recovered-'));
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),running=goalView(goal(),NOW),name='lookout';
  queue.installSuperagent({name,tool:'codex',credential:name,tokenHash:hashSuperagentToken(name),...superagentDefaults},now);
  const observe=(worker:'up'|'down',offset:number)=>queue.observe(watchObservation(dashboardView([running],{
    ...context,at:new Date(now+offset).toISOString(),health:{temporal:'up',worker}
  })));
  const warning=()=>queue.superagents.snapshot(now+3).events.find(row=>row.event.reason==='The Factory worker is down.');
  observe('down',1);
  assert.equal(warning()?.status,'pending');
  observe('up',2);
  assert.equal(warning()?.status,'handled');
  assert.equal(await queue.wait(name,{timeoutMs:0,actor:{name}}),undefined);
  assert.equal(queue.wakeEventsAfter(0).events.some(event=>event.reason==='The Factory worker is down.'),false);
  observe('down',3);
  assert.equal(warning()?.status,'pending');
});

test('a failed worker restart banner closes on recovery before it can escalate',t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-worker-restart-'));
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),running=goalView(goal(),NOW),name='lookout',pickupMs=10_000;
  queue.installSuperagent({name,tool:'codex',credential:name,tokenHash:'fixture',pickupMs,
    handlingMs:60_000,leaseMs:5_000,listeningMs:12_000},now);
  const observe=(worker:'up'|'down',offset:number,workerRecovery?:string)=>queue.observe(watchObservation(dashboardView([running],{
    ...context,at:new Date(now+offset).toISOString(),health:{temporal:'up',worker,workerRecovery}
  })));
  const events=(offset:number)=>queue.superagents.snapshot(now+offset).events;
  const restart='The Factory worker cannot restart.';
  observe('down',2,'Factory worker restarts are failing. Fixture launch failed.');
  assert.deepEqual(events(2).filter(row=>row.event.kind==='banner').map(row=>[row.event.reason,row.status]).sort(),
    [[restart,'pending']]);
  observe('up',3);
  queue.tickSuperagent(now+pickupMs+3);
  assert.deepEqual(events(pickupMs+3).filter(row=>row.event.kind==='banner').map(row=>[row.event.reason,row.status]).sort(),
    [[restart,'handled']]);
  assert.ok(!queue.wakeEventsAfter(0).events.some(event=>event.kind==='banner'||event.kind==='escalation'));
});

test('a worker that recovers during a Temporal outage closes its banner at pick-up',t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-worker-outage-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();store.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),pickupMs=10_000,running=goalView(goal(),NOW);
  queue.installSuperagent({name:'lookout',tool:'codex',credential:'lookout',tokenHash:'fixture',pickupMs,
    handlingMs:60_000,leaseMs:5_000,listeningMs:12_000},now);
  const observe=(offset:number,health:{temporal:'up'|'down';worker:'up'|'down'})=>{
    const observation=watchObservation(dashboardView([running],{...context,at:new Date(now+offset).toISOString(),health}));
    queue.observe(observation);
    return observation;
  };
  observe(1,{temporal:'up',worker:'down'});
  const warning=()=>queue.superagents.snapshot(now+1).events.find(row=>row.event.reason==='The Factory worker is down.');
  assert.equal(warning()?.status,'pending');
  store.claimRunner();
  assert.equal(observe(2,{temporal:'down',worker:'up'}).reconcile,false);
  queue.tickSuperagent(now+pickupMs+1);
  assert.equal(warning()?.status,'handled');
  assert.ok(!queue.wakeEventsAfter(0).events.some(event=>event.kind==='escalation'));
});

test('a standalone escalation shows why its wake timed out after 300 newer events',async t=>{
  const {superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const {readSuperagentSnapshot}=await import('../src/superagent/watch-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-standalone-wake-'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now(),name='lookout';
  queue.installSuperagent({name,tool:'codex',credential:name,tokenHash:'fixture',...superagentDefaults,
    launcher:{executable:process.execPath,args:[],cwd:state,protocol:true}},now);
  queue.observe({time:new Date(now+1).toISOString(),complete:true,active:[],uncertain:[],candidates:[{
    key:'standalone',event:{kind:'escalation',project:null,goal:null,ticket:null,reason:'A standalone warning.'}
  }]});
  const [original]=queue.superagents.snapshot(now+1).events;
  assert.equal(original?.event.relatedEvent,undefined);
  const admission=queue.reserveSuperagentWake(name,{pid:process.pid,identity:processIdentity(process.pid)!},now+2);
  assert.ok(admission);
  assert.equal(admission.run.event,original?.event.id);
  assert.ok(queue.startSuperagentWake(admission.run,process.pid,processIdentity(process.pid)!));
  queue.finishSuperagentWake(admission.run,'timed-out',admission.run.deadline);
  const snapshot=queue.superagents.snapshot(admission.run.deadline);
  const reason='The superagent exceeded its maximum run duration and was stopped.';
  assert.deepEqual(snapshot.events.map(({event})=>[event.id,event.relatedEvent,event.superagent,event.reason]),
    [[original!.event.id,undefined,name,reason]]);
  assert.equal(queue.wakeEventsAfter(0).events[0]?.reason,reason);
  const later=admission.run.deadline+1;
  const observation={time:new Date(later).toISOString(),complete:true,active:[],uncertain:[],
    candidates:Array.from({length:300},(_,index)=>({
      key:'newer-'+index,event:{kind:'progress' as const,project:null,goal:null,ticket:null,reason:'Newer event '+index}
    }))};
  queue.observe(observation);
  const escalation=()=>readSuperagentSnapshot(state,[],later)!.events.find(({event})=>event.id===original!.event.id)?.event;
  assert.equal(escalation()?.reason,reason);
  queue.removeSuperagent(name);
  queue.observe(observation);
  assert.equal(escalation()?.reason,reason,'the owner can still see the escalation after the listener is removed');
});

test('a clean worker exit is never a failure explanation during recovery',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-clean-exit-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  new FactoryStore(join(state,'factory.sqlite')).close();
  const data=new DashboardData(state,context.temporalUi,'',()=>undefined);
  data.observeTemporal=async()=>{};
  const supervisor=new WorkerSupervisor();
  supervisor.update=()=> 'Automatically restarting the Factory worker.';
  const log=workerLogger(state);
  log('exit',{code:1,reason:'crash'});
  for(const reason of ['requested stop','activation']){
    log('exit',{code:0,reason});
    assert.deepEqual((await data.refresh(supervisor)).banners,[
      'No Factory worker is running for this state. Automatically restarting the Factory worker.'
    ],reason);
  }
});

test('a native worker crash remains visible after a stop request',async t=>{
  if(process.platform!=='win32')return t.skip('Windows native exit status');
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-crash-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  new FactoryStore(join(state,'factory.sqlite')).close();
  const data=new DashboardData(state,context.temporalUi,'',()=>undefined);
  data.observeTemporal=async()=>{};
  const supervisor=new WorkerSupervisor();
  supervisor.update=()=> 'Automatically restarting the Factory worker.';
  const pid=42,identity='123',terminal='fixture',code=0xc0000005;
  const log=workerLogger(state);
  log('stop-request',{pid,identity,reason:'requested stop',detail:'Stop requested by fixture'});
  log('exit-report',{pid,identity,terminal,code:0,reason:'requested stop',stopRequested:true});
  await recordSupervisedWorkerExit(state,terminal,pid,identity,code,undefined,'',10);
  const exit=workerEvents(state).at(-1)!;
  assert.equal(exit.reason,'crash');
  assert.equal(exit.stopRequested,true);
  assert.equal(exit.detail,undefined);
  assert.match((await data.refresh(supervisor)).banners.join(),/\(code 3221225477\): crash/);
});

test('a paused goal shows automatic worker recovery, its failure reason and the last exit',()=>{
  const paused = goalView(goal({paused:'user'}),NOW);
  const health = {temporal:'up' as const,worker:'down' as const,lastWorkerExit:'Last Factory worker exit at 2026-12-01T05:31:00Z (code 1): crash'};
  const view = (workerRecovery:string)=>dashboardView([paused],{...context,health:{...health,workerRecovery}});
  const restarting=view('Automatically restarting the Factory worker.').banners;
  assert.equal(restarting.length,1);
  assert.match(restarting[0]!,/Automatically restarting.*Last Factory worker exit.*crash/);
  const failing=view('Factory worker restarts are failing. Herdr refused launch.');
  assert.match(failing.banners[0]!,/restarts are failing.*Herdr refused launch/);
  assert.ok(watchObservation(failing).candidates.some(item=>item.key.startsWith('banner:worker-recovery:')));
  assert.match(view('Factory worker was stopped on request. To start it, run crucible run --intake g1.').banners.join(),
    /stopped on request.*crucible run --intake g1/);
});

test('ticket tiles show worker recovery that requires the owner',()=>{
  const running = outcome({key:'running',started:true});
  const paused = outcome({key:'paused',started:true,paused:true});
  const dependent = outcome({key:'dependent',started:false,dependencies:['running']});
  const downstream = outcome({key:'downstream',started:false,dependencies:['dependent']});
  const scheduled = outcome({key:'scheduled',started:false,queued:'machine limit'});
  const resumed = outcome({key:'resumed',events:[event('Working',5)],dependencies:['delivered']});
  const delivered = outcome({key:'delivered',receipt:{status:'Delivered'},deliveryMatch:'exact'});
  const inputs = goal({outcomes:[running,paused,dependent,downstream,scheduled,resumed,delivered]});
  const buckets = (facts:GoalFacts) => Object.fromEntries(dashboardTickets(dashboardView([goalView(facts,NOW)],context))
    .map(({outcome,bucket})=>[outcome.key,bucket]));
  const expected = {running:'running',paused:'queued',dependent:'queued',downstream:'queued',
    scheduled:'queued',resumed:'running',delivered:'delivered'};
  assert.deepEqual(buckets(inputs),expected);
  const workerRecovery = {reason:'The retained project route is unavailable.',command:'crucible run --intake g1'};
  for (const paused of [undefined,'pausing','user','paused'] as const) {
    assert.deepEqual(buckets({...inputs,paused,workerRecovery}),
      {...expected,running:'needs',paused:'needs',resumed:'needs'},`goal pause: ${paused}`);
  }
});

test('a deleted repository cannot prevent dashboard recovery of another running goal',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-recovery-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const data=new DashboardData(state,'http://localhost:8233/');
  data.observeTemporal=async()=>{};
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try {
    const intake=async(id:string)=>{
      const repo=join(state,id);mkdirSync(repo);
      await new GitDelivery().command(repo,'init','-b','main');
      store.registerProject({id,repo,target:'main',checks:[]});
      assert.deepEqual(store.fenceDrainedRepository(repo,id),[]);
      assert.deepEqual(store.selectTemporalRoute(repo,id),[]);
      const created=store.createIntake(id,id);
      return store.updateIntake(created.id,created.revision,{temporalAdmission:{
        revision:0,namespace:'default',taskQueue:'fixture',fingerprint:id,workflowId:id,runId:id,routeAttempt:id}});
    };
    const running=await intake('running'),finished=await intake('finished'),broken=await intake('broken');
    rmSync(join(state,'finished'),{recursive:true,force:true});
    rmSync(join(state,'broken'),{recursive:true,force:true});
    data.health={value:{runs:new Set(['running','broken'])},unavailable:true};
    const supervisor=new WorkerSupervisor();
    supervisor.update=(_state,_store,id)=>{
      assert.equal(id,running.id);
      return 'Automatically restarting the Factory worker.';
    };
    const view=await data.refresh(supervisor);
    assert.match(view.banners.join(),/Automatically restarting/);
    const needsRecovery=view.needsYou.find(item=>item.id===broken.id);
    assert.ok(needsRecovery, 'the running goal with an unavailable route remains visible');
    assert.match(needsRecovery.reason??'', /route.*unavailable/i);
    assert.ok(needsRecovery.next?.includes(`crucible run --intake ${broken.id} --state "${state}"`));
    assert.equal(view.running.find(item=>item.id===broken.id)?.state, 'waiting');
    const releaseWorker=store.claimRunner({address:'127.0.0.1:1',namespace:'default',taskQueue:'fixture',identity:'test'},
      workerInstallation,{state});
    try {
      assert.equal((await data.refresh(supervisor)).needsYou.find(item=>item.id===broken.id)?.next,needsRecovery.next);
    } finally {releaseWorker();}
    const log=readFileSync(join(state,'worker.log'),'utf8');
    assert.match(log,new RegExp(broken.id));
    assert.doesNotMatch(log,new RegExp(finished.id));
  } finally {store.close();}
});

test('missing, unreadable, malformed and oversized worker logs leave snapshots and goal detection available',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-worker-log-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject({id:'p',repo:state,target:'main',checks:[]});
  store.createIntake('p','Wait for the owner');
  store.close();
  const data=new DashboardData(state,'http://localhost:8233/');
  data.observeTemporal=async()=>{};
  data.goalFacts=async()=>goal({openPlanningQuestion:'Which format?',turns:[{end:new Date().toISOString()}]});
  const log=join(state,'worker.log');
  const results=[];
  for(const kind of ['unreadable','missing','malformed','oversized']) {
    rmSync(log,{recursive:true,force:true});
    if(kind==='unreadable')mkdirSync(log);
    if(kind==='malformed')writeFileSync(log,'{unparseable}\n{"at":"today","event":"exit","reason":{"toString":1}}\n');
    if(kind==='oversized'){writeFileSync(log,'');truncateSync(log,8*1024*1024);}
    const view=await data.refresh(new WorkerSupervisor());
    results.push([kind,view.banners.filter(line=>/worker log unavailable/i.test(line)).length,
      watchObservation(view).candidates.some(item=>item.event.kind==='needs-owner')]);
  }
  assert.deepEqual(results,['unreadable','missing','malformed','oversized'].map(kind=>[kind,1,true]));
});

test('unreadable release history and a supervision error leave watcher detection available',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-unreadable-release-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject({id:'p',repo:state,target:'main',checks:[]});
  store.createIntake('p','Wait for the owner');
  store.close();
  mkdirSync(join(state,'releases.json'));
  const data=new DashboardData(state,'http://localhost:8233/');
  data.observeTemporal=async()=>{};
  data.goalFacts=async()=>goal({openPlanningQuestion:'Which format?',turns:[{end:new Date().toISOString()}]});
  const supervisor=new WorkerSupervisor();
  let observed=0;
  supervisor.update=()=>{
    observed++;
    if(observed===2)throw Error('Supervision could not load its state');
    return 'Automatically restarting the Factory worker.';
  };
  const first=await data.refresh(supervisor);
  const second=await data.refresh(supervisor);
  assert.match(first.banners.join(),/Automatically restarting/);
  for(const view of [first,second]){
    assert.equal(view.release,null);
    assert.ok(watchObservation(view).candidates.some(item=>item.event.kind==='needs-owner'));
  }
  assert.equal(observed,2);
});

test('a fresh dashboard observes its installation Temporal runtime before any goals are recorded',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-runtime-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  new FactoryStore(join(state,'factory.sqlite')).close();
  const address='127.0.0.1:17333',namespace='separate';
  const oldAddress=process.env.HERDR_TEMPORAL_ADDRESS,oldNamespace=process.env.HERDR_TEMPORAL_NAMESPACE;
  const restore=(name:string,value:string|undefined)=>{
    if(value===undefined)delete process.env[name];
    else process.env[name]=value;
  };
  process.env.HERDR_TEMPORAL_ADDRESS=address;
  process.env.HERDR_TEMPORAL_NAMESPACE=namespace;
  try{
    const data=new DashboardData(state,'http://localhost:18333/');
    let seen:unknown;
    data.observeTemporal=async bindings=>{seen=bindings;};
    await data.refresh();
    assert.deepEqual(seen,[{address,namespace,taskQueue:''}]);
  }finally{
    restore('HERDR_TEMPORAL_ADDRESS',oldAddress);
    restore('HERDR_TEMPORAL_NAMESPACE',oldNamespace);
  }
});

for(const [failure,sibling] of [
  [new Error('Child progress query failed'),false],
  [new QueryNotRegisteredError('workflowReports is not registered',3),false],
  [new QueryNotRegisteredError('workflowReports is not registered',3),true],
] as const)
test(sibling?'parent holds wake each ticket owner once through a child query failure and recovery':
  `a blocked ticket retains progress and wakes its owner once after ${failure.name}`,async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-blocked-progress-'));
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const store=new FactoryStore(join(state,'factory.sqlite'));
  let id:string;
  try{
    await new GitDelivery().command(state,'init','-b','main');
    store.registerProject({id:'p',repo:state,target:'main',checks:[]});
    store.fenceDrainedRepository(state,'fixture');
    store.selectTemporalRoute(state,'fixture');
    const draft=store.createIntake('p','Export reports',{brief:{outcome:'Export reports',acceptance:['fixture'],dependencies:[]}});
    id=draft.id;
    store.updateIntake(id,draft.revision,{pending:false,temporalAdmission:{
      address:'127.0.0.1:31001',workflowId:'goal',runId:'run',taskQueue:'fixture',fingerprint:'fixture',
      namespace:'default',revision:0,routeAttempt:'fixture',workflowType:'goalWorkflow',
    }});
    store.claimTicket({intake:id,outcome:'outcome',title:'Export reports',
      ticket:{tracker:'github',id:'8',url:'https://github.com/acme/widgets/issues/8'}});
    if(sibling)store.claimTicket({intake:id,outcome:'sibling',title:'Check report totals',
      ticket:{tracker:'github',id:'9',url:'https://github.com/acme/widgets/issues/9'}});
  }finally{store.close();}
  const endpointFixture=`
    let ended=false, recovered=false, error;
    export const state={end:()=>{ended=true;},fail:failure=>{error=failure;},
      recover:()=>{error=undefined;recovered=true;}};
    export const Connection={lazy:()=>({close:async()=>{},ensureConnected:async()=>{},
      withDeadline:async(_deadline,read)=>read()})};
    const sibling=${sibling};
    const receipts=sibling?[]:[{key:'outcome',workflowId:'goal/outcome',status:'Blocked',reason:'The check failed.'}];
    const executions=sibling?[{key:'outcome',workflowId:'goal/outcome'},{key:'sibling',workflowId:'goal/sibling'}]:receipts;
    const hold={kind:'decision',id:'H9',reason:'Confirm whether to continue this ticket.',
      ask:{question:'Continue the ticket?',suggestions:[]}};
    const newHold={...hold,id:'H10'};
    export class Client {
      constructor({namespace}){this.workflow={
        options:{namespace},
        async *list(){if(!ended)yield {runId:'run'};},
        getHandle(workflowId){
          const child=workflowId!=='goal';
          return {
            describe:async()=>({workflowId,runId:workflowId==='goal/sibling'?'sibling':child?(recovered?'retried-child':'child'):'run',taskQueue:'fixture',
              type:child?'invocationProof':'goalWorkflow',memo:{assignmentFingerprint:'fixture'},raw:{},
              status:{name:!child&&ended?'COMPLETED':'RUNNING'}, startTime:new Date(Date.now()-1000),
              ...(child?{parentExecution:{workflowId:'goal',runId:'run'}}:ended?{closeTime:new Date()}:{}),
            }),
            result:async()=>receipts,
            query:async name=>{
              if(child&&name==='workflowReports'){
                if(error&&workflowId==='goal/outcome')throw error;
                const events=[{stage:'Working',directory:'developer',at:'2026-01-15T12:00:00Z'}];
                const needs=sibling?(workflowId==='goal/outcome'?(recovered?newHold:{...hold,id:'H8'}):
                  recovered?hold:undefined):undefined;
                return {events,needs,revision:0,paused:false};
              }
              if(name==='outcomeReceipts')return receipts;
              if(name==='outcomeExecutions')return executions;
              if(name==='controlState')return {phase:'Running',...(sibling&&error?{ticketHolds:{outcome:newHold,sibling:hold}}:{})};
              if(name==='activeWorkerViews')return {children:[]};
              throw Error('Unexpected query '+name);
            },
          };
        },
      };}
    }
  `;
  const fixtureUrl='data:text/javascript,'+encodeURIComponent(endpointFixture+'\n// '+failure.name);
  const readerSuffix='?blocked-progress-'+failure.name+(sibling?'-sibling':'');
  const hooks=registerHooks({resolve(specifier,context,next){
    if(specifier.endsWith('/temporal-assignment-status.ts')&&context.parentURL?.endsWith('/src/dashboard/dashboard-data.ts')){
      const original=next(specifier,context);
      return {...original,url:original.url+readerSuffix};
    }
    if(specifier==='@temporalio/client'&&(context.parentURL?.endsWith('/src/work/temporal-assignment-status.ts'+readerSuffix)||
      context.parentURL?.endsWith('/src/dashboard/dashboard-data.ts'))){
      const source='export * from '+JSON.stringify(next(specifier,context).url)+';export {Client,Connection} from '+JSON.stringify(fixtureUrl);
      return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
    }
    return next(specifier,context);
  }});
  t.after(()=>hooks.deregister());
  const {state:fixture}=await import(fixtureUrl) as {state:{end:()=>void;fail:(failure:Error)=>void;recover:()=>void}};
  const data=new DashboardData(state,context.temporalUi,'',()=>undefined);
  queue.observe(watchObservation(dashboardView([],{...context,at:new Date().toISOString()})));
  const observe=async()=>{
    const observation=watchObservation(await data.refresh());
    queue.observe(observation);
    return observation;
  };
  const holds=(observation:Awaited<ReturnType<typeof observe>>)=>observation.candidates
    .filter(row=>row.event.goal===id&&row.event.kind==='needs-owner').map(row=>[row.event.ticket,row.hold]);
  const wakes=()=>queue.wakeEventsAfter(0).events.filter(row=>row.kind==='needs-owner'&&row.ownerWake).map(row=>{
    const {event,hold}=queue.superagents.event(row.id);
    return [event.ticket,hold];
  });
  if(sibling){
    assert.deepEqual(holds(await observe()),[['#8','H8']]);
    assert.deepEqual(wakes(),[['#8','H8']]);
  }else await data.refresh();
  const failedProgress=()=>data.reports.get('run')?.value?.progress?.find(item=>item.key==='outcome');
  const progress=failedProgress();
  assert.equal(progress?.events[0]?.stage,'Working');
  fixture.fail(failure);
  const first=await observe();
  assert.deepEqual(failedProgress(),progress);
  assert.deepEqual(first.uncertainOutcomes?.[id],['outcome']);
  if(sibling){
    const expected=[['#8','H10'],['#9','H9']];
    const expectedWakes=[['#8','H8'],...expected];
    assert.deepEqual(wakes(),expectedWakes);
    assert.deepEqual(holds(first),expected);
    assert.deepEqual(holds(await observe()),expected);
    assert.deepEqual(wakes(),expectedWakes);
    fixture.recover();
    const recovered=await observe();
    assert.equal(failedProgress()?.runId,'retried-child');
    assert.equal(recovered.uncertainOutcomes?.[id],undefined);
    assert.deepEqual(holds(recovered),expected);
    assert.deepEqual(wakes(),expectedWakes);
    assert.deepEqual(holds(await observe()),expected);
    assert.deepEqual(wakes(),expectedWakes);
    return;
  }
  await observe();
  fixture.end();
  const last=await observe();
  assert.ok(last.candidates.some(row=>row.event.goal===id&&row.event.kind==='goal-ended'));
  assert.deepEqual(queue.wakeEventsAfter(0).events.filter(row=>row.kind==='needs-owner'||row.kind==='goal-ended')
    .map(row=>[row.kind,row.reason]),[['needs-owner','A ticket is blocked.'],['goal-ended','Goal blocked.']]);
  assert.equal(first.candidates.find(row=>row.event.goal===id&&row.event.kind==='needs-owner')?.event.ticket,'#8');
});

test('one failed Temporal endpoint leaves healthy supervision, reports and watcher holds available',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-endpoints-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const healthy='127.0.0.1:31001',broken='127.0.0.1:31002';
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const [good,bad,expired]=await (async()=>{
    try{
      await new GitDelivery().command(state,'init','-b','main');
      store.registerProject({id:'p',repo:state,target:'main',checks:[]});
      assert.deepEqual(store.fenceDrainedRepository(state,'fixture'),[]);
      assert.deepEqual(store.selectTemporalRoute(state,'fixture'),[]);
      return [[healthy,'good'],[broken,'bad'],[healthy,'expired']].map(([address,id])=>{
        const draft=store.createIntake('p',id!,{brief:{outcome:id!,acceptance:['fixture'],dependencies:[]}});
        return store.updateIntake(draft.id,draft.revision,{temporalAdmission:{
          address,revision:0,namespace:'default',taskQueue:'fixture',fingerprint:id!,workflowId:id!,runId:id!,routeAttempt:'fixture'}});
      });
    }finally{store.close();}
  })();
  const endpointFixture=`export const Connection={lazy:({address})=>({address,close:async()=>{},
    ensureConnected:async()=>{if(address!==${JSON.stringify(healthy)})throw Error('fixture outage');},
    withDeadline:async(_deadline,read)=>read()})};
    export class Client {workflow={async *list(){yield {runId:'good'};}};}`;
  const reportFixture=`export async function inspectTemporalGoalReports(store,id,address){
    const {runId}=store.intake(id).temporalAdmission;
    if(runId==='expired'&&address===${JSON.stringify(healthy)})throw Error('Workflow not found');
    if(runId!=='good'||address!==${JSON.stringify(healthy)})throw Error('wrong report endpoint');
    return {status:'RUNNING',runId,receipts:[],progress:[{key:'outcome',workflowId:'good/outcome',runId:'child',
      revision:0,controlRevision:0,paused:false,events:[],needs:{kind:'decision',reason:'Choose a format',id:'H1'}}]};
  }`;
  const hooks=registerHooks({resolve(specifier,context,next){
    if(context.parentURL?.endsWith('/src/dashboard/dashboard-data.ts')){
      const source=specifier==='@temporalio/client'?endpointFixture:
        specifier.endsWith('/temporal-assignment-status.ts')?reportFixture:undefined;
      if(source){
        if(source===endpointFixture)return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
        return {url:'data:text/javascript,'+encodeURIComponent(
          'export * from '+JSON.stringify(next(specifier,context).url)+';'+source),shortCircuit:true};
      }
    }
    return next(specifier,context);
  }});
  t.after(()=>hooks.deregister());
  const data=new DashboardData(state,'http://localhost:8233/','',()=>undefined);
  const supervisor=new WorkerSupervisor();
  let candidate:string|undefined;
  supervisor.update=(_state,_store,id)=>{candidate=id;return undefined;};
  const view=await data.refresh(supervisor);
  assert.equal(candidate,good!.id);
  assert.ok(view.banners.some(line=>line.startsWith('Temporal is not reachable')));
  const stale=[...view.running,...view.drafts,...view.history,...view.needsYou].find(goal=>goal.id===bad!.id);
  assert.equal(stale?.stale,true);
  assert.equal(view.needsYou.find(goal=>goal.id===good!.id)?.stale,undefined);
  const watched=watchObservation(view);
  assert.ok(watched.candidates.some(item=>item.event.goal===good!.id&&item.hold==='H1'));
  assert.deepEqual(watched.missing,[expired!.id]);
});

for(const kind of ['ticket-satisfaction','integration'] as const)test(`the watcher observes CI on the exact pending ${kind} child`,async t=>{
  const now=Date.UTC(2026,0,15,12);
  const at=new Date(now).toISOString();
  const view=structuredClone(fixtureStates(now).running!);
  const goal=view.running[0]!,outcome=goal.outcomes[0]!;
  const joint=kind==='integration';
  outcome.ticket={label:'#31',title:'Lead ticket',url:'https://example.test/tickets/31'};
  const partner={...outcome,key:'partner',ticket:{label:'#32',title:'Partner ticket',url:'https://example.test/tickets/32'}};
  if(joint)goal.outcomes.push(partner);
  const state=mkdtempSync(join(tmpdir(),'hf-stall-child-'));
  const {repo}=fixtureGit(state);
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const candidate='a'.repeat(40);
  const ciCheck={kind:'ci',name:'remote',provider:'github-actions',branchPrefix:'factory-ci',workflow:'check.yml',timeoutMs:25*60_000,
    export:{repository:'example/public-ci',base:'main',author:'CI <ci@example.test>'}} as const;
  const project={id:'p',repo,target:'main',checks:[],ciChecks:[ciCheck]};
  const status={name:'RUNNING'};
  const workflowId='goal/'+kind+'/'+(joint?randomUUID():outcome.key);
  const memberStep={workflowId,keys:[outcome.key,partner.key],state:'integrating',directory:'shared',files:[],startedAt:at};
  // The partner can report the shared binding even when the lead's read is unavailable.
  const members=joint?[partner,outcome].map(({key})=>({key,workflowId:'goal/outcome/'+key})):[];
  const event={sequence:1,revision:0,stage:'Waiting for CI',invocation:randomUUID(),directory:'unpublished',candidate,base:candidate,at,ci:{name:ciCheck.name}};
  const source=`
    let childRun='child', pending=true, leadAvailable=true;
    export const changeRun=run=>{childRun=run;};
    export const leaveStep=()=>{pending=false;};
    export const setLeadAvailable=available=>{leadAvailable=available;};
    export const Connection={lazy:()=>({ensureConnected:async()=>{},withDeadline:async(_deadline,read)=>read(),close:async()=>{}})};
    export class Client {
      constructor({namespace}){this.workflow={options:{namespace},getHandle(workflowId,runId){
        if(workflowId==='goal')return {
          describe:async()=>({workflowId,runId:'parent',status:${JSON.stringify(status)},type:'invocationProof',taskQueue:'fixture',
            startTime:new Date(${JSON.stringify(at)}),memo:{assignmentFingerprint:'fingerprint'},
            raw:{pendingChildren:pending?[{workflowId:${JSON.stringify(workflowId)},runId:'child'}]:[]}}),
          query:async name=>({outcomeReceipts:[],outcomeExecutions:${JSON.stringify(members)},
            controlState:{phase:'Running',queued:pending?[]:[${JSON.stringify(outcome.key)}]},
            activeWorkerViews:{children:[]}}[name]),
        };
        if(workflowId.startsWith('goal/outcome/'))return {
          describe:async()=>({workflowId,runId:'member',status:${JSON.stringify(status)},type:'invocationProof',taskQueue:'fixture',
            parentExecution:{workflowId:'goal',runId:'parent'},raw:{}}),
          query:async()=>{
            if(!leadAvailable&&workflowId===${JSON.stringify('goal/outcome/'+outcome.key)})throw Error('Lead read unavailable');
            return {revision:0,controlRevision:0,paused:false,events:[],ticketIntegration:${JSON.stringify(memberStep)}};
          },
        };
        if(workflowId!==${JSON.stringify(workflowId)}||runId!=='child')throw Error('Incorrect pending child binding');
        return {describe:async()=>({workflowId,runId:childRun,status:${JSON.stringify(status)},type:'invocationProof',taskQueue:'fixture',
          parentExecution:{workflowId:'goal',runId:'parent'},raw:{}}),
          query:async()=>({revision:0,controlRevision:0,paused:false,events:[${JSON.stringify(event)}]})};
      }};
    }}`;
  let mockUrl='';
  const moduleUrl=new URL('../src/work/temporal-assignment-status.ts?stall-'+kind,import.meta.url).href;
  const hooks=registerHooks({resolve(specifier,context,next){
    if(context.parentURL===moduleUrl&&specifier==='@temporalio/client'){
      mockUrl='data:text/javascript,'+encodeURIComponent('export * from '+JSON.stringify(next(specifier,context).url)+';'+source);
      return {url:mockUrl,shortCircuit:true};
    }
    return next(specifier,context);
  }});
  t.after(()=>hooks.deregister());
  const {inspectTemporalGoalReports}=await import(moduleUrl) as typeof import('../src/work/temporal-assignment-status.ts');
  const retained={runId:'parent',workflowId:'goal',namespace:'default',taskQueue:'fixture',fingerprint:'fingerprint',routeAttempt:'fixture'};
  let storeOpen=true;
  const store={
    intake:()=>{assert.ok(storeOpen,'report read used the store after refresh closed it');return {temporalAdmission:retained};},
    temporalRouteForIntake:()=>{assert.ok(storeOpen,'report read used the store after refresh closed it');return {attempt:'fixture'};},
  } as unknown as FactoryStore;
  const inspect=()=>{
    storeOpen=true;
    const report=inspectTemporalGoalReports(store,goal.id,'127.0.0.1:1234','dashboard');
    storeOpen=false;
    return report;
  };
  let providerActive=true;
  const branch='factory-ci/'+event.invocation;
  const fetcher:typeof fetch=async input=>{
    const url=new URL(String(input));
    assert.equal(url.pathname,'/repos/example/public-ci/actions/workflows/check.yml/runs');
    assert.equal(url.searchParams.get('branch'),branch);
    const workflow_runs=providerActive?[{id:10,run_attempt:1,event:'push',status:'queued',head_branch:branch,head_sha:'b'.repeat(40)}]:[];
    return Response.json({total_count:workflow_runs.length,workflow_runs});
  };
  const poll=async(minutes:number)=>{
    const report=await inspect();
    const time=now+minutes*60_000;
    const sample=await collectStalls(goal,report,project,{state:join(state,'factory.sqlite'),now:time,directory:()=>undefined,fetcher});
    const snapshot={...view,at:new Date(time).toISOString()};
    queue.observe(watchObservation(snapshot,undefined,sample?new Map([[goal.id,sample]]):undefined));
    return queue.openStalls().map(({event})=>event);
  };
  assert.deepEqual((await inspect()).progress?.map(({workflowId})=>workflowId),joint?members.map(member=>member.workflowId):[workflowId]);
  assert.deepEqual(await poll(21),[]);
  providerActive=false;
  const absent=await poll(22);
  assert.equal(absent.length,1);
  assert.equal(absent[0]?.ticket,'#31');
  assert.deepEqual(absent[0]?.stall,{case:'ci',step:'Waiting for CI',since:at,
    waitsFor:`No provider run for remote for candidate ${candidate}.`});
  const {changeRun,leaveStep,setLeadAvailable}=await import(mockUrl);
  providerActive=true;
  changeRun('superseded');
  assert.deepEqual(await poll(23),absent);
  changeRun('child');
  if(joint)setLeadAvailable(false);
  assert.deepEqual(await poll(24),[]);
  const timedOut=await poll(26);
  assert.equal(timedOut.length,1);
  assert.equal(timedOut[0]?.ticket,'#31');
  assert.match(timedOut[0]?.stall?.waitsFor??'',/exceeded its timeout/);
  assert.notEqual(timedOut[0]?.id,absent[0]?.id);
  if(joint)setLeadAvailable(true);
  leaveStep();
  assert.deepEqual(await poll(28),[]);
});

test('a goal whose own workflow fails is told by a dashboard that never read it, and a planning turn too, without an answer nothing closes (#1171)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-failing-goal-'));
  const {repo}=fixtureGit(state);
  const binding=(id:string)=>({revision:0,namespace:'default',taskQueue:'fixture',fingerprint:id,workflowId:id,runId:id,routeAttempt:'fixture'});
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[]});
  const planning=store.createIntake('p','Planning'),id=randomUUID();
  store.updateIntake(planning.id,planning.revision,{pending:true,temporalTurn:binding('plan'),
    temporalTurnInvocation:{id,directory:join(state,'invocations',id),cwd:repo,executable:process.execPath,args:[]}});
  const goal=store.createIntake('p','Admitted',{brief:{outcome:'Work',acceptance:['fixture'],dependencies:[]}});
  store.updateIntake(goal.id,goal.revision,{temporalAdmission:binding('goal')});
  store.close();
  t.mock.method(FactoryStore.prototype,'runnerOwner',()=>({pid:process.pid,identity:'fixture'}));
  t.mock.method(FactoryStore.prototype,'runnerIsAlive',()=>true);
  const data=new DashboardData(state,'http://localhost:8233/','',()=>undefined);
  t.after(()=>data.close());
  data.observeTemporal=async()=>{data.health={value:{runs:new Set(['plan','goal'])}};};
  const fixture='data:text/javascript,'+encodeURIComponent(`export const answers={down:false};
    export const workerIntakeCandidates=()=>[];
    export async function inspectTemporalGoalReports(){throw Error('Workflow task failed');}
    export async function inspectFailingSteps({runId}){
      if(answers.down)throw Error('No answer');
      return [{id:runId+'/workflow',step:'Crucible\\'s own workflow',since:new Date().toISOString(),kind:'failing',attempts:6}];
    }`);
  const hooks=registerHooks({resolve(specifier,context,next){
    if(context.parentURL?.endsWith('/src/dashboard/dashboard-data.ts')&&specifier.endsWith('/temporal-assignment-status.ts'))
      return {url:fixture,shortCircuit:true};
    return next(specifier,context);
  }});
  t.after(()=>hooks.deregister());
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>queue.close());
  // Last, because an open database blocks the removal on Windows.
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const poll=async()=>{
    queue.observe(watchObservation(await data.refresh(undefined,undefined,{watchStalls:true,mode:'both'}),undefined,data.stallObservations));
    return queue.openStalls().map(({event})=>event);
  };
  const told=await poll();
  assert.deepEqual(told.map(event=>event.goal).sort(),[goal.id,planning.id].sort());
  const {answers}=await import(fixture);
  answers.down=true;
  assert.deepEqual((await poll()).map(event=>event.id),told.map(event=>event.id),'without an answer both stay open');
  answers.down=false;
  assert.deepEqual((await poll()).map(event=>event.id),told.map(event=>event.id),'and are not told twice');
});

test('the watcher reads planning artifacts and a late goal report on the next refresh',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-stall-readback-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const {repo}=fixtureGit(state);
  const binding=(id:string)=>({revision:0,namespace:'default',taskQueue:'fixture',fingerprint:id,
    workflowId:id,runId:id,routeAttempt:'fixture'});
  const id=randomUUID(),directory=join(state,'invocations',id);
  const old=new Date(Date.now()-60*60_000).toISOString();
  const worker={id,directory,cwd:repo,executable:process.execPath,args:[]};
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[]});
  const planning=store.createIntake('p','Planning');
  store.updateIntake(planning.id,planning.revision,{pending:true,temporalTurn:binding('plan'),temporalTurnInvocation:worker});
  const goal=store.createIntake('p','Admitted',{brief:{outcome:'Work',acceptance:['fixture'],dependencies:[]}});
  store.updateIntake(goal.id,goal.revision,{temporalAdmission:binding('goal')});
  store.close();
  const data=new DashboardData(state,'http://localhost:8233/','',()=>undefined);
  t.after(()=>data.close());
  const goalWorker={id:randomUUID(),directory:join(data.artifactRoot(goal.id),'worker')};
  for(const entry of [worker,goalWorker]){
    mkdirSync(entry.directory,{recursive:true});
    writeFileSync(join(entry.directory,'child.json'),JSON.stringify({id:entry.id,startedAt:old}));
  }
  data.observeTemporal=async()=>{data.health={value:{runs:new Set(['plan','goal'])}};};
  const report:TemporalReportSnapshot={runId:'goal',status:'RUNNING',receipts:[],invocations:[goalWorker],progress:[]};
  const source=`let complete;
    export const release=()=>complete();
    export async function inspectTemporalGoalReports(store,id){
      if(complete)throw Error('Later read unavailable');
      store.intake(id);
      await new Promise(resolve=>{complete=resolve;});
      return ${JSON.stringify(report)};
    }`;
  const fixture='data:text/javascript,'+encodeURIComponent(source);
  const hooks=registerHooks({resolve(specifier,context,next){
    if(context.parentURL?.endsWith('/src/dashboard/dashboard-data.ts')&&specifier.endsWith('/temporal-assignment-status.ts'))
      return {url:fixture,shortCircuit:true};
    return next(specifier,context);
  }});
  t.after(()=>hooks.deregister());
  const timeout=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn:()=>void,ms:number)=>timeout(fn,ms===4000?0:ms));
  const refresh=async()=>watchObservation(await data.refresh(undefined,undefined,{watchStalls:true,mode:'both'}),undefined,data.stallObservations)
    .candidates.filter(candidate=>candidate.event.kind==='stalled').map(candidate=>candidate.event.goal);
  const before=await refresh();
  const {release}=await import(fixture);
  release();
  await Promise.resolve();
  const after=await refresh();
  await t.test('planning uses its retained invocation directory',()=>assert.ok(before.includes(planning.id)));
  await t.test('a report completing after refresh still reaches the watcher',()=>assert.ok(after.includes(goal.id)));
});

test('dashboard reuses decoded intakes only while their complete SQLite documents match',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-dashboard-intake-reuse-'));
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  store.registerProject({id:'p',repo:root,target:'main',checks:[]});
  const first=store.createIntake('p','first'),second=store.createIntake('p','second');
  const cache=new Map<string,typeof first>();
  const [a,b]=store.intakes(undefined,cache);
  assert.equal(cache.size,2);
  assert.equal(store.intakes('p',cache)[0],a);
  store.updateIntake(second.id,second.revision,{notes:'changed'});
  const [same,changed]=store.intakes(undefined,cache);
  assert.equal(same,a);
  assert.notEqual(changed,b);
  assert.equal(changed?.notes,'changed');
  assert.equal(cache.size,2);
  assert.notEqual(store.intake(first.id),a,'uncached reads stay independent');
});

test('unchanged watcher endings do not rescan the intake database for every goal',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-endings-'));
  new FactoryStore(join(state,'factory.sqlite')).close();
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const time=new Date().toISOString();
  const candidates:WatchCandidate[]=Array.from({length:8},(_,i)=>({
    key:'end-'+i,stable:true,history:true,occurredAt:time,
    event:{kind:'goal-ended',project:'p',goal:'g-'+i,ticket:null,state:'completed',reason:'Goal run completed.'},
  }));
  const tick=()=>queue.observe({time,complete:true,active:[],uncertain:[],candidates});
  tick();
  const prepare=t.mock.method(DatabaseSync.prototype,'prepare');
  tick();
  tick();
  const scans=()=>prepare.mock.calls.filter(call=>call.arguments[0].includes('FROM intakes')).length;
  assert.equal(scans(),0);
  Object.assign(candidates[0]!.event,{state:'delivered',reason:'Goal delivered.'});
  tick();
  assert.equal(scans(),1,'redact only the changed ending');
  using db=new DatabaseSync(join(state,'watcher','queue.sqlite'),{readOnly:true});
  const rows=db.prepare("SELECT body FROM watch_events WHERE kind='goal-ended' ORDER BY seq").all();
  assert.equal(rows.length,candidates.length);
  const changed=JSON.parse(String(rows[0]!.body));
  assert.equal(changed.state,'delivered');
  assert.equal(changed.reason,'Goal delivered.');
});

test('dashboard profiler measures an isolated state copy without changing the source',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-dashboard-profile-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const state=join(root,'source'),profiles=join(root,'profiles');
  mkdirSync(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:root,target:'main',checks:[]});
    store.createIntake('p','Private draft');
  }finally{store.close();}
  const contents=()=>readdirSync(state,{recursive:true,encoding:'utf8'}).sort().map(name=>{
    const file=join(state,name);
    return [name,fs.statSync(file).isFile()?readFileSync(file):null];
  });
  const before=contents();
  for(const mode of ['idle','client']){
    const result=spawnSync(process.execPath,['scripts/profile-dashboard.mjs',mode,'--profile','--state='+state,profiles,'1500'],
      {encoding:'utf8',timeout:35_000,windowsHide:true});
    assert.ifError(result.error);
    assert.equal(result.status,0,result.stderr);
    const report=JSON.parse(result.stdout);
    assert.equal(report.mode,mode);
    assert.ok(report.peakAtMs>0&&report.peakAtMs<=report.elapsed);
    assert.deepEqual(report.nodeOptions,['--single-threaded-gc','--optimize-for-size','--no-memory-reducer']);
    assert.equal(JSON.parse(readFileSync('package.json','utf8')).scripts.dashboard,
      ['node',...report.nodeOptions,'src/dashboard.ts'].join(' '));
    assert.equal(report.fixture.intakes,1);
    assert.equal(report.fixture.projectCount,1);
    assert.equal(report.polls>0,mode==='client');
    assert.ok(report.profiled>0);
    assert.ok(existsSync(report.profilePath));
    assert.equal(report.pass,undefined);
    for(const key of ['assembly','sqlite','temporal','tracker','serialization','watcher','fileWatching'])
      assert.ok(Number.isFinite(report.inclusiveMs[key]),key);
    assert.deepEqual(contents(),before);
  }
});

test('dashboard polling reuses history and snapshots while the watcher observes without a client',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-refresh-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const {repo}=fixtureGit(state);
  const tracker=fakeTrackerTools(state),issues=join(state,'open-issues.json');
  writeFileSync(issues,JSON.stringify([{title:'Queued issue',html_url:'https://github.com/acme/widgets/issues/7'}]));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[],tracker:{type:'github',repo:'acme/widgets'}});
  const history=store.createIntake('p','Retained history',{brief:{outcome:'Retained history',acceptance:['Done'],dependencies:[]}});
  const request=store.createIntake('p','Planning request');
  store.close();
  const preload=join(state,'refresh.mjs');
  writeFileSync(preload,`import {DashboardData} from ${JSON.stringify(new URL('../src/dashboard/dashboard-data.ts',import.meta.url).href)};
    import {WatchQueue} from ${JSON.stringify(new URL('../src/superagent/watch-queue.ts',import.meta.url).href)};
    let historyReads=0,observations=0,details=0,serializations=0,offset=0,fail=false,active=[];
    const now=Date.now;
    Date.now=()=>now()+offset;
    const stringify=JSON.stringify;
    JSON.stringify=(value,...args)=>{
      if(value?.state===${JSON.stringify(state)}&&Array.isArray(value.history))serializations++;
      return stringify(value,...args);
    };
    DashboardData.prototype.observeTemporal=async function(){this.health={value:{runs:new Set()}};};
    const facts=DashboardData.prototype.goalFacts;
    DashboardData.prototype.goalFacts=function(store,intake,...args){
      if(intake.id===${JSON.stringify(history.id)})historyReads++;
      return facts.call(this,store,intake,...args);
    };
    const refresh=DashboardData.prototype.refresh;
    DashboardData.prototype.refresh=async function(...args){
      if(args[2]?.mode!=='observe')details++;
      if(fail)throw Error('Fixture refresh failure');
      return refresh.apply(this,args);
    };
    const observe=WatchQueue.prototype.observe;
    WatchQueue.prototype.observe=function(observation){
      observe.call(this,observation);
      observations++;
      active=observation.active;
    };
    const interval=globalThis.setInterval;
    globalThis.setInterval=(callback,ms,...args)=>{
      if(ms!==3000)return interval(callback,ms,...args);
      process.on('message',async message=>{
        offset=message.offset??offset;
        fail=message.fail??false;
        if(!message.clockOnly)await callback(...args);
        process.send({historyReads,observations,details,serializations,active});
      });
      return interval(()=>{},60000);
    };`);
  const entry=fileURLToPath(new URL('../src/dashboard.ts',import.meta.url));
  const child=spawn(process.execPath,['--no-warnings','--import',pathToFileURL(preload).href,entry,'--state',state,'--port','0'],
    {env:{...tracker.env,FAKE_GH_OPEN_ISSUES_FILE:issues,LOCALAPPDATA:state,CRUCIBLE_CONFIG:join(state,'config.json'),
      HERDR_FACTORY_DASHBOARD:'off',HF_DASHBOARD_PREVIEW:'0'},
      windowsHide:true,stdio:['ignore','pipe','inherit','ipc']});
  const exited=once(child,'close');
  const command=async(message:object={})=>{
    const reply=once(child,'message',{signal:AbortSignal.timeout(10_000)});
    child.send(message);
    const [stats]=await reply;
    return stats as {historyReads:number;observations:number;details:number;serializations:number;active:string[]};
  };
  const change=(title:string)=>{
    const changed=new FactoryStore(join(state,'factory.sqlite'));
    try{
      const current=changed.intake(request.id);
      changed.updateIntake(current.id,current.revision,{brief:{outcome:title,acceptance:['Done'],dependencies:[]},pending:true});
    }finally{changed.close();}
  };
  try{
    const port=await dashboardFixturePort(child);
    const poll=async()=>{
      const response=await fetch('http://127.0.0.1:'+port+'/api/dashboard',{signal:AbortSignal.timeout(10_000)});
      assert.equal(response.status,200);
      const served=response.headers.get('x-served-at');
      return {...await response.json() as {snapshot:DashboardView;problem?:string;servedAt:string;refreshedAt?:string},served};
    };
    const first=await poll();
    const steady=await command();
    const repeated=await poll();
    await t.test('unchanged history and serialization are reused',()=>{
      assert.equal(steady.historyReads,1);
      assert.equal(steady.serializations,1);
      const {superagent:firstWatcher,...firstView}=first.snapshot;
      const {superagent:laterWatcher,...laterView}=repeated.snapshot;
      assert.deepEqual(laterView,firstView);
      assert.ok(laterWatcher?.detectorHeartbeat&&firstWatcher?.detectorHeartbeat);
      assert.ok(laterWatcher.detectorHeartbeat>=firstWatcher.detectorHeartbeat);
    });
    change('A changed planning input');
    await command({fail:true});
    const failed=await poll();
    await t.test('a refresh failure keeps the last good serialized snapshot',()=>{
      assert.ok(failed.problem);
      assert.deepEqual(failed.snapshot,repeated.snapshot);
      // The old snapshot is served again, but the page measures its reach answer against this response's own time (#928).
      assert.ok(repeated.served&&failed.served&&Date.parse(failed.served)>Date.parse(repeated.served),'each response carries its own time');
      assert.equal((failed.snapshot.superagent as {reachServedAt?:string}|undefined)?.reachServedAt,undefined,'the cached snapshot carries no served time');
    });
    await command({offset:20_000,clockOnly:true});
    const before=await command({offset:20_000});
    const after=await command();
    await t.test('watcher observations continue after detail demand expires',()=>{
      assert.ok(after.observations>before.observations);
      assert.ok(after.active.includes(request.id));
      assert.equal(after.details,steady.details+1);
      assert.equal(after.historyReads,1);
    });
    await t.test('idle ticks do not reopen unchanged history after the reconciliation deadline',async()=>{
      const aged=await command({offset:80_000});
      const later=await command({offset:145_000});
      assert.equal(later.observations,after.observations+2);
      assert.equal(later.details,after.details);
      assert.equal(aged.historyReads,1);
      assert.equal(later.historyReads,1);
      assert.deepEqual(tracker.calls(),[]);
    });
    await t.test('the tracker route keeps the published project scope across watcher-only refreshes',async()=>{
      const read=(id:string)=>fetch('http://127.0.0.1:'+port+'/api/project-tracker?project='+id,{signal:AbortSignal.timeout(10_000)});
      const response=await read('p');
      assert.equal(response.status,200);
      assert.deepEqual((await response.json()).issues.map((issue:{label:string})=>issue.label),['#7']);
      assert.equal((await read('unknown')).status,404);
      assert.deepEqual(tracker.calls().map(({tool,args,stdin})=>[tool,args[1],args[5],stdin]),[
        ['gh','repos/acme/widgets/issues','GET',''],
      ]);
    });
    const returned=await poll();
    await t.test('the first returning poll publishes the pending change',()=>{
      assert.equal(returned.problem,undefined);
      assert.ok(JSON.stringify(returned.snapshot).includes('A changed planning input'));
    });
    change('Planning changed again');
    await command();
    const refreshed=await poll();
    await t.test('the next watcher cycle updates an actively polling client',()=>{
      assert.ok(refreshed.snapshot.running.some(goal=>goal.id===request.id&&goal.title==='Planning changed again'));
    });
    await t.test('freshness advances independently of an unchanged snapshot and stops on failure',async()=>{
      const readTime=(result:Awaited<ReturnType<typeof poll>>)=>result.refreshedAt??result.snapshot.at;
      let current=refreshed;
      for(let offset=150_000;offset<=180_000;offset+=5_000){
        await command({offset});
        current=await poll();
      }
      assert.equal(current.snapshot.at,refreshed.snapshot.at);
      const currentTime=Date.parse(refreshed.snapshot.at)+35_000;
      assert.equal(staleness(readTime(current),currentTime),'');
      await command({offset:215_000,fail:true});
      const failure=await poll();
      assert.equal(readTime(failure),readTime(current));
      assert.match(staleness(readTime(failure),currentTime+35_000),/has not refreshed/);
    });
  }finally{
    // Windows terminates the fixture outright. Elsewhere SIGTERM would let the IPC listener keep it alive.
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    await exited;
  }
});

test('a returning viewer resumes bounded history refresh without dropping visible deliveries',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-history-'));
  const data=new DashboardData(state,'http://localhost:8233/','',()=>undefined);
  t.after(()=>{data.close();rmSync(state,{recursive:true,force:true});});
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const count=16;
  const targets=['https://github.com/acme/history/issues/1','https://github.com/acme/history/issues/2'];
  const records:string[]=[];
  try{
    store.registerProject({id:'p',repo:state,target:'main',checks:[]});
    for(let i=0;i<count;i++){
      const runId='finished-'+i,title='Delivered change '+i;
      const intake=store.createIntake('p',title,{brief:{outcome:title,acceptance:['Done'],dependencies:[]}});
      records.push(intake.id);
      if(i<3)store.claimTicket({intake:intake.id,outcome:'outcome',title,
        ticket:{tracker:'github',id:String(i===2?2:1),url:targets[i===2?1:0]!}});
      store.updateIntake(intake.id,intake.revision,{temporalAdmission:{
        revision:0,namespace:'default',taskQueue:'fixture',fingerprint:runId,workflowId:runId,runId,routeAttempt:'fixture'}});
      data.reports.set(runId,{at:'2025-01-01T10:00:00.000Z',value:{
        runId,status:'COMPLETED',receipts:[{key:'outcome',status:'Delivered'}],closedAt:'2025-01-01T10:00:00.000Z'}});
    }
  }finally{store.close();}
  data.observeTemporal=async()=>{data.health={value:{runs:new Set()}};};
  const read=data.goalFacts.bind(data);
  const reads:string[]=[];
  data.goalFacts=(db,intake,...args)=>{reads.push(intake.id);return read(db,intake,...args);};
  const at=Date.now();
  const clock=t.mock.method(Date,'now',()=>at);
  const refresh=async(mode:'observe'|'publish'|'both'='both')=>{
    const view=await data.refresh(undefined,undefined,{mode});
    assert.equal(view.history.length,count);
    assert.ok(view.history.every(goal=>goal.result==='delivered'));
    return view;
  };
  const first=await refresh('observe');
  assert.equal(reads.splice(0).length,count);
  assert.equal(await refresh('observe'),first);
  assert.deepEqual(reads,[]);
  clock.mock.mockImplementation(()=>at+60_001);
  assert.equal(await refresh('observe'),first);
  assert.deepEqual(reads,[]);
  const published=await refresh('publish');
  assert.equal(reads.length,8);
  // The first batch can be eligible again before the next refresh after downtime.
  clock.mock.mockImplementation(()=>at+120_002);
  await t.test('overdue early records do not take a second turn ahead of untouched records',async()=>{
    assert.equal(await refresh(),published);
    assert.equal(reads.length,count);
    assert.equal(new Set(reads).size,count);
  });

  await t.test('ledger transactions refresh only goals bound to the changed decision history',async()=>{
    const changedAt=at+120_003;
    clock.mock.mockImplementation(()=>changedAt);
    // Let ordinary reconciliation finish before observing the ledger transaction.
    await refresh();
    reads.length=0;
    data.close();
    let notify:fs.WatchListener<string>|undefined;
    const watch=t.mock.method(fs,'watch',(_root:unknown,_options:unknown,listener:typeof notify)=>{
      notify=listener;
      return {close(){},on(){}};
    });
    syncBuiltinESMExports();
    try{
      await refresh();
      const directory=join(state,'ledgers');
      mkdirSync(directory);
      for(const [identity,affected] of [[targets[0]!,records.slice(0,2)],[records[3]+'/outcome',records.slice(3,4)]] as const){
        const name=createHash('sha256').update(identity).digest('hex').slice(0,32)+'.json';
        const file=join(directory,name);
        writeFileSync(file+'.tmp',JSON.stringify({version:1,entries:[],decisions:[
          {id:'D-1',kind:'rule',title:'Keep history',text:'Keep the original history.',by:'owner',at:new Date(at).toISOString(),status:'revoked'}]}));
        notify?.('rename',join('ledgers',name+'.lock'));
        notify?.('rename',join('ledgers',name+'.tmp'));
        notify?.('rename',null);
        await refresh();
        assert.deepEqual(reads.splice(0),[]);
        renameSync(file+'.tmp',file);
        notify?.('rename',join('ledgers',name));
        const view=await refresh();
        assert.deepEqual(reads.splice(0).sort(),[...affected].sort());
        assert.deepEqual(view.history.filter(goal=>affected.includes(goal.id)).map(goal=>goal.outcomes[0]?.decisions?.[0]?.id),affected.map(()=> 'D-1'));
      }
    }finally{
      data.close();
      watch.mock.restore();
      syncBuiltinESMExports();
    }
  });
});

test('a locked watcher drops its oldest dashboard observations and reports one overflow banner',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-watch-backlog-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  new FactoryStore(join(state,'factory.sqlite')).close();
  const queue=new WatchQueue(state);
  try {queue.register({name:'reader'});} finally {queue.close();}
  using db=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  writeFileSync(join(state,'worker.log'),'');
  const preload=join(state,'poll.mjs');
  writeFileSync(preload,`import {DashboardData} from ${JSON.stringify(new URL('../src/dashboard/dashboard-data.ts',import.meta.url).href)};
    import {WatchQueue} from ${JSON.stringify(new URL('../src/superagent/watch-queue.ts',import.meta.url).href)};
    let poll;
    DashboardData.prototype.observeTemporal=async function(){this.health={value:{runs:new Set()}};};
    // Keep the durable SQLite observations and outbox writes. JSONL export is exercised separately.
    WatchQueue.prototype.syncLog=function(){};
    const refresh=DashboardData.prototype.refresh;
    DashboardData.prototype.refresh=async function(...args){
      const view=await refresh.apply(this,args);
      if(!poll?.time)return view;
      this.sampledAt=poll.time;
      return {...view,at:poll.time,banners:[...view.banners,'Fixture dashboard warning '+poll.number]};
    };
    const schedule=globalThis.setInterval;
    globalThis.setInterval=(callback,interval,...args)=>{
      if(interval!==3000)return schedule(callback,interval,...args);
      process.on('message',async request=>{
        poll=request;
        await callback(...args);
        process.send({number:request.number});
      });
      return schedule(()=>{},60000);
    };`);
  const entry=fileURLToPath(new URL('../src/dashboard.ts',import.meta.url));
  const child=spawn(process.execPath,['--no-warnings','--import',pathToFileURL(preload).href,entry,'--state',state,'--port','0'],
    {env:{...process.env,LOCALAPPDATA:state,HF_DASHBOARD_PREVIEW:'0'},windowsHide:true,stdio:['ignore','pipe','inherit','ipc']});
  const exited=once(child,'close');
  const stopped=new AbortController();
  void exited.then(([code,signal])=>stopped.abort(Error(`Dashboard fixture exited (${code??signal}).`)),error=>stopped.abort(error));
  const deadline=()=>AbortSignal.any([stopped.signal,AbortSignal.timeout(10_000)]);
  try {
    const port=await dashboardFixturePort(child);
    const banners=async(phase:string)=>{
      try {
        const response=await fetch(`http://127.0.0.1:${port}/api/dashboard`,{signal:deadline()});
        const {snapshot,problem}=await response.json() as {snapshot?:{banners:string[]};problem?:string};
        assert.equal(response.status,200,problem??`Dashboard returned HTTP ${response.status}.`);
        assert.ok(Array.isArray(snapshot?.banners),'Dashboard response omitted the snapshot banners.');
        return snapshot.banners;
      } catch(error) {throw Error(`Reading the dashboard ${phase} failed. ${String(error)}`,{cause:error});}
    };
    const poll=async(number:number,time?:string)=>{
      const signal=deadline();
      try {
        const reply=once(child,'message',{signal});
        const sent=new Promise<void>((resolve,reject)=>child.send({number,time},error=>error?reject(error):resolve()));
        const [[acknowledgement]]=await Promise.all([reply,sent]);
        assert.deepEqual(acknowledgement,{number},'Dashboard acknowledged a different poll.');
      } catch(error) {throw Error(`Dashboard watcher poll ${number} failed. ${String(signal.reason??error)}`,{cause:error});}
    };
    await poll(0);
    // Distinct times identify each fixture warning in the durable queue, which masks the warning text.
    const firstObservation=Date.now()-60_000;
    const times=Array.from({length:48},(_,index)=>new Date(firstObservation+index).toISOString());
    const overflowCount=(lines:string[])=>lines.filter(line=>/watcher.*oldest.*dropped/i.test(line)).length;
    db.exec('BEGIN IMMEDIATE');
    for(const [index,time] of times.entries())await poll(index+1,time);
    const locked=await banners('with the watcher locked');
    assert.ok(locked.includes(`Fixture dashboard warning ${times.length}`),'Dashboard did not publish the final locked observation.');
    assert.equal(overflowCount(locked),1,'Dashboard must show one overflow banner while the watcher is locked.');
    db.exec('ROLLBACK');
    // A poll drains 16 observations before refresh and 16 after; the next view sees the cleared flag.
    await poll(times.length+1);
    await poll(times.length+2);
    const retained=db.prepare(`SELECT json_extract(body,'$.time') AS time FROM watch_events
      WHERE kind='banner' AND time BETWEEN ? AND ? GROUP BY time ORDER BY min(seq)`)
      .all(times[0]!,times.at(-1)!).map(row=>row.time);
    assert.deepEqual(retained,times.slice(-32),'Watcher must commit the newest 32 buffered observations in order.');
    assert.equal(overflowCount(await banners('after the watcher drained')),0,'Dashboard must clear the overflow banner after draining.');
  } finally {
    // Windows terminates the fixture outright. Elsewhere SIGTERM would let the IPC listener keep it alive.
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    await exited;
  }
});

test('short titles keep the first sentence and cut long ones at a word',()=>{
  assert.equal(shortTitle('The CLI supports --version. It prints the version.'),'The CLI supports --version');
  const long = shortTitle('Add multi-currency support with an optional per-transaction currency column and a rates file for conversion');
  assert.ok(long.length<=72 && long.endsWith('…') && !long.includes('  '),long);
});

test('a planning request retains the full title derived from its first sentence',async t=>{
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-title-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store = new FactoryStore(join(state,'factory.sqlite'));
  try {
    const project = {id:'p',repo:state,target:'main',checks:[],configFile:join(state,'crucible.json')};
    const intake = store.createIntake(project.id,longRequestTitle+'. Keep the import format.',{project});
    const data = new DashboardData(state,'http://localhost:8233/');
    const view = goalView(await data.goalFacts(store,intake,'Example project'),NOW);
    assert.equal(view.state,'planning');
    assert.equal(view.title,longRequestTitle);
  } finally {store.close();}
});

test('the dashboard shows the Windows long-path warning even with no goals',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-paths-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  new FactoryStore(join(state,'factory.sqlite')).close();
  const data=new DashboardData(state,'http://localhost:8233','',()=>windowsLongPathWarning('win32',command=>
    command==='reg.exe'?'LongPathsEnabled    REG_DWORD    0x1':'system\tfalse'));
  data.observeTemporal=async()=>{};
  assert.match((await data.refresh()).banners.join('\n'),/git config --global core\.longpaths true/);
});

test('dashboard startup invokes absolute Windows helper executables',
  {skip:process.platform!=='win32'&&'The long-path registry and Git for Windows checks run only on Windows'},t=>{
  const folder=mkdtempSync(join(tmpdir(),'hf-dashboard-helpers-'));
  const git=join(folder,'Git','cmd','git.exe');
  mkdirSync(dirname(git),{recursive:true});
  writeFileSync(git,'');
  const variables={ProgramW6432:folder,ProgramFiles:folder,'ProgramFiles(x86)':folder,Path:join(folder,'unused')};
  const saved=Object.fromEntries(Object.keys(variables).map(key=>[key,process.env[key]]));
  Object.assign(process.env,variables);
  const commands:string[]=[];
  t.mock.method(childProcess,'spawnSync',(command:string)=>{
    commands.push(command);
    return {status:0,stdout:command.endsWith('reg.exe')?'LongPathsEnabled REG_DWORD 0x1':'system\ttrue'};
  });
  syncBuiltinESMExports();
  try {
    const data=new DashboardData(folder,'http://localhost:8233');
    assert.equal(data.longPathWarning,undefined);
    assert.deepEqual(commands,[join(process.env.SystemRoot!,'System32','reg.exe'),git]);
  } finally {
    t.mock.restoreAll();syncBuiltinESMExports();
    for (const [name,value] of Object.entries(saved)) if(value===undefined)delete process.env[name];else process.env[name]=value;
    rmSync(folder,{recursive:true,force:true});
  }
});

test('the data layer binds tickets, times events from receipts and reads the findings the repairing Developer received',async()=>{
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-data-'));
  const store = new FactoryStore(join(state,'factory.sqlite'));
  try {
    store.registerProject({id:'p',repo:state,target:'main',checks:[]});
    const created = store.createIntake('p','Add a --version option',{brief:{outcome:'The CLI supports --version.',acceptance:['prints it'],dependencies:[]},backend:null});
    const intake = {...created,temporalAdmission:{revision:0,namespace:'default',taskQueue:'q',fingerprint:'f',workflowId:'goal',
      runId:'01a21c6f-d98d-7eb4-bd66-084d9404f44a'}};
    store.claimTicket({intake:intake.id,outcome:'outcome',title:'Add --version option',pending:true});
    store.saveTicket({intake:intake.id,outcome:'outcome',title:'Add --version option',created:true,
      ticket:{tracker:'github',id:'8',url:'https://github.com/o/r/issues/8'}});
    const artifacts = join(state,'native',intake.id,'artifacts','run');
    const developer = join(artifacts,'developer'), repair = join(artifacts,'developer-repair-1'), verifier = join(artifacts,'verifier');
    for (const directory of [developer,repair,verifier]) mkdirSync(directory,{recursive:true});
    writeFileSync(join(developer,'started.json'),JSON.stringify({id:'dev',startedAt:at(20)}));
    writeFileSync(join(developer,'result.json'),JSON.stringify({id:'dev',completedAt:at(15)}));
    writeFileSync(join(repair,'stdin.txt'),'Brief…\n\nRepair attempt 1: … Repair evidence:\n'+JSON.stringify({verification:{status:'rejected',
      findings:['The average is computed with floating point; ARCHITECTURE.md records integer cents.']}}));
    writeFileSync(join(repair,'invocation.json'),JSON.stringify({id:'dev-repair-1',directory:repair}));
    writeFileSync(join(repair,'started.json'),JSON.stringify({id:'dev-repair-1',startedAt:at(5)}));
    writeFileSync(join(repair,'stdout.log'),JSON.stringify({type:'assistant.message',data:{content:'',toolRequests:[{name:'Edit',arguments:{file_path:'C:/w/work/src/summary.js'}}]}})+'\n');
    const data = new DashboardData(state,'http://localhost:8233/');
    data.health = {value:{runs:new Set([intake.temporalAdmission.runId])}};
    const events = [
      {stage:'Working',sequence:1,revision:0,invocation:'dev',directory:developer},
      {stage:'Submitted',sequence:2,revision:0,invocation:'dev',directory:developer},
      {stage:'Rejected',sequence:3,revision:0,invocation:'ver',directory:verifier},
      {stage:'Working',sequence:4,revision:0,invocation:'dev-repair-1',directory:repair},
    ];
    data.reports.set(intake.temporalAdmission.runId,{value:{status:'RUNNING',runId:intake.temporalAdmission.runId,receipts:[],
      progress:[{key:'outcome',workflowId:'goal/outcome',runId:'child',revision:0,controlRevision:0,paused:false,events}]}});
    const facts = await data.goalFacts(store,intake,'testbed');
    assert.equal(facts.title,'Add --version option');
    assert.deepEqual(facts.tickets.map(item=>item.label),['#8']);
    const [only] = facts.outcomes;
    assert.deepEqual(only!.events.map(item=>[item.stage,item.at]),[['Working',at(20)],['Submitted',at(15)],['Rejected',undefined],['Working',at(5)]]);
    assert.deepEqual(only!.repairs,[{round:1,at:at(5),cause:'Verifier',findings:['The average is computed with floating point; ARCHITECTURE.md records integer cents.']}]);
    assert.deepEqual([only!.tail?.role,only!.tail?.text],['Developer','Editing src/summary.js']);
    assert.match(only!.temporal!,/workflows\/goal%2Foutcome\/child$/);
    const view = goalView(facts);
    assert.equal(view.step,'Developer repairing (round 1)');
    // A first run that was interrupted and ran again is no repair, so the repair keeps its number and its findings (#1124).
    events.splice(1,0,{stage:'Working',sequence:1,revision:0,invocation:'dev-again',directory:developer+'-resume-1-0b2d'});
    const interrupted = goalView(await data.goalFacts(store,intake,'testbed'));
    assert.equal(interrupted.step,'Developer repairing (round 1)');
    assert.deepEqual(interrupted.outcomes[0]!.repairs?.map(item=>[item.round,item.cause]),[[1,'Verifier']]);
    data.health = {value:{runs:new Set()}};
    assert.equal(goalView(await data.goalFacts(store,intake,'testbed')).step,'Run ended; refreshing','a run Temporal no longer lists is not shown as running');
  } finally {store.close();rmSync(state,{recursive:true,force:true});}
});

test('check failures hand their output tail to the Developer and long output keeps its end',()=>{
  const directory = mkdtempSync(join(tmpdir(),'hf-dashboard-repair-'));
  try {
    const output = Array.from({length:400},(_,index)=>'line '+index).join('\n');
    writeFileSync(join(directory,'stdin.txt'),'x\nRepair evidence:\n'+JSON.stringify({verification:{findings:['Required check test did not pass. Its output ends:\n'+output]}}));
    const evidence = repairEvidence(directory)!;
    assert.equal(evidence.cause,'Check');
    assert.match(evidence.findings[0]!,/line 399$/);
    assert.ok(evidence.findings[0]!.length<1700);
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('a rejection in the Developer\'s own directory is a repair sent back before review, not a Verifier rejection (#869)',()=>{
  const directory = mkdtempSync(join(tmpdir(),'hf-dashboard-repair-'));
  try {
    const finding = 'Commit these files or add them to .gitignore, then submit again: checks.log';
    const input = (verification:Record<string,unknown>) => writeFileSync(join(directory,'stdin.txt'),'x\nRepair evidence:\n'+JSON.stringify({verification}));
    for (const [verification,cause] of [
      [{status:'rejected',directory:'C:\\s\\a\\developer',findings:[finding]},'Submission'],
      [{status:'rejected',directory:'/s/a/developer-repair-2-resume-1',findings:[finding]},'Submission'],
      [{status:'rejected',directory:'/s/a/verifier',findings:['Imported passwords get through.']},'Verifier'],
      [{status:'rejected',directory:'/s/a/developer',checkFailure:{kind:'check'},findings:['Lint failed.']},'Check'],
      [{status:'rejected',directory:'/s/a/developer-repair-1/reconcile-1',reconciliation:true,findings:['Resolve the merge.']},'Merge'],
    ] as const) {
      input(verification);
      assert.equal(repairEvidence(directory)?.cause,cause,JSON.stringify(verification));
    }
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('an attempt sent back before review ends at the Developer with its reason and duration (#869)',()=>{
  const finding = 'Commit these files or add them to .gitignore, then submit again: checks.log';
  const repairs:Repair[] = [{round:1,cause:'Submission',findings:[finding]}];
  const shapes:[string,TimedEvent[]][] = [
    // As the owner saw it: the Developer's receipt has no end, and no stage recorded the send-back.
    ['no stage',[event('Working',40),event('Working',17,'a/developer-repair-1')]],
    // Workflows before #869 recorded it as a rejection in the Developer's own directory.
    ['legacy rejection',[event('Working',40),event('Rejected',18),event('Working',17,'a/developer-repair-1')]],
    ['sent back',[event('Working',40,'a/developer',{end:at(18)}),event('Submitted',18),event('Sent back',18,'a/developer',{detail:finding}),event('Working',17,'a/developer-repair-1')]],
  ];
  for (const [shape,events] of shapes) {
    const view = goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('10','Set up project checks'),events,repairs})]}),NOW).outcomes[0]!;
    const lanes = pipelineLanes(view);
    assert.deepEqual(lanes.map(lane=>[lane.label,lane.steps.map(step=>[step.name,step.marker])]),[
      ['Round 1 · initial attempt',[['Developer','failed']]],
      ['Round 2 · repair 1',[['Repair','running'],['Verifier','unreached'],['Checks','unreached'],['Merged','unreached']]],
    ],shape);
    const first = lanes[0]!.steps[0]!;
    assert.equal(first.reason,finding,shape);
    assert.match(first.note!,/^sent back before review: Commit these files/,shape);
    assert.ok(stepDuration(first,NOW),shape+': the first attempt shows how long it ran');
    assert.deepEqual(view.repairKinds,{verifier:0,check:0,merge:0,submission:1},shape);
    assert.ok(!view.reviews?.length,shape+': no review ran');
  }
  // A rejection the Runner records after a submission stays a Verifier rejection: the rebuttal the Verifier already rejected.
  const rebuttal = 'The Verifier already reviewed your response and rejected this unchanged candidate again; change the candidate to resolve the finding.';
  const again = goalView(goal({outcomes:[outcome({key:'a',events:[event('Working',40),event('Submitted',35),event('Verifying',34,'a/verifier'),
    event('Rejected',30,'a/verifier'),event('Working',29,'a/developer-repair-1'),event('Submitted',25,'a/developer-repair-1'),
    event('Rejected',25,'a/developer-repair-1'),event('Working',24,'a/developer-repair-2')],
    repairs:[{round:1,cause:'Verifier',findings:['Imported passwords get through.']},{round:2,cause:'Verifier',findings:[rebuttal]}]})]}),NOW).outcomes[0]!;
  assert.deepEqual(pipelineLanes(again).slice(0,2).map(lane=>lane.steps.map(step=>[step.name,step.marker])),
    [[['Developer','passed'],['Verifier','failed']],[['Repair','passed'],['Verifier','failed']]]);
  assert.equal(again.repairKinds?.submission,undefined);
  // Before the repair starts, the current step says what happened.
  const waiting = goalView(goal({outcomes:[outcome({key:'a',events:shapes[2]![1].slice(0,3)})]}),NOW).outcomes[0]!;
  assert.equal(waiting.step,'Sent back before review; the Developer repairs its submission');
  // A finished outcome's history rebuilds the same stage, while a Verifier rejection keeps its review.
  const rebuilt = terminalEvents({checks:[],repairHistory:{attempts:[
    {invocation:'dev',directory:'x/developer',kind:'verifier',verification:{status:'rejected',directory:'x/developer'}},
    {invocation:'dev-repair-1',directory:'x/developer-repair-1',candidate:'c2',verification:{status:'rejected',directory:'x/verifier-repair-1'}}]}});
  assert.deepEqual(rebuilt.map(item=>[item.stage,basename(item.directory)]),[['Working','developer'],['Submitted','developer'],['Sent back','developer'],
    ['Working','developer-repair-1'],['Submitted','developer-repair-1'],['Verifying','verifier-repair-1'],['Rejected','verifier-repair-1']]);
});

test('ticket links, run start times and the read order of runs',()=>{
  assert.deepEqual(ticketLink({intake:'i',outcome:'o',title:'T',ticket:{tracker:'azure-devops',id:'42',url:'https://dev.azure.com/x/_workitems/edit/42'},
    settlement:{outcome:'Delivered',closed:true,at:'2026-11-27T10:00:00Z'}}),{
    label:'AB#42',url:'https://dev.azure.com/x/_workitems/edit/42',title:'T',
    identity:'["azure-devops","dev.azure.com","/x","42"]',closed:true,
  });
  assert.equal(ticketLink({intake:'i',outcome:'o',title:'T',reason:'no tracker'}),undefined);
  assert.equal(runStartedAt('01a21c6f-d98d-7eb4-bd66-084d9404f44a'),'2026-11-27T09:57:01.965Z');
  assert.equal(runStartedAt('not-a-v7-run'),undefined);
  const reports = new Map([['stale',{value:{status:'RUNNING',runId:'stale',receipts:[]}}],['done',{value:{status:'COMPLETED',runId:'done',receipts:[]}}]]);
  const missing = new Map([['purged',NOW-60_000],['long-purged',NOW-31*60_000]]);
  assert.deepEqual(['live','stale','unread','long-purged','purged','done'].map(run=>readPriority(run,reports,new Set(['live']),missing,NOW)),[4,3,2,1,0,0]);
  assert.equal(runNotFound(Object.assign(Error('Failed'),{cause:Error('workflow execution not found')})),true);
});

test('finished reports outlive Temporal retention',()=>{
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-retained-'));
  try {
    const first = new DashboardData(state,'http://localhost:8233');
    first.reports.set('done-run',{value:{status:'COMPLETED',runId:'done-run',receipts:[{key:'a',status:'Delivered'}]},at:'2026-11-25T10:00:00Z'});
    first.reports.set('live-run',{value:{status:'RUNNING',runId:'live-run',receipts:[]},at:'2026-11-26T10:00:00Z'});
    first.turnEnds.set('turn','2026-11-25T09:00:00Z');
    first.retain();
    const second = new DashboardData(state,'http://localhost:8233');
    assert.equal(second.reports.get('done-run')?.value?.status,'COMPLETED');
    assert.equal(second.reports.has('live-run'),false,'running reports are always reread');
    assert.equal(second.turnEnds.get('turn'),'2026-11-25T09:00:00Z');
  } finally {rmSync(state,{recursive:true,force:true});}
});

test('the code identity changes with the checkout',()=>{
  const root = mkdtempSync(join(tmpdir(),'hf-dashboard-identity-'));
  try {
    mkdirSync(join(root,'src'));
    writeFileSync(join(root,'src','a.ts'),'one');
    const before = codeIdentity(root);
    assert.equal(codeIdentity(root),before);
    utimesSync(join(root,'src','a.ts'),new Date(),new Date(Date.now()+5000));
    assert.notEqual(codeIdentity(root),before);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('a repair that ended in a merge conflict with the target is not shown or counted as a Verifier review',()=>{
  // Review 1 rejected, repairs 1 and 2 ended in a merge conflict before any review, review 2 rejected.
  const verdict=(summary:string)=>({pass:false,summary,points:[summary],followUps:[],details:[],findings:[summary]});
  const conflict='Reconcile the candidate with the current target; the retained Git merge needs repair';
  const events=[event('Working',60),event('Submitted',55),event('Verifying',54,'a/verifier'),
    event('Rejected',50,'a/verifier',{verdict:verdict('`--total-only` omits the Gaps section.')}),
    event('Working',49,'a/developer-repair-1'),event('Submitted',45,'a/developer-repair-1'),event('Merge conflict',44,'a/developer-repair-1',{detail:conflict}),
    event('Working',43,'a/developer-repair-2'),event('Submitted',40,'a/developer-repair-2'),event('Merge conflict',39,'a/developer-repair-2',{detail:conflict}),
    event('Working',38,'a/developer-repair-3'),event('Submitted',30,'a/developer-repair-3'),event('Verifying',29,'a/verifier-repair-1-repair-2-repair-3'),
    event('Rejected',25,'a/verifier-repair-1-repair-2-repair-3',{verdict:verdict('With `--top` the Gaps section is printed before the list.')}),
    event('Working',24,'a/developer-repair-4')];
  const view=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('7'),events,repairs:[
    {round:1,cause:'Verifier',findings:['`--total-only` omits the Gaps section.']},{round:2,cause:'Merge',findings:[conflict]},{round:3,cause:'Merge',findings:[conflict]},
    {round:4,cause:'Verifier',findings:['With `--top` the Gaps section is printed before the list.']}]})]}),NOW).outcomes[0]!;
  assert.deepEqual(view.reviews!.map(review=>[review.by,review.pass,review.summary]),
    [['Verifier',false,'`--total-only` omits the Gaps section.'],['Verifier',false,'With `--top` the Gaps section is printed before the list.']]);
  assert.equal(view.reviewRounds,2);
  assert.deepEqual(view.repairKinds,{verifier:2,check:0,merge:2});
  assert.deepEqual(view.pipeline.filter(step=>/^Repair [12]$/.test(step.name)).map(step=>step.note),['merge conflict with the target','merge conflict with the target']);
  const resolving=goalView(goal({outcomes:[outcome({key:'a',events:events.slice(0,7)})]}),NOW).outcomes[0]!;
  assert.equal(resolving.step,'Merge conflict with the target; the Developer resolves it');
  // A finished outcome's history says the same: the attempt of kind merge has no review.
  const rebuilt=terminalEvents({checks:[],repairHistory:{attempts:[
    {invocation:'dev',directory:'x/developer',candidate:'c1',verification:{status:'rejected',directory:'x/verifier'}},
    {invocation:'dev-repair-1',directory:'x/developer-repair-1',kind:'merge',verification:{status:'rejected',directory:'x/developer-repair-1/reconcile-1'}},
    {invocation:'dev-repair-2',directory:'x/developer-repair-2',candidate:'c3',verification:{status:'rejected',directory:'x/verifier-repair-1-repair-2'}}]}});
  assert.deepEqual(rebuilt.map(item=>item.stage),['Working','Submitted','Verifying','Rejected','Working','Submitted','Merge conflict',
    'Working','Submitted','Verifying','Rejected']);
});

test('a merge conflict rebuilt without its own time is stamped when its attempt ended, not when it started',()=>{
  const native=mkdtempSync(join(tmpdir(),'hf-merge-conflict-time-'));
  try{
    const directory=join(native,'developer-repair-1');mkdirSync(directory);
    writeFileSync(join(directory,'started.json'),JSON.stringify({id:'d1',startedAt:at(9)}));
    writeFileSync(join(directory,'result.json'),JSON.stringify({id:'d1',completedAt:at(4)}));
    const timed=timedEvents(native,[{stage:'Working',directory},{stage:'Merge conflict',directory}].map((entry,sequence)=>({sequence,revision:0,invocation:'',...entry})));
    assert.deepEqual(timed.map(item=>[item.stage,item.at]),[['Working',at(9)],['Merge conflict',at(4)]]);
    assert.equal(timed[1]!.verdict,undefined,'it carries no verdict');
  }finally{rmSync(native,{recursive:true,force:true});}
});

test('a finished outcome is rebuilt from its result: attempts, verdicts, candidate checks and the delivery',()=>{
  const events = terminalEvents({
    checks:[],delivery:{status:'delivered',commit:'c2'},
    repairHistory:{attempts:[
      {invocation:'dev',directory:'x/developer',candidate:'c1',verification:{status:'rejected',directory:'x/verifier'}},
      {invocation:'dev-repair-1',directory:'x/developer-repair-1',candidate:'c2',verification:{status:'passed',directory:'x/verifier-repair-1'},
        checks:[{invocation:'k0',directory:'x/check-0',state:'completed',exitCode:0,verificationTiming:{queuedAt:at(3),startedAt:at(2),runMs:30_000}},
          {invocation:'k0i',directory:'x/check-0',reusedFrom:'k0',stage:'integration'}]},
    ]}});
  assert.deepEqual(events.map(item=>item.stage),['Working','Submitted','Verifying','Rejected','Working','Submitted','Verifying','Verified',
    'Checking','CheckPassed','Delivered']);
  assert.equal(events.find(item=>item.stage==='CheckPassed')?.at,new Date(Date.parse(at(2))+30_000).toISOString());
  assert.equal(events.at(-1)?.candidate,'c2');
  const view = goalView(goal({status:'COMPLETED',closedAt:at(0),outcomes:[outcome({receipt:{status:'Delivered'},
    events:events.map(item=>({stage:item.stage,directory:item.directory,at:item.at,check:item.check,candidate:item.candidate}))})]}),NOW);
  assert.equal(view.rounds,1);
  assert.equal(view.pipeline.find(step=>step.name==='Checks')?.note,'1 check passed');
});

test('ticket timeline keeps a recorded triage decision and repeated check names by phase',async t=>{
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-triage-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const facts = await deliveredDetailFacts(state,NOW,{recordTriageAndIntegration:true});
  const [ticket] = goalView(facts,NOW).outcomes;
  const steps = pipelineLanes(ticket!).flatMap(lane=>lane.steps);
  await t.test('the lifecycle row retains the completed turn and its decision',()=>{
    const triage = steps.filter(step=>step.name==='Orchestrator triage');
    assert.equal(triage.length,1);
    assert.equal(triage[0]?.state,'done');
    assert.equal(stepDuration(triage[0]!,NOW),'28 s');
    assert.deepEqual(triage[0]?.triage,{
      status:'Completed',
      decision:'Kept the acceptance',
      reason:'The rounding fix fits the existing acceptance.',
      direction:'Continue repairs under the current acceptance.',
    });
  });
  await t.test('the artifact row keeps the decision after the lifecycle event expires',()=>{
    const retained = {...facts,outcomes:facts.outcomes.map(outcome=>({...outcome,events:outcome.events.filter(event=>event.stage!=='Triage')}))};
    const [ticket] = goalView(retained,NOW).outcomes;
    const triage = pipelineLanes(ticket!).flatMap(lane=>lane.steps).filter(step=>step.name==='Orchestrator triage');
    assert.equal(triage.length,1);
    assert.equal(triage[0]?.triage?.decision,'Kept the acceptance');
    assert.equal(triage[0]?.triage?.reason,'The rounding fix fits the existing acceptance.');
  });
  await t.test('a completion receipt settles the same row before the workflow advances',()=>{
    const [outcome] = facts.outcomes;
    const events = outcome!.events.slice(0,outcome!.events.findIndex(event=>event.stage==='Triage')+1);
    const [ticket] = goalView({...facts,status:'RUNNING',closedAt:undefined,outcomes:[
      {...outcome!,events,receipt:undefined},
    ]},NOW).outcomes;
    const triage = pipelineLanes(ticket!).flatMap(lane=>lane.steps).filter(step=>step.name==='Orchestrator triage');
    assert.deepEqual(triage.map(step=>[step.state,step.triage?.status]),[['done','Completed']]);
  });
  await t.test('receipts preserve each execution and its own duration',()=>{
    assert.deepEqual(steps.find(step=>step.name==='Checks')?.checkRuns,[
      {name:'npm run check',phase:'candidate',result:'passed',runMs:30_400},
      {name:'npm test',phase:'candidate',workspace:'clean',result:'passed',runMs:16_400},
      {name:'npm run check',phase:'integration',result:'passed',runMs:2_100},
      {name:'npm test',phase:'integration',workspace:'clean',result:'passed',runMs:3_100},
    ]);
  });
  await t.test('a failed turn does not present its log reply as a decision',()=>{
    const turn = facts.outcomes[0]!.events.find(event=>event.stage==='Triage')!;
    writeFileSync(join(turn.directory,'result.json'),JSON.stringify({id:'triage',exitCode:1,completedAt:turn.end}));
    const [event] = timedEvents(state,[{sequence:1,revision:0,stage:'Triage',invocation:'triage',directory:turn.directory}]);
    assert.deepEqual(event?.triage,{status:'Ended without completing'});
  });
});

test('ticket timeline retains the acceptance proposed by narrowing and splitting turns',async t=>{
  for (const [label,reply,expected] of [
    ['narrow with a switch',narrowingReply,['Keep totals in integer cents.','Keep the current export format.','Leave the new rounding switch off by default.']],
    ['narrow without a switch',{...narrowingReply,offByDefault:undefined},['Keep totals in integer cents.','Keep the current export format.']],
    ['split',{...narrowingReply,decision:'split',offByDefault:undefined,loss:undefined},['Keep totals in integer cents.','Keep the current export format.']],
  ] as const) await t.test(label,async t=>{
    const state = mkdtempSync(join(tmpdir(),'hf-dashboard-triage-scope-'));
    t.after(()=>rmSync(state,{recursive:true,force:true}));
    const facts = await deliveredDetailFacts(state,NOW,{recordTriageAndIntegration:true,triageReply:reply});
    for (const retainEvent of [true,false]) {
      const inputs = retainEvent ? facts : {...facts,outcomes:facts.outcomes.map(outcome=>({...outcome,
        events:outcome.events.filter(event=>event.stage!=='Triage')}))};
      const [ticket] = goalView(inputs,NOW).outcomes;
      const triage = pipelineLanes(ticket!).flatMap(lane=>lane.steps).filter(step=>step.name==='Orchestrator triage');
      assert.equal(triage.length,1);
      assert.deepEqual(triage[0]?.triage?.keptAcceptance,expected,retainEvent?'workflow event':'artifact fallback');
    }
  });
});

test('a delivered single ticket is rebuilt from its finished report and invocation receipts',async t=>{
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-delivery-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const facts = await deliveredDetailFacts(state,NOW);
  const view = goalView(facts,NOW);
  const [ticket] = view.outcomes;
  assert.equal(view.state,'delivered');
  assert.equal(view.rounds,0);
  assert.deepEqual(facts.outcomes[0]?.events.filter(event=>event.stage==='CheckPassed').map(event=>event.check?.phase),
    ['candidate','candidate'],'integration reused the two receipts');
  await t.test('both passing receipts complete Checks',()=>{
    assert.deepEqual(pipelineLanes(ticket!).flatMap(lane=>lane.steps).map(step=>[step.name,step.marker]),
      [['Developer','passed'],['Verifier','passed'],['Checks','passed'],['Merged','passed']]);
  });
  await t.test('check runs keep their own names, timings and workspaces',()=>{
    assert.equal(Math.round(ticket?.checkTime?.fast??0),47,'the retained receipts also supply the tier timing');
    assert.deepEqual(ticket?.pipeline.find(step=>step.name==='Checks')?.checkRuns,[
      {name:'npm run check',phase:'candidate',result:'passed',runMs:30_400},
      {name:'npm test',phase:'candidate',workspace:'clean',result:'passed',runMs:16_400},
    ]);
  });
  await t.test('delivery takes precedence over the earlier review in the headline',()=>{
    assert.equal(view.headline,'Delivered to main.');
    assert.match(ticket?.reviews?.[0]?.summary??'',/still pending with the Runner/);
  });
  await t.test('finished role output is read from the invocation directory',()=>{
    assert.deepEqual(ticket?.workerOutput,[
      {role:'Developer',text:'Kept report totals in integer cents.',retained:true},
      {role:'Verifier',text:'Reviewed the rounding path and its tests.',retained:true},
    ]);
  });
  await t.test('a merge reported as an instant has no duration',()=>{
    const merge = ticket?.pipeline.find(step=>step.name==='Merged');
    assert.equal(merge?.at,facts.closedAt);
    assert.equal(stepDuration(merge!,NOW),'');
  });
});

test('each participating ticket shows the shared integration and a fallback reason',()=>{
  const integration={keys:['a','b','c'],files:['src/main.ts','test/main.test.ts'],
    state:'integrating' as const,directory:'integration/developer',startedAt:at(12)};
  const make=(key:string,index:number)=>outcome({key,ticket:ticket(String(index+41)),integration,
    events:[event('Working',30),event('Submitted',25),event('Verified',15,'a/verifier')]});
  const outcomes=['a','b','c'].map(make);
  const active=goalView(goal({outcomes}),NOW);
  for(const item of active.outcomes){
    const step=item.pipeline.find(step=>step.name==='Integrating #41, #42, #43');
    assert.equal(step?.state,'current');
    assert.match(step!.note!,/src\/main.ts.*test\/main.test.ts/);
  }
  const failed=goalView(goal({outcomes:outcomes.map(item=>({...item,integration:{...integration,
    state:'fallback',finishedAt:at(10),reason:'Verifier found a lost export'}}))}),NOW);
  for(const item of failed.outcomes){
    const step=item.pipeline.find(step=>step.name==='Integrating #41, #42, #43');
    assert.equal(step?.state,'failed');
    assert.match(step!.note!,/Verifier found a lost export/);
  }
  const recovered=goalView(goal({status:'COMPLETED',outcomes:outcomes.map(item=>({...item,
    receipt:{status:'Delivered'},deliveryMatch:'exact' as const,events:[...item.events,event('Delivered',10)],
    integration:{...integration,state:'delivered',finishedAt:at(10)}}))}),NOW);
  for(const item of recovered.outcomes){
    assert.equal(item.step,'Delivered');
    assert.equal(item.pipeline.find(step=>step.id==='ticket-integration')?.state,'done');
    assert.equal(item.pipeline.find(step=>step.name==='Merged')?.state,'done');
  }
});

test('a ticket waiting for a joint offer reply shows the deadline and a departed ticket has no current group',()=>{
  const collecting={keys:['a'],files:['src/main.ts'],state:'collecting' as const,directory:'a/verifier',startedAt:at(12),deadlineAt:at(-1)};
  const events=[event('Working',30),event('Submitted',25),event('Verified',15,'a/verifier')];
  const ready=outcome({key:'a',ticket:ticket('41'),events,integration:collecting});
  const waiting=goalView(goal({outcomes:[ready]}),NOW).outcomes[0]!;
  assert.equal(waiting.step,'Waiting for overlapping tickets');
  assert.match(waiting.pipeline.find(step=>step.id==='ticket-integration')?.note??'',/until/i);
  // Crucible ends these waits by itself, so they are not the owner's (#1159).
  for(const state of ['collecting','withdrawing'] as const){
    const alone=dashboardView([goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('41'),events,integration:{...collecting,state}})]}),NOW)],context);
    assert.deepEqual(alone.needsYou,[],state);
    assert.match(alone.running[0]?.next??'',/^Nothing to do; Factory resumes it automatically/);
    const sections=nowBoard(alone,projectBlocks(alone));
    assert.deepEqual(sections.filter(section=>section.count).map(section=>section.id),['running'],state);
  }
  const sibling=outcome({key:'b',ticket:ticket('42'),events:[event('Working',1)]});
  const snapshot=dashboardView([goalView(goal({outcomes:[ready,sibling]}),NOW)],context);
  const board=nowBoard(snapshot,projectBlocks(snapshot));
  const wip=board.find(section=>section.id==='running')?.rows;
  assert.deepEqual(wip?.map(row=>[row.ticket,row.chip.tone]),[['Goal','live']],'one row for the goal, running while #42 is worked');
  assert.match(wip?.[0]?.currentStep??'',/^#41 Waiting for overlapping tickets · #42 /);

  const departed=outcome({key:'a',ticket:ticket('41'),events,paused:true,pausing:true,integration:{...collecting,
    state:'fallback',finishedAt:at(1),reason:'Ticket paused before joint publication.'}});
  const group={...collecting,keys:['b','c'],state:'integrating' as const};
  const siblings=['b','c'].map((key,i)=>outcome({key,ticket:ticket(String(42+i)),events,integration:group}));
  const [paused,...active]=goalView(goal({outcomes:[departed,...siblings]}),NOW).outcomes;
  assert.equal(paused?.step,'Pausing');
  assert.equal(paused?.pipeline.find(step=>step.id==='ticket-integration')?.state,'failed');
  for(const item of active)assert.equal(item.step,'Integrating #42, #43');

  const cancelled=outcome({key:'a',ticket:ticket('41'),events,receipt:{status:'Blocked',reason:'The ticket was cancelled.'},
    integration:{...group,keys:['a','b','c']}});
  const [stopped]=goalView(goal({outcomes:[cancelled,...siblings]}),NOW).outcomes;
  assert.equal(stopped?.step,'Blocked');
  assert.equal(stopped?.pipeline.some(step=>step.id==='ticket-integration'&&step.state==='current'),false);
});

test('a ticket queued behind a known overlap names the shared files',()=>{
  const active=outcome({key:'a',ticket:ticket('41')});
  const queued=outcome({key:'b',ticket:ticket('42'),dependencies:['a'],dependencyReasons:{a:'edits the same files: src/main.ts, test/main.test.ts'}});
  const view=goalView(goal({outcomes:[active,queued]}),NOW);
  assert.match(view.outcomes[1]!.step,/shared files src\/main.ts, test\/main.test.ts/);
});

test('the finished pipeline lists executed checks with their tier and stage',()=>{
  const unit={invocation:'unit',directory:'x/check-1',tier:'fast' as const,state:'completed',exitCode:0,checkWorkspace:'clean' as const};
  const system={...unit,invocation:'system',directory:'x/check-0-integration',tier:'full' as const,checkWorkspace:'developer' as const};
  const events=terminalEvents({directory:'x/developer',checks:[unit],integrationChecks:[system,{...unit,reusedFrom:'unit'}],
    delivery:{status:'delivered',commit:'c1'}});
  assert.deepEqual(events.filter(event=>event.stage==='CheckPassed').map(event=>[event.check?.tier,event.check?.phase]),
    [['fast','candidate'],['full','integration']]);
  const view=goalView(goal({status:'COMPLETED',outcomes:[outcome({receipt:{status:'Delivered'},events})]}),NOW);
  assert.deepEqual(view.pipeline.find(step=>step.name==='Checks')?.checkRuns,[
    {name:'Fast check',phase:'candidate',workspace:'clean',result:'passed'},
    {name:'Full check',phase:'integration',workspace:'developer',result:'passed'},
  ]);
});

test('a speculative check pass leaves a rejected ticket blocked before integration',()=>{
  const check={phase:'candidate' as const,tier:'fast' as const,position:1,total:1};
  const view=goalView(goal({status:'COMPLETED',outcomes:[outcome({receipt:{status:'Blocked'},events:[
    event('Working',7),event('Submitted',6),event('Verifying',5,'x/verifier'),
    event('Checking',4,'x/check-0',{check}),event('CheckPassed',3,'x/check-0',{check}),
    event('Rejected',2,'x/verifier'),
  ]})]}),NOW);
  assert.equal(view.outcomes[0]!.state,'blocked');
  assert.equal(view.pipeline.find(step=>step.name==='Verifier')?.state,'failed');
  assert.equal(view.pipeline.find(step=>step.name==='Merged')?.state,'todo');
});

for(const [stage,status] of [['CheckPassed','passed'],['CheckSuperseded','superseded']] as const){
  test('the live Checks step stays current after a candidate check is '+status,()=>{
    const check={phase:'candidate' as const,tier:'fast' as const,name:'unit',position:1,total:1};
    const view=goalView(goal({outcomes:[outcome({events:[event('Working',3),event('Verified',2),
      event(stage,1,'x/check-0',{check})]})]}),NOW);
    const step=view.pipeline.find(step=>step.name==='Checks');
    assert.equal(step?.state,'current');
    assert.equal(step?.note,'Fast check '+status);
    if(stage==='CheckPassed')assert.equal(view.step,'Fast check passed');
  });
}

test('opening a worker that finishes meanwhile reports it finished instead of failing',async()=>{
  let state = 'running';
  const adapter = {find:async()=>({address:'t1'}),observe:async()=>({state})};
  const raced = await attachWorkerViews([{id:'dev'}],adapter,'parent',()=>true,async()=>{state='finished';throw Error('Herdr has not yet shown the running worker');});
  assert.deepEqual(raced,{terminals:[],finished:['dev']});
  state = 'running';
  const shown = await attachWorkerViews([{id:'dev'}],adapter,'parent',()=>true,async()=>'t1');
  assert.deepEqual(shown,{terminals:[{invocation:'dev',terminal:'t1'}],finished:[]});
  await assert.rejects(attachWorkerViews([{id:'dev'}],adapter,'parent',()=>true,async()=>{throw Error('focus changed');}),/focus changed/);
  assert.match(finishedWorkerMessage('g1'),/already finished.*status --intake g1/);
});

test('live walkthrough rules: a plan being started, a repair that never submitted, accepting all recommendations',()=>{
  const settled = goal({admitted:false,status:undefined,tickets:[],outcomes:[],lastSpeaker:'assistant',ready:true,starting:true,
    lastReply:'Settled.',turns:[{at:at(3),end:at(1)}]});
  const starting = goalView(settled,NOW);
  assert.deepEqual([starting.state,starting.active,starting.needsYou,starting.actions],['planning',true,false,['cancel']],'an approved plan can be cancelled while delivery starts');
  const events = terminalEvents({directory:'x/developer-repair-1',repairHistory:{attempts:[
    {invocation:'dev',directory:'x/developer',candidate:'c1',verification:{status:'rejected',directory:'x/verifier'}},
    {invocation:'dev-repair-1',directory:'x/developer-repair-1'}]}});
  assert.deepEqual(events.map(item=>item.stage),['Working','Submitted','Verifying','Rejected','Working'],'an attempt without a candidate never submitted');
  const blocked = goalView(goal({status:'COMPLETED',closedAt:at(0),outcomes:[outcome({receipt:{status:'Blocked'},stop:{failure:'Error: Invalid native Claude role binding'},
    events:events.map(item=>({stage:item.stage,directory:item.directory}))})]}),NOW);
  assert.deepEqual(blocked.pipeline.slice(2).map(step=>[step.name,step.state]),[['Developer','done'],['Verifier','failed'],['Repair 1','failed'],['Verifier','todo'],['Checks','todo'],['Merged','todo']]);
  assert.equal(blocked.rounds,1);
  assert.deepEqual(blocked.actions,['retry','dismiss'],'stopped work with a ticket can run again');
  assert.deepEqual(goalView(goal({admitted:false,status:undefined,tickets:[],outcomes:[],lastSpeaker:'assistant',turns:[{at:at(3),end:at(1)}],
    lastReply:'Q1 - Format: CSV? ➡️ Yes.\nQ2 - Months: scale? ➡️ Yes.'}),NOW).replies,['as recommended']);
});

test('dashboard events retain incomplete Verifier results for blocked and opted-in reviews', t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-dashboard-verifiers-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const directory=join(root,'verifier');
  const secondOpinion='1 of 2 Verifiers completed. Verifier 2 failed twice: Exit code 7';
  for(const [status,stage] of [['unavailable','Unavailable'],['passed','Verified']] as const){
    const verification={status,directory};
    const result={verification,secondOpinion};
    const attempts=[{verification,secondOpinion}];
    const developer=join(root,'developer');
    const repaired=[{directory:developer,verification:{status:'rejected',directory:developer}},
      {directory:join(root,'developer-repair-1'),...result}];
    for(const outcome of [result,{...result,repairHistory:{attempts}},{...result,repairHistory:{attempts:repaired}}]){
      const event=timedEvents(root,terminalEvents(outcome)).find(event=>event.stage===stage);
      assert.equal(event?.detail,secondOpinion);
    }
    const liveStages=[['Working',join(root,'developer')],['Submitted',join(root,'developer')],
      ['Verifying',directory],['Verifying',join(root,'verifier-pass-2-retry')],
      ['Unavailable',join(root,'verifier-pass-2-retry')],[stage,directory]] as const;
    const events=timedEvents(root,liveStages.map(([stage,directory],sequence)=>({
      stage,directory,sequence,revision:0,invocation:'',
      ...(sequence===liveStages.length-1?{detail:secondOpinion}:{}),
    })));
    const live=outcomeView(outcome({events}),{status:'RUNNING',target:'main'},new Map(),new Set());
    assert.equal(live.pipeline.find(step=>step.name==='Verifier')?.state,status==='passed'?'done':'failed');
    assert.equal(events.at(-1)?.detail,secondOpinion);
  }
});

test('verdicts read summary first, then criteria and follow-ups, with method details last; per-criterion results tick acceptance',()=>{
  const structured = verdictView({pass:false,summary:'Rejected: README sample duplicates a row.',criteria:[{met:true,note:'row placed'},{met:false,note:'README out of sync'}],
    followUps:['-0.00 for tiny negatives'],findings:['README sample duplicates the Mean transaction row.'],evidence:['Method applied: code-review.']})!;
  assert.equal(structured.summary,'Rejected: README sample duplicates a row.');
  assert.deepEqual(structured.met,[true,false]);
  assert.deepEqual(structured.points,['README sample duplicates the Mean transaction row.','Not met: README out of sync']);
  // A finding the Verifier wrote as an object is shown with its own text, never as a rejection without a reason.
  const objectFinding = verdictView({pass:false,findings:[{kind:'undefined-term',term:'after the report',input:'With --top the Gaps section is printed before the list.'}],evidence:[]})!;
  assert.match(objectFinding.summary,/^Rejected: With --top the Gaps section is printed before the list/);
  assert.match(objectFinding.findings![0]!,/Undefined term: "after the report"/);
  const prose = verdictView({pass:true,findings:[],evidence:['Method applied: code-review (pinned 4ae2317d). I read the exact diff.','Criterion 1: the row is placed right.',
    'I did not run any checks. The Runner owns npm test.','Non-blocking follow-up: -0.00 for tiny negatives.']})!;
  assert.equal(prose.summary,'Passed: the change meets its acceptance.');
  assert.deepEqual(prose.points,['Criterion 1: the row is placed right.']);
  assert.deepEqual(prose.followUps,['-0.00 for tiny negatives.']);
  assert.equal(prose.details.length,2);
  const view = goalView(goal({status:'COMPLETED',closedAt:at(0),outcomes:[outcome({receipt:{status:'Delivered'},acceptance:['row placed','README in sync'],
    events:[event('Working',9),event('Submitted',5),event('Verified',3,'a/verifier',{verdict:{...structured,pass:true,met:[true,true]}}),event('Delivered',1)]})]}),NOW);
  assert.deepEqual(view.outcomes[0]!.checklist,[{text:'row placed',met:true},{text:'README in sync',met:true}]);
  // Three criteria for five acceptance lines are not aligned, so no line is ticked or crossed from them.
  const five = ['validates DAYS','rejects CSV','appends a Gaps section','tests cover each case','README and help document it'];
  const misaligned = goalView(goal({outcomes:[outcome({acceptance:five,
    events:[event('Working',9),event('Submitted',5),event('Rejected',3,'a/verifier',{verdict:{...structured,met:[true,false,true]}})]})]}),NOW).outcomes[0]!;
  assert.deepEqual(misaligned.checklist,five.map(text=>({text})));
  const aligned = goalView(goal({outcomes:[outcome({acceptance:five,
    events:[event('Working',9),event('Submitted',5),event('Rejected',3,'a/verifier',{verdict:{...structured,met:[true,true,false,true,true]}})]})]}),NOW).outcomes[0]!;
  assert.deepEqual(aligned.checklist!.map(item=>item.met),[true,true,false,true,true]);
  // A sequencing line the Verifier could not find met before delivery is done by the factory once merged.
  const ordered = (receipt:string,factoryObligations?:number[])=>goalView(goal({status:'COMPLETED',closedAt:at(0),outcomes:[outcome({receipt:{status:receipt},acceptance:['row placed','Deliver to main before starting another ticket.'],...(factoryObligations?{factoryObligations}:{}),
    ...(receipt==='Delivered'?{deliveryMatch:'exact'}:{}),
    events:[event('Working',9),event('Submitted',5),event('Verified',3,'a/verifier',{verdict:{...structured,pass:true,met:[true,false]}}),...(receipt==='Delivered'?[event('Delivered',1)]:[])]})]}),NOW).outcomes[0]!.checklist;
  assert.deepEqual(ordered('Delivered',[1]),[{text:'row placed',met:true},{text:'Deliver to main before starting another ticket.',met:true,byFactory:true}]);
  assert.deepEqual(ordered('Delivered')![1],{text:'Deliver to main before starting another ticket.',met:false},'without the plan tag the review result stands');
  assert.deepEqual(ordered('Blocked',[1])![1],{text:'Deliver to main before starting another ticket.',met:false},'before delivery it is still the review result');
});

test('a state in the temporary directory never gets a dashboard started on its own, whatever the environment',async()=>{
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-temp-state-'));
  const saved = {off:process.env.HERDR_FACTORY_DASHBOARD,test:process.env.NODE_TEST_CONTEXT};
  try {
    new FactoryStore(join(state,'factory.sqlite')).close();
    delete process.env.HERDR_FACTORY_DASHBOARD;delete process.env.NODE_TEST_CONTEXT;
    assert.equal(await ensureDashboard(state),undefined,'a test whose child drops the off switch still starts nothing');
  } finally {
    if (saved.off!==undefined) process.env.HERDR_FACTORY_DASHBOARD = saved.off;
    if (saved.test!==undefined) process.env.NODE_TEST_CONTEXT = saved.test;
    rmSync(state,{recursive:true,force:true});
  }
});

test('scheduled dashboard checks wait for the namespace and leave the serving dashboard and watcher alone',async t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-ensure-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const state=join(root,'state'), checkout=join(root,'checkout');
  mkdirSync(state);
  new FactoryStore(join(state,'factory.sqlite')).close();
  const queue=new WatchQueue(state);
  queue.register({name:'owner'});
  queue.reportDetector();
  queue.close();
  const temporal={mode:'existing' as const,address:'127.0.0.1:17233',namespace:'separate'};
  let ready=false, instance:string|undefined, probes=0, starts=0;
  const server=createServer((_request,response)=>response.end(JSON.stringify({state,root:checkout,pid:process.pid,instance})));
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const {port}=server.address() as {port:number};
  const credentials=dashboardCredentials(state,root);
  const record=dashboardRecordFile(credentials);
  const check=()=>ensureServingDashboard(state,temporal,{
    env:{LOCALAPPDATA:root,CRUCIBLE_DASHBOARD_PORT:String(port),CRUCIBLE_DASHBOARD_STATE:state},
    health:async candidate=>candidate===port&&instance?{state,root:checkout,pid:process.pid,instance}:undefined,
    temporal:async settings=>{assert.deepEqual(settings,temporal);probes++;return {reachable:true,namespace:ready};},
  },{root:checkout,start:async(selected,options)=>{
    assert.equal(selected,state);
    assert.deepEqual(options,{force:true,startOnly:true,expectedPort:port});
    starts++;
    instance='fixture';
    ownerKey(credentials);
    // Credential files must be private; off Windows no directory ACL makes them so.
    writeFileSync(record,JSON.stringify({port,pid:process.pid,processIdentity:processIdentity(process.pid),root:checkout,identity:'fixture-code',instance}),{mode:0o600});
    return {started:true,port,instance,url:`http://127.0.0.1:${port}/`};
  }});
  instance='unrecorded';
  const wait=await check();
  assert.equal(wait.status,'waiting');
  assert.ok(wait.status==='waiting'&&wait.reason==='temporal-unavailable');
  assert.equal(starts,0);
  assert.equal(existsSync(checkout),false);
  ready=true;
  assert.equal((await check()).status,'started');
  const watcher=inspectWatchQueue(state);
  assert.deepEqual((await Promise.all([check(),check()])).map(result=>result.status),['running','running']);
  assert.equal(probes,2);
  assert.equal(starts,1);
  assert.deepEqual(inspectWatchQueue(state),watcher);
});

test('the autostart check retries with a bounded backoff until Temporal is reachable and logs each retry (#793)',async t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-ensure-retry-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const state=join(root,'state'),checkout=join(root,'checkout');
  mkdirSync(state);
  new FactoryStore(join(state,'factory.sqlite')).close();
  const temporal={mode:'existing' as const,address:'127.0.0.1:17233',namespace:'default'};
  let reachableAfter=3,probes=0,starts=0,clock=0;
  const slept:number[]=[],logged:string[]=[];
  const retry={delays:[2_000,4_000,8_000,30_000],budgetMs:40_000,now:()=>clock,
    sleep:async(ms:number)=>{slept.push(ms);clock+=ms;},log:(line:string)=>logged.push(line)};
  const check=()=>ensureServingDashboard(state,temporal,{env:{LOCALAPPDATA:root,CRUCIBLE_DASHBOARD_STATE:state},health:async()=>undefined,
    temporal:async()=>{probes++;return {reachable:probes>reachableAfter,namespace:probes>reachableAfter};}},
  {root:checkout,retry,start:async()=>{starts++;return {started:true,port:8240,instance:'fixture',url:'http://127.0.0.1:8240/'};}});
  assert.equal((await check()).status,'started','the run waits for Temporal instead of exiting');
  assert.deepEqual(slept,[2_000,4_000,8_000]);
  assert.equal(starts,1);
  assert.equal(logged.length,4);
  assert.match(logged[0]!,/Temporal at 127\.0\.0\.1:17233 in namespace default is unavailable; retry 1 in 2 s/);
  assert.match(logged[3]!,/reachable after 3 retries; starting the dashboard/);
  // A Temporal that stays down ends the run within its budget; the next scheduled run starts over.
  probes=0;reachableAfter=Infinity;slept.length=0;logged.length=0;clock=0;
  const wait=await check();
  assert.ok(wait.status==='waiting'&&wait.reason==='temporal-unavailable');
  assert.deepEqual(slept,[2_000,4_000,8_000],'the 30 s wait would pass the 40 s budget');
  assert.match(logged.at(-1)!,/still unavailable after 3 retries; the next scheduled run tries again/);
  assert.equal(starts,1);
  // The retry log goes to the state's dashboard folder.
  const log=autostartTemporalRetry(state);
  assert.deepEqual(log.delays,[2_000,4_000,8_000,15_000,30_000,30_000]);
  log.log('fixture line');
  assert.match(readFileSync(join(state,'dashboard','autostart.log'),'utf8'),/^\d{4}-\d\d-\d\dT.* fixture line\n$/);
});

test('a Verifier pass the Factory rejected for an invariant reads as that rejection, with each invariant next to the acceptance',()=>{
  const raw = {pass:true,summary:'Passed: the user approved floats.',criteria:[{met:true}],findings:[],evidence:[],
    invariants:[{index:1,status:'violated',evidence:'report.js parseFloat'},{index:6,status:'held'}]};
  const overruled = verdictView(raw,true)!;
  assert.equal(overruled.pass,false);
  assert.equal(overruled.summary,'Rejected by the Factory: architecture invariant 1 violated');
  assert.deepEqual(overruled.points,['Architecture invariant 1 violated: report.js parseFloat']);
  assert.equal(verdictView({...raw,invariants:[{index:1,status:'changed'}]},true)!.summary,'Rejected by the Factory: architecture invariant 1 changed without a recorded decision change');
  assert.equal(verdictView({...raw,invariants:[]},true)!.summary,'Rejected by the Factory: the verdict did not account for every architecture invariant');
  const view = goalView(goal({outcomes:[outcome({acceptance:['row placed'],events:[event('Working',9),event('Submitted',5),
    event('Rejected',3,'a/verifier',{verdict:overruled}),event('Working',2,'a/developer-repair-1')]})]}),NOW);
  assert.deepEqual(view.outcomes[0]!.invariants,[{index:1,status:'violated',name:'Invariant 1',evidence:'report.js parseFloat'},{index:6,status:'held',name:'Invariant 6'}]);
  assert.match(view.outcomes[0]!.pipeline.find(step=>step.state==='failed')!.verdict!.summary,/invariant 1 violated/);
});

const RULES = [{index:1,rule:'**Money is integer cents.** Amounts are stored as integer cents; floats appear only when formatting.'},
  {index:2,rule:'Every report row is derived from the same normalised ledger, which is built exactly once per run and never mutated after.'},
  {index:3,rule:'**Availability controls every decision.** Every decision pins a dataset version and UTC cutoff.'}];
test('each invariant is named by number and title from the rules its review received, broken ones first, and a finding reads the same',()=>{
  const raw = {pass:false,summary:'Rejected: floats in the summary.',findings:[],evidence:[],
    invariants:[{index:1,status:'held',evidence:'money.js keeps cents'},{index:2,status:'held'},{index:3,status:'violated',evidence:'registry.py:310 backdates'}]};
  const view = verdictView(raw,false,RULES)!;
  assert.deepEqual(view.invariants!.map(item=>[item.name,item.status]),[
    ['Invariant 3: Availability controls every decision','violated'],['Invariant 1: Money is integer cents','held'],
    // Without a bold title, the first sentence, cut near 60 characters at a word.
    ['Invariant 2: Every report row is derived from the same normalised…','held']]);
  assert.equal(view.invariants![1]!.rule,'Money is integer cents. Amounts are stored as integer cents; floats appear only when formatting.');
  assert.equal(view.invariants![1]!.evidence,'money.js keeps cents');
  // Without the rules the review received, the number alone: no title is guessed.
  assert.deepEqual(verdictView(raw)!.invariants!.map(item=>[item.name,item.title,item.rule]),
    [['Invariant 3',undefined,undefined],['Invariant 1',undefined,undefined],['Invariant 2',undefined,undefined]]);
  // A pass the Factory overruled cites the rule the way the repair view does.
  const overruled = verdictView({...raw,pass:true,summary:'Passed.'},true,RULES)!;
  assert.deepEqual(overruled.points,['Invariant 3 (Availability controls every decision) violated: registry.py:310 backdates']);
  const ticketView = goalView(goal({outcomes:[outcome({events:[event('Working',9),event('Submitted',5),event('Rejected',3,'a/verifier',{verdict:overruled})],
    receipt:{status:'Blocked'},stop:{findings:[`Architecture invariant 3 ("${RULES[2]!.rule}") is violated. Evidence: registry.py:310 backdates`]}})],status:'COMPLETED'}),NOW).outcomes[0]!;
  assert.equal(ticketView.reviews!.at(-1)!.rule,ticketView.invariants![0]!.name,'the checklist and the review name the rule identically');
});

test('a ticket shows each judged invariant with its scope and the invariants left out of its scope; reports on those are ignored',async()=>{
  const {runInNewContext} = await import('node:vm');
  const supplied = [{index:1,rule:'**Money is integer cents.** Amounts are cents.'},{index:2,rule:'**One ledger.** Built once.',scope:['src/ledger/']}];
  const omitted = [{index:3,title:'Reports read one snapshot.',scope:['src/reports/','report.ts']}];
  const input = 'Role text'+ROLE_ASSIGNMENT+JSON.stringify({role:'verifier',architecture:{invariants:supplied,outOfScope:{count:1,invariants:omitted,rule:'r'}}})+ROLE_EVIDENCE+' ...';
  const raw = {pass:true,summary:'Passed.',criteria:[{met:true}],findings:[],evidence:[],
    invariants:[{index:1,status:'held'},{index:2,status:'held',evidence:'append only'},{index:3,status:'violated',evidence:'noticed'}]};
  const view = verdictView(raw,false,supplied,input)!;
  assert.deepEqual(view.invariants!.map(item=>[item.index,item.status,item.scope]),[[1,'held',undefined],[2,'held',['src/ledger/']]],
    'the out-of-scope report is ignored, as the Factory ignores it');
  assert.deepEqual(view.outOfScope,omitted);
  // A rejected pass keeps the same reading: only in-scope reports can break it.
  const overruled = verdictView({...raw,invariants:[{index:2,status:'violated'},{index:3,status:'violated'}]},true,supplied,input)!;
  assert.equal(overruled.summary,'Rejected by the Factory: architecture invariant 2 violated');
  assert.deepEqual(overruled.outOfScope,omitted);
  const ticket = goalView(goal({outcomes:[outcome({acceptance:['row placed'],events:[event('Working',9),event('Submitted',5),
    event('Verified',3,'a/verifier',{verdict:view})]})]}),NOW).outcomes[0]!;
  assert.deepEqual(ticket.invariants!.map(item=>item.scope),[undefined,['src/ledger/']]);
  assert.deepEqual(ticket.invariantsOutOfScope,omitted);
  // The renderer names the scope in the row and lists the rules left out.
  class Element {
    children:(Element|string)[] = []; tag:string;
    constructor(tag:string) {this.tag = tag;}
    setAttribute() {} addEventListener() {}
    append(...children:unknown[]) {this.children.push(...children.map(value=>value instanceof Element?value:String(value)));}
    get text():string {return this.children.map(child=>child instanceof Element?child.text:child).join(' ');}
  }
  const source = readFileSync(new URL('../tools/dashboard/dashboard.js',import.meta.url),'utf8');
  const helper = source.slice(source.indexOf('function h('),source.indexOf('const external'));
  const marks = source.slice(source.indexOf('const INVARIANT ='),source.indexOf('\n',source.indexOf('const INVARIANT =')));
  const list = source.slice(source.indexOf('/** Scoped invariants the ticket left out'),source.indexOf('function checkTimeLine('));
  const render = (items:unknown,left:unknown) => runInNewContext(`${helper}\n${marks}\n${list}\ninvariantList(items,undefined,'o',left);`,{
    document:{createElement:(tag:string)=>new Element(tag)},items,left,asOf:()=>'',clock:()=>'',
    kept:(_key:string,attributes:unknown,...children:unknown[])=>runInNewContext(`${helper}\nh('details',attributes,...children)`,{document:{createElement:(tag:string)=>new Element(tag)},attributes,children}),
  }) as Element|null;
  const shown = render(ticket.invariants,ticket.invariantsOutOfScope)!.text;
  assert.match(shown,/Scope:\s+src\/ledger\//);
  assert.match(shown,/1 out of scope for this ticket: 3 Reports read one snapshot\. \(src\/reports\/, report\.ts\)/);
  assert.match(render([],omitted)!.text,/No invariant applies to this ticket's changes\.[\s\S]*1 out of scope/);
  assert.equal(render([],undefined),null);
});

test('the invariant titles are bound to the review: its retained input first, else ARCHITECTURE.md at the reviewed candidate, else none',async()=>{
  const {reviewedInvariants} = await import('../src/dashboard/dashboard-data.ts');
  const {ROLE_ASSIGNMENT,ROLE_EVIDENCE} = await import('../src/checks/invariant-verdict.ts');
  const root = mkdtempSync(join(tmpdir(),'hf-dashboard-invariants-'));
  try {
    const repo = join(root,'repo'), git = (...args:string[]) => execFileSync('git',['-C',repo,'-c','user.name=t','-c','user.email=t@t.invalid',...args],{encoding:'utf8'}).trim();
    mkdirSync(repo);git('init','-q');
    const document = (title:string) => '# App\n\n## Invariants\n\n1. **'+title+'.** Amounts are cents.\n2. **One ledger.** Built once.\n\n## Other\n\nText.\n';
    writeFileSync(join(repo,'ARCHITECTURE.md'),document('Money is integer cents'));
    git('add','.');git('commit','-q','-m','first');
    const candidate = git('rev-parse','HEAD');
    // Today's file says something else: titles must not come from it.
    writeFileSync(join(repo,'ARCHITECTURE.md'),document('Money is a float now'));
    git('commit','-qam','later');
    const verifier = join(root,'verifier');mkdirSync(verifier);
    const supplied = [{index:1,rule:'**What the Verifier saw.** Exactly this text.'}];
    writeFileSync(join(verifier,'invocation.json'),JSON.stringify({directory:verifier,stdin:'Role text'+ROLE_ASSIGNMENT+JSON.stringify({role:'verifier',architecture:{invariants:supplied}})+ROLE_EVIDENCE+' ...'}));
    assert.deepEqual(reviewedInvariants(verifier,candidate,repo),supplied,'the retained input wins over any document');
    const lost = join(root,'lost');mkdirSync(lost);
    assert.deepEqual(reviewedInvariants(lost,candidate,repo).map(item=>item.rule),['**Money is integer cents.** Amounts are cents.','**One ledger.** Built once.'],
      'without the input, the document at the candidate, not the file on disk');
    assert.deepEqual(reviewedInvariants(lost,undefined,repo),[],'no candidate: nothing guessed');
    assert.deepEqual(reviewedInvariants(lost,'0123456789abcdef0123456789abcdef01234567',repo),[],'an unknown commit: nothing guessed');
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('a delivered outcome carries its check time per tier, budget warnings and flaky checks from its retained receipts',async()=>{
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-check-time-'));
  try {
    const outcomeDir = join(state,'native','i1','artifacts','temporal-1','o1');
    for (const [name,code,ms] of [['developer/check-0',1,5000],['developer-repair-1/check-0',0,200_000]] as const) {
      mkdirSync(join(outcomeDir,name),{recursive:true});
      writeFileSync(join(outcomeDir,name,'invocation.json'),JSON.stringify({cwd:join(state,'c','abc'),checkWorkspace:'clean',checkAdmission:{candidate:'c1',base:'b'}}));
      writeFileSync(join(outcomeDir,name,'result.json'),JSON.stringify({exitCode:code,verificationTiming:{runMs:ms}}));
    }
    const {checkRuns,checkTiming} = await import('../src/checks/check-budget.ts');
    const runs = checkRuns(outcomeDir);
    assert.deepEqual(runs.map(({cwd,checkWorkspace})=>[cwd,checkWorkspace]),Array.from({length:2},()=>[join(state,'c','abc'),'clean']));
    const timing = checkTiming(runs,[{name:'npm test'}],undefined,'c1');
    assert.equal(timing.fast,200);assert.deepEqual(timing.flaky,['npm test']);
    assert.deepEqual(timing.over,['over budget: fast checks 3 min 20 s (budget 2 min)']);
    const view = goalView(goal({status:'COMPLETED',closedAt:at(0),outcomes:[outcome({receipt:{status:'Delivered'},
      events:[event('Working',9),event('Delivered',1)],checkTime:{...timing,trend:[{fast:200}]}})]}),NOW);
    assert.deepEqual(view.outcomes[0]!.checkTime?.over,['over budget: fast checks 3 min 20 s (budget 2 min)']);
  } finally {rmSync(state,{recursive:true,force:true});}
});

test('a paused goal counts its time from the pause, not from the step it was in',()=>{
  const view = goalView(goal({paused:'user',pausedAt:at(2),outcomes:[outcome({events:[event('Working',40)]})]}),NOW);
  assert.equal(view.step,'Paused');
  assert.equal(view.since,at(2));
});

test('the dashboard distinguishes a pending user pause from a confirmed pause',async()=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-pause-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try {
    store.registerProject({id:'p',repo:state,target:'main',checks:[]});
    const created=store.createIntake('p','Test pause',{brief:{outcome:'Test pause',acceptance:['paused'],dependencies:[]},backend:null});
    const runId='01a21c6f-d98d-7eb4-bd66-084d9404f44d';
    const intake={...created,temporalAdmission:{revision:0,namespace:'default',taskQueue:'q',fingerprint:'f',workflowId:'goal',runId}};
    const data=new DashboardData(state,'http://localhost:8233/');
    for(const [controlPhase,expected] of [['Pausing','pausing'],['Paused','user']] as const){
      data.reports.set(runId,{value:{status:'RUNNING',runId,receipts:[],paused:true,pausedByUser:true,controlPhase}});
      assert.equal((await data.goalFacts(store,intake,'testbed')).paused,expected);
    }
  } finally {store.close();rmSync(state,{recursive:true,force:true});}
});

test('a pause carried into a dispatched outcome appears without pausing its goal or queued sibling',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-outcome-pause-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'p',repo:state,target:'main',checks:[]});
  const created=store.createIntake('p','Control two outcomes',{backend:null});
  const runId='01a21c6f-d98d-7eb4-bd66-084d9404f44d';
  const intake={...created,plan:['alpha','beta'].map(key=>({key,outcome:key,acceptance:[key],covers:[],dependencies:[]})),
    temporalAdmission:{revision:0,namespace:'default',taskQueue:'q',fingerprint:'f',workflowId:'goal',runId}};
  const data=new DashboardData(state,'http://localhost:8233/');
  const child={key:'alpha',workflowId:'goal/outcome/alpha',runId:'child-run',revision:0,controlRevision:2,paused:true,events:[]};
  data.reports.set(runId,{value:{status:'RUNNING',runId,receipts:[],controlPhase:'Running',progress:[child]}});
  const during=await data.goalFacts(store,intake,'testbed');
  assert.equal(during.paused,undefined);
  assert.deepEqual(goalView(during,NOW).outcomes.map(({key,state,step})=>({key,state,step})),[
    {key:'alpha',state:'waiting',step:'Paused'},
    {key:'beta',state:'queued',step:'Waiting to start'},
  ]);
  data.reports.set(runId,{value:{status:'RUNNING',runId,receipts:[],controlPhase:'Running',
    progress:[{...child,paused:false,revision:1,controlRevision:3}]}});
  const resumed=goalView(await data.goalFacts(store,intake,'testbed'),NOW);
  assert.equal(resumed.outcomes.find(item=>item.key==='alpha')?.state,'running');
  assert.equal(resumed.outcomes.find(item=>item.key==='beta')?.state,'queued');
});

test('a Codex command waiting for approval reads as waiting on the owner, not as a busy Developer',()=>{
  const view = goalView(goal({outcomes:[outcome({events:[event('Working',20),
    event('Waiting',3,'a/developer',{detail:'Command approval needed: git push origin main (outside the sandbox)'})]})]}),NOW);
  assert.equal(view.state,'waiting');
  assert.match(view.step,/Waiting: Command approval needed: git push origin main/);
  assert.equal(view.needsYou,true);
});

test('a pending request in a delegated team member is found, answered by a superagent with owner authority, and the latest Codex activity is the tail',async()=>{
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-approval-'));
  const store = new FactoryStore(join(state,'factory.sqlite'));
  const queue = new WatchQueue(state);
  try {
    store.registerProject({id:'p',repo:state,target:'main',checks:[]});
    const created = store.createIntake('p','Pin uv',{brief:{outcome:'Pin uv.',acceptance:['pinned'],dependencies:[]},backend:null});
    const intake = {...created,temporalAdmission:{revision:0,namespace:'default',taskQueue:'q',fingerprint:'f',workflowId:'goal',runId:'01a21c6f-d98d-7eb4-bd66-084d9404f44b'}};
    const root = join(state,'native',intake.id,'artifacts','temporal-1','outcome');
    // A team member two delegation levels down, deeper than any fixed scan depth.
    const lead = join(root,'developer'), member = join(root,'team','job-1','team','job-2','developer');
    for (const [directory,id] of [[lead,'lead'],[member,'member']] as const) {
      mkdirSync(directory,{recursive:true});
      writeFileSync(join(directory,'invocation.json'),JSON.stringify({id,backend:{cli:id==='lead'?'claude':'codex'}}));writeFileSync(join(directory,'started.json'),JSON.stringify({startedAt:at(30)}));
    }
    writeFileSync(join(lead,'stdout.log'),JSON.stringify({type:'assistant.message',data:{content:'Submitted candidate 57cebeb'}})+'\n');
    utimesSync(join(lead,'stdout.log'),new Date(NOW-60*60_000),new Date(NOW-60*60_000));
    writeFileSync(join(member,'codex-events.jsonl'),JSON.stringify({method:'item/started',params:{threadId:'t',item:{type:'commandExecution',command:'python -c "print(1)"'}}})+'\n');
    const command = '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "python -c \\"import urllib\\""';
    const deadline = new Date(Date.now()+28*60_000).toISOString(); // Real time: the answer is checked against the clock.
    writeFileSync(join(member,'native-approvals.json'),JSON.stringify({version:1,invocation:'member',requests:[{invocation:'member',thread:'t',turn:'u',item:'i',requestId:0,
      method:'item/commandExecution/requestApproval',status:'pending',command,cwd:member,reason:'Fetch PyPI metadata',observedAt:at(2),waitUntil:deadline}]}));
    const data = new DashboardData(state,process.env.HERDR_TEMPORAL_UI??'http://localhost:8233/');
    data.health = {value:{runs:new Set([intake.temporalAdmission.runId])}};
    data.reports.set(intake.temporalAdmission.runId,{value:{status:'RUNNING',runId:intake.temporalAdmission.runId,receipts:[],
      progress:[{key:'outcome',workflowId:'goal/outcome',runId:'child',revision:0,controlRevision:0,paused:false,
        events:[{stage:'Working',sequence:1,revision:0,invocation:'lead',directory:lead},{stage:'Submitted',sequence:2,revision:0,invocation:'lead',directory:lead}]}]}});
    const facts = await data.goalFacts(store,intake,'testbed');
    const [only] = facts.outcomes;
    assert.deepEqual(only!.approval,{invocation:'member',thread:'t',requestId:0,method:'item/commandExecution/requestApproval',role:'Developer',
      command,cwd:member,reason:'Fetch PyPI metadata',at:at(2),until:deadline});
    assert.equal(facts.permission,'mixed');
    assert.deepEqual([only!.tail?.text,only!.tail?.command],['Running a command','python -c "print(1)"'],'the newest worker activity, not the lead\'s hour-old final message');
    const view = goalView(facts);
    assert.equal(view.needsYou,true);
    assert.deepEqual(view.actions.slice(0,2),['approve','decline']);
    assert.match(view.reason!,/Developer asks:.*powershell\.exe.*Fetch PyPI metadata/);
    store.updateIntake(intake.id,created.revision,{temporalAdmission:intake.temporalAdmission});
    const {hashSuperagentToken,superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
    const name='lookout',token='sa_'+randomBytes(32).toString('base64url'),{superagents}=queue;
    queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),
      events:['needs-owner'],...superagentDefaults});
    const run=cliDouble(state,{},token,queue.state);
    const dashboard=(current:typeof view)=>({...context,at:new Date().toISOString(),needsYou:[current],running:[],recent:[],drafts:[],history:[],banners:[]});
    const claimApproval=(current:typeof view)=>{
      const sample=dashboard(current),observation=watchObservation(sample);
      const approval=observation.candidates.find(candidate=>candidate.holdType==='worker');
      assert.ok(approval);
      queue.observe(observation);
      const entry=superagents.snapshot().events.find(row=>row.status==='pending'&&row.event.reason==='A worker needs approval.');
      assert.ok(entry);
      const id=entry.event.id,claim=run(['superagent','claim',id],name);
      assert.equal(claim.status,0,claim.stderr);
      return id;
    };
    const {approvalAnswerPath} = await import('../src/guard/native-command-approvals.ts');
    const {readFileSync} = await import('node:fs');
    const requests = (extra:object) => JSON.stringify({version:1,invocation:'member',requests:[{invocation:'member',thread:'t',turn:'u',item:'i',requestId:'late',
      method:'item/commandExecution/requestApproval',status:'pending',command:'x',cwd:member,observedAt:at(40),waitUntil:deadline,...extra}]});
    // A superagent with owner authority for the project approves a worker prompt as the owner (#929, #904); the dashboard only shows it (#976).
    writeFileSync(join(member,'native-approvals.json'),requests({requestId:'sa'}));
    const third=claimApproval(goalView(await data.goalFacts(store,store.intake(intake.id) as typeof intake,'testbed')));
    const decision=join(state,'approve.json');
    writeFileSync(decision,JSON.stringify({answer:'approve',reason:'The owner asked.'}));
    const outside=run(['superagent','answer',third,decision],name);
    assert.equal(outside.status,1,outside.stdout);
    assert.match(outside.stderr,/Answering a worker prompt needs owner authority for project p/);
    superagents.permissions(name,['owner'],[],{project:'p'});
    // A refusal releases the claim; the superagent claims again before its next answer.
    const reclaim=()=>assert.equal(run(['superagent','claim',third],name).status,0);
    reclaim();
    writeFileSync(join(state,'free.json'),JSON.stringify({decision:'Run it.',reason:'The owner asked.'}));
    assert.match(run(['superagent','answer',third,join(state,'free.json')],name).stderr,/\{"answer":"approve"\} or \{"answer":"decline"\}/);
    reclaim();
    const approved=run(['superagent','answer',third,decision],name);
    assert.equal(approved.status,0,approved.stderr);
    assert.equal(JSON.parse(readFileSync(approvalAnswerPath(member,'t','sa'),'utf8')).decision,'accept');
    assert.ok(superagents.log(name).some(row=>row.event===third&&row.action==='approve'&&row.authority==='owner'));
  } finally {queue.close();store.close();rmSync(state,{recursive:true,force:true});}
});

test('a Codex worker\'s tail follows its retained event journal, not the final message of an earlier turn',async()=>{
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-codex-tail-'));
  const store = new FactoryStore(join(state,'factory.sqlite'));
  try {
    store.registerProject({id:'p',repo:state,target:'main',checks:[]});
    const created = store.createIntake('p','Adopt the engine',{brief:{outcome:'Adopt the engine.',acceptance:['adopted'],dependencies:[]},backend:null});
    const intake = {...created,temporalAdmission:{revision:0,namespace:'default',taskQueue:'q',fingerprint:'f',workflowId:'goal',runId:'01a21c6f-d98d-7eb4-bd66-084d9404f44c'}};
    const developer = join(state,'native',intake.id,'artifacts','temporal-1','outcome','developer');
    mkdirSync(developer,{recursive:true});
    writeFileSync(join(developer,'invocation.json'),'{}');writeFileSync(join(developer,'started.json'),JSON.stringify({startedAt:at(240)}));
    // Codex writes stdout.log at the end of a turn; this one is hours old.
    writeFileSync(join(developer,'stdout.log'),JSON.stringify({type:'assistant.message',data:{content:JSON.stringify({candidate:'57cebeb0'})}})+'\n');
    utimesSync(join(developer,'stdout.log'),new Date(Date.now()-3*3600_000),new Date(Date.now()-3*3600_000));
    const event = (method:string,item:unknown) => JSON.stringify({method,params:{threadId:'t',turnId:'u',item}})+'\n';
    writeFileSync(join(developer,'codex-events.jsonl'),
      event('item/completed',{type:'agentMessage',id:'m',text:'Submitted candidate 57cebeb.'})+
      event('item/started',{type:'fileChange',id:'f',changes:[{path:'C:/w/work/src/engine.py'}]})+
      event('item/started',{type:'commandExecution',id:'c',command:'"C:\WINDOWS\powershell.exe" -Command \'uv run pytest -q\''})+
      JSON.stringify({method:'item/commandExecution/outputDelta',params:{threadId:'t',itemId:'c',delta:'....'}})+'\n'+'{"partial":');
    const data = new DashboardData(state,'http://localhost:8233/');
    data.health = {value:{runs:new Set([intake.temporalAdmission.runId])}};
    data.reports.set(intake.temporalAdmission.runId,{value:{status:'RUNNING',runId:intake.temporalAdmission.runId,receipts:[],
      progress:[{key:'outcome',workflowId:'goal/outcome',runId:'child',revision:0,controlRevision:0,paused:false,
        events:[{stage:'Working',sequence:1,revision:0,invocation:'developer',directory:developer}]}]}});
    const [only] = (await data.goalFacts(store,intake,'testbed')).outcomes;
    assert.deepEqual([only!.tail?.role,only!.tail?.text,only!.tail?.command],['Developer','Running tests','uv run pytest -q']);
    assert.ok(Date.parse(only!.tail!.at!)>Date.now()-60_000,'the tail is timed by the journal\'s last write');
    const usage={graphCalls:3,shellReads:12,nativeReads:1,graphToShellRatio:0.25};
    writeFileSync(join(developer,'result.json'),JSON.stringify({id:'developer',exitCode:0,codebaseMemoryUsage:usage}));
    const completed=goalView(await data.goalFacts(store,intake,'testbed'));
    assert.deepEqual(completed.outcomes[0]!.codebaseMemoryUsage,usage);

    const verifier=join(dirname(developer),'verifier');
    mkdirSync(verifier);
    const developerUsage={...usage,graphCompleted:2,graphFailed:1,graphRestarts:1,shellFallbackReads:6,graphReady:true};
    const verifierUsage={graphCalls:2,shellReads:8,nativeReads:0,graphToShellRatio:0.25,
      graphCompleted:2,graphFailed:0,graphRestarts:1,shellFallbackReads:0,graphReady:true};
    writeFileSync(join(developer,'result.json'),JSON.stringify({id:'developer',exitCode:0,codebaseMemoryRole:'developer',codebaseMemoryUsage:developerUsage}));
    writeFileSync(join(verifier,'started.json'),JSON.stringify({id:'verifier',startedAt:at(250)}));
    writeFileSync(join(verifier,'codebase-memory-lifecycle.jsonl'),JSON.stringify({event:'restart',at:255})+'\n');
    const report=data.reports.get(intake.temporalAdmission.runId)!.value!;
    report.progress![0]!.events.push(
      {stage:'Submitted',sequence:2,revision:0,invocation:'developer',directory:developer},
      {stage:'Verifying',sequence:3,revision:0,invocation:'verifier',directory:verifier},
      {stage:'Verified',sequence:4,revision:0,invocation:'verifier',directory:verifier});
    const active=goalView(await data.goalFacts(store,intake,'testbed')).outcomes[0]!;
    assert.equal(active.codebaseMemoryUsageByRole?.verifier?.graphRestarts,1);
    writeFileSync(join(verifier,'result.json'),JSON.stringify({id:'verifier',exitCode:0,codebaseMemoryRole:'verifier',codebaseMemoryUsage:verifierUsage}));
    const goal=goalView(await data.goalFacts(store,intake,'testbed'));
    const ticket=goal.outcomes[0]!;
    assert.deepEqual(ticket.codebaseMemoryUsage,{graphCalls:5,shellReads:20,nativeReads:1,graphToShellRatio:0.25,
      graphCompleted:4,graphFailed:1,graphRestarts:2,shellFallbackReads:6,readyRuns:2,unusedRuns:0});
    const perRole=(record:Record<string,unknown>)=>{const {graphReady:_,...rest}=record;return {...rest,readyRuns:1,unusedRuns:0};};
    assert.deepEqual(ticket.codebaseMemoryUsageByRole,{developer:perRole(developerUsage),verifier:perRole(verifierUsage)});
    assert.deepEqual(goal.codebaseMemoryUsage,ticket.codebaseMemoryUsage);
    assert.deepEqual(goal.codebaseMemoryUsageByRole,ticket.codebaseMemoryUsageByRole);
    for (const [directory,id,count] of [[developer,'developer',2],[verifier,'verifier',1]] as const) {
      const guard = join(directory,'mvp-guard');mkdirSync(guard);
      const event = {type:'tool.read_denied',invocation:id,reason:'Read scope requires a known pipeline reader'};
      writeFileSync(join(guard,'events.jsonl'),(JSON.stringify({...event,observed:true})+'\n').repeat(count)+JSON.stringify(event)+'\n');
    }
    const observed = goalView(await data.goalFacts(store,intake,'testbed'));
    assert.equal(observed.outcomes[0]?.observedGuardDenials,3);
    assert.equal(observed.needsYou,goal.needsYou);
    assert.equal(observed.outcomes[0]?.state,ticket.state);
  } finally {store.close();rmSync(state,{recursive:true,force:true});}
});

const codexCommand = (command:string) => JSON.stringify({method:'item/started',
  params:{item:{type:'commandExecution',command}}})+'\n';
const codexBurst = JSON.stringify({method:'item/commandExecution/outputDelta',
  params:{delta:'x'.repeat(64*1024)}}).concat('\n').repeat(80);

test('the Codex journal catches up over multiple refreshes without skipping activity inside output bursts',()=>{
  const directory = mkdtempSync(join(tmpdir(),'hf-codex-burst-'));
  const journal = join(directory,'codex-events.jsonl');
  // The raw command identifies which record the reader is on; the description alone would read the same for all of them.
  const tail = () => {const log = codexLog(directory);return log?.command ? 'Running '+log.command : log?.now;};
  const catchUp = (previous:string,next:string) => {
    for(let refresh=0;refresh<32;refresh++){
      const activity=tail();
      if(activity===next)return;
      assert.equal(activity,previous);
    }
    assert.fail('The journal never reached '+next);
  };
  try {
    writeFileSync(journal,codexCommand('before')+codexBurst+codexCommand('inside')+codexBurst);
    assert.equal(tail(),'Running before','the first refresh has bounded work');
    catchUp('Running before','Running inside');
    // Finish reading the old burst, then append more than one window between polls.
    for(let refresh=0;refresh<32;refresh++)assert.equal(tail(),'Running inside');
    appendFileSync(journal,codexBurst+codexCommand('after')+codexBurst);
    assert.equal(tail(),'Running inside');
    catchUp('Running inside','Running after');
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('the Codex journal joins partial UTF-8 records and restarts after truncation or replacement',()=>{
  const directory = mkdtempSync(join(tmpdir(),'hf-codex-replace-'));
  const journal = join(directory,'codex-events.jsonl');
  // The raw command identifies which record the reader is on; the description alone would read the same for all of them.
  const tail = () => {const log = codexLog(directory);return log?.command ? 'Running '+log.command : log?.now;};
  try {
    const command = Buffer.from(codexCommand('echo café'));
    const split = command.indexOf(0xc3)+1;
    writeFileSync(journal,Buffer.concat([Buffer.from(codexCommand('previous')),command.subarray(0,split)]));
    assert.equal(tail(),'Running previous');
    appendFileSync(journal,command.subarray(split));
    assert.equal(tail(),'Running echo café');
    writeFileSync(journal,codexCommand('short'));
    assert.equal(tail(),'Running short');
    writeFileSync(journal,codexCommand('regrown after truncate')+codexBurst.slice(0,65536));
    assert.equal(tail(),'Running regrown after truncate');
    renameSync(journal,join(directory,'old.jsonl'));
    writeFileSync(journal,codexCommand('replacement')+codexBurst.slice(0,131072));
    assert.equal(tail(),'Running replacement');
    writeFileSync(journal,codexCommand('regrown now')+codexBurst.slice(0,131072));
    assert.equal(tail(),'Running regrown now','the same output bytes at the old offset can follow a different command');
    rmSync(journal);
    assert.equal(tail(),undefined);
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('the dashboard lists the launched worker models and omits completed invocations',async t=>{
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-model-'));
  const store = new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'p',repo:state,target:'main',checks:[]});
  const created = store.createIntake('p','Run a worker',{brief:{outcome:'Run a worker.',acceptance:['Done'],dependencies:[]},backend:null});
  const runId = '01a21c6f-d98d-7eb4-bd66-084d9404f44c';
  const intake = {...created,temporalAdmission:{revision:0,namespace:'default',taskQueue:'q',fingerprint:'f',workflowId:'goal',runId}};
  const root = join(state,'native',intake.id,'artifacts','temporal-0');
  const developer = join(root,'outcome','developer'), verifier = join(root,'aggregate','verifier');
  const backend = {cli:'codex',model:'captured-model',reasoning:'low'};
  for(const [directory,id,role] of [[developer,'d','developer'],[verifier,'v','verifier']]){
    mkdirSync(directory!,{recursive:true});
    writeFileSync(join(directory!,'invocation.json'),JSON.stringify({id,backend,agent:{role}}));
    writeFileSync(join(directory!,'started.json'),'{}');
  }
  writeFileSync(join(developer,'result.json'),'{}');
  const launched = {cli:'claude',model:'launched-model',reasoning:'medium'};
  writeFileSync(join(verifier,'backend-rebind.json'),JSON.stringify({version:1,id:'v',backend:launched,executable:'claude.exe',args:[]}));
  const data = new DashboardData(state,'http://localhost:8233/');
  data.health = {value:{runs:new Set([runId])}};
  data.reports.set(runId,{value:{status:'RUNNING',runId,receipts:[],invocations:[{id:'d',directory:developer},{id:'v',directory:verifier}]} });
  assert.deepEqual(goalView(await data.goalFacts(store,intake,'testbed')).workers,[{id:'v',role:'verifier',...launched}]);
});

test('dashboard project discovery includes the repository fallback config',async t=>{
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-project-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const {projectFile} = await import('../src/dashboard/dashboard-actions.ts');
  const repo=join(state,'repo'), file=join(repo,'.factory','project.json');
  mkdirSync(join(repo,'.factory'),{recursive:true});
  writeFileSync(file,'{}');
  assert.equal(projectFile(state,{id:'p',repo}),file);
});

test('a request too long to show in full can only be declined here, and its scopes and directory are shown',async()=>{
  const {pendingApprovals} = await import('../src/dashboard/dashboard-data.ts');
  const directory = mkdtempSync(join(tmpdir(),'hf-dashboard-long-'));
  try {
    const long = 'Write-Output ok; '.repeat(1300)+'Remove-Item -Recurse C:/important';
    writeFileSync(join(directory,'native-approvals.json'),JSON.stringify({version:1,invocation:'i',requests:[
      {invocation:'i',thread:'t',turn:'u',item:'a',requestId:1,method:'item/commandExecution/requestApproval',status:'pending',command:long,cwd:'C:/w/work',observedAt:at(1)},
      {invocation:'i',thread:'t',turn:'u',item:'b',requestId:2,method:'item/permissions/requestApproval',status:'pending',command:'Grant network access',scopes:'{"network":{"enabled":true}}',observedAt:at(1)}]}));
    const [tooLong,scoped] = pendingApprovals(directory);
    assert.deepEqual([tooLong!.truncated,tooLong!.declineOnly,tooLong!.cwd],[true,true,'C:/w/work']);
    assert.equal(scoped!.scopes,'{"network":{"enabled":true}}');assert.equal(scoped!.declineOnly,undefined);
    const view = goalView(goal({outcomes:[outcome({events:[event('Working',20)],approval:tooLong})]}),NOW);
    assert.ok(view.actions.includes('decline')&&!view.actions.includes('approve'));
    assert.match(view.next!,/too long to show here in full: answer it in the worker terminal/);
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('the view model names the stopped ticket, holds its dependents and gives one row per review with a plain verdict',async()=>{
  const {fixtureStates} = await import('./dashboard-fixtures.ts');
  const states = fixtureStates(NOW);
  const split = states['split-blocked']!.needsYou[0]!;
  assert.equal(split.step,'Blocked at #31');
  assert.equal(split.headline,'Blocked at #31 (repair cap, Invariant 3). #33 and #34 did not start.');
  assert.deepEqual(split.outcomes.map(item=>[item.ticket?.label,item.state]),[['#30','delivered'],['#31','blocked'],['#32','delivered'],['#33','held'],['#34','held']]);
  const held = split.outcomes[4]!;
  assert.deepEqual(held.waitsFor,['#31'],'a ticket two steps away names the ticket that actually stopped');
  assert.equal(held.step,'Not started: waits for #31');
  assert.match(held.reason!,/^#31 was stopped \(repair cap, Invariant 3\), so this ticket never started\. Nothing is wrong with it\.$/);
  assert.equal(states['split-blocked']!.needsYou.length,1,'dependents are not separate items that need the owner');
  const capped = states['repair-cap']!.needsYou[0]!.outcomes[0]!;
  assert.equal(capped.reviews!.length,6);
  assert.deepEqual(capped.repeated,{rule:'Invariant 3: Availability controls every decision',times:6});
  assert.deepEqual(capped.rules!.map(rule=>[rule.index,rule.title]),[[3,'Availability controls every decision']]);
  assert.match(capped.headline!,/^Blocked after 5 repair rounds: the Verifier rejected all 6 reviews for the same rule, Invariant 3 \(Availability controls every decision\)\. Last finding: registry_capture/);
  assert.ok(capped.reviews!.every(review=>review.rule==='Invariant 3: Availability controls every decision'&&!/\*\*|Every decision pins/.test(review.summary+(review.evidence??''))));
  assert.equal(new Set(capped.pipeline.filter(step=>step.name==='Verifier').map(step=>step.note)).size,6,'each round labels its own verdict');
  assert.equal(capped.reviewedAt,capped.reviews!.at(-1)!.end);
  assert.doesNotMatch(capped.reason!,/\*\*|Every decision pins/);
  const delivered = states['check-repair']!.history.find(goal=>goal.id==='c1')!;
  assert.equal(delivered.headline,'Delivered to main after 1 repair round.');
  assert.match(delivered.outcomes[0]?.reviews?.at(-1)?.summary??'',/the golden file now matches and both criteria hold/);
  const bare = goalView(goal({status:'COMPLETED',closedAt:at(1),outcomes:[outcome({events:[event('Working',10),event('Submitted',8),event('Verifying',8,'a/verifier'),
    event('Verified',6,'a/verifier',{verdict:verdictView({pass:true,summary:'Passed',criteria:[]})!}),event('Delivered',5)],receipt:{status:'Delivered'},deliveryMatch:'exact'})]}),NOW);
  assert.equal(bare.outcomes[0]!.headline,'Delivered to main.');
});

test('a diamond of held tickets names only the ticket that stopped',()=>{
  const held=(key:string,id:string,blockedBy:string[])=>outcome({key,ticket:ticket(id),dependencies:blockedBy,
    receipt:{status:'Blocked',blockedBy,reason:'Waiting for a prerequisite'}});
  const outcomes=[outcome({key:'root',ticket:ticket('30'),receipt:{status:'Blocked',reason:'Check failed'}}),
    held('a','31',['root']),held('b','32',['a']),held('c','33',['a']),held('d','34',['b','c'])];
  const view=goalView(goal({status:'COMPLETED',closedAt:at(3),outcomes}),NOW);
  assert.deepEqual(view.outcomes.find(item=>item.key==='d')?.waitsFor,['#30']);
});

test('a cancelled prerequisite holds its dependent while an independent sibling runs',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-cancelled-prerequisite-')),queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const outcomes=[
    outcome({key:'root',ticket:ticket('30'),cancelled:true,receipt:{status:'Blocked'}}),
    outcome({key:'next',ticket:ticket('31'),dependencies:['root'],receipt:{status:'Blocked',blockedBy:['root']}}),
    outcome({key:'sibling',ticket:ticket('32'),started:true}),
  ];
  queue.observe(watchObservation(dashboardView([],{...context,at:at(3)})));
  const running=goalView(goal({status:'RUNNING',outcomes}),NOW);
  const finished=goalView(goal({status:'COMPLETED',closedAt:at(1),
    outcomes:outcomes.map(item=>item.key==='sibling'?{...item,receipt:{status:'Delivered'}}:item)}),NOW);
  assert.deepEqual(Object.fromEntries(running.outcomes.map(({key,state})=>[key,state])),
    {root:'stopped',next:'held',sibling:'running'});
  assert.equal(running.outcomes.find(item=>item.key==='root')?.step,'Cancelled');
  const observation=(current:typeof running)=>watchObservation(dashboardView([current],context));
  assert.deepEqual(observation(running).candidates.filter(row=>row.event.kind==='needs-owner').map(row=>row.event.ticket),['#31']);
  for(const current of [running,finished,finished])queue.observe(observation(current));
  assert.equal(queue.wakeEventsAfter(0).events.filter(row=>row.kind==='needs-owner').length,1);
});

test('the view model gives each ticket a phase, its dependencies by key, and each rerun its run number',async()=>{
  const {fixtureStates} = await import('./dashboard-fixtures.ts');
  const states = fixtureStates(NOW);
  const blocked = states['split-blocked']!.needsYou[0]!;
  assert.deepEqual(blocked.outcomes.map(item=>[item.key,item.phase,item.dependsOn]),[['base','delivered',undefined],['registry','blocked',['base']],
    ['feed','delivered',['base']],['coverage','not-started',['registry','feed']],['report','not-started',['coverage']]]);
  const partly = states['split-partly']!;
  assert.deepEqual(partly.running.find(goal=>goal.id==='s2')!.outcomes.map(item=>item.phase),['delivered','repairing','delivered','waits-for-ticket','waits-for-ticket']);
  assert.equal(partly.needsYou.find(goal=>goal.id==='x1')!.outcomes[0]!.phase,'external-wait');
  const runs = states.reruns!;
  const all = [...runs.running,...runs.needsYou,...runs.history];
  const run = (id:string) => all.find(goal=>goal.id===id)!;
  assert.deepEqual([run('s3-old').run,run('s3-cancel').run,run('s3').run,run('s2').run],[undefined,2,3,4]);
  assert.equal(run('s3').reruns,'s3-cancel');
});

test('a ticket waiting for a re-check uses the owner state and keeps its repair causes',()=>{
  const reason = 'Its full check (full) failed after a clean review, again on a re-run and after the Developer found no source change, so it looks environmental (another run holding a port, file or service). Re-check?';
  const stopped = outcome({key:'a',title:'Refresh Registry data',ticket:ticket('13'),needs:{kind:'recheck',reason},
    events:[event('Working',30),event('Submitted',25),event('Verified',20,'a/verifier'),event('NeedsOwner',5,'a/developer-repair-2',{detail:reason})],
    repairs:[{round:1,cause:'Check',findings:['Check failed after a passed review, and again on a re-run of the same candidate and base.']},
      {round:2,cause:'Check',findings:['Check failed after a passed review']},{round:3,cause:'Merge',findings:['Reconcile the candidate with the current target']}]});
  const running = outcome({key:'b',title:'Report',ticket:ticket('17'),events:[event('Working',3)]});
  const waiting = outcome({key:'c',title:'Dashboard',ticket:ticket('18'),dependencies:['a']});
  const view = goalView(goal({tickets:[ticket('13'),ticket('17'),ticket('18')],outcomes:[stopped,running,waiting]}),NOW);
  assert.equal(view.step,'Waiting for your decision');
  assert.equal(view.reason,reason);
  assert.equal(view.needsYou,true);
  assert.equal(view.actions[0],'recheck');
  assert.equal(view.recheck,'a');
  const ticketView = view.outcomes.find(item=>item.key==='a')!;
  assert.equal(ticketView.state,'waiting');assert.equal(ticketView.needsOwner,'recheck');
  assert.equal(ticketView.phase,'needs-owner','the graph says the ticket waits for you, not outside the Factory');
  assert.deepEqual(ticketView.repairKinds,{verifier:0,check:2,merge:1});
  assert.equal(view.pipeline.find(step=>step.name==='Tickets')!.state,'current','a running goal is not red because one ticket waits');
  const replan = goalView(goal({outcomes:[outcome({ticket:ticket('6'),needs:{kind:'replan',reason:'Needs re-planning: the Verifier has rejected 3 rounds for one class of finding (I3).'},
    events:[event('Working',10),event('NeedsOwner',1)]})]}),NOW);
  assert.equal(replan.step,'Waiting for your decision');
  assert.equal(replan.needsYou,true);
  assert.ok(!replan.actions.includes('recheck'));
});

test('a settled ticket keeps its step times: rebuilt events read them from the invocation receipts the workflow names, also for a copied state',()=>{
  const live = mkdtempSync(join(tmpdir(),'hf-settled-live-')), copy = mkdtempSync(join(tmpdir(),'hf-settled-copy-'));
  try {
    const native = join(live,'native','i1','artifacts');
    const receipt = (name:string,started:string,completed:string) => {
      const directory = join(native,'t',name);mkdirSync(directory,{recursive:true});
      writeFileSync(join(directory,'started.json'),JSON.stringify({id:'x-'+name,startedAt:started}));
      writeFileSync(join(directory,'result.json'),JSON.stringify({id:'x-'+name,completedAt:completed}));
      return directory;
    };
    const developer = receipt('developer','2026-11-28T21:26:12.812Z','2026-11-28T21:37:21.327Z');
    const verifier = receipt('verifier','2026-11-28T21:37:22.944Z','2026-11-28T21:38:58.083Z');
    // A finished outcome is rebuilt from the workflow result: its events carry no invocation ID or time.
    const rebuilt = [{sequence:1,revision:0,stage:'Working',invocation:'',directory:developer},{sequence:2,revision:0,stage:'Submitted',invocation:'',directory:developer},
      {sequence:3,revision:0,stage:'Verifying',invocation:'',directory:verifier},{sequence:4,revision:0,stage:'Verified',invocation:'',directory:verifier}];
    const data = new DashboardData(copy,'http://localhost:8233/');
    assert.equal(data.artifactRoot('i1'),join(copy,'native','i1','artifacts'));
    data.routeState = live;
    assert.equal(data.artifactRoot('i1'),native,'a copied state reads the artifacts the live workflow names');
    const events = timedEvents(data.artifactRoot('i1'),rebuilt);
    assert.deepEqual(events.map(event=>event.at),['2026-11-28T21:26:12.812Z','2026-11-28T21:37:21.327Z','2026-11-28T21:37:22.944Z','2026-11-28T21:38:58.083Z']);
    assert.deepEqual(timedEvents(join(copy,'native','i1','artifacts'),rebuilt).map(event=>event.at),[undefined,undefined,undefined,undefined],
      'outside its artifact root a receipt is not read');
  } finally {for (const directory of [live,copy]) rmSync(directory,{recursive:true,force:true});}
});

test('every waiting goal carries a need: what happened in one sentence and the ways out, the one primary first and the rare ones last',async()=>{
  const {needOf} = await import('../src/dashboard/dashboard-model.ts');
  const {fixtureStates} = await import('./dashboard-fixtures.ts');
  const states = fixtureStates(NOW);
  const labels = (need:ReturnType<typeof needOf>) => need!.suggestions.map(item=>item.label);
  const shape = (need:ReturnType<typeof needOf>) => {
    const list = need!.suggestions;
    assert.equal(list.filter(item=>item.primary).length,1,'exactly one primary');
    assert.ok(list[0]!.primary,'the primary comes first');
    const rare = list.findIndex(item=>item.rare);
    assert.ok(rare<0 || list.slice(rare).every(item=>item.rare),'the rare ones come last');
    const ask = list.findIndex(item=>item.label==='Ask the Orchestrator');
    assert.ok(ask<0 || list.slice(ask+1).every(item=>item.rare),'Ask the Orchestrator comes after the alternatives');
    for (const item of list) assert.ok(item.label.split(' ').length<=3,'a short label: '+item.label);
    assert.doesNotMatch(need!.summary,/\*\*|`/);
  };
  // An Orchestrator question: its quick replies, then a free answer, the discard behind More.
  const asked = goalView(goal({admitted:false,status:undefined,tickets:[],outcomes:[],lastSpeaker:'assistant',
    lastReply:'Suggested route: **architecture**. Reply proceed, skip, or name another route.',turns:[{at:at(6),end:at(5)}]}),NOW);
  const question = needOf(asked)!;shape(question);
  assert.equal(question.kind,'question');
  assert.equal(question.summary,'The Orchestrator asks: Suggested route: architecture.');
  assert.deepEqual(labels(question),['Proceed','Skip route','Answer','Discard']);
  assert.deepEqual(question.suggestions.slice(0,2).map(item=>[item.action,item.text]),[['reply','proceed'],['reply','skip']]);
  assert.equal(question.suggestions.at(-1)!.rare,true);
  const settled = needOf(goalView(goal({admitted:false,status:undefined,tickets:[],outcomes:[],lastSpeaker:'assistant',ready:true,revision:2,
    lastReply:'Settled. Nothing starts until you say go.',turns:[{at:at(6),end:at(5)}]}),NOW))!;
  shape(settled);assert.deepEqual(labels(settled),['Start delivery','Answer','Discard']);
  // A worker approval prompt: approve or decline it in the superagent chat, or answer it in the terminal.
  const approval = states.approval!.needsYou[0]!.need!;shape(approval);
  assert.equal(approval.kind,'approval');
  // The line never approves blind: Review opens the exact command, directory and permissions; the answer is given in the superagent chat.
  assert.equal(approval.summary,'Developer on #24 asks to run a command.');
  assert.equal(approval.ticket,'#24');
  assert.deepEqual(labels(approval),['Review','Open terminal']);
  assert.ok(!approval.suggestions.some(item=>item.action==='approve'||item.action==='decline'));
  const permissions = {invocation:'i',thread:'t',requestId:0,method:'item/permissions/requestApproval',role:'Verifier',scopes:'{"network":true}',at:at(1)};
  const split = needOf(goalView(goal({tickets:[ticket('1'),ticket('2')],outcomes:[outcome({key:'a',ticket:ticket('1'),events:[event('Working',9)]}),
    outcome({key:'b',ticket:ticket('2'),events:[event('Working',5,'b/verifier')],approval:permissions})]}),NOW))!;
  assert.deepEqual([split.kind,split.ticket,split.summary],['approval','#2','Verifier on #2 asks for more permissions.'],'a split request names the ticket that asks');
  // A Re-check hold names the ticket and the cause; Re-check addresses that ticket.
  const reason = 'Its full check (full) failed after a clean review, again on a re-run, so it looks environmental. Re-check?';
  const recheck = needOf(goalView(goal({tickets:[ticket('13')],outcomes:[outcome({key:'a',ticket:ticket('13'),needs:{kind:'recheck',reason},
    events:[event('Working',30),event('NeedsOwner',5,'a/developer',{detail:reason})]})]}),NOW))!;
  shape(recheck);
  assert.deepEqual([recheck.kind,recheck.ticket],['re-check','#13']);
  assert.equal(recheck.summary,'#13 stopped: its full check (full) failed after a clean review, again on a re-run, so it looks environmental.');
  assert.deepEqual(recheck.suggestions.map(item=>[item.label,item.action,item.outcome]),[['Re-check','recheck','a'],['Ask the Orchestrator','compose',undefined]]);
  // Evidence no code change can produce: the owner decides, through the Orchestrator.
  const decision = needOf(goalView(goal({outcomes:[outcome({ticket:ticket('6'),needs:{kind:'decision',
    reason:'Owner decision needed: the only remaining finding is evidence that no candidate change can produce (F3: the 2019 filing is no longer served). Accept an alternative proof by amending the acceptance, or cancel the ticket.'},
    events:[event('Working',10),event('NeedsOwner',1)]})]}),NOW))!;
  shape(decision);
  assert.equal(decision.kind,'owner-decision');
  assert.match(decision.summary,/^#6 needs your decision: .*\(F3: the 2019 filing is no longer served\)\.$/);
  assert.deepEqual(decision.suggestions.map(item=>[item.label,item.action]),[['Decide','compose'],['Ask the Orchestrator','compose']]);
  assert.match(decision.suggestions[0]!.text!,/^Decide for #6 .*Accept an alternative proof/);
  // A repeated class of finding: re-plan or split, the class named and the latest findings in two lines.
  const replan = needOf(goalView(goal({outcomes:[outcome({ticket:ticket('6'),needs:{kind:'replan',
    reason:'Needs re-planning: the Verifier has rejected 3 rounds for one class of finding (Registry dates: boundary at the filing cutoff). Source repair stops here.'},
    events:[event('Working',10),event('NeedsOwner',1)]})]}),NOW))!;
  shape(replan);
  assert.equal(replan.kind,'re-planning');
  assert.equal(replan.summary,'#6 needs re-planning: the Verifier rejected 3 rounds for the same class: Registry dates: boundary at the filing cutoff.');
  assert.deepEqual(labels(replan),['Re-plan','Split ticket','Ask the Orchestrator']);
  assert.match(replan.suggestions[1]!.text!,/^Split #6 .*"Registry dates: boundary at the filing cutoff" is settled in its own ticket first\.$/);
  // Blocked after the same rule failed every review: re-planning leads, another unchanged run hides behind More.
  const capped = states['repair-cap']!.needsYou[0]!.need!;shape(capped);
  assert.equal(capped.kind,'blocked-after-repairs');
  assert.deepEqual(labels(capped),['Re-plan','Ask the Orchestrator','Run again unchanged','Dismiss']);
  assert.equal(capped.findings!.length,2,'the latest findings in two lines');
  assert.match(capped.summary,/^The Verifier rejected all 6 reviews for the same rule/);
  // Plainly blocked: run it again, or ask the Orchestrator; Dismiss behind More.
  const blocked = states.blocked!.needsYou[0]!.need!;shape(blocked);
  assert.deepEqual(labels(blocked),['Run again','Ask the Orchestrator','Dismiss']);
  for(const [reason,verifier] of [['The model returned an incomplete response twice.',true],
    ['The model returned an incomplete response after changing files.',false]] as const){
    const incomplete=needOf(goalView(goal({status:'COMPLETED',outcomes:[outcome({ticket:ticket('8'),
      receipt:{status:'Blocked',reason},...(verifier?{stop:{status:'unavailable',findings:[reason]}}:{})})]}),NOW))!;
    assert.equal(incomplete.kind,'blocked');
    assert.equal(incomplete.summary,reason);
    assert.deepEqual(labels(incomplete),['Run again','Ask the Orchestrator','Dismiss']);
  }
  assert.equal(states['split-blocked']!.needsYou[0]!.need!.ticket,'#31','a split request names the ticket that stopped');
  // A provider limit waits outside the Factory: it says so and offers nothing to press.
  const limit = states.limit!.running[0]!.need!;
  assert.deepEqual([limit.kind,limit.suggestions],['external-wait',[]]);
  assert.match(limit.summary,/^Waiting for provider limit, resumes ~\d\d:\d\d\. Nothing to do: it resumes by itself\.$/);
  // Plain running work needs nobody.
  assert.equal(states.running!.running[0]!.need,undefined);
});

test('a ticket with amendments and resumes reads in the order it ran: every attempt and verdict, holds for the owner as steps, counts from reviews',async()=>{
  const {earlierInvocations} = await import('../src/dashboard/dashboard-data.ts');
  // The workflow's own events begin at the second repair. Earlier invocations are only on disk.
  const root = mkdtempSync(join(tmpdir(),'hf-amendment-view-'));
  try {
    const native = join(root,'native','i24','artifacts');
    const run = join(native,'temporal-3','fixture-run');
    const base = 'verifier-repair-1-base-a1000001', resume1 = '-repair-2-resume-1-a1000002', resume2 = '-resume-2-a1000003';
    const day = (time:string) => '2024-06-14T'+time+'Z';
    const invocations:[string,string,string,string|undefined,{pass:boolean;summary:string}?][] = [
      ['developer','d0','06:42:35.674','06:55:55.386'],
      ['verifier','v0','06:55:58.004','06:58:59.542',{pass:false,summary:'The Registry scheduling regression passes, but feed discovery still requests releases whose publication field has no usable time zone.'}],
      ['developer-repair-1','d1','06:59:00.938','07:06:18.568'],
      [base,'v1','07:06:22.350','07:09:41.733',{pass:false,summary:'The repair closes round 1’s time-zone findings, but Feed discovery reads year 0026 as 2026.'}],
      ['developer-repair-2','a1000004','07:09:43.012','07:17:37.276'],
      [base+'-repair-2','c345cdef','07:17:39.714','07:20:28.418',{pass:false,summary:'The repair fixes the padded-year cases, but Feed discovery still skips releases with an XML-encoded fold.'}],
      ['developer-repair-2-resume-1-a1000005','a1000005','07:28:43.935','07:40:04.505'],
      [base+resume1,'a1000002','07:40:06.333','07:43:41.690',{pass:false,summary:'The candidate fixes the three reported date cases, but XML extraction hides trailing text.'}],
      ['developer-repair-2-resume-1-a1000005-resume-2-a1000006','a1000006','07:45:15.849','07:55:58.799'],
      [base+resume1+resume2,'a1000003','07:56:03.466','08:00:12.944',{pass:true,summary:'Ticket #24 passes independent review.'}],
      ['developer-repair-3-resume-2','r3','08:01:43.717',undefined],
    ];
    for (const [name,id,start,end,verdict] of invocations) {
      const directory = join(run,name);
      mkdirSync(directory,{recursive:true});
      writeFileSync(join(directory,'started.json'),JSON.stringify({id,startedAt:day(start)}));
      if (end) writeFileSync(join(directory,'result.json'),JSON.stringify({id,completedAt:day(end)}));
      // A Developer that submitted names its candidate in its result.
      const result = verdict ?? (end && name.startsWith('developer') ? {candidate:id,summary:'Submitted.'} : undefined);
      if (result) writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',data:{content:JSON.stringify(result)}})+'\n');
    }
    const at = (name:string) => join(run,name);
    const hold = 'Needs re-planning: the Verifier has rejected 3 rounds for one class of finding (boundary). Source repair stops here.';
    const reported = [
      {stage:'Working',directory:at('developer-repair-2'),invocation:'a1000004'},{stage:'Submitted',directory:at('developer-repair-2'),invocation:'a1000004'},
      {stage:'Verifying',directory:at(base+'-repair-2'),invocation:'c345cdef'},{stage:'Rejected',directory:at(base+'-repair-2'),invocation:'c345cdef'},
      {stage:'Rejected',directory:at('developer-repair-2'),invocation:'a1000004'},{stage:'NeedsOwner',directory:at('developer-repair-2'),invocation:'a1000004',detail:hold},
      {stage:'Working',directory:at('developer-repair-2-resume-1-a1000005'),invocation:'a1000005'},{stage:'Submitted',directory:at('developer-repair-2-resume-1-a1000005'),invocation:'a1000005'},
      {stage:'Verifying',directory:at(base+resume1),invocation:'a1000002'},{stage:'Rejected',directory:at(base+resume1),invocation:'a1000002'},
      {stage:'Rejected',directory:at('developer-repair-2-resume-1-a1000005'),invocation:'a1000005'},
      {stage:'NeedsOwner',directory:at('developer-repair-2-resume-1-a1000005'),invocation:'a1000005',detail:hold.replace('3 rounds','4 rounds')},
      {stage:'Working',directory:at('developer-repair-2-resume-1-a1000005-resume-2-a1000006'),invocation:'a1000006'},
      {stage:'Submitted',directory:at('developer-repair-2-resume-1-a1000005-resume-2-a1000006'),invocation:'a1000006'},
      {stage:'Verifying',directory:at(base+resume1+resume2),invocation:'a1000003'},{stage:'Verified',directory:at(base+resume1+resume2),invocation:'a1000003'},
      {stage:'Checking',directory:at('check-0'),at:day('08:00:13.612'),invocation:'a1000006',check:{phase:'candidate' as const,position:1,total:1}},
      {stage:'CheckFailed',directory:at('check-0'),at:day('08:01:25.690'),invocation:'a1000006',detail:'Observed completed, exit code 1',check:{phase:'candidate' as const,position:1,total:1}},
      {stage:'Rejected',directory:at('developer-repair-2-resume-1-a1000005-resume-2-a1000006'),invocation:'a1000006'},
      // The current repair reports the invocation it resumes; its own receipt still gives its start.
      {stage:'Working',directory:at('developer-repair-3-resume-2'),invocation:'a1000004'},
    ];
    const timed = timedEvents(native,reported as unknown as Parameters<typeof timedEvents>[1]);
    const events = [...earlierInvocations(native,timed),...timed];
    assert.deepEqual(events.slice(0,6).map(event=>[event.stage,event.directory.split(/[\\/]/).at(-1)]),[
      ['Working','developer'],['Submitted','developer'],['Verifying','verifier'],['Rejected','verifier'],['Working','developer-repair-1'],['Submitted','developer-repair-1']]);
    const view = goalView(goal({tickets:[ticket('24')],outcomes:[outcome({ticket:ticket('24'),title:'Feed publication window',events})]}),NOW);
    const ticketView = view.outcomes[0]!;
    const steps = ticketView.pipeline.map(step=>[step.name,step.state,step.note??'']);
    assert.deepEqual(steps.map(step=>step[0]),['Developer','Verifier','Repair 1','Verifier','Repair 2','Verifier','Waited for you','Repair 3','Verifier',
      'Waited for you','Repair 4','Verifier','Checks','Repair 5','Verifier','Checks','Merged']);
    assert.deepEqual(ticketView.pipeline.map(step=>step.state),['done','failed','done','failed','done','failed','done','done','failed','done','done','done','failed','current','todo','todo','todo']);
    // Every step has its own time; the first Developer and Verifier are not lost.
    const took = (index:number) => (Date.parse(ticketView.pipeline[index]!.end!)-Date.parse(ticketView.pipeline[index]!.at!))/1000;
    assert.equal(Math.round(took(0)),800);assert.equal(Math.round(took(1)),182);
    // Holds are their own steps, from the rejection to the next attempt, and the next attempt says it follows the decision.
    const holds = ticketView.pipeline.filter(step=>step.owner);
    assert.deepEqual(holds.map(step=>[step.at,step.end,step.note]),[[day('07:20:28.418'),day('07:28:43.935'),'decided: re-planning'],
      [day('07:43:41.690'),day('07:45:15.849'),'decided: re-planning']]);
    assert.deepEqual([ticketView.pipeline[7]!.note,ticketView.pipeline[10]!.note],['after your decision','2nd after your decision']);
    assert.equal(Math.round(took(7)),Math.round((Date.parse(day('07:40:04.505'))-Date.parse(day('07:28:43.935')))/1000),'the hold is not inside the repair');
    // Each review has its own sentence, in order; none repeats another.
    const reviews = ticketView.reviews!;
    assert.deepEqual(reviews.map(review=>[review.by,review.pass]),[['Verifier',false],['Verifier',false],['Verifier',false],['Verifier',false],['Verifier',true],['Checks',false]]);
    assert.deepEqual(reviews.slice(0,4).map(review=>review.summary.slice(0,30)),['The Registry scheduling regres','The repair closes round 1’s ti','The repair fixes the padded-ye','The candidate fixes the three ']);
    // Counts follow the reviews and the attempts, not a number in a directory name.
    assert.deepEqual(ticketView.repairKinds,{verifier:4,check:1,merge:0});
    assert.equal(ticketView.rounds,5);
    assert.equal(ticketView.step,'Developer repairing (round 5)');
    assert.equal(ticketView.since,day('08:01:43.717'),'the current repair has its start');
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('rebuilt invocations are read only from real directories and files inside the intake\'s artifact root',async()=>{
  const {earlierInvocations} = await import('../src/dashboard/dashboard-data.ts');
  const {linkSync,symlinkSync} = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(),'hf-contained-'));
  try {
    const native = join(root,'native','i','artifacts'), run = join(native,'temporal-1','o'), outside = join(root,'elsewhere');
    const make = (directory:string,start:string,end?:string,verdict?:object) => {
      mkdirSync(directory,{recursive:true});
      writeFileSync(join(directory,'started.json'),JSON.stringify({id:'x',startedAt:start}));
      if (end) writeFileSync(join(directory,'result.json'),JSON.stringify({id:'x',completedAt:end}));
      if (verdict) writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',data:{content:JSON.stringify(verdict)}})+'\n');
    };
    make(join(run,'developer'),at(60),at(50),{candidate:'abc1234'});
    make(join(run,'verifier'),at(49),at(45),{pass:false,summary:'Inside the root.'});
    // A sibling that is a junction to a directory elsewhere, and a receipt that is a hard link to a file elsewhere.
    make(join(outside,'verifier-x'),at(44),at(43),{pass:true,summary:'From outside.'});
    symlinkSync(join(outside,'verifier-x'),join(run,'verifier-repair-1'),'junction');
    make(join(outside,'loose'),at(42),at(41));
    mkdirSync(join(run,'developer-repair-2'));
    linkSync(join(outside,'loose','started.json'),join(run,'developer-repair-2','started.json'));
    make(join(run,'developer-repair-3'),at(30));
    const events:TimedEvent[] = [{stage:'Working',directory:join(run,'developer-repair-3'),at:at(30)}];
    const rebuilt = earlierInvocations(native,events);
    assert.deepEqual(rebuilt.map(event=>[event.stage,event.directory.split(/[\\/]/).at(-1)]),
      [['Working','developer'],['Submitted','developer'],['Verifying','verifier'],['Rejected','verifier']],'nothing through a link');
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('a verdict is parsed once per file version, within a size bound, however often the dashboard refreshes',async()=>{
  const {earlierInvocations,verdictReads,VERDICT_LOG_LIMIT} = await import('../src/dashboard/dashboard-data.ts');
  const {utimesSync:touch} = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(),'hf-verdict-cache-'));
  try {
    const native = join(root,'native','i','artifacts'), run = join(native,'temporal-1','o');
    const make = (name:string,start:string,end?:string) => {const directory = join(run,name);mkdirSync(directory,{recursive:true});
      writeFileSync(join(directory,'started.json'),JSON.stringify({id:'x',startedAt:start}));if (end) writeFileSync(join(directory,'result.json'),JSON.stringify({id:'x',completedAt:end}));return directory;};
    make('developer',at(60),at(50));
    const verifier = make('verifier',at(49),at(45));
    writeFileSync(join(verifier,'stdout.log'),JSON.stringify({type:'assistant.message',data:{content:JSON.stringify({pass:false,summary:'First.'})}})+'\n');
    const huge = make('verifier-repair-1',at(40),at(38));
    writeFileSync(join(huge,'stdout.log'),'x'.repeat(VERDICT_LOG_LIMIT+1));
    make('developer-repair-2',at(30));
    const events:TimedEvent[] = [{stage:'Working',directory:join(run,'developer-repair-2'),at:at(30)}];
    const before = verdictReads.count;
    for (let refresh=0; refresh<5; refresh++) earlierInvocations(native,events);
    assert.equal(verdictReads.count-before,1,'one parse for five refreshes; the oversized log is not parsed at all');
    const rebuilt = earlierInvocations(native,events);
    assert.equal(rebuilt.find(event=>event.directory===verifier&&event.stage==='Rejected')?.verdict?.summary,'First.');
    assert.equal(rebuilt.filter(event=>event.directory===huge).at(-1)?.stage,'Unavailable','an unreadable verdict reads as no valid verdict');
    writeFileSync(join(verifier,'stdout.log'),JSON.stringify({type:'assistant.message',data:{content:JSON.stringify({pass:false,summary:'Second.'})}})+'\n');
    touch(join(verifier,'stdout.log'),new Date(),new Date(Date.now()+5000));
    assert.equal(earlierInvocations(native,events).find(event=>event.directory===verifier&&event.stage==='Rejected')?.verdict?.summary,'Second.','a changed file is read again');
    assert.equal(verdictReads.count-before,2);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('Re-check in the Developer checkout ends the hold without a new Developer and keeps its place in the steps',()=>{
  const check = (stage:string,minutes:number) => event(stage,minutes,'a/check',{check:{phase:'candidate',position:1,total:1,checkWorkspace:'developer',...(stage==='Checking'?{startedAt:at(minutes)}:{})}});
  const reason = 'Its full check failed after a clean review, again on a re-run, so it looks environmental. Re-check?';
  const view = goalView(goal({status:'COMPLETED',closedAt:at(1),outcomes:[outcome({ticket:ticket('13'),receipt:{status:'Delivered'},events:[
    event('Working',60),event('Submitted',50),event('Verifying',50,'a/verifier'),event('Verified',45,'a/verifier'),
    check('Checking',44),check('CheckFailed',40),event('NeedsOwner',40,'a/developer',{detail:reason}),
    check('Checking',20),check('CheckPassed',15),event('Integrating',14,'a/developer'),event('Delivered',10,'a/developer')]})]}),NOW);
  const steps = view.outcomes[0]!.pipeline;
  assert.deepEqual(steps.map(step=>[step.name,step.state]),[['Developer','done'],['Verifier','done'],['Checks','failed'],['Waited for you','done'],['Checks','done'],['Merged','done']]);
  const hold = steps.find(step=>step.owner)!;
  assert.deepEqual([hold.at,hold.end,hold.note],[at(40),at(20),'decided: Re-check'],'the Re-check ends the hold; nothing ticks after delivery');
  assert.ok(steps.every(step=>step.state!=='waiting'&&step.state!=='current'));
  // The re-check belongs to the attempt it re-checked; the owner step says it was a Re-check.
  assert.deepEqual(pipelineLanes(view.outcomes[0]!).map(lane=>[lane.label,lane.steps.map(step=>step.name)]),
    [['Round 1 · initial attempt',['Developer','Verifier','Checks','Waited for you','Checks','Merged']]]);
});

test('rebuilt attempts follow what each invocation left: a submission, an ended run without a result, a pass the Factory rejected',async()=>{
  const {earlierInvocations} = await import('../src/dashboard/dashboard-data.ts');
  const root = mkdtempSync(join(tmpdir(),'hf-disposition-'));
  try {
    const native = join(root,'native','i','artifacts'), run = join(native,'temporal-1','o');
    const make = (name:string,start:string,end?:string,result?:object,exitCode=0) => {const directory = join(run,name);mkdirSync(directory,{recursive:true});
      writeFileSync(join(directory,'started.json'),JSON.stringify({id:'x',startedAt:start}));
      if (end) writeFileSync(join(directory,'result.json'),JSON.stringify({id:'x',exitCode,completedAt:end}));
      if (result) writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',data:{content:JSON.stringify(result)}})+'\n');
      return directory;};
    make('developer',at(90),at(80),undefined,1);
    make('verifier',at(79),at(75));
    make('developer-repair-1',at(70),at(60),{candidate:'abc1234',summary:'Fixed.'});
    make('verifier-repair-1-base-1',at(59),at(55),{pass:true,summary:'Passes.',invariants:[{index:3,status:'violated',evidence:'registry.py:1'}]});
    make('developer-repair-2',at(30));
    const events:TimedEvent[] = [...earlierInvocations(native,[{stage:'Working',directory:join(run,'developer-repair-2'),at:at(30)}]),
      {stage:'Working',directory:join(run,'developer-repair-2'),at:at(30)}];
    assert.deepEqual(events.map(event=>[event.stage,event.directory.split(/[\\/]/).at(-1)]),[['Working','developer'],['Ended','developer'],
      ['Verifying','verifier'],['Unavailable','verifier'],['Working','developer-repair-1'],['Submitted','developer-repair-1'],
      ['Verifying','verifier-repair-1-base-1'],['Rejected','verifier-repair-1-base-1'],['Working','developer-repair-2']]);
    assert.match(events[7]!.verdict!.summary,/^Rejected by the Factory: architecture invariant 3 violated/,'the Factory\'s invariant enforcement, not the raw pass');
    const steps = goalView(goal({outcomes:[outcome({events})]}),NOW).outcomes[0]!.pipeline;
    assert.deepEqual(steps.slice(0,4).map(step=>[step.name,step.state,step.note??'']),[['Developer','failed','result unavailable'],['Verifier','failed','no valid verdict'],
      ['Repair 1','done',''],['Verifier','failed','rejected']]);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('Run again names and runs exactly the ticket that stopped, never the first one of the request',async()=>{
  const {retryBinding} = await import('../src/dashboard/dashboard-actions.ts');
  const {fixtureStates} = await import('./dashboard-fixtures.ts');
  const ref = (id:string) => ({tracker:'github' as const,id,url:'https://github.com/o/r/issues/'+id});
  const bindings = [
    {intake:'g',outcome:'base',title:'Base',ticket:ref('30'),settlement:{outcome:'Delivered' as const,closed:true,at:at(60)}},
    {intake:'g',outcome:'registry',title:'Registry',ticket:ref('31'),settlement:{outcome:'Blocked' as const,closed:false,at:at(50)}},
    {intake:'g',outcome:'coverage',title:'Coverage',ticket:ref('33')}];
  assert.equal(retryBinding(bindings,'registry').binding?.ticket?.id,'31','the named ticket');
  assert.match(retryBinding(bindings,'base').error!,/delivered/i,'a delivered ticket is not run again');
  assert.match(retryBinding(bindings,'nope').error!,/not part of this goal/);
  assert.match(retryBinding(bindings).error!,/which ticket/i,'without a name and with two candidates, nothing runs');
  assert.equal(retryBinding(bindings.slice(0,2)).binding?.ticket?.id,'31','one stopped ticket is unambiguous');
  // The suggestion addresses the stopped ticket and says exactly what runs.
  const blocked = fixtureStates(NOW)['split-blocked']!.needsYou[0]!.need!;
  const retry = blocked.suggestions.find(item=>item.action==='retry')!;
  assert.equal(retry.outcome,'registry');
  assert.match(retry.why!,/^Runs #31 again unchanged\./,'it says exactly which ticket runs');
  assert.equal(fixtureStates(NOW).blocked!.needsYou[0]!.need!.suggestions[0]!.why,'Starts a new request for #18.');
});

test('Run again awaits the launch of the one blocked ticket in an eleven-ticket goal',async()=>{
  const {performAction} = await import('../src/dashboard/dashboard-actions.ts');
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-retry-'));
  const store = new FactoryStore(join(state,'factory.sqlite'));
  try {
    const repo = join(state,'repo');
    mkdirSync(repo);
    await new GitDelivery().command(repo,'init','-b','main');
    store.registerProject({id:'p',repo,target:'main',checks:[]});
    assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
    assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
    const initial = store.createIntake('p','Deliver eleven tickets');
    const project = join(state,'project.json');
    const intake = store.updateIntake(initial.id,initial.revision,{projectConfigFile:project,
      plan:[{key:'issue-1',outcome:'Ticket 1',acceptance:['First change'],dependencies:[],covers:[]},
        {key:'issue-2',outcome:'Ticket 2',acceptance:['Second change'],dependencies:['issue-1'],covers:[]}],
      pending:false,messages:[...initial.messages,{role:'assistant',content:'The previous attempt is blocked.'}],
      temporalAdmission:{workflowType:'goalWorkflow',workflowId:'goal',runId:'run',namespace:'default',taskQueue:'factory',revision:initial.revision,fingerprint:'fixture'}});
    for (let number=1;number<=11;number++) {
      const id = String(number);
      store.claimTicket({intake:intake.id,outcome:'issue-'+id,title:'Ticket '+id,
        ticket:{tracker:'github',id,url:'https://github.com/o/r/issues/'+id},
        ...(number===1?{settlement:{outcome:'Blocked',closed:false,at:at(50)}}:{})});
    }
    const action = {kind:'retry' as const,intake:intake.id,outcome:'issue-1'};
    const receipts=[
      {key:'issue-1',status:'Blocked' as const,failureCode:'CRUCIBLE_GUARD_DENIED' as const},
      {key:'issue-2',status:'Blocked' as const},
    ];
    for(const name of ['RUNNING','COMPLETED']){
      const client={options:{namespace:'default'},getHandle:()=>({
        describe:async()=>({workflowId:'goal',runId:'run',type:'goalWorkflow',taskQueue:'factory',
          memo:{assignmentFingerprint:'fixture'},status:{name}}),
        query:async(query:string)=>query==='outcomeReceipts'?receipts:{children:[]},
        result:async()=>receipts,
      })} as unknown as Parameters<typeof routedAssignmentStatus>[0];
      assert.deepEqual((await routedAssignmentStatus(client,store,intake.id)).actions,
        [{action:'retry',label:'Run again',outcome:'issue-1'}]);
    }
    const failure = new Error('The retry CLI could not start');
    const errors:unknown[] = [];
    const failed = await performAction(state,action,{launch:async()=>{throw failure;},onError:error=>errors.push(error)});
    assert.deepEqual(failed,{ok:false,message:failure.message});
    assert.deepEqual(errors,[failure]);
    assert.equal(store.intake(intake.id).dashboardDismissedAt,undefined);

    const launches:string[][] = [];
    const running={runId:'run',status:'RUNNING',receipts};
    const retried = await performAction(state,action,{report:()=>running,launch:async args=>launches.push(args)});
    assert.equal(retried.ok,true);
    assert.equal(launches.length,1);
    const [command,file,message] = launches[0]!;
    assert.deepEqual([command,file,...launches[0]!.slice(3)],['intake',project,'--retry-from',`${intake.id}/issue-1`]);
    assert.match(readFileSync(message!,'utf8'),/^Deliver the existing ticket https:\/\/github\.com\/o\/r\/issues\/1 again \(ticket ref https:\/\/github\.com\/o\/r\/issues\/1\)\.$/);
    assert.equal(store.intake(intake.id).dashboardDismissedAt,undefined,'sibling work is still running');
    assert.equal(store.tickets(intake.id).length,11);
    assert.equal(retried.message,'Sent to the Orchestrator to run https://github.com/o/r/issues/1 again.');
    const completed = await performAction(state,action,{launch:async()=>{}});
    assert.equal(completed.ok,true);
    assert.ok(store.intake(intake.id).dashboardDismissedAt);
  } finally {store.close();rmSync(state,{recursive:true,force:true});}
});

async function dependentRerunFixture(t:TestContext,{retainedOnly=false}={}){
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-dependants-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  const repo=join(state,'repo'),file=join(repo,'project.json'),git=new GitDelivery();
  mkdirSync(repo);
  await git.command(repo,'init','-b','main');
  const commit=async (message:string)=>{
    await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--allow-empty','-m',message);
    return git.command(repo,'rev-parse','HEAD');
  };
  const base=await commit('Initial');
  const tree=await git.command(repo,'rev-parse','HEAD^{tree}');
  const candidate=await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit-tree',tree,'-p','HEAD','-m','Rejected candidate');
  const project={id:'reports',repo,target:'main',checks:[{name:'check',kind:'test' as const,executable:process.execPath,args:['--version']}],configFile:file};
  writeFileSync(file,JSON.stringify(project));
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const brief={outcome:'Publish reports',acceptance:['Rows are counted.','The panel shows the count.','The export shows the count.','The report schema is present.'],dependencies:[]};
  const plan=[
    {key:'count',outcome:'Count rows',acceptance:['Rows are counted.'],covers:[0],dependencies:[]},
    {key:'panel',outcome:caseOutcome(`Show the count from ${candidate.slice(0,9)} on the panel`,`The panel reads the count from ${candidate}.`),acceptance:[`The panel reads the count from ${candidate}.`],covers:[1],dependencies:['count','schema']},
    {key:'export',outcome:caseOutcome('Add the count to the export','The export matches the panel count.'),acceptance:['The export matches the panel count.'],covers:[2],dependencies:['panel']},
    {key:'schema',outcome:'Provide the report schema',acceptance:['The report schema is present.'],covers:[3],dependencies:[]},
  ];
  const data=new DashboardData(state,context.temporalUi,'fixture',()=>undefined);
  data.observeTemporal=async()=>{};
  const snapshot=(from=data)=>from.refresh(undefined,undefined,{readOnly:true});
  const report=(runId:string)=>data.reports.get(runId)?.value;
  const admission=(runId:string)=>({workflowId:'goal-'+runId,runId,workflowType:'goalWorkflow' as const,namespace:'default',taskQueue:'fixture',revision:0,fingerprint:'fixture'});
  const original=store.createIntake(project.id,'Publish reports',{project,brief});
  const root=join(state,'native',original.id,'artifacts','temporal-0');
  mkdirSync(root,{recursive:true});
  writeFileSync(join(root,'goal.json'),JSON.stringify({intake:{...original,plan},project,directory:root}));
  const ended=new Date(Date.now()-60000).toISOString();
  const startedAt=new Date(Date.now()-120000).toISOString();
  store.updateIntake(original.id,original.revision,{...(retainedOnly?{}:{plan}),temporalAdmission:admission('original')});
  const ref=(id:string)=>({tracker:'github' as const,id,url:`https://github.com/example/reports/issues/${id}`});
  const refs=['31','32','33','34'].map(ref);
  const titles=['Count rows','Show the count on the panel','Add the count to the export','Provide the report schema'];
  plan.forEach((item,index)=>store.claimTicket({intake:original.id,outcome:item.key,title:titles[index]!,ticket:refs[index],
    ...(item.key==='count'?{answerableNotice:'count-run/H2'}:{}),
    settlement:item.key==='schema'?{outcome:'Delivered',closed:true,commit:base,deliveredCommits:[base],at:ended}:{outcome:'Blocked',closed:false,at:ended},
  }));
  data.reports.set('original',{at:ended,value:{runId:'original',status:'COMPLETED',startedAt,closedAt:ended,receipts:[
    {key:'count',status:'Blocked',workflowId:'goal-original/outcome/count',reason:'The check failed.'},
    {key:'panel',status:'Blocked',blockedBy:['count']},
    {key:'export',status:'Blocked',blockedBy:['panel']},
    {key:'schema',status:'Delivered'},
  ],progress:[{key:'count',workflowId:'goal-original/outcome/count',runId:'count-run',revision:0,controlRevision:0,paused:false,
    events:[{stage:'Submitted',sequence:1,revision:0,invocation:'developer',directory:root,candidate}]}]}});
  async function runAgain({legacy=false,source=original,key='count',runId='retry',fromCache=false}={}){
    const launches:string[][]=[];
    if(fromCache)data.retain();
    assert.equal((await performAction(state,{kind:'retry',intake:source.id,outcome:key},
      {report:fromCache?undefined:report,launch:async args=>{launches.push(args);}})).ok,true);
    const [, ,messageFile,,origin,reportFlag,reportFile]=launches[0]!;
    const retryMessage=readFileSync(messageFile!,'utf8');
    const observed=reportFlag==='--retry-report'?JSON.parse(readFileSync(reportFile!,'utf8')):undefined;
    const {retryOrigin}=await import('../src/work/intake-workflow.ts');
    const retryFrom=legacy?undefined:retryOrigin(store,origin!,project,retryMessage,observed);
    const binding=store.tickets(source.id).find(item=>item.outcome===key)!;
    const rerun=store.createIntake(project.id,retryMessage,{project,retryFrom,backend:{commands:{copilot:{executable:process.execPath,args:[]}}},
      brief:{outcome:binding.title,acceptance:['The requested ticket is delivered.'],dependencies:[]}});
    const admitted=store.updateIntake(rerun.id,rerun.revision,{temporalAdmission:admission(runId)});
    store.claimTicket({intake:rerun.id,outcome:'outcome',title:binding.title,ticket:binding.ticket});
    const at=new Date(Date.now()-30000).toISOString();
    data.reports.set(runId,{at,value:{runId,status:'RUNNING',startedAt:at,receipts:[]}});
    return admitted;
  }
  async function deliver(rerun:Awaited<ReturnType<typeof runAgain>>,evidence:'settlement'|'progress'|'receipt'='settlement'){
    const delivered=await commit('Deliver count');
    const runId=rerun.temporalAdmission!.runId!,startedAt=report(runId)?.startedAt,closedAt=new Date().toISOString();
    if(evidence==='settlement')
      store.saveTicket({...store.tickets(rerun.id)[0]!,settlement:{outcome:'Delivered',closed:false,commit:delivered,deliveredCommits:[delivered],at:closedAt}});
    data.reports.set(runId,{at:closedAt,value:{runId,status:'COMPLETED',startedAt,closedAt,receipts:[{key:'outcome',status:'Delivered'}],
      ...(evidence==='progress'?{progress:[{key:'outcome',workflowId:'retry/outcome',runId:'retry-child',revision:0,controlRevision:0,paused:false,
        events:[{stage:'Delivered',sequence:1,revision:0,invocation:'developer',directory:root,candidate:delivered,base}]}]}:{})}});
    return delivered;
  }
  function restart(...missing:string[]){
    const restarted=new DashboardData(state,context.temporalUi,'fixture',()=>undefined);
    restarted.observeTemporal=async()=>{};
    for(const runId of missing)restarted.missing.set(runId,Date.now());
    return restarted;
  }
  return {state,store,git,repo,project,commit,base,data,report,snapshot,admission,brief,plan,refs,ref,original,root,candidate,ended,
    runAgain,deliver,restart};
}

test('a retained continuation uses the dashboard batch of ticket bindings on every refresh',async t=>{
  const {store,data,project,runAgain,deliver}=await dependentRerunFixture(t);
  t.after(()=>data.close());
  const rerun=await runAgain();
  await deliver(rerun);
  for(let i=0;i<12;i++)store.createIntake(project.id,'Unrelated request '+i);
  const tickets=t.mock.method(FactoryStore.prototype,'tickets');
  for(const mode of ['publish','observe','both'] as const){
    const view=await data.refresh(undefined,undefined,{mode,readOnly:true});
    assert.equal(view.needsYou.find(goal=>goal.id===rerun.id)?.dependentContinuation?.count,2);
    assert.equal(tickets.mock.callCount(),0,'refresh should use the existing batch instead of reading each intake');
  }
});

for (const retainedOnly of [false,true]) test(`a delivered rerun offers one continuation for the retained dependants${retainedOnly?' from an older goal capture':''}`,async t=>{
  const {state,store,git,data,report,snapshot,brief,plan,refs,original,runAgain,deliver,restart}=await dependentRerunFixture(t,{retainedOnly});
  const rerun=await runAgain({fromCache:retainedOnly});
  assert.ok(!(await snapshot()).needsYou.some(goal=>goal.id===rerun.id));
  const launches:string[][]=[];
  const worker={address:'127.0.0.1:1',namespace:'default',taskQueue:'fixture'};
  const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href);
  const {readGoalPlan,prepareGoalOutcome}=await import(new URL('../src/temporal/goal-preparation.ts',import.meta.url).href);
  let execution:object|undefined,manifest:{path:string;sha256:string}|undefined;
  const handle={describe:async()=>execution};
  const client={options:{namespace:worker.namespace},connection:{options:{address:worker.address}},getHandle:()=>handle,
    start:async(type:string,request:{workflowId:string;taskQueue:string;memo:unknown;args:[NonNullable<typeof manifest>]})=>{
      [manifest]=request.args;
      execution={type,workflowId:request.workflowId,taskQueue:request.taskQueue,memo:request.memo,runId:'continued'};
      return handle;
    }};
  const act=(offer?:string)=>performAction(state,{kind:'continue-dependants',intake:rerun.id,offer},
    {report,launch:async args=>{
      launches.push(args);
      assert.equal(args[0],'delegate');
      await delegateTemporalIntake(store,state,args[1],Number(args[2]),async()=>worker,client);
    }});
  assert.equal((await act()).ok,false,'the owner cannot continue before delivery');
  const delivered=await deliver(rerun);
  data.retain();
  const restarted=restart();
  const ready=(await snapshot(restarted)).needsYou.find(goal=>goal.id===rerun.id);
  assert.deepEqual(ready?.needs?.flatMap(need=>need.suggestions.map(item=>item.label)),['Continue 2 dependent tickets']);
  assert.equal(launches.length,0);
  assert.equal(store.intakes().length,2);
  const offer=ready!.dependentContinuation!.id;
  const results=await Promise.all([act(offer),act(offer)]);
  assert.equal(results.filter(result=>result.ok).length,1,JSON.stringify(results));
  const continued=store.intakes().at(-1)!;
  assert.equal(store.intakes().length,3);
  assert.deepEqual(launches,[['delegate',continued.id,'0']]);
  assert.deepEqual(continued.plan,[{...plan[1],outcome:caseOutcome(`Show the count from ${delivered} on the panel`,`The panel reads the count from ${delivered}.`),
    acceptance:[`The panel reads the count from ${delivered}.`],covers:[0],dependencies:[]},{...plan[2],covers:[1]}]);
  assert.deepEqual(continued.brief?.acceptance,brief.acceptance.slice(1,3));
  assert.deepEqual(store.tickets(continued.id).map(binding=>binding.ticket),refs.slice(1,3));
  assert.equal(continued.temporalAdmission?.runId,'continued');
  const delegated=await readGoalPlan(manifest);
  assert.deepEqual(delegated,[{key:'panel',dependencies:[],effect:'change'},{key:'export',dependencies:['panel'],effect:'change'}]);
  const [developer,,review]=await prepareGoalOutcome(manifest,delegated[0],'panel');
  // #920: the decisions a late patched() cannot answer in a replaying activation travel in the Review input.
  assert.ok(review.livePatches?.includes('retry-vanished-verifier')&&review.livePatches.includes('hold-vanished-verifier'));
  assert.equal(await git.command(developer.cwd,'rev-parse','HEAD'),delivered);
  assert.deepEqual(review.team.acceptance,[`The panel reads the count from ${delivered}.`]);
  assert.ok(!(await snapshot(restarted)).needsYou.some(goal=>goal.id===rerun.id));
  assert.deepEqual(store.intake(original.id).plan,retainedOnly?undefined:plan);
});

test('Run again records the chosen goal and hold even when a newer goal held the same ticket',async t=>{
  const {store,data,project,brief,plan,refs,ref,original,ended,admission,runAgain,deliver,snapshot}=await dependentRerunFixture(t);
  const newer=store.createIntake(project.id,'Publish a different report',{project,brief:{...brief,outcome:'Publish a different report'}});
  store.updateIntake(newer.id,newer.revision,{plan,temporalAdmission:admission('newer')});
  for(const [index,item] of plan.entries()) store.claimTicket({intake:newer.id,outcome:item.key,title:`Different ${item.key}`,
    ticket:index===1?ref('41'):index===2?ref('42'):refs[index],settlement:store.tickets(original.id)[index]?.settlement});
  data.reports.set('newer',{at:ended,value:{...data.reports.get('original')!.value!,runId:'newer'}});
  const rerun=await runAgain();
  await deliver(rerun);
  assert.equal(store.intake(rerun.id).retryFrom?.intake,original.id);
  assert.equal(store.intake(rerun.id).retryFrom?.outcome,'count');
  assert.equal(store.intake(rerun.id).retryFrom?.hold,'count-run/H2');
  const offer=(await snapshot()).needsYou.find(goal=>goal.id===rerun.id)?.dependentContinuation;
  assert.deepEqual(offer?.source,{id:original.id,title:'Publish reports'});
  assert.deepEqual(offer?.tickets,[{label:'#32',title:'Show the count on the panel'},{label:'#33',title:'Add the count to the export'}]);
});

test('a legacy rerun without a recorded origin offers no guessed continuation',async t=>{
  const {runAgain,deliver,snapshot}=await dependentRerunFixture(t);
  const rerun=await runAgain({legacy:true});
  await deliver(rerun);
  assert.ok(!(await snapshot()).needsYou.some(goal=>goal.id===rerun.id));
});

test('a stopped rerun carries its recorded original goal across another Run again',async t=>{
  const {store,data,original,runAgain,deliver,snapshot}=await dependentRerunFixture(t);
  const first=await runAgain(),at=new Date().toISOString();
  data.reports.set('retry',{at,value:{runId:'retry',status:'COMPLETED',closedAt:at,receipts:[{key:'outcome',status:'Blocked'}]}});
  store.saveTicket({...store.tickets(first.id)[0]!,answerableNotice:'retry-child/H1',settlement:{outcome:'Blocked',closed:false,at}});
  data.reports.delete('original');
  data.missing.set('original',Date.now());
  const second=await runAgain({source:first,key:'outcome',runId:'second'});
  await deliver(second);
  assert.equal(second.retryFrom?.intake,first.id);
  assert.equal(second.retryFrom?.hold,'retry-child/H1');
  const offer=(await snapshot()).needsYou.find(goal=>goal.id===second.id)?.dependentContinuation;
  assert.equal(offer?.source.id,original.id);
  assert.equal(offer?.count,2);
});

for(const [kind,key,index] of [['split','count',0],['rule','panel',1],['rule','export',2]] as const) test(`a ${kind} on the original ${key} prevents dependent continuation`,async t=>{
  const {state,store,data,refs,ended,runAgain,deliver,snapshot}=await dependentRerunFixture(t);
  if(key==='export'){
    // The ruling let this outcome start. Only the original plan still shows that it depended on count.
    const report=data.reports.get('original')!.value!;
    report.receipts[2]={key,status:'Blocked',workflowId:'goal-original/outcome/export'};
  }
  const name=createHash('sha256').update(refs[index]!.url).digest('hex').slice(0,32)+'.json';
  mkdirSync(join(state,'ledgers'));
  const ledger=join(state,'ledgers',name);
  writeFileSync(ledger,JSON.stringify({version:1,entries:[],decisions:[{
    id:'D1',kind,title:'Leave part for later',text:'The original acceptance is now narrower.',by:'orchestrator',at:ended,status:'active',
  }]}));
  const rerun=await runAgain();
  rmSync(ledger);
  await deliver(rerun);
  const view=await snapshot(),finished=view.history.find(goal=>goal.id===rerun.id)!;
  assert.ok(!view.needsYou.some(goal=>goal.id===rerun.id));
  assert.equal(finished.state,'delivered');
  assert.match(finished.reason??'',new RegExp(`${kind==='split'?'split':'ruling'}.*#${refs[index]!.id}`,'i'));
  assert.match(finished.reason??'',/Start a new request/);
  assert.ok(goalStatus(finished).currentText.includes(finished.reason!), 'the explanation is part of the delivered status');
  assert.equal(store.intakes().length,2);
});

test('a Delivered receipt without delivery commit evidence cannot offer dependent continuation',async t=>{
  const {runAgain,deliver,snapshot}=await dependentRerunFixture(t);
  const rerun=await runAgain();
  await deliver(rerun,'receipt');
  const view=await snapshot();
  assert.ok(!view.needsYou.some(goal=>goal.id===rerun.id));
  assert.match(view.history.find(goal=>goal.id===rerun.id)?.reason??'',/delivery commit.*main.*Start a new request/i);
});

test('dependent continuation checks delivery ancestry before offering and again on confirmation',async t=>{
  const {state,store,git,repo,base,commit,report,runAgain,deliver,snapshot}=await dependentRerunFixture(t);
  const rerun=await runAgain(),delivered=await deliver(rerun,'progress');
  const advanced=await commit('Other work after delivery');
  const offer=(await snapshot()).needsYou.find(goal=>goal.id===rerun.id)?.dependentContinuation;
  assert.ok(offer,'an ancestor is enough even after other work advanced the branch');
  await git.command(repo,'update-ref','refs/heads/main',base,advanced);
  const view=await snapshot();
  assert.ok(!view.needsYou.some(goal=>goal.id===rerun.id));
  const reason=view.history.find(goal=>goal.id===rerun.id)?.reason??'';
  assert.ok(reason.includes(delivered));
  assert.match(reason,/main.*Start a new request/);
  const rejected=await performAction(state,{kind:'continue-dependants',intake:rerun.id,offer:offer.id},
    {report,launch:async()=>assert.fail('stale preview cannot delegate')});
  assert.equal(rejected.ok,false);
  assert.match(rejected.message,/main.*Start a new request/);
  assert.equal(store.intakes().length,2);
});

test('the rerun offers the captured dependants after reports and original artifacts expire',async t=>{
  const {state,store,data,brief,plan,refs,original,root,base,runAgain,deliver,restart,snapshot}=await dependentRerunFixture(t,{retainedOnly:true});
  const rerun=await runAgain(),delivered=await deliver(rerun);
  rmSync(join(root,'goal.json'));
  rmSync(data.retainedFile,{force:true});
  store.saveTicket({...store.tickets(original.id).find(binding=>binding.outcome==='schema')!,settlement:undefined});
  const restarted=restart('original','retry');
  const ready=(await snapshot(restarted)).needsYou.find(goal=>goal.id===rerun.id);
  assert.equal(ready?.result,'delivered');
  assert.equal(ready?.dependentContinuation?.count,2);
  const launches:string[][]=[];
  assert.equal((await performAction(state,{kind:'continue-dependants',intake:rerun.id,offer:ready!.dependentContinuation!.id},
    {launch:async args=>launches.push(args)})).ok,true);
  const continued=store.intakes().at(-1)!;
  assert.deepEqual(launches,[['delegate',continued.id,'0']]);
  assert.deepEqual(store.tickets(continued.id).map(binding=>binding.ticket),refs.slice(1,3));
  assert.deepEqual(continued.plan,[{...plan[1],outcome:caseOutcome(`Show the count from ${delivered} on the panel`,`The panel reads the count from ${delivered}.`),
    acceptance:[`The panel reads the count from ${delivered}.`],covers:[0],dependencies:[]},{...plan[2],covers:[1]}]);
  assert.deepEqual(continued.brief?.acceptance,brief.acceptance.slice(1,3));
  assert.ok(continued.notes.includes(base),'the original prerequisite evidence was captured with the rerun');
});

test('the dashboard log retains the current and previous files within the size limit',async()=>{
  const {dashboardLogger} = await import('../src/platform/dashboard-log.ts');
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-log-'));
  try {
    const log = dashboardLogger(state,128);
    const file = join(state,'dashboard','dashboard.log');
    for (const detail of ['first','second','third']) log('entry',{detail:detail.padEnd(60,'x')});
    const current = readFileSync(file), previous = readFileSync(file+'.1');
    assert.ok(current.length<=128 && previous.length<=128);
    assert.match(current.toString(),/third/);
    assert.match(previous.toString(),/second/);
    log('entry',{detail:'a'.repeat(300)});
    assert.ok(readFileSync(file).length<=128,'an oversized entry is bounded too');
  } finally {rmSync(state,{recursive:true,force:true});}
});

test('a verdict with malformed review findings never stops the dashboard; what it can read it shows',()=>{
  for (const findings of ['not a list',[null,7,'text',{classification:'FOLLOW-UP',summary:'Document the flag.'},{classification:'FOLLOW-UP',summary:9}],{}] as unknown[]) {
    const view = verdictView({pass:true,summary:'Passed: the flag works.',mvpReview:{findings}});
    assert.equal(view?.summary,'Passed: the flag works.');
    if (Array.isArray(findings)) assert.deepEqual(view!.followUps,['Document the flag.']);
  }
  assert.doesNotThrow(()=>verdictView({pass:false,summary:'x',mvpReview:null as unknown as object}));
});

test('after its checks a ticket of a split request shows every phase until it is merged: sibling wait, the final review of the whole goal, the merge',async()=>{
  const {aggregateReview} = await import('../src/dashboard/dashboard-data.ts');
  // Two outcome directories sit beside the aggregate review with its Verifier running.
  const root = mkdtempSync(join(tmpdir(),'hf-final-review-'));
  try {
    const native = join(root,'native','review-intake','artifacts'), run = join(native,'temporal-3');
    const review = join(run,'54247ba9-d596-480e-91ae-11756f91f328');
    mkdirSync(join(run,'4b4df2bd-f08c-4b47-9c3f-422ba60a7314','verifier'),{recursive:true});
    writeFileSync(join(run,'4b4df2bd-f08c-4b47-9c3f-422ba60a7314','verifier','started.json'),JSON.stringify({id:'a',startedAt:at(80)}));
    mkdirSync(join(review,'verifier'),{recursive:true});
    writeFileSync(join(review,'aggregate-base.txt'),'f53c6a4846575c3c7735443229c7a6efaf46c91a');
    writeFileSync(join(review,'verifier','started.json'),JSON.stringify({id:'5457b7fd',startedAt:at(2)}));
    const running = aggregateReview(native)!;
    assert.deepEqual([running.at,running.end,running.pass],[at(2),undefined,undefined],'the newest aggregate review, still running');
    const check = (stage:string,minutes:number,position:number,total:number,tier:'fast'|'full',phase:'candidate'|'integration',started?:number) =>
      event(stage,minutes,'b/check-'+tier,{check:{phase,tier,name:tier,position,total,checkWorkspace:'clean',...(started!==undefined?{startedAt:at(started)}:{})}});
    const checked = [event('Working',40,'b/developer'),event('Submitted',27,'b/developer'),event('Verifying',27,'b/verifier'),event('Verified',22,'b/verifier'),
      check('Checking',21,1,1,'fast','candidate',21),check('CheckPassed',19.8,1,1,'fast','candidate'),check('Checking',19.7,2,2,'full','integration',19.7),check('CheckPassed',17,2,2,'full','integration')];
    const delivered = outcome({key:'budget',title:'Budget',ticket:ticket('27','Budget'),receipt:{status:'Delivered'},events:[event('Working',90),event('Submitted',70),
      event('Verifying',70,'a/verifier'),event('Verified',60,'a/verifier'),event('Delivered',50)]});
    const facts = (review:Partial<NonNullable<GoalFacts['aggregateReview']>>|undefined, extra:OutcomeFacts[]=[]) => goal({title:'Two tickets',tickets:[ticket('27','Budget'),ticket('16','Activities')],
      outcomes:[delivered,outcome({key:'activities',title:'Activities',ticket:ticket('16','Activities'),events:checked}),...extra],
      ...(review?{aggregateReview:{...running,...review}}:{})});
    // Running: the step, the header and the live line say final review, never "Checks passed".
    let view = goalView({...facts({...running,tail:{role:'Verifier',text:'Reading src/activities.py',at:at(0.5)}})},NOW);
    let ticket16 = view.outcomes.find(item=>item.key==='activities')!;
    assert.deepEqual(ticket16.pipeline.map(step=>[step.name,step.state]),[['Developer','done'],['Verifier','done'],['Checks','done'],
      ['Waiting for sibling tickets','done'],['Final review of the whole goal','current'],['Merged','todo']]);
    assert.deepEqual(ticket16.pipeline[2]!.checkRuns,[
      {name:'fast',phase:'candidate',workspace:'clean',result:'passed',runMs:72_000},
      {name:'full',phase:'integration',workspace:'clean',result:'passed',runMs:162_000},
    ]);
    assert.equal(ticket16.pipeline[3]!.note,'all tickets checked');
    assert.deepEqual([ticket16.step,ticket16.since,ticket16.state,ticket16.checked],['Final review of the whole goal',at(2),'running',true]);
    assert.equal(ticket16.tail?.text,'Reading src/activities.py','the live line follows the final review\'s Verifier');
    assert.equal(view.step,'#16: final review of the whole goal');
    assert.deepEqual(view.finalReview,{state:'running',at:at(2)});
    assert.equal(view.pipeline.find(step=>step.name==='Final review')!.state,'current');
    // The workflow says that it runs the final review. A project whose checks all run before the ticket's review records no later one (#1137).
    const status = {state:'running' as const,step:'Final review of the whole goal',waitingOn:'agent' as const};
    const passed = [check('Checking',26,1,1,'fast','candidate',26),check('CheckPassed',25,1,1,'fast','candidate')], held = event('NeedsOwner',10,'b/developer',{detail:'Final review could not run: The review was interrupted.'});
    const reviewed = (checks:TimedEvent[],startedAt:number,extra:Partial<OutcomeFacts>={},after:TimedEvent[]=[],result:Partial<NonNullable<GoalFacts['aggregateReview']>>={}) => goalView(goal({outcomes:[delivered,outcome({key:'activities',title:'Activities',ticket:ticket('16','Activities'),status,events:[
      event('Working',40,'b/developer'),event('Submitted',27,'b/developer'),...checks,event('Verifying',24,'b/verifier'),event('Verified',22,'b/verifier'),...after],...extra})],
      aggregateReview:{directory:'x',at:at(startedAt),...result}}),NOW).outcomes.find(item=>item.key==='activities')!;
    const fast = reviewed(passed,2);
    assert.deepEqual([fast.step,fast.state,fast.since],['Final review of the whole goal','running',at(2)]);
    assert.deepEqual(fast.pipeline.slice(2,5).map(step=>[step.name,step.state,step.note]),[['Checks','done','Fast check (clean checkout) passed'],['Waiting for sibling tickets','done','all tickets checked'],
      ['Final review of the whole goal','current','the Verifier reviews all tickets together']]);
    assert.equal(reviewed([check('Checking',30,1,1,'fast','candidate',30),check('CheckFailed',29,1,1,'fast','candidate'),...passed],2).step,'Final review of the whole goal','a check that passed on its second run');
    assert.equal(reviewed(passed,2,{status:{state:'running',step:'Checks starting',waitingOn:'crucible'}}).step,'Checks starting','only the workflow says that the review runs');
    // The owner answered "Final review could not run": the review that runs again is named, not "Waiting to resume".
    for (const checks of [passed,[...passed,check('Checking',21,2,2,'full','integration',21),check('CheckPassed',20,2,2,'full','integration')]]) {
      const again = reviewed(checks,2,{needs:null},[held]), starting = reviewed(checks,12,{needs:null},[held]);
      assert.deepEqual([again.step,again.state,again.since],['Final review of the whole goal','running',at(2)]);
      assert.deepEqual([starting.step,starting.since],['Final review of the whole goal',undefined],'the reviewer from before the answer is not the one that runs');
    }
    assert.equal(reviewed(passed,12,{needs:null,status:undefined},[held]).step,'Waiting to resume');
    const shared = event('CheckContention',26,'b/check-fast',{detail:'Another ticket used the database.'});
    assert.equal(reviewed([...passed,shared],2,{needs:null},[held]).step,'Final review of the whole goal','a wait for a shared check stands after the checks');
    // It passed: the merge is next, also when the last thing recorded is the hold.
    const integrating = {state:'running' as const,step:'NeedsOwner',waitingOn:'crucible' as const};
    for (const after of [[],[held]])
      assert.equal(reviewed(passed,2,{needs:null,status:integrating},after,{end:at(1),pass:true}).step,'Final review passed; merging next');
    // Without any check there is still a review that waits.
    assert.match(reviewed([],2,{},[],{wait:event('Waiting',1,'x',{resumeAt:new Date(NOW+70*60_000).toISOString()})}).step,/^Final review waiting for provider limit, resumes/);
    // The reviewer waits for its provider (#1137): said with the review's name, and nothing for the owner to do.
    const resumeAt = new Date(NOW+70*60_000).toISOString();
    writeFileSync(join(review,'verifier','provider-wait.json'),JSON.stringify({provider:'claude',reason:"You've hit your 5-hour limit",since:at(1),resumeAt,attempt:1}));
    const limited = aggregateReview(native)!;
    view = goalView(facts(limited),NOW);
    ticket16 = view.outcomes.find(item=>item.key==='activities')!;
    assert.match(ticket16.step,/^Final review waiting for provider limit, resumes ~\d\d:\d\d$/);
    assert.deepEqual([ticket16.state,ticket16.since,ticket16.reason,view.state,view.needsYou],['waiting',at(1),"Provider usage limit: You've hit your 5-hour limit",'waiting',false]);
    assert.equal(ticket16.pipeline.find(step=>step.name==='Final review of the whole goal')!.state,'current');
    assert.match(needOf(view)!.summary,/^Final review waiting for provider limit, resumes ~\d\d:\d\d\. Nothing to do: it resumes by itself\.$/);
    // The same on a goal whose tickets are all delivered.
    view = goalView({...facts(limited),outcomes:[delivered,{...delivered,key:'activities',title:'Activities'}]},NOW);
    assert.match(view.step,/^Final review waiting for provider limit, resumes ~\d\d:\d\d$/);
    assert.deepEqual([view.state,view.needsYou,view.reason],['waiting',false,"Provider usage limit: You've hit your 5-hour limit"]);
    // Paused during that wait: the owner resumes it, not the clock.
    view = goalView({...facts(limited),paused:'paused',outcomes:[delivered,{...delivered,key:'activities',title:'Activities'}]},NOW);
    assert.doesNotMatch(view.step,/provider limit/);
    assert.deepEqual([view.reason,view.next],[undefined,undefined]);
    rmSync(join(review,'verifier','provider-wait.json'));
    // Rejected: its sentence and the ticket it sends back.
    view = goalView(facts({...running,end:at(1),pass:false,summary:'The activities report omits the budget column.',sendsBack:'activities'}),NOW);
    ticket16 = view.outcomes.find(item=>item.key==='activities')!;
    const rejected = ticket16.pipeline.find(step=>step.name==='Final review of the whole goal')!;
    assert.deepEqual([rejected.state,rejected.note],['failed','rejected: The activities report omits the budget column. · sends #16 back']);
    assert.match(view.pipeline.find(step=>step.name==='Final review')!.note!,/The activities report omits the budget column\./);
    // A sibling still running: this ticket waits for it, by name.
    const sibling = outcome({key:'capture',title:'Capture',ticket:ticket('28','Capture'),events:[event('Working',5,'c/developer')]});
    view = goalView(facts(undefined,[sibling]),NOW);
    ticket16 = view.outcomes.find(item=>item.key==='activities')!;
    assert.deepEqual(ticket16.pipeline.slice(3).map(step=>[step.name,step.state,step.note??'']),[['Waiting for sibling tickets','waiting','waits for #28'],
      ['Final review of the whole goal','todo','after every ticket is checked'],['Merged','todo','']]);
    assert.equal(ticket16.step,'Waiting for #28 to be checked');
    assert.equal(view.needsYou,false,'waiting for a sibling needs nobody');
    // Merging: the target and a moved target say so.
    view = goalView(goal({outcomes:[outcome({key:'activities',ticket:ticket('16'),events:[...checked,event('Integrating',1,'b/developer',{detail:'Target moved; reconciling the candidate'})]}),delivered],
      aggregateReview:{directory:'x',at:at(10),end:at(5),pass:true,summary:'Passes.'}}),NOW);
    const merging = view.outcomes.find(item=>item.key==='activities')!.pipeline.at(-1)!;
    assert.deepEqual([merging.name,merging.state,merging.note],['Merging into main','current','target moved: reconciling']);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('the ticket view displays case IDs and converts findings only for eligible verdicts',async t=>{
  const {ticketFindings}=await import('../tools/dashboard/view.js');
  const root=mkdtempSync(join(tmpdir(),'hf-dashboard-closed-cases-'));
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const directory=join(root,'verifier');
  mkdirSync(directory);
  const caseBlock=['```crucible-cases','{"cases":[{"id":"expected","text":"Read the expected input"}]}','```'].join('\n');
  const acceptance=['Read input',`Report the matching input type\n\n${caseBlock}`];
  const candidate='a'.repeat(40);
  const stdin=ROLE_ASSIGNMENT+JSON.stringify({role:'verifier',acceptance})+ROLE_EVIDENCE;
  writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:'verifier',directory,stdin}));
  const findings=[{summary:'Other input is refused',case:'none'}];
  writeFileSync(join(directory,'stdout.log'),JSON.stringify({candidate,pass:false,findings}));
  const plain=timedEvents(root,[{sequence:1,revision:0,stage:'Rejected',directory,invocation:'verifier',candidate,at:at(1)}]);
  assert.equal(plain[0]?.verdict?.pass,false);
  const plainView=goalView(goal({outcomes:[outcome({acceptance,events:plain})]}),NOW);
  assert.ok(ticketFindings(plainView.outcomes[0]!).lines.includes('Other input is refused'));

  const criteria=[{met:true,note:'Expected input was read'},{met:true,note:'The reader reported the matching type'}];
  writeFileSync(join(directory,'stdout.log'),JSON.stringify({candidate,pass:false,criteria:criteria.slice(0,1),findings}));
  const partial=timedEvents(root,[{sequence:1,revision:0,stage:'Rejected',directory,invocation:'verifier',candidate,at:at(1)}]);
  assert.equal(partial[0]?.verdict?.pass,false);
  assert.ok(partial[0]?.verdict?.points.includes('Other input is refused'));
  assert.deepEqual(partial[0]?.verdict?.followUps,[]);

  writeFileSync(join(directory,'stdout.log'),JSON.stringify({candidate,pass:false,criteria,findings}));
  const reported=timedEvents(root,[{sequence:1,revision:0,stage:'Verified',directory,invocation:'verifier',candidate,at:at(1)}]);
  const view=goalView(goal({outcomes:[outcome({acceptance,events:[event('Working',3),event('Submitted',2),...reported]})]}),NOW);
  const item=view.outcomes[0]!;
  assert.deepEqual(item.caseList,[{id:'expected',text:'Read the expected input'}]);
  assert.equal(reported[0]?.verdict?.pass,true);
  assert.ok(ticketFindings(item).lines.includes('Note: Other input is refused'));

  writeFileSync(join(directory,'stdout.log'),JSON.stringify({candidate,pass:false,criteria:[{met:false,note:'Expected input is refused'},criteria[1]],
    findings:[{summary:'Expected input is refused',case:'none'}]}));
  const rejected=timedEvents(root,[{sequence:1,revision:0,stage:'Rejected',directory,invocation:'verifier',candidate,at:at(1)}]);
  const rejectedView=goalView(goal({outcomes:[outcome({acceptance,events:rejected})]}),NOW);
  const rejectedLines=ticketFindings(rejectedView.outcomes[0]!).lines;
  assert.equal(rejected[0]?.verdict?.pass,false);
  assert.ok(rejectedLines.includes('Expected input is refused'));
  assert.ok(!rejectedLines.includes('Note: Expected input is refused'));

  const archived=goalView(goal({status:'COMPLETED',outcomes:[outcome({acceptance,
    receipt:{status:'Delivered',followUps:['Other input is refused']},events:[event('Delivered',1)]})]}),NOW);
  assert.ok(ticketFindings(archived.outcomes[0]!).lines.includes('Note: Other input is refused'));

  const project={id:'demo',repo:root,target:'main',checks:[]};
  const draft=store.createIntake(project.id,'Read input',{project,brief:{outcome:'Read input',acceptance:['Read input'],dependencies:[]}});
  const intake=store.updateIntake(draft.id,draft.revision,{temporalAdmission:{workflowType:'goalWorkflow',
    revision:draft.revision,namespace:'default',taskQueue:'fixture',fingerprint:'fixture',workflowId:'fixture',runId:randomUUID()}});
  const url='https://github.com/acme/demo/issues/42';
  store.claimTicket({intake:intake.id,outcome:'outcome',title:'Read input',ticket:{tracker:'github',id:'42',url}});
  const data=new DashboardData(root,'http://127.0.0.1:8080');
  const capture=dispatchedIssueLocation(join(data.artifactRoot(intake.id),'temporal-'+draft.revision),url);
  mkdirSync(capture.directory,{recursive:true});
  const body=JSON.stringify({url,number:42,title:'Read input',body:acceptance.join('\n\n'),comments:[]});
  writeFileSync(join(capture.directory,'issue.json'),body);
  writeFileSync(join(capture.directory,'dispatch.sha256'),createHash('sha256').update(body).digest('hex'));
  const beforeReview=goalView(await data.goalFacts(store,intake,'Demo'),NOW);
  assert.deepEqual(beforeReview.outcomes[0]?.caseList,item.caseList);
});

test('a contribution hold presents the verifier findings and class alongside the proposed ruling',()=>{
  const findings=['The parser accepts an invalid boundary date.', 'The date fixture demonstrates the mismatch.'];
  const held = goalView(goal({outcomes:[outcome({ticket:ticket('33'),needs:{kind:'replan',id:'H3',
    reason:'Contribution parser: repeated finding',class:'boundary: cutoff date',findings,
    ask:{question:'Use the cutoff rule?',suggestions:[{id:'apply',label:'Use cutoff',amendment:'Apply the cutoff rule to the parser.',consequence:'The parser uses one date boundary.'}]}},
    events:[event('Working',10),event('NeedsOwner',1)],activityWait:at(1)})]}),NOW);
  const need=needOf(held);
  assert.deepEqual(need?.findings,findings);
  assert.match(need?.summary??'',/boundary: cutoff date/);
  assert.equal(need?.suggestions[0]?.text,'Apply the cutoff rule to the parser.');
  const view=dashboardView([held],context);
  assert.equal(held.outcomes[0]?.phase,'needs-owner');
  assert.deepEqual(held.outcomes[0]?.need,need);
  assert.deepEqual(view.needsYou[0]?.need,need);
});

test('the ticket stepper records successful contribution reconciliation and integration',t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-dash-contribution-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const owner=join(directory,'developer'), helper=join(directory,'team','helper-id','developer');
  const verifier=join(directory,'team','helper-id','verifier');
  const reconciliation=join(helper,'reconcile-1'), failed=join(helper,'reconcile-2'), base='a'.repeat(40);
  mkdirSync(owner);
  mkdirSync(helper,{recursive:true});
  writeFileSync(join(helper,'stdin.txt'),ROLE_ASSIGNMENT+JSON.stringify({assignment:{key:'parser'}})+ROLE_EVIDENCE,{flag:'w'});
  for (const [path,exitCode] of [[reconciliation,0],[failed,1]] as const) {
    mkdirSync(path,{recursive:true});
    writeFileSync(join(path,'invocation.json'),JSON.stringify({id:path,args:['-e',
      `execFileSync('git',['-c','core.longpaths=true','merge','--no-overwrite-ignore','-m','Reconcile contribution with lead head','--',"${base}"],{stdio:'inherit',windowsHide:true,env});`]}));
    writeFileSync(join(path,'started.json'),JSON.stringify({id:path,startedAt:at(8)}));
    writeFileSync(join(path,'result.json'),JSON.stringify({id:path,completedAt:at(7),exitCode}));
  }
  mkdirSync(verifier);
  writeFileSync(join(verifier,'stdin.txt'),ROLE_ASSIGNMENT+JSON.stringify({assignment:{key:'parser'}})+ROLE_EVIDENCE);
  writeFileSync(join(verifier,'started.json'),JSON.stringify({id:'review',startedAt:at(7)}));
  writeFileSync(join(verifier,'result.json'),JSON.stringify({id:'review',completedAt:at(6),exitCode:0}));
  writeFileSync(join(verifier,'stdout.log'),JSON.stringify({pass:true,candidate:base,findings:[],evidence:['Acceptance confirmed.']}));
  const reported=timedEvents(directory,terminalEvents({directory:owner,contributions:[{directory:helper,
    contribution:{key:'parser'},assignment:{integrated:true},contributionClosedAt:at(5)}]}));
  const view=goalView(goal({outcomes:[outcome({events:reported.filter(item=>item.stage!=='Contribution integrated'),
    relatedSteps:ticketRelatedSteps(directory,reported)})]}),NOW);
  assert.deepEqual(view.outcomes[0]?.pipeline.filter(step=>step.contribution).map(step=>[step.name,step.state,step.verdict?.pass?'verified':step.note]),[
    ['Helper parser','done','reconciled onto lead head '+base],
    ['Helper parser · Verifier','done','verified'],
    ['Helper parser','done','closed as integrated']]);
});

test('the Orchestrator\'s question is the need, each answer names its question and shows its exact amendment; decisions show with Override, never under Needs you',async()=>{
  const {needOf} = await import('../src/dashboard/dashboard-model.ts');
  const ask = {question:'Which pubDate forms count as dated?',why:'the reviewer found a conflict',review:{verdict:'conflict',objection:'the reviewer found a conflict: Z timestamps are dated'},suggestions:[
    {id:'A1',label:'Apply the ruling',consequence:'Only RFC 1123 is dated.',recommended:true as const,why:'Matches ADR 0002.',amendment:'Settled by the owner, ruling 1: only RFC 1123.'},
    {id:'A2',label:'Keep the acceptance',consequence:'Repair continues; the class may recur.',amendment:'Owner: keep the acceptance as written.'}]};
  const held = goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'replan',id:'H3',reason:'Needs re-planning: 3 rounds for one class of finding (boundary: Feed pubDate parsing).',ask},
    events:[event('Working',10),event('Triage',2),event('NeedsOwner',1)]})]}),NOW);
  assert.equal(held.needsYou,true);
  const need = needOf(held)!;
  assert.equal(need.summary,'#24: the Orchestrator asks: Which pubDate forms count as dated? The reviewer: the reviewer found a conflict: Z timestamps are dated.');
  // A proposal Crucible refused twice names itself and the refusal on the card, with the answer that keeps the acceptance (#1005).
  const {refusedProposalQuestion}=await import('../src/checks/orchestrator-triage.ts');
  const refused=refusedProposalQuestion({decision:'rule',title:'One accepted pubDate format'},'unbounded',
    {stop:'replan',reason:'',brief:{outcome:'',acceptance:[]},ledger:'',verdicts:[],rulings:0,bounded:true,canNarrow:false,previousError:'unbounded'})!;
  const refusedNeed=needOf(goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'replan',id:'H4',reason:'The Verifier rejected the ticket in 3 reviews.',
    ask:{question:refused.question,why:refused.why,suggestions:refused.suggestions},rulingRefused:true},events:[event('Working',10),event('Triage',2),event('NeedsOwner',1)]})]}),NOW))!;
  assert.equal(refusedNeed.summary,'#24: the Orchestrator asks: Keep the acceptance as written, since my rule "One accepted pubDate format" could not be offered (it leaves the inputs it covers open-ended)?');
  assert.deepEqual(refusedNeed.suggestions.map(item=>[item.label,item.action,item.answer]),[['Keep the acceptance','amend','A1'],['Ask the Orchestrator','compose',undefined]]);
  assert.deepEqual(need.suggestions.map(item=>[item.label,item.action,item.outcome,item.hold,item.answer,item.primary]),
    [['Apply the ruling','amend','a','H3','A1',true],['Keep the acceptance','amend','a','H3','A2',undefined],['Ask the Orchestrator','compose',undefined,undefined,undefined,undefined]]);
  assert.equal(need.suggestions[0]!.text,ask.suggestions[0]!.amendment,'the button shows exactly the amendment it applies');
  const decided = {id:'D-1234abcd',kind:'rule' as const,title:'One accepted pubDate format',text:'Settled by Orchestrator (conservative), ruling 1 …',at:at(3),
    by:'orchestrator' as const,status:'active' as const,impact:{nowRejected:['two-digit years'],nowAccepted:[],acceptanceLinesTouched:[],invariantsTouched:[],verifierScope:'one format'},
    review:{verdict:'no-conflict'}};
  const revoked = {...decided,id:'D-0000aaaa',title:'An earlier ruling',status:'revoked' as const,revokedAt:at(5)};
  const running = goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),decided:[revoked,decided],events:[event('Working',2,'a/developer-repair-4')]})]}),NOW);
  assert.equal(running.needsYou,false,'a decision the Orchestrator applied needs nobody');
  assert.equal(needOf(running),undefined);
  assert.deepEqual(running.outcomes[0]!.decided,decided,'the latest active decision, with its impact and review');
  assert.deepEqual(running.outcomes[0]!.decisions!.map(item=>[item.id,item.status]),[['D-0000aaaa','revoked'],['D-1234abcd','active']],'the whole history');
  const finished = goalView(goal({status:'COMPLETED',outcomes:[outcome({key:'a',ticket:ticket('24'),decided:[revoked],receipt:{status:'Delivered'},
    events:[event('Delivered',1)]})]}),NOW);
  assert.equal(finished.outcomes[0]!.decided,undefined,'no active decision to override');
  assert.equal(finished.outcomes[0]!.decisions!.length,1,'a completed ticket keeps its decision history');
});

test('a failed owner split leads with the filing error and recommends retrying the same answer',()=>{
  const reason='The tracker is unavailable';
  const amendment='Settled by the owner: keep the parser here and file the documentation separately.';
  const ask={question:'Split this ticket?',ruleCard:{
    summary:['The work has two parts.','Split the ticket.','A second ticket covers the documentation.'] as [string,string,string],
    fullRule:'Keep the parser here and file the documentation separately.',why:'This proposal needs your decision.',
  },failedAnswer:{id:'A1',reason},suggestions:[
    {id:'A1',label:'Split as proposed',consequence:'The documentation gets its own ticket.',amendment},
    {id:'A2',label:'Keep the acceptance',consequence:'Repair continues.',amendment:'Keep the acceptance as written.',recommended:true as const},
  ]};
  const held=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'replan',id:'H4',reason:'The ticket needs a split.',ask},
    events:[event('NeedsOwner',1)]})]}),NOW);
  const need=dashboardView([held],context).needsYou[0]?.need;
  assert.equal(need?.summary,'The split could not be filed: The tracker is unavailable. Nothing was changed.');
  assert.equal(need?.ruleCard,undefined);
  assert.deepEqual(need?.suggestions.map(item=>[item.label,item.action,item.outcome,item.hold,item.answer,item.primary]),[
    ['Retry split','amend','a','H4','A1',true],['Keep the acceptance','amend','a','H4','A2',undefined],
    ['Ask the Orchestrator','compose',undefined,undefined,undefined,undefined],
  ]);
  assert.equal(need?.suggestions[0]?.text,amendment);
});

test('a narrowed ticket shows its follow-up and counts source reviews while it repairs and after delivery',()=>{
  const kept='Capture each release title',deferred='Publish each captured release';
  const narrowed={title:'Deliver capture',loss:'Releases stay local for now.',acceptance:[kept],
    followUp:{outcome:'Enable publication',url:ticket('25').url}};
  const attempted=[event('Working',30),event('Verifying',29,'a/verifier'),event('Rejected',28,'a/verifier'),
    event('Working',27,'a/developer-repair-1'),event('Verifying',26,'a/verifier-repair-1'),event('Rejected',25,'a/verifier-repair-1')];
  const facts=outcome({ticket:ticket('24'),acceptance:[kept,deferred],events:attempted});
  const running=goalView(goal({outcomes:[facts]}),NOW).outcomes[0]!;
  assert.equal(running.reviewRounds,2);
  const receipt={status:'Delivered',narrowed};
  const finished=goalView(goal({status:'COMPLETED',outcomes:[{...facts,receipt,deliveryMatch:'exact',
    events:[...attempted,event('Working',24,'a/developer-resume-1'),event('Verifying',23,'a/verifier-resume-1'),
      event('Verified',22,'a/verifier-resume-1'),event('Delivered',21)]}]}),NOW);
  const delivered=finished.outcomes[0]!;
  assert.equal(delivered.state,'delivered');
  assert.deepEqual(delivered.narrowed,narrowed);
  assert.equal(delivered.reviewRounds,3);
  assert.deepEqual(delivered.checklist,[{text:kept,met:true},{text:deferred,deferred:true}]);
  assert.deepEqual(trackerLinks(finished,delivered).map(({text,url})=>[text,url]),[['#24',ticket('24').url],['Narrowed · Follow-up',ticket('25').url]]);
});

test('a hold for an undefined term asks the current question and never makes "keep the acceptance" the primary answer',async()=>{
  const {needOf} = await import('../src/dashboard/dashboard-model.ts');
  // The acceptance leaves "after the report" undefined. The triage turn asked the owner; the Factory adds only the unrecommended fallback.
  const reason='The ticket does not define "after the report" for text output modes that append more output, including --top.';
  const question='Does "after the report" mean after all text output, including the --top list?';
  const asked=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'replan',id:'H1',reason,class:'format: after the report',
    ask:{question,why:'The acceptance names no order for --top.',suggestions:[{id:'A1',label:'Keep the acceptance',
      consequence:'Repairs continue under the current acceptance.',amendment:'Owner: keep the acceptance as written. Continue the repairs with the latest findings.'}]}},
    events:[event('Working',10),event('Triage',2),event('NeedsOwner',1)]})]}),NOW);
  const need=needOf(asked)!;
  assert.equal(need.kind,'re-planning');
  assert.match(need.summary,/the Orchestrator asks: Does "after the report" mean after all text output, including the --top list\?/);
  assert.deepEqual(need.suggestions.map(item=>[item.label,item.primary]),[['Keep the acceptance',undefined],['Ask the Orchestrator',undefined]]);
  // Without a triage question the card states the undefined term itself, not a repeated class.
  const plainHold=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'replan',id:'H2',reason,class:'format: after the report'},
    events:[event('Working',10),event('NeedsOwner',1)]})]}),NOW);
  const definition=needOf(plainHold)!;
  assert.equal(definition.kind,'re-planning');
  assert.equal(definition.summary,'#24 needs a definition: '+reason);
  assert.doesNotMatch(definition.summary,/rejected|same class/);
  assert.deepEqual(definition.suggestions.map(item=>[item.label,item.action,item.primary]),[['Define it','compose',true],['Ask the Orchestrator','compose',undefined]]);
  assert.match(definition.suggestions[0]!.text!,/does not define "after the report"/);
  assert.ok(definition.suggestions.every(item=>!/keep the acceptance/i.test(item.text??'')));
});

test('a final review hold for a verdict missing its evidence names the fields and run, and offers to integrate on the recorded evidence (#61)',async()=>{
  const {needOf} = await import('../src/dashboard/dashboard-model.ts');
  const reason='Final review could not run: The final review passed without observed evidence: nonempty "evidence" and "goalEvidence" arrays are required. Missing or malformed: evidence, goalEvidence. The reviewer was asked to resubmit once. Reviewer run 7d1f, verdict in C:\\state\\verifier-correction.';
  const held=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'recheck',id:'H2',reason,
    resumeCondition:'Re-checking again fails the same way: the reviewer left out the same fields. Accept the reviewer pass on the Verifier\'s recorded evidence, or restore the reviewer, then Re-check.',
    ask:{question:'The final reviewer passed the goal with no findings but did not return its evidence arrays. Integrate on its pass and the Verifier\'s recorded evidence?',
      suggestions:[{id:'A1',label:'Integrate on the reviewer pass and the recorded evidence',consequence:'Delivers the reviewed candidate.',
        acceptFinalReview:true,amendment:'Owner: integrate on the final reviewer\'s pass and the Verifier\'s recorded evidence.'}]}},
    events:[event('NeedsOwner',1)]})]}),NOW);
  const need=needOf(held)!;
  assert.equal(need.kind,'re-check');
  assert.match(need.summary,/Missing or malformed: evidence, goalEvidence\./);
  assert.match(need.summary,/Reviewer run 7d1f/);
  assert.doesNotMatch(need.summary,/the Orchestrator asks/);
  assert.deepEqual(need.suggestions.map(item=>[item.label,item.action,item.answer]),
    [['Re-check','recheck',undefined],['Integrate on the reviewer pass and the recorded evidence','amend','A1'],['Ask the Orchestrator','compose',undefined]]);
});

// Public #57 follow-up (#906): a Re-check that would fail the same way again is not offered, on the card or in the goal's actions.
test('a final review hold that withholds Re-check offers no Re-check action and keeps its other answers',async()=>{
  const {needOf} = await import('../src/dashboard/dashboard-model.ts');
  const reason='Final review could not run: The owner report is missing.';
  const needs={kind:'recheck' as const,id:'H3',reason,
    resumeCondition:'Re-check is not offered because it would fail the same way: amend the ticket so a Developer repairs the candidate.',
    recheckWithheld:true as const};
  const withheld=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs,events:[event('NeedsOwner',1)]})]}),NOW);
  const need=needOf(withheld)!;
  assert.equal(need.kind,'re-check');
  assert.deepEqual(need.suggestions.map(item=>item.action),['compose']);
  assert.match(need.summary,/Re-check is not offered/);
  assert.match(need.summary,/amend the ticket/);
  assert.ok(!withheld.actions.includes('recheck'));
  assert.equal(withheld.recheck,undefined);
  const offered=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{...needs,recheckWithheld:undefined,resumeCondition:'Re-checking again fails the same way.'},
    events:[event('NeedsOwner',1)]})]}),NOW);
  assert.ok(offered.actions.includes('recheck'));
  assert.deepEqual(needOf(offered)!.suggestions.map(item=>item.action).slice(0,1),['recheck']);
  const accept={id:'A1',label:'Integrate on the reviewer pass and the recorded evidence',consequence:'Delivers.',acceptFinalReview:true as const,amendment:'Owner: integrate.'};
  const withAnswer=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{...needs,ask:{question:'Integrate?',suggestions:[accept]}},events:[event('NeedsOwner',1)]})]}),NOW);
  assert.deepEqual(needOf(withAnswer)!.suggestions.map(item=>[item.action,item.answer]),[['amend','A1'],['compose',undefined]]);
});

test('a Verifier that vanished twice holds with its own reason and the answer to run the review again, not an Orchestrator question',async()=>{
  const {needOf} = await import('../src/dashboard/dashboard-model.ts');
  const reason='The Verifier ended without a result twice: its process was interrupted, for example by a host restart or a stop.';
  const held=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'decision',id:'H2',reason,
    ask:{question:'Run the review again?',why:'No verdict was read.',suggestions:[{id:'A1',label:'Run the review again',consequence:'A new Verifier reviews the same candidate.',
      recommended:true,rerunReview:true,amendment:''}]}},events:[event('NeedsOwner',1)]})]}),NOW);
  const need=needOf(held)!;
  assert.equal(need.kind,'owner-decision');
  assert.match(need.summary,/ended without a result twice/);
  assert.doesNotMatch(need.summary,/the Orchestrator asks/);
  const again=need.suggestions.find(item=>item.answer==='A1');
  assert.deepEqual([again?.label,again?.action,again?.hold,again?.primary],['Run the review again','amend','H2',true]);
});

test('a whole-goal final review hold offers the answer without naming a ticket, and Re-check stays primary (#61)',()=>{
  const aggregateHold={id:'H2',kind:'recheck' as const,reason:'Final review could not run: The final review passed without observed evidence.',
    resumeCondition:'Re-checking again fails the same way.',ask:{question:'Integrate?',suggestions:[{id:'A1',label:'Integrate on the reviewer pass and the recorded evidence',
      consequence:'Delivers.',acceptFinalReview:true as const,amendment:'Owner: integrate on the final reviewer\'s pass and the Verifier\'s recorded evidence.'}]}};
  const facts={...goal({title:'Deliver the export and archive',tickets:[ticket('8'),ticket('9')],outcomes:[
    outcome({key:'export',receipt:{status:'Delivered'}}),outcome({key:'archive',receipt:{status:'Delivered'}}),
  ]}),aggregateHold};
  const card=dashboardView([goalView(facts,NOW)],context).needsYou[0]?.need;
  assert.equal(card?.kind,'re-check');
  const accept=card.suggestions.find(item=>item.answer==='A1');
  assert.equal(accept?.action,'amend');
  assert.equal(accept?.outcome,undefined);
  assert.equal(accept?.hold,'H2');
  assert.equal(accept?.primary,undefined);
  assert.equal(card.suggestions.find(item=>item.primary)?.action,'recheck');
});

test('a narrowing review that cannot clear the follow-up shows its objection and only offers continued repair',()=>{
  const objection='The reviewer did not confirm how the follow-up verifies publication.';
  const held=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'decision',id:'H4',
    reason:'Two successive reviews found distinct defects.',ask:{question:'Continue repairs under the current acceptance?',why:objection,
      review:{verdict:'no-conflict',objection},suggestions:[{id:'A1',label:'Keep the acceptance',consequence:'Repairs continue.',
        amendment:'Owner: keep the current acceptance.',recommended:true}]}},events:[event('NeedsOwner',1)]})]}),NOW);
  const need=dashboardView([held],context).needsYou[0]?.need;
  assert.ok(need);
  assert.ok(need.summary.includes(objection));
  assert.deepEqual(need.suggestions.filter(item=>item.answer).map(item=>item.label),['Keep the acceptance']);
});

// Public #45: the brief offered a free-form ruling on a re-check hold that the workflow then refused.
test('a hold that takes only its offered answers from a superagent carries that to the owner view',async t=>{
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-ruling-refused-'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const reason='Final review could not run: The final review returned no usable verdict.';
  const brief=(rulingRefused:boolean)=>{
    const held=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'recheck',id:'H1',reason,...(rulingRefused?{rulingRefused:true as const}:{})},
      events:[event('NeedsOwner',1)]})]}),NOW);
    assert.equal(held.outcomes[0]?.rulingRefused,rulingRefused?true:undefined);
    const view=dashboardView([held],context);
    queue.observe(watchObservation(view));
    const id=queue.superagents.snapshot().events.filter(item=>item.event.kind==='needs-owner').at(-1)!.event.id;
    return buildSuperagentBrief(queue.superagents,id,undefined,view,[]);
  };
  const accepted=brief(false);
  assert.match(accepted.ruling??'',/write \{"decision"/);
  assert.ok(accepted.commands.some(command=>command.startsWith('crucible superagent answer ')));
  // The workflow refuses only a superagent's ruling: the owner's own brief still offers one. test/superagent.test.ts covers identities.
  const owner=brief(true);
  assert.equal(owner.rulingRefused,false);
  assert.match(owner.ruling??'',/write \{"decision"/);
  assert.ok(owner.ways.some(way=>way.answer==='recheck'));
});

test('a ticket that spends its two repairs after an owner answer shows its new decision hold',()=>{
  const reason='Stopped after 2 repair rounds; the last findings remain.';
  const findings=['The amended input still fails validation.'];
  const held=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),
    needs:{kind:'decision',id:'H2',reason,findings},events:[event('NeedsOwner',1)]})]}),NOW);
  const need=dashboardView([held],context).needsYou[0]?.need;
  assert.equal(need?.kind,'owner-decision');
  assert.equal(need?.id,'H2');
  assert.ok(need?.summary.includes(reason));
  assert.deepEqual(need?.findings,findings);
});

test('a narrowing option remains visible when the ticket has used triage',()=>{
  const reason='Narrowing option: defer "Publish captured releases" to a follow-up ticket.\nThe Verifier found new defects within acceptance in 2 successive reviews.';
  const findings=['Publication uses the wrong destination'];
  const held=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),
    needs:{kind:'decision',id:'H2',reason,findings},events:[event('NeedsOwner',1)]})]}),NOW);
  const need=dashboardView([held],context).needsYou[0]?.need;
  assert.equal(need?.kind,'owner-decision');
  assert.match(need?.summary??'',/Narrowing option: defer "Publish captured releases"/);
  assert.deepEqual(need?.findings,findings);
});

test('a failed owner ruling shows the recording error with the answer on the reopened hold',()=>{
  const reason='Could not write the findings ledger',amendment='Use one date format.';
  const ask={question:'Which date format should we use?',failedAnswer:{id:'A1',reason},suggestions:[
    {id:'A1',label:'Apply the ruling',consequence:amendment,amendment,decision:{kind:'rule' as const}},
    {id:'A2',label:'Keep the acceptance',consequence:'Repair continues.',amendment:'Keep the acceptance as written.'},
  ]};
  const held=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'replan',id:'H4',reason:'The ticket needs a ruling.',ask},
    events:[event('NeedsOwner',1)]})]}),NOW);
  const need=dashboardView([held],context).needsYou[0]?.need;
  assert.equal(need?.summary,`The ruling could not be recorded. ${reason}.`);
  assert.deepEqual(need?.suggestions.slice(0,2).map(({label,hold,answer,primary})=>[label,hold,answer,primary]),[
    ['Retry ruling','H4','A1',true],['Keep the acceptance','H4','A2',undefined],
  ]);
});

test('a failed triage preparation shows the unreadable requirement on the owner hold',async()=>{
  const {needOf}=await import('../src/dashboard/dashboard-model.ts');
  const finding='Cannot read requirement source "docs/adr/oversized.md": exceeds the 8 MiB output limit';
  const held=goalView(goal({outcomes:[outcome({ticket:ticket('24'),needs:{kind:'replan',class:'boundary: validation',
    reason:finding+'\nThe ticket does not define the date format.',findings:[finding]},events:[event('NeedsOwner',1)]})]}),NOW);
  assert.equal(held.needsYou,true);
  assert.deepEqual(needOf(held)?.findings,[finding]);
});

test('a finished ticket reads its decision history from the ledger kept for its tracker ticket',async()=>{
  const {ticketDecisions} = await import('../src/dashboard/dashboard-data.ts');
  const {createHash} = await import('node:crypto');
  const state = mkdtempSync(join(tmpdir(),'hf-decisions-')),url = 'https://github.com/acme/ledger-lab/issues/24';
  mkdirSync(join(state,'ledgers'));
  writeFileSync(join(state,'ledgers',createHash('sha256').update(url).digest('hex').slice(0,32)+'.json'),JSON.stringify({version:1,entries:[],
    decisions:[{id:'D-1',kind:'rule',title:'One format',text:'Settled by Orchestrator',by:'orchestrator',at:at(9),status:'revoked'},{id:'D-2',kind:'split',title:'',text:'',by:'orchestrator',at:at(8),status:'revoked'}]}));
  assert.deepEqual(ticketDecisions(state,url)?.map(item=>item.id),['D-1'],'a remainder claim without decision text is not shown');
  assert.equal(ticketDecisions(state,'https://github.com/acme/ledger-lab/issues/25'),undefined);
});

test('a delivered rerun shows narrowing decisions that belong to its own receipt',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-narrowed-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'p',repo:state,target:'main',checks:[]});
  const acceptance=['Capture titles','Publish releases'],created=store.createIntake('p','Release titles',{
    brief:{outcome:'Release titles',acceptance,dependencies:[]},backend:null});
  const link='https://github.com/acme/releases/issues/13',followUp='https://github.com/acme/releases/issues/14';
  store.claimTicket({intake:created.id,outcome:'outcome',title:'Release titles',ticket:{tracker:'github',id:'13',url:link}});
  const narrowed={title:'Capture titles',loss:'Publication is deferred.',acceptance:[acceptance[0]!],followUp:{outcome:'Publish releases',url:followUp}};
  const record={id:'D-01234567',kind:'narrow',status:'active',by:'owner',at:at(9),title:narrowed.title,text:'Deliver capture first.',
    narrowing:{loss:narrowed.loss,acceptance:narrowed.acceptance},remainder:{outcome:narrowed.followUp.outcome,url:followUp}};
  mkdirSync(join(state,'ledgers'));
  const name=createHash('sha256').update(link).digest('hex').slice(0,32)+'.json';
  writeFileSync(join(state,'ledgers',name),JSON.stringify({version:1,entries:[],decisions:[record]}));
  const runId='01a21c6f-d98d-7eb4-bd66-084d9404f44d';
  const intake={...created,temporalAdmission:{revision:0,namespace:'default',taskQueue:'q',fingerprint:'f',workflowId:'goal',runId}};
  const data=new DashboardData(state,context.temporalUi);
  for(const scope of [undefined,narrowed]){
    data.reports.set(runId,{value:{status:'COMPLETED',runId,receipts:[{key:'outcome',status:'Delivered',narrowed:scope}]}});
    const facts=(await data.goalFacts(store,intake,'Release titles')).outcomes[0]!;
    assert.deepEqual(facts.decided?.map(item=>item.id),scope?[record.id]:undefined);
  }
});

test('archiving hides an idle project and keeps its history; one with work running or waiting stays in view',async()=>{
  const {archivedProjects,setArchived} = await import('../src/project/dashboard-archive.ts');
  const state = mkdtempSync(join(tmpdir(),'hf-archive-'));
  const store = new FactoryStore(join(state,'factory.sqlite'));
  try {
    store.registerProject({id:'testbed',repo:state,target:'main',checks:[]});
    store.close();
    assert.equal(setArchived(state,'testbed',true),true);assert.equal(setArchived(state,'testbed',true),false,'idempotent');
    assert.deepEqual(archivedProjects(state),['testbed']);
    assert.equal(existsSync(join(state,'factory.sqlite')),true,'nothing is deleted');
    const archived = {id:'testbed',name:'testbed',archived:true as const};
    const idle = dashboardView([],{...context,projects:[archived]});
    assert.deepEqual(projectBlocks(idle).map(block=>block.id),[],'an idle archived project is hidden');
    assert.deepEqual(projectBlocks(idle,Date.now(),true).map(block=>block.id),['testbed'],'Show archived brings it back');
    const busy = dashboardView([goalView(goal({project:'testbed'}),NOW)],{...context,projects:[archived]});
    assert.deepEqual(projectBlocks(busy).map(block=>block.id),['testbed'],'work there keeps it in view');
    assert.equal(setArchived(state,'testbed',false),true);
    assert.deepEqual(archivedProjects(state),[]);
  } finally {rmSync(state,{recursive:true,force:true});}
});

test('a proposed source text rule names its effect, recommended answer, and waiting tickets',()=>{
  const ruleCard = {summary:['Secrets in imported text kept getting through.','Check imported text for three supported forms.','Would refuse: files that contain a password.'] as [string,string,string],
    why:'The proposal still needs an independent check.',fullRule:'Check source text for an exact match.'};
  const ask = {question:'An internal finding class',ruleCard,suggestions:[
    {id:'A1',label:'Use the proposed rule',recommended:true as const,why:'It gives the work a concrete rule.',consequence:'Use the proposed limit.',amendment:'Internal amendment'},
    {id:'A2',label:'Keep trying under the current wording',consequence:'Work may stop again.',amendment:'Keep the brief'}]};
  const view = goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('NeedsOwner',1)],
    needs:{kind:'replan',id:'H1',reason:'boundary: imported text',ask}}),
    outcome({key:'reporting',ticket:ticket('42'),dependencies:['source']})]}),NOW);
  const need=needOf(view);
  assert.deepEqual(need?.ruleCard?.summary,ruleCard.summary);
  assert.equal(need?.ruleCard?.blocked,'#42 waits for this decision.');
  assert.deepEqual(need?.suggestions.filter(item=>item.primary).map(item=>[item.label,item.answer]),[['Use the proposed rule','A1']]);
  const recheck=needOf(goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('NeedsOwner',1)],
    needs:{kind:'recheck',id:'H1',reason:'The check needs an available service.',ask}})]}),NOW));
  assert.deepEqual(recheck?.suggestions.find(item=>item.action==='recheck')?.outcome,'source');
  assert.equal(recheck?.kind,'re-check');
});

test('a Re-check rule card shows the check stop alongside the proposed ruling',()=>{
  const reason='The full check failed after a clean review.';
  const ask={question:'Apply the proposed format?',ruleCard:{summary:['The date was ambiguous.','Use one format.','Other forms are refused.'] as [string,string,string],
    fullRule:'Accept RFC 1123.',why:'This proposal needs your decision.'},
    suggestions:[{id:'A1',label:'Use the proposed rule',consequence:'Apply the format.',amendment:'Use RFC 1123.'}]};
  const held=goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('NeedsOwner',1)],
    needs:{kind:'recheck',id:'H1',reason,ask}})]}),NOW);
  const need=dashboardView([held],context).needsYou[0]?.outcomes[0]?.need;
  assert.equal(need?.recheckReason,reason);
  assert.deepEqual(need?.ruleCard?.summary,ask.ruleCard.summary);
  assert.deepEqual(need?.suggestions.slice(0,2).map(item=>[item.action,item.outcome]),[['amend','source'],['recheck','source']]);
});

test('a dirty target tells the owner which file to commit or stash and offers Re-check',()=>{
  const reason='Commit or stash "crucible.json".';
  const resumeCondition='Once the target worktree is clean, choose Re-check to retry publication.';
  const held=goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('NeedsOwner',1)],
    needs:{kind:'recheck',id:'H1',reason,resumeCondition,publication:true}})]}),NOW);
  const need=dashboardView([held],context).needsYou[0]?.outcomes[0]?.need;
  assert.ok(need);
  assert.match(need.summary,/Commit or stash "crucible\.json"/);
  assert.equal(held.outcomes[0]?.step,'Waiting for your Re-check');
  assert.deepEqual(need.suggestions.filter(item=>item.action==='recheck').map(item=>[item.outcome,item.hold,item.why]),
    [['source','H1',resumeCondition]]);
});

test('a joint publication hold appears on the goal with a Re-check action',()=>{
  const reason='Commit or stash "joint-addition.txt".';
  const resumeCondition='Once the target worktree is clean, choose Re-check to retry publication.';
  const hold={kind:'recheck' as const,id:'joint-hold',reason,resumeCondition,publication:true as const};
  const integration={keys:['source','sibling'],files:['joint-addition.txt'],state:'integrating' as const,
    directory:'joint/developer',startedAt:at(12)};
  const view=goalView(goal({aggregateHold:hold,outcomes:[
    outcome({key:'source',ticket:ticket('41'),integration}),outcome({key:'sibling',ticket:ticket('42'),integration}),
  ]}),NOW);
  assert.equal(view.step,'Publication waiting for Re-check');
  assert.equal(view.pipeline.find(step=>step.id==='final-review')?.state,'todo');
  for(const item of view.outcomes){
    const step=item.pipeline.find(step=>step.id==='ticket-integration');
    assert.equal(step?.state,'current');
    assert.doesNotMatch(step?.note??'',/until/i);
  }
  const need=dashboardView([view],context).needsYou[0]?.need;
  assert.match(need!.summary,/joint-addition\.txt/);
  assert.deepEqual(need?.suggestions.filter(item=>item.action==='recheck').map(item=>[item.outcome,item.hold,item.why]),
    [[undefined,hold.id,resumeCondition]]);
});

test('a Re-check question keeps the actual failed command and owner action visible',()=>{
  const reason='Required check lint failed in a clean checkout (exit code 1). Last output: fixture-lint: command not found.\nRestore the missing tool or dependencies, then choose Re-check.\nWrong command? Fix crucible.json in the project, commit it, then cancel and start the request again.';
  const ask={question:'Can you restore the lint tool?',suggestions:[]};
  const held=goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('NeedsOwner',1)],
    needs:{kind:'recheck',id:'H1',reason,ask}})]}),NOW);
  const need=dashboardView([held],context).needsYou[0]?.outcomes[0]?.need;
  assert.equal(need?.recheckReason,reason);
  assert.match(need!.summary,/restore the lint tool/);
  assert.deepEqual(need?.suggestions.filter(item=>item.action==='recheck').map(item=>[item.outcome,item.hold]),[['source','H1']]);
});

test('an automatic re-check followed by an environmental hold preserves dashboard evidence',()=>{
  const reason='Required check system failed in a clean checkout (exit code 17). Last output: port 7233 is already in use.\nChoose Re-check to rerun the recorded command.';
  const held=goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('CheckFailed',1),event('NeedsOwner',2)],
    needs:{kind:'recheck',id:'H1',reason,findings:['Its output ends:\nport 7233 is already in use.']}})]}),NOW);
  const need=dashboardView([held],context).needsYou[0]?.outcomes[0]?.need;
  assert.match(need?.summary??'',/system.*exit code 17.*Last output: port 7233 is already in use/);
  assert.deepEqual(need?.suggestions.filter(item=>item.action==='recheck').map(item=>[item.outcome,item.hold]),[['source','H1']]);
});

test('dashboard push settings and the VAPID public key require an owner session on the addressed origin',async()=>{
  const scratch=mkdtempSync(join(tmpdir(),'hf-dashboard-notifications-'));
  const fixture=join(scratch,'fixture.json'),origin='https://desk.example.invalid',host=new URL(origin).host;
  mkdirSync(join(scratch,'crucible'));
  writeFileSync(join(scratch,'crucible','config.json'),JSON.stringify({dashboard:{origins:[origin]}}));
  writeFileSync(fixture,JSON.stringify(fixtureStates().idle));
  const entry=fileURLToPath(new URL('../src/dashboard.ts',import.meta.url));
  const child=spawn(process.execPath,['--no-warnings',entry,'--fixture',fixture,'--port','0'],
    {env:{...process.env,LOCALAPPDATA:scratch,CRUCIBLE_CONFIG:join(scratch,'crucible','config.json')},stdio:['ignore','pipe','inherit'],windowsHide:true});
  const exited=once(child,'close');
  try{
    const port=await Promise.race([dashboardFixturePort(child),exited.then(()=>{throw Error('Dashboard fixture exited.');})]);
    const call=(path:string,headers:Record<string,string>={},body?:unknown)=>new Promise<{
      status:number;cookie?:string;location?:string;type?:string;text:string;
    }>((resolve,reject)=>{
      const request=httpRequest({host:'127.0.0.1',port,path,method:body===undefined?'GET':'POST',
        headers:{host,...(body===undefined?{}:{origin,'content-type':'application/json'}),...headers}},response=>{
        let text='';response.on('data',chunk=>{text+=chunk;});response.on('end',()=>resolve({status:response.statusCode!,
          cookie:response.headers['set-cookie']?.[0]?.split(';')[0],location:response.headers.location,type:response.headers['content-type'],text}));
      });
      request.on('error',reject);request.end(body===undefined?undefined:JSON.stringify(body));
    });
    assert.equal((await call('/api/notifications')).status,401);
    assert.equal((await call('/api/notifications',{host:`127.0.0.1:${port}`})).status,401);
    const health=JSON.parse((await call('/api/health',{host:`127.0.0.1:${port}`})).text);
    const directory=dashboardCredentials(fixture,scratch);
    const opened=await call('/'+new URL(ownerLink(origin,readFileSync(join(directory,'owner-key'),'utf8'),health.instance)).search);
    assert.equal(opened.status,303);
    const owner={cookie:opened.cookie!,'x-hf-owner-origin':opened.location!.split('#owner=')[1]!};
    assert.equal((await call('/api/notifications',{cookie:owner.cookie})).status,401);
    const settings=await call('/api/notifications',owner);
    assert.equal(settings.status,200);
    const {publicKey,devices}=JSON.parse(settings.text);
    assert.match(publicKey,/^[A-Za-z0-9_-]{87}$/);
    assert.deepEqual(devices,[]);
    assert.equal(JSON.parse((await call('/api/notifications',owner)).text).publicKey,publicKey);
    assert.equal((await call('/api/notifications',{...owner,origin:'https://other.example.invalid','sec-fetch-site':'cross-site'},{kind:'remove',id:'x'})).status,403);
    assert.equal((await call('/api/notifications',owner,{kind:'subscribe',subscription:{endpoint:'https://other.example.invalid/push'}})).status,400);
    assert.match((await call('/service-worker.js')).type!,/^text\/javascript/);
    assert.equal(JSON.parse((await call('/manifest.webmanifest')).text).display,'standalone');
  }finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exited;
    rmSync(scratch,{recursive:true,force:true});
  }
});

test('slow phone pushes leave the dashboard and watcher responsive with a fixed number of active sends',async t=>{
  const scratch=mkdtempSync(join(tmpdir(),'hf-dashboard-slow-push-'));
  let queue:WatchQueue|undefined;
  t.after(()=>{try{queue?.close();}finally{rmSync(scratch,{recursive:true,force:true});}});
  const state=join(scratch,'state'),preload=join(scratch,'push-double.mjs');
  mkdirSync(state);
  new FactoryStore(join(state,'factory.sqlite')).close();
  const watcher=queue=new WatchQueue(state,{autoOwnerWake:false}),directory=dashboardCredentials(state,scratch);
  const now=Date.now();
  // Subscribed before the warning first showed, so its push reaches every device.
  const notifications=new OwnerNotifications(directory,{now:()=>now-4*60_000});
  const devices=24,point=createECDH('prime256v1').generateKeys().toString('base64url');
  try{
    for(let i=0;i<devices;i++)notifications.subscribe({endpoint:`https://fcm.googleapis.com/fcm/send/fixture-${i}`,
      keys:{auth:randomBytes(16).toString('base64url'),p256dh:point}});
  }finally{notifications.close();}
  // The warning has shown for three minutes, so its push is due (#952).
  const wake=(kind:'banner'|'escalation')=>watcher.observe({time:new Date(now-(kind==='banner'?3*60_000:0)).toISOString(),complete:true,active:[],uncertain:[],candidates:[
    {key:kind,event:{kind,project:null,goal:null,ticket:null,reason:'Fixture wake.'}},
  ]});
  wake('banner');
  writeFileSync(preload,`import {OwnerNotifications} from ${JSON.stringify(new URL('../src/superagent/owner-notifications.ts',import.meta.url).href)};
    import {DashboardData} from ${JSON.stringify(new URL('../src/dashboard/dashboard-data.ts',import.meta.url).href)};
    import {WatchQueue} from ${JSON.stringify(new URL('../src/superagent/watch-queue.ts',import.meta.url).href)};
    // The dashboard's own snapshot has no fixture warning: keep reporting it as shown so its queued pushes stay.
    const showing=new Set(),wakeEventsAfter=WatchQueue.prototype.wakeEventsAfter;
    WatchQueue.prototype.wakeEventsAfter=function(...args){
      const batch=wakeEventsAfter.apply(this,args);
      for(const event of batch.events)if(event.kind==='banner')showing.add(event.id);
      return {...batch,showingWarnings:[...batch.showingWarnings,...showing]};
    };
    // Keep the per-device cooldown independent of the host's scheduling and the HTTP deadline.
    Date.now=()=>${now};
    DashboardData.prototype.observeTemporal=async function(){this.health={value:{runs:new Set()}};};
    const release=Promise.withResolvers(),first=Promise.withResolvers();
    let stopping=false;
    const interval=globalThis.setInterval;
    globalThis.setInterval=(callback,ms,...args)=>{
      if(ms!==3000)return interval(callback,ms,...args);
      process.on('message',async message=>{
        if(message==='release')release.resolve();
        if(message==='poll'){await callback(...args);if(!stopping)process.send({poll:true});}
        if(message==='shutdown'){
          stopping=true;
          process.emit('SIGTERM','SIGTERM');
          first.resolve();
          release.resolve();
          process.disconnect();
        }
      });
      return interval(()=>{},60000);
    };
    const sendDelivery=OwnerNotifications.prototype.sendDelivery;
    OwnerNotifications.prototype.sendDelivery=async function(delivery,claimed){
      const accepted=await sendDelivery.call(this,delivery,claimed);
      if(!stopping&&accepted&&delivery.pending?.[0]?.kind==='escalation')process.send({escalationDelivered:true});
      return accepted;
    };
    let requests=0,inFlight=0;
    globalThis.fetch=async(endpoint,{signal}={})=>{
      if(!String(endpoint).startsWith('https://fcm.googleapis.com/fcm/send/fixture-'))throw Error('Unexpected request');
      if(!(signal instanceof AbortSignal))throw Error('Push request has no timeout signal.');
      const gate=++requests===1?first:release;
      inFlight++;
      if(!stopping)process.send({active:inFlight});
      try{
        await gate.promise;
        return new Response(null,{status:201});
      }finally{inFlight--;}
    };`);
  const entry=fileURLToPath(new URL('../src/dashboard.ts',import.meta.url));
  const child=spawn(process.execPath,[`--import=${pathToFileURL(preload).href}`,entry,'--state',state,'--port','0'],
    {env:{...process.env,LOCALAPPDATA:scratch,CRUCIBLE_CONFIG:join(scratch,'config.json'),HERDR_FACTORY_DASHBOARD:'off',
      HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1',HF_DASHBOARD_PREVIEW:undefined},stdio:['ignore','pipe','inherit','ipc'],windowsHide:true});
  const exited=once(child,'close');
  const stopped=new AbortController();
  void exited.then(()=>stopped.abort(Error('Dashboard fixture exited.')));
  const activeAtStart:number[]=[];
  let polled=false,escalationsDelivered=0;
  child.on('message',(event:{active?:number;poll?:boolean;escalationDelivered?:boolean})=>{
    if(event.active!==undefined)activeAtStart.push(event.active);
    if(event.poll)polled=true;
    if(event.escalationDelivered)escalationsDelivered++;
  });
  const count=(kind:string,status?:string)=>{
    using db=new DatabaseSync(dashboardNotificationsFile(directory),{readOnly:true,timeout:1000});
    return Number(db.prepare(`SELECT count(*) AS total FROM push_events
      WHERE kind=? AND (? IS NULL OR status=?)`).get(kind,status??null,status??null)?.total);
  };
  const waitFor=async(condition:()=>boolean,message:string)=>{
    if(condition())return;
    const signal=AbortSignal.any([stopped.signal,AbortSignal.timeout(10_000)]);
    try{
      for await(const _ of on(child,'message',{signal}))if(condition())return;
    }catch(error){throw Error(message,{cause:error});}
  };
  try{
    const port=await Promise.race([dashboardFixturePort(child),exited.then(()=>{throw Error('Dashboard exited.');})]);
    await waitFor(()=>activeAtStart.length>=4,'the phone sender did not fill four slots');
    assert.deepEqual(activeAtStart,[1,2,3,4],'a slow service must receive four requests at a time');
    assert.equal(count('banner','sending'),4,'only requests that started have a claim');
    wake('escalation');
    const response=await fetch(`http://127.0.0.1:${port}/api/dashboard`,{signal:AbortSignal.timeout(3500)});
    assert.equal(response.status,200);
    assert.equal((await response.json()).snapshot.state,state);
    child.send('poll');
    await waitFor(()=>polled,'the watcher did not poll while all pushes were stalled');
    assert.equal(count('escalation'),devices,'the watcher did not advance while all pushes were stalled');
    assert.equal(activeAtStart.length,4);
    watcher.close();
    queue=undefined;
    child.send('release');
    // Wait for committed sends over IPC so the test reader does not contend with SQLite writes.
    await waitFor(()=>escalationsDelivered>=devices-4,'the available slots did not drain the escalations');
    assert.equal(count('escalation','delivered'),devices-4,'the four devices already claimed for banners stay in cooldown');
    assert.ok(count('banner','sending')>0,'the first push is still running');
    assert.equal(Math.max(...activeAtStart),4);
  }finally{
    if(child.connected)child.send('shutdown',()=>{});
    const kill=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');},5000);
    try{await exited;}finally{clearTimeout(kill);}
  }
});

test('the project page labels dollar spend as estimated, names models without a price and counts runs without usage (#765, #795)',()=>{
  const h=(tag:string,attributes:unknown,...children:unknown[])=>({tag,attributes,children});
  const report=(total:Record<string,unknown>)=>({total:{tokens:120_000,usd:0.4,usageStatus:'complete',costStatus:'complete',
    unpriced:0,unpricedModels:[],...total},work:[{goal:'g',ticket:'o'}]});
  const page=(total:Record<string,unknown>)=>JSON.stringify(projectPage(h,{details:{setup:{repo:'r',target:'main',tracker:{type:'none'},roles:[],checks:[],parallelism:'auto',maxRepairRounds:5,
    triage:{narrowingRounds:2},budgets:{projectDay:{usd:5}},caseListRequired:false},readiness:[],
    spend:{7:report(total),30:report(total),today:report(total),goals:[]}} as never,snapshot:dashboardView([],context),id:'p',days:7,now:NOW}));
  assert.match(page({}),/"aria-label":"Spend in the last 7 UTC days 120,000 tokens \/ \$0\.40 \(estimated\)"/);
  assert.match(page({}),/"aria-label":"Project spend today \(UTC\) 120,000 tokens \/ \$0\.40 \(estimated\) of \$5\.00"/);
  const partly=page({costStatus:'partly unknown',unpriced:1,unpricedModels:['claude-unreleased-9']});
  assert.match(partly,/\$0\.40 \(estimated, partly unknown, no price for claude-unreleased-9\) of \$5\.00/);
  assert.match(page({costStatus:'unknown',usd:0,unpriced:2,unpricedModels:['claude-unreleased-9']}),
    /Unknown \(no price for claude-unreleased-9\) of \$5\.00/);  assert.match(page({unreported:2,inFlight:1}),
    /"aria-label":"Spend in the last 7 UTC days 120,000 tokens \/ \$0\.40 \(estimated\) · 2 runs usage unknown, 1 run in flight"/);
});

test('project Stats count a cancelled ticket in a terminated goal as Cancelled',()=>{
  const view=goalView(goal({status:'TERMINATED',closedAt:at(1),outcomes:[
    outcome({key:'cancelled',cancelled:true,events:[event('Working',2)]}),
    outcome({key:'stopped',events:[event('Working',2)]}),
  ]}),NOW);
  assert.equal(view.step,'Terminated');
  const stats=projectStats(dashboardView([view],context),'p',7);
  for(const [id,status] of [['cancelled','Cancelled'],['stopped','Stopped']] as const){
    const metric=stats.find(metric=>metric.id===id);
    assert.equal(metric?.value,'1',id);
    assert.deepEqual(metric?.tickets.map(({outcome,status})=>[outcome.key,status,outcomeStatus(outcome).rowStatus]),[[id,status,status]]);
  }
});

// #1130, live run day 6: the owner dropped one ticket of three, and the goal read "Delivery not confirmed" although the other two were merged.
test('a goal whose undelivered tickets the owner cancelled says how it ended',()=>{
  const ended=(keys:string[],cancelled:string[])=>goalView(goal({status:'COMPLETED',closedAt:at(1),aggregatePassed:false,
    aggregateUnavailable:'Aggregate review needs every outcome delivered; blocked: range: blocked without a recorded reason',
    outcomes:keys.map(key=>outcome({key,...(cancelled.includes(key)?{cancelled:true,receipt:{status:'Blocked'}}:{receipt:{status:'Delivered'}})}))}),NOW);
  const some=ended(['sum','product','range'],['range']);
  assert.deepEqual([some.state,some.result,some.step,some.needsYou],['stopped','completed','2 of 3 delivered, 1 cancelled',false]);
  assert.equal(some.pipeline.find(step=>step.id==='final-review')?.note,'No final review, because a ticket was cancelled.');
  const reviewed=goalView(goal({status:'RUNNING',outcomes:['sum','product','range'].map(key=>outcome({key,
    ...(key==='range'?{cancelled:true,receipt:{status:'Blocked'}}:{receipt:{status:'Delivered'},events:[event('Working',20),event('Delivered',6)],deliveryMatch:'exact',delivered:'abc'})}))}),NOW);
  assert.match(reviewed.step,/^Final review/,'the rest of the goal is under review (#1079)');
  const none=ended(['sum','range'],['sum','range']);
  assert.deepEqual([none.result,none.step],['cancelled','Cancelled']);
});

// A ticket cancelled before it started leaves the final review of the others, so its verdict still counts (review of #1130).
test('the final review of what a cancelled ticket left still says when it did not pass or could not run',()=>{
  const ended=(fields:Partial<GoalFacts>)=>goalView(goal({status:'COMPLETED',closedAt:at(1),aggregatePassed:false,...fields,
    outcomes:['sum','product','range'].map(key=>outcome({key,...(key==='range'?{cancelled:true,receipt:{status:'Cancelled'}}:{receipt:{status:'Delivered'}})}))}),NOW);
  const rejected=ended({aggregateFindings:['product overwrites sum.']});
  assert.deepEqual([rejected.result,rejected.step,rejected.needsYou],['blocked','Final review blocked',true]);
  assert.match(rejected.headline??'',/did not pass: product overwrites sum/);
  const unavailable=ended({aggregateUnavailable:'the provider limit was reached'});
  assert.equal(unavailable.step,'2 of 3 delivered, 1 cancelled');
  assert.equal(unavailable.pipeline.find(step=>step.id==='final-review')?.note,'Final review could not run: the provider limit was reached');
});

test('the project page links retained contract proof and explains coverage gaps',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-contract-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const repo=join(state,'repo');
  mkdirSync(join(repo,'.factory'),{recursive:true});
  await new GitDelivery().command(repo,'init','-b','main');
  const project={id:'fixture',repo,target:'main',checks:[{name:'INV-1',kind:'test' as const,executable:'fixture-check',args:[]}]};
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const goal=store.createIntake(project.id,'Cover the contract',{project});
  store.close();
  const details=()=>readDashboardProject(state,project.id,{localAppData:state});
  const h=(tag:string,attributes:unknown,...children:unknown[])=>({tag,attributes,children});
  const nodes=(data:Awaited<ReturnType<typeof details>>)=>JSON.stringify(projectPage(h,
    {details:data,snapshot:dashboardView([],context),id:project.id,days:7,now:NOW}));
  const empty=await details();
  assert.equal(empty.contractCoverage.summary,'no contract');
  assert.match(nodes(empty),/\.factory\/contract\.yaml.*invariants/);
  writeFileSync(join(repo,'.factory','contract.yaml'),`api: []
invariants:
  - {id: INV-1, text: Keep records ordered, kind: checkable, method: grep, stage: build, ticket: T-1}
  - {id: INV-2, text: Read ordered records, kind: testable, test_tag: ascending, stage: build, ticket: T-1}
  - {id: INV-3, text: Save ordered records, kind: testable, test_tag: save, stage: build, ticket: T-1}
  - {id: INV-4, text: Keep the header, kind: checkable, method: grep, stage: build, ticket: T-1}
ambiguities: []
`);
  const root=join(state,'native',goal.id,'artifacts'),check=join(root,'assignment','checks','ordered');
  mkdirSync(check,{recursive:true});
  writeFileSync(join(root,'assignment','outcome-key.txt'),'order');
  writeFileSync(join(check,'invocation.json'),JSON.stringify({id:'ordered',checkName:'INV-1'}));
  writeFileSync(join(check,'result.json'),JSON.stringify({id:'ordered',exitCode:0}));
  writeFileSync(join(root,'test-results.json'),JSON.stringify([
    {tags:['save'],status:'not-run'},{tags:['ascending','records'],status:'passed'},
  ]));
  const covered=await details();
  assert.equal(covered.contractCoverage.summary,'2 of 4 invariants proven; pending: INV-3; missing: INV-4');
  const page=nodes(covered);
  assert.ok(page.includes('"href":"#detail='+goal.id+'&ticket=order&check=INV-1"'));
  assert.match(page,/"href":"#contract-test-2"/);
  assert.match(page,/"tag":"article","attributes":\{"id":"contract-test-2".*"Test result 2".*"ascending, records".*"Passed"/);
  assert.match(page,/No passing result for test tag save/);
  assert.match(page,/No configured check named INV-4/);
  const [checkProof,testProof]=covered.contractCoverage.invariants?.map(item=>item.proof)??[];
  assert.equal(checkProof?.kind,'check');
  assert.deepEqual(checkProof.run,{id:'ordered',outcome:'order',exitCode:0});
  assert.match(JSON.stringify(contractCheckRecord(h,checkProof)),/contract-check-run.*INV-1 · Passed.*ordered.*Exit code 0/);
  assert.deepEqual(testProof?.test,{tags:['ascending','records'],status:'passed'});
});

test('the project page keeps setup warnings visible until the owner records the missing inputs',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-project-setup-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const globalConfig=join(state,'global.json'),previousConfig=process.env.CRUCIBLE_CONFIG;
  process.env.CRUCIBLE_CONFIG=globalConfig;
  t.after(()=>{
    if(previousConfig===undefined)delete process.env.CRUCIBLE_CONFIG;
    else process.env.CRUCIBLE_CONFIG=previousConfig;
  });
  const repo=join(state,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  await git.command(repo,'init','-b','main');
  writeFileSync(join(repo,'records.rb'),'RECORDS = []\n');
  const file=join(repo,'crucible.json');
  const config={id:'records',repo:'.',target:'main',checks:[],bootstrap:true};
  writeFileSync(file,JSON.stringify(config));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject(loadProject(file));}finally{store.close();}
  const data=new DashboardData(state,context.temporalUi,'fixture',()=>undefined);
  data.observeTemporal=async()=>{};
  const projectWarnings=async()=>projectBlocks(await data.refresh(undefined,undefined,{readOnly:true}),NOW)[0]!.warnings;
  const details=(time=at(0))=>readDashboardProject(state,'records',{localAppData:state,at:time});

  assert.deepEqual((await projectWarnings()).map(line=>line.split(/[.:]/)[0]),
    ['No architecture invariants recorded','No readable decision records in docs/adr','No issue tracker is configured']);
  const first=await details();
  assert.deepEqual(first.readiness.filter(item=>item.kind!=='checks').map(item=>item.line),await projectWarnings());
  assert.ok(first.setup);
  assert.equal(first.setup.target,'main');
  assert.equal(first.setup.caseListRequired,false);
  writeFileSync(join(repo,'ARCHITECTURE.md'),'A document without numbered invariants.\n');
  const unreadable=await details();
  assert.match(unreadable.readiness[0]!.line,/found but not readable as invariants/);
  assert.deepEqual(unreadable.readiness[0],projectSetupFindings(loadProject(file),await projectSetupFiles(repo))[0]);
  writeFileSync(join(repo,'ARCHITECTURE.md'),'## Invariants\n\n1. Keep records ordered.\n');
  mkdirSync(join(repo,'docs','adr'),{recursive:true});
  writeFileSync(join(repo,'docs','adr','001.md'),'# Keep records ordered\n');
  const checks=[
    {name:'unit',executable:'tools/node.exe',args:['--api-key','opaque-check-value'],env:{API_KEY:'opaque-env-value'}},
    {name:'mutation',tier:'full',executable:'npm',args:['run','mutate']},
    {name:'remote',kind:'ci',provider:'github-actions',branchPrefix:'factory/ci',workflow:'verify.yml',
      export:{repository:'example/checks',base:'main',author:'Fixture <fixture@example.test>'}},
    {name:'smoke',environment:'staging',executable:'tools/smoke.exe',args:['--tenant','opaque-tenant-value']},
  ];
  const environments=[{name:'staging',purpose:'Shared staging tenant',level:'unattended',probe:{executable:'tools/probe.exe',args:[]}}];
  writeFileSync(file,JSON.stringify({...config,bootstrap:undefined,target:'release',tracker:{type:'github',repo:'example/records'},checks,environments,
    backend:{default:{cli:'codex',model:testModel.modelId,reasoning:testModel.reasoningEffort},roles:{verifier:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'}}},
    parallelism:{maxParallelTickets:2,maxAgentsPerTicket:1,maxLocalJobs:3},concurrency:1,maxRepairRounds:4,
    triage:{narrowingRounds:3},costBudgets:{projectDay:{tokens:1000},goal:{tokens:100}}}));
  assert.deepEqual(await projectWarnings(),[]);
  const second=await details();
  assert.ok(second.setup);
  assert.equal(second.setup.target,'release');
  assert.equal(second.setup.repo,repo);
  assert.deepEqual(second.setup.tracker,{type:'github',repo:'example/records'});
  assert.deepEqual(second.setup.roles.map(({backend,model})=>[backend,model]),[
    ['codex',testModel.modelId],['codex',testModel.modelId],['claude','claude-haiku-5-5']]);
  assert.deepEqual(second.setup.checks.map(({name,stage})=>[name,stage]),[['unit','fast'],['mutation','full'],['smoke','environment staging'],['remote','CI export']]);
  assert.equal(/--api-key|opaque-check-value|opaque-env-value|opaque-tenant-value|verify\.yml|example\/checks/.test(JSON.stringify(second.setup)),false,
    'Setup must omit check arguments, environment values and CI workflow settings');
  assert.deepEqual(second.setup.checks,[{name:'unit',stage:'fast',executable:'node.exe'},
    {name:'mutation',stage:'full',executable:'npm'},{name:'smoke',stage:'environment staging',executable:'smoke.exe'},{name:'remote',stage:'CI export'}]);
  assert.deepEqual(second.setup.parallelism,{maxParallelTickets:2,maxAgentsPerTicket:1,maxLocalJobs:3});
  assert.equal(second.setup.concurrency,1);
  assert.equal(second.setup.maxRepairRounds,4);
  assert.deepEqual(second.setup.triage,{narrowingRounds:3});
  assert.deepEqual(second.setup.budgets,{projectDay:{tokens:1000},goal:{tokens:100}});
  assert.deepEqual(second.readiness.map(item=>item.kind),['architecture','decisions','checks','tracker']);
  const current=JSON.parse(readFileSync(file,'utf8'));
  writeFileSync(file,JSON.stringify({...current,tracker:{type:'azure-devops',project:'Records',
    organization:'https://fixture:opaque-url-value@example.test/records?token=opaque-query-value#opaque-fragment-value'}}));
  const azure=await details();
  assert.deepEqual(azure.setup?.tracker,{type:'azure-devops',project:'Records',organization:'https://example.test/records'});
  const opaqueKey='opaque-key';
  writeFileSync(globalConfig,`{\n"${opaqueKey}":}\n`);
  const malformedGlobal=await details();
  assert.equal(JSON.stringify(malformedGlobal).includes(opaqueKey),false);
  assert.equal(JSON.stringify(await data.refresh(undefined,undefined,{readOnly:true})).includes(opaqueKey),false);
  assert.equal(malformedGlobal.problem,'global.json cannot be parsed (line 2, column 14)');
  assert.deepEqual(malformedGlobal.readiness.map(item=>item.kind),['architecture','decisions','checks','tracker']);
  const socket={remoteAddress:'127.0.0.1'};
  const headers={host:'127.0.0.1:8080'};
  assert.deepEqual(dashboardRequestConfig(state,{socket,headers}),{origins:[],tailscaleUsers:[]});
  assert.equal(dashboardRequestConfig(state,{socket,headers:{...headers,forwarded:'for=192.0.2.1'}}),undefined);
  writeFileSync(globalConfig,JSON.stringify({version:1,[opaqueKey]:true}));
  const invalidGlobal=await details();
  assert.equal(JSON.stringify(invalidGlobal).includes(opaqueKey),false);
  assert.equal(invalidGlobal.problem,'global.json cannot be loaded: Error');
  // Crucible's own validation text is shown; a system error shows no path.
  writeFileSync(globalConfig,JSON.stringify({version:2}));
  assert.equal((await details()).problem,'global.json cannot be loaded: version must be 1');
  rmSync(globalConfig);mkdirSync(globalConfig);
  const unreadableGlobal=await details();
  assert.equal(unreadableGlobal.problem,'global.json cannot be loaded: Error');
  assert.equal(JSON.stringify(unreadableGlobal).includes(globalConfig),false);
  rmSync(globalConfig,{recursive:true});
  writeFileSync(file,JSON.stringify({...current,checks:undefined}));
  writeFileSync(join(repo,'records_test.rb'),'# Fixture tests\n');
  const broken=await details();
  assert.equal(broken.problem,'crucible.json cannot be loaded: Declare at least one command under `checks` in the project config (crucible.json).');
  assert.deepEqual(broken.readiness.map(item=>item.kind),['architecture','decisions','checks','tracker']);
  assert.match(broken.readiness.find(item=>item.kind==='checks')!.line,/Tests exist, but no check commands are configured/);
  writeFileSync(file,'{"id":"records","token":opaque-json-value}');
  const malformed=await details();
  assert.equal(malformed.problem,'crucible.json cannot be parsed (line 1, column 25)');
  assert.deepEqual(malformed.readiness.map(item=>item.kind),['architecture','decisions','checks','tracker']);
  writeFileSync(file,JSON.stringify(current));
  const scope={state:normalizedCostState(state),project:'records',repository:repo,goal:'fixture-goal',ticket:'outcome',role:'developer' as const};
  const ledger=new CostLedger(costLedgerFile(state));
  const samples=[{input:25,output:5,cached:5}];
  try{
    ledger.record(randomUUID(),scope,'codex',{},at(0),samples);
    ledger.record(randomUUID(),scope,'codex',{},at(0),[],undefined,undefined,true);
    ledger.record(randomUUID(),scope,'codex',{},at(0),[]);
    ledger.record(randomUUID(),scope,'codex',{},at(10*1440),samples);
    ledger.record(randomUUID(),scope,'codex',{},at(31*1440),samples);
    ledger.record(randomUUID(),{...scope,project:'other'},'codex',{},at(0),samples);
    const otherState={...scope,state:normalizedCostState(join(state,'other')),goal:'other-goal'};
    ledger.record(randomUUID(),otherState,'codex',{},at(0),samples);
    ledger.record(randomUUID(),otherState,'codex',{},at(-1440),samples);
  }finally{ledger.close();}
  const recorded=await details(),usage=recorded.spend;
  assert.ok(usage,recorded.problem??'Recorded usage is unavailable');
  assert.deepEqual([usage[7].total.tokens,usage[30].total.tokens,usage.today.total.tokens],[30,60,30]);
  assert.equal(usage[7].total.usageStatus,'partly unknown');
  assert.deepEqual([usage[7].total.unreported,usage[7].total.inFlight],[1,2],'a turn that ended without usage is unknown; turns not ended are in flight');
  assert.deepEqual(usage[7].work,[{goal:'fixture-goal',ticket:'outcome'}]);
  assert.equal(usage.goals[0]?.total.tokens,90,'goal spend includes evidence before both windows');
  writeFileSync(file,JSON.stringify({...current,costBudgets:undefined}));
  writeFileSync(globalConfig,JSON.stringify({version:1,costBudgets:{machineDay:{tokens:100}}}));
  const machine=await details();
  assert.deepEqual(machine.setup?.budgets,{machineDay:{tokens:100}});
  assert.equal(machine.spend?.machineToday?.total.tokens,90);
  assert.deepEqual(machine.spend?.machineToday?.work,[{goal:'fixture-goal',ticket:'outcome'}]);
  const outside=(await details(at(-1440))).spend?.machineToday;
  assert.equal(outside?.total.tokens,30);
  assert.equal(outside?.hasRecords,true);
  assert.deepEqual(outside?.work,[]);
});

test('706 owner handles a warning and its escalation for every watcher',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-handle-'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  const sent:string[]=[];
  const phones=new OwnerNotifications(dashboardCredentials(state,state),{send:async (_device,message)=>{sent.push(message.body);return 201;}});
  t.after(()=>{phones.close();queue.close();rmSync(state,{recursive:true,force:true});});
  const phone=phones.subscribe({endpoint:'https://fcm.googleapis.com/fcm/send/fixture-warning',keys:{
    auth:randomBytes(16).toString('base64url'),p256dh:createECDH('prime256v1').generateKeys().toString('base64url'),
  }});
  phones.setKinds(phone,['banner','escalation']);
  for(const name of ['first','second'])queue.register({name,events:['banner','escalation']});
  const time=new Date().toISOString();
  const common={project:null,goal:null,ticket:null};
  queue.observe({time,complete:true,active:[],uncertain:[],candidates:[{key:'warning',event:{...common,kind:'banner',reason:'Fixture warning'}}]});
  const warning=queue.superagents.snapshot().events.find(row=>row.event.kind==='banner')!.event;
  queue.observe({time,complete:true,active:[],uncertain:[],candidates:[{key:'escalation',event:{...common,kind:'escalation',
    relatedEvent:warning.id,reason:'Fixture escalation'}}]});
  const escalation=queue.superagents.snapshot().events.find(row=>row.event.kind==='escalation')!.event;
  phones.observe(queue);
  assert.equal(queue.superagents.markWarningHandled(escalation.id),true);
  const snapshot=queue.superagents.snapshot();
   const records=snapshot.log.filter(row=>row.superagent==='owner'&&row.event===escalation.id&&row.result==='handled');
   assert.equal(records.length,1);
   for(const event of [warning,escalation])assert.deepEqual(queue.superagents.event(event.id,undefined).resolution,
     {actor:'owner',at:records[0]!.time,decision:'Warning marked handled.'});
  assert.ok(snapshot.events.filter(row=>[warning.id,escalation.id].includes(row.event.id)).every(row=>row.status==='handled'));
  for(const name of ['first','second'])assert.equal(await queue.wait(name,{timeoutMs:0}),undefined);
  assert.equal((await phones.deliverOfflineOwnerWakes(queue,escalation.id)).sent,0);
  assert.deepEqual(sent,[]);
  queue.installSuperagent({name:'lookout',tool:'codex',credential:'fixture',tokenHash:hashSuperagentToken('fixture'),...limits},Date.now());
  queue.observe({time,complete:true,active:[],uncertain:[],candidates:[{key:'another',event:{...common,kind:'escalation',reason:'Another warning'}}]});
  const another=queue.superagents.snapshot().events.find(row=>row.event.reason==='Another warning')!.event;
  const result=spawnSync(process.execPath,['--no-warnings',fileURLToPath(new URL('../src/cli.ts',import.meta.url)),
    'watch','ack',another.id,'--name','lookout','--state',state],{cwd:state,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.equal(queue.superagents.snapshot().events.find(row=>row.event.id===another.id)?.handledBy,'owner');
});

test('706 manual landing reaches the delivery count and external branches reach Up next',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-manual-land-'));
  const {repo}=fixtureGit(state),{env}=fakeTrackerTools(state),git=new GitDelivery();
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const data=new DashboardData(state,context.temporalUi,'',()=>undefined);
  t.after(()=>{data.close();store.close();rmSync(state,{recursive:true,force:true});});
  const project={id:'p',repo,target:'main',checks:[],tracker:{type:'github' as const,repo:'acme/widgets'}};
  store.registerProject(project);
  const intake=store.createIntake('p','Manual delivery',{brief:{outcome:'Manual delivery',acceptance:['A change'],dependencies:[]}});
  store.claimTicket({intake:intake.id,outcome:'outcome',title:'Manual delivery',ticket:{tracker:'github',id:'41',
    url:'https://github.com/acme/widgets/issues/41'}});
  const runLand=(...args:string[])=>spawnSync(process.execPath,['--no-warnings',fileURLToPath(new URL('../src/cli.ts',import.meta.url)),
    'land',intake.id,...args,'--state',state],{cwd:repo,encoding:'utf8'});
  const board=async()=>{
    const now=Date.now();
    const snapshot=dashboardView([goalView(await data.goalFacts(store,store.intake(intake.id),'fixture'),now)],
      {...context,at:new Date(now).toISOString()});
    const issues=join(state,'open-issues.json');
    writeFileSync(issues,JSON.stringify([41,42,43].map(id=>({title:'Fixture '+id,html_url:'https://github.com/acme/widgets/issues/'+id}))));
    const tracker=await readProjectTrackerQueue(state,'p',{...env,FAKE_GH_OPEN_ISSUES_FILE:issues});
    return nowBoard(snapshot,projectBlocks(snapshot),new Map([['p',tracker]]),now);
  };
  await git.command(repo,'branch','work-42');
  const remote=join(state,'remote.git');
  await git.command(state,'clone','--bare',repo,remote);
  await git.command(remote,'branch','issue-43-fix');
  await git.command(repo,'remote','add','origin',remote);
  let result=runLand('--in-progress');
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual((await board()).find(section=>section.id==='queued')?.rows.map(row=>[row.ticket,row.chip.label]),
    ['#41','#42','#43'].map(label=>[label,'In progress elsewhere']));
  const unattached=await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit-tree',
    await git.command(repo,'rev-parse','HEAD^{tree}'),'-p','HEAD','-m','Unlanded candidate');
  result=runLand('HEAD..'+unattached);
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/must already be on main/);
  writeFileSync(join(repo,'landed.txt'),'Conflict resolved by the owner');
  await git.command(repo,'add','landed.txt');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-m','Landed change');
  result=runLand('HEAD^..HEAD');
  assert.equal(result.status,0,result.stderr);
  const delivered=(await board()).find(section=>section.id==='delivered');
  assert.equal(delivered?.count,1);
  assert.equal(delivered?.rows[0]?.chip.label,'Delivered (landed by hand)');
});

test('39 a squash check ignores merge drivers and finds a squash behind many target commits',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-held-changes-')),git=new GitDelivery(),repo=join(state,'repo');
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  mkdirSync(repo);
  const identity=['-c','user.name=Fixture','-c','user.email=fixture@example.test'];
  await git.command(repo,'init','-b','main');
  const commit=async (path:string,contents:string)=>{
    writeFileSync(join(repo,path),contents);
    await git.command(repo,'add',path);
    await git.command(repo,...identity,'commit','-m',path);
    return git.command(repo,'rev-parse','HEAD');
  };
  await commit('.gitattributes','VERSION merge=ours\n');
  await git.command(repo,'config','merge.ours.driver','true');
  await commit('VERSION','1\n');
  await git.command(repo,'switch','-c','delivery');
  const bump=await commit('VERSION','2\n');
  await git.command(repo,'switch','main');
  await commit('VERSION','1-target\n');
  assert.equal(await git.heldChanges(repo,bump,await git.command(repo,'rev-parse','HEAD')),false,'an ours merge driver is not a delivery');
  await git.command(repo,'switch','-c','hot-delivery');
  const hot=await commit('hot.txt','delivered\n');
  await git.command(repo,'switch','main');
  // Thirty newer target edits of the same path, after the candidate, then the squash.
  for(let index=0;index<30;index++)await commit('hot.txt',`target edit ${index}\n`);
  await git.command(repo,...identity,'merge','--squash','-X','theirs',hot);
  await git.command(repo,...identity,'commit','-m','Squash delivery');
  await commit('hot.txt','edited after the squash\n');
  assert.equal(await git.heldChanges(repo,hot,await git.command(repo,'rev-parse','HEAD')),true,
    'the squash is found behind many earlier commits on the same path');
});

test('39 the owner can record a hand landing for a local ticket without a tracker',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-local-land-'));
  const {repo}=fixtureGit(state),git=new GitDelivery();
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const data=new DashboardData(state,context.temporalUi,'',()=>undefined);
  t.after(()=>{data.close();store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'p',repo,target:'main',checks:[]});
  const plan=['first','second'].map(key=>({key,outcome:'Local '+key+' change',acceptance:['A change'],covers:[0],dependencies:[]}));
  const intake=store.createIntake('p','Local delivery',{brief:{outcome:'Local delivery',acceptance:['A change'],dependencies:[]}});
  store.updateIntake(intake.id,store.intake(intake.id).revision,{plan});
  const runLand=(...args:string[])=>spawnSync(process.execPath,['--no-warnings',fileURLToPath(new URL('../src/cli.ts',import.meta.url)),
    'land',intake.id,...args,'--state',state],{cwd:repo,encoding:'utf8'});
  writeFileSync(join(repo,'landed.txt'),'Squash-merged by the owner');
  await git.command(repo,'add','landed.txt');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-m','Landed change');
  let result=runLand('HEAD^..HEAD');
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/--outcome/);
  result=runLand('HEAD^..HEAD','--outcome','missing');
  assert.match(result.stderr,/No ticket matches this goal and outcome/);
  result=runLand('HEAD^..HEAD','--outcome','second');
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/Local second change as delivered by hand on main/);
  const landing=store.ticketLandings('p').get(localLandingKey(intake.id,'second'));
  assert.equal(landing?.commit,await git.command(repo,'rev-parse','HEAD'));
  const outcomes=goalView(await data.goalFacts(store,store.intake(intake.id),'fixture'),Date.now()).outcomes;
  assert.equal(outcomes.find(item=>item.key==='second')?.step,'Delivered (landed by hand)');
  assert.notEqual(outcomes.find(item=>item.key==='first')?.step,'Delivered (landed by hand)');
});

test('39b the owner can land a delivered local goal whose settled ticket row has no tracker ticket (#65)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-local-settled-land-'));
  const {repo}=fixtureGit(state),git=new GitDelivery();
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'p',repo,target:'main',checks:[]});
  const runLand=(id:string,...args:string[])=>spawnSync(process.execPath,['--no-warnings',fileURLToPath(new URL('../src/cli.ts',import.meta.url)),
    'land',id,...args,'--state',state],{cwd:repo,encoding:'utf8'});
  const base=await git.command(repo,'rev-parse','HEAD');
  writeFileSync(join(repo,'squashed.txt'),'Squash-merged by the owner');
  await git.command(repo,'add','squashed.txt');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-m','Squashed change');
  const tip=await git.command(repo,'rev-parse','HEAD');
  const goal=async (text:string)=>{
    const intake=store.createIntake('p',text,{brief:{outcome:text,acceptance:['A change'],dependencies:[]}});
    // Real code creates the tickets row: no tracker is configured, so the brief stays local.
    const {tickets:[row]}=await openTickets(store,intake.id,{env:{}});
    assert.equal(row?.ticket,undefined);
    assert.match(row?.reason??'',/No tracker is configured/);
    return intake;
  };
  const delivered=await goal('Delivered local goal');
  await settleTicket(store,delivered.id,'outcome',{outcome:'Delivered',met:[true],commit:tip},{env:{}});
  assert.equal(store.tickets(delivered.id)[0]?.settlement?.outcome,'Delivered');
  const result=runLand(delivered.id,base+'..'+tip);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/as delivered by hand on main/);
  assert.equal(store.ticketLandings('p').get(localLandingKey(delivered.id,'outcome'))?.commit,tip);
  const again=await goal('Second local goal');
  await settleTicket(store,again.id,'outcome',{outcome:'Delivered',met:[true],commit:tip},{env:{}});
  const named=runLand(again.id,base+'..'+tip,'--outcome','outcome');
  assert.equal(named.status,0,named.stderr);
  // A binding that is still pending may yet get its tracker ticket, so it is refused and says why.
  const waiting=store.createIntake('p','Pending binding',{brief:{outcome:'Pending binding',acceptance:['A change'],dependencies:[]}});
  assert.ok(store.claimTicket({intake:waiting.id,outcome:'outcome',title:'Pending binding',pending:true,claimedAt:new Date().toISOString(),
    owner:{pid:process.pid,identity:'fixture'}}));
  const refused=runLand(waiting.id,base+'..'+tip);
  assert.notEqual(refused.status,0);
  assert.match(refused.stderr,/still pending/);
});

test('the consistency audit confirms a squash merge the way the dashboard does and a landing clears its finding (#66)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-audit-squash-'));
  const {repo}=fixtureGit(state),git=new GitDelivery();
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  const {auditConsistency}=await import('../src/install/consistency-audit.ts');
  store.registerProject({id:'p',repo,target:'main',checks:[]});
  const run=(...args:string[])=>git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test',...args);
  const main=await git.command(repo,'rev-parse','--abbrev-ref','HEAD');
  assert.equal(main,'main');
  const base=await git.command(repo,'rev-parse','HEAD');
  await run('checkout','-q','-b','goal-work');
  writeFileSync(join(repo,'feature.txt'),'The delivered change\n');
  await run('add','feature.txt');
  await run('commit','-q','-m','Delivered change');
  const candidate=await git.command(repo,'rev-parse','HEAD');
  await run('checkout','-q','main');
  const plan=(text:string)=>[{key:'outcome',outcome:text,acceptance:['A change'],covers:[0],dependencies:[]}];
  const intake=store.createIntake('p','Local delivery',{brief:{outcome:'Local delivery',acceptance:['A change'],dependencies:[]}});
  store.updateIntake(intake.id,store.intake(intake.id).revision,{plan:plan('Local delivery')});
  await openTickets(store,intake.id,{env:{}});
  await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true],commit:candidate},{env:{}});
  const findings=async()=>(await auditConsistency(store,{offline:true})).findings.filter(finding=>finding.kind==='delivery-missing');
  // Not on the target at all: both say so, and the audit names the way out.
  const [missing]=await findings();
  assert.match(missing?.line??'',/unconfirmed/);
  assert.match(missing?.line??'',/squash-merged together with other changes/);
  assert.match(missing?.line??'',new RegExp('crucible land '+intake.id+' <base>\\.\\.<tip> --outcome outcome'));
  // The owner squash-merges it with an extra edit, so the squash has another patch ID than the delivered commit.
  await run('merge','--squash','goal-work');
  writeFileSync(join(repo,'extra.txt'),'An edit made while squashing\n');
  await run('add','extra.txt');
  await run('commit','-q','-m','Squash of the goal PR');
  const squash=await git.command(repo,'rev-parse','HEAD');
  assert.notEqual(squash,candidate);
  assert.equal(await git.containsDelivery({repo,target:'main'},candidate),false,'the patch ID and the ancestry differ');
  assert.deepEqual(await findings(),[]);
  // A squash that rewrote the delivered lines cannot be confirmed from the delivered commit: the audit says so, and
  // the landing the audit names is accepted and clears the finding.
  await run('checkout','-q','-b','other-work',base);
  writeFileSync(join(repo,'other.txt'),'As delivered\n');
  await run('add','other.txt');
  await run('commit','-q','-m','Other delivered change');
  const other=await git.command(repo,'rev-parse','HEAD');
  await run('checkout','-q','main');
  const second=store.createIntake('p','Other local delivery',{brief:{outcome:'Other local delivery',acceptance:['A change'],dependencies:[]}});
  store.updateIntake(second.id,store.intake(second.id).revision,{plan:plan('Other local delivery')});
  await openTickets(store,second.id,{env:{}});
  await settleTicket(store,second.id,'outcome',{outcome:'Delivered',met:[true],commit:other},{env:{}});
  writeFileSync(join(repo,'other.txt'),'Rewritten while squashing\n');
  await run('add','other.txt');
  await run('commit','-q','-m','Squash of the other goal PR');
  const rewritten=await git.command(repo,'rev-parse','HEAD');
  const unconfirmed=await findings();
  assert.equal(unconfirmed.length,1);
  assert.match(unconfirmed[0]!.line,new RegExp(second.id));
  assert.match(await landTicket(state,second.id,squash+'..'+rewritten,undefined),/delivered by hand on main/);
  assert.deepEqual(await findings(),[]);
});

test('a project whose target is develop: a delivery on the repository main is confirmed and one on a side branch is missing, for the audit and the dashboard alike (#66)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-audit-target-'));
  exemptFixtureConsistency(state,'The side-branch delivery stays unconfirmed on purpose: the audit must report it.');
  const {repo}=fixtureGit(state),git=new GitDelivery();
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const data=new DashboardData(state,context.temporalUi,'',()=>undefined);
  t.after(()=>{data.close();store.close();rmSync(state,{recursive:true,force:true});});
  const {auditConsistency}=await import('../src/install/consistency-audit.ts');
  const run=(...args:string[])=>git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test',...args);
  await run('branch','develop');
  store.registerProject({id:'p',repo,target:'develop',checks:[]});
  // The candidate reaches the repository's main, but never its target develop.
  writeFileSync(join(repo,'feature.txt'),'The delivered change\n');
  await run('add','feature.txt');
  await run('commit','-q','-m','Delivered change');
  const candidate=await git.command(repo,'rev-parse','HEAD');
  // A second delivery reaches only a side branch, neither develop nor main.
  await run('switch','-q','-c','side');
  writeFileSync(join(repo,'side.txt'),'Not delivered\n');
  await run('add','side.txt');
  await run('commit','-q','-m','Side change');
  const sideCommit=await git.command(repo,'rev-parse','HEAD');
  await run('switch','-q','main');
  const intake=store.createIntake('p','Local delivery',{brief:{outcome:'Local delivery',acceptance:['A change'],dependencies:[]}});
  store.updateIntake(intake.id,store.intake(intake.id).revision,{plan:[{key:'outcome',outcome:'Local delivery',acceptance:['A change'],covers:[0],dependencies:[]}]});
  await openTickets(store,intake.id,{env:{}});
  await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true],commit:candidate},{env:{}});
  const side=store.createIntake('p','Side delivery',{brief:{outcome:'Side delivery',acceptance:['A change'],dependencies:[]}});
  store.updateIntake(side.id,store.intake(side.id).revision,{plan:[{key:'outcome',outcome:'Side delivery',acceptance:['A change'],covers:[0],dependencies:[]}]});
  await openTickets(store,side.id,{env:{}});
  await settleTicket(store,side.id,'outcome',{outcome:'Delivered',met:[true],commit:sideCommit},{env:{}});
  const match=async(id:string)=>(await data.goalFacts(store,store.intake(id),'fixture')).outcomes.find(item=>item.key==='outcome')?.deliveryMatch;
  const audit=(await auditConsistency(store,{offline:true})).findings.filter(finding=>finding.kind==='delivery-missing');
  assert.equal(await match(intake.id),'exact','the repository main holds it');
  assert.equal(await match(side.id),'missing');
  assert.deepEqual(audit.map(finding=>finding.goal),[side.id],'the audit agrees with the dashboard on both');
});

/** Records an assignment on its intake as releases with the planner chat did. */
function linkAssignment(filename:string,intake:string,job:string){
  const database=new DatabaseSync(filename);
  try{database.prepare("UPDATE intakes SET document=json_set(document,'$.job',?,'$.jobs',json_array(?),'$.delegatedRevision',json_extract(document,'$.revision')) WHERE id=?").run(job,job,intake);}
  finally{database.close();}
}

test('a delivered conversation assignment the audit calls unconfirmed has a hand landing Crucible accepts, and recording it clears the finding (#66)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-audit-assignment-'));
  const {repo}=fixtureGit(state),git=new GitDelivery();
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  const {auditConsistency}=await import('../src/install/consistency-audit.ts');
  const {resolveLanding}=await import('../src/work/land-cli.ts');
  store.registerProject({id:'p',repo,target:'main',checks:[]});
  const run=(...args:string[])=>git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test',...args);
  const base=await git.command(repo,'rev-parse','HEAD');
  await run('checkout','-q','-b','assignment-work');
  writeFileSync(join(repo,'feature.txt'),'The delivered change\n');
  await run('add','feature.txt');
  await run('commit','-q','-m','Delivered change');
  const candidate=await git.command(repo,'rev-parse','HEAD');
  await run('checkout','-q','main');
  const draft=store.createIntake('p','Conversation'),brief={outcome:'Conversation change',acceptance:['A change'],dependencies:[]};
  const intake=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,brief});
  const delegated=store.accept({project:'p',...brief});
  linkAssignment(store.filename,intake.id,delegated.id);
  const job=store.update(delegated.id,delegated.revision,'delivered',{phase:'Delivered',deliveredCommit:candidate});
  const findings=async()=>(await auditConsistency(store,{offline:true})).findings.filter(finding=>finding.kind==='delivery-missing');
  const [missing]=await findings();
  assert.ok(missing,'the audit reports the assignment');
  assert.equal(missing!.outcome,job.id);
  // Whatever the audit prints as the way out is accepted by `crucible land`.
  assert.match(missing!.line,new RegExp('crucible land '+intake.id+' <base>\\.\\.<tip> --outcome '+job.id));
  assert.equal(resolveLanding(state,store,intake.id,job.id).record.outcome,job.id);
  assert.throws(()=>resolveLanding(state,store,intake.id,'nothing'),/No ticket matches/);
  await run('merge','--squash','assignment-work');
  writeFileSync(join(repo,'extra.txt'),'An edit made while squashing\n');
  await run('add','extra.txt');
  await run('commit','-q','-m','Squash');
  await run('reset','-q','--hard',base);
  writeFileSync(join(repo,'other.txt'),'elsewhere\n');
  await run('add','other.txt');
  await run('commit','-q','-m','Landed by hand');
  const tip=await git.command(repo,'rev-parse','HEAD');
  assert.match(await landTicket(state,intake.id,base+'..'+tip,job.id),/delivered by hand on main/);
  assert.deepEqual(await findings(),[]);
});

test('a hand landing keeps outstanding approval and owner decision cards actionable',()=>{
  const manualLanding={goal:'g1',outcome:'outcome',at:at(1),by:'owner',base:'a'.repeat(40),commit:'b'.repeat(40),branch:'main'};
  const approval={invocation:'worker',thread:'thread',requestId:1,method:'approval',role:'Developer' as const};
  const needs={kind:'recheck' as const,id:'H1',reason:'The candidate needs a fresh check.'};
  const board=(facts:Partial<OutcomeFacts>)=>{
    const snapshot=dashboardView([goalView(goal({outcomes:[outcome({manualLanding,ticket:ticket('8'),
      events:[event('Working',4),event('NeedsOwner',2)],...facts})]}),NOW)],context);
    return {snapshot,now:nowBoard(snapshot,projectBlocks(snapshot),new Map(),NOW)};
  };
  for(const [facts,kind] of [[{approval,needs:null},'approval'],[{needs},'re-check']] as const){
    const {snapshot,now}=board(facts);
    const waiting=snapshot.needsYou[0]?.outcomes[0];
    assert.equal(waiting?.need?.kind,kind);
    assert.match(waiting?.handLandingNotice??'',/landed by hand, still waiting for you/i);
    assert.equal(now.find(section=>section.id==='needs')?.rows[0]?.ticket,'#8');
    assert.equal(now.find(section=>section.id==='delivered')?.count,0);
  }
  const {now}=board({needs:null});
  assert.equal(now.find(section=>section.id==='needs')?.count,0);
  assert.equal(now.find(section=>section.id==='delivered')?.count,1);
});

test('dashboard warning ids distinguish exact text within and across conditions',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-warning-identity-'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const banners=['Fixture warning A','Fixture warning B','Temporal is not reachable (one)',
    'Temporal is not reachable (two)','A warning from an older watcher'];
  const time=new Date().toISOString();
  const candidates=banners.slice(2,4).map(dashboardBanner);
  for(const [key,reason] of [['legacy-generic','The dashboard raised a warning.'],['legacy-exact',banners[4]!]] as const){
    candidates.push({key,event:{kind:'banner',project:null,goal:null,ticket:null,reason}});
  }
  const observe=(candidates:WatchCandidate[])=>queue.observe({time,complete:false,active:[],uncertain:[],candidates});
  observe(candidates);
  const view={...dashboardView([],context),banners};
  const snapshot=()=>queue.superagents.snapshot();
  const ids=withSuperagentDashboard(view,snapshot()).bannerEvents!;
  assert.deepEqual(ids.slice(0,2),[null,null]);
  assert.ok(ids.slice(2).every(Boolean));
  assert.equal(new Set(ids.slice(2)).size,3);
  const [first,second]=ids.slice(2);
  observe([first!,second!].map(id=>({key:`escalation:${id}`,event:{kind:'escalation',project:null,goal:null,ticket:null,
    reason:'Fixture escalation',relatedEvent:id}})));
  const escalation=(id:string)=>snapshot().events.find(row=>row.event.relatedEvent===id)!;
  assert.equal(queue.superagents.markWarningHandled(escalation(first!).event.id),true);
  assert.equal(escalation(first!).handledBy,'owner');
  assert.equal(escalation(second!).handledBy,undefined);
});

type WarningElement={tag:string;attrs:Record<string,unknown>|null;children:(WarningElement|string|null|WarningElement[])[]};
const warningElement=(tag:string,attrs:WarningElement['attrs'],...children:WarningElement['children']):WarningElement=>({tag,attrs,children});
const warningMount=()=>({dataset:{},items:[] as WarningElement[],
  replaceChildren(...items:WarningElement[]){this.items=items;}});
const warningPart=(element:WarningElement|undefined,tag:string):WarningElement|undefined=>{
  for(const child of element?.children??[]){
    if(!child||typeof child!=='object'||Array.isArray(child))continue;
    const found=child.tag===tag?child:warningPart(child,tag);
    if(found)return found;
  }
};
const warningChild=(mount:ReturnType<typeof warningMount>,tag:string)=>warningPart(mount.items[0],tag);

function fixtureWarningStorage(t:TestContext){
  const storage=new Map<string,string>();
  const localStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),
  }});
  t.after(()=>{
    if(localStorage)Object.defineProperty(globalThis,'localStorage',localStorage);
    else Reflect.deleteProperty(globalThis,'localStorage');
  });
}

test('a late watcher event keeps a dismissed dashboard warning hidden until it recurs',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-warning-occurrence-'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const message='Fixture dashboard warning';
  fixtureWarningStorage(t);
  let mount=warningMount();
  const snapshot=(time:string,present=true)=>withSuperagentDashboard(
    {...dashboardView([],context),at:time,banners:present?[message]:[]},queue.superagents.snapshot(Date.parse(time)));
  const render=(time:string,present=true)=>dashboardWarnings(mount,warningElement,snapshot(time,present),
    {now:Date.parse(time)});
  const observe=(time:string,present=true)=>queue.observe({time,complete:true,active:[],uncertain:[],
    candidates:present?[dashboardBanner(message)]:[]});

  const start=new Date().toISOString();
  const time=(seconds:number)=>new Date(Date.parse(start)+seconds*1000).toISOString();
  render(start);
  assert.equal(mount.items.length,1);
  const button=warningChild(mount,'button');
  assert.equal(button?.children[0],'Hide');
  (button?.attrs?.onclick as ()=>void)();
  assert.equal(mount.items.length,0);

  observe(time(1));
  assert.ok(snapshot(time(2)).bannerEvents?.[0]);
  render(time(2));
  assert.equal(mount.items.length,0,'the watcher event is part of the dismissed occurrence');
  mount=warningMount();
  render(time(2));
  assert.equal(mount.items.length,0,'the stored dismissal still applies after reload');

  observe(time(3),false);
  render(time(3),false);
  assert.equal(mount.items.length,0);
  mount=warningMount();
  render(time(4));
  assert.equal(mount.items.length,1);
  const warningTime=()=> warningChild(mount,'time')?.attrs?.dateTime;
  assert.equal(warningTime(),time(4),'the retained event belongs to the earlier occurrence');
  observe(time(5));
  render(time(6));
  assert.equal(mount.items.length,1);
  assert.equal(warningTime(),time(4),'watcher recording keeps the recurrence time');
  assert.ok(warningChild(mount,'a'));

  const handledId=snapshot(time(6)).bannerEvents?.[0];
  assert.ok(handledId);
  assert.equal(queue.superagents.markWarningHandled(handledId),true);
  render(time(6));
  assert.equal(mount.items.length,0);

  observe(time(7),false);
  observe(time(8));
  const recurringId=snapshot(time(9)).bannerEvents?.[0];
  assert.ok(recurringId);
  assert.notEqual(recurringId,handledId);
  render(time(9));
  assert.equal(mount.items.length,1,'a new occurrence is visible even if the dashboard missed the clear');
  assert.equal(warningTime(),time(8),'the recurrence has its own age');

  observe(time(10),false);
  render(time(10),false);
  render(time(11));
  (warningChild(mount,'button')?.attrs?.onclick as ()=>void)();
  assert.equal(mount.items.length,0);
  observe(time(12));
  const lateId=snapshot(time(12)).bannerEvents?.[0];
  assert.ok(lateId);
  observe(time(13),false);
  observe(time(14));
  const nextId=snapshot(time(14)).bannerEvents?.[0];
  assert.ok(nextId);
  assert.notEqual(nextId,lateId);
  mount=warningMount();
  render(time(15));
  assert.equal(mount.items.length,1,'recording, clearing and recurring between renders leaves only the recurrence visible');
  assert.equal(warningTime(),time(14));

  queue.observe({time:time(16),complete:true,active:[],uncertain:[],candidates:[{key:'late-escalation',event:{
    kind:'escalation',project:null,goal:null,ticket:null,relatedEvent:lateId,reason:'Fixture escalation',
  }}]});
  const cleared=snapshot(time(17),false);
  assert.ok(superagentWarnings(warningElement,cleared.superagent).length);
  mount=warningMount();
  render(time(17),false);
  assert.equal(mount.items.length,0,'the stored dismissal still hides the earlier occurrence after reload');
});

test('a cost warning keeps its event as it gains hold details; Hide hides it here and notify handled closes it everywhere (#976)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-cost-warning-handled-'));
  const ledger=new CostLedger(join(state,'spend.sqlite'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();ledger.close();rmSync(state,{recursive:true,force:true});});
  fixtureWarningStorage(t);
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const scope:CostScope={state,project:'sample',repository:'sample',goal:'goal',role:'orchestrator'};
  const policy={goal:{tokens:10}};
  const start='2026-12-08T12:00:00.000Z',refresh='2026-12-08T12:00:01.000Z',limit='2026-12-08T12:00:02.000Z';
  const admit=ledger.admit('first',scope,'claude',policy,start);
  assert.ok(admit.admitted);
  ledger.observe('first',[{input:6,output:2,cached:0,cacheCreation:0}],policy,start);
  const sample=(at:string)=>{
    const view=dashboardView([],{...context,at,budgetBanners:costBanners(ledger,state,at)});
    queue.observe(watchObservation(view));
    return withSuperagentDashboard(view,queue.superagents.snapshot(Date.parse(at)));
  };
  const initial=sample(start);
  const id=initial.bannerEvents?.[0];
  assert.ok(id);
  assert.match(initial.banners[0]??'',/reached 80% of its limit\.$/);
  const visible=warningMount(),observer=warningMount();
  const render=(mount:ReturnType<typeof warningMount>,view:DashboardView)=>{
    dashboardWarnings(mount,warningElement,view,{now:Date.parse(view.at)});
  };
  render(visible,initial);
  render(observer,sample(refresh));
  assert.equal(warningChild(observer,'time')?.attrs?.dateTime,start);

  ledger.observe('first',[{input:8,output:2,cached:0,cacheCreation:0}],policy,limit);
  assert.equal(ledger.admit('second',scope,'claude',policy,limit).admitted,false);
  const held=sample(limit);
  assert.match(held.banners[0]??'',/Goal goal is held/);
  assert.equal(held.bannerEvents?.[0],id);
  render(visible,held);
  assert.equal(warningChild(visible,'time')?.attrs?.dateTime,start);
  const button=warningChild(visible,'button');
  assert.equal(button?.children[0],'Hide');
  (button?.attrs?.onclick as ()=>void)();
  assert.equal(visible.items.length,0,'Hide hides it in this browser');
  assert.equal(queue.superagents.markWarningHandled(id!),true,'crucible notify handled closes it');
  const resolved=sample(limit);
  assert.equal(resolved.superagent?.events.find(row=>row.event.id===id)?.handledBy,'owner');
  for(const mount of [observer,warningMount()]){
    render(mount,resolved);
    assert.equal(mount.items.length,0);
  }
});

test('706 the timeline marks parallel workers, explains a stop, and attaches rulings',()=>{
  const events=[event('Working',30),event('Submitted',20),event('Verifying',15,'a/verifier'),
    event('Checking',10,'a/check',{check:{phase:'candidate',position:1,total:1,startedAt:at(10)}})];
  const helper={name:'Helper review',state:'current' as const,at:at(12),contribution:'Helper'};
  const live=outcomeView(outcome({events,relatedSteps:[helper]}),{status:'RUNNING',target:'main'},new Map(),new Set());
  const steps=(item:ReturnType<typeof outcomeView>)=>pipelineLanes(item).flatMap(lane=>lane.steps);
  assert.deepEqual(steps(live).filter(step=>step.current).map(step=>step.name),['Verifier','Helper review','Checks']);
  const decision={id:'decision',kind:'rule' as const,title:'Keep the API',text:'Keep the API',at:at(4),by:'owner' as const,status:'active' as const};
  const stopped=outcomeView(outcome({events:[...events,event('NeedsOwner',5),event('Working',3,'a/developer-repair-1')],decided:[decision],cancelled:true,
    receipt:{status:'Cancelled',reason:'The owner cancelled the run.'}}),{status:'CANCELLED',target:'main'},new Map(),new Set());
  const timeline=steps(stopped);
  assert.equal(timeline.find(step=>step.name==='Waited for you')?.decisions?.[0]?.id,decision.id);
  const repair=timeline.find(step=>step.name==='Repair');
  assert.equal(repair?.marker,'stopped');
  assert.equal(repair?.reason,'The owner cancelled the run.');
});

test('an interrupted Developer run continues its attempt, and only a rejection starts a repair (#1124)',()=>{
  const view=(...events:TimedEvent[])=>outcomeView(outcome({events}),{status:'RUNNING',target:'main'},new Map(),new Set());
  const first=view(event('Working',60),event('Working',50,'a/developer-resume-1-0b2d'));
  assert.equal(first.step,'Developer working');
  assert.equal(first.rounds,0);
  const ran=(item:ReturnType<typeof view>)=>item.pipeline.filter(step=>step.state!=='todo').map(step=>[step.name,step.stopReason]);
  assert.deepEqual(ran(first),[['Developer','Superseded by a new attempt'],['Developer',undefined]]);
  assert.deepEqual(pipelineLanes(first).map(lane=>lane.label),['Round 1 · initial attempt']);
  const verdict={pass:false,summary:'Rejected: missing test',points:['missing test'],findings:['missing test']};
  const repair=view(event('Working',60),event('Verifying',54,'a/verifier'),event('Rejected',52,'a/verifier',{verdict} as Partial<TimedEvent>),
    event('Working',44,'a/developer-repair-1'),event('Working',38,'a/developer-repair-1-resume-1-0b2d'));
  assert.equal(repair.step,'Developer repairing (round 1)');
  assert.equal(repair.rounds,1);
  assert.deepEqual(ran(repair).map(([name])=>name),['Developer','Verifier','Repair 1','Repair 1']);
  assert.equal(ran(repair)[2]![1],'Superseded by a new attempt');
  assert.deepEqual(pipelineLanes(repair).map(lane=>lane.label),['Round 1 · initial attempt','Round 2 · repair 1']);
});

test('684 a ticket with two owner rulings and an interrupted repair explains every step, in order, in one attempt numbering',()=>{
  const verdict={pass:false,summary:'Rejected: missing test',points:['missing test'],findings:['missing test']};
  const events=[event('Working',60),event('Submitted',55),event('Verifying',54,'a/verifier'),event('Rejected',52,'a/verifier',{verdict} as Partial<TimedEvent>),
    event('Triage',50,'a/orchestrator'),event('Reviewing ruling',48,'a/orchestrator'),event('NeedsOwner',46,'a/orchestrator',{detail:'decision'}),
    event('Working',44,'a/developer-repair-1'),event('Working',38,'a/developer-repair-2')];
  const ruling=(id:string,minutes:number,title:string)=>({id,kind:'rule' as const,title,text:title+'\nWhy: the owner said so.',at:at(minutes),by:'owner' as const,status:'active' as const});
  const decided=[ruling('first',45,'Docs need no test'),ruling('second',39,'Keep the public API')];
  const item=outcomeView(outcome({events,decided}),{status:'RUNNING',target:'main'},new Map(),new Set());
  const lanes=pipelineLanes(item);
  assert.deepEqual(lanes.map(lane=>[lane.label,lane.steps.map(step=>step.name)]),[
    ['Round 1 · initial attempt',['Developer','Verifier','Orchestrator triage','Ruling review','Waited for you']],
    ['Round 2 · repair 1',['Repair']],
    ['Round 3 · repair 2',['Repair','Verifier','Checks','Merged']],
  ]);
  const steps=lanes.flatMap(lane=>lane.steps);
  const interrupted=steps.find(step=>step.marker==='stopped')!;
  assert.equal(interrupted.reason,'Stopped: your ruling arrived');
  assert.equal(steps.filter(step=>step.marker==='neutral'&&!step.reason&&!['Orchestrator triage','Ruling review'].includes(step.name)).length,0,
    'no step is a neutral dot without a reason');
  assert.deepEqual(steps.flatMap(step=>(step.decisions??[]).map(decision=>decision.id)),['first','second'],'the rulings appear in the order they arrived');
  // A run that ended without delivering puts its status on its own last step, not on a step an earlier attempt cut short.
  const ended=outcomeView(outcome({events:[event('Working',60),event('Submitted',58),event('Verifying',55,'a/verifier'),event('Working',40,'a/developer-repair-1')]}),
    {status:'COMPLETED',target:'main',closedAt:at(1)},new Map(),new Set());
  assert.deepEqual(pipelineLanes(ended).flatMap(lane=>lane.steps).filter(step=>step.marker==='stopped').map(step=>[step.name,step.reason,!!step.current]),
    [['Verifier','Superseded by repair 1',false],['Repair','Stopped: the run ended before this step finished',true]]);
  // Without a ruling in between, the newer attempt is what ended the older one.
  const superseded=outcomeView(outcome({events,decided:[decided[0]!]}),{status:'RUNNING',target:'main'},new Map(),new Set());
  assert.equal(pipelineLanes(superseded).flatMap(lane=>lane.steps).find(step=>step.marker==='stopped')?.reason,'Superseded by repair 2');
});

test('706 the superagent brief waits for the selected running goal phase',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-brief-phase-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'p',repo,target:'main',checks:[]});
  const intake=store.createIntake('p','Running work',{brief:{outcome:'Work',acceptance:['fixture'],dependencies:[]}});
  const runId=randomUUID();
  store.updateIntake(intake.id,intake.revision,{temporalAdmission:{runId,revision:0,namespace:'default',taskQueue:'fixture',
    fingerprint:'fixture',workflowId:'goal'}});
  queue.observe({time:at(0),complete:true,active:[intake.id],uncertain:[],candidates:[{key:'progress',
    event:{kind:'progress',goal:intake.id,project:'p',ticket:null,reason:'Fixture progress'}}]});
  const id=queue.superagents.snapshot().events.find(row=>row.event.kind==='progress')!.event.id;
  t.mock.method(DashboardData.prototype,'observeTemporal',async function(this:DashboardData){
    this.health={value:{runs:new Set([runId])}};
  });
  const report:TemporalReportSnapshot={runId,status:'RUNNING',receipts:[],progress:[{key:'outcome',workflowId:'goal/outcome',
    runId:'child',revision:0,controlRevision:0,paused:false,events:[{stage:'Working',sequence:1,revision:0,invocation:'fixture',directory:'developer',at:at(1)}]}]};
  const fixture='data:text/javascript,'+encodeURIComponent(`
    export async function inspectTemporalGoalReports(){
      await new Promise(resolve=>setTimeout(resolve,30));
      return ${JSON.stringify(report)};
    }`);
  const hooks=registerHooks({resolve(specifier,scope,next){
    if(scope.parentURL?.endsWith('/src/dashboard/dashboard-data.ts')&&specifier.endsWith('/temporal-assignment-status.ts'))
      return {url:fixture,shortCircuit:true};
    return next(specifier,scope);
  }});
  t.after(()=>hooks.deregister());
  const timeout=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn:()=>void,ms:number)=>timeout(fn,ms===4000?0:ms));
  const {superagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const brief=await superagentBrief(state,queue.superagents,id);
  assert.equal(brief.goal?.state,'running');
  assert.equal(brief.goal?.step,'Developer working');
});

/** A goal admitted to Temporal run `runId`, a superagent event for it, and the report reader replaced by `reader` (module source). */
async function unreadGoalBrief(t:TestContext,reader:string,options:{temporalDown?:boolean;address?:string}={}){
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-brief-unknown-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'p',repo,target:'main',checks:[]});
  const intake=store.createIntake('p','Running work',{brief:{outcome:'Work',acceptance:['fixture'],dependencies:[]}});
  const runId=randomUUID();
  store.updateIntake(intake.id,intake.revision,{temporalAdmission:{runId,revision:0,namespace:'default',taskQueue:'fixture',
    fingerprint:'fixture',workflowId:'goal',...(options.address?{address:options.address}:{})}});
  queue.observe({time:at(0),complete:true,active:[intake.id],uncertain:[],candidates:[{key:'progress',
    event:{kind:'progress',goal:intake.id,project:'p',ticket:null,reason:'Fixture progress'}}]});
  const id=queue.superagents.snapshot().events.find(row=>row.event.kind==='progress')!.event.id;
  t.mock.method(DashboardData.prototype,'observeTemporal',async function(this:DashboardData){
    this.health=options.temporalDown?{unavailable:true}:{value:{runs:new Set([runId])}};
  });
  const fixture='data:text/javascript,'+encodeURIComponent(reader.replaceAll('RUN_ID',runId));
  const hooks=registerHooks({resolve(specifier,scope,next){
    if(scope.parentURL?.endsWith('/src/dashboard/dashboard-data.ts')&&specifier.endsWith('/temporal-assignment-status.ts'))
      return {url:fixture,shortCircuit:true};
    return next(specifier,scope);
  }});
  t.after(()=>hooks.deregister());
  const {superagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const brief=await superagentBrief(state,queue.superagents,id);
  // The dashboard reads the same goal through a normal refresh and must agree with the brief.
  const data=new DashboardData(state,'http://localhost:8233','',()=>undefined);
  t.after(()=>data.close());
  const view=await data.refresh();
  const dashboard=[...view.running,...view.needsYou,...view.drafts,...view.recent,...view.history].find(goal=>goal.id===intake.id);
  return {brief,dashboard,runId};
}

for(const [name,reader,options,expected] of [
  ['the read fails',`export async function inspectTemporalGoalReports(){throw new Error('deadline exceeded\\n    at stack frame');}`,{},
    (run:string)=>`Reading workflow run ${run} failed: deadline exceeded`],
  ['the run is not found',`export async function inspectTemporalGoalReports(){throw new Error('workflow execution not found');}`,{},
    (run:string)=>`Workflow run ${run} was not found in Temporal.`],
  ['Temporal answers with another run',`export async function inspectTemporalGoalReports(){return {runId:'other',status:'RUNNING',receipts:[],progress:[]};}`,{},
    (run:string)=>`Workflow run ${run} was not found; Temporal answered with run other.`],
  ['the Temporal endpoint is unreachable',`export async function inspectTemporalGoalReports(){throw new Error('must not read');}`,
    {temporalDown:true,address:'temporal.fixture:7299'},()=>'Temporal at temporal.fixture:7299 is unreachable.'],
  ['the report reader cannot load',`throw new Error('reader broke\\nmore');`,{},()=>'The workflow reader could not load: reader broke'],
] as const)test(`694 the superagent brief names why a goal is unknown when ${name}`,async t=>{
  const {brief,dashboard,runId}=await unreadGoalBrief(t,reader,options);
  assert.equal(brief.goal?.state,'unknown');
  assert.notEqual(brief.goal?.step,'Starting');
  assert.equal(brief.goal?.step,'Status unavailable');
  assert.equal(brief.goal?.reason,expected(runId));
  assert.equal(dashboard?.state,brief.goal?.state);
  assert.equal(dashboard?.step,brief.goal?.step);
  assert.equal(dashboard?.reason,brief.goal?.reason);
});

test('694 a run that Temporal lists but whose report has not been read yet is work in progress, and says why its status is missing (#1100)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-unread-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'p',repo,target:'main',checks:[]});
  const intake=store.createIntake('p','Running work',{brief:{outcome:'Work',acceptance:['fixture'],dependencies:[]}});
  const runId=randomUUID();
  store.updateIntake(intake.id,intake.revision,{temporalAdmission:{runId,revision:0,namespace:'default',taskQueue:'fixture',
    fingerprint:'fixture',workflowId:'goal'}});
  // Temporal's list can be older than the start: the run is missing from it at first (the page's own polls keep what they read).
  let listed:string[]=[];
  t.mock.method(DashboardData.prototype,'observeTemporal',async function(this:DashboardData){this.health={value:{runs:new Set(listed)}};});
  const fixture='data:text/javascript,'+encodeURIComponent('export function inspectTemporalGoalReports(){return new Promise(()=>{});}');
  const hooks=registerHooks({resolve(specifier,scope,next){
    if(scope.parentURL?.endsWith('/src/dashboard/dashboard-data.ts')&&specifier.endsWith('/temporal-assignment-status.ts'))
      return {url:fixture,shortCircuit:true};
    return next(specifier,scope);
  }});
  t.after(()=>hooks.deregister());
  const timeout=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn:()=>void,ms:number)=>timeout(fn,ms===4000?0:ms));
  const data=new DashboardData(state,'http://localhost:8233','',()=>undefined);
  t.after(()=>data.close());
  assert.equal((await data.refresh(undefined,undefined,{mode:'both'})).history[0]?.step,'Status unavailable');
  listed=[runId];
  const view=await data.refresh(undefined,undefined,{mode:'both'});
  const [goal]=view.running;
  assert.equal(goal?.id,intake.id);
  assert.equal(goal?.state,'unknown');
  assert.equal(goal?.step,'Reading its status');
  assert.equal(goal?.reason,`The workflow for run ${runId} has not been read yet.`);
  assert.deepEqual([view.history,view.recent].map(goals=>goals.map(({id})=>id)),[[],[]]);
  // The watcher neither ends such a goal nor trusts its missing holds.
  const observed=watchObservation(view);
  assert.deepEqual([observed.active,observed.uncertain,observed.candidates.filter(({event})=>event.goal)],[[intake.id],[intake.id],[]]);
  // The page lists it once, as a request and not as a ticket that waits for its turn.
  const board=nowBoard(view,projectBlocks(view));
  assert.deepEqual(board.filter(({rows})=>rows.length).map(({id,rows})=>[id,rows.map(row=>row.currentStep)]),[['running',['Reading its status']]]);
  const graph=projectGraph(view,'p');
  assert.deepEqual(graph.blocks.flatMap(block=>block.open.map(node=>[node.kind,node.word])),[['unknown','Unknown']]);
  assert.deepEqual(graph.lines.filter(line=>line.kind!=='queued'),[]);
  // A run that Temporal does not list stays where it was.
  listed=[];
  const gone=await data.refresh(undefined,undefined,{mode:'both'});
  assert.deepEqual(gone.running,[]);
  assert.equal(gone.history[0]?.step,'Status unavailable');
});

test('694 an admitted goal with a run but no report is unknown with a reason, not Starting',()=>{
  const facts:GoalFacts={id:'g',project:'p',projectName:'p',title:'Goal',target:'main',pending:false,noWork:false,admitted:true,turns:[],tickets:[],outcomes:[],
    temporal:'http://ui/run',unavailableReason:'The workflow for run r1 has not been read yet.'};
  const view=goalView(facts);
  assert.equal(view.state,'unknown');
  assert.equal(view.step,'Status unavailable');
  assert.equal(view.reason,'The workflow for run r1 has not been read yet.');
  const unread=goalView({...facts,unavailableReason:undefined,unavailable:true});
  assert.equal(unread.step,'Status unavailable');
  assert.equal(unread.reason,'The workflow status could not be read.');
  assert.equal(goalView({...facts,unavailableReason:undefined}).step,'Starting');
  // Nothing is known about the tickets of a run that has not been read yet, so they do not read as stopped (#1100).
  const [ticket]=goalView({...facts,unread:true,outcomes:[outcome({events:[]})]}).outcomes;
  assert.deepEqual([ticket!.state,ticket!.step],['queued','Reading its status']);
});

test('cost budget banners produce one watcher event per scope and UTC day',t=>{
  const at=Date.UTC(2026,11,8),view=structuredClone(fixtureStates(at).running!);
  const state=mkdtempSync(join(tmpdir(),'crucible-cost-watcher-'));
  let queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const observe=(day:string,detail='')=>{
    view.at=day+'T12:00:00.000Z';
    view.banners=['Cost budget ['+day+'/goal/sample] Goal sample budget reached 80% of its limit.'+detail];
    queue.observe(watchObservation(view));
  };
  const notices=()=>queue.wakeEventsAfter(0).events.filter(({reason})=>reason.includes('cost budget')||reason.includes('Goal sample budget'));
  observe('2026-12-08');
  assert.equal(notices().length,1);
  queue.close();
  queue=new WatchQueue(state,{autoOwnerWake:false});
  observe('2026-12-08',' Goal sample is held.');
  assert.equal(notices().length,1);
  observe('2026-12-09');
  assert.equal(notices().length,2);
});


test('a cost warning names the request, says what holds it once, and goes when the goal has ended (#1085)',t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-readable-cost-banner-'));
 const ledger=new CostLedger(join(state,'spend.sqlite'));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const id='47306317-f53b-400e-bab7-b86723c7ec29',scope:CostScope={state,project:'side',repository:'side',goal:id,role:'orchestrator'};
 const policy={goal:{tokens:10}},at='2026-12-08T12:00:00Z';
 const view={history:[{id,title:'Add repeat(text, n) to src/text.mjs'}]} as unknown as Partial<DashboardView>;
 ledger.admit('first',scope,'claude',policy,at);
 ledger.observe('first',[{input:6,output:2,cached:0,cacheCreation:0}],policy,at);
 const shown=()=>costBanners(ledger,state,at).map(line=>readableWarning(line,view));
 assert.deepEqual(shown(),['“Add repeat(text, n) to src/text.mjs” budget reached 80% of its limit.']);
 // A request the page does not know keeps its ID, and other warnings stay as they are.
 assert.match(readableWarning(costBanners(ledger,state,at)[0]!,{}),new RegExp(`^Goal ${id} budget`));
 assert.equal(readableWarning('No Factory worker is running.',view),'No Factory worker is running.');

 ledger.observe('first',[{input:8,output:2,cached:0,cacheCreation:0}],policy,at);
 assert.equal(ledger.admit('second',scope,'claude',policy,at).admitted,false);
 assert.deepEqual(shown(),['“Add repeat(text, n) to src/text.mjs” is held: its budget reached its limit. '+
  '10 tokens recorded, 0 tokens left (1 invocation still in flight). Raise the budget and Re-check, or stop the goal.']);
 assert.equal(costBanners(ledger,state,at,[],new Set([id])).length,1,'a goal that still holds work keeps its warning');
 for(const hold of ledger.holds(state))ledger.clear(hold.id);
 assert.deepEqual(costBanners(ledger,state,at,[],new Set([id])),[],'nothing is left to do about an ended goal');
 // The budget also stopped the owner's own chat about the request. Closed, it holds nothing that anybody waits for once the request has ended.
 assert.equal(ledger.admit('chat',scope,'claude',policy,at,true,undefined,'foreground:'+id).admitted,false);
 assert.equal(costBanners(ledger,state,at).length,1);
 assert.deepEqual(costBanners(ledger,state,at,[],new Set([id])),[]);
 for(const hold of ledger.holds(state))ledger.clear(hold.id);

 // One hold on the request's limit and on a role's share is one warning.
 const shares={goal:{tokens:20},roleShares:{verifier:.5}},both:CostScope={...scope,goal:'both',role:'verifier'};
 ledger.admit('fourth',both,'claude',shares,at);
 ledger.observe('fourth',[{input:18,output:2,cached:0,cacheCreation:0}],shares,at);
 assert.equal(ledger.admit('fifth',both,'claude',shares,at).admitted,false);
 const twice=costBanners(ledger,state,at).filter(line=>line.includes('both'));
 assert.equal(twice.length,1,twice.join('\n'));
 assert.match(twice[0]!,/Goal both budget reached its limit[^]*Goal both verifier budget reached its limit/);

 // A limit of another scope keeps its own sentence, so two limits never read as the same warning twice.
 const held=(label:string)=>readableWarning(`Cost budget [2026-12-08/k] ${label} reached 80% of its limit. Goal ${id} is held. Project acme.web daily budget reached its limit. 10 tokens recorded.`,view);
 assert.equal(held('Project acme.web daily budget'),'“Add repeat(text, n) to src/text.mjs” is held. Project acme.web daily budget reached its limit. 10 tokens recorded.');
 assert.match(held(`Goal ${id} verifier budget`),/^“Add repeat\(text, n\) to src\/text.mjs” verifier budget reached 80% of its limit\. /);

 // The next goal runs under the same missing price.
 const dollars={goal:{usd:10}},unpriced={...scope,goal:'unpriced'};
 ledger.admit('third',unpriced,'claude',dollars,at);
 ledger.observe('third',[{model:'model-without-price',input:6,output:2,cached:0,cacheCreation:0}],dollars,at);
 assert.match(costBanners(ledger,state,at,[],new Set([id,'unpriced'])).join(' '),/has no price for model-without-price/);
});

test('the spending warning of a delivered or discarded request leaves the dashboard (#1085)',async t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-ended-cost-banner-'));
 const {repo}=fixtureGit(state),store=new FactoryStore(join(state,'factory.sqlite'));
 t.after(()=>{rmSync(state,{recursive:true,force:true});});
 store.registerProject({id:'sample',repo,target:'main',checks:[]});
 const discarded=store.createIntake('sample','Plan a report'),open=store.createIntake('sample','Plan another report');
 const {id,revision,messages}=store.intake(discarded.id);
 store.updateIntake(id,revision,{pending:false,messages:[...messages,{role:'assistant',content:'Which columns?'}]});
 assert.ok((await retireIntake(store,store.intake(id),'discard')).ok);
 store.close();
 const ledger=new CostLedger(costLedgerFile(normalizedCostState(state))),policy={goal:{tokens:10}},at=new Date().toISOString();
 for(const goal of [discarded.id,open.id]){
  ledger.admit(goal,{state:normalizedCostState(state),project:'sample',repository:'sample',goal,role:'orchestrator'},'claude',policy,at);
  ledger.observe(goal,[{input:6,output:2,cached:0,cacheCreation:0}],policy,at);
 }
 ledger.close();
 const data=new DashboardData(state,'http://127.0.0.1:1');
 try{
  const warnings=(await data.refresh(undefined,undefined,{mode:'publish',readOnly:true})).banners.filter(line=>/^Cost budget/.test(line));
  assert.equal(warnings.length,1,warnings.join('\n'));
  assert.match(warnings[0]!,new RegExp(open.id));
 }finally{data.close();}
});

test('the dashboard shows partly unknown spend on a cost hold',t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-partial-cost-banner-'));
 const ledger=new CostLedger(join(state,'spend.sqlite'));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const scope:CostScope={state,project:'sample',repository:'sample',goal:'goal',role:'orchestrator'};
 const policy={goal:{tokens:10}};
 const at='2026-12-08T12:00:00Z';
 ledger.admit('first',scope,'claude',policy,at);
 ledger.observe('first',[{input:6,output:4,cached:0}],policy,at);
 assert.equal(ledger.admit('second',scope,'claude',policy,at).admitted,false);
 const view=structuredClone(fixtureStates(Date.parse(at)).running!);
 view.banners=costBanners(ledger,state,at);
 assert.match(view.banners.join(' '),/Goal goal is held.*10 tokens recorded.*partly unknown usage/);
});

test('the dashboard reports a daily hold on the day a follow-up spends its budget',t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-daily-cost-banner-'));
 const ledger=new CostLedger(join(state,'spend.sqlite'));
 t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
 const scope:CostScope={state,project:'sample',repository:'sample',goal:'goal',role:'orchestrator'};
 const policy={projectDay:{tokens:10}},first='2026-12-08T23:59:59Z',next='2026-12-09T00:00:01Z';
 ledger.admit('first',scope,'claude',policy,first);
 ledger.observe('first',[{input:6,output:4,cached:0,cacheCreation:0}],policy,first);
 const followup=ledger.readmit('first',policy,next);
 assert.ok(followup.admitted&&followup.id);
 ledger.observe(followup.id,[{input:8,output:2,cached:0,cacheCreation:0}],policy,next);
 assert.equal(ledger.readmit('first',policy,next).admitted,false);
 const view=structuredClone(fixtureStates(Date.parse(next)).running!);
 view.banners=costBanners(ledger,state,next);
 assert.match(view.banners.join(' '),/Project sample.*10 tokens recorded/);
});

test('a failed integration prerequisite keeps the completed independent review in the dashboard history',()=>{
  const failure='Required check fixture prerequisite: compiler missing';
  const events=terminalEvents({gateFirst:true,directory:'developer',
    verification:{status:'rejected',directory:'integration',gateRejected:true,reviewedDirectory:'verifier'},
    checks:[{invocation:'candidate',directory:'candidate',state:'completed',name:'Build',exitCode:0}],
    integrationChecks:[{invocation:'integration',directory:'integration',state:'completed',name:'Build',exitCode:-1,failure}]});
  assert.deepEqual(events.map(event=>event.stage),['Working','Submitted','Checking','CheckPassed','Verifying','Verified',
    'Checking','CheckFailed','GateRejected']);
  assert.equal(events.at(-2)?.detail,failure);
  const view=goalView(goal({outcomes:[outcome({events:events.map(event=>({...event,at:new Date(NOW).toISOString()}))})]}),NOW).outcomes[0];
  assert.equal(view?.pipeline.find(step=>step.name==='Verifier')?.state,'done');
  assert.equal(view?.pipeline.find(step=>step.name==='Checks')?.state,'failed');
});

test('a failed gate re-check shows the pending narrowing in Needs you',()=>{
  const reason='Narrowing option: defer "Publish releases" to a follow-up ticket.';
  const finding='Publication duplicates releases.';
  const view=goalView(goal({outcomes:[outcome({events:[event('Working',7),event('Checking',4,'a/recheck'),
    event('CheckFailed',3,'a/recheck'),event('GateRejected',2),event('NeedsOwner',1)],
    needs:{kind:'recheck',id:'H2',reason,findings:[finding]}})]}),NOW);
  const need=needOf(view);
  assert.equal(need?.kind,'re-check');
  assert.equal(need?.id,'H2');
  assert.match(need?.summary??'',/Narrowing option: defer/);
  assert.deepEqual(view.outcomes[0]?.holdFindings,[finding]);
});

test('a prototype brief keeps its flag on the feature ticket, never on the check setup ticket',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-gate-prototype-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  const project={id:'fixture',repo,target:'main',checks:[],bootstrap:true as const};
  const draft=store.createIntake(project.id,'Try a streaming export',{project,brief:{outcome:caseOutcome('Try a streaming export','The decision is recorded'),
    acceptance:['The decision is recorded'],dependencies:[],prototype:true}});
  const intake=addGateSetup(store,draft,project);
  assert.deepEqual(store.intake(intake.id).plan?.map(item=>[item.key,item.prototype??false]),[['gate-setup',false],['outcome',true]]);
});

test('the setup ticket comes first and dashboard details retain missing mutation and check suggestions',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-gate-dashboard-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  const project={id:'fixture',repo,target:'main',checks:[],bootstrap:true as const};
  const draft=store.createIntake(project.id,'Export a file',{project,brief:{outcome:caseOutcome('Export a file','The file has a header'),
    acceptance:['The file has a header'],dependencies:[]}});
  const intake=addGateSetup(store,draft,project);
  assert.doesNotThrow(()=>assertCaseDispatch(project,intake));
  assert.deepEqual(store.intake(intake.id).plan?.map(item=>[item.key,item.dependencies]),
    [['gate-setup',[]],['outcome',['gate-setup']]]);
  assert.equal(addGateSetup(store,intake,project).revision,intake.revision);
  const opened=await openTickets(store,intake.id);
  assert.deepEqual(opened.tickets.map(ticket=>ticket.outcome),['gate-setup','outcome']);
  const suggestion='Add a test for the export header.';
  store.recordTicketCheckSuggestions(intake.id,'outcome',[suggestion,suggestion]);
  const admitted=store.updateIntake(intake.id,store.intake(intake.id).revision,{pending:false,temporalAdmission:{
    workflowId:'goal',runId:'fixture-run',revision:intake.revision,namespace:'default',taskQueue:'fixture',fingerprint:'fixture'}});
  const facts=await new DashboardData(state,'http://127.0.0.1:1/').goalFacts(store,admitted,'Fixture');
  const view=goalView(facts,NOW);
  const feature=view.outcomes.find(item=>item.key==='outcome');
  assert.ok(feature);
  assert.ok(checkResults(feature).lines.includes('mutation: not configured'));
  assert.ok(checkResults(feature).lines.includes('coverage: not configured'));
  assert.ok(ticketFindings(feature).lines.includes('Note: '+suggestion));
  const events=terminalEvents({gateFirst:true,directory:'developer',verification:{status:'rejected',directory:'check',gateRejected:true},
    checks:[{invocation:'check',directory:'check',state:'completed',name:'mutation',exitCode:1}]});
  assert.deepEqual(events.map(event=>event.stage),['Working','Submitted','Checking','CheckFailed','GateRejected']);
  const rejected=goalView(goal({outcomes:[outcome({events:events.map(event=>({...event,at:new Date(NOW).toISOString()}))})]}),NOW).outcomes[0]!;
  assert.equal(rejected.pipeline.find(step=>step.name==='Verifier')?.state,'todo');
  const held=goalView(goal({outcomes:[outcome({events:[...events,event('Triage',2),event('NeedsOwner',1)],
    needs:{kind:'recheck',reason:'The required check still fails after repeated attempts.'}})]}),NOW);
  assert.equal(needOf(held)?.kind,'re-check');
  assert.equal(held.outcomes[0]?.pipeline.find(step=>step.name==='Verifier')?.state,'todo');
});

test('an escaped defect shows on the ticket as a suggested check naming the environment check and the passed local checks',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-escaped-dashboard-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  const project={id:'fixture',repo,target:'main',checks:[],bootstrap:true as const};
  const draft=store.createIntake(project.id,'Export a file',{project,brief:{outcome:caseOutcome('Export a file','The file has a header'),
    acceptance:['The file has a header'],dependencies:[]}});
  const intake=addGateSetup(store,draft,project);
  await openTickets(store,intake.id);
  const suggestion=escapedDefectSuggestion('system','staging',['unit','lint']);
  store.recordTicketCheckSuggestions(intake.id,'outcome',[suggestion]);
  const admitted=store.updateIntake(intake.id,store.intake(intake.id).revision,{pending:false,temporalAdmission:{
    workflowId:'goal',runId:'fixture-run',revision:intake.revision,namespace:'default',taskQueue:'fixture',fingerprint:'fixture'}});
  const facts=await new DashboardData(state,'http://127.0.0.1:1/').goalFacts(store,admitted,'Fixture');
  const feature=goalView(facts,NOW).outcomes.find(item=>item.key==='outcome');
  assert.ok(feature);
  const lines=ticketFindings(feature).lines;
  assert.ok(lines.includes('Note: '+suggestion),lines.join('\n'));
  assert.match(suggestion,/system \(staging\).*\(unit, lint\)/);
});

test('planning holds vague tickets until the owner answers or explicitly dispatches as is',async t=>{
  const {state,store,project,data,snapshot}=await dependentRerunFixture(t);
  t.after(()=>data.close());
  const {defaultPayloadConverter}=await import('@temporalio/client');
  const {startRoutedGoal,startRoutedIntakeTurn}=await import('../src/temporal/assignment-client.ts');
  const {readGoalPlan,prepareGoalOutcome}=await import('../src/temporal/goal-preparation.ts');
  const {reconcileIntakeTurn}=await import('../src/temporal/intake-turn-client.ts');
  const {retainIntakeReply}=await import(new URL('../src/temporal/activities.mjs',import.meta.url).href);
  const {closedCaseBlock,formatCaseBlock}=await import('../src/checks/closed-cases.ts');
  const {captureInstructions}=await import('../src/contracts/engineering-skills.ts');
  const instructions=captureInstructions(state);
  const encode=(value:unknown)=>({payloads:[defaultPayloadConverter.toPayload(value)]});
  const runs=new Map<string,object>();
  const address='127.0.0.1:1',taskQueue='fixture';
  const manifests:Parameters<typeof readGoalPlan>[0][]=[];
  let reply:object;
  const client={
    options:{namespace:'default'},connection:{options:{address}},
    getHandle:(id:string)=>runs.get(id),
    start:async(type:string,request:{workflowId:string;taskQueue:string;memo:unknown;args:[{directory:string}]})=>{
      const {workflowId,memo,args:[invocation]}=request,runId=randomUUID();
      const describe=async()=>({type,workflowId,taskQueue,memo,runId,status:{name:type==='goalWorkflow'?'RUNNING':'COMPLETED'}});
      let handle:object={describe};
      if(type==='intakeTurnWorkflow'){
        const {directory}=invocation;
        mkdirSync(directory,{recursive:true});
        writeFileSync(join(directory,'stdout.log'),JSON.stringify(reply));
        const retained=await retainIntakeReply(directory);
        assert.ok(retained.path,JSON.stringify(retained));
        handle={describe,result:async()=>retained,
          fetchHistory:async()=>({events:[
            {workflowExecutionStartedEventAttributes:{firstExecutionRunId:runId,originalExecutionRunId:runId,input:encode(invocation)}},
            {eventId:2,activityTaskScheduledEventAttributes:{activityType:{name:'executeInvocation'},input:encode(invocation)}},
            {activityTaskCompletedEventAttributes:{scheduledEventId:2,result:encode({state:'completed',exitCode:0,directory})}},
            {activityTaskScheduledEventAttributes:{activityType:{name:'retainIntakeReply'},input:encode(directory)}},
          ]})};
      }else manifests.push(invocation as unknown as Parameters<typeof readGoalPlan>[0]);
      runs.set(workflowId,handle);
      return handle;
    },
  } as unknown as Parameters<typeof startRoutedGoal>[0];
  const vague={outcome:'Adjust the report',acceptance:['The report is improved.'],dependencies:[]};
  const cases=[{id:'empty',text:'An empty report displays a row count of zero.'}];
  const precise={...vague,outcome:vague.outcome+'\n\n'+formatCaseBlock(cases),acceptance:[cases[0]!.text]};
  const plan=async(id:string,brief:typeof vague & {ticket?:{ref:string}},answer:object={})=>{
    reply={message:'Starting the report change.',notes:'Change the report.',ready:true,start:true,brief,...answer};
    const turn=store.intake(id),invocation={id:randomUUID(),directory:join(state,randomUUID()),cwd:project.repo,
      executable:process.execPath,args:[],timeoutMs:1000};
    await startRoutedIntakeTurn(client,store,id,turn.revision,taskQueue,invocation);
    return reconcileIntakeTurn(client,store,id);
  };
  const draft=(message:string)=>store.createIntake(project.id,message,{project,instructions,backend:{commands:{},frozenPermissions:true}});
  const start=(intake:ReturnType<typeof draft>)=>startRoutedGoal(client,store,intake.id,intake.revision,taskQueue,join(state,randomUUID()));
  const raw=store.createIntake(project.id,'Unreviewed brief',{project,brief:vague,instructions});
  await assert.rejects(start(raw),/What observable result/);

  const request=draft('Adjust the report.');
  const held=await plan(request.id,vague);
  assert.equal(held.start,false);
  assert.equal(held.ready,false);
  assert.equal(held.messages.filter(item=>item.role==='assistant').length,1);
  const question=(await snapshot()).needsYou.find(goal=>goal.id===held.id);
  assert.match(question?.question??'',/observable/i);
  assert.ok(question?.needs?.some(need=>need.suggestions.some(item=>item.label==='Dispatch as is')));
  await assert.rejects(start(held));
  assert.equal(manifests.length,0);

  const unanswered=await plan(draft('Clarify the report.').id,vague);
  store.requestIntakeMessage(unanswered.id,cases[0]!.text);
  const exhausted=await plan(unanswered.id,vague);
  const decision=(await snapshot()).needsYou.find(goal=>goal.id===exhausted.id);
  assert.match(decision?.question??'',/could not write a case list after your answer/i);
  assert.deepEqual(decision?.actions,['reply','dispatch-as-is','discard']);

  // Answering again issues a new planning turn instead of refusing with the hold's own text (live run).
  const second=await plan(draft('Clarify the totals.').id,vague);
  store.requestIntakeMessage(second.id,cases[0]!.text);
  const secondExhausted=await plan(second.id,vague);
  assert.deepEqual((await snapshot()).needsYou.find(goal=>goal.id===secondExhausted.id)?.actions,['reply','dispatch-as-is','discard']);
  // The owner's answer reaches planning as crucible intake <file> <message> <goal> sends it.
  store.requestIntakeMessage(secondExhausted.id,'Try again');
  assert.equal(store.intake(secondExhausted.id).pending,true);
  assert.equal(store.intake(secondExhausted.id).messages.at(-1)?.content,'Try again');
  const retried=await plan(secondExhausted.id,vague);
  assert.equal(retried.caseHold?.exhausted,true);
  assert.equal(retried.messages.at(-1)?.ownerPending,true);

  store.requestIntakeMessage(held.id,cases[0]!.text);
  const answered=await plan(held.id,precise);
  assert.equal(answered.start,true);
  assert.deepEqual(closedCaseBlock(answered.brief!.outcome),cases);
  await start(answered);

  const trackedProject={...project,tracker:{type:'github' as const,repo:'acme/widgets'}};
  const tracker=fakeTrackerTools(state);
  const issueDraft=store.createIntake(project.id,'Show zero for an empty report.',{project:trackedProject,instructions});
  const clear=await plan(issueDraft.id,{...precise,ticket:{ref:'#41'}});
  const bound=await openTickets(store,clear.id,{env:tracker.env});
  assert.equal(bound.tickets[0]?.ticket?.id,'41');
  assert.ok(tracker.calls().every(call=>!['edit','create','comment'].includes(call.args[1]!)));
  await start(clear);
  const [outcome]=await readGoalPlan(manifests[0]!);
  const [developer,,review]=await prepareGoalOutcome(manifests[0]!,outcome!,'case-fixture');
  assert.equal(await new GitDelivery().command(developer.cwd,'rev-parse','HEAD'),await new GitDelivery().target(project));
  assert.deepEqual(review.team!.caseList,cases);

  const filed=await plan(store.createIntake(project.id,'File the report change.',{project:trackedProject,instructions}).id,
    {...precise,outcome:vague.outcome+'\n\n<!-- local cases -->'+formatCaseBlock(cases)});
  await openTickets(store,filed.id,{env:tracker.env});
  const created=tracker.calls().find(call=>call.args[1]==='create');
  assert.ok(created);
  assert.ok(created.stdin.includes(cases[0]!.text));
  assert.doesNotMatch(created.stdin,/crucible-cases|local cases|"id":"empty"/);
  assert.equal(manifests.length,2);

  const override=await plan(draft('Adjust the report another way.').id,{...vague,outcome:vague.outcome+'\n\n'+formatCaseBlock([])},
    {ready:false,start:false,ownerPending:true,caseQuestion:'outcome',message:'Which fields should the report include?'});
  assert.equal((await snapshot()).needsYou.find(goal=>goal.id===override.id)?.question,'Which fields should the report include?');
  const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href);
  const worker=async()=>({address,namespace:'default',taskQueue});
  // crucible delegate <goal> <revision> --dispatch-as-is.
  await delegateTemporalIntake(store,state,override.id,override.revision,worker,client,undefined,true);
  assert.equal(manifests.length,3);
  assert.equal(store.intake(override.id).caseOverrides?.[0]?.key,caseTickets(project,override)[0]?.identity);
  const runId=store.intake(override.id).temporalAdmission!.runId!;
  const at=new Date().toISOString();
  data.reports.set(runId,{at,value:{runId,status:'RUNNING',startedAt:at,receipts:[]}});
  const board=await snapshot();
  assert.ok(!board.needsYou.some(goal=>goal.id===override.id));
  const view=board.running.find(goal=>goal.id===override.id);
  assert.ok(view?.outcomes[0]);
  assert.ok(pipelineLanes(view.outcomes[0]).flatMap(lane=>lane.steps).some(step=>step.name==='Dispatch as is'));

  await delegateTemporalIntake(store,state,exhausted.id,exhausted.revision,worker,client,undefined,true);
  assert.equal(manifests.length,4);
  assert.equal(store.intake(exhausted.id).caseOverrides?.[0]?.key,caseTickets(project,exhausted)[0]?.identity);

  const trackedDraft=store.createIntake(project.id,'Confirm the report criteria.',{project:trackedProject,instructions});
  const trackedReport={...vague,key:'report',covers:[0],ticket:{ref:'#42'}};
  const trackedQuestion=await plan(trackedDraft.id,vague,{plan:[trackedReport]});
  store.requestIntakeMessage(trackedQuestion.id,cases[0]!.text);
  const renamed=await plan(trackedDraft.id,vague,{plan:[{...trackedReport,key:'totals'}]});
  assert.equal(renamed.caseHold?.key,trackedQuestion.caseHold?.key);
  const renamedDecision=(await snapshot()).needsYou.find(goal=>goal.id===renamed.id);
  assert.match(renamedDecision?.question??'',/could not write a case list after your answer/i);
  assert.deepEqual(renamedDecision?.actions,['reply','dispatch-as-is','discard']);
});

// #829 (public #38): starting a plan that waited for the go answers its question, so the goal leaves Needs you and its hold closes.
test('starting a plan that waited for the go leaves Needs you and closes its planning hold',async t=>{
  const {state,store,project,data,snapshot}=await dependentRerunFixture(t);
  t.after(()=>data.close());
  const {defaultPayloadConverter}=await import('@temporalio/client');
  const {startRoutedGoal,startRoutedIntakeTurn}=await import('../src/temporal/assignment-client.ts');
  const {reconcileIntakeTurn}=await import('../src/temporal/intake-turn-client.ts');
  const {retainIntakeReply}=await import(new URL('../src/temporal/activities.mjs',import.meta.url).href);
  const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href);
  const {formatCaseBlock}=await import('../src/checks/closed-cases.ts');
  const {captureInstructions}=await import('../src/contracts/engineering-skills.ts');
  const instructions=captureInstructions(state);
  const encode=(value:unknown)=>({payloads:[defaultPayloadConverter.toPayload(value)]});
  const runs=new Map<string,object>();
  const address='127.0.0.1:1',taskQueue='fixture';
  let reply:object;
  const client={
    options:{namespace:'default'},connection:{options:{address}},
    getHandle:(id:string)=>runs.get(id),
    start:async(type:string,request:{workflowId:string;taskQueue:string;memo:unknown;args:[{directory:string}]})=>{
      const {workflowId,memo,args:[invocation]}=request,runId=randomUUID();
      const describe=async()=>({type,workflowId,taskQueue,memo,runId,status:{name:type==='goalWorkflow'?'RUNNING':'COMPLETED'}});
      let handle:object={describe};
      if(type==='intakeTurnWorkflow'){
        const {directory}=invocation;
        mkdirSync(directory,{recursive:true});
        writeFileSync(join(directory,'stdout.log'),JSON.stringify(reply));
        const retained=await retainIntakeReply(directory);
        handle={describe,result:async()=>retained,
          fetchHistory:async()=>({events:[
            {workflowExecutionStartedEventAttributes:{firstExecutionRunId:runId,originalExecutionRunId:runId,input:encode(invocation)}},
            {eventId:2,activityTaskScheduledEventAttributes:{activityType:{name:'executeInvocation'},input:encode(invocation)}},
            {activityTaskCompletedEventAttributes:{scheduledEventId:2,result:encode({state:'completed',exitCode:0,directory})}},
            {activityTaskScheduledEventAttributes:{activityType:{name:'retainIntakeReply'},input:encode(directory)}},
          ]})};
      }
      runs.set(workflowId,handle);
      return handle;
    },
  } as unknown as Parameters<typeof startRoutedGoal>[0];
  const cases=[{id:'empty',text:'An empty report displays a row count of zero.'}];
  const brief={outcome:'Adjust the report\n\n'+formatCaseBlock(cases),acceptance:[cases[0]!.text],dependencies:[]};
  const goAsk='Plan settled; waiting for your go. Reply "start" to start it.';
  const plan=async(id:string,answer:object)=>{
    reply={notes:'Change the report.',brief,...answer};
    const turn=store.intake(id),invocation={id:randomUUID(),directory:join(state,randomUUID()),cwd:project.repo,
      executable:process.execPath,args:[],timeoutMs:1000};
    await startRoutedIntakeTurn(client,store,id,turn.revision,taskQueue,invocation);
    return reconcileIntakeTurn(client,store,id);
  };
  const draft=(message:string)=>store.createIntake(project.id,message,{project,instructions,backend:{commands:{},frozenPermissions:true}});
  const running=(id:string)=>{
    const runId=store.intake(id).temporalAdmission!.runId!,at=new Date().toISOString();
    data.reports.set(runId,{at,value:{runId,status:'RUNNING',startedAt:at,receipts:[]}});
  };
  // Closed before the fixture removes its directory: an open queue blocks that removal on Windows.
  const queue=new WatchQueue(state);
  try{
  const observe=async()=>{
    const view=await snapshot();
    queue.observe(watchObservation(view));
    return view;
  };
  const planningHold=(id:string)=>queue.superagents.ownerEvent(id,undefined,undefined,'planning');

  // The owner starts a settled plan that asked for the go (crucible delegate, or the superagent with --as).
  const settled=await plan(draft('Adjust the report.').id,{message:goAsk,ready:true,start:false,ownerPending:true});
  assert.equal((await observe()).needsYou.find(goal=>goal.id===settled.id)?.step,'Plan settled; waiting for your go');
  assert.ok(planningHold(settled.id),'the plan raises a planning hold');
  const {ownerStartsPlan}=await import('../src/superagent/superagent-actions.ts');
  const worker=async()=>({address,namespace:'default',taskQueue});
  // The same owner start the `delegate` command runs.
  const ownerDelegate=(id:string,revision:number)=>ownerStartsPlan(state,store,id,false,()=>
    delegateTemporalIntake(store,state,id,revision,worker,client,undefined,false,true));
  await ownerDelegate(settled.id,settled.revision);
  running(settled.id);
  assert.equal(openIntakeQuestion(store.intake(settled.id)),undefined);
  const afterStart=await observe();
  assert.ok(!afterStart.needsYou.some(goal=>goal.id===settled.id),'a started plan no longer needs the owner');
  const runningGoal=afterStart.running.find(goal=>goal.id===settled.id);
  assert.ok(runningGoal);
  assert.equal(runningGoal.openPlanningQuestion,undefined);
  assert.ok(!runningGoal.actions.includes('reply'));
  assert.equal(planningHold(settled.id),undefined,'the planning hold closes once delivery starts');

  // A go-ahead reply starts the plan even when the planner still asks for it.
  const asked=await plan(draft('Adjust the report again.').id,{message:goAsk,ready:true,start:false,ownerPending:true});
  store.requestIntakeMessage(asked.id,'start');
  const goAhead=await plan(asked.id,{message:goAsk,ready:true,start:false,ownerPending:true});
  assert.equal(goAhead.start,true);
  assert.equal(goAhead.messages.at(-1)?.ownerPending,false);
  await startRoutedGoal(client,store,goAhead.id,goAhead.revision,taskQueue,join(state,randomUUID()));
  running(goAhead.id);
  assert.equal(openIntakeQuestion(store.intake(goAhead.id)),undefined);
  assert.ok(!(await observe()).needsYou.some(goal=>goal.id===goAhead.id));

  // #1125: a request for a plan only stays a plan after a "proceed" on its scope, and starts on the go-ahead for the plan itself.
  const scoped=await plan(draft('Only plan the report, do not start it.').id,{message:'Scope: the report. Reply proceed, or correct it.',
    ready:false,start:false,planOnly:true,ownerPending:true});
  store.requestIntakeMessage(scoped.id,'proceed');
  const keptPlan=await plan(scoped.id,{message:goAsk,ready:true,start:false,ownerPending:true});
  assert.deepEqual([keptPlan.ready,keptPlan.start,keptPlan.deliveryStartAt,keptPlan.messages.at(-1)?.ownerPending],[true,false,undefined,true]);
  assert.equal((await observe()).needsYou.find(goal=>goal.id===scoped.id)?.step,'Plan settled; waiting for your go');
  store.requestIntakeMessage(scoped.id,'start');
  const givenPlan=await plan(scoped.id,{message:goAsk,ready:true,start:false,planOnly:true,ownerPending:true});
  assert.deepEqual([givenPlan.start,givenPlan.planOnly,givenPlan.messages.at(-1)?.ownerPending],[true,undefined,false]);

  // What a superagent answers never ends the plan-only request, also when the planner would start on it.
  const answers=(id:string,message:string)=>store.requestIntakeMessage(id,message,{revision:store.intake(id).revision,backend:null,superagent:{key:'answer-1',start:false}});
  const relayed=await plan(draft('Only plan the export, do not start it.').id,{message:'Which file?',ready:false,start:false,planOnly:true,ownerPending:true});
  answers(relayed.id,'Proceed. Put it in export.md.');
  const relayedPlan=await plan(relayed.id,{message:goAsk,ready:true,start:true,ownerPending:true});
  assert.deepEqual([relayedPlan.start,relayedPlan.planOnly],[false,true]);
  answers(relayed.id,'start');
  assert.equal((await plan(relayed.id,{message:goAsk,ready:true,start:true,ownerPending:true})).start,false);
  // A "yes" to a question inside the settled plan starts nothing; a "yes" that the planner reads as the start does.
  store.requestIntakeMessage(relayed.id,'yes');
  assert.equal((await plan(relayed.id,{message:'The README is in it. Not started.',ready:true,start:false,planOnly:true,ownerPending:true})).start,false);
  // A go-ahead whose planning turn failed is taken back by the owner's next words.
  const given=store.requestIntakeMessage(relayed.id,'start');
  store.updateIntake(given.id,given.revision,{pending:false,ready:false,start:false,lastError:'The planner stopped.'});
  store.requestIntakeMessage(relayed.id,'No, leave it a plan.');
  const left=await plan(relayed.id,{message:goAsk,ready:true,start:false,ownerPending:true});
  assert.deepEqual([left.start,left.planOnly],[false,true]);
  store.requestIntakeMessage(relayed.id,'yes');
  assert.equal((await plan(relayed.id,{message:'Starting it.',ready:true,start:true,ownerPending:false})).start,true);

  // A question the Orchestrator leaves open while it starts on its own stays answerable.
  const question='Starting the report change. Which export format should the next stage support?';
  const open=await plan(draft('Adjust the report and plan the export.').id,{message:question,ready:true,start:true,ownerPending:true});
  await startRoutedGoal(client,store,open.id,open.revision,taskQueue,join(state,randomUUID()));
  running(open.id);
  assert.equal(openIntakeQuestion(store.intake(open.id)),question);
  const asking=(await observe()).needsYou.find(goal=>goal.id===open.id);
  assert.equal(asking?.question,question);
  assert.ok(planningHold(open.id));

  // Retrying a failed automatic start is not the owner's go: the question it left open stays answerable.
  const failed=await plan(draft('Adjust the report and plan the summary.').id,{message:question,ready:true,start:true,ownerPending:true});
  const retried=store.updateIntake(failed.id,failed.revision,{start:false,deliveryStartAt:undefined,deliveryStartFailure:'Delivery did not start.'});
  await ownerDelegate(retried.id,retried.revision);
  running(retried.id);
  assert.equal(openIntakeQuestion(store.intake(retried.id)),question);
  assert.equal((await observe()).needsYou.find(goal=>goal.id===retried.id)?.question,question);
  assert.ok(planningHold(retried.id));
  }finally{queue.close();}
});

test('a restart\'s Temporal and worker warnings and a server that stops answering show only once they last a minute',t=>{
  fixtureWarningStorage(t);
  const mount=warningMount(),at=new Date(NOW).toISOString();
  const temporal='Temporal is not reachable at 127.0.0.1:7233; progress shown is the last confirmed state. Start the Temporal compose stack.';
  const worker='No Factory worker is running for this state. Automatically restarting the Factory worker.';
  const offline='The dashboard server is not answering. It starts again with the next factory command, or run crucible dashboard.';
  const view={...fixtureStates(NOW).idle!,at,banners:[temporal,worker,'Fixture warning']};
  const shown=()=>JSON.stringify(mount.items);
  dashboardWarnings(mount,warningElement,view,{now:NOW});
  assert.match(shown(),/Fixture warning/);
  assert.doesNotMatch(shown(),/Temporal|Factory worker/);
  dashboardWarnings(mount,warningElement,view,{now:NOW+warningSettleMs});
  assert.match(shown(),/Temporal is not reachable/);
  assert.match(shown(),/No Factory worker/);
  // The server stopped answering: its line waits a minute too, and the stale-state line does not repeat it.
  const quiet={...view,banners:[]};
  dashboardWarnings(mount,warningElement,quiet,{now:NOW+warningSettleMs,offline});
  assert.doesNotMatch(shown(),/not answering/);
  dashboardWarnings(mount,warningElement,quiet,{now:NOW+2*warningSettleMs,offline});
  assert.match(shown(),/not answering/);
  assert.doesNotMatch(shown(),/has not refreshed/);
});

test('a state that stops the work gives the header its words once it lasts, comes first, and stays when its warning is hidden (#1104)',t=>{
  fixtureWarningStorage(t);
  const mount=warningMount(),at=new Date(NOW).toISOString();
  const worker='No Factory worker is running for this state. To start it, run crucible run.';
  const temporal='Temporal is not reachable at 127.0.0.1:7233; progress shown is the last confirmed state. Start the Temporal compose stack.';
  const idle=fixtureStates(NOW).idle!;
  const brief=({listed,serious,trouble}:ReturnType<typeof dashboardWarnings>)=>({texts:listed.map(({text})=>text),serious,trouble});
  const look=(banners:string[],now:number,hidden?:(left:ReturnType<typeof dashboardWarnings>)=>void)=>
    brief(dashboardWarnings(mount,warningElement,{...idle,at:new Date(now).toISOString(),banners},{now,hidden}));
  assert.deepEqual(look(['Fixture warning'],NOW),{texts:['Fixture warning'],serious:false,trouble:''});
  assert.deepEqual(look(['Fixture warning',worker],NOW),{texts:['Fixture warning'],serious:false,trouble:''},'a restart passes');
  const settled=NOW+warningSettleMs;
  let left:ReturnType<typeof look>|undefined;
  assert.deepEqual(look(['Fixture warning',worker],settled,now=>{left=brief(now);}),
    {texts:[worker,'Fixture warning'],serious:true,trouble:'Worker down'});
  (warningChild(mount,'button')?.attrs?.onclick as ()=>void)();
  assert.deepEqual(left,{texts:['Fixture warning'],serious:false,trouble:'Worker down'});
  look(['Fixture warning',worker,temporal],settled);
  assert.equal(look(['Fixture warning',worker,temporal],settled+warningSettleMs).trouble,'Temporal down','the first cause names the state');
  assert.deepEqual(look([],settled+warningSettleMs),{texts:[],serious:false,trouble:''});
  // The worker stays down while its warning changes its words: the header does not go back to Online, hidden or not.
  const waiting='No Factory worker is running for this state. Waiting to retry the Factory worker restart.';
  const later=settled+3*warningSettleMs;
  look([worker],later);
  look([worker],later+warningSettleMs);
  assert.deepEqual(look([waiting],later+warningSettleMs+1000),{texts:[waiting],serious:true,trouble:'Worker down'});
  (warningChild(mount,'button')?.attrs?.onclick as ()=>void)();
  assert.equal(look([worker],later+warningSettleMs+2000).trouble,'Worker down');
  assert.equal(look([],later+warningSettleMs+3000).trouble,'');
  assert.equal(look([worker],later+warningSettleMs+4000).trouble,'','a new stop waits its own minute');
  // The page is served, and its state is old: one warning whose words stand still, so Hide holds.
  const old=(now:number)=>dashboardWarnings(mount,warningElement,{...idle,at,banners:[]},{now,refreshedAt:at});
  const first=old(NOW+60_000),next=old(NOW+61_000);
  assert.deepEqual([brief(first).trouble,first.listed.length,next.listed[0]?.key],['Out of date',1,first.listed[0]?.key]);
  (warningChild(mount,'button')?.attrs?.onclick as ()=>void)();
  assert.deepEqual(brief(old(NOW+62_000)),{texts:[],serious:false,trouble:'Out of date'});
  // It also holds when the last refresh moves on, and through the quiet reconnect after a tab switch (#960).
  dashboardWarnings(mount,warningElement,{...idle,at,banners:[]},{now:NOW+63_000,refreshedAt:new Date(NOW+63_000).toISOString(),quiet:true});
  const moved=dashboardWarnings(mount,warningElement,{...idle,at,banners:[]},{now:NOW+90_000,refreshedAt:new Date(NOW+50_000).toISOString()});
  assert.deepEqual(brief(moved),{texts:[],serious:false,trouble:'Out of date'});
});

test('a single warning can be handled on a read-only dashboard connection',t=>{
  fixtureWarningStorage(t);
  const mount=warningMount(),at=new Date(NOW).toISOString();
  const view={...fixtureStates(NOW).idle!,at,banners:['Fixture warning']};
  dashboardWarnings(mount,warningElement,view,{now:NOW});
  assert.equal(warningChild(mount,'time')?.attrs?.dateTime,at);
  const button=warningChild(mount,'button');
  assert.deepEqual(button?.children,['Hide']);
  (button?.attrs?.onclick as ()=>void)();
  assert.deepEqual(mount.items,[]);
});

test('dashboard owner commands drop the launching chat\'s Claude Code markers (#835)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-markers-'));
  // The detached command can still hold its log open on Windows.
  t.after(()=>rmSync(state,{recursive:true,force:true,maxRetries:10,retryDelay:200}));
  const sessionId=randomUUID();
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  try{
    queue.installSuperagent({...limits,name:'lookout',credential:'fixture',tokenHash:hashSuperagentToken('sa_'+'b'.repeat(43)),tool:'claude'});
    queue.connectSuperagentChat({name:'lookout'},'onboarding-chat',undefined,sessionId);
  }finally{queue.close();}
  // The connected chat started the dashboard, so the dashboard process carries its markers. Like the real dashboard, it runs
  // detached from whatever launched it: a short-lived launcher starts it and exits, so no Claude Code process is above it,
  // even when the suite itself runs inside a Claude Code session.
  const dashboard=join(state,'dashboard-stand-in.mjs');
  writeFileSync(dashboard,`const {runCli}=await import(process.argv[2]);
await runCli(process.argv[3],['delegate',process.argv[4],'0']);`);
  const launched=spawnSync(process.execPath,['-e',`const {spawn}=require('node:child_process');
spawn(process.execPath,['--no-warnings',...process.argv.slice(1)],{detached:true,stdio:'ignore',windowsHide:true}).unref();`,
  dashboard,pathToFileURL(join(import.meta.dirname,'..','src','dashboard','dashboard-actions.ts')).href,state,randomUUID()],
  {encoding:'utf8',windowsHide:true,timeout:15_000,
    env:{...process.env,CLAUDECODE:'1',CLAUDE_CODE_SESSION_ID:sessionId,CRUCIBLE_SUPERAGENT_NAME:'lookout'}});
  assert.equal(launched.status,0,launched.stderr);
  const directory=join(state,'dashboard','actions');
  const read=()=>existsSync(directory)?readdirSync(directory).map(file=>readFileSync(join(directory,file),'utf8')).join(''):'';
  let output='';
  for(let attempt=0;attempt<600&&!output.trim();attempt++){
    await new Promise(resolve=>setTimeout(resolve,100));
    output=read();
  }
  await new Promise(resolve=>setTimeout(resolve,500));
  output=read();
  assert.ok(output.trim(),'the delegate command wrote its result');
  assert.doesNotMatch(output,/would act as owner|in a superagent session/,'the owner key authorized the dashboard action');
});

test('dashboard process inventory recognizes the launch options during rollback and rejects other owners',async()=>{
  const {installationProcesses}=await import('../src/install/installation-processes.ts');
  const {dashboardNodeOptions}=await import('../src/dashboard/dashboard-runtime.ts');
  const {inspectActivationPort}=await import('../src/install/activation-preflight.ts');
  const root=join(tmpdir(),'installed factory'),state=join(tmpdir(),'factory state'),port=18240;
  const entry=join(root,'src','dashboard.ts'),options=dashboardNodeOptions.join(' ');
  const row=(pid:number,file=entry,flags=options,extra='')=>({pid,created:'1234560',
    commandLine:`"node.exe" ${flags} --no-warnings "${file}" --state "${state}" --port ${port} ${extra}`});
  const rows=[row(10),row(11,join(root,'dist','src','dashboard.js')),row(12,entry,''),
    row(13,join(root,'src','cli.ts')),row(14,join(tmpdir(),'foreign','src','dashboard.ts')),
    row(15,entry,options,'--fixture fake.json'),row(16,entry,options+' --inspect'),row(17),
    row(18,entry,dashboardNodeOptions.slice(1).join(' '))];
  const inspect=()=>installationProcesses(root,rows,{defaultState:root,identity:pid=>pid===17?'1239999':'1234567'});
  const listen=(pid:number)=>inspectActivationPort(port,inspect,{
    listeners:()=>[{port,pid,address:'127.0.0.1'}],listenerCommand:()=>undefined});
  assert.deepEqual((await listen(10)).map(p=>[p.pid,p.kind,p.state]),[10,11,12].map(pid=>[pid,'dashboard',state]));
  for(const pid of [13,14,15,16,17,18])await assert.rejects(listen(pid),/checkout could not be verified/);
});

test('the final review of a stage lists its conformance findings with its follow-ups',()=>{
  const view=verdictView({pass:true,summary:'The stage passed.',findings:[],evidence:['Observed both tickets'],followUps:['Rename the flag'],
    conformance:[{kind:'vacuous-check',summary:'The order test passes on any input.',acceptance:'The order test fails on reversed rows'},
      {kind:'uncovered',summary:'The new CSV export has no test.',acceptance:'A check fails when the export drops a column'}]});
  assert.deepEqual(view?.followUps,['Rename the flag','Conformance (vacuous-check): The order test passes on any input.',
    'Conformance (uncovered): The new CSV export has no test.']);
  assert.deepEqual(verdictView({pass:true,findings:[],evidence:['Observed'],conformance:[{kind:'style',summary:'x',acceptance:'y'}]})?.followUps,[]);
});

test('the final review step shows what became of each conformance finding the stage filed',()=>{
  const verdict=verdictView({pass:true,summary:'The stage passed.',findings:[],evidence:['Observed both tickets'],followUps:['Rename the flag'],
    conformance:[{kind:'drift',summary:'ARCHITECTURE.md names the old importer.',acceptance:'It names the feed importer'}]})!;
  const aggregateConformance=['Conformance (drift): ARCHITECTURE.md names the old importer. Ticket: https://github.com/example/reports/issues/51',
    'Conformance (scaling-risk): The sync reads every feed. Filing failed: tracker refused'];
  const facts=goal({title:'Deliver the export and archive',status:'COMPLETED',closedAt:at(1),aggregatePassed:true,aggregateConformance,
    tickets:[ticket('8'),ticket('9')],outcomes:[
      outcome({key:'export',receipt:{status:'Delivered'},finalReview:{at:at(3),end:at(2),verdict}}),
      outcome({key:'archive',receipt:{status:'Delivered'}})]});
  const step=(facts:GoalFacts)=>goalView(facts,NOW).pipeline.find(item=>item.id==='final-review')?.verdict?.followUps;
  assert.deepEqual(step(facts),['Rename the flag',...aggregateConformance]);
  assert.deepEqual(step({...facts,aggregateConformance:undefined}),['Rename the flag','Conformance (drift): ARCHITECTURE.md names the old importer.']);
});

// #887: the Now page showed an untracked ticket's title twice, the first copy in the ticket number's code font, and two
// live tickets read Running and In progress with nothing saying what differs.
test('live tickets without a tracker label show their title once, and Running differs from In progress by whether an agent works',()=>{
  const check = {tier:'fast',checkWorkspace:'clean',phase:'candidate',position:1,total:1,startedAt:at(3)} as NonNullable<TimedEvent['check']>;
  const view = goalView(goal({tickets:[],outcomes:[
    outcome({key:'coverage',title:'Add blocking 70% line-coverage gate',workerActive:true,events:[event('Working',10,'a/developer-1')]}),
    outcome({key:'corpus',title:'Index the corpus at a commit `Cerebro` can read',workerActive:false,
      events:[event('Working',20,'b/developer-1'),event('Submitted',12,'b/developer-1'),event('Verifying',11,'b/verifier'),
        event('Verified',4,'b/verifier'),event('Checking',3,'b/check',{check})]}),
  ]}),NOW);
  const rows = liveRows(view);
  assert.deepEqual(rows.map(row=>[row.ticket,row.title,row.value.label]),[
    ['','Add blocking 70% line-coverage gate','Running'],
    ['','Index the corpus at a commit `Cerebro` can read','In progress']]);
  assert.match(view.outcomes[1]!.step,/^Fast check \(clean checkout\) running$/);
  const snapshot = dashboardView([view],context);
  const now = nowBoard(snapshot,projectBlocks(snapshot)).find(section=>section.id==='running')!;
  // Work in progress has one row for the goal (#979), named by the goal (#974): both tickets' steps, and Running because an agent works on one.
  assert.deepEqual(now.rows.map(row=>[row.ticket,row.title,row.chip.label]),[['Goal','Add --version option to the CLI','Running']]);
  assert.match(now.rows[0]!.currentStep!,/Developer working · .*Fast check \(clean checkout\) running$/);
  assert.match(statusHint('Running')!,/AI agent .* is working/);
  assert.match(statusHint('In progress')!,/No AI agent is working right now: Crucible itself runs a step \(a check or a merge\)/);
  // Orchestrator triage runs as an activity with no worker view, yet an AI agent works: the ticket reads Running.
  const triage = goalView(goal({outcomes:[outcome({workerActive:false,events:[event('Working',9),event('Submitted',6),event('Triage',2,'a/triage')]})]}),NOW);
  assert.deepEqual([triage.outcomes[0]!.step,triage.outcomes[0]!.phase],['Orchestrator triage','running']);
  // A tracked ticket keeps its label in the ticket column.
  const tracked = liveRows(goalView(goal({outcomes:[outcome({ticket:ticket('8'),workerActive:true,events:[event('Working',5)]})]}),NOW));
  assert.deepEqual(tracked.map(row=>[row.ticket,row.title]),[['#8','Add --version option to the CLI']]);
});

test('a goal shows the existing item its request named, as a link, with and without a tracker (public #47)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-requested-issue-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'fixture',repo:state,target:'main',checks:[],tracker:{type:'none'}});
  const link='https://dev.azure.com/acme/Shop/_workitems/edit/123';
  const data=new DashboardData(state,'');
  const linked=store.createIntake('fixture','Do work item 123.',{requestedIssue:{url:link}});
  const facts=await data.goalFacts(store,linked,'fixture');
  assert.deepEqual(facts.tickets,[{label:'#123',url:link,title:'Requested item (link only)',external:true,requested:true}]);
  assert.deepEqual(trackerLinks({tickets:facts.tickets} as never),[{...facts.tickets[0],text:'#123'}]);
  const other=await data.goalFacts(store,store.createIntake('fixture','Do something else.'),'fixture');
  assert.deepEqual(other.tickets,[]);
  // Once a ticket binding carries the item, it is listed once.
  const ref={tracker:'azure-devops' as const,id:'123',url:link};
  const bound=store.createIntake('fixture','Do work item 123.',{requestedIssue:{...ref}});
  assert.equal(store.claimTicket({intake:bound.id,outcome:'outcome',title:'Item',pending:true,owner:{pid:process.pid,identity:'x'},claimedAt:new Date().toISOString()}),true);
  store.saveTicket({intake:bound.id,outcome:'outcome',title:'Item',ticket:ref,created:false});
  const merged=await data.goalFacts(store,bound,'fixture');
  assert.deepEqual(merged.tickets.map(item=>item.label),['AB#123']);
});

test('a link-only requested item is not a filed ticket and offers no Run again (public #47)',()=>{
  const link={label:'#123',url:'https://dev.azure.com/acme/Shop/_workitems/edit/123',title:'Requested item (link only)',external:true as const,requested:true as const};
  const blocked=goalView(goal({tickets:[link],ticketsAt:undefined,status:'COMPLETED',closedAt:at(0),outcomes:[outcome({receipt:{status:'Blocked'},stop:{failure:'Error: stopped'}})]}),NOW);
  assert.deepEqual(blocked.actions,['dismiss'],'Run again needs a ticket binding, which a link is not');
  assert.deepEqual(blocked.pipeline.find(step=>/Ticket/.test(step.name)),{name:'Ticket filed',state:'done',note:'no tracker; brief kept local'});
  assert.deepEqual(trackerLinks(blocked).map(item=>item.url),[link.url],'the link stays visible');
});

test('a start refused for a goal it depends on waits on that goal, never shows planning, and returns as a hold when the goal fails',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-start-wait-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'fixture',repo,target:'main',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const binding={namespace:'fixture',taskQueue:'fixture',address:'127.0.0.1:7233'};
  const settle=(text:string,dependencies:string[],start:boolean)=>{
    const intake=store.createIntake('fixture',text);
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
  // Goal A runs: it has a delivery admission and no end.
  const created=store.createIntake('fixture','Land the library');
  const planning=store.recordTemporalAdmission(created.id,{...binding,revision:created.revision,workflowType:'intakeTurnWorkflow',fingerprint:'planning'});
  assert.ok(store.claimTemporalStart(created.id,planning.workflowId));
  const held=store.updateIntake(created.id,created.revision,{ready:true,pending:false,start:true,
    temporalBackend:{commands:{},frozenPermissions:true},
    brief:{outcome:caseOutcome('Land the library','Verified'),acceptance:['Verified'],dependencies:[]}});
  const admission=store.recordTemporalAdmission(held.id,{...binding,revision:held.revision,workflowType:'goalWorkflow',fingerprint:'delivery'});
  assert.ok(store.claimTemporalStart(held.id,admission.workflowId));
  store.updateIntake(held.id,held.revision,{deliveryStartAt:Date.now()});
  // Plan B asked to start, and names goal A as a dependency.
  const dependent=settle('Use the library',[held.id],true);
  const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href) as {delegateTemporalIntake:(...args:unknown[])=>Promise<unknown>};
  // A wait is a success, not an error: the receipt names the goal it starts after (live run).
  const receipt=await delegateTemporalIntake(store,state,dependent.id,dependent.revision,async()=>binding) as Record<string,unknown>;
  assert.deepEqual([receipt.engine,receipt.status,receipt.goal,receipt.title],['temporal','waiting',held.id,'Land the library']);
  assert.match(String(receipt.message),new RegExp(`Starts by itself when goal ${held.id} `));
  assert.equal(store.intake(dependent.id).startWait?.goal,held.id);
  assert.equal(store.intake(dependent.id).temporalAdmission,undefined);
  const data=new DashboardData(state,'http://127.0.0.1/','',()=>undefined);
  data.observeTemporal=async()=>{};
  t.after(()=>data.close());
  let view=await data.refresh(undefined,undefined,{readOnly:true});
  const waiting=[...view.running,...view.needsYou,...view.drafts].find(goal=>goal.id===dependent.id);
  assert.equal(waiting?.step,`Plan settled; waiting on goal ${held.id} to land`);
  assert.equal(waiting?.waitsForGoal,held.id);
  assert.notEqual(waiting?.state,'planning');
  assert.equal(waiting?.needsYou,false);
  assert.ok(view.drafts.some(goal=>goal.id===dependent.id));
  assert.ok(!view.running.some(goal=>goal.id===dependent.id));
  const {inspectTemporalIntake}=await import('../src/work/temporal-assignment-status.ts');
  const status=await inspectTemporalIntake(store,dependent.id,binding.address,undefined,{readOnly:true});
  assert.equal(status.status,'WAITING_ON_GOAL');
  assert.match(String((status as {diagnostic?:string}).diagnostic),new RegExp('waiting on goal '+held.id));
  // A plan that depends on the goal and was not started is not something the owner must answer: it waits there too.
  const unstarted=settle('Use the library later',[held.id],false);
  view=await data.refresh(undefined,undefined,{readOnly:true});
  assert.equal(view.needsYou.some(goal=>goal.id===unstarted.id),false);
  assert.equal(view.drafts.find(goal=>goal.id===unstarted.id)?.step,`Plan settled; waiting on goal ${held.id} to land`);
  assert.equal(view.drafts.find(goal=>goal.id===unstarted.id)?.waitsForGoal,held.id);
  // Goal A fails: the request returns to its owner with the reason, and starts nothing by itself.
  const queue=new WatchQueue(state);
  try{
    queue.observe({time:new Date().toISOString(),complete:false,active:[held.id],uncertain:[],candidates:[]});
    queue.observe({time:new Date().toISOString(),complete:false,active:[],uncertain:[],candidates:[{key:'ended-'+held.id,
      event:{kind:'goal-ended',goal:held.id,project:'fixture',ticket:null,reason:'Goal failed.',state:'failed'},stable:true,history:true}]});
  }finally{queue.close();}
  const {startGoalWaiters}=await import('../src/temporal/planning-recovery.ts');
  await startGoalWaiters(store,state,binding,new AbortController().signal);
  const returned=store.intake(dependent.id);
  assert.equal(returned.startWait,undefined);
  assert.equal(returned.start,false);
  assert.equal(returned.temporalAdmission,undefined);
  assert.match(returned.messages.at(-1)?.content??'',/ended as failed and never landed/);
  assert.equal(returned.messages.at(-1)?.ownerPending,true);
  // The question is the owner's: nothing waits any more, so the dashboard asks instead of showing a wait.
  assert.equal(deliveryState(returned).kind,'idle');
});

/** A GitHub project whose issues a teammate can hold; a start stops at the Worker, since these tests are about what happens before it. */
async function takenTicketFixture(t:TestContext,assigned:Record<string,string[]>){
  const state=mkdtempSync(join(tmpdir(),'hf-taken-ticket-')),{repo}=fixtureGit(state),tracker=fakeTrackerTools(state);
  const store=new FactoryStore(join(state,'factory.sqlite')),file=join(state,'calls.jsonl.gh.assigned');
  const names=['GH_EXECUTABLE','FAKE_TRACKER_LOG'],prior=names.map(name=>[name,process.env[name]] as const);
  for(const name of names)process.env[name]=tracker.env[name as keyof typeof tracker.env];
  const data=new DashboardData(state,'http://127.0.0.1/','',()=>undefined);
  data.observeTemporal=async()=>{};
  t.after(()=>{
    for(const [name,value] of prior)if(value===undefined)delete process.env[name];else process.env[name]=value;
    data.close();store.close();rmSync(state,{recursive:true,force:true});
  });
  store.registerProject({id:'fixture',repo,target:'main',checks:[],tracker:{type:'github',repo:'acme/widgets'}});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href) as {delegateTemporalIntake:(...args:unknown[])=>Promise<unknown>};
  const assign=(holders:Record<string,string[]>)=>writeFileSync(file,JSON.stringify(holders));
  assign(assigned);
  return {state,store,assign,assigned:()=>JSON.parse(readFileSync(file,'utf8')) as Record<string,string[]>,
    start:(id:string,ownerStart=false)=>delegateTemporalIntake(store,state,id,store.intake(id).revision,async()=>{throw Error('No Worker here');},undefined,undefined,false,ownerStart),
    shown:async(id:string)=>(await data.refresh(undefined,undefined,{readOnly:true})).needsYou.find(goal=>goal.id===id)};
}
const takenQuestion=(who:string)=>`Plan settled, but it has not started: ${who}, who may already be working on it. Start it anyway, or discard the plan.`;

test('a plan whose ticket a teammate has returns to its owner and starts only on their word (#1113)',async t=>{
  const {store,assign,assigned,start,shown}=await takenTicketFixture(t,{12:['bob']});
  const created=store.createIntake('fixture','Fix the totals');
  const request={namespace:'fixture',taskQueue:'fixture',address:'127.0.0.1:7233',revision:created.revision,workflowType:'intakeTurnWorkflow' as const,fingerprint:'planning'};
  assert.ok(store.claimTemporalStart(created.id,store.recordTemporalAdmission(created.id,request).workflowId));
  const time=Date.now().toString(16).padStart(12,'0');
  store.recordTemporalAdmission(created.id,request,time.slice(0,8)+'-'+time.slice(8)+'-7000-8000-'+randomBytes(6).toString('hex'));
  store.updateIntake(created.id,created.revision,{ready:true,pending:false,start:true,temporalBackend:{commands:{},frozenPermissions:true},
    messages:[...store.intake(created.id).messages,{role:'assistant',content:'Plan settled.',ownerPending:false}],
    brief:{outcome:caseOutcome('Fix the totals','Verified'),acceptance:['Verified'],dependencies:[],ticket:{ref:'#12'}}});
  const intake=()=>store.intake(created.id),question=takenQuestion('#12 is assigned to bob');
  await assert.rejects(start(created.id),{message:question});
  assert.equal(intake().start,false);
  assert.deepEqual(assigned(),{12:['bob']},'the issue stays with the teammate');
  assert.equal((await shown(created.id))?.question,question,'the dashboard asks the owner');
  // Asking again without a word from the owner starts nothing and does not repeat the question.
  await assert.rejects(start(created.id),{message:question});
  assert.equal(intake().messages.filter(message=>message.content===question).length,1);
  // The owner saw bob's name. Someone else on the issue is a new question.
  assign({12:['bob','carol']});
  await assert.rejects(start(created.id,true),{message:takenQuestion('#12 is assigned to bob and carol')});
  await assert.rejects(start(created.id,true),/No Worker here/);
  assert.equal(intake().start,true);
  assert.equal(intake().messages.at(-1)?.ownerPending,false,'the owner answered');
  assert.deepEqual(assigned(),{12:['bob','carol','crucible']});
  // The automatic retry of a start that failed does not ask again, also where the assignment went wrong.
  assign({12:['bob','carol']});
  await assert.rejects(start(created.id),/No Worker here/);
});

test('a submitted plan with two taken tickets asks about each teammate once, on the dashboard too (#1113)',async t=>{
  const {store,assign,assigned,start,shown}=await takenTicketFixture(t,{12:['bob']});
  const item=(key:string,ref:string,index:number)=>({key,outcome:caseOutcome('Export '+key,key),acceptance:[key],covers:[index],dependencies:[],ticket:{ref}});
  // A submitted brief has no planning turn, so nothing but this question brings it to the dashboard.
  const {id,revision}=store.createIntake('fixture','Export the report',{backend:{commands:{},frozenPermissions:true},
    brief:{outcome:'Export the report',acceptance:['csv','json'],dependencies:[]}});
  store.updateIntake(id,revision,{plan:[item('csv','#12',0),item('json','#13',1)]});
  await assert.rejects(start(id,true),{message:takenQuestion('#12 is assigned to bob')});
  assert.deepEqual(assigned(),{12:['bob']},'#13 stays free while the owner decides');
  const view=await shown(id);
  assert.equal(view?.question,takenQuestion('#12 is assigned to bob'));
  assert.ok(view?.actions.includes('start'));
  // Carol takes the other ticket before the owner answers: one more question, and bob is not asked about again.
  assign({12:['bob'],13:['carol']});
  await assert.rejects(start(id,true),{message:takenQuestion('#13 is assigned to carol')});
  await assert.rejects(start(id,true),/No Worker here/);
  assert.deepEqual(assigned(),{12:['bob','crucible'],13:['carol','crucible']});
});

test('continued dependent tickets that a teammate has keep the question and its name on the dashboard (#1113)',async t=>{
  const {store,start,shown}=await takenTicketFixture(t,{12:['bob']});
  // The earlier goal handed its ticket on, so only the binding names it.
  const {id}=store.createIntake('fixture','Continue dependent tickets after g1 delivered.',{backend:{commands:{},frozenPermissions:true},
    brief:{outcome:caseOutcome('Export','Verified'),acceptance:['Verified'],dependencies:[]},continuation:{continuedDependantsOf:'g1',notes:'',sources:[]}});
  store.claimTicket({intake:id,outcome:'outcome',title:'Export',created:true,ticket:{tracker:'github',id:'12',url:'https://github.com/acme/widgets/issues/12'}});
  assert.equal((await shown(id))?.step,'Dependent tickets ready to start');
  await assert.rejects(start(id,true),{message:takenQuestion('#12 is assigned to bob')});
  const view=await shown(id);
  assert.equal(view?.question,takenQuestion('#12 is assigned to bob'));
  assert.deepEqual(view?.needs?.map(need=>need.kind),['question']);
});

test('an escalation of a delivered goal ending is closed in the superagent dashboard snapshot (public #50)',async t=>{
  const {superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-ended-'));
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now();
  queue.installSuperagent({name:'lookout',credential:randomUUID(),tokenHash:hashSuperagentToken('lookout'),tool:'codex',...superagentDefaults},now);
  queue.observe({time:new Date(now).toISOString(),complete:true,active:['done'],uncertain:[],candidates:[]});
  queue.observe({time:new Date(now+1).toISOString(),complete:true,active:[],uncertain:[],candidates:[
    {key:'done-ended',event:{kind:'goal-ended',project:'sample',goal:'done',ticket:null,state:'delivered',reason:'Goal delivered.'}}]});
  const {seq,event}=queue.superagents.event(queue.superagents.snapshot(now).events.find(item=>item.event.kind==='goal-ended')!.event.id);
  // An escalation an older release queued for the ending.
  queue.superagents.escalateOwner(seq,event,now+2);
  const view=queue.superagents.snapshot(now+3).events.find(item=>item.event.kind==='escalation'&&item.event.relatedEvent===event.id);
  assert.notEqual(view?.status,'unhandled','the owner has no open alarm for a delivered ending');
  assert.ok(view?.status==='handled'||view?.escalationOpen===false,'the escalation is closed');
});

test('the superagent dashboard snapshot shows a delivered ending as settled automatically and keeps a superagent’s own escalation for the owner (public #50, #59)',async t=>{
  const {superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-auto-'));
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const now=Date.now();
  queue.installSuperagent({name:'lookout',credential:randomUUID(),tokenHash:hashSuperagentToken('lookout'),tool:'codex',...superagentDefaults},now);
  queue.observe({time:new Date(now).toISOString(),complete:true,active:['done'],uncertain:[],candidates:[]});
  queue.observe({time:new Date(now+1).toISOString(),complete:true,active:[],uncertain:[],candidates:[
    {key:'done-ended',event:{kind:'goal-ended',project:'sample',goal:'done',ticket:null,state:'delivered',reason:'Goal delivered.'}}]});
  const view=queue.superagents.snapshot(now+2).events.find(item=>item.event.kind==='goal-ended')!;
  assert.equal(view.status,'handled');
  const {resolution}=queue.superagents.event(view.event.id);
  assert.match(resolution?.decision??'',/^auto: delivered/);
  assert.equal(resolution?.actor,'auto');
});

test('a delivered ending is settled at once and still reaches a connected chat, and the Superagent page flags one the chat never got (public #83)',async t=>{
  const {superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const {chatMessage}=await import('../src/superagent/superagent-chat.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-chat-endings-'));
  const queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const start=Date.now()-3_600_000;
  queue.installSuperagent({name:'lookout',credential:randomUUID(),tokenHash:hashSuperagentToken('lookout'),tool:'claude',...superagentDefaults},start);
  queue.connectSuperagentChat({name:'lookout'},'chat',start);
  const ending=(goal:string,time:number)=>{
    queue.observe({time:new Date(time).toISOString(),complete:true,active:[goal],uncertain:[],candidates:[]});
    queue.observe({time:new Date(time+1).toISOString(),complete:true,active:[],uncertain:[],candidates:[
      {key:goal+'-ended',event:{kind:'goal-ended',project:'sample',goal,ticket:null,state:'delivered',reason:'Goal delivered.'}}]});
    return queue.superagents.snapshot(time+2).events.find(item=>item.event.kind==='goal-ended'&&item.event.goal===goal)!;
  };
  // The ending is settled when observed (nothing to pick up), and the chat is still owed one message about it.
  const first=ending('first',start);
  assert.equal(first.status,'handled');
  const claim=queue.reserveChatSend('lookout',start+3,5_000)!;
  assert.ok('event' in claim&&claim.event.id===first.event.id);
  assert.match(chatMessage(claim),/State: delivered/);
  queue.settleChatSend(claim,undefined,0,start+4);
  assert.equal(queue.superagents.snapshot(start+5).events.find(item=>item.event.id===first.event.id)?.status,'handled');
  // A second ending the chat cursor skipped, as in the report: the page warns about it with the commands to read it.
  const second=ending('second',start+10);
  const db=(queue as unknown as {db:import('node:sqlite').DatabaseSync}).db;
  db.prepare("UPDATE watch_superagent_chats SET cursor=cursor+100 WHERE name='lookout'").run();
  db.prepare('DELETE FROM watch_superagent_chat_owed').run();
  const view=structuredClone(fixtureStates(Date.now()).running!);
  const dashboard=withSuperagentDashboard(view,queue.superagents.snapshot(Date.now()));
  // Every open event the skip passed is named, the ending included.
  const warning=dashboard.banners.find(line=>/^Superagent lookout: \d+ events? never reached its chat/.test(line));
  assert.ok(warning,JSON.stringify(dashboard.banners));
  assert.ok(warning.includes(second.event.id));
  assert.match(warning,/crucible superagent brief <event> --as lookout/);
  // The warning keeps one key for the identity as its list changes, and reading the events clears it.
  const {dashboardBanner}=await import('../src/superagent/watch-events.ts');
  assert.equal(dashboardBanner(warning).key,'chat-missed:lookout');
  queue.clearMissedChatEvents('lookout','Shown by crucible superagent resume.',Date.now());
  assert.ok(!withSuperagentDashboard(view,queue.superagents.snapshot(Date.now())).banners.some(line=>/never reached its chat/.test(line)));
});

test('the Superagent page shows each listener status from the one reach function doctor also uses (#72)',async()=>{
  const {superagentReach}=await import('../src/superagent/superagent-reach.ts');
  const {renderSuperagentPage}=await import(new URL('../tools/dashboard/superagent-view.js',import.meta.url).href);
  const time=new Date().toISOString();
  const waking=(extra:Record<string,unknown>={})=>({limits:{minIntervalMs:60_000,runsPerHour:6,runsPerDay:24,maxRunMs:900_000},session:null,pausedReason:null,cooldownUntil:null,...extra});
  const identity=(name:string,fields:Record<string,unknown>={})=>({name,tool:'claude',createdBy:'owner',createdAt:time,permissions:['watch'],listening:false,lastHeartbeat:null,
    pickupMs:600_000,handlingMs:3_600_000,leaseMs:120_000,listeningMs:120_000,...fields});
  const entry=(name:string,fields:Record<string,unknown>={},superagent:Record<string,unknown>={})=>{
    const view={name,method:'superagent',events:['needs-owner'],paused:false,lastEvent:null,lastWake:null,lastWakeResult:null,
      superagent:identity(name,superagent),...fields};
    return {...view,reach:superagentReach(view as Parameters<typeof superagentReach>[0])};
  };
  const registrations=[
    entry('chat-ok',{chat:{session:'s1',failure:null}}),
    entry('chat-down',{chat:{session:'s2',failure:'Message held by permission mode.'}}),
    entry('chat-paused',{chat:{session:'s3',failure:null},paused:true}),
    entry('listener',{},{listening:true}),
    entry('waker',{},{waking:waking()}),
    entry('stuck',{},{waking:waking({pausedReason:'The superagent exceeded its maximum run duration and was stopped.'})}),
    entry('silent'),
  ];
  let contents:unknown[]=[];
  const page={dataset:{},ownerDocument:{activeElement:null},contains:()=>false,querySelector:()=>null,querySelectorAll:()=>[],replaceChildren:(...children:unknown[])=>{contents=children;}};
  renderSuperagentPage(page,{detectorHeartbeat:time,registrations,schedules:[],events:[],log:[],permissions:[]},false,{},
    {h:(_tag:string,_attrs:unknown,...children:unknown[])=>children,kept:(_key:string,_attrs:unknown,...children:unknown[])=>children});
  const text=contents.flat(Infinity).filter(value=>typeof value==='string') as string[];
  for(const status of ['Chat connected','Chat unreachable','Paused','Listening','Wakes automatically','Cannot be woken','Not listening'])
    assert.ok(text.includes(status),status+' in '+JSON.stringify(text));
});

// Public #70 follow-up (#926): the action log is paged on the server.
test('the dashboard ships only the newest action log rows and pages older ones with the filter applied on the server (#926)',async t=>{
  const {pageLog,windowLog,findLogRow,logWindow}=await import('../src/superagent/superagent-log-page.ts');
  const {superagentDefaults,hashSuperagentToken}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-log-page-')),queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('test credential'),...superagentDefaults});
  for(let index=0;index<140;index++)
    queue.superagents.append({superagent:'lookout',action:index%2?'watch list':'note',decision:index%2?undefined:'Note '+index,result:'ok'},NOW+index);
  queue.superagents.append({superagent:'lookout',action:'watch list',reason:'denied',result:'refused'},NOW+500);
  const full=queue.superagents.log();
  assert.ok(full.length>logWindow*2);
  const snapshot=windowLog(queue.superagents.snapshot(NOW+600));
  assert.equal(snapshot.log.length,logWindow,'the poll carries only the newest rows');
  assert.equal(snapshot.logTotal,full.length);
  assert.equal(snapshot.logHead,full[0]!.id);
  assert.deepEqual(snapshot.log.map(row=>row.id),full.slice(0,logWindow).map(row=>row.id));
  // The default filter leaves reads out on the server, keeps the refusal, and counts only what matches.
  const changes=pageLog(full,{filter:'changes',limit:'20'});
  assert.ok(changes.groups.flat().every(row=>row.action!=='watch list'||row.result==='refused'));
  assert.equal(changes.groups[0]![0]!.result,'refused');
  assert.equal(changes.groups.length,20);
  assert.equal(changes.total,full.filter(row=>row.action!=='watch list'||row.result==='refused').length);
  assert.notEqual(changes.next,null);
  // The cursor continues without a repeat or a gap, and the last page ends with no cursor.
  const seen=new Set(changes.groups.flat().map(row=>row.id));
  let page=changes;
  while(page.next!==null){
    page=pageLog(full,{filter:'changes',limit:'20',before:String(page.next)});
    for(const row of page.groups.flat()){assert.equal(seen.has(row.id),false);seen.add(row.id);}
  }
  assert.equal(seen.size,changes.total);
  // Everything keeps the reads, and identical neighbours fold into one group on the server.
  const everything=pageLog(full,{filter:'all',limit:'100'});
  assert.equal(everything.all,full.length);
  assert.ok(everything.groups.some(group=>group.length>1)===false||everything.groups.every(group=>group.every(row=>row.action===group[0]!.action)));
  assert.equal(pageLog(full,{limit:'0'}).groups.length,20,'a bad limit falls back to one page');
  assert.equal(pageLog(full,{limit:'5000'}).groups.length<=100,true);
  assert.equal(findLogRow(full,String(full[130]!.id))?.id,full[130]!.id,'a decision link finds a row outside the window');
  assert.equal(findLogRow(full,'999999'),undefined);
  // A handled event's outcome is computed over the whole log, so it survives the window cutting its rows.
  const olderEvent=full[130]!;
  assert.equal(snapshot.log.some(row=>row.id===olderEvent.id),false);
});

test('the log window ships the newest outcome per event from the whole log, and a claim is not an outcome (#926)',async()=>{
  const {windowLog,logWindow}=await import('../src/superagent/superagent-log-page.ts');
  const row=(id:number,event:string,action:string,result:string)=>({id,event,action,result,superagent:'lookout',time:new Date(NOW).toISOString()});
  const log=[...Array.from({length:logWindow+10},(_,index)=>row(1000-index,'busy-'+index,'note','ok')),
    row(500,'old','claim','ok'),row(499,'old','escalate','escalated'),row(498,'old','claim','ok')];
  const windowed=windowLog({log} as never) as {log:unknown[];outcomes:Record<string,string>};
  assert.equal(windowed.log.length,logWindow);
  assert.equal(windowed.outcomes.old,'escalated','an event whose rows left the window keeps its outcome');
});

test('reach age is the server\'s own age at its poll plus this page\'s time since, so a skewed clock cannot make it look old (#928)',async()=>{
  const {reachFreshness}=await import('../tools/dashboard/superagent-view.js');
  const checked=new Date(NOW).toISOString(),served=new Date(NOW+2000).toISOString();
  // The page's clock is ten minutes behind or ahead of the server's: the age still counts only server time and elapsed local time.
  for(const skew of [-600_000,600_000]){
    const info=reachFreshness(checked,{lastUpdate:NOW+skew,serverAt:served,now:NOW+skew+3000});
    assert.equal(info.age,5000);
    assert.equal(info.stale,false);
  }
});

test('the dashboard serves /api/superagent-log pages and a single decision, and the poll carries only the log window (#926)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-log-api-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const fixture=join(state,'fixture.json'),view=structuredClone(fixtureStates(NOW)['phone-hold-after-replan']!);
  const {superagentDashboardSnapshot}=await import('./superagent-dashboard-fixture.ts');
  const seeded=superagentDashboardSnapshot(view,NOW),base=seeded.superagent!.log[0]!;
  seeded.superagent!.log=Array.from({length:300},(_,index)=>({...base,id:300-index,action:index%4?'note':'watch list',event:'e'+index,decision:'Row '+index,
    time:new Date(NOW-index*1000).toISOString(),goal:undefined,outcome:undefined}));
  writeFileSync(fixture,JSON.stringify(seeded));
  const child=spawn(process.execPath,['--no-warnings',fileURLToPath(new URL('../src/dashboard.ts',import.meta.url)),
    '--state',state,'--fixture',fixture,'--port','0'],{env:{...process.env,LOCALAPPDATA:state,USERPROFILE:state},windowsHide:true,stdio:['ignore','pipe','inherit']});
  const exited=once(child,'close');
  try{
    const address=await Promise.race([once(child.stdout,'data').then(([chunk])=>/http:\/\/127\.0\.0\.1:\d+/.exec(String(chunk))?.[0]),exited.then(()=>undefined)]);
    assert.ok(address);
    const get=async(path:string)=>(await fetch(address+path,{signal:AbortSignal.timeout(5000)})).json() as Promise<any>;
    const poll=(await get('/api/dashboard')).snapshot.superagent;
    assert.equal(poll.log.length,50);
    assert.equal(poll.logTotal,300);
    assert.equal(poll.logHead,300);
    const first=await get('/api/superagent-log?filter=changes&limit=20');
    assert.equal(first.groups.length,20);
    assert.ok(first.groups.flat().every((row:{action:string})=>row.action==='note'),'the server dropped the reads');
    assert.equal(first.total,225);
    const second=await get('/api/superagent-log?filter=changes&limit=20&before='+first.next);
    assert.ok(second.groups[0][0].id<first.next);
    assert.equal((await get('/api/superagent-log?filter=all&limit=20')).total,300);
    assert.equal((await get('/api/superagent-log?decision=5')).row.id,5,'a row far outside the window is found by its link key');
    assert.equal((await get('/api/superagent-log?decision=9999')).row,null);
  }finally{child.kill();await exited;}
});

// Public #72 follow-up (#928): the page shows the age of the server's reach answer and marks an old one stale.
test('the superagent snapshot says when the server checked reach, and the page judges its age without recomputing reach (#928)',async t=>{
  const {reachFreshness,reachStaleMs}=await import('../tools/dashboard/superagent-view.js');
  const {superagentDefaults,hashSuperagentToken}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-reach-')),queue=new WatchQueue(state);
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('test credential'),...superagentDefaults});
  const snapshot=queue.superagents.snapshot(NOW);
  assert.equal(snapshot.reachCheckedAt,new Date(NOW).toISOString(),'the server stamps the one moment it computed every registration\'s reach');
  const checked=snapshot.reachCheckedAt;
  assert.deepEqual({...reachFreshness(checked,{lastUpdate:NOW,now:NOW+5000})},{stale:false,age:5000,reason:'',text:'Reach checked 5 s ago'});
  const old=reachFreshness(checked,{lastUpdate:NOW+reachStaleMs,now:NOW+reachStaleMs+1000});
  assert.equal(old.stale,true,'an answer the server checked long ago is stale');
  assert.match(old.reason,/server last checked this 31 s ago/);
  const quiet=reachFreshness(checked,{lastUpdate:NOW-reachStaleMs-5000,now:NOW});
  assert.equal(quiet.stale,true,'a page whose last good poll is old cannot call its answer current');
  assert.match(quiet.reason,/has not heard from the server/);
  const offline=reachFreshness(checked,{lastUpdate:NOW,offline:true,now:NOW+1000});
  assert.equal(offline.stale,true,'an unreachable server leaves only the last answer');
  assert.match(offline.reason,/not answering/);
  assert.equal(reachFreshness(undefined,{now:NOW}).stale,true,'an answer without a time is never current');
  assert.equal(reachFreshness('not a time',{now:NOW}).text,'Reach never checked');
});

test('stall checks read the ticket record: a ticket waiting on its owner or a pause is never stalled (#972)',async()=>{
  const now=Date.UTC(2026,0,15,12),at=new Date(now-90*60_000).toISOString();
  const goal=structuredClone(fixtureStates(now).running!).running[0]!,key=goal.outcomes[0]!.key;
  const working={sequence:1,revision:0,stage:'Working',invocation:'dev-1',directory:'/x/developer',at};
  const report=(status?:TicketStatus):TemporalReportSnapshot=>({runId:'goal',status:'RUNNING',receipts:[],invocations:[{id:'dev-1',directory:'/x/developer'}],
    progress:[{key,workflowId:'ticket',runId:'child',revision:0,controlRevision:0,paused:false,events:[working],...(status?{status}:{})}]});
  const samples=async(status?:TicketStatus)=>(await collectStalls(goal,report(status),undefined,{state:'unused',now,directory:()=>undefined}))?.samples??[];
  assert.ok((await samples()).length,'a report from an older worker without a record still gets stall checks from its fields');
  assert.ok((await samples({state:'running',step:'Developer working',since:at,waitingOn:'agent'})).length);
  assert.deepEqual(await samples({state:'waiting',step:'Waiting for your decision',waitingOn:'owner',hold:{kind:'decision',reason:'Pick one.'}}),[]);
  assert.deepEqual(await samples({state:'waiting',step:'Pausing',waitingOn:'crucible'}),[]);
});

test('the Rules section groups rules by area and sums each rule over the last 30 days (#989)',()=>{
  const now=Date.parse('2026-12-20T12:00:00Z'),view=rulesFixture(now);
  assert.deepEqual(view.areas.map(area=>[area.name,area.prefixes,area.rules.map(rule=>rule.id)]),[
    ['Access',['AUTH'],['AUTH-001','AUTH-003']],['Billing',['BILLING'],['BILLING-001']],
    ['Ledger',['LEDGER'],['LEDGER-001','LEDGER-002']],['Project-wide',[],['1']]]);
  const rule=(id:string)=>view.areas.flatMap(area=>area.rules).find(row=>row.id===id)!;
  assert.deepEqual(['LEDGER-001','LEDGER-002','BILLING-001','AUTH-001','AUTH-003','1'].map(id=>[id,rule(id).enforcement,rule(id).applied,rule(id).sentBack]),[
    ['LEDGER-001','check',4,1],['LEDGER-002','verifier',4,2],['BILLING-001','verifier',6,0],['AUTH-001','pending',2,0],['AUTH-003','verifier',0,0],['1','verifier',6,0]]);
  assert.equal(rule('1').name,'Rule 1');
  assert.equal(rule('1').title,'Modules talk through their index file');
  assert.equal(rule('BILLING-001').scopeTypo,true);
  assert.equal(rule('AUTH-001').check?.name,'Tests tagged AUTH-001');
  assert.equal(rule('LEDGER-001').check?.tool,'npx vitest run test/ledger/append.test.ts');
  assert.equal(rule('LEDGER-001').check?.lastRun?.result,'passed');
  // One square per recent delivery, newest first: a failed rule-named check is "sent back", a changed verdict "changed".
  assert.deepEqual(view.columns.map(column=>column.label),['#151','#149','#147','#146','#144']);
  assert.deepEqual(rule('LEDGER-001').cells.map(cell=>cell.mark),['sent-back','not-touched','held','held','changed']);
  assert.match(rule('LEDGER-001').cells[0]!.evidence!,/LEDGER-001 append test failed in round 1/);
  assert.deepEqual(rule('LEDGER-002').cells.map(cell=>cell.mark),['held','not-touched','sent-back','sent-back','held']);
  assert.match(rule('LEDGER-002').cells[2]!.evidence!,/Round 1: the Verifier found it violated\. The adjustment row has no author\./);
  assert.deepEqual(view.summary,{rules:6,areas:4,check:1,pending:1,verifier:4,sentBack:3,worth:1});
  // The delivery older than the window counts nowhere.
  assert.equal(view.health.deliveries,6);
  assert.deepEqual(view.health.caughtBy,{checks:1,verifier:2});
  assert.equal(view.health.weeks.reduce((sum,week)=>sum+week.sentBack,0),3);
  assert.equal(view.health.weeks.length,5);
  assert.deepEqual(view.health.worth.map(item=>item.id),['LEDGER-002']);
  assert.deepEqual(view.health.bars.map(bar=>[bar.id,bar.applied,bar.sentBack]),[['LEDGER-002',4,2],['LEDGER-001',4,1],['1',6,0],['BILLING-001',6,0],['AUTH-001',2,0]]);
});

test('Rules Health never calls an untouched rule "never sent back" and leaves scope-typo rules out of that list (#989)',()=>{
  const now=Date.parse('2026-12-20T12:00:00Z'),{health}=rulesFixture(now);
  // AUTH-003's paths were never changed: it is "Not tested lately", which says nothing about its value.
  assert.deepEqual(health.untested.map(item=>item.id),['AUTH-003']);
  // BILLING-001 applied six times without sending anything back, but its misspelt scope makes it apply to every change.
  assert.deepEqual(health.quiet.map(item=>item.id),['1']);
  assert.ok(!health.quiet.some(item=>health.untested.some(other=>other.id===item.id)));
  // A project with no deliveries at all has every rule untested and nothing "applied often".
  const empty=rulesView({...rulesFacts(now),view:{running:[],needsYou:[],history:[]}});
  assert.equal(empty.health.untested.length,6);
  assert.deepEqual(empty.health.quiet,[]);
  assert.deepEqual(empty.health.worth,[]);
});

test('Rules Deliveries and Health list every configured check with its tool, results, coverage and mutation (#989)',()=>{
  const now=Date.parse('2026-12-20T12:00:00Z'),view=rulesFixture(now);
  const [refunds]=view.deliveries;
  assert.equal(refunds!.label,'#151');
  assert.deepEqual(refunds!.rules.map(item=>[item.id,item.mark]),[['LEDGER-001','sent-back'],['LEDGER-002','held'],['BILLING-001','held'],['1','held']]);
  assert.deepEqual(refunds!.checks.map(check=>[check.name,check.result,check.round]),[
    ['lint','passed',undefined],['LEDGER-001 append test','fixed',1],['coverage','passed',undefined],['mutation','passed',undefined],['integration','passed',undefined],['GitHub Actions','passed',undefined]]);
  assert.equal(refunds!.checks[0]!.script,'eslint src --max-warnings 0');
  assert.deepEqual(refunds!.coverage,{lines:84,minimum:80,format:'lcov'});
  assert.deepEqual(refunds!.mutation,{survivors:0,maxSurvivors:1});
  assert.equal(view.deliveries.find(item=>item.label==='#149')!.checks.find(check=>check.name==='integration')!.result,'flaky');
  assert.equal(view.deliveries.find(item=>item.label==='#144')!.mutation,'not configured');
  const stats=new Map(view.health.checks.map(check=>[check.name,check]));
  assert.deepEqual([...stats.keys()],['lint','LEDGER-001 append test','coverage','mutation','integration','GitHub Actions']);
  // A check that never failed shows 0, not nothing.
  assert.deepEqual(['lint','LEDGER-001 append test','mutation','integration'].map(name=>[stats.get(name)!.runs,stats.get(name)!.failures,stats.get(name)!.flaky]),
    [[9,0,0],[9,1,0],[7,0,0],[9,0,1]]);
  assert.equal(stats.get('LEDGER-001 append test')!.proves,'LEDGER-001');
  assert.equal(stats.get('integration')!.typicalMs,400_000);
  // Mutation's trend starts at its first recorded run; coverage is one value per week against its minimum.
  assert.equal(view.health.mutation[0]!.day,new Date(now-9*86_400_000-2*3_600_000).toISOString().slice(0,10));
  assert.ok(view.health.coverage.length>=3&&view.health.coverage.every(point=>point.minimum===80));
  assert.equal(view.health.coverage.at(-1)!.lines,84);
});

test('Rules marks: a flaky check failure sends nothing back, a rule changed in a rejected round does, and numbered rules take Rule N checks (#989)',()=>{
  const now=Date.parse('2026-12-20T12:00:00Z'),facts=rulesFacts(now);
  const outcomeOf=(key:string)=>facts.view.history!.flatMap(goal=>goal.outcomes).find(item=>item.key===key)!;
  const cell=(view:ReturnType<typeof rulesView>,id:string,label:string)=>{
    const rows=view.areas.flatMap(area=>area.rules),row=rows.find(item=>item.id===id)!;
    return row.cells[view.columns.findIndex(column=>column.label===label)]!.mark;
  };
  const plain=rulesView(facts);
  assert.equal(cell(plain,'LEDGER-001','#151'),'sent-back');
  // #151's LEDGER-001 check failed once; marked flaky, the failure was a re-run, not a repair.
  outcomeOf('refunds').checkTime!.flaky.push('LEDGER-001 append test');
  // #146's first, rejected round reported LEDGER-001 changed; the repair held it.
  const vat=outcomeOf('vat').pipeline!.filter(step=>step.verdict)[0]!.verdict!;
  vat.invariants!.find(item=>item.name==='LEDGER-001')!.status='changed';
  // A numbered rule is proved by a check named after it.
  facts.checks=[...facts.checks,{name:'Rule 1 boundaries',kind:'check',tier:'fast',tool:'npx depcruise src'}];
  const view=rulesView(facts),rows=view.areas.flatMap(area=>area.rules);
  assert.equal(cell(view,'LEDGER-001','#151'),'held');
  assert.equal(view.health.checks.find(check=>check.name==='LEDGER-001 append test')!.failures,0);
  assert.equal(cell(view,'LEDGER-001','#146'),'sent-back');
  const one=rows.find(row=>row.id==='1')!;
  assert.equal(one.enforcement,'pending');
  assert.equal(one.check?.name,'Rule 1 boundaries');
  assert.equal(view.health.checks.find(check=>check.name==='Rule 1 boundaries')!.proves,'Rule 1');
});

test('Rules Changes lists rule edits from history with their delivery, and verdicts that changed a rule (#989)',()=>{
  const now=Date.parse('2026-12-20T12:00:00Z'),{changes}=rulesFixture(now);
  assert.deepEqual(changes.map(change=>[change.rule,change.what,change.ticket]),[
    ['LEDGER-001','Edited.','#144'],['AUTH-001','Added.',undefined]]);
  assert.equal(changes[0]!.why,'Allow reversals for chargebacks');
});

test('the Rules data reads rules, scope typos, areas, history and package scripts from a real repository (#989)',async t=>{
  const repo=mkdtempSync(join(tmpdir(),'hf-rules-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(...args:string[])=>childProcess.execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.test','-c','commit.gpgsign=false',...args],{cwd:repo,encoding:'utf8'}).trim();
  git('init','-q','-b','main');
  mkdirSync(join(repo,'docs','invariants'),{recursive:true});
  mkdirSync(join(repo,'src','ledger'),{recursive:true});
  writeFileSync(join(repo,'src','ledger','index.ts'),'export {};\n');
  writeFileSync(join(repo,'package.json'),JSON.stringify({scripts:{lint:'eslint src'}}));
  writeFileSync(join(repo,'ARCHITECTURE.md'),'# Architecture\n\n## Invariants\n\n1. **One way in.** Modules talk through their index file.\n');
  writeFileSync(join(repo,'docs','invariants','ledger.md'),'# Ledger\n\nMoney records stay correct.\n\n## LEDGER-001\n\nNever overwrite a posted entry.\nscope: src/ledger/\n');
  git('add','.');git('commit','-q','-m','Record the ledger rules');
  writeFileSync(join(repo,'docs','invariants','ledger.md'),'# Ledger\n\nMoney records stay correct.\n\n## LEDGER-001\n\nNever overwrite a posted entry; reverse it.\nscope: src/ledger/\n\n## LEDGER-002\n\nRecord the author.\nscope: src/legder/\n');
  git('commit','-q','-am','Reversals for chargebacks');
  const project={id:'billing',repo,target:'main',ciChecks:[],
    checks:[{name:'lint',kind:'test' as const,executable:'npm.cmd',args:['run','lint']},{name:'LEDGER-001 test',kind:'test' as const,executable:'npx',args:['vitest','run']},
      {name:'Rule 1 boundaries',kind:'test' as const,executable:'npx',args:['depcruise','src']}]};
  const now=Date.parse('2026-12-20T12:00:00Z'),empty={running:[],needsYou:[],history:[]};
  // The first read answers at once and reads the rule files in the background; the page asks again.
  assert.deepEqual(readProjectRules({project,view:empty,now}),{problem:'Reading the rules…',pending:true});
  const view=await readProjectRulesSettled({project,view:empty,now});
  assert.ok(!('problem' in view));
  // Later reads at the same tip start one Git process (the tip lookup), however often the short view cache expires.
  const before=rulesGitCalls();
  for(let round=1;round<=3;round++)assert.ok(!('problem' in readProjectRules({project,view:empty,now:now+round*11_000})));
  assert.equal(rulesGitCalls()-before,3);
  assert.deepEqual(view.areas.map(area=>[area.name,area.purpose,area.rules.map(rule=>rule.id)]),[
    ['Ledger','Money records stay correct.',['LEDGER-001','LEDGER-002']],
    ['Project-wide','Numbered rules in ARCHITECTURE.md; each applies to every change unless it names a scope.',['1']]]);
  const rules=view.areas.flatMap(area=>area.rules);
  assert.deepEqual(rules.map(rule=>[rule.id,!!rule.scopeTypo,rule.enforcement]),[['LEDGER-001',false,'pending'],['LEDGER-002',true,'verifier'],['1',false,'pending']]);
  assert.equal(rules[0]!.text,'Never overwrite a posted entry; reverse it.');
  assert.deepEqual(view.changes.map(change=>[change.rule,change.what,change.why]),[
    ['LEDGER-002','Added.','Reversals for chargebacks'],['LEDGER-001','Edited.','Reversals for chargebacks'],
    ['1','Added.','Record the ledger rules'],['LEDGER-001','Added.','Record the ledger rules']]);
  assert.deepEqual(view.health.checks.map(check=>[check.name,check.tool,check.script,check.runs,check.failures]),[
    ['lint','npm.cmd run lint','eslint src',0,0],['LEDGER-001 test','npx vitest run',undefined,0,0],['Rule 1 boundaries','npx depcruise src',undefined,0,0]]);
  assert.deepEqual(view.health.checks.map(check=>check.proves),[undefined,'LEDGER-001','Rule 1']);
  const missing=readProjectRules({project:{...project,id:'other',target:'nope'},view:{running:[],needsYou:[],history:[]}});
  assert.match((missing as {problem:string}).problem,/target branch nope was not found/);
});

test('a Rules check names the package script only for a package-script wrapper (#989)',()=>{
  assert.deepEqual([['npm',['run','lint']],['C:\\Program Files\\nodejs\\npm.cmd',['test']],['pnpm',['lint']],['yarn',['run','build']],
    ['npx',['eslint','.']],['npm',['ci']],['make',['lint']],['sh',['scripts/lint.sh']]].map(([executable,args])=>packageScript(executable as string,args as string[])),
  ['lint','test','lint','build',undefined,undefined,undefined,undefined]);
  assert.deepEqual(ruleChecks({checks:[{name:'cover',kind:'test',executable:'npx',args:['vitest','run','--coverage'],coverage:{report:'coverage/lcov.info',minLines:80}},
    {name:'slow',kind:'test',executable:'sh',args:['it.sh'],tier:'full'},{name:'mut',kind:'test',executable:'npx',args:['stryker','run'],mutation:{maxSurvivors:0}}],
  ciChecks:[{kind:'ci',name:'GitHub Actions',provider:'github-actions',branchPrefix:'crucible/ci',workflow:'build.yml',remote:'origin'}]}).map(check=>[check.name,check.kind,check.tier,check.tool]),
  [['cover','coverage','fast','npx vitest run --coverage'],['mut','mutation','fast','npx stryker run'],['slow','check','full','sh it.sh'],['GitHub Actions','remote CI','full','github-actions · build.yml']]);
  const capture={executable:process.execPath,args:['app-evidence-cli.ts',JSON.stringify({declared:{executable:'node',args:['scripts/evidence.mjs']}})],
    kind:'test' as const,name:'app evidence',tier:'full' as const,appEvidence:{when:'all' as const,maxImages:6}};
  assert.deepEqual(ruleChecks({checks:[capture]}).map(check=>[check.kind,check.tool]),[['app evidence','node scripts/evidence.mjs']]);
});

test('finished coverage and mutation checks carry what they measured into the ticket pipeline (#989)',t=>{
  const native=mkdtempSync(join(tmpdir(),'hf-measured-'));
  t.after(()=>rmSync(native,{recursive:true,force:true}));
  const coverage=join(native,'coverage-check'),mutation=join(native,'mutation-check'),broken=join(native,'broken-mutation');
  for(const directory of [coverage,mutation,broken])mkdirSync(directory);
  writeFileSync(join(coverage,'coverage.json'),JSON.stringify({format:'lcov',total:{lines:{percent:84.5}},minimums:{lines:80}}));
  writeFileSync(join(mutation,'stdout.log'),JSON.stringify(['src/a.ts:3 survived']));
  writeFileSync(join(broken,'stdout.log'),'not json');
  const check=(name:string,extra:object)=>({phase:'candidate' as const,name,position:1,total:1,...extra});
  const events:TimedEvent[]=[
    {stage:'CheckPassed',directory:coverage,check:check('coverage',{coverage:true})},
    {stage:'CheckFailed',directory:mutation,check:check('mutation',{mutation:true})},
    {stage:'CheckPassed',directory:broken,check:check('mutation',{mutation:true})},
    {stage:'CheckPassed',directory:join(tmpdir(),'outside'),check:check('coverage',{coverage:true})},
  ];
  const measured=measuredChecks(native,events);
  assert.deepEqual(measured.map(event=>event.check?.measured),[{coverage:{lines:84.5,minimum:80,format:'lcov'}},{mutation:{survivors:1}},undefined,undefined]);
  const view=outcomeView(outcome({events:measured}),{status:'COMPLETED',target:'main'},new Map(),new Set());
  const runs=view.pipeline.flatMap(step=>step.checkRuns??[]);
  assert.deepEqual(runs.map(run=>run.measured),[{coverage:{lines:84.5,minimum:80,format:'lcov'}},{mutation:{survivors:1}},undefined,undefined]);
});

test('since you last looked reads ended goals and owner-authority decisions from the snapshot the dashboard serves (#980)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-since-looked-'));
  const start=Date.UTC(2026,0,15,12),at=(minutes:number)=>start-minutes*60_000;
  const view={...structuredClone(fixtureStates(start).blocked!),at:new Date(start).toISOString()};
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  queue.superagents.record({superagent:'lookout',action:'act as owner',authority:'owner',result:'ok',decision:'crucible pause b1',reason:'Project fixture-toolkit'},at(10));
  // A claim and an intent are not decisions; a row before the last look is already seen.
  queue.superagents.record({superagent:'lookout',action:'claim',authority:'owner',result:'ok'},at(5));
  queue.superagents.record({superagent:'lookout',action:'superagent answer',authority:'owner',result:'requested',decision:'As owner',goal:'b1'},at(4));
  queue.superagents.record({superagent:'lookout',action:'act as owner',authority:'owner',result:'ok',decision:'crucible resume h3'},at(300));
  const {withSuperagentDashboard}=await import('../src/dashboard/dashboard-superagent.ts');
  const {windowLog}=await import('../src/superagent/superagent-log-page.ts');
  const {projectBlocks,sinceLastLooked}=await import(new URL('../tools/dashboard/view.js',import.meta.url).href);
  const dashboard=withSuperagentDashboard(view,windowLog(queue.superagents.snapshot(start,['b1'])));
  const feed=sinceLastLooked(dashboard,new Date(at(120)).toISOString(),projectBlocks(dashboard,start));
  assert.deepEqual(feed.items.map((item:{kind:string;title:string})=>[item.kind,item.title]),[
    ['decided','crucible pause b1'],
    ['failed','Add --format json to the report'],
    ['delivered','Add --quiet option to suppress skipped-row warnings']]);
  assert.equal(feed.items[0].superagent,'lookout');
});
