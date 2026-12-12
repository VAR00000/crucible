import assert from 'node:assert/strict';
import {openSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout} from 'node:timers/promises';
import {factoryWorkflowBundleFile} from './service.mjs';

// Shared hosted Windows runners can take over a minute to relaunch a resumed native child (#818).
const observationWindowMs=process.env.GITHUB_ACTIONS&&process.platform==='win32'?120_000:40_000;
export async function until(check){
  const deadline=Date.now()+observationWindowMs;
  while(Date.now()<deadline){if(await check())return;await setTimeout(100);}
  assert.fail('The expected native effect was not observed within the test observation window');
}
export async function worker(t,root,address,queue,name,workflowOnly=false,commandMode=''){
  const bundle=await factoryWorkflowBundleFile();
  const logfile=openSync(join(root,name+'.log'),'a');
  const args=[fileURLToPath(new URL('./worker.mjs',import.meta.url)),address,queue,
    '',workflowOnly?'workflow-only':'',bundle,commandMode,process.env.HERDR_FACTORY_TEST_TEMPORAL_NAMESPACE??'default'];
  try{
    return ownWorker(t,spawn(process.execPath,args,{windowsHide:true,stdio:['ignore',logfile,logfile]}));
  }finally{closeSync(logfile);}
}

const exits=new WeakMap();
export function ownWorker(t,child){
  const closed=once(child,'close');
  void closed.catch(()=>{});
  exits.set(child,closed);
  t.after(()=>stop(child));
  return child;
}

export async function stop(child){
  if(!child)return;
  if(child.pid&&child.exitCode===null&&child.signalCode===null&&!child.killed)child.kill('SIGKILL');
  await exits.get(child);
}
