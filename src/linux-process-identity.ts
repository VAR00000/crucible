import {readFileSync} from 'node:fs';
let bootTicks:bigint|undefined;
/**
 * Linux creation identity in USER_HZ ticks since the epoch: boot time plus /proc start time,
 * so a PID reused before or after a reboot is a different owner.
 */
export function linuxProcessIdentity(pid:number):string|undefined {
  if(!Number.isSafeInteger(pid)||pid<=0||pid>0x7fffffff)throw Error('Invalid process identity');
  let stat:string;
  try{stat=readFileSync(`/proc/${pid}/stat`,'utf8');}
  catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT'||(error as NodeJS.ErrnoException).code==='ESRCH')return;
    throw error;
  }
  // The command name can contain spaces and parentheses; fields after the last ')' are fixed.
  const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
  // Field 3 is the state and field 22 the start time; fields here start at field 3.
  if(fields[0]==='Z'||fields[0]==='X')return;
  const started=fields[19];
  if(!started||!/^\d+$/.test(started))throw Error('Could not establish process identity');
  if(bootTicks===undefined){
    const boot=/^btime (\d+)$/m.exec(readFileSync('/proc/stat','utf8'))?.[1];
    if(!boot)throw Error('Could not establish process identity');
    // /proc reports start times in USER_HZ, which Linux fixes at 100 for user space.
    bootTicks=BigInt(boot)*100n;
  }
  return String(bootTicks+BigInt(started));
}
