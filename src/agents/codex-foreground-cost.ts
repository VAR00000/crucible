import {createServer,type IncomingMessage} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {WebSocket,WebSocketServer} from 'ws';
import {codexBudgetHeld,type CodexNotification} from './codex-connection.ts';
import type {ProviderUsage} from './provider-usage.ts';
import {costBudgetHold} from '../contracts/temporal-evidence-signatures.ts';

interface Turn {
 thread:string;
 clientId?:string;
 cost:{usage:ProviderUsage;finish():void;close():void};
 id?:string;
}
type Admit=(params:Record<string,unknown>,busy:boolean)=>Turn['cost'];

/** Bind usage to the admitted RPC even when Codex sends notifications before its response. */
export function codexForegroundCost(admit:Admit,observedThread?:()=>string|undefined){
 const pending=new Set<Turn>(),turns=new Map<string,Turn>();
 const early=new Map<string,{first:unknown;last:unknown}>();
 const parents=new Map<string,string>(),active=new Map<string,string>(),completed=new Set<string>();
 const key=(thread:string,id:string)=>JSON.stringify([thread,id]);
 const bind=(turn:Turn,id:unknown)=>{
  if(typeof id!=='string'||turn.id)return;
  turn.id=id;pending.delete(turn);
  const identity=key(turn.thread,id);
  turns.set(identity,turn);
  const usage=early.get(identity);
  if(usage){early.delete(identity);turn.cost.usage.codex(usage.first);turn.cost.usage.codex(usage.last);}
  if(completed.has(identity))turn.cost.finish();
  else active.set(turn.thread,id);
 };
 return {
  start(method:string,params:Record<string,unknown>){
   if(method!=='turn/start'&&method!=='thread/queue/add')return;
   if(typeof params.threadId!=='string')throw Error('Codex turn has no thread identity');
   const turn:Turn={thread:params.threadId,clientId:typeof params.clientUserMessageId==='string'?params.clientUserMessageId:undefined,
    cost:admit(params,active.has(params.threadId)||[...pending].some(turn=>turn.thread===params.threadId))};
   pending.add(turn);
   return (response:{result?:{turn?:{id?:string}};error?:unknown})=>{
    if(response.error)pending.delete(turn);
    else if(method==='turn/start')bind(turn,response.result?.turn?.id);
   };
  },
  accept({method,params}:CodexNotification){
   const event=params as any,thread=event?.threadId;
   if(method==='thread/started'){
    const parent=event?.thread?.parentThreadId??event?.thread?.source?.subAgent?.thread_spawn?.parent_thread_id;
    if(typeof parent==='string'&&typeof event.thread.id==='string')parents.set(event.thread.id,parent);
   }
   if(typeof thread!=='string')return;
   if((method==='item/started'||method==='item/completed')&&event.item?.type==='userMessage'&&typeof event.item.clientId==='string'){
    const turn=[...pending].find(candidate=>candidate.thread===thread&&candidate.clientId===event.item.clientId);
    if(turn)bind(turn,event.turnId);
   }
   if(typeof event.turn?.id==='string'){
    if(method==='turn/started'){
     if(thread===observedThread?.()&&!turns.has(key(thread,event.turn.id)))bind({thread,cost:admit(event.turn,false)},event.turn.id);
     active.set(thread,event.turn.id);
    }
    if(method==='turn/completed'){
     completed.add(key(thread,event.turn.id));
     if(active.get(thread)===event.turn.id)active.delete(thread);
     turns.get(key(thread,event.turn.id))?.cost.finish();
    }
   }
   if(method!=='thread/tokenUsage/updated'||typeof event.turnId!=='string')return;
   const identity=key(thread,event.turnId),turn=turns.get(identity);
   if(turn){turn.cost.usage.codex(event);return;}
   if([...pending].some(candidate=>candidate.thread===thread)){
    const usage=early.get(identity);
    early.set(identity,{first:usage?.first??event,last:event});
    return;
   }
   let root=thread;
   const seen=new Set<string>();
   while(parents.has(root)&&!seen.has(root)){
    seen.add(root);root=parents.get(root)!;
   }
   const owner=active.get(root);
   if(root!==thread&&owner)turns.get(key(root,owner))?.cost.usage.codex(event);
  },
  close(){for(const turn of turns.values())turn.cost.close();},
 };
}

export function codexForegroundSessionCost(enforce:boolean,admit:Admit,thread:()=>string|undefined){
 const cost=codexForegroundCost(admit,enforce?undefined:thread);
 return {foregroundCost:enforce?cost:undefined,notification:enforce?undefined:cost.accept,close:cost.close};
}

/** Keep interactive Codex and Factory submissions on the same admission boundary. */
export async function proxyCodexForeground(endpoint:string,token:string,cost:ReturnType<typeof codexForegroundCost>){
 const http=createServer((_request,response)=>response.writeHead(404).end());
 const header=Buffer.from('Bearer '+token);
 const relay=new WebSocketServer({server:http,verifyClient:({req}:{req:IncomingMessage})=>{
  const supplied=Buffer.from(req.headers.authorization??'');
  return supplied.length===header.length&&timingSafeEqual(supplied,header);
 }});
 relay.on('connection',client=>{
  const upstream=new WebSocket(endpoint,{headers:{Authorization:'Bearer '+token}});
  const stop=()=>{client.terminate();upstream.terminate();};
  client.on('close',stop).on('error',stop);
  upstream.on('close',stop).on('error',stop);
  const requests=new Map<string|number,NonNullable<ReturnType<typeof cost.start>>>();
  const send=(data:Buffer)=>{if(upstream.readyState===WebSocket.OPEN)upstream.send(data,{binary:false});};
  // Native clients initialize only once. Buffer that frame while the upstream handshake completes.
  const opening:Buffer[]=[];
  upstream.once('open',()=>{for(const data of opening.splice(0))dispatch(data);});
  const dispatch=(data:Buffer)=>{
   try{
    const message=JSON.parse(data.toString());
    if(message.id!==undefined&&message.method){
     try{
      const settle=cost.start(message.method,message.params??{});
      if(settle)requests.set(message.id,settle);
     }catch(error){
      const code=(error as NodeJS.ErrnoException).code===costBudgetHold?codexBudgetHeld:-32603;
      client.send(JSON.stringify({id:message.id,error:{code,message:error instanceof Error?error.message:String(error)}}));
      return;
     }
    }
    send(data);
   }catch{stop();}
  };
  client.on('message',(data,isBinary)=>{
   if(isBinary||!Buffer.isBuffer(data)){stop();return;}
   if(upstream.readyState===WebSocket.CONNECTING)opening.push(data);
   else dispatch(data);
  });
  upstream.on('message',(data,isBinary)=>{
   if(isBinary||!Buffer.isBuffer(data)){stop();return;}
   try{
    const message=JSON.parse(data.toString());
    if(message.method&&message.id===undefined)cost.accept(message);
    else if(message.id!==undefined&&!message.method){
     requests.get(message.id)?.(message);requests.delete(message.id);
    }
    if(client.readyState===WebSocket.OPEN)client.send(data,{binary:false});
   }catch{stop();}
  });
 });
 await new Promise<void>((resolve,reject)=>{
  http.once('error',reject);http.listen(0,'127.0.0.1',()=>{http.removeListener('error',reject);resolve();});
 });
 const address=http.address();
 if(!address||typeof address==='string')throw Error('Codex foreground admission endpoint is unavailable');
 return {endpoint:'ws://127.0.0.1:'+address.port,close(){
  for(const client of relay.clients)client.terminate();
  relay.close();http.close();
 }};
}
