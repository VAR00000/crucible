import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, Connection } from '@temporalio/client';
import { ArchitectureRulesChanged, assertArchitectureRules } from '../checks/architecture.ts';
import { backendIntakeCommand } from '../agents/backend-command.ts';
import { captureInstructions } from '../contracts/engineering-skills.ts';
import { assertTemporalIssueSources, issueArgs, nextIssue } from '../project/issues.ts';
import { withTemporalIntake } from '../work/temporal-assignment-status.ts';
import { invocationTimeouts } from '../platform/timeouts.ts';
import { planningCostHold } from '../runtime/invocation-cost.ts';
import { intakeProject } from '../work/intake-workflow.ts';
import { planningSource, planningSourceText } from '../work/planning-source.ts';
import { startRoutedIntakeTurn } from './assignment-client.ts';
import { reconcileIntakeTurn } from './intake-turn-client.ts';
import { ensureTemporalWorker } from './worker-startup.mjs';
import {directAddress} from '../platform/temporal-address.ts';
import {FactoryPausedError} from '../work/factory-pause.ts';

function verifyPlanningInputs(store, turn) {
  if (turn.temporalTurn?.startIssued || turn.temporalTurn?.runId) return turn;
  const issue = turn.temporalTurnInvocation ? turn.temporalTurnIssue : nextIssue(turn);
  if (issue) return turn;
  assertTemporalIssueSources(turn.sources, 'planning');
  if (turn.planningArchitectureRules) {
    try { assertArchitectureRules(intakeProject(store, turn), turn.planningArchitectureRules); }
    catch (error) {
      if (!(error instanceof ArchitectureRulesChanged)) throw error;
      return store.updateIntake(turn.id, turn.revision, { pending: false, ready: false, lastError: error.message,
        planningReadbackFailureRevision: turn.revision + 1 });
    }
  }
  return turn;
}

/** The planner may read the committed text beside the owner's folder: through its policy, or through its own option. */
function readableSource(planned, source) {
  const { mvpReadSources: scope, args, backend } = planned;
  return { planningSource: source, stdin: planned.stdin + planningSourceText(source),
    ...(scope ? { mvpReadSources: { ...scope, directories: [...scope.directories ?? [], source.directory] } } : {}),
    ...(backend?.cli !== 'codex' ? { args: [...args, '--add-dir', source.directory] } : {}) };
}

async function reserveConsoleInvocation(store, state, turn) {
  if (turn.temporalTurnInvocation) return turn;
  const issue = nextIssue(turn);
  const project = intakeProject(store, turn);
  const invocationId = randomUUID();
  const identity = { cwd: project.repo, id: invocationId, directory: join(state, 'invocations', invocationId) };
  if (issue) {
    const spec = { ...identity, executable:process.execPath, args:issueArgs(issue.url), timeoutMs: 60_000 };
    return store.updateIntake(turn.id, turn.revision, { temporalTurnInvocation: spec, temporalTurnIssue: issue });
  }
  const selection = store.selection();
  if (turn.temporalBackend === undefined && selection.backend && (selection.active !== project.id || selection.requested)) {
    throw new Error('The qualified startup selection changed before planning');
  }
  const instructions = turn.instructions ?? captureInstructions(state);
  const backend = turn.temporalBackend === undefined ? selection.backend : turn.temporalBackend ?? undefined;
  const command = backendIntakeCommand(backend?.configuration, backend?.commands ?? {}, backend?.frozenPermissions);
  const planned = command({ ...turn, instructions }, project, undefined, undefined, store);
  const source = await planningSource(project, join(identity.directory, 'target')).catch(() => undefined);
  const spec = { ...identity, ...planned, ...(source ? readableSource(planned, source) : {}),
    ...(turn.sources?.length ? { temporalIssueSources: turn.sources } : {}),
    modelObservation: 1, timeoutMs: invocationTimeouts(project).verifier };
  return store.updateIntake(turn.id, turn.revision, { instructions, temporalTurnInvocation: spec });
}

/**
 * Reads a finished planning run back. The Worker's recovery does the same, and only this command starts the next step: when the Worker was first,
 * also before this read, the command goes on from what is stored (#1111). The same holds for a cancel that comes in between. `revision` is the one the command last saw.
 */
async function readBack(store, id, revision, read) {
  const stored = store.intake(id);
  if (stored.revision !== revision) return stored;
  try { return await read(); }
  catch (error) {
    const latest = store.intake(id);
    if (latest.revision === revision) throw error;
    return latest;
  }
}

const issued = turn => !!(turn.temporalTurn?.startIssued || turn.temporalTurn?.runId);

/** A turn that nothing issued because Crucible is paused is marked, so the worker issues it after `crucible resume`. */
function keepForResume(store, id) {
  const turn = store.intake(id);
  if (!turn.pending || issued(turn) || turn.waitsForResume) return turn;
  return store.updateIntake(id, turn.revision, { waitsForResume: true });
}

/** The worker's start of a turn kept during a pause; its usual recovery reads the result back. */
export async function issueKeptTurn(store, state, id, client, taskQueue) {
  store.assertTemporalDispatchOpen(id, 'temporalTurn');
  let turn = verifyPlanningInputs(store, store.intake(id));
  if (!turn.pending) return turn;
  turn = await readBack(store, id, turn.revision, () => reserveConsoleInvocation(store, state, turn));
  // Cancelled, or taken by another command, while its invocation was prepared.
  if (!turn.pending || !turn.temporalTurnInvocation) return turn;
  await startRoutedIntakeTurn(client, store, id, turn.temporalTurn?.revision ?? turn.revision, taskQueue,
    turn.temporalTurnInvocation, turn.temporalTurnIssue);
  return store.intake(id);
}

/** Returns the settled turn, or a pending one that a cost budget holds: it goes on once the owner re-checks it, without this command (#1121). */
export async function processConsoleTurn(store, state, id, signal, ensureWorker = ensureTemporalWorker) {
  try { return await consoleTurn(store, state, id, signal, ensureWorker); }
  catch (error) {
    if (!(error instanceof FactoryPausedError)) throw error;
    return keepForResume(store, id);
  }
}

async function consoleTurn(store, state, id, signal, ensureWorker) {
  let turn = store.intake(id);
  const answeringCase = turn.caseHold && turn.native?.input?.completed && !turn.native.owner?.retiring;
  if (!store.temporalRouteForIntake(id) || (turn.native && !answeringCase) || turn.job || turn.jobs?.length || turn.temporalAdmission) {
    throw new Error('Temporal planning needs an unassigned intake on the selected route');
  }
  if (!turn.pending) return turn;
  signal.throwIfAborted();
  const address = process.env.HERDR_TEMPORAL_ADDRESS ?? turn.temporalTurn?.address;
  let worker;
  if (turn.temporalTurn?.runId && address) {
    turn = await readBack(store, id, turn.revision, () => withTemporalIntake(store, id, address, client => reconcileIntakeTurn(client, store, id), 'temporalTurn',
      async () => {
        signal.throwIfAborted();
        worker = await ensureWorker(store, state, id);
        signal.throwIfAborted();
      }));
    if (!turn.pending) return turn;
    signal.throwIfAborted();
  }
  store.assertTemporalDispatchOpen(id, 'temporalTurn');
  turn = verifyPlanningInputs(store, turn);
  if (!turn.pending) return turn;
  worker ??= await ensureWorker(store, state, id);
  // This command goes on itself now, so the worker need not.
  turn = store.intake(id);
  if (turn.waitsForResume || turn.resumedAt) turn = store.updateIntake(id, turn.revision, { waitsForResume: undefined, resumedAt: undefined });
  const connection = await Connection.connect({ ...directAddress(worker.address), connectTimeout: 5_000 });
  try {
    const client = new Client({ connection, namespace: worker.namespace });
    while (turn.pending) {
      signal.throwIfAborted();
      store.assertTemporalDispatchOpen(id, 'temporalTurn');
      turn = verifyPlanningInputs(store, turn);
      if (!turn.pending) return turn;
      const reserving = turn;
      turn = await readBack(store, id, turn.revision, () => reserveConsoleInvocation(store, state, reserving));
      // The request changed while its invocation was prepared: a cancel ends this command, anything else is read again.
      if (!turn.pending || !turn.temporalTurnInvocation) continue;
      try {
        await connection.withDeadline(Date.now() + 10_000, () => startRoutedIntakeTurn(
          client.workflow, store, id, turn.temporalTurn?.revision ?? turn.revision, worker.taskQueue,
          turn.temporalTurnInvocation, turn.temporalTurnIssue,
        ));
      } catch (error) {
        // The Worker can finish a short read before this command has recorded its start (#1111).
        const latest = store.intake(id);
        if (latest.revision === turn.revision) throw error;
        turn = latest;
        continue;
      }
      const revision = turn.revision;
      while (turn.pending && turn.revision === revision) {
        signal.throwIfAborted();
        turn = await readBack(store, id, revision, () => connection.withDeadline(Date.now() + 5_000, () => reconcileIntakeTurn(client.workflow, store, id)));
        if (planningCostHold(store, turn)) return turn;
        if (turn.pending && turn.revision === revision) await delay(500, undefined, { signal });
      }
    }
    return turn;
  } finally { await connection.close(); }
}
