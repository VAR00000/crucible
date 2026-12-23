import {dashboardOptionCount} from '../dashboard/dashboard-runtime.ts';
import {spawnSync} from 'node:child_process';
import {readdirSync, readFileSync, readlinkSync, realpathSync, statSync} from 'node:fs';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {pathKey, samePath} from '../platform/installation-profile.ts';
import {quotedWord} from '../platform/shell-quote.ts';
import {linuxProcessEnded, listLinuxProcesses, readLinuxProcess} from '../platform/linux-process-identity.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {windowsPowerShellEnvironment} from '../platform/windows-powershell.ts';

export interface ProcessRow {
  pid: number;
  created: string;
  commandLine: string | null;
  /** The exact arguments, where the system reports them (Linux). Windows has only the command line. */
  argv?: string[];
  executable?: string | null;
  cwd?: string | null;
}
export interface InstallationProcess {
  kind: 'worker' | 'dashboard' | 'orchestrator';
  state: string;
  pid: number;
  identity: string;
  name?: string;
  workerArgs?: string[];
  environment?: Record<string, string | null>;
}

export function workerRestartCommand(root: string, worker: InstallationProcess): string {
  return `node ${quotedWord(join(root, 'src', 'cli.ts'))} run --intake ${quotedWord(worker.workerArgs?.[1] || '<retained-intake>')} --state ${quotedWord(worker.state)}`;
}

export function workerRestartFailure(root: string, worker: InstallationProcess, error: unknown): string {
  return `Worker in ${worker.state} could not restart. ${error instanceof Error ? error.message : String(error)}\n` +
    `To restart it manually, run:\n${workerRestartCommand(root, worker)}\n` +
    'If the original project was released, use an intake with a retained admission or issued planning turn for the currently selected project.';
}

function readLauncher(file: string): string | undefined {
  try { return readFileSync(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

const commandWords = (line: string) => Array.from(line.matchAll(/"([^"]*)"|([^\s"]+)/g), match => (match[1] ?? match[2])!);
const launcherKind = (path: string) => /^(runner|foreground)-[a-f0-9-]{36}\.mjs$/i.exec(basename(path))?.[1];

function readLaunch(file: string, read: typeof readLauncher) {
  if (!isAbsolute(file) || !launcherKind(file)) return;
  const source = read(file);
  const line = /^\s*process\.argv=(\[.*\]);await import\(("(?:[^"\\]|\\.)*")\);\r?$/m.exec(source ?? '');
  if (!line) return;
  try {
    const [, target, ...args] = JSON.parse(line[1]!);
    if (typeof target !== 'string' || !isAbsolute(target) || !samePath(fileURLToPath(JSON.parse(line[2]!)), target) ||
        !args.every((value: unknown) => typeof value === 'string')) return;
    const serialized = /^const environment=(\{.*\});\r?$/m.exec(source!);
    const environment: Record<string, string | null> | undefined = serialized ? JSON.parse(serialized[1]!) : undefined;
    return {target, args, environment};
  } catch { return; }
}

// Win32_Process exposes the image and command line. The current directory lives in the process parameters.
const currentDirectoryReader = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class CheckoutProcessDirectory {
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr process);
    [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr length, out IntPtr read);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int infoClass, [Out] IntPtr[] info, int length, out int returned);

    static byte[] Read(IntPtr process, long address, int length) {
        var buffer = new byte[length];
        IntPtr read;
        return ReadProcessMemory(process, new IntPtr(address), buffer, new IntPtr(length), out read) && read.ToInt64() == length ? buffer : null;
    }

    static long Pointer(byte[] bytes, int offset, int width) {
        return width == 8 ? BitConverter.ToInt64(bytes, offset) : BitConverter.ToUInt32(bytes, offset);
    }

    public static string Read(int pid) {
        const int QueryInformationAndReadMemory = 0x0410;
        var process = OpenProcess(QueryInformationAndReadMemory, false, pid);
        if (process == IntPtr.Zero) return null;
        try {
            int returned, width = IntPtr.Size;
            var basic = new IntPtr[6];
            if (NtQueryInformationProcess(process, 0, basic, basic.Length * width, out returned) != 0) return null;
            long peb = basic[1].ToInt64();
            if (width == 8) {
                var wow64 = new IntPtr[1];
                if (NtQueryInformationProcess(process, 26, wow64, width, out returned) != 0) return null;
                if (wow64[0] != IntPtr.Zero) { peb = wow64[0].ToInt64(); width = 4; }
            }
            // PEB.ProcessParameters and RTL_USER_PROCESS_PARAMETERS.CurrentDirectory.DosPath.
            var parameters = Read(process, peb + (width == 8 ? 0x20 : 0x10), width);
            if (parameters == null) return null;
            var directory = Read(process, Pointer(parameters, 0, width) + (width == 8 ? 0x38 : 0x24), width * 2);
            if (directory == null) return null;
            int length = BitConverter.ToUInt16(directory, 0);
            if (length == 0 || length % 2 != 0 || length > BitConverter.ToUInt16(directory, 2)) return null;
            var path = Read(process, Pointer(directory, width, width), length);
            return path == null ? null : Encoding.Unicode.GetString(path);
        } finally { CloseHandle(process); }
    }
}
'@
`;

export function inspectWindowsProcesses(pid?: number, checkout = false): ProcessRow[] {
  if (pid !== undefined && (!Number.isSafeInteger(pid) || pid <= 0)) throw Error('Invalid PID for process inspection.');
  // Managed installation processes run as Node. Any executable can use a checkout as its working directory.
  const filter = pid !== undefined ? ` -Filter 'ProcessId = ${pid}'` :
    checkout ? '' : ` -Filter "Name = 'node.exe'"`;
  const properties = 'ProcessId,CreationDate,CommandLine' + (checkout ? ',ExecutablePath' : '');
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    checkout ? currentDirectoryReader : '',
    // The idle and system kernel processes have no user-mode working directory, image or command line.
    `Get-CimInstance Win32_Process${filter} -Property ${properties} | ${checkout ?
      'Where-Object { $_.ProcessId -notin @(0,4,$PID) }' : 'Where-Object CommandLine'} | ForEach-Object {`,
    '  $row = @{pid=$_.ProcessId; created=\'\'; commandLine=$_.CommandLine}',
    '  if ($_.CreationDate) { $row.created=$_.CreationDate.ToUniversalTime().Ticks.ToString() }',
    checkout ? '  $row.executable=$_.ExecutablePath; $row.cwd=[CheckoutProcessDirectory]::Read($_.ProcessId)' : '',
    '  [pscustomobject]$row',
    '} | ConvertTo-Json -Compress',
  ].join('\n');
  const system = process.arch === 'ia32' && process.env.PROCESSOR_ARCHITEW6432 ? 'Sysnative' : 'System32';
  const powershell = join(process.env.SystemRoot!, system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const timeout = 45_000;
  const query = () => spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', command],
    {env: windowsPowerShellEnvironment(), timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024});
  const timedOut = (error?: NodeJS.ErrnoException) => error?.code === 'ETIMEDOUT';
  let result = query();
  if (timedOut(result.error)) {
    result = query();
    if (timedOut(result.error))
      throw Error(`Windows process inventory timed out after ${timeout / 1000} s on both attempts.`, {cause: result.error});
  }
  if (result.error || result.status !== 0)
    throw Error('Could not inspect running Windows processes. Verify access before changing the checkout.', {cause: result.error});
  const output = result.stdout.trim();
  return output ? [JSON.parse(output)].flat() : [];
}

const linuxLink = (pid: number, name: 'exe' | 'cwd') => {
  try { return readlinkSync(`/proc/${pid}/${name}`).replace(/ \(deleted\)$/, ''); } catch { return null; }
};

/**
 * Other processes of this user that run in, map or hold open one of these files or folders. A link named here is
 * renamed as the link itself, so only its parent is resolved.
 */
export function linuxPathHolders(paths: string[]): number[] {
  const real = paths.map(path => {
    try { return join(realpathSync(dirname(path)), basename(path)); } catch { return path; }
  });
  const inside = (file: string) => real.some(path => file === path || file.startsWith(path + '/'));
  return [...listLinuxProcesses().values()].filter(entry => {
    if (entry.pid === process.pid || linuxProcessEnded(entry)) return false;
    try {
      const directory = `/proc/${entry.pid}`;
      if (statSync(directory).uid !== process.getuid!()) return false;
      if (['cwd', 'exe'].some(name => inside(linuxLink(entry.pid, name as 'cwd' | 'exe') ?? ''))) return true;
      if (readFileSync(directory + '/maps', 'utf8').split('\n').some(line => line.includes('/') && inside(line.slice(line.indexOf('/'))))) return true;
      return readdirSync(directory + '/fd').some(fd => {
        try { return inside(readlinkSync(`${directory}/fd/${fd}`)); } catch { return false; }
      });
    } catch { return false; }
  }).map(entry => entry.pid);
}

/** This user's processes from /proc, in the shape of the Windows inventory. Kernel threads and exited processes are left out. */
export function inspectLinuxProcesses(pid?: number, checkout = false): ProcessRow[] {
  if (pid !== undefined && (!Number.isSafeInteger(pid) || pid <= 0)) throw Error('Invalid PID for process inspection.');
  const uid = process.getuid!();
  const entries = pid === undefined ? [...listLinuxProcesses().values()] : [readLinuxProcess(pid)];
  return entries.flatMap(entry => {
    if (!entry || linuxProcessEnded(entry)) return [];
    let argv: string[];
    try {
      if (statSync(`/proc/${entry.pid}`).uid !== uid) return [];
      argv = readFileSync(`/proc/${entry.pid}/cmdline`, 'utf8').split('\0').slice(0, -1);
    } catch { return []; }
    if (!argv.length) return [];
    const executable = linuxLink(entry.pid, 'exe');
    // Managed installation processes run as Node. Any executable can use a checkout as its working directory.
    if (pid === undefined && !checkout && ![executable, argv[0]].some(name => basename(name ?? '') === 'node')) return [];
    const commandLine = argv.map(word => `"${word.replaceAll('"', '\\"')}"`).join(' ');
    return [{pid: entry.pid, created: entry.identity, commandLine, argv,
      ...(checkout ? {executable, cwd: linuxLink(entry.pid, 'cwd')} : {})}];
  });
}

/** The processes that can belong to an installation, or with `checkout` every process that can use its checkout. */
export function inspectProcesses(pid?: number, checkout = false): ProcessRow[] {
  return process.platform === 'linux' ? inspectLinuxProcesses(pid, checkout) : inspectWindowsProcesses(pid, checkout);
}

export function checkoutProcesses(root: string, rows: ProcessRow[]) {
  const checkout = pathKey(root);
  const usesCheckout = (path: string) => {
    const part = relative(checkout, pathKey(path));
    return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep));
  };
  const scriptImports = new Map<string, string[] | null>();
  const resolveReference = (word: string, cwd?: string) => {
    if (/^file:/i.test(word)) {
      try { return fileURLToPath(word); } catch { return; }
    }
    if (/^\\\\\?\\UNC\\/i.test(word)) word = '\\\\' + word.slice(8);
    else word = word.replace(/^\\\\\?\\/, '');
    if (isAbsolute(word) && (cwd || process.platform !== 'win32' || /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(word))) return resolve(cwd ?? word, word);
    if (cwd && !/[:*?"'<>|]/.test(word) && /[\\/]/.test(word)) return resolve(cwd, word);
  };
  const inspectScript = (file: string, visited: Set<string>): boolean => {
    if (!/\.(?:[cm]?[jt]sx?)$/i.test(file)) return false;
    const key = pathKey(file);
    if (visited.has(key)) return false;
    visited.add(key);
    if (!scriptImports.has(key)) {
      try {
        const source = readFileSync(file, 'utf8');
        const imports = [];
        for (const [, literal] of source.matchAll(/\b(?:import\s*(?:\(\s*(?:new\s+URL\(\s*)?)?|from\s+|require\s*\(\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g)) {
          const value = literal![0] === '"' ? JSON.parse(literal!) : literal!.slice(1, -1).replaceAll('\\\\', '\\');
          if (!(process.platform !== 'win32' && isAbsolute(value)) && !/^(?:file:|[a-z]:[\\/]|\\\\|\.\.?[\\/])/i.test(value)) continue;
          const path = resolveReference(value, dirname(file));
          if (path) imports.push(path);
        }
        scriptImports.set(key, imports);
      } catch { scriptImports.set(key, null); }
    }
    const imports = scriptImports.get(key);
    return imports?.some(path => usesCheckout(path) || inspectScript(path, visited)) ?? false;
  };
  const embeddedPath = process.platform === 'win32'
    ? /'([^']+)'|(?:^|[\s(=])((?:file:\/|[a-z]:[\\/]|\\\\)[^\s()"';<>|]+)/gi
    : /'([^']+)'|(?:^|[\s(="])((?:file:\/)?\/[^\s()"';<>|]+)/gi;
  let uninspected = 0;
  const users = rows.filter(row => {
    if (row.pid === process.pid) return false;
    const cwd = row.cwd ? resolveReference(row.cwd) : undefined;
    const executable = row.executable ? resolveReference(row.executable) : undefined;
    if ((executable && usesCheckout(executable)) || (cwd && usesCheckout(cwd))) return true;
    const commandLine = row.commandLine?.trim();
    const visited = new Set<string>();
    const referenced = commandLine && (row.argv ??
      Array.from(commandLine.matchAll(/"([^"]*)"|'([^']*)'|[^\s"'<>|]+/g), match => match[1] ?? match[2] ?? match[0]))
      .some(word => {
        const equal = word.indexOf('=');
        const references = equal < 0 ? [word] : [word, word.slice(equal + 1)];
        for (const match of word.matchAll(embeddedPath))
          references.push((match[1] ?? match[2])!);
        return references.some(value => {
          const path = resolveReference(value, cwd);
          return !!path && (usesCheckout(path) || inspectScript(path, visited));
        });
      });
    if (!referenced && (!commandLine || !executable || !cwd)) uninspected++;
    return Boolean(referenced);
  });
  return {users, uninspected};
}

export function installationProcesses(root: string, rows: ProcessRow[], {defaultState, identity = processIdentity, read = readLauncher}:
  {defaultState: string; identity?: typeof processIdentity; read?: typeof readLauncher}): InstallationProcess[] {
  const matches: InstallationProcess[] = [];
  const matchesEntry = (path: string, name: string) =>
    samePath(path, join(root, 'src', name + '.ts')) || samePath(path, join(root, 'dist', 'src', name + '.js'));
  const commandShims = ['crucible.mjs', 'herdr-factory.mjs'].map(name => join(root, 'scripts', name));
  const workers = ['src/temporal', 'experiments/temporal'].map(directory => join(root, directory, 'run-worker.mjs'));
  for (const row of rows) {
    const words = row.argv ? [...row.argv] : commandWords(row.commandLine ?? '');
    if (!['node.exe', 'node'].includes(basename(words.shift() ?? '').toLowerCase())) continue;
    const dashboardOptions=dashboardOptionCount(words);
    if (dashboardOptions) words.splice(0,dashboardOptions);
    while (['--no-warnings', '--disable-warning=ExperimentalWarning'].includes(words[0]!)) words.shift();
    const entry = words.shift();
    if (!entry || !isAbsolute(entry)) continue;
    if (dashboardOptions && !matchesEntry(entry,'dashboard')) continue;
    const launcher = launcherKind(entry);
    const launch = launcher ? readLaunch(entry, read) : undefined;
    if (launcher && !launch) continue;
    const path = launch?.target ?? entry, args: string[] = launch?.args ?? words;
    const launcherState = launch ? dirname(entry) : undefined;
    const stateFlag = args.includes('--state') ? args[args.indexOf('--state') + 1] : undefined;
    let match: Omit<InstallationProcess, 'pid' | 'identity'> | undefined;
    if (workers.some(worker => samePath(path, worker)) && isAbsolute(args[0] ?? '') && (!launcherState || samePath(args[0]!, launcherState))) {
      match = {kind: 'worker', state: args[0]!, workerArgs: args, environment: launch?.environment};
    } else if (matchesEntry(path, 'dashboard') && !args.includes('--fixture')) {
      match = {kind: 'dashboard', state: stateFlag ?? defaultState};
    } else if (matchesEntry(path, 'native-frontend-worker') && isAbsolute(args[0] ?? '') && basename(dirname(args[0]!)) === 'native') {
      match = {kind: 'orchestrator', state: dirname(dirname(args[0]!)), name: 'Orchestrator frontend'};
    } else if (matchesEntry(path, 'cli') || matchesEntry(path, 'herdr-factory-alias') || commandShims.some(shim => samePath(path, shim))) {
      const stateIndex = args.indexOf('--state');
      const command = args.filter((arg, index) => !['--plain', '--native', '--yolo', '--no-yolo'].includes(arg) &&
        (stateIndex < 0 || (index !== stateIndex && index !== stateIndex + 1)));
      if (!command.length || command[0] === 'chat' || launcher === 'foreground') {
        let name = 'Orchestrator';
        if (command[1] === '--internal-foreground') {
          try { name = JSON.parse(command[2]!).name ?? name; } catch { /* The Node PID still identifies the session. */ }
        }
        match = {kind: 'orchestrator', state: stateFlag ?? launcherState ?? defaultState, name};
      }
    }
    if (!match || !/^\d+$/.test(row.created ?? '')) continue;
    const actual = identity(row.pid);
    // CIM rounds creation time to microseconds. Stop uses the full process identity.
    if (actual && BigInt(actual) / 10n === BigInt(row.created) / 10n) matches.push({...match, pid: row.pid, identity: actual});
  }
  return matches;
}
