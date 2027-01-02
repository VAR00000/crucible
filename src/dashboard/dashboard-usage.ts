// The dashboard's Usage report (#1223): this installation's recorded agent use joined with its tickets, for one period and set of filters.
// Computed when the page asks, never stored. No I/O: dashboard.ts reads the ledger and passes the snapshot. Period boundaries are
// inclusive UTC dates.
import type {DashboardView,GoalView,OutcomeView} from './dashboard-model.ts';
import {inputIncludesCache,type CostLedger} from '../checks/cost-budget.ts';
import type {UsageReportSettings} from '../checks/usage-report.ts';
import {releaseVersion} from '../contracts/release-version.ts';
import {MIXED_VERSION,effortOf,usageVersions,versionSignal,type UsageVersions,type VersionedDelivery} from './dashboard-usage-versions.ts';

export type UsageRow=ReturnType<CostLedger['usagePage']>['rows'][number];
type Review=NonNullable<OutcomeView['reviews']>[number];
type Span=[from:number,to:number];
export type Dates=[first:string,last:string];
interface Ticket {goal:Pick<GoalView,'id'|'project'|'title'>; outcome:OutcomeView}
/** A recorded row with what its ticket tells about it. `minutes` is the row's part of its run's time, so it adds up like tokens. */
interface Row extends UsageRow {size:string; status:string; outcome:string; verdict?:Review; key:string; minutes:number|null; spans:Span[]|null}
interface Delivery extends VersionedDelivery {key:string; goal:string; ticket:string; title:string; status:string;
  /** It began before the first recorded day, so a part of its use is missing. */ cut:boolean;
  /** What its biggest run read. */ largest:number|null;
  verified:boolean|null; usd:number|null; peak:number|null}
/** When which version was activated, oldest first. */
export type VersionHistory=readonly {version?:string;activatedAt:string}[];

const DAY=86_400_000,OPTIONS=300;
export const USAGE_TABS=['Overview','Tickets','Agents','Efficiency','Optimization'] as const;
export const USAGE_PERIODS=['Today','Yesterday','Last 7 days','Last 30 days','This month','Previous month','All time','Custom'] as const;
const metrics=['tokens','usd','minutes'] as const,dimensions=['role','project','model','activity'] as const;
export const USAGE_FILTERS=['project','goal','ticket','role','model','provider','effort','activity','size','round','outcome','status','invocation'] as const;
const sorts=['tokens','last','repairs','elapsed'] as const,ranks=['count','first','tokens','repairs'] as const;
type Metric=typeof metrics[number];
type Filter=typeof USAGE_FILTERS[number];

export interface UsageQuery {
  tab:typeof USAGE_TABS[number]; period:typeof USAGE_PERIODS[number]; dates:Dates; compare:boolean; filters:Partial<Record<Filter,string>>;
  metric:Metric; dimension:typeof dimensions[number]; group:Filter; sort:typeof sorts[number]; down:boolean; pairs:boolean; rank:typeof ranks[number]; limit:number;
}

const iso=(time:number)=>new Date(time).toISOString().slice(0,10);
const unique=<T>(list:T[])=>[...new Set(list)];
const ratio=(value:number|null,count:number)=>count&&value!=null?value/count:null;
const known=(value:number|null|undefined):value is number=>Number.isFinite(value);
const ticketKey=(row:{project:string;goal:string;ticket?:string})=>JSON.stringify([row.project,row.goal,row.ticket??null]);
const valueOf=(row:Row,key:Filter)=>String(row[key]??'Unknown');
/** The nearest rank, except for the median of an even number of values: that is the average of the two in the middle. */
export function quantile(values:(number|null)[],p=.5):number|null {
  const sorted=values.filter(known).sort((a,b)=>a-b),half=sorted.length/2;
  if(p===.5&&half&&Number.isInteger(half))return (sorted[half-1]!+sorted[half]!)/2;
  return sorted[Math.ceil(p*sorted.length)-1]??null;
}
/** Null when nothing has a value, so nothing recorded never reads as zero. */
function sum<T>(rows:T[],value:(row:T)=>number|null|undefined):number|null {
  let total:number|null=null;
  for(const row of rows){const next=value(row);if(known(next))total=(total??0)+next;}
  return total;
}

export function usageDates(name:string,now:number,custom:[string|null,string|null]=[null,null]):Dates {
  const today=Date.parse(iso(now)),month=Date.parse(iso(now).slice(0,7)+'-01');
  const date=(value:string|null):value is string=>!!value&&/^\d{4}-\d\d-\d\d$/.test(value)&&Number.isFinite(Date.parse(value));
  switch(name){
    case 'All time': return ['0001-01-01',iso(today)];
    case 'Today': return [iso(today),iso(today)];
    case 'Yesterday': return [iso(today-DAY),iso(today-DAY)];
    case 'This month': return [iso(month),iso(today)];
    case 'Previous month': return [iso(month-DAY).slice(0,7)+'-01',iso(month-DAY)];
    case 'Custom': {const [first,last]=custom;if(date(first)&&date(last)&&first<=last)return [first,last];}
  }
  return [iso(today-(name==='Last 30 days'?29:6)*DAY),iso(today)];
}

/** What the page asked for. An unknown value falls back to the default, so an old address still opens. */
export function usageQuery(params:URLSearchParams,now:number):UsageQuery {
  const pick=<T extends string>(name:string,list:readonly T[],fallback:T=list[0]!)=>list.find(item=>item===params.get(name))??fallback;
  const period=pick('period',USAGE_PERIODS,'Last 7 days'),limit=Number(params.get('limit')??50);
  return {tab:pick('tab',USAGE_TABS),period,dates:usageDates(period,now,[params.get('from'),params.get('through')]),compare:params.get('compare')!=='0',
    filters:Object.fromEntries(USAGE_FILTERS.filter(key=>params.has(key)).map(key=>[key,params.get(key)!])),
    metric:pick('metric',metrics),dimension:pick('dimension',dimensions),group:pick('group',USAGE_FILTERS,'role'),sort:pick('sort',sorts),down:params.get('down')!=='0',
    pairs:params.get('pairs')==='1',rank:pick('rank',ranks),limit:Number.isSafeInteger(limit)&&limit>0?limit:Infinity};
}

/** When the run of a row worked that day: its finished stretches, placed at the start, then the current one. Null when no time was recorded. */
function spansOf(row:UsageRow,now:number):Span[]|null {
  const from=Date.parse(row.startedAt??''),resumed=row.resumedAt?Date.parse(row.resumedAt):from,to=row.finishedAt?Date.parse(row.finishedAt):row.running?now:NaN;
  if(!(to>=resumed&&resumed>=from))return null;
  return [...(row.workedMs?[[from,from+row.workedMs] as Span]:[]),[resumed,to]];
}
const lasted=(spans:Span[])=>spans.reduce((total,[from,to])=>total+to-from,0)/60_000;
function union(spans:Span[]):number {
  let total=0,end=-Infinity;
  for(const [from,to] of [...spans].sort((a,b)=>a[0]-b[0]))if(to>end){total+=to-Math.max(from,end);end=to;}
  return total/60_000;
}
function peak(spans:Span[]):number {
  let open=0,most=0;
  for(const [,change] of spans.flatMap(([from,to])=>[[from,1],[to,-1]] as Span[]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]))most=Math.max(most,open+=change);
  return most;
}

const reviewsOf=(outcome?:OutcomeView)=>(outcome?.reviews??[]).filter(review=>review.by==='Verifier'&&!review.contribution);
/** The verdict a review run gave. The round has one: neither a parallel reviewer nor an attempt that was started again gave it. */
function verdictOf(row:UsageRow,reviews:Review[],attempts:UsageRow[]=[]):Review|undefined {
  if(row.role!=='verifier'||row.parallel||row.running||row.interrupted||!row.ticket)return;
  const verdict=reviews.find(review=>Date.parse(review.end??'')>=Date.parse(row.startedAt??''));
  if(!verdict||Date.parse(verdict.at??'')>Date.parse(row.finishedAt??''))return;
  return attempts.some(other=>{
    const start=Date.parse(other.startedAt!);
    return other.invocation!==row.invocation&&start>Date.parse(row.startedAt??'')&&start<Date.parse(verdict.end!);
  })?undefined:verdict;
}
const outcomeOf=(row:UsageRow,verdict?:Review)=>row.running?'Running':row.interrupted?'Interrupted':verdict?(verdict.pass?'Accepted':'Rejected'):row.finishedAt?'Completed':'Unknown';
/** The word every other page shows for a ticket: `queueRow` of the page's own display rules. */
export type StatusWord=(goal:GoalView,outcome:OutcomeView)=>string;
/** Every word for a ticket that ended without a delivery. */
const stops=new Set(['Stopped','Cancelled','Failed','Timed out','Terminated']);
const deliveredTicket=(outcome:OutcomeView)=>outcome.state==='delivered'&&!!outcome.deliveredAt&&outcome.step!=='Superseded'&&outcome.step!=='Already satisfied'&&!outcome.handLandingNotice;

function totals(rows:Row[]) {
  const runs=new Set<string>(),pending=new Set<string>(),missing=new Set<string>(),unpriced=new Set<string>(),untimed=new Set<string>();
  for(const row of rows){
    runs.add(row.invocation);
    if(row.running)pending.add(row.invocation);
    if(row.usageStatus!=='complete')missing.add(row.invocation);
    if(row.costStatus!=='complete')unpriced.add(row.invocation);
    if(row.minutes==null)untimed.add(row.invocation);
  }
  return {runs:runs.size,pending:pending.size,measured:runs.size-missing.size,priced:runs.size-unpriced.size,
    tokens:sum(rows,row=>row.tokens),usd:sum(rows,row=>row.usd),minutes:sum(rows,row=>row.minutes),
    /** Which of the three are a floor, because some use is unknown or still running. */
    partial:{tokens:!!(missing.size||pending.size),usd:!!(unpriced.size||pending.size),minutes:!!(untimed.size||pending.size)}};
}
export type UsageTotals=ReturnType<typeof totals>;

/** How long the commands of these runs took, or null when one of them was not timed. */
function commandTime(rows:Row[]):number|null {
  const times=rows.map(row=>row.commandMs);
  return times.length&&times.every(known)?times.reduce((total,ms)=>total+ms,0)/60_000:null;
}
/** The version that did a ticket's work, its canaries included, such as 1.5.4. */
function versionOf(rows:Row[]):string {
  const versions=unique(rows.map(row=>row.version==='mixed'?MIXED_VERSION:releaseVersion(row.version??'')?.core??'Unknown'));
  return !versions.length||versions.includes('Unknown')?'Unknown':versions.length>1?MIXED_VERSION:versions[0]!;
}

/** How a ticket's elapsed time was used. Waiting is what is left after agents, tests and the owner. */
function ticketTime(outcome:OutcomeView,rows:Row[],now:number) {
  const from=Date.parse(outcome.dispatchedAt??''),end=outcome.deliveredAt?Date.parse(outcome.deliveredAt):outcome.state==='running'?now:NaN;
  const steps=ownSteps(outcome).map(step=>({owner:!!step.owner,span:[Date.parse(step.at!),Date.parse(step.end!)] as Span})).filter(({span:[a,b]})=>b>=a);
  const tests=steps.filter(step=>!step.owner).map(step=>step.span),owner=steps.filter(step=>step.owner).map(step=>step.span);
  // Several models of one run have the same time.
  const runs=[...new Map(rows.map(row=>[row.invocation+' '+row.day,row.spans])).values()],spans=runs.flatMap(list=>list??[]);
  const elapsed=end>=from?(end-from)/60_000:null,inside=[...spans,...tests,...owner].map(([a,b])=>[Math.max(a,from),Math.min(b,end)] as Span).filter(([a,b])=>b>a);
  return {elapsed,agent:runs.length&&runs.every(Boolean)?lasted(spans):null,commands:commandTime(rows),tests:union(tests),owner:union(owner),
    waiting:elapsed!=null&&runs.length&&runs.every(Boolean)?Math.max(0,elapsed-union(inside)):null,peak:spans.length?peak(spans):null};
}
/** The finished checks and owner waits among a ticket's steps. */
const ownSteps=(outcome:OutcomeView)=>(outcome.pipeline??[]).filter(step=>step.at&&step.end&&(step.owner||/check|test|^CI\b/i.test(step.name)));

/** Join recorded usage with every ticket this installation knows, earlier runs of the same issue included. Done once for each read. */
export function prepareUsage(data:UsageRow[],view:Pick<DashboardView,'running'|'needsYou'|'history'>,now:number,statusWord:StatusWord,versions:VersionHistory=[]) {
  const tickets=new Map<string,Ticket>(),goals=new Map<string,GoalView>(),statuses=new Map<string,string>();
  for(const goal of [...view.running,...view.needsYou,...view.history])if(!goal.draft&&!goals.has(goal.id)){
    goals.set(goal.id,goal);
    for(const outcome of goal.outcomes??[]){
      const key=ticketKey({project:goal.project,goal:goal.id,ticket:outcome.key});
      tickets.set(key,{goal,outcome});
      statuses.set(key,statusWord(goal,outcome));
    }
  }
  const attempts=Map.groupBy(data.filter(row=>row.role==='verifier'&&row.ticket&&!row.parallel&&!row.interrupted&&row.startedAt),row=>ticketKey(row));
  const slices=Map.groupBy(data,row=>row.invocation+' '+row.day);
  // A run from before versions were recorded belongs to the release that was active when it began, and when it went on.
  const active=(at:string)=>versions.findLast(release=>Date.parse(release.activatedAt)<=Date.parse(at))?.version;
  const versionAt=({version,startedAt,resumedAt}:UsageRow)=>version??(!startedAt?undefined:resumedAt&&active(resumedAt)!==active(startedAt)?'mixed':active(startedAt));
  const rows=data.map((row):Row=>{
    const key=ticketKey(row),outcome=tickets.get(key)?.outcome,reviews=reviewsOf(outcome),verdict=verdictOf(row,reviews,attempts.get(key)),spans=spansOf(row,now);
    // A failed check can come before the first review, so only an earlier verdict makes a review a repeated one.
    const again=row.activity==='Verification'&&Date.parse(reviews[0]?.end??'')<=Date.parse(row.startedAt??'');
    // Models that worked in one run share its time by their tokens, so that a chart by model does not count it twice.
    const slice=slices.get(row.invocation+' '+row.day)!,used=slice.reduce((total,part)=>total+(part.tokens??0),0),share=used?(row.tokens??0)/used:1/slice.length;
    return {...row,version:versionAt(row),key,activity:again?'Re-verification':row.activity,size:row.ticket?outcome?.plannedSize??'Unknown':'Shared',status:row.ticket?statuses.get(key)??'Unknown':'Shared',
      outcome:outcomeOf(row,verdict),verdict,spans,commandMs:row.commandMs===undefined?undefined:row.commandMs*share,minutes:spans?lasted(spans)*share:null};
  });
  const lifetime=Map.groupBy(rows,row=>row.key),history:Delivery[]=[];
  // Use before the first recorded day is unknown: a delivery of that time has none to divide, and a ticket that began then has only a part of its own.
  const began=Date.parse(data.reduce((a,row)=>row.day<a?row.day:a,'9999-12-31'));
  for(const [key,{goal,outcome}] of tickets){
    if(!deliveredTicket(outcome)||Date.parse(outcome.deliveredAt!)<began)continue;
    const cut=Date.parse(outcome.dispatchedAt??'')<began,runs=lifetime.get(key)??[],direct=totals(runs),review=reviewsOf(outcome)[0];
    const models=(role:string)=>unique(runs.filter(row=>row.role===role).map(row=>row.model)).sort().join(' + ')||'Unknown';
    history.push({key,cut,goal:goal.id,project:goal.project,ticket:outcome.key,title:outcome.title,size:outcome.plannedSize??'Unknown',status:statuses.get(key)!,at:outcome.deliveredAt!,
      developer:models('developer'),verifier:models('verifier'),effort:effortOf(runs),
      version:versionOf(runs),demand:outcome.demand?.acceptance??null,repairs:outcome.rounds,first:review?!!review.pass&&outcome.rounds===0:null,verified:review?!!review.pass:null,
      tokens:cut||direct.partial.tokens?null:direct.tokens,usd:cut||direct.partial.usd?null:direct.usd,largest:cut?null:largestInput(runs),...ticketTime(outcome,runs,now),...(cut?{agent:null,commands:null,waiting:null}:{})});
  }
  return {rows,tickets,goals,lifetime,history,now};
}
type Prepared=ReturnType<typeof prepareUsage>;

const titleOf=(outcome:OutcomeView)=>{
  const label=outcome.ticket?.label;
  return label&&outcome.title&&!label.includes(outcome.title)?label+' '+outcome.title:label||outcome.title||outcome.key;
};
const ticketName=(prepared:Prepared,key:string)=>{
  const [,goal,ticket]=JSON.parse(key) as [string,string,string|null],found=prepared.tickets.get(key);
  return found?titleOf(found.outcome):ticket??'Shared work · '+(prepared.goals.get(goal)?.title??'an earlier goal');
};
/** Where a row leads: a ticket the snapshot still holds opens, anything else can only be filtered. */
const placeOf=(prepared:Prepared,key:string)=>{
  const [project,goal,ticket]=JSON.parse(key) as [string,string,string|null];
  return {project,goal,...(ticket===null?{}:{ticket}),name:ticketName(prepared,key),...(prepared.tickets.has(key)?{open:true as const}:{})};
};

/** One period under one set of filters. `until` cuts the last day at a time of day, to compare a day that is still going with the same part of an earlier one. */
export function usageSelection({rows:all,tickets,lifetime,history}:Prepared,[first,last]:Dates,filters:UsageQuery['filters']={},until=DAY) {
  const wanted=Object.entries(filters) as [Filter,string][],end=Date.parse(last)+until;
  const selected=all.filter(row=>wanted.every(([key,value])=>valueOf(row,key)===value));
  const rows=selected.filter(row=>row.day>=first&&row.day<=last&&!(until<DAY&&Date.parse(row.startedAt??'')>end));
  const included=Map.groupBy(selected,row=>row.key),narrowed=wanted.length>0;
  // A delivery without any recorded run is kept only when its own facts answer every filter.
  const facts=(ticket:Delivery):Partial<Record<Filter,string>>=>({project:ticket.project,goal:ticket.goal,ticket:ticket.ticket,size:ticket.size,status:ticket.status});
  const delivered=history.filter(ticket=>Date.parse(ticket.at)>=Date.parse(first)&&Date.parse(ticket.at)<end&&
    (!narrowed||included.has(ticket.key)||!lifetime.has(ticket.key)&&wanted.every(([key,value])=>facts(ticket)[key]===value))).map(ticket=>{
    // The direct use counts the runs the filters leave. What a ticket is compared with stays whole.
    const direct=narrowed?totals(included.get(ticket.key)??[]):undefined;
    return direct&&!ticket.cut?{...ticket,tokens:direct.partial.tokens?null:direct.tokens,usd:direct.partial.usd?null:direct.usd,agent:direct.partial.minutes?null:direct.minutes,commands:commandTime(included.get(ticket.key)??[])}:ticket;
  });
  const total=totals(rows),count=(test:(ticket:Delivery)=>unknown)=>delivered.filter(test).length;
  const average=(value:(ticket:Delivery)=>number|null)=>ratio(sum(delivered,value),count(ticket=>value(ticket)!=null));
  return {rows,total,delivered,tickets,
    firstKnown:count(ticket=>ticket.first!=null),first:ratio(count(ticket=>ticket.first),count(ticket=>ticket.first!=null)),
    verified:ratio(count(ticket=>ticket.verified),count(ticket=>ticket.verified!=null)),
    effective:ratio(total.tokens,delivered.length),effectiveCost:ratio(total.usd,delivered.length),
    measured:count(ticket=>ticket.tokens!=null),direct:average(ticket=>ticket.tokens),directCost:average(ticket=>ticket.usd),repairs:average(ticket=>ticket.repairs)};
}
type Selection=ReturnType<typeof usageSelection>;

/** The five headline figures, in the order the page shows them. */
const headline=(result:Selection)=>[result.total.tokens,result.total.usd,result.delivered.length,result.effective,result.first];

/** The period before of the same length. While today is part of the period, it ends at the same time of day. */
export function previousUsage(prepared:Prepared,[first,last]:Dates,filters:UsageQuery['filters']) {
  const start=Date.parse(first),dates:Dates=[iso(2*start-Date.parse(last)-DAY),iso(start-DAY)];
  // Nothing recorded that early: a comparison would only show when recording began.
  if(!prepared.rows.some(row=>row.day<=dates[0]))return;
  return usageSelection(prepared,dates,filters,last===iso(prepared.now)?prepared.now%DAY:DAY);
}

/** Equal steps over a period, up to now: hours of one day, quarters of up to three days while every row says when it began, else days. */
export function usageSlots(rows:Pick<Row,'day'|'startedAt'>[],[first,last]:Dates,now=Infinity,most=42) {
  const start=Date.parse(first<'0002'?rows.reduce((a,row)=>row.day<a?row.day:a,last):first),end=Date.parse(last)+DAY,days=(end-start)/DAY;
  const placed=days<=3&&rows.every(row=>row.startedAt?.slice(0,10)===row.day);
  const step=placed?(days===1?DAY/24:DAY/4):Math.ceil(days/most)*DAY,count=Math.max(1,Math.ceil((Math.min(end,now)-start)/step));
  return {start,end,step,count,at:(row:Pick<Row,'day'|'startedAt'>)=>Math.floor(((placed?Date.parse(row.startedAt!):Date.parse(row.day))-start)/step)};
}
function split<T>(count:number,items:T[],at:(item:T)=>number):T[][] {
  const parts=Array.from({length:count},():T[]=>[]);
  for(const item of items)parts[at(item)]?.push(item);
  return parts;
}

/** Signals worth a look, each with its evidence. They say what was used, never what could be saved. */
export function usageSignals(prepared:Prepared,rows:Row[],{comparisonDays,minimumSamples,outlierMultiple,verificationShare}:Omit<UsageReportSettings,'historyDays'>) {
  const signals:({title:string;evidence:string;tokens:number|null;partial:boolean}&ReturnType<typeof placeOf>)[]=[];
  const records=new Map(prepared.history.map(ticket=>[ticket.key,ticket])),cohorts=Map.groupBy(prepared.history.map(ticket=>({...ticket,time:Date.parse(ticket.at)})),ticket=>JSON.stringify([ticket.project,ticket.size]));
  for(const [key,own] of Map.groupBy(rows.filter(row=>row.ticket),row=>row.key)){
    const outcome=prepared.tickets.get(key)?.outcome,total=totals(own),place=placeOf(prepared,key);
    const add=(title:string,evidence:string,used=own)=>signals.push({title,evidence,...place,tokens:sum(used,row=>row.tokens),partial:totals(used).partial.tokens});
    const interrupted=own.filter(row=>row.interrupted),recovery=own.filter(row=>row.activity==='Recovery'),repairs=own.filter(row=>row.activity==='Repairs'),review=own.filter(row=>row.role==='verifier');
    const runs=(list:Row[],one:string)=>{const count=totals(list).runs;return count+' '+one+(count===1?'':'s');};
    if(interrupted.length)add('Interrupted run',runs(interrupted,'run')+' stopped before finishing.',interrupted);
    if(recovery.length)add('Recovery',runs(recovery,'retry or correction run')+' after a failed or unusable one.',recovery);
    if(outcome?.repeated)add('Recurring finding','The same rule was broken in '+outcome.repeated.times+' reviews in a row: '+outcome.repeated.rule+'.',repairs.length?repairs:own);
    else if(outcome?.recurringRepairCount)add('Recurring finding',outcome.recurringRepairCount+' repairs addressed a finding that came back.',repairs.length?repairs:own);
    else if(outcome&&outcome.rounds>1)add('Several repairs',outcome.rounds+' repair rounds. Compare their findings before drawing conclusions.',repairs.length?repairs:own);
    // A report that is ready is what was asked for, so it is no stop.
    if(outcome?.state==='stopped'&&outcome.step!=='Report ready')add('Stopped without delivery','Its last step was '+outcome.step+'.');
    if(!total.partial.tokens&&total.tokens&&own.some(row=>row.role==='developer')){
      const share=(sum(review,row=>row.tokens)??0)/total.tokens;
      if(share>verificationShare)add('High verification share','Verifiers used '+Math.round(100*share)+'% of these tokens, above '+Math.round(100*verificationShare)+'%.',review);
    }
    const record=records.get(key);
    if(!record||record.size==='Unknown')continue;
    const time=Date.parse(record.at),earlier=cohorts.get(JSON.stringify([record.project,record.size]))!.filter(other=>other.time<time&&time-other.time<=comparisonDays*DAY);
    const compare=(title:string,value:number|null,values:(number|null)[],text:string)=>{
      const samples=values.filter(known);
      // Above the median means above half of them. Only a ticket that passes this needs the sorting.
      if(value==null||samples.length<minimumSamples||samples.filter(sample=>value>sample*outlierMultiple).length<samples.length/2)return;
      const median=quantile(samples);
      if(median)
        add(title,text+' '+(value/median).toFixed(1)+'× the median of '+samples.length+' earlier '+record.size+' deliveries in this project.');
    };
    compare('Above historical usage',record.tokens,earlier.map(other=>other.tokens),'Direct tokens were');
    compare('Large context',record.largest,earlier.map(other=>other.largest),'The largest input of one run was');
  }
  return signals.sort((a,b)=>(b.tokens??0)-(a.tokens??0));
}
/** What the biggest run read, cached or not. */
function largestInput(rows:Row[]):number|null {
  const read=rows.map(row=>row.input==null?null:row.input+(inputIncludesCache(row.provider)?0:(row.cached??0)+(row.writes??0))).filter(known);
  return read.length?read.reduce((a,b)=>Math.max(a,b)):null;
}

const reads=['fresh','writes','cached'] as const;
/** How much of what agents read came from the cache. Requests that did not report it are left out of both sides. `none`: nothing was read. */
function cacheUse(rows:Row[]) {
  const part=(key:typeof reads[number])=>rows.length?sum(rows,row=>row.reads?.[key]):0,cached=part('cached'),all=sum(rows,row=>row.reads&&row.reads.cached+row.reads.writes+row.reads.fresh);
  return {fresh:part('fresh'),writes:part('writes'),cached,share:ratio(cached,all??0),none:!rows.length||all===0,partial:rows.some(row=>row.running||!row.reads||row.reads.partial)};
}

/** Developer models, or Developer and Verifier pairs, over the deliveries of the period. */
export function usageComparison(delivered:Delivery[],pairs:boolean) {
  return [...Map.groupBy(delivered,ticket=>pairs?ticket.developer+' → '+ticket.verifier:ticket.developer)].map(([name,list])=>({name,count:list.length,measured:list.filter(ticket=>ticket.tokens!=null).length,
    first:ratio(list.filter(ticket=>ticket.first).length,list.filter(ticket=>ticket.first!=null).length),
    tokens:quantile(list.map(ticket=>ticket.tokens)),elapsed:quantile(list.map(ticket=>ticket.elapsed)),repairs:ratio(sum(list,ticket=>ticket.repairs),list.length)}));
}

/** Versions are compared over all recorded deliveries: a period seldom holds enough of two of them. */
const everyDelivery=(prepared:Prepared,filters:UsageQuery['filters'])=>usageSelection(prepared,usageDates('All time',prepared.now),filters).delivered;
const compared=new WeakMap<Prepared,Map<string,UsageVersions>>();
/** Compares every ticket with many others, so one read of the ledger does it once for each choice. */
function versionsOf(prepared:Prepared,filters:UsageQuery['filters'],few:number):UsageVersions {
  const kept=compared.get(prepared)??new Map<string,UsageVersions>(),key=JSON.stringify([filters,few]),found=kept.get(key)??usageVersions(everyDelivery(prepared,filters),few);
  compared.set(prepared,kept.set(key,found));
  return found;
}
const versionSignals=(prepared:Prepared,filters:UsageQuery['filters'],settings:UsageReportSettings)=>{
  const found=versionSignal(versionsOf(prepared,filters,settings.minimumSamples));
  return found?[{...found,tokens:null,partial:false}]:[];
};

/** Everything the chosen tab shows, for one query. The page draws it and calculates nothing. */
export function usageReport(prepared:Prepared,query:UsageQuery,settings:UsageReportSettings,machine?:{tokens:number;partial:boolean}) {
  const {dates,filters,metric,dimension,limit}=query,{now}=prepared,result=usageSelection(prepared,dates,filters),{rows,total,delivered}=result;
  const value=(list:Row[],key:Metric=metric)=>sum(list,row=>row[key]);
  /** Entries of a chart, the largest first. */
  const entries=(key:Filter,list=rows)=>[...Map.groupBy(list,row=>valueOf(row,key))].map(([name,own])=>({name,value:value(own),partial:totals(own).partial[metric]})).sort((a,b)=>(b.value??0)-(a.value??0));
  const cut=<T>(list:T[])=>({rows:list.slice(0,limit),more:Math.max(0,list.length-limit)});
  const signals=query.tab==='Overview'||query.tab==='Optimization'?[...versionSignals(prepared,filters,settings),...usageSignals(prepared,rows,settings)]:[];

  const cards=()=>{
    const prior=query.compare&&query.period!=='All time'?previousUsage(prepared,dates,filters):undefined,bins=usageSlots(rows,dates,now,14);
    const parts=split(bins.count,rows,bins.at),closed=split(bins.count,delivered,ticket=>Math.floor((Date.parse(ticket.at)-bins.start)/bins.step));
    return {values:headline(result),...(prior?{prior:headline(prior),priorPartial:prior.total.partial}:{}),firstKnown:result.firstKnown,lines:bins.count<2?[]:[parts.map(part=>value(part,'tokens')),parts.map(part=>value(part,'usd')),
      closed.map(list=>list.length),parts.map((part,index)=>ratio(value(part,'tokens'),closed[index]!.length)),
      closed.map(list=>ratio(list.filter(ticket=>ticket.first).length,list.length))]};
  };
  /** Null marks a step whose use nobody measured, zero one without use. */
  const trend=()=>{
    const {at,...bins}=usageSlots(rows,dates,now);
    return {...bins,running:bins.start+bins.count*bins.step>now,
      keys:entries(dimension).map(key=>{
        const parts=split(bins.count,rows.filter(row=>valueOf(row,dimension)===key.name),at);
        return {...key,values:parts.map(part=>part.length?value(part):0),floors:parts.map(part=>totals(part).partial[metric])};
      })};
  };
  /** What agents read over the same steps as the trend, and how much of it came from the cache. */
  const cache=()=>{
    const {at,...bins}=usageSlots(rows,dates,now),steps=split(bins.count,rows,at).map(cacheUse),all=cacheUse(rows);
    return {...bins,running:bins.start+bins.count*bins.step>now,share:all.share,partial:all.partial,none:all.none,shares:steps.map(({share,partial,none})=>({share,partial,none})),
      keys:reads.map(name=>({name,value:all[name],values:steps.map(step=>step[name])}))};
  };
  const projects=()=>[...Map.groupBy(rows,row=>row.project)].map(([id,own])=>{
    const all=totals(own),closed=delivered.filter(ticket=>ticket.project===id);
    return {id,...all,delivered:closed.length,effective:ratio(all.tokens,closed.length),first:ratio(closed.filter(ticket=>ticket.first).length,closed.filter(ticket=>ticket.first!=null).length)};
  }).sort((a,b)=>(b[metric]??0)-(a[metric]??0));
  /** Up to seven days by hour. Runs without a start time have no place here and are counted. */
  const hours=()=>{
    const timed=(row:Row)=>row.startedAt?.slice(0,10)===row.day,placed=rows.filter(timed),end=Date.parse(dates[1]);
    const first=Math.max(end-6*DAY,placed.reduce((a,row)=>Math.min(a,Date.parse(row.day)),end));
    return {first,last:end,timed:!!placed.length,missing:totals(rows.filter(row=>!timed(row))).runs,cells:[...Map.groupBy(placed.filter(row=>Date.parse(row.day)>=first),row=>row.startedAt!.slice(0,13))]
      .map(([hour,own])=>({hour,value:value(own)??0,partial:totals(own).partial[metric]})).filter(cell=>cell.value)};
  };
  /** Project to role to activity. Small projects share one stream, so it stays readable. */
  const flow=()=>{
    const all=entries('project').filter(entry=>entry.value).map(entry=>entry.name),kept=new Set(all.slice(0,all.length>7?6:7));
    return [...Map.groupBy(rows,row=>JSON.stringify([kept.has(row.project)?row.project:null,row.role,row.activity]))]
      .map(([key,own])=>({path:JSON.parse(key) as [string|null,string,string],value:value(own)??0,partial:totals(own).partial[metric]})).filter(entry=>entry.value);
  };
  /** One line for a goal, with its shared work beside the tokens, and one for each ticket below it when there are several. */
  const tickets=()=>{
    const line=(key:string,own:Row[],shared:Row[])=>{
      const found=prepared.tickets.get(key)?.outcome,{tokens,usd,partial}=totals(own),one=found&&prepared.lifetime.get(key);
      return {...placeOf(prepared,key),size:own.find(row=>row.ticket)?.size??null,status:own.find(row=>row.ticket)?.status??null,tokens,usd,partial,shared:sum(shared,row=>row.tokens),sharedPartial:totals(shared).partial.tokens,
        repairs:found?.rounds??null,elapsed:found?ticketTime(found,one??[],now).elapsed:null,last:own.reduce((a,row)=>(row.startedAt??row.day)>a?row.startedAt??row.day:a,'')};
    };
    const order=<T extends ReturnType<typeof line>>(list:T[])=>list.sort((a,b)=>{
      const [x,y]=[a[query.sort]??-1,b[query.sort]??-1];
      return (query.down?-1:1)*(x<y?-1:x>y?1:0);
    });
    return order([...Map.groupBy(rows,row=>JSON.stringify([row.project,row.goal]))].map(([,own])=>{
      const parts=[...Map.groupBy(own.filter(row=>row.ticket),row=>row.key)],shared=own.filter(row=>!row.ticket);
      if(parts.length<2)return {...line(parts[0]?.[0]??own[0]!.key,own,shared),tickets:[]};
      const list=order(parts.map(([key,part])=>line(key,part,[]))),{goal}=own[0]!;
      const greatest=(values:(number|null)[])=>values.filter(known).reduce<number|null>((a,b)=>Math.max(a??b,b),null);
      return {...line(ticketKey({project:own[0]!.project,goal}),own,shared),name:prepared.goals.get(goal)?.title??goal,size:null,status:null,
        repairs:greatest(list.map(item=>item.repairs)),elapsed:greatest(list.map(item=>item.elapsed)),tickets:list};
    }));
  };
  const run=(row:Row)=>({...placeOf(prepared,row.key),day:row.day,startedAt:row.startedAt,role:row.role,model:row.model,effort:row.effort,activity:row.activity,tokens:row.tokens,
    partial:row.running||row.usageStatus!=='complete',outcome:row.outcome});
  const breakdown=()=>[...Map.groupBy(rows,row=>query.group==='ticket'?row.key:valueOf(row,query.group))].map(([key,own])=>({
    ...(query.group==='ticket'?placeOf(prepared,key):{name:key,...(query.group==='goal'?{title:prepared.goals.get(key)?.title}:{})}),...totals(own),
    /* New input, so that the parts add up to Tokens for every provider. */input:sum(own,row=>row.reads?.fresh??row.input),inputPartial:own.some(row=>row.reads?.partial),cached:sum(own,row=>row.cached),writes:sum(own,row=>row.writes),output:sum(own,row=>row.output),from:(({share,partial,none})=>({share,partial,none}))(cacheUse(own))})).sort((a,b)=>(b.tokens??0)-(a.tokens??0));
  const efficiency=()=>{
    // Nothing to measure is zero; something that nobody measured is not.
    const used=(test:(row:Row)=>unknown)=>{
      const own=rows.filter(test),all=totals(own);
      return {tokens:own.length?all.tokens:0,partial:all.partial.tokens};
    };
    const review=used(row=>row.role==='verifier'),development=used(row=>row.role==='developer'),elapsed=delivered.map(ticket=>ticket.elapsed);
    const rank={count:(row:Compared)=>-row.count,first:(row:Compared)=>-(row.first??-1),tokens:(row:Compared)=>row.tokens??Infinity,repairs:(row:Compared)=>row.repairs??Infinity}[query.rank];
    const {direct,directCost,effective,effectiveCost,first,verified,repairs}=result;
    return {direct,directCost,effective,effectiveCost,first,verified,repairs,stopped:used(row=>stops.has(row.status??'')),interrupted:used(row=>row.interrupted),
      median:quantile(elapsed),slowest:quantile(elapsed,.95),measured:result.measured,
      review:{share:ratio(review.tokens,development.tokens??0),partial:review.partial||development.partial,unknown:review.tokens==null||development.tokens==null},
      comparison:usageComparison(delivered,query.pairs).sort((a,b)=>rank(a)-rank(b)),few:settings.minimumSamples,
      points:delivered.filter(ticket=>ticket.tokens&&ticket.elapsed).map(({project,goal,ticket,title,size,developer,tokens,elapsed})=>({project,goal,ticket,title,size,developer,tokens:tokens!,elapsed:elapsed!})),
      versions:versionsOf(prepared,filters,settings.minimumSamples),
      spent:(['elapsed','agent','commands','tests','waiting','owner'] as const).map(name=>({name,value:quantile(delivered.map(ticket=>ticket[name]))}))};
  };
  const body={
    Overview:()=>({cards:cards(),trend:trend(),cache:cache(),ring:entries('role'),projects:projects(),activity:entries('activity'),hours:hours(),signals:signals.slice(0,3),flow:flow()}),
    Tickets:()=>({tickets:cut(tickets())}),
    Agents:()=>({trend:trend(),cache:cache(),ring:entries('role'),breakdown:cut(breakdown()),runs:cut([...rows].sort((a,b)=>(b.startedAt??b.day).localeCompare(a.startedAt??a.day)).map(run))}),
    Efficiency:()=>({efficiency:efficiency()}),
    Optimization:()=>({signals:cut(signals),hours:hours()}),
  }[query.tab]();
  // Every value the filters can take. Colours follow the order of first use, so a value keeps its colour in every view.
  const all=(key:Filter)=>unique(prepared.rows.map(row=>valueOf(row,key)));
  const recent=unique(prepared.rows.filter(row=>row.day>=dates[0]&&row.day<=dates[1]&&(!filters.project||row.project===filters.project)).map(row=>row.goal).reverse()).slice(0,OPTIONS);
  return {empty:!prepared.rows.length,dates,count:signals.length,delivered:delivered.length,total,...(machine&&!Object.keys(filters).length?{machine}:{}),
    options:{...Object.fromEntries((['project','model','provider','effort','activity','round','outcome','status'] as const).map(key=>[key,all(key)])) as Record<'project'|'model'|'provider'|'effort'|'activity'|'round'|'outcome'|'status',string[]>,
      goal:unique([...recent,...filters.goal?[filters.goal]:[]]).map(id=>({id,title:prepared.goals.get(id)?.title??id}))},
    ...(filters.ticket&&filters.goal&&filters.project?{ticket:ticketName(prepared,ticketKey(filters as {project:string;goal:string}))}:{}),tab:query.tab,body};
}
type Compared=ReturnType<typeof usageComparison>[number];

/** The whole analysis behind a view, with its records and without the text of a review. */
export function usageAnalysis(prepared:Prepared,query:UsageQuery,settings:UsageReportSettings) {
  const {rows,total,delivered,first,verified,repairs,effective,effectiveCost,direct,directCost}=usageSelection(prepared,query.dates,query.filters);
  return {from:query.dates[0],through:query.dates[1],timezone:'UTC',asOf:new Date(prepared.now).toISOString(),filters:query.filters,settings,
    summary:{...total,delivered:delivered.length,effective,effectiveCost,direct,directCost,firstPassDelivery:first,firstVerification:verified,repairs},
    opportunities:[...versionSignals(prepared,query.filters,settings),...usageSignals(prepared,rows,settings)],versions:versionsOf(prepared,query.filters,settings.minimumSamples),deliveries:delivered.map(({key:_,...ticket})=>ticket),
    developers:usageComparison(delivered,false),pairs:usageComparison(delivered,true),records:rows.map(({verdict:_,key:_key,spans:_spans,parallel:_parallel,...row})=>row)};
}

/** The Usage tab of a goal or one of its tickets: what it used, and what happened when. */
export function ticketUsage(prepared:Prepared,goalId:string,ticket?:string) {
  const outcomes=prepared.goals.get(goalId)?.outcomes??[],outcome=outcomes.length===1?outcomes[0]:outcomes.find(item=>item.key===ticket),{now}=prepared;
  const single=ticket??outcome?.key,mine=prepared.rows.filter(row=>row.goal===goalId),common=mine.filter(row=>!row.ticket),own=mine.filter(row=>row.ticket&&(!single||row.ticket===single));
  // Zero only beside recorded use: with none for the ticket or its goal, nothing is known.
  const none=common.length||own.length?0:null;
  const summary=(rows:Row[])=>{const all=totals(rows);return {...all,tokens:rows.length?all.tokens:none,usd:rows.length?all.usd:none};};
  // The runs of a goal with several tickets say which one each worked on.
  const named=(row:Row)=>!single&&outcomes.length>1&&row.ticket?outcomes.find(item=>item.key===row.ticket):undefined;
  const runs=[...Map.groupBy([...common,...own],row=>row.invocation)].map(([id,rows])=>{
    const first=rows[0]!,ticketOf=named(first),last=rows.at(-1)!,verdict=rows.find(row=>row.verdict)?.verdict,spans=rows.flatMap(row=>row.spans??[]);
    return {id,at:first.startedAt??first.day,kind:'run' as const,...(ticketOf?{ticket:ticketOf.ticket?.label??ticketOf.title}:{}),role:first.role,activity:first.activity,outcome:last.outcome,models:unique(rows.map(row=>row.model)),...totals(rows),
      spans:[...new Map(spans.map(span=>[span.join(),span])).values()],
      parts:rows.map(({day,model,effort,input,cached,writes,output,usd})=>({day,model,effort,input,cached,writes,output,usd})),
      ...(verdict?{review:{summary:verdict.summary,findings:verdict.findings??[]}}:{})};
  });
  const steps=outcome?ownSteps(outcome).map((step,index)=>({id:'step-'+index,at:step.at!,kind:step.owner?'owner' as const:'test' as const,name:step.name,failed:step.state==='failed',
    spans:[[Date.parse(step.at!),Date.parse(step.end!)] as Span]})):[];
  return {single:!!outcome,direct:summary(own),shared:summary(common),...(outcome?{time:ticketTime(outcome,own,now)}:{}),events:[...runs,...steps].sort((a,b)=>a.at.localeCompare(b.at))};
}
