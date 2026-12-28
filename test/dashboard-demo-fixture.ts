// The dashboard with superagents, for the README's pictures, and the whole example that the static demo shows (scripts/dashboard-demo).
import type {DashboardView,GoalView,StepView} from '../src/dashboard/dashboard-model.ts';
import {withSuperagentDashboard} from '../src/dashboard/dashboard-superagent.ts';
import {windowLog} from '../src/superagent/superagent-log-page.ts';
import type {SuperagentAction,SuperagentRegistration} from '../src/superagent/superagent-queue.ts';
import {superagentPermissions} from '../src/superagent/superagent-queue.ts';
import {superagentReach} from '../src/superagent/superagent-reach.ts';
import {fixtureStates} from './dashboard-fixtures.ts';
import {rulesFixture} from './dashboard-rules-fixture.ts';
import {usageAmounts,type Team} from './usage-fixture.ts';

const spent={tokens:0,input:0,output:0,cached:0,cacheCreation:0,unknown:0,unreported:0,inFlight:0,usd:0,unknownCost:0,unpriced:0,unpricedModels:[],
  usageStatus:'complete' as const,costStatus:'complete' as const};

/** A demo state with an overall superagent in a Claude Code chat, a woken Codex one for a single project and some spend per goal. */
export function withSuperagents(state:DashboardView,now:number):DashboardView {
  const at=(minutes:number)=>new Date(now-minutes*60_000).toISOString();
  const limits={pickupMs:600_000,handlingMs:3_600_000,leaseMs:120_000,listeningMs:120_000};
  const on=['status','reports','watch','answer','recheck','restart','note'] as const;
  const registrations=([
    {name:'superagent',method:'superagent',events:['needs-owner','banner','goal-ended','idle','scheduled','escalation'],paused:false,lastEvent:'k3f9',
      lastWake:null,lastWakeResult:null,chat:{session:'crucible',failure:null},
      superagent:{name:'superagent',tool:'claude',createdBy:'owner',createdAt:at(9_000),permissions:[...on],ownerProjects:['*'],listening:false,lastHeartbeat:at(2),...limits}},
    {name:'rust-bot',method:'superagent',project:'rust-workbench',events:['needs-owner','goal-ended'],paused:false,lastEvent:'h7c2',lastWake:at(190),lastWakeResult:'completed',
      superagent:{name:'rust-bot',tool:'codex',createdBy:'owner',createdAt:at(5_000),permissions:[...on],listening:false,lastHeartbeat:at(188),...limits,
        waking:{limits:{minIntervalMs:60_000,runsPerHour:6,runsPerDay:24,maxRunMs:900_000},session:'5b1e6c1e-6a52-4c0e-9f0b-2f6f5d1c7a10',pausedReason:null,cooldownUntil:null}}},
  ] as Omit<SuperagentRegistration,'reach'>[]).map(entry=>({...entry,reach:superagentReach(entry)}));
  const log:SuperagentAction[]=[
    {id:3,time:at(26),superagent:'superagent',event:'k3f9',action:'answer',decision:'Use the proposed ruling.',reason:'The project already keeps totals in cents.',result:'handled',authority:'owner'},
    {id:2,time:at(95),superagent:'superagent',event:null,action:'intake',decision:null,reason:'The owner asked for it in the chat.',result:'handled',authority:'owner'},
    {id:1,time:at(188),superagent:'rust-bot',event:'h7c2',action:'complete',decision:null,reason:'Checked the delivered change.',result:'handled'},
  ];
  const event=(id:string,kind:'needs-owner'|'goal-ended',project:string,minutes:number,reason:string)=>({id,time:at(minutes),kind,project,goal:null,ticket:null,reason});
  const snapshot=windowLog({detectorHeartbeat:at(0),reachCheckedAt:at(0),registrations,
    schedules:[{name:'daily-health',registration:'superagent',cron:'0 9 * * *',note:'Review Crucible health.',paused:false,nextRun:at(-1_260),lastRun:at(180)}],
    events:[
      {event:event('p5d1','needs-owner','fixture-toolkit',3,'The Orchestrator asks a planning question.'),status:'claimed' as const,claim:{name:'superagent',since:at(2),until:at(-2)},registrations:['superagent']},
      {event:event('k3f9','needs-owner','fixture-toolkit',31,'A ticket needs an owner decision.'),status:'handled' as const,registrations:['superagent']},
      {event:event('h7c2','goal-ended','rust-workbench',192,'A goal was delivered.'),status:'handled' as const,registrations:['superagent','rust-bot']},
    ],log,permissions:superagentPermissions});
  const view=withSuperagentDashboard(structuredClone(state),snapshot);
  view.running.forEach((goal,index)=>{goal.spend??={...spent,tokens:310_000*(index+1),input:310_000*(index+1),usd:0.62*(index+1)};});
  return {...view,at:at(0)};
}

/** Every backend works in both projects of the demo, in different roles. */
const teams:Record<string,Team>={
  'expense-report':{orchestrator:['claude','claude-opus-5-6'],developer:['codex','gpt-6.2-sol'],verifier:['copilot','claude-opus-5-6'],triage:['claude','claude-opus-5-6']},
  'rates-service':{orchestrator:['codex','gpt-6.3-astra'],developer:['copilot','claude-sonnet-5-6'],verifier:['claude','claude-opus-5-6'],triage:['codex','gpt-6.3-astra']},
};
/** The test fixtures' names and rules, in words that fit an expense report. */
const words:[string,string][]=[['fixture-toolkit','expense-report'],['rust-workbench','rates-service'],['rust-bot','rates-bot'],['ledger-lab','rates-tool'],['ledger_lab','rates_tool'],
  ['the Stage 2 data path','the exchange rates'],['filing lag','publication time'],['effective-dated security identity','currency identity'],
  ['Execution must use a strictly later eligible observation.','A correction counts only from the time it was observed.'],
  ['Copy positions and quantities, cash, fills and USD portfolio value from Zipline’s public outputs.','Read totals only from the published report.'],
  ['A restored Assets value','A restored EUR rate'],['unrelated Revenue data','unrelated USD data']];

/** What the agents used on a hand-made goal, one row for each step they worked on, as the ledger would hold it. */
function usageRows(goal:GoalView,now:number){
  const rows:Record<string,unknown>[]=[],minute=60_000;
  const add=(step:StepView,ticket:string|undefined,round:number)=>{
    const role=step.name==='Planning'?'orchestrator':step.name==='Verifier'?'verifier':/^(Developer|Repair)/.test(step.name)?'developer':undefined;
    if(!role||!step.at||step.state==='todo')return;
    const from=Date.parse(step.at),running=step.state==='current',minutes=Math.max(1,((running?now:Date.parse(step.end??step.at))-from)/minute);
    const [provider,model]=teams[goal.project]![role]!,tokens=Math.round(minutes*20_000),{fresh,...amounts}=usageAmounts(provider,model,tokens,Math.round(tokens*.65)),status=running?'partly unknown':'complete';
    rows.push({day:step.at.slice(0,10),goal:goal.id,project:goal.project,...ticket?{ticket}:{},role,provider,model,effort:'medium',invocation:goal.id+'-'+(ticket??'')+'-'+rows.length,
      activity:role==='orchestrator'?'Planning':role==='verifier'?'Verification':round?'Repairs':'Implementation',startedAt:step.at,...running?{}:{finishedAt:new Date(from+minutes*minute).toISOString()},
      round,running,usageStatus:status,costStatus:status,unpriced:false,...amounts,version:'1.5.4',commandMs:Math.round(minutes*minute*.4),reads:{cached:amounts.cached,writes:amounts.writes,fresh,partial:running}});
  };
  for(const step of goal.pipeline)if(step.name==='Planning')add(step,undefined,0);
  for(const outcome of goal.outcomes){
    let round=0;
    for(const step of outcome.pipeline){if(/^Repair/.test(step.name))round++;add(step,outcome.key,round);}
  }
  return rows;
}

/** A busy day in two made-up projects: one of everything the dashboard shows, under names a visitor understands. */
export function demoState(now:number){
  const states=fixtureStates(now),busy=states.busy!,graph=states['split-graph']!;
  // The requests about rates files and this repair belong to the second project, so that both teams are at work.
  for(const goal of busy.running)if(['w1','p1','r2'].includes(goal.id))Object.assign(goal,{project:'rust-workbench',projectName:'rust-workbench'});
  const named=words.reduce((text,[from,to])=>text.replaceAll(from,to),JSON.stringify(
    withSuperagents({...busy,state:'~/crucible',running:[...graph.running,...busy.running],needsYou:[...graph.needsYou,...busy.needsYou]},now)));
  const view=JSON.parse(named) as DashboardView,goals=[...view.running,...view.needsYou,...view.drafts,...view.history];
  // A goal can stand in two lists; its use is recorded once.
  const rows=[...new Map(goals.map(goal=>[goal.id,goal])).values()].flatMap(goal=>usageRows(goal,now));
  for(const goal of goals){
    const own=rows.filter(row=>row.goal===goal.id),sum=(name:string)=>own.reduce((total,row)=>total+Number(row[name]),0),inFlight=own.filter(row=>row.running).length,status=inFlight?'partly unknown' as const:'complete' as const;
    if(own.length)goal.spend={...spent,tokens:sum('tokens'),input:sum('input'),output:sum('output'),cached:sum('cached'),cacheCreation:sum('writes'),usd:sum('usd'),inFlight,usageStatus:status,costStatus:status};
    if(goal.active)goal.workers=Object.entries(teams[goal.project]!).filter(([role])=>role!=='triage').map(([role,[cli,model]])=>({role,cli,model,reasoning:'medium'})) as NonNullable<GoalView['workers']>;
  }
  const projectDetails=Object.fromEntries(view.projects.map(({id})=>[id,{setup:{repo:'~/work/'+id,target:'main',
    tracker:id==='rates-service'?{type:'azure-devops',organization:'example',project:id}:{type:'github',repo:'example/'+id},
    roles:Object.entries(teams[id]!).filter(([role])=>role!=='triage').map(([role,[backend,model]])=>({role,backend,model,effort:'medium'})),
    checks:[{name:'lint',stage:'fast',executable:'npm'},{name:'test',stage:'full',executable:'npm'}],parallelism:'auto',maxRepairRounds:5,triage:{narrowingRounds:2},
    budgets:{},caseListRequired:false},readiness:[{line:'Ready: the repository, its checks and the agents were found.'}],rules:rulesFixture(now,id)}]));
  return {view,projectDetails,rows,teams};
}
