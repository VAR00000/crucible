import {accessSync,closeSync,constants,lstatSync,openSync,readFileSync,readlinkSync,readSync,realpathSync,type Stats} from 'node:fs';
import {userInfo} from 'node:os';
import {join,resolve,sep} from 'node:path';

/**
 * Ubuntu gives each user a group of the same name and then a umask of 002, so a normal install is group-writable.
 * That group counts as the owner only while it has no other member.
 */
function ownGroup(gid:number){
  const user=userInfo();
  if(gid!==user.gid)return false;
  const rows=(file:string)=>readFileSync(file,'utf8').split('\n').map(line=>line.split(':'));
  const group=rows('/etc/group').find(row=>row[2]===String(gid));
  return group?.[0]===user.username&&(group[3]??'').split(',').every(member=>!member||member===user.username)
    &&rows('/etc/passwd').every(row=>row[3]!==String(gid)||row[0]===user.username);
}

function assertOwnerOnly(path:string,stat:Stats){
  if(stat.uid!==0&&stat.uid!==process.getuid!()||stat.mode&0o002||stat.mode&0o020&&!ownGroup(stat.gid))
    throw Error(`Choose a launcher that only you or root can change: '${path}' can be changed by another account.`);
}

/** Check the root and every folder and link on the way to the file that runs. */
function assertChain(launcher:string){
  let current:string=sep,stat=lstatSync(current),links=0;
  const rest=resolve(launcher).split(sep).filter(Boolean);
  while(rest.length){
    assertOwnerOnly(current,stat);
    const next=join(current,rest.shift()!);
    stat=lstatSync(next);
    if(!stat.isSymbolicLink()){current=next;continue;}
    if(++links>40)throw Error(`Choose a launcher without a loop of links: '${launcher}'.`);
    rest.unshift(...resolve(current,readlinkSync(next)).split(sep).filter(Boolean));
    current=sep;stat=lstatSync(current);
  }
  assertOwnerOnly(current,stat);
  if(!stat.isFile())throw Error(`Choose an executable launcher file: '${launcher}' is not a file.`);
  return current;
}

/** The interpreter a script names in its first line. `env` looks its program up on PATH, as Windows does. */
function interpreter(path:string){
  const head=Buffer.alloc(256),fd=openSync(path,'r');
  let length:number;
  try{length=readSync(fd,head,0,head.length,0);}finally{closeSync(fd);}
  return /^#![ \t]*(\/[^ \t\r\n]+)/.exec(head.toString('utf8',0,length))?.[1];
}

/** A wake runs this file unattended with the identity's credential, so no other account may be able to replace it. */
export function assertLinuxLauncher(launcher:string){
  const target=assertChain(launcher);
  try{accessSync(target,constants.X_OK);}
  catch(error){throw Error(`Choose an executable launcher file: '${launcher}' is not executable by you (${(error as NodeJS.ErrnoException).code}).`);}
  const script=interpreter(target);
  if(script)assertChain(script);
}

/** fnm puts a folder of links on each shell's PATH and a reboot removes it: name the folder that it stands for. */
export function lastingFolder(folder:string):string {
  if(!folder.includes('/fnm_multishells/'))return folder;
  try{return realpathSync(folder);}catch{return folder;}
}
