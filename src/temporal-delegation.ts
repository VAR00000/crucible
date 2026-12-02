import type { FactoryStore } from './store.ts';
import { assertNotFactoryRepository } from './self-target.ts';
import type { ticketView } from './tickets.ts';

const factoryRoot = new URL(import.meta.url.endsWith('.ts') ? '../' : '../../', import.meta.url);

/** Intakes captured before the self-target guard must not reach a Developer either. */
function assertIntakeTarget(store: FactoryStore, intake: string): void {
  const current = store.intake(intake);
  assertNotFactoryRepository(current.temporalProject?.repo ?? store.project(current.project).repo);
}

/** Tickets are bound before dispatch; a tracker problem is reported in `ticketNotice` and never stops delivery. */
export async function delegateSelectedTemporalIntake(store: FactoryStore, state: string, intake: string, revision: number, yolo?:boolean) {
  assertIntakeTarget(store, intake);
  const runtime = await import(new URL('experiments/temporal/delegate-intake.mjs', factoryRoot).href) as {
    delegateTemporalIntake(store: FactoryStore, state: string, intake: string, revision: number, ensureWorker?:undefined, client?:undefined, yolo?:boolean):
      Promise<{ engine: 'temporal'; workflowId: string; runId: string; tickets?:ReturnType<typeof ticketView>[]; ticketNotice?:string }>;
  };
  return runtime.delegateTemporalIntake(store, state, intake, revision, undefined, undefined, yolo);
}

interface WorkerRecoveryOptions {onlyIfMissing:true; startupLocked:true; environment:NodeJS.ProcessEnv}

export async function restoreTemporalWorker(store: FactoryStore, state: string, intake: string, options?:WorkerRecoveryOptions): Promise<boolean> {
  const current = store.intake(intake);
  const turn = current.temporalTurn;
  const issuedTurn = current.pending && (turn?.startIssued || turn?.runId);
  if ((!current.temporalAdmission && !issuedTurn) || !store.temporalRouteForIntake(intake)) return false;
  assertIntakeTarget(store, intake);
  const runtime = await import(new URL('experiments/temporal/worker-startup.mjs', factoryRoot).href) as {
    ensureTemporalWorker(store: FactoryStore, state: string, intake: string, options?:WorkerRecoveryOptions): Promise<unknown>;
  };
  await runtime.ensureTemporalWorker(store, state, intake, options);
  return true;
}

export async function processTemporalConsoleTurn(store: FactoryStore, state: string, intake: string, signal: AbortSignal) {
  const runtime = await import(new URL('experiments/temporal/console-turn.mjs', factoryRoot).href) as {
    processConsoleTurn(store: FactoryStore, state: string, intake: string, signal: AbortSignal): Promise<ReturnType<FactoryStore['intake']>>;
  };
  return runtime.processConsoleTurn(store, state, intake, signal);
}

export async function processTemporalNativeSources(store: FactoryStore, state: string, intake: string, signal: AbortSignal) {
  const runtime = await import(new URL('experiments/temporal/console-turn.mjs', factoryRoot).href) as {
    processNativeSources(store: FactoryStore, state: string, intake: string, signal: AbortSignal): Promise<ReturnType<FactoryStore['intake']>>;
  };
  return runtime.processNativeSources(store, state, intake, signal);
}

/** Human startup is the native launch authority; a background-relaunched Worker in another environment is handed over. */
export async function refreshStaleTemporalWorker(store: FactoryStore, state: string): Promise<boolean> {
  const owner = store.runnerIsAlive() ? store.runnerOwner() : undefined;
  if (!owner?.temporal) return false;
  const runtime = await import(new URL('experiments/temporal/worker-startup.mjs', factoryRoot).href) as {
    replaceStaleTemporalWorker(store: FactoryStore, state: string): Promise<boolean>;
  };
  return runtime.replaceStaleTemporalWorker(store, state);
}
