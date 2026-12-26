import '../platform/local-app-data.ts';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { factoryTaskQueue } from './worker-queue.mjs';
import { stateTaskQueue } from '../runtime/worker-queue.ts';
import { windowsLongPathWarning } from '../platform/windows-long-paths.ts';
import { activationInProgress, assertWorkerOwner, lockInstallationStartup, workerInstallation } from '../worker-ownership.ts';
import { canonicalPath, samePath } from '../platform/path-identity.ts';
import { watchWorkerExit, workerEvents, workerLogger, workerTerminalExit } from '../runtime/worker-log.ts';
import { errorStack } from '../platform/dashboard-log.ts';
import { pruneDeadCheckOwners } from '../checks/check-owner-records.ts';
import { pruneDeadLinuxRecords } from '../platform/linux-job.ts';
import { codeIdentity } from '../dashboard-launch.ts';
import { completeNativeLaunchEnvironment } from '../platform/native-launch-environment.ts';

if (process.platform !== 'win32' && process.platform !== 'linux') throw new Error('Crucible worker ownership requires native Windows or Linux');
const [state, intake, selectedAddress, selectedNamespace, mode] = process.argv.slice(2);
if (!state || intake===undefined || (!intake && (!selectedAddress || !selectedNamespace)))
  throw new Error('Temporal worker needs the Crucible state directory and an intake or explicit runtime');
const address = selectedAddress ?? process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
const namespace = selectedNamespace ?? process.env.HERDR_TEMPORAL_NAMESPACE ?? 'default';
process.env.HERDR_TEMPORAL_ADDRESS=address;
process.env.HERDR_TEMPORAL_NAMESPACE=namespace;
// Activities rebind captured role invocations to this state's current startup backend selection.
process.env.HERDR_TEMPORAL_FACTORY_STATE=state;
const controller = new AbortController();
const log = workerLogger(state);
const supervisorIdentity = process.env.CRUCIBLE_WORKER_SUPERVISOR;
delete process.env.CRUCIBLE_WORKER_SUPERVISOR;
const supervised = supervisorIdentity !== undefined;
let store, releaseRunner, startupGate, owner, signal, reason, detail;
const releaseStartup=()=>{startupGate?.close();startupGate=undefined;};
const stopSignals = ['SIGINT','SIGTERM','SIGHUP'];
const stop = name => {
  if (controller.signal.aborted) return;
  signal = name;
  reason = activationInProgress() ? 'activation' : name === 'SIGHUP' ? 'parent terminal gone' : 'requested stop';
  if(owner) log('stop-request',{pid:process.pid,identity:owner.identity,reason});
  controller.abort();
};
for (const name of stopSignals) process.on(name, () => stop(name));
if (supervised) {
  process.on('message', name => { if (stopSignals.includes(name)) stop(name); });
  process.once('disconnect', () => stop('SIGHUP'));
  // The runtime's work determines the worker lifetime, including when its event loop drains.
  process.channel?.unref();
  if (!process.connected) stop('SIGHUP');
}
process.once('uncaughtExceptionMonitor',error=>{reason='crash';detail=errorStack(error);});
process.once('exit',code=>log(supervised?'exit-report':'exit',{pid:process.pid,identity:owner?.identity,terminal:process.env.HC_TERMINAL_ID,code:code>>>0,signal:signal??null,
  reason:reason??(code===0?'event loop drained':workerTerminalExit({exit_code:code>>>0}).reason),detail,
  peakWorkingSetBytes:process.resourceUsage().maxRSS*1024,
  uptimeMs:Math.round(process.uptime()*1000),stopRequested:!!signal||!!owner&&workerEvents(state).some(event=>
    event.event==='stop-request'&&event.pid===process.pid&&event.identity===owner.identity)}));
try {
  if (activationInProgress()) throw Error('Crucible activation is in progress');
  startupGate=await lockInstallationStartup();
  if (activationInProgress()) throw Error('Crucible activation is in progress');
  controller.signal.throwIfAborted();
  const warning = windowsLongPathWarning();
  if (warning) console.warn(warning);
  const { FactoryStore } = await import('../store.ts');
  store = new FactoryStore(join(state, 'factory.sqlite'));
  const route = intake ? store.temporalRouteForIntake(intake) : undefined;
  if (intake && (!route || !samePath(route.state,store.filename))) throw new Error('Temporal worker needs a selected repository route in this state');
  const taskQueue = route ? factoryTaskQueue(route.state) : stateTaskQueue(store.filename);
  const binding = { address, namespace, taskQueue, identity: 'herdr-' + randomUUID() };
  // The dashboard launches chat from the installation that owns the Worker.
  const previous = store.runnerOwner();
  if (previous?.temporal && previous.installation) assertWorkerOwner(state,previous);
  if (activationInProgress()) throw Error('Crucible activation is in progress');
  releaseRunner = store.claimRunner(binding, canonicalPath(workerInstallation), {
    state:canonicalPath(state),terminal:process.env.HC_TERMINAL_ID,launchEnvironment:completeNativeLaunchEnvironment(),
  });
  owner = store.runnerOwner();
  log('start',{pid:process.pid,identity:owner.identity,terminal:process.env.HC_TERMINAL_ID,protocol:owner.protocol,build:codeIdentity(),
    supervisorPid:supervised?process.ppid:undefined,supervisorIdentity});
  if (!supervised) await watchWorkerExit(state,process.pid,owner.identity);
  // A power-off leaves the owner records of the checks it killed; their owners and jobs are gone, so no check waits on them (#live run).
  try {
    const pruned = pruneDeadCheckOwners();
    if (pruned.length) log('check-owners-pruned',{pid:process.pid,detail:pruned.join(', ')});
  } catch (error) { log('check-owners-prune-failed',{pid:process.pid,detail:String(error)}); }
  try { pruneDeadLinuxRecords(); }
  catch (error) { log('linux-records-prune-failed',{pid:process.pid,detail:String(error)}); }
  if (activationInProgress()) throw Error('Crucible activation is in progress');
  // The dashboard starts with the worker when nothing serves this state yet.
  const superviseDashboard = mode !== '--diagnostic-start';
  if (superviseDashboard && mode !== '--skip-dashboard-start')
    import('../dashboard-launch.ts').then(launch => launch.announceDashboard(state)).catch(() => {});
  const { runTemporalWorker } = await import('./worker-host.mjs');
  await runTemporalWorker({ ...binding, store, state, superviseDashboard,
    signal: controller.signal, onReady: binding => {releaseStartup();console.log(JSON.stringify(binding));} });
} catch (error) {
  reason ??= activationInProgress() ? 'activation' : 'worker error';
  detail = errorStack(error);
  console.error(error);
  process.exitCode = 1;
} finally {
  try { releaseRunner?.(); }
  finally {
    try {store?.close();}
    finally {releaseStartup();}
  }
}
