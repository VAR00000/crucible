import type {BackendConfiguration,CliBackend} from './backend-config.ts';
import {realpathSync} from 'node:fs';

// Acceptance-fixture pins only; runtime compatibility is checked by capabilities, not versions.
export const QUALIFIED_BACKEND_VERSIONS:Record<CliBackend,string>={copilot:'1.0.105',codex:'0.166.0',claude:'2.1.332'};

/** Version syntax is evidence, not a runtime compatibility allowlist. */
export function validBackendVersion(version:unknown):version is string{
 return typeof version==='string'&&/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version);
}


export interface BackendCatalog {
 cli:CliBackend;
 version:string;
 authenticated:boolean;
 models:{id:string;name?:string;reasoning:string[];enabled:boolean}[];
 startup?:{cwd:string;hookReviews:number;hookErrors:number;factoryBridgeEnabled?:boolean;factoryBridgeMissingTools?:string[];codexPermissionFingerprint?:string};
}

export function validateBackendStartup(configuration:BackendConfiguration,catalogs:BackendCatalog[],cwd:string):void{
 validateBackendModels(configuration,catalogs);
 for(const cli of new Set(Object.values(configuration.roles).map(role=>role.cli))){
  const catalog=catalogs.find(item=>item.cli===cli)!;
  if(cli!=='codex')continue;
  validateCodexStartup(catalog,cwd,configuration.roles.orchestrator.cli==='codex');
 }
}

/** Workspace capability checks; worker contexts do not require foreground control tools. */
export function validateCodexStartup(catalog:BackendCatalog,cwd:string,foreground:boolean):void{
  if(!validBackendVersion(catalog.version))throw Error('Codex CLI version is unavailable or invalid');
  const startup=catalog.startup;
  if(!startup)throw Error('Codex startup hook evidence is unavailable');
  try{
   const canonical=(path:string)=>{const value=realpathSync.native(path);return process.platform==='win32'?value.toLowerCase():value;};
   if(canonical(startup.cwd)!==canonical(cwd))throw Error('Foreign directory');
  }catch{throw Error('Codex startup hook scope does not match the selected repository');}
  if(startup.hookErrors!==0)throw Error('Codex startup hook inventory is unavailable');
  if(startup.hookReviews!==0)throw Error('Codex startup hooks require ordinary provider review');
  if(foreground){
   if(startup.factoryBridgeEnabled===false)throw Error('Codex factory bridge is disabled by native provider configuration');
   if(startup.factoryBridgeEnabled!==true)throw Error('Codex factory bridge policy evidence is unavailable');
   if(!Array.isArray(startup.factoryBridgeMissingTools))throw Error('Codex factory bridge tool-policy evidence is unavailable');
   if(startup.factoryBridgeMissingTools.length)throw Error('Codex factory bridge required tools are unavailable under native provider configuration');
  }
}

/** Strict pin for reproducible acceptance fixtures only. */
export function assertQualifiedBackendVersion(cli:CliBackend,version:string):void{
 if(version!==QUALIFIED_BACKEND_VERSIONS[cli])throw Error(`${cli} CLI ${version} has not been qualified; required ${QUALIFIED_BACKEND_VERSIONS[cli]}`);
}

/** Model/auth checks only; native bridge compatibility must also pass before cutover. */
export function validateBackendModels(configuration:BackendConfiguration,catalogs:BackendCatalog[]):void{
 for(const [role,binding] of Object.entries(configuration.roles)){
  const matching=catalogs.filter(item=>item.cli===binding.cli);
  if(matching.length!==1)throw Error(`${role}: exactly one ${binding.cli} catalog is required`);
  const catalog=matching[0]!;
  if(!validBackendVersion(catalog.version))throw Error(`${role}: ${binding.cli} catalog version is unavailable or invalid`);
  if(!catalog.authenticated)throw Error(`${role}: ${binding.cli} authentication is unavailable`);
  const model=catalog.models.find(item=>item.id===binding.model&&item.enabled);
  if(!model){
   const accepted=catalog.models.filter(item=>item.enabled).map(item=>item.id).join(', ');
   throw Error(`${role}: ${binding.cli} model ${binding.model} is unavailable. Accepted model IDs: ${accepted||'none'}`);
  }
  if(!model.reasoning.includes(binding.reasoning))throw Error(`${role}: ${binding.cli} model ${binding.model} does not support reasoning ${binding.reasoning}`);
 }
}
