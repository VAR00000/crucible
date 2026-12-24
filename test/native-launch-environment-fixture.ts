
import './require-harness.ts';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {defaultHerdrCorePath} from '../src/agents/herdr-core-path.ts';

const execute=promisify(execFile);
export const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
export const hc=async(...args:string[])=>JSON.parse((await execute(core,args,{windowsHide:true,timeout:10000})).stdout);
export async function until(predicate:()=>Promise<boolean>|boolean){
 const end=Date.now()+60_000;
 while(Date.now()<end){
  if(await predicate())return;
  await delay(50);
 }
 throw Error('Owned test process observation incomplete');
}

export function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-native-env-')),home=join(root,'copilot'),codex=join(root,'codex'),app=join(root,'appdata'),cbmCache=join(root,'cbm-cache'),cbmRuntime=join(root,'cbm-runtime');
 for(const path of [home,codex,app,cbmCache,cbmRuntime])mkdirSync(path);writeFileSync(join(home,'guard.marker'),'private native policy');
 return {root,home,codex,app,cbmCache,cbmRuntime,environment:{...process.env,COPILOT_HOME:home,CODEX_HOME:codex,LOCALAPPDATA:app,
  CBM_CACHE_DIR:cbmCache,CBM_RUNTIME_DIR:cbmRuntime,
  HERDR_CORE_PATH:core,COPILOT_EXECUTABLE:join(root,'qualified-copilot.exe'),GH_EXECUTABLE:join(root,'qualified-gh.exe'),
  COPILOT_CLI_VERSION:'1.0.105',COPILOT_AUTO_UPDATE:'false',HF_CREDENTIAL_CANARY:'NEVER_SERIALIZE_THIS_VALUE'}};
}
