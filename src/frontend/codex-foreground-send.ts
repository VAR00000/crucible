import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {closeSync,existsSync,fstatSync,mkdirSync,openSync,readFileSync,readSync,statSync,type Stats} from 'node:fs';
import {dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {connectCodex,DEFER_CODEX_SERVER_REQUEST,type CodexConnection} from '../agents/codex-connection.ts';
import {readCodexGoalInput,type CodexGoalCursor} from '../agents/codex-goal-input.ts';
import {publishInvocationArtifact} from '../contracts/invocation-input.ts';
import {isNativeSessionUuid} from '../agents/native-model.ts';
import type {NativeBinding} from './native-tools.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {FactoryStore} from '../store.ts';
import {defaultHerdrCorePath} from '../agents/herdr-core-path.ts';

interface SendRequest {intake:string;session:string;id:string;text:string}
interface Attempt {intake:string;sha256:string;boundary:CodexGoalCursor}
type Scope=Pick<SendRequest,'id'|'session'>;
type SendResult=Scope&({status:'accepted';turn:string;item:string}|{status:'pending'|'timed-out';reason:string});
type TextInput={type?:string;text?:string}[];
type QueuePage={data:{clientUserMessageId:string;input:TextInput}[];nextCursor?:string|null};
type Server=Required<NonNullable<NativeBinding['codexServer']>>;

const sessionId=(value:string)=>/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const sameRequestId=(observed:unknown,id:string)=>typeof observed==='string'&&observed.toLowerCase()===id.toLowerCase();
const exactText=(input:TextInput|undefined,text:string,type='text')=>Array.isArray(input)&&input.length===1&&
 input[0]?.type===type&&input[0].text===text;
const execute=promisify(execFile);
const inputHold='The native turn is waiting on an approval or user input.';
const unsuccessfulTurn='The last native turn did not complete successfully.';
const goalOnHold='The native goal is on hold.';
const nativeStateUnavailable='Native approval and pause state is unavailable.';

async function readForegroundScreen(terminal:string):Promise<string|undefined>{
 const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
 const {stdout}=await execute(core,['read','--json',terminal],{windowsHide:true,timeout:3000,maxBuffer:2*1024*1024});
 const screen=JSON.parse(stdout);
 if(screen.complete===true&&screen.how==='screen'&&typeof screen.text==='string')return screen.text;
}

function foregroundBinding(store:FactoryStore,state:string,{intake,session}:SendRequest){
 const native=store.intake(intake).native,owner=native?.owner,journal=native?.codexJournal,source=native?.codexSession;
 if(native?.backend?.cli!=='codex'||native.session!==session||!owner?.terminal||!owner.inputReady||owner.retiring||
  journal?.owner!==owner.token||journal.session!==session||!isNativeSessionUuid(journal.intake)||source?.id!==session)return;
 const directory=join(state,'native',journal.intake),bindingFile=join(directory,'binding.json'),readyFile=join(directory,'foreground-ready.json');
 if(!existsSync(bindingFile)||!existsSync(readyFile))return;
 const binding=JSON.parse(readFileSync(bindingFile,'utf8')) as NativeBinding&{terminal?:string};
 const ready=JSON.parse(readFileSync(readyFile,'utf8')),server=binding.codexServer;
 if(binding.initializing||binding.backend?.cli!=='codex'||binding.intake!==intake||binding.session!==session||binding.terminal!==owner.terminal||
  binding.pid!==owner.pid||binding.identity!==owner.identity||binding.token!==owner.token||ready.session!==session||ready.terminal!==owner.terminal||
  !server?.endpoint||!server.token)return;
 return {owner,terminal:owner.terminal,source,server:server as Server,journalPath:join(directory,'codex-events.jsonl'),
  held:native.codexGoalPaused||native.temporalControl?.kind==='pause'||native.temporalControl?.kind==='cancel'};
}

type Foreground=NonNullable<ReturnType<typeof foregroundBinding>>;

function runningForeground(store:FactoryStore,state:string,request:SendRequest){
 const binding=foregroundBinding(store,state,request);
 if(binding&&processIdentity(binding.owner.pid)===binding.owner.identity&&processIdentity(binding.server.pid)===binding.server.identity)return binding;
}

function admitsSend(expected:Foreground,current:Foreground|undefined):current is Foreground{
 return !!current&&!current.held&&current.owner.token===expected.owner.token&&current.owner.pid===expected.owner.pid&&
  current.owner.identity===expected.owner.identity&&current.terminal===expected.terminal&&current.journalPath===expected.journalPath&&
  current.source.path===expected.source.path&&current.server.pid===expected.server.pid&&current.server.token===expected.server.token&&
  current.server.endpoint===expected.server.endpoint&&current.server.identity===expected.server.identity;
}

async function nativeThreadState(rpc:CodexConnection,session:string){
 const {thread}=await rpc.request<{thread:{id:string;status:{type:string;activeFlags?:string[]}}}>(
  'thread/read',{threadId:session,includeTurns:false});
 if(thread?.id!==session||!['active','idle'].includes(thread.status?.type))return {hold:'The native thread is unavailable.'};
 if(thread.status.type==='active'&&thread.status.activeFlags?.length!==0)return {hold:inputHold};
 return {idle:thread.status.type==='idle'};
}

async function nativeIdleHold(rpc:CodexConnection,session:string,deferUnsettled=false):Promise<string|undefined>{
 // History sampled before observing idle can still describe the preceding turn.
 const {data}=await rpc.request<{data:{status:string}[]}>('thread/turns/list',
  {threadId:session,sortDirection:'desc',limit:1,itemsView:'notLoaded'});
 const latest=data[0];
 if(latest?.status==='inProgress')return deferUnsettled?undefined:'The native turn status has not settled. Recheck with the same request ID.';
 if(latest&&latest.status!=='completed')return unsuccessfulTurn;
}

async function nativeGoalHold(rpc:CodexConnection,session:string):Promise<string|undefined>{
 const {goal}=await rpc.request<{goal?:{status:string}|null}>('thread/goal/get',{threadId:session});
 if(goal&&!['active','complete'].includes(goal.status))return goalOnHold;
}

async function nativeHoldDuringRefresh(rpc:CodexConnection,session:string,readTerminalHold:()=>Promise<string|undefined>):Promise<string|undefined>{
 const terminalHold=await readTerminalHold();
 if(terminalHold)return terminalHold;
 const first=await nativeThreadState(rpc,session);
 const firstHold=first.idle?await nativeIdleHold(rpc,session,true):first.hold;
 const refreshedTerminalHold=await readTerminalHold();
 if(refreshedTerminalHold||firstHold)return refreshedTerminalHold??firstHold;
 // The screen read crosses a process boundary. Query native holds after it returns.
 const goalHold=await nativeGoalHold(rpc,session);
 if(goalHold)return goalHold;
 const current=await nativeThreadState(rpc,session);
 if(!current.idle)return current.hold;
 const idleHold=await nativeIdleHold(rpc,session);
 // Idle history can settle while a terminal-only safety stop becomes visible.
 const finalTerminalHold=await readTerminalHold();
 if(finalTerminalHold||idleHold)return finalTerminalHold??idleHold;
 // Recheck native state after the terminal refreshes used to settle the turn.
 for(let refresh=0;refresh<2;refresh++){
  const goalHold=await nativeGoalHold(rpc,session);
  if(goalHold)return goalHold;
  const thread=await nativeThreadState(rpc,session);
  if(!thread.idle)return thread.hold;
  const hold=await nativeIdleHold(rpc,session);
  if(hold||refresh===1)return hold;
  const screenHold=await readTerminalHold();
  if(screenHold)return screenHold;
 }
}

async function nativeHold(rpc:CodexConnection,session:string,readTerminalHold:()=>Promise<string|undefined>):Promise<string|undefined>{
 const earlierHold=await nativeHoldDuringRefresh(rpc,session,readTerminalHold);
 if(earlierHold)return earlierHold;
 const terminalHold=await readTerminalHold();
 if(terminalHold)return terminalHold;
 const thread=await nativeThreadState(rpc,session);
 const turnHold=thread.idle?await nativeIdleHold(rpc,session):thread.hold;
 if(turnHold)return turnHold;
 return nativeGoalHold(rpc,session);
}

function observerDiagnosticVersion(path:string):string|undefined{
 // Each report atomically replaces the file, including repeated identical errors.
 // A retained read handle would prevent that replacement on Windows.
 const file=statSync(path,{bigint:true,throwIfNoEntry:false});
 if(file)return `${file.dev}:${file.ino}:${file.mtimeNs}:${file.ctimeNs}`;
}

function readJournalTail(path:string,start:Stats):string{
 const fd=openSync(path,'r');
 try{
  const current=fstatSync(fd);
  if(current.dev!==start.dev||current.ino!==start.ino||current.size<start.size)throw Error('Native journal changed');
  const length=current.size-start.size;
  if(length===0)return '';
  const tail=Buffer.alloc(length);
  if(readSync(fd,tail,0,length,start.size)!==length||tail.at(-1)!==10)throw Error('Incomplete native journal read');
  return tail.toString('utf8').trimEnd();
 }finally{closeSync(fd);}
}

function journalHold(path:string,start:Stats,session:string):string|undefined{
 const tail=readJournalTail(path,start);
 if(!tail)return;
 for(const line of tail.split('\n')){
  const {method,params}=JSON.parse(line);
  if(params?.threadId!==session)continue;
  if(method==='thread/status/changed'&&params.status?.type==='active'&&params.status.activeFlags?.length!==0)return inputHold;
  if(method==='turn/completed'&&params.turn?.status!=='completed')return unsuccessfulTurn;
  if(method==='thread/goal/updated'&&params.goal&&!['active','complete'].includes(params.goal.status))return goalOnHold;
 }
}

async function queuedMessage(rpc:CodexConnection,{session,id,text}:SendRequest):Promise<boolean>{
 const seen=new Set<string>();
 let cursor:string|undefined;
 do{
  const page:QueuePage=await rpc.request('thread/queue/list',{threadId:session,limit:100,...(cursor?{cursor}:{})});
  if(page.data.some(item=>sameRequestId(item.clientUserMessageId,id)&&exactText(item.input,text)))return true;
  cursor=page.nextCursor??undefined;
  if(!cursor||seen.has(cursor))return false;
  seen.add(cursor);
 }while(true);
}

/** The provider rollout pairs the canonical user item with the client ID in its user_message event. */
function receiptReader(attempt:Attempt,request:SendRequest,scope:Scope){
 const source={id:request.session,path:attempt.boundary.path};
 let cursor=attempt.boundary,previous:{turn:string;item:string}|undefined;
 return ():SendResult|undefined=>{
  let accepted:SendResult|undefined,next=previous;
  const observed=readCodexGoalInput(source,cursor,undefined,(value:unknown)=>{
   const row=value as {type:string;payload?:{type:string;id?:string;role?:string;content?:TextInput;client_id?:string;message?:string};
    metadata?:{retained_source?:{complete?:boolean;id?:{message_id?:string;turn_id?:string;role?:string}}}};
   const payload=row.payload,retained=row.metadata?.retained_source,id=retained?.id;
   if(row.type==='response_item'&&payload?.type==='message'&&payload.role==='user'){
    next=retained?.complete&&id?.role==='user'&&id.message_id&&id.message_id===payload.id&&id.turn_id&&
     exactText(payload.content,request.text,'input_text') ? {turn:id.turn_id,item:id.message_id}:undefined;
   }else if(row.type==='event_msg'&&payload?.type==='user_message'){
    if(next&&sameRequestId(payload.client_id,request.id)&&payload.message===request.text)accepted={...scope,status:'accepted',...next};
    next=undefined;
   }else if(row.type==='event_msg'&&['task_started','task_complete'].includes(payload?.type??''))next=undefined;
  });
  cursor=observed.cursor??cursor;previous=next;
  return accepted;
 };
}

/** An id identifies one submission. Repeating it after dispatch only observes the receipt. */
export async function sendCodexForeground(state:string,request:SendRequest,connect=connectCodex,waitMs=5000,readScreen=readForegroundScreen):Promise<SendResult>{
 const {intake,session,id,text}=request;
 if(!isNativeSessionUuid(intake)||!isNativeSessionUuid(id)||!sessionId(session)||!text.trim())throw Error('Send requires an intake, native session, request UUID and nonempty message.');
 const scope={session,id},pending=(reason:string):SendResult=>({...scope,status:'pending',reason});
 const timedOut=():SendResult=>({...scope,status:'timed-out',reason:'No matching native receipt is available. Recheck with the same request ID.'});
 const directory=join(state,'native','send-attempts'),path=join(directory,id.toLowerCase()+'.json');
 const sha256=createHash('sha256').update(text).digest('hex');
 const retained=():Attempt|undefined=>{
  if(!existsSync(path))return;
  const value=JSON.parse(readFileSync(path,'utf8')) as Attempt;
  if(value.intake!==intake||value.boundary?.session!==session||value.sha256!==sha256)throw Error('This request ID is bound to a different send.');
  return value;
 };
 const attempt=retained();
 let receipt=attempt&&receiptReader(attempt,request,scope);
 const observeReceipt=()=>{
  try{return receipt?.();}catch{return undefined;} // An unreadable rollout cannot confirm an uncertain write.
 };
 const existing=observeReceipt();if(existing)return existing;
 const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
 let rpc:CodexConnection|undefined;
 try{
  const foreground=runningForeground(store,state,request);
  if(!foreground)return attempt?timedOut():pending('The requested foreground is unavailable.');
  if(!attempt&&foreground.held)return pending('The Factory foreground is on hold.');
  try{rpc=await connect({...foreground.server,timeoutMs:4000,serverRequest:async()=>DEFER_CODEX_SERVER_REQUEST});}
  catch{return attempt?timedOut():pending('The native foreground connection is unavailable.');}
  if(!attempt){
   const diagnosticPath=join(dirname(foreground.journalPath),'native-observer-error.json');
   let diagnostic:string|undefined;
   let journalStart:Stats;
   try{
    diagnostic=observerDiagnosticVersion(diagnosticPath);
    journalStart=statSync(foreground.journalPath);
   }
   catch{return pending(nativeStateUnavailable);}
   const readTerminalHold=async()=>{
    const screen=await readScreen(foreground.terminal).catch(()=>undefined);
    if(!screen?.trim())return 'Native terminal safety state is unavailable.';
    const footer=screen.trimEnd().split(/\r?\n/).at(-1)??'';
    if(/Goal stalled\s*\(\/goal resume\)/.test(footer))return 'The native terminal reports Goal stalled.';
   };
   const hold=await nativeHold(rpc,session,readTerminalHold).catch(()=>nativeStateUnavailable);
   if(hold)return pending(hold);
   const current=runningForeground(store,state,request);
   const foregroundChanged='The requested foreground changed or is on hold.';
   if(!admitsSend(foreground,current))return pending(foregroundChanged);
   const goal=store.intake(intake).native?.codexGoalJournal;
   let rollout:ReturnType<typeof readCodexGoalInput>;
   try{rollout=readCodexGoalInput(current.source,goal);}
   catch{return pending('The native rollout is unavailable.');}
   const {cursor:boundary,events}=rollout;
   if(!boundary)return pending('The native rollout is unavailable.');
   if(events.at(-1)?.paused)return pending(goalOnHold);
   const claim={intake,sha256,boundary};
   mkdirSync(directory,{recursive:true});
   // Windows process probes and rollout validation can outlast the prior screen sample.
   const terminalHold=await readTerminalHold();
   if(terminalHold)return pending(terminalHold);
   try{
    // Keep journaled holds that arrive during ownership, rollout or screen validation.
    const recordedHold=journalHold(current.journalPath,journalStart,session);
    if(recordedHold)return pending(recordedHold);
    if(observerDiagnosticVersion(diagnosticPath)!==diagnostic)return pending(nativeStateUnavailable);
   }
   catch{return pending(nativeStateUnavailable);}
   // Refresh local controls and bindings without another Windows process probe.
   if(!admitsSend(current,foregroundBinding(store,state,request)))return pending(foregroundChanged);
   const claimed=publishInvocationArtifact(path,JSON.stringify(claim));
   const observedClaim=claimed?claim:retained();
   if(!observedClaim)return timedOut();
   receipt=receiptReader(observedClaim,request,scope);
   if(claimed)await rpc.request('thread/queue/add',{threadId:session,clientUserMessageId:id,input:[{type:'text',text}]}).catch(()=>{});
  }
  const deadline=performance.now()+waitMs;
  for(;;){
   const accepted=observeReceipt();if(accepted)return accepted;
   if(performance.now()>=deadline)break;
   await delay(100);
  }
  const queued=await queuedMessage(rpc,request).catch(()=>false);
  return observeReceipt()??(queued
   ?pending('The exact message is in the native queue. Recheck with the same request ID.') :timedOut());
 }finally{rpc?.close();store.close();}
}
