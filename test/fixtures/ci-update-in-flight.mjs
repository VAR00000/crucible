import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {command, installRelease, prepareHerdrCore, prepareWorkspace, releasePlan, requireActionsRunner, timing, workspace} from './ci-release-upgrade.mjs';
import {findingsLedger, legProject, newerRelease, protocolChange, readRoles, settled, withoutAgentBinding, workersByRole, writeLegResult} from './ci-windows-legs.mjs';
import {sourceModule} from './source-module.mjs';

/*
 * CI leg of #909: crucible update with a goal in flight on the previous release. Public #13, #24, #51 and #64 came from updates over
 * a live install, and the other upgrade scenarios never have a goal running.
 *
 *   1. Install the newest published release (stable or canary) with its own setup, as the upgrade job's scenarios do.
 *   2. Start a Temporal dev server and that release's worker, with scripted models (ci-scripted-worker.mjs), and start a goal
 *      through that release's own CLI: `crucible intake`, then `crucible delegate`. Its Developer is working.
 *   3. `crucible update` to the candidate with the previous release's own updater while the goal runs. The updater itself finds the
 *      previous worker (the recorded owner of the state), stops it, prints "Running goals continue on ..." and calls its restart.
 *   4. Only the restart is stubbed (CI has no Herdr to launch a worker): ci-release-upgrade.mjs --installed update starts the candidate's
 *      scripted worker detached. The goal must still run with the same workflow id and run id, then deliver, and the Developer and
 *      Verifier that finish it must be the candidate worker's roles.
 *
 * After every step the stuck-state oracle (test/temporal/stuck-state-oracle.mjs) reads what the owner reads: the dashboard snapshot and
 * the store of the install in its current release, in a child process so that the updated code is the code that answers. The oracle
 * runs with `events: []`, so only its snapshot and store rules apply, not the ones that read the watcher event log; it is partial coverage.
 * If the candidate bumps TEMPORAL_WORKER_PROTOCOL the updater refuses to carry goals over by design, and the leg prints SKIP and why.
 */

const minute = 60_000;
const dashboardPort = 18241;

/** The probe: what the owner reads from this install, printed as one JSON line. Runs as its own process per read. */
async function probe(checkout, state) {
  const at = name => import(pathToFileURL(sourceModule(join(checkout, 'src'), name)).href);
  const {DashboardData} = await at('dashboard-data.ts');
  const {FactoryStore} = await at('store.ts');
  const data = new DashboardData(state, 'http://127.0.0.1/');
  try {
    const view = await data.refresh();
    const store = new FactoryStore(join(state, 'factory.sqlite'), {readOnly: true});
    try { console.log('PROBE '+JSON.stringify({view, intakes: store.intakes(), projects: store.projects()})); }
    finally { store.close(); }
  } finally { data.close(); }
  return 0;
}

function startWorker(at, checkout, address, namespace, control, label) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./ci-scripted-worker.mjs', import.meta.url)), checkout, at.state, address,
    namespace, control, label], {cwd: checkout, env: at.env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true});
  const exited = new Promise(resolve => child.once('exit', resolve));
  const ready = new Promise((resolve, reject) => {
    let text = '';
    child.stdout.on('data', chunk => {
      text += chunk;
      process.stdout.write('WORKER '+label+' | '+chunk);
      if (text.includes('"ready":true')) resolve();
    });
    child.once('exit', code => reject(Error(`The ${label} worker exited (${code}) before it was ready`)));
  });
  return {
    exited,
    ready: Promise.race([ready, delay(3 * minute).then(() => { throw Error(`The ${label} worker was not ready in 3 minutes`); })]),
    // Closing stdin asks the worker to stop as an update's stop request does; its runner record is released on the way out.
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.stdin.end();
      const timeout = delay(60_000).then(() => 'timeout');
      if (await Promise.race([exited, timeout]) === 'timeout') child.kill();
      await exited;
    },
  };
}

/** Waits until the process that the detached restart started has printed its ready line, and returns the line. */
async function restartedWorker(control, label) {
  const file = join(control, label+'-worker.log');
  for (const deadline = Date.now() + 3 * minute; Date.now() < deadline; await delay(1_000)) {
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const line = text.split(/\r?\n/).find(row => row.includes('"ready":true'));
    if (line) return JSON.parse(line);
  }
  throw Error(`The updater did not restart a worker (no ${label} worker reported ready in 3 minutes): the previous release's update may not call restartWorker`);
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

/**
 * Runs a goal on `previous` (an install as installRelease returns it, or the linux-install job's), updates it to `plan.candidate` with
 * the running release's updater while the Developer works, and requires the candidate's worker to deliver it. Stops both workers.
 */
export async function carryGoalAcrossUpdate({previous, plan, temporal, scratch, control, herdrCore, project = legProject(process.execPath)}) {
  const {stuckStates} = await import('../temporal/stuck-state-oracle.mjs');
  const {checkout: install, state: home} = previous;
  let worker, candidateWorker;
  try {
    const ledger = findingsLedger();
    /** One oracle read in the install's current release; findings count only when still there after the grace. */
    const read = () => {
      const output = command(process.execPath, [fileURLToPath(import.meta.url), '--probe', install, home], {cwd: install, env: previous.env});
      return JSON.parse(output.slice(output.lastIndexOf('PROBE ') + 'PROBE '.length));
    };
    const goalOf = (view, id) => [...view.needsYou, ...view.running, ...view.drafts, ...view.history].find(goal => goal.id === id);
    const checkpoint = async (step, goal) => {
      let snapshot;
      const problems = await settled(async () => {
        snapshot = read();
        return stuckStates({view: snapshot.view, store: {intakes: () => snapshot.intakes, projects: () => snapshot.projects}, events: []});
      });
      ledger.add(step, problems);
      console.log(`ORACLE | ${step} | ${problems.length ? problems.join('; ') : 'clean'}`);
      return goal ? goalOf(snapshot.view, goal) : undefined;
    };
    const waitFor = async (label, check, timeoutMs = 5 * minute) => {
      for (const deadline = Date.now() + timeoutMs; ; await delay(2_000)) {
        const value = await check();
        if (value) return value;
        assert.ok(Date.now() < deadline, 'Timed out waiting for '+label);
      }
    };

    const version = JSON.parse(previous.cli(['version', '--json'], true));
    assert.equal(version.commit, previous.base, 'The install must be the previous release');
    await checkpoint('previous release installed');

    // A project whose only check is `node -v`, and one scripted planning reply that settles the plan, as the production scenarios do.
    const repo = join(scratch, 'project');
    const gitAt = (...args) => command('git', ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.invalid', ...args], {cwd: repo});
    mkdirSync(repo);
    gitAt('init', '--quiet', '--initial-branch=main');
    const config = join(repo, 'crucible.json');
    writeFileSync(config, JSON.stringify(project));
    gitAt('add', 'crucible.json');
    gitAt('commit', '--quiet', '-m', 'Configure Crucible');
    const request = join(scratch, 'request.txt');
    writeFileSync(request, 'Add a file naming the worker that delivers it.');
    const outcome = 'Add the delivery marker';
    mkdirSync(join(control, 'replies'), {recursive: true});
    writeFileSync(join(control, 'replies', '001.json'), JSON.stringify({
      message: 'Plan settled; waiting for your go. Reply "start" to start it.', notes: 'One marker file.',
      brief: {outcome, acceptance: ['The marker exists'], dependencies: []}, ready: true, start: false, ownerPending: true}));

    // The goal's required check and its delivery run for real, through Herdr Core: the worker, the CLI and the worker the updater
    // restarts all get the pinned test build. It is a launch setting, so it is set before the first worker claims the runner (#1008).
    previous.env.HERDR_CORE_PATH = herdrCore;
    worker = startWorker(previous, install, temporal.address, temporal.namespace, control, 'previous');
    await worker.ready;
    // The runner has no agent CLI: the request and its start run without the Codex binding setup recorded (#1008).
    const open = withoutAgentBinding(previous.configPath, () => {
      previous.cli(['intake', config, request, '--json'], false, 'previous intake');
      const opened = read().intakes.at(-1);
      assert.ok(opened, 'The previous release recorded no request');
      previous.cli(['delegate', opened.id, String(opened.revision)], false, 'previous delegate');
      return opened;
    });
    const goal = open.id;
    await waitFor('the goal to run its Developer on the previous release', () =>
      readRoles(control).some(row => row.role === 'developer' && row.phase === 'started' && row.label === 'previous'));
    const running = await checkpoint('goal running on the previous release', goal);
    assert.equal(running?.state, 'running', 'The goal must be running before the update: '+JSON.stringify(running));
    const admitted = read().intakes.find(item => item.id === goal)?.temporalAdmission;
    assert.ok(admitted?.workflowId && admitted.runId, 'The running goal must hold a Temporal workflow and run: '+JSON.stringify(admitted));

    // The update. The previous release's own updater finds the live worker, stops it and carries the goal over; only its restart is the fixture's.
    Object.assign(previous.env, {CI_UPGRADE_RESTART_WORKER: JSON.stringify({script: fileURLToPath(new URL('./ci-scripted-worker.mjs', import.meta.url)),
      control, label: 'candidate', address: temporal.address, namespace: temporal.namespace})});
    const updateStarted = performance.now();
    const printed = previous.fixture('update', 'update with a goal in flight', plan.candidate.tag, '--channel', 'canary');
    timing('update with a goal in flight', updateStarted);
    assert.match(printed, /Running goals continue on /, 'update must say the running goal continues on the candidate');
    assert.equal(await Promise.race([worker.exited.then(() => 'stopped'), delay(30_000).then(() => 'running')]), 'stopped',
      'The updater must stop the previous release\'s worker');
    const updated = JSON.parse(previous.cli(['version', '--json'], true));
    assert.equal(updated.commit, plan.commit, 'The update must reach the candidate commit');
    candidateWorker = await restartedWorker(control, 'candidate');
    const afterUpdate = await checkpoint('after the update, candidate worker up', goal);
    assert.ok(afterUpdate && !['delivered', 'stopped', 'finished'].includes(afterUpdate.state),
      'The goal must continue after the update: '+JSON.stringify(afterUpdate));

    // The goal now finishes, and only the candidate's worker may be the one that finishes it.
    writeFileSync(join(control, 'finish'), 'finish\n');
    await waitFor('the goal to deliver on the candidate', async () => {
      const shown = goalOf(read().view, goal);
      return shown?.state === 'delivered' || undefined;
    });
    await checkpoint('goal delivered on the candidate', goal);
    const roles = readRoles(control);
    const finished = roles.filter(row => row.goal === goal && row.phase === 'finished');
    assert.ok(finished.some(row => row.role === 'developer'), 'The Developer must finish: '+workersByRole(roles, goal));
    assert.ok(finished.every(row => row.label === 'candidate'), 'Only the candidate worker may deliver: '+workersByRole(roles, goal));
    assert.ok(gitAt('ls-tree', '-r', '--name-only', 'main').split(/\r?\n/).includes('delivered-by-candidate.txt'), 'The delivery is on the target branch');
    // The same workflow and run carried across the update, not a restarted goal.
    const after = read().intakes.find(item => item.id === goal)?.temporalAdmission;
    assert.deepEqual([after?.workflowId, after?.runId], [admitted.workflowId, admitted.runId], 'The goal must keep its workflow id and run id across the update');
    ledger.assertClean();
  } finally {
    await worker?.stop();
    // Written unconditionally: the updater's detached restart may have started a worker this run never saw ready.
    writeFileSync(join(control, 'stop-candidate'), 'stop\n');
    if (candidateWorker) {
      for (const deadline = Date.now() + 60_000; alive(candidateWorker.pid) && Date.now() < deadline;) await delay(500);
      if (alive(candidateWorker.pid)) process.kill(candidateWorker.pid);
    }
  }
}

async function run() {
  requireActionsRunner();
  const started = performance.now();
  const plan = await releasePlan();
  const {compareReleaseVersions} = await import('../../src/contracts/release-version.ts');
  const previousTag = newerRelease(plan.stable, plan.canary, compareReleaseVersions);
  console.log(`Previous release ${previousTag}; candidate ${plan.candidate.tag} at ${plan.commit}`);
  // The leg runs the candidate's workspace code (the Temporal service fixture, the oracle) and needs its dependencies and the Temporal CLI.
  prepareWorkspace();
  const herdrCore = prepareHerdrCore();
  const {service} = await import('../temporal/service.mjs');
  const {installedWorkerProtocol, workerProtocol} = await import('../../src/install/update-carry-over.ts');

  // The candidate's protocol must be readable (protocolChange throws otherwise). The previous release's comes from its tag when the
  // workspace holds it, which skips the whole install on a bump; otherwise the install is read once it exists.
  const candidateProtocol = workerProtocol(readFileSync(join(workspace, 'src', 'store.ts'), 'utf8'));
  let previousProtocol;
  try { previousProtocol = workerProtocol(command('git', ['show', 'refs/tags/'+previousTag+':src/store.ts'], {cwd: workspace})); } catch { /* not fetched here */ }
  const early = previousProtocol === undefined ? undefined : protocolChange(previousProtocol, candidateProtocol);
  if (early) {
    console.log('SKIP | update with a goal in flight: '+early);
    return 'skipped: '+early;
  }

  const scratch = mkdtempSync(join(process.env.LOCALAPPDATA, 'Temp', 'crucible-in-flight-'));
  const control = join(scratch, 'control');
  mkdirSync(control, {recursive: true});
  // The Temporal service comes first: the release's setup records its address as Q3, the installed CLI applies that record over the
  // environment, and the worker must be bound to the same runtime or the CLI refuses it as a different one.
  const temporal = await service(scratch);
  let previous;
  try {
    previous = await installRelease(scratch, previousTag, plan.candidate, plan.commit, {temporal, port: dashboardPort});
    const bumped = protocolChange(previousProtocol ?? installedWorkerProtocol(previous.checkout), candidateProtocol);
    if (bumped) {
      console.log('SKIP | update with a goal in flight: '+bumped);
      return 'skipped: '+bumped;
    }
    await carryGoalAcrossUpdate({previous, plan, temporal, scratch, control, herdrCore});
  } finally {
    try { previous?.shutdown(); } finally { await temporal.close(); }
  }
  timing('update in flight', started);
  return 'passed';
}

export async function main() {
  const [mode, checkout, state] = process.argv.slice(2);
  if (mode === '--probe') return probe(checkout, state);
  const results = process.env.RUNNER_TEMP;
  let status;
  const record = process.env.GITHUB_ACTIONS === 'true' ? results : undefined;
  try { status = await run(); }
  catch (error) {
    // The leg is informational (continue-on-error): record why for the final report, then fail the step as usual.
    if (record) writeLegResult(record, 'update-in-flight', 'failed', String(error.message ?? error).split(/\r?\n/)[0]);
    throw error;
  }
  if (record) writeLegResult(record, 'update-in-flight', status === 'passed' ? 'passed' : 'skipped', status === 'passed' ? '' : status.replace(/^skipped: /, ''));
  return 0;
}

if (import.meta.main) process.exitCode = await main();
