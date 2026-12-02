import {lstatSync,mkdirSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import type {FactoryStore,RunnerOwner,TemporalWorkerBinding} from './store.ts';
import {canonicalPath,samePath} from './path-identity.ts';
import {stateIdentity} from './state-home.ts';
import {processIdentity} from './process-identity.ts';
import {factoryTaskQueue} from './worker-queue.ts';

export const workerInstallation = fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../':'../../',import.meta.url));

export function assertWorkerState(store:FactoryStore,state:string):void {
  if(!samePath(store.filename,join(state,'factory.sqlite')))
    throw Error('The Factory worker belongs to a different state');
}

export function ownsWorker(state:string,owner:RunnerOwner|undefined,root=workerInstallation):owner is RunnerOwner&{temporal:TemporalWorkerBinding} {
  return !!owner?.temporal && !!owner.installation && samePath(owner.installation,root) &&
    (owner.state ? samePath(owner.state,state) : ownsLegacyState(state,owner.temporal.taskQueue));
}

function ownsLegacyState(state:string,queue:string):boolean {
  const file=join(state,'factory.sqlite');
  if(queue===factoryTaskQueue(canonicalPath(file))) return true;
  // Only accept a migrated queue if its old path still names this database, even if a copy carries the migration marker.
  const legacy=join(stateIdentity(state),'factory.sqlite');
  const identity=process.platform==='win32'?legacy.toLowerCase():legacy;
  if(queue!==factoryTaskQueue(identity)) return false;
  const original=statSync(legacy,{bigint:true,throwIfNoEntry:false});
  const selected=statSync(file,{bigint:true,throwIfNoEntry:false});
  return !!original?.ino && original.ino===selected?.ino && original.dev===selected.dev;
}

export function assertWorkerOwner(state:string,owner:RunnerOwner):void {
  if(owner.state && !samePath(owner.state,state)) throw Error('The Factory worker belongs to a different state');
  if(!ownsWorker(state,owner)) throw Error('The Factory worker is owned by another checkout or its state ownership could not be verified');
}

export const activationMarker = (root:string) => join(root,'.factory','activate.lock');

export function activationInProgress(root=workerInstallation):boolean {
  const path=activationMarker(root);
  const entry=lstatSync(path,{throwIfNoEntry:false});
  if(!entry) return false;
  // The old activator owns a directory marker. Unrecognized markers also belong to someone else.
  if(!entry.isFile()||entry.size>1024) return true;
  let marker:{pid?:number;identity?:string}|null;
  try {marker=JSON.parse(readFileSync(path,'utf8'));}
  catch(error) {
    return (error as NodeJS.ErrnoException).code!=='ENOENT';
  }
  const pid=marker?.pid, identity=marker?.identity;
  if(typeof pid!=='number'||!Number.isSafeInteger(pid)||pid<=0||typeof identity!=='string'||!/^\d+$/.test(identity)) return true;
  return processIdentity(pid)===identity;
}

/** Separate SQLite lock, so the child can claim the runner and a killed launcher releases the startup gate. */
export function lockWorkerStartup(state:string,wait=true) {
  return lockDatabase(join(state,'worker-startup.sqlite'),wait);
}

/** Activation and a worker's claim-to-ready interval exclude one another across all states of this checkout. */
export async function lockInstallationStartup(root=workerInstallation,wait=true) {
  const directory=join(root,'.factory');
  mkdirSync(directory,{recursive:true});
  if(canonicalPath(directory)!==join(canonicalPath(root),'.factory')) throw Error('Factory startup gate must be inside this checkout');
  return lockDatabase(join(directory,'worker-activation.sqlite'),wait);
}

async function lockDatabase(file:string,wait:boolean):Promise<DatabaseSync|undefined> {
  const database = new DatabaseSync(file);
  const deadline=Date.now()+60_000;
  try {
    while(true) {
      try {database.exec('BEGIN IMMEDIATE');return database;}
      catch(error) {
        if((error as {errcode?:number}).errcode!==5) throw error;
        if(!wait) {database.close();return;}
        if(Date.now()>=deadline) throw Error('Another Factory worker startup is still in progress');
      }
      await delay(100);
    }
  } catch(error) {database.close();throw error;}
}
