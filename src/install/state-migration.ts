import {execFileSync} from 'node:child_process';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,renameSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {processIdentity} from '../platform/process-identity.ts';
import {join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {dashboardCredentials,legacyDashboardCredentials} from '../platform/dashboard-auth.ts';
import {assertSameHome,LEGACY_STATE_DIRECTORY,STATE_DIRECTORY,STATE_IDENTITY_FILE,StateHomeConflict} from '../platform/state-home.ts';
import {windowsPowerShellEnvironment} from '../platform/windows-powershell.ts';

export interface StateMigrationChecks {
 /** Goals of the old state whose Temporal workflows are still open; throws when that cannot be verified. */
 runningGoals(state:string):Promise<{workflowId:string}[]>;
 /** Factory processes that use the old state directory, described for the owner. */
 processes(state:string):Promise<string[]>|string[];
}

export interface StateMigrationResult {
 /** current: crucible already exists; fresh: neither exists; migrated: moved now; legacy: the old directory stays in use. */
 status:'current'|'fresh'|'migrated'|'legacy';
 state:string;
 reason?:string;
 warnings:string[];
}

const pathKey=(path:string)=>process.platform==='win32'?resolve(path).toLowerCase():resolve(path);
const under=(path:string,root:string)=>pathKey(path)===pathKey(root)||pathKey(path).startsWith(pathKey(root)+sep);
const git=(cwd:string,...args:string[])=>execFileSync('git',args,{cwd,env:projectGitEnvironment(),encoding:'utf8',windowsHide:true,timeout:30_000,stdio:['ignore','pipe','pipe']});

/** Repositories registered in a state, read before it moves. */
function registeredRepositories(state:string):string[]{
 const file=join(state,'factory.sqlite');
 if(!existsSync(file))return [];
 const database=new DatabaseSync(file,{readOnly:true});
 try{
  const rows=database.prepare('SELECT document FROM projects').all();
  return [...new Set(rows.map(row=>(JSON.parse(String(row.document)) as {repo?:unknown}).repo).filter((repo):repo is string=>typeof repo==='string'))];
 }catch{return [];}
 finally{database.close();}
}

/** Linked worktrees of each registered repository that Git still names under one of the old roots, relative to that root. */
function stateWorktrees(store:string,roots:string[],listingWarnings:string[]):{repo:string;paths:string[]}[]{
 const found:{repo:string;paths:string[]}[]=[];
 for(const repo of registeredRepositories(store)){
  let listing:string;
  try{listing=git(repo,'worktree','list','--porcelain');}
  catch(error){
   listingWarnings.push(`git worktree list in ${repo} failed; the next migration run will retry it (${String(error)})`);
   continue;
  }
  const paths=listing.split(/\r?\n/).filter(line=>line.startsWith('worktree ')).map(line=>resolve(line.slice(9))).flatMap(path=>{
   const root=roots.find(root=>under(path,root));
   return root&&pathKey(path)!==pathKey(root)?[path.slice(resolve(root).length+1)]:[];
  });
  if(paths.length)found.push({repo,paths});
 }
 return found;
}

interface MigrationMarker {legacy:string;from:string;migratedAt?:string;complete?:boolean;worktreeListingWarnings?:string[]}
function readMarker(directory:string):MigrationMarker|undefined{
 try{
  const value=JSON.parse(readFileSync(join(directory,STATE_IDENTITY_FILE),'utf8'));
  return typeof value?.legacy==='string'&&typeof value.from==='string'?value:undefined;
 }catch{return undefined;}
}
const writeMarker=(directory:string,marker:MigrationMarker)=>
 writeFileSync(join(directory,STATE_IDENTITY_FILE),JSON.stringify(marker,null,2)+'\n');
const lstat=(path:string)=>{try{return lstatSync(path);}catch{return undefined;}};

export function stateMigrationListingWarnings(localAppData:string):string[]{
 const marker=readMarker(join(localAppData,STATE_DIRECTORY));
 return !marker?.complete&&Array.isArray(marker?.worktreeListingWarnings)
  ?marker.worktreeListingWarnings.filter(warning=>typeof warning==='string'):[];
}

/**
 * Moves %LOCALAPPDATA%\herdr-factory to %LOCALAPPDATA%\crucible once, on the first start that finds only the old one.
 * Refuses while a goal of the old state is open or a Factory process uses it, and then keeps using the old directory.
 * The move is a single directory rename on the same volume; the old path becomes a junction to the new one, so every
 * absolute path recorded in the store, in Temporal histories and in Git keeps resolving. The state keeps its old identity
 * (state-identity.json), so repository ownership records, task queues and dashboard sessions stay valid. Registered
 * worktrees are repaired to the new path and the dashboard credential directory takes the Crucible name.
 * If the rename or the junction fails, everything stays in the old directory, which remains in use. A move that stopped
 * after the rename is finished from the marker it carries; two homes that are not one moved state are refused.
 */
export async function migrateStateHome(localAppData:string,checks:StateMigrationChecks,options:MoveOptions={}):Promise<StateMigrationResult>{
 const current=join(localAppData,STATE_DIRECTORY),legacy=join(localAppData,LEGACY_STATE_DIRECTORY);
 if(existsSync(current)){
  const marker=readMarker(current);
  if(!marker||marker.complete){assertSameHome(current,legacy);return {status:'current',state:current,warnings:[]};}
 }else if(!lstat(legacy))return {status:'fresh',state:current,warnings:[]};
 // One mover at a time: a second start would otherwise pass preflight too and undo the winner's marker.
 const lock=join(localAppData,MIGRATION_LOCK),holder=takeLock(lock);
 if(holder!==undefined){
  const state=existsSync(current)?current:legacy;
  return {status:state===current?'current':'legacy',state,reason:`another start is moving it (PID ${holder})`,warnings:[]};
 }
 try{return await moveHome(localAppData,checks,options);}
 finally{rmSync(lock,{recursive:true,force:true});}
}

type MoveOptions={rename?:(from:string,to:string)=>void;link?:(target:string,path:string)=>void};
const MIGRATION_LOCK='crucible-migration.lock';
/** Takes the migration lock, replacing one whose holder process is gone; returns the live holder's PID when it is held. */
function takeLock(lock:string):number|undefined{
 for(let attempt=0;attempt<2;attempt++){
  try{
   mkdirSync(lock);
   writeFileSync(join(lock,'owner.json'),JSON.stringify({pid:process.pid,identity:processIdentity(process.pid)}));
   return;
  }catch(error){
   if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
   let owner:{pid?:unknown;identity?:unknown}={};
   try{owner=JSON.parse(readFileSync(join(lock,'owner.json'),'utf8'));}catch{/* Being written, or left by a crash. */}
   const alive=typeof owner.pid==='number'&&typeof owner.identity==='string'&&processIdentity(owner.pid)===owner.identity;
   if(alive)return owner.pid as number;
   if(!owner.pid&&Date.now()-statSync(lock).mtimeMs<10_000)return -1;// Just created by another start.
   rmSync(lock,{recursive:true,force:true});
  }
 }
 return -1;
}

async function moveHome(localAppData:string,checks:StateMigrationChecks,{
 rename=renameSync,link=(target:string,path:string)=>symlinkSync(target,path,'junction'),
}:MoveOptions):Promise<StateMigrationResult>{
 const current=join(localAppData,STATE_DIRECTORY),legacy=join(localAppData,LEGACY_STATE_DIRECTORY),warnings:string[]=[];
 if(existsSync(current)){
  const marker=readMarker(current);
  if(!marker||marker.complete){assertSameHome(current,legacy);return {status:'current',state:current,warnings};}
  // Interrupted after the rename: the old path may be missing, or already the junction.
  if(lstat(legacy))assertSameHome(current,legacy);
  else{
   try{link(current,legacy);}
   catch(error){
    warnings.push(`The old path ${legacy} could not be linked to ${current} (${String(error)}); paths recorded under it do not resolve until it is. It is tried again on the next start.`);
    return {status:'migrated',state:current,warnings};
   }
  }
  return finish(localAppData,current,legacy,marker,rename,warnings);
 }
 const old=lstat(legacy);
 if(!old)return {status:'fresh',state:current,warnings};
 const stay=(reason:string):StateMigrationResult=>({status:'legacy',state:legacy,reason,warnings});
 if(old.isSymbolicLink())return stay(`${legacy} is a link without ${current}`);
 let goals:{workflowId:string}[];
 try{goals=await checks.runningGoals(legacy);}
 catch(error){return stay(`running goals could not be verified (${error instanceof Error?error.message:String(error)})`);}
 if(goals.length)return stay(`${goals.length} goal(s) still running: ${goals.map(goal=>goal.workflowId).join(', ')}`);
 const processes=await checks.processes(legacy);
 if(processes.length)return stay(`Factory processes still use it: ${processes.join('; ')}`);

 let marker:MigrationMarker;
 try{
  marker={legacy:realpathSync.native(legacy),from:resolve(legacy),migratedAt:new Date().toISOString()};
  writeMarker(legacy,marker);
 }catch(error){return stay(`it could not be prepared for the move (${String(error)})`);}
 const unmark=()=>{try{rmSync(join(legacy,STATE_IDENTITY_FILE),{force:true});}catch{/* The marker names the directory's own identity. */}};
 try{rename(legacy,current);}
 catch(error){
  unmark();
  if(existsSync(current)&&!existsSync(legacy))return {status:'current',state:current,warnings};// Another start moved it first.
  return stay(`it could not be moved (${(error as NodeJS.ErrnoException).code??String(error)})`);
 }
 try{link(current,legacy);}
 catch(error){
  try{rename(current,legacy);}
  catch(back){
   warnings.push(`The old path ${legacy} could not be linked (${String(error)}) nor restored (${String(back)}); paths recorded under it do not resolve until it is. It is tried again on the next start.`);
   return {status:'migrated',state:current,warnings};
  }
  unmark();
  return stay(`the old path could not be linked to the new one (${(error as NodeJS.ErrnoException).code??String(error)})`);
 }
 return finish(localAppData,current,legacy,marker,rename,warnings);
}

/** After the junction exists: repair worktree registrations, rename the credential directory, mark the move complete. */
function finish(localAppData:string,current:string,legacy:string,marker:MigrationMarker,rename:(from:string,to:string)=>void,warnings:string[]):StateMigrationResult{
 const listingWarnings:string[]=[];
 const worktrees=stateWorktrees(current,[marker.from,marker.legacy],listingWarnings);
 warnings.push(...listingWarnings);
 let incomplete=false;
 for(const {repo,paths} of worktrees){
  const moved=paths.map(path=>join(current,path)).filter(path=>existsSync(path));
  if(!moved.length)continue;
  try{git(repo,'worktree','repair',...moved);}
  catch(error){incomplete=true;warnings.push(`git worktree repair in ${repo} failed; its worktrees stay registered under ${legacy} until the next start retries (${String(error)})`);}
 }
 const oldCredentials=legacyDashboardCredentials(current,localAppData),newCredentials=dashboardCredentials(current,localAppData);
 if(existsSync(oldCredentials)&&newCredentials===oldCredentials){
  const target=join(localAppData,'crucible-'+oldCredentials.slice(join(localAppData,'herdr-factory-').length));
  try{rename(oldCredentials,target);}
  catch(error){warnings.push(`The dashboard credential directory stays at ${oldCredentials} (${String(error)}); it is still read there.`);}
 }
 writeMarker(current,{...marker,complete:!incomplete&&!listingWarnings.length,
  worktreeListingWarnings:listingWarnings.length?listingWarnings:undefined});
 return {status:'migrated',state:current,warnings};
}

const factoryRoot=new URL(import.meta.url.endsWith('.ts')?'../../':'../../../',import.meta.url);
type InstallationProcess={kind:string;state:string;pid:number;name?:string};
/** The checks the CLI and `npm run migrate-state` use: Temporal for open goals, the Windows process list for users of the directory. */
export function stateMigrationChecks({self=process.pid,inspect,naming=processesNaming}:{
 /** The process asking: the starting CLI is never a reason to refuse its own migration. */
 self?:number;
 inspect?:(root:string,state:string)=>InstallationProcess[]|Promise<InstallationProcess[]>;
 naming?:(state:string)=>{pid:number;name:string}[];
}={}):StateMigrationChecks{
 const activation=()=>import(new URL('scripts/activate.mjs',factoryRoot).href) as Promise<{
  runningGoals(states:string[]):Promise<{workflowId:string}[]>;
  inspectInstallation(root:string,defaultState:string):InstallationProcess[];
 }>;
 const installation=inspect??(async(root:string,state:string)=>(await activation()).inspectInstallation(root,state));
 return {
  runningGoals:async state=>(await activation()).runningGoals([state]),
  processes:async state=>{
   if(process.platform!=='win32'&&!inspect)return [];
   const own=(await installation(fileURLToPath(factoryRoot),state))
    .filter(item=>item.pid!==self&&pathKey(item.state)===pathKey(state)).map(item=>`${item.name??item.kind} (PID ${item.pid})`);
   const named=naming(state).filter(item=>item.pid!==self).map(item=>`${item.name} (PID ${item.pid})`);
   return [...new Set([...own,...named])];
  },
 };
}

/** Any process whose command line names the directory: workers, launchers, dashboards and CLIs of every checkout. */
function processesNaming(state:string):{pid:number;name:string}[]{
 const powershell=join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const script=`$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$pattern=[regex]::Escape($env:HF_MIGRATION_STATE)+'(?=$|[\\\\/"\\s])'
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and [regex]::IsMatch($_.CommandLine,$pattern,'IgnoreCase') } | ForEach-Object { "$($_.ProcessId) $($_.Name)" }`;
 const output=execFileSync(powershell,['-NoProfile','-NonInteractive','-Command',script],
  {encoding:'utf8',windowsHide:true,timeout:20_000,env:windowsPowerShellEnvironment({...process.env,HF_MIGRATION_STATE:resolve(state)})});
 return output.split(/\r?\n/).map(line=>/^(\d+) (.+)$/.exec(line.trim())).filter(match=>match!==null).map(match=>({pid:Number(match[1]),name:match[2]!}));
}

/** Resolves the default state for a start, migrating the old home first when that is safe; prints why it was not. */
export async function startupStateHome(localAppData:string,report:(line:string)=>void=line=>console.error(line)):Promise<string>{
 const current=join(localAppData,STATE_DIRECTORY),legacy=join(localAppData,LEGACY_STATE_DIRECTORY);
 let result:StateMigrationResult;
 try{result=await migrateStateHome(localAppData,stateMigrationChecks());}
 catch(error){
  if(error instanceof StateHomeConflict)throw error;
  result={status:'legacy',state:legacy,reason:String(error),warnings:[]};
 }
 if(result.status==='migrated')report(`Moved the Factory state to ${result.state} (Herdr Factory is now Crucible); ${legacy} links to it.`);
 if(result.status==='legacy')report(`Crucible keeps using ${legacy}: ${result.reason}. It moves to ${current} on a later start, or run npm run migrate-state.`);
 for(const warning of result.warnings)report('Warning: '+warning);
 return result.state;
}

