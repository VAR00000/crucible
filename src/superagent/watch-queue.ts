import {createHash,randomUUID} from 'node:crypto';
import {closeSync,constants,existsSync,fstatSync,fsyncSync,ftruncateSync,lstatSync,openSync,renameSync,writeSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {reportOutput} from '../platform/report-output.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {openReadOnlyDatabase,readTimeout} from '../platform/sqlite-read-only.ts';
import {FactoryStore} from '../store.ts';
import {applyRemoteWriterReport,remoteWriterRunners,type RemoteWriterInput,type RemoteWriterReport,type RemoteWriterRequest} from '../agents/remote-writer.ts';
import {initializeWatchDatabase,initializeWatchSchema} from './watch-schema.ts';
import {unknownListItem} from '../platform/option-list.ts';
import {chatMayHaveArrived,chatSenderSlip,chatSessionLost,chatSessionMissing,senderSlipAttempts,chatUnreachableLine,matchesWatchKind,ownerNotice,ownerNoticeKinds,remoteWriterChatKinds,wakeKinds,watchKinds,type WakeKind,type WatchCandidate,type WatchEvent,type WatchKind,type WatchObservation,passingWarningMs} from './watch-events.ts';
import {checkHookSecurity,checkWatchQueueLocation,createWatchDirectory,hookSecurityWarning,inspectHookSecurity} from './watch-security.ts';
import {allProjects,chatSessionGone,closeHandledWatchWarning,confirmedObservation,containsSuperagentToken,hashSuperagentToken,hasRegisteredSuperagentToken,inspectSuperagents,openDashboardEscalation,openSuperagentEvent,superagentEventOpen,superagentName,SuperagentQueue,deadlineMissed,pickupMissed,unreadBanner,unreadWatchEvent,
  type SuperagentActor,type SuperagentInstall,type SuperagentLauncher,type SuperagentTool,type WakeLimits,type WakeOwner,type WakeResult,type WakeRun} from './superagent-queue.ts';
import {buildResume,type ResumeDigest} from './superagent-resume.ts';
import {readWorkerLog,workerLine} from '../runtime/worker-log.ts';
import {factoryDownAfterMs,factoryPaused} from './factory-downtime.ts';
import {chatToolName} from '../contracts/chat-cli.ts';
import {removeWatchProject,watchFootprint} from '../project/project-removal-queue.ts';
import {superagentReach,type SuperagentReach} from './superagent-reach.ts';
import {dashboardCredentials,dashboardNotificationsFile} from '../platform/dashboard-auth.ts';
import {readAppliedUpdates} from '../platform/update-applied.ts';

type Command={line:string}|{executable:string;args:string[]};
export type WatchWake={method:'wait'}|{method:'command';command:Command;cwd:string;logOutput?:true};
/** Releases up to 1.5.0 could post events to a webhook. A saved registration stays until its owner registers it again, and wakes nobody. */
type RetiredWebhook={method:'webhook'};
type Hook=Exclude<WatchWake,{method:'wait'}>;
export interface WatchRegistration {name:string;project?:string;goal?:string;events?:WatchKind[];wake?:WatchWake}
type Registration={name:string;project?:string;goal?:string;events:WatchKind[];wake:WatchWake|{method:'superagent'}|RetiredWebhook};
type RegistrationRow={token:string;document:string;cursor:number;progress_cursor:number;head:number;attempts:number;retry_at:number;lease:string|null;lease_until:number};
type ObservationState={baseline:string;sampled:boolean;active:string[];details?:WatchObservation['goals'];edges:[string,string|null][];stallsAt?:string;
  /** Since when each passing warning shows, by its reason: its text changes while a worker restarts. */
  passing?:Record<string,string>};
type QueuedEvent={seq:number;body:string};
type ReadClaim={name:string;progress:boolean;first:number;seq:number;lease:string;event:WatchEvent;run?:string;priority:boolean};
type Writer=(event:WatchEvent)=>void;
export type WatchClaim={name:string;seq:number;event:WatchEvent;lease:string;wake:Hook;attempt:number};
type ChatConnection={name:string;session:string;generation:string;cursor:number;progress_cursor:number;
  lease:string|null;lease_until:number;failure:string|null;attempts:number;retry_at:number;last_delivery:number|null;session_id:string|null;process?:string|null;own_process?:string|null;terminal?:string|null;reopen?:string|null;connected_through:number|null};
/**
 * How to start a chat again after Herdr lost its terminal (#1063), from its CLI process `process` ("pid identity"): the options it was
 * started with, or why they cannot be carried over. `shell` is the first process of its terminal, which ends with a lost chat.
 * `closed` is a chat process that ended while its shell lived: the owner closed the chat, so it stays closed.
 */
export type ReopenRecord={process:string;shell:string;options?:string[];refused?:string;closed?:string};
/** `process` is the chat's own CLI process; `connectedBy` holds every chat CLI above the command that connected it. */
export type ConnectedChat={name:string;tool:SuperagentTool;session:string;terminal?:string;process?:string;connectedBy:string[];reopen?:ReopenRecord};
export type ChatClaim={name:string;tool:SuperagentTool;session:string;sessionId?:string|null;generation:string;lease:string;attempt:number}&
  ({seq:number;event:WatchEvent;/** A ticket of the event's project waits with a hold, as it is when the message is sent. */held?:boolean}|{replacement:number;eventId:string}|{summary:ChatSummary;eventId:string}|{reminders:{event:string;goal:string|null}[];/** The missed-deadline notices this one message replaces. */escalations?:{seq:number;id:string}[];eventId:string}|
  /** Holds and questions the chat heard of that were answered or went away elsewhere, told in one message. */{over:{seq:number;event:string;goal:string|null}[];eventId:string});
/** The queued backlog of a chat, sent as one message when several events wait at once (public #50). */
export type ChatSummary={events:{seq:number;id:string;kind:WatchKind;goal:string|null}[];digest:ResumeDigest};
const chatSummaryMinimum=3;
const oldUpdateMs=60*60_000;
export type WatchResult={failure?:string;durationMs?:number;exitCode?:number|null;stdoutBytes?:number;stderrBytes?:number;stdout?:string;stderr?:string};

const detectorWindow=15_000,readLeaseMs=30_000,maxHookAttempts=5;
const workerBannerReasons=new Set([
  'The Crucible worker is down.',
  'The Crucible worker cannot restart.',
  'The Crucible worker is not running.',
  // Warnings recorded by versions that called Crucible the Factory.
  'The Factory worker is down.',
  'The Factory worker cannot restart.',
  'The Factory worker is not running.',
]);
const detectorFresh=(at:unknown,now=Date.now())=>{
  const age=now-Number(at??NaN);
  return age>=0&&age<detectorWindow;
};

/** Report registration names and heartbeat without creating or migrating a queue. */
export function inspectWatchQueue(state:string):{names:string[];detector:boolean}{
  const file=join(state,'watcher','queue.sqlite');
  if(!existsSync(file))return {names:[],detector:false};
  const db=openReadOnlyDatabase(join(checkWatchQueueLocation(state),'watcher','queue.sqlite'));
  try{
    const names=db.prepare('SELECT name FROM watch_registrations ORDER BY name').all().map(row=>String(row.name));
    const report=db.prepare("SELECT value FROM watch_meta WHERE key='detector'").get();
    return {names,detector:detectorFresh(report?.value)};
  }finally{db.close();}
}

export function inspectWatchSuperagents(state:string,now=Date.now()){
  if(!existsSync(join(state,'watcher','queue.sqlite')))return {superagents:[],reach:new Map<string,SuperagentReach>(),missed:new Map<string,string[]>(),active:false};
  const db=openReadOnlyDatabase(join(checkWatchQueueLocation(state),'watcher','queue.sqlite'));
  try {
    const row=db.prepare('SELECT document FROM watch_checkpoint WHERE id=1').get();
    const active:unknown=row?JSON.parse(String(row.document)).active:undefined;
    const superagents=inspectSuperagents(db,now);
    // How each identity is reached comes from the Superagent page's own function (#72): chat, listener or automatic waking.
    const reach=new Map<string,SuperagentReach>(),missed=new Map<string,string[]>();
    try{
      const legacy=!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='watch_superagents'").get();
      const readOnly=()=>{throw Error('This watcher queue is read-only.');};
      const registrations=new SuperagentQueue(db,readOnly,reportOutput(state),readOnly).snapshot(now,[],legacy,true).registrations;
      for(const registration of registrations){
        reach.set(registration.name,registration.reach);
        if(registration.chat?.missed?.length)missed.set(registration.name,registration.chat.missed.map(item=>item.event));
      }
    }catch{/* Without chat and waking data an identity counts as reachable only while its listener heartbeats. */}
    for(const identity of superagents)
      if(!reach.has(identity.name))reach.set(identity.name,superagentReach({paused:!!identity.pause,superagent:identity}));
    return {superagents,reach,missed,active:Array.isArray(active)&&active.length>0};
  }finally {db.close();}
}

export function containsRegisteredSuperagentToken(state:string,text:string):boolean{
  if(!containsSuperagentToken(text))return false;
  const db=openReadOnlyDatabase(join(checkWatchQueueLocation(state),'watcher','queue.sqlite'));
  try{return hasRegisteredSuperagentToken(db,text);}
  finally{db.close();}
}

function readSuperagentQueue<T>(state:string,copiedState:boolean,read:(queue:SuperagentQueue,legacy:boolean,db:DatabaseSync)=>T){
  if(!existsSync(join(state,'watcher','queue.sqlite')))return;
  const db=openReadOnlyDatabase(join(checkWatchQueueLocation(state),'watcher','queue.sqlite'),copiedState);
  try{
    db.exec('BEGIN');
    const legacy=!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='watch_superagents'").get();
    const readOnly=()=>{throw Error('This watcher queue is read-only.');};
    return read(new SuperagentQueue(db,readOnly,reportOutput(state,{copiedState}),readOnly),legacy,db);
  }finally{db.close();}
}

export function readSuperagentSnapshot(state:string,goals:string[],now=Date.now(),{copiedState=false}={}){
  return readSuperagentQueue(state,copiedState,(queue,legacy)=>queue.snapshot(now,goals,legacy,true));
}

/** The whole action log, newest first, for the dashboard's paged reads (#926). */
export function readSuperagentLog(state:string,{copiedState=false}={}){
  return readSuperagentQueue(state,copiedState,(queue,legacy)=>legacy?[]:queue.log());
}

const registrationScope=`(project_scope IS NULL OR project_scope=$project)
  AND (goal_scope IS NULL OR goal_scope IN (SELECT value FROM json_each($goals)))`;
const registrationScopes=`json_extract(r.document,'$.project') AS project_scope,json_extract(r.document,'$.goal') AS goal_scope`;

export function readSuperagentSetup(state:string,project:string|undefined,goals:string[],identity?:string){
  return readSuperagentQueue(state,false,(queue,legacy,db)=>{
    let registrations;
    try{
      registrations=legacy?[]:db.prepare(`SELECT s.name,s.tool,l.paused,${registrationScopes} FROM watch_superagents s
        JOIN watch_registrations r USING(name) LEFT JOIN watch_listeners l USING(name)
        WHERE ${registrationScope} AND ($identity IS NULL OR s.name=$identity) ORDER BY s.name`)
        .all({$project:project??null,$goals:JSON.stringify(goals),$identity:identity??null})
        .map(row=>{
          const name=String(row.name);
          const identity=queue.get(name);
          const startGrants=(identity.startGrants??[]).filter(grant=>grant.project===project);
          const grants=startGrants.map(({project})=>({project,permission:'start' as const}));
          // Owner authority for this project, or for every project (`*`), decides the setup owner stage (#867).
          const ownerProjects=identity.ownerProjects??[];
          const owner=ownerProjects.includes(allProjects)?'all' as const:project!==undefined&&ownerProjects.includes(project)?'project' as const:undefined;
          return {name,tool:String(row.tool),paused:!!row.paused,grants,startGrants,...(owner?{owner}:{})};
        });
    }catch{/* Chat data can still be read from its own table. */}
    let chats,chatFailures,chatDeliveries,chatSessions;
    try{
      const exists=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='watch_superagent_chats'").get();
      const column=(name:string)=>exists&&db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chats') WHERE name=?").get(name);
      const rows=exists?db.prepare('SELECT name,failure,session,'+(column('last_delivery')?'last_delivery':'NULL AS last_delivery')+','+
        (column('session_id')?'session_id':'NULL AS session_id')+','+(column('process')?'process':'NULL AS process')+' FROM watch_superagent_chats').all():[];
      chats=new Map(rows.map(row=>[String(row.name),row.failure!==null?'unreachable' as const:
        row.last_delivery===null?'unverified' as const:'connected' as const]));
      chatFailures=new Map(rows.flatMap(row=>typeof row.failure==='string'?[[String(row.name),row.failure] as const]:[]));
      chatDeliveries=new Map(rows.flatMap(row=>typeof row.last_delivery==='number'?[[String(row.name),row.last_delivery] as const]:[]));
      chatSessions=new Map(rows.map(row=>[String(row.name),{session:String(row.session),
        sessionId:typeof row.session_id==='string'?row.session_id:undefined,process:typeof row.process==='string'?row.process:undefined}]));
    }catch{/* Registration data stays available if the chat table is unreadable. */}
    // Owner authority is separate from the listening scope (public #84): identities scoped elsewhere that hold it for this project.
    let ownerHolders:{name:string;owner:'all'|'project'}[]=[];
    try{
      const listed=new Set((registrations??[]).map(row=>row.name));
      ownerHolders=legacy?[]:(db.prepare('SELECT name FROM watch_superagents WHERE ($identity IS NULL OR name=$identity) ORDER BY name').all({$identity:identity??null}))
        .map(row=>String(row.name)).filter(name=>!listed.has(name)).flatMap(name=>{
          const owned=queue.get(name).ownerProjects??[];
          const owner=owned.includes(allProjects)?'all' as const:project!==undefined&&owned.includes(project)?'project' as const:undefined;
          return owner?[{name,owner}]:[];
        });
    }catch{/* The scoped registrations above still decide. */}
    let reopens;
    try{reopens=reopensChats(db);}catch{/* A queue from an earlier release. */}
    return {registrations,chats,chatFailures,chatDeliveries,chatSessions,ownerHolders,reopens};
  })??{registrations:[],ownerHolders:[] as {name:string;owner:'all'|'project'}[],chats:new Map<string,'connected'|'unreachable'>(),chatFailures:new Map<string,string>(),chatDeliveries:new Map<string,number>(),
    chatSessions:new Map<string,{session:string;sessionId?:string;process?:string}>(),reopens:undefined};
}

/**
 * Which parts of the superagent serve a project, for the Recommendations page. Without a queue nothing was set up yet, but a copy may
 * just lack it. A part that can't be read is left out and `unread` says so.
 */
export function readSuperagentUse(state:string,project:string,{copiedState=false}={}){
  type Use={superagent:boolean;ownSuperagent:boolean;owner:boolean;waking:boolean;schedules:boolean;council:boolean;reopen:'on'|'off'|undefined;unread:true};
  const nothing:Partial<Use>={superagent:false,ownSuperagent:false,owner:false,waking:false,schedules:false,council:false,reopen:undefined};
  const use=readSuperagentQueue(state,copiedState,(queue,legacy,db):Partial<Use>=>{
    if(legacy)return nothing;
    const found:Partial<Use>={};
    const part=<K extends keyof Use>(key:K,read:()=>Use[K])=>{try{found[key]=read();}catch{found.unread=true;}};
    const listens=(where:string,own=false)=>!!db.prepare(`SELECT 1 FROM (SELECT r.name,r.document,${registrationScopes} FROM watch_superagents s JOIN watch_registrations r USING(name)) r
      WHERE goal_scope IS NULL AND (project_scope=$project${own?'':' OR project_scope IS NULL'}) AND ${where}`).get({$project:project});
    // One that only hears reminders brings the owner no questions.
    const questions="EXISTS (SELECT 1 FROM json_each(r.document,'$.events') WHERE value='needs-owner')";
    part('superagent',()=>listens(questions));
    part('ownSuperagent',()=>listens(questions,true));
    part('owner',()=>db.prepare('SELECT name FROM watch_superagents').all().some(row=>(queue.get(String(row.name)).ownerProjects??[]).some(owned=>owned===allProjects||owned===project)));
    part('waking',()=>listens('r.name IN (SELECT name FROM watch_superagent_waking)'));
    part('schedules',()=>listens('r.name IN (SELECT registration FROM watch_schedules WHERE paused=0 AND cron IS NOT NULL)'));
    part('council',()=>!!db.prepare("SELECT 1 FROM watch_meta WHERE key='council' AND value='on'").get());
    part('reopen',()=>reopensChats(db));
    return found;
  });
  return use??(copiedState?{unread:true} satisfies Partial<Use>:nothing);
}

/** Whether Crucible opens lost superagent chats again when the owner opens Herdr (#1063). Undefined while the owner was not asked. */
const reopensChats=(db:DatabaseSync)=>db.prepare("SELECT value FROM watch_meta WHERE key='reopen-chats'").get()?.value as 'on'|'off'|undefined;

/**
 * Whether an owner command may come from a connected superagent chat (#767, #772, #779). `marked` says a chat CLI's shell
 * markers (chat-cli.ts) are set; `ancestors` are the live chat CLI processes (Claude Code, Codex, Copilot CLI) above the
 * command. A chat matches when its recorded CLI process is one of the ancestors, whatever the environment says, or by its
 * session ID. Without a session ID (none known for the chat, or none set in a chat CLI process) any chat counts.
 * Undefined `ancestors` asks only whether any chat is connected.
 */
/** Chat CLI processes ("pid identity") above a connect command, the connected chat's own one, which recorded ones are still alive, and the chat's Herdr terminal. */
export interface ChatProcesses {ancestors:string[];own?:string;live?:(entry:string)=>boolean;terminal?:string}

/**
 * How a recorded chat connection matches the asking command, the one rule behind both the owner-only guard and `setup status` (#42):
 * - `process`: the chat's recorded CLI process is above the command. A /clear starts a new session ID in the same process, so a cleared
 *   conversation matches here, and the guard cannot tell it from a chat that changed its markers.
 * - `session`: the command's session ID is the chat's recorded one.
 * - `unrecorded`: the connection stored no session ID, so it cannot be ruled out.
 * - `unidentified`: the command runs in a chat CLI but names no session ID, so any chat may be it.
 */
export type ChatMatch='process'|'session'|'unrecorded'|'unidentified';
export interface RecordedChat{session_id?:string|null;process?:string|null}

export function chatMatch(chat:RecordedChat,sessionIds:string[],marked:boolean,ancestors:{pid:number;identity:string}[]):ChatMatch|undefined{
  const processes=new Set(ancestors.map(item=>`${item.pid} ${item.identity}`));
  if(chat.process?.split(',').some(entry=>processes.has(entry)))return 'process';
  if(!marked&&!ancestors.length)return undefined;
  // A chat CLI process without a session ID may be the chat with its ID unset.
  if(!sessionIds.length)return 'unidentified';
  if(chat.session_id===null||chat.session_id===undefined||chat.session_id==='')return 'unrecorded';
  return sessionIds.includes(chat.session_id)?'session':undefined;
}

/** What tells each recorded chat connection apart. A state from an older version lacks columns, which then read as not recorded. */
function recordedChats(state:string){
  return readSuperagentQueue(state,false,(_queue,legacy,db)=>{
    if(legacy||!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='watch_superagent_chats'").get())return [];
    const column=(name:string)=>!!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chats') WHERE name=?").get(name);
    return db.prepare(`SELECT name,${column('session_id')?'session_id':"'' AS session_id"},${column('process')?'process':'NULL AS process'},
      ${column('own_process')?'own_process':'NULL AS own_process'},(SELECT tool FROM watch_superagents s WHERE s.name=c.name) AS tool
      FROM watch_superagent_chats c ORDER BY name`).all() as {name:string;session_id:string|null;process:string|null;own_process:string|null;tool:string}[];
  })??[];
}

export function isConnectedSuperagentChat(state:string,sessionIds:string[],marked=true,ancestors?:{pid:number;identity:string}[]):boolean{
  const chats=recordedChats(state);
  return ancestors?chats.some(chat=>chatMatch(chat,sessionIds,marked,ancestors)!==undefined):!!chats.length;
}

/** Whether the name is an installed superagent in this state: giving one another launcher is the owner's (#1090), installing a new one is not. */
export function superagentInstalled(state:string,name:string):boolean{
  return !!readSuperagentQueue(state,false,(_queue,legacy,db)=>!legacy&&db.prepare('SELECT 1 FROM watch_superagents WHERE name=?').get(name));
}

/** The identity a token belongs to. */
export function superagentOfToken(state:string,token:string):string|undefined{
  return readSuperagentQueue(state,false,(_queue,legacy,db)=>legacy?undefined:
    (db.prepare('SELECT name FROM watch_superagents WHERE token_hash=?').get(hashSuperagentToken(token)) as {name:string}|undefined)?.name);
}

/** The first connected chat identity that makes the owner-only guard refuse this command, with how it matched (#42). */
export function connectedChatBlocking(state:string,sessionIds:string[],marked:boolean,ancestors:{pid:number;identity:string}[]):{name:string;match:ChatMatch}|undefined{
  for(const chat of recordedChats(state)){
    const match=chatMatch(chat,sessionIds,marked,ancestors);
    if(match)return {name:chat.name,match};
  }
  return undefined;
}

/**
 * The identities the asking chat certainly is, so it reads them instead of guessing from its own name (#1043): those connected with its
 * session ID, and those connected from its own CLI process, because `/clear` changes the ID. The owner-only guard (chatMatch) counts more:
 * it also holds outer and earlier chats. With the IDs of several CLIs, one is inherited from an outer chat, so only the process decides.
 * Codex chats share one background process, so theirs counts only together with the session ID.
 */
export function chatIdentities(state:string,sessionIds:string[],[own]:{pid:number;identity:string}[]=[]):string[]{
  return recordedChats(state).filter(chat=>{
    const sameId=!!chat.session_id&&sessionIds.includes(chat.session_id);
    return sameId&&sessionIds.length===1||!!own&&chat.own_process===`${own.pid} ${own.identity}`&&(sameId||chat.tool!=='codex');
  }).map(chat=>chat.name);
}

/** How a chat is told which superagent it is. */
export const chatIdentityLine=(names:string[])=>names.length===1
  ?`This chat is superagent ${names[0]}: use --as ${names[0]}. A chat's own name is only a label.`
  :`This chat is superagents ${names.slice(0,-1).join(', ')} and ${names.at(-1)}: use --as with the one the work belongs to.`;

export function readRemoteWriterRequests(state:string,scope:Partial<Pick<RemoteWriterInput,'project'|'goal'|'superagent'|'ticket'|'attempt'>>={},
  {copiedState=false}={}):RemoteWriterRequest[] {
  if(!existsSync(join(state,'watcher','queue.sqlite')))return [];
  const db=openReadOnlyDatabase(join(checkWatchQueueLocation(state),'watcher','queue.sqlite'),copiedState);
  try{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='remote_writer_requests'").get())return [];
    return db.prepare(`SELECT document FROM remote_writer_requests
      WHERE ($project IS NULL OR project=$project)
        AND ($goal IS NULL OR json_extract(document,'$.goal')=$goal)
        AND ($superagent IS NULL OR json_extract(document,'$.superagent')=$superagent)
        AND ($ticket IS NULL OR ticket=$ticket)
        AND ($attempt IS NULL OR attempt=$attempt)
      ORDER BY rowid`).all({$project:scope.project??null,$goal:scope.goal??null,$superagent:scope.superagent??null,
        $ticket:scope.ticket??null,$attempt:scope.attempt??null})
      .map(row=>JSON.parse(String(row.document)));
  }finally{db.close();}
}
export function connectedRemoteWriterChat(state:string,project:string,goal:string):string|undefined {
  if(!existsSync(join(state,'watcher','queue.sqlite')))return;
  const db=openReadOnlyDatabase(join(checkWatchQueueLocation(state),'watcher','queue.sqlite'),false);
  try{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='watch_superagent_chats'").get())return;
    const row=db.prepare(`SELECT c.name,${registrationScopes}
      FROM watch_superagent_chats c JOIN watch_registrations r USING(name) JOIN watch_superagents a USING(name)
      WHERE ${registrationScope}
      ORDER BY goal_scope IS NULL,project_scope IS NULL,c.name LIMIT 1`).get({$project:project,$goals:JSON.stringify([goal])});
    return row?String(row.name):undefined;
  }finally{db.close();}
}
export const endedPrefix='goal-ended:';
const retentionAge=7*24*60*60_000,retentionCount=256,maxLogBytes=256*1024;
export const detectorOffline='Watcher events cannot arrive until the dashboard is running.';
export class WatchDetectorOffline extends Error {
  constructor() {super(detectorOffline);}
}
export const watchBusy=(error:unknown)=>[5,6].includes(((error as {errcode?:number}|null)?.errcode??0)&255);

function processAlive(pid:number) {
  if(!Number.isSafeInteger(pid)||pid<=0)return false;
  try {process.kill(pid,0);return true;}
  catch(error) {return (error as NodeJS.ErrnoException).code!=='ESRCH';}
}

/**
 * Whether the recorded log writer (`<pid>:<random>:<creation identity>`) still runs. Windows and Linux reuse process numbers, so the number
 * alone would let a stranger hold the log after a crash (#1218). A writer that could not read its own identity left it empty.
 */
function logWriterAlive(owner:string) {
  const [number,,identity]=owner.split(':'),pid=Number(number);
  if(identity===undefined||!processAlive(pid))return false;
  if(!identity)return true;
  try {return processIdentity(pid)===identity;}
  catch {return true;}
}

let knownIdentity:string|undefined;
/** Read once per process, because Windows starts a helper for it. Empty when it cannot be read: others then go by the process number. */
function ownIdentity() {
  if(knownIdentity===undefined)try {knownIdentity=processIdentity(process.pid)??'';} catch {knownIdentity='';}
  return knownIdentity;
}

function logLine(body:string,output:ReturnType<typeof reportOutput>) {
  if(Buffer.byteLength(body)>maxLogBytes)return Buffer.from('{"event":"oversize-audit-record"}\n');
  const record=JSON.parse(body);
  // Old outbox rows may contain samples captured before output logging required consent.
  if(record.logOutput!==true){delete record.stdout;delete record.stderr;}
  delete record.logOutput;
  return Buffer.from(output.json(record)+'\n');
}

const watchName=superagentName;
const withEscalations=(events:WatchKind[])=>events.some(ownerNotice)&&!events.includes('escalation')?[...events,'escalation' as const]:events;
const eventScope=(name:string,events:string,project:string,goal:string)=>
  `(e.recipient=${name} OR e.recipient IS NULL AND ${matchesWatchKind('e.kind',`SELECT value FROM json_each(${events})`)}
  AND (e.kind!='escalation' OR json_extract(e.body,'$.superagent') IS NOT ${name})
  AND (${project} IS NULL OR e.project=${project}) AND (${goal} IS NULL OR e.goal=${goal}))`;
const watchScope=`e.kind NOT IN ${remoteWriterChatKinds} AND ${eventScope('$name','$events','$project','$goal')}`;
// An unsent request stays pending until its state changes, including across a pause boundary. A delivered goal's ending is settled
// when it is observed, so a chat is sent it only while the chat is owed it (watch_superagent_chat_owed, public #83).
// An escalation this identity raised never reaches it as an event. When the owner has no other channel, the chat receives it once
// as a plain notice for the owner (public #59), so `ownerCopy` adds exactly those escalations.
// News is progress that asks nothing: a connected chat hears it with the endings, without listening to all progress. Only a chat does, so
// nothing waits here to be read by a listener that never asked for it.
const newsScope=`e.kind='progress' AND e.recipient IS NULL AND json_extract(e.body,'$.news') IS NOT NULL
    AND 'goal-ended' IN (SELECT value FROM json_each(json_extract(r.document,'$.events')))
    AND (json_extract(r.document,'$.project') IS NULL OR e.project=json_extract(r.document,'$.project'))
    AND (json_extract(r.document,'$.goal') IS NULL OR e.goal=json_extract(r.document,'$.goal'))`;
/** The events a connected chat is sent, open or not: its registration's scope and, without another owner channel, the owner copies. */
const chatScope=(ownerCopy:boolean)=>`(${eventScope('c.name',"json_extract(r.document,'$.events')",
  "json_extract(r.document,'$.project')","json_extract(r.document,'$.goal')")} OR ${newsScope}${ownerCopy?` OR e.kind='escalation' AND json_extract(e.body,'$.superagent')=c.name
    AND (json_extract(r.document,'$.project') IS NULL OR e.project=json_extract(r.document,'$.project'))`:''})`;
const pendingChat=(ownerCopy:boolean)=>`${chatScope(ownerCopy)}
  AND (e.kind='remote-writer-cancelled'
    OR e.kind='remote-writer-request' AND EXISTS (SELECT 1 FROM remote_writer_requests req
    WHERE req.id=e.id AND json_extract(req.document,'$.state')='requested')
    OR e.kind NOT IN ${remoteWriterChatKinds} AND ${superagentEventOpen('c.name')}
    AND (e.seq>CASE WHEN e.kind='progress' THEN c.progress_cursor ELSE c.cursor END OR EXISTS
      (SELECT 1 FROM watch_pending_holds WHERE name=c.name AND seq=e.seq))
    OR EXISTS (SELECT 1 FROM watch_superagent_chat_owed o WHERE o.name=c.name AND o.seq=e.seq))
  AND NOT EXISTS (SELECT 1 FROM watch_superagent_chat_sent WHERE name=c.name AND seq=e.seq)`;
const unreadEvent=`e.seq>$cursor AND e.replay_only=0 AND ${watchScope}
  AND NOT EXISTS (SELECT 1 FROM watch_acknowledged WHERE name=$name AND seq=e.seq)
  AND NOT EXISTS (SELECT 1 FROM watch_priority_reads WHERE name=$name AND seq=e.seq)`;
const watchScopeBindings=(item:Registration,cursor:number)=>({
  $name:item.name,$cursor:cursor,$events:JSON.stringify(item.events),$project:item.project??null,$goal:item.goal??null
});
const readableSuperagentEvent=`${openSuperagentEvent} AND (e.kind!='banner' OR NOT EXISTS (
  SELECT 1 FROM watch_superagent_work w WHERE w.seq=e.seq AND w.claim_name IS NOT NULL))`;

// NULL is an ordinary event, zero is a resolved hold, and a positive value is its open source sequence.
const eventSource=`LEFT JOIN watch_events source ON e.kind='escalation' AND source.id=json_extract(e.body,'$.relatedEvent')
  LEFT JOIN watch_open_holds h ON h.seq=CASE WHEN e.kind IN ${ownerNoticeKinds} THEN e.seq ELSE source.seq END`;
const eventHold=`CASE WHEN e.kind IN ${ownerNoticeKinds} OR e.kind='escalation' AND
  (source.kind IN ${ownerNoticeKinds} OR source.seq IS NULL AND json_extract(e.body,'$.relatedEvent') IS NOT NULL)
  THEN coalesce(h.seq,0) END`;
// A deferred escalation remains deliverable if the hold closes after the deadline.
const phoneHold=`CASE WHEN e.kind IN ${ownerNoticeKinds} AND e.owner_escalation!=e.id THEN e.seq
  WHEN source.kind IN ${ownerNoticeKinds} AND source.owner_escalation=e.id THEN source.seq ELSE ${eventHold} END`;
// The source hold records its one phone wake. Related events remain available to watchers.
const holdWake=`CASE WHEN source.kind IN ${ownerNoticeKinds} THEN
    coalesce(source.owner_escalation,CASE WHEN source.owner_pickup_due IS NULL THEN source.id END)
  WHEN e.kind IN ${ownerNoticeKinds} THEN
    coalesce(e.owner_escalation,CASE WHEN e.owner_pickup_due IS NULL THEN e.id END)
  ELSE e.id END`;
const resolvedWakePrefix='resolved-wake:';
const openEvents=`SELECT h.seq FROM watch_open_holds h
  UNION ALL
  SELECT e.seq FROM watch_open_holds h JOIN watch_events source ON source.seq=h.seq
  JOIN watch_events e ON e.kind='escalation' AND json_extract(e.body,'$.relatedEvent')=source.id`;

type FeedRow=QueuedEvent&{kind:WatchKind;reason:string|null;hold:number|null;acknowledged:number;weight:number};
type SelectedItem=FeedRow&{first:number;count:number;type:'open-hold'|'resolved-hold'|'collapsed-run'|'ordinary-event'};
type FeedSelection={feed:string;bindings:Record<string,string|number|null>;open?:string;collapse?:boolean};

/** Select from an indexed consumer feed. Only the head and the last row of its run cross into JavaScript. */
export function selectWatchItem(db:DatabaseSync,{feed,bindings,open,collapse=true}:FeedSelection):SelectedItem|undefined {
  const withFeed=`WITH feed AS NOT MATERIALIZED (${feed})`;
  const urgent=open?db.prepare(`${withFeed} SELECT * FROM feed WHERE seq IN (${open})
    AND hold>0 AND acknowledged=0 ORDER BY hold,seq LIMIT 1`).get(bindings) as FeedRow|undefined:undefined;
  const head=urgent??db.prepare(`${withFeed} SELECT * FROM feed ORDER BY seq LIMIT 1`).get(bindings) as FeedRow|undefined;
  if(!head)return;
  const first=head.seq;
  if(head.hold!==null)return {...head,first,count:1,type:head.hold>0?'open-hold':'resolved-hold'};
  if(collapse&&(head.kind==='banner'||head.kind==='idle')&&head.reason!==null) {
    const run=db.prepare(`${withFeed}
      SELECT max(seq) AS last,sum(weight) AS count FROM feed WHERE seq>=$first AND seq<coalesce((
        SELECT seq FROM feed WHERE seq>$first AND (kind!=$runKind OR reason IS NOT $runReason) ORDER BY seq LIMIT 1
      ),9223372036854775807)`).get({...bindings,$first:first,$runKind:head.kind,$runReason:head.reason})!;
    const count=Number(run.count);
    if(count>1) {
      const last=run.last===first?head:db.prepare(`${withFeed} SELECT * FROM feed WHERE seq=$last`)
        .get({...bindings,$last:run.last as number}) as FeedRow;
      return {...last,first,count,type:'collapsed-run'};
    }
  }
  return {...head,first,count:head.weight,type:head.weight>1?'collapsed-run':'ordinary-event'};
}

function registration(input:WatchRegistration):Registration {
  if(!watchName.test(input.name))throw Error('Watcher names must be 1–80 letters, digits, dots, underscores or hyphens and start with a letter or digit.');
  const events=[...new Set(input.events??watchKinds.filter(kind=>kind!=='progress'))];
  const unknown=unknownListItem(events,watchKinds);
  if(!events.length||unknown!==undefined)throw Error((unknown===undefined?'':`Unknown watcher event "${unknown}". `)+'Choose watcher events from '+watchKinds.join(', ')+'.');
  const item:Registration={name:input.name,project:input.project,goal:input.goal,events:withEscalations(events),wake:input.wake??{method:'wait'}};
  if(containsSuperagentToken(JSON.stringify(item)))throw Error('Remove the superagent credential from the watcher registration.');
  return item;
}

const legacyDocumentBytes=1024*1024;
const legacyText=(value:unknown,maxBytes=4096):value is string=>
  typeof value==='string'&&value.length>0&&Buffer.byteLength(value)<=maxBytes&&!value.includes('\0');
const legacyNullableText=(value:unknown):value is string|null=>value===null||legacyText(value);
const legacyName=(value:unknown):value is string=>typeof value==='string'&&watchName.test(value);
const legacyKind=(value:unknown):value is WatchKind=>watchKinds.some(kind=>kind===value);
const legacySequence=(value:unknown,min=0n):value is bigint=>
  typeof value==='bigint'&&value>=min&&value<BigInt(Number.MAX_SAFE_INTEGER);
const legacyObject=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const legacyEventStates=new Set(['delivered','blocked','cancelled','terminated','failed','timed-out','unknown']);

function legacyTime(value:unknown):value is string {
  if(!legacyText(value,32))return false;
  const date=new Date(value);
  return Number.isFinite(date.getTime())&&date.toISOString()===value;
}

function legacyDocument(value:unknown) {
  if(!legacyText(value,legacyDocumentBytes))return;
  try {
    const item:unknown=JSON.parse(value);
    if(legacyObject(item))return item;
  } catch {/* An invalid document is skipped with its row. */}
}

function legacyCheckpoint(document:unknown) {
  const item=legacyDocument(document);
  if(!item)return;
  const {baseline,sampled,active,edges,details}=item;
  if(!legacyTime(baseline)||typeof sampled!=='boolean'||!Array.isArray(active)||!active.every(goal=>legacyText(goal))||
    !Array.isArray(edges)||!edges.every(edge=>Array.isArray(edge)&&edge.length===2&&legacyText(edge[0])&&legacyNullableText(edge[1])))return;
  let goals:NonNullable<ObservationState['details']>|undefined;
  if(details!==undefined) {
    if(!legacyObject(details))return;
    goals=Object.create(null) as NonNullable<ObservationState['details']>;
    for(const [goal,detail] of Object.entries(details)) {
      if(!legacyText(goal)||!legacyObject(detail)||!legacyText(detail.project)||!legacyNullableText(detail.ticket))return;
      goals[goal]={project:detail.project,ticket:detail.ticket};
    }
  }
  return JSON.stringify({baseline,sampled,active,edges,details:goals});
}

function importLegacyWatchRows(legacy:DatabaseSync,db:DatabaseSync) {
  const table=legacy.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=? AND rootpage>0");
  const rows=(name:string,layout:string,{select=layout,previous}:{select?:string;previous?:string}={})=>{
    // Use native PRAGMAs so legacy objects cannot shadow the schema checks.
    if(!table.get(name)||legacy.prepare(`PRAGMA main.table_list(${name})`).get()?.type!=='table')return [];
    const actual=legacy.prepare(`PRAGMA main.table_xinfo(${name})`).all();
    const matches=(names:string[])=>names.length===actual.length&&names.every((column,index)=>
      actual[index]?.name===column&&actual[index]?.hidden===0n);
    const older=previous?.split(' ');
    const columns=matches(layout.split(' '))?select.split(' '):older&&matches(older)?older:undefined;
    if(!columns)return [];
    // Project only fixed columns and keep excessively large fields out of JS memory.
    const fields=columns.map(column=>`CASE WHEN octet_length(${column})>${legacyDocumentBytes} THEN X'' ELSE ${column} END AS ${column}`);
    return legacy.prepare(`SELECT ${fields.join(',')} FROM main.${name} NOT INDEXED`).iterate();
  };
  const removed:string[]=[];
  let skipped=0;
  const registrationFields='name token document created cursor progress_cursor';
  const history=legacy.prepare('PRAGMA main.table_xinfo(watch_registrations)').all().some(column=>column.name==='history_through')
    ?' history_through':'';
  const keepRegistration=db.prepare(`INSERT OR IGNORE INTO watch_registrations
    (${registrationFields.replaceAll(' ',',')},history_through) VALUES (?,?,?,?,?,?,?)`);
  for(const {name,token,document,created,cursor,progress_cursor,history_through} of rows('watch_registrations',
    registrationFields+' head attempts retry_at lease lease_until'+history,{select:registrationFields+history})) {
    const item=legacyDocument(document);
    if(!legacyName(name)||!legacyText(token,128)||!legacyTime(created)||!legacySequence(cursor)||!legacySequence(progress_cursor)||
      !item||item.name!==name||!legacyObject(item.wake)) {skipped++;continue;}
    const {project,goal,events,wake}=item;
    if((project!==undefined&&!legacyText(project))||(goal!==undefined&&!legacyText(goal))||
      !Array.isArray(events)||!events.length||events.length>watchKinds.length||!events.every(legacyKind)) {skipped++;continue;}
    if(wake.method==='command'||wake.method==='webhook') {removed.push(name);continue;}
    if(wake.method!=='wait') {skipped++;continue;}
    const safe=JSON.stringify({name,project,goal,events:withEscalations(events),wake:{method:'wait'}});
    const boundary=legacySequence(history_through)?history_through:null;
    if(!keepRegistration.run(name,token,safe,created,cursor,progress_cursor,boundary).changes)skipped++;
  }

  const eventFields='seq id kind project goal hold body';
  const keepEvent=db.prepare(`INSERT OR IGNORE INTO watch_events
    (seq,id,kind,project,goal,hold,body,replay_only,acknowledged,banner_key,occurred_at,observed_through) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  const version=legacy.prepare('PRAGMA main.table_xinfo(watch_events)').all();
  const extensions=version.some(column=>column.name==='recipient')?' outcome hold_type recipient':'';
  const pickup=version.findIndex(column=>column.name==='owner_pickup_due');
  const escalation=version.some(column=>column.name==='owner_escalation')?' owner_escalation':'';
  const acknowledged=version.some(column=>column.name==='acknowledged')?' acknowledged':'';
  const banner=version.some(column=>column.name==='banner_key')?' banner_key':'';
  const occurred=version.some(column=>column.name==='occurred_at')?' occurred_at':'';
  const observed=version.some(column=>column.name==='observed_through')?' observed_through':'';
  const layout=eventFields+' replay_only'+(pickup===8?' owner_pickup_due':'')+extensions+(pickup>8?' owner_pickup_due':'')+escalation+acknowledged+banner+occurred+observed;
  for(const {seq,id,kind,project,goal,hold,body,replay_only=0n,acknowledged:ack=0n,banner_key,occurred_at,observed_through} of rows('watch_events',layout,
    {select:eventFields+' replay_only'+acknowledged+banner+occurred+observed,previous:eventFields})) {
    const event=legacyDocument(body);
    if(!legacySequence(seq,1n)||!legacyText(id)||!legacyKind(kind)||!legacyNullableText(project)||!legacyNullableText(goal)||
      !legacyNullableText(hold)||(replay_only!==0n&&replay_only!==1n)||(ack!==0n&&ack!==1n)||!event||
      event.id!==id||event.kind!==kind||event.project!==project||event.goal!==goal||
      !legacyTime(event.time)||!legacyNullableText(event.ticket)||!legacyText(event.reason)) {skipped++;continue;}
    const {time,ticket,reason,state}=event;
    if(state!==undefined&&(typeof state!=='string'||!legacyEventStates.has(state))) {skipped++;continue;}
    const relatedEvent=kind==='escalation'&&legacyText(event.relatedEvent)?event.relatedEvent:undefined;
    const safe=reportOutput().json({id,time,kind,project,goal,ticket,reason,state,relatedEvent});
    const bannerKey=kind==='banner'&&typeof banner_key==='string'&&/^[a-f0-9]{64}$/.test(banner_key)?banner_key:null;
    const occurredAt=kind==='goal-ended'&&legacyTime(occurred_at)?occurred_at:null;
    const observedThrough=kind==='goal-ended'&&legacySequence(observed_through,seq)?observed_through:null;
    if(!keepEvent.run(seq,id,kind,project,goal,hold,safe,replay_only,ack,bannerKey,occurredAt,observedThrough).changes)skipped++;
  }

  const eventExists=db.prepare('SELECT 1 FROM watch_events WHERE seq=?');
  const holdExists=db.prepare("SELECT 1 FROM watch_events WHERE seq=? AND kind='needs-owner'");
  const registrationExists=db.prepare('SELECT 1 FROM watch_registrations WHERE name=?');
  const keepSeen=db.prepare('INSERT OR IGNORE INTO watch_seen VALUES (?,?)');
  for(const {key,seq=null} of rows('watch_seen','key seq',{previous:'key'})) {
    if(!legacyText(key)||(seq!==null&&(!legacySequence(seq,1n)||!eventExists.get(seq)))||!keepSeen.run(key,seq).changes)skipped++;
  }
  const keepCheckpoint=db.prepare('INSERT OR IGNORE INTO watch_checkpoint VALUES (1,?)');
  for(const {id,document} of rows('watch_checkpoint','id document')) {
    const safe=legacyCheckpoint(document);
    if(id!==1n||!safe||!keepCheckpoint.run(safe).changes)skipped++;
  }
  const keepHold=db.prepare('INSERT OR IGNORE INTO watch_open_holds VALUES (?,?)');
  for(const {key,seq} of rows('watch_open_holds','key seq')) {
    if(!legacyText(key)||!legacySequence(seq,1n)||!holdExists.get(seq)||!keepHold.run(key,seq).changes)skipped++;
  }
  for(const name of ['watch_pending_holds','watch_acknowledged','watch_priority_reads']) {
    const keep=db.prepare(`INSERT OR IGNORE INTO ${name} VALUES (?,?)`);
    const exists=name==='watch_priority_reads'?eventExists:holdExists;
    for(const row of rows(name,'name seq')) {
      if(!legacyName(row.name)||!legacySequence(row.seq,1n)||!registrationExists.get(row.name)||
        !exists.get(row.seq)||!keep.run(row.name,row.seq).changes)skipped++;
    }
  }
  const keepEndingRead=db.prepare(`INSERT OR IGNORE INTO watch_goal_ending_reads
    SELECT ?,seq FROM watch_events WHERE seq=? AND kind='goal-ended'`);
  for(const {name,seq} of rows('watch_goal_ending_reads','name seq')){
    if(!legacyName(name)||!legacySequence(seq,1n)||!registrationExists.get(name)||!keepEndingRead.run(name,seq).changes)skipped++;
  }
  db.exec('UPDATE watch_events SET acknowledged=1 WHERE seq IN (SELECT seq FROM watch_acknowledged)');
  let tail=0n;
  for(const {key,value} of rows('watch_meta','key value')) {
    if(key===confirmedObservation&&legacyTime(value))db.prepare('INSERT OR IGNORE INTO watch_meta VALUES (?,?)').run(key,value);
    if(key!=='tail')continue;
    // Older writers bound the tail as a JS number, which SQLite can store as text ending in ".0".
    const seq=typeof value==='string'&&/^(0|[1-9]\d{0,15})(\.0)?$/.test(value)?BigInt(value.replace(/\.0$/,'')):undefined;
    if(!legacySequence(seq))skipped++;
    else if(seq>tail)tail=seq;
  }
  db.prepare("UPDATE watch_meta SET value=max(?,(SELECT coalesce(max(seq),0) FROM watch_events)) WHERE key='tail'").run(tail);
  return {removed:removed.sort(),skipped};
}

/** Import data into the current schema from a read-only snapshot of a previously writable queue. */
export function copyLegacyWatchQueue(source:string,target:string) {
  const db=new DatabaseSync(target);
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
    initializeWatchSchema(db);
    const log=lstatSync(join(dirname(dirname(target)),'watcher.log'),{throwIfNoEntry:false});
    if(log?.isFile()&&log.nlink===1)db.prepare('INSERT INTO watch_log_state VALUES (1,?)').run(log.size);
    const file=lstatSync(source,{throwIfNoEntry:false});
    if(!file)return {removed:[],skipped:0};
    if(!file.isFile()||file.nlink!==1)throw Error(`The legacy watcher queue at '${source}' is no longer a private file.`);

    const legacy=new DatabaseSync(source,{readOnly:true,readBigInts:true,timeout:readTimeout});
    try {
      legacy.enableDefensive?.(true);
      legacy.exec('PRAGMA trusted_schema=OFF; BEGIN;');
      for(const table of ['watch_superagents','watch_schedules','watch_superagent_log']) {
        const type=legacy.prepare(`PRAGMA main.table_list(${table})`).get();
        if(type?.type==='table'&&legacy.prepare(`SELECT 1 FROM main.${table} NOT INDEXED LIMIT 1`).get())
          throw Error('This queue contains superagent data. Restore its private watcher permissions before registering hooks.');
      }
      db.exec('BEGIN');
      const report=importLegacyWatchRows(legacy,db);
      db.exec('COMMIT');
      return report;
    } finally {legacy.close();}
  } finally {db.close();}
}

let pendingOwnerWakeDelivery:Promise<number>|undefined;
const deliverOwnerWakes=async(state:string)=>{
  const {deliverRecordedOwnerWakes}=await import('./notify-command.ts');
  return deliverRecordedOwnerWakes(state);
};
export const drainOwnerWakes=(state?:string)=>pendingOwnerWakeDelivery??(state===undefined?0:deliverOwnerWakes(state));

/** A separate state database keeps the event log, detection checkpoint and cursors in the same commit. */
export class WatchQueue {
  readonly superagents:SuperagentQueue;
  private readonly db:DatabaseSync;
  readonly state:string;
  private readonly queuePath:string;
  private readonly queueIdentity:{dev:bigint;ino:bigint};
  private readonly output:ReturnType<typeof reportOutput>;
  private readonly logFile:string;
  private readonly logId=randomUUID();
  private get logOwner() {return `${process.pid}:${this.logId}:${ownIdentity()}`;}
  private logPending=false;
  private logFailed=false;
  private readonly autoOwnerWake:boolean;
  private directOwnerWake=false;

  constructor(state:string,{busyMs=0,autoOwnerWake=true}:{busyMs?:number;autoOwnerWake?:boolean}={}) {
    this.state=createWatchDirectory(state);
    this.autoOwnerWake=autoOwnerWake;
    this.output=reportOutput(this.state);
    this.logFile=join(this.state,'watcher.log');
    this.queuePath=join(this.state,'watcher','queue.sqlite');
    this.db=new DatabaseSync(this.queuePath);
    try {
      this.queueIdentity=lstatSync(this.queuePath,{bigint:true});
      initializeWatchDatabase(this.db,busyMs);
      this.superagents=new SuperagentQueue(this.db,work=>this.transaction(work),this.output,this.emitSuperagentEscalation,
        (event,now)=>this.closeRecoveredWorkerBanners(event,now)||this.closeClearedWarnings(now,event.id),(candidate,time)=>this.emit(candidate,time));
      this.superagents.pauseSource=()=>factoryPaused(this.state);
      this.superagents.filterChat=(name,seq,id,reason,now)=>this.filterChatEvent(name,seq,id,reason,now);
    } catch(error) {this.db.close();throw error;}
  }

  close() {this.db.close();}

  private transaction<T>(work:()=>T):T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result=work();
      this.db.exec('COMMIT');
      if(this.directOwnerWake){
        const deliver=()=>deliverOwnerWakes(this.state);
        pendingOwnerWakeDelivery=pendingOwnerWakeDelivery?.then(deliver,deliver)??deliver();
        void pendingOwnerWakeDelivery.catch(()=>{/* The CLI can report the error when it drains delivery. */});
      }
      return result;
    } catch(error) {if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
    finally {this.directOwnerWake=false;}
  }

  private audit(event:string,fields:object) {
    this.db.prepare('INSERT INTO watch_log(body) VALUES (?)').run(this.output.json({time:new Date().toISOString(),event,...fields})+'\n');
    this.logPending=true;
  }

  private meta(key:string) {return this.db.prepare('SELECT value FROM watch_meta WHERE key=?').get(key)?.value as string|undefined;}
  private setMeta(key:string,value:string|number) {
    this.db.prepare('INSERT OR REPLACE INTO watch_meta VALUES (?,?)').run(key,value);
  }

  /** The detector runs in the dashboard, so a long silence before this report is time the Factory was off (public #55). */
  reportDetector(now=Date.now()) {
    this.change(()=>{
      const previous=Number(this.meta('detector')??NaN);
      if(Number.isFinite(previous)&&now-previous>factoryDownAfterMs)this.superagents.recordDowntime(previous,now,'Crucible stopped');
      this.setMeta('detector',now);
      this.superagents.syncPause(now);
    });
  }
  detectorRunning(now=Date.now()) {return detectorFresh(this.meta('detector'),now);}

  private hasHooks() {
    return !!this.db.prepare(`SELECT 1 FROM watch_registrations WHERE json_extract(document,'$.wake.method') IN ('command','superagent')
      UNION ALL SELECT 1 FROM watch_superagent_chats LIMIT 1`).get();
  }

  get hookWarning() {
    if(this.meta('hooks-disabled')&&this.hasHooks())return hookSecurityWarning;
    const names=this.list().filter(item=>item.method==='webhook').map(item=>item.name);
    if(names.length)return `Webhook watchers were removed in Crucible 1.5.1, so nothing wakes ${names.join(', ')}. `+
      'Remove each with crucible watch unregister --name <name>; to replace it, register it again with crucible watch register --command.';
  }

  async verifyHooks() {
    const refusal=await inspectHookSecurity(this.state)??this.queueBindingError();
    this.noteHookSecurity(refusal);
    return !refusal;
  }

  async requirePrivateSuperagentQueue(){
    const refusal=await inspectHookSecurity(this.state)??this.queueBindingError();
    if(refusal)throw Error('Superagent identities require a private watcher queue. '+refusal);
  }

  private queueBindingError() {
    try {
      const current=lstatSync(this.queuePath,{bigint:true});
      if(current.isFile()&&current.dev===this.queueIdentity.dev&&current.ino===this.queueIdentity.ino)return;
    } catch {/* Report a missing or inaccessible queue by its path. */}
    return `Watcher hooks are disabled at '${this.queuePath}'. The open queue no longer matches the file at that path.`;
  }

  private clearHookWarning() {this.db.prepare("DELETE FROM watch_meta WHERE key='hooks-disabled'").run();}

  private noteHookSecurity(refusal:string|undefined) {
    const disabled=this.meta('hooks-disabled');
    if(!refusal) {
      if(disabled)this.clearHookWarning();
      return;
    }
    if(disabled||!this.hasHooks())return;
    this.change(()=>{
      if(this.hasHooks()&&this.db.prepare("INSERT OR IGNORE INTO watch_meta VALUES ('hooks-disabled','yes')").run().changes)
        this.audit('hooks-disabled',{reason:refusal});
    });
  }

  /** The SQLite outbox also covers a crash between appending JSONL and committing its byte offset. */
  syncLog() {
    let owns=false;
    try {
      if(!this.db.prepare('SELECT 1 FROM watch_log LIMIT 1').get())return;
      // Before the transaction: a slow identity lookup must not hold the write lock of the queue.
      const self=this.logOwner,owner=this.meta('log-owner');
      if(owner&&owner!==self&&logWriterAlive(owner))return;
      owns=this.transaction(()=>{
        if(this.meta('log-owner')!==owner)return false;
        this.setMeta('log-owner',self);
        return true;
      });
      if(!owns)return;
      const rows=this.db.prepare('SELECT seq,body FROM watch_log ORDER BY seq LIMIT 100').all() as {seq:number;body:string}[];
      if(!rows.length)return;
      let offset=Number(this.db.prepare('SELECT size FROM watch_log_state WHERE id=1').get()?.size??0);
      const first=logLine(rows[0]!.body,this.output);
      if(offset+first.length>maxLogBytes) {
        try {renameSync(this.logFile,this.logFile+'.1');}
        catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
        this.db.prepare('INSERT OR REPLACE INTO watch_log_state VALUES (1,0)').run();
        offset=0;
      }
      const fd=openSync(this.logFile,constants.O_RDWR|constants.O_CREAT|(constants.O_NOFOLLOW??0),0o600);
      let last=0;
      try {
        const file=fstatSync(fd),path=lstatSync(this.logFile);
        if(!path.isFile()||file.nlink!==1||file.dev!==path.dev||file.ino!==path.ino)throw Error('Unsafe watcher log path');
        offset=Math.min(file.size,offset);
        if(file.size>offset)ftruncateSync(fd,offset);
        for(const row of rows) {
          const line=row===rows[0]?first:logLine(row.body,this.output);
          if(offset+line.length>maxLogBytes)break;
          let written=0;
          while(written<line.length)written+=writeSync(fd,line,written,line.length-written,offset+written);
          offset+=line.length;
          last=row.seq;
        }
        fsyncSync(fd);
      } finally {closeSync(fd);}
      this.transaction(()=>{
        this.db.prepare('INSERT OR REPLACE INTO watch_log_state VALUES (1,?)').run(offset);
        this.db.prepare('DELETE FROM watch_log WHERE seq<=?').run(last);
      });
      this.logFailed=false;
    } catch(error) {
      if(!watchBusy(error)) {
        if(!this.logFailed)console.error('Crucible could not write watcher.log. Its audit records remain queued.');
        this.logFailed=true;
      }
    } finally {
      if(owns)try {this.db.prepare("DELETE FROM watch_meta WHERE key='log-owner' AND value=?").run(this.logOwner);}
      catch(error) {if(!watchBusy(error))throw error;}
    }
  }

  private change<T>(work:()=>T):T {
    const result=this.transaction(work);
    this.flushLog();
    return result;
  }

  private flushLog(){
    if(this.logPending){this.logPending=false;this.syncLog();}
  }

  private emit(candidate:WatchCandidate,time:string,replayOnly=false,id:string=randomUUID()) {
    const event:WatchEvent=JSON.parse(this.output.json({id,time,...candidate.event}));
    if(!replayOnly&&event.kind==='escalation'&&event.relatedEvent)
      this.superagents.settleEventDeadlines(event.relatedEvent,Date.parse(time));
    const seq=this.tail()+1;
    const bannerKey=event.kind==='banner'?createHash('sha256').update(candidate.key).digest('hex'):null;
    const occurredAt=event.kind==='goal-ended'?candidate.occurredAt??null:null;
    this.db.prepare(`INSERT INTO watch_events(seq,id,kind,project,goal,hold,body,replay_only,outcome,hold_type,recipient,banner_key,occurred_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(seq,event.id,event.kind,event.project,event.goal,candidate.hold??null,JSON.stringify(event),Number(replayOnly),
        candidate.outcome??null,candidate.holdType??null,candidate.recipient??null,bannerKey,occurredAt);
    this.setMeta('tail',seq);
    if(!replayOnly){
      // Registration excludes earlier history. Delivery checks whether a queued ending is already old. The ending's time comes from
      // the Temporal server and the registration's from this host, so an ending within two minutes of the registration counts as after it.
      const margin=occurredAt&&Number.isFinite(Date.parse(occurredAt))?new Date(Date.parse(occurredAt)+2*60_000).toISOString():occurredAt;
      if(occurredAt)this.db.prepare(`INSERT INTO watch_priority_reads(name,seq)
        SELECT r.name,e.seq FROM watch_registrations r JOIN watch_events e ON e.seq=?
        WHERE r.created>? AND 'goal-ended' IN (SELECT value FROM json_each(r.document,'$.events'))
          AND (json_extract(r.document,'$.project') IS NULL OR json_extract(r.document,'$.project')=e.project)
          AND (json_extract(r.document,'$.goal') IS NULL OR json_extract(r.document,'$.goal')=e.goal)`).run(seq,margin);
      if(event.kind==='goal-ended'&&event.goal)this.superagents.resumeDeferredForGoal(event.goal,Date.parse(time));
      this.superagents.observeEvent(seq,{...candidate,event},Date.parse(time),ownerNotice(event.kind)&&this.detectorRunning());
      if(ownerNotice(event.kind))this.recordOwnerWake(event.id,event.id);
      if(event.kind==='escalation'&&event.relatedEvent){
        this.recordOwnerWake(event.relatedEvent,event.id);
        closeHandledWatchWarning(this.db,event.id,Date.parse(time));
      }
      this.audit('detected',{payload:event});
    }
    return seq;
  }

  private recordOwnerWake(hold:string,wake:string){
    const recorded=this.db.prepare(`UPDATE watch_events SET owner_escalation=?
      WHERE id=? AND kind IN ${ownerNoticeKinds} AND owner_escalation IS NULL
      AND (owner_pickup_due IS NULL)=?`).run(wake,hold,Number(hold===wake)).changes;
    if(recorded&&this.autoOwnerWake&&!this.detectorRunning())this.directOwnerWake=true;
  }

  /** Queue one durable escalation for scoped watchers and owner phone delivery. */
  private emitSuperagentEscalation=(source:WatchEvent,superagent:string,reason:string,now:number)=>{
    const relatedEvent=source.kind==='escalation'?source.relatedEvent:source.id;
    if(this.db.prepare(`SELECT 1 FROM watch_events e JOIN watch_superagent_work w USING(seq)
      WHERE w.warning_handled_at IS NOT NULL AND (e.id=? OR e.id=?)`).get(source.id,relatedEvent??null))return;
    if(relatedEvent)this.superagents.settleEventDeadlines(relatedEvent,now);
    const existing=relatedEvent?this.db.prepare(`SELECT id FROM watch_events WHERE kind='escalation' AND replay_only=0
      AND json_extract(body,'$.relatedEvent')=? ORDER BY seq LIMIT 1`).get(relatedEvent):source;
    if(existing){
      this.db.prepare(`UPDATE watch_events SET body=json_set(body,'$.superagent',?,'$.reason',?) WHERE id=?`)
        .run(this.output.text(superagent),this.output.text(reason),String(existing.id));
      if(relatedEvent)this.recordOwnerWake(relatedEvent,String(existing.id));
      return;
    }
    this.emit({key:source.id,event:{kind:'escalation',project:source.project,goal:source.goal,ticket:source.ticket,
      relatedEvent,superagent,reason,...(source.stall?{stall:source.stall}:{})}},new Date(now).toISOString());
  };

  private emitLauncherEscalation=(source:WatchEvent,superagent:string,reason:string,now:number)=>{
    // A deferred hold uses its pickup deadline for the owner wake.
    if(this.db.prepare('SELECT owner_pickup_due FROM watch_events WHERE id=?').get(source.id)?.owner_pickup_due==null)
      this.emitSuperagentEscalation(source,superagent,reason,now);
  };

  tickSuperagent(now=Date.now()){
    this.change(()=>this.superagents.tick(now,(candidate,time)=>this.emit(candidate,time)));
  }

  settleOpenHoldDeadlines(now:number){
    this.change(()=>{
      for(const row of this.db.prepare(`SELECT w.seq FROM watch_superagent_work w JOIN watch_open_holds h USING(seq)
        WHERE w.handled IS NULL AND w.escalated IS NULL ORDER BY w.seq`).all())
        this.superagents.settleDeadlines(Number(row.seq),now);
    });
  }

  escalateSuperagent(id:string,actor:SuperagentActor,reason:string,now=Date.now()){
    try {this.superagents.escalateHold(id,actor,reason,now);}
    finally {this.flushLog();}
  }

  observe(observation:WatchObservation) {
    this.change(()=>{
      const before=this.tail();
      if(observation.complete&&observation.reconcile&&!observation.candidates.some(({event})=>
        event.kind==='banner'&&workerBannerReasons.has(event.reason)))
        this.closeWorkerBanners(Date.parse(observation.time));
      const cutoff=new Date(Date.parse(observation.time)-retentionAge).toISOString();
      const row=this.db.prepare('SELECT document FROM watch_checkpoint WHERE id=1').get();
      const previous=row?JSON.parse(String(row.document)) as ObservationState:undefined;
      const earliest=this.db.prepare('SELECT min(created) AS time FROM watch_registrations').get()?.time;
      const baseline=previous?.baseline??(typeof earliest==='string'&&earliest<observation.time?earliest:observation.time);
      const oldEdges=new Map(previous?.edges),edges=new Map<string,string|null>();
      const uncertain=new Set(observation.uncertain);
      const uncertainOutcome=(goal:string|null,outcome:string|null|undefined)=>
        !!(goal&&outcome&&observation.uncertainOutcomes?.[goal]?.includes(outcome));
      const missing=new Set(observation.missing);
      const ended=new Set(observation.candidates.filter(candidate=>candidate.event.kind==='goal-ended').map(candidate=>candidate.event.goal));
      const active=new Set(observation.active);
      const lost:string[]=[];
      for(const goal of previous?.active??[]) {
        if(active.has(goal)||ended.has(goal))continue;
        const absent=observation.goals&&!Object.hasOwn(observation.goals,goal);
        if(!observation.complete||(!observation.reconcile&&absent)||(!missing.has(goal)&&uncertain.has(goal))) {
          active.add(goal);
          uncertain.add(goal);
        } else if(missing.has(goal)||(observation.reconcile&&absent)){
          if(!observation.replaced?.includes(goal))lost.push(goal);
          ended.add(goal);
        }
      }
      const holds=new Map(this.db.prepare(`SELECT h.key,h.seq,e.goal,e.kind,e.outcome,json_extract(e.body,'$.stall.case') AS stall_case,
        json_extract(e.body,'$.stall.since') AS stall_since,json_extract(e.body,'$.time') AS raised
        FROM watch_open_holds h JOIN watch_events e ON e.seq=h.seq`).all()
        .map(row=>[String(row.key),{seq:Number(row.seq),goal:row.goal as string|null,kind:row.kind,
          outcome:row.outcome as string|null,stallCase:row.stall_case,stallSince:row.stall_since,raised:Date.parse(String(row.raised))}]));
      // On a busy machine a reading can be applied after a hold that was raised while it ran. It never saw that hold, so it
      // neither closes nor forgets it (#1126).
      const raisedSince=(hold:{raised:number}|undefined)=>!!hold&&hold.raised>Date.parse(observation.time);
      for(const [key,goal] of oldEdges) {
        if(!observation.complete||raisedSince(holds.get(key))||goal&&!missing.has(goal)&&(uncertain.has(goal)||uncertainOutcome(goal,holds.get(key)?.outcome)))
          edges.set(key,goal);
      }
      const uncertainStalls=new Set(observation.uncertainStalls);
      const currentStalls=observation.complete&&(!previous?.stallsAt||Date.parse(observation.time)>=Date.parse(previous.stallsAt));
      const passing:Record<string,string>=observation.complete?{}:{...previous?.passing};
      const open=new Set<string>();
      // Check the stored result before redacting a replacement. Redaction reads the intake
      // credentials, so doing it for every retained ending made each tick quadratic.
      // Every retained ending is looked up, so the reported ones, which are few, are read at once.
      type Prior={key:string;seq:number|null;state:string|null};
      const seen=new Map((observation.candidates.some(({stable,legacyKeys})=>stable||legacyKeys)?
        this.db.prepare(`SELECT s.key,s.seq,CASE e.kind WHEN 'goal-ended' THEN json_extract(e.body,'$.state') END AS state
          FROM watch_seen s LEFT JOIN watch_events e ON e.seq=s.seq`).all() as Prior[]:[]).map(row=>[row.key,row]));
      const firstOf=(keys:string[])=>keys.reduce<Prior|undefined>((first,key)=>{
        const row=seen.get(key);
        return row?.seq!=null&&!(first&&first.seq!<=row.seq)?row:first;
      },undefined);
      const mark=this.db.prepare('INSERT OR REPLACE INTO watch_seen(key,seq) VALUES (?,?)');
      const setSeen=(row:Prior)=>{mark.run(row.key,row.seq);seen.set(row.key,row);};
      for(let candidate of observation.candidates) {
        if(candidate.event.kind==='stalled'&&!currentStalls)continue;
        if(candidate.passing){
          const {reason}=candidate.event,since=passing[reason]=previous?.passing?.[reason]??observation.time;
          if(!oldEdges.has(candidate.key)&&Date.parse(observation.time)-Date.parse(since)<passingWarningMs)continue;
          candidate={...candidate,event:{...candidate.event,since}};
        }
        const hold=ownerNotice(candidate.event.kind);
        if(hold&&open.has(candidate.key))continue;
        const goal=candidate.event.goal;
        const previousHold=holds.get(candidate.key);
        const stall=candidate.event.stall;
        if(candidate.event.kind==='stalled'&&stall?.case==='activity'&&previousHold&&
          typeof previousHold.stallSince==='string'&&Date.parse(stall.since)>Date.parse(previousHold.stallSince)){
          this.superagents.settleDeadlines(previousHold.seq,Date.parse(observation.time));
          holds.delete(candidate.key);
        }
        let fresh=candidate.event.kind==='stalled'?!holds.has(candidate.key):!edges.has(candidate.key)&&!oldEdges.has(candidate.key);
        let prior=candidate.stable?seen.get(candidate.key):undefined;
        if(!prior&&candidate.legacyKeys){
          prior=firstOf(candidate.legacyKeys);
          if(prior)setSeen({...prior,key:candidate.key});
          if(candidate.legacyKeys.some(key=>oldEdges.has(key)))fresh=false;
        }
        if(candidate.stable) {
          const wasActive=goal&&previous?.active.includes(goal);
          const withinRetention=!candidate.occurredAt||candidate.occurredAt>=cutoff;
          if(prior||candidate.history&&!wasActive&&
            (!withinRetention||(candidate.occurredAt?candidate.occurredAt<baseline:!previous?.sampled)))fresh=false;
          // A continuously reported event stays deduplicated after its consumed row is removed.
          if(!candidate.history||withinRetention||(goal&&active.has(goal)))edges.set(candidate.key,goal);
        } else edges.set(candidate.key,goal);
        // A delivered ending already reported is not reported again when its identity or retained row is gone, as after an
        // activation. Only a real change of the goal's final state, such as Stopped to Delivered, emits again.
        if(fresh&&candidate.event.kind==='goal-ended'&&goal&&candidate.event.state&&this.endedState(goal)===candidate.event.state)fresh=false;
        if(hold)open.add(candidate.key);
        if(fresh||hold&&!holds.has(candidate.key)) {
          const seq=this.emit(candidate,observation.time,!fresh);
          if(fresh&&candidate.event.kind==='goal-ended'&&goal&&candidate.event.state)this.setMeta(endedPrefix+goal,candidate.event.state);
          if(candidate.stable)setSeen({key:candidate.key,seq,state:candidate.event.state??null});
          if(hold)this.db.prepare('INSERT OR REPLACE INTO watch_open_holds VALUES (?,?)').run(candidate.key,seq);
        }else if(hold&&candidate.holdType)this.db.prepare(`UPDATE watch_events SET hold_type=?,outcome=?,hold=coalesce(hold,?)
          WHERE seq=(SELECT seq FROM watch_open_holds WHERE key=?) AND hold_type IS NULL`)
          .run(candidate.holdType,candidate.outcome??null,candidate.hold??null,candidate.key);
        else if(candidate.event.kind==='goal-ended'&&candidate.event.state&&prior?.seq!=null&&prior.state!==candidate.event.state){
          const {state,reason}=candidate.event;
          this.db.prepare(`UPDATE watch_events SET body=json_set(body,'$.state',?,'$.reason',?)
            WHERE seq=? AND kind='goal-ended' AND json_extract(body,'$.state') IS NOT ?`)
            .run(state,this.output.text(reason),prior.seq,state);
          if(goal)this.setMeta(endedPrefix+goal,state);
        }
      }
      for(const [key,hold] of holds) {
        if(raisedSince(hold))continue;
        const {seq,goal,kind,outcome,stallCase}=hold;
        const sampled=goal?observation.stallGoals?.[goal]:undefined;
        const terminalStall=kind==='stalled'&&goal&&ended.has(goal);
        const resolved=kind==='stalled'?currentStalls&&goal&&(terminalStall||sampled&&!sampled.partial&&!uncertainStalls.has(key)&&
          !(stallCase==='stranded'?sampled.strandedUnknown:outcome&&sampled.unavailableOutcomes?.includes(outcome))):
          !goal||ended.has(goal)||missing.has(goal)||!uncertain.has(goal)&&!uncertainOutcome(goal,outcome);
        if(observation.complete&&!open.has(key)&&resolved){
          if(terminalStall)this.db.prepare('UPDATE watch_events SET owner_escalation=NULL WHERE seq=?').run(seq);
          else this.superagents.settleDeadlines(seq,Date.parse(observation.time));
          this.db.prepare('DELETE FROM watch_open_holds WHERE key=?').run(key);
        }
      }
      this.superagents.reconcileClosedHolds(Date.parse(observation.time));
      for(const goal of lost) {
        const details=observation.goals?.[goal]??previous?.details?.[goal];
        this.emit({key:goal,event:{kind:'goal-ended',goal,project:details?.project??null,ticket:details?.ticket??null,
          state:'unknown',reason:'Goal ended with unknown state.'}},observation.time);
        this.setMeta(endedPrefix+goal,'unknown');
      }
      if(observation.complete&&(active.size||observation.waiting))this.closeUntrueIdle(Date.parse(observation.time));
      // A request that waits for the owner is not "no goals": its hold tells what is next.
      if(previous?.active.length&&!active.size&&!observation.waiting) {
        this.emit({key:'idle',event:{kind:'idle',project:null,goal:null,ticket:null,reason:'No active goals remain.'}},observation.time);
      }
      // The progress feed can be drained separately, but progress in the ending's snapshot precedes it.
      if(ended.size)this.db.prepare("UPDATE watch_events SET observed_through=? WHERE kind='goal-ended' AND seq>?")
        .run(this.tail(),before);
      const details=Object.fromEntries([...active].flatMap(goal=>{
        const detail=observation.goals?.[goal]??previous?.details?.[goal];
        return detail?[[goal,detail]]:[];
      }));
      const next:ObservationState={baseline,active:[...active].sort(),details,edges:[...edges],sampled:observation.complete||!!previous?.sampled,
        stallsAt:currentStalls?observation.time:previous?.stallsAt,...Object.keys(passing).length?{passing}:{}};
      const document=JSON.stringify(next);
      if(row?.document!==document)this.db.prepare('INSERT OR REPLACE INTO watch_checkpoint VALUES (1,?)').run(document);
      // The old schema retained keys without event references. Reconcile them once against a complete snapshot.
      if(observation.complete&&observation.reconcile!==false){
        this.db.prepare('DELETE FROM watch_seen WHERE seq IS NULL').run();
        if(observation.time>(this.meta(confirmedObservation)??''))this.setMeta(confirmedObservation,observation.time);
      }
      this.closeClearedWarnings(Date.parse(observation.time));
      this.prune(cutoff);
    });
  }

  /** Work runs or waits again, so an idle notice that nobody took yet is over: no chat is sent it and no page shows it as pending. */
  private closeUntrueIdle(now:number){
    const open=this.db.prepare(`SELECT e.seq FROM watch_events e LEFT JOIN watch_superagent_work w USING(seq)
      WHERE e.kind='idle' AND e.replay_only=0 AND w.handled IS NULL AND (w.claim_name IS NULL OR w.lease_until<=?)`).all(now);
    for(const {seq} of open){
      this.db.prepare('UPDATE watch_events SET replay_only=1 WHERE seq=?').run(seq!);
      this.db.prepare(`INSERT INTO watch_superagent_work(seq,handled) VALUES (?,?)
        ON CONFLICT(seq) DO UPDATE SET handled=excluded.handled,claim_name=NULL,claim_run=NULL,lease_until=NULL`).run(seq!,now);
    }
  }

  /** The keys of the warnings that the latest observation still shows, as `banner_key` stores them. */
  private shownBanners():string[]{
    const checkpoint=this.db.prepare('SELECT document FROM watch_checkpoint WHERE id=1').get();
    return checkpoint?(JSON.parse(String(checkpoint.document)) as ObservationState).edges.map(([key])=>createHash('sha256').update(key).digest('hex')):[];
  }

  /**
   * A warning that is over leaves the owner nothing to do (#1092): an escalated one closes together with its escalation, and one that
   * reaches its pick-up deadline (`id`) closes instead of escalating. One that shows again is reported again.
   */
  private closeClearedWarnings(now:number,id?:string):boolean{
    const open=this.db.prepare(`SELECT e.seq,e.id,e.banner_key FROM watch_events e JOIN watch_superagent_work w USING(seq)
      WHERE e.kind='banner' AND e.banner_key IS NOT NULL AND w.handled IS NULL AND ${id===undefined?'w.escalated IS NOT NULL':'e.id=?'}`)
      .all(...id===undefined?[]:[id]);
    if(!open.length)return false;
    const shown=new Set(this.shownBanners()),cleared=open.filter(row=>!shown.has(String(row.banner_key)));
    for(const {seq,id} of cleared){
      this.db.prepare('UPDATE watch_superagent_work SET handled=?,claim_name=NULL,claim_run=NULL,lease_until=NULL WHERE seq=?').run(now,seq!);
      this.db.prepare('DELETE FROM watch_seen WHERE seq=?').run(seq!);
      closeHandledWatchWarning(this.db,String(id),now,true);
    }
    return cleared.length>0;
  }

  private closeRecoveredWorkerBanners(event:WatchEvent,now:number){
    if(event.kind!=='banner'||!workerBannerReasons.has(event.reason))return false;
    try {
      const store=new FactoryStore(join(this.state,'factory.sqlite'),{readOnly:true});
      try {if(!store.runnerIsAlive())return false;}
      finally {store.close();}
    } catch {return false;}
    this.closeWorkerBanners(now);
    return true;
  }

  private closeWorkerBanners(now:number){
    const closed=this.db.prepare(`WITH worker_banners AS (
      SELECT id FROM watch_events WHERE kind='banner' AND json_extract(body,'$.reason') IN (SELECT value FROM json_each(?))
    )
    UPDATE watch_events SET replay_only=1 WHERE replay_only=0 AND
      CASE kind WHEN 'banner' THEN id WHEN 'escalation' THEN json_extract(body,'$.relatedEvent') END
      IN (SELECT id FROM worker_banners) RETURNING seq`).all(JSON.stringify([...workerBannerReasons]));
    const handled=this.db.prepare(`INSERT INTO watch_superagent_work(seq,handled) VALUES (?,?)
      ON CONFLICT(seq) DO UPDATE SET handled=coalesce(handled,excluded.handled),claim_name=NULL,claim_run=NULL,lease_until=NULL`);
    for(const {seq} of closed)handled.run(Number(seq),now);
  }

  openStalls():{event:WatchEvent;outcome?:string}[] {
    return this.db.prepare(`SELECT e.body,e.outcome FROM watch_open_holds h JOIN watch_events e ON e.seq=h.seq
      WHERE e.kind='stalled' AND e.acknowledged=0 ORDER BY e.seq`).all().map(row=>({event:JSON.parse(String(row.body)),
        ...(typeof row.outcome==='string'?{outcome:row.outcome}:{})}));
  }

  register(input:WatchRegistration,implicit=false) {
    const item=registration(input);
    if(item.wake.method!=='wait') {
      const refusal=checkHookSecurity(this.state)??this.queueBindingError();
      if(refusal)throw Error(refusal);
    }
    return this.transaction(()=>this.registerRow(item,implicit,new Date().toISOString()));
  }

  installSuperagent(input:SuperagentInstall&Pick<WatchRegistration,'project'|'goal'|'events'>,now=Date.now(),adopt=false){
    if(['owner','system'].includes(input.name.toLowerCase()))throw Error('Choose a superagent name other than owner or system.');
    return this.transaction(()=>{
      const adopted=adopt&&!!this.row(input.name);
      if(!adopted){
        const item=registration({...input,events:input.events??watchKinds.filter(kind=>kind!=='progress')});
        if(input.launcher)item.wake={method:'superagent'};
        this.registerRow(item,false,new Date(now).toISOString());
      }
      return this.superagents.install(input,now,adopted);
    });
  }

  /**
   * The owner installed the superagent again with a launcher (#1090): its registration, which may have waited for a listener so far, is woken
   * with it from now on. A registration that starts the owner's own command keeps it. Returns the reason of a pause that ended.
   */
  changeSuperagentLauncher(name:string,launcher:SuperagentLauncher,limits?:Partial<WakeLimits>,now=Date.now()){
    return this.transaction(()=>{
      const row=this.row(name)!,current=JSON.parse(row.document) as Registration;
      if(current.wake.method==='command')
        throw Error(`${name} already starts the owner's own command for every event and keeps it. To wake it with a launcher instead, remove the superagent with `+
          `crucible superagent remove ${name} and install it again with --launcher.`);
      if(current.wake.method!=='superagent')this.db.prepare('UPDATE watch_registrations SET document=? WHERE name=?')
        .run(JSON.stringify({...current,wake:{method:'superagent'}}),name);
      return this.superagents.setLauncher(name,launcher,limits,now);
    });
  }

  /**
   * Changes where an installed identity listens, in place: its token, grants, connected chat, cursor and history stay.
   * `null` clears the project or goal. Start grants must fit the new scope; owner authority is separate from it (public #84).
   */
  changeSuperagentScope(name:string,change:{project?:string|null;goal?:string|null;events?:WatchKind[]},now=Date.now()){
    return this.transaction(()=>{
      const row=this.row(name);
      if(!row||!this.superagents.isSuperagent(name))
        throw Error(`No superagent is installed with the name ${name}. Run crucible superagent list for the installed names.`);
      const current=JSON.parse(row.document) as Registration;
      const next=registration({name,project:change.project===undefined?current.project:change.project??undefined,
        goal:change.goal===undefined?current.goal:change.goal??undefined,events:change.events??current.events,wake:current.wake as WatchWake});
      const identity=this.superagents.get(name,now);
      // A start grant admits goals the identity then follows, so it stays inside the scope; owner authority is separate from listening (public #84).
      const outside=(identity.startGrants??[]).map(grant=>grant.project).filter(project=>next.goal||next.project&&project!==next.project);
      if(outside.length)
        throw Error(`A start grant outside the new scope remains: ${[...new Set(outside)].join(', ')}. `+
          `Revoke it first with crucible superagent permissions ${name} --revoke start --project <id>.`);
      const document=JSON.stringify(next);
      if(document===row.document)return next;
      this.db.prepare('UPDATE watch_registrations SET document=? WHERE name=?').run(document,name);
      // Unhandled events outside the new scope leave the identity: its queued and offered copies and its claims, so another identity can answer them.
      const bindings={$name:name,$events:JSON.stringify(next.events),$project:next.project??null,$goal:next.goal??null};
      // A NULL recipient makes the scope test NULL rather than false for an event outside it.
      const inScope=eventScope('$name','$events','$project','$goal'),outsideOf=(scope:string)=>`NOT coalesce(${scope},0)`;
      const leaving=this.db.prepare(`SELECT e.seq FROM watch_events e WHERE ${outsideOf(inScope)} AND (
          EXISTS (SELECT 1 FROM watch_pending_holds p WHERE p.name=$name AND p.seq=e.seq)
          OR EXISTS (SELECT 1 FROM watch_superagent_deliveries d LEFT JOIN watch_superagent_work w USING(seq)
            WHERE d.name=$name AND d.seq=e.seq AND w.handled IS NULL)
          OR EXISTS (SELECT 1 FROM watch_superagent_work w WHERE w.seq=e.seq AND w.claim_name=$name))`).all(bindings).map(row=>Number(row.seq));
      this.superagents.leaveEvents(name,leaving,now);
      // Open holds the change brings into scope are offered now, also those the identity read past while they were outside it.
      const widened=this.db.prepare(`INSERT OR IGNORE INTO watch_pending_holds(name,seq)
        SELECT $name,e.seq FROM watch_open_holds h JOIN watch_events e ON h.seq=e.seq
        WHERE ${inScope} AND ${outsideOf(eventScope('$name','$oldEvents','$oldProject','$oldGoal'))} AND ${openSuperagentEvent}
          AND NOT EXISTS (SELECT 1 FROM watch_acknowledged a WHERE a.name=$name AND a.seq=e.seq) RETURNING seq`)
        .all({...bindings,$oldEvents:JSON.stringify(current.events),$oldProject:current.project??null,$oldGoal:current.goal??null}).map(row=>Number(row.seq));
      this.superagents.offerHolds(name,widened,now);
      const scope=(item:Registration)=>`project ${item.project??'all'}, goal ${item.goal??'any'}, events ${item.events.join(',')}`;
      this.superagents.append({superagent:'owner',action:'change scope',reason:name,decision:`${scope(current)} -> ${scope(next)}`,result:'ok'},now);
      return next;
    });
  }

  /** What removing a project takes from the watcher queue (read-only). */
  projectFootprint(project:string,goals:string[]){return watchFootprint(this.db,project,goals);}

  /**
   * Removes the watcher's records of a project in one transaction and records the removal in the superagent action log, which
   * keeps the entry. `actor` is the identity that ran it with delegated owner authority, else the owner.
   */
  removeProjectData(project:string,goals:string[],audit:{actor:string;reason:string;decision:string;authority?:'owner'},now=Date.now()){
    return this.transaction(()=>{
      const result=removeWatchProject(this.db,project,goals);
      for(const identity of result.grants)
        this.superagents.append({superagent:'owner',action:'revoke owner',reason:`${identity} · ${project}`,decision:'Project removed',result:'ok'},now);
      for(const identity of result.keptIdentities)
        this.superagents.append({superagent:'owner',action:'scope ended',reason:`${identity} · ${project}`,
          decision:'Project removed; the identity is kept with no projects until it is scoped again',result:'ok'},now);
      this.superagents.append({superagent:audit.actor,action:'project remove',reason:audit.reason,decision:audit.decision,result:'ok',
        ...audit.authority?{authority:audit.authority}:{}},now);
      return result;
    });
  }

  removeSuperagent(name:string){
    return this.transaction(()=>{
      const credential=this.superagents.credential(name);
      this.superagents.removing(name);
      if(credential.adopted_pause==null)this.db.prepare('DELETE FROM watch_registrations WHERE name=?').run(name);
      else{
        this.db.prepare('DELETE FROM watch_superagent_waking WHERE name=?').run(name);
        this.db.prepare('DELETE FROM watch_superagents WHERE name=?').run(name);
        // The restored pause predates the identity, so it reads as the owner's (#691).
        this.db.prepare('UPDATE watch_listeners SET paused=?,paused_by=NULL,paused_at=NULL WHERE name=?').run(credential.adopted_pause,name);
      }
      return credential;
    });
  }

  private registerRow(item:Registration,implicit:boolean,created:string){
      const tail=this.tail();
      const token=randomUUID();
      const changes=this.db.prepare(`INSERT OR IGNORE INTO watch_registrations
        (name,token,document,created,cursor,progress_cursor,history_through) VALUES (?,?,?,?,?,?,?)`)
        .run(item.name,token,JSON.stringify(item),created,tail,tail,tail).changes;
      if(!changes&&!implicit)throw Error('A watcher named '+item.name+' is already registered.'+
        (this.superagents.isSuperagent(item.name)?` It belongs to a superagent identity: change its scope with crucible superagent scope ${item.name} [--project <id>] [--goal <id>] [--events <a,b>].`:''));
      if(changes&&item.wake.method!=='wait')this.clearHookWarning();
      if(changes&&item.events.some(ownerNotice))this.db.prepare(`
        INSERT INTO watch_pending_holds(name,seq)
        SELECT ?,e.seq FROM watch_open_holds h JOIN watch_events e ON h.seq=e.seq
        WHERE (? IS NULL OR e.project=?) AND (? IS NULL OR e.goal=?)
          AND ${matchesWatchKind('e.kind','SELECT value FROM json_each(?)')}`)
        .run(item.name,item.project??null,item.project??null,item.goal??null,item.goal??null,JSON.stringify(item.events));
      return changes?token:this.row(item.name)!.token;
  }

  list() {
    return this.db.prepare('SELECT document FROM watch_registrations ORDER BY name').all().map(row=>{
      const {wake,...item}=JSON.parse(String(row.document)) as Registration;
      return {...item,method:wake.method};
    });
  }

  unregister(name:string) {
    return this.transaction(()=>{
      if(this.superagents.isSuperagent(name))throw Error('Use crucible superagent remove to remove the identity, or crucible superagent scope to change where it listens.');
      return !!this.db.prepare('DELETE FROM watch_registrations WHERE name=?').run(name).changes;
    });
  }

  private tail() {return Number(this.meta('tail'));}

  ownerWakeTarget(id:string):{hold:number|null;event:string|null} {
    if(this.db.prepare(`SELECT 1 FROM watch_events e JOIN watch_superagent_work w USING(seq)
      WHERE e.id=? AND e.replay_only=1 AND w.warning_handled_at IS NOT NULL`).get(id))return {hold:0,event:id};
    const row=this.db.prepare(`SELECT ${phoneHold} AS hold, ${holdWake} AS event FROM watch_events e ${eventSource}
      WHERE e.id=?`).get(id) as {hold:number|null;event:string|null}|undefined;
    return row??{hold:this.meta(resolvedWakePrefix+id)===undefined?null:0,event:id};
  }

  requestOwnerWake(id:string,now:number){
    this.change(()=>{
      const source=this.db.prepare(`SELECT hold.seq,hold.body FROM watch_events e ${eventSource}
        JOIN watch_events hold ON hold.seq=h.seq WHERE e.id=?`).get(id);
      if(!source)return;
      const seq=Number(source.seq);
      this.superagents.settleDeadlines(seq,now);
      if(this.ownerWakeTarget(id).event===null)this.superagents.escalateOwner(seq,JSON.parse(String(source.body)),now);
    });
  }

  /** Read the phone feed and the current status of hold-related wakes, including queued ones. */
  wakeEventsAfter(cursor:number,queuedHolds?:number[]){
    const tail=this.tail(),after=cursor>tail?0:cursor;
    // A passing warning is older than its event, so its push waits only for the rest of the two minutes.
    const rows=this.db.prepare(`SELECT e.seq,e.id,e.kind,coalesce(json_extract(e.body,'$.since'),json_extract(e.body,'$.time')) AS time,
        json_extract(e.body,'$.reason') AS reason,${phoneHold} AS hold,coalesce(e.goal,source.goal) AS goal,
        coalesce(json_extract(e.body,'$.ticket'),json_extract(source.body,'$.ticket')) AS ticket,
        json_extract(e.body,'$.state') AS state,
        e.kind='escalation' AND json_extract(e.body,'$.relatedEvent') IS NULL AS standalone,
        e.id IS (${holdWake}) AS ownerWake
      FROM watch_events e ${eventSource}
      WHERE e.seq<=$tail AND e.replay_only=0 AND e.kind IN (SELECT value FROM json_each($kinds))
        AND ${queuedHolds?'e.seq>$after':`(e.seq>$after OR e.kind IN ${ownerNoticeKinds} OR e.kind='escalation')`}
      ORDER BY e.seq`).all({$after:after,$tail:tail,$kinds:JSON.stringify(wakeKinds)}) as
        {seq:number;id:string;kind:WakeKind;time:string;reason:string;hold:number|null;standalone:number;ownerWake:number;
          goal:string|null;ticket:string|null;state:string|null}[];
    const live=queuedHolds?this.db.prepare(`SELECT e.seq FROM watch_events e
      WHERE e.seq IN (SELECT value FROM json_each(?))
      AND (EXISTS (SELECT 1 FROM watch_open_holds h WHERE h.seq=e.seq)
        OR e.owner_escalation!=e.id AND EXISTS (SELECT 1 FROM watch_events wake WHERE wake.id=e.owner_escalation AND wake.replay_only=0))`)
      .all(JSON.stringify(queuedHolds)).map(row=>Number(row.seq)):[];
    const closedWarnings=this.db.prepare(`SELECT e.id FROM watch_events e JOIN watch_superagent_work w USING(seq)
      WHERE e.replay_only=1 AND (w.warning_handled_at IS NOT NULL OR e.kind='idle')`).all().map(row=>String(row.id));
    // Warnings the latest observation still shows: a phone push for a warning waits a while and is dropped if the warning clears first (#952).
    const showingWarnings=this.db.prepare(`SELECT id FROM watch_events WHERE kind='banner' AND replay_only=0
      AND banner_key IN (SELECT value FROM json_each(?))`).all(JSON.stringify(this.shownBanners())).map(row=>String(row.id));
    return {cursor:tail,events:rows.filter(event=>event.seq>after),holds:rows.filter(event=>event.hold!==null),live,closedWarnings,showingWarnings};
  }

  private prune(cutoff:string) {
    const consumed=this.db.prepare(`
      SELECT e.seq FROM watch_events e
      WHERE (e.seq<=? OR json_extract(e.body,'$.time')<?)
        AND NOT EXISTS (SELECT 1 FROM watch_open_holds WHERE seq=e.seq)
        AND NOT EXISTS (SELECT 1 FROM watch_pending_holds WHERE seq=e.seq)
        AND NOT EXISTS (SELECT 1 FROM watch_reads WHERE seq=e.seq)
        AND NOT EXISTS (SELECT 1 FROM watch_superagent_runs WHERE event=e.id AND finished IS NULL)
        AND NOT EXISTS (SELECT 1 FROM watch_superagent_work w JOIN watch_superagent_deliveries d USING(seq)
          WHERE w.seq=e.seq AND w.handled IS NULL)
        AND NOT (${unreadWatchEvent})
        AND (e.kind!='goal-ended' OR NOT EXISTS (
          SELECT 1 FROM watch_events progress WHERE progress.kind='progress' AND progress.goal=e.goal AND progress.project IS e.project
        ))
        AND NOT EXISTS (SELECT 1 FROM watch_superagent_chats c JOIN watch_registrations r USING(name) WHERE ${pendingChat(true)})
        AND NOT (${openDashboardEscalation})
        AND NOT EXISTS (SELECT 1 FROM watch_superagent_work w WHERE w.seq=e.seq AND w.warning_handled_at>=?)
        AND (e.kind!='banner' OR NOT EXISTS (
          SELECT 1 FROM watch_checkpoint c,json_each(c.document,'$.edges') edge
          WHERE c.id=1 AND json_extract(edge.value,'$[0]')=json_extract(e.body,'$.warningKey')
        ))
        AND NOT EXISTS (
          SELECT 1 FROM watch_events source WHERE e.kind='escalation' AND e.replay_only=0
            AND source.id=json_extract(e.body,'$.relatedEvent') AND (
              EXISTS (SELECT 1 FROM watch_open_holds h WHERE h.seq=source.seq)
              OR EXISTS (SELECT 1 FROM watch_superagent_work w WHERE w.seq=source.seq AND w.handled IS NULL)
            )
        )
        AND NOT EXISTS (
          SELECT 1 FROM watch_events escalation WHERE escalation.kind='escalation'
            AND json_extract(escalation.body,'$.relatedEvent')=e.id AND escalation.seq>e.seq
        )
      ORDER BY e.seq LIMIT 128`).all(this.tail()-retentionCount,cutoff,Date.parse(cutoff));
    if(!consumed.length)return;
    const seqs=JSON.stringify(consumed.map(row=>row.seq));
    // Keep hold identity after pruning so a direct escalation cannot revive a resolved wake.
    this.db.prepare(`INSERT OR IGNORE INTO watch_meta(key,value)
      SELECT ?||e.id,'1' FROM watch_events e ${eventSource}
      WHERE e.seq IN (SELECT value FROM json_each(?)) AND ${eventHold}=0`).run(resolvedWakePrefix,seqs);
    this.db.prepare('DELETE FROM watch_acknowledged WHERE seq IN (SELECT value FROM json_each(?))').run(seqs);
    this.db.prepare('DELETE FROM watch_events WHERE seq IN (SELECT value FROM json_each(?))').run(seqs);
  }

  private row(name:string) {
    return this.db.prepare('SELECT * FROM watch_registrations WHERE name=?').get(name) as RegistrationRow|undefined;
  }

  private next(row:RegistrationRow,item:Registration,progress=false,advance=true):QueuedEvent|undefined {
    const eligible=this.superagents.isSuperagent(item.name)?readableSuperagentEvent:'1';
    let priority:QueuedEvent|undefined;
    if(!progress) {
      const replay=this.db.prepare(`SELECT e.seq,e.body FROM watch_superagent_deliveries d JOIN watch_superagent_work w USING(seq)
        JOIN watch_events e USING(seq) WHERE d.name=$name AND d.seq<=$cursor AND d.replay=1 AND w.handled IS NULL
        AND w.claim_name IS NULL AND NOT EXISTS (SELECT 1 FROM watch_acknowledged a WHERE a.name=d.name AND a.seq=e.seq)
        AND ${eligible} ORDER BY seq LIMIT 1`).get({$name:item.name,$cursor:row.cursor}) as QueuedEvent|undefined;
      const hold=this.db.prepare(`SELECT e.seq,e.body FROM watch_pending_holds h JOIN watch_events e ON h.seq=e.seq
        WHERE h.name=$name AND ${eligible} ORDER BY e.seq LIMIT 1`).get({$name:item.name}) as QueuedEvent|undefined;
      if(item.wake.method!=='superagent'&&(replay||hold))return replay??hold;
      priority=replay&&(!hold||replay.seq<hold.seq)?replay:hold;
    }
    const cursor=progress?row.progress_cursor:row.cursor;
    const tail=this.tail();
    if(cursor===tail)return priority;
    const event=this.db.prepare(`SELECT e.seq,e.body FROM watch_events e WHERE ${unreadEvent}
      AND (e.kind='progress')=$progress AND ${eligible} ORDER BY e.seq LIMIT 1`)
      .get({...watchScopeBindings(item,cursor),$progress:Number(progress)}) as QueuedEvent|undefined;
    if(priority&&(!event||priority.seq<=event.seq))return priority;
    if(!event&&advance)this.advanceCursor(item.name,tail,progress);
    return event;
  }

  private selectRead(row:RegistrationRow,item:Registration,progress:boolean) {
    const eligible=this.superagents.isSuperagent(item.name)?readableSuperagentEvent:'1';
    const cursor=progress?row.progress_cursor:row.cursor;
    const pending="SELECT seq FROM watch_pending_holds WHERE name=$name";
    const replay=`SELECT d.seq FROM watch_superagent_deliveries d JOIN watch_superagent_work w USING(seq)
      WHERE d.name=$name AND d.replay=1 AND w.handled IS NULL AND w.claim_name IS NULL
      AND NOT EXISTS (SELECT 1 FROM watch_acknowledged WHERE name=$name AND seq=d.seq)`;
    const feed=`SELECT e.seq,e.body,e.kind,json_extract(e.body,'$.reason') AS reason,
        ${eventHold} AS hold,1 AS weight,
        EXISTS (SELECT 1 FROM watch_acknowledged WHERE name=$name
          AND seq=CASE WHEN e.kind IN ${ownerNoticeKinds} THEN e.seq ELSE source.seq END) AS acknowledged
      FROM watch_events e ${eventSource}
      WHERE (e.kind='progress')=$progress AND ${eligible} AND ${progress?'e.seq>$cursor':`
        e.seq>=min($cursor+1,coalesce((SELECT min(seq) FROM (${pending} UNION ALL ${replay})), $cursor+1))`}
      AND ((${unreadEvent}) ${progress?'':`OR e.seq IN (${pending} UNION ALL ${replay})`})`;
    return selectWatchItem(this.db,{feed,bindings:{...watchScopeBindings(item,cursor),$progress:Number(progress)},
      open:progress?undefined:openEvents,collapse:!progress});
  }

  private markInactiveHold(name:string,event:WatchEvent) {
    const status=this.db.prepare(`SELECT ${eventHold} AS hold,
      EXISTS (SELECT 1 FROM watch_acknowledged WHERE name=? AND seq=source.seq) AS acknowledged
      FROM watch_events e ${eventSource} WHERE e.id=?`).get(name,event.id);
    if(status?.hold===0)event.reason='Hold already resolved. '+event.reason;
    else if(status?.acknowledged)event.reason='Hold already acknowledged. '+event.reason;
  }

  private claimRead(name:string,progress:boolean,token?:string,run?:string):ReadClaim|'leased'|undefined {
    return this.change(()=>{
      const row=this.row(name);
      if(!row)throw Error('No watcher is registered as '+name+'.');
      if(token&&row.token!==token)throw Error('The watcher registration changed while waiting.');
      if(this.superagents.paused(name))return;
      const item=JSON.parse(row.document) as Registration;
      if(!progress&&item.wake.method==='webhook')throw Error('Webhook delivery was removed in Crucible 1.5.1. Remove this watcher with crucible watch unregister --name '+name+'.');
      if(!progress&&item.wake.method!=='wait'&&item.wake.method!=='superagent')throw Error('This watcher uses '+item.wake.method+' delivery.');
      const now=Date.now();
      const reading=this.db.prepare('SELECT lease_until FROM watch_reads WHERE name=? AND progress=?').get(name,Number(progress));
      if(Number(reading?.lease_until??0)>now)return 'leased';
      const next=this.selectRead(row,item,progress);
      if(!next) {
        if(reading)this.db.prepare('DELETE FROM watch_reads WHERE name=? AND progress=?').run(name,Number(progress));
        const tail=this.tail();
        if((progress?row.progress_cursor:row.cursor)<tail)this.advanceCursor(name,tail,progress);
        return;
      }
      const event=JSON.parse(this.output.text(next.body)) as WatchEvent;
      if(!progress)this.superagents.settleEventDeadlines(event.id,now);
      if(next.type==='resolved-hold')event.reason='Hold already resolved. '+event.reason;
      else if(next.acknowledged)event.reason='Hold already acknowledged. '+event.reason;
      if(next.type==='collapsed-run')event.collapsed=next.count;
      this.superagents.markStaleGoalEvent(event,name);
      const lease=randomUUID();
      this.db.prepare(`INSERT OR REPLACE INTO watch_reads(name,progress,seq,lease,lease_until) VALUES (?,?,?,?,?)`)
        .run(name,Number(progress),next.seq,lease,now+readLeaseMs);
      return {name,progress,first:next.first,seq:next.seq,lease,event,run,priority:next.type==='open-hold'&&!next.acknowledged};
    });
  }

  private consume(claim:ReadClaim,write?:Writer) {
    const {name,progress,lease,event}=claim;
    try {write?.(event);}
    catch(error) {
      try {this.db.prepare('UPDATE watch_reads SET lease_until=0 WHERE name=? AND progress=? AND lease=?')
        .run(name,Number(progress),lease);}catch(cause){if(!watchBusy(cause))throw cause;}
      throw error;
    }
    this.change(()=>{
      if(!this.db.prepare('DELETE FROM watch_reads WHERE name=? AND progress=? AND lease=?').run(name,Number(progress),lease).changes)return;
      this.recordRead(claim);
    });
    return event;
  }

  private recordRead({name,first,seq,progress,priority,run,event}:ReadClaim) {
    const now=Date.now();
    if(!progress)this.superagents.settleEventDeadlines(event.id,now);
    this.advance(name,seq,{progress,priority,first});
    if(event.kind==='escalation')closeHandledWatchWarning(this.db,event.id,now);
    if(event.kind==='idle'&&first<seq)this.db.prepare(`UPDATE watch_superagent_deliveries SET replay=0 WHERE name=? AND replay=1 AND seq IN (
      SELECT e.seq FROM watch_events e JOIN watch_superagent_work w USING(seq)
      WHERE e.seq>=? AND e.seq<? AND e.kind=? AND json_extract(e.body,'$.reason')=?
        AND w.handled IS NULL AND w.claim_name IS NULL
    )`).run(name,first,seq,event.kind,event.reason);
    if(!progress&&!this.superagents.offered(name,seq,run,now))this.superagents.wake(name,event.id,now,'delivered');
    this.audit('delivered',{name,id:event.id,method:progress?'progress':'wait'});
  }

  private consumeBannerCopies(name:string,first:number,seq:number) {
    const copies=this.db.prepare(`WITH pending AS NOT MATERIALIZED (
      SELECT e.* FROM watch_events e JOIN watch_registrations r ON r.name=$name LEFT JOIN watch_superagents a USING(name)
      WHERE e.kind='banner' AND ${unreadBanner}
    ) SELECT json_group_array(e.seq) AS seqs FROM pending e WHERE e.seq!=$seq AND EXISTS (
        SELECT 1 FROM pending shown JOIN watch_events representative ON representative.seq=$seq
        WHERE shown.seq BETWEEN $first AND $seq
          AND json_extract(shown.body,'$.reason')=json_extract(representative.body,'$.reason')
          AND shown.project IS e.project AND shown.goal IS e.goal AND shown.recipient IS e.recipient
          AND (shown.banner_key=e.banner_key OR (shown.banner_key IS NULL OR e.banner_key IS NULL)
            AND json_extract(shown.body,'$.reason')=json_extract(e.body,'$.reason'))
    )`).get({$name:name,$first:first,$seq:seq})!.seqs!;
    this.db.prepare(`INSERT OR IGNORE INTO watch_priority_reads(name,seq)
      SELECT ?,value FROM json_each(?)`).run(name,copies);
    this.db.prepare(`DELETE FROM watch_superagent_deliveries WHERE name=? AND offered_run IS NULL
      AND seq>(SELECT cursor FROM watch_registrations WHERE name=?)
      AND seq IN (SELECT value FROM json_each(?))`).run(name,name,copies);
    this.db.prepare(`UPDATE watch_superagent_deliveries SET replay=0,offered_run=NULL
      WHERE name=? AND seq IN (SELECT value FROM json_each(?))`).run(name,copies);
  }

  private advance(name:string,seq:number,{progress=false,priority=false,first=seq,delivered=true}:
    {progress?:boolean;priority?:boolean;first?:number;delivered?:boolean}={}) {
    if(!progress&&delivered){
      const kind=this.db.prepare('SELECT kind FROM watch_events WHERE seq=?').get(seq)?.kind;
      if(kind==='banner')this.consumeBannerCopies(name,first,seq);
      if(kind==='goal-ended')this.recordGoalEndingRead(name,seq);
    }
    if(priority){
      // Keep the FIFO cursor behind unread events when a hold passes them.
      this.db.prepare(`INSERT OR IGNORE INTO watch_priority_reads SELECT name,? FROM watch_registrations
        WHERE name=? AND cursor<?`).run(seq,name,seq);
    }else this.advanceCursor(name,seq,progress);
    if(!progress){
      this.db.prepare('DELETE FROM watch_pending_holds WHERE name=? AND seq=?').run(name,seq);
      this.db.prepare('UPDATE watch_superagent_deliveries SET replay=0 WHERE name=? AND seq=?').run(name,seq);
    }
  }

  private recordGoalEndingRead(name:string,seq:number) {
    this.db.prepare('INSERT OR IGNORE INTO watch_goal_ending_reads VALUES (?,?)').run(name,seq);
  }

  private advanceCursor(name:string,seq:number,progress:boolean) {
    const cursor=progress?'progress_cursor':'cursor';
    this.db.prepare(`UPDATE watch_registrations SET ${cursor}=max(${cursor},?) WHERE name=?`).run(seq,name);
    if(!progress)this.db.prepare('DELETE FROM watch_priority_reads WHERE name=? AND seq<=?').run(name,seq);
  }

  async wait(name:string,{timeoutMs=Infinity,pollMs=250,write,detectorCheck=false,actor}:
    {timeoutMs?:number;pollMs?:number;write?:Writer;detectorCheck?:boolean;actor?:SuperagentActor}={}) {
    if(actor)this.superagents.assertActor(actor);
    const token=actor?this.row(name)?.token:this.register({name},true);
    if(!token)throw Error('The watcher registration changed while waiting.');
    const deadline=performance.now()+timeoutMs;
    let heartbeatAt=0;
    for(;;) {
      let claim:ReadClaim|'leased'|undefined;
      try {
        const now=Date.now();
        if(actor&&now>=heartbeatAt){
          const superagent=this.superagents.heartbeat(actor,now);
          // A `--timeout 0` drain is not a listener: only a wait that can block counts (public #85).
          if(timeoutMs>0)this.superagents.noteListenerRead(actor.name,now);
          heartbeatAt=now+Math.min(5_000,superagent.listeningMs/2,superagent.leaseMs/2);
        }
        claim=this.claimRead(name,false,token,actor?.run);
      }catch(error){if(!watchBusy(error))throw error;}
      if(claim&&claim!=='leased'){
        const event=this.consume(claim,write);
        if(event&&actor)this.superagents.heartbeat(actor);
        return event;
      }
      if(detectorCheck&&claim!=='leased') {
        if(!this.detectorRunning())throw new WatchDetectorOffline();
      }
      const remaining=deadline-performance.now();
      if(remaining<=0)return;
      await delay(Math.min(pollMs,remaining));
    }
  }

  progress(name:string,write:Writer) {
    const claim=this.claimRead(name,true);
    return !!claim&&claim!=='leased'&&!!this.consume(claim,write);
  }

  acknowledge(name:string,id:string) {
    return this.change(()=>{
      const row=this.row(name);
      if(!row)throw Error('No watcher is registered as '+name+'.');
      const {project,goal}=JSON.parse(row.document) as Registration;
      const match=this.db.prepare(`SELECT seq,id FROM watch_events WHERE kind IN ${ownerNoticeKinds}
        AND (? IS NULL OR project=?) AND (? IS NULL OR goal=?)
        AND (id=? OR (hold=? AND (
          seq IN (SELECT seq FROM watch_open_holds) OR (replay_only=0 AND NOT EXISTS (
            SELECT 1 FROM watch_open_holds h JOIN watch_events e ON h.seq=e.seq
            WHERE e.hold=watch_events.hold AND e.goal=watch_events.goal
          ))
        ))) LIMIT 2`);
      const matches=match.all(project??null,project??null,goal??null,goal??null,id,id);
      if(matches.length>1)throw Error('That hold ID is shared by several tickets. Use its watcher event ID.');
      const event=matches[0];
      if(!event)return this.acknowledgeEscalation(name,id,project,goal);
      this.superagents.settleDeadlines(Number(event.seq),Date.now());
      const saved=this.db.prepare('INSERT OR IGNORE INTO watch_acknowledged VALUES (?,?)').run(name,Number(event.seq));
      this.db.prepare('UPDATE watch_events SET acknowledged=1 WHERE seq=?').run(Number(event.seq));
      closeHandledWatchWarning(this.db,String(event.id),Date.now(),true);
      this.db.prepare('DELETE FROM watch_pending_holds WHERE name=? AND seq=?').run(name,Number(event.seq));
      if(saved.changes)this.audit('acknowledged',{name,id:event.id});
      return true;
    });
  }

  /**
   * A registration acknowledges an escalation it received, for itself only (#46): it is not delivered to that registration or its
   * chat again. The owner's escalation and the hold it names stay open until the owner marks it handled or the hold closes.
   * It must be inside the registration's project and goal and be one the registration listens for.
   */
  private acknowledgeEscalation(name:string,id:string,project:string|undefined,goal:string|undefined){
    const escalation=this.db.prepare(`SELECT e.seq FROM watch_events e JOIN watch_registrations r ON r.name=?
      WHERE e.id=? AND e.kind='escalation' AND (e.recipient=r.name OR json_extract(e.body,'$.superagent')=r.name OR e.recipient IS NULL
        AND 'escalation' IN (SELECT value FROM json_each(r.document,'$.events'))
        AND (? IS NULL OR e.project=?) AND (? IS NULL OR e.goal=?))`).get(name,id,project??null,project??null,goal??null,goal??null);
    if(!escalation)return false;
    const seq=Number(escalation.seq);
    this.db.prepare(`INSERT OR IGNORE INTO watch_priority_reads(name,seq) SELECT name,? FROM watch_registrations
      WHERE name=? AND cursor<?`).run(seq,name,seq);
    // An escalation the chat was already sent is not filed as skipped; one it was never sent is, with the reason (public #83).
    if(this.db.prepare(`INSERT OR IGNORE INTO watch_superagent_chat_sent(name,seq)
      SELECT name,? FROM watch_superagent_chats WHERE name=?`).run(seq,name).changes)
      this.filterChatEvent(name,seq,id,'The superagent acknowledged it before the chat was sent it.',Date.now());
    this.db.prepare('DELETE FROM watch_pending_holds WHERE name=? AND seq=?').run(name,seq);
    this.superagents.settleChatReminders(name,id);
    this.audit('acknowledged',{name,id});
    return true;
  }

  isEscalation(id:string){return !!this.db.prepare("SELECT 1 FROM watch_events WHERE id=? AND kind='escalation'").get(id);}

  /** Whether an event is an escalation this identity raised for the owner (public #59). */
  isOwnEscalation(id:string,name:string){
    return !!this.db.prepare(`SELECT 1 FROM watch_events WHERE id=? AND kind='escalation' AND json_extract(body,'$.superagent')=?`).get(id,name);
  }

  claim(name:string,now:number,leaseMs:number):WatchClaim|undefined {
    return this.change(()=>{
      const row=this.row(name);
      if(!row||row.lease_until>now||this.superagents.paused(name))return;
      const item=JSON.parse(row.document) as Registration;
      if(item.wake.method!=='command')return;
      const next=this.next(row,item);
      if(!next||(row.head===next.seq&&row.retry_at>now))return;
      const attempt=row.head===next.seq?row.attempts+1:1,lease=randomUUID();
      const event=JSON.parse(this.output.text(next.body)) as WatchEvent;
      this.superagents.settleEventDeadlines(event.id,now);
      if(ownerNotice(event.kind)||event.kind==='escalation')this.markInactiveHold(name,event);
      this.superagents.markStaleGoalEvent(event,name);
      if(attempt>maxHookAttempts) {
        this.finishHook(name,next.seq,false);
        this.superagents.wake(name,event.id,now,'failed');
        this.audit('undeliverable',{name,id:event.id,method:item.wake.method,attempt:maxHookAttempts,
          failure:'Watcher hook attempt ended without confirmation.'});
        return;
      }
      this.db.prepare('UPDATE watch_registrations SET head=?,attempts=?,retry_at=0,lease=?,lease_until=? WHERE name=?').run(next.seq,attempt,lease,now+leaseMs,name);
      return {name,seq:next.seq,event,lease,wake:item.wake,attempt};
    });
  }

  hookDue(name:string,now:number) {
    const row=this.row(name);
    if(!row||row.lease_until>now||this.superagents.paused(name))return false;
    const item=JSON.parse(row.document) as Registration;
    if(item.wake.method!=='command')return false;
    const next=this.next(row,item,false,false);
    return !!next&&(row.head!==next.seq||row.retry_at<=now);
  }

  private finishHook(name:string,seq:number,delivered:boolean) {
    this.advance(name,seq,{delivered});
    this.db.prepare('UPDATE watch_registrations SET head=0,attempts=0,retry_at=0,lease=NULL,lease_until=0 WHERE name=?').run(name);
  }

  settle(claim:WatchClaim,result:WatchResult,retryAt:number) {
    this.change(()=>{
      const {stdout,stderr,...metrics}=result;
      const output=claim.wake.logOutput===true?{logOutput:true,stdout,stderr}:{};
      const details={name:claim.name,id:claim.event.id,method:claim.wake.method,attempt:claim.attempt,...metrics,...output};
      const event=result.failure?'failure':'delivered';
      if(this.row(claim.name)?.lease!==claim.lease) {
        this.audit(event,{...details,superseded:true});
        return;
      }
      const acknowledged=this.db.prepare(`SELECT 1 FROM watch_events e WHERE seq=? AND (e.replay_only=1
        OR EXISTS (SELECT 1 FROM watch_acknowledged WHERE name=? AND seq=e.seq))`).get(claim.seq,claim.name);
      const retry=!!result.failure&&!acknowledged&&claim.attempt<maxHookAttempts;
      const now=Date.now();
      this.superagents.settleEventDeadlines(claim.event.id,now);
      this.superagents.wake(claim.name,claim.event.id,now,result.failure?retry?'retrying':'failed':'delivered');
      if(!retry) {
        this.finishHook(claim.name,claim.seq,!result.failure);
      } else {
        this.db.prepare('UPDATE watch_registrations SET retry_at=?,lease=NULL,lease_until=0 WHERE name=?').run(retryAt,claim.name);
      }
      this.audit(result.failure&&!acknowledged&&!retry?'undeliverable':event,
        {...details,...(retry?{retryAt:new Date(retryAt).toISOString()}:{})});
    });
  }

  async verifySuperagentChat(actor:SuperagentActor,session:string,send:(session:string)=>Promise<string|undefined>,sessionId?:string,chatProcesses?:ChatProcesses){
    this.assertChatConnection(actor,session);
    const generation=this.chatConnection(actor.name)?.generation;
    const failure=await send(session);
    if(failure!==undefined)throw Error(`Could not connect to ${chatToolName[this.superagents.credential(actor.name).tool]} session "${session}". ${failure}`);
    const lastDelivery=Date.now(),exited=this.exitedChatProcesses(actor.name,chatProcesses);
    return this.change(()=>{
      if(generation!==this.chatConnection(actor.name)?.generation)
        throw Error('The active chat changed while verifying this connection. Retry the connection.');
      return {...this.recordChatConnection(actor,session,lastDelivery,sessionId,chatProcesses,exited),lastDelivery:new Date(lastDelivery).toISOString()};
    });
  }

  private assertChatConnection(actor:SuperagentActor,session:string){
    if(!session.trim()||session.trim()!==session||/[\x00-\x1f\x7f]/.test(session)||Buffer.byteLength(session)>256)
      throw Error('Use a chat session name of up to 256 bytes on one line.');
    this.superagents.assertActor(actor);
    this.superagents.require(actor.name,'watch','connect chat');
  }

  connectSuperagentChat(actor:SuperagentActor,session:string,lastDelivery?:number,sessionId?:string,chatProcesses?:ChatProcesses){
    const exited=this.exitedChatProcesses(actor.name,chatProcesses);
    return this.change(()=>this.recordChatConnection(actor,session,lastDelivery,sessionId,chatProcesses,exited));
  }

  reopensChats(){return reopensChats(this.db);}
  setReopensChats(value:'on'|'off',by='owner'){
    this.change(()=>{this.setMeta('reopen-chats',value);this.audit('reopen-chats',{value,by});});
  }

  /** Council is experimental: off until the owner turns it on for this installation. */
  councilOn(){return this.db.prepare("SELECT value FROM watch_meta WHERE key='council'").get()?.value==='on';}
  setCouncil(value:'on'|'off',by='owner'){
    this.change(()=>{this.setMeta('council',value);this.audit('council',{value,by});});
  }

  /** The project each superagent is scoped to, none for every project, the oldest superagent first. */
  superagentScopes():{name:string;project?:string}[]{
    return this.db.prepare(`SELECT s.name,json_extract(r.document,'$.project') AS project FROM watch_superagents s JOIN watch_registrations r USING(name)
      ORDER BY s.created,s.name`).all().map(row=>({name:String(row.name),...(row.project===null?{}:{project:String(row.project)})}));
  }

  /** Recovery must survive a new host process. Never return another chat's discussion. */
  councilDispatchers(){
    return this.db.prepare(`SELECT revision,json_extract(document,'$.dispatcher.pid') AS pid,
      json_extract(document,'$.dispatcher.identity') AS identity FROM watch_council
      WHERE json_type(document,'$.dispatcher')='object'`).all();
  }

  /** Only the connected host can advance a Council. Never hold the writer lock over guest inference. */
  council(actor:SuperagentActor,session:string,write?:{expected?:string;document?:string}){
    const read=()=>{
      const identity=this.superagents.assertActor(actor);
      const host=this.db.prepare('SELECT session_id,generation,own_process FROM watch_superagent_chats WHERE name=?').get(actor.name);
      if(identity.tool!=='claude'||!session||host?.session_id!==session)throw Error('Council requires this connected Claude Code superagent chat.');
      const row=this.db.prepare(`SELECT revision,document FROM watch_council WHERE name=? AND session_id=? AND generation=? AND host_process IS ?`)
        .get(actor.name,session,host.generation!,host.own_process??null);
      return {host,row};
    };
    if(!write){
      const {row}=read();
      return row?{revision:String(row.revision),document:String(row.document)}:undefined;
    }
    return this.transaction(()=>{
      const {row,host}=read();
      if(write.expected!==(row?String(row.revision):undefined))throw Error('Council changed. Check its status.');
      if(!write.document){
        this.db.prepare('DELETE FROM watch_council WHERE name=?').run(actor.name);
        return;
      }
      const revision=randomUUID();
      this.db.prepare('INSERT OR REPLACE INTO watch_council(name,session_id,generation,host_process,revision,document) VALUES (?,?,?,?,?,?)')
        .run(actor.name,session,host.generation!,host.own_process??null,revision,write.document);
      return {revision,document:write.document};
    });
  }

  /** Every connected chat that has a session ID. */
  connectedChats():ConnectedChat[]{
    return this.db.prepare(`SELECT c.name,s.tool,c.session_id,c.terminal,c.process,c.own_process,c.reopen FROM watch_superagent_chats c
      JOIN watch_superagents s USING(name) WHERE c.session_id IS NOT NULL ORDER BY c.name`).all().map(row=>({name:String(row.name),tool:row.tool as SuperagentTool,
      session:String(row.session_id),...(row.terminal?{terminal:String(row.terminal)}:{}),...(row.own_process?{process:String(row.own_process)}:{}),
      connectedBy:row.process?String(row.process).split(','):[],...(row.reopen?{reopen:JSON.parse(String(row.reopen)) as ReopenRecord}:{})}));
  }

  /** Another chat that connected meanwhile keeps its own record. */
  noteChatReopen(name:string,sessionId:string,record:ReopenRecord){
    this.change(()=>{this.db.prepare('UPDATE watch_superagent_chats SET reopen=? WHERE name=? AND session_id=?').run(JSON.stringify(record),name,sessionId);});
  }

  /** The CLI process a chat runs in after it was resumed. How the earlier process was started says nothing about it. */
  noteChatProcess(name:string,sessionId:string,process:string){
    this.change(()=>{this.db.prepare('UPDATE watch_superagent_chats SET own_process=?,reopen=NULL WHERE name=? AND session_id=?').run(process,name,sessionId);});
  }

  /** A chat resumed in another Herdr terminal keeps its session ID, so any command it runs updates where it is shown. */
  noteChatTerminal(name:string,sessionId:string,terminal:string){
    const moved=this.db.prepare('SELECT 1 FROM watch_superagent_chats WHERE name=? AND session_id=? AND terminal IS NOT ?').get(name,sessionId,terminal);
    if(moved)this.change(()=>{
      this.db.prepare('UPDATE watch_superagent_chats SET terminal=?,reopen=NULL WHERE name=? AND session_id=?').run(terminal,name,sessionId);
    });
  }

  /** Recorded chat processes that have exited, checked before the write so the process probes never hold the queue lock. */
  private exitedChatProcesses(name:string,chatProcesses?:ChatProcesses){
    const recorded=this.chatConnection(name)?.process?.split(',')??[];
    return new Set(chatProcesses?.live?recorded.filter(entry=>!chatProcesses.live!(entry)):[]);
  }

  /** Records the chat by name and, when known, by its stable session ID, which survives the CLI renaming the chat. */
  private recordChatConnection(actor:SuperagentActor,session:string,lastDelivery?:number,sessionId?:string,{ancestors,own,terminal}:ChatProcesses={ancestors:[]},exited=new Set<string>()){
    this.assertChatConnection(actor,session);
    const {name}=actor;
    const current=this.chatConnection(name);
    this.superagents.noteChatReturn(name,lastDelivery??Date.now());
    // A reconnect adds the new chat CLI processes and keeps every earlier one that is still alive, so connecting again
    // from a detached or stand-in process cannot drop the chat's own process (#772).
    const kept=(current?.process?.split(',')??[]).filter(entry=>!exited.has(entry));
    const chatProcess=[...new Set([...ancestors,...kept])].join(',')||null;
    const id=sessionId??null;
    const result={name,session,...(id?{sessionId:id}:{})};
    this.retargetPendingChatSends(name,session,id);
    if(current&&(id&&current.session_id?current.session_id===id:current.session===session)){
      if(lastDelivery!==undefined)this.db.prepare(`UPDATE watch_superagent_chats SET last_delivery=?,failure=NULL,
        attempts=0,retry_at=0 WHERE name=?`).run(lastDelivery,name);
      // A reconnect without an ID must not keep an earlier ID, or intake could not tell this chat apart.
      this.db.prepare('UPDATE watch_superagent_chats SET session=?,session_id=?,process=?,own_process=?,terminal=? WHERE name=?')
        // A CLI started inside the chat may reconnect it with the inherited ID; the chat's own process stays the one above it.
        .run(session,id,chatProcess,(ancestors.includes(current.own_process!)?undefined:own)??current.own_process??null,terminal??null,name);
      return result;
    }
    const registration=this.row(name)!;
    this.db.prepare(`INSERT INTO watch_superagent_chats(name,session,session_id,process,own_process,terminal,generation,cursor,progress_cursor,last_delivery,connected_through)
      VALUES (?,?,?,?,?,?,?,?,?,?,(SELECT coalesce(max(seq),0) FROM watch_events))
      ON CONFLICT(name) DO UPDATE SET session=excluded.session,session_id=excluded.session_id,process=excluded.process,own_process=excluded.own_process,terminal=excluded.terminal,generation=excluded.generation,
        last_delivery=excluded.last_delivery,failure=NULL,attempts=0,retry_at=0,reopen=NULL,connected_through=excluded.connected_through`)
      .run(name,session,id,chatProcess,own??null,terminal??null,randomUUID(),registration.cursor,registration.progress_cursor,lastDelivery??null);
    // A new chat heard of nothing yet.
    this.db.prepare('DELETE FROM watch_superagent_chat_told WHERE name=?').run(name);
    if(current)this.db.prepare('INSERT INTO watch_superagent_chat_replacements(name,session,session_id,event_id) VALUES (?,?,?,?)')
      .run(name,current.session,current.session_id,current.generation);
    return result;
  }

  /**
   * A connection that names the chat a queued notice was for retargets it. The notice only tells an earlier chat that it was
   * replaced, so it is dropped when that chat is the one now connected, whatever name it has now. Events always follow the
   * connection's current name, and a missed pick-up window restarts once the chat is reachable again.
   */
  private retargetPendingChatSends(name:string,session:string,sessionId:string|null){
    this.db.prepare('DELETE FROM watch_superagent_chat_replacements WHERE name=? AND session=?').run(name,session);
    if(sessionId)this.db.prepare('DELETE FROM watch_superagent_chat_replacements WHERE name=? AND session_id=?').run(name,sessionId);
    if(this.chatConnection(name)?.failure)this.superagents.restartPickups(name,Date.now());
  }

  requestRemoteWriter(input:RemoteWriterInput,now=Date.now()):RemoteWriterRequest {
    return this.change(()=>{
      const {ticket,attempt,project,goal,superagent,runBranch,repositoryUrl,brief}=input;
      if(input.runner!==undefined&&!remoteWriterRunners.includes(input.runner))throw Error('Unknown hosted Developer runner.');
      if(!Number.isSafeInteger(attempt)||attempt<1||[ticket,project,goal,runBranch,repositoryUrl,brief].some(value=>!value.trim()))
        throw Error('Provide the hosted Developer ticket, positive attempt, project, goal, run branch, repository URL and brief.');
      const previous=this.db.prepare('SELECT document FROM remote_writer_requests WHERE ticket=? AND attempt=?').get(ticket,attempt);
      if(previous)return JSON.parse(String(previous.document));
      const row=this.row(superagent);
      const registration=row?JSON.parse(row.document) as Registration:undefined;
      if(!registration||!this.chatConnection(superagent)||registration.project&&registration.project!==project||
        registration.goal&&registration.goal!==goal)throw Error('Select a connected superagent chat in scope for the hosted Developer request.');
      const request:RemoteWriterRequest={...input,id:randomUUID(),state:'requested',createdAt:new Date(now).toISOString()};
      this.db.prepare('INSERT INTO remote_writer_requests(id,project,ticket,attempt,document) VALUES (?,?,?,?,?)')
        .run(request.id,project,ticket,attempt,JSON.stringify(request));
      const runner=input.runner??'claude';
      const reason={claude:'Start a hosted Claude cloud session for this writer.',codex:'Start a Codex cloud task for this writer.',
        copilot:'Start a Copilot coding agent task for this writer.'}[runner];
      this.emit({key:request.id,recipient:superagent,event:{kind:'remote-writer-request',project,goal,ticket,
        reason,remoteWriter:{runBranch,repositoryUrl,brief,...(input.runner?{runner}:{}),...(input.model?{model:input.model}:{}),
          ...(input.codexEnvironment?{codexEnvironment:input.codexEnvironment}:{})}}},request.createdAt,false,request.id);
      return request;
    });
  }

  /**
   * Tells the superagent holding a start grant, once, that a delivery made the grant stale (#52). It is a standalone escalation: the
   * identity's chat receives it and the owner sees it on the dashboard and, with notifications on, on their phone. The holder did not
   * raise it, so it carries `grantHolder` and no `superagent`: the chat is told what changed and that only the owner re-approves it.
   */
  noticeStaleStartGrant(input:{id:string;superagent:string;project:string;goal:string;reason:string;checksHash?:string},now=Date.now()):boolean{
    return this.change(()=>{
      const {id,superagent,project,goal,reason,checksHash}=input;
      if(this.db.prepare('SELECT 1 FROM watch_events WHERE id=?').get(id))return false;
      this.emit({key:id,recipient:superagent,event:{kind:'escalation',project,goal,ticket:null,grantHolder:superagent,...(checksHash?{checksHash}:{}),reason}},new Date(now).toISOString(),false,id);
      return true;
    });
  }

  reportRemoteWriter(id:string,report:RemoteWriterReport,actor?:SuperagentActor,now=Date.now(),
    cancellation?:'pending'|'expired'):RemoteWriterRequest {
    return this.change(()=>{
      if(report.state==='cancelled'){
        if(actor)throw Error('Only the owner or worker can cancel a hosted Developer request.');
      }else{
        if(!actor)throw Error('Report hosted Developer requests as the connected superagent.');
        this.superagents.assertActor(actor);
        this.superagents.require(actor.name,'watch','report hosted Developer request');
      }
      const row=this.db.prepare('SELECT document FROM remote_writer_requests WHERE id=?').get(id);
      const request:RemoteWriterRequest|undefined=row?JSON.parse(String(row.document)):undefined;
      if(!request||actor&&request.superagent!==actor.name)throw Error('No hosted Developer request with that ID is in scope.');
      const expired=cancellation==='expired';
      if(cancellation&&report.state==='cancelled'&&request.state!=='requested'&&request.state!=='started'&&
        !(expired&&request.state==='finished'))return request;
      const next=applyRemoteWriterReport(request,report,new Date(now).toISOString(),expired);
      if(next!==request){
        this.db.prepare('UPDATE remote_writer_requests SET document=? WHERE id=?').run(JSON.stringify(next),id);
        if(next.state==='cancelled'){
          const {project,goal,ticket,superagent,sessionId}=next;
          this.emit({key:id+'/cancelled',recipient:superagent,event:{kind:'remote-writer-cancelled',project,goal,ticket,
            reason:'The hosted Developer request was cancelled.',relatedEvent:id,remoteWriterSession:sessionId}},next.cancelledAt!);
        }
      }
      return next;
    });
  }

  /** The warning lines for chats whose session cannot be found, which the detector and the dashboard both show. */
  chatUnreachableLines():string[]{
    return [...this.superagents.selfApprovalNotices(),...(this.db.prepare('SELECT name,failure FROM watch_superagent_chats WHERE failure IS NOT NULL ORDER BY name').all() as
      {name:string;failure:string}[]).filter(row=>chatSessionMissing(row.failure)).map(row=>chatUnreachableLine(row.name,row.failure))];
  }

  /** The final state last reported for a goal, kept after the event is pruned. Events from before this record count too. */
  endedState(goal:string){
    return this.meta(endedPrefix+goal)??(this.db.prepare(`SELECT json_extract(body,'$.state') AS state FROM watch_events
      WHERE kind='goal-ended' AND goal=? ORDER BY seq DESC LIMIT 1`).get(goal)?.state as string|undefined);
  }

  /** True when no owner device is subscribed, so a connected chat is the only channel the owner has (public #59). */
  ownerCopyInChat(){
    try{
      const file=dashboardNotificationsFile(dashboardCredentials(this.state));
      if(!lstatSync(file,{throwIfNoEntry:false}))return true;
      const db=new DatabaseSync(file,{readOnly:true,timeout:1000});
      try{return Number(db.prepare('SELECT count(*) AS n FROM push_devices').get()?.n)===0;}finally{db.close();}
    }catch{return true;}
  }

  /** Marks queued chat events that claim would refuse as sent, so the chat is never told about work it cannot do (public #50). */
  private dropUnclaimableChatEvents(name:string,now:number){
    const rows=this.db.prepare(`SELECT e.seq,e.body,e.recipient FROM watch_superagent_chats c JOIN watch_registrations r USING(name)
      CROSS JOIN watch_events e WHERE c.name=? AND ${pendingChat(this.ownerCopyInChat())} ORDER BY e.seq LIMIT 500`).all(name);
    for(const row of rows){
      const event=JSON.parse(String(row.body)) as WatchEvent;
      // The chat read the question itself and passed it on, so a missed pick-up tells it nothing new. The owner's page and phone still do.
      const known=event.kind==='escalation'&&event.superagent===name&&event.reason===pickupMissed&&!!event.relatedEvent&&this.superagents.chatKnowsHold(name,event.relatedEvent);
      if(!known&&this.superagents.chatAdmits(name,Number(row.seq),event,row.recipient as string|null,now))continue;
      this.db.prepare('INSERT OR IGNORE INTO watch_superagent_chat_sent(name,seq) VALUES (?,?)').run(name,Number(row.seq));
      this.filterChatEvent(name,Number(row.seq),event.id,known?'The chat has read this question already.':'The event is outside this superagent’s scope, so claim would refuse it.',now);
    }
  }

  /** The missed-deadline notices about this superagent's own holds that wait for its chat, oldest first: several go out as one message. */
  private missedDeadlines(name:string){
    return this.db.prepare(`SELECT e.seq,e.body FROM watch_superagent_chats c JOIN watch_registrations r USING(name)
      CROSS JOIN watch_events e WHERE c.name=? AND e.kind='escalation' AND ${pendingChat(this.ownerCopyInChat())} ORDER BY e.seq LIMIT 100`).all(name)
      .map(row=>({seq:Number(row.seq),event:JSON.parse(String(row.body)) as WatchEvent}))
      .filter(({event})=>event.superagent===name&&!!event.relatedEvent&&deadlineMissed(event.reason));
  }

  /** Records that the chat is deliberately not sent an event, and why, in the queue and the watcher log (public #83). */
  private filterChatEvent(name:string,seq:number,id:string,reason:string,now:number){
    if(this.db.prepare('INSERT OR IGNORE INTO watch_superagent_chat_filtered(name,seq,reason,at) VALUES (?,?,?,?)').run(name,seq,reason,now).changes)
      this.audit('chat-skipped',{name,id,failure:reason});
  }

  /**
   * The chat cursor moves to a sent event. Every event in the chat's scope it passes was either sent or is no longer open for the
   * superagent; each of the latter gets its reason recorded, so the cursor never passes an event silently (public #83).
   */
  private recordPassedChatEvents(name:string,from:number,to:number,now:number){
    // An event still open for the superagent is left unfiltered: the chat never got it, so it shows as missed (public #83).
    const passed=this.db.prepare(`SELECT e.seq,e.id,e.kind,e.acknowledged,e.replay_only,w.handled,w.resolution,w.deferred_at,a.resume_after,
      EXISTS (SELECT 1 FROM watch_open_holds h WHERE h.seq=e.seq) AS open_hold
      FROM watch_superagent_chats c JOIN watch_registrations r USING(name) JOIN watch_superagents a USING(name)
      CROSS JOIN watch_events e LEFT JOIN watch_superagent_work w ON w.seq=e.seq
      WHERE c.name=? AND e.seq>? AND e.seq<? AND e.kind NOT IN ${remoteWriterChatKinds} AND e.kind!='progress'
      AND ${chatScope(this.ownerCopyInChat())} AND NOT (${superagentEventOpen('c.name')})
      AND NOT EXISTS (SELECT 1 FROM watch_superagent_chat_sent s WHERE s.name=c.name AND s.seq=e.seq)
      AND NOT EXISTS (SELECT 1 FROM watch_superagent_chat_filtered f WHERE f.name=c.name AND f.seq=e.seq)
      AND NOT EXISTS (SELECT 1 FROM watch_superagent_chat_owed o WHERE o.name=c.name AND o.seq=e.seq)
      AND NOT EXISTS (SELECT 1 FROM watch_pending_holds p WHERE p.name=c.name AND p.seq=e.seq)
      ORDER BY e.seq LIMIT 500`);
    // Each batch files what it read, so the next batch starts after it until every passed event has its reason.
    for(let rows;(rows=passed.all(name,from,to) as {seq:number;id:string;kind:WatchKind;acknowledged:number;replay_only:number;
        handled:number|null;resolution:string|null;deferred_at:number|null;resume_after:number;open_hold:number}[]).length;){
      for(const row of rows){
        const decision=row.resolution?(JSON.parse(row.resolution) as {decision?:string}).decision:undefined;
        const reason=row.replay_only?'It replays history and is not a new event.':
          row.acknowledged?'It was acknowledged before the chat was sent it.':
          ownerNotice(row.kind)&&!row.open_hold?'Its hold closed before the chat was sent it.':
          row.handled!=null?`It was handled before the chat was sent it${decision?` (${decision})`:''}.`:
          row.deferred_at!=null?'It was deferred before the chat was sent it.':
          Number(row.seq)<=Number(row.resume_after)?'It was raised before the superagent was paused, and the pause closed it.':
          row.kind==='escalation'?'Its source event closed before the chat was sent it.':
          'It was no longer open for this superagent when a later event was sent.';
        this.filterChatEvent(name,Number(row.seq),String(row.id),reason,now);
      }
    }
  }

  /**
   * Clears the missed-chat warning for events the identity has now read: `brief` names one, `resume` shows them all. Each is
   * recorded as deliberately not sent, with how it was read, and the cleared event IDs are returned (public #83).
   */
  clearMissedChatEvents(name:string,reason:string,now=Date.now(),ids?:string[]){
    return this.change(()=>{
      if(!this.chatConnection(name))return [];
      const missed=this.superagents.missedChatEvents(now,Number.MAX_SAFE_INTEGER).get(name)??[];
      const cleared=missed.filter(item=>!ids||ids.includes(item.event)).map(item=>item.event);
      for(const id of cleared){
        const seq=Number(this.db.prepare('SELECT seq FROM watch_events WHERE id=?').get(id)?.seq);
        this.filterChatEvent(name,seq,id,reason,now);
      }
      return cleared;
    });
  }

  private chatConnection(name:string){
    return this.db.prepare('SELECT * FROM watch_superagent_chats WHERE name=?').get(name) as ChatConnection|undefined;
  }

  private chatReplacement(name:string,now:number){
    return this.db.prepare(`SELECT id,session,session_id,attempts,event_id FROM watch_superagent_chat_replacements
      WHERE name=? AND retry_at<=? ORDER BY id LIMIT 1`).get(name,now) as
      {id:number;session:string;session_id:string|null;attempts:number;event_id:string|null}|undefined;
  }

  private chatEvent(name:string){
    return this.db.prepare(`SELECT e.seq,e.body FROM watch_superagent_chats c JOIN watch_registrations r USING(name)
      CROSS JOIN watch_events e WHERE c.name=? AND ${pendingChat(this.ownerCopyInChat())} ORDER BY e.seq LIMIT 1`).get(name) as QueuedEvent|undefined;
  }

  /**
   * Events that wait for a chat, in order, apart from those whose full text the chat needs (writer requests, resolved holds, start
   * requests, escalations, warnings, reminders, progress): those go out one by one, because the digest does not carry them.
   */
  private chatBacklog(name:string){
    // A goal that ends while the chat is connected gets its own message (public #83); only a catch-up folds endings into one.
    const endings=this.superagents.resumePending(name)?'':"AND NOT (e.kind='goal-ended' AND e.seq>coalesce(c.connected_through,c.cursor))";
    return (this.db.prepare(`SELECT e.seq,e.id,e.kind,e.goal FROM watch_superagent_chats c JOIN watch_registrations r USING(name)
      CROSS JOIN watch_events e WHERE c.name=? AND ${pendingChat(this.ownerCopyInChat())}
      AND e.kind NOT IN ${remoteWriterChatKinds} AND e.kind NOT IN ('hold-resolved','start-request','escalation','banner','scheduled','progress')
      ${endings} ORDER BY e.seq LIMIT 500`).all(name) as
      {seq:number;id:string;kind:WatchKind;goal:string|null}[]).map(row=>({seq:Number(row.seq),id:String(row.id),kind:row.kind,goal:row.goal}));
  }

  /** The catch-up digest for one superagent, without what only the Factory store or project files know (see completeResume). */
  resumeDigest(name:string,now=Date.now()){
    // It settles the boot or update it was written after, also when the clock was set back since.
    now=Math.max(now,Number(this.meta('resume-boot:'+name)??0));
    const since=this.superagents.resumeSince(name);
    const workerExits=readWorkerLog(this.state).events.filter(item=>item.event==='exit'&&Date.parse(item.at)>=since)
      .map(item=>({at:item.at,reason:workerLine((item.reason??'exited')+(item.detail?' - '+item.detail:''))}));
    return buildResume(this.superagents.snapshot(now,[],false,true),name,{since,downtime:this.superagents.downtime(),workerExits,now});
  }

  chatRoute(name:string,now:number){
    const chat=this.chatConnection(name);
    if(!chat)return 'fallback';
    if(chat.lease_until>now)return 'connected';
    if(this.chatReplacement(name,now))return 'send';
    if(this.superagents.paused(name))return 'connected';
    if(chat.retry_at<=now&&(this.chatEvent(name)||this.superagents.bootResumeDue(name)||this.superagents.chatReminders(name,now).length||this.superagents.chatOver(name,now).news.length))return 'send';
    return chat.failure?'fallback':'connected';
  }

  reserveChatSend(name:string,now:number,leaseMs:number):ChatClaim|undefined{
    return this.change(()=>{
      const chat=this.chatConnection(name);
      if(!chat||chat.lease_until>now)return;
      const replacement=this.chatReplacement(name,now);
      if(!replacement&&chat.retry_at<=now&&!this.superagents.paused(name))this.dropUnclaimableChatEvents(name,now);
      const idle=!replacement&&chat.retry_at<=now&&!this.superagents.paused(name);
      const event=idle?this.chatEvent(name):undefined;
      // A boot owes the chat its digest even when nothing is queued (public #55 item E).
      const boot=idle&&this.superagents.bootResumeDue(name);
      const reminders=idle&&!event&&!boot?this.superagents.chatReminders(name,now):[];
      // What ended elsewhere waits while the listener is paused, and then goes out as one message.
      let over:{seq:number;event:string;goal:string|null}[]=[];
      if(idle){
        const ended=this.superagents.chatOver(name,now);
        this.superagents.forgetChatTold(name,ended.own.map(item=>item.seq));
        if(!event&&!boot&&!reminders.length)over=ended.news;
      }
      if(!replacement&&!event&&!boot&&!reminders.length&&!over.length)return;
      let backlog=!replacement?this.chatBacklog(name):[];
      let digest:ResumeDigest|undefined;
      if(backlog.length||boot){
        // Only what the digest lists may be marked sent; anything else stays queued and goes out on its own.
        digest=this.resumeDigest(name,now);
        const listed=new Set([...digest.decisions.map(item=>item.event),...digest.ended.map(item=>item.event),...digest.waiting.map(item=>item.event)]);
        backlog=backlog.filter(item=>listed.has(item.id));
      }
      const lease=randomUUID();
      this.db.prepare('UPDATE watch_superagent_chats SET lease=?,lease_until=? WHERE name=?').run(lease,now+leaseMs,name);
      const claim={name,tool:this.superagents.credential(name).tool,lease,generation:chat.generation};
      if(backlog.length>=chatSummaryMinimum||(backlog.length>0||boot)&&this.superagents.resumePending(name))return {...claim,attempt:chat.attempts+1,session:chat.session,sessionId:chat.session_id,
        summary:{events:backlog,digest:digest!},eventId:'chat-summary-'+(backlog[0]?.id??'boot-'+(this.meta('boot-instance')??now))};
      if(reminders.length)return {...claim,attempt:chat.attempts+1,session:chat.session,sessionId:chat.session_id,reminders,eventId:'chat-reminder-'+now};
      if(over.length)return {...claim,attempt:chat.attempts+1,session:chat.session,sessionId:chat.session_id,over,eventId:'chat-over-'+now};
      if(replacement)return {...claim,attempt:replacement.attempts+1,session:replacement.session,sessionId:replacement.session_id,replacement:replacement.id,
        eventId:replacement.event_id??`chat-replacement-${replacement.id}`};
      const missed=this.missedDeadlines(name);
      if(missed.length>1&&missed.some(item=>item.seq===Number(event!.seq)))return {...claim,attempt:chat.attempts+1,session:chat.session,sessionId:chat.session_id,
        reminders:missed.map(({event})=>({event:event.relatedEvent!,goal:event.goal})),escalations:missed.map(({seq,event})=>({seq,id:event.id})),eventId:'chat-escalations-'+missed[0]!.event.id};
      const sent=JSON.parse(this.output.text(event!.body)) as WatchEvent;
      const held=sent.kind==='goal-ended'&&sent.state==='delivered'&&!!this.db.prepare(`SELECT 1 FROM watch_open_holds h JOIN watch_events e USING(seq)
        WHERE e.kind='needs-owner' AND e.hold_type='ticket' AND json_extract(e.body,'$.project')=? LIMIT 1`).get(sent.project);
      return {...claim,attempt:chat.attempts+1,session:chat.session,sessionId:chat.session_id,seq:event!.seq,event:sent,...held?{held}:{}};
    });
  }

  /**
   * The boot step: the dashboard instance `key` came up, so every connected chat is owed one resume digest, sent by the delivery
   * path that carries every chat message. It is owed only when the Factory was down since the last digest (a recorded downtime, the
   * same measure `reportDetector` uses), so a dashboard restart without downtime queues nothing, and the same instance never queues
   * it twice. Returns the chats it queued (public #55 item E, #905).
   */
  bootResume(key:string,now=Date.now()):string[] {
    // Only a new instance reports: the 5-minute --ensure repeats this call with the same key.
    if(this.meta('boot-instance')===key)return [];
    // The dashboard's first detector report may not have happened yet; record the silence before it here, as that report would.
    this.reportDetector(now);
    return this.change(()=>{
      if(this.meta('boot-instance')===key)return [];
      this.setMeta('boot-instance',key);
      const last=Number(this.meta('boot-digest')??0);
      const downtime=this.superagents.downtime();
      if(!downtime.some(item=>item.to>last))return [];
      this.setMeta('boot-digest',now);
      const downEnd=Math.max(...downtime.map(item=>item.to));
      const queued:string[]=[];
      const names=(this.db.prepare('SELECT name,last_delivery FROM watch_superagent_chats').all() as {name:string;last_delivery:number|null}[]);
      for(const {name,last_delivery} of names){
        // A chat that ran `superagent resume --as` after the downtime ended has already been told about it.
        const covered=this.superagents.resumeCovered(name);
        if(covered!==undefined&&covered>downEnd)continue;
        this.superagents.noteBoot(name,Math.max(Number(last_delivery??0),covered??0)||this.superagents.resumeSince(name),now);
        queued.push(name);
      }
      return queued;
    });
  }

  /**
   * `crucible update` finished since the last look: every connected chat is owed one digest that names the update, because its skills
   * changed with it and it tells the owner what is new. The record on disk decides, so it does not matter who ran the update or whether
   * the restart was long enough to count as downtime. A chat that read a digest after the update knows already (#1143). The very
   * first look comes before the update that brought this notice is recorded, so an old update found then is no news.
   */
  noteUpdates(now=Date.now()):string[] {
    const applied=readAppliedUpdates(this.state),newest=applied.at(-1)?.at??'',told=this.meta('update-digest');
    // Nothing can be read: a record that was there before is not gone for good.
    if(newest===told||!newest&&told!==undefined)return [];
    return this.change(()=>{
      this.setMeta('update-digest',newest);
      if(!newest||told===undefined&&now-Date.parse(newest)>oldUpdateMs)return [];
      const first=Date.parse(applied.find(item=>told!==undefined&&item.at>told)?.at??newest);
      return this.db.prepare('SELECT name FROM watch_superagent_chats ORDER BY name').all().map(row=>String(row.name)).filter(name=>{
        if((this.superagents.resumeCovered(name)??0)>=Date.parse(newest))return false;
        this.superagents.noteUpdate(name,first,now);
        return true;
      });
    });
  }

  /** `reached` is the session name the send addressed, which differs from the stored name after a rename. */
  settleChatSend(claim:ChatClaim,failure:string|undefined,retryAt:number,now=Date.now(),reached=claim.session){
    this.change(()=>{
      const chat=this.chatConnection(claim.name);
      if(!chat||chat.lease!==claim.lease)return;
      const reason=failure?this.output.text(failure).slice(0,400):null;
      this.audit(failure?'chat-send-failed':'chat-delivered',{name:claim.name,session:reached,
        ...(claim.sessionId?{sessionId:claim.sessionId}:{}),eventId:'event' in claim?claim.event.id:claim.eventId,
        attempt:claim.attempt,...(reason?{failure:reason}:{})});
      // The message is sent again in a minute. One slip of the sender does not make the chat unreachable, and neither does one message
      // without a receipt, which the chat may well have: a busy computer is enough for that (portal fault 219).
      const slip=chatSenderSlip(failure)&&claim.attempt<senderSlipAttempts||chatMayHaveArrived(failure)&&claim.attempt<2;
      if(failure&&!slip&&!('replacement' in claim))this.superagents.noteChatAway(claim.name,chat.last_delivery??now,now);
      if(!failure&&!('replacement' in claim)&&reached!==chat.session&&chat.generation===claim.generation)
        this.db.prepare('UPDATE watch_superagent_chats SET session=? WHERE name=?').run(reached,claim.name);
      if('replacement' in claim){
        // A replaced chat that no longer exists, or was renamed so its old name is gone, has nobody to tell. Retrying that name
        // forever would leave a notice that is no watcher event, so the owner could neither claim nor complete it.
        if(failure&&!chatSessionLost(failure))this.db.prepare('UPDATE watch_superagent_chat_replacements SET failure=?,attempts=?,retry_at=? WHERE id=?')
          .run(reason,claim.attempt,retryAt,claim.replacement);
        else this.db.prepare('DELETE FROM watch_superagent_chat_replacements WHERE id=?').run(claim.replacement);
      }else{
        // Said once: a message that probably arrived is not sent a third time.
        if('over' in claim&&(!failure||claim.attempt>1&&chatMayHaveArrived(failure)))this.superagents.forgetChatTold(claim.name,claim.over.map(item=>item.seq));
        if(!failure&&!('over' in claim)){
          this.superagents.chatTold(claim.name,'reminders' in claim?claim.reminders.map(item=>item.event):
            'summary' in claim?[...claim.summary.digest.decisions,...claim.summary.digest.waiting].map(item=>item.event):
            claim.event.kind==='needs-owner'?[claim.event.id]:claim.event.kind==='escalation'&&claim.event.relatedEvent?[claim.event.relatedEvent]:[]);
          const sent='event' in claim?[{seq:claim.seq,id:claim.event.id,kind:claim.event.kind}]:'summary' in claim?claim.summary.events:[];
          if('event' in claim)this.superagents.clearResumeGap(claim.name);
          else this.superagents.postponeChatReminders(claim.name,now,'reminders' in claim);
          if('summary' in claim)this.superagents.clearResumePending(claim.name,Date.parse(claim.summary.digest.at));
          for(const {seq,id,kind} of sent){
            this.db.prepare(`INSERT OR IGNORE INTO watch_superagent_chat_sent(name,seq)
              SELECT ?,seq FROM watch_events WHERE seq=?`).run(claim.name,seq);
            // The chat was told about a delivered goal's ending, which is all it was owed (public #83).
            this.db.prepare('DELETE FROM watch_superagent_chat_owed WHERE name=? AND seq=?').run(claim.name,seq);
            const missed='event' in claim&&kind==='escalation'&&deadlineMissed(claim.event.reason)?claim.event.relatedEvent:undefined;
            this.superagents.remindChat(claim.name,missed??id,now);
            // A summary leaves out escalations, warnings, reminders and start requests, so it must not move the cursor past
            // them: only its own chat_sent rows mark what it covered. A single event is sent oldest first, so its cursor is safe.
            if('summary' in claim)continue;
            if(kind!=='progress')this.recordPassedChatEvents(claim.name,chat.cursor,seq,now);
            const cursor=kind==='progress'?'progress_cursor':'cursor';
            this.db.prepare(`UPDATE watch_superagent_chats SET ${cursor}=max(${cursor},?) WHERE name=?`).run(seq,claim.name);
          }
        }
        // A chat that could not be found missed its pick-up windows through no fault of its own, so they restart once it is reached.
        if(!failure&&chatSessionMissing(chat.failure))this.superagents.restartPickups(claim.name,now);
        // It is not owed the endings that were waiting for it: nobody is there to read them (public #83).
        if(chatSessionLost(reason)&&chat.generation===claim.generation)this.superagents.dropOwedEndings(claim.name,chatSessionGone,now);
        const notices='escalations' in claim?claim.escalations??[]:'event' in claim&&claim.event.kind==='escalation'&&claim.event.superagent===claim.name?[{seq:claim.seq,id:claim.event.id}]:[];
        // A notice without a receipt may have arrived. Sent a second time, it is not repeated any more: the hold's own reminders go on (portal fault 80).
        if(!failure||claim.attempt>1&&chatMayHaveArrived(failure))for(const {seq,id} of notices){
          this.db.prepare('INSERT OR IGNORE INTO watch_superagent_chat_sent(name,seq) SELECT ?,seq FROM watch_events WHERE seq=?').run(claim.name,seq);
          const event=JSON.parse(String(this.db.prepare('SELECT body FROM watch_events WHERE seq=?').get(seq)?.body??'{}')) as Partial<WatchEvent>;
          if(event.relatedEvent&&deadlineMissed(event.reason??null))this.superagents.remindChat(claim.name,event.relatedEvent,now);
          if(failure)this.audit('chat-delivered',{name:claim.name,session:reached,eventId:id,attempt:claim.attempt,unconfirmed:true});
        }
        if(chat.generation===claim.generation)this.db.prepare(`UPDATE watch_superagent_chats SET failure=?,attempts=?,retry_at=?,
          last_delivery=coalesce(?,last_delivery) WHERE name=?`).run(slip?chat.failure:reason,failure?claim.attempt:0,failure?retryAt:0,failure?null:now,claim.name);
      }
      this.db.prepare('UPDATE watch_superagent_chats SET lease=NULL,lease_until=0 WHERE name=?').run(claim.name);
    });
  }

  /** How an identity is reached now, and the chat session recorded for it, for the check made when a goal starts. */
  startReach(name:string,now=Date.now()){
    const registration=this.superagents.registrations(now).find(item=>item.name===name);
    if(!registration?.superagent)return;
    const chat=this.chatConnection(name);
    // Only a waiting read counts as a listening session here: this command's own heartbeat says nothing about whether anything listens.
    const reach=superagentReach({paused:registration.paused,chat:registration.chat,
      superagent:{...registration.superagent,listening:this.superagents.listenerReading(name,now)}});
    return {reach,tool:this.superagents.credential(name).tool,
      chat:chat?{session:chat.session,sessionId:chat.session_id,generation:chat.generation,lastDelivery:chat.last_delivery,failure:chat.failure,leased:chat.lease_until>now}:undefined};
  }

  /**
   * Records that a connected chat's session looked missing to a command reading the listing in its own environment, and makes the
   * next delivery due at once: the watcher's own lookup confirms the failure (and then owes the catch-up and drops the owed endings)
   * or clears it by delivering. Returns false when the chat reconnected (generation), changed, already failed or has a send in flight.
   */
  markChatSessionMissing(name:string,session:string,sessionId:string|null,generation:string,reason:string,now=Date.now(),lastDelivery?:number|null){
    return this.change(()=>{
      const chat=this.chatConnection(name);
      if(!chat||chat.failure||chat.lease_until>now||chat.generation!==generation||chat.session!==session||(chat.session_id??null)!==sessionId||
        // A delivery that succeeded while the listing was read proves the chat is there.
        lastDelivery!==undefined&&(chat.last_delivery??null)!==lastDelivery)return false;
      const text=this.output.text(reason).slice(0,400);
      this.audit('chat-send-failed',{name,session,...(sessionId?{sessionId}:{}),eventId:'chat-check',attempt:1,failure:text});
      this.db.prepare('UPDATE watch_superagent_chats SET failure=?,attempts=1,retry_at=? WHERE name=?').run(text,now,name);
      return true;
    });
  }

  superagentWakeDue(name:string,now:number){
    if(!this.superagents.canWake(name,now))return false;
    const row=this.row(name);
    return !!row&&!!this.next(row,JSON.parse(row.document),false,false);
  }

  reserveSuperagentWake(name:string,owner:WakeOwner,now:number){
    return this.change(()=>{
      if(!this.superagents.canWake(name,now))return;
      const row=this.row(name);
      if(!row)return;
      const next=this.next(row,JSON.parse(row.document),false,false);
      if(next)return this.superagents.reserveWake(name,JSON.parse(next.body),now,owner,this.emitLauncherEscalation);
    });
  }

  startSuperagentWake(run:WakeRun,pid:number,identity:string){
    return this.change(()=>{
      if(!this.superagents.bindWake(run,pid,identity))return false;
      const row=this.row(run.name)!;
      const next=this.next(row,JSON.parse(row.document),false,false);
      const event=next&&JSON.parse(next.body) as WatchEvent;
      if(!next||!event||event.id!==run.event)return false;
      if(event.kind!=='escalation'){
        this.advance(run.name,next.seq,{delivered:event.kind!=='goal-ended'});
        this.superagents.offered(run.name,next.seq,run.id);
      }
      this.audit('wake-started',{name:run.name,id:run.event,method:'superagent'});
      return true;
    });
  }

  finishSuperagentWake(run:WakeRun,result:WakeResult,now:number,reason?:string){
    this.change(()=>{
      if(result==='finished'&&this.superagents.wakeCurrent(run)){
        const {event,seq}=this.superagents.event(run.event,undefined,now);
        if(event.kind==='goal-ended')this.recordGoalEndingRead(run.name,seq);
        if(event.kind==='escalation'){
          const row=this.row(run.name)!;
          const next=this.next(row,JSON.parse(row.document),false,false);
          if(next&&JSON.parse(next.body).id===run.event)this.advance(run.name,next.seq);
        }
      }
      this.superagents.finishWake(run,result,now,this.emitLauncherEscalation,reason);
    });
  }
}
