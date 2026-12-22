import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {chatToolName} from '../contracts/chat-cli.ts';
import {codexChatSessions} from './codex-chat.ts';
import {copilotChatSessions} from './copilot-chat.ts';
import {claudeSessionLookup,type ChatSession} from '../agents/claude-sessions.ts';
import {WatchQueue} from './watch-queue.ts';
import type {SuperagentTool} from './superagent-queue.ts';

type Lookup=(signal:AbortSignal)=>Promise<ChatSession[]|undefined>;
/** Bounds the session listing read when a goal starts, so intake never waits on a slow or missing CLI. */
export const startLookupMs=5_000;

export function startLookups(env:NodeJS.ProcessEnv):Record<SuperagentTool,Lookup>{
  return {claude:claudeSessionLookup(env),codex:codexChatSessions(env),copilot:copilotChatSessions(env)};
}

/**
 * Run when `--as <name>` admits work (intake, submit, delegate, run). Reads the chat's session listing once, in this command's
 * environment: a recorded session that a non-empty listing no longer has is recorded as the chat's failure with the next delivery due
 * at once, so the watcher's own lookup confirms or clears it (public #85). An unreadable, empty or unavailable listing (no CLI, timeout,
 * Codex and Copilot CLI, which have no listing) changes nothing, and so does a command running inside that very chat. Returns warnings for the owner's chat:
 * the identity has no reachable chat, listener or automatic waking. Never refuses the work.
 */
export async function checkIdentityReach(state:string,name:string,{env=process.env,lookups=startLookups(env),timeoutMs=startLookupMs}:
  {env?:NodeJS.ProcessEnv;lookups?:Partial<Record<SuperagentTool,Lookup>>;timeoutMs?:number}={}):Promise<string[]>{
  try{
    if(!existsSync(join(state,'watcher','queue.sqlite')))return [];
    const queue=new WatchQueue(state,{busyMs:750,autoOwnerWake:false});
    try{
      let view=queue.startReach(name);
      if(!view)return [];
      const {chat,tool}=view,lookup=lookups[tool];
      // The command running inside the chat itself says nothing about whether that chat can be reached.
      if(chat&&!chat.failure&&!chat.leased&&chat.sessionId&&lookup&&view.reach.state!=='paused'&&env.CLAUDE_CODE_SESSION_ID!==chat.sessionId){
        let sessions:ChatSession[]|undefined;
        const signal=AbortSignal.timeout(timeoutMs);
        // A lookup that ignores its signal still cannot hold intake past the bound.
        try{sessions=await Promise.race([lookup(signal),new Promise<undefined>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}))]);}
        catch{sessions=undefined;}
        // An empty listing is as likely an unreadable one (another config directory) as a chat that is gone.
        const gone=!!sessions?.length&&!sessions.some(item=>item.id===chat.sessionId||item.ids?.includes(chat.sessionId!));
        if(gone&&queue.markChatSessionMissing(name,chat.session,chat.sessionId,chat.generation,
          `${chatToolName[tool]} session ${chat.session} not found. Ask the superagent to reconnect its chat.`,Date.now(),chat.lastDelivery??null))view=queue.startReach(name);
      }
      if(!view||view.reach.reachable||view.reach.state==='paused')return [];
      const why=view.reach.chatUnreachable?`Its chat session ${view.chat?.session??''} is unreachable${view.chat?.failure?': '+view.chat.failure:''}.`.replace('session  ','session '):
        'It has no chat, no listening session and no automatic waking.';
      return [`Warning: superagent ${name} cannot be reached, so holds and events for this work will not arrive. ${why} `+
        `From the chat that should receive them, run: crucible superagent connect --session "<this chat's current session name>" --as ${name}`];
    }finally{queue.close();}
  }catch{return [];}
}
