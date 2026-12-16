import {clock,staleness} from './view.js';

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

const pageKey='hf-superagent-page',scrollKey='hf-superagent-scroll',logStep=20;
/** Read-only actions: the default action log view leaves them out, except when they were refused. */
const readOnlyActions=new Set(['list','list schedules','heartbeat','status','watch','watch list','watch wait','watch ack','log','brief','show','notes']);
const readOnly=row=>readOnlyActions.has(row.action)&&row.result!=='refused';
let ui,scrollInstalled=false;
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
  const messages=new Set([...banners.keys(),problem,offline,view?staleness(refreshedAt??view.at,now):''].filter(Boolean));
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
  const key=JSON.stringify([registrations,schedules,events,log,answers,permissions,owner,selection,projects]);
  const clockLine=()=>h('p',{class:'muted superagent-detector'},'Detector heartbeat ',date(h,detectorHeartbeat,'Unavailable'));
  if(page.dataset.key===key){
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
  const title=(name,status,tone)=>h('div',{class:'superagent-item-title'},h('strong',null,name),h('span',{class:'superagent-state '+tone},status));
  const permissionEditor=(name,current,ownerProjects,{project,goal})=>{
    if(!owner)return null;
    const draft=drafts.get(name);
    const selected=new Set([...current,...(draft?.grant??[])].filter(permission=>!draft?.revoke.includes(permission)));
    const ownerSelected=new Set(draft?.ownerProjects??ownerProjects);
    // A registration scoped to one project can hold owner authority for that project only, one scoped to a goal for none.
    const ownerChoices=permissions.includes('owner')?[...new Set([...goal?[]:project?[project]:[...projects,'*'],...ownerProjects])]:[];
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
      reach.reachable?'listening':stuck||chatUnreachable?'unhandled':resume||superagent?'quiet':''),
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
        superagent.ownerProjects??[],entry):null,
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
  const outcomes=new Map();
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
      if(node.isConnected&&ui[field]!==node.open){ui[field]=node.open;savePageState();}}},...children);
    return node;
  };
  const redo=()=>{delete page.dataset.key;renderSuperagentPage(page,snapshot,owner,selection,deps);};
  const actionDetails=row=>h('div',{class:'superagent-action-detail'},
    row.decision?h('pre',null,row.decision):null,
    data([['Actor',row.superagent+(row.authority?' (as owner)':'')],['Result',row.result],['Time',date(h,row.time)],
      ...(row.event?[['Event',h('a',{href:'/superagent?event='+encodeURIComponent(row.event)},row.event)]]:[]),
      ...(row.reason?[['Reason',row.reason]]:[])]));
  const selected=findDecision([...log,...answers],selection.decision);
  const inLog=selected&&log.find(row=>row.id===selected.id);
  const event=events.find(row=>row.event.id===selection.event);
  // A link to a decision opens the action log, whatever the owner had closed or filtered.
  const target=JSON.stringify([selection.decision,selection.event]);
  if(inLog&&page.dataset.target!==target&&!ui.log){ui.log=true;savePageState();}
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
  // The action log: filtered, repeats folded into one row, grouped by day and shown 20 at a time.
  const shown=log.filter(row=>ui.filter==='all'||!readOnly(row)||row===inLog);
  const groups=[];
  for(const row of shown){
    const last=groups.at(-1)?.[0];
    if(last&&row!==inLog&&last!==inLog&&last.superagent===row.superagent&&last.action===row.action&&last.result===row.result&&
      !last.authority===!row.authority&&last.event===row.event&&last.decision===row.decision&&last.reason===row.reason)groups.at(-1).push(row);
    else groups.push([row]);
  }
  const reach=Math.max(ui.limit,groups.findIndex(group=>group[0]===inLog)+1);
  const visible=groups.slice(0,reach);
  const logEntry=rows=>{
    const [row]=rows,who=row.superagent+(row.authority?' (as owner)':'');
    const count=rows.length>1?' × '+rows.length:'';
    return h('li',{class:'superagent-log-entry'+(inLog?.id===row.id?' superagent-selected':''),
      'data-selected':inLog?.id===row.id?'true':undefined},kept('superagent-log:'+row.id,inLog?.id===row.id?{open:true}:null,
      h('summary',null,who+' · '+row.action+count+' · ',date(h,row.time)),
      rows.length>1?data([['Actor',who],['Action',row.action],['Result',row.result],['Entries',String(rows.length)],
        ['Latest',date(h,row.time)],['Earliest',date(h,rows.at(-1).time)]]):actionDetails(row)));
  };
  const days=[];
  for(const group of visible){
    const key=dayKey(group[0].time);
    if(days.at(-1)?.key!==key)days.push({key,label:dayLabel(group[0].time),items:[]});
    days.at(-1).items.push(logEntry(group));
  }
  const logBlock=log.length?h('section',{class:'superagent-section card'},fold({class:'superagent-log'},'log',
    h('summary',{'data-superagent-focus':'log'},h('h3',null,'Action log'),' ',
      h('span',{class:'muted'},log.length+(log.length===1?' entry':' entries')+' · latest ',date(h,log.reduce((a,b)=>a>b.time?a:b.time,''))))
    ,h('label',{class:'superagent-log-filter'},'Show ',h('select',{'aria-label':'Show','data-superagent-focus':'log-filter',
      onchange:change=>{ui.filter=change.target.value==='all'?'all':'changes';ui.limit=logStep;savePageState();redo();}},
      h('option',{value:'changes',selected:ui.filter==='changes'},'Decisions and changes'),
      h('option',{value:'all',selected:ui.filter==='all'},'Everything'))),
    days.length?days.flatMap(day=>[h('h4',{class:'superagent-day'},day.label),h('ul',{class:'superagent-items'},day.items)])
      :h('p',{class:'muted'},'No decisions or changes; choose Everything to see read-only actions.'),
    groups.length>visible.length?h('p',{class:'superagent-more'},
      h('button',{type:'button',class:'secondary','data-superagent-focus':'log-more',
        onclick:()=>{ui.limit=reach+logStep;savePageState();redo();}},'Show '+logStep+' more'),' ',
      h('span',{class:'muted'},(groups.length-visible.length)+' more')):null))
    :h('section',{class:'superagent-section card'},h('h3',null,'Action log'),h('p',{class:'muted'},'No actions recorded.'));
  const decisionCard=selection.decision?h('section',{class:'card superagent-selected superagent-decision',id:'superagent-decision',tabindex:'-1',
    'aria-label':'Superagent decision'},h('h3',null,'Superagent decision'),
    selected?[actionDetails(selected),h('p',{class:'superagent-decision-links'},
      selected.event?h('a',{href:'/superagent?event='+encodeURIComponent(selected.event)},'Event '+selected.event):null,
      selected.event&&selected.goal?' · ':null,
      selected.goal?h('a',{href:'/#detail='+encodeURIComponent(selected.goal)+(selected.outcome?'&ticket='+encodeURIComponent(selected.outcome):'')},'Goal '+selected.goal):null)]
    :h('p',null,'Decision '+selection.decision+' is not in the recent action log.')):null;
  const view=page.ownerDocument.defaultView,scrolled=view?.scrollY;
  page.replaceChildren(...[
    h('header',{class:'superagent-heading'},h('h2',{id:'superagent-title',tabindex:'-1'},'Superagent'),clockLine()),
    decisionCard,
    event?block('Selected event',[eventRow(event)],''):null,
    h('div',{class:'superagent-grid'},h('div',null,block('Listeners',listeners,'No watcher registrations.'),block('Schedules',scheduleRows,'No schedules.')),
      h('div',null,eventsBlock,logBlock)),
  ].filter(Boolean));
  if(view&&scrolled!==undefined)view.scrollTo(0,scrolled);
  trackScroll(page,view,!selection.decision&&!selection.event);
  // A new link target comes into view once; later live refreshes keep the owner's scroll position.
  if(selection.decision||selection.event){
    if(page.dataset.target!==target&&!page.hidden){
      page.dataset.target=target;
      const card=page.querySelector('#superagent-decision')??page.querySelector('.superagent-selected');
      card?.focus({preventScroll:true});card?.scrollIntoView({block:'start'});
    }
  }else delete page.dataset.target;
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
