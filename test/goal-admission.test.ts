import './require-harness.ts';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { asyncLocalStorage, type Context } from '@temporalio/activity';
import { Connection, WorkflowNotFoundError } from '@temporalio/client';
import { notifySlotChange, waitForActivityAdmission, waitForGoalAdmission, waitForSlotChange } from '../src/temporal/goal-admission.ts';
import { acquireGoalSlot } from '../src/temporal/goal-preparation.ts';
import { acquireSourceSlot, releaseSourceSlot } from '../src/temporal/source-slots.mjs';
import { CostLedger, costLedgerFile, normalizedCostState } from '../src/checks/cost-budget.ts';
import { GitDelivery } from '../src/project/git.ts';

test('six hours of machine pressure stays inside one activity with bounded retries', async () => {
  const sixHours = 6 * 60 * 60_000;
  let clock = 0, probes = 0;
  const delays: number[] = [];
  await waitForGoalAdmission(async () => {
    probes++;
    return clock >= sixHours;
  }, async milliseconds => {
    delays.push(milliseconds);
    clock += milliseconds;
  });
  assert.ok(probes < 1_100);
  assert.deepEqual(delays.slice(0, 4), [5_000, 10_000, 20_000, 20_000]);
  assert.equal(Math.max(...delays), 20_000);
});

test('slot releases wake admission before the next machine probe', async () => {
  let probes = 0;
  const waits: number[] = [];
  await waitForGoalAdmission(async () => ++probes === 3, async milliseconds => {
    waits.push(milliseconds);
    return true;
  });
  assert.deepEqual(waits, [5_000, 5_000]);
});

test('a release during the probe is retained and cancellation interrupts a pending wait',async()=>{
  const controller=new AbortController();
  await waitForSlotChange(async wait=>{
    notifySlotChange();
    assert.equal(await wait(300_000),true);
    const pending=wait(300_000);
    controller.abort(new Error('Activity stopped'));
    await assert.rejects(pending,/Activity stopped/);
  },controller.signal);
});

test('a waiter scheduled before isolation yields the main queue after its first refusal', async () => {
  let probes = 0, heartbeats = 0;
  const context = {
    info: { taskQueue: 'primary' }, cancellationSignal: new AbortController().signal,
    heartbeat: () => { heartbeats++; },
    client: { withAbortSignal: (_: AbortSignal, run: () => Promise<boolean>) => run() },
  } as unknown as Context;
  await assert.rejects(asyncLocalStorage.run(context, () => waitForActivityAdmission(async () => {
    probes++;
    return false;
  })), {message: 'Waiting for admission', nonRetryable: false, nextRetryDelay: '5 seconds'});
  assert.equal(probes, 1);
  assert.equal(heartbeats, 1);
});

const temporalBinding = { address: '127.0.0.1:7233', namespace: 'factory' };

async function goalSlots(t: TestContext) {
  const repo = mkdtempSync(join(tmpdir(), 'hf-goal-slots-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  await new GitDelivery().command(repo, 'init', '-b', 'main');
  const project = { id: 'test', repo, target: 'main', checks: [], concurrency: 1, parallelism: { maxParallelTickets: 1 } };
  function slot(workflowId: string, key = 'outcome') {
    const runId = randomUUID(), owner = `${workflowId}/${runId}/${key}`;
    return {
      workflowId, runId, owner,
      release: (attempt?: string) => releaseSourceSlot(project, undefined, owner, attempt),
      acquire: (attempt: string) => acquireSourceSlot(project, undefined, owner, undefined,
        { execution: {workflowId,runId,...temporalBinding}, attempt, isLive: async () => true }),
    };
  }
  return { project, slot };
}

test('a stale heartbeat cannot release a retry’s grant', async t => {
  const { project, slot } = await goalSlots(t);
  const first = slot('first'), second = slot('second');
  using database = new DatabaseSync(join(project.repo, '.git', 'herdr-factory-owner.sqlite'));
  database.exec(`CREATE TABLE temporal_outcome_slots (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL UNIQUE,route TEXT NOT NULL,
    capacity INTEGER,granted INTEGER NOT NULL CHECK(granted IN (0,1)),attempt TEXT,
    workflowId TEXT NOT NULL CHECK(length(workflowId)>0),runId TEXT NOT NULL CHECK(length(runId)>0))`);
  database.prepare(`INSERT INTO temporal_outcome_slots(owner,route,capacity,granted,attempt,workflowId,runId)
    VALUES (?,'null',1,1,'1',?,?)`).run(first.owner, first.workflowId, first.runId);
  assert.equal(await first.acquire('2'), true);
  assert.deepEqual({...database.prepare('SELECT address,namespace FROM temporal_outcome_slots WHERE owner=?').get(first.owner)}, temporalBinding);
  await first.release('1');
  assert.equal(await second.acquire('1'), false);
  assert.equal(await first.acquire('1'), false, 'the stale attempt cannot claim the retry’s row again');
  await first.release();
  assert.equal(await second.acquire('2'), true);
});

function goalManifest(project: {repo:string}, route?: object) {
  const path = join(project.repo, 'goal.json'), bytes = JSON.stringify({ project, route });
  writeFileSync(path, bytes);
  return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function goalActivity(manifest: ReturnType<typeof goalManifest>, slot: {workflowId:string;runId:string;owner:string},
  describe: (workflowId:string,runId:string)=>string, query?: (workflowId:string)=>unknown, binding = temporalBinding) {
  return async () => {
    const connection = Connection.lazy({ address: binding.address });
    const context = {
      info: { workflowExecution: {workflowId:slot.workflowId,runId:slot.runId}, workflowNamespace: binding.namespace,
        taskQueue: 'primary', activityId: '1', attempt: 1 },
      cancellationSignal: new AbortController().signal,
      heartbeat() {},
      client: {
        withAbortSignal: (_: AbortSignal, run: () => unknown) => run(),
        withDeadline: (_: number, run: () => unknown) => run(),
        workflow: { connection, options: { namespace: binding.namespace }, getHandle: (workflowId: string, runId: string) => ({
          describe: async () => ({ status: { name: describe(workflowId, runId) } }),
          query: async () => query?.(workflowId),
        }) },
      },
    } as unknown as Context;
    try { return await asyncLocalStorage.run(context, () => acquireGoalSlot(manifest, slot.owner, true)); }
    finally { await connection.close(); }
  };
}

function isRun(slot: {workflowId:string;runId:string}, workflowId: string, runId: string) {
  return workflowId === slot.workflowId && runId === slot.runId;
}

function describeRun(slot: {workflowId:string;runId:string}, status = 'RUNNING') {
  return (workflowId: string, runId: string) => isRun(slot, workflowId, runId) ? status : 'TERMINATED';
}

for (const binding of [{ ...temporalBinding, namespace: 'another-namespace' }, { ...temporalBinding, address: '127.0.0.1:8233' }]) {
  test(`a worker at ${binding.address}/${binding.namespace} keeps another binding's live grant`, async t => {
    const { project, slot } = await goalSlots(t);
    const first = slot('first'), next = slot('next'), manifest = goalManifest(project);
    assert.equal(await goalActivity(manifest, first, describeRun(first))(), true);
    const lookups: string[] = [];
    const acquire = goalActivity(manifest, next, (workflowId, runId) => {
      lookups.push(workflowId);
      if (isRun(next, workflowId, runId)) return 'RUNNING';
      throw new WorkflowNotFoundError('Workflow not found', workflowId, runId);
    }, workflowId => { lookups.push(workflowId); return { needs: { kind: 'decision' } }; }, binding);
    await assert.rejects(acquire(), { message: 'Waiting for admission' });
    assert.deepEqual(lookups, [next.workflowId]);
    using database = new DatabaseSync(join(project.repo, '.git', 'herdr-factory-owner.sqlite'));
    assert.equal(database.prepare('SELECT owner FROM temporal_outcome_slots WHERE granted=1').get()?.owner, first.owner);
  });
}

test('a workflow missing from the grant’s own address and namespace is reaped', async t => {
  const { project, slot } = await goalSlots(t);
  const first = slot('first'), next = slot('next'), manifest = goalManifest(project);
  assert.equal(await goalActivity(manifest, first, describeRun(first))(), true);
  const acquire = goalActivity(manifest, next, (workflowId, runId) => {
    if (isRun(next, workflowId, runId)) return 'RUNNING';
    assert.ok(isRun(first, workflowId, runId));
    throw new WorkflowNotFoundError('Workflow not found', workflowId, runId);
  });
  assert.equal(await acquire(), true);
  using database = new DatabaseSync(join(project.repo, '.git', 'herdr-factory-owner.sqlite'));
  assert.deepEqual(database.prepare('SELECT owner FROM temporal_outcome_slots ORDER BY sequence').all().map(row => row.owner), [next.owner]);
});

test('a grant left by a failed liveness check is reclaimed after the owning run terminates', async t => {
  const { project, slot } = await goalSlots(t);
  const stopped = slot('reused-goal'), next = slot(stopped.workflowId);
  const manifest = goalManifest(project);
  assert.equal(await stopped.acquire('0000000000000001:0000000001'), true);
  await assert.rejects(goalActivity(manifest, stopped, () => { throw Error('Temporal unavailable'); })(), /Temporal unavailable/);
  // The goal is terminated during retry backoff, so no activity releases the grant.
  assert.equal(await goalActivity(manifest, next, describeRun(next))(), true);
  using database = new DatabaseSync(join(project.repo, '.git', 'herdr-factory-owner.sqlite'));
  assert.deepEqual(database.prepare('SELECT owner FROM temporal_outcome_slots WHERE granted=1').all().map(row => row.owner), [next.owner]);
});

test('liveness verification failure cannot commit a new grant', async t => {
  const { project, slot } = await goalSlots(t);
  const owner = slot('owner');
  await owner.release();
  using database = new DatabaseSync(join(project.repo, '.git', 'herdr-factory-owner.sqlite'));
  await assert.rejects(goalActivity(goalManifest(project), owner, () => {
    assert.equal(database.prepare('SELECT owner FROM temporal_outcome_slots WHERE granted=1').get(), undefined);
    throw Error('Temporal unavailable');
  })(), /Temporal unavailable/);
  assert.equal(database.prepare('SELECT owner FROM temporal_outcome_slots WHERE granted=1').get(), undefined);
});

for (const status of ['RUNNING', 'PAUSED', 'UNKNOWN', 'lookup failure']) {
  test(`${status} preserves a grant and repeated admission reuses the observation`, async t => {
    const { project, slot } = await goalSlots(t);
    const first = slot('first'), next = slot('next');
    assert.equal(await first.acquire('1'), true);
    let lookups = 0;
    const acquire = goalActivity(goalManifest(project), next, (workflowId, runId) => {
      if (isRun(next, workflowId, runId)) return 'RUNNING';
      assert.deepEqual([workflowId, runId], [first.workflowId, first.runId]);
      lookups++;
      if (status === 'lookup failure') throw Error('Temporal unavailable');
      return status;
    });
    for (let probe = 0; probe < 2; probe++) await assert.rejects(acquire(), { message: 'Waiting for admission' });
    assert.equal(lookups, 1);
    using database = new DatabaseSync(join(project.repo, '.git', 'herdr-factory-owner.sqlite'));
    assert.deepEqual(database.prepare('SELECT owner FROM temporal_outcome_slots WHERE granted=1').all().map(row => row.owner), [first.owner]);
  });
}

for (const key of ['api/ui', '8b78c8f4-9a9f-4e4e-90f5-eaefc4860966/build', 'api/web/assets/build', 'plain']) {
  test(`admits a live goal with outcome key ${key}`, async t => {
    const { project, slot } = await goalSlots(t);
    const live = slot('goal/group/live', key);
    const observed: string[][] = [];
    assert.equal(await goalActivity(goalManifest(project), live, (workflowId, runId) => {
      observed.push([workflowId, runId]);
      return describeRun(live)(workflowId, runId);
    })(), true);
    assert.deepEqual(observed, [[live.workflowId, live.runId]]);
  });

  test(`reaps a terminated goal queued with outcome key ${key}`, async t => {
    const { project, slot } = await goalSlots(t);
    const first = slot('first'), queued = slot('goal/group/queued', key), next = slot('next');
    const manifest = goalManifest(project);
    assert.equal(await first.acquire('1'), true);
    await assert.rejects(goalActivity(manifest, queued, (workflowId, runId) =>
      isRun(queued, workflowId, runId) ? 'RUNNING' : describeRun(first)(workflowId, runId))(), { message: 'Waiting for admission' });
    await first.release();
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    let queuedStatus = 'RUNNING';
    const observed: string[][] = [];
    const acquire = goalActivity(manifest, next, (workflowId, runId) => {
      if (isRun(next, workflowId, runId)) return 'RUNNING';
      observed.push([workflowId, runId]);
      return describeRun(queued, queuedStatus)(workflowId, runId);
    });
    await assert.rejects(acquire(), { message: 'Waiting for admission' });
    queuedStatus = 'TERMINATED';
    t.mock.timers.tick(5_000);
    assert.equal(await acquire(), true);
    assert.deepEqual(observed, [[queued.workflowId, queued.runId], [queued.workflowId, queued.runId]]);
  });
}

test('a held outcome with a slash in its key gives up capacity', async t => {
  const { project, slot } = await goalSlots(t);
  const key = 'api/ui', held = slot('goal/group/held', key), next = slot('next');
  const manifest = goalManifest(project);
  assert.equal(await goalActivity(manifest, held, describeRun(held))(), true);
  const queries: string[] = [];
  assert.equal(await goalActivity(manifest, next, (workflowId, runId) =>
    isRun(next, workflowId, runId) ? 'RUNNING' : describeRun(held)(workflowId, runId), workflowId => {
    queries.push(workflowId);
    return { needs: { kind: 'decision' } };
  })(), true);
  assert.deepEqual(queries, [`${held.workflowId}/outcome/${key}`]);
});

test('a ticket that waits for a budget gives up its place to another request until it is re-checked', async t => {
  const { project, slot } = await goalSlots(t);
  const key = 'api/ui', held = slot('goal/group/held', key), next = slot('goal/group/next'), later = slot('goal/group/later');
  const route = { admission: 'temporal' as const, attempt: '1', state: join(project.repo, 'factory.sqlite') };
  const manifest = goalManifest(project, route), runs = [held, next, later];
  using database = new DatabaseSync(join(project.repo, '.git', 'herdr-factory-owner.sqlite'));
  database.exec('CREATE TABLE ownership (id INTEGER PRIMARY KEY CHECK(id=1),document TEXT NOT NULL)');
  database.prepare('INSERT INTO ownership VALUES (1,?)').run(JSON.stringify(route));
  const acquire = (item: typeof held) => goalActivity(manifest, item, (workflowId, runId) =>
    runs.some(run => isRun(run, workflowId, runId)) ? 'RUNNING' : 'TERMINATED');
  assert.equal(await acquire(held)(), true);
  await assert.rejects(acquire(next)(), { message: 'Waiting for admission' });

  const state = realpathSync.native(project.repo), policy = { goal: { tokens: 10 } };
  const scope = { state: normalizedCostState(state), project: 'test', repository: state, goal: 'held', ticket: key, role: 'developer' as const };
  const ledger = new CostLedger(costLedgerFile(state));
  t.after(() => ledger.close());
  ledger.admit('spent', scope, 'claude', policy);
  ledger.observe('spent', [{ input: 8, output: 4, cached: 0, cacheCreation: 0 }], policy);
  // The turn that the budget stops can belong to a child of the ticket's workflow.
  const wake = { workflowId: `${held.workflowId}/outcome/${key}/attempt/1`, runId: randomUUID(), invocationId: 'turn' };
  assert.equal(ledger.admit('turn', scope, 'claude', policy, undefined, true, wake).admitted, false);
  const sibling = { ...held, owner: `${held.workflowId}/${held.runId}/sibling` };
  await assert.rejects(acquire(sibling)(), { message: 'Waiting for admission' }, 'the same budget stop would hold its sibling too');
  database.exec('CREATE TABLE IF NOT EXISTS dispatch_slots (owner TEXT PRIMARY KEY,kind TEXT NOT NULL,ticket TEXT NOT NULL,at INTEGER NOT NULL)');
  database.prepare("INSERT INTO dispatch_slots VALUES ('check','local',?,1)").run(`${held.workflowId}/outcome/${key}`);
  await assert.rejects(acquire(next)(), { message: 'Waiting for admission' }, 'its checks still run');
  database.exec('DELETE FROM dispatch_slots');
  assert.equal(await acquire(next)(), true, 'another request starts while the first waits for its budget, also when a sibling of the first queued before it');

  await releaseSourceSlot(project, route, next.owner);
  ledger.recheckHolds(scope.state, scope.goal, key);
  await assert.rejects(acquire(later)(), { message: 'Waiting for admission' }, 'a re-checked ticket counts again');
  await releaseSourceSlot(project, route, held.owner);
  await assert.rejects(acquire(later)(), { message: 'Waiting for admission' }, 'the sibling queued first');
  assert.equal(await acquire(sibling)(), true);
});

test('migration clears legacy grants and waiters before admitting a fresh goal at concurrency one', async t => {
  const { project, slot } = await goalSlots(t);
  const held = slot('legacy-held', 'plain'), queued = slot('legacy-queued'), next = slot('next');
  const path = join(project.repo, '.git', 'herdr-factory-owner.sqlite');
  using database = new DatabaseSync(path);
  database.exec(`CREATE TABLE temporal_outcome_slots (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL UNIQUE,route TEXT NOT NULL,
    capacity INTEGER,granted INTEGER NOT NULL CHECK(granted IN (0,1)))`);
  const insert = database.prepare("INSERT INTO temporal_outcome_slots(owner,route,capacity,granted) VALUES (?,'null',1,?)");
  insert.run(queued.owner, 0);
  insert.run(held.owner, 1);
  const log = t.mock.method(console, 'info', () => {});
  const manifest = goalManifest(project);
  await assert.rejects(goalActivity(manifest, next, () => { throw Error('Temporal unavailable'); })(), /Temporal unavailable/);
  assert.equal(log.mock.callCount(), 0);
  assert.deepEqual(database.prepare('SELECT owner FROM temporal_outcome_slots ORDER BY sequence').all().map(row => row.owner),
    [queued.owner, held.owner]);
  const acquire = goalActivity(manifest, next, describeRun(next));
  assert.equal(await acquire(), true);
  assert.equal(await acquire(), true);
  assert.deepEqual(database.prepare('SELECT owner FROM temporal_outcome_slots').all().map(row => row.owner), [next.owner]);
  assert.equal(log.mock.callCount(), 1);
  assert.match(String(log.mock.calls[0]!.arguments[0]), /removed 2 legacy source slots/i);
  assert.throws(() => database.exec("INSERT INTO temporal_outcome_slots(owner,route,granted) VALUES ('missing','null',0)"), /NOT NULL/i);
});

test('migration keeps identified rows and a live legacy grant admits its plain-key sibling', async t => {
  const { project, slot } = await goalSlots(t);
  const held = slot('goal/group/live', 'plain'), sibling = { ...held, owner: `${held.workflowId}/${held.runId}/sibling` };
  const dead = slot('dead'), identified = slot('identified');
  using database = new DatabaseSync(join(project.repo, '.git', 'herdr-factory-owner.sqlite'));
  database.exec(`CREATE TABLE temporal_outcome_slots (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL UNIQUE,route TEXT NOT NULL,
    capacity INTEGER,granted INTEGER NOT NULL CHECK(granted IN (0,1)),attempt TEXT,workflowId TEXT,runId TEXT)`);
  const insert = database.prepare(`INSERT INTO temporal_outcome_slots(owner,route,capacity,granted,attempt,workflowId,runId)
    VALUES (?,'null',1,?,?,?,?)`);
  insert.run(held.owner, 1, null, null, null);
  insert.run(dead.owner, 0, null, dead.workflowId, null);
  insert.run(identified.owner, 0, 'retained-attempt', identified.workflowId, identified.runId);
  const manifest = goalManifest(project), observed: string[][] = [];
  const acquire = goalActivity(manifest, sibling, (workflowId, runId) => {
    observed.push([workflowId, runId]);
    return workflowId === identified.workflowId ? 'RUNNING' : describeRun(held, 'PAUSED')(workflowId, runId);
  }, workflowId => workflowId === `${held.workflowId}/outcome/plain` ? { needs: { kind: 'decision' } } : undefined);
  await assert.rejects(acquire(), { message: 'Waiting for admission' });
  assert.deepEqual(observed, [[held.workflowId, held.runId], [dead.workflowId, dead.runId], [identified.workflowId, identified.runId]]);
  assert.deepEqual(database.prepare('SELECT sequence,owner,granted,attempt,workflowId,runId,address,namespace FROM temporal_outcome_slots WHERE sequence<4')
    .all().map(row => ({...row})), [
    {sequence:1, owner:held.owner, granted:1, attempt:null, workflowId:held.workflowId, runId:held.runId, ...temporalBinding},
    {sequence:3, owner:identified.owner, granted:0, attempt:'retained-attempt', workflowId:identified.workflowId, runId:identified.runId, ...temporalBinding},
  ]);
  await identified.release();
  assert.equal(await acquire(), true);
});
