import type {CodexNotification} from './codex-connection.ts';
import {instructionRoot,readInstructionResource,instructionResourceContents,type InstructionSnapshot} from '../contracts/engineering-skills.ts';
import type {CodexFamilyThread} from './codex-family.ts';

/** Transient native observations; only the collector's acknowledged turns and verified family can publish. */
export function codexResourceReads(root:string,binding:{invocation:string;snapshot:InstructionSnapshot}){
 instructionRoot(binding.snapshot);
 const acknowledged=new Set<string>(),turns=new Map<string,{id:string;root?:string;retired:Set<string>;terminal:boolean}>();
 const pending=new Map<string,ReturnType<typeof readInstructionResource>>();
 const finished=new Set<string>();
 const reads=new Map<string,{thread:string;turn:string;rootTurn?:string;toolCallId:string;path:string;revision:string;sha256:string}>();
 return {acknowledge(turn:string){if(!turn)throw Error('Resource evidence requires an acknowledged native turn');acknowledged.add(turn);},
  accept(event:CodexNotification){
   const params=event.params as any,thread=params?.threadId;
   if(typeof thread!=='string'||!thread)return;
   if(event.method==='turn/started'){
    const id=params.turn?.id,previous=turns.get(thread);
    if(typeof id!=='string'||!id||previous?.id===id||previous?.retired.has(id))return;
    const retired=previous?.retired??new Set<string>();if(previous)retired.add(previous.id);
    turns.set(thread,{id,root:thread===root?id:params.turn.rootTurnId,retired,terminal:false});return;
   }
   const turn=turns.get(thread),id=event.method==='turn/completed'?params.turn?.id:params.turnId;
   if(!turn||turn.id!==id||turn.terminal)return;
   if(event.method==='turn/completed'){turn.terminal=true;return;}
   const item=params.item;
   if(!['item/started','item/completed'].includes(event.method)||item?.type!=='mcpToolCall'||item.server!=='herdr_factory'
    ||item.tool!=='factory-read_instructions'||typeof item.id!=='string'||!item.id.trim())return;
   const key=`${thread}:${turn.id}:${item.id}`;
   if(event.method==='item/started'){
    if(pending.has(key)||finished.has(key))return;
    try{pending.set(key,readInstructionResource(binding.snapshot,item.arguments?.path));}catch{/* An unavailable source cannot qualify. */}
    return;
   }
   if(finished.has(key))return;finished.add(key);
   const expected=pending.get(key);if(!expected)return;pending.delete(key);
   if(item.status!=='completed'||item.error!=null||(item.result?.isError!==undefined&&item.result.isError!==false))return;
   const content=item.result?.content;
   if(!Array.isArray(content)||content.length!==1||content[0]?.type!=='text'||typeof content[0].text!=='string')return;
   if(instructionResourceContents(expected,content[0].text)===undefined)return;
   const {path,revision,sha256}=expected;
   reads.set(key,{thread,turn:turn.id,rootTurn:turn.root,toolCallId:key,path,revision,sha256});
  },evidence(family:readonly CodexFamilyThread[]){
   const members=new Set([root,...family.map(child=>child.id)]);
   return {invocation:binding.invocation,root,snapshotRevision:binding.snapshot.revision,
    reads:[...reads.values()].filter(read=>members.has(read.thread)&&typeof read.rootTurn==='string'&&acknowledged.has(read.rootTurn)),
    scope:'Observed complete captured-resource returns only; method execution requires separate evidence.'};
  }};
}
