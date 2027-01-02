import './require-harness.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { test } from 'node:test';
import { acquireSourceSlot, releaseSourceSlot, type SourceSlot } from '../src/temporal/source-slots.mjs';
import { readParallelism, ticketAdmission } from '../src/runtime/machine-probe.ts';
import { GB } from '../src/runtime/parallelism.ts';
import { asyncLocalStorage, type Context } from '@temporalio/activity';
import { Connection } from '@temporalio/client';
import { admitGoalSlot } from '../src/temporal/goal-preparation.ts';
import { admitDispatch, releaseDispatch } from '../src/temporal/dispatch-slots.mjs';
import { goalView, type GoalFacts } from '../src/dashboard/dashboard-model.ts';

test('the machine limit queues tickets in order; the retired machine lease setting creates no lease store', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-machine-slots-')), repo = join(root, 'repo');
  const leaseDirectory = join(root, 'machine-leases');
  const previous = process.env;
  t.after(() => {process.env = previous;});
  process.env = {...previous,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:leaseDirectory,CRUCIBLE_MACHINE_LEASES:'1'};
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore', windowsHide: true });
  const project = { id: 'p', repo, target: 'main', checks: [] };
  const machine = { cores: 2, totalMemory: 8 * GB, freeMemory: 4 * GB, cpu: 0.2, at: Date.now() };
  const decisions: number[] = [];
  const admission = (granted: SourceSlot[], queued: number) => {
    const decided = ticketAdmission('auto', { tickets: granted.length, agents: granted.length, local: 0 }, queued, { state: root, project: 'p' }, machine);
    decisions.push(decided.limit);
    return {...decided,held:0};
  };
  const acquire = (owner: string) => acquireSourceSlot(project, undefined, owner, admission,
    { execution: { workflowId: owner, runId: owner, address: '127.0.0.1:7233', namespace: 'default' }, isLive: async () => true });
  assert.equal(await acquire('a'), true);
  assert.equal(await acquire('b'), false, 'two cores run one ticket at a time');
  assert.equal(await acquire('c'), false);
  const record = readParallelism(root, 'p')!;
  assert.equal(record.queued, 2);
  assert.match(record.line, /^Parallelism auto: 1 ticket running · 2 queued \(CPU 20%\)$/);
  assert.match(record.limits.reason, /^auto; 2 cores/);
  assert.equal(await acquire('c'), false, 'the queue keeps its order');
  await releaseSourceSlot(project, undefined, 'a');
  assert.equal(await acquire('b'), true);
  assert.ok(decisions.every(limit => limit === 1));
  assert.equal(existsSync(leaseDirectory), false, 'admission must leave the account lease directory absent');
});

test('a ticket that only waits for its cloud Developer leaves the machine to the next ticket, until its checks start here (#1250)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-cloud-slots-')), repo = join(root, 'repo');
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore', windowsHide: true });
  const connection = Connection.lazy({ address: '127.0.0.1:7233' });
  t.after(() => connection.close());
  const runId = '00000000-0000-4000-8000-000000000001';
  const client = { withDeadline: (_: number, run: () => Promise<unknown>) => run(), workflow: { connection, options: { namespace: 'default' },
    getHandle: () => ({ describe: async () => ({ status: { name: 'RUNNING' } }), query: async () => ({}) }) } };
  const context = { client, info: { workflowExecution: { workflowId: 'goal', runId }, workflowNamespace: 'default' } } as unknown as Context;
  const project = { id: 'p', repo, target: 'main', checks: [] };
  const machine = { cores: 2, totalMemory: 8 * GB, freeMemory: 4 * GB, cpu: 0.2, at: Date.now() };
  const admit = (key: string) => asyncLocalStorage.run(context, () => admitGoalSlot(project, undefined, `goal/${runId}/${key}`, undefined, () => machine));
  const slot = (key: string, name: string) => ({ repo, ticket: `goal/outcome/${key}`, owner: `goal/outcome/${key}/${name}`, sample: machine, maxRemote: 2 });
  assert.equal(await admit('a'), true);
  assert.equal(await admit('b'), false, 'two cores run one ticket at a time');
  await admitDispatch({ ...slot('a', 'developer'), kind: 'remote' });
  assert.equal(await admit('b'), true, 'nothing of the first ticket runs on this machine');
  await admitDispatch({ ...slot('b', 'developer'), kind: 'remote' });
  await releaseDispatch(slot('a', 'developer'));
  assert.equal(await admit('c'), false, 'the first ticket is back for its checks');
  await admitDispatch({ ...slot('a', 'check'), kind: 'local' });
  assert.equal(await admit('c'), false);
});

test('a ticket the owner paused leaves the machine to the next one once nothing of it runs (portal fault 428)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-paused-slots-')), repo = join(root, 'repo');
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore', windowsHide: true });
  const connection = Connection.lazy({ address: '127.0.0.1:7233' });
  t.after(() => connection.close());
  const runId = '00000000-0000-4000-8000-000000000001', phases: Record<string, string | undefined> = { 'goal/outcome/a': 'Running' };
  const client = { withDeadline: (_: number, run: () => Promise<unknown>) => run(), workflow: { connection, options: { namespace: 'default' },
    getHandle: (id: string) => ({ describe: async () => ({ status: { name: 'RUNNING' } }),
      query: async (name: string) => { if (!phases[id]) throw Error('not launched'); return name === 'controlState' ? { phase: phases[id] } : {}; } }) } };
  const context = { client, info: { workflowExecution: { workflowId: 'goal', runId }, workflowNamespace: 'default' } } as unknown as Context;
  const project = { id: 'p', repo, target: 'main', checks: [] };
  const machine = { cores: 2, totalMemory: 8 * GB, freeMemory: 4 * GB, cpu: 0.2, at: Date.now() };
  const admit = (key: string) => asyncLocalStorage.run(context, () => admitGoalSlot(project, undefined, `goal/${runId}/${key}`, undefined, () => machine));
  assert.equal(await admit('a'), true);
  assert.equal(await admit('b'), false);
  phases['goal/outcome/a'] = 'Pausing';
  assert.equal(await admit('b'), false, 'its agent is still being stopped');
  phases['goal/outcome/a'] = 'Paused';
  assert.equal(await admit('b'), true, 'nothing of the paused ticket runs');
  phases['goal/outcome/b'] = 'Running';
  phases['goal/outcome/a'] = 'Running';
  assert.equal(await admit('c'), false, 'both count again');
  // A request that was paused before it launched its ticket has no ticket workflow to ask.
  phases['goal/outcome/b'] = undefined;
  phases['goal/outcome/a'] = undefined;
  phases.goal = 'Paused';
  assert.equal(await admit('c'), true);
});

test('a ticket whose hosted build ended and waits for the owner leaves the machine to the next one (#1276)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-ended-ci-slots-')), repo = join(root, 'repo');
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore', windowsHide: true });
  const connection = Connection.lazy({ address: '127.0.0.1:7233' });
  t.after(() => connection.close());
  const runId = '00000000-0000-4000-8000-000000000001';
  let events: { stage: string; ci?: { state?: string } }[] = [{ stage: 'Waiting for CI', ci: { state: 'running' } }];
  const client = { withDeadline: (_: number, run: () => Promise<unknown>) => run(), workflow: { connection, options: { namespace: 'default' },
    getHandle: () => ({ describe: async () => ({ status: { name: 'RUNNING' } }), query: async () => ({ events }) }) } };
  const context = { client, info: { workflowExecution: { workflowId: 'goal', runId }, workflowNamespace: 'default' } } as unknown as Context;
  const project = { id: 'p', repo, target: 'main', checks: [] };
  const machine = { cores: 2, totalMemory: 8 * GB, freeMemory: 4 * GB, cpu: 0.2, at: Date.now() };
  const admit = (key: string) => asyncLocalStorage.run(context, () => admitGoalSlot(project, undefined, `goal/${runId}/${key}`, undefined, () => machine));
  assert.equal(await admit('a'), true);
  assert.equal(await admit('b'), false, 'its build runs');
  // A poll without an answer says nothing about the run.
  events = [{ stage: 'Waiting for CI', ci: { state: 'ended' } }, { stage: 'Waiting for CI', ci: {} }];
  assert.equal(await admit('b'), true);
});

test('a ticket held by the machine limit says so instead of "Waiting to start"', () => {
  const facts: GoalFacts = { id: 'g', project: 'p', projectName: 'p', title: 'Two fixes', target: 'main', pending: false, noWork: false, turns: [], tickets: [],
    admitted: true, status: 'RUNNING', startedAt: new Date().toISOString(),
    outcomes: [{ key: 'a', title: 'First', dependencies: [], events: [{ stage: 'Working', directory: 'a/developer', at: new Date().toISOString() }], started: true, repairs: [] },
      { key: 'b', title: 'Second', dependencies: [], events: [], repairs: [], queued: 'machine limit' }] };
  assert.equal(goalView(facts).outcomes[1]!.step, 'Queued: machine limit');
});

test('queued tickets stay eligible in order under sustained pressure, also with the retired settings and pauses of 1.5.0', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-step-down-off-')), repo = join(root, 'repo');
  const previous = process.env;
  t.after(() => {process.env = previous;});
  process.env = {...previous,CRUCIBLE_MACHINE_LEASES:'1',CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(root,'machine-leases')};
  execFileSync('git', ['init', '-b', 'main', repo], {stdio:'ignore',windowsHide:true});
  const project = {id:'off',repo,target:'main',checks:[],concurrency:1};
  const parallelism = {maxParallelTickets:1,stepDownAfterSeconds:1};
  const now = Date.now(), sample = {cores:4,totalMemory:16*GB,freeMemory:1.5*GB,cpu:0.99,at:now};
  t.mock.timers.enable({apis:['Date'],now});
  const acquire = (owner:string) => acquireSourceSlot(project,undefined,owner,(granted,queued)=>({held:0,
    ...ticketAdmission(parallelism,{tickets:granted.length,agents:granted.length,local:0},queued,{state:root,project:project.id},sample)}),
  {execution:{workflowId:owner,runId:owner,address:'127.0.0.1:7233',namespace:'default'},isLive:async()=>true});
  assert.equal(await acquire('running'),true);
  assert.equal(await acquire('oldest'),false);
  // 1.5.0 with machine leases on added this column and marked the ticket that it had paused.
  using slots = new DatabaseSync(join(repo,'.git','herdr-factory-owner.sqlite'));
  slots.exec("ALTER TABLE temporal_outcome_slots ADD COLUMN pausedAt TEXT; UPDATE temporal_outcome_slots SET pausedAt='2026-12-01T00:00:00.000Z' WHERE granted=0");
  sample.at += 62_000;
  t.mock.timers.setTime(sample.at);
  assert.equal(await acquire('newest'),false);
  const scheduled = readParallelism(root,project.id);
  assert.equal(scheduled?.limits.mode,'hold');
  assert.equal(scheduled?.limits.tickets,1);
  await releaseSourceSlot(project,undefined,'running');
  assert.equal(await acquire('newest'),false);
  assert.equal(await acquire('oldest'),true);
  await releaseSourceSlot(project,undefined,'oldest');
  assert.equal(await acquire('newest'),true,'the newest ticket stayed eligible');
});

test('the dashboard skips a scheduler record that 1.5.0 wrote with machine leases on', () => {
  const state = mkdtempSync(join(tmpdir(), 'hf-old-parallelism-'));
  mkdirSync(join(state,'parallelism'));
  const write = (extra: object) => writeFileSync(join(state,'parallelism','p.json'), JSON.stringify({at:new Date().toISOString(),project:'p',line:'line',queued:0,load:{},...extra}));
  write({load:{leases:{local:1}}});
  assert.equal(readParallelism(state,'p'),undefined);
  write({paused:[{owner:'a',at:'2026-12-01T00:00:00.000Z'}]});
  assert.equal(readParallelism(state,'p'),undefined);
  write({});
  assert.equal(readParallelism(state,'p')?.line,'line');
});
