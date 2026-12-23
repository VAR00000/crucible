import type {NativeBinding,NativeTool} from './native-tools.ts';
import type {CodexConnection} from '../agents/codex-connection.ts';

/** Native transport actor validation precedes the shared factory tool handler. */
export async function callCodexFactoryTool(tool:NativeTool,args:Record<string,unknown>,meta:any,
 bound:()=>NativeBinding,observe:()=>Pick<CodexConnection,'request'>,signal?:AbortSignal){
 signal?.throwIfAborted();const binding=bound();
 if(!meta||typeof meta.threadId!=='string'||!meta.threadId.trim()||typeof meta.sessionId!=='string'||!meta.sessionId.trim())
  throw Error('Factory tool requires the bound native Codex thread identity');
 if(['threadId','sessionId','agentId','actor','_meta'].some(key=>Object.hasOwn(args,key)))
  throw Error('Factory actor identity must come from native transport metadata, not tool arguments');
 const assertCurrent=()=>{
  signal?.throwIfAborted();
  const current=bound();
  if(current.session!==binding.session||current.intake!==binding.intake||current.token!==binding.token)
   throw Error('The native factory actor conversation has changed');
 };
 if(meta.threadId!==binding.session){
  try{
   const connection=observe(),seen=new Set<string>();let id=meta.threadId;
   for(;;){
    if(seen.has(id))throw Error('Native factory actor ancestry contains a cycle');
    seen.add(id);assertCurrent();
    const result=await connection.request<any>('thread/read',{threadId:id,includeTurns:false});assertCurrent();
    const thread=result?.thread;
    if(thread?.id!==id||!['active','idle','notLoaded'].includes(thread.status?.type))throw Error('Native factory actor thread identity is unavailable');
    if(id===binding.session)break;
    const source=thread.source?.subAgent?.thread_spawn?.parent_thread_id,parent=thread.parentThreadId??source;
    if(typeof parent!=='string'||!parent||(source!==undefined&&source!==parent))
     throw Error('Factory tool requires the bound native Codex thread or a verified descendant');
    id=parent;
   }
  }catch(error){throw Error('Factory tool requires verified native Codex actor identity: '+String(error));}
 }
 assertCurrent();
 return tool.handler(args);
}
