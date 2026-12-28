import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Client, Connection } from '@temporalio/client';
import { assertRunnerNativeEnvironment, inspectFactoryTerminal, launchFactoryProcess, runnerNativeEnvironmentError } from '../agents/chat.ts';
import { TEMPORAL_WORKER_PROTOCOL } from '../store.ts';
import { processIdentity } from '../platform/process-identity.ts';
import { stopOwnedProcess } from '../platform/windows-job.ts';
import { nativeLaunchMismatch } from '../platform/native-launch-environment.ts';
import { recordedTemporalAssignment } from '../work/temporal-assignment-status.ts';
import { readbackUnavailable, temporalConnectTimeout, temporalRpc, temporalWorkflowTimeout } from '../work/temporal-rpc.ts';
import { localTemporalDeployment, restartRetainedTemporalDeployment, updateUnfinished } from '../../deploy/temporal/compose-service.mjs';
import { probeTemporalStartup, waitForWorkerReady } from './worker-readiness.ts';
import { factoryTaskQueue } from './worker-queue.mjs';
import { stateTaskQueue } from '../runtime/worker-queue.ts';
import { factoryHome } from '../platform/state-home.ts';
import { activationInProgress, assertWorkerOwner, assertWorkerState, lockWorkerStartup } from '../worker-ownership.ts';
import { recordMissingWorkerExit, workerEvents, workerLogger, workerTerminalExit } from '../runtime/worker-log.ts';
import { samePath } from '../platform/path-identity.ts';
import {directAddress} from '../platform/temporal-address.ts';
import {FactoryPausedError, readFactoryPause} from '../work/factory-pause.ts';

function compatibleWorkerBinding(owner) {
  const binding = owner?.temporal;
  if (binding && (owner.protocol ?? 0) < TEMPORAL_WORKER_PROTOCOL) {
    throw new Error('The running Temporal worker uses an incompatible Crucible protocol');
  }
  return binding;
}

export async function connectWorker(address, namespace, recover, verify) {
  const connection = Connection.lazy({ ...directAddress(address), connectTimeout: temporalConnectTimeout });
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

export async function ensureTemporalWorker(store, state, intake, options = {}) {
  assertWorkerState(store, state);
  const gate = options.startupLocked ? undefined : await lockWorkerStartup(state);
  try { return await ensureWorker(store, state, intake, options); }
  finally { gate?.close(); }
}

export function ensureStateWorker(store,state,{intake='',...options}={}) {
  return ensureTemporalWorker(store,state,intake,{...options,onlyIfMissing:true,startOnly:true,stateRestart:true});
}

async function ensureWorker(store, state, intake, { replaceStaleEnvironment, onlyIfMissing, startOnly, stateRestart, binding, diagnose = false, skipDashboardStart = false, resuming = false, environment = process.env }) {
  if (activationInProgress()) throw Error('Crucible activation is in progress');
  const route = intake ? store.temporalRouteForIntake(intake) : undefined;
  if (intake && (!route || !samePath(route.state,store.filename))) throw new Error('Temporal startup needs a selected repository route in this state');
  if (!intake && (intake!=='' || !environment.HERDR_TEMPORAL_ADDRESS || !environment.HERDR_TEMPORAL_NAMESPACE))
    throw new Error('State worker startup requires a Temporal address and namespace');
  const intakeRecord = intake ? store.intake(intake) : undefined;
  const retained = intakeRecord?.temporalAdmission ?? intakeRecord?.temporalTurn;
  if (retained?.routeAttempt !== undefined && retained.routeAttempt !== route.attempt) {
    throw new Error('A retained Temporal assignment requires its original route for worker startup');
  }
  const assertSelectedRoute = () => {
    if (intake && !isDeepStrictEqual(store.temporalRouteForIntake(intake), route)) {
      throw new Error('Temporal repository route changed during worker startup');
    }
  };
  const running = store.runnerIsAlive();
  const initialOwner = store.runnerOwner();
  const activeWorker = running ? initialOwner?.temporal : undefined;
  // The gate of an installation-wide pause, for every start: a worker that still runs keeps serving, and none is started or replaced.
  const paused = () => !resuming && !!readFactoryPause(state);
  if (paused() && !running) throw new FactoryPausedError();
  if (running && !activeWorker) {
    throw new Error('The legacy Runner still owns this Crucible state');
  }
  // Only a human startup may replace a Worker for its native environment: it is the authority on launch settings,
  // while background relaunchers can carry an older session environment.
  if (onlyIfMissing && activeWorker) {
    assertWorkerOwner(state,initialOwner);
    if(binding&&(activeWorker.address!==binding.address||activeWorker.namespace!==binding.namespace))
      throw Error('The owned Crucible worker is bound to a different runtime');
    return compatibleWorkerBinding(initialOwner);
  }
  const staleEnvironment = activeWorker && nativeLaunchMismatch(initialOwner, environment);
  const environmentRefresh = staleEnvironment && replaceStaleEnvironment === true;
  const replaceWorker = activeWorker && !paused() && ((initialOwner.protocol ?? 0) < TEMPORAL_WORKER_PROTOCOL || environmentRefresh);
  if (replaceWorker || (!running && initialOwner?.temporal?.identity && initialOwner.installation)) assertWorkerOwner(state, initialOwner);
  if (startOnly && replaceWorker) throw Error('The live worker needs an authorized restart.');
  if (replaceWorker && ((process.platform !== 'win32' && process.platform !== 'linux') ||
      processIdentity(initialOwner.pid) !== initialOwner.identity)) {
    throw new Error('The running Temporal worker uses an incompatible Crucible protocol and its process ownership could not be verified');
  }
  if (replaceWorker && staleEnvironment && !environmentRefresh) {
    throw runnerNativeEnvironmentError(state, staleEnvironment);
  }
  const configured=binding?.address ?? (onlyIfMissing ? undefined : environment.HERDR_TEMPORAL_ADDRESS);
  const previousWorker = onlyIfMissing ? initialOwner?.temporal : activeWorker;
  const boundAddress = retained?.address ?? previousWorker?.address;
  const directory = environment.LOCALAPPDATA && join(factoryHome(environment.LOCALAPPDATA), 'temporal');
  if (!configured && !boundAddress && updateUnfinished(directory)) throw Error('Temporal is being updated, or an update of it was cut off. If none is running, finish it with: npm run update -- temporal');
  const address = configured ?? boundAddress ?? await localTemporalDeployment({ directory }).ensureReady();
  const namespace = binding?.namespace ?? retained?.namespace ??
    (onlyIfMissing ? undefined : environment.HERDR_TEMPORAL_NAMESPACE) ?? previousWorker?.namespace ?? 'default';
  const changedEndpoint = retained?.address && retained.address !== address;
  if (changedEndpoint && !retained.runId) throw Error('Temporal endpoint differs from the unacknowledged assignment');
  const taskQueue = !stateRestart&&route ? factoryTaskQueue(route.state) : stateTaskQueue(store.filename);
  if(stateRestart&&route&&taskQueue!==factoryTaskQueue(route.state))throw Error('The retained intake does not use this state worker queue');
  const matchesBinding = worker => worker?.address === address && worker.namespace === namespace && worker.taskQueue === taskQueue;
  if (activeWorker && !matchesBinding(activeWorker)) throw new Error('The owned Crucible worker is bound to a different runtime');
  const recover = !configured && boundAddress && directory
    ? () => restartRetainedTemporalDeployment({ address, directory }) : undefined;
  const verify = retained?.runId ? async connection => {
    const client = new Client({ connection, namespace }).workflow;
    const field = intakeRecord.temporalAdmission ? 'temporalAdmission' : 'temporalTurn';
    const { execution } = await connection.withDeadline(Date.now() + temporalWorkflowTimeout, () => recordedTemporalAssignment(client, store, intake, field));
    if (onlyIfMissing && execution.status.name !== 'RUNNING') throw Error('The retained Temporal run has finished');
    return { workflowId: execution.workflowId, runId: execution.runId };
  } : undefined;
  const connection = await connectWorker(address, namespace, recover, verify);
  try {
    assertSelectedRoute();
    if (activationInProgress()) throw Error('Crucible activation is in progress');
    if (replaceWorker && isDeepStrictEqual(store.runnerOwner(), initialOwner)) {
      fenceWorker(state, initialOwner, environmentRefresh ? 'native launch environment changed' : 'worker protocol upgrade');
      assertSelectedRoute();
    }
    if (!store.runnerIsAlive()) {
      // A pause can begin while this start connects.
      if (paused()) throw new FactoryPausedError();
      await recordMissingWorkerExit(state, store.runnerOwner());
      if (activationInProgress()) throw Error('Crucible activation is in progress');
      const entry = fileURLToPath(new URL('./run-worker.mjs', import.meta.url));
      const mode = diagnose ? ['--diagnostic-start'] : skipDashboardStart ? ['--skip-dashboard-start'] : [];
      const terminal = await launchFactoryProcess(state, entry, [state, stateRestart?'':intake, address, namespace, ...mode], environment);
      const deadline = Date.now() + 15_000;
      while (!store.runnerIsAlive()) {
        const detail = await inspectFactoryTerminal(state, terminal, environment);
        if (detail.state !== 'live') {
          const exit=workerTerminalExit(detail);
          const owner=store.runnerOwner();
          if(owner?.terminal===terminal)await recordMissingWorkerExit(state,owner);
          const recorded=workerEvents(state).findLast(event=>event.event==='exit'&&event.terminal===terminal);
          const code=recorded?.code??exit.code;
          const message='Temporal worker exited before claiming Crucible ownership'+(code==null?'':` (code ${code})`);
          if(!recorded)
            workerLogger(state)('exit',{terminal,pid:detail.pid,...exit,detail:message,stopRequested:false,
              stderr:'not available',peakWorkingSetBytes:'not available',uptimeMs:'not available'});
          throw Error(message);
        }
        if (Date.now() >= deadline) throw new Error('Temporal worker ownership is not yet observed');
        await delay(50);
      }
    }
    const owner = store.runnerOwner();
    const worker = compatibleWorkerBinding(owner);
    if (!matchesBinding(worker)) {
      throw new Error('The owned Crucible worker is bound to a different runtime');
    }
    assertRunnerNativeEnvironment(store, environment);
    await waitForWorkerReady(connection, worker);
    assertSelectedRoute();
    if (!store.runnerIsAlive() || !isDeepStrictEqual(store.runnerOwner(), owner)) {
      throw new Error('Temporal worker ownership changed during readiness');
    }
    return worker;
  } finally { await connection.close(); }
}

function fenceWorker(state, { pid, identity }, detail) {
  // Native writers keep their own containment and identities for Activity retry.
  if (!workerLogger(state)('stop-request',{pid,identity,reason:'requested stop',detail}))
    throw Error('Could not record the Crucible worker stop request');
  if (stopOwnedProcess(pid, identity) === 'foreign' || processIdentity(pid) === identity) {
    throw new Error('The previous Temporal worker could not be fenced');
  }
}

/** Interactive startup: hand an environment-stale Worker over to one launched in the current human environment. */
export async function replaceStaleTemporalWorker(store, state) {
  assertWorkerState(store, state);
  const gate=await lockWorkerStartup(state);
  try { return await replaceStaleWorker(store, state); }
  finally { gate.close(); }
}

async function replaceStaleWorker(store, state) {
  if (!store.runnerIsAlive() || readFactoryPause(state)) return false;
  const owner = store.runnerOwner();
  if (!owner?.temporal) return false;
  const mismatch = nativeLaunchMismatch(owner);
  if (!mismatch) return false;
  assertWorkerOwner(state,owner);
  if (activationInProgress()) throw Error('Crucible activation is in progress');
  if ((process.platform !== 'win32' && process.platform !== 'linux') || processIdentity(owner.pid) !== owner.identity)
    throw runnerNativeEnvironmentError(state, mismatch + ' The worker process ownership could not be verified.');
  const runtime = owner.temporal;
  for (const intake of store.intakes().reverse()) {
    const retained = intake.temporalAdmission ?? (intake.pending && intake.temporalTurn);
    if (!retained?.runId || retained.address !== runtime.address || retained.namespace !== runtime.namespace ||
        retained.taskQueue !== runtime.taskQueue) continue;
    const route = store.temporalRouteForIntake(intake.id);
    if (!route || (retained.routeAttempt !== undefined && retained.routeAttempt !== route.attempt)) continue;
    await ensureWorker(store, state, intake.id, { replaceStaleEnvironment: true });
    return true;
  }
  // No retained execution is bound to this runtime; the next Worker start uses the current environment.
  if (activationInProgress()) throw Error('Crucible activation is in progress');
  fenceWorker(state,owner,'native launch environment changed');
  await recordMissingWorkerExit(state,owner);
  return true;
}
