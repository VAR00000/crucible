import './require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from './fixture-prerequisites.ts';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { processIdentity } from '../src/platform/process-identity.ts';
import { inspectWorkerJob, longVerificationSlots, stopOwnedProcess } from '../src/platform/windows-job.ts';
import { GitDelivery } from '../src/project/git.ts';
import { HerdrAdapter, type Handle } from '../src/agents/herdr.ts';
import { buildScopedVerificationJob } from './verification-slot-fixture.ts';
import { copyWindowsJobImports } from './windows-job-fixture.ts';

test('long verification slots scale with logical processors unless explicitly configured', () => {
  assert.equal(longVerificationSlots({}, 4), 1);
  assert.equal(longVerificationSlots({}, 8), 1);
  assert.equal(longVerificationSlots({}, 16), 2);
  assert.equal(longVerificationSlots({}, 31), 3);
  assert.equal(longVerificationSlots({}, 512), 16);
  assert.equal(longVerificationSlots({ HERDR_FACTORY_VERIFICATION_SLOTS: '1' }, 64), 1);
  assert.equal(longVerificationSlots({ HERDR_FACTORY_VERIFICATION_SLOTS: '5' }, 4), 5);
  for (const invalid of ['0', '17', '2.5', 'two', ''])
    assert.throws(() => longVerificationSlots({ HERDR_FACTORY_VERIFICATION_SLOTS: invalid }, 16), /HERDR_FACTORY_VERIFICATION_SLOTS/);
});

test('the verification slot spans worktrees and survives a queued cancellation or owner exit', {
  skip: herdrCoreSkip,
  timeout: 75_000,
}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-verification-slot-'));
  const module = new URL('../src/platform/windows-job.ts', import.meta.url).href;
  const fixtureModule = join(root,'src','platform','windows-job.ts');
  mkdirSync(join(root,'src','platform'),{recursive:true});
  writeFileSync(fixtureModule,readFileSync(new URL(module)));
  copyWindowsJobImports(join(root,'src','platform'));
  // The Runner may already own the production slot. Exercise the same Job
  // Object and mutex implementation under names owned only by this fixture.
  buildScopedVerificationJob(fileURLToPath(new URL('../scripts/windows-job.cs',import.meta.url)),root,randomUUID());
  const invocationWorker = new URL('../src/invocation-worker.ts', import.meta.url).href;
  const script = join(root, 'worker.mjs');
  writeFileSync(script, `
    import {spawnSync} from 'node:child_process';
    import {randomUUID} from 'node:crypto';
    import {writeFileSync} from 'node:fs';
    import {registerHooks} from 'node:module';
    import {join} from 'node:path';
    const productionModule=${JSON.stringify(module)};
    const fixtureModule=${JSON.stringify(pathToFileURL(fixtureModule).href)};
    registerHooks({resolve(specifier,context,nextResolve){
      const resolved=nextResolve(specifier,context);
      return resolved.url===productionModule?nextResolve(fixtureModule,context):resolved;
    }});
    const {acquireVerificationSlot,attachWorkerJob,readProcessIdentity,watchCheckOwner}=await import(productionModule);
    const [mode,checkOwner,artifactDirectory]=process.argv.slice(2);
    if (mode==='short'||mode==='short-timeout'||mode==='checking'||mode==='stale'||mode==='stale-running'||mode==='eligible') {
      const cwd=process.cwd(),directory=artifactDirectory??cwd,manifest=join(directory,'invocation.json');
      const id=randomUUID();
      writeFileSync(join(directory,'containment-required.json'),JSON.stringify({id,version:1}));
      const command=mode==='stale-running'||mode==='short-timeout'
        ? 'const {spawn}=require("node:child_process"); const child=spawn(process.execPath,["-e","setInterval(()=>{},1000)"]); require("node:fs").writeFileSync('+JSON.stringify(join(directory,'descendant'))+',String(child.pid));setInterval(()=>{},1000);'
        : 'console.log("required command passed")';
      writeFileSync(manifest,JSON.stringify({id,cwd,directory,executable:process.execPath,
        args:['-e',command],timeoutMs:mode==='stale-running'?30_000:mode==='short-timeout'?5_000:2_000,verificationSlot:true,
        ...(mode.startsWith('short')?{verificationClass:'short'}:{}),
        ...(checkOwner?{checkAdmission:JSON.parse(checkOwner)}:{})}));
      process.argv=[process.execPath,'invocation-worker',manifest];
      await import(${JSON.stringify(invocationWorker)});
    } else {
      if (mode.endsWith('hold')||mode.endsWith('bridge')) {
        const id=randomUUID(), identity=readProcessIdentity(process.pid);
        attachWorkerJob(id,process.pid,identity);
        writeFileSync('owner',id+'|'+process.pid+'|'+identity);
        if (checkOwner) await watchCheckOwner(id,process.pid,identity,checkOwner);
      }
      writeFileSync('waiting', 'yes');
      if (mode!=='focused') {
        try {
          const slot=await acquireVerificationSlot(checkOwner,mode.startsWith('short')?'short':undefined);
          writeFileSync(mode.endsWith('nested')?'nested-slot':'admitted',slot);
        } catch (error) {
          if (mode!=='nested'||!error.message.includes('cannot inherit a short slot')) throw error;
          writeFileSync('incompatible-slot',error.message);
        }
      }
      if (mode.endsWith('hold')) {
        const nested=spawnSync(process.execPath,[process.argv[1],mode==='short-hold'?'short-nested':'nested'],{cwd:process.cwd()});
        if (nested.status!==0) throw Error('Nested verification did not inherit the slot');
        if(mode==='short-hold'){
          const incompatible=spawnSync(process.execPath,[process.argv[1],'nested'],{cwd:process.cwd()});
          if(incompatible.status!==0) throw Error('Incompatible slot result was not observed');
        }
        writeFileSync('holding','yes');
        setInterval(()=>{},1000);
      }
      if (mode.endsWith('bridge')) setInterval(()=>{},1000);
    }
  `);
  // This scenario asserts exclusive long-slot admission.
  const singleSlot = { ...process.env, HERDR_FACTORY_VERIFICATION_SLOTS: '1' };
  const children: { child: ChildProcess; identity: string; closed: Promise<unknown[]> }[] = [];
  const stop = async (worker: typeof children[number]) => {
    if (processIdentity(worker.child.pid!) === worker.identity) stopOwnedProcess(worker.child.pid!, worker.identity);
    await worker.closed;
  };
  t.after(async () => {
    for (const worker of children) await stop(worker);
    rmSync(root,{recursive:true,force:true});
  });
  const launch = (name: string, mode: string, ...args: string[]) => {
    const cwd = join(root, name);
    mkdirSync(cwd);
    const child = spawn(process.execPath,[script,mode,...args],{cwd,env:singleSlot,windowsHide:true,stdio:'ignore'});
    const closed = once(child,'close'), identity = processIdentity(child.pid!);
    assert.ok(identity);
    const worker = {child,identity,closed};
    children.push(worker);
    return worker;
  };
  const start = (name: string, ...args: string[]) => launch(name,name,...args);
  const awaitFile = async (name: string, file: string) => {
    const path = join(root, name, file), deadline = Date.now() + 10_000;
    while (!existsSync(path) && Date.now() < deadline) await delay(20);
    assert.ok(existsSync(path), `Missing ${name}/${file}`);
    return readFileSync(path, 'utf8');
  };
  const adapter=new HerdrAdapter();
  async function observeObsolete(directory:string, loseStopAck=false) {
    const {id}=JSON.parse(readFileSync(join(directory,'invocation.json'),'utf8'));
    const handle:Handle={id,directory,address:'retained:'+id};
    const deadline=Date.now()+8000;
    const lost=Error('Lost stop acknowledgement'),stop=adapter.stop.bind(adapter);
    const interrupted=loseStopAck?t.mock.method(adapter,'stop',async (owned:Handle)=>{
      await stop(owned);
      throw lost;
    },{times:1}):undefined;
    let observed,observer=adapter;
    do {
      try{observed=await observer.observe(handle);}
      catch(error){
        assert.strictEqual(error,lost);
        assert.ok(interrupted);
        assert.equal(existsSync(join(directory,'result.json')),false);
        observer=new HerdrAdapter();
        continue;
      }
      if(observed.state!=='running')break;
      await delay(100);
    } while(Date.now()<deadline);
    if(interrupted)assert.equal(interrupted.mock.callCount(),1);
    assert.equal(observed?.failureCode,'OBSOLETE_CHECK_INPUT','Superseded check must settle independently of the slot holder');
    assert.ok(inspectWorkerJob(id)<=0);
    assert.equal((await observer.observe(handle)).failureCode,'OBSOLETE_CHECK_INPUT');
  }
  function boundCheck(name:string,cwd:string,directory:string,candidate:string,base:string,repo:string,target='main') {
    const binding={candidate,base,target:{repo,target}};
    const child=spawn(process.execPath,[script,name,JSON.stringify(binding),directory],{cwd,env:singleSlot,windowsHide:true,stdio:'ignore'});
    const closed=once(child,'close'),identity=processIdentity(child.pid!);
    assert.ok(identity);
    const owned={child,identity,closed};children.push(owned);
    return owned;
  }
  const first = start('hold');
  await awaitFile('hold', 'holding');
  assert.equal(await awaitFile('hold','admitted'),'acquired');
  assert.equal(await awaitFile('hold','nested-slot'),'inherited');
  const bridge = start('bridge', await awaitFile('hold','owner'));
  assert.equal(await awaitFile('bridge','admitted'),'inherited');
  const [bridgeJob] = (await awaitFile('bridge','owner')).split('|');
  const cancelled = start('cancelled');
  await awaitFile('cancelled','waiting');
  const second = start('second');
  await awaitFile('second','waiting');
  const checking = start('checking');
  await awaitFile('checking','verification-queued.json');
  const short = start('short');
  await awaitFile('short','verification-queued.json');
  assert.equal(JSON.parse(await awaitFile('short','result.json')).exitCode,0,
    'A short required command can finish while the long slot is held');
  assert.deepEqual(await short.closed,[0,null]);
  assert.equal(processIdentity(first.child.pid!),first.identity);
  assert.equal(existsSync(join(root,'checking','verification-started.json')),false);
  const shortHolder=start('short-hold');
  await awaitFile('short-hold','holding');
  assert.equal(await awaitFile('short-hold','nested-slot'),'inherited');
  assert.match(await awaitFile('short-hold','incompatible-slot'), /cannot inherit a short slot/);
  const shortBridge=start('short-bridge',await awaitFile('short-hold','owner'));
  assert.equal(await awaitFile('short-bridge','admitted'),'inherited');
  const shortTimeout=start('short-timeout');
  await awaitFile('short-timeout','verification-queued.json');
  assert.equal(existsSync(join(root,'short-timeout','verification-started.json')),false);
  await stop(shortHolder);
  const shortDescendant=Number(await awaitFile('short-timeout','descendant'));
  const shortDescendantIdentity=processIdentity(shortDescendant);
  assert.ok(shortDescendantIdentity);
  assert.notEqual(processIdentity(shortBridge.child.pid!),shortBridge.identity);
  const nextShort=launch('next-short','short');
  await awaitFile('next-short','verification-queued.json');
  const shortDirectory=join(root,'short-timeout');
  const shortId=JSON.parse(await awaitFile('short-timeout','invocation.json')).id;
  await awaitFile('short-timeout','deadline.json');
  await shortTimeout.closed;
  assert.equal((await adapter.observe({id:shortId,directory:shortDirectory,address:'retained:'+shortId})).failureCode,'INVOCATION_DEADLINE');
  assert.notEqual(processIdentity(shortDescendant),shortDescendantIdentity);
  assert.deepEqual(await nextShort.closed,[0,null]);
  assert.equal(processIdentity(first.child.pid!),first.identity);
  const git=new GitDelivery(),target=join(root,'target'),stalePath=join(root,'stale'),staleWork=join(root,'stale-work');
  mkdirSync(target);mkdirSync(stalePath);
  await git.command(target,'init','-b','main');
  await git.command(target,'-c','user.name=Fixture','-c','user.email=fixture@local.invalid','commit','--allow-empty','-m','base');
  const base=await git.command(target,'rev-parse','HEAD');
  await git.command(root,'clone','--quiet',target,staleWork);
  const {closed}=boundCheck('stale',staleWork,stalePath,base,base,target);
  await awaitFile('stale','verification-queued.json');
  await git.command(target,'-c','user.name=Fixture','-c','user.email=fixture@local.invalid','commit','--allow-empty','-m','target moved');
  await observeObsolete(stalePath);
  assert.equal(processIdentity(first.child.pid!),first.identity);
  const focused = start('focused');
  assert.deepEqual(await focused.closed,[0,null]);
  await delay(2_100);
  assert.equal(existsSync(join(root,'checking','verification-started.json')),false);
  assert.equal(existsSync(join(root,'checking','deadline.json')),false,'The command deadline starts after admission');
  assert.equal(existsSync(join(root,'second','admitted')),false);
  await stop(cancelled);
  await stop(first);
  assert.equal(await awaitFile('second','admitted'),'acquired');
  assert.notEqual(processIdentity(bridge.child.pid!),bridge.identity);
  assert.ok(inspectWorkerJob(bridgeJob!)<=0,'A replacement suite must wait for check processes launched through Core');
  assert.deepEqual(await second.closed,[0,null]);
  assert.deepEqual(await checking.closed,[0,null]);
  // The observer stops the superseded worker: Windows terminates it with exit code 1, Linux with SIGKILL.
  assert.deepEqual(await closed,process.platform==='win32'?[1,null]:[null,'SIGKILL']);
  assert.equal(JSON.parse(await awaitFile('stale','result.json')).failureCode,'OBSOLETE_CHECK_INPUT');
  assert.equal(existsSync(join(stalePath,'child.json')),false);
  const receipt=JSON.parse(await awaitFile('checking','result.json'));
  assert.equal(receipt.exitCode,0);
  assert.ok(receipt.verificationTiming.queueMs>=2_000);
  assert.ok(receipt.verificationTiming.runMs<2_000);
  assert.equal(existsSync(join(root,'cancelled','admitted')),false);
  const runningPath=join(root,'stale-running');
  mkdirSync(runningPath);
  await git.command(staleWork,'pull','--ff-only');
  const activeBase=await git.target({repo:target,target:'main'});
  await git.command(target,'branch','eligible-target',activeBase);
  await git.command(staleWork,'-c','user.name=Fixture','-c','user.email=fixture@local.invalid','commit','--allow-empty','-m','candidate');
  const runningCandidate=await git.candidate(staleWork);
  const running=boundCheck('stale-running',staleWork,runningPath,runningCandidate,activeBase,target);
  const descendant=Number(await awaitFile('stale-running','descendant')),descendantIdentity=processIdentity(descendant);
  assert.ok(descendantIdentity);
  await git.command(target,'fetch',staleWork,'HEAD');
  await git.command(target,'merge','--ff-only','FETCH_HEAD');
  const runningId=JSON.parse(readFileSync(join(runningPath,'invocation.json'),'utf8')).id;
  assert.equal((await adapter.observe({id:runningId,directory:runningPath,address:'retained:'+runningId})).state,'running');
  const outside=start('running-bridge',runningId+'|'+running.child.pid+'|'+running.identity);
  assert.equal(await awaitFile('running-bridge','admitted'),'inherited');
  const [outsideJob]=(await awaitFile('running-bridge','owner')).split('|');
  const eligiblePath=join(root,'eligible');mkdirSync(eligiblePath);
  const eligible=boundCheck('eligible',staleWork,eligiblePath,runningCandidate,activeBase,target,'eligible-target');
  await awaitFile('eligible','verification-queued.json');
  assert.equal(existsSync(join(eligiblePath,'verification-started.json')),false);
  await git.command(target,'-c','user.name=Fixture','-c','user.email=fixture@local.invalid','commit','--allow-empty','-m','new target during check');
  await observeObsolete(runningPath,true);
  assert.notEqual(processIdentity(descendant),descendantIdentity);
  assert.notEqual(processIdentity(running.child.pid!),running.identity);
  assert.deepEqual(await eligible.closed,[0,null]);
  assert.notEqual(processIdentity(outside.child.pid!),outside.identity);
  assert.ok(inspectWorkerJob(outsideJob!)<=0,'The next check must wait for bridged native processes to stop');
  assert.equal(JSON.parse(await awaitFile('eligible','result.json')).exitCode,0);
});

test('configured long verification slots admit that many independent holders and keep nesting in the holder slot', {
  skip: process.platform !== 'win32' && process.platform !== 'linux',
  timeout: 60_000,
}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-verification-slots-'));
  mkdirSync(join(root, 'src', 'platform'), {recursive: true});
  const fixtureModule = join(root, 'src', 'platform', 'windows-job.ts');
  writeFileSync(fixtureModule, readFileSync(new URL('../src/platform/windows-job.ts', import.meta.url)));
  copyWindowsJobImports(join(root, 'src', 'platform'));
  buildScopedVerificationJob(fileURLToPath(new URL('../scripts/windows-job.cs', import.meta.url)), root, randomUUID());
  const script = join(root, 'holder.mjs');
  writeFileSync(script, `
    import {spawnSync} from 'node:child_process';
    import {randomUUID} from 'node:crypto';
    import {writeFileSync} from 'node:fs';
    const {acquireVerificationSlot,attachWorkerJob,readProcessIdentity,watchCheckOwner}=await import(${JSON.stringify(pathToFileURL(fixtureModule).href)});
    const [mode,owner]=process.argv.slice(2);
    if(mode==='bridge'){
      const id=randomUUID(),identity=readProcessIdentity(process.pid);
      attachWorkerJob(id,process.pid,identity);
      await watchCheckOwner(id,process.pid,identity,owner);
    }
    if(mode==='hold'){
      const id=randomUUID(),identity=readProcessIdentity(process.pid);
      attachWorkerJob(id,process.pid,identity);
      writeFileSync('owner',id+'|'+process.pid+'|'+identity);
    }
    writeFileSync('waiting','yes');
    writeFileSync(mode==='nested'?'nested-slot':'admitted',await acquireVerificationSlot(mode==='bridge'?owner:undefined));
    if(mode==='hold'&&spawnSync(process.execPath,[process.argv[1],'nested'],{cwd:process.cwd()}).status!==0)throw Error('Nested check did not inherit');
    if(mode!=='nested')setInterval(()=>{},1000);
  `);
  const children: { child: ChildProcess; identity: string; closed: Promise<unknown[]> }[] = [];
  const stop = async (worker: typeof children[number]) => {
    if (processIdentity(worker.child.pid!) === worker.identity) stopOwnedProcess(worker.child.pid!, worker.identity);
    await worker.closed;
  };
  t.after(async () => {
    for (const worker of children) await stop(worker);
    rmSync(root, { recursive: true, force: true });
  });
  const start = (name: string, mode: string, ...args: string[]) => {
    const cwd = join(root, name); mkdirSync(cwd);
    const child = spawn(process.execPath, [script, mode, ...args],
      { cwd, env: { ...process.env, HERDR_FACTORY_VERIFICATION_SLOTS: '2' }, windowsHide: true, stdio: 'ignore' });
    const identity = processIdentity(child.pid!);
    assert.ok(identity);
    const worker = { child, identity, closed: once(child, 'close') };
    children.push(worker);
    return worker;
  };
  const read = async (name: string, file: string) => {
    const path = join(root, name, file), deadline = Date.now() + 10_000;
    while (!existsSync(path) && Date.now() < deadline) await delay(20);
    assert.ok(existsSync(path), `Missing ${name}/${file}`);
    return readFileSync(path, 'utf8');
  };
  const first = start('first', 'hold');
  assert.equal(await read('first', 'admitted'), 'acquired');
  start('second', 'hold');
  assert.equal(await read('second', 'admitted'), 'acquired', 'A second long holder is admitted alongside the first');
  assert.equal(await read('second', 'nested-slot'), 'inherited');
  start('bridge', 'bridge', await read('second', 'owner'));
  assert.equal(await read('bridge', 'admitted'), 'inherited', 'A bridged check joins its owner slot');
  start('third', 'wait');
  await read('third', 'waiting');
  await delay(1_000);
  assert.equal(existsSync(join(root, 'third', 'admitted')), false, 'A third holder waits while both slots are held');
  await stop(first);
  assert.equal(await read('third', 'admitted'), 'acquired');
});
