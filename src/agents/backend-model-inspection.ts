import type {BackendConfiguration,CliBackend} from './backend-config.ts';
import {validateBackendModels,validateBackendStartup,validateCodexStartup,type BackendCatalog} from './backend-preflight.ts';
import {findCliExecutable} from '../platform/cli-runtime.ts';
import {inspectCodexCatalog} from './codex-catalog.ts';
import {inspectCopilotCatalog} from './copilot-catalog.ts';
import {inspectClaudeCatalog} from './claude-catalog.ts';
import type {InstructionSnapshot} from '../contracts/engineering-skills.ts';

export interface BackendSkillContext {cwd:string;snapshot:InstructionSnapshot;foreground:boolean}

/** Without cwd this is catalog inspection only; startup also checks native capabilities and cwd hooks. */
export async function inspectBackendModels(configuration:BackendConfiguration,localAppData:string,cwd?:string,skills:readonly BackendSkillContext[]=[]):Promise<{
 catalogs:BackendCatalog[];executables:Partial<Record<CliBackend,string>>;
}>{
 const catalogs:BackendCatalog[]=[],executables:Partial<Record<CliBackend,string>>={};
 for(const [role,{cli}] of Object.entries(configuration.roles)){
  if(executables[cli])continue;
  let executable:string;
  try{executable=findCliExecutable(cli);}
  catch(error){throw Error(`${role}: ${error instanceof Error?error.message:String(error)}`,{cause:error});}
  executables[cli]=executable;
  catalogs.push(await (cli==='copilot'
   ?inspectCopilotCatalog({executable,args:[]},localAppData)
   :cli==='claude'?inspectClaudeCatalog({executable,args:[]})
   :inspectCodexCatalog({executable,args:[]},15000,cwd,skills.find(context=>context.cwd===cwd)?.snapshot)));
 }
 validateBackendModels(configuration,catalogs);
 if(cwd)validateBackendStartup(configuration,catalogs,cwd);
 if(executables.codex){
  const first=skills.find(context=>context.cwd===cwd);
  for(const context of skills){
   if(context===first)continue;
   const catalog=await inspectCodexCatalog({executable:executables.codex,args:[]},15000,context.cwd,context.snapshot);
   validateBackendModels(configuration,catalogs.map(item=>item.cli==='codex'?catalog:item));
   validateCodexStartup(catalog,context.cwd,context.foreground);
  }
 }
 return {catalogs,executables};
}
