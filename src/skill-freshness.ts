import {createHash,randomUUID} from 'node:crypto';
import {createHash as createSha1} from 'node:crypto';
import {spawn} from 'node:child_process';
import {readFileSync,writeFileSync,renameSync,mkdirSync,realpathSync,rmSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {processIdentity} from './process-identity.ts';
import {factoryHome} from './state-home.ts';
import {pocockSkillsDirectory} from './engineering-skills.ts';
import {defaultHerdrCorePath} from './herdr-core-path.ts';

export type SkillSnapshot={revision:string;files:Record<string,Record<string,string>>;catalog:string[];roots?:Record<string,string>};
export type SkillFreshnessInput={pin:string;selected:Record<string,Record<string,string>>;baseline:SkillSnapshot;latest:SkillSnapshot;provenance?:Record<string,string>;latestProvenance?:Record<string,string>};
type CatalogDepth=1|2;
export type SkillFreshnessReport={status:'current'|'changes'|'installed-newer'|'unavailable'|'local-invalid'|'checking';checkedAt:string;pin:string;bundleIdentity?:string;baseline:string;release?:string;commit?:string;relationship?:'same'|'release-behind-pin'|'release-ahead'|'diverged';changed:{skill:string;path:string;kind:'added'|'changed'|'deleted';before?:string;after?:string}[];addedSkills:string[];removedSkills:string[];movedSkills?:{skill:string;before:string;after:string}[];changedProvenance:string[];sourceIdentities?:{baseline:SkillSnapshot['files'];release:SkillSnapshot['files'];baselineRoots?:SkillSnapshot['roots'];releaseRoots?:SkillSnapshot['roots'];baselineProvenance:Record<string,string>;releaseProvenance:Record<string,string>;localAttribution:Record<string,string>};changeSet:string|null;error?:string;lastSuccess?:{checkedAt:string;report:Omit<SkillFreshnessReport,'lastSuccess'>};};
const sha=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const sorted=(values:string[])=>[...values].sort((a,b)=>a.localeCompare(b,'en'));
class LocalBundleError extends Error{}

export function evaluateSkillFreshness(input:SkillFreshnessInput):SkillFreshnessReport{
 const changed:SkillFreshnessReport['changed']=[];
 for(const skill of sorted(Object.keys(input.selected))){
  const before=input.selected[skill]!,after=input.latest.files[skill]??{};
  for(const path of sorted([...new Set([...Object.keys(before),...Object.keys(after)])])){
   if(before[path]===undefined)changed.push({skill,path,kind:'added',after:after[path]});
   else if(after[path]===undefined)changed.push({skill,path,kind:'deleted',before:before[path]});
   else if(before[path]!==after[path])changed.push({skill,path,kind:'changed',before:before[path],after:after[path]});
  }
 }
 const changedProvenance=sorted([...new Set([...Object.keys(input.provenance??{}),...Object.keys(input.latestProvenance??{})])]
  .filter(path=>input.provenance?.[path]!==input.latestProvenance?.[path]));
 const addedSkills=sorted(input.latest.catalog.filter(name=>!input.baseline.catalog.includes(name)));
 const removedSkills=sorted(input.baseline.catalog.filter(name=>!input.latest.catalog.includes(name)));
 const movedSkills=sorted(input.baseline.catalog).flatMap(skill=>{
  const before=input.baseline.roots?.[skill],after=input.latest.roots?.[skill];
  return before&&after&&before!==after?[{skill,before,after}]:[];
 });
 const inventory=(value:Record<string,string>|undefined)=>value?Object.fromEntries(sorted(Object.keys(value)).map(path=>[path,value[path]])):undefined;
 const hasChanges=changed.length>0||changedProvenance.length>0||addedSkills.length>0||removedSkills.length>0||movedSkills.length>0;
 const moves=movedSkills.length?{movedSkills}:{};
 const identity=hasChanges?sha(JSON.stringify({pin:input.pin,changed,provenance:changedProvenance.map(path=>[path,input.provenance?.[path]??null,input.latestProvenance?.[path]??null]),
  addedSkills:addedSkills.map(name=>[name,inventory(input.latest.files[name])]),removedSkills:removedSkills.map(name=>[name,inventory(input.baseline.files[name])]),...moves})):null;
 return {status:hasChanges?'changes':'current',checkedAt:new Date().toISOString(),pin:input.pin,baseline:input.baseline.revision,
  release:input.latest.revision,commit:input.latest.revision,changed,addedSkills,removedSkills,...moves,changedProvenance,changeSet:identity};
}

type TreeEntry={path:string;mode:string;type:string;sha:string};
export type SkillFreshnessApi={request:(path:string)=>Promise<any>};
function withDeadline(api:SkillFreshnessApi,milliseconds:number):SkillFreshnessApi{
 const deadline=Date.now()+milliseconds;
 return {request:async path=>{const remaining=deadline-Date.now();if(remaining<=0)throw Error('Skill freshness upstream check exceeded its bounded deadline');let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([api.request(path),new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(Error('Skill freshness upstream check exceeded its bounded deadline')),remaining);})]);}
  finally{if(timer)clearTimeout(timer);}}};
}
function github(timeoutMs=12000):SkillFreshnessApi{
 return {request:async path=>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{const response=await fetch(`https://api.github.com${path}`,{headers:{accept:'application/vnd.github+json','user-agent':'herdr-factory-skill-freshness'},signal:controller.signal});
   if(!response.ok)throw Error(`GitHub API ${response.status}${response.status===403&&response.headers.get('x-ratelimit-remaining')==='0'?' rate limit':''}`);
   return await response.json();
  }finally{clearTimeout(timer);}
 }};
}
function validTree(value:any):TreeEntry[]{
 if(!Array.isArray(value?.tree)||value.truncated)throw Error('GitHub returned an incomplete repository tree');
 const paths=new Set<string>();
 for(const entry of value.tree){
  if(typeof entry?.path!=='string'||!entry.path||entry.path.startsWith('/')||entry.path.includes('\\')
    ||entry.path.split('/').some((part:string)=>!part||part==='.'||part==='..')
    ||!['blob','tree','commit'].includes(entry.type)||typeof entry.sha!=='string'||!/^[a-f0-9]{40}$/i.test(entry.sha))
    throw Error('GitHub returned a malformed repository tree entry');
  if(paths.has(entry.path))throw Error(`GitHub returned duplicate repository path ${entry.path}`);
  paths.add(entry.path);
 }
 return value.tree as TreeEntry[];
}
async function latestStableRelease(api:SkillFreshnessApi,repo:string){
 const release=await api.request(`/repos/${repo}/releases/latest`);
 if(release?.draft!==false||release?.prerelease!==false||typeof release?.tag_name!=='string'||!release.tag_name.trim())throw Error('No valid published stable upstream release is available');
 return release as {tag_name:string};
}
async function resolveTag(api:SkillFreshnessApi,repo:string,tag:string):Promise<string>{
 const refs=await api.request(`/repos/${repo}/git/matching-refs/tags/${encodeURIComponent(tag)}`);
 if(!Array.isArray(refs))throw Error('Malformed GitHub tag response');
 const ref=refs.find((item:any)=>item.ref===`refs/tags/${tag}`);if(!ref)throw Error(`Stable release tag ${tag} is missing`);
 let object=ref.object as {type:string;sha:string};
 for(let depth=0;object.type==='tag'&&depth<8;depth++){
  const annotated=await api.request(`/repos/${repo}/git/tags/${object.sha}`);if(!annotated?.object?.sha||!annotated.object.type)throw Error('Malformed annotated tag response');object=annotated.object;
 }
 if(object.type!=='commit'||!/^[a-f0-9]{40}$/i.test(object.sha))throw Error('Release tag did not resolve to an immutable commit');return object.sha;
}
async function snapshot(api:SkillFreshnessApi,repo:string,commit:string,root:string,depth:CatalogDepth):Promise<SkillSnapshot>{
 const tree=validTree(await api.request(`/repos/${repo}/git/trees/${commit}?recursive=1`)),prefix=root?root.replace(/\/$/,'')+'/':'';
 const grouped=new Map<string,Map<string,string>>();
 for(const entry of tree){
  if(entry.type!=='blob'||!entry.path.startsWith(prefix))continue;
  const path=entry.path.slice(prefix.length).split('/');
  if(path.length<=depth)continue;
  const directory=path.slice(0,depth).join('/');
  let files=grouped.get(directory);
  if(!files){files=new Map();grouped.set(directory,files);}
  files.set(path.slice(depth).join('/'),entry.sha);
 }
 const roots=new Map<string,string>(),files=new Map<string,Record<string,string>>();
 for(const [directory,entries] of grouped){
  if(!entries.has('SKILL.md'))continue;
  const skill=directory.split('/').at(-1)!;
  if(roots.has(skill))throw Error('Ambiguous upstream skill roots for '+skill);
  roots.set(skill,prefix+directory);
  files.set(skill,Object.fromEntries(entries));
 }
 const catalog=sorted([...roots.keys()]);if(!catalog.length)throw Error('GitHub returned no complete skill catalog');
 return {revision:commit,files:Object.fromEntries(files),catalog,roots:Object.fromEntries(roots)};
}
export async function inspectUpstream(options:{repo?:string;skillsRoot?:string;catalogDepth?:CatalogDepth;pin:string;manifestPath:string;fetcher?:SkillFreshnessApi;timeoutMs?:number}):Promise<{baseline:SkillSnapshot;latest:SkillSnapshot;release:string;provenance:Record<string,string>;baselineProvenance:Record<string,string>;relationship:'same'|'release-behind-pin'|'release-ahead'|'diverged';isCurrent:()=>Promise<boolean>}>{
 const repo=options.repo??'mattpocock/skills',root=options.skillsRoot??'.github/skills',depth=options.catalogDepth??1,api=withDeadline(options.fetcher??github(options.timeoutMs),60_000);
 if(!/^[\w.-]+\/[\w.-]+$/.test(repo)||root.split('/').some(x=>!x||x==='..'||x==='.')||!/^([a-f0-9]{40})$/i.test(options.pin))throw Error('Invalid pinned upstream mapping');
 const stable=await latestStableRelease(api,repo);
 const commit=await resolveTag(api,repo,stable.tag_name),[baseline,latest,baseLicense,license,comparison]=await Promise.all([
  snapshot(api,repo,options.pin,root,depth),snapshot(api,repo,commit,root,depth),api.request(`/repos/${repo}/contents/LICENSE?ref=${options.pin}`),api.request(`/repos/${repo}/contents/LICENSE?ref=${commit}`),api.request(`/repos/${repo}/compare/${options.pin}...${commit}`)]);
 if(!Array.isArray(baseline.catalog)||!Array.isArray(latest.catalog))throw Error('Incomplete upstream skill catalog');
 if(license?.type!=='file'||typeof license.sha!=='string'||!/^[a-f0-9]{40}$/i.test(license.sha)
  ||baseLicense?.type!=='file'||typeof baseLicense.sha!=='string'||!/^[a-f0-9]{40}$/i.test(baseLicense.sha))
  throw Error('Upstream license provenance is unavailable or malformed');
 const manifest=JSON.parse(readFileSync(options.manifestPath,'utf8')) as {skills:Record<string,{path:string;blob:string}[]>};
 if(!manifest.skills||Object.keys(manifest.skills).length===0)throw Error('Invalid local skill source mapping');
 const relationship=comparison?.status==='identical'?'same':comparison?.status==='behind'?'release-behind-pin':comparison?.status==='ahead'?'release-ahead':comparison?.status==='diverged'?'diverged':undefined;
 if(!relationship)throw Error('Malformed commit relationship response');
 return {baseline,latest,release:stable.tag_name,provenance:{LICENSE:license.sha},baselineProvenance:{LICENSE:baseLicense.sha},relationship,
  isCurrent:async()=>{const current=await latestStableRelease(api,repo);return await resolveTag(api,repo,current.tag_name)===commit;}};
}

export function selectedSkillFiles(manifestPath:string,bundleRoot:string):Record<string,Record<string,string>>{
 let manifest:{revision?:unknown;license?:unknown;readme?:unknown;skills?:unknown};
 try{manifest=JSON.parse(readFileSync(manifestPath,'utf8')) as typeof manifest;}catch(error){throw new LocalBundleError('Invalid local skill manifest: '+String(error));}
 if(!manifest||typeof manifest!=='object'||typeof manifest.revision!=='string'||! /^[a-f0-9]{40}$/i.test(manifest.revision)
  ||!manifest.skills||typeof manifest.skills!=='object'||Array.isArray(manifest.skills)||!Object.keys(manifest.skills).length)
  throw new LocalBundleError('Invalid local skill manifest');
 const skills=manifest.skills as Record<string,unknown>;
 const selected:Record<string,Record<string,string>>={};
 for(const [name,entries] of Object.entries(skills)){if(!/^[^./\\]+$/.test(name)||!Array.isArray(entries)
   ||!entries.every(entry=>!!entry&&typeof entry==='object'&&!Array.isArray(entry)&&typeof (entry as {path?:unknown}).path==='string'&&typeof (entry as {blob?:unknown}).blob==='string')
   ||!entries.some(entry=>(entry as {path:string}).path==='SKILL.md'))throw new LocalBundleError(`Invalid local skill mapping: ${name}`);
   const paths=new Set<string>();
  selected[name]={};for(const item of entries){const entry=item as {path:string;blob:string};if(!entry.path||entry.path.includes('..')||entry.path.includes('\\')||!/^[a-f0-9]{40}$/i.test(entry.blob))throw new LocalBundleError(`Invalid local skill source mapping: ${name}`);
    if(entry.path.split('/').some(part=>!part||part==='.'||part==='..')||paths.has(entry.path))throw new LocalBundleError(`Invalid or duplicate local skill path: ${name}/${entry.path}`);paths.add(entry.path);
   const path=join(bundleRoot,pocockSkillsDirectory,name,entry.path);let content:string;
   try{content=readFileSync(path,'utf8').replaceAll('\r\n','\n');}catch(error){throw new LocalBundleError(`Locally invalid pinned skill file: ${name}/${entry.path} (${String(error)})`);}
   const bytes=Buffer.from(content);
   const actual=createSha1('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');if(actual!==entry.blob)throw new LocalBundleError(`Locally invalid pinned skill file: ${name}/${entry.path}`);
   selected[name]![entry.path]=entry.blob;}
 }
 let licenseText:string;try{licenseText=readFileSync(join(bundleRoot,pocockSkillsDirectory,'LICENSE'),'utf8').replaceAll('\r\n','\n');}catch(error){throw new LocalBundleError('Locally invalid pinned Matt Pocock license: '+String(error));}
 const licenseBytes=Buffer.from(licenseText);
 if(!manifest.license||createSha1('sha1').update(`blob ${licenseBytes.length}\0`).update(licenseBytes).digest('hex')!==manifest.license)throw new LocalBundleError('Locally invalid pinned Matt Pocock license');
 let attribution:string;try{attribution=readFileSync(join(bundleRoot,pocockSkillsDirectory,'README.md'),'utf8').replaceAll('\r\n','\n');}catch(error){throw new LocalBundleError('Locally invalid Matt Pocock attribution: '+String(error));}
 const attributionBytes=Buffer.from(attribution);if(!manifest.readme||createSha1('sha1').update(`blob ${attributionBytes.length}\0`).update(attributionBytes).digest('hex')!==manifest.readme)throw new LocalBundleError('Locally invalid Matt Pocock attribution');
 return selected;
}

type NoticeKind={kind:'availability';status:'unavailable'|'local-invalid'}|{kind:'change';changeSet:string};
type State={bundle:string;completedCheckToken?:string;lastSuccess?:SkillFreshnessReport;lastAvailability?:string;availabilityNotice?:string;notifiedAvailability?:string;notifiedChangeSet?:string;notifiedChangeSets?:string[];noticeRetryAfter?:number;noticeRetryIdentity?:string;pendingNotice?:{token:string;kind:NoticeKind;createdAt:number;message:string};report?:SkillFreshnessReport};
export async function runSkillFreshness(stateDirectory:string,root:string,now=()=>new Date(),fetcher?:SkillFreshnessApi):Promise<SkillFreshnessReport>{
 const manifestPath=join(root,pocockSkillsDirectory,'bundle.json');mkdirSync(stateDirectory,{recursive:true});
 const requestedIdentity=skillBundleIdentity(root)??sha('missing local Matt Pocock bundle manifest'),file=join(stateDirectory,'freshness.json');
 const ownerAtEntry=readCheckOwner(stateDirectory),stateAtEntry=readState(file),overlappingOwner=ownerAtEntry?.bundleIdentity===requestedIdentity&&stateAtEntry.completedCheckToken!==ownerAtEntry.token?ownerAtEntry:undefined;
 const lock=acquireStateLock(stateDirectory);
 if(!lock){const reused=await reuseEquivalentCheck(stateDirectory,root,requestedIdentity,overlappingOwner);if(reused)return reused;
  return {status:'checking',checkedAt:now().toISOString(),pin:'unknown',bundleIdentity:requestedIdentity,baseline:'unknown',changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null,error:'A freshness check or notification owns the shared state; retry after it releases the writer'};}
 let checkOwner:CheckOwner|undefined;
 let revision='unknown',identity=requestedIdentity;
 try{
 checkOwner=beginCheck(stateDirectory,requestedIdentity,now);
 let raw:string;try{raw=readFileSync(manifestPath,'utf8');}catch(error){if(error&&typeof error==='object'&&'code'in error&&error.code==='ENOENT')throw new LocalBundleError('Missing local skill manifest: '+String(error));throw error;}let parsed:unknown;try{parsed=JSON.parse(raw);}catch(error){throw new LocalBundleError('Invalid local skill manifest: '+String(error));}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new LocalBundleError('Invalid local skill manifest shape');
  const manifest=parsed as {revision?:unknown;license?:unknown;readme?:unknown;upstream?:{root?:unknown;catalogDepth?:unknown}};if(typeof manifest.revision!=='string'||!/^[a-f0-9]{40}$/i.test(manifest.revision))throw new LocalBundleError('Invalid local skill manifest revision');
  const bundleIdentity=requestedIdentity,bundle=manifest as {revision:string;license:string;readme:string};
  revision=bundle.revision;identity=bundleIdentity;
  const loaded=readState(file),compatible=loaded.bundle===bundleIdentity,old=compatible?loaded:{bundle:bundleIdentity,lastSuccess:loaded.lastSuccess},selected=selectedSkillFiles(manifestPath,root);
  if(!compatible)writeState(file,{...old,bundle:bundleIdentity,report:{status:'checking',checkedAt:now().toISOString(),pin:bundle.revision,bundleIdentity,baseline:bundle.revision,changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null}});
  const mapping=manifest.upstream;
  if(mapping!==undefined&&(!mapping||typeof mapping.root!=='string'||mapping.root.split('/').some(part=>!part||part==='.'||part==='..')
   ||mapping.catalogDepth!==1&&mapping.catalogDepth!==2))throw new LocalBundleError('Invalid upstream skill catalog mapping');
  const upstream=await inspectUpstream({pin:bundle.revision,manifestPath,skillsRoot:mapping?.root as string|undefined,
   catalogDepth:mapping?.catalogDepth as CatalogDepth|undefined,fetcher});
  for(const [skill,files] of Object.entries(selected)){
   const upstreamFiles=upstream.baseline.files[skill];
   if(!upstreamFiles||Object.keys(files).sort().join('\0')!==Object.keys(upstreamFiles).sort().join('\0')
     ||Object.entries(files).some(([path,blob])=>upstreamFiles[path]!==blob))throw new LocalBundleError(`Invalid or incomplete pinned source mapping for ${skill}`);
  }
  if(manifest.license!==upstream.baselineProvenance.LICENSE)throw new LocalBundleError('Invalid local Matt Pocock license provenance mapping');
  const report=evaluateSkillFreshness({pin:bundle.revision,selected,baseline:upstream.baseline,latest:upstream.latest,provenance:upstream.baselineProvenance,latestProvenance:upstream.provenance});
  report.release=upstream.release;report.commit=upstream.latest.revision;report.relationship=upstream.relationship;
  report.bundleIdentity=bundleIdentity;report.sourceIdentities={baseline:upstream.baseline.files,release:upstream.latest.files,
   baselineRoots:upstream.baseline.roots,releaseRoots:upstream.latest.roots,baselineProvenance:upstream.baselineProvenance,
   releaseProvenance:upstream.provenance,localAttribution:{LICENSE:bundle.license,README:bundle.readme}};
  if(upstream.relationship==='release-behind-pin'&&report.status==='changes')report.status='installed-newer';
  if(!await upstream.isCurrent()){
   if(!bundleIsCurrent(root,bundleIdentity))return discardedReport(now,revision,bundleIdentity,'The local skill bundle changed during this check; its result was discarded.');
   const stale:SkillFreshnessReport={...report,status:'unavailable',error:'The latest stable release changed during this check; its stale findings were discarded.',...(old.lastSuccess?{lastSuccess:{checkedAt:old.lastSuccess.checkedAt,report:old.lastSuccess}}:{})};
   writeState(file,{...old,bundle:bundleIdentity,completedCheckToken:checkOwner.token,lastAvailability:'unavailable',availabilityNotice:old.lastAvailability==='unavailable'?old.availabilityNotice??randomUUID():randomUUID(),report:stale});return stale;
  }
  if(!bundleIsCurrent(root,bundleIdentity))return discardedReport(now,revision,bundleIdentity,'The local skill bundle changed during this check; its result was discarded.');
  const state:State={...old,bundle:bundleIdentity,completedCheckToken:checkOwner.token,lastSuccess:report,lastAvailability:'available',notifiedAvailability:'available',report};writeState(file,state);return report;
 }catch(error){
  if(identity&&!bundleIsCurrent(root,identity))return discardedReport(now,revision,identity,'The local skill bundle changed during this check; its result was discarded.');
  const file=join(stateDirectory,'freshness.json'),loaded=readState(file),old=loaded.bundle===identity?loaded:{bundle:identity,lastSuccess:loaded.lastSuccess},local=error instanceof LocalBundleError;
  const report:SkillFreshnessReport={status:local?'local-invalid':'unavailable',checkedAt:now().toISOString(),pin:revision,bundleIdentity:identity||undefined,baseline:revision,changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null,error:String(error),...(old.lastSuccess?{lastSuccess:{checkedAt:old.lastSuccess.checkedAt,report:old.lastSuccess}}:{})};
  const availability=local?'invalid':'unavailable';
  writeState(file,{...old,bundle:identity,completedCheckToken:checkOwner?.token,lastAvailability:availability,availabilityNotice:old.lastAvailability===availability?old.availabilityNotice??randomUUID():randomUUID(),report});return report;
 }finally{try{if(checkOwner)finishCheck(stateDirectory,checkOwner);}finally{releaseStateLock(lock);}}
}
function readState(file:string):State{try{return JSON.parse(readFileSync(file,'utf8')) as State;}catch{return {bundle:''};}}
function writeState(file:string,state:State){const temp=`${file}.${process.pid}.tmp`;writeFileSync(temp,JSON.stringify(state,null,2));renameSync(temp,file);}

export async function deliverSkillFreshnessNotice(stateDirectory:string,log:(message:string,noticeIdentity:string)=>Promise<unknown>,currentBundleIdentity?:string):Promise<boolean>{
 const file=join(stateDirectory,'freshness.json'),lock=acquireStateLock(stateDirectory);if(!lock)return false;
 let retryIdentity:string|undefined;
 try{const state=readState(file),report=state.report;if(!report||currentBundleIdentity&&(state.bundle!==currentBundleIdentity||report.bundleIdentity!==currentBundleIdentity))return false;
  if(state.pendingNotice&&Date.now()-state.pendingNotice.createdAt<60_000)return false;
  const notice=noticeFor(state,currentBundleIdentity);if(!notice)return false;retryIdentity=notice.identity;
  const retryKey=`${stateDirectory}\0${notice.identity}`;if((failedNoticeRetry.get(retryKey)??0)>Date.now())return false;
  if(state.noticeRetryIdentity===notice.identity&&state.noticeRetryAfter&&Date.now()<state.noticeRetryAfter)return false;
  try{const acknowledgement=await log(notice.message,notice.identity);
   if(acknowledgement===false||acknowledgement&&typeof acknowledgement==='object'&&'success'in acknowledgement&&acknowledgement.success===false)
    throw Error('Native notification delivery was not acknowledged');
   writeState(file,acknowledgedState(state,notice.kind));failedNoticeRetry.delete(retryKey);return true;
  }catch{const retryAt=Date.now()+60_000;try{writeState(file,{...state,noticeRetryAfter:retryAt,noticeRetryIdentity:notice.identity});}catch(error){failedNoticeRetry.set(retryKey,retryAt);throw error;}return false;}
 }catch(error){if(retryIdentity)failedNoticeRetry.set(`${stateDirectory}\0${retryIdentity}`,Date.now()+60_000);throw error;
 }finally{releaseStateLock(lock);}
}
export type SkillFreshnessNoticeClaim={token:string;message:string};
export function claimSkillFreshnessNotice(stateDirectory:string):SkillFreshnessNoticeClaim|undefined{
 const file=join(stateDirectory,'freshness.json'),lock=acquireStateLock(stateDirectory);if(!lock)return;
 try{const state=readState(file);if(state.pendingNotice&&Date.now()-state.pendingNotice.createdAt<60_000)return;
  const notice=noticeFor(state);if(!notice)return;
  const token=randomUUID();writeState(file,{...state,pendingNotice:{token,kind:notice.kind,createdAt:Date.now(),message:notice.message}});return {token,message:notice.message};
 }finally{releaseStateLock(lock);}
}
export function acknowledgeSkillFreshnessNotice(stateDirectory:string,token:string):boolean{
 const file=join(stateDirectory,'freshness.json'),lock=acquireStateLock(stateDirectory);if(!lock)return false;
 try{const state=readState(file),pending=state.pendingNotice;if(!pending||pending.token!==token)return false;
  writeState(file,acknowledgedState(state,pending.kind));return true;
 }finally{releaseStateLock(lock);}
}
export function releaseSkillFreshnessNotice(stateDirectory:string,token:string):void{
 const file=join(stateDirectory,'freshness.json'),lock=acquireStateLock(stateDirectory);if(!lock)return;
 try{const state=readState(file);if(state.pendingNotice?.token===token)writeState(file,{...state,pendingNotice:undefined});}finally{releaseStateLock(lock);}
}
function noticeFor(state:State,currentBundleIdentity?:string):{kind:NoticeKind;message:string;identity:string}|undefined{
 const report=state.report;if(!report)return;
 if(currentBundleIdentity&&(state.bundle!==currentBundleIdentity||report.bundleIdentity!==currentBundleIdentity))return;
 if((report.status==='unavailable'||report.status==='local-invalid')&&state.notifiedAvailability!==report.status){
  const kind:NoticeKind={kind:'availability',status:report.status};return {kind,identity:sha(JSON.stringify({bundle:state.bundle,kind,transition:state.availabilityNotice})),message:report.status==='local-invalid'?'The local Matt Pocock skill bundle is missing or modified. Existing pinned-file integrity checks remain active; see the retained freshness report.':'Matt Pocock skill freshness is currently unavailable. Startup continues with the pinned bundle; the last successful report and its age are retained.'};
 }
 if(report.status==='changes'&&report.changeSet&&!state.notifiedChangeSets?.includes(report.changeSet)&&state.notifiedChangeSet!==report.changeSet){
  const kind:NoticeKind={kind:'change',changeSet:report.changeSet};return {kind,identity:sha(JSON.stringify({bundle:state.bundle,baseline:report.baseline,kind})),message:`Matt Pocock skill changes found (${report.changed.length} bundled file changes, ${report.addedSkills.length} new skills, ${report.removedSkills.length} removed skills, ${report.movedSkills?.length??0} moved skills, ${report.changedProvenance.length} provenance changes). Ask the Orchestrator for the complete deterministic report.`};}
}
function acknowledgedState(state:State,kind:NoticeKind):State{
 const acknowledged:State={...state,pendingNotice:undefined,noticeRetryAfter:undefined,noticeRetryIdentity:undefined};if(kind.kind==='availability')acknowledged.notifiedAvailability=kind.status;
 else{acknowledged.notifiedChangeSet=kind.changeSet;acknowledged.notifiedChangeSets=[...new Set([...(state.notifiedChangeSets??[]),kind.changeSet])];}
 return acknowledged;
}

export function shouldStartSkillFreshnessCheck(command:string,args:string[]):boolean{
 return command==='chat'&&!args.includes('--internal-runner');
}
export function startSkillFreshnessCheck(stateDirectory:string,root:string,fetcher?:SkillFreshnessApi):Promise<void>{
 return (async()=>{const deadline=Date.now()+120_000;while(Date.now()<deadline){const report=await runSkillFreshness(stateDirectory,root,()=>new Date(),fetcher);if(report.status!=='checking')return;await delay(500);}})()
  .catch(error=>console.error('Skill freshness check failed:',String(error)));
}
export function launchSkillFreshnessCheck(cli:string,factoryState:string,root:string):void{
 const args=[cli,'skill-freshness-check','--state',factoryState];
 // A detached child still inherits the Herdr PTY's Windows Job Object.
 // Give a bounded check its own Core lifetime and remove its record on exit.
 const localAppData=process.env.LOCALAPPDATA;
 const core=process.platform==='win32'&&process.env.HC_TERMINAL_ID?
  process.env.HERDR_CORE_PATH??(localAppData?defaultHerdrCorePath():'hc'):undefined;
 const launch=core?['run','--bg','--no-parent','--no-notify','--rm','--cwd',root,'--label','factory-maintenance=skill-freshness','--',
  process.execPath,'--input-type=module','-e',
  (localAppData?`process.env.LOCALAPPDATA=${JSON.stringify(localAppData)};`:'delete process.env.LOCALAPPDATA;')
    +`await import(${JSON.stringify(pathToFileURL(cli).href)});`,...args]:args;
 const child=spawn(core??process.execPath,launch,{
  cwd:root,detached:true,stdio:'ignore',windowsHide:true,
 });
 child.once('error',error=>console.error('Skill freshness launch failed:',String(error)));
 child.unref();
}
const installedRoot=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../':'../../',import.meta.url));
export function skillFreshnessDirectory(factoryState:string,root=installedRoot):string{
 const install=realpathSync(root),identity=sha(process.platform==='win32'?install.toLowerCase():install).slice(0,32);
 const state=process.env.LOCALAPPDATA?factoryHome(process.env.LOCALAPPDATA):factoryState;
 return join(state,'skill-freshness',identity);
}
export async function checkAndNotifySkillFreshness(factoryState:string,root:string):Promise<void>{
 const directory=skillFreshnessDirectory(factoryState,root);
 await startSkillFreshnessCheck(directory,root);
 try{
  if(process.platform==='win32'){
   const {showWindowsFreshnessNotice}=await import('./windows-freshness-notice.ts');
   await deliverSkillFreshnessNotice(directory,(message,id)=>showWindowsFreshnessNotice(directory,message,id),skillBundleIdentity(root));
  }
 }catch(error){console.error('Skill freshness notification failed:',String(error));}
}
export function retainedSkillFreshness(factoryState:string,identity=currentSkillBundleIdentity()){
 const state=readState(join(skillFreshnessDirectory(factoryState),'freshness.json'));
 const report=state.bundle===identity&&state.report?.bundleIdentity===identity?state.report:undefined;
 const lastSuccess=state.lastSuccess;
 return {status:report?.status??'unchecked',report,lastSuccess,
  lastSuccessAgeMs:lastSuccess?Math.max(0,Date.now()-Date.parse(lastSuccess.checkedAt)):undefined};
}
export function skillBundleIdentity(root:string):string|undefined{
 const manifestPath=join(root,pocockSkillsDirectory,'bundle.json');let raw:string;
 try{raw=readFileSync(manifestPath,'utf8');}catch{return sha('missing local Matt Pocock bundle manifest');}
 let manifest:{skills?:Record<string,{path:string;blob:string}[]>};try{const parsed=JSON.parse(raw);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return sha(raw);manifest=parsed as typeof manifest;}catch{return sha(raw);}
 const observed:{path:string;identity:string}[]=[];
 for(const [skill,entries] of Object.entries(manifest.skills??{}))for(const entry of Array.isArray(entries)?entries:[]){
  if(!/^[^./\\]+$/.test(skill)||typeof entry?.path!=='string'||entry.path.includes('\\')||entry.path.split('/').some(part=>!part||part==='.'||part==='..')){observed.push({path:`${skill}/<invalid>`,identity:'invalid'});continue;}
  const path=join(root,pocockSkillsDirectory,skill,entry.path);try{observed.push({path:`${skill}/${entry.path}`,identity:sha(readFileSync(path))});}catch{observed.push({path:`${skill}/${entry.path}`,identity:'missing'});}
 }
 for(const file of ['LICENSE','README.md']){const path=join(root,pocockSkillsDirectory,file);try{observed.push({path:file,identity:sha(readFileSync(path))});}catch{observed.push({path:file,identity:'missing'});}}
 return sha(JSON.stringify({manifest:raw,observed:observed.sort((a,b)=>a.path.localeCompare(b.path,'en'))}));
}
export function currentSkillBundleIdentity():string|undefined{return skillBundleIdentity(installedRoot);}
function bundleIsCurrent(root:string,expected:string):boolean{return skillBundleIdentity(root)===expected;}
function discardedReport(now:()=>Date,revision:string,identity:string,error:string):SkillFreshnessReport{return {status:'unavailable',checkedAt:now().toISOString(),pin:revision,bundleIdentity:identity||undefined,baseline:revision,changed:[],addedSkills:[],removedSkills:[],changedProvenance:[],changeSet:null,error};}
type StateLock={database:DatabaseSync};
type CheckOwner={token:string;bundleIdentity:string;pid:number;identity:string;startedAt:string};
const failedNoticeRetry=new Map<string,number>();
function checkOwnerPath(directory:string){return join(directory,'freshness-check.json');}
function readCheckOwner(directory:string):CheckOwner|undefined{
 try{const value=JSON.parse(readFileSync(checkOwnerPath(directory),'utf8')) as CheckOwner;
  if(typeof value.token!=='string'||typeof value.bundleIdentity!=='string'||!Number.isSafeInteger(value.pid)||typeof value.identity!=='string'
   ||!/^[0-9]+$/.test(value.identity)||!Number.isFinite(Date.parse(value.startedAt)))return;
  return value;
 }catch{return;}
}
function beginCheck(directory:string,bundleIdentity:string,now:()=>Date):CheckOwner{
 const path=checkOwnerPath(directory),prior=readCheckOwner(directory);
 if(prior){
  // Acquiring this SQLite writer proves the prior check no longer owns execution, even if its foreground remains alive.
  const current=readCheckOwner(directory);if(current?.token===prior.token&&current.pid===prior.pid&&current.identity===prior.identity)rmSync(path,{force:true});
 }
 const processOwner=processIdentity(process.pid);if(!processOwner)throw Error('Could not establish freshness check process identity');
 const owner:CheckOwner={token:randomUUID(),bundleIdentity,pid:process.pid,identity:processOwner,startedAt:now().toISOString()};
 const temp=`${path}.${owner.token}.tmp`;writeFileSync(temp,JSON.stringify(owner),{flag:'wx'});
 try{renameSync(temp,path);}finally{rmSync(temp,{force:true});}
 return owner;
}
function finishCheck(directory:string,owner:CheckOwner){
 const current=readCheckOwner(directory);if(current?.token===owner.token&&current.pid===owner.pid&&current.identity===owner.identity)rmSync(checkOwnerPath(directory),{force:true});
}
async function reuseEquivalentCheck(directory:string,root:string,bundleIdentity:string,owner:CheckOwner|undefined):Promise<SkillFreshnessReport|undefined>{
 if(!owner||owner.bundleIdentity!==bundleIdentity)return;
 const completed=():SkillFreshnessReport|undefined=>{const state=readState(join(directory,'freshness.json')),report=state.report;
  if(state.bundle===bundleIdentity&&state.completedCheckToken===owner.token&&report?.bundleIdentity===bundleIdentity&&report.status!=='checking'&&skillBundleIdentity(root)===bundleIdentity)return report;};
 if(processIdentity(owner.pid)!==owner.identity)return completed();
 const deadline=Date.now()+120_000;
 while(Date.now()<deadline){
  await delay(50);const terminal=completed();if(terminal)return terminal;const current=readCheckOwner(directory);
  if(current?.token!==owner.token){
   if(skillBundleIdentity(root)!==bundleIdentity)return;
   const state=readState(join(directory,'freshness.json')),report=state.report;
   if(state.bundle===bundleIdentity&&state.completedCheckToken===owner.token&&report?.bundleIdentity===bundleIdentity&&report.status!=='checking')return report;
   return;
  }
  if(processIdentity(owner.pid)!==owner.identity)return completed();
 }
 return;
}
function acquireStateLock(directory:string):StateLock|undefined{
 try{mkdirSync(directory,{recursive:true});}catch{return;}
 let database:DatabaseSync|undefined;
 try{database=new DatabaseSync(join(directory,'freshness-lock.sqlite'));database.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE;');return {database};}
 catch{try{database?.close();}catch{}return;}
}
function releaseStateLock(lock:StateLock){
 try{lock.database.exec('COMMIT;');}catch{}finally{try{lock.database.close();}catch{}}
}
