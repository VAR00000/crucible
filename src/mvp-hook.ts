import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join,win32,posix,resolve,isAbsolute} from 'node:path';
import {samePath} from './path-identity.ts';
import {instructionRoot,type InstructionSnapshot} from './engineering-skills.ts';
import {isEvidenceReadCommand,type RecoveryReaderBinding} from './recovery-evidence.ts';
import {CODEBASE_MEMORY_SERVER,codebaseMemoryProjectId,type CodebaseMemoryExpectation} from './codebase-memory.ts';

export type MvpGuardMode='change'|'review'|'answer';
export type HookProvider='copilot'|'codex'|'claude';
export interface MvpHookPolicy {
 version:1; invocation:string; mode:MvpGuardMode; cwd:string;
 snapshot:InstructionSnapshot;
 allowedPaths:string[]|null;
 checks?:string[];artifactDirectory?:string;codeOnlyReview?:true;
 evidenceReader?:RecoveryReaderBinding;
 refreshCodebaseMemory?:true;
 codebaseMemory?:(CodebaseMemoryExpectation&{server:string})&{project:string;providerArgs:string[]};
}
const nonblank=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0;
const denied=(reason:string)=>({allowed:false,reason});
type Analysis={mutability:'read'|'write'|'delegate'|'control'|'unknown';hashIntent?:boolean;dependencyIntent?:boolean;affectedPaths?:string[];analysisReason?:string};

/** Split `a; b && c || d | e` into its commands; quotes are respected and a lone `&` (background) is refused. */
export function shellSegments(script:string):string[]|undefined{
 const segments:string[]=[];let current='',quote:string|undefined;
 for(let index=0;index<script.length;index++){
  const char=script[index]!;
  if(quote){current+=char;if(char===quote)quote=undefined;continue;}
  if(char==="'"||char==='"'){quote=char;current+=char;continue;}
  if(char===';'||char==='|'||char==='&'){
   if(char==='&'&&script[index+1]!=='&')return;
   if((char==='&'||char==='|')&&script[index+1]===char)index++;
   segments.push(current);current='';continue;
  }
  current+=char;
 }
 if(quote)return;
 segments.push(current);
 return segments.every(segment=>segment.trim())?segments.map(segment=>segment.trim()):undefined;
}

/** Static read-only shell commands, composed with `;`, `&&`, `||` or pipes when every part is one. */
function reviewShellRead(script:string,cwd:string):boolean{
 // Expansion, redirection and multi-line scripts never qualify; neither do Git external diff drivers or ripgrep preprocessors.
 if(/[><\u0060$\r\n]/.test(script))return false;
 const segments=shellSegments(script);
 return !!segments&&segments.every(segment=>reviewShellCommand(segment,cwd));
}

/** `cd` into, or `git -C`, the assigned workspace itself changes nothing. */
function ownWorkspace(path:string,cwd:string):boolean{
 const p=win32.isAbsolute(cwd)?win32:posix;
 return p.resolve(cwd,path).toLowerCase()===p.resolve(cwd).toLowerCase();
}

function reviewShellCommand(script:string,cwd:string):boolean{
 const tokenPattern=/'[^']*'|"[^"]*"|[^\s'"]+/g,tokens:string[]=[];
 let cursor=0;
 for(const match of script.matchAll(tokenPattern)){
  if(script.slice(cursor,match.index).trim())return false;
  const token=match[0];tokens.push(/^['"]/.test(token)?token.slice(1,-1):token);
  cursor=match.index!+token.length;
 }
 if(script.slice(cursor).trim()||!tokens.length)return false;
  const command=tokens.shift()!.toLowerCase();
 if(command==='cd')return tokens.length===1&&ownWorkspace(tokens[0]!,cwd);
 const path=(value:string)=>/^[a-z0-9_./\\:][a-z0-9_ ./\\:\-]*$/i.test(value);
 if(command==='git'){
  if(tokens[0]==='-C'&&tokens[1]&&ownWorkspace(tokens[1],cwd))tokens.splice(0,2);
  if(tokens[0]==='--no-pager')tokens.shift();
  if(tokens[0]==='--no-replace-objects'&&tokens[1]==='diff')tokens.shift();
  const operation=tokens.shift();
  if(operation==='rev-parse')return tokens.every(token=>/^(?:HEAD|--short|--abbrev-ref|--show-toplevel|[a-f0-9]{7,64})$/.test(token));
  if(operation==='status')return tokens.every(token=>['--short','-s','--porcelain','--branch','-b','-sb'].includes(token));
  if(operation==='ls-files'||operation==='blame')return tokens.every(token=>!token.startsWith('--output')&&(token.startsWith('-')||path(token)));
  if(!operation||!['diff','show','log'].includes(operation))return false;
  if(operation!=='log'&&(!tokens.includes('--no-ext-diff')||!tokens.includes('--no-textconv')))return false;
  const options=new Set(operation==='log'?['--oneline','--no-decorate','--no-ext-diff','--no-textconv']:
   ['--no-ext-diff','--no-textconv','--stat','--name-only','--name-status','--numstat','--summary','--check','--oneline']);
  if(operation==='diff')options.add('--ignore-submodules=none');
  const ref=String.raw`(?:HEAD|[a-f0-9]{7,64})(?:[~^][0-9]*)*`;
  const revision=new RegExp(`^${ref}(?:\\.\\.\\.?${ref})?$`,'i');
  let paths=false;
  return tokens.every(token=>{
   if(token==='--'&&!paths){paths=true;return true;}
   return paths?path(token):options.has(token)||revision.test(token)
    ||/^(?:-[0-9]+|--max-count=[0-9]+|--stat|--name-only|--name-status|--(?:format|pretty)=[^\s]*)$/.test(token);
  });
 }
 if(command==='rg'){
  const flags=new Set(['-n','--line-number','-i','--ignore-case','-F','--fixed-strings','-l','--files-with-matches',
   '--files','--hidden','--no-ignore','--no-heading','--heading','--count','-c','-S','--smart-case']);
  const values=new Set(['-g','--glob','--iglob','-t','--type','-T','--type-not','-m','--max-count','-A','-B','-C',
   '--after-context','--before-context','--context']);
  let pattern=tokens.includes('--files'),positional=false;
  for(let index=0;index<tokens.length;index++){
   const token=tokens[index]!;
   if(token==='--'&&!positional){positional=true;continue;}
   if(!positional&&token.startsWith('-')){
    if(flags.has(token))continue;
    if(values.has(token)&&tokens[index+1]&&!tokens[index+1]!.startsWith('-')){index++;continue;}
    return false;
   }
   if(!pattern){pattern=true;continue;}
   if(!path(token))return false;
  }
  return pattern;
 }
 // Plain text readers: none of these options writes files or runs other programs.
 if(['cat','head','tail','wc','ls','sort','uniq','grep','pwd','echo','dir','type'].includes(command))
  return command!=='sort'||!tokens.some(token=>/^(?:-o|--output)/.test(token));
 if(command==='sed')return tokens.length>=2&&tokens[0]==='-n'&&/^[0-9]+(?:,[0-9]+)?p$/.test(tokens[1]!)&&tokens.slice(2).every(path);
 if(command==='find')return !tokens.some(token=>/^-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(token));
 return false;
}

function reviewRead(name:string,command:unknown,policy:MvpHookPolicy,graphRead:boolean):boolean{
 if(graphRead||['view','grep','glob','read','mcp__herdr_factory__factory-read_instructions',
   'mcp__herdr_factory__factory_read_instructions'].includes(name))return true;
 // Codex identifies native shell calls as Bash in the hook payload, including on Windows.
 if(!['powershell','pwsh','powershell_command','Bash','bash','exec_command','shell_command'].includes(name)||
   typeof command!=='string')return false;
 if(isEvidenceReadCommand(policy.evidenceReader,command))return true;
 const script=command.trim();
 if(reviewShellRead(script,policy.cwd))return true;
 const path = String.raw`(?:'[a-z0-9_ ./\\:\-]+'|"[a-z0-9_ ./\\:\-]+"|[a-z0-9_./\\:][a-z0-9_./\\:\-]*)`;
 return new RegExp(`^(?:Get-Content (?:-LiteralPath )?${path}(?:\\s*,\\s*${path})*(?: -TotalCount [1-9][0-9]*)?|Get-ChildItem -Name (?:-LiteralPath )?${path})$`,'i').test(script);
}

function copilotAnalysis(name:string,args:Record<string,unknown>,cwd:string,upstream:(name:string,args:any,cwd:string)=>Analysis):Analysis{
 const lower=name.toLowerCase();
 if(lower==='edit'||lower==='create'||lower==='write'){
  const path=args.path??args.file_path??args.filePath;
  return upstream(lower==='edit'?'Edit':'Write',{file_path:path},cwd);
 }
 if(['view','grep','glob','search','read'].includes(lower))return {mutability:'read'};
 if(['task','write_agent'].includes(lower))return {mutability:'delegate'};
 if(['powershell','pwsh','powershell_command'].includes(lower)){
  const script=args.command??args.script??args.code;
  if(typeof script!=='string'||!script.trim())return {mutability:'unknown'};
  // This is intentionally a small allowlist, not a general PowerShell parser.
  // Control tokens, expansion and redirection never qualify as static reads.
  const trimmed=script.trim(),exactHead=/^git rev-parse HEAD$/i.test(trimmed);
  const read=/^(Get-Content|Get-ChildItem|Get-Item|Select-String|Test-Path|git (status|diff|show|log|ls-files))(?:\s|$)/i;
  if((exactHead||read.test(trimmed))&&!/[;|&><\u0060$\r\n]/.test(script))
    return {mutability:'read'};
  return {mutability:'unknown',analysisReason:'shell_syntax_unproven'};
 }
 if(lower==='bash')return upstream('Bash',{command:args.command??args.script},cwd);
 return upstream(name,args,cwd);
}

// Claude names its native read tools in PascalCase; review reads use the shared lowercase allowlist.
function claudeReadName(name:string):string{
 return ({Read:'read',Glob:'glob',Grep:'grep',PowerShell:'powershell'} as Record<string,string>)[name]??name;
}

function claudeAnalysis(name:string,args:Record<string,unknown>,cwd:string,upstream:(name:string,args:any,cwd:string)=>Analysis):Analysis{
 if(['Read','Glob','Grep'].includes(name))return {mutability:'read'};
 if(name==='Edit'||name==='Write')return upstream(name,{file_path:args.file_path},cwd);
 if(name==='NotebookEdit')return upstream('Write',{file_path:args.notebook_path},cwd);
 if(name==='PowerShell')return copilotAnalysis('powershell',args,cwd,upstream);
 if(name==='Bash')return upstream('Bash',{command:args.command},cwd);
 if(name==='Agent')return {mutability:'delegate'};
 return upstream(name,args,cwd);
}

function codebaseMemoryAnalysis(name:string,args:Record<string,unknown>,policy:MvpHookPolicy,cwd:string):Analysis|undefined{
 const prefix=`${CODEBASE_MEMORY_SERVER}-`,codexPrefix=`mcp__${CODEBASE_MEMORY_SERVER}__`;
 const tool=name.startsWith(prefix)?name.slice(prefix.length):name.startsWith(codexPrefix)?name.slice(codexPrefix.length):undefined;
 if(tool===undefined)return;
 const memory=policy.codebaseMemory;
 if(!memory||memory.server!==CODEBASE_MEMORY_SERVER||!memory.project||memory.project!==codebaseMemoryProjectId(memory.workspace)
  ||!samePath(memory.workspace,cwd)||!isAbsolute(memory.executable)
  ||!isAbsolute(memory.cache)||!isAbsolute(memory.runtime)||!Array.isArray(memory.providerArgs)||memory.providerArgs.length===0)
  return {mutability:'unknown',analysisReason:'codebase_memory_binding_unproven'};
 const bounded=(value:unknown,max:number,min=1)=>Number.isInteger(value)&&Number(value)>=min&&Number(value)<=max;
 const text=(value:unknown)=>nonblank(value)&&value.length<=1024;
 const relativePath=(value:unknown)=>typeof value==='string'&&value.length<=1024&&
  !/^(?:[\\/]|[a-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(value);
 const strings=(value:unknown,check:(entry:unknown)=>boolean,max:number)=>
  Array.isArray(value)&&value.length<=max&&value.every(check);
 const readArgs:Record<string,Record<string,(value:unknown)=>boolean>>={
  index_status:{},check_index_coverage:{paths:value=>strings(value,relativePath,128)},
  search_graph:{name_pattern:text,label:text,file_pattern:text,limit:value=>bounded(value,50)},
  trace_path:{function_name:text,direction:value=>value==='inbound'||value==='outbound'||value==='both',
   edge_types:value=>strings(value,text,8),depth:value=>bounded(value,5),limit:value=>bounded(value,100)},
  get_code_snippet:{qualified_name:text,start_line:value=>bounded(value,Number.MAX_SAFE_INTEGER),max_lines:value=>bounded(value,500)},
  get_architecture:{aspects:value=>strings(value,entry=>entry==='overview'||entry==='structure'||entry==='dependencies'||entry==='languages'||entry==='packages'||entry==='entry_points',6)},
  search_code:{pattern:text,path_filter:relativePath,limit:value=>bounded(value,50)},
 };
 if(Object.hasOwn(readArgs,tool)){
  const allowed=readArgs[tool]!;
  const required=tool==='get_code_snippet'?args.qualified_name:tool==='search_code'?args.pattern:undefined;
  const valid=args.project===memory.project&&(!['get_code_snippet','search_code'].includes(tool)||text(required))
   &&Object.entries(args).every(([key,value])=>key==='project'||Object.hasOwn(allowed,key)&&allowed[key]!(value));
  return valid?{mutability:'read'}:{mutability:'unknown',analysisReason:'codebase_memory_read_arguments_unbound'};
 }
 return {mutability:'unknown',analysisReason:'codebase_memory_tool_not_allowlisted'};
}

export function evaluateMvpHook(policy:MvpHookPolicy,provider:HookProvider,input:Record<string,unknown>):
 {allowed:boolean;reason?:string;classification?:string}{
 if(policy.version!==1||!nonblank(policy.invocation)||!['change','review','answer'].includes(policy.mode)
  ||!nonblank(policy.cwd)||!policy.snapshot||!nonblank(policy.snapshot.directory)
  ||policy.allowedPaths!==null&&(!Array.isArray(policy.allowedPaths)||!policy.allowedPaths.every(nonblank)))
  return denied('Invalid factory MVP hook policy');
 const event=input.hook_event_name??input.hookEventName;
 if(provider!=='copilot'&&event!=='PreToolUse')return denied(`Unexpected ${provider==='codex'?'Codex':'Claude'} guard event`);
 const name=input.tool_name??input.toolName;
 if(!nonblank(name))return denied('Tool identity is missing');
 let args=input.tool_input??input.toolArgs??{};
 if(typeof args==='string'){
  // Native custom tools supply patch text directly, rather than JSON arguments.
  // Normalize only this known tool; other unparseable arguments remain denied.
  try{args=JSON.parse(args);}catch{
   if(name!=='apply_patch')return denied('Tool arguments cannot be classified');
   args={patch:args};
  }
 }
 if(!args||typeof args!=='object'||Array.isArray(args))return denied('Tool arguments cannot be classified');
 if(provider==='codex'&&name==='apply_patch'&&'command' in args){
  // Native custom apply_patch supplies its raw patch as {command: input}.
  // Do not reinterpret shell commands, mixed envelopes or another tool's input.
  const native=args as Record<string,unknown>;
  if(Object.keys(native).length!==1||typeof native.command!=='string')return denied('Patch arguments are ambiguous or malformed');
  args={patch:native.command};
 }
 const command=(args as Record<string,unknown>).command??(args as Record<string,unknown>).cmd??(args as Record<string,unknown>).script??(args as Record<string,unknown>).code;
 if(typeof command==='string'&&/^(?:&\s*)?(?:"(?:[^"]*[\\/])?dotnet(?:\.exe)?"|'(?:[^']*[\\/])?dotnet(?:\.exe)?'|(?:\S*[\\/])?dotnet(?:\.exe)?)\s+(?:build|test)\b/i.test(command.trim()))
  return denied('Use the supplied serialized check scheduler for dotnet build/test sharing workspace outputs');
 if(name==='apply_patch'){
  const patch=(args as Record<string,unknown>).patch;
  if(typeof patch!=='string'||!/^\*\*\* Begin Patch\r?\n/.test(patch)
   ||!/\r?\n\*\*\* End Patch\s*$/.test(patch)
   ||!/^\*\*\* (?:Add|Update|Delete) File: .+$/m.test(patch))return denied('Patch arguments cannot be classified');
 }
 // Validate the captured immutable source inventory on every new process. This
 // does not turn the guard into an OS sandbox or confer native provider permissions.
 try{instructionRoot(policy.snapshot);}catch{return denied('Captured factory guard source is unavailable or modified');}
 const require=createRequire(import.meta.url),root=join(policy.snapshot.directory,'vendor/stop-that-shit/src');
 const {analyzeCodexTool}=require(join(root,'adapters/codex-tool-classifier.cjs')) as {analyzeCodexTool:(name:string,args:any,cwd:string)=>Analysis};
 const {decide}=require(join(root,'decision.cjs')) as {decide:(request:unknown)=>{outcome:string;reasonCode:string;explanation:string}};
 const {freshState}=require(join(root,'state-schema.cjs')) as {freshState:()=>Record<string,any>};
 // The invocation owns the workspace; tool arguments cannot rebind it.
 const cwd=policy.cwd;
 const cbm=codebaseMemoryAnalysis(name,args as Record<string,unknown>,policy,cwd);
 const cbmPrefix=`${CODEBASE_MEMORY_SERVER}-`,codexCbmPrefix=`mcp__${CODEBASE_MEMORY_SERVER}__`;
 const codebaseMemoryCall=name.startsWith(cbmPrefix)||name.startsWith(codexCbmPrefix);
 if(codebaseMemoryCall&&(!cbm||cbm.mutability!=='read'))return denied(cbm?.analysisReason??'codebase_memory_tool_unbound');
 if(policy.codeOnlyReview){
  const allowed=reviewRead(provider==='claude'?claudeReadName(name):name,command,policy,cbm?.mutability==='read');
  return allowed?{allowed:true}:denied('Independent code review permits source and evidence reads only: Read/Grep/Glob, or shell commands such as git diff --no-ext-diff --no-textconv, git log, git show --no-ext-diff --no-textconv, rg, grep, cat, head, tail, ls, wc or sed -n, alone or joined with ;, &&, || or |, without redirection or $()');
 }
 const analysis=cbm??(provider==='codex'?analyzeCodexTool(name,args,cwd):provider==='claude'?claudeAnalysis(name,args as Record<string,unknown>,cwd,analyzeCodexTool)
  :copilotAnalysis(name,args as Record<string,unknown>,cwd,analyzeCodexTool));
 if(analysis.mutability==='write'&&analysis.affectedPaths?.length){
  const p=win32.isAbsolute(cwd)?win32:posix;
  const inside=(root:string,file:string)=>{
   const relative=p.relative(p.resolve(root),p.resolve(cwd,file));
   return relative!==''&&relative!=='..'&&!relative.startsWith('..'+p.sep)&&!p.isAbsolute(relative);
  };
  if(!analysis.affectedPaths.every(file=>inside(cwd,file)
   ||policy.mode==='review'&&!!policy.artifactDirectory&&inside(policy.artifactDirectory,file)))
   return denied('Write target is outside the assigned workspace and artifact directory');
 }
 // A check explicitly configured by the project is allowed to produce disposable
 // build output in verifier mode, but other shell execution remains unproven.
 const script=command;
 const checkAllowed=policy.mode==='review'&&typeof script==='string'&&policy.checks?.includes(script.trim())===true;
 if(checkAllowed)analysis.mutability='read';
 if(['powershell','pwsh','powershell_command','exec_command','shell_command'].includes(name.toLowerCase())&&isEvidenceReadCommand(policy.evidenceReader,script))analysis.mutability='read';
 // Result authors may create reports in their explicitly assigned artifact directory.
 // This is not source modification authority: every reported path must resolve inside it.
 if(policy.mode==='review'&&policy.artifactDirectory&&analysis.mutability==='write'&&analysis.affectedPaths?.length){
  const p=win32.isAbsolute(policy.cwd)?win32:posix,root=p.resolve(policy.artifactDirectory);
  const confined=analysis.affectedPaths.every(file=>{
   const relative=p.relative(root,p.resolve(policy.cwd,file));
   return relative!==''&&relative!=='..'&&!relative.startsWith('..'+p.sep)&&!p.isAbsolute(relative);
  });
  if(confined)analysis.mutability='read';
 }
 const state=freshState();
 const contract={...state.contract,mode:policy.mode,level:'guard',source:'factory',
  hashPolicy:'allow',dependencyPolicy:policy.mode==='change'?'allow':'deny',
  allowedPaths:policy.allowedPaths,agentBudget:Number.MAX_SAFE_INTEGER};
 state.contract=contract;
 const result=decide({contract,state,action:{...analysis,cwd,delegationCount:1}});
 if(['deny_and_explain','require_user_approval'].includes(result.outcome))
  return {allowed:false,reason:result.reasonCode+': '+result.explanation,classification:result.reasonCode};
 if(result.outcome==='report_and_defer'&&analysis.mutability==='unknown'&&policy.mode!=='change')
  return denied('Unproven action is not permitted in read-only mode');
 return {allowed:true};
}

export function mvpHookResponse(provider:HookProvider,result:{allowed:boolean;reason?:string}):Record<string,unknown>|undefined{
 if(result.allowed)return;
 const reason=result.reason??'Factory MVP scope guard denied the operation';
 return provider==='copilot'?{permissionDecision:'deny',permissionDecisionReason:reason}
  :{hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:reason}};
}

export function readMvpHookPolicy(path:string):MvpHookPolicy{
 const value=JSON.parse(readFileSync(path,'utf8')) as MvpHookPolicy;
 if(value.version!==1||!nonblank(value.invocation)||!nonblank(value.cwd)||!value.snapshot
  ||!['change','review','answer'].includes(value.mode))throw Error('Invalid MVP hook policy');
 return value;
}
