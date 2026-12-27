// What a running workflow says about steps that don't get on: Temporal tries a failing step again without an end and reports it nowhere else (#1171).
import type {WorkflowExecutionDescription} from '@temporalio/client';

export interface FailingStep {
  /** The step's identity for as long as it is pending. */
  id:string;
  outcome?:string;
  step:string;
  since:string;
  kind:'failing'|'paused'|'unclaimed';
  attempts?:number;
  /** The last try ended because its worker went away (a restart, a sleep), or so it looked. */
  workerLost?:true;
  /** The last failure, for the owner. It never becomes wake text, because it can quote any output. */
  detail?:string;
}

type Raw=Pick<WorkflowExecutionDescription['raw'],'pendingActivities'|'pendingWorkflowTask'>;

/** Failures in a row before a step is told: 1 to 5 minutes for an activity. A launch that gives up by itself does so at its tenth. */
export const failingActivityTries=10;
export const failingWorkflowTries=5;
/** A step that failed often before (its worker was restarted, for example) and has run this long since gets on again.
 * Longer than the 5 minutes after which Temporal ends a hanging step of the shorter kinds. */
const steadyMs=6*60_000;
const paused=4,started=2,scheduled=1,benign=1,heartbeatTimeout=4;

const stepNames:Readonly<Record<string,string>>={
  executeInvocation:'Running an agent or a check',stopInvocation:'Stopping an agent or a check',prepareResume:'Resuming an agent',
  deliverCandidate:'Delivering the change',stopPublication:'Stopping a delivery',reconcileAmendedPublication:'Reading back a delivery',
  acquireDispatchSlot:'Waiting for a free slot',acquireGoalSlot:'Waiting for a free slot',prepareGoalOutcome:'Preparing a ticket',
  settleIntegrationPublication:'Confirming a joint delivery',
};
const slotWaits=new Set(['acquireDispatchSlot','acquireGoalSlot']);
type Time={seconds?:unknown;nanos?:number|null}|null|undefined;
const at=(time:Time)=>time?.seconds==null?undefined:Number(time.seconds)*1000+(time.nanos??0)/1e6;
const iso=(...times:(number|undefined)[])=>new Date(times.find(time=>time!==undefined)??0).toISOString();
const line=(text?:string|null)=>text?.replace(/[\s\p{Cc}\p{Cf}]+/gu,' ').trim().slice(0,500)||undefined;

export function failingSteps(workflowId:string,runId:string,raw:Raw,now:number):FailingStep[]{
  const outcome=/\/(?:outcome|ticket-satisfaction)\/([^/]+)/.exec(workflowId)?.[1];
  const found:FailingStep[]=[];
  for(const activity of raw.pendingActivities??[]){
    const type=activity.activityType?.name??'activity',attempts=(activity.attempt??1)-1,failure=activity.lastFailure;
    const common={id:`${runId}/${activity.activityId}`,...(outcome?{outcome}:{}),step:stepNames[type]??type};
    const detail=line(failure?.cause?.message??failure?.message),began=at(activity.lastStartedTime);
    const lost=failure?.timeoutFailureInfo?.timeoutType===heartbeatTimeout||failure?.applicationFailureInfo?.type==='WorkerShutdown';
    if(activity.state===paused){
      const pause=activity.pauseInfo,reason=line(pause?.manual?.reason);
      // Its own identity, so that a step already told as failing is told again.
      found.push({...common,id:common.id+'/paused',kind:'paused',since:iso(at(pause?.pauseTime),began,now),...(reason??detail?{detail:reason??detail}:{})});
    // A wait for a free slot ends each turn with a failure that calls itself benign (goal-admission.ts). Its tries are
    // turns, not failures, so another failure there names no count.
    }else if(attempts>=failingActivityTries&&failure&&failure.applicationFailureInfo?.category!==benign&&
      !(activity.state===started&&began!==undefined&&now-began>steadyMs))
      found.push({...common,kind:'failing',since:iso(at(activity.lastAttemptCompleteTime),began,now),...(slotWaits.has(type)?{}:{attempts}),...(lost?{workerLost:true as const}:{}),...(detail?{detail}:{})});
    else if(activity.state===scheduled&&at(activity.scheduledTime)!==undefined)
      found.push({...common,kind:'unclaimed',since:iso(at(activity.scheduledTime))});
  }
  const task=raw.pendingWorkflowTask,failures=(task?.attempt??1)-1;
  const workflow={id:`${runId}/workflow`,...(outcome?{outcome}:{}),step:'Crucible\'s own workflow',since:iso(at(task?.originalScheduledTime),now)};
  if(failures>=failingWorkflowTries)found.push({...workflow,kind:'failing',attempts:failures});
  else if(task?.state===scheduled)found.push({...workflow,kind:'unclaimed'});
  return found;
}
