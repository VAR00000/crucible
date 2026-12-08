import type { FactoryStore } from './store.ts';
import {dirname} from 'node:path';
import { assertNotFactoryRepository } from './self-target.ts';
import type { ticketView } from './tickets.ts';
import type { CaseHold } from './case-dispatch.ts';
import type { WorkflowClient } from '@temporalio/client';

const factoryRoot = new URL(import.meta.url.endsWith('.ts') ? '../' : '../../', import.meta.url);

/** Intakes captured before the self-target guard must not reach a Developer either. */
export function assertIntakeTarget(store: FactoryStore, intake: string): void {
  const current = store.intake(intake);
  assertNotFactoryRepository(current.temporalProject?.repo ?? store.project(current.project).repo,undefined,false,dirname(store.filename));
}

interface GoalDispatch {
  engine:'temporal'; workflowId:string; runId:string; tickets?:ReturnType<typeof ticketView>[]; ticketNotice?:string;
}
type OwnerDispatch=GoalDispatch|{engine:'temporal';caseHold:CaseHold};

/** Tickets are bound before dispatch; a tracker problem is reported in `ticketNotice` and never stops delivery. */
export function delegateSelectedTemporalIntake(store:FactoryStore,state:string,intake:string,revision:number,yolo?:boolean):Promise<GoalDispatch>;
export function delegateSelectedTemporalIntake(store:FactoryStore,state:string,intake:string,revision:number,yolo:boolean|undefined,dispatchAsIs:boolean):Promise<OwnerDispatch>;
export async function delegateSelectedTemporalIntake(store: FactoryStore, state: string, intake: string, revision: number, yolo?:boolean, dispatchAsIs?:boolean) {
  assertIntakeTarget(store, intake);
  const runtime = await import(new URL('src/temporal/delegate-intake.mjs', factoryRoot).href) as {
    delegateTemporalIntake(store: FactoryStore, state: string, intake: string, revision: number, ensureWorker?:undefined, client?:undefined, yolo?:boolean, dispatchAsIs?:boolean):
      Promise<OwnerDispatch>;
  };
  return runtime.delegateTemporalIntake(store, state, intake, revision, undefined, undefined, yolo, dispatchAsIs);
}

export async function restoreTemporalWorker(store: FactoryStore, state: string, intake: string): Promise<boolean> {
  const current = store.intake(intake);
  const turn = current.temporalTurn;
  const issuedTurn = current.pending && (turn?.startIssued || turn?.runId);
  if ((!current.temporalAdmission && !issuedTurn) || !store.temporalRouteForIntake(intake)) return false;
  assertIntakeTarget(store, intake);
  const runtime = await import(new URL('src/temporal/worker-startup.mjs', factoryRoot).href) as {
    ensureTemporalWorker(store: FactoryStore, state: string, intake: string): Promise<unknown>;
  };
  await runtime.ensureTemporalWorker(store, state, intake);
  return true;
}

export async function processTemporalConsoleTurn(store: FactoryStore, state: string, intake: string, signal: AbortSignal) {
  const runtime = await import(new URL('src/temporal/console-turn.mjs', factoryRoot).href) as {
    processConsoleTurn(store: FactoryStore, state: string, intake: string, signal: AbortSignal): Promise<ReturnType<FactoryStore['intake']>>;
  };
  return runtime.processConsoleTurn(store, state, intake, signal);
}

export async function reconcileTemporalPlanningTurn(client: WorkflowClient, store: FactoryStore, intake: string) {
  const runtime = await import(new URL('src/temporal/intake-turn-client.ts',factoryRoot).href) as
    typeof import('./temporal/intake-turn-client.ts');
  return runtime.reconcileIntakeTurn(client,store,intake);
}

export async function processTemporalNativeSources(store: FactoryStore, state: string, intake: string, signal: AbortSignal) {
  const runtime = await import(new URL('src/temporal/console-turn.mjs', factoryRoot).href) as {
    processNativeSources(store: FactoryStore, state: string, intake: string, signal: AbortSignal): Promise<ReturnType<FactoryStore['intake']>>;
  };
  return runtime.processNativeSources(store, state, intake, signal);
}

/** Human startup is the native launch authority; a background-relaunched Worker in another environment is handed over. */
export async function refreshStaleTemporalWorker(store: FactoryStore, state: string): Promise<boolean> {
  const owner = store.runnerIsAlive() ? store.runnerOwner() : undefined;
  if (!owner?.temporal) return false;
  const runtime = await import(new URL('src/temporal/worker-startup.mjs', factoryRoot).href) as {
    replaceStaleTemporalWorker(store: FactoryStore, state: string): Promise<boolean>;
  };
  return runtime.replaceStaleTemporalWorker(store, state);
}
