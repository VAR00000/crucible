import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {test, type TestContext} from 'node:test';
import {Connection} from '@temporalio/client';
import {dashboardCredentials, dashboardRecordFile} from '../src/dashboard-auth.ts';
import {installer} from '../src/installer.ts';
import {createInstallerSystem, type InstallerSystem} from '../src/installer-system.ts';
import {readQuestions} from '../src/installer-questions.ts';
import {installationFile, readInstallation, registerInstallation, registerInstallationState, samePath} from '../src/installation-profile.ts';
import {writeNativeLaunch} from '../src/native-launch-environment.ts';
import {FactoryStore} from '../src/store.ts';
import {readReleaseHistory} from '../src/release.ts';
import {WatchQueue} from '../src/watch-queue.ts';
import {workerLogger} from '../src/worker-log.ts';
import {windowsPowerShellEnvironment} from '../src/windows-powershell.ts';

const installedVersion = '4.5.6';
const fixtureModels = {
  codex: [{id: 'gpt-6-luna', reasoning: ['low']},
    {id: 'gpt-6.2-sol', reasoning: ['low', 'medium', 'high']}, {id: 'gpt-6.2-astra', reasoning: ['low', 'high']}],
  copilot: [{id: 'gpt-6-luna', reasoning: ['low']}, {id: 'gpt-6.1-sol', reasoning: ['low', 'medium', 'high']}],
  claude: [{id: 'claude-haiku-5-5', reasoning: ['low']}, {id: 'haiku', reasoning: ['low']},
    {id: 'claude-sonnet-5-5', reasoning: ['low', 'medium', 'high']}, {id: 'claude-opus-5-5', reasoning: ['low', 'high']}],
};

function fixture(t: TestContext) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'crucible-installer-')));
  const cleanup: (() => unknown | Promise<unknown>)[] = [];
  t.after(async () => {
    for (const close of cleanup.reverse()) await close();
    rmSync(base, {recursive: true, force: true});
  });
  const root = join(base, 'checkout'), state = join(base, 'state'), config = join(base, 'config.json');
  const prefix = join(base, 'bin'), calls: string[] = [], output: string[] = [], questions: string[] = [];
  const missing = new Set<string>();
  const env = {LOCALAPPDATA: base, CRUCIBLE_INSTALL_ROOT: root, CRUCIBLE_INSTALL_STATE: state,
    CRUCIBLE_INSTALL_CONFIG: config, CRUCIBLE_INSTALL_PREFIX: prefix};
  let listening = false, temporalListening = false, fetched = false;
  const system: Partial<InstallerSystem> = {
    platform: 'win32', windowsBuild: 26100, nodeVersion: '26.0.0', env,
    print: line => output.push(line),
    ask: async prompt => { questions.push(prompt); return ''; },
    run: (command, args, cwd) => {
      const key = [command, ...args].join(' ');
      calls.push(key);
      if (missing.has(command) || missing.has(key)) return {ok: false, text: ''};
      if (command === 'reg.exe') return {ok: true, text: 'LongPathsEnabled REG_DWORD 0x1'};
      if (args.includes('core.longpaths')) return {ok: true, text: 'global true'};
      if (args[0] === 'clone') {
        mkdirSync(root);
        writeFileSync(join(root, 'package.json'), JSON.stringify({name:'crucible',version:installedVersion}));
      }
      if (args[0] === 'branch') return {ok: true, text: 'main'};
      if (args[0] === 'fetch') fetched = true;
      if (args[0] === 'rev-parse') return {ok: true, text: (fetched && args.includes('FETCH_HEAD^{commit}') ? 'b' : 'a').repeat(40)};
      if (args.includes('--no-recreate')) temporalListening = true;
      if (args[0] === 'ci' || (args[0] === 'run' && args[1] === 'build')) assert.equal(cwd, root);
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
    checkUpgradeDashboard: async () => {},
    freeDisk: () => 1n << 40n,
    activate: async (_profile, _commit, _states, beforeStop) => { await beforeStop(); calls.push('activate'); },
  };
  const answerFile = join(base, 'answers.yaml');
  writeFileSync(answerFile, 'Q4: {cli: codex, model: gpt-6-luna, reasoning: low}\nQ6: false\nQ8: 2\n');
  return {base, root, state, config, prefix, env, system, calls, output, questions, missing, cleanup, answerFile,
    run: (args: string[]) => installer(args, system)};
}

test('all installer commands refuse other platforms before looking at anything', async t => {
  const f = fixture(t);
  f.system.platform = 'linux';
  for (const command of ['setup', 'doctor', 'update', 'uninstall']) assert.equal(await f.run([command]), 1);
  assert.equal(new Set(f.output).size, 1);
  assert.match(f.output[0]!, /Windows/i);
  assert.deepEqual(f.calls, []);
});

test('setup consumes YAML answers, builds and links a fresh installation, and reuses it safely', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  const config = JSON.parse(readFileSync(f.config, 'utf8'));
  assert.deepEqual(config.default, {cli: 'codex', model: 'gpt-6-luna', reasoning: 'low'});
  assert.deepEqual(config.roles, {}, 'an explicitly selected tuple remains the default for inherited roles');
  assert.equal(config.permissions.yolo, false);
  assert.equal(config.projectDefaults.review.firstPassVerifiers, 2);
  const [release] = readReleaseHistory(f.state);
  assert.ok(release);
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

test('doctor reads the release, exit log and watcher detector without writing state', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const installed = readInstallation(f.root)!;
  const queue = new WatchQueue(f.state);
  queue.register({name:'operator'});
  queue.reportDetector();
  queue.close();
  workerLogger(f.state)('exit', {pid:42, code:17, reason:'process disappeared'});
  const realWorker = createInstallerSystem({env:f.env}).worker;
  f.system.worker = realWorker;
  const contents=()=>readdirSync(f.state).filter(name=>!/^factory\.sqlite-(?:shm|wal)$/.test(name));
  const database=join(f.state,'factory.sqlite');
  const prior=contents(),snapshot=readFileSync(database);
  f.output.length = 0;
  await f.run(['doctor']);
  const report = f.output.join('\n');
  assert.match(report, /Release \| Crucible 4\.5\.6 \(commit aaaaaaa, activated /);
  assert.match(report, /Last Factory worker exit.*code 17.*process disappeared/);
  assert.match(report, /Watchers \| 1 registration.*operator/);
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
  assert.ok(f.output.includes('PASS | Dashboard | http://127.0.0.1:8241/'));
  assert.match(f.output.join('\n'), /^PASS \| Watcher detector \| Running/m);
  assert.equal(readFileSync(record, 'utf8'), saved);
});

test('setup reports failed prerequisites in a dry run', async t => {
  const f = fixture(t);
  for (const name of ['git', 'reg.exe', 'docker --version', 'docker compose version', 'docker info', 'hc',
    'gh', 'codex auth', 'copilot']) f.missing.add(name);
  f.system.windowsBuild = 9000;
  f.system.nodeVersion = '22.0.0';
  writeFileSync(f.answerFile, 'Q11: example/project\n');
  assert.equal(await f.run(['setup', '--answers', f.answerFile, '--dry-run']), 1);
  for (const label of ['Windows', 'Node', 'Git', 'long paths', 'Docker', 'Compose', 'Herdr', 'GitHub'])
    assert.match(f.output.join('\n'), new RegExp(label, 'i'));
  assert.equal(existsSync(f.root), false);
});

const expectedSetupModels = {
  codex: {default: 'gpt-6.2-sol', developer: 'gpt-6.2-sol', verifier: 'gpt-6.2-astra', rulingReview: 'gpt-6.2-astra'},
  copilot: {default: 'gpt-6.1-sol', developer: 'gpt-6.1-sol', verifier: 'gpt-6.1-sol', rulingReview: 'gpt-6.1-sol'},
  claude: {default: 'claude-sonnet-5-5', developer: 'claude-opus-5-5', verifier: 'claude-sonnet-5-5', rulingReview: 'claude-opus-5-5'},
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
    for (const role of ['developer', 'verifier', 'rulingReview'] as const)
      assert.ok(output.includes(`PASS | ${role} model and effort | ${cli} / ${expected[role]} / high`), output);
    assert.doesNotMatch(output, /gpt-6-luna|haiku/i);
  });
}

test('setup never proposes a test fixture model, even from a fixture-only catalog', async t => {
  const f = fixture(t);
  f.system.catalog = async cli => ({present: true, signedIn: true,
    models: fixtureModels[cli].filter(({id}) => /luna|haiku/i.test(id))});
  assert.equal(await f.run(['setup', '--yes']), 1, f.output.join('\n'));
  const output = f.output.join('\n');
  assert.match(output, /choose a model and effort explicitly/i);
  assert.doesNotMatch(output, /gpt-6-luna|haiku/i);
  assert.equal(existsSync(f.config), false);
});

test('setup and doctor give Windows Server Docker alternatives and allow existing Temporal without Docker', async t => {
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

test('setup dry run reports skipped backend probes and leaves the cold cache untouched', async t => {
  const f = fixture(t);
  writeFileSync(f.answerFile, 'Q6: false\n');
  const probeArtifact = join(f.base, 'windows-job.exe');
  f.system.catalog = async cli => {
    writeFileSync(probeArtifact, 'a backend probe compiled the helper');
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
    if (args[0] === 'clone') mkdirSync(args.at(-1)!);
    if (args[0] === 'branch') return {ok: true, text: 'main'};
    if (args[0] === 'rev-parse') return {ok: true, text: 'a'.repeat(40)};
    if (command === 'reg.exe') return {ok: true, text: 'LongPathsEnabled REG_DWORD 0x1'};
    if (args.includes('core.longpaths')) return {ok: true, text: 'global true'};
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
  assert.equal(f.calls.slice(calls).some(call => /stop|activate|dashboard|--no-recreate/.test(call)), false);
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

test('full setup uses fake commands on PATH with an answers file and stores the Compose credential locally', async t => {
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
    if (args.includes('--no-recreate')) fallback(name, args, cwd);
    return {ok: result.status === 0, text: (result.stdout ?? '').trim()};
  };
  f.system.catalog = async cli => ({
    present: existsSync(join(tools, cli + '.cmd')),
    signedIn: JSON.parse(f.system.run!(cli, ['auth', 'status']).text).signedIn,
    models: fixtureModels[cli],
  });
  assert.equal(await f.run(['setup', '--answers', f.answerFile]), 0, f.output.join('\n'));
  const secret = readFileSync(join(f.state, 'temporal', 'postgres-password'), 'utf8');
  assert.match(secret, /^[a-f0-9]{64}$/);
  assert.ok(!f.output.join('\n').includes(secret));
  assert.ok(samePath(JSON.parse(readFileSync(join(f.root, '.factory', 'installation.json'), 'utf8')).root, f.root));
  assert.match(f.output.join('\n'), /PASS \| Both command links/);
});

test('update names in-flight goals and backs up SQLite before activating a version tag', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  f.system.active = async () => [{workflowId: 'goal-123', state: f.state}];
  assert.equal(await f.run(['update']), 1);
  assert.match(f.output.join('\n'), /goal-123/);
  assert.ok(!f.calls.includes('activate'));
  f.system.active = async () => [];
  const nextVersion = '4.6.0';
  f.system.activate = async (_profile, next, _states, beforeStop) => {
    assert.equal(next, 'b'.repeat(40));
    await beforeStop();
    const files = readdirSync(f.state).filter(name => /^factory-before-.*\.sqlite$/.test(name));
    assert.equal(files.length, 1);
    assert.ok(readFileSync(join(f.state, files[0]!)).subarray(0, 15).equals(Buffer.from('SQLite format 3')));
    writeFileSync(join(f.root,'package.json'), JSON.stringify({name:'crucible',version:nextVersion}));
    f.calls.push('activate');
  };
  assert.equal(await f.run(['update', 'v'+nextVersion]), 0, f.output.join('\n'));
  assert.ok(f.calls.includes('activate'));
  assert.ok(f.calls.some(call => call.startsWith('git fetch ') && call.endsWith(' refs/tags/v'+nextVersion)));
  assert.equal(readReleaseHistory(f.state).at(-1)?.version, nextVersion);
  assert.match(f.output.at(-1)!, /4\.5\.6 → Crucible 4\.6\.0 \(commit bbbbbbb, activated /);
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
    const old = 'factory-before-another-update.sqlite';
    writeFileSync(join(f.state, old), 'previous backup');
    let attempt: string | undefined;
    f.system.activate = async (_profile, _commit, _states, beforeStop) => {
      await beforeStop();
      attempt = readdirSync(f.state).find(name => name.startsWith('factory-before-') && name !== old);
      assert.ok(attempt);
      throw Object.assign(Error('Build failed.'), {recoveryRequired});
    };

    assert.equal(await f.run(['update', 'v4.6.0']), 1);
    assert.match(f.output.at(-1)!, /Build failed/);
    assert.ok(attempt);
    assert.equal(existsSync(join(f.state, attempt)), recoveryRequired);
    if (recoveryRequired) assert.ok(f.output.at(-1)!.includes(join(f.state, attempt)));
    assert.equal(readFileSync(join(f.state, old), 'utf8'), 'previous backup');
  });
}

test('update retains backups when an older activator cannot restart the previous worker', async t => {
  const f = fixture(t);
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const {activate: _fixtureActivate, ...overrides} = f.system;
  const system = createInstallerSystem({...overrides, restartWorker: async () => { throw Error('worker unavailable'); }}, async () => ({
    restartsWorkers: true,
    runningGoals: async () => [],
    activate: async (_root, _commit, {restartWorker}) => {
      try { await restartWorker({kind: 'worker', state: f.state, pid: 42, identity: '42'}); }
      catch (error) { throw Error(`The previous release was preserved. ${(error as Error).message}`); }
    },
  }));
  f.system.activate = system.activate;
  assert.equal(await f.run(['update', 'v4.6.0']), 1);
  const backup = readdirSync(f.state).find(name => name.startsWith('factory-before-'));
  assert.ok(backup);
  assert.match(f.output.at(-1)!, /worker unavailable/);
  assert.ok(f.output.at(-1)!.includes(join(f.state, backup)));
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
  const backedUp = (state: string) => readdirSync(state).some(name => /^factory-before-.*\.sqlite$/.test(name));
  assert.ok(backedUp(selected));
  assert.equal(backedUp(custom), false);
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
  f.system.processes = () => [{pid: 1234, created: '42',
    commandLine: `"${process.execPath}" "${join(f.root, 'src', 'native-job-runner.ts')}"`}];
  assert.equal(await f.run(['setup', '--yes', '--use-existing']), 1);
  assert.ok(f.output.some(line => line.includes('Running process PID 1234')));
  assert.ok(!f.calls.some(call => /^npm (ci|run build)/.test(call)));
});

test('setup builds with unreadable processes and reports the incomplete inspection once', async t => {
  const f = fixture(t);
  f.system.processes = () => [
    {pid: 1231, created: '42', commandLine: null, executable: null, cwd: null},
    {pid: 1232, created: '42', commandLine: 'service.exe', executable: '', cwd: null},
    {pid: 1233, created: '42', commandLine: `node "${join(f.base, 'missing.mjs')}"`, executable: process.execPath, cwd: f.base},
  ];
  assert.equal(await f.run(['setup', '--yes']), 0, f.output.join('\n'));
  const notes = f.output.filter(line => /could not fully inspect/i.test(line));
  assert.deepEqual(notes, ['Could not fully inspect 2 Windows processes.']);
  assert.doesNotMatch(f.output.join('\n'), /Running process PID 123[1-3]/);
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
      {...external, pid: 1231, commandLine: `"${process.execPath}" "${launch}"`},
      {...external, pid: 1232, commandLine: `"${process.execPath}" "${runner}"`, cwd: null},
      {...external, pid: 1233, commandLine: null, executable: join(alias, 'program.exe'), cwd: null},
      {...external, pid: 1234, commandLine: null, executable: null, cwd: alias},
      {...external, pid: 1235, commandLine: `program.exe --input="${join(alias, 'src', 'cli.ts')}"`, executable: null, cwd: null},
      {...external, pid: 1236, commandLine: null},
      {...external, pid: 1237, commandLine: 'program.exe', cwd: f.root + '-sibling'},
    ];
  };
  assert.equal(await f.run(['setup', '--yes', '--use-existing']), 1);
  assert.equal(enumerations, 1);
  for (const pid of [1231, 1232, 1233, 1234, 1235]) assert.match(f.output.join('\n'), new RegExp(`PID ${pid}`));
  assert.doesNotMatch(f.output.join('\n'), /PID 123[67]/);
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
    f.system.run = (command, args, cwd, env) => command === 'where.exe'
      ? {ok: true, text: join(prefix, 'crucible.cmd')} : run(command, args, cwd, env);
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
  const foreign = join(f.base, 'foreign', 'crucible.cmd');
  const run = f.system.run!;
  f.system.run = (name, args, cwd, env) => name === 'where.exe' ? {ok: true, text: foreign} : run(name, args, cwd, env);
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

test('uninstall preserves a foreign shim even when the npm package link is ours', async t => {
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

test('a generated PostgreSQL credential has an explicit, owner-only Windows ACL', async t => {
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
  const npm = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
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
  const npm = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const consumer = join(f.base, 'consumer');
  mkdirSync(consumer);
  // npm-package-arg expects two slashes before a Windows drive in a git+file specifier.
  const gitSource = pathToFileURL(f.root).href.replace(/^file:\/\/\/(?=[a-z]:)/i, 'file://');
  const result = spawnSync(process.execPath, [npm, 'install', '--offline', '--no-audit', '--no-fund',
    `git+${gitSource}#${tag}`], {cwd: consumer, encoding: 'utf8', windowsHide: true,
    env: {...process.env, npm_config_cache: join(f.base, 'npm-cache'), _PACOTE_NO_PREPARE_: ''}});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const dist = join(consumer, 'node_modules', name, 'dist');
  assert.equal(JSON.parse(readFileSync(join(dist, 'release.json'), 'utf8')).release, head);
  assert.equal(readFileSync(join(dist, 'entry.mjs'), 'utf8'), 'export default "built";');
});

test('installation docs pin downloaded code and use explicit lifecycle commands for separate installs', () => {
  const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  for (const file of ['README.md','docs/INSTALL.md']) {
    assert.match(read(file), /npx "github:VAR00000\/crucible#v\d+\.\d+\.\d+" setup/);
  }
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
