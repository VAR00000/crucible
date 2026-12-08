import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {machineLeasesEnabled} from './machine-lease-settings.ts';
import {readGuardMode,readGuardSetting} from './mvp-read-guard-mode.ts';

// Settings/cache/tool locations and existing CLI flags only. Never serialize tokens or the full caller environment.
const names=['CODEX_HOME','COPILOT_HOME','CLAUDE_CONFIG_DIR','LOCALAPPDATA','APPDATA','PATH','COPILOT_EXECUTABLE','GH_EXECUTABLE','COPILOT_CLI_VERSION','COPILOT_AUTO_UPDATE',
 'HERDR_CORE_PATH','HERDR_APP_PATH','HERDR_FACTORY_AUTO_UPDATE','HERDR_FACTORY_MODEL','HERDR_FACTORY_REASONING_EFFORT','HERDR_FACTORY_COLOR',
 'HERDR_FACTORY_CHECK_OWNER','CBM_CACHE_DIR','CBM_RUNTIME_DIR','TEMPORAL_CLI'];
const machineLeasesSetting='CRUCIBLE_MACHINE_LEASES';
const installationNames=['CRUCIBLE_CONFIG','CRUCIBLE_DEFAULT_STATE','CRUCIBLE_DASHBOARD_PORT','CRUCIBLE_DASHBOARD_STATE','HERDR_TEMPORAL_UI',
 'CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY',machineLeasesSetting,readGuardSetting];
const clearedNames=[...names,...installationNames];
const directories=new Set(['CODEX_HOME','COPILOT_HOME','CLAUDE_CONFIG_DIR','LOCALAPPDATA','APPDATA','CBM_CACHE_DIR','CBM_RUNTIME_DIR',
 'CRUCIBLE_CONFIG','CRUCIBLE_DEFAULT_STATE','CRUCIBLE_DASHBOARD_STATE','CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY']);
const temporalNames=['HERDR_TEMPORAL_ADDRESS','HERDR_TEMPORAL_NAMESPACE',...installationNames];

function nativeEnvironmentValue(environment:NodeJS.ProcessEnv,name:string):string|undefined{
 const key=Object.keys(environment).sort().find(key=>key.toUpperCase()===name);
 return key===undefined?undefined:environment[key];
}

export function temporalNativeEnvironment(environment:NodeJS.ProcessEnv=process.env):Record<string,string|null>{
 const selected=nativeLaunchEnvironment(environment);
 return {...selected,...Object.fromEntries(temporalNames.map(name=>
  [name,nativeEnvironmentValue(environment,name)??null])),[machineLeasesSetting]:selected[machineLeasesSetting]??null};
}

export function restoreTemporalNativeEnvironment(environment:Record<string,string|null>):void{
 for(const name of [...names,...temporalNames]){
  const value=environment[name];
  if(value===null||(value===undefined&&(name==='TEMPORAL_CLI'||name===machineLeasesSetting||name===readGuardSetting)))delete process.env[name];
  else if(typeof value==='string')process.env[name]=value;
 }
}

export function completeNativeLaunchEnvironment(environment:NodeJS.ProcessEnv=process.env):Record<string,string|null>{
 return Object.fromEntries(clearedNames.map(name=>{
  const value=nativeEnvironmentValue(environment,name);
  return [name,value===undefined?null:directories.has(name)?resolve(value):value];
 }));
}

export function hasCompleteNativeLaunchEnvironment(environment?:Record<string,string|null>):environment is Record<string,string|null>{
 return !!environment&&clearedNames.every(name=>Object.hasOwn(environment,name)&&
  (environment[name]===null||typeof environment[name]==='string'));
}

export function nativeLaunchEnvironment(environment:NodeJS.ProcessEnv=process.env):Record<string,string|null>{
 const selected=completeNativeLaunchEnvironment(environment);
 for(const name of installationNames)if(selected[name]===null)delete selected[name];
 if(!machineLeasesEnabled(selected))delete selected[machineLeasesSetting];
 if(readGuardMode(selected)==='observe')delete selected[readGuardSetting];
 return selected;
}
export function nativeLaunchFingerprint(environment:NodeJS.ProcessEnv=process.env):string{
 const selected=nativeLaunchEnvironment(environment);
 // Absent overrides keep the identity of workers recorded before these settings were transported.
 if(selected.CLAUDE_CONFIG_DIR===null)delete selected.CLAUDE_CONFIG_DIR;
 if(selected.TEMPORAL_CLI===null)delete selected.TEMPORAL_CLI;
 return createHash('sha256').update(JSON.stringify(selected)).digest('hex');
}
/** Ordinary in-memory inheritance for a direct child, with relative native directories bound before cwd changes. */
export function nativeChildEnvironment(environment:NodeJS.ProcessEnv=process.env,
 selected=nativeLaunchEnvironment(environment)):NodeJS.ProcessEnv{
 const child={...environment};
 for(const key of Object.keys(child))if(clearedNames.includes(key.toUpperCase()))delete child[key];
 for(const [name,value] of Object.entries(selected)){
  if(typeof value==='string'&&clearedNames.includes(name))child[name]=value;
 }
 return child;
}

/** Herdr's service owns process creation; restore caller settings before importing factory code in that same process. */
export function writeNativeLaunch(file:string,entry:string,args:string[],environment:NodeJS.ProcessEnv=process.env,complete=false):string{
 const selected=complete?completeNativeLaunchEnvironment(environment):nativeLaunchEnvironment(environment);
 const target=resolve(entry),launcher=(captured:Record<string,string|null>)=>`const environment=${JSON.stringify(captured)};
 for(const [name,value] of Object.entries(environment)){if(value===null)delete process.env[name];else process.env[name]=value;}
 process.argv=${JSON.stringify([process.execPath,target,...args])};await import(${JSON.stringify(pathToFileURL(target).href)});
`;
 const prior=(capture:Record<string,string|null>)=>({...capture,[machineLeasesSetting]:capture[machineLeasesSetting]??null});
 const current=(capture:Record<string,string|null>)=>launcher({...prior(capture),[readGuardSetting]:capture[readGuardSetting]??null});
 const source=complete?launcher(selected):current(selected);
 if(existsSync(file)){
  const retained=readFileSync(file,'utf8');
  const compatible=(capture:Record<string,string|null>)=>retained===current(capture)||
   !Object.hasOwn(capture,readGuardSetting)&&(retained===launcher(prior(capture))||
    !Object.hasOwn(capture,machineLeasesSetting)&&retained===launcher(capture));
  const legacy={...selected};
  if(legacy.CLAUDE_CONFIG_DIR===null)delete legacy.CLAUDE_CONFIG_DIR;
  if(retained!==source&&(complete||!compatible(selected)&&(selected.CLAUDE_CONFIG_DIR!==null||!compatible(legacy))))
   throw Error('Retained native launch environment changed; preserve it and create a fresh invocation');
 }else writeFileSync(file,source,{flag:'wx'});
 return file;
}
