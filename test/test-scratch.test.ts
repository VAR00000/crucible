import './require-harness.ts';
import {dashboardNodeOptions} from '../src/dashboard/dashboard-runtime.ts';
import assert from 'node:assert/strict';
import childProcess,{execFile,spawn} from 'node:child_process';
import fs,{existsSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {basename,dirname,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {test,type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';
import {createSuiteScratch,finishSuiteScratch,reapStoppedSuites,reportBytes,reportLimit} from './suite-scratch.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {inspectTestLeftovers} from '../src/install/test-leftovers.ts';
import {attachWorkerJob,inspectWorkerJob,stopOwnedProcess,workerJobMembership} from '../src/platform/windows-job.ts';
import {randomUUID} from 'node:crypto';
import {writeSuiteAtomicFile} from './suite-atomic-file.ts';
import {buildHoldExecutable} from './hold-executable.ts';

const execute=promisify(execFile);
type NestedInvocationOwner={controllerPid:number;controllerIdentity:string;jobId:string;ownerPid:number;ownerIdentity:string;membership:string};
async function cleanupNestedTestScratch(root:string,controllers:Array<{pid:number;identity:string}>,owners:NestedInvocationOwner[],assertionsPassed:boolean){
 let shutdownVerified=owners.length>0&&owners.length===controllers.length;
 for(const owner of owners){
  if(owner.membership!=='owned')shutdownVerified=false;
  const ownerIsExact=processIdentity(owner.ownerPid)===owner.ownerIdentity;
  const membership=ownerIsExact?workerJobMembership(owner.jobId,owner.ownerPid,owner.ownerIdentity):'exited';
  if(owner.membership==='owned'&&(!ownerIsExact||membership==='owned')){
   if(inspectWorkerJob(owner.jobId)>0)inspectWorkerJob(owner.jobId,true);
  }else if(ownerIsExact){stopOwnedProcess(owner.ownerPid,owner.ownerIdentity);shutdownVerified=false;}
  const deadline=Date.now()+5000;
  while(Date.now()<deadline&&(processIdentity(owner.ownerPid)===owner.ownerIdentity||inspectWorkerJob(owner.jobId)>0))await delay(20);
  if(processIdentity(owner.ownerPid)===owner.ownerIdentity||inspectWorkerJob(owner.jobId)>0)shutdownVerified=false;
 }
 for(const controller of controllers){
  if(processIdentity(controller.pid)===controller.identity)stopOwnedProcess(controller.pid,controller.identity);
  const deadline=Date.now()+5000;
  while(Date.now()<deadline&&processIdentity(controller.pid)===controller.identity)await delay(20);
  if(processIdentity(controller.pid)===controller.identity)shutdownVerified=false;
 }
 if(!shutdownVerified||!assertionsPassed)return false;
 rmSync(root,{recursive:true,force:true});
 return true;
}
// Keep the outer harness short enough for the legacy Windows C# compiler used
// by the native containment helper; every harness root has explicit teardown.
const harnessTemp=process.env.HERDR_FACTORY_TEST_NESTED_TEMP??
 (process.platform==='win32'?join(homedir(),'AppData','Local','Temp'):tmpdir());
mkdirSync(harnessTemp,{recursive:true});

function ownedFixtureProcesses(t:TestContext){
 const root=mkdtempSync(join(harnessTemp,'hf-reap-'));
 const children:Array<{pid:number;identity:string;closed:Promise<unknown>}>=[];
 t.after(async()=>{
  for(const {pid,identity,closed} of children){
   if(processIdentity(pid)===identity)stopOwnedProcess(pid,identity);
   await closed;
  }
  rmSync(root,{recursive:true,force:true});
 });
 const env:NodeJS.ProcessEnv={...process.env,TEMP:root,TMP:root,TMPDIR:root};
 delete env.NODE_TEST_CONTEXT;
 function launch(executable:string,args:string[],environment:NodeJS.ProcessEnv=env){
  const child=spawn(executable,args,{env:environment,windowsHide:true,stdio:'ignore'});
  const closed=once(child,'close');
  assert.ok(child.pid);
  const identity=processIdentity(child.pid);
  assert.ok(identity);
  const owned={pid:child.pid,identity,closed};
  children.push(owned);
  return owned;
 }
 async function stoppedRun(){
  const base=join(root,'runs'),run=createSuiteScratch(base);
  const owner=launch(process.execPath,['-e','setInterval(()=>{},1000)']);
  stopOwnedProcess(owner.pid,owner.identity);
  await owner.closed;
  writeFileSync(join(run.root,'owner.json'),JSON.stringify({version:1,id:run.id,pid:owner.pid,identity:owner.identity}));
  return {base,run,owner};
 }
 // Windows image names carry .exe; Linux command names do not.
 const fakeService=(name:string)=>buildHoldExecutable(root,process.platform==='win32'?name:name.replace(/\.exe$/,''),env);
 return {root,env,launch,stoppedRun,fakeService};
}

for(const partial of [false,true])test(`an ended run with ${partial?'a partial':'no'} worker gate cannot stop a named job`,async t=>{
 const {launch,stoppedRun}=ownedFixtureProcesses(t),{base,run}=await stoppedRun();
 const foreign=launch(process.execPath,['-e','setInterval(()=>{},1000)']);
 attachWorkerJob(run.id,foreign.pid,foreign.identity);
 if(partial)writeFileSync(join(run.root,'start'),`${run.id}|${foreign.pid}|`);
 await reapStoppedSuites(base);
 assert.equal(processIdentity(foreign.pid),foreign.identity,'An incomplete gate cannot authorize a stop');
 assert.equal(existsSync(run.root),true);
 const notes:string[]=[];
 await inspectTestLeftovers([base],note=>notes.push(note));
 assert.ok(notes.some(note=>note.includes('invalid test worker gate')));
});

test('a reused wrapper PID cannot authorize stopping a different job',async t=>{
 const {launch,stoppedRun}=ownedFixtureProcesses(t),{base,run,owner}=await stoppedRun();
 const gate=`${run.id}|${owner.pid}|${owner.identity}`;
 writeFileSync(join(run.root,'start'),gate);
 const member=launch(process.execPath,['-e','setInterval(()=>{},1000)']),job=randomUUID();
 attachWorkerJob(job,member.pid,member.identity);
 assert.notEqual(processIdentity(process.pid),member.identity);
 writeFileSync(join(run.temporary,'started.json'),JSON.stringify({id:job,wrapperPid:process.pid,wrapperIdentity:member.identity}));
 writeFileSync(join(run.temporary,'check-owner.json'),JSON.stringify({owner:gate}));
 await reapStoppedSuites(base);
 assert.equal(processIdentity(member.pid),member.identity,'A reused wrapper PID cannot bind a job to a test');
 assert.equal(existsSync(run.root),true);
 const notes:string[]=[];
 await inspectTestLeftovers([base],note=>notes.push(note));
 assert.ok(notes.some(note=>note.includes('foreign membership')));
});

test('a wrapper with unreadable membership leaves the job and scratch in place',async t=>{
 const {launch,stoppedRun}=ownedFixtureProcesses(t),{base,run,owner}=await stoppedRun();
 const gate=`${run.id}|${owner.pid}|${owner.identity}`,job=randomUUID();
 const member=launch(process.execPath,['-e','setInterval(()=>{},1000)']);
 attachWorkerJob(job,member.pid,member.identity);
 writeFileSync(join(run.root,'start'),gate);
 writeFileSync(join(run.temporary,'started.json'),JSON.stringify({id:job,wrapperPid:member.pid,wrapperIdentity:member.identity}));
 writeFileSync(join(run.temporary,'check-owner.json'),JSON.stringify({owner:gate}));
 const executeSync=childProcess.execFileSync,readSync=fs.readFileSync;
 // Windows asks a helper for the membership, Linux reads the job's own record (#1096).
 const mock=process.platform==='linux'?t.mock.method(fs,'readFileSync',(...input:unknown[])=>{
  if(String(input[0]).includes(job))throw Error('Fixture membership probe denied');
  return Reflect.apply(readSync,fs,input);
 }):t.mock.method(childProcess,'execFileSync',(file:string,args?:string[],...options:unknown[])=>{
  if(args?.[0]==='member'&&args[1]===job)throw Error('Fixture membership probe denied');
  return Reflect.apply(executeSync,childProcess,[file,args,...options]);
 });
 syncBuiltinESMExports();
 const warnings=t.mock.method(console,'warn',()=>{});
 try{await reapStoppedSuites(base);}
 finally{mock.mock.restore();syncBuiltinESMExports();}
 assert.match(warnings.mock.calls.flatMap(call=>call.arguments).join('\n'),/Fixture membership probe denied/);
 assert.equal(processIdentity(member.pid),member.identity);
 assert.equal(existsSync(run.root),true);
});

test('reap preserves dashboard state and Temporal data that resolve outside scratch',async t=>{
 const {root,env,launch,stoppedRun,fakeService}=ownedFixtureProcesses(t),{base,run,owner}=await stoppedRun();
 const gate=`${run.id}|${owner.pid}|${owner.identity}`,outside=join(root,'outside');
 writeFileSync(join(run.root,'start'),gate);
 mkdirSync(outside);writeFileSync(join(outside,'temporal.sqlite'),'fixture data');
 const alias=join(run.temporary,'junction');symlinkSync(outside,alias,'junction');
 const source=join(root,'src'),dashboard=join(source,'dashboard.ts');
 mkdirSync(source);writeFileSync(dashboard,'setInterval(()=>{},1000);');
 const bound={...env,TEMP:run.temporary,HERDR_FACTORY_CHECK_OWNER:gate};
 const temporal=await fakeService('temporal.exe');
 const services=[launch(process.execPath,[dashboard,'--state',alias,'--port','8242'],bound),
  launch(temporal,['server','start-dev','--db-filename',join(alias,'temporal.sqlite')],bound)];
 const warnings=t.mock.method(console,'warn',()=>{});
 await reapStoppedSuites(base);
 assert.deepEqual(services.map(service=>processIdentity(service.pid)),services.map(service=>service.identity));
 assert.equal(existsSync(run.root),true);
 const notes:string[]=[];
 await inspectTestLeftovers([base],note=>notes.push(note));
 assert.match(notes.join('\n'),/Dashboard state resolves outside scratch/);
 assert.match(notes.join('\n'),/Temporal data resolves outside scratch/);
 assert.match(warnings.mock.calls.flatMap(call=>call.arguments).join('\n'),/reparse point/);
});

test('a protected listener keeps a verified test job running',async t=>{
 const {root,env,launch,stoppedRun}=ownedFixtureProcesses(t),{base,run}=await stoppedRun();
 const sources=join(root,'src'),dashboard=join(sources,'dashboard.ts'),state=join(run.temporary,'state');
 mkdirSync(sources);mkdirSync(state);
 // Linux reads listeners from /proc, so the fixture really listens on the protected port there.
 writeFileSync(dashboard,process.platform==='win32'?'setInterval(()=>{},1000);'
  :"require('node:net').createServer().listen(8240,'127.0.0.1',()=>require('node:fs').writeFileSync(process.env.LISTENING_MARKER,'listening'));setInterval(()=>{},1000);");
 writeFileSync(join(state,'factory.sqlite'),'fixture state');
 const listening=join(root,'listening');
 const member=launch(process.execPath,[dashboard,'--state',state,'--port','8242'],{...env,LISTENING_MARKER:listening});
 if(process.platform!=='win32'){
  for(const deadline=Date.now()+5000;!existsSync(listening)&&Date.now()<deadline;)await delay(20);
  if(!existsSync(listening))return t.skip('Port 8240 is already in use on this machine');
 }
 attachWorkerJob(run.id,member.pid,member.identity);
 writeFileSync(join(run.root,'start'),run.id+'|'+member.pid+'|'+member.identity);
 const executeSync=childProcess.execFileSync;
 const mock=t.mock.method(childProcess,'execFileSync',(file:string,args?:string[],...options:unknown[])=>{
  if(basename(file)==='netstat.exe')return 'TCP 127.0.0.1:8240 0.0.0.0:0 LISTENING '+member.pid;
  return Reflect.apply(executeSync,childProcess,[file,args,...options]);
 });
 syncBuiltinESMExports();
 const notes:string[]=[];
 const warnings=t.mock.method(console,'warn',()=>{});
 try{
  await inspectTestLeftovers([base],note=>notes.push(note));
  await reapStoppedSuites(base);
 }finally{mock.mock.restore();syncBuiltinESMExports();}
 assert.equal(processIdentity(member.pid),member.identity);
 assert.ok(notes.some(note=>note.includes('listening on protected port 8240')));
 assert.match(warnings.mock.calls.flatMap(call=>call.arguments).join('\n'),/listening on protected port 8240/);
 assert.equal(existsSync(run.root),true);
});

test('successful teardown retains evidence of a Herdr service outside the test job',async t=>{
 const {root,env,launch,fakeService}=ownedFixtureProcesses(t),core=await fakeService('hc.exe');
 const marker=join(root,'ready'),release=join(root,'release'),fixture=join(root,'escape.test.mjs');
 writeFileSync(fixture,`import ${JSON.stringify(new URL('./require-harness.ts',import.meta.url).href)};
  import {existsSync,writeFileSync} from 'node:fs';
  import {setTimeout as delay} from 'node:timers/promises';
  import {test} from 'node:test';
  test('release once the service is running',async()=>{
   writeFileSync(${JSON.stringify(marker)},JSON.stringify({tmp:process.env.TEMP,owner:process.env.HERDR_FACTORY_CHECK_OWNER}));
   for(let n=0;n<250&&!existsSync(${JSON.stringify(release)});n++)await delay(20);
   if(!existsSync(${JSON.stringify(release)}))throw Error('Release missing');
  });`);
 const run=execute(process.execPath,['test/run-tests.ts',fixture],{env,windowsHide:true,timeout:20_000});
 const result=run.then(value=>({value,error:undefined}),error=>({value:undefined,error}));
 const deadline=Date.now()+10_000;
 while(!existsSync(marker)&&Date.now()<deadline)await delay(20);
 let service:ReturnType<typeof launch>;
 try{
  assert.ok(existsSync(marker));
  const {tmp,owner}=JSON.parse(readFileSync(marker,'utf8'));
  const session=`factory-test-${randomUUID()}`;
  service=launch(core,[],{...env,TEMP:tmp,HERDR_FACTORY_CHECK_OWNER:owner,HC_SESSION:session});
 }finally{writeFileSync(release,'ready');}
 const completion=await result;
 assert.ifError(completion.error);
 assert.match(completion.value!.stderr,/Herdr test session.*outside verified test jobs/);
 const {tmp}=JSON.parse(readFileSync(marker,'utf8'));
 assert.equal(existsSync(dirname(tmp)),true,'The finished run must keep the service ownership evidence');
 const observed=await inspectTestLeftovers([dirname(dirname(tmp))]);
 assert.ok(observed.some(item=>item.pid===service.pid&&item.kind==='herdr'));
});

test('harness startup skips truncated owner evidence and still runs the requested test',async t=>{
 const {root,env}=ownedFixtureProcesses(t),bad=createSuiteScratch(join(root,'herdr-factory-tests'));
 writeFileSync(join(bad.root,'owner.json'),'{');
 const fixture=join(root,'next.test.mjs');
 writeFileSync(fixture,`import {test} from 'node:test';test('successor ran',()=>{});`);
 const {stdout,stderr}=await execute(process.execPath,['test/run-tests.ts','--test-reporter=tap',fixture],{env,windowsHide:true,timeout:20_000});
 assert.match(stdout,/ok 1 - successor ran/);
 assert.match(stderr,/owner\.json/);
 assert.equal(existsSync(bad.root),true);
});

for(const fail of [false,true])test(`standard test command removes bulky scratch after ${fail?'failure':'success'}`,async t=>{
 const root=mkdtempSync(join(harnessTemp,'hf-scr-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const fixture=join(root,'fixture.test.mjs'),marker=join(root,'scratch.txt');
 writeFileSync(fixture,`import {test} from 'node:test';import {mkdtempSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
 test('leaking fixture',()=>{const scratch=mkdtempSync(join(tmpdir(),'hf-leaking-'));writeFileSync(${JSON.stringify(marker)},JSON.stringify({scratch,swcCache:process.env.SWC_NATIVE_BINDING_CACHE}));writeFileSync(join(scratch,'build.bin'),Buffer.alloc(1024*1024));${fail?"throw Error('expected fixture failure');":''}});`);
 const command=JSON.parse(readFileSync(resolve('package.json'),'utf8')).scripts.test.split(' ') as string[];
 assert.equal(command.shift(),'node');
 const args=command.filter(part=>part!=='test/*.test.ts');
 let code=0;
 const cache=join(root,'unusable-cache');writeFileSync(cache,'A file cannot be a cache directory.');
 const env:NodeJS.ProcessEnv={...process.env,TEMP:root,TMP:root,TMPDIR:root,SWC_NATIVE_BINDING_CACHE:cache};delete env.NODE_TEST_CONTEXT;
 try{await execute(process.execPath,[...args,fixture],{env,windowsHide:true,timeout:30000});}
 catch(error){code=(error as {code:number}).code;}
 assert.equal(code,fail?1:0,'Original suite verdict is preserved');
 const {scratch,swcCache}=JSON.parse(readFileSync(marker,'utf8'));
 try{
  assert.equal(swcCache,join(dirname(scratch),'swc-cache'),'SWC must use disposable, writable suite scratch');
  assert.equal(existsSync(scratch),false,'Completed tests must not retain temporary build trees');
 }
 finally{rmSync(scratch,{recursive:true,force:true});}
});

test('scratch removal preserves junction targets and caps retained failure reports',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-scratch-boundary-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const base=join(root,'runs'),target=join(root,'paused-work');mkdirSync(target);writeFileSync(join(target,'source.txt'),'preserve');
 const linked=join(root,'linked-registry');symlinkSync(target,linked,'junction');
 assert.throws(()=>createSuiteScratch(linked),/reparse point/,'A redirected registry must not authorize cleanup elsewhere');
 for(let n=0;n<reportLimit+2;n++){
  const run=createSuiteScratch(base);
  writeFileSync(join(run.root,'start'),run.id+'|2147483647|'+run.identity);
  symlinkSync(target,join(run.temporary,'outside'),'junction');
  writeFileSync(join(run.root,'output.log'),'failure details');
  await finishSuiteScratch(base,run.id,true);
  assert.equal(existsSync(run.root),false);
 }
 assert.equal(readFileSync(join(target,'source.txt'),'utf8'),'preserve');
 assert.equal(readdirSync(join(base,'reports')).length,reportLimit);
 const active=createSuiteScratch(base);writeFileSync(join(active.temporary,'keep'),'active');
 await reapStoppedSuites(base);
 assert.equal(existsSync(join(active.temporary,'keep')),true,'A live exact controller must retain its scratch');
 writeFileSync(join(active.root,'start'),active.id+'|2147483647|'+active.identity);
 await finishSuiteScratch(base,active.id,false);
});

test('scratch without an owner receipt is preserved regardless of age',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-scratch-abandoned-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const base=join(root,'runs');
 const leftover=join(base,randomUUID()),young=join(base,randomUUID());
 for(const directory of [leftover,young])mkdirSync(join(directory,'tmp'),{recursive:true});
 const active=createSuiteScratch(base);
 const later=Date.now()+2*86400_000;
 await reapStoppedSuites(base,Date.now());
 assert.equal(existsSync(leftover),true,'a fresh ownerless directory may still be starting');
 await reapStoppedSuites(base,later);
 assert.equal(existsSync(leftover),true,'age cannot establish ownership');
 assert.equal(existsSync(young),true);
 assert.equal(existsSync(active.root),true,'a live controller keeps its scratch');
 writeFileSync(join(active.root,'start'),active.id+'|2147483647|'+active.identity);
 await finishSuiteScratch(base,active.id,false);
});

test('next launch reclaims a killed controller only after its owned descendants stop',async t=>{
 const root=mkdtempSync(join(harnessTemp,'hf-scratch-interrupt-'));
 const marker=join(root,'scratch.txt'),fixture=join(root,'fixture.test.mjs');
 writeFileSync(fixture,`import {test} from 'node:test';import {mkdtempSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
 test('interrupted',async()=>{const scratch=mkdtempSync(join(tmpdir(),'hf-abandoned-'));writeFileSync(${JSON.stringify(marker)},JSON.stringify({scratch,owner:process.env.HERDR_FACTORY_CHECK_OWNER}));await new Promise(()=>{setInterval(()=>{},1000);});});`);
 const env:NodeJS.ProcessEnv={...process.env,TEMP:root,TMP:root,TMPDIR:root};delete env.NODE_TEST_CONTEXT;
 const wrapper=spawn(process.execPath,['test/run-tests.ts',fixture],{env,windowsHide:true,stdio:'ignore'});
 const exited=once(wrapper,'exit'),identity=processIdentity(wrapper.pid!);
 let runId:string|undefined,runRoot:string|undefined,externalId:string|undefined,externalExit:Promise<unknown>|undefined;
 t.after(async()=>{
  if(identity&&processIdentity(wrapper.pid!)===identity)stopOwnedProcess(wrapper.pid!,identity);
  await exited;
  if(runId&&inspectWorkerJob(runId)>0)inspectWorkerJob(runId,true);
  if(externalId&&inspectWorkerJob(externalId)>0)inspectWorkerJob(externalId,true);
  await externalExit;
  rmSync(root,{recursive:true,force:true});
 });
 const end=Date.now()+10000;while(!existsSync(marker)&&Date.now()<end)await delay(20);
 assert.ok(existsSync(marker),'Contained suite actually started');
 const {scratch,owner}=JSON.parse(readFileSync(marker,'utf8'));runRoot=dirname(dirname(scratch));runId=JSON.parse(readFileSync(join(runRoot,'owner.json'),'utf8')).id;
 assert.equal(owner.split('|')[0],runId,'The suite must replace any inherited outer check owner');
 const directory=join(scratch,'external');mkdirSync(directory);externalId=randomUUID();
 const manifest=join(directory,'invocation.json');
 writeFileSync(manifest,JSON.stringify({id:externalId,directory,cwd:root,executable:process.execPath,args:['-e','setInterval(()=>{},1000)'],timeoutMs:0}));
 // Launch outside the nested suite job, reproducing the Core service boundary.
 const external=spawn(process.execPath,['src/invocation-worker.ts',manifest],{env:{...process.env,HERDR_FACTORY_CHECK_OWNER:owner},windowsHide:true,stdio:'ignore'});
 externalExit=once(external,'close');
 const ready=Date.now()+10000;while(!existsSync(join(directory,'check-owner.json'))&&Date.now()<ready)await delay(20);
 assert.ok(existsSync(join(directory,'check-owner.json')),'External invocation has actual check-owner containment');
 assert.ok(identity);stopOwnedProcess(wrapper.pid!,identity);await exited;
 await reapStoppedSuites(dirname(runRoot),Date.now()+2*86400_000);
 assert.ok(inspectWorkerJob(runId!)<=0,'Kernel containment must be empty before deletion');
 assert.ok(inspectWorkerJob(externalId)<=0,'Core-style external containment must also be empty');
 assert.equal(existsSync(runRoot),false,'Interrupted scratch is reclaimed');
});

test('harness startup reports escaped test services of a killed controller and preserves all processes',async t=>{
 const root=mkdtempSync(join(harnessTemp,'hf-orphans-'));
 const env:NodeJS.ProcessEnv={...process.env,TEMP:root,TMP:root,TMPDIR:root};
 delete env.NODE_TEST_CONTEXT;
 const marker=join(root,'ready'),fixture=join(root,'interrupted.test.mjs'),next=join(root,'next.test.mjs');
 const harness=resolve('test/run-tests.ts');
 const guard=new URL('./require-harness.ts',import.meta.url).href;
 writeFileSync(fixture,`import ${JSON.stringify(guard)};
  import {writeFileSync} from 'node:fs';
  writeFileSync(${JSON.stringify(marker)},JSON.stringify({tmp:process.env.TEMP,owner:process.env.HERDR_FACTORY_CHECK_OWNER}));
  setInterval(()=>{},1000);`);
 writeFileSync(next,`import ${JSON.stringify(guard)}; import {test} from 'node:test'; test('successor',()=>{});`);
 const sources=join(root,'src'),dashboard=join(sources,'dashboard.ts'),worker=join(sources,'cli.ts');
 mkdirSync(sources);
 for(const entry of [dashboard,worker])writeFileSync(entry,'setInterval(()=>{},1000);');
 const suffix=process.platform==='win32'?'.exe':'';
 const core=await buildHoldExecutable(root,'hc'+suffix,env),temporal=join(root,'temporal'+suffix);
 writeFileSync(temporal,readFileSync(core),{mode:0o755});

 const processes:Array<{pid:number;identity:string;closed:Promise<unknown>}>=[];
 let nestedJob:string|undefined;
 t.after(async()=>{
  if(nestedJob&&inspectWorkerJob(nestedJob)>0)inspectWorkerJob(nestedJob,true);
  for(const {pid,identity,closed} of processes){
   if(processIdentity(pid)===identity)stopOwnedProcess(pid,identity);
   await closed;
  }
  rmSync(root,{recursive:true,force:true});
 });
 const launch=(executable:string,args:string[],environment:NodeJS.ProcessEnv)=>{
  const child=spawn(executable,args,{env:environment,windowsHide:true,stdio:'ignore'});
  const closed=once(child,'close');
  const identity=processIdentity(child.pid!);
  assert.ok(child.pid&&identity);
  const owned={pid:child.pid,identity,closed};
  processes.push(owned);
  return owned;
 };
 const controller=launch(process.execPath,[harness,fixture],env);
 const deadline=Date.now()+10_000;
 while(!existsSync(marker)&&Date.now()<deadline)await delay(20);
 assert.ok(existsSync(marker),'The test controller published its worker binding');
 const {tmp,owner}=JSON.parse(readFileSync(marker,'utf8'));
 assert.equal(owner.split('|')[0],basename(dirname(tmp)));
 nestedJob=owner.split('|')[0];
 const session=`factory-test-${randomUUID()}`;
 const bound={...env,TEMP:tmp,TMP:tmp,TMPDIR:tmp,HERDR_FACTORY_CHECK_OWNER:owner,HC_SESSION:session};
 const state=join(tmp,'dashboard-state');
 mkdirSync(state);writeFileSync(join(state,'factory.sqlite'),'fixture state');
 const leftovers=[launch(core,[],bound),launch(core,[],bound),
  launch(process.execPath,[...dashboardNodeOptions,'--no-warnings',dashboard,'--state',state,'--port','0'],bound),launch(temporal,['server','start-dev'],bound)];
 const unrelated=[launch(process.execPath,[dashboard,'--state',state,'--port','0'],{...bound,HERDR_FACTORY_CHECK_OWNER:undefined}),
  launch(process.execPath,[dashboard,'--state',state,'--port','8240'],bound),launch(process.execPath,[worker,'--state',state],bound),
  launch(core,[],{...bound,HC_SESSION:'owner-session'}),launch(temporal,['server','start-dev'],{...bound,TEMP:root})];
 const successor=()=>execute(process.execPath,[harness,next],{env,windowsHide:true,timeout:25_000});
 await successor();
 for(const {pid,identity} of leftovers)assert.equal(processIdentity(pid),identity,'The exact controller is live');

 stopOwnedProcess(controller.pid,controller.identity);
 await controller.closed;
 // A reused controller PID must not keep the dead run alive.
 const record=join(dirname(tmp),'owner.json');
 writeFileSync(record,JSON.stringify({...JSON.parse(readFileSync(record,'utf8')),pid:process.pid}));
 const notes:string[]=[];
 const observed=await inspectTestLeftovers([dirname(dirname(tmp))],note=>notes.push(note));
 assert.ok(leftovers.every(process=>observed.some(service=>service.pid===process.pid)));
 assert.ok(notes.some(note=>note.includes('protected port 8240')));
 assert.ok(notes.some(note=>note.includes('outside verified test jobs')));
 for(const {pid,identity} of leftovers)assert.equal(processIdentity(pid),identity,'Inspection only reports services');
 const {stderr}=await successor();
 assert.match(stderr,/Preserving test scratch/);
 assert.ok(stderr.includes(session));
 assert.match(stderr,/dashboard/i);
 assert.match(stderr,/Temporal dev server/);
 for(const {pid,identity} of [...leftovers,...unrelated])assert.equal(processIdentity(pid),identity,'Escaped or protected process preserved');
 assert.equal(existsSync(dirname(tmp)),true);
});

test('failed command preserves its verdict and only a bounded diagnostic log',async t=>{
 const root=mkdtempSync(join(harnessTemp,'hf-scratch-log-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const fixture=join(root,'fixture.test.mjs');
 writeFileSync(fixture,`import {test} from 'node:test';test('failed',()=>{console.log('x'.repeat(${reportBytes*2}));throw Error('expected');});`);
 const env:NodeJS.ProcessEnv={...process.env,TEMP:root,TMP:root,TMPDIR:root};delete env.NODE_TEST_CONTEXT;
 await assert.rejects(execute(process.execPath,['test/run-tests.ts',fixture],{env,windowsHide:true,timeout:15000,maxBuffer:reportBytes*4}),error=>(error as any).code===1);
 const reports=join(root,'herdr-factory-tests','reports'),logs=readdirSync(reports);
 assert.equal(logs.length,1);assert.equal(readFileSync(join(reports,logs[0]!)).length,reportBytes);
});

test('partial owner-gate publication reproduces the containment admission failure',async t=>{
 const root=mkdtempSync(join(harnessTemp,'hf-gate-red-'));let shutdownVerified=false;t.after(()=>{if(shutdownVerified)rmSync(root,{recursive:true,force:true});});
 const handshake=join(root,'handshake'),env:NodeJS.ProcessEnv={...process.env,TEMP:root,TMP:root,TMPDIR:root,HERDR_FACTORY_TEST_GATE_HANDSHAKE:handshake,HERDR_FACTORY_TEST_PARTIAL_GATE:'1',HERDR_FACTORY_TEST_READY_AFTER_OBSERVED:'1'};delete env.NODE_TEST_CONTEXT;
 const execution=execute(process.execPath,[resolve('test/run-tests.ts'),'--test-reporter=tap'],{cwd:root,env,windowsHide:true,timeout:15000});
 const waitFor=async(path:string)=>{const deadline=Date.now()+5000;while(!existsSync(path)&&Date.now()<deadline)await delay(10);assert.ok(existsSync(path),`Timed out waiting for ${path}`);};
 let ready:{owner:string;gateVisibleAtPause:boolean;gateOwnerPid:number;gateOwnerIdentity:string;gateOwnerMembership:string}|undefined,observed:any,setupError:unknown;
 try{
  await waitFor(`${handshake}.ready`);ready=JSON.parse(readFileSync(`${handshake}.ready`,'utf8'));
  await waitFor(`${handshake}.observed`);observed=JSON.parse(readFileSync(`${handshake}.observed`,'utf8'));
 }catch(error){setupError=error;}
 finally{writeFileSync(`${handshake}.release`,'release',{flag:'wx'});}
 let runError:unknown;try{await execution;}catch(error){runError=error;}
 if(ready){
  const [jobId,ownerPid,ownerIdentity]=ready.owner.split('|'),pid=Number(ownerPid);
  if(/^[a-zA-Z0-9-]{1,64}$/.test(jobId??'')&&Number.isSafeInteger(pid)&&pid>0&&/^\d{1,32}$/.test(ownerIdentity??'')){
   if(processIdentity(pid)===ownerIdentity&&inspectWorkerJob(jobId!)>0)inspectWorkerJob(jobId!,true);
   const deadline=Date.now()+5000;
   while(Date.now()<deadline&&(processIdentity(pid)===ownerIdentity||inspectWorkerJob(jobId!)>0))await delay(20);
   shutdownVerified=processIdentity(pid)!==ownerIdentity&&inspectWorkerJob(jobId!)<=0;
  }
 }
 if(setupError)throw setupError;
 assert.ok(shutdownVerified,'Retain scratch unless the exact owner process and Job Object are confirmed stopped');
 assert.equal(ready?.gateVisibleAtPause,true,'The injected legacy publication must expose the gate before writing its tuple');
 assert.equal(ready?.gateOwnerPid,observed?.processPid,'The partial reader must be the exact process attached by the producer');
 assert.equal(ready?.gateOwnerIdentity,observed?.processIdentity,'The same live process creation identity must be observed on both sides');
 assert.equal(ready?.gateOwnerMembership,'owned','The producer must prove Job Object membership before publishing');
 assert.equal(observed?.owner,'');assert.equal(observed?.ownerLength,0);
 assert.equal(observed?.pidMatches,false);assert.equal(observed?.membership,'not-checked-invalid-binding');
 assert.equal((runError as NodeJS.ErrnoException|undefined)?.code,1,'The real suite worker must reject the partial gate at the ownership admission guard');
 assert.match(String((runError as NodeJS.ErrnoException&{stderr?:string}|undefined)?.stderr),/Test check owner is outside its containment/);
});

test('suite worker cannot observe a partially published owner gate',async t=>{
 const root=mkdtempSync(join(harnessTemp,'hf-gate-'));let shutdownVerified=false;t.after(()=>{if(shutdownVerified)rmSync(root,{recursive:true,force:true});});
 mkdirSync(join(root,'test'));mkdirSync(join(root,'other'));
 const handshake=join(root,'handshake'),marker=join(root,'selected');
 writeFileSync(join(root,'test/selected.test.ts'),`import {test} from 'node:test';import {writeFileSync} from 'node:fs';test('selected',()=>writeFileSync(${JSON.stringify(marker)},'yes'));`);
 writeFileSync(join(root,'other/trap.test.mjs'),`import {test} from 'node:test';test('selected',()=>{throw Error('Recursive discovery escaped the explicit test directory');});`);
 const env:NodeJS.ProcessEnv={...process.env,TEMP:root,TMP:root,TMPDIR:root,HERDR_FACTORY_TEST_GATE_HANDSHAKE:handshake};delete env.NODE_TEST_CONTEXT;
 const execution=execute(process.execPath,[resolve('test/run-tests.ts'),'--test-reporter=tap'],{cwd:root,env,windowsHide:true,timeout:15000});
 const waitFor=async(path:string)=>{const deadline=Date.now()+5000;while(!existsSync(path)&&Date.now()<deadline)await delay(10);assert.ok(existsSync(path),`Timed out waiting for ${path}`);};
 let ready:{gate:string;owner:string;gateVisibleAtPause:boolean;gateOwnerPid:number;gateOwnerIdentity:string|undefined;gateOwnerMembership:string}|undefined,earlyObservation:any;
 let setupError:unknown;
 try{
  await waitFor(`${handshake}.ready`);const receivedReady=JSON.parse(readFileSync(`${handshake}.ready`,'utf8')) as NonNullable<typeof ready>;ready=receivedReady;
  if(receivedReady.gateVisibleAtPause){await waitFor(`${handshake}.observed`);earlyObservation=JSON.parse(readFileSync(`${handshake}.observed`,'utf8'));}
  else{await delay(150);assert.equal(existsSync(`${handshake}.observed`),false,'The waiting worker must not observe a gate before atomic publication');}
  assert.equal(existsSync(marker),false,'The selected test payload must not run while the gate publication is paused');
 }catch(error){setupError=error;}
 finally{writeFileSync(`${handshake}.release`,'release',{flag:'wx'});}
 let runError:unknown;try{await execution;}catch(error){runError=error;}
 if(ready){
  const [jobId,ownerPid,ownerIdentity]=ready.owner.split('|'),pid=Number(ownerPid);
  if(/^[a-zA-Z0-9-]{1,64}$/.test(jobId??'')&&Number.isSafeInteger(pid)&&pid>0&&/^\d{1,32}$/.test(ownerIdentity??'')){
   if(processIdentity(pid)===ownerIdentity&&inspectWorkerJob(jobId!)>0)inspectWorkerJob(jobId!,true);
   const deadline=Date.now()+5000;
   while(Date.now()<deadline&&(processIdentity(pid)===ownerIdentity||inspectWorkerJob(jobId!)>0))await delay(20);
   shutdownVerified=processIdentity(pid)!==ownerIdentity&&inspectWorkerJob(jobId!)<=0;
  }
 }
 if(setupError)throw setupError;
 assert.ok(shutdownVerified,'Retain scratch unless the exact owner process and Job Object are confirmed stopped');
 assert.ok(ready);
 const [,ownerPid,ownerIdentity]=ready.owner.split('|');
 assert.equal(ready.gateOwnerPid,Number(ownerPid));assert.equal(ready.gateOwnerIdentity,ownerIdentity);
 assert.equal(ready.gateOwnerMembership,'owned','The producer must confirm actual Job Object membership before gate publication');
 assert.equal(ready.gateVisibleAtPause,false,`The owner gate must remain absent while its complete tuple is staged; ready=${JSON.stringify(ready)} observation=${JSON.stringify(earlyObservation)}`);
 assert.equal(earlyObservation,undefined,'The waiting worker must not read a partial owner tuple');
 assert.equal(runError,undefined,'The valid nested options-only suite must complete after publication');
 await waitFor(`${handshake}.observed`);
 const observed=JSON.parse(readFileSync(`${handshake}.observed`,'utf8')) as {owner:string;ownerLength:number;ownerPid:number;processPid:number;processIdentity:string;pidMatches:boolean;identityMatches:boolean;membership:string};
 assert.equal(observed.owner,ready.owner,'The worker must observe the exact complete owner tuple');
 assert.equal(observed.ownerLength,ready.owner.length);
 assert.equal(observed.processPid,Number(ownerPid),'The waiting suite-worker must observe its own gate, before payload spawn');
 assert.equal(observed.processIdentity,ownerIdentity,'The consumer PID must retain its exact creation identity');
 assert.equal(observed.pidMatches,true);assert.equal(observed.identityMatches,true);
 assert.equal(observed.membership,'owned','The suite-worker must be in its actual named Job Object');
 assert.equal(readFileSync(marker,'utf8'),'yes');
});

test('options-only test commands preserve nested ownership and explicit test directory selection',async t=>{
 const root=mkdtempSync(join(harnessTemp,'hf-scratch-options-'));
 const owners:NestedInvocationOwner[]=[],controllers:Array<{pid:number;identity:string}>=[];
 let assertionsPassed=false;
 t.after(async()=>{
  if(!await cleanupNestedTestScratch(root,controllers,owners,assertionsPassed))throw Error('Nested test invocation shutdown or assertions are uncertain; preserve fixture scratch');
 });
 mkdirSync(join(root,'test'));mkdirSync(join(root,'other'));
 const marker=join(root,'selected'),windowsJobUrl=new URL('../src/platform/windows-job.ts',import.meta.url).href,identityUrl=new URL('../src/platform/process-identity.ts',import.meta.url).href;
 writeFileSync(join(root,'test/selected.test.ts'),`import {test} from 'node:test';import {writeFileSync} from 'node:fs';test('included',async()=>{const owner=process.env.HERDR_FACTORY_CHECK_OWNER!;const [id,ownerPid,ownerIdentity]=owner.split('|');const [{workerJobMembership},{processIdentity}]=await Promise.all([import(${JSON.stringify(windowsJobUrl)}),import(${JSON.stringify(identityUrl)})]);const observedIdentity=processIdentity(process.pid);const ownerObservedIdentity=processIdentity(Number(ownerPid));const ownMembership=observedIdentity?workerJobMembership(id!,process.pid,observedIdentity):'identity-unavailable';const ownerMembership=workerJobMembership(id!,Number(ownerPid),ownerIdentity!);const observation={ownerId:id,ownerPid:Number(ownerPid),ownerIdentity,ownerObservedIdentity,ownerMembership,pid:process.pid,identity:observedIdentity,membership:ownMembership};writeFileSync(${JSON.stringify(marker)},JSON.stringify(observation));if(ownerObservedIdentity!==ownerIdentity||ownerMembership!=='owned'||!observedIdentity||ownMembership!=='owned')throw Error('Nested test process lacks its exact owned containment: '+JSON.stringify(observation));});`);
 writeFileSync(join(root,'other/trap.test.mjs'),`import {test} from 'node:test';test('included',()=>{throw Error('Recursive discovery escaped the explicit test directory');});`);
 const env:NodeJS.ProcessEnv={...process.env,TEMP:root,TMP:root,TMPDIR:root};delete env.NODE_TEST_CONTEXT;
 for(const [index,args] of [['--test-reporter=tap'],['--test-name-pattern','included']].entries()){
  const handshake=join(root,`nested-${index}`),runEnv={...env,HERDR_FACTORY_TEST_GATE_HANDSHAKE:handshake};
  let child!:ReturnType<typeof execFile>;
  const completion=new Promise<{error:Error|null;stderr:string}>((resolveCompletion)=>{
   child=execFile(process.execPath,[resolve('test/run-tests.ts'),...args],{cwd:root,env:runEnv,windowsHide:true,timeout:15000},(error,_stdout,stderr)=>resolveCompletion({error,stderr}));
  });
  assert.ok(child.pid,'The nested test controller must have a process identity');
  const controllerIdentity=processIdentity(child.pid!);assert.ok(controllerIdentity,'The nested test controller creation identity must be observed');
  controllers.push({pid:child.pid!,identity:controllerIdentity});
  const readyPath=`${handshake}.ready`,readyDeadline=Date.now()+5000;
  while(!existsSync(readyPath)&&Date.now()<readyDeadline)await delay(10);
  assert.ok(existsSync(readyPath),'The nested runner must publish its exact owner before the test proceeds');
  const ready=JSON.parse(readFileSync(readyPath,'utf8')) as {owner:string;gateOwnerMembership:string};
  const [jobId,ownerPidText,ownerIdentity]=ready.owner.split('|'),ownerPid=Number(ownerPidText);
  assert.ok(jobId&&Number.isSafeInteger(ownerPid)&&ownerPid>0&&ownerIdentity,'The nested runner must publish a complete owner receipt');
  owners.push({controllerPid:child.pid!,controllerIdentity,jobId,ownerPid,ownerIdentity,membership:ready.gateOwnerMembership});
  assert.equal(ready.gateOwnerMembership,'owned','The nested runner must prove membership before exposing its receipt');
  writeFileSync(`${handshake}.release`,'release',{flag:'wx'});
  const result=await completion;
  assert.equal(result.error,null,`The options-only runner must succeed: ${result.stderr}`);
  const observation=JSON.parse(readFileSync(marker,'utf8')) as {ownerId:string;ownerPid:number;ownerIdentity:string;ownerObservedIdentity:string;ownerMembership:string;pid:number;identity:string;membership:string};
  assert.equal(observation.ownerObservedIdentity,observation.ownerIdentity,'The nested suite owner must retain its creation identity');
  assert.equal(observation.ownerMembership,'owned','The nested suite owner must remain in its exact Job Object');
  assert.ok(observation.pid>0&&observation.identity,'The nested test process must report its own identity');
  assert.equal(observation.membership,'owned','Both options-only forms must inherit the exact named Job Object');
  assert.equal(existsSync(join(root,'herdr-factory-tests',observation.ownerId)),false,'Owned suite scratch is removed only after nested shutdown');
  assert.notEqual(processIdentity(child.pid!),controllerIdentity,'The nested controller must be physically stopped before scratch cleanup');
  assert.notEqual(processIdentity(ownerPid),ownerIdentity,'The exact suite worker must be physically stopped before scratch cleanup');
  assert.ok(inspectWorkerJob(jobId)<=0,'The owned Job Object must be physically empty before scratch cleanup');
  rmSync(marker);
 }
 assertionsPassed=true;
});

test('missing owner receipt stops the exact controller and retains scratch',async t=>{
 const root=mkdtempSync(join(harnessTemp,'hf-scratch-no-receipt-')),child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'}),exited=once(child,'exit');
 let identity:string|undefined;
 t.after(async()=>{
  if(identity&&processIdentity(child.pid!)===identity)stopOwnedProcess(child.pid!,identity);
  if(!identity)throw Error('Controller identity unavailable; preserve scratch');
  await exited;
  if(processIdentity(child.pid!)===identity)throw Error('Exact controller shutdown uncertain; preserve scratch');
 });
 identity=processIdentity(child.pid!);assert.ok(identity,'Capture controller identity after registering cleanup');
 const retained=await cleanupNestedTestScratch(root,[{pid:child.pid!,identity}],[],false);
 assert.equal(retained,false,'No owner receipt cannot authorize scratch removal');
 assert.equal(existsSync(root),true,'Scratch remains available without a verified owner receipt');
 assert.notEqual(processIdentity(child.pid!),identity,'The exact recorded controller is stopped even without an owner receipt');
});

test('an exited owner with unverified membership cannot authorize scratch removal',async t=>{
 const root=mkdtempSync(join(harnessTemp,'hf-scratch-unverified-owner-')),jobId=randomUUID(),child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'}),exited=once(child,'exit');
 let identity:string|undefined;
 t.after(async()=>{
  if(!identity)throw Error('Controller identity unavailable; preserve scratch');
  if(processIdentity(child.pid!)===identity)stopOwnedProcess(child.pid!,identity);
  await exited;
  if(processIdentity(child.pid!)===identity)throw Error('Exact process shutdown uncertain; preserve scratch');
 });
 identity=processIdentity(child.pid!);assert.ok(identity);
 stopOwnedProcess(child.pid!,identity);await exited;
 const retained=await cleanupNestedTestScratch(root,[{pid:child.pid!,identity}],[{controllerPid:child.pid!,controllerIdentity:identity,jobId,ownerPid:child.pid!,ownerIdentity:identity,membership:'unowned'}],true);
 assert.equal(retained,false,'A receipt without verified membership cannot authorize scratch removal');
 assert.equal(existsSync(root),true,'Scratch remains while owner membership is unverified, even after exit');
});

test('nested invocation cleanup retains scratch when teardown assertions fail',async t=>{
 const root=mkdtempSync(join(harnessTemp,'hf-scratch-retained-')),jobId=randomUUID(),child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'}),exited=once(child,'exit');
 let identity:string|undefined,membership='unverified',assertionsPassed=false;
 t.after(async()=>{
  if(!identity)throw Error('Controller identity unavailable; preserve scratch');
  if(!await cleanupNestedTestScratch(root,[{pid:child.pid!,identity}],[{controllerPid:child.pid!,controllerIdentity:identity,jobId,ownerPid:child.pid!,ownerIdentity:identity,membership}],assertionsPassed))throw Error('Retain scratch because nested owner shutdown or assertions are uncertain');
  await exited;
 });
 identity=processIdentity(child.pid!);assert.ok(identity);attachWorkerJob(jobId,child.pid!,identity);
 membership=workerJobMembership(jobId,child.pid!,identity);
 const retained=await cleanupNestedTestScratch(root,[{pid:child.pid!,identity}],[{controllerPid:child.pid!,controllerIdentity:identity,jobId,ownerPid:child.pid!,ownerIdentity:identity,membership}],false);
 assert.equal(retained,false,'Failed teardown assertions cannot authorize scratch removal');
 assert.equal(existsSync(root),true,'Scratch remains available when teardown assertions fail');
 assert.notEqual(processIdentity(child.pid!),identity,'Cleanup still stops the exact recorded process');
 assert.ok(inspectWorkerJob(jobId)<=0,'Cleanup confirms the owned Job Object is empty');
 assertionsPassed=true;
});

test('suite worker rejects a wrong job binding and reports bounded ownership observations',async t=>{
 const base=mkdtempSync(join(harnessTemp,'hf-scratch-owner-boundary-')),run=createSuiteScratch(base),gate=join(run.root,'start'),marker=join(run.root,'must-not-run');
 const fixture=join(run.root,'fixture.test.mjs');writeFileSync(fixture,`import {test} from 'node:test';import {writeFileSync} from 'node:fs';test('must not execute',()=>writeFileSync(${JSON.stringify(marker)},'ran'));`);
 const worker=spawn(process.execPath,['test/suite-worker.ts',gate,fixture],{windowsHide:true,stdio:['ignore','ignore','pipe']});
 const exited=once(worker,'close');let identity:string|undefined,stderr='';worker.stderr!.on('data',data=>{stderr=(stderr+data.toString()).slice(-2048);});
 t.after(async()=>{
  if(worker.pid&&identity&&processIdentity(worker.pid)===identity)stopOwnedProcess(worker.pid,identity);
  await exited;
  if(inspectWorkerJob(run.id)>0)inspectWorkerJob(run.id,true);
  for(let attempt=0;attempt<100&&worker.pid&&processIdentity(worker.pid)===identity;attempt++)await delay(20);
  if(worker.pid&&identity&&processIdentity(worker.pid)===identity)throw Error('Owned invalid-binding worker did not stop; preserve scratch');
  if(inspectWorkerJob(run.id)>0)throw Error('Invalid-binding Job Object is still live; preserve scratch');
  rmSync(base,{recursive:true,force:true});
 });
 assert.ok(worker.pid);identity=processIdentity(worker.pid!);assert.ok(identity);attachWorkerJob(run.id,worker.pid!,identity);
 writeSuiteAtomicFile(gate,`${randomUUID()}|${worker.pid}|${identity}`);
 const [code]=await exited;assert.notEqual(code,0,'A live process with an unrecognized owner job must fail closed');
 assert.equal(existsSync(marker),false,'Unowned suite workers must not launch test payloads');
 assert.match(stderr,/"pidMatches":true.*"identityMatches":true.*"membership":"unowned"/s,'The bounded diagnostic must distinguish actual job membership from PID and creation identity');
});

test('suite worker rejects owner tuples with trailing fields',async t=>{
 const base=mkdtempSync(join(harnessTemp,'hf-scratch-owner-shape-')),run=createSuiteScratch(base),gate=join(run.root,'start'),marker=join(run.root,'must-not-run');
 const fixture=join(run.root,'fixture.test.mjs');writeFileSync(fixture,`import {test} from 'node:test';import {writeFileSync} from 'node:fs';test('must not execute',()=>writeFileSync(${JSON.stringify(marker)},'ran'));`);
 const worker=spawn(process.execPath,['test/suite-worker.ts',gate,fixture],{windowsHide:true,stdio:['ignore','ignore','pipe']});
 const exited=once(worker,'close');let identity:string|undefined,stderr='';worker.stderr!.on('data',data=>{stderr=(stderr+data.toString()).slice(-2048);});
 t.after(async()=>{
  if(worker.pid&&identity&&processIdentity(worker.pid)===identity)stopOwnedProcess(worker.pid,identity);
  await exited;
  if(inspectWorkerJob(run.id)>0)inspectWorkerJob(run.id,true);
  for(let attempt=0;attempt<100&&worker.pid&&processIdentity(worker.pid)===identity;attempt++)await delay(20);
  if(worker.pid&&identity&&processIdentity(worker.pid)===identity)throw Error('Malformed-tuple worker did not stop; preserve scratch');
  if(inspectWorkerJob(run.id)>0)throw Error('Malformed-tuple Job Object is still live; preserve scratch');
  rmSync(base,{recursive:true,force:true});
 });
 assert.ok(worker.pid);identity=processIdentity(worker.pid!);assert.ok(identity);attachWorkerJob(run.id,worker.pid!,identity);
 writeSuiteAtomicFile(gate,`${run.id}|${worker.pid}|${identity}|unexpected`);
 const [code]=await exited;assert.notEqual(code,0,'A tuple with extra fields must fail closed');
 assert.equal(existsSync(marker),false,'Malformed owner tuples must not launch test payloads');
 assert.match(stderr,/"pidMatches":false.*"membership":"not-checked-invalid-binding"/s,'Malformed tuples must be rejected before membership is trusted');
});
