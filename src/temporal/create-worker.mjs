import { hostname } from 'node:os';
import { waitingTaskQueue } from './waiting-queue.ts';
import { readModelRetryWorktree } from './activities.mjs';

export function factoryWorkerOptions(options, admissionConcurrency = 20) {
  const identity = options.identity ?? `${process.pid}@${hostname()}`;
  const namespace = options.namespace ?? 'default';
  const main = { ...options, identity, namespace };
  const { acquireGoalSlot, acquireDispatchSlot } = options.activities ?? {};
  if (!acquireGoalSlot && !acquireDispatchSlot) return { main };

  const { connection, dataConverter, interceptors, shutdownForceTime } = options;
  const admission = {
    connection, namespace, identity, dataConverter, shutdownForceTime,
    interceptors: { activity: interceptors?.activity, activityInbound: interceptors?.activityInbound, client: interceptors?.client },
    maxHeartbeatThrottleInterval: '5 seconds',
    taskQueue: waitingTaskQueue(options.taskQueue),
    maxConcurrentActivityTaskExecutions: admissionConcurrency,
    activities: { ...(acquireGoalSlot && { acquireGoalSlot }), ...(acquireDispatchSlot && { acquireDispatchSlot }) },
  };
  return { main, admission };
}

/** Every worker serving admission activities also polls their isolated queue. */
export async function createFactoryWorker(options, admissionConcurrency = 20) {
  const { Worker } = await import('@temporalio/worker');
  const queues = factoryWorkerOptions({ ...options, activities: { readModelRetryWorktree, ...options.activities } }, admissionConcurrency);
  if (!queues.admission) return Worker.create(queues.main);

  const admission = await Worker.create(queues.admission);
  let main;
  try { main = await Worker.create(queues.main); }
  catch (error) {
    await admission.runUntil(async () => {}).catch(() => {});
    throw error;
  }
  const stop = worker => { if (worker.getState() === 'RUNNING') worker.shutdown(); };
  async function runTogether(runMain) {
    const waiting = admission.run().finally(() => stop(main));
    const primary = runMain().finally(() => stop(admission));
    const [result, waiter] = await Promise.allSettled([primary, waiting]);
    if (waiter.status === 'rejected') throw waiter.reason;
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  }
  return {
    run: () => runTogether(() => main.run()),
    runUntil: (work, settings) => runTogether(() => main.runUntil(work, settings)),
    getState: () => main.getState(),
    shutdown: () => { stop(main); stop(admission); },
  };
}
