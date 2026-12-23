import {openSync,closeSync,readSync,fstatSync,statSync} from 'node:fs';
import {isAbsolute,toNamespacedPath} from 'node:path';
import {validBackendVersion} from './backend-preflight.ts';
import type {CodexGoalCursor} from '../contracts/invocation.ts';
export type {CodexGoalCursor} from '../contracts/invocation.ts';

export const nativeGoalPausedMessage='The native goal is paused; preserve it until the human resumes';
const identity=(stat:{dev:number;ino:number;birthtimeMs:number})=>`${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
const samePath=(left:string,right:string)=>process.platform==='win32'
 ?toNamespacedPath(left).toLowerCase()===toNamespacedPath(right).toLowerCase():left===right;

/** Only the native user-goal envelope supplies authority; lifecycle reports do not. */
function goalInput(row:any){
 const item=row?.payload,meta=item?.internal_chat_message_metadata_passthrough;
 if(row?.type!=='response_item'||row.metadata?.client_authored!==false||!Number.isSafeInteger(row.metadata.user_input_order)
  ||row.metadata.user_input_order<0||item?.type!=='message'||item.role!=='user'||typeof item.id!=='string'||!item.id
  ||!Array.isArray(item.content)||item.content.length!==1||item.content[0]?.type!=='input_text'||typeof item.content[0].text!=='string'
  ||meta?.content_item_kinds?.length!==1||meta.content_item_kinds[0]!=='user.goal'||meta.content_item_metadata?.length!==1
  ||meta.content_item_metadata[0]?.provenance?.type!=='harness'||meta.content_item_metadata[0].provenance.hook!==false)return;
 const envelope=/^<codex_internal_context source="user_goal">\r?\n([\s\S]*)\r?\n<\/codex_internal_context>$/.exec(item.content[0].text);
 if(!envelope)return;
 const text=envelope[1]!.trim(),set=/^User set the goal: ("(?:[^"\\]|\\.)*")(?:\r?\nUser set goal status: "(active|paused|blocked|usageLimited|budgetLimited|complete)"\.)?$/.exec(text);
 if(set){const objective=JSON.parse(set[1]!);if(typeof objective==='string'&&objective.trim())return {id:item.id,text:objective,...(set[2]?{paused:set[2]!=='active'}:{})};}
 const status=/^User set goal status: "(active|paused|blocked|usageLimited|budgetLimited|complete)"\.$/.exec(text);
 if(status)return {id:item.id,text:status[1]==='active'?'resume':'pause',paused:status[1]!=='active'};
 if(text==='User cleared the goal.')return {id:item.id,text:'clear goal',paused:true,clear:true};
}

/** Incremental complete-line reads, fenced to the recorded native file and session. */
export function readCodexGoalInput(source:{id:string;path:string},cursor:CodexGoalCursor|undefined,afterMessage?:string,visit?:(row:unknown)=>void){
 if(!isAbsolute(source.path))throw Error('Native Codex goal journal path is unavailable');
 const fd=openSync(source.path,'r');
 try{
  const stat=fstatSync(fd),fileIdentity=identity(stat);
  if(cursor&&(cursor.session!==source.id||!samePath(cursor.path,source.path)||cursor.identity!==fileIdentity||!Number.isSafeInteger(cursor.offset)||cursor.offset<0||cursor.offset>stat.size))
   throw Error('Native Codex goal journal identity changed');
  const headerParts:Buffer[]=[];let position=0,header:any;
  while(position<stat.size){
   const buffer=Buffer.alloc(Math.min(4096,stat.size-position)),count=readSync(fd,buffer,0,buffer.length,position);
   if(!count)throw Error('Native Codex goal journal made no read progress');
   const bytes=buffer.subarray(0,count),end=bytes.indexOf(10);headerParts.push(end<0?bytes:bytes.subarray(0,end));position+=count;
   if(end>=0){header=JSON.parse(Buffer.concat(headerParts).toString('utf8'));break;}
  }
  if(!header)return {events:[],cursor}; // The provider is still persisting its header.
  if(header.type!=='session_meta'||header.payload?.id!==source.id||!validBackendVersion(header.payload.cli_version))
   throw Error('Native Codex goal journal session identity is invalid');
  let offset=cursor?.offset??0,bytes=Buffer.alloc(0),messageOffset:number|undefined;
  const events:{id:string;text:string;paused?:boolean;clear?:boolean;cursor:CodexGoalCursor}[]=[];
  for(let from=offset;from<stat.size;){
   const chunk=Buffer.alloc(Math.min(1024*1024,stat.size-from)),count=readSync(fd,chunk,0,chunk.length,from);
   if(!count)throw Error('Native Codex goal journal made no read progress');
   from+=count;bytes=Buffer.concat([bytes,chunk.subarray(0,count)]);let end;
   while((end=bytes.indexOf(10))>=0){
    const line=bytes.subarray(0,end);offset+=end+1;bytes=bytes.subarray(end+1);
    if(!line.toString('utf8').trim())continue;
    const row=JSON.parse(line.toString('utf8'));
    visit?.(row);
    if(afterMessage&&row.type==='response_item'&&row.payload?.role==='user'
     &&(row.payload.id===afterMessage||row.metadata?.retained_source?.id?.message_id===afterMessage))messageOffset=offset;
    const input=goalInput(row);
    if(input)events.push({...input,id:`codex-goal:${source.id}:${input.id}`,cursor:{session:source.id,path:source.path,identity:fileIdentity,offset}});
   }
  }
  if(identity(statSync(source.path))!==fileIdentity)throw Error('Native Codex goal journal file changed while reading');
  return {events,messageOffset,cursor:{session:source.id,path:source.path,identity:fileIdentity,offset}};
 }finally{closeSync(fd);}
}
