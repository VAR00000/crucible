// The watcher side of removing a project: queued events and holds, superagent grants, owner authority, scopes and reminders.
// Plain functions over the watcher database so one transaction (WatchQueue.removeProjectData) covers all of it.
import type {DatabaseSync} from 'node:sqlite';

export interface WatchFootprint {
  /** Queued and retained events of the project or its goals, and how many are holds still open. */
  events:number;openHolds:number;
  /** Plain watchers scoped to the project or one of its goals. They are removed. */
  watchers:string[];
  /** Superagent identities whose scope is this project or one of its goals; the owner chooses whether each is removed. */
  scopedIdentities:string[];
  /** Owner authority and start grants naming the project, by identity. */
  grants:{identity:string;kind:'owner'|'start'}[];
  /** Schedules and identity notes naming the project. */
  reminders:{name:string;note:string}[];
  /** Schedules and notes of other scopes that merely mention the project or a goal by name: kept, listed so the owner knows. */
  mentioned:{name:string;note:string}[];
  answers:number;remoteWriterRequests:number;
}

const mentions=(text:string,words:string[])=>words.some(word=>new RegExp('(^|[^A-Za-z0-9._-])'+word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'($|[^A-Za-z0-9._-])').test(text));
const array=(value:unknown)=>{try{const parsed=JSON.parse(String(value??'[]'));return Array.isArray(parsed)?parsed:[];}catch{return [];}};
const exists=(db:DatabaseSync,table:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);

function scopeOf(document:unknown){
  try{return JSON.parse(String(document)) as {project?:string;goal?:string};}catch{return {};}
}

/** Names of the registrations (watchers and identities) scoped to the project or one of its goals: their schedules and notes belong to the project. */
function scopedRegistrations(db:DatabaseSync,project:string,goals:string[]){
  return new Set(db.prepare('SELECT name,document FROM watch_registrations').all()
    .filter(row=>{const scope=scopeOf(row.document);return scope.project===project||!!scope.goal&&goals.includes(scope.goal);}).map(row=>String(row.name)));
}
/** Reminders and notes: those scoped to the project or its goals go with it, those that only mention its name stay. */
function reminderRows(db:DatabaseSync,project:string,goals:string[]){
  const scoped=scopedRegistrations(db,project,goals),words=[project,...goals];
  const own:{kind:'schedule'|'note';key:string|number;name:string;note:string}[]=[],mentioned:{name:string;note:string}[]=[];
  for(const row of db.prepare("SELECT name,registration,coalesce(note,'') AS note FROM watch_schedules").all()){
    const item={kind:'schedule' as const,key:String(row.name),name:String(row.name),note:String(row.note)};
    if(scoped.has(String(row.registration)))own.push(item);else if(mentions(item.note,words))mentioned.push({name:item.name,note:item.note});
  }
  for(const row of db.prepare('SELECT id,name,text FROM watch_superagent_notes').all()){
    const item={kind:'note' as const,key:Number(row.id),name:String(row.name),note:String(row.text)};
    if(scoped.has(String(row.name)))own.push(item);else if(mentions(item.note,words))mentioned.push({name:item.name,note:item.note});
  }
  return {own,mentioned};
}

export function watchFootprint(db:DatabaseSync,project:string,goals:string[]):WatchFootprint {
  const list=JSON.stringify(goals);
  const events=db.prepare(`SELECT count(*) AS n,sum(EXISTS (SELECT 1 FROM watch_open_holds h WHERE h.seq=e.seq)) AS holds FROM watch_events e
    WHERE e.project=? OR e.goal IN (SELECT value FROM json_each(?))`).get(project,list)!;
  const superagents=new Set(db.prepare('SELECT name FROM watch_superagents').all().map(row=>String(row.name)));
  const watchers:string[]=[],scopedIdentities:string[]=[];
  for(const row of db.prepare('SELECT name,document FROM watch_registrations ORDER BY name').all()){
    const scope=scopeOf(row.document),name=String(row.name);
    if(scope.project!==project&&!(scope.goal&&goals.includes(scope.goal)))continue;
    (superagents.has(name)?scopedIdentities:watchers).push(name);
  }
  const grants:WatchFootprint['grants']=[];
  for(const row of db.prepare('SELECT name,owner_projects,start_grants FROM watch_superagents ORDER BY name').all()){
    if(array(row.owner_projects).includes(project))grants.push({identity:String(row.name),kind:'owner'});
    if(array(row.start_grants).some((grant:{project?:string})=>grant.project===project))grants.push({identity:String(row.name),kind:'start'});
  }
  const {own:reminders,mentioned}=reminderRows(db,project,goals);
  return {events:Number(events.n),openHolds:Number(events.holds??0),watchers,scopedIdentities,grants,reminders:reminders.map(({name,note})=>({name,note})),mentioned,
    answers:Number(db.prepare('SELECT count(*) AS n FROM watch_superagent_answers WHERE goal IN (SELECT value FROM json_each(?))').get(list)!.n),
    remoteWriterRequests:exists(db,'remote_writer_requests')?Number(db.prepare('SELECT count(*) AS n FROM remote_writer_requests WHERE project=?').get(project)!.n):0};
}

/**
 * Deletes everything of the footprint in the caller's transaction, and removes the project's goals from the detection checkpoint
 * so the observation loop never reports them as lost. Identities the owner chose to remove are removed by the caller beforehand.
 */
export function removeWatchProject(db:DatabaseSync,project:string,goals:string[]):{events:number;watchers:number;grants:string[];reminders:number;keptIdentities:string[]}{
  const list=JSON.stringify(goals);
  const eventSeqs=(extra='')=>`SELECT seq FROM watch_events WHERE project=? OR goal IN (SELECT value FROM json_each(?))${extra}`;
  const ids=db.prepare(`SELECT id FROM watch_events WHERE seq IN (${eventSeqs()})`).all(project,list).map(row=>String(row.id));
  const removed=JSON.stringify(ids);
  // Events about the removed ones (escalations of a hold) go with them.
  const seqs=JSON.stringify(db.prepare(`${eventSeqs()} UNION SELECT seq FROM watch_events
    WHERE json_extract(body,'$.relatedEvent') IN (SELECT value FROM json_each(?))`).all(project,list,removed).map(row=>Number(row.seq)));
  for(const table of ['watch_open_holds','watch_reads','watch_acknowledged','watch_pending_holds','watch_priority_reads','watch_goal_ending_reads',
    'watch_seen','watch_superagent_chat_sent','watch_superagent_chat_filtered','watch_superagent_chat_owed','watch_superagent_deliveries','watch_superagent_work'])
    if(exists(db,table))db.prepare(`DELETE FROM ${table} WHERE seq IN (SELECT value FROM json_each(?))`).run(seqs);
  db.prepare("DELETE FROM watch_meta WHERE key IN (SELECT 'resolved-wake:'||value FROM json_each(?)) OR key IN (SELECT 'goal-ended:'||value FROM json_each(?))").run(removed,list);
  const events=Number(db.prepare('DELETE FROM watch_events WHERE seq IN (SELECT value FROM json_each(?))').run(seqs).changes);
  db.prepare('DELETE FROM watch_superagent_answers WHERE goal IN (SELECT value FROM json_each(?))').run(list);
  if(exists(db,'remote_writer_requests'))db.prepare('DELETE FROM remote_writer_requests WHERE project=?').run(project);
  // The detector forgets the goals: an active one that vanished would otherwise be reported as ended with unknown state.
  const row=db.prepare('SELECT document FROM watch_checkpoint WHERE id=1').get();
  if(row){
    const state=JSON.parse(String(row.document)) as {active?:string[];details?:Record<string,unknown>;edges?:[string,string|null][]};
    const gone=new Set(goals);
    const next={...state,
      ...(state.active?{active:state.active.filter(goal=>!gone.has(goal))}:{}),
      ...(state.details?{details:Object.fromEntries(Object.entries(state.details).filter(([goal])=>!gone.has(goal)))}:{}),
      ...(state.edges?{edges:state.edges.filter(([key,goal])=>!(goal&&gone.has(goal))&&!ids.some(id=>key.includes(id)))}:{})};
    db.prepare('UPDATE watch_checkpoint SET document=? WHERE id=1').run(JSON.stringify(next));
  }
  const superagents=new Set(db.prepare('SELECT name FROM watch_superagents').all().map(item=>String(item.name)));
  const watchers=db.prepare('SELECT name,document FROM watch_registrations').all().filter(item=>{
    const scope=scopeOf(item.document);
    return !superagents.has(String(item.name))&&(scope.project===project||!!scope.goal&&goals.includes(scope.goal));
  }).map(item=>String(item.name));
  for(const name of watchers)db.prepare('DELETE FROM watch_registrations WHERE name=?').run(name);
  const grants:string[]=[];
  for(const item of db.prepare('SELECT name,owner_projects,start_grants FROM watch_superagents').all()){
    const owner=array(item.owner_projects),start=array(item.start_grants) as {project?:string}[];
    if(!owner.includes(project)&&!start.some(grant=>grant.project===project))continue;
    const remaining=start.filter(grant=>grant.project!==project);
    db.prepare('UPDATE watch_superagents SET owner_projects=?,start_grants=? WHERE name=?')
      .run(JSON.stringify(owner.filter(entry=>entry!==project)),JSON.stringify(remaining),String(item.name));
    grants.push(String(item.name));
  }
  // Only the reminders and notes scoped to the project or its goals; a note of another scope that names the project in passing stays.
  let reminders=0;
  for(const item of reminderRows(db,project,goals).own)
    reminders+=Number(item.kind==='schedule'?db.prepare('DELETE FROM watch_schedules WHERE name=?').run(item.key).changes
      :db.prepare('DELETE FROM watch_superagent_notes WHERE id=?').run(item.key).changes);
  // Identities still scoped to the project or one of its goals (the owner kept them) hear nothing now: the caller logs and announces it.
  const keptIdentities=db.prepare('SELECT name,document FROM watch_registrations ORDER BY name').all()
    .filter(item=>{const scope=scopeOf(item.document);return superagents.has(String(item.name))&&(scope.project===project||!!scope.goal&&goals.includes(scope.goal));})
    .map(item=>String(item.name));
  return {events,watchers:watchers.length,grants,reminders,keptIdentities};
}
