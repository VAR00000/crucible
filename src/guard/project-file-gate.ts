import {join,relative} from 'node:path';
import type {GitDelivery} from '../project/git.ts';
import {LEGACY_PROJECT_FILE,PROJECT_FILE,loadProject,missingChecks} from '../project/project.ts';
import {insidePath} from '../platform/path-identity.ts';

/** The registered project as the gate needs it: its repository and, when registered with an explicit path, its config file. */
export interface ProjectFileSource {repo:string;configFile?:string}
export interface ProjectFileAtCommit {name:string;text:string;/** Mode 120000: the blob is the link target, not a project file. */symlink?:true}

const discovered=[PROJECT_FILE,LEGACY_PROJECT_FILE,'.factory/project.json'];

/**
 * Which files start reads for this project: an explicit config file outside the repository is not the repository's to change (none);
 * one inside it replaces discovery (that path, relative); otherwise discovery (crucible.json, herdr-factory.json, .factory/project.json).
 */
export function projectFileNames(source:ProjectFileSource):string[]{
  if(!source.configFile)return discovered;
  if(!insidePath(source.repo,source.configFile))return [];
  return [relative(source.repo,source.configFile).replaceAll('\\','/')];
}

/**
 * The project file at a commit: the first of `names` that exists. Windows discovery uses the case-insensitive file system,
 * so a file added as Crucible.json (or under .Factory/) is the project file there too.
 */
export async function projectFileAt(git:GitDelivery,cwd:string,commit:string,platform:string=process.platform,names:readonly string[]=discovered):Promise<ProjectFileAtCommit|undefined>{
  const fold=(name:string)=>platform==='win32'?name.toLowerCase():name;
  const listings=new Map<string,Promise<{name:string;mode:string;type:string}[]>>();
  const list=(directory:string)=>{
    if(!listings.has(directory))listings.set(directory,git.commandRaw(cwd,'ls-tree','-z',commit,...(directory?[directory+'/']:[])).then(raw=>
      raw.split('\0').filter(Boolean).map(record=>{
        const tab=record.indexOf('\t'),[mode='',type='']=record.slice(0,tab).split(' ');
        return {name:record.slice(tab+1),mode,type};
      })));
    return listings.get(directory)!;
  };
  for(const wanted of names){
    let directory='',found:{name:string;mode:string;type:string}|undefined;
    const parts=wanted.split('/');
    for(const [index,part] of parts.entries()){
      found=(await list(directory)).find(item=>fold(item.name.slice(directory?directory.length+1:0))===fold(part)&&item.type===(index===parts.length-1?'blob':'tree'));
      if(!found)break;
      directory=found.name;
    }
    if(!found)continue;
    if(found.mode==='120000')return {name:found.name,text:'',symlink:true};
    return {name:found.name,text:await git.commandRaw(cwd,'show',`${commit}:${found.name}`)};
  }
}

function emptyChecks(file:string,text:string):boolean{
  try{const project=loadProject(file,text,undefined,{allowEmptyChecks:true});return !project.checks.length&&!project.bootstrap;}
  catch{return false;}
}

/**
 * A delivered project file that start would refuse leaves the project unable to start, so the Developer repairs it before review (#923).
 * Loads the file discovery picks at the candidate as start does (loadProject, as committedCheckPolicy with allowEmptyChecks), only when
 * that file or its identity differs from the base, then refuses what start refuses after loading: no checks and no bootstrap, unless the
 * base was already that way. A candidate that leaves no project file where the base had one is refused. A project registered with a config
 * file outside the repository is not gated; one registered at another path in the repository gates that file.
 */
export async function changedProjectFileError(git:GitDelivery,cwd:string,base:string,candidate:string,source:ProjectFileSource):Promise<string|undefined>{
  const names=projectFileNames(source);
  if(!names.length)return;
  const [before,after]=await Promise.all([projectFileAt(git,cwd,base,undefined,names),projectFileAt(git,cwd,candidate,undefined,names)]);
  if(!after){
    return before&&`${before.name} was removed: the project file is how Crucible starts work on this repository. Restore it, commit, and submit again.`;
  }
  // A symlink is not read from the commit; start reads whatever it resolves to in a checkout.
  if(after.symlink)return;
  if(before&&before.name===after.name&&before.text===after.text)return;
  let project;
  try{project=loadProject(join(cwd,after.name),after.text,undefined,{allowEmptyChecks:true});}
  catch(error){
    return `${after.name} no longer loads: ${(error as Error).message}. Fix it, commit, and submit again; a project whose file does not load refuses every start.`;
  }
  if(!project.checks.length&&!project.bootstrap&&!(before&&!before.symlink&&emptyChecks(join(cwd,before.name),before.text)))
    return `${after.name} declares no checks and no bootstrap: ${missingChecks} Start refuses a project without them. Declare its checks (or \`bootstrap\` for a repository whose checks are still empty), commit, and submit again.`;
}
