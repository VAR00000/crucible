import type {Project} from '../contracts/project-types.ts';
import type {TicketBinding,GoalOutcomeReceipt} from '../contracts/ticket-binding.ts';
import type {Intake,PlannedOutcome} from '../store.ts';
export type ScopeChange = 'rule'|'split'|'narrow'|'unknown';
export interface CapturedOutcome extends Pick<GoalOutcomeReceipt,'key'|'status'|'workflowId'|'blockedBy'> {
  binding?:TicketBinding;
  candidates:string[];
  commit?:string;
  change?:ScopeChange;
  /** The owner cancelled it: a continuation leaves it out instead of waiting for it (#1246). */
  cancelled?:true;
}
export interface CapturedContinuation extends Plan {
  source:GoalName;
  root:string;
  project:Project;
  startedAt?:string;
  outcomes:CapturedOutcome[];
}
export interface ContinuationProblem {reason:string}
export interface RetryFrom {
  intake:string;
  outcome:string;
  /** The child run and hold identity recorded in the source ticket's owner notice, when available. */
  hold?:string;
  ticket?:string;
  /** The ticket's own title, so the new try is not named by a bare address. */
  title?:string;
  continuation?:CapturedContinuation|ContinuationProblem;
}
export type GoalName = {id:string;title:string};
export type Plan = Pick<Intake,'notes'|'sources'>&{brief:NonNullable<Intake['brief']>;plan:PlannedOutcome[]};
export type DependentDraft = Plan & {source:string;project:Project;tickets:TicketBinding[]};
