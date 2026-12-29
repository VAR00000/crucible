import {stallDefaults} from '../contracts/project-types.ts';
import type {Project} from '../contracts/project-types.ts';
import {runStartedAt} from '../contracts/temporal-run.ts';
import type {Intake,TemporalAdmission} from '../store.ts';
export const deliveryAdmissionStalled = 'The admission has no record of an issued workflow start.';
export const deliveryCancelledBeforeStart = 'Delivery was cancelled before it started.';
export type DeliveryState =
  | {kind:'idle'}
  | {kind:'queued';admission?:TemporalAdmission;stalled:boolean}
  | {kind:'starting'|'never-started';admission:TemporalAdmission}
  | {kind:'running';admission:TemporalAdmission}
  | {kind:'ended';admission?:TemporalAdmission;failure?:string;wasIssued?:true}
  /** An approved start refused for a goal it depends on; it starts again when that goal lands (public #58). */
  | {kind:'waiting';goal:string;title:string};

export function deliveryState(intake:Intake,project?:Project,now=Date.now(),
  observed?:{runId:string;status:string}):DeliveryState {
  const admission=intake.temporalAdmission;
  if(intake.deliveryStartFailure)
    return {kind:'ended',failure:intake.deliveryStartFailure,wasIssued:intake.deliveryStartWasIssued};
  if(admission?.runId){
    const closed=observed?.runId===admission.runId&&
      ['COMPLETED','FAILED','CANCELLED','TERMINATED','TIMED_OUT'].includes(observed.status);
    return {kind:closed?'ended':'running',admission};
  }
  if(intake.dashboardDismissedAt)return {kind:'ended'};
  if(intake.startWait&&!intake.startWait.landed&&intake.start&&!admission)return {kind:'waiting',goal:intake.startWait.goal,title:intake.startWait.title};
  if(admission?.workflowType!=='goalWorkflow'&&
    (admission||!intake.start||intake.pending||!intake.ready||!intake.brief||intake.job||intake.jobs?.length||intake.invocation))
    return {kind:'idle'};

  // Older auto-start drafts only retained the planning workflow's start time.
  const started=intake.deliveryStartAt??Date.parse(runStartedAt(intake.temporalTurn?.runId)??'');
  const minutes=(intake.temporalProject??project)?.stall?.activityMinutes??stallDefaults.activityMinutes;
  // A start kept during a pause waits for `crucible resume`, however long that takes.
  const stalled=!intake.waitsForResume&&(Number.isFinite(started)?now-started>=minutes*60_000:!!intake.start);
  // Older admissions without a start flag may already exist on Temporal.
  if(admission&&admission.startIssued!==false)return {kind:stalled?'never-started':'starting',admission};
  return {kind:'queued',admission,stalled};
}

/** Why a start needs somebody, for a person to read. */
export function deliveryStartProblem(state:DeliveryState) {
  if(state.kind==='ended'&&state.failure)return {
    step:state.failure===deliveryCancelledBeforeStart?'Delivery cancelled before starting':
      state.wasIssued?'Delivery never started':'Delivery admission stalled',
    reason:state.failure,
  };
  if(state.kind==='never-started')
    return {step:'Delivery start unconfirmed',reason:'The delivery start needs to be checked on its Temporal route.'};
  if(state.kind==='queued'&&state.stalled)
    return {step:'Delivery admission stalled',reason:deliveryAdmissionStalled};
}
