import type {BackendCatalog} from './backend-preflight.ts';
import type {CliCommand} from '../platform/cli-runtime.ts';
import {runBackendInspection} from './backend-inspection.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const efforts=['low','medium','high','xhigh','max'];
/** Claude has no inference-free model listing; this is the qualified selection surface. */
export const CLAUDE_MODELS:BackendCatalog['models']=['claude-fable-5-2','claude-opus-5-6','claude-opus-5-5','claude-sonnet-5-6','claude-sonnet-5-5','claude-haiku-5-5','fable','opus','sonnet','haiku']
 .map(id=>({id,reasoning:[...efforts],enabled:true}));

/** Claude Code offers the 5.6 models from 2.1.354 on; an older CLI keeps the 5.5 models. */
function offeredBy(version:string){
 const [major=0,minor=0,patch=0]=version.split('.').map(Number);
 const current=major!==2?major>2:minor!==1?minor>1:patch>=354;
 return CLAUDE_MODELS.filter(model=>current||!model.id.endsWith('-5-6'));
}

export function claudeCatalogFrom(versionOutput:string,authOutput:string):BackendCatalog{
 const version=/^(\d+\.\d+\.\d+)\s+\(Claude Code\)/m.exec(versionOutput)?.[1];
 if(!version)throw Error('Invalid Claude catalog protocol response');
 let auth:unknown;
 try{auth=JSON.parse(authOutput);}catch{throw Error('Invalid Claude authentication metadata');}
 const loggedIn=(auth as {loggedIn?:unknown}|null)?.loggedIn;
 if(typeof loggedIn!=='boolean')throw Error('Invalid Claude authentication metadata');
 return {cli:'claude',version,authenticated:loggedIn,models:loggedIn?offeredBy(version).map(model=>({...model,reasoning:[...model.reasoning]})):[]};
}

export async function inspectClaudeCatalog(command:CliCommand,timeoutMs=15_000):Promise<BackendCatalog>{
 return runBackendInspection({cli:'claude',command,timeoutMs});
}

/** Runs only inside the contained one-shot inspection worker. Neither command performs inference. */
export async function collectClaudeCatalog(command:CliCommand,timeoutMs:number):Promise<BackendCatalog>{
 const run=(args:string[])=>promisify(execFile)(command.executable,[...command.args,...args],{windowsHide:true,timeout:timeoutMs,maxBuffer:1024*1024});
 const version=await run(['--version']);
 // A signed-out CLI exits nonzero while still reporting JSON status.
 const auth=await run(['auth','status','--json']).then(
  ({stdout})=>({stdout,error:undefined}),
  (error:{stdout?:string})=>({stdout:error.stdout,error}),
 );
 const failed=()=>Error('Claude authentication status command failed',auth.error?{cause:auth.error}:undefined);
 if(typeof auth.stdout!=='string'||!auth.stdout.trim())throw failed();
 const catalog=claudeCatalogFrom(version.stdout,auth.stdout);
 if(auth.error&&catalog.authenticated)throw failed();
 return catalog;
}
