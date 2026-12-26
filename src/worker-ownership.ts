import {mkdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import type {FactoryStore,RunnerOwner,TemporalWorkerBinding} from './store.ts';
import {canonicalPath,samePath} from './platform/path-identity.ts';
import {stateIdentity} from './platform/state-home.ts';
import {activationHeld,} from './platform/activation-marker.ts';
import {factoryTaskQueue} from './runtime/worker-queue.ts';

export const workerInstallation = fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../':'../../',import.meta.url));

export function assertWorkerState(store:FactoryStore,state:string):void {
  if(!samePath(store.filename,join(state,'factory.sqlite')))
    throw Error('The Crucible worker belongs to a different state');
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
  if(owner.state && !samePath(owner.state,state)) throw Error('The Crucible worker belongs to a different state');
  if(!ownsWorker(state,owner)) throw Error('The Crucible worker is owned by another checkout or its state ownership could not be verified');
}

export {activationMarker} from './platform/activation-marker.ts';

export function activationInProgress(root=workerInstallation):boolean {
  return activationHeld(root);
}

/** Separate SQLite lock, so the child can claim the runner and a killed launcher releases the startup gate. */
export function lockWorkerStartup(state:string,wait=true) {
  return lockDatabase(join(state,'worker-startup.sqlite'),wait);
}

/** Activation and a worker's claim-to-ready interval exclude one another across all states of this checkout. */
export async function lockInstallationStartup(root=workerInstallation,wait=true) {
  const directory=join(root,'.factory');
  mkdirSync(directory,{recursive:true});
  if(canonicalPath(directory)!==join(canonicalPath(root),'.factory')) throw Error('Crucible startup gate must be inside this checkout');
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
        if(Date.now()>=deadline) throw Error('Another Crucible worker startup is still in progress');
      }
      await delay(100);
    }
  } catch(error) {database.close();throw error;}
}
