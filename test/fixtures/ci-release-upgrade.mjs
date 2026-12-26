import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {inspectWindowsProcesses} from '../../src/install/installation-processes.ts';
import {latestPublishedRelease, releaseRepository} from '../../src/install/public-releases.ts';
import {compareReleaseVersions, releaseVersion} from '../../src/contracts/release-version.ts';
import {legacySequenceNote, releaseSequence} from '../../src/install/release-sequence.ts';
import {readPackageVersion, readReleaseHistory, releaseDatabaseManifest, releaseDatabaseSchema, releaseFile} from '../../src/platform/release.ts';
import {installationFile, pathKey} from '../../src/platform/installation-profile.ts';

import {config} from './ci-install-config.ts';
import {sourceModule} from './source-module.mjs';

export const script = fileURLToPath(import.meta.url);
export const workspace = fileURLToPath(new URL('../../', import.meta.url));
export const npm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
export const dashboardPort = 18240;
// A fresh-clone setup and the npx route each install and build a whole release in one command.
export const longCommand = 900_000;
const skip = reason => console.log('SKIP | '+reason);

export function timing(label, started) {
  console.log('TIME | '+label+' | '+((performance.now() - started) / 1000).toFixed(1)+' s');
}

function queueEvidence(file) {
  try {
    using db = new DatabaseSync(file, {readOnly: true});
    const {objects} = db.prepare("SELECT count(*) AS objects FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'").get();
    return {hash: releaseDatabaseSchema(file), objects};
  } catch { return null; }
}

function reportQueueEvidence(phase, state) {
  let evidence;
  try {
    const queue = join(state, 'watcher', 'queue.sqlite');
    const queueKey = pathKey(queue);
    const recorded = readReleaseHistory(state).map(({databases}) => databases?.find(({path}) => path === queueKey)?.schema ?? null);
    const directory = join(state, 'backups');
    const backups = existsSync(directory) ? readdirSync(directory).filter(name => /^queue-before-.*\.sqlite$/.test(name))
      .map(name => queueEvidence(join(directory, name))) : [];
    evidence = {recorded, live: queueEvidence(queue), backups};
  } catch { evidence = null; }
  console.log('QUEUE | '+phase+' | '+JSON.stringify(evidence));
}

class CommandFailure extends Error {
  #output;

  constructor(program, args, result) {
    super(`Command failed (${result.error?.code ?? result.signal ?? result.status}): ${program} ${args.join(' ')}`,
      {cause:result.error});
    this.#output = [result.stdout, result.stderr].join('\n');
  }

  get output() { return this.#output; }
}

export function command(program, args, {cwd = workspace, env = process.env, capture = true, label, timeout = 360_000} = {}) {
  const started = performance.now();
  try {
    const result = spawnSync(program, args, {cwd, env, encoding:'utf8', windowsHide:true, timeout,
      maxBuffer:16 * 1024 * 1024, stdio:['ignore','pipe','pipe']});
    const failed = result.error || result.status !== 0;
    if ((!capture || failed) && result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (failed) throw new CommandFailure(program, args, result);
    return result.stdout.trim();
  } finally {
    if (label) timing(label, started);
  }
}

export async function runStableSetup(run) {
  try {
    run();
    return;
  } catch (error) {
    if (!(error instanceof CommandFailure)) throw error;
    const reason = ['database is locked', 'The dashboard could not verify ownership of its listener.']
      .find(message => error.output.includes(message));
    if (!reason) throw error;
    console.log('Retrying stable setup once after '+reason);
  }
  await delay(1_000);
  run();
}

export async function fromInstalled(action, checkout, args) {
  const setup = action === 'setup';
  assert.ok(setup || action === 'update');
  // Setup from a published tag runs that release's installer from its package, as npx does, and clones the install.
  const source = process.env.CRUCIBLE_UPGRADE_SOURCE || checkout;
  const moduleAt = name => pathToFileURL(sourceModule(join(source, setup ? 'src' : 'dist/src'), name+(setup ? '.ts' : '.js'))).href;
  const {installer} = await import(moduleAt('installer'));
  const {createInstallerSystem} = await import(moduleAt('installer-system'));
  // The stable release can still have a 15-second inventory limit on busy hosted runners.
  // Linux reads /proc through the installer's own inventory.
  const inventory = process.platform === 'win32' ? {processes: checkout => inspectWindowsProcesses(undefined, checkout)} : {};
  const native = createInstallerSystem(inventory);
  const binding = config.default;
  const ready = {present:true,signedIn:true,models:[{id:binding.model,reasoning:[binding.reasoning]}]};
  const unavailable = {present:false,signedIn:false,models:[]};
  // A retry can reuse the installation saved before dashboard startup and skip provisioning.
  const needsBootstrap = setup && source === checkout && !existsSync(installationFile(checkout));
  let reusedBootstrap = false;
  if (setup) skip('This runner lacks Herdr, a Temporal server and signed-in agents. Setup uses readiness fixtures.');
  // The in-flight leg (#909) has no Herdr to relaunch a worker, so it names the candidate's scripted worker here: update still finds
  // and stops the previous worker itself and calls the restart, which starts this one on the updated install.
  const restart = !setup && process.env.CI_UPGRADE_RESTART_WORKER ? JSON.parse(process.env.CI_UPGRADE_RESTART_WORKER) : undefined;
  const result = await installer([action, ...args, '--install', checkout], {
    ...inventory,
    ...restart ? {restartWorker: async (root, stopped) => {
      console.log('RESTART | the updater restarts the worker of '+stopped.state+' as '+restart.label);
      const log = openSync(join(restart.control, restart.label+'-worker.log'), 'a');
      const child = spawn(process.execPath, [restart.script, root, stopped.state, restart.address, restart.namespace, restart.control, restart.label],
        {cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log, log], env: {...process.env, CI_WORKER_DETACHED: '1'}});
      child.unref();
    }} : {},
    run: (program, argv, cwd, extra) => {
      if (setup && program === 'docker') return {ok:false,text:'CI uses an existing Temporal profile.'};
      if (setup && program === 'hc' && (argv[0] === '--version' || argv.join(' ') === 'ls --json'))
        return {ok:true,text:'CI readiness fixture'};
      if (setup && source === checkout && program === 'npm' && argv.length === 1 && argv[0] === 'ci' && cwd &&
          realpathSync(cwd) === realpathSync(checkout)) {
        assert.ok(!reusedBootstrap, 'Setup requested another dependency installation');
        reusedBootstrap = true;
        return {ok:true,text:'Reusing the npm ci that loaded the source installer'};
      }
      const started = performance.now();
      try { return native.run(program, argv, cwd, extra); }
      finally { if (program === 'npm') timing('npm '+argv.slice(0, 2).join(' '), started); }
    },
    ...(setup ? {
      catalog: async cli => cli === binding.cli ? ready : unavailable,
      temporal: async () => ({reachable:true,namespace:true}),
      startDashboard: async profile => {
        const started = performance.now();
        try { return await native.startDashboard(profile); }
        finally { timing('dashboard listener readiness', started); }
      },
    } : {
      ask: async prompt => {
        assert.match(prompt, /Returning to stable requires restoring the upgrade backup/);
        assert.deepEqual(args, ['--channel', 'stable']);
        return 'yes';
      },
    }),
    print: line => {
      const fixtureRow = setup && /^PASS \| (Herdr(?: connection)?|codex (?:CLI|sign-in)|.+ model and effort|(?:Existing )?Temporal (?:server|namespace)|Worker) \| /.exec(line);
      if (fixtureRow) skip(fixtureRow[1]+' uses fixture readiness.');
      else console.log(line);
    },
  });
  if (needsBootstrap && result === 0) assert.ok(reusedBootstrap, 'Setup must consume the bootstrap dependency install');
  return result;
}

export function installation(root, checkout, remote, port = dashboardPort) {
  const app = join(root, 'app');
  const state = join(app, 'crucible');
  const prefix = join(root, 'commands');
  const configPath = join(state, 'config.json');
  const repo = releaseRepository(), mirror = pathToFileURL(remote).href;
  mkdirSync(app);
  const npmCache = command(process.execPath, [npm, 'config', 'get', 'cache']);
  assert.ok(isAbsolute(npmCache), 'Expected the runner npm cache path');
  const env = {...process.env, LOCALAPPDATA:app, CRUCIBLE_INSTALL_STATE:state, CRUCIBLE_DEFAULT_STATE:state,
    CRUCIBLE_INSTALL_PREFIX:prefix, CRUCIBLE_INSTALL_CONFIG:configPath, npm_config_cache:npmCache,
    CRUCIBLE_DASHBOARD_PORT:String(port),
    GIT_CONFIG_COUNT:'1', GIT_CONFIG_KEY_0:'url.'+mirror+'.insteadOf', GIT_CONFIG_VALUE_0:repo,
    GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'Never'};
  const installed = (args, capture = false, label, cwd = existsSync(checkout) ? checkout : root, timeout) =>
    command(process.execPath, args, {cwd, env, capture, label, timeout});
  const fixture = (action, label, ...args) => installed([script, '--installed', action, checkout, ...args], false, label,
    undefined, longCommand);
  const cli = (args, capture = false, label) => installed([join(checkout, 'scripts', 'crucible.mjs'), ...args], capture, label);
  const gitAt = (cwd, ...args) => command('git', args, {cwd});
  const health = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {signal:AbortSignal.timeout(5_000), redirect:'error'});
    assert.ok(response.ok, 'The dashboard must answer its health check');
    return response.json();
  };
  const verify = async (version, expected, channel) => {
    const started = performance.now();
    assert.equal(gitAt(checkout, 'rev-parse', 'HEAD'), expected);
    assert.ok(existsSync(join(state, 'factory.sqlite')), 'The installer must create SQLite state');
    const installedConfig = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.deepEqual(installedConfig.default, config.default);
    assert.equal(installedConfig.permissions.yolo, config.permissions.yolo);
    for (const name of ['crucible.cmd','herdr-factory.cmd']) assert.ok(existsSync(join(prefix, name)), name);
    const text = cli(['version', '--json'], true);
    const actual = JSON.parse(text);
    // Released setups before #875 can record package.json's core when their dashboard records the release first.
    const versions = [version].flat();
    assert.ok(versions.includes(actual.version), `Expected version ${versions.join(' or ')}, got ${actual.version}`);
    if (actual.version !== versions[0]) console.log(`NOTE | Recorded ${actual.version}, not ${versions[0]}: that release's setup let its dashboard record the release first.`);
    assert.equal(actual.commit, expected);
    assert.equal(actual.channel, channel);
    console.log(text);
    const doctor = JSON.parse(cli(['doctor', '--offline', '--json', '--install', checkout], true));
    assert.equal(doctor.ok, true);
    assert.equal(realpathSync(doctor.state), realpathSync(state));
    for (const {status,name,detail} of doctor.checks) console.log(status+' | '+name+' | '+detail);
    // The dashboard of this install keeps running across every update.
    const dashboard = await health();
    assert.equal(realpathSync(dashboard.root), realpathSync(checkout));
    assert.equal(realpathSync(dashboard.state), realpathSync(state));
    timing('verify '+version, started);
    return dashboard;
  };
  const shutdown = () => {
    if (existsSync(join(prefix, 'crucible.cmd'))) cli(['uninstall', '--stop-only', '--install', checkout], false, 'fixture shutdown');
  };
  return {state, configPath, env, installed, fixture, cli, verify, shutdown};
}

/**
 * The setup answers. `temporal` ({address, namespace}) is the Temporal service a leg that runs goals started first: the installed CLI
 * applies the install's recorded Q3 over the environment, so a worker started elsewhere would be "bound to a different runtime".
 * Without it Q3 points at a port nothing listens on, as the scenarios that run no goal never connect.
 */
export function answersFile(root, temporal, port = dashboardPort) {
  const answers = join(root, 'answers.json');
  writeFileSync(answers, JSON.stringify({
    Q3:{mode:'existing',address:temporal?.address ?? '127.0.0.1:1',namespace:temporal?.namespace ?? 'default'}, Q4:config.default, Q5:{},
    Q6:config.permissions.yolo, Q9:{port,open:false,access:'local'}, Q15:false,
  }));
  return answers;
}

/** The candidate's updater, run once through npx from its Git tag, as the docs tell an owner to (#872). */
function npxUpdate(at, remote, tag, args, label) {
  const spec = 'git+'+pathToFileURL(remote).href+'#'+tag;
  // Outside the install, so npm runs the fetched package and not the checkout's own bin.
  at.installed([npm, 'exec', '--yes', '--package='+spec, '--', 'crucible', 'update', tag, ...args], false, label, dirname(remote),
    longCommand);
}

/**
 * Installs one published release (stable or canary) as the stable scenario does: a runner-local mirror whose main is that tag
 * and which also holds the candidate tag at the tested commit, a clone of it as the install, and the release's own setup.
 * Returns the install, so a leg can run goals on it and update it to the candidate with that release's own updater.
 */
export async function installRelease(scratch, tag, candidate, commit, {temporal, port = dashboardPort} = {}) {
  const root = mkdtempSync(join(scratch, 'previous-'));
  const remote = join(root, 'remote.git');
  const checkout = join(root, 'install');
  const baseRef = 'refs/tags/'+tag;
  const gitAt = (cwd, ...args) => command('git', args, {cwd});
  gitAt(root, 'init', '--quiet', '--bare', '--initial-branch=main', remote);
  // The candidate's own tag installs the tested commit itself (the shim leg tests the candidate, not its predecessor).
  const own = tag === candidate.tag;
  gitAt(remote, 'fetch', '--no-tags', workspace, ...own ? [] : [baseRef+':'+baseRef], 'HEAD:refs/heads/candidate');
  const base = own ? commit : gitAt(remote, 'rev-parse', '--verify', baseRef+'^{commit}');
  gitAt(remote, 'update-ref', 'refs/heads/main', base);
  gitAt(remote, 'tag', candidate.tag, commit);
  gitAt(root, 'clone', '--quiet', '--branch', 'main', '--', remote, checkout);
  const at = installation(root, checkout, remote, port);
  at.installed([npm, 'ci'], false, 'npm ci for '+tag+' (setup bootstrap)');
  await runStableSetup(() => at.fixture('setup', tag+' setup', '--use-existing', '--answers', answersFile(root, temporal, port)));
  return {...at, root, remote, checkout, base, tag};
}

async function exerciseStable(scratch, stableTag, candidate, commit) {
  const root = mkdtempSync(join(scratch, 'release-'));
  const remote = join(root, 'remote.git');
  const checkout = join(root, 'install');
  const baseRef = 'refs/tags/'+stableTag;
  const gitAt = (cwd, ...args) => command('git', args, {cwd});
  gitAt(root, 'init', '--quiet', '--bare', '--initial-branch=main', remote);
  gitAt(remote, 'fetch', '--no-tags', workspace, baseRef+':'+baseRef, 'HEAD:refs/heads/candidate');
  const base = gitAt(remote, 'rev-parse', '--verify', baseRef+'^{commit}');
  assert.equal(gitAt(remote, 'rev-parse', '--verify', 'refs/heads/candidate'), commit);
  gitAt(remote, 'update-ref', 'refs/heads/main', base);
  gitAt(remote, 'tag', candidate.tag, commit);
  gitAt(root, 'clone', '--quiet', '--branch', 'main', '--', remote, checkout);
  const at = installation(root, checkout, remote);
  const {state} = at;

  console.log('Install '+stableTag+' at '+base);
  const answers = answersFile(root);
  // The full install loads the source installer and supplies the dependencies for setup's build.
  at.installed([npm, 'ci'], false, 'stable npm ci (setup bootstrap)');
  try {
    await runStableSetup(() => at.fixture('setup', 'stable setup', '--use-existing', '--answers', answers));
    await at.verify(stableTag.slice(1), base, 'stable');
    const queue = join(state, 'watcher', 'queue.sqlite');
    const deadline = performance.now() + 15_000;
    while (!queueEvidence(queue)?.objects && performance.now() < deadline) await delay(100);
    const before = releaseDatabaseManifest([state]);
    const queueKey = pathKey(queue);
    const emptySchema = createHash('sha256').update('[]').digest('hex');
    const actualQueue = before.find(({path}) => path === queueKey);
    assert.ok(actualQueue && actualQueue.schema !== emptySchema, 'Stable must initialize its watcher queue');
    const historyPath = releaseFile(state);
    const history = JSON.parse(readFileSync(historyPath, 'utf8'));
    const stable = history.at(-1);
    assert.equal(stable?.commit, base);
    // Reproduce the empty-schema observation without racing stable's watcher startup.
    stable.databases = [...(stable.databases ?? before).filter(({path}) => path !== queueKey),
      {path:queueKey, schema:emptySchema}];
    writeFileSync(historyPath, JSON.stringify(history, null, 2)+'\n');
    assert.equal(readReleaseHistory(state).at(-1)?.databases?.find(({path}) => path === queueKey)?.schema, emptySchema);
    reportQueueEvidence('before canary', state);
    console.log('Update to '+candidate.tag+' at '+commit);
    at.fixture('update', 'candidate activation', candidate.tag, '--channel', 'canary');
    await at.verify(candidate.version, commit, 'canary');
    console.log('Return to '+stableTag);
    const selected = JSON.parse(at.cli(['update', '--channel', 'stable', '--check', '--json', '--install', checkout], true));
    assert.equal(selected.tag, stableTag, 'The public stable release changed during verification');
    reportQueueEvidence('before return to stable', state);
    try {
      at.fixture('update', 'stable activation', '--channel', 'stable');
    } catch (error) {
      reportQueueEvidence('failed return to stable', state);
      throw error;
    }
    await at.verify(stableTag.slice(1), base, 'stable');
    assert.deepEqual(releaseDatabaseManifest([state]), before);
    // The fallback route: the candidate's updater drives the installed stable activator (#872, #875).
    console.log('Update '+stableTag+' to '+candidate.tag+' through npx');
    npxUpdate(at, remote, candidate.tag, ['--channel', 'canary', '--install', checkout], 'npx candidate activation');
    await at.verify(candidate.version, commit, 'canary');
  } finally {
    at.shutdown();
  }
}

/**
 * Installs the latest published canary the way an owner does (a fresh clone from its tag, channel canary) and updates
 * it to the candidate with that canary's own command (#871, #875). The candidate is staged on the canary like the
 * publisher stages it: the tested tree on top of the published canary commit.
 */
async function exerciseCanary(scratch, canaryTag, candidate, published) {
  const root = mkdtempSync(join(scratch, 'canary-'));
  const remote = join(root, 'remote.git');
  const source = join(root, 'package');
  const checkout = join(root, 'install');
  const gitAt = (cwd, ...args) => command('git', args, {cwd});
  gitAt(root, 'init', '--quiet', '--bare', '--initial-branch=main', remote);
  // Every public tag, so setup and update read the real release list (#871 recorded the wrong one).
  gitAt(remote, 'fetch', '--no-tags', workspace, 'refs/tags/v*:refs/tags/v*', 'HEAD:refs/heads/candidate-source');
  const stableCommit = gitAt(remote, 'rev-parse', '--verify', 'refs/tags/'+published.stable+'^{commit}');
  const canaryCommit = gitAt(remote, 'rev-parse', '--verify', 'refs/tags/'+canaryTag+'^{commit}');
  gitAt(remote, 'update-ref', 'refs/heads/main', stableCommit);
  gitAt(remote, 'update-ref', 'refs/heads/canary', canaryCommit);
  const tree = gitAt(workspace, 'rev-parse', 'HEAD^{tree}');
  const identity = {GIT_AUTHOR_NAME:'Crucible CI', GIT_AUTHOR_EMAIL:'ci@example.invalid',
    GIT_COMMITTER_NAME:'Crucible CI', GIT_COMMITTER_EMAIL:'ci@example.invalid'};
  const staged = command('git', ['commit-tree', tree, '-p', canaryCommit, '-m', 'Stage Crucible '+candidate.version],
    {cwd:remote, env:{...process.env, ...identity}});
  gitAt(remote, 'update-ref', 'refs/heads/canary', staged, canaryCommit);
  gitAt(remote, 'tag', candidate.tag, staged);
  // The package npx unpacks for setup: the canary's source with the commit its prepare step records.
  gitAt(root, 'clone', '--quiet', '--no-checkout', '--', remote, source);
  gitAt(source, 'checkout', '--quiet', '--detach', canaryCommit);
  const at = installation(root, checkout, remote);
  at.installed([npm, 'ci'], false, 'canary package npm ci', source);
  mkdirSync(join(source, 'dist'), {recursive:true});
  writeFileSync(join(source, 'dist', 'release.json'), JSON.stringify({release:canaryCommit})+'\n');

  console.log('Install '+canaryTag+' at '+canaryCommit);
  const answers = answersFile(root);
  try {
    at.env.CRUCIBLE_UPGRADE_SOURCE = source;
    try { await runStableSetup(() => at.fixture('setup', 'canary setup', '--answers', answers)); }
    finally { delete at.env.CRUCIBLE_UPGRADE_SOURCE; }
    // Published setups race their own dashboard for the first release record (fixed with #875), so the predecessor may
    // record its package.json core; the update below must still treat the candidate as an upgrade (#871).
    const before = await at.verify([canaryTag.slice(1), readPackageVersion(source)], canaryCommit, 'canary');
    console.log('Update '+canaryTag+' to '+candidate.tag+' with its own command');
    const dryRun = at.cli(['update', candidate.tag, '--dry-run', '--json', '--install', checkout], true, 'canary update dry run');
    assert.equal(JSON.parse(dryRun.slice(dryRun.search(/^\{/m))).status, 'ready', dryRun);
    at.installed([join(checkout, 'scripts', 'crucible.mjs'), 'update', candidate.tag, '--install', checkout], false,
      'canary own update', checkout, longCommand);
    const after = await at.verify(candidate.version, staged, 'canary');
    assert.notEqual(after.pid, before.pid, 'The update must restart the dashboard on the candidate');
  } finally {
    at.shutdown();
  }
}

/** The next canary the publisher would tag for this package version (same-day canaries take a sequence). */
export function candidateVersion(packageVersion, stable, canary, day) {
  let core = packageVersion;
  if (compareReleaseVersions(core, stable) <= 0) {
    const [major, minor, patch] = releaseVersion(stable).core.split('.');
    core = [major, minor, BigInt(patch)+1n].join('.');
  }
  const version = core+'-canary.'+day;
  if (!canary || compareReleaseVersions(version, canary) > 0) return version;
  const latest = releaseVersion(canary);
  return latest.core+'-canary.'+latest.day+'.'+(BigInt(latest.sequence ?? '1')+1n);
}

/** The newest release's activator snapshot in test/fixtures, which activate-2.test.ts runs under this installer. */
function checkPredecessorSnapshot(tag) {
  try { comparePredecessorSnapshot(tag); }
  catch (error) { console.log('::warning::Could not compare the predecessor activator snapshot. '+error.message); }
}

function comparePredecessorSnapshot(tag) {
  const snapshot = join(workspace, 'test', 'fixtures', 'predecessor-latest');
  const recorded = readFileSync(join(snapshot, 'TAG'), 'utf8').trim();
  const published = command('git', ['show', tag+':scripts/activate.mjs']);
  const current = readFileSync(join(snapshot, 'scripts', 'activate.mjs'), 'utf8').replaceAll('\r\n', '\n').trim();
  if (recorded !== tag || current !== published.replaceAll('\r\n', '\n'))
    console.log(`::warning::test/fixtures/predecessor-latest holds ${recorded}, but the newest release is ${tag}. ` +
      'Refresh it with node scripts/refresh-predecessor.mjs '+tag+'.');
}

/** Resolves the candidate tag the publisher would stage for the tested commit, and the releases it must upgrade (#875). */
export async function releasePlan() {
  const commit = command('git', ['rev-parse','--verify','HEAD']);
  assert.equal(commit, process.env.GITHUB_SHA, 'Expected the exact CI candidate commit');
  const stable = await latestPublishedRelease('stable');
  assert.ok(compareReleaseVersions(stable, '1.3.0') >= 0, 'Stable must support release channels');
  const tags = command('git', ['tag', '--list', 'v*']).split(/\r?\n/).filter(tag => releaseVersion(tag));
  const canary = await latestPublishedRelease('canary');
  // A tag whose release was never created still takes its slot, so the candidate sorts above every tag.
  const canarySlot = [canary, ...tags.filter(tag => releaseVersion(tag).channel === 'canary')].sort((a, b) => compareReleaseVersions(b, a))[0];
  const packageVersion = readPackageVersion(workspace);
  assert.ok(packageVersion && releaseVersion(packageVersion)?.core === packageVersion, 'Expected a candidate package version');
  const day = new Date().toISOString().slice(0,10).replaceAll('-','');
  const version = candidateVersion(packageVersion, stable, canarySlot, day);
  return {commit, stable, canary, tags, candidate:{version, tag:'v'+version}};
}

/** The workspace's dependencies and the Temporal CLI fixture for the legs that run the candidate's own test fixtures; the first leg installs them, the others reuse them. */
export function prepareWorkspace() {
  if (!existsSync(join(workspace, 'node_modules', '@temporalio', 'worker')))
    command(process.execPath, [npm, 'ci'], {label: 'workspace npm ci', timeout: 900_000});
  command(process.execPath, [npm, 'run', 'update', '--', 'temporal-cli'], {label: 'Temporal CLI',
    env: {...process.env, HERDR_TEMPORAL_CLI_VERSION: '1.10.0'}, timeout: 900_000});
}

/** Stages the pinned Herdr Core test build in the workspace, as the suite shards do, and returns its hc.exe. */
export function prepareHerdrCore() {
  command(process.execPath, [npm, 'run', 'update', '--', 'herdr-core'], {label: 'Herdr Core', timeout: 900_000});
  const executable = join(workspace, '.factory', 'herdr-core', 'cli', 'hc.exe');
  assert.ok(existsSync(executable), 'The Herdr Core test build must be at '+executable);
  return executable;
}

/** Where the installs go: the fast drive the workflow prepared, else the profile's Temp. Both pass the release's check of the folders above its state. */
export const scratchFolder = () => process.env.CRUCIBLE_CI_TEMP || join(process.env.LOCALAPPDATA, 'Temp');

export function requireActionsRunner() {
  if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' || !isAbsolute(process.env.RUNNER_TEMP ?? ''))
    throw Error('Run release upgrade verification on a disposable Windows Actions runner.');
}

export async function main() {
  requireActionsRunner();
  const [mode, action, checkout, ...args] = process.argv.slice(2);
  if (mode === '--installed') return fromInstalled(action, checkout, args);
  const scenarios = mode ? [mode] : ['stable', 'canary'];
  assert.ok(scenarios.every(name => name === 'stable' || name === 'canary'), 'Choose the stable or canary scenario');
  const scratch = mkdtempSync(join(scratchFolder(), 'crucible-upgrade-'));
  const {commit, stable, canary, tags, candidate} = await releasePlan();
  console.log('Candidate '+process.env.GITHUB_EVENT_NAME+' '+process.env.GITHUB_REF+' tree '+command('git', ['rev-parse', 'HEAD^{tree}']));
  // Every published tag must see the candidate as an upgrade, as publish-public checks before staging (#875).
  const sequence = releaseSequence(tags, candidate.tag);
  assert.deepEqual(sequence.blocking, [], 'The release sequence refuses the candidate');
  const note = legacySequenceNote(sequence, candidate.tag);
  if (note) console.log('NOTE | '+note);
  checkPredecessorSnapshot(compareReleaseVersions(canary, stable) > 0 ? canary : stable);
  const started = new Map();
  for (const scenario of scenarios) {
    started.set(scenario, performance.now());
    if (scenario === 'stable') await exerciseStable(scratch, stable, candidate, commit);
    else await exerciseCanary(scratch, canary, candidate, {stable});
    timing(scenario+' scenario', started.get(scenario));
  }
  return 0;
}

if (import.meta.main) process.exitCode = await main();
