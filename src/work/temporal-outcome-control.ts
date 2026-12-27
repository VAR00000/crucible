import type {PauseAcknowledgement} from '../contracts/record-types.ts';

export type RevisionedControl =
  {kind:'pause'|'resume';expectedRevision:number} |
  {kind:'amend';expectedRevision:number;instruction:string};

/** What happens to the tickets that wait for a cancelled one: build them without it, or cancel them too (#1246). */
export type DependentsChoice='build'|'cancel';
export type OutcomeControlRequest = {key:string}&(RevisionedControl|{kind:'cancel';dependents?:DependentsChoice});
export const outcomeDependentsQuery='outcomeDependents';
/** The unfinished tickets that wait for one, and whether that one sets up the checks they all need. */
export interface OutcomeDependents {keys:string[];setup:boolean}
export type OutcomeControlRoute = {state:'dispatched';workflowId:string;runId:string};
export type PendingOutcomeAcknowledgement = PauseAcknowledgement & {pendingAmendments:number};
export type OutcomeControlState =
  {state:'pending';control:PendingOutcomeAcknowledgement} | OutcomeControlRoute |
  {state:'closed';cancelled:boolean} | {state:'unknown'};
export type OutcomeControlResult = OutcomeControlRoute | PendingOutcomeAcknowledgement |
  {status:'cancellation-requested';runId:string} | {state:'closed'|'unknown'};

export function staleControlRevision(current:number):Error{
  return new Error(`stale revision: current is ${current}`);
}
