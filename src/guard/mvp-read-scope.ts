import {lstatSync,readdirSync,realpathSync,statSync} from 'node:fs';
import {dirname,isAbsolute,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {instructionRoot,rolePromptsDirectory} from '../contracts/engineering-skills.ts';
import type {ReadSources} from '../contracts/invocation.ts';
export type {ReadSources} from '../contracts/invocation.ts';

const windows=process.platform==='win32';
const drivePath=/^[a-z]:[\\/]/i;
const deviceName=/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:\s*\.|$)/i;
// All of src/ (or dist/src/), the folder above this module's.
const localToolDirectory=dirname(dirname(fileURLToPath(import.meta.url)));
const installedReadDirectories=['src',rolePromptsDirectory,'skills/worker','skills/superagent','skills/third-party'];

export class ReadScopeError extends Error {
 readonly path:string|undefined;
 readonly rule:string;
 constructor(path:string|undefined,rule:string){
  super(path===undefined?'Read scope requires '+rule:'Read target '+JSON.stringify(path)+' '+rule);
  this.path=path;
  this.rule=rule;
 }
}

/** The command names commits that are not part of the assignment. Somebody can bring them in, so it is no fault of Crucible. */
export class RevisionRefused extends ReadScopeError {}

function literalSyntax(path:string){
 if(!path.trim()||path.startsWith('~')||/[\x00-\x1f\x7f*?]/.test(path))
  throw new ReadScopeError(path,'must name a literal filesystem path');
 if(!windows)return;
 if(/^[\\/]/.test(path))
  throw new ReadScopeError(path,'must use a relative path or a local drive path. UNC, device and drive-root-relative paths are refused');
 const parts=(drivePath.test(path)?path.slice(3):path).split(/[\\/]/);
 if(parts.some(part=>/[:<>"|]/.test(part)))
  throw new ReadScopeError(path,'must use the local filesystem without drive-relative paths, provider paths or alternate data streams');
 if(parts.some(part=>part!=='.'&&part!=='..'&&(/[. ]$/.test(part)||deviceName.test(part))))
  throw new ReadScopeError(path,'must use unambiguous Windows filenames without device names or trailing dots or spaces');
}

function realLocation(path:string){
 let real=realpathSync.native(path);
 // libuv can return extended-length drive paths. Only the canonical result may use this spelling.
 if(windows&&/^\\\\\?\\[a-z]:\\/i.test(real))real=real.slice(4);
 if(windows&&!drivePath.test(real))throw new ReadScopeError(path,'resolves outside the local filesystem');
 return real;
}

const inside=(root:string,path:string)=>path===root||path.startsWith(root.endsWith(sep)?root:root+sep);
const missing=(error:unknown)=>(error as NodeJS.ErrnoException).code==='ENOENT';

function location(cwd:string,path:string,allowMissing=false){
 literalSyntax(path);
 let target=resolve(cwd,path);
 const parts=path.split(windows?/[\\/]/:/\//);
 // Some callers normalize ".." before opening and others walk through a link first.
 for(let index=0;index<parts.length;index++){
  if(parts[index]!=='..'||!index||parts[index-1]==='..')continue;
  const prefix=resolve(cwd,parts.slice(0,index).join(sep));
  try{
   if(realLocation(dirname(prefix))===dirname(realLocation(prefix)))continue;
  }catch{
   // Cause left out: an agent reads this refusal, and how the path fails to resolve would tell it about files it may not see.
   throw new ReadScopeError(path,'uses parent traversal through an unresolved directory');
  }
  throw new ReadScopeError(path,'uses parent traversal through a filesystem alias');
 }
 const suffix:string[]=[];
 for(;;){
  try{
   const real=realLocation(target);
   if(suffix.length&&!statSync(real).isDirectory())throw new ReadScopeError(path,'does not have an existing directory ancestor');
   return resolve(real,...suffix);
  }catch(error){
   if(error instanceof ReadScopeError)throw error;
   if(!allowMissing||!missing(error))throw new ReadScopeError(path,'cannot be resolved to an existing local path');
   // A dangling link is an existing entry and does not have a safe missing-path interpretation.
   try{lstatSync(target);throw new ReadScopeError(path,'cannot be resolved through a dangling filesystem link');}
   catch(error){if(!missing(error))throw error;}
   const parent=dirname(target);
   if(parent===target)throw new ReadScopeError(path,'cannot be resolved to a local path');
   suffix.unshift(target.slice(parent.endsWith(sep)?parent.length:parent.length+1));
   target=parent;
  }
 }
}

export interface ReadGrants {
 workspace:string;
 invocation:string;
 instructions:string;
 providerExecutable?:string;
 sources?:ReadSources;
}

export function captureReadGrants(cwd:string,invocation:string,instructions:string,executable:string,sources?:ReadSources):ReadGrants{
 const capture=(paths:string[],isDirectory:boolean)=>[...new Set(paths.flatMap(path=>{
  if(!isAbsolute(path))return [];
  try{
   const real=realLocation(path),stat=statSync(real);
   return (isDirectory?stat.isDirectory():stat.isFile())?[real]:[];
  }catch(error){if(missing(error))return [];throw error;}
 }))];
 return {workspace:realLocation(cwd),invocation:realLocation(invocation),instructions:realLocation(instructions),
  ...(isAbsolute(executable)?{providerExecutable:realLocation(executable)}:{}),
  ...(sources?{sources:{directories:capture(sources.directories??[],true),files:capture(sources.files??[],false)}}:{})};
}

const unverified=(path:string,workspaceOnly=false)=>new ReadScopeError(path,workspaceOnly
 ?'cannot be verified within the assigned worktree':'cannot be verified within the assigned worktree and explicit read grants');

function checkLinkCount(path:string,stat:ReturnType<typeof statSync>){
 if(stat?.isFile()&&stat.nlink>1)throw new ReadScopeError(path,'is a linked file');
}

const gitMetadata=(path:string)=>path.split(sep).some(part=>part.toLowerCase()==='.git');

/** Grant directories and individual files by canonical name. */
export class ReadScope {
 readonly assignedCwd:string;
 readonly workspace:string;
 private readonly directories:string[];
 private readonly files:string[];
 private readonly checked=new Set<string>();
 private visited=0;
 private readonly deadline=Date.now()+2500;

 constructor(cwd:string,instructions?:string,grants?:ReadGrants,legacyInvocation?:string){
  this.assignedCwd=resolve(cwd);
  this.workspace=realLocation(cwd);
  if(instructions===undefined){
   this.directories=[this.workspace];
   this.files=[];
   return;
  }
  if(grants&&(grants.workspace!==this.workspace||grants.instructions!==realLocation(instructions)))
   throw new ReadScopeError(cwd,'has changed since the invocation was bound');
  const installation=realLocation(instructionRoot());
  const installedDirectories=installedReadDirectories.map(path=>resolve(installation,path));
  this.directories=[this.workspace,grants?.instructions??realLocation(instructions),realLocation(localToolDirectory),
   ...installedDirectories,...(grants?.sources?.directories??[])];
  if(grants)this.directories.push(grants.invocation);
  else if(legacyInvocation)this.directories.push(realLocation(legacyInvocation));
  this.files=[realLocation(process.execPath),...(grants?.providerExecutable?[grants.providerExecutable]:[]),
   ...(grants?.sources?.files??[])];
 }

 private allowed(path:string){
  return this.directories.some(root=>inside(root,path))||this.files.includes(path);
 }

 target(cwd:string,path:string,kind:'literal'|'tree'|'workdir'|'git-path'='literal',ignoreGitMetadata=false){
  const workspaceOnly=kind==='workdir'||kind==='git-path';
  literalSyntax(path);
  let real:string;
  try{
   real=location(cwd,path,kind==='git-path');
   if(!isAbsolute(path)&&path.split(windows?/[\\/]/:/\//).includes('..')){
    // A provider can report a canonical cwd even when its process inherited a junction spelling.
    const physicalCwd=realLocation(cwd),bases=physicalCwd===this.workspace?[physicalCwd,this.assignedCwd]:[physicalCwd];
    if(bases.some(base=>base!==cwd&&location(base,path,kind==='git-path')!==real))throw unverified(path,workspaceOnly);
   }
  // Cause left out: an agent reads this refusal, and how the path fails to resolve would tell it about files it may not see.
  }catch{throw unverified(path,workspaceOnly);}
  if(workspaceOnly?!inside(this.workspace,real):!this.allowed(real))throw unverified(path,workspaceOnly);
  if(ignoreGitMetadata&&gitMetadata(real))throw new ReadScopeError(path,'names Git metadata. Use a scoped Git command');
  if(kind==='git-path'){
   if(gitMetadata(real))throw new ReadScopeError(path,'names protected Git metadata');
   checkLinkCount(path,lstatSync(real,{throwIfNoEntry:false}));
  }else{
   const stat=this.readStat(path,real);
   if(kind==='workdir'&&!stat.isDirectory())throw new ReadScopeError(path,'must resolve to a directory');
   if(kind==='tree'&&stat.isDirectory())this.tree(real,ignoreGitMetadata);
  }
  return real;
 }

 private readStat(path:string,real:string){
  if(gitMetadata(dirname(real)))throw new ReadScopeError(path,'names Git metadata. Use a scoped Git command');
  const stat=statSync(real);
  if(stat.isDirectory()){
   if(gitMetadata(real))throw new ReadScopeError(path,'names Git metadata. Use a scoped Git command');
  }else if(!stat.isFile())throw new ReadScopeError(path,'must resolve to a regular file or directory');
  checkLinkCount(path,stat);
  return stat;
 }

 private tree(root:string,ignoreGitMetadata:boolean){
  const pending=[root];
  while(pending.length){
   const directory=pending.pop()!;
   const key=Number(ignoreGitMetadata)+':'+directory;
   if(this.checked.has(key))continue;
   this.checked.add(key);
   for(const entry of readdirSync(directory,{withFileTypes:true})){
    if(++this.visited>100_000||Date.now()>this.deadline)
     throw new ReadScopeError(root,'has too many entries to verify for recursive reads. Choose a narrower directory');
    if(ignoreGitMetadata&&entry.name.toLowerCase()==='.git')continue;
    const path=resolve(directory,entry.name);
    if(entry.isFile()){
     checkLinkCount(path,lstatSync(path));
     continue;
    }
    let real:string;
    // Cause left out: an agent reads this refusal, and how the path fails to resolve would tell it about files it may not see.
    try{real=location(directory,path);}catch{throw unverified(path);}
    if(!this.allowed(real))throw unverified(path);
    if(this.readStat(path,real).isDirectory())pending.push(real);
   }
  }
 }
}

/** A filter may restrict an already checked root, but never supply another root. */
export function checkReadGlob(pattern:unknown){
 if(typeof pattern!=='string'||!pattern.trim())throw new ReadScopeError(undefined,'a nonempty relative glob filter');
 const glob=pattern.replace(/^!/,'').replace(/\{[\w-]+(?:,[\w-]+)+\}/g,'x');
 if(/^[\/~!]|[\\:{}\[\]\x00-\x1f\x7f]/.test(glob)||glob.split('/').some(part=>part!=='.'&&/[. ]$/.test(part)))
  throw new ReadScopeError(pattern,'must be a relative glob filter without parent traversal');
}

const nativeTools=new Set(['view','read','read_file','list_dir','grep','grep_files','glob','search','view_image']);
export const isNativeFileRead=(name:string)=>nativeTools.has(name);
const searchOptions=new Set(['type','output_mode','-A','-B','-C','context','-i','-n','multiline','head_limit','offset',
 'limit','max_results','case_sensitive','outputMode','headLimit','lineNumbers','maxResults']);
const fileOptions=new Set(['view_range','offset','limit','start_line','end_line','line_start','line_end','depth','max_depth',
 'mode','indentation']);

export function checkNativeFileRead(scope:ReadScope,name:string,args:Record<string,unknown>,cwd:string,ignoreGitMetadata=false){
 const glob=name==='glob',search=['grep','grep_files','search'].includes(name);
 const pathKeys=search||glob?['path']:name==='list_dir'?['path','dir_path']:['path','file_path','filePath'];
 const keys=pathKeys.filter(key=>Object.hasOwn(args,key));
 const target=keys.length===1?args[keys[0]!]:undefined;
 if(keys.length>1||keys.length===1&&typeof target!=='string'||!keys.length&&!glob&&!search)
  throw new ReadScopeError(undefined,'one unambiguous native file or directory target');
 for(const [key,value] of Object.entries(args)){
  if(pathKeys.includes(key))continue;
  if(key==='pattern'&&(glob||search)||search&&['glob','include'].includes(key)){
   if(glob||key!=='pattern')checkReadGlob(value);
   else if(typeof value!=='string')throw new ReadScopeError(undefined,'a text search pattern');
   continue;
  }
  if(!(glob||search?searchOptions:fileOptions).has(key)&&!(name==='view_image'&&key==='detail'))
   throw new ReadScopeError(typeof value==='string'?value:undefined,'uses an unsupported native read argument '+JSON.stringify(key));
 }
 if((glob||search)&&!Object.hasOwn(args,'pattern'))throw new ReadScopeError(undefined,'a native search or glob pattern');
 scope.target(cwd,typeof target==='string'?target:'.',glob||search||name==='view'||name==='list_dir'?'tree':'literal',ignoreGitMetadata);
}

/** Write targets may be new, but existing ancestors must stay inside the write grant. */
export function writeTargetInside(root:string,cwd:string,path:string){
 try{
  const parent=realLocation(root),target=location(cwd,path,true);
  return target!==parent&&inside(parent,target)&&!target.slice(parent.length).split(sep).some(part=>part.toLowerCase()==='.git');
 }catch{return false;}
}
