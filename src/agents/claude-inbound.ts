import {chmodSync,mkdirSync,readFileSync,realpathSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {readSuperagentChatCommand} from './backend-config.ts';

/**
 * Claude Code holds a message from another session for manual approval when the sender's permission-mode class
 * (bypassing or prompting) differs from the receiving chat's. Crucible's headless sender cannot know the chat's class,
 * so the chat must accept cross-session messages. Only managed settings, the --settings flag and user settings can
 * grant `accept`; project and local files can only make it stricter. See
 * https://code.claude.com/docs/en/cross-session-messaging#control-inbound-messages
 */
export type ClaudeInbound=
  {state:'accept'|'hold'|'refuse'|'unset'|'invalid'|'unreadable'|'unwritable';path:string};

export const claudeInboundStep=
  'In the Claude Code chat run /config and set "Messages from your other sessions" to accept, '+
  'or add "crossSessionInbound": "accept" to your Claude Code user settings.';

export function claudeUserSettingsPath(env:NodeJS.ProcessEnv){
  return join(env.CLAUDE_CONFIG_DIR||join(env.USERPROFILE||homedir(),'.claude'),'settings.json');
}

function readSettings(path:string):{settings?:Record<string,unknown>;mode?:number;inbound:ClaudeInbound} {
  // A symlinked settings file (a dotfiles checkout) is read through its link.
  const entry=statSync(path,{throwIfNoEntry:false});
  if(!entry)return {settings:{},inbound:{state:'unset',path}};
  if(!entry.isFile())return {inbound:{state:'unreadable',path}};
  let settings:unknown;
  try {
    const text=readFileSync(path,'utf8');
    settings=text.trim()?JSON.parse(text):{};
  } catch {return {inbound:{state:'unreadable',path}};}
  if(!settings||typeof settings!=='object'||Array.isArray(settings))return {inbound:{state:'unreadable',path}};
  const value=(settings as Record<string,unknown>).crossSessionInbound;
  const state=value===undefined?'unset':value==='accept'||value==='hold'||value==='refuse'?value:'invalid';
  return {settings:settings as Record<string,unknown>,mode:entry.mode&0o777,inbound:{state,path}};
}

/** Reads the chat's user-level crossSessionInbound value without changing anything. */
export function readClaudeInbound(env:NodeJS.ProcessEnv):ClaudeInbound {
  return readSettings(claudeUserSettingsPath(env)).inbound;
}

/**
 * Sets crossSessionInbound to accept in Claude Code user settings when the key is unset, keeping every other key and the
 * file's permissions. An owner's explicit hold or refuse, an unrecognised value and an unreadable file are left untouched.
 * Returns the state found and whether this call wrote the file.
 */
export async function acceptClaudeInbound(env:NodeJS.ProcessEnv):Promise<ClaudeInbound&{changed:boolean}> {
  const path=claudeUserSettingsPath(env);
  const {settings,mode,inbound}=readSettings(path);
  if(inbound.state!=='unset'||!settings)return {...inbound,changed:false};
  let target=path,temporary:string|undefined;
  try {
    mkdirSync(join(path,'..'),{recursive:true});
    target=mode===undefined?path:realpathSync.native(path);
    const file=`${target}.crucible-${process.pid}.tmp`;
    temporary=file;
    writeFileSync(file,JSON.stringify({...settings,crossSessionInbound:'accept'},null,2)+'\n',{flag:'wx',flush:true,mode:mode??0o644});
    if(mode!==undefined&&process.platform!=='win32')chmodSync(file,mode);
    // Windows refuses a rename while a scanner or indexer briefly holds the file open.
    for(let attempt=0;;attempt++)try {renameSync(file,target);temporary=undefined;break;}
    catch(error){
      if(attempt>=4||!['EPERM','EBUSY','EACCES'].includes((error as NodeJS.ErrnoException).code??''))throw error;
      await sleep(100*(attempt+1));
    }
  } catch {return {state:'unwritable',path,changed:false};}
  finally {if(temporary)rmSync(temporary,{force:true});}
  return {state:'accept',path,changed:true};
}

/** One line for a connect receipt or setup status; undefined when Crucible's messages arrive without approval. */
export function claudeInboundWarning(inbound:ClaudeInbound){
  if(inbound.state==='accept')return;
  if(inbound.state==='hold'||inbound.state==='refuse')
    return `Claude Code user settings set crossSessionInbound to "${inbound.state}", so the chat `+
      (inbound.state==='hold'?'holds':'drops')+' Crucible messages. '+claudeInboundStep;
  if(inbound.state==='invalid')
    return 'Claude Code user settings have an unrecognised crossSessionInbound value, so the chat holds Crucible messages. '+claudeInboundStep;
  if(inbound.state==='unreadable'||inbound.state==='unwritable')
    return `Crucible could not ${inbound.state==='unreadable'?'read':'update'} the Claude Code user settings, `+
      'so the chat may ask to approve each Crucible message. '+claudeInboundStep;
  return 'The chat may ask to approve each Crucible message. '+claudeInboundStep;
}

/** The setup status warning for the asking chat; a configured chat command bypasses Claude Code, so it has none. */
export function chatInboundWarning(env:NodeJS.ProcessEnv){
  try {if(readSuperagentChatCommand(env.LOCALAPPDATA??'.'))return;} catch {return;}
  return claudeInboundWarning(readClaudeInbound(env));
}
