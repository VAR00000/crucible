import type {CodexConnection,CodexNotification} from '../agents/codex-connection.ts';
import type {openNativeFactory} from './native-tools.ts';
import {readCodexFamily} from '../agents/codex-family.ts';

/** Owned native events supply observation only, never captured human authority. */
export function codexDelegationObserver(factory:ReturnType<typeof openNativeFactory>,session:string,connection:Pick<CodexConnection,'request'>){
 const parents=new Map<string,string>(),names=new Map<string,string>(),rootTurns=new Set<string>();
 const turns=new Map<string,{id:string;retired:Set<string>;answer?:string;terminal?:boolean}>(),pending=new Map<string,CodexNotification[]>();
 let initialized=false,closed=false;const startup:CodexNotification[]=[];
 let rootTurn:string|undefined,rootTerminal=false;const retiredRoots=new Set<string>();
 const context=()=>{
  const current=factory.context();
  if(current.binding.session!==session||current.binding.backend?.cli!=='codex')throw Error('Native Codex delegation conversation changed');
  return current;
 };
 const observe=(type:string,thread:string,id:string,data:Record<string,unknown>={})=>factory.observeDelegation({type,agentId:thread,
  parentAgentId:parents.get(thread)===session?undefined:parents.get(thread),id,data:{agentDisplayName:names.get(thread),...data}});
 const skillRead=(event:CodexNotification,thread:string,turn:string)=>{
  const item=(event.params as any)?.item;
  if(!['item/started','item/completed'].includes(event.method)||item?.type!=='mcpToolCall'||typeof item.id!=='string'
   ||!item.id.trim()||item.server!=='herdr_factory'||item.tool!=='factory-read_instructions')return;
  const content=item.result?.content;
  factory.observeDelegation({type:event.method==='item/started'?'tool.execution_start':'tool.execution_complete',
   agentId:thread===session?undefined:thread,id:`codex:${thread}:${turn}:${item.id}:${event.method}`,
   data:{toolName:'factory-read_instructions',toolCallId:`${thread}:${turn}:${item.id}`,arguments:item.arguments,
    success:item.status==='completed'&&item.error==null&&(item.result?.isError===undefined||item.result.isError===false),
    result:{content:Array.isArray(content)&&content.length===1&&content[0]?.type==='text'?content[0].text:undefined}}});
  return true;
 };
 const accept=(event:CodexNotification):void=>{
  if(closed||!['turn/started','turn/completed','item/started','item/completed'].includes(event.method))return;
  if(!initialized){startup.push(event);return;}
  const params=event.params as any,thread=params?.threadId;
  if(typeof thread!=='string')return;
  context();
  if(thread===session&&event.method==='turn/started'&&typeof params.turn?.id==='string')rootTurns.add(params.turn.id);
  if(thread!==session&&!parents.has(thread)){
   if(event.method==='turn/started'&&rootTurns.has(params.turn?.rootTurnId))pending.set(thread,[...(pending.get(thread)??[]),event]);
   else if(pending.has(thread))pending.get(thread)!.push(event);
   return;
  }
  const item=params.item;
  if(['item/started','item/completed'].includes(event.method)&&item?.type==='subAgentActivity'&&item.kind==='started'){
   const child=item.agentThreadId;
   if(typeof child!=='string'||!child||child===session||child===thread)throw Error('Invalid native Codex delegate identity');
   if(parents.has(child)&&parents.get(child)!==thread)throw Error('Native Codex delegate parentage changed');
   parents.set(child,thread);if(typeof item.agentPath==='string')names.set(child,item.agentPath);
   const buffered=pending.get(child)??[];pending.delete(child);for(const held of buffered)accept(held);
   return;
  }
  if(thread===session){
   if(event.method==='turn/started'){
    const id=params.turn?.id;if(typeof id!=='string'||!id||rootTurn===id||retiredRoots.has(id))return;
    if(rootTurn)retiredRoots.add(rootTurn);rootTurn=id;rootTerminal=false;return;
   }
   if(!rootTurn||rootTerminal||(event.method==='turn/completed'?params.turn?.id:params.turnId)!==rootTurn)return;
   if(event.method==='turn/completed'){rootTerminal=true;return;}
   skillRead(event,thread,rootTurn);return;
  }
  if(event.method==='turn/started'){
   const id=params.turn?.id;if(typeof id!=='string'||!id)return;
   const previous=turns.get(thread);if(previous?.id===id||previous?.retired.has(id))return;
   const retired=previous?.retired??new Set<string>();if(previous)retired.add(previous.id);
   turns.set(thread,{id,retired});observe('subagent.started',thread,`codex:${thread}:${id}:started`);return;
  }
  const current=turns.get(thread),turnId=event.method==='turn/completed'?params.turn?.id:params.turnId;
  if(!current||current.id!==turnId||current.terminal)return;
  if(event.method==='turn/completed'){
   const turn=params.turn;
   if(!['completed','failed','interrupted'].includes(turn?.status))throw Error('Invalid native Codex delegate completion');
   const answer=turn.items?.findLast((part:any)=>part.type==='agentMessage'&&(part.phase==null||part.phase==='final_answer')&&typeof part.text==='string')?.text??current.answer;
   if(turn.status==='completed'&&answer)observe('assistant.message',thread,`codex:${thread}:${turnId}:result`,{content:answer});
   observe(turn.status==='completed'?'subagent.completed':'subagent.failed',thread,`codex:${thread}:${turnId}:completed`,
    turn.status==='completed'?{}:{error:turn.error?.message??`Native turn ${turn.status}`});current.terminal=true;return;
  }
  if(!['item/started','item/completed'].includes(event.method)||typeof item?.id!=='string')return;
  if(skillRead(event,thread,current.id))return;
  if(item.type==='agentMessage'){
   if(event.method==='item/completed'&&(item.phase==null||item.phase==='final_answer')&&typeof item.text==='string')current.answer=item.text;
   return;
  }
  const tool=item.type==='mcpToolCall'?`${item.server}/${item.tool}`:item.type==='commandExecution'?'command':undefined;
  if(!tool)return;
  const failed=item.status==='failed'||item.error!=null||item.result?.isError===true||item.exitCode!=null&&item.exitCode!==0;
  observe(event.method==='item/started'?'tool.execution_start':'tool.execution_complete',thread,`codex:${thread}:${turnId}:${item.id}:${event.method}`,
   {toolCallId:`${turnId}:${item.id}`,toolName:tool,arguments:{description:item.command??tool},progressMessage:event.method==='item/started'?'Native tool started':'Native tool returned',
    success:!failed,...(failed?{error:item.error?.message??item.error??(item.exitCode!=null?`Exit ${item.exitCode}`:'Native tool failed')}:{})});
 };
 const ready=(async()=>{
  context();const family=await readCodexFamily(connection,session);if(closed)return;context();
  for(const child of family.threads){parents.set(child.id,child.parent);if(child.agentPath)names.set(child.id,child.agentPath);}
  const snapshots:any[]=[];
  for(const child of family.threads){
   context();const result=await connection.request<any>('thread/read',{threadId:child.id,includeTurns:true});if(closed)return;context();
   const thread=result?.thread,source=thread?.source?.subAgent?.thread_spawn?.parent_thread_id,parent=thread?.parentThreadId??source;
   if(thread?.id!==child.id||parent!==child.parent||(source!=null&&source!==parent)||!Array.isArray(thread.turns)
    ||!['active','idle','notLoaded'].includes(thread.status?.type))throw Error('Native Codex delegate attachment identity is unavailable');
   const latest=thread.turns.at(-1);
   if(latest&&(typeof latest.id!=='string'||!latest.id||!Array.isArray(latest.items)||!['inProgress','completed','failed','interrupted'].includes(latest.status)))
    throw Error('Native Codex delegate attachment turn is unavailable');
   snapshots.push(thread);
  }
  initialized=true;
  for(const thread of snapshots){
   const latest=thread.turns.at(-1);
   if(!latest){if(thread.status.type==='active')factory.hooks.onSubagentStart({agentId:thread.id,parentAgentId:parents.get(thread.id)===session?undefined:parents.get(thread.id),displayName:names.get(thread.id)});continue;}
   accept({method:'turn/started',params:{threadId:thread.id,turn:latest}});
   for(const previous of thread.turns.slice(0,-1))turns.get(thread.id)!.retired.add(previous.id);
   for(const item of latest.items)accept({method:item.status==='inProgress'?'item/started':'item/completed',params:{threadId:thread.id,turnId:latest.id,item}});
   if(thread.status.type!=='active'&&latest.status!=='inProgress')accept({method:'turn/completed',params:{threadId:thread.id,turn:latest}});
  }
  for(const event of startup.splice(0))accept(event);
 })();
 return {ready,accept,close(){closed=true;startup.length=0;pending.clear();}};
}
