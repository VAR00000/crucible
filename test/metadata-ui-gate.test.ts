import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn,execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,writeFileSync,existsSync,readFileSync,readdirSync,watch} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {addAbortListener} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {writeMetadataUiGate} from './live/metadata-ui-gate.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';

test('metadata predecessor UI is held without entering the CLI while Low and app-server launches pass through',{timeout:180_000},async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-metadata-gate-')),marker=join(root,'entered.txt'),fake=join(root,'native.cjs'),hang=join(root,'hang');
 writeFileSync(fake,`(async()=>{const fs=require('node:fs');if(fs.existsSync(${JSON.stringify(hang)})){
 const {processIdentity}=await import(${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)});
 fs.writeFileSync(${JSON.stringify(marker)},JSON.stringify({pid:process.pid,identity:processIdentity(process.pid)}));setInterval(()=>{},1000);
 }else{fs.writeFileSync(${JSON.stringify(marker)},'entered');console.log('native forwarded')}})().catch(()=>process.exit(1))`);
 const gate=await writeMetadataUiGate(root,{executable:process.execPath,args:[fake]}),session='00000000-0000-4000-8000-000000000001';
 const supervisor=join(root,'supervisor.mjs');
 writeFileSync(supervisor,`import {attachWorkerJob} from ${JSON.stringify(new URL('../src/platform/windows-job.ts',import.meta.url).href)};
 import {processIdentity} from ${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)};
 import {execFileSync} from 'node:child_process';
 attachWorkerJob(process.argv[2],process.pid,processIdentity(process.pid));let result;
 const timeout=Number(process.argv[4]??0);
 try{result={status:0,stdout:execFileSync(${JSON.stringify(gate.command.executable)},JSON.parse(process.argv[3]),{windowsHide:true,encoding:'utf8',timeout})};}
 catch(error){result={status:error.status,code:error.code,stdout:String(error.stdout??''),stderr:String(error.stderr??'')};}
 process.stdout.write(JSON.stringify(result),()=>process.exit(0));`);
 const stopped=async(id:string)=>{
  const end=Date.now()+5000;let remaining=inspectWorkerJob(id);
  if(remaining>0)inspectWorkerJob(id,true);
  while((remaining=inspectWorkerJob(id))>0&&Date.now()<end)await delay(25);
  assert.equal(remaining,-1,'The probe containment must be closed with no live child');
 };
 // Keep the intended hold alive until the test observes it and closes its job.
 const id=randomUUID(),receiptPath=join(gate.receipts,session+'.json');
 const high=spawn(process.execPath,[supervisor,id,JSON.stringify(['--remote','ws://127.0.0.1:1234','--model',testModel.modelId,'-c','model_reasoning_effort="high"','resume',session]),'0'],
   {windowsHide:true,stdio:['ignore','pipe','pipe']});
 const closed=new Promise<void>(resolve=>high.once('close',()=>resolve()));
 let diagnostics='';
 high.on('error',error=>{diagnostics+=String(error);});
 for(const stream of [high.stdout,high.stderr])stream.on('data',chunk=>{diagnostics+=chunk;});
 try{
  const {promise,resolve,reject}=Promise.withResolvers<void>();
  const check=()=>{if(existsSync(receiptPath))resolve();};
  const watcher=watch(gate.receipts,check).once('error',reject);
  const aborted=addAbortListener(t.signal,()=>reject(t.signal.reason));
  try{
   check();
   await Promise.race([promise,closed.then(()=>assert.fail(diagnostics||'The metadata hold exited before publishing its receipt'))]);
  }finally{watcher.close();aborted[Symbol.dispose]();}
  assert.equal(existsSync(marker),false,'A metadata-only High UI must never enter the native CLI');
  assert.equal(high.exitCode,null,diagnostics);
  assert.equal(high.signalCode,null,diagnostics);
  const receipt=JSON.parse(readFileSync(receiptPath,'utf8'));
  assert.equal(processIdentity(receipt.pid),receipt.identity);assert.equal(receipt.session,session);assert.ok(inspectWorkerJob(id)>1);
 }finally{
  // The owned ChildProcess handle also covers failure before job attachment/publication.
  if(high.exitCode===null&&high.signalCode===null)high.kill();
  await closed;
  await stopped(id);
 }
 const run=async(args:string[],timeout=0)=>{
  const probe=randomUUID();
  try{return JSON.parse((await promisify(execFile)(process.execPath,[supervisor,probe,JSON.stringify(args),String(timeout)],{windowsHide:true,signal:t.signal})).stdout) as {status:number|null;code?:string;stdout:string;stderr?:string};}
  finally{await stopped(probe);}
 };
 for(const args of [
  [],['exec','--model',testModel.modelId,'-c','model_reasoning_effort="high"','run'],
  ['--model',testModel.modelId,'-c','model_reasoning_effort="high"'],
  ['--remote','ws://127.0.0.1:1234','--model','gpt-6-sol','-c','model_reasoning_effort="high"','resume',session],
  ['--remote','ws://127.0.0.1:1234','--model',testModel.modelId,'-c','model_reasoning_effort="low"','--config','model_reasoning_effort="high"','resume',session],
  ['--remote=ws://127.0.0.1:1234','--model',testModel.modelId,'-c','model_reasoning_effort="high"','resume',session],
 ]){
  const result=await run(args);assert.equal(result.status,78,result.stderr??'');
  assert.equal(existsSync(marker),false,'Unqualified UI arguments must not enter the native CLI');
 }
 for(const args of [['--remote','ws://127.0.0.1:1234','--model',testModel.modelId,'-c','model_reasoning_effort="low"','resume',session],['--version'],['app-server','--listen','stdio://'],['app-server','--listen','ws://127.0.0.1:0','--ws-auth','capability-token','--ws-token-sha256','a'.repeat(64)]]){
  const result=await run(args);assert.equal(result.status,0,result.stderr??'');assert.match(result.stdout,/native forwarded/);
 }
 assert.equal(readdirSync(gate.receipts).length,1);
 writeFileSync(hang,'exercise wrapper timeout');
 const timedOut=await run(['app-server'],5000);
 assert.equal(timedOut.status,null,timedOut.stderr??'');
 assert.equal(timedOut.code,'ETIMEDOUT');
 const child=JSON.parse(readFileSync(marker,'utf8'));assert.notEqual(processIdentity(child.pid),child.identity,'A timed-out wrapper must not leave its native child alive');
});
