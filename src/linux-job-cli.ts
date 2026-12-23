import {checkRecordDirectory} from './checks/check-records.ts';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {closeSync,existsSync,lstatSync,readlinkSync,mkdirSync,openSync,readFileSync,readdirSync,renameSync,rmdirSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {hostname} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {attachJob,inspectJob,jobMembers,jobMembership,keepJob,kernelName,linuxJobDirectory,lockAnyUntilExit,
  processExited,unlock,waitForExit,type ProcessRef} from './platform/linux-job.ts';
import {linuxProcessEnded,linuxProcessStartedAt,linuxProcessIdentity,listLinuxProcesses,readLinuxProcess} from './platform/linux-process-identity.ts';

/*
 * The Linux implementation of the scripts/windows-job.cs command surface. Short commands run
 * in-process through linuxJobCommand; commands that hold a lock or watch a process run as this CLI.
 */

// Test fixtures give a runtime private slot names, as they rename the Windows helper's mutexes.
const scopeFile=fileURLToPath(new URL('../.verification-scope',import.meta.url));
const verificationScope=process.env.CRUCIBLE_VERIFICATION_SCOPE??(existsSync(scopeFile)?readFileSync(scopeFile,'utf8').trim():'');
const scoped=(name:string)=>verificationScope?`${name}-${verificationScope}`:name;
const verificationJob=scoped('herdr-factory-verification-v1'),verificationGate=scoped('herdr-factory-verification-gate-v1');
const bridgedJob=scoped('herdr-factory-bridged-verification-v1'),bridgedGate=scoped('herdr-factory-bridged-verification-gate-v1');
const exclusiveGate='herdr-factory-exclusive-check-v1-';
const maxLongSlots=16;
const sleep=(ms:number)=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
const ref=(pid:string|number,identity:string):ProcessRef=>{
  const value=Number(pid);
  if(!Number.isSafeInteger(value)||value<=0||!/^\d+$/.test(identity))throw Error('Invalid process identity');
  return {pid:value,identity};
};
const invocationJob=(id:string)=>{
  if(!/^[a-zA-Z0-9-]+$/.test(id))throw Error('Invalid invocation job identity');
  return 'herdr-factory-'+id;
};
const same=(process:ProcessRef)=>linuxProcessIdentity(process.pid)===process.identity;

function stopOwned(pid:number,identity:string):'absent'|'foreign'|'stopped' {
  const entry=readLinuxProcess(pid);
  if(!entry)return 'absent';
  if(entry.identity!==identity)return 'foreign';
  if(linuxProcessEnded(entry))return 'stopped';
  try{process.kill(pid,'SIGKILL');}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
  if(waitForExit({pid,identity},5000))return 'stopped';
  throw Error('The recorded process did not stop');
}

function scope():string {
  let machine='';
  for(const path of ['/etc/machine-id','/var/lib/dbus/machine-id'])try{machine=readFileSync(path,'utf8').trim();break;}catch{/* Next source. */}
  return createHash('sha256').update(`${machine||hostname()}|${process.getuid!()}`).digest('hex');
}

const readArgs=(pid:number)=>{
  try{return readFileSync(`/proc/${pid}/cmdline`,'utf8').split('\0').slice(0,-1);}catch{return;}
};
const readEnvironment=(pid:number)=>{
  try{
    const entries=readFileSync(`/proc/${pid}/environ`,'utf8').split('\0');
    return new Map(entries.filter(Boolean).map(entry=>{const at=entry.indexOf('=');return [entry.slice(0,at),entry.slice(at+1)] as const;}));
  }catch{return;}
};
/** The executable's file name, like a Windows image name. Node renames its main thread, so comm is not used. */
const imageName=(pid:number)=>{
  try{return basename(readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/,''));}catch{return;}
};
// The Temporal test fixture keeps its Windows file name (temporal.exe) on Linux.
const serviceName=(image:string|undefined)=>{
  const name=image?.replace(/\.exe$/,'');
  return name==='node'||name==='temporal'||name==='hc'?name:undefined;
};

function testServices(temporary:string,owner:string,since:string){
  const matches=[];
  for(const entry of listLinuxProcesses().values()){
    const name=serviceName(imageName(entry.pid));
    if(!name||linuxProcessEnded(entry)||BigInt(entry.identity)<BigInt(since))continue;
    const env=readEnvironment(entry.pid);
    if(!env||(env.get('TEMP')??env.get('TMPDIR'))!==temporary||env.get('HERDR_FACTORY_CHECK_OWNER')!==owner)continue;
    const argv=name==='hc'?undefined:readArgs(entry.pid)?.slice(1);
    if(name==='node'&&argv&&!argv.some(arg=>/(^|\/)src\/dashboard\.(ts|js)$/i.test(arg)))continue;
    if(name==='temporal'&&argv&&(argv[0]!=='server'||argv[1]!=='start-dev'))continue;
    matches.push({pid:entry.pid,identity:entry.identity,name,...(name==='hc'?{session:env.get('HC_SESSION')}:{args:argv})});
  }
  return matches;
}

function testJob(id:string,anchor:ProcessRef,expected?:Map<number,string>,owner?:ProcessRef){
  if(!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(id))throw Error('Incomplete test job binding');
  const members=jobMembers(invocationJob(id))??[];
  if(!members.length)return [];
  const pids=new Set(members.map(member=>member.pid));
  if(!pids.has(anchor.pid)||expected&&(expected.size!==pids.size||[...expected.keys()].some(pid=>!pids.has(pid))))
    throw Error('Recorded test job membership changed');
  const records=[];
  for(const member of members){
    if(member.pid===anchor.pid&&member.identity!==anchor.identity||expected&&expected.get(member.pid)!==member.identity)
      throw Error(`Test job member PID ${member.pid}: Recorded test job member creation time changed`);
    if(!expected){
      const name=(imageName(member.pid)??'').replace(/\.exe$/,'');
      const argv=name==='node'||name==='temporal'?readArgs(member.pid)?.slice(1):undefined;
      if((name==='node'||name==='temporal')&&!argv)throw Error(`Test job member PID ${member.pid}: Test job member command line is unreadable`);
      records.push({pid:member.pid,identity:member.identity,name,...(argv?{args:argv}:{})});
    }
  }
  if(expected){
    if(owner&&same(owner))throw Error('Test job owner is still alive');
    for(const member of members)if(member.pid!==anchor.pid)stopOwned(member.pid,member.identity);
    const joined=(jobMembers(invocationJob(id))??[]).filter(member=>member.pid!==anchor.pid&&!expected.has(member.pid));
    if(joined.length)throw Error('An unverified process joined the test job');
    stopOwned(anchor.pid,anchor.identity);
  }
  return records;
}

/** True when `target` descends from `ancestor` through live parents that are each older than their child. */
function hasLiveAncestor(target:ProcessRef,ancestor:ProcessRef){
  const table=listLinuxProcesses(),seen=new Set<number>();
  let child=table.get(target.pid);
  if(!child||child.identity!==target.identity)return false;
  while(child.pid!==ancestor.pid){
    if(seen.has(child.pid))return false;
    seen.add(child.pid);
    const parent=table.get(child.ppid);
    if(!parent||linuxProcessEnded(parent)||BigInt(parent.identity)>BigInt(child.identity))return false;
    child=parent;
  }
  return child.identity===ancestor.identity;
}

function leaseCaller(command:number,caller:number,target:number):string {
  const entry=readLinuxProcess(command),parent=readLinuxProcess(caller);
  if(!entry||!parent||entry.ppid!==caller||linuxProcessEnded(parent)||BigInt(parent.identity)>BigInt(entry.identity))return 'unrelated';
  const goal=target===0?caller:target,identity=linuxProcessIdentity(goal);
  if(!identity||!hasLiveAncestor({pid:goal,identity},{pid:caller,identity:parent.identity}))return 'unrelated';
  return `${goal} ${identity}`;
}

function leaseAncestry(requester:ProcessRef,owner:ProcessRef):string {
  const table=listLinuxProcesses(),seen=new Set<number>();
  let entry=table.get(requester.pid);
  if(!entry||entry.identity!==requester.identity)return 'unverified';
  for(;;){
    if(entry.pid===owner.pid&&entry.identity===owner.identity)return 'inside';
    if(BigInt(entry.identity)<BigInt(owner.identity))return 'unrelated';
    if(seen.has(entry.pid))return 'unverified';
    seen.add(entry.pid);
    if(entry.ppid===0)return 'unrelated';
    const parent=table.get(entry.ppid);
    if(!parent||BigInt(parent.identity)>BigInt(entry.identity))return 'unverified';
    entry=parent;
  }
}

/** The npm package each chat CLI's Node or Bun launcher runs. */
const chatPackages=/\/(?:@anthropic-ai\/claude-code|@openai\/codex|@github\/copilot)\//;

/**
 * A chat CLI the owner can connect: the native claude, codex or copilot binary (or Claude's versions/<version> build), or Node
 * or Bun running one of their npm packages (#772, #779).
 */
function isChatCli(pid:number):boolean {
  let path='',comm='';
  try{path=readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/,'');}catch{/* Unreadable images are not chat CLIs. */}
  try{comm=readFileSync(`/proc/${pid}/comm`,'utf8').trim();}catch{/* Exited. */}
  const image=basename(path),names=/^(?:claude|codex|copilot)$/;
  if(names.test(image)||names.test(comm)||/\/claude\/versions\/[^/]+$/.test(path))return true;
  const argv=readArgs(pid);
  if(!argv?.length)return false;
  if(names.test(basename(argv[0]!)))return true;
  return /^(?:node|bun)$/.test(image)&&argv.slice(1).some(arg=>chatPackages.test(arg));
}

/** Live chat CLI processes (Claude Code, Codex, Copilot CLI) above pid, nearest first, as "pid identity" pairs joined by commas, or "none". */
function chatCliAncestors(pid:number):string {
  const table=listLinuxProcesses(),seen=new Set<number>(),found:string[]=[];
  let child=table.get(pid);
  if(!child||linuxProcessEnded(child))throw Error('The process is not running');
  while(child.ppid>0&&!seen.has(child.pid)){
    seen.add(child.pid);
    const parent=table.get(child.ppid);
    if(!parent||linuxProcessEnded(parent)||BigInt(parent.identity)>BigInt(child.identity))break;
    if(isChatCli(parent.pid))found.push(`${parent.pid} ${parent.identity}`);
    child=parent;
  }
  return found.join(',')||'none';
}

/** The words a chat CLI process was started with, as a JSON list (#1063). */
function chatCommandLine(chat:ProcessRef):string {
  const words=same(chat)&&readArgs(chat.pid);
  if(!words)throw Error('The chat CLI process is not running');
  return JSON.stringify(words);
}

const wakePath=(pid:number)=>join(linuxJobDirectory(),`superagent-wake-${pid}.json`);
function bindWake(id:string,root:ProcessRef){
  if(!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(id))throw Error('Invalid superagent wake run');
  if(!same(root)||jobMembership(root.pid,root.identity,invocationJob(id))!=='owned')throw Error('The superagent wake root changed');
  writeFileSync(wakePath(root.pid),JSON.stringify({identity:root.identity,run:id}),{mode:0o600});
}
/** A live parent chain from pid up to root. */
function descendsFrom(pid:number,root:number){
  const table=listLinuxProcesses();
  for(let entry=table.get(pid);entry;entry=table.get(entry.ppid)){
    if(entry.pid===root)return true;
    const parent=table.get(entry.ppid);
    if(!parent||BigInt(parent.identity)>BigInt(entry.identity))return false;
  }
  return false;
}

const environmentOf=(pid:number)=>{
  try{return readFileSync(`/proc/${pid}/environ`,'utf8').split('\0');}catch{return [];/* Exited, or another user's. */}
};
/**
 * Whether pid runs below a live wake wrapper through a process that carries the wake's own variable. The records are
 * found through environment variables that a wake can change for its children; the environment its CLI started with
 * it cannot change. The wrapper must be alive, so nothing that outlives a wake stays restricted.
 */
function belowWakeWrapper(pid:number):boolean {
  const table=listLinuxProcesses();
  let waked=false;
  for(let entry=table.get(pid);entry&&!linuxProcessEnded(entry);){
    if(waked&&readArgs(entry.pid)?.some(arg=>/\/watch-command\.[jt]s$/.test(arg)))return true;
    waked||=environmentOf(entry.pid).includes('CRUCIBLE_SUPERAGENT_WAKE=1');
    const parent=table.get(entry.ppid);
    if(!parent||BigInt(parent.identity)>BigInt(entry.identity))return false;
    entry=parent;
  }
  return false;
}

function wakeMembership(pid:number):string {
  const identity=linuxProcessIdentity(pid);
  if(!identity)throw Error('Process is unavailable');
  let marked=belowWakeWrapper(pid);
  for(const name of readdirSync(linuxJobDirectory())){
    const match=/^superagent-wake-(\d+)\.json$/.exec(name);
    if(!match)continue;
    const file=join(linuxJobDirectory(),name),rootPid=Number(match[1]),live=linuxProcessIdentity(rootPid);
    let binding:{identity:string;run:string}|undefined;
    try{binding=JSON.parse(readFileSync(file,'utf8')) as {identity:string;run:string};}catch{/* A damaged marker. */}
    try{
      if(live&&binding?.identity===live){
        if(jobMembership(pid,identity,invocationJob(binding.run))==='owned')return 'yes';
        continue;
      }
      // Stale: the root exited, or its PID now names a process that started after the marker was written. Only for a
      // marker that does not name the live process, because a clock step moves these two times apart.
      if(!live||linuxProcessStartedAt(live)>statSync(file).mtimeMs+1000){unlinkSync(file);continue;}
    }catch{/* Fall through: treated as damaged. */}
    // As on Windows, a damaged marker can only restrict a process with a live chain to its wake root.
    if(live&&descendsFrom(pid,rootPid))marked=true;
  }
  return marked?'marked':'no';
}

// ---- Verification slots ----

const slotName=(name:string,short:boolean,slot=0)=>short?name+'-short':slot===0?name:`${name}-${slot}`;
const longSlots=()=>{
  const value=process.env.HERDR_FACTORY_VERIFICATION_SLOTS;
  return value&&/^(?:[1-9]|1[0-6])$/.test(value)?Number(value):1;
};
function ownedSlot(owner:ProcessRef,name:string,short:boolean){
  for(let slot=0;slot<(short?1:maxLongSlots);slot++)
    if(jobMembership(owner.pid,owner.identity,slotName(name,short,slot))==='owned')return slot;
  return -1;
}
const ownsSlot=(owner:ProcessRef,short:boolean)=>ownedSlot(owner,verificationJob,short)>=0||ownedSlot(owner,bridgedJob,short)>=0;
const slotMembers=(name:string)=>(jobMembers(name)??[]).map(member=>member.pid);

function slotHolders(args:string[]):string {
  const process_=ref(args[1]!,args[2]!),short=args[3]==='true',holders=new Set<number>();
  if(!same(process_)||ownsSlot(process_,true)||ownsSlot(process_,false))return '';
  const result=()=>same(process_)&&!holders.has(process_.pid)?[...holders].sort((a,b)=>a-b).join('\n'):'';
  if(args.length===7){
    const id=args[4]!,owner=ref(args[5]!,args[6]!);
    if(jobMembership(owner.pid,owner.identity,invocationJob(id))!=='owned')return '';
    let slot=ownedSlot(owner,verificationJob,false);
    const ownerShort=slot<0;
    if(ownerShort)slot=ownedSlot(owner,verificationJob,true);
    if(slot>=0){
      if(!ownerShort||short)for(const pid of slotMembers(slotName(bridgedJob,ownerShort,slot)))holders.add(pid);
      return result();
    }
    if(ownsSlot(owner,false)||ownsSlot(owner,true))return '';
  }
  for(let slot=0;slot<(short?1:longSlots());slot++){
    const members=slotMembers(slotName(verificationJob,short,slot)),bridged=slotMembers(slotName(bridgedJob,short,slot));
    if(!members.length&&!bridged.length)return '';
    for(const pid of [...members,...bridged])holders.add(pid);
  }
  return result();
}

const waitForJobRemoval=(owner:ProcessRef,job:string)=>{
  while(jobMembers(job)){if(processExited(owner))return false;sleep(50);}
  return !processExited(owner);
};
const say=(line:string)=>writeFileSyncStdout(line+'\n');
function writeFileSyncStdout(text:string){writeFileSync(1,text);}

function holdVerificationSlot(args:string[],short:boolean){
  const owner=ref(args[1]!,args[2]!);
  if(!same(owner))throw Error('Verification owner identity changed');
  const insideShort=ownsSlot(owner,true);
  if(insideShort||ownsSlot(owner,false)){
    if(insideShort&&!short)throw Error('A long verification command cannot inherit a short slot');
    say('inherited');
    return;
  }
  const bridged=(ownerProcess:ProcessRef,shortSlot:boolean,slot:number)=>{
    const job=slotName(bridgedJob,shortSlot,slot),gate=slotName(bridgedGate,shortSlot,slot);
    if(lockAnyUntilExit(owner,[gate])<0)return;
    try{
      if(!waitForJobRemoval(owner,job))return;
      if(jobMembership(ownerProcess.pid,ownerProcess.identity,slotName(verificationJob,shortSlot,slot))!=='owned')
        throw Error('Verification check owner exited before slot admission');
      attachJob(owner.pid,owner.identity,job);
      say('inherited');
      waitForExit(owner);
    }finally{unlock(gate);}
  };
  if(args.length===6){
    const id=args[3]!,checkOwner=ref(args[4]!,args[5]!);
    if(jobMembership(checkOwner.pid,checkOwner.identity,invocationJob(id))!=='owned')throw Error('Verification check owner has exited');
    const slot=ownedSlot(checkOwner,verificationJob,false);
    if(slot>=0)return bridged(checkOwner,false,slot);
    if(ownedSlot(checkOwner,verificationJob,true)>=0){
      if(!short)throw Error('A long verification command cannot inherit a short slot');
      return bridged(checkOwner,true,0);
    }
    if(ownsSlot(checkOwner,false)||ownsSlot(checkOwner,true))
      throw Error('A verification command cannot cross the Core boundary twice while holding the slot');
  }
  const gates=Array.from({length:short?1:longSlots()},(_,slot)=>slotName(verificationGate,short,slot));
  const slot=lockAnyUntilExit(owner,gates);
  if(slot<0)return;
  try{
    const job=slotName(verificationJob,short,slot),bridgeJob=slotName(bridgedJob,short,slot),bridge=slotName(bridgedGate,short,slot);
    if(lockAnyUntilExit(owner,[bridge])<0)return;
    try{
      if(!waitForJobRemoval(owner,job)||!waitForJobRemoval(owner,bridgeJob))return;
      attachJob(owner.pid,owner.identity,job);
    }finally{unlock(bridge);}
    say('acquired');
    waitForExit(owner);
  }finally{unlock(gates[slot]!);}
}

// ---- Exclusive and serialized checks ----

const checkDirectory=checkRecordDirectory;
function exclusiveRecord(key:string){
  if(!/^[a-f0-9]{64}$/.test(key))throw Error('Invalid exclusive check key');
  return join(checkDirectory(),`exclusive-${key}.owner`);
}
function waitForRecordedOwner(record:string,idPattern=/^[a-zA-Z0-9-]+$/){
  if(!existsSync(record))return;
  const previous=readFileSync(record,'utf8').split(/\r?\n/).filter(Boolean);
  // A record renamed into place whose content a power-off lost names no process: nothing is left to wait for.
  if(!previous.length){unlinkSync(record);return;}
  if(previous.length!==3||!idPattern.test(previous[0]!)||!/^[1-9]\d*$/.test(previous[1]!)||!/^[1-9]\d*$/.test(previous[2]!))
    throw Error('Check owner is unproven; preserve it for reconciliation');
  const old={pid:Number(previous[1]),identity:previous[2]!};
  while(same(old)||inspectJob(invocationJob(previous[0]!),false)>0)sleep(50);
}
function recordOwner(record:string,job:string,owner:ProcessRef){
  const staging=`${record}.${randomUUID()}`;
  writeFileSync(staging,[job,String(owner.pid),owner.identity].join('\n')+'\n',{flag:'wx',mode:0o600});
  renameSync(staging,record);
}
function holdExclusiveCheck(owner:ProcessRef,key:string,job:string){
  const record=exclusiveRecord(key);
  if(!/^[a-zA-Z0-9-]+$/.test(job))throw Error('Invalid exclusive check job');
  if(!same(owner))throw Error('Verification owner identity changed');
  if(lockAnyUntilExit(owner,[exclusiveGate+key])<0)return;
  try{
    waitForRecordedOwner(record);
    recordOwner(record,job,owner);
    say('acquired');
    waitForExit(owner);
  }finally{unlock(exclusiveGate+key);}
}

function projectEnvironment(env:NodeJS.ProcessEnv){
  const result={...env},prompt=env.GIT_TERMINAL_PROMPT;
  for(const key of Object.keys(result))if(key.toUpperCase().startsWith('GIT_'))delete result[key];
  if(prompt==='0')result.GIT_TERMINAL_PROMPT=prompt;
  return result;
}

async function runCheck(args:string[]):Promise<number> {
  const [,key,cwd,executable,...commandArgs]=args as [string,string,string,string,...string[]];
  if(!/^[a-f0-9]{64}$/.test(key)||!existsSync(cwd)||!statSync(cwd).isDirectory())throw Error('Invalid serialized check workspace');
  const record=join(checkDirectory(),key+'.owner'),self={pid:process.pid,identity:linuxProcessIdentity(process.pid)!};
  const exclusive=process.env.HERDR_FACTORY_EXCLUSIVE_CHECK||undefined,exclusiveFile=exclusive&&exclusiveRecord(exclusive);
  const locks:string[]=[];
  try{
    if(exclusive){
      const requester=(process.env.HERDR_FACTORY_EXCLUSIVE_OWNER??'').split('|');
      if(requester.length!==2)throw Error('Exclusive check requester identity is missing');
      if(lockAnyUntilExit(ref(requester[0]!,requester[1]!),[exclusiveGate+exclusive])<0){
        console.error('Exclusive check requester exited before admission; the command was not launched.');
        return 1;
      }
      locks.push(exclusiveGate+exclusive);
    }
    lockAnyUntilExit(undefined,['herdr-check-'+key]);
    locks.push('herdr-check-'+key);
    waitForRecordedOwner(record,/^[a-f\d-]{36}$/i);
    const id=randomUUID();
    attachJob(self.pid,self.identity,invocationJob(id));
    if(exclusiveFile){waitForRecordedOwner(exclusiveFile);recordOwner(exclusiveFile,id,self);}
    recordOwner(record,id,self);
    const env={...projectEnvironment(process.env),HERDR_FACTORY_CHECK_OWNER:`${id}|${self.pid}|${self.identity}`};
    const child=spawn(executable,commandArgs,{cwd,env,stdio:['ignore','inherit','inherit']});
    return await new Promise<number>((resolve,reject)=>{
      child.once('error',reject);
      child.once('close',(code,signal)=>resolve(code??(signal?1:1)));
    });
  }finally{for(const name of locks.reverse())unlock(name);}
}

// ---- Test scratch inventory and removal ----

const entryAt=(path:string)=>lstatSync(path,{bigint:true,throwIfNoEntry:false});
const entryIdentity=(entry:NonNullable<ReturnType<typeof entryAt>>)=>`${entry.dev}:${entry.ino}:${entry.birthtimeNs}`;
const skipEvidence=(name:string,entry:NonNullable<ReturnType<typeof entryAt>>)=>entry.isSymbolicLink()||name.toLowerCase()==='retain-scratch';
const protectedEntry=(name:string,entry:NonNullable<ReturnType<typeof entryAt>>)=>
  skipEvidence(name,entry)||name.toLowerCase()==='.git'||name.toLowerCase()==='factory.sqlite';

interface ScratchUsage {bytes:bigint;newest:number;protected:boolean;skipEvidence:boolean}
function measureScratch(path:string,entry:NonNullable<ReturnType<typeof entryAt>>,usage:ScratchUsage){
  usage.newest=Math.max(usage.newest,Number(entry.mtimeMs));
  if(!entry.isDirectory()){usage.bytes+=entry.size;return;}
  let names:string[];
  try{names=readdirSync(path);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  for(const name of names){
    const child=join(path,name),current=entryAt(child);
    if(!current)continue; // A concurrent cleanup removed it.
    if(protectedEntry(name,current))usage.protected=true;
    if(skipEvidence(name,current))usage.skipEvidence=true;
    if(current.isSymbolicLink())continue;
    measureScratch(child,current,usage);
  }
}
/** Resolve a registered path one component at a time, refusing links. */
function scratchEntry(boundary:string,child:string){
  const origin=entryAt(boundary);
  if(!origin?.isDirectory())throw Error('Cleanup directory changed ownership or is a reparse point');
  let path=boundary;
  const parts=child.split('/').filter(Boolean);
  for(const [index,part] of parts.entries()){
    path=join(path,part);
    const entry=entryAt(path);
    if(!entry)return {origin,path,entry:undefined};
    if(!entry.isDirectory())throw Error(index===parts.length-1?'Cleanup directory changed ownership or is a reparse point':'Cleanup directory changed ownership or is a reparse point');
  }
  return {origin,path,entry:entryAt(path)};
}
function inspectScratch(child:string,mode:string,boundary:string):string {
  const {origin,path,entry}=scratchEntry(boundary,child);
  if(!entry)return 'missing';
  const usage:ScratchUsage={bytes:0n,newest:0,protected:false,skipEvidence:false};
  if(mode==='tree')measureScratch(path,entry,usage);
  else usage.newest=Number(entry.mtimeMs);
  return `${entryIdentity(entry)} ${entryIdentity(origin)} ${usage.bytes} ${Math.floor(usage.newest)} ${usage.skipEvidence?2:usage.protected?1:0}`;
}
function removeScratchTree(path:string):bigint {
  const entry=entryAt(path);
  if(!entry)return 0n;
  if(entry.isDirectory()){
    let bytes=0n;
    for(const name of readdirSync(path)){
      const current=entryAt(join(path,name));
      if(current&&protectedEntry(name,current))throw Error('Test scratch contains a protected entry');
      bytes+=removeScratchTree(join(path,name));
    }
    rmdirSync(path);
    return bytes;
  }
  unlinkSync(path);
  return entry.nlink===1n?entry.size:0n;
}
function removeScratch(child:string,identity:string,boundary:string,volume:string,cutoff:string):string {
  const {origin,path,entry}=scratchEntry(boundary,child);
  if(entryIdentity(origin)!==volume)throw Error('Cleanup boundary changed ownership');
  if(!entry||entryIdentity(entry)!==identity)throw Error('Cleanup directory changed ownership');
  const usage:ScratchUsage={bytes:0n,newest:0,protected:false,skipEvidence:false};
  measureScratch(path,entry,usage);
  if(usage.protected||usage.newest>=Number(cutoff))throw Error('Test scratch contains protected or recently changed files');
  return String(removeScratchTree(path));
}

// ---- Process observation and containment ----

function peakResidentBytes(owner:ProcessRef){
  let status:string;
  try{status=readFileSync(`/proc/${owner.pid}/status`,'utf8');}catch{return;}
  if(!same(owner))return;
  const kilobytes=/^VmHWM:\s+(\d+)\s+kB$/m.exec(status)?.[1];
  return kilobytes?Number(kilobytes)*1024:undefined;
}

function observeWorkerExit(owner:ProcessRef,receipt:string){
  if(!same(owner))throw Error('Verification owner identity changed');
  writeFileSync(receipt,`${owner.pid}|${owner.identity}\n`);
  say('ready');
  // Linux cannot read another process's exit code once it is gone. Its peak resident size
  // (VmHWM) is sampled while it runs, so the receipt keeps the last value seen.
  let peak:number|undefined;
  for(;;){
    const sample=peakResidentBytes(owner);
    if(sample!==undefined)peak=Math.max(peak??0,sample);
    if(waitForExit(owner,250))break;
  }
  const uptime=Math.max(0,Date.now()-linuxProcessStartedAt(owner.identity));
  writeFileSync(receipt,`${owner.pid}|${owner.identity}\n|${peak??''}|${uptime}\n`);
}

function launchContained(args:string[]):string {
  const [,id,cwd,executable,log,receipt,separator,...rest]=args as string[];
  if(separator!=='--')throw Error('Contained launch arguments are malformed');
  if(!/^[a-zA-Z0-9-]+$/.test(id!)||!existsSync(cwd!)||!existsSync(executable!))throw Error('Invalid contained launch request');
  if(existsSync(receipt!))throw Error('Contained launch receipt already exists');
  if(jobMembers(invocationJob(id!)))throw Error('Contained Glassbox job already exists');
  mkdirSync(dirname(log!),{recursive:true});
  const output=openSync(log!,'a');
  let child;
  try{child=spawn(executable!,rest,{cwd,detached:true,stdio:['ignore',output,output]});}
  finally{closeSync(output);}
  child.unref();
  const pid=child.pid;
  const identity=pid?linuxProcessIdentity(pid):undefined;
  if(!pid||!identity)throw Error('Contained launch could not observe its process');
  try{attachJob(pid,identity,invocationJob(id!));}
  catch(error){stopOwned(pid,identity);throw error;}
  writeFileSync(receipt!,JSON.stringify({version:1,id,pid,identity,job:id}));
  return `${pid}|${identity}`;
}

function watchCheck(id:string,owner:ProcessRef,memberJob:string,member:ProcessRef){
  if(!/^[a-f\d-]{36}$/i.test(id))throw Error('Invalid check owner binding');
  const job=kernelName(memberJob);
  if(!/^herdr-factory-[a-zA-Z0-9-]+$/.test(job))throw Error('Invalid invocation job');
  if(jobMembership(owner.pid,owner.identity,invocationJob(id))!=='owned')throw Error('Check owner is outside its recorded containment');
  if(jobMembership(member.pid,member.identity,job)!=='owned')throw Error('Invocation is outside its recorded containment');
  say('ready');
  waitForExit(owner);
  if(!same(member))return;
  if(jobMembership(member.pid,member.identity,job)!=='owned')throw Error('Invocation membership changed');
  inspectJob(job,true);
}

/** Short commands, answered in-process with the same output as the Windows helper. */
export function linuxJobCommand(args:string[]):string {
  const [command]=args;
  switch(command){
    case 'identity':case 'live-identity':return linuxProcessIdentity(Number(args[1]))??'absent';
    case 'scope':return scope();
    case 'attach':attachJob(Number(args[1]),args[2]!,args[3]!);return '';
    case 'inspect':return String(inspectJob(args[1]!,args[2]==='true'));
    case 'member':
      if(args[4]!==`Local\\${invocationJob(args[1]!)}`)throw Error('Invalid invocation job');
      return jobMembership(Number(args[2]),args[3]!,args[4]!);
    case 'stop-owned':return stopOwned(Number(args[1]),args[2]!);
    case 'test-services':return JSON.stringify(testServices(args[1]!,args[2]!,args[3]!));
    case 'test-job':return JSON.stringify(testJob(args[1]!,ref(args[2]!,args[3]!)));
    case 'stop-test-job':{
      const expected=new Map<number,string>();
      for(let index=6;index<args.length;index+=2)expected.set(Number(args[index]),args[index+1]!);
      testJob(args[1]!,ref(args[2]!,args[3]!),expected,ref(args[4]!,args[5]!));
      return 'ok';
    }
    case 'lease-caller':return leaseCaller(Number(args[1]),Number(args[2]),Number(args[3]));
    case 'lease-ancestry':return leaseAncestry(ref(args[1]!,args[2]!),ref(args[3]!,args[4]!));
    case 'bind-superagent-wake':bindWake(args[1]!,ref(args[2]!,args[3]!));return '';
    case 'in-superagent-wake':return wakeMembership(Number(args[1]));
    case 'chat-cli-ancestors':return chatCliAncestors(Number(args[1]));
    case 'chat-command-line':return chatCommandLine(ref(args[1]!,args[2]!));
    case 'verification-slot-holders':return slotHolders(args);
    case 'launch-contained':return launchContained(args);
    case 'inspect-test-scratch':return inspectScratch(args[1]!,args[2]!,args[3]!);
    case 'remove-test-scratch':return removeScratch(args[1]!,args[2]!,args[3]!,args[4]!,args[5]!);
    default:throw Error('Invalid worker job command');
  }
}

async function main(args:string[]):Promise<number> {
  const [command]=args;
  switch(command){
    case 'keep-job':keepJob(args[1]!);return 0;
    case 'verification-slot':case 'verification-slot-short':holdVerificationSlot(args,command==='verification-slot-short');return 0;
    case 'exclusive-check':holdExclusiveCheck(ref(args[1]!,args[2]!),args[3]!,args[4]!);return 0;
    case 'check':return runCheck(args);
    case 'observe-worker-exit':observeWorkerExit(ref(args[1]!,args[2]!),args[3]!);return 0;
    case 'watch-check':watchCheck(args[1]!,ref(args[2]!,args[3]!),args[4]!,ref(args[5]!,args[6]!));return 0;
    default:{
      const output=linuxJobCommand(args);
      if(output)say(output);
      return 0;
    }
  }
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  main(process.argv.slice(2)).then(code=>{process.exitCode=code;},error=>{
    console.error(error instanceof Error?error.message:String(error));
    process.exitCode=1;
  });
}

