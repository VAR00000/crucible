import {execFile} from 'node:child_process';
import {readSuperagentChatCommand} from './backend-config.ts';
import {findCliExecutable} from '../platform/cli-runtime.ts';
import {superagentEnvironment} from '../platform/chat-environment.ts';

/**
 * The one place that reads Claude Code's session listing. Claude Code renames sessions, so a chat is
 * remembered by its stable session ID and addressed by whatever name the listing reports now.
 * If Claude Code changes `claude agents --json`, adapt the field names here.
 */
/** A chat send runs a headless Claude Code turn, so it gets more time than a 15 s hook. */
export const chatSendBudgetMs=60_000;

export type ClaudeSession={id:string;name:string;ids?:string[];names?:string[]};
/** A chat session in any CLI's listing. Copilot CLI's listing has IDs only, so a stored name stays. */
export type ChatSession={id:string;name?:string;/** Other IDs and names the listing gives the same session, such as a short ID or a title. */ids?:string[];names?:string[]};
/** Resolves to undefined when the listing cannot be read, so callers keep the stored name. */
export type ClaudeSessionLookup=(signal:AbortSignal)=>Promise<ChatSession[]|undefined>;

// `claude agents --json` could not be read without a signed-in session while writing this, so the field names are
// tolerant: every ID-like and name-like field is kept, and a session matches on any of its IDs and answers to any of its names.
const idFields=['sessionId','session_id','sessionID','id','uuid','agentId','agent_id','ref'],
  nameFields=['name','title','customTitle','custom_title','sessionName','session_name','displayName','agentName','agent_name','sessionTitle','label'];
const texts=(item:Record<string,unknown>,fields:string[])=>
  [...new Set(fields.map(field=>item[field]).filter((value):value is string=>typeof value==='string'&&!!value.trim()))];

export function parseClaudeSessions(stdout:string):ClaudeSession[]|undefined {
  let list:unknown;
  try {list=JSON.parse(stdout);} catch {return;}
  if(!Array.isArray(list))return;
  const sessions=list.flatMap(item=>{
    if(!item||typeof item!=='object')return [];
    const ids=texts(item as Record<string,unknown>,idFields),names=texts(item as Record<string,unknown>,nameFields);
    return ids.length&&names.length?[{id:ids[0]!,name:names[0]!,...(ids.length>1?{ids}:{}),...(names.length>1?{names}:{})}]:[];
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
  const named=sessions.filter(session=>session.name===key||session.names?.includes(key));
  return sessions.find(session=>hasId(session,key))??(named.length===1?named[0]:undefined);
}

const hasId=(session:ChatSession,id:string)=>session.id===id||!!session.ids?.includes(id);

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
  const found=sessions.find(item=>hasId(item,sessionId));
  // The stored name stays while the listing still answers to it under any of its name fields.
  return found?{name:found.names?.includes(session)?session:found.name??session}:{failure:`${tool} session ${session} not found. Ask the superagent to reconnect its chat.`};
}

/**
 * After a send addressed `tried` and was refused as not found: reads the listing again and returns another name the recorded
 * session answers to now, a failure when the session is gone or the listing is unreadable, or undefined when there is nothing new to try.
 */
export async function retryClaudeSession(lookup:ClaudeSessionLookup,{session,sessionId}:SessionTarget,tried:string[],signal:AbortSignal,
  tool='Claude Code'):Promise<{name:string}|{failure:string}|undefined> {
  if(!sessionId)return;
  let sessions;
  try {sessions=await lookup(signal);} catch {sessions=undefined;}
  if(!sessions)return {failure:`${tool} session ${session} not found. Its current name is unknown because the session list could not be read.`};
  const found=sessions.find(item=>hasId(item,sessionId));
  if(!found)return {failure:`${tool} session ${session} not found. Ask the superagent to reconnect its chat.`};
  const name=[found.name,...found.names??[]].find((candidate):candidate is string=>!!candidate&&!tried.includes(candidate));
  return name?{name}:undefined;
}
