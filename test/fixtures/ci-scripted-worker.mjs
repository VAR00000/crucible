import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {basename, dirname, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {sourceModule} from './source-module.mjs';

/*
 * A Factory worker whose models are scripted, run from one installed checkout (a published release, or the candidate after the
 * update): `node ci-scripted-worker.mjs <checkout> <state> <address> <namespace> <control directory> <label>`.
 *
 * It claims the Factory runner the way src/temporal/run-worker.mjs does (the same owner record, native environment and Temporal
 * binding), so the installed CLI of that release finds a live worker and sends its planning turns and goals here, and it runs the
 * checkout's own workflows and activities. Only executeInvocation differs, as in test/temporal/prod-harness.mjs: planning turns
 * answer from `<control>/replies/*.json` in name order, a Developer works until `<control>/finish` exists and then commits one file,
 * a Verifier passes the candidate, and every other role runs for real. No model runs, and CI has no Herdr to launch a real worker.
 * `<control>/roles.jsonl` records each role with the label, which is how the update leg shows the new worker delivered the goal.
 * SIGTERM, SIGINT or a closed stdin stops it like an update stops a worker. The updater's restart starts the worker detached
 * (CI_WORKER_DETACHED=1: no stdin to watch), which stops when `<control>/stop-<label>` appears instead.
 */

const [checkout, state, address, namespace, control, label] = process.argv.slice(2);
if (!label) throw Error('Usage: ci-scripted-worker.mjs <checkout> <state> <address> <namespace> <control directory> <label>');
const at = name => import(pathToFileURL(sourceModule(join(checkout, 'src'), name)).href);
const installed = createRequire(join(checkout, 'package.json'));
// Activities must see the same module instance as the checkout's own code, or Context.current() has no context.
const {Context, ApplicationFailure} = await import(pathToFileURL(installed.resolve('@temporalio/activity')).href);
// The installed CLI applies its installation record to its environment (CRUCIBLE_CONFIG, the dashboard state and port, the Temporal
// UI) before it compares launch settings with the worker's. A worker that claimed the runner without them looks like one started
// from another shell: on Windows the CLI stops it and starts a real one through Herdr Core, which CI lacks (#1008).
const installationProfile = await at('installation-profile.ts');
// A plain checkout (the unit test's) has no record; an installed release always does.
const recorded = installationProfile.readInstallation(checkout);
if (recorded) installationProfile.applyInstallationEnvironment(recorded);
process.env.HERDR_TEMPORAL_ADDRESS = address;
process.env.HERDR_TEMPORAL_NAMESPACE = namespace;
process.env.HERDR_TEMPORAL_FACTORY_STATE = state;

const activities = await at('temporal/activities.mjs');
const {createFactoryWorker} = await at('temporal/create-worker.mjs');
const {connectTemporalWorker} = await at('temporal/worker-connection.mjs');
const {FactoryStore} = await at('store.ts');
const {stateTaskQueue} = await at('worker-queue.ts');
const {canonicalPath} = await at('path-identity.ts');
const {workerInstallation} = await at('worker-ownership.ts');
const {completeNativeLaunchEnvironment} = await at('native-launch-environment.ts');
const {readInvocationInput} = await at('invocation-input.ts');
const {suppliedAssignment} = await at('invariant-verdict.ts').catch(() => ({}));
const goalSlots = await at('temporal/goal-preparation.ts').catch(() => ({}));
const dispatchSlots = await at('temporal/triage-activities.mjs').catch(() => ({}));
const {bundleWorkflowCode} = await import(pathToFileURL(installed.resolve('@temporalio/worker')).href);

mkdirSync(join(control, 'replies'), {recursive: true});
const goalOf = directory => /[\\/]native[\\/]([^\\/]+)[\\/]/.exec(directory)?.[1];
const note = row => appendFileSync(join(control, 'roles.jsonl'), JSON.stringify({label, at: new Date().toISOString(), ...row})+'\n');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {cwd, encoding: 'utf8'}).trim();

/** The next unused scripted planning reply; a counter file keeps the order across the two workers of one run. */
function nextReply() {
  const usedFile = join(control, 'replies-used');
  const used = existsSync(usedFile) ? Number(readFileSync(usedFile, 'utf8')) : 0;
  const files = readdirSync(join(control, 'replies')).filter(name => name.endsWith('.json')).sort();
  if (used >= files.length) return undefined;
  writeFileSync(usedFile, String(used + 1));
  return readFileSync(join(control, 'replies', files[used]), 'utf8');
}

const executeInvocation = async invocation => {
  const context = Context.current();
  mkdirSync(invocation.directory, {recursive: true});
  if (basename(dirname(invocation.directory)) === 'invocations') {
    const reply = nextReply();
    if (!reply) throw ApplicationFailure.nonRetryable('No scripted planning reply is left');
    writeFileSync(join(invocation.directory, 'stdout.log'), reply);
    note({role: 'planning'});
    return {state: 'completed', directory: invocation.directory, exitCode: 0};
  }
  const role = invocation.agent?.role ?? 'check', goal = goalOf(invocation.directory);
  if (role !== 'developer' && role !== 'verifier') return activities.executeInvocation(invocation);
  writeFileSync(join(invocation.directory, 'started.json'), JSON.stringify({id: invocation.id, startedAt: new Date().toISOString()}));
  note({role, goal, phase: 'started'});
  // The goal is in flight while a role works: it ends only after the driver has updated and writes `finish`.
  while (!existsSync(join(control, 'finish'))) {
    if (context.cancellationSignal.aborted) throw context.cancellationSignal.reason ?? Error('Cancelled');
    context.heartbeat({invocation: invocation.id, directory: invocation.directory});
    await delay(500, undefined, {signal: context.cancellationSignal}).catch(() => {});
  }
  const write = (name, value) => writeFileSync(join(invocation.directory, name), typeof value === 'string' ? value : JSON.stringify(value));
  write('invocation.json', invocation);
  if (role === 'developer') {
    writeFileSync(join(invocation.cwd, 'delivered-by-'+label+'.txt'), label+'\n');
    git(invocation.cwd, 'add', '-A');
    git(invocation.cwd, 'commit', '-m', 'Delivered by the '+label+' worker');
    write('stdout.log', {message: 'Done.'});
  } else {
    const task = suppliedAssignment?.(readInvocationInput(invocation));
    const candidate = git(invocation.cwd, 'rev-parse', 'HEAD');
    write('stdout.log', invocation.finalReviewAttempt === 'single'
      ? {candidate, pass: true, findings: [], conformance: [], evidence: ['Observed the integrated change'], goalEvidence: ['The outcome is on the integrated candidate']}
      : {candidate, pass: true, findings: [], evidence: ['Observed the change'], criteria: (task?.acceptance ?? []).map(() => ({met: true, note: 'Verified'}))});
  }
  write('result.json', {id: invocation.id, completedAt: new Date().toISOString(), exitCode: 0});
  note({role, goal, phase: 'finished'});
  return {state: 'completed', directory: invocation.directory, exitCode: 0};
};

const store = new FactoryStore(join(state, 'factory.sqlite'));
// Intake commands bind the route queue of the state file, a state restart the state queue: both name the state's real path, lowercased
// on Windows. The raw path differs there (a runner's TEMP holds a short 8.3 name), and the CLI then finds the worker "bound to a
// different runtime" (#1008).
const taskQueue = stateTaskQueue(store.filename);
const binding = {address, namespace, taskQueue, identity: 'herdr-'+randomUUID()};
const releaseRunner = store.claimRunner(binding, canonicalPath(workerInstallation), {
  state: canonicalPath(state), launchEnvironment: completeNativeLaunchEnvironment(),
});
const connection = await connectTemporalWorker(address);
const bundle = {workflowBundle: await bundleWorkflowCode({workflowsPath: join(checkout, 'src', 'temporal', 'workflows.ts'),
  logger: {log() {}, trace() {}, debug() {}, info() {}, warn() {}, error() {}}})};
const options = {connection, namespace, ...bundle, identity: binding.identity,
  activities: {...activities, executeInvocation,
    ...(goalSlots.acquireGoalSlotWithSample ? {acquireGoalSlot: (manifest, owner, wait) => goalSlots.acquireGoalSlotWithSample(manifest, owner, wait,
      () => ({cores: 4, totalMemory: 16 * 2 ** 30, freeMemory: 10 * 2 ** 30, cpu: 0.2, at: Date.now()}))} : {}),
    ...(dispatchSlots.acquireDispatchSlotWithSample ? {acquireDispatchSlot: (invocation, owner, workflowId, wait) => dispatchSlots.acquireDispatchSlotWithSample(
      invocation, owner, workflowId, wait, () => ({cores: 4, totalMemory: 16 * 2 ** 30, freeMemory: 10 * 2 ** 30, cpu: 0.2, at: Date.now()}))} : {})}};
const worker = await createFactoryWorker({...options, taskQueue});
const stop = new AbortController();
for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => stop.abort());
if (process.env.CI_WORKER_DETACHED !== '1') {
  process.stdin.on('end', () => stop.abort());
  process.stdin.resume();
}
const stopFile = join(control, 'stop-'+label);
const stopWatch = setInterval(() => { if (existsSync(stopFile)) stop.abort(); }, 500);
console.log(JSON.stringify({ready: true, label, taskQueue, pid: process.pid}));
try {
  await worker.runUntil(new Promise(resolve => stop.signal.addEventListener('abort', resolve, {once: true})));
} finally {
  clearInterval(stopWatch);
  releaseRunner();
  store.close();
  await connection.close();
}
