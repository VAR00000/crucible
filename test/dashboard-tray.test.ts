import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import type {TaskHost} from '../src/dashboard/dashboard-task.ts';
import {trayInstalled, turnTrayOff, turnTrayOn} from '../src/dashboard/dashboard-tray.ts';
import {createInstallerSystem} from '../src/install/installer-system.ts';
import {checkCredentialPath, dashboardCredentials, dashboardRecordFile} from '../src/platform/dashboard-auth.ts';

const root = join(import.meta.dirname, '..');
const temporary = (t: TestContext) => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'crucible-tray-')));
  t.after(() => rmSync(base, {recursive: true, force: true, maxRetries: 10}));
  return base;
};

test('the tray icon is built into the private dashboard folder, started from its task, and removed again', t => {
  const base = temporary(t), state = join(base, 'state with space'), directory = dashboardCredentials(state, base);
  const requests: {key: string; executable: string; staged?: string; arguments?: string}[] = [];
  let compiles = true;
  const host: TaskHost = {env: {LOCALAPPDATA: base, SystemRoot: process.env.SystemRoot}, run(command, args, _cwd, env) {
    if (command.endsWith('csc.exe')) {
      if (!compiles) return {ok: false, text: 'windows-tray.cs(1,1): error CS1002'};
      assert.equal(args.at(-1), join(root, 'scripts', 'windows-tray.cs'));
      assert.ok(args.includes('/target:winexe'), 'a console program would open a window at sign-in');
      writeFileSync(args.find(arg => arg.startsWith('/out:'))!.slice(5), 'program');
      return {ok: true, text: ''};
    }
    assert.match(command, /powershell\.exe$/);
    const request = JSON.parse(env!.CRUCIBLE_TRAY!);
    requests.push(request);
    if (request.staged) copyFileSync(request.staged, request.executable);
    else rmSync(request.executable, {force: true});
    return {ok: true, text: JSON.stringify({running: !!request.staged})};
  }};

  turnTrayOff(host, state);
  assert.equal(requests.length, 0, 'a state that never had a dashboard has no icon to remove');
  compiles = false;
  assert.throws(() => turnTrayOn(host, state, root), /The tray icon could not be built\. .*CS1002/);
  assert.equal(trayInstalled(host, state), false);
  assert.equal(requests.length, 0, 'a failed build leaves an earlier icon alone');

  compiles = true;
  assert.deepEqual(turnTrayOn(host, state, root), {running: true});
  assert.equal(trayInstalled(host, state), true);
  assert.deepEqual(readdirSync(directory), ['crucible-tray.exe'], 'the build leaves nothing else behind');
  assert.match(requests[0]!.key, /^[a-f\d]{32}$/);
  assert.equal(requests[0]!.arguments, [process.execPath, join(root, 'scripts', 'crucible.mjs'), state, dashboardRecordFile(directory)]
    .map(path => `"${path}"`).join(' '));

  turnTrayOff(host, state);
  assert.equal(trayInstalled(host, state), false);
  assert.equal(requests[1]!.key, requests[0]!.key);
  assert.equal(requests[1]!.staged, undefined);
});

test('opening the dashboard during an update says so instead of starting it from a half-replaced checkout', t => {
  const base = temporary(t), state = join(base, 'state');
  // The CLI finds an update by the marker in its own checkout, so it runs here from a linked copy.
  for (const folder of ['src', 'node_modules']) symlinkSync(join(root, folder), join(base, folder), 'junction');
  copyFileSync(join(root, 'package.json'), join(base, 'package.json'));
  mkdirSync(join(base, '.factory', 'activate.lock'), {recursive: true});
  mkdirSync(state);
  writeFileSync(join(state, 'factory.sqlite'), '');
  const opened = spawnSync(process.execPath, ['--no-warnings', '--preserve-symlinks', '--preserve-symlinks-main', join(base, 'src', 'cli.ts'),
    'dashboard', '--no-open', '--state', state], {encoding: 'utf8', windowsHide: true, env: {...process.env, LOCALAPPDATA: base}});
  assert.equal(opened.status, 1, opened.stdout);
  assert.match(opened.stderr, /Crucible is being updated\. The dashboard starts again when the update is done\.\s*$/);
});

// Clicks the icon as Windows does: it posts the mouse message to the window behind the icon.
const click = String.raw`
$env:PSModulePath = "$PSHOME\Modules"
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Click {
  delegate bool Each(IntPtr window, IntPtr unused);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr unused);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr icon, IntPtr mouse);
  public static void Send(int process) {
    EnumWindows((window, unused) => {
      uint owner;
      GetWindowThreadProcessId(window, out owner);
      if (owner == process) PostMessage(window, 0x800, IntPtr.Zero, (IntPtr)0x202);
      return true;
    }, IntPtr.Zero);
  }
}
'@
Get-Process crucible-tray | Where-Object { $_.Path -eq $env:TRAY } | ForEach-Object { [Click]::Send($_.Id) }
`;

test('Windows runs the real icon: it asks the dashboard for its health, opens it on a click, is replaced while running, and goes away',
  {timeout: 120_000, skip: process.platform !== 'win32' && 'Task Scheduler, the .NET Framework compiler and the taskbar'}, async t => {
  // Registered first, so the icon and the stand-in end before their folder is removed.
  t.after(() => { server.closeAllConnections(); server.close(); turnTrayOff(host, state); });
  const base = temporary(t), state = join(base, 'state with space'), directory = dashboardCredentials(state, base);
  const host: TaskHost = {env: {...process.env, LOCALAPPDATA: base}, run: createInstallerSystem({}).run};
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const tasks = () => spawnSync(join(process.env.SystemRoot!, 'System32', 'schtasks.exe'), ['/query', '/fo', 'csv', '/nh'],
    {encoding: 'utf8', windowsHide: true}).stdout.split(/\r?\n/).filter(line => line.includes('Crucible Tray-')).length;
  const before = tasks();
  const server = createServer((request, response) => {
    server.emit(request.url!);
    response.setHeader('content-type', 'application/json');
    response.setHeader('connection', 'close');
    response.end(JSON.stringify({instance: 'fixture'}));
  });
  const asked = (path: string) => once(server, path, {signal: AbortSignal.timeout(30_000)});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const {port} = server.address() as AddressInfo;
  checkCredentialPath(directory, true);
  writeFileSync(dashboardRecordFile(directory), JSON.stringify({port, instance: 'fixture'}));
  // A stand-in for the installed Crucible: `dashboard` leaves a detached process running, as a started dashboard does.
  const installed = join(base, 'installed crucible');
  mkdirSync(join(installed, 'scripts'), {recursive: true});
  copyFileSync(join(root, 'scripts', 'windows-tray.cs'), join(installed, 'scripts', 'windows-tray.cs'));
  writeFileSync(join(installed, 'scripts', 'crucible.mjs'), `import {spawn} from 'node:child_process';
    if (JSON.stringify(process.argv.slice(2)) !== ${JSON.stringify(JSON.stringify(['dashboard', '--state', state]))}) process.exit(1);
    spawn(process.execPath, ['-e', "setInterval(() => fetch('http://127.0.0.1:${port}/opened').catch(() => process.exit()), 200)"],
      {detached: true, stdio: 'ignore', windowsHide: true}).unref();`);

  for (const round of ['the first icon', 'its replacement']) {
    const health = asked('/api/health');
    assert.deepEqual(turnTrayOn(host, state, installed), {running: true}, round);
    await health;
    assert.equal(tasks(), before + 1, round);
  }
  const opened = asked('/opened');
  const clicked = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(click, 'utf16le').toString('base64')],
    {encoding: 'utf8', windowsHide: true, env: {...process.env, TRAY: join(directory, 'crucible-tray.exe')}});
  assert.equal(clicked.status, 0, clicked.stderr);
  await opened;
  turnTrayOff(host, state);
  assert.equal(existsSync(join(directory, 'crucible-tray.exe')), false, 'Windows deletes a program only once it has ended');
  assert.equal(tasks(), before);
  await asked('/opened');
});
