import { fileURLToPath } from 'node:url';
import { Connection, WorkflowClient } from '@temporalio/client';
import * as activities from './activities.mjs';
import { waitForWorkerReady } from './worker-readiness.ts';
import { temporalConnectTimeout, temporalRpc } from '../work/temporal-rpc.ts';
import { watchWorkerCleanup } from '../work/worktree-cleanup.ts';
import { watchTicketSettlements } from '../work/ticket-retries.ts';
import { watchTicketProgress } from '../work/ticket-progress.ts';
import { watchPullRequests } from '../work/pull-requests.ts';
import { watchRemarks } from '../work/remarks.ts';
import { watchDashboard } from '../dashboard-launch.ts';
import { waitingTaskQueue } from './waiting-queue.ts';
import { createFactoryWorker } from './create-worker.mjs';
import { connectTemporalWorker } from './worker-connection.mjs';
import { recoverRemoteCiExports } from './ci-activities.mjs';
import { recoverPlanningTurns, watchPlanningTurns } from './planning-recovery.ts';
import { recoverRecordedResults } from '../install/consistency-audit.ts';
import { sweepWorkerPublications } from './publication-sweep.mjs';
import {directAddress} from '../platform/temporal-address.ts';

export async function runTemporalWorker({ address, namespace, taskQueue, identity, signal, onReady, store, state,
  superviseDashboard = true, recoverCiExports = recoverRemoteCiExports }) {
  const connection = Connection.lazy({ ...directAddress(address), connectTimeout: temporalConnectTimeout });
  const backgroundStop = new AbortController();
  const backgroundSignal = AbortSignal.any([signal, backgroundStop.signal]);
  let native, cleanup, dashboard, ciRecovery, planningRecovery, ticketRetries, ticketProgress, pullRequests, remarks;
  try {
    await temporalRpc(`Temporal worker connection/GetSystemInfo at ${address}`, () => connection.ensureConnected());
    native = await temporalRpc(`Temporal native worker connection at ${address}`, () => connectTemporalWorker(address));
    const binding = { address, namespace, taskQueue, identity };
    const client = new WorkflowClient({ connection, namespace });
    const untilStopped = () => backgroundSignal.aborted ? Promise.resolve()
      : new Promise(resolve => backgroundSignal.addEventListener('abort', resolve, { once: true }));
    const worker = await createFactoryWorker({
      connection: native,
      namespace, taskQueue, identity,
      workflowsPath: fileURLToPath(new URL('./workflows.ts', import.meta.url)),
      activities,
    });
    await worker.runUntil(async () => {
      if (backgroundSignal.aborted) return;
      await Promise.all([waitForWorkerReady(connection, binding),
        waitForWorkerReady(connection, { ...binding, taskQueue: waitingTaskQueue(taskQueue) }, true)]);
      if (backgroundSignal.aborted) return;
      if (store) {
        await sweepWorkerPublications(store,client,backgroundSignal);
        if (backgroundSignal.aborted) return;
        await recoverPlanningTurns(store,client,binding,backgroundSignal);
        if (backgroundSignal.aborted) return;
        await recoverRecordedResults(store,client,binding,
          backgroundSignal,error=>console.warn('Could not recover a recorded workflow result',error));
        if (backgroundSignal.aborted) return;
        ciRecovery = recoverCiExports(store, backgroundSignal).then(pending=>{
          if (pending) console.warn(`Hosted CI cleanup: ${pending}`);
        }).catch(error=>{
          if (!backgroundSignal.aborted) console.warn('Hosted CI cleanup failed',error);
        });
      }
      onReady(binding);
      if (backgroundSignal.aborted) return;
      if (store && state) cleanup = watchWorkerCleanup(store, state, backgroundSignal)
        .catch(error => console.warn(`Cleanup: ${String(error)}`));
      if (store && state) planningRecovery = watchPlanningTurns(store,state,client,binding,backgroundSignal);
      if (store && state) ticketRetries = watchTicketSettlements(store, address, backgroundSignal)
        .catch(error => console.warn(`Ticket retries: ${String(error)}`));
      if (store && state) ticketProgress = watchTicketProgress(store, address, backgroundSignal)
        .catch(error => console.warn(`Ticket progress: ${String(error)}`));
      if (store && state) pullRequests = watchPullRequests(store, address, backgroundSignal)
        .catch(error => console.warn(`Pull requests: ${String(error)}`));
      if (store && state) remarks = watchRemarks(store, backgroundSignal)
        .catch(error => console.warn(`Comments: ${String(error)}`));
      if (state && superviseDashboard) dashboard = watchDashboard(state, backgroundSignal)
        .catch(error => console.warn('Crucible dashboard supervision stopped', error));
      await untilStopped();
    });
  } finally {
    backgroundStop.abort();
    await Promise.allSettled([cleanup, dashboard, ciRecovery, planningRecovery, ticketRetries, ticketProgress, pullRequests, remarks]);
    try { await native?.close(); }
    finally { await connection.close(); }
  }
}
