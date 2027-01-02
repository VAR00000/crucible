import { deliveryState } from '../project/delivery-start.ts';
import { join } from 'node:path';
import { Client, Connection } from '@temporalio/client';
import { caseBriefIdentity, caseQuestion, matchesCaseIdentity, missingCaseTicket } from '../checks/case-dispatch.ts';
import { captureInstructions } from '../contracts/engineering-skills.ts';
import { resolveIntakeBackend } from '../agents/backend-startup.ts';
import { sameBackendSelection } from '../agents/backend-config.ts';
import { assertTemporalIssueSources } from '../project/issues.ts';
import { intakeProject } from '../work/intake-workflow.ts';
import { GoalDependencyRefused, PlanReturned, TicketHeld, returnedPlanQuestion, unresolvedGoalDependencies, waitingReceipt } from '../work/goal-dependencies.ts';
import { addGateSetup, claimPlanTickets, openTickets, planTicketHolder, takenTicketsQuestion, ticketLabel, ticketView } from '../work/tickets.ts';
import { goalStillRuns } from '../work/temporal-assignment-status.ts';
import { reconcileRoutedGoal, startRoutedGoal } from './assignment-client.ts';
import { ensureTemporalWorker } from './worker-startup.mjs';
import { FactoryPausedError, pausedReceipt } from '../work/factory-pause.ts';
import { GitDelivery } from '../project/git.ts';
import { bootstrapChecks } from './policy.mjs';
import { prototypeBootstrapRefusal, refusesPrototypeOnBootstrap } from '../project/prototype-delivery.ts';
import { temporalConnectTimeout, temporalRpc, temporalWorkflowTimeout } from '../work/temporal-rpc.ts';
import {assertContinuationScope} from '../work/continuation-scope.ts';
import {directAddress} from '../platform/temporal-address.ts';

/** A settled plan that never started and waits for the owner's go. */
function waitsForGo(intake) {
  return !intake.temporalAdmission && !intake.start && !intake.deliveryStartFailure;
}

/** The messages with the settled plan's go-ahead question marked answered, or undefined when nothing is pending. */
function answeredGoAhead(messages) {
  const last = messages.at(-1);
  if (last?.role !== 'assistant' || last.ownerPending === false) return;
  return [...messages.slice(0,-1), {...last, ownerPending:false}];
}

/** Gives a plan back when another open request works on one of its tickets. Nothing has been filed or dispatched for it. */
async function assertTicketsFree(store, intake, address, reserve = false) {
  const holder = await planTicketHolder(store, intake, goal => goalStillRuns(store, goal, address), { reserve });
  if (!holder) return;
  const refusal = new TicketHeld(holder.goal, ticketLabel(holder.ticket)), current = store.intake(intake.id), last = current.messages.at(-1);
  const messages = last?.role === 'assistant' && last.content === refusal.message ? current.messages.with(-1, { ...last, ownerPending: true })
    : [...current.messages, { role: 'assistant', content: refusal.message, ownerPending: true }];
  store.updateIntake(intake.id, current.revision, { startWait: undefined, start: false, deliveryStartAt: undefined, deliveryStartFailure: undefined,
    deliveryStartWasIssued: undefined, deliveryStartReissued: undefined, messages });
  throw refusal;
}

export async function delegateTemporalIntake(store, state, id, revision, ensureWorker = ensureTemporalWorker, providedClient, yolo, dispatchAsIs = false, ownerStart = false) {
  let initial = store.intake(id);
  yolo ??= initial.keptYolo;
  const route = store.temporalRouteForIntake(id);
  if (initial.native?.discussionOnly || initial.native?.codexGoalPaused)
    throw new Error('The terminal planner chat held this plan, and Crucible 1.5.1 removed that chat. Send the request again with crucible intake.');
  if (!route || initial.revision !== revision || initial.pending || (!initial.ready && !initial.caseHold) || initial.dashboardDismissedAt ||
      !initial.brief || initial.invocation || initial.job || initial.jobs?.length) {
    throw new Error('Delegate only a current settled intake on the selected Temporal route');
  }
  store.assertTemporalDispatchOpen(id, 'temporalAdmission');
  if (initial.temporalAdmission?.cancelStartRequested) throw new Error('Delivery start cancellation is pending');
  const initialDelivery = deliveryState(initial);
  if (initialDelivery.kind === 'idle' || initialDelivery.kind === 'queued' || initialDelivery.kind === 'waiting' || initialDelivery.kind === 'ended' && !initialDelivery.admission) {
    assertContinuationScope(store,initial);
    assertTemporalIssueSources(initial.sources, 'goal delegation');
    // One rule for every plan approved before an in-place target move, bootstrap or not: it was planned against the old
    // target, so it is planned again instead of starting there or following the move unseen.
    const registered=store.project(initial.project),captured=initial.temporalProject;
    if(captured&&!initial.temporalAdmission&&!initial.temporalGoalManifest&&(captured.repo!==registered.repo||(captured.delivery?.integration??captured.target)!==registered.target))
      throw new Error(`The project moved to ${registered.target} after this plan was approved for ${captured.delivery?.integration??captured.target}. Start a new request to plan it on the new target.`);
    const project=intakeProject(store,initial);
    const missing = missingCaseTicket(project,initial,initial.caseHold?.key) ?? missingCaseTicket(project,initial);
    if (dispatchAsIs && (!missing || !initial.caseHold || !matchesCaseIdentity(missing,initial.caseHold.key))) {
      throw new Error('Dispatch as is requires a current acceptance question');
    }
    const caseOverrides = dispatchAsIs
      ? [...(initial.caseOverrides ?? []), {key:missing.identity,at:new Date().toISOString(),brief:caseBriefIdentity(missing)}]
      : initial.caseOverrides;
    const next = dispatchAsIs ? missingCaseTicket(project,{...initial,caseOverrides}) : missing;
    if (next) {
      const hold = !dispatchAsIs && initial.caseHold || caseQuestion(next,{...initial,caseOverrides});
      if (initial.caseHold !== hold) {
        store.updateIntake(id,revision,{ready:false,start:false,deliveryStartAt:undefined,caseHold:hold,caseOverrides,
          messages:[...initial.messages,{role:'assistant',content:hold.question,ownerPending:true}]});
      }
      if (dispatchAsIs) return { engine: 'temporal', caseHold: hold };
      throw new Error(hold.question);
    }
    if (dispatchAsIs) {
      const messages = initial.messages.map((message,index)=>index===initial.messages.length-1&&message.role==='assistant'
        ?{...message,ownerPending:false}:message);
      initial = store.updateIntake(id,revision,{ready:true,start:true,deliveryStartAt:Date.now(),
        deliveryStartFailure:undefined,deliveryStartWasIssued:undefined,deliveryStartReissued:undefined,caseHold:undefined,caseOverrides,messages});
      revision = initial.revision;
    }
  } else if (dispatchAsIs) throw new Error('This goal already has an issued dispatch');
  if (!initial.ready) throw new Error('Delegate only a current settled intake');
  // A plan that depends on another goal cannot start before it lands. The request waits on that goal and starts by itself
  // (public #58); a goal that can no longer land returns the plan to its owner.
  const unresolved = initial.temporalAdmission ? [] : unresolvedGoalDependencies(store, state, initial);
  if (unresolved.length) {
    const waiting = unresolved.find(item => item.kind === 'wait');
    if (waiting && unresolved.every(item => item.kind === 'wait')) {
      const answeredNow = ownerStart && waitsForGo(initial) && answeredGoAhead(initial.messages);
      // A wait already on this goal keeps its record; the owner's start still answers the go question.
      if (initial.startWait?.goal === waiting.id && answeredNow) store.updateIntake(id, revision, { messages: answeredNow });
      if (initial.startWait?.goal !== waiting.id) {
        store.updateIntake(id, revision, { startWait: { goal: waiting.id, title: waiting.title, since: new Date().toISOString(),
          ...(initial.startWait?.ownerStart || ownerStart ? { ownerStart: true } : {}) },
          start: true, ...(ownerStart ? { ownerStart: 'command', planOnly: undefined } : {}), deliveryStartAt: undefined, deliveryStartFailure: undefined, deliveryStartWasIssued: undefined, deliveryStartReissued: undefined,
          ...(answeredNow ? { messages: answeredNow } : {}) });
      }
      // A wait is the expected outcome, not a failure: the receipt says what it waits for and every caller reports it as success (live run).
      return waitingReceipt(waiting);
    }
    if (initial.start || initial.startWait) {
      store.updateIntake(id, revision, { startWait: undefined, start: false, deliveryStartAt: undefined,
        messages: [...initial.messages, { role: 'assistant', content: returnedPlanQuestion(unresolved), ownerPending: true }] });
    }
    throw new GoalDependencyRefused(unresolved, false);
  }
  if (!initial.temporalAdmission) await assertTicketsFree(store, initial);
  // A teammate can have the ticket already. The owner decides, and starting again after that question means to start anyway (#1113).
  const asked = initial.ticketsTaken;
  const confirmed = asked && (asked.startAnyway || ownerStart || initial.messages.slice(asked.message + 1).some(message => message.role === 'user'));
  const claimed = initial.temporalAdmission ? {taken:[]} : await claimPlanTickets(store, initial, confirmed ? asked.holders : undefined);
  if (claimed.taken.length) {
    const question = takenTicketsQuestion(claimed.taken), last = initial.messages.at(-1);
    const messages = last?.role === 'assistant' && last.content === question ? initial.messages : [...initial.messages, { role: 'assistant', content: question, ownerPending: true }];
    store.updateIntake(id, revision, { startWait: undefined, start: false, deliveryStartAt: undefined, deliveryStartFailure: undefined, deliveryStartWasIssued: undefined,
      deliveryStartReissued: undefined, messages, ...(ownerStart ? { planOnly: undefined } : {}),
      ticketsTaken: { message: messages.length - 1, holders: { ...asked?.holders, ...Object.fromEntries(claimed.taken.map(ticket => [ticket.url, ticket.holders])) } } });
    throw new PlanReturned(question);
  }
  // The instructions are pinned when the settled plan is approved, even if worker startup then fails.
  // The owner starting a plan that waited for the go answers its question, so it is not open once delivery runs (#38).
  // Automatic starts and retries after a failed start keep a question the Orchestrator left open while starting.
  const answered = ownerStart && waitsForGo(initial) && answeredGoAhead(initial.messages);
  const approvedRevision = initial.temporalAdmission && initial.instructions ? revision : store.updateIntake(id, revision, {
    instructions: initial.instructions ?? captureInstructions(state),
    // The goals it depended on have landed in the target, so the dependencies are reconciled (public #58).
    ...(!initial.temporalAdmission && initial.brief.dependencies.length ? {brief:{...initial.brief,dependencies:[]}} : {}),
    ...(!initial.temporalAdmission?{startWait:initial.startWait?{...initial.startWait,landed:true}:undefined,start:true,
      // A retry from a landed wait keeps the time the start was first tried, so a start that keeps failing stalls and ends (public #64).
      waitsForResume:undefined,
      deliveryStartAt:initial.startWait?.landed&&initial.deliveryStartAt?initial.deliveryStartAt:Date.now(),deliveryStartFailure:undefined,deliveryStartWasIssued:undefined,deliveryStartReissued:undefined}:{}),
    ...(answered?{messages:answered}:{}),
    // The owner started a plan that was asked for without its execution, so a retry may start it too (#1125).
    ...(ownerStart?{ownerStart:'command',planOnly:undefined}:{}),
    ...(confirmed?{ticketsTaken:{...asked,startAnyway:true}}:{}),
  }).revision;
  let worker;
  try { worker = await ensureWorker(store, state, id); }
  catch (error) {
    if (!(error instanceof FactoryPausedError)) throw error;
    // The approved start is stored; the worker issues it after crucible resume. A recorded admission is recovered as it is.
    if (!initial.temporalAdmission) store.updateIntake(id, approvedRevision, { waitsForResume: true, keptYolo: yolo });
    return pausedReceipt(id);
  }
  const assertCurrent = expected => {
    const current = store.intake(id);
    if (current.revision !== expected) throw new Error('Intake revision changed during Temporal admission');
    const selected = store.temporalRouteForIntake(id);
    if (selected?.attempt !== route.attempt || selected.state !== route.state) throw new Error('Temporal route changed during admission');
    store.assertTemporalDispatchOpen(id, 'temporalAdmission');
    return current;
  };
  if (providedClient && (providedClient.options.namespace !== worker.namespace || providedClient.connection.options?.address !== worker.address)) {
    throw Error('Provided Temporal client differs from the retained Worker binding');
  }
  let approved = assertCurrent(approvedRevision);
  // Superagent starts already checked and captured the same policy the manifest will use.
  if (!approved.temporalAdmission && (!approved.temporalBackend?.frozenPermissions || yolo !== undefined)) {
    const project = intakeProject(store,approved);
    const instructions = approved.instructions ?? captureInstructions(state);
    const { projectConfigFile, temporalBackend } = await resolveIntakeBackend(store, state, project, approved, instructions, yolo);
    approved = assertCurrent(approvedRevision);
    if (!approved.temporalAdmission && (!approved.instructions || approved.projectConfigFile !== projectConfigFile ||
        !approved.temporalBackend?.admitted || !sameBackendSelection(approved.temporalBackend, temporalBackend))) {
      approved = store.updateIntake(id, approvedRevision, { instructions, temporalBackend, projectConfigFile });
    }
  }
  if(!approved.temporalGoalManifest&&!approved.temporalAdmission){
    const project=approved.temporalProject??store.project(approved.project);
    if(project.bootstrap){
      const git=new GitDelivery(),target=await git.target(project);
      const configured=await bootstrapChecks(git,project.repo,target,project);
      approved=assertCurrent(approved.revision);
      if(typeof configured==='string')approved=addGateSetup(store,approved,project);
      else if(approved.temporalProject)approved=store.updateIntake(id,approved.revision,{temporalProject:configured});
      else store.registerProject(configured);
    }
    // The same refusal preparation gives, before any tracker ticket opens or the goal starts.
    if(refusesPrototypeOnBootstrap(approved,approved.temporalProject??store.project(approved.project)))throw Error(prototypeBootstrapRefusal);
  }
  // Checked again in one step with noting them as its own: another plan can have started meanwhile.
  if (!approved.temporalAdmission) await assertTicketsFree(store, approved, worker.address, true);
  const opened = await openTickets(store, id, {unassigned: claimed.unassigned});
  const dispatch = async client => {
    const current = assertCurrent(approved.revision);
    const retained = current.temporalAdmission;
    if (retained?.cancelStartRequested) throw new Error('Delivery start cancellation is pending');
    const delivery = deliveryState(current);
    if (delivery.kind === 'starting' || delivery.kind === 'never-started' || delivery.kind === 'running') {
      if (delivery.admission.taskQueue !== worker.taskQueue) throw new Error('Retained Temporal start belongs to a different task queue');
      await reconcileRoutedGoal(client, store, id, delivery.admission);
    } else {
      const directory = join(state, 'native', id, 'artifacts', 'temporal-' + approved.revision);
      await startRoutedGoal(client, store, id, approved.revision, worker.taskQueue, directory, current.temporalBackend ?? undefined);
    }
    // The goal it waited for has landed and the start is admitted, so the retry marker has done its work (public #64).
    const admitted = store.intake(id);
    if (admitted.startWait) store.updateIntake(id, admitted.revision, { startWait: undefined });
    const { workflowId, runId } = admitted.temporalAdmission;
    return { engine: 'temporal', workflowId, runId, ...(opened.tickets.length ? {tickets:opened.tickets.map(ticketView)} : {}),
      ...(claimed.notice || opened.notice ? {ticketNotice:[claimed.notice, opened.notice].filter(Boolean).join(' ')} : {}) };
  };
  if (providedClient) return dispatch(providedClient);
  const connection = Connection.lazy({ ...directAddress(worker.address), connectTimeout: temporalConnectTimeout });
  try {
    await temporalRpc(`Temporal dispatch connection/GetSystemInfo at ${worker.address}`, () => connection.ensureConnected());
    const client = new Client({ connection, namespace: worker.namespace });
    return await connection.withDeadline(Date.now() + temporalWorkflowTimeout,()=>dispatch(client.workflow));
  } finally { await connection.close(); }
}
