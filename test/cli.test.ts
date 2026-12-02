import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {Server, Socket} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sqlite from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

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
  'project archive': ['project'],
  'project unarchive': ['project'],
  open: ['goal'],
  config: ['project.json'],
  cleanup: ['project.json'],
  release: ['project.json'],
  'promote-lesson': ['project.json', '1'],
  run: ['--intake', 'goal'],
  pause: ['--intake', 'goal', '1', 'request', 'outcome'],
  resume: ['--intake', 'goal', '1', 'request', 'outcome'],
  cancel: ['--intake', 'goal', 'outcome'],
  amend: ['--intake', 'goal', '1', 'request', 'message.txt', 'outcome'],
  recheck: ['--intake', 'goal', 'outcome'],
  watch: ['job'],
  'watch register': ['--name', 'fixture'],
  'watch unregister': ['--name', 'fixture'],
  'watch wait': ['--name', 'fixture'],
  'watch ack': ['--name', 'fixture', 'event'],
  update: ['v1.2.1'],
};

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
    CRUCIBLE_INSTALL_CONFIG: join(root, 'config.json'), HERDR_TEMPORAL_ADDRESS: '127.0.0.1:1'};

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
  const commands = [...new Set(usage.split('\n').filter(line => line.startsWith('crucible '))
    .flatMap(line => [...line.matchAll(/\bcrucible ([\w-]+)(?: ([a-z][a-z|-]*)(?= |$))?/g)])
    .flatMap(([, command, action]) => action ? action.split('|').map(word => command + ' ' + word) : [command!])
    .filter(command => !['--help', 'help', '-h'].includes(command)))];
  assert.ok(commands.includes('dashboard') && commands.includes('watch ack') && commands.includes('--version'));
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
    await run(['run'], 'error', 'Usage: crucible run');
    await run(['status', 'outcome'], 'error', 'Usage: crucible status');
    await run(['watch', 'register', '--name'], 'error', 'Usage: crucible watch register');
    await run(['watch', 'register', '--name', 'fixture', '--', '--help'], 'error', 'Usage: crucible watch register');
    await run(['intake', 'project.json'], 'error', 'Usage: crucible intake');
    await run(['--state'], 'error', rootUsage);
    await run(['--unknown-option'], 'error', rootUsage);
    await run(['unknown-command'], 'error', rootUsage);
    await run(['watch register', '--name', 'fixture'], 'error', rootUsage);
  });
  assert.deepEqual(fs.readdirSync(root), []);
});
