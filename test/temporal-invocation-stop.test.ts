import './require-harness.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, symlinkSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { asyncLocalStorage, type Context } from '@temporalio/activity';
import { HerdrAdapter, type Invocation } from '../src/agents/herdr.ts';
import { claimInvocationStartup } from '../src/agents/invocation-startup.ts';
import { budgetStatus, CostLedger, costLedgerFile, readBudgetFile } from '../src/checks/cost-budget.ts';
import { costInvocationId } from '../src/runtime/invocation-cost.ts';
import { FactoryStore } from '../src/store.ts';

const activitiesModule = '../src/temporal/activities.mjs';

for (const retained of [false, true]) {
  test(`Temporal stops an unstarted check ${retained ? 'with' : 'without'} a retained launch manifest`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'hf-invocation-stop-'));
    const invocation: Invocation = { id: randomUUID(), directory: join(root, 'check'), cwd: root,
      executable: process.execPath, args: ['-e', 'throw Error("Cancelled check ran")'], checkName: 'test' };
    if (retained) {
      mkdirSync(invocation.directory);
      writeFileSync(join(invocation.directory, 'invocation.json'), JSON.stringify(invocation));
    }
    t.mock.method(HerdrAdapter.prototype, 'find', async () => undefined);
    const stop = t.mock.method(HerdrAdapter.prototype, 'stop', async () => assert.fail('No worker was launched'));
    const activities = await import(activitiesModule);
    const context = { info: { activityType: 'stopInvocation' }, heartbeat: () => {} } as unknown as Context;
    const cancel = () => asyncLocalStorage.run(context, () => activities.stopInvocation(invocation));
    assert.equal(await cancel(), 'unstarted');
    assert.equal(await cancel(), 'unstarted', 'A lost cancellation acknowledgement is safe to retry');
    assert.deepEqual(await activities.prepareResume(invocation), {paused: false, cancelled: false, checkpoint: undefined});
    await assert.rejects(new HerdrAdapter().launch(invocation), /cancel/i);
    assert.equal(existsSync(join(invocation.directory, 'started.json')), false);
    assert.equal(stop.mock.callCount(), 0);
  });
}

test('cancelling between dispatch and startup fences the late wrapper', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-invocation-stop-'));
  const invocation: Invocation = { id: randomUUID(), directory: join(root, 'check'), cwd: root,
    executable: process.execPath, args: ['-e', 'throw Error("Cancelled check ran")'], checkName: 'test' };
  t.mock.method(HerdrAdapter.prototype, 'find', async () => undefined);
  const ready = Promise.withResolvers(), release = Promise.withResolvers();
  const launching = new HerdrAdapter().launch(invocation, async () => {
    ready.resolve(undefined);
    await release.promise;
  });
  const rejected = assert.rejects(launching, /startup was cancelled/);
  const activities = await import(activitiesModule);
  const context = { info: { activityType: 'stopInvocation' }, heartbeat: () => {} } as unknown as Context;
  try {
    await Promise.race([ready.promise, launching]);
    assert.equal(await asyncLocalStorage.run(context, () => activities.stopInvocation(invocation)), 'unstarted');
    assert.equal(new HerdrAdapter().workspaceWritersStopped(invocation.directory, root), true);
    const late = spawnSync(process.execPath, [join(invocation.directory, 'launch.mjs')], { cwd: root });
    assert.ifError(late.error);
    assert.equal(late.status, 1, late.stderr.toString());
    assert.equal(late.stderr.toString(), '');
    assert.equal(existsSync(join(invocation.directory, 'started.json')), false);
  } finally {
    release.resolve(undefined);
    await rejected;
  }
});

test('Temporal stops the retained check if startup won before launch acknowledgement', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-invocation-stop-'));
  const invocation: Invocation = { id: randomUUID(), directory: join(root, 'check'), cwd: root,
    executable: process.execPath, args: [], checkName: 'test' };
  mkdirSync(invocation.directory);
  writeFileSync(join(invocation.directory, 'invocation.json'), JSON.stringify(invocation));
  writeFileSync(join(invocation.directory, 'containment-required.json'), JSON.stringify({id: invocation.id, version: 2}));
  writeFileSync(join(invocation.directory, 'started.json'), JSON.stringify({id: invocation.id}));
  assert.equal(claimInvocationStartup(invocation, 'launch'), true);
  t.mock.method(HerdrAdapter.prototype, 'find', async () => undefined);
  const stop = t.mock.method(HerdrAdapter.prototype, 'stop', async () => { throw Error('Core acknowledgement was lost'); });
  t.mock.method(HerdrAdapter.prototype, 'inspectInvocationProcesses', () => 'NO_LIVE_PROCESSES');
  writeFileSync(join(invocation.directory, 'stdout.log'), 'DB_PASSWORD=hunter2\n');
  const activities = await import(activitiesModule);
  const context = { info: { activityType: 'stopInvocation' }, heartbeat: () => {} } as unknown as Context;
  assert.equal(await asyncLocalStorage.run(context, () => activities.stopInvocation(invocation)), 'stopped');
  assert.equal(readFileSync(join(invocation.directory, 'stdout.log'), 'utf8'), 'DB_PASSWORD=[credential redacted]\n', 'A stopped check leaves no credential in its log either');
  assert.deepEqual(stop.mock.calls[0]?.arguments, [{id: invocation.id, directory: invocation.directory, address: `retained:${invocation.id}`}]);
});

test('a launch whose tries all fail counts as interrupted with its reason, and only while its role never started (#1164)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-invocation-stop-'));
  const activities = await import(activitiesModule);
  t.mock.method(HerdrAdapter.prototype, 'find', async () => { throw Error('Core cannot open its database'); });
  const attempt = (invocation: Invocation, number: number) => asyncLocalStorage.run({ info: { activityType: 'executeInvocation', attempt: number },
    heartbeat: () => {}, cancellationSignal: new AbortController().signal } as unknown as Context, () => activities.executeInvocation(invocation));
  const invocation = (name: string): Invocation => ({ id: randomUUID(), directory: join(root, name), cwd: root,
    executable: process.execPath, args: [], checkName: 'unit' });
  const failing = invocation('failing'), running = invocation('running');
  await assert.rejects(attempt(failing, 9), /Core cannot open its database/, 'a passing outage recovers by itself');
  assert.deepEqual(await attempt(failing, 10), { state: 'interrupted', directory: failing.directory, launchFailure: 'Core cannot open its database' });
  await assert.rejects(new HerdrAdapter().launch(failing), /startup was cancelled/, 'nothing can start it afterwards');
  claimInvocationStartup(running, 'launch');
  await assert.rejects(attempt(running, 90), /Core cannot open its database/, 'a role that may run is never given up');
});

test('a launch whose folder cannot be created counts as interrupted too, and its stop settles, unless Core knows of it (#1170)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-invocation-stop-'));
  const activities = await import(activitiesModule);
  // A drive that is gone: the folder can be neither created nor read.
  symlinkSync(join(root, 'gone'), join(root, 'drive'), 'junction');
  const invocation: Invocation = { id: randomUUID(), directory: join(root, 'drive', 'check'), cwd: root,
    executable: process.execPath, args: [], checkName: 'unit' };
  const run = (activityType: string, attempt: number, action: (invocation: Invocation) => unknown) => asyncLocalStorage.run({ info: { activityType, attempt },
    heartbeat: () => {}, cancellationSignal: new AbortController().signal } as unknown as Context, async () => action(invocation));
  const known = t.mock.method(HerdrAdapter.prototype, 'find', async () => ({ id: invocation.id, address: 'terminal', directory: invocation.directory }));
  await assert.rejects(run('executeInvocation', 90, activities.executeInvocation), /ENOENT/, 'it was launched before the drive went away');
  await assert.rejects(run('stopInvocation', 1, activities.stopInvocation));
  known.mock.mockImplementation(async () => undefined as never);
  await assert.rejects(run('executeInvocation', 9, activities.executeInvocation), /ENOENT/);
  const observed = await run('executeInvocation', 10, activities.executeInvocation) as { state: string; launchFailure: string };
  assert.equal(observed.state, 'interrupted');
  assert.match(observed.launchFailure, /ENOENT/);
  assert.equal(await run('stopInvocation', 1, activities.stopInvocation), 'unstarted');
  await assert.rejects(run('deliverCandidate', 90, activities.executeInvocation), /ENOENT/, 'a publication keeps its identity and is never given up');
});

test('a launch that is given up ends its cost row (#1170)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-invocation-stop-')), previous = process.env.HERDR_TEMPORAL_FACTORY_STATE;
  process.env.HERDR_TEMPORAL_FACTORY_STATE = root;
  t.after(() => { if (previous === undefined) delete process.env.HERDR_TEMPORAL_FACTORY_STATE; else process.env.HERDR_TEMPORAL_FACTORY_STATE = previous; });
  const activities = await import(activitiesModule);
  const invocation: Invocation = { id: randomUUID(), directory: join(root, 'check'), cwd: root, executable: process.execPath, args: [], checkName: 'unit' };
  const scope = { state: root, project: 'p', repository: 'p', goal: 'goal', role: 'developer' as const }, policy = { goal: { tokens: 100 } };
  using ledger = Object.assign(new CostLedger(costLedgerFile(root)), { [Symbol.dispose]() { ledger.close(); } });
  assert.equal(ledger.admit(costInvocationId(invocation), scope, 'claude', policy).admitted, true);
  const inFlight = () => budgetStatus(ledger, root, [{ scope, policy }]).goals[0]!.spend.inFlight;
  assert.equal(inFlight(), 1);
  t.mock.method(HerdrAdapter.prototype, 'launch', async () => { throw Error('Core cannot open its database'); });
  await asyncLocalStorage.run({ info: { activityType: 'executeInvocation', attempt: 10 }, heartbeat: () => {},
    cancellationSignal: new AbortController().signal } as unknown as Context, () => activities.executeInvocation(invocation));
  assert.equal(inFlight(), 0);
});

test('a backend change that can never be recorded, and a parent folder that is a file, end the launch and the resume too (#1171)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-invocation-stop-'));
  const activities = await import(activitiesModule);
  t.mock.method(HerdrAdapter.prototype, 'find', async () => undefined);
  const attempt = (invocation: Invocation, number: number) => asyncLocalStorage.run({ info: { activityType: 'executeInvocation', attempt: number },
    heartbeat: () => {}, cancellationSignal: new AbortController().signal } as unknown as Context, () => activities.executeInvocation(invocation));
  const rebound: Invocation = { id: randomUUID(), directory: join(root, 'rebound'), cwd: root, executable: process.execPath, args: [], checkName: 'unit' };
  mkdirSync(rebound.directory);
  // Recorded for a selection that has changed back since.
  writeFileSync(join(rebound.directory, 'backend-rebind.json'), '{}');
  await assert.rejects(attempt(rebound, 9), /no longer matches the current selection/);
  const observed = await attempt(rebound, 10);
  assert.equal(observed.state, 'interrupted');
  assert.match(observed.launchFailure, /no longer matches the current selection/);
  writeFileSync(join(root, 'file'), '');
  const blocked: Invocation = { ...rebound, id: randomUUID(), directory: join(root, 'file', 'check') };
  assert.match((await attempt(blocked, 10)).launchFailure, /ENOTDIR|EEXIST|ENOENT/);
  assert.deepEqual(await activities.prepareResume(blocked), { paused: false, cancelled: false, checkpoint: undefined });
});

test('a replaced Verifier whose dispatch was refused before it was recorded ends its cost row (#1171)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-invocation-stop-')), previous = process.env.HERDR_TEMPORAL_FACTORY_STATE;
  process.env.HERDR_TEMPORAL_FACTORY_STATE = root;
  t.after(() => { if (previous === undefined) delete process.env.HERDR_TEMPORAL_FACTORY_STATE; else process.env.HERDR_TEMPORAL_FACTORY_STATE = previous; });
  const activities = await import(activitiesModule);
  // No claim can be written there, so no try reached Core.
  writeFileSync(join(root, 'file'), '');
  const invocation = { id: randomUUID(), directory: join(root, 'file', 'verifier'), cwd: root, executable: process.execPath, args: [], checkName: 'unit',
    verifierTransportPredecessor: { id: randomUUID(), directory: join(root, 'first'), fenceDispatch: true } } as unknown as Invocation;
  const scope = { state: root, project: 'p', repository: 'p', goal: 'goal', role: 'verifier' as const }, policy = { goal: { tokens: 100 } };
  using ledger = Object.assign(new CostLedger(costLedgerFile(root)), { [Symbol.dispose]() { ledger.close(); } });
  ledger.admit(costInvocationId(invocation), scope, 'claude', policy);
  t.mock.method(HerdrAdapter.prototype, 'launch', async (_: Invocation, beforeStart: () => Promise<void>) => { await beforeStart(); });
  const observed = await asyncLocalStorage.run({ info: { activityType: 'executeInvocation', attempt: 1 }, heartbeat: () => {},
    cancellationSignal: new AbortController().signal } as unknown as Context, () => activities.executeInvocation(invocation));
  assert.equal(observed.state, 'unavailable');
  assert.equal(budgetStatus(ledger, root, [{ scope, policy }]).goals[0]!.spend.inFlight, 0);
});

test('a settings file that is no JSON, and a project folder that is gone, end the launch at its second try with the words for the owner', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-invocation-stop-')), previous = process.env.HERDR_TEMPORAL_FACTORY_STATE;
  process.env.HERDR_TEMPORAL_FACTORY_STATE = root;
  t.after(() => { if (previous === undefined) delete process.env.HERDR_TEMPORAL_FACTORY_STATE; else process.env.HERDR_TEMPORAL_FACTORY_STATE = previous; });
  const activities = await import(activitiesModule);
  const repo = join(root, 'shop'), worktree = join(root, 'worktree'), file = join(repo, 'crucible.json');
  mkdirSync(join(repo, '.git', 'worktrees', 'one'), { recursive: true });
  mkdirSync(worktree);
  writeFileSync(join(worktree, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'one')}\n`);
  writeFileSync(file, '{"id":"shop",\n  "target":"main",}');
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  store.registerProject({ id: 'shop', repo, target: 'main', checks: [], maxRepairRounds: 2 });
  store.close();
  t.mock.method(HerdrAdapter.prototype, 'launch', async () => { readBudgetFile(file, 'project'); throw Error('Core cannot open its database'); });
  const attempt = (name: string, number: number) => asyncLocalStorage.run({ info: { activityType: 'executeInvocation', attempt: number },
    heartbeat: () => {}, cancellationSignal: new AbortController().signal } as unknown as Context, () => activities.executeInvocation({ id: randomUUID(),
    directory: join(root, name), cwd: worktree, executable: process.execPath, args: [], checkName: 'unit' }));
  await assert.rejects(attempt('first', 1), /JSON/, 'a file that is being saved gets a second try');
  assert.deepEqual(await attempt('broken', 2), { state: 'interrupted', directory: join(root, 'broken'), projectProblem: 'crucible.json is repaired and committed',
    launchFailure: "The file crucible.json of project shop can't be read: line 2, column 19. Repair it and commit it." });
  writeFileSync(file, '{}');
  await assert.rejects(attempt('outage', 2), /Core cannot open its database/, 'another cause keeps its tries');
  renameSync(repo, repo + '-new');
  assert.deepEqual(await attempt('gone', 2), { state: 'interrupted', directory: join(root, 'gone'), projectProblem: 'the folder has its old name and place again',
    launchFailure: `The folder of project shop, ${repo}, no longer exists. Give it its old name and place back, and running work goes on. To keep the new name, run crucible setup sync in the folder once no work runs: new work then starts there.` });
});
