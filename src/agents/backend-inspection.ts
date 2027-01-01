import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {setTimeout} from 'node:timers/promises';
import {inspectWorkerJob} from '../platform/windows-job.ts';
import {MAX_TIMEOUT_MS} from '../platform/timeouts.ts';
import type {CliBackend} from './backend-config.ts';
import type {BackendCatalog} from './backend-preflight.ts';
import type {CliCommand} from '../platform/cli-runtime.ts';
import type {InstructionSnapshot} from '../contracts/engineering-skills.ts';

export interface BackendInspectionRequest {cli:CliBackend;command:CliCommand;localAppData?:string;timeoutMs:number;cwd?:string;instructions?:InstructionSnapshot}

/** One-shot metadata probe, using the existing kernel containment before provider launch. */
export async function runBackendInspection(request:BackendInspectionRequest):Promise<BackendCatalog>{
 if(!Number.isSafeInteger(request.timeoutMs)||request.timeoutMs<=0||request.timeoutMs>MAX_TIMEOUT_MS)
  throw Error('Invalid backend inspection deadline');
 const id=randomUUID(),worker=fileURLToPath(new URL(import.meta.url.endsWith('.ts')
  ?'../backend-inspection-worker.ts':'../backend-inspection-worker.js',import.meta.url));
 let output:string;
 try{
  try{
   const result=await promisify(execFile)(process.execPath,[worker,id,JSON.stringify(request)],{
    windowsHide:true,timeout:request.timeoutMs,maxBuffer:2*1024*1024});
   output=result.stdout;
  }catch(error){
   if((error as {code?:string}).code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')throw Error(`${request.cli} catalog response exceeds the size limit`);
   if((error as {killed?:boolean}).killed)throw Error(`${request.cli} catalog inspection timed out`);
   let code:string|undefined;
   try{code=JSON.parse(String((error as {stdout?:string}).stdout??'')).error?.code;}catch{ /* Never forward raw provider diagnostics. */ }
   if(code==='invalid-catalog')throw Error(`Invalid ${request.cli} catalog metadata`);
   if(code==='invalid-skills')throw Error(`${request.cli} captured native skill catalog is unavailable, invalid or disabled`);
   throw Error(`${request.cli} catalog inspection unavailable; provider or containment setup failed`);
  }
 }finally{
  try{
   const deadline=Date.now()+5000;
   let remaining=inspectWorkerJob(id);
   if(remaining>0)remaining=inspectWorkerJob(id,true);
   while(remaining>0&&Date.now()<deadline){await setTimeout(25);remaining=inspectWorkerJob(id);}
   if(remaining>0)throw Error('Probe processes remain alive');
  }catch(error){throw Error(`${request.cli} catalog containment setup or shutdown observation unavailable; preflight cannot proceed: ${(error as Error).message}`);}
 }
 let catalog:BackendCatalog;
 try{catalog=JSON.parse(output);}catch{throw Error(`Invalid ${request.cli} catalog worker response`);}
 if(catalog.cli!==request.cli||typeof catalog.version!=='string'||typeof catalog.authenticated!=='boolean'||!Array.isArray(catalog.models))
  throw Error(`Invalid ${request.cli} catalog worker identity`);
 return catalog;
}
