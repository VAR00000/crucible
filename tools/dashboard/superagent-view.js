import {clock,duration,goalTitles,staleness} from './view.js';

const labels={'needs-owner':'Owner hold',banner:'Warning','goal-ended':'Goal finished',idle:'Crucible idle',progress:'Progress',
  scheduled:'Scheduled reminder',escalation:'Escalation'};
const reachLabels={paused:'Paused',chat:'Chat connected','chat-unreachable':'Chat unreachable',registered:'Registered',listening:'Listening',awake:'Awake',
  wakes:'Wakes automatically',stuck:'Cannot be woken',none:'Not listening'};
const statuses={pending:'Pending',claimed:'Claimed',handled:'Handled',unhandled:'Unhandled'};
const date=(h,value,empty='Never')=>value?h('time',{dateTime:value,title:value},clock(value)):empty;
/** Only a chat that is gone is reconnected; a held message or a sender that is not signed in needs what its failure says. */
const chatGone=/ not found\./;
const dashboardWarningsKey='hf-dashboard-warnings';
const localWarnings=new WeakMap();

/**
 * How current the server's reach answer is on this page (#928). The page never recomputes reachability: it shows the server's answer with
 * the time the server checked it, and marks it stale when that time, this page's last successful poll, or the connection to the server is old.
 */
export const reachStaleMs=30_000;
/**
 * The age is the server's own: how long before its answer's poll it checked (`serverAt`, both on the server's clock), plus the time on this
 * page's clock since that poll arrived (`lastUpdate`), so a skewed clock on either side cannot make a fresh answer look old.
 */
export function reachFreshness(checkedAt,{lastUpdate,serverAt,offline=false,now=Date.now()}={}){
  const at=Date.parse(checkedAt??''),sent=typeof serverAt==='number'?serverAt:Date.parse(serverAt??'');
  const age=!Number.isFinite(at)?undefined
    :Number.isFinite(sent)&&lastUpdate!==undefined?Math.max(0,sent-at)+Math.max(0,now-lastUpdate):Math.max(0,now-at);
  const polled=lastUpdate===undefined?undefined:Math.max(0,now-lastUpdate);
  const reason=age===undefined?'The server did not say when it checked.'
    :offline?'The dashboard server is not answering, so this is the last answer it gave.'
    :polled!==undefined&&polled>reachStaleMs?'This page has not heard from the server for '+duration(polled)+'.'
    :age>reachStaleMs?'The server last checked this '+duration(age)+' ago.':'';
  return {stale:!!reason,age,reason,text:age===undefined?'Reach never checked':'Reach checked '+duration(age)+' ago'};
}
/** Updates the reach line and each listener's state in place, so the age moves and a stale answer is marked without redrawing the page. */
export function showReachFreshness(page,snapshot,freshness){
  const info=reachFreshness(snapshot?.reachCheckedAt,{serverAt:snapshot?.reachServedAt,...freshness?.()});
  const line=page.querySelector('.superagent-reach-age');
  if(line){
    line.textContent=info.stale?info.text+'. Out of date: '+info.reason+' Do not rely on the listener states below.':info.text+'.';
    line.classList.toggle('stale',info.stale);
    line.dataset.stale=String(info.stale);
  }
  for(const state of page.querySelectorAll('.superagent-state[data-reach]')){
    const stale=info.stale;
    state.textContent=stale?state.dataset.reach+' (as of '+(info.age===undefined?'an unknown time':duration(info.age)+' ago')+')':state.dataset.reach;
    state.className='superagent-state '+(stale?'stale':state.dataset.tone);
  }
  return info;
}

/** A superagent that has not reached Crucible for a day is not seen recently (#978). Listening means it is reaching Crucible now. */
export const superagentSeenMs=24*3_600_000;
const backends={claude:'Claude',codex:'Codex',copilot:'Copilot'};
const ownerScope=projects=>projects.map(project=>project==='*'?'all projects':project).join(', ')||'none';
/**
 * The Superagent panel (#978), read from what the superagent records already hold: each identity's reach, chat, backend, last contact
 * (its heartbeat, which every command under `--as` records), permissions, owner authority and last actions. `down` is the one line the
 * page shows on top when no superagent is connected or none was seen recently, and '' otherwise. Ages are measured on the server's clock.
 */
export function superagentPanel(snapshot){
  if(!snapshot)return undefined;
  const checked=Date.parse(snapshot.reachCheckedAt??''),at=Number.isFinite(checked)?checked:Date.now();
  const agents=(snapshot.registrations??[]).filter(entry=>entry.superagent).map(entry=>{
    const identity=entry.superagent,seen=Date.parse(identity.lastHeartbeat??'');
    return {name:entry.name,connected:!!entry.reach?.reachable&&!entry.reach.chatUnreachable,unreachable:!!entry.reach?.chatUnreachable,failure:entry.chat?.failure??null,state:reachLabels[entry.reach?.state]??'',chat:entry.chat?.session??null,
      backend:backends[identity.tool]??identity.tool,lastSeen:identity.lastHeartbeat,
      recent:!!identity.listening||Number.isFinite(seen)&&at-seen<superagentSeenMs,
      permissions:identity.permissions??[],ownerProjects:identity.ownerProjects??[],
      // The server keeps each actor's newest decisions and changes over the whole log (src/superagent/superagent-log-page.ts windowLog).
      actions:snapshot.recentActions?.[entry.name]??[]};
  });
  const connected=agents.filter(agent=>agent.connected);
  const ago=agent=>agent.lastSeen?'last reached Crucible '+duration(at-Date.parse(agent.lastSeen))+' ago':'has never reached Crucible';
  const down=!agents.length?'Superagent: none connected. No superagent is set up, so nothing answers for you.'
    :!connected.length?'Superagent: not connected. '+agents.map(agent=>agent.name+': '+(agent.state||'Not listening')).join('; ')+'.'+agents.filter(agent=>agent.unreachable&&agent.failure)
      .map(agent=>' '+agent.failure+(chatGone.test(agent.failure)?` Reconnect it from the chat: crucible superagent connect --as ${agent.name}`:'')).join('')
    :!connected.some(agent=>agent.recent)?'Superagent: not seen recently. '+connected.map(agent=>agent.name+' '+ago(agent)).join('; ')+'.'
    :'';
  return {agents,down};
}
/** The panel's one line on top of every page while the superagent is down; nothing while it is up. */
export function superagentDownLine(h,snapshot){
  const down=superagentPanel(snapshot)?.down;
  return down?h('p',{class:'superagent-down',role:'status'},down,' ',h('a',{href:'/superagent'},'Superagent page')):null;
}

const pageKey='hf-superagent-page',scrollKey='hf-superagent-scroll',logStep=20;
let ui,scrollInstalled=false;
/**
 * The action log is paged on the server (#926): the snapshot carries only the newest rows, and the visible list comes from
 * /api/superagent-log with the filter applied there. `rows` are the pages loaded so far, newest first; `next` is the cursor of the next older page.
 */
const logState={filter:null,limit:0,head:undefined,groups:[],total:0,next:null,loading:false,failed:false,linked:undefined,linkedKey:undefined,sequence:0,failedFor:undefined,retryLink:false};
/** Open sections, the log filter and window, and the events cleared from this page live in this browser (localStorage). */
function pageState(){
  if(ui)return ui;
  let saved={};
  try{saved=JSON.parse(localStorage.getItem(pageKey)??'{}')??{};}catch{/* Storage may be disabled; the choices last for this page. */}
  ui={handled:saved.handled===true,log:saved.log===true,filter:saved.filter==='all'?'all':'changes',
    limit:Number.isInteger(saved.limit)&&saved.limit>=logStep?saved.limit:logStep,
    cleared:new Set(Array.isArray(saved.cleared)?saved.cleared.filter(id=>typeof id==='string'):[])};
  return ui;
}
function savePageState(){
  try{localStorage.setItem(pageKey,JSON.stringify({...ui,cleared:[...ui.cleared]}));}catch{/* Storage may be disabled. */}
}
const dayKey=time=>{const day=new Date(time);return day.getFullYear()+'-'+day.getMonth()+'-'+day.getDate();};
const dayLabel=time=>new Date(time).toLocaleDateString(undefined,{weekday:'long',day:'numeric',month:'long',year:'numeric'});

/** A link key that outlives log trimming: the event and the action, falling back to the row id for rows without an event. */
export const decisionKey=row=>row.event?row.event+':'+row.action:String(row.id);
export function superagentDecisionLink(h,answer){
  return answer?h('p',{class:'superagent-attribution'},'Answered by ',h('strong',null,answer.superagent),answer.authority?' as owner ':' ',
    h('a',{href:'/superagent?decision='+encodeURIComponent(decisionKey(answer))},'Superagent decision')):null;
}
/** The newest row for a link key (`event:action`) or a plain row id, from the answers and the log. */
export function findDecision(rows,key){
  if(!key)return undefined;
  return rows.filter(row=>String(row.id)===key||decisionKey(row)===key).sort((a,b)=>b.id-a.id)[0];
}

export function superagentWarningEvents(snapshot){
  const rows=snapshot?.events??[],escalations=rows.filter(row=>row.event.kind==='escalation');
  const reported=new Set(escalations.map(row=>row.event.relatedEvent));
  return [...escalations.filter(row=>!row.handledAt&&row.status!=='handled'&&row.escalationOpen!==false),
    ...rows.filter(row=>!row.handledAt&&row.event.kind!=='escalation'&&row.status==='unhandled'&&!reported.has(row.event.id))]
    .map(row=>row.event);
}

const eventWarning=event=>event.kind==='escalation'
  ? 'Superagent escalation'+(event.superagent?' for '+event.superagent:'')+' · '+event.reason
  : 'Superagent event unhandled: '+event.reason;
/** One warning in the bell's list: what it says, then when it began, its event and Hide. */
function warningRow(h,{key,event,text,time,trouble,hide},now){
  return h('li',{class:'warning'+(trouble?' trouble':''),'data-warning':key??event.id},h('p',{class:'warning-message'},text),
    h('p',{class:'warning-meta'},h('time',{dateTime:time,title:time},clock(time,now)),
      event?h('a',{href:'/superagent?event='+encodeURIComponent(event.id)},'View event'+(event.ticket?' '+event.ticket:'')):null,
      hide?h('button',{type:'button',class:'desk-link',onclick:hide},'Hide'):null));
}

export function superagentWarnings(h,snapshot){
  return superagentWarningEvents(snapshot).map(event=>warningRow(h,{event,text:eventWarning(event),time:event.time}));
}

function savedWarnings(mount){
  if(localWarnings.has(mount))return localWarnings.get(mount);
  try{
    const saved=JSON.parse(localStorage.getItem(dashboardWarningsKey)??'[]');
    return {records:new Map(Array.isArray(saved)?saved:saved.records),dismissedEvents:new Set(saved.dismissedEvents)};
  }catch{return {records:new Map(),dismissedEvents:new Set()};}
}

function saveWarnings(mount,state){
  localWarnings.set(mount,state);
  try{localStorage.setItem(dashboardWarningsKey,JSON.stringify({records:[...state.records],dismissedEvents:[...state.dismissedEvents]}));}
  catch{/* Keep the page's warning state. */}
}

// Warnings a restart or a dropped connection raises and clears within a minute: the header's connection state covers those
// seconds, and the page shows them only once they last (the phone waits two minutes for the same ones).
// Warnings recorded by versions that called Crucible the Factory keep that word.
const passingReasons=new Set(['Temporal is unreachable.','The Crucible worker is down.','The dashboard could not refresh Crucible state.',
  'The Factory worker is down.','The dashboard could not refresh Factory state.']);
// A worker whose restarts fail is not passing: that warning shows at once (src/superagent/watch-events.ts dashboardBanner).
const passingLine=/^(Temporal is not reachable at |No Crucible worker is running for this state\. (?!Crucible worker restarts are failing\.|Crucible worker restart is waiting because worker\.log could not record the attempt\.))/;
export const warningSettleMs=60_000;

/**
 * A spending warning as the owner reads it (#1085): the request's title for its ID, no ledger key, and for a held request only what holds it.
 * The view keeps the recorded text, which the watcher and this page's Hide know the warning by.
 */
export function readableWarning(message,view){
  if(!/^Cost budget /.test(message))return message;
  const titles=goalTitles(view);
  const name=(text,id)=>{
    const characters=Array.from(titles.get(id)??'');
    return characters.length?'“'+(characters.length>70?characters.slice(0,69).join('').trimEnd()+'…':characters.join(''))+'”':text;
  };
  return message.replace(/^Cost budget (?:\[[^\]]*\]|hold\.) /,'').replace(/^(.*?) reached 80% of its limit\. (?=.* is held\. .*\1 reached its limit)/,'')
    .replace(/(Goal (\S+)) is held\. \1 (?=\S*\s?budget reached)/g,'$1 is held: its ').replace(/Goal ([\w-]+)/g,name);
}
/**
 * What the header says when work can't run or the page can't be trusted (#1104). A server that stops answering has the header's own
 * "Offline" for it.
 */
const troubles=[[/^Temporal is not reachable at /,'Temporal down'],[/^No Crucible worker is running for this state\. /,'Worker down']];
const staleState='Out of date';
/** Names the stale-state line in the stored choices: its words move with the time of the last refresh. */
const staleKey='stale-state';
/**
 * Lists the open warnings in `mount` and returns what the bell and the header show for them (#1104): what is listed, whether one of it is
 * serious, and the header's words for a serious state. Hide takes a warning off the list; the state itself stays in the header until it ends.
 */
export function dashboardWarnings(mount,h,view,options){
  const {problem,offline,refreshedAt,quiet=false,now=Date.now()}=options;
  const snapshot=view?.superagent;
  const rows=new Map((snapshot?.events??[]).map(row=>[row.event.id,row]));
  const events=new Map(superagentWarningEvents(snapshot).map(event=>[event.id,{event}]));
  const escalations=new Map([...events.values()].filter(({event})=>event.kind==='escalation'&&event.relatedEvent)
    .map(({event})=>[event.relatedEvent,event]));
  const {records:previous,dismissedEvents:previousDismissals}=savedWarnings(mount);
  const previousEvents=new Map([...previous.values()].filter(record=>record.eventId).map(record=>[record.eventId,record]));
  const local=view?new Map():new Map(previous);
  const banners=new Map((view?.banners??[]).map((message,index)=>[message,{
    row:rows.get(view.bannerEvents?.[index]),key:view.bannerKeys?.[index],
  }]));
  const dismissedEvents=new Set([...previousDismissals].filter(id=>!snapshot||rows.has(id)));
  for(const [message,record] of previous){
    if(!record.handled||record.eventId)continue;
    const banner=banners.get(message),current=banner?.row?.event;
    const key=record.warningKey??banner?.key??current?.warningKey;
    let first;
    // The watcher can record several occurrences before the browser renders again.
    for(const {event} of rows.values()){
      const matches=event.id===current?.id||key&&event.warningKey===key;
      if(event.kind!=='banner'||!matches||event.time<(record.observedAt??record.time))continue;
      if(!first||event.time<=first.time)first=event;
    }
    if(!first)continue;
    previousEvents.set(first.id,{...record,eventId:first.id});
    dismissedEvents.add(first.id);
  }
  for(const {event} of events.values())
    if(dismissedEvents.has(event.id)||dismissedEvents.has(event.relatedEvent))events.delete(event.id);
  // An unanswering server already says the state is old: one line for one problem.
  const stale=view&&!offline?staleness(refreshedAt??view.at,now):'';
  const messages=new Set([...banners.keys(),problem,offline,stale&&staleKey].filter(Boolean));
  const wordsOf=message=>message===staleKey?stale:readableWarning(message,view);
  const troubleOf=message=>message===offline?'Offline':message===problem||message===staleKey?staleState:troubles.find(([line])=>line.test(message))?.[1]??'';
  // A stopped worker's warning changes its words while the worker stays down (restarting, waiting, failing): the wait belongs to the state.
  const since=new Map();
  for(const [message,{seen}] of previous){
    const trouble=troubleOf(message);
    if(trouble&&seen!==undefined)since.set(trouble,Math.min(since.get(trouble)??seen,seen));
  }
  // A quiet reconnect (#960) leaves out what this page itself says about the connection; the choices for it wait for the answer.
  if(quiet)for(const [message,record] of previous)if(record.own)local.set(message,record);
  const inForce=new Set(),shown=[];
  for(const message of messages){
    const banner=banners.get(message),row=banner?.row;
    const event=row?.event;
    const previousMessage=previous.get(message);
    const prior=(event&&previousEvents.get(event.id))??
      (previousMessage?.eventId||event&&previousMessage?.handled?undefined:previousMessage);
    let record=prior??{time:event?.time??new Date(now).toISOString(),observedAt:view?.at,warningKey:banner?.key,...(banner?{}:{own:true})};
    if(event&&(!record.eventId||row.handledBy&&!record.handled))
      record={...record,eventId:event.id,handled:record.handled||!!row.handledBy};
    const passing=message===problem||message===offline||passingReasons.has(event?.reason)||passingLine.test(message);
    const trouble=troubleOf(message);
    // Timed by this browser's clock from when it first saw the warning, so a skewed clock cannot skip or double the wait.
    if((passing||trouble)&&record.seen===undefined){
      const start=passing?now:now-warningSettleMs;
      record={...record,seen:Math.min(since.get(trouble)??start,start)};
    }
    local.set(message,record);
    if(row){
      for(const {event} of events.values()){
        const source=event.kind==='escalation'?rows.get(event.relatedEvent)?.event:event;
        if(source?.id===row.event.id||row.event.warningKey&&source?.warningKey===row.event.warningKey)events.delete(event.id);
      }
    }
    if(passing&&now-record.seen<warningSettleMs)continue;
    inForce.add(trouble);
    if(record.handled||dismissedEvents.has(event?.id))continue;
    if(event){
      const warning=escalations.get(event.id)??event;
      events.set(warning.id,{event:warning,message,time:record.time,trouble});
    }else shown.push({message,time:record.time,trouble});
  }
  for(const [id,{message}] of events){
    if(message!==undefined)continue;
    const record=previousEvents.get(id);
    if(record?.handled){
      local.set(id,record);
      events.delete(id);
    }
  }
  const state={records:local,dismissedEvents};
  if(!localWarnings.has(mount)||local.size!==previous.size||[...local].some(([message,record])=>previous.get(message)!==record)
    ||dismissedEvents.size!==previousDismissals.size||[...dismissedEvents].some(id=>!previousDismissals.has(id)))
    saveWarnings(mount,state);
  else localWarnings.set(mount,state);
  const dismiss=(key,record)=>{
    const state=savedWarnings(mount),{records}=state;
    records.set(key,{...(record??records.get(key)),handled:true});
    saveWarnings(mount,state);
    const left=dashboardWarnings(mount,h,view,options);
    options.hidden?.(left);
  };
  const warnings=[...[...events.values()].map(({event,message,time=event.time,trouble=''})=>({key:trouble||(message??event.id),event,time,trouble,
    text:message===undefined?eventWarning(event):wordsOf(message),
    hide:()=>dismiss(message??event.id,message===undefined?{eventId:event.id,time:event.time}:undefined)})),
  ...shown.map(({message,time,trouble})=>({key:trouble||message,time,trouble,text:wordsOf(message),hide:()=>dismiss(message)}))]
    // What stops the work comes first, then the newest.
    .sort((a,b)=>Number(!!b.trouble)-Number(!!a.trouble)||Date.parse(b.time)-Date.parse(a.time));
  const key=JSON.stringify(warnings.map(row=>[row,clock(row.time,now)]));
  if(mount.dataset.key!==key){
    mount.dataset.key=key;
    mount.replaceChildren(...warnings.map(row=>warningRow(h,row,now)));
  }
  return {listed:warnings.map(({key,text})=>({key,text})),serious:warnings.some(({trouble})=>trouble),
    trouble:[...troubles.map(([,word])=>word),staleState].find(word=>inForce.has(word))??''};
}

export function renderSuperagentPage(page,snapshot,owner,selection,deps){
  const {h,kept}=deps;
  const ui=pageState();
  const {registrations=[],schedules=[],events=[],log=[],answers=[],permissions=[],detectorHeartbeat=null}=snapshot??{};
  const panel=superagentPanel(snapshot);
  const key=JSON.stringify([registrations,schedules,events,log,answers,permissions,snapshot?.recentActions,panel?.down,owner,selection,logState.groups,logState.total,logState.next,logState.failed,logState.linked]);
  const clockLine=()=>h('p',{class:'muted superagent-detector'},'Detector heartbeat ',date(h,detectorHeartbeat,'Unavailable'));
  if(page.dataset.key===key){
    // A refresh that changed nothing still tries again what failed: the action log, and a decision link's lookup.
    const again=logState.failedFor!==undefined&&ui.log&&deps.fetchLog&&!logState.loading,link=logState.retryLink&&selection.decision;
    if(again||link){
      logState.failedFor=undefined;logState.retryLink=false;
      delete page.dataset.key;renderSuperagentPage(page,snapshot,owner,selection,deps);
      return;
    }
    showReachFreshness(page,snapshot,deps.freshness);
    if(page.dataset.detector!==String(detectorHeartbeat))page.querySelector('.superagent-detector')?.replaceWith(clockLine());
    page.dataset.detector=String(detectorHeartbeat);
    return;
  }
  const active=page.ownerDocument.activeElement;
  const focus=page.contains(active)?active.dataset.superagentFocus:undefined;
  page.dataset.key=key;page.dataset.detector=String(detectorHeartbeat);

  const data=entries=>h('dl',{class:'superagent-data'},entries.map(([label,value])=>h('div',null,h('dt',null,label),h('dd',null,value))));
  const block=(title,body,empty)=>h('section',{class:'superagent-section card'},h('h3',null,title),
    body.length?h('ul',{class:'superagent-items'},body):h('p',{class:'muted'},empty));
  const title=(name,status,tone,reach)=>h('div',{class:'superagent-item-title'},h('strong',null,name),
    h('span',{class:'superagent-state '+tone,...reach?{'data-reach':status,'data-tone':tone}:{}},status));
  const listeners=registrations.map(entry=>{
    const {name,superagent,paused}=entry;
    const reach=entry.reach,{chatUnreachable,stuck,resume}=reach,waking=superagent?.waking;
    const status=reachLabels[reach.state];
    return h('li',null,title(name,status,
      reach.reachable&&!chatUnreachable?'listening':stuck||chatUnreachable?'unhandled':resume||superagent?'quiet':'',true),
      data([['Tool and wake method',[superagent?.tool,entry.method].filter(Boolean).join(' · ')],
        ['Scope',[entry.project,entry.goal].filter(Boolean).join(' / ')||'All goals'],['Events',entry.events.join(', ')],
        ['Last event',entry.lastEvent?h('a',{href:'/superagent?event='+encodeURIComponent(entry.lastEvent)},entry.lastEvent):'None'],
        ...(entry.chat?[['Connected chat',entry.chat.session]]:[]),
        ['Last wake',entry.lastWake?[date(h,entry.lastWake),' · '+entry.lastWakeResult]:'Never'],
        ...(superagent?[[ 'Last heartbeat',date(h,superagent.lastHeartbeat)],['Permissions',superagent.permissions.join(', ')||'None'],
          ...(superagent.startGrants?.length?[['Start grants',superagent.startGrants.map(grant=>grant.project).join(', ')]]:[]),
          ['Deadlines',`Pick up ${superagent.pickupMs/1000}s · handle ${superagent.handlingMs/1000}s`],
          ['Lease and listening',`${superagent.leaseMs/1000}s lease · ${superagent.listeningMs/1000}s listening window`]]:[]),
        ...(waking?[
          ['Standing session',waking.session||'None'],
          ['Wake limits',`${waking.limits.minIntervalMs/1000}s interval · ${waking.limits.runsPerHour}/hour · ${waking.limits.runsPerDay}/day · ${waking.limits.maxRunMs/1000}s duration`],
          ...(waking.run?[['Running until',date(h,waking.run.deadline)]]:[]),
          ...(waking.cooldownUntil?[['Waking resumes',date(h,waking.cooldownUntil)]]:[]),
        ]:[])]),
      paused&&superagent?h('p',{class:'muted'},'Paused by '+(superagent.pause?.by??'owner'),
        superagent.pause?.at?[' · ',date(h,superagent.pause.at)]:null):null,
      entry.chat?.failure?h('p',{class:'superagent-escalated'},'chat unreachable: '+entry.chat.failure+(chatGone.test(entry.chat.failure)?
        ' Reconnect it from the chat with: crucible superagent connect --as '+name:'')):null,
      entry.chat?.replacementFailures?.map(({session,reason})=>h('p',{class:'superagent-escalated'},
        'Previous chat '+session+' unreachable: '+reason)),
      waking?.pausedReason?h('p',{class:'superagent-escalated'},waking.pausedReason):null,
      superagent?h('p',{class:'muted'},'Owner authority: '+((superagent.ownerProjects??[]).map(project=>project==='*'?'all projects':project).join(', ')||'none')):null);
  });
  const scheduleRows=schedules.map(item=>h('li',null,title(item.name,item.paused?'Paused':item.nextRun?'Scheduled':'Finished','quiet'),
    data([['Listener',item.registration],['Time',item.cron?item.cron+' (UTC)':date(h,item.at)],
      ['Next run',date(h,item.nextRun,'Finished')],['Last run',date(h,item.lastRun)]]),
    item.note?h('p',null,item.note):null));
  const eventBody=({event,status,claim,escalatedAt,escalation,handledAt,handledBy,registrations:names})=>[
    h('p',null,event.reason),event.note?h('p',null,event.note):null,
    data([['Event',h('code',null,event.id)],['Detected',date(h,event.time)],
      ...(event.relatedEvent?[['Related event',h('a',{href:'/superagent?event='+encodeURIComponent(event.relatedEvent)},event.relatedEvent)]]:[]),
      ...(event.project||event.goal||event.ticket?[['Scope',[event.project,event.goal,event.ticket].filter(Boolean).join(' / ')]]:[]),
      ...(names.length?[['Listeners',names.join(', ')]]:[])]),
    claim?h('p',null,'Claimed by '+claim.name,' since ',date(h,claim.since),' · lease until ',date(h,claim.until)):null,
    escalatedAt?h('p',{class:'superagent-escalated'},escalation+' Escalated ',date(h,escalatedAt)):null,
    handledAt?h('p',null,'Warning marked handled by '+handledBy+' ',date(h,handledAt)):null];
  const eventLabel=({event})=>event.schedule??labels[event.kind]??event.kind;
  const eventRow=row=>h('li',{id:'superagent-event-'+row.event.id,
    class:selection.event===row.event.id?'superagent-selected':undefined},title(eventLabel(row),statuses[row.status],row.status),eventBody(row));
  // The newest outcome the log holds for an event, for the one-line summary of a handled one.
  // The server computes it over the whole log, which the snapshot carries only the newest rows of (#926).
  const outcomes=new Map(Object.entries(snapshot?.outcomes??{}));
  for(const row of log)if(row.event&&!outcomes.has(row.event)&&row.action!=='claim')outcomes.set(row.event,row.result);
  const handledRow=row=>{
    const {event}=row,result=outcomes.get(event.id);
    return h('li',{id:'superagent-event-'+event.id,class:'superagent-handled-event'},
      kept('superagent-event:'+event.id,null,h('summary',null,
        [eventLabel(row),event.project,'Handled'+(row.handledBy?' by '+row.handledBy:result&&result!=='handled'?' ('+result+')':'')].filter(Boolean).join(' · ')+' · ',
        date(h,row.handledAt??event.time)),eventBody(row)));
  };
  // A details element whose open state is kept in this browser.
  const fold=(attributes,field,...children)=>{
    const node=h('details',{...attributes,open:ui[field],ontoggle:()=>{
      if(node.isConnected&&ui[field]!==node.open){ui[field]=node.open;savePageState();if(field==='log'&&node.open)redo();}}},...children);
    return node;
  };
  const redo=()=>{delete page.dataset.key;renderSuperagentPage(page,snapshot,owner,selection,deps);};
  // Asks the server for the visible part of the action log: the first `ui.limit` rows again when the filter, the window or the newest row changed,
  // or the next older page (`more`). A newer answer than the one asked for is never overwritten by a slower one.
  const loadLog=async(more=false)=>{
    if(!deps.fetchLog||logState.loading&&!more)return;
    const params=new URLSearchParams({filter:ui.filter,limit:String(more?logStep:Math.min(ui.limit,100))});
    if(more&&logState.next!==null)params.set('before',String(logState.next));
    const asked={filter:ui.filter,head:snapshot?.logHead??null},sequence=++logState.sequence;
    logState.loading=true;
    try{
      const result=await deps.fetchLog(params);
      if(!result||result.problem||!Array.isArray(result.groups))throw Error(result?.problem??'No log');
      // A slower answer never overwrites a newer one, and an answer for a filter no longer shown is dropped.
      if(asked.filter!==ui.filter||sequence!==logState.sequence)return;
      const seen=new Set(logState.groups.flat().map(row=>row.id));
      logState.groups=more?[...logState.groups,...result.groups.filter(group=>!seen.has(group[0].id))]:result.groups;
      // An older page says nothing about the newest row: it never records the head, so a reload it overtook is asked for again by the next render.
      Object.assign(logState,more?{limit:ui.limit,total:result.total,next:result.next}:{filter:asked.filter,head:asked.head,limit:ui.limit,total:result.total,next:result.next},
        {failed:false,failedFor:undefined});
    }catch{
      // Nothing is recorded as read, and the page does not ask again by itself: the next refresh does, as it says.
      if(sequence===logState.sequence){logState.failed=true;logState.failedFor=JSON.stringify([asked.filter,asked.head]);}
    }
    finally{if(sequence===logState.sequence)logState.loading=false;}
    redo();
  };

  const actionDetails=row=>h('div',{class:'superagent-action-detail'},
    row.decision?h('pre',null,row.decision):null,
    data([['Actor',row.superagent+(row.authority?' (as owner)':'')],['Result',row.result],['Time',date(h,row.time)],
      ...(row.event?[['Event',h('a',{href:'/superagent?event='+encodeURIComponent(row.event)},row.event)]]:[]),
      ...(row.reason?[['Reason',row.reason]]:[])]));
  // A decision link names a row the window may not hold: the server finds it, wherever it sits and whatever the filter hides (#926).
  const known=findDecision([...log,...answers],selection.decision);
  // `answers` can hold a row the log window no longer does: the server finds it too, so the action log can open on it.
  const inWindow=known&&log.some(row=>row.id===known.id);
  if(selection.decision&&!inWindow&&deps.fetchLog&&logState.linkedKey!==selection.decision){
    logState.linkedKey=selection.decision;logState.linked=undefined;
    // A row already known is asked for by its own id: an `event:action` key names the newest of several rows.
    deps.fetchLog(new URLSearchParams({decision:known?String(known.id):selection.decision})).then(result=>{
      if(!result||result.problem)throw Error(result?.problem??'No row');
      logState.linked=result.row??null;redo();
    },()=>{if(logState.linkedKey===selection.decision){logState.linkedKey=undefined;logState.retryLink=true;}});
  }
  const linked=logState.linkedKey===selection.decision?logState.linked:undefined;
  const selected=known??linked??undefined;
  const inLog=selected&&(inWindow||linked?.id===selected.id)?selected:undefined;
  const event=events.find(row=>row.event.id===selection.event);
  // A link to a decision opens the action log, whatever the owner had closed or filtered.
  const target=JSON.stringify([selection.decision,selection.event]);
  // The row may arrive after the first render of the link, so the log opens once per link, when its row is known.
  if(inLog&&page.dataset.opened!==target){page.dataset.opened=target;if(!ui.log){ui.log=true;savePageState();}}
  if(ui.log&&deps.fetchLog&&!logState.loading&&(logState.filter!==ui.filter||logState.head!==(snapshot?.logHead??null))
    &&logState.failedFor!==JSON.stringify([ui.filter,snapshot?.logHead??null]))queueMicrotask(()=>loadLog());
  const present=new Set(events.map(row=>row.event.id));
  const stale=[...ui.cleared].filter(id=>!present.has(id));
  if(stale.length){for(const id of stale)ui.cleared.delete(id);savePageState();}
  const pending=events.filter(row=>row!==event&&row.status!=='handled');
  const handled=events.filter(row=>row!==event&&row.status==='handled'&&!ui.cleared.has(row.event.id));
  const hiddenCount=events.filter(row=>row!==event&&row.status==='handled'&&ui.cleared.has(row.event.id)).length;
  const clean=(label,click)=>h('button',{type:'button',class:'secondary','data-superagent-focus':'events-clean',onclick:click},label);
  const eventsBlock=h('section',{class:'superagent-section superagent-events card'},h('h3',null,'Events'),
    pending.length?h('ul',{class:'superagent-items'},pending.map(eventRow)):h('p',{class:'muted'},events.length?'Nothing open.':'No events.'),
    handled.length?fold({class:'superagent-handled'},'handled',h('summary',{'data-superagent-focus':'handled'},'Handled ('+handled.length+')'),
      h('ul',{class:'superagent-items'},handled.map(handledRow))):null,
    handled.length||hiddenCount?h('div',{class:'superagent-clean'},
      handled.length?clean('Clear handled',()=>{for(const row of handled)ui.cleared.add(row.event.id);savePageState();redo();}):null,
      hiddenCount?clean('Show cleared',()=>{ui.cleared.clear();savePageState();redo();}):null,
      hiddenCount?h('span',{class:'muted'},hiddenCount+' hidden from this page; nothing is deleted'):null):null);
  // The action log: the server filters and pages it; repeats are folded into one row and rows are grouped by day.
  const groups=logState.filter===ui.filter?logState.groups:[];
  const pinned=inLog&&!groups.some(group=>group.some(row=>row.id===inLog.id))?inLog:undefined;
  const logEntry=rows=>{
    const [row]=rows,who=row.superagent+(row.authority?' (as owner)':'');
    const count=rows.length>1?' × '+rows.length:'';
    const chosen=rows.some(item=>item.id===inLog?.id);
    return h('li',{class:'superagent-log-entry'+(chosen?' superagent-selected':''),
      'data-selected':chosen?'true':undefined},kept('superagent-log:'+row.id,chosen?{open:true}:null,
      h('summary',null,who+' · '+row.action+count+' · ',date(h,row.time)),
      rows.length>1?data([['Actor',who],['Action',row.action],['Result',row.result],['Entries',String(rows.length)],
        ['Latest',date(h,row.time)],['Earliest',date(h,rows.at(-1).time)]]):actionDetails(row)));
  };
  const days=[];
  for(const group of groups){
    const key=dayKey(group[0].time);
    if(days.at(-1)?.key!==key)days.push({key,label:dayLabel(group[0].time),items:[]});
    days.at(-1).items.push(logEntry(group));
  }
  const total=snapshot?.logTotal??log.length,newest=log.reduce((a,b)=>a>b.time?a:b.time,'');
  const logBlock=total?h('section',{class:'superagent-section card'},fold({class:'superagent-log'},'log',
    h('summary',{'data-superagent-focus':'log'},h('h3',null,'Action log'),' ',
      h('span',{class:'muted'},total+(total===1?' entry':' entries')+(newest?' · latest ':''),newest?date(h,newest):null)),
    h('label',{class:'superagent-log-filter'},'Show ',h('select',{'aria-label':'Show','data-superagent-focus':'log-filter',
      onchange:change=>{ui.filter=change.target.value==='all'?'all':'changes';ui.limit=logStep;savePageState();redo();}},
      h('option',{value:'changes',selected:ui.filter==='changes'},'Decisions and changes'),
      h('option',{value:'all',selected:ui.filter==='all'},'Everything'))),
    pinned?h('ul',{class:'superagent-items'},logEntry([pinned])):null,
    days.length?days.flatMap(day=>[h('h4',{class:'superagent-day'},day.label),h('ul',{class:'superagent-items'},day.items)])
      :logState.failed?h('p',{class:'muted'},'The action log could not be read. It is tried again with the next refresh.')
      :logState.filter===ui.filter&&!logState.loading?h('p',{class:'muted'},'No decisions or changes; choose Everything to see read-only actions.')
      :h('p',{class:'muted'},'Reading the action log…'),
    groups.length&&logState.next!==null?h('p',{class:'superagent-more'},
      h('button',{type:'button',class:'secondary','data-superagent-focus':'log-more',
        onclick:()=>{ui.limit=groups.length+logStep;savePageState();void loadLog(true);}},'Show '+logStep+' more'),' ',
      h('span',{class:'muted'},Math.max(0,logState.total-groups.length)+' more')):null))
    :h('section',{class:'superagent-section card'},h('h3',null,'Action log'),h('p',{class:'muted'},'No actions recorded.'));
  const decisionCard=selection.decision?h('section',{class:'card superagent-selected superagent-decision',id:'superagent-decision',tabindex:'-1',
    'aria-label':'Superagent decision','data-superagent-focus':'decision'},h('h3',null,'Superagent decision'),
    selected?[actionDetails(selected),h('p',{class:'superagent-decision-links'},
      selected.event?h('a',{href:'/superagent?event='+encodeURIComponent(selected.event)},'Event '+selected.event):null,
      selected.event&&selected.goal?' · ':null,
      selected.goal?h('a',{href:'/#detail='+encodeURIComponent(selected.goal)+(selected.outcome?'&ticket='+encodeURIComponent(selected.outcome):'')},'Goal '+selected.goal):null)]
    :h('p',null,'Decision '+selection.decision+' is not in the recent action log.')):null;
  // The panel (#978): who answers for the owner, on which chat and backend, when it last reached Crucible, what it may do and did last.
  const actionRow=row=>h('li',null,h('a',{href:'/superagent?decision='+encodeURIComponent(decisionKey(row))},
    row.action+(row.authority?' (as owner)':'')),' · '+row.result+' · ',date(h,row.time));
  const panelBlock=panel&&h('section',{class:'superagent-section superagent-panel card','aria-labelledby':'superagent-panel-title'},
    h('h3',{id:'superagent-panel-title'},'Who answers for you'),
    panel.down?h('p',{class:'superagent-down',role:'status'},panel.down)
      :h('p',{class:'superagent-up'},'Superagent: connected.'+(panel.agents.some(agent=>agent.connected&&agent.chat)?' Answer Needs you and give instructions in its chat.':'')),
    panel.agents.length?h('ul',{class:'superagent-items'},panel.agents.map(agent=>h('li',null,
      title(agent.name,agent.connected?agent.chat?'Connected':agent.state:agent.unreachable?'Chat unreachable':'Not connected',agent.connected?agent.recent?'listening':'quiet':'unhandled'),
      data([['Chat',agent.chat??'No chat connected'],['Backend',agent.backend],
        ['Last reached Crucible',date(h,agent.lastSeen)],['Permissions',agent.permissions.join(', ')||'None'],
        ['Owner authority',ownerScope(agent.ownerProjects)],
        ['Last actions',agent.actions.length?h('ul',{class:'superagent-actions'},agent.actions.map(actionRow)):'None']])))):null);
  const view=page.ownerDocument.defaultView,scrolled=view?.scrollY;
  page.replaceChildren(...[
    h('header',{class:'superagent-heading'},h('h2',{id:'superagent-title',tabindex:'-1'},'Superagent'),clockLine(),
      h('p',{class:'muted superagent-reach-age',role:'status'})),
    panelBlock,
    decisionCard,
    event?block('Selected event',[eventRow(event)],''):null,
    h('div',{class:'superagent-grid'},h('div',null,block('Listeners',listeners,'No listeners.'),block('Schedules',scheduleRows,'No schedules.')),
      h('div',null,eventsBlock,logBlock)),
  ].filter(Boolean));
  showReachFreshness(page,snapshot,deps.freshness);
  if(view&&scrolled!==undefined)view.scrollTo(0,scrolled);
  trackScroll(page,view,!selection.decision&&!selection.event);
  // A new link target comes into view once; later live refreshes keep the owner's scroll position.
  if(selection.decision||selection.event){
    if(page.dataset.target!==target&&!page.hidden){
      page.dataset.target=target;
      const card=page.querySelector('#superagent-decision')??page.querySelector('.superagent-selected');
      card?.focus({preventScroll:true});card?.scrollIntoView({block:'start'});
    }
  }else{delete page.dataset.target;delete page.dataset.opened;}
  if(focus)[...page.querySelectorAll('[data-superagent-focus]')].find(item=>item.dataset.superagentFocus===focus)?.focus({preventScroll:true});
}

/** The scroll position survives a reload in the same tab (sessionStorage); the first render puts it back. */
function trackScroll(page,view,restore){
  if(!view||scrollInstalled)return;
  scrollInstalled=true;
  try{
    const saved=Number(view.sessionStorage.getItem(scrollKey));
    if(restore&&saved>0&&!page.hidden)view.scrollTo(0,saved);
  }catch{/* Storage may be disabled. */}
  view.addEventListener('scroll',()=>{
    if(page.hidden)return;
    try{view.sessionStorage.setItem(scrollKey,String(Math.round(view.scrollY)));}catch{/* Storage may be disabled. */}
  },{passive:true});
}
