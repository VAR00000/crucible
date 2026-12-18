import {stallDefaults,type Project} from './project.ts';
import type {Intake,TemporalAdmission} from './store.ts';
import {runStartedAt} from './temporal-rpc.ts';

export const deliveryNeverStarted = 'No delivery workflow was recorded on the selected Temporal route.';
export const deliveryAdmissionStalled = 'The admission has no record of an issued workflow start.';
/** The end of a start that could not be re-issued: it names the command that starts the same settled plan again. */
export const deliveryStartAgain=(intake:string,error:string)=>
  `${deliveryAdmissionStalled} Starting it again failed: ${error} `+
  `Run crucible run --intake ${intake} to start it again from the same settled plan, or discard it and send the request again.`;
export const deliveryNotStartedYet = 'Delivery not started yet';
export const deliveryCancelledBeforeStart = 'Delivery was cancelled before it started.';

type DeliveryState =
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
  const stalled=Number.isFinite(started)?now-started>=minutes*60_000:!!intake.start;
  // Older admissions without a start flag may already exist on Temporal.
  if(admission&&admission.startIssued!==false)return {kind:stalled?'never-started':'starting',admission};
  return {kind:'queued',admission,stalled};
}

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
