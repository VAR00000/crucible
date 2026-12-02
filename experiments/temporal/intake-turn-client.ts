import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { defaultPayloadConverter, type WorkflowClient, type WorkflowHandle } from '@temporalio/client';
import type { Invocation } from '../../src/herdr.ts';
import { validateSourceArtifact, type IssueSource } from '../../src/issues.ts';
import { readScopedInvocationArtifact } from '../../src/invocation-input.ts';
import { isGoAhead, validateIntakeReply } from '../../src/planning.ts';
import type { FactoryStore, TemporalAdmission } from '../../src/store.ts';
import { matchesTemporalAssignment } from '../../src/temporal-assignment-status.ts';
import { boundedPlanningResumeDirectory } from '../../src/temporal-planning-artifact.ts';
import { assignmentFingerprint } from './assignment-client.ts';
import type { intakeTurnWorkflow } from './workflows.ts';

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

export async function reconcileIntakeTurn(client: WorkflowClient, store: FactoryStore, id: string) {
  const current = store.intake(id);
  const turn = current.temporalTurn;
  const route = store.temporalRouteForIntake(id);
  if (!turn?.runId || turn.namespace !== client.options.namespace || !route ||
      (turn.routeAttempt !== undefined && turn.routeAttempt !== route.attempt)) {
    throw new Error('Intake has no acknowledged Temporal planning run on the selected route');
  }
  if (!current.pending) return current;
  const handle = client.getHandle<typeof intakeTurnWorkflow>(turn.workflowId, turn.runId, { followRuns: false });
  const execution = await handle.describe();
  if (execution.workflowId !== turn.workflowId || execution.runId !== turn.runId ||
      !matchesTemporalAssignment(execution, turn.taskQueue, turn.fingerprint, 'intakeTurnWorkflow')) {
    throw new Error('Temporal planning run does not match its retained intake');
  }
  if (execution.status.name === 'RUNNING') return current;
  const result = execution.status.name === 'COMPLETED'
    ? await handle.result()
    : { finding: 'Temporal planning run ended with status ' + execution.status.name };
  const directory = 'path' in result ? await recordedPlanningDirectory(handle, turn) : undefined;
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
    const source: IssueSource = 'source' in result && result.source ? result.source : {
      ...issue, invocation: invocation.id, directory: invocation.directory, status: 'unavailable' as const,
      observedAt: new Date().toISOString(), error: 'finding' in result ? result.finding : undefined,
    };
    if (source.url !== issue.url || source.message !== issue.message || source.invocation !== invocation.id || source.directory !== invocation.directory) {
      throw new Error('Temporal source does not match its retained request');
    }
    validateSourceArtifact(source, invocation.directory);
    return store.updateIntake(id, latest.revision, { sources: [...(latest.sources ?? []), source],
      temporalTurn: undefined, temporalTurnInvocation: undefined, temporalTurnIssue: undefined });
  }
  if ('source' in result && result.source) throw new Error('Planning reply unexpectedly contains a source');
  if ('finding' in result) {
    return store.updateIntake(id, latest.revision, { pending: false, ready: false, lastError: result.finding });
  }
  if (!('path' in result)) throw new Error('Temporal planning run has no reply reference');
  if (!directory || !isAbsolute(directory)) {
    throw new Error('Temporal planning reply has no matching invocation');
  }
  const bytes = readScopedInvocationArtifact(directory, result.path, 'intake-reply.json', 'Temporal planning reply');
  if (createHash('sha256').update(bytes).digest('hex') !== result.sha256) throw new Error('Retained planning reply was changed');
  const reply = JSON.parse(bytes.toString('utf8'));
  const context = reply.notes === undefined && reply.ready === false
    ? { ...reply, notes: [latest.notes, reply.message].filter(Boolean).join('\n\n') } : reply;
  // A reply retained before the current planning rules is read back by the rules it was retained under.
  const { message, notes, ready, start, brief, plan, ownerPending } = validateIntakeReply(context, false, {
    version: reply.validation === 3 ? 3 : reply.validation === 2 ? 2 : 1,
  });
  if(ready&&latest.continuationOf)try{store.assertContinuationScope({...latest,brief,plan});}
  catch(error){return store.updateIntake(id,latest.revision,{pending:false,ready:false,lastError:(error as Error).message});}
  // "proceed" or "skip" on a suggested route or scope line asks for the work to be done; some models settle it without start.
  const goAhead = ready && isGoAhead([...latest.messages].reverse().find(item => item.role === 'user')?.content);
  return store.updateIntake(id, latest.revision, {
    pending: false, ready, start: start || goAhead, notes, brief, plan, lastError: undefined,
    messages: [...latest.messages, { role: 'assistant', content: message,
      ...(ownerPending!==undefined?{ownerPending}:{}) }],
  });
}
