import {randomUUID} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {cpus} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {checkMachineLeaseAccess} from './machine-lease-access.ts';
import {leaseContentionReason,localJobLimit} from './parallelism.ts';
import {readLiveProcessIdentity,workerJobMembership} from './windows-job.ts';

export const leaseKinds = ['suite','scenario','browser','agent','build'] as const;
export type LeaseKind = typeof leaseKinds[number];
export interface LeaseOwner {pid:number;identity:string}
type CrucibleWork = 'agent'|'local';
export interface MachineLease extends LeaseOwner {
  id:string;kind:LeaseKind;exclusive:boolean;requestedAt:string;acquiredAt?:string;work?:CrucibleWork;
  maxExpiresAt?:string;waitReason?:string;childPid?:number;childIdentity?:string;
}
type ExpiredLease = MachineLease & {expiredAt:string;expiryReason:'maximum duration reached'|'heartbeat missed'};
export interface MachineLeaseSnapshot {held:MachineLease[];waiting:MachineLease[];expired:ExpiredLease[]}
export interface MachineLeaseLoad {local:number;crucibleLocal?:number;exclusive:boolean;draining:boolean;contended?:boolean}
export interface MachineLeaseWait {requestedAt:string;reason:string}

const minute=60_000,hour=60*minute;
export const defaultLeaseWaitMs = 4*hour;
const maxDuration:Record<LeaseKind,number>={suite:4*hour,scenario:hour,browser:30*minute,agent:4*hour,build:2*hour};
const renewalWindow=(duration:number)=>Math.min(minute,Math.ceil(duration/4));
const expiryRetention=hour;
export const leaseWaitMessage=(kind:LeaseKind,{requestedAt,reason}:MachineLeaseWait)=>
  `Waiting for a machine lease (${kind}) since ${requestedAt}. ${reason}.`;

export function machineLeasePath(env:NodeJS.ProcessEnv=process.env):string {
  const directory=env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY??(env.LOCALAPPDATA&&join(env.LOCALAPPDATA,'Crucible-Leases'));
  if(!directory||!isAbsolute(directory))throw Error('Machine lease directory must be absolute. Set LOCALAPPDATA to the account’s local application data.');
  return join(directory,'machine-leases.sqlite');
}

export function leaseLoad({held,waiting}:MachineLeaseSnapshot):MachineLeaseLoad {
  return {local:held.filter(lease=>!lease.exclusive&&!lease.work).length,
    crucibleLocal:held.filter(lease=>lease.work==='local').length,
    exclusive:held.some(lease=>lease.exclusive),draining:waiting.some(lease=>lease.exclusive)};
}

interface LeaseRow extends LeaseOwner {
  id:string;kind:LeaseKind;exclusive:number;requestedAt:string;acquiredAt:string|null;work:CrucibleWork|null;deadline:number|null;
  maxExpiresAt?:number|null;renewBy?:number|null;
  processBound?:number;childPid?:number|null;childIdentity?:string|null;
}
const empty = ():MachineLeaseSnapshot => ({held:[],waiting:[],expired:[]});
const tableExists=(db:DatabaseSync)=>db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='leases'").get();
const rows=(db:DatabaseSync)=>db.prepare('SELECT * FROM leases ORDER BY sequence').all() as unknown as LeaseRow[];
const iso=(time:number)=>new Date(time).toISOString();

function leaseTiming(row:LeaseRow) {
  if(!row.acquiredAt||row.processBound)return;
  const acquired=Date.parse(row.acquiredAt);
  const maximum=row.maxExpiresAt??acquired+maxDuration[row.kind];
  return {maximum,renewBy:row.renewBy??acquired+renewalWindow(maximum-acquired)};
}

function view(row:LeaseRow,timing=leaseTiming(row)):MachineLease {
  const {id,kind,pid,identity,exclusive,requestedAt,acquiredAt,work,childPid,childIdentity}=row;
  return {id,kind,pid,identity,exclusive:!!exclusive,requestedAt,
    ...(acquiredAt?{acquiredAt}:{}),...(timing?{maxExpiresAt:iso(timing.maximum)}:{}),...(work?{work}:{}),
    ...(childPid&&childIdentity?{childPid,childIdentity}:{})};
}

function blockedBy(held:MachineLease[],waiting:MachineLease[],position:number,exclusive:boolean,work:CrucibleWork|null,capacity:number):string|undefined {
  const running=held.find(row=>row.exclusive)??(exclusive?held[0]:undefined);
  if(running)return `${running.exclusive?'exclusive ':''}${running.kind} lease held`;
  const queuedExclusive=(exclusive?waiting.slice(0,position):waiting).find(row=>row.exclusive);
  if(queuedExclusive)return `queued exclusive ${queuedExclusive.kind} lease`;
  if(exclusive||work==='agent')return;
  const queued=waiting.slice(0,position).find(row=>row.work!=='agent');
  if(queued)return `earlier ${queued.kind} lease request`;
  if(held.filter(row=>row.work!=='agent').length>=capacity)return 'machine job slots are full';
}

const sqliteBusy=(error:unknown)=>{
  const code=((error as {errcode?:number})?.errcode??0)&255;
  return code===5||code===6; // SQLITE_BUSY or SQLITE_LOCKED, including extended codes.
};

function tryLeaseAccess<T>(action:()=>T):T|undefined {
  try{return action();}
  catch(error){if(!sqliteBusy(error))throw error;}
}

async function waitForAccess<T>(action:()=>T,signal?:AbortSignal,onBusy?:()=>void):Promise<T> {
  let backoff=25;
  for(;;){
    signal?.throwIfAborted();
    const result=tryLeaseAccess(()=>({value:action()}));
    if(result)return result.value;
    if(backoff===25)onBusy?.();
    await delay(backoff,undefined,{signal});
    backoff=Math.min(backoff*2,500);
  }
}

function retryBusy<T>(action:()=>T):T {
  for(let attempt=0;;attempt++){
    try{return action();}
    catch(error){if(!sqliteBusy(error)||attempt>=2)throw error;}
  }
}

function transaction<T>(db:DatabaseSync,action:()=>T):T {
  retryBusy(()=>db.exec('BEGIN IMMEDIATE'));
  try{
    const result=action();
    retryBusy(()=>db.exec('COMMIT'));
    return result;
  }finally{if(db.isTransaction)db.exec('ROLLBACK');}
}

/** SQLite serializes admission across checkouts and states on the same Windows account. */
export class MachineLeases {
  readonly path:string;
  private readonly identity:typeof readLiveProcessIdentity;
  private readonly capacity:number;

  constructor(path=machineLeasePath(),identity=readLiveProcessIdentity,capacity=localJobLimit(cpus().length)) {
    this.path=path;
    this.identity=identity;
    this.capacity=capacity;
  }

  owner(pid=process.pid):LeaseOwner {
    const identity=this.identity(pid);
    if(!identity)throw Error('Machine lease owner process is unavailable (PID '+pid+')');
    return {pid,identity};
  }

  private openWritable() {
    checkMachineLeaseAccess(this.path,true);
    const db=new DatabaseSync(this.path);
    try{
      db.exec('PRAGMA busy_timeout=100');
      const columns=()=>new Set(retryBusy(()=>db.prepare('PRAGMA table_info(leases)').all()).map(row=>row.name));
      const additions={maxExpiresAt:'INTEGER',renewBy:'INTEGER',processBound:'INTEGER NOT NULL DEFAULT 0',childPid:'INTEGER',childIdentity:'TEXT'};
      const names=Object.keys(additions) as (keyof typeof additions)[];
      const current=columns();
      if(names.some(name=>!current.has(name)))transaction(db,()=>{
        const existing=columns();
        if(!existing.size)db.exec(`CREATE TABLE leases (
          sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
          pid INTEGER NOT NULL, identity TEXT NOT NULL, exclusive INTEGER NOT NULL,
          requestedAt TEXT NOT NULL, acquiredAt TEXT, work TEXT, deadline INTEGER,
          ${names.map(name=>name+' '+additions[name]).join(', ')})`);
        else for(const name of names)if(!existing.has(name))db.exec('ALTER TABLE leases ADD COLUMN '+name+' '+additions[name]);
      });
      return db;
    }catch(error){db.close();throw error;}
  }

  private observed(rows:LeaseRow[],owner?:LeaseOwner):Map<number,string|undefined|null> {
    const now=Date.now(),observed=new Map<number,string|undefined|null>();
    if(owner)observed.set(owner.pid,owner.identity);
    const observe=(pid:number)=>{
      if(observed.has(pid))return;
      try{observed.set(pid,this.identity(pid));}
      catch{observed.set(pid,null);} // An unavailable probe cannot evict a live command.
    };
    for(const row of rows){
      const timing=leaseTiming(row);
      if(timing?Math.min(timing.maximum,timing.renewBy)<=now:row.deadline!==null&&row.deadline<=now)continue;
      observe(row.pid);
      if(row.childPid&&observed.get(row.pid)!==row.identity)observe(row.childPid);
    }
    return observed;
  }

  private snapshot(rows:LeaseRow[],observed:Map<number,string|undefined|null>,now:number,prune?:DatabaseSync):MachineLeaseSnapshot {
    const result=empty();
    const remove=prune?.prepare('DELETE FROM leases WHERE id=?');
    for(const row of rows){
      const timing=leaseTiming(row);
      if(timing){
        const expiry=Math.min(timing.maximum,timing.renewBy);
        if(expiry<=now){
          if(now-expiry>expiryRetention)remove?.run(row.id);
          else result.expired.push({...view(row,timing),expiredAt:iso(expiry),
            expiryReason:expiry===timing.maximum?'maximum duration reached':'heartbeat missed'});
          continue;
        }
      }
      const identity=observed.get(row.pid);
      const childIdentity=row.childPid?observed.get(row.childPid):undefined;
      const live=identity===null||identity===row.identity||row.childPid&&(childIdentity===null||childIdentity===row.childIdentity);
      if((!row.acquiredAt&&row.deadline!==null&&row.deadline<=now)||!live){
        remove?.run(row.id);
        continue;
      }
      (row.acquiredAt?result.held:result.waiting).push(view(row,timing));
    }
    return result;
  }

  list():MachineLeaseSnapshot {
    if(!checkMachineLeaseAccess(this.path)||!lstatSync(this.path,{throwIfNoEntry:false}))return empty();
    using db=new DatabaseSync(this.path,{readOnly:true});
    db.exec('PRAGMA busy_timeout=100');
    if(!retryBusy(()=>tableExists(db)))return empty();
    const entries=retryBusy(()=>rows(db));
    const snapshot=this.snapshot(entries,this.observed(entries),Date.now());
    for(const [index,lease] of snapshot.waiting.entries()){
      lease.waitReason=blockedBy(snapshot.held,snapshot.waiting,index,lease.exclusive,lease.work??null,this.capacity)??'machine slot admission';
    }
    return snapshot;
  }

  load():MachineLeaseLoad {
    const snapshot=tryLeaseAccess(()=>this.list());
    return snapshot?leaseLoad(snapshot):{local:0,exclusive:false,draining:false,contended:true};
  }

  private decide<T>(db:DatabaseSync,action:(snapshot:MachineLeaseSnapshot,now:number)=>T,owner?:LeaseOwner):T|undefined {
    const entries=rows(db),stamp=JSON.stringify(entries);
    const observed=this.observed(entries,owner);
    return transaction(db,()=>{
      // A release, renewal or new queued request can win while identities are being inspected.
      if(JSON.stringify(rows(db))!==stamp)return;
      const now=Date.now();
      return action(this.snapshot(entries,observed,now,owner?db:undefined),now);
    });
  }

  /** Return undefined on contention so the caller can retry outside its own write transaction. */
  atAdmission<T>(decide:(load:MachineLeaseLoad)=>T):T|undefined {
    return tryLeaseAccess(()=>{
      using db=this.openWritable();
      return this.decide(db,snapshot=>decide(leaseLoad(snapshot)));
    });
  }

  async acquire({kind,exclusive=false,pid=process.pid,ownerIdentity,work,waitMs=defaultLeaseWaitMs,maxDurationMs=maxDuration[kind],
    processBound=false,signal,onWait}:{
    kind:LeaseKind;exclusive?:boolean;pid?:number;work?:CrucibleWork;waitMs?:number;maxDurationMs?:number;
    ownerIdentity?:string;processBound?:boolean;signal?:AbortSignal;onWait?:(wait:MachineLeaseWait)=>void;
  }):Promise<MachineLease> {
    signal?.throwIfAborted();
    const start=Date.now(),id=randomUUID(),requestedAt=iso(start);
    if(waitMs!==Infinity&&(!Number.isFinite(waitMs)||waitMs<0||waitMs>Number.MAX_SAFE_INTEGER-start))
      throw Error('Machine lease wait must be non-negative');
    if(!Number.isSafeInteger(maxDurationMs)||maxDurationMs<=0||maxDurationMs>8.64e15-start)throw Error('Machine lease duration must be positive and finite');
    const owner=this.owner(pid),requester=pid===process.pid?owner:this.owner();
    const deadline=waitMs===Infinity?null:start+waitMs;
    if(ownerIdentity!==undefined&&owner.identity!==ownerIdentity)throw Error('Machine lease owner identity changed');
    let db:DatabaseSync|undefined;
    let queued=false,pollMs=25,reason:string|undefined;
    try{
      for(;;){
        signal?.throwIfAborted();
        if(reason&&deadline!==null&&Date.now()>=deadline)break;
        if(queued&&pid!==process.pid&&this.identity(pid)!==owner.identity)throw Error('Machine lease owner process exited');
        const decision=tryLeaseAccess(()=>{
          const connection=db??=this.openWritable();
          return this.decide(connection,({held,waiting},now)=>{
            if(reason&&deadline!==null&&now>=deadline)return {reason};
            const index=queued?waiting.findIndex(row=>row.id===id):waiting.length;
            if(index<0)throw Error('Machine lease request lost its owner');
            const blocker=blockedBy(held,waiting,index,exclusive,work??null,this.capacity);
            if(!blocker){
              const acquiredAt=iso(now),maxExpiresAt=processBound?null:now+maxDurationMs,renewBy=processBound?null:now+renewalWindow(maxDurationMs);
              if(queued)connection.prepare('UPDATE leases SET pid=?,identity=?,acquiredAt=?,deadline=NULL,maxExpiresAt=?,renewBy=?,processBound=? WHERE id=?')
                .run(owner.pid,owner.identity,acquiredAt,maxExpiresAt,renewBy,Number(processBound),id);
              else connection.prepare('INSERT INTO leases(id,kind,pid,identity,exclusive,requestedAt,acquiredAt,work,maxExpiresAt,renewBy,processBound) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
                .run(id,kind,owner.pid,owner.identity,Number(exclusive),requestedAt,acquiredAt,work??null,maxExpiresAt,renewBy,Number(processBound));
              return {lease:view({id,kind,...owner,exclusive:Number(exclusive),requestedAt,acquiredAt,work:work??null,deadline:null,
                maxExpiresAt,renewBy,processBound:Number(processBound)})};
            }
            const canWait=deadline===null||now<deadline;
            if(!queued&&canWait)connection.prepare('INSERT INTO leases(id,kind,pid,identity,exclusive,requestedAt,work,deadline) VALUES (?,?,?,?,?,?,?,?)')
              .run(id,kind,requester.pid,requester.identity,Number(exclusive),requestedAt,work??null,deadline);
            return {reason:blocker,queued:canWait};
          },requester);
        });
        if(decision?.lease){queued=false;return decision.lease;}
        queued=decision?.queued??queued;
        const waitReason=decision?.reason??leaseContentionReason;
        const remaining=deadline===null?Infinity:deadline-Date.now();
        if(remaining<=0){reason=waitReason;break;}
        if(waitReason!==reason){
          reason=waitReason;
          pollMs=decision?250:25;
          onWait?.({requestedAt,reason});
        }
        await delay(Math.min(pollMs,remaining),undefined,{signal});
        pollMs=Math.min(pollMs*2,decision?4000:500);
      }
      throw Error(`Timed out waiting for a machine lease (${kind})${reason?'. '+reason:''}`);
    }finally{
      try{
        if(queued&&db){
          const connection=db;
          await waitForAccess(()=>connection.prepare('DELETE FROM leases WHERE id=? AND pid=? AND identity=? AND acquiredAt IS NULL')
            .run(id,requester.pid,requester.identity));
        }
      }finally{db?.close();}
    }
  }

  release(id:string,owner:LeaseOwner,reservationOnly=false):boolean {
    using db=this.openWritable();
    return transaction(db,()=>{
      const row=db.prepare('SELECT * FROM leases WHERE id=? AND pid=? AND identity=?').get(id,owner.pid,owner.identity) as unknown as LeaseRow|undefined;
      if(!row||reservationOnly&&row.processBound)return false;
      const timing=leaseTiming(row);
      if(!timing||Math.min(timing.maximum,timing.renewBy)>Date.now())db.prepare('DELETE FROM leases WHERE id=?').run(id);
      return true;
    });
  }

  renew(id:string,owner:LeaseOwner):boolean {
    using db=this.openWritable();
    return transaction(db,()=>{
      const row=db.prepare('SELECT * FROM leases WHERE id=? AND pid=? AND identity=? AND acquiredAt IS NOT NULL')
        .get(id,owner.pid,owner.identity) as unknown as LeaseRow|undefined;
      const timing=row&&leaseTiming(row),now=Date.now();
      if(!row||!timing||Math.min(timing.maximum,timing.renewBy)<=now)return false;
      return !!db.prepare('UPDATE leases SET renewBy=? WHERE id=?')
        .run(now+renewalWindow(timing.maximum-Date.parse(row.acquiredAt!)),id).changes;
    });
  }

  heartbeat(lease:MachineLease,report:(message:string)=>void):()=>void {
    const window=renewalWindow(Date.parse(lease.maxExpiresAt!)-Date.parse(lease.acquiredAt!));
    const timer=setInterval(()=>{
      try{
        if(this.renew(lease.id,lease))return;
        clearInterval(timer);
        report(`Machine lease ${lease.id} expired or was released.`);
      }catch(error){report(`Could not renew machine lease ${lease.id}. ${String(error)}`);}
    },Math.max(1,Math.floor(window/3))).unref();
    return ()=>clearInterval(timer);
  }

  async transferRun(id:string,from:LeaseOwner,to:LeaseOwner,signal:AbortSignal):Promise<void> {
    await waitForAccess(()=>{
      using db=this.openWritable();
      const updated=db.prepare('UPDATE leases SET pid=?,identity=? WHERE id=? AND pid=? AND identity=? AND processBound=1')
        .run(to.pid,to.identity,id,from.pid,from.identity);
      if(!updated.changes)throw Error('Machine lease changed before command launch');
    },signal);
  }

  async recordCommand(id:string,owner:LeaseOwner,child:LeaseOwner,signal:AbortSignal):Promise<void> {
    await waitForAccess(()=>{
      using db=this.openWritable();
      const updated=db.prepare('UPDATE leases SET childPid=?,childIdentity=? WHERE id=? AND pid=? AND identity=? AND processBound=1')
        .run(child.pid,child.identity,id,owner.pid,owner.identity);
      if(!updated.changes)throw Error('Machine lease changed while starting its command');
    },signal);
  }

  /** A nested harness may share a lease only while it belongs to the lease runner's Job Object. */
  async inherited(id:string,exclusive:boolean,signal:AbortSignal,onBusy:()=>void):Promise<MachineLease|undefined> {
    const lease=await waitForAccess(()=>this.list().held.find(row=>row.id===id&&!row.work),signal,onBusy);
    if(!lease)return;
    const owner=this.owner();
    if(workerJobMembership(lease.id,owner.pid,owner.identity)!=='owned')return;
    if(exclusive&&!lease.exclusive)throw Error('This suite needs an exclusive machine lease. Use lease run --kind suite --exclusive.');
    return lease;
  }
}

/** A contained native wrapper remains the owner even when its Temporal observer restarts. */
export async function holdMachineWork(work:CrucibleWork,timeoutMs:number,report:(message:string)=>void,
  onWait:(message:string)=>void):Promise<()=>void> {
  const table=new MachineLeases(),kind=work==='agent'?'agent':'build';
  const lease=await table.acquire({kind,work,waitMs:Infinity,maxDurationMs:Math.max(timeoutMs,maxDuration[kind]),
    onWait:wait=>onWait(leaseWaitMessage(kind,wait))});
  const stop=table.heartbeat(lease,report);
  return ()=>{
    stop();
    try{table.release(lease.id,lease);}
    catch(error){report(`Could not release machine lease ${lease.id}. ${String(error)}`);}
  };
}
