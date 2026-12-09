export type TicketCheckPhase = 'planning' | 'dispatch';

export const TICKET_CHECK_TIMEOUT_MS=60_000;
export const TICKET_CHECK_TOKEN_LIMIT=32_000;
export const TICKET_CHECK_TOKEN_BUDGET='TICKET_CHECK_TOKEN_BUDGET';
export const ticketCheckExecutionOptions={startToCloseTimeout:'75 seconds',scheduleToCloseTimeout:'90 seconds',heartbeatTimeout:'5 seconds',
  retry:{maximumAttempts:1},cancellationType:'WAIT_CANCELLATION_COMPLETED'} as const;

export interface CoveredCriterion {
  index:number;
  path:string;
  reason:string;
}

/** A bounded observation of the original acceptance against one target commit. */
export interface TicketNeedCheck {
  phase:TicketCheckPhase;
  outcome:'still-needed'|'already-done'|'partly-done'|'superseded'|'unchecked';
  at:string;
  commit?:string;
  remaining:string[];
  covered:CoveredCriterion[];
  detail?:string;
  replacement?:TicketReplacement;
  applied?:true;
}

export interface TicketReplacement {url:string;quote:string}
export interface TicketSupersessionHold {
  kind:'decision';id:string;reason:string;ask:import('./dashboard-model.ts').OwnerAsk;
}
export type TicketSupersessionAnswer='close'|'dispatch';

export interface TicketSatisfaction {
  commit:string;
  checks:string[];
  criteria?:TicketCriterionEvidence[];
}

export interface TicketCriterionEvidence {path:string;excerpt:string;note:string}
