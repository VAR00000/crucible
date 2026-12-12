import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readdirSync,readFileSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {ChatSender,ChatSessionLookup} from './superagent-chat.ts';

/**
 * Messages into a running Copilot CLI session (#779, #786). Copilot CLI has no command that writes into another session,
 * so an extension inside the session drains an inbox directory: each request `<id>.json` is taken by renaming it to
 * `<id>.taken`, sent with the extension SDK's `session.send` (which returns the message ID and echoes `clientTurnId` in
 * the session's user.message event), and answered with `<id>.result.json`. A sender that times out cancels a request the
 * extension has not taken yet, so an unanswered request is never sent later.
 *
 * The owner's chat runs the user-level extension that `superagent connect` writes to
 * `$COPILOT_HOME/extensions/crucible-chat/extension.mjs`. Every Copilot CLI session in experimental mode loads it, so it
 * stays idle until connect marks its session as a connected chat (`chats/<session>`). Crucible's own Copilot foreground
 * drains its own inbox in its worker-reports extension (native-notifications.ts).
 */
export const copilotSessionPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const requestFile=/^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/i;
/** A session's extension refreshes its liveness file every 5 s; one this old means it stopped. */
export const copilotLiveMs=20_000;

export type InboxResult={sent:true;message:string}|{sent:false;error:string};
export type InboxSend=(request:{id:string;text:string})=>Promise<unknown>;

const copilotHome=(env:NodeJS.ProcessEnv)=>env.COPILOT_HOME||join(env.USERPROFILE||env.HOME||homedir(),'.copilot');
/** Where `crucible send` leaves messages for Crucible's own Copilot CLI foreground of an intake. */
export const foregroundSendInbox=(state:string,intake:string)=>join(state,'native',intake,'send-inbox');
export const copilotChatRoot=(env:NodeJS.ProcessEnv=process.env)=>join(copilotHome(env),'crucible-chat');
export const copilotChatExtension=(env:NodeJS.ProcessEnv=process.env)=>join(copilotHome(env),'extensions','crucible-chat','extension.mjs');

function writeAtomic(path:string,value:unknown){
  writeFileSync(path+'.tmp',JSON.stringify(value));
  renameSync(path+'.tmp',path);
}

/** Sends every waiting request once, in name order. Used by Crucible's own foreground; the chat extension has the same loop. */
export async function drainCopilotInbox(inbox:string,send:InboxSend):Promise<void>{
  let names:string[];
  try{names=readdirSync(inbox).sort();}catch{return;}
  for(const name of names){
    const id=requestFile.exec(name)?.[1];
    if(!id)continue;
    const taken=join(inbox,id+'.taken');
    try{renameSync(join(inbox,name),taken);}catch{continue;}
    let result:InboxResult;
    try{
      const request=JSON.parse(readFileSync(taken,'utf8'));
      if(request?.id!==id||typeof request.text!=='string'||!request.text)throw Error('Invalid Crucible message');
      const message=await send(request);
      if(typeof message!=='string'||!message)throw Error('Copilot CLI returned no message ID');
      result={sent:true,message};
    }catch(error){result={sent:false,error:String((error as Error)?.message??error).slice(0,300)};}
    // An unwritable result leaves the request taken, so a sender reports it unconfirmed instead of sending it again.
    try{writeAtomic(join(inbox,id+'.result.json'),result);}catch{continue;}
    rmSync(taken,{force:true});
  }
}

/** Writes one request and waits for the extension's answer. 'pending' means the extension took it and has not answered. */
export async function deliverCopilotInbox(inbox:string,id:string,text:string,signal:AbortSignal,pollMs=100,staleTakenMs=Infinity):
  Promise<InboxResult|{pending:true}|{cancelled:true}>{
  mkdirSync(inbox,{recursive:true});
  const request=join(inbox,id+'.json'),result=join(inbox,id+'.result.json');
  // A request taken by an extension that stopped before answering is lost; a sender that allows a resend writes it again.
  try{if(Date.now()-statSync(join(inbox,id+'.taken')).mtimeMs>staleTakenMs)rmSync(join(inbox,id+'.taken'),{force:true});}catch{/* Not taken. */}
  const read=():InboxResult|undefined=>{
    try{return JSON.parse(readFileSync(result,'utf8'));}catch{return undefined;}
  };
  if(!existsSync(join(inbox,id+'.taken'))&&!existsSync(result)&&!existsSync(request))writeAtomic(request,{id,text});
  for(;;){
    const answer=read();
    if(answer){rmSync(result,{force:true});return answer;}
    if(signal.aborted)break;
    await delay(pollMs).catch(()=>undefined);
  }
  // Cancel a request the extension has not taken, so it can never arrive after the sender gave up.
  try{renameSync(request,join(inbox,id+'.cancelled'));rmSync(join(inbox,id+'.cancelled'),{force:true});return {cancelled:true};}
  catch{return read()??{pending:true};}
}

/** Marks a session as a connected chat, so its extension starts carrying messages. */
export function allowCopilotChat(env:NodeJS.ProcessEnv,session:string){
  const chats=join(copilotChatRoot(env),'chats');
  mkdirSync(chats,{recursive:true});
  writeFileSync(join(chats,session.toLowerCase()),'');
}

/** Copilot CLI session IDs whose Crucible chat extension refreshed its liveness file recently. */
export function copilotLiveSessions(env:NodeJS.ProcessEnv=process.env):string[]{
    const live=join(copilotChatRoot(env),'live');
    let names:string[];
    try{names=readdirSync(live);}catch{return [];}
    return names.flatMap(name=>{
      try{
        const value=JSON.parse(readFileSync(join(live,name),'utf8'));
        return typeof value?.session==='string'&&copilotSessionPattern.test(value.session)&&name===value.session.toLowerCase()+'.json'&&
          typeof value.at==='number'&&Date.now()-value.at<copilotLiveMs?[value.session.toLowerCase() as string]:[];
      }catch{return [];}
    });
}

/**
 * Copilot CLI sessions keep their ID, so there is no name to follow. The sender checks that the session is live and
 * explains how to resume it, which a 'not found' from the listing could not.
 */
export const copilotChatSessions=(_env:NodeJS.ProcessEnv=process.env):ChatSessionLookup=>async()=>undefined;

/**
 * One request ID per message text and session, so a retry after an unconfirmed send waits for the same request instead of
 * writing a second one. Every message names its event, and a confirmed request is removed, so a later identical text is new.
 */
const requestId=(session:string,text:string)=>{
  const hex=createHash('sha256').update(JSON.stringify(['crucible-copilot-chat',session,text])).digest('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-8${hex.slice(13,16)}-${(8|parseInt(hex[16]!,16)&3).toString(16)}${hex.slice(17,20)}-${hex.slice(20,32)}`;
};

/** Sends into the owner's Copilot CLI chat through its Crucible chat extension. The chat is addressed by session ID. */
export function copilotChatSender(env:NodeJS.ProcessEnv=process.env,pollMs=100):ChatSender{
  return async(session,text,signal,sessionId)=>{
    const id=(sessionId??session).toLowerCase();
    if(!copilotSessionPattern.test(id))return `Copilot CLI session ${session} has no session ID. Connect from the Copilot chat itself.`;
    if(!copilotLiveSessions(env).includes(id))
      return `Copilot CLI session ${session} is not running with the Crucible chat extension. `+
        'Resume it with copilot --experimental and approve the crucible-chat extension.';
    // Chat delivery is at least once, so a request an extension took and never answered within ten minutes is sent again.
    const result=await deliverCopilotInbox(join(copilotChatRoot(env),'inbox',id),requestId(id,text),text,signal,pollMs,10*60_000);
    if('sent' in result)return result.sent?undefined:`Copilot CLI refused the message: ${result.error}`;
    return 'Chat send timed out or stopped.';
  };
}

/**
 * The user-level extension. It imports only the SDK that Copilot CLI provides, so it keeps working after Crucible moves.
 * Messages carry an automation source: they define work like a user message but carry no human authority.
 */
export function copilotChatExtensionSource(root:string):string{
  return `// Crucible chat extension v2. Written by crucible superagent connect; Crucible replaces this file.
// It lets Crucible put hold and event messages into this Copilot CLI session (see crucible docs/REFERENCE.md).
import {joinSession} from '@github/copilot-sdk/extension';
import {existsSync,mkdirSync,readdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const root=${JSON.stringify(root)};
const session=await joinSession({});
const id=String(session.sessionId??'').toLowerCase();
// It stays idle until crucible superagent connect marks this session as a connected chat.
const connected=()=>existsSync(join(root,'chats',id));
const start=()=>{
  const inbox=join(root,'inbox',id),live=join(root,'live');
  mkdirSync(inbox,{recursive:true});mkdirSync(live,{recursive:true});
  const write=(path,value)=>{writeFileSync(path+'.tmp',JSON.stringify(value));renameSync(path+'.tmp',path);};
  const beat=()=>{try{write(join(live,id+'.json'),{session:id,pid:process.pid,at:Date.now()});}catch{}};
  let busy=false;
  const drain=async()=>{
    if(busy)return;
    busy=true;
    try{
      let names=[];
      try{names=readdirSync(inbox).sort();}catch{return;}
      for(const name of names){
        const match=/^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\\.json$/i.exec(name);
        if(!match)continue;
        const taken=join(inbox,match[1]+'.taken');
        try{renameSync(join(inbox,name),taken);}catch{continue;}
        let result;
        try{
          const request=JSON.parse(readFileSync(taken,'utf8'));
          if(request?.id!==match[1]||typeof request.text!=='string'||!request.text)throw Error('Invalid Crucible message');
          const message=await session.send({prompt:request.text,source:'automation-crucible',mode:'enqueue',clientTurnId:request.id});
          if(typeof message!=='string'||!message)throw Error('Copilot CLI returned no message ID');
          result={sent:true,message};
        }catch(error){result={sent:false,error:String(error?.message??error).slice(0,300)};}
        try{write(join(inbox,match[1]+'.result.json'),result);}catch{}
        rmSync(taken,{force:true});
      }
    }finally{busy=false;}
  };
  beat();
  setInterval(beat,5000);
  setInterval(drain,500);
};
if(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)){
  if(connected())start();
  else{const wait=setInterval(()=>{if(connected()){clearInterval(wait);start();}},2000);}
}
`;
}

/** Writes or refreshes the user-level extension. A running session loads a new or changed file only after it restarts. */
export function installCopilotChatExtension(env:NodeJS.ProcessEnv=process.env):{path:string;changed:boolean}{
  const path=copilotChatExtension(env),source=copilotChatExtensionSource(copilotChatRoot(env));
  let current:string|undefined;
  try{current=readFileSync(path,'utf8');}catch{/* Not installed yet. */}
  if(current===source)return {path,changed:false};
  mkdirSync(join(path,'..'),{recursive:true});
  writeFileSync(path+'.tmp',source);
  renameSync(path+'.tmp',path);
  return {path,changed:true};
}
