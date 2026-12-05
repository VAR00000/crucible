import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import { lockFixtureFile } from '../fixture-file-lock.ts';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { Client } from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { GitDelivery } from '../../src/git.ts';
import { temporalFixtureCli } from '../../src/temporal-fixture-path.ts';
import { factoryWorkflows, privateCheckRuntime, sharedTemporalService } from './service.mjs';
import { FactoryStore } from '../../src/store.ts';
import { relayCodexReports } from '../../src/codex-reports.ts';
import { observeTemporalCheckStarts } from '../../src/temporal-workflow-reports.ts';

const startTemporal = sharedTemporalService();

export function checkFixtureCase(scenario){
test(scenario==='deadline'
  ? 'Temporal recovers a deadline on the replacement check after a missing fixture'
  : scenario==='live'
  ? 'Temporal reports live Windows checks beside independent review without admitting a model turn'
  : scenario==='queued'
  ? 'Temporal check fixture drains a cancelled queued Windows check before teardown'
  : scenario==='exhausted'
  ? 'Temporal exposes exhausted fixture recovery after one changed-input retry'
  : 'Temporal waits for '+(scenario==='locked'?'an unreadable fixture':'tools selected by the admitted delivery command')+' and reuses bound checks after restoration', { skip: herdrCoreSkip, timeout: 180_000 }, async t => {
  const locked=scenario==='locked', exhausted=scenario==='exhausted';
  const timedOut=scenario==='deadline';
  const originalPath=process.env.PATH;
  if(timedOut)t.after(()=>{process.env.PATH=originalPath;});
  const live = scenario === 'live', queued = scenario === 'queued' || live;
  const retain = process.env.HERDR_ORDINARY_DELIVERY_EVIDENCE;
  const root = mkdtempSync(join(tmpdir(), 'hf-tcheck-'));
  t.diagnostic(`Delivery fixture evidence: ${root}`);
  let server, connection,unlock;
  const installer = fileURLToPath(new URL('../../', import.meta.url));
  const invocations = new Map();
  let slotHolders = [], queuedCheck;
  const stopFixtureInvocation = async spec => {
    if (!existsSync(join(spec.directory, 'invocation.json'))) return;
    if (adapter.inspectInvocationProcesses(spec) !== 'NO_LIVE_PROCESSES')
      await adapter.stop({ id: spec.id, directory: spec.directory, address: `retained:${spec.id}` });
    assert.equal(adapter.inspectInvocationProcesses(spec), 'NO_LIVE_PROCESSES',
      `Fixture invocation ${spec.id} still owns resources in ${root}`);
  };
  t.after(async () => {
    try {
      // Core wrappers can outlive the Worker. Keep the receipts until every
      // fixture invocation that reached native launch has physically stopped.
      const stopErrors = [];
      for (const spec of [...invocations.values()].reverse()) {
        try { await stopFixtureInvocation(spec); }
        catch (error) { stopErrors.push(error); }
      }
      // Keep the slot closed to any unconfirmed check until suite containment stops it.
      if (stopErrors.length) throw new AggregateError(stopErrors, `Fixture shutdown unconfirmed in ${root}`);
      for (const holder of slotHolders) await stopFixtureInvocation(holder);
    } finally {
      try { await unlock?.(); }
      finally { await connection?.close(); }
    }
    rmSync(root, { recursive: true, force: true });
  });
  const { adapter, activities } = await privateCheckRuntime(root, installer);
  const repo = join(root, 'repo'), git = new GitDelivery();
  mkdirSync(repo);
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  await git.command(repo, 'config', 'core.longpaths', 'true');
  const testPath = 'test/temporal/qualified.test.mjs';
  const testBody = `import {execFileSync} from 'node:child_process';
    import {appendFileSync} from 'node:fs';
    if(${timedOut}&&!process.env.PATH.includes(${JSON.stringify(join(root,'corrected-tooling'))}))await new Promise(()=>setInterval(()=>{},1000));
    const version = execFileSync('.factory/temporal-tools/cli/temporal.exe', ['--version'], {encoding: 'utf8', windowsHide: true});
    if (!/^temporal version \\d+/.test(version)) throw Error(version);
    appendFileSync(${JSON.stringify(join(root, 'suite.log'))}, version);`;
  const qualified = temporalFixtureCli(installer);
  server = await startTemporal();
  const original = process.env.TEMPORAL_CLI;
  delete process.env.TEMPORAL_CLI;
  t.after(() => { if (original !== undefined) process.env.TEMPORAL_CLI = original; });
  mkdirSync(join(repo, 'test'));
  // Both fixture tests exist at base; the required suite command selects them.
  mkdirSync(join(repo, dirname(testPath)), { recursive: true });
  writeFileSync(join(repo, testPath), testBody);
  writeFileSync(join(repo, 'test', 'run-tests.ts'), `import { resolve } from 'node:path';
    import { pathToFileURL } from 'node:url';
    for (const path of process.argv.slice(2)) await import(pathToFileURL(resolve(path)).href);`);
  writeFileSync(join(repo, '.gitignore'), '.factory/\n.tools/\n');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ type: 'module',
    scripts: { test: 'node test/run-tests.ts' },
    herdrFactoryCheckInputs: [{ path: '.factory/temporal-tools/cli/temporal.exe',
      testPathPrefix: 'test/temporal/', environment: 'TEMPORAL_CLI', delivery: true }] }));
  await git.command(repo, 'add', '.');
  await git.command(repo, 'commit', '-m', 'baseline');
  const npm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const releases = [join(root, 'pass-check'), join(root, 'fail-check')];
  const heldCheck = (index, exitCode) => ({ executable: process.execPath, args: ['-e',
    `const fs=require('node:fs');const interval=setInterval(()=>{if(fs.existsSync(${JSON.stringify(releases[index])})){clearInterval(interval);process.exitCode=${exitCode};}},25);`] });
  const project = { id: 'fixture', repo, target: 'main', qualityPolicy: { mode: 'project-checks', reason: 'Model-free Node fixture' }, checks: [
    { name: 'first required check', kind: 'test', ...(live ? heldCheck(0, 0)
      : { executable: process.execPath, args: ['-e', 'console.log("first check")'] }) },
    { name: live ? 'second required check' : 'npm test', kind: 'test', ...(timedOut?{timeoutMs:10_000}:{}), ...(live ? heldCheck(1, 7)
      : { executable: process.execPath, args: [npm, 'test', '--', testPath] }) },
  ] };
  // The restoration scenarios provision a declared, ignored tool in the Developer's workspace on purpose: only the
  // cleanChecks opt-out runs checks there. A clean checkout of the commit never contains an ignored tool.
  if (!queued) project.cleanChecks = false;
  const id = crypto.randomUUID(), workspace = await git.create(project, id, join(root, 'work'));
  const { base, path: cwd } = workspace;
  const tool = join(cwd, '.factory', 'temporal-tools', 'cli', 'temporal.exe');
  const restoreTools=()=>{
    mkdirSync(dirname(tool), { recursive: true });
    copyFileSync(qualified, tool);
  };
  if(locked){
    restoreTools();
    unlock=await lockFixtureFile(tool);
  }
  const role = (id, name, body) => ({ id, directory: join(root, name), cwd, executable: process.execPath, timeoutMs: 30_000,
    args: ['-e', `const fs=require('node:fs'), cp=require('node:child_process');
      const git=(...args)=>cp.execFileSync('git',args,{encoding:'utf8',windowsHide:true}).trim();
      ${body}`] });
  const owner = role(id, 'owner', `
    if(${timedOut}&&fs.readFileSync(0,'utf8').includes('Repair evidence:')){
      console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));process.exit(0);
    }
    fs.writeFileSync('test/fixture.txt','selected by the candidate');
    git('add','.');git('commit','-m','fixture');console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));`);
  const verifier = role(crypto.randomUUID(), 'verifier', String.raw`
    console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass:true,findings:[],evidence:['Read the fixture']}));`);
  if (queued) {
    // Hold every long verification slot that Core-launched checks see: Herdr Core's own environment can set
    // HERDR_FACTORY_VERIFICATION_SLOTS, and the default depends on the processor count.
    const probe = await new Promise((resolve, reject) => execFile(process.env.HERDR_CORE_PATH ?? join(process.env.LOCALAPPDATA, 'Programs', 'herdr-core', 'hc.exe'),
      ['exec', process.execPath, '--input-type=module', '-e',
        `import {longVerificationSlots} from ${JSON.stringify(pathToFileURL(join(root, 'runtime', 'src', 'windows-job.ts')).href)};console.log(longVerificationSlots());`],
      { windowsHide: true, timeout: 30_000 }, (error, stdout) => error ? reject(error) : resolve(stdout)));
    const slots = Number(String(probe).trim());
    assert.ok(Number.isSafeInteger(slots) && slots >= 1, `Unexpected verification slot count ${probe}`);
    for (let index = 0; index < slots; index++) {
      const holding = join(root, 'holding-slot-' + index);
      const holder = { ...role(crypto.randomUUID(), 'slot-holder-' + index,
        `fs.writeFileSync(${JSON.stringify(holding)}, 'ready'); setInterval(() => {}, 1000);`),
        verificationSlot: true, timeoutMs: 0 };
      slotHolders.push(holder);
      await adapter.launch(holder);
      const deadline = Date.now() + 45_000;
      while (!existsSync(holding) && Date.now() < deadline) await setTimeout(100);
      assert.ok(existsSync(holding), 'The private check acquired a verification slot');
    }
  }
  connection = await NativeConnection.connect({ address: server.address });
  const launches = [];
  let firstDelivery;
  let missing;
  let retryFailure;
  let waiting;
  const workflows = await factoryWorkflows();
  const worker = await createFactoryWorker({ connection, namespace: server.namespace, taskQueue: id,
    ...workflows, activities: { ...activities,
      async executeInvocation(spec) {
        launches.push(spec.id);
        invocations.set(spec.id, spec);
        if (queued && spec.id === owner.id + '-check-0') queuedCheck = spec;
        if(exhausted&&spec.id.startsWith(owner.id+'-check-1-fixture-'))rmSync(tool,{force:true});
        const result = await activities.executeInvocation(spec);
        if(timedOut&&result.failureCode==='INVOCATION_DEADLINE'){
          assert.ok(spec.id.startsWith(owner.id+'-check-1-fixture-'));
          // The final output drain can change the diagnostic after observation.
          writeFileSync(join(spec.directory,'stdout.log'),'final diagnostic output');
        }
        if (spec.id === owner.id + '-check-1') firstDelivery = { spec, result };
        if (result.failureCode === 'CHECK_FIXTURE_PREREQUISITE') {
          if(missing)retryFailure={spec,result};
          else missing={spec,result};
        }
        return result;
      },
    } });
  const result = await worker.runUntil(async () => {
    const client = new Client({ connection: server.connection, namespace: server.namespace });
    const handle = await client.workflow.start('invocationProof', { workflowId: id, taskQueue: id,
      args: [owner, [], { invocation: verifier, base, project, deliver: true, repair: !live }] });
    try {
      const deadline = Date.now() + 60_000;
      if (queued) {
        while ((!queuedCheck || !existsSync(join(queuedCheck.directory, 'verification-queued.json'))) && Date.now() < deadline)
          await setTimeout(100);
        assert.ok(queuedCheck && existsSync(join(queuedCheck.directory, 'verification-queued.json')));
        assert.equal(adapter.inspectInvocationProcesses(queuedCheck), 'LIVE');
        assert.equal(existsSync(join(queuedCheck.directory, 'verification-started.json')), false);
        if (live) {
          const {runId} = await handle.describe();
          const store = new FactoryStore(join(root, 'reports.sqlite'));
          try {
            store.registerProject({ id: 'fixture', repo, target: 'main', checks: [] });
            const intake = store.createNativeIntake('fixture', { session: id, owner: { pid: process.pid, identity: 'fixture', token: id } });
            store.updateIntake(intake.id, intake.revision, { temporalAdmission: { workflowType: 'goalWorkflow',
              workflowId: id, runId, namespace: server.namespace, taskQueue: id, fingerprint: id, revision: 0 } });
            const messages = [];
            const read = async () => ({
              runId, receipts: [], status: (await handle.describe()).status.name,
              progress: [{ key: 'fixture', workflowId: id, runId, ...observeTemporalCheckStarts(await handle.query('workflowReports')) }],
            });
            const report = () => relayCodexReports(store, intake.id, new Map(),
              async () => assert.fail('Runner status must not submit a turn'), undefined, read, () => true,
              { log: message => messages.push(message), eligible: () => true });
            await report();
            assert.ok(messages.some(message => /Runner queued required check 1 of 2/.test(message)), messages.join('\n'));
            assert.ok(!messages.some(message => /Runner started/.test(message)));
            while (!messages.some(message => / Verified at /.test(message)) && Date.now() < deadline) {
              await setTimeout(100);
              await report();
            }
            assert.ok(messages.some(message => / Verified at /.test(message)), messages.join('\n'));
            assert.ok(!messages.some(message => /Runner started/.test(message)), messages.join('\n'));
            for (const holder of slotHolders) await stopFixtureInvocation(holder);
            const waitForCheckStart = async directory => {
              const child = join(directory, 'child.json');
              while (!existsSync(child) && Date.now() < deadline) await setTimeout(100);
              assert.ok(existsSync(child) && existsSync(join(directory, 'verification-started.json')));
            };
            await waitForCheckStart(queuedCheck.directory);
            await report();
            assert.ok(messages.some(message => /Runner started required check 1 of 2/.test(message)), messages.join('\n'));
            assert.equal(existsSync(join(queuedCheck.directory, 'result.json')), false);
            const count = messages.length;
            await report();
            assert.equal(messages.length, count);
            writeFileSync(releases[0], 'finish');
            await waitForCheckStart(join(owner.directory, 'check-1'));
            await report();
            assert.ok(messages.some(message => /Runner passed required check 1 of 2/.test(message)), messages.join('\n'));
            assert.ok(messages.some(message => /Runner started required check 2 of 2/.test(message)), messages.join('\n'));
            writeFileSync(releases[1], 'finish');
            const outcome = await server.connection.withDeadline(deadline, () => handle.result());
            assert.deepEqual(outcome.checks.map(check => check.exitCode), [0, 7]);
            assert.match(outcome.checks[1].directory, /-recheck$/);
            assert.equal(launches.filter(invocation => invocation.startsWith(owner.id + '-check-1')).length, 2);
            await report();
            assert.ok(messages.some(message => /Runner failed required check 2 of 2.*exit code 7/i.test(message)), messages.join('\n'));
            await Worker.runReplayHistory(workflows, await handle.fetchHistory(), id);
            return outcome;
          } finally { store.close(); }
        }
        t.diagnostic(`Cancelling queued check ${queuedCheck.id}`);
        return;
      }
      while (!waiting && Date.now() < deadline) {
        if (firstDelivery && firstDelivery.result.failureCode !== 'CHECK_FIXTURE_PREREQUISITE') {
          if (retain) writeFileSync(join(retain, 'check-fixture-red-' + id + '.json'), JSON.stringify({
            base, checked: firstDelivery,
            stderr: readFileSync(join(firstDelivery.spec.directory, 'stderr.log'), 'utf8'),
            stdout: readFileSync(join(firstDelivery.spec.directory, 'stdout.log'), 'utf8'),
          }, null, 2));
          assert.fail(JSON.stringify(firstDelivery.result));
        }
        if ((await handle.describe()).status.name !== 'RUNNING') {
          const outcome = await handle.result();
          const stderr = join(outcome.verification?.directory ?? outcome.directory, 'stderr.log');
          const checkLog = join(outcome.checks?.at(-1)?.directory ?? outcome.directory, 'stderr.log');
          assert.fail(JSON.stringify(outcome) + [stderr, checkLog].filter(existsSync).map(path => '\n' + readFileSync(path, 'utf8')).join(''));
        }
        if (missing) waiting = (await handle.query('workflowReports')).events.find(event => event.stage === 'Waiting');
        await setTimeout(100);
      }
      assert.ok(missing && waiting);
      assert.ok(missing.result.failure.includes(tool),missing.result.failure);
      assert.ok(waiting.detail.includes(tool) && waiting.detail.includes('Restore'));
      assert.equal(existsSync(join(root, 'suite.log')), false);
      assert.equal(existsSync(join(missing.spec.directory, 'verification-started.json')), false);
      assert.equal(await git.target(project), base);
      if(exhausted){
        const deadline=Date.now()+10_000;
        let events=[];
        while(Date.now()<deadline){
          assert.equal(launches.filter(id=>id.startsWith(owner.id+'-check-1')).length,1,
            'An unchanged prerequisite cannot launch another check');
          ({events}=await handle.fetchHistory());
          if(events.some(event=>event.timerFiredEventAttributes))break;
          await setTimeout(100);
        }
        assert.ok(events.some(event=>Number(event.timerStartedEventAttributes?.startToFireTimeout?.seconds)===1),
          'The ordinary scheduler recorded the first backoff timer');
        assert.ok(events.some(event=>event.timerFiredEventAttributes),'The scheduler waited before the input was restored');
      }
      if(locked){
        const receipt={...missing.result,invocation:missing.spec.id};
        assert.equal(JSON.parse(readFileSync(join(missing.spec.directory,'result.json'))).retryCheckInputs,undefined);
        assert.equal(await activities.changedFailedCheckInputs(missing.spec,receipt,missing.spec),false);
        await unlock();
        assert.equal(await activities.changedFailedCheckInputs(missing.spec,receipt,missing.spec),true,
          'The retained prerequisite can be inspected after the exclusive file lock is released');
      }else restoreTools();
      if(timedOut){
        const until=Date.now()+60_000;
        let diagnosis;
        while(!diagnosis&&Date.now()<until){
          diagnosis=(await handle.query('workflowReports')).events.find(event=>event.detail?.includes('Watching its execution environment'));
          if(!diagnosis)await setTimeout(200);
        }
        assert.ok(diagnosis,'The timed-out replacement must reach owner diagnosis');
        mkdirSync(join(root,'corrected-tooling'));
        process.env.PATH=originalPath+';'+join(root,'corrected-tooling');
      }
      if(exhausted){
        const deadline=Date.now()+25_000;
        while((await handle.describe()).status.name==='RUNNING'&&Date.now()<deadline){
          const {events}=await handle.query('workflowReports');
          assert.ok(!retryFailure||!events.some(event=>event.stage==='Waiting'&&event.invocation===retryFailure.spec.id),
            'The replacement check failed again and must expose exhaustion instead of waiting for another automatic retry');
          await setTimeout(100);
        }
        assert.notEqual((await handle.describe()).status.name,'RUNNING','Exhaustion must settle the assignment');
      }
      // The restored command can queue behind other fixtures in the affected run.
      return await server.connection.withDeadline(Date.now() + 60_000, () => handle.result());
    } finally {
      if ((await handle.describe()).status.name === 'RUNNING') {
        await handle.cancel();
        // The Worker must keep polling while Temporal runs its non-cancellable
        // stop Activity for any in-flight child check.
        await assert.rejects(server.connection.withDeadline(Date.now() + 25_000, () => handle.result()),
          error => error.cause?.name === 'CancelledFailure');
      }
    }
  });
  if (live) {
    assert.equal(result.verification.status, 'rejected');
    assert.equal(await git.target(project), base);
    return;
  }
  if (queued) {
    assert.equal(adapter.inspectInvocationProcesses(queuedCheck), 'NO_LIVE_PROCESSES',
      `Queued check ${queuedCheck.id} still owns fixture resources`);
    assert.equal(existsSync(join(queuedCheck.directory, 'verification-started.json')), false);
    for (const holder of slotHolders) assert.equal(adapter.inspectInvocationProcesses(holder), 'LIVE', 'The slot holders remain live until teardown');
    t.diagnostic(`Confirmed shutdown of ${queuedCheck.id} while the private slot holder was still live`);
    return;
  }
  const target = await git.target(project);
  if(exhausted){
    assert.ok(retryFailure);
    assert.equal(launches.filter(id=>id.startsWith(owner.id+'-check-1')).length,2);
    assert.equal(result.verification.status,'unavailable');
    assert.match(result.verification.resumeCondition,/Automatic check fixture recovery is exhausted/);
    assert.match(result.verification.resumeCondition,/authorized retained-candidate assignment/);
    assert.equal(target,base,'The failed required check cannot publish the candidate');
    assert.equal(existsSync(join(root,'suite.log')),false);
    t.diagnostic(JSON.stringify({base,target,initial:missing.spec.id,retry:retryFailure.spec.id,resumeCondition:result.verification.resumeCondition}));
    return;
  }
  if(result.delivery?.status!=='delivered'){
    const directory=result.checks?.at(-1)?.directory;
    assert.fail(JSON.stringify(result)+'\n'+(directory&&existsSync(join(directory,'stderr.log'))?readFileSync(join(directory,'stderr.log'),'utf8'):''));
  }
  const suite = readFileSync(join(root, 'suite.log'), 'utf8');
  if (retain) {
    const records = result.checks?.map(check => JSON.parse(readFileSync(join(check.directory, 'result.json'), 'utf8')));
    const evidence = join(retain, 'check-fixture-' + id + '.json');
    writeFileSync(evidence, JSON.stringify({ base, target, missing, waiting, result, launches, records, suite }, null, 2));
    t.diagnostic(`Retained check receipts: ${evidence}`);
  }
  assert.equal(result.delivery.status, 'delivered', JSON.stringify(result));
  assert.equal(target, result.verification.candidate);
  if(timedOut){
    assert.equal(result.repairs,1);
    assert.equal(launches.filter(id=>id===verifier.id).length,1);
    assert.match(suite,/^temporal version /);
    return;
  }
  assert.equal(launches.filter(id => id === verifier.id).length, 1);
  assert.equal(launches.filter(id => id === owner.id).length, 1);
  assert.equal(launches.filter(id => id.startsWith(owner.id + '-check-')).length, 3);
  assert.deepEqual(result.integrationChecks.map(check => check.reusedFrom), result.checks.map(check => check.invocation));
  assert.match(suite, /^temporal version \d+\.\d+\.\d+[^\n]+\r?\n$/);
});
}
