import type {CliBackend} from '../contracts/record-types.ts';
import {execFileSync} from 'node:child_process';
import {accessSync,constants,existsSync,realpathSync,statSync} from 'node:fs';
import {delimiter,dirname,join} from 'node:path';

export interface CliCommand {executable:string;args:string[];codexPermissions?:{cwd:string;fingerprint:string};
 /** Hosts a sandboxed worker may reach (project permissions.network), and how long an undecided approval waits for the owner. */
 network?:string[];approvalWaitMinutes?:number}
export interface CliDiscoveryOptions {persistedPath?:()=>string|undefined}

/** Read the Machine+User PATH a newly opened terminal would receive, so a CLI installed after this terminal opened is still found. */
export function persistedWindowsPath():string|undefined{
 const read=(key:string):string=>{
  try{
   const output=execFileSync(join(process.env.WINDIR!,'System32','reg.exe'),['query',key,'/v','Path'],
    {encoding:'utf8',windowsHide:true,timeout:5000,stdio:['ignore','pipe','pipe']});
   return /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(output)?.[1]?.trim()??'';
  }catch{return '';}
 };
 const expand=(value:string)=>value.replace(/%([^%]+)%/g,(whole,name:string)=>{
  const match=Object.keys(process.env).find(key=>key.toLowerCase()===name.toLowerCase());
  return match?process.env[match]!:whole;
 });
 const path=[read(String.raw`HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment`),read(String.raw`HKCU\Environment`)]
  .filter(Boolean).map(expand).join(';');
 return path||undefined;
}

/** Replace PATH case-insensitively; Windows env copies otherwise carry both `Path` and `PATH`. */
const withPath=(path:string):NodeJS.ProcessEnv=>{
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='path'));
 return {...env,Path:path};
};

/** Resolve a native CLI without evaluating shell shims or changing user configuration. */
export function findCliExecutable(cli:CliBackend,options:CliDiscoveryOptions={}):string{
 if(process.platform==='linux')return findLinuxCliExecutable(cli,options);
 if(process.platform!=='win32')throw Error('CLI backend discovery is qualified for native Windows and Linux only');
 const search=(path:string|undefined)=>{
  const where=(name:string):string[]=>{
   try{return execFileSync(join(process.env.WINDIR!,'System32','where.exe'),[name],
    {encoding:'utf8',windowsHide:true,timeout:5000,stdio:['ignore','pipe','pipe'],
     ...(path===undefined?{}:{env:withPath(path)})}).trim().split(/\r?\n/).filter(Boolean);}
   catch{return [];}
  };
  const native=where(cli+'.exe')[0];if(native)return native;
  if(cli==='codex'){
   const architecture=process.arch==='x64'?{package:'codex-win32-x64',target:'x86_64-pc-windows-msvc'}
    :process.arch==='arm64'?{package:'codex-win32-arm64',target:'aarch64-pc-windows-msvc'}:undefined;
   if(architecture)for(const shim of where('codex.cmd')){
    const payload=join(dirname(shim),'node_modules/@openai/codex/node_modules/@openai',architecture.package,'vendor',architecture.target,'bin/codex.exe');
    if(existsSync(payload))return payload;
   }
  }
  return undefined;
 };
 const found=search(undefined);if(found)return found;
 const persisted=(options.persistedPath??persistedWindowsPath)();
 const recovered=persisted?search(persisted):undefined;if(recovered)return recovered;
 throw Error(`${cli} CLI is unavailable`);
}

/** Linux development: the first executable on PATH; an npm Codex launcher resolves to its native payload. */
function findLinuxCliExecutable(cli:CliBackend,options:CliDiscoveryOptions):string{
 const search=(path:string|undefined)=>{
  for(const directory of (path??'').split(delimiter).filter(Boolean)){
   const candidate=join(directory,cli);
   try{accessSync(candidate,constants.X_OK);}catch{continue;}
   if(!statSync(candidate).isFile())continue;
   if(cli==='codex'){
    const architecture=process.arch==='x64'?{package:'codex-linux-x64',target:'x86_64-unknown-linux-musl'}
     :process.arch==='arm64'?{package:'codex-linux-arm64',target:'aarch64-unknown-linux-musl'}:undefined;
    const launcher=realpathSync(candidate);
    if(architecture&&launcher.endsWith('.js')){
     for(const root of [join(dirname(launcher),'..'),join(dirname(launcher),'..','node_modules','@openai','codex')]){
      const payload=join(root,'node_modules','@openai',architecture.package,'vendor',architecture.target,'codex','codex');
      if(existsSync(payload))return payload;
      const legacy=join(root,'vendor',architecture.target,'codex','codex');
      if(existsSync(legacy))return legacy;
     }
    }
   }
   return candidate;
  }
  return undefined;
 };
 const found=search(process.env.PATH);if(found)return found;
 const persisted=options.persistedPath?.();
 const recovered=persisted?search(persisted):undefined;if(recovered)return recovered;
 throw Error(`${cli} CLI is unavailable`);
}
