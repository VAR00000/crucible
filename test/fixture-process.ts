import {execFile,spawnSync,type ExecFileOptions,type SpawnSyncOptions} from 'node:child_process';
import {basename} from 'node:path';
import {promisify} from 'node:util';

// Includes native shell startup and the command on a loaded two-core runner.
export const fixtureProcessTimeoutMs=75_000;
const execute=promisify(execFile);

function failureMessage(executable:string,started:number,timeout:number,detail:unknown[]){
 const elapsed=Math.round(performance.now()-started);
 return `${basename(executable)} failed after ${elapsed} ms (${timeout} ms budget). ${detail.filter(Boolean).join(' | ')}`;
}

export function launchFixtureSync(executable:string,args:string[],options:SpawnSyncOptions={}){
 const started=performance.now(),timeout=options.timeout??fixtureProcessTimeoutMs;
 const result=spawnSync(executable,args,{windowsHide:true,...options,timeout,encoding:'utf8'});
 const diagnostic=result.status===0&&!result.error?'':failureMessage(executable,started,timeout,[
  result.error?.message,result.signal??(result.status===null?undefined:`exit ${result.status}`),
  result.stderr?.trim(),result.stdout?.trim(),
 ]);
 return {...result,diagnostic};
}

export function executeFixtureSync(executable:string,args:string[],options:SpawnSyncOptions={}){
 const result=launchFixtureSync(executable,args,options);
 if(result.diagnostic)throw Error(result.diagnostic,{cause:result.error});
 return result;
}

export function executeFixture(executable:string,args:string[],options:ExecFileOptions={}){
 const started=performance.now(),timeout=options.timeout??fixtureProcessTimeoutMs;
 const pending=execute(executable,args,{windowsHide:true,...options,timeout,encoding:'utf8'});
 const completion=pending.catch(error=>{
  error.message=failureMessage(executable,started,timeout,[error.message,error.stderr?.trim(),error.stdout?.trim()]);
  throw error;
 });
 return Object.assign(completion,{child:pending.child});
}
