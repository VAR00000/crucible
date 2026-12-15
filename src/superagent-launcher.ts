import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {closeSync,existsSync,fstatSync,openSync,readSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {superagentRun,type SuperagentLauncher,type SuperagentTool} from './superagent-queue.ts';

export type SuperagentHook={method:'superagent';id:string;event:string;tool:SuperagentTool;launcher:SuperagentLauncher;session:string|null};
export type SuperagentCredentials={name:string;state:string;token:string};

const inherited=new Set(['path','pathext','systemroot','windir','comspec','userprofile','home','homedrive','homepath',
  'appdata','localappdata','temp','tmp','tmpdir','codex_home','claude_config_dir','copilot_home']);

export function superagentEnvironment(source:NodeJS.ProcessEnv){
  return Object.fromEntries(Object.entries(source).filter(([name])=>inherited.has(name.toLowerCase())));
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
function launchCopilot({launcher,id,event}:SuperagentHook,credentials:SuperagentCredentials,session:string|null,onSession:(id:string)=>void){
  const target=session??randomUUID(),prompt=wakePrompt(event);
  const env={...superagentEnvironment(process.env),CRUCIBLE_STATE:credentials.state,CRUCIBLE_SUPERAGENT_NAME:credentials.name,
    CRUCIBLE_SUPERAGENT_RUN:id,CRUCIBLE_SUPERAGENT_WAKE:'1',CRUCIBLE_SUPERAGENT_TOKEN:credentials.token,...(session?{CRUCIBLE_SUPERAGENT_SESSION:session}:{})};
  const journal=copilotSessionJournal(target,env);
  // A standing session whose journal is gone cannot be resumed; the caller opens a new one.
  if(session&&!existsSync(journal))return Promise.resolve('missing' as const);
  if(!session&&existsSync(journal))return Promise.resolve('failed' as const);
  const offset=readSlice(journal,0,0)?.size??0;
  const child=spawn(launcher.executable,[...launcher.args,'--no-ask-user','--experimental','--session-id',target,'--prompt',prompt],
    {cwd:launcher.cwd,env,stdio:['ignore','ignore','ignore'],windowsHide:true});
  return new Promise<'finished'|'failed'|'missing'>(resolve=>{
    child.once('error',()=>resolve('failed'));
    child.once('close',code=>{
      if(code===0&&copilotJournalReceipt(journal,target,offset,prompt)){onSession(target);resolve('finished');}
      else resolve('failed');
    });
  });
}

function launch({launcher,tool,event,id}:SuperagentHook,credentials:SuperagentCredentials,session:string|null,onSession:(id:string)=>void){
  const {executable,cwd,protocol}=launcher;
  const freshClaude=!protocol&&tool==='claude'&&!session?randomUUID():undefined;
  const args=protocol?launcher.args:tool==='codex'
    ?['exec','--json',...launcher.args,...(session?['resume',session]:[]),'-']
    :[...launcher.args,'-p','--output-format','stream-json','--verbose',...(session?['--resume',session]:['--session-id',freshClaude!])];
  const env={...superagentEnvironment(process.env),CRUCIBLE_STATE:credentials.state,CRUCIBLE_SUPERAGENT_NAME:credentials.name,
    CRUCIBLE_SUPERAGENT_RUN:id,CRUCIBLE_SUPERAGENT_WAKE:'1',CRUCIBLE_SUPERAGENT_TOKEN:credentials.token,...(session?{CRUCIBLE_SUPERAGENT_SESSION:session}:{})};
  const child=spawn(executable,args,{cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true});
  let observed:string|undefined,stdout='',stderr='',read=0,mismatch=false,failedToStart=false;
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
    }catch{/* Only the session receipt is used. */}
  };
  child.stdout.on('data',(data:Buffer)=>{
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
  child.on('error',()=>{failedToStart=true;});
  return new Promise<'finished'|'failed'|'missing'>(resolve=>child.once('close',code=>{
    if(!observed&&!mismatch&&stdout)collect(stdout);
    if(code===0&&observed&&!mismatch){resolve('finished');return;}
    const unavailable=session&&!observed&&!mismatch&&!failedToStart&&code!==null&&code!==0&&(protocol?code===75:
      stderr.split(/\r?\n/).some(line=>line.includes(session)&&/\bno (?:session|conversation) found\b|\bno rollout\b/i.test(line)));
    resolve(unavailable?'missing':'failed');
  }));
}

export async function runSuperagentLauncher(request:SuperagentHook,credentials:SuperagentCredentials,onSession:(id:string)=>void){
  if(!superagentRun.test(request.id)||!superagentRun.test(request.event)||request.session&&!superagentRun.test(request.session))
    throw Error('Invalid superagent wake request.');
  const run=request.tool==='copilot'&&!request.launcher.protocol?launchCopilot:launch;
  const result=await run(request,credentials,request.session,onSession);
  return result==='missing'?run(request,credentials,null,onSession):result;
}
