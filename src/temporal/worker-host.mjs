import { fileURLToPath } from 'node:url';
import { Connection } from '@temporalio/client';
import * as activities from './activities.mjs';
import { waitForWorkerReady } from './worker-readiness.ts';
import { temporalConnectTimeout, temporalRpc } from '../temporal-rpc.ts';
import { watchWorkerCleanup } from '../worktree-cleanup.ts';
import { watchDashboard } from '../dashboard-launch.ts';
import { waitingTaskQueue } from './waiting-queue.ts';
import { createFactoryWorker } from './create-worker.mjs';
import { connectTemporalWorker } from './worker-connection.mjs';
import { recoverRemoteCiExports } from './ci-activities.mjs';

export async function runTemporalWorker({ address, namespace, taskQueue, identity, signal, onReady, store, state, superviseDashboard = true }) {
  const connection = Connection.lazy({ address, connectTimeout: temporalConnectTimeout });
  const backgroundStop = new AbortController();
  const backgroundSignal = AbortSignal.any([signal, backgroundStop.signal]);
  let native, cleanup, dashboard, ciRecovery;
  try {
    if (store) {
      ciRecovery = recoverRemoteCiExports(store, backgroundSignal).then(pending=>{
        if (pending) console.warn(`Remote CI cleanup: ${pending}`);
      }).catch(error=>{
        if (!backgroundSignal.aborted) console.warn('Remote CI cleanup failed',error);
      });
    }
    await temporalRpc(`Temporal worker connection/GetSystemInfo at ${address}`, () => connection.ensureConnected());
    native = await temporalRpc(`Temporal native worker connection at ${address}`, () => connectTemporalWorker(address));
    const binding = { namespace, taskQueue, identity };
    const untilStopped = () => backgroundSignal.aborted ? Promise.resolve()
      : new Promise(resolve => backgroundSignal.addEventListener('abort', resolve, { once: true }));
    const worker = await createFactoryWorker({
      connection: native,
      ...binding,
      workflowsPath: fileURLToPath(new URL('./workflows.ts', import.meta.url)),
      activities,
    });
    await worker.runUntil(async () => {
      if (backgroundSignal.aborted) return;
      await Promise.all([waitForWorkerReady(connection, binding),
        waitForWorkerReady(connection, { ...binding, taskQueue: waitingTaskQueue(taskQueue) }, true)]);
      if (backgroundSignal.aborted) return;
      onReady({ address, ...binding });
      if (backgroundSignal.aborted) return;
      if (store && state) cleanup = watchWorkerCleanup(store, state, backgroundSignal)
        .catch(error => console.warn(`Cleanup: ${String(error)}`));
      if (state && superviseDashboard) dashboard = watchDashboard(state, backgroundSignal)
        .catch(error => console.warn('Factory dashboard supervision stopped', error));
      await untilStopped();
    });
  } finally {
    backgroundStop.abort();
    await Promise.allSettled([cleanup, dashboard, ciRecovery]);
    try { await native?.close(); }
    finally { await connection.close(); }
  }
}
