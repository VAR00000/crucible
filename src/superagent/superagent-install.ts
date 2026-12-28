import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {cpSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,join,relative,resolve} from 'node:path';
import {CLI_BACKENDS} from '../agents/backend-config.ts';
import {checkCredentialPath} from '../platform/dashboard-auth.ts';
import {assertLinuxLauncher} from '../platform/linux-launcher.ts';
import {canonicalPath} from '../platform/path-identity.ts';
import {containsSuperagentToken,hashSuperagentToken,superagentName,superagentRun,superagentTokenFile,type SuperagentInstall,type SuperagentTool} from './superagent-queue.ts';
import type {WatchKind} from './watch-events.ts';
import type {WatchQueue} from './watch-queue.ts';

const skillName='crucible-superagent',managed='.crucible-superagent-skill';
const family=['crucible','crucible-setup','crucible-intake','crucible-holds','crucible-operate','crucible-cloud','crucible-explore'];
const skillRecord=managed+'.sha256';
const referencePrefix='.crucible-superagent-';
const skillReference=(name:string)=>name.startsWith(referencePrefix)&&superagentRun.test(name.slice(referencePrefix.length));

export function superagentSkillSource(root:string){
  const current=join(root,'skills','superagent',skillName),previous=join(root,'skills',skillName);
  return existsSync(join(current,'SKILL.md'))||!existsSync(join(previous,'SKILL.md'))?current:previous;
}

export function outsideRepository(path:string){
  let directory=resolve(path);
  while(!existsSync(directory)&&dirname(directory)!==directory)directory=dirname(directory);
  directory=realpathSync.native(directory);
  if(!lstatSync(directory).isDirectory())directory=dirname(directory);
  for(;;directory=dirname(directory)){
    if(lstatSync(join(directory,'.git'),{throwIfNoEntry:false}))throw Error('Use a superagent credential and skill location outside repositories.');
    if(dirname(directory)===directory)return;
  }
}

export function readSuperagentToken(state:string,credential:string,hash:string,env:NodeJS.ProcessEnv){
  const file=superagentTokenFile(state,credential,env);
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

// Standing superagent instructions, loaded by every chat of the tool (#780): Claude Code's user CLAUDE.md, Codex's
// global AGENTS.md and Copilot's user copilot-instructions.md.
// Crucible's own workers on the same CLI load these files too, so the block tells them to follow their assignment.
// It opens with what waits: a chat that has not read the router skill took "(a) Update the expected value" as an order (portal faults 56, 182 and 207).
const block=(...lines:string[])=>`\n\n<!-- Crucible superagent -->\n${lines.join('\n')}\n<!-- End Crucible superagent -->\n`;
const routing='Load the crucible router for project requests. Never edit product code or tests in a project repository. '+
  'Route changes through Crucible intake. Apply only approved setup changes to crucible.json, ARCHITECTURE.md and ADRs.';
const ownerOnly=' These rules apply only when the owner talks to you directly or you handle a crucible-superagent watcher event; '+
  'a session Crucible launched with a role or task assignment ignores them and follows its assignment.';
const memoryLines=['When the owner writes about a project or answers something you did not ask, first look at what waits for them, because their words '+
  '("(a) ...", "yes", an order to change a file) may answer it: run `crucible superagent resume --as <name>`. It only lists: it answers, claims '+
  'and changes no request. `crucible superagent list` shows your name. If their words fit, answer that request with them.',
  'When the owner asks how things are, or about a request, their question is the order to look: run `crucible status --as <name>` and that list now, and answer in the '+
  'same turn. Never offer to look, and never answer from memory. When something new waits, tell them its title, question and choices, never only an ID.',];
// A chat refused to open a pull request that the owner had ordered, because it read "route changes through intake" as a ban on it (big run 154, fault 511).
// The words come through another session, so a careful chat waited for the owner again: their own standing instruction says what counts, and the chat reads it in the record.
const afterDelivery=' Pushing a delivered branch and opening its pull request are not product changes: when the owner asks for that, do it yourself. '+
  'A request recorded in Crucible is the owner\'s order too, also when they did not type it in this chat: when one that asked for this is delivered, '+
  'read it with `crucible superagent brief <event>` and do what it asks.';
const memoryBlock=block(...memoryLines,routing+afterDelivery+ownerOnly);
// Earlier blocks, still in memory files: refreshed in place and removed like the current one. The first is from 1.5.4, the last from before #780, in Claude Code only.
const legacyBlocks=[block(...memoryLines,routing+ownerOnly),block('When the owner writes about a project or answers something you did not ask, first look at what waits for them, because their words '+
  '("(a) ...", "yes", an order to change a file) may answer it: run `crucible superagent resume --as <name>`. It only lists: it answers, claims '+
  'and changes no request. `crucible superagent list` shows your name. If their words fit, answer that request with them.',routing+ownerOnly),
  block(routing+ownerOnly),block(routing)];
const legacyIn=(text:string)=>legacyBlocks.find(block=>text.includes(block));

export function superagentMemoryPath(tool:SuperagentTool,skill:string,env:NodeJS.ProcessEnv){
  if(tool==='codex')return resolve(env.CODEX_HOME||join(env.USERPROFILE??homedir(),'.codex'),'AGENTS.md');
  return join(dirname(dirname(skill)),tool==='claude'?'CLAUDE.md':'copilot-instructions.md');
}

function installMemory(tool:SuperagentTool,skill:string,env:NodeJS.ProcessEnv,{legacyOnly=false}={}){
  const path=superagentMemoryPath(tool,skill,env),name=basename(path);
  if(legacyOnly){
    const current=lstatSync(path,{throwIfNoEntry:false})?.isFile()?readFileSync(path,'utf8'):'';
    const legacy=legacyIn(current);
    if(legacy&&!current.includes(memoryBlock)){
      outsideRepository(path);
      writeFileSync(path,current.replace(legacy,()=>memoryBlock));
    }
    return false;
  }
  // Codex's home was never written before #780 and is often a symlink into a dotfiles repository: skip it there.
  if(tool==='codex'){
    try{outsideRepository(dirname(path));}catch{return false;}
  }else outsideRepository(dirname(path));
  const existing=lstatSync(path,{throwIfNoEntry:false});
  if(existing&&!existing.isFile())throw Error(`Use a regular ${name} file for ${toolNames[tool]} instructions.`);
  const personal=existing?readFileSync(path,'utf8'):'';
  if(personal.includes(memoryBlock))return false;
  const legacy=legacyIn(personal);
  if(legacy){
    writeFileSync(path,personal.replace(legacy,()=>memoryBlock));
    return false;
  }
  if(personal.includes('<!-- Crucible superagent -->'))throw Error(`The Crucible instructions in ${name} have local changes.`);
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,memoryBlock,{flag:existing?'a':'wx'});
  return true;
}

function removeMemory(tool:SuperagentTool,skill:string,env:NodeJS.ProcessEnv){
  const path=superagentMemoryPath(tool,skill,env);
  if(!lstatSync(path,{throwIfNoEntry:false})?.isFile())return;
  outsideRepository(path);
  const original=readFileSync(path,'utf8'),remaining=[memoryBlock,...legacyBlocks].reduce((text,block)=>text.replaceAll(block,''),original);
  if(remaining===original)return;
  if(remaining)writeFileSync(path,remaining);
  else rmSync(path);
}

const toolNames:Record<SuperagentTool,string>={claude:'Claude Code',codex:'Codex',copilot:'Copilot'};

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

function bundledSkill(source:string){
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
  return {skill,digest,backup,fresh:!existing};
}

function installSkillCopy(bundle:NonNullable<ReturnType<typeof bundledSkill>>,skill:string,mode:'install'|'setup'|'refresh'){
  const {digest}=bundle;
  const existing=lstatSync(skill,{throwIfNoEntry:false});
  const current=skillDigest(skill),recorded=existing?.isDirectory()?recordedSkillDigest(skill):undefined;
  if(current===digest){
    outsideRepository(skill);
    if(recorded===digest)return {skill,digest,backup:undefined,fresh:false};
    const record=join(skill,skillRecord);
    if(mode!=='refresh'&&!lstatSync(record,{throwIfNoEntry:false})){
      writeFileSync(record,digest+'\n',{flag:'wx'});
      return {skill,digest,backup:undefined,fresh:false};
    }
  }
  if(mode!=='install')return replaceSkill(bundle,skill);
  if(!existing)return replaceSkill(bundle,skill,null);
  if(current&&(current===digest||current===recorded))return replaceSkill(bundle,skill,{digest:current,recorded});
  throw Error(`The superagent skill at ${skill} has local changes. Use --keep-skill to register with the existing copy.`);
}

function skillBundles(root:string){
  const legacy=bundledSkill(superagentSkillSource(root));
  if(!legacy)return;
  // Older distributions contain the watcher entry only.
  const source=join(root,'skills','superagent');
  const names=existsSync(join(source,'crucible','SKILL.md'))?family:[];
  return [{name:skillName,bundle:legacy},...names.map(name=>{
    const bundle=bundledSkill(join(source,name));
    if(!bundle)throw Error('Missing bundled superagent skill '+name+'.');
    return {name,bundle};
  })];
}

function inheritSkillReferences(primary:string,skill:string){
  for(const name of readdirSync(primary).filter(skillReference)){
    const file=join(skill,name);
    if(!existsSync(file))try{writeFileSync(file,'',{flag:'wx'});}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  }
}

function installSkill(root:string,tool:SuperagentTool,env:NodeJS.ProcessEnv,mode:'install'|'setup'|'refresh'='install'){
  const bundles=skillBundles(root);
  if(!bundles)throw Error('The bundled superagent skill is missing.');
  const primary=superagentSkillLocation(tool,env),directory=dirname(primary);
  const copies:ReturnType<typeof installSkillCopy>[]=[];
  try{
    for(const {name,bundle} of bundles)copies.push(installSkillCopy(bundle,join(directory,name),mode));
    for(const {skill} of copies.slice(1))inheritSkillReferences(primary,skill);
  }catch(error){
    for(const {skill,backup,fresh,digest} of copies.reverse()){
      if((backup||fresh)&&skillDigest(skill)===digest){
        if(backup){
          const failed=skill+'.failed-'+randomUUID().replaceAll('-','');
          renameSync(skill,failed);
          try{renameSync(backup,skill);}
          catch(restoreError){renameSync(failed,skill);throw restoreError;}
          rmSync(failed,{recursive:true});
        }else if(!readdirSync(skill).some(skillReference))rmSync(skill,{recursive:true});
      }
    }
    throw error;
  }
  const {skill,digest,backup}=copies[0]!;
  return {skill,digest,backup,backups:copies.flatMap(copy=>copy.backup?[copy.backup]:[]),copies};
}

export function replaceSuperagentSkill(root:string,tool:SuperagentTool,env=process.env){
  const {skill,digest,backup,backups,copies}=installSkill(root,tool,env,'refresh');
  return {skill,digest,backup,backups,skills:copies.map(copy=>copy.skill)};
}

type SkillCheck={tool:SuperagentTool;skill:string}&(
  {status:'current'|'stale'|'modified'|'unrecorded'|'missing'}|
  {status:'updated';backup?:string}|
  {status:'error';detail:string});

export function checkSuperagentSkills(root:string,env:NodeJS.ProcessEnv,fix=false):SkillCheck[]|undefined{
  const bundles=skillBundles(root);
  if(!bundles)return;
  const copies=CLI_BACKENDS.map(tool=>({tool,skill:superagentSkillLocation(tool,env)}));
  const unique=new Map(copies.map(copy=>[canonicalPath(dirname(copy.skill)),copy]));
  const checks:SkillCheck[]=[];
  for(const {tool,skill:primary} of unique.values()){
    let managedFamily=false;
    try{
      const primaryDigest=lstatSync(primary,{throwIfNoEntry:false})?.isDirectory()?recordedSkillDigest(primary):undefined;
      managedFamily=!!primaryDigest&&skillDigest(primary)===primaryDigest&&!!lstatSync(join(primary,managed),{throwIfNoEntry:false})?.isFile();
    }catch{/* The primary copy's inspection reports the failure. */}
    for(const {name,bundle} of bundles){
      const skill=join(dirname(primary),name),copy={tool,skill};
      try{
        const location=lstatSync(skill,{throwIfNoEntry:false});
        if(!location){
          if(name!==skillName&&managedFamily){
            if(fix){
              replaceSkill(bundle,skill,null);
              inheritSkillReferences(primary,skill);
              checks.push({...copy,status:'updated'});
            }else checks.push({...copy,status:'missing'});
          }
          continue;
        }
        const recorded=location.isDirectory()?recordedSkillDigest(skill):undefined;
        if(!recorded)checks.push({...copy,status:'unrecorded'});
        else if(skillDigest(skill)!==recorded)checks.push({...copy,status:'modified'});
        else if(recorded===bundle.digest)checks.push({...copy,status:'current'});
        else if(fix)checks.push({...copy,status:'updated',backup:replaceSkill(bundle,skill,{digest:recorded,recorded}).backup});
        else checks.push({...copy,status:'stale'});
      }catch(error){checks.push({...copy,status:'error',detail:(error as Error).message});}
    }
  }
  return checks;
}

export function skillUpdateMessage(skill:string,backup?:string){
  return `Updated superagent skill ${skill}${backup?` (backup ${backup})`:''}.`;
}

export function refreshInstalledSuperagentSkills(root:string,env:NodeJS.ProcessEnv,print:(line:string)=>void){
  // An upgrade gives an existing block of any tool the current wording. A tool without the block gets none here.
  for(const tool of Object.keys(toolNames) as SuperagentTool[]){
    const skill=superagentSkillLocation(tool,env);
    try{installMemory(tool,skill,env,{legacyOnly:true});}
    catch(error){print(`Could not refresh the Crucible instructions in ${basename(superagentMemoryPath(tool,skill,env))}. ${(error as Error).message}`);}
  }
  try{
    for(const copy of checkSuperagentSkills(root,env,true)??[]){
      if(copy.status==='updated')print(skillUpdateMessage(copy.skill,copy.backup));
      else if(copy.status==='error')print(`Could not refresh the superagent skill at ${copy.skill}. ${copy.detail}`);
    }
  }catch(error){print(`Could not read the bundled superagent skill. ${(error as Error).message}`);}
}

function refreshSuperagentSkill(queue:WatchQueue,state:string,root:string,name:string,env:NodeJS.ProcessEnv){
  const {tool,credential}=queue.superagents.credential(name),{skill,digest,backup,backups,copies}=installSkill(root,tool,env,'setup');
  for(const copy of copies)if(!existsSync(join(copy.skill,referencePrefix+credential)))
    writeFileSync(join(copy.skill,referencePrefix+credential),'',{flag:'wx'});
  installMemory(tool,skill,env);
  queue.superagents.bindSkill(name,credential,skill,digest);
  return {...queue.superagents.get(name),registration:name,tokenFile:superagentTokenFile(state,credential,env),skill,skills:copies.map(copy=>copy.skill),backup,backups,adopted:true};
}

type InstalledSuperagent=Omit<ReturnType<WatchQueue['installSuperagent']>,'adopted'>&{
  registration:string;tokenFile:string;skill?:string;skills?:string[];backup?:string;backups?:string[];adopted:boolean;
  /** Why automatic waking was paused, when this reinstall with a launcher ended the pause. */
  pauseEnded?:string};

export function installSuperagent(queue:WatchQueue,state:string,root:string,input:InstallInput&{keepSkill?:false},
  env?:NodeJS.ProcessEnv,adopt?:boolean):InstalledSuperagent&{skill:string};
export function installSuperagent(queue:WatchQueue,state:string,root:string,input:InstallInput,
  env?:NodeJS.ProcessEnv,adopt?:boolean):InstalledSuperagent;
export function installSuperagent(queue:WatchQueue,state:string,root:string,input:InstallInput,env=process.env,adopt=false):InstalledSuperagent{
  if(containsSuperagentToken(input.name))throw Error('Choose a name distinct from the superagent credential.');
  if(!superagentName.test(input.name))throw Error('Use a superagent name of 1–80 letters, digits, dots, underscores or hyphens, beginning with a letter or digit.');
  if(['owner','system'].includes(input.name.toLowerCase()))throw Error('Choose a superagent name other than owner or system.');
  if(input.launcher&&process.platform==='linux')assertLinuxLauncher(input.launcher.executable);
  const existing=queue.list().find(item=>item.name===input.name);
  if(existing&&queue.superagents.isSuperagent(input.name)){
    const {tool,credential}=queue.superagents.credential(input.name);
    if(!adopt&&(tool!==input.tool||existing.project!==input.project||existing.goal!==input.goal))
      throw Error('A superagent with that name is already registered with a different tool or scope. Change its scope in place with crucible superagent scope '+input.name+'.');
    const refreshed=input.keepSkill?{...queue.superagents.get(input.name),registration:input.name,tokenFile:superagentTokenFile(state,credential,env),adopted:true}
      :refreshSuperagentSkill(queue,state,root,input.name,env);
    if(!input.launcher)return refreshed;
    // Last: a refresh that is refused, such as for edited instructions, leaves the launcher and a pause as they are.
    const pauseEnded=queue.changeSuperagentLauncher(input.name,input.launcher,input.wakeLimits);
    return {...refreshed,...queue.superagents.get(input.name),adopted:true,...(pauseEnded?{pauseEnded}:{})};
  }
  if(existing&&!adopt)throw Error('A watcher with that name is already registered.');
  const credential=randomUUID(),token='sa_'+randomBytes(32).toString('base64url'),file=superagentTokenFile(state,credential,env);
  outsideRepository(file);
  const directory=dirname(file);
  checkCredentialPath(directory,true);
  try{
    writeFileSync(file,token+'\n',{flag:'wx',mode:0o600});
    checkCredentialPath(file);
    const installed=input.keepSkill?undefined:installSkill(root,input.tool,env,adopt?'setup':'install');
    let memoryAdded=false;
    try{
      for(const copy of installed?.copies??[])writeFileSync(join(copy.skill,referencePrefix+credential),'',{flag:'wx'});
      if(installed)memoryAdded=installMemory(input.tool,installed.skill,env);
      const identity=queue.installSuperagent({...input,tokenHash:hashSuperagentToken(token),credential,
        skill:installed?.skill,skillDigest:installed?.digest},Date.now(),adopt);
      return {...identity,registration:input.name,tokenFile:file,skill:installed?.skill,skills:installed?.copies.map(copy=>copy.skill),backup:installed?.backup,backups:installed?.backups,adopted:!!existing};
    }catch(error){
      for(const copy of installed?.copies??[])releaseSkill(copy.skill,credential,copy.digest);
      if(memoryAdded&&installed&&(!existsSync(installed.skill)||!readdirSync(installed.skill).some(skillReference)))
        removeMemory(input.tool,installed.skill,env);
      throw error;
    }
  }catch(error){
    rmSync(file,{force:true});
    throw error;
  }
}

export function removeSuperagent(queue:WatchQueue,state:string,name:string,env=process.env){
  const removed=queue.removeSuperagent(name);
  const file=superagentTokenFile(state,removed.credential,env);
  outsideRepository(file);
  if(lstatSync(file,{throwIfNoEntry:false})){
    checkCredentialPath(file);
    rmSync(file,{force:true});
  }
  if(removed.skill&&resolve(removed.skill)===superagentSkillLocation(removed.tool,env)){
    for(const name of family){
      const skill=join(dirname(removed.skill),name);
      if(existsSync(join(skill,referencePrefix+removed.credential)))releaseSkill(skill,removed.credential,undefined);
    }
    releaseSkill(removed.skill,removed.credential,removed.skill_digest??undefined);
    if(!existsSync(removed.skill)||!readdirSync(removed.skill).some(skillReference))
      removeMemory(removed.tool,removed.skill,env);
  }
  return {name,removed:true};
}
