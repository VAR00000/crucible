import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn,execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,writeFileSync,existsSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {writeMetadataUiGate} from './live/metadata-ui-gate.ts';
import {processIdentity} from '../src/process-identity.ts';
import {inspectWorkerJob} from '../src/windows-job.ts';

test('metadata predecessor UI is held without entering the CLI while Low and app-server launches pass through',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-metadata-gate-')),marker=join(root,'entered.txt'),fake=join(root,'native.cjs'),hang=join(root,'hang');
 writeFileSync(fake,`(async()=>{const fs=require('node:fs');if(fs.existsSync(${JSON.stringify(hang)})){
 const {processIdentity}=await import(${JSON.stringify(new URL('../src/process-identity.ts',import.meta.url).href)});
 fs.writeFileSync(${JSON.stringify(marker)},JSON.stringify({pid:process.pid,identity:processIdentity(process.pid)}));setInterval(()=>{},1000);
 }else{fs.writeFileSync(${JSON.stringify(marker)},'entered');console.log('native forwarded')}})().catch(()=>process.exit(1))`);
 const gate=await writeMetadataUiGate(root,{executable:process.execPath,args:[fake]}),session='00000000-0000-4000-8000-000000000001';
 const supervisor=join(root,'supervisor.mjs');
 writeFileSync(supervisor,`import {attachWorkerJob} from ${JSON.stringify(new URL('../src/windows-job.ts',import.meta.url).href)};
 import {processIdentity} from ${JSON.stringify(new URL('../src/process-identity.ts',import.meta.url).href)};
 import {execFileSync} from 'node:child_process';
 attachWorkerJob(process.argv[2],process.pid,processIdentity(process.pid));let result;
 try{result={status:0,stdout:execFileSync(${JSON.stringify(gate.command.executable)},JSON.parse(process.argv[3]),{windowsHide:true,encoding:'utf8',timeout:5000})};}
 catch(error){result={status:error.status,stdout:String(error.stdout??''),stderr:String(error.stderr??'')};}
 process.stdout.write(JSON.stringify(result),()=>process.exit(0));`);
 const stopped=async(id:string)=>{
  const end=Date.now()+5000;let remaining=inspectWorkerJob(id);
  if(remaining>0)inspectWorkerJob(id,true);
  while((remaining=inspectWorkerJob(id))>0&&Date.now()<end)await delay(25);
  assert.equal(remaining,-1,'The probe containment must be closed with no live child');
 };
 const id=randomUUID(),high=spawn(process.execPath,[supervisor,id,JSON.stringify(['--remote','ws://127.0.0.1:1234','--model','gpt-6-luna','-c','model_reasoning_effort="high"','resume',session])],{windowsHide:true,stdio:'ignore'});
 try{
  const end=Date.now()+10000;
  while(!existsSync(join(gate.receipts,session+'.json'))&&high.exitCode===null&&Date.now()<end)await delay(50);
  assert.equal(existsSync(marker),false,'A metadata-only High UI must never enter the native CLI');
  assert.equal(high.exitCode,null);const receipt=JSON.parse(readFileSync(join(gate.receipts,session+'.json'),'utf8'));
  assert.equal(processIdentity(receipt.pid),receipt.identity);assert.equal(receipt.session,session);assert.ok(inspectWorkerJob(id)>1);
 }finally{
  // The owned ChildProcess handle also covers failure before job attachment/publication.
  if(high.exitCode===null&&high.signalCode===null)high.kill();
  if(high.exitCode===null&&high.signalCode===null)await new Promise<void>(resolve=>high.once('exit',()=>resolve()));
  await stopped(id);
 }
 const run=async(args:string[])=>{
  const probe=randomUUID();
  try{return JSON.parse((await promisify(execFile)(process.execPath,[supervisor,probe,JSON.stringify(args)],{windowsHide:true,timeout:10000})).stdout) as {status:number|null;stdout:string};}
  finally{await stopped(probe);}
 };
 for(const args of [
  [],['exec','--model','gpt-6-luna','-c','model_reasoning_effort="high"','run'],
  ['--model','gpt-6-luna','-c','model_reasoning_effort="high"'],
  ['--remote','ws://127.0.0.1:1234','--model','gpt-6-sol','-c','model_reasoning_effort="high"','resume',session],
  ['--remote','ws://127.0.0.1:1234','--model','gpt-6-luna','-c','model_reasoning_effort="low"','--config','model_reasoning_effort="high"','resume',session],
  ['--remote=ws://127.0.0.1:1234','--model','gpt-6-luna','-c','model_reasoning_effort="high"','resume',session],
 ]){
  assert.equal((await run(args)).status,78);
  assert.equal(existsSync(marker),false,'Unqualified UI arguments must not enter the native CLI');
 }
 for(const args of [['--remote','ws://127.0.0.1:1234','--model','gpt-6-luna','-c','model_reasoning_effort="low"','resume',session],['--version'],['app-server','--listen','stdio://'],['app-server','--listen','ws://127.0.0.1:0','--ws-auth','capability-token','--ws-token-sha256','a'.repeat(64)]]){
  const result=await run(args);assert.equal(result.status,0);assert.match(result.stdout,/native forwarded/);
 }
 assert.equal(readdirSync(gate.receipts).length,1);
 writeFileSync(hang,'exercise wrapper timeout');
 assert.equal((await run(['app-server'])).status,null);
 const child=JSON.parse(readFileSync(marker,'utf8'));assert.notEqual(processIdentity(child.pid),child.identity,'A timed-out wrapper must not leave its native child alive');
});
