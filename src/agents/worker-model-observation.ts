import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';

/** The observer captures this request before starting its native settings read. */
export function workerModelRequest(directory:string,session:string):string|undefined{
 const file=join(directory,'model-observation-request.json');
 if(!existsSync(file))return;
 const value=JSON.parse(readFileSync(file,'utf8'));
 if(value.session!==session||typeof value.request!=='string'||!value.request)
  throw Error('Native model observation request has invalid session identity');
 return value.request;
}

export function requestWorkerModelRead(directory:string,session:string,request:string):void{
 if(workerModelRequest(directory,session)===request)return;
 const file=join(directory,'model-observation-request.json');
 writeFileSync(file+'.tmp',JSON.stringify({session,request}),{flush:true});renameSync(file+'.tmp',file);
}
