import type {PauseAcknowledgement} from './temporal/invocation-workflow.ts';

export type RevisionedControl =
  {kind:'pause'|'resume';expectedRevision:number} |
  {kind:'amend';expectedRevision:number;instruction:string};

export type OutcomeControlRequest = {key:string}&(RevisionedControl|{kind:'cancel'});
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
