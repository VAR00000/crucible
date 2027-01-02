import './require-harness.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from './fixture-prerequisites.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { HerdrAdapter, readInvocationResult, sameLaunch, type Invocation } from '../src/agents/herdr.ts';
import {ROLE_PROCESS_KILLED} from '../src/agents/role-process.ts';
import { processIdentity } from '../src/platform/process-identity.ts';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import {GitDelivery} from '../src/project/git.ts';
import {attachWorkerJob,inspectWorkerJob,stopOwnedProcess,workerJobMembership} from '../src/platform/windows-job.ts';
import {nativeCompletion} from '../src/agents/native-worker-completion.ts';
import {roleInvocationPolicy} from '../src/guard/role-invocation-policy.ts';
import {defaultHerdrCorePath} from '../src/agents/herdr-core-path.ts';

test('worker pane titles preserve complete Unicode characters at the display limit', () => {
  const outcome = 'a'.repeat(62) + '🚀 deployment';
  const {agent} = roleInvocationPolicy('developer', {id:'worker',outcome,effect:'change'},
    {id:'project',repo:'repo',target:'main',checks:[]});
  assert.equal(agent?.name, 'Developer · ' + 'a'.repeat(62) + '🚀…');
  assert.equal(agent?.task, outcome);
});

async function ownedStartupFixture(){
 const directory=mkdtempSync(join(tmpdir(),'hf-launch-containment-ready-')),id=crypto.randomUUID();
 const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
 assert.ok(child.pid);const identity=await waitForIdentity(child.pid);attachWorkerJob(id,child.pid,identity);
 const deadline=Date.now()+5000;while(inspectWorkerJob(id)<=0&&Date.now()<deadline)await setTimeout(20);
 assert.ok(inspectWorkerJob(id)>0,'The fixture owner must be a real member of its invocation kernel job');
 const invocation={id,directory,cwd:directory,executable:process.execPath,args:[]};
 writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
 writeFileSync(join(directory,'containment-required.json'),JSON.stringify({id,version:1}));
 writeFileSync(join(directory,'started.json'),JSON.stringify({id,wrapperPid:child.pid,wrapperIdentity:identity,startedAt:new Date().toISOString()}));
 const publish=()=>writeFileSync(join(directory,'containment.json'),JSON.stringify({id,version:1,wrapperPid:child.pid,wrapperIdentity:identity}));
 return {directory,id,child,identity,invocation,publish,async cleanup(){
  if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);
  if(processIdentity(child.pid!)===identity)stopOwnedProcess(child.pid!,identity);
  if(child.exitCode===null&&child.signalCode===null)await new Promise<void>(resolve=>child.once('exit',()=>resolve()));
 }};
}
async function waitForIdentity(pid:number):Promise<string>{
 const deadline=Date.now()+5000;let identity:string|undefined;
 while(!(identity=processIdentity(pid))&&Date.now()<deadline)await setTimeout(10);
 assert.ok(identity,'The fixture process creation identity must be observed');return identity;
}
function lookupAdapter(adapter:HerdrAdapter,lookup:(args:string[])=>Promise<Record<string,unknown>>){
 (adapter as unknown as {command:(args:string[])=>Promise<Record<string,unknown>>}).command=lookup;
}

test('the invocation worker withholds a role when a retained Temporal issue changes before launch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-invocation-source-launch-'));
  try {
    const sourceDirectory = join(root, 'source');
    mkdirSync(sourceDirectory);
    const file = join(sourceDirectory, 'issue.json');
    const original = JSON.stringify({ title: 'Original issue' });
    writeFileSync(file, original);
    const sources = [{ url: 'https://github.com/fixture/source/issues/42', message: 0, invocation: 'source',
      directory: sourceDirectory, file, sha256: createHash('sha256').update(original).digest('hex'),
      status: 'read' as const, observedAt: new Date().toISOString() }];
    const marker = join(root, 'role-launched');
    const worker = fileURLToPath(new URL('../src/invocation-worker.ts', import.meta.url));
    const execute = promisify(execFile);
    const stage = (id: string) => {
      const directory = join(root, id);
      mkdirSync(directory);
      const manifest = join(directory, 'invocation.json');
      const invocation: Invocation = { id, directory, cwd: root, executable: process.execPath,
        args: ['-e', 'require("node:fs").writeFileSync(process.argv[1], "launched", {flag:"wx"})', marker],
        timeoutMs: 15_000, temporalIssueSources: sources };
      writeFileSync(manifest, JSON.stringify(invocation));
      return { directory, manifest, invocation };
    };
    const blocked = stage('blocked');
    writeFileSync(file, 'Changed after preparation');
    await assert.rejects(execute(process.execPath, [worker, blocked.manifest], { timeout: 20_000 }), { code: 1 });
    assert.equal(existsSync(marker), false);
    assert.equal(existsSync(join(blocked.directory, 'child.json')), false);
    const result = JSON.parse(readFileSync(join(blocked.directory, 'result.json'), 'utf8'));
    assert.equal(result.failureCode, 'TEMPORAL_ISSUE_SOURCE_UNAVAILABLE');
    assert.match(result.failure, /failed validation for role launch/);
    writeFileSync(file, original);
    const approved = stage('approved');
    await execute(process.execPath, [worker, approved.manifest],
      {timeout:20_000});
    assert.equal(readFileSync(marker, 'utf8'), 'launched');
    const started = JSON.parse(readFileSync(join(approved.directory,'started.json'),'utf8'));
    assert.equal(started.deadlineAt,Date.parse(started.startedAt)+approved.invocation.timeoutMs!);
    assert.equal(existsSync(join(approved.directory,'machine-admitted.json')),false);
    writeFileSync(file, 'Changed after completion');
    const adapter = new HerdrAdapter();
    lookupAdapter(adapter, async args => {
      assert.equal(args[0], 'ls');
      return { terminals: [] };
    });
    const retained = await adapter.launch(approved.invocation);
    assert.equal(retained.address, 'retained:approved');
    assert.deepEqual(readInvocationResult(retained), { state: 'completed', exitCode: 0 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('recovered marked launches stay pending until the exact wrapper has a real kernel containment receipt',async()=>{
 const f=await ownedStartupFixture(),adapter=new HerdrAdapter();let settled=false;
 lookupAdapter(adapter,async args=>{assert.equal(args[0],'ls');return {terminals:[{address:'fixture-terminal'}]};});
 try{
  const launching=adapter.launch(f.invocation).then(handle=>{settled=true;return handle;});
  await setTimeout(50);
  assert.equal(settled,false,'A recovered marked terminal cannot bypass the missing containment receipt');
  f.publish();
  const handle=await launching;
  assert.equal(handle.id,f.id);assert.ok(inspectWorkerJob(f.id)>0);
 }finally{await f.cleanup();}
});

test('a receipt published while recovered terminal lookup is pending is checked against the real owner job',async()=>{
 const f=await ownedStartupFixture(),adapter=new HerdrAdapter();let lookupStarted!:()=>void,releaseLookup!:()=>void;
 const started=new Promise<void>(resolve=>{lookupStarted=resolve;}),gate=new Promise<void>(resolve=>{releaseLookup=resolve;});
 lookupAdapter(adapter,async args=>{assert.equal(args[0],'ls');lookupStarted();await gate;return {terminals:[{address:'fixture-terminal'}]};});
 try{
  let settled=false;const launching=adapter.launch(f.invocation).then(handle=>{settled=true;return handle;});
  await started;f.publish();releaseLookup();const handle=await launching;
  assert.equal(settled,true);assert.equal(handle.id,f.id);assert.equal(inspectWorkerJob(f.id)>0,true);
 }finally{releaseLookup();await f.cleanup();}
});

test('a labeled read-only invocation lookup retries once after Core reports a restart',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-core-read-retry-')),id=crypto.randomUUID(),adapter=new HerdrAdapter(),calls:string[][]=[];
 const transient=Object.assign(new Error('Core restarted during read'),{stderr:JSON.stringify({error:{kind:'unavailable',
  message:'the core restarted while this ran (an update?)',hint:'run the command again; terminals kept running'}})});
 lookupAdapter(adapter,async args=>{
  calls.push(args);
  if(calls.length===1)throw transient;
  return {terminals:[{address:'retained-terminal'}]};
 });
 try{
  assert.deepEqual(await adapter.find({id,directory}),{id,directory,address:'retained-terminal'});
  assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);assert.deepEqual(calls[0],['ls','--all','--json','--label',`factory-invocation=${id}`]);
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('a labeled read-only invocation lookup does not retry unrelated Core failures',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-core-read-no-retry-')),id=crypto.randomUUID(),adapter=new HerdrAdapter();let calls=0;
 const unrelated=Object.assign(new Error('Core could not find the terminal'),{stderr:JSON.stringify({error:{kind:'not_found',
  message:'terminal not found',hint:'check the terminal address'}})});
 lookupAdapter(adapter,async()=>{calls++;throw unrelated;});
 try{
  await assert.rejects(adapter.find({id,directory}),error=>error===unrelated);
  assert.equal(calls,1);
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('physical invocation inspection requires a matching Windows host and session', () => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-physical-scope-'));
  const id = crypto.randomUUID();
  const owner = { id, directory };
  const scope = 'a'.repeat(64);
  const record = { id, wrapperPid: 42, wrapperIdentity: '12345' };
  const adapter = new HerdrAdapter('unused-core');
  const native = adapter as unknown as { workerJobScope: () => string | undefined; workerJobMembership: () => 'unowned' };
  native.workerJobScope = () => scope;
  let observations = 0;
  native.workerJobMembership = () => { observations++; return 'unowned'; };
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    writeFileSync(join(directory, 'invocation.json'), JSON.stringify(owner));
    writeFileSync(join(directory, 'started.json'), JSON.stringify(record));
    writeFileSync(join(directory, 'containment-required.json'), JSON.stringify({ id, version: 1 }));
    const publish = (jobScope?: string) => writeFileSync(join(directory, 'containment.json'), JSON.stringify({ ...record, version: 1, jobScope }));
    publish('b'.repeat(64));
    assert.equal(adapter.inspectInvocationProcesses(owner), 'UNAVAILABLE');
    publish();
    assert.equal(adapter.inspectInvocationProcesses(owner), 'UNAVAILABLE');
    assert.equal(observations, 0);
    publish(scope);
    assert.equal(adapter.inspectInvocationProcesses(owner), 'LIVE');
    assert.equal(observations, 1);
    const invocation = { ...owner, cwd: directory, executable: 'fixture', args: [] };
    writeFileSync(join(directory, 'invocation.json'), JSON.stringify(invocation));
    assert.equal(adapter.inspectInvocationProcesses({ ...invocation, args: ['different'] }), 'UNAVAILABLE');
    assert.equal(observations, 1);
    assert.equal(adapter.inspectInvocationProcesses({ ...invocation, timeoutMs: undefined }), 'LIVE');
    assert.equal(adapter.inspectInvocationProcesses({ ...invocation, purpose: { run: id, goalReview: true } }), 'LIVE', 'a label for the usage report does not make it another worker');
    assert.equal(observations, 3);
    native.workerJobScope = () => undefined;
    assert.equal(adapter.inspectInvocationProcesses(owner), 'UNAVAILABLE');
    assert.equal(observations, 3);
  } finally {
    Object.defineProperty(process, 'platform', platform);
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a role worker without a connected superagent chat has no parent terminal and no pane',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-launch-no-parent-')),id=crypto.randomUUID(),adapter=new HerdrAdapter();
 const invocation:Invocation={id,directory,cwd:directory,executable:process.execPath,args:[],
  agent:{role:'developer',name:'Developer · task',task:'task',parent:'orchestrator-terminal'}};
 let run:string[]|undefined;
 lookupAdapter(adapter,async args=>{
  if(args[0]==='ls')return {terminals:[]};
  run=args;throw Error('launch observed');
 });
 try{
  await assert.rejects(adapter.launch(invocation),/launch observed/);
  assert.ok(run?.includes('--no-parent'),'The worker terminal has no parent');
  assert.ok(!run?.includes('--parent')&&!run?.includes('orchestrator-terminal'));
  assert.ok(!run?.some(arg=>arg.startsWith('herdr.')),'No Herdr App space or tab label places it in a window');
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('a role worker is listed under the first live superagent chat terminal, outlives it and types nothing into it',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-launch-listed-')),id=crypto.randomUUID(),adapter=new HerdrAdapter();
 const invocation:Invocation={id,directory,cwd:directory,executable:process.execPath,args:[],
  agent:{role:'developer',name:'Developer · task',task:'task'}};
 const states:Record<string,object>={closed:{state:'finished'},shell:{state:'live',status:null},chat:{state:'live',status:{state:'idle'}},other:{state:'live',status:{state:'idle'}}};
 const runs:string[][]=[];let gone=false,version='0.1.13';
 let run:string[]|undefined;
 lookupAdapter(adapter,async args=>{
  if(args[0]==='ls')return {terminals:[]};
  if(args[0]==='get'){const state=states[args[2]!];if(!state)throw Error('no terminal');return state as Record<string,unknown>;}
  run=args;runs.push(args);
  if(gone&&args.includes('--parent'))throw Object.assign(Error('gone'),{stderr:JSON.stringify({error:{kind:'not_found',message:'no terminal'}})});
  throw Error('launch observed');
 });
 (adapter as unknown as {clientVersion:()=>Promise<string>}).clientVersion=async()=>version;
 const launch=async(terminals:string[])=>{run=undefined;
  await assert.rejects(adapter.launch(invocation,undefined,false,undefined,terminals),/launch observed/);return run!;};
 try{
  const listed=await launch(['unknown','closed','shell','chat','other']);
  assert.equal(listed[listed.indexOf('--parent')+1],'chat');
  assert.ok(listed.includes('--outlive-parent')&&listed.includes('--no-notify')&&!listed.includes('--no-parent'));
  assert.ok(!listed.some(arg=>arg.startsWith('herdr.')),'No label opens a tab for it');
  const alone=await launch(['unknown','closed']);
  assert.ok(alone.includes('--no-parent')&&!alone.includes('--parent'),'A closed chat never stops a worker from starting');
  runs.length=0;gone=true;
  const raced=await launch(['chat']);
  assert.ok(raced.includes('--no-parent')&&runs.length===2,'A chat removed just before the launch leaves the worker unlisted, started once');
  gone=false;version='0.1.12';
  assert.ok((await launch(['chat'])).includes('--no-parent'),'An older Core cannot keep the worker running after its parent');
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('a fresh launch returns only after its exact temporary worker joins the kernel job',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-fresh-launch-owner-')),id=crypto.randomUUID(),adapter=new HerdrAdapter();
 const invocation={id,directory,cwd:directory,executable:process.execPath,args:[]};
 const script=`import {existsSync,writeFileSync} from 'node:fs';import {setTimeout as delay} from 'node:timers/promises';
  import {processIdentity} from ${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)};
  const id=${JSON.stringify(id)},directory=${JSON.stringify(directory)};
  writeFileSync(directory+'/started.json',JSON.stringify({id,wrapperPid:process.pid,wrapperIdentity:processIdentity(process.pid),startedAt:new Date().toISOString()}));
  while(!existsSync(directory+'/attach-ready'))await delay(10);
  writeFileSync(directory+'/containment.json',JSON.stringify({id,version:1,wrapperPid:process.pid,wrapperIdentity:processIdentity(process.pid)}));
  setInterval(()=>{},1000);`;
 let child:ReturnType<typeof spawn>|undefined,started!:()=>void;
 const ready=new Promise<void>(resolve=>{started=resolve;});
 lookupAdapter(adapter,async args=>{
  if(args[0]==='ls')return {terminals:[]};
  assert.equal(args[0],'run');
  child=spawn(process.execPath,['--input-type=module','-e',script],{windowsHide:true,stdio:'ignore'});
  const poll=async()=>{const end=Date.now()+5000;while(!existsSync(join(directory,'started.json'))&&Date.now()<end)await setTimeout(10);assert.ok(existsSync(join(directory,'started.json')));started();};
  void poll();
  return {address:'fresh-terminal'};
 });
 let settled=false;
 try{
  const launching=adapter.launch(invocation).then(handle=>{settled=true;return handle;});
  await ready;await setTimeout(50);
  assert.equal(settled,false,'The fresh launch must not return between its start and kernel ownership receipts');
  const owner=JSON.parse(readFileSync(join(directory,'started.json'),'utf8'));
  assert.equal(processIdentity(owner.wrapperPid),owner.wrapperIdentity);
  attachWorkerJob(id,owner.wrapperPid,owner.wrapperIdentity);assert.ok(inspectWorkerJob(id)>0);
  writeFileSync(join(directory,'attach-ready'),'ready');
  const handle=await launching;assert.equal(handle.id,id);assert.ok(inspectWorkerJob(id)>0);
 }finally{
  if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);
  if(child?.pid){const startedPath=join(directory,'started.json');if(existsSync(startedPath)){const owner=JSON.parse(readFileSync(startedPath,'utf8'));if(processIdentity(owner.wrapperPid)===owner.wrapperIdentity)stopOwnedProcess(owner.wrapperPid,owner.wrapperIdentity);}}
 }
});

test('stop waits on a marked startup instead of invoking legacy termination while the real receipt is pending',async()=>{
 const f=await ownedStartupFixture(),adapter=new HerdrAdapter();
 lookupAdapter(adapter,async args=>{
  if(args[0]==='ls')return {terminals:[{address:'fixture-terminal'}]};
  assert.equal(args[0],'get');return {labels:{'factory-invocation':f.id},state:'finished'};
 });
 let settled=false;
 try{
  const stopping=adapter.stop({id:f.id,address:`retained:${f.id}`,directory:f.directory}).then(()=>{settled=true;});
  await setTimeout(50);
  assert.equal(settled,false,'A pending current receipt must hold stop before any legacy process-tree action');
  assert.ok(inspectWorkerJob(f.id)>0);
  f.publish();await stopping;
  assert.equal(inspectWorkerJob(f.id),-1);assert.notEqual(processIdentity(f.child.pid!),f.identity);
 }finally{await f.cleanup();}
});

test('a matching receipt without exact wrapper kernel ownership cannot authorize launch readiness',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-launch-unowned-receipt-')),id=crypto.randomUUID(),adapter=new HerdrAdapter();
 const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});assert.ok(child.pid);
 const identity=await waitForIdentity(child.pid),invocation={id,directory,cwd:directory,executable:process.execPath,args:[]};
 writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
 writeFileSync(join(directory,'containment-required.json'),JSON.stringify({id,version:1}));
 writeFileSync(join(directory,'started.json'),JSON.stringify({id,wrapperPid:child.pid,wrapperIdentity:identity,startedAt:new Date().toISOString()}));
 writeFileSync(join(directory,'containment.json'),JSON.stringify({id,version:1,wrapperPid:child.pid,wrapperIdentity:identity}));
 lookupAdapter(adapter,async args=>{assert.equal(args[0],'ls');return {terminals:[{address:'fixture-terminal'}]};});
 try{await assert.rejects(adapter.launch(invocation),/kernel|containment owner|membership/i);}
 finally{if(processIdentity(child.pid)===identity)stopOwnedProcess(child.pid,identity);if(child.exitCode===null&&child.signalCode===null)await new Promise<void>(resolve=>child.once('exit',()=>resolve()));}
});

test('a single transient unowned query is reconciled before rejecting a fast completed worker',{skip: herdrCoreSkip},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-transient-membership-')),adapter=new HerdrAdapter(),id=crypto.randomUUID();
 const seam=adapter as unknown as {workerJobMembership:(job:string,pid:number,identity:string)=>'owned'|'exited'|'absent'|'foreign'|'unowned'};
 const original=seam.workerJobMembership.bind(adapter);let queries=0;
 seam.workerJobMembership=(job,pid,identity)=>++queries===1?'unowned':original(job,pid,identity);
 const handle=await adapter.launch({id,directory,cwd:directory,executable:process.execPath,args:['-e','process.exit(0)']});
 try{
  assert.ok(queries>=2,'Readiness must retry the transient membership result');
  const deadline=Date.now()+5000;let result=await adapter.observe(handle);
  while(result.state==='running'&&Date.now()<deadline){await setTimeout(10);result=await adapter.observe(handle);}
  assert.equal(result.state,'completed');assert.equal(result.exitCode,0);
 }finally{await adapter.stop(handle);rmSync(directory,{recursive:true,force:true});}
});

test('native completion rechecks a transient membership miss between readiness and cleanup',async()=>{
 const f=await ownedStartupFixture();f.publish();
 const home=join(f.directory,'home'),session=join(home,'session-state',f.id);mkdirSync(session,{recursive:true});
 const journal=join(session,'events.jsonl'),content='retained native final\n';writeFileSync(journal,content);writeFileSync(join(f.directory,'stdout.log'),content);
 const invocation={...f.invocation,nativeCopilot:true};writeFileSync(join(f.directory,'invocation.json'),JSON.stringify(invocation));
 writeFileSync(join(f.directory,'native-completion.json'),JSON.stringify(nativeCompletion(invocation,f.id,{path:journal,bytes:Buffer.byteLength(content),
  sha256:createHash('sha256').update(content).digest('hex')},
  {pid:f.child.pid!,identity:f.identity})));
 const adapter=new HerdrAdapter(undefined,{...process.env,COPILOT_HOME:home});
 const seam=adapter as unknown as {workerJobMembership:(id:string,pid:number,identity:string)=>'owned'|'exited'|'absent'|'foreign'|'unowned'};
 const original=seam.workerJobMembership.bind(adapter);let queries=0;
 seam.workerJobMembership=(id,pid,identity)=>{
  const actual=original(id,pid,identity);
  if(++queries===2){assert.equal(actual,'owned','The injected miss must concern the actual contained owner');return 'unowned';}
  return actual;
 };
 lookupAdapter(adapter,async args=>{assert.equal(args[0],'ls');return {terminals:[]};});
 try{
  assert.deepEqual(await adapter.observe({id:f.id,address:`retained:${f.id}`,directory:f.directory}),{state:'completed',exitCode:0});
  assert.ok(queries>=3,'Cleanup requires a fresh successful ownership observation');
  assert.notEqual(processIdentity(f.child.pid!),f.identity);assert.equal(inspectWorkerJob(f.id),-1);
 }finally{await f.cleanup();}
});

test('a worker that hangs in its exit after it wrote its result counts as finished and is stopped (#1232)',async()=>{
 const f=await ownedStartupFixture(),adapter=new HerdrAdapter();f.publish();
 const handle={id:f.id,address:`retained:${f.id}`,directory:f.directory},result=join(f.directory,'result.json');
 lookupAdapter(adapter,async args=>{assert.equal(args[0],'ls');return {terminals:[]};});
 try{
  assert.deepEqual(await adapter.observe(handle),{state:'running'});
  writeFileSync(result,JSON.stringify({id:f.id,exitCode:0}));
  assert.deepEqual(await adapter.observe(handle),{state:'running'},'a worker gets a moment to end by itself');
  assert.equal(processIdentity(f.child.pid!),f.identity);
  const earlier=new Date(Date.now()-20_000);utimesSync(result,earlier,earlier);
  assert.deepEqual(await adapter.observe(handle),{state:'completed',exitCode:0});
  assert.notEqual(processIdentity(f.child.pid!),f.identity,'the hung worker is stopped');
 }finally{await f.cleanup();}
});

test('an unmarked live invocation with a containment receipt cannot fall through to legacy stop',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-unmarked-live-receipt-')),id=crypto.randomUUID();
 const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});assert.ok(child.pid);
 const identity=await waitForIdentity(child.pid),invocation={id,directory,cwd:directory,executable:process.execPath,args:[]};
 writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
 writeFileSync(join(directory,'started.json'),JSON.stringify({id,wrapperPid:child.pid,wrapperIdentity:identity,startedAt:new Date().toISOString()}));
 writeFileSync(join(directory,'containment.json'),JSON.stringify({id,version:1,wrapperPid:child.pid,wrapperIdentity:identity}));
 try{
  await assert.rejects(new HerdrAdapter().stop({id,address:`retained:${id}`,directory}),/containment receipt|kernel ownership/i);
  assert.equal(processIdentity(child.pid),identity,'A live unowned PID must not reach legacy taskkill');
 }finally{
  if(processIdentity(child.pid)===identity)stopOwnedProcess(child.pid,identity);
  if(child.exitCode===null&&child.signalCode===null)await new Promise<void>(resolve=>child.once('exit',()=>resolve()));
  rmSync(directory,{recursive:true,force:true});
 }
});

test('historical containment remains reconciled when its wrapper PID now identifies another process',async()=>{
 const f=await ownedStartupFixture(),adapter=new HerdrAdapter();f.publish();
 if(inspectWorkerJob(f.id)>0)inspectWorkerJob(f.id,true);
 if(f.child.exitCode===null&&f.child.signalCode===null)await new Promise<void>(resolve=>f.child.once('exit',()=>resolve()));
 const started=JSON.parse(readFileSync(join(f.directory,'started.json'),'utf8'));
 // Reuse a live, unrelated PID while retaining the original creation identity.
 started.wrapperPid=process.pid;
 writeFileSync(join(f.directory,'started.json'),JSON.stringify(started));
 writeFileSync(join(f.directory,'containment.json'),JSON.stringify({...JSON.parse(readFileSync(join(f.directory,'containment.json'),'utf8')),wrapperPid:process.pid}));
 writeFileSync(join(f.directory,'result.json'),JSON.stringify({id:f.id,exitCode:0}));
 lookupAdapter(adapter,async args=>{assert.equal(args[0],'ls');return {terminals:[]};});
 try{
  const before=processIdentity(process.pid);
  assert.deepEqual(await adapter.observe({id:f.id,address:`retained:${f.id}`,directory:f.directory}),{state:'completed',exitCode:0});
  assert.equal(processIdentity(process.pid),before,'Historical cleanup must never target the foreign process now using the recorded PID');
  // The wrapper lived on and recorded that the system ended its CLI: the role is gone, as after a power-off (#1115).
  writeFileSync(join(f.directory,'result.json'),JSON.stringify({id:f.id,exitCode:-1,failure:'RoleProcessKilled: Claude Code was ended from outside',failureCode:ROLE_PROCESS_KILLED}));
  assert.deepEqual(await adapter.observe({id:f.id,address:`retained:${f.id}`,directory:f.directory}),{state:'interrupted'});
 }finally{await f.cleanup();}
});

test('wrapper exit during exact membership observation preserves completed reconciliation',async()=>{
 const f=await ownedStartupFixture(),adapter=new HerdrAdapter();f.publish();
 writeFileSync(join(f.directory,'result.json'),JSON.stringify({id:f.id,exitCode:0}));
 const seam=adapter as unknown as {workerJobMembership:(id:string,pid:number,identity:string)=>'owned'|'exited'|'absent'|'foreign'|'unowned'};
 seam.workerJobMembership=(id,pid,identity)=>{assert.equal(id,f.id);stopOwnedProcess(pid,identity);return 'exited';};
 lookupAdapter(adapter,async args=>{assert.equal(args[0],'ls');return {terminals:[]};});
 try{
  const result=await adapter.observe({id:f.id,address:`retained:${f.id}`,directory:f.directory});
  assert.deepEqual(result,{state:'completed',exitCode:0});
  assert.notEqual(processIdentity(f.child.pid!),f.identity);
 }finally{await f.cleanup();}
});

// Only Windows keeps an exited process object alive through another process's handle.
test('an exited exact worker with a still-held process handle is historical when its job is gone',
 {skip:process.platform!=='win32'&&'Only Windows process handles keep an exited process object'},async()=>{
 const f=await ownedStartupFixture();f.publish();
 const ready=join(f.directory,'held-process-ready'),release=join(f.directory,'release-held-process');
 const source=join(f.directory,'hold-process.cs'),exe=join(f.directory,'hold-process.exe');
 const execute=promisify(execFile);
 writeFileSync(source,`using System;using System.Diagnostics;using System.IO;using System.Threading;class Hold{static int Main(string[] a){using(var p=Process.GetProcessById(int.Parse(a[0]))){var handle=p.Handle;File.WriteAllText(a[1],p.StartTime.ToUniversalTime().Ticks.ToString());while(!File.Exists(a[2]))Thread.Sleep(10);GC.KeepAlive(handle);}return 0;}}`);
 await execute(join(process.env.WINDIR!,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),['/nologo','/out:'+exe,source],{windowsHide:true});
 const holder=spawn(exe,[String(f.child.pid),ready,release],{windowsHide:true,stdio:'ignore'});assert.ok(holder.pid);
 const holderIdentity=await waitForIdentity(holder.pid);
 let holderExited!:()=>void;const exited=new Promise<void>(resolve=>{holderExited=resolve;});holder.once('exit',()=>holderExited());
 try{
  const openDeadline=Date.now()+5000;while(!existsSync(ready)&&Date.now()<openDeadline)await setTimeout(10);
  assert.ok(existsSync(ready),'The independent holder must retain the exact process object handle');
  assert.equal(readFileSync(ready,'utf8'),f.identity);
  const workerExit=f.child.exitCode!==null||f.child.signalCode!==null?Promise.resolve():new Promise<void>(resolve=>f.child.once('exit',()=>resolve()));
  if(inspectWorkerJob(f.id)>0)inspectWorkerJob(f.id,true);
  await workerExit;assert.equal(inspectWorkerJob(f.id),-1);
  assert.equal(workerJobMembership(f.id,f.child.pid!,f.identity),'exited','A signaled exact process handle must not be treated as a live unowned wrapper');
 }finally{
  writeFileSync(release,'release');
  if(processIdentity(holder.pid)===holderIdentity)stopOwnedProcess(holder.pid,holderIdentity);
  if(holder.exitCode===null&&holder.signalCode===null)await exited;
  await f.cleanup();
 }
});

test('a missing receipt plus a vanished wrapper and result cannot settle an uncertain live child',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-launch-owner-disappeared-')),id=crypto.randomUUID(),adapter=new HerdrAdapter();
 const wrapper=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
 const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
 assert.ok(wrapper.pid&&child.pid);
 const identity=await waitForIdentity(wrapper.pid),childIdentity=await waitForIdentity(child.pid);
 const invocation={id,directory,cwd:directory,executable:process.execPath,args:[]};
 writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
 writeFileSync(join(directory,'containment-required.json'),JSON.stringify({id,version:1}));
 writeFileSync(join(directory,'started.json'),JSON.stringify({id,wrapperPid:wrapper.pid,wrapperIdentity:identity,startedAt:new Date().toISOString()}));
 writeFileSync(join(directory,'child.json'),JSON.stringify({id,childPid:child.pid,childIdentity}));
 stopOwnedProcess(wrapper.pid,identity);
 await new Promise<void>(resolve=>wrapper.once('exit',()=>resolve()));
 assert.equal(processIdentity(child.pid),childIdentity,'The uncertain child remains live after the recorded wrapper exits');
 writeFileSync(join(directory,'result.json'),JSON.stringify({id,exitCode:0}));
 lookupAdapter(adapter,async args=>{assert.equal(args[0],'ls');return {terminals:[{address:'fixture-terminal'}]};});
 let state:'pending'|'resolved'|'rejected'='pending';
 const launching=adapter.launch(invocation).then(()=>{state='resolved';},()=>{state='rejected';});
 try{
  await setTimeout(100);
  assert.equal(state,'pending','A result and missing wrapper receipt cannot authorize replacing a still-live child');
  await launching;
  assert.equal(state,'rejected','Missing readiness must fail closed rather than become a completed launch');
 }finally{if(processIdentity(child.pid)===childIdentity)stopOwnedProcess(child.pid,childIdentity);}
});

/** What a power-off leaves of a launch when it comes before the containment receipt: Core still lists the terminal as finished (#1164). */
async function lostStartupFixture(started:boolean){
 const directory=mkdtempSync(join(tmpdir(),'hf-launch-lost-')),id=crypto.randomUUID(),adapter=new HerdrAdapter();
 const invocation={id,directory,cwd:directory,executable:process.execPath,args:['-e','require("node:fs").writeFileSync("role-ran","")']};
 writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
 writeFileSync(join(directory,'containment-required.json'),JSON.stringify({id,version:2}));
 const wrapper=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
 assert.ok(wrapper.pid);const pid=wrapper.pid,identity=await waitForIdentity(pid);
 if(started)writeFileSync(join(directory,'started.json'),JSON.stringify({id,wrapperPid:pid,wrapperIdentity:identity,startedAt:new Date().toISOString()}));
 const terminal={address:'fixture-terminal',state:'live',labels:{'factory-invocation':id}};
 lookupAdapter(adapter,async args=>args[0]==='ls'?{terminals:[terminal]}:args[0]==='get'?terminal:assert.fail(`Unexpected Core command ${args}`));
 return {directory,id,adapter,invocation,handle:{id,directory,address:'fixture-terminal'},async lose(){
  if(processIdentity(pid)===identity)stopOwnedProcess(pid,identity);
  if(wrapper.exitCode===null&&wrapper.signalCode===null)await new Promise<void>(resolve=>wrapper.once('exit',()=>resolve()));
  terminal.state='finished';
 }};
}

for(const started of [true,false])
 test(`a worker lost ${started?'between its start record and':'before its start record and'} its containment receipt counts as interrupted, and no late worker starts its role`,async()=>{
  const f=await lostStartupFixture(started);
  try{
   await f.lose();
   assert.deepEqual(await f.adapter.launch(f.invocation),f.handle);
   assert.deepEqual(await f.adapter.observe(f.handle),{state:'interrupted'});
   await f.adapter.stop(f.handle);
   assert.equal(f.adapter.workspaceWritersStopped(f.directory,f.directory),true,'its worktree can be retired');
   // The activity that fenced it can be lost as well; its next attempt reads the same answer.
   assert.equal((await f.adapter.launch(f.invocation)).id,f.id);
   const late=fileURLToPath(new URL('../src/invocation-worker.ts',import.meta.url));
   await assert.rejects(promisify(execFile)(process.execPath,[late,join(f.directory,'invocation.json')],{timeout:20_000}),{code:1});
   assert.equal(existsSync(join(f.directory,'role-ran')),false);
  }finally{rmSync(f.directory,{recursive:true,force:true});}
 });

test('stopping a worker lost before its containment receipt settles without an earlier observation',async()=>{
 const f=await lostStartupFixture(true);
 try{await f.lose();await f.adapter.stop(f.handle);assert.deepEqual(await f.adapter.observe(f.handle),{state:'interrupted'});}
 finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('a slow worker that still lives without its containment receipt is waited for, not fenced',async()=>{
 const f=await lostStartupFixture(true);let settled=false;
 const launching=f.adapter.launch(f.invocation).finally(()=>{settled=true;});
 try{
  await setTimeout(2_500);
  assert.equal(settled,false);
  assert.equal(existsSync(join(f.directory,'invocation-startup.json')),false,'its startup stays its own to claim');
 }finally{await f.lose();await launching;rmSync(f.directory,{recursive:true,force:true});}
});

test('contained shutdown waits when PID observation briefly lags an empty kernel job',{skip: herdrCoreSkip},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-stop-observation-lag-')),adapter=new HerdrAdapter();
 const handle=await adapter.launch({id:crypto.randomUUID(),directory,cwd:directory,executable:process.execPath,
  args:['-e','setInterval(()=>{},1000)']});
 // Reproduce the observed Windows response ordering at the caller seam while
 // retaining the real contained process and actual final identity checks.
 const observer=adapter as unknown as {recordedProcessIsAlive:(value:typeof handle)=>boolean};
 const original=observer.recordedProcessIsAlive.bind(adapter);let lagged=false,observations=0;
 try{
  const ready=Date.now()+10000;
  while(!existsSync(join(directory,'child.json'))&&Date.now()<ready)await setTimeout(25);
  assert.ok(existsSync(join(directory,'child.json')));
  observer.recordedProcessIsAlive=value=>{
   observations++;
   if(!lagged&&inspectWorkerJob(value.id)<=0){lagged=true;return true;}
   return original(value);
  };
  await adapter.stop(handle);
  assert.ok(lagged);assert.ok(observations>1,'An initial lagging identity observation must be rechecked');
  assert.equal(original(handle),false);assert.equal(inspectWorkerJob(handle.id),-1);
 }finally{observer.recordedProcessIsAlive=original;await adapter.stop(handle);}
});

for(const mode of ['complete','partial','retry','crash','display','exited-error','root-loss'])test(`stopping an invocation ${mode==='root-loss'?'contains descendants when only the wrapper is killed':mode==='exited-error'?'reconciles an error after the whole process tree exited':mode==='display'?'recovers terminal lookup after confirmed tree termination':mode==='crash'?'retains uncertainty across controller death':mode==='partial'?'retains an unresolved partial tree stop':mode==='retry'?'retries a failed stop while its identified root remains alive':'fences its native Git hook before closing the terminal'}`,{skip: herdrCoreSkip||
 (['partial','retry','crash','display','exited-error','root-loss'].includes(mode)&&process.platform!=='win32'&&'Uses taskkill.exe, csc.exe or PowerShell, which run only on Windows')},async()=>{
  const partial=['partial','retry','crash'].includes(mode);
  const directory=mkdtempSync(join(tmpdir(),'hf-stop-tree-')),id=crypto.randomUUID(),git=new GitDelivery();
  const stopStarted=join(directory,'stop-started'),releaseStop=join(directory,'release-stop');
  let adapter=new HerdrAdapter(),environment={...process.env};
  if(partial||mode==='exited-error'){
    const tools=join(directory,'tools');mkdirSync(tools);
    const source=join(tools,'partial.cs');
    const partialKill=['exited-error','partial'].includes(mode)?'var root=Process.GetProcessById(int.Parse(args[1])); root.Kill(); root.WaitForExit();':'';
    const interrupted=mode==='crash'?String.raw`
      var record=System.IO.File.ReadAllText(${JSON.stringify(join(directory,'invocation','child.json'))});
      if(Number(record,"wrapperPid")!=int.Parse(args[1]))throw new InvalidOperationException("Unexpected stop target");
      foreach(var role in new[]{"wrapper","child"}){
        var pid=checked((int)Number(record,role+"Pid")); var identity=Number(record,role+"Identity");
        string status;
        try {status=FactoryProcessJob.StopOwnedProcess(pid,identity);}
        catch(System.ComponentModel.Win32Exception failure){
          if(failure.NativeErrorCode!=5 || !ObservedExit(pid))throw;
          status="absent";
        }
        if(status!="stopped" && status!="absent")throw new InvalidOperationException("Could not confirm "+role+" exit: "+status);
      }
      System.IO.File.WriteAllText(${JSON.stringify(stopStarted)},"partial");
      while(!System.IO.File.Exists(${JSON.stringify(releaseStop)}))System.Threading.Thread.Sleep(50);
    `:'';
    const readIdentity=mode==='crash'?String.raw`static long Number(string record,string key){
      return long.Parse(System.Text.RegularExpressions.Regex.Match(record,"\""+key+"\":\"?([0-9]+)").Groups[1].Value);
    }
    static bool ObservedExit(int pid){
      var wait=Stopwatch.StartNew();
      do{
        try {using(Process.GetProcessById(pid)){}}
        catch(ArgumentException){return true;}
        System.Threading.Thread.Sleep(25);
      }while(wait.ElapsedMilliseconds<1000);
      return false;
    }`:'';
    writeFileSync(source,`using System; using System.Diagnostics; class Partial { ${readIdentity} static int Main(string[] args) { ${partialKill} ${interrupted} Console.Error.WriteLine("Simulated tree termination failure"); return 1; } }`);
    const helper=mode==='crash'?['/main:Partial',fileURLToPath(new URL('../scripts/windows-job.cs',import.meta.url))]:[];
    await promisify(execFile)(join(process.env.WINDIR!,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),['/nologo','/out:'+join(tools,'taskkill.exe'),source,...helper],{windowsHide:true});
    const path=Object.keys(environment).find(key=>key.toLowerCase()==='path')??'Path';
    environment[path]=tools+';'+environment[path];adapter=new HerdrAdapter(undefined,environment);
  }
  const repo=join(directory,'repo');mkdirSync(repo);await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'baseline');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const base=await git.command(repo,'rev-parse','HEAD');
  await git.command(repo,'checkout','-b','candidate');writeFileSync(join(repo,'README.md'),'candidate');
  await git.command(repo,'commit','-am','candidate');const candidate=await git.command(repo,'rev-parse','HEAD');await git.command(repo,'checkout','main');
  const marker=join(directory,'descendant.pid'),hook=join(directory,'hook.cjs'),hooks=join(directory,'hooks');mkdirSync(hooks);
  writeFileSync(hook,`require('node:fs').writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},100);`);
  const quote=(value:string)=>"'"+value.replaceAll('\\','/').replaceAll("'","'\\''")+"'";
  writeFileSync(join(hooks,'post-merge'),`#!/bin/sh\n${quote(process.execPath)} ${quote(hook)}\n`,{mode:0o755});await git.command(repo,'config','core.hooksPath',hooks);
  const publisher=join(directory,'publish.mjs');
  writeFileSync(publisher,`import {GitDelivery} from ${JSON.stringify(new URL('../src/project/git.ts',import.meta.url).href)};await new GitDelivery().publish(${JSON.stringify({repo,target:'main'})},${JSON.stringify(candidate)},${JSON.stringify(base)});`);
  // The retry exercises a live legacy root and its writer. Keep the Git hook
  // in the other cases, which exercise termination of a nested process tree.
  const args = mode === 'retry'
    ? ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 100);`]
    : [publisher];
  const invocation={id,directory:join(directory,'invocation'),cwd:repo,executable:process.execPath,args};
  // Retain the pre-containment worker protocol for recovery of existing jobs.
  // Its real Git hook can survive loss of its ancestors, unlike new contained workers.
  let handle;
  if(partial){
    mkdirSync(invocation.directory);
    writeFileSync(join(invocation.directory,'invocation.json'),JSON.stringify(invocation));
    const legacy=join(directory,'legacy-worker.mjs');
    writeFileSync(legacy,`import {spawn} from 'node:child_process';import {writeFileSync} from 'node:fs';
      import {processIdentity} from ${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)};
      const i=${JSON.stringify(invocation)};
      const started={id:i.id,wrapperPid:process.pid,wrapperIdentity:processIdentity(process.pid),startedAt:new Date().toISOString()};
      writeFileSync(i.directory+'/started.json',JSON.stringify(started));
      const child=spawn(i.executable,i.args,{cwd:i.cwd,stdio:'inherit',windowsHide:true});
      writeFileSync(i.directory+'/child.json',JSON.stringify({...started,childPid:child.pid,childIdentity:processIdentity(child.pid)}));
      child.on('close',code=>process.exitCode=code??1);`);
    const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
    const terminal=JSON.parse((await promisify(execFile)(core,['run','--json','--bg','--no-parent','--cwd',repo,'--label',`factory-invocation=${id}`,process.execPath,legacy],{windowsHide:true})).stdout);
    handle={id,directory:invocation.directory,address:terminal.address};
  }else handle=await adapter.launch(invocation);
  if(mode==='display'){
    const source=join(directory,'display.cs'),proxy=join(directory,'display.exe'),failed=join(directory,'display-failed');
    const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
    writeFileSync(source,`using System; using System.Diagnostics; using System.IO; class Display { static int Main(string[] args) {
      if(args[0]=="get" && File.Exists(${JSON.stringify(join(handle.directory,'tree-stop-error.json'))}) && !File.Exists(${JSON.stringify(failed)})) { File.WriteAllText(${JSON.stringify(failed)},"failed"); Console.Error.WriteLine("Temporary display lookup unavailable"); return 1; }
      var info=new ProcessStartInfo(${JSON.stringify(core)},string.Join(" ",args)); info.UseShellExecute=false; info.RedirectStandardOutput=true; info.RedirectStandardError=true; info.CreateNoWindow=true;
      using(var child=Process.Start(info)){Console.Write(child.StandardOutput.ReadToEnd());Console.Error.Write(child.StandardError.ReadToEnd());child.WaitForExit();return child.ExitCode;}
    } }`);
    await promisify(execFile)(join(process.env.WINDIR!,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),['/nologo','/out:'+proxy,source],{windowsHide:true});
    adapter=new HerdrAdapter(proxy);
  }
  let pid:number|undefined,identity:string|undefined,observer:ReturnType<typeof spawn>|undefined;
  try{
    const deadline=Date.now()+10000;
    while(!existsSync(marker)&&Date.now()<deadline)await setTimeout(100);
    assert.ok(existsSync(marker));pid=Number(readFileSync(marker,'utf8'));identity=processIdentity(pid);assert.ok(identity);
    if(mode==='display'){
      writeFileSync(join(handle.directory,'tree-stop-error.json'),JSON.stringify({id,pid,identity,confirmed:true}));
      await assert.rejects(adapter.stop(handle),/Temporary display lookup/);
      assert.notEqual(processIdentity(pid),identity,'The tree really stopped before display lookup failed');
      await adapter.stop(handle);
      assert.notEqual((await adapter.observe(handle)).state,'running');
    }else if(mode==='crash'){
      const script=join(directory,'stop.mjs');
      writeFileSync(script,`import {HerdrAdapter} from ${JSON.stringify(new URL('../src/agents/herdr.ts',import.meta.url).href)};await new HerdrAdapter().stop(${JSON.stringify(handle)});`);
      observer=spawn(process.execPath,[script],{env:environment,windowsHide:true,stdio:'ignore'});
      const stoppingDeadline=Date.now()+10000;
      while(!existsSync(stopStarted)&&Date.now()<stoppingDeadline)await setTimeout(100);
      const stopError=join(handle.directory,'tree-stop-error.json');
      assert.ok(existsSync(stopStarted),existsSync(stopError)?readFileSync(stopError,'utf8'):'Controller did not reach the injected stop boundary');
      const exited=new Promise(resolve=>observer!.once('exit',resolve));observer.kill('SIGKILL');await exited;
      await assert.rejects(adapter.observe(handle),/unresolved/i,'Controller death must not erase uncertainty about surviving descendants');
      await assert.rejects(adapter.stop(handle),/unresolved/i);
      assert.equal(processIdentity(pid),identity);
    }else if(partial){
      await assert.rejects(adapter.stop(handle),'A failed tree stop cannot be acknowledged because its root disappeared');
      if(mode==='partial'){
        await assert.rejects(adapter.stop(handle),/unresolved/i,'Retry must retain the unresolved descendant risk');
        await assert.rejects(adapter.observe(handle),/unresolved/i,'Observation must not authorize replacement after partial cleanup');
        assert.equal(processIdentity(pid),identity,'The fixture must actually leave the nested hook alive');
      }else{
        const root = JSON.parse(readFileSync(join(handle.directory, 'started.json'), 'utf8'));
        assert.equal(processIdentity(root.wrapperPid), root.wrapperIdentity, 'The failed stop left the exact root available for retry');
        assert.equal(processIdentity(pid), identity, 'The owned writer is still running before retry');
        const restored=new HerdrAdapter();await restored.stop(handle);
        assert.notEqual((await restored.observe(handle)).state,'running');
        assert.notEqual(processIdentity(pid),identity);
        assert.equal(existsSync(join(handle.directory,'tree-stop-error.json')),false,'A proven complete stop clears its transient failure');
      }
    }else if(mode==='root-loss'){
      const started=JSON.parse(readFileSync(join(handle.directory,'started.json'),'utf8'));
      await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',`Stop-Process -Id ${started.wrapperPid} -Force -ErrorAction Stop`],{windowsHide:true});
      const deadline=Date.now()+10000;
      while(processIdentity(pid)===identity&&Date.now()<deadline)await setTimeout(100);
      assert.notEqual(processIdentity(pid),identity,'Kernel containment must terminate the nested hook after root-only loss');
      await adapter.stop(handle);
      assert.equal((await adapter.observe(handle)).state,'interrupted');
    }else if(mode==='exited-error'){
      const started=JSON.parse(readFileSync(join(handle.directory,'started.json'),'utf8'));
      await assert.rejects(promisify(execFile)('taskkill.exe',['/PID',String(started.wrapperPid),'/T','/F'],{windowsHide:true,env:environment}),/Simulated tree termination failure/);
      // The contained wrapper's last handle closes the entire job. Establish
      // that real effect before asking the adapter to reconcile the error.
      const exitedDeadline=Date.now()+10000;
      while(processIdentity(pid)===identity&&Date.now()<exitedDeadline)await setTimeout(100);
      assert.notEqual(processIdentity(pid),identity,'The hook must have exited before reconciliation begins');
      assert.notEqual(processIdentity(started.wrapperPid),started.wrapperIdentity,'The root must already be gone');
      writeFileSync(join(handle.directory,'tree-stop-error.json'),JSON.stringify({id,pid:started.wrapperPid,identity:started.wrapperIdentity,error:'Simulated nonzero taskkill exit after termination'}));
      let stopError:unknown;
      try{await adapter.stop(handle);}catch(error){stopError=error;}
      assert.notEqual(processIdentity(pid),identity,'The real nested Git hook must have exited despite the simulated command error');
      for(const [file,role] of [['started.json','wrapper'],['child.json','child']] as const){
        const record=JSON.parse(readFileSync(join(handle.directory,file),'utf8'));
        assert.notEqual(processIdentity(record[role+'Pid']),record[role+'Identity'],'The recorded process must have exited');
      }
      if(stopError)throw stopError;
      assert.notEqual((await adapter.observe(handle)).state,'running');
    }else{
      await adapter.stop(handle);
      assert.notEqual((await adapter.observe(handle)).state,'running');
      assert.notEqual(processIdentity(pid),identity,'A stopped terminal must not leave its detached source writer alive');
    }
  }finally{
    writeFileSync(releaseStop,'finish');
    if(observer&&observer.exitCode===null&&observer.signalCode===null){const exited=new Promise(resolve=>observer!.once('exit',resolve));observer.kill('SIGKILL');await exited;}
    if(pid&&identity&&processIdentity(pid)===identity)await promisify(execFile)(join(process.env.WINDIR!,'System32','taskkill.exe'),['/PID',String(pid),'/T','/F'],{windowsHide:true});
    if(!partial&&mode!=='exited-error')await adapter.stop(handle);
  }
});

test('a real worker terminal reports its role and activity to Herdr without a separate watch process',{skip: herdrCoreSkip},async()=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-visible-worker-')),adapter=new HerdrAdapter();
  const id=crypto.randomUUID(),core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
  const handle=await adapter.launch({id,directory,cwd:directory,executable:process.execPath,
    args:['-e','console.log("worker is executing here");setInterval(()=>{},1000)'],
    agent:{role:'developer',name:'Developer · Fix Dataverse reads',task:'Fix Dataverse reads: preserve retries\nand Unicode → results.'}} as any);
  try{
    let detail;const ready=Date.now()+5000;
    do{detail=JSON.parse((await promisify(execFile)(core,['get','--json',handle.address],{windowsHide:true})).stdout);if(detail.reported)break;await setTimeout(100);}while(Date.now()<ready);
    assert.equal(detail.reported,true,'The actual invocation must appear as a working agent');
    assert.equal(detail.status?.state,'working');assert.equal(detail.title,'Developer · Fix Dataverse reads');
    assert.equal(detail.status.title,'Developer · Fix Dataverse reads');
    assert.equal(detail.status.msg,'Fix Dataverse reads: preserve retries and Unicode → results.');
    let screen;const deadline=Date.now()+5000;
    do{screen=JSON.parse((await promisify(execFile)(core,['read','--json',handle.address],{windowsHide:true})).stdout);if(screen.text.includes('worker is executing here'))break;await setTimeout(100);}while(Date.now()<deadline);
    assert.match(screen.text,/worker is executing here/);
    assert.match(readFileSync(join(directory,'stdout.log'),'utf8'),/worker is executing here/);
    assert.equal((await adapter.find(JSON.parse(readFileSync(join(directory,'invocation.json'),'utf8'))))?.address,handle.address);
  }finally{await adapter.stop(handle);}
});

for(const mode of ['final','malformed','background','unnamed','large-tail','late-failure'])test(`a native worker retains its ${mode} journal before orderly exit`,{skip: herdrCoreSkip},async()=>{
  const malformed=mode==='malformed',background=mode==='background';
  const largeTail=mode==='large-tail'||mode==='late-failure',lateFailure=mode==='late-failure';
  const directory=mkdtempSync(join(tmpdir(),'hf-native-worker-')),adapter=new HerdrAdapter(undefined,{...process.env,COPILOT_HOME:join(directory,'home')}),id=crypto.randomUUID();
  const script=join(directory,'native.cjs');
  writeFileSync(script,`const fs=require('node:fs'),path=require('node:path');
    const session=process.argv[process.argv.indexOf('--session-id')+1];
    if(!process.argv.includes('-i')||!process.stdin.isTTY||!process.stdout.isTTY)process.exit(3);
    const dir=path.join(process.env.COPILOT_HOME||path.join(require('node:os').homedir(),'.copilot'),'session-state',session);fs.mkdirSync(dir,{recursive:true});
    const journal=path.join(dir,'events.jsonl');const event=(type,data,agentId)=>fs.appendFileSync(journal,JSON.stringify({type,data,agentId})+'\\n');
    event('session.start',{sessionId:session,context:{cwd:process.cwd()}});event('user.message',{content:process.argv[process.argv.indexOf('-i')+1]});
    event('assistant.message',{content:'Inspecting the assignment',toolRequests:[{id:'read',name:'view'}]});event('assistant.turn_end',{turnId:'tool-turn'});
    if(${background}){
      event('subagent.started',{toolCallId:'lead'},'lead');
      event('assistant.message',{content:'Waiting for the evidence lead'});event('assistant.turn_end',{turnId:'waiting'});
    }
    console.log('NATIVE INTERFACE READY');
    process.stdin.setRawMode(true);process.stdin.on('data',data=>{if(data.toString().includes('/exit'))process.exit(0)});
    let collected=false;
    const timer=setInterval(()=>{
      if(${background}&&!collected&&fs.existsSync('child-finished')){collected=true;event('subagent.completed',{},'lead');}
      if(!fs.existsSync('finish'))return;clearInterval(timer);
      event('assistant.turn_start',{turnId:'final'});
      event('assistant.message',{content:${malformed?JSON.stringify('Unstructured final answer'):`JSON.stringify({candidate:'fixed-candidate',summary:'Native result'})`}});
      event('assistant.turn_end',{turnId:'finished'});
      if(${largeTail}){
        for(let index=0;index<3;index++)event('session.usage_checkpoint',{usage:'x'.repeat(600_000)});
        if(${lateFailure})event('session.error',{message:'native failure after the reply'});
        process.exit(0);
      }
    },50);`);
  const handle=await adapter.launch({id,directory,cwd:directory,executable:process.execPath,args:[script],stdin:'Complete retained assignment',
    instructions:captureInstructions(directory),
    nativeCopilot:true,codebaseMemory:false,...(mode==='unnamed'?{}:{agent:{role:'developer',name:'Developer · native-fixture'}})} as any);
  try{
    await setTimeout(800);
    assert.equal((await adapter.observe(handle)).state,'running','Native interactive execution must remain alive');
    if(background){
      writeFileSync(join(directory,'child-finished'),'returned');await setTimeout(800);
      assert.equal((await adapter.observe(handle)).state,'running','A returned child cannot replace the parent final answer');
    }
    writeFileSync(join(directory,'finish'),'complete');
    const deadline=Date.now()+10000;let result=await adapter.observe(handle);
    while(result.state==='running'&&Date.now()<deadline){await setTimeout(100);result=await adapter.observe(handle);}
    assert.equal(result.state,'completed');assert.equal(result.exitCode,lateFailure?-1:0);
    const journal=readFileSync(join(directory,'stdout.log'),'utf8');assert.match(journal,malformed?/Unstructured final answer/:/fixed-candidate/);assert.match(journal,/assistant.turn_end/);
    if(largeTail)assert.ok(Buffer.byteLength(journal)>1_800_000);
    if(lateFailure)assert.match(result.failure??'',/native failure after the reply/);
    else assert.equal(result.failure,undefined);
  }finally{await adapter.stop(handle);}
});

test('large retained assignments reach the child intact without Windows command-line expansion',{skip: herdrCoreSkip},async()=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-large-input-')),adapter=new HerdrAdapter();
  const assignment='retained assignment\n'.repeat(5000);
  const handle=await adapter.launch({id:crypto.randomUUID(),directory,cwd:directory,executable:process.execPath,
    args:['-e','let text="";process.stdin.setEncoding("utf8");process.stdin.on("data",x=>text+=x);process.stdin.on("end",()=>{console.log(text.length);if(text.length!==100000)process.exit(4)})'],stdin:assignment} as any);
  try{
    const until=Date.now()+10000;let result=await adapter.observe(handle);
    while(result.state==='running'&&Date.now()<until){await setTimeout(50);result=await adapter.observe(handle);}
    assert.equal(result.state,'completed');assert.equal(result.exitCode,0,'The entire retained assignment must arrive on stdin');
    assert.equal(readFileSync(join(directory,'stdout.log'),'utf8').trim(),'100000');
  }finally{await adapter.stop(handle);}
});

test('a synchronous Windows launch failure retains its actual cause instead of becoming an unexplained interruption',{skip:herdrCoreSkip||process.platform!=='win32'},async()=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-launch-failure-')),adapter=new HerdrAdapter();
  const handle=await adapter.launch({id:crypto.randomUUID(),directory,cwd:directory,executable:process.execPath,args:['-e','x'.repeat(40000)]});
  try{
    const until=Date.now()+10000;let result=await adapter.observe(handle);
    while(result.state==='running'&&Date.now()<until){await setTimeout(50);result=await adapter.observe(handle);}
    assert.equal(result.state,'completed');assert.equal(result.exitCode,-1);assert.equal(result.failureCode,'ENAMETOOLONG');
  }finally{await adapter.stop(handle);}
});

test('a replacement observer recovers real command output and its failure exit code', {skip: herdrCoreSkip}, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-herdr-'));
  const adapter = new HerdrAdapter();
  const handle = await adapter.launch({
    id: crypto.randomUUID(), directory, cwd: directory,
    executable: process.execPath,
    args: ['-e', 'console.log("observable-output"); console.error("observable-error"); process.exit(7)'],
  });
  t.after(async () => {
    await adapter.stop(handle);
    rmSync(directory, { recursive: true, force: true });
  });
  const replacement = new HerdrAdapter();
  let observed = await replacement.observe(handle);
  const deadline = Date.now() + 15000;
  while (observed.state === 'running' && Date.now() < deadline) {
    await setTimeout(100);
    observed = await replacement.observe(handle);
  }
  assert.equal(observed.state, 'completed');
  assert.equal(observed.exitCode, 7);
  assert.match(readFileSync(join(directory, 'stdout.log'), 'utf8'), /observable-output/);
  assert.match(readFileSync(join(directory, 'stderr.log'), 'utf8'), /observable-error/);
});

test('a native reader holding the initial process record cannot interrupt command completion', {skip: herdrCoreSkip||
 (process.platform!=='win32'&&'The reader is a PowerShell script, which runs only on Windows')}, async () => {
  const directory=mkdtempSync(join(tmpdir(),'hf-process-record-reader-')),script=join(directory,'reader.ps1');
  writeFileSync(script,`param([string]$directory)
    [IO.File]::WriteAllText((Join-Path $directory 'reader-ready'),'ready')
    $recordPath=Join-Path $directory 'started.json'
    $end=[DateTime]::UtcNow.AddSeconds(10)
    while(!(Test-Path -LiteralPath $recordPath) -and [DateTime]::UtcNow -lt $end){[Threading.Thread]::Sleep(1)}
    $stream=[IO.File]::Open($recordPath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try{[IO.File]::WriteAllText((Join-Path $directory 'reader-locked'),'locked')
      while(!(Test-Path -LiteralPath (Join-Path $directory 'reader-release')) -and [DateTime]::UtcNow -lt $end){[Threading.Thread]::Sleep(10)}
    }finally{$stream.Dispose()}`);
  const reader=promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-File',script,directory],{windowsHide:true,timeout:15000});
  const adapter=new HerdrAdapter();let handle:Awaited<ReturnType<HerdrAdapter['launch']>>|undefined;
  const until=async(predicate:()=>boolean)=>{const end=Date.now()+10000;while(!predicate()&&Date.now()<end)await setTimeout(10);assert.ok(predicate());};
  try{
    await until(()=>existsSync(join(directory,'reader-ready')));
    handle=await adapter.launch({id:crypto.randomUUID(),directory,cwd:directory,executable:process.execPath,
      args:['-e','setTimeout(()=>{console.log("completion-under-reader");process.exit(7)},50)']});
    await until(()=>existsSync(join(directory,'reader-locked')));
    const receipt=readFileSync(join(directory,'started.json'),'utf8');
    assert.equal(JSON.parse(receipt).childPid,undefined,'The reader holds the initial wrapper record');
    let observed=await adapter.observe(handle);const end=Date.now()+8000;
    while(observed.state==='running'&&Date.now()<end){await setTimeout(25);observed=await adapter.observe(handle);}
    assert.equal(observed.state,'completed');assert.equal(observed.exitCode,7);
    assert.match(readFileSync(join(directory,'stdout.log'),'utf8'),/completion-under-reader/);
    assert.equal(readFileSync(join(directory,'started.json'),'utf8'),receipt);
  }finally{writeFileSync(join(directory,'reader-release'),'release');await reader;if(handle)await adapter.stop(handle);}
});

test('stopping requires the matching invocation and interruption cannot become completion', {skip: herdrCoreSkip}, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-stop-'));
  const adapter = new HerdrAdapter();
  const handle = await adapter.launch({
    id: crypto.randomUUID(), directory, cwd: directory,
    executable: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'],
  });
  t.after(async () => {
    await adapter.stop(handle);
    rmSync(directory, { recursive: true, force: true });
  });
  await assert.rejects(adapter.stop({ ...handle, id: crypto.randomUUID() }), /identity mismatch/);
  assert.equal((await adapter.observe(handle)).state, 'running');
  await adapter.stop(handle);
  assert.equal((await adapter.observe(handle)).state, 'interrupted');
});

test('an invocation deadline survives observer replacement and stops descendant writers', {skip: herdrCoreSkip}, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-deadline-'));
  const adapter = new HerdrAdapter();
  const timeoutMs = 10000;
  const descendantPath = join(directory, 'descendant.pid');
  const descendant = `const fs=require('node:fs'); fs.writeFileSync('descendant.pid',String(process.pid)); setInterval(()=>fs.appendFileSync('heartbeat','x'),50);`;
  const handle = await adapter.launch({
    id: crypto.randomUUID(), directory, cwd: directory, timeoutMs,
    executable: process.execPath,
    args: ['-e', `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{detached:true,stdio:'ignore'});setInterval(()=>{},1000);`],
  });
  t.after(async () => { await adapter.stop(handle); });
  const readyDeadline = Date.now() + timeoutMs;
  while (!existsSync(descendantPath) && Date.now() < readyDeadline) await setTimeout(50);
  assert.ok(existsSync(descendantPath), 'The descendant starts before the invocation deadline');
  const pid = Number(readFileSync(descendantPath, 'utf8'));
  const identity = processIdentity(pid);
  assert.ok(identity, 'Descendant is alive before deadline');
  const replacement = new HerdrAdapter();
  const stopDeadline = Date.now() + timeoutMs + 5000;
  let observed = await replacement.observe(handle);
  while (observed.state === 'running' && Date.now() < stopDeadline) {
    await setTimeout(100);
    observed = await replacement.observe(handle);
  }
  assert.equal(observed.state, 'interrupted');
  assert.notEqual(processIdentity(pid), identity, 'No descendant writer survives the deadline');
});

test('removed Herdr display records do not lose completion evidence or replay the command', {skip: herdrCoreSkip}, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-retained-'));
  const adapter = new HerdrAdapter();
  const invocation = { id: crypto.randomUUID(), directory, cwd: directory, executable: process.execPath,
    args: ['-e', `require('node:fs').appendFileSync('effects','once'); console.log('retained');`] };
  const handle = await adapter.launch(invocation);
  let observed = await adapter.observe(handle);
  const deadline = Date.now() + 5000;
  while (observed.state === 'running' && Date.now() < deadline) {
    await setTimeout(50); observed = await adapter.observe(handle);
  }
  assert.equal(observed.state, 'completed');
  await promisify(execFile)(process.env.HERDR_CORE_PATH??defaultHerdrCorePath(), ['rm', '--json', handle.address], { windowsHide: true });
  const replacement = new HerdrAdapter();
  assert.deepEqual(await replacement.observe(handle), { state: 'completed', exitCode: 0 });
  const retained = await replacement.launch(invocation);
  assert.deepEqual(await replacement.observe(retained), { state: 'completed', exitCode: 0 });
  assert.equal(readFileSync(join(directory, 'effects'), 'utf8'), 'once');
});

test('a retained manifest belongs to its launch whatever the usage report was told about it',()=>{
  const invocation={id:'run',directory:'d',cwd:'c',executable:'node',args:[]},labelled={...invocation,purpose:{run:'run',goalReview:true as const},timeoutMs:5};
  assert.equal(sameLaunch(JSON.stringify({...invocation,timeoutMs:5}),labelled),true,'started before an update that added the label');
  assert.equal(sameLaunch(JSON.stringify({...invocation,timeoutMs:6}),labelled),false);
  assert.equal(sameLaunch('{',labelled),false);
});
