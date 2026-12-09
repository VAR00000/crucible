import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {superagentRun,type SuperagentLauncher,type SuperagentTool} from './superagent-queue.ts';

export type SuperagentHook={method:'superagent';id:string;event:string;tool:SuperagentTool;launcher:SuperagentLauncher;session:string|null};
export type SuperagentCredentials={name:string;state:string;token:string};

const inherited=new Set(['path','pathext','systemroot','windir','comspec','userprofile','home','homedrive','homepath',
  'appdata','localappdata','temp','tmp','tmpdir','codex_home','claude_config_dir','copilot_home']);

export function superagentEnvironment(source:NodeJS.ProcessEnv){
  return Object.fromEntries(Object.entries(source).filter(([name])=>inherited.has(name.toLowerCase())));
}

function launch({launcher,tool,event,id}:SuperagentHook,credentials:SuperagentCredentials,session:string|null,onSession:(id:string)=>void){
  const {executable,cwd,protocol}=launcher;
  const freshClaude=!protocol&&tool==='claude'&&!session?randomUUID():undefined;
  const args=protocol?launcher.args:tool==='codex'
    ?['exec','--json',...launcher.args,...(session?['resume',session]:[]),'-']
    :[...launcher.args,'-p','--output-format','stream-json','--verbose',...(session?['--resume',session]:['--session-id',freshClaude!])];
  const env={...superagentEnvironment(process.env),CRUCIBLE_STATE:credentials.state,CRUCIBLE_SUPERAGENT_NAME:credentials.name,
    CRUCIBLE_SUPERAGENT_RUN:id,CRUCIBLE_SUPERAGENT_TOKEN:credentials.token,...(session?{CRUCIBLE_SUPERAGENT_SESSION:session}:{})};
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
  child.stdin.end('Use the crucible-superagent skill to handle watcher event '+event+'.\n');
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
  const result=await launch(request,credentials,request.session,onSession);
  return result==='missing'?launch(request,credentials,null,onSession):result;
}
