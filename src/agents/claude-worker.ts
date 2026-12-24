import type {ClaudeModelUsage,ProviderUsage} from './provider-usage.ts';
import {spawn} from 'node:child_process';
import {closeSync,existsSync,fstatSync,mkdirSync,openSync,readdirSync,readFileSync,readSync,writeFileSync,writeSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {setTimeout as delay} from 'node:timers/promises';
import type {Invocation} from './herdr.ts';
import {RoleProcessKilled,roleKilled} from './role-process.ts';
import type {BackendBinding} from './backend-config.ts';
import {installNativeSkills} from '../contracts/engineering-skills.ts';
import {prepareMvpHooks} from '../guard/mvp-native-hooks.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {workerModelRequest} from './worker-model-observation.ts';
import {codebaseMemoryProviderArgs} from '../memory/codebase-memory.ts';
import {isNativeSessionUuid} from './native-model.ts';
import {FORMAT_REMINDER,roleReminder} from '../checks/role-result.ts';
import {probeTokens,TicketCheckTokenBudget} from '../contracts/ticket-need-budget.ts';
import {realIdentity} from '../platform/path-identity.ts';

export {FORMAT_REMINDER};

// Only Windows paths ignore case.
const samePath=(a:string,b:string)=>{
 try{return realIdentity(a)===realIdentity(b);}catch{return false;}
};

export function claudeConfigDirectory(environment:NodeJS.ProcessEnv=process.env):string{
 return environment.CLAUDE_CONFIG_DIR??join(homedir(),'.claude');
}

/** Claude stores each session at projects/<cwd slug>/<session>.jsonl; long paths use a hashed slug, so fall back to the unique session ID. */
export function claudeTranscriptPath(session:string,cwd:string,environment:NodeJS.ProcessEnv=process.env):string{
 if(!isNativeSessionUuid(session))throw Error('Claude session identity must be a UUID');
 const projects=join(claudeConfigDirectory(environment),'projects'),expected=join(projects,cwd.replace(/[^a-zA-Z0-9]/g,'-'),session+'.jsonl');
 if(existsSync(expected)||!existsSync(projects))return expected;
 for(const entry of readdirSync(projects,{withFileTypes:true})){
  const candidate=join(projects,entry.name,session+'.jsonl');
  if(entry.isDirectory()&&existsSync(candidate))return candidate;
 }
 return expected;
}

/** An alias selects a model family; an explicit ID must match exactly. Nothing is translated across providers. */
export function claudeModelMatches(configured:string,observed:unknown):boolean{
 if(typeof observed!=='string'||!observed)return false;
 if(configured===observed)return true;
 return /^(?:fable|opus|sonnet|haiku)$/.test(configured)&&observed.startsWith(`claude-${configured}-`);
}

/** Incremental reader for the main-thread model and effort evidence, which only the transcript records. */
export class ClaudeTranscript {
 private offset=0;
 private partial='';
 private decoder=new StringDecoder('utf8');
 model:string|undefined;
 effort:string|undefined;
 version:string|undefined;
 cwd:string|undefined;
 readonly path:string;
 readonly session:string;
 constructor(path:string,session:string){this.path=path;this.session=session;}
 capture():void{
  if(!existsSync(this.path))return;
  const fd=openSync(this.path,'r');
  try{
   const size=fstatSync(fd).size;
   if(size<this.offset)throw Error('Claude transcript was truncated or replaced');
   while(this.offset<size){
    const buffer=Buffer.alloc(Math.min(size-this.offset,1024*1024)),count=readSync(fd,buffer,0,buffer.length,this.offset);
    if(count<=0)break;
    this.offset+=count;this.partial+=this.decoder.write(buffer.subarray(0,count));
   }
  }finally{closeSync(fd);}
  const end=this.partial.lastIndexOf('\n');if(end<0)return;
  const lines=this.partial.slice(0,end);this.partial=this.partial.slice(end+1);
  for(const line of lines.split('\n')){
   if(!line.trim())continue;
   let row;try{row=JSON.parse(line);}catch{continue;}
   if(row.sessionId!==undefined&&row.sessionId!==this.session)throw Error('Claude transcript belongs to another session');
   if(typeof row.version==='string')this.version??=row.version;
   if(typeof row.cwd==='string')this.cwd??=row.cwd;
   if(row.type==='assistant'&&row.isSidechain===false&&typeof row.message?.model==='string'&&row.message.model!=='<synthetic>'){
    this.model=row.message.model;if(typeof row.effort==='string')this.effort=row.effort;
   }
  }
 }
}

type Normalized=Record<string,unknown>;
/**
 * Translates stream-json into the existing stdout.log role contract. Print mode can emit an
 * interim success result while background tasks are still running, so only the last result
 * after the process exits, with no outstanding tasks, can complete the role.
 */
export class ClaudeStream {
 init:{session:string;model:string;cwd:string;version:string;permissionMode:string}|undefined;
 tasks=new Set<string>();
 result:{subtype:string;isError:boolean;text:string}|undefined;
 error:string|undefined;
 private session:string;
 constructor(session:string){this.session=session;}
 accept(line:string):Normalized[]{
  let event;try{event=JSON.parse(line);}catch{return [];}
  if(!event||typeof event!=='object')return [];
  if(typeof event.session_id==='string'&&event.session_id!==this.session){this.error='Claude stream belongs to another session';return [];}
  if(event.type==='system'&&event.subtype==='init'){
   const init={session:event.session_id,model:event.model,cwd:event.cwd,version:event.claude_code_version,permissionMode:event.permissionMode};
   if(Object.values(init).some(value=>typeof value!=='string'||!value)){this.error='Claude stream init is incomplete';return [];}
   if(this.init&&(this.init.model!==init.model||this.init.cwd!==init.cwd)){this.error='Claude session changed its model or workspace';return [];}
   this.init=init;this.result=undefined;
   return [{type:'session.start',provider:'claude',data:{sessionId:init.session,model:init.model,cwd:init.cwd,version:init.version}}];
  }
  if(event.type==='system'&&event.subtype==='background_tasks_changed'&&Array.isArray(event.tasks)){
   this.tasks=new Set(event.tasks.map((task:{task_id?:unknown})=>String(task?.task_id)));
   if(this.tasks.size)this.result=undefined;
   return [];
  }
  if(event.type==='assistant'&&Array.isArray(event.message?.content)){
   const content=event.message.content as {type:string;text?:string;id?:string;name?:string;input?:unknown}[];
   const text=content.filter(block=>block.type==='text'&&typeof block.text==='string').map(block=>block.text).join('\n');
   const toolRequests=content.filter(block=>block.type==='tool_use').map(block=>({toolCallId:block.id,name:block.name,arguments:block.input}));
   if(!text&&!toolRequests.length)return [];
   const child=typeof event.parent_tool_use_id==='string'&&event.parent_tool_use_id?{agentId:event.parent_tool_use_id}:{};
   const normalized:Normalized[]=[{type:'assistant.message',provider:'claude',...child,data:{content:text,toolRequests,model:event.message.model}}];
   for(const request of toolRequests)normalized.push({type:'tool.execution_start',provider:'claude',...child,data:{toolCallId:request.toolCallId,toolName:request.name,arguments:request.arguments}});
   return normalized;
  }
  if(event.type==='user'&&Array.isArray(event.message?.content)){
   const child=typeof event.parent_tool_use_id==='string'&&event.parent_tool_use_id?{agentId:event.parent_tool_use_id}:{};
   return event.message.content.filter((block:{type?:string})=>block?.type==='tool_result').map((block:{tool_use_id?:string;is_error?:boolean})=>
    ({type:'tool.execution_complete',provider:'claude',...child,data:{toolCallId:block.tool_use_id,success:block.is_error!==true}}));
  }
  if(event.type==='result'){
   this.result={subtype:String(event.subtype),isError:event.is_error===true,text:typeof event.result==='string'?event.result:''};
   return [{type:'session.result',provider:'claude',data:{subtype:this.result.subtype,isError:this.result.isError,numTurns:event.num_turns,costUsd:event.total_cost_usd}}];
  }
  return [];
 }
 /** The final answer after exit; earlier interim results remain evidence only. */
 completion():string{
  if(this.error)throw Error(this.error);
  if(!this.init)throw Error('Claude worker never reported its session');
  if(this.tasks.size)throw Error(`Claude worker exited with background tasks outstanding: ${[...this.tasks].join(', ')}`);
  if(!this.result)throw Error('Claude worker exited before completing its assigned turn');
  if(this.result.isError||this.result.subtype!=='success')
   throw Error(`Claude worker turn failed${this.result.subtype==='success'?'':` (${this.result.subtype})`}: ${this.result.text.slice(0,500)}`);
  if(!this.result.text.trim())throw Error('Claude worker produced an empty final answer');
  return this.result.text;
 }
}

/** Per-invocation plugin: pinned skills and the factory guard. Nothing is written to user configuration. */
export function prepareClaudePlugin(invocation:Invocation):string{
 const plugin=join(invocation.directory,'claude-plugin');
 mkdirSync(join(plugin,'.claude-plugin'),{recursive:true});
 writeFileSync(join(plugin,'.claude-plugin','plugin.json'),JSON.stringify({name:'herdr-factory-worker',version:'0.1.0',
  description:'Crucible worker skills and scope guard for one invocation'}));
 if(invocation.instructions)installNativeSkills(plugin,invocation.instructions,invocation.agent?.role);
 const mvp=prepareMvpHooks(invocation);
 if(mvp){mkdirSync(join(plugin,'hooks'),{recursive:true});writeFileSync(join(plugin,'hooks','hooks.json'),JSON.stringify(mvp.claudeHooks));}
 return plugin;
}

/**
 * The totals that `--resume` restores: Claude Code writes them to the transcript as `cost-state` when a process ends by itself,
 * so after a killed one they are older or absent.
 */
export function claudeRestoredUsage(transcript:string,session:string):ClaudeModelUsage|undefined{
 let text;try{text=readFileSync(transcript,'utf8');}catch{return;}
 for(const line of text.split('\n').reverse()){
  if(!line.includes('"cost-state"'))continue;
  try{
   const row=JSON.parse(line);
   if(row.type==='cost-state'&&row.sessionId===session&&row.modelUsage&&typeof row.modelUsage==='object')return row.modelUsage;
  }catch{/* A half-written line is not a saved state. */}
 }
}

export function claudeWorkerArgs(invocation:Invocation,plugin:string,options:{resume?:string}):string[]{
 const memory=invocation.codebaseMemoryStatus?.status==='ready'
  ?invocation.codebaseMemoryLaunchArgs??codebaseMemoryProviderArgs('claude',invocation.cwd,invocation.codebaseMemoryStatus.executable!,true,process.env,invocation.directory):[];
 const name=(invocation.agent?.name??'Factory worker').replaceAll('"','')||'Factory worker';
 return [...invocation.args,'-p','--output-format','stream-json','--verbose',
  ...(options.resume?['--resume',options.resume]:['--session-id',invocation.id]),
  '--plugin-dir',plugin,'--add-dir',invocation.directory,...memory,
  // Only Factory-supplied MCP servers: the user's claude.ai connectors and personal servers stay out of workers.
  '--strict-mcp-config',
  ...(invocation.agent?.role==='verifier'||invocation.ticketCheckTokenLimit!==undefined?['--disallowedTools','Agent']:[]),
  ...(invocation.ticketCheckTokenLimit!==undefined?['--include-partial-messages']:[]),
  '--name',name];
}

/** Why a role waits for its provider instead of failing: a usage or rate limit, or (`offline`) a provider it cannot reach. */
export interface ProviderHold {reason:string;resumeAt?:string;offline?:true}
/** One wait of a role: how long, and its number in the receipts. */
export interface ProviderWait {hold:ProviderHold;ms:number;attempt:number}
export class ProviderLimit extends Error {
 readonly wait:ProviderWait;
 constructor(wait:ProviderWait){super((wait.hold.offline?'Provider cannot be reached: ':'Provider usage limit: ')+wait.hold.reason);this.wait=wait;}
}
/** What another try does not change: a refused request, a sign-in, a certificate, an answer the provider cut off for its content. */
const refusedRequest=/^(?:API Error:? *\(?|unexpected status )4\d\d\b|certificate|\bSSL\b|Incomplete response returned|authentication token|not supported/i;
const lostConnection=[
 // Claude Code 2.1, after its own retries: "API Error: Connection refused … (ECONNREFUSED)", "API Error: 529 …", "API Error: Connection lost mid-response. …", "Request timed out. …".
 /^API Error:? *\(?(?:Connection |Unable to connect|Request timed out|5\d\d\b|overloaded|[^.]{0,60}mid-response|Repeated 529|The response (?:stalled|stopped arriving)|Part of the response never arrived|Your computer went to sleep|.*\b(?:ECONN\w+|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|ENETDOWN|EHOSTUNREACH)\b)/is,
 /^Request timed out\b/i,
 // Codex 0.166 to 0.180: "stream disconnected before completion: …", "unexpected status 503 Service Unavailable: …", and what it says for a 500 and an overload.
 /^(?:stream disconnected before completion|Connection failed: |(?:unexpected|exceeded retry limit, last) status:? 5\d\d\b|Selected model is at capacity)|currently experiencing high demand/i,
];
/** Recognizes a lost connection or a provider that is down, by what the CLI says after its own retries. */
export function providerOffline(text:string):ProviderHold|undefined{
 const said=text.trim();
 if(refusedRequest.test(said)||!lostConnection.some(pattern=>pattern.test(said)))return;
 return {reason:said.replace(/\s+/g,' ').slice(0,200),offline:true};
}
/** Recognizes Claude's limit messages ("You've hit your 5-hour limit · resets 3pm (Europe/Berlin)", "Claude AI usage limit reached|1735689600"). */
export function providerLimit(text:string,now=Date.now()):ProviderHold|undefined{
 return /usage limit|hit your [^\n]{0,40}limit|rate limit (reached|exceeded)|limit reached/i.test(text)?limitHold(text,now):undefined;
}
/** The hold of a message that is known to be about a limit, with the reset time that it names. */
function limitHold(text:string,now:number):ProviderHold{
 const reason=text.replace(/\s+/g,' ').trim().slice(0,200);
 const epoch=/limit reached\|(\d{10})/i.exec(text)?.[1];
 if(epoch)return {reason:reason.replace(/\|\d{10}/,''),resumeAt:new Date(Number(epoch)*1000).toISOString()};
 // Codex: "... try again in 2 hours 5 minutes." or "... try again at Nov 28th, 2026 3:45 PM." / "... try again at 3:45 PM."
 // GitHub Copilot: "Sorry, you have been rate-limited. Please wait 5 hours 52 minutes before trying again or consider switching to Auto."
 const after=/(?:try again in|please wait) ((?:\d+\s*(?:days?|hours?|minutes?|seconds?)[\s,]*(?:and\s+)?)+)/i.exec(text)?.[1];
 if(after){
  const unit:Record<string,number>={d:86400_000,h:3600_000,m:60_000,s:1000};
  const ms=[...after.matchAll(/(\d+)\s*([dhms])/gi)].reduce((sum,match)=>sum+Number(match[1])*unit[match[2]!.toLowerCase()]!,0);
  if(ms)return {reason,resumeAt:new Date(now+ms).toISOString()};
 }
 const again=/try again at ([^\n]*?\d{1,2}:\d{2}\s*(?:AM|PM)?)/i.exec(text)?.[1];
 if(again&&/[a-z]{3}\s+\d/i.test(again)){
  const parsed=Date.parse(again.replace(/(\d)(?:st|nd|rd|th)\b/,'$1'));
  if(Number.isFinite(parsed))return {reason,resumeAt:new Date(parsed).toISOString()};
 }
 const clock=/(?:resets?\s+(?:at\s+)?|try again at\s+)(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([^)]+)\))?/i.exec(text);
 if(!clock)return {reason};
 let hour=Number(clock[1])%(clock[3]?12:24);if(clock[3]?.toLowerCase()==='pm')hour+=12;
 const minute=Number(clock[2]??0),zone=clock[4];
 const offset=(at:number)=>{
  try{
   const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,hourCycle:'h23',year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric',second:'numeric'})
    .formatToParts(new Date(at)).map(part=>[part.type,Number(part.value)]));
   return Date.UTC(parts.year!,parts.month!-1,parts.day!,parts.hour!,parts.minute!,parts.second!)-Math.floor(at/1000)*1000;
  }catch{return -new Date(at).getTimezoneOffset()*60_000;}
 };
 for(let day=0;day<3;day++){
  const local=new Date(now+offset(now)+day*86400_000);
  const wall=Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate(),hour,minute);
  const at=wall-offset(wall);
  if(at>now)return {reason,resumeAt:new Date(at).toISOString()};
 }
 return {reason};
}
/** What Copilot CLI's `session.error` says about a failure. Its kind and status decide, so the wording may change. */
export interface CopilotFailure {errorType?:string;errorCode?:string;statusCode?:number;message?:string}
/** Recognizes a limit, a lost connection or a provider that is down in Copilot CLI's `session.error`, which follows its own retries. */
export function copilotHold({errorType,errorCode,statusCode,message}:CopilotFailure,now=Date.now()):ProviderHold|undefined{
 const said=message??'Copilot CLI gave no reason';
 if(errorType==='rate_limit'||errorType==='quota'&&errorCode!=='billing_not_configured')return limitHold(said,now);
 // Every failed request is a `query`. Without a status none was answered: "Could not connect to …", "… retried 5 times … Failed native model HTTP request: …".
 if(errorType!=='query'||(statusCode===undefined?!/^Could not connect to|\bretried \d+ times|HTTP request/i.test(said):statusCode<500))return;
 return {reason:said.replace(/\s+/g,' ').slice(0,200),offline:true};
}
const MAX_PROVIDER_WAITS=8,MAX_OFFLINE_WAITS=24;
const continueTurn='Continue the assigned turn where you stopped and finish with the required JSON result.';
/** What a role is told when its session goes on after the wait. */
export const providerContinuePrompt=(hold:ProviderHold)=>(hold.offline?'The connection to the provider is back. ':'The provider usage limit has reset. ')+continueTurn;
/** A Temporal-managed worker needs a fresh control read before it sends another provider turn. */
export async function authorizeProviderRetry(invocation:Pick<Invocation,'id'|'directory'>,attempt:number,record:(name:string,value:unknown)=>void):Promise<void>{
 const {id,directory}=invocation;
 const control=join(directory,'provider-wait-control.json');
 const checkStop=()=>{
  if(existsSync(join(directory,'stop-requested.json')))throw Error('Invocation stopped during a provider wait');
 };
 checkStop();
 if(!existsSync(control))return;
 record('provider-wait-ready',{id,attempt});
 for(;;){
  checkStop();
  let permit;
  try{permit=JSON.parse(readFileSync(control,'utf8'));}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
  if(permit?.id===id&&permit.attempt===attempt){
   if(permit.decision==='pause')throw Error('Invocation stopped during a provider wait');
   if(permit.decision==='resume'&&permit.expiresAt>Date.now())return;
  }
  await delay(100);
 }
}
/** How long the `turn`-th wait of its kind lasts: until the stated reset plus a minute, else a doubling backoff. A lost connection is tried again soon: a try costs no tokens. */
export function providerWaitMs(hold:ProviderHold,turn:number,now=Date.now()):number{
 if(hold.offline)return Math.min(60_000*2**(turn-1),5*60_000);
 const stated=hold.resumeAt?Date.parse(hold.resumeAt)-now:NaN;
 return Number.isFinite(stated)?Math.min(Math.max(stated,0)+60_000,6*3600_000):Math.min(15*60_000*2**(turn-1),2*3600_000);
}
/** The CLI's own retries on a dead connection take about 3 minutes before it says so. */
const offlineTryMs=3*60_000;
/** One role's waits. Limits and lost connections have a count and a backoff each; the receipts number them in one sequence. */
export class ProviderWaits{
 private limits=0;private connections=0;private attempts=0;
 private readonly role:{waitsForConnection:boolean;deadlineAt?:()=>number|null};
 constructor(role:{waitsForConnection:boolean;deadlineAt?:()=>number|null}){this.role=role;}
 /** The wait that this failure asks for; undefined when it is none, or when the waits are used up. */
 next(failure:string|ProviderHold|undefined,now=Date.now()):ProviderWait|undefined{
  const {waitsForConnection,deadlineAt}=this.role,hold=typeof failure==='string'?providerLimit(failure,now)??providerOffline(failure):failure;
  if(!hold||hold.offline&&!waitsForConnection)return;
  const turn=hold.offline?++this.connections:++this.limits,ms=providerWaitMs(hold,turn,now);
  if(turn>(hold.offline?MAX_OFFLINE_WAITS:MAX_PROVIDER_WAITS))return;
  // The wait itself does not use up the role's time. Another try past its limit would tell the owner of the limit and not of the lost connection.
  const ends=deadlineAt?.();
  if(hold.offline&&typeof ends==='number'&&now+offlineTryMs>=ends)return;
  return {hold,ms,attempt:++this.attempts};
 }
}
/** Every role of a ticket or a goal waits for a lost connection. A planning turn has a person at the prompt, who can retry it. */
export const waitsForConnection=(invocation:Pick<Invocation,'agent'|'decisionRole'>):boolean=>!!(invocation.agent||invocation.decisionRole);

/** A usage limit or a lost connection is a wait, not a failure: record it for the dashboard, then wait until the role may go on. */
export async function waitForProvider(invocation:Pick<Invocation,'id'|'directory'>,provider:'claude'|'copilot',{hold,ms,attempt}:ProviderWait,
 record:(name:string,value:unknown)=>void,sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))):Promise<void>{
 record('provider-wait',{id:invocation.id,provider,reason:hold.reason,...(hold.offline?{offline:true}:{}),since:new Date().toISOString(),
  resumeAt:new Date(Date.now()+ms).toISOString(),attempt});
 await sleep(ms);
 await authorizeProviderRetry(invocation,attempt,record);
 record('provider-wait-ended',{id:invocation.id,provider,at:new Date().toISOString(),attempt});
}

function render(event:Normalized):string|undefined{
 const data=event.data as Record<string,any>|undefined,prefix=event.agentId?'  [subagent] ':'';
 if(event.type==='assistant.message'&&typeof data?.content==='string'&&data.content.trim())return prefix+data.content.trim();
 if(event.type==='tool.execution_start')return `${prefix}> ${data?.toolName}`;
 if(event.type==='session.start')return `Claude ${data?.version} · ${data?.model} · session ${data?.sessionId}`;
 return;
}

/** Called only by the already-contained invocation wrapper. */
export async function runClaudeWorker(invocation:Invocation,stdout:number,stderr:number,record:(name:string,value:unknown)=>void,
 options:{sleep?:(ms:number)=>Promise<void>;usage?:ProviderUsage;admitFollowUp?:()=>void|Promise<void>;deadlineAt?:()=>number|null}={}):Promise<void>{
 const backend=invocation.backend as BackendBinding|undefined;
 if(backend?.cli!=='claude'||invocation.nativeCopilot||!invocation.stdin||!isNativeSessionUuid(invocation.id))throw Error('Invalid native Claude role binding');
 const resume=invocation.nativeResume;
 if(resume&&(resume.provider!=='claude'||!isNativeSessionUuid(resume.session)))throw Error('Invalid native Claude role resume binding');
 const resuming=!!resume&&existsSync(resume.path);
 if(resume?.required&&!resuming)throw Error('Required native Claude resume transcript is unavailable');
 const session=resuming?resume!.session:invocation.id;
 const budget=invocation.ticketCheckTokenLimit===undefined?undefined:new TicketCheckTokenBudget(invocation.ticketCheckTokenLimit);
 const plugin=prepareClaudePlugin(invocation);
 let transcript:ClaudeTranscript|undefined,lastSelection:string|undefined,checkpointed=false;
 const observe=()=>{
  if(!transcript)return;
  transcript.capture();
  if(!checkpointed&&existsSync(transcript.path)){
   record('native-checkpoint',{id:invocation.id,provider:'claude',session,path:transcript.path,cwd:invocation.cwd});checkpointed=true;
  }
  if(transcript.model&&transcript.effort){
   if(!claudeModelMatches(backend.model,transcript.model))throw Error(`Claude worker ran ${transcript.model}, not the configured ${backend.model}`);
   if(transcript.effort!==backend.reasoning)throw Error(`Claude worker ran effort ${transcript.effort}, not the configured ${backend.reasoning}`);
   const request=workerModelRequest(invocation.directory,session),selection=JSON.stringify({request,model:transcript.model,effort:transcript.effort});
   // Report the configured selection once the resolved model is proven to satisfy it, so an alias does not read as drift.
   if(selection!==lastSelection){record('model-selection',{session,modelId:backend.model,reasoningEffort:transcript.effort,resolvedModel:transcript.model,
    request,observedAt:new Date().toISOString()});lastSelection=selection;}
  }
 };
 /** One print-mode turn in the role's session; returns its final answer. */
 const turn=async(resumeSession:string|undefined,prompt:string,attempt:number):Promise<string>=>{
 const args=claudeWorkerArgs(invocation,plugin,resumeSession?{resume:resumeSession}:{});
 const stream=new ClaudeStream(session),raw=openSync(join(invocation.directory,'claude-stream.jsonl'),'a');
 let request:{id:string;input:number}|undefined;
 const observeUsage=(line:string)=>{
  const row=JSON.parse(line),event=row.event;
  if(row.session_id!==session||row.type!=='stream_event')return;
  if(row.parent_tool_use_id)throw Error('A ticket check delegated to another agent');
  if(event?.type==='message_start'){
   const {id,usage}=event.message;
   const input=probeTokens(usage?.input_tokens,usage?.cache_creation_input_tokens,usage?.cache_read_input_tokens);
   request={id,input};
   budget!.observe(id,input+probeTokens(usage?.output_tokens));
  }else if(event?.type==='message_delta'&&event.usage?.output_tokens!==undefined){
   if(!request)throw Error('Ticket check token usage has no request');
   budget!.observe(request.id,request.input+probeTokens(event.usage.output_tokens));
  }
 };
 const recordUsage=(line:string)=>{
  if(budget)observeUsage(line);
  if(options.usage){
   const event=JSON.parse(line);
   if(event.session_id===session)options.usage.claude(event,attempt);
  }
 };
 const watch=()=>{
  if(!stream.init)return;
  transcript??=new ClaudeTranscript(resuming?resume!.path:claudeTranscriptPath(session,invocation.cwd),session);
  observe();
 };
 // A Verifier's commands only read. One that passes its timeout ends there: in the background it would hold the verdict up to 10 minutes.
 const env=invocation.agent?.role==='verifier'?{...process.env,CLAUDE_CODE_DISABLE_BACKGROUND_TASKS:'1'}:process.env;
 const child=spawn(invocation.executable,args,{cwd:invocation.cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
 const identity=child.pid?processIdentity(child.pid):undefined;
 record(attempt?`claude-child-${attempt}`:'claude-child',{id:invocation.id,childPid:child.pid,childIdentity:identity,provider:'claude',session,resumed:!!resumeSession});
 let failure:Error|undefined;
 const fail=(error:unknown)=>{
  failure??=error instanceof Error?error:Error(String(error));
  if(child.exitCode===null&&!child.killed){record('claude-stop-request',{id:invocation.id,pid:child.pid,identity,reason:failure.message});child.kill();}
 };
 const decoder=new StringDecoder('utf8');let partial='';
 child.stdout!.on('data',(data:Buffer)=>{
  writeSync(raw,data);partial+=decoder.write(data);
  const end=partial.lastIndexOf('\n');if(end<0)return;
  const lines=partial.slice(0,end);partial=partial.slice(end+1);
  for(const line of lines.split('\n')){
   if(!line.trim())continue;
   try{recordUsage(line);}catch(error){fail(error);break;}
   const wasInitialized=!!stream.init;
   for(const event of stream.accept(line)){
    writeSync(stdout,JSON.stringify(event)+'\n');
    const text=render(event);if(text)process.stdout.write(text+'\n');
   }
   if(stream.error){fail(stream.error);continue;}
   if(!wasInitialized&&stream.init){
    try{
     if(!samePath(stream.init.cwd,invocation.cwd))throw Error('Claude worker workspace does not match the invocation');
     if(!claudeModelMatches(backend.model,stream.init.model))throw Error(`Claude worker started ${stream.init.model}, not the configured ${backend.model}`);
     if(stream.init.permissionMode!=='bypassPermissions')throw Error(`Claude worker permission mode is ${stream.init.permissionMode}`);
     if(!attempt)record('native-session',{id:invocation.id,provider:'claude',session,version:stream.init.version});
    }catch(error){fail(error);}
   }
  }
 });
 child.stderr!.on('data',(data:Buffer)=>{writeSync(stderr,data);process.stderr.write(data);});
 const observer=setInterval(()=>{try{watch();}catch(error){record('model-selection-error',{session,error:String(error)});fail(error);}},250);
 child.stdin!.on('error',()=>{});child.stdin!.end(prompt);
 const exit=await new Promise<{code:number|null;signal:NodeJS.Signals|null}>((resolve,reject)=>{
  child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));
 }).finally(()=>{clearInterval(observer);closeSync(raw);});
 // The end from outside is known before the half line that it leaves.
 const killed=roleKilled(invocation,exit);
 if(partial.trim()&&!killed)try{
  recordUsage(partial);
  for(const event of stream.accept(partial))writeSync(stdout,JSON.stringify(event)+'\n');
 }catch(error){fail(error);}
 try{watch();}catch(error){failure??=error instanceof Error?error:Error(String(error));}
 if(failure)throw failure;
 // While background tasks run, a result is an interim one.
 if((!stream.result||stream.tasks.size)&&!stream.error&&killed)throw new RoleProcessKilled('Claude Code',exit);
 const wait=stream.result?.isError?waits.next(stream.result.text):undefined;
 if(wait)throw new ProviderLimit(wait);
 const answer=stream.completion();
 if(exit.code!==0)throw Error(`Claude worker exited with ${exit.code??exit.signal} after its final answer`);
 budget?.finish();
 return answer;
 };
 let launches=0;const waits=new ProviderWaits({waitsForConnection:waitsForConnection(invocation),deadlineAt:options.deadlineAt});
 /** One turn; after a wait for the provider it continues in the same session. */
 const attempt=async(resumeSession:string|undefined,prompt:string):Promise<string>=>{
  for(;;){
   if(launches){
    const held=options.admitFollowUp?.();
    if(held)await held;
   }
   options.usage?.beginClaude(launches,resumeSession?claudeRestoredUsage(transcript?.path??resume!.path,session):undefined);
   try{return await turn(resumeSession,prompt,launches++);}
   catch(error){
    if(budget||!(error instanceof ProviderLimit))throw error;
    await waitForProvider(invocation,'claude',error.wait,record,options.sleep);
    if(transcript){resumeSession=session;prompt=providerContinuePrompt(error.wait.hold);}
   }
  }
 };
 let answer=await attempt(resuming?session:undefined,invocation.stdin);
 // A final answer without the required JSON (or a verdict without every invariant) gets one reminder each in the same session.
 const asked=new Set<string>();
 const nextReminder=()=>budget?undefined:roleReminder(answer,invocation.stdin,asked,invocation.decisionRole);
 for(let reminder=nextReminder();reminder;reminder=nextReminder()){
  record('claude-format-retry',{id:invocation.id,session,reminder,requestedAt:new Date().toISOString()});
  answer=await attempt(session,reminder);
 }
 if(!transcript?.model||!transcript.effort)throw Error('Claude worker model and effort evidence is unavailable');
 // The role contract reads the last top-level assistant message; restate the authoritative final result last.
 writeSync(stdout,JSON.stringify({type:'assistant.message',provider:'claude',final:true,data:{content:answer,toolRequests:[]}})+'\n');
 record('claude-completion',{version:1,id:invocation.id,session,provider:'claude',model:transcript.model,effort:transcript.effort,completedAt:new Date().toISOString()});
}
