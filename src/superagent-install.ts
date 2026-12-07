import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {cpSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,join,relative,resolve} from 'node:path';
import {CLI_BACKENDS} from './backend-config.ts';
import {checkCredentialPath} from './dashboard-auth.ts';
import {canonicalPath} from './path-identity.ts';
import {containsSuperagentToken,hashSuperagentToken,superagentName,superagentRun,type SuperagentInstall,type SuperagentTool} from './superagent-queue.ts';
import {stateIdentity} from './state-home.ts';
import type {WatchKind} from './watch-events.ts';
import type {WatchQueue} from './watch-queue.ts';

const skillName='crucible-superagent',managed='.crucible-superagent-skill';
const skillRecord=managed+'.sha256';
const referencePrefix='.crucible-superagent-';
const skillReference=(name:string)=>name.startsWith(referencePrefix)&&superagentRun.test(name.slice(referencePrefix.length));

export function superagentSkillSource(root:string){
  const current=join(root,'skills','superagent',skillName),previous=join(root,'skills',skillName);
  return existsSync(join(current,'SKILL.md'))||!existsSync(join(previous,'SKILL.md'))?current:previous;
}

function outsideRepository(path:string){
  let directory=resolve(path);
  while(!existsSync(directory)&&dirname(directory)!==directory)directory=dirname(directory);
  for(directory=realpathSync.native(directory);;directory=dirname(directory)){
    if(lstatSync(join(directory,'.git'),{throwIfNoEntry:false}))throw Error('Use a superagent credential and skill location outside repositories.');
    if(dirname(directory)===directory)return;
  }
}

function tokenFile(state:string,credential:string,env:NodeJS.ProcessEnv){
  if(!superagentRun.test(credential))throw Error('Invalid stored superagent credential reference.');
  const base=env.LOCALAPPDATA??homedir();
  const identity=stateIdentity(state),key=process.platform==='win32'?identity.toLowerCase():identity;
  return join(base,'crucible-superagent-'+createHash('sha256').update(key).digest('hex').slice(0,24),credential+'.token');
}

export function readSuperagentToken(state:string,credential:string,hash:string,env:NodeJS.ProcessEnv){
  const file=tokenFile(state,credential,env);
  outsideRepository(file);
  checkCredentialPath(file);
  const token=readFileSync(file,'utf8').trim();
  if(hashSuperagentToken(token)!==hash)throw Error('The stored superagent credential does not match.');
  return token;
}

export function superagentSkillLocation(tool:SuperagentTool,env:NodeJS.ProcessEnv){
  const user=env.USERPROFILE??homedir();
  const root=tool==='claude'?env.CLAUDE_CONFIG_DIR??join(user,'.claude'):
    tool==='copilot'?env.COPILOT_HOME??join(user,'.copilot'):join(user,'.agents');
  return resolve(root,'skills',skillName);
}

function skillDigest(directory:string){
  if(!lstatSync(directory,{throwIfNoEntry:false})?.isDirectory())return;
  const hash=createHash('sha256');
  const files=readdirSync(directory,{recursive:true,withFileTypes:true}).filter(file=>
    !(file.parentPath===directory&&file.isFile()&&(file.name===managed||file.name===skillRecord||skillReference(file.name))));
  if(files.some(file=>!file.isFile()&&!file.isDirectory()))return;
  for(const entry of files.filter(file=>file.isFile()).map(file=>join(file.parentPath,file.name)).sort()){
    hash.update(JSON.stringify(relative(directory,entry).replaceAll('\\','/')));
    hash.update(createHash('sha256').update(readFileSync(entry)).digest());
  }
  return hash.digest('hex');
}

function recordedSkillDigest(skill:string){
  const path=join(skill,skillRecord),file=lstatSync(path,{throwIfNoEntry:false});
  if(!file?.isFile()||file.size!==65)return;
  const content=readFileSync(path,'utf8');
  if(/^[a-f\d]{64}\n$/.test(content))return content.slice(0,-1);
}

function bundledSkill(root:string){
  const source=superagentSkillSource(root);
  if(!lstatSync(join(source,'SKILL.md'),{throwIfNoEntry:false})?.isFile())return;
  const digest=skillDigest(source);
  if(digest)return {source,digest};
}

function releaseSkill(target:string,credential:string,digest:string|undefined){
  if(!lstatSync(target,{throwIfNoEntry:false})?.isDirectory())return;
  outsideRepository(target);
  rmSync(join(target,referencePrefix+credential),{force:true});
  const installed=recordedSkillDigest(target)??digest;
  if(installed&&lstatSync(join(target,managed),{throwIfNoEntry:false})?.isFile()&&
      !readdirSync(target).some(skillReference)&&skillDigest(target)===installed)
    rmSync(target,{recursive:true});
}

type InstallInput=Omit<SuperagentInstall,'tokenHash'|'credential'|'skill'|'skillDigest'>&{
  project?:string;goal?:string;events?:WatchKind[];keepSkill?:boolean};

function replaceSkill({source,digest}:NonNullable<ReturnType<typeof bundledSkill>>,skill:string,
  expected?:{digest:string;recorded?:string}|null){
  const existing=lstatSync(skill,{throwIfNoEntry:false});
  if(expected===null&&existing)throw Error('A superagent skill appeared during installation. Use --keep-skill to register with it.');
  outsideRepository(existing?.isDirectory()?skill:dirname(skill));
  // Keep the backup suffix distinct from the 43-character credential redaction pattern.
  const change=randomUUID().replaceAll('-',''),staging=skill+'-'+change,backup=existing?skill+'.backup-'+change:undefined;
  mkdirSync(dirname(skill),{recursive:true});
  try{
    cpSync(source,staging,{recursive:true,errorOnExist:true,force:false});
    if(skillDigest(staging)!==digest)throw Error('The bundled skill changed while it was being copied.');
    writeFileSync(join(staging,skillRecord),digest+'\n',{flag:'wx'});
    if(backup)renameSync(skill,backup);
    try{
      const previous=backup&&lstatSync(backup,{throwIfNoEntry:false})?.isDirectory()?backup:undefined;
      if(expected&&(!previous||recordedSkillDigest(previous)!==expected.recorded||skillDigest(previous)!==expected.digest))
        throw Error('The installed copy changed while it was being refreshed.');
      if(!expected||(previous&&lstatSync(join(previous,managed),{throwIfNoEntry:false})?.isFile()))
        writeFileSync(join(staging,managed),'Installed by crucible superagent install.\n',{flag:'wx'});
      if(previous){
        for(const name of readdirSync(previous).filter(skillReference))writeFileSync(join(staging,name),'',{flag:'wx'});
      }
      renameSync(staging,skill);
    }
    catch(error){
      if(backup){
        try{
          if(!lstatSync(skill,{throwIfNoEntry:false}))renameSync(backup,skill);
        }catch(restoreError){throw Error(`Restore the previous copy from ${backup}. ${(restoreError as Error).message}`,{cause:error});}
        if(existsSync(backup))throw Error(`The previous copy is at ${backup}. ${(error as Error).message}`,{cause:error});
      }
      if(backup||expected||skillDigest(skill)!==digest||recordedSkillDigest(skill)!==digest)throw error;
    }
  }finally{if(existsSync(staging))rmSync(staging,{recursive:true});}
  return {skill,digest,backup};
}

function installSkill(root:string,tool:SuperagentTool,env:NodeJS.ProcessEnv,mode:'install'|'setup'|'refresh'='install'):
  {skill:string;digest:string;backup?:string}{
  const bundle=bundledSkill(root),skill=superagentSkillLocation(tool,env);
  if(!bundle)throw Error('The bundled superagent skill is missing.');
  const {digest}=bundle;
  const existing=lstatSync(skill,{throwIfNoEntry:false});
  const current=skillDigest(skill),recorded=existing?.isDirectory()?recordedSkillDigest(skill):undefined;
  if(current===digest){
    outsideRepository(skill);
    if(recorded===digest)return {skill,digest};
    const record=join(skill,skillRecord);
    if(mode!=='refresh'&&!lstatSync(record,{throwIfNoEntry:false})){
      writeFileSync(record,digest+'\n',{flag:'wx'});
      return {skill,digest};
    }
  }
  if(mode!=='install')return replaceSkill(bundle,skill);
  if(!existing)return replaceSkill(bundle,skill,null);
  if(current&&(current===digest||current===recorded))return replaceSkill(bundle,skill,{digest:current,recorded});
  throw Error(`The superagent skill at ${skill} has local changes. Use --keep-skill to register with the existing copy.`);
}

export function replaceSuperagentSkill(root:string,tool:SuperagentTool,env=process.env){
  return installSkill(root,tool,env,'refresh');
}

type SkillCheck={tool:SuperagentTool;skill:string}&(
  {status:'current'|'stale'|'modified'|'unrecorded'}|
  {status:'updated';backup?:string}|
  {status:'error';detail:string});

export function checkSuperagentSkills(root:string,env:NodeJS.ProcessEnv,fix=false):SkillCheck[]|undefined{
  const bundle=bundledSkill(root);
  if(!bundle)return;
  const copies=CLI_BACKENDS.map(tool=>({tool,skill:superagentSkillLocation(tool,env)}));
  const unique=new Map(copies.map(copy=>[canonicalPath(dirname(copy.skill)),copy]));
  const checks:SkillCheck[]=[];
  for(const copy of unique.values()){
    const {skill}=copy;
    try{
      const location=lstatSync(skill,{throwIfNoEntry:false});
      if(!location)continue;
      const recorded=location.isDirectory()?recordedSkillDigest(skill):undefined;
      if(!recorded)checks.push({...copy,status:'unrecorded'});
      else if(skillDigest(skill)!==recorded)checks.push({...copy,status:'modified'});
      else if(recorded===bundle.digest)checks.push({...copy,status:'current'});
      else if(fix)checks.push({...copy,status:'updated',backup:replaceSkill(bundle,skill,{digest:recorded,recorded}).backup});
      else checks.push({...copy,status:'stale'});
    }catch(error){checks.push({...copy,status:'error',detail:(error as Error).message});}
  }
  return checks;
}

export function skillUpdateMessage(skill:string,backup?:string){
  return `Updated superagent skill ${skill}${backup?` (backup ${backup})`:''}.`;
}

export function refreshInstalledSuperagentSkills(root:string,env:NodeJS.ProcessEnv,print:(line:string)=>void){
  try{
    for(const copy of checkSuperagentSkills(root,env,true)??[]){
      if(copy.status==='updated')print(skillUpdateMessage(copy.skill,copy.backup));
      else if(copy.status==='error')print(`Could not refresh the superagent skill at ${copy.skill}. ${copy.detail}`);
    }
  }catch(error){print(`Could not read the bundled superagent skill. ${(error as Error).message}`);}
}

function refreshSuperagentSkill(queue:WatchQueue,state:string,root:string,name:string,env:NodeJS.ProcessEnv){
  const {tool,credential}=queue.superagents.credential(name),{skill,digest,backup}=installSkill(root,tool,env,'setup');
  if(!existsSync(join(skill,referencePrefix+credential)))writeFileSync(join(skill,referencePrefix+credential),'',{flag:'wx'});
  queue.superagents.bindSkill(name,credential,skill,digest);
  return {...queue.superagents.get(name),registration:name,tokenFile:tokenFile(state,credential,env),skill,backup,adopted:true};
}

type InstalledSuperagent=Omit<ReturnType<WatchQueue['installSuperagent']>,'adopted'>&{
  registration:string;tokenFile:string;skill?:string;backup?:string;adopted:boolean};

export function installSuperagent(queue:WatchQueue,state:string,root:string,input:InstallInput&{keepSkill?:false},
  env?:NodeJS.ProcessEnv,adopt?:boolean):InstalledSuperagent&{skill:string};
export function installSuperagent(queue:WatchQueue,state:string,root:string,input:InstallInput,
  env?:NodeJS.ProcessEnv,adopt?:boolean):InstalledSuperagent;
export function installSuperagent(queue:WatchQueue,state:string,root:string,input:InstallInput,env=process.env,adopt=false):InstalledSuperagent{
  if(containsSuperagentToken(input.name))throw Error('Choose a name distinct from the superagent credential.');
  if(!superagentName.test(input.name))throw Error('Use a superagent name of 1–80 letters, digits, dots, underscores or hyphens, beginning with a letter or digit.');
  if(['owner','system'].includes(input.name.toLowerCase()))throw Error('Choose a superagent name other than owner or system.');
  const existing=queue.list().some(item=>item.name===input.name);
  if(existing&&!adopt)throw Error('A watcher with that name is already registered.');
  if(existing&&queue.superagents.isSuperagent(input.name))return refreshSuperagentSkill(queue,state,root,input.name,env);
  const credential=randomUUID(),token='sa_'+randomBytes(32).toString('base64url'),file=tokenFile(state,credential,env);
  outsideRepository(file);
  const directory=dirname(file);
  checkCredentialPath(directory,true);
  try{
    writeFileSync(file,token+'\n',{flag:'wx',mode:0o600});
    checkCredentialPath(file);
    const installed=input.keepSkill?undefined:installSkill(root,input.tool,env,adopt?'setup':'install');
    if(installed)writeFileSync(join(installed.skill,referencePrefix+credential),'',{flag:'wx'});
    try{
      const identity=queue.installSuperagent({...input,tokenHash:hashSuperagentToken(token),credential,
        skill:installed?.skill,skillDigest:installed?.digest},Date.now(),adopt);
      return {...identity,registration:input.name,tokenFile:file,skill:installed?.skill,backup:installed?.backup,adopted:existing};
    }catch(error){
      if(installed)releaseSkill(installed.skill,credential,installed.digest);
      throw error;
    }
  }catch(error){
    rmSync(file,{force:true});
    throw error;
  }
}

export function removeSuperagent(queue:WatchQueue,state:string,name:string,env=process.env){
  const removed=queue.removeSuperagent(name);
  const file=tokenFile(state,removed.credential,env);
  outsideRepository(file);
  if(lstatSync(file,{throwIfNoEntry:false})){
    checkCredentialPath(file);
    rmSync(file,{force:true});
  }
  if(removed.skill&&resolve(removed.skill)===superagentSkillLocation(removed.tool,env))
    releaseSkill(removed.skill,removed.credential,removed.skill_digest??undefined);
  return {name,removed:true};
}
