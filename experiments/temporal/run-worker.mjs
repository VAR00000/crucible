import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { factoryTaskQueue } from './worker-queue.mjs';
import { stateTaskQueue } from '../../src/worker-queue.ts';
import { windowsLongPathWarning } from '../../src/windows-long-paths.ts';
import { activationInProgress, assertWorkerOwner, lockInstallationStartup, workerInstallation } from '../../src/worker-ownership.ts';
import { canonicalPath, samePath } from '../../src/path-identity.ts';
import { workerLogger } from '../../src/worker-log.ts';
import { errorStack } from '../../src/dashboard-log.ts';
import { codeIdentity } from '../../src/dashboard-launch.ts';
import { nativeLaunchEnvironment } from '../../src/native-launch-environment.ts';

if (process.platform !== 'win32') throw new Error('Factory worker ownership requires native Windows');
const [state, intake, selectedAddress, selectedNamespace, mode] = process.argv.slice(2);
if (!state || intake===undefined || (!intake && (!selectedAddress || !selectedNamespace)))
  throw new Error('Temporal worker needs the Factory state directory and an intake or explicit runtime');
const address = selectedAddress ?? process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
const namespace = selectedNamespace ?? process.env.HERDR_TEMPORAL_NAMESPACE ?? 'default';
process.env.HERDR_TEMPORAL_ADDRESS=address;
process.env.HERDR_TEMPORAL_NAMESPACE=namespace;
// Activities rebind captured role invocations to this state's current startup backend selection.
process.env.HERDR_TEMPORAL_FACTORY_STATE=state;
const controller = new AbortController();
const log = workerLogger(state);
let store, releaseRunner, startupGate, owner, signal, reason, detail;
const releaseStartup=()=>{startupGate?.close();startupGate=undefined;};
for (const name of ['SIGINT','SIGTERM','SIGHUP']) process.on(name, () => {
  if (controller.signal.aborted) return;
  signal = name;
  reason = activationInProgress() ? 'activation' : name === 'SIGHUP' ? 'parent terminal gone' : 'requested stop';
  if(owner) log('stop-request',{pid:process.pid,identity:owner.identity,reason});
  controller.abort();
});
process.once('uncaughtExceptionMonitor',error=>{reason??='crash';detail=errorStack(error);});
process.once('exit',code=>log('exit',{pid:process.pid,identity:owner?.identity,terminal:process.env.HC_TERMINAL_ID,code,signal:signal??null,
  reason:reason??(code===0?'event loop drained':'crash'),detail}));
try {
  if (activationInProgress()) throw Error('Factory activation is in progress');
  startupGate=await lockInstallationStartup();
  if (activationInProgress()) throw Error('Factory activation is in progress');
  const warning = windowsLongPathWarning();
  if (warning) console.warn(warning);
  const { FactoryStore } = await import('../../src/store.ts');
  store = new FactoryStore(join(state, 'factory.sqlite'));
  const route = intake ? store.temporalRouteForIntake(intake) : undefined;
  if (intake && (!route || !samePath(route.state,store.filename))) throw new Error('Temporal worker needs a selected repository route in this state');
  const taskQueue = route ? factoryTaskQueue(route.state) : stateTaskQueue(store.filename);
  const binding = { address, namespace, taskQueue, identity: 'herdr-' + randomUUID() };
  // The dashboard launches chat from the installation that owns the Worker.
  const previous = store.runnerOwner();
  if (previous?.temporal && previous.installation) assertWorkerOwner(state,previous);
  if (activationInProgress()) throw Error('Factory activation is in progress');
  releaseRunner = store.claimRunner(binding, canonicalPath(workerInstallation), {
    state:canonicalPath(state),terminal:process.env.HC_TERMINAL_ID,launchEnvironment:nativeLaunchEnvironment(),
  });
  owner = store.runnerOwner();
  log('start',{pid:process.pid,identity:owner.identity,protocol:owner.protocol,build:codeIdentity()});
  if (activationInProgress()) throw Error('Factory activation is in progress');
  // The dashboard starts with the worker when nothing serves this state yet.
  const superviseDashboard = mode !== '--diagnostic-start';
  if (superviseDashboard)
    import('../../src/dashboard-launch.ts').then(launch => launch.announceDashboard(state)).catch(() => {});
  const { runTemporalWorker } = await import('./worker-host.mjs');
  await runTemporalWorker({ ...binding, store, state, superviseDashboard,
    signal: controller.signal, onReady: binding => {releaseStartup();console.log(JSON.stringify(binding));} });
} catch (error) {
  reason ??= activationInProgress() ? 'activation' : 'crash';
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
