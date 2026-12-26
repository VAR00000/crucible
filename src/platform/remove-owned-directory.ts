import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,readdirSync,realpathSync,rmdirSync,unlinkSync} from 'node:fs';
import {dirname,isAbsolute,join,relative,resolve,sep,toNamespacedPath} from 'node:path';
import {canonicalPath,samePath} from './path-identity.ts';
import {projectGitEnvironment} from './project-git-environment.ts';
import {installedGit} from './windows-long-paths.ts';
import {removeWindowsDirectory,removeWindowsDirectorySync,windowsCleanupCommand,withWindowsCleanupGuard} from './windows-job.ts';

const identityOf=(entry:ReturnType<typeof entryAt>)=>entry&&`${entry.dev}:${entry.ino}:${entry.birthtimeNs}`;
const entryAt=(path:string)=>lstatSync(toNamespacedPath(path),{bigint:true,throwIfNoEntry:false});
const changedDuringCleanup='Worktree changed during cleanup';

function manifestEntry(entry:NonNullable<ReturnType<typeof entryAt>>):string{
 const identity=identityOf(entry);
 if(entry.isDirectory())return `d:${identity}`;
 if(entry.isFile()||entry.isSymbolicLink())
  return `${entry.isFile()?'f':'l'}:${identity}:${entry.mtimeNs}:${entry.ctimeNs}`;
 throw Error(changedDuringCleanup);
}

export function checkoutManifest(path:string):Map<string,string>{
 const entries=new Map<string,string>();
 const visit=(directory:string,prefix:string)=>{
  for(const name of readdirSync(toNamespacedPath(directory))){
   const child=join(directory,name),key=prefix+name,entry=entryAt(child);
   if(!entry)throw Error(changedDuringCleanup);
   entries.set(key,manifestEntry(entry));
   if(entry.isDirectory())visit(child,key+'/');
  }
 };
 visit(path,'');
 return entries;
}

export function ownedDirectoryIdentity(path:string):string|undefined{
 const entry=entryAt(path);
 if(entry&&!entry.isDirectory())throw Error(`Cleanup directory changed ownership or is a reparse point: ${path}`);
 return identityOf(entry);
}

function ownedLocation(state:string,path:string){
 const absolute=resolve(path),boundary=realpathSync.native(state);
 // Canonicalize the state's own alias. Preserve the components below it so the native walk can reject links there.
 for(const root of [resolve(state),boundary]){
  const child=relative(root,absolute);
  if(contained(child))return join(boundary,child);
 }
 // Git can retain another spelling of the same state root, including a Windows short name.
 for(let parent=dirname(absolute);parent!==dirname(parent);parent=dirname(parent)){
  if(samePath(boundary,parent))return join(boundary,relative(parent,absolute));
 }
 throw Error(`Cleanup path is outside this Crucible state: ${path}`);
}

const contained=(child:string)=>!!child&&child!=='..'&&!child.startsWith('..'+sep)&&!isAbsolute(child);
function directoryCommand(operation:string,state:string,location:string,identity:string){
 const boundary=realpathSync.native(state);
 const child=relative(boundary,location);
 const origin=ownedDirectoryIdentity(boundary);
 if(!origin||!contained(child))throw Error('Cleanup is outside its bound directory');
 return [operation,child,identity,toNamespacedPath(boundary),origin];
}

const localLocks=new Set<string>();
export type CheckoutRemoval=(identity:string,registration?:{repo:string;record:string[];manifest?:Map<string,string>})=>Promise<number>;

export async function withCheckoutRemovalLock<T>(state:string,path:string,action:(remove:CheckoutRemoval)=>Promise<T>):Promise<T|'busy'>{
 const location=ownedLocation(state,path);
 if(process.platform==='win32'){
  const key=createHash('sha256').update(canonicalPath(location)).digest('hex');
  return withWindowsCleanupGuard(['checkout-lock',key],send=>action((identity,registration)=>{
   const manifest=registration?.manifest;
   const command=directoryCommand(manifest?'remove-checkout':'remove-empty-directory',state,location,identity);
   if(registration){
    command.push(registration.repo,registration.record.join('\0'));
    if(manifest)command.push([...manifest].flat().join('\0'));
   }
   return send(command);
  }));
 }
 if(localLocks.has(location))return 'busy';
 localLocks.add(location);
 try{
  return await action(async(identity,registration)=>{
   assertPlainAncestors(state,location);
   if(registration)checkCheckoutRegistration(registration.repo,registration.record);
   if(registration?.manifest)return removePortable(location,identity,registration.manifest);
   if(ownedDirectoryIdentity(location)!==identity)throw Error('Cleanup directory changed ownership');
   rmdirSync(location);
   return 0;
  });
 }finally{localLocks.delete(location);}
}

/** Deny Git's backlink read so it stops before reaching its pathname-based removal. */
export async function guardedWindowsWorktreeRemove(state:string,path:string,identity:string,repo:string,registeredPath:string,locked:boolean):Promise<void>{
 const location=ownedLocation(state,path);
 await windowsCleanupCommand([...directoryCommand('guarded-worktree-remove',state,location,identity),repo,registeredPath,String(locked)]);
}

/**
 * The portable counterpart of the native helper's traversal: the state boundary and every directory below it on the way
 * to the target must be plain directories, so a link swapped in above the target cannot redirect the removal.
 */
function assertPlainAncestors(state:string,location:string):void{
 const boundary=realpathSync.native(state),child=relative(boundary,location);
 if(!contained(child))throw Error('Cleanup is outside its bound directory');
 let current=boundary;
 for(const part of [''].concat(child.split(sep).slice(0,-1))){
  current=part?join(current,part):current;
  const entry=entryAt(current);
  if(!entry?.isDirectory())throw Error(`Cleanup directory changed ownership or is a reparse point: ${current}`);
 }
}

/** As the native helper does, delete a checkout only while Git still holds exactly the registration that was verified. */
function checkCheckoutRegistration(repo:string,expected:string[]):void{
 let output:string;
 try{
  output=execFileSync(installedGit(repo),['worktree','list','--porcelain','-z'],
   {cwd:repo,encoding:'utf8',env:projectGitEnvironment(),timeout:60000,windowsHide:true,stdio:['ignore','pipe','pipe']});
 }catch(error){throw Error('Cannot verify Git worktree registration: '+(error as Error).message);}
 const path=expected[0]!,wanted=expected.join('\0');
 for(const record of output.split('\0\0').filter(Boolean)){
  if(!record.startsWith(path+'\0')&&record!==path)continue;
  if(record===wanted)return;
  if(record.split('\0').some(field=>field==='locked'||field.startsWith('locked ')))throw Error('Worktree registration is locked');
  break;
 }
 throw Error(changedDuringCleanup+': Git registration changed');
}

function removePortable(path:string,expected:string,manifest?:Map<string,string>):number{
 const visit=(location:string,identity:string,key:string):number=>{
  const entry=entryAt(location);
  if(!entry||identityOf(entry)!==identity)throw Error(`Cleanup entry changed ownership: ${location}`);
  if(manifest&&key&&manifest.get(key)!==manifestEntry(entry))throw Error(changedDuringCleanup);
  let bytes=entry.isFile()?Number(entry.size):0;
  if(entry.isDirectory()){
   const children=readdirSync(location).sort((a,b)=>Number(a==='.git')-Number(b==='.git'));
   for(const child of children){
    if(identityOf(entryAt(location))!==identity)throw Error(`Cleanup directory changed ownership: ${location}`);
    const childPath=join(location,child),childIdentity=identityOf(entryAt(childPath));
    if(childIdentity)bytes+=visit(childPath,childIdentity,key?key+'/'+child:child);
   }
  }
  if(identityOf(entryAt(location))!==identity)throw Error(`Cleanup entry changed ownership: ${location}`);
  if(entry.isDirectory())rmdirSync(location);
  else unlinkSync(location);
  return bytes;
 };
 return visit(path,expected,'');
}

/** Bind the root and every traversed entry to its identity. Links are only unlinked. */
export async function removeOwnedDirectory(state:string,path:string,expectedIdentity?:string):Promise<number>{
 const identity=ownedDirectoryIdentity(path);
 if(expectedIdentity!==undefined&&expectedIdentity!==identity)throw Error('Cleanup directory changed ownership');
 if(!identity)return 0;
 const location=ownedLocation(state,path);
 if(process.platform==='win32')return removeWindowsDirectory(directoryCommand('remove-directory',state,location,identity));
 assertPlainAncestors(state,location);
 return removePortable(location,identity);
}

/** Synchronous cleanup for the instruction snapshot publisher's small staging tree. */
export function removeOwnedDirectorySync(state:string,path:string):void{
 const identity=ownedDirectoryIdentity(path);
 if(!identity)return;
 const location=ownedLocation(state,path);
 if(process.platform==='win32')removeWindowsDirectorySync(directoryCommand('remove-directory',state,location,identity));
 else{assertPlainAncestors(state,location);removePortable(location,identity);}
}
