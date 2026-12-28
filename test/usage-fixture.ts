// A dashboard state with two months of recorded usage, the same on every run: three projects, both backends' models, repairs, parallel
// reviews, an interrupted run, a run across midnight, an unpriced model and tickets from before sizes and start times were recorded.
import type {DashboardView} from '../src/dashboard/dashboard-model.ts';

const DAY=86_400_000,MINUTE=60_000;
/** Days ago that each version was activated. */
const VERSIONS:[number,string][]=[[59,'1.5.2'],[42,'1.5.3-canary.20251201'],[40,'1.5.3'],[18,'1.5.4'],[6,'1.5.6']];
const titles=['Keep retained totals in integer cents','Skip rows without a date','Name the input file in the report header','Read amounts with a comma','Show the median next to the average',
  'Refuse a file without a header row','Group small categories as Other','Write the report beside its input','Accept dates in ISO form','Report how many rows were skipped'];
const developers=['claude-sonnet-5-6','gpt-6-2-sol'],prices={'claude-sonnet-5-6':[2,10,.1,2.5],'gpt-6-2-sol':[2,10,.1,2.5],'claude-opus-5-6':[4,20,.2,5],
  'gpt-6.3-astra':[8,40,.4,10],'gpt-6.2-sol':[2,10,.1,2.5]} as Record<string,number[]>;
/** Who does a role's work: the backend and its model. */
export type Team=Record<string,[provider:'claude'|'codex'|'copilot',model:string]>;

/** Tokens split as a backend reports them, with their price. */
export function usageAmounts(provider:string,model:string,tokens:number,cached:number){
  const output=Math.round(tokens*.05),claude=provider==='claude',writes=claude?Math.round(tokens*.04):0,input=tokens-output-writes-(claude?cached:0);
  const price=prices[model],fresh=claude?input:input-cached;
  return {tokens,input,output,cached,writes,fresh,usd:price?(fresh*price[0]!+output*price[1]!+cached*price[2]!+writes*price[3]!)/1e6:null};
}

/** `teams` gives a project's roles to other backends and models; without it, Claude plans and reviews and half of the Developers are Codex. */
export function usageState(base:DashboardView,now:number,teams:Record<string,Team>={}):DashboardView&{usage:{rows:Record<string,unknown>[];machine:{tokens:number;partial:boolean}}}{
  let seed=1769;
  const random=()=>(seed=seed*16807%2147483647)/2147483647;
  const example=base.history.find(goal=>goal.outcomes.length===1&&goal.outcomes[0]!.state==='delivered')!,projects=base.projects.slice(0,3).map(project=>project.id);
  const iso=(time:number)=>new Date(time).toISOString(),rows:Record<string,unknown>[]=[],goals:DashboardView['history']=[];
  let runs=0;
  const run=(goal:string,project:string,ticket:string|undefined,role:string,activity:string,usual:string,amount:number,from:number,minutes:number,extra:Record<string,unknown>={})=>{
    const tokens=Math.round(amount*(.7+random()*.6)),share=Math.round(tokens*(.5+random()*.3));
    const [provider,model]=teams[project]?.[role]??[usual.startsWith('claude')?'claude':'codex',usual],{fresh,usd,...amounts}=usageAmounts(provider,model,tokens,share);
    rows.push({day:iso(from).slice(0,10),goal,project,...(ticket?{ticket}:{}),role,provider,model,effort:role==='verifier'?'high':'medium',invocation:'run-'+(++runs),activity,
      startedAt:iso(from),finishedAt:iso(from+minutes*MINUTE),round:0,running:false,usageStatus:'complete',costStatus:usd===null?'unknown':'complete',unpriced:usd===null,
      usd,...amounts,
      version:VERSIONS.findLast(([since])=>from>=now-since*DAY)?.[1],commandMs:extra.finishedAt===undefined&&'finishedAt' in extra?undefined:Math.round(minutes*MINUTE*(role==='developer'?.6:.3)),
      reads:{cached:amounts.cached,writes:amounts.writes,fresh,partial:!!extra.running},...extra});
  };
  for(let index=0;index<96;index++){
    const id='usage-'+index,project=projects[Math.floor(random()*random()*projects.length)]!,ticket='outcome',big=random(),size=(['S','S','M','XS','L','M','XL'] as const)[Math.floor(big*7)]!;
    const scale={XS:.4,S:.8,M:1.6,L:3,XL:5}[size]*(random()<.07?4:.6+random()*.7),developer=developers[Math.floor(random()*2)]!;
    let at=now-Math.floor((96-index)/96*60*DAY)+Math.floor(random()*8)*3_600_000-6*3_600_000;
    if(index>93)at=now-(index===95?40:300)*MINUTE;
    const started=at,rounds=random()<.27?random()<.3?2:1:0,last=index===95,stopped=index===88,old=index<4,reviews:Record<string,unknown>[]=[],pipeline:Record<string,unknown>[]=[];
    // Its page shows its own steps, not those of the goal that it is made from.
    const label='#'+(300+index),steps:Record<string,unknown>[]=[];
    const step=(name:string,from:number,minutes:number,more:Record<string,unknown>={})=>{steps.push({name,state:'done',at:iso(from),end:iso(from+minutes*MINUTE),id:'s'+steps.length,...more});};
    const extra=old?{startedAt:undefined,finishedAt:undefined}:{};
    run(id,project,undefined,'orchestrator','Planning','claude-opus-5-6',120_000*scale,at,4,extra);step('Planning',at,4,{note:'1 Orchestrator turn'});step('Ticket filed',at+5*MINUTE,0,{note:label});at+=6*MINUTE;
    const dispatched=at;
    if(index%17===5){run(id,project,ticket,'developer','Implementation',developer,190_000*scale,at,5,{interrupted:true});at+=6*MINUTE;run(id,project,ticket,'developer','Recovery',developer,240_000*scale,at,6);at+=7*MINUTE;}
    for(let round=0;round<=rounds;round++){
      const long=Math.round((round?9:19)*Math.sqrt(scale)+1),model=index===70?'house-model':developer;
      if(last){run(id,project,ticket,'developer','Implementation',developer,300_000*scale,at,long,{running:true,finishedAt:undefined,usageStatus:'partly unknown',costStatus:'partly unknown'});break;}
      run(id,project,ticket,'developer',round?'Repairs':'Implementation',model,(round?310_000:780_000)*scale,at,long,{round,...extra});step(round?'Repair '+round:'Developer',at,long);at+=long*MINUTE;
      const test=2+Math.floor(random()*5);
      const checked={checkRuns:['lint','test'].map((name,position)=>({name,phase:'candidate',result:'passed',runMs:position?(test-1)*MINUTE:MINUTE*.6}))};
      pipeline.push({name:'Checks',state:'done',at:iso(at),end:iso(at+test*MINUTE),...checked});step('Checks',at,test,checked);at+=test*MINUTE;
      const review=Math.round(8*Math.sqrt(scale)+1),verdict={review:round+1,pass:round===rounds&&!stopped,by:'Verifier',at:iso(at),end:iso(at+review*MINUTE+20_000),
        summary:round===rounds&&!stopped?'Every criterion holds.':'The total loses a cent when a file has one row.',...(round<rounds?{findings:['src/totals.ts rounds each row before it adds them.']}:{})};
      run(id,project,ticket,'verifier','Verification','claude-opus-5-6',(round?225_000:380_000)*scale,at,review,{round,...extra});
      if(!round&&index%5===0)run(id,project,ticket,'verifier','Parallel review','claude-opus-5-6',330_000*scale,at,review-1);
      reviews.push({...verdict,anchor:'s'+steps.length});step('Verifier',at,review,{state:verdict.pass?'done':'failed',note:verdict.pass?'passed':'rejected',verdict:{pass:verdict.pass,summary:verdict.summary,points:[],followUps:[],details:[]}});at+=review*MINUTE+60_000;
      if(round===1&&rounds===2){run(id,project,ticket,'triage','Coordination','claude-opus-5-6',115_000*scale,at,3);at+=4*MINUTE;}
    }
    if(index%23===7){pipeline.push({name:'Waited for you',state:'done',owner:true,at:iso(at),end:iso(at+41*MINUTE)});at+=41*MINUTE;}
    if(!last&&!stopped)step('Merged',at,0);
    const sha=(1769*(index+7)**5).toString(16).padStart(12,'0'),outcome={...structuredClone(example.outcomes[0]!),verdict:stopped?undefined:'Every criterion holds.',checkTime:undefined,since:iso(at),reviewedAt:reviews.at(-1)?.end,
      commit:last||stopped?undefined:{sha},checklist:[titles[index%10]!,'The tests cover it','The README describes it'].map(text=>({text,met:!stopped})),key:ticket,title:titles[index%10]!,ticket:{label,url:'https://example.invalid/issues/'+(300+index)},rounds,reviews,pipeline,
      plannedSize:old?undefined:size,demand:old?undefined:{criteria:4,acceptance:Math.round(420*scale),ticketText:900},dispatchedAt:iso(dispatched),deliveredAt:last||stopped?undefined:iso(at),state:last?'running':stopped?'stopped':'delivered',step:last?'Developer':stopped?'Stopped':'Delivered'};
    goals.push({...structuredClone(example),id,project,projectName:base.projects.find(item=>item.id===project)!.name,title:titles[index%10]!,tickets:[outcome.ticket],pipeline:steps,startedAt:iso(started),endedAt:last?undefined:iso(at),since:iso(at),
      state:last?'running':stopped?'stopped':'delivered',active:last,outcomes:[outcome]} as unknown as DashboardView['history'][number]);
  }
  for(const goal of goals){
    const own=rows.filter(row=>row.goal===goal.id),spend=goal.spend;
    if(!spend)continue;
    const spent=(rows:Record<string,unknown>[])=>{
      const sum=(name:string)=>rows.reduce((total,row)=>total+Number(row[name]??0),0);
      return {...spend,tokens:sum('tokens'),input:sum('input'),output:sum('output'),cached:sum('cached'),cacheCreation:sum('writes'),usd:sum('usd')};
    };
    goal.spend=spent(own);
    const [outcome]=goal.outcomes,ticket=own.filter(row=>row.ticket),rounds=[...new Set(ticket.map(row=>Number(row.round)))].filter(Boolean);
    outcome!.spend={spend:spent(ticket),repairs:rounds.map(round=>({round,spend:spent(ticket.filter(row=>row.round===round))}))};
  }
  // One run across midnight is one invocation on two days.
  const night=Date.parse(iso(now).slice(0,10)),late=goals[90]!,shared={invocation:'night'};
  run(late.id,late.project,'outcome','developer','Repairs',developers[0]!,200_000,night-20*MINUTE,20,shared);
  run(late.id,late.project,'outcome','developer','Repairs',developers[0]!,100_000,night,12,shared);
  return {...base,at:iso(now),running:goals.filter(goal=>goal.active),needsYou:[],history:goals.filter(goal=>!goal.active).reverse(),usage:{rows,machine:{tokens:31_400_000,partial:true}}};
}
