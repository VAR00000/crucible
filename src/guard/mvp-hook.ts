import {readFileSync,readlinkSync} from 'node:fs';
import {createRequire} from 'node:module';
import {basename,dirname,join,resolve,isAbsolute} from 'node:path';
import {insidePath,samePath} from '../platform/path-identity.ts';
import {capturedGuardSource,instructionRoot,type InstructionSnapshot} from '../contracts/engineering-skills.ts';
import {isEvidenceReadCommand,type RecoveryReaderBinding} from '../checks/recovery-evidence.ts';
import {CODEBASE_MEMORY_SERVER,codebaseMemoryProjectId,type CodebaseMemoryExpectation} from '../memory/codebase-memory.ts';
import {checkNativeFileRead,isNativeFileRead,ReadScope,ReadScopeError,RevisionRefused,type ReadGrants,writeTargetInside} from './mvp-read-scope.ts';
import {checkShellRead,EarlierPackageWriteError,enforcedShellScope,isShellTool,ProjectCheckExecutionError,shellReadInput,type GitReadBinding} from './mvp-read-shell.ts';
import {outwardCommand} from './outward-commands.ts';
import {checkScopedPowerShell} from './mvp-write-powershell.ts';
import {configuredCheckCommand,isSerializedCheckCommand} from '../checks/serialized-check.ts';
import {deniedNpmBuildStep} from '../checks/npm-check-steps.ts';
import {projectCheckStepHold} from '../checks/project-check-step.ts';
import {readProcessIdentity,workerJobMembership} from '../platform/windows-job.ts';

export type MvpGuardMode='change'|'review'|'answer';
export type HookProvider='copilot'|'codex'|'claude';
export interface MvpHookPolicy {
 version:1; invocation:string; mode:MvpGuardMode; cwd:string;
 role?:string;
 snapshot:InstructionSnapshot;
 allowedPaths:string[]|null;
 checks?:string[];artifactDirectory?:string;codeOnlyReview?:true;
 readGrants?:ReadGrants;
 git?:GitReadBinding;
 evidenceReader?:RecoveryReaderBinding;
 refreshCodebaseMemory?:true;
 codebaseMemory?:(CodebaseMemoryExpectation&{server:string})&{project:string;providerArgs:string[]};
}
const nonblank=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0;
const denied=(reason:string)=>({allowed:false,reason});
type Analysis={mutability:'read'|'write'|'delegate'|'control'|'unknown';hashIntent?:boolean;dependencyIntent?:boolean;affectedPaths?:string[];analysisReason?:string};
interface HookDecision{allowed:boolean;reason?:string;classification?:string;readDenial?:{rule:string;path?:string};buildStep?:string;revision?:true}
const codexAgentControls=['list_agents','send_input','resume_agent','followup_task','send_message'];
const nativeAgentControls:Record<HookProvider,Set<string>>={
 codex:new Set([...codexAgentControls,...['list_agents','followup_task','send_message'].map(name=>'collaboration'+name),
  'multi_agent_v1send_input','multi_agent_v1resume_agent']),
 copilot:new Set(['read_agent','list_agents']),
 claude:new Set(['TodoWrite','TaskUpdate','TaskGet','TaskList','TaskOutput']),
};
/**
 * The hold a worker has on the commands it started itself, in every role: none of these reaches another process.
 * Claude Code loads TaskStop through ToolSearch, which only shows a tool; its call still passes this guard. Codex asks no hook here.
 */
const ownCommandControls:Record<HookProvider,Set<string>>={
 codex:new Set(),
 copilot:new Set(['read_bash','stop_bash','read_powershell','stop_powershell']),
 claude:new Set(['ToolSearch','TaskStop']),
};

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

// Words that run the program after them, and the options they take first.
const runners=/^(?:if|then|else|do|!|time|exec|command|nohup|sudo|env|timeout|xargs|(?:cmd|powershell|pwsh)(?:\.exe)?|[a-z_]\w*=\S*)$/,runnerOption=/^(?:-\S*|\/{1,2}[a-z]|\d\S*)$/;
const stopPrograms=new Set(['kill','taskkill','stop-process','spps']);
const searchPrograms=new Set(['pgrep','pidof','lsof','fuser','netstat','ss','ps','tasklist','get-process','gps','get-ciminstance','get-wmiobject','get-nettcpconnection']);

/**
 * Every worker runs in the job named after its invocation. On Linux a process whose parent ends at once can miss that job,
 * so one that runs in the assigned worktree counts too. A process that is gone is nobody's.
 */
function ownProcess(policy:MvpHookPolicy,pid:number):boolean{
 try{
  const identity=readProcessIdentity(pid);
  if(identity===undefined||workerJobMembership(policy.invocation,pid,identity)!=='unowned')return true;
  if(process.platform!=='linux')return false;
  const directory=readlinkSync(`/proc/${pid}/cwd`);
  return samePath(policy.cwd,directory)||insidePath(policy.cwd,directory);
 }catch{return false;}
}

/**
 * Whether a shell command stops processes by name, by what a search found, or by the typed ID of a process that isn't the worker's own.
 * Each can end the work of another ticket. It prevents accidents and is no sandbox: it does not follow an ID through a variable or a file.
 */
function stopsOtherProcesses(script:string,own:(pid:number,program:string)=>boolean):boolean{
 // Quoted text is data, except what another shell gets to run and what Bash substitutes inside double quotes.
 const code=script.replace(/(\s(?:-l?c|-command|\/{1,2}c)\s+)?('[^']*'|"[^"]*")|\d?>&\d/gi,(_,runs:string|undefined,text:string|undefined)=>
  runs?'\n'+text!.slice(1,-1):text?.startsWith('"')?' '+(text.match(/\$\([^)]*\)|`[^`]*`/g)??[]).join(' ')+' ':' ').replace(/\\\r?\n|(\|)\s+/g,'$1 ');
 let before='',search=false,stop=false,kept=false;
 for(const [index,part] of code.toLowerCase().split(/(\|\||[;&\n|(){}`]|(?<=\$\w+\s*)=|\sin\s)/).entries()){
  if(index%2){
   before=part.trim();
   // One pipeline, with the commands inside its brackets, passes on what it found.
   if(['||',';','&',''].includes(before))search=stop=false;
   continue;
  }
  const words=part.trim().split(/\s+/);let at=0;
  while(runners.test(words[at]!))do at++;while(runnerOption.test(words[at]??''));
  const program=(words[at]??'').replace(/^.*[\\/]/,'').replace(/\.exe$/,''),options=words.slice(at+1);
  const typedOwn=()=>options.join(' ').replace(/^-(?:\d{1,2}(?= |$)|[ns] \S+)/,'').split(/[ ,]+/).filter(word=>/^-?\d+$/.test(word))
   .every(id=>own(Math.abs(Number(id)),program));
  if(before==='|'&&program==='while')kept||=search; // It reads what the search found.
  if(['pkill','pgrep'].includes(program)&&options.includes('-p')||program==='kill'&&options[0]==='-0')continue; // The children of one process (-P), or a look whether it lives.
  if(program==='pkill'||program==='killall'||program==='fuser'&&options.some(option=>/^-\w*k/.test(option)))return true;
  if(stopPrograms.has(program)){
   if(options.some(option=>/^(?:-(?:process)?name|[-/]{1,2}(?:im|fi))$/.test(option)))return true;
   if(!typedOwn())return true;
   stop=true;
  }
  if(searchPrograms.has(program)&&!(options.includes('-id')&&typedOwn())){search=true;kept||=['(','`','=','in'].includes(before);}
  if(stop&&(search||kept))return true;
 }
 return false;
}

function copilotAnalysis(name:string,args:Record<string,unknown>,cwd:string,upstream:(name:string,args:any,cwd:string)=>Analysis):Analysis{
 const lower=name.toLowerCase();
 if(lower==='edit'||lower==='create'||lower==='write'){
  const path=args.path??args.file_path??args.filePath;
  return upstream(lower==='edit'?'Edit':'Write',{file_path:path},cwd);
 }
 if(['task','write_agent'].includes(lower))return {mutability:'delegate'};
 return upstream(name,args,cwd);
}

function claudeAnalysis(name:string,args:Record<string,unknown>,cwd:string,upstream:(name:string,args:any,cwd:string)=>Analysis):Analysis{
 if(name==='Edit'||name==='Write')return upstream(name,{file_path:args.file_path},cwd);
 if(name==='NotebookEdit')return upstream('Write',{file_path:args.notebook_path},cwd);
 if(name==='Agent')return {mutability:'delegate'};
 return upstream(name,args,cwd);
}

function codebaseMemoryAnalysis(name:string,args:Record<string,unknown>,policy:MvpHookPolicy,cwd:string):Analysis|undefined{
 const prefix=`${CODEBASE_MEMORY_SERVER}-`,codexPrefix=`mcp__${CODEBASE_MEMORY_SERVER}__`;
 const tool=name.startsWith(prefix)?name.slice(prefix.length):name.startsWith(codexPrefix)?name.slice(codexPrefix.length):undefined;
 if(tool===undefined)return;
 const mutability=tool==='index_repository'||tool==='delete_project'?'write':'unknown';
 const memory=policy.codebaseMemory;
 if(!memory||memory.server!==CODEBASE_MEMORY_SERVER||!memory.project||memory.project!==codebaseMemoryProjectId(memory.workspace)
  ||!samePath(memory.workspace,cwd)||!isAbsolute(memory.executable)
  ||!isAbsolute(memory.cache)||!isAbsolute(memory.runtime)||!Array.isArray(memory.providerArgs)||memory.providerArgs.length===0)
  return {mutability,analysisReason:'codebase_memory_binding_unproven'};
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
  return valid?{mutability:'read'}:{mutability:'unknown',analysisReason:`codebase_memory_read_arguments_unbound: ${tool} takes project "${memory.project}" and only ${Object.keys(allowed).join(', ')||'no other arguments'}`};
 }
 return {mutability,analysisReason:'codebase_memory_tool_not_allowlisted'};
}

export function evaluateMvpHook(policy:MvpHookPolicy,provider:HookProvider,input:Record<string,unknown>,policyPath?:string):HookDecision{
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
 // In Git Bash on Windows `kill` takes that shell's own process numbers, which Windows cannot look up.
 const shell=name.toLowerCase(),shellNumber=(program:string)=>process.platform==='win32'&&shell==='bash'&&program==='kill';
 if(typeof command==='string'&&isShellTool(shell)&&stopsOtherProcesses(command,(pid,program)=>shellNumber(program)||ownProcess(policy,pid)))
  return denied('Stopping processes by name, through a search or by an ID that is not your own also ends the work of other tickets on this machine. Stop a command you started with your tool\'s own stop control, or type its process ID');
 const outward=typeof command==='string'&&isShellTool(shell)?outwardCommand(command):undefined;
 if(outward==='publish')return denied('A worker never pushes, publishes, moves a branch other than through its own commits, or changes the repository host. Commit in the assigned worktree and report the result; Crucible delivers it');
 if(outward==='owner')return denied('A worker never runs Crucible as the owner. Report what the owner has to decide in your result');
 if(name==='apply_patch'){
  const patch=(args as Record<string,unknown>).patch;
  if(typeof patch!=='string'||!/^\*\*\* Begin Patch\r?\n/.test(patch)
   ||!/\r?\n\*\*\* End Patch\s*$/.test(patch)
   ||!/^\*\*\* (?:Add|Update|Delete) File: .+$/m.test(patch))return denied('Patch arguments cannot be classified');
 }
 // Validate the captured immutable source inventory on every new process. This
 // does not turn the guard into an OS sandbox or confer native provider permissions.
 try{instructionRoot(policy.snapshot);}catch{return denied('Captured factory guard source is unavailable or modified');}
 const cwd=policy.cwd,lower=name.toLowerCase(),toolArgs=args as Record<string,unknown>;
 // Reads outside the scope are admitted and recorded; writes and unapproved checks are refused.
 const readDenial=(rule:string,reason:string,path?:string):HookDecision=>
  ({allowed:true,reason,classification:'READ_SCOPE',readDenial:{rule,path}});
 const executeDenial=(reason:string,enforced=false):HookDecision=>
  ({allowed:!enforced,reason,classification:'EXECUTE_SCOPE',
   ...(!enforced?{readDenial:{rule:'EXECUTE_SCOPE'}}:{})});
 let observation:ReadScopeError|undefined;
 const onDenial=(error:ReadScopeError)=>{
  if(!observation||error instanceof EarlierPackageWriteError)observation=error;
 };
 const allow=()=>observation instanceof ProjectCheckExecutionError?executeDenial(observation.message):
  observation?readDenial(observation.rule,observation.message,observation.path):{allowed:true};
 const isWrite=(script:string)=>{
  const require=createRequire(import.meta.url),root=capturedGuardSource(policy.snapshot);
  const {analyzeShell}=require(join(root,'adapters/codex-tool-classifier.cjs')) as {analyzeShell:(script:string)=>Analysis};
  return analyzeShell(script).mutability==='write';
 };
 let shellWrite=false;
 const recognizeProjectWrites=policy.mode==='change'&&!policy.codeOnlyReview&&
  (policy.allowedPaths===null||policy.allowedPaths.includes('**'));
 const canExecuteChecks=policy.mode==='change'&&!policy.codeOnlyReview;
 const configuredChecks=(policy.checks??[]).flatMap(check=>configuredCheckCommand(check)??[]);
 if(isNativeFileRead(lower)||isShellTool(lower)){
  let projectCommand:string|undefined;
  try{
   const guard=policyPath?dirname(resolve(policyPath)):undefined;
   const legacyInvocation=guard&&basename(guard)==='mvp-guard'&&basename(policyPath!)==='policy.json'?dirname(guard):undefined;
   const scope=new ReadScope(cwd,policy.snapshot.directory,policy.readGrants,legacyInvocation);
   if(input.cwd!==undefined&&(typeof input.cwd!=='string'||!isAbsolute(input.cwd)||scope.target(cwd,input.cwd,'workdir')!==scope.workspace))
    throw new ReadScopeError(typeof input.cwd==='string'?input.cwd:undefined,'must use the invocation worktree as its native working directory');
   const nativeCwd=typeof input.cwd==='string'?resolve(input.cwd):scope.assignedCwd;
   if(isNativeFileRead(lower)){
    checkNativeFileRead(scope,lower,toolArgs,nativeCwd);
    return {allowed:true};
   }
   const shell=shellReadInput(scope,toolArgs,provider==='codex',nativeCwd);
   if(shell.realCwd===scope.workspace&&(isEvidenceReadCommand(policy.evidenceReader,shell.command)||
    isSerializedCheckCommand(policy.checks,shell.command)))return {allowed:true};
   if(canExecuteChecks&&shell.realCwd===scope.workspace)projectCommand=shell.command;
   const powershell=['powershell','pwsh','powershell_command'].includes(lower);
   try{
    shellWrite=checkShellRead(scope,shell.cwd,shell.command,powershell,policy.mode==='change',
     policy.git,{isWrite,onDenial},{allowFixers:recognizeProjectWrites,
      allowExecution:canExecuteChecks,configured:configuredChecks,isWrite})==='write';
   }catch(error){
    if(!recognizeProjectWrites||!(powershell||provider==='codex'))throw error;
    const recognized=checkScopedPowerShell(scope,shell.cwd,shell.command,policy.git,onDenial);
    if(!recognized)throw error;
    shellWrite=recognized==='write';
   }
   if(!shellWrite)return allow();
  }catch(error){
   const refusal=error instanceof ReadScopeError?error:new ReadScopeError(undefined,'a local path and arguments the guard can verify');
   const enforced=isShellTool(lower)?['command','cmd','script','code'].flatMap(key=>
    typeof toolArgs[key]==='string'?enforcedShellScope(toolArgs[key],isWrite,configuredChecks)??[]:[]):[];
   const decision=enforced.includes('write')?{allowed:false,reason:refusal.message,classification:'WRITE_SCOPE'}:
    enforced.includes('execute')?executeDenial(refusal.message,true):
    refusal instanceof ProjectCheckExecutionError?executeDenial(refusal.message):
    readDenial(refusal.rule,refusal.message,refusal.path);
   const buildStep=!decision.allowed&&projectCommand?deniedNpmBuildStep(cwd,projectCommand,configuredChecks):undefined;
   if(buildStep)return {...decision,buildStep,reason:refusal.message+'\n'+projectCheckStepHold('npm run '+buildStep).reason};
   return refusal instanceof RevisionRefused?{...decision,revision:true}:decision;
  }
 }
 const cbm=codebaseMemoryAnalysis(name,toolArgs,policy,cwd);
 if(cbm){
  if(cbm.mutability==='read')return {allowed:true};
  const reason=cbm.analysisReason??'codebase_memory_tool_unbound';
  return cbm.mutability==='write'?denied(reason):readDenial(reason,reason);
 }
 if(['mcp__herdr_factory__factory-read_instructions','mcp__herdr_factory__factory_read_instructions'].includes(name))
  return {allowed:true};
 if(ownCommandControls[provider].has(name))return {allowed:true};
 if(policy.codeOnlyReview)return denied('Independent code review permits scoped source and evidence reads using Read, Grep, Glob, or an allow-listed shell reader');
 if(name==='factory_read_startup_observe'&&Object.keys(toolArgs).length===0)return {allowed:true};
 if(policy.mode==='change'&&nativeAgentControls[provider].has(name))return {allowed:true};

 const require=createRequire(import.meta.url),root=capturedGuardSource(policy.snapshot);
 const {analyzeCodexTool}=require(join(root,'adapters/codex-tool-classifier.cjs')) as {analyzeCodexTool:(name:string,args:any,cwd:string)=>Analysis};
 const {decide}=require(join(root,'decision.cjs')) as {decide:(request:unknown)=>{outcome:string;reasonCode:string;explanation:string}};
 const {freshState}=require(join(root,'state-schema.cjs')) as {freshState:()=>Record<string,any>};
 const analysis=shellWrite?{...analyzeCodexTool('Bash',{command},cwd),mutability:'write' as const}:
  provider==='codex'?analyzeCodexTool(name,args,cwd):provider==='claude'?claudeAnalysis(name,toolArgs,cwd,analyzeCodexTool)
  :copilotAnalysis(name,toolArgs,cwd,analyzeCodexTool);
 if(analysis.mutability==='unknown'||analysis.mutability==='read')
  return denied('Tool '+JSON.stringify(name)+' has no proven scope under the invocation guard');
 if(analysis.mutability==='write'&&!shellWrite&&!analysis.affectedPaths?.length)
  return denied('Write tool must supply a supported file target in the assigned worktree');
 if(analysis.mutability==='write'&&analysis.affectedPaths?.length){
  if(!analysis.affectedPaths.every(file=>writeTargetInside(cwd,cwd,file)
   ||policy.mode!=='answer'&&!!policy.artifactDirectory&&writeTargetInside(policy.artifactDirectory,cwd,file)))
   return denied('Write target is outside the assigned workspace and artifact directory or names protected Git metadata');
 }
 // Result authors may create reports in their explicitly assigned artifact directory.
 // This is not source modification authority: every reported path must resolve inside it.
 if(policy.mode==='review'&&policy.artifactDirectory&&analysis.mutability==='write'&&analysis.affectedPaths?.length){
  const artifact=policy.artifactDirectory;
  if(analysis.affectedPaths.every(file=>writeTargetInside(artifact,cwd,file)))analysis.mutability='read';
 }
 // A prototype Developer's throwaway code lives in its assigned artifact directory and never reaches the candidate.
 if(policy.mode==='change'&&policy.artifactDirectory&&analysis.mutability==='write'&&!shellWrite&&analysis.affectedPaths?.length
  &&analysis.affectedPaths.every(file=>writeTargetInside(policy.artifactDirectory!,cwd,file)))return allow();
 const state=freshState();
 const contract={...state.contract,mode:policy.mode,level:'guard',source:'factory',
  hashPolicy:'allow',dependencyPolicy:policy.mode==='change'?'allow':'deny',
  allowedPaths:policy.allowedPaths,agentBudget:Number.MAX_SAFE_INTEGER};
 state.contract=contract;
 const result=decide({contract,state,action:{...analysis,cwd,delegationCount:1}});
 if(['deny_and_explain','require_user_approval'].includes(result.outcome))
  return {allowed:false,reason:result.reasonCode+': '+result.explanation,classification:result.reasonCode};
 return allow();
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
