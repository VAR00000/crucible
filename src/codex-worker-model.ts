import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {CodexConnection} from './codex-connection.ts';
import {codexSessionModels} from './codex-model.ts';
import {workerModelRequest} from './worker-model-observation.ts';

/** Read-only observation on the worker's existing connection; never starts a turn. */
export async function observeCodexWorkerModel(connection:Pick<CodexConnection,'request'>,session:string,directory:string,
 record:(name:string,value:unknown)=>void,signal:AbortSignal):Promise<void>{
 const models=codexSessionModels(connection,session,()=>signal.throwIfAborted());
 let previous:string|undefined;
 while(!signal.aborted){
  let choice,request;
  try{request=workerModelRequest(directory,session);choice=await models.getCurrent();}
  catch(error){
   if(signal.aborted)return;
   record('model-selection-error',{session,error:String(error)});
  }
  if(signal.aborted)return;
  if(choice){
   const current=JSON.stringify({choice,request});
   if(current!==previous){record('model-selection',{session,...choice,request,observedAt:new Date().toISOString()});previous=current;}
   rmSync(join(directory,'model-selection-error.json'),{force:true});
  }
  try{await delay(250,undefined,{signal});}
  catch(error){if(!signal.aborted)throw error;}
 }
}
