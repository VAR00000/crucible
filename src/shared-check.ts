import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { StringDecoder } from 'node:string_decoder';
import { processIdentity } from './process-identity.ts';
import { inspectWorkerJob } from './windows-job.ts';

export interface SharedCheckOwner {pid:number;identity:string;job?:string}
export interface CheckContention {peers?:SharedCheckOwner[];suggestExclusive?:true}

export function sharedCheckActive(owner:SharedCheckOwner):boolean{
  return processIdentity(owner.pid)===owner.identity||!!owner.job&&inspectWorkerJob(owner.job)>0;
}

const maxDiagnosticLength=4096;
const errorPrefix=/^(?:(?:error|fatal|oserror|socketexception|ioexception)(?: [\w.-]+)?:\s*|npm (?:error|ERR!)\s+)/i;
const resourceError=/\b(?:only one usage of each socket address|(?:address|port|endpoint) (?:is )?(?:already )?in use|(?:could not|cannot|failed to|unable to) bind|bind(?:ing)? (?:failed|error)|(?:resource )?(?:lock|mutex) (?:is )?(?:already )?(?:held|busy)|(?:database|file) is locked)\b/i;
const addressCode=/\b(?:wsa)?eaddrinuse\b/i;
const addressDiagnostic=/^(?:(?:listen|bind) )?(?:wsa)?eaddrinuse(?:\s*:|$)/i;

function busyCheckLine(line:string):boolean{
  if(line.length>maxDiagnosticLength)return false;
  const message=line.trim();
  if(errorPrefix.test(message))return addressCode.test(message)||resourceError.test(message);
  return addressDiagnostic.test(message)||resourceError.exec(message)?.index===0;
}

export function busyCheckOutput(output:string):boolean{
  return output.split('\n').some(busyCheckLine);
}

export function retainedBusyCheckOutput(directory:string):boolean{
  const buffer=Buffer.alloc(64*1024);
  return ['stderr.log','stdout.log'].some(name=>{
    const path=join(directory,name);
    if(!existsSync(path))return false;
    const file=openSync(path,'r'),decoder=new StringDecoder('utf8');
    let tail='';
    try{
      const size=fstatSync(file).size;
      for(let offset=0;offset<size;){
        const length=readSync(file,buffer,0,Math.min(buffer.length,size-offset),offset);
        if(!length)break;
        offset+=length;
        const lines=(tail+decoder.write(buffer.subarray(0,length))).split('\n');
        tail=lines.pop()!.slice(0,maxDiagnosticLength+1);
        if(lines.some(busyCheckLine))return true;
      }
      return busyCheckLine(tail+decoder.end());
    }finally{closeSync(file);}
  });
}

/** Record edges in both directions so the first process to exit leaves its overlap observable by the second. */
export function observeSharedCheck(key:string,owner:SharedCheckOwner){
  if(!/^[a-f0-9]{64}$/.test(key))throw Error('Invalid shared check key');
  const directory=join(tmpdir(),'herdr-factory-checks');
  mkdirSync(directory,{recursive:true});
  const path=join(directory,'overlap.sqlite'),token=randomUUID();
  const transact=<T>(fn:(database:DatabaseSync)=>T):T=>{
    const database=new DatabaseSync(path);
    try{
      database.exec(`PRAGMA busy_timeout=10000;
        CREATE TABLE IF NOT EXISTS active_check (key TEXT, token TEXT PRIMARY KEY, owner TEXT, peers TEXT);
        CREATE INDEX IF NOT EXISTS active_check_key ON active_check(key);
        CREATE TABLE IF NOT EXISTS check_suggestion (key TEXT PRIMARY KEY);`);
      database.exec('BEGIN IMMEDIATE');
      const result=fn(database);
      database.exec('COMMIT');
      return result;
    }finally{database.close();}
  };
  transact(database=>{
    const peers:SharedCheckOwner[]=[];
    for(const row of database.prepare('SELECT token,owner,peers FROM active_check WHERE key=?').all(key)){
      const other=JSON.parse(String(row.owner)) as SharedCheckOwner;
      if(!sharedCheckActive(other)){
        database.prepare('DELETE FROM active_check WHERE token=?').run(row.token!);
        continue;
      }
      peers.push(other);
      const overlapping=JSON.parse(String(row.peers)) as SharedCheckOwner[];
      database.prepare('UPDATE active_check SET peers=? WHERE token=?').run(JSON.stringify([...overlapping,owner]),row.token!);
    }
    database.prepare('INSERT INTO active_check VALUES (?,?,?,?)').run(key,token,JSON.stringify(owner),JSON.stringify(peers));
  });
  return (suggest:boolean):CheckContention|undefined=>transact(database=>{
    const row=database.prepare('SELECT peers FROM active_check WHERE token=?').get(token);
    if(!row)return;
    database.prepare('DELETE FROM active_check WHERE token=?').run(token);
    const peers=JSON.parse(String(row.peers)) as SharedCheckOwner[];
    if(!peers.length)return;
    const suggested=suggest&&database.prepare('INSERT OR IGNORE INTO check_suggestion VALUES (?)').run(key).changes>0;
    return {peers,...(suggested?{suggestExclusive:true as const}:{})};
  });
}
