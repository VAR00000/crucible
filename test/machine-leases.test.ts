import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess,{execFile,spawn,type ExecException,type ExecFileSyncOptionsWithStringEncoding} from 'node:child_process';
import {once} from 'node:events';
import {closeSync,existsSync,mkdirSync,mkdtempSync,openSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {MachineLeases, machineLeasePath} from '../src/machine-leases.ts';
import {checkMachineLeaseAccess} from '../src/machine-lease-access.ts';
import {defaultMachineLimits} from '../src/machine-limits.ts';
import {leaseAdmissionBlocker} from '../src/parallelism.ts';
import {exclusiveCheckKey} from '../src/project.ts';
import {processIdentity} from '../src/process-identity.ts';
import {inspectWorkerJob,readLiveProcessIdentity,stopOwnedProcess} from '../src/windows-job.ts';
import {withTestLease} from './test-lease.ts';
import {administrators,readWatchAcl,sandboxGroup,watchAcl,watchState} from './watch-fixtures.ts';

process.env.CRUCIBLE_MACHINE_LEASES='1';

const execute = promisify(execFile);
const cli = (env:NodeJS.ProcessEnv,...args:string[]) => execute(process.execPath,['--no-warnings','src/cli.ts','lease',...args],{env,windowsHide:true,timeout:15_000});
const sourceCli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
function reportHarnessFailure(t:TestContext,error:ExecException&{stdout?:string;stderr?:string}):never{
  const {code,killed,signal,stdout,stderr}=error;
  t.diagnostic(JSON.stringify({code,killed,signal,stdout,stderr}));
  throw error;
}
const until=async(condition:()=>boolean,timeout=6_000)=>{
  const deadline=performance.now()+timeout;
  while(!condition()){
    if(performance.now()>=deadline)assert.fail('The lease fixture did not reach the expected state');
    await delay(30);
  }
};

test('installations share independently capped machine work and live changes reach queued admissions',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-machine-capacity-'));
  const previous=process.env;
  t.after(()=>{process.env=previous;rmSync(root,{recursive:true,force:true});});
  const home=join(root,'Crucible-Leases');
  checkMachineLeaseAccess(machineLeasePath({LOCALAPPDATA:root}),true);
  const configure=(localHeavy:number,agentTurns:number)=>
    writeFileSync(join(home,'machine-limits.json'),JSON.stringify({machineLimits:{localHeavy,agentTurns}}));
  configure(2,1);
  const installation=(name:string)=>{
    const config=join(root,name+'.json');
    writeFileSync(config,JSON.stringify({machineLimits:{localHeavy:9,agentTurns:9}}));
    process.env={...previous,LOCALAPPDATA:root,CRUCIBLE_CONFIG:config};
    delete process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY;
    return new MachineLeases(undefined,String);
  };
  const first=installation('first'),second=installation('second');
  const local=(table:MachineLeases)=>table.acquire({kind:'build',work:'local',waitMs:0});
  const agent=(table:MachineLeases)=>table.acquire({kind:'agent',work:'agent',waitMs:0});
  const a=await agent(first);
  const l1=await local(first),l2=await local(second);
  await assert.rejects(agent(second),/Queued: machine limit \(agent turns 1\/1\)/);
  await assert.rejects(local(second),/Queued: machine limit \(local checks 2\/2\)/);
  configure(1,2);
  assert.equal(first.list().held.length,3,'editing the limits leaves held work intact');
  const a2=await agent(second);
  first.release(l1.id,l1);
  await assert.rejects(local(first),/local checks 1\/1/);

  const controller=new AbortController();
  const queued=Promise.withResolvers<string>();
  const pending=second.acquire({kind:'build',work:'local',signal:controller.signal,onWait:({reason})=>queued.resolve(reason)});
  void pending.catch(queued.reject);
  try{
    assert.equal(await queued.promise,'Queued: machine limit (local checks 1/1)');
    configure(2,2);
    const l3=await pending;
    assert.deepEqual(first.list().held.map(row=>row.id),[a.id,l2.id,a2.id,l3.id]);
  }finally{controller.abort();await pending.catch(()=>{});}
});

test('default machine limits use independent logical-core floors',()=>{
  assert.deepEqual([1,5,8].map(defaultMachineLimits),[
    {localHeavy:1,agentTurns:2},{localHeavy:2,agentTurns:5},{localHeavy:4,agentTurns:8},
  ]);
});

test('exclusive local leases drain local work and allow managed agent turns',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-local-exclusive-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const table=new MachineLeases(join(directory,'shared','machine-leases.sqlite'),String,1);
  const exclusive=()=>table.acquire({kind:'build',exclusive:true,waitMs:0});
  const local=await table.acquire({kind:'build',waitMs:0});
  await assert.rejects(exclusive(),/build lease held/);
  table.release(local.id,local);
  const first=await exclusive();
  await assert.rejects(exclusive(),/exclusive build lease held/);
  await assert.rejects(table.acquire({kind:'build',work:'local',waitMs:0}),/exclusive build lease held/);
  const agent=await table.acquire({kind:'agent',work:'agent',waitMs:0});
  table.release(first.id,first);
  table.release(agent.id,agent);
  const second=await exclusive();
  assert.deepEqual(table.list().held.map(row=>row.id),[second.id]);
});

test('machine settings fall back per class and identify the invalid field and file',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-machine-policy-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const directory=join(root,'shared'),file=join(directory,'machine-limits.json');
  checkMachineLeaseAccess(machineLeasePath({CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:directory}),true);
  const table=new MachineLeases(undefined,String,undefined,{CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:directory});
  const expected=table.status().usage.localHeavy.limit;
  writeFileSync(file,JSON.stringify({machineLimits:{agentTurns:1}}));
  assert.deepEqual(table.status().usage,{localHeavy:{used:0,limit:expected},agentTurns:{used:0,limit:1}});
  writeFileSync(file,JSON.stringify({machineLimits:{agentTurns:0}}));
  const invalid=(error:unknown)=>error instanceof Error&&error.message.includes(file)&&error.message.includes('machineLimits.agentTurns');
  await assert.rejects(table.acquire({kind:'agent',work:'agent',waitMs:0}),invalid);
  assert.throws(()=>table.status(),invalid);
});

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

test('a process-bound lease becomes stale one maximum age after its last renewal',async t=>{
  const table=new MachineLeases(join(mkdtempSync(join(tmpdir(),'hf-lease-stale-')),'shared','leases.sqlite'));
  const now=Date.now(),minute=60_000;
  t.mock.timers.enable({apis:['Date'],now});
  const lease=await table.acquire({kind:'browser',processBound:true,waitMs:0});
  try{
    t.mock.timers.setTime(now+25*minute);
    assert.ok(table.renew(lease.id,lease));
    t.mock.timers.setTime(now+30*minute);
    assert.equal(table.list().held[0]?.staleSince,undefined);
    t.mock.timers.setTime(now+55*minute);
    assert.equal(table.list().held[0]?.staleSince,new Date(now+55*minute).toISOString());
    assert.ok(table.renew(lease.id,lease),'the holder can resume before an override');
    assert.equal(table.list().held[0]?.staleSince,undefined);
  }finally{table.release(lease.id,lease);}
});

test('a plain suite explains which stale holder blocks it and times out',async t=>{
  const previous=process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY!;
  process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY=join(mkdtempSync(join(tmpdir(),'hf-lease-stale-suite-')),'shared');
  t.after(()=>{process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY=previous;});
  const table=new MachineLeases(),now=Date.now(),maximumAge=4*60*60_000;
  t.mock.timers.enable({apis:['Date'],now:now-maximumAge});
  const holder=await table.acquire({kind:'suite',exclusive:true,processBound:true,waitMs:0});
  t.mock.timers.setTime(now);
  const messages:string[]=[];
  t.mock.method(console,'error',(message:string)=>{
    messages.push(message);
    t.mock.timers.setTime(now+maximumAge);
  });
  const waiting=withTestLease('suite',async()=>assert.fail('The waiting suite must time out'));
  void waiting.catch(()=>{});
  const guard=new AbortController();
  try{
    assert.ok(messages.some(message=>message.includes(`Waiting for a machine lease (suite) since ${new Date(now).toISOString()}`)&&
      message.includes(holder.id)&&message.includes('stale')));
    const deadline=delay(3000,undefined,{signal:guard.signal}).then(()=>assert.fail('The suite exceeded its wait limit'));
    await assert.rejects(Promise.race([waiting,deadline]),/Timed out waiting for a machine lease.*stale/);
    assert.equal(table.list().held[0]?.id,holder.id);
    assert.deepEqual(table.list().waiting,[]);
  }finally{
    guard.abort();
    table.release(holder.id,holder);
    await waiting.catch(()=>{});
  }
});

function advanceLeaseClock(t:TestContext,table:MachineLeases,id:string,hours:number) {
  const future=Date.now()+hours*60*60_000;
  t.mock.timers.enable({apis:['Date'],now:future});
  using db=new DatabaseSync(table.path);
  // Keep the heartbeat current for older managed leases that have one.
  db.prepare('UPDATE leases SET renewBy=? WHERE id=? AND renewBy IS NOT NULL').run(future+60_000,id);
}

test('a standalone suite with a current heartbeat still excludes other work after four hours',async t=>{
  const previous=process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY!;
  process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY=join(mkdtempSync(join(tmpdir(),'hf-lease-long-suite-')),'shared');
  t.after(()=>{process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY=previous;});
  const table=new MachineLeases();
  await withTestLease('suite',async()=>{
    const suite=table.list().held.find(lease=>lease.pid===process.pid&&lease.kind==='suite');
    assert.ok(suite?.exclusive);
    advanceLeaseClock(t,table,suite.id,5);
    assert.equal(table.list().held[0]?.id,suite.id);
  });
  assert.deepEqual(table.list().held,[]);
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

test('an existing private lease store uses the native ACL reader',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const table=new MachineLeases(join(watchState(t),'shared','leases.sqlite'),String,1);
  const lease=await table.acquire({kind:'build',waitMs:0});
  const run=childProcess.execFileSync;
  let timedOut=false;
  const seam=t.mock.method(childProcess,'execFileSync',(command:string,args:string[],options:ExecFileSyncOptionsWithStringEncoding)=>{
    assert.notEqual(options.env?.CRUCIBLE_LEASE_ACCESS_PATH,table.path,'The existing store should not invoke PowerShell');
    if(args[0]==='lease-acl'&&timedOut)throw Object.assign(Error('Timed out'),{code:'ETIMEDOUT'});
    return run(command,args,options);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(table.list().held[0]?.id,lease.id);
    assert.ok(table.release(lease.id,lease));
    timedOut=true;
    assert.throws(()=>table.list(),/native ACL reader timed out after 15 seconds/);
  } finally {seam.mock.restore();syncBuiltinESMExports();}
});

test('an Administrators-owned lease table requires an elevated Windows caller',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const table=new MachineLeases(join(watchState(t),'shared','leases.sqlite'),String,1);
  const lease=await table.acquire({kind:'build',waitMs:0});
  const run=childProcess.execFileSync;
  let elevated=true,owner=administrators;
  const seam=t.mock.method(childProcess,'execFileSync',(command:string,args:string[],options:ExecFileSyncOptionsWithStringEncoding)=>{
    if(args[0]==='lease-acl')throw Error('Use the PowerShell reference');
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
  const agent=await first.acquire({kind:'agent',work:'agent',pid:30,waitMs:0});
  assert.equal(first.release(agent.id,agent),true);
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
  const job = await table.acquire({kind:'build',work:'local',pid:1,processBound:true,waitMs:0});
  const browser = await table.acquire({kind:'browser',pid:2,waitMs:0});
  await assert.rejects(table.acquire({kind:'scenario',pid:3,waitMs:0}), /Timed out/);
  const abort = new AbortController();
  const suite = table.acquire({kind:'suite',exclusive:true,pid:3,waitMs:15_000,signal:abort.signal});
  assert.equal(table.list().waiting[0]?.kind,'suite');
  assert.equal(table.release(browser.id,browser),true);
  const agent=await table.acquire({kind:'agent',work:'agent',pid:4,processBound:true,waitMs:0});
  assert.equal(table.release(agent.id,agent),true);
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

test('urgent requests run before a normal exclusive drain and keep FIFO order',async()=>{
  const table=new MachineLeases(join(mkdtempSync(join(tmpdir(),'hf-lease-priority-')),'shared','leases.sqlite'),String,1);
  const running=await table.acquire({kind:'suite',exclusive:true,pid:10,waitMs:0});
  const controller=new AbortController();
  const normal=table.acquire({kind:'suite',exclusive:true,pid:20,signal:controller.signal});
  const first=table.acquire({kind:'browser',priority:'urgent',pid:30,signal:controller.signal});
  const second=table.acquire({kind:'build',priority:'urgent',pid:40,signal:controller.signal});
  const pending=[normal,first,second];
  for(const request of pending)void request.catch(()=>{});
  try{
    assert.deepEqual(table.list().waiting.map(({kind,priority})=>[kind,priority]),
      [['browser','urgent'],['build','urgent'],['suite','normal']]);
    assert.ok(table.release(running.id,running));
    const competing=[...pending];
    for(const pid of [30,40,20]){
      const {granted,request}=await Promise.race(competing.map(async request=>({granted:await request,request})));
      assert.equal(granted.pid,pid);
      assert.ok(table.release(granted.id,granted));
      competing.splice(competing.indexOf(request),1);
    }
  }finally{
    controller.abort();
    table.release(running.id,running);
    for(const result of await Promise.allSettled(pending))if(result.status==='fulfilled')table.release(result.value.id,result.value);
  }
});

test('the CLI acquires for the caller, lists across states, and releases on command failure', async () => {
  const directory = mkdtempSync(join(tmpdir(),'hf-lease-cli-'));
  const env = {...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared')};
  const got = JSON.parse((await cli(env,'acquire','--kind','suite','--exclusive','--urgent','--json','--state',join(directory,'first'))).stdout);
  assert.equal(got.kind,'suite');
  assert.equal(got.pid,process.pid);
  assert.equal(got.priority,'urgent');
  const listed = JSON.parse((await cli(env,'list','--json','--state',join(directory,'second'))).stdout);
  assert.deepEqual(listed.held,[got]);
  await assert.rejects(cli(env,'run','--kind','build','--max-wait','0','--',process.execPath,'-e','process.exit(0)'),
    error=> (error as {code:number;stderr:string}).code===1 && /Timed out/.test((error as {stderr:string}).stderr));
  assert.deepEqual(JSON.parse((await cli(env,'release',got.id,'--json')).stdout),{id:got.id,released:true});
  await assert.rejects(cli(env,'run','--kind','build','--urgent','--',process.execPath,'--input-type=module','-e',`
    import {DatabaseSync} from 'node:sqlite';
    using db=new DatabaseSync(${JSON.stringify(machineLeasePath(env))},{readOnly:true});
    console.log(db.prepare('SELECT priority FROM leases WHERE id=?').get(process.env.CRUCIBLE_LEASE_ID).priority);
    process.exitCode=7;`),
    error=> (error as {code:number;stdout:string}).code===7 && /urgent/.test((error as {stdout:string}).stdout));
  await assert.rejects(cli(env,'run','--kind','agent','--',join(directory,'missing.exe')),/ENOENT/);
  assert.deepEqual(JSON.parse((await cli(env,'list','--json')).stdout),{held:[],waiting:[],expired:[]});
  assert.equal(existsSync(join(directory,'first')),false);
  assert.equal(existsSync(join(directory,'second')),false);
});

test('the account owner can override a stale process-bound lease by ID',async()=>{
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(mkdtempSync(join(tmpdir(),'hf-lease-override-')),'shared')};
  const table=new MachineLeases(machineLeasePath(env));
  const holder=await table.acquire({kind:'build',processBound:true,waitMs:0,jobId:`${crypto.randomUUID()}-check-1`});
  try{
    await assert.rejects(cli(env,'release',holder.id,'--stale','--json'),error=>{
      assert.deepEqual(JSON.parse((error as {stdout:string}).stdout),{id:holder.id,released:false});
      return true;
    });
    const staleSince=Date.now()-1_000;
    // A row from a previous release can have no renewal deadline.
    using db=new DatabaseSync(table.path);
    db.prepare('UPDATE leases SET acquiredAt=?,maxExpiresAt=NULL,renewBy=NULL WHERE id=?')
      .run(new Date(staleSince-2*60*60_000).toISOString(),holder.id);
    const listed=JSON.parse((await cli(env,'list','--json')).stdout);
    assert.equal(listed.held[0]?.staleSince,new Date(staleSince).toISOString());
    assert.match((await cli(env,'list')).stdout,new RegExp(`Stale.*PID ${holder.pid}.*${holder.id}`));
    assert.deepEqual(JSON.parse((await cli(env,'release',holder.id,'--stale','--json')).stdout),{id:holder.id,released:true});
    assert.equal(readLiveProcessIdentity(holder.pid),holder.identity);
    const next=await table.acquire({kind:'suite',exclusive:true,waitMs:0});
    table.release(next.id,next);
    assert.equal(table.renew(holder.id,holder),false);
  }finally{table.release(holder.id,holder);}
});

test('cmd /c call crucible.cmd binds a reservation to the invoking process',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-cmd-call-'));
  const env={...process.env,PATH:directory,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared')};
  const table=new MachineLeases(machineLeasePath(env));
  mkdirSync(join(directory,'shim with spaces'));
  for(const path of ['crucible.cmd','shim with spaces/crucible.cmd']){
    writeFileSync(join(directory,path),`@echo off\r\n"${process.execPath}" --no-warnings "${sourceCli}" %*\r\n`);
  }
  const args='lease acquire --kind suite --exclusive --json';
  for(const command of [`call crucible.cmd ${args}`,`CALL .\\crucible.cmd ${args}`,
    `call ".\\shim with spaces\\crucible.cmd" ${args}`,`"call ".\\shim with spaces\\crucible.cmd" ${args}"`]){
    const got=JSON.parse((await execute(process.env.ComSpec??'cmd.exe',['/d','/s','/c',command],
      {cwd:directory,env,windowsHide:true,windowsVerbatimArguments:true,timeout:15_000})).stdout);
    try{
      assert.equal(got.pid,process.pid,command);
      assert.equal(table.list().held[0]?.id,got.id);
    }finally{table.release(got.id,got);}
  }
});

test('PowerShell owns a reservation acquired and released through the crucible.cmd shim',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-shim-'));
  const shim=join(directory,'crucible.cmd'),script=join(directory,'caller.ps1');
  const receipt=join(directory,'receipt.json'),finish=join(directory,'finish');
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared'),
    LEASE_FIXTURE_SHIM:shim,LEASE_FIXTURE_RECEIPT:receipt,LEASE_FIXTURE_FINISH:finish};
  writeFileSync(shim,`@echo off\r\n"${process.execPath}" --no-warnings "${sourceCli}" %*\r\n`);
  writeFileSync(script,`
$ErrorActionPreference = 'Stop'
$lease = & $env:LEASE_FIXTURE_SHIM lease acquire --kind suite --exclusive --json
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
[IO.File]::WriteAllText($env:LEASE_FIXTURE_RECEIPT, $lease)
while (!(Test-Path -LiteralPath $env:LEASE_FIXTURE_FINISH)) { Start-Sleep -Milliseconds 20 }
& $env:LEASE_FIXTURE_SHIM lease release ($lease | ConvertFrom-Json).id --json
exit $LASTEXITCODE
`);
  const shell=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script],
    {env,windowsHide:true,stdio:['ignore','ignore','inherit']});
  const closed=once(shell,'close');
  try{
    await until(()=>existsSync(receipt)&&readFileSync(receipt,'utf8').endsWith('}'));
    const lease=JSON.parse(readFileSync(receipt,'utf8'));
    assert.equal(lease.pid,shell.pid);
    const table=new MachineLeases(machineLeasePath(env));
    assert.deepEqual(table.list().held,[lease]);
    await assert.rejects(cli(env,'run','--kind','suite','--exclusive','--max-wait','0','--',process.execPath,'-e',''),/exclusive suite lease held/);
    writeFileSync(finish,'');
    assert.deepEqual(await closed,[0,null]);
    assert.deepEqual(table.list().held,[]);
  }finally{
    writeFileSync(finish,'');
    await closed;
  }
});

test('a batch build owns its reservation after its launcher exits',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-batch-'));
  const shim=join(directory,'crucible.cmd'),batch=join(directory,'build with spaces.cmd'),waiter=join(directory,'wait.mjs');
  const script=join(directory,'launcher.ps1'),pidFile=join(directory,'pid');
  const leave=join(directory,'leave'),finish=join(directory,'finish'),running=join(directory,'running');
  const log=join(directory,'batch.log'),errors=join(directory,'batch-errors.log');
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared'),LEASE_FIXTURE_SHIM:shim,
    LEASE_FIXTURE_BUILD:batch,LEASE_FIXTURE_PID:pidFile,LEASE_FIXTURE_LEAVE:leave,LEASE_FIXTURE_LOG:log,LEASE_FIXTURE_ERRORS:errors};
  writeFileSync(shim,`@echo off\r\n"${process.execPath}" --no-warnings "${sourceCli}" %*\r\n`);
  writeFileSync(waiter,`import {existsSync,writeFileSync} from 'node:fs';import {setTimeout as delay} from 'node:timers/promises';
    writeFileSync(${JSON.stringify(running)},'');
    const deadline=Date.now()+25_000;
    while(!existsSync(process.argv[2])&&Date.now()<deadline)await delay(20);`);
  writeFileSync(batch,[
    '@echo off',
    'call "%LEASE_FIXTURE_SHIM%" lease acquire --kind suite --exclusive --json',
    'if errorlevel 1 exit /b 1',
    `"${process.execPath}" "${waiter}" "${finish}"`,
  ].join('\r\n')+'\r\n');
  writeFileSync(script,`
$ErrorActionPreference = 'Stop'
$batchArguments = '/d /s /c ""' + $env:LEASE_FIXTURE_BUILD + '" crucible.cmd"'
$batch = Start-Process -FilePath $env:ComSpec -ArgumentList $batchArguments -WindowStyle Hidden -PassThru -RedirectStandardOutput $env:LEASE_FIXTURE_LOG -RedirectStandardError $env:LEASE_FIXTURE_ERRORS
[IO.File]::WriteAllText($env:LEASE_FIXTURE_PID, [string]$batch.Id)
$deadline = [DateTime]::UtcNow.AddSeconds(25)
while (!(Test-Path -LiteralPath $env:LEASE_FIXTURE_LEAVE) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 20 }
`);
  const launcher=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script],
    {env,windowsHide:true,stdio:['ignore','ignore','inherit']});
  const closed=once(launcher,'close');
  const table=new MachineLeases(machineLeasePath(env));
  let batchPid:number|undefined,batchIdentity:string|undefined;
  try{
    await until(()=>existsSync(pidFile)&&/^\d+$/.test(readFileSync(pidFile,'utf8')));
    batchPid=Number(readFileSync(pidFile,'utf8'));
    batchIdentity=readLiveProcessIdentity(batchPid);
    assert.ok(batchIdentity);
    await until(()=>existsSync(running),12_000);
    const [lease]=table.list().held;
    assert.ok(lease);
    writeFileSync(leave,'');
    assert.deepEqual(await closed,[0,null]);
    assert.equal(readLiveProcessIdentity(batchPid),batchIdentity,'the build is still running');
    assert.deepEqual(table.list().held,[lease],'the reservation survives the launcher');
    assert.equal(lease.pid,batchPid);
    await assert.rejects(cli(env,'run','--kind','suite','--exclusive','--max-wait','0','--',process.execPath,'-e',''),/exclusive suite lease held/);
  }finally{
    writeFileSync(leave,'');
    writeFileSync(finish,'');
    await closed;
    if(batchPid&&batchIdentity){
      const pid=batchPid;
      await until(()=>readLiveProcessIdentity(pid)!==batchIdentity);
    }
    if(existsSync(errors)&&readFileSync(errors,'utf8').trim())t.diagnostic(readFileSync(errors,'utf8'));
  }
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

test('a contained check waits at the process boundary and blocks a suite past two hours with a current heartbeat', async t => {
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-check-'));
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared')};
  const table=new MachineLeases(machineLeasePath(env));
  const lease=await table.acquire({kind:'suite',exclusive:true,waitMs:0});
  const id=crypto.randomUUID(),manifest=join(directory,'invocation.json'),marker=join(directory,'ran'),finish=join(directory,'finish');
  writeFileSync(manifest,JSON.stringify({id,directory,cwd:directory,checkName:'fixture',executable:process.execPath,timeoutMs:0,
    args:['-e',`const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(marker)},'started');
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(finish)}))clearInterval(timer);},20);`]}));
  const worker=spawn(process.execPath,['src/invocation-worker.ts',manifest],{env,windowsHide:true,stdio:'ignore'});
  const closed=once(worker,'close');
  try {
    await until(()=>table.list().waiting.some(row=>row.pid===worker.pid&&row.work==='local'));
    assert.equal(existsSync(marker),false);
    table.release(lease.id,lease);
    await until(()=>existsSync(marker));
    const running=table.list().held.find(row=>row.pid===worker.pid&&row.work==='local');
    assert.ok(running);
    advanceLeaseClock(t,table,running.id,3);
    await assert.rejects(table.acquire({kind:'suite',exclusive:true,waitMs:0}),/build lease held/);
    writeFileSync(finish,'');
    assert.deepEqual(await closed,[0,null]);
    assert.deepEqual(table.list(),{held:[],waiting:[],expired:[]});
  }finally{
    if(worker.exitCode===null&&worker.signalCode===null){if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);else worker.kill();}
    await closed;
    table.release(lease.id,lease);
  }
});

test('a leased agent cannot enqueue a nested exclusive acquire or run',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-agent-'));
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared')};
  const table=new MachineLeases(machineLeasePath(env));
  const id=crypto.randomUUID(),manifest=join(directory,'invocation.json'),results=join(directory,'results.json'),finish=join(directory,'finish');
  writeFileSync(manifest,JSON.stringify({id,directory,cwd:directory,agent:{role:'developer',name:'Fixture',task:'Lease test'},
    executable:process.execPath,timeoutMs:0,args:['-e',`
      const {spawnSync}=require('node:child_process'),fs=require('node:fs');
      const results=['acquire','run'].map(command=>{
        const args=[${JSON.stringify(sourceCli)},'lease',command,'--kind','suite','--exclusive','--max-wait','2'];
        if(command==='run')args.push('--',process.execPath,'-e','');
        const {status,stderr}=spawnSync(process.execPath,args,{encoding:'utf8',windowsHide:true,timeout:10_000});
        return {status,stderr};
      });
      fs.writeFileSync(${JSON.stringify(results)},JSON.stringify(results));
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(finish)}))clearInterval(timer);},20);`]}));
  const worker=spawn(process.execPath,['src/invocation-worker.ts',manifest],{env,windowsHide:true,stdio:'ignore'});
  const closed=once(worker,'close');
  try{
    await until(()=>existsSync(results)&&readFileSync(results,'utf8').endsWith(']'),15_000);
    const attempts=JSON.parse(readFileSync(results,'utf8')) as {status:number;stderr:string}[];
    assert.equal(table.list().held.find(row=>row.work==='agent')?.pid,worker.pid);
    for(const result of attempts){
      assert.equal(result.status,1);
      assert.match(result.stderr,/exclusive machine lease.*inside.*lease/i);
      assert.doesNotMatch(result.stderr,/Waiting for a machine lease|Timed out/);
    }
    assert.deepEqual(table.list().waiting,[]);
    assert.equal(leaseAdmissionBlocker(table.load(),'local'),undefined);
  }finally{
    writeFileSync(finish,'');
    if(worker.exitCode===null&&worker.signalCode===null&&!existsSync(results)){
      if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);else worker.kill();
    }
    await closed;
    const stderr=join(directory,'stderr.log');
    if(existsSync(stderr)&&readFileSync(stderr,'utf8').trim())t.diagnostic(readFileSync(stderr,'utf8'));
  }
});

test('a managed read-only ticket turn waits for an agent slot',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-ticket-turn-'));
  const shared=join(directory,'shared'),manifest=join(directory,'invocation.json'),marker=join(directory,'ran');
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:shared};
  checkMachineLeaseAccess(machineLeasePath(env),true);
  writeFileSync(join(shared,'machine-limits.json'),JSON.stringify({machineLimits:{agentTurns:1}}));
  const table=MachineLeases.forEnvironment(env);
  const held=await table.acquire({kind:'agent',work:'agent',waitMs:0});
  const id=crypto.randomUUID();
  writeFileSync(manifest,JSON.stringify({id,directory,cwd:directory,agent:{role:'developer',name:'Fixture'},
    readOnlyTicketCheck:true,ticketCheckTokenLimit:100,executable:process.execPath,timeoutMs:0,
    args:['-e',`require('node:fs').writeFileSync(${JSON.stringify(marker)},'started')`]}));
  const child=spawn(process.execPath,['src/invocation-worker.ts',manifest],{env,windowsHide:true,stdio:'ignore'});
  const closed=once(child,'close');
  try{
    await until(()=>existsSync(marker)||table.list().waiting.some(row=>row.id===id));
    assert.equal(existsSync(marker),false);
    assert.equal(table.list().waiting.find(row=>row.id===id)?.waitReason,'Queued: machine limit (agent turns 1/1)');
    table.release(held.id,held);
    assert.deepEqual(await closed,[0,null]);
    assert.ok(existsSync(marker));
  }finally{
    if(child.exitCode===null&&child.signalCode===null){if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);else child.kill();}
    await closed;
    table.release(held.id,held);
  }
});

test('a 1.4.0 agent lease refuses nested exclusive acquire and run before queuing',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-legacy-agent-'));
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared')};
  const requester=`
    const {spawnSync}=require('node:child_process');
    const attempts=['acquire','run'].map(command=>{
      const args=[${JSON.stringify(sourceCli)},'lease',command,'--kind','suite','--exclusive','--max-wait','1'];
      if(command==='run')args.push('--',process.execPath,'-e','');
      const {status,stderr}=spawnSync(process.execPath,args,{encoding:'utf8',windowsHide:true,timeout:8000});
      return {status,stderr};
    });
    console.log(JSON.stringify(attempts));`;
  const {stdout}=await execute(process.execPath,['--no-warnings','--input-type=module','-e',`
    import assert from 'node:assert/strict';
    import {spawnSync} from 'node:child_process';
    import {DatabaseSync} from 'node:sqlite';
    import {MachineLeases} from ${JSON.stringify(new URL('../src/machine-leases.ts',import.meta.url).href)};
    const table=new MachineLeases(),lease=await table.acquire({kind:'agent',work:'agent',waitMs:0});
    try{
      using db=new DatabaseSync(table.path,{readOnly:true});
      assert.equal(db.prepare('SELECT processBound FROM leases WHERE id=?').get(lease.id).processBound,0);
      const request=spawnSync(process.execPath,['-e',${JSON.stringify(requester)}],{stdio:'inherit',windowsHide:true,timeout:17_000});
      process.exitCode=request.status??1;
      assert.deepEqual(table.list().waiting,[]);
    }finally{table.release(lease.id,lease);}
  `],{env,windowsHide:true,timeout:20_000});
  for(const {status,stderr} of JSON.parse(stdout) as {status:number;stderr:string}[]){
    assert.equal(status,1);
    assert.match(stderr,/exclusive machine lease.*inside.*lease/i);
    assert.doesNotMatch(stderr,/Waiting for a machine lease|Timed out/);
  }
});

test('unverified ancestry for a legacy worker lease refuses an exclusive request before queuing',async t=>{
  const table=new MachineLeases(join(mkdtempSync(join(tmpdir(),'hf-lease-unverified-')),'shared','leases.sqlite'));
  const agent=await table.acquire({kind:'agent',work:'agent',waitMs:0});
  const run=childProcess.execFileSync;
  const seam=t.mock.method(childProcess,'execFileSync',(command:string,args:string[],options:ExecFileSyncOptionsWithStringEncoding)=>{
    if(args[0]==='lease-ancestry')throw Error('Fixture ancestry probe unavailable');
    return run(command,args,options);
  });
  syncBuiltinESMExports();
  try{
    await assert.rejects(table.acquire({kind:'suite',exclusive:true,waitMs:1000}),
      /could not verify ancestry for the held legacy agent lease.*Retry after that lease ends/i);
    assert.deepEqual(table.list().waiting,[]);
  }finally{
    seam.mock.restore();
    syncBuiltinESMExports();
    table.release(agent.id,agent);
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
          env:{...process.env,HERDR_FACTORY_TEST_SUITE_LEASE:lease.id},stdio:'inherit',windowsHide:true});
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

test('a plain focused test waits for account local-heavy capacity',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-focused-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const fixture=join(directory,'plain.test.ts'),app=join(directory,'account');
  const env:NodeJS.ProcessEnv={...process.env,LOCALAPPDATA:app};
  delete env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY;
  mkdirSync(app);
  checkMachineLeaseAccess(machineLeasePath(env),true);
  writeFileSync(join(app,'Crucible-Leases','machine-limits.json'),JSON.stringify({machineLimits:{localHeavy:1,agentTurns:1}}));
  writeFileSync(fixture,`import {test} from 'node:test';test('focused payload',()=>{});`);
  const table=MachineLeases.forEnvironment(env);
  const held=await table.acquire({kind:'build',waitMs:0});
  const run=execute(process.execPath,['test/run-tests.ts',fixture],{env,windowsHide:true,timeout:20_000});
  let finished=false;
  void run.then(()=>{finished=true;},()=>{finished=true;});
  try{
    await until(()=>finished||table.list().waiting.length>0,15_000);
    assert.match(table.list().waiting[0]?.waitReason??'',/local checks 1\/1/);
  }finally{
    table.release(held.id,held);
    assert.match((await run).stdout,/focused payload/);
  }
});

for(const mode of ['focused test','fast suite','mixed suite','exclusive suite'] as const)test(`a managed check enforces lease compatibility for ${mode}`,async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-nested-check-')),shared=join(directory,'leases');
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const env={...process.env,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:shared,
    HERDR_FACTORY_TEST_FILES:'^test/full-suite\\.test\\.ts$'};
  const suite=mode!=='focused test',exclusive=mode==='exclusive suite';
  checkMachineLeaseAccess(machineLeasePath(env),true);
  writeFileSync(join(shared,'machine-limits.json'),JSON.stringify({machineLimits:{localHeavy:suite?2:1}}));
  const table=MachineLeases.forEnvironment(env);
  const id=crypto.randomUUID(),manifest=join(directory,'invocation.json'),fixture=join(directory,'payload.test.ts');
  writeFileSync(fixture,`import {test} from 'node:test';test('contained payload',()=>{});`);
  mkdirSync(join(directory,'test'));
  const browser=join(directory,'test','dashboard-browser-payload.test.ts');
  writeFileSync(browser,`import {test} from 'node:test';test('browser payload',()=>{});`);
  const args=mode==='fast suite'?['--fast']:suite?[fixture,browser]:[fixture];
  writeFileSync(manifest,JSON.stringify({id,directory,cwd:process.cwd(),checkName:'test',executable:process.execPath,timeoutMs:0,
    args:['test/run-tests.ts',...args],...(exclusive?{exclusiveCheck:exclusiveCheckKey(directory,'test')}:{})}));
  // Hold a second ordinary reservation so even an accidental concurrent suite start is observable.
  const other=suite?await table.acquire({kind:'build',waitMs:0}):undefined;
  const worker=spawn(process.execPath,['src/invocation-worker.ts',manifest],{env,windowsHide:true,stdio:'ignore'});
  const closed=once(worker,'close');
  try{
    await until(()=>worker.exitCode!==null||worker.signalCode!==null||table.list().waiting.length>0,30_000);
    if(exclusive){
      assert.equal(table.list().waiting.find(row=>row.id===id)?.exclusive,true);
      table.release(other!.id,other!);
    }
    if(!exclusive)assert.deepEqual(table.list().waiting,[],'the harness must not queue behind its own check');
    const [exit,signal]=await closed;
    const stdout=readFileSync(join(directory,'stdout.log'),'utf8');
    const stderr=readFileSync(join(directory,'stderr.log'),'utf8');
    if(suite&&!exclusive){
      assert.match(stderr,/This suite needs an exclusive machine lease/,stdout);
      assert.equal(exit,1);
      assert.doesNotMatch(stdout,/full-suite\.test\.ts|contained payload|browser payload/);
    }else{
      assert.equal(exit,0,stderr+'\n'+stdout+'\n'+readFileSync(join(directory,'result.json'),'utf8'));
      assert.match(stdout,/contained payload/);
    }
    assert.equal(signal,null);
    assert.deepEqual(table.list().held.map(row=>row.id),other&&!exclusive?[other.id]:[]);
  }finally{
    if(worker.exitCode===null&&worker.signalCode===null){if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);else worker.kill();}
    await closed;
    if(other)table.release(other.id,other);
  }
});

test('plain fast suites with leases enabled serialize and preserve their reports',async t=>{
  const directory=mkdtempSync(join(homedir(),'AppData','Local','Temp','hf-m-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const env:NodeJS.ProcessEnv={...process.env,TEMP:directory,TMP:directory,TMPDIR:directory,GITHUB_ACTIONS:'false',
    LOCALAPPDATA:join(directory,'account'),ProgramData:join(directory,'ProgramData')};
  delete env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY;
  const fixture=join(directory,'test'),driver=join(directory,'suite.mjs');
  mkdirSync(fixture);
  for(const name of ['first','second'])writeFileSync(join(fixture,`${name}.test.ts`),'');
  writeFileSync(join(fixture,'run-tests.ts'),`
    import {existsSync,writeFileSync} from 'node:fs';import {setTimeout as delay} from 'node:timers/promises';
    const gate=process.env.FIXTURE_GATE;
    writeFileSync(gate+'.ready','');
    const deadline=Date.now()+15_000;
    while(!existsSync(gate+'.release')){
      if(Date.now()>deadline)throw Error('Report fixture was not released');
      await delay(20);
    }
    console.log('ok 1 - '+process.argv.at(-1));
  `);
  writeFileSync(driver,`
    import {withTestLease} from ${JSON.stringify(new URL('./test-lease.ts',import.meta.url).href)};
    import {runFullSuite} from ${JSON.stringify(new URL('./full-suite.ts',import.meta.url).href)};
    process.exitCode=await withTestLease('suite',suiteLease=>runFullSuite(process.cwd(),{fast:true,suiteLease}));
  `);
  const reports=join(directory,'herdr-factory-tests','reports'),latest=join(reports,'fast-suite-latest.json');
  const latestDirectory=()=>existsSync(latest)?(JSON.parse(readFileSync(latest,'utf8')) as {directory:string}).directory:undefined;
  const start=(file:string)=>{
    const gate=join(directory,file);
    const run=execute(process.execPath,[driver],{cwd:directory,
      env:{...env,HERDR_FACTORY_TEST_FILES:`^test/${file}\\.test\\.ts$`,FIXTURE_GATE:gate},windowsHide:true,timeout:30_000});
    let stderr='';
    run.child.stderr!.on('data',data=>{stderr+=data;});
    void run.catch(()=>{});
    return {run,ready:()=>existsSync(gate+'.ready'),waiting:()=>/Waiting for a machine lease \(suite\)/.test(stderr),
      release:()=>writeFileSync(gate+'.release','')};
  };
  const first=start('first');
  let second:ReturnType<typeof start>|undefined;
  try{
    await until(first.ready);
    assert.equal(latestDirectory(),undefined,'a running suite has not published a report');
    second=start('second');
    await until(()=>second!.waiting()||second!.ready());
    const serialized=second.waiting()&&!second.ready();
    first.release();
    assert.match((await first.run).stdout,/ok\s+test\/first\.test\.ts/);
    const firstReport=latestDirectory();
    await until(second.ready);
    const whileSecondRuns=latestDirectory();
    second.release();
    assert.match((await second.run).stdout,/ok\s+test\/second\.test\.ts/);
    const secondReport=latestDirectory();
    await t.test('both plain suites share one lease table outside the Factory store',()=>{
      assert.ok(serialized,'the second suite waits for the first suite lease');
      assert.equal(existsSync(machineLeasePath(env)),true);
    });
    await t.test('the latest pointer changes only when each suite has finished its report',()=>{
      assert.ok(firstReport);
      assert.equal(whileSecondRuns,firstReport);
      assert.ok(secondReport);
      assert.notEqual(firstReport,secondReport);
      assert.deepEqual(readdirSync(join(reports,firstReport)).filter(file=>file.startsWith('test_')),['test_first.test.ts.log']);
      assert.deepEqual(readdirSync(join(reports,secondReport)).filter(file=>file.startsWith('test_')),['test_second.test.ts.log']);
    });
  }finally{
    first.release();
    second?.release();
    await Promise.allSettled([first.run,second?.run]);
  }
});

test('a suite file has its full timeout after a contended inheritance check',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-lease-inheritance-')),fixtureDir=join(directory,'test');
  mkdirSync(fixtureDir);
  writeFileSync(join(fixtureDir,'dashboard-browser-fixture.test.ts'),`import {test} from 'node:test';test('admitted',()=>{});`);
  writeFileSync(join(fixtureDir,'run-tests.ts'),`
    import {writeFileSync} from 'node:fs';
    const report=console.error;
    console.error=(message,...args)=>{
      if(String(message).includes('machine lease table is busy'))writeFileSync('contended','');
      report(message,...args);
    };
    await import(${JSON.stringify(new URL('./run-tests.ts',import.meta.url).href)});`);
  const driver=join(directory,'suite.mjs'),fileBudget=3_000;
  writeFileSync(driver,`
    import {existsSync} from 'node:fs';import {DatabaseSync} from 'node:sqlite';
    import {setTimeout as delay} from 'node:timers/promises';
    import {machineLeasePath} from ${JSON.stringify(new URL('../src/machine-leases.ts',import.meta.url).href)};
    import {withTestLease} from ${JSON.stringify(new URL('./test-lease.ts',import.meta.url).href)};
    import {runFullSuite} from ${JSON.stringify(new URL('./full-suite.ts',import.meta.url).href)};
    process.exitCode=await withTestLease('suite',async suiteLease=>{
      const db=new DatabaseSync(machineLeasePath());
      db.exec('BEGIN EXCLUSIVE');
      const suite=runFullSuite(process.cwd(),{fast:true,suiteLease});
      try{
        const deadline=Date.now()+10_000;
        while(!existsSync('contended')&&Date.now()<deadline)await delay(20);
        if(!existsSync('contended'))throw Error('The child never reported SQLite contention');
        await delay(${fileBudget+150});
      }finally{db.exec('ROLLBACK');db.close();}
      return await suite;
    });`);
  const env={...process.env,TEMP:directory,TMP:directory,TMPDIR:directory,
    CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(directory,'shared'),HERDR_FACTORY_TEST_FILE_TIMEOUT_MS:String(fileBudget)};
  const {stdout}=await execute(process.execPath,[driver],{cwd:directory,env,windowsHide:true,timeout:25_000})
    .catch(error=>reportHarnessFailure(t,error));
  assert.match(stdout,/ok\s+test\/dashboard-browser-fixture\.test\.ts/);
});
