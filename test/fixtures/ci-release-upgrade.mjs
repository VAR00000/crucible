import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {inspectWindowsProcesses} from '../../src/installation-processes.ts';
import {latestPublishedRelease, releaseRepository} from '../../src/public-releases.ts';
import {compareReleaseVersions, releaseVersion} from '../../src/release-version.ts';
import {readPackageVersion, readReleaseHistory, releaseDatabaseManifest, releaseDatabaseSchema, releaseFile} from '../../src/release.ts';
import {installationFile, pathKey} from '../../src/installation-profile.ts';

const script = fileURLToPath(import.meta.url);
const workspace = fileURLToPath(new URL('../../', import.meta.url));
const npm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const config = JSON.parse(readFileSync(new URL('./ci-install-config.json', import.meta.url), 'utf8'));
const dashboardPort = 18240;
const skip = reason => console.log('SKIP | '+reason);

function timing(label, started) {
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

export function command(program, args, {cwd = workspace, env = process.env, capture = true, label} = {}) {
  const started = performance.now();
  try {
    const result = spawnSync(program, args, {cwd, env, encoding:'utf8', windowsHide:true, timeout:360_000,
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

async function fromInstalled(action, checkout, args) {
  const setup = action === 'setup';
  assert.ok(setup || action === 'update');
  const moduleAt = name => pathToFileURL(join(checkout, setup ? 'src' : 'dist/src', name+(setup ? '.ts' : '.js'))).href;
  const {installer} = await import(moduleAt('installer'));
  const {createInstallerSystem} = await import(moduleAt('installer-system'));
  // The stable release can still have a 15-second inventory limit on busy hosted runners.
  const inventory = {processes: checkout => inspectWindowsProcesses(undefined, checkout)};
  const native = createInstallerSystem(inventory);
  const binding = config.default;
  const ready = {present:true,signedIn:true,models:[{id:binding.model,reasoning:[binding.reasoning]}]};
  const unavailable = {present:false,signedIn:false,models:[]};
  // A retry can reuse the installation saved before dashboard startup and skip provisioning.
  const needsBootstrap = setup && !existsSync(installationFile(checkout));
  let reusedBootstrap = false;
  if (setup) skip('This runner lacks Herdr, a Temporal server and signed-in agents. Setup uses readiness fixtures.');
  const result = await installer([action, ...args, '--install', checkout], {
    ...inventory,
    run: (program, argv, cwd, extra) => {
      if (setup && program === 'docker') return {ok:false,text:'CI uses an existing Temporal profile.'};
      if (setup && program === 'hc' && (argv[0] === '--version' || argv.join(' ') === 'ls --json'))
        return {ok:true,text:'CI readiness fixture'};
      if (setup && program === 'npm' && argv.length === 1 && argv[0] === 'ci' && cwd &&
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

async function exercise(scratch, stableTag, candidate, commit) {
  const root = mkdtempSync(join(scratch, 'release-'));
  const remote = join(root, 'remote.git');
  const checkout = join(root, 'install');
  const app = join(root, 'app');
  const state = join(app, 'crucible');
  const prefix = join(root, 'commands');
  const configPath = join(state, 'config.json');
  const baseRef = 'refs/tags/'+stableTag;
  const repo = releaseRepository(), mirror = pathToFileURL(remote).href;
  const gitAt = (cwd, ...args) => command('git', args, {cwd});
  gitAt(root, 'init', '--quiet', '--bare', '--initial-branch=main', remote);
  gitAt(remote, 'fetch', '--no-tags', workspace, baseRef+':'+baseRef, 'HEAD:refs/heads/candidate');
  const base = gitAt(remote, 'rev-parse', '--verify', baseRef+'^{commit}');
  assert.equal(gitAt(remote, 'rev-parse', '--verify', 'refs/heads/candidate'), commit);
  gitAt(remote, 'update-ref', 'refs/heads/main', base);
  gitAt(remote, 'tag', candidate.tag, commit);
  gitAt(root, 'clone', '--quiet', '--branch', 'main', '--', remote, checkout);
  mkdirSync(app);
  const npmCache = command(process.execPath, [npm, 'config', 'get', 'cache']);
  assert.ok(isAbsolute(npmCache), 'Expected the runner npm cache path');
  const env = {...process.env, LOCALAPPDATA:app, CRUCIBLE_INSTALL_STATE:state, CRUCIBLE_DEFAULT_STATE:state,
    CRUCIBLE_INSTALL_PREFIX:prefix, CRUCIBLE_INSTALL_CONFIG:configPath, npm_config_cache:npmCache,
    CRUCIBLE_DASHBOARD_PORT:String(dashboardPort),
    GIT_CONFIG_COUNT:'1', GIT_CONFIG_KEY_0:'url.'+mirror+'.insteadOf', GIT_CONFIG_VALUE_0:repo,
    GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'Never'};
  const installed = (args, capture = false, label) => command(process.execPath, args, {cwd:checkout, env, capture, label});
  const fixture = (action, label, ...args) => installed([script, '--installed', action, checkout, ...args], false, label);
  const cli = (args, capture = false) => installed([join(checkout, 'scripts', 'crucible.mjs'), ...args], capture);
  const verify = (version, expected, channel) => {
    const started = performance.now();
    assert.equal(gitAt(checkout, 'rev-parse', 'HEAD'), expected);
    assert.ok(existsSync(join(state, 'factory.sqlite')), 'The installer must create SQLite state');
    const installedConfig = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.deepEqual(installedConfig.default, config.default);
    assert.equal(installedConfig.permissions.yolo, config.permissions.yolo);
    for (const name of ['crucible.cmd','herdr-factory.cmd']) assert.ok(existsSync(join(prefix, name)), name);
    const text = cli(['version', '--json'], true);
    const actual = JSON.parse(text);
    assert.equal(actual.version, version);
    assert.equal(actual.commit, expected);
    assert.equal(actual.channel, channel);
    console.log(text);
    const doctor = JSON.parse(cli(['doctor', '--offline', '--json', '--install', checkout], true));
    assert.equal(doctor.ok, true);
    assert.equal(realpathSync(doctor.state), realpathSync(state));
    for (const {status,name,detail} of doctor.checks) console.log(status+' | '+name+' | '+detail);
    timing('verify '+version, started);
  };

  console.log('Install '+stableTag+' at '+base);
  const answers = join(root, 'answers.json');
  writeFileSync(answers, JSON.stringify({
    Q3:{mode:'existing',address:'127.0.0.1:1',namespace:'default'}, Q4:config.default, Q5:{},
    Q6:config.permissions.yolo, Q9:{port:dashboardPort,open:false,access:'local'}, Q15:false,
  }));
  // The full install loads the source installer and supplies the dependencies for setup's build.
  installed([npm, 'ci'], false, 'stable npm ci (setup bootstrap)');
  try {
    await runStableSetup(() => fixture('setup', 'stable setup', '--use-existing', '--answers', answers));
    verify(stableTag.slice(1), base, 'stable');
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
    fixture('update', 'candidate activation', candidate.tag, '--channel', 'canary');
    verify(candidate.version, commit, 'canary');
    console.log('Return to '+stableTag);
    const selected = JSON.parse(cli(['update', '--channel', 'stable', '--check', '--json', '--install', checkout], true));
    assert.equal(selected.tag, stableTag, 'The public stable release changed during verification');
    reportQueueEvidence('before return to stable', state);
    try {
      fixture('update', 'stable activation', '--channel', 'stable');
    } catch (error) {
      reportQueueEvidence('failed return to stable', state);
      throw error;
    }
    verify(stableTag.slice(1), base, 'stable');
    assert.deepEqual(releaseDatabaseManifest([state]), before);
  } finally {
    if (existsSync(join(prefix, 'crucible.cmd')))
      installed([join(checkout, 'scripts', 'crucible.mjs'), 'uninstall', '--stop-only', '--install', checkout], false, 'fixture shutdown');
  }
}

export async function main() {
  if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' || !isAbsolute(process.env.RUNNER_TEMP ?? ''))
    throw Error('Run release upgrade verification on a disposable Windows Actions runner.');
  const [mode, action, checkout, ...args] = process.argv.slice(2);
  if (mode === '--installed') return fromInstalled(action, checkout, args);
  // The new release verifies ownership of the helper cache ancestors, including the volume root.
  const scratch = mkdtempSync(join(process.env.LOCALAPPDATA, 'Temp', 'crucible-upgrade-'));
  const commit = command('git', ['rev-parse','--verify','HEAD']);
  assert.equal(commit, process.env.GITHUB_SHA, 'Expected the exact CI candidate commit');
  console.log('Candidate '+process.env.GITHUB_EVENT_NAME+' '+process.env.GITHUB_REF+' tree '+command('git', ['rev-parse', 'HEAD^{tree}']));
  const stable = await latestPublishedRelease('stable');
  assert.ok(compareReleaseVersions(stable, '1.3.0') >= 0, 'Stable must support release channels');
  const packageVersion = readPackageVersion(workspace);
  assert.ok(packageVersion && releaseVersion(packageVersion)?.core === packageVersion, 'Expected a candidate package version');
  const day = new Date().toISOString().slice(0,10).replaceAll('-','');
  let version = packageVersion+'-canary.'+day;
  if (compareReleaseVersions(version, stable) <= 0) {
    // Keep the tested tree and commit intact when the package version already matches stable.
    const [major, minor, patch] = stable.slice(1).split('.');
    version = [major, minor, BigInt(patch)+1n].join('.')+'-canary.'+day;
  }
  await exercise(scratch, stable, {version, tag:'v'+version}, commit);
  return 0;
}

if (import.meta.main) process.exitCode = await main();
