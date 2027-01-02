import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, lstatSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve, relative, isAbsolute, toNamespacedPath } from 'node:path';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import {missingWorkspaceTools, type WorkspaceVerification} from '../guard/workspace-tools.ts';
import {isArchitectureRecord} from '../checks/invariant-verdict.ts';
import {isCheckCheckout,type CheckCheckout} from '../checks/check-stages.ts';
import {changesNothing,ruleChanges,withoutChanges,type RuleChanges} from '../checks/rule-changes.ts';
import {insidePath,samePath} from '../platform/path-identity.ts';
import {checkoutManifest,guardedWindowsWorktreeRemove,ownedDirectoryIdentity,removeOwnedDirectory,withCheckoutRemovalLock,type CheckoutRemoval} from '../platform/remove-owned-directory.ts';
import {HerdrAdapter} from '../agents/herdr.ts';
import {installedGit} from '../platform/windows-long-paths.ts';
import {commonDirectoryOnDisk} from '../platform/git-common-directory.ts';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import type {Workspace} from '../contracts/record-types.ts';
export type {Workspace} from '../contracts/record-types.ts';
import type {GitProject} from '../contracts/invocation.ts';
export type {GitProject} from '../contracts/invocation.ts';

const execute = promisify(execFile);
const checkLock = (owner:string) => `herdr-factory-check-${owner}`;
const checkoutIdentity=ownedDirectoryIdentity;
const lockedWorktree=(record:string[])=>record.find(field=>field==='locked'||field.startsWith('locked '));
const disposableDirectories=['node_modules','.venv','__pycache__','.pytest_cache','.runtime','.tools'];
// Where build tools write. Only counts where the project's own .gitignore ignores the whole directory.
const buildDirectories=['dist','build','target','bin','obj','coverage','.next','.nuxt','.output','.svelte-kit','.turbo'];
const factoryDirectories=['.factory/bootstrap','.factory/venv','.factory/cache'];
type WorktreeRetirement=(worktree:string,remove:()=>Promise<void>)=>Promise<'busy'|void>;

function worktreeFilesystemFailure(error:unknown,guarded:boolean):boolean{
  const {code,message,stderr}=error as NodeJS.ErrnoException&{stderr?:string};
  const detail=stderr||message||'';
  return ['ENAMETOOLONG','EBUSY','EROFS'].includes(code??'')||
    /filename too long|file name too long|read-only file system|sharing violation|being used by another process/i.test(detail)||
    /(?:failed|unable|cannot) to (?:delete|unlink|remove|rmdir).*?(?:permission denied|access is denied)/i.test(detail)||
    // Git reports READ_GITFILE_ERR_OPEN_FAILED when the native sharing guard holds the backlink.
    (guarded&&/validation failed, cannot remove working tree: .*\/\.git' is not a \.git file, error code 3\b/i.test(detail));
}
/** A feature branch changed a policy file that only the target branch may change. */
export class DeliveryPolicyChanged extends Error {}
const comparedPolicy=new Map<string,{readonly rules:ReadonlyMap<string,RuleChanges>;readonly others:readonly string[]}>();
const approvedPolicyRef=(branch:string)=>`refs/crucible/approved-policy/${branch}/`;
export function factoryWorkspaceBranch(id: string): string {
  if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error('Invalid workspace job identity');
  return `factory/${id}`;
}
export class TargetCollision extends Error {
  readonly paths:string[];
  constructor(paths:string[]){
    super(`Untracked or ignored target paths would be overwritten by the candidate: ${JSON.stringify(paths)}`);
    this.name='TargetCollision';this.paths=paths;
  }
}
export class TargetWorktreeDirty extends Error {
  readonly paths:string[];
  constructor(paths:string[]){
    super('Target worktree is dirty');
    this.paths=paths;
  }
}
/** The owner's own folder stops the delivery, and only they can clear it. Nothing was delivered. `resume` says when to try again. */
export class TargetObstructed extends Error {
  readonly paths:string[];readonly resume:string;
  constructor(message:string,paths:string[],resume:string){
    super(message);this.name='TargetObstructed';this.paths=paths;this.resume=resume;
  }
}
/** Tracked files changed but not committed: the Developer that owns the worktree commits or discards them. */
export class UncommittedChangesError extends Error {
  readonly paths:string[];
  constructor(paths:string[]){
    super(`Commit or discard these uncommitted changes to tracked files, then submit again: ${paths.slice(0,20).join(', ')}${paths.length>20?` and ${paths.length-20} more`:''}`);
    this.name='UncommittedChanges';this.paths=paths;
  }
}
export class KeepWorktreeError extends Error {
  readonly bytesFreed:number=0;
}
const removedDependencies=(bytes:number,failed:number)=>(bytes?'; removed only its dependency and cache folders':'')+
  (failed?`; could not remove ${failed} of its dependency and cache folders`:'');
/** Files in the worktree exist nowhere else, so it stays. `bytesFreed` counts the dependency directories removed from it. */
class LeftoverFilesError extends KeepWorktreeError {
  readonly count:number;
  override readonly bytesFreed:number;
  constructor(count:number,bytesFreed=0,failed=0){
    super(`has files that exist nowhere else (${count})`+removedDependencies(bytesFreed,failed));
    this.count=count;this.bytesFreed=bytesFreed;
  }
}
/** A Git repository inside a dependency or cache folder can hold commits that exist nowhere else. */
class NestedRepositoryError extends KeepWorktreeError {
  readonly names:string[];
  override readonly bytesFreed:number;
  constructor(names:string[],bytesFreed=0,failed=0){
    super(`has a Git repository of its own in ${listPaths(names)}, with commits that can exist nowhere else`+removedDependencies(bytesFreed,failed));
    this.names=names;this.bytesFreed=bytesFreed;
  }
}
/**
 * Git repositories below the dependency and cache folders of a worktree, as paths with forward slashes. `cleared` names further folders that
 * removal deletes without asking, and `from` limits the search to one folder.
 */
function nestedRepositories(root:string,cleared:string[],from=''):string[]{
  const found:string[]=[],pending=[from];
  while(pending.length){
    const folder=pending.pop()!;
    let entries;
    try{entries=readdirSync(toNamespacedPath(join(root,folder)),{withFileTypes:true});}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
    const parts=folder.split('/'),names=new Map(entries.map(entry=>[entry.name,entry]));
    const disposable=parts.some(part=>disposableDirectories.includes(part))||cleared.some(name=>folder===name||folder.startsWith(name+'/'));
    if(folder&&disposable&&(names.has('.git')||names.get('HEAD')?.isFile()&&names.get('objects')?.isDirectory()&&names.get('refs')?.isDirectory())){
      found.push(folder);continue;
    }
    for(const entry of entries)if(entry.isDirectory()&&entry.name!=='.git')pending.push(folder?folder+'/'+entry.name:entry.name);
  }
  return found.sort();
}
/** A file that a delivery changes, with the mode and content it has on each side that has it. */
interface TreeChange {name:string;base?:string;candidate?:string}
interface TreeChanges {files:TreeChange[];modules:{name:string;base:boolean;candidate:boolean}[]}
/** What is at this path, a link itself included. Node's `throwIfNoEntry` still throws when a parent is a file. */
const present=(path:string)=>{
  try{return lstatSync(toNamespacedPath(path),{throwIfNoEntry:false});}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOTDIR')return;throw error;}
};
const listPaths=(paths:string[])=>paths.slice(0,10).map(path=>JSON.stringify(path)).join(', ')+(paths.length>10?` and ${paths.length-10} more`:'');
/** Git's own words for a failure, without the command line. */
const gitReason=(error:unknown)=>{
  const {stderr,message}=error as {stderr?:string;message?:string};
  const text=(stderr?.trim()||message||String(error)).split(/\r?\n/).filter(Boolean).slice(0,5).join(' ').trim();
  return /[.!?]$/.test(text)?text:text+'.';
};
/** What a worktree's Git directory holds while a rebase or bisect is under way there. */
const operationFiles=['rebase-apply','rebase-merge','BISECT_START'];
/** The Git directory of the repository and of each of its linked worktrees. */
function worktreeAdmins(common:string):string[]{
  const linked=join(common,'worktrees');
  const registrations=lstatSync(linked,{throwIfNoEntry:false});
  if(registrations&&!registrations.isDirectory())throw new KeepWorktreeError('worktree registrations cannot be verified');
  const entries=registrations?readdirSync(linked,{withFileTypes:true}):[];
  if(entries.some(entry=>entry.isSymbolicLink()))throw new KeepWorktreeError('worktree registrations cannot be verified');
  return [common,...entries.filter(entry=>entry.isDirectory()).map(entry=>join(linked,entry.name))];
}
/** Whether a rebase in this Git directory will move or restore the branch when it ends. Its HEAD is detached meanwhile. */
function rebasing(admin:string,branch:string):boolean{
  const lines=(name:string)=>{
    try{return readFileSync(join(admin,name),'utf8').split(/\r?\n/);}
    catch(error){if(['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))return [];throw error;}
  };
  // `update-refs` names a stacked branch that `rebase --update-refs` moves too. The end of a bisect only checks the branch out again.
  return ['rebase-merge/head-name','rebase-apply/head-name','rebase-merge/update-refs'].some(name=>lines(name).includes('refs/heads/'+branch));
}

/** The folder of the worktree that this Git directory belongs to. Undefined when it was deleted: nobody can end a rebase there. */
function operationFolder(admin:string,common:string,primary:()=>string):string|undefined{
  // Without its `gitdir` file Git no longer knows the worktree.
  if(admin!==common&&!present(join(admin,'gitdir')))return;
  const folder=admin===common?primary():dirname(resolve(admin,readFileSync(join(admin,'gitdir'),'utf8').trimEnd()));
  // Git locks a worktree that is only away, such as on a drive that is not connected.
  return present(folder)||present(join(admin,'locked'))?folder:undefined;
}
/** Whether a bisect in this Git directory checks the branch out again when it ends. */
function bisecting(admin:string,branch:string):boolean{
  try{return readFileSync(join(admin,'BISECT_START'),'utf8').trim()===branch;}
  catch(error){if(['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))return false;throw error;}
}

export class GitDelivery {
  private readonly alternateObjects?:string;
  constructor(alternateObjects?:string) {this.alternateObjects=alternateObjects;}

  private environment(settings:NodeJS.ProcessEnv={}) {
    return projectGitEnvironment(process.env,this.alternateObjects
      ?{...settings,GIT_ALTERNATE_OBJECT_DIRECTORIES:JSON.stringify(this.alternateObjects)}:settings);
  }

  async command(cwd: string, ...args: string[]): Promise<string> {
    const stdout=await this.commandRaw(cwd,...args);
    return args.includes('-z')?stdout:stdout.trim();
  }

  async commandRaw(cwd: string, ...args: string[]): Promise<string> {
    const command=process.platform==='win32'?['-c','core.longpaths=true',...args]:args;
    const {stdout}=await execute(installedGit(cwd), command, { cwd, env:this.environment(), windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
    return stdout;
  }

  /** Runs Git with text on its standard input, and optionally another index file. */
  async commandWith(cwd:string,input:string,args:string[],settings:NodeJS.ProcessEnv={}):Promise<string>{
    const command=process.platform==='win32'?['-c','core.longpaths=true',...args]:args;
    const running=execute(installedGit(cwd),command,{cwd,env:{...this.environment(),...settings},windowsHide:true,timeout:60000,maxBuffer:64*1024*1024});
    running.child.stdin!.on('error',()=>{}); // The exit below carries the failure.
    running.child.stdin!.end(input);
    return (await running).stdout;
  }

  async featureHead(repo:string,branch:string):Promise<string|undefined>{
    const ref='refs/heads/'+branch;
    await this.command(repo,'check-ref-format',ref);
    const refs=await this.command(repo,'for-each-ref','--ignore-case','--format=%(refname) %(objectname) %(symref)',ref);
    const matches=refs.split('\n').filter(line=>line.split(' ')[0]!.toLowerCase()===ref.toLowerCase());
    if(!matches.length){
      // for-each-ref omits symbolic refs whose destination does not exist.
      try{await this.command(repo,'symbolic-ref','--quiet','--no-recurse',ref);}
      catch(error){if((error as {code?:number}).code===1)return;throw error;}
      throw Error('Choose a direct branch. Symbolic aliases are refused.');
    }
    const [name,sha,symbolic]=matches[0]!.split(' ');
    if(matches.length!==1||name!==ref||symbolic||!sha)throw Error('Choose an exact, direct branch. Symbolic and case aliases are refused.');
    return sha;
  }

  async createFeature(repo:string,branch:string,integration:string,base:string){
    await this.command(repo,'check-ref-format','refs/heads/'+integration);
    await this.command(repo,'check-ref-format','refs/heads/'+branch);
    // What the owner approved on an earlier branch of this name says nothing about the new one.
    for(const commit of await this.approvedPolicyCommits(repo,branch))await this.command(repo,'update-ref','-d',approvedPolicyRef(branch)+commit);
    await this.refTransaction(repo,'crucible: create delivery branch',async send=>{
      await send(`verify refs/heads/${integration} ${base}\noption no-deref\ncreate refs/heads/${branch} ${base}\nprepare`,'prepare: ok');
      await send('commit','commit: ok');
    });
  }

  /** Deletes a delivery branch only while it still points at the given commit and nobody works on it. */
  async discardFeature(repo:string,branch:string,expected:string){
    await this.command(repo,'check-ref-format','refs/heads/'+branch);
    await this.deleteUnusedBranch(repo,branch,expected,'crucible: discard unused delivery branch');
  }

  /**
   * The branches that a worktree still needs, each with the reason: it is checked out there, or a rebase or bisect there returns to it. Git
   * itself refuses to delete those. `leaving` names worktrees that do not count, because the caller deletes them as well.
   */
  async branchesInUse(repo:string,branches:readonly string[],leaving:readonly string[]=[]):Promise<string[]>{
    const folderOf=(record:string[])=>record[0]!.slice('worktree '.length),counts=(folder:string)=>!leaving.some(item=>samePath(item,folder));
    const records=await this.worktreeRecords(repo),common=await this.command(repo,'rev-parse','--path-format=absolute','--git-common-dir');
    const admins=worktreeAdmins(common);
    return branches.flatMap(branch=>{
      const holder=records.find(record=>record.includes('branch refs/heads/'+branch)&&counts(folderOf(record)));
      if(holder)return `${branch} is checked out in ${folderOf(holder)}`;
      for(const admin of admins){
        const operation=rebasing(admin,branch)?'rebase':bisecting(admin,branch)?'bisect':undefined;
        const folder=operation&&operationFolder(admin,common,()=>folderOf(records[0]!));
        if(folder&&counts(folder))return `a Git ${operation} of ${branch} is under way in ${folder}`;
      }
      return [];
    });
  }

  private async deleteUnusedBranch(repo:string,branch:string,commit:string,message:string,leaving:readonly string[]=[]){
    await this.refTransaction(repo,message,async send=>{
      await send(`option no-deref\ndelete refs/heads/${branch} ${commit}\nprepare`,'prepare: ok');
      // With the branch locked: a rebase that started since the caller looked has written its files by now.
      const [used]=await this.branchesInUse(repo,[branch],leaving);
      if(used)throw new KeepWorktreeError(used);
      await send('commit','commit: ok');
    });
  }

  /** The newest commit of the target branch that the feature branch contains. */
  async forkPoint(repo:string,integration:string,feature:string):Promise<string|undefined>{
    let fork:string;
    try{
      // Same hardening as hasCommitAncestor: no replacement refs, grafts or commit-graph cache can move the fork.
      const {stdout}=await execute(installedGit(repo),['--no-lazy-fetch','--no-replace-objects','-c','core.commitGraph=false',
        'merge-base',integration,feature],{cwd:repo,windowsHide:true,timeout:60000,env:this.environment({GIT_GRAFT_FILE:devNull})});
      fork=stdout.trim();
    }catch(error){if((error as {code?:number}).code===1)return;throw error;}
    if(!await this.hasCommitAncestor(repo,fork,integration,{strict:true})||!await this.hasCommitAncestor(repo,fork,feature,{strict:true}))
      throw Error('Could not prove where the delivery branch forked from the target branch.');
    return fork;
  }

  /** Policy files that differ between two commits. */
  async changedPolicyFiles(repo:string,from:string,to:string,files:string[]):Promise<string[]>{
    const changed=await this.command(repo,'--no-lazy-fetch','--no-replace-objects','--literal-pathspecs',
      'diff','--no-ext-diff','--no-textconv','--no-renames','--ignore-submodules=none','--name-only',from,to,'--',...files);
    return changed.split('\n').map(line=>line.trim()).filter(Boolean);
  }

  /** A file's text in a commit, or nothing when it has none there. */
  async fileAt(repo:string,commit:string,file:string):Promise<string>{
    const entry=await this.command(repo,'--no-replace-objects','--literal-pathspecs','ls-tree',commit,'--',file);
    if(!entry)return '';
    if(!/^100(?:644|755) blob /.test(entry))throw new DeliveryPolicyChanged(`${file} must stay a regular file.`);
    return (await this.commandRaw(repo,'--no-replace-objects','show',`${commit}:${file}`)).replaceAll('\r\n','\n');
  }

  /** What two commits differ in, by rules document. The other policy files are only named. */
  async policyChanges(repo:string,from:string,to:string,files:string[]):Promise<{readonly rules:ReadonlyMap<string,RuleChanges>;readonly others:readonly string[]}>{
    // Two commits never differ in another way later, and every check of a delivery branch compares the same ones.
    const key=JSON.stringify([repo,from,to,files]),known=comparedPolicy.get(key);
    if(known)return known;
    const changed=from===to?[]:await this.changedPolicyFiles(repo,from,to,files),rules=new Map<string,RuleChanges>();
    for(const file of changed.filter(isArchitectureRecord))
      rules.set(file,ruleChanges(file,...await Promise.all([this.fileAt(repo,from,file),this.fileAt(repo,to,file)])));
    const found={rules,others:changed.filter(file=>!isArchitectureRecord(file))};
    if(comparedPolicy.size>=200)comparedPolicy.delete(comparedPolicy.keys().next().value!);
    if([from,to].every(commit=>/^[a-f0-9]{40,64}$/.test(commit)))comparedPolicy.set(key,found);
    return found;
  }

  /** The commits on a delivery branch whose changes to the rules documents the owner approved (#1461). */
  async approvedPolicyCommits(repo:string,branch:string):Promise<string[]>{
    const prefix=approvedPolicyRef(branch),refs=await this.command(repo,'for-each-ref','--format=%(refname)',prefix);
    return refs.split('\n').filter(ref=>ref.startsWith(prefix)&&/^[a-f0-9]{40,64}$/.test(ref.slice(prefix.length))).map(ref=>ref.slice(prefix.length));
  }
  async approvePolicy(repo:string,branch:string,commit:string):Promise<void>{
    await this.command(repo,'update-ref',approvedPolicyRef(branch)+commit,commit);
  }
  /** What those commits changed against the integration branch. `within` counts only the ones that one of these commits contains. */
  async approvedPolicyChanges(project:GitProject,within?:string[]){
    const {repo,delivery:scope}=project,made=[];
    if(!scope)return [];
    const integration=await this.featureHead(repo,scope.integration);
    for(const commit of await this.approvedPolicyCommits(repo,scope.branch)){
      if(within){
        let known=false;
        for(const tip of within)known||=await this.hasCommitAncestor(repo,commit,tip,{strict:true});
        if(!known)continue;
      }
      const fork=integration&&await this.forkPoint(repo,integration,commit)||scope.base;
      made.push((await this.policyChanges(repo,fork,commit,scope.policyFiles)).rules);
    }
    return made;
  }

  /** The repository a worktree belongs to, by its real location. */
  async commonDirectory(cwd:string):Promise<string>{
    return commonDirectoryOnDisk(cwd)??realpathSync.native(await this.command(cwd,'rev-parse','--path-format=absolute','--git-common-dir'));
  }

  /**
   * The commit that a delivery branch is compared with. The ticket may have brought in the newer integration branch (#1465). Then that one
   * counts: what the owner approved there since is no change of this branch, and taking it back is one.
   */
  async deliveryStart({repo,delivery}:GitProject,tip:string):Promise<string>{
    const {base,integration:name}=delivery!,integration=await this.featureHead(repo,name),fork=integration&&await this.forkPoint(repo,integration,tip);
    return fork&&await this.hasCommitAncestor(repo,base,fork,{strict:true})?fork:base;
  }

  async checkDelivery(project:GitProject,tip:string){
    const scope=project.delivery;
    if(!scope)return;
    if(scope.branch!==project.target||scope.integration.toLowerCase()===project.target.toLowerCase()||
      !await this.hasCommitAncestor(project.repo,scope.head,tip,{strict:true}))
      throw Error('The delivery branch was redirected or rewritten after admission.');
    const approved=await this.deliveryStart(project,tip);
    if(tip===approved)return;
    const {rules,others}=await this.policyChanges(project.repo,approved,tip,scope.policyFiles);
    const changed=[...others];
    if(rules.size){
      const made=await this.approvedPolicyChanges(project);
      for(const [file,changes] of rules)
        if(!changesNothing(withoutChanges(changes,made.flatMap(item=>item.get(file)??[]))))changed.push(file);
    }
    if(changed.length){
      const rulesOnly=changed.every(isArchitectureRecord);
      throw new DeliveryPolicyChanged(`Delivery branch policy differs from ${scope.integration}: ${changed.join(', ')}. `+(rulesOnly
        ?`This clone knows no approval for these changes. If they were approved in another clone, merge the pull request into ${scope.integration}, or make them there, and then merge ${scope.integration} into ${scope.branch}. If ${scope.integration} changed the same rule meanwhile, the owner approves it again with a line that starts "Change the recorded invariant <its number or ID>:".`
        :`Make these changes on ${scope.integration}, merge it into ${scope.branch}, and take them out of this work.`));
    }
  }

  async target(project: GitProject, { refOnly = false } = {}): Promise<string> {
    if(project.delivery){
      const [tip,integration]=await Promise.all([this.featureHead(project.repo,project.target),
        this.featureHead(project.repo,project.delivery.integration)]);
      if(!integration)throw Error('The approved target branch is missing.');
      if(!tip)throw Error('The admitted delivery branch is missing.');
      await this.checkDelivery(project,tip);
      return tip;
    }
    if (project.target.startsWith('-')) throw new Error('Invalid target branch');
    await this.command(project.repo, 'check-ref-format', '--branch', project.target);
    const tip=await this.command(project.repo, 'rev-parse', '--verify', `refs/heads/${project.target}${refOnly ? '' : '^{commit}'}`);
    await this.assertDirectTarget(project);
    return tip;
  }

  /**
   * Refuses a target that only points to another branch. A delivery would move that other branch, which nobody chose, and would not see
   * the worktree that has it checked out.
   */
  private async assertDirectTarget({repo,target}:{repo:string;target:string}):Promise<void>{
    const aimed=await this.command(repo,'symbolic-ref','--quiet','--no-recurse','refs/heads/'+target)
      .catch(error=>{if((error as {code?:number}).code===1)return '';throw error;});
    if(aimed)throw Error(`The target branch ${target} is only another name for ${aimed.replace(/^refs\/heads\//,'')}. Choose the branch itself as the target.`);
  }

  async changedPath(cwd:string,base:string|undefined,candidate:string|undefined,path:string,signal:AbortSignal){
    const commit=(id:string|undefined):id is string=>typeof id==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id);
    if(!commit(base)||!commit(candidate))return 'unavailable';
    // The sandboxed evidence reader can run as another Windows user. Trust its bound repository for this read.
    const args=['-c',`safe.directory=${resolve(cwd).replaceAll('\\','/')}`,'--no-replace-objects',
      'diff','--no-ext-diff','--no-textconv','--ignore-submodules=none','--name-status','-z','--find-renames','-l500',base,candidate,'--'];
    if(process.platform==='win32')args.unshift('-c','core.longpaths=true');
    try{
      const {stdout,stderr}=await execute(installedGit(cwd),args,{cwd,signal,windowsHide:true,maxBuffer:1024*1024,
        env:projectGitEnvironment(process.env,{GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'})});
      const fields=stdout.split('\0');
      for(let index=0; index<fields.length-1;){
        const state=fields[index++]!,original=fields[index++]!;
        const destination=/^[RC]/.test(state)?fields[index++]:undefined;
        if(original===path||destination===path)return 'matched';
      }
      return stderr?'unavailable':'absent';
    }catch{return 'unavailable';}
  }

  async create(project: GitProject & WorkspaceVerification, id: string, path: string, reservedBase?: string): Promise<Workspace> {
    const branch = factoryWorkspaceBranch(id);
    const base = reservedBase ?? await this.target(project);
    if (!/^[a-f0-9]{40,64}$/.test(base)) throw new Error('Invalid reserved base');
    const destination = resolve(path);
    const workspace=():Workspace=>{
      const missing=missingWorkspaceTools(destination,project);
      return {path:destination,branch,base,...(missing.length?{missingToolsAtSetup:missing}:{})};
    };
    const existing = await this.registeredWorktree(project.repo, destination);
    if (existing) {
      if (!existing.includes(`branch refs/heads/${branch}`)) throw new Error('Workspace belongs to another branch');
      return workspace();
    }
    const {checkoutRepo,checkoutPath} = this.worktreeAddPath(project.repo, destination);
    const ref = `refs/heads/${branch}`;
    const branches = (await this.command(project.repo, 'for-each-ref', '--format=%(refname)', ref)).split('\n');
    if (branches.includes(ref)) await this.command(checkoutRepo, 'worktree', 'add', '--', checkoutPath, branch);
    else await this.command(checkoutRepo, 'worktree', 'add', '-b', branch, '--', checkoutPath, base);
    return workspace();
  }

  /** Reserve a fresh checkout beside the logical check path. Retry only cleanup already requested. */
  async prepareDetachedWorktree(repo: string, logical: string, candidate: string, state=dirname(logical), objectOnly=false): Promise<CheckCheckout> {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(candidate)) throw Error('Invalid check candidate');
    logical=resolve(logical);
    if(!insidePath(state,logical))throw Error('Check checkout is outside this Crucible state');
    const root=dirname(logical);
    mkdirSync(root,{recursive:true});
    const retired='.retired';
    const retryUntil=Date.now()+30_000;
    for(const entry of readdirSync(root)){
      if(Date.now()>=retryUntil)break;
      if(!entry.endsWith(retired))continue;
      const predecessor=resolve(root,entry.slice(0,-retired.length));
      if(isCheckCheckout(logical,predecessor))await this.removeDetachedWorktree(repo,predecessor,undefined,state).catch(()=>{});
    }
    const repository=realpathSync.native(repo),owner=randomUUID();
    let path=mkdtempSync(logical+'-');
    while(existsSync(path+'.active')||existsSync(path+retired)){
      rmdirSync(path);
      path=mkdtempSync(logical+'-');
    }
    writeFileSync(path+'.active',JSON.stringify({repository,owner,identity:checkoutIdentity(path),...(objectOnly?{objectOnly:true}:{})}),{flag:'wx',flush:true});
    try {
      const {checkoutRepo,checkoutPath} = this.worktreeAddPath(repo,path);
      await this.command(checkoutRepo,'-c',`core.hooksPath=${devNull}`,'worktree','add','--detach','--lock',
        '--reason',checkLock(owner),...(objectOnly?['--no-checkout']:[]),'--',checkoutPath,candidate);
      return {path,owner};
    } catch (error) {
      await this.removeDetachedWorktree(repo,path,owner,state).catch(()=>{});
      throw error;
    }
  }

  async removeDetachedWorktree(repo:string,path:string,expectedOwner?:string,state=dirname(path)):Promise<number|undefined>{
    if(!insidePath(state,path)||!insidePath(state,path+'.retired'))throw Error('Check checkout is outside this Crucible state');
    const bytes=await withCheckoutRemovalLock(state,path,remove=>this.retireDetachedWorktree(repo,path,state,remove,expectedOwner));
    return bytes==='busy'?undefined:bytes;
  }

  private async retireDetachedWorktree(repo:string,path:string,state:string,remove:CheckoutRemoval,expectedOwner?:string):Promise<number|'busy'|undefined>{
    const active=path+'.active',retired=path+'.retired';
    const marker=(expectedOwner?[retired,active]:[retired]).find(file=>lstatSync(file,{throwIfNoEntry:false})?.isFile());
    if(!marker)return;
    const owner=JSON.parse(readFileSync(marker,'utf8'));
    if(typeof owner.owner!=='string'||expectedOwner&&owner.owner!==expectedOwner)return;
    const verifyDirectory=()=>{
      const identity=checkoutIdentity(path);
      if(identity&&identity!==owner.identity)throw Error(`Check checkout ${path} changed ownership`);
      return identity;
    };
    if(owner.repository!==realpathSync.native(repo))throw Error(`Check checkout ${path} belongs to another repository`);
    if(marker===active)renameSync(active,retired);
    const identity=verifyDirectory();
    const expectedLock='locked '+checkLock(owner.owner);
    const registration=async()=>{
      const record=await this.registeredWorktree(repo,path);
      if(record){
        const lock=lockedWorktree(record);
        const retired=!identity&&!lock&&record.some(field=>field.startsWith('prunable '));
        if(!record.includes('detached')||(lock!==expectedLock&&!retired))throw Error(`Check checkout ${path} changed Git ownership or lock`);
      }
      verifyDirectory();
      return record;
    };
    const adapter=new HerdrAdapter(),native=join(state,'native');
    const verifyNoWriters=()=>{
      if(!insidePath(state,native))throw new KeepWorktreeError('invocation ownership evidence is unavailable');
      if(!lstatSync(native,{throwIfNoEntry:false}))return;
      const intakes=readdirSync(native,{withFileTypes:true}).filter(entry=>entry.isDirectory());
      if(intakes.some(entry=>{
        const artifacts=join(native,entry.name,'artifacts');
        return !insidePath(native,artifacts)||!adapter.workspaceWritersStopped(artifacts,path);
      }))throw new KeepWorktreeError('an invocation can still own the check checkout');
    };
    const bytes=await this.removeOwnedWorktree(repo,path,state,identity,registration,remove,expectedLock,verifyNoWriters,undefined,owner.objectOnly===true);
    if(bytes!=='busy')rmSync(retired,{force:true});
    return bytes;
  }

  async removeWorktree(repo:string,path:string,state:string,branch:string,commit:string,
    retire?:WorktreeRetirement,verifyNoWriters?:()=>void,discard=false,delivered=false):Promise<number|'busy'>{
    if(!insidePath(state,path)||!insidePath(state,path+'.cleanup'))throw Error('Worktree is outside this Crucible state');
    return withCheckoutRemovalLock(state,path,remove=>this.retireAssignmentWorktree(repo,path,state,branch,commit,remove,retire,verifyNoWriters,discard,delivered));
  }

  private async retireAssignmentWorktree(repo:string,path:string,state:string,branch:string,commit:string,
    remove:CheckoutRemoval,retire?:WorktreeRetirement,verifyNoWriters?:()=>void,discard=false,delivered=false):Promise<number|'busy'>{
    const registration=async()=>{
      const records=await this.worktreeRecords(repo);
      const record=records.find(fields=>fields[0]?.startsWith('worktree ')&&samePath(fields[0].slice(9),path));
      if(record&&(record===records[0]||!record.includes('branch refs/heads/'+branch)||!record.includes('HEAD '+commit)||
          lockedWorktree(record)))throw new KeepWorktreeError('Worktree changed Git ownership or is locked');
      return record;
    };
    const record=await registration();
    const identity=checkoutIdentity(path),marker=path+'.cleanup';
    const retained=lstatSync(marker,{throwIfNoEntry:false});
    if(!record&&!retained?.isFile())throw Error('An unregistered worktree needs its retained cleanup intent');
    let intent:string|undefined;
    if(identity){
      const expected=JSON.stringify({identity,branch,commit,repo:realpathSync.native(repo)});
      if(retained){
        if(!retained.isFile()||readFileSync(marker,'utf8')!==expected)throw Error('Worktree changed cleanup ownership');
      }else intent=expected;
    }
    const bytes=await this.removeOwnedWorktree(repo,path,state,identity,registration,remove,undefined,verifyNoWriters,{
      retire,discard,delivered,
      mark:()=>{if(intent)writeFileSync(marker,intent,{flag:'wx',flush:true});},
    }).catch(async error=>{
      if(!delivered||!(error instanceof LeftoverFilesError||error instanceof NestedRepositoryError))throw error;
      verifyNoWriters?.();
      if(checkoutIdentity(path)!==identity)throw Error('Worktree changed cleanup ownership');
      const {bytes,failed}=await this.removeDependencies(path,state);
      throw error instanceof NestedRepositoryError?new NestedRepositoryError(error.names,bytes,failed):new LeftoverFilesError(error.count,bytes,failed);
    });
    if(bytes!=='busy')rmSync(marker,{force:true});
    return bytes;
  }

  private async assertTrackedFilesClean(path:string):Promise<Set<string>>{
    const status=await this.command(path,'--no-optional-locks','-c','core.fsmonitor=false','status','--porcelain=v1',
      '--untracked-files=no','--ignore-submodules=none');
    const indexed=(await this.command(path,'ls-files','-v','--stage','-z')).split('\0').filter(Boolean);
    if(status||indexed.some(entry=>!entry.startsWith('H ')))throw new UncommittedChangesError([path]);
    for(const entry of indexed){
      if(!entry.startsWith('H 160000 '))continue;
      const submodule=toNamespacedPath(join(path,entry.slice(entry.indexOf('\t')+1)));
      const present=lstatSync(submodule,{throwIfNoEntry:false});
      if(present&&(!present.isDirectory()||readdirSync(submodule).length))
        throw new KeepWorktreeError('an initialized submodule has files the parent index cannot verify');
    }
    return new Set(indexed.map(entry=>entry.slice(entry.indexOf('\t')+1)));
  }

  /** Runs Git in a worktree folder without letting it discover a repository above that folder's parent. */
  private async isolated(path:string,...args:string[]):Promise<string>{
    const command=process.platform==='win32'?['-c','core.longpaths=true',...args]:args;
    const {stdout}=await execute(installedGit(path),command,{cwd:path,env:this.environment({GIT_CEILING_DIRECTORIES:dirname(path)}),
      windowsHide:true,timeout:60000,maxBuffer:8*1024*1024});
    return args.includes('-z')?stdout:stdout.trim();
  }

  /** The folder is this repository's own linked worktree: its top level is the folder, its common directory is the repository's, and the registration points back at it. */
  private async assertOwnedCheckout(repo:string,path:string):Promise<void>{
    const gitFile=join(path,'.git');
    const [root,common,admin]=(await this.isolated(path,'rev-parse','--path-format=absolute','--show-toplevel','--git-common-dir','--git-dir')
      .catch((error:unknown)=>{throw new KeepWorktreeError('Git metadata is unavailable and residual files cannot be verified: '+(error as Error).message);})).split(/\r?\n/);
    const repoCommon=await this.command(repo,'rev-parse','--path-format=absolute','--git-common-dir');
    const backlink=admin&&join(admin,'gitdir');
    const registrations=join(repoCommon,'worktrees');
    if(!root||!common||!admin||!samePath(root,path)||!samePath(common,repoCommon)||!samePath(dirname(admin),registrations)||
      !lstatSync(registrations,{throwIfNoEntry:false})?.isDirectory()||!lstatSync(admin,{throwIfNoEntry:false})?.isDirectory()||
      !backlink||!lstatSync(backlink,{throwIfNoEntry:false})?.isFile()||!samePath(resolve(admin,readFileSync(backlink,'utf8').trimEnd()),gitFile))
      throw new KeepWorktreeError('Worktree changed Git ownership');
  }

  /**
   * What the owner would lose by removing an assignment worktree, read only after the folder is verified to be this repository's own
   * linked worktree. A folder that is not (its .git file is gone, so Git would read an enclosing repository) is `broken` and never read.
   */
  async inspectAssignmentWorktree(repo:string,path:string):Promise<{broken?:string;dirty:string[];leftovers:string[]}>{
    const present=lstatSync(path,{throwIfNoEntry:false});
    if(!present)return {dirty:[],leftovers:[]};
    if(!present.isDirectory())return {broken:'it is not a folder',dirty:[],leftovers:[]};
    if(!lstatSync(join(path,'.git'),{throwIfNoEntry:false})?.isFile()){
      if(!readdirSync(toNamespacedPath(path)).length)return {dirty:[],leftovers:[]};
      return {broken:'its .git file is missing, so Git cannot tell which repository it belongs to',dirty:[],leftovers:[]};
    }
    try{await this.assertOwnedCheckout(repo,path);}
    catch(error){return {broken:(error as Error).message,dirty:[],leftovers:[]};}
    const lines=(text:string,separator:string|RegExp)=>text.split(separator).filter(Boolean);
    const dirty=lines(await this.isolated(path,'--no-optional-locks','diff','--ignore-submodules=none','--name-only','HEAD').catch(()=>''),/\r?\n/);
    const {specs,allowed}=await this.leftoverPathspecs(path);
    const leftovers=lines(await this.isolated(path,'-c','core.fsmonitor=false','ls-files','--others','-z','--','.',...specs),'\0');
    return {dirty,leftovers:[...leftovers,...(await this.unsavedRepositories(path,allowed)).map(name=>name+'/')]};
  }

  /** Pathspecs that exclude the disposable directories (the ones removal may delete without asking), shared by the check, the survey and --discard. */
  private async leftoverPathspecs(path:string):Promise<{specs:string[];allowed:string[]}>{
    const localRules=await this.isolated(path,'ls-files','--','.gitignore');
    const allowed:string[]=[];
    if(localRules==='.gitignore'){
      for(const dir of factoryDirectories){
        const rule=await this.isolated(path,'check-ignore','--verbose','--',dir+'/')
          .catch(error=>{if(error.code===1)return '';throw error;});
        if(/^\.gitignore:\d+:[^!]/.test(rule))allowed.push(dir);
      }
    }
    return {specs:[...disposableDirectories.map(name=>`:(exclude,glob)**/${name}/**`),
      ...allowed.map(name=>`:(exclude,glob,top)${name}/**`)],allowed};
  }

  /** The owner chose to discard: tracked changes and every untracked or ignored file except the disposable directories. Only runs on a verified worktree. */
  private async discardWorktreeChanges(path:string):Promise<void>{
    await this.isolated(path,'reset','--hard','--quiet');
    await this.isolated(path,'clean','-ffdxq','--','.',...(await this.leftoverPathspecs(path)).specs);
  }

  /** The directories that a committed .gitignore ignores by name. Local excludes and rules such as `local/*`, which name no directory, do not count. */
  private async ignoredByProject(path:string,directories:string[],tracked:Set<string>):Promise<Set<string>>{
    const ignored=new Set<string>();
    if(!directories.length)return ignored;
    const running=execute(installedGit(path),['-c','core.longpaths=true','check-ignore','--verbose','-z','--stdin'],{cwd:path,
      env:this.environment({GIT_CEILING_DIRECTORIES:dirname(path)}),windowsHide:true,timeout:60000,maxBuffer:8*1024*1024});
    running.child.stdin!.on('error',()=>{}); // The exit below carries the failure.
    // Without a trailing slash: `dist/*` would match `dist/`, although it ignores only the contents and may have exceptions.
    running.child.stdin!.end(directories.map(name=>name+'\0').join(''));
    const {stdout}=await running.catch(error=>{if(error.code===1)return {stdout:''};throw error;});
    const fields=stdout.split('\0');
    for(let index=0;index+3<fields.length;index+=4)
      if(tracked.has(fields[index]!)&&!/^!|(?:^|\/)\*+\/?$/.test(fields[index+2]!))ignored.add(fields[index+3]!);
    return ignored;
  }

  /** Dependencies and caches of a delivered worktree that stays for its other files. A file still in use leaves its folder for the next sweep. */
  private async removeDependencies(path:string,state:string):Promise<{bytes:number;failed:number}>{
    const tracked=new Set((await this.isolated(path,'ls-files','-z')).split('\0').filter(Boolean));
    const directories=(await this.isolated(path,'-c','core.fsmonitor=false','ls-files','--others','--ignored',
      '--exclude-per-directory=.gitignore','--directory','-z')).split('\0')
      .filter(name=>name.endsWith('/')&&disposableDirectories.includes(basename(name))).map(name=>name.slice(0,-1));
    let bytes=0,failed=0;
    for(const name of await this.ignoredByProject(path,directories,tracked)){
      if((await this.unsavedRepositories(path,[name],name)).length)continue;
      try{bytes+=await removeOwnedDirectory(state,join(path,name));}
      catch{failed++;}
    }
    return {bytes,failed};
  }

  /**
   * The repositories below dependency and cache folders with a commit that no branch of a remote is known to have. A plain clone, as package managers
   * make them, can be made again. Edits without a commit don't count there, as in any dependency.
   */
  private async unsavedRepositories(path:string,cleared:string[],from=''):Promise<string[]>{
    const unsaved:string[]=[];
    for(const name of nestedRepositories(path,cleared,from)){
      // Git doesn't record where a tag came from, so a tag outside every remote branch counts too. What can't be read counts as unsaved.
      const missing=await this.isolated(join(path,name),'--no-replace-objects','rev-list','--max-count=1','--all','HEAD','--not','--remotes')
        .catch(()=>'unknown');
      if(missing||!await this.isolated(join(path,name),'rev-parse','--is-inside-git-dir').catch(()=>''))unsaved.push(name);
    }
    return unsaved;
  }

  private async assertAssignmentFiles(path:string,tracked:Set<string>,manifest?:Map<string,string>,delivered=false,discard=false):Promise<void>{
    const {specs,allowed}=await this.leftoverPathspecs(path);
    // Without standard excludes Git lists both ignored and untracked files. Exclude descendants, not files
    // that merely have the same name as a disposable directory.
    // Build output can hold a hundred thousand files, whose names alone exceed the usual limit.
    const {stdout:files}=await execute(installedGit(path),['-c','core.longpaths=true','-c','core.fsmonitor=false','ls-files','--others','-z','--','.',...specs],
      {cwd:path,env:this.environment(),windowsHide:true,timeout:60000,maxBuffer:64*1024*1024});
    let leftovers=files.split('\0').filter(Boolean);
    const builds:string[]=[];
    if(delivered&&leftovers.length){
      const outputs=new Set<string>();
      for(const file of leftovers){
        const parts=file.split('/');
        parts.slice(0,-1).forEach((part,index)=>{if(buildDirectories.includes(part))outputs.add(parts.slice(0,index+1).join('/'));});
      }
      const parents=[...outputs].map(name=>name.split('/').slice(0,-1).join('/')).filter(Boolean);
      const ignored=await this.ignoredByProject(path,[...new Set([...outputs,...parents])],tracked);
      // An ignored parent says that the project keeps that folder private, not that this one is build output.
      builds.push(...[...outputs].filter(name=>ignored.has(name)&&!ignored.has(name.split('/').slice(0,-1).join('/'))));
      // A repository inside build output can hold commits, so it stays. Git lists one with a .git as a directory, a bare one as files.
      const repositoryParts=new Map<string,Set<string>>();
      for(const file of leftovers)for(const match of file.matchAll(/(?<=\/)(?:(?:HEAD|config|packed-refs)$|(?:objects|refs)(?=\/))/g)){
        const directory=file.slice(0,match.index);
        repositoryParts.set(directory,(repositoryParts.get(directory)??new Set()).add(match[0]));
      }
      const bare=[...repositoryParts].filter(([,parts])=>parts.size>1).map(([directory])=>directory);
      leftovers=leftovers.filter(file=>file.endsWith('/')||bare.some(dir=>file.startsWith(dir))||!builds.some(dir=>file.startsWith(dir+'/')));
    }
    if(leftovers.length)throw new LeftoverFilesError(leftovers.length);
    // Git reports nothing below a dependency folder, where a repository can hold commits that exist nowhere else.
    const repositories=discard?[]:await this.unsavedRepositories(path,allowed);
    if(repositories.length)throw new NestedRepositoryError(repositories);
    // Git can collapse or skip entries. Independently justify every leaf in the manifest.
    if(manifest)for(const [name,stamp] of manifest){
      if(stamp.startsWith('d:')||name==='.git'||tracked.has(name))continue;
      const ancestors=name.split('/').slice(0,-1);
      if(ancestors.some(part=>disposableDirectories.includes(part))||allowed.some(dir=>name.startsWith(dir+'/')))continue;
      // Git lists nothing of a damaged repository.
      if(name.split('/').includes('.git'))throw new KeepWorktreeError('has a Git repository that cannot be verified');
      if(builds.some(dir=>name.startsWith(dir+'/')))continue;
      throw new KeepWorktreeError('Worktree changed during cleanup: a file cannot be verified');
    }
  }

  protected async removeCheckoutWithGit(repo:string,path:string,state:string,identity:string,registeredPath:string,locked:boolean):Promise<void>{
    if(process.platform==='win32')await guardedWindowsWorktreeRemove(state,path,identity,repo,registeredPath,locked);
  }

  private async removeOwnedWorktree(repo:string,path:string,state:string,identity:string|undefined,
    registration:()=>Promise<string[]|undefined>,removeDirectory:CheckoutRemoval,expectedLock?:string,verifyNoWriters?:()=>void,
    assignment?:{mark:()=>void;retire?:WorktreeRetirement;discard?:boolean;delivered?:boolean},objectOnly=false):Promise<number|'busy'>{
    const removeRegistration=async(record:string[])=>{
      const registeredPath=record[0]!.slice(9);
      if(expectedLock&&lockedWorktree(record)===expectedLock)await this.command(repo,'worktree','unlock','--',registeredPath);
      if(checkoutIdentity(path))throw Error('Worktree reappeared before its registration was retired');
      await this.command(repo,'worktree','remove','--',registeredPath);
    };
    const check=async(capture=false)=>{
      const record=await registration();
      if(checkoutIdentity(path)!==identity)throw Error('Worktree changed cleanup ownership');
      if(!identity)return {record};
      const gitFile=join(path,'.git');
      if(!record||!lstatSync(gitFile,{throwIfNoEntry:false})?.isFile()){
        if(readdirSync(toNamespacedPath(path)).length)throw new KeepWorktreeError('Git metadata is unavailable and residual files cannot be verified');
        return {empty:true,record};
      }
      await this.assertOwnedCheckout(repo,path);
      const manifest=capture?checkoutManifest(path):undefined;
      if(objectOnly){
        if(readdirSync(toNamespacedPath(path)).some(name=>name!=='.git'))throw new KeepWorktreeError('The object-only worktree contains unexpected files');
      }else{
        // Discarding runs only here, after the ownership checks above and under the removal lock, never in a folder Git might resolve elsewhere.
        if(assignment?.discard&&!capture)await this.discardWorktreeChanges(path);
        const tracked=await this.assertTrackedFilesClean(path);
        if(assignment)await this.assertAssignmentFiles(path,tracked,manifest,assignment.delivered,assignment.discard);
      }
      return {record,manifest};
    };
    const {record,empty}=await check();
    const remove=async(...args:Parameters<CheckoutRemoval>)=>{
      try{return await removeDirectory(...args);}
      catch(error){
        if(error instanceof Error&&/^Worktree (changed during cleanup|registration is locked)/i.test(error.message))
          throw new KeepWorktreeError(error.message);
        throw error;
      }
    };
    if(!identity){
      verifyNoWriters?.();
      if(record)await removeRegistration(record);
      return 0;
    }
    if(empty){
      verifyNoWriters?.();
      await remove(identity,record&&{repo,record});
      const remaining=await registration();
      if(remaining)await removeRegistration(remaining);
      return 0;
    }
    if(!record)throw new KeepWorktreeError('Worktree registration is unavailable');
    const registeredPath=record[0]!.slice(9);
    let bytes=0;
    const deleteCheckout=async()=>{
      verifyNoWriters?.();
      assignment?.mark();
      if(process.platform==='win32'&&!objectOnly){
        try{
          await this.removeCheckoutWithGit(repo,path,state,identity,registeredPath,!!expectedLock);
          throw new KeepWorktreeError('Guarded Git removal unexpectedly succeeded');
        }catch(error){
          if(!worktreeFilesystemFailure(error,true))throw error;
        }
      }
      const {record:refreshed,manifest}=await check(true);
      if(!manifest||refreshed?.[0]!==record[0])throw new KeepWorktreeError('Worktree registration changed during removal');
      verifyNoWriters?.();
      const final=await registration();
      if(!final||final.join('\0')!==refreshed.join('\0'))throw new KeepWorktreeError('Worktree registration changed during removal');
      bytes=await remove(identity,{repo,record:final,manifest});
      const remaining=await registration();
      if(remaining){
        if(remaining[0]!==record[0])throw Error('Worktree registration changed during removal');
        await removeRegistration(remaining);
      }
      if(checkoutIdentity(path))throw new KeepWorktreeError('Worktree changed during cleanup: the checkout reappeared');
    };
    if(assignment?.retire){
      if(await assignment.retire(path,deleteCheckout)==='busy')return 'busy';
    }else await deleteCheckout();
    return bytes;
  }

  private worktreeAddPath(repo: string, destination: string) {
    const parent = dirname(destination);
    mkdirSync(parent, { recursive: true });
    let checkoutRepo = repo;
    let checkoutPath = destination;
    if (process.platform === 'win32') {
      // Git's checkout subprocess puts this argument in GIT_DIR and caps its length.
      const repository = realpathSync.native(repo);
      const relativePath = relative(repository, resolve(realpathSync.native(parent), basename(destination)));
      if (relativePath && !isAbsolute(relativePath) && Buffer.byteLength(relativePath) < Buffer.byteLength(destination)) {
        checkoutRepo = repository;
        checkoutPath = relativePath;
      }
    }
    return {checkoutRepo,checkoutPath};
  }

  private async registeredWorktree(repo: string, path: string): Promise<string[] | undefined> {
    const pathKey = (value: string) => {
      const actual = existsSync(value) ? realpathSync.native(value) : resolve(value);
      return process.platform === 'win32' ? actual.toLowerCase() : actual;
    };
    const expected = pathKey(path);
    return (await this.worktreeRecords(repo)).find(fields => {
      const location = fields.find(field => field.startsWith('worktree '))?.slice(9);
      return location && pathKey(location) === expected;
    });
  }

  private async worktreeRecords(repo: string): Promise<string[][]> {
    return (await this.command(repo, 'worktree', 'list', '--porcelain', '-z')).split('\0\0').map(record => record.split('\0'));
  }

  async inspectWorkspace(repo: string, workspace: Workspace) {
    try {
      const fields = await this.registeredWorktree(repo, workspace.path);
      if (!fields || !existsSync(workspace.path)) return { status: 'MISSING' as const };
      if (fields.some(field => field === 'prunable' || field.startsWith('prunable '))) return { status: 'UNAVAILABLE' as const };
      if (!fields.includes(`branch refs/heads/${workspace.branch}`)) return { status: 'BRANCH_MISMATCH' as const };
      const commit = fields.find(field => field.startsWith('HEAD '))?.slice(5);
      if (!commit || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) return { status: 'UNAVAILABLE' as const };
      return { commit, status: commit === workspace.base ? 'AT_BASE' as const : 'MOVED' as const };
    } catch { return { status: 'UNAVAILABLE' as const }; }
  }

  async isPristineWorkspace(project: GitProject, workspace: Workspace,
    { candidate = workspace.base, expectedTarget = workspace.base }: { candidate?: string; expectedTarget?: string } = {}): Promise<boolean> {
    const commit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    if (!commit.test(workspace.base) || !commit.test(candidate) || candidate.length !== workspace.base.length) return false;
    const registered = await this.inspectWorkspace(project.repo, workspace);
    if (!('commit' in registered) || registered.commit !== candidate) return false;
    const [branch, head, target, changes, indexed] = await Promise.all([
      this.command(workspace.path, 'symbolic-ref', '--quiet', 'HEAD'),
      this.command(workspace.path, 'rev-parse', '--verify', 'HEAD'),
      this.target(project, { refOnly: true }),
      this.command(workspace.path, '--no-optional-locks', '--no-lazy-fetch', '--no-replace-objects', '-c', 'core.fsmonitor=false',
        'status', '--porcelain=v1', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none'),
      this.command(workspace.path, 'ls-files', '-v', '-z'),
    ]);
    const pristine = branch === `refs/heads/${workspace.branch}` && head === candidate && target === expectedTarget && !changes &&
      indexed.split('\0').every(entry => !entry || entry.startsWith('H '));
    if (!pristine || candidate === workspace.base) return pristine;
    return this.hasCommitAncestor(workspace.path, workspace.base, candidate);
  }

  async hasCommitAncestor(cwd: string, ancestor: string, descendant: string, {strict = false} = {}): Promise<boolean> {
    const commit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    if (!commit.test(ancestor) || !commit.test(descendant) || ancestor.length !== descendant.length) return false;
    try {
      // Prove ancestry from commit objects without replacement refs, grafts or the commit-graph cache.
      await execute(installedGit(cwd), ['--no-lazy-fetch', '--no-replace-objects', '-c', 'core.commitGraph=false',
        'merge-base', '--is-ancestor', ancestor, descendant], {
        cwd, windowsHide: true, timeout: 60000, env: this.environment({GIT_GRAFT_FILE:devNull}),
      });
      return true;
    } catch (error) {
      if (strict && (error as {code?:number}).code !== 1) throw error;
      return false;
    }
  }

  /** Search local branch history for the commit itself or the same stable patch. */
  async containsDelivery(project:GitProject,commit:string):Promise<boolean>{
    if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))return false;
    const {repo,target}=project;
    const flags=['--no-lazy-fetch','--no-replace-objects'];
    const refs=[...new Set([target,'main'])].map(branch=>'refs/heads/'+branch);
    for(const ref of refs)await this.command(repo,...flags,'check-ref-format',ref);
    const heads=(await this.command(repo,...flags,'for-each-ref','--format=%(objectname) %(refname)',...refs))
      .split('\n').flatMap(line=>{
        const [sha,ref]=line.split(' ');
        return sha&&ref&&refs.includes(ref)?[sha]:[];
      });
    if(!heads.length)return false;
    let type:string;
    try {type=await this.command(repo,...flags,'cat-file','-t',commit);}
    catch(error){if((error as {code?:number}).code===128)return false;throw error;}
    if(type!=='commit')return false;
    for(const head of heads)if(await this.hasCommitAncestor(repo,commit,head,{strict:true}))return true;
    const format=['--format=commit %H','--no-color','--no-notes','--no-decorate','--no-ext-diff','--no-textconv',
      '--no-renames','--ignore-submodules=none','--binary','--full-index','--diff-merges=first-parent','-p'];
    const options={cwd:repo,windowsHide:true,env:projectGitEnvironment(process.env,{GIT_GRAFT_FILE:devNull}),
      signal:AbortSignal.timeout(60_000)};
    const executable=installedGit(repo);
    const read=async (range:string[],match:(patch:string)=>void)=>{
      const log=spawn(executable,[...flags,'log',...format,...range,'--'],{...options,stdio:['ignore','pipe','ignore']});
      const ids=spawn(executable,[...flags,'patch-id','--stable'],{...options,stdio:['pipe','pipe','ignore']});
      ids.stdin.on('error',()=>{}); // The process exit below carries the failure.
      log.stdout.pipe(ids.stdin);
      const exits=Promise.all([once(log,'close'),once(ids,'close')]);
      const lines=createInterface({input:ids.stdout});
      const complete=exits.then(results=>{
        if(results.some(([code])=>code!==0))throw Error('Could not compare local Git patches');
      });
      void complete.catch(()=>{});
      for await(const line of lines)match(line.split(' ',1)[0]!);
      await complete;
    };
    let expected:string|undefined,found=false;
    await read(['-1',commit],patch=>{expected=patch;});
    if(expected)await read(heads,patch=>{if(patch===expected)found=true;});
    return found;
  }

  /**
   * Whether `head` or a recent commit in its history holds every change of the candidate's range: merging the
   * candidate into that commit (at their merge base) changes nothing. This confirms a squash merge, also one that
   * squashed several goals' ranges into one commit, and later edits to the delivered lines do not undo it. `head`
   * is tried first; then target commits after the merge base that touch the range's paths and are no older than an
   * hour before the candidate: the oldest and newest of them, at most `limit` in all. The trial merge ignores Git attributes, so no
   * merge driver runs or decides a path. Its objects go to a scratch object directory that borrows the repository's
   * objects, so the repository itself is never written. Undefined when Git failed, which answers nothing.
   */
  async heldChanges(repo:string,candidate:string,head:string,limit=25):Promise<boolean|undefined>{
    const commit=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    if(!commit.test(candidate)||!commit.test(head)||candidate.length!==head.length)return false;
    let scratch:string|undefined;
    try{
      const objects=await this.command(repo,'rev-parse','--path-format=absolute','--git-path','objects');
      scratch=mkdtempSync(join(tmpdir(),'crucible-held-changes-'));
      const alternates=[objects,...(this.alternateObjects?[this.alternateObjects]:[])].map(path=>JSON.stringify(path)).join(delimiter);
      const env=projectGitEnvironment(process.env,{GIT_OBJECT_DIRECTORY:scratch,GIT_ALTERNATE_OBJECT_DIRECTORIES:alternates,
        GIT_GRAFT_FILE:devNull,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'});
      const run=async (...args:string[])=>(await execute(installedGit(repo),
        [...(process.platform==='win32'?['-c','core.longpaths=true']:[]),'--no-replace-objects','-c','core.commitGraph=false',...args],
        {cwd:repo,env,windowsHide:true,timeout:60000,maxBuffer:8*1024*1024})).stdout;
      // Without a common commit it exits 1.
      const base=await run('merge-base',head,candidate).then(out=>out.trim(),error=>{if(error.code===1)return '';throw error;});
      if(!commit.test(base)||base===candidate)return false;
      // An empty tree in the scratch directory is the attribute source, so the repository's .gitattributes merge
      // drivers neither run nor make an unlanded path look merged.
      const empty=join(scratch,'empty');
      writeFileSync(empty,'');
      const attributes=(await run('hash-object','-t','tree','-w','--',empty)).trim();
      const holds=async (sha:string,tree:string)=>{
        // A conflict exits 1: this commit changed the same lines differently, so it does not hold the range.
        const merged=await run('--attr-source='+attributes,'-c','core.attributesFile='+devNull,
          'merge-tree','--write-tree','--no-messages',sha,candidate).then(out=>out.split(/\r?\n/,1)[0]!.trim(),error=>{if(typeof error.code==='number')return '';throw error;/* Stopped before it could say. */});
        return commit.test(merged)&&merged===tree;
      };
      // A squash commit touches the changed paths that the target did not already hold; a few of them narrow the walk.
      const paths=(await run('diff','--no-ext-diff','--no-textconv','--no-renames','--ignore-submodules=none','--name-only','-z',base,candidate,'--'))
        .split('\0').filter(Boolean).slice(0,16);
      // A range without a net change delivers nothing to confirm.
      if(!paths.length)return false;
      if(await holds(head,(await run('rev-parse','--verify',head+'^{tree}')).trim()))return true;
      // A squash cannot predate its candidate; an hour allows for clock skew between machines.
      const since=Number((await run('show','-s','--format=%ct',candidate)).trim())-3600;
      const log=(await run('log','--reverse','--format=%H %T','--max-count=500',...(Number.isSafeInteger(since)?['--since='+since]:[]),
        head,'^'+base,'--',...paths.map(path=>':(top,literal)'+path))).split(/\r?\n/).filter(Boolean);
      // The oldest commits hold the squash itself; the newest cover a squash after many unrelated edits of a hot path.
      const tried=log.length<=limit?log:[...log.slice(0,limit-Math.floor(limit/3)),...log.slice(-Math.floor(limit/3))];
      for(const line of tried){
        const [sha,tree]=line.split(' ');
        if(sha!==head&&commit.test(sha!)&&commit.test(tree!)&&await holds(sha!,tree!))return true;
      }
      return false;
    }catch{return undefined;}
    finally{
      if(scratch)try{rmSync(scratch,{recursive:true,force:true,maxRetries:3,retryDelay:100});}catch{/* A leftover scratch directory is harmless. */}
    }
  }

  async isPristinePublicationTarget(project: GitProject, base: string): Promise<boolean> {
    if (await this.target(project, { refOnly: true }) !== base) return false;
    const ref = `refs/heads/${project.target}`;
    const checkedOut = (await this.worktreeRecords(project.repo)).filter(record => record.includes(`branch ${ref}`));
    const path = checkedOut[0]?.find(field => field.startsWith('worktree '))?.slice(9);
    if (checkedOut.length > 1 || (checkedOut.length && !path)) return false;
    if (path) {
      const common = (cwd: string) => this.commonDirectory(cwd);
      if (realpathSync.native(await common(path)) !== realpathSync.native(await common(project.repo)) ||
        !await this.isPristineWorkspace(project, { path, branch: project.target, base })) return false;
    }
    const paths = [ref, 'packed-refs', 'reftable/tables.list', ...(path ? ['HEAD', 'index'] : [])];
    const resolved = await Promise.all(paths.map(name => this.command(path ?? project.repo, 'rev-parse', '--path-format=absolute', '--git-path', name)));
    return resolved.every(name => !lstatSync(`${name}.lock`, { throwIfNoEntry: false })) &&
      await this.target(project, { refOnly: true }) === base;
  }

  /**
   * The committed candidate (HEAD). Untracked files never count; uncommitted changes to tracked files do.
   * `pristine` also refuses untracked files, for a reserved draft that nothing may have touched yet.
   */
  async candidate(path: string, pristine = false): Promise<string> {
    // One call gives the commit and the changes, so nothing can move between the two.
    const fields=(await this.command(path,'status','--porcelain=v2','--branch','--no-ahead-behind','-z',
      // As Git does without settings: a repository can hide a submodule that the Developer moved.
      ...pristine?['--untracked-files=normal','--ignore-submodules=none']:['--untracked-files=no','--ignore-submodules=untracked'])).split('\0').filter(Boolean);
    const head=fields.find(field=>field.startsWith('# branch.oid '))?.slice('# branch.oid '.length);
    const changed:string[]=[];
    for(let index=0;index<fields.length;index++){
      const field=fields[index]!,kind=field[0];
      if(kind==='#')continue;
      const file=field.split(' ').slice(kind==='1'?8:kind==='2'?9:kind==='u'?10:1).join(' ');
      // A rename is followed by the name it had.
      changed.push(kind==='2'?`${fields[++index]} -> ${file}`:file);
    }
    if (changed.length && pristine) throw new Error('Candidate worktree is not clean');
    if (changed.length) throw new UncommittedChangesError(changed);
    if(!head||!/^[a-f0-9]{40,64}$/.test(head))throw Error(`The worktree ${path} has no commit`);
    return head;
  }

  /** Untracked files in a worktree, reported beside a capture as information. */
  async untracked(path: string): Promise<string[]> {
    return (await this.command(path, 'ls-files', '--others', '--exclude-standard', '--directory', '--no-empty-directory', '-z')).split('\0').filter(Boolean);
  }

  async sameTree(cwd: string, left: string, right: string): Promise<boolean> {
    const [leftTree, rightTree] = (await this.command(cwd, '--no-replace-objects', 'rev-parse', `${left}^{tree}`, `${right}^{tree}`)).split(/\r?\n/);
    return !!leftTree && leftTree === rightTree;
  }

  /**
   * Whether every commit of `work` since `base` is in `owner`: `work` is an ancestor (merged or fast-forwarded),
   * or each of its commits has a patch-equivalent commit in `owner` (cherry-picked). No commits means nothing to collect.
   */
  async containedIn(cwd: string, work: string, owner: string, base: string): Promise<'ancestor'|'patch-equivalent'|'empty'|false> {
    if (work === base || await this.hasCommitAncestor(cwd, work, base)) return 'empty';
    if (await this.hasCommitAncestor(cwd, work, owner)) return 'ancestor';
    // git cherry skips merge commits, so a conflict resolution the owner did not take would go unnoticed.
    if (await this.command(cwd, 'rev-list', '--merges', work, '^' + base)) return false;
    const cherry = (await this.command(cwd, 'cherry', owner, work, base)).split('\n').map(line => line.trim()).filter(Boolean);
    // A commit that changes nothing carries no work to collect.
    for (const line of cherry) if (line.startsWith('+') && await this.command(cwd, 'diff-tree', '--no-commit-id', '--ignore-submodules=none', '--name-only', '-r', line.slice(2).trim())) return false;
    return 'patch-equivalent';
  }

  private async targetCollisions(path:string,base:string,candidate:string):Promise<string[]>{
    const added=(await this.command(path,'diff','--no-renames','--ignore-submodules=none','--diff-filter=A','--name-only','-z',base,candidate)).split('\0').filter(Boolean);
    if(!added.length)return [];
    const ignoreCase=(await this.command(path,'config','--type=bool','--default=false','--get','core.ignorecase'))==='true';
    const spelling=(name:string,location:string)=>{
      if(process.platform!=='win32'||ignoreCase)return name;
      // Git may use case-sensitive pathspecs on a case-insensitive filesystem.
      // Resolve parent spelling while retaining the basename of a symlink itself.
      const parent=dirname(location),leaf=basename(location),entries=readdirSync(parent);
      const actual=entries.find(entry=>entry===leaf)??entries.find(entry=>entry.toLowerCase()===leaf.toLowerCase());
      if(!actual)throw Error('Target obstruction changed during inspection');
      return relative(path,resolve(realpathSync.native(parent),actual)).replaceAll('\\','/');
    };
    const files=new Set<string>(),directories=new Set<string>();
    for(const name of added){
      const parts=name.split('/');
      for(let count=1;count<=parts.length;count++){
        const part=parts.slice(0,count).join('/'),location=resolve(path,part),inside=relative(path,location);
        if(isAbsolute(inside)||inside==='..'||inside.startsWith('..\\')||inside.startsWith('../'))throw Error('Candidate path escapes the target worktree');
        try{
          const entry=lstatSync(location);
          if(!entry.isDirectory()){files.add(spelling(part,location));break;}
          else if(count===parts.length)directories.add(spelling(part,location));
        }catch(error){if(!['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))throw error;}
      }
    }
    if(!files.size&&!directories.size)return [];
    const collisions=new Set<string>();
    for(const [names,collapse] of [[files,false],[directories,true]] as const){
      const specs=[...names].map(name=>`:(literal${ignoreCase?',icase':''})${name}`);
      while(specs.length){
        const batch:string[]=[];let length=0;
        while(specs.length&&(length+specs[0]!.length<12000||!batch.length)){const spec=specs.shift()!;batch.push(spec);length+=spec.length+3;}
        for(const ignored of [false,true]){
          const output=await this.command(path,'ls-files','--others',...(ignored?['--ignored']:[]),'--exclude-standard',
            ...(collapse?['--directory','--no-empty-directory']:[]),'-z','--',...batch);
          for(const name of output.split('\0').filter(Boolean))collisions.add(name);
        }
      }
    }
    return [...collisions].sort();
  }

  private async refTransaction(path:string,message:string,action:(send:(commands:string,expected:string)=>Promise<void>)=>Promise<void>){
    const args = ['update-ref', '-m', message, '--stdin'];
    if (process.platform === 'win32') args.unshift('-c', 'core.longpaths=true');
    const transaction = spawn(installedGit(path), args, { cwd: path, env:projectGitEnvironment(), windowsHide: true });
    const lines = createInterface({ input: transaction.stdout })[Symbol.asyncIterator]();
    let failure = '';
    transaction.stderr.setEncoding('utf8').on('data', (chunk: string) => { failure += chunk; });
    transaction.on('error', error => { failure = String(error); });
    transaction.stdin.on('error', error => { failure ||= String(error); });
    const closed = new Promise<number | null>(resolve => transaction.once('close', resolve));
    const send = async (commands: string, expected: string) => {
      transaction.stdin.write(commands + '\n');
      if ((await lines.next()).value !== expected) {
        transaction.stdin.end();
        await closed;
        throw Error(failure.trim() || 'Git ref transaction ended before ' + expected);
      }
    };
    try {
      await send('start', 'start: ok');
      await action(send);
    } finally {
      transaction.stdin.end();
      await closed;
    }
  }

  /**
   * Deletes one local `factory/*` assignment branch at exactly the commit the caller saw, delivered or not (project removal).
   * A symbolic ref, a branch that moved since, or one that a worktree still needs is refused; `leaving` names worktrees that removal deletes too.
   */
  async deleteFactoryBranch(repo:string,branch:string,commit:string,leaving:readonly string[]=[]):Promise<'deleted'|'missing'>{
    const ref=`refs/heads/${branch}`;
    await this.command(repo,'check-ref-format',ref);
    if(!branch.startsWith('factory/'))throw Error('Invalid cleanup branch');
    const current=await this.featureHead(repo,branch);
    if(!current)return 'missing';
    if(current!==commit)throw new KeepWorktreeError(`${branch} moved since it was inspected`);
    await this.deleteUnusedBranch(repo,branch,commit,'crucible: project removal',leaving);
    return 'deleted';
  }

  async deleteDeliveredBranch(project:GitProject,branch:string,commit:string):Promise<void>{
    const ref=`refs/heads/${branch}`,target=`refs/heads/${project.target}`;
    await this.command(project.repo,'check-ref-format',ref);
    if(ref===target||!ref.startsWith('refs/heads/factory/'))throw Error('Invalid cleanup branch');
    const contains=await this.target(project,{refOnly:true});
    if(!await this.hasCommitAncestor(project.repo,commit,contains))throw new KeepWorktreeError(`delivered commits are no longer on ${project.target}`);
    const common=await this.commonDirectory(project.repo);
    const requireDirectRef=async()=>{
      const symbolic=await this.command(project.repo,'symbolic-ref','--quiet','--no-recurse',ref)
        .catch(error=>{if(error.code===1)return '';throw error;});
      if(symbolic)throw new KeepWorktreeError('the assignment branch is symbolic');
    };
    const checkUnattached=async()=>{
      await requireDirectRef();
      if(await this.command(project.repo,'for-each-ref','--format=%(worktreepath)',ref))
        throw new KeepWorktreeError('the branch is in use by a worktree');
      // A detached HEAD can still own a branch, including refs queued by rebase --update-refs.
      if(worktreeAdmins(common).some(dir=>operationFiles.some(name=>lstatSync(join(dir,name),{throwIfNoEntry:false}))))
        throw new KeepWorktreeError('a worktree has a rebase or bisect in progress');
    };
    await checkUnattached();
    try{
      await this.refTransaction(project.repo,'herdr-factory: retire delivered branch',async send=>{
        await send(`verify ${target} ${contains}\noption no-deref\ndelete ${ref} ${commit}\nprepare`,'prepare: ok');
        await checkUnattached();
        await send('commit','commit: ok');
      });
    }catch(error){
      await requireDirectRef();
      throw error;
    }
  }

  private async publishCheckedOut(path: string, target: string, candidate: string, base: string): Promise<void> {
    await this.refTransaction(path,'herdr-factory: fast-forward',async send=>{
      // Preparing the HEAD update locks both HEAD and its current referent. Check
      // the symbolic branch only after both locks are held, before touching files.
      await send(`update HEAD ${candidate} ${base}\nprepare`, 'prepare: ok');
      if (await this.command(path, 'symbolic-ref', '--quiet', 'HEAD') !== `refs/heads/${target}`) {
        throw Error('Target worktree switched branches before integration');
      }
      const dirty=await this.trackedChanges(path,{base,candidate});
      if(dirty.length)throw new TargetWorktreeDirty(dirty);
      const collisions = await this.targetCollisions(path, base, candidate);
      if (collisions.length) throw new TargetCollision(collisions);
      await this.assertTargetFree({repo:path,target});
      const changes=await this.treeChanges(path,base,candidate);
      // A sparse checkout leaves files out on purpose.
      const sparse=new Set((await this.commandWith(path,'',['ls-files','-t','-z'])).split('\0').filter(entry=>entry.startsWith('S ')).map(entry=>entry.slice(2)));
      try{
        await this.command(path, 'read-tree', '-m', '-u', base, candidate);
        // Git only warns about a file that it could not delete.
        const kept=await this.undeleted(path,changes.files);
        if(kept.length)throw Error('These files could not be deleted: '+listPaths(kept));
      }catch(error){
        await this.undoCheckout(path,base,candidate,changes,sparse,error);
      }
      try {
        await send('commit', 'commit: ok');
      } catch (error) {
        // Preserve the prepared tree if Git did commit, or if another checkout
        // moved HEAD. A reverse two-tree update refuses conflicting user edits.
        if (await this.command(path, 'symbolic-ref', '--quiet', 'HEAD') === `refs/heads/${target}`
          && await this.command(path, 'rev-parse', 'HEAD') === base) {
          await this.command(path, 'read-tree', '-m', '-u', candidate, base);
        }
        throw error;
      }
    });
    // Git's fast-forward merge also treats post-merge hooks as notifications.
    await this.command(path, 'hook', 'run', '--ignore-missing', 'post-merge', '--', '0').catch(() => {});
  }

  /** Refuses a target that a rebase in any worktree will move or restore: `git rebase --abort` would drop the delivery. */
  private async assertTargetFree(project:{repo:string;target:string}):Promise<void>{
    const common=await this.command(project.repo,'rev-parse','--path-format=absolute','--git-common-dir');
    for(const admin of worktreeAdmins(common)){
      if(!rebasing(admin,project.target))continue;
      const primary=(await this.worktreeRecords(project.repo))[0]![0]!.slice('worktree '.length),folder=operationFolder(admin,common,()=>primary);
      if(!folder)continue;
      throw new TargetObstructed(`A Git rebase of ${project.target} is under way in ${folder}. Finish or abort it there. `+
        `Until then Crucible doesn't deliver to ${project.target}, because aborting the rebase would drop the delivered commits.`,
        [folder],'Once the rebase has ended, choose Re-check to deliver.');
    }
  }

  /** The files that differ between two commits, and the submodules that come or go. */
  private async treeChanges(path:string,base:string,candidate:string):Promise<TreeChanges>{
    const fields=(await this.commandWith(path,'',['diff-tree','-r','-z','--raw','--ignore-submodules=none','--no-renames','--no-abbrev',base,candidate])).split('\0');
    const files:TreeChange[]=[],modules:TreeChanges['modules']=[];
    for(let index=0;index+1<fields.length;index+=2){
      const [before,mode,was,blob]=fields[index]!.slice(1).split(' ');
      const old=before!=='000000'&&before!=='160000',next=mode!=='000000'&&mode!=='160000';
      const name=fields[index+1]!;
      if(old||next)files.push({name,...(old?{base:`${before} ${was}`}:{}),...(next?{candidate:`${mode} ${blob}`}:{})});
      if((before==='160000')!==(mode==='160000'))modules.push({name,base:before==='160000',candidate:mode==='160000'});
    }
    return {files,modules};
  }

  /** Files that the candidate deletes and that are still in the folder. */
  private async undeleted(path:string,changes:TreeChange[]):Promise<string[]>{
    const ignoreCase=await this.command(path,'config','--type=bool','--get','core.ignorecase').catch(()=>'')==='true';
    const fold=(name:string)=>ignoreCase?name.toLowerCase():name;
    // A new file can take the place of a deleted one: the same name in other case, or a file or link where its folder was.
    const added=new Set(changes.filter(change=>change.candidate).map(change=>fold(change.name)));
    const replaced=(name:string)=>{const parts=fold(name).split('/');return parts.some((_,index)=>added.has(parts.slice(0,index+1).join('/')));};
    const deleted=changes.filter(change=>!change.candidate&&!replaced(change.name));
    const remaining=()=>deleted.filter(({name})=>present(join(path,name))?.isDirectory()===false).map(change=>change.name);
    let left=remaining();
    // Windows can show a deleted file for a moment while another program still has it open.
    for(let attempt=0;left.length&&process.platform==='win32'&&attempt<10;attempt++){await new Promise(done=>setTimeout(done,100));left=remaining();}
    return left;
  }

  /**
   * Puts back what a failed checkout of the candidate changed, then reports why it failed. A file that holds neither version, such as one that
   * the owner saved meanwhile, stays as it is.
   */
  private async undoCheckout(path:string,base:string,candidate:string,touched:TreeChanges,sparse:Set<string>,cause:unknown):Promise<never>{
    const changes=touched.files.filter(change=>!sparse.has(change.name));
    let left:string[]=[],trouble='';
    const scratch=mkdtempSync(join(tmpdir(),'crucible-undo-'));
    try{
      // After a successful checkout the index holds the candidate. This changes only the index, and keeps what it holds beyond the delivery.
      if((await this.commandWith(path,'',['diff-index','--cached','--ignore-submodules=none','--name-only','-z',base])).split('\0').some(name=>name&&[...touched.files,...touched.modules].some(change=>change.name===name))){
        await this.command(path,'read-tree','-m','-i',candidate,base);
        const skipped=touched.files.filter(change=>change.base&&sparse.has(change.name));
        if(skipped.length)await this.commandWith(path,skipped.map(change=>change.name+'\0').join(''),['update-index','--skip-worktree','-z','--stdin']);
      }
      // Which of the touched files hold the version in `side` now? An index of their own, with that version, tells.
      const holding=async(side:'base'|'candidate')=>{
        const index={GIT_INDEX_FILE:join(scratch,side)},listed=changes.filter(change=>change[side]);
        await this.commandWith(path,listed.map(change=>`${change[side]}\t${change.name}\0`).join(''),['update-index','-z','--index-info'],index);
        await this.commandWith(path,'',['update-index','-q','--refresh'],index).catch(()=>{});
        const other=new Set((await this.commandWith(path,'',['diff-files','--name-only','-z'],index)).split('\0'));
        return new Set(listed.filter(change=>!other.has(change.name)).map(change=>change.name));
      };
      const absent=(name:string)=>!present(join(path,name));
      for(const {name,candidate:added} of touched.modules)if(added)try{rmdirSync(toNamespacedPath(join(path,name)));}catch{/* It holds files, or Git never made it. */}
      const delivered=await holding('candidate');
      for(const change of changes)if(!change.base&&delivered.has(change.name)){
        const file=join(path,change.name);
        try{rmSync(toNamespacedPath(file));for(let folder=dirname(file);insidePath(path,folder)&&!samePath(path,folder);folder=dirname(folder))rmdirSync(toNamespacedPath(folder));}
        catch{/* A folder with other files stays. What could not be deleted is reported below. */}
      }
      const restore=changes.filter(change=>change.base&&(delivered.has(change.name)||absent(change.name))).map(change=>change.name);
      // The attributes first: they decide how the other files are written.
      const attributes=(name:string)=>basename(name)==='.gitattributes';
      for(const names of [restore.filter(attributes),restore.filter(name=>!attributes(name))])
        if(names.length)await this.commandWith(path,names.map(name=>name+'\0').join(''),['checkout-index','-f','-u','-q','-z','--stdin']).catch(error=>{trouble=gitReason(error);});
      for(const {name,base:was} of touched.modules)if(was&&absent(name))mkdirSync(toNamespacedPath(join(path,name)),{recursive:true});
      const restored=await holding('base');
      left=changes.filter(change=>change.base?!restored.has(change.name):present(join(path,change.name))?.isDirectory()===false).map(change=>change.name);
      await this.command(path,'update-index','-q','--refresh').catch(()=>{});
    }catch(error){left=changes.map(change=>change.name);trouble=gitReason(error);}
    finally{rmSync(scratch,{recursive:true,force:true});}
    throw new TargetObstructed(`Git could not update your own folder ${path}, so nothing was delivered. ${gitReason(cause)} `+
      (left.length?`These files there may still differ from before, so compare them with git diff: ${listPaths(left)}.${trouble?' '+trouble:''}`:'Its files are as they were before.'),
      left.length?left:[path],'Once Crucible can change these files, choose Re-check to deliver.');
  }

  private async trackedChanges(path:string,delivery?:{base:string;candidate:string}):Promise<string[]>{
    const status=await this.command(path,'status','--porcelain','-z','--untracked-files=no','--no-renames');
    const entries=status.split('\0').filter(Boolean),paths=entries.map(entry=>entry.slice(3));
    // Settings that only `crucible setup` wrote stay as they are and stop no delivery that leaves their file alone.
    const saved=delivery&&entries.length?await this.savedSettings(path):undefined;
    if(!saved||![' M ','M  '].some(state=>entries.includes(state+saved.path)))return paths;
    const kept=await Promise.all([delivery!.base,delivery!.candidate].map(commit=>this.command(path,'rev-parse','--verify',`${commit}:${saved.path}`)
      .then(blob=>blob===saved.committed,()=>false)));
    return kept.every(Boolean)?paths.filter(name=>name!==saved.path):paths;
  }

  private async savedSettingsNote(folder:string):Promise<string>{
    return this.command(folder,'rev-parse','--path-format=absolute','--git-path','crucible-saved-settings.json');
  }

  /** The project file, when all that is uncommitted in it is what `crucible setup` last wrote there. Any other edit makes it the owner's. */
  async savedSettings(folder:string):Promise<{path:string;committed:string}|undefined>{
    try{
      const {path,committed,sha256}=JSON.parse(readFileSync(await this.savedSettingsNote(folder),'utf8'));
      const root=await this.command(folder,'rev-parse','--show-toplevel');
      if(typeof path==='string'&&typeof committed==='string'&&
        createHash('sha256').update(readFileSync(join(root,path))).digest('hex')===sha256)return {path,committed};
    }catch{/* Nothing was saved, or it cannot be told from the owner's own change. */}
  }

  /**
   * Saves new text of the project file and remembers it as Crucible's own, unless the owner had an uncommitted change in it.
   * True when it is remembered.
   */
  async saveSettings(file:string,text:string,write:()=>void):Promise<boolean>{
    const folder=dirname(file);
    const note=await (async()=>{
      const path=(await this.command(folder,'ls-files','-z','--full-name','--',basename(file))).split('\0')[0];
      if(!path)return;
      const committed=await this.command(folder,'rev-parse','--verify','HEAD:'+path);
      const clean=!await this.command(folder,'status','--porcelain','--untracked-files=no','--',basename(file));
      const saved=clean?undefined:await this.savedSettings(folder);
      if(clean||saved?.path===path&&saved.committed===committed)
        return {file:await this.savedSettingsNote(folder),value:{path,committed,sha256:createHash('sha256').update(text).digest('hex')}};
    })().catch(()=>undefined);
    write();
    if(!note)return false;
    try{writeFileSync(note.file,JSON.stringify(note.value)+'\n');return true;}
    catch{return false;}
  }

  async checkedOutTarget(project:GitProject):Promise<string|undefined>{
    const checkedOut=(await this.worktreeRecords(project.repo)).filter(record=>record.includes(`branch refs/heads/${project.target}`));
    if(checkedOut.length>1)throw Error('Target checked out in multiple worktrees');
    if(!checkedOut.length)return;
    const path=checkedOut[0]!.find(field=>field.startsWith('worktree '))?.slice(9);
    if(!path)throw Error('Could not identify the target worktree');
    return path;
  }

  async targetChanges(project:GitProject,delivery:{base:string;candidate:string}):Promise<string[]>{
    const path=await this.checkedOutTarget(project);
    return path?this.trackedChanges(path,delivery):[];
  }

  async publish(project: GitProject, candidate: string, base: string): Promise<void> {
    if (!/^[a-f0-9]{40,64}$/.test(candidate)) throw new Error('Invalid candidate commit identity');
    const actual = await this.target(project);
    if (actual === candidate) return;
    if (actual !== base) throw new Error('Target moved: owner must reconcile and reverify');
    await this.command(project.repo, 'merge-base', '--is-ancestor', base, candidate);
    await this.checkDelivery(project,candidate);
    const path=await this.checkedOutTarget(project);
    if (path) {
      await this.publishCheckedOut(path, project.target, candidate, base);
    } else {
      await this.refTransaction(project.repo,'herdr-factory: fast-forward',async send=>{
        await send(`option no-deref\nupdate refs/heads/${project.target} ${candidate} ${base}\nprepare`,'prepare: ok');
        // With the branch locked: a rebase that started since the lookup has written its files by now.
        await this.assertTargetFree(project);
        if(!project.delivery)await this.assertDirectTarget(project);
        await send('commit','commit: ok');
      });
    }
    if (await this.target(project) !== candidate) throw new Error('Target changed during integration');
  }
}
