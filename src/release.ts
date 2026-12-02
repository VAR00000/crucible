import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,realpathSync,renameSync,rmdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {distributionRoot} from './installation-profile.ts';
import {factoryHome} from './state-home.ts';
import {activationInProgress} from './worker-ownership.ts';

export interface Release {
  id:string;
  version?:string;
  commit:string;
  activatedAt:string;
  previous:string|null;
  changes:string[];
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
      return execFileSync('git',['rev-parse','--verify','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true,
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
  return 'Crucible'+(version?' '+version:'')+(details.length?' ('+details.join(', ')+')':'');
}

export const releaseFile=(state:string)=>join(state,'releases.json');
const recoveredFile=(state:string)=>join(state,'releases.recovered.json');
export const releaseLock=(state:string)=>join(state,'release.lock');
const historyFile=(state:string)=>existsSync(recoveredFile(state))?recoveredFile(state):releaseFile(state);

function readHistory(file:string):Release[]{
  const history:unknown=JSON.parse(readFileSync(file,'utf8'));
  if(!Array.isArray(history)||!history.every(entry=>entry&&typeof entry.id==='string'&&typeof entry.commit==='string'
    &&(entry.version===undefined||typeof entry.version==='string')
    &&typeof entry.activatedAt==='string'&&(entry.previous===null||typeof entry.previous==='string')
    &&Array.isArray(entry.changes)&&entry.changes.every((change:unknown)=>typeof change==='string')))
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
export function recordRelease(state:string,{version,commit,now,changes,once=false,print=console.warn}:{
  version?:string; commit:string; now:()=>Date; changes:(prior?:Release)=>string[]; once?:boolean; print?:(line:string)=>void;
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
    let release:Release;
    if(once&&prior?.commit===commit){
      if(!version||prior.version)return prior;
      release={...prior,version};
      history[history.length-1]=release;
    }else{
      const activatedAt=now().toISOString(),day=activatedAt.slice(0,10).replaceAll('-','.');
      const used=new Set(history.map(entry=>entry.id));
      let id=day;
      for(let number=2;used.has(id);number++)id=day+'.'+number;
      release={id,version,commit,activatedAt,previous:prior?.id??null,changes:changes(prior)};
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
  const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,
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
    if(activationInProgress(root)||existsSync(releaseLock(home)))return false;
    if(git('branch','--show-current')!=='main')return true;
    commit=git('rev-parse','HEAD');
  }catch{return true;}
  const release=recordInstalledRelease(home,{version:readPackageVersion(root),commit,print,now:()=>{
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
