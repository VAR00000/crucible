import { createHash } from 'node:crypto';
import { WorkflowExecutionAlreadyStartedError, WorkflowNotFoundError, type WorkflowClient, type WorkflowStartOptions } from '@temporalio/client';
import { matchesTemporalAssignment, temporalClientAddress } from '../temporal-assignment-status.ts';
import { TEMPORAL_WORKER_PROTOCOL, type FactoryStore } from '../store.ts';
import type { TemporalAdmission } from '../store.ts';
import type { BackendSelection } from '../backend-config.ts';
import { captureGoalManifest, readGoal } from './goal-preparation.ts';
import type { goalWorkflow, intakeTurnWorkflow, invocationProof } from './workflows.ts';
import { temporalReadbackRpc } from '../temporal-rpc.ts';
import { activationInProgress, lockInstallationStartup } from '../worker-ownership.ts';

interface AssignmentStart {
  workflowId: string;
  taskQueue: string;
  args: Parameters<typeof invocationProof>;
}

export function assignmentFingerprint(args: unknown[]): string {
  // The SDK encodes each top-level argument independently, including undefined.
  return createHash('sha256').update(JSON.stringify(args.map(value => value === undefined ? [] : [value]))).digest('hex');
}

/** The caller must supply the same retained ID and inputs on each admission retry. */
export async function startAssignment(client: WorkflowClient, request: AssignmentStart) {
  return startRetainedWorkflow<typeof invocationProof>(client, 'invocationProof', request);
}

async function startRetainedWorkflow<T extends (...args:any[])=>Promise<any>>(
  client: WorkflowClient, workflowType: NonNullable<TemporalAdmission['workflowType']>,
  request: { workflowId: string; taskQueue: string; args: Parameters<T> },
) {
  const fingerprint = assignmentFingerprint(request.args);
  try {
    return await client.start<T>(workflowType, {
      ...request,
      workflowIdConflictPolicy: 'FAIL',
      workflowIdReusePolicy: 'REJECT_DUPLICATE',
      memo: { assignmentFingerprint: fingerprint },
    } as unknown as WorkflowStartOptions<T>);
  } catch (error) {
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    const retained = client.getHandle<T>(request.workflowId, error.runId);
    const execution = await retained.describe();
    if (!matchesTemporalAssignment(execution, request.taskQueue, fingerprint, workflowType)) {
      throw new Error(`Workflow ID ${request.workflowId} is already bound to a different assignment`, { cause: error });
    }
    return client.getHandle<T>(request.workflowId, execution.runId);
  }
}

/** Start the already approved intake through its selected route and retain the receipt. */
export async function startRoutedAssignment(
  client: WorkflowClient, store: FactoryStore, intake: string, revision: number, taskQueue: string, args: AssignmentStart['args'],
) {
  const route = store.temporalRouteForIntake(intake);
  if (!route) throw new Error('Intake needs a selected Temporal repository route');
  const [owner, children, review, ...remainder] = args;
  const project = store.project(store.intake(intake).project);
  if (review?.project && (review.project.id !== project.id || review.project.repo !== project.repo || review.project.target !== project.target)) {
    throw new Error('Temporal assignment review belongs to another project or target');
  }
  const bound: AssignmentStart['args'] = [owner, children, review ? { ...review, temporalRoute: route } : undefined, ...remainder];
  return startRoutedWorkflow<typeof invocationProof>(client, store, intake, revision, taskQueue, 'invocationProof', bound);
}

export async function startRoutedGoal(
  client: WorkflowClient, store: FactoryStore, intake: string, revision: number, taskQueue: string, directory: string, backend?: BackendSelection,
) {
  const manifest = await captureGoalManifest(store, intake, revision, directory, backend,client);
  // Hold the same gate as the activation inventory until the start RPC is reconciled.
  const gate = await lockInstallationStartup();
  try {
    if (activationInProgress()) throw Error('Factory activation is in progress');
    if(readGoal(manifest).project.ciChecks?.length){
      const owner=store.runnerOwner(),worker=owner?.temporal;
      if(!worker||(owner.protocol??0)<TEMPORAL_WORKER_PROTOCOL||!store.runnerIsAlive()||
        worker.taskQueue!==taskQueue||worker.namespace!==client.options.namespace||worker.address!==temporalClientAddress(client))
        throw Error(`Remote CI requires worker protocol ${TEMPORAL_WORKER_PROTOCOL} or later on the selected Temporal route. Start a current worker and retry admission.`);
    }
    return await startRoutedWorkflow<typeof goalWorkflow>(client, store, intake, revision, taskQueue, 'goalWorkflow', [manifest]);
  } finally { gate?.close(); }
}

export function reconcileRoutedGoal(client: WorkflowClient, store: FactoryStore, intake: string, retained: TemporalAdmission) {
  if (retained.workflowType !== 'goalWorkflow' || retained.namespace !== client.options.namespace) {
    throw new Error('Retained start does not match the selected Temporal goal binding');
  }
  return acknowledgeRoutedWorkflow<typeof goalWorkflow>(client, store, intake, retained, false);
}

export async function startRoutedIntakeTurn(
  client: WorkflowClient, store: FactoryStore, intake: string, revision: number, taskQueue: string,
  invocation: Parameters<typeof intakeTurnWorkflow>[0], issue?: Parameters<typeof intakeTurnWorkflow>[1],
) {
  const project = store.project(store.intake(intake).project);
  if (invocation.cwd !== project.repo) throw new Error('Temporal planning invocation belongs to another repository');
  return startRoutedWorkflow<typeof intakeTurnWorkflow>(client, store, intake, revision, taskQueue, 'intakeTurnWorkflow', issue ? [invocation, issue] : [invocation]);
}

async function startRoutedWorkflow<T extends (...args:any[])=>Promise<any>>(
  client: WorkflowClient, store: FactoryStore, intake: string, revision: number, taskQueue: string,
  workflowType: NonNullable<TemporalAdmission['workflowType']>, args: Parameters<T>,
) {
  const request = { revision, address:temporalClientAddress(client), namespace: client.options.namespace,
    taskQueue, workflowType, fingerprint: assignmentFingerprint(args) };
  const retained = store.recordTemporalAdmission(intake, request);
  const mayStart = !retained.runId && store.claimTemporalStart(intake, retained.workflowId);
  const started = mayStart
    ? await temporalReadbackRpc('Temporal StartWorkflowExecution', () => startRetainedWorkflow<T>(client, workflowType,
      { workflowId: retained.workflowId, taskQueue, args }))
    : undefined;
  return acknowledgeRoutedWorkflow<T>(client, store, intake, retained, mayStart, started);
}

async function acknowledgeRoutedWorkflow<T extends (...args:any[])=>Promise<any>>(
  client: WorkflowClient, store: FactoryStore, intake: string, retained: TemporalAdmission, mayStart: boolean,
  handle = client.getHandle<T>(retained.workflowId, retained.runId, { followRuns: false }),
) {
  try {
    const execution = await temporalReadbackRpc('Temporal DescribeWorkflowExecution (admission)', () => handle.describe());
    if (!execution.runId||execution.workflowId!==retained.workflowId||(retained.runId!==undefined&&execution.runId!==retained.runId)||
        !matchesTemporalAssignment(execution, retained.taskQueue, retained.fingerprint, retained.workflowType)) {
      throw new Error('Temporal run does not match the retained intake assignment');
    }
    store.recordTemporalAdmission(intake, { ...retained, address: temporalClientAddress(client) }, execution.runId);
    return client.getHandle<T>(retained.workflowId, execution.runId, { followRuns: false });
  } catch (error) {
    if (!mayStart && error instanceof WorkflowNotFoundError) {
      throw new Error('Temporal start cannot be reconciled with retained history; admission remains fenced', { cause: error });
    }
    throw error;
  }
}
