import type {Project} from '../project/project.ts';
import type {TemporalRoute} from '../state/repository-ownership.ts';
import type {Limits} from '../runtime/parallelism.ts';
import type {PressurePause} from '../runtime/machine-probe.ts';
import type {WorkflowClient} from '@temporalio/client';
export interface SourceSlotExecution {
  workflowId:string;
  runId:string;
  address:string;
  namespace:string;
}
export interface SourceSlot extends SourceSlotExecution {
  owner:string;
}
export interface SourceSlotWaiter {
  execution:SourceSlotExecution;
  attempt?:string;
  signal?:AbortSignal;
  client?:WorkflowClient;
  isLive(execution:SourceSlotExecution):Promise<boolean>;
}
export interface SourceAdmission {
  held:number;limit:number;resumeLimit?:number;stepDown?:Limits['stepDown'];report?:(paused:PressurePause[])=>void;
}
export function acquireSourceSlot(project:Project,route:TemporalRoute|undefined,owner:string,admission:((granted:SourceSlot[],queued:number)=>Promise<number|SourceAdmission>|number|SourceAdmission)|undefined,waiter:SourceSlotWaiter):Promise<boolean>;
export function releaseSourceSlot(project:Project,route:TemporalRoute|undefined,owner:string,attempt?:string):Promise<void>;
