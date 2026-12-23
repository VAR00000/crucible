export const DEFAULT_OWNER_TIMEOUT_HOURS = 168;
export const MILLISECONDS_PER_HOUR = 60 * 60_000;
export const expiredOwnerResponse = 'The owner response window expired. Start a new attempt on this ticket when its blocker is resolved.';

export interface HoldSettings { ownerTimeoutHours?: number }

export interface RecheckRequest {
  hold: string;
  /** Reject before accepting an update whose ID must remain available for retry. */
  rejectIfUnavailable?: true;
}
export type RecheckResult = {status:'recheck-requested'} | {status:'not-applicable';reason:string};

/** The whole-goal final review's answer update: the recorded answer (`recheck-requested` only in histories before the patch). */
export type FinalReviewAnswerResult = {status:'answer-accepted'} | {status:'recheck-requested'};

export function parseHoldSettings(value: unknown): HoldSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('holds must be a JSON object');
  const { ownerTimeoutHours } = value as Record<string, unknown>;
  if (ownerTimeoutHours === undefined) return {};
  if (typeof ownerTimeoutHours === 'number') {
    const timeMs = Math.round(ownerTimeoutHours * MILLISECONDS_PER_HOUR);
    if (Number.isSafeInteger(timeMs) && timeMs > 0) return { ownerTimeoutHours };
  }
  throw Error('holds.ownerTimeoutHours must be a positive number of hours');
}
