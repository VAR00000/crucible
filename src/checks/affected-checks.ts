import {execFileSync} from 'node:child_process';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {fileURLToPath} from 'node:url';

export const affectedCheckCli=fileURLToPath(new URL(import.meta.url.endsWith('.ts')
  ?'../affected-check-cli.ts':'../affected-check-cli.js',import.meta.url));

export interface AffectedCommand {
  paths: string[];
  executable: string;
  args: string[];
}

export interface FallbackCommand {
  executable: string;
  args: string[];
}

interface AffectedCheck {
  components: AffectedCommand[];
  sharedPaths: string[];
  /** Runs for changed paths no component owns; without it, every component runs. */
  default?: FallbackCommand[];
}

export function parseAffectedCheck(value:unknown):AffectedCheck {
  if(!value||typeof value!=='object')throw Error('Invalid affected check configuration');
  const {components,sharedPaths=[],default:fallback}=value as Partial<AffectedCheck>;
  if(!validPaths(sharedPaths)||!Array.isArray(components)||!components.length||
    components.some(rule=>!rule||!validPaths(rule.paths)||!rule.paths.length||!validCommand(rule)))
    throw Error('An affected check requires components with repository-relative paths, an executable and string args');
  if(fallback!==undefined&&(!Array.isArray(fallback)||!fallback.length||fallback.some(command=>!validCommand(command))))
    throw Error('An affected check default must be a non-empty list of commands with an executable and string args');
  return {components:components.map(({paths,executable,args})=>({paths,executable,args})),sharedPaths,
    ...(fallback?{default:fallback.map(({executable,args})=>({executable,args}))}:{})};
}

function validCommand(command:unknown):command is FallbackCommand{
  const {executable,args}=(command??{}) as Partial<FallbackCommand>;
  return typeof executable==='string'&&!!executable.trim()&&Array.isArray(args)&&args.every(arg=>typeof arg==='string');
}

function validPaths(paths:unknown):paths is string[]{
  return Array.isArray(paths)&&paths.every(validRepositoryPath);
}

export const repositoryGit=(cwd:string,executable='git')=>(args:string[],input?:string)=>repositoryBytes(cwd,executable)(args,input).toString('utf8');
/** The same output as bytes, for objects whose size counts bytes and that may not be UTF-8. */
export const repositoryBytes=(cwd:string,executable='git')=>(args:string[],input?:string)=>execFileSync(executable,['--no-replace-objects',...args],
  {cwd,input,env:projectGitEnvironment(),windowsHide:true,timeout:5000,stdio:['pipe','pipe','ignore'],maxBuffer:256*1024*1024});

/** The object type of each repository path at a commit: `tree`, `blob`, or undefined when the path does not exist there. */
export function pathTypesAt(cwd:string,commit:string,paths:readonly string[]):Map<string,string|undefined>{
  if(!/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(commit))throw Error('A valid commit is required.');
  const unique=[...new Set(paths)],types=new Map<string,string|undefined>();
  if(!unique.length)return types;
  const lines=repositoryGit(cwd)(['cat-file','--batch-check=%(objecttype)'],unique.map(path=>`${commit}:${path}`).join('\n')+'\n').trim().split(/\r?\n/);
  unique.forEach((path,index)=>types.set(path,/^(tree|blob)$/.test(lines[index]??'')?lines[index]:undefined));
  return types;
}

/** A file's text at a commit, or undefined when it does not exist there. */
export function fileAt(cwd:string,commit:string,path:string):string|undefined{
  try{return repositoryGit(cwd)(['show',`${commit}:${path}`]);}catch{return;}
}

export function readAffectedPaths(cwd:string,base?:string,candidate?:string):string[]{
  const revision=/^(?:[a-f\d]{40}|[a-f\d]{64})$/;
  if(!base||!candidate||!revision.test(base)||!revision.test(candidate))
    throw Error('A valid check base and candidate are required.');
  const git=repositoryGit(cwd);
  const types=git(['cat-file','--batch-check=%(objecttype)'],`${base}\n${candidate}\n`).trim().split(/\r?\n/);
  if(types.length!==2||types.some(type=>type!=='commit'))throw Error('The check base and candidate must be Git commits.');
  // Treat a rename as a deletion and an addition, retaining both owners.
  return git(['diff','--no-ext-diff','--no-renames','--ignore-submodules=none','--name-only','-z',base,candidate,'--'])
    .split('\0').filter(Boolean);
}

/** The affected-check path rule, shared with invariant scopes: a pattern ending in `/` is a directory, any other names one file. */
export function pathMatches(path:string,pattern:string):boolean{
  return pattern.endsWith('/')?path.startsWith(pattern):path===pattern;
}

/** Whether a scope or component path is repository-relative: forward slashes, no drive, no empty, `.` or `..` parts. */
export function validRepositoryPath(path:unknown):path is string{
  return typeof path==='string'&&!/[\\:\0]/.test(path)&&path.replace(/\/$/,'').split('/').every(part=>part&&part!=='.'&&part!=='..');
}

export function selectAffected<T extends {paths:readonly string[]}>(changed:readonly string[],rules:readonly T[],
  sharedPaths:readonly string[]=[]):{selected:T[];unmapped:string[]}{
  const includes=(path:string,patterns:readonly string[])=>patterns.some(pattern=>pathMatches(path,pattern));
  const selected=new Set<T>(),unmapped:string[]=[];
  for(const path of changed){
    const owners=includes(path,sharedPaths)?rules:rules.filter(rule=>includes(path,rule.paths));
    if(!owners.length)unmapped.push(path);
    for(const owner of owners)selected.add(owner);
  }
  return {selected:rules.filter(rule=>selected.has(rule)),unmapped};
}

export function planAffectedCheck(cwd:string,configuration:string,base?:string,candidate?:string){
  const {components,sharedPaths,default:fallback}=parseAffectedCheck(JSON.parse(configuration));
  const {selected,unmapped}=selectAffected(readAffectedPaths(cwd,base,candidate),components,sharedPaths);
  if(!unmapped.length)return {commands:selected,unmapped};
  if(fallback)return {commands:[...selected,...fallback],unmapped,fallbackReason:'running the configured default'};
  return {commands:components,unmapped,fallbackReason:'running every component because no default is configured'};
}
