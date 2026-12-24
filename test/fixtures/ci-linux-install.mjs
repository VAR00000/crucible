import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter, isAbsolute, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {testModel} from '../../src/install/test-model.ts';
import {releaseVersion} from '../../src/contracts/release-version.ts';
import {command, fromInstalled, longCommand, releasePlan, timing, workspace} from './ci-release-upgrade.mjs';
import {samePath} from '../../src/platform/path-identity.ts';
import {carryGoalAcrossUpdate} from './ci-update-in-flight.mjs';
import {smoke} from './ci-shim-shells.mjs';
import {legProject, prependPath, protocolChange} from './ci-windows-legs.mjs';

/*
 * The linux-install CI job (#1059): what `check` and `upgrade` prove for Windows, on a disposable ubuntu-24.04 runner, as its own
 * user in its own HOME with the default layout an owner gets, and with bundled Temporal on Docker.
 *
 *   preview, setup, doctor -> update to the candidate -> owner CLI through the npm command links in sh and bash -> back ->
 *   update with a goal in flight -> update to a release whose build fails (rolls back) -> uninstall --stop-only, resume, uninstall
 *
 * The upgrade starts from the published stable release once its installer accepts Linux. Until then it starts from a release staged
 * from the candidate: its tree under the stable version's number, with the candidate on top of it, as the publisher stages a canary.
 * Only the agent CLI (ci-fake-codex.mjs) and, for the goals, the worker's models (ci-scripted-worker.mjs) are stand-ins.
 *
 *   node test/fixtures/ci-linux-install.mjs        needs `npm ci` and `npm run update -- herdr-core` in the workspace
 */

const script = fileURLToPath(import.meta.url);
const fixture = name => fileURLToPath(new URL(name, import.meta.url));
const dashboardPort = 8240;
const minute = 60_000;

/** The owner's POSIX shells; each runs a command link as typed, arguments single-quoted. */
export const linuxShells = {sh: {label: 'sh'}, bash: {label: 'bash'}};
const posixLiteral = value => "'"+String(value).replaceAll("'", "'\\''")+"'";

export function posixInvocation(shell, file, args) {
  if (!linuxShells[shell]) throw Error('Unknown shell '+shell);
  const word = arg => typeof arg === 'object' && arg && 'raw' in arg ? String(arg.raw) : posixLiteral(arg);
  return {program: shell, args: ['-c', [posixLiteral(file), ...args.map(word)].join(' ')]};
}

/** Whether a release's scripts/install-environment.mjs lets its installer run on Linux. */
export const installsOnLinux = source => /['"]linux['"]/.test(source);

/** The canary tag after `version` on the same day, for the release whose build fails. */
export function brokenTag(version) {
  const {core, day, sequence} = releaseVersion(version);
  return `v${core}-canary.${day}.${BigInt(sequence ?? '1')+1n}`;
}

const identity = {GIT_AUTHOR_NAME: 'Crucible CI', GIT_AUTHOR_EMAIL: 'ci@example.invalid',
  GIT_COMMITTER_NAME: 'Crucible CI', GIT_COMMITTER_EMAIL: 'ci@example.invalid'};

/**
 * A mirror of the public repository in `scratch` with the release to install (main), the candidate and a release whose build fails.
 */
function stageReleases(scratch, plan) {
  const remote = join(scratch, 'remote.git'), stage = join(scratch, 'stage');
  const git = (cwd, ...args) => command('git', args, {cwd, env: {...process.env, ...identity}});
  git(scratch, 'init', '--quiet', '--bare', '--initial-branch=main', remote);
  git(remote, 'fetch', '--no-tags', workspace, 'HEAD:refs/heads/candidate-source');
  let published;
  try { published = git(workspace, 'show', 'refs/tags/'+plan.stable+':scripts/install-environment.mjs'); }
  catch { /* The tag is not in this checkout. */ }
  git(scratch, 'clone', '--quiet', '--no-checkout', '--', remote, stage);
  git(stage, 'checkout', '--quiet', '--detach', plan.commit);
  const commit = (manifest, message) => {
    writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2)+'\n');
    git(stage, 'commit', '--quiet', '--no-verify', '--allow-empty', '-am', message);
    git(remote, 'fetch', '--no-tags', stage, 'HEAD');
    return git(stage, 'rev-parse', 'HEAD');
  };
  const manifest = JSON.parse(readFileSync(join(stage, 'package.json'), 'utf8'));
  const tag = plan.stable;
  let base, candidate = plan.commit;
  if (published && installsOnLinux(published)) {
    git(remote, 'fetch', '--no-tags', workspace, 'refs/tags/'+tag+':refs/tags/'+tag);
    base = git(remote, 'rev-parse', tag+'^{commit}');
  } else {
    console.log(`NOTE | The published ${tag} cannot install on Linux: the upgrade starts from a release staged from the candidate.`);
    base = commit({...manifest, version: releaseVersion(tag).core}, 'Stage Crucible '+tag);
    candidate = commit(manifest, 'Stage Crucible '+plan.candidate.version);
    git(remote, 'tag', tag, base);
  }
  git(remote, 'tag', plan.candidate.tag, candidate);
  git(stage, 'checkout', '--quiet', '--detach', candidate);
  const broken = brokenTag(plan.candidate.version);
  git(remote, 'tag', broken, commit({...manifest, scripts: {...manifest.scripts, build: 'node -e "process.exit(1)"'}},
    'Stage a release whose build fails'));
  git(remote, 'update-ref', 'refs/heads/main', base);
  git(remote, 'update-ref', 'refs/heads/canary', candidate);
  return {remote, tag, base, candidate, broken};
}

/** The live processes that run from, or name, one of `folders`. */
function processesIn(folders) {
  return readdirSync('/proc').filter(name => /^\d+$/.test(name) && Number(name) !== process.pid).flatMap(pid => {
    try {
      const commandLine = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim();
      const cwd = readlinkSync(`/proc/${pid}/cwd`);
      return commandLine && folders.some(folder => commandLine.includes(folder) || cwd === folder || cwd.startsWith(folder+'/'))
        ? [`${pid} ${commandLine} (in ${cwd})`] : [];
    } catch { return []; }
  });
}

/** Start at boot (#1055): the systemd user timer of this installation, which must be 'on', 'off' or 'gone'. */
function checkStartAtBoot(phase, expected) {
  const units = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user');
  const found = existsSync(units) ? readdirSync(units).filter(name => /^crucible-dashboard-.*\.(?:service|timer)$/.test(name)).sort() : [];
  assert.equal(found.length, expected === 'gone' ? 0 : 2, `start at boot ${phase}: ${found.join(', ')}`);
  if (expected === 'gone') return;
  const [service, timer] = found;
  const systemctl = (...args) => spawnSync('systemctl', ['--user', ...args], {encoding: 'utf8', timeout: 2 * minute});
  for (const question of ['is-enabled', 'is-active'])
    assert.equal(systemctl(question, timer).status === 0, expected === 'on', `start at boot ${phase}: ${question}`);
  console.log(`OK | start at boot ${phase}: ${timer} is ${expected}`);
  return () => { const {status, stderr} = systemctl('start', service); assert.equal(status, 0, stderr); };
}

async function run() {
  // Ubuntu gives an owner a group of their own and then this umask; a hosted runner has 022.
  process.umask(0o002);
  const started = performance.now();
  const home = homedir();
  const data = process.env.XDG_DATA_HOME || join(home, '.local', 'share');
  const checkout = join(data, 'Programs', 'Crucible');
  const herdrCore = join(workspace, '.factory', 'herdr-core', 'cli', 'hc');
  assert.ok(existsSync(herdrCore), 'Run npm run update -- herdr-core first: '+herdrCore);
  for (const folder of [checkout, join(data, 'crucible')])
    assert.ok(!existsSync(folder), `${folder} exists: this job installs into a fresh HOME only.`);
  const scratch = mkdtempSync(join(process.env.RUNNER_TEMP, 'crucible-linux-'));
  const plan = await releasePlan();
  const releases = stageReleases(scratch, plan);
  const {releaseRepository} = await import('../../src/install/public-releases.ts');
  const {linuxCommandPrefix, commandFile, moduleFolder} = await import('../../src/platform/command-links.ts');

  // The agent CLI an owner has signed in to.
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'codex'), `#!/bin/sh\nexec ${posixLiteral(process.execPath)} ${posixLiteral(fixture('ci-fake-codex.mjs'))} "$@"\n`);
  chmodSync(join(bin, 'codex'), 0o755);
  const prefix = linuxCommandPrefix(command('npm', ['prefix', '--global']), process.env);
  const env = {...prependPath(prependPath(process.env, join(prefix, 'bin'), delimiter), bin, delimiter), HERDR_CORE_PATH: herdrCore,
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.'+pathToFileURL(releases.remote).href+'.insteadOf', GIT_CONFIG_VALUE_0: releaseRepository(),
    GIT_TERMINAL_PROMPT: '0'};
  const crucible = commandFile(prefix, 'crucible', 'linux');
  const links = [crucible, commandFile(prefix, 'herdr-factory', 'linux'), join(moduleFolder(prefix, 'linux'), 'crucible')];
  const linked = () => links.filter(file => lstatSync(file, {throwIfNoEntry: false}));
  const run = (program, args, {cwd = scratch, capture = false, label, timeout = 6 * minute} = {}) =>
    command(program, args, {cwd, env, capture, label, timeout});
  const cli = (args, options) => run(crucible, args, options);
  /** A command that asks the owner something: it runs on a terminal, and `answer` is what the owner types. */
  const ask = (args, answer, label) => {
    const begun = performance.now();
    const line = [crucible, ...args].map(posixLiteral).join(' ');
    const result = spawnSync('script', ['-qefc', line, '/dev/null'], {cwd: scratch, env, input: answer+'\n', encoding: 'utf8',
      timeout: longCommand, maxBuffer: 16 * 1024 * 1024});
    process.stdout.write(result.stdout+result.stderr);
    timing(label, begun);
    assert.equal(result.status, 0, 'crucible '+args.join(' '));
    return result.stdout;
  };
  const health = async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${dashboardPort}/api/health`, {signal: AbortSignal.timeout(5_000), redirect: 'error'});
      return await response.json();
    } catch { return undefined; }
  };
  const gitAt = (cwd, ...args) => command('git', args, {cwd});
  /** The install runs `commit`, its doctor passes and its own dashboard answers. */
  const verify = async (commit, channel) => {
    assert.equal(gitAt(checkout, 'rev-parse', 'HEAD'), commit);
    const version = JSON.parse(cli(['version', '--json'], {capture: true}));
    assert.equal(version.commit, commit, JSON.stringify(version));
    assert.equal(version.channel, channel, JSON.stringify(version));
    const doctor = spawnSync(crucible, ['doctor', '--json', '--install', checkout], {cwd: scratch, env, encoding: 'utf8', timeout: 6 * minute});
    const report = JSON.parse(doctor.stdout);
    for (const {status, name, detail} of report.checks) console.log(status+' | '+name+' | '+detail);
    assert.equal(report.ok, true, 'doctor must pass');
    const dashboard = await health();
    assert.ok(dashboard && samePath(dashboard.root, checkout), 'The dashboard of this install must answer: '+JSON.stringify(dashboard));
    return {...dashboard, state: report.state};
  };

  const answers = join(scratch, 'answers.json');
  writeFileSync(answers, JSON.stringify({Q3: 'bundled', Q4: {cli: 'codex', model: testModel.modelId, reasoning: testModel.reasoningEffort},
    Q5: {}, Q6: false, Q9: {port: dashboardPort, open: false, access: 'local'}, Q15: true}));

  let installed = false, removed = false;
  const state = join(data, 'crucible');
  const readRecord = () => {
    const file = join(checkout, '.factory', 'installation.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
  };
  try {
    console.log(`Install ${releases.tag} at ${releases.base}`);
    mkdirSync(join(data, 'Programs'), {recursive: true});
    gitAt(scratch, '-c', 'url.'+pathToFileURL(releases.remote).href+'.insteadOf='+releaseRepository(),
      'clone', '--quiet', '--branch', 'main', '--', releaseRepository(), checkout);
    run('npm', ['ci'], {cwd: checkout, label: 'npm ci (setup bootstrap)', timeout: longCommand});
    const preview = run('npm', ['run', 'setup', '--', '--dry-run', '--use-existing', '--answers', answers],
      {cwd: checkout, capture: true, label: 'setup preview'});
    console.log(preview);
    assert.match(preview, /Would start the dashboard/);
    assert.ok(!existsSync(join(data, 'crucible')) && !linked().length, 'The preview must create no state and no command links');
    installed = true;
    run('npm', ['run', 'setup', '--', '--use-existing', '--answers', answers], {cwd: checkout, label: 'setup', timeout: longCommand});
    assert.deepEqual(linked(), links, 'Setup links both commands');
    const first = await verify(releases.base, 'stable');
    assert.ok(samePath(first.state, state), first.state);
    const record = readRecord();
    assert.ok(record?.temporalProject, 'Setup must have started its own Temporal Compose project');
    const boot = checkStartAtBoot('after setup', 'on');
    process.kill(first.pid);
    for (const end = Date.now() + minute; (await health())?.pid === first.pid;) {
      assert.ok(Date.now() < end, 'The dashboard must stop');
      await delay(200);
    }
    boot();
    const booted = await verify(releases.base, 'stable');
    assert.notEqual(booted.pid, first.pid, 'The timer\'s service starts the dashboard again');

    console.log(`Update to ${plan.candidate.tag} at ${releases.candidate}`);
    cli(['update', plan.candidate.tag, '--channel', 'canary'], {label: 'update to the candidate', timeout: longCommand});
    const updated = await verify(releases.candidate, 'canary');
    assert.notEqual(updated.pid, booted.pid, 'The update must restart the dashboard on the candidate');
    // Moves the Temporal containers that setup created to the candidate's pins and leaves the checkout clean for the next update (#1136).
    run('npm', ['run', 'update', '--', 'temporal'], {cwd: checkout, label: 'npm run update -- temporal'});
    assert.equal(gitAt(checkout, 'status', '--porcelain'), '');

    await smokeOwnerCommands({scratch, checkout, state, data, env, prefix, commit: releases.candidate, record});

    console.log('Return to '+releases.tag);
    ask(['update', releases.tag, '--channel', 'stable'], 'yes', 'return to stable');
    await verify(releases.base, 'stable');

    await goalAcrossUpdate({scratch, checkout, state, env, cli, plan, releases, record, herdrCore});
    await verify(releases.candidate, 'canary');

    console.log('Update to '+releases.broken+', whose build fails');
    const failing = performance.now();
    const failed = spawnSync(crucible, ['update', releases.broken, '--channel', 'canary'],
      {cwd: scratch, env, encoding: 'utf8', timeout: longCommand, maxBuffer: 16 * 1024 * 1024});
    timing('update that rolls back', failing);
    process.stdout.write(failed.stdout+failed.stderr);
    assert.notEqual(failed.status, 0, 'The update must report the failed build');
    assert.match(failed.stdout+failed.stderr, /npm run build/);
    await verify(releases.candidate, 'canary');

    cli(['uninstall', '--stop-only', '--install', checkout], {label: 'uninstall --stop-only'});
    assert.equal(await health(), undefined, 'uninstall --stop-only stops the dashboard');
    assert.deepEqual(processesIn([checkout, state]), [], 'uninstall --stop-only stops every process of the install');
    checkStartAtBoot('after uninstall --stop-only', 'off');
    cli(['resume', '--install', checkout], {label: 'resume'});
    await verify(releases.candidate, 'canary');
    checkStartAtBoot('after resume', 'on');
    // Resume started the worker, which uninstall refuses to remove under.
    cli(['uninstall', '--stop-only', '--install', checkout], {label: 'uninstall --stop-only'});
    const printed = ask(['uninstall', '--install', checkout], 'no', 'uninstall');
    assert.match(printed, /Temporal kept running/);
    checkStartAtBoot('after uninstall', 'gone');

    assert.equal(await health(), undefined, 'uninstall stops the dashboard');
    assert.deepEqual(linked(), [], 'uninstall removes the command links');
    assert.deepEqual(processesIn([checkout, state, scratch]), [], 'uninstall leaves no process of the install');
    // Uninstall keeps Temporal and the state on purpose (it cannot tell that nothing else uses the server); the runner removes them.
    removeTemporal(checkout, state, record.temporalProject);
    removed = true;
  } finally {
    if (installed && !removed) {
      // A failed run still stops what it started; its own failure is the one to report.
      for (const [label, cleanup] of [
        ['uninstall --stop-only', () => cli(['uninstall', '--stop-only', '--install', checkout])],
        ['Temporal', () => readRecord()?.temporalProject && removeTemporal(checkout, state, readRecord().temporalProject)],
      ]) {
        try { cleanup(); }
        catch (error) { console.log(`::warning::Cleanup of ${label} failed: ${error.message}`); }
      }
    }
    spawnSync(herdrCore, ['server', 'stop'], {cwd: home, env, encoding: 'utf8', timeout: minute});
  }
  timing('linux install job', started);
  return 0;
}

/** Removes the bundled Temporal deployment and its data, and requires that none of it is left. */
function removeTemporal(checkout, state, project) {
  const password = readFileSync(join(state, 'temporal', 'postgres-password'), 'utf8');
  command('docker', ['compose', '--file', join(checkout, 'deploy', 'temporal', 'compose.yaml'), '--project-name', project,
    'down', '--volumes'], {env: {...process.env, HERDR_TEMPORAL_DB_PASSWORD: password}, label: 'remove Temporal'});
  const label = 'label=com.docker.compose.project='+project;
  assert.equal(command('docker', ['ps', '--all', '--quiet', '--filter', label]), '', 'No container is left');
  assert.equal(command('docker', ['volume', 'ls', '--quiet', '--filter', label]), '', 'No volume is left');
}

/** Leg #910's smoke, through the npm command links in sh and bash, with its requests planned by the scripted worker. */
async function smokeOwnerCommands({scratch, checkout, state, data, env, prefix, commit, record}) {
  const begun = performance.now();
  const control = join(scratch, 'smoke');
  mkdirSync(join(control, 'replies'), {recursive: true});
  const shellNames = Object.keys(linuxShells);
  shellNames.forEach((shell, index) => writeFileSync(join(control, 'replies', String(index + 1).padStart(3, '0')+'.json'), JSON.stringify({
    message: 'Plan settled; waiting for your go.', notes: 'One marker file.',
    brief: {outcome: 'Add the marker', acceptance: ['The marker exists'], dependencies: []}, ready: true, start: false, ownerPending: true})));
  // The skills a superagent install writes go to a scratch profile; the data folder stays the install's.
  const profile = join(scratch, 'profile');
  mkdirSync(profile);
  const smokeEnv = {...env, HOME: profile, XDG_DATA_HOME: data};
  const {address, namespace} = record.answers.Q3;
  const worker = spawn(process.execPath, [fixture('ci-scripted-worker.mjs'), checkout, state, address, namespace, control, 'smoke'],
    {cwd: checkout, env, stdio: ['pipe', 'pipe', 'inherit']});
  const exited = new Promise(resolve => worker.once('exit', resolve));
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('The scripted worker was not ready in 3 minutes')), 3 * minute);
      worker.stdout.on('data', chunk => chunk.includes('"ready":true') && (clearTimeout(timer), resolve()));
      worker.once('exit', code => (clearTimeout(timer), reject(Error('The scripted worker exited ('+code+')'))));
    });
    // A directory with a space, as a home folder with one: the shells must pass the path through whole.
    const spaced = join(scratch, "owner's files");
    const repo = join(spaced, 'project');
    mkdirSync(repo, {recursive: true});
    const git = (...args) => command('git', ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.invalid', ...args], {cwd: repo});
    git('init', '--quiet', '--initial-branch=main');
    writeFileSync(join(repo, 'crucible.json'), JSON.stringify(legProject(process.execPath)));
    git('add', 'crucible.json');
    git('commit', '--quiet', '-m', 'Configure Crucible');
    const forms = ['crucible', 'herdr-factory'].map(name => ({id: name, file: name, path: join(prefix, 'bin', name)}));
    const requestOpened = {value: false};
    for (const shell of shellNames) {
      const requestFile = join(spaced, `request ${shell} $HOME; a, b (c).txt`);
      writeFileSync(requestFile, 'Add a marker file for '+shell+'.');
      const ran = smoke({shell, scratch, prefix, env: smokeEnv, plan: {commit}, repo, requestFile, name: 'lookout'+shell,
        configPath: record.config, requestOpened, forms, invocation: posixInvocation, label: linuxShells[shell].label});
      console.log(`${ran} commands passed under ${shell}`);
    }
  } finally {
    worker.stdin.end();
    if (await Promise.race([exited.then(() => 'exited'), delay(60_000).then(() => 'timeout')]) === 'timeout') worker.kill();
  }
  timing('owner CLI smoke', begun);
}

/** Leg #909's goal in flight, from the release back to the candidate with the release's own updater. */
async function goalAcrossUpdate({scratch, checkout, state, env, cli, plan, releases, record, herdrCore}) {
  const {installedWorkerProtocol, workerProtocol} = await import('../../src/install/update-carry-over.ts');
  const installed = installedWorkerProtocol(checkout);
  const bumped = protocolChange(installed, workerProtocol(readFileSync(join(workspace, 'src', 'store.ts'), 'utf8')));
  if (bumped) {
    console.log('SKIP | update with a goal in flight: '+bumped);
    cli(['update', plan.candidate.tag, '--channel', 'canary'], {label: 'update to the candidate', timeout: longCommand});
    return;
  }
  const control = join(scratch, 'control');
  mkdirSync(control);
  const previous = {checkout, state, env: {...env}, base: releases.base, configPath: record.config};
  previous.cli = (args, capture = false, label) => command(join(checkout, 'scripts', 'crucible.mjs'), args, {cwd: checkout, env: previous.env, capture, label});
  previous.fixture = (action, label, ...args) =>
    command(process.execPath, [script, '--installed', action, checkout, ...args], {cwd: checkout, env: previous.env, capture: false, label, timeout: longCommand});
  const {address, namespace} = record.answers.Q3;
  await carryGoalAcrossUpdate({previous, plan: {commit: releases.candidate, candidate: plan.candidate}, temporal: {address, namespace},
    scratch, control, herdrCore,
    // The smoke's project keeps its ID in this state: the goal's repository needs its own.
    project: {...legProject(process.execPath), id: 'in-flight'}});
}

export async function main() {
  const [mode, action, checkout, ...args] = process.argv.slice(2);
  if (mode === '--installed') {
    // The installer is called directly: the command's entry point, which names the data folder, is bypassed.
    (await import('../../src/platform/local-app-data.ts')).defaultLocalAppData();
    return fromInstalled(action, checkout, args);
  }
  if (process.platform !== 'linux' || process.env.GITHUB_ACTIONS !== 'true' || !isAbsolute(process.env.RUNNER_TEMP ?? ''))
    throw Error('Run the Linux install verification on a disposable Linux Actions runner.');
  return run();
}

if (import.meta.main) process.exitCode = await main();
