import type {AssignmentWait} from './assignment-result.ts';
import type {ConformanceFinding,FiledConformance} from './review-obligations.ts';
import type {TEMPORAL_ISSUE_SOURCE_UNAVAILABLE} from './temporal-evidence-signatures.ts';

interface ReviewLocation {candidate:string;fingerprint:string;directory:string}
type FailureCode = typeof TEMPORAL_ISSUE_SOURCE_UNAVAILABLE;

export interface FinalReviewVerdict extends ReviewLocation {
  status?:'passed'|'rejected';
  pass:boolean;
  repairable:boolean;
  findings:string[];
  evidence:string[];
  contractCoverage?:string;
  /** A passed stage's conformance findings, then the follow-up ticket each became once filed. */
  conformance?:(import('./review-obligations.ts').ConformanceFinding|import('./review-obligations.ts').FiledConformance)[];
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
export type BoundedFinalReviewRead = FinalReviewVerdict | (ReviewLocation & ({status:'invalid';reason?:string} | {waiting:AssignmentWait}));
export type FinalReviewHold = Pick<AssignmentWait,'reason'|'resumeCondition'> & {id:string;kind:'recheck';publication?:true};

export const finalReviewCouldNotRun = (reason:string) => `Final review could not run: ${reason}`;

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
