import { deliveryState } from '../delivery-start.ts';
import { join } from 'node:path';
import { Client, Connection } from '@temporalio/client';
import { captureInstructions } from '../engineering-skills.ts';
import { resolveAdmissionBackend } from '../backend-startup.ts';
import { repositoryProjectFile, sameBackendSelection } from '../backend-config.ts';
import { recordedProjectFile } from '../dashboard-actions.ts';
import { assertTemporalIssueSources } from '../issues.ts';
import { openTickets, ticketView } from '../tickets.ts';
import { reconcileRoutedGoal, startRoutedGoal } from './assignment-client.ts';
import { ensureTemporalWorker } from './worker-startup.mjs';
import { temporalConnectTimeout, temporalRpc, temporalWorkflowTimeout } from '../temporal-rpc.ts';

export async function delegateTemporalIntake(store, state, id, revision, ensureWorker = ensureTemporalWorker, providedClient, yolo) {
  const initial = store.intake(id);
  const route = store.temporalRouteForIntake(id);
  if (!route || initial.revision !== revision || initial.dashboardDismissedAt || initial.pending || !initial.ready ||
      !initial.brief || initial.invocation || initial.job || initial.jobs?.length ||
      initial.native?.discussionOnly || initial.native?.codexGoalPaused) {
    throw new Error('Delegate only a current settled intake on the selected Temporal route');
  }
  store.assertTemporalDispatchOpen(id, 'temporalAdmission');
  if (initial.temporalAdmission?.cancelStartRequested) throw new Error('Delivery start cancellation is pending');
  const initialDelivery = deliveryState(initial);
  if (initialDelivery.kind === 'idle' || initialDelivery.kind === 'queued' || initialDelivery.kind === 'ended' && !initialDelivery.admission) {
    store.assertContinuationScope(initial);
    assertTemporalIssueSources(initial.sources, 'goal delegation');
  }
  // The instructions are pinned when the settled plan is approved, even if worker startup then fails.
  const approvedRevision = initial.temporalAdmission && initial.instructions ? revision : store.updateIntake(id, revision, {
    instructions: initial.instructions ?? captureInstructions(state),
    ...(!initial.temporalAdmission?{start:true,deliveryStartAt:Date.now(),deliveryStartFailure:undefined,deliveryStartWasIssued:undefined}:{}),
  }).revision;
  const worker = await ensureWorker(store, state, id);
  const assertCurrent = expected => {
    const current = store.intake(id);
    if (current.revision !== expected) throw new Error('Intake revision changed during Temporal admission');
    const selected = store.temporalRouteForIntake(id);
    if (selected?.attempt !== route.attempt || selected.state !== route.state) throw new Error('Temporal route changed during admission');
    store.assertTemporalDispatchOpen(id, 'temporalAdmission');
    return current;
  };
  if (providedClient && (providedClient.options.namespace !== worker.namespace || providedClient.connection.options?.address !== worker.address)) {
    throw Error('Provided Temporal client differs from the retained Worker binding');
  }
  let approved = assertCurrent(approvedRevision);
  // Superagent starts already checked and captured the same policy the manifest will use.
  if (!approved.temporalAdmission && (!approved.temporalBackend?.frozenPermissions || yolo !== undefined)) {
    const project = approved.temporalProject ?? store.project(approved.project);
    const recorded = approved.projectConfigFile === undefined ? recordedProjectFile(state, project.id) : undefined;
    const projectConfigFile = approved.projectConfigFile ?? recorded ?? repositoryProjectFile(project.repo);
    const instructions = approved.instructions ?? captureInstructions(state);
    const temporalBackend = await resolveAdmissionBackend(store, project, approved, projectConfigFile, instructions, yolo, { verifyProject: !!recorded });
    approved = assertCurrent(approvedRevision);
    if (!approved.temporalAdmission && (!approved.instructions || approved.projectConfigFile !== projectConfigFile ||
        !approved.temporalBackend?.admitted || !sameBackendSelection(approved.temporalBackend, temporalBackend))) {
      approved = store.updateIntake(id, approvedRevision, { instructions, temporalBackend, projectConfigFile });
    }
  }
  const opened = await openTickets(store, id);
  const dispatch = async client => {
    const current = assertCurrent(approved.revision);
    const retained = current.temporalAdmission;
    if (retained?.cancelStartRequested) throw new Error('Delivery start cancellation is pending');
    const delivery = deliveryState(current);
    if (delivery.kind === 'starting' || delivery.kind === 'never-started' || delivery.kind === 'running') {
      if (delivery.admission.taskQueue !== worker.taskQueue) throw new Error('Retained Temporal start belongs to a different task queue');
      await reconcileRoutedGoal(client, store, id, delivery.admission);
    } else {
      const directory = join(state, 'native', id, 'artifacts', 'temporal-' + approved.revision);
      await startRoutedGoal(client, store, id, approved.revision, worker.taskQueue, directory, current.temporalBackend ?? undefined);
    }
    const { workflowId, runId } = store.intake(id).temporalAdmission;
    return { engine: 'temporal', workflowId, runId, ...(opened.tickets.length ? {tickets:opened.tickets.map(ticketView)} : {}),
      ...(opened.notice ? {ticketNotice:opened.notice} : {}) };
  };
  if (providedClient) return dispatch(providedClient);
  const connection = Connection.lazy({ address: worker.address, connectTimeout: temporalConnectTimeout });
  try {
    await temporalRpc(`Temporal dispatch connection/GetSystemInfo at ${worker.address}`, () => connection.ensureConnected());
    const client = new Client({ connection, namespace: worker.namespace });
    return await connection.withDeadline(Date.now() + temporalWorkflowTimeout,()=>dispatch(client.workflow));
  } finally { await connection.close(); }
}
