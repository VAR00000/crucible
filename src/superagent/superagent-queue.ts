import {superagentReach,type SuperagentReach} from './superagent-reach.ts';
import {factoryDownAfterMs,listenerAwayMs,resumeGraceMs,type Downtime} from './factory-downtime.ts';
import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import type {reportOutput} from '../platform/report-output.ts';
import {firstScheduleTime,nextCronTime,type SuperagentSchedule,type ScheduleInput} from './superagent-schedule.ts';
import type {ProjectStartGrant} from './superagent-start.ts';
import type {Decision} from '../contracts/superagent-decision.ts';
import {allProjects} from '../contracts/superagent-scope.ts';
import {stateIdentity} from '../platform/state-home.ts';
import {chatSessionLost,chatSessionMissing,endingAsksNothing,matchesWatchKind,ownerNotice,ownerNoticeKinds,remoteWriterChatKinds,type EventResolution,type WatchCandidate,type WatchEvent,type WatchKind} from './watch-events.ts';

/** How near its own successful command a hold that ends without a recorded settler counts as that command's doing. */
const chatOwnActionMs=10*60_000;
export const defaultSuperagentPermissions=['status','reports','watch','answer','recheck','restart','note'] as const;
// amend: answer a ticket hold with a free-text ruling from the person, applied as an assignment amendment (#767).
export const superagentPermissions=[...defaultSuperagentPermissions,'amend','cancel','discard','dismiss','pause','resume','manage','schedule','start','owner'] as const;
/** Actions an identity records when it uses its owner authority on its own start grant or permissions (public #67). */
export const selfApprovalActions=['self-approve start','self-change permissions','act as owner'] as const;
/** Permissions that act on other identities or on every project, so an identity never grants them to itself under owner authority for named projects (public #67). */
const globalPermissions:readonly SuperagentPermission[]=['manage'];
/** An owner grant for every project, rather than for named projects. */
export {allProjects};
const matchesKind=(kind:string,events:string[])=>events.includes(kind)||kind==='stalled'&&events.includes('needs-owner');
export type SuperagentPermission=typeof superagentPermissions[number];
import type {SuperagentTool} from '../contracts/record-types.ts';
export type {SuperagentTool} from '../contracts/record-types.ts';
export type SuperagentActor={name:string;run?:string;credential?:string};
type Limits={pickupMs:number;handlingMs:number;leaseMs:number;listeningMs:number};
/** How long after its last waiting read an identity still counts as listening for the warning when work starts. */
export const readGraceMs=300_000;
export const superagentDefaults:Limits={pickupMs:600_000,handlingMs:3_600_000,leaseMs:120_000,listeningMs:120_000};
export type SuperagentLauncher={executable:string;args:string[];cwd:string;protocol:boolean};
export const wakeDefaults={minIntervalMs:60_000,runsPerHour:6,runsPerDay:24,maxRunMs:900_000};
export type WakeLimits=typeof wakeDefaults;
export type SuperagentInstall={name:string;tool:SuperagentTool;tokenHash:string;credential:string;skill?:string;skillDigest?:string;
  dailyCheck?:boolean;launcher?:SuperagentLauncher;wakeLimits?:Partial<WakeLimits>}&Limits;
type Waking={limits:WakeLimits;session:string|null;pausedReason:string|null;cooldownUntil:string|null;
  run?:{event:string;started:string;deadline:string}};
export type SuperagentIdentity={name:string;tool:SuperagentTool;createdBy:'owner';createdAt:string;
  permissions:SuperagentPermission[];startGrants?:ProjectStartGrant[];ownerProjects?:string[];listening:boolean;lastHeartbeat:string|null;adopted?:true;waking?:Waking;
  /** Who paused this superagent's listener (`owner` or an identity's name) and when; absent while it listens. */
  pause?:SuperagentPause}&Limits;
export type SuperagentPause={by:string;at:string|null};
/** `authority:'owner'` marks an action an identity took with the owner authority the owner delegated to it (#828). */
export type SuperagentAction={id:number;time:string;superagent:string;event:string|null;action:string;decision:string|null;reason:string|null;
  result:string;goal?:string;outcome?:string;authority?:'owner'};
export type SuperagentRegistration={name:string;project?:string;goal?:string;events:WatchKind[];method:'wait'|'command'|'webhook'|'superagent';paused:boolean;
  lastEvent:string|null;lastWake:string|null;lastWakeResult:string|null;
  chat?:{session:string;failure:string|null;replacementFailures?:{session:string;reason:string}[];
    /** Subscribed events older than the pick-up time that the chat was never sent and that were not filtered on purpose (public #83). */
    missed?:ChatMissedEvent[]};superagent?:SuperagentIdentity;
  /** How this registration is reached, from the one function the Superagent page and doctor share (#72). */
  reach:SuperagentReach};
export type ChatMissedEvent={event:string;kind:WatchKind;goal:string|null;time:string};
export type SuperagentEventView={event:WatchEvent;status:'pending'|'claimed'|'handled'|'unhandled';registrations:string[];
  bannerOpen?:false;
  escalationOpen?:false;
  handledBy?:string;handledAt?:string;
  claim?:{name:string;since:string;until:string};escalatedAt?:string;escalation?:string;
  claimedHold?:{type:NonNullable<WatchCandidate['holdType']>;id?:string;outcome?:string};
  /** A superagent parked this hold on purpose: it does not escalate until `goal` ends or `until` passes (#46). */
  deferred?:{by:string;since:string;reason:string;goal?:string;until?:string;
    hold?:{type:NonNullable<WatchCandidate['holdType']>;id?:string;outcome?:string}}};
export type SuperagentSnapshot={detectorHeartbeat:string|null;/** When the server computed every registration's `reach` (#928): the page shows its age and never presents an old answer as current. */reachCheckedAt?:string;/** The server's own time when it sent the snapshot, so the page never compares the server's clock with its own (#928). */reachServedAt?:string;registrations:SuperagentRegistration[];schedules:SuperagentSchedule[];
  events:SuperagentEventView[];log:SuperagentAction[];/** With a windowed log (#926): how many rows the log holds and the newest id. */logTotal?:number;logHead?:number|null;/** The newest result per event over the whole log. */outcomes?:Record<string,string>;/** Each actor's newest decisions and changes over the whole log (#978). */recentActions?:Record<string,SuperagentAction[]>;answers?:SuperagentAction[];/** Owner warnings the queue raises itself (self-approvals, public #67). */notices?:string[];permissions?:readonly SuperagentPermission[]};
export type SuperagentEscalation=(event:WatchEvent,superagent:string,reason:string,now:number)=>void;
export const pickupMissed='Pick-up deadline missed.',handlingMissed='Handling deadline missed.';
/** An escalation that no one raised: the hold's deadline passed. */
export const deadlineMissed=(reason:string|null)=>reason===pickupMissed||reason===handlingMissed;
/**
 * A connected chat can take a message and never act on it: its model hits a usage limit, or its connection drops. A hold it was sent and
 * did nothing about is sent again after this long, then after twice as long each time, up to the longest wait (#1110).
 */
export const chatReminderMs=15*60_000,chatReminderLongestMs=4*3_600_000;
/** How the action log names a claim's session run: a fingerprint, so the log never holds the chat's session-derived run itself (#76 review). */
const sessionRunRecord=(run:string)=>'Session run '+createHash('sha256').update(run).digest('hex').slice(0,16);
/** The action log entry and identity an owner-authority notice banner reports (#929), from the banner's detail line. */
export function ownerActNotice(detail:unknown){
  const match=/^Action log entry #(\d+): Superagent (\S+) used owner authority: /.exec(typeof detail==='string'?detail:'');
  return match?{entry:Number(match[1]),superagent:match[2]!}:undefined;
}
/** A spending warning asks nothing. Work that a limit holds has a hold of its own (portal fault 426). */
const budgetWarning=(event:WatchEvent)=>event.kind==='banner'&&!!event.warningKey?.startsWith('cost-budget:');
/**
 * Events whose missed pick-up never escalates (#76): `idle` only reports that no goal runs, and a notice of an owner-authority
 * action is already the owner's record on the dashboard until they mark it handled. Neither asks the owner for a decision.
 */
const routineEvent=(event:WatchEvent)=>event.kind==='idle'||event.kind==='banner'&&(!!ownerActNotice(event.detail)||budgetWarning(event));
export type {Decision};

type Row={name:string;tool:SuperagentTool;created:number;token_hash:string;credential:string;skill:string|null;skill_digest:string|null;
  heartbeat:number|null;permissions:string;start_grants?:string;owner_projects?:string;pickup:number;handling:number;lease:number;listening:number;adopted_pause:number|null;
  paused?:number|null;paused_by?:string|null;paused_at?:string|null};
type Work={seq:number;claim_name:string|null;claim_run:string|null;claimed:number|null;lease_until:number|null;handling_due:number|null;
  handled:number|null;escalated:number|null;escalation:string|null;intent:string|null;intent_by:string|null;attempt:string|null;applied:number|null;
  resolution:string|null;displaced_claim:string|null;warning_handled_at:number|null;
  deferred_at:number|null;deferred_by:string|null;deferred_reason:string|null;deferred_goal:string|null;deferred_until:number|null};

const warningHandledDecision='Warning marked handled.';
type EventRow={seq:number;body:string;hold:string|null;outcome:string|null;hold_type:WatchCandidate['holdType']|null;recipient:string|null};
type ScheduleRow={name:string;registration:string;cron:string|null;once_at:string|null;note:string|null;paused:number;next_run:number|null;last_run:number|null};
type ActionInput=Omit<SuperagentAction,'id'|'time'|'event'|'decision'|'reason'> & {event?:string;decision?:string;reason?:string};
type Transact=<T>(fn:()=>T)=>T;
type WakeRow={launcher:string;limits:string;session:string|null;epoch:number;paused_reason:string|null;cooldown:number|null;failures:number};
export type WakeOwner={pid:number;identity:string};
export type WakeRun={id:string;name:string;generation:string;event:string;started:number;deadline:number;epoch:number;
  owner_pid:number;owner_identity:string;pid:number|null;identity:string|null};
export type WakeAdmission={run:WakeRun;launcher:SuperagentLauncher;session:string|null;tool:SuperagentTool};
export type WakeResult='finished'|'failed'|'timed-out'|'stopped'|'interrupted';

const iso=(value:number)=>new Date(value).toISOString();
/** A day and time as a person writes it: "3 Jan 2027, 05:47". */
export const dayAndTime=(value:number|string)=>new Date(value).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
const time=(value:number|null|undefined)=>value==null?null:iso(value);
export const superagentName=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
export const superagentRun=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function superagentTokenFile(state:string,credential:string,env=process.env){
  if(!superagentRun.test(credential))throw Error('Invalid stored superagent credential reference.');
  const base=env.LOCALAPPDATA??homedir();
  const identity=stateIdentity(state),key=process.platform==='win32'?identity.toLowerCase():identity;
  return join(base,'crucible-superagent-'+createHash('sha256').update(key).digest('hex').slice(0,24),credential+'.token');
}
export const superagentNotInstalled=(name:string)=>Error(`Superagent authentication failed. Superagent "${name}" is not installed in the selected state.`);
export const hashSuperagentToken=(token:string)=>createHash('sha256').update(token).digest('hex');
const bearerText=/sa_[A-Za-z0-9_-]{43}/;
export const containsSuperagentToken=(text:string)=>bearerText.test(text);
const bearerPattern=new RegExp(`^${bearerText.source}$`);

export class SuperagentTokenPathError extends Error {
  constructor(name:string,path:string){
    super(`Superagent authentication failed for "${name}". CRUCIBLE_SUPERAGENT_TOKEN contains a file path (${path}).`+
      " Set it to that file's contents.");
  }
}

function isTokenFilePath(value:string){
  if(bearerPattern.test(value))return false;
  try{return statSync(value,{throwIfNoEntry:false})?.isFile()===true;}
  catch{return false;}
}

export function hasRegisteredSuperagentToken(db:DatabaseSync,text:string):boolean{
  const hashes=new Set(db.prepare('SELECT token_hash FROM watch_superagents').all().map(row=>row.token_hash));
  // A registered token can start inside another candidate, such as a pasted prefix beginning with sa_.
  for(const [,token] of text.matchAll(new RegExp(`(?=(${bearerText.source}))`,'g'))){
    if(hashes.has(hashSuperagentToken(token!)))return true;
  }
  return false;
}
const retentionBytes=512*1024,retentionCount=256,noteCount=32;
const hour=3_600_000,day=24*hour;
/** The most missed events listed for one chat. */
const missedChatLimit=200;
/** How long a delivered goal's ending waits for a chat that cannot be reached before it counts as missed (public #83). */
export const chatEndingOwedMs=day;
export const chatSessionGone='Its chat session could not be found, so the chat could not be sent it.';
const capReasons={hourly:'The superagent reached its hourly wake limit.',daily:'The superagent reached its daily wake limit.'};
const wakeFailureLimit=3;
const sameDecision=(a:Decision,b:Decision)=>a.action===b.action&&a.decision===b.decision&&a.reason===b.reason&&a.answer===b.answer;

const unresolvedEvent=(row:'e'|'source',legacy=false)=>legacy?`NOT EXISTS (
    SELECT 1 FROM watch_acknowledged a WHERE a.seq=${row}.seq
  )`:`${row}.acknowledged=0 AND NOT EXISTS (
    SELECT 1 FROM watch_superagent_work w WHERE w.seq=${row}.seq AND w.handled IS NOT NULL
  )`;
const openEscalationSource=(legacy=false)=>`json_extract(e.body,'$.relatedEvent') IS NULL OR EXISTS (
      SELECT 1 FROM watch_events source WHERE source.id=json_extract(e.body,'$.relatedEvent')
        AND ${unresolvedEvent('source',legacy)}
        AND NOT (source.kind='goal-ended' AND json_extract(source.body,'$.state')='delivered')
        AND (source.kind NOT IN ${ownerNoticeKinds} OR EXISTS (SELECT 1 FROM watch_open_holds h WHERE h.seq=source.seq))
    )`;

// These predicates apply to superagents' automatic wakes, wait reads and hold replay.
export const superagentEventOpen=(name='$name')=>`${unresolvedEvent('e')}
  AND NOT EXISTS (SELECT 1 FROM watch_superagent_work d WHERE d.seq=e.seq AND d.deferred_at IS NOT NULL)
  AND (e.kind IN ${ownerNoticeKinds} AND EXISTS (SELECT 1 FROM watch_open_holds h WHERE h.seq=e.seq)
    OR e.kind NOT IN ${ownerNoticeKinds} AND e.replay_only=0 AND e.seq>(
      SELECT resume_after FROM watch_superagents WHERE name=${name}
    ) AND (e.kind!='escalation' OR ${openEscalationSource()}))`;

export const openSuperagentEvent=superagentEventOpen();

// Owner escalations remain open independently of listener cursors and registrations.
const dashboardEscalation=(legacy=false,replayOnly='e.replay_only')=>`e.kind='escalation' AND ${replayOnly}=0
  AND ${unresolvedEvent('e',legacy)} AND (${openEscalationSource(legacy)})`;

export const openDashboardEscalation=dashboardEscalation();

// Keep event history and delivery cursors while closing the dashboard warning.
const handledWarning=()=>`e.replay_only=0 AND warning.handled IS NULL AND (
  e.kind='banner' AND e.acknowledged=1 AND warning.escalated IS NOT NULL OR
  e.kind='escalation' AND (e.acknowledged=1 OR source_work.handled IS NOT NULL OR
    source.acknowledged=1 AND NOT (${unreadWatchEvent}))
)`;
const warningSources=`FROM watch_events e LEFT JOIN watch_superagent_work warning ON warning.seq=e.seq
  LEFT JOIN watch_events source ON source.id=json_extract(e.body,'$.relatedEvent')
  LEFT JOIN watch_superagent_work source_work ON source_work.seq=source.seq`;

export function handledWatchWarnings(db:DatabaseSync){
  return db.prepare(`SELECT e.id,e.kind ${warningSources} WHERE ${handledWarning()}`).all()
    .map(row=>({id:String(row.id),kind:row.kind==='banner'?'banner':'escalation'}));
}

export function closeHandledWatchWarning(db:DatabaseSync,id:string,now=Date.now(),related=false){
  return db.prepare(`INSERT INTO watch_superagent_work(seq,handled)
    SELECT e.seq,? ${warningSources} WHERE ${handledWarning()} AND ${related?'source.id':'e.id'}=?
    ON CONFLICT(seq) DO UPDATE SET handled=excluded.handled,claim_name=NULL,claim_run=NULL,lease_until=NULL`)
    .run(now,id).changes>0;
}

function unreadForRegistration(legacy=false,hasPriorityReads=true,replayOnly='e.replay_only'){
  const recipient=legacy?'NULL':'e.recipient';
  return `${replayOnly}=0 AND e.kind NOT IN ${remoteWriterChatKinds} AND e.seq>CASE WHEN e.kind='progress' THEN r.progress_cursor ELSE r.cursor END
    AND (${recipient}=r.name OR ${recipient} IS NULL AND
      ${matchesWatchKind('e.kind',"SELECT value FROM json_each(r.document,'$.events')")}
      AND (json_extract(r.document,'$.project') IS NULL OR json_extract(r.document,'$.project')=e.project)
      AND (json_extract(r.document,'$.goal') IS NULL OR json_extract(r.document,'$.goal')=e.goal))
    AND NOT EXISTS (SELECT 1 FROM watch_acknowledged a WHERE a.name=r.name AND a.seq=e.seq)
    ${hasPriorityReads?'AND NOT EXISTS (SELECT 1 FROM watch_priority_reads p WHERE p.name=r.name AND p.seq=e.seq)':''}`;
}

function unreadEvent(legacy=false,hasPriorityReads=true,replayOnly='e.replay_only'){
  return `EXISTS (SELECT 1 FROM watch_registrations r WHERE ${unreadForRegistration(legacy,hasPriorityReads,replayOnly)})`;
}

export const unreadBanner=`e.replay_only=0 AND (${unreadForRegistration()} OR EXISTS (
    SELECT 1 FROM watch_superagent_deliveries d JOIN watch_superagent_work w USING(seq)
    WHERE d.name=r.name AND d.seq=e.seq AND d.replay=1 AND w.claim_name IS NULL
      AND NOT EXISTS (SELECT 1 FROM watch_acknowledged WHERE name=r.name AND seq=e.seq)
  )) AND (a.name IS NULL OR (${unresolvedEvent('e')} AND e.seq>a.resume_after
    AND NOT EXISTS (SELECT 1 FROM watch_superagent_work w WHERE w.seq=e.seq AND w.claim_name IS NOT NULL)))`;

export const unreadWatchEvent=unreadEvent();
export const confirmedObservation='confirmed-observation';

function wakeLimits(current:WakeLimits,updates:Partial<WakeLimits>){
  const maximum:WakeLimits={minIntervalMs:day,runsPerHour:3600,runsPerDay:86_400,maxRunMs:day};
  for(const [key,value] of Object.entries(updates)){
    const max=Object.hasOwn(maximum,key)?maximum[key as keyof WakeLimits]:undefined;
    if(max===undefined||!Number.isSafeInteger(value)||value<1||value>max)throw Error('Use valid positive wake limits.');
  }
  return {...current,...updates};
}

export function initializeSuperagentSchema(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS watch_superagents (
      name TEXT PRIMARY KEY REFERENCES watch_registrations(name) ON DELETE CASCADE,
      tool TEXT NOT NULL, created INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE,
      credential TEXT NOT NULL, skill TEXT, skill_digest TEXT, permissions TEXT NOT NULL,
      heartbeat INTEGER, pickup INTEGER NOT NULL, handling INTEGER NOT NULL, lease INTEGER NOT NULL, listening INTEGER NOT NULL,
      adopted_pause INTEGER, start_grants TEXT NOT NULL DEFAULT '[]', owner_projects TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS watch_superagent_chats (
      name TEXT PRIMARY KEY REFERENCES watch_superagents(name) ON DELETE CASCADE,
      session TEXT NOT NULL, session_id TEXT, generation TEXT NOT NULL, cursor INTEGER NOT NULL, progress_cursor INTEGER NOT NULL,
      lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0, failure TEXT, attempts INTEGER NOT NULL DEFAULT 0,
      retry_at INTEGER NOT NULL DEFAULT 0, last_delivery INTEGER
    );
    CREATE TABLE IF NOT EXISTS watch_council (
      name TEXT PRIMARY KEY REFERENCES watch_superagent_chats(name) ON DELETE CASCADE,
      session_id TEXT NOT NULL, generation TEXT NOT NULL, host_process TEXT, revision TEXT NOT NULL, document TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS watch_superagent_chat_sent (
      name TEXT REFERENCES watch_superagent_chats(name) ON DELETE CASCADE,
      seq INTEGER REFERENCES watch_events(seq) ON DELETE CASCADE, remind_at INTEGER, reminders INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(name,seq)
    );
    CREATE TABLE IF NOT EXISTS watch_superagent_chat_filtered (
      name TEXT REFERENCES watch_superagent_chats(name) ON DELETE CASCADE,
      seq INTEGER REFERENCES watch_events(seq) ON DELETE CASCADE, reason TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(name,seq)
    );
    CREATE TABLE IF NOT EXISTS watch_superagent_chat_owed (
      name TEXT REFERENCES watch_superagent_chats(name) ON DELETE CASCADE,
      seq INTEGER REFERENCES watch_events(seq) ON DELETE CASCADE, due INTEGER NOT NULL, PRIMARY KEY(name,seq)
    );
    CREATE TABLE IF NOT EXISTS watch_superagent_chat_replacements (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL REFERENCES watch_superagent_chats(name) ON DELETE CASCADE,
      session TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
      event_id TEXT, failure TEXT, session_id TEXT
    );
    CREATE INDEX IF NOT EXISTS watch_chat_replacement_name ON watch_superagent_chat_replacements(name,id);
    CREATE TABLE IF NOT EXISTS watch_listeners (
      name TEXT PRIMARY KEY REFERENCES watch_registrations(name) ON DELETE CASCADE,
      paused INTEGER NOT NULL DEFAULT 0, last_event TEXT, last_wake INTEGER, result TEXT
    );
    CREATE TABLE IF NOT EXISTS watch_superagent_work (
      seq INTEGER PRIMARY KEY REFERENCES watch_events(seq) ON DELETE CASCADE,
      claim_name TEXT, claim_run TEXT, claimed INTEGER, lease_until INTEGER, handling_due INTEGER, handling_name TEXT,
      handled INTEGER, escalated INTEGER, escalation TEXT,
      intent TEXT, intent_by TEXT, attempt TEXT, applied INTEGER
    );
    CREATE TABLE IF NOT EXISTS watch_superagent_deliveries (
      seq INTEGER REFERENCES watch_superagent_work(seq) ON DELETE CASCADE,
      name TEXT REFERENCES watch_superagents(name) ON DELETE CASCADE, pickup INTEGER NOT NULL,
      replay INTEGER NOT NULL DEFAULT 0, offered_run TEXT, PRIMARY KEY(seq,name)
    );
    CREATE INDEX IF NOT EXISTS watch_superagent_delivery_name ON watch_superagent_deliveries(name);
    CREATE TABLE IF NOT EXISTS watch_superagent_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, superagent TEXT NOT NULL, generation TEXT, body TEXT NOT NULL, bytes INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS watch_superagent_answers (
      goal TEXT NOT NULL, outcome TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(goal,outcome)
    );
    CREATE TABLE IF NOT EXISTS watch_superagent_notes (
      id INTEGER PRIMARY KEY, name TEXT REFERENCES watch_superagents(name) ON DELETE CASCADE, time INTEGER NOT NULL,text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS watch_superagent_note_name ON watch_superagent_notes(name,id);
    CREATE TABLE IF NOT EXISTS watch_schedules (
      name TEXT PRIMARY KEY, registration TEXT NOT NULL REFERENCES watch_registrations(name) ON DELETE CASCADE,
      cron TEXT, once_at TEXT, note TEXT, paused INTEGER NOT NULL DEFAULT 0, next_run INTEGER, last_run INTEGER
    );
    CREATE INDEX IF NOT EXISTS watch_schedule_due ON watch_schedules(next_run) WHERE paused=0;
    CREATE TABLE IF NOT EXISTS watch_superagent_waking (
      name TEXT PRIMARY KEY REFERENCES watch_superagents(name) ON DELETE CASCADE,
      launcher TEXT NOT NULL, limits TEXT NOT NULL, session TEXT, epoch INTEGER NOT NULL DEFAULT 0,
      paused_reason TEXT, cooldown INTEGER, failures INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS watch_superagent_runs (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, generation TEXT NOT NULL, event TEXT NOT NULL,
      started INTEGER NOT NULL, deadline INTEGER NOT NULL, epoch INTEGER NOT NULL,
      owner_pid INTEGER NOT NULL, owner_identity TEXT NOT NULL, pid INTEGER, identity TEXT, finished INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS watch_superagent_one_run ON watch_superagent_runs(name) WHERE finished IS NULL;
    CREATE INDEX IF NOT EXISTS watch_superagent_run_times ON watch_superagent_runs(name,generation,started);
  `);
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chats') WHERE name='last_delivery'").get())
    db.exec('ALTER TABLE watch_superagent_chats ADD COLUMN last_delivery INTEGER');
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chats') WHERE name='session_id'").get())
    db.exec('ALTER TABLE watch_superagent_chats ADD COLUMN session_id TEXT');
  // The chat's CLI processes ("pid identity") when it connected from one; owner commands below them are refused.
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chats') WHERE name='process'").get())
    db.exec('ALTER TABLE watch_superagent_chats ADD COLUMN process TEXT');
  // The CLI process of the chat that is connected now. `process` also keeps outer and earlier ones, so it cannot say which chat this is (#1043).
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chats') WHERE name='own_process'").get())
    db.exec('ALTER TABLE watch_superagent_chats ADD COLUMN own_process TEXT');
  // The Herdr terminal the chat runs in, so its running workers are listed under it in the Herdr window.
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chats') WHERE name='terminal'").get())
    db.exec('ALTER TABLE watch_superagent_chats ADD COLUMN terminal TEXT');
  // How to start the chat again after Herdr lost its terminal (ReopenRecord in watch-queue.ts, #1063).
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chats') WHERE name='reopen'").get())
    db.exec('ALTER TABLE watch_superagent_chats ADD COLUMN reopen TEXT');
  // When to send a hold again that the chat was sent and has not acted on; empty once it has (#1110).
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chat_sent') WHERE name='remind_at'").get())
    db.exec(`ALTER TABLE watch_superagent_chat_sent ADD COLUMN remind_at INTEGER;
      ALTER TABLE watch_superagent_chat_sent ADD COLUMN reminders INTEGER NOT NULL DEFAULT 0;`);
  // The newest event when this chat connected: a later event in its scope that never reached it is a missed delivery (public #83).
  // A chat connected before this column existed counts from its first send, so a gap its cursor skipped since then still shows.
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chats') WHERE name='connected_through'").get())
    db.exec(`ALTER TABLE watch_superagent_chats ADD COLUMN connected_through INTEGER;
      UPDATE watch_superagent_chats AS c SET connected_through=coalesce(
        (SELECT min(seq)-1 FROM watch_superagent_chat_sent s WHERE s.name=c.name),c.cursor);`);
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chat_replacements') WHERE name='event_id'").get())
    db.exec('ALTER TABLE watch_superagent_chat_replacements ADD COLUMN event_id TEXT');
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chat_replacements') WHERE name='failure'").get())
    db.exec('ALTER TABLE watch_superagent_chat_replacements ADD COLUMN failure TEXT');
  // Codex and Copilot CLI chats are addressed by session ID, so a replacement notice keeps the previous chat's ID (#779).
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chat_replacements') WHERE name='session_id'").get())
    db.exec('ALTER TABLE watch_superagent_chat_replacements ADD COLUMN session_id TEXT');
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_waking') WHERE name='failures'").get())
    db.exec('ALTER TABLE watch_superagent_waking ADD COLUMN failures INTEGER NOT NULL DEFAULT 0');
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_listeners') WHERE name='resumed_at'").get())
    db.exec('ALTER TABLE watch_listeners ADD COLUMN resumed_at TEXT');
  // Before #691 only the owner could pause a listener, so an older pause reads as the owner's.
  for(const column of ['paused_by','paused_at'])if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_listeners') WHERE name=?").get(column))
    db.exec(`ALTER TABLE watch_listeners ADD COLUMN ${column} TEXT`);
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagents') WHERE name='adopted_pause'").get()){
    // Registrations created for an identity use its exact creation time.
    db.exec(`ALTER TABLE watch_superagents ADD COLUMN adopted_pause INTEGER;
      UPDATE watch_superagents AS a SET adopted_pause=(
        SELECT coalesce(l.paused,0) FROM watch_registrations r LEFT JOIN watch_listeners l USING(name)
        WHERE r.name=a.name AND r.created<>strftime('%Y-%m-%dT%H:%M:%fZ',a.created/1000.0,'unixepoch')
      );`);
  }
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagents') WHERE name='start_grants'").get())
    db.exec("ALTER TABLE watch_superagents ADD COLUMN start_grants TEXT NOT NULL DEFAULT '[]'");
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagents') WHERE name='owner_projects'").get())
    db.exec("ALTER TABLE watch_superagents ADD COLUMN owner_projects TEXT NOT NULL DEFAULT '[]'");
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagents') WHERE name='resume_after'").get()){
    db.exec(`ALTER TABLE watch_superagents ADD COLUMN resume_after INTEGER NOT NULL DEFAULT 0;
      UPDATE watch_superagents AS a SET resume_after=coalesce((
        SELECT max(e.seq) FROM watch_events e WHERE json_extract(e.body,'$.time')<=(
          SELECT json_extract(body,'$.time') FROM watch_superagent_log
          WHERE json_extract(body,'$.action')='pause watcher' AND json_extract(body,'$.reason')=a.name
          ORDER BY id DESC LIMIT 1
        )
      ),0) WHERE EXISTS(SELECT 1 FROM watch_listeners l WHERE l.name=a.name AND l.paused=1);`);
    db.prepare('UPDATE watch_superagent_waking SET paused_reason=NULL WHERE paused_reason IN (?,?)').run(capReasons.hourly,capReasons.daily);
    db.exec(`UPDATE watch_events SET replay_only=1 WHERE kind='escalation'
      AND json_extract(body,'$.reason')='The superagent is waiting for its minimum wake interval.';
      WITH ranked AS (
        SELECT e.seq,row_number() OVER (PARTITION BY json_extract(e.body,'$.relatedEvent')
          ORDER BY (source.owner_escalation IS e.id) DESC,e.seq) AS position
        FROM watch_events e JOIN watch_events source ON source.id=json_extract(e.body,'$.relatedEvent')
        WHERE e.kind='escalation' AND e.replay_only=0
      )
      UPDATE watch_events SET replay_only=1 WHERE seq IN (SELECT seq FROM ranked WHERE position>1);`);
  }
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_work') WHERE name='intent_by'").get()){
    db.exec(`ALTER TABLE watch_superagent_work ADD COLUMN intent_by TEXT;
      UPDATE watch_superagent_work AS w SET intent_by=coalesce((
        SELECT l.superagent FROM watch_superagent_log l JOIN watch_events e ON e.seq=w.seq
        WHERE json_extract(l.body,'$.event')=e.id AND json_extract(l.body,'$.result')='submitted'
        ORDER BY l.id DESC LIMIT 1
      ),claim_name) WHERE intent IS NOT NULL;`);
  }
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_work') WHERE name='warning_handled_at'").get())
    db.exec('ALTER TABLE watch_superagent_work ADD COLUMN warning_handled_at INTEGER');
  // A deferred hold waits on purpose for a goal to end or a time to pass, so its deadlines do not escalate (#46).
  for(const [column,type] of ([['deferred_at','INTEGER'],['deferred_by','TEXT'],['deferred_reason','TEXT'],['deferred_goal','TEXT'],['deferred_until','INTEGER']] as [string,string][]))
    if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_work') WHERE name=?").get(column))
      db.exec(`ALTER TABLE watch_superagent_work ADD COLUMN ${column} ${type}`);
  for(const column of ['resolution','displaced_claim'])if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_work') WHERE name=?").get(column))
    db.exec(`ALTER TABLE watch_superagent_work ADD COLUMN ${column} TEXT`);
  // The holds and questions each chat heard of and was not yet told are over. An older Crucible leaves the table alone.
  // Created once, so what ended before this table existed is never announced.
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='watch_superagent_chat_told'").get())db.exec(`
    CREATE TABLE watch_superagent_chat_told (
      name TEXT REFERENCES watch_superagent_chats(name) ON DELETE CASCADE,
      seq INTEGER REFERENCES watch_events(seq) ON DELETE CASCADE, acted INTEGER, PRIMARY KEY(name,seq)
    );
    INSERT INTO watch_superagent_chat_told(name,seq) SELECT s.name,s.seq FROM watch_superagent_chat_sent s
      JOIN watch_events e USING(seq) JOIN watch_superagent_work w USING(seq) WHERE e.kind='needs-owner' AND w.handled IS NULL
      AND NOT EXISTS (SELECT 1 FROM watch_superagent_chat_filtered f WHERE f.name=s.name AND f.seq=s.seq);`);
}

function identity(row:Row,now:number):SuperagentIdentity {
  const paused=!!row.paused;
  const permissions:SuperagentPermission[]=(JSON.parse(row.permissions) as SuperagentPermission[])
    .filter(permission=>permission!=='start'&&permission!=='owner'&&superagentPermissions.includes(permission));
  const startGrants=JSON.parse(row.start_grants??'[]') as ProjectStartGrant[];
  const ownerProjects=JSON.parse(row.owner_projects??'[]') as string[];
  if(startGrants.length)permissions.push('start');
  if(ownerProjects.length)permissions.push('owner');
  return {name:row.name,tool:row.tool,createdBy:'owner',createdAt:iso(row.created),permissions,
    ...(startGrants.length?{startGrants}:{}),...(ownerProjects.length?{ownerProjects}:{}),
    ...(row.adopted_pause!=null?{adopted:true}:{}),
    ...(paused?{pause:{by:row.paused_by??'owner',at:row.paused_at??null}}:{}),
    listening:!paused&&row.heartbeat!==null&&now>=row.heartbeat&&now-row.heartbeat<row.listening,lastHeartbeat:time(row.heartbeat),
    pickupMs:row.pickup,handlingMs:row.handling,leaseMs:row.lease,listeningMs:row.listening};
}

export function inspectSuperagents(db:DatabaseSync,now=Date.now()){
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='watch_superagents'").get())return [];
  return db.prepare(`SELECT o.*,${listenerColumns(db)} FROM watch_superagents o LEFT JOIN watch_listeners l USING(name) ORDER BY o.name`).all()
    .map(row=>identity(row as unknown as Row,now));
}

/** Read-only inspection can meet a queue from before #691, whose listener rows lack who paused them. */
function listenerColumns(db:DatabaseSync){
  return db.prepare("SELECT 1 FROM pragma_table_info('watch_listeners') WHERE name='paused_by'").get()?'l.paused,l.paused_by,l.paused_at':'l.paused';
}

export class SuperagentQueue {
  private readonly db:DatabaseSync;
  private readonly transact:Transact;

  private readonly output:ReturnType<typeof reportOutput>;
  private readonly emitEscalation:SuperagentEscalation;
  private readonly closeAtPickup?: (event:WatchEvent,now:number)=>boolean;
  private readonly emit?: (candidate:WatchCandidate,time:string)=>void;
  /** The deliberate installation-wide pause (public #60), supplied by the queue that knows the state directory. */
  pauseSource?:()=>{since:string}|undefined;
  constructor(db:DatabaseSync,transact:Transact,output:ReturnType<typeof reportOutput>,
    emitEscalation:SuperagentEscalation,closeAtPickup?:(event:WatchEvent,now:number)=>boolean,
    emit?: (candidate:WatchCandidate,time:string)=>void){
    this.db=db;
    this.transact=transact;
    this.output=output;
    this.emitEscalation=emitEscalation;
    this.closeAtPickup=closeAtPickup;
    this.emit=emit;
  }

  credential(name:string){
    const row=this.db.prepare(`SELECT o.*,${listenerColumns(this.db)} FROM watch_superagents o LEFT JOIN watch_listeners l USING(name)
      WHERE o.name=?`).get(name) as Row|undefined;
    if(!row)throw Error('No superagent is installed with that name.');
    return row;
  }

  bindSkill(name:string,credential:string,skill:string,digest:string){
    if(!this.db.prepare('UPDATE watch_superagents SET skill=?,skill_digest=? WHERE name=? AND credential=?')
      .run(skill,digest,name,credential).changes)throw Error('The superagent identity changed while refreshing its skill.');
  }

  install(input:SuperagentInstall,now:number,adopted:boolean){
    this.db.prepare(`INSERT INTO watch_superagents(name,tool,created,token_hash,credential,skill,skill_digest,permissions,pickup,handling,lease,listening,adopted_pause)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(input.name,input.tool,now,input.tokenHash,input.credential,input.skill??null,input.skillDigest??null,
        JSON.stringify(defaultSuperagentPermissions),input.pickupMs,input.handlingMs,input.leaseMs,input.listeningMs,adopted?Number(this.paused(input.name)):null);
    if(input.launcher)this.db.prepare('INSERT INTO watch_superagent_waking(name,launcher,limits) VALUES (?,?,?)')
      .run(input.name,JSON.stringify(input.launcher),JSON.stringify(wakeLimits(wakeDefaults,input.wakeLimits??{})));
    this.recordPauseBoundary(input.name);
    this.refreshOffers(input.name,now+input.pickupMs);
    if(input.dailyCheck){
      const cron='0 9 * * *',name=input.name.slice(0,67)+' health check';
      this.insertSchedule({name,registration:input.name,cron,note:'Review Crucible health.'},nextCronTime(cron,now),'owner',now);
    }
    this.append({superagent:'owner',action:'install superagent',reason:input.name,result:'ok'},now);
    return this.get(input.name,now);
  }

  isSuperagent(name:string){return !!this.db.prepare('SELECT 1 FROM watch_superagents WHERE name=?').get(name);}

  requiresWatchCredential(name:string){
    return !!this.db.prepare('SELECT 1 FROM watch_superagents WHERE name=? AND adopted_pause IS NULL').get(name);
  }

  hasSuperagents(){return !!this.db.prepare('SELECT 1 FROM watch_superagents LIMIT 1').get();}

  get(name:string,now=Date.now()):SuperagentIdentity {
    const view=identity(this.credential(name),now);
    const waking=this.waking(name,now);
    return waking?{...view,waking}:view;
  }

  authenticate(state:string,name:string,token:string|undefined,run?:string):SuperagentActor {
    const row=this.db.prepare('SELECT token_hash,credential FROM watch_superagents WHERE name=?').get(name) as
      Pick<Row,'token_hash'|'credential'>|undefined;
    if(!row)throw superagentNotInstalled(name);
    const actual=Buffer.from(row.token_hash,'hex');
    if(token===undefined||!bearerPattern.test(token)||actual.length!==32||!timingSafeEqual(actual,Buffer.from(hashSuperagentToken(token),'hex'))){
      const tokenFile=superagentTokenFile(state,row.credential);
      if(token!==undefined&&(token===tokenFile||isTokenFilePath(token)))throw new SuperagentTokenPathError(name,token);
      const reason=token===undefined?'is not set':'is set but does not match the registration';
      throw Error(`Superagent authentication failed for "${name}". CRUCIBLE_SUPERAGENT_TOKEN ${reason}.`+
        ` Load it from the token file ${tokenFile}.`);
    }
    if(run!==undefined&&!superagentRun.test(run))throw Error('CRUCIBLE_SUPERAGENT_RUN must be a UUID for the current superagent session.');
    return {name,run,credential:row.credential};
  }

  assertActor(actor:SuperagentActor){
    const current=this.credential(actor.name);
    if(actor.credential&&current.credential!==actor.credential)throw Error('The superagent identity changed. Load its current credential.');
    if(actor.run&&this.db.prepare('SELECT 1 FROM watch_superagent_runs WHERE id=? AND name=? AND finished IS NOT NULL').get(actor.run,actor.name))
      throw Error('This superagent wake run has ended.');
    return current;
  }

  permissions(name:string,grant:SuperagentPermission[],revoke:SuperagentPermission[],
    start?:{project:string;snapshot?:ProjectStartGrant},now=Date.now()):SuperagentPermission[]{
    const unknown=[...grant,...revoke].find(p=>!superagentPermissions.includes(p));
    if(unknown!==undefined)
      throw Error(`Unknown permission "${unknown}". Choose permissions from ${superagentPermissions.join(', ')}.`);
    const grantStart=grant.includes('start')&&!revoke.includes('start'),changeStart=grantStart||revoke.includes('start');
    if(changeStart&&!start?.project)throw Error('Choose --project <id> when changing the start grant.');
    if(grantStart&&start?.snapshot?.project!==start?.project)throw Error('The start grant needs the approved project configuration.');
    return this.transact(()=>this.applyPermissions(name,grant,revoke,start,now));
  }

  /**
   * The identity's own change under owner authority (public #67): grants or re-approves its start grant for one project and/or changes its own
   * permissions, with the reason on the record. Checked again here, whatever the caller verified: the project must be one the identity
   * holds owner authority for; `owner` is changed through the owner's path instead (#929). Permissions are global, so the
   * identity changes permissions other than start only when its owner authority covers its whole scope: `*`, or exactly its one project.
   */
  selfApprove(name:string,change:{project:string;grant:SuperagentPermission[];revoke:SuperagentPermission[];reason:string;snapshot?:ProjectStartGrant;
    startDetail?:string},now=Date.now()){
    const {project,grant,revoke,reason,snapshot,startDetail}=change;
    const forbidden=[...grant,...revoke].find(permission=>permission==='owner'||!superagentPermissions.includes(permission));
    if(forbidden!==undefined)throw Error(`Only the owner can change ${forbidden}.`);
    return this.transact(()=>{
      const current=identity(this.credential(name),now),projects=current.ownerProjects??[];
      if(!projects.includes(project)&&!projects.includes(allProjects))
        throw Error(`Missing permission 'owner' for project ${project}. The owner can grant it with crucible superagent permissions ${name} --grant owner --project ${project}.`);
      const grantStart=grant.includes('start')&&!revoke.includes('start'),revokeStart=revoke.includes('start');
      // `manage` pauses and resumes any superagent, so it acts across identities and projects: owner authority for one project never covers it.
      const crossProject=grant.find(permission=>globalPermissions.includes(permission));
      if(crossProject&&!projects.includes(allProjects))
        throw Error(`${crossProject} acts across identities and projects, so an identity cannot grant it to itself with owner authority for ${projects.map(item=>item===allProjects?'all projects':item).join(', ')}. `+
          `${name} widens its owner authority to all projects itself (crucible superagent permissions ${name} --grant owner --as ${name}), or the owner grants ${crossProject}.`);
      const others=[...grant,...revoke].filter(permission=>permission!=='start');
      const scope=JSON.parse(String(this.db.prepare('SELECT document FROM watch_registrations WHERE name=?').get(name)!.document));
      if(others.length&&!projects.includes(allProjects)&&(scope.goal||scope.project!==project||projects.some(item=>item!==project)))
        throw Error(`Permissions are global, so an identity changes its own permissions other than start only when its owner authority covers its whole scope. `+
          `${name} is scoped to ${scope.project?`project ${scope.project}${scope.goal?` goal ${scope.goal}`:''}`:'every project'} and holds owner authority for ${projects.map(item=>item===allProjects?'all projects':item).join(', ')}. `+
          `${name} widens it itself with crucible superagent permissions ${name} --grant owner --as ${name} (all projects), or the owner scopes ${name} to project ${project} alone.`);
      let startGrants=current.startGrants??[];
      const replaced=startGrants.find(item=>item.project===project)?.checksHash;
      const rows:SuperagentAction[]=[];
      if(grantStart||revokeStart){
        if(grantStart&&snapshot?.project!==project)throw Error('The start grant needs the approved project configuration.');
        // A start grant admits goals the identity then follows, so it stays inside the listening scope, as the owner's path requires (public #84).
        if(grantStart&&(scope.goal||scope.project&&scope.project!==project))
          throw Error(`That project is outside ${name}'s listening scope (${scope.project?`project ${scope.project}${scope.goal?` goal ${scope.goal}`:''}`:'a goal'}). `+
            `Widen it first with crucible superagent scope ${name} --project ${project}${scope.goal?' --any-goal':''} --as ${name}, or --all-projects.`);
        startGrants=startGrants.filter(item=>item.project!==project);
        if(grantStart){
          startGrants.push(snapshot!);
          this.closeStaleGrantNotices(name,snapshot!,replaced,name,now);
        }
        rows.push(this.append({superagent:name,action:'self-approve start',reason,
          decision:`Project ${project}\n${grantStart?startDetail??'Re-approved':'Revoked its own start grant'}`,result:'ok'},now));
      }
      const stored=(JSON.parse(String(this.db.prepare('SELECT permissions FROM watch_superagents WHERE name=?').get(name)!.permissions)) as SuperagentPermission[])
        .filter(permission=>permission!=='start'&&permission!=='owner');
      const next=[...new Set([...stored,...grant])].filter(permission=>permission!=='start'&&!revoke.includes(permission));
      if(others.length){
        rows.push(this.append({superagent:name,action:'self-change permissions',reason,
          decision:`Project ${project}\nWas: ${stored.join(', ')||'none'}\nNow: ${next.join(', ')||'none'}`,result:'ok'},now));
      }
      this.db.prepare('UPDATE watch_superagents SET permissions=?,start_grants=? WHERE name=?').run(JSON.stringify(next),JSON.stringify(startGrants),name);
      return rows;
    });
  }

  /** Notice lines for self-approvals the owner has not yet marked handled; a record, not a gate. The dashboard and the watcher both show them (public #67). */
  selfApprovalNotices():string[]{return this.selfApprovalNoticeFacts().map(item=>item.text);}
  /** Each notice with the one project it is about; '' where it is about several, all or none. */
  selfApprovalNoticeFacts():{text:string;project:string}[]{
    // Handled notices are left out before the limit, so a burst of new ones never hides an older unhandled one (#929).
    const rows=this.db.prepare(`SELECT id,superagent,body FROM watch_superagent_log WHERE json_extract(body,'$.action') IN (${selfApprovalActions.map(()=>'?').join(',')})
      AND NOT EXISTS (SELECT 1 FROM watch_meta WHERE key='selfapprove-ack:'||watch_superagent_log.id)
      ORDER BY id DESC LIMIT 20`).all(...selfApprovalActions) as {id:number;superagent:string;body:string}[];
    return rows.map(row=>{
      const body=JSON.parse(row.body) as SuperagentAction,project=/^Project (.*)$/m.exec(body.decision??'')?.[1]??'a project',weakened=/^Weakened: (.*)$/m.exec(body.decision??'')?.[1];
      const one=/^Project (\S+)$/m.exec((body.action==='act as owner'?body.reason:body.decision)??'')?.[1]??'';
      const notice=(text:string)=>({text,project:one});
      if(body.action==='act as owner')
        return notice(`Action log entry #${row.id}: Superagent ${row.superagent} used owner authority: ${body.decision??'an owner command'}. Review it in the action log on the Superagent page, then mark this notice handled with crucible notify handled.`);
      return notice(`Action log entry #${row.id}: Superagent ${row.superagent} used owner authority: ${body.action==='self-approve start'?(/^First start grant$/m.test(body.decision??'')?'granted itself a start grant':'re-approved its own start grant'):'changed its own permissions'} for ${project}. `+
        (weakened?`Checks weakened: ${weakened}. `:'')+`Review it in the action log on the Superagent page, then mark this notice handled with crucible notify handled.`);
    });
  }

  /**
   * Replaces a project's start grant with its current approved snapshot, only while the stored grant is still `previous`, when the
   * only change is the bootstrap checks carried over from the project's own delivered setup ticket (#42). The replaced checks hash
   * stays in `carried`, so a goal admitted under it still counts as admitted by this grant.
   */
  carryStartGrant(name:string,previous:ProjectStartGrant,next:ProjectStartGrant,now=Date.now()):boolean{
    return this.transact(()=>{
      const grants=identity(this.credential(name),now).startGrants??[];
      const current=grants.find(item=>item.project===previous.project);
      if(!current||current.checksHash!==previous.checksHash||current.permissionsHash!==previous.permissionsHash||!current.bootstrap)return false;
      // Only the checks move: a grant whose repository, target or worker permissions differ is never replaced here.
      if(next.project!==current.project||next.repo!==current.repo||next.target!==current.target||next.permissionsHash!==current.permissionsHash)return false;
      const carried={...next,carried:[...new Set([...current.carried??[],current.checksHash])]};
      this.db.prepare('UPDATE watch_superagents SET start_grants=? WHERE name=?')
        .run(JSON.stringify(grants.map(item=>item===current?carried:item)),name);
      this.append({superagent:name,action:'carry start grant',reason:`${name} · ${previous.project}`,
        decision:`Checks ${previous.checksHash} -> ${next.checksHash}: the project's own delivered setup ticket declared them`,result:'ok'},now);
      return true;
    });
  }

  /**
   * Changes permissions and sets owner authority to exactly these projects (`*` for every project) in one transaction,
   * so a refused project leaves everything as it was (#828, dashboard).
   */
  setPermissionsAndOwnerProjects(name:string,grant:SuperagentPermission[],revoke:SuperagentPermission[],projects:string[],now=Date.now()){
    const perProject=['start','owner'];
    if([...grant,...revoke].some(p=>perProject.includes(p)||!superagentPermissions.includes(p)))
      throw Error('Choose permissions from '+superagentPermissions.filter(p=>!perProject.includes(p)).join(', ')+'.');
    return this.transact(()=>{
      this.applyPermissions(name,grant,revoke,undefined,now);
      const current=identity(this.credential(name),now).ownerProjects??[],wanted=[...new Set(projects)];
      for(const project of wanted.filter(item=>!current.includes(item)))this.applyPermissions(name,['owner'],[],{project},now);
      for(const project of current.filter(item=>!wanted.includes(item)))this.applyPermissions(name,[],['owner'],{project},now);
      return identity(this.credential(name),now).permissions;
    });
  }

  private applyPermissions(name:string,grant:SuperagentPermission[],revoke:SuperagentPermission[],
    start:{project:string;snapshot?:ProjectStartGrant}|undefined,now:number):SuperagentPermission[]{
    const grantStart=grant.includes('start')&&!revoke.includes('start'),changeStart=grantStart||revoke.includes('start');
    const grantOwner=grant.includes('owner')&&!revoke.includes('owner'),changeOwner=grantOwner||revoke.includes('owner');
    {
      const current=identity(this.credential(name),now);
      if(!grant.length&&!revoke.length)return current.permissions;
      const next=[...new Set([...current.permissions,...grant])].filter(permission=>permission!=='start'&&permission!=='owner'&&!revoke.includes(permission));
      let ownerProjects=current.ownerProjects??[];
      if(changeOwner){
        // Owner authority covers one project, or every project without --project. Revoking without --project removes all of it.
        const project=start?.project;
        ownerProjects=project===undefined&&!grantOwner?[]:ownerProjects.filter(item=>item!==(project??allProjects));
        // Owner authority is what the identity may do, separate from its listening scope (what reaches it), so it never needs a wider scope (public #84).
        if(grantOwner)ownerProjects=[...ownerProjects,project??allProjects];
        this.db.prepare('UPDATE watch_superagents SET owner_projects=? WHERE name=?').run(JSON.stringify(ownerProjects),name);
        if(!grantOwner)this.leaveUncovered(name,ownerProjects,now);
        this.append({superagent:'owner',action:grantOwner?'grant owner':'revoke owner',
          reason:`${name} · ${project===undefined||project===allProjects?'all projects':project}`,
          decision:ownerProjects.map(item=>item===allProjects?'all projects':item).join(', ')||'none',result:'ok'},now);
      }
      let startGrants=current.startGrants??[];
      if(changeStart&&start){
        const {project,snapshot}=start,replaced=startGrants.find(item=>item.project===project)?.checksHash;
        startGrants=startGrants.filter(item=>item.project!==project);
        if(grantStart&&snapshot){
          const row=this.db.prepare('SELECT document FROM watch_registrations WHERE name=?').get(name)!;
          const scope=JSON.parse(String(row.document));
          if(scope.goal||scope.project&&scope.project!==project)throw Error('That project is outside this superagent’s start scope.');
          startGrants.push(snapshot);
          this.closeStaleGrantNotices(name,snapshot,replaced,'owner',now);
        }
        this.append({superagent:'owner',action:grantStart?'grant start':'revoke start',reason:`${name} · ${project}`,
          decision:grantStart?`Checks ${snapshot!.checksHash}\nWorker permissions ${snapshot!.permissionsHash}`:undefined,result:'ok'},now);
      }
      this.db.prepare('UPDATE watch_superagents SET permissions=?,start_grants=? WHERE name=?').run(JSON.stringify(next),JSON.stringify(startGrants),name);
      if([...grant,...revoke].some(permission=>permission!=='start'&&permission!=='owner'))
        this.append({superagent:'owner',action:'change superagent permissions',reason:name,decision:next.join(', '),result:'ok'},now);
      return [...next,...startGrants.length?['start' as const]:[],...ownerProjects.length?['owner' as const]:[]];
    }
  }

  /**
   * After a revoke of owner authority, the identity's unhandled events, offers and claims that lie outside both its listening scope and
   * the owner authority it keeps leave it, as a scope narrowing does: it keeps no reach a revoke took away (public #84).
   */
  private leaveUncovered(name:string,owned:string[],now:number){
    if(owned.includes(allProjects))return;
    const scope=JSON.parse(String(this.db.prepare('SELECT document FROM watch_registrations WHERE name=?').get(name)?.document??'{}')) as {project?:string;goal?:string};
    const rows=this.db.prepare(`SELECT e.seq,e.project,e.goal,e.recipient FROM watch_events e WHERE
        EXISTS (SELECT 1 FROM watch_pending_holds p WHERE p.name=$name AND p.seq=e.seq)
        OR EXISTS (SELECT 1 FROM watch_superagent_deliveries d LEFT JOIN watch_superagent_work w USING(seq) WHERE d.name=$name AND d.seq=e.seq AND w.handled IS NULL)
        OR EXISTS (SELECT 1 FROM watch_superagent_work w WHERE w.seq=e.seq AND w.claim_name=$name)`).all({$name:name}) as {seq:number;project:string|null;goal:string|null;recipient:string|null}[];
    // An event addressed to the identity stays its own whatever the scope, as the scope rule itself says (eventScope in watch-queue.ts).
    const leaving=rows.filter(row=>row.recipient!==name&&(!!scope.project&&scope.project!==row.project||!!scope.goal&&scope.goal!==row.goal)&&
      !(row.project!==null&&owned.includes(row.project))).map(row=>Number(row.seq));
    if(leaving.length)this.leaveEvents(name,leaving,now);
  }

  require(name:string,permission:SuperagentPermission,action:string=permission,event?:string,now=Date.now(),who?:string){
    if(this.get(name,now).permissions.includes(permission))return;
    this.refuse(name,action,`Missing permission '${permission}'. The owner can run: crucible superagent permissions ${name} --grant ${permission}.`+
      (who?' '+who:''),event,now);
  }

  refuse(name:string,action:string,reason:string,event?:string,now=Date.now()):never {
    this.record({superagent:name,action,event,reason,result:'refused'},now);
    throw Error(reason);
  }

  paused(name:string){return !!this.db.prepare('SELECT paused FROM watch_listeners WHERE name=?').get(name)?.paused;}

  /**
   * Pauses or resumes a listener. `by` is who asked: `owner` (terminal or dashboard) or the superagent identity holding `manage`.
   * Only the owner's resume also lifts a wake safety stop (run too long, launcher failures), or one an identity with owner authority for all projects runs as the owner (#929).
   * Returns false when the listener was already in that state.
   */
  pause(name:string,paused:boolean,now=Date.now(),by='owner'){
    return this.transact(()=>{
      if(!this.db.prepare('SELECT 1 FROM watch_registrations WHERE name=?').get(name))throw Error('No watcher is registered with that name.');
      const owner=by==='owner',autoPaused=owner&&this.wakeConfig(name)?.paused_reason;
      if(this.paused(name)===paused&&(paused||!autoPaused))return false;
      if(!paused){
        this.db.prepare("UPDATE watch_registrations SET history_through=(SELECT value FROM watch_meta WHERE key='tail') WHERE name=?").run(name);
        this.db.prepare(`INSERT OR IGNORE INTO watch_priority_reads(name,seq)
          SELECT r.name,e.seq FROM watch_registrations r JOIN watch_events e ON e.seq>r.cursor
          WHERE r.name=? AND e.kind='goal-ended' AND e.replay_only=0`).run(name);
        this.db.prepare(`DELETE FROM watch_superagent_deliveries WHERE name=? AND offered_run IS NULL
          AND seq IN (SELECT seq FROM watch_events WHERE kind='goal-ended')`).run(name);
        // The chat is sent the endings it was owed before the pause; their time to reach it starts again (public #83).
        this.db.prepare('UPDATE watch_superagent_chat_owed SET due=max(due,?) WHERE name=?').run(now+chatEndingOwedMs,name);
      }
      this.settleRegistration(name,now);
      this.db.prepare(`INSERT INTO watch_listeners(name,paused,resumed_at,paused_by,paused_at) VALUES (?,?,?,?,?)
        ON CONFLICT(name) DO UPDATE SET paused=excluded.paused,resumed_at=coalesce(excluded.resumed_at,resumed_at),
          paused_by=excluded.paused_by,paused_at=excluded.paused_at`)
        .run(name,Number(paused),paused?null:iso(now),paused?by:null,paused?iso(now):null);
      if(this.isSuperagent(name)){
        if(paused)this.recordPauseBoundary(name);
        else this.refreshOffers(name,now+this.credential(name).pickup);
      }
      if(!paused&&owner)this.db.prepare('UPDATE watch_superagent_waking SET paused_reason=NULL,failures=0 WHERE name=?').run(name);
      this.append({superagent:by,action:paused?'pause watcher':'resume watcher',reason:name,result:'ok'},now);
      return true;
    });
  }

  removing(name:string,now=Date.now()){
    this.settleRegistration(name,now);
    for(const row of this.db.prepare('SELECT e.id FROM watch_superagent_work w JOIN watch_events e USING(seq) WHERE claim_name=?').all(name))
      this.abandonClaim(String(row.id),now,true);
    this.append({superagent:'owner',action:'remove superagent',reason:name,result:'ok'},now);
  }

  wake(name:string,event:string,now:number,result:string){
    this.db.prepare(`INSERT INTO watch_listeners(name,last_event,last_wake,result) VALUES (?,?,?,?)
      ON CONFLICT(name) DO UPDATE SET last_event=excluded.last_event,last_wake=excluded.last_wake,result=excluded.result`).run(name,event,now,result);
  }

  private wakeConfig(name:string){
    return this.db.prepare('SELECT * FROM watch_superagent_waking WHERE name=?').get(name) as WakeRow|undefined;
  }

  activeWakes(){
    return this.db.prepare('SELECT * FROM watch_superagent_runs WHERE finished IS NULL').all() as WakeRun[];
  }

  private activeWake(name:string){
    return this.db.prepare('SELECT * FROM watch_superagent_runs WHERE name=? AND finished IS NULL').get(name) as WakeRun|undefined;
  }

  canWake(name:string,now:number){
    const config=this.wakeConfig(name);
    return !!config&&!config.paused_reason&&(config.cooldown===null||config.cooldown<=now)&&!this.paused(name)&&!this.activeWake(name);
  }

  private waking(name:string,now:number):Waking|undefined {
    const config=this.wakeConfig(name);
    if(!config)return;
    const active=this.activeWake(name);
    return {limits:JSON.parse(config.limits),session:config.session,pausedReason:config.paused_reason,
      cooldownUntil:config.cooldown!==null&&config.cooldown>now?iso(config.cooldown):null,
      ...(active?{run:{event:active.event,started:iso(active.started),deadline:iso(active.deadline)}}:{})};
  }

  setWakeLimits(name:string,updates:Partial<WakeLimits>,now=Date.now()){
    return this.transact(()=>{
      const config=this.wakeConfig(name);
      if(!config)throw Error('This superagent has no automatic launcher.');
      const limits=wakeLimits(JSON.parse(config.limits),updates);
      if(Object.keys(updates).length){
        this.db.prepare('UPDATE watch_superagent_waking SET limits=?,cooldown=NULL WHERE name=?').run(JSON.stringify(limits),name);
        this.append({superagent:'owner',action:'change wake limits',reason:name,decision:JSON.stringify(limits),result:'ok'},now);
      }
      return limits;
    });
  }

  /** The folder of the launcher that wakes the identity, when it has one. */
  launcherFolder(name:string):string|undefined{
    const config=this.wakeConfig(name);
    return config&&(JSON.parse(config.launcher) as SuperagentLauncher).cwd;
  }

  /**
   * The owner installed the superagent again with a launcher: from now on it is woken with this one (#1090). A pause ends, and a run that
   * still goes on with the old launcher no longer counts against this one (finishWake). Returns the reason of the pause that ended.
   * Runs inside the queue's transaction (WatchQueue.changeSuperagentLauncher).
   */
  setLauncher(name:string,launcher:SuperagentLauncher,limits:Partial<WakeLimits>={},now=Date.now()):string|undefined{
    const config=this.wakeConfig(name),text=JSON.stringify(launcher);
    if(!config)this.db.prepare('INSERT INTO watch_superagent_waking(name,launcher,limits) VALUES (?,?,?)').run(name,text,JSON.stringify(wakeLimits(wakeDefaults,limits)));
    else{
      // A session belongs to the folder it was opened in.
      const moved=(JSON.parse(config.launcher) as SuperagentLauncher).cwd!==launcher.cwd;
      this.db.prepare(`UPDATE watch_superagent_waking SET launcher=?,limits=?,failures=0,paused_reason=NULL,cooldown=NULL${moved?',session=NULL,epoch=epoch+1':''} WHERE name=?`)
        .run(text,JSON.stringify(wakeLimits(JSON.parse(config.limits),limits)),name);
    }
    if(config?.launcher!==text){
      const active=this.activeWake(name);
      if(active)this.setMetaValue('launcher-replaced-during:'+name,active.id);
      this.append({superagent:'owner',action:'change launcher',reason:name,result:'ok'},now);
    }
    return config?.paused_reason??undefined;
  }

  resetSession(name:string,now=Date.now()){
    this.transact(()=>{
      if(!this.db.prepare('UPDATE watch_superagent_waking SET session=NULL,epoch=epoch+1 WHERE name=?').run(name).changes)
        throw Error('This superagent has no automatic launcher.');
      this.append({superagent:'owner',action:'reset standing session',reason:name,result:'ok'},now);
    });
  }

  private wakeBudget(name:string,credential:string,limits:WakeLimits,now:number){
    const {daily,hourly,latest}=this.db.prepare(`SELECT count(*) daily,
      count(*) FILTER (WHERE started>?) hourly,max(started) latest
      FROM watch_superagent_runs WHERE name=? AND generation=? AND started>?`).get(now-hour,name,credential,now-day)!;
    const expires=(count:number,limit:number,window:number)=>{
      if(count<limit)return now;
      const row=this.db.prepare(`SELECT started FROM watch_superagent_runs
        WHERE name=? AND generation=? AND started>? ORDER BY started DESC LIMIT 1 OFFSET ?`)
        .get(name,credential,now-window,limit-1)!;
      return Number(row.started)+window;
    };
    const hourlyUntil=expires(Number(hourly),limits.runsPerHour,hour);
    const dailyUntil=expires(Number(daily),limits.runsPerDay,day);
    const capUntil=Math.max(hourlyUntil,dailyUntil);
    const cap: keyof typeof capReasons|undefined=capUntil>now?(dailyUntil>=hourlyUntil?'daily':'hourly'):undefined;
    return {cap,capUntil,intervalUntil:latest===null?now:Number(latest)+limits.minIntervalMs};
  }

  private canWakeBefore(name:string,credential:string,now:number,pickup:number){
    const config=this.wakeConfig(name);
    if(!config||config.paused_reason||this.paused(name)||this.activeWake(name))return false;
    const {cap,intervalUntil}=this.wakeBudget(name,credential,JSON.parse(config.limits),now);
    return !cap&&Math.max(now,config.cooldown??now,intervalUntil)<pickup;
  }

  reserveWake(name:string,event:WatchEvent,now:number,owner:WakeOwner,escalate:SuperagentEscalation):WakeAdmission|undefined {
    const config=this.wakeConfig(name);
    if(!config||config.paused_reason||this.paused(name)||this.activeWake(name))return;
    this.settleEventDeadlines(event.id,now);
    const {tool,credential}=this.credential(name),limits=JSON.parse(config.limits) as WakeLimits;
    const {cap,capUntil,intervalUntil}=this.wakeBudget(name,credential,limits,now);
    if(cap){
      this.db.prepare('UPDATE watch_superagent_waking SET cooldown=? WHERE name=?').run(Math.max(capUntil,intervalUntil),name);
      escalate(event,name,capReasons[cap],now);
      return;
    }
    if(now<intervalUntil){
      this.db.prepare('UPDATE watch_superagent_waking SET cooldown=? WHERE name=?').run(intervalUntil,name);
      return;
    }
    const run:WakeRun={id:randomUUID(),name,generation:credential,event:event.id,started:now,deadline:now+limits.maxRunMs,
      epoch:config.epoch,owner_pid:owner.pid,owner_identity:owner.identity,pid:null,identity:null};
    this.db.prepare(`INSERT INTO watch_superagent_runs(id,name,generation,event,started,deadline,epoch,owner_pid,owner_identity)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(run.id,name,credential,event.id,now,run.deadline,run.epoch,owner.pid,owner.identity);
    this.db.prepare('UPDATE watch_superagent_waking SET cooldown=NULL WHERE name=?').run(name);
    this.wake(name,event.id,now,'starting');
    return {run,launcher:JSON.parse(config.launcher),session:config.session,tool};
  }

  wakeCurrent(run:WakeRun){
    return this.db.prepare('SELECT credential FROM watch_superagents WHERE name=?').get(run.name)?.credential===run.generation;
  }

  bindWake(run:WakeRun,pid:number,identity:string){
    if(!this.wakeCurrent(run)||this.paused(run.name)||this.activeWake(run.name)?.id!==run.id)return false;
    this.settleEventDeadlines(run.event,Date.now());
    return !!this.db.prepare(`UPDATE watch_superagent_runs SET pid=?,identity=?
      WHERE id=? AND finished IS NULL AND pid IS NULL`).run(pid,identity,run.id).changes;
  }

  wakeSession(run:WakeRun,session:string,now:number){
    if(!superagentRun.test(session))return;
    this.transact(()=>{
      if(!this.wakeCurrent(run)||this.activeWake(run.name)?.id!==run.id)return;
      this.settleEventDeadlines(run.event,now);
      this.db.prepare('UPDATE watch_superagent_waking SET session=? WHERE name=? AND epoch=?').run(session,run.name,run.epoch);
      this.db.prepare('UPDATE watch_superagents SET heartbeat=max(coalesce(heartbeat,?),?) WHERE name=?').run(now,now,run.name);
      this.wake(run.name,run.event,run.started,'running');
    });
  }

  offered(name:string,seq:number,run:string|undefined,now=Date.now()){
    if(!run||this.activeWake(name)?.id!==run)return false;
    this.settleDeadlines(seq,now);
    this.db.prepare('UPDATE watch_superagent_deliveries SET offered_run=? WHERE name=? AND seq=?').run(run,name,seq);
    return true;
  }

  finishWake(run:WakeRun,result:WakeResult,now:number,escalate:SuperagentEscalation,reason?:string){
    this.settleRegistration(run.name,now);
    this.settleEventDeadlines(run.event,now);
    if(!this.db.prepare('UPDATE watch_superagent_runs SET finished=? WHERE id=? AND finished IS NULL').run(now,run.id).changes)return;
    for(const {id} of this.db.prepare('SELECT e.id FROM watch_superagent_work w JOIN watch_events e USING(seq) WHERE claim_name=? AND claim_run=?').all(run.name,run.id))
      this.abandonClaim(String(id),now,true);
    this.db.prepare(`UPDATE watch_superagent_deliveries SET offered_run=NULL,replay=(replay OR ?)
      WHERE name=? AND offered_run=?`).run(Number(result!=='finished'),run.name,run.id);
    if(!this.wakeCurrent(run))return;
    this.wake(run.name,run.event,run.started,result);
    this.append({superagent:'system',event:run.event,action:'superagent wake',reason:run.name,result,...(result==='failed'&&reason?{decision:reason}:{})},now);
    // The owner corrected the launcher while this run still used the old one: its end says nothing about the new one (#1090).
    if(this.metaValue('launcher-replaced-during:'+run.name)===run.id)return;
    if(result==='timed-out')this.pauseWake(run.name,this.event(run.event,undefined,now).event,'The superagent exceeded its maximum run duration and was stopped.',now,escalate);
    if(result==='finished')this.db.prepare('UPDATE watch_superagent_waking SET failures=0 WHERE name=?').run(run.name);
    if(result==='failed'||result==='interrupted'){
      const failures=this.db.prepare('UPDATE watch_superagent_waking SET failures=failures+1 WHERE name=? RETURNING failures').get(run.name);
      if(Number(failures?.failures)>=wakeFailureLimit)
        this.pauseWake(run.name,this.event(run.event,undefined,now).event,`The superagent launcher reached ${wakeFailureLimit} consecutive wake failures.${reason?' '+reason:''}`,now,escalate);
    }
  }

  private pauseWake(name:string,event:WatchEvent,reason:string,now:number,escalate:SuperagentEscalation){
    this.db.prepare('UPDATE watch_superagent_waking SET paused_reason=?,cooldown=NULL WHERE name=?').run(reason,name);
    this.append({superagent:'system',event:event.id,action:'pause waking',decision:reason,reason:name,result:'paused'},now);
    escalate(event,name,reason,now);
  }

  /**
   * A waiting `crucible watch wait --as` is a listening session; any other command's heartbeat only shows the identity was used. A
   * listener busy handling an event is between waits, so a wait that ended within `readGraceMs` still counts for the start-time reach warning.
   */
  noteListenerRead(name:string,now:number){this.setMetaValue('read-beat:'+name,now);}
  listenerReading(name:string,now:number){
    const beat=this.metaValue('read-beat:'+name);
    return beat!==undefined&&now>=Number(beat)&&now-Number(beat)<Math.max(this.credential(name).listening,readGraceMs);
  }

  heartbeat(actor:SuperagentActor,now=Date.now()){
    return this.transact(()=>{
      const superagent=this.assertActor(actor);
      this.settleRegistration(actor.name,now);
      this.enrolMissed(actor.name,now);
      // The first contact after a long silence starts a new catch-up window at the last heartbeat before it (public #55).
      const recorded=this.db.prepare('SELECT heartbeat FROM watch_superagents WHERE name=?').get(actor.name)?.heartbeat;
      // A catch-up already sent or read covers everything before it, so the silence that preceded it is not measured again (#905).
      const covered=Number(this.metaValue('resume-covered:'+actor.name)??NaN);
      const previous=recorded!=null&&Number.isFinite(covered)?Math.max(Number(recorded),covered):recorded;
      if(previous!=null&&now-Number(previous)>listenerAwayMs){
        // A boot or an update that the chat still has to hear of keeps its start when that is earlier.
        this.setMetaValue('resume-since:'+actor.name,this.metaValue('resume-boot:'+actor.name)===undefined?Number(previous):
          Math.min(Number(previous),this.resumeSince(actor.name)));
        // Silence between commands is not absence: the one catch-up message waits for a recorded Factory downtime, or for the chat to
        // be unreachable or connect again (see noteChatReturn and noteChatAway).
        this.setMetaValue('resume-gap:'+actor.name,now);
        if(this.downtime().some(item=>item.to>=Number(previous)&&item.from<=now))this.setMetaValue('resume-pending:'+actor.name,now);
      }
      this.db.prepare('UPDATE watch_superagents SET heartbeat=max(coalesce(heartbeat,?),?) WHERE name=?').run(now,now,actor.name);
      if(actor.run)this.db.prepare(`UPDATE watch_superagent_work SET lease_until=max(lease_until,?),handling_due=max(handling_due,?)
        WHERE claim_name=? AND claim_run=? AND lease_until>? AND handled IS NULL`)
        .run(now+Math.min(superagent.lease,superagent.handling),now+superagent.handling,actor.name,actor.run,now);
      return this.get(actor.name,now);
    });
  }


  /**
   * The one scope rule for an event no delivery row covers (public #50): kind, project and goal decide. An in-scope event raised while the
   * identity was not listening is enrolled here, so the identity can claim, brief and answer it. `byId`: the identity names the event itself
   * (claim, brief, answer); owner authority covering its project then admits it outside the listening scope. Enrolment and chat pushes follow
   * the scope alone, because owner authority never widens what reaches the identity (public #84). Returns why it is out of scope, if it is.
   */
  admit(name:string,seq:number,event:WatchEvent,now:number,recipient:string|null=null,byId=false):string|undefined{
    const registration=this.db.prepare('SELECT document,created FROM watch_registrations WHERE name=?').get(name);
    if(!registration)return 'it has no registration';
    const scope=JSON.parse(String(registration.document)) as {events:string[];project?:string;goal?:string};
    const owned=JSON.parse(String(this.db.prepare('SELECT owner_projects FROM watch_superagents WHERE name=?').get(name)?.owner_projects??'[]')) as string[];
    const ownerProject=owned.includes(allProjects)||event.project!==null&&owned.includes(event.project),reach=byId&&ownerProject;
    // Owner authority covering the escalation's project (all projects for an installation-wide one) decides it as the owner would (#76).
    if(event.kind==='escalation'&&event.superagent===name&&!ownerProject)return 'it is this superagent’s own escalation, which only the owner decides, '+
      `or an identity with owner authority for ${event.project===null?'all projects':'project '+event.project}`;
    if(['hold-resolved','remote-writer-request','remote-writer-cancelled'].includes(event.kind))return `${event.kind} events are not read by id`;
    // An event addressed to another identity is that identity's alone, whatever the scope (public #50).
    if(recipient&&recipient!==name)return `it is addressed to ${recipient}`;
    const refusal=!matchesKind(event.kind,scope.events)&&!(event.news&&scope.events.includes('goal-ended'))?`it does not listen for ${event.kind} events`:
      scope.project&&scope.project!==event.project&&!reach?`its project is ${event.project??'none'}, not ${scope.project}`:
      scope.goal&&scope.goal!==event.goal&&!reach?`its goal is ${event.goal??'none'}, not ${scope.goal}`:
      event.kind==='progress'&&event.time<String(registration.created)?'the event predates this registration':undefined;
    if(refusal)return refusal;
    if(event.kind==='progress'||event.kind==='escalation')return;
    // Here the event is inside the scope, or named by id under owner authority for its project.
    if(event.time<String(registration.created)&&!ownerProject)return 'the event predates this registration';
    const enrol=()=>this.enrol(seq,name,now+this.credential(name).pickup);
    if(this.db.isTransaction)enrol();else this.transact(enrol);
  }

  /** Open holds in scope that were raised while this identity was not listening get their delivery row at its next heartbeat. */
  private enrolMissed(name:string,now:number){
    if(this.paused(name))return;
    const rows=this.db.prepare(`SELECT e.seq,e.body,e.recipient FROM watch_events e
      WHERE e.kind IN ${ownerNoticeKinds} AND e.replay_only=0 AND ${superagentEventOpen('$name')}
        AND NOT EXISTS (SELECT 1 FROM watch_superagent_deliveries d WHERE d.seq=e.seq AND d.name=$name)
        AND NOT EXISTS (SELECT 1 FROM watch_priority_reads p WHERE p.name=$name AND p.seq=e.seq)
      ORDER BY e.seq LIMIT 200`).all({$name:name});
    for(const row of rows)this.admit(name,Number(row.seq),JSON.parse(String(row.body)) as WatchEvent,now,row.recipient as string|null);
  }

  /** Whether a chat may be sent this event: a message is never pushed for an event its claim would refuse (public #50). */
  chatAdmits(name:string,seq:number,event:WatchEvent,recipient:string|null,now:number){
    if(recipient===name||['hold-resolved','remote-writer-request','remote-writer-cancelled'].includes(event.kind))return true;
    // The owner's copy of this identity's own escalation reaches the chat as a plain notice without commands (public #59).
    if(event.kind==='escalation'&&event.superagent===name)return true;
    if(this.db.prepare('SELECT 1 FROM watch_superagent_deliveries WHERE seq=? AND name=?').get(seq,name))return true;
    if(this.db.prepare('SELECT 1 FROM watch_superagent_chat_owed WHERE seq=? AND name=?').get(seq,name))return true;
    return this.admit(name,seq,event,now,recipient)===undefined;
  }

  /**
   * The ending of a delivered, cancelled or superseded goal needs no pick-up, so it is settled as handled at once when the Factory observed it
   * (the event's state; no commit is checked here), and is neither offered to a listener nor escalated (public #55 item B). Each
   * subscribed identity whose chat is reachable is still owed one message about it: that is per chat, so every such chat gets it
   * and an identity without a chat is not offered it (public #83).
   */
  private autoSettle(seq:number,event:WatchEvent,now:number){
    this.db.prepare('INSERT OR IGNORE INTO watch_superagent_work(seq) VALUES (?)').run(seq);
    const decision=`auto: ${event.state}${event.commit?`, commit ${event.commit}`:', as Crucible observed'}`;
    const resolution:EventResolution={actor:'auto',at:iso(now),decision};
    this.db.prepare('UPDATE watch_superagent_work SET handled=?,resolution=?,claim_name=NULL,claim_run=NULL,lease_until=NULL WHERE seq=? AND handled IS NULL')
      .run(now,this.output.json(resolution),seq);
    this.append({superagent:'system',event:event.id,action:'auto-settle',decision,goal:event.goal??undefined,result:'handled'},now);
  }

  /** Records that a chat is deliberately not sent an event, and why; the watcher queue supplies it with its log (public #83). */
  filterChat?:(name:string,seq:number,id:string,reason:string,now:number)=>void;

  /** A chat that cannot be found has nobody to tell: the endings it was owed are dropped with that reason (public #83). */
  dropOwedEndings(name:string,reason:string,now:number){
    const rows=this.db.prepare(`DELETE FROM watch_superagent_chat_owed WHERE name=?
      RETURNING seq,(SELECT id FROM watch_events e WHERE e.seq=watch_superagent_chat_owed.seq) AS id`).all(name);
    for(const row of rows)this.filterChat?.(name,Number(row.seq),String(row.id),reason,now);
  }

  /**
   * An ending owed to a chat that has not reached it within chatEndingOwedMs stops waiting: the chat's warning names it as missed.
   * A paused identity sends nothing on purpose, so its time does not run; its resume gives every owed ending a full window again.
   */
  private expireOwedEndings(now:number){
    this.db.prepare(`DELETE FROM watch_superagent_chat_owed WHERE due<=?
      AND name NOT IN (SELECT name FROM watch_listeners WHERE paused=1)`).run(now);
  }

  /** Endings settled automatically since a time (epoch ms), oldest first, for a resume digest. */
  autoSettledEndings(since:number){
    return this.db.prepare(`SELECT e.id,e.project,e.goal,w.handled,w.resolution FROM watch_events e JOIN watch_superagent_work w USING(seq)
      WHERE e.kind='goal-ended' AND w.handled>=? AND json_extract(w.resolution,'$.actor')='auto' ORDER BY e.seq`).all(since)
      .map(row=>({event:String(row.id),project:row.project as string|null,goal:row.goal as string|null,at:iso(Number(row.handled)),
        decision:(JSON.parse(String(row.resolution)) as EventResolution).decision}));
  }

  /**
   * Enrols the actor for an event it was already authorised to settle by permission and scope (the CLI's recheck check), skipping the
   * registration-age and kind tests of admit(). A live claim by another identity still refuses at claim() (public #56).
   */
  enrolHold(id:string,actor:SuperagentActor,now=Date.now()){
    this.assertActor(actor);
    const row=this.db.prepare('SELECT seq FROM watch_events WHERE id=?').get(id);
    if(!row)throw Error('No watcher event has that ID.');
    this.transact(()=>this.enrol(Number(row.seq),actor.name,now+this.credential(actor.name).pickup));
  }

  private enrol(seq:number,name:string,pickup:number){
    this.db.prepare('INSERT OR IGNORE INTO watch_superagent_work(seq) VALUES (?)').run(seq);
    this.db.prepare('INSERT OR IGNORE INTO watch_superagent_deliveries(seq,name,pickup) VALUES (?,?,?)').run(seq,name,pickup);
  }

  /** Drops this identity's queued and offered copies of events, and releases its claims on them, inside the caller's transaction. */
  leaveEvents(name:string,seqs:number[],now:number){
    for(const seq of seqs){
      const row=this.db.prepare('SELECT e.id,w.claim_name FROM watch_events e LEFT JOIN watch_superagent_work w USING(seq) WHERE e.seq=?').get(seq);
      if(row?.claim_name===name)this.abandonClaim(String(row.id),now,true);
      this.db.prepare('DELETE FROM watch_pending_holds WHERE name=? AND seq=?').run(name,seq);
      this.db.prepare(`DELETE FROM watch_superagent_deliveries WHERE name=? AND seq=?
        AND NOT EXISTS (SELECT 1 FROM watch_superagent_work w WHERE w.seq=? AND w.handled IS NOT NULL)`).run(name,seq,seq);
    }
  }

  /** Enrols this identity for open holds newly in its scope, inside the caller's transaction, so it can claim them. */
  offerHolds(name:string,seqs:number[],now:number){
    const pickup=now+this.credential(name).pickup;
    for(const seq of seqs)this.enrol(seq,name,pickup);
  }

  private recordPauseBoundary(name:string){
    this.db.prepare("UPDATE watch_superagents SET resume_after=(SELECT value FROM watch_meta WHERE key='tail') WHERE name=?").run(name);
  }

  private refreshOffers(name:string,pickup:number){
    const bindings={$name:name};
    this.db.prepare(`DELETE FROM watch_pending_holds WHERE name=$name
      AND seq IN (SELECT e.seq FROM watch_events e WHERE NOT (${openSuperagentEvent}))`).run(bindings);
    // A parked question is not open for an offer now. It keeps its delivery, so that it returns when its time comes (#1152).
    this.db.prepare(`DELETE FROM watch_superagent_deliveries WHERE name=$name AND offered_run IS NULL
      AND seq IN (SELECT e.seq FROM watch_events e WHERE NOT (${openSuperagentEvent}))
      AND seq NOT IN (SELECT seq FROM watch_superagent_work WHERE deferred_at IS NOT NULL AND handled IS NULL)`).run(bindings);
    this.db.prepare(`UPDATE watch_superagent_deliveries SET pickup=max(pickup,?) WHERE name=?`).run(pickup,name);
    const holds=this.db.prepare(`SELECT e.seq FROM watch_open_holds h JOIN watch_events e USING(seq)
      JOIN watch_registrations r ON r.name=$name
      WHERE 'needs-owner' IN (SELECT value FROM json_each(r.document,'$.events'))
        AND (json_extract(r.document,'$.project') IS NULL OR json_extract(r.document,'$.project')=e.project)
        AND (json_extract(r.document,'$.goal') IS NULL OR json_extract(r.document,'$.goal')=e.goal)
        AND ${openSuperagentEvent}
        AND (EXISTS (SELECT 1 FROM watch_pending_holds p WHERE p.name=$name AND p.seq=e.seq)
          OR e.seq>r.cursor AND NOT EXISTS (SELECT 1 FROM watch_priority_reads p WHERE p.name=$name AND p.seq=e.seq))`).all(bindings);
    for(const {seq} of holds){
      this.enrol(Number(seq),name,pickup);
      this.db.prepare('INSERT OR IGNORE INTO watch_pending_holds(name,seq) VALUES (?,?)').run(name,Number(seq));
    }
  }

  observeEvent(seq:number,candidate:WatchCandidate,now:number,canDeferOwnerWake:boolean){
    this.settleDeadlines(seq,now);
    if(['progress','escalation','hold-resolved','remote-writer-request','remote-writer-cancelled'].includes(candidate.event.kind))return;
    const {recipient,event}=candidate;
    const settle=endingAsksNothing(event);
    const targets=this.db.prepare(`SELECT o.name,o.pickup,o.credential,
      json_extract(r.document,'$.wake.method')='superagent' AS automatic,
      (c.name IS NOT NULL AND c.failure IS NULL AND coalesce(l.paused,0)=0) AS connected,
      c.name IS NOT NULL AS chat,c.failure AS chat_failure,
      (coalesce(l.paused,0)=0 AND o.heartbeat<=? AND o.heartbeat+o.listening>?) AS listening
      FROM watch_superagents o JOIN watch_registrations r USING(name) LEFT JOIN watch_listeners l USING(name)
      LEFT JOIN watch_superagent_chats c USING(name)
      WHERE NOT EXISTS (SELECT 1 FROM watch_priority_reads p WHERE p.name=r.name AND p.seq=$seq)
        AND (? IS NULL OR r.name=?) AND (? IS NOT NULL OR (
        ${matchesWatchKind('$kind',"SELECT value FROM json_each(r.document,'$.events')")}
        AND (json_extract(r.document,'$.project') IS NULL OR json_extract(r.document,'$.project')=?)
        AND (json_extract(r.document,'$.goal') IS NULL OR json_extract(r.document,'$.goal')=?)))`)
      .all({$kind:event.kind,$seq:seq},now,now,recipient??null,recipient??null,recipient??null,event.project,event.goal);
    // Registration excludes earlier history, so a chat that connected after an ending that the identity's registration predates is not
    // owed it and it is not missed: the chat is told nothing, and the reason is recorded in the queue and the watcher log (public #83 follow-up).
    if(event.kind==='goal-ended')
      for(const {name} of this.db.prepare(`SELECT c.name FROM watch_superagent_chats c
        JOIN watch_priority_reads p ON p.name=c.name AND p.seq=?`).all(seq)){
        this.db.prepare('INSERT OR IGNORE INTO watch_superagent_chat_sent(name,seq) VALUES (?,?)').run(String(name),seq);
        this.filterChat?.(String(name),seq,(event as WatchEvent).id,'It ended before this superagent registered, which excludes earlier history.',now);
      }
    let pickupDue=Infinity;
    // A delivered ending is information that needs no pick-up: it is settled now and never escalates (public #55 item B). Each chat
    // of a subscribed identity is still owed one message, paused or not; a chat whose session is gone gets the reason instead (#83).
    if(settle&&targets.length){
      this.autoSettle(seq,event as WatchEvent,now);
      for(const target of targets.filter(target=>target.chat)){
        const name=String(target.name);
        if(chatSessionLost(target.chat_failure as string|null))this.filterChat?.(name,seq,(event as WatchEvent).id,chatSessionGone,now);
        else this.db.prepare('INSERT OR IGNORE INTO watch_superagent_chat_owed(name,seq,due) VALUES (?,?,?)').run(name,seq,now+chatEndingOwedMs);
      }
      return;
    }
    for(const target of targets){
      const name=String(target.name),pickup=now+Number(target.pickup);
      this.enrol(seq,name,pickup);
      if(canDeferOwnerWake&&(target.connected||target.listening||target.automatic&&this.canWakeBefore(name,String(target.credential),now,pickup)))
        pickupDue=Math.min(pickupDue,pickup);
    }
    // Keep the owner's escalation deadline even if the covering superagents pause or are removed.
    if(Number.isFinite(pickupDue))
      this.db.prepare('UPDATE watch_events SET owner_pickup_due=? WHERE seq=? AND owner_pickup_due IS NULL AND owner_escalation IS NULL')
        .run(pickupDue,seq);
  }

  reconcileClosedHolds(now:number){
    const reconcile=()=>{
      for(const row of this.db.prepare(`SELECT w.seq FROM watch_superagent_work w JOIN watch_events e USING(seq)
        WHERE e.kind IN ${ownerNoticeKinds} AND w.handled IS NULL AND w.escalated IS NULL
        AND (e.kind!='stalled' OR EXISTS (SELECT 1 FROM watch_open_holds h WHERE h.seq=w.seq))`).all())
        this.settleDeadlines(Number(row.seq),now);
      const closed=this.db.prepare(`UPDATE watch_superagent_work SET handled=?,claim_name=NULL,claim_run=NULL,lease_until=NULL,
        displaced_claim=CASE WHEN claim_name!='owner' AND lease_until>? THEN claim_name ELSE displaced_claim END
        WHERE handled IS NULL AND seq IN (SELECT seq FROM watch_events WHERE kind IN ${ownerNoticeKinds})
        AND seq NOT IN (SELECT seq FROM watch_open_holds)
        RETURNING (SELECT id FROM watch_events WHERE seq=watch_superagent_work.seq) AS id`).all(now,now);
      for(const {id} of closed)closeHandledWatchWarning(this.db,String(id),now,true);
    };
    if(this.db.isTransaction)reconcile();
    else this.transact(reconcile);
  }

  markStaleGoalEvent(event:WatchEvent,name:string){
    const stale=event.kind==='goal-ended' ? this.db.prepare(`SELECT 1 FROM watch_events
      WHERE id=? AND (json_extract(body,'$.time')<(SELECT value FROM watch_meta WHERE key=?)
        OR occurred_at<=(SELECT resumed_at FROM watch_listeners WHERE name=?))`).get(event.id,confirmedObservation,name)
      : event.kind==='progress'&&event.goal!==null&&this.db.prepare(`SELECT 1
        FROM watch_events progress JOIN watch_events ending ON ending.kind='goal-ended'
          AND ending.goal=progress.goal AND ending.project IS progress.project AND ending.seq<progress.seq
        JOIN watch_registrations r ON r.name=? LEFT JOIN watch_listeners l USING(name)
        WHERE progress.id=? AND ending.replay_only=0
          AND CASE WHEN ending.observed_through IS NULL THEN
            json_extract(ending.body,'$.time') IS NOT json_extract(progress.body,'$.time')
            ELSE ending.observed_through<progress.seq END
          AND (ending.seq<=r.history_through OR r.history_through IS NULL AND (
            json_extract(ending.body,'$.time')<coalesce(l.resumed_at,r.created)
            OR l.last_event=ending.id AND l.result IN ('delivered','finished'))
            OR EXISTS (SELECT 1 FROM watch_goal_ending_reads d WHERE d.name=r.name AND d.seq=ending.seq))
        LIMIT 1`).get(name,event.id);
    if(stale)event.reason='Goal already ended. '+event.reason;
  }

  event(id:string,actor?:SuperagentActor,now=Date.now()){
    if(actor)this.assertActor(actor);
    const row=this.db.prepare('SELECT seq,body,hold,outcome,hold_type,recipient FROM watch_events WHERE id=?').get(id) as EventRow|undefined;
    if(!row)throw Error('No watcher event has that ID.');
    const event=JSON.parse(row.body) as WatchEvent;
    if(actor&&!(event.kind==='hold-resolved'&&row.recipient===actor.name)&&
      !this.db.prepare('SELECT 1 FROM watch_superagent_deliveries WHERE seq=? AND name=?').get(row.seq,actor.name)){
      const refusal=this.admit(actor.name,row.seq,event,now,row.recipient,true);
      if(refusal)throw Error(`That event is outside this superagent’s scope (${actor.name}): ${refusal}.`);
    }
    this.settleDeadlines(row.seq,now);
    const work=this.work(row.seq);
    const warningResolution=work?.warning_handled_at!=null&&(event.kind==='banner'||event.kind==='escalation')
      ?{actor:'owner',at:iso(work.warning_handled_at),decision:warningHandledDecision}:undefined;
    const resolution=this.eventResolution(id,work)??warningResolution??this.escalationResolution(event,work);
    return {seq:row.seq,event,hold:row.hold??undefined,outcome:row.outcome??undefined,
      holdType:row.hold_type??undefined,work,resolution};
  }

  private work(seq:number){return this.db.prepare('SELECT * FROM watch_superagent_work WHERE seq=?').get(seq) as Work|undefined;}

  private escalationResolution(event:WatchEvent,work:Work|undefined){
    if(event.kind!=='escalation'||work?.handled==null||!event.relatedEvent)return;
    const source=this.db.prepare(`SELECT w.* FROM watch_events e JOIN watch_superagent_work w USING(seq)
      WHERE e.id=?`).get(event.relatedEvent) as Work|undefined;
    return this.eventResolution(event.relatedEvent,source);
  }

  private eventResolution(id:string,work:Work|undefined):EventResolution|undefined{
    if(work?.handled==null)return;
    if(work.resolution)return JSON.parse(work.resolution);
    // Older queues recorded confirmed decisions in the audit.
    const row=this.db.prepare(`SELECT body FROM watch_superagent_log WHERE json_extract(body,'$.event')=?
      AND json_extract(body,'$.result')='handled' ORDER BY id DESC LIMIT 1`).get(id);
    if(row){
      const {superagent,time,action,decision,reason}=JSON.parse(String(row.body)) as SuperagentAction;
      return {actor:superagent,at:time,decision:decision??reason??(action==='mark warning handled'?warningHandledDecision:'')};
    }
    if(work.applied!=null&&work.intent_by&&work.intent)
      return {actor:work.intent_by,at:iso(work.applied),decision:(JSON.parse(work.intent) as Decision).decision};
  }

  assertNotResolvedByAnother(resolution:EventResolution|undefined,actor:SuperagentActor|undefined){
    if(actor&&resolution&&resolution.actor!==actor.name)
      throw Error(`Already resolved by ${resolution.actor} at ${resolution.at}: ${resolution.decision}`);
  }

  /**
   * Before a way out is taken on a needs-owner event (#973) or on the end of a goal: it is open, and a superagent holds its claim; the
   * owner needs none. Any other event names the command that does the same, so that the owner's words are not lost on it.
   */
  beginOwnerWay(id:string,actor:SuperagentActor|undefined,now=Date.now(),way:'retry'|'continue-dependants'|'not-now'='retry'){
    return this.withWork(id,actor,now,({event,work,resolution})=>{
      this.assertNotResolvedByAnother(resolution,actor);
      const direct=way==='not-now'?event.kind==='escalation'&&event.relatedEvent?` Give it on the hold itself: ${event.relatedEvent}.`:''
        :event.goal?` Run the command itself: crucible ${way==='retry'?`retry --intake ${event.goal} <ticket>`:`continue-dependants ${event.goal}`}${actor?' --as '+actor.name:''}.`:'';
      if(event.kind!=='needs-owner'&&event.kind!=='goal-ended'||!event.goal)throw Error('Only an owner hold or the end of a goal takes this answer.'+direct);
      if(work?.handled!=null)throw Error('This event was already handled.'+direct);
      if(actor)this.requireClaim(work,actor,now);
      return event;
    });
  }

  /** After the way out ran: the event is handled, its claim cleared, and a claimant told who resolved it. */
  finishOwnerWay(id:string,by:string,way:string,reason:string,delegated:boolean,now=Date.now()){
    this.withWork(id,undefined,now,({seq,event,work})=>{
      this.db.prepare(`INSERT INTO watch_superagent_work(seq,handled) VALUES (?,?) ON CONFLICT(seq) DO UPDATE SET handled=excluded.handled WHERE handled IS NULL`)
        .run(seq,now);
      this.clearClaim(seq);
      const record=this.append({superagent:by,event:id,action:'superagent answer',decision:way,reason,result:'handled',...delegated?{authority:'owner' as const}:{}},now);
      this.recordResolution(seq,event,work,record,now);
      closeHandledWatchWarning(this.db,id,now,true);
    });
  }

  private recordResolution(seq:number,event:WatchEvent,work:Work|undefined,record:SuperagentAction,now:number){
    const resolution:EventResolution={actor:record.superagent,at:record.time,decision:record.decision??record.reason??''};
    this.db.prepare('UPDATE watch_superagent_work SET resolution=?,displaced_claim=NULL WHERE seq=?').run(this.output.json(resolution),seq);
    const recipient=work?.displaced_claim??this.liveClaim(work,now)?.claim_name;
    if(recipient&&recipient!=='owner'&&recipient!==resolution.actor&&this.isSuperagent(recipient))
      this.emit?.({key:event.id,recipient,event:{kind:'hold-resolved',project:event.project,goal:event.goal,ticket:event.ticket,
        relatedEvent:event.id,reason:`Hold resolved by ${resolution.actor}.`,note:'Stop work on the resolved hold and end this turn.',resolution}},record.time);
  }

  private liveClaim(work:Work|undefined,now:number){
    return work?.claim_name&&work.lease_until!>now?work:undefined;
  }

  pendingDecision(work:Work|undefined,now=Date.now()){
    if(work){
      this.settleDeadlines(work.seq,now);
      work=this.work(work.seq);
    }
    return work?.intent&&work.applied==null&&(!work.claim_name||this.liveClaim(work,now))?JSON.parse(work.intent) as Decision:null;
  }

  private claimConflict(work:Work){return Error(`This event is being handled by ${work.claim_name} since ${iso(work.claimed!)}.`);}

  private withWork<T>(id:string,actor:SuperagentActor|undefined,now:number,action:(target:ReturnType<SuperagentQueue['event']>)=>T):T{
    const result=this.transact(()=>{
      const target=this.event(id,actor,now);
      // Deadline settlement must commit even when the requested action is refused.
      this.db.exec('SAVEPOINT hold_action');
      try{
        const value=action(target);
        this.db.exec('RELEASE hold_action');
        return {value};
      }catch(error){
        this.db.exec('ROLLBACK TO hold_action; RELEASE hold_action');
        return {error};
      }
    });
    if('error' in result)throw result.error;
    return result.value;
  }

  claim(id:string,actor:SuperagentActor,now=Date.now()){
    const run=actor.run;
    return this.withWork(id,actor,now,({seq,event,work:found})=>{
      let work=found;
      if(!run)throw Error('Set CRUCIBLE_SUPERAGENT_RUN to a UUID for this session before claiming an event.');
      // An escalation has no delivery row: owner authority covering it claims it as the owner's to close (#76).
      const escalation=event.kind==='escalation'&&this.ownerCovers(actor.name,event.project);
      if(!work&&escalation){
        this.db.prepare('INSERT OR IGNORE INTO watch_superagent_work(seq) VALUES (?)').run(seq);
        work=this.work(seq);
      }
      if(!work)throw Error('This event is read-only.');
      if(this.paused(actor.name))throw Error('The owner paused this superagent.');
      if(work.handled!=null&&!this.pendingDecision(work,now))throw Error('This event was already handled.');
      const current=this.liveClaim(work,now);
      if(current){
        if(current.claim_name!==actor.name||current.claim_run!==actor.run)throw this.claimConflict(current);
        this.append({superagent:actor.name,event:id,action:'claim',result:'already-claimed'},now);
        return {name:actor.name,since:iso(current.claimed!),until:iso(current.lease_until!)};
      }
      if(work.claim_name)this.abandonClaim(id,now,true);
      if(work.deferred_at!=null)this.append({superagent:actor.name,event:id,action:'override deferral',reason:work.deferred_by??undefined,result:'ok'},now);
      const row=this.credential(actor.name);
      const until=now+Math.min(row.lease,row.handling);
      this.db.prepare(`UPDATE watch_superagent_work SET claim_name=?,claim_run=?,claimed=?,lease_until=?,handling_due=?,handling_name=?,attempt=NULL,displaced_claim=NULL,
        deferred_at=NULL,deferred_by=NULL,deferred_reason=NULL,deferred_goal=NULL,deferred_until=NULL WHERE seq=?`)
        .run(actor.name,run,now,until,event.kind==='escalation'?null:now+row.handling,actor.name,seq);
      this.append({superagent:actor.name,event:id,action:'claim',result:'ok',...escalation?{authority:'owner' as const}:{}},now);
      return {name:actor.name,since:iso(now),until:iso(until)};
    });
  }

  assertClaim(id:string,actor:SuperagentActor,now=Date.now(),reportResolution=false){
    const target=this.event(id,actor,now);
    if(reportResolution)this.assertNotResolvedByAnother(target.resolution,actor);
    this.requireClaim(target.work,actor,now);
    return target;
  }

  private requireClaim(work:Work|undefined,actor:SuperagentActor,now:number){
    const claim=this.liveClaim(work,now);
    if(claim&&actor.run){
      if(claim.claim_name!==actor.name)throw this.claimConflict(claim);
      // The same identity in another session: name it, so the chat can tell its own shells from another chat or a wake (#76).
      if(claim.claim_run!==actor.run)throw Error(`${this.claimConflict(claim).message.slice(0,-1)} in another session (run ${claim.claim_run?.slice(0,8)}…, `+
        `lease until ${iso(claim.lease_until!)}); this command runs in session run ${actor.run.slice(0,8)}…. Every shell of one chat shares its run, `+
        'so this is another chat or an automatic wake: act from that session, or release the claim there.');
      return;
    }
    if(actor.run&&work&&this.renewLapsedClaim(work,actor,now))return;
    throw Error('Claim this event in the current session before acting.');
  }

  /**
   * A claim this session made whose lease ran out while nobody else claimed the event is renewed for it, as a new claim would be: a
   * chat that claimed minutes ago completes or answers from any of its shells, which share its run (#76). Another session of the same
   * identity (another chat, an automatic wake) is not this session. A handled or deferred event, one that was
   * escalated on purpose, a pending decision, a paused identity, or a claim released on purpose is not renewed.
   */
  private renewLapsedClaim(work:Work,actor:SuperagentActor,now:number){
    if(work.handled!=null||work.escalated!=null&&!deadlineMissed(work.escalation)||work.deferred_at!=null||work.intent||work.attempt||this.paused(actor.name))return false;
    if(work.claim_name!==null&&(work.claim_name!==actor.name||work.claim_run!==actor.run||this.liveClaim(work,now)))return false;
    const event=this.db.prepare('SELECT id,kind FROM watch_events WHERE seq=?').get(work.seq)!,id=String(event.id);
    if(work.claim_name===null){
      // The detector's tick cleared the lapsed claim: renew only when the last claim action on the event was its expiry for this session.
      const last=this.db.prepare(`SELECT body FROM watch_superagent_log WHERE json_extract(body,'$.event')=?
        AND json_extract(body,'$.action') IN ('claim','expire claim','release claim','override claim','renew claim') ORDER BY id DESC LIMIT 1`).get(id);
      const row=last?JSON.parse(String(last.body)) as SuperagentAction:undefined;
      if(row?.action!=='expire claim'||row.reason!==actor.name||row.decision!==sessionRunRecord(actor.run!))return false;
    }
    const renew=()=>{
      const limits=this.credential(actor.name),until=now+Math.min(limits.lease,limits.handling);
      // An escalation is the owner's to close: like its claim, the renewed claim keeps no handling deadline.
      this.db.prepare(`UPDATE watch_superagent_work SET claim_name=?,claim_run=?,claimed=?,lease_until=?,handling_name=?,
        handling_due=CASE WHEN ? THEN NULL ELSE coalesce(handling_due,?) END WHERE seq=?`)
        .run(actor.name,actor.run!,now,until,actor.name,Number(event.kind==='escalation'),now+limits.handling,work.seq);
      this.append({superagent:actor.name,event:id,action:'renew claim',reason:'Its earlier claim lapsed and nobody claimed the event since.',result:'ok'},now);
      Object.assign(work,this.work(work.seq));
    };
    if(this.db.isTransaction)renew();else this.transact(renew);
    return true;
  }

  /** Whether the identity holds owner authority covering a project: all projects for an installation-wide event (`null`). */
  ownerCovers(name:string,project:string|null|undefined){
    const owned=this.get(name).ownerProjects??[];
    return owned.includes(allProjects)||!!project&&owned.includes(project);
  }

  /** Without an actor the owner releases the claim: `by` names the identity that does it under owner authority (#76). */
  release(id:string,actor?:SuperagentActor,now=Date.now(),by='owner'){
    return this.withWork(id,actor,now,({work})=>{
      // An identity releases its own claim whichever run made it; only another identity's claim is fenced.
      const own=actor&&work?.claim_name===actor.name&&this.liveClaim(work,now);
      if(actor&&!own)this.requireClaim(work,actor,now);
      if(!work?.claim_name)throw Error('This event has no claim to release.');
      this.abandonClaim(id,now,true);
      this.append({superagent:actor?.name??by,event:id,action:'release claim',reason:work.claim_name,result:'ok',...!actor&&by!=='owner'?{authority:'owner' as const}:{}},now);
    });
  }

  private clearClaim(seq:number,replay=false){
    this.db.prepare('UPDATE watch_superagent_work SET claim_name=NULL,claim_run=NULL,claimed=NULL,lease_until=NULL,attempt=NULL WHERE seq=?').run(seq);
    if(replay)this.db.prepare('UPDATE watch_superagent_deliveries SET replay=1 WHERE seq=?').run(seq);
  }

  private abandonClaim(id:string,now:number,replay=false){
    const {seq,work,event,outcome}=this.event(id,undefined,now);
    if(work?.claim_name&&work.intent&&work.applied==null){
      const decision=JSON.parse(work.intent) as Decision;
      this.append({superagent:work.claim_name,event:id,action:decision.action,decision:decision.decision,reason:decision.reason,
        goal:event.goal??undefined,outcome,result:'abandoned'},now);
      this.db.prepare('UPDATE watch_superagent_work SET intent=NULL,intent_by=NULL WHERE seq=?').run(seq);
    }
    this.clearClaim(seq,replay);
  }

  beginDecision(id:string,actor:SuperagentActor|undefined,input:Decision,now:number){
    if(actor){
      this.event(id,actor,now);
      this.require(actor.name,input.action,input.action,id,now);
    }
    return this.withWork(id,actor,now,target=>{
      const {seq,work,resolution}=target;
      this.assertNotResolvedByAnother(resolution,actor);
      const original=work?.intent?JSON.parse(work.intent) as Decision:undefined;
      if(work?.applied!=null&&original&&sameDecision(original,input)){
        this.append({superagent:actor?.name??'owner',event:id,action:input.action,decision:input.decision,reason:input.reason,result:'already-handled'},now);
        return;
      }
      if(actor){
        if(work?.applied!=null)throw Error('This event already has an applied decision.');
        if(work?.handled!=null&&!original)throw Error('This event was already handled.');
        this.requireClaim(work,actor,now);
        if(work?.attempt)throw Error('A decision for this event is already being sent.');
        if(original&&!sameDecision(original,input))throw Error('Retry with the original decision. The previous request may already have reached the workflow.');
      }else{
        this.fenceForOwner(id,seq,work,now);
      }
      const decision=actor&&original?original:input,attempt=randomUUID();
      this.db.prepare('UPDATE watch_superagent_work SET intent=?,intent_by=?,attempt=? WHERE seq=?')
        .run(JSON.stringify(decision),actor?.name??'owner',attempt,seq);
      this.append({superagent:actor?.name??'owner',event:id,action:decision.action,decision:decision.decision,reason:decision.reason,
        result:'submitted',goal:target.event.goal??undefined,outcome:target.outcome},now);
      return {target,decision,attempt};
    });
  }

  assertAttempt(id:string,attempt:string,actor:SuperagentActor|undefined,permission:SuperagentPermission,now=Date.now()){
    const {work,resolution}=this.event(id,actor,now);
    this.assertNotResolvedByAnother(resolution,actor);
    // The decision's own effect can close its hold, and reconcileClosedHolds then clears the claim (live run). The attempt is still this
    // one and the claim was displaced to this actor alone, so nobody else took the event over: the hold closed by the answer.
    const closedByAnswer=!!actor&&!!work&&!work.claim_name&&work.handled!=null&&work.applied==null&&work.attempt===attempt&&
      work.intent_by===actor.name&&work.displaced_claim===actor.name;
    if(actor&&!closedByAnswer)this.requireClaim(work,actor,now);
    if(work?.attempt!==attempt)throw Error('The event decision was superseded.');
    if(actor)this.require(actor.name,permission,permission,id,now);
  }

  finishDecision(id:string,actor:SuperagentActor|undefined,attempt:string,decision:Decision,result:'handled'|'failed',now:number,confirmedFailure=false){
    return this.withWork(id,undefined,now,({seq,work,event,outcome})=>{
      if(work?.attempt!==attempt)return false;
      if(result==='handled'){
        this.db.prepare('UPDATE watch_superagent_work SET handled=?,applied=? WHERE seq=?').run(now,now,seq);
        closeHandledWatchWarning(this.db,id,now,true);
      }
      if(confirmedFailure)this.db.prepare('UPDATE watch_superagent_work SET intent=NULL,intent_by=NULL WHERE seq=?').run(seq);
      this.clearClaim(seq,result==='failed');
      const action={superagent:actor?.name??'owner',event:id,action:decision.action,decision:decision.decision,reason:decision.reason,
        result,goal:event.goal??undefined,outcome};
      const record=this.append(action,now);
      if(result==='handled')this.recordResolution(seq,event,work,record,now);
      if(result==='handled'&&event.goal){
        if(actor)this.db.prepare('INSERT OR REPLACE INTO watch_superagent_answers VALUES (?,?,?)').run(event.goal,outcome??'',JSON.stringify(record));
        else this.clearSuperagentAnswer(event.goal,outcome,id);
      }
      return true;
    });
  }

  /** Who an owner action is logged under: the owner, or the identity the owner delegated its authority to (#828). */
  private static ownerActor(by:string){return by==='owner'?{superagent:'owner'}:{superagent:by,authority:'owner' as const};}

  private recordOwnerOverride(event:string,work:Work|undefined,now:number,by='owner'){
    const name=work?.claim_name??work?.intent_by;
    if(!name||name==='owner')return;
    this.abandonClaim(event,now);
    if(name!==by)this.append({...SuperagentQueue.ownerActor(by),event,action:work?.claim_name?'override claim':'override decision',reason:name,result:'ok'},now);
  }

  private fenceForOwner(id:string,seq:number,work:Work|undefined,now:number,by='owner'){
    const claimant=this.liveClaim(work,now)?.claim_name;
    this.recordOwnerOverride(id,work,now,by);
    const until=now+superagentDefaults.leaseMs;
    this.db.prepare('INSERT OR IGNORE INTO watch_superagent_work(seq) VALUES (?)').run(seq);
    this.db.prepare(`UPDATE watch_superagent_work SET claim_name='owner',claim_run=NULL,claimed=?,lease_until=?,handling_name='owner',
      handling_due=?,intent=NULL,intent_by=NULL,attempt=NULL,applied=NULL,displaced_claim=coalesce(?,displaced_claim) WHERE seq=?`)
      .run(now,until,until,claimant==='owner'?null:claimant??null,seq);
  }

  private clearSuperagentAnswer(goal:string,outcome:string|undefined,id:string){
    this.db.prepare("DELETE FROM watch_superagent_answers WHERE goal=? AND outcome=? AND json_extract(body,'$.event')=?")
      .run(goal,outcome??'',id);
  }

  /** The owner takes a hold over. `by` names the identity acting with delegated owner authority, for the audit. */
  takeOver(id:string,now=Date.now(),by='owner'){
    this.withWork(id,undefined,now,({seq,work})=>{
      if(work)this.fenceForOwner(id,seq,work,now,by);
    });
  }

  ownerAnswered(id:string,action:string,decision:string|undefined,reason:string|undefined,now=Date.now(),by='owner'){
    return this.withWork(id,undefined,now,({seq,work,event,outcome})=>{
      const prior=this.db.prepare(`SELECT 1 FROM watch_superagent_log WHERE superagent IN ('owner',?) AND json_extract(body,'$.event')=?
        AND json_extract(body,'$.action')=? AND json_extract(body,'$.decision') IS ? AND json_extract(body,'$.result')='handled'`)
        .get(by,id,action,decision??null);
      this.recordOwnerOverride(id,work,now,by);
      if(work?.claim_name)this.clearClaim(seq);
      this.db.prepare(`INSERT INTO watch_superagent_work(seq,handled) VALUES (?,?)
        ON CONFLICT(seq) DO UPDATE SET handled=excluded.handled,intent=NULL,intent_by=NULL,attempt=NULL,applied=NULL`).run(seq,now);
      closeHandledWatchWarning(this.db,id,now,true);
      if(event.goal)this.clearSuperagentAnswer(event.goal,outcome,id);
      if(!prior){
        const record=this.append({...SuperagentQueue.ownerActor(by),event:id,action,decision,reason,goal:event.goal??undefined,outcome,result:'handled'},now);
        this.recordResolution(seq,event,work,record,now);
        // The dashboard names the identity that decided with delegated owner authority, as it does for a superagent's answer.
        if(by!=='owner'&&event.goal)
          this.db.prepare('INSERT OR REPLACE INTO watch_superagent_answers VALUES (?,?,?)').run(event.goal,outcome??'',JSON.stringify(record));
      }
    });
  }

  /** For an escalation, `openHold` names the owner hold it escalated when that hold is still open (#76 review). */
  complete(id:string,actor:SuperagentActor,reason:string,now=Date.now()):{openHold?:string}{
    return this.withWork(id,actor,now,({seq,event,work,resolution})=>{
      this.assertNotResolvedByAnother(resolution,actor);
      this.requireClaim(work,actor,now);
      if(event.kind==='escalation'){
        // Owner authority covering it closes the escalation as the owner's Mark handled does (#76); the claim checked the authority.
        if(!this.ownerCovers(actor.name,event.project))throw Error('An escalation is the owner’s: it needs owner authority for its project.');
        // As on the dashboard, closing the escalation leaves the hold it escalated open; the log records that the hold still waits.
        const openHold=this.openEscalatedHold(event);
        this.closeWarning(id,now,actor.name,openHold?`${reason} The hold ${openHold} it escalated is still open.`:reason);
        this.clearClaim(seq);
        return openHold?{openHold}:{};
      }
      if(event.kind==='stalled')throw Error('The watcher closes a stall when work progresses.');
      if(event.kind==='needs-owner')throw Error('An owner hold is completed through its decision or by the owner.');
      if(work?.handled!=null)throw Error('This event was already handled.');
      this.db.prepare('UPDATE watch_superagent_work SET handled=? WHERE seq=?').run(now,seq);
      closeHandledWatchWarning(this.db,id,now,true);
      this.clearClaim(seq);
      const record=this.append({superagent:actor.name,event:id,action:'complete',reason,result:'handled'},now);
      this.recordResolution(seq,event,work,record,now);
      return {};
    });
  }

  /** The owner hold (needs-owner or planning) an escalation raised, while it is still open and unanswered. */
  private openEscalatedHold(event:WatchEvent){
    if(event.kind!=='escalation'||!event.relatedEvent)return;
    const row=this.db.prepare(`SELECT source.id FROM watch_events source WHERE source.id=? AND source.kind='needs-owner' AND ${unresolvedEvent('source')}
      AND EXISTS (SELECT 1 FROM watch_open_holds h WHERE h.seq=source.seq)`).get(event.relatedEvent);
    return row?String(row.id):undefined;
  }

  ownerEvent(goal:string,outcome:string|undefined,hold:string|undefined,type?:WatchCandidate['holdType'],now=Date.now()){
    const row=this.db.prepare(`SELECT e.seq,e.id FROM watch_open_holds h JOIN watch_events e USING(seq)
      WHERE e.kind='needs-owner' AND e.goal=? AND (? IS NULL OR e.hold=?) AND (? IS NULL OR e.outcome=?) AND (? IS NULL OR e.hold_type=?)
      AND (e.outcome IS NULL OR ? IS NOT NULL) ORDER BY seq DESC LIMIT 2`)
      .all(goal,hold??null,hold??null,outcome??null,outcome??null,type??null,type??null,outcome??null);
    if(row.length!==1)return;
    this.settleDeadlines(Number(row[0]!.seq),now);
    return String(row[0]!.id);
  }

  /**
   * The one open owner hold on a goal that `name` may answer, so a refused continuation can name it. With several open it names none:
   * only the owner's words tell which one they answer, and `superagent resume` lists them all.
   * Holds outside the identity's registrations stay hidden; the owner, without a name, sees every one.
   */
  answerableHold(name:string|undefined,goal:string,now=Date.now()){
    if(name!==undefined&&!this.get(name).permissions.includes('answer'))return;
    const ids=new Set(this.db.prepare(`SELECT e.id FROM watch_open_holds h JOIN watch_events e USING(seq)
      WHERE e.kind='needs-owner' AND e.goal=?`).all(goal).map(row=>String(row.id)));
    const [view,...others]=this.snapshot(now,[],false,true).events.filter(item=>ids.has(item.event.id)&&(name===undefined||item.registrations.includes(name)));
    return view&&!others.length?{id:view.event.id,reason:typeof view.event.reason==='string'?view.event.reason:''}:undefined;
  }

  /** The watch keys an event was raised under, so an answer can find the request behind it. */
  eventKeys(id:string):string[]{
    return (this.db.prepare('SELECT s.key FROM watch_seen s JOIN watch_events e USING(seq) WHERE e.id=?').all(id) as {key:string}[]).map(row=>row.key);
  }

  record(input:ActionInput,now=Date.now()){return this.transact(()=>this.append(input,now));}

  /**
   * Close a warning and all of its escalations without answering any underlying goal hold. `by` is the owner, or an identity with owner
   * authority covering it (#76), whose log entry carries `authority: 'owner'`.
   */
  markWarningHandled(id:string,now=Date.now(),by='owner',reason?:string):boolean{
    return this.transact(()=>this.closeWarning(id,now,by,reason));
  }

  /**
   * The project a warning, notice or escalation belongs to, for owner authority (#76): an escalation's own project, the one project an
   * owner-authority notice names, and `null` for an installation-wide one. An escalation of a notice belongs to the notice's project.
   * Undefined when the event is no warning.
   */
  warningProject(id:string):string|null|undefined{
    const row=this.db.prepare(`SELECT e.kind,e.project,json_extract(e.body,'$.detail') AS detail,json_extract(source.body,'$.detail') AS source_detail,w.escalated
      FROM watch_events e LEFT JOIN watch_superagent_work w USING(seq)
      LEFT JOIN watch_events source ON e.kind='escalation' AND source.id=json_extract(e.body,'$.relatedEvent') WHERE e.id=?`).get(id);
    if(!row||row.kind!=='banner'&&row.kind!=='escalation'&&row.escalated==null)return;
    const notice=ownerActNotice(row.detail)??(row.kind==='escalation'?ownerActNotice(row.source_detail):undefined);
    if(!notice)return (row.project as string|null)??null;
    return this.noticedProject(notice);
  }

  /** The identity whose own owner-authority action a notice records, read from Crucible's log (public #84); undefined for any other event. */
  ownNotice(id:string):string|undefined{
    const row=this.db.prepare(`SELECT e.kind,json_extract(e.body,'$.detail') AS detail,json_extract(source.body,'$.detail') AS source_detail FROM watch_events e
      LEFT JOIN watch_events source ON e.kind='escalation' AND source.id=json_extract(e.body,'$.relatedEvent') WHERE e.id=?`).get(id);
    const notice=row?.kind==='banner'?ownerActNotice(row.detail):row?.kind==='escalation'?ownerActNotice(row.source_detail):undefined;
    if(!notice)return;
    const entry=this.db.prepare('SELECT superagent,body FROM watch_superagent_log WHERE id=?').get(notice.entry);
    if(!entry||entry.superagent!==notice.superagent)return;
    const body=JSON.parse(String(entry.body)) as SuperagentAction;
    return body.superagent===notice.superagent&&(selfApprovalActions as readonly string[]).includes(body.action)?notice.superagent:undefined;
  }

  /**
   * The project of an owner-authority notice, read only from text Crucible wrote (#76 review): the reason recordOwnerAct writes for
   * `act as owner`, and the first decision line of a self-approval, whose reason is the identity's own --reason text. A log entry of
   * another identity than the notice names, or any other action, is installation-wide (`null`).
   */
  private noticedProject(notice:{entry:number;superagent:string}):string|null{
    const entry=this.db.prepare('SELECT superagent,body FROM watch_superagent_log WHERE id=?').get(notice.entry);
    if(!entry||entry.superagent!==notice.superagent)return null;
    const body=JSON.parse(String(entry.body)) as SuperagentAction;
    if(body.superagent!==notice.superagent)return null;
    const written=body.action==='act as owner'?body.reason:body.action==='self-approve start'||body.action==='self-change permissions'?body.decision?.split('\n')[0]:undefined;
    return /^Project (\S+)$/.exec(written??'')?.[1]??null;
  }

  /**
   * A re-approved start grant settles the notices that said it went stale (#1018): those up to the last one about the checks it covers, or
   * all of them when it covers other checks than before. A notice about a later delivery whose checks it does not cover stays open.
   */
  private closeStaleGrantNotices(name:string,grant:ProjectStartGrant,replaced:string|undefined,by:string,now:number):void{
    const open=this.staleGrantNotices(name,grant.project);
    const covered=open.findLastIndex(({checks})=>checks===null||checks===grant.checksHash);
    for(const {id} of covered>=0?open.slice(0,covered+1):grant.checksHash===replaced?[]:open)this.closeWarning(id,now,by,'The start grant was approved again.');
  }

  private staleGrantNotices(name:string,project:string){
    return this.db.prepare(`SELECT id,json_extract(body,'$.checksHash') AS checks FROM watch_events WHERE kind='escalation' AND project=?
      AND json_extract(body,'$.grantHolder')=? AND NOT EXISTS (SELECT 1 FROM watch_superagent_work w WHERE w.seq=watch_events.seq AND w.handled IS NOT NULL)
      ORDER BY seq`).all(project,name) as {id:string;checks:string|null}[];
  }

  /** A delivery brought back checks the start grant covers, so the open notices about it are settled (#1018). */
  settleStaleGrantNotices(name:string,project:string,now=Date.now()):void{
    if(this.staleGrantNotices(name,project).length)this.transact(()=>{
      for(const {id} of this.staleGrantNotices(name,project))this.closeWarning(id,now,'system','A delivery restored the checks the start grant covers.');
    });
  }

  private closeWarning(id:string,now:number,by:string,reason?:string):boolean{
    {
      const event=this.db.prepare(`SELECT e.kind,json_extract(e.body,'$.relatedEvent') AS related,json_extract(e.body,'$.detail') AS detail,w.escalated,w.warning_handled_at
        FROM watch_events e LEFT JOIN watch_superagent_work w USING(seq) WHERE e.id=?`).get(id);
      if(!event||event.kind!=='banner'&&event.kind!=='escalation'&&event.escalated==null)return false;
      if(event.warning_handled_at!=null)return true;
      // Marking a self-approval warning handled is the owner's acknowledgement of that log entry, also through its escalation (#76).
      const sourceDetail=event.kind==='escalation'&&event.related?this.db.prepare(`SELECT json_extract(body,'$.detail') AS detail FROM watch_events WHERE id=?`)
        .get(event.related)?.detail:undefined;
      const noticed=ownerActNotice(event.detail)??ownerActNotice(sourceDetail);
      if(noticed)this.setMetaValue('selfapprove-ack:'+noticed.entry,1);
      const source=event.kind==='escalation'?event.related??null:id;
      const closed=this.db.prepare(`UPDATE watch_events SET replay_only=1 WHERE
        kind='banner' AND id=? OR kind='escalation' AND (id=? OR json_extract(body,'$.relatedEvent')=?) RETURNING seq`)
        .all(source,id,source);
      const finish=this.db.prepare(`INSERT INTO watch_superagent_work(seq,handled,warning_handled_at) VALUES (?,?,?)
        ON CONFLICT(seq) DO UPDATE SET handled=excluded.handled,warning_handled_at=excluded.warning_handled_at,
          claim_name=NULL,claim_run=NULL,lease_until=NULL WHERE warning_handled_at IS NULL`);
      for(const row of closed)finish.run(Number(row.seq),now,now);
      this.db.prepare(`INSERT INTO watch_superagent_work(seq,warning_handled_at)
        SELECT seq,? FROM watch_events WHERE id=? ON CONFLICT(seq) DO UPDATE SET warning_handled_at=excluded.warning_handled_at
        WHERE warning_handled_at IS NULL`).run(now,source);
      // A Start work request left from before the read-only dashboard (#976): once the owner dealt with it, a late pick-up must not start it twice.
      this.db.prepare(`UPDATE watch_superagent_work SET handled=?,claim_name=NULL,claim_run=NULL,lease_until=NULL
        WHERE handled IS NULL AND seq=(SELECT seq FROM watch_events WHERE id=? AND kind='start-request')`).run(now,source);
      this.append({superagent:by,event:id,action:'mark warning handled',result:'handled',...reason?{reason}:{},...by!=='owner'?{authority:'owner' as const}:{}},now);
      return true;
    }
  }

  /** Appends to the action log inside the caller's transaction. */
  append(input:ActionInput,now:number):SuperagentAction {
    const record={...input,event:input.event??null,decision:input.decision??null,reason:input.reason??null,time:iso(now)};
    let body=this.output.json(record);
    if(Buffer.byteLength(body)>retentionBytes){
      record.decision='Decision exceeds the audit size limit.';
      record.reason=null;
      body=this.output.json(record);
    }
    const result=this.db.prepare(`INSERT INTO watch_superagent_log(superagent,generation,body,bytes)
      VALUES (?,(SELECT credential FROM watch_superagents WHERE name=?),?,?)`)
      .run(record.superagent,record.superagent,body,Buffer.byteLength(body));
    if(record.event)this.settleChatReminders(record.superagent,record.event);
    this.db.prepare(`DELETE FROM watch_superagent_log WHERE id IN (SELECT id FROM (
      SELECT id,row_number() OVER (ORDER BY id DESC) n,sum(bytes) OVER (ORDER BY id DESC) bytes FROM watch_superagent_log)
      WHERE n>? OR bytes>?)`).run(retentionCount,retentionBytes);
    return {...JSON.parse(body),id:Number(result.lastInsertRowid)};
  }

  log(name?:string):SuperagentAction[]{
    return this.db.prepare(`SELECT id,body FROM watch_superagent_log WHERE (? IS NULL OR superagent=?
      AND generation=(SELECT credential FROM watch_superagents WHERE name=?)) ORDER BY id DESC`).all(name??null,name??null,name??null)
      .map(row=>({...JSON.parse(String(row.body)),id:Number(row.id)}));
  }

  note(name:string,text:string,now=Date.now()){
    return this.transact(()=>{
      this.db.prepare('INSERT INTO watch_superagent_notes(name,time,text) VALUES (?,?,?)').run(name,now,text);
      this.db.prepare(`DELETE FROM watch_superagent_notes WHERE name=? AND id NOT IN
        (SELECT id FROM watch_superagent_notes WHERE name=? ORDER BY id DESC LIMIT ?)`).run(name,name,noteCount);
      this.append({superagent:name,action:'note',decision:text,result:'ok'},now);
      return {time:iso(now),text};
    });
  }

  notes(name:string){
    return this.db.prepare('SELECT time,text FROM watch_superagent_notes WHERE name=? ORDER BY id DESC').all(name)
      .map(row=>({time:iso(Number(row.time)),text:String(row.text)}));
  }

  private schedule(row:ScheduleRow):SuperagentSchedule {
    return {name:row.name,registration:row.registration,cron:row.cron??undefined,at:row.once_at??undefined,
      note:row.note===null?undefined:this.output.text(row.note),
      paused:!!row.paused,nextRun:time(row.next_run),lastRun:time(row.last_run)};
  }

  schedules(name?:string){
    return (this.db.prepare('SELECT * FROM watch_schedules WHERE (? IS NULL OR registration=?) ORDER BY name').all(name??null,name??null) as ScheduleRow[])
      .map(row=>this.schedule(row));
  }

  addSchedule(input:ScheduleInput,now=Date.now(),actor='owner'){
    const next=firstScheduleTime(input,now);
    return this.transact(()=>this.insertSchedule(input,next,actor,now));
  }

  private insertSchedule(input:ScheduleInput,next:number,actor:string,now:number){
    if(!input.name.trim()||input.name.length>80||/[\x00-\x1f]/.test(input.name))throw Error('Use a schedule name of up to 80 printable characters.');
    const registration=this.db.prepare('SELECT document FROM watch_registrations WHERE name=?').get(input.registration);
    if(!registration)throw Error('No watcher is registered with that name.');
    if(!['wait','superagent'].includes(JSON.parse(String(registration.document)).wake.method))throw Error('Schedules require a local wait or superagent registration.');
    if(this.db.prepare('SELECT 1 FROM watch_schedules WHERE name=?').get(input.name))throw Error('A schedule with that name already exists.');
    this.db.prepare(`INSERT INTO watch_schedules(name,registration,cron,once_at,note,next_run) VALUES (?,?,?,?,?,?)`)
      .run(input.name,input.registration,input.cron??null,input.at??null,input.note??null,next);
    this.append({superagent:actor,action:'add schedule',reason:input.name,result:'ok'},now);
    return this.schedule(this.db.prepare('SELECT * FROM watch_schedules WHERE name=?').get(input.name) as ScheduleRow);
  }

  removeSchedule(name:string,now=Date.now(),actor='owner'){
    return this.transact(()=>{
      if(!this.db.prepare('DELETE FROM watch_schedules WHERE name=? AND (? = ? OR registration=?)').run(name,actor,'owner',actor).changes)
        throw Error('No schedule with that name is in scope.');
      this.append({superagent:actor,action:'remove schedule',reason:name,result:'ok'},now);
    });
  }

  /** `by` is the owner, or an identity with owner authority for all projects (#76). */
  pauseSchedule(name:string,paused:boolean,now=Date.now(),by='owner'){
    return this.transact(()=>{
      if(!this.db.prepare('UPDATE watch_schedules SET paused=? WHERE name=?').run(Number(paused),name).changes)throw Error('No schedule has that name.');
      this.append({superagent:by,action:paused?'pause schedule':'resume schedule',reason:name,result:'ok',...by!=='owner'?{authority:'owner' as const}:{}},now);
    });
  }

  private markEscalated(seq:number,event:WatchEvent,recipient:string,reason:string,now:number,by='system'){
    if(!this.db.prepare('UPDATE watch_superagent_work SET escalated=?,escalation=? WHERE seq=? AND escalated IS NULL')
      .run(now,reason,seq).changes)return;
    this.append({superagent:by,event:event.id,action:'escalate',reason,result:'unhandled'},now);
    this.emitEscalation(event,recipient,reason,now);
  }

  settleEventDeadlines(id:string,now:number){
    const row=this.db.prepare(`SELECT coalesce(source.seq,e.seq) AS seq FROM watch_events e
      LEFT JOIN watch_events source ON e.kind='escalation' AND source.id=json_extract(e.body,'$.relatedEvent')
      WHERE e.id=?`).get(id);
    if(row)this.settleDeadlines(Number(row.seq),now);
  }

  private metaValue(key:string){return this.db.prepare('SELECT value FROM watch_meta WHERE key=?').get(key)?.value as string|undefined;}
  private setMetaValue(key:string,value:string|number){this.db.prepare('INSERT OR REPLACE INTO watch_meta VALUES (?,?)').run(key,String(value));}

  /** Whether the identity came back from a gap and has not yet been sent its one catch-up message. */
  resumePending(name:string){return this.metaValue('resume-pending:'+name)!==undefined;}
  /**
   * The catch-up written at `at` was sent or read: it covers every absence up to then, so the chat's next heartbeat or reconnect cannot ask
   * for it again (#905). A boot or an update noted while it was on its way still owes the chat a digest, which starts where this one ended.
   */
  clearResumePending(name:string,at=Date.now()){
    if(Number(this.metaValue('resume-boot:'+name)??0)>at)this.setMetaValue('resume-since:'+name,Math.max(at,this.resumeSince(name)));
    else this.db.prepare('DELETE FROM watch_meta WHERE key IN (?,?)').run('resume-pending:'+name,'resume-boot:'+name);
    this.clearResumeGap(name);
    this.setMetaValue('resume-covered:'+name,Math.max(at,Number(this.metaValue('resume-covered:'+name)??0)));
  }
  /** When a sent or read digest last covered this identity's absences, if one ever did. */
  resumeCovered(name:string):number|undefined{
    const value=Number(this.metaValue('resume-covered:'+name)??NaN);
    return Number.isFinite(value)?value:undefined;
  }
  /** A boot owes the chat its digest even when no event waits (public #55 item E); a sent digest, boot or contact, clears it. */
  bootResumeDue(name:string){return this.metaValue('resume-boot:'+name)!==undefined&&this.resumePending(name);}
  /** The Factory booted: this chat gets the one catch-up message without waiting for its next contact. */
  noteBoot(name:string,since:number,now:number){
    this.noteChatAway(name,since,now);
    this.setMetaValue('resume-boot:'+name,now);
  }
  /** An applied update owes the chat its digest, which starts no later than the update, so the digest names it (#1143). */
  noteUpdate(name:string,at:number,now:number){
    this.noteBoot(name,at,now);
    if(Number(this.metaValue('resume-since:'+name))>at)this.setMetaValue('resume-since:'+name,at);
  }

  /** The chat heard of these holds and questions: from a message, or by reading them. */
  chatTold(name:string,events:string[]){
    const insert=this.db.prepare(`INSERT OR IGNORE INTO watch_superagent_chat_told(name,seq)
      SELECT c.name,e.seq FROM watch_superagent_chats c,watch_events e WHERE c.name=? AND e.id=? AND e.kind='needs-owner'`);
    for(const event of events)insert.run(name,event);
  }
  /**
   * The identity runs a command on this request, or on one ticket of it. A command that succeeded makes what ends around it the
   * chat's own doing; a refused or failed one counts for nothing. While it runs, the time is kept negative.
   */
  noteChatActed(name:string,goal:string,outcome:string|undefined,phase:'started'|'succeeded'|'failed',now=Date.now()){
    this.db.prepare(`UPDATE watch_superagent_chat_told SET acted=? WHERE name=?
      AND seq IN (SELECT seq FROM watch_events WHERE goal=? AND (? IS NULL OR outcome=?))${phase==='succeeded'?'':phase==='started'?
      ' AND (acted IS NULL OR acted<0)':' AND acted<0'}`)
      .run(phase==='failed'?null:phase==='started'?-now:now,name,goal,outcome??null,outcome??null);
  }
  /**
   * What the chat heard of that is over now. `news` was answered or went away elsewhere; `own` the chat did itself, so it hears nothing
   * about it. An answer sent but not yet confirmed counts as its own. Who settled it is taken from the record; only where nothing
   * records that (a cancel, say) does the time of the chat's own command decide. What ends while such a command runs waits for its result.
   */
  chatOver(name:string,now=Date.now()){
    const rows=this.db.prepare(`SELECT t.seq,e.id,e.goal,CASE
        WHEN w.intent_by IS t.name OR json_extract(w.resolution,'$.actor') IS t.name
          OR EXISTS (SELECT 1 FROM watch_events r WHERE r.kind='hold-resolved' AND r.recipient=t.name AND r.replay_only=0
            AND json_extract(r.body,'$.relatedEvent')=e.id) THEN 'own'
        WHEN w.resolution IS NOT NULL THEN 'news'
        WHEN t.acted>0 AND abs(w.handled-t.acted)<=? THEN 'own'
        WHEN t.acted<0 AND ?+t.acted<=? THEN 'running'
        ELSE 'news' END AS whose
      FROM watch_superagent_chat_told t JOIN watch_events e USING(seq) JOIN watch_superagent_work w USING(seq)
      WHERE t.name=? AND w.handled IS NOT NULL ORDER BY t.seq`).all(chatOwnActionMs,now,chatOwnActionMs,name);
    const of=(whose:string)=>rows.filter(row=>row.whose===whose).map(row=>({seq:Number(row.seq),event:String(row.id),goal:row.goal as string|null}));
    return {news:of('news'),own:of('own')};
  }
  forgetChatTold(name:string,seqs:number[]){
    const remove=this.db.prepare('DELETE FROM watch_superagent_chat_told WHERE name=? AND seq=?');
    for(const seq of seqs)remove.run(name,seq);
  }

  /** The chat was sent this event, or was told that its deadline passed: a hold is repeated from now on until the chat acts on it (#1110). */
  remindChat(name:string,event:string,now:number){
    this.db.prepare(`UPDATE watch_superagent_chat_sent SET remind_at=?,reminders=0 WHERE name=? AND seq=(
      SELECT seq FROM watch_events WHERE id=? AND kind IN ${ownerNoticeKinds})`).run(now+chatReminderMs,name,event);
  }
  /** The chat acted on the hold or on its escalation, or read everything that waits (no event): nothing it was sent is lost. */
  settleChatReminders(name:string,event?:string){
    this.db.prepare(`UPDATE watch_superagent_chat_sent SET remind_at=NULL WHERE name=?1 AND remind_at IS NOT NULL AND (?2 IS NULL OR seq IN (
      SELECT seq FROM watch_events WHERE id=?2 OR id=(SELECT json_extract(body,'$.relatedEvent') FROM watch_events WHERE id=?2)))`).run(name,event??null);
  }
  /** The chat was sent this hold and has read it since, so it knows that it waits for the owner. */
  chatKnowsHold(name:string,event:string){
    return !!this.db.prepare(`SELECT 1 FROM watch_superagent_chat_sent s JOIN watch_events e USING(seq)
      WHERE s.name=? AND e.id=? AND e.kind IN ${ownerNoticeKinds} AND s.remind_at IS NULL`).get(name,event);
  }
  /** The chat was sent a digest of everything that waits, so each reminder starts its wait again; `reminded` makes the next one longer. */
  postponeChatReminders(name:string,now:number,reminded:boolean){
    this.db.prepare(`UPDATE watch_superagent_chat_sent SET reminders=reminders+?1,remind_at=?2+min(?3*(1<<min(reminders+?1,10)),?4)
      WHERE name=?5 AND remind_at IS NOT NULL`).run(Number(reminded),now,chatReminderMs,chatReminderLongestMs,name);
  }
  /**
   * The holds the chat was sent that still wait and that it has not acted on, once one of them is due. A chat at work gets none, because it
   * runs commands and so reads its messages, except for a hold whose deferral ended (`remind_at` 0): that is news to it.
   */
  chatReminders(name:string,now:number){
    const rows=this.db.prepare(`SELECT e.id,e.goal,s.remind_at FROM watch_superagent_chat_sent s JOIN watch_superagents a USING(name)
      JOIN watch_superagent_deliveries d USING(name,seq) JOIN watch_events e USING(seq) LEFT JOIN watch_superagent_work w USING(seq)
      WHERE s.name=? AND s.remind_at IS NOT NULL AND (s.remind_at=0 OR a.heartbeat IS NULL OR a.heartbeat<=?)
      AND ${superagentEventOpen('s.name')} AND (w.claim_name IS NULL OR w.lease_until<=?) ORDER BY e.seq`).all(name,now-chatReminderMs,now);
    return rows.some(row=>Number(row.remind_at)<=now)?rows.map(row=>({event:String(row.id),goal:row.goal as string|null})):[];
  }

  /** A message that reached the chat ends the silence that preceded it; a later reconnect is not a resume because of it (review M4). */
  clearResumeGap(name:string){this.db.prepare('DELETE FROM watch_meta WHERE key=?').run('resume-gap:'+name);}
  /** A chat that connects after a silence longer than the away threshold is the identity coming back: it gets the one catch-up message. */
  noteChatReturn(name:string,now:number){
    const gap=this.metaValue('resume-gap:'+name),covered=Number(this.metaValue('resume-covered:'+name)??NaN);
    if(gap!==undefined&&!(Number.isFinite(covered)&&covered>=Number(gap)))this.setMetaValue('resume-pending:'+name,now);
  }
  /** A chat that could not be reached missed events through no choice of its own, so its next message is the catch-up (public #55). */
  noteChatAway(name:string,since:number,now:number){
    if(this.metaValue('resume-pending:'+name)!==undefined)return;
    this.setMetaValue('resume-since:'+name,since);
    this.setMetaValue('resume-pending:'+name,now);
  }

  /** When the identity was last away: the heartbeat before its latest gap, or its registration. */
  resumeSince(name:string){
    const marked=this.metaValue('resume-since:'+name);
    if(marked!==undefined)return Number(marked);
    return Date.parse(String(this.db.prepare('SELECT created FROM watch_registrations WHERE name=?').get(name)?.created));
  }

  /** Recorded Factory downtime, oldest first. */
  downtime():Downtime[]{
    try{return JSON.parse(this.metaValue('downtime')??'[]') as Downtime[];}catch{return [];}
  }

  /**
   * Time the Factory was off or paused is not lateness. Every open pick-up and handling deadline that had not passed when the
   * interval began moves by the interval's uncounted length and never falls inside the grace period after `to` (public #55).
   */
  recordDowntime(from:number,to:number,reason:string,grace=resumeGraceMs){
    if(!(to>from))return;
    const prior=this.downtime();
    const counted=to-from-prior.reduce((sum,item)=>sum+Math.max(0,Math.min(to,item.to)-Math.max(from,item.from)),0);
    this.setMetaValue('downtime',JSON.stringify([...prior,{from,to,reason}].slice(-50)));
    if(counted<=0)return;
    const open=`seq IN (SELECT seq FROM watch_superagent_work WHERE handled IS NULL AND escalated IS NULL)`;
    this.db.prepare(`UPDATE watch_superagent_deliveries SET pickup=max(pickup+?,?) WHERE pickup>? AND ${open}`).run(counted,to+grace,from);
    this.db.prepare(`UPDATE watch_superagent_work SET handling_due=max(handling_due+?,?) WHERE handling_due>? AND handled IS NULL AND escalated IS NULL`)
      .run(counted,to+grace,from);
    this.db.prepare(`UPDATE watch_events SET owner_pickup_due=max(owner_pickup_due+?,?) WHERE owner_pickup_due>? AND owner_escalation IS NULL`)
      .run(counted,to+grace,from);
  }

  /** Whether the deliberate pause is on now. Ending a pause records its length as downtime once. */
  syncPause(now:number){
    const paused=this.pauseSource?.(),since=this.metaValue('pause-since');
    if(paused){
      if(since===undefined)this.setMetaValue('pause-since',Math.min(now,Date.parse(paused.since)||now));
      return true;
    }
    if(since!==undefined){
      this.db.prepare("DELETE FROM watch_meta WHERE key='pause-since'").run();
      this.recordDowntime(Number(since),now,'paused');
    }
    return false;
  }

  /** The Factory is down or paused, so no deadline runs. A detector that stopped reporting means the dashboard is not running. */
  frozen(now:number){
    if(this.syncPause(now))return true;
    const detector=Number(this.metaValue('detector')??NaN);
    // The detector reports in wall-clock time, so staleness is judged by the wall clock too.
    return Number.isFinite(detector)&&Date.now()-detector>factoryDownAfterMs;
  }

  settleDeadlines(seq:number,now:number){
    const settle=()=>{
      if(this.frozen(now))return;
      const row=this.db.prepare(`SELECT e.body,w.handling_name,w.handling_due,e.owner_pickup_due,
        (SELECT min(d.pickup) FROM watch_superagent_deliveries d LEFT JOIN watch_listeners l USING(name)
          WHERE d.seq=w.seq AND coalesce(l.paused,0)=0) AS pickup,
        (SELECT d.name FROM watch_superagent_deliveries d LEFT JOIN watch_listeners l USING(name)
          WHERE d.seq=w.seq AND coalesce(l.paused,0)=0 ORDER BY d.pickup,d.name LIMIT 1) AS recipient
        FROM watch_superagent_work w JOIN watch_events e USING(seq)
        WHERE w.seq=? AND w.handled IS NULL AND w.escalated IS NULL AND e.acknowledged=0 AND w.deferred_at IS NULL`).get(seq);
      if(this.resumeDeferred(seq,now,undefined))return;
      const due=row?.handling_due??row?.owner_pickup_due??row?.pickup;
      if(!row||due==null||Number(due)>now)return;
      const event=JSON.parse(String(row.body)) as WatchEvent;
      if(row.handling_due==null&&this.closeAtPickup?.(event,now))return;
      // Such an ending is information: it needs no pick-up, so a missed window never escalates it (public #50).
      if(row.handling_due==null&&endingAsksNothing(event))return;
      if(row.handling_due==null&&routineEvent(event)||budgetWarning(event)){
        // A missed idle event stays pending for the superagent until a newer one reaches the same identity: then it closes, so
        // pending idle events never pile up (#76 review). A notice stays until the owner marks it handled.
        if(event.kind==='idle'&&this.db.prepare(`SELECT 1 FROM watch_events newer JOIN watch_superagent_deliveries d USING(seq)
          WHERE newer.kind='idle' AND newer.seq>? AND d.name IN (SELECT name FROM watch_superagent_deliveries WHERE seq=?) LIMIT 1`).get(seq,seq)){
          this.db.prepare('UPDATE watch_superagent_work SET handled=? WHERE seq=? AND handled IS NULL').run(now,seq);
          this.append({superagent:'system',event:event.id,action:'supersede idle',reason:'A newer idle event reached the same superagent.',result:'closed'},now);
        }
        return;
      }
      let recipient=row.recipient;
      // The chat banner already tells the owner that every event for this chat is stuck, so each one is not escalated too.
      // The pick-up window restarts when the chat is reachable again. Another recipient that missed its own window still escalates.
      if(row.handling_due==null&&row.owner_pickup_due==null&&this.chatUnreachable(String(row.recipient??''))){
        recipient=(this.db.prepare(`SELECT d.name,c.failure FROM watch_superagent_deliveries d LEFT JOIN watch_listeners l USING(name)
          LEFT JOIN watch_superagent_chats c USING(name) WHERE d.seq=? AND coalesce(l.paused,0)=0 AND d.pickup<=? ORDER BY d.pickup,d.name`)
          .all(seq,now) as {name:string;failure:string|null}[]).find(other=>!chatSessionMissing(other.failure))?.name;
        if(!recipient)return;
      }
      this.markEscalated(seq,event,String(row.handling_name??recipient??'owner'),
        row.handling_due==null?pickupMissed:handlingMissed,now);
    };
    if(this.db.isTransaction)settle();
    else this.transact(settle);
  }

  /** Gives a superagent's undelivered events a full pick-up window from now, once its chat can receive them again. */
  restartPickups(name:string,now:number){
    this.db.prepare(`UPDATE watch_superagent_deliveries SET pickup=max(pickup,?+(SELECT o.pickup FROM watch_superagents o WHERE o.name=?))
      WHERE name=? AND seq IN (SELECT seq FROM watch_superagent_work WHERE handled IS NULL AND escalated IS NULL)`).run(now,name,name);
  }

  private chatUnreachable(name:string){
    const chat=this.db.prepare('SELECT failure FROM watch_superagent_chats WHERE name=?').get(name);
    return chatSessionMissing(chat?.failure as string|undefined);
  }

  /** The hold returns as a normal event once its goal ended (`goal`) or its time passed (no goal): fresh deadlines, offered again. */
  resumeDeferred(seq:number,now:number,goal:string|undefined){
    const work=this.work(seq);
    if(!work||work.deferred_at==null||work.handled!=null)return false;
    if(goal===undefined?work.deferred_until==null||work.deferred_until>now:work.deferred_goal!==goal)return false;
    const event=this.db.prepare('SELECT id,body FROM watch_events WHERE seq=?').get(seq)!;
    this.db.prepare(`UPDATE watch_superagent_work SET deferred_at=NULL,deferred_by=NULL,deferred_reason=NULL,deferred_goal=NULL,deferred_until=NULL,
      handling_due=NULL WHERE seq=?`).run(seq);
    this.db.prepare(`UPDATE watch_superagent_deliveries SET replay=1,offered_run=NULL,
      pickup=?+(SELECT pickup FROM watch_superagents o WHERE o.name=watch_superagent_deliveries.name) WHERE seq=?`).run(now,seq);
    this.db.prepare(`UPDATE watch_events SET owner_pickup_due=(SELECT min(pickup) FROM watch_superagent_deliveries WHERE seq=watch_events.seq)
      WHERE seq=? AND owner_pickup_due IS NOT NULL AND owner_escalation IS NULL`).run(seq);
    this.db.prepare(`INSERT OR IGNORE INTO watch_pending_holds(name,seq) SELECT name,seq FROM watch_superagent_deliveries WHERE seq=?`).run(seq);
    // A chat gets each event once, so the hold comes back to it as a reminder.
    this.db.prepare('UPDATE watch_superagent_chat_sent SET remind_at=0,reminders=0 WHERE seq=?').run(seq);
    const reason=goal===undefined?'The deferral time passed.':`Goal ${goal} ended.`;
    this.append({superagent:'system',event:String(event.id),action:'resume deferred hold',reason:work.deferred_reason??undefined,
      decision:reason,result:'ok'},now);
    return true;
  }

  /** A goal ended: every hold deferred until it returns. */
  resumeDeferredForGoal(goal:string,now:number){
    for(const row of this.db.prepare('SELECT seq FROM watch_superagent_work WHERE deferred_goal=? AND handled IS NULL').all(goal))
      this.resumeDeferred(Number(row.seq),now,goal);
  }

  /**
   * Parks a claimed owner hold on purpose until another goal ends or a time passes. The identity needs the same claim it needs to
   * answer or escalate the hold; the owner still sees the hold and can answer it at any time. A new claim ends the deferral.
   * `notNow`: the owner chose it, so it also settles an escalation of the hold, which can be raised anew once the time passed.
   */
  defer(id:string,actor:SuperagentActor,input:{reason:string;goal?:string;until?:number;notNow?:true},now=Date.now()){
    return this.withWork(id,actor,now,({seq,event,work})=>{
      if(!ownerNotice(event.kind)||work?.handled!=null)throw Error('Choose an open owner hold to defer.');
      if(work?.escalated!=null&&!input.notNow)throw Error('This hold was already escalated to the owner. The owner decides it. When they say to leave it for later, '+
        `owner authority for the project lets you defer it: crucible superagent permissions ${actor.name} --grant owner --project ${event.project??'<id>'}.`);
      this.requireClaim(work,actor,now);
      if(work?.attempt)throw Error('Wait for the submitted decision before deferring this hold.');
      if((input.goal===undefined)===(input.until===undefined))throw Error('Choose a goal to wait for or a time, not both.');
      if(input.until!==undefined&&input.until<=now)throw Error('Use a time in the future.');
      if(input.goal!==undefined){
        // Only the end of a goal the watcher follows as running returns the hold. A typo or an ended goal would park it for good.
        if(input.goal===event.goal)throw Error('A hold cannot wait for its own goal to end. Use --until <time>.');
        const checkpoint=this.db.prepare('SELECT document FROM watch_checkpoint WHERE id=1').get();
        const {active=[],details={}}=checkpoint?JSON.parse(String(checkpoint.document)) as
          {active?:string[];details?:Record<string,{project?:string|null}>}:{};
        const ended=this.db.prepare("SELECT 1 FROM watch_events WHERE kind='goal-ended' AND goal=?").get(input.goal);
        // A project-scoped identity waits only for goals of its project, and learns nothing about other projects' goals.
        const scope=JSON.parse(String(this.db.prepare('SELECT document FROM watch_registrations WHERE name=?').get(actor.name)?.document??'{}'));
        if(!active.includes(input.goal)||ended||scope.project&&details[input.goal]?.project!==scope.project)
          throw Error(`Goal ${input.goal} is not running, so its end would never return this hold. Check the goal ID, or use --until <time>.`);
      }
      this.clearClaim(seq);
      if(work?.escalated!=null){
        this.db.prepare('UPDATE watch_superagent_work SET escalated=NULL,escalation=NULL WHERE seq=?').run(seq);
        this.db.prepare('UPDATE watch_events SET owner_escalation=NULL WHERE seq=? AND owner_pickup_due IS NOT NULL').run(seq);
        for(const row of this.db.prepare(`UPDATE watch_events SET replay_only=1 WHERE kind='escalation' AND replay_only=0
          AND json_extract(body,'$.relatedEvent')=? RETURNING seq`).all(id)){
          this.db.prepare(`INSERT INTO watch_superagent_work(seq,handled) VALUES (?,?) ON CONFLICT(seq) DO UPDATE SET handled=excluded.handled`).run(Number(row.seq),now);
          this.clearClaim(Number(row.seq));
        }
      }
      this.db.prepare(`UPDATE watch_superagent_work SET deferred_at=?,deferred_by=?,deferred_reason=?,deferred_goal=?,deferred_until=?,
        handling_due=NULL,intent=NULL,intent_by=NULL WHERE seq=?`).run(now,actor.name,input.reason,input.goal??null,input.until??null,seq);
      this.append({superagent:actor.name,event:id,action:'defer',reason:input.reason,
        decision:(input.notNow?'Not now. ':'')+(input.goal!==undefined?`Until goal ${input.goal} ends.`:`Until ${dayAndTime(input.until!)}.`),result:'ok',
        ...input.notNow?{authority:'owner' as const}:{}},now);
      return {goal:input.goal,until:input.until!==undefined?iso(input.until):undefined};
    });
  }

  settleRegistration(name:string,now:number){
    for(const row of this.db.prepare(`SELECT w.seq FROM watch_superagent_work w WHERE w.handled IS NULL AND w.escalated IS NULL
      AND (w.claim_name=? OR EXISTS (SELECT 1 FROM watch_superagent_deliveries d WHERE d.seq=w.seq AND d.name=?))`).all(name,name))
      this.settleDeadlines(Number(row.seq),now);
  }

  escalateHold(id:string,actor:SuperagentActor,reason:string,now:number){
    this.withWork(id,actor,now,({seq,event,work})=>{
      if(!ownerNotice(event.kind)||work?.handled!=null)throw Error('Choose an open owner hold to escalate.');
      if(work?.escalated!=null&&!deadlineMissed(work.escalation))return;
      this.requireClaim(work,actor,now);
      if(work?.attempt)throw Error('Wait for the submitted decision before escalating this hold.');
      this.clearClaim(seq);
      // The owner knows that the deadline passed; the same escalation now says what they decide (#1144).
      this.db.prepare('UPDATE watch_superagent_work SET escalated=NULL WHERE seq=?').run(seq);
      this.markEscalated(seq,event,actor.name,reason,now,actor.name);
    });
  }

  escalateOwner(seq:number,event:WatchEvent,now:number){
    const escalate=()=>{
      this.settleDeadlines(seq,now);
      this.markEscalated(seq,event,'owner','The owner requested escalation.',now,'owner');
    };
    if(this.db.isTransaction)escalate();
    else this.transact(escalate);
  }

  tick(now:number,emit:(candidate:WatchCandidate,time:string)=>void){
    if(!this.frozen(now))this.expireOwedEndings(now);
    for(const row of this.db.prepare('SELECT seq FROM watch_superagent_work WHERE handled IS NULL AND escalated IS NULL ORDER BY seq').all())
      this.settleDeadlines(Number(row.seq),now);
    this.db.prepare('DELETE FROM watch_superagent_runs WHERE finished IS NOT NULL AND started<=?').run(now-day);
    const due=this.db.prepare('SELECT * FROM watch_schedules WHERE paused=0 AND next_run<=? ORDER BY next_run,name LIMIT 64').all(now) as ScheduleRow[];
    for(const row of due){
      const registration=JSON.parse(String(this.db.prepare('SELECT document FROM watch_registrations WHERE name=?').get(row.registration)!.document));
      emit({key:row.name,recipient:row.registration,event:{kind:'scheduled',project:registration.project??null,goal:registration.goal??null,
        ticket:null,reason:'A scheduled reminder is due.',schedule:row.name,note:row.note??undefined,scheduledAt:iso(row.next_run!)}},iso(now));
      this.db.prepare('UPDATE watch_schedules SET next_run=?,last_run=? WHERE name=?').run(row.cron?nextCronTime(row.cron,now):null,now,row.name);
    }
    const expired=this.db.prepare(`SELECT e.id,w.claim_name,w.claim_run FROM watch_superagent_work w JOIN watch_events e USING(seq)
      WHERE w.lease_until<=? LIMIT 128`).all(now);
    for(const row of expired){
      this.abandonClaim(String(row.id),now,true);
      // The session that held it, so only that session renews it later (#76 review).
      this.append({superagent:'system',event:String(row.id),action:'expire claim',reason:String(row.claim_name),
        ...row.claim_run?{decision:sessionRunRecord(String(row.claim_run))}:{},result:'released'},now);
    }
  }

  registrations(now=Date.now(),legacy=false):SuperagentRegistration[]{
    const superagents=new Map((legacy?[]:inspectSuperagents(this.db,now)).map(superagent=>[superagent.name,superagent]));
    const chats=new Map<string,NonNullable<SuperagentRegistration['chat']>>();
    if(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='watch_superagent_chats'").get()){
      for(const row of this.db.prepare('SELECT name,session,failure FROM watch_superagent_chats').iterate())
        chats.set(String(row.name),{session:String(row.session),failure:row.failure as string|null});
      if(this.db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chat_replacements') WHERE name='failure'").get()){
        for(const row of this.db.prepare(`SELECT name,session,failure FROM watch_superagent_chat_replacements
          WHERE failure IS NOT NULL ORDER BY id`).iterate()){
          const chat=chats.get(String(row.name));
          if(chat)(chat.replacementFailures??=[]).push({session:String(row.session),reason:String(row.failure)});
        }
      }
      if(!legacy)for(const [name,missed] of this.missedChatEvents(now)){
        const chat=chats.get(name);
        if(chat)chat.missed=missed;
      }
    }
    const recipient=legacy?'NULL':'e.recipient';
    const newest=this.db.prepare(`SELECT id FROM watch_events e WHERE ${recipient}=? OR ${recipient} IS NULL
      AND e.kind IN (SELECT value FROM json_each(?,'$.events')) AND (? IS NULL OR e.project=?) AND (? IS NULL OR e.goal=?)
      AND (json_extract(e.body,'$.time')>=? OR EXISTS(SELECT 1 FROM watch_open_holds h WHERE h.seq=e.seq))
      ORDER BY e.seq DESC LIMIT 1`);
    return this.db.prepare(legacy?'SELECT document,created FROM watch_registrations ORDER BY name':
      `SELECT document,created,paused,last_event,last_wake,result FROM watch_registrations LEFT JOIN watch_listeners USING(name)
      ORDER BY watch_registrations.name`).all().map(row=>{
      const {name,project,goal,events,wake}=JSON.parse(String(row.document));
      const event=newest.get(name,row.document!,project??null,project??null,goal??null,goal??null,row.created!);
      const superagent=superagents.get(name),waking=superagent&&this.waking(name,now);
      const view={name,project,goal,events,method:wake.method,paused:!!row.paused,lastEvent:(event?.id??row.last_event??null) as string|null,
        lastWake:time(row.last_wake as number|null),lastWakeResult:(row.result??null) as string|null,
        ...(chats.has(name)?{chat:chats.get(name)}:{}),superagent:waking?{...superagent!,waking}:superagent};
      return {...view,reach:superagentReach(view)};
    });
  }

  /**
   * Per connected chat, the events of its registration's scope that it was never sent, were not filtered with a recorded reason, and
   * are older than the identity's pick-up time: still open for it, or settled as a delivered ending after the chat connected (public #83).
   * A paused identity sends nothing on purpose, so it has none.
   */
  missedChatEvents(now:number,perChat=missedChatLimit){
    const missed=new Map<string,ChatMissedEvent[]>();
    const has=(sql:string)=>!!this.db.prepare(sql).get();
    if(!has("SELECT 1 FROM sqlite_schema WHERE name='watch_superagent_chat_filtered'")||
      !has("SELECT 1 FROM pragma_table_info('watch_superagent_chats') WHERE name='connected_through'"))return missed;
    const owed=has("SELECT 1 FROM sqlite_schema WHERE name='watch_superagent_chat_owed'")
      ?'AND NOT EXISTS (SELECT 1 FROM watch_superagent_chat_owed o WHERE o.name=c.name AND o.seq=e.seq)':'';
    // Each chat lists its own oldest misses, so one chat with many never hides another's.
    const rows=this.db.prepare(`SELECT name,id,kind,goal,time,pickup FROM (SELECT c.name,e.id,e.kind,e.goal,json_extract(e.body,'$.time') AS time,a.pickup,
      row_number() OVER (PARTITION BY c.name ORDER BY e.seq) AS n
      FROM watch_superagent_chats c JOIN watch_registrations r USING(name) JOIN watch_superagents a USING(name)
      LEFT JOIN watch_listeners l USING(name)
      CROSS JOIN watch_events e LEFT JOIN watch_superagent_work w ON w.seq=e.seq
      WHERE coalesce(l.paused,0)=0 AND e.replay_only=0 AND e.kind NOT IN ${remoteWriterChatKinds} AND e.kind!='progress'
        AND (e.recipient=c.name OR e.recipient IS NULL AND ${matchesWatchKind('e.kind',"SELECT value FROM json_each(r.document,'$.events')")}
          AND (json_extract(r.document,'$.project') IS NULL OR e.project=json_extract(r.document,'$.project'))
          AND (json_extract(r.document,'$.goal') IS NULL OR e.goal=json_extract(r.document,'$.goal')))
        AND (e.kind!='escalation' OR json_extract(e.body,'$.superagent') IS NOT c.name)
        AND NOT EXISTS (SELECT 1 FROM watch_superagent_chat_sent s WHERE s.name=c.name AND s.seq=e.seq)
        AND NOT EXISTS (SELECT 1 FROM watch_superagent_chat_filtered f WHERE f.name=c.name AND f.seq=e.seq) ${owed}
        AND (${superagentEventOpen('c.name')} AND w.claim_name IS NULL AND (e.seq>c.cursor OR e.seq>coalesce(c.connected_through,c.cursor)
            OR EXISTS (SELECT 1 FROM watch_pending_holds p WHERE p.name=c.name AND p.seq=e.seq))
          OR e.seq>coalesce(c.connected_through,c.cursor) AND e.kind='goal-ended' AND json_extract(w.resolution,'$.actor')='auto')
      ) WHERE n<=? ORDER BY name,n`).all(perChat) as {name:string;id:string;kind:WatchKind;goal:string|null;time:string;pickup:number}[];
    for(const row of rows){
      if(!(Date.parse(row.time)+Number(row.pickup)<now))continue;
      const list=missed.get(row.name)??[];
      list.push({event:String(row.id),kind:row.kind,goal:row.goal,time:String(row.time)});
      missed.set(row.name,list);
    }
    return missed;
  }

  snapshot(now=Date.now(),goals:string[]=[],legacy=false,readOnly=false):SuperagentSnapshot {
    if(!readOnly&&!legacy)this.transact(()=>{
      for(const row of this.db.prepare('SELECT seq FROM watch_superagent_work WHERE handled IS NULL AND escalated IS NULL').all())
        this.settleDeadlines(Number(row.seq),now);
    });
    const detector=this.db.prepare("SELECT value FROM watch_meta WHERE key='detector'").get();
    const hasPriorityReads=!!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='watch_priority_reads' AND type='table'").get();
    const replayOnly=legacy&&!this.db.prepare("SELECT 1 FROM pragma_table_info('watch_events') WHERE name='replay_only'").get()
      ?'0':'e.replay_only';
    const hasWarningClosure=!legacy&&!!this.db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_work') WHERE name='warning_handled_at'").get();
    const dashboardEvents=`e.seq IN (SELECT seq FROM watch_events ORDER BY seq DESC LIMIT 256)
      OR e.seq IN (SELECT seq FROM watch_open_holds)
      OR (e.kind='escalation' AND ${replayOnly}=0)
      OR (e.kind='banner' AND ${unresolvedEvent('e',legacy)} AND ${unreadEvent(legacy,hasPriorityReads,replayOnly)})`;
    const openEscalation=dashboardEscalation(legacy,replayOnly);
    const openBanner=`e.kind='banner' AND json_extract(e.body,'$.warningKey') IN (
      SELECT json_extract(edge.value,'$[0]') FROM watch_checkpoint c,json_each(c.document,'$.edges') edge WHERE c.id=1)`;
    const rows=this.db.prepare(legacy?`SELECT e.*,e.seq AS event_seq,(${openEscalation}) AS open_escalation,
      EXISTS (SELECT 1 FROM watch_open_holds h WHERE h.seq=e.seq) AS open_hold
      FROM watch_events e WHERE ${dashboardEvents} ORDER BY e.seq DESC`:
      `SELECT e.body,w.*,e.seq AS event_seq,e.replay_only,e.hold,e.hold_type,e.outcome,coalesce(e.recipient,'') AS recipient,
      e.acknowledged,(${openEscalation}) AS open_escalation,(${openBanner}) AS open_banner,
      EXISTS (SELECT 1 FROM watch_open_holds h WHERE h.seq=e.seq) AS open_hold,
      (SELECT json_group_array(name) FROM watch_superagent_deliveries d WHERE d.seq=e.seq) AS recipients
      FROM watch_events e LEFT JOIN watch_superagent_work w USING(seq)
      WHERE (e.kind!='escalation' OR e.replay_only=0 ${hasWarningClosure?'OR w.warning_handled_at IS NOT NULL':''}) AND (
      (w.escalated IS NOT NULL AND w.handled IS NULL) OR ${dashboardEvents}
      OR (${openBanner})
      OR w.handled IS NULL AND EXISTS (SELECT 1 FROM watch_superagent_deliveries d WHERE d.seq=e.seq))
      ORDER BY (w.escalated IS NOT NULL AND w.handled IS NULL) DESC,e.seq DESC`).all();
    const registrations=this.registrations(now,legacy);
    const cursors=new Map(this.db.prepare('SELECT name,cursor,progress_cursor,created FROM watch_registrations').all().map(row=>[String(row.name),row]));
    const pendingHolds=new Set(this.db.prepare('SELECT name,seq FROM watch_pending_holds').all().map(row=>JSON.stringify([row.name,row.seq])));
    const acknowledged=new Set(this.db.prepare('SELECT name,seq FROM watch_acknowledged').all().map(row=>JSON.stringify([row.name,row.seq])));
    const priorityReads=new Set(hasPriorityReads
      ?this.db.prepare('SELECT name,seq FROM watch_priority_reads').all().map(row=>JSON.stringify([row.name,row.seq])):[]);
    const events=rows.map((row):SuperagentEventView=>{
      const event=JSON.parse(String(row.body)) as WatchEvent,work=row as unknown as Work;
      const claim=this.liveClaim(work,now),recipients=row.recipients?JSON.parse(String(row.recipients)) as string[]:[];
      const {kind}=event;
      const ordinary=kind==='remote-writer-request'||kind==='remote-writer-cancelled'?[]:registrations.filter(r=>!r.superagent&&r.events.includes(kind)&&(!r.goal||r.goal===event.goal)&&
        (!r.project||r.project===event.project)&&(!!row.open_hold||event.time>=String(cursors.get(r.name)?.created)));
      const names=row.recipient?[String(row.recipient)]:[...new Set([...recipients,...ordinary.map(r=>r.name)])];
      const pending=names.some(name=>{
        const key=JSON.stringify([name,row.event_seq]),registration=cursors.get(name);
        return pendingHolds.has(key)||!!registration&&!row.replay_only&&!acknowledged.has(key)&&!priorityReads.has(key)&&
          Number(row.event_seq)>Number(event.kind==='progress'?registration.progress_cursor:registration.cursor);
      });
      const status=row.open_escalation?'unhandled':
        work.handled!=null||work.escalated!=null&&row.acknowledged?'handled':work.escalated!=null?'unhandled':claim?'claimed':
        recipients.length||pending||row.open_hold?'pending':'handled';
      return {event,status,registrations:names,
        ...(row.warning_handled_at!=null?{handledBy:'owner',handledAt:iso(Number(row.warning_handled_at))}:{}),
        ...(!legacy&&event.kind==='banner'&&event.warningKey&&!row.open_banner?{bannerOpen:false as const}:{}),
        ...(event.kind==='escalation'&&!row.open_escalation&&status!=='handled'?{escalationOpen:false as const}:{}),
        ...(claim?{claim:{name:claim.claim_name!,since:iso(claim.claimed!),until:iso(claim.lease_until!)}}:{}),
        ...(claim&&claim.claim_name!=='owner'&&work.handled==null&&row.open_hold&&row.hold_type?
          {claimedHold:{type:row.hold_type as NonNullable<WatchCandidate['holdType']>,
            id:row.hold==null?undefined:String(row.hold),outcome:row.outcome==null?undefined:String(row.outcome)}}:{}),
        ...(work.deferred_at!=null&&work.handled==null&&work.escalated==null?{deferred:{by:work.deferred_by!,since:iso(work.deferred_at),
          reason:work.deferred_reason!,...(work.deferred_goal?{goal:work.deferred_goal}:{}),
          ...(work.deferred_until!=null?{until:iso(work.deferred_until)}:{}),
          ...(row.open_hold&&row.hold_type?{hold:{type:row.hold_type as NonNullable<WatchCandidate['holdType']>,
            id:row.hold==null?undefined:String(row.hold),outcome:row.outcome==null?undefined:String(row.outcome)}}:{})}}:{}),
        ...(work.escalated!=null?{escalatedAt:iso(work.escalated),escalation:work.escalation!}:{})};
    });
    const answers=legacy?[]:this.db.prepare('SELECT body FROM watch_superagent_answers WHERE goal IN (SELECT value FROM json_each(?))').all(JSON.stringify(goals))
      .map(row=>JSON.parse(String(row.body)) as SuperagentAction);
    return {detectorHeartbeat:detector?time(Number(detector.value)):null,reachCheckedAt:iso(now),registrations,schedules:legacy?[]:this.schedules(),events,log:legacy?[]:this.log(),answers,notices:legacy?[]:this.selfApprovalNotices(),
      permissions:superagentPermissions};
  }
}
