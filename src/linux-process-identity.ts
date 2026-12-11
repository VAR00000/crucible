import {readFileSync,readdirSync} from 'node:fs';

export interface LinuxProcess {pid:number;ppid:number;pgid:number;sid:number;state:string;identity:string}

let bootTicks:bigint|undefined;
function boot():bigint {
  if(bootTicks===undefined){
    const value=/^btime (\d+)$/m.exec(readFileSync('/proc/stat','utf8'))?.[1];
    if(!value)throw Error('Could not establish process identity');
    // /proc reports start times in USER_HZ, which Linux fixes at 100 for user space.
    bootTicks=BigInt(value)*100n;
  }
  return bootTicks;
}

/** Parse /proc/<pid>/stat. Undefined when the process does not exist. */
export function readLinuxProcess(pid:number):LinuxProcess|undefined {
  let stat:string;
  try{stat=readFileSync(`/proc/${pid}/stat`,'utf8');}
  catch(error){
    const code=(error as NodeJS.ErrnoException).code;
    if(code==='ENOENT'||code==='ESRCH'||code==='EINVAL')return;
    throw error;
  }
  // The command name can contain spaces and parentheses; fields after the last ')' are fixed, starting at field 3.
  const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
  const started=fields[19];
  if(!started||!/^\d+$/.test(started))throw Error('Could not establish process identity');
  return {pid,state:fields[0]!,ppid:Number(fields[1]),pgid:Number(fields[2]),sid:Number(fields[3]),
    identity:String(boot()+BigInt(started))};
}

/** Every process visible in /proc, keyed by PID. */
export function listLinuxProcesses():Map<number,LinuxProcess> {
  const table=new Map<number,LinuxProcess>();
  for(const name of readdirSync('/proc')){
    if(!/^\d+$/.test(name))continue;
    try{const entry=readLinuxProcess(Number(name));if(entry)table.set(entry.pid,entry);}
    catch{/* A process that exits mid-read is simply absent. */}
  }
  return table;
}

export const linuxProcessEnded=(entry:LinuxProcess|undefined)=>!entry||entry.state==='Z'||entry.state==='X';

/**
 * Linux creation identity in USER_HZ ticks since the epoch: boot time plus /proc start time,
 * so a PID reused before or after a reboot is a different owner. An exited (zombie) process is absent.
 */
export function linuxProcessIdentity(pid:number):string|undefined {
  if(!Number.isSafeInteger(pid)||pid<=0||pid>0x7fffffff)throw Error('Invalid process identity');
  const entry=readLinuxProcess(pid);
  return linuxProcessEnded(entry)?undefined:entry!.identity;
}
