import {createHash} from 'node:crypto';
import {existsSync,mkdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {isLocked,retryLocked} from './repository-lock.ts';

/**
 * Runs the action while no other process or call holds the same lock file. The lock is a transaction on an empty SQLite file, so it ends with
 * its process, also after a crash. The file stays. Throws SQLite's busy error when the lock is still taken after `waitMs`.
 */
export async function withFileLock<T>(file:string,action:()=>Promise<T>,waitMs=60_000):Promise<T>{
  mkdirSync(dirname(file),{recursive:true});
  // The holder can be a call in this same process, so waiting must leave it the event loop.
  const database=new DatabaseSync(file,{timeout:0});
  try{
    await retryLocked(()=>database.exec('BEGIN IMMEDIATE'),undefined,waitMs);
    return await action();
  }finally{if(database.isTransaction)database.exec('ROLLBACK');database.close();}
}

/** The same for a short action that waits for nothing, such as changing one record in a shared file. */
export function withFileLockSync<T>(file:string,action:()=>T,waitMs=10_000):T{
  mkdirSync(dirname(file),{recursive:true});
  const database=new DatabaseSync(file,{timeout:waitMs});
  try{database.exec('BEGIN IMMEDIATE');return action();}
  finally{if(database.isTransaction)database.exec('ROLLBACK');database.close();}
}

/** Whether another process or call holds this lock file now. */
export function fileLocked(file:string):boolean{
  if(!existsSync(file))return false;
  const database=new DatabaseSync(file,{timeout:0});
  try{database.exec('BEGIN IMMEDIATE');return false;}
  catch(error){if(isLocked(error))return true;throw error;}
  finally{if(database.isTransaction)database.exec('ROLLBACK');database.close();}
}

/** Held from the first look at a project until its records are gone, so that no new work is accepted for it meanwhile. */
export const projectRemovalLock=(state:string,project:string)=>
  join(state,'locks','removal-'+createHash('sha256').update(project).digest('hex').slice(0,32));
