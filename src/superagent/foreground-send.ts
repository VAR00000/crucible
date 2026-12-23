import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {isNativeSessionUuid} from '../agents/native-model.ts';
import {nativeWorkerJournalPath} from '../agents/native-worker.ts';
import {publishInvocationArtifact} from '../contracts/invocation-input.ts';
import {foregroundUnavailable} from '../work/goal-orchestrator.ts';
import {FactoryStore,type NativeFrontend} from '../store.ts';
import {deliverCopilotInbox,foregroundSendInbox as sendInbox} from './copilot-chat.ts';
import {claudeChatSender,type ChatSender} from './superagent-chat.ts';
import {claudeSessionLookup,type ClaudeSessionLookup} from '../agents/claude-sessions.ts';

/**
 * `crucible send` for every CLI's Orchestrator foreground (#786). One request UUID identifies one submission: it is bound to
 * the intake, session and message text before anything is sent, and repeating it only reports that submission's receipt.
 * - Codex: codex-foreground-send.ts queues the message in the app-server thread and confirms it from the rollout.
 * - Copilot CLI: the foreground's own extension (native-notifications.ts) takes the message from the intake's send inbox,
 *   sends it with `session.send` and the request UUID as clientTurnId; the session journal's user.message confirms it.
 * - Claude Code: a cross-session SendMessage, as for a connected chat (superagent-chat.ts), confirms delivery to the inbox.
 */
export interface SendRequest {intake:string;session:string;id:string;text:string}
export type SendResult=Pick<SendRequest,'id'|'session'>&({status:'accepted';turn?:string;item?:string}|{status:'pending'|'timed-out';reason:string});
type Attempt={intake:string;sha256:string;session:string;cli:'copilot'|'claude';delivered?:boolean;item?:string};

/** A claim older than this with no request in the inbox was left by a sender that stopped before writing it. */
const staleClaimMs=60_000;
const sessionId=(value:string)=>/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

function validate({intake,session,id,text}:SendRequest){
  if(!isNativeSessionUuid(intake)||!isNativeSessionUuid(id)||!sessionId(session)||!text.trim())
    throw Error('Send requires an intake, native session, request UUID and nonempty message.');
}

/** The foreground's CLI, as recorded for the intake. A foreground without a recorded backend is Copilot CLI. */
export function foregroundCli(state:string,intake:string):'codex'|'copilot'|'claude'|undefined{
  const file=join(state,'factory.sqlite');
  if(!existsSync(file))return;
  const store=new FactoryStore(file,{readOnly:true});
  try{
    const native=store.intakes().find(item=>item.id===intake)?.native;
    return native?(native.backend?.cli??'copilot') as 'codex'|'copilot'|'claude':undefined;
  }finally{store.close();}
}

function attempts(state:string,request:SendRequest,cli:Attempt['cli']){
  const directory=join(state,'native','send-attempts'),path=join(directory,request.id.toLowerCase()+'.json');
  const sha256=createHash('sha256').update(request.text).digest('hex');
  const read=():Attempt|undefined=>{
    if(!existsSync(path))return;
    const value=JSON.parse(readFileSync(path,'utf8')) as Attempt;
    if(value.intake!==request.intake||value.session!==request.session||value.sha256!==sha256||value.cli!==cli)
      throw Error('This request ID is bound to a different send.');
    return value;
  };
  return {
    read,
    claim:()=>{mkdirSync(directory,{recursive:true});return publishInvocationArtifact(path,JSON.stringify({intake:request.intake,sha256,session:request.session,cli}));},
    path,
    accept:(item?:string)=>writeFileSync(path,JSON.stringify({...read(),delivered:true,...(item?{item}:{})})),
    // A send that was certainly refused frees its ID, so the same request can be retried.
    release:()=>rmSync(path,{force:true}),
  };
}

/** The running foreground for this intake and session, or why it cannot take a message. */
function liveForeground(state:string,{intake,session}:SendRequest,cli:Attempt['cli']):{native:NativeFrontend}|{reason:string}{
  const file=join(state,'factory.sqlite');
  if(!existsSync(file))return {reason:'The requested foreground is unavailable.'};
  const store=new FactoryStore(file,{readOnly:true});
  try{
    const native=store.intakes().find(item=>item.id===intake)?.native;
    if(!native||(native.backend?.cli??'copilot')!==cli||native.session!==session)return {reason:'The requested foreground is unavailable.'};
    const reason=foregroundUnavailable(native);
    if(reason)return {reason};
    return {native};
  }finally{store.close();}
}

/** The Copilot CLI session journal's user.message for this request: its clientTurnId and exact text. */
function copilotReceipt(request:SendRequest,journal=nativeWorkerJournalPath(request.session)):{item?:string;turn?:string}|undefined{
  let text:string;
  try{text=readFileSync(journal,'utf8');}catch{return;}
  for(const line of text.split(/\r?\n/)){
    if(!line.includes(request.id))continue;
    let event;
    try{event=JSON.parse(line);}catch{continue;}
    const data=event?.data;
    if(event?.type==='user.message'&&!event.agentId&&typeof data?.clientTurnId==='string'&&data.clientTurnId.toLowerCase()===request.id.toLowerCase()&&
      data.content===request.text)return {item:typeof data.messageId==='string'?data.messageId:undefined,turn:data.clientTurnId};
  }
}

export async function sendCopilotForeground(state:string,request:SendRequest,waitMs=5000,pollMs=100):Promise<SendResult>{
  validate(request);
  const scope={id:request.id,session:request.session},pending=(reason:string):SendResult=>({...scope,status:'pending',reason});
  const timedOut=():SendResult=>({...scope,status:'timed-out',reason:'No matching native receipt is available. Recheck with the same request ID.'});
  const accepted=(receipt:{item?:string;turn?:string}):SendResult=>({...scope,status:'accepted',...receipt});
  const attempt=attempts(state,request,'copilot');
  const observe=async(deadline:number)=>{
    for(;;){
      const receipt=copilotReceipt(request);
      if(receipt)return receipt;
      if(performance.now()>=deadline)return;
      await delay(pollMs);
    }
  };
  const existing=attempt.read();
  if(existing){
    const receipt=copilotReceipt(request);
    if(receipt)return accepted({...receipt,item:receipt.item??existing.item});
    if(existing.item)return accepted({item:existing.item,turn:request.id});
    // The extension may still hold the request; wait for its answer, but never write it again.
    const inbox=sendInbox(state,request.intake);
    if(existsSync(join(inbox,request.id+'.taken'))||existsSync(join(inbox,request.id+'.result.json'))||existsSync(join(inbox,request.id+'.json'))){
      const result=await deliverCopilotInbox(inbox,request.id,request.text,AbortSignal.timeout(waitMs),pollMs);
      if('sent' in result&&result.sent){attempt.accept(result.message);return accepted({item:result.message,turn:request.id});}
      if('sent' in result||'cancelled' in result){attempt.release();return pending('The foreground did not take the message. Send it again with the same request ID.');}
      return timedOut();
    }
    // A claim whose request was never written (the sender stopped between the two) sent nothing, so its ID is free again.
    if(Date.now()-statSync(attempt.path).mtimeMs>staleClaimMs){
      attempt.release();
      return pending('The earlier send of this request ID never reached the foreground. Send it again with the same request ID.');
    }
    return timedOut();
  }
  const foreground=liveForeground(state,request,'copilot');
  if('reason' in foreground)return pending(foreground.reason);
  if(!attempt.claim())return timedOut();
  const deadline=performance.now()+waitMs;
  const result=await deliverCopilotInbox(sendInbox(state,request.intake),request.id,request.text,
    AbortSignal.timeout(Math.max(waitMs,1)),pollMs);
  if('cancelled' in result){
    attempt.release();
    return pending('The foreground did not take the message in time. Its Copilot CLI extension may not be running; send it again with the same request ID.');
  }
  if('pending' in result)return timedOut();
  if(!result.sent){
    attempt.release();
    return pending(`The foreground refused the message: ${result.error}`);
  }
  attempt.accept(result.message);
  const receipt=await observe(deadline);
  return accepted({item:receipt?.item??result.message,turn:request.id});
}

/** Claude Code reports a delivered SendMessage only once the message is in the session's inbox. */
export async function sendClaudeForeground(state:string,request:SendRequest,waitMs=60_000,
  {send=claudeChatSender(process.env),lookup=claudeSessionLookup(process.env)}:{send?:ChatSender;lookup?:ClaudeSessionLookup}={}):Promise<SendResult>{
  validate(request);
  const scope={id:request.id,session:request.session},pending=(reason:string):SendResult=>({...scope,status:'pending',reason});
  const attempt=attempts(state,request,'claude');
  const existing=attempt.read();
  if(existing)return existing.delivered?{...scope,status:'accepted'}:
    {...scope,status:'timed-out',reason:'The earlier send of this request ID was not confirmed. Recheck the Orchestrator chat before sending it with a new request ID.'};
  const foreground=liveForeground(state,request,'claude');
  if('reason' in foreground)return pending(foreground.reason);
  const signal=AbortSignal.timeout(waitMs);
  // Claude Code renames sessions, so the foreground is addressed by the name its listing reports for the session ID now.
  const sessions=await lookup(signal).catch(()=>undefined);
  const name=sessions?.find(item=>item.id===request.session)?.name;
  if(!name)return pending(sessions?'The Claude Code session listing does not show the foreground.':'The Claude Code session listing is unavailable.');
  if(!attempt.claim())return {...scope,status:'timed-out',reason:'Another send of this request ID is in progress. Recheck with the same request ID.'};
  const failure=await send(name,request.text,signal,request.session).catch(()=>'Chat send command could not start.');
  if(failure===undefined){attempt.accept();return {...scope,status:'accepted'};}
  // Only failures before SendMessage ran free the ID. A held message can still arrive once approved, and a missing
  // confirmation or failed exit after the call may follow a delivery, so those stay bound to this request.
  if(/^(?:Claude Code session .* not found\.|Claude Code CLI is unavailable\.|Claude Code CLI is not signed in |Chat send command could not start\.|The global superagentChatCommand configuration could not be read\.)/.test(failure)){
    attempt.release();
    return pending(failure);
  }
  return {...scope,status:'timed-out',reason:`${failure} The message may still arrive. Recheck the Orchestrator chat before sending it with a new request ID.`};
}

/** Sends to the foreground of whichever CLI the intake's Orchestrator runs. */
export async function sendForeground(state:string,request:SendRequest):Promise<SendResult>{
  validate(request);
  const cli=foregroundCli(state,request.intake);
  if(cli==='claude')return sendClaudeForeground(state,request);
  if(cli==='copilot')return sendCopilotForeground(state,request);
  const {sendCodexForeground}=await import('../frontend/codex-foreground-send.ts');
  return sendCodexForeground(state,request);
}

/** How many sends the foreground has taken for this session: a new message after one was delivered is a new request. */
export function deliveredSendCount(state:string,intake:string,session:string):number{
  const directory=join(state,'native','send-attempts');
  if(!existsSync(directory))return 0;
  let count=0;
  for(const name of readdirSync(directory)){
    if(!name.endsWith('.json'))continue;
    try{const value=JSON.parse(readFileSync(join(directory,name),'utf8')) as Partial<Attempt>;if(value.delivered&&value.intake===intake&&value.session===session)count++;}catch{}
  }
  return count;
}
