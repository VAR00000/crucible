import {spawnSync} from 'node:child_process';
import {existsSync,lstatSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {dirname,isAbsolute,join,parse,resolve,sep} from 'node:path';
import {distributionRoot,readInstallation} from './installation-profile.ts';
import {canonicalPath,samePath} from './path-identity.ts';
import {projectGitEnvironment} from './project-git-environment.ts';
import {factoryHome,stateOverride} from './state-home.ts';
import {installedGit} from './windows-long-paths.ts';

// The former wording stays for one release: activating from a Herdr Factory release runs its smoke test, which expects it.
const refusal='Crucible does not develop itself; point it at another repository (formerly: Herdr Factory does not develop itself).';
/** Package names of Factory clones, current and before the rename. */
const factoryNames=new Set(['crucible','herdr-factory']);

interface Location {root:string;common:string;gitDir:string;dotGit:string;metadata:string[]}
const gitChildren=['worktrees','objects','refs','info','hooks'];

function absolutePath(path:string):boolean{
  return isAbsolute(path)&&(process.platform!=='win32'||parse(path.replaceAll('/',sep)).root!==sep);
}

function resolvedDirectory(path:string):string{
  if(!absolutePath(path)||!statSync(path).isDirectory())throw Error('Expected an absolute directory');
  const real=realpathSync.native(path);
  return process.platform==='win32'?real.toLowerCase():real;
}

function gitMetadataRoot(path:string):string|undefined{
  for(let directory=canonicalPath(path);;directory=dirname(directory)){
    if(lstatSync(join(directory,'.git'),{throwIfNoEntry:false}))return directory;
    if(dirname(directory)===directory)return;
  }
}

function discoverGit(path:string,project:string,...args:string[]){
  return spawnSync(installedGit(path,project),['rev-parse',...args],
    {cwd:path,env:projectGitEnvironment(process.env,{LC_ALL:'C'}),encoding:'utf8',windowsHide:true,timeout:15000,
      stdio:['ignore','pipe','pipe']});
}

function location(path:string):Location;
function location(path:string,project:string,allowUninitialized:boolean):Location|undefined;
function location(path:string,project=path,allowUninitialized=false):Location|undefined{
  try{
    if(allowUninitialized&&!lstatSync(path,{throwIfNoEntry:false})&&!gitMetadataRoot(path))return;
    const result=discoverGit(path,project,'--show-toplevel','--git-common-dir','--git-dir');
    if(result.error)throw result.error;
    if(allowUninitialized&&result.status===128&&!result.stdout&&
      result.stderr.trim()==='fatal: not a git repository (or any of the parent directories): .git'&&!gitMetadataRoot(path))return;
    if(result.status!==0||result.stderr)throw Error(result.stderr.trim()||`Git exited with status ${result.status}`);
    const parts=result.stdout.replace(/\r?\n$/,'').split(/\r?\n/);
    if(parts.length!==3)throw Error('Ambiguous Git directory discovery');
    const root=parts[0]!,common=resolve(path,parts[1]!),gitDir=resolve(path,parts[2]!);
    return {root:resolvedDirectory(root),common:resolvedDirectory(common),gitDir:resolvedDirectory(gitDir),dotGit:join(root,'.git'),
      metadata:[...new Set([common,gitDir])]};
  }catch(error){
    throw Error(`Cannot resolve Git directories for ${path}: ${(error as Error).message}`,{cause:error});
  }
}

function packageName(root:string):string|undefined{
  try{const name=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).name;return typeof name==='string'?name:undefined;}
  catch{return undefined;}
}

const pathsOf=(location:Location)=>[location.root,location.gitDir,location.common];
const contains=(root:string,path:string)=>path===root||path.startsWith(root.endsWith(sep)?root:root+sep);
const overlaps=(a:string,b:string)=>contains(a,b)||contains(b,a);

function installationCheckout(factoryRoot:string,repo=factoryRoot){
  const root=resolvedDirectory(factoryRoot),git=location(factoryRoot,repo,true);
  return {git,paths:git?[root,...pathsOf(git)]:[root]};
}

function sharesInstallationGit(root:string,factoryRoot:string):boolean{
  try{
    if(!lstatSync(join(root,'.git'),{throwIfNoEntry:false})?.isFile())return false;
    const result=discoverGit(root,factoryRoot,'--path-format=absolute','--git-common-dir');
    return result.status===0&&resolvedDirectory(result.stdout.trim())===installationCheckout(factoryRoot,root).git?.common;
  }catch{return false;}
}

function installationPaths(factoryRoot:string,localAppData:string,effectiveState=process.env.HERDR_TEMPORAL_FACTORY_STATE){
  const profile=readInstallation(factoryRoot);
  const state=profile?.state??factoryHome(localAppData);
  const config=join(state,'config.json');
  const states=[state,process.env.CRUCIBLE_DEFAULT_STATE,stateOverride(),effectiveState];
  return {config:!profile||samePath(profile.config,config)?config:undefined,
    states:states.filter((path):path is string=>!!path).map(canonicalPath)};
}

function protectedLocation(paths:string[],own:string[],states:string[]):'checkout'|'state'|undefined{
  if(paths.some(path=>own.some(root=>overlaps(root,path))))return 'checkout';
  if(paths.some(path=>states.some(root=>overlaps(root,path))))return 'state';
}

function gitMetadataDirectories(checkout:Location):Set<string>{
  const directories=new Set(checkout.metadata);
  // Git can resolve a junction while reading its pointer files. Check the original spelling too.
  if(lstatSync(checkout.dotGit,{throwIfNoEntry:false})?.isFile()){
    const pointer=readFileSync(checkout.dotGit,'utf8').replace(/[\r\n]+$/,'');
    if(!pointer.startsWith('gitdir: '))throw Error('selfTarget has an invalid Git directory pointer.');
    directories.add(resolve(dirname(checkout.dotGit),pointer.slice('gitdir: '.length)));
  }
  for(const directory of [...directories]){
    const file=join(directory,'commondir');
    if(lstatSync(file,{throwIfNoEntry:false})){
      const pointer=readFileSync(file,'utf8').replace(/[\r\n]+$/,'');
      directories.add(resolve(directory,pointer));
    }
  }
  return directories;
}

function configuredTargetRoot(value:string):string{
  try{return realpathSync.native(resolve(value));}
  catch(error){
    const code=(error as NodeJS.ErrnoException).code;
    if(code==='ENOENT'||code==='ENOTDIR')throw Error('the configured Crucible checkout for this project is missing');
    throw error;
  }
}

function configuredTarget(value:unknown,own:string[],states:string[]){
  if(typeof value!=='string'||value.includes('\0')||!absolutePath(value))
    throw Error('selfTarget must be one absolute path.');
  // The clone root may be an alias. Check its Git metadata from the real root.
  const checkout=location(configuredTargetRoot(value));
  const overlap=protectedLocation([canonicalPath(value),...pathsOf(checkout)],own,states);
  if(overlap==='checkout')
    throw Error('selfTarget cannot name the running installation checkout or any of its worktrees.');
  if(overlap==='state')throw Error('selfTarget cannot overlap the installation state directory.');
  const directories=[...gitMetadataDirectories(checkout)];
  for(const path of [checkout.dotGit,...directories,...directories.flatMap(directory=>gitChildren.map(name=>join(directory,name)))]){
    const entry=lstatSync(path,{throwIfNoEntry:false});
    if(entry&&(entry.isSymbolicLink()||realpathSync.native(path)!==resolve(path)))
      throw Error(`selfTarget Git metadata cannot be a reparse point: ${path}`);
  }
  for(const directory of directories){
    const alternates=join(directory,'objects','info','alternates');
    if(lstatSync(alternates,{throwIfNoEntry:false}))throw Error(`selfTarget cannot use Git object alternates: ${alternates}`);
  }
  if(checkout.gitDir!==checkout.common)throw Error('selfTarget must name the clone itself.');
  return value;
}

function readSelfTargetConfig(file:string|undefined):{version?:unknown;selfTarget?:unknown}|undefined{
  if(file===undefined)return;
  try{
    if(lstatSync(file).isFile())return JSON.parse(readFileSync(file,'utf8'));
  }
  catch{return; /* Keep the default refusal when the file cannot grant an exception. */}
}

function readSelfTarget({config:file,states}:ReturnType<typeof installationPaths>,own:()=>string[]){
  const value=readSelfTargetConfig(file);
  if(value?.selfTarget===undefined)return;
  if(value.version!==1)throw Error(`Invalid configuration ${file}: version must be 1 to set selfTarget.`);
  return configuredTarget(value.selfTarget,own(),states);
}

export function installationSelfTarget(localAppData:string,state?:string):string|undefined{
  return readSelfTarget(installationPaths(distributionRoot,localAppData,state),()=>installationCheckout(distributionRoot).paths);
}

function sameDirectory(a:string,b:string):boolean{
  try{
    // On a case-sensitive Windows directory two distinct names can have the same case-folded path.
    const first=statSync(a,{bigint:true}),second=statSync(b,{bigint:true});
    return first.isDirectory()&&second.isDirectory()&&first.dev===second.dev&&first.ino===second.ino;
  }catch{return false;}
}

/** Refuse the running installation and other Factory clones except the globally configured clone. */
export function assertNotFactoryRepository(repo:string,factoryRoot=distributionRoot,allowUninitialized=false,state?:string,
  allowConfiguredTarget=true):void{
  const path=canonicalPath(repo),running=canonicalPath(factoryRoot);
  const name=packageName(running);
  const names=name===undefined?undefined:factoryNames.has(name)?factoryNames:new Set([name]);
  const isFactory=(root:string)=>names?.has(packageName(root)??'')&&existsSync(join(root,'src','cli.ts'));
  let target:Location|undefined;
  try{target=location(repo,repo,allowUninitialized);}
  catch(error){
    let root=path;
    try{root=gitMetadataRoot(path)??path;}catch{/* Keep the supplied path when Git metadata is inaccessible. */}
    if(root===running||sharesInstallationGit(root,factoryRoot))throw Error(refusal);
    if(isFactory(root))throw error;
    if(allowConfiguredTarget&&!existsSync(repo)){
      const {config}=installationPaths(factoryRoot,process.env.LOCALAPPDATA??'.',state);
      const configured=readSelfTargetConfig(config);
      const value=configured?.selfTarget;
      if(configured?.version===1&&typeof value==='string'&&absolutePath(value)&&samePath(value,repo))configuredTargetRoot(value);
    }
    return;
  }
  const root=target?.root??path;
  if(root===running)throw Error(refusal);

  // Keep the existing refusal for worktrees of the running checkout, even without the source markers.
  let own:ReturnType<typeof installationCheckout>;
  try{own=installationCheckout(factoryRoot,repo);}
  catch(error){if(isFactory(root))throw error;return;}
  if(own.git&&(root===own.git.root||target?.common===own.git.common))throw Error(refusal);

  const factory=isFactory(root);
  if(!factory&&(!target||target.gitDir===target.common))return;
  const installation=installationPaths(factoryRoot,process.env.LOCALAPPDATA??'.',state);
  if(!factory&&target){
    // A linked worktree may have removed the markers while still sharing the configured clone's Git directory.
    const value=readSelfTargetConfig(installation.config)?.selfTarget;
    if(typeof value!=='string'||!absolutePath(value)||!isFactory(canonicalPath(value)))return;
    let clone:Location;
    try{clone=location(value);}catch{return;}
    if(target.common!==clone.common)return;
  }
  const overlap=protectedLocation(target?[path,...pathsOf(target)]:[path],own.paths,installation.states);
  if(overlap==='checkout')throw Error(refusal);
  if(overlap==='state')throw Error(`Crucible refuses paths overlapping its installation state directory. ${refusal}`);
  const allowed=allowConfiguredTarget&&readSelfTarget(installation,()=>own.paths);
  if(allowed&&target&&path===root&&root===canonicalPath(allowed)&&sameDirectory(repo,allowed))return;
  throw Error(refusal);
}
