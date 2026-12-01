import type {CliBackend} from './backend-config.ts';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {dirname,join} from 'node:path';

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
 if(process.platform!=='win32')throw Error('CLI backend discovery is qualified for native Windows only');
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
