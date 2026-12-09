import {createHash,randomUUID} from 'node:crypto';
import {closeSync,lstatSync,openSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {checkCredentialDirectory,checkCredentialPath,dashboardNotificationsFile} from './dashboard-auth.ts';
import {wakeKinds} from './watch-events.ts';
import {selectWatchItem,type WatchQueue} from './watch-queue.ts';
import {generateVapidKeys,parsePushSubscription,sendWebPush,vapidAuthorization,type PushSender,type PushSubscription,type VapidKeys} from './web-push.ts';

const kinds=wakeKinds.filter(kind=>kind!=='stalled');
type NotificationKind=typeof kinds[number];
type DeliveryKind=NotificationKind|'test';
type DeliveryResult={at:string;status:'unconfirmed'|'accepted'|'expired'|'failed';code?:number};
type Device={id:string;label:string;kinds:NotificationKind[];lastDelivery:DeliveryResult|null};
type DeviceRow={id:string;label:string;kinds:string;last_result:string|null;generation:string;subscription:string;last_wake:number|null;last_test:number|null};
type PendingWake={event:string;kind:NotificationKind;collapsed:number};
type Delivery={device:DeviceRow;pending?:PendingWake};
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
const minimumInterval=10_000;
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
  const devices=db.prepare('SELECT id,label,kinds,last_result FROM push_devices ORDER BY added_at,id').all() as Pick<DeviceRow,'id'|'label'|'kinds'|'last_result'>[];
  const result=db.prepare("SELECT value FROM push_meta WHERE key='last_delivery'").get();
  const dropped=Number(db.prepare("SELECT value FROM push_meta WHERE key='dropped'").get()?.value??0);
  return {devices:devices.map(({id,label,kinds,last_result})=>({id,label,kinds:JSON.parse(kinds),lastDelivery:last_result?JSON.parse(last_result):null})),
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

  constructor(directory:string,{send=sendWebPush,now=Date.now}:{send?:PushSender;now?:()=>number}={}){
    checkCredentialPath(directory,true);
    const file=dashboardNotificationsFile(directory);
    if(!present(file)){
      try{closeSync(openSync(file,'wx',0o600));}
      catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    }
    checkCredentialPath(file);
    this.send=send;
    this.now=now;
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
        for(const [name,type] of [['failed_at','INTEGER'],['retry_delay','INTEGER NOT NULL DEFAULT 0'],['test_claim','INTEGER']] as const){
          if(!columns.has(name))this.db.exec(`ALTER TABLE push_devices ADD COLUMN ${name} ${type}`);
        }
        const eventColumns=new Set(this.db.prepare('PRAGMA table_info(push_events)').all().map(row=>row.name));
        if(!eventColumns.has('hold_seq'))this.db.exec('ALTER TABLE push_events ADD COLUMN hold_seq INTEGER');
        if(!eventColumns.has('collapsed'))this.db.exec('ALTER TABLE push_events ADD COLUMN collapsed INTEGER NOT NULL DEFAULT 1');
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

  setKinds(id:unknown,enabled:unknown){
    if(typeof id!=='string'||!Array.isArray(enabled)||enabled.some(kind=>!kinds.includes(kind)))
      throw new NotificationInputError('Choose valid notification kinds for a subscribed device.');
    this.transaction(()=>{
      const selected=JSON.stringify(kinds.filter(kind=>enabled.includes(kind)));
      if(!this.db.prepare('UPDATE push_devices SET kinds=? WHERE id=?').run(selected,id).changes)
        throw new NotificationInputError('This device is no longer subscribed.');
      this.db.prepare(`DELETE FROM push_events WHERE device=? AND status IN ('pending','failed')
        AND kind NOT IN (SELECT value FROM json_each(?))`).run(id,selected);
    });
  }

  remove(id:unknown){
    if(typeof id!=='string')throw new NotificationInputError('Choose a subscribed device.');
    this.db.prepare('DELETE FROM push_devices WHERE id=?').run(id);
  }

  private enqueue(event:string,kind:NotificationKind,at:number,hold:number|null=null,reasonKey:string|null=null,standalone=0){
    this.db.prepare(`INSERT OR IGNORE INTO push_events(device,event,kind,at,hold_seq,reason_key,standalone)
      SELECT id,?,?,?,?,?,? FROM push_devices WHERE added_at<=? AND ? IN (SELECT value FROM json_each(kinds))`)
      .run(event,kind,at,hold,reasonKey,standalone,at,kind);
  }

  observe(queue:Pick<WatchQueue,'wakeEventsAfter'>){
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
      // Keep the in-flight claim until the request settles, but suppress retries after closure.
      this.db.prepare(`UPDATE push_events SET hold_seq=0 WHERE status='sending' AND hold_seq IS NOT 0 AND (${closed})`).run(liveHolds,closedWarnings);
      if(batch.cursor===cursor)return;
      for(const event of batch.events){
        if(event.hold===0||!event.ownerWake)continue;
        const reasonKey=event.kind==='banner'||event.kind==='idle'?hash(JSON.stringify([event.kind,event.reason])):null;
        this.enqueue(hash(event.id),event.kind==='stalled'?'needs-owner':event.kind,Date.parse(event.time),event.hold,reasonKey,event.standalone);
      }
      save.run('watch_cursor',String(batch.cursor));
    });
  }

  private claimWake(device:string,now:number,standalone:number):PendingWake|undefined{
    // Standalone outage wakes have their own transport priority when ordinary pushes occupy the slots.
    const eligible=`device=$device AND status IN ('pending','failed')
      AND (hold_seq>0 OR hold_seq IS NULL AND at>$expiry)
      AND ($standalone=0 OR standalone=1) AND kind IN (SELECT value FROM json_each(
        (SELECT kinds FROM push_devices WHERE id=$device)))`;
    const bindings={$device:device,$expiry:now-wakeLifetime,$standalone:standalone};
    const feed=`SELECT rowid AS seq,event AS body,kind,hold_seq AS hold,0 AS acknowledged,collapsed AS weight,
      reason_key AS reason FROM push_events INDEXED BY push_feed WHERE ${eligible}`;
    const open="SELECT rowid FROM push_events WHERE device=$device AND status IN ('pending','failed') AND hold_seq>0";
    const item=selectWatchItem(this.db,{feed,bindings,open});
    if(!item||item.type==='resolved-hold')return;
    if(item.seq>item.first)this.db.prepare(`DELETE FROM push_events WHERE ${eligible} AND rowid>=? AND rowid<?`)
      .run(bindings,item.first,item.seq);
    return this.claimWakeRow(item.seq,now,item.count);
  }

  private claimWakeRow(row:number,now:number,count?:number){
    return this.db.prepare(`UPDATE push_events SET status='sending',claimed=?,collapsed=coalesce(?,collapsed)
      WHERE rowid=? RETURNING event,kind,collapsed`).get(now,count??null,row) as PendingWake;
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
      WHERE status IN ('pending','failed') AND hold_seq IS NULL AND at<=?`).run(now-wakeLifetime).changes);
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
      AND e.status IN ('pending','failed') AND (e.hold_seq>0 OR e.at>$expiry) AND ${readyDevice}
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
          const pending=test?undefined:wake_row!=null?this.claimWakeRow(wake_row,claimed)
            :this.claimWake(device.id,claimed,escalation?0:standalone??0);
          if(!test&&!pending)return;
          claimDevice.run({$claimed:claimed,$id:device.id});
          this.record(device,{at:new Date(claimed).toISOString(),status:'unconfirmed'});
          return {device,pending};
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

  private async sendDelivery({device,pending}:Delivery,claimed:number):Promise<boolean>{
    let code:number|undefined;
    try{
      const subscription=JSON.parse(device.subscription) as PushSubscription;
      const message=body[pending?.kind??'test']+(pending&&pending.collapsed>1?` (${pending.collapsed} events)`:'');
      code=await this.send(subscription,{body:message,url:'/'},this.authorization(subscription.endpoint));
    }
    catch{/* Request details and provider response bodies can contain the endpoint. */}
    const accepted=code!==undefined&&code>=200&&code<300,expired=code===404||code===410;
    this.transaction(()=>{
      const finished=this.now();
      if(pending&&!this.db.prepare(`UPDATE push_events SET status=?,claimed=? WHERE device=? AND event=? AND status='sending' AND claimed=?
        AND EXISTS(SELECT 1 FROM push_devices WHERE id=? AND generation=?)`)
        .run(accepted?'delivered':'failed',accepted?finished:claimed,device.id,pending.event,claimed,device.id,device.generation).changes)return;
      if(!pending&&!this.db.prepare('UPDATE push_devices SET test_claim=NULL WHERE id=? AND generation=? AND test_claim=?')
        .run(device.id,device.generation,claimed).changes)return;
      if(pending&&!accepted)this.db.prepare("DELETE FROM push_events WHERE device=? AND event=? AND hold_seq=0")
        .run(device.id,pending.event);
      this.record(device,{at:new Date(finished).toISOString(),status:accepted?'accepted':expired?'expired':'failed',code});
      if(expired)this.db.prepare('DELETE FROM push_devices WHERE id=? AND generation=?').run(device.id,device.generation);
      else if(accepted)this.db.prepare('UPDATE push_devices SET failed_at=NULL,retry_delay=0 WHERE id=?').run(device.id);
      else this.db.prepare(`UPDATE push_devices SET ${failureBackoff} WHERE id=$id`).run({$now:finished,$id:device.id});
    });
    return accepted;
  }
}
