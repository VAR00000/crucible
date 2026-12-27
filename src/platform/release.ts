import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,linkSync,lstatSync,mkdirSync,readdirSync,readFileSync,realpathSync,renameSync,rmdirSync,rmSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,relative,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {canonicalPath,distributionRoot,inside,knownInstallationStates,pathKey,samePath} from './installation-profile.ts';
import {factoryHome} from './state-home.ts';
import {installedGit} from './windows-long-paths.ts';
import {activationHeld} from './activation-marker.ts';
import {openReadOnlyDatabase} from './sqlite-read-only.ts';
import {releaseVersion,type ReleaseChannel} from '../contracts/release-version.ts';

export interface Release {
  id:string;
  version?:string;
  channel?:ReleaseChannel;
  updatedFrom?:string;
  commit:string;
  activatedAt:string;
  previous:string|null;
  changes:string[];
  databases?:ReleaseDatabase[];
  databaseBackup?:ReleaseBackup;
}

interface ReleaseDatabase {path:string; schema:string}
export interface ReleaseBackup {
  from:string;
  stamp:string;
  files:{path:string; present:boolean; schema?:string}[];
}

const backupStampPattern = /^(\d{4}-\d{2}-\d{2}T)(\d{2})-(\d{2})-(\d{2})(\.\d{3}Z)-[a-f0-9]{8}$/;
const backupPrefix = (file:string) => `${basename(file,'.sqlite')}-before-`;
export const releaseDatabasePaths = (state:string) => [join(state,'factory.sqlite'),join(state,'watcher','queue.sqlite')] as const;
export const releaseBackupDirectory = (state:string) => join(state,'backups');
export function releaseBackupPath(file:string,stamp:string):string {
  const directory = dirname(file);
  const state = basename(file)==='queue.sqlite' ? dirname(directory) : directory;
  return join(releaseBackupDirectory(state),`${backupPrefix(file)}${stamp}.sqlite`);
}

export const legacyCheckoutStates = (root:string) => [join(root,'.factory','state'),join(root,'.factory')]
  .filter(state=>releaseDatabasePaths(state).some(existsSync));

function checkBackupDirectory(state:string,directory:string) {
  if (samePath(state,directory) || inside(join(state,'watcher'),directory))
    throw Error(`Use a separate backups folder at ${directory}, outside the watcher directory.`);
}

export function checkReleaseLocations(root:string,states:readonly string[]):void {
  const checkoutPaths = [root,canonicalPath(root)];
  const inCheckout = (path:string) => inside(root,path) || checkoutPaths.some(checkout=>{
    const part = relative(checkout,path);
    return !isAbsolute(part) && part!=='..' && !part.startsWith('..'+sep);
  });
  for (const state of new Set(states)) {
    if (inCheckout(state)) throw Error(`State ${state} must be outside the checkout ${root}.`);
    const backups = releaseBackupDirectory(state);
    for (const directory of [backups,join(state,'watcher')])
      if (inCheckout(directory)) throw Error(`Database backup location ${directory} must be outside the checkout ${root}.`);
    checkBackupDirectory(state,backups);
  }
}

function* backupFiles(file:string,directory:string) {
  const prefix = backupPrefix(file);
  if (!existsSync(directory)) return;
  for (const entry of readdirSync(directory,{withFileTypes:true})) {
    if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith('.sqlite')) continue;
    const stamp = entry.name.slice(prefix.length,-'.sqlite'.length);
    if (backupStampPattern.test(stamp)) yield {name:entry.name,stamp};
  }
}

export function moveLegacyReleaseBackups(state:string):void {
  const directory = releaseBackupDirectory(state);
  for (const file of releaseDatabasePaths(state)) for (const {name} of backupFiles(file,dirname(file))) {
    checkBackupDirectory(state,directory);
    mkdirSync(directory,{recursive:true});
    const source = join(dirname(file),name), destination = join(directory,name);
    // Publish without replacing a backup. A retry can finish removing the original link.
    try { linkSync(source,destination); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code==='ENOENT' && !lstatSync(source,{throwIfNoEntry:false})) continue;
      if (code!=='EEXIST') throw Error(`Could not move the database backup at ${source} to ${destination}.`,{cause:error});
    }
    const old = lstatSync(source,{bigint:true,throwIfNoEntry:false});
    if (!old) continue;
    const saved = lstatSync(destination,{bigint:true,throwIfNoEntry:false});
    if (!old.isFile() || !saved?.isFile() || old.dev!==saved.dev || old.ino!==saved.ino)
      throw Error(`Conflicting database backup paths ${source} and ${destination}.`);
    try { unlinkSync(source); }
    catch (error) { if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error; }
  }
}

/** Older updaters left only timestamped files. Require a single backup set between the two recorded activations. */
export function legacyReleaseBackup(from:Release,to:Release,states:string[]):ReleaseBackup|undefined {
  if (to.previous!==from.id || (to.updatedFrom && from.version && to.updatedFrom!==from.version)) return;
  const start = Date.parse(from.activatedAt), end = Date.parse(to.activatedAt);
  if (!(start<end)) return;
  let snapshot:ReleaseBackup|undefined;
  for (const state of states) for (const file of releaseDatabasePaths(state)) {
    for (const {stamp} of backupFiles(file,releaseBackupDirectory(state))) {
      const time = Date.parse(stamp.replace(backupStampPattern,'$1$2:$3:$4$5'));
      if (!(time>=start && time<=end)) continue;
      if (snapshot && snapshot.stamp!==stamp) return;
      snapshot ??= {from:from.commit,stamp,files:[]};
      snapshot.files.push({path:pathKey(file),present:true});
    }
  }
  return snapshot;
}

export function releaseDatabaseSchema(file:string,{checkIntegrity=false,copied=false}={}):string {
  using database = openReadOnlyDatabase(file,copied);
  if (checkIntegrity && (database.prepare('PRAGMA page_count').get()?.page_count === 0 ||
      database.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok'))
    throw Error('SQLite integrity check failed for '+file+'.');
  const schema = database.prepare(`SELECT type, name, tbl_name, sql FROM main.sqlite_schema
    WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY type, name`).all();
  return createHash('sha256').update(JSON.stringify(schema)).digest('hex');
}

export function releaseDatabaseManifest(states:readonly string[],initialize?:(file:string)=>void):ReleaseDatabase[] {
  const files = new Map(states.flatMap(releaseDatabasePaths).filter(file=>statSync(file,{throwIfNoEntry:false}))
    .map(file=>[pathKey(file),file]));
  return [...files].sort(([a],[b])=>a.localeCompare(b)).map(([path,file])=>{
    initialize?.(file);
    return {path,schema:releaseDatabaseSchema(file)};
  });
}

export function activatedReleaseDatabaseManifest(root:string,states:readonly string[],env=process.env):ReleaseDatabase[] {
  const module = join(root,'src','release-database-recording.ts');
  // The activator may still have the departing release's migrations loaded after the checkout changes.
  if (existsSync(module)) {
    const output = execFileSync(process.execPath,['--input-type=module','--eval',`
      const {initializedReleaseDatabaseManifest} = await import(process.argv[1]);
      console.log(JSON.stringify(initializedReleaseDatabaseManifest(process.argv.slice(2))));
    `,'--',pathToFileURL(module).href,...states],{cwd:root,env,encoding:'utf8',windowsHide:true,timeout:60_000});
    return JSON.parse(output);
  }
  return releaseDatabaseManifest(states);
}

export function readPackageVersion(root=distributionRoot):string|undefined{
  try{
    const {version}=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
    return typeof version==='string'&&version?version:undefined;
  }catch{return undefined;}
}

export function packagedSourceCommit(root=distributionRoot):string|undefined{
  try{
    const {release}=JSON.parse(readFileSync(join(root,'dist','release.json'),'utf8'));
    return typeof release==='string'&&/^[a-f0-9]{40,64}$/.test(release)?release:undefined;
  }catch{return undefined;}
}

export function installedCommit(root=distributionRoot):string|undefined{
  if(existsSync(join(root,'.git'))){
    try{
      return execFileSync(installedGit(root),['rev-parse','--verify','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true,
        stdio:['ignore','pipe','ignore'],timeout:5000}).trim();
    }catch{/* Git may be unavailable. */}
  }
  return packagedSourceCommit(root);
}

export function formatVersion(version:string|undefined,commit?:string,activatedAt?:string):string{
  const details:string[]=[];
  if(commit)details.push('commit '+commit.slice(0,7));
  const timestamp=Date.parse(activatedAt??'');
  if(Number.isFinite(timestamp)){
    const utc=new Date(timestamp).toISOString().slice(0,16).replace('T',' ');
    details.push('activated '+utc+' UTC');
  }
  const label=version && (releaseVersion(version)?.version ?? version);
  return 'Crucible'+(label?' '+label:'')+(details.length?' ('+details.join(', ')+')':'');
}

export const releaseFile=(state:string)=>join(state,'releases.json');
const recoveredFile=(state:string)=>join(state,'releases.recovered.json');
export const releaseLock=(state:string)=>join(state,'release.lock');
const historyFile=(state:string)=>existsSync(recoveredFile(state))?recoveredFile(state):releaseFile(state);

function validBackup(backup:ReleaseBackup|null):boolean {
  return typeof backup?.from==='string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(backup.from)
    && typeof backup.stamp==='string' && backupStampPattern.test(backup.stamp)
    && Array.isArray(backup.files) && backup.files.every(file=>typeof file?.path==='string' && typeof file.present==='boolean'
      && (file.schema===undefined || typeof file.schema==='string' && /^[a-f0-9]{64}$/.test(file.schema)));
}

function readHistory(file:string):Release[]{
  const history:unknown=JSON.parse(readFileSync(file,'utf8'));
  if(!Array.isArray(history)||!history.every(entry=>entry&&typeof entry.id==='string'&&typeof entry.commit==='string'
    &&(entry.version===undefined||typeof entry.version==='string')
    &&(entry.channel===undefined||entry.channel==='stable'||entry.channel==='canary')
    &&(entry.updatedFrom===undefined||typeof entry.updatedFrom==='string')
    &&typeof entry.activatedAt==='string'&&(entry.previous===null||typeof entry.previous==='string')
    &&Array.isArray(entry.changes)&&entry.changes.every((change:unknown)=>typeof change==='string')
    &&(entry.databaseBackup===undefined||validBackup(entry.databaseBackup))
    &&(entry.databases===undefined||Array.isArray(entry.databases)&&entry.databases.every((database:ReleaseDatabase|null)=>
      typeof database?.path==='string'&&typeof database.schema==='string'&&/^[a-f0-9]{64}$/.test(database.schema)))))
    throw Error('Unsupported release history format');
  return history;
}

export function readReleaseHistory(state:string):Release[]{
  try{return readHistory(historyFile(state));}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
}

/** Custom project states can read the installation's release from its activation home. */
export function activeRelease(state:string,installationState?:string):Release|null{
  try{
    const local=readReleaseHistory(state).at(-1);
    if(local)return local;
    const app=process.env.LOCALAPPDATA;
    const home=installationState??process.env.CRUCIBLE_DEFAULT_STATE??(app?factoryHome(app):undefined);
    return home?readReleaseHistory(home).at(-1)??null:null;
  }catch{return null;}
}

/** A selected installation owns the channel even when a command serves a different project state. */
export function installationRelease(state:string):Release|null{
  return activeRelease(process.env.CRUCIBLE_DEFAULT_STATE??state);
}

/** The version that works for this state now: the activated release, or the package's own where none was activated. */
export const workingVersion=(state:string):string|undefined=>installationRelease(state)?.version??readPackageVersion();

function writeReleaseHistory(file:string,history:Release[]):void{
  const temporary=file+'.'+randomUUID()+'.tmp';
  try{
    writeFileSync(temporary,JSON.stringify(history,null,2)+'\n',{flag:'wx'});
    renameSync(temporary,file);
  }finally{rmSync(temporary,{force:true});}
}

function preserveHistory(file:string):string|undefined{
  const saved=file+'.'+randomUUID()+'.saved';
  try{renameSync(file,saved);return saved;}catch{return;}
}

/** Callers hold the state directory's activation lock. History failures never affect a running release. */
export function recordRelease(state:string,{version,channel,updatedFrom,commit,now,changes,databases,databaseBackup,once=false,print=console.warn}:{
  version?:string; channel?:ReleaseChannel; updatedFrom?:string; commit:string; now:()=>Date; changes:(prior?:Release)=>string[];
  databases?:ReleaseDatabase[]|(()=>ReleaseDatabase[]); databaseBackup?:ReleaseBackup; once?:boolean; print?:(line:string)=>void;
}):Release|undefined{
  let notice:string|undefined;
  try{
    let file=historyFile(state), history:Release[]=[];
    try{history=readHistory(file);}
    catch(error){
      if((error as NodeJS.ErrnoException).code==='ENOENT')notice='Started release history at '+file;
      else{
        const saved=preserveHistory(file);
        notice='Warning: release history preserved at '+(saved??file);
        if(!saved){
          if(file===recoveredFile(state))throw error;
          file=recoveredFile(state);
        }
      }
    }
    const prior=history.at(-1);
    const manifest=()=>typeof databases==='function'?databases():databases;
    let release:Release;
    if(once&&prior?.commit===commit){
      if ((!version||prior.version) && (!channel||prior.channel===channel) && (!databases||prior.databases) &&
          (!databaseBackup||prior.databaseBackup)) return prior;
      release={...prior,version:version??prior.version,channel:channel??prior.channel,updatedFrom:updatedFrom??prior.updatedFrom,
        databases:prior.databases??manifest(),databaseBackup:prior.databaseBackup??databaseBackup};
      history[history.length-1]=release;
    }else{
      const activatedAt=now().toISOString(),day=activatedAt.slice(0,10).replaceAll('-','.');
      const used=new Set(history.map(entry=>entry.id));
      let id=day;
      for(let number=2;used.has(id);number++)id=day+'.'+number;
      release={id,version,channel:channel??prior?.channel,updatedFrom,commit,activatedAt,previous:prior?.id??null,
        changes:changes(prior),databases:manifest(),databaseBackup};
      history.push(release);
    }
    try{writeReleaseHistory(file,history);}
    catch(error){
      if(file===recoveredFile(state))throw error;
      // A file held open by another process can reject both replacement and rename.
      const saved=preserveHistory(file),replacement=saved?file:recoveredFile(state);
      writeReleaseHistory(replacement,history);
      notice='Warning: release history preserved at '+(saved??file)+' and continued at '+replacement;
    }
    return release;
  }catch(error){
    notice='Warning: release history could not be recorded. '+(error instanceof Error?error.message:String(error));
  }finally{if(notice)releaseNotice(print,notice);}
}

function releaseNotice(print:(line:string)=>void,message:string):void{
  try{print(message.replace(/\s*\r?\n\s*/g,' '));}catch{/* Release recording is advisory. */}
}

export function recordInstalledRelease(state:string,options:Parameters<typeof recordRelease>[1]):Release|undefined{
  const {print=console.warn}=options;
  const lock=releaseLock(state);
  try{mkdirSync(lock);}
  catch(error){
    if((error as NodeJS.ErrnoException).code!=='EEXIST')releaseNotice(print,'Warning: release history lock could not be acquired. '+lock);
    return;
  }
  try{return recordRelease(state,{...options,once:true});}
  finally{
    try{rmdirSync(lock);}catch{releaseNotice(print,'Warning: release history lock could not be released. '+lock);}
  }
}

/** A dashboard started by a preceding activator can record the release once its listener is up. */
export function recordStartedRelease(root:string,state:string,print:(line:string)=>void):boolean{
  const git=(...args:string[])=>execFileSync(installedGit(root),args,{cwd:root,encoding:'utf8',windowsHide:true,
    stdio:['ignore','pipe','ignore'],timeout:5000}).trim();
  const samePath=(left:string,right:string)=>{
    const a=realpathSync.native(left),b=realpathSync.native(right);
    return process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
  };
  const local=process.env.LOCALAPPDATA;
  let commit:string, home:string;
  try{
    const selected=process.env.CRUCIBLE_DEFAULT_STATE??(local?factoryHome(local):undefined);
    if(!selected||!samePath(state,selected))return true;
    home=selected;
    if(activationHeld(root)||existsSync(releaseLock(home)))return false;
    if(git('branch','--show-current')!=='main')return true;
    commit=git('rev-parse','HEAD');
  }catch{return true;}
  const release=recordInstalledRelease(home,{version:readPackageVersion(root),commit,print,
    databases:()=>activatedReleaseDatabaseManifest(root,[home,...knownInstallationStates(root)]),now:()=>{
    try{
      const reflog=git('reflog','-1','--date=iso-strict','--format=%gD%x09%gs','HEAD');
      const activated=/^HEAD@\{([^}]+)\}\tmerge .*: Fast-forward$/.exec(reflog);
      if(activated)return new Date(activated[1]!);
    }catch{/* An installation may have no reflog. */}
    return new Date();
  },changes:prior=>{
    try{return git('log','-10','--format=%s',prior?prior.commit+'..'+commit:commit).split(/\r?\n/).filter(Boolean);}
    catch{return [];}
  }});
  return !!release;
}
