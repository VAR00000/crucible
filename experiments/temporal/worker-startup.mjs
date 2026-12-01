import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Client, Connection } from '@temporalio/client';
import { assertRunnerNativeEnvironment, inspectFactoryTerminal, launchFactoryProcess } from '../../src/chat.ts';
import { TEMPORAL_WORKER_PROTOCOL } from '../../src/store.ts';
import { processIdentity } from '../../src/process-identity.ts';
import { stopOwnedProcess } from '../../src/windows-job.ts';
import { nativeLaunchFingerprint } from '../../src/native-launch-environment.ts';
import { recordedTemporalAssignment } from '../../src/temporal-assignment-status.ts';
import { readbackUnavailable, temporalConnectTimeout, temporalRpc, temporalWorkflowTimeout } from '../../src/temporal-rpc.ts';
import { localTemporalDeployment, restartRetainedTemporalDeployment } from '../../deploy/temporal/compose-service.mjs';
import { probeTemporalStartup, waitForWorkerReady } from './worker-readiness.ts';
import { factoryTaskQueue } from './worker-queue.mjs';
import { factoryHome } from '../../src/state-home.ts';

function compatibleWorkerBinding(owner) {
  const binding = owner?.temporal;
  if (binding && (owner.protocol ?? 0) < TEMPORAL_WORKER_PROTOCOL) {
    throw new Error('The running Temporal worker uses an incompatible Factory protocol');
  }
  return binding;
}

export async function connectWorker(address, namespace, recover, verify) {
  const connection = Connection.lazy({ address, connectTimeout: temporalConnectTimeout });
  let connected = false;
  try {
    await temporalRpc(`Temporal connection/GetSystemInfo at ${address}`, () => connection.ensureConnected());
    connected = true;
    const retained = await verify?.(connection);
    await probeTemporalStartup(connection, namespace, retained);
    return connection;
  }
  catch (error) {
    await connection.close();
    if (!recover || (connected && !readbackUnavailable(error) && !readbackUnavailable(error?.cause)) || !await recover()) throw error;
    return connectWorker(address, namespace, undefined, verify);
  }
}

export async function ensureTemporalWorker(store, state, intake, { replaceStaleEnvironment } = {}) {
  const route = store.temporalRouteForIntake(intake);
  if (!route) throw new Error('Temporal startup needs a selected repository route');
  const intakeRecord = store.intake(intake);
  const retained = intakeRecord.temporalAdmission ?? intakeRecord.temporalTurn;
  if (retained?.routeAttempt !== undefined && retained.routeAttempt !== route.attempt) {
    throw new Error('A retained Temporal assignment requires its original route for worker startup');
  }
  const assertSelectedRoute = () => {
    if (!isDeepStrictEqual(store.temporalRouteForIntake(intake), route)) {
      throw new Error('Temporal repository route changed during worker startup');
    }
  };
  const running = store.runnerIsAlive();
  const initialOwner = running ? store.runnerOwner() : undefined;
  const activeWorker = initialOwner?.temporal;
  if (running && !activeWorker) {
    throw new Error('The legacy Runner still owns this Factory state');
  }
  // Only a human startup may replace a Worker for its native environment: it is the authority on launch settings,
  // while background relaunchers can carry an older session environment.
  const staleEnvironment = activeWorker && initialOwner.nativeEnvironment !== nativeLaunchFingerprint();
  const environmentRefresh = staleEnvironment && replaceStaleEnvironment === true;
  const replaceWorker = activeWorker && ((initialOwner.protocol ?? 0) < TEMPORAL_WORKER_PROTOCOL || environmentRefresh);
  if (replaceWorker && (process.platform !== 'win32' || processIdentity(initialOwner.pid) !== initialOwner.identity)) {
    throw new Error('The running Temporal worker uses an incompatible Factory protocol and its process ownership could not be verified');
  }
  if (replaceWorker && staleEnvironment && !environmentRefresh) {
    throw new Error('The running Temporal worker uses a different native launch environment; recover with matching native settings');
  }
  const configured=process.env.HERDR_TEMPORAL_ADDRESS;
  const boundAddress = retained?.address ?? activeWorker?.address;
  const directory = process.env.LOCALAPPDATA && join(factoryHome(process.env.LOCALAPPDATA), 'temporal');
  const address = configured ?? boundAddress ?? await localTemporalDeployment({ directory }).ensureReady();
  const namespace = retained?.namespace ?? process.env.HERDR_TEMPORAL_NAMESPACE ?? activeWorker?.namespace ?? 'default';
  const changedEndpoint = retained?.address && retained.address !== address;
  if (changedEndpoint && !retained.runId) throw Error('Temporal endpoint differs from the unacknowledged assignment');
  const taskQueue = factoryTaskQueue(route.state);
  const matchesBinding = worker => worker?.address === address && worker.namespace === namespace && worker.taskQueue === taskQueue;
  if (activeWorker && !matchesBinding(activeWorker)) throw new Error('The owned Factory worker is bound to a different runtime');
  const recover = !configured && boundAddress && directory
    ? () => restartRetainedTemporalDeployment({ address, directory }) : undefined;
  const verify = retained?.runId ? async connection => {
    const client = new Client({ connection, namespace }).workflow;
    const field = intakeRecord.temporalAdmission ? 'temporalAdmission' : 'temporalTurn';
    const { execution } = await connection.withDeadline(Date.now() + temporalWorkflowTimeout, () => recordedTemporalAssignment(client, store, intake, field));
    return { workflowId: execution.workflowId, runId: execution.runId };
  } : undefined;
  const connection = await connectWorker(address, namespace, recover, verify);
  try {
    assertSelectedRoute();
    if (replaceWorker && isDeepStrictEqual(store.runnerOwner(), initialOwner)) {
      fenceWorker(initialOwner);
      assertSelectedRoute();
    }
    if (!store.runnerIsAlive()) {
      const entry = fileURLToPath(new URL('./run-worker.mjs', import.meta.url));
      const terminal = await launchFactoryProcess(state, entry, [state, intake, address, namespace]);
      const deadline = Date.now() + 15_000;
      while (!store.runnerIsAlive()) {
        const detail = await inspectFactoryTerminal(state, terminal);
        if (detail.state !== 'live') throw new Error('Temporal worker exited before claiming Factory ownership');
        if (Date.now() >= deadline) throw new Error('Temporal worker ownership is not yet observed');
        await delay(50);
      }
    }
    const owner = store.runnerOwner();
    const worker = compatibleWorkerBinding(owner);
    if (!matchesBinding(worker)) {
      throw new Error('The owned Factory worker is bound to a different runtime');
    }
    assertRunnerNativeEnvironment(store);
    await waitForWorkerReady(connection, worker);
    assertSelectedRoute();
    if (!store.runnerIsAlive() || !isDeepStrictEqual(store.runnerOwner(), owner)) {
      throw new Error('Temporal worker ownership changed during readiness');
    }
    return worker;
  } finally { await connection.close(); }
}

function fenceWorker({ pid, identity }) {
  // Native writers keep their own containment and identities for Activity retry.
  if (stopOwnedProcess(pid, identity) === 'foreign' || processIdentity(pid) === identity) {
    throw new Error('The previous Temporal worker could not be fenced');
  }
}

/** Interactive startup: hand an environment-stale Worker over to one launched in the current human environment. */
export async function replaceStaleTemporalWorker(store, state) {
  if (!store.runnerIsAlive()) return false;
  const owner = store.runnerOwner();
  if (!owner?.temporal || owner.nativeEnvironment === nativeLaunchFingerprint()) return false;
  if (process.platform !== 'win32' || processIdentity(owner.pid) !== owner.identity)
    throw Error('The running Temporal worker uses a different native launch environment and its process ownership could not be verified');
  const runtime = owner.temporal;
  for (const intake of store.intakes().reverse()) {
    const retained = intake.temporalAdmission ?? (intake.pending && intake.temporalTurn);
    if (!retained?.runId || retained.address !== runtime.address || retained.namespace !== runtime.namespace ||
        retained.taskQueue !== runtime.taskQueue) continue;
    const route = store.temporalRouteForIntake(intake.id);
    if (!route || (retained.routeAttempt !== undefined && retained.routeAttempt !== route.attempt)) continue;
    await ensureTemporalWorker(store, state, intake.id, { replaceStaleEnvironment: true });
    return true;
  }
  // No retained execution is bound to this runtime; the next Worker start uses the current environment.
  fenceWorker(owner);
  return true;
}
