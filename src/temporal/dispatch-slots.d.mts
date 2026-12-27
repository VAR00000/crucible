import type {WorkflowClient} from '@temporalio/client';
import type {MachineSample} from '../runtime/parallelism.ts';

export function admitDispatch(request:{repo:string;owner:string;kind:string;ticket:string;parallelism?:unknown;sample?:MachineSample;
  stale?:(owner:string)=>Promise<boolean>;maxRemote?:number;client?:WorkflowClient;state?:string}):Promise<{admitted:boolean;reason:string}>;
export function dispatchedTickets(repo:string):Promise<{cloud:Set<string>;here:Set<string>}>;
export function dispatchKind(repo:string,owner:string):Promise<string|undefined>;
export function releaseDispatch(slot:{repo:string;owner:string}):Promise<void>;
export function dispatchTicket(workflowId:string):string;
