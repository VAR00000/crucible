import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {Server, Socket} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sqlite from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {dashboardCredentials, dashboardRecordFile, ownerKey} from '../src/dashboard-auth.ts';
import {factoryRoot, recordDashboard} from '../src/dashboard-launch.ts';
import {processIdentity} from '../src/process-identity.ts';

const cli = new URL('../src/cli.ts', import.meta.url);
// The fullest valid positional form for each command that takes operands.
const operands: Record<string, string[]> = {
  chat: ['project.json', 'goal'],
  init: ['project'],
  intake: ['project.json', 'request.txt', 'goal'],
  send: ['goal', 'session', 'request', 'message.txt'],
  conversation: ['goal'],
  delegate: ['goal', '1'],
  submit: ['project.json', 'brief.json'],
  status: ['--intake', 'goal', 'outcome'],
  discard: ['goal'],
  dismiss: ['goal'],
  land: ['goal','base..tip'],
  'project archive': ['project'],
  'project unarchive': ['project'],
  open: ['goal'],
  config: ['project.json'],
  'contract check': ['project.json'],
  'setup status': ['project.json'],
  cleanup: ['project.json'],
  release: ['project.json'],
  'promote-lesson': ['project.json', '1'],
  run: ['--intake', 'goal'],
  pause: ['--intake', 'goal', '1', 'request', 'outcome'],
  resume: ['--intake', 'goal', '1', 'request', 'outcome'],
  cancel: ['--intake', 'goal', 'outcome'],
  amend: ['--intake', 'goal', '1', 'request', 'message.txt', 'outcome'],
  recheck: ['--intake', 'goal', 'outcome'],
  'notify escalate': ['event-1'],
  watch: ['job'],
  'watch register': ['--name', 'fixture'],
  'watch unregister': ['--name', 'fixture'],
  'watch wait': ['--name', 'fixture'],
  'watch ack': ['--name', 'fixture', 'event'],
  'lease release': ['00000000-0000-4000-8000-000000000001'],
  'superagent install': ['fixture','--tool','codex','--daily-check'],
  'superagent refresh-skill': ['--tool','codex'],
  'superagent connect': ['--session','owner-chat','--as','fixture'],
  'superagent remove': ['fixture'],
  'superagent permissions': ['fixture'],
  'superagent heartbeat': ['--as','fixture'],
  'superagent claim': ['event','--as','fixture'],
  'superagent release': ['event'],
  'superagent complete': ['event','--as','fixture','--reason','checked'],
  'superagent brief': ['event'],
  'superagent note': ['note','--as','fixture'],
  'superagent answer': ['event','decision.json'],
  'superagent recheck': ['event','--reason','checked'],
  'superagent limits': ['fixture','--runs-per-day','4'],
  'superagent reset-session': ['fixture'],
  'remote-run started': ['request','--session','cloud-session','--as','fixture'],
  'remote-run finished': ['request','--as','fixture'],
  'remote-run failed': ['request','--reason','checked','--as','fixture'],
  'remote-run cancel-request': ['request'],
  'schedule add': ['fixture','--name','watcher','--cron','0 9 * * *'],
  'schedule remove': ['fixture'],
  update: ['v1.2.1'],
};

test('a non-wake Windows job permits owner commands when the native helper is unavailable', t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'hf-cli-job-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const source = fileURLToPath(new URL('../', import.meta.url));
  fs.cpSync(join(source, 'src'), join(root, 'src'), {recursive:true});
  fs.copyFileSync(join(source, 'package.json'), join(root, 'package.json'));
  fs.symlinkSync(join(source, 'node_modules'), join(root, 'node_modules'), 'junction');
  const helper = new URL('../src/windows-job.ts', import.meta.url).href;
  const inJob = `
    import assert from 'node:assert/strict';
    import {spawnSync} from 'node:child_process';
    import {randomUUID} from 'node:crypto';
    import {attachWorkerJob, inSuperagentWake, readProcessIdentity, workerJobMembership} from ${JSON.stringify(helper)};
    const id = randomUUID(), identity = readProcessIdentity(process.pid);
    attachWorkerJob(id, process.pid, identity);
    assert.equal(workerJobMembership(id, process.pid, identity), 'owned');
    assert.equal(inSuperagentWake(process.pid), false);
    const run = markers => spawnSync(process.execPath,
      ['--no-warnings', ${JSON.stringify(join(root, 'src', 'cli.ts'))}, 'version', '--json'],
      {env:{...process.env, ...markers}, encoding:'utf8', windowsHide:true, timeout:30000});
    const owner = run();
    assert.ifError(owner.error);
    assert.equal(owner.status, 0, owner.stderr);
    assert.match(JSON.parse(owner.stdout).version, /^\\d+\\.\\d+\\.\\d+/);
    assert.match(owner.stderr, /Windows job helper.*missing.*npm run build/i);
    const wake = run({CRUCIBLE_SUPERAGENT_RUN:''});
    assert.ifError(wake.error);
    assert.equal(wake.status, 1);
    assert.match(wake.stderr, /Use --as.*ask the owner/i);
  `;
  const child = childProcess.spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', inJob], {
    cwd:root, env:{...process.env, LOCALAPPDATA:root}, encoding:'utf8', windowsHide:true, timeout:60_000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
});

test('lease commands refuse by default with a one-line opt-in message', () => {
  const env = {...process.env};
  delete env.CRUCIBLE_MACHINE_LEASES;
  for (const args of [['list', '--json'], ['acquire', '--kind', 'build'], ['release', operands['lease release']![0]!],
    ['run', '--kind', 'build', '--', process.execPath, '--version']]) {
    const result = childProcess.spawnSync(process.execPath, ['--no-warnings', fileURLToPath(cli), 'lease', ...args],
      {env, encoding:'utf8', windowsHide:true, timeout:10_000});
    assert.ifError(result.error);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^[^\r\n]*CRUCIBLE_MACHINE_LEASES=1[^\r\n]*\r?\n$/);
  }
});

test('dashboard --ensure --json rejects listeners without a matching process record', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'crucible-dashboard-ensure-'));
  const state = join(root, 'state');
  let pid = process.pid;
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const before = fs.readdirSync(root);
  const server = createServer((request, response) => {
    assert.equal(request.url, '/api/health');
    response.end(JSON.stringify({root: factoryRoot, state, pid, instance: 'fixture'}));
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const {port} = server.address() as {port: number};
  const check = async () => {
    const child = childProcess.spawn(process.execPath, [fileURLToPath(cli), 'dashboard', '--ensure', '--json', '--state', state], {
      cwd: root, env: {...process.env, LOCALAPPDATA: root, CRUCIBLE_DASHBOARD_PORT: String(port), CRUCIBLE_DASHBOARD_STATE: state,
        HERDR_FACTORY_DASHBOARD: 'off', HERDR_TEMPORAL_ADDRESS: '127.0.0.1:1'}, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => {stdout += String(data);});
    child.stderr.on('data', data => {stderr += String(data);});
    assert.equal((await once(child, 'close'))[0], 0, stderr);
    assert.equal(stderr, '');
    return JSON.parse(stdout);
  };
  assert.equal((await check()).status, 'waiting', 'an unrecorded listener is untrusted');
  assert.deepEqual(fs.readdirSync(root), before);
  fs.mkdirSync(state);
  const credentials = dashboardCredentials(state, root);
  ownerKey(credentials);
  recordDashboard(credentials, port, 'fixture-code', 'fixture', state);
  assert.deepEqual(await check(), {status: 'running', state, url: `http://127.0.0.1:${port}/`});
  const file = dashboardRecordFile(credentials), record = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({...record, processIdentity: '0'}));
  assert.equal((await check()).status, 'waiting', 'a reused PID is untrusted');
  pid = process.ppid;
  const identity = processIdentity(pid);
  assert.ok(identity);
  fs.writeFileSync(file, JSON.stringify({...record, pid, processIdentity: identity}));
  assert.equal((await check()).status, 'waiting', 'the recorded process must own the socket');
});

test('CLI preflights help and malformed arguments for every command in its usage', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'crucible-cli-'));
  const state = join(root, 'state');
  const current = {argv: process.argv, env: process.env, exitCode: process.exitCode, cwd: process.cwd()};
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    process.argv = current.argv;
    process.env = current.env;
    process.exitCode = current.exitCode;
    process.chdir(current.cwd);
    fs.rmSync(root, {recursive: true, force: true});
  });
  process.chdir(root);
  process.env = {...current.env, LOCALAPPDATA: root, CRUCIBLE_STATE: state, CRUCIBLE_INSTALL_STATE: state,
    CRUCIBLE_INSTALL_ROOT: join(root, 'checkout'), CRUCIBLE_INSTALL_PREFIX: join(root, 'bin'),
    CRUCIBLE_INSTALL_CONFIG: join(root, 'config.json'), HERDR_TEMPORAL_ADDRESS: '127.0.0.1:1', CRUCIBLE_MACHINE_LEASES: '1'};

  const exited = new Error('CLI exited');
  let stdout = '', stderr = '', code: number | undefined, invocation = 0;
  const effects: string[] = [];
  const record = (effect: string) => () => {
    effects.push(effect);
    throw Error('Unexpected CLI effect: ' + effect);
  };
  t.mock.method(process, 'exit', (value = 0) => { code = value; throw exited; });
  t.mock.method(console, 'log', (...args: unknown[]) => { stdout += args.join(' ') + '\n'; });
  for (const method of ['error', 'warn'] as const)
    t.mock.method(console, method, (...args: unknown[]) => { stderr += args.join(' ') + '\n'; });
  for (const method of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const)
    t.mock.method(childProcess, method, record('start process: ' + method));
  for (const method of ['mkdirSync', 'appendFileSync', 'renameSync', 'rmSync', 'unlinkSync', 'createWriteStream'] as const)
    t.mock.method(fs, method, record('write filesystem: ' + method));
  t.mock.method(fs, 'writeFileSync', (file: unknown, data: unknown) => {
    if (file === 1) stdout += String(data);
    else if (file === 2) stderr += String(data);
    else record('write filesystem: writeFileSync')();
  });
  t.mock.method(sqlite, 'DatabaseSync', record('open SQLite store'));
  t.mock.method(Server.prototype, 'listen', record('start network listener'));
  t.mock.method(Socket.prototype, 'connect', record('connect to network'));
  t.mock.method(globalThis, 'fetch', record('fetch over network'));
  syncBuiltinESMExports();

  const run = async (args: string[], expected: 'help' | 'error', usage: string) => {
    process.argv = [process.execPath, fileURLToPath(cli), ...args];
    process.exitCode = code = undefined;
    stdout = stderr = '';
    effects.length = 0;
    let failure: unknown;
    try { await import(cli.href + '?invocation=' + ++invocation); }
    catch (error) { if (error !== exited) failure = error; }
    const label = args.join(' ');
    assert.deepEqual([...effects], [], label);
    if (failure) throw failure;
    assert.doesNotMatch(stdout + stderr, /bootstrap=|https?:\/\/hf-[\da-f]+\.localhost/i, label);
    if (expected === 'help') {
      assert.equal(code ?? process.exitCode ?? 0, 0, label);
      assert.equal(stderr, '', label);
      assert.ok(stdout.includes(usage), stdout || label);
    } else {
      assert.notEqual(code ?? process.exitCode ?? 0, 0, label);
      assert.equal(stdout, '', label);
      assert.ok(stderr.includes(usage), stderr || label);
    }
    return stdout;
  };

  const rootUsage = 'Usage: crucible [command]';
  const usage = await run(['--help'], 'help', rootUsage);
  for (const command of ['install','refresh-skill','connect','list','remove','permissions','log','brief','note','heartbeat','claim'])
    assert.match(usage, new RegExp(`^crucible superagent ${command}\\b`, 'm'));
  const commands = [...new Set(usage.split('\n').filter(line => line.startsWith('crucible '))
    .flatMap(line => [...line.matchAll(/\bcrucible ([\w-]+)(?: ([a-z][a-z|-]*)(?= |$))?/g)])
    .flatMap(([, command, action]) => action ? action.split('|').map(word => command + ' ' + word) : [command!])
    .filter(command => !['--help', 'help', '-h'].includes(command)))];
  assert.ok(commands.includes('dashboard') && commands.includes('watch ack') && commands.includes('--version'));
  assert.ok(commands.includes('contract check') && commands.includes('setup status'));
  for (const action of ['started','finished','failed','cancel-request']) assert.ok(commands.includes('remote-run '+action));
  t.diagnostic('Command forms covered: ' + commands.length);
  for (const name of commands) await t.test(name, async () => {
    const command = name.split(' '), args = [...command, ...(operands[name] ?? [])];
    const usage = 'Usage: crucible ' + name;
    await run([...args, '--help', '--', '--other'], 'help', usage);
    await run(['-h', ...command, '--unknown-option'], 'help', usage);
    await run([...args, '--unknown-option'], 'error', usage);
    const valueFlag = ['setup', 'doctor', 'update', 'uninstall'].includes(name) ? '--install' : '--state';
    await run([...args, valueFlag], 'error', usage);
    await run([...args, 'unexpected-operand'], 'error', usage);
    if (name === 'watch' || name.startsWith('watch ')) await run([...args, '--'], 'error', usage);
    if (name === 'watch register') await run([...args, '--command', process.execPath, '--'], 'error', usage);
    if (['watch list', 'watch unregister', 'watch wait'].includes(name))
      await run([...args, '--', 'unexpected-operand'], 'error', usage);
  });
  await t.test('option boundaries and missing arguments', async () => {
    await run(['--state', '--help', 'dashboard'], 'help', 'Usage: crucible dashboard');
    await run(['dashboard', '--no-open', '-h'], 'help', 'Usage: crucible dashboard');
    await run(['watch', '-h', 'register', '--'], 'help', 'Usage: crucible watch register');
    await run(['dashboard', '--', '--help'], 'error', 'Usage: crucible dashboard');
    await run(['--', '--help'], 'error', rootUsage);
    await run(['config', '--state', '-x'], 'error', 'Usage: crucible config');
    await run(['config', '--state', '--'], 'error', 'Usage: crucible config');
    await run(['dashboard', '--origin', '--no-open'], 'error', 'Usage: crucible dashboard');
    await run(['dashboard', '--no-open', '--revoke'], 'error', 'Usage: crucible dashboard');
    await run(['dashboard', '--ensure', '--origin', 'https://dashboard.example.invalid'], 'error', 'Usage: crucible dashboard');
    await run(['dashboard', '--json'], 'error', 'Usage: crucible dashboard');
    await run(['run'], 'error', 'Usage: crucible run');
    await run(['status', 'outcome'], 'error', 'Usage: crucible status');
    await run(['watch', 'register', '--name'], 'error', 'Usage: crucible watch register');
    await run(['watch', 'register', '--name', 'fixture', '--', '--help'], 'error', 'Usage: crucible watch register');
    await run(['lease', 'release', 'invalid'], 'error', 'Usage: crucible lease release');
    await run(['lease', 'acquire', '--kind', 'invalid'], 'error', 'Usage: crucible lease acquire');
    await run(['lease', 'run', '--kind', 'build', '--max-wait', 'forever', '--', 'fixture'], 'error', 'Usage: crucible lease run');
    await run(['intake', 'project.json'], 'error', 'Usage: crucible intake');
    await run(['--state'], 'error', rootUsage);
    await run(['--unknown-option'], 'error', rootUsage);
    await run(['unknown-command'], 'error', rootUsage);
    await run(['watch register', '--name', 'fixture'], 'error', rootUsage);
  });
  assert.deepEqual(fs.readdirSync(root), []);
});
