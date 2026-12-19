import {clock,duration,staleness} from './view.js';

const labels={'needs-owner':'Owner hold',banner:'Warning','goal-ended':'Goal finished',idle:'Factory idle',progress:'Progress',
  scheduled:'Scheduled reminder',escalation:'Escalation'};
const reachLabels={paused:'Paused',chat:'Chat connected','chat-unreachable':'Chat unreachable',registered:'Registered',listening:'Listening',awake:'Awake',
  wakes:'Wakes automatically',stuck:'Cannot be woken',none:'Not listening'};
const statuses={pending:'Pending',claimed:'Claimed',handled:'Handled',unhandled:'Unhandled'};
const date=(h,value,empty='Never')=>value?h('time',{dateTime:value,title:value},clock(value)):empty;
const dashboardWarningsKey='hf-dashboard-warnings';
const localWarnings=new WeakMap();
const limitFields=[['minIntervalMs','Minimum interval (seconds)',1000,86400],['runsPerHour','Runs per hour',1,3600],
  ['runsPerDay','Runs per day',1,86400],['maxRunMs','Maximum duration (seconds)',1000,86400]];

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

/** The goal a superagent started from an owner's Start work request, linked back to the request (#41). */
export function superagentRequestLink(h,request){
  return request?h('p',{class:'superagent-attribution'},'Requested through ',h('strong',null,request.superagent),' · ',
    h('a',{href:'/superagent?event='+encodeURIComponent(request.event)},'Start request')):null;
}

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

/**
 * Where Start work goes for a project: `{superagent}` when a connected superagent holds its start grant, `{fallback,reason}` when one
 * holds it but cannot take the request now (the composer says why), nothing without a start grant (#41).
 */
export function startRoute(snapshot,project){
  const holders=(snapshot?.registrations??[]).filter(row=>row.superagent?.startGrants?.some(grant=>grant.project===project)&&
    (!row.project||row.project===project)&&!row.goal);
  const ready=holders.find(row=>!row.paused&&!row.superagent.pause&&row.chat&&!row.chat.failure);
  if(ready)return {superagent:ready.name};
  const row=holders[0];
  if(!row)return undefined;
  const reason=row.paused||row.superagent.pause?row.name+' is paused':row.chat?.failure?row.name+' is unreachable':row.name+' has no connected chat';
  return {fallback:row.name,reason};
}

export function superagentWarningEvents(snapshot){
  const rows=snapshot?.events??[],escalations=rows.filter(row=>row.event.kind==='escalation');
  const reported=new Set(escalations.map(row=>row.event.relatedEvent));
  return [...escalations.filter(row=>!row.handledAt&&row.status!=='handled'&&row.escalationOpen!==false),
    ...rows.filter(row=>!row.handledAt&&row.event.kind!=='escalation'&&row.status==='unhandled'&&!reported.has(row.event.id))]
    .map(row=>row.event);
}

function warningRow(h,event,message,handle,now,time=event.time,direct=undefined){
  return h('p',{class:'banner superagent-warning'},
    h('time',{dateTime:time,title:time},clock(time,now)),' ',
    message??(event.kind==='escalation'
      ? 'Superagent escalation'+(event.superagent?' for '+event.superagent:'')+' · '+event.reason
      : 'Superagent event unhandled: '+event.reason),' ',
    h('a',{href:'/superagent?event='+encodeURIComponent(event.id)},'View event'+(event.ticket?' '+event.ticket:'')),
    direct?h('button',{type:'button',class:'desk-link',onclick:direct},'Send to the Orchestrator directly'):null,
    handle?h('button',{type:'button',class:'desk-link',onclick:()=>handle(event.id)},'Mark handled'):null);
}

/** A missed start-request's text, for the direct send the owner is offered; the escalation names its request. */
const startOf=(rows,event)=>{
  const source=event.startRequest?event:rows.get(event.relatedEvent)?.event;
  return source?.startRequest?source:undefined;
};

export function superagentWarnings(h,snapshot){
  return superagentWarningEvents(snapshot).map(event=>warningRow(h,event));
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
const passingReasons=new Set(['Temporal is unreachable.','The Factory worker is down.','The dashboard could not refresh Factory state.']);
// A worker whose restarts fail is not passing: that warning shows at once (src/watch-events.ts dashboardBanner).
const passingLine=/^(Temporal is not reachable at |No Factory worker is running for this state\. (?!Factory worker restarts are failing\.|Factory worker restart is waiting because worker\.log could not record the attempt\.))/;
export const warningSettleMs=60_000;

export function dashboardWarnings(mount,h,view,options){
  const {problem,offline,refreshedAt,handle,direct,now=Date.now()}=options;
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
  const messages=new Set([...banners.keys(),problem,offline,view&&!offline?staleness(refreshedAt??view.at,now):''].filter(Boolean));
  const shown=[];
  for(const message of messages){
    const banner=banners.get(message),row=banner?.row;
    const event=row?.event;
    const previousMessage=previous.get(message);
    const prior=(event&&previousEvents.get(event.id))??
      (previousMessage?.eventId||event&&previousMessage?.handled?undefined:previousMessage);
    let record=prior??{time:event?.time??new Date(now).toISOString(),observedAt:view?.at,warningKey:banner?.key};
    if(event&&(!record.eventId||row.handledBy&&!record.handled))
      record={...record,eventId:event.id,handled:record.handled||!!row.handledBy};
    local.set(message,record);
    if(row){
      for(const {event} of events.values()){
        const source=event.kind==='escalation'?rows.get(event.relatedEvent)?.event:event;
        if(source?.id===row.event.id||row.event.warningKey&&source?.warningKey===row.event.warningKey)events.delete(event.id);
      }
    }
    if(record.handled||dismissedEvents.has(event?.id))continue;
    const passing=message===problem||message===offline||passingReasons.has(event?.reason)||passingLine.test(message);
    // Timed by this browser's clock from when it first saw the warning, so a skewed clock cannot skip or double the wait.
    if(passing&&record.seen===undefined){record={...record,seen:now};local.set(message,record);}
    if(passing&&now-record.seen<warningSettleMs)continue;
    if(event){
      const warning=escalations.get(event.id)??event;
      events.set(warning.id,{event:warning,message,time:record.time});
    }else shown.push([message,record.time]);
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
    dashboardWarnings(mount,h,view,options);
  };
  const warnings=[...events.values()];
  const key=JSON.stringify([shown.map(([message,time])=>[message,time,clock(time,now)]),!!handle,!!direct,
    warnings.map(row=>[row,clock(row.time??row.event.time,now)])]);
  if(mount.dataset.key===key)return;
  mount.dataset.key=key;
  const expanded=mount.querySelector('details')?.open??false;
  const items=[...warnings.map(({event,message,time})=>warningRow(h,event,message,handle??(()=>
    dismiss(message??event.id,message===undefined?{eventId:event.id,time:event.time}:undefined)),now,time,
    direct&&startOf(rows,event)?()=>direct(startOf(rows,event),event):undefined)),
    ...shown.map(([message,time])=>h('p',{class:'banner'},h('time',{dateTime:time,title:time},clock(time,now)),
      ' ',h('span',{class:'warning-message'},message),
      h('button',{type:'button',class:'desk-link',onclick:()=>dismiss(message)},'Mark handled')))];
  mount.replaceChildren(...(items.length>1
    ?[h('details',{class:'banner-fold',open:expanded},h('summary',null,items.length+' warnings'),items)]
    :items));
}

export function renderSuperagentPage(page,snapshot,owner,selection,deps){
  const {h,act,kept,actionAttrs,actionKey,projects=[]}=deps;
  const ui=pageState();
  const {registrations=[],schedules=[],events=[],log=[],answers=[],permissions=[],detectorHeartbeat=null}=snapshot??{};
  // Owner authority is chosen per project below, never with one checkbox for every project (#828).
  const editablePermissions=permissions.filter(permission=>permission!=='start'&&permission!=='owner');
  const key=JSON.stringify([registrations,schedules,events,log,answers,permissions,owner,selection,projects,logState.groups,logState.total,logState.next,logState.failed,logState.linked]);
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
  const drafts=new Map([...page.querySelectorAll('.superagent-permission-form')].filter(form=>form.dataset.draft==='true')
    .map(form=>{
      const current=JSON.parse(form.dataset.permissions),values=new FormData(form),selected=values.getAll('permission');
      return [form.dataset.name,{grant:selected.filter(permission=>!current.includes(permission)),
        revoke:current.filter(permission=>!selected.includes(permission)),ownerProjects:values.getAll('owner-project')}];
    }));
  const limitDrafts=new Map([...page.querySelectorAll('.superagent-limit-form')].filter(form=>form.dataset.draft==='true')
    .map(form=>[form.dataset.name,new FormData(form)]));
  const active=page.ownerDocument.activeElement;
  const focus=page.contains(active)?active.dataset.superagentFocus:undefined;
  page.dataset.key=key;page.dataset.detector=String(detectorHeartbeat);

  const command=(label,kind,extra,confirmText)=>owner?h('button',{type:'button',class:'secondary',
    ...actionAttrs(actionKey(undefined,kind,extra)),'data-superagent-focus':label,
    onclick:()=>{if(!confirmText||confirm(confirmText))void act(undefined,kind,extra);}},label):null;
  const data=entries=>h('dl',{class:'superagent-data'},entries.map(([label,value])=>h('div',null,h('dt',null,label),h('dd',null,value))));
  const block=(title,body,empty)=>h('section',{class:'superagent-section card'},h('h3',null,title),
    body.length?h('ul',{class:'superagent-items'},body):h('p',{class:'muted'},empty));
  const title=(name,status,tone,reach)=>h('div',{class:'superagent-item-title'},h('strong',null,name),
    h('span',{class:'superagent-state '+tone,...reach?{'data-reach':status,'data-tone':tone}:{}},status));
  const permissionEditor=(name,current,ownerProjects)=>{
    if(!owner)return null;
    const draft=drafts.get(name);
    const selected=new Set([...current,...(draft?.grant??[])].filter(permission=>!draft?.revoke.includes(permission)));
    const ownerSelected=new Set(draft?.ownerProjects??ownerProjects);
    // Owner authority is separate from the listening scope, so every project is offered (public #84).
    const ownerChoices=permissions.includes('owner')?[...new Set([...projects,'*',...ownerProjects])]:[];
    const form=h('form',{class:'superagent-permission-form','data-name':name,'data-permissions':JSON.stringify(current),'data-draft':String(!!draft),
      onchange:()=>{form.dataset.draft='true';},onsubmit:async event=>{
        event.preventDefault();
        const data=new FormData(form),values=data.getAll('permission'),chosen=data.getAll('owner-project');
        const grant=values.filter(value=>!current.includes(value)),revoke=current.filter(value=>!values.includes(value));
        const ownerChanged=chosen.length!==ownerProjects.length||chosen.some(project=>!ownerProjects.includes(project));
        form.dataset.draft='false';
        if(!await act(undefined,'superagent-permissions',{name,grant,revoke,...ownerChanged?{ownerProjects:chosen}:{}}))form.dataset.draft='true';
      }},h('div',{class:'superagent-permission-options'},editablePermissions.map(permission=>h('label',null,
        h('input',{type:'checkbox',name:'permission',value:permission,checked:selected.has(permission),
          'data-superagent-focus':name+' '+permission}),' ',permission))),
      ownerChoices.length?h('fieldset',{class:'superagent-owner-projects'},h('legend',null,'Owner authority'),
        h('div',{class:'superagent-permission-options'},ownerChoices.map(project=>h('label',null,
          h('input',{type:'checkbox',name:'owner-project',value:project,checked:ownerSelected.has(project),
            'data-superagent-focus':name+' owner '+project}),' ',project==='*'?'all projects':project)))):null,
      h('button',{type:'submit',class:'secondary'},'Save permissions'));
    return kept('superagent-permissions:'+name,null,h('summary',null,'Change permissions'),form);
  };
  // Start is granted per project, and a stale grant is re-approved by granting it again from the project as it is now (#42).
  const startEditor=(name,grants,{project,goal})=>{
    if(!owner||goal)return null;
    const approved=new Set(grants.map(grant=>grant.project));
    const choices=(project?[project]:projects).filter(item=>!approved.has(item));
    return h('div',{class:'superagent-start-grants'},
      grants.map(grant=>command('Re-approve start for '+grant.project,'superagent-start-grant',{name,project:grant.project},
        `Approve the current checks and worker permissions of ${grant.project} for ${name}?`)),
      choices.map(item=>command('Grant start for '+item,'superagent-start-grant',{name,project:item},
        `Let ${name} start work in ${item} with its current checks and worker permissions?`)));
  };
  const limitEditor=(name,limits)=>{
    if(!owner)return null;
    const draft=limitDrafts.get(name);
    const form=h('form',{class:'superagent-limit-form','data-name':name,'data-draft':String(!!draft),
      oninput:()=>{form.dataset.draft='true';},onsubmit:async e=>{
        e.preventDefault();
        const values=new FormData(form);
        const limits=Object.fromEntries(limitFields.map(([key,,scale])=>[key,Number(values.get(key))*scale]));
        form.dataset.draft='false';
        if(!await act(undefined,'superagent-limits',{name,limits}))form.dataset.draft='true';
      }},h('div',{class:'superagent-limit-fields'},limitFields.map(([key,label,scale,max])=>h('label',null,label,
        h('input',{type:'number',name:key,min:1,max,required:true,value:draft?.get(key)??limits[key]/scale,
          'data-superagent-focus':name+' '+key})))),h('button',{type:'submit',class:'secondary'},'Save wake limits'));
    return kept('superagent-limits:'+name,null,h('summary',null,'Change wake limits'),form);
  };
  const listeners=registrations.map(entry=>{
    const {name,superagent,paused}=entry;
    const reach=entry.reach,{chatUnreachable,stuck,resume}=reach,waking=superagent?.waking;
    const status=reachLabels[reach.state];
    return h('li',null,title(name,status,
      reach.reachable?'listening':stuck||chatUnreachable?'unhandled':resume||superagent?'quiet':'',true),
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
      entry.chat?.failure?h('p',{class:'superagent-escalated'},'chat unreachable: '+entry.chat.failure+(/ not found\./.test(entry.chat.failure)?
        ' Reconnect it from the chat with: crucible superagent connect --session "<current name>" --as '+name:'')):null,
      entry.chat?.replacementFailures?.map(({session,reason})=>h('p',{class:'superagent-escalated'},
        'Previous chat '+session+' unreachable: '+reason)),
      waking?.pausedReason?h('p',{class:'superagent-escalated'},waking.pausedReason):null,
      superagent?permissionEditor(name,superagent.permissions.filter(permission=>permission!=='start'&&permission!=='owner'),
        superagent.ownerProjects??[]):null,
      superagent?startEditor(name,superagent.startGrants??[],entry):null,
      waking?limitEditor(name,waking.limits):null,
      owner?h('div',{class:'superagent-controls'},command((resume?'Resume ':'Pause ')+name,'superagent-pause',{name,paused:!resume}),
        waking?command('Reset standing session','superagent-reset-session',{name}):null,
        superagent?command('Remove '+name,'superagent-remove',{name},superagent.adopted
          ?`Remove the superagent identity for ${name}?`:`Remove ${name}, its registration and its schedules?`):null):null);
  });
  const scheduleRows=schedules.map(item=>h('li',null,title(item.name,item.paused?'Paused':item.nextRun?'Scheduled':'Finished','quiet'),
    data([['Listener',item.registration],['Time',item.cron?item.cron+' (UTC)':date(h,item.at)],
      ['Next run',date(h,item.nextRun,'Finished')],['Last run',date(h,item.lastRun)]]),
    item.note?h('p',null,item.note):null,
    command((item.paused?'Resume schedule ':'Pause schedule ')+item.name,'superagent-schedule-pause',{name:item.name,paused:!item.paused})));
  const eventBody=({event,status,claim,escalatedAt,escalation,handledAt,handledBy,registrations:names})=>[
    h('p',null,event.reason),event.note?h('p',null,event.note):null,
    data([['Event',h('code',null,event.id)],['Detected',date(h,event.time)],
      ...(event.relatedEvent?[['Related event',h('a',{href:'/superagent?event='+encodeURIComponent(event.relatedEvent)},event.relatedEvent)]]:[]),
      ...(event.startRequest?[['Request',event.startRequest.text],
        ...(event.startRequest.goal?[['Asked from',[event.startRequest.goal,event.startRequest.ticket].filter(Boolean).join(' / ')]]:[]),
        ...(event.startRequest.issue?[['Existing work item',h('a',{href:event.startRequest.issue,target:'_blank',rel:'noopener noreferrer'},event.startRequest.issue)]]:[]),
        ...(event.startRequest.intake?[['Started goal',h('a',{href:'/#detail='+encodeURIComponent(event.startRequest.intake)},event.startRequest.intake)]]:[])]:[]),
      ...(event.project||event.goal||event.ticket?[['Scope',[event.project,event.goal,event.ticket].filter(Boolean).join(' / ')]]:[]),
      ...(names.length?[['Listeners',names.join(', ')]]:[])]),
    claim?h('p',null,'Claimed by '+claim.name,' since ',date(h,claim.since),' · lease until ',date(h,claim.until)):null,
    escalatedAt?h('p',{class:'superagent-escalated'},escalation+' Escalated ',date(h,escalatedAt)):null,
    handledAt?h('p',null,'Warning marked handled by '+handledBy+' ',date(h,handledAt)):null,
    claim?command('Release '+event.id,'superagent-release',{event:event.id}):null];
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
  const view=page.ownerDocument.defaultView,scrolled=view?.scrollY;
  page.replaceChildren(...[
    h('header',{class:'superagent-heading'},h('h2',{id:'superagent-title',tabindex:'-1'},'Superagent'),clockLine(),
      h('p',{class:'muted superagent-reach-age',role:'status'})),
    decisionCard,
    event?block('Selected event',[eventRow(event)],''):null,
    h('div',{class:'superagent-grid'},h('div',null,block('Listeners',listeners,'No watcher registrations.'),block('Schedules',scheduleRows,'No schedules.')),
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
