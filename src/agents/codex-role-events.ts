import type {ProviderUsage} from './provider-usage.ts';
import type {CodexNotification} from './codex-connection.ts';
import {codexResourceReads} from './codex-resource-reads.ts';
import type {InstructionSnapshot} from '../contracts/engineering-skills.ts';
import type {CodexFamilyThread} from './codex-family.ts';
import type {CodexResultReceipt} from './codex-receipts.ts';
import {isAbsolute} from 'node:path';
import type {TicketCheckTokenBudget} from '../contracts/ticket-need-budget.ts';

export class CodexRoleEvents {
 complete=false;
 error:string|undefined;
 collectionNeeded:string[]|undefined;
 settled:Promise<void>;
 private settle!:()=>void;
 private published=false;
 private previousTurns=new Set<string>();
 private thread:string;
 private emit:(value:Record<string,unknown>)=>void;
 private turn:string|undefined;
 private pending:CodexNotification[]=[];
 private answer:string|undefined;
 private reviewMessages?:string[];
 private children=new Set<string>();
 private activity=0;
 private changes=new Map<string,number>();
 private nativeParents=new Map<string,string>();
 private resources?:ReturnType<typeof codexResourceReads>;
 private progressObserver?: (turn:string)=>void;
 private budget?:TicketCheckTokenBudget;
 private usage?:ProviderUsage;
 constructor(thread:string,emit:(value:Record<string,unknown>)=>void,rulingReview=false,budget?:TicketCheckTokenBudget,usage?:ProviderUsage){
  this.thread=thread;this.emit=emit;this.settled=new Promise(resolve=>{this.settle=resolve;});
  this.budget=budget;this.usage=usage;
  if(rulingReview)this.reviewMessages=[];
 }
 observeResources(binding:{invocation:string;snapshot:InstructionSnapshot}):void{
  if(this.resources||this.turn||this.activity)throw Error('Captured resource observation must precede native role activity');
  this.resources=codexResourceReads(this.thread,binding);
 }
 resourceEvidence(family:readonly CodexFamilyThread[]){return this.resources?.evidence(family);}
 observeProgress(observer:(turn:string)=>void):()=>void{
  if(this.progressObserver)throw Error('Codex role progress already has an observer');
  this.progressObserver=observer;
  return ()=>{if(this.progressObserver===observer)this.progressObserver=undefined;};
 }
 requireCollection(children:string[]):void{
  if(this.error)throw Error(this.error);
  if(!this.turn||this.published)throw Error('Codex role cannot change collection after publication or failure');
  if(!children.length)return;
  this.complete=false;this.collectionNeeded=[...new Set([...(this.collectionNeeded??[]),...children])];
 }
 publish(receipts:readonly CodexResultReceipt[]=[]):void{
  if(this.published)return;
  if(!this.complete||this.error||!this.answer||!this.turn)throw Error('Codex role result is not ready for publication');
  const collected=receipts.filter(receipt=>receipt.state==='collected'),seen=new Set<string>();
  this.budget?.finish();
  for(const receipt of receipts){
   if(receipt.state==='uncollected')throw Error('Codex child result still requires collection');
   if(receipt.state!=='collected')continue;
   const key=receipt.child+':'+receipt.turn;
   if(!receipt.child||receipt.child===this.thread||!receipt.parent||!receipt.turn||!receipt.actor||!receipt.parentTurn
    ||!Number.isFinite(receipt.receivedAt)||!receipt.content?.trim()||!receipt.source||!isAbsolute(receipt.source)||seen.has(key))
    throw Error('Collected Codex child report provenance is unavailable');
   seen.add(key);
  }
  for(const receipt of collected)this.emit({type:'assistant.message',provider:'codex',agentId:receipt.child,threadId:receipt.child,
   parentThreadId:receipt.parent,turnId:receipt.turn,data:{content:receipt.content,nativeReceipt:{actor:receipt.actor,parentTurn:receipt.parentTurn,
    receivedAt:receipt.receivedAt,source:receipt.source}}});
  this.emit({type:'assistant.message',provider:'codex',threadId:this.thread,turnId:this.turn,data:{content:this.answer,
   ...(this.reviewMessages?{reviewMessages:this.reviewMessages}:{})}});this.published=true;
 }
 get resultText():string|undefined{return this.answer;}
 get activityRevision():number{return this.activity;}
 familyChanged(since:number,family:{id:string;parent:string}[]):boolean{
  const members=new Set([this.thread,...family.map(child=>child.id)]);
  // New native threads invalidate observation only; the next family read validates ancestry.
  const descendants=new Map<string,string[]>();
  for(const [child,parent] of this.nativeParents){const list=descendants.get(parent)??[];list.push(child);descendants.set(parent,list);}
  for(const parent of members)for(const child of descendants.get(parent)??[])members.add(child);
  return [...members].some(id=>(this.changes.get(id)??0)>since);
 }
 /** Ends a finished or provider-limited root turn so the same thread can take a follow-up turn (format reminder, continue after a wait). */
 beginFollowUp():void{
  if(this.published||!this.turn||this.collectionNeeded)throw Error('Codex role has no finished turn to follow up');
  this.previousTurns.add(this.turn);
  this.turn=undefined;this.answer=undefined;this.complete=false;this.error=undefined;this.pending=[];
  this.settled=new Promise(resolve=>{this.settle=resolve;});
 }
 beginCollection():string[]{
  if(!this.collectionNeeded?.length||this.error||this.complete||!this.turn)throw Error('Codex role has no pending child collection');
  const children=[...this.collectionNeeded];this.previousTurns.add(this.turn);
  this.turn=undefined;this.answer=undefined;this.collectionNeeded=undefined;this.pending=[];
  this.settled=new Promise(resolve=>{this.settle=resolve;});return children;
 }
 startUsage():void{this.usage?.beginCodex();}
 bindTurn(turn:string):void{
  if(!turn||this.previousTurns.has(turn)||this.turn&&this.turn!==turn)throw Error('Codex role turn identity has changed');
  this.turn=turn;this.usage?.bindCodex(this.thread,turn);this.resources?.acknowledge(turn);const pending=this.pending;this.pending=[];
  for(const event of pending)this.accept(event);
 }
 accept(event:CodexNotification):void{
  if(!this.published)this.resources?.accept(event);
  const params=event.params as any;
  if(['thread/started','thread/status/changed','turn/started','turn/completed','item/started','item/completed'].includes(event.method)){
   const id=event.method==='thread/started'?params?.thread?.id:params?.threadId;
   if(typeof id==='string'){
    this.changes.set(id,++this.activity);
    if(event.method==='thread/started'){
     const parent=params.thread.parentThreadId??params.thread.source?.subAgent?.thread_spawn?.parent_thread_id;
     if(typeof parent==='string')this.nativeParents.set(id,parent);
    }
   }
  }
  if(['thread/tokenUsage/updated','item/started','item/completed'].includes(event.method)&&this.usage){
   let id=params?.threadId;
   const visited=new Set<string>();
   while(typeof id==='string'&&id!==this.thread&&!visited.has(id)){
    visited.add(id);id=this.nativeParents.get(id);
   }
   if(id===this.thread){
    if(event.method==='thread/tokenUsage/updated')this.usage.codex(params);
    else this.usage.codexItem(params,event.method==='item/completed');
   }
  }
  if(params?.threadId!==this.thread)return;
  if(event.method==='thread/tokenUsage/updated')this.budget?.observe(this.thread,params.tokenUsage?.total?.totalTokens);
  if(!this.published&&!this.error&&this.turn&&(this.complete||this.collectionNeeded)&&event.method==='turn/started'
   &&typeof params.turn?.id==='string'&&params.turn.id!==this.turn&&!this.previousTurns.has(params.turn.id)){
   this.complete=false;this.error='Native owner activity changed before result publication';this.settle();return;
  }
  if(this.complete||this.error||this.collectionNeeded||!['item/completed','turn/completed'].includes(event.method))return;
  if(!this.turn){this.pending.push(event);return;}
  const turn=event.method==='turn/completed'?params.turn?.id:params.turnId;
  if(turn!==this.turn)return;
  if(event.method==='item/completed'){this.item(params.item);this.progressObserver?.(turn);return;}
  if(!params.turn||!Array.isArray(params.turn.items))throw Error('Invalid Codex role completion');
  if(params.turn.status!=='completed'){
   this.error=String(params.turn.error?.message??`Codex role turn ${params.turn.status}`);this.settle();return;
  }
  for(const item of params.turn.items)this.item(item);
  if(this.reviewMessages)this.reviewMessages=params.turn.items.filter((item:any)=>item.type==='agentMessage'&&
   typeof item.text==='string'&&item.text.trim()).map((item:any)=>item.text);
  if(this.children.size){this.collectionNeeded=[...this.children];this.settle();return;}
  if(!this.answer){this.error='Codex role completed without a final answer';this.settle();return;}
  this.complete=true;this.settle();
 }
 private item(item:any):void{
  if(!item||typeof item.type!=='string')throw Error('Invalid Codex role item');
  this.answer=item.type==='agentMessage'&&(item.phase==null||item.phase==='final_answer')
   &&typeof item.text==='string'&&item.text.trim()?item.text:undefined;
  if(item.type!=='collabAgentToolCall'||item.senderThreadId!==this.thread)return;
  if(!Array.isArray(item.receiverThreadIds)||!item.agentsStates)throw Error('Invalid Codex native child observation');
  for(const child of item.receiverThreadIds){
   if(typeof child!=='string'||!child||child===this.thread)throw Error('Invalid Codex native child identity');
   if(['spawnAgent','sendInput','resumeAgent','followupTask','sendMessage'].includes(item.tool)){
    this.children.add(child);
    if(!this.nativeParents.has(child))this.nativeParents.set(child,this.thread);
   }
   if(!this.children.has(child))continue;
   const status=item.agentsStates[child]?.status;
   if(['interrupted','completed','errored','shutdown','notFound'].includes(status))this.children.delete(child);
  }
 }
}
