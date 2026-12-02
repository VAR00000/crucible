import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { dashboardListeners as readDashboardListeners, DEFAULT_PORT, ensureDashboard } from '../src/dashboard-launch.ts';
import { FactoryStore } from '../src/store.ts';
import { processIdentity } from '../src/process-identity.ts';
import { stopOwnedProcess } from '../src/windows-job.ts';
import { factoryHome, stateOverride } from '../src/state-home.ts';
import { recordMissingWorkerExit, workerLogger } from '../src/worker-log.ts';
import { workerStartCommand } from '../src/worker-supervision.ts';
import { activationMarker, lockInstallationStartup } from '../src/worker-ownership.ts';
import { nativeChildEnvironment } from '../src/native-launch-environment.ts';
import { ensureTemporalWorker } from '../experiments/temporal/worker-startup.mjs';

const installation = fileURLToPath(new URL('../', import.meta.url));
const releaseBranch = 'main';
const key = path => {
  const full = existsSync(path) ? realpathSync.native(path) : resolve(path);
  return process.platform === 'win32' ? full.toLowerCase() : full;
};
const argValue = (args, flag) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;

function run(executable, args, options) {
  const result = spawnSync(executable, args, { windowsHide: true, encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  return result;
}

function checked(result, command) {
  if (result.status !== 0) throw Error(result.stderr?.trim() || command + ' exited with ' + (result.status ?? result.signal));
  return result.stdout?.trim() ?? '';
}

// The generated command lines quote paths containing spaces. The launcher itself binds the checkout
// and arguments for Core processes whose OS command line contains only the launcher path.
export function installationProcesses(root, rows, { defaultState, identity = processIdentity, read = readLauncher }) {
  const entries = name => [key(join(root, 'src', name + '.ts')), key(join(root, 'dist', 'src', name + '.js'))];
  const dashboard = entries('dashboard'), cli = entries('cli'), frontend = entries('native-frontend-worker');
  const worker = key(join(root, 'experiments', 'temporal', 'run-worker.mjs'));
  const matches = [];
  for (const row of rows) {
    const words = Array.from(row.commandLine?.matchAll(/"([^"]*)"|([^\s"]+)/g) ?? [], match => match[1] ?? match[2]);
    if (!words[0] || basename(words.shift()).toLowerCase() !== 'node.exe') continue;
    while (['--no-warnings', '--disable-warning=ExperimentalWarning'].includes(words[0])) words.shift();
    let entry = words.shift(), args = words, launcherState, environment;
    if (!entry || !isAbsolute(entry)) continue;
    const launcher = /^(runner|foreground)-[a-f0-9-]{36}\.mjs$/i.exec(basename(entry));
    if (launcher) {
      launcherState = dirname(entry);
      const source = read(entry);
      const line = /^\s*process\.argv=(\[.*\]);await import\(("(?:[^"\\]|\\.)*")\);\r?$/m.exec(source ?? '');
      if (!line) continue;
      try {
        const [, target, ...launchArgs] = JSON.parse(line[1]);
        if (typeof target !== 'string' || !isAbsolute(target) ||
            key(fileURLToPath(JSON.parse(line[2]))) !== key(target)) continue;
        entry = target;
        args = launchArgs;
        const settings = /^const environment=(\{.*\});\r?$/m.exec(source);
        if (settings) environment = JSON.parse(settings[1]);
      } catch { continue; }
    }
    const path = key(entry);
    let match;
    if (path === worker && isAbsolute(args[0] ?? '') && (!launcherState || key(args[0]) === key(launcherState))) {
      match = { kind: 'worker', state: args[0], args, environment };
    } else if (dashboard.includes(path) && !args.includes('--fixture')) {
      match = { kind: 'dashboard', state: argValue(args, '--state') ?? defaultState };
    } else if (frontend.includes(path) && isAbsolute(args[0] ?? '') && basename(dirname(args[0])) === 'native') {
      match = { kind: 'orchestrator', state: dirname(dirname(args[0])), name: 'Orchestrator frontend' };
    } else if (cli.includes(path) && (!args.length || args[0] === 'chat' || launcher?.[1] === 'foreground')) {
      let name = 'Orchestrator';
      if (args[1] === '--internal-foreground') {
        try { name = JSON.parse(args[2]).name ?? name; } catch { /* The Node PID still identifies the session. */ }
      }
      match = { kind: 'orchestrator', state: argValue(args, '--state') ?? launcherState ?? defaultState, name };
    }
    if (!match || !/^\d+$/.test(row.created ?? '')) continue;
    const actual = identity(row.pid);
    // CIM reports microseconds. Bind its command line to the exact identity (UTC DateTime ticks) used when stopping.
    if (actual && BigInt(actual) / 10n === BigInt(row.created) / 10n) matches.push({ ...match, pid: row.pid, identity: actual });
  }
  return matches;
}

function readLauncher(file) {
  try { return readFileSync(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export function inspectInstallation(root, defaultState) {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    'Get-CimInstance Win32_Process -Filter "Name = \'node.exe\'" | Where-Object CommandLine | ForEach-Object {',
    '  [pscustomobject]@{pid=$_.ProcessId; created=$_.CreationDate.ToUniversalTime().Ticks.ToString(); commandLine=$_.CommandLine}',
    '} | ConvertTo-Json -Compress',
  ].join('\n');
  const output = processInventory(command);
  return installationProcesses(root, output ? [JSON.parse(output)].flat() : [], { defaultState });
}

function processInventory(command) {
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return checked(run(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 15_000 }),
    'Windows process inventory');
}

function listenerCommandLine(pid) {
  return processInventory(`$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); (Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CommandLine`);
}

export async function runningGoals(states, temporal = () => import('@temporalio/client'), { ownerHolds = true } = {}) {
  const groups = new Map();
  for (const state of states) {
    const file = join(state, 'factory.sqlite');
    if (!existsSync(file)) continue;
    const store = new FactoryStore(file, { readOnly: true });
    try {
      for (const intake of store.intakes()) {
        for (const work of [intake.temporalAdmission, intake.temporalTurn, ...(intake.temporalTurnHistory ?? [])]) {
          if (!work?.workflowId || (!work.runId && work.startIssued === false)) continue;
          const endpoint = JSON.stringify([work.address ?? '127.0.0.1:7233', work.namespace]);
          if (!groups.has(endpoint)) groups.set(endpoint, new Map());
          const tickets=ownerHolds&&work.workflowType==='goalWorkflow'?store.tickets(intake.id)
            .flatMap(binding=>binding.ticket&&!binding.settlement?.closed?[{key:binding.outcome,url:binding.ticket.url}]:[]):[];
          groups.get(endpoint).set(JSON.stringify([state, work.workflowId, work.runId]),
            { ...work, state, intake:intake.id, title:intake.brief?.outcome, tickets });
        }
      }
    } finally { store.close(); }
  }
  const goals = [];
  if (!groups.size) return goals;
  const { Client, Connection, WorkflowNotFoundError } = await temporal();
  for (const [endpoint, group] of groups) {
    const [address, namespace] = JSON.parse(endpoint);
    const connection = Connection.lazy({ address, connectTimeout: 5_000 });
    try {
      const client = new Client({ connection, namespace }).workflow;
      const records = [...group.values()];
      for (let offset = 0; offset < records.length; offset += 12) {
        await connection.withDeadline(Date.now() + 5_000, () => Promise.all(records.slice(offset, offset + 12)
          .map(async ({ state, workflowId, runId, intake, title, tickets }) => {
            try {
              // Describe is authoritative even before a just-started execution appears in visibility.
              const handle=client.getHandle(workflowId,runId);
              const execution=await handle.describe();
              if(execution.closeTime)return;
              let blockedTickets=[];
              if(tickets.length){
                const outcomes=await handle.query('outcomeExecutions');
                const held=await Promise.all(tickets.map(async ticket=>{
                  const child=outcomes.find(outcome=>outcome.key===ticket.key);
                  if(!child)return;
                  try{
                    const report=await client.getHandle(child.workflowId).query('workflowReports');
                    if(report?.needs)return ticket;
                  }catch(error){if(!(error instanceof WorkflowNotFoundError))throw error;}
                }));
                blockedTickets=held.filter(Boolean);
              }
              goals.push({state,workflowId,runId:execution.runId,...(blockedTickets.length?{intake,title,blockedTickets}:{})});
            } catch (error) { if (!(error instanceof WorkflowNotFoundError)) throw error; }
          })));
      }
    } catch (error) { throw Error('Could not verify running goals in ' + namespace + ' at ' + address, { cause: error }); }
    finally { await connection.close(); }
  }
  return goals;
}

export function smokeTest(root) {
  const project = mkdtempSync(join(tmpdir(), 'hf-activation-smoke-'));
  try {
    const cli = join(root, 'dist', 'src', 'cli.js');
    const options = { cwd: project, env: { ...process.env, LOCALAPPDATA: project, HERDR_FACTORY_DASHBOARD: 'off' }, timeout: 15_000 };
    checked(run('git', ['init', '-q', '-b', releaseBranch], options), 'git init');
    writeFileSync(join(project, 'crucible.json'), '{"permissions":{"yolo":false}}');
    const config = JSON.parse(checked(run(process.execPath, [cli, 'config'], options), 'config'));
    if (config.permissions?.yolo?.from !== 'project' || config.permissions.yolo.value !== false)
      throw Error('config did not load the temporary project');
    // Reproduce the clone identity in scratch so a broken guard cannot change the install.
    mkdirSync(join(project, 'src'));
    copyFileSync(join(root, 'package.json'), join(project, 'package.json'));
    copyFileSync(join(root, 'src', 'cli.ts'), join(project, 'src', 'cli.ts'));
    const refusal = run(process.execPath, [cli, 'init', project], options);
    if (refusal.status !== 1 || !refusal.stderr.includes('Crucible does not develop itself'))
      throw Error('The installed CLI did not refuse a Factory repository');
  } finally { rmSync(project, { recursive: true, force: true }); }
}

async function startDashboard(state, expectedPort) {
  const file = join(state, 'factory.sqlite');
  if (!existsSync(file)) {
    mkdirSync(state, { recursive: true });
    new FactoryStore(file).close();
  }
  // An explicit start returns only once this checkout's own dashboard, running the current code, owns the
  // listener; a dashboard recorded by another checkout is never stopped.
  const result = await ensureDashboard(state, { force: true, expectedPort });
  if (!result) throw Error(expectedPort === undefined ? 'No dashboard port is available' : `Dashboard port ${expectedPort} is unavailable`);
  return result.url;
}

function cleanRelease(git) {
  if (checked(git(['status', '--porcelain']), 'git status')) throw Error('The checkout is dirty.');
  if (checked(git(['branch', '--show-current']), 'git branch') !== releaseBranch)
    throw Error('The checkout must be on release branch main.');
  return checked(git(['rev-parse', 'HEAD']), 'git rev-parse HEAD');
}

async function restoreWorker({state,args:[,,address,namespace],environment}) {
  if (!address || !namespace) throw Error('The previous worker launch binding is incomplete.');
  const env = {...nativeChildEnvironment(process.env,environment),HERDR_TEMPORAL_ADDRESS:address,HERDR_TEMPORAL_NAMESPACE:namespace};
  const store = new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  try { await ensureTemporalWorker(store,state,'',{environment:env}); }
  finally { store.close(); }
}

export async function activate(root, target, {
  force = false, defaultState = factoryHome(process.env.LOCALAPPDATA ?? '.'), states = [],
  git = args => run('git', args, { cwd: root, timeout: 30_000 }),
  inspect = () => inspectInstallation(root, defaultState), running = runningGoals,
  dashboardListeners = readDashboardListeners, listenerCommand = listenerCommandLine,
  stop = ({ pid, identity }) => stopOwnedProcess(pid, identity),
  npm = (args, cwd) => {
    const executable = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    checked(run(process.execPath, [executable, '--prefix', cwd, ...args], { cwd, stdio: 'inherit' }), 'npm ' + args.join(' '));
  },
  smoke = () => smokeTest(root), dashboard = startDashboard, print = console.log,
  worker = restoreWorker,
} = {}) {
  const previous = cleanRelease(git);
  const next = checked(git(['rev-parse', '--verify', '--end-of-options', target + '^{commit}']), 'git rev-parse target');
  const ancestry = git(['merge-base', '--is-ancestor', previous, next]);
  if (ancestry.status === 1) throw Error('The target is not a fast-forward from main.');
  checked(ancestry, 'git merge-base');

  const listeners = dashboardListeners().filter(item => item.port === DEFAULT_PORT);
  const rejectListener = ({ port, pid }, cause) => {
    let command;
    try { command = listenerCommand(pid); } catch { /* The PID still identifies the listener for the owner. */ }
    throw Error(`Dashboard port ${port} is held by PID ${pid}, whose checkout could not be verified. Close it before activating. Command line: ${command || '(unavailable)'}`, { cause });
  };
  let processes;
  try { processes = inspect(); }
  catch (error) {
    if (listeners.length) rejectListener(listeners[0], error);
    throw error;
  }
  const foreign = listeners.find(({ pid }) => !processes.some(process => process.kind === 'dashboard' && process.pid === pid));
  if (foreign) rejectListener(foreign);
  const factory = join(root, '.factory');
  mkdirSync(factory, { recursive: true });
  if (key(factory) !== join(key(root), '.factory')) throw Error('Activation scratch must be inside this checkout.');
  const lock = activationMarker(root);
  const startupGate = await lockInstallationStartup(root);
  try {
    const identity = processIdentity(process.pid);
    if (!identity) throw Error('Could not verify the activating process identity.');
    writeFileSync(lock, JSON.stringify({ pid: process.pid, identity }), { flag: 'wx' });
  }
  catch (error) {
    startupGate.close();
    if (error.code === 'EEXIST') throw Error('An activation is already in progress or needs recovery at ' + lock);
    throw error;
  }
  const backups = [], stoppedDashboards = new Set(), stoppedWorkers = [];
  let scratch, step, mergeAttempted = false, keepBackups = false, address, stopped = 0, failure;
  try {
    // Close the admission race between the initial inventory and the activation marker.
    processes = inspect();
    const candidates = [defaultState, ...states, join(factory, 'state'), factory, ...processes.map(process => process.state)];
    const goals = await running([...new Map(candidates.filter(Boolean).map(state => [key(state), state])).values()],
      undefined, {ownerHolds:!force});
    for (const goal of goals) print('Running goal ' + goal.workflowId + ' (' + goal.runId + ') in ' + goal.state);
    if (goals.length && !force) {
      const blocked=goals.flatMap(goal=>(goal.blockedTickets??[]).map(ticket=>
        `Goal ${goal.title?`"${goal.title}" (${goal.workflowId})`:goal.workflowId} is waiting on ${ticket.url}. Answer or Re-check it, or close the goal with \`crucible cancel --intake ${goal.intake} --state "${goal.state}"\`.`));
      throw Error(blocked.length?blocked.join('\n'):'Wait for running goals to finish before activating or pass --force.');
    }
    const foregrounds = processes.filter(process => process.kind === 'orchestrator');
    const name = process => process.name + ' (PID ' + process.pid + ')';
    if (foregrounds.length && !force) throw Error('Close ' + foregrounds.map(name).join(', ') + ' before activating or pass --force.');
    for (const process of foregrounds) print('Warning: ' + name(process) + ' keeps the old code until reopened.');
    const busy = new Set(goals.map(goal => key(goal.state)));
    if (cleanRelease(git) !== previous) throw Error('The checkout changed during activation preflight.');
    scratch = mkdtempSync(join(factory, 'activate-'));
    step = 'process stop';
    for (const process of processes) {
      if (process.kind === 'orchestrator' || (process.kind === 'worker' && busy.has(key(process.state)))) continue;
      const file=join(process.state,'factory.sqlite');
      const worker=process.kind==='worker';
      if (worker && !workerLogger(process.state)('stop-request',{pid:process.pid,identity:process.identity,reason:'activation'}))
        throw Error('Could not record the Factory worker stop request for ' + process.state);
      const outcome = stop(process);
      if (outcome === 'foreign') throw Error('PID ' + process.pid + ' changed during preflight.');
      if (worker && existsSync(file)) {
        try {
          const store=new FactoryStore(file,{readOnly:true});
          try {
            const owner=store.runnerOwner();
            if(owner?.pid===process.pid && owner.identity===process.identity) await recordMissingWorkerExit(process.state,owner);
          } finally {store.close();}
        } catch(error) {print('Warning: could not read the stopped worker exit. '+error.message);}
      }
      if (process.kind === 'dashboard' && outcome !== 'absent') stoppedDashboards.add(process.state);
      if (process.kind === 'worker' && outcome !== 'absent') stoppedWorkers.push(process);
      if (outcome !== 'absent') stopped++;
    }

    step = 'git fast-forward';
    mergeAttempted = true;
    checked(git(['merge', '--ff-only', next]), 'git merge');
    if (cleanRelease(git) !== next) throw Error('The checkout did not reach the selected release.');

    step = 'npm install';
    const staging = join(scratch, 'staging');
    mkdirSync(staging);
    for (const file of ['package.json', 'package-lock.json', '.npmrc']) {
      if (file !== '.npmrc' || existsSync(join(root, file))) copyFileSync(join(root, file), join(staging, file));
    }
    const lockfile = readFileSync(join(root, 'package-lock.json'));
    npm(['ci'], staging);
    if (!lockfile.equals(readFileSync(join(staging, 'package-lock.json'))) ||
        !lockfile.equals(readFileSync(join(root, 'package-lock.json')))) throw Error('The lockfile changed during dependency installation.');
    const save = name => {
      const path = join(root, name), backup = join(scratch, name), existed = existsSync(path);
      if (existed) renameSync(path, backup);
      backups.push({ path, backup, existed });
    };
    save('node_modules');
    renameSync(join(staging, 'node_modules'), join(root, 'node_modules'));
    step = 'npm run build';
    save('dist');
    npm(['run', 'build'], root);
    step = 'smoke test';
    smoke();
    step = 'dashboard';
    address = await dashboard(defaultState, DEFAULT_PORT);
  } catch (error) {
    if (!step) throw error;
    failure = step + ' failed. ' + error.message;
    try {
      if (mergeAttempted) {
        const head = cleanRelease(git);
        if (head !== previous && head !== next) throw Error('The release branch moved during activation.');
        if (head !== previous) checked(git(['reset', '--keep', previous]), 'git reset --keep');
      }
      for (const { path, backup, existed } of backups.reverse()) {
        if (existsSync(path)) renameSync(path, backup + '.failed');
        if (existed) renameSync(backup, path);
      }
    } catch (rollback) {
      keepBackups = true;
      throw Error(failure + ' Rollback needs attention at ' + scratch + '. ' + rollback.message);
    }
  } finally {
    try {
      if (scratch && !keepBackups) rmSync(scratch, { recursive: true, force: true });
    } catch (error) { print('Warning: activation scratch remains at ' + scratch + '. ' + error.message); }
    finally {
      try { unlinkSync(lock); }
      finally { startupGate.close(); }
    }
  }
  if (failure) {
    for (const stoppedWorker of stoppedWorkers) {
      try { await worker(stoppedWorker); }
      catch (restart) {
        print('Warning: the previous worker could not restart. ' + restart.message);
      }
    }
    for (const state of stoppedDashboards) {
      try { await dashboard(state); }
      catch (restart) { print('Warning: the previous dashboard could not restart. ' + restart.message); }
    }
    throw Error(failure + ' The previous release was preserved. If a worker is still down, use a retained intake for its state and run ' +
      workerStartCommand('<directory>') + '.');
  }
  print('Activated ' + previous.slice(0, 8) + ' -> ' + next.slice(0, 8) + ' after stopping ' + stopped + ' process(es).');
  print('Dashboard ' + address);
}

if (process.argv[1] && key(process.argv[1]) === key(fileURLToPath(import.meta.url))) {
  try {
    const { values, positionals: [target, ...surplus] } = parseArgs({
      allowPositionals: true, options: { force: { type: 'boolean' }, state: { type: 'string', multiple: true } },
    });
    const states = stateOverride() ? [resolve(stateOverride())] : [];
    for (const state of values.state ?? []) states.push(resolve(state));
    if (!target || surplus.length) throw Error('Usage: npm run activate -- <commit-or-branch> [--force] [--state <directory>]...');
    if (process.platform !== 'win32' || key(process.cwd()) !== key(installation))
      throw Error('Run activation from the Windows installation checkout.');
    await activate(installation, target, { force: values.force, states });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
