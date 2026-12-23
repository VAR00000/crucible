import {execFile} from 'node:child_process';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {appendFileSync,readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve,sep} from 'node:path';
import {samePath} from '../platform/path-identity.ts';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {CODEBASE_MEMORY_SERVER,acquireCodebaseMemoryIndexLease,observeCodebaseMemoryProject,
 refreshCodebaseMemoryIndex,releaseCodebaseMemoryIndexLease,withCodebaseMemoryProjectLock,type CodebaseMemoryExpectation} from './codebase-memory.ts';
import {resolveCodebaseMemoryLimits,type CodebaseMemoryLimits} from './codebase-memory-limits.ts';
import {shellSegments,type HookProvider} from '../guard/mvp-hook.ts';
import {isShellTool} from '../guard/mvp-read-shell.ts';
import {codebaseMemoryHookUsagePath} from './codebase-memory-usage.ts';

export const CODEBASE_MEMORY_SESSION_MATCHER='startup|resume|clear|compact';
export const CODEBASE_MEMORY_SHELL_MATCHER='Bash|bash|PowerShell|powershell|pwsh|powershell_command|exec_command|shell_command';
const run=promisify(execFile);
const nativeReads=new Set(['read','view','grep','glob']);
const searchCommands=/^(?:"[^"]*[\\/])?(?:rg|grep|egrep|fgrep|ack|ugrep|select-string|sls)(?:\.exe)?"?(?:\s|$)/i;
const readCommands=/^(?:cat|gc|type|get-content|head|tail|sed|less|more|ls|dir|get-childitem)(?:\.exe)?(?:\s|$)/i;
const shellParts=(command:string)=>shellSegments(command.trim().replace(/^&\s+/,''))??[];

export function nativeHookToolCall(input:Record<string,unknown>){
 const name=input.tool_name??input.toolName;
 let args=input.tool_input??input.toolArgs;
 if(typeof name!=='string')return;
 if(typeof args==='string'){try{args=JSON.parse(args);}catch{return;}}
 const value=(args&&typeof args==='object'?args:{}) as Record<string,unknown>;
 const script=value.command??value.cmd??value.script??value.code;
 return {name,args:value,command:isShellTool(name.toLowerCase())&&typeof script==='string'?script:undefined};
}


export const isCodebaseMemoryGraphTool=(name:string)=>{
 const lower=name.toLowerCase();
 return lower.startsWith(CODEBASE_MEMORY_SERVER+'-')||lower.startsWith('mcp__'+CODEBASE_MEMORY_SERVER+'__');
};

/** Count observed, admitted tool calls. One shell tool call counts once even when it reads several files. */
export function recordCodebaseMemoryUsage(directory:string,input:Record<string,unknown>):void{
 const call=nativeHookToolCall(input);if(!call)return;
 const name=call.name.toLowerCase();
 const kind=isCodebaseMemoryGraphTool(name)?'graphCalls':
  nativeReads.has(name)?'nativeReads':
  call.command&&shellParts(call.command).some(part=>searchCommands.test(part)||readCommands.test(part))?'shellReads':undefined;
 if(kind)appendFileSync(codebaseMemoryHookUsagePath(directory),JSON.stringify({kind,at:Date.now()})+'\n','utf8');
}

export function isCodebaseMemoryCommitTool(input:Record<string,unknown>):boolean{
 const command=nativeHookToolCall(input)?.command;
 return !!command&&shellParts(command).some(part=>
  // One way to read each option (-c matches -C under /i; bare values cannot start with a quote), so failing is linear.
  /^(?:"[^"]*[\\/])?git(?:\.exe)?"?\s+(?:-c\s+(?:"[^"]+"|'[^']+'|[^\s"']\S*)\s+)*commit(?:\s|$)/i.test(part));
}

export function previouslyIndexedHead(directory:string):string|undefined{
 try{return readFileSync(join(directory,'codebase-memory-head'),'utf8');}
 catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
}

function remainingBudget(timeoutMs:number):()=>number{
 const deadline=performance.now()+timeoutMs;
 return ()=>{
  const remaining=Math.floor(deadline-performance.now());
  if(remaining<=0)throw Error('Codebase Memory budget exhausted');
  return remaining;
 };
}

export async function readHead(workspace:string,timeout:number):Promise<string>{
 const {stdout}=await run('git',['-c','core.longpaths=true','rev-parse','HEAD'],{cwd:workspace,env:projectGitEnvironment(),windowsHide:true,timeout});
 return stdout.trim();
}

/** Refresh the worktree graph at most once per observed HEAD. A failed refresh leaves the previous revision. */
export async function refreshCodebaseMemoryForHead(directory:string,workspace:string,index:()=>Promise<boolean>,
 remainingMs=()=>60_000,reuse=true):Promise<boolean>{
 const head=await readHead(workspace,remainingMs());
 if(reuse&&previouslyIndexedHead(directory)===head)return true;
 if(!await index())return false;
 const temporary=join(directory,'codebase-memory-head-'+randomUUID()+'.tmp');
 writeFileSync(temporary,head,{flag:'wx'});
 renameSync(temporary,join(directory,'codebase-memory-head'));
 return true;
}

export async function indexInvocationCodebaseMemory(directory:string,invocation:string,memory:CodebaseMemoryExpectation,
 timeoutMs:number,record:(name:string,value:unknown)=>void,startup=false,limits:CodebaseMemoryLimits=resolveCodebaseMemoryLimits()):Promise<{indexed:boolean;reason?:string;commit?:string}>{
 const {executable,workspace,project}=memory,environment={...process.env,CBM_CACHE_DIR:memory.cache,CBM_RUNTIME_DIR:memory.runtime};
 const remainingMs=remainingBudget(timeoutMs);
 // The startup receipt keeps what startup indexed; a refresh after a commit or at exit records its CLI result beside it, never over it.
 const receipt=startup?'codebase-memory-index':'codebase-memory-refresh-result';
 const fail=(status:'skipped'|'failed',reason:string)=>{
  record(receipt,{status,project,reason});return {indexed:false,reason};
 };
 try{
  const head=startup?undefined:previouslyIndexedHead(directory);
  if(head&&head===await readHead(workspace,remainingMs()))return {indexed:true,commit:head};
  releaseCodebaseMemoryIndexLease(directory,invocation,remainingMs);
  const {lease,refusal}=await acquireCodebaseMemoryIndexLease(directory,invocation,workspace,executable,environment,remainingMs);
  if(!lease)return fail('skipped',refusal);
  try{
   const observe=()=>observeCodebaseMemoryProject(executable,workspace,environment,undefined,remainingMs,limits);
   // Reusing a startup receipt still requires confirming the graph belongs to this root.
   let before=startup&&previouslyIndexedHead(directory)?await observe():undefined;
   const rootMismatch='graph project belongs to another root';
   if(before?.status==='root-mismatch')return fail('skipped',rootMismatch);
   let reason:string|undefined,indexResult:Record<string,unknown>={};
   const indexed=await refreshCodebaseMemoryForHead(directory,workspace,async()=>{
    before??=await observe();
    if(before.status==='root-mismatch'){
     reason=fail('skipped',rootMismatch).reason;return false;
    }
    // Upstream reuses its existing project and selects the incremental pass when supported.
    const result=await refreshCodebaseMemoryIndex(executable,workspace,environment,remainingMs(),undefined,limits);
    reason=result.reason;
    indexResult={...result,before:before.status};record(receipt,indexResult);return result.status==='indexed';
   },remainingMs,!startup||before?.status==='present');
   const commit=indexed?previouslyIndexedHead(directory):undefined;
   if(startup&&commit)record(receipt,{...indexResult,commit});
   return {indexed,reason,...(commit?{commit}:{})};
  }finally{releaseCodebaseMemoryIndexLease(directory,invocation);}
 }catch(error){return fail('failed',String(error));}
}

type ContextEvent='SessionStart'|'SubagentStart'|'PreToolUse'|'PostToolUse';
type RunHook=(executable:string,args:string[],input:Record<string,unknown>,
 options:{cwd:string;env:NodeJS.ProcessEnv;timeout:number})=>Promise<string>;
const runHook:RunHook=(executable,args,input,options)=>new Promise((accept,reject)=>{
 const child=execFile(executable,args,{...options,windowsHide:true,maxBuffer:64*1024},(error,stdout)=>error?reject(error):accept(stdout));
 child.stdin?.on('error',()=>{});
 child.stdin?.end(JSON.stringify(input));
});

/** Adapt the installed upstream hook's graph data to the provider's context-only response. */
export async function upstreamCodebaseMemoryContext(memory:CodebaseMemoryExpectation,provider:HookProvider,event:ContextEvent,
 input:Record<string,unknown>,invoke:RunHook=runHook):Promise<Record<string,unknown>|undefined>{
 const {workspace,executable,cache,runtime,project}=memory;
 if(!project||typeof input.cwd!=='string'||!samePath(input.cwd,workspace))return;
 const startup=event==='SessionStart'||event==='SubagentStart';
 const payload:Record<string,unknown>={cwd:workspace,hook_event_name:event};
 let lookupRoot=workspace;
 if(startup){
  if(typeof input.source==='string')payload.source=input.source;
 }else{
  const call=nativeHookToolCall(input);if(!call)return;
  if(provider==='claude'&&event==='PostToolUse'&&call.name==='Read'&&typeof call.args.file_path==='string'){
   const target=resolve(workspace,call.args.file_path);
   const inside=(root:string,path:string)=>path.toLowerCase().startsWith(root.toLowerCase()+sep);
   if(!inside(resolve(workspace),target))return;
   try{
    const file=realpathSync.native(target),root=realpathSync.native(workspace);
    if(!inside(root,file))return;
    lookupRoot=dirname(file);
    payload.tool_name='Read';payload.tool_input={file_path:file};
   }catch{return;}
  }else if((event==='PreToolUse'||provider==='copilot')&&call.command&&shellParts(call.command).some(part=>searchCommands.test(part))){
   payload.hook_event_name='PreToolUse';
   payload.tool_name='Bash';payload.tool_input={command:call.command};
  }else if(['grep','glob'].includes(call.name.toLowerCase())&&typeof call.args.pattern==='string'){
   payload.hook_event_name='PreToolUse';
   payload.tool_name=call.name.toLowerCase()==='grep'?'Grep':'Glob';payload.tool_input={pattern:call.args.pattern};
  }else return;
 }
 try{
  const env={...process.env,CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:runtime},remainingMs=remainingBudget(2500);
  const context=async(args:string[],input:Record<string,unknown>):Promise<string|undefined>=>{
   const stdout=await invoke(executable,['hook-augment',...args],input,{cwd:workspace,env,timeout:remainingMs()});
   const result=JSON.parse(stdout),raw=result.hookSpecificOutput?.additionalContext??result.additionalContext;
   if(typeof raw==='string'&&raw.trim())return raw;
  };
  return await withCodebaseMemoryProjectLock(workspace,env,async()=>{
   // v0.12.1 has no explicit project flag. Probe the same resolver at the exact
   // lookup path, holding the lease through the tool call so retirement cannot change the answer.
   const lifecycle=startup?event:'SessionStart';
   const resolved=await context(['--event',lifecycle],startup?payload:{cwd:lookupRoot,hook_event_name:lifecycle});
   const binding=resolved?.split('\n').find(line=>line.includes('graph project="'+project+'" is indexed (status=indexed).'));
   if(!binding)return;
   const text=startup?binding.split(' Active tier:')[0]:await context([],payload);
   if(!text)return;
   const additionalContext=text.slice(0,4000);
   return provider==='copilot'?{additionalContext}:{hookSpecificOutput:{hookEventName:event,additionalContext}};
  });
 }catch{return;}
}

/** The SessionStart note a worker receives once its worktree graph is indexed. */
export const indexedGraphNote=(project:string)=>'The Factory indexed worktree graph '+project+'. Use the codebase-memory skill for structural discovery and coverage.';
