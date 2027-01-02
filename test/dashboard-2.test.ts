import './require-harness.ts';
import {troublesOf} from '../src/dashboard/dashboard-troubles.ts';
import {costHoldNow} from '../src/dashboard/cost-hold-view.ts';
import {plannerAsks} from './planning-asks.ts';
import {runAgainTicket} from '../src/work/intake-workflow.ts';
import {requestTitle} from '../src/superagent/superagent-start.ts';
import {exemptFixtureConsistency} from './suite-consistency.ts';
import {testModel} from '../src/install/test-model.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {createECDH,createHash,randomBytes,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import fs,{appendFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,truncateSync,utimesSync,writeFileSync} from 'node:fs';
import childProcess,{execFileSync,spawn,spawnSync} from 'node:child_process';
import {createServer,request as httpRequest} from 'node:http';
import {on,once} from 'node:events';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {QueryNotRegisteredError} from '@temporalio/client';
import {CostLedger,costLedgerFile,normalizedCostState} from '../src/checks/cost-budget.ts';
import {GitDelivery} from '../src/project/git.ts';
import {ciEvidenceText} from '../src/checks/remote-ci.ts';
import {FactoryStore,localLandingKey} from '../src/store.ts';
import {WorkerSupervisor} from '../src/runtime/worker-supervision.ts';
import {workerInstallation} from '../src/worker-ownership.ts';
import {lastWorkerExit as readLastWorkerExit,recordSupervisedWorkerExit,workerEvents,workerLogger} from '../src/runtime/worker-log.ts';
import {dashboardView,goalView,goalViewExpiry,needOf,outcomeView,shortTitle,verdictView,type DashboardView,type GoalFacts,type GoalView,type OutcomeFacts,type Repair,type TimedEvent} from '../src/dashboard/dashboard-model.ts';
import {DashboardData,providerWait,providerWaited,readPriority,repairEvidence,runNotFound,runStartedAt,ticketLink,ticketRelatedSteps,timedEvents} from '../src/dashboard/dashboard-data.ts';
import {readProjectTrackerQueue} from '../src/dashboard/dashboard-tracker.ts';
import {standstill} from '../tools/dashboard/superagent-view.js';
import {readDashboardProject} from '../src/dashboard/dashboard-project.ts';
import {projectSetupFiles,projectSetupFindings} from '../src/project/project-setup-findings.ts';
import {verificationPolicyHash} from '../src/checks/verification-policy.ts';
import {performAction} from '../src/dashboard/dashboard-actions.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../src/checks/invariant-verdict.ts';
import {changedRules} from '../src/contracts/changed-rules.ts';
import {buildSuperagentBrief} from '../src/superagent/superagent-brief.ts';
import {dashboardCredentials,dashboardNotificationsFile,dashboardRecordFile,dashboardRequestConfig,ownerKey,ownerLink} from '../src/platform/dashboard-auth.ts';
import {OwnerNotifications} from '../src/superagent/owner-notifications.ts';
import {autostartTemporalRetry,codeIdentity,ensureDashboard,ensureServingDashboard} from '../src/dashboard-launch.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {attachWorkerViews,finishedWorkerMessage} from '../src/agents/herdr-view.ts';
import {terminalEvents} from '../src/work/temporal-workflow-reports.ts';
import {codexLog} from '../src/dashboard/dashboard-activity.ts';
import {windowsLongPathWarning} from '../src/platform/windows-long-paths.ts';
import {plainLine,readableFinding,readableText} from '../src/platform/outcome-text.ts';
import {dashboardTickets,goalStatus,phaseOf,checkResults,liveRows,nowBoard,outcomeStatus,ownerCases,pipelineLanes,projectBlocks,projectTickets,requestLabel,staleness,stepDuration,ticketFindings,trackerLinks} from '../tools/dashboard/view.js';
import {contractCheckRecord,projectPage,projectStats} from '../tools/dashboard/project-view.js';
import {landTicket} from '../src/work/land-cli.ts';
import {openTickets,settleTicket} from '../src/work/tickets.ts';
import {fakeTrackerTools} from './fake-tracker.ts';
import {dashboardFixturePort,deliveredDetailFacts,fixtureStates,longRequestTitle,narrowingReply} from './dashboard-fixtures.ts';
import {dispatchedIssueLocation} from '../src/project/issues.ts';
import {routedAssignmentStatus} from '../src/work/temporal-assignment-status.ts';
import {watchObservation,type WatchCandidate} from '../src/superagent/watch-events.ts';
import {inspectWatchQueue,WatchQueue} from '../src/superagent/watch-queue.ts';
import {collectStalls} from '../src/dashboard/dashboard-stall-data.ts';
import {cliDouble,fixtureGit,limits} from './superagent-fixture.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {loadProject} from '../src/project/project.ts';
import type {TemporalReportSnapshot} from '../src/work/temporal-workflow-reports.ts';
import {NOW,at,ticket,event,outcome,goal,context,dependentRerunFixture} from './dashboard-facts.ts';

// Continued from dashboard.test.ts, which reached the per-file time limit (15 min on Windows CI).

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
  assert.equal(view.step,'Developer repairing (repair 1)');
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
  assert.equal(view.outcomes[0]?.asks,undefined);
  assert.doesNotMatch(view.next??'',/amend|cancel/i);
  const need=needOf(view);
  assert.equal(need?.kind,'crucible-fault');
  const [card]=ownerCases({...view,needs:[need!]});
  assert.equal(card?.rowStatus,'Crucible fault');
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
  // The Developer worked 28 minutes; its clock stands still while the provider's limit is used up.
  const developer=view.outcomes[0]!.pipeline.find(step=>step.name==='Developer')!;
  assert.deepEqual([stepDuration(developer,NOW),stepDuration(developer,NOW+3_600_000)],['28 min','28 min']);
});

test('In stage and the ticket page count from the start of the stage, also when the workflow stamped no time',()=>{
  const seen=(events:TimedEvent[],step:string)=>goalView(goal({outcomes:[outcome({events,status:{state:'running',step,waitingOn:'agent'}})]}),NOW);
  const row=(view:ReturnType<typeof goalView>)=>{const shown=dashboardView([view],context);
    return nowBoard(shown,projectBlocks(shown,NOW),new Map(),NOW).find(section=>section.id==='running')!.rows[0]!;};
  const developed=[event('Working',20),event('Submitted',5,'a/developer',{candidate:'a'})];
  const repairing=seen([...developed,event('Verifying',4,'a/verifier'),event('Rejected',2,'a/verifier'),event('Working',1,'a/developer-repair-1')],'Developer repairing (round 1)');
  assert.equal(row(repairing).since,event('x',1).at,'not the start of the goal');
  // Two Verifiers side by side are one review.
  const reviewing=seen([...developed,event('Verifying',4,'a/verifier'),event('Verifying',3,'a/verifier-pass-2')],'Verifier reviewing');
  const step=pipelineLanes(reviewing.outcomes[0]!).flatMap(lane=>lane.steps).find(item=>item.current)!;
  assert.deepEqual([row(reviewing).since,step.name,step.at],[event('x',4).at,'Verifier',event('x',4).at]);
  // Nothing says when the stage began: the row shows no time instead of the goal's age.
  assert.equal(row(seen([{stage:'Working',directory:'a/developer'}],'Developer working')).since,undefined);
});

test('the planning clock leaves out the time the planner waited for the owner',()=>{
  const turns=[{at:event('x',30).at,end:event('x',29.5).at},{at:event('x',10).at,end:event('x',9.5).at}];
  const planning=(extra:Partial<GoalFacts>)=>goalView(goal({turns,...extra}),NOW).pipeline.find(step=>step.name==='Planning')!;
  assert.equal(stepDuration(planning({}),NOW),'1 min');
  assert.equal(stepDuration(planning({admitted:false,outcomes:[],...plannerAsks('Which format?')}),NOW),'1 min');
  assert.equal(stepDuration(planning({admitted:false,outcomes:[],pending:true,turns:[turns[0]!,{at:turns[1]!.at}]}),NOW),'10 min 30 s');
});

test('a planning question that stands behind a finding is part of the headline',()=>{
  const {summary,asksOnly}=needOf(goalView(goal({admitted:false,outcomes:[],
    ...plannerAsks('1. Returning `0` contradicts the project rule. The rule wants an error. Which do you want? (a) The error. (b) Zero. I recommend (a).')}),NOW))!;
  assert.equal(asksOnly,true,'the page need not show both');
  assert.equal(summary,'The Orchestrator asks: Returning 0 contradicts the project rule. Which do you want?');
});

test('a ticket without a connection to its provider waits and says when it tries again (#1109)',()=>{
  const resumeAt = new Date(NOW+4*60_000).toISOString();
  const view = goalView(goal({outcomes:[outcome({events:[event('Working',30),
    event('Waiting',2,'a/developer',{detail:'Claude cannot be reached: API Error: Connection refused (ECONNREFUSED).',resumeAt,offline:true,cli:'claude'})]})]}),NOW);
  assert.equal(view.state,'waiting');
  assert.match(view.step,/^Waiting for Claude, next try \d\d:\d\d$/);
  assert.deepEqual(view.outcomes[0]!.wait,{on:'connection',cli:'claude',service:undefined,since:at(2),resumeAt});
  assert.equal(view.needsYou,false,'it goes on by itself');
  assert.match(view.next!,/Nothing to do/);
  // Nothing else runs, so this is what stops the work (portal fault 400), also with a ticket that waits for this one.
  const queued=goalView(goal({outcomes:[outcome({events:[event('Working',30),event('Waiting',2,'a/developer',{detail:'Claude cannot be reached',resumeAt,offline:true,cli:'claude'})]}),
    outcome({key:'later',dependencies:['source'],events:[]})]}),NOW);
  for(const waiting of [view,queued])assert.equal(standstill(dashboardView([waiting],context),{now:NOW})?.title,'Claude can’t be reached');
});

test('the wait that a worker recorded reaches the dashboard until it ends (#1109)',t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-wait-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const write=(name:string,value:object)=>writeFileSync(join(directory,name),JSON.stringify(value));
  const since='2026-12-23T06:33:00.000Z',resumeAt='2026-12-23T06:34:00.000Z';
  assert.equal(providerWait(directory),undefined);
  write('provider-wait.json',{provider:'codex',reason:'unexpected status 503',offline:true,since,resumeAt,attempt:1});
  assert.deepEqual(providerWait(directory),{stage:'Waiting',directory,at:since,detail:'Codex cannot be reached: unexpected status 503',cli:'codex',offline:true,resumeAt});
  write('provider-wait.json',{provider:'copilot',reason:'503',offline:true,attempt:1});
  assert.equal(providerWait(directory)?.detail,'Copilot cannot be reached: 503');
  write('provider-wait-ended.json',{attempt:1});
  assert.equal(providerWait(directory),undefined);
  // A lost connection lasts until the service answers: a next try that runs has no next time, and is no work that goes on.
  write('provider-wait.json',{provider:'codex',reason:'503',offline:true,untilAnswered:true,since,resumeAt,attempt:1});
  assert.deepEqual(providerWait(directory),{stage:'Waiting',directory,at:since,detail:'Codex cannot be reached: 503',cli:'codex',offline:true});
  write('provider-answered.json',{attempt:1});
  assert.equal(providerWait(directory),undefined);
  write('provider-wait.json',{provider:'claude',reason:'limit',since:'2026-01-01T09:00:00.000Z',attempt:1});
  write('provider-wait-ended.json',{attempt:1,at:'2026-01-01T09:20:00.000Z'});
  assert.equal(providerWaited(directory),20*60_000,'a wait that is over is no working time');
  // Every earlier wait counts, also while the next one goes on.
  write('provider-wait-ended.json',{attempt:1,at:'2026-01-01T09:20:00.000Z',waitedMs:50*60_000});
  assert.equal(providerWaited(directory),50*60_000);
  write('provider-wait.json',{provider:'claude',reason:'limit',since:'2026-01-01T09:30:00.000Z',attempt:2});
  assert.equal(providerWaited(directory),50*60_000);
  write('provider-wait.json',{provider:'claude',reason:'signed out',signedOut:true,since:'2026-01-01T09:00:00.000Z',attempt:2});
  assert.equal(providerWaited(directory),undefined,'the same wait goes on and counts from its own start');
  write('provider-wait-ended.json',{attempt:1});
  assert.equal(outcomeView(outcome({events:[event('Working',30,'a/developer',{waited:20*60_000}),event('Submitted',8)]}),{status:'RUNNING',target:'main'},new Map(),new Set())
    .pipeline.find(step=>step.name==='Developer')?.idle,20*60_000);
  write('provider-wait.json',{provider:'claude',reason:"You've hit your limit",attempt:2});
  assert.deepEqual(providerWait(directory),{stage:'Waiting',directory,detail:"Claude usage limit: You've hit your limit",cli:'claude'});
});

test('a missing sign-in is asked for once, on the request that waits longest, and stays until the provider answers',t=>{
  const waiting=(id:string,minutes:number)=>goalView(goal({id,outcomes:[outcome({events:[event('Working',30),
    event('Waiting',minutes,'a/developer',{detail:'Claude is signed out: Not logged in',offline:undefined,signedOut:'claude'})]})]}),NOW);
  const later=waiting('later',2),longest=waiting('longest',9);
  assert.equal(longest.step,'Waiting for the Claude sign-in');
  assert.match(longest.next!,/claude auth login\. It then goes on by itself\.$/);
  const planning=goalView(goal({id:'planning',admitted:false,pending:true,outcomes:[],tickets:[],turns:[{at:at(5)}],
    plannerWait:{stage:'Waiting',directory:'',at:at(1),detail:'Claude is signed out: Not logged in',signedOut:'claude'}}),NOW);
  assert.deepEqual([planning.state,planning.step,planning.needsYou],['waiting','Waiting for the Claude sign-in',false]);
  const view=dashboardView([later,longest,planning],context);
  assert.deepEqual(view.needsYou.map(item=>item.id),['longest']);
  assert.equal(view.needsYou[0]!.need?.summary,'Claude is signed out. Sign in on the computer that runs Crucible, with this command: claude auth login. '+
    '3 requests wait for it and go on by themselves within about 5 minutes afterwards. No answer needed: sign in, and nothing is lost.');
  assert.deepEqual(dashboardTickets(view).filter(item=>item.goal.id!=='planning').map(item=>[item.goal.id,item.bucket]).sort(),[['later','running'],['longest','running']],'like every external wait, its ticket still counts as at work');
  const events=(goals:GoalView[])=>watchObservation(dashboardView(goals,context)).candidates.map(item=>[item.key,item.event.kind]);
  assert.deepEqual(events([waiting('later',2),waiting('longest',9)]),[['sign-in:claude','needs-owner']]);
  // The words that stop a request that started by itself stand there only while it works: under a wait or a question they read like the wanted answer (portal fault 213).
  const planningNote=(events:ReturnType<typeof event>[])=>goalView(goal({id:'own',selfStarted:true,outcomes:[outcome({events})]}),NOW).pipeline[0]!.note!;
  assert.match(planningNote([event('Working',2)]),/no question was open\. To stop it, say in the superagent chat: cancel "/);
  for(const events of [[event('Working',30),event('Waiting',9,'a/developer',{detail:'Claude is signed out: Not logged in',offline:undefined,signedOut:'claude' as const})],[]])
    assert.match(planningNote(events),/Started by itself:.*no question was open\.$/);
  assert.deepEqual(events([waiting('later',2)]),[['sign-in:claude','needs-owner']],'the chat hears it once, whichever request carries it');

  const directory=mkdtempSync(join(tmpdir(),'hf-sign-in-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const write=(name:string,value:object)=>writeFileSync(join(directory,name),JSON.stringify(value));
  write('provider-wait.json',{provider:'copilot',reason:'401',signedOut:true,attempt:2});write('provider-wait-ended.json',{attempt:2});
  assert.deepEqual(providerWait(directory),{stage:'Waiting',directory,detail:'Copilot is signed out: 401',cli:'copilot',signedOut:'copilot'},'a new try does not hide it');
  write('provider-answered.json',{attempt:2});
  assert.equal(providerWait(directory),undefined);
});

test('Claude Code that keeps trying to reach Claude is shown as waiting, not as working',t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-retry-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const write=(value:object)=>writeFileSync(join(directory,'provider-retry.json'),JSON.stringify(value));
  write({since:at(2)});
  const wait=providerWait(directory)!;
  assert.deepEqual([wait.offline,wait.at],[true,at(2)]);
  const view=goalView(goal({outcomes:[outcome({events:[event('Working',30),wait]})]}),NOW);
  assert.equal(view.step,'Waiting for Claude');assert.equal(view.needsYou,false);
  write({ended:true});
  assert.equal(providerWait(directory),undefined);
});

test('an Orchestrator that waits for a free place says so, whatever it did before (portal fault 406)',()=>{
  for(const started of [{plannerWaits:true as const},{planningTail:{role:'Orchestrator',text:'Inspecting files',at:at(9)}}]){
    const view=goalView(goal({admitted:false,pending:true,outcomes:[],tickets:[],turns:[{at:at(5)}],...started,plannerSlot:{reason:'no free place',since:at(4)}}),NOW);
    assert.deepEqual([view.state,view.step,view.needsYou],['waiting','Waiting for a free place on this machine',false]);
  }
});

for(const [label,url] of [['#1','https://github.com/o/r/issues/1'],['AB#1','https://dev.azure.com/o/p/_workitems/edit/1']] as const)
  test(`a delivered ticket that waits for its pull request is not open again (${label})`,()=>{
    const shown=(inReview:boolean,pull=inReview)=>{
      const view=goalView(goal({status:'COMPLETED',closedAt:at(2),aggregatePassed:true,...(pull?{pullRequest:{state:'open' as const}}:{}),outcomes:[outcome({receipt:{status:'Delivered'},deliveryMatch:'exact',
        events:[event('Delivered',3)],ticket:{label,url,title:'One',identity:url,...(inReview?{inReview:pull?'pull-request' as const:'push' as const}:{})}})]}),NOW);
      const queue={issues:[{identity:url,label,url,title:'One',dependencies:[],priority:[0,'1','1'] as [number,string,string]}]};
      return [view.outcomes[0]!.headline!.includes(`${label} stays open${pull?', in review, until the pull request is merged':' until the work is in origin/main'}.`),
        projectTickets(dashboardView([view],context),view.project,queue).tickets[0]?.outcome.phase==='open'];
    };
    assert.deepEqual([shown(true),shown(true,false),shown(false)],[[true,false],[true,false],[false,true]]);
  });

test('a request waits for a tracker that is away and asks for nothing',()=>{
  const view=goalView(goal({admitted:false,pending:true,outcomes:[],tickets:[],turns:[{at:at(5)}],
    plannerWait:{stage:'Waiting',directory:'',at:at(1),offline:true,service:'GitHub',detail:"GitHub can't be reached."}}),NOW);
  assert.deepEqual([view.state,view.step,view.needsYou],['waiting','Waiting for GitHub',false]);
  assert.deepEqual(dashboardView([view],context).needsYou,[]);
  // `crucible status` reads the same troubles from the page's view (portal fault 95).
  const closing=goalView(goal({id:'done',status:'COMPLETED',closedAt:at(2),aggregatePassed:true,outcomes:[outcome({
    receipt:{status:'Delivered'},deliveryMatch:'exact',events:[event('Delivered',3)],
    ticket:{label:'AB#1',url:'https://dev.azure.com/o/p/_workitems/edit/1',title:'One'},
    trackerCloseFailure:{at:at(1),reason:'az boards work-item show failed: ProxyError'}})]}),NOW);
  assert.deepEqual(troublesOf(dashboardView([view,closing],context)).map(item=>item.text).sort(),
    ["Azure DevOps can't be reached. Crucible keeps trying.","GitHub can't be reached. Crucible keeps trying."]);
  // The troubles are found by the page's words, so each pair of hosts and the provider go through the code that writes them.
  const away=(service:string,url:string,command:string)=>[
    goalView(goal({admitted:false,pending:true,outcomes:[],tickets:[],turns:[{at:at(5)}],
      plannerWait:{stage:'Waiting',directory:'',at:at(1),offline:true,service,detail:service+" can't be reached."}}),NOW),
    goalView(goal({id:'done',status:'COMPLETED',closedAt:at(2),aggregatePassed:true,outcomes:[outcome({receipt:{status:'Delivered'},
      deliveryMatch:'exact',events:[event('Delivered',3)],ticket:{label:'1',url,title:'One'},
      trackerCloseFailure:{at:at(1),reason:command+' failed: ProxyError'}})]}),NOW)];
  for(const [service,url,command] of [['GitHub','https://github.com/o/r/issues/1','gh issue close'],
    ['Azure DevOps','https://dev.azure.com/o/p/_workitems/edit/1','az boards work-item update']] as const)
    for(const item of away(service,url,command))assert.deepEqual(troublesOf(dashboardView([item],context)).map(trouble=>trouble.text),
      [service+" can't be reached. Crucible keeps trying."]);
  const offline=goalView(goal({outcomes:[outcome({events:[event('Working',30),
    event('Waiting',2,'a/developer',{detail:'Claude cannot be reached.',cli:'claude',offline:true})]})]}),NOW);
  assert.deepEqual(troublesOf(dashboardView([offline],context)).map(trouble=>trouble.text),
    ["Claude can't be reached. Work that needs it waits and goes on by itself."]);
});

test('the status troubles hold the lines the page adds to the view, each with the project it is about',()=>{
  const view=dashboardView([],context),stall={kind:'stalled',project:'shop',goal:'g',ticket:'#1',reason:'Stalled shop #1 · Working since 2026-12-26T08:00:00.000Z. No output.'};
  const found=troublesOf({...view,banners:['No Crucible worker is running for this state. To start it, run crucible run --intake 0f3a --state "/s".']},{
    stalls:[{event:stall as never}],lines:['Watcher queue unavailable. Oldest buffered observations were dropped.'],
    notices:[{text:'Superagent scout used owner authority for shop.',project:'shop'}],
    registrations:[{name:'scout',project:'shop',chat:{session:'c',failure:null,missed:[{event:'e1'}]}} as never]});
  assert.deepEqual(found.map(item=>[item.project,item.text.slice(0,40)]),[
    [undefined,'No Crucible worker is running for this s'],
    [undefined,'Watcher queue unavailable. Oldest buffer'],
    ['shop','Stalled shop #1 · Working since 08:00 UT'],
    ['shop','Superagent scout: 1 event never reached '],
    ['shop','Superagent scout used owner authority fo']]);
  assert.match(found[0]!.text,/crucible run --intake <intake-id> /,'the advice names no request of another project');
});

test('a superagent is told what holds its own ticket now, never what holds another one',()=>{
  const card=(outcome:string|undefined,summary:string)=>({kind:'cost-budget',id:summary,outcome,summary,attention:true,suggestions:[]});
  const view=(...needs:object[])=>({needs}) as unknown as GoalView;
  assert.equal(costHoldNow(view(card('a','For a.'),card('b','For b.')),'b')?.reason,'For b.');
  assert.equal(costHoldNow(view(card('a','For a.')),'b'),undefined,'its own card is gone');
  assert.equal(costHoldNow(view(card('a','For a.'),{...card('b','For b.'),answered:true}),'b'),undefined,'its own card is answered');
  assert.equal(costHoldNow(view(card('a','For a.')))?.reason,'For a.','a hold of the goal as a whole');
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
  const asked={...admitted,plan:[{...admitted.plan[0]!,acceptance:['One total','Two decimals','Deliver to main'],factoryObligations:[2],ticket:{title:'Export',body:'Write a report.'}}]} as unknown as typeof admitted;
  assert.deepEqual(goalView(await data.goalFacts(store,asked,'testbed'),NOW).outcomes[0]!.demand,{criteria:2,acceptance:21,ticketText:15},'what the plan asks for, without the line that Crucible added');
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
        [[priorFailure,hold,resubmitted,retry],'CI starting'],
        [[retry],'CI starting'],
        [[{...retry,directory:join(directory,'invocation-'+'d'.repeat(64))}],'CI starting'],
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
    assert.equal((await live([exported])).note,'CI starting');
    const queued={identity:exportIdentity,candidate,base,name:check.name,url,state:'queued',at:at(2)};
    const lockWait='waiting for the export lock (held by #30, since 2026-01-15T11:00:00.000Z)';
    writeFileSync(progressPath,JSON.stringify({...queued,url:undefined,state:undefined,lockWait}));
    assert.deepEqual([(await live([exported])).note,(await live([exported])).runUrl],[lockWait,undefined]);
    for (const mismatch of [{identity:secondIdentity},{candidate:originalBase},{base:originalBase},{name:secondCheck.name},
      {url:'https://example.test/actions/runs/43'}]) {
      writeFileSync(progressPath,JSON.stringify({...queued,...mismatch}));
      assert.equal((await live([exported])).note,'CI starting');
    }
    writeFileSync(progressPath,JSON.stringify(queued));
    const waiting=await live([exported]);
    assert.deepEqual([waiting.note,waiting.marker,waiting.runUrl],['Queued on GitHub','waiting',url]);
    const azureUrl='https://dev.azure.com/acme/My%20shop/_build/results?buildId=43';
    writeFileSync(progressPath,JSON.stringify({...queued,url:azureUrl,state:undefined,github:{status:'queued'}}));
    const azure=await live([exported]);
    assert.deepEqual([azure.note,azure.marker,azure.runUrl],['Queued on Azure Pipelines','waiting',azureUrl]);
    // The file is written before the workflow shows the wait, and a build that still waits keeps its first time (portal fault 430).
    const shown=new Date(Date.parse(at(2))+17).toISOString();
    writeFileSync(progressPath,JSON.stringify({...queued,url:azureUrl,state:undefined,github:{status:'queued',noMachine:'build-pool'}}));
    const offline=await live([exported,{...exported,at:shown,detail:'The configured pipeline is waiting for a runner.'}]);
    assert.deepEqual([offline.note,offline.noMachine],['Queued on Azure Pipelines','build-pool']);
    assert.equal((await live([{...exported,at:shown,invocation:secondIdentity}])).noMachine,undefined,'a file of another wait does not show');
    writeFileSync(progressPath,JSON.stringify({...queued,state:'running',at:at(1)}));
    const running=await live([exported]);
    assert.deepEqual([running.note,running.marker,running.runUrl,running.at],['CI running','running',url,at(1)]);
    for (const [status,conclusion,note,marker] of [
      ['waiting',undefined,'Queued on GitHub','waiting'],
      ['requested',undefined,'CI starting','waiting'],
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
      assert.equal((await live([exported])).marker,previous===queued?'waiting':'running');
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
  assert.equal(hold.asks?.kind,'recheck');
  assert.match(hold.next??'',/deliver again/i);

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
  const question='What must be true when “Use JSON” is done?';
  const held=(lastError?:string,...answers:string[])=>goalView(goal({admitted:false,outcomes:[],tickets:[],...plannerAsks(question,{caseHold:{key:'k',question},lastError,
    messages:[{role:'assistant',content:question,ownerPending:true},...answers.map(content=>({role:'user' as const,content}))]})}),NOW);
  assert.equal(held().reason,undefined);
  const failed=held('The intake role did not complete successfully','JSON');
  assert.deepEqual([failed.state,failed.needsYou,failed.question,failed.planningQuestion?.cause.kind],['question',true,question,'acceptance']);
  // A turn can fail between two looks: the failed answer alone makes the next event, on the same hold.
  const notice=(...given:Parameters<typeof held>)=>watchObservation(dashboardView([held(...given)],context)).candidates.find(item=>item.holdType==='planning')!;
  const [asked,again,third]=[notice(),notice('It failed.','JSON'),notice('It failed.','JSON','JSON')];
  assert.equal(new Set([asked!.key,again!.key,third!.key]).size,3);
  assert.ok(asked!.hold);
  assert.deepEqual([again!.hold,third!.hold],[asked!.hold,asked!.hold]);
  assert.match(needOf(failed)!.summary,/^The planning turn after the last answer failed, so the question is still open\. The intake role did not complete successfully\. The Orchestrator asks: What must be true when/);
  // The brief reads the reason, so it carries the whole error; the card keeps the first sentence (#1199).
  const long=held('The CLI is signed out. Run claude auth login in a terminal. Then answer again.','JSON');
  assert.match(long.reason!,/signed out\. Run claude auth login in a terminal\. Then answer again\.$/);
  assert.match(needOf(long)!.summary,/still open\. The CLI is signed out\. The Orchestrator asks: /);
  const refused=held('Planning failed after 3 refusals.\n1. security needs {signals:[]}\n2. The same\n3. The same','JSON');
  assert.match(needOf(refused)!.summary,/still open\. The planner's own answer was incomplete three times\. The Orchestrator asks: /);
});

test('a question that starts with a number keeps its first sentence on the card (#1197)',()=>{
  const asks=(lastReply:string)=>needOf(goalView(goal({admitted:false,outcomes:[],tickets:[],...plannerAsks(lastReply)}),NOW))!.summary;
  assert.equal(asks('1. Confirm the architecture draft below. Then start.'),'The Orchestrator asks: Confirm the architecture draft below.');
  assert.equal(asks('1. Confirm the architecture draft below'),'The Orchestrator asks: Confirm the architecture draft below.');
  assert.equal(asks('1. Confirm the draft below\n2. Choose a format'),'The Orchestrator asks: 1. Confirm the draft below.');
  assert.equal(asks('1. Upgrade Node to 22. Use the LTS build.'),'The Orchestrator asks: Upgrade Node to 22.');
  assert.equal(asks('Which format? CSV or JSON.'),'The Orchestrator asks: Which format?');
  // A path keeps its first letter: on Linux the other name is another file (rehearsal fault 218).
  assert.equal(asks('test/cart.test.mjs:5 asserts total(...)'),'The Orchestrator asks: test/cart.test.mjs:5 asserts total(...).');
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
  const start = event('Waiting for CI',5,'a/ci',{ci:{...ci,state:'queued'}});
  const running = event('Waiting for CI',4,'a/ci',{ci:{...ci,state:'running'}});
  const passed = event('CI passed',3,'a/ci',{ci:{...ci,conclusion:'success'}});
  const second = event('CI passed',2,'a/ci-2',{ci:{...other,conclusion:'success'}});
  const merged = event('Delivered',1);
  const failedLocal = event('CheckFailed',6,'a/local',{check:{name:'Lint',phase:'integration',position:1,total:1}});
  for(const detail of ['Waiting for the configured CI remote.','Waiting for the public CI export and matching push run.']) await t.test(detail,()=>{
    const view=goalView(goal({...configured,outcomes:[outcome({events:[{...start,detail,ci:{name:ci.name,state:'starting'}}]})]}),NOW);
    const step=view.outcomes[0]?.pipeline.find(step=>step.id==='ci-0');
    assert.deepEqual([step?.note,step?.runUrl],['CI starting',undefined]);
  });
  for (const [events,status,marker,isDelivered] of [
    [[start],'Queued on GitHub','waiting',false],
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
    assert.equal(phaseOf(item)==='delivered',isDelivered);
    const view = dashboardView([finished],context);
    assert.equal(dashboardTickets(view)[0]?.bucket==='delivered',isDelivered);
    assert.equal(projectTickets(view,'p').tickets[0]?.outcome.phase==='delivered',isDelivered);
  }
  await t.test('a refused push asks, a passing cause waits, and a push without a build says since when',()=>{
    const wait=(detail:string,minutes:number,state?:'starting'|'pushed')=>event('Waiting for CI',minutes,'a/ci-1',{ci:{name:ci.name,...(state?{state}:{})},detail});
    const seen=(...events:TimedEvent[])=>goalView(goal({...configured,outcomes:[outcome({ticket:ticket('32'),events:[event('Working',9,'a/developer',{end:at(9)}),event('Submitted',8),wait('Waiting for the configured CI remote.',8,'starting'),...events]})]}),NOW);
    const clocked=(minutes:number)=>new Date(at(minutes)).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
    const refusal='the account that Crucible pushes with may not write to acme/widgets. Give that account the right to write there. GitHub said: denied.';
    for(const service of ['GitHub','Azure DevOps']){
      const refused=seen(wait(`${service} refuses the push: ${refusal}`,7)),item=refused.outcomes[0]!;
      assert.deepEqual([refused.needsYou,item.state,item.step],[true,'waiting',service+' refuses the push']);
      const shown=dashboardView([refused],context),need=shown.needsYou[0]!.outcomes[0]!.need!;
      assert.ok(need.summary.startsWith(service+' refuses the push: '),need.summary);
      assert.match(need.summary,/: the account that Crucible pushes with may not write to acme\/widgets\. Give that account the right to write there\..* Crucible tries again by itself/);
      assert.deepEqual(nowBoard(shown,projectBlocks(shown,NOW),new Map(),NOW).slice(0,2).map(section=>[section.id,section.count]),[['needs',1],['running',0]]);
      assert.deepEqual(pipelineLanes(item).flatMap(lane=>lane.steps).filter(step=>step.current).map(step=>[step.id,step.marker]),[['ci-0','waiting']]);
      const away=seen(wait(`Can't push to ${service}, because it can't be reached.`,6),wait('CI publication could not be confirmed.',5));
      assert.deepEqual([away.needsYou,away.outcomes[0]!.step],[false,`Can't push to ${service} since ${clocked(6)}, trying again`]);
    }
    // The step's own words mark the hosted build's own marker, not a second one beside it.
    for(const step of ['Waiting for CI','CI passed'])assert.deepEqual(pipelineLanes({state:'waiting',step,since:at(3),pipeline:[{id:'work',name:'Developer',state:'done'},{id:'ci-0',name:ci.name,state:'waiting'},{name:'Merged',state:'todo'}]})
      .flatMap(lane=>lane.steps).filter(item=>item.current).map(item=>item.id),['ci-0'],step);
    // Once the push works, nothing is left of the refusal.
    const pushed=seen(wait(`GitHub refuses the push: ${refusal}`,7),wait('Waiting for the matching push run.',3,'pushed'));
    assert.deepEqual([pushed.needsYou,pushed.outcomes[0]!.step,pushed.outcomes[0]!.since],[false,`Pushed at ${clocked(3)}, no build has started yet`,at(3)]);
    assert.match(pushed.outcomes[0]!.next!,/look at the build's trigger/);
    // An answer that says nothing about the push keeps its time.
    const missed=seen(wait('Waiting for the matching push run.',3,'pushed'),wait('GitHub Actions is unavailable. Waiting to read the same workflow run.',1));
    assert.deepEqual([missed.outcomes[0]!.step,missed.outcomes[0]!.since],[`Pushed at ${clocked(3)}, no build has started yet`,at(3)]);
    assert.match(missed.outcomes[0]!.next!,/GitHub Actions is unavailable/);
  });
  for(const [detail,service] of [
    ['Azure Pipelines did not complete the run. Waiting for the service or a new attempt of the same run.','Azure Pipelines'],
    ['Azure Pipelines had no agent for the run, or lost it. Waiting for the service or a new attempt of the same run.','Azure Pipelines'],
    ['GitHub Actions did not complete the run. Waiting for the service or a new attempt of the same run.','GitHub Actions'],
  ] as const)await t.test('a cancelled or lost run asks for a new start: '+detail,()=>{
    const url=service==='Azure Pipelines'?'https://dev.azure.com/acme/Shop/_build/results?buildId=43':ci.url,run={...ci,url};
    const at=(stage:TimedEvent,extra:Partial<TimedEvent>={})=>({...stage,ci:{...stage.ci,...run},...extra}) as TimedEvent, ended={...run,state:'ended' as const};
    const cancelled=event('Waiting for CI',2,'a/ci',{ci:ended,detail});
    const seen=(events:TimedEvent[],...others:OutcomeFacts[])=>goalView(goal({...configured,outcomes:[outcome({events}),...others]}),NOW);
    const need=(view:ReturnType<typeof goalView>)=>dashboardView([view],context).needsYou[0]?.outcomes[0]?.need;
    const held=seen([at(start),at(running),cancelled]),item=held.outcomes[0]!;
    assert.deepEqual([item.state,item.step],['waiting','CI stopped on '+service]);
    const steps=pipelineLanes(item).flatMap(lane=>lane.steps).filter(step=>step.current);
    assert.deepEqual(steps.map(step=>[step.id,step.marker,step.runUrl]),[['ci-0','waiting',url]]);
    const asked=need(held);
    const shown=dashboardView([held],context),board=nowBoard(shown,projectBlocks(shown,NOW),new Map(),NOW);
    assert.deepEqual(board.map(section=>[section.id,section.count]),[['needs',1],['running',0],['queued',0],['delivered',0]]);
    assert.match(asked!.summary,new RegExp('Open that run on '+service+' and run it again there'));
    // The service gave up a run that no machine took: running it again alone would fail the same way.
    const untaken=seen([at(start),at(running),{...cancelled,github:{status:'completed',conclusion:'failure',noMachineTook:{pool:'Shop machines'}}} as TimedEvent]).outcomes[0]!;
    assert.match(untaken.reason!,/^No build machine took it, so Azure DevOps gave up \(/);
    assert.match(untaken.next!,/^Start a build machine of the pool Shop machines, then run it again there \(/);
    // A poll without an answer changes nothing, and the need stays the same one.
    for(const missed of [service==='Azure Pipelines'?'Azure Pipelines is unavailable. Waiting to read the same run.':'GitHub Actions is unavailable. Waiting to read the same workflow run.',
      service==='Azure Pipelines'?"Azure Pipelines could not read the configured pipeline's run (HTTP 503).":'GitHub Actions could not read the configured workflow run (HTTP 502).','The CI service did not respond.'])
      for(const after of [[],[event('Waiting for CI',0,'a/ci',{ci:ended,detail})]])
        assert.equal(need(seen([at(start),at(running),cancelled,event('Waiting for CI',1,'a/ci',{ci:run,detail:missed}),...after]))?.id,asked!.id);
    // Another ticket that is being worked on does not hide it.
    const busy=seen([at(start),at(running),cancelled],outcome({key:'other',title:'Other',events:[event('Working',1,'b/developer')]}));
    assert.deepEqual([busy.state,busy.needsYou,need(busy)?.id],['running',true,asked!.id]);
    // A new attempt of the same run ends the wait by itself, and a second cancellation is a new need.
    const again=[at(start),at(running),cancelled,at(running,{at:event('x',1).at})];
    assert.deepEqual([seen(again).needsYou,seen(again).outcomes[0]?.step],[false,'CI running']);
    assert.notEqual(need(seen([...again,event('Waiting for CI',0,'a/ci',{ci:ended,detail})]))?.id,asked!.id);
    // A public export keeps one text for the whole wait: its own record says that the run ended.
    const exported=seen([event('Waiting for CI',2,'a/ci',{ci:ended,detail:'Waiting for the public CI export and matching push run.',
      github:{status:'completed',conclusion:'failure'}})]);
    assert.deepEqual([exported.needsYou,exported.outcomes[0]?.step],[true,'CI stopped on '+service]);
  });
  const retry=goalView(goal({...configured,outcomes:[outcome({events:[start,running,passed,second,
    event('Submitted',1,'a/developer',{candidate:'new candidate'}),event('Waiting for CI',0,'b/ci',{ci:{name:ci.name}})]})]}),NOW).outcomes[0]!;
  assert.deepEqual(retry.pipeline.filter(step=>step.id?.startsWith('ci-')).map(step=>[step.note,step.runUrl]),
    [['CI starting',undefined],['Not started',undefined]],'a new submission clears earlier CI outcomes and run links');
  const report=goalView(goal({status:'COMPLETED',outcomes:[outcome({receipt:{status:'Completed'},events:[event('Completed',1)]})]}),NOW);
  assert.deepEqual([report.state,report.step,report.result],['finished','Report ready','completed']);
  assert.equal(phaseOf(report.outcomes[0]!),'stopped');
  assert.equal(report.pipeline.find(step=>step.name==='Merged')?.state,'todo');
  const unconfirmed=goalView(goal({...configured,status:'COMPLETED',outcomes:[outcome({
    ticket:ticket('14','Export reports'),events:[passed,merged],receipt:{status:'Delivered'},
  })]}),NOW);
  assert.deepEqual([unconfirmed.state,unconfirmed.step,unconfirmed.result],['stopped','Delivery not confirmed','completed']);
  const unconfirmedView=dashboardView([unconfirmed],context);
  assert.notEqual(dashboardTickets(unconfirmedView)[0]?.bucket,'delivered');
  assert.notEqual(phaseOf(unconfirmed.outcomes[0]!),'delivered');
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

test('hosted CI waits visibly with a run link and an ended blocked goal sends one wake',()=>{
  const ci={name:'Windows build',url:'https://github.com/example/project/actions/runs/42'};
  const events=[event('Working',30),event('Submitted',20),event('Verifying',18,'a/verifier'),event('Verified',15,'a/verifier'),
    event('Waiting for CI',3,'a/ci',{ci:{...ci,state:'running'}}),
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

test('a hosted run that Crucible stopped waiting for says so instead of "CI running" (#1242)',()=>{
  const first='https://dev.azure.com/acme/shop/_build/results?buildId=1',second='https://dev.azure.com/acme/shop/_build/results?buildId=2';
  const slow={ci:{name:'Azure build',url:first,conclusion:'timed_out'},github:{status:'in_progress'}};
  const row=(...events:Parameters<typeof event>[])=>goalView(goal({outcomes:[outcome({events:[event('Working',30),...events.map(args=>event(...args))]})]}),NOW)
    .outcomes[0]?.pipeline.find(step=>step.id==='ci-0');
  assert.equal(row(['CI unavailable',10,'a/ci',slow])?.note,'took longer than allowed');
  assert.deepEqual(row(['CI unavailable',10,'a/ci',slow],['Waiting for CI',4,'a/ci-again',{ci:{name:'Azure build',url:second},github:{status:'in_progress'}}])
    ?.earlierCiRuns,[{url:first,note:'took longer than allowed'}]);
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
  assert.equal(retry.outcomes[0]?.step,'CI starting');
  assert.equal(retry.outcomes[0]?.reason,detail);
  const rows=(view:typeof retry)=>view.outcomes[0]?.pipeline.filter(step=>step.id==='ci-0');
  assert.equal(rows(retry)?.length,1);
  const starting=rows(retry)?.[0];
  assert.deepEqual([starting?.note,starting?.runUrl,starting?.earlierCiRuns],['CI starting',undefined,[{note:'failed',url:firstUrl}]]);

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
    const findings=held.outcomes[0]?.asks?.findings?.join('\n')??'';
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
  assert.match(dashboardView([running],{...context,health:{temporal:'up',worker:'down'}}).banners.join(),/No Crucible worker is running/);
  assert.deepEqual(dashboardView([],{...context,health:{temporal:'up',worker:'down'}}).banners,[]);
  const stale = goalView(goal({unavailable:true}),NOW);
  assert.equal(stale.stale,true);
});

test('a provider wait and an owner question carry independent attention flags',()=>{
  const provider = outcome({events:[event('Waiting',1,'a/developer',{detail:'Provider usage limit',resumeAt:at(-20)})]});
  const model = dashboardView([goalView(goal({outcomes:[provider],...plannerAsks('Which format?',{running:true})}),NOW)],context);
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
  assert.match(view.banners[0]!,/^No Crucible worker is running.*crucible run --intake g1/);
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
  const warning=()=>queue.superagents.snapshot(now+3).events.find(row=>row.event.reason==='The Crucible worker is down.');
  observe('down',-60_000);
  assert.equal(warning(),undefined,'a worker that is starting is no news yet');
  observe('down',1);
  assert.equal(warning()?.status,'pending');
  observe('up',2);
  assert.equal(warning()?.status,'handled');
  assert.equal(await queue.wait(name,{timeoutMs:0,actor:{name}}),undefined);
  assert.equal(queue.wakeEventsAfter(0).events.some(event=>event.reason==='The Crucible worker is down.'),false);
  observe('down',3);
  assert.equal(warning()?.status,'handled','the next stop waits its own minute');
  observe('down',60_003);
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
  const restart='The Crucible worker cannot restart.';
  observe('down',2,'Crucible worker restarts are failing. Fixture launch failed.');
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
  observe(-60_000,{temporal:'up',worker:'down'});
  observe(1,{temporal:'up',worker:'down'});
  const warning=()=>queue.superagents.snapshot(now+1).events.find(row=>row.event.reason==='The Crucible worker is down.');
  assert.equal(warning()?.status,'pending');
  store.claimRunner();
  assert.equal(observe(2,{temporal:'down',worker:'up'}).reconcile,false);
  queue.tickSuperagent(now+pickupMs+1);
  assert.equal(warning()?.status,'handled');
  assert.ok(!queue.wakeEventsAfter(0).events.some(event=>event.kind==='escalation'));
});

test('a worker warning recorded before an update, when Crucible called itself the Factory, still ends once the worker runs',async t=>{
  const {superagentDefaults}=await import('../src/superagent/superagent-queue.ts');
  const state=mkdtempSync(join(tmpdir(),'crucible-dashboard-old-warning-'));
  const store=new FactoryStore(join(state,'factory.sqlite')),queue=new WatchQueue(state,{autoOwnerWake:false}),now=Date.now();
  t.after(()=>{queue.close();store.close();rmSync(state,{recursive:true,force:true});});
  queue.installSuperagent({name:'lookout',tool:'codex',credential:'lookout',tokenHash:'fixture',...superagentDefaults},now);
  queue.observe({time:new Date(now+1).toISOString(),complete:true,active:[],uncertain:[],candidates:[{key:'banner:worker-down:old',
    event:{kind:'banner',project:null,goal:null,ticket:null,reason:'The Factory worker is down.',warningKey:'banner:worker-down:old'}}]});
  const warning=()=>queue.superagents.snapshot(now+2).events.find(row=>row.event.reason==='The Factory worker is down.');
  assert.equal(warning()?.status,'pending');
  store.claimRunner();
  queue.tickSuperagent(now+superagentDefaults.pickupMs+1);
  assert.equal(warning()?.status,'handled');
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
  supervisor.update=()=> 'Automatically restarting the Crucible worker.';
  const log=workerLogger(state);
  log('exit',{code:1,reason:'crash'});
  for(const reason of ['requested stop','activation']){
    log('exit',{code:0,reason});
    assert.deepEqual((await data.refresh(supervisor)).banners,[
      'No Crucible worker is running for this state. Automatically restarting the Crucible worker.'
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
  supervisor.update=()=> 'Automatically restarting the Crucible worker.';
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

test('a planning turn that never started asks for no worker, and says that it settles by itself (#1344)',()=>{
  const health={temporal:'up' as const,worker:'down' as const},turn={admitted:false,pending:true,outcomes:[]};
  const unissued=goalView(goal({...turn,id:'new',turnUnissued:true}),NOW),other=goalView(goal({id:'g2'}),NOW);
  assert.deepEqual([unissued.state,unissued.needsYou],['planning',false]);
  assert.match(unissued.next??'',/about 5 minutes, Crucible asks you here/);
  const alone=dashboardView([unissued],{...context,health});
  assert.deepEqual([alone.banners,alone.workerDown],[[],undefined]);
  assert.match(dashboardView([unissued,other],{...context,health}).banners.join(),/crucible run --intake g2 /);
  assert.match(dashboardView([goalView(goal({...turn,id:'issued'}),NOW)],{...context,health}).banners.join(),/crucible run --intake issued /);
});

test('the page knows a stored message whose planning turn nothing issued (#1344)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-unissued-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject({id:'p',repo:state,target:'main',checks:[]});
  const {id}=store.createIntake('p','Add a total');
  store.close();
  const data=new DashboardData(state,'http://localhost:8233/');
  data.observeTemporal=async()=>{};
  const view=await data.refresh(new WorkerSupervisor());
  assert.equal(view.running.find(item=>item.id===id)?.step,'Planning has not started yet');
  assert.doesNotMatch(view.banners.join(),/crucible run/);
});

test('a paused goal shows automatic worker recovery, its failure reason and the last exit',()=>{
  const paused = goalView(goal({paused:'user'}),NOW);
  const health = {temporal:'up' as const,worker:'down' as const,lastWorkerExit:'Last Crucible worker exit at 2026-12-01T05:31:00Z (code 1): crash'};
  const view = (workerRecovery:string)=>dashboardView([paused],{...context,health:{...health,workerRecovery}});
  const restarting=view('Automatically restarting the Crucible worker.').banners;
  assert.equal(restarting.length,1);
  const start={reason:'The Crucible worker was stopped on request.',command:'crucible run --intake g1 --state "S"'};
  assert.deepEqual(dashboardView([paused],{...context,health:{...health,workerStart:start,workerRecovery:`The Crucible worker was stopped on request. To start it, run ${start.command}.`}}).workerDown,
    start);
  assert.deepEqual(dashboardView([paused],{...context,health:{...health,worker:'up'}}).workerDown,undefined);
  assert.match(restarting[0]!,/Automatically restarting.*Last Crucible worker exit.*crash/);
  const failing=view('Crucible worker restarts are failing. Herdr refused launch.');
  assert.match(failing.banners[0]!,/restarts are failing.*Herdr refused launch/);
  assert.ok(watchObservation(failing).candidates.some(item=>item.key.startsWith('banner:worker-recovery:')));
  assert.match(view('Crucible worker was stopped on request. To start it, run crucible run --intake g1.').banners.join(),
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
      return 'Automatically restarting the Crucible worker.';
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
  data.goalFacts=async()=>goal({...plannerAsks('Which format?',{running:true}),turns:[{end:new Date().toISOString()}]});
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
  assert.deepEqual(results,['unreadable','missing','malformed','oversized'].map(kind=>[kind,kind==='missing'?0:1,true]),'no worker ever started here, so a missing log is no warning');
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
  data.goalFacts=async()=>goal({...plannerAsks('Which format?',{running:true}),turns:[{end:new Date().toISOString()}]});
  const supervisor=new WorkerSupervisor();
  let observed=0;
  supervisor.update=()=>{
    observed++;
    if(observed===2)throw Error('Supervision could not load its state');
    return 'Automatically restarting the Crucible worker.';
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
    project:()=>({repo:tmpdir()}),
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
      if(value?.state===${JSON.stringify(state)}&&Array.isArray(value.running))serializations++;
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
    await t.test('a page that names the pieces it has gets only the live part',async()=>{
      await command({offset:220_000});await poll();await command();
      type Piece={tag:string;value?:unknown};
      const pieces=async(have:string)=>{
        const response=await fetch('http://127.0.0.1:'+port+'/api/dashboard',{headers:{'X-Have':have},signal:AbortSignal.timeout(10_000)});
        return (await response.json() as {parts:{core:Piece;history:Piece;live:Record<string,unknown>}}).parts;
      };
      const all=await pieces(''),{history,superagent,...core}=(await poll()).snapshot;
      const {superagent:sent,...sentCore}=all.core.value as DashboardView;
      assert.deepEqual([sentCore,all.history.value,{...sent,...all.live}],[core,history,superagent],'the pieces make up the same snapshot');
      const names=all.core.tag+','+all.history.tag;
      await command();
      const quiet=await pieces(names);
      assert.deepEqual([quiet.core,quiet.history],[{tag:all.core.tag},{tag:all.history.tag}]);
      assert.ok(String(quiet.live.detectorHeartbeat)>=String(all.live.detectorHeartbeat));
      change('Another planning input');
      await command();
      const changed=await pieces(names);
      assert.notEqual(changed.core.tag,all.core.tag);assert.ok(changed.core.value);
      assert.deepEqual(changed.history,{tag:all.history.tag},'finished requests are not sent again');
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

test('what a request of one ticket does comes from its plan, not from how the request begins (portal fault 324)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-asked-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const project={id:'p',repo:state,target:'main',checks:[],configFile:join(state,'crucible.json')};
    const data=new DashboardData(state,'http://localhost:8233/');
    const asked=async(brief?:object)=>(await data.goalFacts(store,store.createIntake(project.id,'AB#464 is delivered. Work on it again: a missing quantity counts as 1.',
      {project,...(brief?{brief}:{})} as never),'Example project')).asked;
    const outcome='lineTotal(line) counts a missing quantity as 1. The rest stays.';
    assert.equal(await asked({outcome,acceptance:['It does'],dependencies:[]}),'lineTotal(line) counts a missing quantity as 1');
    assert.equal(await asked({outcome,acceptance:['It does'],dependencies:[],ticket:{title:'Count a missing quantity as 1'}}),'Count a missing quantity as 1');
    assert.equal(await asked(),undefined);
  }finally{store.close();}
});

test('a new installation has no worker log yet, which is no warning (portal fault 422)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-worker-log-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  // Windows removes no folder with an open store in it.
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  const data=new DashboardData(state,'http://localhost:8233');
  data.observeTemporal=async()=>{};
  const banners=async()=>(await data.refresh()).banners.join('\n');
  assert.doesNotMatch(await banners(),/Worker log unavailable/);
  const release=store.claimRunner();
  try{assert.match(await banners(),/Worker log unavailable/,'a worker ran, so its log is missing');}
  finally{release();}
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
    assert.equal(view.step,'Developer repairing (repair 1)');
    // A first run that was interrupted and ran again is no repair, so the repair keeps its number and its findings (#1124).
    events.splice(1,0,{stage:'Working',sequence:1,revision:0,invocation:'dev-again',directory:developer+'-resume-1-0b2d'});
    const interrupted = goalView(await data.goalFacts(store,intake,'testbed'));
    assert.equal(interrupted.step,'Developer repairing (repair 1)');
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

test('a delivered ticket says that the target had changed meanwhile, from the retained output of the merge',()=>{
  const native=mkdtempSync(join(tmpdir(),'hf-target-conflict-'));
  try{
    const base='f0365791'+'a'.repeat(32),repair=join(native,'developer-repair-1'),merge=join(native,'developer','reconcile-1');
    mkdirSync(repair);mkdirSync(merge,{recursive:true});
    const conflict='Reconcile the candidate with the current target; the retained Git merge needs repair';
    writeFileSync(join(repair,'stdin.txt'),'x\nRepair evidence:\n'+JSON.stringify({verification:{base,status:'rejected',reconciliation:true,directory:merge,findings:[conflict]}}));
    writeFileSync(join(merge,'stdout.log'),'Auto-merging src/cart.mjs\nCONFLICT (content): Merge conflict in src/cart.mjs\nerror: could not apply\nCONFLICT (content): Merge conflict in src/cart.mjs\r\n'+
      'CONFLICT (modify/delete): old.mjs deleted in HEAD and modified in work.\n');
    const evidence=repairEvidence(repair)!;
    assert.deepEqual([evidence.cause,evidence.target],['Merge',{commit:base,files:['src/cart.mjs','old.mjs']}]);
    // An output from outside the ticket's own records is not read; the commit is still known.
    writeFileSync(join(repair,'stdin.txt'),'x\nRepair evidence:\n'+JSON.stringify({verification:{base,reconciliation:true,directory:tmpdir(),findings:[conflict]}}));
    assert.deepEqual(repairEvidence(repair)?.target,{commit:base,files:[]});
    const events=[event('Working',30),event('Merge conflict',20,'a/developer',{detail:conflict}),event('Working',19,'a/developer-repair-1'),event('Submitted',10,'a/developer-repair-1',{candidate:'c2'}),
      event('Verifying',9,'a/verifier-repair-1'),event('Verified',5,'a/verifier-repair-1',{candidate:'c2'})];
    const repairs=[{round:1,...evidence}];
    const delivered=goalView(goal({status:'COMPLETED',closedAt:at(1),outcomes:[outcome({key:'a',repairs,receipt:{status:'Delivered'},deliveryMatch:'exact',mergedCommit:'c2',
      events:[...events,event('Delivered',1,'a/developer-repair-1',{candidate:'c2'})]})]}),NOW).outcomes[0]!;
    assert.equal(delivered.headline,'Delivered to main after 1 repair round. main had changed meanwhile, and both changes touched the same place in src/cart.mjs, old.mjs (commit f036579).');
    // Findings lists what is still open: the conflict while the repair runs, nothing once it is delivered.
    const repairing=goalView(goal({outcomes:[outcome({key:'a',repairs,events:events.slice(0,3)})]}),NOW).outcomes[0]!;
    assert.match(ticketFindings(repairing).lines.join('\n'),/^main had changed while this ticket was being built\. Both sides had changed the same place in src\/cart\.mjs, old\.mjs \(commit f036579\)\. The Developer joins the two in the next round\./);
    assert.deepEqual(ticketFindings(delivered).lines,[]);
    // The first attempt reads the same while the ticket runs and afterwards.
    const running=goalView(goal({outcomes:[outcome({key:'a',repairs,events})]}),NOW).outcomes[0]!;
    const first=(item:typeof running)=>pipelineLanes(item).flatMap(lane=>lane.steps).find(step=>step.name==='Developer')!;
    assert.deepEqual([first(running).marker,first(running).note],['passed','merge conflict with the target']);
    assert.deepEqual([first(delivered).marker,first(delivered).note],['passed','merge conflict with the target']);
  }finally{rmSync(native,{recursive:true,force:true});}
});

test('a review without a verdict fails the review, not the checks that passed',()=>{
  const reason='Independent verifier did not complete successfully',check={phase:'candidate' as const,tier:'fast' as const,name:'test',position:1,total:1};
  const item=goalView(goal({status:'COMPLETED',closedAt:at(1),outcomes:[outcome({key:'a',receipt:{status:'Blocked',reason},stop:{status:'unavailable',findings:[reason]},
    events:[event('Working',30),event('Submitted',20,'a/developer',{candidate:'c1'}),event('CheckPassed',15,'a/check',{check}),
      event('Verifying',14,'a/verifier'),event('Unavailable',10,'a/verifier')]})]}),NOW).outcomes[0]!;
  const step=(name:string)=>item.pipeline.find(entry=>entry.name===name)!;
  assert.deepEqual([step('Checks').state,step('Checks').note,step('Checks').findings],['done','1 check passed',undefined]);
  assert.deepEqual([step('Verifier').state,step('Verifier').note],['failed','gave no verdict, so the work is neither approved nor rejected']);
  assert.equal(item.headline,'Blocked: The Verifier stopped before it gave a verdict, so the work is neither approved nor rejected.');
});

test('a cancelled or lost CI run is named with its address',()=>{
  for(const [service,url] of [['Azure Pipelines','https://dev.azure.com/acme/Shop/_build/results?buildId=43'],['GitHub Actions','https://github.com/acme/widgets/actions/runs/43']] as const){
    const item=goalView(goal({outcomes:[outcome({events:[event('Waiting for CI',2,'a/ci',{ci:{name:'full',url,state:'ended'},detail:service+' did not complete the run. Waiting for the service or a new attempt of the same run.'})]})],ciChecks:['full']}),NOW);
    assert.equal(item.outcomes[0]!.reason,`The run on ${service} was cancelled or lost before it had a result (${url}).`);
    assert.ok(needOf(item)!.summary.includes(url+'). Open that run on '+service));
  }
});

test('the ways out of a broken rule fit its finding, and findings read without inner words',()=>{
  const decide=(findings?:string[],reason='The request breaks the rule PRICE-001.')=>needOf(goalView(goal({outcomes:[outcome({ticket:ticket('6'),needs:{kind:'decision',reason,...(findings?{findings}:{})},
    events:[event('Working',10),event('NeedsOwner',1)]})]}),NOW))!.suggestions[0]!.why;
  assert.equal(decide(['Change PRICE-001, or put the function outside src/price.mjs.']),'Say in your own words which way to go, for example change the ticket or the rule it breaks, or cancel the ticket.');
  assert.equal(decide(),decide(['Change PRICE-001.']),'a broken rule is no missing proof, also without findings');
  assert.equal(decide(undefined,'The review needs evidence that no candidate change can produce.'),'Say in your own words which other proof is enough, for example a different test, or cancel the ticket.');
  assert.equal(readableFinding('Assignment admission is unresolved: Requirements waiting needs at least two different passages in conflicts, each quoted exactly from the outcome, a criterion of the brief or, for one side, a recorded invariant: '+
    'a whole one, or two or more words of it. The reported contradiction: Prices stay in one file. It can go on when: the rule changes.'),
    "Crucible could not use the Developer's report. It says that the request contradicts itself, but does not quote both sides. The reported contradiction: Prices stay in one file. It can go on when: the rule changes.");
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
    assert.match(alone.running[0]?.next??'',/^Nothing to do; Crucible resumes it automatically/);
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
  const settled = goal({admitted:false,status:undefined,tickets:[],outcomes:[],starting:true,
    ...plannerAsks('Settled.',{ready:true}),turns:[{at:at(3),end:at(1)}]});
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
  assert.equal(needOf(goalView(goal({admitted:false,status:undefined,tickets:[],outcomes:[],turns:[{at:at(3),end:at(1)}],
    ...plannerAsks('Q1 - Format: CSV? ➡️ Yes.\nQ2 - Months: scale? ➡️ Yes.')}),NOW))?.suggestions[0]?.label,'Accept all');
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
  assert.equal(overruled.summary,'Rejected by Crucible: architecture invariant 1 violated');
  assert.deepEqual(overruled.points,['Architecture invariant 1 violated: report.js parseFloat']);
  assert.equal(verdictView({...raw,invariants:[{index:1,status:'changed'}]},true)!.summary,'Rejected by Crucible: architecture invariant 1 changed without a recorded decision change');
  assert.equal(verdictView({...raw,invariants:[]},true)!.summary,'Rejected by Crucible: the verdict did not account for every architecture invariant');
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
  assert.equal(overruled.summary,'Rejected by Crucible: architecture invariant 2 violated');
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
  assert.match(shown,/1 out of scope for this ticket: 3 Reports read one snapshot\./);
  // A review since 1.6.0 names the changed files instead of the scope.
  const byFile=[supplied[0]!,{index:2,rule:supplied[1]!.rule,files:['src/ledger/book.ts']}];
  const named=render(verdictView(raw,false,byFile,input.replace(JSON.stringify(supplied),JSON.stringify(byFile)))!.invariants,undefined)!.text;
  assert.match(named,/Changed files it covers:\s+src\/ledger\/book\.ts/);
  assert.doesNotMatch(named,/Scope:/);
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
    {key:'beta',state:'queued',step:'Waiting to start: alpha goes first'},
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
  assert.equal(split.headline,'Blocked at #31 (no repairs left, Invariant 3). #33 and #34 did not start.');
  assert.deepEqual(split.outcomes.map(item=>[item.ticket?.label,item.state]),[['#30','delivered'],['#31','blocked'],['#32','delivered'],['#33','held'],['#34','held']]);
  const held = split.outcomes[4]!;
  assert.deepEqual(held.waitsFor,['#31'],'a ticket two steps away names the ticket that actually stopped');
  assert.equal(held.step,'Not started: waits for #31');
  assert.match(held.reason!,/^#31 was stopped \(no repairs left, Invariant 3\), so this ticket never started\. Nothing is wrong with it\.$/);
  assert.equal(states['split-blocked']!.needsYou.length,1,'dependents are not separate items that need the owner');
  const capped = states['repair-cap']!.needsYou[0]!.outcomes[0]!;
  assert.equal(capped.reviews!.length,6);
  assert.deepEqual(capped.repeated,{rule:'Invariant 3: Availability controls every decision',times:6});
  assert.deepEqual(capped.rules!.map(rule=>[rule.index,rule.title]),[[3,'Availability controls every decision']]);
  assert.match(capped.headline!,/^Blocked after 5 repair rounds: all 6 reviews found the same rule broken, Invariant 3 \(Availability controls every decision\)\. Last finding: registry_capture/);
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
  // The target already had the work: nothing was merged, whatever the workflow calls the end of the ticket.
  for(const extra of [{unchanged:true as const,events:[event('Working',10),event('Delivered',5)]},
    {events:[event('Working',10),event('Delivered',5,'a/developer',{candidate:'c'.repeat(40),base:'c'.repeat(40)})]}]){
    const same = goalView(goal({status:'COMPLETED',closedAt:at(1),outcomes:[outcome({receipt:{status:'Delivered'},deliveryMatch:'exact',...extra})]}),NOW);
    assert.equal(same.headline,'Already satisfied on main. Nothing had to change.');
    assert.equal(same.step,'Already satisfied');
    assert.ok(!same.outcomes[0]!.pipeline.some(step=>step.name==='Merged'));
  }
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
  assert.equal(ticketView.state,'waiting');assert.equal(ticketView.asks?.kind,'recheck');
  assert.equal(ticketView.phase,'needs-owner','the graph says the ticket waits for you, not outside Crucible');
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
    const ask = list.findIndex(item=>/^Ask (?:the Orchestrator|about it)$/.test(item.label));
    assert.ok(ask<0 || list.slice(ask+1).every(item=>item.rare),'a question about it comes after the alternatives');
    for (const item of list) assert.ok(item.label.split(' ').length<=3,'a short label: '+item.label);
    assert.doesNotMatch(need!.summary,/\*\*|`/);
  };
  // An Orchestrator question: its quick replies, then a free answer, the discard behind More.
  const asked = goalView(goal({admitted:false,status:undefined,tickets:[],outcomes:[],
    ...plannerAsks('Suggested route: **architecture**. Reply proceed, skip, or name another route.'),turns:[{at:at(6),end:at(5)}]}),NOW);
  const question = needOf(asked)!;shape(question);
  assert.equal(question.kind,'question');
  assert.equal(question.summary,'The Orchestrator asks: Suggested route: architecture.');
  assert.deepEqual(labels(question),['Proceed','Skip route','Answer','Discard']);
  assert.deepEqual(question.suggestions.slice(0,2).map(item=>[item.action,item.text]),[['reply','proceed'],['reply','skip']]);
  assert.equal(question.suggestions.at(-1)!.rare,true);
  const settled = needOf(goalView(goal({admitted:false,status:undefined,tickets:[],outcomes:[],revision:2,
    ...plannerAsks('Settled. Nothing starts until you say go.',{ready:true}),turns:[{at:at(6),end:at(5)}]}),NOW))!;
  shape(settled);assert.deepEqual(labels(settled),['Start delivery','Answer','Not now','Discard']);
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
  assert.deepEqual(recheck.suggestions.map(item=>[item.label,item.action,item.outcome]),[['Re-check','recheck','a'],['Ask about it','compose',undefined]]);
  // Portal fault 143: the chat answers from the ticket's own evidence, and the page says that the ticket goes on waiting.
  assert.match(recheck.suggestions[1]!.why!,/reads the failures, findings and commits recorded here[^.]*\. The ticket goes on waiting until you decide\.$/);
  assert.match(recheck.suggestions[1]!.text!,/^Question about #13 /);
  // Evidence no code change can produce: the owner decides, through the Orchestrator.
  const decision = needOf(goalView(goal({outcomes:[outcome({ticket:ticket('6'),needs:{kind:'decision',
    reason:'Owner decision needed: the only remaining finding is evidence that no candidate change can produce (F3: the 2019 filing is no longer served). Accept an alternative proof by amending the acceptance, or cancel the ticket.'},
    events:[event('Working',10),event('NeedsOwner',1)]})]}),NOW))!;
  shape(decision);
  assert.equal(decision.kind,'owner-decision');
  assert.match(decision.summary,/^#6 needs your decision: .*\(F3: the 2019 filing is no longer served\)\.$/);
  assert.deepEqual(decision.suggestions.map(item=>[item.label,item.action]),[['Decide','compose'],['Ask about it','compose']]);
  assert.match(decision.suggestions[0]!.text!,/^Decide for #6 .*Accept an alternative proof/);
  // A repeated class of finding: re-plan or split, the class named and the latest findings in two lines.
  const replan = needOf(goalView(goal({outcomes:[outcome({ticket:ticket('6'),needs:{kind:'replan',
    reason:'Needs re-planning: the Verifier has rejected 3 rounds for one class of finding (Registry dates: boundary at the filing cutoff). Source repair stops here.'},
    events:[event('Working',10),event('NeedsOwner',1)]})]}),NOW))!;
  shape(replan);
  assert.equal(replan.kind,'re-planning');
  assert.equal(replan.summary,'#6 needs a new plan. The review found the same kind of problem 3 times: Registry dates: boundary at the filing cutoff.');
  assert.deepEqual(labels(replan),['Re-plan','Split ticket','Ask about it']);
  assert.match(replan.suggestions[1]!.text!,/^Split #6 .*"Registry dates: boundary at the filing cutoff" is settled in its own ticket first\.$/);
  // Blocked after the same rule failed every review: re-planning leads, another unchanged run hides behind More.
  const capped = states['repair-cap']!.needsYou[0]!.need!;shape(capped);
  assert.equal(capped.kind,'blocked-after-repairs');
  assert.deepEqual(labels(capped),['Re-plan','Ask the Orchestrator','Run again unchanged','Dismiss']);
  assert.equal(capped.findings!.length,2,'the latest findings in two lines');
  assert.match(capped.summary,/^All 6 reviews found the same rule broken/);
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
  // A provider limit waits outside Crucible: it says so and offers nothing to press.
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
    assert.equal(ticketView.step,'Developer repairing (repair 5)');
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
    assert.match(events[7]!.verdict!.summary,/^Rejected by Crucible: architecture invariant 3 violated/,'the Factory\'s invariant enforcement, not the raw pass');
    const steps = goalView(goal({outcomes:[outcome({events})]}),NOW).outcomes[0]!.pipeline;
    assert.deepEqual(steps.slice(0,4).map(step=>[step.name,step.state,step.note??'']),[['Developer','failed','ended without a result'],['Verifier','failed','gave no verdict, so the work is neither approved nor rejected'],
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
    // Portal fault 203: a cause that is over when the owner runs it again is no question for the planner; what the work itself lacks is.
    const passed=async(text:string)=>{
      launches.length=0;
      await performAction(state,{...action,text},{report:()=>running,launch:async args=>launches.push(args)});
      return readFileSync(launches[0]![2]!,'utf8');
    };
    for(const cause of ['The Claude CLI needs a fresh sign-in. Run claude, use /login, then send the ticket link again.','Provider usage limit: You\'ve hit your 5-hour limit',
      'fatal: unable to access the remote: Could not resolve host: github.com','The tracker did not answer: HTTP 503','Provider sign-in is missing: Not logged in · Please run /login']){
      const said=await passed(cause);
      assert.match(said,/ Its previous run stopped: for a cause outside the work that comes and goes[^\n]*Ask nothing about it and plan the ticket as it is written\.$/,cause);
      assert.ok(!said.includes(cause));
      assert.equal(runAgainTicket(said),'https://github.com/o/r/issues/1');
    }
    for(const cause of ['The Verifier rejected it: F2: a timeout is not handled.','The check "unit" failed with ECONNREFUSED.','The total is wrong for an empty cart.'])
      assert.ok((await passed(cause)).endsWith('Its previous run stopped: '+cause),cause);
    assert.equal(store.tickets(intake.id).length,11);
    assert.equal(retried.message,'Sent to the Orchestrator to run https://github.com/o/r/issues/1 again.');
    // #1466: the command that plans it wrote its refusal to a log only, and the owner heard that it was sent.
    const refused=await performAction(state,action,{report:()=>running});
    assert.equal(refused.ok,false);
    assert.match(refused.message,/^https:\/\/github\.com\/o\/r\/issues\/1 was not started again\. ENOENT: .*project\.json/);
    assert.equal(store.intake(intake.id).dashboardDismissedAt,undefined,'a goal whose retry was refused still needs its owner');
    const log=join(state,'silent.log');
    writeFileSync(log,'');
    const silent=await performAction(state,action,{report:()=>running,launch:async()=>({log,exited:Promise.resolve(null)})});
    assert.ok(!silent.ok&&silent.message.endsWith(`Its log is ${log}.`),silent.message);
    // The command goes on with its planning turn, so the new request itself says that it was taken.
    const taken=await performAction(state,action,{report:()=>running,launch:async()=>{
      setTimeout(()=>store.createIntake('p','Again',{retryFrom:{intake:intake.id,outcome:'issue-1'}}),300);
      return {log,exited:new Promise(()=>{})};
    }});
    assert.equal(taken.ok,true);
    const slow=await performAction(state,action,{report:()=>running,acceptedWithinMs:300,launch:async()=>({log,exited:new Promise(()=>{})})});
    assert.ok(!slow.ok&&/does not exist yet, and nothing refused it\. .*before you run it again\./.test(slow.message),slow.message);
    assert.equal(store.intake(intake.id).dashboardDismissedAt,undefined,'nobody knows yet whether it was taken');
    const completed = await performAction(state,action,{launch:async()=>{}});
    assert.equal(completed.ok,true);
    assert.ok(store.intake(intake.id).dashboardDismissedAt);
  } finally {store.close();rmSync(state,{recursive:true,force:true});}
});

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
  // Portal fault 204: until its plan is there, the second try is named by its ticket, never by the ticket's address.
  const trying=store.createIntake(project.id,store.intake(rerun.id).messages[0]!.content,{retryFrom:store.intake(rerun.id).retryFrom});
  const title=store.tickets(original.id).find(item=>item.outcome==='count')!.title;
  assert.equal(requestTitle(trying),title);
  const planning=await snapshot();
  assert.equal([...planning.running,...planning.needsYou,...planning.drafts].find(goal=>goal.id===trying.id)?.title,title);
  store.updateIntake(trying.id,trying.revision,{dashboardDismissedAt:new Date().toISOString()});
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
    assert.match(ticket16.step,/^Final review waiting for the Claude limit, resumes ~\d\d:\d\d$/);
    assert.deepEqual([ticket16.state,ticket16.since,ticket16.reason,view.state,view.needsYou],['waiting',at(1),"Claude usage limit: You've hit your 5-hour limit",'waiting',false]);
    assert.equal(ticket16.pipeline.find(step=>step.name==='Final review of the whole goal')!.state,'current');
    assert.match(needOf(view)!.summary,/^Final review waiting for the Claude limit, resumes ~\d\d:\d\d\. Nothing to do: it resumes by itself\.$/);
    // The same on a goal whose tickets are all delivered.
    view = goalView({...facts(limited),outcomes:[delivered,{...delivered,key:'activities',title:'Activities'}]},NOW);
    assert.match(view.step,/^Final review waiting for the Claude limit, resumes ~\d\d:\d\d$/);
    assert.deepEqual([view.state,view.needsYou,view.reason],['waiting',false,"Claude usage limit: You've hit your 5-hour limit"]);
    // Paused during that wait: the owner resumes it, not the clock.
    view = goalView({...facts(limited),paused:'paused',outcomes:[delivered,{...delivered,key:'activities',title:'Activities'}]},NOW);
    assert.doesNotMatch(view.step,/provider limit/);
    // It says how to go on, not when the provider limit resets.
    assert.deepEqual([view.reason,view.next],[undefined,'This was paused. This is no fault, and nothing is lost. To go on, tell your superagent: resume this goal.']);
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
  // A proposal Crucible refused twice asks the open conflict, with the answer that keeps the acceptance (#1005).
  const {refusedProposalQuestion}=await import('../src/checks/orchestrator-triage.ts');
  const refused=refusedProposalQuestion({decision:'rule',title:'One accepted pubDate format'},'unbounded',
    {stop:'replan',reason:'',brief:{outcome:'',acceptance:[]},ledger:'',verdicts:[],rulings:0,bounded:true,canNarrow:false,previousError:'unbounded'})!;
  const refusedNeed=needOf(goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'replan',id:'H4',reason:'The Verifier rejected the ticket in 3 reviews.',
    ask:{question:refused.question,why:refused.why,suggestions:refused.suggestions},rulingRefused:true},events:[event('Working',10),event('Triage',2),event('NeedsOwner',1)]})]}),NOW))!;
  assert.equal(refusedNeed.summary,'#24: the Orchestrator asks: The same problem came back. What should hold here?');
  assert.deepEqual(refusedNeed.suggestions.map(item=>[item.label,item.action,item.answer]),[['Keep the acceptance','amend','A1'],['Decide','compose',undefined],['Ask about it','compose',undefined]]);
  assert.deepEqual(need.suggestions.map(item=>[item.label,item.action,item.outcome,item.hold,item.answer,item.primary]),
    [['Apply the ruling','amend','a','H3','A1',true],['Keep the acceptance','amend','a','H3','A2',undefined],['Ask about it','compose',undefined,undefined,undefined,undefined]]);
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
    ['Ask about it','compose',undefined,undefined,undefined,undefined],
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
  assert.deepEqual(need.suggestions.map(item=>[item.label,item.primary]),[['Keep the acceptance',undefined],['Decide',undefined],['Ask about it',undefined]]);
  // Without a triage question the card states the undefined term itself, not a repeated class.
  const plainHold=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'replan',id:'H2',reason,class:'format: after the report'},
    events:[event('Working',10),event('NeedsOwner',1)]})]}),NOW);
  const definition=needOf(plainHold)!;
  assert.equal(definition.kind,'re-planning');
  assert.equal(definition.summary,'#24 needs a definition: '+reason);
  assert.doesNotMatch(definition.summary,/rejected|same class/);
  assert.deepEqual(definition.suggestions.map(item=>[item.label,item.action,item.primary]),[['Define it','compose',true],['Ask about it','compose',undefined]]);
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
    [['Re-check','recheck',undefined],['Integrate on the reviewer pass and the recorded evidence','amend','A1'],['Ask about it','compose',undefined]]);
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
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-ruling-refused-'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const reason='Final review could not run: The final review returned no usable verdict.';
  const brief=(rulingRefused:boolean)=>{
    const held=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'recheck',id:'H1',reason,...(rulingRefused?{rulingRefused:true as const}:{})},
      events:[event('NeedsOwner',1)]})]}),NOW);
    assert.equal(held.outcomes[0]?.asks?.rulingRefused,rulingRefused?true:undefined);
    const view=dashboardView([held],context);
    queue.observe(watchObservation(view));
    const id=queue.superagents.snapshot().events.filter(item=>item.event.kind==='needs-owner').at(-1)!.event.id;
    return buildSuperagentBrief(queue.superagents,id,undefined,view,[]);
  };
  const accepted=brief(false);
  assert.match(accepted.ruling??'',/write \{"decision"/);
  assert.ok(accepted.commands.some(command=>command.startsWith('crucible superagent answer ')));
  // The workflow refuses only a superagent's ruling: the owner's own brief still offers one. test/superagent-claims.test.ts covers identities.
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
  // What is still open stands at the top, whole, and the page's own count of repairs is the one that is said.
  assert.match(need!.summary,/Stopped after 2 repair rounds\. Still open: The amended input still fails validation\.$/);
  const question='Should cheapest([]) return undefined, with PRICE-001 amended, or throw a RangeError? '+'The rule says that it throws, and the acceptance says that it returns undefined. '.repeat(3).trim();
  const open=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),repairs:[1,2].map(round=>({round,cause:'Verifier' as const,findings:['x']})),
    needs:{kind:'decision',id:'H2',reason:'Stopped after 1 repair rounds; the last findings remain.',findings:['The test is red.',question]},events:[event('NeedsOwner',1)]})]}),NOW);
  const asked=dashboardView([open],context).needsYou[0]!.need!;
  assert.ok(asked.summary.includes('Stopped after 2 repair rounds. Still open: '+question),asked.summary);
  assert.deepEqual(asked.findings,['The test is red.']);
  assert.equal(need?.findings,undefined,'said above already');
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
    {id:'A1',label:'Use the proposed ruling',recommended:true as const,why:'It gives the work a concrete rule.',consequence:'Use the proposed limit.',amendment:'Internal amendment'},
    {id:'A2',label:'Keep trying under the current wording',consequence:'Work may stop again.',amendment:'Keep the brief'}]};
  const view = goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('NeedsOwner',1)],
    needs:{kind:'replan',id:'H1',reason:'boundary: imported text',ask}}),
    outcome({key:'reporting',ticket:ticket('42'),dependencies:['source']})]}),NOW);
  const need=needOf(view);
  assert.deepEqual(need?.ruleCard?.summary,ruleCard.summary);
  assert.equal(need?.ruleCard?.blocked,'#42 waits for this decision.');
  assert.deepEqual(need?.suggestions.filter(item=>item.primary).map(item=>[item.label,item.answer]),[['Use the proposed ruling','A1']]);
  const recheck=needOf(goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('NeedsOwner',1)],
    needs:{kind:'recheck',id:'H1',reason:'The check needs an available service.',ask}})]}),NOW));
  assert.deepEqual(recheck?.suggestions.find(item=>item.action==='recheck')?.outcome,'source');
  assert.equal(recheck?.kind,'re-check');
});

test('a Re-check rule card shows the check stop alongside the proposed ruling',()=>{
  const reason='The full check failed after a clean review.';
  const ask={question:'Apply the proposed format?',ruleCard:{summary:['The date was ambiguous.','Use one format.','Other forms are refused.'] as [string,string,string],
    fullRule:'Accept RFC 1123.',why:'This proposal needs your decision.'},
    suggestions:[{id:'A1',label:'Use the proposed ruling',consequence:'Apply the format.',amendment:'Use RFC 1123.'}]};
  const held=goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('NeedsOwner',1)],
    needs:{kind:'recheck',id:'H1',reason,ask}})]}),NOW);
  const need=dashboardView([held],context).needsYou[0]?.outcomes[0]?.need;
  assert.equal(need?.recheckReason,reason);
  assert.deepEqual(need?.ruleCard?.summary,ask.ruleCard.summary);
  assert.deepEqual(need?.suggestions.slice(0,2).map(item=>[item.action,item.outcome]),[['amend','source'],['recheck','source']]);
});

const folderClean='Choose Re-check once that folder has no uncommitted changes. Crucible then delivers there.';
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
    [['source','H1',folderClean]]);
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
    [[undefined,hold.id,folderClean]]);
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

test('a ticket that waits for something outside the code offers Go on first (#1244)',()=>{
  const reason='The program shelf-lint is not installed.';
  const held=goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('NeedsOwner',2)],
    needs:{kind:'recheck',goOn:true,id:'H1',reason,findings:['Not there yet. Before you say Go on, this has to be true: shelf-lint runs.']}})]}),NOW);
  assert.equal(held.outcomes[0]?.step,'Waiting for your decision');
  // Nothing was judged, so the Verifier's step is no failure.
  const judging=goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('Working',9),event('Submitted',6),event('Verifying',5,'a/verifier'),
    event('Unavailable',3,'a/verifier'),event('NeedsOwner',2)],needs:{kind:'recheck',goOn:true,id:'H1',reason}})]}),NOW);
  const verifier=judging.outcomes[0]!.pipeline.find(step=>step.name==='Verifier');
  assert.deepEqual([verifier?.state,verifier?.stopReason,verifier?.note],['stopped','Not judged yet: something outside the code is missing.',undefined]);
  const need=dashboardView([held],context).needsYou[0]?.outcomes[0]?.need;
  assert.equal(need?.summary,'AB#41 waits for something outside the code: The program shelf-lint is not installed.'.replace('AB#41',need!.ticket!));
  assert.equal(need?.findings,undefined,'Go on says the condition itself');
  assert.deepEqual(need?.suggestions.map(item=>[item.label,item.action,!!item.primary]).slice(0,2),[['Go on','recheck',true],['Decide','compose',false]]);
  assert.equal(need?.suggestions[0]?.why,'Choose this once it is true: shelf-lint runs. Then the same work continues, and what the ticket asks for stays the same.');
  assert.match(dashboardView([judging],context).needsYou[0]!.need!.suggestions[0]!.why!,/^First put in place what is missing, for example/);
});

test('a condition for Go on stands there whole, with the words that stood in code signs',()=>{
  const condition='The owner says which of the two holds: a parcel of 2 kg costs 100 cents, or `parcel(2)` gives 33. '+'It is written in `docs/prices.md` first. '.repeat(18)+'Then `node --test .` runs from `.` again.';
  const need=dashboardView([goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('NeedsOwner',2)],
    needs:{kind:'recheck',goOn:true,id:'H1',reason:'The price list is missing.',findings:['Not there yet. Before you say Go on, this has to be true: '+condition,'Seen: no file docs/prices.md.']}})]}),NOW)],context).needsYou[0]!.outcomes[0]!.need!;
  const why=need.suggestions[0]!.why!;
  assert.match(why,/parcel\(2\) gives 33\./);
  assert.match(why,/Then node --test \. runs from “\.” again\. Then the same work continues/);
  assert.deepEqual(need.findings,['Seen: no file docs/prices.md.']);
});

test('a prototype that asks for its code in the project offers to leave that out, and never to change our own rule (#1354)',()=>{
  const place='The prototype lives under prototype/vector/.',reason='The ticket puts the prototype in the repository and the prototype rule keeps it out.';
  const need=needOf(goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('Working',9),event('Ended',3),event('NeedsOwner',2,'a/developer',{detail:reason})],
    needs:{kind:'decision',id:'H1',reason,findings:[reason,place],conflicts:[place],lastAnswer:'Owner: keep it there.'}})]}),NOW))!;
  assert.ok(need.summary.includes(`“${place}”`)&&need.summary.includes(reason),need.summary);
  assert.match(need.summary,/The last answer, “keep it there\.”, left it in place\.$/);
  assert.deepEqual(need.suggestions.map(item=>item.label),['Leave that out','Decide','Ask about it']);
  assert.ok(need.suggestions[0]!.text!.includes(`“${place}” no longer holds as written.`));
});

test('a ticket that contradicts itself offers each side, says what the last answer left, and calls no question a failure',()=>{
  const example='A parcel of 2 kg costs 33 cents.',formula='The price is 50 cents for each started kilogram.';
  const reason='The example gives 33 cents and the formula gives 100 cents for the same parcel of 2 kg, so whichever one the code follows, a test for the other one fails, and nothing in the request says which one was meant to hold.';
  const held=(lastAnswer?:string)=>goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),
    events:[event('Working',9),event('Ended',3),event('NeedsOwner',2,'a/developer',{detail:reason})],needs:{kind:'decision',id:'H1',reason,findings:[reason,example,formula],conflicts:[example,formula],...(lastAnswer?{lastAnswer}:{})}})]}),NOW);
  const need=needOf(held())!;
  assert.equal(need.kind,'owner-decision');
  assert.ok(need.summary.includes(reason),'the sentence that decides it is whole');
  assert.match(need.summary,/^#41 contradicts itself, .* Which one is right\?$/);
  assert.equal(need.findings,undefined);
  assert.deepEqual(need.suggestions.map(item=>item.label),[`“${example}” is right`,`“${formula}” is right`,'Decide','Ask about it']);
  assert.equal(need.suggestions[0]!.why,`Then “${formula}” is changed to agree with it.`);
  // The cause can lie outside the ticket: then the same work goes on and both passages stay (portal fault 323).
  const unchanged=held();
  const third=needOf(goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('Working',9),event('Ended',3),event('NeedsOwner',2,'a/developer',{detail:reason})],
    needs:{kind:'decision',id:'H1',goOn:true,reason,conflicts:[example,formula]}})]}),NOW))!.suggestions[2]!;
  assert.deepEqual([third.label,third.action,third.outcome,third.hold],['Neither has to change: I put right what is outside the ticket, then go on','recheck','source','H1']);
  assert.ok(!unchanged.actions.includes('recheck'),'a ticket of an older release does not offer it');
  assert.ok(need.suggestions[1]!.text!.endsWith(`“${formula}” holds. “${example}” no longer holds as written: change it to agree with it.`));
  assert.doesNotMatch(JSON.stringify(need),/alternative proof|acceptance/);
  assert.match(needOf(held('Owner: 100 is right.'))!.summary,/The last answer, “100 is right\.”, left both in place\. Which one is right\?$/);
  // Three requirements that cannot hold together are one question, and only the line that names the project rule lets the ticket change it (portal faults 212 and 409).
  const file='test/cart.test.mjs stays as it is.',rule='Every price is a whole number of cents.';
  const three=needOf(goalView(goal({outcomes:[outcome({key:'source',ticket:ticket('41'),events:[event('Working',9),event('Ended',3),event('NeedsOwner',2,'a/developer',{detail:reason})],
    needs:{kind:'decision',id:'H1',reason,conflicts:[example,file,rule],conflictRules:{[rule]:'PRICE-001'}}})]}),NOW))!;
  assert.deepEqual(three.suggestions.map(item=>item.label),[...[example,file,rule].map(line=>`“${line}” is right`),'Decide','Ask about it']);
  assert.equal(three.suggestions[0]!.why,`Then “${file}” and “${rule}” are changed to agree with it. That changes the project rule PRICE-001.`);
  assert.deepEqual(three.suggestions.slice(0,3).map(item=>changedRules(item.text!)),[['PRICE-001'],['PRICE-001'],[]]);
  const developer=held().outcomes[0]!.pipeline.find(step=>step.name==='Developer');
  assert.deepEqual([developer?.state,developer?.stopReason,developer?.note],['stopped','It stopped with a question for you.',undefined]);
});

test('sentences for the owner carry short commits and no inner limits',()=>{
  const commit='0123456789abcdef0123456789abcdef01234567';
  assert.equal(readableFinding(`Main moved to ${commit}.`),'Main moved to 01234567.');
  assert.equal(readableFinding(`See https://example.test/commit/${commit}`),`See https://example.test/commit/${commit}`);
  assert.equal(readableFinding('The ticket probe reached its token budget.'),'This short look ran into its own limit.');
});

test('a request made from a ticket counts that ticket as filed',()=>{
  const view=goalView(goal({tickets:[{...ticket('41'),requested:true}],outcomes:[]}),NOW);
  const step=view.pipeline.find(item=>/^Ticket/.test(item.name));
  if(step)assert.deepEqual([step.state,step.note],['done','#41, which the request was made from']);
  assert.equal(requestLabel(view),'#41');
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
    /"aria-label":"Spend in the last 7 UTC days 120,000 tokens \/ \$0\.40 \(estimated\) · 2 runs usage unknown, 1 run not finished"/);
});

test('a cancelled ticket keeps its rounds and says who cancelled it, when, that nothing was merged and what is left',()=>{
  const candidate='abcdef12'+'3'.repeat(32),time=(value:string)=>new Date(value).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
  const cancelled=(url:string,label:string,fields:Partial<OutcomeFacts>)=>goalView(goal({status:'CANCELLED',closedAt:at(1),outcomes:[outcome({cancelled:true,
    ticket:{label,title:'Round',url},...fields})]}),NOW);
  const azure=cancelled('https://dev.azure.com/acme/shop/_workitems/edit/217','AB#217',{cancellation:{by:'owner',at:at(2)},repairs:[{round:1,cause:'Verifier',findings:['Wrong']}],
    events:[event('Working',30),event('Submitted',25,'a/developer',{candidate,base:'b'}),event('Verifying',20,'a/verifier'),event('Rejected',15,'a/verifier'),event('Working',10,'a/developer-repair-1')]});
  assert.equal(azure.headline,`Cancelled by you at ${time(at(2))}. Nothing was merged. AB#217 is left open on Azure DevOps. The unfinished change is commit abcdef12.`);
  assert.deepEqual(azure.outcomes[0]!.pipeline.filter(step=>step.state!=='todo').map(step=>step.name),['Developer','Verifier','Repair 1']);
  assert.equal(cancelled('https://github.com/acme/shop/issues/7','#7',{cancellation:{by:'scout',at:at(2)}}).headline,
    `Cancelled by you, passed on by scout at ${time(at(2))}. Nothing was merged. #7 is left open on GitHub.`);
  // Days later the hour alone would read as today, also in a view that was kept over midnight.
  const days=at(6*24*60),day=new Date(days).toLocaleDateString('en-GB',{day:'numeric',month:'short'});
  assert.match(cancelled('https://github.com/acme/shop/issues/7','#7',{cancellation:{by:'owner',at:days}}).headline!,new RegExp(`^Cancelled by you on ${day} at ${time(days)}\\.`));
  const facts=goal({status:'CANCELLED',closedAt:at(1),outcomes:[outcome({cancelled:true,cancellation:{by:'owner',at:at(2)}})]});
  assert.equal(goalViewExpiry(facts,NOW),new Date(NOW).setHours(24,0,0,0));
  assert.equal(cancelled('https://github.com/acme/shop/issues/7','#7',{}).headline,'Cancelled. Nothing was merged. #7 is left open on GitHub.');
});

test('a goal that is cancelled keeps what its tickets reported before',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-dashboard-cancelled-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const {repo}=fixtureGit(state),store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[]});
  const draft=store.createIntake('p','Admitted',{brief:{outcome:'Work',acceptance:['fixture'],dependencies:[]}});
  store.updateIntake(draft.id,draft.revision,{temporalAdmission:{revision:0,namespace:'default',taskQueue:'fixture',fingerprint:'goal',workflowId:'goal',runId:'goal',routeAttempt:'fixture'}});
  store.close();
  const events=['Working','Rejected','Working'].map((stage,index)=>({sequence:index+1,revision:0,stage,invocation:'i'+index,
    directory:join(state,'goals',draft.id,index?'developer-repair-1':'developer'),at:at(9-index)}));
  const fixture='data:text/javascript,'+encodeURIComponent(`export const now={status:'RUNNING'};
    export async function inspectTemporalGoalReports(){return {runId:'goal',receipts:[],status:now.status,...(now.status==='RUNNING'?{progress:[{key:'outcome',
      workflowId:'goal/outcome/outcome',runId:'child',revision:0,controlRevision:0,paused:false,events:${JSON.stringify(events)},needs:{kind:'decision',reason:'Choose',id:'H1'}}]}:{})};}`);
  const hooks=registerHooks({resolve(specifier,context,next){
    if(context.parentURL?.endsWith('/src/dashboard/dashboard-data.ts')&&specifier.endsWith('/temporal-assignment-status.ts'))return {url:fixture,shortCircuit:true};
    return next(specifier,context);
  }});
  t.after(()=>hooks.deregister());
  const data=new DashboardData(state,'http://localhost:8233/','',()=>undefined);
  t.after(()=>data.close());
  data.observeTemporal=async()=>{data.health={value:{runs:new Set(['goal'])}};};
  const find=(view:Awaited<ReturnType<typeof data.refresh>>)=>[...view.running,...view.needsYou,...view.history].find(item=>item.id===draft.id)!;
  assert.equal(find(await data.refresh()).needsYou,true);
  writeFileSync(join(repo,'crucible.json'),'{"id":"p",\n"target":"main",,}');
  assert.deepEqual((await data.refresh()).projects.find(project=>project.id==='p')?.warnings,["The file crucible.json of project p can't be read: line 2, column 17. Repair it and commit it."]);
  (await import(fixture)).now.status='CANCELLED';
  data.observeTemporal=async()=>{data.health={value:{runs:new Set()}};};
  const ended=find(await data.refresh());
  assert.equal(ended.needsYou,false);
  assert.equal(ended.step,'Cancelled');
  assert.ok(ended.outcomes[0]!.pipeline.some(step=>step.name==='Developer'&&step.state!=='todo'),JSON.stringify(ended.outcomes[0]!.pipeline));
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

test('project Stats keep what a ticket\'s earlier runs did, and count the ticket once (P62)',()=>{
  const run=(id:string,started:number)=>goalView(goal({id,status:'COMPLETED',startedAt:at(started),closedAt:at(started-5),
    outcomes:[outcome({ticket:ticket('8'),events:[event('Working',started-1)]})]}),NOW);
  const review=(pass:boolean,by:'Verifier'|'Checks',minutes:number)=>({review:1,pass,by,end:at(minutes),summary:by,rejectionClasses:pass?undefined:[by+' class']});
  const first=run('g1',500),again=run('g2',100);
  Object.assign(first.outcomes[0]!,{reviewRounds:2,reviews:[review(false,'Verifier',497),review(false,'Checks',496)]});
  const delivery=(minutes:number)=>({state:'delivered',phase:'delivered',step:'Delivered',deliveredAt:at(minutes),reviewRounds:1,reviews:[review(true,'Verifier',minutes+1)]});
  Object.assign(again.outcomes[0]!,delivery(95));
  const stats=()=>Object.fromEntries(projectStats(dashboardView([first,again],context),'p',7,NOW).map(metric=>[metric.id,metric]));
  const goals=(id:string)=>stats()[id]?.tickets.map(row=>row.goal.id);
  assert.deepEqual(['delivered','max-rounds','Checks','Verifier'].map(id=>stats()[id]?.value),['1','3','50%','50%']);
  assert.deepEqual([goals('delivered'),goals('Verifier')],[['g2'],['g2']],'one row for the ticket');
  assert.equal(stats()[JSON.stringify(['Verifier','verifier class'])]?.value,'1');
  // Delivered before, then run once more without a delivery: the delivery still counts.
  Object.assign(first.outcomes[0]!,delivery(495));
  Object.assign(again.outcomes[0]!,{state:'blocked',phase:'blocked',step:'Blocked',deliveredAt:undefined,reviews:[],reviewRounds:undefined});
  assert.deepEqual([stats().delivered?.value,goals('delivered')],['1',['g1']]);
  // Delivered in both runs: still one delivered ticket.
  Object.assign(again.outcomes[0]!,delivery(95));
  assert.deepEqual([stats().delivered?.value,stats()['max-rounds']?.value,goals('delivered')],['1','1',['g2']]);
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
  assert.deepEqual(covered.contractCoverage.invariants?.[2]?.tagEvidence,{tag:'save',result:'not-run'});
  writeFileSync(join(root,'test-results.json'),JSON.stringify([{tags:['save'],status:'passed'},{tags:['save'],status:'failed'}]));
  assert.deepEqual((await details()).contractCoverage.invariants?.[2]?.tagEvidence,{tag:'save',result:'failed'});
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
    {name:'mutation',stage:'full',executable:'npm run mutate'},{name:'smoke',stage:'environment staging',executable:'smoke.exe'},{name:'remote',stage:'CI export'}]);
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
  assert.equal(unreadableGlobal.problem,'global.json cannot be loaded: EISDIR');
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

test('when no change of the ticket can pass, the first way is to put it right outside the ticket, and more repairs are not offered',()=>{
  const suggestions=[{id:'A1',label:'Keep the acceptance',consequence:'The Developer goes on with the repairs.',amendment:'Owner: keep the acceptance as written.',recommended:true as const}];
  const needFor=(needs:Record<string,unknown>)=>dashboardView([goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:needs as never,events:[event('NeedsOwner',1)]})]}),NOW)],context).needsYou[0]!.need!;
  const ways=(need:ReturnType<typeof needFor>)=>need.suggestions.map(item=>[item.label,item.action,!!item.primary]);
  // Triage named the cause.
  const outside='Raise the limit in /etc/shop-size.conf.';
  const named=needFor({kind:'recheck',id:'H1',reason:'The check size still fails.',ask:{question:'May the limit be raised?',why:'',suggestions,outside}});
  assert.deepEqual(ways(named),[['I repair it myself, then Re-check','recheck',true],['Decide','compose',false],['Ask about it','compose',false]]);
  assert.match(named.suggestions[0]!.why!,/^Raise the limit in \/etc\/shop-size\.conf\. Choose this once it is done\. More repairs of this ticket can't help/);
  assert.equal(named.summary,'#24: the Orchestrator asks: Raise the limit in /etc/shop-size.conf.','what to do, not a question that only asks for a yes');
  assert.match(named.suggestions[1]!.why!,/say in your own words what may change/);
  assert.equal(needFor({kind:'recheck',id:'H1',reason:'The check size still fails.',ask:{question:'May it?',why:'',suggestions,outside}}).say,undefined);
  const local=dashboardView([goalView(goal({outcomes:[outcome({key:'a',ticket:undefined,needs:{kind:'recheck',id:'H1',reason:'x',ask:{question:'May it?',why:'',suggestions}} as never,events:[event('NeedsOwner',1)]})]}),NOW)],context).needsYou[0]!.need!;
  assert.equal(local.summary,'The Orchestrator asks: May it?','a sentence without a ticket number begins like one (portal fault 314)');
  // The run on the old version recorded it, with or without a question.
  const sameBefore='This change did not cause it: the version before fails unit in the same way. 1 test failed.';
  const older='Repairs wait, because the failure is in doubt. The old version fails unit the same way, so this change may not be the cause. 1 test failed.';
  const repair='Repair test/cart.test.mjs on main.';
  for(const [reason,ask] of [[older,undefined],[sameBefore,undefined],[sameBefore,{question:'Is it known?',why:'',suggestions}],[sameBefore,{question:'May it?',why:'',suggestions,outside}]] as const){
    // Where the cause lies was not said, or it lies on the computer: no request can put that right (portal fault 322).
    const need=needFor({kind:'recheck',id:'H1',reason,...(ask?{ask}:{})});
    assert.deepEqual(ways(need)[0],['I repair it myself, then Re-check','recheck',true]);
    assert.doesNotMatch(JSON.stringify(need),/Let Crucible repair/i);
    if(!ask||!('outside' in ask))assert.match(need.suggestions[0]!.why!,/^Make unit pass on main, where it fails too\. /);
    assert.ok(!need.suggestions.some(item=>item.label==='Keep the acceptance'));
  }
  // The Orchestrator said that it is a file of the repository: it says who repairs it, and the words to type are no order to edit code (portal fault 316).
  const known=needFor({kind:'recheck',id:'H1',reason:sameBefore,ask:{question:'Is it known?',why:'',suggestions,outside:repair,inRepository:true}});
  assert.deepEqual(ways(known).slice(0,2),[['Let Crucible repair main first','compose',true],['I repair it myself, then Re-check','recheck',false]]);
  assert.equal(known.say,'let Crucible repair main first');
  for(const way of known.suggestions.slice(0,2))assert.match(way.why!,/^Repair test\/cart\.test\.mjs on main\. /);
  // One line names what fails, and the output stands once.
  const output="✖ shop is open on Sundays (1.5ms)\n✖ failing tests:\n\ntest at test/hours.test.mjs:5:1\n✖ shop is open on Sundays (1.5ms)\n  at file:///tmp/co/test/hours.test.mjs:6:10";
  const finding='Required check unit did not pass (exit code 1). Its output ends:\n'+output;
  const line="The version before this change fails in the same way: test/hours.test.mjs, 'shop is open on Sundays'.";
  for(const reason of [older.replace('1 test failed.',finding),'Required checks still fail after 1 attempts. '+sameBefore+'\nWrong command? Fix crucible.json in the project.']){
    for(const kind of ['recheck','replan'])for(const ask of [undefined,{question:'Is it known?',why:'',suggestions}]){
      const view=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind,id:'H1',reason,findings:[finding],...(ask?{ask}:{})} as never,events:[event('NeedsOwner',1)]})]}),NOW);
      const need=dashboardView([view],context).needsYou[0]!.need!,read=[need.summary,need.recheckReason,...need.findings??[]].join('\n');
      assert.equal(read.split(line).length,2,read);
      assert.doesNotMatch(read,/Repairs wait|Wrong command|still fail|Its output ends|failing tests/);
      assert.equal(ticketFindings(view.outcomes[0]!).lines.filter(text=>text.includes('Its output ends')).length,1);
    }
  }
  for(const [text,named] of [['not ok 3 - total - in cents\n','total - in cents'],['FAILED tests/test_cart.py::test_total - assert 1 == 2\n','tests/test_cart.py::test_total'],
    ['--- FAIL: TestTotal (0.00s)\n','TestTotal'],['error TS2322 in cart\n','the check unit']] as const)
    assert.ok(needFor({kind:'recheck',id:'H1',reason:sameBefore+' Its output ends:\n'+text}).summary.endsWith(`in the same way: ${named}.`),text);
  // The superagent's brief lists the same way first, with all it takes (portal fault 325), and only where the page offers it.
  const briefed=(needs:Record<string,unknown>,name='24')=>{
    const view=dashboardView([goalView(goal({outcomes:[outcome({key:'a',ticket:ticket(name),needs:needs as never,events:[event('NeedsOwner',1)]})]}),NOW)],context),held=view.needsYou[0]!;
    const superagents={event:()=>({event:{id:'e',kind:'needs-owner',project:held.project,goal:held.id,reason:'',time:''},hold:'H1',holdType:'ticket',outcome:'a'}),pendingDecision:()=>undefined,markStaleGoalEvent:()=>{},notes:()=>[],
      get:()=>({permissions:['watch','answer','recheck'],ownerProjects:[held.project]})} as unknown as Parameters<typeof buildSuperagentBrief>[0];
    return {page:held.need!.suggestions[0]!,brief:buildSuperagentBrief(superagents,'e',{name:'lookout',run:'r'},view,[],NOW,{projectFile:'/p/crucible.json'})};
  };
  const {page,brief}=briefed({kind:'recheck',id:'H1',reason:sameBefore,outside:repair,inRepository:true}),[first,...others]=brief.ways as {answer:string|null;label:string;message?:string;commands?:string[];note?:string}[];
  assert.deepEqual([first!.label,first!.answer,first!.message],[page.label,null,page.request]);
  assert.match(first!.message!,/^Repair on main: Repair test\/cart\.test\.mjs on main\.\n\nThis is a ticket of its own\. #24 .* waits for it, and its work is not part of this request\.$/);
  assert.match(first!.commands![0]!,/^crucible intake "\/p\/crucible\.json" message\.txt --as "lookout" --state /);
  assert.match(first!.commands![1]!,/^crucible superagent defer e --reason "Waits for the repair" --until-goal <goal-id of the repair> --as "lookout" --state /);
  assert.match(first!.note!,/Do not answer this hold before the repair is delivered\. Once it is, the owner has decided the rest already: ask nothing, and answer it with \{"answer":"recheck"/);
  assert.deepEqual(others.map(way=>way.answer),['recheck']);
  assert.match((briefed({kind:'replan',id:'H1',reason:sameBefore,ask:{question:'Is it known?',why:'',suggestions,outside:repair,inRepository:true}}).brief.ways[0] as {note?:string}).note!,/ask nothing, and answer it so that the work goes on: with the offered answer/);
  assert.ok(briefed({kind:'recheck',id:'H1',reason:sameBefore,outside:repair}).brief.ways.every(way=>way.answer!==null));
  // Without a Re-check the answer itself says that it is put right.
  const decision=needFor({kind:'replan',id:'H1',reason:sameBefore,ask:{question:'Is it known?',why:'',suggestions,outside:repair,inRepository:true}});
  assert.deepEqual(ways(decision).slice(0,3),[['Let Crucible repair main first','compose',true],['I repair it myself, then go on','amend',false],['Decide','compose',false]]);
  assert.equal(decision.suggestions[1]!.answer,'A1');
  assert.equal(needFor({kind:'replan',id:'H1',reason:sameBefore}).suggestions[0]!.label,'I repair it myself, then say so');
  // A later stop for the same failure keeps what the first one knew, without a new question.
  const later=needFor({kind:'recheck',id:'H2',reason:sameBefore,outside:repair,inRepository:true});
  assert.deepEqual(ways(later).slice(0,3),[['Let Crucible repair main first','compose',true],['I repair it myself, then Re-check','recheck',false],['Decide','compose',false]]);
  assert.match(later.suggestions[0]!.why!,/^Repair test\/cart/);
  // Any other failure keeps its answers.
  assert.equal(needFor({kind:'recheck',id:'H1',reason:'The check size still fails.',ask:{question:'Which?',why:'',suggestions}}).suggestions[0]!.label,'Keep the acceptance');
});

test('a delivered ticket that is worked on again is named by what is asked for now (portal fault 315)',()=>{
  const done=goalView(goal({id:'first',status:'COMPLETED',startedAt:at(90),closedAt:at(60),title:'Add lineTotal(line)',tickets:[ticket('24')],outcomes:[outcome({key:'a',title:'Add lineTotal(line)',ticket:ticket('24'),receipt:{status:'Delivered'},deliveryMatch:'exact',events:[event('Working',80),event('Delivered',60)]})]}),NOW);
  const again=(asked?:string)=>goalView(goal({id:'second',startedAt:at(5),title:'Add lineTotal(line)',tickets:[ticket('24')],...(asked?{asked}:{}),outcomes:[outcome({key:'a',title:'Add lineTotal(line)',ticket:ticket('24'),events:[event('Working',4)]})]}),NOW);
  const titles=(asked?:string)=>{const view=dashboardView([again(asked),done],context);return [view.running[0]!.outcomes[0]!.title,view.history[0]!.outcomes[0]!.title];};
  assert.deepEqual(titles('A missing quantity counts as 1'),['A missing quantity counts as 1','Add lineTotal(line)']);
  assert.deepEqual(titles(),['Add lineTotal(line)','Add lineTotal(line)']);
});

test('a change that has to break a test outside the agreed files offers to allow the change of that file',()=>{
  const reason="The brief's acceptance requires node --test to pass, but the only change that makes test/cart.test.mjs and src/cart.mjs pass also breaks test/page.test.mjs, which asserts the old total.";
  const need=dashboardView([goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'decision',id:'H1',reason,findings:[reason]},events:[event('NeedsOwner',1)]})]}),NOW)],context).needsYou[0]!.need!;
  assert.ok(need.summary.includes('which asserts the old total.'),need.summary);
  assert.deepEqual(need.suggestions.map(item=>[item.label,!!item.primary]),[['Allow the change of test/page.test.mjs',true],['Decide',false],['Ask about it',false]]);
  assert.match(need.suggestions[0]!.text!,/^Decide for #24 .*: test\/page\.test\.mjs may be changed too, only where/);
  assert.equal(need.suggestions[1]!.why,'Or say in your own words what may change, or cancel the ticket.');
});

test('a delivery to a branch is named after that branch, and says that main is unchanged and whether it is pushed',()=>{
  const delivered=(target:string,landing?:{main?:string;pushed?:boolean})=>goalView(goal({target,status:'COMPLETED',closedAt:at(1),outcomes:[outcome({key:'a',ticket:ticket('24'),
    receipt:{status:'Delivered'},deliveryMatch:'exact',...(landing?{landing}:{}),events:[event('Working',9),event('Submitted',6),event('Verified',4,'a/verifier'),event('Delivered',2)]})]}),NOW).outcomes[0]!;
  const branch=delivered('feature/8a',{main:'main',pushed:false}),step=pipelineLanes(branch).flatMap(lane=>lane.steps).at(-1)!;
  assert.equal(branch.headline,'Delivered to feature/8a. main is unchanged. It is on this computer, not pushed yet.');
  assert.deepEqual([step.name,step.note,step.marker,step.current],['On feature/8a','main is unchanged','passed',true]);
  assert.equal(delivered('main',{main:'main',pushed:true}).headline,'Delivered to main. Pushed to origin.');
  assert.equal(pipelineLanes(delivered('main',{main:'main'})).flatMap(lane=>lane.steps).at(-1)!.name,'Merged');
  assert.equal(delivered('main').headline,'Delivered to main.','nothing is known about a remote');
});

test('the Checks step counts its checks only, and a Verifier that judged nothing is no failure',()=>{
  const check=(minutes:number,stage:string,position:number):TimedEvent=>event(stage,minutes,'a/check-'+position,{check:{name:'check-'+position,phase:'candidate',position,total:3,...(stage==='Checking'?{startedAt:at(minutes)}:{})} as never});
  const held=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),needs:{kind:'decision',id:'H1',reason:'Which one holds?'},
    events:[event('Working',30),event('Submitted',20),check(19,'Checking',1),check(18,'CheckPassed',1),event('Verifying',17,'a/verifier'),event('Unavailable',10,'a/verifier'),
      event('NeedsOwner',5,'a/developer',{detail:'Which one holds?'})]})]}),NOW).outcomes[0]!;
  const step=(name:string)=>held.pipeline.find(item=>item.name===name)!;
  assert.deepEqual([step('Checks').state,step('Checks').at,step('Checks').end,step('Checks').note],['done',at(19),at(18),'1 check passed']);
  assert.deepEqual([step('Verifier').state,step('Verifier').stopReason],['stopped','Not judged: a question for you came first.']);
});

test('an older blocked run whose ticket a later run delivered says so and is not red',()=>{
  const blocked=goalView(goal({id:'old',superseded:true,startedAt:at(300),status:'COMPLETED',closedAt:at(200),outcomes:[outcome({key:'a',ticket:ticket('197'),receipt:{status:'Blocked',reason:'Stopped.'},events:[event('Working',250)]})]}),NOW);
  const later=goalView(goal({id:'new',startedAt:at(100),status:'COMPLETED',closedAt:at(20),outcomes:[outcome({key:'a',ticket:ticket('197'),receipt:{status:'Delivered'},deliveryMatch:'exact',deliveredAt:at(20),events:[event('Working',90),event('Delivered',20)]})]}),NOW);
  const view=dashboardView([blocked,later],context),old=view.history.find(item=>item.id==='old')!;
  assert.deepEqual(old.runAgain,{id:'new',at:at(20)});
  const status=outcomeStatus(old.outcomes[0]!);
  assert.deepEqual([status.label,status.tone],['Run again','quiet']);
  assert.match(status.currentText,/^Run again, delivered .*\d\d:\d\d$/);
  assert.equal(dashboardView([blocked],context).history[0]!.runAgain,undefined);
  // A run that found its ticket superseded delivered nothing.
  const replaced=goalView(goal({id:'other',startedAt:at(100),status:'COMPLETED',closedAt:at(20),outcomes:[outcome({key:'a',ticket:ticket('197'),receipt:{status:'Superseded'}})]}),NOW);
  assert.equal(replaced.outcomes[0]!.superseded,true);
  assert.equal(dashboardView([blocked,replaced],context).history.find(item=>item.id==='old')!.runAgain,undefined);
});

test('a queued ticket and a build in the queue say what they wait for and that they start by themselves',()=>{
  const queued=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),queued:'machine limit'})]}),NOW);
  const view=dashboardView([queued],{...context,projects:[{id:'p',name:'testbed',parallelism:'Parallelism auto: 2 tickets running · 1 queued (CPU 88%)'}]});
  assert.equal(view.running[0]!.outcomes[0]!.next,'2 tickets run already, as many as this computer takes at once. It starts by itself when one is done.');
  const build=goalView(goal({ciChecks:['build'],outcomes:[outcome({key:'a',ticket:ticket('24'),events:[event('Working',9),event('Submitted',6),event('Verified',5,'a/verifier'),
    event('Waiting for CI',3,'a/ci',{ci:{name:'build',url:'https://dev.azure.com/o/p/_build/results?buildId=1',state:'queued'}})]})]}),NOW).outcomes[0]!;
  assert.equal(build.step,'Queued on Azure Pipelines');
  assert.match(build.reason!,/^No build machine has taken it yet\. It starts by itself when one is free\./);
  assert.equal(build.next,build.reason,'the ticket page and the row on Now show what comes next');
  const working=dashboardView([goalView(goal({ciChecks:['build'],outcomes:[outcome({key:'a',ticket:ticket('24'),events:[event('Working',9),
    event('Waiting for CI',3,'a/ci',{ci:{name:'build',url:'https://dev.azure.com/o/p/_build/results?buildId=1',state:'queued'}})]})]}),NOW)],context);
  assert.match(nowBoard(working,projectBlocks(working,NOW),new Map(),NOW).find(section=>section.id==='running')!.rows[0]!.activity,/^No build machine has taken it yet/);
});

test('a build that no machine of its pool can take says so, and needs the owner only after five minutes',()=>{
  const url='https://dev.azure.com/o/p/_build/results?buildId=1';
  const shown=(minutes:number,github:object)=>dashboardView([goalView(goal({ciChecks:['build'],outcomes:[outcome({key:'a',ticket:ticket('24'),events:[
    event('Working',30),event('Submitted',26),event('Verified',25,'a/verifier'),
    event('Waiting for CI',minutes,'a/ci',{ci:{name:'build',url,state:'queued'},github:github as never})]})]}),NOW)],context);
  const off=(minutes:number)=>shown(minutes,{status:'queued',noMachine:{pool:'Shop machines',since:at(minutes)}});
  const says=/No build machine of the pool Shop machines is online, so nothing takes this build\./;
  const soon=off(4);
  assert.equal(soon.needsYou.length,0);
  assert.match(soon.running[0]!.outcomes[0]!.reason!,says);
  const late=off(6).needsYou[0]!,item=late.outcomes[0]!;
  assert.deepEqual([item.state,item.need?.suggestions.length??0],['waiting',0],'there is nothing to answer');
  assert.match([item.reason,item.next,item.need?.summary].join(' '),says);
  assert.match(item.next!,/The build then starts by itself, and there is nothing to answer here/);
  assert.equal(shown(6,{status:'queued'}).needsYou.length,0,'with a machine on again it needs nobody');
  assert.match(shown(6,{status:'queued',noMachine:{pool:'self-hosted, Build',labels:true,since:at(6)}}).needsYou[0]!.outcomes[0]!.reason!,
    /^No build machine with the labels self-hosted, Build is online/);
  assert.equal(shown(6,{status:'in_progress',startedAt:at(1)}).needsYou.length,0);
});

test('a check that ran again says which run each line is, and the run on the old version is no failure of this change',()=>{
  const run=(stage:string,minutes:number,directory:string)=>event(stage,minutes,directory,{check:{name:'test',phase:'candidate',position:1,total:1,checkWorkspace:'clean',
    ...(stage==='Checking'?{startedAt:at(minutes)}:{})} as never});
  const old='a/check-0-old-7f8f972a-44d9-4d97-9bd0-7766da191d8e';
  const seen=(...events:TimedEvent[])=>goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),events:[event('Working',30),event('Submitted',20),...events]})]}),NOW).outcomes[0]!;
  const twice=seen(run('Checking',19,'a/check-0'),run('CheckFailed',18,'a/check-0'),run('Checking',17,'a/check-0-recheck'),run('CheckFailed',16,'a/check-0-recheck'),
    run('Checking',15,old),run('CheckPassed',14,old));
  assert.deepEqual(checkResults(twice).lines.slice(0,3),['test (clean checkout) · failed in 1 min','test, run again (clean checkout) · failed in 1 min',
    'test, on the old version (clean checkout) · passed in 1 min']);
  assert.equal(twice.pipeline.find(step=>step.name==='Checks')!.state,'failed','the old version passing does not make this change pass');
  assert.match(checkResults(seen(run('Checking',19,'a/check-0'),run('CheckPassed',18,'a/check-0'),run('Checking',17,'a/check-0-fresh-c9060ae5'))).lines[1]!,
    /^test, in a fresh checkout \(clean checkout\) · running/);
});

test('a check that Crucible runs on the old version is work in progress and asks nobody',()=>{
  const detail='Running test on the old version, to see whether this change caused the failure.';
  for(const status of [undefined,{state:'running' as const,step:'Waiting: '+detail,waitingOn:'goal' as const}]){
    const view=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),events:[event('Working',9),event('Submitted',6),event('Waiting',2,'a/check',{detail})],...(status?{status}:{})})]}),NOW);
    assert.deepEqual([view.needsYou,view.state,view.outcomes[0]!.step],[false,'running',detail.slice(0,-1)]);
    const shown=dashboardView([view],context);
    assert.deepEqual(nowBoard(shown,projectBlocks(shown,NOW),new Map(),NOW).slice(0,2).map(section=>[section.id,section.count]),[['needs',0],['running',1]]);
  }
});

test('proceed starts the work unless a route was suggested, and a turn without a running agent says that the Orchestrator starts',()=>{
  const asked=(lastReply:string)=>dashboardView([goalView(goal({admitted:false,status:undefined,outcomes:[],...plannerAsks(lastReply),turns:[{at:at(5),end:at(4)}]}),NOW)],context).needsYou[0]!.need!.suggestions[0]!;
  assert.equal(asked('Scope: only src/cart.mjs. Reply proceed or skip.').why,'Starts the work as described.');
  assert.equal(asked('Suggested route: research - the format is unknown. Reply proceed or skip.').why,'Does that first, then the work.');
  assert.equal(goalView(goal({admitted:false,status:undefined,outcomes:[],pending:true,plannerWaits:true}),NOW).step,'Starting the Orchestrator');
});

test('a rule with an ID is named by it, and a step says the output its reason announces',()=>{
  const rule='Architecture invariant 59042345766863 ("PRICE-001 cheapest([]) throws a RangeError.") is violated. Evidence: cheapest([]) returns undefined';
  assert.equal(readableFinding(rule),'Your rule PRICE-001 is broken: cheapest([]) returns undefined');
  assert.equal(readableText('Stopped. '+rule+'.'),'Stopped. Your rule PRICE-001 is broken: cheapest([]) returns undefined.');
  const rejected=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),repairs:[{round:1,cause:'Verifier',findings:[rule]}],
    events:[event('Working',9),event('Submitted',8),event('Verifying',7,'a/verifier'),event('Rejected',6,'a/verifier'),event('Working',5,'a/developer-repair-1')]})]}),NOW).outcomes[0]!;
  assert.equal(rejected.reviews![0]!.rule,'Rule PRICE-001: cheapest([]) throws a RangeError');
  assert.equal(rejected.reviews![0]!.evidence,'cheapest([]) returns undefined');
  assert.equal(readableFinding("Assignment admission is unresolved: It waits. (base 3494f309aa12)"),"Crucible could not use the Developer's report. It waits.");
  const reason=(finding:string)=>pipelineLanes({pipeline:[{name:'Checks',state:'failed',findings:[finding]}]} as never).flatMap(lane=>lane.steps)[0]!.reason;
  assert.equal(reason('unit did not pass (exit code 1). Its output ends:\nThis check ran in a clean checkout.\nTypeError: total is not a function\n1 test'),
    'unit did not pass (exit code 1). Its output ends: TypeError: total is not a function');
  assert.equal(reason('unit did not pass. Its output ends:\none\nlast words'),'unit did not pass. Its output ends: last words');
  assert.equal(reason('unit did not pass.\nmore'),'unit did not pass.');
});

test('a step that began after the last report counts from its own start, not from the queue',()=>{
  const view=goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),status:{state:'running',step:'Developer working',since:at(20)} as never,events:[event('Working',2)]})]}),NOW).outcomes[0]!;
  assert.deepEqual([view.step,view.since],['Developer working',at(2)]);
});

test('a delivery knows the main branch and whether origin has it, and looks again for a push that came later',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-dashboard-landing-')),repo=join(root,'repo'),remote=join(root,'remote.git'),git=new GitDelivery();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  await git.command(repo,'init','-b','main');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--allow-empty','-m','Initial');
  const sha=await git.command(repo,'rev-parse','HEAD');
  const landing=(data:DashboardData,exact=true)=>(data as unknown as {landing(repo:string,sha:string,target:string,exact:boolean):Promise<unknown>}).landing(repo,sha,'feature/8a',exact);
  const data=new DashboardData(join(root,'state'),'http://127.0.0.1:1');
  t.after(()=>data.close());
  assert.deepEqual(await landing(data),{main:'main'},'without a remote nothing is said about a push');
  await git.command(repo,'init','--bare',remote);
  await git.command(repo,'remote','add','origin',remote);
  await git.command(repo,'push','origin','main');
  assert.deepEqual(await landing(data),{main:'main',pushed:false},'main alone is not the target branch');
  assert.deepEqual(await landing(data,false),{main:'main'},'a squash merge has another commit');
  await git.command(repo,'push','origin','main:feature/8a');
  assert.deepEqual(await landing(data),{main:'main',pushed:false});
  // The remote branches are read once a minute.
  const seen=(data as unknown as {remotes:Map<string,{at:number}>}).remotes;
  seen.get(repo)!.at-=61_000;
  assert.deepEqual(await landing(data),{main:'main',pushed:true});
  // Git that does not answer says nothing, and is asked again. The same commit in another repository is another question.
  const other=join(root,'other');
  await git.command(root,'clone','--quiet','-b','main',remote,other);
  const inOther=(from:DashboardData,commit:string,target='gone')=>(from as unknown as {landing(repo:string,sha:string,target:string,exact:boolean):Promise<unknown>}).landing(other,commit,target,true);
  const missing='1'.repeat(40);
  assert.deepEqual(await inOther(data,missing),{main:'main'});
  assert.equal([...data.pushed.keys()].some(key=>key.includes(missing)),false);
  assert.deepEqual(await inOther(data,sha),{main:'main',pushed:false});
  // As long as the remote branches stand where they stood, an unpushed delivery costs no further search.
  const known=data.pushed.get(JSON.stringify([other,sha]));
  seen.get(other)!.at-=61_000;
  await inOther(data,sha);
  assert.equal(data.pushed.get(JSON.stringify([other,sha])),known);
});

test('the question after a Developer that kept ending says the time on the clock of this computer',()=>{
  const last=at(3),suggestions=[{id:'A1',label:'Run the Developer again',consequence:'It keeps the work.',amendment:'Go on.',recommended:true as const}];
  const need=dashboardView([goalView(goal({outcomes:[outcome({key:'a',ticket:ticket('24'),events:[event('NeedsOwner',1)],needs:{kind:'decision',id:'H1',reason:'Interrupted.',
    ask:{question:`The Developer's process ended 3 times without a result, last at ${last}. Run it again on the work it left?`,suggestions}}})]}),NOW)],context).needsYou[0]!.need!;
  const said=new Date(last).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
  assert.match(need.summary,new RegExp(`ended 3 times without a result, last at 27 Nov, ${said}\\. Run it again on the work it left\\?`));
});

test('a lone backtick does not turn the text between two pieces of code into code (rehearsal fault 420)',()=>{
  const names='`sum(list)`; `src/lists/mean.mjs` exporting `mean(list)`',plain='sum(list); src/lists/mean.mjs exporting mean(list)';
  assert.equal(plainLine(names),plain);
  assert.equal(plainLine('Add `the list, exporting '+names),'Add the list, exporting '+plain);
  assert.equal(plainLine('The list` exporting '+names),'The list exporting '+plain);
  assert.equal(readableText('Runs `git add` with `.`; `src/` and `.env` stay, and `Order`s.'),'Runs git add with “.”; src/ and .env stay, and Orders.');
});
