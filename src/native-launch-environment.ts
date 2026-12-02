import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';

// Settings/cache/tool locations and existing CLI flags only. Never serialize tokens or the full caller environment.
const names=['CODEX_HOME','COPILOT_HOME','LOCALAPPDATA','APPDATA','PATH','COPILOT_EXECUTABLE','GH_EXECUTABLE','COPILOT_CLI_VERSION','COPILOT_AUTO_UPDATE',
 'HERDR_CORE_PATH','HERDR_APP_PATH','HERDR_FACTORY_AUTO_UPDATE','HERDR_FACTORY_MODEL','HERDR_FACTORY_REASONING_EFFORT','HERDR_FACTORY_COLOR',
 'HERDR_FACTORY_CHECK_OWNER','CBM_CACHE_DIR','CBM_RUNTIME_DIR','TEMPORAL_CLI'];
const installationNames=['CRUCIBLE_CONFIG','CRUCIBLE_DEFAULT_STATE','CRUCIBLE_DASHBOARD_PORT','CRUCIBLE_DASHBOARD_STATE','HERDR_TEMPORAL_UI'];
const directories=new Set(['CODEX_HOME','COPILOT_HOME','LOCALAPPDATA','APPDATA','CBM_CACHE_DIR','CBM_RUNTIME_DIR',
 'CRUCIBLE_CONFIG','CRUCIBLE_DEFAULT_STATE','CRUCIBLE_DASHBOARD_STATE']);
const temporalNames=['HERDR_TEMPORAL_ADDRESS','HERDR_TEMPORAL_NAMESPACE',...installationNames];

function nativeEnvironmentValue(environment:NodeJS.ProcessEnv,name:string):string|undefined{
 const key=Object.keys(environment).sort().find(key=>key.toUpperCase()===name);
 return key===undefined?undefined:environment[key];
}

export function temporalNativeEnvironment(environment:NodeJS.ProcessEnv=process.env):Record<string,string|null>{
 return {...nativeLaunchEnvironment(environment),...Object.fromEntries(temporalNames.map(name=>
  [name,nativeEnvironmentValue(environment,name)??null]))};
}

export function restoreTemporalNativeEnvironment(environment:Record<string,string|null>):void{
 for(const name of [...names,...temporalNames]){
  const value=environment[name];
  if(value===null||(name==='TEMPORAL_CLI'&&value===undefined))delete process.env[name];
  else if(typeof value==='string')process.env[name]=value;
 }
}

export function nativeLaunchEnvironment(environment:NodeJS.ProcessEnv=process.env):Record<string,string|null>{
 return Object.fromEntries([...names,...installationNames.filter(name=>nativeEnvironmentValue(environment,name)!==undefined)].map(name=>{
  const value=nativeEnvironmentValue(environment,name);
  return [name,value===undefined?null:directories.has(name)?resolve(value):value];
 }));
}
export function nativeLaunchFingerprint(environment:NodeJS.ProcessEnv=process.env):string{
 const selected=nativeLaunchEnvironment(environment);
 // A missing override has the same identity as a Worker captured before TEMPORAL_CLI was transported.
 if(selected.TEMPORAL_CLI===null)delete selected.TEMPORAL_CLI;
 return createHash('sha256').update(JSON.stringify(selected)).digest('hex');
}
/** Ordinary in-memory inheritance for a direct child, with relative native directories bound before cwd changes. */
export function nativeChildEnvironment(environment:NodeJS.ProcessEnv=process.env,
 selected=nativeLaunchEnvironment(environment)):NodeJS.ProcessEnv{
 const child={...environment};
 for(const key of Object.keys(child))if(names.includes(key.toUpperCase())||installationNames.includes(key.toUpperCase()))delete child[key];
 for(const [name,value] of Object.entries(selected)){
  if(typeof value==='string'&&(names.includes(name)||installationNames.includes(name)))child[name]=value;
 }
 return child;
}

/** Herdr's service owns process creation; restore caller settings before importing factory code in that same process. */
export function writeNativeLaunch(file:string,entry:string,args:string[],environment:NodeJS.ProcessEnv=process.env):string{
 const selected=nativeLaunchEnvironment(environment);
 const target=resolve(entry),source=`const environment=${JSON.stringify(selected)};
 for(const [name,value] of Object.entries(environment)){if(value===null)delete process.env[name];else process.env[name]=value;}
 process.argv=${JSON.stringify([process.execPath,target,...args])};await import(${JSON.stringify(pathToFileURL(target).href)});
`;
 if(existsSync(file)){
  if(readFileSync(file,'utf8')!==source)throw Error('Retained native launch environment changed; preserve it and create a fresh invocation');
 }else writeFileSync(file,source,{flag:'wx'});
 return file;
}
