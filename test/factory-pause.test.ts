import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {FactoryPausedError, factoryPauseFile, factoryPausedLine, pauseFactory, noteGoalPause, readFactoryPause, resumeFactory, type FactoryHost, type OnceOnlyStep} from '../src/work/factory-pause.ts';
import {Connection} from '@temporalio/client';
import {FactoryStore} from '../src/store.ts';
import {formatCaseBlock} from '../src/checks/closed-cases.ts';
import {recoverPlanningTurns} from '../src/temporal/planning-recovery.ts';
import {activeWorkerIntake, requestTemporalControl} from '../src/work/temporal-assignment-status.ts';
import {retireIntake} from '../src/work/intake-workflow.ts';
import {unissuedPlanningTurns} from '../src/work/unissued-planning-turns.ts';
import {noWorkerLines,recoverMissingWorker} from '../src/runtime/worker-supervision.ts';
import {factoryTaskQueue} from '../src/runtime/worker-queue.ts';
import {workerInstallation} from '../src/worker-ownership.ts';
import {settleAll} from '../src/work/temporal-rpc.ts';
import {canonicalPath} from '../src/platform/path-identity.ts';

function fixture() {
  const state = mkdtempSync(join(tmpdir(), 'factory-pause-'));
  const goals = new Map([['a', {paused: false}], ['b', {paused: false}], ['owner', {paused: true}]]);
  const schedules = new Map([['daily', false], ['old', true]]);
  const listeners = new Map([['agent', false]]);
  const calls: string[] = [], lines: string[] = [];
  let clock = Date.parse('2026-12-15T09:00:00Z'), running = true, autostart = true;
  const steps: OnceOnlyStep[][] = [];
  const host: FactoryHost = {
    state, actor: 'owner', now: () => new Date(clock), sleep: async ms => { clock += ms; }, print: line => lines.push(line),
    goals: async () => [...goals].map(([intake, g]) => ({state, intake, pausedByUser: g.paused})),
    pauseGoal: async goal => { calls.push('pause ' + goal.intake); goals.get(goal.intake)!.paused = true; },
    resumeGoal: async goal => { calls.push('resume ' + goal.intake); goals.get(goal.intake)!.paused = false; },
    onceOnly: async () => steps.shift() ?? [],
    schedules: () => [...schedules].map(([name, paused]) => ({name, paused})),
    setSchedule: (name, paused) => { calls.push(`schedule ${name} ${paused}`); schedules.set(name, paused); },
    listeners: () => [...listeners].map(([name, paused]) => ({name, paused})),
    setListener: (name, paused) => { calls.push(`listener ${name} ${paused}`); listeners.set(name, paused); },
    stopProcesses: async () => { const was = running; running = false; calls.push('stop'); return was ? ['worker', 'dashboard'] : []; },
    startProcesses: async () => { const was = running; running = true; calls.push('start'); return was ? [] : ['dashboard', 'worker']; },
    setAutostart: async enabled => { const changed = autostart !== enabled; autostart = enabled; calls.push('autostart ' + enabled); return changed ? ['task'] : []; },
  };
  return {state, host, goals, schedules, calls, lines, steps, clock: () => clock, cleanup: () => rmSync(state, {recursive: true, force: true})};
}

test('pause records, pauses only running goals, stops everything; resume restores only what pause paused (#60)', async t => {
  const f = fixture(); t.after(f.cleanup);
  const first = await pauseFactory(f.host, {timeoutMs: 60_000});
  assert.equal(first.status, 'paused');
  const record = readFactoryPause(f.state)!;
  assert.deepEqual(record.goals.map(goal => goal.intake).sort(), ['a', 'b']);
  assert.equal(record.since, '2026-12-15T09:00:00.000Z');
  assert.equal(JSON.parse(readFileSync(factoryPauseFile(f.state), 'utf8')).since, record.since);
  assert.equal(record.phase, 'paused');
  assert.deepEqual(record.schedules, ['daily']);
  assert.equal(factoryPausedLine(record), 'Crucible paused since 2026-12-15T09:00:00.000Z by owner');
  // Autostart is disabled before processes stop, and goals are paused before the worker stops.
  assert.ok(f.calls.indexOf('autostart false') < f.calls.indexOf('stop'));
  assert.ok(f.calls.indexOf('pause a') < f.calls.indexOf('stop'));

  const second = await pauseFactory(f.host, {timeoutMs: 60_000});
  assert.equal(second.status, 'already-paused');
  assert.equal(readFactoryPause(f.state)!.since, record.since);
  assert.equal(f.calls.filter(call => call === 'pause a').length, 1);

  const resumed = await resumeFactory(f.host);
  assert.equal(resumed.status, 'resumed');
  assert.deepEqual([...f.goals].map(([id, g]) => [id, g.paused]), [['a', false], ['b', false], ['owner', true]]);
  assert.equal(f.schedules.get('daily'), false);
  assert.equal(f.schedules.get('old'), true);
  assert.ok(!existsSync(factoryPauseFile(f.state)));
  assert.ok(f.calls.indexOf('start') < f.calls.indexOf('resume a'), 'the worker starts before goals resume');
  assert.equal((await resumeFactory(f.host)).status, 'not-paused');
});

test('pause waits for a once-only step by name, and refuses to stop anything past the timeout (#60)', async t => {
  const f = fixture(); t.after(f.cleanup);
  f.steps.push([{intake: 'a', title: 'Goal A', step: 'deliver'}], [{intake: 'a', title: 'Goal A', step: 'deliver'}], []);
  const done = await pauseFactory(f.host, {timeoutMs: 60_000, pollMs: 1_000});
  assert.deepEqual(done.waitedFor, ['deliver for "Goal A" (a)']);
  assert.equal(f.lines.filter(line => /Waiting for deliver for "Goal A"/.test(line)).length, 1);

  const g = fixture(); t.after(g.cleanup);
  for (let i = 0; i < 20; i++) g.steps.push([{intake: 'b', step: 'merge'}]);
  await assert.rejects(pauseFactory(g.host, {timeoutMs: 3_000, pollMs: 1_000}), /merge for b.*Nothing was stopped/s);
  assert.ok(!g.calls.includes('stop'));
  assert.equal(readFactoryPause(g.state)!.phase, 'pausing');
  // A crash here leaves a record; resume restores the goals that were paused.
  await resumeFactory(g.host);
  assert.equal(g.goals.get('a')!.paused, false);
  assert.equal(g.goals.get('owner')!.paused, true);
});

test('a second pause stops a worker that runs although the record says paused (rehearsal fault 88)', async t => {
  const f = fixture(); t.after(f.cleanup);
  await pauseFactory(f.host, {timeoutMs: 60_000});
  await f.host.startProcesses(); // A worker is up again, as after a resume that stopped half way.
  const again = await pauseFactory(f.host, {timeoutMs: 60_000});
  assert.equal(again.status, 'paused');
  assert.equal(f.calls.filter(call => call === 'stop').length, 2);
});

test('while paused no worker is started, also by a start already under way, and the supervisor does not try (rehearsal fault 88)', async t => {
  const {FactoryStore} = await import('../src/store.ts');
  const {ensureStateWorker} = await import(new URL('../src/temporal/worker-startup.mjs', import.meta.url).href) as
    {ensureStateWorker(store: unknown, state: string, options: object): Promise<unknown>};
  const {recoverMissingWorker} = await import('../src/runtime/worker-supervision.ts');
  const {lockWorkerStartup} = await import('../src/worker-ownership.ts');
  const {writeFactoryPause, FactoryPausedError} = await import('../src/work/factory-pause.ts');
  const {workerEvents} = await import('../src/runtime/worker-log.ts');
  const state = mkdtempSync(join(tmpdir(), 'factory-pause-gate-'));
  const store = new FactoryStore(join(state, 'factory.sqlite'));
  t.after(() => { store.close(); rmSync(state, {recursive: true, force: true}); });
  // A port nothing listens on: a start that got past the gate would fail there with another error.
  const options = {environment: {HERDR_TEMPORAL_ADDRESS: '127.0.0.1:1', HERDR_TEMPORAL_NAMESPACE: 'default'}};
  const gate = (await lockWorkerStartup(state))!;
  const underWay = ensureStateWorker(store, state, options);
  writeFactoryPause(state, {version: 1, since: new Date().toISOString(), by: 'owner', phase: 'pausing', goals: [], schedules: [],
    listeners: [], stopped: [], autostart: [], states: [state]});
  gate.close();
  await assert.rejects(underWay, FactoryPausedError);
  assert.equal(await recoverMissingWorker(store, state, 'a-goal'), undefined);
  assert.deepEqual(workerEvents(state).filter(event => event.event === 'restart'), []);
  // resume's own start passes the gate and only then needs Temporal.
  await assert.rejects(ensureStateWorker(store, state, {...options, resuming: true}), error => !(error instanceof FactoryPausedError));
});

/** A store with one project on a Temporal route, and the worker's recovery pass with a Temporal that answers nothing. */
function keptFixture(t: TestContext) {
  const state = mkdtempSync(join(tmpdir(), 'factory-pause-kept-'));
  const repo = join(state, 'repo');
  execFileSync('git', ['init', '-b', 'main', repo], {stdio: 'ignore'});
  execFileSync('git', ['-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'Start'], {stdio: 'ignore'});
  const store = new FactoryStore(join(state, 'factory.sqlite'));
  t.after(() => { store.close(); rmSync(state, {recursive: true, force: true}); });
  store.registerProject({id: 'sample', repo, target: 'main', checks: []});
  assert.deepEqual(store.fenceDrainedRepository(repo, 'kept'), []);
  assert.deepEqual(store.selectTemporalRoute(repo, 'kept'), []);
  t.mock.method(console, 'warn', () => {});
  const binding = {address: '127.0.0.1:1', taskQueue: 'kept'}, client = {options: {namespace: 'default'}} as never;
  const notifications = {state, reported: new Map<string, number>(), startTried: new Map<string, number>(), keptTried: new Map<string, number>()};
  const recover = () => recoverPlanningTurns(store, client, binding, new AbortController().signal, notifications, Date.now());
  /** A request filed during a pause that began two hours before the resume. */
  const kept = () => {
    const intake = store.createIntake('sample', 'Use JSON.');
    return store.updateIntake(intake.id, intake.revision, {waitsForResume: true});
  };
  /** A worker that starts anew remembers no try. */
  const forget = () => { notifications.keptTried.clear(); notifications.startTried.clear(); };
  return {state, repo, store, recover, kept, forget};
}

const minute = 60_000;

test('a start kept during a pause keeps the worker permissions it was given', async t => {
  const f = keptFixture(t), planned = f.kept();
  const ready = f.store.updateIntake(planned.id, planned.revision, {pending: false, ready: true, start: true,
    brief: {outcome: 'Use JSON.\n\n' + formatCaseBlock([{id: 'json', text: 'The answer is JSON.'}]), acceptance: ['The answer is JSON.'], dependencies: []}});
  const {delegateTemporalIntake} = await import(new URL('../src/temporal/delegate-intake.mjs', import.meta.url).href) as {delegateTemporalIntake(...args: unknown[]): Promise<unknown>};
  await delegateTemporalIntake(f.store, f.state, ready.id, ready.revision, () => { throw new FactoryPausedError(); }, undefined, false);
  const stored = f.store.intake(ready.id);
  assert.deepEqual([stored.waitsForResume, stored.keptYolo], [true, false]);
  // A plan that comes back to the owner starts anew, without the old permissions.
  assert.equal(f.store.updateIntake(stored.id, stored.revision, {start: false}).keptYolo, undefined);
});

test('an approved start kept during a pause that cannot start ends with a reason, counted from the resume', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2026-12-15T09:00:00Z')});
  const f = keptFixture(t), planned = f.kept(), resumed = Date.now();
  f.store.updateIntake(planned.id, planned.revision, {pending: false, ready: true, start: true, waitsForResume: true, deliveryStartAt: resumed - 120 * minute,
    brief: {outcome: 'Use JSON.\n\n' + formatCaseBlock([{id: 'json', text: 'The answer is JSON.'}]), acceptance: ['The answer is JSON.'], dependencies: []}});
  // Every attempt fails where the workflow would be started.
  t.mock.method(Connection, 'lazy', () => { throw Error('The start was refused.'); });
  await f.recover();
  const first = f.store.intake(planned.id);
  assert.deepEqual([first.waitsForResume, first.deliveryStartAt, first.deliveryStartFailure], [undefined, resumed, undefined],
    'the pause does not count against the start');
  // Two waiting windows, as for every approved start: the second try gets one of its own.
  for (let passed = 1; passed <= 100; passed++) { t.mock.timers.tick(minute); await f.recover(); }
  assert.match(f.store.intake(planned.id).deliveryStartFailure!, /The start was refused/);
});

test('a planning turn kept during a pause that cannot start fails after five minutes and says why', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2026-12-15T09:00:00Z')});
  const f = keptFixture(t), turn = f.kept();
  await f.recover();
  // No worker for ten minutes: the turn is not failed for that, not by the dashboard either.
  f.forget();
  const dashboard = unissuedPlanningTurns(f.state);
  for (let passed = 0; passed < 10; passed++) { t.mock.timers.tick(minute); assert.deepEqual(dashboard([{id: turn.id, state: 'planning'}]), []); }
  for (let passed = 0; passed < 5; passed++) { await f.recover(); t.mock.timers.tick(minute); }
  const waiting = f.store.intake(turn.id);
  assert.deepEqual([waiting.pending, waiting.waitsForResume, waiting.resumedAt], [true, undefined, Date.parse('2026-12-15T09:00:00Z')]);
  await f.recover();
  const failed = f.store.intake(turn.id);
  assert.equal(failed.pending, false);
  assert.match(failed.lastError!, /could not start after crucible resume: .+Reply again/);
});

test('discard and cancel call off a planning turn kept during a pause, and the resumed worker does not start it', async t => {
  const f = keptFixture(t);
  for (const callOff of [
    async (id: string) => assert.deepEqual(await retireIntake(f.store, f.store.intake(id), 'discard'), {ok: true, message: 'Draft discarded.'}),
    async (id: string) => assert.equal((await requestTemporalControl(f.store, id, '127.0.0.1:1', {kind: 'cancel', by: 'owner'}) as {status: string}).status,
      'cancelled'),
  ]) {
    const turn = f.kept();
    // The resumed worker has recorded the turn and not yet claimed its start.
    const admission = f.store.recordTemporalAdmission(turn.id, {revision: turn.revision, address: '127.0.0.1:1', namespace: 'default', taskQueue: 'kept',
      workflowType: 'intakeTurnWorkflow', fingerprint: 'f'});
    await callOff(turn.id);
    const gone = f.store.intake(turn.id);
    assert.deepEqual([gone.pending, gone.waitsForResume, gone.temporalTurn, !!gone.dashboardDismissedAt], [false, undefined, undefined, true]);
    assert.equal(f.store.claimTemporalStart(turn.id, admission.workflowId), false);
    await f.recover();
    assert.equal(f.store.intake(turn.id).revision, gone.revision, 'nothing takes it up again');
  }
  // A start the worker already claimed is no longer one to discard here.
  const claimed = f.kept();
  const admission = f.store.recordTemporalAdmission(claimed.id, {revision: claimed.revision, address: '127.0.0.1:1', namespace: 'default', taskQueue: 'kept',
    workflowType: 'intakeTurnWorkflow', fingerprint: 'f'});
  assert.equal(f.store.claimTemporalStart(claimed.id, admission.workflowId), true);
  assert.equal((await retireIntake(f.store, f.store.intake(claimed.id), 'discard')).ok, false);
});

test('a kept request is work for a worker, and a new reply to it is no longer the worker\'s to start', async t => {
  const f = keptFixture(t);
  assert.equal(await activeWorkerIntake(f.store, []), undefined);
  const turn = f.kept();
  assert.equal(await activeWorkerIntake(f.store, []), turn.id);
  // The supervisor's restart accepts it: it goes past the check for a recovery route.
  const release = f.store.claimRunner({address: '127.0.0.1:1', namespace: 'default', taskQueue: factoryTaskQueue(canonicalPath(f.store.filename)), identity: 'test'},
    canonicalPath(workerInstallation));
  release();
  assert.doesNotMatch(await recoverMissingWorker(f.store, f.state, turn.id) ?? '', /no longer has a recovery route/);
  // The worker that the restart started may have stamped its first try on the request already.
  const settled = f.store.updateIntake(turn.id, f.store.intake(turn.id).revision, {pending: false, messages: [...turn.messages, {role: 'assistant', content: 'Which format?'}]});
  const replied = f.store.updateIntake(turn.id, settled.revision, {waitsForResume: true});
  assert.equal(f.store.requestIntakeMessage(turn.id, 'JSON.').waitsForResume, undefined);
  assert.ok(replied.waitsForResume);
});

test('a goal pause that cannot be noted does not report the pause as failed', t => {
  const f = fixture(); t.after(f.cleanup);
  const warned = t.mock.method(console, 'warn', () => {});
  mkdirSync(join(f.state, 'goal-pauses.json'));
  noteGoalPause(f.state, 'a', 'owner');
  assert.equal(warned.mock.callCount(), 1);
});

test('resume after an unplanned shutdown with no record only starts the Factory (#60)', async t => {
  const f = fixture(); t.after(f.cleanup);
  const result = await resumeFactory(f.host);
  assert.equal(result.status, 'not-paused');
  assert.equal(f.goals.get('owner')!.paused, true);
  writeFileSync(factoryPauseFile(f.state), '{broken');
  assert.equal(readFactoryPause(f.state)!.phase, 'pausing', 'a torn record still counts as paused');
});

test('queue controls pause and resume schedules and superagent listeners through the real watcher queue, and doctor reports the pause (#60)', async t => {
  const {randomUUID} = await import('node:crypto');
  const {WatchQueue} = await import('../src/superagent/watch-queue.ts');
  const {hashSuperagentToken} = await import('../src/superagent/superagent-queue.ts');
  const {queueControls} = await import('../src/install/factory-pause-host.ts');
  const {pausedDoctorRows} = await import('../src/work/factory-pause.ts');
  const {limits} = await import('./superagent-fixture.ts');
  const state = mkdtempSync(join(tmpdir(), 'factory-pause-queue-'));
  t.after(() => rmSync(state, {recursive: true, force: true}));
  const queue = new WatchQueue(state);
  try {
    queue.installSuperagent({name: 'lookout', tool: 'codex', tokenHash: hashSuperagentToken('x'), credential: randomUUID(),
      ...limits, events: ['needs-owner']}, Date.now());
    queue.superagents.addSchedule({name: 'health', registration: 'lookout', cron: '*/5 * * * *'}, Date.now());
  } finally { queue.close(); }
  const control = queueControls(state, 'owner');
  assert.deepEqual(control.schedules(), [{name: 'health', paused: false}]);
  assert.deepEqual(control.listeners(), [{name: 'lookout', paused: false}]);
  control.setSchedule('health', true);
  control.setListener('lookout', true);
  assert.deepEqual(control.schedules(), [{name: 'health', paused: true}]);
  assert.deepEqual(control.listeners(), [{name: 'lookout', paused: true}]);
  control.setSchedule('health', false);
  control.setListener('lookout', false);
  assert.deepEqual(control.listeners(), [{name: 'lookout', paused: false}]);
  assert.deepEqual(queueControls(join(state, 'none'), 'owner').schedules(), []);

  const rows = pausedDoctorRows([
    {name: 'Superagent listeners', ok: false, note: 'Goals are running.', required: true},
    {name: 'Worker', ok: false, note: 'Verify.', required: true},
    {name: 'Temporal server', ok: false, note: 'down', required: true},
  ], {since: '2026-12-15T09:00:00.000Z', by: 'owner'});
  assert.match(rows[0]!.note, /^Crucible paused since 2026-12-15T09:00:00.000Z by owner/);
  assert.deepEqual(rows.map(row => [row.name, row.required]), [['Crucible pause', false], ['Superagent listeners', false], ['Worker', false], ['Temporal server', true]]);
  assert.match(pausedDoctorRows([] as {name: string; ok: boolean; note: string; required: boolean}[], {since: '2026-12-15T09:00:00.000Z', by: 'owner'}, true)[0]!.note, /A worker is still running.*Run crucible pause again/);
});

test('bare pause and resume are installation-wide, while --intake keeps the per-goal form (#60)', async () => {
  const {spawnSync} = await import('node:child_process');
  const {fileURLToPath} = await import('node:url');
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const env = {...process.env};
  for (const key of ['CRUCIBLE_SUPERAGENT_TOKEN', 'CRUCIBLE_SUPERAGENT_RUN', 'CRUCIBLE_SUPERAGENT_NAME', 'CRUCIBLE_SUPERAGENT_SESSION']) delete env[key];
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8', env});
  assert.match(run('pause', '--help').stdout + run('pause', '--help').stderr, /crucible pause \[--timeout <seconds>\].*the whole installation/);
  // A bare resume would start the Factory of this machine's own installation, so name a checkout that does not exist.
  const wide = run('resume', '--install', join(tmpdir(), 'no-such-checkout'));
  assert.match(wide.stderr + wide.stdout, /Select the Crucible checkout/);
  assert.match(run('pause', '--intake', 'nope', '0', 'req').stderr, /Unknown intake/);
  assert.match(run('pause', '0', 'req').stderr, /--intake is required|Unexpected/);
});

test('the pause record is written to and cleared from every named state (#60)', async t => {
  const f = fixture(); t.after(f.cleanup);
  const second = mkdtempSync(join(tmpdir(), 'factory-pause-b-')); t.after(() => rmSync(second, {recursive: true, force: true}));
  f.host.states = [f.state, second];
  await pauseFactory(f.host, {timeoutMs: 60_000});
  assert.equal(readFactoryPause(second)!.phase, 'paused');
  assert.equal(readFactoryPause(second)!.since, readFactoryPause(f.state)!.since);
  await resumeFactory(f.host);
  assert.ok(!existsSync(factoryPauseFile(second)));
  assert.ok(!existsSync(factoryPauseFile(f.state)));
});

test('a pause that fails stays a pausing record, so deadlines keep running and resume can finish (#60)', async t => {
  const {factoryPaused} = await import('../src/superagent/factory-downtime.ts');
  const f = fixture(); t.after(f.cleanup);
  f.host.pauseGoal = async () => { throw Error('worker down'); };
  await assert.rejects(pauseFactory(f.host, {timeoutMs: 60_000}), /Could not pause every goal/);
  assert.equal(readFactoryPause(f.state)!.phase, 'pausing');
  assert.equal(factoryPaused(f.state), undefined);
});

test('installation-wide pause, resume and stop-only are refused from a connected superagent chat (#767, #772)', async t => {
  const {WatchQueue} = await import('../src/superagent/watch-queue.ts');
  const {refuseFactoryControlFromChat} = await import('../src/install/installer.ts');
  const {randomUUID} = await import('node:crypto');
  const {hashSuperagentToken} = await import('../src/superagent/superagent-queue.ts');
  const {limits} = await import('./superagent-fixture.ts');
  const state = mkdtempSync(join(tmpdir(), 'factory-pause-chat-'));
  t.after(() => rmSync(state, {recursive: true, force: true}));
  const queue = new WatchQueue(state);
  try {
    queue.installSuperagent({name: 'lookout', tool: 'claude', tokenHash: hashSuperagentToken('x'), credential: randomUUID(),
      ...limits, events: ['needs-owner']}, Date.now());
    queue.connectSuperagentChat({name: 'lookout', credential: queue.superagents.credential('lookout').credential}, 'owner-chat', Date.now(), 'chat-1');
  } finally { queue.close(); }
  const profile = {state} as never;
  const system = (env: Record<string, string>) => ({env}) as never;
  const chat = {CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'chat-1'};
  for (const command of ['pause', 'resume', 'uninstall --stop-only'])
    assert.throws(() => refuseFactoryControlFromChat(system(chat), profile, command), /owner-only/, command);
});

test('a chat connected to a non-default named state is refused installation-wide pause, resume and stop-only (review I1)', async t => {
  const {WatchQueue} = await import('../src/superagent/watch-queue.ts');
  const {refuseFactoryControlFromChat} = await import('../src/install/installer.ts');
  const {randomUUID} = await import('node:crypto');
  const {hashSuperagentToken} = await import('../src/superagent/superagent-queue.ts');
  const {limits} = await import('./superagent-fixture.ts');
  const plain = mkdtempSync(join(tmpdir(), 'factory-pause-plain-')), chatState = mkdtempSync(join(tmpdir(), 'factory-pause-named-'));
  t.after(() => { rmSync(plain, {recursive: true, force: true}); rmSync(chatState, {recursive: true, force: true}); });
  const queue = new WatchQueue(chatState);
  try {
    queue.installSuperagent({name: 'lookout', tool: 'claude', tokenHash: hashSuperagentToken('x'), credential: randomUUID(),
      ...limits, events: ['needs-owner']}, Date.now());
    queue.connectSuperagentChat({name: 'lookout', credential: queue.superagents.credential('lookout').credential}, 'owner-chat', Date.now(), 'chat-1');
  } finally { queue.close(); }
  const profile = {state: plain} as never;
  const system = {env: {CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'chat-1'}} as never;
  for (const command of ['pause', 'resume', 'uninstall --stop-only']) {
    // The default state alone shows no chat: the named state must be checked too.
    assert.doesNotThrow(() => refuseFactoryControlFromChat(system, profile, command), command);
    assert.throws(() => refuseFactoryControlFromChat(system, profile, command, [plain, chatState]), /owner-only/, command);
  }
});

test('the pause record lists every state, so resume run with fewer named states clears and restores them all (review M3)', async t => {
  const f = fixture(); t.after(f.cleanup);
  const second = mkdtempSync(join(tmpdir(), 'factory-pause-b-')); t.after(() => rmSync(second, {recursive: true, force: true}));
  f.host.states = [f.state, second];
  await pauseFactory(f.host, {timeoutMs: 60_000});
  assert.deepEqual([...readFactoryPause(f.state)!.states].sort(), [f.state, second].sort());
  f.host.states = [f.state];
  await resumeFactory(f.host);
  assert.ok(!existsSync(factoryPauseFile(f.state)));
  assert.ok(!existsSync(factoryPauseFile(second)), 'the other state keeps no stale record');
});

test('during a pause status names resume instead of a worker start that would be refused (#1346)',async t=>{
  const f=fixture();t.after(f.cleanup);
  assert.deepEqual(noWorkerLines(f.state,'goal-1','Last exit: killed'),
    [`No worker is running for this state. To start it, run crucible run --intake goal-1 --state "${f.state}".`,'Last exit: killed']);
  await pauseFactory(f.host,{timeoutMs:60_000});
  assert.match(noWorkerLines(f.state,'goal-1',undefined,true)[0]!,/run crucible resume/,'also while Temporal is down');
  const lines=noWorkerLines(f.state,'goal-1','Last exit: killed');
  assert.equal(lines.length,1);assert.match(lines[0]!,/^Crucible paused since .* by owner\. To go on, run crucible resume\.$/);
});

test('a resume without Temporal says how to start it, what stopped, and whether Crucible stays paused (#1346)',async t=>{
  const {explainResumeFailure}=await import('../src/install/installer.ts');
  const f=fixture();t.after(f.cleanup);
  const system=(reachable:boolean)=>({temporal:async()=>({reachable,namespace:reachable})}),failure=Error('The dashboard port is taken');
  const profile=(Q3:object)=>({state:f.state,answers:{Q3},temporalProject:'crucible-temporal-ab12'}) as never;
  const bundled=profile({mode:'bundled',address:'127.0.0.1:7233'}),existing=profile({mode:'existing',address:'t:7233'});
  await assert.rejects(explainResumeFailure(system(false),bundled,failure),
    /^Error: Temporal is not running\. Nothing answers at 127\.0\.0\.1:7233\. Start Docker, then run docker compose --project-name crucible-temporal-ab12 start\. .*Then run crucible resume again\. The resume stopped at: The dashboard port is taken$/);
  await assert.rejects(explainResumeFailure(system(true),bundled,failure),error=>error===failure);
  await pauseFactory(f.host,{timeoutMs:60_000});
  await assert.rejects(explainResumeFailure(system(false),existing,failure),/so Crucible stays paused\. Start the selected server or verify its address/);
  mkdirSync(join(f.state,'temporal'));writeFileSync(join(f.state,'temporal','temporal-update.json'),'{}');
  await assert.rejects(explainResumeFailure(system(false),bundled,failure),error=>/finish it with crucible update/.test(String(error))&&!/docker compose/.test(String(error)));
});

test('calls on one Temporal connection all end before a failure is told (#1346)',async()=>{
  let ended=false;
  await assert.rejects(settleAll([Promise.reject(Error('first')),new Promise<void>(resolve=>setTimeout(()=>{ended=true;resolve();},50))]),/first/);
  assert.equal(ended,true);
  assert.deepEqual(await settleAll([Promise.resolve(1),'two']),[1,'two']);
});
