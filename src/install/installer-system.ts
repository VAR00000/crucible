import {execFile, spawn, spawnSync} from 'node:child_process';
import {accessSync, chmodSync, closeSync, constants, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, mkdtempSync, rmSync, statfsSync, statSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {release, tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {createInterface} from 'node:readline';
import {maskedReport} from '../checks/ci-log.ts';
import {commandFailure} from '../checks/command-failure.ts';
import {parseConfigurationJson} from '../platform/configuration-file-error.ts';
import {setTimeout as delay} from 'node:timers/promises';
import {Connection} from '@temporalio/client';
import {commandLaunch} from '../platform/windows-command.ts';
import {hostedCi} from '../checks/hosted-ci.ts';
import {remoteCi} from '../checks/remote-ci.ts';
import type {BackendBinding, CliBackend} from '../agents/backend-config.ts';
import {inspectClaudeCatalog} from '../agents/claude-catalog.ts';
import {openOnDesktop} from '../platform/desktop-browser.ts';
import {findCliExecutable} from '../platform/cli-runtime.ts';
import {inspectCodexCatalog} from '../agents/codex-catalog.ts';
import {inspectCopilotCatalog} from '../agents/copilot-catalog.ts';
import {checkActivationCredentials, inspectActivationPort} from './activation-preflight.ts';
import {checkCredentialPath, dashboardCredentials, dashboardRecordFile, ownerKey, ownerLink, ownerOrigin} from '../platform/dashboard-auth.ts';
import {dashboardListeners, readDashboardRecord} from '../dashboard-launch.ts';
import {distributionRoot, inside, installationEnvironment, installationFile, knownInstallations, knownInstallationStates, pathKey, samePath,
  type Installation, type TemporalSettings} from '../platform/installation-profile.ts';
import {checkoutProcesses, inspectProcesses, installationProcesses, workerRestartCommand, workerRestartFailure,
  type InstallationProcess, type ProcessRow} from './installation-processes.ts';
import type {Catalog} from './installer-questions.ts';
import {hasCompleteNativeLaunchEnvironment} from '../platform/native-launch-environment.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {dailyReleaseNotice,launchReleaseCheck,lookupRelease,type ReleaseNotice} from './public-releases.ts';
import {checkReleaseLocations,legacyCheckoutStates,releaseDatabasePaths,type ReleaseBackup} from '../platform/release.ts';
import type {ReleaseChannel, ReleaseSelection} from '../contracts/release-version.ts';
import {stateOverride} from '../platform/state-home.ts';
import {FactoryStore, TEMPORAL_WORKER_PROTOCOL} from '../store.ts';
import {inspectTestLeftovers,type TestService} from './test-leftovers.ts';
import {scratchRegistries} from './test-scratch.ts';
import {checkWindowsJobHelper,stopOwnedProcess,windowsJobExecutable} from '../platform/windows-job.ts';
import {installedGit} from '../platform/windows-long-paths.ts';
import {windowsPowerShellEnvironment} from '../platform/windows-powershell.ts';
import {activationMarker, ownsWorker,lockWorkerStartup} from '../worker-ownership.ts';
import {startHeartbeat} from './update-progress.ts';
import {workerLogger} from '../runtime/worker-log.ts';
import {describeOpen, installedWorkerProtocol, onceOnlyNames, onceOnlyRefusal, openWorkflows, replayOnRelease, temporalReader, workerProtocol, type OpenWorkflow} from './update-carry-over.ts';
import {defaultHerdrCorePath} from '../agents/herdr-core-path.ts';
import {commandFile, commandFolder, moduleFolder, pathCommands} from '../platform/command-links.ts';
import {linuxListeningPorts} from '../platform/linux-listeners.ts';
import {readLinuxProcess} from '../platform/linux-process-identity.ts';
import {directAddress} from '../platform/temporal-address.ts';
import {moveTool, toolUpdates, type ToolUpdate} from './update-tools.ts';

/** `error` is what a command that failed said on stderr, and how it ended when that is not all. */
export interface CommandResult {ok: boolean; text: string; error?: string}
export interface Health {root: string; state: string; pid: number; instance: string}
export interface Goal {workflowId: string; state: string; title?: string}
export interface CarryOver {
  /** The open workflows the last check replayed on the release. */
  workflows: OpenWorkflow[];
  /** Lists the open workflows again and replays them on the release; throws when one cannot continue there. */
  verify(): Promise<OpenWorkflow[]>;
  close(): Promise<void>;
}
interface WorkerInspection {running:boolean;canStart:boolean;intake?:string;detail?:string}
interface Activation {
  restartsWorkers?: boolean;
  supportsBeforeStop?: boolean;
  supportsReleaseSelection?: boolean;
  runningGoals(states: string[], ...rest: unknown[]): Promise<Goal[]>;
  activate(root: string, release: string, options: {
    running?: (states: string[], ...rest: unknown[]) => Promise<Goal[]>;
    defaultState: string; states: string[]; dashboardPort: number;
    inspect: () => InstallationProcess[]; stop: (process: InstallationProcess) => ReturnType<typeof stopOwnedProcess>;
    restartWorker: (process: InstallationProcess) => Promise<void>;
    beforeStop: () => Promise<ReleaseBackup>;
    selection?: ReleaseSelection;
    dashboardListeners?: typeof dashboardListeners; listenerCommand?: (pid: number) => string | null | undefined;
    print: (line: string) => void; npm: (args: string[], cwd: string) => void;
  }): Promise<void>;
}

export interface InstallerSystem {
  /** The superagent identity that runs this installation-wide command under owner authority for all projects, authorized before the installer starts (#929). */
  delegatedOwner?: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  nodeVersion: string;
  windowsBuild: number;
  print(line: string): void;
  progress(line: string): void;
  /** Prints "Still <label> (<elapsed>)." about every 15 seconds, also while the process runs a blocking step; the returned function stops it. */
  heartbeat?(label: string, toStderr: boolean): () => void;
  ask(question: string): Promise<string>;
  run(command: string, args: string[], cwd?: string, additionalEnv?: NodeJS.ProcessEnv): CommandResult;
  nativeHelper(root: string): string;
  catalog(cli: CliBackend): Promise<Catalog>;
  deep(binding: BackendBinding): Promise<boolean>;
  portBusy(port: number): Promise<boolean>;
  temporal(settings: TemporalSettings): Promise<{reachable: boolean; namespace: boolean}>;
  writeCredential(file: string, password: string): void;
  link(profile: Installation): Promise<void>;
  linked(prefix: string): {root?: string; valid: boolean};
  unlink(profile: Installation): Promise<void>;
  startDashboard(profile: Installation): Promise<{instance: string}>;
  health(port: number): Promise<Health | undefined>;
  openDashboard(profile: Installation): void;
  stopDashboard(profile: Installation): Promise<void>;
  worker(profile: Installation): WorkerInspection;
  /** `resuming`: `crucible resume`'s own start, which the pause gate lets through. */
  fixWorker(profile: Installation, diagnose?: boolean, resuming?: boolean): Promise<boolean>;
  processes(checkout?: boolean): ProcessRow[];
  testLeftovers(report?: (message:string)=>void): Promise<TestService[]>;
  inspectCiExports: ReturnType<typeof remoteCi>['inspectExports'];
  checkoutUsers(profile: Installation): string[];
  knownStates(profile: Installation, forUpdate?: boolean): Promise<string[]>;
  active(profile: Installation, states: string[]): Promise<Goal[]>;
  /** Stops the dashboard, workers and their Herdr terminals of the installation and names what it stopped (#60). */
  stopFactory(profile: Installation, states: string[]): Promise<string[]>;
  checkUpgradeDashboard(profile: Installation): Promise<void>;
  freeDisk(path: string): bigint;
  latestRelease(channel: ReleaseChannel, singleRequest?:boolean): Promise<string>;
  releaseNotice(root:string, installed:string|undefined, channel:ReleaseChannel, enabled:boolean):Promise<ReleaseNotice>;
  activate(profile: Installation, release: string, states: string[], beforeStop: () => Promise<ReleaseBackup>,
    selection: ReleaseSelection, carried?: OpenWorkflow[]): Promise<boolean | void>;
  /** Checks that the running goals continue on `release` (#870); throws with the reason when they cannot. */
  carryOver(profile: Installation, states: string[], release: string, version: string): Promise<CarryOver>;
  restartWorker(root: string, process: InstallationProcess): Promise<void>;
  /** Temporal, Codebase Memory and Herdr where they are older than the versions `commit` was tested with. */
  toolUpdates(profile: Installation, commit: string): Promise<ToolUpdate[]>;
  moveTool(profile: Installation, tool: ToolUpdate): CommandResult;
  initProject(profile: Installation, directory: string, ask?:(question:string)=>Promise<string>): Promise<void>;
}

const carryOverWaitMs = 5 * 60_000;

function npmPath(env: NodeJS.ProcessEnv): string {
  if (env.npm_execpath) return env.npm_execpath;
  // Windows puts npm beside node.exe; Linux and macOS installs put it under lib/ next to bin/.
  const beside = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (process.platform === 'win32' || existsSync(beside)) return beside;
  return join(dirname(dirname(process.execPath)), 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
}

function invoke(env: NodeJS.ProcessEnv, command: string, args: string[], cwd?: string, extra?: NodeJS.ProcessEnv): CommandResult {
  // `hc update` downloads a release.
  const timeout = command === 'npm' || command === 'docker' || command === 'git' || command === 'hc' && args[0] === 'update' ? 360_000 : 15_000;
  if (command === 'npm') { args = [npmPath(env), ...args]; command = process.execPath; }
  if (command === 'git') {
    try { command = cwd ? installedGit(cwd) : installedGit(); }
    catch (error) { return {ok:false,text:'',error:(error as Error).message}; }
  }
  if (command === 'reg.exe' || command === 'where.exe' || command === 'whoami.exe') command = join(env.SystemRoot ?? 'C:/Windows', 'System32', command);
  if (command === 'hc') {
    command = env.HERDR_CORE_PATH ?? defaultHerdrCorePath(env);
    // Linux: the first command starts Herdr Core's server, which keeps this folder and would look like a user of a checkout.
    if (process.platform !== 'win32') cwd ??= env.HOME;
  }
  // The Azure CLI is a batch file on Windows.
  const launch = command === 'az' ? commandLaunch(env.AZ_EXECUTABLE ?? 'az', args, cwd ?? process.cwd(), env) : {executable: command, args};
  const limit = command === process.execPath ? 360_000 : timeout;
  const result = spawnSync(launch.executable, launch.args, {cwd, env: {...env, ...extra}, windowsHide: true, encoding: 'utf8',
    windowsVerbatimArguments: 'windowsVerbatimArguments' in launch && launch.windowsVerbatimArguments,
    timeout: limit,
    maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']});
  const text = (result.stdout ?? '').trim();
  if (result.status === 0) return {ok: true, text};
  const said = (result.stderr ?? '').trim(), failure = result.error as NodeJS.ErrnoException|undefined;
  const ended = failure ? failure.message + (failure.code === 'ETIMEDOUT' ? ` (stopped after ${limit / 1000} s)` : '')
    : result.signal ? `It was ended by ${result.signal}.` : said || text ? '' : `It printed nothing and exited with code ${result.status}.`;
  return {ok: false, text, error: [said, ended].filter(Boolean).join('\n')};
}

const fileModule = (root: string, file: string) => pathToFileURL(join(root, file)).href;

const workerEntries = ['src/temporal/run-worker.mjs', 'experiments/temporal/run-worker.mjs'] as const;

interface ActivationProcess extends InstallationProcess {
  restartRecord?: InstallationProcess;
}

function readRunnerOwner(state: string) {
  const file = join(state, 'factory.sqlite');
  if (!existsSync(file)) return;
  const store = new FactoryStore(file, {readOnly: true});
  try { return store.runnerOwner(); }
  finally { store.close(); }
}

// Decode argv as passed to Windows Node, including empty arguments and escaped quotes.
function workerCommandWords(line: string): string[] {
  const words: string[] = [];
  let word = '', quoted = false, started = false, skip = -1;
  for (const match of line.matchAll(/(\\*)"|[ \t]+|[^"\\ \t]+|\\+/g)) {
    if (match.index === skip) continue;
    const [part, slashes] = match;
    if (slashes !== undefined) {
      const count = slashes.length;
      word += '\\'.repeat(Math.floor(count / 2));
      if (count % 2) word += '"';
      else if (quoted && line[match.index + part.length] === '"') {
        word += '"';
        skip = match.index + part.length;
      } else quoted = !quoted;
    } else if (!quoted && /^[ \t]/.test(part)) {
      if (started) words.push(word);
      word = '';
      started = false;
      continue;
    } else word += part;
    started = true;
  }
  if (started) words.push(word);
  return words;
}

function inspectedWorkerCommand(root: string, row: ProcessRow) {
  const [executable, ...words] = row.argv ?? workerCommandWords(row.commandLine ?? '');
  if (!executable || !['node.exe', 'node'].includes(basename(executable).toLowerCase())) return;
  const index = words.findIndex((word, i) => isAbsolute(word) &&
    ((isAbsolute(words[i + 1] ?? '') && workerEntries.some(file => samePath(word, join(root, file)))) ||
      (i === words.length - 1 && /^runner-[a-f0-9-]{36}\.mjs$/i.test(basename(word)))));
  if (index < 0 || (index > 0 && !words[0]!.startsWith('-'))) return;
  return {executable, entry: words[index]!, args: words.slice(index + 1)};
}

export function inspectActivationProcesses(root: string, rows: ProcessRow[], defaultState: string,
    states: string[] = [defaultState]): ActivationProcess[] {
  const launchers = new Map<string, string>();
  const inventory = {defaultState, read(file: string) {
    if (!launchers.has(file)) {
      try { launchers.set(file, readFileSync(file, 'utf8')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    return launchers.get(file);
  }};
  const processes: ActivationProcess[] = installationProcesses(root, rows, inventory);
  const seen = new Set(processes.map(process => process.pid));
  const commands = new Map<number, NonNullable<ReturnType<typeof inspectedWorkerCommand>>>();
  const additionalRows: ProcessRow[] = [];
  for (const row of rows) {
    const command = inspectedWorkerCommand(root, row);
    if (!command) continue;
    commands.set(row.pid, command);
    if (!seen.has(row.pid)) {
      // Reuse inventory's launcher and process identity checks after removing Node options.
      const {executable, entry, args} = command;
      additionalRows.push({...row, commandLine: `"${executable}" "${entry}"${args.length ? ` "${args[0]}"` : ''}`,
        ...(row.argv ? {argv: [executable, entry, ...args.slice(0, 1)]} : {})});
    }
  }
  const owners = new Map<string, ReturnType<typeof readRunnerOwner>>();
  const ownerFor = (state: string) => {
    const key = pathKey(state);
    if (!owners.has(key)) owners.set(key, readRunnerOwner(state));
    return owners.get(key);
  };
  checkReleaseLocations(root, [...states, ...processes.map(process => process.state)]);
  for (const worker of installationProcesses(root, additionalRows, inventory)) {
    if (worker.kind !== 'worker') continue;
    checkReleaseLocations(root, [worker.state]);
    const owner = ownerFor(worker.state);
    if (!ownsWorker(worker.state, owner, root) || owner.stopped ||
        owner.pid !== worker.pid || owner.identity !== worker.identity) continue;
    processes.push(worker);
    seen.add(worker.pid);
  }
  for (const worker of processes) {
    if (worker.kind !== 'worker') continue;
    const command = commands.get(worker.pid);
    if (!command || !worker.workerArgs) continue;
    const {entry, args} = command;
    const imported = /^\s*process\.argv=\[.*\];await import\(("(?:[^"\\]|\\.)*")\);\r?$/m.exec(launchers.get(entry) ?? '');
    const workerEntry = imported ? fileURLToPath(JSON.parse(imported[1]!)) : entry;
    const recordedEntry = workerEntries.find(file => samePath(workerEntry, join(root, file)));
    if (!recordedEntry) continue;
    if (!imported && (!args[0] || !samePath(args[0], worker.state))) continue;
    if (!imported) worker.workerArgs = args;
    const owner = ownerFor(worker.state);
    if (owner?.pid !== worker.pid || owner.identity !== worker.identity || owner.stopped ||
        !owner.temporal || !worker.workerArgs) continue;
    if (owner.installation && !samePath(owner.installation, root)) continue;
    if (owner.state && !samePath(owner.state, worker.state)) continue;

    const [, intake, address, namespace, mode] = worker.workerArgs;
    if (intake === undefined) continue;
    const {kind, state, pid, identity} = worker;
    worker.restartRecord = {kind, state, pid, identity,
      workerArgs: [state, intake, address || owner.temporal.address, namespace || owner.temporal.namespace,
        ...(mode === '--diagnostic-start' ? [mode] : [])],
      environment: owner.launchEnvironment};
  }
  // CIM can omit the command line. A live, recorded checkout owner may still need
  // to be stopped, but has no complete restart record in that case.
  for (const state of new Map(states.map(state => [pathKey(state), state])).values()) {
    const owner = ownerFor(state);
    if (!ownsWorker(state, owner, root) || owner.stopped || seen.has(owner.pid) ||
        processIdentity(owner.pid) !== owner.identity) continue;
    seen.add(owner.pid);
    processes.push({kind: 'worker', state, pid: owner.pid, identity: owner.identity});
  }
  return processes;
}

function installationWorkerEntry(root: string, entry: 'run-worker.mjs' | 'worker-startup.mjs'): string {
  const current = join(root, 'src', 'temporal', entry);
  return existsSync(current) ? current : join(root, 'experiments', 'temporal', entry);
}

export async function restartInstallationWorkerInChild(root: string, processRecord: ActivationProcess,
    stdout: NodeJS.WritableStream = process.stdout): Promise<void> {
  const worker = processRecord.restartRecord;
  if (!worker) throw Error('The previous worker has no verified launch record');
  if (!hasCompleteNativeLaunchEnvironment(worker.environment)) throw Error('The previous worker has an incomplete launch environment record');
  const entry = join(root, 'src', 'activation-restart.ts');
  if (!existsSync(entry)) throw Error('This release has no worker restart entry point');

  const env = {...process.env};
  for (const name of Object.keys(env)) {
    if (['NODE_OPTIONS', 'HC_TERMINAL_ID'].includes(name.toUpperCase())) delete env[name];
  }
  const child = spawn(process.execPath, [entry, '--restart-worker'], {
    cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stdout.pipe(stdout, {end: false});
  createInterface({input: child.stderr, crlfDelay: Infinity}).on('line', line => {
    const shown = maskedReport(line, process.env) + '\n';
    process.stderr.write(shown);
    stderr = (stderr + shown).slice(-8192);
  });
  await new Promise<void>((resolve, reject) => {
    let inputError: Error | undefined;
    let deadlineError: Error | undefined;
    const deadline = setTimeout(() => {
      deadlineError = Error('The previous worker did not report readiness');
      const killed = child.kill();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      if (!killed) {
        child.unref();
        reject(deadlineError);
      }
    }, 120_000);
    child.stdin.on('error', error => { inputError = error; });
    child.once('error', error => {
      clearTimeout(deadline);
      reject(deadlineError ?? error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(deadline);
      if (deadlineError) reject(deadlineError);
      else if (code === 0) resolve();
      else reject(Error(stderr.trim() || inputError?.message || 'Worker restart exited (' + (code ?? signal) + ')'));
    });
    child.stdin.end(JSON.stringify({root, worker}));
  });
}

async function activation(root: string): Promise<Activation> {
  return import(fileModule(root, 'scripts/activate.mjs'));
}

async function inEnvironment<T>(profile: Installation, env: NodeJS.ProcessEnv, use: () => Promise<T>): Promise<T> {
  const selected = installationEnvironment(profile, env);
  const changed = Object.entries(selected).filter(([key, value]) => process.env[key] !== value);
  const previous = changed.map(([key]) => [key, process.env[key]] as const);
  const set = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  for (const [key, value] of changed) set(key, value);
  try { return await use(); }
  finally { for (const [key, value] of previous) set(key, value); }
}

async function temporalConnection<T>(settings: TemporalSettings, use: (connection: Connection) => Promise<T>): Promise<T> {
  const connection = Connection.lazy({...directAddress(settings.address), connectTimeout: 4_000});
  try { return await connection.withDeadline(Date.now() + 8_000, () => use(connection)); }
  finally { await connection.close(); }
}

async function inspectCatalog(cli: CliBackend, env: NodeJS.ProcessEnv): Promise<Catalog> {
  let executable: string;
  try { executable = findCliExecutable(cli); }
  catch { return {present: false, signedIn: false, models: []}; }
  try {
    const command = {executable, args: []};
    const data = await (cli === 'copilot' ? inspectCopilotCatalog(command, env.LOCALAPPDATA ?? '')
      : cli === 'codex' ? inspectCodexCatalog(command) : inspectClaudeCatalog(command));
    return {present: true, signedIn: data.authenticated, models: data.models.filter(model => model.enabled)};
  } catch { return {present: true, signedIn: false, models: []}; }
}

async function trivialPrompt(binding: BackendBinding, env: NodeJS.ProcessEnv): Promise<boolean> {
  const prompt = 'Reply with OK. Do not use any tools.';
  const args = binding.cli === 'codex'
    ? ['-a', 'never', 'exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--model', binding.model,
      '-c', `model_reasoning_effort=${JSON.stringify(binding.reasoning)}`, prompt]
    : binding.cli === 'claude'
      ? ['-p', '--tools', '', '--setting-sources', '', '--no-session-persistence', '--model', binding.model, '--effort', binding.reasoning, prompt]
      : ['--no-ask-user', '--model', binding.model, '--reasoning-effort', binding.reasoning, '--prompt', prompt];
  try {
    const result = await promisify(execFile)(findCliExecutable(binding.cli), args, {cwd: env.TEMP ?? env.TMP ?? distributionRoot,
      env, windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024});
    return /\bOK\b/i.test(result.stdout);
  } catch { return false; }
}

export function temporalComposeArgs(profile: Installation, args: string[]): string[] {
  return ['compose', '--file', join(profile.root, 'deploy', 'temporal', 'compose.yaml'), '--project-name', profile.temporalProject!, ...args];
}

export function temporalComposeEnvironment(profile: Installation, password: string): NodeJS.ProcessEnv {
  return {HERDR_TEMPORAL_DB_PASSWORD: password, HERDR_TEMPORAL_PORT: String(profile.answers.Q3.port),
    HERDR_TEMPORAL_UI_PORT: String(profile.answers.Q3.uiPort)};
}

export const temporalPasswordFile = (profile: Installation) => join(profile.state, 'temporal', 'postgres-password');

/** Linux: a new file (O_EXCL) that only the owner can read, in a folder only the owner can enter. */
function writeOwnerOnlyCredential(file: string, password: string): void {
  const folder = dirname(file);
  if (!lstatSync(folder).isDirectory() || lstatSync(folder).uid !== process.getuid!())
    throw Error(`Could not keep ${file} private: ${folder} must be a directory that you own.`);
  chmodSync(folder, 0o700);
  if ((statSync(folder).mode & 0o077) !== 0)
    throw Error(`Could not keep ${file} private. Use a state directory on a file system that supports file permissions and retry.`);
  const handle = openSync(file, 'wx', 0o600);
  try {
    writeFileSync(handle, password);
    fsyncSync(handle);
  } catch (error) {
    unlinkSync(file);
    throw error;
  } finally { closeSync(handle); }
}

function writePrivateCredential(file: string, password: string): void {
  if (process.platform !== 'win32') return writeOwnerOnlyCredential(file, password);
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $rights = [Security.AccessControl.FileSystemRights]::FullControl
    $acl = [Security.AccessControl.FileSecurity]::new()
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, $rights, 'Allow'))
    $stream = [IO.FileStream]::new($env:CRUCIBLE_CREDENTIAL_FILE, 'CreateNew', $rights, 'None', 4096, 'None', $acl)
    try {
      $actual = $stream.GetAccessControl()
      $rules = $actual.GetAccessRules($true, $true, $sid.GetType())
      if (!$actual.AreAccessRulesProtected -or $actual.GetOwner($sid.GetType()) -ne $sid -or $rules.Count -ne 1 -or
          $rules[0].IdentityReference -ne $sid -or $rules[0].AccessControlType -ne 'Allow' -or
          $rules[0].FileSystemRights -ne $rights) { throw 'Credential ACL verification failed' }
      $bytes = [Text.Encoding]::ASCII.GetBytes([Console]::In.ReadToEnd())
      $stream.Write($bytes, 0, $bytes.Length)
      $stream.Flush($true)
    } finally { $stream.Dispose() }
  `], {env: windowsPowerShellEnvironment({...process.env, CRUCIBLE_CREDENTIAL_FILE: file}), input: password, windowsHide: true,
    timeout: 15_000, encoding: 'utf8', stdio: ['pipe', 'ignore', 'pipe']});
  if (result.status !== 0)
    throw Error(commandFailure(`Could not establish and verify a private Windows ACL for ${file}. Use a state directory on a volume that supports Windows ACLs and retry.`,
      {error: (result.stderr || result.error?.message || '').replaceAll(password, '[credential redacted]')}));
}

export function readJson(file: string): Record<string, unknown> {
  const value = parseConfigurationJson(file, readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected a JSON object.');
  return value;
}

function inspectWorker(profile: Installation):WorkerInspection {
  const file = join(profile.state, 'factory.sqlite');
  if (!existsSync(file)) return {running: false, canStart: false, intake: undefined};
  const store = new FactoryStore(file, {readOnly: true});
  try {
    const owner=store.runnerOwner();
    const owned=ownsWorker(profile.state,owner,profile.root);
    if(store.runnerIsAlive()){
      const matching=owned&&owner.temporal.address===profile.answers.Q3.address&&owner.temporal.namespace===profile.answers.Q3.namespace;
      if(!matching)return {running:false,canStart:false,detail:'A different worker owns this state or its runtime. Verify the selected installation.'};
      const detail=(owner.protocol??0)<TEMPORAL_WORKER_PROTOCOL?'The matching worker is running with an older protocol. Use an authorized update.':undefined;
      return {running:true,canStart:false,detail};
    }
    if(owner?.installation&&owner.temporal&&!owned)
      return {running:false,canStart:false,detail:'The previous worker ownership could not be verified for this state.'};
    const intake = store.intakes().find(item => store.temporalRouteForIntake(item.id))?.id;
    return {running: false, canStart: existsSync(installationWorkerEntry(profile.root, 'run-worker.mjs')) &&
      existsSync(join(profile.root, 'node_modules', '@temporalio', 'worker', 'package.json')), intake};
  } finally { store.close(); }
}

function recordedCheckoutUsers(profile: Installation, env: NodeJS.ProcessEnv) {
  const {root, state} = profile, app = env.LOCALAPPDATA;
  const candidates = [state, stateOverride(env), env.CRUCIBLE_DEFAULT_STATE, env.CRUCIBLE_INSTALL_STATE,
    join(root, '.factory', 'state'), join(root, '.factory'), ...knownInstallationStates(root)];
  if (app && existsSync(app)) {
    candidates.push(...readdirSync(app, {withFileTypes: true})
      .filter(entry => entry.isDirectory() || entry.isSymbolicLink()).map(entry => join(app, entry.name)));
    for (const installation of knownInstallations(app))
      candidates.push(installation.state, ...knownInstallationStates(installation.root));
  }
  const databases = new Map(candidates.filter((path): path is string => !!path && existsSync(join(path, 'factory.sqlite')))
    .map(path => [pathKey(path), path]));
  return [...databases.values()].flatMap(state => {
    const store = new FactoryStore(join(state, 'factory.sqlite'), {readOnly: true});
    try {
      const owner = store.runnerOwner();
      return owner?.installation && samePath(owner.installation, root) && store.runnerIsAlive() ? [{state, pid: owner.pid}] : [];
    } finally { store.close(); }
  });
}

const commandNames = ['crucible', 'herdr-factory'] as const;
export const existingShims = (prefix: string, platform: NodeJS.Platform = process.platform) => commandNames.some(name =>
  platform !== 'win32' ? !!lstatSync(commandFile(prefix, name, platform), {throwIfNoEntry: false}) :
    ['.cmd', '.ps1', ''].some(ext => existsSync(join(prefix, name + ext))));

export function firstCommand(system: InstallerSystem, name: string) {
  if (system.platform !== 'win32')
    return pathCommands(name, system.env).find(file => !/[\\/]_npx[\\/]/i.test(file));
  return system.run('where.exe', [name]).text.split(/\r?\n/).map(file => file.trim()).find(file =>
    /\.(?:cmd|exe|bat)$/i.test(file) && !/[\\/]_npx[\\/]/i.test(file));
}

export function commandLinksMatch(system: InstallerSystem, profile: Installation, linked = system.linked(profile.prefix)): boolean {
  return linked.valid && !!linked.root && samePath(linked.root, profile.root) &&
    (inside(profile.state, profile.prefix) || commandNames.every(name => {
      const first = firstCommand(system, name);
      return !first || samePath(first, commandFile(profile.prefix, name, system.platform));
    }));
}

/** Whether every command in the folder is this installation's own; a missing main command is not. */
const commandsOwned = (prefix: string, platform: NodeJS.Platform) => commandNames.every(name =>
  platform !== 'win32' ? ownedLink(prefix, name) === true :
    ownedShim(prefix, name, '.cmd') === true &&
    ownedShim(prefix, name, '.ps1') !== false && ownedShim(prefix, name, '') !== false);

/**
 * Where this checkout's commands last pointed, for a moved installation: read from the dashboard task. A Linux
 * installation without one reads the installation record, which keeps the old root until update saves it.
 */
export function previousRoot(system: InstallerSystem, profile: Installation): string | undefined {
  if (profile.dashboardTask) return profile.dashboardTask.action.directory;
  const file = installationFile(profile.root);
  return system.platform !== 'win32' && existsSync(file) ? String(readJson(file).root) : undefined;
}

export function checkUpdateCommandLinks(system: InstallerSystem, profile: Installation, explicitlySelected = false): string | undefined {
  const linked = system.linked(profile.prefix);
  if (!existsSync(installationFile(profile.root))) {
    // Explicitly selected checkouts without a profile may share the command folder of another installation.
    if (explicitlySelected && linked.valid && linked.root && !samePath(linked.root, profile.root)) return;
    if (!linked.root && !existingShims(profile.prefix)) return;
  }
  const previous = previousRoot(system, profile);
  if (!linked.root && previous && !samePath(previous, profile.root) && !lstatSync(previous, {throwIfNoEntry: false}) &&
      commandLinksMatch(system, profile, {root: profile.root, valid: commandsOwned(profile.prefix, system.platform)})) {
    try {
      const link = join(moduleFolder(profile.prefix, system.platform), 'crucible');
      const entry = lstatSync(link, {throwIfNoEntry: false});
      // The owned shims also allow a retry if link replacement was interrupted.
      if (!entry || entry.isSymbolicLink() && samePath(resolve(dirname(link), readlinkSync(link)), previous)) return link;
    } catch { /* An unknown command link still fails preflight. */ }
  }
  if (!commandLinksMatch(system, profile, linked))
    throw Error(`Both command links must point to ${profile.root}. Repair them with setup or select the linked installation.`);
}

export function repairMovedCommandLink(system: InstallerSystem, profile: Installation): void {
  const link = checkUpdateCommandLinks(system, profile);
  if (!link) return;
  try { unlinkSync(link); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  symlinkSync(profile.root, link, 'junction');
}

export function activationNeedsRecovery(error: unknown): boolean {
  return error instanceof Error && 'recoveryRequired' in error && error.recoveryRequired === true;
}

const shimPatterns = {
  '.cmd': /"%(?:~dp0|dp0%)\\([^"]+)"\s+%\*/gi,
  '.ps1': /"\$basedir\/([^"]+)"\s+\$args/g,
  '': /"\$basedir\/([^"]+)"\s+"\$@"/g,
};

function ownedShim(prefix: string, name: typeof commandNames[number], ext: keyof typeof shimPatterns): boolean | undefined {
  const file = join(prefix, name + ext);
  const info = lstatSync(file, {throwIfNoEntry: false});
  if (!info) return;
  if (!info.isFile()) return false;
  const targets = [...readFileSync(file, 'utf8').matchAll(shimPatterns[ext])].map(match => match[1]!.replaceAll('\\', '/').toLowerCase());
  const legacy = name === 'crucible' ? 'cli.js' : 'herdr-factory-alias.js';
  return targets.length > 0 && targets.every(target => target === `node_modules/crucible/scripts/${name}.mjs` ||
    target === `node_modules/crucible/dist/src/${legacy}`);
}

/** Linux: npm's <prefix>/bin/<name> symlink into the linked package. Undefined when absent, false when it is not ours. */
function ownedLink(prefix: string, name: typeof commandNames[number]): boolean | undefined {
  const file = commandFile(prefix, name, 'linux');
  const info = lstatSync(file, {throwIfNoEntry: false});
  if (!info) return;
  if (!info.isSymbolicLink()) return false;
  const target = resolve(commandFolder(prefix, 'linux'), readlinkSync(file));
  const own = join(moduleFolder(prefix, 'linux'), 'crucible');
  const legacy = name === 'crucible' ? 'cli.js' : 'herdr-factory-alias.js';
  return [join(own, 'scripts', name + '.mjs'), join(own, 'dist', 'src', legacy)].some(path => resolve(path) === target);
}

export function stateWritable(state: string): boolean {
  try {
    if (!statSync(state).isDirectory()) return false;
    accessSync(state, constants.R_OK | constants.W_OK);
    // On Windows accessSync does not check the file's ACL. Opening an existing file without truncation does.
    const database = join(state, 'factory.sqlite');
    if (existsSync(database)) closeSync(openSync(database, 'r+'));
    return true;
  }
  catch { return false; }
}

export function createInstallerSystem(overrides: Partial<InstallerSystem>, loadActivation = activation): InstallerSystem {
  const env = overrides.env ?? process.env;
  let reportedIncompleteInspection = false;
  const system: InstallerSystem = {
    env, platform: process.platform, nodeVersion: process.versions.node,
    windowsBuild: Number(release().split('.')[0]) >= 10 ? Number(release().split('.')[2]) : 0,
    print: console.log,
    progress: console.error,
    heartbeat: (label, toStderr) => startHeartbeat(label, toStderr ? 2 : 1),
    latestRelease: (channel,singleRequest=false) => lookupRelease(channel,singleRequest),
    releaseNotice: (root,installed,channel,enabled) => dailyReleaseNotice(root,installed,channel,{enabled,launch:launchReleaseCheck}),
    ask: async () => { throw Error('Open an interactive terminal to answer, or use setup --answers <file>.'); },
    run: (command, args, cwd, extra) => invoke(env, command, args, cwd, extra),
    nativeHelper: root => samePath(root,distributionRoot) ? checkWindowsJobHelper() : windowsJobExecutable(root),
    inspectCiExports: remoteCi(hostedCi()).inspectExports,
    catalog: cli => inspectCatalog(cli, env),
    deep: binding => trivialPrompt(binding, env),
    portBusy: async port => process.platform === 'linux' ? linuxListeningPorts().has(port) :
      dashboardListeners().some(listener => listener.port === port),
    async temporal(settings) {
      let reachable = false;
      try {
        await temporalConnection(settings, async connection => {
          await connection.ensureConnected();
          reachable = true;
          await connection.workflowService.describeNamespace({namespace: settings.namespace});
        });
        return {reachable, namespace: true};
      } catch { return {reachable, namespace: false}; }
    },
    writeCredential: writePrivateCredential,
    async link(profile) {
      const {linkCli} = await import(fileModule(profile.root, 'scripts/link-cli.mjs'));
      mkdirSync(profile.prefix, {recursive: true});
      await linkCli({root: profile.root, prefix: profile.prefix, where: () => [],
        npm: (args: string[], cwd: string) => {
          const result = system.run('npm', [...args, '--ignore-scripts'], cwd, {npm_config_prefix: profile.prefix});
          if (!result.ok) throw Error(commandFailure('Could not link the commands. Check access to the npm command folder and run setup again.', result, env));
          return result.text;
        }});
    },
    linked(prefix) {
      const packageLink = join(moduleFolder(prefix, system.platform), 'crucible');
      let root: string | undefined;
      try { if (lstatSync(packageLink).isSymbolicLink()) root = realpathSync.native(packageLink); } catch { /* No npm link. */ }
      const valid = !!root && commandNames.every(name =>
        (system.platform === 'win32' ? ownedShim(prefix, name, '.cmd') : ownedLink(prefix, name)) === true);
      return {root, valid};
    },
    async unlink(profile) {
      const linked = system.linked(profile.prefix);
      if (!linked.root) return;
      if (!samePath(linked.root, profile.root)) throw Error('The command folder now points to another installation. Select that installation to remove its links.');
      for (const name of commandNames) {
        if (system.platform !== 'win32') {
          if (ownedLink(profile.prefix, name) === false)
            throw Error(`The command ${commandFile(profile.prefix, name, system.platform)} does not point to this checkout. Its command links were kept.`);
          continue;
        }
        for (const ext of ['.cmd', '.ps1', ''] as const) {
          if (ownedShim(profile.prefix, name, ext) === false)
            throw Error(`The shim ${join(profile.prefix, name + ext)} does not point to this checkout. Its command links were kept.`);
        }
      }
      const removed = system.run('npm', ['rm', '--global', '--ignore-scripts', '--prefix', profile.prefix, 'crucible'], profile.root);
      if (!removed.ok) throw Error(commandFailure('Could not remove both command links. Check access to the npm command folder and retry.', removed, env));
    },
    async startDashboard(profile) {
      const {ensureDashboard} = await import(fileModule(profile.root, 'dist/src/dashboard-launch.js'));
      return inEnvironment(profile, env, async () => {
        const result = await ensureDashboard(profile.state, {force: true, expectedPort: profile.answers.Q9.port, startOnly: true});
        // Resume turns the Linux timer on first, and that starts the dashboard at once: then this state's own
        // dashboard, on this port and from this checkout, already runs.
        if (!result || !result.started && system.platform !== 'linux') throw Error('Could not start a new dashboard. Free its selected port, then run setup again.');
        return result;
      });
    },
    async health(port) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/health`, {signal: AbortSignal.timeout(2_000), redirect: 'error'});
        if (!response.ok) return;
        const row = await response.json() as Health;
        if (typeof row?.root === 'string' && typeof row.state === 'string' && Number.isSafeInteger(row.pid) &&
          row.pid > 0 && typeof row.instance === 'string') return row;
      } catch { /* An absent or unrelated listener is reported by the caller. */ }
    },
    openDashboard(profile) {
      const {port} = profile.answers.Q9;
      const url = ownerLink(ownerOrigin(profile.state, port), ownerKey(dashboardCredentials(profile.state, env.LOCALAPPDATA)),
        profile.dashboardInstance!);
      if (system.platform !== 'win32') {
        // The page signs in the owner of this account with one click; the signed link stays off the command line.
        const page = ownerOrigin(profile.state, port) + '/';
        void openOnDesktop(page, env).then(opened => {
          if (!opened) system.print(`Open ${page} yourself, or run ` +
            `"${commandFile(profile.prefix, 'crucible', system.platform)}" dashboard for a signed-in link.`);
        });
        return;
      }
      const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {windowsHide: true, stdio: 'ignore'});
      browser.once('error', () => system.print(`Open the dashboard manually with & "${join(profile.prefix, 'crucible.cmd')}" dashboard.`));
      browser.unref();
    },
    async stopDashboard(profile) {
      const credentials = dashboardCredentials(profile.state, env.LOCALAPPDATA);
      const record = readDashboardRecord(credentials);
      if (!record || !samePath(record.root, profile.root)) return;
      const dashboard = await system.health(record.port);
      if (!dashboard || dashboard.instance !== record.instance || dashboard.pid !== record.pid ||
          !samePath(dashboard.root, profile.root) || !samePath(dashboard.state, profile.state)) return;
      checkCredentialPath(dashboardRecordFile(credentials));
      if (processIdentity(dashboard.pid) !== record.processIdentity ||
          !dashboardListeners().some(item => item.port === record.port && item.pid === dashboard.pid && item.address === '127.0.0.1'))
        throw Error('Dashboard ownership could not be verified. Leave that process running and inspect its listener.');
      if (stopOwnedProcess(dashboard.pid, record.processIdentity) === 'foreign')
        throw Error('The dashboard process changed during shutdown. Check which installation owns the port.');
    },
    worker: inspectWorker,
    processes: checkout => inspectProcesses(undefined, checkout),
    testLeftovers: report => inspectTestLeftovers(scratchRegistries(process.cwd(),env),report),
    checkoutUsers(profile) {
      // Linux reads working directories, so the shell and npm that started setup inside the checkout are not other users.
      // A Node program of the checkout that started setup, such as an Orchestrator, still is.
      const launchers = new Set<number>();
      if (process.platform === 'linux') for (let pid = process.ppid; pid > 1 && !launchers.has(pid); pid = readLinuxProcess(pid)?.ppid ?? 0)
        launchers.add(pid);
      // What setup started itself, such as an agent CLI's sign-in check, works in this folder too and is no other user either (#1116).
      const ours = (pid: number) => {
        for (let at = pid, steps = 0; at > 1 && steps < 64; at = readLinuxProcess(at)?.ppid ?? 0, steps++) if (at === process.pid) return true;
        return false;
      };
      const inspect = () => checkoutProcesses(profile.root, system.processes(true).flatMap(row => {
        if (process.platform === 'linux' && ours(row.pid)) return [];
        if (!launchers.has(row.pid)) return [row];
        const script = basename(row.executable ?? '') === 'node' && row.argv?.slice(1).find(word => !word.startsWith('-'));
        return script ? [{...row, cwd: '/', argv: [resolve(row.cwd ?? '/', script)]}] : [];
      }));
      let {users, uninspected} = inspect();
      // A helper that one of them left behind ends within moments; a real user is still there.
      for (let tries = 0; process.platform === 'linux' && users.length && tries < 4; tries++) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
        ({users, uninspected} = inspect());
      }
      if (uninspected && !reportedIncompleteInspection) {
        system.print(`Could not fully inspect ${uninspected} ${system.platform === 'win32' ? 'Windows ' : ''}${uninspected === 1 ? 'process' : 'processes'}.`);
        reportedIncompleteInspection = true;
      }
      const owners = recordedCheckoutUsers(profile, env);
      return [...users.map(({pid, executable}) => `Running process PID ${pid}${executable ? ` (${basename(executable)})` : ''}`),
        ...owners.map(({state, pid}) => `Worker PID ${pid} owns ${state}`)];
    },
    async fixWorker(profile, diagnose = false, resuming = false) {
      const worker = inspectWorker(profile);
      if (worker.running || !worker.canStart || !worker.intake) return worker.running;
      const {ensureTemporalWorker} = await import(pathToFileURL(installationWorkerEntry(profile.root, 'worker-startup.mjs')).href);
      return inEnvironment(profile, env, async () => {
        const store = new FactoryStore(join(profile.state, 'factory.sqlite'), {readOnly: true});
        try { await ensureTemporalWorker(store, profile.state, worker.intake, {startOnly: true, diagnose, resuming}); return true; }
        finally { store.close(); }
      });
    },
    async knownStates(profile, forUpdate = false) {
      const {root, state} = profile;
      const recorded = [state, ...legacyCheckoutStates(root), ...knownInstallationStates(root)];
      if (forUpdate) checkReleaseLocations(root, recorded);
      const rows = system.processes();
      const observed = (forUpdate ? inspectActivationProcesses(root, rows, state, recorded) :
        installationProcesses(root, rows, {defaultState:state})).map(process => process.state);
      const states = [...recorded, ...recordedCheckoutUsers(profile, env).map(owner => owner.state), ...observed];
      return forUpdate ? states : states.filter(path => releaseDatabasePaths(path).some(existsSync));
    },
    async active(profile, states) {
      return (await loadActivation(profile.root)).runningGoals(states);
    },
    async stopFactory(profile, states) {
      const stopped: string[] = [], gates: {close(): void}[] = [];
      // A start under way holds its state's startup lock: wait for it, so no worker appears after this look at the processes.
      for (const state of new Set([profile.state, ...states])) if (existsSync(join(state, 'factory.sqlite')))
        gates.push((await lockWorkerStartup(state))!);
      try {
      const rows = () => inspectActivationProcesses(profile.root, system.processes(), profile.state, states);
      for (const process of rows().filter(item => item.kind === 'worker')) {
        // The exit is a requested stop, so the worker log does not report a crash.
        workerLogger(process.state)('stop-request', {pid: process.pid, identity: process.identity, reason: 'factory pause'});
        if (stopOwnedProcess(process.pid, process.identity) === 'stopped') stopped.push(`worker (${process.state})`);
      }
      // Every named state has its own dashboard; stop each one, not only the default state's.
      for (const state of [profile.state, ...states.filter(item => !samePath(item, profile.state))]) {
        const hadDashboard = rows().some(item => item.kind === 'dashboard' && samePath(item.state, state));
        await system.stopDashboard({...profile, state});
        for (const process of rows().filter(item => item.kind === 'dashboard' && samePath(item.state, state)))
          stopOwnedProcess(process.pid, process.identity);
        if (hadDashboard) stopped.push(state === profile.state ? 'dashboard' : `dashboard (${state})`);
      }
      return [...new Set(stopped)];
      } finally { for (const gate of gates) gate.close(); }
    },
    async checkUpgradeDashboard(profile) {
      const processes = await inspectActivationPort(profile.answers.Q9.port,
        () => installationProcesses(profile.root, system.processes(), {defaultState: profile.state}));
      checkActivationCredentials(profile.state, processes, env.LOCALAPPDATA);
    },
    freeDisk(path) {
      const {bavail, bsize} = statfsSync(path, {bigint: true});
      return bavail * bsize;
    },
    restartWorker(root, worker) {
      return restartInstallationWorkerInChild(root, worker, system.print === system.progress ? process.stderr : process.stdout);
    },
    async carryOver(profile, states, commit, version) {
      const installed = installedWorkerProtocol(profile.root);
      const shown = system.run('git', ['show', commit + ':src/store.ts'], profile.root);
      const target = shown.ok ? workerProtocol(shown.text) : undefined;
      if (installed === undefined || target !== installed)
        throw Error(`${version} changes the worker protocol (${installed ?? 'unknown'} -> ${target ?? 'unknown'}), so running goals cannot move to it.`);
      const reader = await temporalReader();
      let checkout: string | undefined;
      // Cleanup never turns a finished update into a failure: it warns and names what is left.
      const close = async () => {
        try { await reader.close(); }
        catch (error) { system.print(`Warning: could not close the Temporal connection. ${(error as Error).message}`); }
        if (!checkout) return;
        system.run('git', ['worktree', 'remove', '--force', checkout], profile.root);
        try { rmSync(checkout, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}); }
        catch (error) { system.print(`Warning: the replay checkout remains at ${checkout}. ${(error as Error).message}`); }
        system.run('git', ['worktree', 'prune'], profile.root);
      };
      try {
        let workflows = await openWorkflows(states, reader);
        const verify = async () => {
          workflows = await openWorkflows(states, reader);
          // A step without another attempt (a CI read, preparing a decision, an agent's run that a restart already interrupted) is lost
          // if the worker stops under it. Most take minutes, so wait for them rather than stop the worker.
          for (const deadline = Date.now() + carryOverWaitMs; workflows.some(workflow => workflow.onceOnly?.length);) {
            if (Date.now() > deadline) throw Error(onceOnlyRefusal(workflows));
            system.print(`Waiting for ${onceOnlyNames(workflows)} to finish before the worker stops.`);
            await delay(10_000);
            workflows = await openWorkflows(states, reader);
          }
          if (!workflows.length) return workflows;
          if (!checkout) {
            checkout = mkdtempSync(join(tmpdir(), 'crucible-update-'));
            rmSync(checkout, {recursive: true, force: true});
            system.print(`Checking that running goals continue on ${version}: preparing its workflow code.`);
            const added = system.run('git', ['worktree', 'add', '--detach', checkout, commit], profile.root);
            if (!added.ok) throw Error(commandFailure(`Could not check out ${version} to replay the running goals.`, added, env));
            const installed = system.run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], checkout);
            if (!installed.ok)
              throw Error(commandFailure(`Could not install ${version}'s dependencies to replay the running goals. Check registry access.`, installed, env));
          }
          // Every read ends before a failure closes the connection: a retry on a closed one would crash the update (#1346).
          const read = await Promise.allSettled(workflows.map(async workflow => ({workflow, json: await reader.history(workflow)})));
          const histories = read.map(result => { if (result.status === 'rejected') throw result.reason; return result.value; });
          const failed = replayOnRelease(checkout, histories).filter(result => result.error);
          if (failed.length) throw Error(`${describeOpen(failed.map(result => result.workflow))} cannot continue on ${version}: ` +
            `its workflow history does not replay on the new code (${failed[0]!.error}).`);
          return workflows;
        };
        await verify();
        return {get workflows() { return workflows; }, verify, close};
      } catch (error) { await close(); throw error; }
    },
    async activate(profile, target, states, beforeStop, selection, carried) {
      const {root, state} = profile;
      const runtime = await loadActivation(root);
      await inEnvironment(profile, env, async () => {
        const backedUpStates = new Set(states.map(pathKey));
        const stopped = new Map<number, InstallationProcess>();
        const inspect = () => {
          const processes = inspectActivationProcesses(root, system.processes(), state, states);
          const unbacked = processes.find(process => !backedUpStates.has(pathKey(process.state)) &&
            releaseDatabasePaths(process.state).some(file=>existsSync(file)));
          if (unbacked) throw Error(`State ${unbacked.state} appeared during update. Rerun update to back it up before activating.`);
          return processes;
        };
        const legacyProcesses = runtime.restartsWorkers ? undefined : inspect();
        for (const worker of legacyProcesses?.filter(process => process.kind === 'worker') ?? []) {
          system.print(`The older activator stops idle workers. A failed build will leave the worker stopped in ${worker.state} ` +
            `until update restarts it. To restart it manually after rollback, run:\n${workerRestartCommand(root, worker)}`);
        }
        let recoveryRequired = false;
        const restartWorker = async (process: InstallationProcess) => {
          const captured = stopped.get(process.pid);
          if (!captured || captured.identity !== process.identity) return;
          stopped.delete(process.pid);
          try { await system.restartWorker(root, captured); }
          catch (error) { recoveryRequired = true; throw error; }
        };
        const marker = activationMarker(root);
        const legacy = !runtime.supportsBeforeStop;
        if (legacy && existsSync(marker)) throw Error(`An activation is already in progress or needs recovery at ${marker}`);
        let failure: unknown, dashboardFailed = false;
        try {
          if (legacy) await beforeStop();
          await runtime.activate(root, target, {defaultState: state, states, dashboardPort: profile.answers.Q9.port,
            // The installed activator may predate a fix in how this release finds its dashboard's listener (#863).
            // Activators since 1.4.0 accept these readers, so an update run from the newer release uses its own (#872).
            dashboardListeners, listenerCommand: pid => inspectProcesses(pid)[0]?.commandLine,
            // Goals whose histories replayed on the release continue there; the activator still refuses every other one (#870).
            ...(carried?.length ? {running: async (checked: string[], ...rest: unknown[]) => {
              const moving = new Set(carried.map(workflow => workflow.workflowId));
              return (await runtime.runningGoals(checked, ...rest)).filter(goal => !moving.has(goal.workflowId));
            }} : {}),
            inspect,
            stop: process => {
              const result = stopOwnedProcess(process.pid, process.identity);
              if (result === 'stopped' && process.kind === 'worker') stopped.set(process.pid, process);
              return result;
            },
            restartWorker, beforeStop, selection, print: line => {
              if (legacy && line.startsWith('Warning: the previous dashboard could not restart.')) dashboardFailed = true;
              system.print(line);
            }, npm: (args, cwd) => {
              const result = system.run('npm', args, cwd);
              // The activator names the step and adds its own sentence after this text, so the output ends with a line break.
              if (!result.ok) throw Error(commandFailure(args[0] === 'run'
                ? 'Check that this release supports your Node version and that the disk has free space, then retry update.'
                : 'Check registry access and the Node installation, then retry update.', result, env) + '\n');
            }});
        } catch (error) { failure = error; }
        // The pre-installer activator ignores restartWorker, including after a successful rollback.
        // A retained activation lock means the checkout needs recovery before workers can use it.
        const errors = failure ? [(failure as Error).message] : [];
        const activationLocked = existsSync(marker);
        recoveryRequired ||= activationNeedsRecovery(failure) || dashboardFailed || Boolean(failure && activationLocked &&
          !errors[0]?.startsWith('An activation is already in progress'));
        if (stopped.size && !activationLocked) {
          for (const process of stopped.values()) {
            try { await restartWorker(process); }
            catch (error) { errors.push(workerRestartFailure(root, process, error)); }
          }
        }
        if (errors.length) throw Object.assign(Error(errors.join('\n'), {cause: failure}), {recoveryRequired});
      });
      return runtime.supportsReleaseSelection === true;
    },
    toolUpdates: (profile, commit) => toolUpdates(system, profile, commit),
    moveTool: (profile, tool) => moveTool(system, profile, tool),
    async initProject(profile, directory, ask) {
      const {initCommand} = await import(fileModule(profile.root, 'dist/src/init.js'));
      await inEnvironment(profile, env, () => initCommand(ask?[directory]:[directory,'--yes'], env.LOCALAPPDATA ?? '',
        undefined,false,profile.state,{ask,print:(line:string)=>system.print(line)}));
    },
    ...overrides,
  };
  return system;
}
