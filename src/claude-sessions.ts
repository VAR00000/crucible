import {execFile} from 'node:child_process';
import {readSuperagentChatCommand} from './backend-config.ts';
import {findCliExecutable} from './cli-runtime.ts';
import {superagentEnvironment} from './superagent-launcher.ts';

/**
 * The one place that reads Claude Code's session listing. Claude Code renames sessions, so a chat is
 * remembered by its stable session ID and addressed by whatever name the listing reports now.
 * If Claude Code changes `claude agents --json`, adapt the field names here.
 */
/** A chat send runs a headless Claude Code turn, so it gets more time than a 15 s hook. */
export const chatSendBudgetMs=60_000;

export type ClaudeSession={id:string;name:string};
/** A chat session in any CLI's listing. Copilot CLI's listing has IDs only, so a stored name stays. */
export type ChatSession={id:string;name?:string};
/** Resolves to undefined when the listing cannot be read, so callers keep the stored name. */
export type ClaudeSessionLookup=(signal:AbortSignal)=>Promise<ChatSession[]|undefined>;

const idFields=['sessionId','session_id','id'],nameFields=['name','title','sessionName','session_name'];
const text=(item:Record<string,unknown>,fields:string[])=>
  fields.map(field=>item[field]).find((value):value is string=>typeof value==='string'&&!!value.trim());

export function parseClaudeSessions(stdout:string):ClaudeSession[]|undefined {
  let list:unknown;
  try {list=JSON.parse(stdout);} catch {return;}
  if(!Array.isArray(list))return;
  const sessions=list.flatMap(item=>{
    if(!item||typeof item!=='object')return [];
    const id=text(item as Record<string,unknown>,idFields),name=text(item as Record<string,unknown>,nameFields);
    return id&&name?[{id,name}]:[];
  });
  // Entries without a recognisable ID and name mean the listing format changed: treat it as unreadable.
  return list.length&&!sessions.length?undefined:sessions;
}

export function claudeExecutable(){
  return process.platform==='win32'?findCliExecutable('claude'):'claude';
}

export function claudeSessionLookup(env:NodeJS.ProcessEnv):ClaudeSessionLookup {
  return signal=>{
    // A configured chat command replaces the Claude Code transport, so there is no listing to read.
    try {if(readSuperagentChatCommand(env.LOCALAPPDATA??'.'))return Promise.resolve(undefined);}
    catch {return Promise.resolve(undefined);}
    let executable:string;
    try {executable=claudeExecutable();} catch {return Promise.resolve(undefined);}
    return new Promise(resolve=>{
      execFile(executable,['agents','--json'],{signal,killSignal:'SIGKILL',windowsHide:true,env:superagentEnvironment(env),
        maxBuffer:1024*1024},(error,stdout)=>resolve(error?undefined:parseClaudeSessions(stdout)));
    });
  };
}

/** Finds a session by ID, or by a name that exactly one session has. */
export function findClaudeSession(sessions:ChatSession[],key:string){
  const named=sessions.filter(session=>session.name===key);
  return sessions.find(session=>session.id===key)??(named.length===1?named[0]:undefined);
}

export type SessionTarget={session:string;sessionId?:string|null};

/**
 * Returns the name to address now, or a failure when the recorded session ID is no longer known.
 * Without a recorded ID, or without a readable listing, the stored name is used unchanged.
 */
export async function resolveClaudeSession(lookup:ClaudeSessionLookup,{session,sessionId}:SessionTarget,signal:AbortSignal,
  tool='Claude Code'):Promise<{name:string}|{failure:string}> {
  if(!sessionId)return {name:session};
  let sessions;
  try {sessions=await lookup(signal);} catch {sessions=undefined;}
  if(!sessions)return {name:session};
  const found=sessions.find(item=>item.id===sessionId);
  return found?{name:found.name??session}:{failure:`${tool} session ${session} not found. Ask the superagent to reconnect its chat.`};
}
