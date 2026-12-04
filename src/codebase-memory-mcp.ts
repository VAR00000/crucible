import {spawn} from 'node:child_process';
import {appendFileSync,closeSync,openSync,realpathSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {CODEBASE_MEMORY_TOOLS,codebaseMemoryProjectId} from './codebase-memory.ts';
import {codebaseMemoryLifecyclePath,codebaseMemoryStderrPath,readCodebaseMemoryLifecycle} from './codebase-memory-usage.ts';
import {readGuardMode} from './mvp-read-guard-mode.ts';

type Json = Record<string,unknown>;
type Id = string|number;
const tools = new Set(CODEBASE_MEMORY_TOOLS);
const startupMs = 45_000;
const recoveryStepMs = 8_000;
const unavailableMessage='The Codebase Memory index is unavailable for this session. Continue by reading current source.';
class TransportClosed extends Error {}
class RequestTimedOut extends Error {}
class UpstreamError extends Error {
 readonly response:Json;
 constructor(response:Json){
  super(String(response.message??'Codebase Memory request failed'));
  this.response=response;
 }
}

interface Options {
 executable:string;
 args:string[];
 workspace:string;
 directory:string;
 queryTimeoutMs?:number;
}

function object(value:unknown):Json {
 return value && typeof value==='object' && !Array.isArray(value) ? value as Json : {};
}

function toolError(text:string) {
 return {isError:true,content:[{type:'text',text}]};
}

function connect(options:Options,generation:number,record:(event:string,details?:Json)=>void) {
 const stderrPath=codebaseMemoryStderrPath(options.directory);
 appendFileSync(stderrPath,`\n--- Codebase Memory proxy ${process.pid}, server ${generation} ---\n`);
 const child=(()=>{
  const stderr=openSync(stderrPath,'a');
  try {return spawn(options.executable,options.args,{cwd:options.workspace,windowsHide:true,stdio:['pipe','pipe',stderr]});}
  finally {closeSync(stderr);}
 })();
 const stdin=child.stdin!,stdout=child.stdout!;
 record('spawn',{generation,pid:child.pid});

 let sequence=0,ended=false,closing=false;
 let finishClose:()=>void;
 const closed=new Promise<void>(resolve=>{finishClose=resolve;});
 const pending=new Map<number,(error?:Error,result?:unknown)=>void>();
 const finish=(reason:string)=>{
  if(ended)return;
  ended=true;
  if(!closing)record('transport-closed',{generation,reason});
  for(const settle of pending.values())settle(new TransportClosed(reason));
 };
 child.once('error',(error:NodeJS.ErrnoException)=>{
  record('process-error',{generation,code:error.code});
  finish('server process error');
 });
 child.once('exit',(code,signal)=>{
  record('exit',{generation,code,signal,closing});
 });
 child.once('close',()=>{
  finish('server process closed');
  finishClose();
 });
 stdin.on('error',()=>finish('server stdin closed'));
 stdout.on('error',()=>finish('server stdout error'));
 const lines=createInterface({input:stdout});
 lines.once('close',()=>finish('server stdout closed'));
 lines.on('line',line=>{
  let message:Json;
  try { message=object(JSON.parse(line)); }
  catch { record('invalid-response',{generation});return; }
  // Reply to upstream protocol pings independently of client requests.
  if(message.method==='ping'&&message.id!==undefined){
   send({id:message.id,result:{}});return;
  }
  if(typeof message.id!=='number'||message.method!==undefined)return;
  const settle=pending.get(message.id);
  if(!settle)return;
  if(message.error)settle(new UpstreamError(object(message.error)));
  else if('result' in message)settle(undefined,message.result);
  else settle(Error('Invalid Codebase Memory response'));
 });

 function send(message:Json) {
  if(!ended)stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
 }
 function request(method:string,params:unknown,timeoutMs:number,signal?:AbortSignal):Promise<unknown> {
  if(signal?.aborted)return Promise.reject(signal.reason);
  if(ended)return Promise.reject(new TransportClosed('server transport closed'));
  if(timeoutMs<=0)return Promise.reject(new RequestTimedOut());
  return new Promise((resolve,reject)=>{
   const id=++sequence;
   const settle=(error?:Error,result?:unknown)=>{
    clearTimeout(timer);
    pending.delete(id);
    signal?.removeEventListener('abort',cancel);
    if(error)reject(error);
    else resolve(result);
   };
   const timer=setTimeout(()=>{
    settle(new RequestTimedOut());
    send({method:'notifications/cancelled',params:{requestId:id,reason:'Codebase Memory query deadline'}});
   },timeoutMs);
   const cancel=()=>{
    settle(signal?.reason as Error);
    send({method:'notifications/cancelled',params:{requestId:id}});
   };
   signal?.addEventListener('abort',cancel,{once:true});
   pending.set(id,settle);
   send({id,method,params});
  });
 }
 async function close() {
  if(closing)return closed;
  closing=true;
  finish('server shutdown requested');
  stdin.end();
  const stop=setTimeout(()=>child.kill(),500);
  try { await closed; } finally { clearTimeout(stop); }
 }
 return {request,send,close};
}

/** Keep the provider's stdio endpoint alive through one replacement of the indexed server. */
export function serveCodebaseMemory(options:Options):void {
 const lifecycle=codebaseMemoryLifecyclePath(options.directory);
 const record=(event:string,details:Json={})=>{
  try {appendFileSync(lifecycle,JSON.stringify({event,at:Date.now(),proxyPid:process.pid,...details})+'\n');}
  catch(error){process.stderr.write('Codebase Memory could not record '+event+': '+String(error)+'\n');}
 };
 const project=codebaseMemoryProjectId(options.workspace);
 const observe=readGuardMode()==='observe';
 const queryTimeoutMs=options.queryTimeoutMs??15_000;
 let active:ReturnType<typeof connect>|undefined,initializing:Promise<Json>|undefined;
 const previous=readCodebaseMemoryLifecycle(options.directory);
 let restarted=previous?.some(item=>item.event==='restart')??false;
 let unavailable=previous?.some(item=>item.event==='unavailable')??false;
 let warned=previous?.some(item=>item.event==='unavailability-reported')??false;
 let recovering:Promise<void>|undefined,stopped=false,initialized=false;
 let initializeParams:Json={};
 const calls=new Map<Id,AbortController>();
 const send=(message:Json)=>{
  if(!stopped)process.stdout.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
 };
 const stop=()=>{
  if(stopped)return;
  stopped=true;
  for(const call of calls.values())call.abort();
  void active?.close();
  input.close();
  process.stdin.pause();
 };
 const disable=(reason:string)=>{
  if(unavailable||stopped)return;
  unavailable=true;
  record('unavailable',{reason});
  void active?.close();
  if(initialized)send({method:'notifications/tools/list_changed'});
 };
 const start=async(generation:number)=>{
  active=connect(options,generation,record);
  const result=object(await active.request('initialize',initializeParams,generation===1?startupMs:recoveryStepMs));
  active.send({method:'notifications/initialized'});
  return result;
 };
 const recover=(failed:ReturnType<typeof connect>)=>{
  if(recovering)return recovering;
  if(stopped||unavailable||failed!==active)return;
  if(restarted){disable('replacement transport closed');return;}
  restarted=true;
  record('restart');
  recovering=(async()=>{
   try {
    await failed.close();
    if(stopped)return;
    await start(2);
    const status=object(await active!.request('tools/call',{name:'index_status',arguments:{project}},recoveryStepMs));
    const normalize=(text:string)=>text.replaceAll('\\','/').toLowerCase();
    const text=Array.isArray(status.content)?status.content.map(item=>object(item).text).join('\n'):'';
    // The pinned server reports the source root in index_status's text result.
    const roots=[options.workspace,realpathSync.native(options.workspace)].map(normalize);
    const match=normalize(text).split('\n').some(line=>{
     const path=line.trimEnd().replace(/["`]+$/,'');
     return roots.some(root=>path.endsWith(root));
    });
    const building=/^\s*status:\s*(?:indexing|pending|failed|not indexed)\b/im.test(text);
    if(status.isError||!match||building)throw Error('restarted server did not confirm the requested index');
    record('restart-ready');
   } catch {
    disable('replacement failed to initialize or confirm the worktree index');
   } finally { recovering=undefined; }
  })();
  return recovering;
 };
 const warning=()=>{
  if(warned)return;
  warned=true;
  record('unavailability-reported');
  return unavailableMessage;
 };
 const unavailableResult=()=>{
  warning();
  return toolError(unavailableMessage);
 };
 const offline=(method:string)=>{
  if(method==='ping')return {};
  if(method==='tools/list')return {tools:[]};
  if(method==='tools/call')return unavailableResult();
  throw new TransportClosed(unavailableMessage);
 };
 const attempt=async(method:string,params:unknown,signal:AbortSignal):Promise<unknown>=>{
  await recovering;
  signal.throwIfAborted();
  const server=active;
  if(unavailable||!server)return offline(method);
  try {
   return await server.request(method,params,queryTimeoutMs,signal);
  } catch(error) {
   if(!(error instanceof TransportClosed))throw error;
   record('call-interrupted',{method,tool:object(params).name,reason:error.message});
   await recover(server);
   signal.throwIfAborted();
   if(unavailable)return offline(method);
   try { return await active!.request(method,params,queryTimeoutMs,signal); }
   catch(retryError) {
    if(!(retryError instanceof TransportClosed))throw retryError;
    record('call-interrupted',{method,tool:object(params).name,reason:retryError.message});
    disable('replacement transport closed');
    return offline(method);
   }
  }
 };
 const run=async(method:string,params:unknown,signal:AbortSignal):Promise<unknown>=>{
  signal.throwIfAborted();
  const deadline=AbortSignal.timeout(queryTimeoutMs);
  const bounded=AbortSignal.any([signal,deadline]);
  // Recovery is shared. Each caller can stop waiting without interrupting the replacement for others.
  let cancel:()=>void=()=>{};
  const cancelled=new Promise<never>((_,reject)=>{
   cancel=()=>reject(bounded.reason);
   bounded.addEventListener('abort',cancel,{once:true});
  });
  try {return await Promise.race([attempt(method,params,bounded),cancelled]);}
  catch(error) {if(deadline.aborted&&!signal.aborted)throw new RequestTimedOut();throw error;}
  finally {bounded.removeEventListener('abort',cancel);}
 };

 const input=createInterface({input:process.stdin,crlfDelay:Infinity});
 input.once('close',stop);
 process.stdout.on('error',stop);
 input.on('line',line=>{
  let message:Json;
  try { message=object(JSON.parse(line)); } catch { return; }
  const {id,method}=message,params=object(message.params);
  if(method==='notifications/initialized'){initialized=true;return;}
  if(method==='notifications/cancelled'){
   const cancelled=params.requestId;
   if(typeof cancelled==='string'||typeof cancelled==='number')calls.get(cancelled)?.abort();
   return;
  }
  if(typeof method!=='string')return;
  if(typeof id!=='string'&&typeof id!=='number'){
   if(!unavailable&&!recovering)active?.send({method,params:message.params});
   return;
  }
  const respond=(result:unknown)=>send({id,result});
  const error=(code:number,message:string)=>send({id,error:{code,message}});
  const controller=new AbortController();
  calls.set(id,controller);
  void (async()=>{
   if(method==='initialize'){
    initializeParams=params;
    if(unavailable){
     const instructions=warning();
     respond({protocolVersion:params.protocolVersion,serverInfo:{name:'Crucible Codebase Memory',version:'1'},
      capabilities:{tools:{listChanged:true}},...(instructions?{instructions}:{})});
     return;
    }
    initializing??=start(1);
    const result=await initializing;
    const capabilities=object(result.capabilities);
    respond({...result,capabilities:{...capabilities,tools:{...object(capabilities.tools),listChanged:true}}});
    return;
   }
   if(method==='tools/list'){
    const listing=object(await run(method,message.params,controller.signal));
    respond({...listing,tools:Array.isArray(listing.tools)?listing.tools.filter(tool=>tools.has(String(object(tool).name))):[]});
    return;
   }
   if(method!=='tools/call'){respond(await run(method,message.params,controller.signal));return;}
   const {name}=params;
   const args=object(params.arguments);
   const useBoundProject=observe&&args.project===undefined;
   if(typeof name!=='string'||!tools.has(name)||!useBoundProject&&args.project!==project){
    respond(toolError('Codebase Memory requires an allowed read tool and the current worktree index.'));return;
   }
   if(unavailable){respond(unavailableResult());return;}
   const started=Date.now();
   let result:Json,reason:string|undefined;
   const bound=useBoundProject?{...params,arguments:{...args,project}}:params;
   try {result=object(await run(method,bound,controller.signal));}
   catch(error){
    reason=error instanceof RequestTimedOut?'timeout':controller.signal.aborted?'cancelled':'upstream-error';
    result=toolError(error instanceof RequestTimedOut?'Codebase Memory query timed out. Narrow the query or read current source.':
     controller.signal.aborted?'Codebase Memory query was cancelled.':String(error));
   }
   record(result.isError||unavailable?'call-failed':'call-completed',{tool:name,ms:Date.now()-started,
    reason:reason??(unavailable?'unavailable':result.isError?'tool-error':undefined)});
   if(!controller.signal.aborted)respond(result);
  })().catch(cause=>{
   if(method==='initialize')void active?.close();
   if(controller.signal.aborted)return;
   if(cause instanceof UpstreamError)send({id,error:cause.response});
   else error(-32603,cause instanceof TransportClosed?cause.message:'Codebase Memory request failed.');
  }).finally(()=>calls.delete(id));
 });
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
 const [executable,workspace,directory,...args]=process.argv.slice(2);
 if(!executable||!workspace||!directory||![executable,workspace,directory].every(isAbsolute))
  throw Error('Codebase Memory requires absolute executable, worktree and artifact paths');
 serveCodebaseMemory({executable,workspace,directory,args});
}
