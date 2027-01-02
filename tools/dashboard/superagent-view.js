import {clock,connectCommand,duration,goalOf,goesOn,goalTitles,mergeChanged,ownerCases,ownerSaid,ownerWaits,resumeWay,sameControl,serviceWaits,staleness,ticketName} from './view.js';

const labels={'needs-owner':'Needs you',stalled:'No progress',banner:'Warning','goal-ended':'Goal ended',idle:'Crucible idle',progress:'Progress',
  scheduled:'Scheduled reminder',escalation:'Escalation'};
const reachLabels={paused:'Paused',chat:'Chat connected','chat-unreachable':'Chat unreachable',registered:'Registered',listening:'Listening',awake:'Awake',
  wakes:'Wakes automatically',stuck:'Cannot be woken',none:'Not listening'};
/** Each reach state as a sentence for the owner, under an opened listener. */
const reachSentences={paused:'It is paused: nothing reaches it until it is resumed.',chat:'Its chat is connected, so events arrive there at once.',
  'chat-unreachable':'Crucible cannot reach its chat now, so events wait.',registered:'Its events wait until it asks for them.',
  listening:'It is listening now, so events reach it at once.',awake:'Crucible started it and it is working on an event now.',
  wakes:'It is not running. Crucible starts it when something happens.',stuck:'Crucible cannot start it now, so events wait.',
  none:'Its superagent is not connected now, so events wait until it is.'};
const eventWords={'needs-owner':'a ticket needs a decision or stands still',stalled:'a ticket stands still',banner:'Crucible has a warning',
  'goal-ended':'a goal has ended',idle:'Crucible has no work left',escalation:'an event was not handled in time',progress:'a ticket is delivered or stops after a failed hosted check, and when a pull request is merged or people comment',
  scheduled:'a reminder is due','hold-resolved':'a question was answered'};
/** The same kinds as a thing that a listener passes on. */
const eventNames={'needs-owner':'questions',stalled:'standstills',banner:'warnings','goal-ended':'finished work',progress:'progress',scheduled:'reminders'};
const permissionWords=[[['answer'],'answer tickets that wait for you'],[['recheck'],'check a stopped ticket again'],
  [['restart'],'restart Crucible when it stopped'],[['amend'],'change what a ticket must do, as you tell it in the chat'],
  [['pause','resume','cancel'],'pause, resume or cancel goals'],[['discard','dismiss'],'remove drafts and dismiss finished work'],
  [['schedule'],'set its own reminders'],[['manage'],'pause and resume listeners']];
/** "your superagent rates-bot"; the usual name says nothing more. */
const yourSuperagent=name=>'your superagent'+(name==='superagent'?'':' '+name);
const sentenceList=words=>words.length>1?words.slice(0,-1).join(', ')+' and '+words.at(-1):words[0]??'';
/** What a listener is, what it hears, what it may do and how it stands, in plain words. */
export function listenerStory({name,project,goal,events=[],method,superagent,reach}){
  // Warnings and an idle Crucible belong to no project, so a listener for one project or goal never gets them.
  const kinds=events.filter(kind=>(kind!=='stalled'||!events.includes('needs-owner'))&&!((project||goal)&&['banner','idle'].includes(kind)));
  const heard=[...new Set(kinds.map(kind=>eventWords[kind]).filter(Boolean))],news=[...new Set(kinds.map(kind=>eventNames[kind]).filter(Boolean))],passes=news.length?news:['messages'];
  const may=superagent?.permissions??[],owner=superagent?.ownerProjects??[];
  const starts=(superagent?.startGrants??[]).map(grant=>grant.project);
  const does=[...permissionWords.filter(([names])=>names.some(item=>may.includes(item))).map(([,words])=>words),
    ...(starts.length?['start new work in '+sentenceList(starts)]:[])];
  return [
    ['What it is',superagent?`Passes ${sentenceList(passes)} from Crucible to ${yourSuperagent(name)} (${backends[superagent.tool]??superagent.tool}).`
      :method==='command'?'A command of yours that Crucible runs when something happens.':method==='webhook'?'A web address from an older version. Crucible no longer sends anything to it.':'A program or chat on this computer that asks Crucible what happened.'],
    ['Listens to',(goal?'One goal'+(project?' in '+project:''):project?'Everything in '+project:'All projects')+(heard.length?'. It gets a message when '+heard.join(', or when ')+'.':'.')],
    ['What it does for you',!superagent?'It only passes these messages on. It cannot answer or change anything in Crucible.'
      :(does.length?'It may '+sentenceList(does)+'.':'It reads and reports. It may not answer for you.')
        +(owner.length?' When you ask it in the chat, it can do everything you can, for '+ownerScope(owner)+'.':'')],
    ['Now',reach?.state==='registered'&&method!=='wait'?method==='command'?'Crucible runs it as soon as something happens.':'It gets no messages. Register it again to use it.'
      :reach?.state==='chat-unreachable'&&reach.reachable?'Crucible cannot reach its chat now, but its events still arrive another way.':reachSentences[reach?.state]??''],
  ];
}
/** What an action of the log is called once it is done, and while it was only tried. A command is logged with or without its `superagent` in front. */
const actionWords={answer:['Answered a question','answer a question'],recheck:['Asked for a new check','ask for a new check'],submit:['Started new work','start new work'],
  intake:['Started new work','start new work'],delegate:['Started planned work','start planned work'],run:['Restarted Crucible','restart Crucible'],land:['Landed finished work','land finished work'],'pull-request':['Recorded a pull request','record a pull request'],
  reply:['Answered the Orchestrator','answer the Orchestrator'],send:['Wrote to the Orchestrator','write to the Orchestrator'],start:['Started planned work','start planned work'],
  'dispatch-as-is':['Started planned work as it was','start planned work as it was'],amend:['Changed what a ticket must do','change what a ticket must do'],
  narrow:['Made a ticket smaller','make a ticket smaller'],revoke:['Took a decision back','take a decision back'],override:['Took a decision back','take a decision back'],
  retry:['Tried a stopped ticket again','try a stopped ticket again'],'continue-dependants':['Continued the tickets that waited','continue the tickets that waited'],
  cancel:['Cancelled work','cancel work'],discard:['Removed a draft','remove a draft'],dismiss:['Dismissed finished work','dismiss finished work'],
  approve:['Approved a worker’s request','approve a worker’s request'],decline:['Declined a worker’s request','decline a worker’s request'],
  pause:['Paused work or a listener','pause work or a listener'],resume:['Resumed work or a listener','resume work or a listener'],
  'pause watcher':['Paused a listener','pause a listener'],'resume watcher':['Resumed a listener','resume a listener'],
  complete:['Closed an event','close an event'],claim:['Took an event on','take an event on'],release:['Gave an event back','give an event back'],'release claim':['Gave an event back','give an event back'],
  'renew claim':['Kept an event','keep an event'],defer:['Put an event off','put an event off'],'override deferral':['Took up an event that was put off','take up an event that was put off'],
  escalate:['Passed an event on to you','pass an event on to you'],'notify escalate':['Passed an event on to you','pass an event on to you'],
  'mark warning handled':['Closed a warning','close a warning'],'notify handled':['Closed a warning','close a warning'],note:['Wrote a note','write a note'],
  connect:['Connected its chat','connect its chat'],reopen:['Chose whether chats reopen with Herdr','choose whether chats reopen with Herdr'],
  council:['Moved a Council discussion on','move a Council discussion on'],'council on':['Turned Council on','turn Council on'],'council off':['Turned Council off','turn Council off'],
  'council invite':['Invited guests to a Council','invite guests to a Council'],'council end':['Ended a Council','end a Council'],
  'add schedule':['Set a reminder','set a reminder'],'schedule add':['Set a reminder','set a reminder'],'remove schedule':['Removed a reminder','remove a reminder'],'schedule remove':['Removed a reminder','remove a reminder'],
  'schedule pause':['Paused a reminder','pause a reminder'],'schedule resume':['Resumed a reminder','resume a reminder'],
  permissions:['Changed what a superagent may do','change what a superagent may do'],scope:['Changed what a superagent listens to','change what a superagent listens to'],
  'self-approve start':['Changed its own start grant','change its own start grant'],'self-change permissions':['Changed its own permissions','change its own permissions'],
  'carry start grant':['Kept its start grant for a moved project','keep its start grant for a moved project'],
  'project archive':['Archived a project','archive a project'],'project unarchive':['Brought a project back','bring a project back'],'project remove':['Removed a project','remove a project'],
  init:['Set a project up','set a project up'],update:['Updated Crucible','update Crucible'],doctor:['Checked the installation','check the installation'],
  dashboard:['Opened the dashboard','open the dashboard'],'notify test':['Sent a test notification','send a test notification'],
  'act as owner':['Ran a command with your authority','run a command with your authority']};
export const actionTitle=({action,result})=>{
  const name=action.replace(/^superagent /,'');
  const [done,verb]=actionWords[action]??actionWords[name]??(name.startsWith('council ')?actionWords.council:undefined)??[`Ran the command “${action}”`,`run the command “${action}”`];
  return result==='requested'?'Asked to '+verb:['refused','failed','already-claimed','already-handled'].includes(result)?'Tried to '+verb:done;
};
const resultWords={handled:'Done.',ok:'Done.',completed:'Done.',retried:'Done.',admitted:'Crucible took the work in.',submitted:'Sent to Crucible.',
  requested:'It was asked for. This entry does not hold how it ended.',refused:'Crucible refused it.',failed:'It failed.',unhandled:'It waits for you.',
  'already-claimed':'Another superagent had it already.','already-handled':'It was settled already.'};
const plain=text=>text&&text[0].toUpperCase()+text.slice(1);
/**
 * A recent decision in plain words: what the superagent did, about which work, on which question, by whom and why. What the records no longer
 * hold is said, never guessed. `view` is the dashboard's snapshot, which knows the goals and tickets by name.
 */
export function decisionStory(row,{events=[],view}={}){
  const event=events.find(item=>item.event.id===row.event)?.event,goalId=row.goal??event?.goal;
  const goal=goalId?goalOf(view,goalId):undefined,ticket=goal?.outcomes?.find(item=>item.key===(row.outcome??(goal.outcomes.length===1?goal.outcomes[0].key:undefined)));
  // A command run with the owner's authority records only its project as the reason and no decision of its own.
  const named=/^Projects? (.+)$/.exec(row.reason??'')?.[1],project=goal?.projectName??goal?.project??event?.project??named;
  const decided=row.decision==='As owner'?undefined:row.decision,failed=['refused','failed'].includes(row.result);
  // An event never carries the question itself. A planning conversation keeps it before the answer: shown only when exactly one answer has these words.
  const told=!row.outcome&&row.action==='answer'&&decided&&goal?.conversation||[],same=told.flatMap((message,at)=>message.role==='user'&&message.text.trim()===decided.trim()?[at]:[]);
  const question=same.length===1&&told[same[0]-1]?.role==='assistant'?told[same[0]-1].text:undefined;
  const name=ticket?ticketName(ticket):goal?.title,by=plain(yourSuperagent(row.superagent));
  return {title:actionTitle(row),answered:['answer','reply'].includes(row.action)&&decided?shortTitle(decided):undefined,about:[name,project].filter(Boolean).join(' · '),
    href:goalId?'#detail='+encodeURIComponent(goalId)+(row.outcome?'&ticket='+encodeURIComponent(row.outcome):''):undefined,
    lines:[['What was decided',decided||(row.action==='answer'?'The answer was not written down.':undefined)],
      [question?'The question':'What it was about',question||event?.detail||event?.reason],
      ['Decided by',ownerSaid(row)?`You. ${by} passed it on.`:by+(row.authority?', with your authority':'')],
      // The reason of a claim that was given back is only the name of who had it.
      [failed?'What went wrong':'Why',named||row.action==='release claim'?undefined:row.reason],
      ['How it ended',resultWords[row.result]??plain(row.result)]].filter(([,text])=>text)};
}
/** What an event is about, in the owner's words: which request, what is asked or which warning it is. */
export function eventStory({event,status},view){
  const goal=event.goal?goalOf(view,event.goal):undefined;
  // What is asked now belongs to an open event only: a handled one was about an earlier question.
  const cases=goal&&status!=='handled'&&['needs-owner','escalation'].includes(event.kind)?ownerCases(goal).filter(item=>!item.answered&&item.content.kind!=='unavailable'):[];
  const asks=cases.length>1?cases.find(item=>event.ticket&&item.content.ticket===event.ticket):cases[0];
  const said=Array.from((asks?.question??asks?.content.summary??'').trim()),asked=said.length>300?said.slice(0,299).join('').trimEnd()+'…':said.join('');
  return {name:goal?.title,project:goal?.projectName??goal?.project??event.project,
    href:event.goal?'#detail='+encodeURIComponent(event.goal):undefined,
    asked,text:event.kind==='banner'&&event.detail?readableWarning(event.detail,view):event.reason};
}
/** How a goal ended, for the endings that ask nothing of anyone (src/superagent/watch-events.ts endingAsksNothing). */
const endings={delivered:'Goal delivered',cancelled:'Goal cancelled',superseded:'Goal replaced'};
const endingOf=event=>event.kind==='goal-ended'?endings[event.state]:undefined;
/** What it means that a superagent let its time run out, for the two reasons of src/superagent/superagent-queue.ts. */
const missedWords={'Pick-up deadline missed.':'No superagent took this on in time.','Handling deadline missed.':'The superagent did not finish this in time.'};
const statuses={pending:'Pending',claimed:'Claimed',handled:'Handled',unhandled:'Unhandled'};
const date=(h,value,empty='Never')=>value?h('time',{dateTime:value,title:value},clock(value)):empty;
/** A chat that is closed or gone is reconnected. One that shares its name is renamed, as its failure says; any other failure is about the last message. */
const chatGone=failure=>/ not found\./.test(failure)&&!/ open sessions have that name/.test(failure);
/** Nobody can ask the superagent while its chat is gone. */
const failureText=failure=>failure.replace(' Ask the superagent to reconnect its chat.','');
const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
/** When a schedule runs, in words and on the reader's clock. Its cron line is in UTC, so its days can differ from the reader's. An unusual one stays a cron line. */
export function scheduleTime(cron,nextRun){
  const every=/^\*\/(\d+) \* \* \* \*$/.exec(cron),[,minute,hour,weekdays]=/^(\d+) (\d+) \* \* (\*|[0-7](?:[-,][0-7])*)$/.exec(cron)??[];
  if(every&&every[1]>1&&60%every[1]===0)return `Every ${every[1]} minutes`;
  if(minute===undefined)return `On the cron line ${cron} (UTC)`;
  // The next run knows whether summer time holds then.
  const time=new Date(Number.isFinite(Date.parse(nextRun??''))?nextRun:Date.now());
  time.setUTCHours(Number(hour),Number(minute),0,0);
  const shift=time.getDay()-time.getUTCDay(),named=[...new Set((weekdays==='*'?'0-6':weekdays).split(',').flatMap(part=>{
    const [first,last=first]=part.split('-').map(Number);
    return Array.from({length:last-first+1},(_,index)=>(first+index+shift+7)%7);
  }))].sort((a,b)=>(a+6)%7-(b+6)%7);
  const on=named.length===7?'day':named.join()==='1,2,3,4,5'?'weekday':sentenceList(named.map(day=>days[day]));
  return `Every ${on} at `+time.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
}
/** A time as a sentence says it: "at 08:06", "yesterday at 08:06", "on 3 May at 08:06". */
const moment=value=>clock(value).replace(/^(yesterday )?(.* )?(\S+)$/,(_,yesterday='',day,time)=>yesterday+(day?'on '+day:'')+'at '+time);
/** "You paused Crucible at 08:06." A damaged record knows neither who nor when. */
const pausedBy=(by,what,since)=>(by==='owner'?'You paused '+what:by==='unknown'?what+' was paused':by+' paused '+what)+(Date.parse(since??'')>0?' '+moment(since):'')+'. ';
/** Text whose commands stand between backticks. */
const withCommands=(h,text)=>text.split('`').map((part,index)=>index%2?h('code',null,part):part);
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
  for(const now of page.querySelectorAll('[data-now]'))now.textContent=info.stale?'Out of date, the last answer was: '+now.dataset.now:now.dataset.now;
  for(const state of page.querySelectorAll('.superagent-state[data-reach]')){
    const stale=info.stale;
    state.textContent=stale?state.dataset.reach+' (as of '+(info.age===undefined?'an unknown time':duration(info.age)+' ago')+')':state.dataset.reach;
    state.className='superagent-state '+(stale?'stale':state.dataset.tone);
    state.closest('.desk-step')?.classList.toggle('stale',stale);
  }
  return info;
}

/** A superagent that has not reached Crucible for a day is not seen recently (#978). Listening means it is reaching Crucible now. */
export const superagentSeenMs=24*3_600_000;
const backends={claude:'Claude',codex:'Codex',copilot:'Copilot'};
const signIns={claude:'claude auth login',codex:'codex login',copilot:'copilot login'};
const signInTodo=clis=>`Run ${sentenceList(clis.map(cli=>'`'+signIns[cli]+'`'))} on the computer that runs Crucible. Everything then goes on by itself within about 5 minutes.`;
/** The CLI whose missing sign-in keeps Crucible's messages from a chat (src/superagent/superagent-chat.ts). */
const chatSignedOut=failure=>Object.keys(backends).find(cli=>failure?.startsWith(backends[cli]+' is signed out'));
const ownerScope=projects=>projects.map(project=>project==='*'?'all projects':project).join(', ')||'none (only its permissions apply)';
/**
 * The Superagent panel (#978), read from what the superagent records already hold: each identity's reach, chat, backend, last contact
 * (its heartbeat, which every command under `--as` records), permissions, owner authority and last actions. `down` is the panel's own line
 * when no superagent is connected or none was seen recently, and '' otherwise: `what` is wrong and how to `fix` it. `word` says it in short,
 * and `calm` that somebody chose it. Ages are measured on the server's clock.
 */
export function superagentPanel(snapshot,factoryPause){
  if(!snapshot)return undefined;
  const checked=Date.parse(snapshot.reachCheckedAt??''),at=Number.isFinite(checked)?checked:Date.now();
  const agents=(snapshot.registrations??[]).filter(entry=>entry.superagent).map(entry=>{
    const identity=entry.superagent,seen=Date.parse(identity.lastHeartbeat??'');
    return {name:entry.name,connected:!!entry.reach?.reachable&&!entry.reach.chatUnreachable,unreachable:!!entry.reach?.chatUnreachable,failure:entry.chat?.failure??null,paused:entry.reach?.state==='paused',pause:identity.pause,state:reachLabels[entry.reach?.state]??'',chat:entry.chat?.session??null,
      backend:backends[identity.tool]??identity.tool,lastSeen:identity.lastHeartbeat,
      recent:!!identity.listening||Number.isFinite(seen)&&at-seen<superagentSeenMs,
      permissions:identity.permissions??[],ownerProjects:identity.ownerProjects??[],
      // The server keeps each actor's newest decisions and changes over the whole log (src/superagent/superagent-log-page.ts windowLog).
      actions:snapshot.recentActions?.[entry.name]??[]};
  });
  const connected=agents.filter(agent=>agent.connected);
  const ago=agent=>agent.lastSeen?'last reached Crucible '+duration(at-Date.parse(agent.lastSeen))+' ago':'has never reached Crucible';
  // An identity without a chat is not what the owner misses while another one has a chat.
  const missed=agents.some(agent=>agent.chat)?agents.filter(agent=>agent.chat):agents;
  const calm=!!agents.length&&!connected.length&&(!!factoryPause||missed.every(agent=>agent.paused));
  const silent=missed.filter(agent=>!agent.paused&&!(agent.unreachable&&agent.failure));
  const missing=({name,chat,failure,paused,pause,unreachable})=>paused?[pausedBy(pause?.by??'owner','the superagent '+name,pause?.at)+`Crucible sends it nothing until you run \`crucible superagent resume ${name}\`. Nothing is lost.`]
    :!unreachable||!failure?[]
    :chatSignedOut(failure)?[`${backends[chatSignedOut(failure)]} is signed out, so Crucible cannot send messages to the chat of ${name}.`,signInTodo([chatSignedOut(failure)])]
    :chatGone(failure)?[`The chat “${chat}” of the superagent ${name} is closed or gone. Work goes on without it, and only questions wait.`,
      `To get it back, open that chat again, or a new one, and let it run \`crucible superagent connect --as ${name}\`.`]
    :[`Crucible’s messages do not reach the chat of ${name}: ${failureText(failure).replace(/[^.!?]$/,'$&.')} Crucible keeps trying.`,'You can write in that chat yourself.'];
  const connect=name=>`Let your superagent chat run \`${name?'crucible superagent connect --as '+name:connectCommand}\`.`;
  const parts=!agents.length?[['Superagent: none connected. No superagent is set up, so nothing answers for you.',connect()]]
    :!connected.length&&factoryPause?[['The superagents are paused with Crucible.','To go on, run `crucible resume`.']]
    :!connected.length?[silent.length?['Superagent: not connected. '+silent.map(agent=>agent.name+': '+(agent.state||'Not listening')).join('; ')+'.',connect(silent[0].name)]:[],...missed.map(missing)]
    :!connected.some(agent=>agent.recent)?[['Superagent: not seen recently. '+connected.map(agent=>agent.name+' '+ago(agent)).join('; ')+'.']]
    :[];
  const what=parts.map(([text])=>text).filter(Boolean).join(' '),fix=parts.map(([,text])=>text).filter(Boolean).join(' '),down=[what,fix].filter(Boolean).join(' ');
  const word=!down?'Connected':calm?'Paused':!connected.length&&missed.every(agent=>agent.unreachable&&agent.failure&&!chatGone(agent.failure))?'Chat unreachable':'Not connected';
  // One missing sign-in is one cause, however many chats it silences.
  const signedOut=!connected.length&&missed.length&&missed.every(agent=>agent.unreachable&&chatSignedOut(agent.failure))?[...new Set(missed.map(agent=>chatSignedOut(agent.failure)))]:undefined;
  return {agents,down,what,fix,calm,word,...(signedOut?{signedOut}:{})};
}
/** Whether nobody has asked this Crucible for anything yet. */
const unused=view=>['running','needsYou','drafts','history'].every(list=>!view[list]?.length);
/** What is wrong with the superagent chats, for the bell. A pause is a choice, and a new owner without any work has nothing to answer yet. */
export function chatWarning(view){
  const panel=!view||view.factoryPause||unused(view)?undefined:superagentPanel(view.superagent);
  return panel?.down&&!panel.calm?{key:'superagent-chat:'+panel.word,text:panel.down}:undefined;
}
/** Where the makers say whether their service works. */
const statusPages={claude:'status.claude.com',codex:'status.openai.com',copilot:'www.githubstatus.com'};
/**
 * What keeps every agent waiting: a service that cannot be reached, or a missing sign-in, for a minute or longer. Nothing while any goal has work
 * that goes on or waits for something else, and nothing for a usage limit, which has a known end and stands in its row.
 */
function outage(view,now){
  const goals=(view.running??[]).filter(goal=>!goal.actions?.includes('resume'));
  if(goals.some(goesOn))return undefined;
  const waits=goals.flatMap(serviceWaits);
  const since=waits.map(wait=>wait.since).filter(at=>Number.isFinite(Date.parse(at??''))).sort((a,b)=>Date.parse(a)-Date.parse(b))[0];
  if(!since||now-Date.parse(since)<60_000)return undefined;
  const clis=signIn=>[...new Set(waits.filter(wait=>(wait.on==='sign-in')===signIn).map(wait=>wait.cli))];
  return {since,signedOut:clis(true),away:clis(false),next:waits.map(wait=>wait.resumeAt).filter(at=>Date.parse(at??'')>now).sort((a,b)=>Date.parse(a)-Date.parse(b))[0]};
}
/** The one card for a missing sign-in: it also stands for the questions that ask for the same one (`covers`). */
function signInCard(clis,{stopped,since,away=[],chatDown}){
  const names=sentenceList(clis.map(cli=>backends[cli])),is=clis.length>1?'are':'is';
  return {calm:false,idle:false,...(stopped?{word:'Work is stopped',short:'Stopped',tag:'Everything waits'}:{word:'Chat not reachable',short:'No chat',tag:'Questions wait'}),
    title:`${names} ${is} signed out`,covers:clis.map(cli=>'sign-in:'+cli),...(chatDown?{chat:true}:{}),
    text:(stopped?`All work has waited for the sign-in since ${moment(since).replace(/^at /,'')}.`+(away.length?` ${sentenceList(away.map(cli=>backends[cli]))} can't be reached either.`:''):'')+
      (chatDown?(stopped?' ':'')+'Crucible’s messages do not reach your superagent chat, and the chat cannot answer.':'')+' Nothing is lost.',todo:signInTodo(clis)};
}
/**
 * The first card under Needs you, with the word of the header that leads to it: what stops the work (Temporal or the worker is down, the page
 * is out of date, its server is silent, every agent waits for a service or a sign-in, or no superagent chat takes the answer that something waits for), a pause, or how a new owner begins.
 * `calm` ones are no fault and count nowhere. `trouble` and `since` are what dashboardWarnings gives, so a short restart says nothing. `idle`
 * says that no work runs: not while a pause still lets running steps finish. Pausing ends with the dashboard's own server, so a server that
 * stops answering then (`offline`) has finished it.
 */
export function standstill(view,{trouble='',since,offline=false,lastUpdate,now=Date.now()}={}){
  if(!view)return undefined;
  const pause=view.factoryPause;
  if(pause){
    // The page follows the worker, not only the record: a worker that runs can work, whatever the record says.
    const idle=offline||!pause.working, said=pausedBy(pause.by,'Crucible',pause.since);
    if(!idle&&!pause.pausing)return {calm:true,idle,word:'Not stopped',short:'Still runs',title:'Crucible is paused, but still runs',
      text:said+'A worker runs all the same, so work can go on. Nothing is lost.',todo:'Run `crucible pause` again to stop it, or `crucible resume` to go on.'};
    if(!idle)return {calm:true,idle,word:'Pausing',title:'Crucible is pausing',
      text:said+'It is still stopping: steps that run now finish first. Nothing is lost.',
      todo:'Wait while `crucible pause` runs. If it ended with an error, run it again, or run `crucible resume` to go on.'};
    // The pause itself ends the server, so its silence is no fault; whether Crucible still rests then is not known.
    const silent=offline&&lastUpdate?`This page has heard nothing from Crucible since ${moment(new Date(lastUpdate).toISOString()).replace(/^at /,'')}, so it shows what it knew then. Nothing is lost.`:'';
    return {calm:true,idle,word:'Paused',title:'Crucible is paused',text:said+(silent||'Nothing runs, and nothing is lost.'),todo:pause.pausing&&!offline
      ?'The pause did not finish. Run `crucible pause` again, or `crucible resume` to go on.':resumeWay(view).replace(/^./,letter=>letter.toUpperCase())+'.'};
  }
  const noticed=since?' Noticed '+moment(since)+'.':'',known=time=>time?' '+moment(time):'';
  const {restarts,command,reason}=view.workerDown??{};
  // What stood still when the server went silent is still the last that is known.
  const stop=offline?{idle:['Temporal down','Worker down'].includes(trouble),word:'Offline'+(lastUpdate?': last update '+new Date(lastUpdate).toTimeString().slice(0,5):''),short:'Offline',tag:'Last known state',title:'The dashboard does not answer',
      text:'This page has heard nothing from Crucible’s dashboard server'+(lastUpdate?' since '+moment(new Date(lastUpdate).toISOString()).replace(/^at /,''):'')+', so it shows what it knew then. Work can go on meanwhile, and nothing is lost.',
      todo:'Check that this device is online. The server starts again with the next Crucible command, or run `crucible dashboard`.'}
    :{'Temporal down':{idle:true,word:'Work is stopped',short:'Stopped',tag:'Everything waits',title:'Work is stopped',
      text:'Temporal, the service that keeps the progress of all work, does not answer.'+noticed+' Nothing is lost, and work goes on by itself once it runs again.',
      todo:'Wait a moment. If it stays away, run `crucible doctor`: it says how to start Temporal.'},
    'Worker down':{idle:true,word:'Work is stopped',short:'Stopped',tag:'Everything waits',title:'Work is stopped',
      text:'The worker, the program that does Crucible’s work step by step, is not running.'+noticed+(restarts?' Crucible restarts it by itself.':reason?' '+reason:'')+' Nothing is lost, and work goes on once it runs again.',
      todo:restarts?'Nothing for now. If the restarts fail, this card says so.':command?`Run \`${command}\` on the computer that runs Crucible.`:'Run `crucible doctor`: it says what is wrong.'},
    'Out of date':{word:'Page is out of date',short:'Outdated',tag:'Last known state',title:'This page is out of date',
      text:'The dashboard could not read the state of the work again'+(since?'. The last time was'+known(since):'')+'. Work can go on meanwhile, and nothing is lost.',
      todo:'Nothing for now. If it stays, run `crucible doctor`: it says what is wrong.'}}[trouble];
  if(stop)return {calm:false,idle:false,...(since?{since}:{}),...stop};
  const panel=superagentPanel(view.superagent),out=outage(view,now),chatDown=!!panel?.signedOut;
  if(out?.signedOut.length)return signInCard(out.signedOut,{stopped:true,since:out.since,away:out.away,chatDown});
  if(out){
    const names=sentenceList(out.away.map(cli=>backends[cli]));
    return {calm:false,idle:false,word:'Work is stopped',short:'Stopped',tag:'Everything waits',title:`${names} can’t be reached`,
      text:`All work has waited for ${names} since ${moment(out.since).replace(/^at /,'')}. Nothing is lost, and it goes on by itself. `+
        (out.next?`The next try is ${moment(out.next)}.`:'Crucible is trying again now.')+` A superagent chat on ${names} does not answer either.`,
      todo:'Nothing for now. If it lasts, check the internet connection of the computer that runs Crucible, and '+sentenceList(out.away.map(cli=>statusPages[cli]))+'.'};
  }
  if(unused(view)){
    const agent=panel?.agents.find(({connected})=>connected)??panel?.agents[0];
    return {calm:true,idle:false,title:'Ask for your first piece of work',
      text:'Write what you want in your superagent chat'+(agent?.connected&&agent.chat?' “'+agent.chat+'”':', a normal chat with Claude, Codex or Copilot')+
        ', such as “Add a search field to the customer list”. What happens next, and every question to you, then shows here.',
      todo:agent?.connected||!panel?'':`Once before that, let the chat run \`${agent?'crucible superagent connect --as '+agent.name:connectCommand}\`.`};
  }
  if(!panel?.down||panel.calm||panel.agents.some(({connected})=>connected)||!ownerWaits(view))return undefined;
  if(chatDown)return signInCard(panel.signedOut,{stopped:false,chatDown});
  return {chat:true,calm:false,idle:false,word:'Chat not reachable',short:'No chat',tag:'Questions wait',title:'No superagent chat is reachable',text:panel.what,todo:panel.fix};
}
/** That card. The header's word leads to it, so it takes the focus. */
export const stopCard=(h,{calm,tag,title,text,todo})=>h('div',{class:'stop-card'+(calm?' calm':''),tabIndex:-1},h('span',{class:'stop-mark','aria-hidden':'true'},calm?'i':'!'),
  h('div',null,h('h3',null,title),h('p',null,withCommands(h,text)),todo?h('p',null,h('strong',null,'What to do: '),withCommands(h,todo)):null),
  tag?h('span',{class:'desk-chip blocked'},h('i',{'aria-hidden':'true'}),tag):null);
/** The panel's line on the Superagent page. */
const panelLine=(h,{down,calm})=>h('p',{class:'superagent-down'+(calm?' calm':''),role:'status'},withCommands(h,down));

const pageKey='hf-superagent-page',scrollKey='hf-superagent-scroll',logStep=20;
let ui,keptPage,scrollInstalled=false;
/**
 * The action log is paged on the server (#926): the snapshot carries only the newest rows, and the visible list comes from
 * /api/superagent-log with the filter applied there. `rows` are the pages loaded so far, newest first; `next` is the cursor of the next older page.
 */
const logState={filter:null,limit:0,head:undefined,groups:[],total:0,next:null,loading:false,failed:false,linked:undefined,linkedKey:undefined,sequence:0,failedFor:undefined,retryLink:false};
/** Open sections, the log filter and window, and the events cleared from this page live in this browser (localStorage). */
function storedPage(){
  try{return JSON.parse(localStorage.getItem(pageKey)??'{}')??{};}catch{return {};/* Storage may be disabled; the choices last for this page. */}
}
/** The choices with the cleared events as entries, so that two tabs' lists merge one event at a time. */
const byEntry=state=>({...state,cleared:Object.fromEntries([...Array.isArray(state.cleared)||state.cleared instanceof Set?state.cleared:[]].map(id=>[id,true]))});
function pageState(){
  if(ui)return ui;
  const saved=storedPage();
  ui={handled:saved.handled===true,log:saved.log===true,filter:saved.filter==='all'?'all':'changes',
    limit:Number.isInteger(saved.limit)&&saved.limit>=logStep?saved.limit:logStep,
    cleared:new Set(Array.isArray(saved.cleared)?saved.cleared.filter(id=>typeof id==='string'):[])};
  keptPage=byEntry(ui);
  return ui;
}
function savePageState(){
  const mine=byEntry(ui),merged=mergeChanged(mine,keptPage,byEntry(storedPage()));
  keptPage=mine;
  try{localStorage.setItem(pageKey,JSON.stringify({...merged,cleared:Object.keys(merged.cleared??{})}));}catch{/* Storage may be disabled. */}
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

/** A title short enough for one line of a warning. */
const shortTitle=title=>{
  const characters=Array.from(title??'');
  return characters.length?'“'+(characters.length>70?characters.slice(0,69).join('').trimEnd()+'…':characters.join(''))+'”':'';
};
/** An escalation says only why it was passed on: the event behind it and the goal's title tell one from the next. */
const eventWarning=(event,rows,titles)=>{
  const related=rows.get(event.relatedEvent)?.event;
  const about=[shortTitle(titles.get(event.goal??related?.goal)),related?.reason].filter(Boolean);
  return (event.kind==='escalation'
    ?['Superagent escalation'+(event.superagent?' for '+event.superagent:'')+' · '+event.reason,...about]
    :['Superagent event unhandled: '+event.reason,...about]).join(' · ');
};
/** One warning in the bell's list: what it says, then when it began, its event and Hide. */
function warningRow(h,{key,event,text,time,trouble,hide},now){
  return h('li',{class:'warning'+(trouble?' trouble':''),'data-warning':key??event.id},h('p',{class:'warning-message'},text),
    h('p',{class:'warning-meta'},h('time',{dateTime:time,title:time},clock(time,now)),
      event?h('a',{href:'/superagent?event='+encodeURIComponent(event.id)},'View event'+(event.ticket?' '+event.ticket:'')):null,
      hide?h('button',{type:'button',class:'desk-link',onclick:hide},'Hide'):null));
}

/** This page's warnings, with what another tab has hidden since. */
function savedWarnings(mount){
  const mine=localWarnings.get(mount);
  let stored;
  try{
    const saved=JSON.parse(localStorage.getItem(dashboardWarningsKey)??'[]');
    stored={records:new Map(Array.isArray(saved)?saved:saved.records),dismissedEvents:new Set(saved.dismissedEvents)};
  }catch{/* Storage may be disabled. */}
  if(!mine||!stored)return mine??stored??{records:new Map(),dismissedEvents:new Set()};
  const records=new Map(mine.records);
  for(const [message,record] of stored.records)if(record.handled&&!records.get(message)?.handled)records.set(message,record);
  return {records,dismissedEvents:new Set([...mine.dismissedEvents,...stored.dismissedEvents])};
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
  const name=(text,id)=>shortTitle(titles.get(id))||text;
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
 * serious, the serious state with the time since it lasts, and whether one is being `checking`: it began less than a minute ago. Hide takes a
 * warning off the list; the state itself stays in the header and under Needs you until it ends.
 */
export function dashboardWarnings(mount,h,view,options){
  const {problem,offline,refreshedAt,chat,quiet=false,now=Date.now()}=options;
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
  // Crucible's own warning about a chat says the same.
  const chatKey=[...banners.keys()].some(message=>/^Superagent \S+ chat is unreachable/.test(message))?undefined:chat?.key;
  const all=[...banners.keys(),problem,offline,stale&&staleKey,chatKey].filter(Boolean);
  const wordsOf=message=>message===staleKey?stale:message===chatKey?chat.text:readableWarning(message,view);
  const troubleOf=message=>message===offline?'Offline':message===problem||message===staleKey?staleState:troubles.find(([line])=>line.test(message))?.[1]??'';
  // A pause stops the worker and the dashboard's server on purpose.
  const messages=new Set(view?.factoryPause?all.filter(message=>!['Worker down','Offline'].includes(troubleOf(message))):all);
  // A stopped worker's warning changes its words while the worker stays down (restarting, waiting, failing): the wait belongs to the state.
  const since=new Map(),began=new Map();
  const earlier=(trouble,time)=>{if(!(Date.parse(began.get(trouble)??'')<=Date.parse(time)))began.set(trouble,time);};
  for(const [message,{seen,time,began:first=time}] of previous){
    const trouble=troubleOf(message);
    if(!trouble||seen===undefined)continue;
    since.set(trouble,Math.min(since.get(trouble)??seen,seen));
    earlier(trouble,first);
  }
  // A quiet reconnect (#960) leaves out what this page itself says about the connection; the choices for it wait for the answer.
  if(quiet)for(const [message,record] of previous)if(record.own)local.set(message,record);
  const inForce=new Set(),shown=[];
  let checking=false;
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
      if(trouble){earlier(trouble,record.time);record.began=began.get(trouble);}
    }
    local.set(message,record);
    if(row){
      for(const {event} of events.values()){
        const source=event.kind==='escalation'?rows.get(event.relatedEvent)?.event:event;
        if(source?.id===row.event.id||row.event.warningKey&&source?.warningKey===row.event.warningKey)events.delete(event.id);
      }
    }
    if(passing&&now-record.seen<warningSettleMs){checking||=!!trouble&&trouble!=='Offline';continue;}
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
  const titles=view?goalTitles(view):new Map();
  const warnings=[...[...events.values()].map(({event,message,time=event.time,trouble=''})=>({key:trouble||(message??event.id),event,time,trouble,
    text:message===undefined?eventWarning(event,rows,titles):wordsOf(message),
    hide:()=>dismiss(message??event.id,message===undefined?{eventId:event.id,time:event.time}:undefined)})),
  ...shown.map(({message,time,trouble})=>({key:trouble||message,time,trouble,text:wordsOf(message),hide:()=>dismiss(message)}))]
    // What stops the work comes first, then the newest.
    .sort((a,b)=>Number(!!b.trouble)-Number(!!a.trouble)||Date.parse(b.time)-Date.parse(a.time));
  const key=JSON.stringify(warnings.map(row=>[row,clock(row.time,now)]));
  if(mount.dataset.key!==key){
    mount.dataset.key=key;
    mount.replaceChildren(...warnings.map(row=>warningRow(h,row,now)));
  }
  const trouble=[...troubles.map(([,word])=>word),staleState].find(word=>inForce.has(word))??'';
  return {listed:warnings.map(({key,text})=>({key,text})),serious:warnings.some(({trouble})=>trouble),trouble,
    since:trouble===staleState?refreshedAt??view?.at:began.get(trouble),checking};
}

export function renderSuperagentPage(page,snapshot,owner,selection,deps){
  const {h,kept}=deps;
  const ui=pageState();
  const {registrations=[],schedules=[],events=[],log=[],answers=[],permissions=[],detectorHeartbeat=null}=snapshot??{};
  const found=superagentPanel(snapshot,deps.view?.factoryPause);
  // A new owner without any work misses nothing yet, here as on Now.
  const fresh=!!found?.down&&!found.agents.some(agent=>agent.chat)&&!!deps.view&&unused(deps.view),panel=fresh?{...found,calm:true,word:'Not connected yet'}:found;
  const recent=(panel?.agents??[]).flatMap(agent=>agent.actions).sort((a,b)=>b.time.localeCompare(a.time)).map(row=>({row,...decisionStory(row,{events,view:deps.view})}));
  const key=JSON.stringify([recent,registrations,schedules,events,events.map(row=>eventStory(row,deps.view)),log,answers,permissions,snapshot?.recentActions,panel?.down,owner,selection,logState.groups,logState.total,logState.next,logState.failed,logState.linked]);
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
  const find=active!==page&&page.contains(active)?sameControl(page,active):undefined;
  page.dataset.key=key;page.dataset.detector=String(detectorHeartbeat);

  const data=entries=>h('dl',{class:'superagent-data'},entries.map(([label,value])=>h('div',null,h('dt',null,label),h('dd',null,value))));
  const block=(title,body,empty)=>h('section',{class:'superagent-section card','aria-label':title},h('h3',null,title),
    body.length?h('ul',{class:'superagent-items'},body):h('p',{class:'muted'},empty));
  const title=(name,status,tone,reach)=>h('div',{class:'superagent-item-title'},h('strong',null,name),
    h('span',{class:'superagent-state '+tone,...reach?{'data-reach':status,'data-tone':tone}:{}},status));
  /** One line of a list with its lamp, as the steps of a ticket's pipeline have. */
  const lamps={passed:'✓',failed:'×',owner:'!',neutral:'·'};
  const stage=(mark,attributes,...body)=>h('li',{class:'desk-step connected','data-marker':mark,...attributes},
    h('span',{class:'desk-marker','aria-hidden':'true'},lamps[mark]),h('div',{class:'desk-step-content'},...body));
  const more=(key,...body)=>kept('superagent-more:'+key,{class:'superagent-more-data'},h('summary',null,'Technical details'),...body);
  const storyList=lines=>h('dl',{class:'superagent-story'},lines.flatMap(([label,text])=>[h('dt',null,label),h('dd',label==='Now'?{'data-now':text}:null,text)]));
  const listeners=registrations.map(entry=>{
    const {name,superagent,paused}=entry;
    const reach=entry.reach,{chatUnreachable,stuck,resume}=reach,waking=superagent?.waking;
    const status=reachLabels[reach.state];
    const tone=reach.state==='paused'?'quiet':reach.reachable&&!chatUnreachable?'listening':stuck||chatUnreachable?'unhandled':resume||superagent?'quiet':'';
    const story=listenerStory(entry).filter(([,text])=>text);
    return stage({listening:'passed',unhandled:'failed'}[tone]??'neutral',null,
      kept('superagent-listener:'+name,{class:'superagent-open'},h('summary',null,title(name,status,tone,true),
        h('p',{class:'muted'},[[entry.project,entry.goal].filter(Boolean).join(' / ')||'All goals',superagent?backends[superagent.tool]??superagent.tool:entry.method].filter(Boolean).join(' · '))),
      storyList(story),
      more('listener:'+name,data([['Tool and wake method',[superagent?.tool,entry.method].filter(Boolean).join(' · ')],
        ['Scope',[entry.project,entry.goal].filter(Boolean).join(' / ')||'All goals'],['Events',entry.events.join(', ')],
        ['Last event',entry.lastEvent?h('a',{href:'/superagent?event='+encodeURIComponent(entry.lastEvent)},entry.lastEvent):'None'],
        ...(entry.chat?[['Connected chat',entry.chat.session]]:[]),
        ['Last wake',entry.lastWake?[date(h,entry.lastWake),' · '+entry.lastWakeResult]:'Never'],
        ...(superagent?[[ 'Last heartbeat',date(h,superagent.lastHeartbeat)],['Permissions',superagent.permissions.join(', ')||'None'],
          ['Owner authority',ownerScope(superagent.ownerProjects??[])],
          ...(superagent.startGrants?.length?[['Start grants',superagent.startGrants.map(grant=>grant.project).join(', ')]]:[]),
          ['Deadlines',`Pick up ${superagent.pickupMs/1000}s · handle ${superagent.handlingMs/1000}s`],
          ['Lease and listening',`${superagent.leaseMs/1000}s lease · ${superagent.listeningMs/1000}s listening window`]]:[]),
        ...(waking?[
          ['Standing session',waking.session||'None'],
          ['Wake limits',`${waking.limits.minIntervalMs/1000}s interval · ${waking.limits.runsPerHour}/hour · ${waking.limits.runsPerDay}/day · ${waking.limits.maxRunMs/1000}s duration`],
          ...(waking.run?[['Running until',date(h,waking.run.deadline)]]:[]),
          ...(waking.cooldownUntil?[['Waking resumes',date(h,waking.cooldownUntil)]]:[]),
        ]:[])]))),
      paused&&superagent?h('p',{class:'muted'},'Paused by '+(superagent.pause?.by??'owner'),
        superagent.pause?.at?[' · ',date(h,superagent.pause.at)]:null):null,
      entry.chat?.failure?h('p',{class:'superagent-escalated'},'chat unreachable: '+failureText(entry.chat.failure)+(chatGone(entry.chat.failure)?
        ' Open that chat again, or a new one, and let it run: crucible superagent connect --as '+name:'')):null,
      entry.chat?.replacementFailures?.map(({session,reason})=>h('p',{class:'superagent-escalated'},
        'Previous chat '+session+' unreachable: '+failureText(reason))),
      waking?.pausedReason?h('p',{class:'superagent-escalated'},waking.pausedReason):null);
  });
  const scheduleRows=schedules.map(item=>{
    const time=item.cron?scheduleTime(item.cron,item.nextRun):clock(item.at);
    const to=registrations.find(entry=>entry.name===item.registration)?.superagent?yourSuperagent(item.registration)+', which acts on it within its permissions':'the listener '+item.registration;
    return stage(item.lastRun?'passed':'neutral',null,kept('superagent-schedule:'+item.name,{class:'superagent-open'},
      h('summary',null,title(item.name,item.paused?'Paused':item.nextRun?'Scheduled':'Finished','quiet'),h('p',{class:'muted'},time+' · for '+item.registration)),
      storyList([['What it is',`A reminder in plain text. At the set time Crucible sends it to ${to}. Crucible never runs it as a script.`],
        ['Its text',item.note||'It has no text of its own.'],['When',time+(/^Every .* at /.test(time)?', on your clock':'')]]),
      data([['Next run',date(h,item.nextRun,'Finished')],['Last run',date(h,item.lastRun,'Never')]]),
      more('schedule:'+item.name,data([...item.cron?[['Cron line',h('code',null,item.cron)],['Time zone','UTC']]:[],['Listener',item.registration]]))));
  });
  const eventBody=({event,status,claim,escalatedAt,escalation,handledAt,handledBy,registrations:names},about=eventStory({event,status},deps.view))=>[
    about.name?h('p',null,h('a',{href:about.href},about.name),[about.project,event.ticket].filter(Boolean).map(text=>' · '+text).join('')):null,
    // The question says more than the fixed words of its event; an escalation's own reason stays, because it says why it came.
    about.asked&&event.kind==='needs-owner'?null:endingOf(event)&&/^Goal \S+\.$/.test(about.text)?null:h('p',null,about.text),
    about.asked?h('p',null,about.asked):null,event.note?h('p',null,event.note):null,
    data([['Detected',date(h,event.time)],
      ...(about.name||!(event.project||event.goal||event.ticket)?[]:[['Scope',[about.project,event.goal,event.ticket].filter(Boolean).join(' / ')]])]),
    more('event:'+event.id,data([['Event',h('code',null,event.id)],
      ...(event.relatedEvent?[['Related event',h('a',{href:'/superagent?event='+encodeURIComponent(event.relatedEvent)},event.relatedEvent)]]:[]),
      ...(about.name?[['Request',h('code',null,event.goal)]]:[]),
      ...(names.length?[['Listeners',names.join(', ')]]:[])])),
    claim?h('p',null,'Claimed by '+claim.name,' · claim taken or last renewed ',date(h,claim.since),' · lease until ',date(h,claim.until)):null,
    // A question waits for the owner, whoever else looked at it: its deadline is no fault.
    escalatedAt&&!(event.kind==='needs-owner'&&missedWords[escalation])?h('p',{class:'superagent-escalated'},(missedWords[escalation]??escalation)+' Escalated ',date(h,escalatedAt)):null,
    // What a superagent wrote when it passed the event on stands on the event itself: its escalation is not listed beside it.
    ...events.filter(row=>!escalatedAt&&status!=='handled'&&row.status!=='handled'&&row.event.kind==='escalation'&&row.event.relatedEvent===event.id)
      .map(row=>h('p',{class:'superagent-escalated'},row.event.reason+' Escalated ',date(h,row.event.time))),
    handledAt?h('p',null,'Warning marked handled by '+handledBy+' ',date(h,handledAt)):null];
  const eventLabel=({event})=>event.schedule??endingOf(event)??labels[event.kind]??event.kind;
  /** The state of an open event: what it asks of the owner, if anything. */
  const eventState=({event,status})=>!['pending','unhandled'].includes(status)?[statuses[status],status]
    :event.kind==='needs-owner'?['Waits for you since '+clock(event.time),'pending']:endingOf(event)?['Nothing to do','pending']:[statuses[status],status];
  const eventRow=row=>h('li',{id:'superagent-event-'+row.event.id,
    class:selection.event===row.event.id?'superagent-selected':undefined},title(eventLabel(row),...eventState(row)),eventBody(row));
  // The newest outcome the log holds for an event, for the one-line summary of a handled one.
  // The server computes it over the whole log, which the snapshot carries only the newest rows of (#926).
  const outcomes=new Map(Object.entries(snapshot?.outcomes??{}));
  for(const row of log)if(row.event&&!outcomes.has(row.event)&&row.action!=='claim')outcomes.set(row.event,row.result);
  const handledRow=row=>{
    const {event}=row,result=outcomes.get(event.id);
    // When it was settled, not when it was seen; where the log no longer says, the time is called by its name.
    const settled=row.handledAt??log.find(entry=>entry.event===event.id&&!/claim$/.test(entry.action)&&entry.result!=='requested')?.time;
    return h('li',{id:'superagent-event-'+event.id,class:'superagent-handled-event'},
      kept('superagent-event:'+event.id,null,h('summary',null,
        [eventLabel(row),eventStory(row,deps.view).name??event.project,'Handled'+(row.handledBy?' by '+row.handledBy:result&&result!=='handled'?' ('+result+')':'')].filter(Boolean).join(' · ')+' · ',
        settled?null:'detected ',date(h,settled??event.time)),eventBody(row)));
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
    // A reload reads page by page until it holds as many rows as were shown, and down to the oldest of them, so none drops out.
    const oldest=logState.filter===ui.filter?logState.groups.at(-1)?.at(-1).id:undefined;
    const read=async(before,limit)=>{
      const params=new URLSearchParams({filter:ui.filter,limit:String(limit)});
      if(before!==null)params.set('before',String(before));
      const result=await deps.fetchLog(params);
      if(!result||result.problem||!Array.isArray(result.groups))throw Error(result?.problem??'No log');
      return result;
    };
    const asked={filter:ui.filter,head:snapshot?.logHead??null},sequence=++logState.sequence;
    logState.loading=true;
    try{
      const result=await read(more?logState.next:null,more?logStep:Math.min(ui.limit,100));
      while(!more&&result.next!==null&&sequence===logState.sequence
        &&(result.groups.length<ui.limit||oldest!==undefined&&result.next>oldest)){
        const older=await read(result.next,Math.min(100,Math.max(logStep,ui.limit-result.groups.length)));
        result.groups=[...result.groups,...older.groups];result.next=older.next;
      }
      // The last page may reach past both: what was never shown is left for "Show more". What is shown now is what a reload reads.
      if(!more&&oldest!==undefined){
        const kept=Math.max(ui.limit,result.groups.findLastIndex(group=>group[0].id>=oldest)+1);
        if(result.groups.length>kept){result.groups.length=kept;result.next=result.groups.at(-1).at(-1).id;}
      }
      // A slower answer never overwrites a newer one, and an answer for a filter no longer shown is dropped.
      if(asked.filter!==ui.filter||sequence!==logState.sequence)return;
      const seen=new Set(logState.groups.flat().map(row=>row.id));
      logState.groups=more?[...logState.groups,...result.groups.filter(group=>!seen.has(group[0].id))]:result.groups;
      if(logState.groups.length>ui.limit){ui.limit=logState.groups.length;savePageState();}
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
    data([['Actor',row.superagent+(row.authority?' (as owner)':'')],['Action',row.action],['Result',row.result],['Time',date(h,row.time)],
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
  // An event whose deadline passed says so itself, so its escalation is not a second entry beside it.
  const open=new Set(events.filter(row=>row.status!=='handled').map(row=>row.event.id));
  const pending=events.filter(row=>row!==event&&row.status!=='handled'&&!(row.event.kind==='escalation'&&open.has(row.event.relatedEvent)));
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
    // Named by its oldest entry: a repeat of the same action joins the group and leaves it open.
    return h('li',{class:'superagent-log-entry'+(chosen?' superagent-selected':''),
      'data-selected':chosen?'true':undefined},kept('superagent-log:'+rows.at(-1).id,chosen?{open:true}:null,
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
    selected?[actionDetails(selected),h('p',null,
      selected.event?h('a',{href:'/superagent?event='+encodeURIComponent(selected.event)},'Event '+selected.event):null,
      selected.event&&selected.goal?' · ':null,
      selected.goal?h('a',{href:'#detail='+encodeURIComponent(selected.goal)+(selected.outcome?'&ticket='+encodeURIComponent(selected.outcome):'')},'Goal '+selected.goal):null)]
    :h('p',null,'Decision '+selection.decision+' is not in the recent action log.')):null;
  // The panel (#978): who answers for the owner, on which chat and backend, when it last reached Crucible, what it may do and did last.
  const answering=(panel?.agents??[]).map(agent=>{
    // Another one has a chat, or nothing was asked yet: then one that never had a chat is no fault.
    const quiet=agent.paused||!agent.connected&&!agent.chat&&(fresh||panel.agents.some(other=>other.connected));
    const state=agent.connected?agent.chat?'Connected':agent.state:agent.unreachable?'Chat unreachable':agent.paused?'Paused':'Not connected';
    return h('li',{class:'desk-step','data-marker':quiet?'neutral':!agent.connected?'failed':agent.recent?'passed':'neutral'},
      h('span',{class:'desk-marker','aria-hidden':'true'},quiet?'·':agent.connected?'✓':'×'),
      h('div',{class:'desk-step-content'},title(agent.name,state,quiet?'quiet':agent.connected?agent.recent?'listening':'quiet':'unhandled'),
        h('p',null,agent.chat?agent.backend+' chat “'+agent.chat+'”':agent.backend+' · No chat connected'),
        h('p',{class:'muted'},'Owner authority: '+ownerScope(agent.ownerProjects)+' · Last reached Crucible ',date(h,agent.lastSeen)),
        kept('superagent-permissions:'+agent.name,{open:true},h('summary',null,'Permissions'),h('p',{class:'muted'},agent.permissions.join(', ')||'None'))));
  });
  const panelBlock=panel&&h('section',{class:'superagent-section superagent-panel card','aria-labelledby':'superagent-panel-title'},
    h('h3',{id:'superagent-panel-title'},'Who answers for you'),
    panel.down?panelLine(h,panel)
      :panel.agents.some(agent=>agent.connected&&agent.chat)?h('p',{class:'muted'},'Answer Needs you and give instructions in its chat.'):null,
    answering.length?h('ul',{class:'superagent-items'},answering):null);
  const recentBlock=block('Recent decisions',recent.map(({row,title:did,answered,about,href,lines})=>stage({handled:'passed',completed:'passed',ok:'passed',refused:'failed',failed:'failed'}[row.result]??'neutral',null,
    kept('superagent-recent:'+row.id,{class:'superagent-open'},h('summary',null,h('div',{class:'desk-step-line'},h('strong',null,did),h('span',{class:'desk-step-time'},date(h,row.time))),
      h('p',{class:'muted'},[answered,about,row.superagent+(row.authority?' as owner':'')].filter(Boolean).join(' · '))),
    storyList(lines),
    h('p',null,href&&about?[h('a',{href},'Open the work'),' · ']:null,h('a',{href:'/superagent?decision='+encodeURIComponent(decisionKey(row))},'Full record'))))),'No decisions yet.');
  const view=page.ownerDocument.defaultView,scrolled=view?.scrollY;
  page.replaceChildren(...[
    h('header',{class:'superagent-heading'},h('h2',{id:'superagent-title',tabindex:'-1'},'Superagent'),
      panel?h('span',{class:'desk-chip '+(panel.calm?'waiting':panel.down?'blocked':'done')},h('i',{'aria-hidden':'true'}),panel.word):null),
    h('p',{class:'muted superagent-reach-age',role:'status'}),
    decisionCard,
    event?block('Selected event',[eventRow(event)],''):null,
    h('div',{class:'desk-duo'},h('div',null,panelBlock,recentBlock,eventsBlock,logBlock),
      h('div',null,block('Listeners',listeners,'No listeners.'),block('Schedules',scheduleRows,'No schedules.'),clockLine())),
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
  find?.(page)?.focus({preventScroll:true});
}

/** The scroll position survives a reload in the same tab (sessionStorage); the first render puts it back. */
function trackScroll(page,view,restore){
  if(!view||scrollInstalled)return;
  scrollInstalled=true;
  try{
    // Each address keeps its own place, so a decision's record does not move the place on the page it was opened from.
    const saved=Number(view.sessionStorage.getItem(scrollKey+view.location.search));
    if(restore&&saved>0&&!page.hidden)view.scrollTo(0,saved);
  }catch{/* Storage may be disabled. */}
  view.addEventListener('scroll',()=>{
    if(page.hidden)return;
    try{view.sessionStorage.setItem(scrollKey+view.location.search,String(Math.round(view.scrollY)));}catch{/* Storage may be disabled. */}
  },{passive:true});
}
