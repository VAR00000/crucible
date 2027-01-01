import type {BackendCatalog} from './backend-preflight.ts';
import type {CliCommand} from '../platform/cli-runtime.ts';
import {runBackendInspection} from './backend-inspection.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

export async function inspectCopilotCatalog(command:CliCommand,localAppData:string,timeoutMs=15_000):Promise<BackendCatalog>{
 return runBackendInspection({cli:'copilot',command,localAppData,timeoutMs});
}

/**
 * The platform package directories the CLI unpacks into. On Linux they are under its cache directory,
 * not the per-user data root, searched in the order the CLI's own loader uses.
 */
export function packageDirectories(localAppData:string):string[]{
 if(process.platform==='win32')return [join(localAppData,'copilot/pkg','win32-'+process.arch)];
 const {COPILOT_PKG_CACHE_HOME,COPILOT_CACHE_HOME,XDG_CACHE_HOME,COPILOT_HOME}=process.env;
 return [COPILOT_PKG_CACHE_HOME,COPILOT_CACHE_HOME,join(XDG_CACHE_HOME||join(homedir(),'.cache'),'copilot'),
  COPILOT_HOME,join(homedir(),'.copilot')].flatMap(root=>root?['linux-'+process.arch,'universal'].map(name=>join(root,'pkg',name)):[]);
}

/** Runs only inside the contained one-shot inspection worker. */
export async function collectCopilotCatalog(command:CliCommand,localAppData:string,timeoutMs:number):Promise<BackendCatalog>{
 const versionResult=await promisify(execFile)(command.executable,[...command.args,'--version'],
  {windowsHide:true,timeout:timeoutMs,maxBuffer:1024*1024});
 const version=/^GitHub Copilot CLI (\d+\.\d+\.\d+)\./m.exec(versionResult.stdout)?.[1];
 if(!version)throw Error('Cannot identify the Copilot CLI version');
 const sdk=packageDirectories(localAppData).map(directory=>join(directory,version,'copilot-sdk/index.js')).find(path=>existsSync(path));
 if(!sdk)throw Error(`Installed Copilot ${version} SDK is unavailable; cannot inspect authentication and models`);
 const {CopilotClient}=await import(pathToFileURL(sdk).href);
 const client=new CopilotClient({connection:{kind:'stdio',path:command.executable,args:command.args}});
 try{
   await client.start();
   const auth=await client.getAuthStatus();
   if(typeof auth?.isAuthenticated!=='boolean')throw Error('Invalid Copilot authentication metadata');
   if(!auth.isAuthenticated)return {cli:'copilot',version,authenticated:false,models:[]};
   const listed=await client.listModels();
   if(!Array.isArray(listed))throw Error('Invalid Copilot model catalog');
   const models:BackendCatalog['models']=[],seen=new Set<string>();
   for(const model of listed){
    const reasoning=model?.supportedReasoningEfforts??[];
    if(typeof model?.id!=='string'||!model.id.trim()||seen.has(model.id)||!Array.isArray(reasoning)
     ||reasoning.some((effort:unknown)=>typeof effort!=='string'||!effort.trim()))throw Error('Invalid Copilot model catalog entry');
    seen.add(model.id);models.push({id:model.id,reasoning,enabled:model.policy?.state!=='disabled'});
   }
   return {cli:'copilot',version,authenticated:true,models};
 }finally{
  try{
   const errors=await client.stop();
   if(!Array.isArray(errors)||errors.length)throw Error('Copilot catalog process did not stop cleanly');
  }catch(error){
   await client.forceStop();
   throw Error('Copilot catalog cleanup required forced shutdown; preflight is unavailable: '+(error as Error).message);
  }
 }
}
