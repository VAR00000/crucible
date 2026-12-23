export const codexBudgetHeld=-32001;
export interface CodexNotification {method:string;params:unknown}
/** An observer must leave approvals to the native interactive client. */
export const DEFER_CODEX_SERVER_REQUEST=Symbol('defer native Codex server request');
export class CodexRpcError extends Error {
 readonly code:number;
 constructor(method:string,code:number,message:string){
  super(`Codex RPC ${method} failed (${code}): ${message.slice(0,1000)}`);this.code=code;
 }
}
export class CodexRpcTimeoutError extends Error {
 constructor(method:string){super(`Codex RPC ${method} timed out`);}
}
export interface CodexServerRequest extends CodexNotification {id:string|number}
export interface CodexConnectionOptions {
 endpoint:string;
 token:string;
 timeoutMs?:number;
 signal?:AbortSignal;
 notification?:(event:CodexNotification)=>void;
 serverRequest?:(request:CodexServerRequest)=>Promise<unknown>;
 disconnected?:(reason:Error)=>void|Promise<void>;
}
export interface CodexConnectionEnd {reason:Error;observerError?:unknown;socketError?:unknown}
export interface CodexConnection {
 readonly userAgent:string;
 readonly ended:Promise<CodexConnectionEnd>;
 request<T=unknown>(method:string,params:Record<string,unknown>,sent?:()=>void):Promise<T>;
 notify(method:string,params:Record<string,unknown>):void;
 close():void;
}
export type CodexSocketFactory=(endpoint:string,token:string)=>WebSocket;

export async function connectCodex(options:CodexConnectionOptions,socketFactory?:CodexSocketFactory):Promise<CodexConnection>{
 options.signal?.throwIfAborted();
 const timeoutMs=options.timeoutMs??15_000;
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<=0||timeoutMs>MAX_TIMEOUT_MS)throw Error('Invalid Codex RPC deadline');
 let endpoint:URL;
 try{endpoint=new URL(options.endpoint);}catch{throw Error('Codex requires an explicit local loopback endpoint');}
 if(endpoint.protocol!=='ws:'||endpoint.hostname!=='127.0.0.1'||!endpoint.port||Number(endpoint.port)===0
  ||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||endpoint.pathname!=='/')
  throw Error('Codex requires an explicit local loopback endpoint');
 if(!options.token||/\s/.test(options.token))throw Error('A local Codex capability token is required');
 const socket=(socketFactory??nativeSocket)(options.endpoint,options.token);
 let sequence=0,closed=false,opened=false;
 let openResolve:()=>void,openReject:(error:Error)=>void;
 const opening=new Promise<void>((resolve,reject)=>{openResolve=resolve;openReject=reject;});
 let endResolve:(end:CodexConnectionEnd)=>void;
 const ended=new Promise<CodexConnectionEnd>(resolve=>{endResolve=resolve;});
 const pending=new Map<number,{method:string;resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
 const serverRequests=new Map<string|number,{fingerprint:string;thread:unknown;active:boolean}>();
 const finish=(reason:Error,unexpected:boolean)=>{
  if(closed)return;closed=true;options.signal?.removeEventListener('abort',aborted);openReject(reason);
  for(const item of pending.values()){clearTimeout(item.timer);item.reject(reason);}pending.clear();
  let ending:CodexConnectionEnd={reason};
  try{socket.close();}catch(socketError){ending={...ending,socketError};}
  const failed=(observerError:unknown)=>endResolve({...ending,observerError});
  try{void Promise.resolve(unexpected?options.disconnected?.(reason):undefined).then(()=>endResolve(ending),failed);}
  catch(error){failed(error);}
 };
 const aborted=()=>finish(Error('Codex connection aborted'),false);
 const notify=(method:string,params:Record<string,unknown>)=>{
  if(closed||!opened)throw Error('Codex connection is closed');
  socket.send(JSON.stringify({method,params}));
 };
 const request=<T=unknown>(method:string,params:Record<string,unknown>,sent?:()=>void)=>new Promise<T>((resolve,reject)=>{
  if(closed||!opened){reject(Error('Codex connection is closed'));return;}
  const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(new CodexRpcTimeoutError(method));},timeoutMs);
  pending.set(id,{method,resolve:value=>resolve(value as T),reject,timer});
  try{socket.send(JSON.stringify({id,method,params}));}
  catch(error){clearTimeout(timer);pending.delete(id);reject(error);return;}
  sent?.();
 });
 socket.addEventListener('open',()=>{opened=true;openResolve();});
 socket.addEventListener('error',()=>finish(Error('Codex connection failed'),true));
 socket.addEventListener('close',()=>finish(Error('Codex connection closed'),true));
 socket.addEventListener('message',(event:MessageEvent)=>{
  if(closed)return;
  try{
   if(typeof event.data!=='string')throw Error('Expected a text frame');
   const message=JSON.parse(event.data);
   if(!message||typeof message!=='object'||Array.isArray(message))throw Error('Expected a protocol object');
   if(Object.hasOwn(message,'id')&&typeof message.id!=='string'&&!(typeof message.id==='number'&&Number.isSafeInteger(message.id)))
    throw Error('Invalid request identity');
   if(message.method!==undefined&&(typeof message.method!=='string'||!message.method))throw Error('Invalid method');
   if(typeof message.method==='string'){
    if(message.id===undefined){
     if(message.method==='serverRequest/resolved'){
      const retained=serverRequests.get(message.params?.requestId);
      if(retained&&retained.thread===message.params?.threadId)retained.active=false;
     }
     try{options.notification?.({method:message.method,params:message.params});}
     catch(cause){finish(Error('Codex notification observer failed',{cause}),true);}
    }
    else{
     const fingerprint=JSON.stringify([message.method,message.params]),previous=serverRequests.get(message.id);
     if(previous){if(previous.fingerprint!==fingerprint)throw Error('Native request identity changed');return;}
     const retained={fingerprint,thread:message.params?.threadId,active:true};serverRequests.set(message.id,retained);
     const respond=(reply:Record<string,unknown>)=>{if(!closed&&retained.active){retained.active=false;socket.send(JSON.stringify({id:message.id,...reply}));}};
     const handler=options.serverRequest;
     if(!handler)respond({error:{code:-32601,message:'Unsupported factory server request'}});
     else void Promise.resolve().then(()=>closed||!retained.active?DEFER_CODEX_SERVER_REQUEST:handler(message))
      .then(result=>{if(result!==DEFER_CODEX_SERVER_REQUEST)respond({result});},()=>respond({error:{code:-32603,message:'Factory server request failed'}}))
      .catch(()=>finish(Error('Codex server response could not be sent'),true));
    }
    return;
   }
   if(!Object.hasOwn(message,'id')||Object.hasOwn(message,'result')===Object.hasOwn(message,'error'))throw Error('Invalid response envelope');
   const item=pending.get(message.id);if(!item)return;pending.delete(message.id);clearTimeout(item.timer);
   if(message.error){
    if(!Number.isSafeInteger(message.error.code)||typeof message.error.message!=='string')item.reject(Error('Invalid Codex RPC error response'));
    else item.reject(new CodexRpcError(item.method,message.error.code,message.error.message));
   }
   else if(Object.hasOwn(message,'result'))item.resolve(message.result);
   else item.reject(Error('Invalid Codex RPC response'));
  }catch{finish(Error('Invalid Codex protocol message'),true);}
 });
 const timer=setTimeout(()=>finish(Error('Codex connection timed out'),true),timeoutMs);
 options.signal?.addEventListener('abort',aborted,{once:true});
 if(options.signal?.aborted)aborted();
 try{
  await opening;clearTimeout(timer);
  const initialized=await request<{userAgent?:unknown}>('initialize',{clientInfo:{name:'herdr_factory',title:'Crucible',version:'0.1.0'},capabilities:{experimentalApi:true}});
  if(!initialized||typeof initialized.userAgent!=='string'||!initialized.userAgent.trim())throw Error('Codex initialization is missing native identity');
  notify('initialized',{});
  return {userAgent:initialized.userAgent,ended,request,notify,close:()=>finish(Error('Codex connection closed'),false)};
 }catch(error){finish(Error('Codex connection initialization failed'),false);throw error;}
 finally{clearTimeout(timer);}
}
import {MAX_TIMEOUT_MS} from '../platform/timeouts.ts';


function nativeSocket(endpoint:string,token:string):WebSocket{
 // Node 24.12's native WebSocket supports these authenticated client options;
 // native Windows handshake qualification is retained with the transport proof.
 const NativeWebSocket=WebSocket as unknown as {new(url:string,options:{headers:Record<string,string>}):WebSocket};
 return new NativeWebSocket(endpoint,{headers:{Authorization:'Bearer '+token}});
}

