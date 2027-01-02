import {maskCredentials} from '../checks/ci-log.ts';
import {requestCostRecheck} from '../runtime/invocation-cost.ts';
import {costRecheckSignal} from '../contracts/temporal-evidence-signatures.ts';
import { Client, Connection, ServiceError, WorkflowNotFoundError, WorkflowUpdateFailedError, WorkflowUpdateStage,
  type WorkflowClient, type WorkflowExecutionDescription } from '@temporalio/client';
import type proto from '@temporalio/proto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import { samePath, stateLocation } from '../platform/path-identity.ts';
import { type GoalOutcomeReceipt } from './assignment-result.ts';
import { isKeptRequest, type FactoryStore, type Intake, type TemporalAdmission } from '../store.ts';
import { temporalEvidenceLookup, type TemporalEvidenceLookup } from '../checks/recovery-evidence.ts';
import { GitDelivery, type Workspace } from '../project/git.ts';
import { HerdrAdapter } from '../agents/herdr.ts';
import {beforeStartHold,ownerOnlyAnswer,ownerQuestion,type OpenQuestion} from '../contracts/owner-question.ts';
import { finalReviewReport, projectFinalReview, type FinalReviewResult, type GoalAggregate } from './final-review.ts';
import { readPriorDiagnoses } from './temporal-diagnosis.ts';
import {observeTemporalCheckStarts,terminalEvents,type TemporalProgress,type TemporalReportSnapshot} from './temporal-workflow-reports.ts';
import {failingSteps,type FailingStep} from './failing-steps.ts';
import { retainedTemporalVerifierLocation } from './temporal-artifact-path.ts';
import { liveWorkerModel } from '../agents/native-worker-model.ts';

import { readbackUnavailable, settleAll, TemporalConnectionError, TemporalRpcError, temporalConnectTimeout, temporalReadbackRpc,
  temporalRpc, temporalWorkflowTimeout } from './temporal-rpc.ts';
import { settleObservedTickets, settleRequestedItem, settleTicket, ticketCloseFailure, ticketLabel, ticketView } from './tickets.ts';
import { blockedRoots } from '../platform/outcome-text.ts';
import { workerLogger } from '../runtime/worker-log.ts';
import {SuperagentDecisionRefused,type Decision} from '../contracts/superagent-decision.ts';
import type {RecheckRequest,RecheckResult} from '../contracts/owner-hold.ts';
import {outcomeDependentsQuery,type DependentsChoice,type OutcomeDependents,type OutcomeControlRequest,type OutcomeControlResult,type OutcomeControlState} from './temporal-outcome-control.ts';
import type {PauseAcknowledgement} from '../contracts/record-types.ts';
import {retryLocked} from '../platform/repository-lock.ts';
import {retainedTicketReports} from './ticket-verdict.ts';
import {deliveryAdmissionStalled,deliveryCancelledBeforeStart,deliveryNeverStarted,deliveryNotStartedYet,deliveryStartProblem,
  deliveryState} from '../project/delivery-start.ts';
import {ownerWaiting} from '../guard/native-command-approvals.ts';
import {CRUCIBLE_GUARD_DENIED} from '../contracts/temporal-evidence-signatures.ts';
import {directAddress} from '../platform/temporal-address.ts';

type AdmissionField = 'temporalAdmission' | 'temporalTurn';

function statusAdmissionField(intake: Intake): AdmissionField {
  return !intake.temporalAdmission && intake.temporalTurn ? 'temporalTurn' : 'temporalAdmission';
}

export function matchesTemporalAssignment(execution: WorkflowExecutionDescription, taskQueue: string, fingerprint: string, workflowType = 'invocationProof'): boolean {
  return execution.type === workflowType && execution.taskQueue === taskQueue &&
    execution.memo?.assignmentFingerprint === fingerprint;
}

export function temporalClientAddress(client:WorkflowClient):string|undefined{
  const connection=client.connection;
  if(!('options' in connection))return;
  const options=connection.options as {address?:unknown}|undefined;
  if(typeof options?.address==='string')return options.address;
}

/**
 * The route of a goal's repository, which stands in the repository itself. A folder that was renamed or deleted has none to read. The recorded
 * server and run still identify the goal then, so its hold is read and answered while the folder is away.
 */
function assignmentRoute(store:FactoryStore,intake:string,retained:TemporalAdmission|undefined):{attempt?:string}|undefined{
  return folderAway(store,intake)?{attempt:retained?.routeAttempt}:store.temporalRouteForIntake(intake);
}
const folderAway=(store:FactoryStore,intake:string)=>!existsSync(store.project(store.intake(intake).project).repo);

function retainedAssignment(store:FactoryStore,intake:string,field:AdmissionField) {
  const retained = store.intake(intake)[field];
  const route = assignmentRoute(store,intake,retained);
  if (!retained?.runId || !route ||
      (retained.routeAttempt !== undefined && retained.routeAttempt !== route.attempt)) {
    throw new Error('Intake has no acknowledged Temporal run on the selected route');
  }
  return {retained,runId:retained.runId};
}

export async function recordedTemporalAssignment(client: WorkflowClient, store: FactoryStore, intake: string,
  field: AdmissionField = 'temporalAdmission') {
  const {retained,runId}=retainedAssignment(store,intake,field);
  if(retained.namespace!==client.options.namespace)throw new Error('Intake has no acknowledged Temporal run on the selected route');
  return describeRetainedAssignment(client,retained,runId);
}

class TemporalAssignmentMismatch extends Error {}

async function describeRetainedAssignment(client: WorkflowClient, retained: TemporalAdmission, runId?: string) {
  const handle = client.getHandle(retained.workflowId, runId, { followRuns: false });
  const execution = await temporalReadbackRpc('Temporal DescribeWorkflowExecution', () => handle.describe());
  if (execution.workflowId !== retained.workflowId || !execution.runId || (runId && execution.runId !== runId)) {
    throw new Error('Temporal run does not match the retained intake assignment');
  }
  if(!matchesTemporalAssignment(execution,retained.taskQueue,retained.fingerprint,retained.workflowType))
    throw new TemporalAssignmentMismatch('Temporal run does not match the retained intake assignment');
  return { handle: runId ? handle : client.getHandle(retained.workflowId, execution.runId, { followRuns: false }), execution };
}

type DrainHistoryEvent = proto.temporal.api.history.v1.IHistoryEvent;
function rollbackChildEvidence(events: DrainHistoryEvent[], parent: WorkflowExecutionDescription, namespace: string) {
  const matched = new Set<DrainHistoryEvent>();
  const children = new Map<string, { workflowId: string; runId: string; terminal: DrainHistoryEvent }>();
  for (const event of events) {
    const initiation = event.startChildWorkflowExecutionInitiatedEventAttributes;
    if (!initiation) continue;
    const id = event.eventId?.toString();
    const { workflowId } = initiation;
    if (!id || !workflowId?.startsWith(`${parent.workflowId}/`) || children.has(workflowId) ||
      initiation.workflowType?.name !== 'invocationProof' || (initiation.namespace && initiation.namespace !== namespace)) return;
    const began = events.find(candidate => candidate.childWorkflowExecutionStartedEventAttributes?.initiatedEventId?.toString() === id);
    const child = began?.childWorkflowExecutionStartedEventAttributes?.workflowExecution;
    const startedId = began?.eventId?.toString();
    if (!began || !startedId || child?.workflowId !== workflowId || !child.runId) return;
    const end = events.find(candidate => {
      const terminal = candidate.childWorkflowExecutionCanceledEventAttributes ?? candidate.childWorkflowExecutionCompletedEventAttributes;
      return terminal?.initiatedEventId?.toString() === id && terminal.startedEventId?.toString() === startedId &&
        terminal.workflowExecution?.workflowId === workflowId && terminal.workflowExecution.runId === child.runId;
    });
    if (!end) return;
    children.set(workflowId, { workflowId, runId: child.runId, terminal: end });
    matched.add(event).add(began).add(end);
  }
  for (const event of events) {
    const request = event.requestCancelExternalWorkflowExecutionInitiatedEventAttributes;
    if (!request) continue;
    const id = event.eventId?.toString();
    const target = request.workflowExecution;
    const child = target?.workflowId ? children.get(target.workflowId) : undefined;
    if (!id || !target || !child?.terminal.childWorkflowExecutionCanceledEventAttributes || !request.childWorkflowOnly ||
      (target.runId && target.runId !== child.runId) ||
      (request.namespace && request.namespace !== namespace)) return;
    const acknowledged = events.find(candidate => {
      const cancelled = candidate.externalWorkflowExecutionCancelRequestedEventAttributes;
      return cancelled?.initiatedEventId?.toString() === id && cancelled.workflowExecution?.workflowId === child.workflowId &&
        (!cancelled.workflowExecution.runId || cancelled.workflowExecution.runId === child.runId) &&
        (!cancelled.namespace || cancelled.namespace === namespace);
    });
    if (!acknowledged) return;
    matched.add(event).add(acknowledged);
  }
  return { children, events: matched };
}

function isInitialDrainRun(event: DrainHistoryEvent | undefined, runId: string): boolean {
  const started = event?.workflowExecutionStartedEventAttributes;
  return started?.firstExecutionRunId === runId && started.originalExecutionRunId === runId && !started.continuedExecutionRunId;
}

interface DrainObservation {
  status: string; children?: DrainChild[]; activities?: DrainActivity[]; observedRun?: DrainObservation & { runId: string };
}
interface DrainChild extends DrainObservation { workflowId: string; runId?: string }
type DrainPhysical = ReturnType<HerdrAdapter['inspectInvocationProcesses']>;
type WorkspaceObservation = Awaited<ReturnType<GitDelivery['inspectWorkspace']>>;
type DrainContributor = Workspace & { key: string } & WorkspaceObservation;
interface DrainActivity {
  activityId: string; type: string; status: string; invocation?: { id: string; directory: string }; physical?: DrainPhysical;
  worktree?: { status: 'UNAVAILABLE' } | (Workspace & WorkspaceObservation);
  contributorWorktrees?: { status: 'UNAVAILABLE' } | { status: 'RECORDED'; assignments: DrainContributor[] };
}

type CompletedGoal = GoalOutcomeReceipt[] | {outcomes:GoalOutcomeReceipt[];aggregate:FinalReviewResult};

function completedOutcomeReceipts(result:CompletedGoal) {
  return Array.isArray(result)?result:result.outcomes;
}

function cancelledPendingOutcome(result:CompletedGoal|undefined,key:string) {
  return result&&completedOutcomeReceipts(result).some(receipt=>receipt.key===key&&receipt.status==='Cancelled'&&!receipt.workflowId);
}

/** The innermost cause of a failed run: Temporal's outer errors only say that the workflow or an activity failed. */
async function runFailure(handle:{result():Promise<unknown>}):Promise<string|undefined>{
  try{await handle.result();}
  catch(error){
    // A lost connection is no reason of the run: the caller reads the run again later.
    if((error as {name?:unknown}|undefined)?.name!=='WorkflowFailedError')throw error;
    let cause=error as {message?:unknown;cause?:unknown}|undefined;
    for(let next=cause?.cause;next;next=cause?.cause)cause=next as typeof cause;
    const text=typeof cause?.message==='string'?cause.message.replace(/\s+/g,' ').trim():'';
    return text?maskCredentials(text,process.env).slice(0,600):undefined;
  }
}

async function completedGoalResult(node:Awaited<ReturnType<typeof recordedTemporalAssignment>>):Promise<CompletedGoal|undefined>{
  if(node.execution.type==='goalWorkflow'&&node.execution.status.name==='COMPLETED'){
    const result:GoalOutcomeReceipt[]|{outcomes:GoalOutcomeReceipt[];aggregate:GoalAggregate}=await node.handle.result();
    return Array.isArray(result)?result:{...result,aggregate:projectFinalReview(result.aggregate)};
  }
}

type EvidenceRevision=NonNullable<TemporalEvidenceLookup['revision']>;
interface HistoricalEvidenceOptions {
  artifactRoot:string;revision?:EvidenceRevision;path?:string;errorSignature?:string;diagnosis?:string;
  matchPath:(base:string|undefined,candidate:string|undefined,path:string)=>Promise<string>;
  readPriorDiagnoses:()=>ReturnType<typeof readPriorDiagnoses>;
}
interface EvidenceMatch {
  workflowId:string;runId:string;sequence?:number;invocation?:string;candidate?:string;base?:string;
  policyHash?:string;superseded:boolean;matchesRevision?:boolean;
}

async function temporalEvidenceRuntime(){
  const root=new URL(import.meta.url.endsWith('.ts')?'../../':'../../../',import.meta.url);
  return await import(new URL('src/temporal/evidence-references.mjs',root).href) as {
    evidenceReferences(identity:{workflowId:string;runId:string},outcome:unknown,options?:{artifactRoot?:string}):Record<string,unknown>;
    historicalEvidenceReferences(identity:{workflowId:string;runId:string},outcome:unknown,options:HistoricalEvidenceOptions):Promise<Record<string,unknown>>;
    matchingEvidenceReferences(identity:{workflowId:string;runId:string},outcome:unknown,options:HistoricalEvidenceOptions):Promise<{matches:EvidenceMatch[];incomplete:boolean}>;
  };
}

async function recordedGoalOutcome(client: WorkflowClient, goal: Awaited<ReturnType<typeof recordedTemporalAssignment>>,
  key: string, events?: DrainHistoryEvent[], completed?:CompletedGoal) {
  if (goal.execution.type !== 'goalWorkflow') throw new Error('Outcome keys require a Temporal goal workflow');
  if (events && goal.execution.status.name === 'CANCELLED') {
    return recordedGoalChild(client, goal.execution, `${goal.execution.workflowId}/outcome/${key}`, events);
  }
  completed??=await completedGoalResult(goal);
  const outcomes=completed?completedOutcomeReceipts(completed)
    :await temporalReadbackRpc('Temporal QueryWorkflow (outcomeExecutions)',
      () => goal.handle.query<{key:string;workflowId?:string}[]>('outcomeExecutions'));
  const child = outcomes.find(outcome => outcome.key === key);
  if (!child?.workflowId) throw new Error('The selected goal outcome has no dispatched workflow');
  return recordedGoalChild(client, goal.execution, child.workflowId, events);
}

export async function recordedGoalChild(client: WorkflowClient, parent: WorkflowExecutionDescription, workflowId: string,
  events?: DrainHistoryEvent[]) {
  if (!events) return recordedChild(client, parent, workflowId);
  const child = rollbackChildEvidence(events, parent, client.options.namespace)?.children.get(workflowId);
  if (!child) throw Error('The retired outcome has no matching terminal child run');
  const node = await recordedChild(client, parent, workflowId, child.runId);
  const expectedStatus = child.terminal.childWorkflowExecutionCompletedEventAttributes ? 'COMPLETED' : 'CANCELLED';
  if (node.execution.status.name !== expectedStatus) throw Error('The retired outcome status does not match its recorded child history');
  return node;
}

async function recordedChild(client: WorkflowClient, parent: WorkflowExecutionDescription, workflowId: string, runId?: string) {
  const execution = await temporalReadbackRpc('Temporal DescribeWorkflowExecution (outcome)',
    () => client.getHandle(workflowId, runId, { followRuns: false }).describe());
  if (execution.workflowId !== workflowId || (runId && execution.runId !== runId) || execution.parentExecution?.workflowId !== parent.workflowId ||
      execution.parentExecution.runId !== parent.runId || execution.type !== 'invocationProof' ||
      execution.taskQueue !== parent.taskQueue) {
    throw new Error('The child execution does not match its retained parent run');
  }
  return { handle: client.getHandle(workflowId, execution.runId, {followRuns:false}), execution };
}

async function recordedEvidenceOutcome(client:WorkflowClient,
  goal:Awaited<ReturnType<typeof recordedTemporalAssignment>> & {events?:DrainHistoryEvent[]},key:string,allowBlocked=false){
  const status=goal.execution.status.name;
  if(status==='COMPLETED')return recordedGoalOutcome(client,goal,key,goal.events);
  if(status!=='RUNNING')throw Error('Evidence lookup needs a running or completed Temporal goal');
  const receipt=(await goal.handle.query<GoalOutcomeReceipt[]>('outcomeReceipts')).find(outcome=>outcome.key===key);
  if(!receipt?.workflowId||!['Completed','Delivered',...(allowBlocked?['Blocked']:[])].includes(receipt.status)){
    throw Error('The selected outcome has no settled verification on the active goal');
  }
  return recordedChild(client,goal.execution,receipt.workflowId);
}

interface WorkerViews {
  invocation?: { id:string; directory:string };
  children: string[];
  phase?: string;
}

export async function routedTemporalWorkerViews(client: WorkflowClient, store: FactoryStore, intake: string) {
  return temporalWorkerViews(client,await recordedTemporalAssignment(client,store,intake));
}

async function temporalWorkerViews(client: WorkflowClient, root:Awaited<ReturnType<typeof recordedTemporalAssignment>>,
  observePhase?:(phase:string)=>void) {
  const visit=async(node:typeof root):Promise<NonNullable<WorkerViews['invocation']>[]>=>{
    if(node.execution.status.name!=='RUNNING')return [];
    const view=await temporalReadbackRpc('Temporal QueryWorkflow (activeWorkerViews)',()=>node.handle.query<WorkerViews>('activeWorkerViews'));
    if(view.phase)observePhase?.(view.phase);
    const descendants=await settleAll(view.children.map(async workflowId=>{
      try{return await visit(await recordedChild(client,node.execution,workflowId));}
      catch(error){if(error instanceof WorkflowNotFoundError)return [];throw error;}
    }));
    return [...(view.invocation?[retainedTemporalVerifierLocation(view.invocation)]:[]),...descendants.flat()];
  };
  return visit(root);
}

/** The failing steps of a run and everything below it. Reads descriptions only, because a workflow that fails answers no query. */
async function readFailingSteps(client:WorkflowClient,execution:WorkflowExecutionDescription):Promise<FailingStep[]>{
  if(execution.status.name!=='RUNNING')return [];
  const children=await settleAll((execution.raw.pendingChildren??[]).map(async({workflowId,runId})=>{
    if(!workflowId||!runId)return [];
    // A child that is gone has no failing step. Any other error leaves the answer open, so that nothing told before counts as over.
    try{return await readFailingSteps(client,await client.getHandle(workflowId,runId,{followRuns:false}).describe());}
    catch(error){if(error instanceof WorkflowNotFoundError)return [];throw error;}
  }));
  return [...failingSteps(execution.workflowId,execution.runId,execution.raw,Date.now()),...children.flat()];
}

/** The failing steps of a goal that answers no query, and of a planning turn, which has no report. */
export async function inspectFailingSteps(retained:TemporalAdmission,address:string):Promise<FailingStep[]>{
  return withTemporalBinding(retained,retained.address??address,async client=>
    readFailingSteps(client,(await describeRetainedAssignment(client,retained,retained.runId)).execution));
}

export function inspectTemporalWorkerViews(store:FactoryStore,intake:string,address:string){
  return withTemporalIntake(store,intake,address,client=>routedTemporalWorkerViews(client,store,intake));
}

function historyCounters({ historyLength, historySize }: Pick<WorkflowExecutionDescription, 'historyLength' | 'historySize'>) {
  return { events: historyLength, ...(historySize === undefined ? {} : { bytes: historySize }) };
}

export async function routedAssignmentStatus(client: WorkflowClient, store: FactoryStore, intake: string, outcome?: string,
  onGoalRunning?: (running: boolean) => void):
  Promise<Awaited<ReturnType<typeof assignmentStatus>> & {
    workers?: NonNullable<ReturnType<typeof liveWorkerModel>>[];outcome?:string;outcomeDispatch?:'pending';phase?:string;
    actions?: {action:'retry';label:string;outcome:string}[];
  }> {
  const goal = await recordedTemporalAssignment(client, store, intake);
  const {runId,status:executionStatus}=goal.execution;
  onGoalRunning?.(deliveryState(store.intake(intake),undefined,undefined,
    {runId,status:executionStatus.name}).kind==='running'&&executionStatus.name==='RUNNING');
  const completed=outcome?await completedGoalResult(goal):undefined;
  const selected=outcome&&goal.execution.type==='goalWorkflow'&&goal.execution.status.name==='RUNNING'
    ?await temporalReadbackRpc('Temporal QueryWorkflow (outcomeControl)',()=>goal.handle.query<OutcomeControlState,[string]>('outcomeControl',outcome))
    :undefined;
  if(selected?.state==='pending')return {...assignmentSummary(goal.execution),outcome,outcomeDispatch:'pending',control:selected.control};
  if(outcome&&(selected?.state==='closed'&&selected.cancelled||cancelledPendingOutcome(completed,outcome)))
    return {...assignmentSummary(goal.execution),outcome,status:'CANCELLED'};
  const node = selected?.state==='dispatched' ? await recordedChild(client,goal.execution,selected.workflowId,selected.runId)
    :outcome ? await recordedGoalOutcome(client, goal, outcome, undefined, completed) : goal;
  let status: Awaited<ReturnType<typeof assignmentStatus>>;
  try { status = await assignmentStatus(node, !!outcome); }
  catch(error) {
    if(node.execution.status.name!=='RUNNING'||!statusReadbackUnavailable(error)||store.runnerIsAlive())throw error;
    return {...assignmentSummary(node.execution),...(outcome?{outcome}:{})};
  }
  const phases = new Set<string>();
  const views = status.status === 'RUNNING' ? await temporalWorkerViews(client,node,phase=>phases.add(phase)).catch(error=>{
    if(error instanceof WorkflowNotFoundError||readbackUnavailable(error))return [];
    throw error;
  }) : [];
  const workers = views.flatMap(({directory,id})=>liveWorkerModel(directory,id)??[]);
  const bindings=goal.execution.type==='goalWorkflow'?store.tickets(intake)
    .filter(binding=>binding.ticket&&binding.settlement?.outcome!=='Delivered'&&(!outcome||binding.outcome===outcome)):[];
  let receipts:GoalOutcomeReceipt[]='outcomeReceipts' in status?status.outcomeReceipts:[];
  if(bindings.length&&goal.execution.status.name==='RUNNING'){
    receipts=await temporalReadbackRpc('Temporal QueryWorkflow (outcomeReceipts)',()=>goal.handle.query<GoalOutcomeReceipt[]>('outcomeReceipts'));
  }else if(bindings.length&&outcome){
    receipts=Array.isArray(completed)?completed:completed?.outcomes??[];
  }
  const actions=receipts.flatMap(receipt=>
    receipt.status==='Blocked'&&!receipt.cancelled&&receipt.failureCode===CRUCIBLE_GUARD_DENIED&&bindings.some(binding=>binding.outcome===receipt.key)?
      [{action:'retry' as const,label:'Run again',outcome:receipt.key}]:[]);
  const phase=[...phases].sort()[0];
  return { ...status, ...(outcome?{outcome}:{}), ...(phase?{phase}:{}), ...(workers.length ? {workers} : {}), ...(actions.length?{actions}:{}) };
}

function assignmentSummary(execution:WorkflowExecutionDescription) {
  return {workflowId:execution.workflowId,runId:execution.runId,status:execution.status.name,history:historyCounters(execution)};
}

async function assignmentStatus({handle,execution}:Awaited<ReturnType<typeof recordedTemporalAssignment>>,
  includeEvidence:boolean,artifactRoot?:string) {
  const { status } = execution;
  const completedGoal=await completedGoalResult({handle,execution});
  const evidence=includeEvidence&&status.name==='COMPLETED'
    ?(await temporalEvidenceRuntime()).evidenceReferences(execution,await handle.result(),{artifactRoot}):undefined;
  return {
    ...assignmentSummary(execution),
    ...(evidence?{evidence}:{}),
    ...(status.name==='CANCELLED'&&execution.memo?.unconfirmedVerifierStop
      ?{unconfirmedVerifierStop:execution.memo.unconfirmedVerifierStop}:{}),
    ...(status.name === 'RUNNING' ? { control: await temporalReadbackRpc('Temporal QueryWorkflow (controlState)',
      () => handle.query<PauseAcknowledgement&{revision?:number}>('controlState')) } : {}),
    ...(execution.type === 'goalWorkflow' && status.name === 'RUNNING'
      ? { outcomes: await temporalReadbackRpc('Temporal QueryWorkflow (outcomeExecutions)',
        () => handle.query('outcomeExecutions')) } : {}),
    ...(completedGoal ? (Array.isArray(completedGoal) ? { outcomeReceipts: notStarted(completedGoal) }
      : { outcomeReceipts: notStarted(completedGoal.outcomes), aggregate: completedGoal.aggregate }) : {}),
  };
}

/** A Blocked receipt of a ticket that never ran says so and names the ticket that actually stopped. */
function notStarted<T extends {key:string;status:string;cancelled?:boolean;blockedBy?:string[]}>(receipts:T[]):(T&{state?:string})[]{
  return receipts.map(receipt=>{
    const roots=receipt.status==='Blocked'?blockedRoots(receipts,receipt.key):[];
    const cancelled=roots.every(key=>receipts.some(item=>item.key===key&&(item.cancelled||item.status==='Cancelled')));
    return roots.length?{...receipt,state:`Not started: waits for ${roots.join(' and ')}, which ${cancelled?'was cancelled':'is blocked'}`}:receipt;
  });
}

export async function withTemporalIntake<T>(
  store: FactoryStore, intake: string, address: string, use: (client: WorkflowClient) => Promise<T>,
  field: AdmissionField = 'temporalAdmission', recover?: () => Promise<void>, endpointOverride?:string,
): Promise<T> {
  const retained = store.intake(intake)[field];
  if (!retained?.runId || !assignmentRoute(store,intake,retained)) {
    throw new Error('Intake has no acknowledged Temporal run on the selected route');
  }
  const endpoint = endpointOverride ?? process.env.HERDR_TEMPORAL_ADDRESS ?? retained.address ?? address;
  return withTemporalBinding(retained,endpoint,use,recover);
}

async function withTemporalBinding<T>(retained:TemporalAdmission, endpoint:string,
  use:(client:WorkflowClient)=>Promise<T>, recover?:()=>Promise<void>):Promise<T> {
  const connection = Connection.lazy({ ...directAddress(endpoint), connectTimeout: temporalConnectTimeout });
  let connected = false;
  try {
    await connection.ensureConnected();
    connected = true;
    const client = new Client({ connection, namespace: retained.namespace });
    return await connection.withDeadline(Date.now() + temporalWorkflowTimeout, () => use(client.workflow));
  } catch (error) {
    if (!recover || (connected && !readbackUnavailable(error)))
      throw connected?error:new TemporalConnectionError(endpoint,error);
  } finally { await connection.close(); }
  await recover();
  return withTemporalBinding(retained,endpoint,use);
}

type StartCancellation = {status:'cancellation-requested'|'already-ended';runId:string};

/** Reconcile only the retained delivery identity. A failed read leaves the start fenced. */
export async function reconcileDeliveryStart(store:FactoryStore,intake:Intake,address:string,
  client?:WorkflowClient,signal?:AbortSignal,stalledReason?:string):Promise<boolean>{
  return !!await resolveDeliveryStart(store,intake,address,client,signal,false,stalledReason);
}

async function resolveDeliveryStart(store:FactoryStore,intake:Intake,address:string,
  client?:WorkflowClient,signal?:AbortSignal,cancelQueued=false,stalledReason=deliveryAdmissionStalled):Promise<boolean|StartCancellation>{
  const state=deliveryState(intake,store.projects().find(project=>project.id===intake.project));
  if(signal?.aborted||state.kind==='idle'||state.kind==='waiting'||state.kind==='ended')return false;
  const admission=state.admission,cancel=admission?.cancelStartRequested;
  if(!cancel&&(state.kind==='running'||state.kind==='starting'||state.kind==='queued'&&!state.stalled&&!cancelQueued))
    return false;
  const unchanged=()=>isDeepStrictEqual(store.intake(intake.id),intake);
  if(!unchanged())return false;
  const route=store.temporalRouteForIntake(intake.id);
  if(!route||!samePath(route.state,store.filename)||admission?.routeAttempt&&admission.routeAttempt!==route.attempt)
    throw Error('Delivery start needs its selected Temporal route.');
  if(state.kind==='queued')
    return store.settleUnstartedDelivery(intake,route.attempt,cancelQueued?deliveryCancelledBeforeStart:stalledReason);

  const retained=state.admission,endpoint=retained.address??address;
  const resolve=async (workflow:WorkflowClient)=>{
    if(workflow.options.namespace!==retained.namespace||temporalClientAddress(workflow)!==endpoint)
      throw Error('Delivery start belongs to a different Temporal binding.');
    let recorded:Awaited<ReturnType<typeof describeRetainedAssignment>>;
    try{
      recorded=await describeRetainedAssignment(workflow,retained,retained.runId);
    }catch(error){
      if(retained.runId)throw error;
      const reason=error instanceof TemporalAssignmentMismatch?'The workflow at the retained ID did not match the delivery assignment.':
        error instanceof WorkflowNotFoundError?deliveryNeverStarted:undefined;
      if(!reason)throw error;
      return !signal?.aborted&&store.settleUnstartedDelivery(intake,route.attempt,reason);
    }
    if(signal?.aborted||!unchanged())return false;
    const {execution,handle}=recorded,runId=execution.runId;
    const closed=cancel&&deliveryState({...intake,temporalAdmission:{...retained,runId}},undefined,
      undefined,{runId,status:execution.status.name}).kind==='ended';
    if(cancel&&!closed){
      await handle.cancel();
      await settleCancelledTickets(store,intake.id);
    }
    await retryLocked(()=>store.recordTemporalAdmission(intake.id,{...retained,address:endpoint},runId,cancel));
    return cancel?{status:closed?'already-ended':'cancellation-requested',runId} as const:true;
  };
  return client?client.withDeadline(Date.now()+5000,()=>resolve(client)):withTemporalBinding(retained,endpoint,resolve);
}

/** Server-side Describe works for paused and owner-waiting goals while their worker is absent. */
export function workerIntakeCandidates(store:FactoryStore) {
  const worker=store.runnerOwner()?.temporal;
  return store.intakes().reverse().flatMap(intake=>{
    const retained=intake.temporalAdmission ?? (intake.pending ? intake.temporalTurn : undefined);
    if(!retained || (intake.temporalAdmission ? deliveryState(intake).kind==='queued' :
      !retained.runId&&retained.startIssued===false)) return [];
    if(worker && (retained.taskQueue!==worker.taskQueue || retained.namespace!==worker.namespace ||
      (retained.address && retained.address!==worker.address))) return [];
    return [{id:intake.id,retained}];
  });
}

export function workerIntakeHasRoute(store:FactoryStore,{id,retained}:ReturnType<typeof workerIntakeCandidates>[number]):boolean {
  try {
    const route=store.temporalRouteForIntake(id);
    return !!route && samePath(route.state,store.filename) &&
      (retained.routeAttempt===undefined || retained.routeAttempt===route.attempt);
  } catch(error) {
    workerLogger(dirname(store.filename))('observation-error',{detail:`Could not resolve the worker route for intake ${id}. ${String(error)}`});
    return false;
  }
}

/** A request kept during a pause has no run to describe, but only a worker starts it, so it is work for one. */
export function keptWorkerIntake(store:FactoryStore):string|undefined {
  return store.intakes().find(intake=>isKeptRequest(intake)&&workerIntakeHasRoute(store,{id:intake.id,retained:{} as Intake['temporalAdmission']&object}))?.id;
}

export async function activeWorkerIntake(store:FactoryStore,candidates=workerIntakeCandidates(store)):Promise<string|undefined> {
  let failure:unknown;
  for(let offset=0;offset<candidates.length;offset+=8) {
    const observations=await Promise.allSettled(candidates.slice(offset,offset+8).map(async ({id,retained})=>{
      const {execution}=await withTemporalBinding(retained,retained.address??'127.0.0.1:7233',
        client=>describeRetainedAssignment(client,retained,retained.runId));
      if(execution.status.name==='RUNNING' && workerIntakeHasRoute(store,{id,retained})) return id;
    }));
    for(const result of observations) {
      if(result.status==='fulfilled' && result.value) return result.value;
      if(result.status==='rejected' && !missingHistory(result.reason)) failure??=result.reason;
    }
  }
  const kept=keptWorkerIntake(store);
  if(kept) return kept;
  if(failure) throw failure;
}

/** Dismissal only needs the exact goal's lifecycle, with no worker or tracker effects. */
export async function temporalIntakeFinished(store:FactoryStore,intake:Intake):Promise<boolean>{
  const retained=intake.temporalAdmission;
  if(!retained?.runId)return false;
  // A run that the server no longer has cannot continue (#1045).
  if(folderAway(store,intake.id)){
    const status=await withTemporalBinding(retained,process.env.HERDR_TEMPORAL_ADDRESS??retained.address??'127.0.0.1:7233',async client=>
      (await describeRetainedAssignment(client,retained,retained.runId)).execution.status.name).catch(error=>{if(missingHistory(error))return undefined;throw error;});
    return !status||deliveryState(intake,undefined,undefined,{runId:retained.runId,status}).kind==='ended';
  }
  const route=store.temporalRouteForIntake(intake.id);
  if(retained.address&&retained.routeAttempt&&retained.routeAttempt!==route?.attempt&&store.retiredTemporalAssignmentState(intake)){
    const status=await inspectRetiredTemporalAssignment(retained,retained.address,retained.runId);
    return deliveryState(intake,undefined,undefined,status).kind==='ended';
  }
  return withTemporalIntake(store,intake.id,'127.0.0.1:7233',async client=>{
    const {execution}=await recordedTemporalAssignment(client,store,intake.id);
    return deliveryState(intake,undefined,undefined,{runId:execution.runId,status:execution.status.name}).kind==='ended';
  });
}

function pendingDeliveryStatus(store:FactoryStore,current:Intake,outcome?:string) {
  if(outcome&&!current.temporalAdmission)return;
  const state=deliveryState(current,store.projects().find(project=>project.id===current.project));
  if(state.kind==='waiting')return {workflowId:undefined,runId:undefined,status:'WAITING_ON_GOAL' as const,
    diagnostic:`waiting on goal ${state.goal}: ${state.title}`,goal:state.goal};
  if(state.kind==='queued')return {workflowId:state.admission?.workflowId,status:'START_NOT_ISSUED' as const,
    diagnostic:outcome?'queued, start not issued':deliveryStartProblem(state)?.step??deliveryNotStartedYet,runId:undefined};
  if(state.kind==='starting'||state.kind==='never-started')
    return {workflowId:state.admission.workflowId,runId:undefined,status:'START_UNACKNOWLEDGED' as const,
      ...(state.kind==='never-started'?{diagnostic:deliveryStartProblem(state)?.step}:{})};
  if(state.kind==='ended'&&state.failure)
    return {workflowId:undefined,runId:undefined,status:'DELIVERY_START_ENDED' as const,diagnostic:state.failure};
}

export async function inspectTemporalIntake(store: FactoryStore, intake: string, address: string, outcome?: string,
  {readOnly=false,onGoalRunning}: {readOnly?:boolean;onGoalRunning?:(running:boolean)=>void}={}):
  Promise<(Awaited<ReturnType<typeof routedAssignmentStatus>> & { workflowType?: 'intakeTurnWorkflow'; retired?: true;
    tickets?: ReturnType<typeof ticketView>[] }) | NonNullable<ReturnType<typeof pendingDeliveryStatus>>> {
  const current = store.intake(intake);
  const delivery=pendingDeliveryStatus(store,current,outcome);
  if(delivery)return delivery;
  const field = statusAdmissionField(current);
  const planning = field === 'temporalTurn';
  if (planning && outcome) throw new Error('Outcome keys require a Temporal goal workflow');
  const retained = current[field];
  if (retained?.address && retained.runId && retained.routeAttempt && assignmentRoute(store,intake,retained)?.attempt !== retained.routeAttempt) {
    const state = store.retiredTemporalAssignmentState(current, field);
    if (state) {
      const status = await inspectRetiredTemporalAssignment(retained, retained.address, retained.runId,
        outcome ? { key: outcome, artifactRoot: temporalArtifactRoot(state, current, retained) } : undefined);
      onGoalRunning?.(false);
      return status;
    }
  }
  if (planning) {
    return withTemporalIntake(store, intake, address, async client => {
      const { execution } = await recordedTemporalAssignment(client, store, intake, 'temporalTurn');
      const invocation=current.temporalTurnInvocation;
      const worker=execution.status.name==='RUNNING'&&invocation?liveWorkerModel(invocation.directory,invocation.id):undefined;
      return { workflowId: execution.workflowId, runId: execution.runId, status: execution.status.name,
        workflowType: 'intakeTurnWorkflow' as const, history: historyCounters(execution),...(worker?{workers:[worker]}:{}) };
    }, 'temporalTurn');
  }
  const status = await withTemporalIntake(store, intake, address, client => routedAssignmentStatus(client, store, intake, outcome, onGoalRunning));
  if (outcome) return status;
  // A finished goal settles its tickets the delivery activity did not (Blocked, Cancelled, or a missed close).
  const tickets = readOnly?store.tickets(intake):await settleObservedTickets(store, intake, status);
  const requested = store.requestedTicket(intake), item = requested?.ticket && ticketView(requested);
  return tickets.length ? { ...status, tickets: tickets.map(ticketView), ...(item ? { requestedItem: { ...item, outcome: undefined, created: undefined } } : {}) } : status;
}

async function inspectRetiredTemporalAssignment(retained: TemporalAdmission, address: string, runId: string,
  outcome?: { key: string; artifactRoot: string }) {
  const connection = await Connection.connect({ ...directAddress(address), connectTimeout: 5_000 })
    .catch(error=>{throw new TemporalConnectionError(address,error);});
  try {
    const client = new Client({ connection, namespace: retained.namespace }).workflow;
    return await connection.withDeadline(Date.now() + 5_000, async () => {
      const root = await describeRetiredTemporalAssignment(client, retained, runId);
      if (outcome) {
        const completed=await completedGoalResult(root);
        if(cancelledPendingOutcome(completed,outcome.key))
          return {...assignmentSummary(root.execution),outcome:outcome.key,status:'CANCELLED' as const,retired:true as const};
        const child = await recordedGoalOutcome(client, root, outcome.key, root.events, completed);
        return { ...await assignmentStatus(child, true, outcome.artifactRoot), retired: true as const };
      }
      const { execution } = root;
      return { workflowId: execution.workflowId, runId, status: execution.status.name, retired: true as const,
        ...(retained.workflowType === 'intakeTurnWorkflow' ? { workflowType: 'intakeTurnWorkflow' as const } : {}),
        history: historyCounters(execution) };
    });
  } finally { await connection.close(); }
}

async function describeRetiredTemporalAssignment(client: WorkflowClient, retained: TemporalAdmission, runId: string) {
  const node = await describeRetainedAssignment(client, retained, runId);
  const { events } = await node.handle.fetchHistory();
  const last = events?.at(-1);
  const status = node.execution.status.name;
  const terminal = status === 'CANCELLED' ? last?.workflowExecutionCanceledEventAttributes :
    status === 'COMPLETED' ? last?.workflowExecutionCompletedEventAttributes : undefined;
  if (!events || !terminal || node.execution.parentExecution || !isInitialDrainRun(events[0], runId)) {
    throw new Error('Retired assignment has no matching terminal history');
  }
  return { ...node, events };
}

export async function inspectTemporalGoalReceipts(store:FactoryStore,intake:string,address:string):Promise<TemporalReportSnapshot>{
  return withTemporalIntake(store,intake,address,async client=>{
    const goal=await recordedTemporalAssignment(client,store,intake);
    const {runId,status}=goal.execution;
    const result=await completedGoalResult(goal);
    if(result){
      const receipts=Array.isArray(result)?result:result.outcomes;
      return {runId,status:status.name,receipts,...(Array.isArray(result)?{}:finalReviewReport(result.aggregate))};
    }
    const receipts=status.name==='RUNNING'?await goal.handle.query<GoalOutcomeReceipt[]>('outcomeReceipts'):[];
    return {runId,status:status.name,receipts};
  });
}

async function cleanupStopConfirmed(client:WorkflowClient,node:Awaited<ReturnType<typeof recordedTemporalAssignment>>):Promise<boolean>{
  const {execution,handle}=node,status=execution.status.name;
  if((status!=='COMPLETED'&&status!=='CANCELLED')||execution.memo?.unconfirmedVerifierStop||execution.raw?.pendingActivities?.length||
    execution.raw?.pendingChildren?.length)return false;
  if(status==='COMPLETED'&&execution.type==='invocationProof'){
    const result=await handle.result() as {state?:string;directory?:string;unconfirmedVerifierStop?:true;
      verification?:{resumeCondition?:string}}|undefined;
    if(!result||typeof result.state!=='string'||typeof result.directory!=='string'||result.unconfirmedVerifierStop||
      result.verification?.resumeCondition?.startsWith('Confirm the exact replacement verifier'))return false;
  }
  const {events}=await handle.fetchHistory(),last=events?.at(-1);
  const terminal=status==='COMPLETED'?last?.workflowExecutionCompletedEventAttributes:last?.workflowExecutionCanceledEventAttributes;
  const recorded=terminal&&events&&rollbackChildEvidence(events,execution,client.options.namespace);
  if(!recorded)return false;
  const stopped=await settleAll([...recorded.children.values()].map(async child=>{
    const descendant=await recordedChild(client,execution,child.workflowId,child.runId);
    const expected=child.terminal.childWorkflowExecutionCompletedEventAttributes?'COMPLETED':'CANCELLED';
    return descendant.execution.status.name===expected&&cleanupStopConfirmed(client,descendant);
  }));
  return stopped.every(Boolean);
}

/** Cleanup reads exact goal history without settling tracker tickets or inspecting live panes. */
export async function observeCleanupGoal(store:FactoryStore,intake:Intake){
  const retained=intake.temporalAdmission;
  if(retained?.workflowType!=='goalWorkflow'||!retained.runId)return;
  const route=store.temporalRouteForIntake(intake.id);
  const retired=!route||!!retained.routeAttempt&&route.attempt!==retained.routeAttempt;
  if(retired&&!store.retiredTemporalAssignmentState(intake))return;
  const address=(retired?undefined:process.env.HERDR_TEMPORAL_ADDRESS)??retained.address??'127.0.0.1:7233';
  const connection=Connection.lazy({...directAddress(address),connectTimeout:temporalConnectTimeout});
  try{
    await temporalRpc(`Temporal cleanup connection at ${address}`,()=>connection.ensureConnected());
    const client=new Client({connection,namespace:retained.namespace}).workflow;
    return await connection.withDeadline(Date.now()+temporalWorkflowTimeout,async()=>{
      const node=retired?await describeRetiredTemporalAssignment(client,retained,retained.runId!)
        :await recordedTemporalAssignment(client,store,intake.id);
      const {status,closeTime,startTime}=node.execution;
      if(status.name==='RUNNING'){
        const receipts=await node.handle.query<GoalOutcomeReceipt[]>('outcomeReceipts');
        return {active:true,cancelled:false,startedAt:startTime.getTime(),receipts};
      }
      const result=await completedGoalResult(node).catch(()=>undefined);
      const receipts=Array.isArray(result)?result:result?.outcomes;
      const safeToReclaim=(status.name!=='COMPLETED'||Array.isArray(receipts))&&
        !receipts?.some(receipt=>receipt.unconfirmedVerifierStop||receipt.waiting?.resumeCondition.startsWith('Confirm the exact replacement verifier'))&&
        await cleanupStopConfirmed(client,node).catch(()=>false);
      return {active:false,cancelled:status.name==='CANCELLED',startedAt:startTime.getTime(),closedAt:closeTime?.getTime(),
        reclaimable:safeToReclaim,receipts:receipts??[]};
    });
  }finally{await connection.close();}
}

/** Exact parent/child binding supplies intermediate source handoffs as well as final receipts. */
const jointHoldPrefix=(workflowId:string,runId:string)=>`joint-publication:${workflowId}:${runId}:`;

async function jointPublicationHoldChild(client:WorkflowClient,parent:WorkflowExecutionDescription,hold:string){
  const [,workflowId,runId,id]=/^joint-publication:(.+):([^:]+):(H\d+)$/.exec(hold)??[];
  if(!workflowId?.startsWith(parent.workflowId+'/integration/')||!runId||!id)
    throw Error('Invalid joint publication hold identity');
  return {...await recordedChild(client,parent,workflowId,runId),hold:id};
}

export async function inspectTemporalGoalReports(store:FactoryStore,intake:string,address:string,mode?:'dashboard'):Promise<TemporalReportSnapshot>{
  const observe=async(client:WorkflowClient,goal:Awaited<ReturnType<typeof recordedTemporalAssignment>>):Promise<TemporalReportSnapshot>=>{
    const {runId,status}=goal.execution;
    const timing=mode==='dashboard'?{startedAt:goal.execution.startTime.toISOString(),closedAt:goal.execution.closeTime?.toISOString()}:{};
    const result=await completedGoalResult(goal);
    const readProgress=async(key:string,workflowId:string,childRunId?:string,active?:TemporalReportSnapshot['invocations'])=>{
      const child=await recordedChild(client,goal.execution,workflowId,childRunId);
      // A finished outcome is rebuilt from its result: querying a closed workflow needs a live worker and can take many seconds.
      const finished=mode==='dashboard'&&child.execution.status.name==='COMPLETED';
      const report=finished?{events:[],revision:0,controlRevision:0,paused:false}:
        await child.handle.query<Omit<TemporalProgress,'key'|'workflowId'|'runId'>>('workflowReports');
      if(report.needs)report.needs=ownerQuestion(report.needs);
      const observation=observeTemporalCheckStarts(report,active);
      const scheduled=mode==='dashboard' ? child.execution.raw.pendingActivities?.find(activity=>activity.state===1 && (activity.attempt??1)<=1) : undefined;
      const seconds=scheduled ? scheduled.scheduledTime?.seconds : undefined;
      const activityWait=scheduled?.activityType?.name ? {name:scheduled.activityType.name,
        at:seconds!=null?new Date(Number(seconds)*1000).toISOString():undefined}:undefined;
      const checkPrefix=workflowId+'/check/';
      const pendingChecks=mode==='dashboard' && !observation.paused && ['Verified','Integrating'].includes(observation.events.at(-1)?.stage??'')
        ? child.execution.raw.pendingChildren?.filter(pending=>pending.workflowId?.startsWith(checkPrefix)) : undefined;
      let legacyCheck:TemporalProgress['legacyCheck'];
      if (pendingChecks?.length===1) {
        const pending=pendingChecks[0]!;
        if (pending.workflowId && pending.runId) {
          try {
            const check=await recordedChild(client,child.execution,pending.workflowId,pending.runId);
            const {invocation}=await temporalReadbackRpc('Temporal QueryWorkflow (active check)',
              ()=>check.handle.query<{invocation:{id:string;directory:string}}>('resumeCheckpoint'));
            if (check.execution.status.name==='RUNNING' && checkPrefix+invocation.id===pending.workflowId)
              legacyCheck={id:invocation.id,directory:invocation.directory,at:check.execution.startTime.toISOString()};
          } catch {/* The check may have already settled between observations. */}
        }
      }
      if(mode!=='dashboard'||child.execution.status.name!=='COMPLETED')
        return {key,workflowId,runId:child.execution.runId,...observation,...(mode==='dashboard'?{executionStatus:child.execution.status.name}:{}),
          ...(activityWait?{activityWait}:{}),...(legacyCheck?{legacyCheck}:{})};
      type CheckTime=NonNullable<TemporalProgress['checkTimes']>[number];
      type TimedCheck = {invocation:string;reusedFrom?:string;failure?:string;failureCode?:string;exitCode?:number;state?:string;
        verificationTiming?:Omit<CheckTime,'invocation'|'result'>};
      const terminal = await child.handle.result() as {checks?:TimedCheck[];integrationChecks?:TimedCheck[];failure?:string;
        verification?:NonNullable<TemporalProgress['stop']>['verification'];delivery?:{finding?:string;reason?:string};aggregate?:FinalReviewResult;
        ticketIntegration?:TemporalProgress['ticketIntegration']}&Parameters<typeof terminalEvents>[0];
      const checks=[...(terminal.checks??[]),...(terminal.integrationChecks??[])];
      const checkTimes=checks.flatMap((item):CheckTime[]=>{
        if(item.reusedFrom||!item.verificationTiming)return [];
        let result:CheckTime['result'];
        if(item.failureCode==='INVOCATION_DEADLINE')result={status:'timed out',detail:item.failure};
        else if(item.failureCode==='OBSOLETE_CHECK_INPUT')result={status:'superseded',detail:item.failure};
        else if(item.failure||item.failureCode||typeof item.exitCode==='number'&&item.exitCode!==0)
          result={status:'failed',detail:item.failure??(item.exitCode!==undefined?`Exit code ${item.exitCode}`:undefined)};
        else if(item.state==='completed'&&item.exitCode===0)result={status:'passed'};
        return [{invocation:item.invocation,...item.verificationTiming,result}];
      });
      const verification=terminal.verification;
      const stop={failure:terminal.failure,checkFailure:checks.findLast(item=>item.failure)?.failure,
        ...(terminal.aggregate&&'pass' in terminal.aggregate?{aggregate:{pass:terminal.aggregate.pass,
          findings:terminal.aggregate.findings,...(terminal.aggregate.directory?{directory:terminal.aggregate.directory}:{})}}:{}),
        deliveryFailure:terminal.delivery?.finding??terminal.delivery?.reason,
        verification:verification&&{status:verification.status,findings:verification.findings,resumeCondition:verification.resumeCondition,
          evidence:(verification as {evidence?:string[]}).evidence?.filter(item=>typeof item==='string').slice(0,8).map(item=>item.slice(0,600))}};
      return {key,workflowId,runId:child.execution.runId,...observation,events:finished?terminalEvents(terminal):observation.events,checkTimes,stop,
        executionStatus:child.execution.status.name,
        ...(terminal.ticketIntegration?{ticketIntegration:terminal.ticketIntegration}:{})};
    };
    const observeProgress=async(outcomes:{key:string;workflowId?:string;runId?:string}[],active?:TemporalReportSnapshot['invocations'])=>{
      const observed=outcomes.filter(({workflowId})=>!!workflowId);
      const observations=await Promise.allSettled(observed.map(({key,workflowId,runId})=>readProgress(key,workflowId!,runId,active)));
      const unavailableOutcomes=observations.flatMap((result,index)=>result.status==='rejected'?[observed[index]!.key]:[]);
      return {progress:observations.flatMap(result=>result.status==='fulfilled'?result.value:[]),
        progressUnavailable:observations.some(result=>result.status==='rejected'),
        ...(mode==='dashboard'&&unavailableOutcomes.length?{unavailableOutcomes}:{})};
    };
    if(result){
      const receipts=Array.isArray(result)?result:result.outcomes;
      const review=Array.isArray(result)?undefined:finalReviewReport(result.aggregate);
      const finding=review?.aggregate===false ? review.aggregateFindings?.find(line=>typeof line==='string'&&line.trim()) : undefined;
      return {runId,status:status.name,receipts,...await observeProgress(receipts),...review,
        ...(finding?{aggregateFinding:finding}:{}),...timing};
    }
    if(status.name!=='RUNNING')return {runId,status:status.name,receipts:[],...timing,
      ...(status.name==='FAILED'?{failure:await runFailure(goal.handle)}:{})};
    const [failing,receipts,outcomes,control,invocations]=await settleAll([
      mode==='dashboard'?readFailingSteps(client,goal.execution):[],
      goal.handle.query<GoalOutcomeReceipt[]>('outcomeReceipts'),
      goal.handle.query<{key:string;workflowId:string}[]>('outcomeExecutions'),
      goal.handle.query<{pausedByUser:boolean;phase:string;queued?:string[];aggregateHold?:OpenQuestion}&
        Pick<TemporalReportSnapshot,'ticketChecks'|'ticketHolds'>>('controlState'),
      mode==='dashboard'?temporalWorkerViews(client,goal):routedTemporalWorkerViews(client,store,intake),
    ]);
    const liveOutcomes=new Map<string,{key:string;workflowId:string;runId?:string}>(outcomes.map(outcome=>[outcome.key,outcome]));
    const pendingChildren=mode==='dashboard'?goal.execution.raw.pendingChildren??[]:[];
    if(mode==='dashboard'){
      // Satisfaction stays outside outcomeExecutions until settlement. Read the exact pending child from the parent.
      const prefix=goal.execution.workflowId+'/ticket-satisfaction/';
      for(const pending of pendingChildren){
        if(!pending.workflowId?.startsWith(prefix)||!pending.runId)continue;
        const key=pending.workflowId.slice(prefix.length);
        const recorded=liveOutcomes.get(key);
        if(key&&(!recorded||recorded.workflowId===pending.workflowId))
          liveOutcomes.set(key,{key,workflowId:pending.workflowId,runId:pending.runId});
      }
    }
    const observed=await observeProgress([...liveOutcomes.values()],invocations);
    // The members report their participation. The exact pending integration child owns the shared lifecycle.
    const integrationPrefix=goal.execution.workflowId+'/integration/';
    const pendingIntegrations=pendingChildren.filter(child=>child.workflowId?.startsWith(integrationPrefix));
    const integrations:{key:string;workflowId:string;runId:string}[]=[];
    const unavailableOutcomes=new Set(observed.unavailableOutcomes);
    for(const pending of pendingIntegrations){
      const {workflowId,runId}=pending;
      if(!workflowId)continue;
      const step=observed.progress.find(({key,ticketIntegration:step})=>step&&step.workflowId===workflowId&&
        (step.state==='integrating'||step.state==='withdrawing')&&step.keys.includes(key))?.ticketIntegration;
      const key=step?.keys[0];
      if(!key)continue;
      if(runId)integrations.push({key,workflowId,runId});
      else unavailableOutcomes.add(key);
    }
    const shared=integrations.length?await observeProgress(integrations,invocations):undefined;
    for(const key of shared?.unavailableOutcomes??[])unavailableOutcomes.add(key);
    const jointHold=shared?.progress.find(({needs,executionStatus})=>needs?.cause.kind==='joint-publication'&&executionStatus==='RUNNING');
    const needs=jointHold?.needs;
    // The question of the ticket that leads the publication, under an address that names its workflow.
    const hold=control.aggregateHold?{...ownerQuestion(control.aggregateHold),wholeGoal:true as const}:jointHold&&needs?.id
      ?{...needs,wholeGoal:true as const,id:jointHoldPrefix(jointHold.workflowId,jointHold.runId)+needs.id}:undefined;
    return {runId,status:status.name,receipts,paused:control.pausedByUser||control.phase!=='Running',
      ...observed,invocations,...timing,...(failing.length?{failing}:{}),
      ...(shared?.progress.length?{integrationProgress:shared.progress}:{}),
      ...(unavailableOutcomes.size?{unavailableOutcomes:[...unavailableOutcomes]}:{}),
      ...(mode==='dashboard'&&(goal.execution.raw.pendingActivities?.length||pendingIntegrations.length)?{workPending:true as const}:{}),
      ...(hold?{aggregateHold:hold}:{}),
      ...(control.ticketChecks?{ticketChecks:control.ticketChecks}:{}),...(control.ticketHolds?{ticketHolds:Object.fromEntries(Object.entries(control.ticketHolds).map(([key,asked])=>[key,ownerQuestion(asked)]))}:{}),
      ...(mode==='dashboard'?{pausedByUser:control.pausedByUser,controlPhase:control.phase,...(control.queued?.length?{queued:control.queued}:{})}:{})};
  };
  if(mode==='dashboard'){
    // Capture the route before connecting. A late report can outlive the caller's store.
    const {retained,runId}=retainedAssignment(store,intake,'temporalAdmission');
    return withTemporalBinding(retained,address,async client=>observe(client,await describeRetainedAssignment(client,retained,runId)));
  }
  return withTemporalIntake(store,intake,address,async client=>observe(client,await recordedTemporalAssignment(client,store,intake)));
}

export async function inspectHistoricalTemporalEvidence(store:FactoryStore,currentIntake:string,address:string,query:unknown){
  const lookup=temporalEvidenceLookup(query);
  const { intake, outcome }=lookup;
  const current=store.intake(currentIntake);
  if(!intake||!outcome)return discoverTemporalEvidence(store,current.project,current.temporalAdmission?.address??address,lookup);
  const previous=store.intake(intake);
  if(current.project!==previous.project)throw Error('Evidence lookup is limited to the current project');
  const source=temporalEvidenceSource(store,previous,address);
  if(!source)throw Error('Historical evidence needs a matching selected or retired Temporal goal');
  const connection=await Connection.connect({...directAddress(source.address),connectTimeout:5_000});
  try {
    return await connection.withDeadline(Date.now()+5_000,async()=>{
      const client=new Client({connection,namespace:source.admission.namespace}).workflow;
      const goal=await temporalEvidenceGoal(client,store,previous,source);
      const node=await recordedEvidenceOutcome(client,goal,outcome,true);
      if(node.execution.status.name!=='COMPLETED')throw Error('Historical evidence requires a completed outcome');
      const result=await node.handle.result();
      const evidence=await (await temporalEvidenceRuntime()).historicalEvidenceReferences(node.execution,result,
        {...lookup,artifactRoot:source.artifactRoot,matchPath:evidencePathLookup(store.project(previous.project).repo,AbortSignal.timeout(4_000)),
          readPriorDiagnoses:()=>lookup.diagnosis?readPriorDiagnoses(client,node.execution,lookup.diagnosis):Promise.resolve([])});
      const report={intake,outcome,evidence};
      if(Buffer.byteLength(JSON.stringify(report))>12_000)throw Error('Retained evidence exceeds the lookup response budget');
      return report;
    });
  }finally{await connection.close();}
}

function temporalEvidenceSource(store:FactoryStore,intake:Intake,address:string) {
  const admission=intake.temporalAdmission, runId=admission?.runId;
  if(admission?.workflowType!=='goalWorkflow'||!runId)throw Error('Evidence lookup needs an acknowledged Temporal goal');
  const route=store.temporalRouteForIntake(intake.id);
  const selected=route&&(!admission.routeAttempt||admission.routeAttempt===route.attempt);
  const state=selected?route.state:store.retiredTemporalAssignmentState(intake);
  const endpoint=selected?process.env.HERDR_TEMPORAL_ADDRESS??admission.address??address:admission.address;
  if(!state||!endpoint)return;
  return {admission,runId,artifactRoot:temporalArtifactRoot(state,intake,admission),address:endpoint,retired:!selected};
}

function temporalArtifactRoot(state:string,intake:Intake,admission:TemporalAdmission) {
  return join(stateLocation(state),'native',intake.id,'artifacts','temporal-'+admission.revision);
}

function temporalEvidenceGoal(client:WorkflowClient,store:FactoryStore,intake:Intake,source:NonNullable<ReturnType<typeof temporalEvidenceSource>>):
  Promise<Awaited<ReturnType<typeof recordedTemporalAssignment>> & {events?:DrainHistoryEvent[]}> {
  return source.retired?describeRetiredTemporalAssignment(client,source.admission,source.runId):recordedTemporalAssignment(client,store,intake.id);
}

function evidencePathLookup(repo:string,signal:AbortSignal):HistoricalEvidenceOptions['matchPath']{
  const git=new GitDelivery(),reads=new Map<string,Promise<string>>();
  return (base,candidate,path)=>{
    const key=JSON.stringify([base,candidate,path]);
    const retained=reads.get(key)??git.changedPath(repo,base,candidate,path,signal);
    reads.set(key,retained);
    return retained;
  };
}

async function discoverTemporalEvidence(store:FactoryStore,project:string,address:string,lookup:TemporalEvidenceLookup){
  const specific=lookup.intake?store.intake(lookup.intake):undefined;
  if(specific&&specific.project!==project)throw Error('Evidence lookup is limited to the current project');
  const recent=specific?{intakes:[specific],more:false}:store.recentTemporalEvidenceIntakes(project);
  const matches:(EvidenceMatch&{intake:string;outcome:string})[]=[];
  const limit={recentRows:128,goals:6,outcomes:12,results:8};
  let examined=0,incomplete=recent.more;
  if(!recent.intakes.length)return {matches,examined,incomplete,limit};
  const repo=store.project(project).repo;
  const connections=new Map<string,Connection>();
  const deadline=Date.now()+5_000;
  const signal=AbortSignal.timeout(5_000);
  const matchPath=evidencePathLookup(repo,signal);
  try{
    const runtime=await temporalEvidenceRuntime();
    for(const intake of recent.intakes){
      if(signal.aborted||examined>=limit.outcomes){incomplete=true;break;}
      try{
        const source=temporalEvidenceSource(store,intake,address);
        if(!source){incomplete=true;continue;}
        let connection=connections.get(source.address);
        if(!connection){
          connection=Connection.lazy({...directAddress(source.address),connectTimeout:3_000});
          connections.set(source.address,connection);
        }
        const client=new Client({connection,namespace:source.admission.namespace}).workflow;
        await connection.withDeadline(deadline,async()=>{
          const goal=await temporalEvidenceGoal(client,store,intake,source);
          const result=await completedGoalResult(goal);
          if(!result)return;
          for(const {key,workflowId} of Array.isArray(result)?result:result.outcomes){
            if(!workflowId)continue;
            if(signal.aborted||examined>=limit.outcomes){incomplete=true;break;}
            examined++;
            try{
              const child=await recordedGoalChild(client,goal.execution,workflowId,goal.events);
              if(child.execution.status.name!=='COMPLETED')continue;
              const found=await runtime.matchingEvidenceReferences(child.execution,await child.handle.result(),{
                ...lookup,artifactRoot:source.artifactRoot,matchPath,
                readPriorDiagnoses:()=>lookup.diagnosis?readPriorDiagnoses(client,child.execution,lookup.diagnosis):Promise.resolve([]),
              });
              incomplete ||= found.incomplete;
              matches.push(...found.matches.map(match=>({...match,intake:intake.id,outcome:key})));
            }catch{incomplete=true;}
          }
        });
      }catch{incomplete=true;}
    }
    matches.sort((a,b)=>Number(b.matchesRevision===true)-Number(a.matchesRevision===true)||Number(a.superseded)-Number(b.superseded));
    const selected=matches.slice(0,limit.results);
    while(Buffer.byteLength(JSON.stringify(selected))>11_800)selected.pop();
    return {matches:selected,examined,incomplete:incomplete||selected.length<matches.length,limit};
  }finally{await Promise.allSettled([...connections.values()].map(connection=>connection.close()));}
}

type AssignmentControl = ({ kind: 'pause'|'resume'; updateId: string; expectedRevision: number } |
  { kind: 'amend'; updateId: string; expectedRevision: number; instruction: string } |
  { kind: 'cancel'; dependents?: DependentsChoice; /** `owner`, or the superagent that cancels. */by?: string; /** The reason they gave, shown on the ticket's page. */why?: string }) & { outcome?: string };

function closedOutcome(intake:string,key:string):Error {
  return Error(`This ticket has already ended, so nothing was changed (outcome ${key} in goal ${intake} is closed). To run it again, start a new intake with crucible intake <project.json> <message.txt> and name the existing ticket.`);
}

const lateControl={pause:'pause',resume:'resume',amend:'change',cancel:'cancel'};
/**
 * The goal ended before a control reached it, often a moment ago while the page still showed it at work: said in plain words, with
 * how it ended. `undefined` while the goal still runs, so another failure keeps its own reason.
 */
async function endedGoal(goal:Awaited<ReturnType<typeof recordedTemporalAssignment>>,kind:keyof typeof lateControl):Promise<Error|undefined> {
  const {status:{name}}=await goal.handle.describe();
  if(name==='RUNNING')return;
  const result=name==='COMPLETED'?await goal.handle.result().catch(()=>undefined) as {outcomes?:GoalOutcomeReceipt[]}|GoalOutcomeReceipt[]|undefined:undefined;
  const receipts=(Array.isArray(result)?result:result?.outcomes)??[];
  const how=receipts.length&&receipts.every(receipt=>receipt.status==='Delivered')?'has been delivered':name==='CANCELLED'?'was cancelled':'has already ended';
  return Error(`This work ${how}, so there is nothing left to ${lateControl[kind]}. Nothing was changed. For more work, send a new request.`);
}

async function openGoalOutcome(client:WorkflowClient,goal:Awaited<ReturnType<typeof recordedTemporalAssignment>>,intake:string,key:string){
  try{
    const outcome=await recordedGoalOutcome(client,goal,key);
    if(outcome.execution.status.name!=='RUNNING')throw closedOutcome(intake,key);
    return outcome;
  }catch(error){
    if(missingHistory(error))throw closedOutcome(intake,key);
    throw error;
  }
}

export async function controlRoutedAssignment(client: WorkflowClient, store: FactoryStore, intake: string, command: AssignmentControl, assertCurrent?: () => void) {
  const goal = await recordedTemporalAssignment(client, store, intake);
  if(command.kind!=='cancel'&&!command.updateId.trim())throw new Error('Assignment control needs a stable update identity');
  assertCurrent?.();
  try{
    let node=goal,left:Awaited<ReturnType<typeof cancelledDependents>>;
    if(command.outcome){
      if(goal.execution.type!=='goalWorkflow')throw new Error('Outcome keys require a Temporal goal workflow');
      if(goal.execution.status.name!=='RUNNING')throw closedOutcome(intake,command.outcome);
      const {outcome:key}=command;
      const request:OutcomeControlRequest=command.kind==='cancel'?{key,kind:'cancel',...(command.dependents?{dependents:command.dependents}:{})}:command.kind==='amend'
        ?{key,kind:'amend',expectedRevision:command.expectedRevision,instruction:command.instruction}
        :{key,kind:command.kind,expectedRevision:command.expectedRevision};
      const waiting=command.kind==='cancel'?await cancelledDependents(store,goal,intake,key,command.dependents):undefined;
      const id=JSON.stringify([key,...(command.kind==='cancel'?[null,...(command.dependents?[command.dependents]:[])]:[command.updateId])]);
      if(waiting)assertCurrent?.();
      const route=await executeControlUpdate<OutcomeControlResult>(goal.handle,'controlOutcome',id,request);
      if(!('state' in route))return {...route,...waiting};
      if(route.state==='unknown')throw new Error('The selected goal has no outcome '+key);
      if(route.state!=='dispatched')throw closedOutcome(intake,key);
      left=waiting;
      node=await recordedChild(client,goal.execution,route.workflowId,route.runId);
      if(node.execution.status.name!=='RUNNING')throw closedOutcome(intake,key);
      assertCurrent?.();
    }
    if(command.kind==='cancel'){
      const {execution}=node;
      const current=store.intake(intake);
      if(!command.outcome&&deliveryState(current,undefined,undefined,
        {runId:execution.runId,status:execution.status.name}).kind==='ended')
        return {status:'already-ended' as const,runId:execution.runId};
      await node.handle.cancel();
      return {status:'cancellation-requested' as const,runId:node.execution.runId,...left};
    }
    const {updateId,expectedRevision}=command;
    return await (command.kind==='amend'
      ?executeControlUpdate(node.handle,'amendAssignment',updateId,{expectedRevision,instruction:command.instruction})
      :executeControlUpdate(node.handle,'setAssignmentPaused',updateId,{expectedRevision,paused:command.kind==='pause'}));
  }catch(error){
    if(command.outcome&&missingHistory(error))throw closedOutcome(intake,command.outcome);
    // Temporal finds no running workflow, or the workflow closed while it held the request.
    if(!command.outcome&&(missingHistory(error)||error instanceof WorkflowUpdateFailedError&&(error.cause as {type?:unknown}|undefined)?.type==='AcceptedUpdateCompletedWorkflow'))throw await endedGoal(goal,command.kind).catch(()=>undefined)??error;
    if(error instanceof WorkflowUpdateFailedError)throw error.cause??error;
    throw error;
  }
}

interface CancelledDependents {choice:DependentsChoice;outcomes:string[];tickets:string[]}
/** The unfinished tickets that wait for the one to cancel. Without the owner's choice for them nothing is cancelled (#1246). */
async function cancelledDependents(store:FactoryStore,goal:Awaited<ReturnType<typeof recordedTemporalAssignment>>,intake:string,key:string,
  choice?:DependentsChoice):Promise<{dependents:CancelledDependents}|undefined>{
  const {keys,setup}=await temporalReadbackRpc(`Temporal QueryWorkflow (${outcomeDependentsQuery})`,
    ()=>goal.handle.query<OutcomeDependents,[string]>(outcomeDependentsQuery,key));
  if(!keys.length)return;
  const bindings=store.tickets(intake),plan=store.intake(intake).plan;
  const name=(outcome:string)=>{
    const binding=bindings.find(item=>item.outcome===outcome);
    return (binding?.ticket?ticketLabel(binding.ticket)+' ':'')+(binding?.title??plan?.find(item=>item.key===outcome)?.ticket?.title??outcome);
  };
  const tickets=keys.map(name),several=keys.length>1,them=several?'them':'it',command=`crucible cancel --intake ${intake} ${key} --dependents`;
  if(choice==='build'&&setup)throw Error(`${name(key)} sets up the checks every other ticket needs, so ${tickets.join(' and ')} cannot be built without it. Nothing was cancelled. Cancel ${them} too with ${command} cancel.`);
  if(!choice)throw Error(`${several?'These tickets wait':'This ticket waits'} for ${name(key)}, so nothing was cancelled yet: ${tickets.join('; ')}. Choose what happens to ${them}:`+
    (setup?'':` ${command} build builds ${them} without it, and`)+` ${command} cancel cancels ${them} too.`);
  return {dependents:{choice,outcomes:keys,tickets}};
}

async function executeControlUpdate<T>(handle:Awaited<ReturnType<typeof recordedTemporalAssignment>>['handle'],name:string,updateId:string,request:unknown){
  const update=await temporalReadbackRpc(`Temporal UpdateWorkflowExecution (${name})`,
    ()=>handle.startUpdate<T,[unknown]>(name,{updateId,args:[request],waitForStage:WorkflowUpdateStage.ACCEPTED}));
  return temporalReadbackRpc(`Temporal PollWorkflowExecutionUpdate (${name})`,()=>update.result());
}

async function settleCancelledTickets(store:FactoryStore,intake:string,by?:string,outcome?:string,reason='the human cancelled it',why?:string) {
  const name=()=>{
    if(by)for(const ticket of store.tickets(intake))if(ticket.settlement?.outcome==='Cancelled'&&!ticket.settlement.by&&(!outcome||ticket.outcome===outcome))
      store.saveTicket({...ticket,settlement:{...ticket.settlement,by,...why?{why}:{}}});
  };
  // The watcher can have settled it first, without knowing who cancelled.
  name();
  for(const ticket of store.tickets(intake).filter(item=>
    (!item.settlement||ticketCloseFailure(item))&&(!outcome||item.outcome===outcome)))
    await settleTicket(store,intake,ticket.outcome,{outcome:'Cancelled',reason});
  name();
  if(!outcome)await settleRequestedItem(store,intake,{status:'CANCELLED'});
}

/**
 * Ends a request that nothing was started for: one still being planned, or a plan that waits (portal faults 138 and 147). It is marked first,
 * so the planner that is stopped after it is never read as planning that failed, and nobody is asked about it.
 */
async function withdrawUnstarted(store:FactoryStore,intake:string,address:string,by='owner',why?:string){
  const current=store.intake(intake),{pending,temporalTurn:turn,revision,job,jobs}=current,at=new Date().toISOString(),kept=pending&&isKeptRequest(current);
  if(job||jobs?.length)throw Error('This request belongs to the engine before Temporal and cannot be cancelled here.');
  store.updateIntake(intake,revision,{withdrawn:{at,by,...why?{why}:{}},dashboardDismissedAt:at,pending:false,ready:false,start:false,
    // A turn that a pause kept and nothing issued: the worker that recorded it can no longer claim its start.
    ...(kept?{temporalTurn:undefined,temporalTurnInvocation:undefined,temporalTurnIssue:undefined}:{})});
  const cancelled={status:'cancelled' as const,reason:'The request is cancelled. Nothing was built.'};
  if(!pending||!turn?.runId)return cancelled;
  try{
    await withTemporalIntake(store,intake,address,async client=>(await recordedTemporalAssignment(client,store,intake,'temporalTurn')).handle.cancel(),'temporalTurn');
    return cancelled;
  }catch(error){return {...cancelled,note:`The planning agent could not be told to stop (${maskCredentials(error instanceof Error?error.message:String(error),process.env)}). It ends by itself, and its answer is ignored.`};}
}

export async function requestTemporalControl(store: FactoryStore, intake: string, address: string, command: AssignmentControl, assertCurrent?: () => void,
  /** Runs once a cancel is accepted, before the slower work on the tracker. */cancelled?: () => Promise<void>) {
  if(command.kind==='cancel'&&!command.outcome){
    for(;;){
      const current=store.intake(intake),state=deliveryState(current);
      if(state.kind==='waiting'){
        // Nothing was issued: cancelling a start that waits for a goal ends the wait (public #58).
        store.updateIntake(intake,current.revision,{startWait:undefined,start:false,deliveryStartAt:undefined,
          deliveryStartFailure:deliveryCancelledBeforeStart,deliveryStartWasIssued:undefined});
        continue;
      }
      // A plan whose start failed can be started again, so it holds its tickets until it is called off.
      if(state.kind==='ended'&&state.failure&&state.failure!==deliveryCancelledBeforeStart&&!current.temporalAdmission&&!current.dashboardDismissedAt)break;
      if(state.kind==='ended'&&state.failure)return {
        status:state.wasIssued?'delivery-never-started' as const:'cancelled-before-delivery-started' as const,
        reason:state.failure,
      };
      if(state.kind==='ended')return {status:'already-ended' as const,runId:state.admission?.runId};
      if(state.kind==='idle'||state.kind==='running'&&!state.admission.cancelStartRequested)break;
      assertCurrent?.();
      if(state.kind!=='queued'&&!state.admission.cancelStartRequested){
        store.markDeliveryStartCancellation(current);
        continue;
      }
      const result=await resolveDeliveryStart(store,current,address,undefined,undefined,true);
      if(typeof result==='object')return result;
      if(!result&&isDeepStrictEqual(store.intake(intake),current))
        throw Error('Could not settle cancellation on the selected Temporal route.');
    }
  }
  try {
    if(command.kind==='cancel'&&!command.outcome&&!store.intake(intake).temporalAdmission){
      assertCurrent?.();
      return await withdrawUnstarted(store,intake,address,command.by,command.why);
    }
    const result = await withTemporalIntake(store, intake, address, client => controlRoutedAssignment(client, store, intake, command, assertCurrent));
    if(command.kind==='cancel'&&!(result&&typeof result==='object'&&'status' in result&&result.status==='already-ended'))
    {
      await cancelled?.();
      await settleCancelledTickets(store,intake,command.by,command.outcome,undefined,command.why);
      const left=result&&typeof result==='object'&&'dependents' in result?result.dependents as CancelledDependents:undefined;
      const own=store.tickets(intake).find(item=>item.outcome===command.outcome)?.ticket;
      if(left?.choice==='cancel')for(const outcome of left.outcomes)
        await settleCancelledTickets(store,intake,command.by,outcome,`the human cancelled it with ${own?ticketLabel(own):command.outcome}, which it waited for`,command.why);
    }
    return result;
  } catch (error) {
    if(command.outcome&&missingHistory(error))throw closedOutcome(intake,command.outcome);
    if (command.kind !== 'cancel' && error instanceof TemporalRpcError) {
      throw new Error(`Temporal ${command.kind} request ${command.updateId} is unconfirmed. ${error.message}. Retry the same request ID and expected revision ${command.expectedRevision}.`, { cause: error });
    }
    throw error;
  }
}

/** The Temporal server no longer has this run, e.g. after its database was replaced; only the Factory's own record remains. */
export function missingHistory(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) if (current instanceof WorkflowNotFoundError) return true;
  return false;
}

export function historyUnavailable(store: FactoryStore, intake: string) {
  return { status: 'HISTORY_UNAVAILABLE' as const, diagnostic: 'The Temporal server no longer has this workflow history; showing the Crucible record only.',
    goal: store.goalStatus(intake) };
}

export function statusReadbackUnavailable(error:unknown):boolean {
  return error instanceof ServiceError || error instanceof TemporalRpcError;
}

export async function temporalConversationStatus(store: FactoryStore, intake: string, address: string, outcome?: string, options?: {readOnly?:boolean}) {
  const current = store.intake(intake);
  const delivery=pendingDeliveryStatus(store,current,outcome);
  if(delivery)return {engine:'temporal' as const,...delivery};
  const field = statusAdmissionField(current);
  const retained = current[field];
  if (!retained || (field === 'temporalTurn' && !current.pending)) return;
  const identity = { engine: 'temporal' as const, workflowId: retained.workflowId, runId: retained.runId,
    ...(field === 'temporalTurn' ? { workflowType: 'intakeTurnWorkflow' as const } : {}) };
  if (!retained.runId && retained.workflowType !== 'goalWorkflow') return {...identity,status:'START_UNACKNOWLEDGED' as const};
  try {
    return { engine: 'temporal' as const, ...await inspectTemporalIntake(store, intake, address, outcome, options) };
  } catch (error) {
    if (missingHistory(error)) return { ...identity, ...historyUnavailable(store, intake) };
    return { ...identity, status: 'UNAVAILABLE' as const,
      ...(error instanceof TemporalRpcError ? { diagnostic: error.message } : {}),
      ...(!store.runnerIsAlive() ? { goal: store.goalStatus(intake) } : {}) };
  }
}

/**
 * Whether a started goal still holds its tickets. A run whose last report says that it ended does not, also while Temporal is away. One that
 * cannot be read right now counts as running, so nothing is taken from it.
 */
export async function goalStillRuns(store:FactoryStore,intake:string,address=process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233'):Promise<boolean>{
  const current=store.intake(intake),runId=current.temporalAdmission?.runId,last=runId&&retainedTicketReports(stateLocation(store.filename))[runId]?.value.status;
  if(last&&deliveryState(current,undefined,undefined,{runId,status:last}).kind==='ended')return false;
  const status=await temporalConversationStatus(store,intake,address,undefined,{readOnly:true});
  return !!status&&['RUNNING','START_NOT_ISSUED','START_UNACKNOWLEDGED','UNAVAILABLE'].includes(String(status.status));
}

/**
 * The owner's answer to the Orchestrator's question, or an override of a decision it applied: the text is applied
 * to that ticket as an amendment. Only a suggested answer of the current question or an override of a recorded decision is accepted.
 */
export async function requestTemporalAnswer(store:FactoryStore,intake:string,address:string,key:string|undefined,
  request:{hold:string;answer:string}|{decision:string},record?:(action:string,decision:string)=>void):Promise<'answer'|'override'>{
  return withTemporalIntake(store,intake,address,async client=>{
    const goal=await recordedTemporalAssignment(client,store,intake);
    if(key===undefined){
      // The whole-goal final review's answer: integrate on the reviewer's pass and the recorded evidence (#61).
      if(!('hold' in request))throw new Error('A decision to revoke names its ticket.');
      await goal.handle.executeUpdate('answerFinalReview',{args:[{hold:request.hold,answer:request.answer}]})
        .catch(error=>{throw error instanceof WorkflowUpdateFailedError?error.cause??error:error;});
      record?.('answer',request.answer);
      return 'answer';
    }
    if('hold' in request&&beforeStartHold(request.hold)){
      await goal.handle.executeUpdate('answerTicketSupersession',{args:[{key,hold:request.hold,answer:request.answer}]})
        .catch(error=>{throw error instanceof WorkflowUpdateFailedError?error.cause??error:error;});
      record?.('answer',request.answer);
      return 'answer';
    }
    const child=await recordedGoalOutcome(client,goal,key);
    // The workflow update consumes the question's id, the answer's id and the control revision together: a second tab's answer is refused.
    const {controlRevision,needs}=await child.handle.query<{controlRevision:number;needs?:{ask?:{suggestions:{id:string;amendment:string}[]}}}>('workflowReports');
    if('decision' in request){
      await child.handle.executeUpdate('revokeDecision',{args:[{decision:request.decision,expectedRevision:controlRevision}]});
      record?.('revoke decision',request.decision);
      return 'override';
    }
    await child.handle.executeUpdate('answerHold',{args:[{hold:request.hold,answer:request.answer,expectedRevision:controlRevision}]})
      .catch(error=>{throw error instanceof WorkflowUpdateFailedError?error.cause??error:error;});
    record?.('answer',needs?.ask?.suggestions.find(answer=>answer.id===request.answer)?.amendment??request.answer);
    return 'answer';
  });
}

/** Use the event and ruling key as the Temporal update ID on the exact retained run. */
export async function requestTemporalSuperagentDecision(store:FactoryStore,intake:string,address:string,outcome:string|undefined,
  hold:string,updateId:string,decision:Decision,superagent:boolean,fence:()=>void,ownerDecides?:()=>void,ownerAnswers?:()=>void){
  if(hold.startsWith('supersession-'))throw new SuperagentDecisionRefused('Ticket supersession requires the owner’s answer.');
  if(hold.startsWith('satisfaction-'))throw new SuperagentDecisionRefused('Closing an already-satisfied ticket requires the owner’s answer.');
  return withTemporalIntake(store,intake,address,async client=>{
    const goal=await recordedTemporalAssignment(client,store,intake);
    const joint=!outcome&&decision.action==='recheck'&&hold.startsWith('joint-publication:')
      ?await jointPublicationHoldChild(client,goal.execution,hold):undefined;
    const target=joint??(outcome?await recordedGoalOutcome(client,goal,outcome):goal);
    const {handle,execution}=target;
    const running=execution.status.name==='RUNNING';
    fence();
    try{
      if(decision.action==='recheck'){
        if(running&&outcome&&ownerDecides&&contradicts((await handle.query<TicketNeeds>('workflowReports')).needs))ownerDecides();
        const request=(id:string)=>running
          ?handle.executeUpdate<RecheckResult,[RecheckRequest]>('recheck',{updateId:id,args:[{hold:joint?.hold??hold,rejectIfUnavailable:true}]})
          :handle.getUpdateHandle<RecheckResult>(id).result();
        let result=await request(updateId);
        if(result.status==='not-applicable'){
          // Earlier workflows completed refusals. Preserve their successful IDs and retry only a recorded refusal.
          fence();
          result=await request(updateId+':recheck');
        }
        if(result.status!=='recheck-requested')throw new SuperagentDecisionRefused(result.reason);
        return;
      }
      if(!running){
        await handle.getUpdateHandle(updateId).result();
        return;
      }
      if(!outcome&&decision.answer!==undefined){
        fence();
        await handle.executeUpdate('answerFinalReview',{updateId,args:[{hold,answer:decision.answer}]});
        return;
      }
      const {controlRevision,needs}=await handle.query<{controlRevision:number}&TicketNeeds>('workflowReports');
      const ownerAnswer=superagent&&!!ownerAnswers&&givesOwnerAnswer(needs,hold,decision);
      if(ownerAnswer)ownerAnswers();
      fence();
      if(decision.answer!==undefined){
        await handle.executeUpdate('answerHold',{updateId,args:[{hold,answer:decision.answer,expectedRevision:controlRevision,
          ...(superagent&&!ownerAnswer?{superagentDecision:decision.decision}:{})}]});
      }else await handle.executeUpdate('amendAssignment',{updateId,args:[{hold,expectedRevision:controlRevision,instruction:decision.decision,
        ...(superagent?{superagent:true}:{})}]});
    }catch(error){
      if(error instanceof WorkflowUpdateFailedError)throw new SuperagentDecisionRefused(error.cause?.message??error.message);
      if(!running&&decision.action==='recheck'&&error instanceof WorkflowNotFoundError)
        throw new SuperagentDecisionRefused('The hold is no longer waiting for Re-check.');
      throw error;
    }
  });
}

/** Whether this offered answer is one that only the owner may give. Owner authority sends it as the owner's, so it has to be the one that was read. */
export function givesOwnerAnswer(needs:TicketNeeds['needs'],hold:string,{answer,decision}:Pick<Decision,'answer'|'decision'>):boolean{
  const offered=needs?.id===hold?needs.ask?.suggestions.find(item=>item.id===answer):undefined;
  if(!offered||!ownerOnlyAnswer(offered,ownerQuestion(needs!).cause))return false;
  if((offered.amendment||offered.label)!==decision)throw new SuperagentDecisionRefused('The answer changed. Read a fresh brief before choosing.');
  return true;
}
type TicketNeeds=Pick<TemporalProgress,'needs'|'paused'|'ticketIntegration'>;
/** Going on with a ticket that contradicts itself says that neither passage has to change, which only the owner decides. */
const contradicts=(needs:TicketNeeds['needs'])=>!!needs?.goOn&&ownerQuestion(needs).cause.kind==='contradiction';

/** Work without a hold goes on, unless one of its workers waits for a permission or at its terminal, which no Re-check answers. */
function goesOn(workers:({directory:string}|undefined)[]=[]){
  return workers.some(worker=>worker&&ownerWaiting(worker.directory))
    ?{status:'not-applicable' as const,reason:'A worker of this request waits for you: it asks for a permission or shows a question in its terminal. Re-check does not answer that. Needs you on the dashboard shows it.'}
    :{status:'running' as const,message:'It goes on already, so there is nothing to re-check.'};
}
/**
 * Re-check a ticket, joint publication, or the standalone final review of its goal. Work that waits for nobody goes on, which is a success
 * (portal fault 417). `ownerDecides` runs before the go-on of a ticket that contradicts itself, and refuses it by throwing.
 */
export async function requestTemporalRecheck(store:FactoryStore,intake:string,address:string,key?:string,hold?:string,ownerDecides?:()=>void):
  Promise<RecheckResult|{status:'recheck-requested';kind:'cost-budget'}|{status:'running';message:string}>{
  if(!hold){
    const waiting=requestCostRecheck(store,intake,key);
    if(waiting.length){
      const source=store.intake(intake);
      await Promise.all(waiting.map(async ({wake})=>{
        if(!wake)return;
        const field=wake.workflowId===source.temporalTurn?.workflowId?'temporalTurn':'temporalAdmission';
        try{
          await withTemporalIntake(store,intake,address,client=>
            client.getHandle(wake.workflowId,wake.runId).signal(costRecheckSignal(wake.invocationId)),field);
        }catch(error){if(!missingHistory(error))throw error;}
      }));
      return {status:'recheck-requested' as const,kind:'cost-budget' as const};
    }
    const {pending,temporalAdmission,temporalTurnInvocation}=store.intake(intake);
    if(!temporalAdmission)return pending?goesOn([temporalTurnInvocation]):{status:'not-applicable' as const,reason:'This request has not started, so there is nothing to re-check.'};
    if(!key){
      const ended={status:'not-applicable' as const,reason:'This request has ended, so there is nothing to re-check.'};
      if(temporalAdmission.workflowType==='invocationProof')return ended;
      // As the page reads it: only this finds the hold of a joint publication, which belongs to no single ticket.
      const report=await inspectTemporalGoalReports(store,intake,address,'dashboard');
      if(report.status!=='RUNNING')return ended;
      hold=report.aggregateHold?.id;
      if(!hold){
        const waits=[...report.progress?.filter(item=>item.needs).map(item=>item.key)??[],...Object.keys(report.ticketHolds??{})];
        return waits.length?{status:'not-applicable' as const,reason:`A ticket of this request waits for an answer. Name it: ${waits.map(item=>`crucible recheck --intake ${intake} ${item}`).join(' or ')}.`}
          :report.paused?{status:'not-applicable' as const,reason:'This request is paused. Let it go on with crucible resume first.'}
          :report.progress?.some(item=>item.paused)?{status:'not-applicable' as const,reason:'A ticket of this request is paused. Let it go on with crucible resume first.'}
          :report.progressUnavailable||report.unavailableOutcomes?.length?{status:'not-applicable' as const,reason:'The tickets of this request could not be read just now. Try again.'}:goesOn(report.invocations);
      }
    }
  }
  return withTemporalIntake(store,intake,address,async client=>{
    const goal=await recordedTemporalAssignment(client,store,intake);
    if(!key&&hold?.startsWith('joint-publication:')){
      if(goal.execution.status.name!=='RUNNING')
        return {status:'not-applicable' as const,reason:'That joint publication hold is no longer open.'};
      const {handle,execution,hold:id}=await jointPublicationHoldChild(client,goal.execution,hold);
      if(execution.status.name!=='RUNNING')
        return {status:'not-applicable' as const,reason:'That joint publication hold is no longer open.'};
      return handle.executeUpdate<RecheckResult,[RecheckRequest]>('recheck',{args:[{hold:id}]});
    }
    if(!key&&(goal.execution.type!=='goalWorkflow'||goal.execution.status.name!=='RUNNING'))
      return {status:'not-applicable' as const,reason:'This request has ended, so there is nothing to re-check.'};
    const node=key?await openGoalOutcome(client,goal,intake,key):goal,{handle}=node;
    if(key&&!hold){
      const {needs,paused,ticketIntegration}=await handle.query<TicketNeeds>('workflowReports');
      if(!needs&&!paused){
        const joint=ticketIntegration&&(await inspectTemporalGoalReports(store,intake,address,'dashboard')).aggregateHold;
        return joint?.id.startsWith(`joint-publication:${ticketIntegration!.workflowId}:`)?requestTemporalRecheck(store,intake,address,undefined,joint.id)
          :goesOn(await temporalWorkerViews(client,node));
      }
      if(contradicts(needs))ownerDecides?.();
      hold=needs?.id;
    }
    const result=hold?await handle.executeUpdate<RecheckResult,[RecheckRequest]>('recheck',{args:[{hold}]})
      :await handle.executeUpdate<RecheckResult,[]>('recheck');
    return result.status==='recheck-requested'||!key?result:{...result,
      reason:`${result.reason} If the outcome needs a ruling, use crucible amend --intake ${intake} <revision> <request-id> <message.txt> ${key}.`};
  }).catch(error=>{if(key&&missingHistory(error))throw closedOutcome(intake,key);throw error;});
}

export function requestTemporalNarrowing(store:FactoryStore,intake:string,address:string,key:string){
  return withTemporalIntake(store,intake,address,async client=>{
    const goal=await recordedTemporalAssignment(client,store,intake);
    const {handle}=await openGoalOutcome(client,goal,intake,key);
    return temporalReadbackRpc('Temporal UpdateWorkflowExecution (requestNarrowing)',
      ()=>handle.executeUpdate<{status:'narrowing-requested'},[]>('requestNarrowing'));
  }).catch(error=>{
    if(missingHistory(error))throw closedOutcome(intake,key);
    throw error instanceof WorkflowUpdateFailedError?error.cause??error:error;
  });
}
