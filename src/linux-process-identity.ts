import {readFileSync,readdirSync} from 'node:fs';

export interface LinuxProcess {pid:number;ppid:number;pgid:number;sid:number;state:string;identity:string}

let bootPrefix:bigint|undefined;
/**
 * A per-boot prefix that every process computes the same way. The kernel's boot_id names the boot; btime
 * (the wall-clock boot time) moves when the clock is stepped, so two processes could disagree about one owner.
 * Within one boot the prefix is constant, so identities still order processes by start time.
 */
function boot():bigint {
  if(bootPrefix===undefined){
    let id:string|undefined;
    try{id=readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim().replaceAll('-','');}catch{/* Older kernels. */}
    if(id&&/^[0-9a-f]{32}$/i.test(id))bootPrefix=BigInt('0x'+id.slice(0,12))*10n**15n;
    else {
      const value=/^btime (\d+)$/m.exec(readFileSync('/proc/stat','utf8'))?.[1];
      if(!value)throw Error('Could not establish process identity');
      // /proc reports start times in USER_HZ, which Linux fixes at 100 for user space.
      bootPrefix=BigInt(value)*100n;
    }
  }
  return bootPrefix;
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
 * Linux creation identity: a prefix from the kernel's boot_id plus the /proc start time in USER_HZ ticks
 * (under 10^15 for any realistic uptime), so a PID reused before or after a reboot is a different owner. An exited (zombie) process is absent.
 */
export function linuxProcessIdentity(pid:number):string|undefined {
  if(!Number.isSafeInteger(pid)||pid<=0||pid>0x7fffffff)throw Error('Invalid process identity');
  const entry=readLinuxProcess(pid);
  return linuxProcessEnded(entry)?undefined:entry!.identity;
}

/** When a process with this identity started, in epoch milliseconds, for durations only (uses today's btime). */
export function linuxProcessStartedAt(identity:string):number {
  const ticks=BigInt(identity)-boot();
  const btime=/^btime (\d+)$/m.exec(readFileSync('/proc/stat','utf8'))?.[1];
  if(!btime||ticks<0n)throw Error('Could not establish process start time');
  return Number(btime)*1000+Number(ticks)*10;
}
