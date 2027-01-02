// Stands in for Crucible's server on the static demo of the dashboard: it answers the page's requests from the example data in data.js and
// keeps the page's addresses, which start at "/", below the folder that the demo is served from. build.ts puts it before the page's scripts.
import {dashboard,graphs,logPages,projectDetails,settings,takenAt,teams,workRows,zone} from './data.js';
import {prepareUsage,ticketUsage,usageAnalysis,usageQuery,usageReport} from './dashboard-usage.js';
import {findLogRow,pageLog,windowLog} from './superagent-log-page.js';
import {usageState} from './usage-fixture.js';
import {queueRow} from './view.js';

const base=new URL('.',import.meta.url).pathname.slice(0,-1);
const below=url=>typeof url==='string'&&/^\/(?!\/)/.test(url)?base+url:url;
/** The page's address as the dashboard knows it; build.ts makes the page's scripts read it instead of location.pathname. */
globalThis.demoPath=()=>location.pathname.slice(base.length).replace(/(?:index)?\.html$/,'')||'/';
for(const name of ['pushState','replaceState']){
  const change=history[name].bind(history);
  history[name]=(state,title,url)=>change(state,title,below(url));
}
const href=Object.getOwnPropertyDescriptor(HTMLAnchorElement.prototype,'href');
Object.defineProperty(HTMLAnchorElement.prototype,'href',{...href,set(url){href.set.call(this,below(url));}});

const opened=Date.now(),DAY=86_400_000;
// A sentence holds such a time on the clock of the computer that built the demo: "resumes ~02:25". Once it has passed, the next one is as far ahead.
const clocks=text=>text.replace(/~(\d\d):(\d\d)\b/g,(_,hours,minutes)=>{
  const ahead=Math.max(60_000,(((Number(hours)*60+Number(minutes)+zone)*60_000-takenAt)%DAY+DAY)%DAY);
  return '~'+new Date(first+ahead*Math.ceil((Date.now()-first+1)/ahead)).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
});
/** The value with every time in it moved by `by`, and every day by `byDays`. */
const moved=(value,by,byDays)=>JSON.parse(JSON.stringify(value),(_,item)=>{
  if(typeof item!=='string'||!/^\d{4}-\d\d-\d\d(T[\d:.]+Z)?$/.test(item))return item;
  const day=item.length===10,time=new Date(Date.parse(item)+(day?byDays:by)).toISOString();
  return day?time.slice(0,10):time;
});
const read=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}};
const keep=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value));}catch{/* Without storage it lasts until the page closes. */}};
// The example data was taken when the demo was built: moved to the time when this browser first opened it, a ticket that had started 12 minutes ago
// still had, and an hour later it is an hour more. After half a day the example starts over.
const FIRST='crucible-demo-first',kept=read(FIRST,0),first=opened-kept<DAY/2?kept:opened;
keep(FIRST,first);
const today=value=>moved(value,first-takenAt,(Math.floor(first/DAY)-Math.floor(takenAt/DAY))*DAY);
const view=today(dashboard),details=today(projectDetails),log=today(logPages);
// Two months of finished tickets fill Usage and History. usageState favours the first project
// of its list, so the second one, which has less work of its own, goes first.
const [mine,other]=view.projects;
const {usage,history:recorded}=usageState({...view,projects:[other,mine,mine]},first,teams),finished=recorded.filter(goal=>goal.state==='delivered'),ids=new Set(finished.map(goal=>goal.id));
const work=today(workRows).map(row=>({...row,day:row.startedAt.slice(0,10)}));
// They copy a request whose pull request is still missing, which would say so two months later.
for(const goal of finished)delete goal.pullRequest;
view.history=[...view.history,...finished];
const recordedRows=[...work,...usage.rows.filter(row=>ids.has(row.goal))];

// Work goes on while nobody looks: after each absence of a minute or more, one to three more requests have ended, so "Since you last looked" has news.
// This browser keeps them for a day. LOOKED is where the page keeps its last look (dashboard.js).
const ENDED='crucible-demo-ended',LOOKED='hf-last-looked',AWAY=60_000;
const requests=['Round each total only once','Accept a semicolon between columns','Warn about two rows with the same receipt','Sort categories by amount','Read a rates file from a web address',
  'Show the period in the report title','Leave out categories without an amount','Say which row could not be read','Keep the order of the input file','Print amounts in the reader\u2019s own format'];
let ended=[],known='',done=[],rows=recordedRows,prepared,wentOn=0;
/** The finished goal that stands in for request `number`: one of the oldest recorded ones under its own name, moved to its new end, with its usage. */
function endedGoal({number,at}){
  const source=finished.at(-10-number%30),by=Date.parse(at)-Date.parse(source.endedAt),id='ended-'+number,title=requests[number%requests.length],ticket={label:'#'+(500+number),url:'https://example.invalid/issues/'+(500+number)};
  const goal=moved(source,by,by),[outcome]=goal.outcomes,[,...criteria]=outcome.checklist,pipeline=goal.pipeline.map(step=>step.name==='Ticket filed'?{...step,note:ticket.label}:step);
  return {goal:{...goal,id,title,pipeline,tickets:[ticket],outcomes:[{...outcome,title,ticket,checklist:[{text:title,met:true},...criteria]}]},rows:moved(usage.rows.filter(row=>row.goal===source.id),by,by).map(row=>({...row,goal:id,invocation:id+row.invocation,version:usage.rows.findLast(({version})=>version).version,day:row.startedAt.slice(0,10)}))};
}
function goOn(){
  const now=Date.now();
  let looked=NaN;
  try{looked=Date.parse(localStorage.getItem(LOOKED));}catch{/* Without storage nobody was away. */}
  // Another tab may have added some.
  ended=read(ENDED,ended).filter(({at},index)=>!index||now-Date.parse(at)<DAY); // the newest stays, so that a number is used once
  const from=Math.max(looked,wentOn,...ended.map(({at})=>Date.parse(at))),away=now-from;
  if(document.visibilityState==='visible'&&away>AWAY){
    const next=1+Math.max(-1,...ended.map(({number})=>number)),count=Math.min(3,1+Math.floor(away/(30*60_000)));
    // Spread over the absence, but none before yesterday.
    const span=Math.min(away,DAY/2);
    for(let index=0;index<count;index++)ended.unshift({number:next+index,at:new Date(now-span+span*(index+1)/(count+1)).toISOString()});
    keep(ENDED,ended);
    wentOn=now;
  }
  if(prepared&&JSON.stringify(ended)===known)return;
  known=JSON.stringify(ended);
  const more=ended.map(endedGoal);
  done=[...more.map(({goal})=>goal),...view.history];
  rows=[...recordedRows,...more.flatMap(({rows})=>rows)];
  prepared=prepareUsage(rows,{...view,history:done},now,(goal,outcome)=>queueRow(goal,outcome).status);
}
goOn();

/** What Crucible itself reports is always of this moment: the chats that are connected, the claim that is held and the daily schedule, at 9 UTC as its cron line says. */
function superagentNow(now){
  const at=minutes=>new Date(now+minutes*60_000).toISOString(),nine=days=>{const date=new Date(now);date.setUTCDate(date.getUTCDate()+days);date.setUTCHours(9,0,0,0);return date.getTime();};
  const next=nine(0)>now?0:1,{registrations,events,schedules,...rest}=view.superagent;
  return {...rest,registrations:registrations.map(row=>({...row,superagent:{...row.superagent,lastHeartbeat:at(-2)}})),
    events:[...events.map(row=>row.claim?{...row,claim:{...row.claim,since:at(-2),until:at(2)}}:row),...schedules.map(row=>({status:'handled',registrations:[row.registration],
      event:{id:'d0a1',time:new Date(nine(next-1)).toISOString(),kind:'scheduled',project:null,goal:null,ticket:null,schedule:row.name,reason:'A reminder is due.',note:row.note}}))].sort((a,b)=>b.event.time.localeCompare(a.event.time)),
    schedules:schedules.map(row=>({...row,nextRun:new Date(nine(next)).toISOString(),lastRun:new Date(nine(next-1)).toISOString()})),
    log,detectorHeartbeat:at(0),reachCheckedAt:at(0),reachServedAt:at(0)};
}

/** Another installation on this machine adds a third to what the agents used today. */
function machineToday(now){
  const day=new Date(now).toISOString().slice(0,10);
  return {tokens:rows.filter(row=>row.day===day).reduce((total,row)=>total+row.tokens,0)*4/3,partial:true};
}
/** What a project's agents used in the last week and month, in the shape of the server's spend report. */
function spendOf(project){
  const window=days=>{
    const work=rows.filter(row=>row.project===project).filter(({startedAt})=>startedAt>new Date(Date.now()-days*DAY).toISOString()),sum=name=>work.reduce((total,row)=>total+(row[name]??0),0);
    return {total:{tokens:sum('tokens'),usd:sum('usd'),usageStatus:'complete',costStatus:'complete',unpricedModels:[]},work:work.map(({goal,ticket})=>({goal,ticket}))};
  };
  return {7:window(7),30:window(30),goals:[]};
}

const answers={
  '/api/dashboard'(){
    goOn();
    const now=new Date().toISOString();
    return {signedIn:'owner',notificationSettings:false,refreshedAt:now,snapshot:{...view,history:done,at:now,
      superagent:windowLog(superagentNow(Date.now()))}};
  },
  '/api/usage'(params){
    const now=Date.now(),query=usageQuery(params,now);
    return params.get('export')==='1'?usageAnalysis(prepared,query,settings):{asOf:new Date(now).toISOString(),...usageReport(prepared,query,settings,machineToday(now))};
  },
  '/api/usage/ticket':params=>ticketUsage(prepared,params.get('goal'),params.get('ticket')??undefined),
  '/api/project'(params){
    const id=params.get('project'),found=details[id];
    return found?{...found,spend:spendOf(id)}:{problem:'Project is unavailable.'};
  },
  '/api/project-tracker':()=>({issues:[]}),
  '/api/knowledge':params=>graphs[params.get('project')],
  '/api/superagent-log':params=>params.get('decision')?{row:findLogRow(log,params.get('decision'))??null}:
    pageLog(log,{filter:params.get('filter'),before:params.get('before'),limit:params.get('limit')}),
};
const load=globalThis.fetch.bind(globalThis);
globalThis.fetch=async(url,options)=>{
  const {pathname,searchParams}=new URL(url,location.origin);
  if(!pathname.startsWith('/api/'))return load(url,options);
  const answer=answers[pathname];
  return answer?new Response(clocks(JSON.stringify(answer(searchParams))),{headers:{'Content-Type':'application/json'}}):Response.json({problem:'Not part of the demo.'},{status:404});
};

// Knowledge is a page of its own, which the dashboard's own navigation leaves to the browser.
addEventListener('click',event=>{
  const link=event.target.closest?.('a[href^="/knowledge"]');
  if(!link)return;
  event.preventDefault();
  location.href=below(link.getAttribute('href'));
},true);
// Tickets, commits and runs of the example data exist nowhere.
addEventListener('click',event=>{
  const link=event.target.closest?.('a[target=_blank]');
  if(!link||link.closest('#demo-note'))return;
  event.preventDefault();
  const toast=document.getElementById('toast');
  toast.textContent='The demo uses example data, so this link has no page.';
  toast.classList.add('show');
  setTimeout(()=>toast.classList.remove('show'),4_000);
},true);
