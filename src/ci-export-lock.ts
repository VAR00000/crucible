import {createHash} from 'node:crypto';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {checkMachineLeaseAccess} from './machine-lease-access.ts';
import {machineLeasePath} from './machine-leases.ts';

export async function withCiExportLock<T>(repository:string,env:NodeJS.ProcessEnv,signal:AbortSignal,
  operation:()=>Promise<T>,wait=true):Promise<T|undefined>{
  // Keep the database and SQLite's sidecar paths short for the Windows VFS.
  const key=createHash('sha256').update(repository.toLowerCase()).digest('base64url');
  const path=join(dirname(machineLeasePath(env)),`ci-export-${key}.sqlite`);
  signal.throwIfAborted();
  checkMachineLeaseAccess(path,true);
  const database=new DatabaseSync(path,{timeout:0});
  try{
    // The OS releases this write lock on process exit. It has no heartbeat or expiry.
    for(;;){
      signal.throwIfAborted();
      try{database.exec('BEGIN IMMEDIATE');break;}
      catch(error){
        if((error as {errcode?:number}).errcode!==5)throw error;
        if(!wait)return;
        await delay(250,undefined,{signal});
      }
    }
    return await operation();
  }finally{database.close();}
}
