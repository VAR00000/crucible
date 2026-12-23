import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, Connection } from '@temporalio/client';
import { ArchitectureRulesChanged, assertArchitectureRules } from '../checks/architecture.ts';
import { backendIntakeCommand } from '../agents/backend-command.ts';
import { captureInstructions } from '../contracts/engineering-skills.ts';
import { assertTemporalIssueSources, githubIssueArgs, nextIssue } from '../project/issues.ts';
import { withTemporalIntake } from '../work/temporal-assignment-status.ts';
import { invocationTimeouts } from '../platform/timeouts.ts';
import { intakeProject } from '../work/intake-workflow.ts';
import { startRoutedIntakeTurn } from './assignment-client.ts';
import { reconcileIntakeTurn } from './intake-turn-client.ts';
import { ensureTemporalWorker } from './worker-startup.mjs';

function verifyPlanningInputs(store, turn, sourceOnly) {
  if (sourceOnly || turn.temporalTurn?.startIssued || turn.temporalTurn?.runId) return turn;
  const issue = turn.temporalTurnInvocation ? turn.temporalTurnIssue : nextIssue(turn);
  if (issue) return turn;
  assertTemporalIssueSources(turn.sources, 'planning');
  if (turn.planningArchitectureRules) {
    try { assertArchitectureRules(intakeProject(store, turn), turn.planningArchitectureRules); }
    catch (error) {
      if (!(error instanceof ArchitectureRulesChanged)) throw error;
      return store.updateIntake(turn.id, turn.revision, { pending: false, ready: false, lastError: error.message });
    }
  }
  return turn;
}

function reserveConsoleInvocation(store, state, turn) {
  if (turn.temporalTurnInvocation) return turn;
  const issue = nextIssue(turn);
  const project = intakeProject(store, turn);
  const invocationId = randomUUID();
  const identity = { cwd: project.repo, id: invocationId, directory: join(state, 'invocations', invocationId) };
  if (issue) {
    const spec = { ...identity, executable:process.execPath, args:githubIssueArgs(issue.url), timeoutMs: 60_000 };
    return store.updateIntake(turn.id, turn.revision, { temporalTurnInvocation: spec, temporalTurnIssue: issue });
  }
  const selection = store.selection();
  if (turn.temporalBackend === undefined && selection.backend && (selection.active !== project.id || selection.requested)) {
    throw new Error('The qualified startup selection changed before planning');
  }
  const instructions = turn.instructions ?? captureInstructions(state);
  const backend = turn.temporalBackend === undefined ? selection.backend : turn.temporalBackend ?? undefined;
  const command = backendIntakeCommand(backend?.configuration, backend?.commands ?? {}, backend?.frozenPermissions);
  const spec = { ...identity, ...command({ ...turn, instructions }, project, undefined, undefined, store),
    ...(turn.sources?.length ? { temporalIssueSources: turn.sources } : {}),
    modelObservation: 1, timeoutMs: invocationTimeouts(project).verifier };
  return store.updateIntake(turn.id, turn.revision, { instructions, temporalTurnInvocation: spec });
}

export function processConsoleTurn(store, state, id, signal, ensureWorker = ensureTemporalWorker) {
  return processTurn(store, state, id, signal, ensureWorker);
}

export function processNativeSources(store, state, id, signal, ensureWorker = ensureTemporalWorker) {
  return processTurn(store, state, id, signal, ensureWorker, true);
}

/**
 * Reads a finished planning run back. The Worker's recovery does the same, and only this command starts the next step: when the Worker was first,
 * also before this read, the command goes on from what is stored (#1111). `revision` is the one the command last saw.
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

async function processTurn(store, state, id, signal, ensureWorker, sourceOnly = false) {
  let turn = store.intake(id);
  const answeringCase = !sourceOnly && turn.caseHold && turn.native?.input?.completed && !turn.native.owner?.retiring;
  if (!store.temporalRouteForIntake(id) || (!answeringCase && Boolean(turn.native) !== sourceOnly) || turn.job || turn.jobs?.length || turn.temporalAdmission) {
    throw new Error('Temporal planning needs an unassigned intake on the selected route');
  }
  const input = turn.native?.input?.id;
  const shouldProcess = intake => intake.pending && (!sourceOnly || (input && intake.native?.input?.id === input
    && !intake.native.input.completed && !intake.native.owner?.retiring && !!nextIssue(intake)));
  if (!shouldProcess(turn)) return turn;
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
    if (!shouldProcess(turn)) return turn;
    signal.throwIfAborted();
  }
  store.assertTemporalDispatchOpen(id, 'temporalTurn');
  turn = verifyPlanningInputs(store, turn, sourceOnly);
  if (!shouldProcess(turn)) return turn;
  worker ??= await ensureWorker(store, state, id);
  const connection = await Connection.connect({ address: worker.address, connectTimeout: 5_000 });
  try {
    const client = new Client({ connection, namespace: worker.namespace });
    while (shouldProcess(turn)) {
      signal.throwIfAborted();
      store.assertTemporalDispatchOpen(id, 'temporalTurn');
      turn = verifyPlanningInputs(store, turn, sourceOnly);
      if (!shouldProcess(turn)) return turn;
      turn = reserveConsoleInvocation(store, state, turn);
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
        if (turn.pending && turn.revision === revision) await delay(500, undefined, { signal });
      }
    }
    return turn;
  } finally { await connection.close(); }
}
