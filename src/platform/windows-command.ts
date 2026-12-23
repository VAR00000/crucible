import {statSync} from 'node:fs';
import {delimiter,extname,join,resolve} from 'node:path';

export interface CommandLaunch {executable:string;args:string[];windowsVerbatimArguments?:true}

/**
 * Node cannot spawn a Windows batch shim such as npm.cmd directly (ENOENT for `npm`,
 * EINVAL for `npm.cmd`). Run such a configured command through cmd.exe instead.
 */
export function commandLaunch(executable:string,args:string[],cwd:string,
  env:NodeJS.ProcessEnv=process.env,platform:NodeJS.Platform=process.platform):CommandLaunch{
  if(platform!=='win32')return {executable,args};
  const batch=windowsBatchFile(executable,cwd,env);
  if(!batch)return {executable,args};
  const shell=env.ComSpec??join(env.SystemRoot??'C:\\Windows','System32','cmd.exe');
  // cmd.exe /s /c removes the outer quote pair and runs the remaining line unchanged.
  return {executable:shell,args:['/d','/s','/c',`"${[batch,...args].map(quoteCmdArgument).join(' ')}"`],windowsVerbatimArguments:true};
}

function windowsBatchFile(executable:string,cwd:string,env:NodeJS.ProcessEnv):string|undefined{
  const path=windowsExecutablePath(executable,cwd,env);
  return path&&/\.(?:bat|cmd)$/i.test(path)?path:undefined;
}

/**
 * The file Windows would run for a configured command name: PATH (or the working directory for a relative path)
 * with .com, .exe, .bat and .cmd. Launchers that call CreateProcess themselves need this for shims such as npm.cmd.
 */
export function windowsExecutablePath(executable:string,cwd:string,env:NodeJS.ProcessEnv=process.env):string|undefined{
  const isFile=(path:string)=>statSync(path,{throwIfNoEntry:false})?.isFile()===true;
  // An environment copied from process.env can carry both `Path` and an overriding `PATH`; search both, `PATH` first.
  const pathKeys=Object.keys(env).filter(key=>key.toLowerCase()==='path').sort((a,b)=>Number(b==='PATH')-Number(a==='PATH'));
  const directories=/[\\/]/.test(executable)?[cwd]:pathKeys.flatMap(key=>(env[key]??'').split(delimiter)).filter(Boolean);
  const extensions=extname(executable)?['']:['.com','.exe','.bat','.cmd'];
  for(const directory of directories)for(const extension of extensions){
    const path=resolve(cwd,directory,executable+extension);
    if(isFile(path))return path;
  }
}

function quoteCmdArgument(value:string):string{
  return value&&!/[\s"&|<>^(),;=%!]/.test(value)?value:`"${value.replaceAll('"','""')}"`;
}
