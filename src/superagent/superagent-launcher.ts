import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {closeSync,existsSync,fstatSync,openSync,readSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {redactProbeOutput} from '../checks/environments.ts';
import {superagentRun,type SuperagentLauncher,type SuperagentTool} from './superagent-queue.ts';

export type SuperagentHook={method:'superagent';id:string;event:string;tool:SuperagentTool;launcher:SuperagentLauncher;session:string|null};
export type SuperagentCredentials={name:string;state:string;token:string};

import {superagentEnvironment} from '../platform/chat-environment.ts';
export {superagentEnvironment} from '../platform/chat-environment.ts';

/** A CLI's own words for a failed run, from the last JSON lines it printed: Claude Code's error result, or Codex's failed turn. */
function reportedFailure(output:string){
  for(const line of output.split('\n').reverse())try{
    const item=JSON.parse(line),said:unknown=item?.is_error?item.result:item?.error?.message??(item?.type==='error'?item.message:undefined);
    if(typeof said==='string'&&said.trim())return said;
  }catch{/* A cut first line, or no JSON. */}
}
const secretName='[\\w-]*(?:api[-_ ]?key|token|secret|passw(?:or)?d|passphrase|credential|signature|private[-_ ]?key)s?';
// A quoted value ends at its closing quote, also inside a JSON text that is quoted itself.
const secretField=new RegExp(`((?:${secretName}|(?<![\\w-])(?:pass|pwd))["'\\\\]*\\s*[:=]\\s*|(?<![\\w-])--?(?:${secretName}|pass|pwd|authorization|cookies?)[\\s=]\\s*(?:(?:bearer|basic)\\s+)?)(?:\\\\"[^"]*"?|"(?:[^"\\\\]|\\\\.)*"?|'[^']*'?|[^\\s"',;]+)`,'gi');
const secretHeader=/((?:authorization|cookies?)["'\\]*\s*[:=]).+/gi;
/**
 * Names made of words and numbers, such as `claude-haiku-4-5-20251001` or `node-v24-win-x64`, and session IDs are no credentials.
 * A Windows Store or WinGet folder ends with its publisher's 13 characters.
 */
function plainName(run:string){
  if(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(run))return true;
  const parts=run.replace(/_[\da-hjkmnp-tv-z]{13}$/,'').split(/[-_]/);
  // A grouped key has a letter beside a digit in every group, a name in one or two.
  return parts.every(part=>/^(?:[a-z]*\d{0,3}|\d+[a-z]?)$/i.test(part))&&parts.filter(part=>/[a-z]\d|\d[a-z]/i.test(part)).length<3;
}
/**
 * What a program said, fit for the log, the pause and the escalation, which also reach notifications and other superagents: without control
 * characters, values of secret-named fields, options and headers, and random strings, also where one is a folder's name in a path: a key can stand
 * beside a slash or a backslash too. Names and session IDs stay readable. Cut last, so a credential that crosses the limit does not stay in part.
 */
export function launcherWords(text:string){
  // The placeholder is one character that no other rule splits.
  return redactProbeOutput(text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x1f\x7f]+/g,' ')
    .replace(secretHeader,'$1 \0').replace(secretField,'$1\0'))
    .replace(/[\w+=-]{16,}/g,run=>/\d/.test(run)&&/[a-z]/i.test(run)&&!plainName(run)?'\0':run)
    .replaceAll('\0','[credential redacted]').trim().slice(0,300);
}
/** Why a launch failed, for the owner (#1091): how the program ended and what it said about it, without credentials. */
function launchFailure({code,error,stderr='',stdout='',mismatch}:{code?:number|null;error?:Error;stderr?:string;stdout?:string;mismatch?:boolean}){
  const lines=(reportedFailure(stdout)??stderr).split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  const said=lines.findLast(line=>/\b(?:error|fail\w*|invalid|denied|unknown|unauthorized|not|limit)\b/i.test(line))??lines.at(-1);
  const how=error?'could not start: '+launcherWords(error.message):mismatch?'opened another session than the one it was asked for':
    code===0?'ended without confirming its session':code===null?'was stopped':'ended with exit code '+code;
  return `The launcher ${how}${said&&!error?': '+launcherWords(said):''}`.replace(/[^.!?]$/,'$&.');
}

const wakePrompt=(event:string)=>'Use the crucible-superagent skill to handle watcher event '+event+'.';
const environmentValue=(env:NodeJS.ProcessEnv,name:string)=>
  Object.entries(env).find(([key,value])=>key.toLowerCase()===name&&value)?.[1];

/** Copilot's own record of a session, where the native workers also read their receipts. */
export function copilotSessionJournal(session:string,env:NodeJS.ProcessEnv){
  const home=environmentValue(env,'copilot_home')??join(environmentValue(env,'userprofile')??homedir(),'.copilot');
  return join(home,'session-state',session,'events.jsonl');
}

function readSlice(path:string,start:number,limit:number){
  let fd:number|undefined;
  try{
    fd=openSync(path,'r');
    const size=fstatSync(fd).size,buffer=Buffer.alloc(Math.max(0,Math.min(limit,size-start)));
    const count=buffer.length?readSync(fd,buffer,0,buffer.length,start):0;
    return {size,text:buffer.subarray(0,count).toString('utf8')};
  }catch{return;}
  finally{if(fd!==undefined)closeSync(fd);}
}

/**
 * The run's receipt: the journal opens with this session's session.start, and after `offset` (its size before the
 * run) holds this run's own prompt as a top-level user message. A resumed run therefore cannot pass on old history.
 */
export function copilotJournalReceipt(journal:string,session:string,offset:number,prompt:string){
  const head=readSlice(journal,0,65_536);
  if(!head)return false;
  try{
    const first=JSON.parse(head.text.split('\n',1)[0]!);
    if(first?.type!=='session.start'||first.data?.sessionId!==session)return false;
  }catch{return false;}
  const tail=readSlice(journal,offset,4*1024*1024);
  return !!tail?.text.split('\n').some(line=>{
    try{const item=JSON.parse(line);return item?.type==='user.message'&&!item.agentId&&item.data?.content===prompt;}
    catch{return false;}
  });
}

/**
 * The built-in Copilot launcher (#780) uses the flags Crucible's Copilot workers and setup probe already rely on:
 * `--experimental --session-id <uuid>` opens or resumes a session, `--prompt` runs one turn without asking.
 */
function launchCopilot({launcher,id,event}:SuperagentHook,credentials:SuperagentCredentials,session:string|null,onSession:(id:string)=>void,onFailure:(reason:string)=>void){
  const target=session??randomUUID(),prompt=wakePrompt(event);
  const env={...superagentEnvironment(process.env),CRUCIBLE_STATE:credentials.state,CRUCIBLE_SUPERAGENT_NAME:credentials.name,
    CRUCIBLE_SUPERAGENT_RUN:id,CRUCIBLE_SUPERAGENT_WAKE:'1',CRUCIBLE_SUPERAGENT_TOKEN:credentials.token,...(session?{CRUCIBLE_SUPERAGENT_SESSION:session}:{})};
  const journal=copilotSessionJournal(target,env);
  // A standing session whose journal is gone cannot be resumed; the caller opens a new one.
  if(session&&!existsSync(journal))return Promise.resolve('missing' as const);
  if(!session&&existsSync(journal))return Promise.resolve('failed' as const);
  const offset=readSlice(journal,0,0)?.size??0;
  const child=spawn(launcher.executable,[...launcher.args,'--no-ask-user','--experimental','--session-id',target,'--prompt',prompt],
    {cwd:launcher.cwd,env,stdio:['ignore','ignore','pipe'],windowsHide:true});
  let stderr='';
  child.stderr.on('data',(data:Buffer)=>{stderr=(stderr+data.toString('utf8')).slice(-8192);});
  return new Promise<'finished'|'failed'|'missing'>(resolve=>{
    let failed:Error|undefined;
    child.once('error',error=>{failed=error;onFailure(launchFailure({error}));resolve('failed');});
    child.once('exit',code=>{
      const finished=code===0&&copilotJournalReceipt(journal,target,offset,prompt);
      if(finished)onSession(target);
      // The last words of a failed run can arrive after its exit. A helper that Copilot left running may hold the pipe open for good, so the
      // wait is short, and the pipe is let go: this process, which the wake waits for, could not end before the helper.
      const end=()=>{
        clearTimeout(limit);
        child.stderr.off('close',end).destroy();
        if(!finished&&!failed)onFailure(launchFailure({code,stderr}));
        resolve(finished?'finished':'failed');
      };
      const limit=setTimeout(end,finished?0:500);
      child.stderr.once('close',end);
    });
  });
}

function launch({launcher,tool,event,id}:SuperagentHook,credentials:SuperagentCredentials,session:string|null,onSession:(id:string)=>void,onFailure:(reason:string)=>void){
  const {executable,cwd,protocol}=launcher;
  const freshClaude=!protocol&&tool==='claude'&&!session?randomUUID():undefined;
  const args=protocol?launcher.args:tool==='codex'
    ?['exec','--json',...launcher.args,...(session?['resume',session]:[]),'-']
    :[...launcher.args,'-p','--output-format','stream-json','--verbose',...(session?['--resume',session]:['--session-id',freshClaude!])];
  const env={...superagentEnvironment(process.env),CRUCIBLE_STATE:credentials.state,CRUCIBLE_SUPERAGENT_NAME:credentials.name,
    CRUCIBLE_SUPERAGENT_RUN:id,CRUCIBLE_SUPERAGENT_WAKE:'1',CRUCIBLE_SUPERAGENT_TOKEN:credentials.token,...(session?{CRUCIBLE_SUPERAGENT_SESSION:session}:{})};
  const child=spawn(executable,args,{cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true});
  let observed:string|undefined,stdout='',stderr='',ending='',read=0,mismatch=false,failedToStart:Error|undefined;
  const collect=(line:string)=>{
    try{
      const item=JSON.parse(line);
      const receipt:unknown=protocol?item?.session:tool==='codex'&&item?.type==='thread.started'?item.thread_id:
        tool==='claude'&&item?.type==='system'&&item.subtype==='init'?item.session_id:undefined;
      if(typeof receipt!=='string'||!superagentRun.test(receipt))return;
      if((session??freshClaude)&&(session??freshClaude)!==receipt){
        mismatch=true;
        // A run on another session must not go on handling the event with this identity's credential.
        child.kill();
        return;
      }
      if(!observed){observed=receipt;onSession(receipt);}
    }catch{/* Only the session receipt is used, and after a failure its reason. */}
  };
  child.stdout.on('data',(data:Buffer)=>{
    ending=(ending+data.toString('utf8')).slice(-8192);
    if(observed||mismatch||read>=65_536)return;
    stdout+=data.subarray(0,65_536-read).toString('utf8');
    read+=data.length;
    let end:number;
    while(!observed&&!mismatch&&(end=stdout.indexOf('\n'))>=0){
      collect(stdout.slice(0,end));
      stdout=stdout.slice(end+1);
    }
  });
  child.stderr.on('data',(data:Buffer)=>{if(stderr.length<8192)stderr+=data.subarray(0,8192-stderr.length).toString('utf8');});
  child.stdin.on('error',()=>{});
  child.stdin.end(wakePrompt(event)+'\n');
  child.on('error',error=>{failedToStart??=error;});
  return new Promise<'finished'|'failed'|'missing'>(resolve=>child.once('close',code=>{
    if(!observed&&!mismatch&&stdout)collect(stdout);
    if(code===0&&observed&&!mismatch){resolve('finished');return;}
    const unavailable=session&&!observed&&!mismatch&&!failedToStart&&code!==null&&code!==0&&(protocol?code===75:
      stderr.split(/\r?\n/).some(line=>line.includes(session)&&/\bno (?:session|conversation) found\b|\bno rollout\b/i.test(line)));
    if(!unavailable)onFailure(launchFailure({code,error:failedToStart,stderr,stdout:protocol?'':ending,mismatch}));
    resolve(unavailable?'missing':'failed');
  }));
}

export async function runSuperagentLauncher(request:SuperagentHook,credentials:SuperagentCredentials,onSession:(id:string)=>void,onFailure:(reason:string)=>void=()=>{}){
  if(!superagentRun.test(request.id)||!superagentRun.test(request.event)||request.session&&!superagentRun.test(request.session))
    throw Error('Invalid superagent wake request.');
  const run=request.tool==='copilot'&&!request.launcher.protocol?launchCopilot:launch;
  const result=await run(request,credentials,request.session,onSession,onFailure);
  return result==='missing'?run(request,credentials,null,onSession,onFailure):result;
}
