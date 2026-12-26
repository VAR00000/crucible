import './require-harness.ts';
import {escapedDefectSuggestion} from '../src/checks/check-resource-output.ts';
import {caseOutcome} from './case-fixture.ts';
import {assertCaseDispatch,caseTickets} from '../src/checks/case-dispatch.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {test,type TestContext} from 'node:test';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import childProcess,{spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {registerHooks} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CostLedger,costBanners,costLedgerFile,normalizedCostState,type CostScope} from '../src/checks/cost-budget.ts';
import {superagentReach} from '../src/superagent/superagent-reach.ts';
import {GitDelivery} from '../src/project/git.ts';
import {FactoryStore} from '../src/store.ts';
import {dashboardView,goalView,needOf,outcomeView,verdictView,type DashboardView,type GoalFacts,type TimedEvent} from '../src/dashboard/dashboard-model.ts';
import {DashboardData,measuredChecks} from '../src/dashboard/dashboard-data.ts';
import {rulesFacts,rulesFixture} from './dashboard-rules-fixture.ts';
import {rulesView} from '../src/dashboard/dashboard-rules.ts';
import {packageScript,readProjectRules,readProjectRulesSettled,rulesGitCalls,ruleChecks} from '../src/dashboard/dashboard-rules-data.ts';
import {terminalEvents} from '../src/work/temporal-workflow-reports.ts';
import {checkResults,liveRows,nowBoard,pipelineLanes,projectBlocks,projectGraph,statusHint,ticketFindings,trackerLinks} from '../tools/dashboard/view.js';
import {dashboardWarnings,readableWarning,superagentWarnings,warningSettleMs} from '../tools/dashboard/superagent-view.js';
import {addGateSetup,openTickets} from '../src/work/tickets.ts';
import {fakeTrackerTools} from './fake-tracker.ts';
import {fixtureStates} from './dashboard-fixtures.ts';
import {dashboardBanner,watchObservation,type WatchCandidate} from '../src/superagent/watch-events.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {collectStalls} from '../src/dashboard/dashboard-stall-data.ts';
import {fixtureGit,limits} from './superagent-fixture.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import type {TemporalReportSnapshot} from '../src/work/temporal-workflow-reports.ts';
import type {TicketStatus} from '../src/work/ticket-status.ts';
import {deliveryState} from '../src/project/delivery-start.ts';
import {openIntakeQuestion,retireIntake} from '../src/work/intake-workflow.ts';
import {NOW,at,ticket,event,outcome,goal,context,dependentRerunFixture} from './dashboard-facts.ts';

// Continued from dashboard-2.test.ts.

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
 assert.equal(readableWarning('No Crucible worker is running.',view),'No Crucible worker is running.');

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
  const worker='No Crucible worker is running for this state. Automatically restarting the Crucible worker.';
  const offline='The dashboard server is not answering. It starts again with the next factory command, or run crucible dashboard.';
  const view={...fixtureStates(NOW).idle!,at,banners:[temporal,worker,'Fixture warning']};
  const shown=()=>JSON.stringify(mount.items);
  dashboardWarnings(mount,warningElement,view,{now:NOW});
  assert.match(shown(),/Fixture warning/);
  assert.doesNotMatch(shown(),/Temporal|Crucible worker/);
  dashboardWarnings(mount,warningElement,view,{now:NOW+warningSettleMs});
  assert.match(shown(),/Temporal is not reachable/);
  assert.match(shown(),/No Crucible worker/);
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
  const worker='No Crucible worker is running for this state. To start it, run crucible run.';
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
  const waiting='No Crucible worker is running for this state. Waiting to retry the Crucible worker restart.';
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
  assert.equal(rule('1').name,'Invariant 1');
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
  // A numbered invariant is proved by a check named after it.
  facts.checks=[...facts.checks,{name:'Invariant 1 boundaries',kind:'check',tier:'fast',tool:'npx depcruise src'}];
  const view=rulesView(facts),rows=view.areas.flatMap(area=>area.rules);
  assert.equal(cell(view,'LEDGER-001','#151'),'held');
  assert.equal(view.health.checks.find(check=>check.name==='LEDGER-001 append test')!.failures,0);
  assert.equal(cell(view,'LEDGER-001','#146'),'sent-back');
  const one=rows.find(row=>row.id==='1')!;
  assert.equal(one.enforcement,'pending');
  assert.equal(one.check?.name,'Invariant 1 boundaries');
  assert.equal(view.health.checks.find(check=>check.name==='Invariant 1 boundaries')!.proves,'Invariant 1');
});

test('Rules Changes lists rule edits from history with their delivery, and verdicts that changed a rule (#989)',()=>{
  const now=Date.parse('2026-12-20T12:00:00Z'),{changes}=rulesFixture(now);
  assert.deepEqual(changes.map(change=>[change.rule,change.what,change.ticket]),[
    ['LEDGER-001','Edited.','#144'],['AUTH-001','Added.',undefined]]);
  assert.equal(changes[0]!.why,'Allow reversals for chargebacks');
});

test('the Rules data reads rules, scope typos, areas, history and package scripts from a real repository, and a check still named Rule N proves invariant N (#989)',async t=>{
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
  assert.deepEqual(readProjectRules({project,view:empty,now}),{problem:'Reading the invariants…',pending:true});
  const view=await readProjectRulesSettled({project,view:empty,now});
  assert.ok(!('problem' in view));
  // Later reads at the same tip start one Git process (the tip lookup), however often the short view cache expires.
  const before=rulesGitCalls();
  for(let round=1;round<=3;round++)assert.ok(!('problem' in readProjectRules({project,view:empty,now:now+round*11_000})));
  assert.equal(rulesGitCalls()-before,3);
  assert.deepEqual(view.areas.map(area=>[area.name,area.purpose,area.rules.map(rule=>rule.id)]),[
    ['Ledger','Money records stay correct.',['LEDGER-001','LEDGER-002']],
    ['Project-wide','Numbered invariants in ARCHITECTURE.md; each applies to every change unless it names a scope.',['1']]]);
  const rules=view.areas.flatMap(area=>area.rules);
  assert.deepEqual(rules.map(rule=>[rule.id,!!rule.scopeTypo,rule.enforcement]),[['LEDGER-001',false,'pending'],['LEDGER-002',true,'verifier'],['1',false,'pending']]);
  assert.equal(rules[0]!.text,'Never overwrite a posted entry; reverse it.');
  assert.deepEqual(view.changes.map(change=>[change.rule,change.what,change.why]),[
    ['LEDGER-002','Added.','Reversals for chargebacks'],['LEDGER-001','Edited.','Reversals for chargebacks'],
    ['1','Added.','Record the ledger rules'],['LEDGER-001','Added.','Record the ledger rules']]);
  assert.deepEqual(view.health.checks.map(check=>[check.name,check.tool,check.script,check.runs,check.failures]),[
    ['lint','npm.cmd run lint','eslint src',0,0],['LEDGER-001 test','npx vitest run',undefined,0,0],['Rule 1 boundaries','npx depcruise src',undefined,0,0]]);
  assert.deepEqual(view.health.checks.map(check=>check.proves),[undefined,'LEDGER-001','Invariant 1']);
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
  [['cover','coverage','fast','npx vitest run --coverage'],['mut','mutation','fast','npx stryker run'],['slow','check','full','sh it.sh'],['GitHub Actions','hosted CI','full','github-actions · build.yml']]);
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

test('usage report isolates installations, paginates without leaking paths and preserves provider accounting',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-usage-'));
  const ledger=new CostLedger(join(state,'report.sqlite'));
  t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
  const scope={state,project:'one',goal:'g',repository:'/private/repository',role:'developer' as const,ticket:'code'};
  const at='2026-12-01T00:00:00.000Z';
  ledger.record('other',{...scope,state:'elsewhere'},'codex',{},at,[{input:100}],undefined,undefined,true);
  ledger.record('codex',scope,'codex',{},at,[{input:100,output:5,cached:50,model:'unpriced'}],undefined,undefined,true);
  ledger.record('claude',scope,'claude',{},at,[{input:100,output:5,cached:50,cacheCreation:2}],undefined,undefined,true);
  ledger.record('copilot',scope,'copilot',{},at,[],undefined,undefined,true);
  ledger.record('live',scope,'copilot',{},at,[]);
  ledger.record('zero',scope,'copilot',{},at,[{input:0,output:0,cached:0,cacheCreation:0}],undefined,undefined,true);
  const page=ledger.usagePage(state,undefined,0,2);
  assert.ok(page.next);
  const rows=[...page.rows,...ledger.usagePage(state,undefined,page.next,10).rows];
  assert.equal(rows.length,5);
  assert.deepEqual(rows.map(row=>row.tokens),[105,157,null,null,0]);
  assert.equal(rows[0]!.usd,null);
  assert.equal(rows[2]!.usageStatus,'unknown');
  assert.equal(rows[3]!.running,true);
  assert.ok(!JSON.stringify(rows).includes('/private/repository'));
  assert.ok(!JSON.stringify(rows).includes(state));
});
