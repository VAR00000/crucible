import {spawnSync} from 'node:child_process';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {lstatSync,readFileSync,statSync} from 'node:fs';
import {basename,dirname,isAbsolute,relative,resolve} from 'node:path';
import {insidePath,samePath} from '../platform/path-identity.ts';
import {checkReadGlob,ReadScopeError,RevisionRefused,writeTargetInside,type ReadScope} from './mvp-read-scope.ts';
import {installedGit} from '../platform/windows-long-paths.ts';
import {posixShellTool,windowsShellTool} from '../checks/check-environment.ts';
import {pathDirectories} from '../platform/helper-executable.ts';
import type {GitReadBinding} from '../contracts/invocation.ts';
export type {GitReadBinding} from '../contracts/invocation.ts';

const shellTools=new Set(['bash','powershell','pwsh','powershell_command','exec_command','shell_command','shell']);
export const isShellTool=(name:string)=>shellTools.has(name);
const commandKeys=['command','cmd','script','code'];
const numeric=/^\d+$/;
const unexpected=(what:string)=>{throw new ReadScopeError(undefined,what);};

/** Resolve the shell tool's base directory before considering any command or delegated helper. */
export function shellReadInput(scope:ReadScope,args:Record<string,unknown>,allowWorkdir:boolean,nativeCwd:string){
 const keys=commandKeys.filter(key=>Object.hasOwn(args,key));
 const command=keys.length===1?args[keys[0]!]:undefined;
 if(typeof command!=='string'||!command.trim())return unexpected('a single shell command');
 for(const [key,value] of Object.entries(args)){
  if(keys.includes(key)||key==='workdir'&&allowWorkdir&&typeof value==='string')continue;
  if(key==='description'&&typeof value==='string'||['timeout','timeout_ms','yield_time_ms','max_output_tokens'].includes(key)&&typeof value==='number'
   ||['async','login','tty','run_in_background'].includes(key)&&value===false||key==='sandbox_permissions'&&value==='use_default'
   ||key==='mode'&&value==='sync')continue;
  unexpected('a supported shell argument instead of '+JSON.stringify(key));
 }
 const workdir=args.workdir as string|undefined;
 const realCwd=workdir===undefined?scope.workspace:scope.target(scope.assignedCwd,workdir,'workdir');
 const cwd=workdir===undefined?nativeCwd:resolve(scope.assignedCwd,workdir);
 return {command:command.trim(),commandKey:keys[0]!,cwd,realCwd};
}

export type ShellToken={value:string;quoted:boolean;comma?:true};
type Token=ShellToken;
type Redirect={target?:Token};
type Segment={tokens:Token[];piped:boolean;start:number;end:number;redirects?:Redirect[]};
type PackageFileWrites={changed:boolean;onDenial?:(error:ReadScopeError)=>void};
export class EarlierPackageWriteError extends ReadScopeError {
 constructor(){super(undefined,'an npm check or test with no earlier package file writes in the same chain');}
}
export class ProjectCheckExecutionError extends ReadScopeError {
 constructor(){
  super(undefined,'Developer change mode to execute project checks and tests');
  this.message='Project checks and tests may execute only in Developer change mode';
 }
}
export const isPackageFile=(path:string)=>/^(?:package\.json|package-lock\.json|\.npmrc)$/i.test(basename(path));
const shellToken=/'[^']*'|"[^"]*"|&&|\|\||[;|,]|[0-9]+,[0-9]+p(?=\s|$)|[^\s'"&,;|]+/g;
// Output redirections: a stream merge such as 2>&1, or an operator whose target follows.
const changeToken=/'[^']*'|"[^"]*"|&&|\|\||[;|,]|[0-9]+,[0-9]+p(?=\s|$)|(?:[1-6*&])?>>?(?:&[1-6])?|[^\s'"&,;|<>]+|[^\s'"&,;|]+/g;
// Bash joins an option and the quoted value written against it into one argument. Windows keeps its existing reading.
const joinedOption=/^--[A-Za-z][A-Za-z0-9-]*=(?=["'])/;
const withJoinedOptions=(words:RegExp)=>process.platform==='win32'?words:
 new RegExp(`${joinedOption.source.slice(1)}(?:'[^']*'|"[^"]*")|${words.source}`,'g');
const redirection=/^(?:[1-6*&])?>>?(?:&[1-6])?$/;
const operator=/^(?:&&|\|\||;|\|)$/;
const nullDevice=/^(?:\/dev\/null|\$null)$/i;
/**
 * An unquoted $null discards output in PowerShell and is an empty (failing) target in Bash. /dev/null is a null
 * device in Bash, but Windows PowerShell resolves it from the drive root, so on Windows it counts only when
 * that root has no dev directory to write into.
 */
function isNullTarget(cwd:string,target:Token){
 if(target.quoted||!nullDevice.test(target.value))return false;
 if(target.value.toLowerCase()==='$null'||process.platform!=='win32')return true;
 return !lstatSync(dirname(resolve(cwd,target.value)),{throwIfNoEntry:false});
}

function tokenize(script:string,change:boolean):Segment[]{
 // Interpret comments, redirection and expansion in their quote context.
 const forbidden='literal shell arguments without expansion, redirection or multiline scripts';
 const lineBreak=/[\r\n]/;
 if(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(script)||
  lineBreak.test(script)&&(!change||lineBreak.test(script.replace(/'[^']*'|"[^"]*"/g,''))))
  return unexpected(forbidden);
 const segments:Segment[]=[];
 let segment:Segment={tokens:[],piped:false,start:0,end:script.length},end=0,previousDelimiter=true;
 // A file redirection names its target in the next word, which may follow the operator directly.
 let pendingRedirect:Redirect|undefined;
 for(const match of script.matchAll(withJoinedOptions(change?changeToken:shellToken))){
  const raw=match[0],offset=match.index!,option=joinedOption.exec(raw)?.[0]??'';
  const word=raw.slice(option.length),quoted=/^["']/.test(word);
  const delimiter=operator.test(raw)||raw===',';
  const attachedTarget=pendingRedirect&&offset===end;
  if(script.slice(end,offset).trim()||offset===end&&!delimiter&&!previousDelimiter&&!attachedTarget)
   return unexpected('separate shell arguments with balanced quotes');
  end=offset+raw.length;previousDelimiter=delimiter;
  if(pendingRedirect){
   if(delimiter||redirection.test(raw)||option)return unexpected('a literal target for each output redirection');
   const value=quoted?raw.slice(1,-1):raw;
   if(!(quoted?raw.startsWith("'")||!/[$\x60\u201c-\u201f]/.test(value):nullDevice.test(value)||!/[$\x60!#*?[\]{}()<>~%^@\u2018-\u201f]/.test(value))||
    !value||/^[-~]/.test(value)||/[\r\n]/.test(value))
    return unexpected('a literal target for each output redirection');
   pendingRedirect.target={value,quoted};pendingRedirect=undefined;continue;
  }
  if(operator.test(raw)){
   if(!segment.tokens.length)return unexpected('a known command on each side of a shell operator');
   segment.end=offset;segments.push(segment);
   if(change&&raw===';'&&!script.slice(end).trim())return segments;
   segment={tokens:[],piped:raw==='|',start:end,end:script.length};continue;
  }
  if(change&&redirection.test(raw)){
   if(!segment.tokens.length)return unexpected('a command before each output redirection');
   const redirect:Redirect={};
   (segment.redirects??=[]).push(redirect);
   // A stream merge such as 2>&1 writes no file; any other operator takes the next word as its target.
   if(!/&[1-6]$/.test(raw))pendingRedirect=redirect;
   previousDelimiter=true;continue;
  }
  if(segment.redirects?.length)return unexpected('output redirections after the command arguments');
  const value=quoted?word.slice(1,-1):word;
  if(!quoted&&(/[><\x60$!#\u2018-\u201f]/.test(value)||!change&&/[%^]/.test(value)||value.startsWith('@')||value==='--%')||
   (word.startsWith('"')? /[$\x60\u201c-\u201f]/.test(value):quoted&&/[\u2018-\u201b]/.test(value)))
   return unexpected(forbidden);
  if(!quoted&&/[(){}\u2013-\u2015]/.test(value)||word.startsWith('"')&&/\\(?:$|[\\"\r\n])/.test(value))
   return unexpected('literal shell arguments with unambiguous quoting');
  segment.tokens.push({value:option+value,quoted,...(raw===','?{comma:true as const}:{})});
 }
 if(script.slice(end).trim()||!segment.tokens.length||pendingRedirect)return unexpected('a complete shell command');
 segments.push(segment);
 return segments;
}

function checkPaths(scope:ReadScope,cwd:string,paths:Token[],kind?:'literal'|'tree'|'git-path',literal=false,ignoreGitMetadata=false){
 for(const token of paths){
  if(token.comma||token.value==='-'||/^[~-]/.test(token.value)||!literal&&/[\[\]{}]/.test(token.value))
   throw new ReadScopeError(token.value,'must be a literal shell path without expansion or ambiguous operands');
  scope.target(cwd,token.value,kind,ignoreGitMetadata);
 }
}

/** A Developer file write through the shell: a literal path inside the assigned worktree, outside Git metadata. */
function worktreeWrite(scope:ReadScope,cwd:string,token:Token,powershell:boolean,packageFiles?:PackageFileWrites){
 // Off Windows a PowerShell host treats a backslash as a separator, which the POSIX path checks would not.
 if(token.comma||(!powershell&&!token.quoted||process.platform!=='win32')&&token.value.includes('\\')||/[*?[\]]/.test(token.value))
  return unexpected('a literal write target in the assigned worktree');
 const target=scope.target(cwd,token.value,'git-path');
 if(!writeTargetInside(scope.assignedCwd,cwd,token.value))
  throw new ReadScopeError(token.value,'must name a write target inside the assigned worktree');
 if(packageFiles&&(isPackageFile(token.value)||isPackageFile(target)))packageFiles.changed=true;
}

/** Deleting scratch files: rm or Remove-Item on literal plain worktree files, the delete counterpart of a Write tool create. */
function worktreeRemove(scope:ReadScope,cwd:string,name:string,tokens:Token[],powershell:boolean,packageFiles?:PackageFileWrites){
 const posix=name==='rm',files:Token[]=[];
 let literalPath=false,pathValue=false;
 for(let index=0;index<tokens.length;index++){
  const token=tokens[index]!,option=token.quoted?undefined:token.value.toLowerCase();
  if(pathValue){files.push(token);pathValue=false;continue;}
  if(option===(posix?'-f':'-force'))continue;
  if(!posix&&(option==='-path'||option==='-literalpath')){
   if(literalPath)return unexpected('one '+name+' path parameter');
   literalPath=pathValue=true;
   continue;
  }
  if(token.comma||/^[~-]/.test(token.value)||!option&&/^-/.test(token.value))
   return unexpected('a literal file path'+(posix?' and at most the -f option':' and at most -Force')+' for '+name);
  files.push(token);
 }
 if(pathValue||!files.length)return unexpected('a literal file to delete');
 for(const token of files){
  worktreeWrite(scope,cwd,token,powershell,packageFiles);
  // Plain files only: no directory trees, even empty ones, and no symlink or junction that leads to a directory.
  const path=resolve(cwd,token.value);
  if(lstatSync(path,{throwIfNoEntry:false})?.isDirectory()||statSync(path,{throwIfNoEntry:false})?.isDirectory())
   throw new ReadScopeError(token.value,'must name a file, not a directory');
 }
 return 'write' as const;
}

/** Move-Item and Copy-Item between literal worktree paths. */
function powershellCopyOrMove(scope:ReadScope,cwd:string,name:string,tokens:Token[],packageFiles?:PackageFileWrites){
 const move=name==='move-item';
 let source:Token|undefined,destination:Token|undefined,literal=false;
 for(let index=0;index<tokens.length;index++){
  const token=tokens[index]!,option=token.quoted?undefined:token.value.toLowerCase();
  if(option==='-force')continue;
  if(option==='-path'||option==='-literalpath'||option==='-destination'){
   const value=tokens[++index];
   if(!value||!value.quoted&&value.value.startsWith('-'))return unexpected('a literal path after '+token.value);
   if(option==='-destination'){
    if(destination)return unexpected('one '+name+' destination');
    destination=value;
   }else{
    if(source)return unexpected('one '+name+' source');
    source=value;literal=option==='-literalpath';
   }
   continue;
  }
  if(option?.startsWith('-'))return unexpected('a supported '+name+' option instead of '+JSON.stringify(token.value));
  if(!source)source=token;
  else if(!destination)destination=token;
  else return unexpected('one '+name+' source and destination');
 }
 if(!source||!destination)return unexpected('a literal '+name+' source and destination');
 if(!literal&&/[*?[\]]/.test(source.value))return unexpected('a literal '+name+' source without wildcards');
 if(move)worktreeWrite(scope,cwd,source,true,packageFiles);
 else checkPaths(scope,cwd,[source],'literal',literal);
 worktreeWrite(scope,cwd,destination,true,packageFiles);
 return 'write' as const;
}

function powershellRead(scope:ReadScope,cwd:string,name:string,tokens:Token[]){
 const commands:Record<string,string[]>={
  'get-content':['-totalcount','-tail','-raw'],
  'get-childitem':['-name','-file','-directory','-force','-recurse','-depth'],
  'get-item':['-force'],
  'test-path':[],
  'select-string':['-pattern','-casesensitive','-simplematch','-list'],
 };
 let literal=false,recursive=false,wantsPath=false,pattern=false,hadPathOption=false;
 const paths:Token[]=[];
 for(let index=0;index<tokens.length;index++){
  const token=tokens[index]!,option=token.value.toLowerCase();
  if(token.comma){
   if(wantsPath||!paths.length)return unexpected('a literal path on both sides of each comma');
   wantsPath=true;continue;
  }
  if(!token.quoted&&option.startsWith('-')){
   if(wantsPath)return unexpected('a literal path after the path option or comma');
   if(option==='-path'||option==='-literalpath'){
    if(hadPathOption||paths.length)return unexpected('a single PowerShell path parameter');
    hadPathOption=true;literal=option==='-literalpath';wantsPath=true;continue;
   }
   if(!commands[name]!.includes(option))return unexpected('a supported '+name+' option instead of '+JSON.stringify(token.value));
   if(option==='-recurse'||option==='-depth')recursive=true;
   if(['-totalcount','-tail','-depth'].includes(option)&&!numeric.test(tokens[++index]?.value??''))
    return unexpected('a numeric value for '+option);
   if(option==='-pattern'){
    const value=tokens[++index];
    if(!value||value.comma||!value.quoted&&/^-/.test(value.value)||pattern)
     return unexpected('one literal Select-String pattern');
    pattern=true;
   }
   continue;
  }
  if(name==='select-string'&&!pattern&&!wantsPath&&!paths.length){pattern=true;continue;}
  if(paths.length&&!wantsPath)return unexpected('comma-separated PowerShell paths');
  paths.push(token);wantsPath=false;
 }
 if(wantsPath||!paths.length&&name!=='get-childitem'||name==='select-string'&&!pattern)
  return unexpected('explicit PowerShell paths and required arguments');
 checkPaths(scope,cwd,paths.length?paths:[{value:'.',quoted:false}],recursive?'tree':'literal',literal);
}

export function ticketEvidencePath(value:unknown):value is string{
 return typeof value==='string'&&value.length<=260&&!/[\\:\p{Cc}]/u.test(value)&&
  value.split('/').every(part=>part&&part!=='.'&&part!=='..'&&part.toLowerCase()!=='.git');
}

const objectId=/^[a-f0-9]{7,64}$/i;
const fullObjectId=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const rangeSeparator=/\.{2,3}/;
const revisionPart=/^([^~^]+)((?:[~^]\d*)*)$/;
const gitDisplay=new Set(['--no-ext-diff','--no-textconv','--stat','--name-only','--name-status','--numstat','--summary','--check',
 '--oneline','--no-decorate','--ignore-submodules=none','--no-renames']);
const gitPrettyFormat=/^--(?:format|pretty)=(\S+)$/;
const literalGitPrettyFormat=/^(?:t?format:|.*%|(?:oneline|short|medium|full|fuller|reference|email|mboxrd|raw)$)/;
const gitRefFormat=/%[-+ ]?(?:[NdD]|[acg][NEL]|\((?:decorate|describe)[):])/;
const diffDisplay=new Set(['-p','--patch','--stat','--shortstat','--name-only','--name-status','--numstat','--summary','--check','--raw']);
const changeDisplay=new Set(['-p','--patch','--no-patch','--shortstat','--raw','--no-color','--exit-code','--quiet',
 '--color=never','--binary','--first-parent','--reverse','--no-merges','--graph']);
const gitRedirects=['GIT_DIR','GIT_COMMON_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY',
 'GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_NAMESPACE','GIT_GRAFT_FILE','GIT_SHALLOW_FILE','GIT_REPLACE_REF_BASE'];

function revisionArgument(value:string,binding?:GitReadBinding,change=false){
 const terms=value.split(rangeSeparator);
 return terms.length<=2&&terms.every(term=>{
  const ref=revisionPart.exec(term)?.[1];
  return ref!==undefined&&(ref==='HEAD'||objectId.test(ref)||!!binding&&(ref===binding.branch||ref==='refs/heads/'+binding.branch)||
   change&&/^[a-zA-Z0-9][a-zA-Z0-9/._-]*$/.test(ref));
 });
}

function gitProbe(cwd:string,env=projectGitEnvironment()){
 const executable=installedGit(cwd),options={cwd,encoding:'utf8' as const,windowsHide:true,timeout:2500,maxBuffer:64*1024,
  env:{...env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'}};
 return (args:string[],input?:string)=>spawnSync(executable,['--no-replace-objects',...args],{...options,input});
}

function gitSettings(git:ReturnType<typeof gitProbe>,pattern:string){
 const result=git(['config','--null','--show-scope','--get-regexp',pattern]);
 if(result.status===1&&!result.stderr)return [];
 if(result.status!==0)return;
 const parts=result.stdout.split('\0');
 if(parts.pop()!==''||parts.length%2)return;
 const settings:{scope:string;key:string;value:string}[]=[];
 for(let index=0;index<parts.length;index+=2){
  const entry=parts[index+1]!,separator=entry.indexOf('\n');
  settings.push({scope:parts[index]!,key:separator<0?entry:entry.slice(0,separator),
   value:separator<0?'':entry.slice(separator+1)});
 }
 return settings;
}

/** The branches whose current state a ticket may bring in: its target and, for a delivery branch, the branch that one goes to. */
const mergeableBranches=({target,integration}:GitReadBinding)=>[target,integration].filter(name=>name!==undefined);
const commitPrefix=/^[a-f0-9]{7,64}$/;

const refCommit=(git:ReturnType<typeof gitProbe>,ref:string)=>{
 const result=git(['show-ref','--verify','--hash',ref]);
 return result.status===0?result.stdout.trim():undefined;
};

function mergeOrRebaseTarget(git:ReturnType<typeof gitProbe>,binding:GitReadBinding,target:string,merge:boolean):boolean{
 if(target.startsWith('-'))return false;
 const exact=fullObjectId.test(target);
 const selected=git(['rev-parse','--verify','--end-of-options',target+'^{commit}']);
 if(selected.status!==0)return false;
 const commit=selected.stdout.trim();
 if(exact&&target===commit&&commit===binding.base)return true;
 // Notes name an earlier commit by its first digits. Git prefers a ref of that name, which then has to be the same commit.
 if(merge&&commitPrefix.test(target)&&commit.startsWith(target)&&binding.earlier?.includes(commit))return true;
 // A rebase onto anything but the target rewrites a delivery branch or loses the assigned base, and the result is then refused.
 return (merge?mergeableBranches(binding):[binding.target].filter(name=>name!==undefined)).some(branch=>commit===refCommit(git,'refs/heads/'+branch)&&
  (exact&&target===commit||namesBranch(git,branch,target,commit)));
}

/** Whether the words name this branch, or its tracking ref while that is at the same commit. */
function namesBranch(git:ReturnType<typeof gitProbe>,branch:string,target:string,commit:string):boolean{
 // With ambiguity warnings disabled, rev-parse reports Git's first matching ref.
 const symbolic=git(['-c','core.warnAmbiguousRefs=false','rev-parse','--verify','--symbolic-full-name','--end-of-options',target]);
 if(symbolic.status!==0)return false;
 const ref=symbolic.stdout.trim();
 // Git reports the destination of a symbolic ref. Check earlier spellings for a shadowing alias.
 const spellings=[target,'refs/'+target,'refs/tags/'+target,'refs/heads/'+target,'refs/remotes/'+target];
 const index=spellings.indexOf(ref);
 if(index<0)return false;
 const earlierRefs=spellings.slice(1,index);
 if(earlierRefs.length){
  const refs=git(['for-each-ref','--format=%(refname)',...earlierRefs]);
  if(refs.status!==0||refs.stdout.split(/\r?\n/).some(name=>earlierRefs.includes(name)))return false;
 }
 if(ref==='refs/heads/'+branch)return true;
 const remote=git(['config','--get','branch.'+branch+'.remote']);
 const name=remote.stdout?.trim();
 if(remote.status!==0||!name||name==='.')return false;
 const upstream='refs/remotes/'+name+'/'+branch;
 return ref===upstream&&commit===refCommit(git,upstream);
}

function checkGitDiffPrograms(git:ReturnType<typeof gitProbe>,flags:string[]){
 const external=flags.includes('--no-ext-diff')?[]:['diff\\.external','diff\\..+\\.command'];
 const conversion=flags.includes('--no-textconv')?[]:['diff\\..+\\.textconv'];
 const patterns=[...external,...conversion],rule='Git display without external diff or text conversion programs';
 if(external.length&&process.env.GIT_EXTERNAL_DIFF)return unexpected(rule);
 if(!patterns.length)return;
 const settings=gitSettings(git,'^('+patterns.join('|')+')$');
 if(!settings||settings.some(({scope})=>scope!=='system'))return unexpected(rule);
 // An installation driver can also be selected by the worktree or index attributes.
 const drivers=settings.flatMap(({key})=>{
  const name=/^diff\.(.+)\.(?:command|textconv)$/.exec(key)?.[1];
  return name?[name.replace(/[.*+?^()|[\]{}$\\]/g,'\\$&')]:[];
 });
 if(!drivers.length)return;
 const pattern='^[[:blank:]]*[^#[:blank:]].*[[:blank:]]diff=('+drivers.join('|')+')([[:space:]]|$)';
 const search=['--quiet','--text','--no-textconv','-E','-e',pattern,'--',':(top,glob)**/.gitattributes'];
 for(const source of [['--untracked','--no-exclude-standard'],['--cached']])
  if(git(['grep',...source,...search]).status!==1)return unexpected(rule);
}

function checkGitHistory(scope:ReadScope,cwd:string,revisions:string[],binding:GitReadBinding|undefined,noReplace:boolean,git=gitProbe(cwd)){
 if(revisions.length&&!binding)return unexpected('a captured Git branch for history reads');
 const layout=git(['rev-parse','--path-format=absolute','--show-toplevel','--git-path','objects/info/alternates','--git-path','info/grafts']);
 const [root,alternates,grafts]=layout.stdout?.trim().split(/\r?\n/)??[];
 if(layout.status!==0||!root||!alternates||!grafts||scope.target(cwd,root,'workdir')!==scope.workspace)
  return unexpected('Git history in the assigned worktree');
 if([alternates,grafts].some(path=>lstatSync(path,{throwIfNoEntry:false})))
  return unexpected('Git history without alternate object stores or grafts');
 if(!noReplace){
  const replacements=git(['for-each-ref','--count=1','refs/replace/']);
  if(replacements.status!==0||replacements.stdout.trim())return unexpected('Git history with replacement objects disabled');
 }
 if(!revisions.length||!binding)return;
 const anchors=[`refs/heads/${binding.branch}`];
 if(binding.base&&fullObjectId.test(binding.base))anchors.push(binding.base);
 // A repair may read what it merges: the current target, or the merge the Runner left in conflict for it.
 if(binding.target)anchors.push(...mergeableBranches(binding).map(name=>`refs/heads/${name}`),'MERGE_HEAD');
 anchors.push(...(binding.earlier??[]).filter(commit=>fullObjectId.test(commit)));
 const requested=[...new Set(revisions.flatMap(argument=>argument.split(rangeSeparator)
  .flatMap(term=>[term.split(/[~^]/,1)[0]!,term])))];
 const terms=[...new Set([...anchors,...requested])];
 // Query the exact object type. Peeling an annotated tag would also admit its unrelated tag text.
 const objects=git(['cat-file','--batch-check=%(objectname) %(objecttype)'],terms.join('\n')+'\n');
 const rows=objects.stdout?.trimEnd().split(/\r?\n/)??[];
 if(objects.status!==0||objects.stderr||rows.length!==terms.length)return unexpected('Git revisions the guard can resolve unambiguously');
 const commits=new Map(terms.flatMap((term,index)=>{
  const [hash,type]=rows[index]!.split(' ');
  return hash&&type==='commit'&&fullObjectId.test(hash)?[[term,hash] as const]:[];
 }));
 const tips=anchors.flatMap(anchor=>commits.get(anchor)??[]),checked=new Set<string>();
 for(const revision of requested){
  const hash=commits.get(revision);
  if(!hash||!checked.has(hash)&&!tips.some(tip=>hash===tip||git(['merge-base','--is-ancestor',hash,tip]).status===0))
   throw new RevisionRefused(revision,'must name a commit reachable from the assigned Git branch, its base, the current target branch, an earlier request for the same ticket or the merge in progress');
  checked.add(hash);
 }
}

const gitWriteHooks=['pre-commit','prepare-commit-msg','commit-msg','post-commit','post-checkout','post-index-change',
 'reference-transaction','pre-merge-commit','post-merge','pre-rebase','post-rewrite','pre-applypatch','applypatch-msg','post-applypatch'];

function hasConfiguredWriteHook(git:ReturnType<typeof gitProbe>){
 const settings=gitSettings(git,'^hook\\..+\\.(event|command|enabled)$');
 if(!settings)return true;
 const localNames=new Set(settings.filter(({scope})=>scope==='local'||scope==='worktree')
  .map(({key})=>key.slice('hook.'.length,key.lastIndexOf('.'))));
 if(!localNames.size)return false;
 const events=new Set(settings.filter(({key})=>key.endsWith('.event')).map(({value})=>value));
 return gitWriteHooks.some(event=>{
  if(!events.has(event))return false;
  // Git resolves disabled hooks and overrides without running their commands.
  const active=git(['hook','list','-z',event]);
  return active.status!==1&&(active.status!==0||localNames.has(event)||active.stdout.split('\0').some(name=>localNames.has(name)));
 });
}

function checkRunBranchPush(scope:ReadScope,cwd:string,branch:string,refspec:string|undefined){
 const expected='refs/heads/'+branch;
 const deny=()=>unexpected('a non-force push of the checked-out run branch to origin only');
 if(![branch,expected,`HEAD:${expected}`,`${expected}:${expected}`].includes(refspec??'')||
  process.env.GIT_CONFIG||gitRedirects.some(name=>process.env[name]))return deny();
 // Inspect the same Git configuration the push uses, including its environment overrides.
 const configEnv=Object.fromEntries(Object.entries(process.env).filter(([name])=>/^GIT_CONFIG_/i.test(name)));
 const git=gitProbe(cwd,projectGitEnvironment(process.env,configEnv));
 const layout=git(['rev-parse','--path-format=absolute','--show-toplevel','--git-path','hooks']);
 const [root,hooks]=layout.stdout.trim().split(/\r?\n/);
 const head=git(['symbolic-ref','--quiet','HEAD']);
 if(layout.status!==0||!root||!hooks||scope.target(cwd,root,'workdir')!==scope.workspace||
  head.status!==0||head.stdout.trim()!==expected)return deny();
 if(refspec===branch){
  const source=git(['rev-parse','--symbolic-full-name','--verify','--end-of-options',branch]);
  if(source.status!==0||source.stderr||source.stdout.trim()!==expected)return deny();
 }
 const remote=git(['remote','get-url','--push','--all','origin']);
 const urls=remote.stdout.trim().split(/\r?\n/);
 const settings=gitSettings(git,'^(remote\\.origin\\.(mirror|push|receivepack)|push\\.(followtags|recursesubmodules|pushoption)|submodule\\.recurse|hook\\..+\\.event)$');
 if(remote.status!==0||urls.length!==1||!urls[0]||!settings||
  ['pre-push','reference-transaction'].some(hook=>lstatSync(resolve(cwd,hooks,hook),{throwIfNoEntry:false}))||settings.some(({key,value})=>{
   if(key.startsWith('hook.'))return value==='pre-push'||value==='reference-transaction';
   if(['remote.origin.push','remote.origin.receivepack','push.pushoption'].includes(key))return true;
   return !/^(?:false|no|off|0)$/i.test(value);
  }))return deny();
 return 'push' as const;
}

const stageOptions=new Set(['-A','--all','-u','--update','-f','--force','-N','--intent-to-add','--ignore-removal','-v','--verbose']);
const restoreOptions=new Set(['-S','--staged','-W','--worktree','--ours','--theirs','--ignore-unmerged','--']);

function messageOptions(tokens:Token[],option:RegExp){
 let messages=0;
 for(let index=0;index<tokens.length;index++){
  const value=tokens[index]!.value;
  if(option.test(value))continue;
  if(/^(?:--message=|-m.+)/.test(value)){messages++;continue;}
  if(['-m','-qm','-am','--message'].includes(value)&&tokens[++index]?.value.trim()){messages++;continue;}
  return unexpected('literal Git message arguments and supported options');
 }
 return messages;
}

/** What a merge names besides its options. A message option takes exactly the next word, whatever that looks like. */
function mergeTargets(values:string[]){
 const targets:string[]=[];
 for(let index=0;index<values.length;index++){
  const value=values[index]!;
  if(value==='-m'||value==='--message')index++;
  else if(!/^(?:--ff|--ff-only|--no-ff|--no-edit|--no-commit|--message=.+|-m.+)$/.test(value))targets.push(value);
 }
 return targets;
}

function gitChange(scope:ReadScope,cwd:string,operation:string|undefined,tokens:Token[],git:ReturnType<typeof gitProbe>,
 binding:GitReadBinding|undefined,noReplace:boolean,packageFiles?:PackageFileWrites):'read'|'write'|undefined{
 const values=tokens.map(token=>token.value),separator=values.indexOf('--');
 const before=separator<0?tokens:tokens.slice(0,separator),after=separator<0?[]:tokens.slice(separator+1);
 const symbol=()=>git(['symbolic-ref','--quiet','HEAD']).stdout.trim().replace(/^refs\/heads\//,'');
 const ownBranch=binding?.branch;
 const checkWrite=()=>{
  if(binding?.writeOperations&&!binding.writeOperations.includes(operation??''))
   return unexpected('a Git write allowed on the assigned branch');
  const layout=git(['rev-parse','--path-format=absolute','--show-toplevel','--git-path','hooks']);
  const [root,hooks]=layout.stdout.trim().split(/\r?\n/);
  if(layout.status!==0||!root||!hooks||scope.target(cwd,root,'workdir')!==scope.workspace)
   return unexpected('a Git write in the assigned worktree');
  if(ownBranch&&operation!=='checkout'&&operation!=='switch'){
   const branch=symbol();
   if(branch&&branch!==ownBranch)return unexpected('a Git write on the assigned branch');
  }
  if(gitWriteHooks.some(hook=>lstatSync(resolve(cwd,hooks,hook),{throwIfNoEntry:false}))||hasConfiguredWriteHook(git))
   return unexpected('a Git write without active hooks');
  return 'write' as const;
 };
 if(operation==='add'||operation==='restore'){
  const options=operation==='add'?stageOptions:restoreOptions;
  const sources=operation==='restore'?before.filter(token=>token.value.startsWith('--source=')):[];
  const operands=before.filter(token=>!options.has(token.value)&&!sources.includes(token));
  if(separator>=0&&operands.length||sources.length>1)
   return unexpected('unambiguous Git options and literal paths');
  const files=separator>=0?after:operands;
  if(!files.length&&(operation==='restore'||!values.some(value=>/^(?:-A|--all|-u|--update)$/.test(value))))
   return unexpected('literal Git write targets');
  checkPaths(scope,cwd,files,'git-path');
  if(sources.length){
   const revision=sources[0]!.value.slice('--source='.length);
   if(!revisionArgument(revision,binding,true))return unexpected('a literal Git restore source');
   checkGitHistory(scope,cwd,[revision],binding??{branch:symbol()},noReplace,git);
  }
  const result=checkWrite();
  const restoresWorktree=operation==='restore'&&
   (!before.some(({value})=>value==='--staged'||value==='-S')||before.some(({value})=>value==='--worktree'||value==='-W'));
  if(packageFiles&&restoresWorktree){
   const paths=files.map(file=>relative(cwd,scope.target(cwd,file.value,'git-path')).split('\\').join('/')||'.');
   if(files.some(file=>isPackageFile(file.value))||paths.some(isPackageFile))packageFiles.changed=true;
   else{
    // A restore pathspec can select a directory, including files present only in its source tree.
    const index=git(['ls-files','-z','--',...paths]);
    const tree=sources.length?git(['ls-tree','-rz','--name-only',sources[0]!.value.slice('--source='.length),'--',...paths]):undefined;
    if(index.stdout?.split('\0').some(isPackageFile)||tree?.stdout?.split('\0').some(isPackageFile))packageFiles.changed=true;
   }
  }
  return result;
 }
 if(operation==='commit'){
  if(!messageOptions(tokens,/^(?:-q|--quiet|-a|--all|--no-edit|--allow-empty|--signoff|--amend)$/)&&!values.includes('--no-edit'))
   return unexpected('a literal Git commit message or --no-edit');
  return checkWrite();
 }
 if(operation==='switch'||operation==='checkout'){
  const branch=ownBranch??symbol();
  if(!branch||values.length!==1||values[0]!==branch)
   return unexpected('a switch or checkout of the assigned Git branch');
  return checkWrite();
 }
 if(operation==='merge'||operation==='rebase'){
  if(values.length===1&&['--continue','--abort'].includes(values[0]!))return checkWrite();
  const targets=operation==='rebase'?values:mergeTargets(values);
  const target=targets[0],rule='a merge or rebase onto the assigned Git base or current project target';
  if(!binding?.base||!target||targets.length!==1||target.startsWith('-'))return unexpected(rule);
  if(!mergeOrRebaseTarget(git,binding,target,operation==='merge'))throw new RevisionRefused(undefined,rule);
  return checkWrite();
 }
 if(operation==='stash'){
  const [subcommand='push',...args]=values;
  if(subcommand==='list'&&args.length===0)return 'read';
  if(!values.length||subcommand==='push'){
   messageOptions(before.slice(1),/^(?:-q|--quiet|-u|--include-untracked|--keep-index|--staged)$/);
   checkPaths(scope,cwd,after,'git-path');
   return checkWrite();
  }
  const selector=args.filter(value=>value!=='--stat');
  if(!['show','apply','pop'].includes(subcommand)||subcommand!=='show'&&args.includes('--stat')
   ||selector.length>1||selector.length===1&&!/^stash@\{\d+\}$/.test(selector[0]!))
   return unexpected('a supported Git stash operation');
  // The stash stack is shared by linked worktrees. Check the selected stash belongs to this branch.
  const stash=git(['log','-1','--format=%s',selector[0]??'refs/stash','--']);
  const branch=ownBranch??symbol(),subject=stash.stdout.trim();
  if(stash.status!==0||!branch||!['On '+branch+':','WIP on '+branch+':'].some(prefix=>subject.startsWith(prefix)))
   return unexpected('a stash created on the assigned Git branch');
  return subcommand==='show'?'read':checkWrite();
 }
}

function gitCommand(scope:ReadScope,cwd:string,tokens:Token[],change:boolean,binding?:GitReadBinding,
 packageFiles?:PackageFileWrites,fileWrites=false,powershell=false):'read'|'write'{
 if(gitRedirects.some(name=>process.env[name]))return unexpected('Git without repository, index or object store overrides');
 if(tokens[0]?.value==='-C'){
  const location=tokens[1];
  if(!location)return unexpected('an explicit Git working directory');
  if(scope.target(cwd,location.value,'workdir')!==scope.workspace)
   throw new ReadScopeError(location.value,'must be the assigned worktree for git -C');
  cwd=resolve(cwd,location.value);
  tokens=tokens.slice(2);
 }
 if(tokens[0]?.value==='--no-pager')tokens=tokens.slice(1);
 const pinned=binding?.pinnedFiles,base=binding?.base;
 const noOptionalLocks=pinned&&tokens[0]?.value==='--no-optional-locks';
 if(noOptionalLocks)tokens=tokens.slice(1);
 const noReplace=tokens[0]?.value==='--no-replace-objects';
 if(noReplace)tokens=tokens.slice(1);
 const noLazyFetch=pinned&&tokens[0]?.value==='--no-lazy-fetch';
 if(noLazyFetch)tokens=tokens.slice(1);
 const operation=tokens.shift()?.value;
 // git diff --output writes the diff to one literal file, which must be inside the worktree.
 let output:Token|undefined;
 const outputIndex=tokens.findIndex(token=>/^--output(?:=|$)/.test(token.value));
 const optionsEnd=tokens.findIndex(token=>token.value==='--');
 if(fileWrites&&!pinned&&operation==='diff'&&outputIndex!==-1&&(optionsEnd===-1||outputIndex<optionsEnd)){
  const option=tokens[outputIndex]!,attached=option.value.startsWith('--output=');
  output=attached?{value:option.value.slice('--output='.length),quoted:option.quoted}:tokens[outputIndex+1];
  if(!output?.value||output.comma)return unexpected('a literal git diff --output target');
  tokens=tokens.filter((_,index)=>index!==outputIndex&&(attached||index!==outputIndex+1));
 }
 const values=tokens.map(token=>token.value);
 const separator=values.indexOf('--');
 const flags=separator===-1?values:values.slice(0,separator);
 const paths=separator===-1?[]:tokens.slice(separator+1);
 const revision=(value:string)=>pinned?value==='HEAD'||value===base:revisionArgument(value,binding,change);
 if(scope.target(cwd,'.','workdir')!==scope.workspace)
  throw new ReadScopeError(cwd,'must be the assigned worktree for Git commands');
 let lookup:ReturnType<typeof gitProbe>|undefined;
 const git:ReturnType<typeof gitProbe>=(args,input)=>(lookup??=gitProbe(cwd))(args,input);
 if(operation==='show'&&noLazyFetch&&noReplace&&base&&fullObjectId.test(base)&&separator===-1&&
   values.length===6&&values[0]==='--no-ext-diff'&&values[1]==='--no-textconv'&&
   values[2]==='--no-notes'&&values[3]==='--no-decorate'&&values[4]==='--no-mailmap'){
  const object=values[5]!;
  if(object.startsWith(base+':')){
   if(!ticketEvidencePath(object.slice(base.length+1)))return unexpected('a literal path in the pinned target commit');
   checkGitHistory(scope,cwd,[base],binding,true,git);
   return 'read';
  }
 }
 if(pinned&&operation!=='log'&&operation!=='diff'&&(operation!=='status'||!noOptionalLocks))
  return unexpected('a pinned target blob, Git status with --no-optional-locks, or scoped Git log or diff');
 if(pinned&&operation==='log'){
  const formats=flags.flatMap(value=>gitPrettyFormat.exec(value)?.[1]??[]);
  // Pretty formats can consult notes or tags, and mailmap.blob can name another revision.
  if(!flags.includes('--no-notes')||!flags.includes('--no-decorate')||!flags.includes('--no-mailmap')||
    !flags.includes('--oneline')&&!formats.length||
    formats.some(format=>!literalGitPrettyFormat.test(format)||gitRefFormat.test(format)))
   return unexpected('Git log with --no-notes, --no-decorate, --no-mailmap, and an explicit format without notes or refs');
 }
 if(tokens.some(token=>token.comma||!token.value||token.value.includes('"')))
  return unexpected('unambiguous native Git arguments');
 if(change){
  if(!lstatSync(resolve(cwd,'.git'),{throwIfNoEntry:false}))return unexpected('Git at the assigned worktree root');
  const result=pinned?undefined:gitChange(scope,cwd,operation,tokens,git,binding,noReplace,packageFiles);
  if(result)return result;
 }
 const history=(terms:string[])=>checkGitHistory(scope,cwd,terms,binding??(change&&terms.length?
  {branch:git(['symbolic-ref','--quiet','HEAD']).stdout.trim().replace(/^refs\/heads\//,'')}:undefined),noReplace,git);
 if(change&&operation==='diff-tree'&&separator===-1&&flags.length===4&&
  ['--no-commit-id','--name-only','-r'].every(flag=>flags.slice(0,3).includes(flag))&&revision(flags[3]!)){
  history([flags[3]!]);return 'read';
 }
 if(operation==='rev-parse'&&separator===-1&&flags.length&&flags.every(value=>['--short','--abbrev-ref','--show-toplevel'].includes(value)
  ||change&&/^--(?:verify|is-inside-work-tree|short=\d+)$/.test(value)||revision(value))){
  const terms=flags.filter(revision);
  if(terms.length)history(terms);
  return 'read';
 }
 if(operation==='status'&&flags.every(value=>/^(?:-s|-b|-sb|--short|--porcelain|--branch)$/.test(value)
  ||change&&/^--(?:porcelain=v[12]|untracked-files(?:=(?:no|normal|all))?)$/.test(value))){
  checkPaths(scope,cwd,paths,'git-path');return 'read';
 }
 if(operation==='ls-files'&&flags.every(value=>['-z','--cached','--stage','--others','--exclude-standard'].includes(value))){
  checkPaths(scope,cwd,paths,'git-path');return 'read';
 }
 if(change&&operation==='branch'&&separator===-1&&flags.every(value=>/^(?:-[alrv]+|--list|--show-current|--no-color)$/.test(value)))
  return 'read';
 const blame=operation==='blame'&&separator!==-1&&paths.length===1&&flags.every(value=>/^-L\d+,\d+$/.test(value)||revision(value));
 const objectPaths=change&&operation==='show'?flags.filter(value=>revision(value.split(':',1)[0]!)&&value.includes(':')):[];
 // Git also accepts an existing path without -- when the name cannot resolve to a revision.
 const barePaths=change&&operation==='diff'&&separator===-1?tokens.filter(token=>!token.value.startsWith('-')&&
  lstatSync(scope.target(cwd,token.value,'git-path'),{throwIfNoEntry:false})&&
  git(['rev-parse','--verify','--end-of-options',token.value]).status!==0):[];
 const bareNames=barePaths.map(token=>token.value);
 const needsDiffFlags=operation==='show'||operation==='diff'&&!pinned&&flags.some(revision);
 const display=(operation==='diff'||operation==='show'||operation==='log')&&
  (change||!needsDiffFlags||flags.includes('--no-ext-diff')&&flags.includes('--no-textconv'))&&
  flags.every(value=>gitDisplay.has(value)||revision(value)||objectPaths.includes(value)||bareNames.includes(value)||
   /^(?:-\d+|--max-count=\d+)$/.test(value)||gitPrettyFormat.test(value)||
   pinned&&operation==='log'&&['--no-notes','--no-mailmap'].includes(value)||
   change&&changeDisplay.has(value)||operation==='diff'&&['--cached','--staged'].includes(value));
 if(blame||display){
  checkPaths(scope,cwd,[...paths,...barePaths],'git-path');
  checkPaths(scope,cwd,objectPaths.map(value=>({value:value.slice(value.indexOf(':')+1),quoted:true})),'git-path');
  const terms=[...flags.filter(value=>!bareNames.includes(value)&&revision(value)),...objectPaths.map(value=>value.split(':',1)[0]!)];
  const usesHead=terms.includes('HEAD')||!terms.length&&(operation!=='diff'||flags.some(value=>['--cached','--staged'].includes(value)));
  if(pinned&&usesHead&&git(['rev-parse','--verify','HEAD']).stdout?.trim()!==base)
   return unexpected('Git HEAD at the pinned target commit');
  history(usesHead&&!terms.length?['HEAD']:terms);
  if(display&&(operation!=='log'||flags.some(value=>diffDisplay.has(value))))checkGitDiffPrograms(git,flags);
  if(output){
   worktreeWrite(scope,cwd,output,powershell,packageFiles);
   return 'write';
  }
  return 'read';
 }
 return unexpected('a supported Git operation and literal path arguments');
}

const readers:Record<string,{flags?:RegExp;numbers?:string[];patterns?:number;stdin?:boolean;max?:number;tree?:boolean}>={
 cat:{flags:/^(?:-n|--number)$/},type:{},
 head:{flags:/^-\d+$/,numbers:['-n','--lines','-c','--bytes'],stdin:true},
 tail:{flags:/^-\d+$/,numbers:['-n','--lines','-c','--bytes'],stdin:true},
 wc:{flags:/^-[clmw]+$/,stdin:true},ls:{flags:/^-[al]+$/},dir:{},
 sort:{flags:/^-[nru]+$/,stdin:true},uniq:{flags:/^-[cdu]+$/,stdin:true,max:1},
 grep:{flags:/^(?:-[nriFlcHE]+|--line-number|--recursive|--ignore-case|--fixed-strings)$/,patterns:1,stdin:true},
 sed:{flags:/^-n$/,patterns:1,stdin:true},
 rg:{flags:/^(?:-[niFlcS]+|--files|--line-number|--ignore-case|--fixed-strings|--files-with-matches|--hidden|--no-ignore|--no-heading|--heading|--count|--smart-case|--no-config)$/,
  numbers:['-m','--max-count','-A','-B','-C','--after-context','--before-context','--context'],patterns:1,tree:true},
};

function fileReader(scope:ReadScope,cwd:string,name:string,tokens:Token[],piped:boolean,rewrite?:RewriteSearch){
 const spec=readers[name]!,paths:Token[]=[];
 let patterns=spec.patterns??0,positional=false,recursive=spec.tree===true,noConfig=false,noIgnore=false,includesHidden=false,hasGlob=false;
 for(let index=0;index<tokens.length;index++){
  const token=tokens[index]!,value=token.value;
  if(!positional&&value==='--'&&!token.quoted){positional=true;continue;}
  if(!positional&&value.startsWith('-')){
   if(token.quoted)return unexpected('unquoted static options and literal operands');
   if(spec.flags?.test(value)){
    if(name==='rg'&&value==='--files')patterns=0;
    if(name==='rg'&&value==='--no-config')noConfig=true;
    if(value==='--no-ignore')noIgnore=true;
    if(value==='--hidden')includesHidden=true;
    if(name==='grep'&&(value==='--recursive'||/^-[a-zA-Z]*r/.test(value)))recursive=true;
    continue;
   }
   if(spec.numbers?.includes(value)&&numeric.test(tokens[index+1]?.value??'')){index++;continue;}
   if(name==='rg'&&['-g','--glob','--iglob','-t','--type','-T','--type-not'].includes(value)){
    const filter=tokens[++index];
    if(!filter||filter.comma||filter.value.startsWith('-')||!filter.quoted&&/[\[\]*?{}]/.test(filter.value))
     return unexpected('a quoted ripgrep filter');
    if(['-g','--glob','--iglob'].includes(value)){checkReadGlob(filter.value);hasGlob=true;}
    else if(!/^[\w-]+$/.test(filter.value)||filter.value.startsWith('-'))return unexpected('a named ripgrep file type');
    continue;
   }
   return unexpected('a supported '+name+' option instead of '+JSON.stringify(value));
  }
  positional=true;
  if(patterns){
   if(token.comma||!token.quoted&&/[\[\]*?~]/.test(value)||
    name==='sed'&&(tokens[0]?.value!=='-n'||!/^\d+(?:,\d+)?p$/.test(value)))
    return unexpected('a literal '+name+' pattern');
   patterns--;continue;
  }
  paths.push(token);
 }
 if(patterns||spec.max!==undefined&&paths.length>spec.max)
  return unexpected('the supported '+name+' argument shape');
 if(name==='rg'&&!noConfig&&process.env.RIPGREP_CONFIG_PATH)
  return unexpected('rg --no-config when ripgrep has an external configuration');
 if(piped){
  if(spec.stdin&&!paths.length&&!recursive)return;
  return unexpected('a known pipeline reader that takes input only from the preceding command');
 }
 if(!paths.length&&(name==='ls'||name==='dir'||name==='rg'||name==='grep'&&recursive))
  paths.push({value:'.',quoted:false});
 if(!paths.length)return unexpected('explicit read paths or a known pipeline source');
 // Ripgrep ignore files and command-line globs can explicitly include hidden directories.
 const excludeGitMetadata=name==='rg'&&rewrite!==undefined&&!hasGlob;
 const ignoreGitMetadata=excludeGitMetadata||name==='rg'&&noIgnore&&!includesHidden&&!hasGlob;
 checkPaths(scope,cwd,paths,recursive?'tree':'literal',false,ignoreGitMetadata);
 if(excludeGitMetadata)rewrite(original=>original.replace(/^rg\b/,"rg --iglob '!.git'"));
}

type RewriteSearch=(transform:(original:string)=>string)=>void;
const bashLiteral=(value:string)=>"'"+value.replaceAll("'","'\"'\"'")+"'";

function findReader(scope:ReadScope,cwd:string,tokens:Token[],rewrite:RewriteSearch){
 const path=tokens[0]&&!tokens[0].value.startsWith('-')?tokens.shift()!:{value:'.',quoted:false};
 checkPaths(scope,cwd,[path],'tree',false,true);
 const root=/^[!(),]$/.test(path.value)?'./'+path.value:path.value;
 const depth=tokens[0]?.value==='-maxdepth'&&numeric.test(tokens[1]?.value??'')?tokens.splice(0,2):[];
 const predicates:string[]=[];
 let print='-print';
 for(let index=0;index<tokens.length;index++){
  const flag=tokens[index]!;
  if(!flag.quoted&&/^-print0?$/.test(flag.value)&&index===tokens.length-1){print=flag.value;break;}
  const operand=tokens[++index];
  if(flag.quoted||!/^-(?:i?name|i?path|type)$/.test(flag.value)||!operand||operand.comma||
   !operand.quoted&&/[~*?\[\]]/.test(operand.value))return unexpected('a supported read-only find predicate');
  predicates.push(flag.value,bashLiteral(operand.value));
 }
 rewrite(()=>['find',bashLiteral(root),...depth.map(token=>token.value),'-iname','.git','-prune','-o',...predicates,print].join(' '));
}

const directVitest=process.platform==='win32'?/^(?:\.\/)?node_modules\/\.bin\/vitest\.cmd$/i:/^(?:\.\/)?node_modules\/\.bin\/vitest(?:\.cmd)?$/;
const isNode=(program:string)=>/^node(?:\.exe)?$/i.test(program)||isAbsolute(program)&&samePath(program,process.execPath);
const isNpm=(program:string)=>/^npm(?:\.cmd)?$/i.test(program);
const isNpxVitest=(program:string,operation?:string)=>/^npx(?:\.cmd)?$/i.test(program)&&operation==='vitest';
const isBareVitest=(program:string)=>/^vitest(?:\.cmd)?$/i.test(program);
const isVitestRun=(program:string,operation?:string)=>
 operation==='run'&&(isBareVitest(program)||directVitest.test(program));
const unsafeShimArgument=/[%!&|<>()^"\r\n]/;
// npm test, or npm run of check, lint, test or a test:<name> variant; the script must exist in the worktree manifest.
const npmCheckScript=([operation,script]:readonly string[])=>
 operation==='test'?'test':/^(?:run|run-script)$/.test(operation??'')&&
 (['test','check','lint'].includes(script??'')||/^test:[\w.:-]+$/.test(script??''))?script:undefined;
const testNamePattern=/^(?:--test-name-pattern|-t|--testNamePattern)$/;

/** npm passes its arguments to the script intact when no cmd.exe shim stands between the shell and npm. */
function npmArgumentsReachScript(){
 if(process.platform!=='win32')return true;
 // PowerShell runs npm.ps1 and Bash runs the npm shell script, which both start Node directly; only cmd.exe runs npm.cmd.
 for(const directory of pathDirectories(process.env.PATH)){
  const present=(name:string)=>lstatSync(resolve(directory,name),{throwIfNoEntry:false})?.isFile()===true;
  if(!['npm','npm.cmd','npm.ps1'].some(present))continue;
  return present('npm.ps1')&&present('npm');
 }
 return false;
}

/** A quoted test name pattern may hold a | alternation, the one shim metacharacter it needs. */
const safeShimPattern=(args:readonly Token[],index:number,npm:boolean)=>{
 const token=args[index]!,value=token.value;
 const pattern=testNamePattern.test(args[index-1]?.value??'')?value:/^--test-name-pattern=(.*)$/s.exec(value)?.[1];
 return npm&&token.quoted&&pattern!==undefined&&!unsafeShimArgument.test(pattern.replaceAll('|',''))&&npmArgumentsReachScript();
};
type ConfiguredChecks=readonly {executable:string;args:string[]}[];
const configuredCheckMatches=(checks:ConfiguredChecks,program:string,args:readonly string[])=>
 checks.some(check=>program===check.executable&&args.length===check.args.length&&
  args.every((arg,index)=>arg===check.args[index]));

function testPackage(scope:ReadScope,cwd:string,npmPrefix:boolean){
 const unavailable=()=>unexpected('a package manifest in the assigned worktree');
 for(let dir=scope.target(cwd,'.','workdir');;dir=dirname(dir)){
  const stat=lstatSync(resolve(dir,'package.json'),{throwIfNoEntry:false});
  if(stat){
   const path=scope.target(dir,'package.json','git-path');
   if(!stat.isFile()||stat.size>1024*1024)return unavailable();
   let manifest:{scripts?:Record<string,unknown>;name?:unknown;bin?:unknown};
   try{manifest=JSON.parse(readFileSync(path,'utf8'));}catch{return unavailable();}
   if(!manifest||typeof manifest!=='object'||Array.isArray(manifest))return unavailable();
   return {dir,manifest};
  }
  // npm stops at a dependency directory even if that directory has no package.json beside it.
  if(dir===scope.workspace||npmPrefix&&lstatSync(resolve(dir,'node_modules'),{throwIfNoEntry:false}))return unavailable();
 }
}

function projectCheck(scope:ReadScope,cwd:string,program:string,args:Token[],packageFiles?:PackageFileWrites,
 earlierPackageWrite=packageFiles?.changed,allowFixers=true,remote=false){
 const [operation,...operands]=args;
 const node=isNode(program);
 const npm=isNpm(program);
 const npx=isNpxVitest(program,operation?.value);
 const vitest=npx||isVitestRun(program,operation?.value);
 const eslint=node&&operation?.value==='node_modules/eslint/bin/eslint.js';
 const prettier=/^(?:\.\/)?node_modules\/\.bin\/prettier(?:\.cmd)?$/i.test(program)&&operation?.value==='--write';
 if(remote&&vitest||!allowFixers&&(eslint||prettier))return;
 // On Windows the package and formatter shims pass through cmd.exe.
 if((npm||vitest||prettier)&&args.some((arg,index)=>unsafeShimArgument.test(arg.value)&&!safeShimPattern(args,index,npm)))
  return unexpected('literal arguments for a Windows command shim');
 if(eslint||prettier){
  const tool=scope.target(cwd,eslint?operation.value:program,'git-path');
  if(!lstatSync(tool,{throwIfNoEntry:false})?.isFile())return unexpected('a local check installed in the assigned worktree');
  if(!operands.length)return unexpected('explicit worktree paths for the local check');
  checkPaths(scope,cwd,operands,'git-path');
  if(operands.some(token=>!lstatSync(resolve(cwd,token.value),{throwIfNoEntry:false})?.isFile()))
   return unexpected('individual worktree files for the local check');
  if(packageFiles&&prettier&&operands.some(token=>
   isPackageFile(token.value)||isPackageFile(scope.target(cwd,token.value,'git-path'))))packageFiles.changed=true;
  return 'write' as const;
 }
 const script=npm?npmCheckScript(args.map(arg=>arg.value)):undefined;
 if(!(node&&operation?.value==='--test'||script&&(script==='test'||!remote)||vitest))return;
 const {dir,manifest:project}=remote&&node?{dir:cwd,manifest:undefined}:testPackage(scope,cwd,npm||npx);
 if(npm){
  if(earlierPackageWrite){
   const error=new EarlierPackageWriteError();
   if(!packageFiles?.onDenial)throw error;
   packageFiles.onDenial(error);
  }
  const body=script&&project?.scripts?.[script];
  if(typeof body!=='string'||!body.trim())return unexpected('a local npm '+script+' script');
  if(operation?.value!=='test')operands.shift();
  if(operands[0]?.value==='--')operands.shift();
  else if(operands.some(arg=>arg.value.startsWith('-')))return unexpected('script flags after the npm -- separator');
 }
 if(vitest){
  const unavailable=()=>unexpected('Vitest installed in the assigned worktree');
  const manifest=scope.target(dir,'node_modules/vitest/package.json','git-path');
  // Off Windows npm installs no command shim; only an explicit .cmd path names one.
  const windows=process.platform==='win32';
  const shim=scope.target(dir,'node_modules/.bin/vitest'+(windows||program.endsWith('.cmd')?'.cmd':''),'git-path');
  if(npx){
   const bin=scope.target(dir,'node_modules/.bin/vitest','git-path');
   if(!lstatSync(bin,{throwIfNoEntry:false})?.isFile()||
    typeof project?.bin==='string'&&typeof project.name==='string'&&project.name.split('/').pop()==='vitest'||
    project?.bin&&typeof project.bin==='object'&&Object.hasOwn(project.bin,'vitest'))return unavailable();
   if(operands[0]?.value==='run')operands.shift();
  }else{
   const bareVitest=isBareVitest(program);
   const launch=!bareVitest?resolve(cwd,program):windows?windowsShellTool(cwd,process.env.PATH??'',program):
    program==='vitest'&&process.env.PATH?posixShellTool(cwd,process.env.PATH,program):undefined;
   if(!launch||!samePath(scope.target(cwd,launch,'git-path'),shim))return unavailable();
   if(windows&&bareVitest&&program.toLowerCase()==='vitest'){
    const shellShims=[
     windowsShellTool(cwd,process.env.PATH??'','vitest.ps1'),
     [...pathDirectories(process.env.PATH)].map(path=>resolve(cwd,path,'vitest'))
      .find(path=>lstatSync(path,{throwIfNoEntry:false})),
    ];
    if(shellShims.some(path=>path&&!samePath(scope.target(cwd,path,'git-path'),resolve(dirname(shim),basename(path)))))
     return unavailable();
   }
  }
  const stat=lstatSync(manifest,{throwIfNoEntry:false});
  if(!stat?.isFile()||stat.size>1024*1024||!lstatSync(shim,{throwIfNoEntry:false})?.isFile())return unavailable();
  let packageInfo:{name?:unknown;bin?:string|{vitest?:unknown}};
  try{packageInfo=JSON.parse(readFileSync(manifest,'utf8'));}catch{return unavailable();}
  const bin=typeof packageInfo?.bin==='string'?packageInfo.bin:packageInfo?.bin?.vitest;
  if(packageInfo?.name!=='vitest'||typeof bin!=='string'||!bin||isAbsolute(bin))return unavailable();
  const executable=scope.target(cwd,resolve(dirname(manifest),bin),'git-path');
  if(!insidePath(dirname(manifest),executable)||!lstatSync(executable,{throwIfNoEntry:false})?.isFile())return unavailable();
 }
 for(let index=0;index<operands.length;index++){
  const token=operands[index]!,value=token.value;
  if(value==='--test-name-pattern'||!node&&(value==='-t'||value==='--testNamePattern')){
   if(!operands[++index]?.value||operands[index]!.value.startsWith('-'))return unexpected('a literal test name pattern');
   continue;
  }
  if(/^--test-name-pattern=.+$/.test(value)||!node&&/^--testNamePattern=.+$/.test(value))continue;
  // A script flag without a value, such as --dry-run; any value follows as a worktree path.
  if(npm&&!token.quoted&&/^--?[a-z][a-z0-9-]*$/i.test(value))continue;
  checkPaths(scope,npm?dir:cwd,[token],'git-path');
 }
 return 'check' as const;
}

type ProjectChecks='remote'|{
 allowFixers:boolean;
 allowExecution:boolean;
 configured:ConfiguredChecks;
 isWrite:(command:string)=>boolean;
};

/** Name the route that does work, so a denied file operation is not mistaken for a missing capability. */
function fileRoute(fileWrites:boolean){
 return fileWrites?'. To change files use your file edit tool; to delete a worktree file run rm <file> (plain file, no glob or -r)'
  :'. Use your file read and search tools to read files';
}

function checkShellSegment(scope:ReadScope,cwd:string,{tokens,piped}:Segment,powershell:boolean,canWrite:boolean,git?:GitReadBinding,
 projectChecks?:ProjectChecks,packageFiles?:PackageFileWrites,rewrite?:RewriteSearch,fileWrites=false){
  const command=tokens[0]!,args=tokens.slice(1),name=command.value;
  const cmdlet=/^(?:get-content|get-childitem|get-item|test-path|select-string)$/i.test(name);
  if(command.quoted||!powershell&&!cmdlet&&args.some(token=>!token.quoted&&token.value.includes('\\')))
   return unexpected('an allow-listed command and unambiguous quoting for Windows paths');
  if(Object.hasOwn(readers,name))return fileReader(scope,cwd,name,args,piped,rewrite);
  if(piped){
   if(/^out-null$/i.test(name)&&!args.length)return;
   if(/^select-object$/i.test(name)&&args.length&&args.length%2===0&&
    args.every((token,index)=>index%2===0?!token.quoted&&/^-(?:skip|first|last)$/i.test(token.value):numeric.test(token.value)))return;
   return unexpected('a known pipeline reader');
  }
  if(name==='find'&&rewrite)return findReader(scope,cwd,args,rewrite);
  if(cmdlet)return powershellRead(scope,cwd,name.toLowerCase(),args);
  if(fileWrites&&/^(?:move-item|copy-item)$/i.test(name))return powershellCopyOrMove(scope,cwd,name.toLowerCase(),args,packageFiles);
  if(fileWrites&&(name==='rm'||(powershell||process.platform==='win32')&&/^(?:remove-item|ri|del|erase)$/i.test(name)))
   return worktreeRemove(scope,cwd,name==='rm'?'rm':'remove-item',args,powershell,packageFiles);
  if(/^git(?:\.exe)?$/i.test(name))return gitCommand(scope,cwd,args,canWrite,git,packageFiles,fileWrites,powershell);
 if(projectChecks){
  const check=projectCheck(scope,cwd,name,args,packageFiles,undefined,
   projectChecks!=='remote'&&projectChecks.allowFixers,projectChecks==='remote');
  if(check)return check;
 }
  if(name==='cd'&&args.length===1){
   if(scope.target(cwd,args[0]!.value,'workdir')!==scope.target(cwd,'.','workdir')||resolve(cwd,args[0]!.value)!==cwd)
    throw new ReadScopeError(args[0]!.value,'would change the shell working directory. Supply a path to the read command');
   return;
  }
  if(!args.length&&/^(?:get-location|pwd|whoami(?:\.exe)?|date|get-date)$/i.test(name)||
   isNode(name)&&args.length===1&&!args[0]!.quoted&&/^(?:--version|-v)$/.test(args[0]!.value)||
   name==='echo'&&args.every(token=>!token.comma&&(token.quoted||!/[~*?[\]]/.test(token.value))))return;
  return unexpected('an allow-listed read command. '+JSON.stringify(name)+' has no proven file targets'+fileRoute(fileWrites));
}

/** Reuse the same reader and Git validation for statically parsed PowerShell operands. */
export function checkPowerShellCommand(scope:ReadScope,cwd:string,tokens:ShellToken[],git?:GitReadBinding,
 packageFiles?:PackageFileWrites,earlierPackageWrite?:boolean){
 const [program,...args]=tokens;
 if(program){
  const check=projectCheck(scope,cwd,program.value,args,packageFiles,earlierPackageWrite);
  if(check)return check;
 }
 return checkShellSegment(scope,cwd,{tokens,piped:false,start:0,end:0},true,true,git,undefined,packageFiles);
}

export function checkShellRead(scope:ReadScope,cwd:string,script:string,powershell:boolean,canWrite:boolean,git?:GitReadBinding,
 observe?:{isWrite:(command:string)=>boolean;onDenial:(error:ReadScopeError)=>void},projectChecks?:ProjectChecks,
 searchRewrites?:{start:number;end:number;command:string}[]):'read'|'write'|'push'{
 const segments=tokenize(script,canWrite);
 const localChecks=projectChecks==='remote'?undefined:projectChecks;
 if(git?.allowRunBranchPush&&canWrite&&segments.length===1){
  const [command,operation,remote,refspec,...extra]=segments[0]!.tokens;
  if(command?.value==='git'&&!command.quoted&&operation?.value==='push'&&remote?.value==='origin'&&!extra.length)
   return checkRunBranchPush(scope,cwd,git.branch,refspec?.value);
 }
 if(localChecks?.allowExecution&&localChecks.configured.length&&segments.length===1&&
  scope.target(cwd,'.','workdir')===scope.workspace){
  const [program,...args]=segments[0]!.tokens;
  const executable=program!.value;
  if(!program!.quoted&&(!isNpm(executable)||args.every(arg=>!unsafeShimArgument.test(arg.value)))&&
   args.every(arg=>!arg.comma)&&configuredCheckMatches(localChecks.configured,executable,args.map(arg=>arg.value))&&
   enforcedShellScope(script,localChecks.isWrite,localChecks.configured)!=='write')
   return 'read';
 }
 const packageFiles=projectChecks?{changed:false,onDenial:observe?.onDenial}:undefined;
 // Developer file writes through the shell (redirections, Move-Item, Copy-Item, git diff --output) stay inside the worktree.
 const fileWrites=canWrite&&!!localChecks?.allowFixers;
 let write=false,fileWrite=false;
 // A later command in the chain may read a worktree file that an earlier redirection creates.
 const created=new Set<string>();
 const chainScope:ReadScope=Object.create(scope);
 chainScope.target=(base,path,kind,ignoreGitMetadata)=>{
  if(kind!=='workdir'&&kind!=='tree'&&created.has(resolve(base,path))&&!lstatSync(resolve(base,path),{throwIfNoEntry:false}))
   return scope.target(base,path,'git-path');
  return scope.target(base,path,kind,ignoreGitMetadata);
 };
 for(const [index,segment] of segments.entries()){
  const feedsPipeline=segments[index+1]?.piped===true;
  const [program,...args]=segment.tokens;
  try{
   const values=args.map(arg=>arg.value);
   if(localChecks&&!localChecks.allowExecution&&(configuredCheckMatches(localChecks.configured,program!.value,values)||
    isNpm(program!.value)&&npmCheckScript(values)||isNode(program!.value)&&values[0]==='--test'||
    isNpxVitest(program!.value,values[0])||isVitestRun(program!.value,values[0])))
    throw new ProjectCheckExecutionError();
   const rewrite:RewriteSearch|undefined=searchRewrites&&(transform=>{
    const original=script.slice(segment.start,segment.end);
    const start=segment.start+original.length-original.trimStart().length;
    const end=segment.start+original.trimEnd().length;
    searchRewrites.push({start,end,command:transform(script.slice(start,end))});
   });
   const checks=feedsPipeline&&projectChecks==='remote'||localChecks&&!localChecks.allowExecution?undefined:projectChecks;
   const redirects=(segment.redirects??[]).flatMap(({target})=>target&&!isNullTarget(cwd,target)?[target]:[]);
   if(redirects.length&&(!fileWrites||feedsPipeline))return unexpected('output redirection only to a null device');
   const outcome=checkShellSegment(chainScope,cwd,segment,powershell,canWrite,git,checks,packageFiles,rewrite,fileWrites);
   for(const target of redirects){
    worktreeWrite(scope,cwd,target,powershell,packageFiles);
    created.add(resolve(cwd,target.value));
   }
   if(redirects.length)fileWrite=true;
   if(outcome!=='write')continue;
  }catch(error){
   const command=script.slice(segment.start,segment.end);
   const changesDirectory=/^(?:cd|chdir|set-location|pushd|push-location|popd|pop-location)\b/i.test(command.trim());
   if(!observe||!(error instanceof ReadScopeError)||enforcedShellScope(command,observe.isWrite,localChecks?.configured)||
    changesDirectory&&enforcedShellScope(script,observe.isWrite,localChecks?.configured))throw error;
   const renames=/^(?:rename-item|rename|ren|rni)$/i.test(program!.value);
   const gitMovesOrRemoves=/^git(?:\.exe)?$/i.test(program!.value)&&/^(?:mv|rm)$/.test(args[0]?.value??'');
   if(packageFiles&&(renames||gitMovesOrRemoves)&&args.some(arg=>isPackageFile(arg.value)))
    packageFiles.changed=true;
   observe.onDenial(error);
   continue;
  }
  if(observe&&feedsPipeline)return unexpected('Git writes outside shell pipelines');
  write=true;
 }
 if(!observe&&write&&segments.some(segment=>segment.piped))return unexpected('Git writes outside shell pipelines');
 return write||fileWrite?'write':'read';
}

/** Preserve explicit write refusals and npm execution refusals in observe mode. */
export function enforcedShellScope(script:string,isWrite:(command:string)=>boolean,configured:ConfiguredChecks=[]):'write'|'execute'|undefined{
 // Stream merges and redirections to a null device write no file (on Windows only $null: see isNullTarget).
 const streams=script.replace(process.platform==='win32'?
  /'[^']*'|"[^"]*"|(?:[1-6]|\*)?>&[1-6](?=\s|$|[;|])|(?:[1-6*&])?>>?[ \t]*\$null(?=\s|$|[;|&])/gi:
  /'[^']*'|"[^"]*"|(?:[1-6]|\*)?>&[1-6](?=\s|$|[;|])|(?:[1-6*&])?>>?[ \t]*(?:\$null|\/dev\/null)(?=\s|$|[;|&])/gi,
  token=>token.startsWith("'")||token.startsWith('"')?token:'');
 const commands=streams.match(/(?:'[^']*'|"[^"]*"|[^'";|&\r\n])+/g)??[];
 let execution=false;
 const write=commands.some(command=>{
  const unquoted=command.replace(/'[^']*'|"[^"]*"/g,'');
  if(/>/.test(unquoted)||/\[\s*(?:System\.)?IO\.[\w.]+\s*\]\s*::\s*(?:Write|Append|Create|Delete|Move|Copy|Replace|Set)/i.test(unquoted))return true;
  const [program,...args]=[...command.matchAll(shellToken)].map(([word])=>word.replace(/^(['"])(.*)\1$/,'$2'));
  if(!program)return false;
  const name=basename(program).toLowerCase().replace(/\.(?:exe|cmd|bat)$/,'');
  if(name==='node'&&args.includes('--test')&&args.some((arg,index)=>{
   const [option,destination=args[index+1]]=arg.replaceAll('_','-').split(/=(.*)/s,2);
   return option==='--test-rerun-failures'||option==='--test-reporter-destination'&&
    destination!==undefined&&!['stdout','stderr'].includes(destination);
  }))return true;
  if(name==='node'&&args[0]==='--test')return false;
  if(['npm','pnpm','yarn'].includes(name)){
   const runsScript=/^(?:run|run-script|build|test|start|stop|restart|exec|dlx)$/.test(args[0]??'');
   if((name==='npm'||runsScript)&&configuredCheckMatches(configured,program,args)||name==='npm'&&npmCheckScript(args)){
    execution=true;
    return false;
   }
   if(runsScript)return true;
  }
  if(name!=='git')return isWrite(command)||isWrite(name);
  // Keep the write policy even when Git is invoked with a repository or config override.
  let index=0;
  while(args[index]?.startsWith('-'))index+=/^(?:-C|-c|--git-dir|--work-tree|--namespace|--config-env)$/.test(args[index]!)?2:1;
  const normalized=args.slice(index),[operation,subcommand]=normalized;
  if(normalized.slice(1).some(arg=>/^--out(?:p(?:u(?:t)?)?)?(?:=|$)/.test(arg)))return true;
  if(operation==='stash')return !['list','show'].includes(subcommand??'');
  if(operation==='hook')return subcommand!=='list';
  if(operation==='worktree')return subcommand!=='list';
  if(operation==='config'){
   const operands=normalized.slice(1),action=operands.find(arg=>!arg.startsWith('-'));
   return action!=='get'&&action!=='list'&&!operands.some(arg=>/^(?:-l|--list|--get(?:-\w+)*)$/.test(arg));
  }
  if(operation==='tag'&&(!subcommand||normalized.some(arg=>/^(?:-l|--list|--contains|--no-contains|--points-at|--merged|--no-merged)(?:=|$)/.test(arg))))
   return false;
  return isWrite('git '+normalized.map(arg=>JSON.stringify(arg)).join(' '));
 });
 return write?'write':execution?'execute':undefined;
}
