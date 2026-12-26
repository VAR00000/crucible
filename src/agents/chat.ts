import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import {RUNNER_PROTOCOL,type FactoryStore} from '../store.ts';
import {writeNativeLaunch,nativeLaunchMismatch} from '../platform/native-launch-environment.ts';
import {workerLogger} from '../platform/dashboard-log.ts';
import {canonicalPath,samePath} from '../platform/path-identity.ts';
import {defaultHerdrCorePath} from './herdr-core-path.ts';

const execute = promisify(execFile);
interface CoreTerminal {address:string;pid?:number;state:string;exit_code?:number;signal?:string;labels?:Record<string,string>}

export function assertRunnerNativeEnvironment(store:FactoryStore,environment=process.env):void{
 if(!store.runnerIsAlive())return;
 const owner=store.runnerOwner()!;
 if((owner.protocol??0)<RUNNER_PROTOCOL)return;
 const mismatch=nativeLaunchMismatch(owner,environment);
 if(mismatch)throw runnerNativeEnvironmentError(dirname(store.filename),mismatch);
}

export function runnerNativeEnvironmentError(state:string,mismatch:string):Error{
 const detail='The running factory uses a different native launch environment. '+mismatch+
  ' Preserve its work and restart with matching native settings.';
 workerLogger(state)('launch-environment-mismatch',{detail});
 return Error(detail);
}

function factoryCore(environment=process.env):string {
  return environment.HERDR_CORE_PATH??defaultHerdrCorePath(environment);
}

export function workerPaneName(state:string):string {
  const prefix='factory-worker-';
  return prefix+createHash('sha256').update(canonicalPath(state)).digest('hex').slice(0,32-prefix.length);
}

export async function launchFactoryProcess(state:string,entry:string,args:string[],environment=process.env):Promise<string> {
  const core=factoryCore(environment);
  const launchId=randomUUID();
  const launcher=writeNativeLaunch(join(state,'runner-'+launchId+'.mjs'),entry,args,environment,true);
  const name=workerPaneName(state);
  const workerEntry=canonicalPath(entry);
  // Keep Core's launch to one script and the worker's own launcher available for activation inventory.
  const command=join(state,'worker-supervisor-'+launchId+'.mjs');
  const supervisor=new URL('../temporal/worker-process.mjs',import.meta.url);
  writeFileSync(command,`process.argv[2] = ${JSON.stringify(launcher)};
await import(${JSON.stringify(supervisor.href)});
`,{flag:'wx',flush:true});
  let stdout:string;
  try{
    ({stdout}=await execute(core,['run','--json','--bg','--no-parent','--cwd',state,
      '--name',name,'--label',`factory-state=${state}`,'--label','factory-worker-entry='+workerEntry,process.execPath,command],{env:environment,windowsHide:true,timeout:15000}));
  }catch(error){
    // Core admits only one live terminal under this name. Join the winner after binding its labels.
    const detail=await readCoreTerminal(name,environment).catch(()=>undefined);
    if(detail?.state!=='live'||detail.labels?.['factory-state']!==state||detail.labels['factory-worker-entry']!==workerEntry)throw error;
    return detail.address;
  }
  const terminal=JSON.parse(stdout).address;
  if (typeof terminal !== 'string') throw new Error('Herdr returned no factory terminal');
  return terminal;
}

async function readCoreTerminal(terminal:string,environment=process.env):Promise<CoreTerminal>{
  return JSON.parse((await execute(factoryCore(environment),['get','--json',terminal],{env:environment,windowsHide:true,timeout:15000})).stdout);
}

export async function inspectFactoryTerminal(state:string,terminal:string,environment=process.env){
  const detail=await readCoreTerminal(terminal,environment);
  const owner=detail.labels?.['factory-state'];
  if(!owner||!samePath(owner,state))throw Error('Crucible startup terminal ownership changed');
  return detail;
}
