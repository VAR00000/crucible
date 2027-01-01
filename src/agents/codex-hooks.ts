import type {CodexConnection} from './codex-connection.ts';
import type {PreparedMvpHooks} from '../guard/mvp-native-hooks.ts';
import {realIdentity} from '../platform/path-identity.ts';

export interface CodexHook {
 key:string;currentHash:string;sourcePath:string;trustStatus:'managed'|'trusted'|'untrusted'|'modified';enabled:boolean;
 handler?:{command?:string};eventName?:string;
 handlerType?:string;source?:string;matcher?:string;timeoutSec?:number;async?:boolean;
}
export interface CodexHookInventory {cwd:string;hooks:CodexHook[];needsReview:CodexHook[];errors:number;warnings:number}

// Only Windows paths ignore case.

/** Startup must use cwd listing: thread inventory can defer plugin-content verification. */
async function inspectCodexHooks(connection:Pick<CodexConnection,'request'>,cwd:string,threadId?:string):Promise<CodexHookInventory>{
 const response=await connection.request<{data:{cwd:string;hooks:(CodexHook&{command?:string})[];errors:unknown[];warnings:unknown[]}[]}>('hooks/list',threadId?{threadId}:{cwds:[cwd]});
 if(!response||!Array.isArray(response.data)||response.data.length!==1)throw Error('Invalid Codex hook inventory');
 const entry=response.data[0]!;
 try{
  if(!entry||typeof entry.cwd!=='string'||realIdentity(entry.cwd)!==realIdentity(cwd)
   ||!Array.isArray(entry.hooks)||!Array.isArray(entry.errors)||!Array.isArray(entry.warnings))throw Error('Invalid inventory scope');
  for(const hook of entry.hooks){
   if(!hook||[hook.key,hook.currentHash,hook.sourcePath].some(value=>typeof value!=='string'||!value.trim())
    ||typeof hook.enabled!=='boolean'||!['trusted','managed','untrusted','modified'].includes(hook.trustStatus))throw Error('Invalid hook metadata');
  }
 }catch(error){throw Error('Invalid Codex hook inventory: '+(error as Error).message);}
 const hooks=entry.hooks.map(hook=>({key:hook.key,currentHash:hook.currentHash,sourcePath:hook.sourcePath,trustStatus:hook.trustStatus,enabled:hook.enabled,
  ...(typeof hook.command==='string'&&hook.handlerType==='command'?{handler:{command:hook.command}}:typeof hook.handler?.command==='string'?{handler:{command:hook.handler.command}}:{}),
  ...(typeof hook.eventName==='string'?{eventName:hook.eventName}:{}),
  ...(typeof hook.handlerType==='string'?{handlerType:hook.handlerType}:{}),...(typeof hook.source==='string'?{source:hook.source}:{}),
  ...(typeof hook.matcher==='string'?{matcher:hook.matcher}:{}),...(typeof hook.timeoutSec==='number'?{timeoutSec:hook.timeoutSec}:{}),
  ...(typeof hook.async==='boolean'?{async:hook.async}:{})}));
 return {cwd:entry.cwd,hooks,needsReview:hooks.filter(hook=>hook.trustStatus==='untrusted'||hook.trustStatus==='modified'),errors:entry.errors.length,warnings:entry.warnings.length};
}

export class CodexHookPrerequisiteError extends Error {readonly code='CODEX_HOOK_PREREQUISITE';}

export async function readCodexHooks(connection:Pick<CodexConnection,'request'>,cwd:string,threadId?:string):Promise<CodexHookInventory>{
 try{return await inspectCodexHooks(connection,cwd,threadId);}
 catch(error){throw new CodexHookPrerequisiteError('Native Codex hook inventory unavailable: '+String(error));}
}

/** Only exact generated session guard definitions receive approval; caller retains cwd plugin review. */
export async function admitCodexMvpHook(connection:Pick<CodexConnection,'request'>,cwd:string,thread:string,command:string,
 approve:(state:Record<string,{trusted_hash:string}>)=>Promise<void>,definitions?:PreparedMvpHooks['codexHooks']):Promise<CodexHookInventory>{
 const events=['PreToolUse','PostToolUse','SessionStart','SubagentStart'] as const;
 const expected=definitions?events.flatMap(event=>(definitions[event]??[]).map(({matcher})=>({
  eventName:event[0]!.toLowerCase()+event.slice(1),matcher,
 }))):[{eventName:'preToolUse',matcher:'.*'}];
 const inspect=async()=>{
  const inventory=await readCodexHooks(connection,cwd,thread);
  if(inventory.errors)throw new CodexHookPrerequisiteError('Native Codex thread hook loading failed; inspect native hook errors before resuming');
  if(new Set(inventory.hooks.map(hook=>hook.key)).size!==inventory.hooks.length)
   throw new CodexHookPrerequisiteError('Native Codex hook inventory contains duplicate keys');
  const owned=expected.map(definition=>{
   const matches=inventory.hooks.filter(hook=>hook.source==='sessionFlags'&&hook.handlerType==='command'&&hook.handler?.command===command
    &&hook.eventName===definition.eventName&&hook.matcher===definition.matcher&&hook.timeoutSec===15&&hook.async===false);
   if(matches.length!==1||!matches[0]!.enabled||!/^sha256:[a-f\d]{64}$/.test(matches[0]!.currentHash)
    ||!['trusted','untrusted'].includes(matches[0]!.trustStatus))
    throw new CodexHookPrerequisiteError('Native Codex MVP hook definition is missing, disabled or changed; inspect the retained native inventory before resuming');
   return matches[0]!;
  });
  if(inventory.needsReview.some(hook=>!owned.some(item=>item.key===hook.key)))
   throw new CodexHookPrerequisiteError('Native Codex thread hooks require ordinary provider review before role execution');
  return {inventory,hooks:owned};
 };
 const before=await inspect();
 if(before.hooks.some(hook=>hook.trustStatus==='untrusted'))try{
  await approve(Object.fromEntries(before.hooks.map(hook=>[hook.key,{trusted_hash:hook.currentHash}])));
 }
 catch(error){throw new CodexHookPrerequisiteError('Native Codex scoped hook approval unavailable: '+String(error));}
 const after=await inspect();
 if(after.hooks.some((hook,index)=>hook.key!==before.hooks[index]!.key||hook.currentHash!==before.hooks[index]!.currentHash||hook.trustStatus!=='trusted'))
  throw new CodexHookPrerequisiteError('Native Codex MVP hook approval was not confirmed for the exact generated definition; review the retained policy before resuming');
 return after.inventory;
}
