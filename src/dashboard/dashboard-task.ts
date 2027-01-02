import {commandFailure, commandOutput} from '../checks/command-failure.ts';
import {createHash} from 'node:crypto';
import {isAbsolute, join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {installationStateTask, pathKey, recordInstallationStateTask, registerInstallationState, samePath, type Installation} from '../platform/installation-profile.ts';
import {windowsPathAccess} from '../superagent/watch-security.ts';
import {dashboardUnit, unitAction} from './dashboard-unit.ts';

import type {DashboardTask,TaskAction} from '../contracts/record-types.ts';
export type {DashboardTask} from '../contracts/record-types.ts';
export type DashboardTaskResult =
  | {status: 'missing' | 'mismatch' | 'unrecorded'; name: string; changed: boolean}
  /** `settingsNote` (Linux): how the recorded settings differ from this shell's. */
  | {status: 'correct'; name: string; changed: boolean; task: DashboardTask; settingsNote?: string};

const checkPaths = Buffer.from(`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\\Modules"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
${windowsPathAccess}
$directoryMask = $writeMask -bor $replaceMask
function Assert-PrivatePath($path, $directory, $optional, $mask = $writeMask) {
  try {
    $raw = Read-PathAcl $path $directory $optional -AllowPlaceholders
    if ($null -ne $raw) { Assert-Acl $raw $mask }
  } catch { throw "Could not verify access to '$path'. $($_.Exception.Message)" }
}
function Assert-PrivateParents($path) {
  for ($parent = [IO.Directory]::GetParent($path); $null -ne $parent; $parent = $parent.Parent) {
    Assert-PrivatePath $parent.FullName $true $false $replaceMask
  }
}
function Assert-PrivateTree([string]$path) {
  try { $items = Get-ChildItem -LiteralPath $path -Force }
  catch { throw "Could not list '$path'. $($_.Exception.Message)" }
  foreach ($item in $items) {
    if ($item.PSIsContainer) {
      Assert-PrivatePath $item.FullName $true $false $directoryMask
      Assert-PrivateTree $item.FullName
    } else {
      Assert-PrivatePath $item.FullName $false $false
    }
  }
}
try {
  $paths = ConvertFrom-Json $env:CRUCIBLE_DASHBOARD_TASK_PATHS
  Assert-PrivateParents $paths.executable
  Assert-PrivatePath $paths.executable $false $false
  Assert-PrivateParents $paths.directory
  Assert-PrivatePath $paths.directory $true $false $directoryMask
  Assert-PrivatePath (Join-Path $paths.directory 'package.json') $false $false
  $scripts = [IO.Path]::GetDirectoryName($paths.script)
  Assert-PrivatePath $scripts $true $false $directoryMask
  Assert-PrivatePath $paths.script $false $false
  Assert-PrivatePath (Join-Path $scripts 'install-environment.mjs') $false $false
  Assert-PrivatePath (Join-Path $scripts 'windows-job.cs') $false $false
  Assert-PrivatePath (Join-Path $paths.directory 'node_modules') $true $false $directoryMask
  $dist = Join-Path $paths.directory 'dist'
  Assert-PrivatePath $dist $true $false $directoryMask
  Assert-PrivatePath (Join-Path $dist 'package.json') $false $true
  Assert-PrivatePath (Join-Path $dist 'release.json') $false $true
  $built = Join-Path $dist 'src'
  Assert-PrivatePath $built $true $false $directoryMask
  Assert-PrivatePath (Join-Path $built 'cli.js') $false $false
  Assert-PrivateTree $built
} catch {
  [Console]::WriteLine($_.Exception.Message)
  exit 1
}
`, 'utf16le').toString('base64');

// Task Scheduler 2.0. Use the current account and LUA run level. Boot registration
// and S4U can require additional rights, so fall back to the interactive token on denial.
const scheduler = String.raw`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\Modules"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$request = ConvertFrom-Json $env:CRUCIBLE_DASHBOARD_TASK
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$name = 'Crucible Dashboard-' + $sid + '-' + $request.key
$description = 'Crucible dashboard autostart'

function Test-HResult($failure, [int[]]$codes) {
  for ($cause = $failure.Exception; $null -ne $cause; $cause = $cause.InnerException) {
    if ($cause.HResult -in $codes) { return $true }
  }
  return $false
}

function Test-User([string]$user) {
  if ($user -eq $sid) { return $true }
  if (!$user) { return $false }
  try { return [Security.Principal.NTAccount]::new($user).Translate([Security.Principal.SecurityIdentifier]).Value -eq $sid }
  catch { return $false }
}

function Test-Action($actual, $expected) {
  return $expected -and $actual.executable -eq $expected.executable -and
    $actual.arguments -ceq $expected.arguments -and $actual.directory -eq $expected.directory
}

function Read-Task($registered) {
  $definition = $registered.Definition
  $settings = $definition.Settings
  $managed = $definition.RegistrationInfo.Description -ceq $description -and (Test-User $definition.Principal.UserId)
  $action = $null
  if ($definition.Actions.Count -eq 1) {
    $exec = $definition.Actions.Item(1)
    if ($exec.Type -eq 0) { $action = @{executable=$exec.Path; arguments=$exec.Arguments; directory=$exec.WorkingDirectory} }
  }
  $logon = 0
  $boot = 0
  $periodic = 0
  for ($index = 1; $index -le $definition.Triggers.Count; $index++) {
    $trigger = $definition.Triggers.Item($index)
    if (!$trigger.Enabled -or $trigger.EndBoundary) { continue }
    if ($trigger.Type -eq 9 -and (Test-User $trigger.UserId)) { $logon++ }
    if ($trigger.Type -eq 8) { $boot++ }
    if ($trigger.Type -eq 1 -and $trigger.Repetition.Interval -eq 'PT5M' -and !$trigger.Repetition.Duration) { $periodic++ }
  }
  $mode = $definition.Principal.LogonType
  $valid = $managed -and (Test-Action $action $request.action) -and $registered.Enabled -and
    $definition.Principal.RunLevel -eq 0 -and $logon -eq 1 -and $periodic -eq 1 -and
    (($boot -eq 1 -and $mode -eq 2) -or ($boot -eq 0 -and $mode -eq 3)) -and
    $definition.Triggers.Count -eq (2 + $boot) -and $settings.MultipleInstances -eq 2 -and
    $settings.StartWhenAvailable -and !$settings.DisallowStartIfOnBatteries -and !$settings.StopIfGoingOnBatteries
  return @{valid=$valid; managed=$managed; action=$action; boot=($boot -eq 1)}
}

function Register-Task([bool]$boot, [int]$flags) {
  $definition = $service.NewTask(0)
  $definition.RegistrationInfo.Description = $description
  $principal = $definition.Principal
  $principal.UserId = $sid
  $principal.LogonType = if ($boot) { 2 } else { 3 }
  $principal.RunLevel = 0
  $settings = $definition.Settings
  $settings.MultipleInstances = 2
  $settings.StartWhenAvailable = $true
  $settings.DisallowStartIfOnBatteries = $false
  $settings.StopIfGoingOnBatteries = $false
  $settings.ExecutionTimeLimit = 'PT2M'
  $logon = $definition.Triggers.Create(9)
  $logon.UserId = $sid
  if ($boot) { [void]$definition.Triggers.Create(8) }
  $periodic = $definition.Triggers.Create(1)
  $periodic.StartBoundary = [DateTime]::Now.AddMinutes(1).ToString('s', [Globalization.CultureInfo]::InvariantCulture)
  $periodic.Repetition.Interval = 'PT5M'
  $action = $definition.Actions.Create(0)
  $action.Path = $request.action.executable
  $action.Arguments = $request.action.arguments
  $action.WorkingDirectory = $request.action.directory
  return $folder.RegisterTaskDefinition($name, $definition, $flags, $sid, $null, $principal.LogonType, $null)
}

$service = New-Object -ComObject 'Schedule.Service'
$service.Connect()
$folder = $service.GetFolder('\')
$task = $null
try { $task = $folder.GetTask($name) }
catch { if (!(Test-HResult $_ @(0x80070002))) { throw } }
$actual = if ($task) { Read-Task $task }
$previous = $request.previous
$sameOwner = !$previous -or $previous.name -ceq $name
$owned = $previous -and $sameOwner -and $actual.managed -and (Test-Action $actual.action $previous.action)
$changed = $false
if ($request.operation -eq 'install' -and $sameOwner -and (!$task -or ($owned -and (!$actual.valid -or !$actual.boot)))) {
  $flags = if ($task) { 4 } else { 2 } # Update or create, so an unexpected existing task is never overwritten.
  try { $task = Register-Task $true $flags; $changed = $true }
  catch {
    if (!(Test-HResult $_ @(0x80070005, 0x80070522, 0x80070569))) { throw }
    if (!$actual.valid) { $task = Register-Task $false $flags; $changed = $true }
  }
  $actual = Read-Task $task
  $owned = $true
}
if (($request.operation -eq 'disable' -or $request.operation -eq 'enable') -and $owned -and $task) {
  # Pause keeps the task and only switches it off, so resume restores exactly what the owner had (#60).
  $want = $request.operation -eq 'enable'
  if ([bool]$task.Enabled -ne $want) { $task.Enabled = $want; $changed = $true }
  $actual = Read-Task $task
}
$disabled = $request.operation -eq 'disable' -and $owned -and $task -and !$task.Enabled
if ($request.operation -eq 'remove' -and $owned) {
  $folder.DeleteTask($name, 0)
  $task = $null
  $changed = $true
}

$status = if (!$sameOwner) { 'mismatch' } elseif (!$task) { 'missing' }
  elseif (!$previous -and !$owned) { 'unrecorded' } elseif (($owned -and $actual.valid) -or $disabled) { 'correct' } else { 'mismatch' }
$result = @{name=$name; status=$status; changed=$changed}
if ($status -eq 'correct') { $result.task = @{name=$name; action=$request.action; boot=$actual.boot; interval='PT5M'} }
$result | ConvertTo-Json -Compress -Depth 4
`;
const schedulerCommand = Buffer.from(scheduler, 'utf16le').toString('base64');

/** The parts of the installer's system that registering the task uses. */
export interface TaskHost {
  env: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  run(command: string, args: string[], cwd?: string, additionalEnv?: NodeJS.ProcessEnv): {ok: boolean; text: string; error?: string};
}

export function dashboardTask(system: TaskHost, profile: Installation,
  operation: 'inspect' | 'install' | 'remove' | 'enable' | 'disable', state = profile.state): DashboardTaskResult {
  const key = createHash('sha256').update(pathKey(state)).digest('hex').slice(0, 32);
  // The paths are Windows file names. Double trailing backslashes before the closing argument quote.
  const quotedState = state.replace(/\\+$/, suffix => suffix + suffix);
  const script = join(profile.root, 'scripts', 'crucible.mjs');
  const linux = system.platform === 'linux';
  const action: TaskAction = linux ? unitAction(process.execPath, profile.root, script, state) :
    {executable: process.execPath, directory: profile.root,
      arguments: `"${script}" dashboard --ensure --state "${quotedState}"`};
  const primary = samePath(state, profile.state);
  const previous = installationStateTask(profile, state);
  // Keeps the record of another state's task in step with what was just observed.
  const remember = (observed: DashboardTaskResult) => {
    if (!primary && operation === 'install' && observed.status === 'correct' && !isDeepStrictEqual(previous, observed.task))
      recordInstallationStateTask(profile, state, observed.task);
    if (!primary && operation === 'remove' && observed.status === 'missing' && previous)
      recordInstallationStateTask(profile, state);
    return observed;
  };
  if (linux) {
    if (!primary && operation === 'install') registerInstallationState(profile, state);
    return remember(dashboardUnit(system, key, operation, action, previous));
  }
  const systemDirectory = process.arch === 'ia32' && system.env.PROCESSOR_ARCHITEW6432 ? 'Sysnative' : 'System32';
  const powershell = join(system.env.SystemRoot ?? 'C:/Windows', systemDirectory, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const run = (command: string, env: NodeJS.ProcessEnv) => system.run(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', command], undefined, env);
  if (!isAbsolute(powershell)) throw Error(`The Windows PowerShell path ${powershell} must be absolute.`);
  if (operation === 'install') {
    const checked = run(checkPaths, {CRUCIBLE_DASHBOARD_TASK_PATHS: JSON.stringify({executable: action.executable, script, directory: action.directory})});
    if (!checked.ok) throw Error(`Dashboard autostart refused. ${checked.text || commandOutput(checked, system.env) ||
      `Could not verify access to ${action.executable}, the runtime files under ${action.directory}, or their ancestors.`}`);
    if (!primary) registerInstallationState(profile, state);
  }
  const result = run(schedulerCommand, {CRUCIBLE_DASHBOARD_TASK: JSON.stringify({operation, key, action, previous})});
  let observed: DashboardTaskResult | undefined;
  if (result.ok) try {
    observed = JSON.parse(result.text) as DashboardTaskResult;
  } catch { /* Treat an unreadable scheduler response as unavailable. */ }
  if (!observed || typeof observed.name !== 'string' || !['correct', 'mismatch', 'missing', 'unrecorded'].includes(observed.status))
    throw Error(commandFailure('Could not access the Windows dashboard task. Check Task Scheduler access for this Windows account.', result, system.env));
  return remember(observed);
}
