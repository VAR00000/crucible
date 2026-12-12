import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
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
 * `$COPILOT_HOME/extensions/crucible-chat/extension.mjs`; Crucible's own Copilot foreground drains its own inbox in its
 * worker-reports extension (native-notifications.ts).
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
    writeAtomic(join(inbox,id+'.result.json'),result);
    rmSync(taken,{force:true});
  }
}

/** Writes one request and waits for the extension's answer. 'pending' means the extension took it and has not answered. */
export async function deliverCopilotInbox(inbox:string,id:string,text:string,signal:AbortSignal,pollMs=100):
  Promise<InboxResult|{pending:true}|{cancelled:true}>{
  mkdirSync(inbox,{recursive:true});
  const request=join(inbox,id+'.json'),result=join(inbox,id+'.result.json');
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

/** Live Copilot CLI sessions whose Crucible chat extension refreshed its liveness file recently. */
export function copilotChatSessions(env:NodeJS.ProcessEnv=process.env):ChatSessionLookup{
  return async()=>{
    const live=join(copilotChatRoot(env),'live');
    let names:string[];
    try{names=readdirSync(live);}catch{return [];}
    return names.flatMap(name=>{
      try{
        const value=JSON.parse(readFileSync(join(live,name),'utf8'));
        return typeof value?.session==='string'&&copilotSessionPattern.test(value.session)&&name===value.session.toLowerCase()+'.json'&&
          typeof value.at==='number'&&Date.now()-value.at<copilotLiveMs?[{id:value.session.toLowerCase()}]:[];
      }catch{return [];}
    });
  };
}

/** Sends into the owner's Copilot CLI chat through its Crucible chat extension. The chat is addressed by session ID. */
export function copilotChatSender(env:NodeJS.ProcessEnv=process.env,pollMs=100):ChatSender{
  return async(session,text,signal,sessionId)=>{
    const id=(sessionId??session).toLowerCase();
    if(!copilotSessionPattern.test(id))return `Copilot CLI session ${session} has no session ID. Connect from the Copilot chat itself.`;
    const live=await copilotChatSessions(env)(signal);
    if(!live?.some(item=>item.id===id))
      return `Copilot CLI session ${session} is not running with the Crucible chat extension. `+
        'Resume it with copilot --experimental and approve the crucible-chat extension.';
    const result=await deliverCopilotInbox(join(copilotChatRoot(env),'inbox',id),randomUUID(),text,signal,pollMs);
    if('sent' in result)return result.sent?undefined:`Copilot CLI refused the message: ${result.error}`;
    return 'Chat send timed out or stopped.';
  };
}

/**
 * The user-level extension. It imports only the SDK that Copilot CLI provides, so it keeps working after Crucible moves.
 * Messages carry an automation source: they define work like a user message but carry no human authority.
 */
export function copilotChatExtensionSource(root:string):string{
  return `// Crucible chat extension v1. Written by crucible superagent connect; Crucible replaces this file.
// It lets Crucible put hold and event messages into this Copilot CLI session (see crucible docs/REFERENCE.md).
import {joinSession} from '@github/copilot-sdk/extension';
import {mkdirSync,readdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const root=${JSON.stringify(root)};
const session=await joinSession({});
const id=String(session.sessionId??'').toLowerCase();
if(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)){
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
