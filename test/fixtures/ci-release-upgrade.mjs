import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {latestPublishedRelease, releaseRepository} from '../../src/public-releases.ts';
import {compareReleaseVersions, releaseVersion} from '../../src/release-version.ts';
import {readPackageVersion, readReleaseHistory, releaseDatabaseManifest} from '../../src/release.ts';

const script = fileURLToPath(import.meta.url);
const workspace = fileURLToPath(new URL('../../', import.meta.url));
const npm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const config = JSON.parse(readFileSync(new URL('./ci-install-config.json', import.meta.url), 'utf8'));
const legacyTag = /^v1\.2\.(0|[1-9]\d*)$/;
const lacksChannels = tag => compareReleaseVersions(tag, '1.3.0') < 0;
const moduleAt = (checkout, name) => pathToFileURL(join(checkout, 'src', name+'.ts')).href;
const skip = reason => console.log('SKIP | '+reason);

function command(program, args, {cwd = workspace, env = process.env, capture = true} = {}) {
  return execFileSync(program, args, {cwd, env, encoding:'utf8', windowsHide:true, timeout:360_000,
    stdio:['ignore',capture?'pipe':'inherit','inherit']})?.trim();
}

async function fromReleasedInstaller(action, checkout, answers) {
  const {installer} = await import(moduleAt(checkout, 'installer'));
  const {createInstallerSystem} = await import(moduleAt(checkout, 'installer-system'));
  const native = createInstallerSystem({});
  const binding = config.default;
  const ready = {present:true,signedIn:true,models:[{id:binding.model,reasoning:[binding.reasoning]}]};
  const unavailable = {present:false,signedIn:false,models:[]};
  skip('This runner lacks Herdr, a Temporal server and signed-in agents. Setup and legacy doctor use readiness fixtures.');
  const args = action === 'setup' ? ['--use-existing', '--answers', answers] : [];
  return installer([action, '--install', checkout, ...args], {
    run: (program, argv, ...rest) => {
      if (program === 'docker') return {ok:false,text:'CI uses an existing Temporal profile.'};
      if (program === 'hc' && (argv[0] === '--version' || argv.join(' ') === 'ls --json'))
        return {ok:true,text:'CI readiness fixture'};
      return native.run(program, argv, ...rest);
    },
    catalog: async cli => cli === binding.cli ? ready : unavailable,
    temporal: async () => ({reachable:true,namespace:true}),
    print: line => {
      // The released installer requires readiness for setup. Report those probes as skipped in CI.
      const fixtureRow = /^PASS \| (Herdr(?: connection)?|codex (?:CLI|sign-in)|.+ model and effort|(?:Existing )?Temporal (?:server|namespace)|Worker) \| /.exec(line);
      if (fixtureRow) skip(fixtureRow[1]+' uses fixture readiness.');
      else console.log(line);
    },
  });
}

function exercise(scratch, stableTag, candidate, commit, returnToStable) {
  const root = mkdtempSync(join(scratch, 'release-'));
  const remote = join(root, 'remote.git');
  const checkout = join(root, 'install');
  const app = join(root, 'app');
  const state = join(app, 'crucible');
  const prefix = join(root, 'commands');
  const configPath = join(state, 'config.json');
  const baseRef = 'refs/tags/'+stableTag;
  const legacy = lacksChannels(stableTag);
  const repo = releaseRepository(), mirror = pathToFileURL(remote).href;
  const gitAt = (cwd, ...args) => command('git', args, {cwd});
  gitAt(root, 'init', '--quiet', '--bare', '--initial-branch=main', remote);
  gitAt(remote, 'fetch', '--no-tags', workspace, baseRef+':'+baseRef, 'HEAD:refs/heads/candidate');
  const base = gitAt(remote, 'rev-parse', '--verify', baseRef+'^{commit}');
  assert.equal(gitAt(remote, 'rev-parse', '--verify', 'refs/heads/candidate'), commit);
  gitAt(remote, 'update-ref', 'refs/heads/main', base);
  gitAt(remote, 'tag', candidate.tag, commit);
  gitAt(root, 'clone', '--quiet', '--branch', 'main', '--', mirror, checkout);
  mkdirSync(app);
  const env = {...process.env, LOCALAPPDATA:app, CRUCIBLE_INSTALL_STATE:state, CRUCIBLE_DEFAULT_STATE:state,
    CRUCIBLE_INSTALL_PREFIX:prefix, CRUCIBLE_INSTALL_CONFIG:configPath,
    GIT_CONFIG_COUNT:'1', GIT_CONFIG_KEY_0:'url.'+mirror+'.insteadOf', GIT_CONFIG_VALUE_0:repo,
    GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'Never'};
  const installed = (args, capture = false) => command(process.execPath, args, {cwd:checkout, env, capture});
  const fixture = (action, ...args) => installed([script, '--released-installer', action, checkout, ...args]);
  const cli = (args, capture = false) => installed([join(checkout, 'scripts', 'crucible.mjs'), ...args], capture);
  const verify = (version, expected, channel, oldCli = false) => {
    assert.equal(gitAt(checkout, 'rev-parse', 'HEAD'), expected);
    assert.ok(existsSync(join(state, 'factory.sqlite')), 'The installer must create SQLite state');
    const installedConfig = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.deepEqual(installedConfig.default, config.default);
    assert.equal(installedConfig.permissions.yolo, config.permissions.yolo);
    for (const name of ['crucible.cmd','herdr-factory.cmd']) assert.ok(existsSync(join(prefix, name)), name);
    if (oldCli) {
      const text = cli(['version'], true);
      assert.ok(text.startsWith('Crucible '+version+' (commit '+expected.slice(0,7)), text);
      console.log(text);
      fixture('doctor');
    } else {
      const text = cli(['version', '--json'], true);
      const actual = JSON.parse(text);
      assert.equal(actual.version, version);
      assert.equal(actual.commit, expected);
      if (channel) assert.equal(actual.channel, channel);
      console.log(text);
      const doctor = JSON.parse(cli(['doctor', '--offline', '--json', '--install', checkout], true));
      assert.equal(doctor.ok, true);
      assert.equal(realpathSync(doctor.state), realpathSync(state));
      for (const {status,name,detail} of doctor.checks) console.log(status+' | '+name+' | '+detail);
    }
  };

  console.log('Install '+stableTag+' at '+base);
  const answers = join(root, 'answers.json');
  writeFileSync(answers, JSON.stringify({
    Q3:{mode:'existing',address:'127.0.0.1:1',namespace:'default'}, Q4:config.default, Q5:{},
    Q6:config.permissions.yolo, ...(!legacy?{Q15:false}:{}),
  }));
  // Load the tag's source installer. Setup performs its own dependency install, build and linking.
  installed([npm, 'ci', '--omit=dev']);
  try {
    fixture('setup', answers);
    verify(stableTag.slice(1), base, 'stable', legacy);
    const before = releaseDatabaseManifest([state]);
    const recorded = readReleaseHistory(state).findLast(release => release.commit === base)?.databases;
    if (legacy) {
      try { gitAt(remote, 'merge-base', '--is-ancestor', base, commit); }
      catch (error) {
        if (error.status !== 1) throw error;
        skip(stableTag+' only supports fast-forward updates and is outside the tested commit’s ancestry.');
        return;
      }
    }
    console.log('Update to '+candidate.tag+' at '+commit);
    cli(['update', candidate.tag, ...(!legacy?['--channel','canary']:[]), '--install', checkout]);
    verify(legacy?candidate.packageVersion:candidate.version, commit, legacy?undefined:'canary');
    if (!returnToStable) return;
    const after = releaseDatabaseManifest([state]);
    if (!isDeepStrictEqual(before, after)) {
      skip('Returning to '+stableTag+' requires a restore because the SQLite schema fingerprints changed.');
      return;
    }
    if (!legacy && !after.every(db => recorded?.some(saved => saved.path === db.path && saved.schema === db.schema))) {
      skip(stableTag+' lacks a matching recorded fingerprint for each current SQLite database.');
      return;
    }
    if (legacy) {
      if (before.length > 1) {
        skip(stableTag+' backs up factory.sqlite only. The downgrade requires a verified watcher database backup.');
        return;
      }
      // The old updater installed the tree without recording its channel.
      cli(['update', candidate.tag, '--channel', 'canary', '--install', checkout]);
      verify(candidate.version, commit, 'canary');
    }
    console.log('Return to '+stableTag);
    const selected = JSON.parse(cli(['update', '--channel', 'stable', '--check', '--json', '--install', checkout], true));
    assert.equal(selected.tag, stableTag, 'The public stable release changed during verification');
    cli(['update', '--channel', 'stable', '--install', checkout]);
    verify(stableTag.slice(1), base, 'stable', legacy);
    assert.deepEqual(releaseDatabaseManifest([state]), before);
  } finally {
    if (existsSync(join(prefix, 'crucible.cmd'))) cli(['uninstall', '--stop-only', '--install', checkout]);
  }
}

async function main() {
  if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' || !isAbsolute(process.env.RUNNER_TEMP ?? ''))
    throw Error('Run release upgrade verification on a disposable Windows Actions runner.');
  const [mode, action, checkout, answers] = process.argv.slice(2);
  if (mode === '--released-installer') return fromReleasedInstaller(action, checkout, answers);
  // The new release verifies ownership of the helper cache ancestors, including the volume root.
  const scratch = mkdtempSync(join(process.env.LOCALAPPDATA, 'Temp', 'crucible-upgrade-'));
  const commit = command('git', ['rev-parse','--verify','HEAD']);
  assert.equal(commit, process.env.GITHUB_SHA, 'Expected the exact CI candidate commit');
  const stable = await latestPublishedRelease('stable');
  const packageVersion = readPackageVersion(workspace);
  assert.ok(packageVersion && releaseVersion(packageVersion)?.core === packageVersion, 'Expected a candidate package version');
  const day = new Date().toISOString().slice(0,10).replaceAll('-','');
  let version = packageVersion+'-canary.'+day;
  if (compareReleaseVersions(version, stable) <= 0) {
    // Keep the tested tree and commit intact when the package version already matches stable.
    const [major, minor, patch] = stable.slice(1).split('.');
    version = [major, minor, BigInt(patch)+1n].join('.')+'-canary.'+day;
  }
  const candidate = {version, tag:'v'+version, packageVersion};
  exercise(scratch, stable, candidate, commit, true);
  if (!legacyTag.test(stable)) {
    const previous = command('git', ['tag','--list','--sort=-version:refname','v1.2.*'])
      .split(/\r?\n/).find(tag => legacyTag.test(tag));
    if (previous) exercise(scratch, previous, candidate, commit, false);
    else skip('The public repository has no v1.2.x release tag to install.');
  }
  return 0;
}

process.exitCode = await main();
