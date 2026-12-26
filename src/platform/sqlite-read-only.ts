import {lstatSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';

/**
 * Every reader waits as long as the store's writers do. After a hard stop the first connection repairs the
 * write-ahead log and holds all others off, readers too (SQLITE_BUSY_RECOVERY, #1230).
 */
export const readTimeout=5_000;

/** Read a live database, or an offline copy without creating sidecars or losing commits still in its WAL. */
export function openReadOnlyDatabase(file:string,copied=false,timeout=readTimeout):DatabaseSync {
  if(!copied)return new DatabaseSync(file,{readOnly:true,timeout});
  const uri=pathToFileURL(file);
  // Immutable mode skips an existing WAL. A copied WAL needs a private, in-memory index instead.
  if(!lstatSync(file+'-wal',{throwIfNoEntry:false})?.size){
    uri.searchParams.set('immutable','1');
    return new DatabaseSync(uri.href,{readOnly:true});
  }
  uri.searchParams.set('vfs',process.platform==='win32'?'win32-none':'unix-none');
  const db=new DatabaseSync(uri.href,{readOnly:true});
  try{
    db.exec('PRAGMA locking_mode=EXCLUSIVE');
    return db;
  }catch(error){db.close();throw error;}
}
