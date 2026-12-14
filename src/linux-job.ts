import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {chmodSync,linkSync,lstatSync,mkdirSync,readdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {linuxProcessEnded,linuxProcessIdentity,listLinuxProcesses,readLinuxProcess,type LinuxProcess} from './linux-process-identity.ts';

/*
 * Linux development stand-ins for the Windows Job Objects and named mutexes in scripts/windows-job.cs.
 *
 * A job is a registry record plus a keeper process. The keeper follows the attached root's process
 * tree, so descendants stay members after they are reparented, and kills every member once the root
 * exits (Windows KILL_ON_JOB_CLOSE). A process that starts and is orphaned between two keeper scans can
 * escape; a Job Object has no such gap. A mutex is a lock file naming its holder's PID and creation
 * identity; a holder that exited leaves an abandoned lock that the next waiter takes over.
 */

export interface ProcessRef {pid:number;identity:string}
interface JobRecord {version:1;name:string;root:ProcessRef;keeper?:ProcessRef;members:ProcessRef[]}

const scanMs=25;
const sleep=(ms:number)=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);

export function linuxJobDirectory():string {
  // Independent of TMPDIR and XDG_RUNTIME_DIR, which differ between a shell, Herdr Core terminals and
  // test runs: every process of a user shares one namespace, like Windows Local\ objects.
  const directory=process.env.CRUCIBLE_LINUX_JOB_DIRECTORY??join('/tmp',`crucible-jobs-${process.getuid!()}`);
  for(const path of [directory,join(directory,'locks')]){
    mkdirSync(path,{recursive:true,mode:0o700});
    // A shared /tmp lets another user create the directory first: then its launcher, jobs and locks
    // would not be ours. Accept only a private directory this user owns.
    const stat=lstatSync(path);
    if(!stat.isDirectory()||stat.uid!==process.getuid!()||(stat.mode&0o077)!==0)
      throw Error(`Linux job directory is not a private directory owned by this user: ${path}`);
  }
  return directory;
}

/** Map a Windows kernel object name to a file name. */
export function kernelName(name:string):string {
  const plain=name.replace(/^(?:Local|Global)\\/,'');
  if(!/^[a-zA-Z0-9._-]+$/.test(plain))throw Error('Invalid kernel object name');
  return plain;
}

const jobPath=(name:string)=>join(linuxJobDirectory(),kernelName(name)+'.job');
const alive=(ref:ProcessRef,table?:Map<number,LinuxProcess>)=>{
  const entry=table?table.get(ref.pid):readLinuxProcess(ref.pid);
  return !linuxProcessEnded(entry)&&entry!.identity===ref.identity;
};

/**
 * Create a file that holds its whole content the moment it appears: a holder killed while writing leaves only
 * an unlinked staging file, never an empty record that blocks the name. Throws EEXIST when the name is taken.
 */
function createComplete(path:string,content:string){
  // The staging name carries its writer, so a sweep can remove one left by a killed writer.
  const staging=`${path}.${process.pid}-${linuxProcessIdentity(process.pid)}-${randomUUID()}.new`;
  writeFileSync(staging,content,{mode:0o600});
  try{linkSync(staging,path);}finally{try{unlinkSync(staging);}catch{/* Already gone. */}}
}

function readJob(name:string):JobRecord|undefined {
  // Records are replaced by rename, so a parse failure is a damaged file, not a write in progress. Retry briefly.
  for(let attempt=0;;attempt++){
    try{return JSON.parse(readFileSync(jobPath(name),'utf8')) as JobRecord;}
    catch(error){
      if((error as NodeJS.ErrnoException).code==='ENOENT')return;
      if(!(error instanceof SyntaxError)||attempt>=40)throw error;
      sleep(scanMs);
    }
  }
}
function writeJob(record:JobRecord){
  const path=jobPath(record.name),staging=`${path}.${randomUUID()}`;
  writeFileSync(staging,JSON.stringify(record),{mode:0o600});
  renameSync(staging,path);
}

/** Live members: recorded processes that kept their identity, plus every live descendant. */
function closure(record:JobRecord,table=listLinuxProcesses()):ProcessRef[] {
  const members=new Map<number,ProcessRef>();
  for(const ref of [record.root,...record.members])if(alive(ref,table))members.set(ref.pid,ref);
  for(let grown=true;grown;){
    grown=false;
    for(const entry of table.values()){
      if(members.has(entry.pid)||linuxProcessEnded(entry)||entry.pid===record.keeper?.pid)continue;
      const parent=members.get(entry.ppid);
      if(parent&&BigInt(entry.identity)>=BigInt(parent.identity)){members.set(entry.pid,{pid:entry.pid,identity:entry.identity});grown=true;}
    }
  }
  return [...members.values()];
}

function killAll(members:ProcessRef[]){
  for(const member of members){
    try{if(alive(member))process.kill(member.pid,'SIGKILL');}
    catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
  }
}

function removeJob(name:string,record:JobRecord){
  const current=readJob(name);
  if(current&&JSON.stringify(current.root)===JSON.stringify(record.root))try{unlinkSync(jobPath(name));}catch{/* Already gone. */}
}

/** Members of a job, or undefined when the job no longer exists. */
export function jobMembers(name:string):ProcessRef[]|undefined {
  const record=readJob(name);
  if(!record)return;
  const table=listLinuxProcesses(),members=closure(record,table);
  if(!alive(record.root,table)&&!(record.keeper&&alive(record.keeper,table))){
    // The keeper died with its root: finish its shutdown.
    killAll(members);
    removeJob(name,record);
    return;
  }
  return members;
}

export function inspectJob(name:string,terminate:boolean):number {
  const members=jobMembers(name);
  if(!members)return -1;
  if(terminate)killAll(members);
  return terminate?closure(readJob(name)??{version:1,name,root:members[0]!,members}).length:members.length;
}

export function jobMembership(pid:number,identity:string,name:string):'owned'|'exited'|'absent'|'foreign'|'unowned' {
  const entry=readLinuxProcess(pid);
  if(!entry)return 'absent';
  if(entry.identity!==identity)return 'foreign';
  if(linuxProcessEnded(entry))return 'exited';
  const members=jobMembers(name);
  if(!members)return 'unowned';
  return members.some(member=>member.pid===pid&&member.identity===identity)?'owned':'unowned';
}

const cli=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'./linux-job-cli.ts':'./linux-job-cli.js',import.meta.url));

/** Create the named job for a live process and start its keeper. */
export function attachJob(pid:number,identity:string,name:string):void {
  if(linuxProcessIdentity(pid)!==identity)throw Error('Worker process identity changed');
  const path=jobPath(name),record:JobRecord={version:1,name:kernelName(name),root:{pid,identity},members:[]};
  for(;;){
    try{
      createComplete(path,JSON.stringify(record));
      break;
    }catch(error){
      if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
      if(jobMembers(name))throw Error('Worker job already exists');
    }
  }
  const keeper=spawn(process.execPath,[cli,'keep-job',record.name],{detached:true,stdio:'ignore',env:process.env});
  keeper.unref();
  const deadline=Date.now()+5000;
  while(!readJob(name)?.keeper){
    if(Date.now()>deadline){
      try{keeper.kill('SIGKILL');}catch{/* Already gone. */}
      removeJob(name,record);
      throw Error('Linux job keeper did not start');
    }
    sleep(10);
  }
}

/** Keeper loop: follow the root's tree, then stop every member when the root exits. */
export function keepJob(name:string):void {
  const identity=linuxProcessIdentity(process.pid)!;
  const self={pid:process.pid,identity};
  const initial=readJob(name);
  if(!initial||initial.keeper)return;
  writeJob({...initial,keeper:self});
  let recorded='';
  for(;;){
    const record=readJob(name);
    if(!record||record.keeper?.pid!==self.pid||record.keeper.identity!==self.identity)return;
    const table=listLinuxProcesses(),members=closure(record,table);
    if(!alive(record.root,table)){
      for(let remaining=members;remaining.length;){
        killAll(remaining);
        sleep(scanMs);
        remaining=closure({...record,members:remaining.filter(member=>member.pid!==self.pid)});
      }
      removeJob(name,record);
      return;
    }
    const next=JSON.stringify(members.filter(member=>member.pid!==record.root.pid));
    if(next!==recorded){writeJob({...record,members:JSON.parse(next)});recorded=next;}
    sleep(scanMs);
  }
}

// ---- Named mutexes ----

const lockPath=(name:string)=>join(linuxJobDirectory(),'locks',kernelName(name)+'.lock');
const selfRef=():ProcessRef=>({pid:process.pid,identity:linuxProcessIdentity(process.pid)!});

function readLock(path:string):string|undefined {
  try{return readFileSync(path,'utf8');}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
}
function lockHolder(content:string):ProcessRef|undefined {
  const match=/^(\d+) (\d+)$/.exec(content);
  return match?{pid:Number(match[1]),identity:match[2]!}:undefined;
}

/** Take the named lock for this process if it is free or abandoned. */
export function tryLock(name:string,owner=selfRef()):boolean {
  const path=lockPath(name),content=`${owner.pid} ${owner.identity}`;
  for(;;){
    try{
      createComplete(path,content);
      return true;
    }catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    const current=readLock(path);
    if(current===undefined)continue;
    if(current===content)return true;
    const holder=lockHolder(current);
    if(holder&&alive(holder))return false;
    // Abandoned (or an empty file from an older version): remove it, one waiter at a time.
    // While another waiter takes it over, report busy so callers keep polling their other locks and owners.
    if(!removeAbandoned(path,current,owner))return false;
  }
}

/**
 * Takeovers are serialized by a takeover file naming its holder, and the abandoned file is removed only while it
 * still holds the content that was found abandoned. A live holder's file can therefore never be removed, and at
 * most one waiter creates the next one. A takeover file whose holder died is removed by the next waiter; no clock
 * is involved, so a stepped clock cannot expire a live takeover. Returns false while another waiter takes over.
 */
function removeAbandoned(path:string,abandoned:string,owner:ProcessRef):boolean{
  const takeover=`${path}.takeover`,mine=`${owner.pid} ${owner.identity}`;
  try{createComplete(takeover,mine);}
  catch(error){
    if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
    const current=readLock(takeover);
    const holder=current&&lockHolder(current);
    if(current!==undefined&&!(holder&&alive(holder))){
      // A waiter died mid-takeover: clear its marker if it is still the one we read.
      if(readLock(takeover)===current)try{unlinkSync(takeover);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      sweepStaging(path);
      return true;
    }
    return current===undefined;
  }
  try{if(readLock(path)===abandoned)unlinkSync(path);}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  finally{if(readLock(takeover)===mine)try{unlinkSync(takeover);}catch{/* Already gone. */}}
  return true;
}

/** Remove staging files of this name whose writer has exited. */
function sweepStaging(path:string){
  const directory=dirname(path),prefix=basename(path)+'.';
  for(const name of readdirSync(directory)){
    const match=new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}(\\d+)-(\\d+)-[0-9a-f-]{36}\\.new$`).exec(name);
    if(match&&!alive({pid:Number(match[1]),identity:match[2]!}))try{unlinkSync(join(directory,name));}catch{/* Already gone. */}
  }
}

export function unlock(name:string,owner=selfRef()):void {
  const path=lockPath(name);
  if(readLock(path)===`${owner.pid} ${owner.identity}`)unlinkSync(path);
}

export function lockHeld(name:string):boolean {
  const current=readLock(lockPath(name));
  const holder=current&&lockHolder(current);
  return !!holder&&alive(holder);
}

export function processExited(ref:ProcessRef):boolean {return !alive(ref);}

/** Wait for any lock, or -1 once the watched process exits first. */
export function lockAnyUntilExit(owner:ProcessRef|undefined,names:string[]):number {
  for(;;){
    for(const [index,name] of names.entries())if(tryLock(name))return index;
    if(owner&&!alive(owner))return -1;
    sleep(scanMs);
  }
}

export function waitForExit(ref:ProcessRef,timeoutMs=Infinity):boolean {
  const deadline=Date.now()+timeoutMs;
  while(alive(ref)){if(Date.now()>=deadline)return false;sleep(scanMs);}
  return true;
}

/** A launcher that runs the Linux helper CLI with this Node, for call sites that spawn the native helper. */
export function linuxJobExecutable():string {
  const content=`#!/bin/sh\nexec '${process.execPath.replaceAll("'","'\\''")}' --no-warnings '${cli.replaceAll("'","'\\''")}' "$@"\n`;
  const path=join(linuxJobDirectory(),`linux-job-${createHash('sha256').update(content).digest('hex').slice(0,16)}`);
  if(readLock(path)!==content){
    const staging=`${path}.${randomUUID()}`;
    writeFileSync(staging,content,{mode:0o700});
    chmodSync(staging,0o700);
    renameSync(staging,path);
  }
  return path;
}
