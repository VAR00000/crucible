import './require-harness.ts';
import {config as ciInstallConfig} from './fixtures/ci-install-config.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, resolve, relative} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {test as nodeTest,type TestContext} from 'node:test';
import {bundledNpmCli} from '../src/platform/npm-cli.ts';
import {Connection} from '@temporalio/client';
import {checkCredentialPath, dashboardCredentials, dashboardRecordFile, legacyDashboardCredentials, ownerOrigin} from '../src/platform/dashboard-auth.ts';
import {dashboardTask} from '../src/dashboard/dashboard-task.ts';
import {dashboardListeners} from '../src/dashboard-launch.ts';
import {checkHookSecurity} from '../src/superagent/watch-security.ts';
import {compareReleaseVersions} from '../src/contracts/release-version.ts';
import {installer} from '../src/install/installer.ts';
import {createInstallerSystem, type InstallerSystem} from '../src/install/installer-system.ts';
import {readQuestions} from '../src/install/installer-questions.ts';
import {commandFile, commandFolder, moduleFolder} from '../src/platform/command-links.ts';
import {installationFile, installationStateTask, knownInstallationStates, readInstallation, registerInstallation, registerInstallationState, samePath} from '../src/platform/installation-profile.ts';
import {writeNativeLaunch} from '../src/platform/native-launch-environment.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {linuxListeningPorts} from '../src/platform/linux-listeners.ts';
import {readAppliedUpdates} from '../src/platform/update-applied.ts';
import {FactoryStore} from '../src/store.ts';
import {GitDelivery} from '../src/project/git.ts';
import {codebaseMemoryProjectId} from '../src/memory/codebase-memory.ts';
import {rememberState} from './remembered-state.ts';
import {githubActionsCi} from '../src/checks/github-actions-ci.ts';
import {remoteCi} from '../src/checks/remote-ci.ts';
import type {CiBranchCleanup} from '../src/checks/ci-check.ts';
import {readReleaseHistory, releaseLock} from '../src/platform/release.ts';
import {dailyReleaseNotice, latestPublishedRelease} from '../src/install/public-releases.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {installSuperagent,removeSuperagent,superagentSkillLocation,superagentSkillSource} from '../src/superagent/superagent-install.ts';
import {hashSuperagentToken,superagentDefaults} from '../src/superagent/superagent-queue.ts';
import {readWorkerLog,workerLogger} from '../src/runtime/worker-log.ts';
import {windowsPowerShellEnvironment} from '../src/platform/windows-powershell.ts';
import {requireHookFixtureRoot, watchAcl, watchHookState} from './watch-fixtures.ts';
import {copyBuiltWindowsJob} from './windows-job-fixture.ts';
import {systemdDouble} from './systemd-double.ts';
import {exemptFixtureConsistency} from './suite-consistency.ts';
// Task Scheduler, PowerShell ACLs, .cmd shims and elevation exist only on Windows. Those tests skip elsewhere with
// that reason; the fixture otherwise models the platform the suite runs on, and each such behaviour has a Linux test below.
const only = (platform: 'win32'|'linux', reason: string) => (process.platform === platform ? nodeTest :
  ((name: string) => nodeTest(name, {skip: reason}, () => {}))) as typeof nodeTest;
const windows = process.platform === 'win32';
const test = nodeTest;
const windowsTasks = only('win32', 'Windows Task Scheduler and its PowerShell checks; the systemd units of Linux have their own tests');
const windowsTest = (reason: string) => only('win32', reason);
const linuxTest = only('linux', 'Linux layout, permissions and messages; the Windows behaviour has its own test above');
const installedVersion = '4.5.6';
const superagentSkill = 'crucible-superagent';
function seedBundledSkill(root: string) {
  const directory = join(root, 'skills', 'superagent', superagentSkill);
  mkdirSync(directory, {recursive: true});
  writeFileSync(join(directory, 'SKILL.md'), '# Fixture superagent skill\n');
}

interface TaskAction {executable: string; arguments: string; directory: string}
interface ScheduledTask {name: string; action: TaskAction; boot: boolean; interval: string; disabled?: boolean}
const fixtureModels = {
  codex: [{id: testModel.modelId, reasoning: ['low', 'medium', 'high']},
    {id: 'gpt-6.2-astra', reasoning: ['low', 'medium', 'high']}],
  copilot: [{id: testModel.modelId, reasoning: ['low', 'medium', 'high']},
    {id: 'gpt-6.2-astra', reasoning: ['low', 'medium', 'high']}, {id: 'gpt-6.1-sol', reasoning: ['low', 'medium', 'high']}],
  claude: [{id: 'claude-haiku-5-5', reasoning: ['low']}, {id: 'haiku', reasoning: ['low']},
    {id: 'claude-sonnet-5-6', reasoning: ['low', 'medium', 'high']}, {id: 'claude-opus-5-6', reasoning: ['low', 'medium', 'high']}],
};

function runSchedulerScript(command: string, script: string, env: NodeJS.ProcessEnv, task: ScheduledTask | undefined, boot: boolean) {
  const connection = /\$service = New-Object -ComObject 'Schedule\.Service'\r?\n\$service\.Connect\(\)\r?\n\$folder = \$service\.GetFolder\('\\'\)/;
  assert.match(script, connection);
  const fake = String.raw`
$fixtureTask = ConvertFrom-Json $env:FIXTURE_SCHEDULED_TASK
$folder = [pscustomobject]@{}
$folder | Add-Member ScriptMethod GetTask { param($name) return $fixtureTask }
$folder | Add-Member ScriptMethod DeleteTask { param($name, $flags) }
function Read-Task($registered) {
  return @{valid=(Test-Action $registered.action $request.action); managed=$true; action=$registered.action; boot=$registered.boot}
}
function Register-Task([bool]$boot, [int]$flags) {
  if ($boot -and $env:FIXTURE_BOOT_ALLOWED -eq 'no') { throw [UnauthorizedAccessException]::new('Fixture boot denied') }
  return @{name=$name; action=$request.action; boot=$boot; interval='PT5M'}
}
`;
  const isolated = script.replace(connection, () => fake).replace(/^\$sid = .+$/m, () => "$sid = 'S-1-5-21-1'");
  assert.doesNotMatch(isolated, /New-Object -ComObject/);
  return runPowerShell(command, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(isolated, 'utf16le').toString('base64')],
    {...env, FIXTURE_SCHEDULED_TASK: JSON.stringify(task ?? null), FIXTURE_BOOT_ALLOWED: boot ? 'yes' : 'no'});
}

function runPowerShell(command: string, args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(command, args, {env: windowsPowerShellEnvironment({...process.env, ...env}), cwd: tmpdir(),
    encoding: 'utf8', windowsHide: true, timeout: 15_000});
  assert.ifError(result.error);
  return {ok: result.status === 0, text: result.stdout.trim() || result.stderr.trim()};
}

/** npm's global links for this platform: .cmd shims on Windows, bin/ symlinks into lib/node_modules on Linux. */
function installCommandLinks(prefix: string, root: string) {
  const link = join(moduleFolder(prefix, process.platform), 'crucible');
  mkdirSync(dirname(link), {recursive: true});
  symlinkSync(windows ? root : relative(dirname(link), root), link, 'junction');
  mkdirSync(join(root, 'scripts'), {recursive: true});
  mkdirSync(commandFolder(prefix, process.platform), {recursive: true});
  for (const name of ['crucible', 'herdr-factory']) {
    writeFileSync(join(root, 'scripts', name + '.mjs'), 'console.log(import.meta.filename);');
    if (windows) writeFileSync(join(prefix, name + '.cmd'),
      `@echo off\r\n"${process.execPath}" "%~dp0\\node_modules\\crucible\\scripts\\${name}.mjs" %*\r\n`);
    else symlinkSync(`../lib/node_modules/crucible/scripts/${name}.mjs`, join(prefix, 'bin', name));
  }
  return link;
}

/** Puts another program's command first on PATH: where.exe reports it on Windows, the PATH itself holds it on Linux. */
function commandOnPath(f: ReturnType<typeof fixture>, prefix: string) {
  if (windows) {
    const run = f.system.run!;
    f.system.run = (command, args, cwd, env) => command === 'where.exe'
      ? {ok: true, text: join(prefix, 'crucible.cmd')} : run(command, args, cwd, env);
    return;
  }
  const file = commandFile(prefix, 'crucible', process.platform);
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, '#!/bin/sh\n', {mode: 0o755});
  (f.env as Record<string, string>).PATH = dirname(file);
}

function fixture(t: TestContext, {setupSuperagent = false, version = installedVersion} = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'crucible-installer-')));
  const stateBase = setupSuperagent ? realpathSync.native(mkdtempSync(join(requireHookFixtureRoot(), 'crucible-setup-state-'))) : base;
  const cleanup: (() => unknown | Promise<unknown>)[] = [];
  t.after(async () => {
    for (const close of cleanup.reverse()) await close();
    rmSync(base, {recursive: true, force: true});
    if (stateBase !== base) rmSync(stateBase, {recursive: true, force: true});
  });
  const root = join(base, 'checkout'), state = join(stateBase, 'state'), config = join(base, 'config.json');
  const prefix = join(base, 'bin'), calls: string[] = [], output: string[] = [], questions: string[] = [];
  const missing = new Set<string>();
  const tasks = new Map<string, ScheduledTask>();
  const systemd = systemdDouble(), units = join(base, 'config-home', 'systemd', 'user');
  // The autostart entries this installation has on the platform under test: scheduled tasks, or systemd timers.
  const autostarts = () => windows ? [...tasks.keys()] :
    existsSync(units) ? readdirSync(units).filter(name => name.endsWith('.timer')) : [];
  const scheduler = {bootAllowed: true, useScript: false};
  const runTask: NonNullable<InstallerSystem['run']> = (command, args, _cwd, env) => {
    const request = JSON.parse(env!.CRUCIBLE_DASHBOARD_TASK!) as {
      operation: 'inspect' | 'install' | 'remove' | 'enable' | 'disable'; key: string; action: TaskAction; previous?: ScheduledTask;
    };
    assert.match(command, /WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i);
    assert.deepEqual(args.slice(0, -1), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
    const script = Buffer.from(args.at(-1)!, 'base64').toString('utf16le');
    assert.match(script, /Schedule\.Service/);
    assert.match(script, /Crucible Dashboard-/);
    assert.match(script, /Triggers\.Create\(9\)/, 'logon');
    assert.match(script, /Triggers\.Create\(8\)/, 'system start');
    assert.match(script, /PT5M/, 'periodic check');
    assert.match(request.key, /^[a-f\d]{32}$/);
    const name = 'Crucible Dashboard-S-1-5-21-1-' + request.key;
    calls.push('task ' + request.operation);
    if (scheduler.useScript) {
      const current = [...tasks.values()].find(task => task.name.endsWith('-' + request.key));
      const result = runSchedulerScript(command, script, env!, current, scheduler.bootAllowed);
      assert.ok(result.ok, result.text);
      const observed = JSON.parse(result.text);
      if (observed.changed) {
        if (request.operation === 'remove') tasks.delete(current!.name);
        else tasks.set(observed.name, observed.task);
      }
      return result;
    }
    const matches = (action: TaskAction) => JSON.stringify(tasks.get(name)?.action) === JSON.stringify(action);
    const sameOwner = !request.previous || request.previous.name === name;
    const owned = sameOwner && !!request.previous && matches(request.previous.action);
    const current = tasks.get(name);
    let changed = false;
    if (request.operation === 'install' && sameOwner &&
        (!current || owned && (!matches(request.action) || !current.boot && scheduler.bootAllowed))) {
      tasks.set(name, {name, action: request.action, boot: scheduler.bootAllowed, interval: 'PT5M'});
      changed = true;
    } else if (request.operation === 'remove' && owned) changed = tasks.delete(name);
    else if ((request.operation === 'enable' || request.operation === 'disable') && owned && current) {
      const disable = request.operation === 'disable';
      if (!!current.disabled !== disable) { current.disabled = disable; changed = true; }
    }
    const task = tasks.get(name);
    const status = !sameOwner ? 'mismatch' : !task ? 'missing' : !request.previous && !changed ? 'unrecorded' :
      // As in the script, a disabled task is right only as the answer to disabling it.
      (changed || owned) && matches(request.action) && (!task.disabled || request.operation === 'disable') ? 'correct' : 'mismatch';
    return {ok: true, text: JSON.stringify({name, status, task, changed})};
  };
  const env = {LOCALAPPDATA: base, USERPROFILE: base, XDG_CONFIG_HOME: join(base, 'config-home'), COPILOT_HOME: join(base, 'copilot'),
    CRUCIBLE_INSTALL_ROOT: root, CRUCIBLE_INSTALL_STATE: state, CRUCIBLE_INSTALL_CONFIG: config,
    CRUCIBLE_INSTALL_PREFIX: prefix, CLAUDE_CONFIG_DIR: join(base, 'claude')};
  let listening = false, temporalListening = false, fetched = false;
  const system: Partial<InstallerSystem> = {
    platform: process.platform, windowsBuild: 26100, nodeVersion: '26.0.0', env,
    print: line => output.push(line),
    nativeHelper: () => join(base, 'fixture-helper.exe'),
    latestRelease: async () => 'v4.6.0',
    releaseNotice: (root,version,channel,enabled) => dailyReleaseNotice(root,version,channel,
      {enabled,wait:false,lookup:(chosen,singleRequest)=>system.latestRelease!(chosen,singleRequest)}),
    ask: async prompt => { questions.push(prompt); return ''; },
    run: (command, args, cwd) => {
      const key = [command, ...args].join(' ');
      calls.push(key);
      if (command === 'systemctl' || command === 'loginctl') return systemd.run(command, args);
      if (missing.has(command) || missing.has(key)) return {ok: false, text: ''};
      if (command === 'reg.exe') return {ok: true, text: 'LongPathsEnabled REG_DWORD 0x1'};
      if (args.includes('core.longpaths')) return {ok: true, text: 'global true'};
      if (command === 'git' && args[0] === '--version') return {ok: true, text: 'git version 2.47.0'};
      if (args[0] === 'clone') {
        seedBundledSkill(root);
        writeFileSync(join(root, 'package.json'), JSON.stringify({name:'crucible',version}));
      }
      if (args[0] === 'branch') return {ok: true, text: 'main'};
      if (args[0] === 'show' && args[1]?.endsWith(':scripts/install-environment.mjs')) return {ok: true, text: "platform !== 'linux'"};
      // Only setup's channel check (HEAD on main) is an ancestor by default; update's target is no descendant unless a test says so.
      if (args[0] === 'merge-base' && args[1] === '--is-ancestor' && args[2] !== 'HEAD') return {ok: false, text: ''};
      if (args[0] === 'fetch') fetched = true;
      if (args[0] === 'ls-remote') return {ok: true, text: (args.at(-2)==='refs/tags/v'+version&&!fetched?'a':'b').repeat(40)+'\t'+args.at(-2)};
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return {ok: false, text: ''};
      if (args[0] === 'rev-parse') return {ok: true, text: (fetched && args.includes('FETCH_HEAD^{commit}') ? 'b' : 'a').repeat(40)};
      if (args.includes('--no-recreate')) temporalListening = true;
      if (args[0] === 'ci' || (args[0] === 'run' && args[1] === 'build')) assert.equal(cwd, root);
      if (command === 'npm' && args[0] === 'run' && args[1] === 'build') copyBuiltWindowsJob(root);
      return {ok: true, text: ''};
    },
    catalog: async cli => ({present: !missing.has(cli), signedIn: !missing.has(cli + ' auth'),
      models: fixtureModels[cli]}),
    portBusy: async port => listening && port === 8240 || temporalListening && [7233, 8233].includes(port),
    temporal: async () => ({reachable: !missing.has('temporal'), namespace: !missing.has('namespace')}),
    link: async () => { calls.push('link'); },
    linked: () => ({root: calls.includes('link') ? root : undefined, valid: calls.includes('link')}),
    startDashboard: async () => { calls.push('dashboard'); listening = true; return {instance: 'fixture'}; },
    health: async () => listening ? {root: root + '/', state: state + '/', pid: 4321, instance: 'fixture'} : undefined,
    worker: () => ({running: true, canStart: true}),
    stopDashboard: async () => { calls.push('stop dashboard'); listening = false; },
    processes: () => [],
    knownStates: async () => [state],
    active: async () => [],
    stopFactory: async () => { calls.push('stop factory'); return ['worker', 'dashboard']; },
    carryOver: async () => { throw Error('The fixture has no Temporal service to replay running goals on.'); },
    checkUpgradeDashboard: async () => {},
    freeDisk: () => 1n << 40n,
    activate: async (_profile, _commit, _states, beforeStop) => { await beforeStop(); calls.push('activate'); },
  };
  const answerFile = join(base, 'answers.yaml');
  const defaultsFile = join(base, 'setup-defaults.yaml');
  writeFileSync(defaultsFile, 'Q14: false\n');
  writeFileSync(answerFile, `Q4: {cli: codex, model: ${testModel.modelId}, reasoning: low}\nQ6: false\nQ8: 2\n` +
    (setupSuperagent ? '' : 'Q14: false\n'));
  return {base, root, state, config, prefix, env, system, calls, output, questions, missing, cleanup, answerFile, tasks, scheduler, systemd, units, autostarts,
    // Lifecycle tests opt out of credential and skill creation unless they exercise the Q14 default.
    run: (args: string[]) => installer(!setupSuperagent&&args[0]==='setup'?
      args.flatMap(arg=>arg==='--yes'?['--answers',defaultsFile]:[arg]):args, {...system, run: (...call) => {
      if (call[3]?.CRUCIBLE_DASHBOARD_TASK) return runTask(...call);
      if (call[3]?.CRUCIBLE_DASHBOARD_TASK_PATHS) return {ok: true, text: ''};
      if (call[3]?.CRUCIBLE_TRAY) {
        const {staged, executable} = JSON.parse(call[3].CRUCIBLE_TRAY);
        if (missing.has('tray')) return {ok: false, text: 'Access is denied.'};
        calls.push(staged ? 'tray on' : 'tray off');
        if (!staged) rmSync(executable);
        return {ok: true, text: '{"running":true}'};
      }
      return system.run!(...call);
    }})};
}

for (const works of [true, false]) test(works ? 'an update replaces the tray icon and uninstall removes it' :
  'a tray icon that cannot be changed stops neither an update nor uninstall', async t => {
  const f = fixture(t), trays = () => f.calls.filter(call => call.startsWith('tray '));
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const directory = dashboardCredentials(f.state, f.base);
  checkCredentialPath(directory, true);
  writeFileSync(join(directory, 'crucible-tray.exe'), 'installed');
  if (!works) f.missing.add('tray');
  assert.equal(await f.run(['update', 'v4.6.0']), 0, f.output.join('\n'));
  assert.deepEqual(trays(), works ? ['tray on'] : []);
  assert.equal(/tray icon could not be updated\. .*Access is denied\..* Run crucible tray on/.test(f.output.join('\n')), !works);

  f.system.worker = () => ({running: false, canStart: true});
  f.system.unlink = async () => {};
  assert.equal(await f.run(['uninstall']), 0, f.output.join('\n'));
  assert.deepEqual(trays(), works ? ['tray on', 'tray off'] : []);
  assert.equal(/tray icon could not be removed\. .*Access is denied/.test(f.output.join('\n')), !works);
  assert.equal(existsSync(join(directory, 'crucible-tray.exe')), !works);
});

test('all installer commands refuse other platforms before looking at anything', async t => {
  const f = fixture(t);
  f.system.platform = 'darwin';
  for (const command of ['setup', 'doctor', 'update', 'uninstall']) assert.equal(await f.run([command]), 1);
  assert.equal(new Set(f.output).size, 1);
  assert.match(f.output[0]!, /Windows/i);
  assert.deepEqual(f.calls, []);
});

test('setup consumes YAML answers, builds and links a fresh installation, and reuses it safely', async t => {
  const f = fixture(t,{setupSuperagent:true});
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  const config = JSON.parse(readFileSync(f.config, 'utf8'));
  assert.deepEqual(config.default, {cli: 'codex', model: testModel.modelId, reasoning: 'low'});
  assert.deepEqual(config.roles, {}, 'an explicitly selected tuple remains the default for inherited roles');
  assert.equal(config.permissions.yolo, false);
  assert.equal(config.projectDefaults.review.firstPassVerifiers, 2);
  assert.ok(existsSync(join(f.base, '.agents', 'skills', superagentSkill, 'SKILL.md')),
    'setup copies the bundled skill for the selected tool when Q14 is omitted');
  const queue = new WatchQueue(f.state);
  try { assert.equal(queue.superagents.registrations()[0]?.superagent?.tool, 'codex'); }
  finally { queue.close(); }
  const [release] = readReleaseHistory(f.state);
  assert.ok(release);
  assert.ok(release.databases?.some(database=>samePath(database.path,join(f.state,'watcher','queue.sqlite'))));
  assert.equal(release.commit, 'a'.repeat(40));
  assert.equal(release.version, installedVersion);
  assert.match(release.id, /^\d{4}\.\d{2}\.\d{2}/);
  assert.equal('release' in JSON.parse(readFileSync(installationFile(f.root), 'utf8')), false);
  assert.match(f.output.join('\n'), /Crucible 4\.5\.6 \(commit aaaaaaa, activated /);
  assert.ok(f.calls.includes('npm ci'));
  assert.ok(f.calls.includes('npm run build'));
  assert.ok(f.calls.some(call => call.includes('--no-recreate')));
  const mutations = f.calls.filter(call => /^(npm |link$|dashboard$)|--no-recreate/.test(call));
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  assert.deepEqual(f.calls.filter(call => /^(npm |link$|dashboard$)|--no-recreate/.test(call)), mutations);
  assert.deepEqual(JSON.parse(readFileSync(f.config, 'utf8')), config);
  assert.deepEqual(readReleaseHistory(f.state), [release]);
});

test('setup gives a superagent its private watcher queue under the umask 002 that Ubuntu gives an owner',
  {skip: process.platform === 'win32' && 'Windows has no umask'}, async t => {
  const previous = process.umask(0o002);
  t.after(() => { process.umask(previous); });
  const f = fixture(t,{setupSuperagent:true});
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  assert.equal(checkHookSecurity(f.state), undefined);
});

test('production scenario #863: setup finishes autostart and the superagent skill when the dashboard fails, and a rerun completes it', async t => {
  // The owner's steps on Windows build 26220: setup --answers, the dashboard starts but its listener cannot be verified.
  const f = fixture(t, {setupSuperagent: true});
  const failure = 'The dashboard could not verify ownership of its listener. Run crucible doctor to see what holds port 8240, then run crucible dashboard --ensure.';
  const start = f.system.startDashboard!;
  f.system.startDashboard = async () => { f.calls.push('dashboard failed'); throw Error(failure); };
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 1, f.output.join('\n'));
  const text = f.output.join('\n');
  assert.match(text, /Dashboard could not start\. The dashboard could not verify ownership.*Setup continues with its remaining steps/);
  // Doctor may also report the dashboard; either way setup ends naming the dashboard error.
  assert.match(text, /Setup finished every step except the dashboard\.|The dashboard did not start: The dashboard could not verify ownership/);
  assert.equal(f.autostarts().length, 1, 'autostart is registered without a running dashboard');
  assert.ok(existsSync(join(f.base, '.agents', 'skills', superagentSkill, 'SKILL.md')), 'the superagent skill is installed');

  f.system.startDashboard = start;
  f.output.length = 0;
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  assert.ok(f.calls.includes('dashboard'), 'the rerun starts the dashboard');
  assert.match(f.output.join('\n'), /Release channel: stable\. To follow canary releases, run crucible update --channel canary\./);
  assert.equal(f.autostarts().length, 1);
});

test('setup asks owner authority with the superagent, grants it before any chat connects, and ends with every decision and its source (#867)', async t => {
  const f = fixture(t, {setupSuperagent: true});
  writeFileSync(f.answerFile, readFileSync(f.answerFile, 'utf8') + 'Q16: all\n');
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  const text = f.output.join('\n');
  assert.match(text, /Granted superagent owner authority for every project\./);
  const queue = new WatchQueue(f.state);
  try { assert.deepEqual(queue.superagents.get('superagent').ownerProjects, ['*']); }
  finally { queue.close(); }
  assert.match(text, /^Setup decisions/m);
  assert.match(text, /^Q8 .* 2 · answers file$/m);
  assert.match(text, /^Q16 .* all · answers file$/m);
  assert.match(text, /^Q7 .* auto · default$/m);
  assert.match(text, /^Defaults applied without an answer: .*Q7.*Run setup again to answer them/m);
});

test('setup refuses to grant owner authority from inside a connected superagent chat, and the owner\'s next setup does not grant it either (#867)', async t => {
  const f = fixture(t, {setupSuperagent: true});
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  const queue = new WatchQueue(f.state);
  try {
    const actor = {name: 'superagent', credential: queue.superagents.credential('superagent').credential};
    queue.connectSuperagentChat(actor, 'owner-chat', Date.now(), 'chat-1');
  } finally { queue.close(); }
  // The chat runs setup itself with an answers file that grants owner authority.
  Object.assign(f.env, {CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'chat-1'});
  writeFileSync(f.answerFile, readFileSync(f.answerFile, 'utf8') + 'Q16: all\n');
  f.output.length = 0;
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 1, f.output.join('\n'));
  assert.match(f.output.join('\n'), /Owner authority was not granted\. A connected superagent chat cannot grant owner authority/);
  assert.match(f.output.join('\n'), /The next setup does not grant owner authority, because [^]*\nSetup finished every other step\./);
  const after = new WatchQueue(f.state);
  try { assert.equal(after.superagents.get('superagent').ownerProjects, undefined); }
  finally { after.close(); }
  assert.equal(readInstallation(f.root)!.unfinished, undefined);

  // A setup that stops earlier for another reason keeps what is left of it, without the chat's request.
  writeFileSync(f.answerFile, readFileSync(f.answerFile, 'utf8') + `Q13: ${JSON.stringify(join(f.base, 'missing'))}\n`);
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 1, f.output.join('\n'));
  const {unfinished} = readInstallation(f.root)!;
  assert.deepEqual(unfinished?.steps, ['first project']);
  assert.equal(unfinished?.answers.Q16, undefined);

  // The owner's own setup, from a terminal outside the chat, finds no request to carry out.
  Object.assign(f.env, {CLAUDECODE: undefined, CLAUDE_CODE_SESSION_ID: undefined});
  writeFileSync(f.answerFile, readFileSync(f.answerFile, 'utf8').replace(/^Q1[36]: .*\n/gm, '') + 'Q13: skip\n');
  f.output.length = 0;
  await f.run(['setup', '--answers', f.answerFile]);
  assert.doesNotMatch(f.output.join('\n'), /owner authority for every project/);
  const last = new WatchQueue(f.state);
  try { assert.equal(last.superagents.get('superagent').ownerProjects, undefined); }
  finally { last.close(); }
});

test('an owner authority answer that already waited is the owner\'s own, and a chat\'s setup keeps it for the owner (#867)', async t => {
  const f = fixture(t, {setupSuperagent: true});
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  const queue = new WatchQueue(f.state);
  try {
    const actor = {name: 'superagent', credential: queue.superagents.credential('superagent').credential};
    queue.connectSuperagentChat(actor, 'owner-chat', Date.now(), 'chat-1');
  } finally { queue.close(); }
  const file = join(f.root, '.factory', 'installation.json'), waiting = {steps: ['owner authority'], answers: {Q14: true, Q16: 'all'}, ownerAsked: true};
  assert.ok(existsSync(file), file);
  writeFileSync(file, JSON.stringify({...JSON.parse(readFileSync(file, 'utf8')), unfinished: waiting}));
  Object.assign(f.env, {CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'chat-1'});
  assert.equal(await f.run(['setup', '--yes']), 1, f.output.join('\n'));
  assert.deepEqual(readInstallation(f.root)!.unfinished, waiting);

  // Versions up to 1.8.3 kept a chat's refused request without saying who asked, so such a record grants nothing.
  const {ownerAsked: _, ...old} = waiting;
  writeFileSync(file, JSON.stringify({...JSON.parse(readFileSync(file, 'utf8')), unfinished: old}));
  Object.assign(f.env, {CLAUDECODE: undefined, CLAUDE_CODE_SESSION_ID: undefined});
  f.output.length = 0;
  await f.run(['setup', '--yes']);
  assert.match(f.output.join('\n'), /^Q16 .* ask · default$/m);
  const after = new WatchQueue(f.state);
  try { assert.equal(after.superagents.get('superagent').ownerProjects, undefined); }
  finally { after.close(); }
});

test('setup asks owner authority interactively and defaults to deciding it per project (#867)', async t => {
  const g = fixture(t, {setupSuperagent: true});
  assert.equal(await g.run(['setup', '--dry-run']), 0, g.output.join('\n'));
  const prompt = g.questions.find(question => question.startsWith('Q16'));
  assert.ok(prompt, g.questions.map(question => question.split('\n')[0]).join('\n'));
  assert.match(prompt, /cancel, pause, resume and re-plan.*cannot grant it to itself/s);
  assert.match(prompt, /Default: ask/);
  assert.match(g.output.join('\n'), /^Q16 .* ask · asked$/m);
});

test('a setup that stops records its unfinished steps and answers, and the next setup resumes them instead of skipping (#867)', async t => {
  const f = fixture(t);
  const project = join(f.base, 'first-project'), base = readFileSync(f.answerFile, 'utf8');
  writeFileSync(f.answerFile, base + `Q13: ${JSON.stringify(project)}\n`);
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 1, f.output.join('\n'));
  assert.match(f.output.join('\n'), /Setup stopped before it finished: first project\./);
  const stopped = readInstallation(f.root)!;
  assert.deepEqual(stopped.unfinished?.steps, ['first project']);
  assert.ok(stopped.unfinished?.answers.Q13 && samePath(stopped.unfinished.answers.Q13, project));

  // Default answers do not drop the first project: the rerun applies the answer the stopped setup never applied.
  f.output.length = 0;
  assert.equal(await f.run(['setup', '--yes']), 1, f.output.join('\n'));
  let text = f.output.join('\n');
  assert.match(text, /The last setup stopped before it finished: first project\. This run finishes them\./);
  assert.match(text, /^Q13 .* · stopped setup$/m);
  assert.match(text, /Choose an existing repository directory for the first project\./);

  // Once the owner answers it, the record is cleared.
  writeFileSync(f.answerFile, base + 'Q13: skip\n');
  f.output.length = 0;
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /^Q13 .* skip \/ local only · answers file$/m);
  assert.equal(readInstallation(f.root)!.unfinished, undefined);
});

test('setup run from a canary ref records the canary channel for doctor and updates (#864)', async t => {
  const f = fixture(t);
  f.missing.add('git merge-base --is-ancestor HEAD origin/main');
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /Release channel: canary\. Updates follow canary releases\./);
  assert.equal(JSON.parse(readFileSync(installationFile(f.root), 'utf8')).channel, 'canary');
  assert.equal(readReleaseHistory(f.state)[0]?.channel, 'canary');
});

test('default setup adopts a scoped 1.4.0 watcher and backs up a modified skill before replacing it',async t=>{
  const f=fixture(t,{setupSuperagent:true,version:'1.4.0'});
  writeFileSync(f.answerFile,'Q4: {cli: claude, model: claude-haiku-5-5, reasoning: low}\nQ14: false\n');
  assert.equal(await f.run(['setup','--answers',f.answerFile]),0,f.output.join('\n'));
  assert.equal(readReleaseHistory(f.state)[0]?.version,'1.4.0');
  const skill=join(f.env.CLAUDE_CONFIG_DIR,'skills',superagentSkill),modified='# Owner’s modified copy\n';
  mkdirSync(skill,{recursive:true});
  writeFileSync(join(skill,'SKILL.md'),modified);
  const queue=new WatchQueue(f.state);
  const scope={name:'superagent',project:'sample',goal:'goal-1',events:['needs-owner'] as const};
  queue.register({...scope,events:[...scope.events]});
  queue.superagents.addSchedule({registration:'superagent',name:'Existing reminder',cron:'0 9 * * *'});
  queue.close();
  const bundled=join(f.root,'skills','superagent',superagentSkill,'SKILL.md');
  const verifyBackup=(contents:string)=>{
    assert.equal(readFileSync(join(skill,'SKILL.md'),'utf8'),readFileSync(bundled,'utf8'));
    const backup=readdirSync(dirname(skill)).filter(name=>name!==superagentSkill)
      .map(name=>join(dirname(skill),name)).find(path=>readFileSync(join(path,'SKILL.md'),'utf8')===contents);
    assert.ok(backup,'a sibling backup retains the original skill');
    assert.ok(f.output.some(line=>line.includes(backup)&&/backup/i.test(line)));
  };
  writeFileSync(f.answerFile,'Q4: {cli: claude, model: claude-haiku-5-5, reasoning: low}\n');
  f.output.length=0;
  assert.equal(await f.run(['setup','--answers',f.answerFile]),0,f.output.slice(-4).join('\n'));
  assert.match(f.output.join('\n'),/adopted.*superagent/i);
  verifyBackup(modified);
  const adopted=new WatchQueue(f.state);
  const registration=adopted.list()[0];
  assert.deepEqual([registration?.name,registration?.project,registration?.goal,registration?.method],
    [scope.name,scope.project,scope.goal,'wait']);
  assert.equal(adopted.superagents.schedules()[0]?.name,'Existing reminder');
  adopted.superagents.permissions('superagent',['cancel'],[]);
  const credential=adopted.superagents.credential('superagent').credential;
  adopted.close();
  const edited='# Edited after adoption\n';
  writeFileSync(join(skill,'SKILL.md'),edited);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  verifyBackup(edited);
  const refreshed=new WatchQueue(f.state);
  try{
    assert.equal(refreshed.superagents.credential('superagent').credential,credential);
    assert.ok(refreshed.superagents.get('superagent').permissions.includes('cancel'));
  }finally{refreshed.close();}
  const editedBeforeUpdate='# Edited before updating\n';
  writeFileSync(join(skill,'SKILL.md'),editedBeforeUpdate);
  assert.equal(await f.run(['update','1.4.0']),0,f.output.slice(-4).join('\n'));
  assert.equal(readFileSync(join(skill,'SKILL.md'),'utf8'),editedBeforeUpdate);
});

windowsTasks('setup asks one autostart question with a yes default and registers its exact action', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--dry-run']), 0, f.output.join('\n'));
  const prompts = f.questions.filter(question => /start.*dashboard|dashboard.*start/i.test(question));
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /Default: true/);
  assert.match(f.output.join('\n'), /Would register.*dashboard.*5 minutes/i);
  assert.ok(!f.calls.some(call => call.startsWith('task ')));
  assert.ok(!existsSync(f.root));

  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  assert.equal(f.tasks.size, 1);
  const task = [...f.tasks.values()][0]!;
  assert.match(task.name, /^Crucible Dashboard-S-1-5-21-1-[a-f\d]{32}$/);
  assert.equal(task.action.executable, process.execPath);
  assert.equal(task.action.arguments, `"${join(f.root, 'scripts', 'crucible.mjs')}" dashboard --ensure --state "${f.state}"`);
  assert.equal(task.action.directory, f.root);
  assert.equal(task.boot, true);
  assert.equal(task.interval, 'PT5M');
  assert.deepEqual(JSON.parse(readFileSync(installationFile(f.root), 'utf8')).dashboardTask, task);

  f.system.worker = () => ({running: false, canStart: true});
  f.system.unlink = async () => { assert.equal(f.tasks.size, 0, 'remove autostart before removing command links'); };
  assert.equal(await f.run(['uninstall']), 0, f.output.join('\n'));
  assert.equal(f.tasks.size, 0);
  assert.equal(JSON.parse(readFileSync(installationFile(f.root), 'utf8')).dashboardTask, undefined);
});

async function taskPathFixture(t: TestContext) {
  const directory = watchHookState(t);
  if (!directory) return;
  const parent = realpathSync.native(directory);
  // The ancestor check permits inherited grants that would make the installed files writable.
  watchAcl(parent);
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0);
  const profile = readInstallation(f.root)!;
  const checkout = join(parent, 'checkout'), script = join(checkout, 'scripts', 'crucible.mjs'), node = join(parent, 'node.exe');
  const helper = join(dirname(script), 'install-environment.mjs'), manifest = join(checkout, 'package.json');
  const native = join(dirname(script), 'windows-job.cs');
  const built = join(checkout, 'dist', 'src'), entry = join(built, 'cli.js');
  const module = join(built, 'nested', 'dashboard.js'), modules = join(checkout, 'node_modules');
  const dependency = join(modules, 'example', 'index.js');
  mkdirSync(dirname(script), {recursive: true});
  mkdirSync(dirname(module), {recursive: true});
  mkdirSync(dirname(dependency), {recursive: true});
  for (const file of [node, script, helper, native, manifest, entry, module, dependency]) writeFileSync(file, '');
  const acl = (path: string, rights?: string) => {
    const result = spawnSync(join(process.env.SystemRoot!, 'System32', 'icacls.exe'),
      [path, ...(rights ? ['/grant', `*S-1-5-32-545:(${rights})`] : ['/remove:g', '*S-1-5-32-545'])],
      {encoding: 'utf8', windowsHide: true});
    assert.equal(result.status, 0, result.stderr);
  };
  let schedulerCalls = 0;
  const install = (prepare?: (script: string) => string) => dashboardTask({env: f.env, run: (command, args, _cwd, env) => {
    if (env?.CRUCIBLE_DASHBOARD_TASK_PATHS) {
      assert.ok(isAbsolute(command));
      const paths = JSON.parse(env.CRUCIBLE_DASHBOARD_TASK_PATHS);
      assert.deepEqual(paths, {executable: process.execPath, script, directory: checkout});
      if (prepare) args = [...args.slice(0, -1), Buffer.from(prepare(Buffer.from(args.at(-1)!, 'base64').toString('utf16le')), 'utf16le').toString('base64')];
      return runPowerShell(command, args, {...env, CRUCIBLE_DASHBOARD_TASK_PATHS: JSON.stringify({...paths, executable: node})});
    }
    schedulerCalls++;
    return {ok: true, text: JSON.stringify({status: 'missing', name: 'fixture', changed: false})};
  }}, {...profile, root: checkout, dashboardTask: undefined}, 'install');
  return {parent, checkout, node, script, helper, native, manifest, built, entry, module, modules, dependency, acl, install,
    schedulerCalls: () => schedulerCalls};
}

windowsTasks('autostart refuses a writable executable, script, checkout or replaceable ancestor', async t => {
  const f = await taskPathFixture(t);
  if (!f) return;
  const {parent, checkout, script, node, acl, install, schedulerCalls} = f;
  for (const [path, rights] of [[node, 'GW'], [script, 'GW'], [checkout, 'DC'], [parent, 'DC']] as const) {
    acl(path, rights);
    try {
      assert.throws(install, error => error instanceof Error && error.message.includes(path) && /write|replace/i.test(error.message));
      assert.equal(schedulerCalls(), 0);
    } finally { acl(path); }
  }
  assert.equal(install().status, 'missing');
  assert.equal(schedulerCalls(), 1);
});

windowsTasks('autostart checks the installed code and dependency directory before registering', async t => {
  const f = await taskPathFixture(t);
  if (!f) return;
  const paths = [f.entry, f.module, dirname(f.module), f.built, dirname(f.built), f.helper, f.native, f.manifest, f.modules];
  for (const path of paths) {
    f.acl(path, 'GW');
    try {
      assert.throws(f.install, error => error instanceof Error && error.message.includes(`'${path}'`) && /write|replace/i.test(error.message));
      assert.equal(f.schedulerCalls(), 0);
    } finally { f.acl(path); }
  }
  const modules = join(f.parent, 'dependencies');
  renameSync(f.modules, modules);
  symlinkSync(modules, f.modules, 'junction');
  assert.throws(f.install, error => error instanceof Error && error.message.includes(`'${f.modules}'`) && /reparse point/i.test(error.message));
  assert.equal(f.schedulerCalls(), 0);
  rmSync(f.modules);
  renameSync(modules, f.modules);

  f.acl(f.dependency, 'GW');
  assert.equal(f.install().status, 'missing', 'package contents are outside the ACL walk');
  assert.equal(f.schedulerCalls(), 1);
});

windowsTasks('autostart accepts private cloud placeholders and still refuses redirects or writable placeholders', async t => {
  const f = await taskPathFixture(t);
  if (!f) return;
  // Simulate the metadata of a files-on-demand directory while checking a real ACL.
  const install = (tag: string) => f.install(script => {
    const placeholder = f.checkout.replaceAll("'", "''");
    const entryPoint = 'try {\n  $paths = ConvertFrom-Json';
    assert.ok(script.includes(entryPoint));
    return script.replace(entryPoint, () => String.raw`
function Get-Item([string]$LiteralPath, [switch]$Force) {
  $item = Microsoft.PowerShell.Management\Get-Item -LiteralPath $LiteralPath -Force:$Force
  if ($LiteralPath -eq '${placeholder}') {
    return [pscustomobject]@{Attributes=($item.Attributes -bor [IO.FileAttributes]::ReparsePoint); PSIsContainer=$item.PSIsContainer}
  }
  return $item
}
function Get-ReparseTag([string]$path) {
  if ($path -ne '${placeholder}') { throw "Unexpected reparse point '$path'." }
  return [Convert]::ToUInt32('${tag}', 16)
}
${entryPoint}`);
  });
  assert.equal(install('9000001A').status, 'missing');
  for (const tag of ['A0000003', 'A000000C']) {
    assert.throws(() => install(tag), error => error instanceof Error &&
      error.message.includes(`'${f.checkout}'`) && /reparse point/i.test(error.message));
  }
  f.acl(f.checkout, 'GW');
  try {
    assert.throws(() => install('9000001A'), error => error instanceof Error &&
      error.message.includes(`'${f.checkout}'`) && /write|replace/i.test(error.message));
  } finally { f.acl(f.checkout); }
  assert.equal(f.schedulerCalls(), 1);
});

windowsTasks('doctor fix schedules each registered dashboard state with a fixed task name', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0);
  const state = join(f.base, 'other state');
  mkdirSync(state);
  new FactoryStore(join(state, 'factory.sqlite')).close();
  registerInstallationState(readInstallation(f.root)!, state);
  f.system.knownStates = async () => [f.state, state];
  assert.equal(await f.run(['doctor', '--fix']), 0, f.output.join('\n'));
  const name = 'Crucible Dashboard-S-1-5-21-1-' + createHash('sha256').update(state.toLowerCase()).digest('hex').slice(0, 32);
  const task = f.tasks.get(name);
  assert.ok(task?.boot);
  assert.equal(task.action.arguments, `"${join(f.root, 'scripts', 'crucible.mjs')}" dashboard --ensure --state "${state}"`);
  assert.equal(f.tasks.size, 2);
  assert.equal(await f.run(['doctor', '--fix']), 0, f.output.join('\n'));
  assert.equal(f.tasks.get(name), task);
  f.system.worker = () => ({running: false, canStart: true});
  f.system.unlink = async () => {};
  assert.equal(await f.run(['uninstall']), 0, f.output.join('\n'));
  assert.equal(f.tasks.size, 0);
});

test('a newly serving secondary dashboard records its own autostart task', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0);
  const profile = readInstallation(f.root)!;
  const state = join(f.base, 'secondary'), preload = join(f.base, 'dashboard-preload.mjs');
  mkdirSync(state);
  new FactoryStore(join(state, 'factory.sqlite')).close();
  assert.deepEqual(knownInstallationStates(f.root), []);
  const module = JSON.stringify(new URL('../src/platform/installation-profile.ts', import.meta.url).href);
  const mocks = {
    './installation-profile.ts': `export {installationStateTask,samePath} from ${module};
      import {readInstallation as read} from ${module}; export const readInstallation=()=>read(${JSON.stringify(f.root)});`,
    './installer-system.ts': `export const createInstallerSystem=()=>({env:process.env,platform:process.platform,run(command,_args,_cwd,env){
      if(command==='systemctl'||command==='loginctl')return {ok:true,text:''};
      if(env.CRUCIBLE_DASHBOARD_TASK_PATHS)return {ok:true,text:''};
      const {key,operation,action}=JSON.parse(env.CRUCIBLE_DASHBOARD_TASK);
      if(operation!=='install')throw Error('Unexpected scheduler operation '+operation);
      const name='Crucible Dashboard-S-1-5-21-1-'+key;
      return {ok:true,text:JSON.stringify({name,status:'correct',changed:true,task:{name,action,boot:true,interval:'PT5M'}})};
    }});`,
    './windows-long-paths.ts': `export const installedGit=()=>${JSON.stringify(join(f.base, 'missing-git.exe'))};
      export const windowsLongPathWarning=()=>undefined;`,
  };
  writeFileSync(preload, `import {registerHooks,syncBuiltinESMExports} from 'node:module';
    import childProcess from 'node:child_process';
    const spawnSync=childProcess.spawnSync;
    childProcess.spawnSync=(command,args,options)=>{
      if(options?.env?.CRUCIBLE_DASHBOARD_TASK)throw Error('The scheduler must stay mocked');
      return spawnSync(command,args,options);
    };
    syncBuiltinESMExports();
    const mocks=${JSON.stringify(mocks)};
    registerHooks({resolve(specifier,context,next){
      const key=specifier.startsWith('.')?'./'+specifier.slice(specifier.lastIndexOf('/')+1):specifier;
      const source=key==='./windows-long-paths.ts'||context.parentURL?.endsWith('/src/dashboard.ts')?mocks[key]:undefined;
      return source?{url:'data:text/javascript;base64,'+Buffer.from(source).toString('base64'),shortCircuit:true}:next(specifier,context);
    }});`);
  const env: NodeJS.ProcessEnv = {...process.env, LOCALAPPDATA:f.base, CRUCIBLE_DEFAULT_STATE:f.state, CRUCIBLE_CONFIG:f.config,
    HF_DASHBOARD_PREVIEW:'0', HERDR_FACTORY_DASHBOARD:'1', HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1'};
  delete env.NODE_TEST_CONTEXT;
  env.XDG_CONFIG_HOME = f.env.XDG_CONFIG_HOME;
  const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, fileURLToPath(new URL('../src/dashboard.ts', import.meta.url)),
    '--state', state, '--port', '0'], {env, cwd:f.root, windowsHide:true, stdio:'ignore'});
  const exited = once(child, 'close');
  try {
    const deadline = Date.now() + 10_000;
    while (!installationStateTask(profile, state) && child.exitCode === null && Date.now() < deadline) await delay(50);
    const task = installationStateTask(profile, state);
    assert.ok(task);
    assert.equal(task.boot, windows, 'the Linux stand-in reports no lingering');
    assert.equal(task.action.directory, f.root);
    assert.equal(task.action.arguments, `"${join(f.root, 'scripts', 'crucible.mjs')}" dashboard --ensure --state "${state}"`);
    assert.deepEqual(knownInstallationStates(f.root), [state]);
  } finally { child.kill(); await exited; }
});

windowsTasks('uninstall reports and leaves a matching unrecorded dashboard task', async t => {
  const f = fixture(t);
  f.scheduler.useScript = true;
  assert.equal(await f.run(['setup', '--yes']), 0);
  const file = installationFile(f.root), {dashboardTask: task, ...profile} = readInstallation(f.root)!;
  assert.ok(task);
  writeFileSync(file, JSON.stringify(profile));
  f.system.worker = () => ({running: false, canStart: true});
  f.system.unlink = async () => {};
  f.output.length = 0;
  assert.equal(await f.run(['doctor', '--fix']), 1, f.output.join('\n'));
  assert.equal(readInstallation(f.root)!.dashboardTask, undefined);
  assert.equal(await f.run(['uninstall']), 0, f.output.join('\n'));
  assert.deepEqual(f.tasks.get(task.name), task);
  assert.ok(f.output.some(line => line.includes(task.name) && /record/i.test(line)), f.output.join('\n'));
  f.output.length = 0;
  assert.equal(await f.run(['uninstall']), 0, f.output.join('\n'));
  assert.deepEqual(f.tasks.get(task.name), task);
  assert.ok(f.output.some(line => line.includes(task.name) && /record/i.test(line)), f.output.join('\n'));
});

windowsTasks('doctor fix upgrades an owned logon-only dashboard task when boot becomes available', async t => {
  const f = fixture(t);
  f.scheduler.useScript = true;
  f.scheduler.bootAllowed = false;
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const task = readInstallation(f.root)!.dashboardTask!;
  assert.equal(task.boot, false);
  f.output.length = 0;
  assert.equal(await f.run(['doctor']), 0, f.output.join('\n'));
  assert.equal(await f.run(['doctor', '--fix']), 0, f.output.join('\n'));
  assert.deepEqual(f.tasks.get(task.name), task, 'keep the working fallback while boot is denied');
  f.scheduler.bootAllowed = true;
  assert.equal(await f.run(['doctor', '--fix']), 0, f.output.join('\n'));
  assert.equal(f.tasks.get(task.name)?.boot, true);
  assert.equal(readInstallation(f.root)!.dashboardTask?.boot, true);
  assert.match(f.output.join('\n'), /WARN \| Dashboard autostart \| .*at logon/);
  assert.match(f.output.join('\n'), /PASS \| Dashboard autostart \| .*at system start/);
});

windowsTasks('doctor reads the task, fixes a legacy profile and reports the logon-only fallback', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.tasks.clear();
  const file = installationFile(f.root);
  const legacy = JSON.parse(readFileSync(file, 'utf8'));
  delete legacy.dashboardTask;
  delete legacy.answers.Q15;
  writeFileSync(file, JSON.stringify(legacy));
  f.scheduler.bootAllowed = false;
  const firstCall = f.calls.length;
  f.output.length = 0;
  assert.equal(await f.run(['doctor', '--json']), 0, f.output.join('\n'));
  const report = JSON.parse(f.output.join('\n'));
  assert.equal(report.autostart.status, 'missing');
  // The row gives the exact command for this installation (#793).
  assert.match(report.autostart.detail, /^Missing\. Run crucible doctor --fix --install ".+" to register it\.$/);
  assert.ok(report.autostart.detail.includes(basename(f.root)), report.autostart.detail);
  assert.equal(report.dashboard.status, 'serving');
  assert.deepEqual(f.calls.slice(firstCall).filter(call => call.startsWith('task ')), ['task inspect']);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), legacy);
  f.output.length = 0;
  assert.equal(await f.run(['doctor', '--fix', '--json']), 0, f.output.join('\n'));
  assert.equal(JSON.parse(f.output.join('\n')).autostart.status, 'correct');
  const task = [...f.tasks.values()][0]!;
  assert.equal(task.boot, false);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).dashboardTask, task);

  task.action = {...task.action, arguments: task.action.arguments.replace(f.state, join(f.base, 'other state'))};
  f.output.length = 0;
  assert.equal(await f.run(['doctor']), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /WARN \| Dashboard autostart \| .*another installation or state/i);
  f.output.length = 0;
  assert.equal(await f.run(['doctor', '--fix', '--json']), 1, f.output.join('\n'));
  assert.equal(JSON.parse(f.output.join('\n')).autostart.status, 'mismatch');
  assert.equal(f.tasks.get(task.name), task);
});

test('doctor consistency readback loads without source-only worker modules',()=>{
  const audit=new URL('../src/install/consistency-audit.ts',import.meta.url).href;
  const result=spawnSync(process.execPath,['--input-type=module','-e',`
    import {registerHooks} from 'node:module';
    registerHooks({resolve(specifier,context,next){
      if(context.parentURL?.includes('/src/')&&specifier.startsWith('.')&&specifier.endsWith('.mjs'))
        throw Error('Source-only runtime module: '+specifier);
      return next(specifier,context);
    }});
    await import(${JSON.stringify(audit)});
  `],{encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,result.stderr);
});

test('doctor reports why the worker log is unreadable in text and JSON',async t=>{
  const f=fixture(t);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  mkdirSync(join(f.state,'worker.log'));
  const {reason}=readWorkerLog(f.state);
  assert.match(reason??'',/not a regular file|EISDIR|EPERM|EACCES/);
  const expected='worker log unreadable: '+reason;
  for(const json of [false,true]){
    f.output.length=0;
    await f.run(['doctor',...(json?['--json']:[])]);
    const output=f.output.join('\n');
    assert.doesNotMatch(output,/No worker exit is recorded/);
    if(json){
      const log=JSON.parse(output).checks.find((check:{name:string})=>check.name==='Worker log');
      assert.equal(log?.status,'WARN');
      assert.equal(log?.detail,expected);
    }else{
      assert.ok(output.includes('WARN | Worker log | '+expected),output);
    }
  }
});

test('offline doctor reports launch settings that differ from a live worker',async t=>{
  const f=fixture(t);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  const store=new FactoryStore(join(f.state,'factory.sqlite'));
  f.cleanup.push(()=>store.close());
  const before=process.env.COPILOT_HOME;
  const workerHome=join(f.state,'worker-home');
  process.env.COPILOT_HOME=workerHome;
  const release=store.claimRunner();
  try{
    f.output.length=0;
    await f.run(['doctor','--offline','--json']);
    const check=JSON.parse(f.output.join('\n')).checks.find((check:{name:string})=>check.name==='Worker launch environment');
    assert.equal(check?.status,'WARN');
    assert.ok(check.detail.includes(JSON.stringify(workerHome)));
    assert.ok(check.detail.includes(JSON.stringify(f.system.env!.COPILOT_HOME)));
  }finally{
    release();
    if(before===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=before;
  }
});

test('doctor retains its audit when a check throws and reports the failure in each output format',async t=>{
  const f=fixture(t);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  exemptFixtureConsistency(f.state,'Doctor must report the same deliberately stalled admission during each read-only invocation.');
  const store=new FactoryStore(join(f.state,'factory.sqlite'));
  const repo=join(f.base,'project');
  mkdirSync(repo);
  assert.equal(spawnSync('git',['init','-b','main',repo],{windowsHide:true}).status,0);
  store.registerProject({id:'fixture',repo,target:'main',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const draft=store.createIntake('fixture','Deliver the change.');
  store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,start:true,
    brief:{outcome:'Deliver the change.',acceptance:['Verified'],dependencies:[]}});
  store.close();
  const run=f.system.run!;
  f.system.run=(command,args,...rest)=>{
    if(command==='git'&&args[0]==='--version')throw Error('fixture Git probe failed');
    return run(command,args,...rest);
  };
  // A directory in place of the file fails consistently even on elevated accounts.
  mkdirSync(join(f.root,'CHANGELOG.md'));
  for(const offline of [false,true])for(const json of [false,true]){
    f.output.length=0;
    assert.equal(await f.run(['doctor',...(offline?['--offline']:[]),...(json?['--json']:[])]),1);
    const output=f.output.join('\n');
    assert.match(output,/Consistency audit.*Delivery admission stalled/i);
    if(json){
      const report=JSON.parse(output);
      assert.equal(report.ok,false);
      assert.ok(report.checks.some((check:{name:string;detail:string})=>check.name==='Git'&&check.detail.includes('fixture Git probe failed')));
      if(!offline){
        const changelog=report.checks.find((check:{name:string})=>check.name==='CHANGELOG.md');
        assert.equal(changelog?.status,'FAIL');
        assert.match(changelog.detail,/EISDIR|EPERM|EACCES/);
        assert.ok(report.checks.some((check:{name:string;status:string})=>check.name==='Watchers'&&check.status==='PASS'));
      }
    }else{
      assert.match(output,/FAIL \| Git \| .*fixture Git probe failed/);
      if(!offline){
        assert.match(output,/FAIL \| CHANGELOG\.md \| .*(?:EISDIR|EPERM|EACCES)/);
        assert.match(output,/PASS \| Watchers \|/);
      }
    }
  }
  for(const json of [false,true]){
    const cli=fileURLToPath(new URL('../scripts/crucible.mjs',import.meta.url));
    const result=spawnSync(process.execPath,[cli,'doctor','--offline',...(json?['--json']:[])],
      {cwd:f.base,env:{...process.env,...f.env},encoding:'utf8',windowsHide:true,timeout:15_000});
    assert.ifError(result.error);
    assert.match(result.stdout,/Delivery admission stalled/i,result.stderr);
    if(json)assert.ok(JSON.parse(result.stdout).checks.some((check:{name:string})=>check.name==='Consistency audit'));
    else assert.match(result.stdout,/Crucible doctor/);
  }
});

test('doctor lists consistency findings and closes a handled escalation only after confirmation',async t=>{
  const f=fixture(t);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  new FactoryStore(join(f.state,'factory.sqlite')).close();
  const now=Date.now(),queue=new WatchQueue(f.state,{autoOwnerWake:false});
  try{
    const time=new Date(now).toISOString();
    queue.observe({time,complete:true,active:[],uncertain:[],candidates:[{
      key:'fixture-warning',event:{kind:'escalation',project:null,goal:null,ticket:null,reason:'Fixture escalation'},
    }]});
  }finally{queue.close();}
  const db=new DatabaseSync(join(f.state,'watcher','queue.sqlite'));
  f.cleanup.push(()=>db.close());
  const event=db.prepare("SELECT id,seq FROM watch_events WHERE kind='escalation'").get()!;
  db.prepare('UPDATE watch_events SET acknowledged=1 WHERE seq=?').run(Number(event.seq));
  const handled=()=>db.prepare('SELECT handled FROM watch_superagent_work WHERE seq=?').get(Number(event.seq))?.handled;
  const doctor=async (...flags:string[])=>{
    f.output.length=0;
    assert.equal(await f.run(['doctor','--json',...flags]),0,f.output.join('\n'));
    return (JSON.parse(f.output.join('\n')).checks as {name:string;detail:string}[])
      .filter(check=>check.name==='Consistency audit');
  };
  assert.match((await doctor())[0]!.detail,/still open after its event was handled/);
  assert.equal(handled(),undefined);
  f.system.ask=async prompt=>{f.questions.push(prompt);return 'no';};
  await doctor('--fix');
  assert.match(f.questions.at(-1)!,/Apply these consistency repairs/);
  assert.equal(handled(),undefined);
  f.system.ask=async ()=> 'yes';
  assert.match((await doctor('--fix'))[0]!.detail,/Repaired/);
  assert.equal(typeof handled(),'number');
  assert.equal(db.prepare('SELECT id FROM watch_events WHERE seq=?').get(Number(event.seq))?.id,event.id);
  assert.deepEqual(await doctor(),[]);
});

test('doctor fix records autostart for a linked installation that predates installation profiles', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const file = installationFile(f.root);
  rmSync(file);
  f.tasks.clear();
  rmSync(f.units, {recursive: true, force: true});
  mkdirSync(join(f.root, '.git'));
  mkdirSync(join(f.root, 'src'), {recursive: true});
  writeFileSync(join(f.root, 'src', 'cli.ts'), '');
  f.output.length = 0;
  assert.equal(await f.run(['doctor', '--fix', '--json']), 0, f.output.join('\n'));
  assert.equal(JSON.parse(f.output.join('\n')).autostart.status, 'correct');
  const installed = readInstallation(f.root)!;
  assert.equal(installed.state, f.state);
  assert.equal(installed.ownsState, undefined);
  assert.equal(installed.dashboardTask?.name, windows ? [...f.tasks.values()][0]!.name : f.autostarts()[0]);
  assert.equal(f.autostarts().length, 1);
});

for (const current of [false, true]) test(current
  ? 'update --check leaves an already-current moved installation alone and update repairs it without activation'
  : 'update repairs stale command links and the recorded task after a move, then runs again', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const [name] = f.autostarts();
  const moved = join(f.base, 'different checkout');
  const link = installCommandLinks(f.prefix, f.root);
  const names = ['crucible', 'herdr-factory'];
  f.system.linked = createInstallerSystem({env: f.env}).linked;
  assert.deepEqual(f.system.linked(f.prefix), {root: f.root, valid: true});
  renameSync(f.root, moved);
  assert.ok(samePath(resolve(dirname(link), readlinkSync(link)), f.root));
  assert.equal(existsSync(link), false);
  assert.deepEqual(f.system.linked(f.prefix), {root: undefined, valid: false});
  f.system.health = async () => undefined;
  const activate = f.system.activate!, run = f.system.run!;
  let head: string | undefined;
  f.system.activate = async (...args) => { await activate(...args); head = args[1]; };
  f.system.run = (command, args, cwd, env) => command === 'git' && args.join(' ') === 'rev-parse HEAD' && head
    ? {ok: true, text: head} : run(command, args, cwd, env);
  if (current) {
    f.system.latestRelease = async () => 'v' + installedVersion;
    const recorded = readFileSync(installationFile(moved), 'utf8');
    const task = f.tasks.get(name!);
    f.output.length = 0;
    assert.equal(await f.run(['update', '--check', '--json', '--install', moved]), 0, f.output.join('\n'));
    assert.equal(JSON.parse(f.output.join('\n')).status, 'current');
    assert.ok(samePath(resolve(dirname(link), readlinkSync(link)), f.root));
    assert.equal(readFileSync(installationFile(moved), 'utf8'), recorded);
    assert.equal(f.tasks.get(name!), task);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    f.output.length = 0;
    assert.equal(await f.run(['update', '--install', moved]), 0, f.output.join('\n'));
    assert.ok(samePath(resolve(dirname(link), readlinkSync(link)), moved), 'the command junction should point to the moved checkout');
    for (const command of names) {
      const environment = {LOCALAPPDATA: f.base, CRUCIBLE_STATE: f.state, HERDR_FACTORY_DASHBOARD: 'off'};
      const result = windows ? spawnSync(join(process.env.SystemRoot!, 'System32', 'cmd.exe'), ['/d', '/c', '.\\' + command + '.cmd'],
        {cwd: f.prefix, encoding: 'utf8', windowsHide: true, env: {SystemRoot: process.env.SystemRoot, Path: f.prefix, ...environment}})
        : spawnSync(process.execPath, [commandFile(f.prefix, command, process.platform)], {encoding: 'utf8', env: environment});
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), join(moved, 'scripts', command + '.mjs'));
    }
    if (!windows) {
      assert.deepEqual(f.autostarts(), [name]);
      const service = readFileSync(join(f.units, name!.replace('.timer', '.service')), 'utf8');
      assert.ok(service.includes(`WorkingDirectory=${moved}\n`), service);
      assert.ok(service.includes(`"${join(moved, 'scripts', 'crucible.mjs')}" dashboard --ensure --state "${f.state}"`), service);
      assert.equal(JSON.parse(readFileSync(installationFile(moved), 'utf8')).dashboardTask.action.directory, moved);
      continue;
    }
    assert.deepEqual([...f.tasks.keys()], [name]);
    const task = f.tasks.get(name!)!;
    assert.equal(task.action.directory, moved);
    assert.equal(task.action.arguments, `"${join(moved, 'scripts', 'crucible.mjs')}" dashboard --ensure --state "${f.state}"`);
    assert.deepEqual(JSON.parse(readFileSync(installationFile(moved), 'utf8')).dashboardTask, task);
  }
  assert.equal(f.calls.filter(call => call === 'activate').length, current ? 0 : 1);
  assert.match(f.output.join('\n'), /Already running/);
});

test('plain doctor with a real npm prefix lookup leaves the npm cache and logs untouched', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0);
  const {CRUCIBLE_INSTALL_PREFIX: _prefix, ...selected} = f.env;
  const cache = join(f.base, 'npm-cache'), logs = join(f.base, 'npm-logs');
  const env = {...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/i.test(name))), ...selected,
    npm_config_prefix: f.prefix, npm_config_cache: cache, npm_config_logs_dir: logs, npm_config_timing: 'true',
    npm_config_userconfig: join(f.base, 'user.npmrc'), npm_config_globalconfig: join(f.base, 'global.npmrc')};
  const real = createInstallerSystem({env}).run, fake = f.system.run!;
  let queried = false;
  f.system.env = env;
  f.system.run = (command, args, cwd, extra) => {
    if (command !== 'npm') return fake(command, args, cwd, extra);
    assert.deepEqual(args.slice(0, 2), ['prefix', '--global']);
    queried = true;
    return real(command, args, f.base, extra);
  };
  const before = readdirSync(f.base);
  f.output.length = 0;
  assert.equal(await f.run(['doctor']), 0, f.output.join('\n'));
  assert.ok(queried);
  assert.deepEqual(readdirSync(f.base), before);
  mkdirSync(logs);
  const existing = '2000-01-01T00_00_00_000Z-debug-0.log';
  writeFileSync(join(logs, existing), 'retained npm log');
  assert.equal(await f.run(['doctor']), 0, f.output.join('\n'));
  assert.deepEqual(readdirSync(logs), [existing]);
  assert.equal(readFileSync(join(logs, existing), 'utf8'), 'retained npm log');
});

test('doctor fix honors an explicit setup opt-out', async t => {
  const f = fixture(t);
  writeFileSync(f.answerFile, 'Q15: false\n');
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  f.output.length = 0;
  assert.equal(await f.run(['doctor', '--fix']), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /Dashboard autostart \| .*disabled/i);
  assert.deepEqual(f.autostarts(), []);
  assert.ok(!f.calls.includes('task install') && !f.systemd.calls.some(call => call.includes(' enable ')));
});

test("offline doctor and setup status select the same registration from the repository's custom state",async t=>{
  const f=fixture(t);
  const repo=join(f.base,'project');
  mkdirSync(join(repo,'.factory'),{recursive:true});
  assert.equal(spawnSync('git',['init','-b','main',repo],{windowsHide:true}).status,0);
  writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'fixture',repo:'.',target:'main',checks:[
    {name:'INV-1',executable:'fixture-check',args:[]},
  ]}));
  writeFileSync(join(repo,'.factory','contract.yaml'),`api: []
invariants:
  - {id: INV-1, text: Preserve order, kind: checkable, method: grep, stage: build, ticket: T-1}
  - {id: INV-2, text: Preserve the header, kind: testable, test_tag: header, stage: build, ticket: T-2}
ambiguities: []
`);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  const custom=join(f.base,'custom-state');
  mkdirSync(custom);
  await rememberState(repo,custom);
  const store=new FactoryStore(join(custom,'factory.sqlite'));
  const main={id:'fixture',repo,target:'main',checks:[{name:'INV-1',kind:'test' as const,executable:'fixture-check',args:[]}]};
  let goal;
  try{
    store.registerProject({id:'alternate',repo,target:'alternate',checks:[]});
    store.registerProject(main);
    goal=store.createIntake('fixture','Preserve order',{project:main});
  }finally{store.close();}
  const receipt=join(custom,'native',goal.id,'artifacts','check');
  mkdirSync(receipt,{recursive:true});
  writeFileSync(join(receipt,'invocation.json'),JSON.stringify({id:'check',checkName:'INV-1'}));
  writeFileSync(join(receipt,'result.json'),JSON.stringify({id:'check',exitCode:0}));
  const run=f.system.run!;
  f.system.run=(command,args,...rest)=>command==='git'&&args.join(' ')==='rev-parse --show-toplevel'
    ?{ok:true,text:repo}:run(command,args,...rest);
  const cli=fileURLToPath(new URL('../scripts/crucible.mjs',import.meta.url));
  const assertCoverage=async (projectId:string,expected:string)=>{
    f.output.length=0;
    await f.run(['doctor','--offline','--json']);
    const report=JSON.parse(f.output.join('\n'));
    const setup=spawnSync(process.execPath,[cli,'setup','status','--json'],{
      cwd:repo,env:{...process.env,...f.env,CRUCIBLE_STATE:'',HERDR_FACTORY_STATE:'',CRUCIBLE_DEFAULT_STATE:f.state},
      encoding:'utf8',windowsHide:true,
    });
    assert.equal(setup.status,0,setup.stderr);
    const {project,repository,contractCoverage}=JSON.parse(setup.stdout);
    assert.equal(project,projectId);
    assert.equal(resolve(repository.path),repo);
    assert.equal(repository.registered,true);
    const {summary}=contractCoverage;
    assert.equal(summary,expected);
    assert.equal(report.checks.find((check:{name:string})=>check.name==='Contract coverage')?.detail,summary);
  };
  const mainCoverage='1 of 2 invariants proven; pending: none; missing: INV-2';
  await assertCoverage('fixture',mainCoverage);
  rmSync(join(repo,'crucible.json'));
  await assertCoverage('fixture',mainCoverage);
  assert.equal(spawnSync('git',['-C',repo,'symbolic-ref','HEAD','refs/heads/alternate'],{windowsHide:true}).status,0);
  await assertCoverage('alternate','0 of 2 invariants proven; pending: none; missing: INV-1, INV-2');
  rmSync(join(repo,'.factory','contract.yaml'));
  await assertCoverage('alternate','no contract');
});

test('offline doctor checks temporary configuration and state without live prerequisites', async t => {
  const f = fixture(t);
  f.system.nativeHelper = createInstallerSystem({env: f.env}).nativeHelper;
  mkdirSync(f.root);
  for (const command of ['docker', 'hc', 'gh']) f.missing.add(command);
  assert.equal(await f.run(['setup', '--dry-run', '--yes', '--use-existing', '--install', f.root]), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /Would use the authorized checkout/);
  assert.equal(existsSync(f.state), false);

  mkdirSync(f.state);
  writeFileSync(f.config, JSON.stringify(ciInstallConfig));
  copyBuiltWindowsJob(f.root);
  f.system.health = async () => assert.fail('Offline doctor must skip dashboard health');
  f.system.catalog = async () => assert.fail('Offline doctor must skip agent CLI discovery');
  f.system.temporal = async () => assert.fail('Offline doctor must skip Temporal connectivity');
  f.system.worker = () => assert.fail('Offline doctor must skip worker discovery');
  assert.equal(await f.run(['doctor', '--offline']), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /PASS \| Configuration \|/);
  assert.match(f.output.join('\n'), /PASS \| State writable \|/);
  assert.match(f.output.join('\n'), /SKIP \| Runtime checks \|/);
  assert.equal(f.calls.some(call => /^(?:docker|hc|gh) /.test(call)), false);
  assert.deepEqual(readdirSync(f.state), []);

  f.output.length = 0;
  assert.equal(await f.run(['doctor', '--offline', '--json']), 0);
  const report = JSON.parse(f.output.join('\n'));
  assert.equal(report.ok, true);
  assert.equal(report.state, f.state);
  assert.equal(report.checks.find((check: {name: string}) => check.name === 'Windows helper')?.status, windows ? 'PASS' : undefined);
  assert.equal(report.checks.find((check: {name: string}) => check.name === 'Runtime checks')?.status, 'SKIP');
  assert.deepEqual(report.notifications,{devices:[],lastDelivery:null,dropped:0});
  assert.deepEqual(report.readGuard,{releases:[]});
  assert.match(report.checks.find((check: {name: string}) => check.name === 'Owner notifications')?.detail,/0 subscribed devices/);

  const first={id:'old',version:'1.4.0',commit:'a'.repeat(40),activatedAt:'2026-03-01T00:00:00Z',previous:null,changes:[]};
  const second={...first,id:'new',version:'1.4.1',activatedAt:'2026-03-02T00:00:00Z',previous:first.id};
  writeFileSync(join(f.state,'releases.json'),JSON.stringify([first,second]));
  for(const [index,release,observed] of [[1,first,undefined],[2,second,true],[3,second,false]] as const){
    const run=index===1?join(f.state,'invocations','fixture-'+index):
      join(f.state,'native','intake','artifacts','temporal-1','ticket','fixture-'+index);
    const directory=join(run,'mvp-guard');mkdirSync(directory,{recursive:true});
    writeFileSync(join(directory,'events.jsonl'),JSON.stringify({type:'tool.read_denied',invocation:'fixture-'+index,
      at:release.activatedAt,observed,reason:'fixture refusal'})+'\n');
  }
  f.output.length=0;
  assert.equal(await f.run(['doctor','--offline','--json']),0);
  assert.deepEqual(JSON.parse(f.output.join('\n')).readGuard,{releases:[
    {release:first.id,version:first.version,observed:0,enforced:1},
    {release:second.id,version:second.version,observed:1,enforced:1},
  ]});

  f.output.length = 0;
  writeFileSync(f.config, '{"default":');
  assert.equal(await f.run(['doctor', '--offline']), 1);
  assert.match(f.output.join('\n'), /^FAIL \| Configuration \|/m);
});

test('doctor reports Guard history for the selected installation state', async t => {
  const f = fixture(t);
  const separateState = join(f.base, 'separate-state');
  const freshState = join(f.base, 'fresh-state');
  Object.assign(f.env, {CRUCIBLE_DEFAULT_STATE: f.state});
  f.system.testLeftovers = async () => [];
  writeFileSync(f.config, JSON.stringify(ciInstallConfig));

  const defaultRelease = {id: 'default-release', version: '1.4.0', activatedAt: '2026-03-01T00:00:00Z'};
  const separateRelease = {id: 'separate-release', version: '2.0.0', activatedAt: '2026-03-02T00:00:00Z'};
  for (const [state, release, denials] of [
    [f.state, defaultRelease, [{observed: true, at: '2026-03-03T00:00:00Z'}]],
    [separateState, separateRelease, [
      {observed: false, at: '2026-03-03T00:00:00Z'},
      {observed: true, at: '2026-03-01T00:00:00Z'},
    ]],
  ] as const) {
    const directory = join(state, 'invocations', 'fixture-run', 'mvp-guard');
    mkdirSync(directory, {recursive: true});
    writeFileSync(join(state, 'releases.json'), JSON.stringify([
      {...release, commit: 'a'.repeat(40), previous: null, changes: []},
    ]));
    writeFileSync(join(directory, 'events.jsonl'), denials.map(denial => JSON.stringify({
      type: 'tool.read_denied', invocation: 'fixture-run', reason: 'fixture refusal', ...denial,
    })).join('\n') + '\n');
  }
  mkdirSync(freshState);
  registerInstallationState({root: f.root, state: f.state} as NonNullable<ReturnType<typeof readInstallation>>, separateState);

  for (const [name, root, state, releases] of [
    ['populated separate profile', join(f.base, 'separate-checkout'), separateState, [
      {release: 'separate-release', version: '2.0.0', observed: 0, enforced: 1},
      {release: 'unknown', observed: 1, enforced: 0},
    ]],
    ['fresh separate profile', join(f.base, 'fresh-checkout'), freshState, []],
    ['default profile', f.root, f.state, [
      {release: 'default-release', version: '1.4.0', observed: 1, enforced: 0},
    ]],
  ] as const) {
    await t.test(name, async () => {
      mkdirSync(root, {recursive: true});
      f.env.CRUCIBLE_INSTALL_STATE = state;
      f.output.length = 0;
      assert.equal(await f.run(['doctor', '--offline', '--json', '--install', root]), 0, f.output.join('\n'));
      const report = JSON.parse(f.output.join('\n'));
      assert.equal(report.state, state);
      assert.deepEqual(report.readGuard.releases, releases);
    });
  }
});

test('doctor reports the stored Codebase Memory graphs and orphans and --fix removes the orphans', async t => {
  const f = fixture(t);
  f.system.nativeHelper = createInstallerSystem({env: f.env}).nativeHelper;
  mkdirSync(f.root);mkdirSync(f.state);
  writeFileSync(f.config, JSON.stringify(ciInstallConfig));
  copyBuiltWindowsJob(f.root);
  const cache = join(f.base, 'cbm-cache'), scripts = join(f.base, 'cbm-cli'), install = join(f.base, 'Programs', 'codebase-memory-mcp');
  mkdirSync(cache, {recursive: true});mkdirSync(scripts);mkdirSync(install, {recursive: true});
  const gone = join(f.state, 'worktrees', 'gone', 'work'), id = codebaseMemoryProjectId(gone);
  writeFileSync(join(cache, id + '.db'), 'x'.repeat(1024 * 1024));
  const stored = join(scripts, 'projects.json');
  writeFileSync(stored, JSON.stringify([{name: id, root_path: gone}, {name: 'user-graph', root_path: join(f.base, 'mine')}]));
  writeFileSync(join(scripts, 'cli'), `const fs=require('node:fs');const file=${JSON.stringify(stored)},list=JSON.parse(fs.readFileSync(file,'utf8'));
    const command=process.argv[4],text=value=>process.stdout.write(JSON.stringify({content:[{type:'text',text:JSON.stringify(value)}]}));
    if(command==='delete_project'){const name=JSON.parse(process.argv[5]).project;fs.writeFileSync(file,JSON.stringify(list.filter(item=>item.name!==name)));text({status:'deleted'});}
    else text({projects:list});`);
  writeFileSync(join(install, 'installed.json'), JSON.stringify({version: '0.12.1', executable: process.execPath,
    sha256: createHash('sha256').update(readFileSync(process.execPath)).digest('hex')}));
  Object.assign(f.env, {CBM_CACHE_DIR: cache, CBM_RUNTIME_DIR: join(f.base, 'cbm-runtime')});
  // The working directory must leave the scratch tree before the fixture removes it (Windows cannot remove a directory that is some process's cwd; t.after hooks run in registration order).
  const previous = process.cwd();process.chdir(scripts);
  try {
  const graphs = async (args: string[]) => {
    f.output.length = 0;await f.run(['doctor', ...(args.length ? [] : ['--offline']), '--json', ...args]);
    return JSON.parse(f.output.join('\n')).checks.find((check: {name: string}) => check.name === 'Codebase Memory graphs');
  };
  const before = await graphs([]);
  assert.match(before.detail, /2 stored graphs \(1\.0 MB\); 1 orphaned \(1\.0 MB\)/);
  const fixed = await graphs(['--fix']);
  assert.match(fixed.detail, /Removed 1 orphaned graph/);
  assert.match((await graphs([])).detail, /1 stored graph \(.*\); 0 orphaned/);
  } finally {process.chdir(previous);}
});

test('offline doctor gives the owner the saved remote and name of a leftover CI branch',async t=>{
  const f=fixture(t);
  mkdirSync(f.root);
  mkdirSync(f.state);
  writeFileSync(f.config, JSON.stringify(ciInstallConfig));
  const state=join(f.state,'factory.sqlite'),identity='00000000-0000-4000-8000-000000000001';
  const repo=join(f.base,'target'),candidate='a'.repeat(40);
  const check={kind:'ci',name:'CI',provider:'github-actions',branchPrefix:'crucible/old-ci',workflow:'ci.yml'} as const;
  const entry:CiBranchCleanup={request:{repo,cwd:repo,target:'main',identity,candidate,base:candidate,state,
    directory:join(f.base,'ci'),policyHash:'policy',check:{...check,remote:'former-origin'}},
    destination:{url:'https://github.com/acme/former.git',repository:'acme/former'}};
  const store=new FactoryStore(state);
  f.cleanup.push(()=>store.close());
  store.rememberCiBranch(entry);
  const warnings=async()=>{
    f.output.length=0;
    assert.equal(await f.run(['doctor','--offline','--json']),0,f.output.join('\n'));
    return JSON.parse(f.output.join('\n')).checks.filter((check:{name:string})=>check.name==='Hosted CI cleanup');
  };
  const [warning]=await warnings();
  assert.equal(warning.status,'WARN');
  assert.ok(warning.detail.includes(`crucible/old-ci/${identity}`),warning.detail);
  assert.match(warning.detail,/acme\/former/);
  assert.match(warning.detail,/former-origin/);
  assert.match(warning.detail,/repository owner/);
  assert.deepEqual(store.pendingCiBranches(),[entry]);
});

test('doctor lists an unrecorded export branch and doctor fix sweeps it',async t=>{
  const f=fixture(t);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  const bare=join(f.base,'public.git');
  mkdirSync(bare);
  const git=new GitDelivery(),command=(...args:string[])=>git.command(bare,...args);
  await command('init','--bare','-b','main');
  const tree=await command('write-tree');
  const base=await command('-c','user.name=Public base','-c','user.email=base@example.invalid','commit-tree',tree,'-m','Public base');
  const branch='crucible/export/leftover';
  await command('update-ref','refs/heads/main',base);
  await command('update-ref','refs/heads/'+branch,base);
  const store=new FactoryStore(join(f.state,'factory.sqlite'));
  try{
    store.registerProject({id:'target',repo:f.root,target:'main',checks:[],ciChecks:[{
      kind:'ci',name:'CI',provider:'github-actions',branchPrefix:'crucible/export',workflow:'ci.yml',
      export:{repository:'acme/public',base:'main',author:'CI <ci@example.invalid>'},
    }]});
    assert.deepEqual(store.pendingCiBranches(),[]);
  }finally{store.close();}
  f.system.inspectCiExports=remoteCi(githubActionsCi(),{exportUrl:url=>{
    assert.equal(url,'https://github.com/acme/public.git');
    return bare;
  }}).inspectExports;
  f.output.length=0;
  assert.equal(await f.run(['doctor','--json']),0,f.output.join('\n'));
  const report=JSON.parse(f.output.join('\n'));
  assert.ok(report.checks.some((check:{name:string;detail:string})=>check.name==='Hosted CI cleanup'&&
    check.detail.includes(branch+' on acme/public')));
  assert.equal(await command('rev-parse','refs/heads/'+branch),base);
  f.output.length=0;
  assert.equal(await f.run(['doctor','--fix','--json']),0,f.output.join('\n'));
  assert.equal(await command('show-ref'),base+' refs/heads/main');
  assert.doesNotMatch(f.output.join('\n'),/awaiting removal/);

});

windowsTest('the compiled Windows job helper; Linux has none to build')('doctor reports a missing or replaced Windows job helper in the selected checkout', async t => {
  const f = fixture(t);
  f.system.nativeHelper = createInstallerSystem({env: f.env}).nativeHelper;
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const built = join(f.root, 'dist', 'src'), helper = join(built, 'windows-job.exe');
  const source = fileURLToPath(new URL('../', import.meta.url));
  cpSync(join(source, 'src'), join(f.root, 'src'), {recursive: true});
  cpSync(join(source, 'package.json'), join(f.root, 'package.json'));
  symlinkSync(join(source, 'node_modules'), join(f.root, 'node_modules'), 'junction');
  const check = async (result: number) => {
    f.output.length = 0;
    assert.equal(await f.run(['doctor', '--offline', '--json']), result, f.output.join('\n'));
    return JSON.parse(f.output.join('\n')).checks.find((entry: {name: string}) => entry.name === 'Windows helper');
  };
  const checkCli = (reason: RegExp) => {
    const result = spawnSync(process.execPath, ['src/cli.ts', 'doctor', '--offline', '--json'], {
      cwd: f.root, env: {...process.env, ...f.env}, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, reason, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, false);
    assert.equal(report.state, f.state);
    assert.equal(report.checks.find((entry: {name: string}) => entry.name === 'Configuration')?.status, 'PASS');
    assert.equal(report.checks.find((entry: {name: string}) => entry.name === 'Windows helper')?.status, 'FAIL');
  };
  unlinkSync(helper);
  assert.match((await check(1)).detail, /missing.*npm run build/i);
  checkCli(/missing.*npm run build/i);
  writeFileSync(helper, 'Replaced executable');
  assert.match((await check(1)).detail, /SHA-256.*npm run build/i);
  checkCli(/SHA-256.*npm run build/i);
  assert.equal(readFileSync(helper, 'utf8'), 'Replaced executable');
  copyBuiltWindowsJob(f.root);
  assert.equal((await check(0)).status, 'PASS');
});

test('doctor reports abandoned test sessions and dashboards with a fenced cleanup command',async t=>{
  const f=fixture(t),session='factory-test-641d9fbf-1820-44c9-bee8-94db616bbf98';
  assert.equal(await f.run(['setup','--yes']),0);
  f.system.testLeftovers=async()=>[
    {kind:'herdr',pid:41,identity:'123',session},
    {kind:'herdr',pid:42,identity:'124',session},
    {kind:'dashboard',pid:43,identity:'125',port:8242},
  ];
  f.output.length=0;
  assert.equal(await f.run(['doctor','--offline','--json']),0);
  const {checks}=JSON.parse(f.output.at(-1)!);
  const check=checks.find((entry:{name:string})=>entry.name==='Leftover test services');
  assert.equal(check?.status,'WARN');
  assert.equal(check.required,false);
  assert.match(check.detail,new RegExp(`${session}.*41.*42`));
  assert.match(check.detail,/dashboard.*8242.*43/i);
  assert.match(check.detail,/node test\/run-tests\.ts --reap/);
});

test('doctor reports unverified scratch evidence alongside the observed services',async t=>{
  const f=fixture(t);
  assert.equal(await f.run(['setup','--yes']),0);
  f.system.testLeftovers=async (report?: (message:string)=>void)=>{
    report?.('Test scratch owner.json is unreadable.');
    return [{kind:'temporal',pid:44,identity:'126'}];
  };
  f.output.length=0;
  assert.equal(await f.run(['doctor','--offline','--json']),0);
  const {checks}=JSON.parse(f.output.at(-1)!);
  const check=checks.find((entry:{name:string})=>entry.name==='Leftover test services');
  assert.equal(check?.status,'WARN');
  assert.match(check.detail,/owner\.json is unreadable/);
  assert.match(check.detail,/Temporal dev server \(PID 44\)/);
});

test('doctor reports test scratch and warns about low space on the state and Temp volumes',async t=>{
  const f=fixture(t);
  assert.equal(await f.run(['setup','--yes']),0);
  const temporary=join(f.base,'Temp','2'),scratch=join(temporary,'herdr-factory-tests');
  mkdirSync(scratch,{recursive:true});
  writeFileSync(join(scratch,'payload'),'scratch bytes');
  f.system.env={...f.env,TEMP:temporary,CRUCIBLE_TEST_SCRATCH_WORKTREE:'0'};
  f.system.freeDisk=path=>{
    if(path===f.state)return 4_000_000_000n;
    assert.equal(path,temporary);
    return 6_000_000_000n;
  };
  const report=async()=>{
    assert.equal(await f.run(['doctor','--offline','--json']),0);
    return Object.fromEntries(JSON.parse(f.output.at(-1)!).checks.map((check:{name:string})=>[check.name,check]));
  };
  const defaults=await report();
  assert.match(defaults['Test scratch'].detail,/13 bytes.*crucible cleanup --scratch/);
  assert.equal(defaults['State volume'].status,'WARN');
  assert.match(defaults['State volume'].detail,/4.00 GB free.*Below 5.00 GB.*crucible cleanup --scratch/);
  assert.equal(defaults['Temp volume'].status,'INFO');
  assert.match(defaults['Temp volume'].detail,/6.00 GB free/);
  f.system.env.CRUCIBLE_DISK_WARNING_GB='7';
  assert.equal((await report())['Temp volume'].status,'WARN');
  assert.equal(readFileSync(join(scratch,'payload'),'utf8'),'scratch bytes');
});

test('doctor reads the release, exit log and watcher detector without writing state', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const installed = readInstallation(f.root)!;
  const queue = new WatchQueue(f.state);
  queue.register({name:'owner'});
  queue.reportDetector();
  queue.close();
  workerLogger(f.state)('exit', {pid:42, code:17, reason:'cause unknown: termination source unavailable',
    detail:'fixture\nworker'});
  const realWorker = createInstallerSystem({env:f.env}).worker;
  f.system.worker = realWorker;
  const contents=()=>readdirSync(f.state).filter(name=>!/^factory\.sqlite-(?:shm|wal)$/.test(name));
  const database=join(f.state,'factory.sqlite');
  const prior=contents(),snapshot=readFileSync(database);
  f.output.length = 0;
  await f.run(['doctor']);
  const report = f.output.join('\n');
  assert.match(report, /Release \| Crucible 4\.5\.6 \(commit aaaaaaa, activated /);
  assert.match(report, /PASS \| Release channel \| stable/);
  assert.match(report, /Last Crucible worker exit.*code 17.*cause unknown: termination source unavailable.*fixture worker/);
  assert.match(report, /Watchers \| 1 listener.*owner/);
  assert.match(report, /Listener \| Done/);
  assert.match(report, /Watcher detector \| Running/);
  assert.deepEqual(contents(), prior);
  assert.deepEqual(readFileSync(database),snapshot);
  f.system.health = async () => ({root:installed.root,state:join(f.base,'other-state'),pid:42,instance:'other'});
  f.output.length = 0;
  await f.run(['doctor']);
  assert.match(f.output.join('\n'), /Watcher detector \| Offline/);
  rmSync(join(f.state, 'releases.json'));
  f.output.length = 0;
  await f.run(['doctor']);
  assert.ok(f.output.includes('PASS | Release | Crucible '+installedVersion));
});

test('doctor fixes recorded stale skills and explains why it keeps edited and unrecorded copies', async t => {
  const f = fixture(t,{setupSuperagent:true});
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const source = superagentSkillSource(f.root);
  const codex = superagentSkillLocation('codex',f.env),claude = superagentSkillLocation('claude',f.env);
  const queue=new WatchQueue(f.state);
  let edited: string;
  try { edited=installSuperagent(queue,f.state,f.root,{...superagentDefaults,name:'edited',tool:'copilot'},f.env).skill; }
  finally { queue.close(); }
  writeFileSync(join(edited,'owner-notes.md'),'Keep my notes');
  cpSync(source,claude,{recursive:true});
  writeFileSync(join(claude,'.crucible-superagent-skill'),'Installed by crucible superagent install.\n');
  const old = readFileSync(join(source,'SKILL.md'),'utf8');
  writeFileSync(join(source,'SKILL.md'),'current');
  const report = async (...flags:string[]) => {
    f.output.length = 0;
    assert.equal(await f.run(['doctor','--json',...flags]),0);
    return JSON.parse(f.output.join('\n')).rows.find((item:{check?:string})=>item.check==='superagent-skill');
  };
  const outdated = await report();
  assert.equal(outdated.ok,false);
  assert.ok(outdated.note.includes(codex));
  assert.ok(outdated.note.includes('crucible doctor --fix'));
  assert.equal(readFileSync(join(codex,'SKILL.md'),'utf8'),old);
  const repaired = await report('--fix');
  assert.equal(repaired.ok,false);
  assert.ok(repaired.note.includes(`Updated superagent skill ${codex}`));
  assert.equal(readFileSync(join(codex,'SKILL.md'),'utf8'),'current');
  assert.ok(repaired.note.includes(edited));
  assert.match(repaired.note,/local edits.*crucible superagent refresh-skill --tool copilot/);
  assert.equal(readFileSync(join(edited,'owner-notes.md'),'utf8'),'Keep my notes');
  assert.ok(repaired.note.includes(claude));
  assert.match(repaired.note,/no recorded.*crucible superagent refresh-skill --tool claude/);
  assert.equal(readFileSync(join(claude,'SKILL.md'),'utf8'),old);
  assert.ok(!(await report()).note.includes('doctor --fix'),'no unmodified stale copies remain');
});

test('doctor fails a running state with no listening superagent and passes after a heartbeat',async t=>{
  const f=fixture(t);
  assert.equal(await f.run(['setup','--answers',f.answerFile]),0,f.output.join('\n'));
  const queue=new WatchQueue(f.state);
  f.cleanup.push(()=>queue.close());
  queue.installSuperagent({name:'lookout',tool:'codex',credential:'11111111-1111-4111-8111-111111111111',
    tokenHash:hashSuperagentToken('test credential'),...superagentDefaults});
  f.system.active=async()=>[{workflowId:'fixture-goal',state:f.state}];
  const doctor=async(expected:number)=>{
    f.output.length=0;
    assert.equal(await f.run(['doctor','--json']),expected,f.output.join('\n'));
    const report=JSON.parse(f.output.join('\n'));
    return report.rows.find((row:{check?:string})=>row.check==='superagent-listeners');
  };
  assert.match((await doctor(1)).note,/Goals are running/);
  queue.superagents.heartbeat({name:'lookout'});
  assert.match((await doctor(0)).note,/1 of 1 reachable \(listening\)/);
  queue.superagents.pause('lookout',true,Date.now(),'helper');
  const paused=await doctor(1);
  assert.match(paused.note,/Goals are running/);
  // Doctor names who paused each listener, in text and JSON (#691).
  assert.match(paused.note,/lookout paused by helper at \d{4}-/);
  assert.deepEqual(paused.paused.map(({name,by}:{name:string;by:string})=>({name,by})),[{name:'lookout',by:'helper'}]);
  queue.superagents.pause('lookout',false);
  assert.equal((await doctor(0)).paused,undefined);
});

test('doctor counts a connected chat as reachable without a heartbeat and fails after a failed delivery (#72)',async t=>{
  const f=fixture(t);
  assert.equal(await f.run(['setup','--answers',f.answerFile]),0,f.output.join('\n'));
  const queue=new WatchQueue(f.state);
  f.cleanup.push(()=>queue.close());
  const actor={name:'lookout',credential:'11111111-1111-4111-8111-111111111111'};
  queue.installSuperagent({name:'lookout',tool:'claude',credential:actor.credential,
    tokenHash:hashSuperagentToken('test credential'),...superagentDefaults});
  f.system.active=async()=>[{workflowId:'fixture-goal',state:f.state}];
  const doctor=async(expected:number)=>{
    f.output.length=0;
    assert.equal(await f.run(['doctor','--json']),expected,f.output.join('\n'));
    const report=JSON.parse(f.output.join('\n'));
    return report.rows.find((row:{check?:string})=>row.check==='superagent-listeners');
  };
  assert.match((await doctor(1)).note,/Goals are running and no superagent is reachable.*crucible superagent connect/);
  queue.connectSuperagentChat(actor,'owner-chat',Date.now());
  const connected=await doctor(0);
  assert.equal(connected.ok,true);
  assert.match(connected.note,/1 of 1 reachable \(chat connected\)/);
  const db=new DatabaseSync(join(f.state,'watcher','queue.sqlite'));
  try{db.prepare("UPDATE watch_superagent_chats SET failure='Message held by permission mode.' WHERE name='lookout'").run();}finally{db.close();}
  const failed=await doctor(1);
  assert.match(failed.note,/lookout: its chat is unreachable\. Reconnect it from the chat with crucible superagent connect/);
  queue.superagents.heartbeat({name:'lookout'});
  assert.match((await doctor(0)).note,/1 of 1 reachable \(listening\)/);
});

test('doctor shows the newer version and honors the installation opt-out',async t=>{
  const f = fixture(t);
  let requests = 0;
  f.system.latestRelease = async (channel,singleRequest) => {
    assert.equal(channel,'stable');
    assert.equal(singleRequest,true);
    requests++;
    return 'v4.6.0';
  };
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  f.output.length = 0;
  assert.equal(await f.run(['doctor']),0,f.output.join('\n'));
  assert.match(f.output.join('\n'),/Release updates \| Update available.*4\.6\.0/);
  assert.equal(requests,1);
  const file = installationFile(f.root);
  writeFileSync(file,JSON.stringify({...readInstallation(f.root),checkForUpdates:false}));
  f.output.length = 0;
  assert.equal(await f.run(['doctor']),0,f.output.join('\n'));
  assert.match(f.output.join('\n'),/Release updates \| Automatic release checks are off/);
  assert.equal(requests,1);
});

test('doctor finishes while the automatic release request is still pending',async t=>{
  const f = fixture(t);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  const factory = join(f.root,'.factory');
  for (const name of readdirSync(factory).filter(name=>name.startsWith('release-check-'))) rmSync(join(factory,name));
  f.output.length = 0;
  const pending = Promise.withResolvers<string>(), started = Promise.withResolvers<void>();
  f.system.latestRelease = () => {started.resolve(); return pending.promise;};
  const doctor = f.run(['doctor']);
  try {
    await Promise.race([started.promise,doctor.then(()=>assert.fail('The check never started.'))]);
    assert.equal(await Promise.race([doctor,delay(250,'still waiting')]),0);
    assert.match(f.output.join('\n'),/release check is in progress/);
  } finally {
    pending.resolve('v4.6.0');
    await doctor;
  }
});

test('doctor diagnoses an offline dashboard and watcher detector without starting them', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const {dashboardInstance, ...profile} = readInstallation(f.root)!;
  assert.ok(dashboardInstance);
  const queue = new WatchQueue(f.state);
  queue.reportDetector();
  queue.close();
  await f.system.stopDashboard!({...profile, dashboardInstance});
  const starts = f.calls.filter(call => call === 'dashboard').length;
  for (const started of [true, false]) {
    if (!started) writeFileSync(installationFile(f.root), JSON.stringify(profile));
    f.output.length = 0;
    assert.equal(await f.run(['doctor']), started ? 1 : 0, f.output.join('\n'));
    const dashboard = f.output.find(line => line.includes(' | Dashboard | '));
    assert.ok(dashboard, f.output.join('\n'));
    assert.ok(dashboard.startsWith(started ? 'FAIL | ' : 'WARN | '), dashboard);
    assert.ok(dashboard.includes(`crucible dashboard --no-open --state "${f.state}"`), dashboard);
    assert.match(f.output.join('\n'), /^WARN \| Watcher detector \| .*watcher events are not being detected/im);
    assert.equal(f.calls.filter(call => call === 'dashboard').length, starts);
  }
});

test('doctor uses the selected state’s recorded dashboard port', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const credentials = dashboardCredentials(f.state, f.env.LOCALAPPDATA);
  mkdirSync(credentials);
  const port = 8241, instance = 'new-fixture', pid = 4321;
  const record = dashboardRecordFile(credentials);
  const saved = JSON.stringify({port, pid, instance, processIdentity: '123', root: f.root, identity: 'fixture'});
  writeFileSync(record, saved);
  f.system.health = async requested => requested === port
    ? {root: f.root, state: f.state, pid, instance} : undefined;
  f.system.portBusy = async requested => [8240, port].includes(requested);
  const queue = new WatchQueue(f.state);
  queue.reportDetector();
  queue.close();
  f.output.length = 0;
  assert.equal(await f.run(['doctor']), 0, f.output.join('\n'));
  assert.ok(f.output.includes(`PASS | Dashboard | ${ownerOrigin(f.state,8241)}/`),'doctor prints the owner origin');
  assert.match(f.output.join('\n'), /^PASS \| Watcher detector \| Running/m);
  assert.equal(readFileSync(record, 'utf8'), saved);
});

test('doctor reports missing dashboard states and leaves current and legacy runtime folders intact',async t=>{
  const f=fixture(t);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  const port=9321,pid=process.pid;
  function runtime(name:string,{legacy=false,present=false}={}){
    const state=join(f.base,name);
    const directory=(legacy?legacyDashboardCredentials:dashboardCredentials)(state,f.base);
    if(present)mkdirSync(state);
    mkdirSync(directory);
    const record=JSON.stringify({state:legacy?undefined:state,port,pid,processIdentity:'1',identity:'fixture',root:f.root,instance:'fixture'});
    writeFileSync(dashboardRecordFile(directory),record);
    writeFileSync(join(directory,'owner-key'),'fixture');
    return {state,directory,record};
  }
  const stale=runtime('removed-state'),present=runtime('present-state',{present:true});
  const unknown=runtime('unrecorded-legacy-state',{legacy:true});
  const registered=runtime('registered-legacy-state',{legacy:true});
  registerInstallationState(readInstallation(f.root)!,registered.state);
  const outside=join(f.base,'junction-target');
  mkdirSync(outside);
  const linked=dashboardCredentials(join(f.base,'linked-state'),f.base);
  writeFileSync(dashboardRecordFile(outside),stale.record);
  symlinkSync(outside,linked,'junction');

  for(const flag of ['--fix','--offline']){
    f.output.length=0;
    assert.equal(await f.run(['doctor',flag]),0,f.output.join('\n'));
    for(const entry of [stale,registered,present,unknown]){
      assert.ok(existsSync(entry.directory),`${flag} removed ${entry.directory}`);
      assert.equal(readFileSync(dashboardRecordFile(entry.directory),'utf8'),entry.record);
      assert.equal(readFileSync(join(entry.directory,'owner-key'),'utf8'),'fixture');
    }
    const report=f.output.filter(line=>line.includes(' | Dashboard runtime | '));
    assert.equal(report.length,2,report.join('\n'));
    for(const entry of [stale,registered]){
      const line=report.find(line=>line.includes(entry.directory));
      assert.ok(line,report.join('\n'));
      assert.ok(line.includes(entry.state),line);
      assert.match(line,new RegExp(`port ${port}, PID ${pid}.*delete.*by hand.*nothing listens`,'i'));
    }
  }
  assert.equal(readFileSync(dashboardRecordFile(linked),'utf8'),stale.record);
});

test('setup reports failed prerequisites in a dry run', async t => {
  const f = fixture(t);
  for (const name of ['git', 'reg.exe', 'docker --version', 'docker compose version', 'docker info', 'hc',
    'gh', 'codex auth', 'copilot']) f.missing.add(name);
  f.system.windowsBuild = 9000;
  f.system.nodeVersion = '22.0.0';
  writeFileSync(f.answerFile, 'Q11: example/project\n');
  assert.equal(await f.run(['setup', '--answers', f.answerFile, '--dry-run']), 1);
  for (const label of [...(windows ? ['Windows', 'long paths'] : []), 'Node', 'Git', 'Docker', 'Compose', 'Herdr', 'GitHub'])
    assert.match(f.output.join('\n'), new RegExp(label, 'i'));
  assert.equal(existsSync(f.root), false);
});

test('setup with an Azure DevOps project checks the Azure CLI, its extension and the sign-in', async t => {
  const f = fixture(t);
  f.missing.add('gh');
  f.missing.add('az devops project show --project Shop --org https://dev.azure.com/acme --output json');
  writeFileSync(f.answerFile, 'Q11: https://dev.azure.com/acme/Shop\n');
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 1, f.output.join('\n'));
  const lines = f.output.join('\n');
  assert.match(lines, /PASS \| Azure CLI/);
  assert.match(lines, /PASS \| Azure DevOps extension/);
  assert.match(lines, /FAIL \| Azure DevOps sign-in \|.*az login.*project Shop exists/);
  assert.doesNotMatch(lines, /FAIL \| GitHub/, 'GitHub is not needed then');
});

test('setup says that a tracker is away instead of asking for a sign-in (#195)', async t => {
  for (const [answer, name, refused, error] of [
    ['example/project', 'GitHub', ['gh auth status', 'gh api'], 'error connecting to api.github.com\ncheck your internet connection'],
    ['https://dev.azure.com/acme/Shop', 'Azure DevOps', ['az devops project'], "ProxyError: HTTPSConnectionPool(host='dev.azure.com')"],
  ] as const) {
    const f = fixture(t), run = f.system.run!;
    let said:string = error;
    f.system.run = (command, args, ...rest) => refused.some(start => [command, ...args].join(' ').startsWith(start))
      ? {ok: false, text: '', error: args[0] === 'auth' ? 'The token in GH_TOKEN is invalid.' : said} : run(command, args, ...rest);
    writeFileSync(f.answerFile, `Q11: ${answer}\n`);
    assert.equal(await f.run(['setup', '--answers', f.answerFile]), 1);
    assert.match(f.output.join('\n'), new RegExp(`FAIL \\| ${name} sign-in \\| ${name} can't be reached right now`));
    said = 'HTTP 401: Bad credentials';
    f.output.length = 0;
    assert.equal(await f.run(['setup', '--answers', f.answerFile]), 1);
    assert.match(f.output.join('\n'), new RegExp(`FAIL \\| ${name} sign-in \\| Run (?:gh auth|az) login`));
  }
});

const expectedSetupModels = {
  codex: {default: testModel.modelId, developer: testModel.modelId, verifier: 'gpt-6.2-astra', rulingReview: 'gpt-6.2-astra'},
  copilot: {default: testModel.modelId, developer: testModel.modelId, verifier: 'gpt-6.2-astra', rulingReview: 'gpt-6.2-astra'},
  claude: {default: 'claude-sonnet-5-6', developer: 'claude-sonnet-5-6', verifier: 'claude-opus-5-6', rulingReview: 'claude-opus-5-6'},
};

for (const cli of ['codex', 'copilot', 'claude'] as const) {
  test(`setup proposes catalog-checked product defaults for ${cli}`, async t => {
    const f = fixture(t);
    for (const other of Object.keys(fixtureModels)) if (other !== cli) f.missing.add(other + ' auth');
    assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
    const expected = expectedSetupModels[cli];
    const config = JSON.parse(readFileSync(f.config, 'utf8'));
    assert.deepEqual(config.default, {cli, model: expected.default, reasoning: 'medium'});
    const output = f.output.join('\n');
    assert.ok(output.includes(`PASS | orchestrator model and effort | ${cli} / ${expected.default} / medium`));
    assert.ok(output.includes(`PASS | triage model and effort | ${cli} / ${expected.default} / medium`));
    for (const role of ['developer', 'verifier', 'rulingReview'] as const) {
      // One effort policy by model line (#784): OpenAI reviewers at high, everything else at medium.
      const effort = cli === 'claude' || role === 'developer' ? 'medium' : 'high';
      assert.ok(output.includes(`PASS | ${role} model and effort | ${cli} / ${expected[role]} / ${effort}`), output);
    }
    assert.doesNotMatch(output, /haiku/i);
  });
}

test('setup requires an explicit model when only Claude fixture models are available', async t => {
  const f = fixture(t);
  f.system.catalog = async cli => ({present: cli === 'claude', signedIn: cli === 'claude',
    models: fixtureModels[cli].filter(({id}) => /haiku/i.test(id))});
  assert.equal(await f.run(['setup', '--yes']), 1, f.output.join('\n'));
  const output = f.output.join('\n');
  assert.match(output, /choose a model and effort explicitly/i);
  assert.doesNotMatch(output, /haiku/i);
  assert.equal(existsSync(f.config), false);
});

windowsTest('Windows Server and WSL2 advice')('setup and doctor give Windows Server Docker alternatives and allow existing Temporal without Docker', async t => {
  const f = fixture(t);
  f.system.windowsBuild = 20348;
  f.missing.add('docker');
  for (const args of [['setup', '--yes'], ['doctor']]) {
    f.output.length = 0;
    assert.equal(await f.run(args), 1);
    const output = f.output.join('\n');
    assert.match(output, /FAIL \| Docker \| .*Docker Engine in WSL2.*DOCKER_HOST.*existing Temporal server/i);
    assert.match(output, /FAIL \| Docker Compose \| .*Docker Compose v2/i);
    assert.match(output, /FAIL \| Docker engine \| .*WSL2.*DOCKER_HOST/i);
  }
  writeFileSync(f.answerFile, 'Q3: {mode: existing, address: temporal.example:7233}\n');
  f.output.length = 0;
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /SKIP \| Docker \|/);
  assert.ok(!f.calls.some(call => call.includes('--no-recreate')));
});

windowsTest('Docker Desktop is the Windows engine; Linux runs Docker Engine as a system service')('doctor says bundled Temporal on Docker Desktop does not come back after an unattended reboot (#793)', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const run = f.system.run!;
  let engine = 'Docker Desktop';
  f.system.run = (command, args, cwd, env) => command === 'docker' && args.join(' ') === 'info --format {{.OperatingSystem}}'
    ? {ok: true, text: engine + '\n'} : run(command, args, cwd, env);
  f.output.length = 0;
  assert.equal(await f.run(['doctor']), 0, f.output.join('\n'));
  const output = f.output.join('\n');
  assert.match(output, /WARN \| Docker start at boot \| Docker Desktop starts only when you sign in to Windows.*unattended reboot/);
  assert.match(output, /Docker Engine as a service that starts at boot/);
  assert.match(output, /temporal server start-dev\) as a service and choose it as an existing Temporal server/);
  engine = 'Ubuntu 24.04 LTS';
  f.output.length = 0;
  assert.equal(await f.run(['doctor']), 0, f.output.join('\n'));
  assert.doesNotMatch(f.output.join('\n'), /Docker start at boot/, 'a service-mode engine starts without a sign-in');
  const existing = fixture(t);
  writeFileSync(existing.answerFile, 'Q3: {mode: existing, address: temporal.example:7233}\n');
  assert.equal(await existing.run(['setup', '--answers', existing.answerFile]), 0, existing.output.join('\n'));
  const existingRun = existing.system.run!;
  existing.system.run = (command, args, cwd, env) => command === 'docker' && args.join(' ') === 'info --format {{.OperatingSystem}}'
    ? {ok: true, text: 'Docker Desktop\n'} : existingRun(command, args, cwd, env);
  existing.output.length = 0;
  await existing.run(['doctor']);
  assert.match(existing.output.join('\n'), /Docker engine/);
  assert.doesNotMatch(existing.output.join('\n'), /Docker start at boot/, 'an existing Temporal server does not depend on Docker');
});

test('setup dry run reports skipped backend probes and leaves the state untouched', async t => {
  const f = fixture(t);
  writeFileSync(f.answerFile, 'Q6: false\n');
  const probeArtifact = join(f.base, 'backend-probe');
  f.system.catalog = async cli => {
    writeFileSync(probeArtifact, 'a backend was probed');
    return {present: cli === 'codex', signedIn: cli === 'codex', models: fixtureModels[cli]};
  };
  assert.equal(await f.run(['setup', '--answers', f.answerFile, '--dry-run']), 0, f.output.join('\n'));
  assert.equal(existsSync(probeArtifact), false);
  assert.match(f.output.join('\n'), /not checked in a dry run: .*backend/i);
  assert.equal(existsSync(f.state), false);
  assert.equal(existsSync(f.config), false);
  for (const [invalid, error] of [
    ['[false]', /Use the fields listed in the question/],
    ['Q99: true', /answers key is unknown/],
    ['Q4: {cli: invalid, model: fixture, reasoning: low}', /Q4.*cli must be/],
    ['Q5: {developer: {cli: codex, model: fixture}}', /Q5.*all three fields/],
    ['Q6: maybe', /Q6.*Enter true or false/],
    ['Q8: 4', /Q8.*Enter 1, 2 or 3/],
  ] as const) {
    writeFileSync(f.answerFile, invalid);
    f.output.length = 0;
    assert.equal(await f.run(['setup', '--answers', f.answerFile, '--dry-run']), 1);
    assert.match(f.output.join('\n'), error);
  }
  assert.equal(existsSync(probeArtifact), false);
  writeFileSync(f.answerFile, 'Q6: false\n');
  f.output.length = 0;
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  assert.ok(existsSync(probeArtifact));
  assert.equal(JSON.parse(readFileSync(f.config, 'utf8')).permissions.yolo, false);
});

test('setup relinks an existing installation only after goals drain and the owner answers yes', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const custom = join(f.base, 'custom-state');
  f.system.linked = () => ({root: f.root, valid: f.calls.filter(call => call === 'link').length > 1});
  f.system.knownStates = async () => [custom];
  f.system.active = async (_profile, states) => {
    assert.ok(states.some(state => samePath(state, custom)));
    return [{workflowId: 'goal-123', state: custom}];
  };
  assert.equal(await f.run(['setup', '--yes']), 1);
  assert.match(f.output.join('\n'), /Drain these goals.*goal-123/s);
  assert.deepEqual(f.questions, []);
  assert.equal(f.calls.filter(call => call === 'link').length, 1);

  f.system.active = async () => [];
  assert.equal(await f.run(['setup', '--yes']), 1);
  assert.match(f.questions.at(-1)!, /link both commands/i);
  assert.equal(f.calls.filter(call => call === 'link').length, 1);
  f.system.ask = async () => 'yes';
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  assert.equal(f.calls.filter(call => call === 'link').length, 2);
});

test('setup offers only update or separate when a port already listens', async t => {
  const f = fixture(t);
  const listener = createServer();
  await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => listener.close(() => resolve())));
  const address = listener.address();
  assert.ok(address && typeof address !== 'string');
  f.system.portBusy = port => new Promise(resolve => {
    const probe = createServer();
    probe.once('error', () => resolve(true));
    probe.listen(port === 8240 ? address.port : 0, '127.0.0.1', () => probe.close(() => resolve(false)));
  });
  assert.equal(await f.run(['setup']), 1);
  assert.match(f.questions[0]!, /Update the existing installation.*second, separate/is);
  assert.equal(existsSync(f.root), false);
});

test('a second install uses separate state, configuration, command links, and ports', async t => {
  const f = fixture(t);
  mkdirSync(f.state);
  writeFileSync(join(f.state, 'original'), 'leave this in place');
  f.system.run = (command, args, cwd, env) => {
    if (args[0] === 'clone') seedBundledSkill(args.at(-1)!);
    if (command === 'npm' && args[0] === 'run' && args[1] === 'build') copyBuiltWindowsJob(cwd!);
    if (args[0] === 'branch') return {ok: true, text: 'main'};
    if (args[0] === 'rev-parse') return {ok: true, text: 'a'.repeat(40)};
    if (command === 'reg.exe') return {ok: true, text: 'LongPathsEnabled REG_DWORD 0x1'};
    if (args.includes('core.longpaths')) return {ok: true, text: 'global true'};
    if (command === 'git' && args[0] === '--version') return {ok: true, text: 'git version 2.47.0'};
    if (args.includes('--no-recreate')) {
      assert.equal(env?.HERDR_TEMPORAL_PORT, '7234');
      assert.equal(env?.HERDR_TEMPORAL_UI_PORT, '8234');
      assert.equal(cwd, f.root + '-second');
    }
    return {ok: true, text: ''};
  };
  let linked: string | undefined, started = false;
  f.system.link = async profile => {
    assert.equal(profile.prefix, join(f.state + '-second', 'commands'));
    linked = profile.root;
  };
  f.system.linked = () => ({root: linked, valid: !!linked});
  f.system.startDashboard = async profile => {
    assert.equal(profile.answers.Q9.port, 8241);
    started = true;
    return {instance: 'second'};
  };
  f.system.health = async port => started && port === 8241 ?
    {state: f.state + '-second', root: f.root + '-second', pid: 4321, instance: 'second'} : undefined;
  assert.equal(await f.run(['setup', '--yes', '--separate']), 0, f.output.join('\n'));
  assert.equal(readFileSync(join(f.state, 'original'), 'utf8'), 'leave this in place');
  assert.ok(existsSync(join(f.state + '-second', 'config.json')));
  const task = readInstallation(f.root + '-second')!.dashboardTask;
  assert.ok(task?.action.arguments.endsWith(`--state "${f.state}-second"`));
});

test('existing paths require consent before any install command uses them', async t => {
  const f = fixture(t);
  mkdirSync(f.root);
  assert.equal(await f.run(['setup', '--yes']), 1);
  assert.equal(f.calls.some(call => /^npm |^git clone/.test(call)), false);
});

test('doctor verifies normalized paths and leaves a live worker and files untouched', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const config = readFileSync(f.config), calls = f.calls.length;
  const source = `
    import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts', import.meta.url).href)};
    const store = new FactoryStore(${JSON.stringify(join(f.state, 'factory.sqlite'))});
    const release = store.claimRunner({address: '127.0.0.1:7233', namespace: 'default', taskQueue: 'fixture', identity: 'fixture'},
      ${JSON.stringify(f.root)}, {state:${JSON.stringify(f.state)}});
    process.on('SIGINT', () => { release(); store.close(); process.exit(0); });
    console.log('ready');
    setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
    cwd: f.base, env: {...process.env, ...f.env}, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exit = once(child, 'close');
  f.cleanup.push(async () => { if (child.exitCode === null) child.kill(); await exit; });
  await Promise.race([once(child.stdout!, 'data'), exit.then(() => assert.fail('Fake worker exited before readiness'))]);
  const owner = () => {
    const store = new FactoryStore(join(f.state, 'factory.sqlite'), {readOnly: true});
    try { return store.runnerOwner(); } finally { store.close(); }
  };
  const worker = owner();
  assert.equal(worker?.pid, child.pid);
  f.system.worker = createInstallerSystem({env: f.env}).worker;
  const rootJunction = join(f.base, 'checkout-junction'), stateJunction = join(f.base, 'state-junction');
  await import('node:fs').then(fs => {
    fs.symlinkSync(f.root, rootJunction, 'junction');
    fs.symlinkSync(f.state, stateJunction, 'junction');
  });
  f.system.health = async () => ({root: rootJunction + '/', state: stateJunction + '/', pid: 1, instance: 'fixture'});
  assert.equal(await f.run(['doctor']), 0, f.output.join('\n'));
  assert.equal(child.exitCode, null);
  assert.deepEqual(owner(), worker);
  assert.match(f.output.join('\n'), /PASS \| Worker \| The matching worker is running/);
  assert.deepEqual(readFileSync(f.config), config);
  // Reading the autostart timer is not a change, although its name holds "dashboard".
  const reads = /^(systemctl --user (show-environment|is-enabled|is-active)|loginctl show-user)\b/;
  assert.equal(f.calls.slice(calls).some(call => !reads.test(call) && /stop|activate|dashboard|--no-recreate/.test(call)), false);
  f.missing.add('namespace');
  f.system.health = async () => ({root: f.base, state: f.state, pid: 1, instance: 'foreign'});
  assert.equal(await f.run(['doctor']), 1);
  assert.match(f.output.join('\n'), /FAIL.*namespace/i);
  assert.match(f.output.join('\n'), /FAIL.*dashboard/i);
});

test('configuration changes are shown and require approval even with an answers file', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0);
  const before = readFileSync(f.config);
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 1);
  assert.match(f.output.join('\n'), /~ projectDefaults.review.firstPassVerifiers = 2/);
  assert.deepEqual(readFileSync(f.config), before);
  f.system.ask = async prompt => {
    assert.match(prompt, /existing global configuration/);
    return 'yes';
  };
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  assert.equal(JSON.parse(readFileSync(f.config, 'utf8')).projectDefaults.review.firstPassVerifiers, 2);
  const backups = readdirSync(f.base).filter(name => /^config\.json\.before-\d{4}-/.test(name));
  assert.equal(backups.length, 1);
  assert.deepEqual(readFileSync(join(f.base, backups[0]!)), before);
  assert.ok(f.output.some(line => line.includes(join(f.base, backups[0]!))));
});

windowsTest('.cmd shims on PATH run through cmd.exe')('full setup uses fake commands on PATH with an answers file and stores the Compose credential locally', async t => {
  const f = fixture(t);
  const tools = join(f.base, 'fake-path'), script = join(f.base, 'commands.mjs');
  mkdirSync(tools);
  writeFileSync(script, `
    import {mkdirSync} from 'node:fs';
    const name=process.argv[2], args=JSON.parse(process.env.FIXTURE_ARGS);
    if(name==='git'){
      if(args[0]==='clone')mkdirSync(args.at(-1));
      if(args[0]==='branch')console.log('main');
      if(args[0]==='rev-parse')console.log('f'.repeat(40));
      if(args.includes('core.longpaths'))console.log('global true');
    }
    if(name==='reg')console.log('LongPathsEnabled    REG_DWORD    0x1');
    if(name==='docker' && args.includes('--no-recreate') && !/^[a-f0-9]{64}$/.test(process.env.HERDR_TEMPORAL_DB_PASSWORD))process.exit(2);
    if(name==='codex'||name==='copilot'||name==='claude')console.log(JSON.stringify({signedIn:name==='codex'}));
  `);
  for (const name of ['git', 'docker', 'gh', 'hc', 'codex', 'claude', 'copilot', 'reg', 'where', 'npm'])
    writeFileSync(join(tools, name + '.cmd'), `@echo off\r\n"%FIXTURE_NODE%" "%FIXTURE_SCRIPT%" ${name}\r\n`);
  const fallback = f.system.run!;
  f.system.run = (name, args, cwd, extra) => {
    const shim = name.replace(/\.exe$/, '');
    assert.ok(existsSync(join(tools, shim + '.cmd')), name);
    const result = spawnSync(process.env.ComSpec!, ['/d', '/c', shim + '.cmd'], {cwd: cwd ?? f.base, windowsHide: true,
      encoding: 'utf8', env: {Path: tools, SystemRoot: process.env.SystemRoot, FIXTURE_NODE: process.execPath, FIXTURE_SCRIPT: script,
        FIXTURE_ARGS: JSON.stringify(args), ...extra}});
    if (args.includes('--no-recreate') || name === 'npm' && args[0] === 'run' && args[1] === 'build') fallback(name, args, cwd);
    return {ok: result.status === 0, text: (result.stdout ?? '').trim()};
  };
  f.system.catalog = async cli => ({
    present: existsSync(join(tools, cli + '.cmd')),
    signedIn: JSON.parse(f.system.run!(cli, ['auth', 'status']).text).signedIn,
    models: fixtureModels[cli],
  });
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  assert.equal(existsSync(join(f.env.CLAUDE_CONFIG_DIR, 'skills', superagentSkill)), false);
  assert.equal(existsSync(join(f.state,'watcher','queue.sqlite')),false,'Q14 can opt out of registering the superagent');
  const secret = readFileSync(join(f.state, 'temporal', 'postgres-password'), 'utf8');
  assert.match(secret, /^[a-f0-9]{64}$/);
  assert.ok(!f.output.join('\n').includes(secret));
  assert.ok(samePath(JSON.parse(readFileSync(join(f.root, '.factory', 'installation.json'), 'utf8')).root, f.root));
  assert.match(f.output.join('\n'), /PASS \| Both command links/);
});

test('update names in-flight goals and backs up SQLite before activating a version tag', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const held = {workflowId: 'goal-held', state: f.state, title: 'Held for owner',
    blockedTickets: [{key: 'export', url: 'https://github.com/acme/widgets/issues/13'}]};
  for (const goal of [{workflowId: 'goal-running', state: f.state}, held]) {
    f.system.active = async () => [goal];
    const calls = f.calls.length;
    const output = f.output.length;
    assert.equal(await f.run(['update']), 1);
    assert.match(f.output.slice(output).join('\n'), /Drain these goals[\s\S]*no Temporal service to replay running goals/);
    assert.ok(f.output.slice(output).some(line => line.includes(goal.workflowId)));
    assert.ok(!f.calls.slice(calls).some(call => /^activate/.test(call)));
  }
  f.system.active = async () => [];
  const nextVersion = '4.6.0';
  const backups = join(f.state, 'backups');
  f.system.activate = async (_profile, next, _states, beforeStop) => {
    assert.equal(next, 'b'.repeat(40));
    await beforeStop();
    const files = readdirSync(backups).filter(name => /^factory-before-.*\.sqlite$/.test(name));
    assert.equal(files.length, 1);
    assert.ok(readFileSync(join(backups, files[0]!)).subarray(0, 15).equals(Buffer.from('SQLite format 3')));
    writeFileSync(join(f.root,'package.json'), JSON.stringify({name:'crucible',version:nextVersion}));
    f.calls.push('activate');
  };
  assert.equal(await f.run(['update', 'v'+nextVersion]), 0, f.output.join('\n'));
  assert.ok(f.calls.includes('activate'));
  assert.ok(f.calls.some(call => call.startsWith('git fetch ') && call.endsWith(' refs/tags/v'+nextVersion)));
  assert.equal(readReleaseHistory(f.state).at(-1)?.version, nextVersion);
  assert.ok(f.output.includes('4.5.6 -> 4.6.0'));
  assert.match(f.output.at(-1)!, /Installed Crucible 4\.6\.0 \(commit bbbbbbb, activated /);
});

// Public #51: the 85-file list buried the outcome, and a long step looked like a hang.
test('update ends with one outcome line, summarizes the changed files and prints progress during long steps', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const beats: string[] = [];
  f.system.heartbeat = label => { beats.push('start ' + label); return () => { beats.push('stop ' + label); }; };
  f.system.activate = async (_profile, _next, _states, beforeStop) => {
    await beforeStop();
    writeFileSync(join(f.root,'package.json'), JSON.stringify({name:'crucible',version:'4.6.0'}));
  };
  assert.equal(await f.run(['update', 'v4.6.0']), 0, f.output.join('\n'));
  assert.deepEqual(beats, ['start activating 4.6.0', 'stop activating 4.6.0']);
  assert.ok(f.calls.some(call => call.startsWith('git diff --shortstat ')));
  assert.ok(!f.calls.some(call => call.startsWith('git diff --stat ')));
  assert.match(f.output.at(-1)!, /\nUpdated 4\.5\.6 -> 4\.6\.0 \(stable\)\. Database backups: 1 in .*\. Restarted: worker and dashboard\.$/);
  assert.match(f.output.at(-1)!, /No release notes for this version range\. The changes are listed at https:\/\/github\.com\/.*\/releases\/tag\/v4\.6\.0\./);
});

test('update refreshes each recorded skill once, including copies shared with another state', async t=>{
  const f=fixture(t,{setupSuperagent:true});
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  const source=superagentSkillSource(f.root),codex=superagentSkillLocation('codex',f.env);
  const otherState=join(f.base,'other-state'),queue=new WatchQueue(otherState);
  f.cleanup.push(()=>queue.close());
  const copilot=installSuperagent(queue,otherState,f.root,{...superagentDefaults,name:'first',tool:'copilot'},f.env).skill;
  installSuperagent(queue,otherState,f.root,{...superagentDefaults,name:'second',tool:'copilot'},f.env);
  const claude=superagentSkillLocation('claude',f.env),before=readFileSync(join(source,'SKILL.md'),'utf8');
  cpSync(source,claude,{recursive:true});
  f.system.activate=async (_profile,_next,_states,beforeStop)=>{
    await beforeStop();
    mkdirSync(join(source,'references'));
    writeFileSync(join(source,'references','watchers.md'),'new reference');
    writeFileSync(join(source,'SKILL.md'),'new release');
  };
  f.output.length=0;
  assert.equal(await f.run(['update','v4.6.0']),0,f.output.join('\n'));
  for(const copy of [codex,copilot]){
    assert.equal(readFileSync(join(copy,'SKILL.md'),'utf8'),'new release');
    assert.equal(readFileSync(join(copy,'references','watchers.md'),'utf8'),'new reference');
    assert.equal(f.output.filter(line=>line.startsWith(`Updated superagent skill ${copy}`)).length,1);
  }
  assert.equal(readFileSync(join(claude,'SKILL.md'),'utf8'),before);
  writeFileSync(join(source,'references','watchers.md'),'another release');
  assert.equal(await f.run(['doctor','--fix']),0,f.output.join('\n'));
  assert.equal(readFileSync(join(copilot,'references','watchers.md'),'utf8'),'another release');
  removeSuperagent(queue,otherState,'first',f.env);
  assert.ok(existsSync(copilot),'the second identity still uses this copy');
  removeSuperagent(queue,otherState,'second',f.env);
  assert.ok(!existsSync(copilot),'removal uses the most recently installed digest');
});

test('update backs up the watcher queue with its registrations under the state backups folder',async t=>{
  const f = fixture(t);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  const queue = new WatchQueue(f.state);
  try { queue.register({name:'owner'}); } finally { queue.close(); }
  const watcher = join(f.state,'watcher');
  const backups = join(f.state,'backups');
  f.system.activate = async (_profile,_next,_states,beforeStop) => {
    await beforeStop();
    assert.deepEqual(readdirSync(watcher).filter(name=>/^queue-before-.*\.sqlite$/.test(name)),[]);
    const files = readdirSync(backups).filter(name=>/^queue-before-.*\.sqlite$/.test(name));
    assert.equal(files.length,1);
    assert.ok(readdirSync(backups).some(name=>/^factory-before-.*\.sqlite$/.test(name)));
    using database = new DatabaseSync(join(backups,files[0]!),{readOnly:true});
    assert.equal(database.prepare('SELECT name FROM watch_registrations').get()?.name,'owner');
  };
  assert.equal(await f.run(['update','v4.6.0']),0,f.output.join('\n'));
  assert.match(f.output.join('\n'),/Database backup .*queue-before-/);
});

for (const managed of [false, true]) for (const location of ['default state', 'named state', 'backup directory', 'legacy backup directory']) {
  test(`update refuses a ${location} inside the checkout ${managed ? 'with' : 'without'} an installation record`, async t => {
    const f = fixture(t);
    if (managed) assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
    else {
      mkdirSync(join(f.root, '.git'), {recursive: true});
      mkdirSync(join(f.root, 'src'));
      writeFileSync(join(f.root, 'src', 'cli.ts'), '');
      writeFileSync(join(f.root, 'package.json'), '{"name":"crucible"}');
    }
    const inside = join(f.root, 'dist', 'state');
    mkdirSync(inside, {recursive: true});
    const state = location.endsWith('state') ? inside : f.state;
    mkdirSync(state, {recursive: true});
    new FactoryStore(join(state, 'factory.sqlite')).close();
    f.system.env = {...f.env, CRUCIBLE_DEFAULT_STATE: location === 'default state' ? inside : f.state};
    if (managed && location === 'default state') {
      const profile = readInstallation(f.root)!;
      writeFileSync(installationFile(f.root), JSON.stringify({...profile, state: inside}));
    }
    if (location.endsWith('directory'))
      symlinkSync(inside, join(state, location === 'backup directory' ? 'backups' : 'watcher'), 'junction');
    const before = readdirSync(inside);
    f.calls.length = 0;
    f.output.length = 0;
    f.system.linked = () => ({root: f.root, valid: true});
    f.system.knownStates = async () => assert.fail('Explicit paths must be checked before state discovery.');

    const args = ['update', 'v4.6.0', ...(location === 'named state' ? ['--state', inside] : [])];
    assert.equal(await f.run(args), 1, f.output.join('\n'));
    assert.match(f.output.join('\n'), /outside the checkout/i);
    assert.ok(!f.calls.some(call => call === 'activate' || call.startsWith('git fetch ')));
    assert.deepEqual(readdirSync(inside), before);
  });
}

test('a downgrade to the other channel without an installed changelog reports that there are no notes',async t=>{
  const f = fixture(t);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  const changelog = join(f.root,'CHANGELOG.md');
  writeFileSync(changelog,'## 4.5.5\n\n### What changed\n\n- Fixture change\n\n### What to do after updating\n\n- Old checkout instructions\n');
  f.output.length = 0;
  f.system.activate = async (_profile,_next,_states,beforeStop) => {
    await beforeStop();
    rmSync(changelog);
    writeFileSync(join(f.root,'package.json'),JSON.stringify({name:'crucible',version:'4.5.5'}));
  };
  // A same-channel downgrade is refused (#871); returning to an older release switches channel.
  assert.equal(await f.run(['update','v4.5.5-canary.20261201','--channel','canary']),0,f.output.join('\n'));
  assert.match(f.output.join('\n'),/4\.5\.5-canary\.20261201 is older than the installed 4\.5\.6\. Returning to it restores the upgrade backup/);
  assert.match(f.output.at(-1)!,/No release notes for this version range/);
  assert.doesNotMatch(f.output.at(-1)!,/Old checkout instructions/);
});

test('update --check reports the stable release without inspecting services or writing state', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.output.length = 0;
  f.calls.length = 0;
  const original = readFileSync(installationFile(f.root), 'utf8');
  const states = readdirSync(f.state);
  f.system.latestRelease = async channel => {
    assert.equal(channel, 'stable');
    return 'v4.6.0';
  };
  f.system.knownStates = async () => assert.fail('A release check must not inspect processes or Temporal');
  f.system.activate = async () => assert.fail('A release check must not activate');
  assert.equal(await f.run(['update', '--check', '--json']), 0, f.output.join('\n'));
  assert.deepEqual(JSON.parse(f.output.join('\n')), {
    status:'available', currentVersion:'4.5.6', currentChannel:'stable', version:'4.6.0', channel:'stable', tag:'v4.6.0',
  });
  assert.deepEqual(f.calls, []);
  assert.equal(readFileSync(installationFile(f.root), 'utf8'), original);
  assert.deepEqual(readdirSync(f.state), states);
});

test('update reports the current version without fetching when the release is already installed', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.output.length = 0;
  f.calls.length = 0;
  f.system.latestRelease = async () => 'v'+installedVersion;
  f.system.active = async () => assert.fail('No goals need to drain for a no-op');
  assert.equal(await f.run(['update']), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /already on the latest version/);
  assert.ok(!f.calls.some(call => call.startsWith('git fetch ')));
});

test('update advances an installed canary through a same-day sequence and the next day', async t => {
  const f = fixture(t);
  const first = '4.6.0-canary.20261204', second = first+'.2', nextDay = '4.6.0-canary.20261205';
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const commits = new Map([first,second,nextDay].map((version,index)=>['refs/tags/v'+version, String(index+1).repeat(40)]));
  let head = 'a'.repeat(40), fetched: string|undefined;
  const run = f.system.run!, activate = f.system.activate!;
  f.system.run = (...call) => {
    const [command,args] = call;
    const result = run(...call);
    if (command !== 'git') return result;
    if (args[0] === 'ls-remote') {
      const ref = args.at(-2)!;
      return {ok: true, text: commits.get(ref)+'\t'+ref};
    }
    if (args[0] === 'fetch') fetched = commits.get(args.at(-1)!);
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return {ok: true, text: head};
    if (args[0] === 'rev-parse' && args.at(-1) === 'FETCH_HEAD^{commit}')
      return {ok: !!fetched, text: fetched ?? ''};
    return result;
  };
  f.system.activate = async (...args) => { await activate(...args); head = args[1]; };
  const published = [first];
  f.system.latestRelease = async channel => {
    assert.equal(channel, 'canary');
    return latestPublishedRelease(channel,async()=>Response.json(published.map(version=>
      ({tag_name:'v'+version,draft:false,prerelease:true}))));
  };
  assert.equal(await f.run(['update', '--channel', 'canary']), 0, f.output.join('\n'));
  for (const [previous, version] of [[first, second], [second, nextDay]] as const) {
    published.push(version);
    const callsBefore = f.calls.length;
    assert.equal(await f.run(['update']), 0, f.output.join('\n'));
    assert.ok(f.calls.slice(callsBefore).some(call => call.startsWith('git fetch ') && call.endsWith(' refs/tags/v'+version)));
    const installed = readReleaseHistory(f.state).at(-1);
    assert.equal(installed?.version, version);
    assert.equal(installed?.updatedFrom, previous);
    assert.equal(installed?.channel, 'canary');
    assert.ok(f.output.some(line=>line.startsWith('Installed Crucible '+version+' ')));
  }
});

// Public tags as `git ls-remote --tags <repository> refs/tags/v*` lists them; annotated tags add a peeled `^{}` line.
function publishedTags(f: ReturnType<typeof fixture>, tags: Record<string, string>) {
  const run = f.system.run!;
  f.system.run = (...call) => {
    const [command, args] = call;
    if (command === 'git' && args[0] === 'ls-remote' && args[1] === '--tags' && args.at(-1) === 'refs/tags/v*') {
      f.calls.push([command, ...args].join(' '));
      return {ok: true, text: Object.entries(tags).flatMap(([tag, commit]) =>
        ['f'.repeat(40)+'\trefs/tags/'+tag, commit+'\trefs/tags/'+tag+'^{}']).join('\n')};
    }
    return run(...call);
  };
}

test('production scenario #871: an install recorded as 1.4.1 from a canary checkout updates to the next 1.4.1 canary', async t => {
  // The owner's steps (2026-12-12, Windows 11 26220): setup from the 1.4.1-canary.20261211.5 commit recorded
  // "1.4.1 stable"; `crucible update --channel canary` to 1.4.1-canary.20261212 then refused it as a downgrade.
  const f = fixture(t, {version: '1.4.1'});
  const installed = 'a'.repeat(40), next = 'b'.repeat(40);
  const failTags = f.system.run!;
  f.system.run = (...call) => call[0] === 'git' && call[1][0] === 'ls-remote' && call[1].at(-1) === 'refs/tags/v*'
    ? {ok: false, text: ''} : failTags(...call);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  assert.deepEqual([readReleaseHistory(f.state).at(-1)?.version, readReleaseHistory(f.state).at(-1)?.channel], ['1.4.1', 'stable'],
    'the record the released 1.4.1 canaries wrote');
  f.system.run = failTags;
  publishedTags(f, {'v1.4.0': '0'.repeat(40), 'v1.4.1-canary.20261211.5': installed, 'v1.4.1-canary.20261212': next});
  const run = f.system.run!;
  f.system.run = (...call) => {
    const [command, args] = call;
    if (command === 'git' && args[0] === 'merge-base' && args[1] === '--is-ancestor' && args[2] === installed && args[3] === next) {
      f.calls.push([command, ...args].join(' '));
      return {ok: true, text: ''};
    }
    return run(...call);
  };
  f.system.latestRelease = async channel => channel === 'canary' ? 'v1.4.1-canary.20261212' : 'v1.4.0';
  let selection: Parameters<InstallerSystem['activate']>[4] | undefined;
  f.system.activate = async (_profile, commit, _states, beforeStop, selected) => {
    assert.equal(commit, next);
    selection = selected;
    await beforeStop();
    f.calls.push('activate');
  };
  assert.equal(await f.run(['update', '--channel', 'canary']), 0, f.output.join('\n'));
  assert.ok(selection);
  assert.equal(selection.previousVersion, '1.4.1-canary.20261211.5');
  // The rule every installed activator since 1.4.0 applies: a lower target version is a downgrade.
  assert.ok(compareReleaseVersions(selection.version, selection.previousVersion!) > 0, 'the installed activator sees an upgrade');
  assert.match(f.output.join('\n'), /1\.4\.1-canary\.20261212 contains the installed commit aaaaaaa, so this is an upgrade from 1\.4\.1-canary\.20261211\.5\./);
  assert.deepEqual([readReleaseHistory(f.state).at(-1)?.version, readReleaseHistory(f.state).at(-1)?.updatedFrom],
    ['1.4.1-canary.20261212', '1.4.1-canary.20261211.5']);
});

test('setup from a published canary commit records that canary, not the package.json core (#871)', async t => {
  const f = fixture(t, {version: '1.4.1'});
  publishedTags(f, {'v1.4.1-canary.20261211.4': 'c'.repeat(40), 'v1.4.1-canary.20261211.5': 'a'.repeat(40)});
  // A started dashboard records a missing release from package.json alone unless the release lock exists (#875 found the race).
  const start = f.system.startDashboard!;
  let lockedForDashboard: boolean | undefined;
  f.system.startDashboard = async profile => { lockedForDashboard = existsSync(releaseLock(f.state)); return start(profile); };
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  assert.equal(readReleaseHistory(f.state).at(-1)?.version, '1.4.1-canary.20261211.5');
  assert.equal(lockedForDashboard, true);
  assert.ok(!existsSync(releaseLock(f.state)), 'Setup releases the lock once it has recorded the release');
});

test('update refuses an older release on the same channel before stopping anything (#871)', async t => {
  const f = fixture(t, {version: '4.6.0'});
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.system.linked = () => ({root: f.root, valid: true});
  f.calls.length = 0;
  assert.equal(await f.run(['update', 'v4.5.6']), 1, f.output.join('\n'));
  assert.match(f.output.join('\n'), /4\.5\.6 is older than the installed 4\.6\.0 on the same channel/);
  assert.ok(!f.calls.includes('activate'));
});

linuxTest('update on Linux names a release without Linux support as a blocker, together with the others (#1073)', async t => {
  const f = fixture(t, {version: '4.6.0'}), run = f.system.run!;
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.system.linked = () => ({root: f.root, valid: true});
  // The setup script of 1.4.2, which knows Windows only.
  f.system.run = (...call) => call[0] === 'git' && call[1][0] === 'show' ?
    {ok: true, text: "if (platform !== 'win32') return 'Crucible’s installer runs on native Windows.';"} : run(...call);
  for (const dry of [true, false]) {
    f.output.length = 0;
    assert.equal(await f.run(['update', 'v4.5.6', ...(dry ? ['--dry-run'] : [])]), 1, f.output.join('\n'));
    const text = f.output.join('\n');
    assert.match(text, /cannot start\. Nothing was changed; fix these first:/);
    assert.match(text, /4\.5\.6 has no Linux support: it installs only on Windows/);
    assert.match(text, /4\.5\.6 is older than the installed 4\.6\.0/);
  }
  assert.ok(!f.calls.includes('activate'));
});

test('production scenario #872: update names every blocker at once and changes nothing; the dry run proves the fix', async t => {
  // The owner's steps: a running goal, then the dashboard port, then the version direction, each found only after the last fix.
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const before = readdirSync(f.state);
  f.calls.length = 0;
  f.output.length = 0;
  f.system.linked = () => ({root: f.root, valid: true});
  f.system.active = async () => [{workflowId: 'goal-26-tickets', state: f.state, title: 'Build the shop'}];
  f.system.checkUpgradeDashboard = async () => { throw Error('Dashboard port 8240 is unavailable. listen EADDRINUSE: address already in use 127.0.0.1:8240'); };
  f.system.freeDisk = () => 0n;
  for (const dry of [true, false]) {
    f.output.length = 0;
    assert.equal(await f.run(['update', ...(dry ? ['--dry-run'] : [])]), 1, f.output.join('\n'));
    const text = f.output.join('\n');
    assert.match(text, /cannot start\. Nothing was changed; fix these first:/);
    for (const blocker of [/Running goals: Build the shop\. Once the blockers below are fixed, update checks that they continue/, /EADDRINUSE/, /free disk space/])
      assert.match(text, blocker);
  }
  assert.ok(!f.calls.some(call => call === 'activate' || call.startsWith('git fetch ') || call === 'stop dashboard'));
  assert.deepEqual(readdirSync(f.state), before);

  f.system.active = async () => [];
  f.system.checkUpgradeDashboard = async () => {};
  f.system.freeDisk = () => 1n << 40n;
  f.output.length = 0;
  assert.equal(await f.run(['update', '--dry-run']), 0, f.output.join('\n'));
  assert.match(f.output.at(-1)!, /Dry run: update 4\.5\.6 -> 4\.6\.0 \(stable\) passed every check/);
  assert.ok(!f.calls.includes('activate'));
  assert.deepEqual(readdirSync(f.state), before, 'the dry run makes no backups');
  assert.equal(readReleaseHistory(f.state).at(-1)?.version, '4.5.6');

  // A failed activation says the previous release is still installed and how to bring its services back.
  f.system.activate = async (_profile, _commit, _states, beforeStop) => { await beforeStop(); throw Error('npm install failed. Registry unavailable.'); };
  f.output.length = 0;
  assert.equal(await f.run(['update']), 1);
  assert.match(f.output.at(-1)!, /previous release is still installed.*crucible doctor --fix --install ".*" and then crucible dashboard --ensure/s);
});

test('production scenario #870: update keeps a running 26-ticket goal when its workflows replay on the release', async t => {
  // The owner's steps: a goal with 26 planned tickets is running; the owner wants the canary without cancelling it.
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.system.linked = () => ({root: f.root, valid: true});
  const second = join(f.base, 'second state');
  mkdirSync(second);
  new FactoryStore(join(second, 'factory.sqlite')).close();
  registerInstallationState(readInstallation(f.root)!, second);
  f.system.knownStates = async () => [f.state, second];
  const goal = {workflowId: 'goal-26-tickets', state: f.state, title: 'Build the shop'};
  f.system.active = async () => [goal];
  const open = [goal.workflowId, 'goal-26-tickets/outcome/1'].map(workflowId => ({state: f.state, address: '127.0.0.1:7233',
    namespace: 'default', workflowId, runId: 'run-' + workflowId, workflowType: 'goalWorkflow', intake: 'intake-1', title: goal.title}));
  const events: string[] = [];
  f.system.carryOver = async (_profile, _states, commit, version) => {
    assert.equal(commit, 'b'.repeat(40));
    events.push('check ' + version);
    return {workflows: open, verify: async () => { events.push('verify'); return open; }, close: async () => { events.push('close'); }};
  };
  let carried: unknown;
  f.system.activate = async (_profile, _commit, _states, beforeStop, _selection, moving) => {
    await beforeStop();
    carried = moving;
    events.push('activate');
  };

  assert.equal(await f.run(['update', '--dry-run']), 0, f.output.join('\n'));
  assert.deepEqual(events, ['check 4.6.0', 'close'], 'the dry run replays the goals and changes nothing');
  assert.match(f.output.join('\n'), /Running goals continue on 4\.6\.0: "Build the shop" \(2 workflows replayed on its code\)/);

  events.length = 0;
  assert.equal(await f.run(['update']), 0, f.output.join('\n'));
  assert.deepEqual(events, ['check 4.6.0', 'verify', 'activate', 'close'], 'checked again just before the worker stops');
  assert.deepEqual(carried, open, 'the activator lets exactly these goals stay open');
  assert.equal(readReleaseHistory(f.state).at(-1)?.version, '4.6.0');
  // The update covers every state it migrated, so each state's chats are told about it (#905).
  for (const state of [f.state, second]) assert.deepEqual(readAppliedUpdates(state).map(item => item.to), ['4.6.0'], state);

  // A goal that moved on since the preflight and no longer replays stops the update before anything is stopped.
  events.length = 0;
  writeFileSync(join(f.root, 'package.json'), JSON.stringify({name: 'crucible', version: '4.6.0'}));
  f.system.latestRelease = async () => 'v4.6.1';
  f.system.carryOver = async () => ({workflows: open, close: async () => { events.push('close'); },
    verify: async () => { throw Error('"Build the shop" cannot continue on 4.6.1: its workflow history does not replay on the new code (nondeterminism).'); }});
  f.output.length = 0;
  assert.equal(await f.run(['update']), 1);
  assert.match(f.output.at(-1)!, /cannot continue on 4\.6\.1[\s\S]*previous release is still installed/);
  assert.deepEqual(events, ['close']);
});

test('update refuses to move running goals to a release that cannot take them, naming why and nothing changes (#870)', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.system.linked = () => ({root: f.root, valid: true});
  f.system.active = async () => [{workflowId: 'goal-1', state: f.state, title: 'Build the shop'}];
  f.system.carryOver = async () => { throw Error('4.6.0 changes the worker protocol (106 -> 107), so running goals cannot move to it.'); };
  const before = readdirSync(f.state);
  for (const dry of [true, false]) {
    f.output.length = 0;
    assert.equal(await f.run(['update', ...(dry ? ['--dry-run'] : [])]), 1);
    assert.match(f.output.join('\n'), /Drain these goals[\s\S]*goal-1[\s\S]*changes the worker protocol \(106 -> 107\)[\s\S]*Nothing was changed/);
  }
  assert.ok(!f.calls.includes('activate'));
  assert.deepEqual(readdirSync(f.state), before);
});

test('returning to an older release that restores the database still requires running goals to finish (#870)', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.system.linked = () => ({root: f.root, valid: true});
  f.system.active = async () => [{workflowId: 'goal-1', state: f.state, title: 'Build the shop'}];
  f.system.carryOver = async () => assert.fail('A restoring return must not offer to carry goals over.');
  f.output.length = 0;
  assert.equal(await f.run(['update', 'v4.5.5-canary.20261201', '--channel', 'canary']), 1);
  assert.match(f.output.join('\n'), /Drain these goals[\s\S]*goal-1[\s\S]*restores the database from before the upgrade/);
  assert.ok(!f.calls.includes('activate'));
});

test('the installed activator keeps refusing goals that were not replayed on the release (#870)', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const {activate: _fixtureActivate, ...overrides} = f.system;
  let seen: string[] | undefined;
  const system = createInstallerSystem(overrides, async () => ({
    restartsWorkers: true, supportsBeforeStop: true, supportsReleaseSelection: true,
    runningGoals: async () => [{workflowId: 'carried', state: f.state}, {workflowId: 'started-since', state: f.state}],
    activate: async (_root, _commit, options) => {
      seen = (await options.running!([f.state], undefined, {uncertainStarts: true})).map(goal => goal.workflowId);
      await options.beforeStop();
    },
  }));
  await system.activate(readInstallation(f.root)!, 'b'.repeat(40), [f.state], async () => ({from: 'a'.repeat(40), stamp: 's', files: []}),
    {expectedHead: 'a'.repeat(40), previousChannel: 'stable', channel: 'stable', version: '4.6.0'},
    [{state: f.state, address: 'a', namespace: 'n', workflowId: 'carried', runId: 'r', workflowType: 'goalWorkflow'}]);
  assert.deepEqual(seen, ['started-since']);
});

test('an update run from a newer release lends the installed activator its own dashboard listener readers (#872)', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const {activate: _fixtureActivate, ...overrides} = f.system;
  let lent: unknown;
  const system = createInstallerSystem(overrides, async () => ({
    restartsWorkers: true, supportsBeforeStop: true, supportsReleaseSelection: true,
    runningGoals: async () => [],
    activate: async (_root, _commit, options) => {
      lent = options.dashboardListeners;
      assert.equal(typeof options.listenerCommand, 'function');
      await options.beforeStop();
    },
  }));
  f.system.activate = system.activate;
  assert.equal(await f.run(['update', 'v4.6.0']), 0, f.output.join('\n'));
  assert.equal(lent, dashboardListeners);
});

test('update brings older tools up to the tested versions, also when Crucible itself is current', async t => {
  const f = fixture(t), moved: string[] = [], asked: string[] = [];
  let behind = true, works = true;
  f.system.toolUpdates = async (_profile, commit) => { asked.push(commit); return behind ? [{name: 'Temporal', from: '1.0.0', to: '1.1.0'}] : []; };
  f.system.moveTool = (_profile, tool) => { moved.push(tool.name); return works ? {ok: true, text: ''} : {ok: false, text: '', error: 'its data is safe'}; };
  f.system.worker = () => ({running: false, canStart: true, intake: undefined});
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  assert.equal(await f.run(['update', 'v4.6.0', '--dry-run']), 0, f.output.join('\n'));
  assert.match(f.output.at(-1)!, /It would also update Temporal 1\.0\.0 -> 1\.1\.0\./);
  assert.deepEqual(moved, []);
  assert.equal(await f.run(['update', 'v4.6.0']), 0, f.output.join('\n'));
  assert.deepEqual(moved, ['Temporal']);
  assert.equal(asked.at(-1), 'b'.repeat(40), 'the new release says which versions it was tested with');
  assert.match(f.output.at(-1)!, /Updated .* -> 4\.6\.0[^]*Temporal 1\.0\.0 -> 1\.1\.0\./);
  works = false;
  assert.equal(await f.run(['update', 'v4.6.0', '--json']), 0, f.output.join('\n'));
  assert.deepEqual(JSON.parse(f.output.at(-1)!).tools, [{name: 'Temporal', from: '1.0.0', to: '1.1.0', status: 'left', detail: 'its data is safe'}]);
  f.missing.add('namespace');
  assert.equal(await f.run(['update', 'v4.6.0']), 1, f.output.join('\n'));
  assert.match(f.output.at(-1)!, /Temporal does not answer, so Crucible stays paused/);
  behind = false;
  assert.equal(await f.run(['update', 'v4.6.0']), 0, f.output.join('\n'));
});

test('only an update may start a Temporal whose update was cut off, and --json stays JSON while it finishes', async t => {
  const f = fixture(t), printed: string[] = [];
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const file = join(f.state, 'temporal', 'temporal-update.json');
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, '{"pid":1}');
  f.system.portBusy = async () => false;
  f.missing.add('namespace');
  assert.equal(await f.run(['setup', '--yes']), 1, f.output.join('\n'));
  assert.match(f.output.join('\n'), /update of Temporal is running or was cut off/);
  f.missing.delete('namespace');
  f.system.toolUpdates = async () => existsSync(file) ? [{name: 'Temporal', from: '1.0.0', to: '1.1.0'}] : [];
  f.system.moveTool = () => { rmSync(file); return {ok: true, text: ''}; };
  f.system.worker = () => ({running: false, canStart: true, intake: undefined});
  const print = f.system.print;
  f.system.print = text => { printed.push(text); print!(text); };
  f.system.progress = () => {};
  assert.equal(await f.run(['update', 'v4.6.0', '--json']), 0, f.output.join('\n'));
  assert.equal(existsSync(file), false);
  for (const text of printed) assert.doesNotThrow(() => JSON.parse(text), text);
});

test('channel switches use released tags, announce before backing up, and persist the selected version', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.output.length = 0;
  const canary = '4.6.0-canary.20261202.2', stable = '4.5.6';
  f.system.latestRelease = async channel => channel === 'canary' ? 'v'+canary : 'v'+stable;
  assert.equal(await f.run(['update', 'v'+canary]), 1);
  assert.match(f.output.at(-1)!, /--channel canary/);
  const backupDirectory = join(f.state, 'backups');
  const backups = () => existsSync(backupDirectory) ? readdirSync(backupDirectory).filter(name => /^factory-before-.*\.sqlite$/.test(name)) : [];
  f.system.activate = async (_profile, _commit, _states, beforeStop, selection) => {
    const switchingBack = selection.channel === 'stable';
    const from = switchingBack ? canary : stable;
    const to = switchingBack ? stable : canary;
    assert.ok(f.output.includes(from+' -> '+to));
    assert.equal(selection.previousChannel, switchingBack ? 'canary' : 'stable');
    assert.equal(backups().length, switchingBack ? 1 : 0);
    await beforeStop();
    assert.equal(backups().length, switchingBack ? 2 : 1);
  };
  assert.equal(await f.run(['update', '--channel', 'canary']), 0, f.output.join('\n'));
  assert.equal(readInstallation(f.root)?.channel, 'canary');
  assert.equal(readReleaseHistory(f.state).at(-1)?.channel, 'canary');
  assert.equal(readReleaseHistory(f.state).at(-1)?.version, canary);
  assert.ok(f.calls.some(call=>call.startsWith('git fetch ') && call.endsWith(' refs/tags/v'+canary)));
  assert.equal(await f.run(['update', '--channel', 'stable']), 0, f.output.join('\n'));
  assert.equal(readInstallation(f.root)?.channel, 'stable');
  assert.equal(readReleaseHistory(f.state).at(-1)?.channel, 'stable');
  assert.equal(readReleaseHistory(f.state).at(-1)?.version, '4.5.6');
});

for (const prerequisite of ['dashboard credentials', 'command links', 'dashboard port', 'backup disk space']) {
  test(`update refuses ${prerequisite} before fetching, backing up or activating`, async t => {
    const f = fixture(t);
    assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
    const before = readdirSync(f.state);
    f.calls.length = 0;
    f.output.length = 0;
    f.system.linked = () => ({root: f.root, valid: prerequisite !== 'command links'});
    if (prerequisite.startsWith('dashboard')) f.system.checkUpgradeDashboard = async () => {
      throw Error(`Unavailable ${prerequisite}`);
    };
    if (prerequisite === 'backup disk space') f.system.freeDisk = () => 0n;

    assert.equal(await f.run(['update', 'v4.6.0']), 1, f.output.join('\n'));
    assert.match(f.output.join('\n'), new RegExp(prerequisite === 'backup disk space' ? 'free disk space' : prerequisite, 'i'));
    assert.ok(!f.calls.some(call => call === 'activate' || call.startsWith('git fetch ')));
    assert.deepEqual(readdirSync(f.state), before);
  });
}

for (const recoveryRequired of [false, true]) {
  test(`update ${recoveryRequired ? 'names retained' : 'removes'} backups after activation fails`, async t => {
    const f = fixture(t);
    assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
    f.system.linked = () => ({root: f.root, valid: true});
    const old = 'factory-before-2026-01-02T03-04-05.000Z-12345678.sqlite';
    const backups = join(f.state, 'backups');
    writeFileSync(join(f.state, old), 'previous backup');
    let attempt: string | undefined;
    f.system.activate = async (_profile, _commit, _states, beforeStop) => {
      await beforeStop();
      attempt = readdirSync(backups).find(name => name.startsWith('factory-before-') && name !== old);
      assert.ok(attempt);
      throw Object.assign(Error('Build failed.'), {recoveryRequired});
    };

    assert.equal(await f.run(['update', 'v4.6.0']), 1);
    assert.match(f.output.at(-1)!, /Build failed/);
    assert.ok(attempt);
    assert.equal(existsSync(join(backups, attempt)), recoveryRequired);
    if (recoveryRequired) assert.ok(f.output.at(-1)!.includes(join(backups, attempt)));
    assert.equal(existsSync(join(f.state, old)), false);
    assert.equal(readFileSync(join(backups, old), 'utf8'), 'previous backup');
  });
}

test('update retains backups when an older activator cannot restart the previous worker', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    cwd: f.base, env: f.env, windowsHide: true, stdio: 'ignore',
  });
  const exited = once(child, 'close');
  f.cleanup.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  await once(child, 'spawn');
  assert.ok(child.pid);
  const identity = processIdentity(child.pid);
  assert.ok(identity);
  const worker = {kind: 'worker' as const, state: f.state, pid: child.pid, identity};
  const {activate: _fixtureActivate, ...overrides} = f.system;
  let restartAttempts = 0;
  const system = createInstallerSystem({...overrides, restartWorker: async () => {
    restartAttempts++;
    throw Error('worker unavailable');
  }}, async () => ({
    restartsWorkers: true,
    runningGoals: async () => [],
    activate: async (_root, _commit, {restartWorker, stop}) => {
      assert.equal(stop(worker), 'stopped');
      try { await restartWorker(worker); }
      catch (error) { throw Error(`The previous release was preserved. ${(error as Error).message}`); }
    },
  }));
  f.system.activate = system.activate;
  assert.equal(await f.run(['update', 'v4.6.0']), 1, f.output.join('\n'));
  assert.equal(restartAttempts, 1);
  const backups = join(f.state, 'backups');
  const backup = readdirSync(backups).find(name => name.startsWith('factory-before-'));
  assert.ok(backup);
  assert.match(f.output.at(-1)!, /worker unavailable/);
  assert.ok(f.output.at(-1)!.includes(join(backups, backup)));
});

test('a profileless update drains and backs up the environment state and any named state', async t => {
  const f = fixture(t);
  const home = join(f.base, 'crucible'), selected = join(f.base, 'selected-state'), custom = join(f.base, 'other-state');
  f.system.env = {...f.env, CRUCIBLE_INSTALL_STATE: undefined, CRUCIBLE_STATE: selected};
  mkdirSync(join(f.root, '.git'), {recursive: true});
  mkdirSync(join(f.root, 'src'));
  writeFileSync(join(f.root, 'src', 'cli.ts'), '');
  writeFileSync(join(f.root, 'package.json'), '{"name":"crucible"}');
  for (const state of [home, selected, custom]) {
    mkdirSync(state);
    new FactoryStore(join(state, 'factory.sqlite')).close();
  }
  f.system.knownStates = async () => [];
  f.system.active = async (_profile, states) => states.some(state => samePath(state, selected))
    ? [{workflowId: 'running-environment-goal', state: selected}] : [];
  const activations: {home: string; states: string[]}[] = [];
  f.system.activate = async (profile, _commit, states, beforeStop) => {
    await beforeStop();
    activations.push({home: profile.state, states});
  };
  assert.equal(await f.run(['update']), 1, f.output.join('\n'));
  assert.match(f.output.join('\n'), /running-environment-goal/);
  assert.equal(activations.length, 0);
  f.system.active = async () => [];
  assert.equal(await f.run(['update']), 0, f.output.join('\n'));
  const backedUp = (state: string) => {
    const directory = join(state, 'backups');
    return existsSync(directory) && readdirSync(directory).some(name => /^factory-before-.*\.sqlite$/.test(name));
  };
  assert.ok(backedUp(selected));
  assert.equal(backedUp(custom), false);
  f.system.latestRelease = async () => 'v4.6.1';
  assert.equal(await f.run(['update', '--state', custom]), 0, f.output.join('\n'));
  const activation = activations.at(-1);
  assert.ok(activation && samePath(activation.home, home));
  assert.deepEqual(activation.states.map(state => [home, selected, custom].findIndex(candidate => samePath(state, candidate))), [0, 1, 2]);
  for (const state of [home, selected, custom]) assert.ok(backedUp(state));
  assert.equal(readReleaseHistory(home).at(-1)?.commit, 'b'.repeat(40));
  assert.deepEqual(readReleaseHistory(selected), []);
  assert.deepEqual(readReleaseHistory(custom), []);
});

test('setup refuses a clean unlinked checkout with a live worker in a recorded custom state', async t => {
  const f = fixture(t);
  mkdirSync(join(f.root, '.git'), {recursive: true});
  mkdirSync(join(f.root, 'src'));
  writeFileSync(join(f.root, 'src', 'cli.ts'), '');
  writeFileSync(join(f.root, 'package.json'), '{"name":"crucible"}');
  const custom = join(f.base, 'custom', 'remote-state');
  mkdirSync(custom, {recursive: true});
  const store = new FactoryStore(join(custom, 'factory.sqlite'));
  const release = store.claimRunner({address: 'remote.invalid:7233', namespace: 'private', taskQueue: 'legacy', identity: 'fixture'}, f.root);
  f.cleanup.push(() => { release(); store.close(); });
  registerInstallationState({root: f.root, state: f.state} as NonNullable<ReturnType<typeof readInstallation>>, custom);
  assert.equal(await f.run(['setup', '--yes', '--use-existing']), 1, f.output.join('\n'));
  assert.ok(f.output.some(line => line.includes(custom) && /worker|runner/i.test(line)));
  assert.ok(!f.calls.some(call => /^npm (ci|run build)/.test(call)));
  assert.ok(!existsSync(f.state));
});

test('setup refuses agent runners named by process inventory without a worker record', async t => {
  const f = fixture(t);
  mkdirSync(join(f.root, '.git'), {recursive: true});
  mkdirSync(join(f.root, 'src'));
  writeFileSync(join(f.root, 'src', 'cli.ts'), '');
  writeFileSync(join(f.root, 'package.json'), '{"name":"crucible"}');
  f.system.processes = () => [{pid: 99991234, created: '42',
    commandLine: `"${process.execPath}" "${join(f.root, 'src', 'native-job-runner.ts')}"`}];
  assert.equal(await f.run(['setup', '--yes', '--use-existing']), 1);
  assert.ok(f.output.some(line => line.includes('Running process PID 99991234')));
  assert.ok(!f.calls.some(call => /^npm (ci|run build)/.test(call)));
});

test('setup builds with unreadable processes and reports the incomplete inspection once', async t => {
  const f = fixture(t);
  // Numbers no real process has: setup leaves its own process out, and once that was 1232.
  f.system.processes = () => [
    {pid: 99991231, created: '42', commandLine: null, executable: null, cwd: null},
    {pid: 99991232, created: '42', commandLine: 'service.exe', executable: '', cwd: null},
    {pid: 99991233, created: '42', commandLine: `node "${join(f.base, 'missing.mjs')}"`, executable: process.execPath, cwd: f.base},
  ];
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const notes = f.output.filter(line => /could not fully inspect/i.test(line));
  assert.deepEqual(notes, [`Could not fully inspect 2 ${windows ? 'Windows ' : ''}processes.`]);
  assert.doesNotMatch(f.output.join('\n'), /Running process PID 9999123[1-3]/);
  assert.ok(f.calls.includes('npm ci'));
  assert.ok(f.calls.includes('npm run build'));
});

test('setup refuses an external invocation launcher after its worker has exited', async t => {
  const f = fixture(t);
  mkdirSync(join(f.root, '.git'), {recursive: true});
  mkdirSync(join(f.root, 'src'));
  writeFileSync(join(f.root, 'src', 'cli.ts'), '');
  writeFileSync(join(f.root, 'package.json'), '{"name":"crucible"}');
  const alias = join(f.base, 'checkout-alias');
  symlinkSync(f.root, alias, 'junction');
  const launch = writeNativeLaunch(join(f.base, 'launch.mjs'), join(alias, 'src', 'native-job-runner.ts'), [], f.env);
  const runner = join(f.base, 'runner.mjs');
  writeFileSync(runner, "await import(new URL('./checkout-alias/src/cli.ts', import.meta.url));");
  let enumerations = 0;
  f.system.processes = () => {
    enumerations++;
    const external = {created: '42', executable: process.execPath, cwd: f.base};
    return [
      {...external, pid: 99991231, commandLine: `"${process.execPath}" "${launch}"`},
      {...external, pid: 99991232, commandLine: `"${process.execPath}" "${runner}"`, cwd: null},
      {...external, pid: 99991233, commandLine: null, executable: join(alias, 'program.exe'), cwd: null},
      {...external, pid: 99991234, commandLine: null, executable: null, cwd: alias},
      {...external, pid: 99991235, commandLine: `program.exe --input="${join(alias, 'src', 'cli.ts')}"`, executable: null, cwd: null},
      {...external, pid: 99991236, commandLine: null},
      {...external, pid: 99991237, commandLine: 'program.exe', cwd: f.root + '-sibling'},
    ];
  };
  assert.equal(await f.run(['setup', '--yes', '--use-existing']), 1);
  // One look names every user. Linux looks four times more, since a helper that setup left behind ends within moments (#1116).
  assert.equal(enumerations, process.platform === 'linux' ? 5 : 1);
  for (const pid of [99991231, 99991232, 99991233, 99991234, 99991235]) assert.match(f.output.join('\n'), new RegExp(`PID ${pid}`));
  assert.doesNotMatch(f.output.join('\n'), /PID 9999123[67]/);
  assert.ok(!f.calls.some(call => /^npm (ci|run build)/.test(call)));
});

test('setup does not offer or execute a vendored skill refresh', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.system.active = async () => [{workflowId: 'live-goal', state: f.state}];
  writeFileSync(f.answerFile, 'Q12: true\n');
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 1);
  assert.match(f.output.at(-1)!, /answers key is unknown/i);
  assert.ok(!f.calls.includes('npm run update:skills'));
  assert.ok(!readQuestions().some(question => question.ask.includes('engineering skills')));
});

test('setup Update requires the selected checkout when the command links to a different one', async t => {
  const f = fixture(t);
  delete f.system.env!.CRUCIBLE_INSTALL_ROOT;
  const other = join(f.base, 'linked-checkout');
  for (const root of [f.root, other]) {
    mkdirSync(join(root, '.git'), {recursive: true});
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'cli.ts'), '');
    writeFileSync(join(root, 'package.json'), '{"name":"crucible"}');
  }
  const activated: string[] = [];
  f.system.activate = async profile => { activated.push(profile.root); };
  const run = f.system.run!;
  for (const prefix of [f.prefix, join(f.base, 'other-bin')]) {
    f.system.linked = candidate => candidate === prefix ? {root: other, valid: true} : {valid: false};
    f.system.run = run;
    if (!windows) rmSync(join(f.prefix, 'bin'), {recursive: true, force: true});
    commandOnPath(f, prefix);
    for (const choice of ['', 'linked', 'selected']) {
      const answers = ['update', choice];
      f.system.ask = async prompt => { f.questions.push(prompt); return answers.shift() ?? ''; };
      assert.equal(await f.run(['setup', '--install', f.root]), choice === 'selected' ? 0 : 1, f.output.at(-1) ?? '');
      assert.ok(f.questions.at(-1)?.includes(f.root) && f.questions.at(-1)?.includes(other));
    }
  }
  assert.deepEqual(activated, [f.root, f.root]);
  assert.ok(f.output.some(line => line.includes(`update --install "${other}"`)));
});

test('uninstall from a separate checkout refuses a foreign PATH command before any shutdown', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0);
  const profile = readInstallation(f.root)!;
  commandOnPath(f, join(f.base, 'foreign'));
  // Model implicit selection by an installed entry point without an explicit --install.
  f.system.unlink = async () => { f.calls.push('unlink'); };
  f.system.worker = () => ({running: false, canStart: true});
  assert.equal(await f.run(['uninstall']), 1);
  assert.match(f.output.at(-1)!, /PATH.*--install/);
  assert.ok(!f.calls.includes('stop dashboard'));
  assert.ok(!f.calls.includes('unlink'));
  assert.equal(await f.run(['uninstall', '--install', profile.root, '--state', profile.state]), 0, f.output.join('\n'));
  assert.ok(f.calls.includes('unlink'));
});

windowsTest('.cmd and .ps1 shims')('uninstall preserves a foreign shim even when the npm package link is ours', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0);
  mkdirSync(join(f.prefix, 'node_modules'), {recursive: true});
  symlinkSync(f.root, join(f.prefix, 'node_modules', 'crucible'), 'junction');
  const foreign = join(f.prefix, 'herdr-factory.ps1');
  const contents = '& "$basedir/node_modules/other/entry.mjs" $args\n';
  writeFileSync(foreign, contents);
  f.system.worker = () => ({running: false, canStart: true});
  f.system.unlink = createInstallerSystem({env: f.env, run: f.system.run}).unlink;
  assert.equal(await f.run(['uninstall', '--install', f.root]), 1);
  assert.match(f.output.at(-1)!, /shim.*does not point to this checkout/);
  assert.ok(!f.calls.some(call => call.startsWith('npm rm')));
  assert.equal(readFileSync(foreign, 'utf8'), contents);
});

test('uninstall never stops Temporal when a consumer can poll an unknown task queue', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0);
  const profile = readInstallation(f.root)!;
  t.mock.method(Connection, 'lazy', () => ({
    withDeadline: async (_deadline: number, use: () => unknown) => use(), close: async () => {},
    workflowService: {
      listNamespaces: async () => ({namespaces: [{namespaceInfo: {name: profile.answers.Q3.namespace}}]}),
      listWorkflowExecutions: async () => ({executions: []}),
      describeTaskQueue: async ({taskQueue}: {taskQueue: {name: string}}) =>
        ({pollers: taskQueue.name === 'unregistered-consumer' ? [{identity: 'foreign'}] : []}),
    },
  }));
  const run = f.system.run!;
  f.system.run = (name, args, cwd, env) => args.includes('port') && name === 'docker' ?
    {ok: true, text: profile.answers.Q3.address} : run(name, args, cwd, env);
  f.system.worker = () => ({running: false, canStart: true});
  assert.equal(await f.run(['uninstall', '--stop-only']), 0, f.output.join('\n'));
  assert.ok(!f.calls.some(call => /compose.* (down|stop)$/.test(call)), f.calls.join('\n'));
  assert.match(f.output.join('\n'), /Temporal kept running/);
});

test('plain status discovers the project database before the installation default', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0);
  const source = fileURLToPath(new URL('../', import.meta.url));
  cpSync(join(source, 'src'), join(f.root, 'src'), {recursive: true});
  cpSync(join(source, 'package.json'), join(f.root, 'package.json'));
  mkdirSync(join(f.root, 'scripts'), {recursive: true});
  cpSync(join(source, 'scripts', 'windows-job.cs'), join(f.root, 'scripts', 'windows-job.cs'));
  symlinkSync(join(source, 'node_modules'), join(f.root, 'node_modules'), 'junction');
  const repo = join(f.base, 'project'), state = join(f.base, 'custom-state');
  mkdirSync(repo); mkdirSync(state);
  const git = spawnSync('git', ['init', '-b', 'main'], {cwd: repo, windowsHide: true});
  assert.equal(git.status, 0, git.stderr?.toString());
  writeFileSync(join(repo, '.git', 'herdr-factory-state.json'), JSON.stringify({state}));
  const store = new FactoryStore(join(state, 'factory.sqlite'));
  store.registerProject({id: 'demo', repo, target: 'main', checks: []});
  store.createIntake('demo', 'Custom-state goal');
  store.close();
  const env: NodeJS.ProcessEnv = {...process.env, ...f.env, HERDR_FACTORY_DASHBOARD: 'off'};
  delete env.CRUCIBLE_STATE;
  delete env.HERDR_FACTORY_STATE;
  const child = spawnSync(process.execPath, [join(f.root, 'src', 'cli.ts'), 'status'], {cwd: repo,
    env, encoding: 'utf8', windowsHide: true});
  assert.equal(child.status, 0, child.stderr);
  const status=JSON.parse(child.stdout);
  assert.equal(status.goals[0]?.project,'demo');
  assert.equal(status.release.commit,'a'.repeat(40));
});

windowsTest('PowerShell ACL; Linux uses file modes')('a generated PostgreSQL credential has an explicit, owner-only Windows ACL', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const passwordFile = join(f.state, 'temporal', 'postgres-password');
  const result = spawnSync(join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', `
      $ErrorActionPreference = 'Stop'
      $acl = Get-Acl -LiteralPath $env:CREDENTIAL_FIXTURE
      $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
      $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
      if (!$acl.AreAccessRulesProtected -or $acl.GetOwner($sid.GetType()) -ne $sid -or $rules.Count -ne 1 -or
          $rules[0].IdentityReference -ne $sid -or $rules[0].AccessControlType -ne 'Allow') { exit 1 }
    `], {env: windowsPowerShellEnvironment({...process.env, CREDENTIAL_FIXTURE: passwordFile}), windowsHide: true, encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
});

test('setup leaves no generated credential and starts no Temporal deployment when a private ACL fails', async t => {
  const f = fixture(t);
  f.system.writeCredential = () => { throw Error('Could not establish and verify a private Windows ACL'); };
  assert.equal(await f.run(['setup', '--yes']), 1);
  assert.match(f.output.at(-1)!, /private Windows ACL/);
  assert.ok(!existsSync(join(f.state, 'temporal', 'postgres-password')));
  assert.ok(!f.calls.some(call => call.includes('--no-recreate')));
});

test('ordinary npm installs and manifest-only staging do not run the Git-source build', t => {
  const f = fixture(t);
  mkdirSync(f.root);
  const source = fileURLToPath(new URL('../', import.meta.url));
  const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  const {name, version, scripts: {prepare}} = manifest;
  writeFileSync(join(f.root, 'package.json'), JSON.stringify({name, version, type: 'module', scripts: {
    prepare, build: 'node -e "process.exit(42)"',
  }}));
  writeFileSync(join(f.root, 'package-lock.json'), JSON.stringify({name, version, lockfileVersion: 3, packages: {'': {name, version}}}));
  const npm = process.env.npm_execpath ?? bundledNpmCli();
  const install = (command: string) => spawnSync(process.execPath, [npm, command, '--offline', '--no-audit', '--no-fund', '--omit=dev'], {
    cwd: f.root, env: {...process.env, npm_config_cache: join(f.base, 'npm-cache'), _PACOTE_NO_PREPARE_: ''}, encoding: 'utf8', windowsHide: true,
  });
  const staged = install('ci');
  assert.equal(staged.status, 0, staged.stdout + staged.stderr);
  mkdirSync(join(f.root, 'scripts')); mkdirSync(join(f.root, 'src'));
  for (const script of ['prepare.mjs', 'install-environment.mjs']) cpSync(join(source, 'scripts', script), join(f.root, 'scripts', script));
  writeFileSync(join(f.root, 'src', 'cli.ts'), '');
  for (const command of ['ci', 'install']) {
    const local = install(command);
    assert.equal(local.status, 0, local.stdout + local.stderr);
  }
});

test('npm builds a Git-source package pinned by an annotated version tag', t => {
  const f = fixture(t);
  const source = fileURLToPath(new URL('../', import.meta.url));
  mkdirSync(join(f.root, 'scripts'), {recursive: true});
  mkdirSync(join(f.root, 'src'));
  for (const script of ['prepare.mjs', 'install-environment.mjs']) cpSync(join(source, 'scripts', script), join(f.root, 'scripts', script));
  writeFileSync(join(f.root, 'src', 'cli.ts'), '');
  const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  const {name, version, engines, scripts: {prepare}} = manifest;
  writeFileSync(join(f.root, 'package.json'), JSON.stringify({name, version, engines, type: 'module', files: ['dist'],
    scripts: {prepare, build: 'node scripts/fixture-build.mjs'}}));
  writeFileSync(join(f.root, 'scripts', 'fixture-build.mjs'), `import {mkdirSync,writeFileSync} from 'node:fs';
    mkdirSync('dist',{recursive:true}); writeFileSync('dist/entry.mjs','export default "built";');`);
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, {cwd: f.root, encoding: 'utf8', windowsHide: true});
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-b', 'main');
  git('add', '.');
  git('-c', 'user.name=Installer Fixture', '-c', 'user.email=installer@example.invalid', 'commit', '-m', 'Pinned source fixture');
  const head = git('rev-parse', 'HEAD');
  const tag = 'v'+version;
  git('-c', 'user.name=Installer Fixture', '-c', 'user.email=installer@example.invalid', 'tag', '-a', tag, '-m', 'Release fixture');
  writeFileSync(join(f.root, 'src', 'cli.ts'), '// newer revision\n');
  git('add', '.');
  git('-c', 'user.name=Installer Fixture', '-c', 'user.email=installer@example.invalid', 'commit', '-m', 'Advance main');
  const npm = process.env.npm_execpath ?? bundledNpmCli();
  const consumer = join(f.base, 'consumer');
  mkdirSync(consumer);
  // Model the harness scratch directory living below another npm package.
  const packageName = 'fixture-parent';
  writeFileSync(join(f.base, 'package.json'), JSON.stringify({name: packageName}));
  writeFileSync(join(f.base, 'package-lock.json'), JSON.stringify({name: packageName, lockfileVersion: 3, packages: {'': {name: packageName}}}));
  const manifests = [source, f.base].flatMap(root => ['package.json', 'package-lock.json'].map(name => {
    const file = join(root, name);
    return {file, before: readFileSync(file)};
  }));
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({name: 'fixture-consumer', private: true}));
  // npm-package-arg expects two slashes before a Windows drive in a git+file specifier.
  const gitSource = pathToFileURL(f.root).href.replace(/^file:\/\/\/(?=[a-z]:)/i, 'file://');
  const result = spawnSync(process.execPath, [npm, 'install', '--offline', '--no-audit', '--no-fund',
    `git+${gitSource}#${tag}`], {cwd: consumer, encoding: 'utf8', windowsHide: true,
    env: {...process.env, npm_config_cache: join(f.base, 'npm-cache'), _PACOTE_NO_PREPARE_: ''}});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const {file, before} of manifests) assert.ok(readFileSync(file).equals(before), `npm changed ${file}`);
  const dist = join(consumer, 'node_modules', name, 'dist');
  assert.equal(JSON.parse(readFileSync(join(dist, 'release.json'), 'utf8')).release, head);
  assert.equal(readFileSync(join(dist, 'entry.mjs'), 'utf8'), 'export default "built";');
});

test('installation docs pin downloaded code and use explicit lifecycle commands for separate installs', () => {
  const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  for (const file of ['docs/INSTALL.md','docs/INSTALL-WITH-AGENT.md']) {
    assert.match(read(file), /npx (?:--yes )?"github:VAR00000\/crucible#v\d+\.\d+\.\d+" setup/);
  }
  assert.match(read('README.md'), /https:\/\/raw\.githubusercontent\.com\/VAR00000\/crucible\/main\/docs\/INSTALL-WITH-AGENT\.md/);
  assert.match(read('README.md'), /with your permissions before .*ask/i);
  assert.match(read('docs/INSTALL.md'), /uninstall --install .* --state /);
});

test('uninstall asks before removing state and retains a bundled Temporal credential', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.system.worker = () => ({running: false, canStart: true});
  f.system.unlink = async () => { f.calls.push('unlink both'); };
  assert.equal(await f.run(['uninstall']), 0, f.output.join('\n'));
  assert.ok(f.questions.some(question => /delete.*state/i.test(question)));
  assert.match(f.output.join('\n'), /Temporal kept running/);
  assert.ok(f.calls.includes('unlink both'));
  assert.ok(!f.calls.some(call => /compose.*down|compose.*stop/.test(call)));
  assert.ok(existsSync(join(f.state, 'temporal', 'postgres-password')));
});

test('a different registered install on the same endpoint prevents Temporal teardown before Docker is contacted', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0);
  const profile = readInstallation(f.root)!;
  const root = join(f.base, 'other');
  mkdirSync(join(root, '.factory'), {recursive: true});
  writeFileSync(installationFile(root), JSON.stringify({...profile, root, state: join(f.base, 'other-state'),
    answers: {...profile.answers, Q3: {mode: 'existing', address: 'localhost:7233', namespace: 'default'}}}));
  registerInstallation(f.base, root);
  f.system.worker = () => ({running: false, canStart: true});
  const commands = f.calls.length;
  assert.equal(await f.run(['uninstall', '--stop-only']), 0);
  assert.ok(!f.calls.slice(commands).some(call => /^docker/.test(call)));
});

test('crucible pause disables autostart and stops the Factory, and resume reverses it, both idempotent (#60)', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const task = [...f.tasks.values()][0];
  const [timer] = f.autostarts();
  f.calls.length = 0; f.output.length = 0;
  assert.equal(await f.run(['pause']), 0, f.output.join('\n'));
  const record = JSON.parse(readFileSync(join(f.state, 'factory-pause.json'), 'utf8'));
  assert.equal(record.by, 'owner');
  assert.ok(!Number.isNaN(Date.parse(record.since)));
  assert.ok(f.calls.includes('stop factory'));
  if (windows) {
    assert.ok(f.calls.includes('task disable'), f.calls.join('\n'));
    assert.ok(f.calls.indexOf('task disable') < f.calls.indexOf('stop factory'), 'autostart is disabled before processes stop');
    assert.equal(f.tasks.size, 1, 'the autostart task is disabled, never deleted');
    assert.equal(task!.disabled, true);
  } else {
    assert.ok(f.calls.indexOf('systemctl --user disable --now ' + timer) >= 0, f.calls.join('\n'));
    assert.ok(f.calls.indexOf('systemctl --user disable --now ' + timer) < f.calls.indexOf('stop factory'));
    assert.deepEqual(f.autostarts(), [timer], 'the timer is disabled, never deleted');
    assert.ok(!f.systemd.enabled.has(timer!));
  }
  assert.match(f.output.join('\n'), /Paused: 0 goals/);
  // The fixture's stopFactory always reports a worker and dashboard; a real second stop finds them already stopped.
  f.system.stopFactory = async () => { f.calls.push('stop factory'); return []; };
  assert.equal(await f.run(['pause']), 0, f.output.join('\n'));
  assert.equal(await f.run(['pause', '--json']), 0, f.output.join('\n'));
  assert.equal(typeof JSON.parse(f.output.at(-1)!).summary, 'string', 'a chat reads it as data (portal fault 307)');
  assert.equal(JSON.parse(readFileSync(join(f.state, 'factory-pause.json'), 'utf8')).since, record.since);
  assert.match(f.output.join('\n'), /already paused/);
  f.output.length = 0;
  assert.equal(await f.run(['resume']), 0, f.output.join('\n'));
  assert.equal(f.calls.includes('task enable'), windows);
  if (windows) assert.equal(task!.disabled, false);
  else assert.ok(f.systemd.enabled.has(timer!) && f.systemd.active.has(timer!));
  assert.ok(!existsSync(join(f.state, 'factory-pause.json')));
  f.output.length = 0;
  assert.equal(await f.run(['resume']), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /not paused/);
});

test('uninstall --stop-only pauses goals in flight instead of requiring a drain, and keeps the autostart task (#60)', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.system.active = async () => [{workflowId: 'factory-intake-1-5', state: f.state, title: 'Held goal'}] as never;
  f.system.worker = () => ({running: false, canStart: true});
  f.output.length = 0;
  assert.equal(await f.run(['uninstall', '--stop-only']), 0, f.output.join('\n'));
  assert.doesNotMatch(f.output.join('\n'), /Drain these goals/);
  assert.match(f.output.join('\n'), /Finished the requested shutdown/);
  assert.ok(existsSync(join(f.state, 'factory-pause.json')));
  assert.equal(f.autostarts().length, 1, 'resume can re-enable the task, so stop-only keeps it');
  assert.equal(await f.run(['resume']), 0, f.output.join('\n'));
  assert.ok(!existsSync(join(f.state, 'factory-pause.json')));
});

test('doctor reports the pause instead of worker and listener failures (#60)', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.system.worker = () => ({running: false, canStart: false});
  assert.equal(await f.run(['pause']), 0, f.output.join('\n'));
  f.output.length = 0;
  await f.run(['doctor', '--offline']);
  assert.match(f.output.join('\n'), /Crucible paused since .* by owner/);
});

test('doctor --fix during a pause leaves autostart and the worker off until resume (#1070)', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const off = () => windows ? [...f.tasks.values()].every(task => task.disabled) : f.autostarts().every(name => !f.systemd.enabled.has(name));
  assert.ok(!off());
  assert.equal(await f.run(['pause']), 0, f.output.join('\n'));
  assert.ok(off());
  f.system.worker = () => ({running: false, canStart: true, intake: true}) as never;
  f.system.fixWorker = async () => { throw Error('a paused Factory starts no worker'); };
  for (const fix of [[], ['--fix']]) {
    f.output.length = 0;
    await f.run(['doctor', '--json', ...fix]);
    const report = JSON.parse(f.output.join('\n'));
    assert.equal(report.autostart.status, 'paused');
    assert.match(report.autostart.detail, /Switched off by the pause until crucible resume/);
    assert.doesNotMatch(f.output.join('\n'), /a paused Factory starts no worker/);
    assert.ok(off(), 'autostart stays off');
  }
  f.system.fixWorker = async () => true;
  assert.equal(await f.run(['resume']), 0, f.output.join('\n'));
  assert.ok(!off());
});

test('resume starts a worker for another state that holds a kept request, also when none ran there before the pause', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const other = join(f.state, '..', 'other-state'), repo = join(other, 'repo');
  mkdirSync(repo, {recursive: true});
  const store = new FactoryStore(join(other, 'factory.sqlite'));
  try {
    store.registerProject({id: 'other', repo, target: 'main', checks: []});
    const intake = store.createIntake('other', 'Use JSON.');
    assert.equal(await f.run(['pause', '--state', other]), 0, f.output.join('\n'));
    store.updateIntake(intake.id, intake.revision, {waitsForResume: true});
  } finally { store.close(); }
  const started: string[] = [];
  f.system.worker = () => ({running: false, canStart: true, intake: 'x'}) as never;
  f.system.fixWorker = async profile => { started.push(profile.state); return true; };
  assert.equal(await f.run(['resume']), 0, f.output.join('\n'));
  assert.ok(started.some(state => samePath(state, other)), started.join(', '));
});

test('a connected superagent chat cannot run installation-wide pause, resume or uninstall --stop-only (#60)', async t => {
  const f = fixture(t, {setupSuperagent: true});
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  const queue = new WatchQueue(f.state);
  try {
    const actor = {name: 'superagent', credential: queue.superagents.credential('superagent').credential};
    queue.connectSuperagentChat(actor, 'owner-chat', Date.now(), 'chat-1');
  } finally { queue.close(); }
  Object.assign(f.env, {CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'chat-1'});
  f.calls.length = 0; f.output.length = 0;
  for (const args of [['pause'], ['resume'], ['uninstall', '--stop-only']]) {
    f.output.length = 0;
    // The installer reports a refusal on its output and returns 1; it does not throw.
    assert.equal(await f.run(args), 1, args.join(' '));
    assert.match(f.output.join('\n'), /owner-only/, args.join(' '));
  }
  assert.ok(!existsSync(join(f.state, 'factory-pause.json')), 'nothing was paused');
  assert.ok(!f.calls.includes('stop factory') && !f.calls.includes('task disable') &&
    !f.calls.some(call => call.startsWith('systemctl --user disable')), f.calls.join('\n'));
  // The owner's own terminal, outside the chat, still pauses.
  delete (f.env as Record<string, string>).CLAUDECODE; delete (f.env as Record<string, string>).CLAUDE_CODE_SESSION_ID;
  assert.equal(await f.run(['pause']), 0, f.output.join('\n'));
  assert.ok(existsSync(join(f.state, 'factory-pause.json')));
});

linuxTest('a generated PostgreSQL credential is a new file only the owner can read, in a folder only the owner can enter', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const passwordFile = join(f.state, 'temporal', 'postgres-password');
  assert.equal(statSync(passwordFile).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(passwordFile)).mode & 0o777, 0o700);
  assert.match(readFileSync(passwordFile, 'utf8'), /^[a-f0-9]{64}$/);
  const write = createInstallerSystem({env: f.env}).writeCredential;
  assert.throws(() => write(passwordFile, 'b'.repeat(64)), /EEXIST/, 'an existing credential is never replaced');
});

linuxTest('setup and doctor name Linux prerequisites and their fixes, and allow existing Temporal without Docker', async t => {
  const f = fixture(t);
  f.missing.add('docker');
  for (const cli of ['copilot auth', 'copilot']) f.missing.add(cli);
  const run = f.system.run!;
  f.system.run = (command, args, cwd, env) => command === 'git' && args[0] === '--version'
    ? {ok: true, text: 'git version 2.43.0'} : run(command, args, cwd, env);
  for (const args of [['setup', '--yes'], ['doctor']]) {
    f.output.length = 0;
    assert.equal(await f.run(args), 1);
    const output = f.output.join('\n');
    assert.match(output, /FAIL \| Git \| Git 2\.43\.0 is too old\. Install Git 2\.44 or newer.*ppa:git-core\/ppa/);
    assert.match(output, /FAIL \| Docker \| Install Docker Engine .*existing Temporal server/);
    assert.match(output, /FAIL \| Docker Compose \| Install the Docker Compose v2 plugin/);
    assert.match(output, /FAIL \| Docker engine \| .*systemctl enable --now docker.*usermod -aG docker "\$USER"/);
    assert.doesNotMatch(output, /Windows|PowerShell|\.cmd|\.exe|Docker Desktop|long paths/);
  }
  f.system.run = run;
  writeFileSync(f.answerFile, 'Q3: {mode: existing, address: temporal.example:7233}\n');
  f.output.length = 0;
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /SKIP \| Docker \|/);
  assert.ok(!f.calls.some(call => call.includes('--no-recreate')));
});

linuxTest('the Copilot sign-in fixes name the Linux command', async t => {
  const f = fixture(t);
  f.system.catalog = async cli => ({present: cli !== 'copilot', signedIn: false, models: []});
  assert.equal(await f.run(['setup', '--yes']), 1);
  const output = f.output.join('\n');
  assert.match(output, /FAIL \| copilot CLI \| .*sign in from copilot\./);
  assert.match(output, /FAIL \| copilot sign-in \| Open copilot, complete/);
  assert.doesNotMatch(output, /copilot\.exe/);
});

linuxTest('setup asks the autostart question without naming Windows, installs the timer and uninstall removes it (#1055)', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--dry-run']), 0, f.output.join('\n'));
  assert.equal(f.questions.filter(question => /start automatically/i.test(question)).length, 1);
  assert.match(f.output.join('\n'), /Would install a systemd user timer/);
  assert.deepEqual(f.autostarts(), []);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  assert.doesNotMatch([...f.output, ...f.questions].join('\n'), /Windows|PowerShell|\.cmd\b/);
  assert.ok(f.output.some(line => line.includes('Command: ' + join(f.prefix, 'bin', 'crucible'))));
  const [timer] = f.autostarts();
  assert.equal(readInstallation(f.root)!.dashboardTask?.name, timer);
  assert.equal(readInstallation(f.root)!.dashboardTask?.boot, true, 'setup turned lingering on');
  f.output.length = 0;
  assert.equal(await f.run(['doctor']), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /PASS \| Dashboard autostart \| crucible-dashboard-\w+\.timer runs at system start/);
  assert.match(f.output.join('\n'), /PASS \| Both command links \| .*not on your PATH: add export PATH=/);
  f.system.worker = () => ({running: false, canStart: true});
  f.system.unlink = async () => { assert.deepEqual(f.autostarts(), [], 'remove autostart before removing command links'); };
  assert.equal(await f.run(['uninstall']), 0, f.output.join('\n'));
  assert.deepEqual(f.autostarts(), []);
  assert.equal(readInstallation(f.root)!.dashboardTask, undefined);
});

linuxTest('without lingering doctor warns and names loginctl enable-linger, and doctor --fix turns it on once allowed (#1055)', async t => {
  const f = fixture(t);
  f.systemd.lingerAllowed = false;
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.output.length = 0;
  assert.equal(await f.run(['doctor']), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /WARN \| Dashboard autostart \| .*after you sign in.*run loginctl enable-linger \S+\./);
  f.systemd.lingerAllowed = true;
  f.output.length = 0;
  assert.equal(await f.run(['doctor', '--fix']), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /PASS \| Dashboard autostart \| .*at system start/);
  assert.equal(readInstallation(f.root)!.dashboardTask?.boot, true);
});

linuxTest('without a systemd user session setup, doctor, pause and uninstall go on and doctor says why (#1055)', async t => {
  const f = fixture(t);
  f.systemd.session = false;
  assert.equal(await f.run(['setup', '--dry-run']), 0, f.output.join('\n'));
  assert.match(f.output.join('\n'), /Start at boot is unavailable: systemctl --user cannot reach/);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.output.length = 0;
  assert.equal(await f.run(['doctor', '--fix']), 0, f.output.join('\n'));
  const rows = f.output.join('\n').split('\n').filter(line => line.includes('Dashboard autostart'));
  assert.equal(rows.length, 1);
  assert.match(rows[0]!, /^WARN \| Dashboard autostart \| Start at boot is unavailable: .*crucible dashboard --ensure\./);
  assert.deepEqual(f.autostarts(), []);
  f.system.worker = () => ({running: false, canStart: true});
  f.system.unlink = async () => {};
  for (const args of [['pause'], ['resume'], ['uninstall']]) assert.equal(await f.run(args), 0, f.output.join('\n'));
});

linuxTest('pause fails when an installed timer cannot be reached, instead of leaving autostart on (#1055)', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.systemd.session = false;
  f.calls.length = 0; f.output.length = 0;
  assert.equal(await f.run(['pause']), 1, f.output.join('\n'));
  assert.match(f.output.join('\n'), /systemd user session/);
  assert.ok(!f.calls.includes('stop factory'));
});

linuxTest('uninstall reports and leaves a unit without a creation record (#1055)', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const file = installationFile(f.root), {dashboardTask: task, ...profile} = readInstallation(f.root)!;
  writeFileSync(file, JSON.stringify(profile));
  f.system.worker = () => ({running: false, canStart: true});
  f.system.unlink = async () => {};
  f.output.length = 0;
  assert.equal(await f.run(['uninstall']), 0, f.output.join('\n'));
  assert.deepEqual(f.autostarts(), [task!.name]);
  assert.ok(f.output.some(line => line.includes(task!.name) && /record/i.test(line)), f.output.join('\n'));
});

linuxTest('commands go to ~/.local when npm\'s global prefix is not writable, and uninstall keeps a command it does not own', async t => {
  const f = fixture(t);
  delete (f.env as Record<string, string | undefined>).CRUCIBLE_INSTALL_PREFIX;
  const locked = join(f.base, 'system-node'), home = join(f.base, 'home');
  mkdirSync(locked);
  chmodSync(locked, 0o500);
  f.cleanup.push(() => chmodSync(locked, 0o700));
  (f.env as Record<string, string>).HOME = home;
  const run = f.system.run!;
  f.system.run = (command, args, cwd, env) => command === 'npm' && args[0] === 'prefix'
    ? {ok: true, text: locked} : run(command, args, cwd, env);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  // Root can write any folder, so as root npm's own prefix stays selected.
  const prefix = process.getuid!() === 0 ? locked : join(home, '.local');
  assert.equal(readInstallation(f.root)!.prefix, prefix);
  chmodSync(locked, 0o700);
  installCommandLinks(prefix, f.root);
  const system = createInstallerSystem({env: f.env, run: f.system.run});
  assert.deepEqual(system.linked(prefix), {root: f.root, valid: true});
  const foreign = join(prefix, 'bin', 'herdr-factory');
  rmSync(foreign);
  writeFileSync(foreign, '#!/bin/sh\n');
  assert.deepEqual(system.linked(prefix), {root: f.root, valid: false});
  f.system.worker = () => ({running: false, canStart: true});
  f.system.unlink = system.unlink;
  assert.equal(await f.run(['uninstall', '--install', f.root]), 1);
  assert.match(f.output.at(-1)!, /herdr-factory does not point to this checkout/);
  assert.ok(!f.calls.some(call => call.startsWith('npm rm')));
  assert.equal(readFileSync(foreign, 'utf8'), '#!/bin/sh\n');
});

linuxTest('a port held by another user\'s process is busy although its owner cannot be read', async t => {
  const f = fixture(t);
  const table = join(f.base, 'tcp');
  // Docker's root proxy on port 7233 (0x1C41): the socket is listed, its file descriptor is not readable.
  writeFileSync(table, '  sl  local_address rem_address   st\n' +
    '   0: 0100007F:1C41 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 999999999 1\n');
  assert.deepEqual([...linuxListeningPorts([table])], [7233]);
});

linuxTest('the browser opens with xdg-open, and without a display or xdg-open setup prints the address', async t => {
  const f = fixture(t);
  const tools = join(f.base, 'tools'), opened = join(f.base, 'opened');
  mkdirSync(tools);
  writeFileSync(join(tools, 'xdg-open'), `#!/bin/sh\nprintf %s "$1" > "${opened}"\n`, {mode: 0o755});
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const profile = readInstallation(f.root)!;
  const open = async (env: NodeJS.ProcessEnv) => {
    const lines: string[] = [];
    createInstallerSystem({env: {...f.env, ...env}, print: line => lines.push(line)}).openDashboard(profile);
    for (let waited = 0; !lines.length && !existsSync(opened) && waited < 5_000; waited += 20) await delay(20);
    return lines.join('\n');
  };
  const address = /Open http:\/\/hf-[a-f0-9]+\.localhost:8240\/ yourself, or run ".*bin\/crucible" dashboard/;
  assert.match(await open({PATH: tools}), address, 'no display');
  assert.match(await open({PATH: f.base, DISPLAY: ':0'}), address, 'no xdg-open');
  assert.equal(existsSync(opened), false);
  assert.equal(await open({PATH: tools, DISPLAY: ':0'}), '');
  for (let waited = 0; !readFileSync(opened, 'utf8') && waited < 5_000; waited += 20) await delay(20);
  assert.match(readFileSync(opened, 'utf8'), /^http:\/\/hf-[a-f0-9]+\.localhost:8240\/$/, 'no sign-in token on a command line');
});

linuxTest('setup does not count the Herdr Core server or its own shell as users of the checkout', async t => {
  const f = fixture(t);
  mkdirSync(f.root);
  // herdr-core starts its server on demand, and the server keeps the folder of the command that started it.
  const core = join(f.base, 'herdr-core'), home = join(f.base, 'home');
  mkdirSync(home);
  writeFileSync(core, '#!/bin/sh\npwd -P\n', {mode: 0o755});
  const env = {...f.env, HOME: home, HERDR_CORE_PATH: core};
  assert.equal(createInstallerSystem({env}).run('hc', ['ls']).text, home);
  const shell = {pid: process.ppid, created: '42', commandLine: 'sh', executable: '/bin/sh', cwd: f.root};
  const other = {...shell, pid: 2_000_000_000};
  const users = (row: typeof shell) => createInstallerSystem({env: f.env, print: () => {}, processes: () => [row]})
    .checkoutUsers({root: f.root, state: f.state} as Parameters<InstallerSystem['checkoutUsers']>[0]);
  assert.deepEqual(users(shell), [], 'the shell or npm that started setup from the checkout');
  assert.deepEqual(users(other), ['Running process PID 2000000000 (sh)']);
  // A sign-in check that setup started works in the checkout too, and a helper it leaves behind is gone a moment later (#1116).
  const child = spawn('sleep', ['60'], {cwd: f.root, stdio: 'ignore'});
  t.after(() => child.kill('SIGKILL'));
  await once(child, 'spawn');
  assert.deepEqual(users({...shell, pid: child.pid!}), []);
  let looks = 0;
  assert.deepEqual(createInstallerSystem({env: f.env, print: () => {}, processes: () => looks++ ? [] : [other]})
    .checkoutUsers({root: f.root, state: f.state} as Parameters<InstallerSystem['checkoutUsers']>[0]), []);
  // npm keeps the checkout as its folder; an Orchestrator runs a program of the checkout.
  const node = {...shell, executable: '/usr/bin/node'};
  assert.deepEqual(users({...node, argv: ['node', '/usr/lib/node_modules/npm/bin/npm-cli.js', 'run', 'setup']} as typeof shell), []);
  assert.deepEqual(users({...node, argv: ['node', '--no-warnings', 'src/cli.ts', 'chat']} as typeof shell), [`Running process PID ${process.ppid} (node)`]);
});

test('setup, update and doctor hide the credentials in what they print',async t=>{
  const f=fixture(t),token='ghp_'+'a1B2c3'.repeat(6);
  const broken=(command:string)=>{throw Error(`${command} refused https://app:hunter2@`+`host.test with ${token} and DB_PASS=hunter2`);};
  assert.equal(await f.run(['setup', '--yes']),0,f.output.join('\n'));
  Object.assign(f.system,{run:()=>broken('command'),latestRelease:async()=>broken('lookup'),ask:async()=>broken('ask')});
  for(const args of [['setup','--yes'],['update'],['doctor'],['doctor','--json'],['update','--json']]){
    f.output.length=0;
    await f.run(args);
    const said=f.output.join('\n');
    assert.match(said,/\[credential redacted\]/,args.join(' ')+': '+said);
    assert.doesNotMatch(said,/hunter2|ghp_/,args.join(' '));
    if(args.includes('--json'))assert.doesNotThrow(()=>JSON.parse(f.output.at(-1)!),said);
  }
});

test('a failed npm step of setup and update says what npm and the compiler said, without credentials',async t=>{
  const f=fixture(t),token='ghp_'+'a1B2c3'.repeat(6);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  const run=f.system.run!,{activate:_fixtureActivate,...overrides}=f.system;
  let failing='run build';
  const broken:InstallerSystem['run']=(command,args,cwd,env)=>command==='npm'&&args.join(' ')===failing
    ?{ok:false,text:'src/cli.ts(3,1): error TS2304: Cannot find name.',error:`npm warn old lockfile\nnpm error code E401 for ${token}`}:run(command,args,cwd,env);
  const system=createInstallerSystem({...overrides,run:broken},async()=>({
    restartsWorkers:true,supportsBeforeStop:true,supportsReleaseSelection:true,runningGoals:async()=>[],
    activate:async(root,_commit,options)=>{await options.beforeStop();options.npm(['ci'],root);options.npm(['run','build'],root);},
  }));
  Object.assign(f.system,{run:broken,activate:system.activate});
  for(const [step,advice] of [['run build','Check that this release supports your Node version'],['ci','Check registry access']] as const){
    failing=step;f.output.length=0;
    assert.equal(await f.run(['update','v4.6.0']),1);
    const said=f.output.join('\n');
    assert.ok(said.includes(advice),said);
    assert.match(said,/error TS2304: Cannot find name\.\nnpm error code E401 for \[credential redacted\]/);
    assert.doesNotMatch(said,/ghp_|npm warn/);
  }
  failing='ci';f.output.length=0;
  const fresh=fixture(t),freshRun=fresh.system.run!;
  fresh.system.run=(command,args,...rest)=>command==='npm'&&args[0]==='ci'?{ok:false,text:'',error:'npm error code ENOSPC'}:freshRun(command,args,...rest);
  assert.equal(await fresh.run(['setup','--yes']),1);
  assert.match(fresh.output.join('\n'),/Dependency installation failed\.[^]*npm error code ENOSPC/);
});

test('a command that fails without a word says how it ended',()=>{
  const {run}=createInstallerSystem({env:process.env});
  assert.deepEqual(run(process.execPath,['-e','process.exit(3)']),{ok:false,text:'',error:'It printed nothing and exited with code 3.'});
  assert.deepEqual(run(process.execPath,['-e','console.log("out");console.error("why");process.exit(3)']),{ok:false,text:'out',error:'why'});
  assert.match(run('no-such-program',[]).error!,/no-such-program ENOENT/);
});

test('setup says where a settings file is broken, without quoting it',async t=>{
  const f=fixture(t);
  assert.equal(await f.run(['setup','--yes']),0,f.output.join('\n'));
  writeFileSync(f.config,'{\n  "default": hunter2\n}');
  f.output.length=0;
  assert.equal(await f.run(['setup','--yes']),1);
  const said=f.output.join('\n');
  assert.match(said,/Cannot read .*cannot be parsed \(line 2, column 14\)/);
  assert.doesNotMatch(said,/hunter2/);
  for(const args of [['doctor'],['doctor','--json']]){
    f.output.length=0;
    await f.run(args);
    const report=f.output.join('\n');
    assert.match(report,/The configuration is invalid: .*cannot be parsed \(line 2, column 14\)\. Run setup or repair/);
    assert.doesNotMatch(report,/hunter2/);
  }
});
