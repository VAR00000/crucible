import {connectCodex,DEFER_CODEX_SERVER_REQUEST,type CodexConnection} from '../agents/codex-connection.ts';
import {codexSessionModels} from '../agents/codex-model.ts';
import type {NativeBinding} from './native-tools.ts';
import type {SessionModels} from '../agents/native-model.ts';

/** One lazy observer connection per bridge; no provider turn or permission response. */
export function openCodexModelConnection(bound:()=>Pick<NativeBinding,'intake'|'session'|'codexServer'>,connect=connectCodex){
 const lifetime=new AbortController();
 let connection:Promise<CodexConnection>|undefined;
 async function nativeApi(session:string,intake:string){
  const assertCurrent=()=>{
   lifetime.signal.throwIfAborted();const current=bound();
   if(current.session!==session||current.intake!==intake)throw Error('The native model conversation has changed');
   return current;
  };
  const server=assertCurrent().codexServer;
  if(!server?.endpoint||!server.token)throw Error('Codex model controls require the owned local server endpoint');
  if(!connection){
   const pending=connect({endpoint:server.endpoint,token:server.token,signal:lifetime.signal,
    serverRequest:async()=>DEFER_CODEX_SERVER_REQUEST});
   connection=pending;
   const clear=()=>{if(connection===pending)connection=undefined;};
   void pending.then(connected=>{void connected.ended.then(clear,clear);},clear);
  }
  const connected=await connection;
  try{assertCurrent();}catch(error){connected.close();throw error;}
  return {connected,assertCurrent};
 }
 async function modelApi(session:string,intake:string){
  const {connected,assertCurrent}=await nativeApi(session,intake);
  return codexSessionModels(connected,session,assertCurrent);
 }
 return {get observer():Pick<CodexConnection,'request'>{
  const {session,intake}=bound();
  return {async request<T>(method:string,params:Record<string,unknown>):Promise<T>{
   const {connected,assertCurrent}=await nativeApi(session,intake);
   const result=await connected.request<T>(method,params);assertCurrent();return result;
  }};
 },get models():SessionModels{
  // The factory obtains one facade per tool request. Its later calls must retain
  // that conversation even if another human turn replaces the live binding.
  const {session,intake}=bound();
  return {
   async getCurrent(){return (await modelApi(session,intake)).getCurrent();},
   async list(args){return (await modelApi(session,intake)).list(args);},
   async switchTo(choice){return (await modelApi(session,intake)).switchTo(choice);}
  };
 },close:()=>lifetime.abort()};
}
