import {readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import type {CodexConnection} from './codex-connection.ts';
import type {CodexFamilyThread} from './codex-family.ts';
import {validBackendVersion} from './backend-preflight.ts';

type Final={text:string;at:number;index:number};
type Receipt={recipient:string;body:string;turn:string;at:number;index:number};
export interface CodexResultReceipt {
 child:string;parent:string;turn?:string;state:string;actor:string;parentTurn?:string;receivedAt?:number;content?:string;source?:string;
}
const text=(parts:any[],type:string)=>Array.isArray(parts)?parts.filter(part=>part?.type===type&&typeof part.text==='string').map(part=>part.text).join(''):'';
function history(file:string,id:string,parents:ReadonlyMap<string,string>,nativeTurns:any[]){
 if(typeof file!=='string'||!isAbsolute(file))throw Error('Native result receipt rollout path is unavailable');
 const ancestry=new Set([id]);let ancestor=parents.get(id);
 while(ancestor){if(ancestry.has(ancestor))throw Error('Native result receipt ancestry contains a cycle');ancestry.add(ancestor);ancestor=parents.get(ancestor);}
 const finals=new Map<string,Final>(),receipts=new Map<string,Receipt[]>(),turns=new Set<string>();let header:any,index=0;
 const completed=new Map<string,string>();
 for(const turn of nativeTurns){
  if(turn.status!=='completed'||turn.itemsView!=='full'||!Array.isArray(turn.items))continue;
  const messages=turn.items.filter((item:any)=>item?.type==='agentMessage'&&item.phase==='final_answer');
  if(messages.length===1&&typeof messages[0].text==='string'&&messages[0].text.trim())completed.set(turn.id,messages[0].text);
 }
 try{
  for(const line of readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean)){
   const row=JSON.parse(line),item=row.payload;index++;
   if(row.type==='session_meta'){
    // Native fork history copies ancestor headers after this rollout's own
    // canonical header. They must not replace its identity or actor path.
    if(!header&&item.id!==id||!ancestry.has(item.id)||!validBackendVersion(item.cli_version)
     ||(item.parent_thread_id??undefined)!==parents.get(item.id))throw Error('Native result receipt session identity changed');
    header??=item;
   }
   if(row.type==='turn_context'&&typeof item?.turn_id==='string')turns.add(item.turn_id);
   if(row.type!=='response_item'||row.metadata?.client_authored!==false)continue;
   const retained=row.metadata.retained_source;
   if(item?.type==='message'&&item.role==='assistant'&&(item.phase==null||item.phase==='final_answer')&&typeof retained?.id?.turn_id==='string'){
    const content=text(item.content,'output_text'),turn=retained.id.turn_id;
    // Native reload may retain a complete final with complete:false and rewritten item IDs.
    // Require its exact text in the same completed, fully read native turn before using it.
    const confirmed=retained.complete===false&&retained.id.role==='assistant'&&item.phase==='final_answer'
     &&turns.has(turn)&&completed.get(turn)===content;
    if(retained.complete===true||confirmed)finals.set(turn,{text:content,at:Date.parse(row.timestamp),index});
   }
   const native=item?.internal_chat_message_metadata_passthrough;
   if(item?.type==='agent_message'&&typeof item.author==='string'&&typeof item.recipient==='string'&&typeof native?.turn_id==='string'
    &&native.content_item_metadata?.some((entry:any)=>entry.provenance?.type==='tool'&&entry.provenance.namespace==='collaboration')){
    const list=receipts.get(item.author)??[];list.push({recipient:item.recipient,body:text(item.content,'input_text'),turn:native.turn_id,at:Date.parse(row.timestamp),index});receipts.set(item.author,list);
   }
  }
 }catch(error){throw Error('Native result receipt history is unavailable: '+(error instanceof SyntaxError?'Invalid native JSON':String(error)));}
 if(!header)throw Error('Native result receipt session header is unavailable');
 const actor=header.agent_path??header.source?.subagent?.thread_spawn?.agent_path??(!parents.has(id)?'/root':undefined);
 if(typeof actor!=='string'||!actor)throw Error('Native result receipt actor path is unavailable');
 return {actor,finals,receipts,turns};
}

/** Validate successful result delivery; terminal non-result turns are never called collected. */
export async function auditCodexResultReceipts(connection:Pick<CodexConnection,'request'>,root:string,ownerTurn:string,expected:string,family:CodexFamilyThread[]){
 const parents=new Map(family.map(thread=>[thread.id,thread.parent])),cache=new Map<string,Promise<any>>();
 const read=async(id:string)=>{
   const result=await connection.request<any>('thread/read',{threadId:id,includeTurns:true}),thread=result?.thread;
   if(thread?.id!==id||!Array.isArray(thread.turns)||!['active','idle','notLoaded'].includes(thread.status?.type)||(id!==root&&thread.parentThreadId!=null&&thread.parentThreadId!==parents.get(id)))throw Error('Native result receipt thread identity is unavailable');
   const retained=history(thread.path,id,parents,thread.turns),latest=thread.turns.at(-1);
   if(latest&&(typeof latest.id!=='string'||!latest.id||!['completed','failed','interrupted','inProgress'].includes(latest.status))||!latest&&retained.finals.size&&thread.status.type!=='active')throw Error('Native result receipt latest turn is unavailable');
   return {...retained,source:thread.path,latest,active:thread.status.type==='active'};
 };
 const load=(id:string)=>{
  let pending=cache.get(id);
  if(!pending){pending=read(id);cache.set(id,pending);}
  return pending;
 };
 if(!family.length)return {receipts:[],outstanding:[]};
 const assertOwner=(owner:Awaited<ReturnType<typeof read>>)=>{
  const ownerFinal=owner.finals.get(ownerTurn);
  if(owner.active||owner.latest?.id!==ownerTurn||owner.latest.status!=='completed'||!ownerFinal||ownerFinal.text!==expected)throw Error('Native owner result changed before receipt verification');
 };
 assertOwner(await load(root));
 const receipts:CodexResultReceipt[]=[],outstanding=new Set<string>();
 const requireCollection=(child:string)=>{let id=child;while(id!==root&&!outstanding.has(id)){outstanding.add(id);const next=parents.get(id);if(!next)throw Error('Native receipt ancestry is unavailable');id=next;}};
 for(const child of family){
  const current=await load(child.id),parent=await load(child.parent),latest=current.latest;
  if(current.active||latest?.status==='inProgress'){receipts.push({child:child.id,parent:child.parent,turn:latest?.id,state:'uncollected',actor:current.actor});requireCollection(child.id);continue;}
  if(!latest){receipts.push({child:child.id,parent:child.parent,state:'not-started',actor:current.actor});continue;}
  if(!['completed','failed','interrupted','inProgress'].includes(latest.status))throw Error('Native result receipt turn status is unavailable');
  if(latest.status==='failed'||latest.status==='interrupted'){receipts.push({child:child.id,parent:child.parent,turn:latest.id,state:'no-result-'+latest.status,actor:current.actor});continue;}
  const result=current.finals.get(latest.id),parentFinal=parent.latest?.status==='completed'?parent.finals.get(parent.latest.id):undefined;
  if(latest.status==='completed'&&(!result||!result.text||!Number.isFinite(result.at)))throw Error('Native completed child result evidence is unavailable');
  const expectedBody=result?`Message Type: FINAL_ANSWER\nTask name: ${parent.actor}\nSender: ${current.actor}\nPayload:\n${result.text}`:'';
  const delivered=!current.active&&latest.status==='completed'&&parentFinal&&(parent.receipts.get(current.actor)??[]).find((receipt:Receipt)=>receipt.recipient===parent.actor
   &&receipt.body===expectedBody&&parent.turns.has(receipt.turn)&&receipt.at>result.at&&parentFinal.index>receipt.index);
  receipts.push({child:child.id,parent:child.parent,turn:latest.id,state:delivered?'collected':'uncollected',actor:current.actor,
   ...(delivered?{parentTurn:parent.latest.id,receivedAt:delivered.at,content:result!.text,source:current.source}:{})});
  if(!delivered)requireCollection(child.id);
 }
 // Child RPCs yield to native activity. Never publish against the cached owner snapshot.
 assertOwner(await read(root));
 return {receipts,outstanding:[...outstanding]};
}
