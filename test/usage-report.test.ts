import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {globalConfigFile} from '../src/platform/state-home.ts';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {dashboardFixturePort} from './dashboard-fixtures.ts';
import {FactoryStore} from '../src/store.ts';
import {CostLedger,costLedgerFile,normalizedCostState} from '../src/checks/cost-budget.ts';
import type {GoalView} from '../src/dashboard/dashboard-model.ts';
import {queueRow} from '../tools/dashboard/view.js';
import {prepareUsage,quantile,previousUsage,ticketUsage,usageDates,usageQuery,usageReport,usageSelection,usageSignals,usageSlots,type UsageRow} from '../src/dashboard/dashboard-usage.ts';
import {parseUsageReport,resolveUsageReport,usageHistoryStart} from '../src/checks/usage-report.ts';
import {keepPlannedSizes,validateIntakeReply} from '../src/work/planning.ts';

test('planned ticket size survives a single brief and a split plan without requiring it on historical replies',()=>{
  const brief={outcome:'Support labels',acceptance:['The label is shown'],dependencies:[]};
  const reply={message:'Ready',ready:true,notes:'',start:true,brief};
  const plan=[{...brief,key:'labels',covers:[0],size:'S'}];
  assert.equal(Reflect.get(validateIntakeReply({...reply,brief:{...brief,size:'M'}},false).brief!,'size'),'M');
  assert.equal(Reflect.get(validateIntakeReply({...reply,plan},false).plan![0]!,'size'),'S');
  assert.equal(Reflect.get(validateIntakeReply(reply,false).brief!,'size'),undefined);
  // Only the report reads the size: a wrong one must not cost another planning turn.
  assert.equal('size' in validateIntakeReply({...reply,plan:[{...plan[0],size:'Huge'}]},false).plan![0]!,false);
});

test('planning a started ticket again keeps the size it was estimated at',()=>{
  const item=(key:string,size?:'S'|'L')=>({key,outcome:key,acceptance:['a'],covers:[0],dependencies:[],size});
  const brief={outcome:'o',acceptance:['a'],dependencies:[]};
  const before={brief:{project:'p',...brief,size:'S' as const},plan:[item('a','S'),item('b')]};
  const next={brief:{project:'p',...brief,size:'L' as const},plan:[item('a','L'),item('b','L'),item('c','L')]};
  assert.deepEqual(keepPlannedSizes(before,next),next,'a draft may still change');
  const kept=keepPlannedSizes({...before,deliveryStartAt:1},next);
  assert.equal(kept.brief!.size,'S');
  assert.deepEqual(kept.plan!.map(entry=>entry.size),['S','L','L']);
});

const at=(day:number,time='00:00')=>`2026-12-${String(day).padStart(2,'0')}T${time}:00.000Z`;
/** One recorded run of ticket "a", with what a test changes. */
const row=(extra:Partial<UsageRow>={}):UsageRow=>({day:'2026-12-10',project:'p',goal:'g',ticket:'a',role:'developer',model:'one',provider:'claude',effort:'high',activity:'Implementation',invocation:'run',round:0,
  startedAt:at(10,'01:00'),finishedAt:at(10,'01:10'),workedMs:undefined,resumedAt:undefined,version:undefined,commandMs:undefined,interrupted:undefined,parallel:undefined,unpriced:false,tokens:200,usd:1,input:100,cached:60,writes:20,output:20,
  reads:undefined,usageStatus:'complete',costStatus:'complete',running:false,...extra});
/** A goal with ticket "a", with what a test changes on the ticket. */
const goal=(extra:Record<string,unknown>={},id='g')=>({id,project:'p',title:'Goal '+id,outcomes:[{key:'a',title:'Ticket',state:'delivered',step:'Delivered',rounds:0,plannedSize:'M',repairs:[],
  dispatchedAt:at(10,'00:55'),deliveredAt:at(10,'02:00'),reviews:[{review:1,summary:'',by:'Verifier',pass:true,at:at(10,'01:10'),end:at(10,'01:20')}],pipeline:[],...extra}]}) as unknown as GoalView;
const word=(goal:GoalView,outcome:GoalView['outcomes'][number])=>queueRow(goal,outcome).status;
const prepare=(rows:UsageRow[],goals:GoalView[]=[],now=Date.parse(at(10,'12:00')))=>prepareUsage(rows,{running:[],needsYou:[],history:goals},now,word);
const span:[string,string]=['2026-12-10','2026-12-10'];
const settings={historyDays:0,comparisonDays:60,minimumSamples:8,outlierMultiple:2,verificationShare:.55};
/** The report of a query as the page asks for it. */
const ask=(prepared:ReturnType<typeof prepare>,query:Record<string,string>={})=>usageReport(prepared,usageQuery(new URLSearchParams({period:'Today',...query}),prepared.now),settings);
const tab=<T extends object>(report:{body:object})=>report.body as T;

test('period totals count each use on its day, and a delivered ticket keeps its whole direct use',()=>{
  const rows=[row({day:'2026-11-30',startedAt:'2026-11-30T23:50:00.000Z',finishedAt:'2026-12-01T00:00:00.000Z',tokens:800}),row(),
    row({role:'orchestrator',ticket:undefined,invocation:'plan',activity:'Planning',tokens:300})];
  const result=usageSelection(prepare(rows,[goal()]),span);
  assert.equal(result.total.tokens,500,'planning counts once, and November stays in November');
  assert.equal(result.direct,1000,'the lifetime of the ticket, without the goal’s planning');
  assert.equal(result.effective,500);
  assert.equal(usageSelection(prepare(rows),['2026-11-01','2026-12-31'],{role:'developer'}).total.runs,1,'a run on two days is one invocation');
  assert.equal(usageSelection(prepare(rows,[goal()]),span,{role:'developer'}).total.tokens,200);
  assert.equal(usageSelection(prepare(rows,[goal()]),span,{role:'orchestrator'}).delivered.length,0);
  for(const other of [{step:'Superseded'},{step:'Already satisfied'},{handLandingNotice:'Landed by hand'}])
    assert.equal(usageSelection(prepare(rows,[goal(other)]),span).delivered.length,0);
  assert.equal(usageSelection(prepare(rows),span).effective,null,'no delivery, no ratio');
});

test('deliveries follow the filters, also one without recorded use, and every average counts only what is known',()=>{
  const rejected={review:1,summary:'',by:'Verifier',pass:false,at:at(10,'01:10'),end:at(10,'01:20')};
  const other={...goal({rounds:2,reviews:[rejected]},'h'),project:'q'} as GoalView,silent=goal({rounds:4,reviews:[]},'i');
  const prepared=prepare([row(),row({goal:'i',invocation:'i',tokens:50,usd:4})],[goal(),other,silent]);
  const goals=(filters={})=>usageSelection(prepared,span,filters).delivered.map(ticket=>ticket.goal);
  assert.deepEqual(goals(),['g','h','i']);
  assert.deepEqual(goals({project:'q'}),['h']);
  assert.deepEqual(goals({project:'p'}),['g','i']);
  assert.deepEqual([goals({project:'q',size:'M'}),goals({project:'q',size:'S'}),goals({project:'q',role:'developer'})],[['h'],[],[]]);
  const all=usageSelection(prepared,span),known=[row().tokens!,50],cost=[row().usd!,4];
  assert.deepEqual([all.firstKnown,all.first,all.verified,all.repairs],[2,.5,.5,2]);
  assert.deepEqual([all.measured,all.direct,all.directCost],[2,(known[0]!+known[1]!)/2,(cost[0]!+cost[1]!)/2]);
});

test('a delivered ticket stays delivered when its issue is run again, and a repeated goal counts once',()=>{
  const issue={ticket:{label:'#7',url:'https://example.invalid/issues/7',title:'Ticket'}};
  const first=goal(issue),again=goal({...issue,state:'stopped',step:'Stopped',deliveredAt:undefined},'later');
  const prepared=prepareUsage([row(),row({goal:'later',invocation:'later',tokens:50})],{running:[],needsYou:[again],history:[again,first,first]},Date.parse(at(10,'12:00')),word);
  const {delivered,effective,direct}=usageSelection(prepared,span);
  assert.deepEqual([delivered.map(ticket=>ticket.goal),effective,direct],[['g'],250,200]);
  assert.deepEqual(prepared.rows.map(entry=>entry.status),['Delivered','Stopped']);
});

test('unknown, unpriced and running use is never shown as zero or as a full total',()=>{
  const total=(...rows:UsageRow[])=>usageSelection(prepare(rows),span).total;
  const unknown=total(row({tokens:null,usd:null,usageStatus:'unknown',costStatus:'unknown'}));
  assert.deepEqual([unknown.tokens,unknown.usd,unknown.partial.tokens,unknown.partial.usd,unknown.measured],[null,null,true,true,0]);
  assert.equal(total(row({tokens:0,usd:0})).tokens,0,'a measured zero stays zero');
  const unpriced=total(row({usd:null,costStatus:'unknown'}),row({invocation:'other'}));
  assert.deepEqual([unpriced.tokens,unpriced.partial.tokens,unpriced.usd,unpriced.partial.usd,unpriced.priced],[400,false,1,true,1]);
  assert.equal(total(row({running:true})).partial.tokens,true);
  assert.equal(total(row(),row({invocation:'old',startedAt:undefined,finishedAt:undefined})).partial.minutes,true);
  assert.equal(usageSelection(prepare([row({usageStatus:'partly unknown'})],[goal()]),span).delivered[0]!.tokens,null,'an incomplete ticket is left out of direct averages');
});

test('a ticket has the status in Usage that every other page shows, and a ready report is no stop',()=>{
  const states:Record<string,unknown>[]=[{state:'delivered',step:'Superseded'},{state:'delivered',step:'Delivered'},{state:'delivered',step:'Delivered (landed by hand)'},
    {state:'delivered',step:'Delivered (not verified)'},{state:'stopped',step:'Report ready'},{state:'stopped',step:'Cancelled'},{state:'stopped',step:'Stopped'},
    {state:'finished',step:'No change'},{state:'running',step:'Developer'},{state:'waiting',step:'Paused',paused:true},{state:'waiting',step:'Waiting for the provider limit'},
    {state:'waiting',step:'Waiting for your decision',needsYou:true},{state:'blocked',step:'Blocked'},{state:'blocked',step:'Crucible fault',fault:true},{state:'queued',step:'Queued'},{state:'held',step:'Not started'}];
  const seen=states.map(extra=>{
    const goals=[goal(extra)],prepared=prepare([row()],goals),status=prepared.rows[0]!.status;
    assert.equal(status,queueRow(goals[0]!,goals[0]!.outcomes[0]!).status,JSON.stringify(extra));
    return status;
  });
  for(const name of ['Superseded','Report ready','Paused','Blocked','Delivered'])assert.ok(seen.includes(name),name+': '+seen);
  assert.ok(seen.some(name=>/you/.test(name)),seen.join(', '));
  const titles=(extra:Record<string,unknown>)=>usageSignals(prepare([row()],[goal(extra)]),prepare([row()],[goal(extra)]).rows,settings).map(signal=>signal.title);
  assert.ok(titles({state:'stopped',step:'Stopped'}).includes('Stopped without delivery'));
  assert.ok(!titles({state:'stopped',step:'Report ready'}).includes('Stopped without delivery'));
});

test('a median of two values is between them, and the slowest stays one that happened',()=>{
  assert.equal(quantile([540,60]),300);
  assert.equal(quantile([3,1,2,null]),2);
  assert.equal(quantile([60,540],.95),540);
  assert.equal(quantile([null]),null);
});

test('a first pass, a first verification, a repeated review and a run’s outcome come from recorded verdicts',()=>{
  const verdict=(by:string,pass:boolean,from:string,to:string)=>({by,pass,at:at(10,from),end:at(10,to)});
  const failed=goal({rounds:1,reviews:[verdict('Checks',false,'01:10','01:12'),verdict('Verifier',true,'01:30','01:40')]});
  const checked=usageSelection(prepare([row()],[failed]),span);
  assert.deepEqual([checked.first,checked.verified],[0,1],'a failed check before the first review spoils only the first pass');
  const twice=goal({rounds:1,reviews:[verdict('Verifier',false,'01:10','01:20'),verdict('Verifier',true,'01:40','01:50')]});
  const review=(id:string,from:string,to:string,extra={})=>row({role:'verifier',activity:'Verification',invocation:id,startedAt:at(10,from),finishedAt:at(10,to),...extra});
  const {rows}=prepare([review('first','01:10','01:19'),review('second','01:40','01:49',{round:1}),review('cut','01:41','01:42',{round:1,interrupted:true}),row(),
    row({invocation:'old',startedAt:undefined,finishedAt:undefined}),row({invocation:'now',running:true,finishedAt:undefined})],[twice]);
  assert.deepEqual(rows.map(entry=>[entry.activity,entry.outcome]),[['Verification','Rejected'],['Re-verification','Accepted'],['Re-verification','Interrupted'],
    ['Implementation','Completed'],['Implementation','Unknown'],['Implementation','Running']]);
  assert.equal(prepare([review('check-repair','01:30','01:39',{round:1})],[failed]).rows[0]!.activity,'Verification','a repair of a failed check is not an earlier review');
  assert.equal(usageSelection(prepare([row()],[goal({reviews:[]})]),span).first,null,'no recorded review, no claim');
});

test('a ticket with nothing recorded reads as unknown, not as free, and as zero only beside its goal’s recorded work',()=>{
  const used=(rows:UsageRow[])=>{const {direct,shared}=ticketUsage(prepare(rows,[goal()]),'g','a');return [direct.tokens,direct.usd,shared.tokens,shared.usd];};
  assert.deepEqual(used([]),[null,null,null,null]);
  assert.deepEqual(used([row({ticket:undefined})]),[0,0,200,1]);
  assert.deepEqual(used([row()]),[200,1,0,0]);
});

test('a total that misses some use says so wherever it is given',()=>{
  const lost=row({invocation:'lost',role:'verifier',usageStatus:'unknown',costStatus:'unknown',tokens:null,usd:null});
  type Part={value:number|null;partial:boolean};
  const body=tab<{ring:(Part&{name:string})[];activity:Part[];trend:{keys:(Part&{floors:boolean[]})[]};hours:{cells:Part[]};cards:{priorPartial:{tokens:boolean;usd:boolean}};signals:{partial:boolean}[]}>(
    ask(prepare([row(),lost,row({day:'2026-12-09',startedAt:at(9,'01:00'),finishedAt:at(9,'01:10'),usageStatus:'partly unknown',invocation:'before'})])));
  assert.deepEqual(body.ring.map(({name,partial})=>[name,partial]),[['developer',false],['verifier',true]]);
  assert.ok(body.activity.some(entry=>entry.partial)&&body.trend.keys.some(key=>key.partial&&key.floors.includes(true)));
  assert.deepEqual([body.hours.cells.map(cell=>cell.partial),body.cards.priorPartial],[[true],{tokens:true,usd:false,minutes:false}]);
});

test('a stream of the usage flow that misses some use says so',()=>{
  const {flow}=tab<{flow:{partial:boolean}[]}>(ask(prepare([row({usageStatus:'partly unknown'})])));
  assert.deepEqual(flow.map(stream=>stream.partial),[true]);
});

test('hours tell a period without start times from one without a measured value',()=>{
  const hours=(extra:Partial<UsageRow>)=>tab<{hours:{timed:boolean;cells:unknown[]}}>(ask(prepare([row(extra)]))).hours;
  const unmeasured=hours({tokens:null,usageStatus:'unknown'});
  assert.deepEqual([unmeasured.timed,unmeasured.cells],[true,[]]);
  assert.equal(hours({startedAt:undefined,finishedAt:undefined}).timed,false);
});

test('projects stand in the order of the measure that is shown',()=>{
  const prepared=prepare([row({tokens:900,usd:1}),row({project:'q',goal:'h',invocation:'q',tokens:100,usd:5,finishedAt:at(10,'03:00')}),
    row({project:'r',goal:'i',invocation:'r',tokens:500,usd:3,finishedAt:at(10,'02:00')})]);
  const order=(metric:string)=>tab<{projects:{id:string}[]}>(ask(prepared,{metric})).projects.map(({id})=>id).join('');
  assert.deepEqual([order('tokens'),order('usd'),order('minutes')],['prq','qrp','qrp']);
});

test('elapsed time, agent time, tests, waiting and side by side agents stay apart',()=>{
  const ticket=goal({dispatchedAt:at(10,'01:00'),deliveredAt:at(10,'02:00'),pipeline:[{name:'Checks',at:at(10,'01:10'),end:at(10,'01:15')},{name:'Waited for you',owner:true,at:at(10,'01:30'),end:at(10,'01:50')}]});
  const review=(invocation:string,extra={})=>row({invocation,role:'verifier',startedAt:at(10,'01:15'),finishedAt:at(10,'01:20'),...extra});
  const runs=[row(),review('x'),review('y'),review('x',{model:'two'})];
  const {elapsed,agent,tests,owner,waiting,peak}=prepare(runs,[ticket]).history[0]!;
  assert.deepEqual({elapsed,agent,tests,owner,waiting,peak},{elapsed:60,agent:20,tests:5,owner:20,waiting:20,peak:2});
  assert.equal(prepare([...runs,row({invocation:'z',startedAt:undefined,finishedAt:undefined})],[ticket]).history[0]!.waiting,null,'an unknown run time leaves the rest unknown');
  assert.equal(usageSelection(prepare([row({running:true,finishedAt:undefined})],[],Date.parse(at(10,'01:30'))),span).total.minutes,30);
});

test('only the review that gave the verdict carries it, and an unknown time stays unknown',()=>{
  const review=(invocation:string,from:string,to:string,extra={})=>row({role:'verifier',activity:'Verification',invocation,startedAt:at(10,from),finishedAt:at(10,to),...extra});
  const rejected=goal({state:'running',deliveredAt:undefined,reviews:[{review:1,summary:'',by:'Verifier',pass:false,at:at(10,'01:10'),end:at(10,'01:30')}]});
  const {rows}=prepare([review('lost','01:10','01:15'),review('again','01:16','01:29',{activity:'Recovery'}),review('second','01:17','01:28',{activity:'Parallel review',parallel:true})],[rejected]);
  assert.deepEqual(rows.map(entry=>entry.outcome),['Completed','Rejected','Completed']);
  assert.equal(prepare([row(),row({invocation:'old',startedAt:undefined,finishedAt:undefined})],[goal()]).history[0]!.agent,null);
});

test('deliveries count from the first recorded day, and Efficiency says what nobody measured',()=>{
  const old=Array.from({length:9},(_,index)=>goal({dispatchedAt:at(2),deliveredAt:at(3)},'old'+index)),begun=goal({dispatchedAt:at(9)},'begun');
  const {delivered,effective,measured,direct}=usageSelection(prepare([row(),row({goal:'begun',invocation:'rest',tokens:50})],[goal(),begun,...old]),['0001-01-01','2026-12-10']);
  assert.deepEqual([delivered.map(ticket=>ticket.goal),effective,measured,direct],[['g','begun'],125,1,200],'the ticket that began earlier has only a part of its use');
  const mixed=prepare([row({tokens:100}),row({role:'verifier',invocation:'review',tokens:null,usd:9,usageStatus:'partly unknown'})],[goal()]);
  const [own]=usageSelection(mixed,span,{role:'developer'}).delivered;
  assert.deepEqual([own!.tokens,own!.usd,own!.agent],[100,1,10],'a filter leaves the runs it hides out, measured or not');
  const unknown={tokens:null,usd:null,usageStatus:'unknown' as const,costStatus:'unknown' as const};
  const report=ask(prepare([row({...unknown,interrupted:true})],[goal()]),{tab:'Efficiency'});
  const {efficiency}=tab<{efficiency:{interrupted:object;stopped:object;review:object;comparison:{count:number;measured:number}[]}}>(report);
  assert.deepEqual([efficiency.interrupted,efficiency.stopped,efficiency.review,efficiency.comparison.map(({count,measured:known})=>[count,known])],
    [{tokens:null,partial:true},{tokens:0,partial:false},{share:null,partial:true,unknown:true},[[1,0]]]);
});

test('a resumed run counts its work and not the wait, and two models of one run share its time',()=>{
  const minutes=(...rows:UsageRow[])=>usageSelection(prepare(rows),span).total.minutes;
  assert.equal(minutes(row({workedMs:10*60_000,resumedAt:at(10,'07:20'),finishedAt:at(10,'07:30')})),20);
  const {trend}=tab<{trend:{keys:{name:string;value:number|null}[]}}>(ask(prepare([row({tokens:300}),row({model:'two',tokens:100})]),{metric:'minutes',dimension:'model'}));
  assert.deepEqual(trend.keys.map(({name,value})=>[name,value]),[['one',7.5],['two',2.5]],'by their tokens, 10 minutes together');
});

test('a ticket is only compared with enough earlier deliveries of its own project and size',()=>{
  const deliveries=(count:number,size='M')=>Array.from({length:count},(_,index)=>({row:row({day:at(1+index).slice(0,10),goal:'e'+index,invocation:'e'+index,tokens:100}),goal:goal({plannedSize:size,dispatchedAt:at(1+index),deliveredAt:at(1+index,'03:00')},'e'+index)}));
  const signals=(earlier:ReturnType<typeof deliveries>,policy={},own=row({tokens:900}))=>{
    const prepared=prepare([own,...earlier.map(entry=>entry.row)],[goal(),...earlier.map(entry=>entry.goal)]);
    return usageSignals(prepared,prepared.rows,{...settings,...policy}).map(signal=>signal.title+': '+signal.evidence);
  };
  assert.deepEqual(signals(deliveries(8)),['Above historical usage: Direct tokens were 9.0× the median of 8 earlier M deliveries in this project.']);
  assert.deepEqual(signals(deliveries(7)),[]);
  assert.deepEqual(signals(deliveries(8,'S')),[]);
  assert.deepEqual(signals(deliveries(3),{minimumSamples:3,outlierMultiple:9.5}),[]);
  assert.equal(signals(deliveries(3),{minimumSamples:3}).length,1);
  assert.deepEqual(signals(deliveries(8),{comparisonDays:2}),[]);
  assert.match(signals([],{},row({interrupted:true}))[0]!,/^Interrupted run: 1 run stopped/);
  assert.match(signals([],{},row({activity:'Recovery'}))[0]!,/^Recovery: 1 retry or correction run after/);
});

test('periods are whole UTC days, and one that is still going is compared up to the same time of day',()=>{
  const now=Date.parse('2026-03-01T00:30:00Z');
  assert.deepEqual(usageDates('Last 7 days',now),['2026-02-23','2026-03-01']);
  assert.deepEqual(usageDates('Previous month',now),['2026-02-01','2026-02-28']);
  assert.deepEqual(usageDates('Custom',now,['2026-02-10','2026-02-01']),['2026-02-23','2026-03-01'],'an impossible range falls back');
  const hours=usageSlots([row()],span,Date.parse(at(10,'12:00')));
  assert.deepEqual([hours.count,hours.at(row())],[12,1],'no steps for hours that have not come yet');
  assert.equal(usageSlots([row({startedAt:undefined})],span).count,1,'without a start time only the day is known');
  const early=row({day:'2026-12-09',startedAt:at(9,'08:00'),finishedAt:at(9,'08:10'),invocation:'early',tokens:30}),late=row({day:'2026-12-09',startedAt:at(9,'20:00'),finishedAt:at(9,'20:10'),invocation:'late',tokens:1000});
  const prepared=prepare([early,late,row()],[goal({deliveredAt:at(9,'08:30')},'before'),goal({deliveredAt:at(9,'21:00')},'evening')]);
  const before=previousUsage(prepared,span,{})!;
  assert.deepEqual([before.total.tokens,before.delivered.map(ticket=>ticket.goal)],[30,['before']]);
  assert.equal(previousUsage(prepared,['2026-12-09','2026-12-09'],{}),undefined,'nothing recorded that early, nothing to compare');
});

test('tickets stand under their goal, with its planning once, and a value keeps its place among the colours',()=>{
  const two={...goal(),outcomes:[...goal().outcomes,{...goal().outcomes[0]!,key:'b',title:'Second'}]} as GoalView,plan={role:'orchestrator' as const,ticket:undefined,activity:'Planning'};
  const prepared=prepare([row({...plan,invocation:'p1',tokens:40}),row(),row({ticket:'b',invocation:'b',tokens:700}),row({goal:'h',invocation:'h',tokens:10}),row({goal:'h',...plan,invocation:'p2',tokens:5}),row({goal:'i',...plan,invocation:'p3',tokens:1})],
    [two,goal({title:'Alone'},'h')]);
  type Line={name:string;tokens:number;shared:number|null;size:string|null;tickets:Line[]};
  const {tickets}=tab<{tickets:{rows:Line[];more:number}}>(ask(prepared,{tab:'Tickets',limit:'2'}));
  assert.deepEqual(tickets.rows.map(({name,tokens,shared,size,tickets:below})=>[name,tokens,shared,size,below.map(ticket=>[ticket.name,ticket.tokens,ticket.shared])]),
    [['Goal g',940,40,null,[['Second',700,null],['Ticket',200,null]]],['Alone',15,5,'M',[]]]);
  assert.equal(tickets.more,1);
  assert.deepEqual(ask(prepared,{role:'orchestrator'}).options.activity,['Planning','Implementation'],'every value, in the order of first use, whatever is filtered');
  const unknown=ask(prepared,{tab:'nonsense',metric:'x',period:'y',limit:'-3'});
  assert.deepEqual([unknown.tab,unknown.dates],['Overview',['2026-12-04','2026-12-10']],'an unknown choice falls back');
});

test('the dashboard serves this installation’s real usage only, page by page, to its owner',async t=>{
  const base=mkdtempSync(join(tmpdir(),'hf-usage-live-')),state=join(base,'state'),app=join(base,'app'),leases=join(base,'leases');
  mkdirSync(state);mkdirSync(app);
  new FactoryStore(join(state,'factory.sqlite')).close();
  const env={...process.env,LOCALAPPDATA:app,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:leases,CRUCIBLE_CONFIG:undefined,HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1'};
  mkdirSync(dirname(globalConfigFile(app)),{recursive:true});
  writeFileSync(globalConfigFile(app),JSON.stringify({version:1,usageReport:{minimumSamples:3},costBudgets:{prices:{codex:{'house-model':{input:1,output:2,cached:.5}}}}}));
  const ledger=new CostLedger(costLedgerFile(state,env)),today=new Date().toISOString();
  const scope=(owner:string)=>({state:normalizedCostState(owner),project:'p',goal:'g',repository:join(base,'private-repository'),role:'developer' as const,ticket:'a'});
  for(let index=0;index<1205;index++)ledger.record('own-'+index,scope(state),'codex',{},today,[{input:100,output:10,cached:40,model:'house-model'}],undefined,undefined,true);
  ledger.record('goal-h',{...scope(state),goal:'h'},'codex',{},today,[{input:7,output:0,cached:0}],undefined,undefined,true);
  ledger.record('foreign',{...scope(join(base,'elsewhere')),goal:'their-goal'},'codex',{},today,[{input:5_000_000,output:0,cached:0}],undefined,undefined,true);
  ledger.close();
  const child=spawn(process.execPath,['--no-warnings',fileURLToPath(new URL('../src/dashboard.ts',import.meta.url)),'--state',state,'--port','0'],{env,windowsHide:true,stdio:['ignore','pipe','inherit']});
  const exited=once(child,'close');
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited;rmSync(base,{recursive:true,force:true});});
  const url=`http://127.0.0.1:${await dashboardFixturePort(child)}/api/usage`,read=async(query='')=>(await fetch(url+query)).json();
  // The report joins the ledger with the first snapshot, which needs a moment.
  let all=await read('?period=All+time&tab=Agents');
  for(let tries=0;all.problem&&tries<100;tries++){await new Promise(done=>setTimeout(done,100));all=await read('?period=All+time&tab=Agents');}
  const {total}=all;
  assert.equal(total.runs,1206,'every page of the ledger');
  assert.equal(total.tokens,1205*110+7);
  assert.equal(total.usd.toFixed(6),(1205*(60*1+10*2+40*.5)/1e6).toFixed(6),'the prices of the global config');
  assert.equal(total.priced,1205);
  assert.equal(all.body.runs.rows.length,50);
  assert.equal(all.machine.tokens,1205*110+7+5_000_000,'the machine total is separate and covers every installation');
  const analysis=await read('?period=All+time&export=1'),ticket=await read('/ticket?goal=h'),filtered=await read('?period=All+time&goal=h');
  assert.equal(analysis.records.length,1206);
  assert.equal(analysis.settings.minimumSamples,3);
  assert.deepEqual([filtered.total.tokens,filtered.machine,ticket.direct.tokens,ticket.events.length],[7,undefined,7,1]);
  assert.ok(!JSON.stringify([all,analysis,ticket]).match(/their-goal|private-repository|elsewhere/),'nothing of another installation, and no path');
  assert.equal((await read('/ticket?goal=their-goal')).events.length,0);
  for(const path of ['','/ticket?goal=h']){
    assert.equal((await fetch(url+path,{headers:{'x-forwarded-for':'192.0.2.2'}})).status,401,'only its owner reads it from elsewhere');
    for(const method of ['POST','PUT','DELETE'])assert.equal((await fetch(url+path,{method})).status,405);
  }
  assert.equal((await fetch(url+'/ticket')).status,400);
});

test('a run has an end when it crosses midnight, is stopped or settles elsewhere, and only a stopped one was interrupted',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-usage-ends-')),ledger=new CostLedger(join(state,'report.sqlite'));
  t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
  const scope={state,project:'p',goal:'g',repository:'/r',role:'developer' as const,ticket:'a'};
  const read=()=>ledger.usagePage(state,undefined).rows.map(({day,startedAt,finishedAt,interrupted,running,invocation})=>({day,startedAt,finishedAt,interrupted,running,invocation}));
  const evening='2026-12-01T23:50:00.000Z',midnight='2026-12-02T00:00:00.000Z',morning='2026-12-02T00:10:00.000Z';
  ledger.admit('run',scope,'codex',{},evening);
  const next=ledger.readmit('run',{},midnight).id;
  ledger.finish('run',midnight);
  ledger.observe(next,[{input:1,output:1,cached:0}],{},morning,'m','high','codex',undefined,true);
  const [first,second]=read();
  assert.deepEqual([first!.startedAt,first!.finishedAt,second!.startedAt,second!.finishedAt],[evening,midnight,midnight,morning]);
  assert.equal(first!.invocation,second!.invocation,'one invocation on two days');
  assert.deepEqual([first,second].map(row=>row!.interrupted),[undefined,undefined]);
  ledger.admit('stopped',scope,'codex',{},evening);
  ledger.finishInvocation('stopped',false,midnight);
  ledger.admit('remote',scope,'claude',{},evening);
  ledger.finishInvocation('remote',true,midnight);
  assert.deepEqual(read().slice(2).map(row=>[row.finishedAt,row.interrupted,row.running]),[[midnight,true,false],[midnight,undefined,false]]);
  ledger.readmit('stopped',{},'2026-12-01T23:55:00.000Z');
  assert.deepEqual(read().slice(2,3).map(row=>[row.finishedAt,row.interrupted,row.running]),[[undefined,undefined,true]],'a resumed run is running again');
});

test('the report reads one goal, or the history its owner asked for, without changing what budgets count',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-usage-window-')),ledger=new CostLedger(join(state,'report.sqlite'));
  t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
  const scope={state,project:'p',goal:'g',repository:'/r',role:'verifier' as const,ticket:'a'};
  const add=(id:string,day:string,extra={})=>ledger.record(id,{...scope,...extra},'codex',{},day+'T01:00:00.000Z',[{input:10,output:0,cached:0}],undefined,undefined,true);
  add('old','2026-11-01');add('new','2026-12-01',{pass:2});add('other','2026-12-01',{goal:'h',recovery:true});add('foreign','2026-12-01',{state:'elsewhere'});
  const activities=(options:{goal?:string;since?:string})=>ledger.usagePage(state,undefined,0,10,options).rows.map(row=>row.activity);
  assert.deepEqual(activities({goal:'g'}),['Verification','Parallel review']);
  assert.deepEqual(activities({since:'2026-12-01'}),['Parallel review','Recovery']);
  assert.equal(ledger.goalRows(state,'g').length,2);
  assert.equal(ledger.machineSpend(undefined,'2026-12-01T05:00:00.000Z').tokens,30,'the machine total also counts other installations');
});

test('a wait never counts as agent time, however often a run goes on',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-usage-waits-')),ledger=new CostLedger(join(state,'report.sqlite'));
  t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
  const scope={state,project:'p',goal:'g',repository:'/r',role:'developer' as const,ticket:'a'};
  const at=(time:string)=>'2026-12-02T'+time+':00.000Z',sample=[{input:1,output:1,cached:0}],limits={goal:{tokens:1000}};
  const read=(now=NaN)=>{
    const {startedAt,finishedAt,workedMs,resumedAt,running}=ledger.usagePage(state,undefined).rows.at(-1)!;
    return {startedAt,finishedAt,running,minutes:((workedMs??0)+(finishedAt?Date.parse(finishedAt):now)-Date.parse(resumedAt??startedAt!))/60_000};
  };
  ledger.admit('run',scope,'codex',limits,at('08:00'));
  ledger.finishInvocation('run',false,at('08:10'));
  assert.equal(read().minutes,10);
  ledger.readmit('run',limits,at('14:10'));
  assert.deepEqual(read(Date.parse(at('14:15'))),{startedAt:at('08:00'),finishedAt:undefined,running:true,minutes:15});
  // Admitting a run that is still going, as an Activity retry does, changes nothing.
  ledger.admit('run',scope,'codex',limits,at('14:16'));
  ledger.observe('run',sample,limits,at('14:18'));
  ledger.observe('run',sample,limits,at('14:20'),undefined,undefined,undefined,undefined,true);
  assert.deepEqual(read(),{startedAt:at('08:00'),finishedAt:at('14:20'),running:false,minutes:20});
  // Without limits no admission opens it again; its next usage does.
  ledger.observe('run',sample,{},at('20:00'));
  ledger.observe('run',sample,{},at('20:05'),undefined,undefined,undefined,undefined,true);
  assert.equal(read().minutes,25);
  // The next UTC day starts with its own time.
  ledger.readmit('run',limits,'2026-12-03T01:00:00.000Z');
  ledger.finishInvocation('run',true,'2026-12-03T01:30:00.000Z');
  assert.equal(read().minutes,30);
});

test('a wait for the provider is no agent time, also when the run is stopped while it waits',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-usage-provider-')),ledger=new CostLedger(join(state,'report.sqlite'));
  t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
  const scope={state,project:'p',goal:'g',repository:'/r',role:'developer' as const,ticket:'a'},limits={goal:{tokens:1000}};
  const at10=(time:string)=>at(10,time),minutes=(now:string)=>usageSelection(prepare(ledger.usagePage(state,undefined).rows,[],Date.parse(at10(now))),span).total;
  ledger.admit('run',scope,'codex',limits,at10('01:00'));
  ledger.pause('run',at10('01:10'));
  assert.deepEqual([minutes('05:00').minutes,minutes('05:00').pending],[10,1],'it still runs, and does not work');
  ledger.resume('run',at10('06:10'));
  assert.equal(minutes('06:15').minutes,15);
  ledger.pause('run',at10('06:20'));
  ledger.finishInvocation('run',false,at10('09:00'));
  assert.equal(minutes('10:00').minutes,20);
});

test('a run has one row for each model it used, and the final review of a goal belongs to the goal',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-usage-calls-')),ledger=new CostLedger(join(state,'report.sqlite'));
  t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
  const scope={state,project:'p',goal:'g',repository:'/r',role:'verifier' as const,ticket:'a'};
  const calls=Array.from({length:60},(_,index)=>({input:10,output:1,cached:2,cacheCreation:0,model:index%2?'one':'two'}));
  ledger.record('run',scope,'copilot',{},at(10,'01:00'),calls,undefined,undefined,true);
  ledger.record('final',{...scope,goalReview:true},'copilot',{},at(10,'02:00'),[{input:5,output:undefined,cached:0,cacheCreation:0},{input:5,output:1,cached:0,cacheCreation:0}],undefined,undefined,true);
  ledger.record('lost',scope,'codex',{},at(10,'03:00'),[{input:undefined,output:undefined,cached:undefined,model:'m'},{input:5,output:1,cached:0,model:'m'}],undefined,undefined,true);
  const [,,,lost,...none]=ledger.usagePage(state,{codex:{m:{input:1,output:1,cached:1}}}).rows;
  assert.deepEqual([lost!.usageStatus,lost!.costStatus,none.length],['partly unknown','partly unknown',0],'a turn that reported nothing has a cost too');
  const rows=ledger.usagePage(state,undefined).rows.slice(0,3);
  assert.deepEqual(rows.map(({model,ticket,activity,tokens,input,usageStatus})=>[model,ticket,activity,tokens,input,usageStatus]),
    [['two','a','Verification',330,300,'complete'],['one','a','Verification',330,300,'complete'],['unknown',undefined,'Final review',11,10,'partly unknown']]);
});

test('what a run read has three parts for every provider, counted once, and an unreported cache is no zero',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-usage-cache-')),ledger=new CostLedger(join(state,'report.sqlite'));
  t.after(()=>{ledger.close();rmSync(state,{recursive:true,force:true});});
  const scope={state,project:'p',goal:'g',repository:'/r',role:'developer' as const,ticket:'a'};
  const add=(id:string,provider:'codex'|'copilot'|'claude',samples:Parameters<CostLedger['record']>[5])=>ledger.record(id,scope,provider,{},at(10,'01:00'),samples,undefined,undefined,true);
  // The same request as each provider reports it: 100 new, 60 from the cache, 20 written to it, 10 answered.
  add('claude','claude',[{input:100,cached:60,cacheCreation:20,output:10,model:'m'}]);
  add('copilot','copilot',[{input:180,cached:60,cacheCreation:20,output:10,model:'m'}]);
  add('codex','codex',[{input:180,cached:60,output:10,model:'m'}]);
  add('no writes','copilot',[{input:180,cached:60,output:10,model:'m'}]);
  add('one silent','copilot',[{input:100,cached:80,cacheCreation:0,output:1,model:'m'},{input:100,output:1,model:'m'}]);
  add('silent','copilot',[{input:100,output:1,model:'m'}]);
  add('impossible','codex',[{input:10,cached:60,output:1,model:'m'}]);
  const price={input:1e6,output:1e6,cached:1e5,cacheCreation:2e6},rows=ledger.usagePage(state,{claude:{m:price},copilot:{m:price},codex:{m:price}}).rows;
  const seen=(index:number)=>[rows[index]!.tokens,rows[index]!.usd,rows[index]!.reads];
  const parts={cached:60,writes:20,fresh:100,partial:false};
  assert.deepEqual(seen(0),[190,156,parts]);
  assert.deepEqual(seen(1),[190,156,parts],'Copilot counts its cache inside the input');
  assert.deepEqual(seen(2),[190,136,{...parts,writes:0,fresh:120}]);
  assert.deepEqual([rows[3]!.reads,rows[3]!.costStatus],[{...parts,writes:0,fresh:120},'partly unknown'],'writes that Copilot left out are in the new input');
  assert.deepEqual(rows[4]!.reads,{cached:80,writes:0,fresh:20,partial:true},'the silent request changes no share');
  assert.deepEqual([rows[5]!.reads,rows[6]!.reads],[undefined,undefined]);
});

test('usageReport settings are checked, and a broken file keeps the defaults',t=>{
  assert.deepEqual(parseUsageReport({historyDays:0,verificationShare:.4}),{historyDays:0,verificationShare:.4});
  for(const wrong of [{historyDays:-1},{minimumSamples:1.5},{outlierMultiple:1},{verificationShare:55},{days:1}])
    assert.throws(()=>parseUsageReport(wrong),/usageReport/);
  const local=mkdtempSync(join(tmpdir(),'hf-usage-settings-'));
  t.after(()=>rmSync(local,{recursive:true,force:true}));
  const write=(value:unknown)=>{const file=globalConfigFile(local);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,JSON.stringify(value));};
  write({usageReport:{historyDays:30}});
  assert.deepEqual(resolveUsageReport(local),{historyDays:30,comparisonDays:60,minimumSamples:8,outlierMultiple:2,verificationShare:.55});
  write({usageReport:{historyDays:'x'}});
  assert.equal(resolveUsageReport(local).historyDays,0);
  assert.equal(usageHistoryStart({historyDays:30},Date.parse('2026-12-30T10:00:00Z')),'2026-12-01');
  assert.equal(usageHistoryStart({historyDays:0}),'');
});

test('a step whose use nobody measured is a gap in the trend, one without use is zero (#1234)',()=>{
  const {trend}=tab<{trend:{keys:{values:(number|null)[]}[]}}>(ask(prepare([row({tokens:300}),row({invocation:'other',startedAt:at(10,'07:00'),finishedAt:at(10,'07:10'),tokens:null,usageStatus:'unknown'})]),{}));
  const values=trend.keys[0]!.values;
  assert.equal(values.filter(value=>value===null).length,1);
  assert.equal(values.reduce<number>((sum,value)=>sum+(value??0),0),300);
  assert.ok(values.includes(0));
});

test('the share from the cache leaves out what nobody reported, and says so (#1234)',()=>{
  type From={share:number|null;partial:boolean;none:boolean};
  type Cache={cache:From&{shares:From[];keys:{name:string;value:number|null;values:(number|null)[]}[]}};
  const reads=(cached:number,writes:number,fresh:number,partial=false)=>({reads:{cached,writes,fresh,partial}});
  const cache=(rows:UsageRow[],query={})=>tab<Cache>(ask(prepare(rows),query)).cache,known=row(reads(60,20,100));
  assert.deepEqual(Object.fromEntries(cache([known]).keys.map(({name,value})=>[name,value])),{fresh:100,writes:20,cached:60});
  assert.deepEqual([cache([known]).share,cache([known]).partial],[60/180,false]);
  const silent=row({invocation:'silent',startedAt:at(10,'07:00'),finishedAt:at(10,'07:10')});
  const mixed=cache([known,silent]);
  assert.deepEqual([mixed.share,mixed.partial],[60/180,true]);
  assert.equal(mixed.keys[0]!.values.filter(value=>value===null).length,1,'the hour of the silent run is a gap');
  assert.deepEqual(mixed.shares.filter(step=>!step.none).map(({share,partial})=>[share,partial]),[[60/180,false],[null,true]]);
  assert.equal(cache([row(reads(80,0,20,true))]).partial,true,'one request of the run kept it to itself');
  assert.equal(cache([row({...reads(1,0,1),running:true,finishedAt:undefined})]).shares.find(step=>step.share!=null)!.partial,true);
  assert.deepEqual([cache([silent]).share,cache([silent]).none],[null,false]);
  assert.equal(cache([row(reads(0,0,100))]).share,0,'nothing from the cache is a known zero');
  const nobody=cache([known],{role:'triage'});
  assert.deepEqual([nobody.none,nobody.keys.map(({value})=>value)],[true,[0,0,0]],'no run is not an unreported one');
  const {breakdown}=tab<{breakdown:{rows:{name:string;from:From}[]}}>(ask(prepare([known,row({...reads(60,0,40),role:'verifier',invocation:'review'})]),{tab:'Agents'}));
  assert.deepEqual(Object.fromEntries(breakdown.rows.map(({name,from})=>[name,from.share])),{developer:60/180,verifier:.6});
});
