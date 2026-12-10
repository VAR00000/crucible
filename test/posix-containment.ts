import {readFileSync,readdirSync} from 'node:fs';

/**
 * Linux test containment. The harness starts its worker detached, so the worker leads a new
 * process group that every test process joins unless it deliberately starts its own session.
 * This is weaker than a Windows Job Object, which a descendant cannot leave.
 */
export function processGroupMembers(group:number):number[] {
  if(!Number.isSafeInteger(group)||group<=1)throw Error('Invalid process group');
  const members:number[]=[];
  for(const name of readdirSync('/proc')){
    if(!/^\d+$/.test(name))continue;
    let stat:string;
    try{stat=readFileSync(`/proc/${name}/stat`,'utf8');}
    catch{continue;}
    // Fields after the command name start at field 3 (state); field 5 is the process group.
    const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
    if(fields[0]!=='Z'&&fields[0]!=='X'&&Number(fields[2])===group)members.push(Number(name));
  }
  return members;
}

/** Stop every live member of the worker's group and return the PIDs that were still running. */
export function stopProcessGroup(group:number):number[] {
  const members=processGroupMembers(group);
  if(!members.length)return members;
  try{process.kill(-group,'SIGKILL');}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
  const deadline=Date.now()+5000;
  while(processGroupMembers(group).length){
    if(Date.now()>deadline)throw Error(`Test process group ${group} did not stop`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
  }
  return members;
}
