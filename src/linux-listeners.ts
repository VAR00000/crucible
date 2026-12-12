import {readFileSync,readdirSync,readlinkSync} from 'node:fs';

export interface LinuxListener {address:string;port:number;pid:number}

function address(hex:string):string {
  if(hex.length===8)return [3,2,1,0].map(index=>parseInt(hex.slice(index*2,index*2+2),16)).join('.');
  // IPv6 is four little-endian 32-bit words.
  const words=hex.match(/.{8}/g)!.map(word=>word.match(/../g)!.reverse().join(''));
  return '['+words.join('').match(/.{4}/g)!.map(group=>group.replace(/^0+(?=.)/,'')).join(':')+']';
}

/** TCP listeners with their owning PIDs, from /proc. Sockets of other users' processes have no PID. */
export function linuxListeners():LinuxListener[] {
  const sockets=new Map<string,{address:string;port:number}>();
  for(const table of ['/proc/net/tcp','/proc/net/tcp6']){
    let text:string;
    try{text=readFileSync(table,'utf8');}catch{continue;}
    for(const line of text.split('\n').slice(1)){
      const fields=line.trim().split(/\s+/);
      if(fields.length<10||fields[3]!=='0A')continue; // 0A is TCP_LISTEN.
      const [local,port]=fields[1]!.split(':') as [string,string];
      sockets.set(fields[9]!,{address:address(local),port:parseInt(port,16)});
    }
  }
  const listeners:LinuxListener[]=[];
  if(!sockets.size)return listeners;
  for(const name of readdirSync('/proc')){
    if(!/^\d+$/.test(name))continue;
    let descriptors:string[];
    try{descriptors=readdirSync(`/proc/${name}/fd`);}catch{continue;}
    for(const descriptor of descriptors){
      let target:string;
      try{target=readlinkSync(`/proc/${name}/fd/${descriptor}`);}catch{continue;}
      const inode=/^socket:\[(\d+)\]$/.exec(target)?.[1];
      const socket=inode&&sockets.get(inode);
      if(socket)listeners.push({...socket,pid:Number(name)});
    }
  }
  return listeners;
}
