import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {checkoutProcesses, inspectLinuxProcesses, installationProcesses} from '../src/install/installation-processes.ts';
import {processIdentity} from '../src/platform/process-identity.ts';

const skip = process.platform !== 'linux' && 'Reads /proc';

async function running(file: string, args: string[], cwd: string) {
  const child = spawn(process.execPath, [file, ...args], {cwd, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true});
  await once(child.stdout!, 'data');
  return child;
}

test('the Linux inventory finds an installation’s worker and dashboard by their exact arguments', {skip}, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'crucible "quoted" install ')));
  const state = join(root, 'my state');
  const children: ReturnType<typeof spawn>[] = [];
  t.after(async () => {
    for (const child of children) { child.kill('SIGKILL'); await once(child, 'exit'); }
    rmSync(root, {recursive: true, force: true});
  });
  const wait = 'process.stdout.write("up"); setInterval(() => {}, 1000);';
  mkdirSync(join(root, 'src', 'temporal'), {recursive: true});
  mkdirSync(state);
  writeFileSync(join(root, 'src', 'temporal', 'run-worker.mjs'), wait);
  writeFileSync(join(root, 'src', 'dashboard.ts'), wait);
  const worker = await running(join(root, 'src', 'temporal', 'run-worker.mjs'), [state, 'intake-1', ''], tmpdir());
  const dashboard = await running(join(root, 'src', 'dashboard.ts'), ['--state', state], tmpdir());
  children.push(worker, dashboard);

  const found = installationProcesses(root, inspectLinuxProcesses(), {defaultState: join(root, 'other')});
  assert.deepEqual(found.map(({kind, state: owned, pid, identity}) => ({kind, state: owned, pid, identity})).sort((a, b) => a.kind < b.kind ? -1 : 1), [
    {kind: 'dashboard', state, pid: dashboard.pid!, identity: processIdentity(dashboard.pid!)!},
    {kind: 'worker', state, pid: worker.pid!, identity: processIdentity(worker.pid!)!},
  ]);
  assert.deepEqual(found.find(item => item.kind === 'worker')!.workerArgs, [state, 'intake-1', '']);

  const users = checkoutProcesses(root, inspectLinuxProcesses(undefined, true)).users.map(row => row.pid);
  assert.ok(users.includes(worker.pid!) && users.includes(dashboard.pid!));
});

test('the Linux inventory sees any program working inside a checkout and reports none of its kernel threads', {skip}, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'crucible-checkout-')));
  const child = spawn('sleep', ['60'], {cwd: root, stdio: 'ignore', windowsHide: true});
  t.after(async () => { child.kill('SIGKILL'); await once(child, 'exit'); rmSync(root, {recursive: true, force: true}); });
  await once(child, 'spawn');
  const rows = inspectLinuxProcesses(undefined, true);
  assert.deepEqual(checkoutProcesses(root, rows).users.map(row => row.pid), [child.pid]);
  const shell = {pid: 1, created: '1', commandLine: 'sh', argv: ['sh', '-c', `cd ${root}/src && make`], executable: '/usr/bin/dash', cwd: '/'};
  assert.equal(checkoutProcesses(root, [shell]).users.length, 1, 'a shell command that names the checkout uses it');
  assert.equal(checkoutProcesses(root, [{...shell, argv: ['sh', '-c', `cd ${root}-other && make`]}]).users.length, 0);
  assert.ok(rows.every(row => row.commandLine));
  assert.equal(inspectLinuxProcesses().some(row => row.pid === child.pid), false, 'the installation inventory lists only Node processes');
  assert.throws(() => inspectLinuxProcesses(0), /Invalid PID/);
});
