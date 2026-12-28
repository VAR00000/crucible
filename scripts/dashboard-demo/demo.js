// Stands in for Crucible's server on the static demo of the dashboard: it answers the page's requests from the example data in data.js and
// keeps the page's addresses, which start at "/", below the folder that the demo is served from. build.ts puts it before the page's scripts.
import {dashboard,logPages,projectDetails,settings,takenAt,teams,workRows} from './data.js';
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

// The example data was taken when the demo was built: moved to now, a ticket that started 12 minutes ago still did.
const opened=Date.now(),DAY=86_400_000,shift=opened-takenAt,days=(Math.floor(opened/DAY)-Math.floor(takenAt/DAY))*DAY;
const today=value=>JSON.parse(JSON.stringify(value),(_,item)=>{
  if(typeof item!=='string'||!/^\d{4}-\d\d-\d\d(T[\d:.]+Z)?$/.test(item))return item;
  const day=item.length===10,moved=new Date(Date.parse(item)+(day?days:shift)).toISOString();
  return day?moved.slice(0,10):moved;
});
const view=today(dashboard),details=today(projectDetails),log=today(logPages);
// Two months of finished tickets fill Usage and History. usageState favours the first project
// of its list, so the second one, which has less work of its own, goes first.
const [first,second]=view.projects;
const {usage,history:recorded}=usageState({...view,projects:[second,first,first]},opened,teams),finished=recorded.filter(goal=>goal.state==='delivered'),ids=new Set(finished.map(goal=>goal.id));
const work=today(workRows).map(row=>({...row,day:row.startedAt.slice(0,10)}));
view.history=[...view.history,...finished];
const prepared=prepareUsage([...work,...usage.rows.filter(row=>ids.has(row.goal))],view,opened,(goal,outcome)=>queueRow(goal,outcome).status);

const answers={
  '/api/dashboard'(){
    const now=new Date().toISOString();
    return {signedIn:'owner',notificationSettings:false,refreshedAt:now,snapshot:{...view,at:now,
      superagent:windowLog({...view.superagent,log,detectorHeartbeat:now,reachCheckedAt:now,reachServedAt:now})}};
  },
  '/api/usage'(params){
    const query=usageQuery(params,opened);
    return params.get('export')==='1'?usageAnalysis(prepared,query,settings):{asOf:new Date(opened).toISOString(),...usageReport(prepared,query,settings,usage.machine)};
  },
  '/api/usage/ticket':params=>ticketUsage(prepared,params.get('goal'),params.get('ticket')??undefined),
  '/api/project':params=>details[params.get('project')]??{problem:'Project is unavailable.'},
  '/api/project-tracker':()=>({issues:[]}),
  '/api/superagent-log':params=>params.get('decision')?{row:findLogRow(log,params.get('decision'))??null}:
    pageLog(log,{filter:params.get('filter'),before:params.get('before'),limit:params.get('limit')}),
};
const load=globalThis.fetch.bind(globalThis);
globalThis.fetch=async(url,options)=>{
  const {pathname,searchParams}=new URL(url,location.origin);
  if(!pathname.startsWith('/api/'))return load(url,options);
  const answer=answers[pathname];
  return answer?Response.json(answer(searchParams)):Response.json({problem:'Not part of the demo.'},{status:404});
};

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
