import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,} from 'node:path';
import {samePath} from '../platform/path-identity.ts';
import {fileURLToPath} from 'node:url';
import type {Invocation} from '../agents/herdr.ts';
import {hasMvpReviewPolicy} from './mvp-verdict.ts';
import type {MvpHookPolicy} from './mvp-hook.ts';
import {windowsMvpCommand} from './mvp-command.ts';
import {assertExpectedCodebaseMemory,CODEBASE_MEMORY_SERVER,codebaseMemoryCacheRoot,codebaseMemoryProjectId,
 codebaseMemoryRuntimeRoot,type CodebaseMemoryExpectation} from '../memory/codebase-memory.ts';
import {CODEBASE_MEMORY_SESSION_MATCHER,CODEBASE_MEMORY_SHELL_MATCHER} from '../memory/codebase-memory-hooks.ts';
import {captureReadGrants} from './mvp-read-scope.ts';

const fixed=(path:string,content:string,previous?:string)=>{
 if(existsSync(path)){
  const retained=readFileSync(path,'utf8');
  if(retained!==content&&retained!==previous)throw Error('Retained MVP guard policy changed; start a fresh invocation');
 }else writeFileSync(path,content,{flag:'wx'});
};
export type MvpHookEvent='PreToolUse'|'PostToolUse'|'SessionStart'|'SubagentStart';
type HookEntry<T>={matcher:string;hooks:T[]}[];
type HookCommand={type:'command';command:string;timeout:number};
type HookSet<T>=Record<'PreToolUse',HookEntry<T>>&Partial<Record<Exclude<MvpHookEvent,'PreToolUse'>,HookEntry<T>>>;
export interface PreparedMvpHooks {
 plugin:string;policy:string;command:string;codexHooks:HookSet<HookCommand&{commandWindows?:string}>&{state?:Record<string,{trusted_hash:string}>};
 claudeHooks:ClaudeHooks;
}
export interface ClaudeHooks {hooks:HookSet<HookCommand>}
export const CODE_REVIEW_CAPABILITY_UNAVAILABLE='CODE_REVIEW_CAPABILITY_UNAVAILABLE';

/** Generation is tied to the immutable invocation rather than user-owned project files. */
export function prepareMvpHooks(invocation:Invocation):PreparedMvpHooks|undefined{
 const nativeRole=!!invocation.agent&&(invocation.nativeCopilot===true||invocation.backend?.cli==='codex'||invocation.backend?.cli==='claude');
 const answer=invocation.mvpMode==='answer';
 const codeOnlyReview=invocation.readOnlyTicketCheck||nativeRole&&invocation.agent?.role==='verifier';
 if((nativeRole||answer)&&!invocation.instructions)throw Object.assign(Error('Native role guard requires captured instructions'),
  {code:CODE_REVIEW_CAPABILITY_UNAVAILABLE});
 if(!invocation.instructions||!answer&&(!invocation.agent||!nativeRole&&!hasMvpReviewPolicy(invocation.instructions)))return;
 const mode=codeOnlyReview?(invocation.readOnlyTicketCheck&&answer?'answer':'review')
  :invocation.mvpMode??(nativeRole&&invocation.agent?.role==='developer'?'change':undefined);
 if(!mode||!['change','review','answer'].includes(mode))
  throw Error('New MVP role invocation is missing its Runner-owned task mode');
 if(invocation.expectedCodebaseMemory){
  const status=invocation.codebaseMemoryStatus,providerArgs=invocation.codebaseMemoryLaunchArgs??[];
  if(status?.status!=='ready')throw Error(`Codebase Memory worker setup is ${status?.status??'unavailable'}: ${status?.reason??'no readiness reason'}`);
  assertExpectedCodebaseMemory(status,invocation.expectedCodebaseMemory,process.env,providerArgs);
 }
 let codebaseMemory:(CodebaseMemoryExpectation&{project:string;providerArgs:string[]})|undefined;
 if(invocation.codebaseMemoryStatus?.status==='ready'){
  const status=invocation.codebaseMemoryStatus,providerArgs=invocation.codebaseMemoryLaunchArgs;
  if(!status.executable||!status.workspace||!providerArgs?.length)
   throw Error('Ready Codebase Memory setup is missing its production launch binding');
  if(!samePath(status.workspace,invocation.cwd))
   throw Error('Ready Codebase Memory root differs from the actual invocation workspace');
  codebaseMemory={executable:status.executable,workspace:status.workspace,cache:codebaseMemoryCacheRoot(process.env),
   runtime:codebaseMemoryRuntimeRoot(process.env),project:codebaseMemoryProjectId(invocation.cwd),providerArgs:[...providerArgs]};
  if(invocation.expectedCodebaseMemory){
   if(invocation.expectedCodebaseMemory.project&&invocation.expectedCodebaseMemory.project!==codebaseMemory.project)
    throw Error('Prepared Codebase Memory project differs from production workspace');
  }
 }
 const root=join(invocation.directory,'mvp-guard'),plugin=join(root,'copilot'),hooks=join(plugin,'hooks');
 mkdirSync(hooks,{recursive:true});
 const policy: MvpHookPolicy={version:1,invocation:invocation.id,mode,
  role:invocation.decisionRole??invocation.agent?.role??'orchestrator',
  cwd:invocation.cwd,snapshot:invocation.instructions,allowedPaths:invocation.mvpAllowedPaths??null,
  readGrants:captureReadGrants(invocation.cwd,invocation.directory,invocation.instructions.directory,
   isAbsolute(invocation.executable)?invocation.executable:invocation.backendCommand?.executable??invocation.executable,invocation.mvpReadSources),
  ...(invocation.mvpGit?{git:invocation.mvpGit}:{}),
  ...(codeOnlyReview?{codeOnlyReview:true}:{checks:invocation.mvpChecks??[]}),
  ...(invocation.mvpEvidenceReader?{evidenceReader:invocation.mvpEvidenceReader}:{}),...(!codeOnlyReview&&invocation.mvpArtifactDirectory?{artifactDirectory:invocation.mvpArtifactDirectory}:{}),
  ...(codebaseMemory?{codebaseMemory:{...codebaseMemory,server:CODEBASE_MEMORY_SERVER},
   ...(invocation.agent?.role==='developer'&&mode==='change'?{refreshCodebaseMemory:true as const}:{})}:{})};
 const policyPath=join(root,'policy.json'),{role:_,...previousPolicy}=policy;
 fixed(policyPath,JSON.stringify(policy),JSON.stringify(previousPolicy));
 const extension=import.meta.url.endsWith('.ts')?'ts':'js',script=fileURLToPath(new URL('../mvp-hook-cli.'+extension,import.meta.url));
 const copilot={type:'command',exec:process.execPath,args:[script,'copilot',policyPath],timeoutSec:15};
 const copilotHook=(event:MvpHookEvent)=>({...copilot,args:[...copilot.args,event]});
 fixed(join(plugin,'plugin.json'),JSON.stringify({name:'herdr-factory-mvp-guard',version:'0.1.0',hooks:'hooks/hooks.json'}));
 fixed(join(hooks,'hooks.json'),JSON.stringify({version:1,hooks:{preToolUse:[copilot],
  ...(codebaseMemory?{sessionStart:[copilotHook('SessionStart')],subagentStart:[copilotHook('SubagentStart')],
   postToolUse:[{...copilotHook('PostToolUse'),matcher:CODEBASE_MEMORY_SHELL_MATCHER+'|grep|glob'}]}:{})}}));
 // Copilot consumes direct exec/args. Only a Codex consumer needs shell transport
 // qualification; its caller reads both fields before opening the native thread.
 let codex:Pick<PreparedMvpHooks,'command'|'codexHooks'>|undefined;
 const prepareCodex=()=>{
  if(codex)return codex;
  const quote=(arg:string)=>'"'+arg.replaceAll('"','\\"')+'"';
  // Codex runs commandWindows only on Windows; elsewhere the plain command is the whole transport.
  const windows=process.platform==='win32';
  const command=[process.execPath,script,'codex',policyPath].map(quote).join(' '),commandWindows=windows?windowsMvpCommand(process.execPath,[script,'codex',policyPath],
   join(root,'windows-transport.ps1'),Boolean(codebaseMemory)):undefined;
  const handler={type:'command' as const,command,...(commandWindows?{commandWindows}:{}),timeout:15};
  return codex={command:commandWindows??command,codexHooks:{PreToolUse:[{matcher:'.*',hooks:[handler]}],
   ...(codebaseMemory?{
    SessionStart:[{matcher:CODEBASE_MEMORY_SESSION_MATCHER,hooks:[handler]}],
    SubagentStart:[{matcher:'.*',hooks:[handler]}],
    ...(policy.refreshCodebaseMemory?{PostToolUse:[{matcher:CODEBASE_MEMORY_SHELL_MATCHER,hooks:[handler]}]}:{}),
   }:{})}};
 };
 // Claude runs hook commands through a shell; quoted forward-slash paths are valid for both Git Bash and cmd.
 const claudeCommand=[process.execPath,script,'claude',policyPath].map(arg=>'"'+arg.replaceAll('\\','/').replaceAll('"','')+'"').join(' ');
 const claudeHandler={type:'command' as const,command:claudeCommand,timeout:15};
 const claudeHooks:ClaudeHooks={hooks:{PreToolUse:[{matcher:'*',hooks:[claudeHandler]}],
  ...(codebaseMemory?{
   SessionStart:[{matcher:CODEBASE_MEMORY_SESSION_MATCHER,hooks:[claudeHandler]}],
   SubagentStart:[{matcher:'*',hooks:[claudeHandler]}],
   PostToolUse:[{matcher:policy.refreshCodebaseMemory?'Bash|PowerShell|Read':'Read',hooks:[claudeHandler]}],
  }:{})}};
 return {plugin,policy:policyPath,claudeHooks,get command(){return prepareCodex().command;},get codexHooks(){return prepareCodex().codexHooks;}};
}
