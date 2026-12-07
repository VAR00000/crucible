import {randomUUID} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {cpus} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {checkMachineLeaseAccess} from './machine-lease-access.ts';
import {machineLeasePath} from './machine-lease-settings.ts';
import {leaseContentionReason} from './parallelism.ts';
import {defaultMachineLimits,machineLimitsFile,machineOccupancyText,readMachineLimits,
  type MachineClass,type MachineLimits,type MachineUsage} from './machine-limits.ts';
import {leaseAncestry,readLiveProcessIdentity,workerJobMembership} from './windows-job.ts';

export const leaseKinds = ['suite','scenario','browser','agent','build'] as const;
export type LeaseKind = typeof leaseKinds[number];
export type LeasePriority = 'urgent'|'normal';
export interface LeaseOwner {pid:number;identity:string}
type CrucibleWork = 'agent'|'local';
export interface MachineLease extends LeaseOwner {
  id:string;kind:LeaseKind;priority:LeasePriority;exclusive:boolean;requestedAt:string;acquiredAt?:string;work?:CrucibleWork;
  maxExpiresAt?:string;renewBy?:string;staleSince?:string;waitReason?:string;childPid?:number;childIdentity?:string;
}
type ExpiredLease = MachineLease & {expiredAt:string;expiryReason:'maximum duration reached'|'heartbeat missed'};
export interface MachineLeaseSnapshot {held:MachineLease[];waiting:MachineLease[];expired:ExpiredLease[]}
export interface MachineLeaseStatus extends MachineLeaseSnapshot {usage:MachineUsage}
export interface MachineLeaseLoad {local:number;crucibleLocal?:number;exclusive:boolean;draining:boolean;contended?:boolean}
export interface MachineLeaseWait {requestedAt:string;reason:string}

const minute=60_000,hour=60*minute;
export const defaultLeaseWaitMs = 4*hour;
const maxDuration:Record<LeaseKind,number>={suite:4*hour,scenario:hour,browser:30*minute,agent:4*hour,build:2*hour};
const renewalWindow=(duration:number)=>Math.min(minute,Math.ceil(duration/4));
const expiryRetention=hour;
const nestedExclusive='Cannot request an exclusive machine lease from inside a held machine lease. Start the command from an unleased shell.';
export const leaseWaitMessage=(kind:LeaseKind,{requestedAt,reason}:MachineLeaseWait)=>
  `Waiting for a machine lease (${kind}) since ${requestedAt}. ${reason}.`;

export {machineLeasePath};

export function leaseLoad({held,waiting}:MachineLeaseSnapshot):MachineLeaseLoad {
  return {local:held.filter(lease=>!lease.exclusive&&!lease.work).length,
    crucibleLocal:held.filter(lease=>lease.work==='local').length,
    exclusive:held.some(lease=>lease.exclusive&&lease.work!=='agent'),
    draining:waiting.some(lease=>lease.exclusive&&lease.work!=='agent')};
}

interface LeaseRow extends LeaseOwner {
  id:string;kind:LeaseKind;exclusive:number;requestedAt:string;acquiredAt:string|null;work:CrucibleWork|null;deadline:number|null;
  priority?:LeasePriority;maxExpiresAt?:number|null;renewBy?:number|null;
  processBound?:number;childPid?:number|null;childIdentity?:string|null;
}
const empty = ():MachineLeaseSnapshot => ({held:[],waiting:[],expired:[]});
const tableExists=(db:DatabaseSync)=>db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='leases'").get();
const rows=(db:DatabaseSync)=>db.prepare('SELECT * FROM leases ORDER BY sequence').all() as unknown as LeaseRow[];
const iso=(time:number)=>new Date(time).toISOString();

function leaseTiming(row:LeaseRow) {
  if(!row.acquiredAt)return;
  const acquired=Date.parse(row.acquiredAt);
  const maximum=row.maxExpiresAt??acquired+maxDuration[row.kind];
  return {maximum,renewBy:row.renewBy??(row.processBound?maximum:acquired+renewalWindow(maximum-acquired))};
}
const leaseExpiry=(row:LeaseRow,timing=leaseTiming(row))=>!row.processBound&&timing?Math.min(timing.maximum,timing.renewBy):undefined;

function view(row:LeaseRow,timing=leaseTiming(row),now=Date.now()):MachineLease {
  const {id,kind,priority='normal',pid,identity,exclusive,requestedAt,acquiredAt,work,childPid,childIdentity}=row;
  const renewBy=row.processBound&&timing?iso(timing.renewBy):undefined;
  return {id,kind,priority,pid,identity,exclusive:!!exclusive,requestedAt,
    ...(acquiredAt?{acquiredAt}:{}),...(renewBy?{renewBy}:timing?{maxExpiresAt:iso(timing.maximum)}:{}),
    ...(renewBy&&timing!.renewBy<=now?{staleSince:renewBy}:{}),...(work?{work}:{}),
    ...(childPid&&childIdentity?{childPid,childIdentity}:{})};
}

type LeaseRank=Pick<MachineLease,'priority'|'exclusive'>;
const queueOrder=(a:LeaseRank,b:LeaseRank)=>
  Number(b.priority==='urgent')-Number(a.priority==='urgent')||Number(b.exclusive)-Number(a.exclusive);
const heldReason=(lease:MachineLease)=>{
  const held=`${lease.exclusive?'exclusive ':''}${lease.kind} lease held`;
  return lease.staleSince?`${held} by PID ${lease.pid} (${lease.id}), stale since ${lease.staleSince}`:held;
};
const workClass=(work:CrucibleWork|null|undefined):MachineClass=>work==='agent'?'agentTurns':'localHeavy';
function machineUsage(held:MachineLease[],limits:MachineLimits):MachineUsage {
  const usage={localHeavy:{used:0,limit:limits.localHeavy},agentTurns:{used:0,limit:limits.agentTurns}};
  for(const lease of held)if(!lease.exclusive)usage[workClass(lease.work)].used++;
  return usage;
}

function blockedBy(held:MachineLease[],waiting:MachineLease[],position:number,{priority,exclusive}:LeaseRank,
  work:CrucibleWork|null,usage:MachineUsage):string|undefined {
  const kind=workClass(work);
  const sameClass=(row:MachineLease)=>workClass(row.work)===kind;
  const running=held.find(row=>row.exclusive&&sameClass(row))??
    (exclusive?(held.find(row=>row.staleSince&&sameClass(row))??held.find(sameClass)):undefined);
  if(running)return heldReason(running);
  const ahead=waiting.slice(0,position);
  const urgent=priority==='normal'?ahead.find(row=>row.priority==='urgent'&&(!row.exclusive||sameClass(row))):undefined;
  if(urgent)return `queued urgent ${urgent.kind} lease request`;
  const queuedExclusive=ahead.find(row=>row.exclusive&&sameClass(row));
  if(queuedExclusive)return `queued exclusive ${queuedExclusive.kind} lease`;
  if(exclusive)return;
  const occupancy=usage[kind];
  if(occupancy.used>=occupancy.limit){
    const stale=held.find(row=>row.staleSince&&workClass(row.work)===kind);
    const label=kind==='agentTurns'?'agent turns':'local checks';
    return `Queued: machine limit (${label} ${machineOccupancyText(occupancy)})`+(stale?`. ${heldReason(stale)}`:'');
  }
  const queued=ahead.find(sameClass);
  if(queued)return `earlier ${queued.kind} lease request`;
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
  private readonly defaults:MachineLimits;
  private readonly config:string|undefined;

  static forEnvironment(env:NodeJS.ProcessEnv):MachineLeases {
    return new MachineLeases(undefined,undefined,undefined,env);
  }

  constructor(path:string|undefined=undefined,identity=readLiveProcessIdentity,capacity?:number,env=process.env) {
    this.path=path??machineLeasePath(env);
    this.identity=identity;
    this.defaults=defaultMachineLimits(cpus().length);
    if(capacity===undefined)this.config=machineLimitsFile(this.path);
    else this.defaults.localHeavy=capacity;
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
      const additions={maxExpiresAt:'INTEGER',renewBy:'INTEGER',processBound:'INTEGER NOT NULL DEFAULT 0',childPid:'INTEGER',childIdentity:'TEXT',
        priority:"TEXT NOT NULL DEFAULT 'normal'"};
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
      const expiry=leaseExpiry(row);
      if(expiry!==undefined?expiry<=now:row.deadline!==null&&row.deadline<=now)continue;
      observe(row.pid);
      if(row.childPid&&observed.get(row.pid)!==row.identity)observe(row.childPid);
    }
    return observed;
  }

  private snapshot(rows:LeaseRow[],observed:Map<number,string|undefined|null>,now:number,prune?:DatabaseSync):MachineLeaseSnapshot {
    const result=empty();
    const remove=prune?.prepare('DELETE FROM leases WHERE id=?');
    for(const row of rows){
      const timing=leaseTiming(row),expiry=leaseExpiry(row,timing);
      if(timing&&expiry!==undefined&&expiry<=now){
        if(now-expiry>expiryRetention)remove?.run(row.id);
        else result.expired.push({...view(row,timing,now),expiredAt:iso(expiry),
          expiryReason:expiry===timing.maximum?'maximum duration reached':'heartbeat missed'});
        continue;
      }
      const identity=observed.get(row.pid);
      const childIdentity=row.childPid?observed.get(row.childPid):undefined;
      const live=identity===null||identity===row.identity||row.childPid&&(childIdentity===null||childIdentity===row.childIdentity);
      if((!row.acquiredAt&&row.deadline!==null&&row.deadline<=now)||!live){
        remove?.run(row.id);
        continue;
      }
      (row.acquiredAt?result.held:result.waiting).push(view(row,timing,now));
    }
    result.waiting.sort(queueOrder);
    return result;
  }

  private readSnapshot():MachineLeaseSnapshot {
    if(!checkMachineLeaseAccess(this.path)||!lstatSync(this.path,{throwIfNoEntry:false}))return empty();
    using db=new DatabaseSync(this.path,{readOnly:true});
    db.exec('PRAGMA busy_timeout=100');
    if(!retryBusy(()=>tableExists(db)))return empty();
    const entries=retryBusy(()=>rows(db));
    return this.snapshot(entries,this.observed(entries),Date.now());
  }

  status():MachineLeaseStatus {
    const snapshot=this.readSnapshot();
    const usage=machineUsage(snapshot.held,readMachineLimits(this.config,this.defaults));
    for(const [index,lease] of snapshot.waiting.entries()){
      lease.waitReason=blockedBy(snapshot.held,snapshot.waiting,index,lease,lease.work??null,usage)??'machine slot admission';
    }
    return {...snapshot,usage};
  }

  list():MachineLeaseSnapshot {
    const {held,waiting,expired}=this.status();
    return {held,waiting,expired};
  }

  load():MachineLeaseLoad {
    const snapshot=tryLeaseAccess(()=>this.readSnapshot());
    return snapshot?leaseLoad(snapshot):{local:0,exclusive:false,draining:false,contended:true};
  }

  private decide<T>(db:DatabaseSync,action:(snapshot:MachineLeaseSnapshot,now:number)=>T,owner?:LeaseOwner,exclusive=false):T|undefined {
    const entries=rows(db),stamp=JSON.stringify(entries);
    const observed=this.observed(entries,owner);
    // Probe process relationships outside the write transaction, then confirm the leases are still held.
    const refusals=new Map<string,string>();
    if(exclusive&&owner){
      const held=new Set(this.snapshot(entries,observed,Date.now()).held.map(lease=>lease.id));
      for(const row of entries){
        if(!held.has(row.id))continue;
        if(row.processBound){
          if(workerJobMembership(row.id,owner.pid,owner.identity)==='owned')refusals.set(row.id,nestedExclusive);
        }else if(row.work){
          const ancestry=leaseAncestry(owner,row);
          if(ancestry==='inside')refusals.set(row.id,nestedExclusive);
          if(ancestry==='unverified')refusals.set(row.id,`Cannot request an exclusive machine lease because Crucible could not verify ancestry for the held legacy ${row.kind} lease (PID ${row.pid}). Retry after that lease ends.`);
        }
      }
    }
    return transaction(db,()=>{
      // A release, renewal or new queued request can win while identities are being inspected.
      if(JSON.stringify(rows(db))!==stamp)return;
      const now=Date.now();
      const snapshot=this.snapshot(entries,observed,now,owner?db:undefined);
      for(const lease of snapshot.held){
        const refusal=refusals.get(lease.id);
        if(refusal)throw Error(refusal);
      }
      return action(snapshot,now);
    });
  }

  /** Return undefined on contention so the caller can retry outside its own write transaction. */
  atAdmission<T>(decide:(load:MachineLeaseLoad)=>T):T|undefined {
    return tryLeaseAccess(()=>{
      using db=this.openWritable();
      return this.decide(db,snapshot=>decide(leaseLoad(snapshot)));
    });
  }

  async acquire({kind,priority='normal',exclusive=false,pid=process.pid,ownerIdentity,work,waitMs=defaultLeaseWaitMs,maxDurationMs=maxDuration[kind],
    processBound=false,jobId,signal,onWait}:{
    kind:LeaseKind;priority?:LeasePriority;exclusive?:boolean;pid?:number;work?:CrucibleWork;waitMs?:number;maxDurationMs?:number;
    ownerIdentity?:string;processBound?:boolean;jobId?:string;signal?:AbortSignal;onWait?:(wait:MachineLeaseWait)=>void;
  }):Promise<MachineLease> {
    signal?.throwIfAborted();
    const start=Date.now(),id=jobId??randomUUID(),requestedAt=iso(start);
    if(waitMs!==Infinity&&(!Number.isFinite(waitMs)||waitMs<0||waitMs>Number.MAX_SAFE_INTEGER-start))
      throw Error('Machine lease wait must be non-negative');
    if(!Number.isSafeInteger(maxDurationMs)||maxDurationMs<=0||maxDurationMs>8.64e15-start)throw Error('Machine lease duration must be positive and finite');
    const owner=this.owner(pid),requester=pid===process.pid?owner:this.owner();
    const deadline=waitMs===Infinity?null:start+waitMs;
    const rank={priority,exclusive};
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
            const index=queued?waiting.findIndex(row=>row.id===id):waiting.findIndex(row=>queueOrder(row,rank)>0);
            if(queued&&index<0)throw Error('Machine lease request lost its owner');
            const usage=machineUsage(held,readMachineLimits(this.config,this.defaults));
            const blocker=blockedBy(held,waiting,index<0?waiting.length:index,rank,work??null,usage);
            if(!blocker){
              const acquiredAt=iso(now),maxExpiresAt=now+maxDurationMs;
              const renewBy=processBound?maxExpiresAt:now+renewalWindow(maxDurationMs);
              if(queued)connection.prepare('UPDATE leases SET pid=?,identity=?,acquiredAt=?,deadline=NULL,maxExpiresAt=?,renewBy=?,processBound=? WHERE id=?')
                .run(owner.pid,owner.identity,acquiredAt,maxExpiresAt,renewBy,Number(processBound),id);
              else connection.prepare('INSERT INTO leases(id,kind,priority,pid,identity,exclusive,requestedAt,acquiredAt,work,maxExpiresAt,renewBy,processBound) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
                .run(id,kind,priority,owner.pid,owner.identity,Number(exclusive),requestedAt,acquiredAt,work??null,maxExpiresAt,renewBy,Number(processBound));
              return {lease:view({id,kind,priority,...owner,exclusive:Number(exclusive),requestedAt,acquiredAt,work:work??null,deadline:null,
                maxExpiresAt,renewBy,processBound:Number(processBound)})};
            }
            const canWait=deadline===null||now<deadline;
            if(!queued&&canWait)connection.prepare('INSERT INTO leases(id,kind,priority,pid,identity,exclusive,requestedAt,work,deadline) VALUES (?,?,?,?,?,?,?,?,?)')
              .run(id,kind,priority,requester.pid,requester.identity,Number(exclusive),requestedAt,work??null,deadline);
            return {reason:blocker,queued:canWait};
          },requester,exclusive);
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
          const remove=()=>connection.prepare('DELETE FROM leases WHERE id=? AND pid=? AND identity=? AND acquiredAt IS NULL')
            .run(id,requester.pid,requester.identity);
          // Admission already ignores timed-out requests even when SQLite is too busy to delete them.
          if(deadline!==null&&Date.now()>=deadline)tryLeaseAccess(remove);
          else await waitForAccess(remove);
        }
      }finally{db?.close();}
    }
  }

  release(id:string,owner:LeaseOwner,reservationOnly=false):boolean {
    using db=this.openWritable();
    return transaction(db,()=>{
      const row=db.prepare('SELECT * FROM leases WHERE id=? AND pid=? AND identity=?').get(id,owner.pid,owner.identity) as unknown as LeaseRow|undefined;
      if(!row||reservationOnly&&row.processBound)return false;
      const expiry=leaseExpiry(row);
      if(expiry===undefined||expiry>Date.now())db.prepare('DELETE FROM leases WHERE id=?').run(id);
      return true;
    });
  }

  overrideStale(id:string):boolean {
    using db=this.openWritable();
    return transaction(db,()=>{
      const row=db.prepare('SELECT * FROM leases WHERE id=? AND processBound=1').get(id) as unknown as LeaseRow|undefined;
      const timing=row&&leaseTiming(row);
      return !!timing&&timing.renewBy<=Date.now()&&!!db.prepare('DELETE FROM leases WHERE id=?').run(id).changes;
    });
  }

  renew(id:string,owner:LeaseOwner):boolean {
    using db=this.openWritable();
    return transaction(db,()=>{
      const row=db.prepare('SELECT * FROM leases WHERE id=? AND pid=? AND identity=? AND acquiredAt IS NOT NULL')
        .get(id,owner.pid,owner.identity) as unknown as LeaseRow|undefined;
      if(!row)return false;
      const timing=leaseTiming(row)!,expiry=leaseExpiry(row,timing),now=Date.now();
      if(expiry!==undefined&&expiry<=now)return false;
      const age=timing.maximum-Date.parse(row.acquiredAt!);
      return !!db.prepare('UPDATE leases SET renewBy=? WHERE id=?')
        .run(now+(row.processBound?age:renewalWindow(age)),id).changes;
    });
  }

  heartbeat(lease:MachineLease,report:(message:string)=>void):()=>void {
    const age=Date.parse(lease.renewBy??lease.maxExpiresAt!)-Date.parse(lease.acquiredAt!);
    const window=lease.renewBy?age:renewalWindow(age);
    const timer=setInterval(()=>{
      try{
        if(this.renew(lease.id,lease))return;
        clearInterval(timer);
        report(`Machine lease ${lease.id} expired or was released.`);
      }catch(error){report(`Could not renew machine lease ${lease.id}. ${String(error)}`);}
    },Math.max(1,Math.min(0x7fffffff,Math.floor(window/3)))).unref();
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

  /** Contained tests can run as part of a managed check's existing local reservation. */
  async inherited(id:string,exclusive:boolean,signal:AbortSignal,onBusy:()=>void,managedLocal=false):Promise<MachineLease|undefined> {
    if(!/^[a-zA-Z0-9-]+$/.test(id))return;
    const owner=this.owner();
    if(workerJobMembership(id,owner.pid,owner.identity)!=='owned')return;
    const lease=await waitForAccess(()=>this.readSnapshot().held.find(row=>row.id===id&&(!row.work||managedLocal&&row.work==='local')),signal,onBusy);
    if(!lease)return;
    if(exclusive&&!lease.exclusive)throw Error('This suite needs an exclusive machine lease. Use lease run --kind suite --exclusive from an unleased shell.');
    return lease;
  }
}

/** A contained native wrapper remains the owner even when its Temporal observer restarts. */
export async function holdMachineWork(work:CrucibleWork,jobId:string,report:(message:string)=>void,
  onWait:(message:string)=>void,{table=new MachineLeases(),exclusive=false}:{
    table?:MachineLeases;exclusive?:boolean;
  }={}):Promise<()=>void> {
  const kind=work==='agent'?'agent':'build';
  const lease=await table.acquire({kind,work,jobId,exclusive,processBound:true,waitMs:Infinity,
    onWait:wait=>onWait(leaseWaitMessage(kind,wait))});
  const stopHeartbeat=table.heartbeat(lease,report);
  return ()=>{
    stopHeartbeat();
    try{table.release(lease.id,lease);}
    catch(error){report(`Could not release machine lease ${lease.id}. ${String(error)}`);}
  };
}
