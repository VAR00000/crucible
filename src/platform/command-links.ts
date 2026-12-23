import {accessSync,constants,existsSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter,dirname,join} from 'node:path';
import {samePath} from './installation-profile.ts';

/** npm's global layout: Windows keeps shims and node_modules in the prefix, Linux in bin/ and lib/node_modules/. */
export const commandFolder=(prefix:string,platform:NodeJS.Platform)=>platform==='win32'?prefix:join(prefix,'bin');
export const moduleFolder=(prefix:string,platform:NodeJS.Platform)=>
 platform==='win32'?join(prefix,'node_modules'):join(prefix,'lib','node_modules');
export const commandFile=(prefix:string,name:string,platform:NodeJS.Platform)=>
 platform==='win32'?join(prefix,name+'.cmd'):join(prefix,'bin',name);

function writable(folder:string):boolean{
 let existing=folder;
 while(!existsSync(existing)&&dirname(existing)!==existing)existing=dirname(existing);
 try{accessSync(existing,constants.W_OK);return true;}catch{return false;}
}

/**
 * Linux: the prefix that holds the commands. npm's own global prefix when this user can write it, else ~/.local:
 * a distribution's Node has a root-owned prefix, and setup never runs sudo.
 */
export function linuxCommandPrefix(npmPrefix:string,env:NodeJS.ProcessEnv):string{
 return writable(moduleFolder(npmPrefix,'linux'))&&writable(commandFolder(npmPrefix,'linux'))?npmPrefix:join(env.HOME||homedir(),'.local');
}

/** Linux: the executables named `name` on PATH, in lookup order (what where.exe lists on Windows). */
export function pathCommands(name:string,env:NodeJS.ProcessEnv):string[]{
 return (env.PATH??'').split(delimiter).filter(Boolean).map(folder=>join(folder,name)).filter(file=>{
  try{accessSync(file,constants.X_OK);return statSync(file).isFile();}catch{return false;}
 });
}

export const onPath=(folder:string,env:NodeJS.ProcessEnv)=>(env.PATH??'').split(delimiter).some(entry=>!!entry&&samePath(entry,folder));
