import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { factoryTaskQueue } from './worker-queue.mjs';
import { realpathSync } from 'node:fs';
import { windowsLongPathWarning } from '../../src/windows-long-paths.ts';

if (process.platform !== 'win32') throw new Error('Factory worker ownership requires native Windows');
const [state, intake, selectedAddress, selectedNamespace] = process.argv.slice(2);
if (!state || !intake) throw new Error('Temporal worker needs the Factory state directory and intake ID');
const address = selectedAddress ?? process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
const namespace = selectedNamespace ?? process.env.HERDR_TEMPORAL_NAMESPACE ?? 'default';
process.env.HERDR_TEMPORAL_ADDRESS=address;
// Activities rebind captured role invocations to this state's current startup backend selection.
process.env.HERDR_TEMPORAL_FACTORY_STATE=state;
const controller = new AbortController();
const stop = () => controller.abort();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
let store, releaseRunner;
try {
  const warning = windowsLongPathWarning();
  if (warning) console.warn(warning);
  const installation = fileURLToPath(new URL('../../', import.meta.url));
  const { FactoryStore } = await import('../../src/store.ts');
  store = new FactoryStore(join(state, 'factory.sqlite'));
  const route = store.temporalRouteForIntake(intake);
  if (!route) throw new Error('Temporal worker needs a selected repository route in this state');
  const binding = { address, namespace, taskQueue: factoryTaskQueue(route.state), identity: 'herdr-' + randomUUID() };
  // The dashboard launches chat from the installation that owns the Worker.
  releaseRunner = store.claimRunner(binding, realpathSync.native(installation).toLowerCase());
  // The dashboard starts with the worker when nothing serves this state yet.
  import('../../src/dashboard-launch.ts').then(launch => launch.announceDashboard(state)).catch(() => {});
  const { runTemporalWorker } = await import('./worker-host.mjs');
  await runTemporalWorker({ ...binding, store, state,
    signal: controller.signal, onReady: binding => console.log(JSON.stringify(binding)) });
} finally {
  try { releaseRunner?.(); }
  finally {
    store?.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}
