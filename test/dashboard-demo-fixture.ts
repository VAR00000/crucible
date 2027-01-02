// The dashboard with superagents, for the README's pictures, and the whole example that the static demo shows (scripts/dashboard-demo).
import {pullRequestWords,type PullRequestView} from '../src/contracts/pull-request.ts';
import type {DashboardView,GoalView,StepView} from '../src/dashboard/dashboard-model.ts';
import {withSuperagentDashboard} from '../src/dashboard/dashboard-superagent.ts';
import {windowLog} from '../src/superagent/superagent-log-page.ts';
import type {SuperagentAction,SuperagentRegistration} from '../src/superagent/superagent-queue.ts';
import {superagentPermissions} from '../src/superagent/superagent-queue.ts';
import {superagentReach} from '../src/superagent/superagent-reach.ts';
import {fixtureStates} from './dashboard-fixtures.ts';
import {rulesView,type RulesFacts} from '../src/dashboard/dashboard-rules.ts';
import {rules,rulesFacts} from './dashboard-rules-fixture.ts';
import type {Graph} from '../src/checks/knowledge.ts';
import {leanCli} from '../src/checks/lean.ts';
import {projectRecommendations} from '../src/project/recommendations.ts';
import type {Project} from '../src/project/project.ts';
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
    schedules:[{name:'daily-health',registration:'superagent',cron:'0 9 * * *',note:'Review Crucible health. Record any issues that need attention, or record that there are none. Change nothing.',paused:false,nextRun:at(-1_260),lastRun:at(180)}],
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
  // Crucible waits for a machine or a service by itself; what the owner has to do stands under Needs you.
  ["Waiting for the owner's capture of the Registry dataset (run rates-tool capture on the owner's machine)",'Waiting for another run that uses the same test database'],['Owner capture of the Registry dataset','Capture of the rates dataset'],
  ['Stopped after 3 repair rounds;','Stopped because the repair brought no progress;'],['after 3 repair rounds','after 1 repair round'],
  ['the median line follows the average line, it uses integer cents throughout, and the golden files cover an even count. Checks are scheduled for the Runner.','the report prints what the ticket asks for, in integer cents, and a test covers it.'],
  ['Row placed right after Expense spread','The report prints it'],['258.48 = 2843.25 / 11, matches the golden file','Matches the golden file'],['The row appears right after Expense spread','The report prints what the ticket asks for'],['The value is correct to the cent','Amounts are correct to the cent'],['0.00 when there are no transactions','A file without transactions works'],
  ['The change adds a budgets file and a new report column, which changes the data model','The header needs a count that no module keeps yet, which changes the data model'],['the change adds a budgets file and a new report column, which changes the data model','the header needs a count that no module keeps yet, which changes the data model'],
  ['One boundary publishes the financial result','Amounts are integer cents'],['No financial-result publication changed.','No amount changed.'],
  // expense-report is written in JavaScript and rates-service in TypeScript, which Recommendations tells by their files.
  ['registry.py','registry.js'],['registry_capture.py','registry_capture.js'],['summary.js','summary.ts'],['summary.test.js','summary.test.ts'],['money.js','money.ts'],['src/rates.js','src/rates.ts'],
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

function spendOf(rows:Record<string,unknown>[]){
  const sum=(name:string)=>rows.reduce((total,row)=>total+Number(row[name]),0),inFlight=rows.filter(row=>row.running).length,status=inFlight?'partly unknown' as const:'complete' as const;
  return {...spent,tokens:sum('tokens'),input:sum('input'),output:sum('output'),cached:sum('cached'),cacheCreation:sum('writes'),usd:sum('usd'),inFlight,usageStatus:status,costStatus:status};
}

/** The rules, checks and deliveries of the second project, under names of its own. */
const ratesWords:[RegExp,string][]=[[/LEDGER/g,'RATES'],[/ledger/g,'rates'],[/BILLING/g,'FEED'],[/billing/g,'feed'],[/AUTH/g,'ACCESS'],[/\bauth\b/g,'access'],[/invoices\.ts/g,'reader.ts'],[/#1(\d\d)\b/g,'#2$1'],
  [/Never overwrite a posted entry/g,'Never overwrite a published rate'],[/Corrections are new reversal entries/g,'Corrections are new entries'],[/Tax is computed once, when the invoice is issued/g,'A feed is read once for each day'],
  [/customer-data endpoint checks the caller owns the account/g,'endpoint checks that the caller may read the rates'],[/Partial refunds for annual plans/g,'Rates for a past date'],[/Invoice PDF endpoint/g,'Rates as CSV endpoint'],
  [/Manual rates adjustments/g,'Manual rate corrections'],[/Store customer VAT number/g,'Store the source of each rate'],[/reversal entries for chargebacks/g,'corrections by the source'],[/webhook/g,'feed'],[/Refunds add a reversal entry/g,'Corrections add an entry']];
const ratesRules=(now:number,id:string)=>JSON.parse(ratesWords.reduce((text,[from,to])=>text.replace(from,to),JSON.stringify(rulesView(rulesFacts(now,id,added('LEDGER-001 LatestEntryWins','proofs/Rates.lean · LatestEntryWins · test/rates/conformance.test.ts','BILLING-001 random files','test/reader.property.test.ts').concat(typeCheck)))))) as ReturnType<typeof rulesView>;

/** The second project is written in TypeScript, the first in JavaScript, so that the demo shows a type check in use and one with nothing to look at. */
const typeCheck:RulesFacts['checks'][number]={name:'type check',kind:'check',tier:'fast',tool:'npx tsc --noEmit'};

/** A Lean proof and a property test, each a check of its own that is named after its invariant. */
const added=(proof:string,lean:string,property:string,file:string):RulesFacts['checks']=>[
  {name:proof,kind:'Lean proof',tier:'fast',tool:lean},{name:property,kind:'property test',tier:'fast',tool:'node --test '+file}];
/** The first project's rules, with the one that #41 and #43 were sent back for. */
const expenseRules=(now:number,id:string)=>expenseWords.reduce((view,[from,to])=>JSON.parse(JSON.stringify(view).replaceAll(from,to)),
  rulesView({...rulesFacts(now,id,added('LEDGER-001 ReversalBalance','proofs/Ledger.lean · ReversalBalance · test/ledger/conformance.test.js','Invariant 1 random amounts','test/amounts.property.test.js')),checkLines:{'ARCHITECTURE.md':['check: test/corrections.test.js "a late correction"']},
    rules:[...rules,{index:3,rule:'**Availability controls every decision.** A correction counts only from the time it was observed. check: test/corrections.test.js "a late correction"'}]}));
const expenseWords=[['.test.ts','.test.js'],['invoices.ts','invoices.js'],['session.ts','session.js'],['Modules talk through their index file','Amounts are integer cents'],['No deep imports across modules.','They are rounded once, when they are printed.'],
  ['Every customer-data endpoint checks the caller owns the account','Every report checks that its reader may open the file'],['A session lasts at most 12 hours','A shared report closes after 12 hours'],
  ['when the invoice is issued','when the expense is entered'],['Partial refunds for annual plans','Refunds in the report'],['Invoice PDF endpoint','Report as PDF'],['Store customer VAT number','Store the VAT number of a shop'],['Back off webhook retries','Read a file again when it is locked']] as const;

/** What each project does not use yet, from the settings its other pages show. */
function demoRecommendations(id:string,team:Team){
  const check=(name:string,extra:object={})=>({name,kind:'test' as const,executable:'node',args:['--test'],...extra});
  const typescript=id==='rates-service';
  return projectRecommendations({config:{},checks:[check('test'),...(typescript?[check('type check',{executable:'npx',args:['tsc','--noEmit']})]:[]),check('lint'),check('coverage',{coverage:{report:'coverage/lcov.info'}}),check('mutation',{mutation:{maxSurvivors:0}}),
    check('Invariant 1 random amounts',{property:true}),{...check('Balance proof'),args:[leanCli]}] as Project['checks'],
  ciChecks:[{}] as unknown as NonNullable<Project['ciChecks']>,suggestions:id==='expense-report'?[{kind:'app evidence',tool:'capture script',installed:false}]:[],files:['.github/workflows/ci.yml',...(typescript?['tsconfig.json']:[])],tracker:id==='rates-service'?'azure-devops':'github',
  budgets:{},hostedDevelopers:false,invariants:true,indexed:true,decisions:true,models:Object.fromEntries(Object.entries(team).map(([role,[backend,model]])=>[role,{backend,model}])),
  installation:{superagent:true,ownSuperagent:false,owner:true,waking:false,schedules:true,council:false,reopen:'on',phone:true}});
}

/** What each project's documents say, around the rules that its page shows. */
function demoKnowledge(id:string,{areas}:ReturnType<typeof rulesView>):Graph&{target:string;evidence:Record<string,{name:string;result:'passed'|'failed';on:string}[]>}{
  const rates=id==='rates-service',nodes:Graph['nodes']=[],edges:Graph['edges']=[],evidence:Record<string,{name:string;result:'passed'|'failed';on:string}[]>={};
  const add=(id:string,type:Graph['nodes'][number]['type'],name:string,owner:string,path:string,text:string)=>{
    nodes.push({id,type,name,owner,path,text});
    if(owner)edges.push({from:owner,to:id,kind:type==='Area'?'contains':'owns'});
  };
  const link=(from:string,kind:string,to:string)=>edges.push({from,to,kind});
  add('project','Project',id,'','README.md',rates?'Exchange rates for the reports.':'Monthly reports from a file of receipts.');
  for(const {file,name,rules} of areas){
    const key=/^docs\/invariants\/(.+)\.md$/.exec(file)?.[1],owner=key?'area:'+key:'project';
    if(owner!=='project')add(owner,'Area',rates?key![0]!.toUpperCase()+key!.slice(1):name,'project',file,'');
    for(const rule of rules){
      add(rule.name,'Invariant',rule.name,owner,file,rule.text);
      if(rule.scope)nodes.at(-1)!.scope=rule.scope;
      for(const {name:check,kind,lastRun} of rule.bindings){
        const key='check:'+check;
        if(!nodes.some(node=>node.id===key)){
          add(key,'Check',check,'project','crucible.json','');
          if(kind==='property test')nodes.at(-1)!.property=true;
        }
        link(key,'tests',rule.name);
        if(lastRun)(evidence[rule.name]??=[]).push({name:check,result:lastRun.result,on:lastRun.on});
      }
    }
  }
  const [first,second,third]=(rates?['area:rates','area:feed','area:access']:['area:ledger','area:billing','area:auth']).map(area=>nodes.find(node=>node.id===area)),rule=(area?:string)=>nodes.find(node=>node.type==='Invariant'&&node.owner===area)!.id;
  const words=rates?['Rate store','Feed reader','Rates endpoint','Append corrected rates','Overwrite corrected rates','Ask for a past date','Correction']:
    ['Entry book','Receipt reader','Shared report','Correct by reversal','Edit entries in place','Print the monthly report','Reversal'];
  add('component:store','Component',words[0]!,first!.id,'ARCHITECTURE.md','Keeps every entry and how it came about.');
  add('component:reader','Component',words[1]!,second!.id,'ARCHITECTURE.md','Reads one file at a time and names the line of a mistake.');
  add('component:share','Component',words[2]!,third!.id,'ARCHITECTURE.md','Answers only a reader who may see the data.');
  add('ADR-0002','Decision',words[3]!,first!.id,'docs/adr/0002-corrections.md','A correction is a new entry, so that a report of last month can be printed again.');
  add('ADR-0001','Decision',words[4]!,first!.id,'docs/adr/0001-edit.md','A correction changed the entry itself.');
  nodes.at(-1)!.historical=true;
  add('journey:report','Journey',words[5]!,third!.id,'docs/journeys.md','The owner asks for one period and gets one page.');
  add('term:correction','Term',words[6]!,'project','GLOSSARY.md','A new entry that takes back an earlier one.');
  link('ADR-0002','supersedes','ADR-0001');link('ADR-0002','motivates',rule(first!.id));link('ADR-0002','shapes','component:store');
  link(rule(first!.id),'constrains','component:store');link(rule(second!.id),'constrains','component:reader');link(rule(third!.id),'constrains','component:share');
  link('component:reader','depends-on','component:store');link('component:share','depends-on','component:store');link('journey:report','exercises','component:share');
  // A Lean check names its rule, and the file it proves is the proof beside it.
  const proven=rule(first!.id)+(rates?' LatestEntryWins':' ReversalBalance');
  add('proof:'+proven,'Proof',proven,'project',rates?'proofs/Rates.lean':'proofs/Ledger.lean',rates?'A correction adds an entry, and the earlier ones stay as they were.':'An entry and its reversal add up to zero, whatever was posted in between.');
  link('proof:'+proven,'formalizes',rule(first!.id));
  const findings=nodes.filter(node=>node.type==='Invariant'&&!edges.some(edge=>edge.to===node.id&&edge.kind==='tests'))
    .map(node=>({id:node.id,level:'warn' as const,message:'No check linked.'}));
  return {commit:(rates?'7c41e9b':'3fa90d2').padEnd(40,'0'),target:'main',nodes,edges,findings,evidence};
}

/** Which request each of the superagent's events and decisions is about, by the id of the event or the row. */
const about:Record<string,{goal:string;outcome?:string}>={p5d1:{goal:'q1'},k3f9:{goal:'m1',outcome:'budgets'},h7c2:{goal:'usage-94'},1:{goal:'usage-94'},2:{goal:'b1'},3:{goal:'m1',outcome:'budgets'}};

/** A busy day in two made-up projects: one of everything the dashboard shows, under names a visitor understands. */
export function demoState(now:number){
  const states=fixtureStates(now),busy=states.busy!,graph=states['split-graph']!;
  // The requests about rates files and this repair belong to the second project, so that both teams are at work.
  for(const goal of busy.running)if(['w1','p1','r2'].includes(goal.id))Object.assign(goal,{project:'rust-workbench',projectName:'rust-workbench'});
  const named=words.reduce((text,[from,to])=>text.replaceAll(from,to),JSON.stringify(
    withSuperagents({...busy,state:'~/crucible',running:[...graph.running,...busy.running],needsYou:[...graph.needsYou,...busy.needsYou]},now)));
  const view=JSON.parse(named) as DashboardView,{events,log}=view.superagent!,goals=[...view.running,...view.needsYou,...view.drafts,...view.history];
  // This ticket added a property test: it passes on the change and fails on the version before it.
  const median=goals.flatMap(goal=>goal.outcomes).find(outcome=>outcome.ticket?.label==='#15')!.pipeline.find(step=>step.checkRuns)!.checkRuns!;
  median.push({name:'Invariant 1 random amounts',property:true,phase:'candidate',result:'passed',runMs:9_000},
    {name:'Invariant 1 random amounts',property:true,repeat:'on the old version',phase:'candidate',result:'failed',runMs:4_000});
  // What was settled without asking: planning's choices while the work runs, and a Developer's once its ticket is delivered.
  const chosen:Record<string,NonNullable<GoalView['choices']>>={m1:[{chose:'Budgets are saved as a CSV file with the columns category and amount',rejected:'A JSON file',undo:'hard'},
    {chose:'A new month starts with its full budget',rejected:'Carry what is left over into the next month',undo:'easy'}],
    h2:[{chose:'With an even number of expenses, the median is rounded up to the next cent',rejected:'Round it down',undo:'easy'}]};
  for(const goal of goals)if(chosen[goal.id])goal.choices=chosen[goal.id];
  // Three requests asked for a pull request: it comes after the delivery, it is still missing after one, and it is merged.
  const pulls:Record<string,PullRequestView>={m1:{state:'wanted'},h1:{state:'wanted'},h2:{state:'merged',number:'17',url:'https://github.com/example/expense-report/pull/17'}};
  for(const goal of goals){const pull=pulls[goal.id];if(pull)goal.pullRequest={...pull,...pullRequestWords(pull,!goal.active)};}
  // Hand-made tickets started with their first step, and were filed before it.
  for(const {outcomes} of goals)for(const outcome of outcomes)outcome.dispatchedAt??=outcome.pipeline.find(step=>step.at)?.at;
  for(const {event} of events)event.goal=about[event.id]!.goal;
  for(const row of log)Object.assign(row,about[row.id]);
  // A goal can stand in two lists; its use is recorded once.
  const rows=[...new Map(goals.map(goal=>[goal.id,goal])).values()].flatMap(goal=>usageRows(goal,now));
  for(const goal of goals){
    const own=rows.filter(row=>row.goal===goal.id);
    if(own.length)goal.spend=spendOf(own);
    for(const outcome of goal.outcomes){
      const work=own.filter(row=>row.ticket===outcome.key),rounds=[...new Set(work.map(row=>Number(row.round)))].filter(Boolean);
      if(work.length)outcome.spend={spend:spendOf(work),repairs:rounds.map(round=>({round,spend:spendOf(work.filter(row=>row.round===round))}))};
    }
    if(goal.active)goal.workers=Object.entries(teams[goal.project]!).filter(([role])=>role!=='triage').map(([role,[cli,model]])=>({role,cli,model,reasoning:'medium'})) as NonNullable<GoalView['workers']>;
  }
  const projectDetails=Object.fromEntries(view.projects.map(({id})=>[id,{setup:{repo:'~/work/'+id,target:'main',
    tracker:id==='rates-service'?{type:'azure-devops',organization:'example',project:id}:{type:'github',repo:'example/'+id},
    roles:Object.entries(teams[id]!).filter(([role])=>role!=='triage').map(([role,[backend,model]])=>({role,backend,model,effort:'medium'})),
    checks:[{name:'lint',stage:'fast',executable:'npm'},...(id==='rates-service'?[{name:'type check',stage:'fast',executable:'npx'}]:[]),{name:'test',stage:'full',executable:'npm'}],parallelism:'auto',maxRepairRounds:5,triage:{narrowingRounds:2},
    budgets:{},caseListRequired:false},recommendations:demoRecommendations(id,teams[id]!),readiness:[{line:'Ready: the repository, its checks and the agents were found.'}],rules:id==='rates-service'?ratesRules(now,id):expenseRules(now,id)}]));
  const knowledge=Object.fromEntries(view.projects.map(({id})=>[id,demoKnowledge(id,projectDetails[id]!.rules)]));
  return {view,projectDetails,knowledge,rows,teams};
}
