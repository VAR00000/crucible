import {lstatSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';

/** Read an offline copy without creating sidecars or losing commits still in its WAL. */
export function openReadOnlyDatabase(file:string,copied=false,timeout=0):DatabaseSync {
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
