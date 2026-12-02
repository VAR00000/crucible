import {randomUUID} from 'node:crypto';
import {closeSync,constants,existsSync,fstatSync,fsyncSync,ftruncateSync,lstatSync,mkdirSync,openSync,realpathSync,renameSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {watchKinds,type WatchCandidate,type WatchEvent,type WatchKind,type WatchObservation} from './watch-events.ts';
import {checkHookSecurity,hookSecurityWarning,inspectHookSecurity} from './watch-security.ts';

type Command={line:string}|{executable:string;args:string[]};
export type WatchWake={method:'wait'}|{method:'command';command:Command;cwd:string;logOutput?:true}|{method:'webhook';url:string;secretFile:string};
type Hook=Exclude<WatchWake,{method:'wait'}>;
export interface WatchRegistration {name:string;project?:string;goal?:string;events?:WatchKind[];wake?:WatchWake}
type Registration={name:string;project?:string;goal?:string;events:WatchKind[];wake:WatchWake};
type RegistrationRow={token:string;document:string;cursor:number;progress_cursor:number;head:number;attempts:number;retry_at:number;lease:string|null;lease_until:number};
type ObservationState={baseline:string;sampled:boolean;active:string[];details?:WatchObservation['goals'];edges:[string,string|null][]};
type QueuedEvent={seq:number;body:string};
type ReadClaim={name:string;progress:boolean;seq:number;lease:string;event:WatchEvent};
type Writer=(event:WatchEvent)=>void;
export type WatchClaim={name:string;seq:number;event:WatchEvent;lease:string;wake:Hook;attempt:number};
export type WatchResult={failure?:string;durationMs?:number;exitCode?:number|null;stdoutBytes?:number;stderrBytes?:number;stdout?:string;stderr?:string};

const detectorWindow=15_000,readLeaseMs=30_000,maxHookAttempts=5;
const detectorFresh=(at:unknown,now=Date.now())=>{
  const age=now-Number(at??0);
  return age>=0&&age<detectorWindow;
};

/** Report registration names and heartbeat without creating or migrating a queue. */
export function inspectWatchQueue(state:string):{names:string[];detector:boolean}{
  const file=join(state,'watcher','queue.sqlite');
  if(!existsSync(file))return {names:[],detector:false};
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const names=db.prepare('SELECT name FROM watch_registrations ORDER BY name').all().map(row=>String(row.name));
    const report=db.prepare("SELECT value FROM watch_meta WHERE key='detector'").get();
    return {names,detector:detectorFresh(report?.value)};
  }finally{db.close();}
}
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

function logLine(body:string) {
  if(Buffer.byteLength(body)>maxLogBytes)return Buffer.from('{"event":"oversize-audit-record"}\n');
  const record=JSON.parse(body);
  // Old outbox rows may contain samples captured before output logging required consent.
  if(record.logOutput!==true){delete record.stdout;delete record.stderr;}
  delete record.logOutput;
  return Buffer.from(JSON.stringify(record)+'\n');
}

function registration(input:WatchRegistration):Registration {
  if(!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(input.name))throw Error('Watcher names must be 1–80 letters, digits, dots, underscores or hyphens and start with a letter or digit.');
  const events=[...new Set(input.events??watchKinds.filter(kind=>kind!=='progress'))];
  if(!events.length||events.some(kind=>!watchKinds.includes(kind)))throw Error('Choose watcher events from '+watchKinds.join(', ')+'.');
  return {...input,events,wake:input.wake??{method:'wait'}};
}

/** A separate state database keeps the event log, detection checkpoint and cursors in the same commit. */
export class WatchQueue {
  private readonly db:DatabaseSync;
  private readonly state:string;
  private readonly queuePath:string;
  private readonly queueIdentity:{dev:bigint;ino:bigint};
  private readonly logFile:string;
  private readonly logOwner=process.pid+':'+randomUUID();
  private logPending=false;
  private logFailed=false;

  constructor(state:string,{busyMs=0}:{busyMs?:number}={}) {
    const directory=join(state,'watcher');
    mkdirSync(directory,{recursive:true,mode:0o700});
    this.state=process.platform==='win32'?realpathSync.native(state):resolve(state);
    this.logFile=join(this.state,'watcher.log');
    this.queuePath=join(this.state,'watcher','queue.sqlite');
    this.db=new DatabaseSync(this.queuePath);
    try {
      this.queueIdentity=lstatSync(this.queuePath,{bigint:true});
      this.db.exec(`
        PRAGMA busy_timeout=${busyMs};
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        PRAGMA foreign_keys=ON;
      `);
      this.transaction(()=>{
        this.db.exec(`
        CREATE TABLE IF NOT EXISTS watch_events (
          seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, project TEXT, goal TEXT,
          hold TEXT, body TEXT NOT NULL, replay_only INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS watch_event_holds ON watch_events(hold);
        CREATE TABLE IF NOT EXISTS watch_seen (
          key TEXT PRIMARY KEY, seq INTEGER REFERENCES watch_events(seq) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS watch_checkpoint (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS watch_registrations (
          name TEXT PRIMARY KEY, token TEXT NOT NULL, document TEXT NOT NULL, created TEXT NOT NULL,
          cursor INTEGER NOT NULL, progress_cursor INTEGER NOT NULL,
          head INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
          lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS watch_acknowledged (
          name TEXT REFERENCES watch_registrations(name) ON DELETE CASCADE,
          seq INTEGER REFERENCES watch_events(seq), PRIMARY KEY(name,seq)
        );
        CREATE TABLE IF NOT EXISTS watch_log (seq INTEGER PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS watch_log_state (id INTEGER PRIMARY KEY CHECK(id=1), size INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS watch_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS watch_open_holds (
          key TEXT PRIMARY KEY, seq INTEGER NOT NULL REFERENCES watch_events(seq)
        );
        CREATE TABLE IF NOT EXISTS watch_pending_holds (
          name TEXT REFERENCES watch_registrations(name) ON DELETE CASCADE,
          seq INTEGER REFERENCES watch_events(seq), PRIMARY KEY(name,seq)
        );
        CREATE TABLE IF NOT EXISTS watch_reads (
          name TEXT REFERENCES watch_registrations(name) ON DELETE CASCADE,
          progress INTEGER NOT NULL, seq INTEGER NOT NULL REFERENCES watch_events(seq),
          lease TEXT NOT NULL, lease_until INTEGER NOT NULL, PRIMARY KEY(name,progress)
        );
      `);
        if(!this.db.prepare("SELECT 1 FROM pragma_table_info('watch_events') WHERE name='replay_only'").get())
          this.db.exec('ALTER TABLE watch_events ADD COLUMN replay_only INTEGER NOT NULL DEFAULT 0');
        if(!this.db.prepare("SELECT 1 FROM pragma_table_info('watch_seen') WHERE name='seq'").get())
          this.db.exec('ALTER TABLE watch_seen ADD COLUMN seq INTEGER REFERENCES watch_events(seq) ON DELETE CASCADE');
        this.db.exec('CREATE INDEX IF NOT EXISTS watch_seen_seq ON watch_seen(seq)');
        this.db.exec("INSERT OR IGNORE INTO watch_meta SELECT 'tail',coalesce(max(seq),0) FROM watch_events");
      });
    } catch(error) {this.db.close();throw error;}
  }

  close() {this.db.close();}

  private transaction<T>(work:()=>T):T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result=work();
      this.db.exec('COMMIT');
      return result;
    } catch(error) {if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
  }

  private audit(event:string,fields:object) {
    this.db.prepare('INSERT INTO watch_log(body) VALUES (?)').run(JSON.stringify({time:new Date().toISOString(),event,...fields})+'\n');
    this.logPending=true;
  }

  private meta(key:string) {return this.db.prepare('SELECT value FROM watch_meta WHERE key=?').get(key)?.value as string|undefined;}
  private setMeta(key:string,value:string|number) {
    this.db.prepare('INSERT OR REPLACE INTO watch_meta VALUES (?,?)').run(key,value);
  }

  reportDetector(now=Date.now()) {this.setMeta('detector',now);}

  get hookWarning() {return this.meta('hooks-disabled')?hookSecurityWarning:undefined;}

  async verifyHooks() {
    const allowed=await inspectHookSecurity(this.state)&&this.queueStillBound();
    this.noteHookSecurity(allowed);
    return allowed;
  }

  private queueStillBound() {
    try {
      const current=lstatSync(this.queuePath,{bigint:true});
      return current.isFile()&&current.dev===this.queueIdentity.dev&&current.ino===this.queueIdentity.ino;
    } catch {return false;}
  }

  private noteHookSecurity(allowed:boolean) {
    if(allowed===!this.hookWarning)return;
    this.change(()=>{
      if(allowed) this.db.prepare("DELETE FROM watch_meta WHERE key='hooks-disabled'").run();
      else if(this.db.prepare("INSERT OR IGNORE INTO watch_meta VALUES ('hooks-disabled','yes')").run().changes)
        this.audit('hooks-disabled',{reason:hookSecurityWarning});
    });
  }

  /** The SQLite outbox also covers a crash between appending JSONL and committing its byte offset. */
  syncLog() {
    let owns=false;
    try {
      if(!this.db.prepare('SELECT 1 FROM watch_log LIMIT 1').get())return;
      const owner=this.meta('log-owner');
      if(owner&&owner!==this.logOwner&&processAlive(Number(owner.split(':')[0])))return;
      owns=this.transaction(()=>{
        if(this.meta('log-owner')!==owner)return false;
        this.setMeta('log-owner',this.logOwner);
        return true;
      });
      if(!owns)return;
      const rows=this.db.prepare('SELECT seq,body FROM watch_log ORDER BY seq LIMIT 100').all() as {seq:number;body:string}[];
      if(!rows.length)return;
      let offset=Number(this.db.prepare('SELECT size FROM watch_log_state WHERE id=1').get()?.size??0);
      const first=logLine(rows[0]!.body);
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
          const line=row===rows[0]?first:logLine(row.body);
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
    if(this.logPending){this.logPending=false;this.syncLog();}
    return result;
  }

  private emit(candidate:WatchCandidate,time:string,replayOnly=false) {
    const event:WatchEvent={id:randomUUID(),time,...candidate.event};
    const seq=this.tail()+1;
    this.db.prepare('INSERT INTO watch_events(seq,id,kind,project,goal,hold,body,replay_only) VALUES (?,?,?,?,?,?,?,?)')
      .run(seq,event.id,event.kind,event.project,event.goal,candidate.hold??null,JSON.stringify(event),Number(replayOnly));
    this.setMeta('tail',seq);
    if(!replayOnly)this.audit('detected',{payload:event});
    return seq;
  }

  observe(observation:WatchObservation) {
    this.change(()=>{
      const cutoff=new Date(Date.parse(observation.time)-retentionAge).toISOString();
      const row=this.db.prepare('SELECT document FROM watch_checkpoint WHERE id=1').get();
      const previous=row?JSON.parse(String(row.document)) as ObservationState:undefined;
      const earliest=this.db.prepare('SELECT min(created) AS time FROM watch_registrations').get()?.time;
      const baseline=previous?.baseline??(typeof earliest==='string'&&earliest<observation.time?earliest:observation.time);
      const oldEdges=new Map(previous?.edges),edges=new Map<string,string|null>();
      const uncertain=new Set(observation.uncertain);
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
        } else if(missing.has(goal)||(observation.reconcile&&absent))lost.push(goal);
      }
      for(const [key,goal] of oldEdges) {
        if(!observation.complete||(goal&&uncertain.has(goal)&&!missing.has(goal)))edges.set(key,goal);
      }
      const holds=new Map(this.db.prepare(`SELECT h.key,e.goal FROM watch_open_holds h JOIN watch_events e ON e.seq=h.seq`).all()
        .map(row=>[String(row.key),row.goal as string|null]));
      const open=new Set<string>();
      const seen=this.db.prepare('SELECT 1 FROM watch_seen WHERE key=?');
      const mark=this.db.prepare('INSERT OR REPLACE INTO watch_seen(key,seq) VALUES (?,?)');
      for(const candidate of observation.candidates) {
        const hold=candidate.event.kind==='needs-owner';
        if(hold&&open.has(candidate.key))continue;
        const goal=candidate.event.goal;
        let fresh=!edges.has(candidate.key)&&!oldEdges.has(candidate.key);
        if(candidate.stable) {
          const wasActive=goal&&previous?.active.includes(goal);
          const withinRetention=!candidate.occurredAt||candidate.occurredAt>=cutoff;
          if(seen.get(candidate.key)||candidate.history&&!wasActive&&
            (!withinRetention||(candidate.occurredAt?candidate.occurredAt<baseline:!previous?.sampled)))fresh=false;
          // A continuously reported event stays deduplicated after its consumed row is removed.
          if(!candidate.history||withinRetention||(goal&&active.has(goal)))edges.set(candidate.key,goal);
        } else edges.set(candidate.key,goal);
        if(hold)open.add(candidate.key);
        if(fresh||hold&&!holds.has(candidate.key)) {
          const seq=this.emit(candidate,observation.time,!fresh);
          if(candidate.stable)mark.run(candidate.key,seq);
          if(hold)this.db.prepare('INSERT OR REPLACE INTO watch_open_holds VALUES (?,?)').run(candidate.key,seq);
        }
      }
      for(const [key,goal] of holds) {
        if(observation.complete&&!open.has(key)&&(!goal||!uncertain.has(goal)||missing.has(goal)))
          this.db.prepare('DELETE FROM watch_open_holds WHERE key=?').run(key);
      }
      for(const goal of lost) {
        const details=observation.goals?.[goal]??previous?.details?.[goal];
        this.emit({key:goal,event:{kind:'goal-ended',goal,project:details?.project??null,ticket:details?.ticket??null,
          state:'unknown',reason:'Goal ended with unknown state.'}},observation.time);
      }
      if(previous?.active.length&&!active.size) {
        this.emit({key:'idle',event:{kind:'idle',project:null,goal:null,ticket:null,reason:'No active goals remain.'}},observation.time);
      }
      const details=Object.fromEntries([...active].flatMap(goal=>{
        const detail=observation.goals?.[goal]??previous?.details?.[goal];
        return detail?[[goal,detail]]:[];
      }));
      const next:ObservationState={baseline,active:[...active].sort(),details,edges:[...edges],sampled:observation.complete||!!previous?.sampled};
      const document=JSON.stringify(next);
      if(row?.document!==document)this.db.prepare('INSERT OR REPLACE INTO watch_checkpoint VALUES (1,?)').run(document);
      // The old schema retained keys without event references. Reconcile them once against a complete snapshot.
      if(observation.complete&&observation.reconcile!==false)this.db.prepare('DELETE FROM watch_seen WHERE seq IS NULL').run();
      this.prune(cutoff);
    });
  }

  register(input:WatchRegistration,implicit=false) {
    const item=registration(input);
    if(item.wake.method!=='wait') {
      const allowed=checkHookSecurity(this.state)&&this.queueStillBound();
      this.noteHookSecurity(allowed);
      if(!allowed)throw Error(hookSecurityWarning);
    }
    return this.transaction(()=>{
      const tail=this.tail();
      const token=randomUUID();
      const changes=this.db.prepare('INSERT OR IGNORE INTO watch_registrations(name,token,document,created,cursor,progress_cursor) VALUES (?,?,?,?,?,?)')
        .run(item.name,token,JSON.stringify(item),new Date().toISOString(),tail,tail).changes;
      if(!changes&&!implicit)throw Error('A watcher named '+item.name+' is already registered.');
      if(changes&&item.events.includes('needs-owner'))this.db.prepare(`
        INSERT INTO watch_pending_holds(name,seq)
        SELECT ?,e.seq FROM watch_open_holds h JOIN watch_events e ON h.seq=e.seq
        WHERE (? IS NULL OR e.project=?) AND (? IS NULL OR e.goal=?)`)
        .run(item.name,item.project??null,item.project??null,item.goal??null,item.goal??null);
      return changes?token:this.row(item.name)!.token;
    });
  }

  list() {
    return this.db.prepare('SELECT document FROM watch_registrations ORDER BY name').all().map(row=>{
      const {wake,...item}=JSON.parse(String(row.document)) as Registration;
      return {...item,method:wake.method};
    });
  }

  unregister(name:string) {return !!this.db.prepare('DELETE FROM watch_registrations WHERE name=?').run(name).changes;}

  private tail() {return Number(this.meta('tail'));}

  private prune(cutoff:string) {
    const consumed=this.db.prepare(`
      SELECT e.seq FROM watch_events e
      WHERE (e.seq<=? OR json_extract(e.body,'$.time')<?)
        AND NOT EXISTS (SELECT 1 FROM watch_open_holds WHERE seq=e.seq)
        AND NOT EXISTS (SELECT 1 FROM watch_pending_holds WHERE seq=e.seq)
        AND NOT EXISTS (SELECT 1 FROM watch_reads WHERE seq=e.seq)
        AND NOT EXISTS (
          SELECT 1 FROM watch_registrations r
          WHERE e.replay_only=0 AND e.seq>CASE WHEN e.kind='progress' THEN r.progress_cursor ELSE r.cursor END
            AND e.kind IN (SELECT value FROM json_each(r.document,'$.events'))
            AND (json_extract(r.document,'$.project') IS NULL OR json_extract(r.document,'$.project')=e.project)
            AND (json_extract(r.document,'$.goal') IS NULL OR json_extract(r.document,'$.goal')=e.goal)
            AND NOT EXISTS (SELECT 1 FROM watch_acknowledged a WHERE a.name=r.name AND a.seq=e.seq)
        )
      ORDER BY e.seq LIMIT 128`).all(this.tail()-retentionCount,cutoff);
    if(!consumed.length)return;
    const seqs=JSON.stringify(consumed.map(row=>row.seq));
    this.db.prepare('DELETE FROM watch_acknowledged WHERE seq IN (SELECT value FROM json_each(?))').run(seqs);
    this.db.prepare('DELETE FROM watch_events WHERE seq IN (SELECT value FROM json_each(?))').run(seqs);
  }

  private row(name:string) {
    return this.db.prepare('SELECT * FROM watch_registrations WHERE name=?').get(name) as RegistrationRow|undefined;
  }

  private next(row:RegistrationRow,item:Registration,progress=false,advance=true):QueuedEvent|undefined {
    if(!progress) {
      const hold=this.db.prepare(`SELECT e.seq,e.body FROM watch_pending_holds h JOIN watch_events e ON h.seq=e.seq
        WHERE h.name=? ORDER BY e.seq LIMIT 1`).get(item.name) as QueuedEvent|undefined;
      if(hold)return hold;
    }
    const cursor=progress?row.progress_cursor:row.cursor;
    const tail=this.tail();
    if(cursor===tail)return;
    const sql=`SELECT seq,body FROM watch_events WHERE seq>? AND replay_only=0 AND (kind='progress')=?
      AND kind IN (SELECT value FROM json_each(?)) AND (? IS NULL OR project=?) AND (? IS NULL OR goal=?)
      AND NOT EXISTS (SELECT 1 FROM watch_acknowledged WHERE name=? AND watch_acknowledged.seq=watch_events.seq)
      ORDER BY seq LIMIT 1`;
    const event=this.db.prepare(sql).get(cursor,Number(progress),JSON.stringify(item.events),item.project??null,item.project??null,
      item.goal??null,item.goal??null,item.name) as QueuedEvent|undefined;
    if(!event&&advance)this.db.prepare(`UPDATE watch_registrations SET ${progress?'progress_cursor':'cursor'}=? WHERE name=?`).run(tail,item.name);
    return event;
  }

  private claimRead(name:string,progress:boolean,token?:string):ReadClaim|'leased'|undefined {
    return this.transaction(()=>{
      const row=this.row(name);
      if(!row)throw Error('No watcher is registered as '+name+'.');
      if(token&&row.token!==token)throw Error('The watcher registration changed while waiting.');
      const item=JSON.parse(row.document) as Registration;
      if(!progress&&item.wake.method!=='wait')throw Error('This watcher uses '+item.wake.method+' delivery.');
      const now=Date.now();
      const reading=this.db.prepare('SELECT lease_until FROM watch_reads WHERE name=? AND progress=?').get(name,Number(progress));
      if(Number(reading?.lease_until??0)>now)return 'leased';
      const next=this.next(row,item,progress);
      if(!next) {
        if(reading)this.db.prepare('DELETE FROM watch_reads WHERE name=? AND progress=?').run(name,Number(progress));
        return;
      }
      const lease=randomUUID();
      this.db.prepare('INSERT OR REPLACE INTO watch_reads VALUES (?,?,?,?,?)').run(name,Number(progress),next.seq,lease,now+readLeaseMs);
      return {name,progress,seq:next.seq,lease,event:JSON.parse(next.body) as WatchEvent};
    });
  }

  private consume(claim:ReadClaim,write?:Writer) {
    const {name,progress,seq,lease,event}=claim;
    try {write?.(event);}
    catch(error) {
      try {this.db.prepare('UPDATE watch_reads SET lease_until=0 WHERE name=? AND progress=? AND lease=?')
        .run(name,Number(progress),lease);}catch(cause){if(!watchBusy(cause))throw cause;}
      throw error;
    }
    this.change(()=>{
      if(!this.db.prepare('DELETE FROM watch_reads WHERE name=? AND progress=? AND lease=?').run(name,Number(progress),lease).changes)return;
      this.advance(name,seq,progress);
      this.audit('delivered',{name,id:event.id,method:progress?'progress':'wait'});
    });
    return event;
  }

  private advance(name:string,seq:number,progress=false) {
    const cursor=progress?'progress_cursor':'cursor';
    this.db.prepare(`UPDATE watch_registrations SET ${cursor}=max(${cursor},?) WHERE name=?`).run(seq,name);
    if(!progress)this.db.prepare('DELETE FROM watch_pending_holds WHERE name=? AND seq=?').run(name,seq);
  }

  async wait(name:string,{timeoutMs=Infinity,pollMs=250,write,detectorCheck=false}:
    {timeoutMs?:number;pollMs?:number;write?:Writer;detectorCheck?:boolean}={}) {
    const token=this.register({name},true);
    const deadline=performance.now()+timeoutMs;
    for(;;) {
      let claim:ReadClaim|'leased'|undefined;
      try {claim=this.claimRead(name,false,token);}catch(error){if(!watchBusy(error))throw error;}
      if(claim&&claim!=='leased')return this.consume(claim,write);
      if(detectorCheck&&claim!=='leased') {
        if(!detectorFresh(this.meta('detector')))throw new WatchDetectorOffline();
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
      const match=this.db.prepare(`SELECT seq,id FROM watch_events WHERE kind='needs-owner'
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
      if(!event)return false;
      const saved=this.db.prepare('INSERT OR IGNORE INTO watch_acknowledged VALUES (?,?)').run(name,Number(event.seq));
      this.db.prepare('DELETE FROM watch_pending_holds WHERE name=? AND seq=?').run(name,Number(event.seq));
      if(saved.changes)this.audit('acknowledged',{name,id:event.id});
      return true;
    });
  }

  claim(name:string,now:number,leaseMs:number):WatchClaim|undefined {
    return this.change(()=>{
      const row=this.row(name);
      if(!row||row.lease_until>now)return;
      const item=JSON.parse(row.document) as Registration;
      if(item.wake.method==='wait')return;
      const next=this.next(row,item);
      if(!next||(row.head===next.seq&&row.retry_at>now))return;
      const attempt=row.head===next.seq?row.attempts+1:1,lease=randomUUID();
      const event=JSON.parse(next.body) as WatchEvent;
      if(attempt>maxHookAttempts) {
        this.finishHook(name,next.seq);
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
    if(!row||row.lease_until>now)return false;
    const item=JSON.parse(row.document) as Registration;
    if(item.wake.method==='wait')return false;
    const next=this.next(row,item,false,false);
    return !!next&&(row.head!==next.seq||row.retry_at<=now);
  }

  private finishHook(name:string,seq:number) {
    this.advance(name,seq);
    this.db.prepare('UPDATE watch_registrations SET head=0,attempts=0,retry_at=0,lease=NULL,lease_until=0 WHERE name=?').run(name);
  }

  settle(claim:WatchClaim,result:WatchResult,retryAt:number) {
    this.change(()=>{
      const {stdout,stderr,...metrics}=result;
      const output=claim.wake.method==='command'&&claim.wake.logOutput===true?{logOutput:true,stdout,stderr}:{};
      const details={name:claim.name,id:claim.event.id,method:claim.wake.method,attempt:claim.attempt,...metrics,...output};
      const event=result.failure?'failure':'delivered';
      if(this.row(claim.name)?.lease!==claim.lease) {
        this.audit(event,{...details,superseded:true});
        return;
      }
      const acknowledged=this.db.prepare('SELECT 1 FROM watch_acknowledged WHERE name=? AND seq=?').get(claim.name,claim.seq);
      const retry=!!result.failure&&!acknowledged&&claim.attempt<maxHookAttempts;
      if(!retry) {
        this.finishHook(claim.name,claim.seq);
      } else {
        this.db.prepare('UPDATE watch_registrations SET retry_at=?,lease=NULL,lease_until=0 WHERE name=?').run(retryAt,claim.name);
      }
      this.audit(result.failure&&!acknowledged&&!retry?'undeliverable':event,
        {...details,...(retry?{retryAt:new Date(retryAt).toISOString()}:{})});
    });
  }
}
