import type {AssignmentWait} from './assignment-result.ts';
import type {ConformanceFinding,FiledConformance} from '../checks/review-obligations.ts';
import type {TEMPORAL_ISSUE_SOURCE_UNAVAILABLE} from '../contracts/temporal-evidence-signatures.ts';

interface ReviewLocation {candidate:string;fingerprint:string;directory:string}
type FailureCode = typeof TEMPORAL_ISSUE_SOURCE_UNAVAILABLE;

export interface FinalReviewVerdict extends ReviewLocation {
  status?:'passed'|'rejected';
  pass:boolean;
  repairable:boolean;
  findings:string[];
  evidence:string[];
  contractCoverage?:string;
  /** Wrong results the reviewer noted without blocking on them. */
  followUps?:string[];
  /** A passed stage's conformance findings, then the follow-up ticket each became once filed. */
  conformance?:(import('../checks/review-obligations.ts').ConformanceFinding|import('../checks/review-obligations.ts').FiledConformance)[];
  failureCode?:FailureCode;
}

export interface FinalReviewUnavailable extends Partial<ReviewLocation> {
  status:'unavailable';
  reason:string;
  failureCode?:FailureCode;
}

export interface FinalReviewBlocked extends Partial<ReviewLocation> {
  status:'blocked';
  reason:string;
  failureCode?:FailureCode;
  unconfirmedVerifierStop?:true;
}

export type FinalReviewResult = FinalReviewVerdict | FinalReviewUnavailable | FinalReviewBlocked;
/**
 * An invalid verdict names what is wrong with its own fields (`correctable`, `fields`), so the same reviewer can be asked
 * to resubmit it. `acceptable` marks a pass with no findings that lacks only its evidence arrays (#61).
 */
export type BoundedFinalReviewRead = FinalReviewVerdict | (ReviewLocation & ({status:'invalid';reason?:string;correctable?:true;fields?:string[];acceptable?:true} | {waiting:AssignmentWait}));
export type FinalReviewHold = Pick<AssignmentWait,'reason'|'resumeCondition'> & {id:string;kind:'recheck';publication?:true;
  /** The owner's answer that integrates on the reviewer's pass and the recorded evidence, offered beside Re-check (#61). */
  ask?:import('../contracts/owner-ask.ts').OwnerAsk};

/** The owner's choice of that answer on a whole-goal final review hold. */
export interface FinalReviewAnswer {hold:string;answer:string}

/** Why a goal has no final review when a ticket of it is not delivered. */
export const undeliveredOutcomes = 'Aggregate review needs every outcome delivered';

/** What one run of the final reviewer may work. Its waits for a usage limit, a lost connection, a budget or a place on the machine do not count (#1137). */
export const FINAL_REVIEW_TIMEOUT_MS = 20*60_000;

/** The time limit of a final reviewer: the project's own for Verifiers when it is shorter. */
export const finalReviewTimeout = (verifierMs:number) => verifierMs>0?Math.min(verifierMs,FINAL_REVIEW_TIMEOUT_MS):FINAL_REVIEW_TIMEOUT_MS;

export const finalReviewOutOfTime = (timeoutMs=FINAL_REVIEW_TIMEOUT_MS) => `The final review reached its ${Math.ceil(timeoutMs/60_000)}-minute limit.`;

export const finalReviewCouldNotRun = (reason:string) => `Final review could not run: ${reason}`;

/** The correction turn for a verdict refused for its own fields (#61); the same reviewer resubmits it whole. */
export const finalReviewCorrection = (reason:string, fields:readonly string[]=[]) =>
  `\n\nYour final review verdict was refused: ${reason}\n`+(fields.length?`Missing or malformed: ${fields.join(', ')}.\n`:'')+
  'Resubmit the complete verdict as one JSON object: the same candidate, pass and findings, adding exactly what is missing. '+
  '"evidence" and "goalEvidence" are nonempty arrays of strings naming what you observed and how it shows the goal is met; '+
  '"conformance" is an array ([] when nothing drifted); include any security section your input asks for. '+
  'Do not change your judgment: if you can no longer support pass:true, return pass:false with findings.';

/** The same correction for a source Verifier's verdict refused for its own fields (#61). */
export const sourceVerdictCorrection = (reason:string) =>
  `\n\nYour verdict was refused: ${reason}\n`+
  'Resubmit the complete verdict as one JSON object: the same candidate, pass and findings, adding exactly what the refusal names '+
  '(the candidate, a boolean "pass", the required security section, a "measureChanges" entry for each listed change, or a "criteria" entry with met and a note for each acceptance item). '+
  'Do not change your judgment: if you can no longer support pass:true, return pass:false with findings.';

export type GoalAggregate = FinalReviewResult | {pass:false;finding:string};

export function projectFinalReview(aggregate:GoalAggregate):FinalReviewResult {
  if ('finding' in aggregate) return {status:'unavailable',reason:aggregate.finding};
  // The legacy reader required evidence even on rejection. Empty evidence marks its synthesized failure.
  if (aggregate.status===undefined && !aggregate.pass && aggregate.evidence?.length===0 && aggregate.findings?.length) {
    const {candidate,fingerprint,directory,failureCode}=aggregate;
    return {status:'unavailable',reason:aggregate.findings.join(' '),candidate,fingerprint,directory,...(failureCode?{failureCode}:{})};
  }
  return aggregate;
}

export function finalReviewReport(aggregate:GoalAggregate):{
  aggregate?:boolean;aggregateFindings?:string[];aggregateUnavailable?:string;aggregateContractCoverage?:string;aggregateConformance?:string[];
} {
  const review=projectFinalReview(aggregate);
  if(review.status==='unavailable')return {aggregateUnavailable:review.reason};
  if(review.status==='blocked')return {aggregate:false,aggregateFindings:[review.reason]};
  return {aggregate:review.pass,aggregateFindings:review.findings,
    ...(review.contractCoverage?{aggregateContractCoverage:review.contractCoverage}:{}),
    ...(review.conformance?.length?{aggregateConformance:conformanceReport(review.conformance)}:{})};
}

/** One line per conformance finding with what became of it, for the goal report and the dashboard. Workflow-safe. */
export function conformanceReport(items:readonly (ConformanceFinding|FiledConformance)[]):string[]{
  return items.map(item=>`Conformance (${item.kind}): ${item.summary}`+('url' in item?` Ticket: ${item.url}`
    :'local' in item?' Kept as a local follow-up: no tracker.':'failed' in item?` Filing failed: ${item.failed.slice(0,300)}`:' Not filed yet.'));
}
