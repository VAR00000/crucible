import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {globalConfigFile} from './state-home.ts';

/**
 * Worker permissions, set in the global config.json and per project (`permissions` in crucible.json); the project wins.
 * yolo: workers run with full access and no approval prompts (built-in default on, the owner's choice).
 * network: hosts a sandboxed (--no-yolo) worker may reach, mapped onto what each backend supports.
 * approvalWaitMinutes: how long a worker approval the Factory cannot decide waits for the owner before it is declined.
 */
export interface Permissions {yolo?:boolean;network?:string[];approvalWaitMinutes?:number}
export type PermissionSource='--yolo'|'--no-yolo'|'project'|'global'|'built-in default';
export const DEFAULT_YOLO=true;
export const DEFAULT_APPROVAL_WAIT_MINUTES=30;

const HOST=/^(?=.{1,253}$)(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function parsePermissions(value:unknown):Permissions{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('permissions must be a JSON object');
 const object=value as Record<string,unknown>;
 for(const key of Object.keys(object))if(!['yolo','network','approvalWaitMinutes'].includes(key))throw Error(`unsupported permissions field ${key}`);
 if(object.yolo!==undefined&&typeof object.yolo!=='boolean')throw Error('permissions.yolo must be true or false');
 if(object.network!==undefined&&(!Array.isArray(object.network)||object.network.some(host=>typeof host!=='string'||!HOST.test(host.toLowerCase()))))
  throw Error('permissions.network must be a list of host names, for example ["pypi.org","files.pythonhosted.org"]');
 const wait=object.approvalWaitMinutes;
 if(wait!==undefined&&(!Number.isSafeInteger(wait)||(wait as number)<1||(wait as number)>24*60))
  throw Error('permissions.approvalWaitMinutes must be a whole number of minutes from 1 to 1440');
 return {...(object.yolo!==undefined?{yolo:object.yolo as boolean}:{}),
  ...(object.network?{network:[...new Set((object.network as string[]).map(host=>host.toLowerCase()))]}:{}),
  ...(wait!==undefined?{approvalWaitMinutes:wait as number}:{})};
}

function section(file:string,where:string):Permissions|undefined{
 let value:{permissions?:unknown};
 try{value=JSON.parse(readFileSync(file,'utf8').replace(/^﻿/,''));}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw Error(`Cannot read ${where} ${file}: ${String(error)}`);}
 return permissionsSection(value,file);
}

export function permissionsSection(value:{permissions?:unknown}|undefined,file:string):Permissions|undefined{
 if(value?.permissions===undefined)return;
 try{return parsePermissions(value.permissions);}catch(error){throw Error(`Invalid permissions in ${file}: ${String(error)}`);}
}

/** The effective worker permissions for one start: a --yolo/--no-yolo flag, then the project, then the global file, then the built-in default. */
export function resolvePermissions(localAppData:string,projectFile?:string,flag?:boolean){
 const global=section(globalConfigFile(localAppData),'global configuration');
 const project=projectFile?section(projectFile,'project configuration'):undefined;
 return resolvePermissionLayers(global,project,flag);
}

export function resolvePermissionLayers(global:Permissions|undefined,project:Permissions|undefined,flag?:boolean){
 const pick=<K extends keyof Permissions>(key:K):[Permissions[K],PermissionSource]|undefined=>
  project?.[key]!==undefined?[project[key],'project']:global?.[key]!==undefined?[global[key],'global']:undefined;
 const yolo:[boolean,PermissionSource]=flag!==undefined?[flag,flag?'--yolo':'--no-yolo']:(pick('yolo') as [boolean,PermissionSource]|undefined)??[DEFAULT_YOLO,'built-in default'];
 const network=pick('network'),wait=pick('approvalWaitMinutes');
 return {yolo:yolo[0],network:network?.[0]??[],approvalWaitMinutes:wait?.[0]??DEFAULT_APPROVAL_WAIT_MINUTES,
  from:{yolo:yolo[1],network:network?.[1]??'built-in default',approvalWaitMinutes:wait?.[1]??'built-in default'}};
}
export type ResolvedPermissions=ReturnType<typeof resolvePermissions>;
