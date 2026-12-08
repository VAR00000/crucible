import {createHash,randomUUID} from 'node:crypto';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {checkMachineLeaseAccess} from './machine-lease-access.ts';
import {machineLeasePath} from './machine-leases.ts';
import {processIdentity} from './process-identity.ts';

interface ExportAttempt {attempt:string;ticket:string;lifetimeMs:number}
interface ExportHolder {
  attempt:string;ticket:string;pid:number;process_identity:string;started:number;expires:number;
  monotonic_started:number|null;token:string;
}
export interface ExportLock {assertHeld:()=>ExportHolder;finishAttempt:()=>void}

const active=new Set<string>();
const busy=(error:unknown)=>(((error as {errcode?:number}).errcode??0)&255)===5;
// On Windows libuv uses the machine-wide performance counter, so workers share the same origin.
const monotonicMs=()=>Number(process.hrtime.bigint()/1_000_000n);
// Rows from older workers have no monotonic start. Their process identity still fences recovery.
const expired=(holder:ExportHolder)=>holder.monotonic_started!==null&&
  monotonicMs()-holder.monotonic_started>=holder.expires-holder.started;

export function ciExportLockWait(holder:ExportHolder):string{
  return `waiting for the export lock (held by ${holder.ticket}, since ${new Date(holder.started).toISOString()})`;
}

export async function withCiExportLock<T>(repository:string,env:NodeJS.ProcessEnv,signal:AbortSignal,
  operation:(lock:ExportLock)=>Promise<T>,wait=true,onWait?:(holder:ExportHolder)=>void,attempt?:ExportAttempt):Promise<T|undefined>{
  const deadline=attempt&&monotonicMs()+attempt.lifetimeMs;
  // Keep the database and SQLite's sidecar paths short for the Windows VFS.
  const key=createHash('sha256').update(repository.toLowerCase()).digest('base64url');
  const path=join(dirname(machineLeasePath(env)),`ci-export-${key}.sqlite`);
  signal.throwIfAborted();
  checkMachineLeaseAccess(path,true);
  const processId=processIdentity(process.pid);
  if(!processId)throw Error('Could not identify the CI export worker.');
  const token=randomUUID();
  const database=new DatabaseSync(path,{timeout:1000});
  let initialized=false;
  try{
    for(;;){
      signal.throwIfAborted();
      let holder:ExportHolder|undefined;
      try{
        database.exec('BEGIN IMMEDIATE');
        try{
          if(!initialized){
            database.exec(`CREATE TABLE IF NOT EXISTS ci_export_holder (
              id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL, attempt TEXT NOT NULL, ticket TEXT NOT NULL,
              pid INTEGER NOT NULL, process_identity TEXT NOT NULL, started INTEGER NOT NULL, expires INTEGER NOT NULL,
              monotonic_started INTEGER
            )`);
            if(!database.prepare('PRAGMA table_info(ci_export_holder)').all().some(column=>column.name==='monotonic_started'))
              database.exec('ALTER TABLE ci_export_holder ADD COLUMN monotonic_started INTEGER');
          }
          holder=database.prepare('SELECT * FROM ci_export_holder WHERE id=1').get() as ExportHolder|undefined;
          if(holder&&(expired(holder)||
            (holder.pid===process.pid?processId!==holder.process_identity||!active.has(holder.token):
              processIdentity(holder.pid)!==holder.process_identity)))holder=undefined;
          if(!holder){
            const started=Date.now(), monotonicStarted=monotonicMs();
            const lifetime=deadline===undefined?330_000:Math.max(0,deadline-monotonicStarted);
            database.prepare(`INSERT OR REPLACE INTO ci_export_holder
              (id,token,attempt,ticket,pid,process_identity,started,expires,monotonic_started) VALUES (1,?,?,?,?,?,?,?,?)`)
              .run(token,attempt?.attempt??token,attempt?.ticket??'CI branch cleanup',process.pid,processId,
                started,started+lifetime,monotonicStarted);
          }
          database.exec('COMMIT');
          initialized=true;
        }catch(error){database.exec('ROLLBACK');throw error;}
        if(!holder)break;
        onWait?.(holder);
      }catch(error){if(!busy(error))throw error;}
      if(!wait)return;
      await delay(250,undefined,{signal});
    }
    active.add(token);
    try{
      signal.throwIfAborted();
      const current=database.prepare('SELECT * FROM ci_export_holder WHERE token=?');
      const assertHeld=()=>{
        const holder=current.get(token) as ExportHolder|undefined;
        if(!holder||expired(holder))throw Error('The CI export lock expired or changed hands.');
        return holder;
      };
      return await operation({assertHeld,finishAttempt:()=>{
        assertHeld();
        database.prepare("UPDATE ci_export_holder SET attempt=token WHERE token=?").run(token);
      }});
    }finally{
      active.delete(token);
      // A predecessor may finish after a successor reclaims its row.
      database.prepare('DELETE FROM ci_export_holder WHERE token=?').run(token);
    }
  }finally{database.close();}
}
