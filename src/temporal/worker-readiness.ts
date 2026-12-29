import { setTimeout as delay } from 'node:timers/promises';
import type { Connection } from '@temporalio/client';
import proto from '@temporalio/proto';
import { settleAll, temporalWorkflowTimeout } from '../work/temporal-rpc.ts';

interface WorkerBinding {
  namespace: string;
  taskQueue: string;
  /** Unique to the locally observed worker process startup. */
  identity: string;
}

async function readinessProbe<T>(operation: string, target: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (cause) {
    throw new Error(`Temporal readiness ${operation} for ${target} failed: ${String(cause)}`, { cause });
  }
}

async function describeReadyNamespace(connection: Connection, namespace: string): Promise<void> {
  await readinessProbe('describeNamespace', namespace, () => connection.workflowService.describeNamespace({ namespace }));
}

export async function probeTemporalStartup(connection: Connection, namespace: string, execution?: { workflowId: string; runId: string }): Promise<void> {
  await connection.withDeadline(Date.now() + temporalWorkflowTimeout, async () => {
    if (!execution) return describeReadyNamespace(connection, namespace);
    await readinessProbe('getWorkflowExecutionHistory', `${namespace}/${execution.workflowId}/${execution.runId}`,
      () => connection.workflowService.getWorkflowExecutionHistory({ namespace, execution, maximumPageSize: 1 }));
  });
}

/** A startup observation. Temporal may retain old poller records after a worker exits. */
export async function workerReady(connection: Connection, binding: WorkerBinding, deadline = Date.now() + temporalWorkflowTimeout, activitiesOnly=false): Promise<boolean> {
  const { namespace, taskQueue, identity } = binding;
  const { TASK_QUEUE_TYPE_WORKFLOW, TASK_QUEUE_TYPE_ACTIVITY } = proto.temporal.api.enums.v1.TaskQueueType;
  return connection.withDeadline(deadline, async () => {
    await describeReadyNamespace(connection, namespace);
    const pollers = (type: string, taskQueueType: typeof TASK_QUEUE_TYPE_WORKFLOW | typeof TASK_QUEUE_TYPE_ACTIVITY) =>
      readinessProbe(`describeTaskQueue (${type})`, `${namespace}/${taskQueue}`,
        () => connection.workflowService.describeTaskQueue({ namespace, taskQueue: { name: taskQueue }, taskQueueType }));
    const responses = await settleAll([pollers('activity', TASK_QUEUE_TYPE_ACTIVITY),
      ...(activitiesOnly ? [] : [pollers('workflow', TASK_QUEUE_TYPE_WORKFLOW)])]);
    return responses.every(response => response.pollers?.some(poller => poller.identity === identity));
  });
}

export async function waitForWorkerReady(connection: Connection, binding: WorkerBinding, activitiesOnly=false): Promise<void> {
  const deadline = Date.now() + temporalWorkflowTimeout;
  do {
    if (await workerReady(connection, binding, deadline, activitiesOnly)) return;
    await delay(Math.max(0, Math.min(100, deadline - Date.now())));
  } while (Date.now() < deadline);
  throw new Error(`Temporal did not observe worker ${binding.identity} polling ${activitiesOnly?'activity':'workflow and activity'} tasks on ${binding.taskQueue}`);
}
