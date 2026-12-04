import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess,{execFile,spawn,type ExecException,type ExecFileSyncOptionsWithStringEncoding} from 'node:child_process';
import {once} from 'node:events';
import {closeSync,existsSync,mkdirSync,mkdtempSync,openSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {MachineLeases, machineLeasePath} from '../src/machine-leases.ts';
import {processIdentity} from '../src/process-identity.ts';
import {inspectWorkerJob,stopOwnedProcess} from '../src/windows-job.ts';
import {administrators,readWatchAcl,sandboxGroup,watchAcl,watchState} from './watch-fixtures.ts';

process.env.CRUCIBLE_MACHINE_LEASES='1';

const execute = promisify(execFile);
const cli = (env:NodeJS.ProcessEnv,...args:string[]) => execute(process.execPath,['--no-warnings','src/cli.ts','lease',...args],{env,windowsHide:true,timeout:15_000});
function reportHarnessFailure(t:TestContext,error:ExecException&{stdout?:string;stderr?:string}):never{
  const {code,killed,signal,stdout,stderr}=error;
  t.diagnostic(JSON.stringify({code,killed,signal,stdout,stderr}));
  throw error;
}
const until=async(condition:()=>boolean)=>{
  const deadline=performance.now()+6_000;
  while(!condition()){
    if(performance.now()>=deadline)assert.fail('The lease fixture did not reach the expected state');
    await delay(30);
  }
};

test('a live PID loses its lease when it misses a heartbeat and cannot renew it afterward', async t=>{
  const table=new MachineLeases(join(mkdtempSync(join(tmpdir(),'hf-lease-expiry-')),'shared','leases.sqlite'),String,1);
  const now=Date.now();t.mock.timers.enable({apis:['Date'],now});
  const hung=await table.acquire({kind:'suite',exclusive:true,waitMs:0,maxDurationMs:4_000});
  t.mock.timers.setTime(now+1_100);
  assert.deepEqual(table.list().held,[],'the PID is still alive but the heartbeat is overdue');
  assert.deepEqual(table.list().expired.map(row=>[row.id,row.expiryReason]),[[hung.id,'heartbeat missed']]);
  assert.equal(table.renew(hung.id,hung),false);
  const next=await table.acquire({kind:'build',waitMs:0});
  assert.ok(table.release(next.id,next));
  assert.equal(table.list().expired[0]?.id,hung.id,'admitting more work preserves the recent expiry');
});

test('heartbeats extend a held lease only up to the acquire duration override', async t=>{
  const table=new MachineLeases(join(mkdtempSync(join(tmpdir(),'hf-lease-maximum-')),'shared','leases.sqlite'),String,1);
  const now=Date.now();t.mock.timers.enable({apis:['Date'],now});
  const lease=await table.acquire({kind:'browser',waitMs:0,maxDurationMs:4_000});
  for(const elapsed of [750,1_500,2_250,3_000,3_750]){
    t.mock.timers.setTime(now+elapsed);
    assert.ok(table.renew(lease.id,lease));
  }
  t.mock.timers.setTime(now+4_000);
  assert.deepEqual(table.list().held,[]);
  assert.deepEqual(table.list().expired.map(row=>row.expiryReason),['maximum duration reached']);
  assert.equal(table.renew(lease.id,lease),false);
});

test('first use creates an owner-only lease directory and table', async()=>{
  const directory=join(mkdtempSync(join(tmpdir(),'hf-lease-acl-')),'shared');
  const table=new MachineLeases(join(directory,'leases.sqlite'));
  const lease=await table.acquire({kind:'build',waitMs:0});
  try{
    const acl=readWatchAcl(directory);
    assert.equal(acl.protected,true);
    assert.ok(acl.rules.every(rule=>!rule.inherited));
    assert.equal(acl.owner,acl.user);
    assert.deepEqual(acl.rules.map(rule=>rule.sid),[acl.user]);
    assert.deepEqual(readWatchAcl(table.path).rules.map(rule=>rule.sid),[acl.user]);
  }finally{table.release(lease.id,lease);}
});

for(const target of ['directory','table'] as const)test(`the lease store refuses a ${target} readable by another Windows principal`,async()=>{
  const directory=join(mkdtempSync(join(tmpdir(),'hf-lease-acl-refuse-')),'shared');
  const table=new MachineLeases(join(directory,'leases.sqlite'));
  const lease=await table.acquire({kind:'build',waitMs:0});
  table.release(lease.id,lease);
  watchAcl(target==='directory'?directory:table.path,{reset:'private',grant:'Read'});
  assert.throws(()=>table.list(),/access/i);
  await assert.rejects(table.acquire({kind:'build',waitMs:0}),/access/i);
});

test('an Administrators-owned lease table requires an elevated Windows caller',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const table=new MachineLeases(join(watchState(t),'shared','leases.sqlite'),String,1);
  const lease=await table.acquire({kind:'build',waitMs:0});
  const run=childProcess.execFileSync;
  let elevated=true,owner=administrators;
  const seam=t.mock.method(childProcess,'execFileSync',(command:string,args:string[],options:ExecFileSyncOptionsWithStringEncoding)=>{
    if(options.env?.CRUCIBLE_LEASE_ACCESS_PATH!==table.path)return run(command,args,options);
    const script=Buffer.from(args.at(-1)!,'base64').toString('utf16le');
    const entry='\n$db = $env:CRUCIBLE_LEASE_ACCESS_PATH';
    assert.ok(script.includes(entry));
    const rewritten=script.replace(entry,()=>String.raw`
function Test-ElevatedAdministrator { return $${elevated} }
function Get-Acl([string]$LiteralPath) {
  $acl = Microsoft.PowerShell.Security\Get-Acl -LiteralPath $LiteralPath
  if ($LiteralPath -eq $db) { $acl.SetOwner([Security.Principal.SecurityIdentifier]::new('${owner}')) }
  return $acl
}
${entry}`);
    return run(command,[...args.slice(0,-1),Buffer.from(rewritten,'utf16le').toString('base64')],options);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(table.list().held[0]?.id,lease.id);
    assert.ok(table.release(lease.id,lease));
    const refused=(error:unknown)=>String(error).includes(table.path)&&String(error).includes('owned by the current account');
    elevated=false;
    assert.throws(()=>table.list(),refused);
    elevated=true;
    owner=sandboxGroup;
    await assert.rejects(table.acquire({kind:'build',waitMs:0}),refused);
  } finally {seam.mock.restore();syncBuiltinESMExports();}
});

test('process identity probes leave the shared SQLite writer available even during a grant decision',async()=>{
  const path=join(mkdtempSync(join(tmpdir(),'hf-lease-writer-')),'shared','leases.sqlite');
  let probe=false,writeError:unknown;
  const table=new MachineLeases(path,pid=>{
    if(probe){
      using peer=new DatabaseSync(path);
      try{peer.exec('BEGIN IMMEDIATE; ROLLBACK');}catch(error){writeError=error;}
    }
    return String(pid);
  });
  const held=await table.acquire({kind:'build',pid:42,waitMs:0});
  probe=true;
  assert.equal(table.atAdmission(load=>load.local),1);
  assert.equal(writeError,undefined);
  table.release(held.id,held);
});

test('two instances share held and waiting leases in one table outside their states', async () => {
  const account=mkdtempSync(join(tmpdir(),'hf-lease-table-'));
  const env = {LOCALAPPDATA:account,ProgramData:join(account,'other')};
  const path = machineLeasePath(env);
  assert.equal(path,join(account,'Crucible-Leases','machine-leases.sqlite'));
  assert.equal(path,machineLeasePath({...env,CRUCIBLE_STATE:'elsewhere',TEMP:'other-temp'}));
  const owners = new Map([[10,'first'],[20,'second'],[30,'third'],[process.pid,'requester']]);
  const first = new MachineLeases(path,pid=>owners.get(pid),1);
  const second = new MachineLeases(path,pid=>owners.get(pid),1);
  const ordinary = await first.acquire({kind:'build',pid:10,waitMs:0});
  const exclusive = second.acquire({kind:'suite',exclusive:true,pid:20,waitMs:15_000});
  assert.deepEqual(first.list().waiting.map(item=>[item.pid,item.kind]), [[process.pid,'suite']]);
  await assert.rejects(first.acquire({kind:'browser',pid:30,waitMs:0}), /Timed out/);
  assert.equal(first.release(ordinary.id,{pid:10,identity:'reused'}),false);
  assert.deepEqual(second.list().held.map(item=>item.id), [ordinary.id]);
  owners.set(10,'reused');
  const granted = await exclusive;
  assert.equal(granted.pid,20);
  assert.ok(granted.requestedAt<=granted.acquiredAt!);
  assert.deepEqual(first.list().held.map(item=>item.id), [granted.id]);
  assert.deepEqual(second.list().waiting, []);
  await assert.rejects(first.acquire({kind:'agent',work:'agent',pid:30,waitMs:0}), /Timed out/);
  owners.delete(20);
  assert.deepEqual(first.list().held, []);
});

test('admission waits visibly through repeated changes to the process snapshot',async()=>{
  const path=join(mkdtempSync(join(tmpdir(),'hf-lease-changes-')),'shared','leases.sqlite');
  let changes=0,heldId:string|undefined;
  const waiting:{requestedAt:string;reason:string}[]=[];
  const table=new MachineLeases(path,pid=>{
    if(pid===42&&heldId&&changes<10){
      using peer=new DatabaseSync(path);
      peer.prepare('UPDATE leases SET renewBy=renewBy+1 WHERE id=?').run(heldId);
      changes++;
    }
    return String(pid);
  },2);
  const held=await table.acquire({kind:'build',pid:42,waitMs:0});
  heldId=held.id;
  try{
    const lease=await table.acquire({kind:'browser',onWait:wait=>waiting.push(wait)});
    assert.equal(changes,10);
    assert.deepEqual(waiting,[{requestedAt:lease.requestedAt,reason:'machine lease table is busy or changing'}]);
    table.release(lease.id,lease);
  }finally{table.release(held.id,held);}
});

test('admission retries a busy SQLite table and keeps the original wait time',async()=>{
  const path=join(mkdtempSync(join(tmpdir(),'hf-lease-busy-')),'shared','leases.sqlite');
  const table=new MachineLeases(path,String);
  const prior=await table.acquire({kind:'build',waitMs:0});
  table.release(prior.id,prior);
  const waiting:{requestedAt:string;reason:string}[]=[];
  using peer=new DatabaseSync(path);
  peer.exec('BEGIN EXCLUSIVE');
  const pending=table.acquire({kind:'suite',exclusive:true,onWait:wait=>waiting.push(wait)});
  void pending.catch(()=>{});
  try{await delay(400);}
  finally{peer.exec('ROLLBACK');}
  const lease=await pending;
  assert.deepEqual(waiting,[{requestedAt:lease.requestedAt,reason:'machine lease table is busy or changing'}]);
  table.release(lease.id,lease);
});

test('a running Crucible command drains before an exclusive lease and ordinary leases share the local-job bound', async () => {
  const directory = mkdtempSync(join(tmpdir(),'hf-lease-bound-'));
  const table = new MachineLeases(join(directory,'shared','leases.sqlite'),String,2);
  const job = await table.acquire({kind:'build',work:'local',pid:1,waitMs:0});
  const browser = await table.acquire({kind:'browser',pid:2,waitMs:0});
  await assert.rejects(table.acquire({kind:'scenario',pid:3,waitMs:0}), /Timed out/);
  const abort = new AbortController();
  const suite = table.acquire({kind:'suite',exclusive:true,pid:3,waitMs:15_000,signal:abort.signal});
  assert.equal(table.list().waiting[0]?.kind,'suite');
  assert.equal(table.release(browser.id,browser),true);
  await assert.rejects(table.acquire({kind:'agent',work:'agent',pid:4,waitMs:0}),/Timed out/);
  abort.abort();
  await assert.rejects(suite,{name:'AbortError'});
  assert.deepEqual(table.list().waiting, []);
  assert.equal(table.release(job.id,job),true);
});

test('an exclusive suite drains running work before any already queued ordinary work can start',async()=>{
  const table=new MachineLeases(join(mkdtempSync(join(tmpdir(),'hf-lease-draining-')),'shared','leases.sqlite'),String,1);
  const running=await table.acquire({kind:'build',pid:10,waitMs:0});
  const controller=new AbortController();
  const ordinary=table.acquire({kind:'build',pid:20,signal:controller.signal});
  const suite=table.acquire({kind:'suite',exclusive:true,pid:30,signal:controller.signal});
  void ordinary.catch(()=>{});void suite.catch(()=>{});
  try{
    assert.ok(table.release(running.id,running));
    const granted=await Promise.race([ordinary,suite]);
    assert.equal(granted.kind,'suite');
    assert.equal(table.list().waiting[0]?.kind,'build');
    assert.ok(table.release(granted.id,granted));
    assert.equal((await ordinary).pid,20);
  }finally{
    controller.abort();
    for(const result of await Promise.allSettled([ordinary,suite]))if(result.status==='fulfilled')table.release(result.value.id,result.value);
  }
});

test('the CLI acquires for the caller, lists across states, and releases on command failure', async () => {
  const directory = mkdtempSync(join(tmpdir(),'hf-lease-cli-'));
  const env = {...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared')};
  const got = JSON.parse((await cli(env,'acquire','--kind','suite','--exclusive','--json','--state',join(directory,'first'))).stdout);
  assert.equal(got.kind,'suite');
  assert.equal(got.pid,process.pid);
  const listed = JSON.parse((await cli(env,'list','--json','--state',join(directory,'second'))).stdout);
  assert.deepEqual(listed.held,[got]);
  await assert.rejects(cli(env,'run','--kind','build','--max-wait','0','--',process.execPath,'-e','process.exit(0)'),
    error=> (error as {code:number;stderr:string}).code===1 && /Timed out/.test((error as {stderr:string}).stderr));
  assert.deepEqual(JSON.parse((await cli(env,'release',got.id,'--json')).stdout),{id:got.id,released:true});
  await assert.rejects(cli(env,'run','--kind','build','--',process.execPath,'-e','console.log("child output");process.exit(7)'),
    error=> (error as {code:number;stdout:string}).code===7 && /child output/.test((error as {stdout:string}).stdout));
  await assert.rejects(cli(env,'run','--kind','agent','--',join(directory,'missing.exe')),/ENOENT/);
  assert.deepEqual(JSON.parse((await cli(env,'list','--json')).stdout),{held:[],waiting:[],expired:[]});
  assert.equal(existsSync(join(directory,'first')),false);
  assert.equal(existsSync(join(directory,'second')),false);
});

test('explicit CLI ownership accepts a caller descendant and rejects an inspectable process outside the callers tree',async()=>{
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(mkdtempSync(join(tmpdir(),'hf-lease-caller-')),'shared')};
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
  const closed=once(child,'close');
  try{
    const owner=String(child.pid);
    const got=JSON.parse((await cli(env,'acquire','--kind','build','--owner-pid',owner,'--json')).stdout);
    assert.equal(got.pid,child.pid);
    await assert.rejects(cli(env,'release',got.id,'--owner-pid',String(process.ppid)),/caller or .*descendant/i);
    await assert.rejects(cli(env,'acquire','--kind','build','--owner-pid',String(process.ppid)),/caller or .*descendant/i);
    await cli(env,'release',got.id,'--owner-pid',owner);
  }finally{child.kill();await closed;}
});

test('the CLI releases a descendant lease only with the matching process binding',async()=>{
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(mkdtempSync(join(tmpdir(),'hf-lease-install-owner-')),'shared')};
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
  const closed=once(child,'close');
  try{
    const {id}=JSON.parse((await cli(env,'acquire','--kind','build','--owner-pid',String(child.pid),'--json')).stdout);
    await assert.rejects(cli(env,'release',id,'--json'),error=>{
      assert.deepEqual(JSON.parse((error as {stdout:string}).stdout),{id,released:false});
      return true;
    });
    await cli(env,'release',id,'--owner-pid',String(child.pid));
  }finally{child.kill();await closed;}
});

test('killing lease run keeps an exclusive lease until the exact command has exited',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-orphan-'));
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared')};
  const path=machineLeasePath(env),table=new MachineLeases(path);
  const marker=join(directory,'ready'),finish=join(directory,'finish'),log=join(directory,'runner.log');
  const diagnostics=openSync(log,'wx');
  const runner=spawn(process.execPath,['src/cli.ts','lease','run','--kind','suite','--exclusive','--',process.execPath,'-e',`
    const fs=require('node:fs');
    const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(finish)}))clearInterval(timer);},20);
    fs.writeFileSync(${JSON.stringify(marker)},JSON.stringify({pid:process.pid,id:process.env.CRUCIBLE_LEASE_ID}));`],
  {env,windowsHide:true,stdio:['ignore',diagnostics,diagnostics]});
  closeSync(diagnostics);
  const closed=once(runner,'close');
  const runnerIdentity=processIdentity(runner.pid!);
  let command:{pid:number;id:string}|undefined,identity:string|undefined;
  try{
    await until(()=>existsSync(marker)&&readFileSync(marker,'utf8').endsWith('}'));
    command=JSON.parse(readFileSync(marker,'utf8')) as {pid:number;id:string};
    identity=processIdentity(command!.pid);
    assert.ok(identity);
    await until(()=>table.list().held.some(lease=>lease.id===command!.id&&lease.childPid===command!.pid));
    const held=table.list().held.find(lease=>lease.id===command!.id);
    assert.ok(held);
    assert.equal(held.childIdentity,identity);
    assert.ok(runnerIdentity);
    assert.equal(stopOwnedProcess(runner.pid!,runnerIdentity),'stopped');
    await closed;
    t.mock.timers.enable({apis:['Date'],now:Date.now()+5*60*60_000});
    assert.equal(processIdentity(command!.pid),identity,readFileSync(log,'utf8'));
    await assert.rejects(table.acquire({kind:'suite',exclusive:true,waitMs:0}),/exclusive suite lease held/);
    const observer=new MachineLeases(path,pid=>pid===held.pid?undefined:processIdentity(pid));
    assert.equal(observer.list().held[0]?.id,held.id,'the exact command keeps the lease even without its wrapper');
    const reused=new MachineLeases(path,pid=>pid===command!.pid?'different creation time':undefined);
    assert.deepEqual(reused.list().held,[],'PID reuse does not hold a lease');
    writeFileSync(finish,'');
    await until(()=>processIdentity(command!.pid)!==identity&&table.list().held.length===0);
    const next=await table.acquire({kind:'suite',exclusive:true,waitMs:0});
    table.release(next.id,next);
  }finally{
    writeFileSync(finish,'');
    if(runner.exitCode===null&&runner.signalCode===null)runner.kill();
    await closed;
    if(command)await until(()=>inspectWorkerJob(command!.id)<=0);
    const errors=readFileSync(log,'utf8').trim();
    if(errors)t.diagnostic(errors);
  }
});

test('lease run reports a SQLite release failure and preserves the command exit code',async()=>{
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(mkdtempSync(join(tmpdir(),'hf-lease-release-error-')),'shared')};
  const path=machineLeasePath(env);
  await assert.rejects(cli(env,'run','--kind','build','--',process.execPath,'--input-type=module','-e',`
    import {DatabaseSync} from 'node:sqlite';
    const db=new DatabaseSync(${JSON.stringify(path)});
    db.exec("CREATE TRIGGER refuse_release BEFORE DELETE ON leases BEGIN SELECT RAISE(FAIL,'fixture release denied'); END");
    db.close();process.exit(7);`),error=>{
    assert.equal((error as {code:number}).code,7);
    assert.match((error as {stderr:string}).stderr,/release.*fixture release denied/i);
    return true;
  });
});

test('a real holder expires after exit and a Windows command shim sees the inherited lease', async () => {
  const directory = mkdtempSync(join(tmpdir(),'hf-lease-process-'));
  const env = {...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared')};
  const shim = join(directory,'fixture.cmd');
  writeFileSync(shim,'@echo off\r\nif not "%~1"=="two words" exit /b 8\r\nif not defined CRUCIBLE_LEASE_ID exit /b 9\r\necho inherited\r\n');
  assert.match((await cli(env,'run','--kind','scenario','--',shim,'two words')).stdout,/inherited/);
  const child = spawn(process.execPath,['--no-warnings','--input-type=module','-e',
    `import {MachineLeases} from ${JSON.stringify(new URL('../src/machine-leases.ts',import.meta.url).href)};
    await new MachineLeases().acquire({kind:'agent',exclusive:true}); console.log('holding'); setInterval(()=>{},1000);`],
    {env,windowsHide:true,stdio:['ignore','pipe','inherit']});
  const exited=once(child,'close');
  try {
    const [ready] = await Promise.race([once(child.stdout,'data'),exited.then(()=>{throw Error('Holder exited early');})]);
    assert.match(String(ready),/holding/);
    assert.equal(JSON.parse((await cli(env,'list','--json')).stdout).held[0]?.pid,child.pid);
  } finally {child.kill();await exited;}
  await delay(20);
  assert.deepEqual(JSON.parse((await cli(env,'list','--json')).stdout),{held:[],waiting:[],expired:[]});
});

test('a stopped waiting CLI expires while its potential owner shell is still alive', async () => {
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-waiter-'));
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared')};
  const table=new MachineLeases(machineLeasePath(env));
  const held=await table.acquire({kind:'suite',exclusive:true,waitMs:0});
  const child=spawn(process.execPath,['src/cli.ts','lease','acquire','--kind','suite','--exclusive'],{env,windowsHide:true,stdio:'ignore'});
  const closed=once(child,'close');
  try{
    const deadline=Date.now()+6000;
    while(!table.list().waiting.length&&Date.now()<deadline)await delay(30);
    assert.equal(table.list().waiting[0]?.pid,child.pid);
    child.kill();await closed;
    assert.deepEqual(table.list().waiting,[]);
    assert.equal(table.list().held[0]?.id,held.id);
  }finally{if(child.exitCode===null&&child.signalCode===null)child.kill();await closed;table.release(held.id,held);}
});

test('a contained check waits at the process boundary and its live reservation blocks a suite', async () => {
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-check-'));
  const table=new MachineLeases();
  const lease=await table.acquire({kind:'suite',exclusive:true,waitMs:0});
  const id=crypto.randomUUID(),manifest=join(directory,'invocation.json'),marker=join(directory,'ran'),finish=join(directory,'finish');
  writeFileSync(manifest,JSON.stringify({id,directory,cwd:directory,checkName:'fixture',executable:process.execPath,timeoutMs:0,
    args:['-e',`const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(marker)},'started');
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(finish)}))clearInterval(timer);},20);`]}));
  const worker=spawn(process.execPath,['src/invocation-worker.ts',manifest],{windowsHide:true,stdio:'ignore'});
  const closed=once(worker,'close');
  try {
    await until(()=>table.list().waiting.some(row=>row.pid===worker.pid&&row.work==='local'));
    assert.equal(existsSync(marker),false);
    table.release(lease.id,lease);
    await until(()=>existsSync(marker));
    await assert.rejects(table.acquire({kind:'suite',exclusive:true,waitMs:0}),/Timed out/);
    writeFileSync(finish,'');
    assert.deepEqual(await closed,[0,null]);
    assert.deepEqual(table.list(),{held:[],waiting:[],expired:[]});
  }finally{
    if(worker.exitCode===null&&worker.signalCode===null){if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);else worker.kill();}
    await closed;
    table.release(lease.id,lease);
  }
});

test('a native check waits visibly beyond its command timeout and then runs',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-check-deadline-'));
  const table=new MachineLeases();
  const lease=await table.acquire({kind:'suite',exclusive:true,waitMs:0});
  const manifest=join(directory,'invocation.json');
  writeFileSync(manifest,JSON.stringify({id:crypto.randomUUID(),directory,cwd:directory,checkName:'bounded',executable:process.execPath,
    timeoutMs:750,args:['-e','console.log("ran after admission")']}));
  const worker=spawn(process.execPath,['src/invocation-worker.ts',manifest],{windowsHide:true,stdio:'ignore'});
  const closed=once(worker,'close');
  try{
    await until(()=>table.list().waiting.some(row=>row.pid===worker.pid));
    const waiting=table.list().waiting.find(row=>row.pid===worker.pid)!;
    await delay(1_000);
    assert.equal(existsSync(join(directory,'result.json')),false,'the command budget starts on admission');
    assert.equal(existsSync(join(directory,'child.json')),false);
    assert.ok(readFileSync(join(directory,'stderr.log'),'utf8').includes(
      `Waiting for a machine lease (build) since ${waiting.requestedAt}. exclusive suite lease held.`));
    table.release(lease.id,lease);
    assert.deepEqual(await closed,[0,null]);
    assert.match(readFileSync(join(directory,'stdout.log'),'utf8'),/ran after admission/);
    assert.deepEqual(table.list().waiting,[]);
  }finally{
    if(worker.exitCode===null&&worker.signalCode===null)worker.kill();
    await closed;
    table.release(lease.id,lease);
  }
});

for(const [kind,nested] of [['browser',false],['browser',true],['suite',true]] as const)test(`the ${nested?'nested ':''}harness shares only the wrapped ${kind} lease`,async t=>{
  // The nested harness's native helper compiler needs a short Windows scratch path.
  const directory=mkdtempSync(join(homedir(),'AppData','Local','Temp','hf-m-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const leasePath=join(directory,'leases');
  mkdirSync(join(directory,'test'));
  const fixture=join(directory,'test','dashboard-browser-payload.test.ts');
  const table=JSON.stringify(machineLeasePath({CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:leasePath}));
  writeFileSync(fixture,`import assert from 'node:assert/strict';import {test} from 'node:test';
    import {MachineLeases} from ${JSON.stringify(new URL('../src/machine-leases.ts',import.meta.url).href)};
    test('only the lease is held',()=>{
      const {held}=new MachineLeases(${table}).list();
      assert.deepEqual(held.map(item=>[item.kind,item.exclusive]),[[${JSON.stringify(kind)},${kind==='suite'}]]);
      assert.deepEqual(new MachineLeases().list().held,[]);
    });`);
  const env={...process.env,TEMP:directory,TMP:directory,TMPDIR:directory,GITHUB_ACTIONS:'false',
    LOCALAPPDATA:directory,ProgramData:join(directory,'ProgramData'),CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:leasePath};
  let command='test/run-tests.ts';
  if(nested){
    command=join(directory,'suite.mjs');
    writeFileSync(command,`import {spawn} from 'node:child_process';import {once} from 'node:events';
      import {withTestLease} from ${JSON.stringify(new URL('./test-lease.ts',import.meta.url).href)};
      process.exitCode=await withTestLease(${JSON.stringify(kind)},async lease=>{
        const child=spawn(process.execPath,['test/run-tests.ts',process.argv[2]],{
          env:{...process.env,HERDR_FACTORY_TEST_SUITE_LEASE:lease},stdio:'inherit',windowsHide:true});
        return (await once(child,'close'))[0]??1;
      });`);
  }
  const run=await cli(env,'run','--kind',kind,...(kind==='suite'?['--exclusive']:[]),'--',process.execPath,command,fixture)
    .catch(error=>reportHarnessFailure(t,error));
  assert.match(run.stdout,/only the lease is held/);
  assert.deepEqual(new MachineLeases(machineLeasePath(env)).list(),{held:[],waiting:[],expired:[]});
});

for(const enabled of [false,true])test(`a fast suite leaves the account default untouched with machine leases ${enabled?'enabled':'disabled'}`,async t=>{
  const directory=mkdtempSync(join(homedir(),'AppData','Local','Temp','hf-m-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const env:NodeJS.ProcessEnv={...process.env,TEMP:directory,TMP:directory,TMPDIR:directory,GITHUB_ACTIONS:'false',LOCALAPPDATA:directory,
    ProgramData:join(directory,'ProgramData'),CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared'),
    HERDR_FACTORY_TEST_FILES:'^test/full-suite\\.test\\.ts$'};
  if(!enabled)delete env.CRUCIBLE_MACHINE_LEASES;
  const result=await execute(process.execPath,['test/run-tests.ts','--fast'],{env,windowsHide:true,timeout:30_000})
    .catch(error=>reportHarnessFailure(t,error));
  assert.match(result.stdout,/ok\s+test\/full-suite\.test\.ts/);
  assert.equal(existsSync(machineLeasePath(env)),enabled);
  assert.equal(existsSync(env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY!),enabled);
  assert.equal(existsSync(join(directory,'Crucible-Leases')),false);
  assert.equal(existsSync(env.ProgramData!),false);
});
