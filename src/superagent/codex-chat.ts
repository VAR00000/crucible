import {execFile} from 'node:child_process';
import {findCliExecutable} from '../platform/cli-runtime.ts';
import {superagentEnvironment} from './superagent-launcher.ts';
import type {ChatSender,ChatSessionLookup} from './superagent-chat.ts';

/**
 * Messages into the owner's Codex chat (#779). `codex queue --thread <id> --message <text>` adds the message to the
 * thread's durable queue, which the open chat starts when its current turn ends. Codex exposes the thread to its shell
 * commands as CODEX_THREAD_ID, so the chat is addressed by that stable ID; a thread name matches only an active session.
 */
export type CodexChatCommand={executable:string;args:string[]};

export const codexExecutable=()=>process.platform==='win32'?findCliExecutable('codex'):'codex';

/** Codex prints `Queued message <id> for thread <thread>.`; anything else, or another thread, is not a delivery. */
export function codexQueueReceipt(stdout:string,thread:string|undefined):string|undefined{
  const match=/^Queued message (\S+) for thread (\S+)\.$/m.exec(stdout);
  if(!match)return 'Codex did not confirm that the message was queued.';
  if(thread&&match[2]!.toLowerCase()!==thread.toLowerCase())return 'Codex queued the message for a different thread.';
}

function codexFailure(text:string,session:string){
  if(/no rollout found|No active session found|thread .{0,80}not found|unknown thread/i.test(text))return `Codex session ${session} not found.`;
  const line=text.split(/\r?\n/).map(item=>item.trim()).find(item=>/^Error:/.test(item));
  if(line)return `Codex could not queue the message: ${line.replace(/^Error:\s*/,'').slice(0,200)}`;
}

export function codexChatSender(env:NodeJS.ProcessEnv=process.env,command?:CodexChatCommand):ChatSender{
  return async(session,text,signal,sessionId)=>{
    let executable:string,prefix:string[];
    try{({executable,args:prefix}=command??{executable:codexExecutable(),args:[]});}
    catch{return 'Codex CLI is unavailable.';}
    const thread=sessionId??session;
    return new Promise(resolve=>{
      execFile(executable,[...prefix,'queue','--thread',thread,'--message',text],{
        signal,killSignal:'SIGKILL',windowsHide:true,env:superagentEnvironment(env),maxBuffer:256*1024,
      },(error,stdout,stderr)=>{
        if(signal.aborted){resolve('Chat send timed out or stopped.');return;}
        if(error){
          resolve(codexFailure(String(stderr)+'\n'+String(stdout),session)??(error.code==='ENOENT'?'Codex CLI is unavailable.':
            typeof error.code==='number'?`codex queue exited with code ${error.code}.`:'codex queue failed.'));
          return;
        }
        resolve(codexQueueReceipt(String(stdout),sessionId));
      });
    });
  };
}

/** Codex threads keep their ID when renamed, so there is no listing to follow; delivery uses the recorded ID. */
export const codexChatSessions=(_env:NodeJS.ProcessEnv=process.env):ChatSessionLookup=>async()=>undefined;
