import type {CodexConnection} from './codex-connection.ts';

export interface CodexFamilyThread {id:string;parent:string;active:boolean;model?:string;reasoning?:string;path?:string;agentPath?:string}
const sources=['cli','vscode','exec','appServer','subAgent','subAgentReview','subAgentCompact','subAgentThreadSpawn','subAgentOther','unknown'];

/** Query the owned native server, including noninteractive and archived descendants. */
export async function readCodexFamily(connection:Pick<CodexConnection,'request'>,root:string):Promise<{threads:CodexFamilyThread[];outstanding:string[]}>{
 const threads=new Map<string,CodexFamilyThread>();
 for(const archived of [false,true]){
  let cursor:string|undefined;const seen=new Set<string>();
  for(;;){
   const page=await connection.request<any>('thread/list',{ancestorThreadId:root,sourceKinds:sources,modelProviders:[],archived,...(cursor?{cursor}:{})});
   if(!page||!Array.isArray(page.data)||(page.nextCursor!==null&&(typeof page.nextCursor!=='string'||!page.nextCursor)))throw Error('Invalid native Codex descendant page');
   for(const thread of page.data){
    const fromSource=thread?.source?.subAgent?.thread_spawn?.parent_thread_id,parent=thread?.parentThreadId??fromSource;
    if(typeof thread?.id!=='string'||!thread.id||thread.id===root||typeof parent!=='string'||!parent||parent===thread.id
     ||(fromSource!==undefined&&fromSource!==parent)||!['active','idle','notLoaded'].includes(thread.status?.type))throw Error('Native Codex descendant parentage or status is unavailable');
    const previous=threads.get(thread.id);
    if(previous&&previous.parent!==parent)throw Error('Native Codex descendant parentage changed during observation');
    threads.set(thread.id,{id:thread.id,parent,active:thread.status.type==='active'||previous?.active===true,
     ...(typeof thread.model==='string'&&thread.model.trim()?{model:thread.model}:{}),
     ...(typeof thread.reasoningEffort==='string'&&thread.reasoningEffort.trim()?{reasoning:thread.reasoningEffort}:{}),
     ...(typeof thread.path==='string'&&thread.path?{path:thread.path}:{}),
     ...(typeof thread.source?.subAgent?.thread_spawn?.agent_path==='string'?{agentPath:thread.source.subAgent.thread_spawn.agent_path}:{})});
   }
   if(page.nextCursor===null)break;
   if(seen.has(page.nextCursor))throw Error('Native Codex descendant pagination did not advance');
   seen.add(page.nextCursor);cursor=page.nextCursor;
  }
 }
 const outstanding=new Set<string>(),verified=new Set([root]);
 for(const thread of threads.values()){
  const chain=new Set<string>();let id=thread.id;
  while(!verified.has(id)){
   if(chain.has(id))throw Error('Native Codex descendant parentage contains a cycle');
   chain.add(id);const current=threads.get(id);
   if(!current)throw Error('Native Codex descendant has no verified path to its owner');
   id=current.parent;
  }
  for(const ancestor of chain)verified.add(ancestor);
  if(thread.active){
   id=thread.id;
   while(id!==root&&!outstanding.has(id)){outstanding.add(id);id=threads.get(id)!.parent;}
  }
 }
 return {threads:[...threads.values()],outstanding:[...outstanding]};
}
