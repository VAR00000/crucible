import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {chmodSync,linkSync,lstatSync,mkdirSync,readdirSync,readFileSync,readlinkSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {userInfo} from 'node:os';
import {basename,dirname,isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {linuxProcessEnded,linuxProcessIdentity,listLinuxProcesses,readLinuxProcess,type LinuxProcess} from './linux-process-identity.ts';

/*
 * The Linux form of the Windows Job Objects and named mutexes in scripts/windows-job.cs.
 *
 * A job is a registry record plus a keeper process. The keeper follows the attached root's process
 * tree, so descendants stay members after they are reparented, and kills every member once the root
 * exits (Windows KILL_ON_JOB_CLOSE). A process that starts and is orphaned between two keeper scans is
 * found by the job names in the environment it started with (markJob); one that clears its environment as
 * well escapes, which a Job Object would not allow. A mutex is a lock file naming its holder's PID and creation
 * identity; a holder that exited leaves an abandoned lock that the next waiter takes over.
 */

export interface ProcessRef {pid:number;identity:string}
interface JobRecord {version:1;name:string;root:ProcessRef;keeper?:ProcessRef;members:ProcessRef[]}

const scanMs=25;
const sleep=(ms:number)=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);

/**
 * Under the per-user data root, because systemd cleans /tmp while a long job still runs, and because TMPDIR and
 * XDG_RUNTIME_DIR differ between a shell, a systemd unit and a Herdr Core terminal. Every process of a user shares
 * one namespace, like Windows Local\ objects. LOCALAPPDATA comes first: a Herdr Core launch restores it, but not
 * XDG_DATA_HOME. The machine id keeps two hosts that share a home over NFS apart: each can only judge its own PIDs.
 * A sibling of the state home, so it never counts as one (src/platform/state-home.ts).
 */
export function defaultLinuxJobDirectory(environment:NodeJS.ProcessEnv=process.env):string {
  const root=[environment.LOCALAPPDATA,environment.XDG_DATA_HOME].find(value=>value&&isAbsolute(value))
    ??join(environment.HOME||userInfo().homedir,'.local','share');
  let machine='';
  try{machine=readFileSync('/etc/machine-id','utf8').trim();}catch{/* A host without one has a single namespace. */}
  return join(root,'crucible-jobs',/^[0-9a-f]{32}$/.test(machine)?machine:'');
}

let otherDirectory:string|undefined;
/** Ask about the jobs of another job folder of this user, such as the one a process of a wake left (#1069). */
export function inJobDirectory<T>(directory:string,ask:()=>T):T {
  const previous=otherDirectory;
  otherDirectory=directory;
  try{return ask();}finally{otherDirectory=previous;}
}

export function linuxJobDirectory():string {
  const directory=otherDirectory??process.env.CRUCIBLE_LINUX_JOB_DIRECTORY??defaultLinuxJobDirectory();
  for(const path of [directory,join(directory,'locks')]){
    mkdirSync(path,{recursive:true,mode:0o700});
    // An override or a shared data root can let another user create the directory first: then its launcher,
    // jobs and locks would not be ours. Accept only a private directory this user owns.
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

const jobsVariable='CRUCIBLE_LINUX_JOBS';
/** Name the job this process is the root of in what it starts from now on, beside the jobs around it (#1069). */
export function markJob(name:string):void {
  process.env[jobsVariable]=[process.env[jobsVariable],kernelName(name)].filter(Boolean).join(',');
}
const namesJob=(pid:number,name:string)=>{
  try{
    const entry=readFileSync(`/proc/${pid}/environ`,'utf8').split('\0').find(entry=>entry.startsWith(jobsVariable+'='));
    return !!entry?.slice(jobsVariable.length+1).split(',').includes(kernelName(name));
  }catch{return false;/* Exited, or another user's. */}
};
/** Herdr Core's server holds every terminal of the owner. One that a job happened to start first gives them all the job's environment. */
function belowHerdrCore(entry:LinuxProcess|undefined,table:Map<number,LinuxProcess>):boolean {
  for(const seen=new Set<number>();entry&&!seen.has(entry.pid);entry=table.get(entry.ppid)){
    seen.add(entry.pid);
    try{if(/^(?:hc|herdr-core)$/.test(basename(readlinkSync(`/proc/${entry.pid}/exe`).replace(/ \(deleted\)$/,''))))return true;}
    catch{/* Another user's. */}
  }
  return false;
}
const escaped=(entry:LinuxProcess|undefined,record:JobRecord,table:Map<number,LinuxProcess>)=>
  !!entry&&!linuxProcessEnded(entry)&&entry.pid!==record.keeper?.pid&&
  BigInt(entry.identity)>=BigInt(record.root.identity)&&namesJob(entry.pid,record.name)&&!belowHerdrCore(entry,table);
/** The live members and those that left the tree between two scans. It reads the environment of every process, so only a job that ends asks for it. */
function everyMember(record:JobRecord,table=listLinuxProcesses()):ProcessRef[] {
  const strays=[...table.values()].filter(entry=>escaped(entry,record,table)).map(({pid,identity})=>({pid,identity}));
  return closure({...record,members:[...record.members,...strays]},table);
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
  const table=listLinuxProcesses();
  if(alive(record.root,table))return closure(record,table);
  const members=everyMember(record,table);
  if(!(record.keeper&&alive(record.keeper,table))){
    // The keeper died with its root: finish its shutdown.
    killAll(members);
    removeJob(name,record);
    return;
  }
  return members;
}

/** The number of live members, or -1 when none is left. The record can outlast them until the keeper's next scan; a Job Object ends with its root. */
export function inspectJob(name:string,terminate:boolean):number {
  const members=jobMembers(name);
  if(!members?.length)return -1;
  if(terminate)killAll(members);
  return terminate?closure(readJob(name)??{version:1,name,root:members[0]!,members}).length:members.length;
}

/**
 * Remove job records and wake bindings whose processes have all ended, such as those of an earlier boot: nothing
 * else cleans this directory. A record with a live keeper, root or member is left alone. No process is signalled.
 * A job can start while this runs, so a record counts as dead only against processes listed after it was read.
 */
export function pruneDeadLinuxRecords():void {
  if(process.platform!=='linux')return;
  const directory=linuxJobDirectory(),table=listLinuxProcesses();
  for(const file of readdirSync(directory)){
    const wake=/^superagent-wake-(\d+)\.json$/.exec(file);
    try{
      if(wake){
        const {identity}=JSON.parse(readFileSync(join(directory,file),'utf8')) as {identity:string};
        if(!alive({pid:Number(wake[1]),identity}))unlinkSync(join(directory,file));
      }else if(file.endsWith('.job')){
        // A record appears whole, so one with no content lost it to a power-off, which ended its processes too.
        if(!readFileSync(join(directory,file),'utf8').replaceAll('\0','')){unlinkSync(join(directory,file));continue;}
        const name=file.slice(0,-'.job'.length),record=readJob(name);
        const dead=(table:Map<number,LinuxProcess>)=>!!record&&!(record.keeper&&alive(record.keeper,table))&&!closure(record,table).length;
        if(record&&dead(table)&&dead(listLinuxProcesses()))removeJob(name,record);
      }
    }catch{/* A damaged record, or one another process is replacing, is left alone. */}
  }
}

export function jobMembership(pid:number,identity:string,name:string):'owned'|'exited'|'absent'|'foreign'|'unowned' {
  const entry=readLinuxProcess(pid);
  if(!entry)return 'absent';
  if(entry.identity!==identity)return 'foreign';
  if(linuxProcessEnded(entry))return 'exited';
  const members=jobMembers(name);
  if(!members)return 'unowned';
  if(members.some(member=>member.pid===pid&&member.identity===identity))return 'owned';
  const record=readJob(name),table=listLinuxProcesses();
  return record&&escaped(table.get(pid),record,table)?'owned':'unowned';
}

const cli=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../linux-job-cli.ts':'../linux-job-cli.js',import.meta.url));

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
    const table=listLinuxProcesses();
    if(!alive(record.root,table)){
      for(let remaining=everyMember(record,table);remaining.length;){
        killAll(remaining);
        sleep(scanMs);
        remaining=everyMember({...record,members:remaining.filter(member=>member.pid!==self.pid)});
      }
      removeJob(name,record);
      return;
    }
    const next=JSON.stringify(closure(record,table).filter(member=>member.pid!==record.root.pid));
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
