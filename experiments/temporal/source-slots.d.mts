import type {Project} from '../../src/project.ts';
import type {TemporalRoute} from '../../src/repository-ownership.ts';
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
  isLive(execution:SourceSlotExecution):Promise<boolean>;
}
export function acquireSourceSlot(project:Project,route:TemporalRoute|undefined,owner:string,admission:((granted:SourceSlot[],queued:number)=>Promise<number|{held:number;limit:number}>|number|{held:number;limit:number})|undefined,waiter:SourceSlotWaiter):Promise<boolean>;
export function releaseSourceSlot(project:Project,route:TemporalRoute|undefined,owner:string,attempt?:string):Promise<void>;
