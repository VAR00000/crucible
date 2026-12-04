import {patched,workflowInfo} from '@temporalio/workflow';
import {waitingTaskQueue} from './waiting-queue.ts';

export function admissionActivityOptions(){
  const taskQueue=patched('isolated-waiting-activities')?waitingTaskQueue(workflowInfo().taskQueue):undefined;
  return {taskQueue,startToCloseTimeout:'12 hours',heartbeatTimeout:'30 seconds',cancellationType:'WAIT_CANCELLATION_COMPLETED',
    ...(taskQueue?{retry:{initialInterval:1000,maximumInterval:5000}}:{})} as const;
}
