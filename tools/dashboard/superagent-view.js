import {clock,staleness} from './view.js';

const labels={'needs-owner':'Owner hold',banner:'Warning','goal-ended':'Goal finished',idle:'Factory idle',progress:'Progress',
  scheduled:'Scheduled reminder',escalation:'Escalation'};
const statuses={pending:'Pending',claimed:'Claimed',handled:'Handled',unhandled:'Unhandled'};
const date=(h,value,empty='Never')=>value?h('time',{dateTime:value,title:value},clock(value)):empty;
const limitFields=[['minIntervalMs','Minimum interval (seconds)',1000,86400],['runsPerHour','Runs per hour',1,3600],
  ['runsPerDay','Runs per day',1,86400],['maxRunMs','Maximum duration (seconds)',1000,86400]];

export function superagentDecisionLink(h,answer){
  return answer?h('p',{class:'superagent-attribution'},'Answered by ',h('strong',null,answer.superagent),' ',
    h('a',{href:'/superagent?decision='+encodeURIComponent(answer.id)},'Superagent decision')):null;
}

export function superagentWarningEvents(snapshot){
  const rows=snapshot?.events??[],escalations=rows.filter(row=>row.event.kind==='escalation');
  const reported=new Set(escalations.map(row=>row.event.relatedEvent));
  return [...escalations.filter(row=>row.status!=='handled'&&row.escalationOpen!==false),
    ...rows.filter(row=>row.event.kind!=='escalation'&&row.status==='unhandled'&&!reported.has(row.event.id))]
    .map(row=>row.event);
}

export function superagentWarnings(h,snapshot){
  return superagentWarningEvents(snapshot).map(event=>
    h('p',{class:'banner superagent-warning'},event.kind==='escalation'
      ? 'Superagent escalation for '+event.superagent+' · '+event.reason
      : 'Superagent event unhandled: '+event.reason,' ',
    h('a',{href:'/superagent?event='+encodeURIComponent(event.id)},'View event'+(event.ticket?' '+event.ticket:''))));
}

export function dashboardWarnings(mount,h,view,{problem,offline,refreshedAt}){
  const snapshot=view?.superagent;
  const events=superagentWarningEvents(snapshot);
  const lines=[...(view?.banners??[]),problem,offline,view?staleness(refreshedAt??view.at):''];
  const messages=[...new Set(lines.filter(Boolean))];
  const key=JSON.stringify([messages,events]);
  if(mount.dataset.key===key)return;
  mount.dataset.key=key;
  const expanded=mount.querySelector('details')?.open??false;
  const warnings=[...superagentWarnings(h,snapshot),...messages.map(text=>h('p',{class:'banner'},text))];
  mount.replaceChildren(...(warnings.length>1
    ?[h('details',{class:'banner-fold',open:expanded},h('summary',null,warnings.length+' warnings'),warnings)]
    :warnings));
}

export function renderSuperagentPage(page,snapshot,owner,selection,{h,act,kept,actionAttrs,actionKey}){
  const {registrations=[],schedules=[],events=[],log=[],answers=[],permissions=[],detectorHeartbeat=null}=snapshot??{};
  const editablePermissions=permissions.filter(permission=>permission!=='start');
  const key=JSON.stringify([registrations,schedules,events,log,answers,permissions,owner,selection]);
  const clockLine=()=>h('p',{class:'muted superagent-detector'},'Detector heartbeat ',date(h,detectorHeartbeat,'Unavailable'));
  if(page.dataset.key===key){
    if(page.dataset.detector!==String(detectorHeartbeat))page.querySelector('.superagent-detector')?.replaceWith(clockLine());
    page.dataset.detector=String(detectorHeartbeat);
    return;
  }
  const drafts=new Map([...page.querySelectorAll('.superagent-permission-form')].filter(form=>form.dataset.draft==='true')
    .map(form=>{
      const current=JSON.parse(form.dataset.permissions),selected=new FormData(form).getAll('permission');
      return [form.dataset.name,{grant:selected.filter(permission=>!current.includes(permission)),
        revoke:current.filter(permission=>!selected.includes(permission))}];
    }));
  const limitDrafts=new Map([...page.querySelectorAll('.superagent-limit-form')].filter(form=>form.dataset.draft==='true')
    .map(form=>[form.dataset.name,new FormData(form)]));
  const focus=page.contains(document.activeElement)?document.activeElement.dataset.superagentFocus:undefined;
  page.dataset.key=key;page.dataset.detector=String(detectorHeartbeat);

  const command=(label,kind,extra,confirmText)=>owner?h('button',{type:'button',class:'secondary',
    ...actionAttrs(actionKey(undefined,kind,extra)),'data-superagent-focus':label,
    onclick:()=>{if(!confirmText||confirm(confirmText))void act(undefined,kind,extra);}},label):null;
  const data=entries=>h('dl',{class:'superagent-data'},entries.map(([label,value])=>h('div',null,h('dt',null,label),h('dd',null,value))));
  const block=(title,body,empty)=>h('section',{class:'superagent-section card'},h('h3',null,title),
    body.length?h('ul',{class:'superagent-items'},body):h('p',{class:'muted'},empty));
  const title=(name,status,tone)=>h('div',{class:'superagent-item-title'},h('strong',null,name),h('span',{class:'superagent-state '+tone},status));
  const permissionEditor=(name,current)=>{
    if(!owner)return null;
    const draft=drafts.get(name);
    const selected=new Set([...current,...(draft?.grant??[])].filter(permission=>!draft?.revoke.includes(permission)));
    const form=h('form',{class:'superagent-permission-form','data-name':name,'data-permissions':JSON.stringify(current),'data-draft':String(!!draft),
      onchange:()=>{form.dataset.draft='true';},onsubmit:async event=>{
        event.preventDefault();
        const values=new FormData(form).getAll('permission');
        const grant=values.filter(value=>!current.includes(value)),revoke=current.filter(value=>!values.includes(value));
        form.dataset.draft='false';
        if(!await act(undefined,'superagent-permissions',{name,grant,revoke}))form.dataset.draft='true';
      }},h('div',{class:'superagent-permission-options'},editablePermissions.map(permission=>h('label',null,
        h('input',{type:'checkbox',name:'permission',value:permission,checked:selected.has(permission),
          'data-superagent-focus':name+' '+permission}),' ',permission))),h('button',{type:'submit',class:'secondary'},'Save permissions'));
    return kept('superagent-permissions:'+name,null,h('summary',null,'Change permissions'),form);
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
    const waking=superagent?.waking,resume=paused||!!waking?.pausedReason;
    return h('li',null,title(name,superagent?(superagent.listening?'Listening':'Not listening'):(paused?'Paused':'Registered'),
      superagent?.listening?'listening':resume||superagent?'quiet':''),
      data([['Tool and wake method',[superagent?.tool,entry.method].filter(Boolean).join(' · ')],
        ['Scope',[entry.project,entry.goal].filter(Boolean).join(' / ')||'All goals'],['Events',entry.events.join(', ')],
        ['Last event',entry.lastEvent?h('a',{href:'/superagent?event='+encodeURIComponent(entry.lastEvent)},entry.lastEvent):'None'],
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
      paused&&superagent?h('p',{class:'muted'},'Paused by owner'):null,
      waking?.pausedReason?h('p',{class:'superagent-escalated'},waking.pausedReason):null,
      superagent?permissionEditor(name,superagent.permissions.filter(permission=>permission!=='start')):null,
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
  const eventRow=({event,status,claim,escalatedAt,escalation,registrations:names})=>h('li',{id:'superagent-event-'+event.id,
    class:selection.event===event.id?'superagent-selected':undefined},title(event.schedule??labels[event.kind]??event.kind,statuses[status],status),
    h('p',null,event.reason),event.note?h('p',null,event.note):null,
    data([['Event',h('code',null,event.id)],['Detected',date(h,event.time)],
      ...(event.relatedEvent?[['Related event',h('a',{href:'/superagent?event='+encodeURIComponent(event.relatedEvent)},event.relatedEvent)]]:[]),
      ...(event.project||event.goal||event.ticket?[['Scope',[event.project,event.goal,event.ticket].filter(Boolean).join(' / ')]]:[]),
      ...(names.length?[['Listeners',names.join(', ')]]:[])]),
    claim?h('p',null,'Claimed by '+claim.name,' since ',date(h,claim.since),' · lease until ',date(h,claim.until)):null,
    escalatedAt?h('p',{class:'superagent-escalated'},escalation+' Escalated ',date(h,escalatedAt)):null,
    claim?command('Release '+event.id,'superagent-release',{event:event.id}):null);
  const actionDetails=row=>h('div',{class:'superagent-action-detail'},
    row.decision?h('pre',null,row.decision):null,
    data([['Actor',row.superagent],['Result',row.result],['Time',date(h,row.time)],
      ...(row.event?[['Event',h('a',{href:'/superagent?event='+encodeURIComponent(row.event)},row.event)]]:[]),
      ...(row.reason?[['Reason',row.reason]]:[])]));
  const selected=[...log,...answers].find(row=>String(row.id)===selection.decision);
  const event=events.find(row=>row.event.id===selection.event);
  page.replaceChildren(...[
    h('header',{class:'superagent-heading'},h('h2',{id:'superagent-title',tabindex:'-1'},'Superagent'),clockLine()),
    selected?h('section',{class:'card superagent-selected','aria-label':'Superagent decision'},h('h3',null,'Superagent decision'),actionDetails(selected)):null,
    event?block('Selected event',[eventRow(event)],''):null,
    h('div',{class:'superagent-grid'},h('div',null,block('Listeners',listeners,'No watcher registrations.'),block('Schedules',scheduleRows,'No schedules.')),
      h('div',null,block('Events',events.filter(row=>row!==event).map(eventRow),'No events.'),
        block('Action log',log.map(row=>h('li',null,kept('superagent-log:'+row.id,null,
          h('summary',null,row.superagent+' · '+row.action+' · ',date(h,row.time)),actionDetails(row)))),'No actions recorded.'))),
  ].filter(Boolean));
  if(focus)[...page.querySelectorAll('[data-superagent-focus]')].find(item=>item.dataset.superagentFocus===focus)?.focus({preventScroll:true});
}
