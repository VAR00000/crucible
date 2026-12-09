import {workflowInfo} from '@temporalio/workflow';
import {waitingTaskQueue} from './waiting-queue.ts';

export function admissionActivityOptions(){
  return {taskQueue:waitingTaskQueue(workflowInfo().taskQueue),startToCloseTimeout:'12 hours',
    heartbeatTimeout:'30 seconds',cancellationType:'WAIT_CANCELLATION_COMPLETED',
    retry:{initialInterval:1000,maximumInterval:5000}} as const;
}
