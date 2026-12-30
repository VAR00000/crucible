// A project with named and numbered rules, a scoped rule, a scope typo, a rule-named check, a pending test tag, coverage and
// mutation, and seven deliveries (one older than the 30-day window), for the Rules section (#989). The model test and the
// browser fixture both build it through the real rulesView.
import {namedInvariantIndex} from '../src/checks/architecture.ts';
import type {CheckRunView,DashboardView,GoalView,InvariantResult,OutcomeView,StepView} from '../src/dashboard/dashboard-model.ts';
import {rulesView,type RuleCheckFact,type RulesFacts} from '../src/dashboard/dashboard-rules.ts';
import type {Invariant} from '../src/checks/invariant-verdict.ts';

const DAY=86_400_000;
const named=(id:string,source:string,text:string,scope?:string[]):Invariant=>({index:namedInvariantIndex(id),id,source,rule:`**${id}** ${text}`,...(scope?{scope}:{})});
export const rules:Invariant[]=[
  named('LEDGER-001','docs/invariants/ledger.md','Never overwrite a posted entry. Corrections are new reversal entries.',['src/ledger/']),
  named('LEDGER-002','docs/invariants/ledger.md','Record who made every manual adjustment.',['src/ledger/']),
  named('BILLING-001','docs/invariants/billing.md','Tax is computed once, when the invoice is issued.',['src/billing/invoices.ts']),
  named('AUTH-001','docs/invariants/auth.md','Every customer-data endpoint checks the caller owns the account.',['src/api/']),
  named('AUTH-003','docs/invariants/auth.md','A session lasts at most 12 hours.',['src/auth/session.ts']),
  {index:1,rule:'**Modules talk through their index file.** No deep imports across modules.'},
];
const index=(id:string)=>rules.find(rule=>(rule.id??String(rule.index))===id)!.index;
export const checks:RuleCheckFact[]=[
  {name:'lint',kind:'check',tier:'fast',tool:'npm run lint',scriptName:'lint',script:'eslint src --max-warnings 0'},
  {name:'LEDGER-001 append test',kind:'check',tier:'fast',tool:'npx vitest run test/ledger/append.test.ts'},
  {name:'coverage',kind:'coverage',tier:'fast',tool:'npx vitest run --coverage',coverage:{minLines:80}},
  {name:'mutation',kind:'mutation',tier:'fast',tool:'npx stryker run',mutation:{maxSurvivors:1}},
  {name:'integration',kind:'check',tier:'full',tool:'./scripts/integration.sh'},
  {name:'GitHub Actions',kind:'hosted CI',tier:'full',tool:'github-actions · ci.yml'},
];

type Status=InvariantResult['status'];
interface Round {fail?:string[];verdict:Record<string,Status>;evidence?:Record<string,string>}
interface Delivery {key:string;label:string;title:string;daysAgo:number;rounds:Round[];out:string[];flaky?:string[];
  coverage?:number;survivors?:number;noMutation?:true}
const deliveries:Delivery[]=[
  {key:'refunds',label:'#151',title:'Partial refunds for annual plans',daysAgo:0.2,out:['AUTH-001','AUTH-003'],coverage:84,survivors:0,
    rounds:[{fail:['LEDGER-001 append test'],verdict:{'LEDGER-001':'held','LEDGER-002':'held','BILLING-001':'held','1':'held'}},
      {verdict:{'LEDGER-001':'held','LEDGER-002':'held','BILLING-001':'held','1':'held'},evidence:{'LEDGER-001':'Refunds add a reversal entry.'}}]},
  {key:'pdf',label:'#149',title:'Invoice PDF endpoint',daysAgo:1,out:['LEDGER-001','LEDGER-002','AUTH-003'],coverage:83,survivors:1,flaky:['integration'],
    rounds:[{verdict:{'BILLING-001':'held','AUTH-001':'held','1':'held'}}]},
  {key:'adjust',label:'#147',title:'Manual ledger adjustments',daysAgo:3,out:['AUTH-001','AUTH-003'],coverage:82,survivors:0,
    rounds:[{verdict:{'LEDGER-001':'held','LEDGER-002':'violated','BILLING-001':'held','1':'held'},evidence:{'LEDGER-002':'The adjustment row has no author.'}},
      {verdict:{'LEDGER-001':'held','LEDGER-002':'held','BILLING-001':'held','1':'held'}}]},
  {key:'vat',label:'#146',title:'Store customer VAT number',daysAgo:9,out:['AUTH-003'],coverage:81,survivors:0,
    rounds:[{verdict:{'LEDGER-001':'held','LEDGER-002':'violated','BILLING-001':'held','AUTH-001':'held','1':'held'}},
      {verdict:{'LEDGER-001':'held','LEDGER-002':'held','BILLING-001':'held','AUTH-001':'held','1':'held'}}]},
  {key:'reversal',label:'#144',title:'Allow reversal entries for chargebacks',daysAgo:12,out:['AUTH-001','AUTH-003'],coverage:80,noMutation:true,
    rounds:[{verdict:{'LEDGER-001':'changed','LEDGER-002':'held','BILLING-001':'held','1':'held'},evidence:{'LEDGER-001':'Corrections are now reversal entries.'}}]},
  {key:'webhooks',label:'#141',title:'Back off webhook retries',daysAgo:20,out:['LEDGER-001','LEDGER-002','AUTH-001','AUTH-003'],coverage:80,noMutation:true,
    rounds:[{verdict:{'BILLING-001':'held','1':'held'}}]},
  {key:'old',label:'#120',title:'Ledger export',daysAgo:40,out:['AUTH-001','AUTH-003'],coverage:79,noMutation:true,
    rounds:[{verdict:{'LEDGER-001':'held','LEDGER-002':'violated','BILLING-001':'held','1':'held'}},{verdict:{'LEDGER-001':'held','LEDGER-002':'held','BILLING-001':'held','1':'held'}}]},
];

function outcome(delivery:Delivery,now:number,more:RuleCheckFact[]):OutcomeView{
  const end=now-delivery.daysAgo*DAY;
  const pipeline:StepView[]=[];
  delivery.rounds.forEach((round,number)=>{
    const at=new Date(end-(delivery.rounds.length-number)*3_600_000).toISOString();
    pipeline.push({name:number?`Developer · repair ${number}`:'Developer',state:'done',at});
    const runs:CheckRunView[]=[...checks,...delivery.daysAgo<10?more:[]].filter(check=>check.kind!=='hosted CI'&&(check.kind!=='mutation'||!delivery.noMutation)).map(check=>{
      const failed=round.fail?.includes(check.name);
      return {name:check.name,...(check.kind==='property test'?{property:true as const}:{}),phase:'candidate',result:failed?'failed':'passed',runMs:check.tier==='full'?400_000:20_000,
        ...(check.kind==='coverage'&&!failed?{measured:{coverage:{lines:delivery.coverage??null,minimum:80,format:'lcov'}}}:{}),
        ...(check.kind==='mutation'&&!failed?{measured:{mutation:{survivors:delivery.survivors??0}}}:{})};
    });
    pipeline.push({name:'Checks',state:round.fail?'failed':'done',at,end:at,checkRuns:runs});
    if(round.fail)return;
    pipeline.push({name:'CI · GitHub Actions',state:'done',at,end:at,ciPassed:true});
    const invariants:InvariantResult[]=Object.entries(round.verdict).map(([id,status])=>({index:index(id),status,name:id,
      ...(round.evidence?.[id]?{evidence:round.evidence[id]}:{})}));
    const pass=!Object.values(round.verdict).includes('violated');
    pipeline.push({name:'Verifier',state:pass?'done':'failed',at,end:at,verdict:{pass,summary:pass?'Passed.':'Rejected.',points:[],followUps:[],details:[],invariants,
      outOfScope:delivery.out.map(id=>({index:index(id),scope:rules.find(rule=>rule.id===id)?.scope??[]}))}});
  });
  const last=pipeline.findLast(step=>step.verdict)!.verdict!;
  return {key:delivery.key,title:delivery.title,ticket:{label:delivery.label,url:'https://example.test/'+delivery.label.slice(1),title:delivery.title},
    state:'delivered',step:'Delivered',rounds:delivery.rounds.length,reviewRounds:delivery.rounds.filter(round=>!round.fail).length,
    deliveredAt:new Date(end).toISOString(),commit:{sha:delivery.key.padEnd(40,'0').replace(/[^a-f0-9]/g,'a')},
    pipeline,repairs:[],invariants:last.invariants,invariantsOutOfScope:last.outOfScope,
    checkTime:{over:[],flaky:delivery.flaky??[]},...(delivery.noMutation?{mutation:'not configured' as const}:{})} as OutcomeView;
}

export function rulesFixtureView(now:number,project='billing',more:RuleCheckFact[]=[]):Pick<DashboardView,'running'|'needsYou'|'history'>{
  const history=deliveries.map(delivery=>({id:'goal-'+delivery.key,project,projectName:'billing-api',title:delivery.title,
    tickets:[],state:'delivered',step:'Delivered',rounds:1,pipeline:[],outcomes:[outcome(delivery,now,more)],actions:[],active:false,needsYou:false}) as unknown as GoalView);
  return {running:[],needsYou:[],history};
}

/** `more`: checks that the project added ten days ago. */
export function rulesFacts(now:number,project='billing',more:RuleCheckFact[]=[]):RulesFacts{
  return {project,now,rules,checks:[...checks.slice(0,2),...more,...checks.slice(2)],view:rulesFixtureView(now,project,more),
    areas:[{file:'docs/invariants/ledger.md',title:'Ledger',purpose:'Money records stay correct and auditable.'},
      {file:'docs/invariants/auth.md',title:'Access'}],
    warnings:[],scopeTypos:[index('BILLING-001')],
    contract:[{id:'AUTH-001',status:'pending',tag:'AUTH-001'}],
    changes:[{at:new Date(now-12*DAY).toISOString(),commit:'reversal'.padEnd(40,'0').replace(/[^a-f0-9]/g,'a'),subject:'Allow reversals for chargebacks',
      added:[],edited:['LEDGER-001'],removed:[]},
    {at:new Date(now-25*DAY).toISOString(),commit:'f'.repeat(40),subject:'Guard customer data',added:['AUTH-001'],edited:[],removed:[]}],
    scriptsAt:{}};
}

export const rulesFixture=(now:number,project='billing')=>rulesView(rulesFacts(now,project));
