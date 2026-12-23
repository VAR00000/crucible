import './require-harness.ts';
import assert from 'node:assert/strict';
import {coreJobDirectory,herdrCoreSkip} from './fixture-prerequisites.ts';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,rmSync,existsSync,readFileSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {cleanupCopilotForeground} from './live/copilot-foreground-cleanup.ts';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {defaultHerdrCorePath} from '../src/agents/herdr-core-path.ts';

test('a failing foreground handover still closes its actual owned tree and pane after late owner publication',{skip: herdrCoreSkip},async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-foreground-cleanup-')),execute=promisify(execFile);
 const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
 const hc=async(...args:string[])=>JSON.parse((await execute(core,args,{windowsHide:true,timeout:15000})).stdout);
 const attempts:{label:string;job:string;owner:string}[]=[];
 t.after(async()=>{
  try{for(const attempt of attempts)await cleanupCopilotForeground(attempt,hc,async()=>{});}
  finally{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});}
 });
 async function launch(name:string,wait:number){
  const attempt={label:root+':'+name,job:randomUUID(),owner:join(root,name+'-owner.json')},entry=join(root,name+'.mjs');attempts.push(attempt);
  writeFileSync(entry,`${coreJobDirectory()}import {attachWorkerJob} from ${JSON.stringify(new URL('../src/platform/windows-job.ts',import.meta.url).href)};
   import {processIdentity} from ${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)};import {writeFileSync} from 'node:fs';
   import {setTimeout as delay} from 'node:timers/promises';const identity=processIdentity(process.pid);
   attachWorkerJob(${JSON.stringify(attempt.job)},process.pid,identity);await delay(${wait});
   if(${wait}>0){writeFileSync(${JSON.stringify(attempt.owner)},'{');await delay(120);}
   writeFileSync(${JSON.stringify(attempt.owner)},JSON.stringify({pid:process.pid,identity,job:${JSON.stringify(attempt.job)}}));setInterval(()=>{},1000);`);
  await hc('run','--json','--bg','--no-parent','--cwd',root,'--label','factory-retained-status='+attempt.label,process.execPath,entry);
  return attempt;
 }
 const unrelated=await launch('unrelated',0),owned=await launch('owned',700);
 await assert.rejects(cleanupCopilotForeground(owned,hc,async()=>{throw Error('Synthetic handover failure');}),AggregateError);
 assert.ok(existsSync(owned.owner));const owner=JSON.parse(readFileSync(owned.owner,'utf8'));
 assert.notEqual(processIdentity(owner.pid),owner.identity);assert.equal(inspectWorkerJob(owned.job),-1);
 assert.equal((await hc('ls','--all','--json','--label','factory-retained-status='+owned.label)).terminals.length,0);
 assert.ok(inspectWorkerJob(unrelated.job)>0,'Another native lifetime must remain live');
 const unavailable=await launch('core-unavailable',100);
 await assert.rejects(cleanupCopilotForeground(unavailable,async()=>{throw Error('Synthetic Core observation failure');},async()=>{}),AggregateError);
 const stopped=JSON.parse(readFileSync(unavailable.owner,'utf8'));
 assert.notEqual(processIdentity(stopped.pid),stopped.identity);assert.equal(inspectWorkerJob(unavailable.job),-1);
 assert.ok(inspectWorkerJob(unrelated.job)>0);
});
