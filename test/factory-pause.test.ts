import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {factoryPauseFile, factoryPausedLine, pauseFactory, readFactoryPause, resumeFactory, type FactoryHost, type OnceOnlyStep} from '../src/work/factory-pause.ts';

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
