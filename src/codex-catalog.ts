import type {BackendCatalog} from './backend-preflight.ts';
import {readCodexHooks} from './codex-hooks.ts';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {runBackendInspection} from './backend-inspection.ts';
import type {CliCommand} from './cli-runtime.ts';
import {nativeFactoryToolNames} from './native-tools.ts';
import {configureCodexSkills} from './codex-skills.ts';
import type {InstructionSnapshot} from './engineering-skills.ts';
import {codexPermissionFingerprint} from './codex-permissions.ts';

/** Reads authentication readiness and model metadata; never starts a thread or turn. */
export async function inspectCodexCatalog(command:CliCommand,timeoutMs=15_000,cwd?:string,instructions?:InstructionSnapshot):Promise<BackendCatalog>{
 return runBackendInspection({cli:'codex',command,timeoutMs,cwd,instructions});
}

/** Runs only inside the contained one-shot inspection worker. */
export async function collectCodexCatalog(command:CliCommand,timeoutMs:number,cwd?:string,instructions?:InstructionSnapshot):Promise<BackendCatalog>{
 const versionResult=await promisify(execFile)(command.executable,[...command.args,'--version'],
  {windowsHide:true,timeout:timeoutMs,maxBuffer:1024*1024});
 const version=/^codex-cli (\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/.exec(versionResult.stdout.trim())?.[1];
 if(!version)throw Error('Cannot identify the Codex CLI version');
 const child=spawn(command.executable,[...command.args,'app-server','--listen','stdio://'],
  {cwd,windowsHide:true,stdio:['pipe','pipe','pipe']});
 let sequence=0,buffer='',failure:Error|undefined;
 const pending=new Map<number,{resolve:(value:any)=>void;reject:(reason:Error)=>void}>();
 const fail=(error:Error)=>{failure??=error;for(const item of pending.values())item.reject(error);pending.clear();};
 const closed=new Promise<number|null>(resolve=>{
  child.once('error',error=>fail(error));
  child.once('close',code=>{if(pending.size)fail(Error('Codex exited before completing catalog inspection'));resolve(code);});
 });
 // Discard diagnostics rather than exposing account details or collecting unbounded output.
 child.stderr.resume();child.stdout.setEncoding('utf8');
 child.stdout.on('data',(chunk:string)=>{
  try{
   buffer+=chunk;if(buffer.length>2*1024*1024)throw Error('Codex catalog response exceeds the size limit');
   for(let end;(end=buffer.indexOf('\n'))>=0;){
    const line=buffer.slice(0,end);buffer=buffer.slice(end+1);if(!line.trim())continue;
    const message=JSON.parse(line);if(!message||typeof message!=='object')throw Error('Invalid message');
    if(message.id===undefined)continue;
    if(message.method!==undefined)throw Error('Unexpected server request');
    const item=pending.get(message.id);if(!item)throw Error('Unexpected Codex catalog response identity');
    pending.delete(message.id);
    message.error?item.reject(Error('Codex catalog request failed')):item.resolve(message.result);
   }
  }catch{fail(Error('Invalid Codex catalog protocol response'));child.stdin.end();}
 });
 child.stdin.on('error',error=>fail(error));
 const request=(method:string,params:Record<string,unknown>)=>new Promise<any>((resolve,reject)=>{
  if(failure){reject(failure);return;}
  const id=++sequence;pending.set(id,{resolve,reject});
  child.stdin.write(JSON.stringify({id,method,params})+'\n');
 });
 let catalog:BackendCatalog|undefined,exitCode:number|null;
 try{
  await request('initialize',{clientInfo:{name:'herdr_factory_preflight',version:'0.1.0'}});
  child.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\n');
  const account=await request('account/read',{refreshToken:false});
  if(!account||!Object.hasOwn(account,'account')||(account.account!==null&&
   (!account.account||typeof account.account!=='object'||typeof account.account.type!=='string'||!account.account.type.trim())))
   throw Error('Invalid Codex account metadata');
  const models=await readCodexModels(request);
  const hooks=cwd?await readCodexHooks({request:async<T>(method:string,params:Record<string,unknown>)=>await request(method,params) as T},cwd):undefined;
  let factoryBridgeEnabled:boolean|undefined;
  let factoryBridgeMissingTools:string[]|undefined;
  let permissionFingerprint:string|undefined;
  if(cwd){
   const settings=await request('config/read',{cwd,includeLayers:false});
   const object=(value:unknown)=>value!==null&&typeof value==='object'&&!Array.isArray(value);
   if(!object(settings?.config))throw Error('Codex factory bridge configuration is unavailable');
   permissionFingerprint=codexPermissionFingerprint(settings.config);
   const servers=settings.config.mcp_servers;
   if(servers!==undefined&&!object(servers))throw Error('Invalid Codex MCP server configuration');
   const bridge=servers?.herdr_factory;
   if(bridge!==undefined&&(!object(bridge)||(bridge.enabled!==undefined&&typeof bridge.enabled!=='boolean')))
    throw Error('Invalid Codex factory bridge policy');
   for(const key of ['enabled_tools','disabled_tools'])if(bridge?.[key]!==undefined&&
    (!Array.isArray(bridge[key])||bridge[key].some((value:unknown)=>typeof value!=='string'||!value.trim())))
    throw Error('Invalid Codex factory bridge tool policy');
   factoryBridgeEnabled=bridge?.enabled!==false;
   factoryBridgeMissingTools=nativeFactoryToolNames.filter(name=>
    (bridge?.enabled_tools!==undefined&&!bridge.enabled_tools.includes(name))||bridge?.disabled_tools?.includes(name));
  }
  if(instructions){
   try{
    if(!cwd)throw Error('Missing skill workspace');
    await configureCodexSkills({request},cwd,instructions);
   }catch{throw Error('Captured native skill preflight failed');}
  }
  catalog={cli:'codex',version,authenticated:Boolean(account.account),models,
   ...(hooks?{startup:{cwd:hooks.cwd,hookReviews:hooks.needsReview.length,hookErrors:hooks.errors,factoryBridgeEnabled,factoryBridgeMissingTools,
    codexPermissionFingerprint:permissionFingerprint}}:{})};
 }finally{
  child.stdin.end();exitCode=await closed;
 }
 if(failure)throw failure;
 if(exitCode!==0)throw Error('Codex catalog process did not exit cleanly');
 return catalog;
}

/** Shared native pagination and validation for startup and conversation controls. */
export async function readCodexModels(request:(method:string,params:Record<string,unknown>)=>Promise<any>):Promise<BackendCatalog['models']>{
  const models:BackendCatalog['models']=[];
  const seenModels=new Set<string>(),seenCursors=new Set<string>();
  let cursor:string|undefined;
  do{
   const page=await request('model/list',{limit:100,includeHidden:true,...(cursor?{cursor}:{})});
   if(!page||!Array.isArray(page.data)||(page.nextCursor!==undefined&&page.nextCursor!==null
    &&(typeof page.nextCursor!=='string'||!page.nextCursor.trim()||seenCursors.has(page.nextCursor))))
    throw Error('Invalid Codex model catalog page');
   for(const model of page.data){
    if(!model||typeof model.model!=='string'||!model.model.trim()||seenModels.has(model.model)
     ||!Array.isArray(model.supportedReasoningEfforts)||model.supportedReasoningEfforts.some((effort:any)=>
      !effort||typeof effort.reasoningEffort!=='string'||!effort.reasoningEffort.trim()))
     throw Error('Invalid Codex model catalog entry');
    seenModels.add(model.model);
    models.push({id:model.model,...(typeof model.displayName==='string'&&model.displayName.trim()?{name:model.displayName}:{}),
     reasoning:model.supportedReasoningEfforts.map((effort:{reasoningEffort:string})=>effort.reasoningEffort),enabled:true});
   }
   cursor=page.nextCursor??undefined;
   if(cursor)seenCursors.add(cursor);
  }while(cursor);
 return models;
}
