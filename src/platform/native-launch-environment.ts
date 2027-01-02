import {accessSync,constants,existsSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {delimiter,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {canonicalPath} from './path-identity.ts';
import {redactCredentials} from './report-output.ts';

// Settings/cache/tool locations and existing CLI flags only. Never serialize tokens or the full caller environment.
const names=['CODEX_HOME','COPILOT_HOME','CLAUDE_CONFIG_DIR','LOCALAPPDATA','APPDATA','PATH','COPILOT_EXECUTABLE','GH_EXECUTABLE','COPILOT_CLI_VERSION','COPILOT_AUTO_UPDATE',
 'HERDR_CORE_PATH','HERDR_APP_PATH','HERDR_FACTORY_AUTO_UPDATE','HERDR_FACTORY_MODEL','HERDR_FACTORY_REASONING_EFFORT','HERDR_FACTORY_COLOR',
 'HERDR_FACTORY_CHECK_OWNER','CBM_CACHE_DIR','CBM_RUNTIME_DIR','TEMPORAL_CLI'];
// Settings that 1.5.1 removed. A value left in the environment or in a 1.5.0 record is ignored, and it is never passed on.
// A record still names them as unset, because 1.5.0 refuses one without them when the owner goes back to it.
const retiredSettings=['CRUCIBLE_MACHINE_LEASES','CRUCIBLE_READ_GUARD'];
// The long verification slot count must reach the slot helper each check worker starts, or Core-launched checks use the processor default.
const verificationSlotsSetting='HERDR_FACTORY_VERIFICATION_SLOTS';
// Turning dashboard autostart off must also reach a Core-launched worker, which otherwise starts its own dashboard.
const dashboardSetting='HERDR_FACTORY_DASHBOARD';
// Host settings, not worker identities: a CLI shell without them still matches the Runner.
const hostSettings=[verificationSlotsSetting,dashboardSetting];
const installationNames=['CRUCIBLE_CONFIG','CRUCIBLE_DEFAULT_STATE','CRUCIBLE_DASHBOARD_PORT','CRUCIBLE_DASHBOARD_STATE','HERDR_TEMPORAL_UI',
 'CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY',...retiredSettings,...hostSettings];
// Settings added after workers were first recorded; an older record without them still restarts with the setting unset.
const laterSettings=new Set(['PATHEXT',...hostSettings]);
const optionalSettings=new Set([...laterSettings,...retiredSettings]);
// Only the dashboard reads these: which state gets the configured port, and where its Temporal links point. They are passed on and
// recorded, but neither chooses a binary or a policy, so a command without them still matches the worker (#1367).
const uncomparedSettings=new Set([...retiredSettings,'CRUCIBLE_DASHBOARD_STATE','HERDR_TEMPORAL_UI']);
const clearedNames=[...names,...installationNames];
const directories=new Set(['CODEX_HOME','COPILOT_HOME','CLAUDE_CONFIG_DIR','LOCALAPPDATA','APPDATA','CBM_CACHE_DIR','CBM_RUNTIME_DIR',
 'CRUCIBLE_CONFIG','CRUCIBLE_DEFAULT_STATE','CRUCIBLE_DASHBOARD_STATE','CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY']);

function nativeEnvironmentValue(environment:NodeJS.ProcessEnv,name:string):string|undefined{
 if(retiredSettings.includes(name))return;
 const key=Object.keys(environment).sort().find(key=>key.toUpperCase()===name);
 return key===undefined?undefined:environment[key];
}

/** A Linux Core terminal does not get the caller's variables: without this a launch there would use another job directory. */
const linuxJobOverride=(environment:NodeJS.ProcessEnv):Record<string,string>=>{
 const jobs=process.platform==='linux'&&environment.CRUCIBLE_LINUX_JOB_DIRECTORY;
 return jobs?{CRUCIBLE_LINUX_JOB_DIRECTORY:resolve(jobs)}:{};
};

/** The settings writeNativeLaunch restores in an invocation, for a probe that must see the same environment. */
export function nativeProbeEnvironment(environment:NodeJS.ProcessEnv=process.env):Record<string,string|null>{
 return {...nativeLaunchEnvironment(environment),PATHEXT:nativeEnvironmentValue(environment,'PATHEXT')??null,...linuxJobOverride(environment)};
}

export function completeNativeLaunchEnvironment(environment:NodeJS.ProcessEnv=process.env):Record<string,string|null>{
 return Object.fromEntries([...clearedNames,'PATHEXT'].map(name=>{
  const value=nativeEnvironmentValue(environment,name);
  return [name,value===undefined?null:directories.has(name)?resolve(value):value];
 }));
}

export function hasCompleteNativeLaunchEnvironment(environment?:Record<string,string|null>):environment is Record<string,string|null>{
 return !!environment&&[...clearedNames,'PATHEXT'].every(name=>!Object.hasOwn(environment,name)&&optionalSettings.has(name)||
  Object.hasOwn(environment,name)&&(environment[name]===null||typeof environment[name]==='string'));
}

export function nativeLaunchEnvironment(environment:NodeJS.ProcessEnv=process.env):Record<string,string|null>{
 const selected=completeNativeLaunchEnvironment(environment);
 delete selected.PATHEXT;
 for(const name of installationNames)if(selected[name]===null)delete selected[name];
 return selected;
}

function fingerprintSettings(environment:NodeJS.ProcessEnv){
 const selected=nativeLaunchEnvironment(environment);
 // Absent overrides keep the identity of workers recorded before these settings were transported.
 if(selected.CLAUDE_CONFIG_DIR===null)delete selected.CLAUDE_CONFIG_DIR;
 if(selected.TEMPORAL_CLI===null)delete selected.TEMPORAL_CLI;
 for(const name of hostSettings)delete selected[name];
 return selected;
}

const launchTools=['node','git','codex','claude','npm'];
type LaunchSettings=Record<string,string|null|Record<string,string>>;
export interface LaunchIdentity {
 nativeEnvironment?:string;
 nativeLaunchSettings?:LaunchSettings;
 launchEnvironment?:Record<string,string|null>;
 state?:string;
}

function hashLaunchSettings(settings:LaunchSettings):string{
 return createHash('sha256').update(JSON.stringify(settings)).digest('hex');
}

function resolveLaunchTools(path:string|null|undefined,extensions:string|undefined,cwd:string):Record<string,string>|null{
 if(!path)return null;
 const windows=process.platform==='win32';
 const suffixes=windows?(extensions??'.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean):[''];
 const directories=new Set(path.split(delimiter).flatMap(entry=>{
  if(windows)entry=entry.replace(/^"(.*)"$/,'$1');
  if(!entry&&windows)return [];
  const directory=resolve(cwd,entry);
  return windows?[directory.toLowerCase()]:[directory];
 }));
 const resolved:Record<string,string>={};
 for(const tool of launchTools){
  const candidate=findLaunchTool(tool,directories,suffixes);
  if(candidate)resolved[tool]=canonicalPath(candidate);
 }
 return Object.keys(resolved).length?resolved:null;
}

function findLaunchTool(tool:string,directories:Set<string>,suffixes:string[]):string|undefined{
 for(const directory of directories)for(const suffix of suffixes){
  const candidate=resolve(directory,tool+suffix);
  try{
   if(!statSync(candidate,{throwIfNoEntry:false})?.isFile())continue;
   if(process.platform!=='win32')accessSync(candidate,constants.X_OK);
   return candidate;
  }catch{/* An inaccessible PATH entry cannot supply the tool. */}
 }
}

export function nativeLaunchIdentity(environment:NodeJS.ProcessEnv=process.env,cwd=process.cwd()){
 const selected=fingerprintSettings(environment);
 const nativeLaunchSettings:LaunchSettings={...selected,PATH:resolveLaunchTools(selected.PATH,nativeEnvironmentValue(environment,'PATHEXT'),cwd)};
 return {nativeEnvironment:hashLaunchSettings(nativeLaunchSettings),nativeLaunchSettings};
}

export function nativeLaunchMismatch(owner:LaunchIdentity,environment:NodeJS.ProcessEnv=process.env):string|undefined{
 const caller=nativeLaunchIdentity(environment);
 if(owner.nativeEnvironment===caller.nativeEnvironment)return;
 let worker=owner.nativeLaunchSettings;
 if(!worker){
  // Older owners recorded only the hash and, for managed workers, the captured launch settings.
  if(owner.nativeEnvironment===hashLaunchSettings(fingerprintSettings(environment)))return;
  if(owner.launchEnvironment){
   const capture=Object.fromEntries(Object.entries(owner.launchEnvironment).map(([name,value])=>[name,value??undefined]));
   if(owner.nativeEnvironment===hashLaunchSettings(fingerprintSettings(capture)))worker=nativeLaunchIdentity(capture,owner.state).nativeLaunchSettings;
  }
 }
 if(!worker){
  const setNames=Object.entries(completeNativeLaunchEnvironment(environment))
   .filter(([,value])=>value!==null).map(([name])=>name);
  return 'Restart the worker to compare launch environments. The current shell sets '+
   (setNames.length?setNames.join(', '):'none of the tracked launch variables')+'.';
 }
 const differences=[];
 for(const name of new Set([...Object.keys(worker),...Object.keys(caller.nativeLaunchSettings)])){
  if(uncomparedSettings.has(name))continue;
  const before=JSON.stringify(worker[name]??null),after=JSON.stringify(caller.nativeLaunchSettings[name]??null);
  if(before!==after)differences.push(`${name} (worker ${before}, caller ${after})`);
 }
 return differences.length?redactCredentials(differences.join('. ')):undefined;
}
/** Ordinary in-memory inheritance for a direct child, with relative native directories bound before cwd changes. */
export function nativeChildEnvironment(environment:NodeJS.ProcessEnv=process.env,
 selected=nativeLaunchEnvironment(environment)):NodeJS.ProcessEnv{
 const child={...environment};
 // A capture without PATHEXT or the slot count leaves the inherited value in place.
 const capturedNames=[...clearedNames,'PATHEXT'].filter(name=>!laterSettings.has(name)||Object.hasOwn(selected,name));
 for(const key of Object.keys(child))if(capturedNames.includes(key.toUpperCase()))delete child[key];
 for(const [name,value] of Object.entries(selected)){
  if(typeof value==='string'&&capturedNames.includes(name)&&!retiredSettings.includes(name))child[name]=value;
 }
 return child;
}

const retiredEntries=new RegExp(`,"(?:${retiredSettings.join('|')})":(?:null|"(?:[^"\\\\]|\\\\.)*")`,'g');

/** Herdr's service owns process creation; restore caller settings before importing factory code in that same process. */
export function writeNativeLaunch(file:string,entry:string,args:string[],environment:NodeJS.ProcessEnv=process.env,complete=false,
 /** The files an earlier start of the same program may name. */ entries:readonly string[]=[entry]):string{
 const selected={...(complete?completeNativeLaunchEnvironment(environment):{
  ...nativeLaunchEnvironment(environment),PATHEXT:nativeEnvironmentValue(environment,'PATHEXT')??null,
 }),...linuxJobOverride(environment)};
 const launcher=(captured:Record<string,string|null>,target=resolve(entry))=>`const environment=${JSON.stringify(captured)};
 for(const [name,value] of Object.entries(environment)){if(value===null)delete process.env[name];else process.env[name]=value;}
 process.argv=${JSON.stringify([process.execPath,target,...args])};await import(${JSON.stringify(pathToFileURL(target).href)});
`;
 const source=launcher(selected);
 if(existsSync(file)){
  // Launchers from 1.5.0 and older may set the retired settings, in either state.
  const known=(text:string)=>text.replace(retiredEntries,''),names=(captured:Record<string,string|null>)=>entries.map(name=>known(launcher(captured,resolve(name))));
  const retained=known(readFileSync(file,'utf8'));
  const legacy={...selected};delete legacy.PATHEXT;
  const oldest={...legacy};
  if(oldest.CLAUDE_CONFIG_DIR===null)delete oldest.CLAUDE_CONFIG_DIR;
  // A launcher written before the host settings were transported recovers when they are the only additions.
  // Its check keeps the slot count it inherited from Core; the slot helper still sees every slot that other checks hold.
  const beforeSlots=[selected,legacy,oldest].flatMap(capture=>[[verificationSlotsSetting],[dashboardSetting],hostSettings].map(omitted=>{
   const prior={...capture};for(const name of omitted)delete prior[name];return prior;}));
  if(!names(selected).includes(retained)&&(complete||![legacy,oldest,...beforeSlots].some(capture=>names(capture).includes(retained))))
   throw Error('Retained native launch environment changed; preserve it and create a fresh invocation');
 }else writeFileSync(file,source,{flag:'wx'});
 return file;
}
