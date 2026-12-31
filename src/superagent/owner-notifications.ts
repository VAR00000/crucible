import {createHash,randomUUID} from 'node:crypto';
import {closeSync,lstatSync,openSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {checkCredentialDirectory,checkCredentialPath,dashboardNotificationsFile} from '../platform/dashboard-auth.ts';
import {wakeKinds} from './watch-events.ts';
import {selectWatchItem,type WatchQueue} from './watch-queue.ts';
import {generateVapidKeys,parsePushSubscription,sendWebPush,vapidAuthorization,type PushMessage,type PushSender,type PushSubscription,type VapidKeys} from '../platform/web-push.ts';

const kinds=wakeKinds.filter(kind=>kind!=='stalled');
type NotificationKind=typeof kinds[number];
type DeliveryKind=NotificationKind|'test';
type DeliveryResult={at:string;status:'unconfirmed'|'accepted'|'expired'|'failed';code?:number};
type Device={id:string;label:string;kinds:NotificationKind[];privateText:boolean;lastDelivery:DeliveryResult|null};
type DeviceRow={id:string;label:string;kinds:string;last_result:string|null;generation:string;subscription:string;last_wake:number|null;last_test:number|null;private_text:number};
/** What a push says about its event: kept beside the queued push so the message can name the goal and its need (#955). */
export type WakeDetail={reason?:string;goal?:string;title?:string;ticket?:string;state?:string};
export type ClaimedWake={event:string;kind:NotificationKind;collapsed:number;detail:WakeDetail};
/** Goal titles the dashboard shows, so a push can name its goal. */
export type GoalTitles=(goal:string)=>string|undefined;
type Delivery={device:DeviceRow;pending?:ClaimedWake[];covered?:string[]};
export type NotificationStatus={devices:Device[];lastDelivery:DeliveryResult|null;dropped:number};
export type DispatchSummary={subscribed:number;sent:number;failed:number;queued:number;skipped:number;dropped:number};
export const emptyDispatch=():DispatchSummary=>({subscribed:0,sent:0,failed:0,queued:0,skipped:0,dropped:0});

const body:Record<DeliveryKind,string>={
  'needs-owner':'Crucible needs your attention.',
  banner:'Crucible has a warning.',
  'goal-ended':'A Crucible goal has ended.',
  idle:'Crucible is idle.',
  escalation:'A Crucible event needs your attention.',
  test:'This is a Crucible test notification.',
};
const clip=(text:string,size:number)=>text.length>size?text.slice(0,size-1)+'…':text;
const goalName=(detail:WakeDetail)=>detail.title?.trim().replace(/[.!]+$/,'')||detail.goal;
const ended:Record<string,string>={delivered:'delivered',completed:'completed',superseded:'superseded',blocked:'blocked',
  cancelled:'cancelled',terminated:'terminated',failed:'failed','timed-out':'timed out',unknown:'ended'};

/**
 * The push for one or more claimed wakes. It names the goal and what it needs, and opens that goal on the dashboard (#955). A device
 * that keeps lock-screen text private gets the fixed sentence of the first wake's kind, and the same link.
 */
export function pushMessage(wakes:ClaimedWake[],privateText:boolean):PushMessage{
  const [first]=wakes as [ClaimedWake,...ClaimedWake[]];
  const goals=[...new Set(wakes.flatMap(wake=>wake.detail.goal?[wake.detail.goal]:[]))];
  const url=goals.length===1?'/#detail='+encodeURIComponent(goals[0]!):'/';
  // A run of the same warning counts its repeats; a digest names what it holds.
  const count=wakes.length===1&&first.collapsed>1&&first.kind!=='idle'?` (${first.collapsed} events)`:'';
  if(privateText)return {body:body[first.kind]+count,url};
  const named=(detail:WakeDetail)=>{const name=goalName(detail);return name?clip(name,80):undefined;};
  const ticket=(detail:WakeDetail)=>detail.ticket?` (${detail.ticket})`:'';
  let title:string,text:string;
  if(first.kind==='goal-ended'||first.kind==='idle'){
    // One digest for the goals that ended together, and whether anything still runs.
    const endings=wakes.filter(wake=>wake.kind==='goal-ended');
    const states=new Map<string,string[]>();
    for(const {detail} of endings){
      const state=ended[detail.state??'unknown']??'ended';
      states.set(state,[...states.get(state)??[],named(detail)??'A goal']);
    }
    const idle=wakes.some(wake=>wake.kind==='idle');
    const parts=endings.length===1?[named(endings[0]!.detail)?`${named(endings[0]!.detail)}.`:body['goal-ended']]:
      [...states].map(([state,names])=>names.length===1?`${names[0]} ${state}.`:`${names.length} goals ${state}: ${names.join(', ')}.`);
    title=endings.length===1?`Goal ${ended[endings[0]!.detail.state??'unknown']??'ended'}`:endings.length?`${endings.length} goals ended`:'Crucible is idle';
    text=[...parts,idle?'Nothing is running.':''].filter(Boolean).join(' ');
  }else if(first.kind==='escalation'){
    const names=[...new Set(wakes.flatMap(wake=>named(wake.detail)??[]))];
    const tickets=[...new Set(wakes.flatMap(wake=>wake.detail.ticket??[]))];
    title=names.length===1?`Escalation: ${names[0]}`:'Escalation';
    text=(first.detail.reason??body.escalation)+
      (names.length>1?` ${names.join(', ')}.`:'')+(tickets.length?` (${tickets.join(', ')})`:'');
  }else if(first.kind==='banner'){
    title='Warning';
    text=first.detail.reason??body.banner;
  }else{
    const name=named(first.detail);
    title=name?`Needs you: ${name}`:'Needs you';
    text=(first.detail.reason??body['needs-owner'])+ticket(first.detail);
  }
  return {title:clip(title,100),body:clip(text,300)+count,url};
}

const minimumInterval=10_000;
// A warning pushes only once it has shown this long: a restart's worker or Temporal coming up clears within a minute (#952).
export const warningSettleMs=2*60_000;
// Goal endings and the idle notice wait this long, so goals that end within a minute of each other are one digest (#954).
export const newsGatherMs=60_000;
const firstRetryDelay=30_000,maxRetryDelay=10*60_000;
const failureBackoff=`failed_at=$now,retry_delay=min(${maxRetryDelay},max(${firstRetryDelay},retry_delay*2))`;
const pushConcurrency=4;
let activePushRequests=0;
const claimLifetime=30_000,wakeLifetime=5*60_000,deliveredLifetime=7*24*60*60_000;
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const present=(file:string)=>!!lstatSync(file,{throwIfNoEntry:false});

export class NotificationInputError extends Error{}
export function escalationId(value:string){
  if(!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(value))throw new NotificationInputError('Use a stable event ID of up to 160 letters, digits, dots, underscores, colons or hyphens.');
  return value;
}

function status(db:DatabaseSync):NotificationStatus{
  const devices=db.prepare('SELECT id,label,kinds,last_result,private_text FROM push_devices ORDER BY added_at,id').all() as Pick<DeviceRow,'id'|'label'|'kinds'|'last_result'|'private_text'>[];
  const result=db.prepare("SELECT value FROM push_meta WHERE key='last_delivery'").get();
  const dropped=Number(db.prepare("SELECT value FROM push_meta WHERE key='dropped'").get()?.value??0);
  return {devices:devices.map(({id,label,kinds,last_result,private_text})=>({id,label,kinds:JSON.parse(kinds),privateText:!!private_text,
    lastDelivery:last_result?JSON.parse(last_result):null})),
    lastDelivery:result?JSON.parse(String(result.value)):null,dropped};
}

export function inspectOwnerNotifications(directory:string):NotificationStatus{
  const file=dashboardNotificationsFile(directory);
  if(!present(file))return {devices:[],lastDelivery:null,dropped:0};
  checkCredentialDirectory(directory);
  checkCredentialPath(file);
  const db=new DatabaseSync(file,{readOnly:true,timeout:1000});
  try{return status(db);}finally{db.close();}
}

/** Push keys, device endpoints and dispatch claims live in the private dashboard credential directory. */
export class OwnerNotifications{
  private readonly db:DatabaseSync;
  private readonly send:PushSender;
  private readonly now:()=>number;
  private readonly settle:number;
  private readonly gather:number;

  constructor(directory:string,{send=sendWebPush,now=Date.now,settle=warningSettleMs,gather=newsGatherMs}:
    {send?:PushSender;now?:()=>number;settle?:number;gather?:number}={}){
    checkCredentialPath(directory,true);
    const file=dashboardNotificationsFile(directory);
    if(!present(file)){
      try{closeSync(openSync(file,'wx',0o600));}
      catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    }
    checkCredentialPath(file);
    this.send=send;
    this.now=now;
    this.settle=settle;
    this.gather=gather;
    this.db=new DatabaseSync(file,{timeout:1000});
    try{
      this.transaction(()=>{
        this.db.exec(`
        CREATE TABLE IF NOT EXISTS push_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS push_devices (id TEXT PRIMARY KEY, label TEXT NOT NULL, kinds TEXT NOT NULL,
          subscription TEXT NOT NULL, generation TEXT NOT NULL, added_at INTEGER NOT NULL,
          last_wake INTEGER, last_test INTEGER, last_result TEXT);
        CREATE TABLE IF NOT EXISTS push_events (device TEXT NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
          event TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, claimed INTEGER, hold_seq INTEGER,
          collapsed INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY(device,event));
        CREATE INDEX IF NOT EXISTS push_open ON push_events(device,at) WHERE status!='delivered';
        CREATE INDEX IF NOT EXISTS push_feed ON push_events(device);
        CREATE INDEX IF NOT EXISTS push_delivered ON push_events(claimed) WHERE status='delivered';
        `);
        const columns=new Set(this.db.prepare('PRAGMA table_info(push_devices)').all().map(row=>row.name));
        for(const [name,type] of [['failed_at','INTEGER'],['retry_delay','INTEGER NOT NULL DEFAULT 0'],['test_claim','INTEGER'],
          ['private_text','INTEGER NOT NULL DEFAULT 0']] as const){
          if(!columns.has(name))this.db.exec(`ALTER TABLE push_devices ADD COLUMN ${name} ${type}`);
        }
        const eventColumns=new Set(this.db.prepare('PRAGMA table_info(push_events)').all().map(row=>row.name));
        if(!eventColumns.has('hold_seq'))this.db.exec('ALTER TABLE push_events ADD COLUMN hold_seq INTEGER');
        if(!eventColumns.has('collapsed'))this.db.exec('ALTER TABLE push_events ADD COLUMN collapsed INTEGER NOT NULL DEFAULT 1');
        if(!eventColumns.has('detail'))this.db.exec('ALTER TABLE push_events ADD COLUMN detail TEXT');
        if(!eventColumns.has('due_at'))this.db.exec('ALTER TABLE push_events ADD COLUMN due_at INTEGER');
        if(!eventColumns.has('reason_key'))this.db.exec('ALTER TABLE push_events ADD COLUMN reason_key TEXT');
        if(!eventColumns.has('standalone'))this.db.exec(`
          ALTER TABLE push_events ADD COLUMN standalone INTEGER NOT NULL DEFAULT 0;
          DROP INDEX IF EXISTS push_ready;
        `);
        this.db.exec(`CREATE INDEX IF NOT EXISTS push_ready ON push_events(hold_seq,standalone,device)
          WHERE status IN ('pending','failed')`);
      });
    }catch(error){this.db.close();throw error;}
  }

  close(){this.db.close();}

  private transaction<T>(change:()=>T):T{
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=change();this.db.exec('COMMIT');return result;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }

  private keys():VapidKeys{
    const get=this.db.prepare("SELECT value FROM push_meta WHERE key='vapid'");
    const saved=get.get();
    if(saved)return JSON.parse(String(saved.value));
    this.db.prepare("INSERT OR IGNORE INTO push_meta VALUES ('vapid',?)").run(JSON.stringify(generateVapidKeys()));
    return JSON.parse(String(get.get()!.value));
  }

  private authorization(endpoint:string){
    const audience=new URL(endpoint).origin,key='vapid-token:'+audience;
    return this.transaction(()=>{
      const saved=this.db.prepare('SELECT value FROM push_meta WHERE key=?').get(key);
      const cached=saved?JSON.parse(String(saved.value)) as {at:number;header:string}:undefined;
      const at=this.now();
      // Reuse the JWT across dashboard and CLI sends. Apple limits token refreshes to once an hour.
      if(cached&&cached.at<=at&&at-cached.at<3_600_000)return cached.header;
      const header=vapidAuthorization(audience,this.keys());
      this.db.prepare('INSERT OR REPLACE INTO push_meta VALUES (?,?)').run(key,JSON.stringify({at,header}));
      return header;
    });
  }

  settings(){return {publicKey:this.keys().publicKey,...status(this.db)};}
  deviceCount(){return status(this.db).devices.length;}

  subscribe(input:unknown,label?:unknown):string{
    const subscription=parsePushSubscription(input);
    if(!subscription)throw new NotificationInputError('Use a subscription from a supported browser push service.');
    if(label!==undefined&&(typeof label!=='string'||label.length>60||/[\x00-\x1f\x7f]/.test(label)))
      throw new NotificationInputError('Use a device name of up to 60 characters.');
    const id=hash(subscription.endpoint);
    this.keys();
    this.db.prepare(`INSERT INTO push_devices(id,label,kinds,subscription,generation,added_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET subscription=excluded.subscription,generation=excluded.generation
      WHERE push_devices.subscription!=excluded.subscription`)
      .run(id,(label as string|undefined)?.trim()||'Browser',JSON.stringify(kinds),JSON.stringify(subscription),randomUUID(),this.now());
    return id;
  }

  /** A device's notification switches, and whether its pushes keep generic text that names no goal (for a lock screen others see). */
  setKinds(id:unknown,enabled:unknown,privateText?:unknown){
    if(typeof id!=='string'||!Array.isArray(enabled)||enabled.some(kind=>!kinds.includes(kind))||privateText!==undefined&&typeof privateText!=='boolean')
      throw new NotificationInputError('Choose valid notification kinds for a subscribed device.');
    this.transaction(()=>{
      const selected=JSON.stringify(kinds.filter(kind=>enabled.includes(kind)));
      if(!this.db.prepare('UPDATE push_devices SET kinds=?,private_text=coalesce(?,private_text) WHERE id=?')
        .run(selected,privateText===undefined?null:Number(privateText),id).changes)
        throw new NotificationInputError('This device is no longer subscribed.');
      this.db.prepare(`DELETE FROM push_events WHERE device=? AND status IN ('pending','failed')
        AND kind NOT IN (SELECT value FROM json_each(?))`).run(id,selected);
    });
  }

  remove(id:unknown){
    if(typeof id!=='string')throw new NotificationInputError('Choose a subscribed device.');
    this.db.prepare('DELETE FROM push_devices WHERE id=?').run(id);
  }

  private enqueue(event:string,kind:NotificationKind,at:number,hold:number|null=null,reasonKey:string|null=null,standalone=0,due:number|null=null,
    detail:WakeDetail|null=null){
    this.db.prepare(`INSERT OR IGNORE INTO push_events(device,event,kind,at,hold_seq,reason_key,standalone,due_at,detail)
      SELECT id,?,?,?,?,?,?,?,? FROM push_devices WHERE added_at<=? AND ? IN (SELECT value FROM json_each(kinds))`)
      .run(event,kind,at,hold,reasonKey,standalone,due,detail&&JSON.stringify(detail),at,kind);
  }

  observe(queue:Pick<WatchQueue,'wakeEventsAfter'>,titles:GoalTitles=()=>undefined){
    this.transaction(()=>{
      const read=this.db.prepare('SELECT value FROM push_meta WHERE key=?');
      const save=this.db.prepare('INSERT OR REPLACE INTO push_meta VALUES (?,?)');
      const cursor=Number(read.get('watch_cursor')?.value??0);
      const version=Number(read.get('watch_feed_version')?.value??0);
      const upgrading=version<2;
      const queued=this.db.prepare(`SELECT DISTINCT hold_seq FROM push_events
        WHERE hold_seq>0 AND status IN ('pending','failed','sending')`).all().map(row=>Number(row.hold_seq));
      const batch=queue.wakeEventsAfter(cursor,upgrading?undefined:queued);
      if(version===0){
        const holds=batch.holds.map(({id,hold})=>[hash(id),hold]);
        this.db.prepare(`UPDATE push_events SET hold_seq=json_extract(h.value,'$[1]')
          FROM json_each(?) h WHERE event=json_extract(h.value,'$[0]') AND status IN ('pending','failed','sending')`)
          .run(JSON.stringify(holds));
        // The previous feed saved the signature of its trailing run.
        const group=JSON.parse(String(read.get('watch_group')?.value??'null')) as {event:string;signature:string}|null;
        if(group)this.db.prepare('UPDATE push_events SET reason_key=? WHERE event=?').run(group.signature,group.event);
        this.db.prepare("DELETE FROM push_meta WHERE key='watch_group'").run();
      }
      if(upgrading){
        const suppressed=JSON.stringify(batch.holds.filter(event=>!event.ownerWake).map(({id})=>hash(id)));
        this.db.prepare(`DELETE FROM push_events WHERE status IN ('pending','failed')
          AND event IN (SELECT value FROM json_each(?))`).run(suppressed);
        save.run('watch_feed_version','2');
      }
      const live=upgrading?batch.holds.flatMap(({hold})=>hold?[hold]:[]):batch.live;
      const closed=`((kind='needs-owner' OR hold_seq IS NOT NULL)
        AND (hold_seq IS NULL OR hold_seq NOT IN (SELECT value FROM json_each(?))))
        OR event IN (SELECT value FROM json_each(?))`;
      const liveHolds=JSON.stringify(live);
      const closedWarnings=JSON.stringify(batch.closedWarnings.map(hash));
      this.db.prepare(`DELETE FROM push_events WHERE status IN ('pending','failed') AND (${closed})`).run(liveHolds,closedWarnings);
      // A warning that cleared before its push was due needed nothing from the owner.
      this.db.prepare(`DELETE FROM push_events WHERE status IN ('pending','failed') AND kind='banner' AND due_at IS NOT NULL
        AND event NOT IN (SELECT value FROM json_each(?))`).run(JSON.stringify(batch.showingWarnings.map(hash)));
      // Keep the in-flight claim until the request settles, but suppress retries after closure.
      this.db.prepare(`UPDATE push_events SET hold_seq=0 WHERE status='sending' AND hold_seq IS NOT 0 AND (${closed})`).run(liveHolds,closedWarnings);
      if(batch.cursor===cursor)return;
      for(const event of batch.events){
        if(event.hold===0||!event.ownerWake)continue;
        const reasonKey=event.kind==='banner'||event.kind==='idle'?hash(JSON.stringify([event.kind,event.reason])):null;
        const at=Date.parse(event.time);
        const title=event.goal?titles(event.goal):undefined;
        const detail=Object.fromEntries(Object.entries({reason:event.reason,goal:event.goal,title,ticket:event.ticket,state:event.state,
          }).filter(([,value])=>typeof value==='string'&&value)) as WakeDetail;
        this.enqueue(hash(event.id),event.kind==='stalled'?'needs-owner':event.kind,at,event.hold,reasonKey,event.standalone,
          // A worker whose restarts fail is not passing: it pushes at once.
          event.kind==='banner'&&!/^The (?:Crucible|Factory) worker cannot restart\.$/.test(event.reason)?at+this.settle:event.kind==='goal-ended'||event.kind==='idle'?at+this.gather:null,detail);
      }
      save.run('watch_cursor',String(batch.cursor));
    });
  }

  private claimWake(device:string,now:number,standalone:number){
    // Standalone outage wakes have their own transport priority when ordinary pushes occupy the slots.
    const eligible=`device=$device AND status IN ('pending','failed')
      AND (hold_seq>0 OR hold_seq IS NULL AND coalesce(due_at,at)>$expiry) AND (due_at IS NULL OR due_at<=$now)
      AND ($standalone=0 OR standalone=1) AND kind IN (SELECT value FROM json_each(
        (SELECT kinds FROM push_devices WHERE id=$device)))`;
    const bindings={$device:device,$expiry:now-wakeLifetime,$standalone:standalone,$now:now};
    const feed=`SELECT rowid AS seq,event AS body,kind,hold_seq AS hold,0 AS acknowledged,collapsed AS weight,
      reason_key AS reason FROM push_events INDEXED BY push_feed WHERE ${eligible}`;
    const open="SELECT rowid FROM push_events WHERE device=$device AND status IN ('pending','failed') AND hold_seq>0";
    const item=selectWatchItem(this.db,{feed,bindings,open});
    if(!item||item.type==='resolved-hold')return;
    const covered=item.seq>item.first?this.db.prepare(`DELETE FROM push_events WHERE ${eligible} AND rowid>=? AND rowid<? RETURNING event`)
      .all(bindings,item.first,item.seq).map(row=>String(row.event)):[];
    return this.claimWakeRow(device,item.seq,now,item.count,covered);
  }

  /**
   * Claims one push and the news that goes with it: every queued goal ending and idle notice is one digest (#954), and escalations
   * with the same reason are one push however many events raised them (#953). Holds that need the owner stay one push each.
   */
  private claimWakeRow(device:string,row:number,now:number,count?:number,covered:string[]=[]):{pending:ClaimedWake[];covered:string[]}{
    const read=(value:unknown)=>({event:String((value as {event:string}).event),kind:(value as {kind:NotificationKind}).kind,
      collapsed:Number((value as {collapsed:number}).collapsed),detail:JSON.parse(String((value as {detail:string|null}).detail??'{}'))});
    const first=read(this.db.prepare(`UPDATE push_events SET status='sending',claimed=?,collapsed=coalesce(?,collapsed)
      WHERE rowid=? RETURNING event,kind,collapsed,detail`).get(now,count??null,row));
    const news=first.kind==='goal-ended'||first.kind==='idle';
    // Escalations merge only with a known reason: a goal's and its goal-less copy, or two on the same goal and ticket.
    const companions=news||first.kind==='escalation'&&first.detail.reason?this.db.prepare(`UPDATE push_events SET status='sending',claimed=$now
      WHERE device=$device AND status IN ('pending','failed') AND hold_seq IS NOT 0 AND (hold_seq>0 OR coalesce(due_at,at)>$expiry)
      AND (due_at IS NULL OR due_at<=$now${news?'+$gather':''}) AND kind IN (SELECT value FROM json_each((SELECT kinds FROM push_devices WHERE id=$device)))
      AND ${news?"kind IN ('goal-ended','idle')":`kind='escalation' AND json_extract(detail,'$.reason')=$reason
        AND ($goal IS NULL OR json_extract(detail,'$.goal') IS NULL
          OR json_extract(detail,'$.goal')=$goal AND json_extract(detail,'$.ticket') IS $ticket)`}
      RETURNING event,kind,collapsed,detail`).all({$now:now,$device:device,$expiry:now-wakeLifetime,
        ...(news?{$gather:this.gather}:{$reason:first.detail.reason??null,$goal:first.detail.goal??null,$ticket:first.detail.ticket??null})}).map(read):[];
    return {pending:[first,...companions],covered};
  }

  get canDeliver(){return activePushRequests<pushConcurrency;}
  deliver(){return this.dispatch();}
  async test(){return this.dispatch(true);}

  async escalate(id:string,queue:Pick<WatchQueue,'wakeEventsAfter'|'ownerWakeTarget'|'requestOwnerWake'|'detectorRunning'>){
    escalationId(id);
    queue.requestOwnerWake(id,this.now());
    return this.deliverOwnerWake(id,queue);
  }

  deliverOwnerWake(id:string,queue:Pick<WatchQueue,'wakeEventsAfter'|'ownerWakeTarget'|'detectorRunning'>){
    this.observe(queue);
    const {event,hold}=queue.ownerWakeTarget(id);
    return this.dispatch(false,{event:hash(event??id),hold,exact:false},!!hold&&queue.detectorRunning());
  }

  async deliverOfflineOwnerWakes(queue:Pick<WatchQueue,'wakeEventsAfter'|'ownerWakeTarget'|'settleOpenHoldDeadlines'>,id?:string){
    queue.settleOpenHoldDeadlines(this.now());
    this.observe(queue);
    const target=id===undefined?undefined:queue.ownerWakeTarget(id);
    const requested=id===undefined?undefined:hash(target?.event??id);
    const pending=this.db.prepare(`SELECT event FROM push_events WHERE status!='delivered' AND hold_seq IS NOT 0
      AND (kind='escalation' OR kind='needs-owner') GROUP BY event ORDER BY min(rowid)`).all();
    const events=new Set(pending.map(row=>String(row.event)));
    if(requested)events.add(requested);
    const result=emptyDispatch();
    for(const event of events){
      const delivery=await this.dispatch(false,{event,hold:event===requested?target?.hold:undefined,exact:true});
      for(const field of Object.keys(result) as (keyof DispatchSummary)[])result[field]+=delivery[field];
    }
    return result;
  }

  private prune(now:number){
    const stale=now-claimLifetime;
    this.db.prepare(`UPDATE push_devices SET test_claim=NULL,${failureBackoff}
      WHERE test_claim<=$stale OR EXISTS (SELECT 1 FROM push_events WHERE device=push_devices.id AND status='sending' AND claimed<=$stale)`)
      .run({$now:now,$stale:stale});
    this.db.prepare("UPDATE push_events SET status='failed' WHERE status='sending' AND claimed<=?").run(stale);
    this.db.prepare("DELETE FROM push_events WHERE status='delivered' AND claimed<=?").run(now-deliveredLifetime);
    this.db.prepare("DELETE FROM push_events WHERE status IN ('pending','failed') AND hold_seq=0").run();
    const dropped=Number(this.db.prepare(`DELETE FROM push_events
      WHERE status IN ('pending','failed') AND hold_seq IS NULL AND coalesce(due_at,at)<=?`).run(now-wakeLifetime).changes);
    if(dropped)this.db.prepare(`INSERT INTO push_meta VALUES ('dropped',?) ON CONFLICT(key) DO UPDATE SET value=push_meta.value+excluded.value`).run(dropped);
    return dropped;
  }

  private async dispatch(test=false,escalation?:{event:string;hold?:number|null;exact:boolean},detectorOwnsDelivery=false):Promise<DispatchSummary>{
    const result=emptyDispatch();
    const wakes=`FROM push_events e JOIN push_devices d ON d.id=e.device
      WHERE e.status!='delivered' AND e.hold_seq IS NOT 0
      AND e.kind IN (SELECT value FROM json_each(d.kinds))`;
    const eventBinding:Record<string,string>=escalation?{$event:escalation.event}:{};
    const remainingDevices='d.id IN (SELECT value FROM json_each($remaining))';
    const readyDevice=`${remainingDevices} AND d.test_claim IS NULL
      AND (d.failed_at IS NULL OR d.failed_at+d.retry_delay<=$now)
      AND NOT EXISTS (SELECT 1 FROM push_events WHERE device=d.id AND status='sending')`;
    const cooledDown='(d.last_wake IS NULL OR d.last_wake>$now OR d.last_wake<=$ready)';
    const next=this.db.prepare(test?`SELECT d.* FROM push_devices d WHERE ${readyDevice}
      AND (d.last_test IS NULL OR d.last_test>$now OR d.last_test<=$ready) ORDER BY d.rowid LIMIT 1`
      :`SELECT d.*,e.standalone,CASE WHEN NOT ${cooledDown} OR ${Number(!!escalation?.exact)} THEN e.rowid END AS wake_row ${wakes}
      AND e.status IN ('pending','failed') AND (e.hold_seq>0 OR coalesce(e.due_at,e.at)>$expiry) AND (e.due_at IS NULL OR e.due_at<=$now) AND ${readyDevice}
      ${escalation?.exact?'AND e.event=$event':escalation?`AND EXISTS (SELECT 1 FROM push_events requested WHERE requested.device=d.id AND requested.event=$event
        AND requested.status IN ('pending','failed') AND requested.hold_seq IS NOT 0
        AND (requested.hold_seq>0 OR requested.at>$expiry)
        AND requested.kind IN (SELECT value FROM json_each(d.kinds)))`:''}
      AND (e.kind='escalation' OR ${cooledDown})
      ORDER BY e.hold_seq IS NULL,e.hold_seq,e.standalone DESC,d.last_wake,
        CASE WHEN e.hold_seq IS NOT NULL THEN d.rowid END,e.rowid LIMIT 1`);
    const claimDevice=this.db.prepare(`UPDATE push_devices SET ${test?'last_test=$claimed,test_claim=$claimed':'last_wake=$claimed'} WHERE id=$id`);
    const remaining=this.transaction(()=>{
      const now=this.now();
      if(escalation?.hold!=null)this.db.prepare(
        "UPDATE push_events SET hold_seq=? WHERE event=? AND status!='delivered'").run(escalation.hold,escalation.event);
      result.dropped=this.prune(now);
      if(escalation?.hold===null)this.enqueue(escalation.event,'escalation',now);
      return new Set(this.db.prepare('SELECT id FROM push_devices').all().map(row=>String(row.id)));
    });
    result.subscribed=remaining.size;
    // Each slot can move on as soon as its request finishes. Visit each device at most once in this dispatch.
    const slots=await Promise.allSettled(Array.from({length:detectorOwnsDelivery?0:pushConcurrency-activePushRequests},async()=>{
      while(remaining.size&&this.canDeliver){
        const claimed=this.now();
        const delivery=this.transaction(()=>{
          const parameters:Record<string,string|number>={...eventBinding,$now:claimed,$ready:claimed-minimumInterval,
            $remaining:JSON.stringify([...remaining])};
          if(!test)parameters.$expiry=claimed-wakeLifetime;
          const row=next.get(parameters) as (DeviceRow & {standalone?:number;wake_row?:number|null})|undefined;
          if(!row)return;
          const {standalone,wake_row,...device}=row;
          const wake=test?undefined:wake_row!=null?this.claimWakeRow(device.id,wake_row,claimed)
            :this.claimWake(device.id,claimed,escalation?0:standalone??0);
          if(!test&&!wake)return;
          claimDevice.run({$claimed:claimed,$id:device.id});
          this.record(device,{at:new Date(claimed).toISOString(),status:'unconfirmed'});
          return {device,...wake};
        });
        if(!delivery)break;
        remaining.delete(delivery.device.id);
        activePushRequests++;
        try{
          if(await this.sendDelivery(delivery,claimed))result.sent++;
          else result.failed++;
        }finally{activePushRequests--;}
      }
    }));
    for(const slot of slots)if(slot.status==='rejected')throw slot.reason;
    if(!test)result.queued=Number(this.db.prepare(`SELECT count(DISTINCT e.device) AS total ${wakes}
      ${escalation?'AND e.event=$event':''} AND ${remainingDevices}`)
      .get({...eventBinding,$remaining:JSON.stringify([...remaining])})!.total);
    result.skipped=result.subscribed-result.sent-result.failed-result.queued;
    return result;
  }

  private record(device:DeviceRow,result:DeliveryResult){
    const value=JSON.stringify(result);
    this.db.prepare("INSERT OR REPLACE INTO push_meta VALUES ('last_delivery',?)").run(value);
    this.db.prepare('UPDATE push_devices SET last_result=? WHERE id=? AND generation=?').run(value,device.id,device.generation);
  }

  private async sendDelivery({device,pending,covered=[]}:Delivery,claimed:number):Promise<boolean>{
    let code:number|undefined;
    try{
      const subscription=JSON.parse(device.subscription) as PushSubscription;
      const message=pending?pushMessage(pending,!!device.private_text):{body:body.test,url:'/'};
      code=await this.send(subscription,message,this.authorization(subscription.endpoint),
        {events:[...covered,...(pending??[]).map(wake=>wake.event)]});
    }
    catch{/* Request details and provider response bodies can contain the endpoint. */}
    const accepted=code!==undefined&&code>=200&&code<300,expired=code===404||code===410;
    this.transaction(()=>{
      const finished=this.now();
      if(pending&&!this.db.prepare(`UPDATE push_events SET status=?,claimed=? WHERE device=? AND status='sending' AND claimed=?
        AND EXISTS(SELECT 1 FROM push_devices WHERE id=? AND generation=?)`)
        .run(accepted?'delivered':'failed',accepted?finished:claimed,device.id,claimed,device.id,device.generation).changes)return;
      if(!pending&&!this.db.prepare('UPDATE push_devices SET test_claim=NULL WHERE id=? AND generation=? AND test_claim=?')
        .run(device.id,device.generation,claimed).changes)return;
      if(pending&&!accepted)this.db.prepare("DELETE FROM push_events WHERE device=? AND status='failed' AND claimed=? AND hold_seq=0")
        .run(device.id,claimed);
      this.record(device,{at:new Date(finished).toISOString(),status:accepted?'accepted':expired?'expired':'failed',code});
      if(expired)this.db.prepare('DELETE FROM push_devices WHERE id=? AND generation=?').run(device.id,device.generation);
      else if(accepted)this.db.prepare('UPDATE push_devices SET failed_at=NULL,retry_delay=0 WHERE id=?').run(device.id);
      else this.db.prepare(`UPDATE push_devices SET ${failureBackoff} WHERE id=$id`).run({$now:finished,$id:device.id});
    });
    return accepted;
  }
}
