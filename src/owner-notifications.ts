import {createHash,randomUUID} from 'node:crypto';
import {closeSync,lstatSync,openSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {checkCredentialDirectory,checkCredentialPath,dashboardNotificationsFile} from './dashboard-auth.ts';
import {wakeKinds} from './watch-events.ts';
import type {WatchQueue} from './watch-queue.ts';
import {generateVapidKeys,parsePushSubscription,sendWebPush,vapidAuthorization,type PushSender,type PushSubscription,type VapidKeys} from './web-push.ts';

const kinds=wakeKinds;
type NotificationKind=typeof kinds[number];
type DeliveryKind=NotificationKind|'test';
type DeliveryResult={at:string;status:'unconfirmed'|'accepted'|'expired'|'failed';code?:number};
type Device={id:string;label:string;kinds:NotificationKind[];lastDelivery:DeliveryResult|null};
type DeviceRow={id:string;label:string;kinds:string;last_result:string|null;generation:string;subscription:string;last_wake:number|null;last_test:number|null};
type PendingWake={event:string;kind:NotificationKind};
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
          event TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, claimed INTEGER,
          status TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY(device,event));
        CREATE INDEX IF NOT EXISTS push_open ON push_events(device,at) WHERE status!='delivered';
        CREATE INDEX IF NOT EXISTS push_ready ON push_events((kind IN ('needs-owner','escalation')),at) WHERE status IN ('pending','failed');
        CREATE INDEX IF NOT EXISTS push_delivered ON push_events(claimed) WHERE status='delivered';
        `);
        const columns=new Set(this.db.prepare('PRAGMA table_info(push_devices)').all().map(row=>row.name));
        for(const [name,type] of [['failed_at','INTEGER'],['retry_delay','INTEGER NOT NULL DEFAULT 0'],['test_claim','INTEGER']] as const){
          if(!columns.has(name))this.db.exec(`ALTER TABLE push_devices ADD COLUMN ${name} ${type}`);
        }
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

  private enqueue(event:string,kind:NotificationKind,at:number){
    this.db.prepare(`INSERT OR IGNORE INTO push_events(device,event,kind,at)
      SELECT id,?,?,? FROM push_devices WHERE added_at<=? AND ? IN (SELECT value FROM json_each(kinds))`)
      .run(event,kind,at,at,kind);
  }

  observe(queue:Pick<WatchQueue,'wakeEventsAfter'>){
    this.transaction(()=>{
      const cursor=Number(this.db.prepare("SELECT value FROM push_meta WHERE key='watch_cursor'").get()?.value??0);
      const batch=queue.wakeEventsAfter(cursor);
      for(const event of batch.events)this.enqueue(hash(event.id),event.kind,Date.parse(event.time));
      if(batch.cursor!==cursor)this.db.prepare("INSERT OR REPLACE INTO push_meta VALUES ('watch_cursor',?)").run(String(batch.cursor));
    });
  }

  get canDeliver(){return activePushRequests<pushConcurrency;}
  deliver(){return this.dispatch();}
  async test(){return this.dispatch(true);}

  /** The superagent can dispatch an unhandled event while the dashboard is offline. */
  async escalate(id:string){
    return this.dispatch(false,hash(escalationId(id)));
  }

  private prune(now:number){
    const stale=now-claimLifetime;
    this.db.prepare(`UPDATE push_devices SET test_claim=NULL,${failureBackoff}
      WHERE test_claim<=$stale OR EXISTS (SELECT 1 FROM push_events WHERE device=push_devices.id AND status='sending' AND claimed<=$stale)`)
      .run({$now:now,$stale:stale});
    this.db.prepare("UPDATE push_events SET status='failed' WHERE status='sending' AND claimed<=?").run(stale);
    this.db.prepare("DELETE FROM push_events WHERE status='delivered' AND claimed<=?").run(now-deliveredLifetime);
    const dropped=Number(this.db.prepare("DELETE FROM push_events WHERE status!='delivered' AND status!='sending' AND at<=?").run(now-wakeLifetime).changes);
    if(dropped)this.db.prepare(`INSERT INTO push_meta VALUES ('dropped',?) ON CONFLICT(key) DO UPDATE SET value=push_meta.value+excluded.value`).run(dropped);
    return dropped;
  }

  private async dispatch(test=false,event?:string):Promise<DispatchSummary>{
    const result=emptyDispatch();
    const wakes=`FROM push_events e JOIN push_devices d ON d.id=e.device
      WHERE e.status!='delivered' ${event?'AND e.event=$event':''}
      AND e.kind IN (SELECT value FROM json_each(d.kinds))`;
    const eventBinding:Record<string,string>=event?{$event:event}:{};
    const remainingDevices='d.id IN (SELECT value FROM json_each($remaining))';
    const readyDevice=`${remainingDevices} AND d.test_claim IS NULL
      AND (d.failed_at IS NULL OR d.failed_at+d.retry_delay<=$now)
      AND NOT EXISTS (SELECT 1 FROM push_events WHERE device=d.id AND status='sending')`;
    const next=this.db.prepare(test?`SELECT d.* FROM push_devices d WHERE ${readyDevice}
      AND (d.last_test IS NULL OR d.last_test>$now OR d.last_test<=$ready) ORDER BY d.rowid LIMIT 1`
      :`SELECT d.*,e.event,e.kind ${wakes}
      AND e.status IN ('pending','failed') AND e.at>$expiry AND ${readyDevice}
      AND (d.last_wake IS NULL OR d.last_wake>$now OR d.last_wake<=$ready)
      ORDER BY ${event?'d.rowid':"e.kind IN ('needs-owner','escalation') DESC,d.last_wake,e.at DESC,e.rowid DESC"} LIMIT 1`);
    const claimWake=this.db.prepare("UPDATE push_events SET status='sending',claimed=? WHERE device=? AND event=?");
    const claimDevice=this.db.prepare(`UPDATE push_devices SET ${test?'last_test=$claimed,test_claim=$claimed':'last_wake=$claimed'} WHERE id=$id`);
    const remaining=this.transaction(()=>{
      const now=this.now();
      result.dropped=this.prune(now);
      if(event)this.enqueue(event,'escalation',now);
      return new Set(this.db.prepare('SELECT id FROM push_devices').all().map(row=>String(row.id)));
    });
    result.subscribed=remaining.size;
    // Each slot can move on as soon as its request finishes. Visit each device at most once in this dispatch.
    const slots=await Promise.allSettled(Array.from({length:pushConcurrency-activePushRequests},async()=>{
      while(remaining.size&&this.canDeliver){
        const claimed=this.now();
        const delivery=this.transaction(()=>{
          const parameters:Record<string,string|number>={...eventBinding,$now:claimed,$ready:claimed-minimumInterval,
            $remaining:JSON.stringify([...remaining])};
          if(!test)parameters.$expiry=claimed-wakeLifetime;
          const row=next.get(parameters) as (DeviceRow & {event?:string;kind?:NotificationKind})|undefined;
          if(!row)return;
          const {event,kind,...device}=row;
          const pending=event&&kind?{event,kind}:undefined;
          if(pending)claimWake.run(claimed,device.id,pending.event);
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
    if(!test)result.queued=Number(this.db.prepare(`SELECT count(DISTINCT e.device) AS total ${wakes} AND ${remainingDevices}`)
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
      code=await this.send(subscription,{body:body[pending?.kind??'test'],url:'/'},this.authorization(subscription.endpoint));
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
      this.record(device,{at:new Date(finished).toISOString(),status:accepted?'accepted':expired?'expired':'failed',code});
      if(expired)this.db.prepare('DELETE FROM push_devices WHERE id=? AND generation=?').run(device.id,device.generation);
      else if(accepted)this.db.prepare('UPDATE push_devices SET failed_at=NULL,retry_delay=0 WHERE id=?').run(device.id);
      else this.db.prepare(`UPDATE push_devices SET ${failureBackoff} WHERE id=$id`).run({$now:finished,$id:device.id});
    });
    return accepted;
  }
}
