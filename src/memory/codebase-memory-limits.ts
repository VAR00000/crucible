import {execFile,spawn} from 'node:child_process';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {readdirSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {globalConfigFile} from '../platform/state-home.ts';

/**
 * Limits on the Codebase Memory CLI calls. Listing, indexing and deleting take longer as graphs accumulate, so a call
 * fails only when it stops making progress (no output, cache-file or CPU activity) for the stall limit, which also
 * grows with the number of stored graphs. The ceiling is an absolute safety net and is generous.
 */
export interface CodebaseMemoryLimits {
 /** Seconds without any progress before a call is declared stalled. */
 stallSeconds:number;
 /** Extra stall seconds granted per stored graph (a listing reads every graph's metadata). */
 perGraphSeconds:number;
 /** Minutes after which a call is stopped even when it still shows progress. */
 ceilingMinutes:number;
 /** Tries for the existing-graph check before the graph is reported unavailable. */
 attempts:number;
 /**
  * Seconds the worker waits for a graph refresh at its exit (also how long exit waits for a running background refresh); the previous revision stays
  * when it runs out. The refresh after a commit runs in the background and is limited by progress (stallSeconds) and the ceiling instead,
  * so no hook timeout applies to it.
  */
 hookRefreshSeconds:number;
 /**
  * A repository with fewer tracked files (`git ls-files`) than this is not indexed: shell reads are cheaper than a graph there, and roles are told no graph
  * exists. Zero indexes every repository.
  */
 minTrackedFiles:number;
}
export const DEFAULT_CODEBASE_MEMORY_LIMITS:CodebaseMemoryLimits={stallSeconds:60,perGraphSeconds:1,ceilingMinutes:30,attempts:3,hookRefreshSeconds:60,minTrackedFiles:100};
const LIMIT_KEYS=Object.keys(DEFAULT_CODEBASE_MEMORY_LIMITS) as (keyof CodebaseMemoryLimits)[];

export function parseCodebaseMemoryLimits(value:unknown):Partial<CodebaseMemoryLimits>{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('codebaseMemoryLimits must be a JSON object');
 const result:Partial<CodebaseMemoryLimits>={};
 for(const [key,setting] of Object.entries(value)){
  if(!(LIMIT_KEYS as string[]).includes(key))throw Error(`codebaseMemoryLimits.${key} is not a setting (${LIMIT_KEYS.join(', ')})`);
  const whole=key==='attempts'||key==='minTrackedFiles',zeroAllowed=key==='perGraphSeconds'||key==='minTrackedFiles';
  if(typeof setting!=='number'||!Number.isFinite(setting)||(zeroAllowed?setting<0:setting<=0)||whole&&!Number.isInteger(setting))
   throw Error(`codebaseMemoryLimits.${key} must be ${key==='minTrackedFiles'?'zero or a positive whole number of files':whole?'a positive whole number':key==='perGraphSeconds'?'zero or a positive number of seconds':'a positive number'}`);
  (result as Record<string,number>)[key]=setting;
 }
 return result;
}

/** The effective limits: defaults, then the global config.json `codebaseMemoryLimits`. An unreadable file keeps the defaults. */
export function resolveCodebaseMemoryLimits(localAppData:string|undefined=process.env.LOCALAPPDATA,
 override:Partial<CodebaseMemoryLimits>={}):CodebaseMemoryLimits{
 let configured:Partial<CodebaseMemoryLimits>={};
 try{
  if(localAppData)configured=parseCodebaseMemoryLimits(JSON.parse(readFileSync(globalConfigFile(localAppData),'utf8')).codebaseMemoryLimits??{});
 }catch{/* Missing or invalid configuration leaves the defaults; doctor and config report the file. */}
 return {...DEFAULT_CODEBASE_MEMORY_LIMITS,...configured,...override};
}

export const codebaseMemoryLimitsText=(limits:CodebaseMemoryLimits)=>
 `stall ${limits.stallSeconds}s + ${limits.perGraphSeconds}s per stored graph without progress, ceiling ${limits.ceilingMinutes} min, ${limits.attempts} attempts for the graph check, exit refresh ${limits.hookRefreshSeconds}s${limits.hookRefreshSeconds>limits.ceilingMinutes*60?` (capped by the ${limits.ceilingMinutes} min ceiling)`:''}; the refresh after a commit runs in the background and is not held by a hook timeout; repositories under ${limits.minTrackedFiles} tracked files are not indexed${limits.minTrackedFiles?'':' (never skipped)'}`;

export interface WatchedRun {cwd?:string;env?:NodeJS.ProcessEnv;windowsHide?:boolean;signal?:AbortSignal;maxBuffer?:number;
 stallMs:number;ceilingMs:number;/** Cache directory whose file changes count as progress. */cacheDir?:string;pollMs?:number}

/** Graph database files in the cache, which approximate the number of stored graphs. */
export function storedGraphCount(cacheDir:string|undefined):number{
 if(!cacheDir)return 0;
 try{return readdirSync(cacheDir).filter(name=>name.endsWith('.db')).length;}catch{return 0;}
}

function cacheSignature(cacheDir:string|undefined):string{
 if(!cacheDir)return '';
 try{
  return readdirSync(cacheDir).sort().map(name=>{
   try{const stat=statSync(join(cacheDir,name));return `${name}:${stat.size}:${Math.round(stat.mtimeMs)}`;}catch{return name;}
  }).join('|');
 }catch{return '';}
}

/** CPU time of the process in clock ticks on Linux only; Windows has no cheap equivalent, so output and cache activity alone decide there. */
function cpuSignature(pid:number|undefined):string{
 if(pid===undefined||process.platform==='win32')return '';
 try{
  const fields=readFileSync(`/proc/${pid}/stat`,'utf8').replace(/^.*\)\s+/,'').split(' ');
  return fields[11]+':'+fields[12];
 }catch{return '';}
}

/** Stops the CLI and what it started. On Windows `taskkill.exe` ends the tree; a launch error or a non-zero exit falls back to a direct kill. */
export function killTree(pid:number|undefined,child:{kill:(signal?:NodeJS.Signals)=>boolean},platform:NodeJS.Platform=process.platform,
 launch:typeof spawn=spawn):Promise<void>{
 if(platform!=='win32'||pid===undefined){child.kill('SIGKILL');return Promise.resolve();}
 return new Promise(accept=>{
  let done=false;
  const finish=(tree:boolean)=>{if(done)return;done=true;clearTimeout(timer);if(!tree)child.kill('SIGKILL');accept();};
  const timer=setTimeout(()=>finish(false),15_000);timer.unref?.();
  try{
   const killer=launch('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
   killer.on('error',()=>finish(false));
   killer.on('close',code=>finish(code===0));
  }catch{finish(false);}
 });
}

/**
 * Run a CLI until it exits. It is stopped when it shows no progress for `stallMs` (grown by one `perGraph` allowance per stored graph
 * by the caller) or when `ceilingMs` passes. Progress is any stdout or stderr output, a change in the cache directory's files or, on Linux only, CPU time.
 */
export function runWithProgress(executable:string,args:string[],options:WatchedRun):Promise<{stdout:string}>{
 return new Promise((accept,reject)=>{
  const started=Date.now();let last=started,signature=cacheSignature(options.cacheDir),cpu='',stdout='',stderr='',finished=false;
  const limit=options.maxBuffer??64*1024*1024;
  const child=spawn(executable,args,{cwd:options.cwd,env:options.env,windowsHide:options.windowsHide??true,signal:options.signal,stdio:['ignore','pipe','pipe']});
  const settle=(action:()=>void)=>{if(finished)return;finished=true;clearInterval(timer);action();};
  const stop=(reason:string)=>settle(()=>{void killTree(child.pid,child).then(()=>reject(Object.assign(Error(`Command failed: ${executable} ${args.slice(0,4).join(' ')}: ${reason}`),{code:'ETIMEDOUT',killed:true})));});
  child.stdout!.on('data',(chunk:Buffer)=>{last=Date.now();stdout+=chunk;if(stdout.length>limit)stop('output exceeded the buffer limit');});
  child.stderr!.on('data',(chunk:Buffer)=>{last=Date.now();stderr=(stderr+chunk).slice(-8192);});
  child.on('error',error=>settle(()=>reject(error)));
  child.on('close',(code,signal)=>settle(()=>{
   if(code===0)accept({stdout});
   else reject(Object.assign(Error(`Command failed: ${executable} ${args.slice(0,4).join(' ')}${stderr?'\n'+stderr.trim():''}`),{code:code??signal,stdout,stderr}));
  }));
  const timer=setInterval(()=>{
   const now=Date.now(),currentSignature=cacheSignature(options.cacheDir),currentCpu=cpuSignature(child.pid);
   if(currentSignature!==signature||currentCpu!==cpu){last=now;signature=currentSignature;cpu=currentCpu;}
   if(now-started>=options.ceilingMs)stop(`exceeded the ${Math.round(options.ceilingMs/1000)} s ceiling (codebaseMemoryLimits.ceilingMinutes)`);
   else if(now-last>=options.stallMs)stop(`no progress for ${Math.round(options.stallMs/1000)} s (codebaseMemoryLimits.stallSeconds)`);
  },Math.max(5,Math.min(options.pollMs??1000,Math.floor(options.stallMs/4))));
  timer.unref?.();
 });
}

/**
 * The ceiling for the worker's startup graph work: the configured ceiling, but at most a quarter of what is left of the role's deadline,
 * so a slow index cannot consume the time the role needs. A role with no deadline of its own (a verifier, including the final reviewer,
 * whose window lives in the workflow) gets at most the modest startup ceiling instead of the full one.
 */
export const UNBOUNDED_ROLE_STARTUP_MS=5*60_000;
export function startupIndexBudgetMs(ceilingMs:number,deadlineAt:number|null,now=Date.now()):number{
 return deadlineAt===null?Math.min(ceilingMs,UNBOUNDED_ROLE_STARTUP_MS):Math.max(1,Math.min(ceilingMs,Math.floor((deadlineAt-now)/4)));
}

/** The worker's `git ls-files` limit: the usual 15 seconds, and at most a tenth of what the role's deadline leaves (never under one second). */
export function trackedFileListingBudgetMs(deadlineAt:number|null,now=Date.now()):number{
 return deadlineAt===null?15_000:Math.max(1_000,Math.min(15_000,Math.floor((deadlineAt-now)/10)));
}

/**
 * How many files Git tracks in `cwd`, or undefined when that cannot be told (not a Git repository, Git missing, a timeout). A listing too large for the
 * buffer is a large repository, so it reads as `Infinity`. Never throws.
 */
export function trackedFileCount(cwd:string,timeoutMs=15_000):Promise<number|undefined>{
 return new Promise(accept=>{
  execFile('git',['-c','core.longpaths=true','ls-files','-z'],{cwd,env:projectGitEnvironment(),windowsHide:true,timeout:timeoutMs,maxBuffer:8*1024*1024,encoding:'buffer'},(error,stdout)=>{
   if(error)return accept((error as NodeJS.ErrnoException).code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?Infinity:undefined);
   let count=0;for(const byte of stdout)if(byte===0)count++;
   accept(count);
  });
 });
}

/** The small-repository decision: the reason text when `cwd` has fewer tracked files than the threshold, otherwise undefined. */
export async function smallRepositoryReason(cwd:string,minTrackedFiles:number,timeoutMs?:number):Promise<string|undefined>{
 if(minTrackedFiles<=0)return;
 const count=await trackedFileCount(cwd,timeoutMs);
 return count!==undefined&&count<minTrackedFiles?`small repo: ${count} tracked file${count===1?'':'s'}, under the ${minTrackedFiles}-file indexing threshold (codebaseMemoryLimits.minTrackedFiles)`:undefined;
}
