import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {removeOwnedDirectorySync} from '../platform/remove-owned-directory.ts';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {dirname,join,resolve,relative,isAbsolute,sep} from 'node:path';

const factoryRoot=new URL(import.meta.url.endsWith('.ts')?'../../':'../../../',import.meta.url);
const adaptedSkills=['implement','tdd','code-review'];
/** Every file under skills/worker/<name> is captured with the assigned method. */
const factorySkills=['architecture','codebase-memory'];
const skillFiles=(directory:string,prefix=''):string[]=>readdirSync(join(directory,prefix),{withFileTypes:true})
  .flatMap(entry=>entry.isDirectory()?skillFiles(directory,prefix+entry.name+'/'):[prefix+entry.name]).sort();
const upstreamSkills='vendor/matt-pocock/.github/skills';
const matt='vendor/matt-pocock',sts='vendor/stop-that-shit',stsSkillFile='skills/stop-that-shit/SKILL.md';
export const pocockSkillsDirectory='skills/third-party/matt-pocock';
export const rolePromptsDirectory='prompts/roles';
// Keep the manifest paths stable for retained assignments and rollback.
const instructionDirectories=[
  [upstreamSkills,pocockSkillsDirectory],
  [matt,pocockSkillsDirectory],
  [`${sts}/${stsSkillFile}`,'skills/third-party/stop-that-shit/SKILL.md'],
  [sts,'skills/third-party/stop-that-shit'],
  ['roles/skills','skills/worker'],
  ['roles',rolePromptsDirectory],
] as const;
function installationResource(path:string):string{
  const directory=instructionDirectories.find(([recorded])=>path===recorded||path.startsWith(recorded+'/'));
  return directory?directory[1]+path.slice(directory[0].length):path;
}
export interface InstructionSnapshot {directory:string;revision:string}
export const capturedGuardSource=(snapshot:InstructionSnapshot)=>join(snapshot.directory,sts,'src');
export const instructionResourceTool={name:'read_instructions',readOnly:true,
  description:'Read an exact file from the captured instruction bundle using its bundled path. Returns complete content, source path, revision and hash. A read supplies guidance; method execution still needs behavioral evidence.',
  inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path'],additionalProperties:false}};

export function nativeAgentPrompt(snapshot:InstructionSnapshot):string{
  const guidance=engineeringGuidance('native',snapshot),role=readFileSync(join(instructionRoot(snapshot),'roles/native-orchestrator.md'),'utf8');
  // The role contract opens the prompt; a capture taken before the short contract keeps its original order.
  return guidance.contractFirst?role.trimEnd()+'\n\n'+guidance.prompt:'Bundled intake workflow:\n'+guidance.prompt+'\n\n'+role;
}
type SnapshotFile={path:string;sha256:string};
export const digest=(content:string)=>createHash('sha256').update(content).digest('hex');
export const readText=(path:string)=>readFileSync(path,'utf8').replaceAll('\r\n','\n');
function readInstructionManifest(snapshot:InstructionSnapshot){
  const manifest=JSON.parse(readFileSync(join(snapshot.directory,'instructions.json'),'utf8')) as {files:SnapshotFile[]};
  if(!Array.isArray(manifest.files)||digest(JSON.stringify(manifest.files))!==snapshot.revision)
    throw Error('Retained instruction manifest differs from its assigned revision');
  return manifest;
}

// The revision includes adaptations and supporting resources, not only upstream pins.
export function instructionRoot(snapshot?:InstructionSnapshot):string{
  if(!snapshot)return resolve(fileURLToPath(factoryRoot));
  const manifest=readInstructionManifest(snapshot);
  for(const file of manifest.files){
    if(!file.path||file.path.includes('\\')||file.path.split('/').some(part=>!part||part==='.'||part==='..')||file.path.includes(':'))
      throw Error('Invalid retained instruction resource path');
    if(digest(readText(join(snapshot.directory,file.path)))!==file.sha256)
      throw Error(`Retained instruction resource differs from its assigned revision: ${file.path}`);
  }
  return snapshot.directory;
}

/** Read only a manifest-bound resource from the assigned, integrity-checked capture. */
export function readInstructionResource(snapshot:InstructionSnapshot,path:string){
  if(typeof path!=='string'||!path.trim())throw Error('A captured instruction resource path is required');
  const root=instructionRoot(snapshot),resource=relative(root,resolve(root,path)).split(sep).join('/');
  const key=(value:string)=>process.platform==='win32'?value.toLowerCase():value;
  const manifest=readInstructionManifest(snapshot);
  const entry=manifest.files.find(file=>key(file.path)===key(resource));
  if(!entry)throw Error('Resource is outside the captured instruction manifest');
  const file=join(root,entry.path),actual=relative(realpathSync(root),realpathSync(file));
  if(isAbsolute(actual)||actual==='..'||actual.startsWith('..'+sep))throw Error('Captured instruction resource escapes its directory');
  const content=readText(file);
  if(digest(content)!==entry.sha256)throw Error('Captured instruction resource changed during read');
  return {path:file,revision:snapshot.revision,sha256:entry.sha256,content};
}

export function instructionResourceContents(expected:{path:string;revision?:string;sha256:string},reply:string):string|undefined{
  try{
    const resource=JSON.parse(reply);
    if(!expected.revision||resource.path!==expected.path||resource.revision!==expected.revision||resource.sha256!==expected.sha256
      ||typeof resource.content!=='string')return;
    const content=resource.content.replaceAll('\r\n','\n');
    return digest(content)===expected.sha256?content:undefined;
  }catch{return;}
}

export function captureInstructions(state:string):InstructionSnapshot{
  const source=fileURLToPath(factoryRoot),files=new Map<string,string>();
  const retain=(path:string,revision?:string,blob?:string)=>{
    if(path.includes('\\')||path.split('/').some(part=>!part||part==='.'||part==='..')||path.includes(':'))throw Error('Invalid engineering resource path');
    const file=join(source,installationResource(path));
    const content=blob?readPinned(file,revision!,blob):readText(file);files.set(path,content);return content;
  };
  const bundle=JSON.parse(retain(`${matt}/bundle.json`)) as Bundle;
  for(const [name,entries] of Object.entries(bundle.skills))for(const entry of entries){
    const content=retain(`${upstreamSkills}/${name}/${entry.path}`,bundle.revision,entry.blob);
    files.set(`skills/${name}/${entry.path}`,content);
  }
  for(const name of adaptedSkills){
    if(!bundle.skills[name]?.some(file=>file.path==='SKILL.md'))throw Error(`Adapted engineering skill is missing upstream: ${name}`);
    files.set(`skills/${name}/SKILL.md`,retain(`roles/skills/${name}/SKILL.md`));
  }
  for(const name of factorySkills)for(const path of skillFiles(join(source,'skills/worker',name))){
    files.set(`skills/${name}/${path}`,retain(`roles/skills/${name}/${path}`));
  }
  retain(`${matt}/LICENSE`,bundle.revision,bundle.license);retain(`${matt}/README.md`,bundle.revision,bundle.readme);
  // The complete upstream English skill and its exact guard modules are retained with each job.
  const stsPin=JSON.parse(retain(`${sts}/pin.json`)) as {files:{path:string;blob:string}[]};
  if(!Array.isArray(stsPin.files)||!stsPin.files.length||!stsPin.files.some(file=>file.path===stsSkillFile))
    throw Error('Incomplete pinned Stop That Shit bundle');
  for(const file of stsPin.files){
    if(!file.path||file.path.includes('\\')||file.path.split('/').some(part=>!part||part==='.'||part==='..')||file.path.includes(':'))
      throw Error('Invalid pinned Stop That Shit resource path');
    const content=retain(`${sts}/${file.path}`),bytes=Buffer.from(content);
    const sha=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    if(sha!==file.blob)throw Error('Pinned Stop That Shit bundle differs from its original upstream bytes: '+file.path);
  }
  for(const name of readdirSync(join(source,rolePromptsDirectory)).filter(name=>name.endsWith('.md')))retain(`roles/${name}`);
  if(!files.has('roles/execution-waits.md'))throw Error('Required shared execution guidance is unavailable');
  if(!files.has('roles/engineering-quality.md'))throw Error('Required shared quality guidance is unavailable');
  const delegation=JSON.parse(retain('roles/native-delegation-policy.json'));
  if(!Array.isArray(delegation.exclusions)||!delegation.exclusions.every((rule:unknown)=>typeof rule==='string'&&rule.trim())
    ||typeof delegation.content!=='string'||!delegation.content.trim())throw Error('Invalid native delegation policy');
  for(const role of ['developer','verifier','orchestrator','planning','native-orchestrator'])
    if(!files.has(`roles/${role}.md`))throw Error(`Required factory role unavailable: ${role}.md`);
  files.set('profiles.json',JSON.stringify(profiles));
  const manifest={files:[...files].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([path,content])=>({path,sha256:digest(content)}))};
  const revision=digest(JSON.stringify(manifest.files)),parent=join(state,'instructions'),directory=join(parent,revision);
  const snapshot={directory,revision};
  if(existsSync(directory)){instructionRoot(snapshot);return snapshot;}
  mkdirSync(parent,{recursive:true});const staging=mkdtempSync(join(parent,'.pending-'));
  try{
    for(const [path,content] of files){const target=join(staging,path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,content,{flag:'wx'});}
    writeFileSync(join(staging,'instructions.json'),JSON.stringify(manifest),{flag:'wx'});
    // Validate the captured bytes before publishing; an incomplete installation stays unusable.
    for(const role of Object.keys(profiles) as (keyof typeof profiles)[])engineeringGuidance(role,{directory:staging,revision});
    try{renameSync(staging,directory);}catch(error){if(!existsSync(directory))throw error;instructionRoot(snapshot);}
  }finally{removeOwnedDirectorySync(state,staging);}
  return snapshot;
}
type Bundle={revision:string;license:string;readme:string;skills:Record<string,{path:string;blob:string}[]>};

function capturedSkillRoot(root:string,snapshot:InstructionSnapshot):string{
  // Older assignments retain their original catalogue, even if an unmanifested skills/ exists.
  return join(root,readInstructionManifest(snapshot).files.some(file=>file.path.startsWith('skills/'))?'skills':upstreamSkills);
}
export function nativeSkillRoot(snapshot:InstructionSnapshot):string{
  return capturedSkillRoot(instructionRoot(snapshot),snapshot);
}

/** The skills a Developer lists: its profile's embedded and reference skills plus the code graph. */
export function developerSkillNames(snapshot:InstructionSnapshot):Set<string>{
  const own=JSON.parse(readFileSync(join(instructionRoot(snapshot),'profiles.json'),'utf8')).developer;
  return new Set<string>([...own.embedded,...own.references,'codebase-memory']);
}

// Native skill discovery reads plugin skills/, independently of the prompt bundle.
// A Developer lists only its own profile's skills and the code graph: every installed skill description is read on every turn.
export function installNativeSkills(plugin:string,snapshot:InstructionSnapshot,role?:string):void{
  const root=instructionRoot(snapshot),source=join(root,matt),active=capturedSkillRoot(root,snapshot);
  const bundle=JSON.parse(readFileSync(join(source,'bundle.json'),'utf8')) as Bundle;
  const wanted=role==='developer'?developerSkillNames(snapshot):undefined;
  for(const [name,files] of Object.entries(bundle.skills))for(const file of files){
    if(wanted&&!wanted.has(name))continue;
    const target=join(plugin,'skills',name,file.path);
    readPinned(join(source,'.github','skills',name,file.path),bundle.revision,file.blob);
    const content=readText(join(active,name,file.path));
    mkdirSync(dirname(target),{recursive:true});writeFileSync(target,content);
  }
  for(const name of factorySkills){
    if(wanted&&!wanted.has(name))continue;
    const directory=join(active,name);if(!existsSync(join(directory,'SKILL.md')))continue; // An older capture predates the skill.
    for(const path of skillFiles(directory)){const target=join(plugin,'skills',name,path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,readText(join(directory,path)));}
  }
}
const intake=['grill-with-docs','grilling','domain-modeling'];
const planningReferences=['to-spec','to-tickets','diagnosing-bugs','research','prototype','codebase-design','improve-codebase-architecture','writing-for-agents','wayfinder'];
const profiles={
  // Every intake route in prompts/roles/planning.md is an exact bundled reference for both Orchestrator paths.
  // architecture is embedded where a route can run: as a reference the model skipped it and drafted from memory.
  // planning: the named sections of prompts/roles/planning.md, so the planning turn and these profiles share one wording.
  intake:{embedded:[...intake,'architecture'],references:planningReferences,adaptations:'intake',
    ownRules:true,planning:['Scope','Notes and communication']},
  native:{embedded:['architecture'],references:[...intake,...planningReferences,'code-review','pr','retro'],adaptations:'intake',
    ownRules:true,planning:['When to ask instead','Reading','Route','Invariants','Brief and plan','Scope','Notes and communication']},
  // ownRules: the role contract states its own scope, project-memory, wait and evidence rules, so the shared files
  // and the full Stop That Shit text are not embedded; for the Developer the pinned skill stays an exact reference.
  // A capture taken before this key keeps every shared file, as its retained contract expects.
  developer:{embedded:['implement','tdd'],references:['diagnosing-bugs','codebase-design','domain-modeling','writing-for-agents'],adaptations:'developer',delegation:true,ownRules:true},
  verifier:{embedded:['code-review'],references:[],adaptations:'verifier'},
};

function readPinned(path:string,revision:string,expected:string):string{
  let content:string;
  try{content=readFileSync(path,'utf8').replaceAll('\r\n','\n');}
  catch(error){throw Error(`Required engineering skill file unavailable: ${path}`,{cause:error});}
  const bytes=Buffer.from(content),blob=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  if(blob!==expected)throw Error(`Engineering skill file differs from pinned revision ${revision}: ${path}`);
  return content;
}

// Read the installed bundle, never personal skill discovery or moving upstream.
// The retained invocation receives the revision and explicit reference paths.
// `embed` narrows the profile's embedded methods for one turn; the others stay exact references in the catalog.
export function engineeringMethods(role:keyof typeof profiles,snapshot?:InstructionSnapshot,options:{referencesOnly?:boolean;embed?:readonly string[]}={}){
  const root=instructionRoot(snapshot);
  const resolveResource=(path:string)=>join(root,snapshot?path:installationResource(path));
  const bundle=JSON.parse(readFileSync(resolveResource(`${matt}/bundle.json`),'utf8')) as Bundle;
  const capturedProfiles=snapshot?JSON.parse(readFileSync(join(root,'profiles.json'),'utf8')) as typeof profiles:profiles;
  const profile=capturedProfiles[role],names=[...profile.embedded,...profile.references];
  const active=snapshot?capturedSkillRoot(root,snapshot):undefined;
  const contents=new Map<string,string>(),paths=new Map<string,string>();
  for(const name of names){
    if(factorySkills.includes(name)){
      const effective=active?join(active,name,'SKILL.md'):resolveResource(`roles/skills/${name}/SKILL.md`);
      contents.set(name,readText(effective));paths.set(name,effective.replaceAll('\\','/'));continue;
    }
    const files=bundle.skills[name];
    if(!files?.some(file=>file.path==='SKILL.md'))throw Error(`Engineering skill ${name} is missing from the pinned bundle`);
    for(const file of files){
      const path=resolveResource(`${upstreamSkills}/${name}/${file.path}`);
      const content=readPinned(path,bundle.revision,file.blob);
      if(file.path==='SKILL.md'){
        const effective=active?join(active,name,file.path):adaptedSkills.includes(name)?resolveResource(`roles/skills/${name}/${file.path}`):path;
        contents.set(name,effective===path?content:readText(effective));paths.set(name,effective.replaceAll('\\','/'));
      }
    }
  }
  const embedded=profile.embedded.filter(name=>!options.embed||options.embed.includes(name)).map(name=>options.referencesOnly?`### Required complete method: ${name}\nRead the entire assigned source before applying it: ${paths.get(name)}`:`### ${name}\nSource: ${paths.get(name)}\nSHA-256: ${digest(contents.get(name)!)}\n${contents.get(name)}`).join('\n\n');
  const catalog=names.filter(name=>!options.embed||!options.embed.includes(name)).map(name=>`- [${name}](${paths.get(name)})`).join('\n');
  return {directory:root,profile,prompt:`${snapshot?`Captured instruction revision: ${snapshot.revision}\n\n`:''}Pinned engineering skills: ${bundle.revision}\nFactory method adaptations, when supplied, are included in the assigned source.\n\n${embedded}\n\nBundled references (read these exact paths; resolve relative links beside each source file):\n${catalog}`};
}

const planningSections=(contract:string,names:readonly string[])=>names.map(name=>{
  const section=contract.split(/\n(?=## )/).find(part=>part.startsWith(`## ${name}\n`));
  if(!section)throw Error(`Planning contract section is unavailable: ${name}`);
  return section.trimEnd();
}).join('\n\n');

export function withPlanningCases(contract:string,snapshot?:InstructionSnapshot):string{
  const resource='roles/planning-cases.md';
  // Retained instruction bundles predating the case rules keep their original contract.
  if(snapshot&&!readInstructionManifest(snapshot).files.some(file=>file.path===resource))return contract;
  const cases=readText(join(snapshot?.directory??fileURLToPath(factoryRoot),snapshot?resource:installationResource(resource)));
  return `${contract}\n\n${cases.trimEnd()}`;
}

// `embed` applies only to an Orchestrator profile with its own rules; an older capture keeps its embedded methods.
export function engineeringGuidance(role:keyof typeof profiles,snapshot?:InstructionSnapshot,options:{referencesOnly?:boolean;embed?:readonly string[]}={}):{directory:string;prompt:string;contractFirst?:true}{
  const captured=engineeringMethods(role,snapshot,{referencesOnly:options.referencesOnly}),root=captured.directory,profile=captured.profile;
  const ownRules='ownRules' in profile&&profile.ownRules===true;
  const resolveResource=(path:string)=>join(root,snapshot?path:installationResource(path));
  const roleResource=(resource:string)=>{const path=resolveResource(resource),content=readFileSync(path,'utf8');return options.referencesOnly?`Required complete factory contract: ${path} (read in full before acting)` :content;};
  const shared='planning' in profile&&Array.isArray(profile.planning)?profile.planning as readonly string[]:undefined;
  if(ownRules&&shared){
    // Naming the embedded methods keeps them out of the reference catalog.
    const methods=engineeringMethods(role,snapshot,{...options,embed:options.embed??profile.embedded});
    // Orchestrator profiles: the role contract comes first (see contractFirst), then the planning sections in the
    // planning turn's own wording, the running-goal rules and, last, the methods and their catalog.
    const operations=resolveResource('roles/engineering-operations.md').replaceAll('\\','/');
    let planning=options.referencesOnly?roleResource('roles/planning.md'):planningSections(readText(resolveResource('roles/planning.md')),shared);
    if(role==='native'&&!options.referencesOnly)planning=withPlanningCases(planning,snapshot);
    return {directory:root,contractFirst:true,prompt:[
      planning,
      roleResource(`roles/engineering-${profile.adaptations}.md`).trimEnd(),
      ...(role==='native'?[`Requested operations reference: ${operations}`]:[]),
      methods.prompt].join('\n\n')};
  }
  const methods=captured;
  const adaptations=roleResource(`roles/engineering-${profile.adaptations}.md`)
    +(role==='native'?'\n\n'+readFileSync(resolveResource('roles/engineering-operations.md'),'utf8'):'');
  const stsPin=JSON.parse(readFileSync(resolveResource(`${sts}/pin.json`),'utf8')) as {commit:string;files:{path:string;blob:string}[]};
  const stsPath=resolveResource(`${sts}/${stsSkillFile}`),stsSkill=readText(stsPath);
  const stsEntry=stsPin.files.find(file=>file.path===stsSkillFile);
  const skillBytes=Buffer.from(stsSkill),skillBlob=createHash('sha1').update(`blob ${skillBytes.length}\0`).update(skillBytes).digest('hex');
  if(!stsEntry||stsEntry.blob!==skillBlob)throw Error('Pinned English Stop That Shit skill is missing or changed');
  const stsPrompt=`Pinned Stop That Shit skill: ${stsPin.commit}\nSource: ${stsPath.replaceAll('\\','/')}\n\n${stsSkill}\n\n`;
  // Apply the already-pinned Stop Ladder whenever a Pocock method is used to plan, not only during coding.
  const planningScope=roleResource('roles/planning-scope.md');
  const delegation='delegation' in profile&&profile.delegation?roleResource('roles/engineering-delegation.md'):'';
  const memory=existsSync(resolveResource('roles/project-memory.md'))?roleResource('roles/project-memory.md'):'';
  const waits=snapshot&&!readInstructionManifest(snapshot).files.some(file=>file.path==='roles/execution-waits.md')?'':roleResource('roles/execution-waits.md');
  if(ownRules)return {directory:root,prompt:[methods.prompt,
    `Pinned Stop That Shit skill: ${stsPin.commit}\nReference; the scope rules of the role contract adapt it: ${stsPath.replaceAll('\\','/')}`,
    adaptations,delegation].filter(Boolean).join('\n\n')};
  const stop=options.referencesOnly?`Required complete Stop That Shit skill: ${stsPin.commit}\nRead the entire pinned source before planning or editing: ${stsPath}\n`:stsPrompt;
  // Retained assignments keep their original contract until a safe new capture.
  // Only a validated historical manifest can select the retired guidance.
  const legacy=snapshot&&!readInstructionManifest(snapshot).files.some(file=>file.path==='roles/engineering-quality.md');
  let quality:string;
  if(legacy){
    const directory=join(root,'vendor/unclebob/ub-mode');
    const bundle=JSON.parse(readFileSync(join(directory,'bundle.json'),'utf8')) as {revision:string;files:{path:string;blob:string}[]};
    if(!['SKILL.md','README.md','LICENSE'].every(path=>bundle.files.some(file=>file.path===path)))throw Error('Incomplete retained ub-mode bundle');
    const files=new Map(bundle.files.map(file=>[file.path,readPinned(join(directory,file.path),bundle.revision,file.blob)]));
    quality=options.referencesOnly?`Required complete ub-mode: ${bundle.revision}\nRead the entire pinned source before quality work: ${join(directory,'SKILL.md')}\n\n${roleResource('roles/ub-mode.md')}`
      :`Pinned ub-mode: ${bundle.revision}\n\n### ub-mode\nSource: ${join(directory,'SKILL.md').replaceAll('\\','/')}\n${files.get('SKILL.md')}\n\n${roleResource('roles/ub-mode.md')}`;
  }else quality=roleResource('roles/engineering-quality.md');
  return {directory:root,prompt:`${methods.prompt}\n\n${stop}\n\n${planningScope}\n\n${adaptations}\n\n${memory}\n\n${delegation}${waits?`\n\n${waits}`:''}\n\n${quality}`};
}
