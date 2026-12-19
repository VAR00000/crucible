import {createHash,randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {copyFileSync,existsSync,statSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {downloadFile,downloadVerifiedAsset,sha256File as sha256} from './github-release.ts';
import {isNewerVersion,readUpstreamPins} from './upstream-pins.ts';
import type {CliBackend} from './backend-config.ts';
import {processIdentity} from './process-identity.ts';
import {linuxLocalAppData} from './local-app-data.ts';
import {resolveCodebaseMemoryLimits,runWithProgress,smallRepositoryReason,storedGraphCount,type CodebaseMemoryLimits} from './codebase-memory-limits.ts';
import {insidePath} from './path-identity.ts';

export const CODEBASE_MEMORY_SERVER='herdr_factory_codebase_memory_mcp';
export const CODEBASE_MEMORY_TOOLS=['index_status','check_index_coverage','search_graph','trace_path','get_code_snippet','get_architecture','search_code'];
export const CODEBASE_MEMORY_RELEASES='https://github.com/DeusData/codebase-memory-mcp/releases';
const ARCHIVES={x64:'codebase-memory-mcp-windows-amd64.zip',arm64:'codebase-memory-mcp-windows-arm64.zip'} as const;
const LINUX_ARCHIVES={x64:'codebase-memory-mcp-linux-amd64.tar.gz',arm64:'codebase-memory-mcp-linux-arm64.tar.gz'} as const;
/** The release binary's file name on this platform. */
export const codebaseMemoryBinary=()=>process.platform==='win32'?'codebase-memory-mcp.exe':'codebase-memory-mcp';
/** The per-user application data root that holds installs: LOCALAPPDATA, which defaults to the XDG data home off Windows. */
export function codebaseMemoryAppData(environment:NodeJS.ProcessEnv=process.env):string|undefined{
 return environment.LOCALAPPDATA||(process.platform==='win32'?undefined:linuxLocalAppData(environment));
}
const run=promisify(execFile);
/** The Windows bsdtar reads zip archives; a Git for Windows GNU tar earlier on PATH cannot. */
export const windowsTar=()=>join(process.env.SystemRoot??String.raw`C:\Windows`,'System32','tar.exe');

const WINDOWS_PROFILE_DIRECTORY='.herdr-factory-cbm';
export function codebaseMemoryCacheRoot(environment:NodeJS.ProcessEnv=process.env):string{
 const home=environment.USERPROFILE||environment.HOME||homedir();
 // The Windows server validates ancestor ACLs. Codex can grant
 // sandbox users Modify on .cache and AppData/Local.
 const fallback=process.platform==='win32'?join(home,WINDOWS_PROFILE_DIRECTORY,'cache'):join(home,'.cache','codebase-memory-mcp');
 return resolve(environment.CBM_CACHE_DIR||fallback);
}
export function codebaseMemoryRuntimeRoot(environment:NodeJS.ProcessEnv=process.env):string{
 const home=environment.USERPROFILE||environment.HOME||homedir();
 const fallback=process.platform==='win32'?join(home,WINDOWS_PROFILE_DIRECTORY,'runtime')
  :join(codebaseMemoryAppData(environment)!,'codebase-memory-mcp','runtime');
 return resolve(environment.CBM_RUNTIME_DIR||fallback);
}

/** Direct CLI calls must read the same account roots as the configured MCP server. */
function cliEnvironment(environment:NodeJS.ProcessEnv):NodeJS.ProcessEnv{
 return {...environment,CBM_CACHE_DIR:codebaseMemoryCacheRoot(environment),CBM_RUNTIME_DIR:codebaseMemoryRuntimeRoot(environment)};
}

/** One atomic lease name for the same canonical account cache and project, independent of runtime selection. */
export function codebaseMemoryIndexLeasePath(cache:string,project:string):string{
 const key=createHash('sha256').update(`${resolve(cache).toLowerCase()}\0${project}`).digest('hex');
 return join(resolve(cache),'herdr-factory-index-leases',`${key}.json`);
}

/** A stable graph identity for one canonical source root, shared by its CLI sessions. */
export function codebaseMemoryProjectId(workspace:string):string{
 return `factory-worktree-${createHash('sha256').update(resolve(workspace).toLowerCase()).digest('hex').slice(0,16)}`;
}

export const downloadPinnedArchive=downloadFile;

/** Arguments that attach the graph server to one real workspace. */
export function codebaseMemoryProviderArgs(cli:CliBackend,cwd:string,executable:string,enabled=true,environment:NodeJS.ProcessEnv=process.env,
 invocationDirectory?:string):string[]{
 if(!enabled)return [];
 if(!cwd||!executable)throw Error('Codebase Memory requires an executable and requesting workspace');
 const cache=codebaseMemoryCacheRoot(environment),runtime=codebaseMemoryRuntimeRoot(environment);
 const nativeArgs=cli==='claude'?['--tool-profile=analysis']:[];
 const extension=import.meta.url.endsWith('.ts')?'ts':'js';
 const command=invocationDirectory?process.execPath:executable;
 const args=invocationDirectory?[fileURLToPath(new URL('./codebase-memory-mcp.'+extension,import.meta.url)),
  executable,cwd,invocationDirectory,...nativeArgs]:nativeArgs;
 if(cli==='codex')return [
  '-c',`mcp_servers.${CODEBASE_MEMORY_SERVER}.command=`+JSON.stringify(command),
  '-c',`mcp_servers.${CODEBASE_MEMORY_SERVER}.args=`+JSON.stringify(args),
  '-c',`mcp_servers.${CODEBASE_MEMORY_SERVER}.cwd=`+JSON.stringify(cwd),
  '-c',`mcp_servers.${CODEBASE_MEMORY_SERVER}.startup_timeout_sec=60`,
  ...(invocationDirectory?['-c',`mcp_servers.${CODEBASE_MEMORY_SERVER}.tool_timeout_sec=60`]:[]),
  '-c',`mcp_servers.${CODEBASE_MEMORY_SERVER}.enabled_tools=`+JSON.stringify(CODEBASE_MEMORY_TOOLS),
  '-c',`mcp_servers.${CODEBASE_MEMORY_SERVER}.env.CBM_CACHE_DIR=`+JSON.stringify(cache),
  '-c',`mcp_servers.${CODEBASE_MEMORY_SERVER}.env.CBM_RUNTIME_DIR=`+JSON.stringify(runtime)
 ];
 if(cli==='claude')return ['--mcp-config',JSON.stringify({mcpServers:{[CODEBASE_MEMORY_SERVER]:{
  type:'stdio',command,args,env:{CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:runtime}
 }}})];
 return ['--additional-mcp-config='+JSON.stringify({mcpServers:{[CODEBASE_MEMORY_SERVER]:{
  type:'local',command,args,cwd,tools:CODEBASE_MEMORY_TOOLS,timeout:60000,env:{CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:runtime}
 }}})];
}

export interface CodebaseMemoryStatus {status:'disabled'|'degraded'|'skipped'|'ready';reason?:string;version?:string;executable?:string;workspace?:string}
export interface CodebaseMemorySetupOptions {localAppData?:string;/** Overrides codebaseMemoryLimits.minTrackedFiles. */minTrackedFiles?:number;/** Limit for the tracked-file listing; the worker passes what its deadline leaves. */listingTimeoutMs?:number;downloadTimeoutMs?:number;releases?:string;/** Install this release instead of the one upstream.json pins (tests). */version?:string}
export interface CodebaseMemoryInstall {version:string;executable:string;sha256:string}
export interface CodebaseMemoryRuntimeStatus {status:'starting'|'ready'|'failed'|'cancelled';reason?:string}
export interface CodebaseMemoryExpectation {executable:string;workspace:string;cache:string;runtime:string;project?:string;providerArgs?:string[]}
export interface NativeMcpStartupObservation {threadId?:string;name:string;status:'starting'|'ready'|'failed'|'cancelled';reason?:string}
export interface CodebaseMemoryProjectObservation {project:string;workspace:string;status:'absent'|'present'|'root-mismatch';rootPath?:string}
export interface CodebaseMemoryIndexLease {path:string;token:string;invocation:string;workspace:string;project:string;cache:string;runtime:string;executable:string;
 executableSha256:string;ownerPid:number;ownerIdentity:string;priorStatus?:'absent'|'present'|'root-mismatch'}
const activeIndexLeaseLocks=new Map<string,{database:DatabaseSync;token:string}>();

/** Why the last beginIndexLeaseLock failed when it was not another holder (e.g. a path SQLite cannot open), or undefined when it was busy. */
let lastLockOpenError:string|undefined;
function beginIndexLeaseLock(cache:string,project:string):DatabaseSync|undefined{
 const databasePath=codebaseMemoryIndexLeasePath(cache,project).replace(/\.json$/i,'.sqlite');let database:DatabaseSync|undefined;
 lastLockOpenError=undefined;
 try{database=new DatabaseSync(databasePath);database.exec('PRAGMA busy_timeout=0');database.exec('BEGIN IMMEDIATE');return database;}
 catch(error){
  // Only SQLITE_BUSY/LOCKED means another holder; anything else (Windows MAX_PATH, permissions) is a failure to say, not to wait out.
  const text=String((error as Error)?.message??error);
  if(!/\b(?:busy|locked)\b/i.test(text))lastLockOpenError=`${text} (${databasePath.length} characters: ${databasePath})`;
  try{database?.close();}catch{}return;
 }
}

function finishIndexLeaseLock(database:DatabaseSync,commit:boolean):void{
 try{database.exec(commit?'COMMIT':'ROLLBACK');}catch{}finally{database.close();}
}

/** Hold the same cache/project lock while resolving hooks or retiring the graph. */
export async function withCodebaseMemoryProjectLock<T>(workspace:string,environment:NodeJS.ProcessEnv,action:()=>Promise<T>):Promise<T|undefined>{
 const cache=codebaseMemoryCacheRoot(environment),project=codebaseMemoryProjectId(workspace);
 mkdirSync(join(cache,'herdr-factory-index-leases'),{recursive:true});
 const database=beginIndexLeaseLock(cache,project);if(!database)return;
 try{return await action();}finally{finishIndexLeaseLock(database,false);}
}

function indexLeaseIsLive(path:string,remainingMs?:()=>number):boolean{
 if(!existsSync(path))return false;
 // An unreadable lease or an owner whose identity cannot be established stays ambiguous.
 try{
  const previous=JSON.parse(readFileSync(path,'utf8')) as Partial<CodebaseMemoryIndexLease>;
  return typeof previous.ownerPid!=='number'||!previous.ownerIdentity||
   processIdentity(previous.ownerPid,remainingMs)===previous.ownerIdentity;
 }catch{return true;}
}

function replaceLeaseFile(path:string,lease:CodebaseMemoryIndexLease):void{
 const temporary=`${path}.${randomUUID()}.tmp`;writeFileSync(temporary,JSON.stringify(lease),{flag:'wx'});renameSync(temporary,path);
}

/** Last startup state per required server, fenced to the acknowledged native thread. */
export function nativeMcpStartupStatus(observations:NativeMcpStartupObservation[],threadId:string,servers:string[]):
 {server:string;status?:NativeMcpStartupObservation['status'];reason?:string}[]{
 return servers.map(server=>{
  const last=[...observations].reverse().find(item=>item.threadId===threadId&&item.name===server);
  return {server,...(last?{status:last.status,...(last.reason?{reason:last.reason}:{})}:{})};
 });
}

export function codebaseMemoryStartupDisposition(observations:NativeMcpStartupObservation[],threadId:string):
 {status:'ready'|'degraded'|'starting';reason?:string}{
 const state=nativeMcpStartupStatus(observations,threadId,[CODEBASE_MEMORY_SERVER])[0]!;
 if(state.status==='ready')return {status:'ready'};
 if(state.status==='failed'||state.status==='cancelled')return {status:'degraded',reason:state.reason??`MCP startup ${state.status}`};
 return {status:'starting',reason:'MCP startup was not observed before the bounded readiness deadline'};
}

/** Recheck a guarded test binding after the worker independently prepares its MCP server. */
export function assertExpectedCodebaseMemory(actual:CodebaseMemoryStatus,expected:CodebaseMemoryExpectation,
 environment:NodeJS.ProcessEnv=process.env,providerArgs?:string[]):void{
 if(actual.status!=='ready')throw Error(`Codebase Memory worker setup is ${actual.status}: ${actual.reason??'no readiness reason'}`);
 const same=(left:string,right:string)=>resolve(left).replaceAll('\\','/').toLowerCase()===resolve(right).replaceAll('\\','/').toLowerCase();
 if(!actual.executable||!same(actual.executable,expected.executable))throw Error('Codebase Memory worker executable differs from the prepared binding');
 if(!actual.workspace||!same(actual.workspace,expected.workspace))throw Error('Codebase Memory worker workspace differs from the prepared binding');
 if(expected.project&&expected.project!==codebaseMemoryProjectId(expected.workspace))throw Error('Codebase Memory project identity differs from the prepared workspace');
 if(!isAbsolute(expected.cache)||!same(codebaseMemoryCacheRoot(environment),expected.cache))throw Error('Codebase Memory worker cache root differs from the prepared binding');
 if(!isAbsolute(expected.runtime)||!same(codebaseMemoryRuntimeRoot(environment),expected.runtime))throw Error('Codebase Memory worker runtime root differs from the prepared binding');
 if(expected.providerArgs&&JSON.stringify(providerArgs)!==JSON.stringify(expected.providerArgs))throw Error('Codebase Memory worker provider arguments differ from the prepared binding');
}

export function codebaseMemoryRuntimeStatus(event:{method:string;params?:unknown}):CodebaseMemoryRuntimeStatus|undefined{
 if(event.method!=='mcpServer/startupStatus/updated'||!event.params||typeof event.params!=='object')return;
 const params=event.params as Record<string,unknown>,name=params.name??params.serverName;
 if(name!==CODEBASE_MEMORY_SERVER||!['starting','ready','failed','cancelled'].includes(String(params.status)))return;
 const status=params.status as CodebaseMemoryRuntimeStatus['status'];
 return {status,...(typeof params.error==='string'&&params.error?{reason:params.error}:{}),
  ...(typeof params.failureReason==='string'&&params.failureReason?{reason:params.failureReason}:{})};
}

function installRoot(localAppData:string):string{return join(localAppData,'Programs','codebase-memory-mcp');}

/** The recorded install, accepted only while its executable still has the recorded digest. */
export async function installedCodebaseMemory(localAppData=codebaseMemoryAppData(),signal?:AbortSignal):Promise<CodebaseMemoryInstall|undefined>{
 if(!localAppData||signal?.aborted)return;
 const root=installRoot(localAppData),candidates:CodebaseMemoryInstall[]=[];
 try{candidates.push(JSON.parse(readFileSync(join(root,'installed.json'),'utf8')) as CodebaseMemoryInstall);}catch{}
 // Installs made before versions were resolved left a sidecar next to each executable.
 try{for(const entry of readdirSync(root,{withFileTypes:true}))if(entry.isDirectory()){
  const executable=join(root,entry.name,codebaseMemoryBinary());
  try{const sidecar=JSON.parse(readFileSync(executable+'.herdr.json','utf8')) as {version:string;sha256:string};candidates.push({version:sidecar.version,executable,sha256:sidecar.sha256});}catch{}
 }}catch{}
 for(const install of candidates){
  if(signal?.aborted)return;
  try{if(typeof install.version==='string'&&isAbsolute(install.executable)&&existsSync(install.executable)&&await sha256(install.executable,signal)===install.sha256)return install;}catch{}
 }
 return;
}

/** Install one release of the Windows executable, verified against that release's published checksums. */
export async function installCodebaseMemory(localAppData:string,version?:string,options:CodebaseMemorySetupOptions={}):Promise<CodebaseMemoryInstall>{
 const arch=process.arch==='x64'?'x64':process.arch==='arm64'?'arm64':undefined;
 if(!arch)throw Error('unsupported-Windows-architecture:'+process.arch);
 const releases=options.releases??CODEBASE_MEMORY_RELEASES,timeoutMs=options.downloadTimeoutMs??60000;
 const resolved=version??options.version??readUpstreamPins().codebaseMemory.version;
 const scratch=mkdtempSync(join(tmpdir(),'herdr-cbm-')),unpacked=join(scratch,'unpacked');
 try{
  mkdirSync(unpacked,{recursive:true});
  const windows=process.platform==='win32';
  const asset=(windows?ARCHIVES:LINUX_ARCHIVES)[arch];
  const archive=await downloadVerifiedAsset(releases,resolved,asset,scratch,timeoutMs);
  const pinned=readUpstreamPins().codebaseMemory,want=resolved===pinned.version?pinned.sha256?.[asset]:undefined;
  if(want&&archive.sha256!==want)throw Error(`${resolved} archive SHA-256 ${archive.sha256} differs from the pinned ${want}`);
  await run(windows?windowsTar():'tar',[windows?'-xf':'-xzf',archive.path,'-C',unpacked],{windowsHide:true,timeout:120000});
  const binary=findBinary(unpacked);if(!binary)throw Error('release archive has no '+codebaseMemoryBinary());
  const reported=await run(binary,['--version'],{windowsHide:true,timeout:15000});
  if(!reported.stdout.includes(resolved))throw Error('executable does not report version '+resolved);
  const target=join(installRoot(localAppData),resolved,codebaseMemoryBinary());mkdirSync(join(target,'..'),{recursive:true});
  const staged=target+'.'+process.pid+'.tmp';copyFileSync(binary,staged);renameSync(staged,target);
  const install={version:resolved,executable:target,sha256:await sha256(target)};
  writeFileSync(target+'.herdr.json',JSON.stringify({owner:'herdr-factory',...install}));
  const record=join(installRoot(localAppData),'installed.json'),temporary=record+'.'+process.pid+'.tmp';
  writeFileSync(temporary,JSON.stringify(install));renameSync(temporary,record);
  return install;
 }finally{rmSync(scratch,{recursive:true,force:true});}
}

/** Move the recorded install to the release upstream.json pins; an install already newer than the pin is kept. */
export async function updateCodebaseMemory(localAppData=codebaseMemoryAppData(),options:CodebaseMemorySetupOptions={}):Promise<{status:'current'|'updated'|'newer';version:string;previous?:string}>{
 if(!localAppData)throw Error('LOCALAPPDATA is unavailable');
 const current=await installedCodebaseMemory(localAppData),latest=options.version??readUpstreamPins().codebaseMemory.version;
 if(current?.version===latest)return {status:'current',version:latest};
 // An install newer than the pin (the unpinned code installed the latest release) is kept: an update never downgrades.
 if(current&&isNewerVersion(latest,current.version))return {status:'newer',version:current.version};
 await installCodebaseMemory(localAppData,latest,options);
 return {status:'updated',version:latest,...(current?{previous:current.version}:{})};
}

const exportedGraphReason='existing-exported-graph-may-be-rewritten; preserving source and using current-source investigation';
const hasExportedGraph=(workspace:string)=>existsSync(join(workspace,'.codebase-memory','graph.db.zst'));

/** Prepare the recorded executable (installing the pinned release when none exists) and Factory's runtime directory. */
export async function prepareCodebaseMemory(cwd:string,enabled=true,options:CodebaseMemorySetupOptions={}):Promise<CodebaseMemoryStatus>{
 if(!enabled)return {status:'disabled',reason:'disabled-by-project',workspace:cwd};
 const localAppData=options.localAppData??codebaseMemoryAppData();
 // A small repository is read faster with the shell than with a graph: nothing is installed or indexed, and roles are told there is no graph.
 const small=await smallRepositoryReason(cwd,options.minTrackedFiles??resolveCodebaseMemoryLimits(localAppData).minTrackedFiles,options.listingTimeoutMs);
 if(small)return {status:'skipped',reason:small,workspace:cwd};
 if(!localAppData)return {status:'degraded',reason:'LOCALAPPDATA is unavailable; use current-source investigation',workspace:cwd};
 // Indexing can rewrite an already-exported artifact. Preserve it and use direct source.
 if(hasExportedGraph(cwd))return {status:'degraded',reason:exportedGraphReason,workspace:cwd};
 let install=await installedCodebaseMemory(localAppData);
 if(!install){
  try{install=await installCodebaseMemory(localAppData,undefined,options);}
  catch(error){return {status:'degraded',reason:'install-failed:'+String(error)+'; use current-source investigation',workspace:cwd};}
 }
 try{
  // The server creates its rendezvous directory inside an existing runtime parent. Off Windows that holds for a chosen
  // CBM_RUNTIME_DIR too: a missing one fails every CLI call with "secure CLI coordination could not be created".
  if(process.platform!=='win32')mkdirSync(codebaseMemoryRuntimeRoot(),{recursive:true,mode:0o700});
  else if(!process.env.CBM_RUNTIME_DIR)mkdirSync(codebaseMemoryRuntimeRoot(),{recursive:true});
  return {status:'ready',version:install.version,executable:install.executable,workspace:cwd};
 }catch(error){return {status:'degraded',reason:'runtime-directory-unavailable:'+String(error)+'; use current-source investigation',workspace:cwd};}
}

/** Excludes concurrent Factory index writers for one exact project in the canonical account cache. */
/** The outcome of one lease attempt: the lease, or why none was granted (for the skipped refresh's reason). Per call, so concurrent attempts never share a reason. */
export type IndexLeaseAcquisition={lease:CodebaseMemoryIndexLease;refusal?:undefined}|{lease?:undefined;refusal:string};
function leaseHolder(path:string):string{
 try{const held=JSON.parse(readFileSync(path,'utf8')) as Partial<CodebaseMemoryIndexLease>;return `pid ${held.ownerPid}, invocation ${held.invocation}`;}
 catch{return 'unreadable lease';}
}
export async function acquireCodebaseMemoryIndexLease(directory:string,invocation:string,workspace:string,executable:string,
 environment:NodeJS.ProcessEnv=process.env,remainingMs?:()=>number):Promise<IndexLeaseAcquisition>{
 const identityBudget=remainingMs&&(()=>Math.min(15_000,remainingMs()));
 const refuse=(refusal:string):IndexLeaseAcquisition=>({refusal});
 const identity=processIdentity(process.pid,identityBudget);if(!identity)return refuse('this process identity could not be read');
 const project=codebaseMemoryProjectId(workspace),cache=codebaseMemoryCacheRoot(environment),runtime=codebaseMemoryRuntimeRoot(environment);
 const executableSha256=await sha256(executable,remainingMs&&Math.min(30_000,remainingMs()));
 remainingMs?.();
 const path=codebaseMemoryIndexLeasePath(cache,project),leaseDirectory=join(cache,'herdr-factory-index-leases');
 mkdirSync(leaseDirectory,{recursive:true});
 const database=beginIndexLeaseLock(cache,project);
 if(!database){
  if(lastLockOpenError)return refuse('the graph lease lock could not be opened: '+lastLockOpenError);
  // The lock is held for a lease's whole life: a live lease file means another process is indexing (skip at once); without one the lock is
  // only held for a moment (a hook reading the graph, a retirement), which a refresh may wait out.
  if(existsSync(path)&&indexLeaseIsLive(path,identityBudget))return refuse(`another Factory process holds this workspace graph lease (${leaseHolder(path)})`);
  return refuse('the graph lease lock is busy'+(activeIndexLeaseLocks.size?` (this process holds ${activeIndexLeaseLocks.size} graph lease lock${activeIndexLeaseLocks.size>1?'s':''})`:''));
 }
 const lease:CodebaseMemoryIndexLease={path,token:randomUUID(),invocation,workspace:resolve(workspace),project,cache,runtime:resolve(runtime),executable:resolve(executable),
  executableSha256,ownerPid:process.pid,ownerIdentity:identity};
 try{
  if(existsSync(path)){
   if(indexLeaseIsLive(path,identityBudget))return refuse(`another Factory process holds this workspace graph lease (${leaseHolder(path)})`);
   unlinkSync(path);
  }
  writeFileSync(path,JSON.stringify(lease),{flag:'wx'});
  try{writeFileSync(join(directory,'codebase-memory-index-lease.json'),JSON.stringify(lease),{flag:'wx'});activeIndexLeaseLocks.set(lease.token,{database,token:lease.token});return {lease};}
  catch{try{const current=JSON.parse(readFileSync(path,'utf8')) as CodebaseMemoryIndexLease;if(current.token===lease.token&&current.ownerIdentity===identity)unlinkSync(path);}catch{}return refuse('this invocation already records a graph lease');}
 }finally{if(!activeIndexLeaseLocks.has(lease.token))finishIndexLeaseLock(database,false);}
}

/** Windows refuses to unlink a file another process has open for a moment (a reader of the lease): retry for up to a second. */
function unlinkRetried(path:string):void{
 for(let attempt=0;;attempt++){
  try{unlinkSync(path);return;}
  catch(error){
   const code=(error as NodeJS.ErrnoException).code;
   if(code==='ENOENT')return;
   if(attempt>=20||!['EBUSY','EPERM','EACCES'].includes(code??''))throw error;
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);
  }
 }
}

/** Release only the matching invocation's lease after its native session is confirmed stopped. */
export function releaseCodebaseMemoryIndexLease(directory:string,invocation:string,remainingMs?:()=>number):boolean{
 try{
  const receipt=JSON.parse(readFileSync(join(directory,'codebase-memory-index-lease.json'),'utf8')) as CodebaseMemoryIndexLease;
  if(receipt.invocation!==invocation)return false;
  const held=activeIndexLeaseLocks.get(receipt.token),database=held?.database??beginIndexLeaseLock(receipt.cache,receipt.project);if(!database)return false;
  let released=false;
  try{
   const current=JSON.parse(readFileSync(receipt.path,'utf8')) as CodebaseMemoryIndexLease;
   if(current.invocation!==invocation||receipt.token!==current.token||receipt.path!==current.path||current.ownerIdentity!==receipt.ownerIdentity)return false;
   if(!held&&processIdentity(current.ownerPid,remainingMs&&(()=>Math.min(15_000,remainingMs())))===current.ownerIdentity)return false;
   unlinkRetried(receipt.path);unlinkRetried(join(directory,'codebase-memory-index-lease.json'));released=true;return true;
  }catch(error){
   // A lock this process holds is never kept after a failed release: kept, it would refuse every later lease, this process's own refresh
   // included, until the process ends (Windows CI: a refresh that waited 30 s on its own lock). The lease file, if left, is judged by its owner.
   if(held){activeIndexLeaseLocks.delete(receipt.token);finishIndexLeaseLock(database,false);}
   throw error;
  }finally{if(released){activeIndexLeaseLocks.delete(receipt.token);finishIndexLeaseLock(database,true);}else if(!held)finishIndexLeaseLock(database,false);}
 }catch{return false;}
}

/** Update the exact held lease after the full cache listing completed under its exclusivity. */
export function bindCodebaseMemoryIndexLeaseObservation(directory:string,lease:CodebaseMemoryIndexLease,priorStatus:CodebaseMemoryIndexLease['priorStatus']):CodebaseMemoryIndexLease{
 const current=JSON.parse(readFileSync(lease.path,'utf8')) as CodebaseMemoryIndexLease;
 if(current.token!==lease.token||current.invocation!==lease.invocation||current.ownerIdentity!==lease.ownerIdentity)
  throw Error('Codebase Memory index lease changed during project observation');
 const updated={...lease,priorStatus};replaceLeaseFile(lease.path,updated);replaceLeaseFile(join(directory,'codebase-memory-index-lease.json'),updated);return updated;
}

function findBinary(directory:string):string|undefined{
 for(const entry of readdirSync(directory,{withFileTypes:true})){
  const path=join(directory,entry.name);
  if(entry.isDirectory()){const nested=findBinary(path);if(nested)return nested;}
  else if(entry.isFile()&&entry.name.toLowerCase()===codebaseMemoryBinary())return path;
 }
 return undefined;
}

/** Shared guidance for every role: the Factory has (or has not) just indexed this exact workspace. */
/** The graph tool names as each CLI registers them: Claude and Codex `mcp__<server>__<tool>`, Copilot `<server>-<tool>`. */
export function codebaseMemoryToolName(cli:'claude'|'codex'|'copilot',tool:string):string{
 return cli==='copilot'?`${CODEBASE_MEMORY_SERVER}-${tool}`:`mcp__${CODEBASE_MEMORY_SERVER}__${tool}`;
}
export function codebaseMemoryGuidance(status:CodebaseMemoryStatus,project?:string,indexed=false,cli?:'claude'|'codex'|'copilot'):string{
 if(status.status==='skipped')return `Codebase Memory is skipped: ${status.reason??'small repo'}. No graph index exists for this workspace and its tools are not available; do not call or claim them. Read source with the ordinary search, read and shell tools.`;
 if(status.status!=='ready')return `Codebase Memory capability is ${status.status}: ${status.reason??'unavailable'}. The graph and its tools are unavailable in this session; do not call them. Continue with current-source investigation; do not claim graph use.`;
 const projectId=project??codebaseMemoryProjectId(status.workspace!);
 const state=indexed?'Factory-indexed graph project':'Graph may be missing or stale for project';
 return `Codebase Memory. ${state} ${projectId}. When the graph tools are available, start there, and pass project "${projectId}" in every graph call (calls without it are rejected or flagged by the guard). The tools are named like ${cli?codebaseMemoryToolName(cli,'search_graph'):'search_graph'}. Find the symbol with search_graph, open its exact definition with get_code_snippet, and use trace_path in both directions for callers and callees before using Grep, Glob, rg or cat. Read only the returned line range. If the graph tools are absent, fail or return nothing useful, read current source directly with the ordinary search, read or shell tools and continue. Missing graph tools are never a reason to stop, wait or stay unready. See the codebase-memory skill for arguments and coverage checks.`;
}

export type RunCommand=(executable:string,args:string[],options?:Record<string,unknown>)=>Promise<{stdout:string}>;
/** Runs the CLI under the progress watchdog: stalled or past its ceiling fails, a slow but active call does not. */
const runCli:RunCommand=async(path,args,options)=>{
 const {stallMs,ceilingMs,cacheDir,env,cwd,signal}=options as {stallMs:number;ceilingMs:number;cacheDir?:string;env?:NodeJS.ProcessEnv;cwd?:string;signal?:AbortSignal};
 return {stdout:(await runWithProgress(path,args,{stallMs,ceilingMs,cacheDir,env,cwd,signal,windowsHide:true})).stdout};
};

/** Options for one CLI call: the stall limit grows with the stored graphs and the ceiling is the smaller of the configured one and the caller's budget. */
function cliOptions(environment:NodeJS.ProcessEnv,limits:CodebaseMemoryLimits,budgetMs?:number):Record<string,unknown>{
 const env=cliEnvironment(environment),cacheDir=env.CBM_CACHE_DIR!;
 const stallMs=Math.round((limits.stallSeconds+limits.perGraphSeconds*storedGraphCount(cacheDir))*1000);
 const ceilingMs=Math.min(limits.ceilingMinutes*60_000,budgetMs??Infinity);
 return {windowsHide:true,env,cacheDir,stallMs:Math.min(stallMs,ceilingMs),ceilingMs};
}

function cliText(stdout:string):string{
 const envelope=JSON.parse(stdout) as {isError?:boolean;content?:{type:string;text?:string}[]};
 const text=envelope.content?.find(item=>item.type==='text')?.text??'';
 if(envelope.isError===true)throw Error(`Codebase Memory CLI error: ${text||'isError'}`);
 return text;
}

/** Read candidate locations from the existing graph for this workspace. Undefined means unavailable. */
export async function searchCodebaseMemoryLocations(workspace:string,query:string,limit:number,signal:AbortSignal){
 try{
  const install=await installedCodebaseMemory(undefined,signal);
  if(!install)return;
  const project=codebaseMemoryProjectId(workspace);
  const options={cwd:workspace,windowsHide:true,env:cliEnvironment(process.env),signal,maxBuffer:16_000};
  const call=async(name:string,args:Record<string,unknown>)=>JSON.parse(cliText((await run(install.executable,
   ['cli','--quiet','--json',name,JSON.stringify({project,...args,format:'json'})],options)).stdout));
  const status=await call('index_status',{diagnostics:'none'});
  if(status?.status!=='ready'||status.project!==project||typeof status.root_path!=='string'||
    resolve(status.root_path).toLowerCase()!==resolve(workspace).toLowerCase())return;
  const result=await call('search_graph',{query,limit,max_output_tokens:2_000});
  if(!Array.isArray(result?.cols)||!Array.isArray(result.rows)||result.rows.length>limit)return;
  const file=result.cols.indexOf('file'),name=result.cols.indexOf('qn');
  if(file<0||name<0||(!result.rows.length&&result.total!==0))return;
  const locations:{path:string;symbol:string}[]=[];
  for(const row of result.rows){
   if(!Array.isArray(row)||typeof row[file]!=='string'||typeof row[name]!=='string'||!row[name].startsWith(project+'.'))return;
   locations.push({path:row[file],symbol:row[name].split('.').at(-1)!});
  }
  return locations;
 }catch{
  // An absent, unreadable or slow graph leaves the existing deadline available for name discovery.
 }
}

export interface CodebaseMemoryIndexResult {status:'indexed'|'failed';project:string;workspace:string;ms:number;nodes?:number;reason?:string}

/** Build or refresh the exact workspace graph before a role starts. It never throws: a failure only means no graph. `ceilingMs` caps the call; it fails earlier only when it stops making progress. */
export async function refreshCodebaseMemoryIndex(executable:string,workspace:string,environment:NodeJS.ProcessEnv=process.env,ceilingMs?:number,
 runCommand:RunCommand=runCli,limits:CodebaseMemoryLimits=resolveCodebaseMemoryLimits()):Promise<CodebaseMemoryIndexResult>{
 const project=codebaseMemoryProjectId(workspace),started=performance.now(),ms=()=>Math.round(performance.now()-started);
 try{
  if(hasExportedGraph(workspace))throw Error(exportedGraphReason);
  const text=cliText((await runCommand(executable,['cli','--quiet','--json','index_repository',JSON.stringify({repo_path:resolve(workspace),name:project})],
   cliOptions(environment,limits,ceilingMs))).stdout);
  let nodes:number|undefined;try{const value=JSON.parse(text) as {nodes?:unknown};if(typeof value.nodes==='number')nodes=value.nodes;}catch{}
  return {status:'indexed',project,workspace:resolve(workspace),ms:ms(),...(nodes===undefined?{}:{nodes})};
 }catch(error){return {status:'failed',project,workspace:resolve(workspace),ms:ms(),reason:String(error)};}
}

/** Retire only the exact worktree graph, and keep indexing excluded through worktree removal. */
export async function retireCodebaseMemoryProject(executable:string,workspace:string,environment:NodeJS.ProcessEnv=process.env,
 runCommand:RunCommand=runCli,removeWorktree?:()=>Promise<unknown>,limits:CodebaseMemoryLimits=resolveCodebaseMemoryLimits()):Promise<'deleted'|'absent'|'preserved'|'failed'|'busy'>{
 return await withCodebaseMemoryProjectLock(workspace,environment,async()=>{
  const path=codebaseMemoryIndexLeasePath(codebaseMemoryCacheRoot(environment),codebaseMemoryProjectId(workspace));
  if(indexLeaseIsLive(path))return 'busy';
  const retire=async()=>{
   try{
    const observed=await observeCodebaseMemoryProject(executable,workspace,environment,runCommand,undefined,limits);
    if(observed.status==='absent')return 'absent';
    if(observed.status!=='present')return 'preserved';
    cliText((await runCommand(executable,['cli','--quiet','--json','delete_project',JSON.stringify({project:observed.project})],
     cliOptions(environment,limits))).stdout);
    return 'deleted';
   }catch{return 'failed';}
  };
  await removeWorktree?.();
  return retire();
 })??'busy';
}

export interface CodebaseMemoryListedProject {name?:string;root_path?:string}

/** Every stored graph, paged. Each page is one watched CLI call. */
export async function listCodebaseMemoryProjects(executable:string,environment:NodeJS.ProcessEnv,runCommand:RunCommand,
 limits:CodebaseMemoryLimits,remainingMs?:()=>number):Promise<CodebaseMemoryListedProject[]>{
 const projects:CodebaseMemoryListedProject[]=[];
 for(let page=0;;page++){
  if(page===200)throw Error('Codebase Memory project listing exceeded the bounded pagination limit');
  const text=cliText((await runCommand(executable,['cli','--quiet','--json','list_projects','--format','json','--limit','500','--offset',String(page*500)],
   cliOptions(environment,limits,remainingMs?.()))).stdout);
  const listing=JSON.parse(text) as {projects?:CodebaseMemoryListedProject[]};
  if(!Array.isArray(listing.projects)||listing.projects.length>500)throw Error('Codebase Memory project listing is incomplete');
  projects.push(...listing.projects);if(listing.projects.length<500)break;
 }
 return projects;
}

/** Whether the account cache already holds a graph for this exact workspace. A failed listing is retried before it is reported. */
export async function observeCodebaseMemoryProject(executable:string,workspace:string,environment:NodeJS.ProcessEnv=process.env,
 runCommand:RunCommand=runCli,remainingMs?:()=>number,limits:CodebaseMemoryLimits=resolveCodebaseMemoryLimits(),retryDelayMs=1000):Promise<CodebaseMemoryProjectObservation>{
 const project=codebaseMemoryProjectId(workspace);
 let projects:CodebaseMemoryListedProject[]|undefined;
 for(let attempt=1;!projects;attempt++){
  try{projects=await listCodebaseMemoryProjects(executable,environment,runCommand,limits,remainingMs);}
  catch(error){
   if(attempt>=limits.attempts)throw error;
   remainingMs?.();
   await new Promise(accept=>setTimeout(accept,retryDelayMs));
  }
 }
 const existing=projects.find(item=>item.name===project);
 if(!existing)return {project,workspace,status:'absent'};
 if(typeof existing.root_path!=='string')return {project,workspace,status:'root-mismatch'};
 const rootPath=resolve(existing.root_path);
 return {project,workspace,rootPath,status:rootPath.toLowerCase()===resolve(workspace).toLowerCase()?'present':'root-mismatch'};
}

export interface CodebaseMemoryGraphReport {total:number;bytes:number;orphans:{name:string;rootPath:string;bytes:number}[];orphanBytes:number}
const graphBytes=(cache:string,name:string)=>{try{return statSync(join(cache,name+'.db')).size;}catch{return 0;}};

/**
 * Factory-owned graphs whose worktree is gone. Conservative: the graph must carry the Factory's name for its own root, the root must be
 * missing on disk and lie inside a Factory state directory. Graphs a user made for other paths are never orphans.
 */
export async function inspectCodebaseMemoryGraphs(executable:string,states:string[],environment:NodeJS.ProcessEnv=process.env,
 runCommand:RunCommand=runCli,limits:CodebaseMemoryLimits=resolveCodebaseMemoryLimits()):Promise<CodebaseMemoryGraphReport>{
 const cache=codebaseMemoryCacheRoot(environment),projects=await listCodebaseMemoryProjects(executable,environment,runCommand,limits);
 const orphans:CodebaseMemoryGraphReport['orphans']=[];let bytes=0;
 for(const item of projects){
  if(typeof item.name!=='string')continue;
  const size=graphBytes(cache,item.name);bytes+=size;
  if(typeof item.root_path!=='string'||item.name!==codebaseMemoryProjectId(item.root_path))continue;
  const root=resolve(item.root_path);
  if(!existsSync(root)&&states.some(state=>insidePath(resolve(state),root)))orphans.push({name:item.name,rootPath:root,bytes:size});
 }
 return {total:projects.length,bytes,orphans,orphanBytes:orphans.reduce((sum,item)=>sum+item.bytes,0)};
}

/** Delete the orphaned graphs. A graph whose lease is held, or whose delete fails, stays for the next pass. */
export async function pruneCodebaseMemoryGraphs(executable:string,states:string[],environment:NodeJS.ProcessEnv=process.env,
 runCommand:RunCommand=runCli,limits:CodebaseMemoryLimits=resolveCodebaseMemoryLimits()):Promise<{deleted:string[];failed:string[];report:CodebaseMemoryGraphReport}>{
 const report=await inspectCodebaseMemoryGraphs(executable,states,environment,runCommand,limits),deleted:string[]=[],failed:string[]=[];
 for(const orphan of report.orphans){
  const outcome=await withCodebaseMemoryProjectLock(orphan.rootPath,environment,async()=>{
   if(indexLeaseIsLive(codebaseMemoryIndexLeasePath(codebaseMemoryCacheRoot(environment),orphan.name)))return 'busy';
   try{cliText((await runCommand(executable,['cli','--quiet','--json','delete_project',JSON.stringify({project:orphan.name})],cliOptions(environment,limits))).stdout);return 'deleted';}
   catch{return 'failed';}
  });
  if(outcome==='deleted')deleted.push(orphan.name);else failed.push(orphan.name);
 }
 return {deleted,failed,report};
}

/** The worker's graph state after the index attempt: a failed index withdraws the tools and says so in the brief, for every backend. */
export function admitIndexedCodebaseMemory(cli:CliBackend,memory:CodebaseMemoryStatus,index:{indexed:boolean;reason?:string},providerArgs:string[]):
 {memory:CodebaseMemoryStatus;providerArgs:string[]}{
 void cli;
 if(memory.status!=='ready'||index.indexed)return {memory,providerArgs};
 return {memory:{...memory,status:'degraded',reason:index.reason??'worktree graph indexing failed'},providerArgs:[]};
}
