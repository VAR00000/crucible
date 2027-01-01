import {execFileSync,spawn} from 'node:child_process';
import {mkdirSync,readFileSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,parse,resolve} from 'node:path';
import {parse as parseJson, type ParseError} from 'jsonc-parser';
import {providerSignedOut} from '../agents/claude-worker.ts';
import {superagentEnvironment} from '../platform/chat-environment.ts';
import {findCliExecutable} from '../platform/cli-runtime.ts';
import {defaultLinuxJobDirectory} from '../platform/linux-job.ts';
import {serviceUnreachable} from '../platform/unreachable-service.ts';
import {GuestFailure,guestModels,removeTurnDirectory,turnDirectory,type Guest} from './council.ts';
import {copyCodexLogin} from './council-login.ts';
import {watchCommandEntry} from './watch-security.ts';

// Keep network settings local to Council. Preserve spelling for clients that distinguish http_proxy from HTTP_PROXY.
const networkSettings=new Set(['http_proxy','https_proxy','no_proxy','ssl_cert_file','node_extra_ca_certs','codex_proxy_cert']);

// Use one fresh, bounded print turn per guest. Only the private Council transcript crosses turns.
// Pin both guest bindings for this experiment. No factory role, tracker, continuation or host token.
export function guestLaunch(guest:Guest,root:string,source:NodeJS.ProcessEnv){
  const cwd=join(root,'work'),home=join(root,'home'),temp=join(root,'tmp');
  const env=superagentEnvironment(source);
  for(const [key,value] of Object.entries(source)){
    if(networkSettings.has(key.toLowerCase()))env[key]=value;
  }
  for(const key of Object.keys(env)){
    if(/^(?:home|homedrive|homepath|userprofile|appdata|localappdata|claude_config_dir|codex_home|copilot_home|tmp|temp|tmpdir)$/i.test(key))delete env[key];
  }
  Object.assign(env,{HOME:home,USERPROFILE:home,APPDATA:join(home,'Roaming'),LOCALAPPDATA:join(home,'Local'),
    TMPDIR:temp,TEMP:temp,TMP:temp});
  // The keeper outlives the wrapper. Its job registry must not recreate a removed profile.
  if(process.platform==='linux')env.CRUCIBLE_LINUX_JOB_DIRECTORY??=defaultLinuxJobDirectory(source);
  if(process.platform==='win32'){
    env.HOMEDRIVE=parse(home).root.slice(0,-1);
    env.HOMEPATH=home.slice(env.HOMEDRIVE.length);
  }
  const model=guestModels[guest],effort='low';
  if(guest==='copilot'){
    env.COPILOT_HOME=join(home,'.copilot');
    env.COPILOT_DISABLE_LOGIN_SHELL_ENV='1';
    env.COPILOT_AUTO_UPDATE='false';
    // The only allowlisted tool is itself disabled. Never interpret the discussion as a command line.
    const args=['--model',model,'--reasoning-effort',effort,'--silent','--stream=off','--no-custom-instructions',
      '--disable-builtin-mcps','--available-tools=ask_user','--no-ask-user','--sync-session=off'];
    return {args,env,cwd};
  }
  env.CODEX_HOME=join(home,'.codex');
  const disabled=['shell_tool','shell_snapshot','view_image','apps','plugins','hooks','memories','multi_agent','multi_agent_v2',
    'image_generation','skill_search','skill_mcp_dependency_install','standalone_web_search','goals'];
  const file=join(root,'answer.txt'),catalog=join(root,'models.json');
  const args=['exec','--model',model,'--ephemeral','--ignore-user-config','--ignore-rules','--skip-git-repo-check',
    '--sandbox','read-only','-c','model_reasoning_effort="'+effort+'"','-c','web_search="disabled"','-c','project_doc_max_bytes=0',
    '-c','model_catalog_json='+JSON.stringify(catalog),'--enable','skip_host_skill_discovery',
    ...disabled.flatMap(name=>['--disable',name]),'--output-last-message',file,'-'];
  return {args,env,file,cwd,catalog,model,effort};
}

// Keep the credential file shared, including refreshes. Never copy a configuration tree or write
// a stale snapshot back over a more recent login. Codex rejects hard links during atomic replacement.
function codexLogin(from:string,to:string){
  for(const name of ['auth.json','auth.lock']){
    const file=resolve(from,name);
    if(!statSync(file,{throwIfNoEntry:false})?.isFile())continue;
    try{symlinkSync(file,join(to,name),'file');}
    catch(error){
      const code=(error as NodeJS.ErrnoException).code;
      if(name==='auth.json'&&process.platform==='win32'&&(code==='EPERM'||code==='EACCES'))
        return copyCodexLogin(file,join(to,name));
      throw new GuestFailure('loginLink');
    }
  }
}

// Copilot stores account selectors alongside trusted folders and installed plugins.
// Select only the active account. The OS keyring remains available to the signed-in user.
function copilotLogin(from:string,to:string){
  const path=join(from,'config.json');
  if(!statSync(path,{throwIfNoEntry:false})?.isFile())return;
  const errors:ParseError[]=[];
  const config=parseJson(readFileSync(path,'utf8'),errors,{allowTrailingComma:true});
  if(errors.length||!config)return;
  const users=config.loggedInUsers??config.logged_in_users;
  const user=config.lastLoggedInUser??config.last_logged_in_user??(users?.length===1?users[0]:undefined);
  if(typeof user?.host!=='string'||typeof user.login!=='string')return;
  const account={host:user.host,login:user.login};
  const key=account.host+':'+account.login;
  const token=config.authTokens?.[key+':github']?.token??(config.copilotTokens??config.copilot_tokens)?.[key];
  writeFileSync(join(to,'config.json'),JSON.stringify({lastLoggedInUser:account,loggedInUsers:[account],
    ...(typeof token==='string'?{copilotTokens:{[key]:token}}:{})}),{mode:0o600,flag:'wx'});
  return true;
}

// Ask gh only for its active github.com credential. Do not mount hosts.yml, copy
// another account, or let inherited token overrides select a different identity.
function githubLogin(source:NodeJS.ProcessEnv,env:NodeJS.ProcessEnv,cwd:string){
  const settings=superagentEnvironment(source);
  if(source.GH_CONFIG_DIR)settings.GH_CONFIG_DIR=source.GH_CONFIG_DIR;
  if(source.XDG_CONFIG_HOME)settings.XDG_CONFIG_HOME=source.XDG_CONFIG_HOME;
  try{
    const token=execFileSync(process.platform==='win32'?'gh.exe':'gh',['auth','token','--hostname','github.com'],{
      cwd,env:settings,encoding:'utf8',windowsHide:true,timeout:5000,maxBuffer:8192,stdio:['ignore','pipe','ignore'],
    }).trim();
    if(/^\S+$/.test(token))env.GH_TOKEN=token;
  }catch{/* No gh login. Copilot can still authenticate from the OS keyring. */}
}

export function prepareGuest(guest:Guest,root:string,source:NodeJS.ProcessEnv){
  const launch=guestLaunch(guest,root,source),{env,cwd}=launch;
  const owner=source.USERPROFILE||source.HOME||homedir();
  for(const path of [cwd,env.TMPDIR!,env.APPDATA!,env.LOCALAPPDATA!,env.CODEX_HOME??env.COPILOT_HOME!])
    mkdirSync(path,{recursive:true,mode:0o700});
  let finish:(()=>void)|undefined;
  if(launch.catalog){
    finish=codexLogin(source.CODEX_HOME||join(owner,'.codex'),env.CODEX_HOME!);
    // The bundled Sol catalog opts back into multi-agent tools even with both feature flags off.
    // A direct text model has neither the code-mode executor nor the patch tool.
    const {model,effort}=launch;
    writeFileSync(launch.catalog,JSON.stringify({models:[{slug:model,display_name:model,default_reasoning_level:effort,
      supported_reasoning_levels:[{effort,description:'Low'}],shell_type:'disabled',visibility:'list',supported_in_api:true,
      support_verbosity:false,priority:1,base_instructions:'You are a Council guest. Return text only.',
      truncation_policy:{mode:'tokens',limit:10000},experimental_supported_tools:[],tool_mode:'direct',
      apply_patch_tool_type:null,multi_agent_version:null}]}),{mode:0o600,flag:'wx'});
  }else if(!copilotLogin(source.COPILOT_HOME||join(owner,'.copilot'),env.COPILOT_HOME!)){
    githubLogin(source,env,cwd);
  }
  return {...launch,finish};
}

function signedOut(stderr:string){
  return stderr.split(/\r?\n/).some(line=>{
    const text=line.trim().replace(/^error:\s*/i,'');
    return providerSignedOut(text)||/^(?:No authentication information found|Not signed in|Authentication required)\b/i.test(text);
  });
}

// The existing watcher wrapper enters a kill-on-close job before starting the executable. It also
// exits when its parent disappears, so interrupting the chat does not leave an orphan guest.
/** What a guest says when nothing answers it; Codex words it in its own way (#1310). */
const disconnected=(text:string)=>serviceUnreachable(text)||/error sending request|Reconnecting\.{3}|stream disconnected/i.test(text);
export function runGuestProcess(executable:string,args:string[],cwd:string,env:NodeJS.ProcessEnv,input:string,signal:AbortSignal){
  signal.throwIfAborted();
  return new Promise<string>((resolve,reject)=>{
    const child=spawn(process.execPath,[watchCommandEntry],{cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe','ipc']});
    const stop=()=>{child.kill('SIGKILL');};
    const chunks:Buffer[]=[];
    let bytes=0,failed=false;
    const fail=()=>{failed=true;stop();};
    signal.addEventListener('abort',stop,{once:true});
    child.on('error',fail);
    child.stdin!.on('error',fail);
    // Drain diagnostics even on success. Never pass provider text into an exception or Council history.
    let diagnostics='';
    child.stderr!.setEncoding('utf8').on('data',(text:string)=>{diagnostics=(diagnostics+text).slice(-16_384);});
    child.stdout!.on('data',(chunk:Buffer)=>{
      bytes+=chunk.length;
      if(bytes>64*1024)fail();
      else chunks.push(chunk);
    });
    child.once('close',code=>{
      signal.removeEventListener('abort',stop);
      if(bytes>64*1024)reject(new GuestFailure('overflow'));
      else if(code!==0&&signedOut(diagnostics))reject(new GuestFailure('signedOut'));
      else if(code!==0&&disconnected(diagnostics))reject(new GuestFailure('connection'));
      else if(/\b(?:falling back to|switching to) (?:a different |another |default )?model\b/i.test(diagnostics)||
        code!==0&&/\b(?:model[_ -](?:not[_ -]found|not[_ -]supported|unavailable)|(?:invalid|unsupported|unknown|unavailable) model|model\b[^\r\n]{0,160}\b(?:not (?:available|supported|allowed|enabled|found)|unavailable|disabled|does not exist)|no access to (?:the )?model)\b/i.test(diagnostics))
        reject(new GuestFailure('model'));
      else if(failed||code!==0||signal.aborted)reject(Error('Council guest did not complete.'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    child.send({method:'command',command:{executable,args},cwd},error=>{if(error)fail();});
    child.stdin!.end(input+'\n');
  });
}

export async function withGuestProfile(guest:Guest,revision:string,source:NodeJS.ProcessEnv,
  run:(launch:ReturnType<typeof guestLaunch>)=>Promise<string>){
  const root=turnDirectory(revision);
  mkdirSync(root,{mode:0o700});
  try{
    const {finish,...launch}=prepareGuest(guest,root,source);
    try{return await run(launch);}
    finally{finish?.();}
  }
  finally{removeTurnDirectory(revision);}
}

export async function guestTurn(guest:Guest,prompt:string,parent:AbortSignal,revision:string,locate=findCliExecutable){
  let executable:string;
  // Cause left out: the search for the program fails only when there is none.
  try{executable=locate(guest);}catch{throw new GuestFailure('missing');}
  // Let a normal interrupt unwind the wrapper and profile. A hard kill is recovered by status.
  const stop=new AbortController(),cancel=()=>stop.abort();
  const signal=AbortSignal.any([parent,stop.signal]);
  process.once('SIGINT',cancel);
  process.once('SIGTERM',cancel);
  try{
    const reply=await withGuestProfile(guest,revision,process.env,async({args,env,file,cwd})=>{
      // A signed-out Codex exec can keep reconnecting until the deadline. Check locally without the brief.
      if(guest==='codex')await runGuestProcess(executable,['login','status'],cwd,env,'',signal);
      // Copilot expands @file references in a prompt. JSON escapes preserve the data without attaching files.
      const input=guest==='copilot'?prompt.replaceAll('@','\\u0040'):prompt;
      const stdout=await runGuestProcess(executable,args,cwd,env,input,signal);
      return (file?readFileSync(file,'utf8'):stdout).replace(/\r?\n$/,'');
    });
    signal.throwIfAborted();
    return reply;
  }catch(error){
    if(stop.signal.aborted)throw new GuestFailure('interrupted');
    throw error;
  }finally{
    process.off('SIGINT',cancel);
    process.off('SIGTERM',cancel);
  }
}
