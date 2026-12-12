import type {AssignmentWait} from './assignment-result.ts';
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
  /** The stage's conformance findings and the follow-up ticket each became. */
  conformance?:import('./review-obligations.ts').FiledConformance[];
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
export type BoundedFinalReviewRead = FinalReviewVerdict | (ReviewLocation & ({status:'invalid'} | {waiting:AssignmentWait}));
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
  aggregate?:boolean;aggregateFindings?:string[];aggregateUnavailable?:string;aggregateContractCoverage?:string;
} {
  const review=projectFinalReview(aggregate);
  if(review.status==='unavailable')return {aggregateUnavailable:review.reason};
  if(review.status==='blocked')return {aggregate:false,aggregateFindings:[review.reason]};
  return {aggregate:review.pass,aggregateFindings:review.findings,
    ...(review.contractCoverage?{aggregateContractCoverage:review.contractCoverage}:{})};
}
