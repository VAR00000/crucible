import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {closeSync,existsSync,linkSync,openSync,realpathSync,unlinkSync,writeFileSync,writeSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {attachWorkerJob,inspectWorkerJob,stopOwnedProcess,workerJobMembership} from '../src/windows-job.ts';
import {processIdentity} from '../src/process-identity.ts';
import {createSuiteScratch,finishSuiteScratch,reapStoppedSuites,reportBytes} from './suite-scratch.ts';
import {writeSuiteAtomicFile} from './suite-atomic-file.ts';
import {checkLocalDependencies} from './verification-setup.ts';
import {runFullSuite} from './full-suite.ts';

if(process.platform!=='win32')throw Error('Test scratch containment requires native Windows');
const fast=process.argv.includes('--fast'),args=process.argv.slice(2).filter(arg=>arg!=='--fast');
const root=realpathSync.native(fileURLToPath(new URL('../',import.meta.url)));
const valueOptions=new Set(['--test-name-pattern','--test-skip-pattern','--test-reporter','--test-reporter-destination','--test-concurrency','--test-timeout','--test-shard','--test-rerun-failures','--test-global-setup','--test-coverage-include','--test-coverage-exclude','--test-coverage-lines','--test-coverage-functions','--test-coverage-branches']);
const files:string[]=[];
let filtered=false;
for(let n=0;n<args.length;n++){
 const arg=args[n]!;
 if(arg==='--'){files.push(...args.slice(n+1));break;}
 if(/^--test-name-pattern(?:=|$)/.test(arg))filtered=true;
 if(valueOptions.has(arg)){n++;continue;}
 if(!arg.startsWith('-'))files.push(arg);
}
// Every run: borrowed dependencies make executable receipts resolve into another checkout.
await checkLocalDependencies(root);
// No file arguments: run every non-live test file one at a time (`--fast` leaves out the Temporal-server tests).
if(!files.length&&!filtered&&realpathSync.native(process.cwd()).toLowerCase()===root.toLowerCase()){
 process.exitCode=await runFullSuite(root,{fast,passThrough:args});
 process.exit();
}
const base=join(tmpdir(),'herdr-factory-tests');
await reapStoppedSuites(base);
const run=createSuiteScratch(base),gate=join(run.root,'start');
// Factory commands under test never start a dashboard for their scratch state.
const env:NodeJS.ProcessEnv={...process.env,TEMP:run.temporary,TMP:run.temporary,TMPDIR:run.temporary,
 SWC_NATIVE_BINDING_CACHE:join(run.temporary,'swc-cache'),HERDR_FACTORY_DASHBOARD:'off'};
delete env.NODE_TEST_CONTEXT;
const log=openSync(join(run.root,'output.log'),'wx');let bytes=0,code=1;
const child=spawn(process.execPath,[fileURLToPath(new URL('./suite-worker.ts',import.meta.url)),gate,
 ...args,...(files.length?[]:['test/*.test.ts'])],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
const exited=once(child,'close');
const record=(stream:NodeJS.WriteStream)=>(data:Buffer)=>{
 stream.write(data);
 const size=Math.min(data.length,reportBytes-bytes);
 if(size>0){writeSync(log,data,0,size);bytes+=size;}
};
child.stdout.on('data',record(process.stdout));child.stderr.on('data',record(process.stderr));
let identity:string|undefined;
const stop=()=>{if(identity&&inspectWorkerJob(run.id)>0)inspectWorkerJob(run.id,true);};
process.once('SIGINT',stop);process.once('SIGTERM',stop);
try{
 if(!child.pid||(identity=processIdentity(child.pid))===undefined)throw Error('Test worker identity unavailable');
 attachWorkerJob(run.id,child.pid,identity);
 const owner=`${run.id}|${child.pid}|${identity}`,gateHandshake=process.env.HERDR_FACTORY_TEST_GATE_HANDSHAKE,staging=join(run.root,`${randomUUID()}.gate`);
 const gateOwnerIdentity=processIdentity(child.pid),gateOwnerMembership=workerJobMembership(run.id,child.pid,identity);
 if(gateOwnerIdentity!==identity||gateOwnerMembership!=='owned')throw Error('Test worker ownership changed before gate publication');
 try{
  writeFileSync(staging,owner,{flag:'wx'});
  const partialGate=!!gateHandshake&&process.env.HERDR_FACTORY_TEST_PARTIAL_GATE==='1';
  if(partialGate)writeFileSync(gate,'',{flag:'wx'});
  if(gateHandshake){
   if(partialGate&&process.env.HERDR_FACTORY_TEST_READY_AFTER_OBSERVED==='1'){
    const observationDeadline=Date.now()+5000;
    while(!existsSync(`${gateHandshake}.observed`)){if(Date.now()>observationDeadline)throw Error('Test owner observation handshake timed out');await delay(10);}
   }
   writeSuiteAtomicFile(`${gateHandshake}.ready`,JSON.stringify({gate,owner,gateVisibleAtPause:existsSync(gate),gateOwnerPid:child.pid,gateOwnerIdentity,
    gateOwnerMembership}));
   const deadline=Date.now()+5000;
   while(!existsSync(`${gateHandshake}.release`)){if(Date.now()>deadline)throw Error('Test gate publication handshake timed out');await delay(10);}
  }
  if(partialGate)writeFileSync(gate,owner);
  else{linkSync(staging,gate);unlinkSync(staging);}
 }catch(error){if(existsSync(staging))unlinkSync(staging);throw error;}
 code=(await exited)[0]??1;
}catch(error){
 stop();
 if(child.pid&&identity&&processIdentity(child.pid)===identity)stopOwnedProcess(child.pid,identity);
 await exited.catch(()=>{});
 console.error(error);
}finally{
 process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);
 closeSync(log);
 await finishSuiteScratch(base,run.id,code!==0);
}
process.exitCode=code;
