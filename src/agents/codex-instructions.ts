import {openSync,closeSync,readSync,fstatSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import type {CodexNotification} from './codex-connection.ts';
import {nativeAgentPrompt} from '../contracts/engineering-skills.ts';
import {validBackendVersion} from './backend-preflight.ts';
import type {FactoryStore,Intake,NativeFrontend} from '../store.ts';
import {realIdentity} from '../platform/path-identity.ts';

const identity=(stat:{dev:number;ino:number;birthtimeMs:number})=>`${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
export interface CodexInstructionSource {session:string;path:string;start:number;identity:string}
export interface CodexInstructionCheckpoint {id:string;sha256:string}
export interface CodexInstructionEvidence {
 session:string;turn:string;event:string;observed:{id:string;timestamp:string};text:string;transport:'developerInstructions'|'additionalContext'|'factoryInjection';
 source:{path:string;offset:number;proofOffset:number;turn:string;sha256:string;checkpoint?:string;acknowledgedAfter?:number};
}
export function codexInstructionBoundary(path:string){
 const stat=statSync(path);return {offset:stat.size,identity:identity(stat)};
}

function header(fd:number){
 const parts:Buffer[]=[];let offset=0;
 for(;;){
  const buffer=Buffer.alloc(4096),count=readSync(fd,buffer,0,buffer.length,offset);
  if(!count)return;
  const bytes=buffer.subarray(0,count),end=bytes.indexOf(10);parts.push(end<0?bytes:bytes.subarray(0,end));
  if(end>=0)return JSON.parse(Buffer.concat(parts).toString('utf8'));
  offset+=count;
 }
}

// Only Windows paths ignore case.

export function readCodexResumeRollout(path:string,session:string,cwd:string,prefix?:{identity:string;bytes:number;sha256:string}){
 const fd=openSync(path,'r');
 try{
  const row=header(fd),metadata=row?.payload;
  if(row?.type!=='session_meta'||metadata?.id!==session||!validBackendVersion(metadata.cli_version)||
    typeof metadata.cwd!=='string'||realIdentity(metadata.cwd)!==realIdentity(cwd))
   throw Error('Native Codex rollout identity does not match the required thread and workspace');
  const before=fstatSync(fd),sha=createHash('sha256'),prefixSha=prefix&&createHash('sha256'),buffer=Buffer.alloc(64*1024);
  if(prefix&&(prefix.identity!==identity(before)||!Number.isSafeInteger(prefix.bytes)||prefix.bytes<1||prefix.bytes>before.size))
   throw Error('Native Codex rollout no longer contains the previously bound history');
  let bytes=0;
  while(bytes<before.size){
   const seen=readSync(fd,buffer,0,Math.min(buffer.length,before.size-bytes),bytes);
   if(!seen)throw Error('Native Codex rollout was truncated while reading it');
   sha.update(buffer.subarray(0,seen));
   if(prefix&&bytes<prefix.bytes)prefixSha!.update(buffer.subarray(0,Math.min(seen,prefix.bytes-bytes)));
   bytes+=seen;
  }
  const after=statSync(path);
  if(identity(before)!==identity(after)||before.size!==after.size||before.mtimeMs!==after.mtimeMs)
   throw Error('Native Codex rollout changed while reading it');
  if(prefix&&prefixSha!.digest('hex')!==prefix.sha256)throw Error('Native Codex rollout no longer contains the previously bound history');
  return {identity:identity(before),bytes,sha256:sha.digest('hex')};
 }finally{closeSync(fd);}
}

/** Native context plus current-turn output is observation, never new authority. */
export function codexInstructionObserver(factory:{context():{intake:Intake};store:Pick<FactoryStore,'updateIntake'>},source:CodexInstructionSource){
 const initial=factory.context(),owner=initial.intake.native?.owner?.token;
 const current=()=>{
  const value=factory.context(),native=value.intake.native;
  if(!owner||native?.owner?.token!==owner||native.backend?.cli!=='codex'||native.session!==source.session
   ||native.codexSession?.id!==source.session||native.codexSession.path!==source.path)
   throw Error('Native Codex instruction source ownership changed');
  return value;
 };
 let expected:{revision:string;prompt:string}|undefined;
 const retain=(evidence:CodexInstructionEvidence|undefined)=>{
  const {intake}=current();
  const snapshot=intake.native?.suppliedInstructions;
  let value:NativeFrontend['loadedInstructions'];
  if(snapshot&&evidence){
   if(expected?.revision!==snapshot.revision)expected={revision:snapshot.revision,prompt:nativeAgentPrompt(snapshot).trim()};
   const {text,...observed}=evidence;
   value={...observed,owner:owner!,revision:text.trim()===expected.prompt?snapshot.revision:undefined};
  }
  if(JSON.stringify(intake.native!.loadedInstructions)!==JSON.stringify(value))
   factory.store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,loadedInstructions:value}});
 };
 return codexInstructionJournal(source,{validate:current,publish:retain});
}

/** Shared native journal reader; callers retain only hashes/offsets, never prompt text. */
export function codexInstructionJournal(source:CodexInstructionSource,options:{validate:()=>unknown;publish:(value:CodexInstructionEvidence|undefined)=>void;applicationAssignment?:boolean}){
 if(!isAbsolute(source.path)||!Number.isSafeInteger(source.start)||source.start<0)throw Error('Invalid native Codex instruction source boundary');
 options.validate();
 let offset=source.start,partial:Buffer[]=[],verified=false,closed=false,pending=true,failure:unknown,turn:string|undefined;
 let guidanceFloor=source.start,lineStart=source.start;
 let journalTurn:{id:string;start:number;proof:number;responses:Set<string>}|undefined;
 let injection:(CodexInstructionCheckpoint&{after?:number;blocked:Set<string>})|undefined;
 const seen=new Set<string>();
 let guidance:{text:string;event:string;timestamp:string;offset:number;turn:string;transport:CodexInstructionEvidence['transport'];checkpoint?:string}|undefined;
 const publish=options.publish;
 const retain=()=>{
  options.validate();
  if(!turn||journalTurn?.id!==turn||!guidance||!journalTurn.proof||guidance.transport==='additionalContext'&&!seen.has(guidance.turn)){publish(undefined);return;}
  if(injection&&injection.after===undefined||guidance.transport==='factoryInjection'&&(!injection||injection.id!==guidance.checkpoint
   ||injection.after===undefined||journalTurn.start<injection.after||injection.blocked.has(turn))){publish(undefined);return;}
  publish({text:guidance.text,transport:guidance.transport,session:source.session,turn,
   event:guidance.event,observed:{id:guidance.event,timestamp:guidance.timestamp},
   source:{path:source.path,offset:guidance.offset,proofOffset:journalTurn.proof,turn:guidance.turn,sha256:createHash('sha256').update(guidance.text).digest('hex'),
    ...(guidance.checkpoint?{checkpoint:guidance.checkpoint,acknowledgedAfter:injection!.after}:{})}});
 };
 const consume=(row:any,at:number,from:number)=>{
  const item=row.payload;
  if(row.type==='session_meta'&&(item?.id!==source.session||!validBackendVersion(item.cli_version)))
   throw Error('Native Codex instruction session identity changed');
  if(row.type==='compacted'){guidance=undefined;if(journalTurn)journalTurn.proof=0;return;}
  if(row.type==='turn_context'){
   if(typeof item?.turn_id!=='string'||!item.turn_id)journalTurn=undefined;
   else if(journalTurn?.id!==item.turn_id)journalTurn={id:item.turn_id,start:from,proof:0,responses:new Set()};
   return;
  }
  if(row.type!=='response_item')return;
  const meta=item?.internal_chat_message_metadata_passthrough,kinds=meta?.content_item_kinds;
  if(item?.type==='message'&&item.role==='developer'&&Array.isArray(kinds)){
   if(from<guidanceFloor)return;
   // Fresh native injected records omit retained metadata. The prepared nonce
   // and acknowledged producer bind this context; explicit client data stays excluded.
   if(injection&&(row.metadata?.client_authored===undefined||row.metadata.client_authored===false)
    &&typeof meta.turn_id==='string'&&typeof meta.create_time==='number'&&Number.isFinite(meta.create_time)){
    const prefix=`<herdr-factory-guidance id="${injection.id}">\n`,suffix='\n</herdr-factory-guidance>';
    for(let index=0;index<kinds.length;index++){
     const part=item.content?.[index];
     if(kinds[index]!=='unknown'||meta.content_item_metadata?.[index]?.provenance!==undefined||part?.type!=='input_text'
      ||typeof part.text!=='string'||!part.text.startsWith(prefix)||!part.text.endsWith(suffix))continue;
     const text=part.text.slice(prefix.length,-suffix.length);
     if(createHash('sha256').update(text).digest('hex')!==injection.sha256)continue;
     guidance={text,transport:'factoryInjection',checkpoint:injection.id,event:`codex:${source.session}:instructions:${at}`,
      timestamp:new Date(meta.create_time*1000).toISOString(),offset:at,turn:meta.turn_id};
     if(journalTurn)journalTurn.proof=0;
    }
   }
   if(kinds.includes('model.base_instructions')){guidance=undefined;if(journalTurn)journalTurn.proof=0;}
   if(kinds.includes('generic.developer_instructions')){
    guidance=undefined;if(journalTurn)journalTurn.proof=0;
    const index=kinds.indexOf('generic.developer_instructions'),part=item.content?.[index],provenance=meta.content_item_metadata?.[index]?.provenance;
    if(row.metadata?.client_authored!==true&&kinds.lastIndexOf('generic.developer_instructions')===index
     &&part?.type==='input_text'&&typeof part.text==='string'&&provenance?.type==='developer_instructions'
     &&provenance.from_additional_requirements===false&&typeof meta.turn_id==='string'
     &&typeof meta.create_time==='number'&&Number.isFinite(meta.create_time)){
     guidance={text:part.text,transport:'developerInstructions',event:`codex:${source.session}:instructions:${at}`,timestamp:new Date(meta.create_time*1000).toISOString(),offset:at,turn:meta.turn_id};
    }
   }
   const kind='additional_content.herdr-factory-assignment';
   if(options.applicationAssignment&&kinds.includes(kind)){
    guidance=undefined;if(journalTurn)journalTurn.proof=0;
    const index=kinds.indexOf(kind),part=item.content?.[index],provenance=meta.content_item_metadata?.[index]?.provenance;
    const prefix='<herdr-factory-assignment>',suffix='</herdr-factory-assignment>';
    if(kinds.lastIndexOf(kind)===index&&row.metadata?.client_authored!==true&&part?.type==='input_text'&&typeof part.text==='string'
     &&part.text.startsWith(prefix)&&part.text.endsWith(suffix)&&provenance?.type==='harness'&&provenance.hook===false
     &&typeof meta.turn_id==='string'&&typeof meta.create_time==='number'&&Number.isFinite(meta.create_time)){
     guidance={text:part.text.slice(prefix.length,-suffix.length),transport:'additionalContext',event:`codex:${source.session}:instructions:${at}`,
      timestamp:new Date(meta.create_time*1000).toISOString(),offset:at,turn:meta.turn_id};
    }
   }
  }
  const retained=row.metadata?.retained_source;
  if(journalTurn&&row.metadata?.client_authored===false&&retained?.complete===true&&retained.id?.turn_id===journalTurn.id
   &&typeof retained.id.message_id==='string'&&retained.id.message_id&&item?.type==='message'&&item.role==='assistant'){
   const fresh=!journalTurn.responses.has(retained.id.message_id);journalTurn.responses.add(retained.id.message_id);
   if(fresh&&!journalTurn.proof&&guidance&&at>guidance.offset)journalTurn.proof=at;
  }
 };
 const refresh=()=>{
  if(closed)return;
  if(!failure&&!pending)try{
   const stat=statSync(source.path);
   if(identity(stat)===source.identity&&stat.size===offset)return; // No new facts to publish or ownership-dependent effects.
  }catch{} // The full read below retains the unavailable evidence and retry state.
  options.validate();if(failure){publish(undefined);throw failure;}
  let fd:number|undefined;
  try{
   fd=openSync(source.path,'r');const stat=fstatSync(fd);
   if(identity(stat)!==source.identity||stat.size<offset)throw Error('Native Codex instruction journal was replaced or truncated');
   if(!verified){
    const row=header(fd);
    if(!row)return; // The native writer may still be persisting its first line.
    if(row.type!=='session_meta'||row.payload?.id!==source.session||!validBackendVersion(row.payload.cli_version))
     throw Error('Native Codex instruction session identity is unavailable');
    verified=true;
   }
   while(offset<stat.size){
    pending=true;
    const buffer=Buffer.alloc(Math.min(stat.size-offset,1024*1024)),count=readSync(fd,buffer,0,buffer.length,offset);
    if(!count)throw Error('Native Codex instruction journal made no read progress');
    const start=offset;offset+=count;const bytes=buffer.subarray(0,count);let begin=0,end:number;
    while((end=bytes.indexOf(10,begin))>=0){
     const part=bytes.subarray(begin,end),line=partial.length?Buffer.concat([...partial,part]):part;partial=[];
     const endAt=start+end+1;
     if(line.length)consume(JSON.parse(line.toString('utf8')),endAt,lineStart);
     lineStart=endAt;
     begin=end+1;
    }
    if(begin<count)partial.push(bytes.subarray(begin));
   }
   if(identity(statSync(source.path))!==source.identity)throw Error('Native Codex instruction journal ownership changed while reading');
  }catch(error){
   pending=true;
   const code=(error as NodeJS.ErrnoException)?.code;
   if(!['ENOENT','EACCES','EBUSY','EMFILE','ENFILE','EIO'].includes(code??''))failure=error;
   try{publish(undefined);}catch{}throw error;
  }
  finally{if(fd!==undefined)closeSync(fd);}
  // A database lock or stale publication must leave valid parsed evidence
  // available for retry, rather than poisoning this provider journal.
  retain();pending=false;
 };
 const invalidate=()=>{
  if(closed)throw Error('Native Codex instruction observation is closed');
  options.validate();const stat=statSync(source.path);
  if(identity(stat)!==source.identity||stat.size<offset)throw Error('Native Codex instruction journal was replaced or truncated');
  guidanceFloor=Math.max(guidanceFloor,stat.size);guidance=undefined;if(journalTurn)journalTurn.proof=0;
  turn=undefined;injection=undefined;pending=true;publish(undefined);
 };
 return {refresh,invalidate,expectInjection(checkpoint:CodexInstructionCheckpoint){
  if(!/^[a-f\d-]{36}$/i.test(checkpoint.id)||!/^[a-f\d]{64}$/.test(checkpoint.sha256))throw Error('Invalid factory instruction checkpoint');
  invalidate();injection={...checkpoint,blocked:new Set()};
 },acknowledgeInjection(id:string){
  if(closed||!injection||injection.id!==id)throw Error('Factory instruction checkpoint acknowledgment does not match');
  options.validate();if(injection.after!==undefined)return injection.after;
  const stat=statSync(source.path);
  if(identity(stat)!==source.identity||stat.size<offset)throw Error('Native Codex instruction journal was replaced or truncated');
  injection.after=stat.size;injection.blocked=new Set(seen);pending=true;
  return injection.after;
 },accept(event:CodexNotification){
  if(closed)return false;const params=event.params as any;if(params?.threadId!==source.session)return false;
  if(event.method==='turn/started'&&typeof params.turn?.id==='string'&&params.turn.id&&!seen.has(params.turn.id)){
   seen.add(params.turn.id);turn=params.turn.id;pending=true;publish(undefined);
  }
  if(['turn/started','turn/completed','item/started','item/completed'].includes(event.method)){refresh();return true;}
  return false;
 },close(){closed=true;}};
}
