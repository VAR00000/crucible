import type {ReconcileIntakeTurn} from '../work/temporal-delegation.ts';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { defaultPayloadConverter, WorkflowNotFoundError, type WorkflowClient, type WorkflowHandle } from '@temporalio/client';
import type { Invocation } from '../agents/herdr.ts';
import { validateSourceArtifact, type IssueSource } from '../project/issues.ts';
import { readScopedInvocationArtifact } from '../contracts/invocation-input.ts';
import { applyCasePlanning } from '../checks/case-dispatch.ts';
import { intakeProject, startNeedsWord } from '../work/intake-workflow.ts';
import { isGoAhead, keepPlannedSizes, keepsPlanOnly, ownTrackerLinks, replyOwnerPending, saidByOwner, validateIntakeReply } from '../work/planning.ts';
import type { FactoryStore, Intake, TemporalAdmission } from '../store.ts';
import { matchesTemporalAssignment } from '../work/temporal-assignment-status.ts';
import { boundedPlanningResumeDirectory } from '../work/temporal-planning-artifact.ts';
import { readbackUnavailable } from '../work/temporal-rpc.ts';
import { assignmentFingerprint } from '../work/assignment-fingerprint.ts';
import type { intakeTurnWorkflow } from './workflows.ts';
import {assertContinuationScope} from '../work/continuation-scope.ts';

export async function recordedPlanningDirectory(handle: WorkflowHandle<typeof intakeTurnWorkflow>, turn: TemporalAdmission) {
  const { events } = await handle.fetchHistory();
  const started = events?.[0]?.workflowExecutionStartedEventAttributes;
  const args = started?.input?.payloads;
  const originalArgument = args?.[0];
  if (!events || started?.firstExecutionRunId !== turn.runId || started?.originalExecutionRunId !== turn.runId ||
      started?.continuedExecutionRunId || args?.length !== 1 || !originalArgument) return;
  const original = defaultPayloadConverter.fromPayload<Invocation>(originalArgument);
  if (typeof original?.directory !== 'string' || assignmentFingerprint([original]) !== turn.fingerprint) return;
  // Dispatch admission around an invocation is not part of the reply's provenance.
  const activities = events.filter(event => event.activityTaskScheduledEventAttributes &&
    !['acquireDispatchSlot', 'releaseDispatchSlot'].includes(event.activityTaskScheduledEventAttributes.activityType?.name ?? ''));
  const retention = activities.at(-1)?.activityTaskScheduledEventAttributes;
  const author = activities.at(-2);
  const execution = author?.activityTaskScheduledEventAttributes;
  const input = execution?.input?.payloads?.[0];
  const directory = retention?.input?.payloads?.[0];
  if (execution?.activityType?.name !== 'executeInvocation' || retention?.activityType?.name !== 'retainIntakeReply' ||
      !author?.eventId || !input || !directory) return;
  const invocation = defaultPayloadConverter.fromPayload<Invocation>(input);
  const boundedPrefix = boundedPlanningResumeDirectory(original.directory, '');
  const boundedResume = typeof invocation?.directory === 'string' && typeof invocation.id === 'string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(invocation.id) &&
    invocation.directory.startsWith(boundedPrefix) && invocation.directory.endsWith(invocation.id) &&
    /^[a-f0-9-]{36}(?:-resume-\d+-[a-f0-9-]{36})*$/.test(invocation.directory.slice(boundedPrefix.length));
  if (typeof invocation?.directory !== 'string' || invocation.cwd !== original.cwd ||
      (invocation.directory !== original.directory && !invocation.directory.startsWith(`${original.directory}-resume-`) && !boundedResume) ||
      defaultPayloadConverter.fromPayload<unknown>(directory) !== invocation.directory) return;
  const result = events.find(event => event.activityTaskCompletedEventAttributes?.scheduledEventId?.toString() ===
    author.eventId?.toString())?.activityTaskCompletedEventAttributes?.result?.payloads?.[0];
  if (!result) return;
  const observed = defaultPayloadConverter.fromPayload<{ state: string; exitCode?: number; directory: string }>(result);
  if (observed?.state === 'completed' && observed.exitCode === 0 && observed.directory === invocation.directory) return invocation.directory;
}

/** Records the run of a planning turn whose start was issued but never acknowledged. False when Temporal has no such workflow. */
export async function acknowledgeIntakeTurn(client: WorkflowClient, store: FactoryStore, intake: Intake, address: string): Promise<boolean> {
  const turn = intake.temporalTurn!;
  const execution = await client.getHandle(turn.workflowId).describe().catch(error => {
    if (error instanceof WorkflowNotFoundError) return undefined;
    throw error;
  });
  if (!execution) return false;
  if (!matchesTemporalAssignment(execution, turn.taskQueue, turn.fingerprint, 'intakeTurnWorkflow')) {
    throw new Error('Temporal planning run does not match its retained intake');
  }
  store.recordTemporalAdmission(intake.id, { ...turn, address: turn.address ?? address }, execution.runId);
  return true;
}

export async function reconcileIntakeTurn(client: WorkflowClient, store: FactoryStore, id: string) {
  const current = store.intake(id);
  const turn = current.temporalTurn;
  const route = store.temporalRouteForIntake(id);
  if (!turn?.runId || turn.namespace !== client.options.namespace || !route ||
      (turn.routeAttempt !== undefined && turn.routeAttempt !== route.attempt)) {
    throw new Error('Intake has no acknowledged Temporal planning run on the selected route');
  }
  if (!current.pending) return current;
  const nativeIssue = current.native && current.temporalTurnIssue;
  const handle = client.getHandle<typeof intakeTurnWorkflow>(turn.workflowId, turn.runId, { followRuns: false });
  const execution = await handle.describe().catch(error => {
    if (!nativeIssue && error instanceof WorkflowNotFoundError) return undefined;
    throw error;
  });
  const mismatched = execution && (execution.workflowId !== turn.workflowId || execution.runId !== turn.runId ||
      !matchesTemporalAssignment(execution, turn.taskQueue, turn.fingerprint, 'intakeTurnWorkflow'));
  if (mismatched && (execution.status.name === 'RUNNING' || nativeIssue)) {
    throw new Error('Temporal planning run does not match its retained intake');
  }
  if (execution?.status.name === 'RUNNING') return current;
  const unavailable = 'The planning reply could not be recovered';
  const rawResult = !execution ? { finding: unavailable + ' because Temporal no longer has the recorded run.' }
    : mismatched ? { finding: unavailable + ' because the recorded run does not match this intake.' }
    : execution.status.name === 'COMPLETED' ? await handle.result().catch(error => {
      if (nativeIssue || readbackUnavailable(error)) throw error;
      return { finding: unavailable + ' from the completed Temporal run.' };
    }) : { finding: ['CANCELLED', 'TERMINATED'].includes(execution.status.name) ? 'Planning was stopped before it had a result.' : 'Planning ended before it had a result.' };
  const result = rawResult && typeof rawResult === 'object' ? rawResult :
    { finding: unavailable + ' because Temporal did not return a reply.' };
  const directory = 'path' in result ? await recordedPlanningDirectory(handle, turn).catch(error => {
    if (readbackUnavailable(error)) throw error;
    return undefined;
  }) : undefined;
  const latest = store.intake(id);
  if (latest.temporalTurn?.runId !== turn.runId || store.temporalRouteForIntake(id)?.attempt !== route.attempt) {
    throw new Error('A newer intake turn or repository route superseded the planning run');
  }
  if (!latest.pending) return latest;
  const issue = latest.temporalTurnIssue;
  if (!(issue && latest.native) && (latest.revision !== current.revision || latest.revision !== turn.revision)) {
    throw new Error('The planning intake changed during readback');
  }
  if (issue) {
    const invocation = latest.temporalTurnInvocation;
    if (!invocation || !isAbsolute(invocation.directory) || assignmentFingerprint([invocation, issue]) !== turn.fingerprint) {
      throw new Error('Temporal source read has no matching retained invocation');
    }
    const recorded = 'source' in result ? result.source : undefined;
    const turnFinished = {temporalTurn:undefined,temporalTurnInvocation:undefined,temporalTurnIssue:undefined};
    const failIssue = (lastError:string) => store.updateIntake(id,latest.revision,{...turnFinished,
      pending:false,ready:false,start:false,lastError,planningReadbackFailureRevision:latest.revision+1});
    if (!recorded && !latest.native) return failIssue('finding' in result && result.finding || unavailable + ' from the completed issue read.');
    const source: IssueSource = recorded ?? {
      ...issue, invocation: invocation.id, directory: invocation.directory, status: 'unavailable' as const,
      observedAt: new Date().toISOString(), error: 'finding' in result ? result.finding : undefined,
    };
    if (source.url !== issue.url || source.message !== issue.message || source.invocation !== invocation.id || source.directory !== invocation.directory) {
      throw new Error('Temporal source does not match its retained request');
    }
    try {validateSourceArtifact(source, invocation.directory);}
    catch(error){
      if(latest.native)throw error;
      return failIssue(unavailable + ' because the saved issue result is missing or invalid.');
    }
    return store.updateIntake(id, latest.revision, { ...turnFinished, sources: [...(latest.sources ?? []), source] });
  }
  const fail = (lastError: string) => store.updateIntake(id, latest.revision, {
    pending: false, ready: false, start: false, lastError, planningReadbackFailureRevision:latest.revision+1,
  });
  if ('finding' in result && result.finding) return fail(result.finding);
  if (!('path' in result) || !directory || !isAbsolute(directory)) return fail(unavailable + ' from the recorded invocation.');
  let validated: ReturnType<typeof validateIntakeReply>;
  try {
    const bytes = readScopedInvocationArtifact(directory, result.path, 'intake-reply.json', 'Temporal planning reply');
    if (createHash('sha256').update(bytes).digest('hex') !== result.sha256) throw new Error('Retained planning reply was changed');
    const reply = JSON.parse(bytes.toString('utf8'));
    const context = reply.notes === undefined && reply.ready === false
      ? { ...reply, notes: [latest.notes, reply.message].filter(Boolean).join('\n\n') } : reply;
    // Apply the same rules that were in force when the reply was retained.
    validated = validateIntakeReply(context, false, { version: reply.validation === 3 ? 3 : reply.validation === 2 ? 2 : 1 });
  } catch {
    return fail(unavailable + ' because the saved reply is missing or invalid.');
  }
  const project=intakeProject(store,latest);
  const { message: written, notes, ready, start, brief, plan, ownerPending, choices, planOnly: asked, caseHold, caseAnswers } = applyCasePlanning(project,latest,validated);
  const said = ownTrackerLinks(written, latest);
  if(ready&&latest.continuationOf)try{assertContinuationScope(store,{...latest,brief,plan});}
  catch(error){return fail((error as Error).message);}
  // "proceed" or "skip" on a suggested route or scope line asks for the work to be done; some models settle it without start.
  const prompt = latest.messages.findLast(item => item.role === 'user');
  const goAhead = ready && isGoAhead(prompt?.content);
  // Only the owner's words end a plan-only request, so a start that a superagent's answer brought does not count here.
  const planOnly = keepsPlanOnly({ asked, before: latest.planOnly, start: start && !prompt?.superagentDecision, goAhead });
  // A link alone waits for one word, whatever the planner settled.
  const held = start && !goAhead && startNeedsWord(latest, project);
  const starting = !prompt?.superagentDecision && !planOnly && !held && (start || goAhead);
  const message = held && ready ? said + '\n\nNothing is started yet, because the request is only a link. Say start, and it begins.' : said;
  const pending = replyOwnerPending({ready,start,starting,goAhead,ownerPending});
  const changes = {
    pending: false, ready, start: starting, selfStarted: starting && !goAhead && pending !== true && !latest.retryFrom && !latest.continuationOf &&
      latest.messages.filter(item => item.role === 'user').length === 1 ? true as const : undefined, ownerStart: starting && saidByOwner(latest) ? 'reply' : undefined, planOnly: planOnly || undefined, deliveryStartAt: starting ? Date.now() : undefined, notes, ...(choices ? { choices } : {}), ...keepPlannedSizes(latest,{brief,plan}), caseHold, caseAnswers, lastError: undefined,
    // A go-ahead starts a plan the reply still held for it; the owner already answered that question (#38).
    messages: [...latest.messages, { role: 'assistant', content: message,
      ...(pending!==undefined?{ownerPending:pending}:{}) }],
  } satisfies Partial<Intake>;
  try {
    return store.updateIntake(id, latest.revision, changes);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'Stale intake revision') throw error;
    // Another observer may have committed the same reply since we read the pending turn.
    const saved = store.intake(id);
    const expected = { ...latest, ...changes, revision: latest.revision + 1 };
    if (starting && Number.isFinite(saved.deliveryStartAt)) expected.deliveryStartAt = saved.deliveryStartAt;
    if (isDeepStrictEqual(saved, JSON.parse(JSON.stringify(expected)))) return saved;
    throw error;
  }
}

reconcileIntakeTurn satisfies ReconcileIntakeTurn;
