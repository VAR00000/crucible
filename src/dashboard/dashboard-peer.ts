import {readFile,readdir,readlink} from 'node:fs/promises';
import {chatCliAncestorsAsync,inSuperagentWakeAsync,tcpPeerUser} from '../platform/windows-job.ts';

/**
 * Who is on the other end of a loopback connection to the dashboard (#903). Loopback, Host, Origin and a nonce do not say
 * which account made the request, so a session is minted only for a peer that runs as the dashboard's own OS user and is
 * neither a Crucible worker nor a superagent wake. Anything that cannot be confirmed is refused.
 */
export interface TcpRow {localAddress:string;remoteAddress:string;localPort:number;remotePort:number;state:string;uid:number;inode:string}
export type PeerUser={user:'same'|'other'|'denied'|'unknown';pid?:number};
export type PeerSocket={remotePort?:number;localPort?:number};
export type PeerVerdict={ok:true;pid?:number}|{ok:false;reason:string};
export interface PeerOptions {
  /** Replaces the OS lookup of the peer's user and process. */
  lookup?:(socket:Required<PeerSocket>)=>PeerUser|Promise<PeerUser>;
  /** Replaces the check that the peer process is a worker or a superagent wake; returns the refusal, if any. */
  guard?:(pid:number)=>string|undefined|Promise<string|undefined>;
}

/** Rows of /proc/net/tcp or /proc/net/tcp6: the uid column is the user that owns the socket. */
export function parseProcTcp(text:string):TcpRow[] {
  const rows:TcpRow[]=[];
  for(const line of text.split('\n').slice(1)) {
    const fields=line.trim().split(/\s+/);
    if(fields.length<10)continue;
    const local=/:([0-9A-Fa-f]{4})$/.exec(fields[1]!)?.[1],remote=/:([0-9A-Fa-f]{4})$/.exec(fields[2]!)?.[1];
    const localAddress=/^([0-9A-Fa-f]{8}|[0-9A-Fa-f]{32}):/.exec(fields[1]!)?.[1],remoteAddress=/^([0-9A-Fa-f]{8}|[0-9A-Fa-f]{32}):/.exec(fields[2]!)?.[1];
    const uid=Number(fields[7]);
    if(!local||!remote||!localAddress||!remoteAddress||!Number.isInteger(uid)||!/^\d+$/.test(fields[9]!))continue;
    rows.push({localAddress:localAddress.toUpperCase(),remoteAddress:remoteAddress.toUpperCase(),localPort:parseInt(local,16),remotePort:parseInt(remote,16),state:fields[3]!,uid,inode:fields[9]!});
  }
  return rows;
}

/** 127.x.x.x, ::1 or an IPv4-mapped 127.x.x.x as /proc prints it (each 32-bit word in host byte order, so 127.0.0.1 is 0100007F). */
export function loopbackHex(address:string):boolean {
  if(address.length===8)return address.endsWith('7F');
  return address==='00000000000000000000000001000000'||(address.startsWith('0000000000000000FFFF0000')&&address.endsWith('7F'));
}

/** The connection's client end: it listens nowhere, is bound to the peer's port and points at the dashboard's port. */
export function peerRow(rows:readonly TcpRow[],peerPort:number,serverPort:number):TcpRow|undefined {
  const matches=rows.filter(row=>row.localPort===peerPort&&row.remotePort===serverPort&&row.state!=='0A'&&loopbackHex(row.localAddress)&&loopbackHex(row.remoteAddress));
  return matches.length===1?matches[0]:undefined;
}

async function socketPid(inode:string):Promise<number|undefined> {
  for(const name of await readdir('/proc')) {
    if(!/^\d+$/.test(name))continue;
    let descriptors:string[];
    try{descriptors=await readdir(`/proc/${name}/fd`);}catch{continue;}
    for(const descriptor of descriptors) {
      try{if(await readlink(`/proc/${name}/fd/${descriptor}`)===`socket:[${inode}]`)return Number(name);}catch{/* The descriptor closed. */}
    }
  }
}

export async function linuxPeerUser(socket:Required<PeerSocket>,tables:string[]=['/proc/net/tcp','/proc/net/tcp6'],uid=process.getuid?.()):Promise<PeerUser> {
  const rows:TcpRow[]=[];
  for(const table of tables){try{rows.push(...parseProcTcp(await readFile(table,'utf8')));}catch{/* A machine without IPv6 has no tcp6 table. */}}
  const row=peerRow(rows,socket.remotePort,socket.localPort);
  if(!row||uid===undefined)return {user:'unknown'};
  return {user:row.uid===uid?'same':'other',pid:await socketPid(row.inode)};
}

function osPeerUser(socket:Required<PeerSocket>):Promise<PeerUser> {
  if(process.platform==='linux')return linuxPeerUser(socket);
  if(process.platform==='win32')return tcpPeerUser(socket.remotePort,socket.localPort);
  return Promise.resolve({user:'unknown'});
}

async function defaultGuard(pid:number):Promise<string|undefined> {
  if(await inSuperagentWakeAsync(pid))return 'The request comes from a superagent session.';
  if((await chatCliAncestorsAsync(pid)).length)return 'The request comes from a program started by a chat CLI, such as a Crucible worker or an agent.';
}

export const peerRefusal='Signing in from the page needs a browser that runs as the same account as the dashboard on this machine, and not one started by a worker or an agent chat. Run crucible dashboard in your own terminal and open the link instead.';

/** Whether the connection's other end may mint an owner session. Never throws: an unreadable peer is a refusal. */
export async function peerMayMintSession(socket:PeerSocket,options:PeerOptions={}):Promise<PeerVerdict> {
  if(!Number.isInteger(socket.remotePort)||!Number.isInteger(socket.localPort))return {ok:false,reason:'The connection has no ports to check.'};
  const ports={remotePort:socket.remotePort!,localPort:socket.localPort!};
  try{
    const peer=await (options.lookup??osPeerUser)(ports);
    if(peer.user==='other')return {ok:false,reason:'The request comes from another account on this machine.'};
    if(peer.user==='denied')return {ok:false,reason:'Windows would not say which account the request comes from.'};
    if(peer.user!=='same')return {ok:false,reason:'The account behind the request could not be confirmed.'};
    if(peer.pid===undefined)return {ok:false,reason:'The process behind the request could not be identified.'};
    const refused=await (options.guard??defaultGuard)(peer.pid);
    return refused?{ok:false,reason:refused}:{ok:true,pid:peer.pid};
  }catch(error){return {ok:false,reason:'The process behind the request could not be checked: '+(error as Error).message};}
}
