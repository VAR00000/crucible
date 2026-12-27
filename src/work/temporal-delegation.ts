import type { FactoryStore } from '../store.ts';
import {dirname} from 'node:path';
import { assertNotFactoryRepository } from '../platform/self-target.ts';
import type { ticketView } from './tickets.ts';
import type { WaitingReceipt } from './goal-dependencies.ts';
import type { CaseHold } from '../checks/case-dispatch.ts';
import type { WorkflowClient } from '@temporalio/client';
import { FactoryPausedError, type PausedReceipt } from './factory-pause.ts';

const factoryRoot = new URL(import.meta.url.endsWith('.ts') ? '../../' : '../../../', import.meta.url);

/** Intakes captured before the self-target guard must not reach a Developer either. */
export function assertIntakeTarget(store: FactoryStore, intake: string): void {
  const current = store.intake(intake);
  assertNotFactoryRepository(current.temporalProject?.repo ?? store.project(current.project).repo,undefined,false,dirname(store.filename));
}

interface GoalDispatch {
  engine:'temporal'; workflowId:string; runId:string; tickets?:ReturnType<typeof ticketView>[]; ticketNotice?:string;
}
type OwnerDispatch=GoalDispatch|WaitingReceipt|PausedReceipt|{engine:'temporal';caseHold:CaseHold};

/**
 * Runs the command's part of a start. When it fails, nobody comes back for a plan that was ordered to start, so the worker goes on
 * with it at its next look instead of waiting for this command (portal fault 427). A plan given back with a question starts nothing.
 */
async function orLeaveToWorker<T>(store:FactoryStore,intake:string,run:()=>Promise<T>):Promise<T> {
  store.noteStartProblem(intake);
  try{return await run();}
  catch(error){
    store.noteStartProblem(intake,(error instanceof Error?error.message:String(error)).replace(/\s+/g,' ').trim().slice(0,400));
    throw error;
  }
}

/** Tickets are bound before dispatch; a tracker problem is reported in `ticketNotice` and never stops delivery. */
export function delegateSelectedTemporalIntake(store:FactoryStore,state:string,intake:string,revision:number,yolo?:boolean):Promise<GoalDispatch|WaitingReceipt|PausedReceipt>;
export function delegateSelectedTemporalIntake(store:FactoryStore,state:string,intake:string,revision:number,yolo:boolean|undefined,dispatchAsIs:boolean,ownerStart?:boolean):Promise<OwnerDispatch>;
/** `ownerStart`: the owner starts a plan that waited for the go, which answers its planning question. */
export async function delegateSelectedTemporalIntake(store: FactoryStore, state: string, intake: string, revision: number, yolo?:boolean, dispatchAsIs?:boolean, ownerStart?:boolean) {
  assertIntakeTarget(store, intake);
  const runtime = await import(new URL('src/temporal/delegate-intake.mjs', factoryRoot).href) as {
    delegateTemporalIntake(store: FactoryStore, state: string, intake: string, revision: number, ensureWorker?:undefined, client?:undefined, yolo?:boolean, dispatchAsIs?:boolean, ownerStart?:boolean):
      Promise<OwnerDispatch>;
  };
  const start=()=>runtime.delegateTemporalIntake(store, state, intake, revision, undefined, undefined, yolo, dispatchAsIs, ownerStart);
  // A command that comes too late is refused, and the start it met is not its own.
  return store.intake(intake).revision===revision?orLeaveToWorker(store,intake,start):start();
}

export async function restoreTemporalWorker(store: FactoryStore, state: string, intake: string): Promise<boolean|'paused'> {
  const current = store.intake(intake);
  const turn = current.temporalTurn;
  const issuedTurn = current.pending && (turn?.startIssued || turn?.runId);
  if ((!current.temporalAdmission && !issuedTurn) || !store.temporalRouteForIntake(intake)) return false;
  assertIntakeTarget(store, intake);
  const runtime = await import(new URL('src/temporal/worker-startup.mjs', factoryRoot).href) as {
    ensureTemporalWorker(store: FactoryStore, state: string, intake: string): Promise<unknown>;
  };
  try { await runtime.ensureTemporalWorker(store, state, intake); }
  catch (error) {
    if (!(error instanceof FactoryPausedError)) throw error;
    return 'paused';
  }
  return true;
}

export async function processTemporalConsoleTurn(store: FactoryStore, state: string, intake: string, signal: AbortSignal) {
  const runtime = await import(new URL('src/temporal/console-turn.mjs', factoryRoot).href) as {
    processConsoleTurn(store: FactoryStore, state: string, intake: string, signal: AbortSignal): Promise<ReturnType<FactoryStore['intake']>>;
  };
  return orLeaveToWorker(store,intake,()=>runtime.processConsoleTurn(store, state, intake, signal));
}

/** The client's signature, checked there: it lives in src/temporal/, a module above. */
export type ReconcileIntakeTurn=(client:WorkflowClient,store:FactoryStore,intake:string)=>Promise<ReturnType<FactoryStore['intake']>>;

export async function reconcileTemporalPlanningTurn(client: WorkflowClient, store: FactoryStore, intake: string) {
  const runtime = await import(new URL('src/temporal/intake-turn-client.ts',factoryRoot).href) as
    {reconcileIntakeTurn:ReconcileIntakeTurn};
  return runtime.reconcileIntakeTurn(client,store,intake);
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
