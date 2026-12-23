import {execFile,execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {openOnDesktop} from '../platform/desktop-browser.ts';
import {removeOwnedDirectory} from '../platform/remove-owned-directory.ts';
import {basename,delimiter,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {GitDelivery} from '../project/git.ts';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {setTimeout as delay} from 'node:timers/promises';
import {processIdentity} from '../platform/process-identity.ts';
import {inspectWorkerJob,launchContainedProcess,workerJobMembership} from '../platform/windows-job.ts';

export type GlassboxComparisonRequest=
 |{mode:'branch';head?:string;base?:string;projectBase?:string}
 |{mode:'commit';commit:string}
 |{mode:'revisions';base:string;head:string}
 |{mode:'working'};
export interface GlassboxComparison {mode:GlassboxComparisonRequest['mode'];base:string;head:string;baseCommit:string;headCommit:string}
export interface GlassboxSnapshot {directory:string;basePath:string;headPath:string;snapshotId:string;fileCount:number}
export interface GlassboxComment {id:string;path:string;anchor:{line:number;region?:unknown;attachments?:unknown[]};comment:string;category:string;snapshotId:string;staleness:{reviewedHead:string;currentHead?:string;workingTreeChanged?:boolean}}
export interface GlassboxFeedbackRevision {revision:number;signature:string;status:'received'|'queued'|'applied';submittedAt:string;comments:GlassboxComment[];job?:string;dispositions?:{comment:string;status:'relevant'|'satisfied'|'superseded';reason:string}[]}
export interface GlassboxReviewRecord {
 id:string;intake:string;session:string;project:string;repo:string;job?:string;mode:GlassboxComparison['mode'];base:string;head:string;
 snapshotId:string;snapshotDirectory:string;dataDirectory:string;comparisonKey:string;status:'starting'|'open'|'completed'|'failed';
 glassboxId?:string;url?:string;port?:number;executable?:string;pid?:number;processIdentity?:string;processJob?:string;error?:string;
 revisions:GlassboxFeedbackRevision[];createdAt:string;updatedAt:string;
}
const EMPTY_TREE_SHA1='4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const EMPTY_TREE_SHA256='6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321';

async function resolveCommit(git:GitDelivery,repo:string,ref:string):Promise<string>{
 if(!ref.trim()||ref.startsWith('-'))throw Error(`Invalid Git revision: ${ref}`);
 try{return await git.command(repo,'rev-parse','--verify','--end-of-options',`${ref}^{commit}`);}
 catch{throw Error(`Invalid Git revision: ${ref}`);}
}

async function repositoryDefault(git:GitDelivery,repo:string):Promise<string>{
 try{
  const symbolic=await git.command(repo,'symbolic-ref','--quiet','refs/remotes/origin/HEAD');
  await resolveCommit(git,repo,symbolic);
  return symbolic;
 }catch{/* no usable origin/HEAD */}
 for(const ref of ['refs/heads/main','refs/heads/master']){
  try{await resolveCommit(git,repo,ref);return ref;}catch{/* continue */}
 }
 throw Error('Could not resolve the repository default branch; specify a base branch explicitly');
}

/** Resolve user-facing review modes to immutable Git endpoints before looking for changes. */
export async function resolveGlassboxComparison(repo:string,request:GlassboxComparisonRequest,git=new GitDelivery()):Promise<GlassboxComparison>{
 if(request.mode==='branch'){
  const headRef=request.head??'HEAD',baseRef=request.base??request.projectBase??await repositoryDefault(git,repo);
  const headCommit=await resolveCommit(git,repo,headRef),baseCommit=await resolveCommit(git,repo,baseRef);
  let mergeBase:string;
  try{mergeBase=await git.command(repo,'merge-base',baseCommit,headCommit);}
  catch{throw Error(`Branches ${baseRef} and ${headRef} have no merge base`);}
  if(!/^[a-f0-9]{40,64}$/i.test(mergeBase))throw Error('Git returned an invalid merge base');
  return {mode:'branch',base:mergeBase,head:headCommit,baseCommit:mergeBase,headCommit};
 }
 if(request.mode==='commit'){
  const headCommit=await resolveCommit(git,repo,request.commit),parents=(await git.command(repo,'rev-list','--parents','-n','1',headCommit)).split(/\s+/).slice(1);
  const baseCommit=parents[0]??((await git.command(repo,'rev-parse','--show-object-format'))==='sha256'?EMPTY_TREE_SHA256:EMPTY_TREE_SHA1);
  return {mode:'commit',base:baseCommit,head:headCommit,baseCommit,headCommit};
 }
 if(request.mode==='revisions'){
  const baseCommit=await resolveCommit(git,repo,request.base),headCommit=await resolveCommit(git,repo,request.head);
  return {mode:'revisions',base:baseCommit,head:headCommit,baseCommit,headCommit};
 }
 const headCommit=await resolveCommit(git,repo,'HEAD');
 return {mode:'working',base:headCommit,head:headCommit,baseCommit:headCommit,headCommit};
}

const execute=promisify(execFile);
async function git(repo:string,args:string[],index?:string):Promise<string>{
 const env=projectGitEnvironment();
 if(index!==undefined)env.GIT_INDEX_FILE=index;
 const {stdout}=await execute('git',['-c','core.longpaths=true',...args],{cwd:repo,env,windowsHide:true,maxBuffer:32*1024*1024,timeout:60000});
 return stdout.trim();
}
function inside(root:string,path:string):boolean{
 const child=relative(root,path),resolved=resolve(path),parent=resolve(root)+sep;
 return child!==''&&child!=='..'&&!child.startsWith('..'+sep)
  &&(process.platform==='win32'?resolved.toLowerCase().startsWith(parent.toLowerCase()):resolved.startsWith(parent));
}
function digestTree(root:string):{hash:string;files:number}{
 const hash=createHash('sha256');let files=0;
 const visit=(directory:string)=>{
  for(const entry of readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
   const full=join(directory,entry.name),path=relative(root,full).replaceAll('\\','/');
   if(path==='.git'||path.startsWith('.git/'))continue;
   if(entry.isDirectory()){visit(full);continue;}
   files++;hash.update(path).update('\0');
   if(entry.isSymbolicLink())throw Error(`Glassbox snapshots do not accept symlinks or junctions: ${path}`);
   hash.update(readFileSync(full));
   hash.update('\0');
  }
 };
 visit(root);return {hash:hash.digest('hex'),files};
}

async function checkoutCommit(repo:string,commit:string,directory:string):Promise<void>{
 mkdirSync(directory,{recursive:true});
 const index=join(directory,`.glassbox-index-${randomUUID()}`);
 try{
  await git(repo,['read-tree',commit],index);
  await git(repo,['checkout-index','--all',`--prefix=${directory}${sep}`],index);
 }finally{rmSync(index,{force:true});}
}

async function workingFiles(repo:string):Promise<string[]>{
 const names=await git(repo,['ls-files','--cached','--others','--exclude-standard','-z']);
 const untrackedDirectories=await git(repo,['ls-files','--others','--directory','--exclude-standard','-z']);
 for(const raw of untrackedDirectories.split('\0').filter(name=>name.endsWith('/'))){
  const name=raw.replace(/\/$/,'');if(!name)continue;
  const info=lstatSync(resolve(repo,name));if(info.isSymbolicLink())throw Error(`Glassbox snapshots do not accept symlinks or junctions: ${name}`);
 }
 return [...new Set(names.split('\0').filter(name=>name&&name!=='.git'&&!name.startsWith('.git/')))].sort();
}
async function fingerprintWorkingTree(repo:string,names:readonly string[]):Promise<string>{
 const hash=createHash('sha256');
 for(const name of names){
  const full=resolve(repo,name);if(!inside(repo,full))throw Error('A Git path escapes the repository');
  hash.update(name).update('\0');
  try{
   const info=lstatSync(full);
   if(info.isSymbolicLink())throw Error(`Glassbox snapshots do not accept symlinks or junctions: ${name}`);
   else if(info.isFile())hash.update(readFileSync(full));
   else if(info.isDirectory())hash.update('directory');
   else hash.update('other');
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;hash.update('missing');}
  hash.update('\0');
 }
 return hash.digest('hex');
}
async function copyWorkingTree(repo:string,names:readonly string[],destination:string):Promise<void>{
 mkdirSync(destination,{recursive:true});
 for(const name of names){
  const source=resolve(repo,name),target=resolve(destination,name);if(!inside(repo,source)||!inside(destination,target))throw Error('A Git path escapes the snapshot');
  try{
   const info=lstatSync(source);mkdirSync(dirname(target),{recursive:true});
   if(info.isSymbolicLink())throw Error(`Glassbox snapshots do not accept symlinks or junctions: ${name}`);
   else if(info.isDirectory())mkdirSync(target,{recursive:true});
   else if(info.isFile())writeFileSync(target,readFileSync(source),{mode:info.mode});
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 }
}

/** Capture both sides outside the project; only a stable working-tree read is accepted. */
export async function captureGlassboxSnapshot(repo:string,comparison:GlassboxComparison,directory:string,
 copyWorkingTreeSnapshot=copyWorkingTree):Promise<GlassboxSnapshot>{
 const basePath=join(directory,'base'),headPath=join(directory,'head');
 mkdirSync(directory,{recursive:true});
 await checkoutCommit(repo,comparison.baseCommit,basePath);
 if(comparison.mode!=='working')await checkoutCommit(repo,comparison.headCommit,headPath);
 else{
  let captured=false;
  for(let attempt=0;attempt<2&&!captured;attempt++){
   await removeOwnedDirectory(directory,headPath);
   const beforeNames=await workingFiles(repo),before=await fingerprintWorkingTree(repo,beforeNames);
   await copyWorkingTreeSnapshot(repo,beforeNames,headPath);
   const copied=await fingerprintWorkingTree(headPath,beforeNames);
   const afterNames=await workingFiles(repo),after=await fingerprintWorkingTree(repo,afterNames);
   captured=before===copied&&before===after&&beforeNames.join('\0')===afterNames.join('\0');
  }
  if(!captured)throw Error('The worktree changed during snapshot capture; Glassbox review was not opened');
 }
 const base=digestTree(basePath),head=digestTree(headPath),snapshotId=createHash('sha256')
  .update(JSON.stringify({base:base.hash,head:head.hash,baseCommit:comparison.baseCommit,headCommit:comparison.headCommit,mode:comparison.mode})).digest('hex');
 return {directory,basePath,headPath,snapshotId,fileCount:head.files};
}

function snapshotMatches(record:GlassboxReviewRecord):boolean{
 try{
  const base=digestTree(join(record.snapshotDirectory,'base')),head=digestTree(join(record.snapshotDirectory,'head'));
  const id=createHash('sha256').update(JSON.stringify({base:base.hash,head:head.hash,baseCommit:record.base,headCommit:record.head,mode:record.mode})).digest('hex');
  return id===record.snapshotId;
 }catch{return false;}
}

export class GlassboxReviewLedger {
 private readonly db:DatabaseSync;
 constructor(filename:string){
  this.db=new DatabaseSync(filename);this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; '
   +'CREATE TABLE IF NOT EXISTS glassbox_reviews (id TEXT PRIMARY KEY, comparison_key TEXT NOT NULL, document TEXT NOT NULL);');
 }
 close():void{this.db.close();}
 get(id:string):GlassboxReviewRecord|undefined{
  const row=this.db.prepare('SELECT document FROM glassbox_reviews WHERE id=?').get(id);return row?JSON.parse(String(row.document)) as GlassboxReviewRecord:undefined;
 }
 matching(key:string):GlassboxReviewRecord|undefined{
  const row=this.db.prepare("SELECT document FROM glassbox_reviews WHERE comparison_key=? AND json_extract(document,'$.status') IN ('starting','open','completed') ORDER BY rowid DESC LIMIT 1").get(key);
  return row?JSON.parse(String(row.document)) as GlassboxReviewRecord:undefined;
 }
 save(record:GlassboxReviewRecord):void{
  this.db.prepare('INSERT INTO glassbox_reviews (id,comparison_key,document) VALUES (?,?,?) '
   +'ON CONFLICT(id) DO UPDATE SET comparison_key=excluded.comparison_key,document=excluded.document')
   .run(record.id,record.comparisonKey,JSON.stringify(record));
 }
 fail(id:string,error:string):void{const record=this.get(id);if(record)this.save({...record,status:'failed',error,updatedAt:new Date().toISOString()});}
 all():GlassboxReviewRecord[]{return this.db.prepare('SELECT document FROM glassbox_reviews ORDER BY rowid').all().map(row=>JSON.parse(String(row.document)) as GlassboxReviewRecord);}
 complete(id:string,glassboxId:string,exportPath:string,exportDocument:unknown,staleness:GlassboxComment['staleness']):{record:GlassboxReviewRecord;revision:GlassboxFeedbackRevision;duplicate:boolean}{
  const exported=exportDocument as {schemaVersion?:unknown;review?:{id?:unknown};comparisons?:unknown};
  if(exported?.schemaVersion!==1||exported.review?.id!==glassboxId||!Array.isArray(exported.comparisons))throw Error('Glassbox completion export is invalid or belongs to another review');
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const row=this.db.prepare('SELECT document FROM glassbox_reviews WHERE id=?').get(id);if(!row)throw Error('Glassbox review metadata was not retained');
   const record=JSON.parse(String(row.document)) as GlassboxReviewRecord;
   if(record.glassboxId!==glassboxId)throw Error('Glassbox review identity does not match retained metadata');
   const comparable={review:exported.review.id,comparisons:(exported.comparisons as {path?:unknown;annotations?:unknown}[]).map(item=>({path:item?.path,annotations:item?.annotations}))};
   const signature=createHash('sha256').update(JSON.stringify(comparable)).digest('hex');
   const existing=record.revisions.find(item=>item.signature===signature);
   if(existing){this.db.exec('COMMIT');return {record,revision:existing,duplicate:true};}
   const comments:GlassboxComment[]=[];
   for(const value of exported.comparisons){
    if(!value||typeof value!=='object')continue;
    const comparison=value as {path?:unknown;annotations?:unknown};
    if(typeof comparison.path!=='string'||!Array.isArray(comparison.annotations))continue;
    for(const value of comparison.annotations){
     if(!value||typeof value!=='object')continue;
     const annotation=value as {id?:unknown;lineNumber?:unknown;region?:unknown;attachments?:unknown;content?:unknown;category?:unknown};
     if(typeof annotation.content!=='string'||!annotation.content.trim())continue;
     const commentId=typeof annotation.id==='string'?annotation.id:createHash('sha256').update(JSON.stringify(annotation)).digest('hex').slice(0,24);
     comments.push({id:commentId,path:comparison.path,anchor:{line:typeof annotation.lineNumber==='number'?annotation.lineNumber:0,
      ...(annotation.region?{region:annotation.region}:{}),...(Array.isArray(annotation.attachments)&&annotation.attachments.length?{attachments:annotation.attachments}:{})},
      comment:annotation.content,category:typeof annotation.category==='string'?annotation.category:'note',snapshotId:record.snapshotId,staleness});
    }
   }
   const revision:GlassboxFeedbackRevision={revision:record.revisions.length+1,signature,status:'received',submittedAt:new Date().toISOString(),comments};
   const next={...record,status:'completed' as const,updatedAt:new Date().toISOString(),revisions:[...record.revisions,revision]};
   this.db.prepare('UPDATE glassbox_reviews SET document=? WHERE id=?').run(JSON.stringify(next),id);
   this.db.exec('COMMIT');return {record:next,revision,duplicate:false};
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 updateRevision(id:string,revision:number,change:Partial<Pick<GlassboxFeedbackRevision,'status'|'dispositions'|'job'>>):GlassboxFeedbackRevision{
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const row=this.db.prepare('SELECT document FROM glassbox_reviews WHERE id=?').get(id);if(!row)throw Error('Unknown Glassbox review');
   const record=JSON.parse(String(row.document)) as GlassboxReviewRecord,current=record.revisions.find(item=>item.revision===revision);
   if(!current)throw Error('Unknown Glassbox feedback revision');
   const updated={...current,...change},next={...record,updatedAt:new Date().toISOString(),revisions:record.revisions.map(item=>item.revision===revision?updated:item)};
   this.db.prepare('UPDATE glassbox_reviews SET document=? WHERE id=?').run(JSON.stringify(next),id);this.db.exec('COMMIT');return updated;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 bindGlassboxId(id:string,glassboxId:string,exportPath:string):GlassboxReviewRecord{
  const record=this.get(id);if(!record)throw Error('Glassbox review metadata was not retained');
  const folder=resolve(record.snapshotDirectory,'.glassbox'),expected=resolve(folder,`review-${glassboxId}.json`),latest=resolve(folder,'latest-review.json');
  const fold=(path:string)=>process.platform==='win32'?path.toLowerCase():path;
  if(![expected,latest].some(path=>fold(resolve(exportPath))===fold(path)))
   throw Error('Glassbox export path does not match retained review metadata');
  if(!existsSync(expected))throw Error('The review-bound Glassbox export is unavailable');
  if(record.glassboxId&&record.glassboxId!==glassboxId)throw Error('Glassbox review ID changed for this retained snapshot');
  const next={...record,glassboxId,updatedAt:new Date().toISOString()};this.save(next);return next;
 }
 pending(intake:string):{record:GlassboxReviewRecord;revision:GlassboxFeedbackRevision}[]{
  return this.all().filter(record=>record.intake===intake).flatMap(record=>record.revisions.filter(revision=>revision.status==='received').map(revision=>({record,revision})));
 }
}

export interface GlassboxExecutable {entrypoint:string;version:string}
export interface GlassboxLaunchResult {reviewId:string;url:string;port:number;pid:number;identity:string;executable:string;reused?:boolean}
export interface GlassboxLauncher {
 findExecutable():GlassboxExecutable;
 launch(options:{record:GlassboxReviewRecord;resume:boolean;executable:GlassboxExecutable;completionScript:string;database:string;
  onProcess:(pid:number,identity:string,job:string)=>void}):Promise<GlassboxLaunchResult>;
 isLive(record:GlassboxReviewRecord):Promise<boolean>;
 openReview(url:string):Promise<void>;
}

function expandEnvironment(path:string):string{return path.replace(/%([^%]+)%/g,(_,name:string)=>process.env[name]??`%${name}%`);}
function persistedPathEntries():string[]{
 if(process.platform!=='win32')return [];
 const values:string[]=[];
 for(const key of ['HKCU\\Environment','HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'])try{
  const text=execFileSync('reg.exe',['query',key,'/v','Path'],{encoding:'utf8',windowsHide:true,timeout:5000});
  const match=text.match(/\bPath\s+REG_(?:EXPAND_)?SZ\s+([\s\S]+)$/im);if(match)values.push(expandEnvironment(match[1]!.trim()));
 }catch{/* Registry PATH is optional; keep searching known install roots. */}
 return values;
}
/** Where npm puts the package beside its Windows command shim, or behind its linked executable elsewhere. */
function installedScript(entry:string):{command:string;packageFile:string;script:string}|undefined{
 if(process.platform==='win32'){
  const candidate=expandEnvironment(entry.trim().replace(/^"|"$/g,''));if(!candidate)return;
  const command=/\.(?:cmd|ps1|exe)$/i.test(candidate)?candidate:join(candidate,'glassbox.cmd');
  return {command,packageFile:join(dirname(command),'node_modules','glassbox','package.json'),script:join(dirname(command),'node_modules','glassbox','dist','cli.js')};
 }
 if(!isAbsolute(entry))return;
 let command,script;
 // A folder on PATH can be missing or unreadable.
 try{command=statSync(entry).isDirectory()?join(entry,'glassbox'):entry;script=realpathSync.native(command);}
 catch{return;}
 if(basename(script)!=='cli.js'||basename(dirname(script))!=='dist')return;
 return {command,packageFile:join(dirname(script),'..','package.json'),script};
}
export function findGlassboxExecutable():GlassboxExecutable{
 const windows=process.platform==='win32';
 const explicit=process.env.GLASSBOX_CLI;
 const entries=[...(explicit?[explicit]:[]),...(process.env.PATH??'').split(delimiter),...persistedPathEntries().flatMap(value=>value.split(';')),
  ...(process.env.APPDATA?[join(process.env.APPDATA,'npm')]:[]),...(process.env.LOCALAPPDATA?[join(process.env.LOCALAPPDATA,'Programs','glassbox-cli')]:[])];
 const checked=new Set<string>();
 for(const entry of entries){
  const found=installedScript(entry);if(!found)continue;
  const {command,packageFile,script}=found,key=windows?command.toLowerCase():command;
  if(checked.has(key))continue;checked.add(key);
  if(existsSync(packageFile)&&existsSync(script)){
   const pkg=JSON.parse(readFileSync(packageFile,'utf8')) as {name?:unknown;version?:unknown};
   if(typeof pkg.version==='string'&&(windows||pkg.name==='glassbox'))return {entrypoint:script,version:pkg.version};
  }
 }
 throw Error('Installed Glassbox CLI was not found. Install Glassbox and make its CLI available to the current '+(windows?'Windows ':'')+'user.');
}

function quoteWindows(value:string):string{
 let result='"',slashes=0;
 for(const char of value){if(char==='\\'){slashes++;continue;}if(char==='"'){result+='\\'.repeat(slashes*2+1)+'"';slashes=0;continue;}
  result+='\\'.repeat(slashes)+char;slashes=0;}
 return result+'\\'.repeat(slashes*2)+'"';
}
const quotePosix=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
const endpoint=(url:string,path:string)=>new URL(path,url).toString();
async function readGlassboxReview(url:string):Promise<{id:string}|undefined>{
 try{const response=await fetch(endpoint(url,'/api/reviews'),{signal:AbortSignal.timeout(1500)});if(!response.ok)return;
  const value=await response.json() as unknown;if(!Array.isArray(value))return;
  const item=value.at(-1) as {id?:unknown}|undefined;return item&&typeof item.id==='string'?{id:item.id}:undefined;
 }catch{return;}
}

export class InstalledGlassboxLauncher implements GlassboxLauncher {
 private readonly openBrowser:boolean;
 constructor(openBrowser=true){this.openBrowser=openBrowser;}
 findExecutable= findGlassboxExecutable;
 async isLive(record:GlassboxReviewRecord):Promise<boolean>{
  return Boolean(record.pid&&record.processIdentity&&record.processJob&&processIdentity(record.pid)===record.processIdentity
   &&workerJobMembership(record.processJob,record.pid,record.processIdentity)==='owned'&&inspectWorkerJob(record.processJob)>0
   &&record.url&&await readGlassboxReview(record.url));
 }
 async openReview(url:string):Promise<void>{
  if(!this.openBrowser)return;
  const parsed=new URL(url),parameters=[...parsed.searchParams];
  if(parsed.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(parsed.hostname)||!parsed.port||parsed.pathname!=='/'||parsed.hash
   ||parsed.username||parsed.password||parameters.length!==1||parameters[0]![0]!=='reviewId'||!/^[a-z\d_-]+$/i.test(parameters[0]![1]))
   throw Error('Glassbox review URL must identify a retained review on the local server');
  // The review tool returns the address too, for an owner without a desktop.
  if(process.platform!=='win32'){await openOnDesktop(parsed.href);return;}
  execFileSync(join(process.env.SystemRoot??'C:\\Windows','System32','cmd.exe'),['/c','start','',parsed.href],
   {windowsHide:true,timeout:5000,stdio:'ignore'});
 }
 async launch(options:{record:GlassboxReviewRecord;resume:boolean;executable:GlassboxExecutable;completionScript:string;database:string;
  onProcess:(pid:number,identity:string,job:string)=>void}):Promise<GlassboxLaunchResult>{
  const {record,executable}=options;
  const hook=[process.execPath,'--experimental-strip-types',options.completionScript,options.database,record.id].map(process.platform==='win32'?quoteWindows:quotePosix).join(' ');
  const args=[executable.entrypoint,'--diff',record.snapshotDirectory+sep+'base',record.snapshotDirectory+sep+'head','--data-dir',record.dataDirectory,
   '--on-complete',hook,...(options.resume?['--resume']:[]),...(!this.openBrowser?['--no-open']:[])];
  mkdirSync(record.dataDirectory,{recursive:true});const logPath=join(record.dataDirectory,'glassbox.log'),receiptPath=join(record.dataDirectory,'glassbox-process.json'),job=record.id;
  const launched=launchContainedProcess(job,process.execPath,args,record.snapshotDirectory,logPath,receiptPath),identity=launched.identity;
  let port:number|undefined,reviewId:string|undefined;
  try{
   options.onProcess(launched.pid,identity,job);
   if(workerJobMembership(job,launched.pid,identity)!=='owned')throw Error('Glassbox server containment was not established before launch effects');
   const deadline=Date.now()+20000;
   while(Date.now()<deadline&&processIdentity(launched.pid)===identity&&workerJobMembership(job,launched.pid,identity)==='owned'){
    const output=existsSync(logPath)?readFileSync(logPath,'utf8').slice(-8192):'';
    const match=output.match(/Glassbox running at http:\/\/localhost:(\d+)/i);if(match)port=Number(match[1]);
    if(port){const url=`http://localhost:${port}`,review=await readGlassboxReview(url);if(review){reviewId=review.id;return {reviewId,url:`${url}/?reviewId=${encodeURIComponent(review.id)}`,port,pid:launched.pid,identity,executable:executable.entrypoint};}}
    await delay(100);
   }
   const output=existsSync(logPath)?readFileSync(logPath,'utf8').slice(-2048):'';
   throw Error(processIdentity(launched.pid)===identity?'Glassbox local review server did not become available':`Glassbox exited before the review UI was ready: ${output.trim()}`);
  }catch(error){
   inspectWorkerJob(job,true);
   const stopDeadline=Date.now()+5000;while(Date.now()<stopDeadline&&inspectWorkerJob(job)>0)await delay(50);
   if(inspectWorkerJob(job)>0||processIdentity(launched.pid)===identity||workerJobMembership(job,launched.pid,identity)==='owned')
    throw Error(`${String(error)}; owned Glassbox process shutdown remains unconfirmed (${launched.pid}, ${identity}, ${job})`);
   throw error;
  }
 }
}

export interface OpenGlassboxReviewInput {database:string;state:string;intake:string;session:string;project:string;repo:string;job?:string;comparison:GlassboxComparison;}
function recoverGlassboxProcess(record:GlassboxReviewRecord,ledger:GlassboxReviewLedger):GlassboxReviewRecord{
 const receiptPath=join(record.dataDirectory,'glassbox-process.json');if(!existsSync(receiptPath))return record;
 if(lstatSync(receiptPath).isSymbolicLink())throw Error('Glassbox process receipt is a symbolic link; preserve the review state');
 const receipt=JSON.parse(readFileSync(receiptPath,'utf8')) as {version?:unknown;id?:unknown;pid?:unknown;identity?:unknown;job?:unknown};
 if(receipt.version!==1||receipt.id!==record.id||receipt.job!==record.id||!Number.isSafeInteger(receipt.pid)||Number(receipt.pid)<=0||typeof receipt.identity!=='string'||!/^\d+$/.test(receipt.identity))
  throw Error('Glassbox process receipt does not match retained review metadata; preserve the review state');
 const pid=Number(receipt.pid),identity=receipt.identity,job=record.id,membership=workerJobMembership(job,pid,identity),members=inspectWorkerJob(job);
 if(processIdentity(pid)===identity&&membership==='owned'){
  const recovered={...record,pid,processIdentity:identity,processJob:job,updatedAt:new Date().toISOString()};ledger.save(recovered);return recovered;
 }
 if(processIdentity(pid)===identity||membership==='unowned'||members>0)
  throw Error(`Glassbox retains a live or uncertain server process; refusing a second process in ${record.dataDirectory}`);
 if(record.pid&&record.processIdentity&&processIdentity(record.pid)===record.processIdentity)
  throw Error(`Glassbox retains a live server process; refusing a second process in ${record.dataDirectory}`);
 if(record.processJob&&inspectWorkerJob(record.processJob)>0)
  throw Error(`Glassbox server descendants remain live; refusing a second process in ${record.dataDirectory}`);
 rmSync(receiptPath,{force:true});return record;
}
export async function openGlassboxReview(input:OpenGlassboxReviewInput,launcher:GlassboxLauncher=new InstalledGlassboxLauncher(),git=new GitDelivery()):Promise<GlassboxLaunchResult|{empty:true;mode:GlassboxComparison['mode'];base:string;head:string;message:string}>{
 const id=randomUUID(),snapshotDirectory=join(input.state,'glassbox',id,'snapshot'),dataDirectory=join(input.state,'glassbox',id,'data');
 const snapshot=await captureGlassboxSnapshot(input.repo,input.comparison,snapshotDirectory);
 const baseTree=digestTree(snapshot.basePath),headTree=digestTree(snapshot.headPath);
 if(baseTree.hash===headTree.hash){await removeOwnedDirectory(input.state,join(input.state,'glassbox',id));
  return {empty:true,mode:input.comparison.mode,base:input.comparison.base,head:input.comparison.head,message:'The requested comparison is valid and contains no changed files.'};}
 const comparisonKey=createHash('sha256').update(JSON.stringify({intake:input.intake,repo:resolve(input.repo),mode:input.comparison.mode,
  base:input.comparison.base,head:input.comparison.head,snapshotId:snapshot.snapshotId})).digest('hex');
 const ledger=new GlassboxReviewLedger(input.database);
 let record:GlassboxReviewRecord|undefined;
 try{
  record=ledger.matching(comparisonKey);
  if(record&&!snapshotMatches(record)){ledger.fail(record.id,'The retained Glassbox snapshot changed after review creation');record=undefined;}
  if(record){record=recoverGlassboxProcess(record,ledger);await removeOwnedDirectory(input.state,snapshotDirectory);
   if(['open','completed'].includes(record.status)&&record.glassboxId&&await launcher.isLive(record)){
    await launcher.openReview(record.url!);
    return {reviewId:record.glassboxId,url:record.url!,port:record.port!,pid:record.pid!,identity:record.processIdentity!,executable:record.executable!,reused:true};
   }
   if(record.pid&&record.processIdentity&&processIdentity(record.pid)===record.processIdentity)
    throw Error('The existing Glassbox process owns this data directory but its review server is unavailable');
   if(record.processJob&&inspectWorkerJob(record.processJob)>0)
    throw Error('The existing Glassbox process group owns this data directory; refusing a second server');
  }else{
   record={id,intake:input.intake,session:input.session,project:input.project,repo:resolve(input.repo),...(input.job?{job:input.job}:{}),
    mode:input.comparison.mode,base:input.comparison.base,head:input.comparison.head,snapshotId:snapshot.snapshotId,
    snapshotDirectory,dataDirectory,comparisonKey,status:'starting',revisions:[],createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
  }
  if(!record)throw Error('Glassbox review metadata could not be prepared');
  const executable=launcher.findExecutable(),completionScript=join(dirname(fileURLToPath(import.meta.url)),'glassbox-completion.ts');
  record={...record,status:'starting',error:undefined,executable:executable.entrypoint,updatedAt:new Date().toISOString()};ledger.save(record);
  const launched=await launcher.launch({record,resume:!!record.glassboxId,executable,completionScript,database:input.database,
   onProcess:(pid,identity,processJob)=>{record={...record!,pid,processIdentity:identity,processJob,updatedAt:new Date().toISOString()};ledger.save(record);}});
  const latest=ledger.get(record.id)??record;
  if(latest.status!=='completed')ledger.save({...latest,status:'open',glassboxId:launched.reviewId,url:launched.url,port:launched.port,pid:launched.pid,
   processIdentity:launched.identity,executable:launched.executable,updatedAt:new Date().toISOString()});
  return launched;
 }catch(error){
  const failed=ledger.get(record?.id??id);if(failed?.status==='starting')ledger.save({...failed,status:'failed',error:String(error),updatedAt:new Date().toISOString()});
  throw error;
 }finally{ledger.close();}
}

export async function completeGlassboxExport(database:string,id:string,glassboxId:string,exportPath:string,document?:unknown):Promise<{revision:number;duplicate:boolean;status:string}>{
 const ledger=new GlassboxReviewLedger(database);
 try{
  const record=ledger.bindGlassboxId(id,glassboxId,exportPath);
  if(!snapshotMatches(record)){ledger.fail(id,'The retained Glassbox snapshot changed before completion');throw Error('The reviewed snapshot changed; completion was retained but its comments were not accepted');}
  const retainedExport=join(record.snapshotDirectory,'.glassbox',`review-${glassboxId}.json`);
  const exported=document??JSON.parse(readFileSync(retainedExport,'utf8'));
  let staleness:GlassboxComment['staleness']={reviewedHead:record.head};
  try{const git=new GitDelivery(),currentHead=await git.command(record.repo,'rev-parse','HEAD'),status=await git.command(record.repo,'status','--porcelain','--untracked-files=all');
   staleness={reviewedHead:record.head,currentHead,workingTreeChanged:currentHead!==record.head||!!status};}catch{/* Completion is durable even when current-source staleness is temporarily unavailable. */}
  const result=ledger.complete(id,glassboxId,exportPath,exported,staleness);
  return {revision:result.revision.revision,duplicate:result.duplicate,status:result.revision.status};
 }finally{ledger.close();}
}

export async function recoverGlassboxCompletions(database:string):Promise<{review:string;revision:number}[]>{
 const ledger=new GlassboxReviewLedger(database),recovered:{review:string;revision:number}[]=[];
 try{
  for(const record of ledger.all()){
   if(!['open','completed'].includes(record.status)||!record.glassboxId)continue;
   const exportPath=join(record.snapshotDirectory,'.glassbox',`review-${record.glassboxId}.json`);
   if(!existsSync(exportPath))continue;
   try{const result=await completeGlassboxExport(database,record.id,record.glassboxId,exportPath);recovered.push({review:record.id,revision:result.revision});}
   catch{/* Keep the retained export available for the next Orchestrator recovery pass. */}
  }
  return recovered;
 }finally{ledger.close();}
}
