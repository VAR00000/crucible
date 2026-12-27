import {isCancellation,patched,workflowInfo,type CancellationScope} from '@temporalio/workflow';
import {waitingTaskQueue} from './waiting-queue.ts';

export function admissionActivityOptions(){
  return {taskQueue:waitingTaskQueue(workflowInfo().taskQueue),startToCloseTimeout:'12 hours',
    heartbeatTimeout:'30 seconds',cancellationType:'WAIT_CANCELLATION_COMPLETED',
    retry:{initialInterval:1000,maximumInterval:5000}} as const;
}

/**
 * Whether a wait for a place ended because its scope was cancelled. The wait also ends its own turn every minute with a benign failure, and
 * Temporal reports that failure instead of the cancellation when the cancel arrives in the same moment.
 */
export const admissionStopped=(error:unknown,scope:CancellationScope):boolean=>
  isCancellation(error)||scope.consideredCancelled&&patched('stopped-while-queued');
