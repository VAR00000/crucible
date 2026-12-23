import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
// @ts-expect-error The fixtures are plain modules.
import {doctorOnlyWantsListener, findingsLedger, hostileText, legProject, legReport, newerRelease, powershellLiteral, prependPath, protocolChange, raw, readRoles, roleLog, settled, shellInvocation, shells, versionProbe, withoutAgentBinding, workersByRole, writeLegResult} from './fixtures/ci-windows-legs.mjs';
import {FactoryStore} from '../src/store.ts';
import {samePath} from '../src/platform/path-identity.ts';
import {compareReleaseVersions} from '../src/contracts/release-version.ts';
// @ts-expect-error The Temporal fixture is plain JavaScript.
import {service} from './temporal/service.mjs';

/*
 * The Windows legs of the upgrade job (#909 update with a goal in flight, #910 npm shims under pwsh 7 and Windows PowerShell 5.1) run
 * on a Windows Actions runner. Their logic lives in test/fixtures/ci-*.mjs; this file runs what does not need Windows.
 */

const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = (name: string) => join(root, 'test', 'fixtures', name);
type Step = {id?: string; name?: string; run?: string; shell?: string; if?: string; uses?: string; 'continue-on-error'?: boolean; 'timeout-minutes'?: number; with?: {name?: string}};
const workflow = parse(readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8')) as {jobs: Record<string, {steps: Step[]}>};
const upgradeSteps = workflow.jobs.upgrade?.steps ?? [];
// The CI export runs the public main's workflow, which gets these steps only after the next publication.
const published = upgradeSteps.some(step => step.run?.includes('ci-update-in-flight.mjs'));

test('the previous release is the newest published one, stable or canary', () => {
  assert.equal(newerRelease('v1.4.2', 'v1.4.3-canary.20261217', compareReleaseVersions), 'v1.4.3-canary.20261217');
  assert.equal(newerRelease('v1.5.0', 'v1.4.3-canary.20261217', compareReleaseVersions), 'v1.5.0');
  assert.equal(newerRelease('v1.4.2', undefined, compareReleaseVersions), 'v1.4.2');
});

test('PowerShell literals double their quotes and shells run a shim as an owner types it', () => {
  assert.equal(powershellLiteral("a'b"), "'a''b'");
  assert.equal(powershellLiteral(hostileText), "'Owner''s note $env:HOME; a, b (c)'");
  // Only hazards a correct CLI survives through both shims: no double quote, ampersand, percent, trailing backslash or non-ASCII.
  assert.doesNotMatch(hostileText, /["&%\\]|[^\x00-\x7f]/);
  const {program, args} = shellInvocation('powershell', 'C:\\npm global\\crucible.ps1', ['superagent', 'install', 'x y', '--events', 'a,b']);
  assert.equal(program, 'powershell.exe');
  assert.deepEqual(args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']);
  assert.equal(args[5], "& 'C:\\npm global\\crucible.ps1' 'superagent' 'install' 'x y' '--events' 'a,b'; exit $LASTEXITCODE");
  // A raw token reaches PowerShell as an owner types it: bare, so a comma list is an array that 5.1 joins with spaces.
  assert.equal(shellInvocation('pwsh', 'c.cmd', ['superagent', 'install', raw('needs-owner,stalled')]).args[5],
    "& 'c.cmd' 'superagent' 'install' needs-owner,stalled; exit $LASTEXITCODE");
  assert.equal(shellInvocation('pwsh', 'c.cmd', []).program, 'pwsh.exe');
  assert.throws(() => shellInvocation('bash', 'c', []), /Unknown shell/);
  assert.deepEqual((Object.values(shells) as {major: number}[]).map(shell => shell.major), [7, 5]);
  assert.match(versionProbe('pwsh').args.at(-1), /PSVersion\.Major/);
});

test('the stuck-state check waits out a transient state and reports one that stays', async () => {
  let clock = 0, calls = 0;
  const options = {graceMs: 5_000, intervalMs: 1_000, now: () => clock, sleep: async (ms: number) => { clock += ms; }};
  assert.deepEqual(await settled(async () => ++calls < 3 ? ['transient'] : [], options), []);
  assert.equal(calls, 3);
  assert.deepEqual(await settled(async () => ['stuck'], options), ['stuck']);
  assert.equal(clock, 2_000 + 5_000, 'it stops at the grace deadline');
  const ledger = findingsLedger();
  ledger.add('after the update', []);
  ledger.assertClean();
  ledger.add('after the update', ['silent stall (#64): goal']);
  assert.throws(() => ledger.assertClean(), /1 problem.*after the update: silent stall/s);
});

test('the role log names the worker that ran each role and skips a line a stopped worker cut off', () => {
  const rows = roleLog('{"label":"previous","role":"developer","goal":"g","phase":"started"}\n{"label":"candidate","role":"developer","goal":"g","phase":"finished"}\n{"label":"cand');
  assert.deepEqual(workersByRole(rows, 'g'), ['developer@previous', 'developer@candidate']);
});

test('the path key keeps its Windows spelling and appears once', () => {
  const windows = prependPath({Path: 'C:\\Windows', TEMP: 'x'}, 'C:\\npm', ';');
  assert.deepEqual(Object.keys(windows).filter(key => key.toUpperCase() === 'PATH'), ['Path']);
  assert.equal(windows.Path, 'C:\\npm;C:\\Windows');
  assert.deepEqual(prependPath({PATH: '/bin'}, '/npm', ':'), {PATH: '/npm:/bin'});
  assert.deepEqual(prependPath({}, '/npm', ':'), {PATH: '/npm:'});
});

test('a role log that no worker has written yet reads as empty, and a bumped worker protocol is a skip with its reason', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'hf-role-log-'));
  try {
    assert.deepEqual(readRoles(scratch), []);
    writeFileSync(join(scratch, 'roles.jsonl'), '{"label":"previous","role":"developer"}\n');
    assert.equal(readRoles(scratch).length, 1);
  } finally { rmSync(scratch, {recursive: true, force: true}); }
  assert.equal(protocolChange(106, 106), undefined);
  assert.match(protocolChange(106, 107)!, /106 -> 107.*refuses to move running goals/);
  assert.match(protocolChange(undefined, 107)!, /unknown -> 107/);
  assert.throws(() => protocolChange(106, undefined), /candidate worker protocol could not be read/);
  assert.throws(() => protocolChange(undefined, undefined), /candidate worker protocol/);
});

test('the final report names each failed leg, counts a driver that died as failed, and leaves passed and skipped legs alone', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'hf-leg-report-'));
  try {
    writeLegResult(scratch, 'shim-pwsh', 'passed');
    writeLegResult(scratch, 'shim-powershell', 'failed', 'intake printed nothing');
    const report = legReport(scratch, {'update-in-flight': 'failure', 'shim-pwsh': 'failure', 'shim-powershell': 'failure'});
    assert.deepEqual(report.failed.map((row: {leg: string}) => row.leg), ['update-in-flight', 'shim-pwsh', 'shim-powershell']);
    assert.match(report.warnings[0], /^::warning .*update with a goal in flight.*before it recorded a result/);
    assert.match(report.warnings[1], /npm shims under pwsh 7.*step failed after recording passed/);
    assert.match(report.warnings[2], /Windows PowerShell 5\.1.*intake printed nothing/);
    const skipped = legReport(scratch, {'update-in-flight': 'skipped', 'shim-pwsh': 'success', 'shim-powershell': 'success'});
    assert.deepEqual(skipped.failed.map((row: {leg: string}) => row.leg), ['shim-powershell']);
    assert.equal(skipped.rows[0].status, 'skipped');
  } finally { rmSync(scratch, {recursive: true, force: true}); }
});

test('a leg runs its request without the agent binding of setup and puts the configuration back, and its project needs no case lists (#1008)', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'crucible-legs-binding-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const file = join(directory, 'config.json');
  const saved = JSON.stringify({version: 1, default: {cli: 'codex', model: 'm', reasoning: 'medium'}, roles: {verifier: {cli: 'codex'}}, permissions: {yolo: false}});
  writeFileSync(file, saved);
  const during = () => JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(withoutAgentBinding(file, during), {version: 1, permissions: {yolo: false}});
  assert.equal(readFileSync(file, 'utf8'), saved);
  assert.throws(() => withoutAgentBinding(file, () => { throw Error('refused'); }), /refused/);
  assert.equal(readFileSync(file, 'utf8'), saved);
  assert.deepEqual(await withoutAgentBinding(file, async () => during()), {version: 1, permissions: {yolo: false}});
  assert.equal(readFileSync(file, 'utf8'), saved);
  const project = legProject(process.execPath);
  assert.equal(project.planning.requireCaseBlock, false);
  assert.deepEqual(project.checks, [{name: 'check', executable: process.execPath, args: ['-v']}]);
});

test('the legs refuse an ordinary host and name the missing shell', () => {
  for (const [name, args] of [['ci-update-in-flight.mjs', []], ['ci-shim-shells.mjs', ['pwsh']]] as const) {
    const run = spawnSync(process.execPath, [fixture(name), ...args], {encoding: 'utf8', env: {...process.env, GITHUB_ACTIONS: 'false'}});
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /disposable Windows Actions runner/, name);
  }
  const unknown = spawnSync(process.execPath, [fixture('ci-shim-shells.mjs'), 'cmd'], {encoding: 'utf8', env: {...process.env, GITHUB_ACTIONS: 'false'}});
  assert.match(unknown.stderr, /Name the shell: pwsh or powershell/);
});

test('the upgrade job runs both legs in one step each, tells a failed leg apart, and times each step out, once the workflow is published', {skip: !published && 'ci.yml gains these steps with the next publication'}, () => {
  const runs = upgradeSteps.filter(step => step.run?.includes('ci-update-in-flight.mjs') || step.run?.includes('ci-shim-shells.mjs'));
  assert.deepEqual(runs.map(step => [step.id, /ci-[a-z-]+\.mjs(?: (?:pwsh|powershell))*/.exec(step.run!)![0]]), [
    ['in_flight', 'ci-update-in-flight.mjs'], ['shims', 'ci-shim-shells.mjs pwsh powershell'],
  ]);
  for (const step of runs) {
    assert.equal(step['continue-on-error'], true, step.id);
    assert.ok(step['timeout-minutes'] && step['timeout-minutes'] <= 45, step.id+' needs a timeout');
    assert.match(step.run!, /Tee-Object/, step.id+' keeps its own log');
  }
  const report = upgradeSteps.find(step => step.run?.includes('ci-legs-report.mjs'));
  assert.equal(report?.if?.replace(/[\s${}]/g, ''), 'always()');
  const upload = upgradeSteps.find(step => step.with?.name === 'windows-legs-failed-${{ github.run_attempt }}');
  assert.match(upload?.if ?? '', /steps\.legs\.outputs\.failed == 'true'/);
  assert.equal(Object.keys(workflow.jobs).filter(name => /shim|in-flight/.test(name)).length, 0, 'the legs add no job slot');
});

test('the scripted worker claims the runner of its checkout, reports ready and releases the runner when stopped', {timeout: 240_000}, async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'hf-scripted-worker-'));
  const state = join(scratch, 'state'), control = join(scratch, 'control');
  mkdirSync(state);
  mkdirSync(control);
  let temporal: {address: string; namespace: string; close(): Promise<void>};
  try { temporal = await service(scratch); } catch (error) { rmSync(scratch, {recursive: true, force: true}); return t.skip('No Temporal service: '+(error as Error).message); }
  const store = new FactoryStore(join(state, 'factory.sqlite'));
  const child = spawn(process.execPath, [fixture('ci-scripted-worker.mjs'), root, state, temporal.address, temporal.namespace, control, 'candidate'],
    {env: process.env, stdio: ['pipe', 'pipe', 'inherit']});
  const exited = new Promise(resolve => child.once('exit', resolve));
  // t.after hooks run first in, first out: the worker exits, then the store and the Temporal service close, and only then the scratch directory goes.
  t.after(async () => { if (child.exitCode === null) child.kill(); await exited; store.close(); });
  t.after(() => temporal.close());
  t.after(() => rmSync(scratch, {recursive: true, force: true, maxRetries: 10, retryDelay: 200}));
  const ready = await new Promise<string>((resolve, reject) => {
    let text = '';
    child.stdout.on('data', chunk => { text += chunk; if (text.includes('"ready":true')) resolve(text); });
    child.once('exit', code => reject(Error('The worker exited early ('+code+')')));
  });
  assert.equal(JSON.parse(ready.trim().split('\n').at(-1)!).label, 'candidate');
  assert.equal(store.runnerIsAlive(), true);
  const owner = store.runnerOwner()!;
  assert.equal(owner.temporal?.address, temporal.address);
  assert.ok(owner.installation && samePath(owner.installation, root), 'the runner owner is this checkout (a Windows drive letter may differ in case): '+owner.installation);
  child.stdin.end();
  await exited;
  assert.equal(store.runnerIsAlive(), false, 'stopping the worker releases the Factory runner, as an update stops it');
});

test('a detached scripted worker, as the updater\'s restart starts it, ignores its missing stdin and stops on its stop file', {timeout: 240_000}, async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'hf-scripted-detached-'));
  const state = join(scratch, 'state'), control = join(scratch, 'control');
  mkdirSync(state);
  mkdirSync(control);
  let temporal: {address: string; namespace: string; close(): Promise<void>};
  try { temporal = await service(scratch); } catch (error) { rmSync(scratch, {recursive: true, force: true}); return t.skip('No Temporal service: '+(error as Error).message); }
  const store = new FactoryStore(join(state, 'factory.sqlite'));
  const log = join(control, 'candidate-worker.log');
  const child = spawn(process.execPath, [fixture('ci-scripted-worker.mjs'), root, state, temporal.address, temporal.namespace, control, 'candidate'],
    {env: {...process.env, CI_WORKER_DETACHED: '1'}, stdio: ['ignore', 'pipe', 'inherit']});
  const exited = new Promise(resolve => child.once('exit', resolve));
  // First in, first out: wait for the worker to exit, close the store and the service, and remove the scratch directory last.
  t.after(async () => { if (child.exitCode === null) child.kill(); await exited; store.close(); });
  t.after(() => temporal.close());
  t.after(() => rmSync(scratch, {recursive: true, force: true, maxRetries: 10, retryDelay: 200}));
  await new Promise<void>((resolve, reject) => {
    let text = '';
    child.stdout.on('data', chunk => { text += chunk; if (text.includes('"ready":true')) { writeFileSync(log, text); resolve(); } });
    child.once('exit', code => reject(Error('The worker exited early ('+code+')')));
  });
  await new Promise(resolve => setTimeout(resolve, 1_500));
  assert.equal(child.exitCode, null, 'a worker with no stdin keeps running');
  assert.equal(store.runnerIsAlive(), true);
  writeFileSync(join(control, 'stop-candidate'), 'stop\n');
  await exited;
  assert.equal(store.runnerIsAlive(), false);
});

test('a later shell\'s doctor may fail only on the listener row an earlier request makes required', () => {
  const listener = {name: 'Superagent listeners', ok: false, required: true, check: 'superagent-listeners'};
  assert.equal(doctorOnlyWantsListener({ok: false, rows: [listener, {name: 'Owner channel', ok: false, required: false}]}), true);
  assert.equal(doctorOnlyWantsListener({ok: false, rows: [listener, {name: 'Git long paths', ok: false, required: true}]}), false);
  assert.equal(doctorOnlyWantsListener({ok: false, rows: []}), false);
});
