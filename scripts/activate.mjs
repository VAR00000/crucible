import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { checkActivationCredentials, inspectActivationPort } from '../src/install/activation-preflight.ts';
import { dashboardListeners as readDashboardListeners, DEFAULT_PORT } from '../src/dashboard-launch.ts';
import { deliveryState } from '../src/project/delivery-start.ts';
import { processIdentity } from '../src/platform/process-identity.ts';
import { FactoryStore, TEMPORAL_WORKER_PROTOCOL } from '../src/store.ts';
import { inspectProcesses, installationProcesses, linuxPathHolders, workerRestartFailure } from '../src/install/installation-processes.ts';
import { applyInstallationEnvironment, knownInstallationStates, pathKey, readInstallation } from '../src/platform/installation-profile.ts';
import { inspectActivationProcesses, restartInstallationWorkerInChild } from '../src/install/installer-system.ts';
import { stopOwnedProcess } from '../src/platform/windows-job.ts';
import { installedGit } from '../src/platform/windows-long-paths.ts';
import { bundledNpmCli } from '../src/platform/npm-cli.ts';
import { quotedArgument } from '../src/platform/shell-quote.ts';
import { factoryHome, stateOverride } from '../src/platform/state-home.ts';
import { restoreFiles } from '../src/platform/replace-files.ts';
import { refreshCouncilView } from '../src/superagent/council-view.ts';
import { refreshInstalledSuperagentSkills } from '../src/superagent/superagent-install.ts';
import { recordMissingWorkerExit, workerLogger } from '../src/runtime/worker-log.ts';
import { workerStartCommand } from '../src/runtime/worker-supervision.ts';
import { activationMarker, lockInstallationStartup } from '../src/worker-ownership.ts';
import { activatedReleaseDatabaseManifest, checkReleaseLocations, formatVersion, installedCommit, legacyCheckoutStates, legacyReleaseBackup, moveLegacyReleaseBackups, readPackageVersion,
  readReleaseHistory, recordRelease, releaseBackupPath, releaseDatabaseManifest, releaseDatabasePaths, releaseDatabaseSchema, releaseLock } from '../src/platform/release.ts';
import { compareReleaseVersions, releaseVersion } from '../src/contracts/release-version.ts';
import { hasSmokeDelivery } from '../src/install/release-smoke.ts';
import {directAddress} from '../src/platform/temporal-address.ts';

const installation = fileURLToPath(new URL('../', import.meta.url));
const releaseBranch = 'main';
const key = path => {
  const full = existsSync(path) ? realpathSync.native(path) : resolve(path);
  return process.platform === 'win32' ? full.toLowerCase() : full;
};

function run(executable, args, options) {
  const result = spawnSync(executable, args, { windowsHide: true, encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  return result;
}

function checked(result, command) {
  if (result.status !== 0) throw Error(result.stderr?.trim() || command + ' exited with ' + (result.status ?? result.signal));
  return result.stdout?.trim() ?? '';
}

export { installationProcesses };

// Windows refuses to rename what another process holds, which fails the step and restores the release. Linux renames it anyway.
async function refuseHeld(paths) {
  if (process.platform !== 'linux') return;
  // A stopped worker's children take a moment to exit.
  for (const deadline = Date.now() + 5_000;;) {
    const holders = linuxPathHolders(paths);
    if (!holders.length) return;
    if (Date.now() >= deadline) throw Error('PID ' + holders.join(', ') + ' still uses ' + paths[0] + '. Close it, then retry.');
    await delay(100);
  }
}

export function inspectInstallation(root, defaultState, pid) {
  return installationProcesses(root, inspectProcesses(pid), { defaultState });
}

/** Like Promise.all, but fails only once every call has ended: closing a connection under a call that waits for its retry crashes the process (#1346). */
async function settleAll(calls) {
  const results = await Promise.allSettled(calls);
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  return results.map(result => result.value);
}

export async function runningGoals(states, temporal = () => import('@temporalio/client'), { ownerHolds = true, uncertainStarts = false } = {}) {
  const groups = new Map();
  for (const state of states) {
    const file = join(state, 'factory.sqlite');
    if (!existsSync(file)) continue;
    const store = new FactoryStore(file, { readOnly: true });
    try {
      for (const intake of store.intakes()) {
        const delivery = deliveryState(intake);
        for (const work of [intake.temporalAdmission, intake.temporalTurn, ...(intake.temporalTurnHistory ?? [])]) {
          if (!work?.workflowId) continue;
          const goal = work === intake.temporalAdmission && work.workflowType === 'goalWorkflow';
          if (goal ? delivery.kind === 'queued' : !work.runId && work.startIssued === false) continue;
          const unconfirmedStart = goal && work.startIssued === true &&
            (delivery.kind === 'starting' || delivery.kind === 'never-started');
          const endpoint = JSON.stringify([work.address ?? '127.0.0.1:7233', work.namespace]);
          if (!groups.has(endpoint)) groups.set(endpoint, new Map());
          const tickets=ownerHolds&&work.workflowType==='goalWorkflow'?store.tickets(intake.id)
            .flatMap(binding=>binding.ticket&&!binding.settlement?.closed?[{key:binding.outcome,url:binding.ticket.url}]:[]):[];
          groups.get(endpoint).set(JSON.stringify([state, work.workflowId, work.runId]),
            { ...work, state, intake:intake.id, title:intake.brief?.outcome, tickets, unconfirmedStart });
        }
      }
    } finally { store.close(); }
  }
  const goals = [];
  if (!groups.size) return goals;
  const { Client, Connection, WorkflowNotFoundError } = await temporal();
  for (const [endpoint, group] of groups) {
    const [address, namespace] = JSON.parse(endpoint);
    const connection = Connection.lazy({ ...directAddress(address), connectTimeout: 5_000 });
    try {
      const client = new Client({ connection, namespace }).workflow;
      const records = [...group.values()];
      for (let offset = 0; offset < records.length; offset += 12) {
        await connection.withDeadline(Date.now() + 5_000, () => settleAll(records.slice(offset, offset + 12)
          .map(async ({ state, workflowId, runId, intake, title, tickets, workflowType, unconfirmedStart }) => {
            try {
              // Describe is authoritative even before a just-started execution appears in visibility.
              const handle=client.getHandle(workflowId,runId);
              const execution=await handle.describe();
              if(execution.closeTime)return;
              let blockedTickets=[];
              if(tickets.length){
                const outcomes=await handle.query('outcomeExecutions');
                const held=await settleAll(tickets.map(async ticket=>{
                  const child=outcomes.find(outcome=>outcome.key===ticket.key);
                  if(!child)return;
                  try{
                    const report=await client.getHandle(child.workflowId).query('workflowReports');
                    if(report?.needs)return ticket;
                  }catch(error){if(!(error instanceof WorkflowNotFoundError))throw error;}
                }));
                blockedTickets=held.filter(Boolean);
              }
              goals.push({state,workflowId,runId:execution.runId,...(workflowType?{workflowType}:{}),
                ...(title?{title}:{}),...(blockedTickets.length?{intake,blockedTickets}:{})});
            } catch (error) {
              if (!(error instanceof WorkflowNotFoundError)) throw error;
              if(uncertainStarts&&unconfirmedStart)
                goals.push({state,workflowId,workflowType});
            }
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
      throw Error('The installed CLI did not refuse a Crucible repository');
  } finally { rmSync(project, { recursive: true, force: true }); }
}

function startDashboard(root, state, expectedPort) {
  const env = {...process.env};
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'NODE_OPTIONS') delete env[name];
  // Load the installed launcher and schema together, including when restoring a previous release.
  return checked(run(process.execPath, ['--input-type=module', '--eval', `
    import {existsSync, mkdirSync} from 'node:fs';
    import {join} from 'node:path';
    const [source, state, port] = process.argv.slice(1);
    const {FactoryStore} = await import(new URL('store.ts', source));
    const {ensureDashboard} = await import(new URL('dashboard-launch.ts', source));
    const file = join(state, 'factory.sqlite');
    if (!existsSync(file)) {
      mkdirSync(state, {recursive: true});
      new FactoryStore(file).close();
    }
    const expectedPort = port === undefined ? undefined : Number(port);
    const result = await ensureDashboard(state, {force: true, expectedPort});
    if (!result) throw Error(port === undefined ? 'No dashboard port is available' : 'Dashboard port ' + port + ' is unavailable');
    console.log(result.url);
  `, '--', pathToFileURL(join(root, 'src') + '/').href, state, ...(expectedPort === undefined ? [] : [String(expectedPort)])],
  {cwd: root, env, timeout: 60_000}), 'Dashboard startup');
}

function cleanRelease(git) {
  if (checked(git(['status', '--porcelain']), 'git status')) throw Error('The checkout is dirty.');
  if (checked(git(['branch', '--show-current']), 'git branch') !== releaseBranch)
    throw Error('The checkout must be on release branch main.');
  return checked(git(['rev-parse', 'HEAD']), 'git rev-parse HEAD');
}

export const restartsWorkers = true;
export const supportsBeforeStop = true;
export const supportsReleaseSelection = true;

const emptySchema = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';
const stable130WatcherSchema = '15bf0200ec86c7c84c479c4cf58e6c2169b3c28b58d8b45896d1470172599b5c';
const diagnosticCommit = commit => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) ? commit : 'unavailable';

function checkStateCompatibility(defaultState, previous, next, states, channel, print) {
  const history = readReleaseHistory(defaultState);
  const target = history.findLast(release=>release.commit===next);
  const current = new Map(releaseDatabaseManifest(states).map(({path,schema})=>[path,schema]));
  const files = states.flatMap((state,index)=>releaseDatabasePaths(state).map(path=>({
    path, label:`<state ${index+1}>/${basename(path) === 'queue.sqlite' ? 'watcher/queue.sqlite' : 'factory.sqlite'}`,
  })));
  const expected = new Map(target?.databases?.map(({path,schema})=>[path,schema]));
  const mismatch = files.find(({path})=>{
    const id = pathKey(path);
    return expected.get(id)!==current.get(id);
  });
  if ((target?.databases || channel !== 'stable') && !mismatch) return [];
  const incompatible = () => Error('A state migration or missing schema record prevents this downgrade' +
    (mismatch ? ' for '+mismatch.label : '') + '.');
  if (channel !== 'stable') throw incompatible();

  const index = history.findLastIndex((release,index)=>release.commit!==next &&
    (release.databaseBackup?.from===next || history[index-1]?.commit===next));
  const departure = history[index], prior = history[index-1];
  const snapshot = departure?.databaseBackup ?? (departure && prior?.commit===next ? legacyReleaseBackup(prior,departure,states) : undefined);
  const record = departure ? `#${index+1} at ${diagnosticCommit(departure.commit)}` : 'unavailable';
  print(`Rollback history record ${record}, snapshot from ${diagnosticCommit(snapshot?.from)}`);
  if (snapshot?.from !== next || !snapshot.files.some(file=>file.present)) {
    if (target?.databases) throw incompatible();
    throw Error('Cannot downgrade to this stable release. It has no recorded schemas and no verified upgrade backup.');
  }
  // A stale target schema can be overridden by a backup verified against the running release's record.
  const recordedDeparture = departure === history.at(-1) && departure.commit === previous && departure.databaseBackup === snapshot;
  const upgradedFrom130 = recordedDeparture && target?.version === '1.3.0' && departure.previous === target.id;
  const backedUp = new Map(snapshot.files.map(file=>[file.path,file]));
  const restore = [];
  let changed = false;
  for (const {path,label} of files) {
    const id = pathKey(path), schema = current.get(id);
    const recorded = backedUp.get(id);
    const present = recorded?.present;
    if (present === undefined && schema === undefined && !expected.has(id)) continue;
    const saved = releaseBackupPath(path,snapshot.stamp);
    const backup = present ? saved : undefined;
    const unverified = 'Cannot downgrade. There is no verified upgrade backup for '+label+'.';
    let savedSchema;
    if (backup) {
      try {
        if (lstatSync(backup,{throwIfNoEntry:false})?.isFile())
          savedSchema = releaseDatabaseSchema(backup,{checkIntegrity:true,copied:true});
      }
      catch (error) {
        throw Error(unverified+' The SQLite integrity check failed.',{cause:error});
      } finally {
        print(`Rollback backup ${label}, declared schema hash ${recorded.schema ?? 'absent (legacy backup)'}, computed schema hash ${savedSchema ?? 'unavailable'}`);
      }
      if (savedSchema === undefined) throw Error(unverified);
      if (recorded.schema !== undefined && savedSchema !== recorded.schema)
        throw Error(unverified+' The backup schema hash does not match the declared hash.');
    }
    if (present === undefined) throw Error(unverified);
    // The 1.3.0 updater recorded backup presence only. Recognize its finished watcher schema
    // when the stable record captured the empty queue. The backup has already passed integrity_check.
    const verifiedLegacyWatcher = upgradedFrom130 && basename(path) === 'queue.sqlite' &&
      expected.get(id) === emptySchema && recorded?.schema === undefined && savedSchema === stable130WatcherSchema;
    if (expected.has(id) && savedSchema !== expected.get(id) && !verifiedLegacyWatcher &&
        !(backup && recordedDeparture && savedSchema === recorded.schema))
      throw Error('Cannot downgrade. There is no upgrade backup matching the recorded schema for '+label+'.');
    changed ||= savedSchema !== schema;
    if (backup || schema !== undefined) restore.push({path,label,backup,savedSchema,backupDirectory:dirname(saved)});
  }
  return changed ? restore : [];
}

export async function activate(root, target, {
  force = false, defaultState = process.env.CRUCIBLE_DEFAULT_STATE ?? factoryHome(process.env.LOCALAPPDATA ?? '.'), states = [],
  dashboardPort = DEFAULT_PORT,
  git = args => run(installedGit(root), args, { cwd: root, timeout: 30_000, env: {...process.env, GIT_OPTIONAL_LOCKS: '0'} }),
  inspect = () => inspectActivationProcesses(root, inspectProcesses(), defaultState,
    [defaultState, ...states, ...legacyCheckoutStates(root)]),
  running = runningGoals,
  dashboardListeners = readDashboardListeners, listenerCommand, probePort,
  checkCredentials = checkActivationCredentials, beforeStop, selection,
  stop = ({ pid, identity }) => stopOwnedProcess(pid, identity),
  restartWorker,
  npm = (args, cwd) => {
    const executable = process.env.npm_execpath ?? bundledNpmCli();
    checked(run(process.execPath, [executable, '--prefix', cwd, ...args], { cwd, stdio: 'inherit' }), 'npm ' + args.join(' '));
  },
  smoke = () => smokeTest(root), dashboard = (state, port) => startDashboard(root, state, port),
  print = console.log, now = () => new Date(), skillEnvironment = process.env,
} = {}) {
  const selectedStates = [defaultState,...states];
  checkReleaseLocations(root,[...selectedStates,...legacyCheckoutStates(root)]);
  const previous = cleanRelease(git);
  if (selection && selection.expectedHead !== previous) throw Error('The installed release changed during update. Retry update.');
  const next = checked(git(['rev-parse', '--verify', '--end-of-options', target + '^{commit}']), 'git rev-parse target');
  const switching = selection && selection.previousChannel !== selection.channel;
  const ancestry = git(['merge-base', '--is-ancestor', previous, next]);
  // A target that contains the installed commit is never a downgrade, whatever the version labels say (#871).
  const goingBack = selection?.previousVersion && releaseVersion(selection.previousVersion) &&
    compareReleaseVersions(selection.version, selection.previousVersion) < 0 && ancestry.status !== 0;
  const rollbackDiagnostics = new Set();
  const printRollback = line => {
    if (!rollbackDiagnostics.has(line)) {
      rollbackDiagnostics.add(line);
      print(line);
    }
  };
  if ((switching || goingBack) && force) throw Error('Drain running goals and close Orchestrators before switching or downgrading.');
  const changingHistory = ancestry.status === 1 && switching;
  if (ancestry.status === 1 && !changingHistory) throw Error('The target is not a fast-forward from main.');
  if (!changingHistory) checked(ancestry, 'git merge-base');

  let processes = await inspectActivationPort(dashboardPort, inspect, {listeners:dashboardListeners, listenerCommand, probePort});
  checkReleaseLocations(root,processes.map(process=>process.state));
  checkCredentials(defaultState, processes);
  const factory = join(root, '.factory');
  mkdirSync(factory, { recursive: true });
  if (key(factory) !== join(key(root), '.factory')) throw Error('Activation scratch must be inside this checkout.');
  const lock = activationMarker(root);
  const startupGate = await lockInstallationStartup(root);
  const stateLock = releaseLock(defaultState);
  let heldStateLock = false;
  try {
    mkdirSync(defaultState, { recursive: true });
    mkdirSync(stateLock);
    heldStateLock = true;
    const identity = processIdentity(process.pid);
    if (!identity) throw Error('Could not verify the activating process identity.');
    writeFileSync(lock, JSON.stringify({ pid: process.pid, identity }), { flag: 'wx' });
  }
  catch (error) {
    try { if (heldStateLock) rmdirSync(stateLock); }
    finally { startupGate.close(); }
    if (error.code === 'EEXIST')
      throw Error('An activation is already in progress or needs recovery at ' + (heldStateLock ? lock : stateLock));
    throw error;
  }
  const backups = [], databaseScratch = [], stoppedDashboards = new Map(), stoppedWorkers = [];
  let scratch, step, mergeAttempted = false, keepBackups = false, keepLock = false, address, installed, failure, knownStates, databaseBackup;
  const recoveryPaths = () => [scratch,...databaseScratch].join('\n');
  const save = (path, backup, copy = false) => {
    const existed = existsSync(path);
    if (existed && copy) cpSync(path, backup, {recursive: true, preserveTimestamps: true});
    else if (existed) renameSync(path, backup);
    backups.push({path,backup,existed,copy});
  };
  try {
    // Close the admission race between the initial inventory and the activation marker.
    processes = inspect();
    const candidates = [...selectedStates,...legacyCheckoutStates(root),...processes.map(process => process.state)];
    checkReleaseLocations(root,candidates);
    knownStates = [...new Map(candidates.map(state => [key(state), state])).values()];
    const protocolSource = next === previous ? undefined : git(['show', next + ':src/store.ts']);
    const targetProtocol = next === previous ? TEMPORAL_WORKER_PROTOCOL :
      (protocolSource?.status === 0 ? /^export const TEMPORAL_WORKER_PROTOCOL\s*=\s*(\d+)\s*;/m.exec(protocolSource.stdout)?.[1] : undefined);
    const olderProtocol = Number(targetProtocol ?? 0) < TEMPORAL_WORKER_PROTOCOL;
    const goals = await running(knownStates, undefined, {uncertainStarts:true});
    for (const goal of goals) print(goal.runId ? 'Running goal ' + goal.workflowId + ' (' + goal.runId + ') in ' + goal.state :
      'Unconfirmed goal start ' + goal.workflowId + ' in ' + goal.state);
    if (goals.length) {
      const notice = olderProtocol
        ? `Cannot activate worker protocol ${targetProtocol??'unknown'} while there are running goals or unconfirmed goal starts.`
        : 'Cannot activate while goals are open or goal starts are unconfirmed.';
      const open = goals.map(goal => {
        const label = goal.title ? `"${goal.title}" (${goal.workflowId})` : goal.workflowId;
        const tickets = goal.blockedTickets?.map(ticket => ticket.url).join(', ');
        return tickets
          ? `Goal ${label} is waiting on ${tickets}. Answer or Re-check it, or close the goal with \`crucible cancel --intake ${goal.intake} --state ${quotedArgument(goal.state)}\`.`
          : `Goal ${label} in ${goal.state}`;
      });
      throw Error([notice, 'Finish or cancel these goals first.', ...open].join('\n'));
    }
    const foregrounds = processes.filter(process => process.kind === 'orchestrator');
    const name = process => process.name + ' (PID ' + process.pid + ')';
    if (foregrounds.length && olderProtocol && force)
      throw Error('Close ' + foregrounds.map(name).join(', ') + ' before activating an older worker protocol.');
    if (foregrounds.length && !force) throw Error('Close ' + foregrounds.map(name).join(', ') + ' before activating or pass --force.');
    for (const process of foregrounds) print('Warning: ' + name(process) + ' belongs to a planner chat that this release removed. Close it.');
    if (cleanRelease(git) !== previous) throw Error('The checkout changed during activation preflight.');
    checkReleaseLocations(root,knownStates);
    for (const state of knownStates) moveLegacyReleaseBackups(state);
    if (goingBack) {
      printRollback(`Rollback activator scripts/activate.mjs at ${diagnosticCommit(installedCommit(installation))}, ` +
        `installed departure ${diagnosticCommit(previous)}, target ${diagnosticCommit(next)}`);
    }
    const restoreApproved = goingBack && checkStateCompatibility(defaultState,previous,next,knownStates,selection.channel,printRollback).length > 0;
    if (restoreApproved) {
      const notice = 'Returning to stable requires restoring the upgrade backup. Work done since the upgrade will be lost.';
      if (!await selection.confirmRestore?.(notice+' Restore the backup and continue? [no]'))
        throw Error('Downgrade cancelled. '+notice);
    }
    const snapshot = await beforeStop?.();
    checkReleaseLocations(root,knownStates);
    if (snapshot?.from === previous) databaseBackup = snapshot;
    scratch = mkdtempSync(join(factory, 'activate-'));
    step = 'process stop';
    for (const process of processes) {
      if (process.kind === 'orchestrator') continue;
      const file=join(process.state,'factory.sqlite');
      const worker=process.kind==='worker';
      if (worker && !workerLogger(process.state)('stop-request',{pid:process.pid,identity:process.identity,reason:'activation',
        detail:'Stopped by crucible update'+(selection?.version?' to '+selection.version:'')+'.'}))
        throw Error('Could not record the Crucible worker stop request for ' + process.state);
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
      if (process.kind === 'dashboard' && outcome !== 'absent') stoppedDashboards.set(key(process.state),process.state);
      if (worker && outcome === 'stopped') stoppedWorkers.push(process);
    }
    if (goingBack) {
      step = 'state compatibility check';
      const restore = checkStateCompatibility(defaultState,previous,next,knownStates,selection.channel,printRollback);
      if (restore.length && !restoreApproved) throw Error('The state changed during activation. Retry downgrade to review the backup.');
      step = 'database restore';
      for (const {path} of restore) await refuseHeld(['', '-wal', '-shm', '-journal'].map(suffix => path + suffix));
      for (const {path,label,backup,savedSchema,backupDirectory} of restore) {
        mkdirSync(backupDirectory,{recursive:true});
        const directory = mkdtempSync(join(backupDirectory,'restore-'));
        databaseScratch.push(directory);
        const restored = join(directory,'restored.sqlite');
        if (backup) {
          copyFileSync(backup, restored);
          if (releaseDatabaseSchema(restored,{checkIntegrity:true,copied:true}) !== savedSchema)
            throw Error('The saved database schema for '+label+' changed during the restore.');
        }
        for (const suffix of ['', '-wal', '-shm', '-journal']) save(path+suffix,join(directory,'previous.sqlite'+suffix));
        if (backup) renameSync(restored,path);
      }
    }

    step = changingHistory ? 'git channel switch' : 'git fast-forward';
    mergeAttempted = true;
    if (changingHistory) checked(git(['checkout', '--no-overwrite-ignore', '-B', releaseBranch, next]), 'git checkout');
    else checked(git(['merge', '--ff-only', next]), 'git merge');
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
    await refuseHeld([join(root,'node_modules')]);
    save(join(root,'node_modules'),join(scratch,'node_modules'));
    renameSync(join(staging, 'node_modules'), join(root, 'node_modules'));
    step = 'npm run build';
    // The hooks of agents that are still at work run from dist/, so it stays there while the new one is built.
    save(join(root,'dist'),join(scratch,'dist'),true);
    npm(['run', 'build'], root);
    step = 'smoke test';
    smoke();
    step = 'dashboard';
    address = await dashboard(defaultState, dashboardPort);
    step = undefined;
  } catch (error) {
    if (!step) throw error;
    failure = step + ' failed. ' + error.message;
    try {
      if (mergeAttempted) {
        const head = cleanRelease(git);
        if (head !== previous && head !== next) throw Error('The release branch moved during activation.');
        if (head !== previous) {
          if (changingHistory) checked(git(['checkout', '--no-overwrite-ignore', '-B', releaseBranch, previous]), 'git checkout');
          else checked(git(['reset', '--keep', previous]), 'git reset --keep');
        }
        if (cleanRelease(git) !== previous) throw Error('The previous release could not be verified.');
      }
      for (const { path, backup, existed, copy } of backups.reverse()) {
        if (existed && copy) { restoreFiles(backup, path, join(path, '.replaced')); continue; }
        if (existsSync(path)) renameSync(path, backup + '.failed');
        if (existed) renameSync(backup, path);
      }
    } catch (rollback) {
      keepBackups = true;
      keepLock = true;
      throw Object.assign(Error(failure + ' Rollback needs attention at ' + recoveryPaths() + '. ' + rollback.message, {cause:rollback}),
        {recoveryRequired:true});
    }
  } finally {
    try { if (!keepLock) unlinkSync(lock); }
    finally { startupGate.close(); }
    if (!keepLock && !scratch) rmdirSync(stateLock);
  }
  try {
    const restartErrors = [];
    const restart = restartWorker ?? (worker => restartInstallationWorkerInChild(root, worker));
    for (const stoppedWorker of stoppedWorkers) {
      try { await restart(stoppedWorker); }
      catch (error) { restartErrors.push(workerRestartFailure(root, stoppedWorker, error)); }
    }
    const restarted = stoppedWorkers.length - restartErrors.length;
    for (const [stateKey,state] of stoppedDashboards) {
      if (!failure && stateKey === key(defaultState)) continue;
      try { await dashboard(state); }
      catch (restart) {
        restartErrors.push(`The ${failure ? 'previous dashboard' : 'dashboard'} in ${state} could not restart. ${restart.message}`);
      }
    }
    if (failure) {
      print(`Activation failed. The previous release was preserved. Restarted ${restarted} stopped worker(s).`);
      failure += ' The previous release was preserved. If a worker is still down, use a retained intake for its state and run ' +
        workerStartCommand('<directory>') + '.';
    } else {
      const version=selection?.version ?? readPackageVersion(root);
      let databases;
      try { databases = activatedReleaseDatabaseManifest(root,knownStates); }
      catch (error) { restartErrors.push('The installed database schemas could not be recorded. '+error.message); }
      const release = recordRelease(defaultState, {version, channel:selection?.channel, updatedFrom:selection?.previousVersion, databases,databaseBackup,
        commit:next, now, print, changes:prior=>{
        for (const base of new Set([prior?.commit, previous].filter(Boolean))) {
          try {
            const subjects = checked(git(['log', '-10', '--format=%s', base + '..' + next]), 'git log');
            return subjects.split(/\r?\n/).filter(Boolean);
          } catch { /* The prior release may be from another checkout. */ }
        }
        return [];
      }});
      installed = formatVersion(version, next, release?.activatedAt);
      if (selection && !release) restartErrors.push('The installed release channel could not be recorded. Retry update after repairing release history.');
    }
    if (restartErrors.length) {
      keepBackups = true;
      throw Object.assign(Error([failure ?? `${installed} is installed.`, ...restartErrors,
        `Activation recovery files are retained at ${recoveryPaths()}.`].join('\n')), {recoveryRequired:true});
    }
    if (failure) throw Error(failure);
    // Update refreshes copies itself so it also works with older activators.
    if (!selection) {
      refreshInstalledSuperagentSkills(root, skillEnvironment, print);
      refreshCouncilView(root, skillEnvironment, print);
    }
    print('Activated ' + installed);
    let delivery;
    try { delivery=hasSmokeDelivery(next,defaultState)?'delivery recorded':'no delivery recorded'; }
    catch { delivery='record unreadable'; }
    print('Release smoke for '+next+' · '+delivery);
    print('Dashboard ' + address);
  } finally {
    try {
      if (!keepBackups) {
        for (const directory of [scratch,...databaseScratch]) {
          if (!directory) continue;
          try { rmSync(directory, { recursive: true, force: true }); }
          catch (error) { print('Warning: activation scratch remains at ' + directory + '. ' + error.message); }
        }
      }
    }
    finally {
      try { rmdirSync(stateLock); }
      catch(error) { print('Warning: release history lock remains at ' + stateLock + '. ' + error.message); }
    }
  }
}

if (process.argv[1] && key(process.argv[1]) === key(fileURLToPath(import.meta.url))) {
  try {
    const { values, positionals: [target, ...surplus] } = parseArgs({
      allowPositionals: true, options: { force: { type: 'boolean' }, state: { type: 'string', multiple: true } },
    });
    const profile = readInstallation(installation);
    const states = [...knownInstallationStates(installation), ...(stateOverride() ? [resolve(stateOverride())] : [])];
    for (const state of values.state ?? []) states.push(resolve(state));
    if (!target || surplus.length) throw Error('Usage: npm run activate -- <commit-or-branch> [--force] [--state <directory>]...');
    const linux = process.platform === 'linux';
    if ((process.platform !== 'win32' && !linux) || key(process.cwd()) !== key(installation))
      throw Error('Run activation from the ' + (linux ? '' : 'Windows ') + 'installation checkout.');
    if (profile) {
      applyInstallationEnvironment(profile);
      const {checkUpdateCommandLinks,createInstallerSystem} = await import('../src/install/installer-system.ts');
      checkUpdateCommandLinks(createInstallerSystem({}), profile);
    }
    await activate(installation, target, { force: values.force, states, dashboardPort: profile?.answers.Q9.port });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
