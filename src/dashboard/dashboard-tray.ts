import {commandOutput} from '../checks/command-failure.ts';
import {createHash, randomUUID} from 'node:crypto';
import {existsSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {checkCredentialPath, dashboardCredentials, dashboardRecordFile} from '../platform/dashboard-auth.ts';
import {pathKey} from '../platform/installation-profile.ts';
import type {TaskHost} from './dashboard-task.ts';

/**
 * The optional icon next to the Windows clock (scripts/windows-tray.cs). A sign-in task of the current user runs it: it starts in the
 * desktop session, outside the terminal or chat that turned it on, needs no administrator and opens no console window. The program
 * lives in the state's private dashboard folder, outside the checkout, so a running icon never holds a file an update replaces.
 */
const script = String.raw`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\Modules"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
  $request = ConvertFrom-Json $env:CRUCIBLE_TRAY
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $name = 'Crucible Tray-' + $sid + '-' + $request.key
  $service = New-Object -ComObject 'Schedule.Service'
  $service.Connect()
  $folder = $service.GetFolder('\')
  $existing = $folder.GetTasks(1) | Where-Object { $_.Name -ceq $name }
  if ($existing) { $existing.Stop(0) }
  if ($request.staged) {
    $definition = $service.NewTask(0)
    $definition.RegistrationInfo.Description = 'Crucible dashboard icon next to the clock'
    $definition.Principal.UserId = $sid
    $definition.Principal.LogonType = 3
    $definition.Principal.RunLevel = 0
    $settings = $definition.Settings
    $settings.MultipleInstances = 2
    $settings.DisallowStartIfOnBatteries = $false
    $settings.StopIfGoingOnBatteries = $false
    $settings.ExecutionTimeLimit = 'PT0S'
    $definition.Triggers.Create(9).UserId = $sid
    $action = $definition.Actions.Create(0)
    $action.Path = $request.executable
    $action.Arguments = $request.arguments
    # A task registered from an elevated terminal is otherwise read-only to the same account's normal terminal.
    $access = 'D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;' + $sid + ')'
    [void]$folder.RegisterTaskDefinition($name, $definition, 6, $sid, $null, 3, $access)
  } elseif ($existing) { $folder.DeleteTask($name, 0) }
  # A running program cannot be replaced or deleted, so this also waits for a stopped icon to end.
  $deadline = [DateTime]::UtcNow.AddSeconds(8)
  while ($true) {
    try {
      if ($request.staged) { [IO.File]::Copy($request.staged, $request.executable, $true) }
      else { [IO.File]::Delete($request.executable) }
      break
    } catch {
      if ([DateTime]::UtcNow -gt $deadline) { throw }
      Start-Sleep -Milliseconds 200
    }
  }
  $running = $false
  if ($request.staged) {
    # Without a desktop session it cannot start now; the task starts it at the next sign-in.
    try {
      [void]$folder.GetTask($name).Run($null)
      for ($try = 0; $try -lt 15 -and !$running; $try++) {
        Start-Sleep -Milliseconds 200
        $running = $folder.GetTask($name).State -eq 4
      }
    } catch { }
  }
  @{running=$running} | ConvertTo-Json -Compress
} catch {
  [Console]::WriteLine($_.Exception.Message)
  exit 1
}
`;
const command = Buffer.from(script, 'utf16le').toString('base64');

const trayExecutable = (host: Pick<TaskHost, 'env'>, state: string) => join(dashboardCredentials(state, host.env.LOCALAPPDATA), 'crucible-tray.exe');
export const trayInstalled = (host: Pick<TaskHost, 'env'>, state: string) => existsSync(trayExecutable(host, state));
// Double trailing backslashes, which would otherwise escape the closing quote.
const quoted = (path: string) => `"${path.replace(/\\+$/, slashes => slashes + slashes)}"`;

function schedule(host: TaskHost, state: string, request: {staged?: string; arguments?: string}): {running: boolean} {
  const powershell = join(host.env.SystemRoot ?? 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = host.run(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', command], undefined, {CRUCIBLE_TRAY: JSON.stringify({
    ...request, key: createHash('sha256').update(pathKey(state)).digest('hex').slice(0, 32), executable: trayExecutable(host, state)})});
  if (!result.ok) throw Error(`Windows could not change the tray icon. ${result.text || commandOutput(result, host.env) || 'Check Task Scheduler access for this Windows account.'}`);
  return JSON.parse(result.text) as {running: boolean};
}

/** Builds the icon from the checkout at `root` and starts it now and at every sign-in; run again, it replaces the running one. */
export function turnTrayOn(host: TaskHost, state: string, root: string): {running: boolean} {
  const directory = dashboardCredentials(state, host.env.LOCALAPPDATA);
  checkCredentialPath(directory, true);
  const staged = join(directory, `crucible-tray-${randomUUID()}.exe`);
  try {
    const compiler = join(host.env.SystemRoot ?? 'C:/Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    const built = host.run(compiler, ['/nologo', '/target:winexe', '/optimize+',
      '/reference:System.Windows.Forms.dll,System.Drawing.dll,System.Web.Extensions.dll', `/out:${staged}`, join(root, 'scripts', 'windows-tray.cs')]);
    if (!built.ok) throw Error(`The tray icon could not be built. ${commandOutput(built, host.env)}`.trim());
    return schedule(host, state, {staged,
      arguments: [process.execPath, join(root, 'scripts', 'crucible.mjs'), state, dashboardRecordFile(directory)].map(quoted).join(' ')});
  } finally { rmSync(staged, {force: true, maxRetries: 10}); }
}

export function turnTrayOff(host: TaskHost, state: string): void {
  if (existsSync(dashboardCredentials(state, host.env.LOCALAPPDATA))) schedule(host, state, {});
}
