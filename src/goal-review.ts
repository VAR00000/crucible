import { createHash } from 'node:crypto';
import type { FactoryStore, Job } from './store.ts';
import {verifiedResult,type AssignmentResult} from './assignment-result.ts';
import type {IssueReviewSource} from './issues.ts';
import type {InvariantCoverage} from './contract-coverage.ts';
import type {CiReceipt} from './ci-check.ts';
import type {NarrowedTicket} from './orchestrator-triage.ts';

export interface GoalReview {
  intake: string;
  fingerprint: string;
  original: { outcome: string; acceptance: string[] };
  parentTicketSource?: IssueReviewSource;
  contractCoverage?: {summary:string;invariants?:InvariantCoverage[]};
  superseded?:{outcome:string;acceptance:string[];replacement:string}[];
  cancelled?:{outcome:string;reason?:string}[];
  outcomes: { id: string; outcome: string; acceptance: string[]; briefRevision: number; covers: number[];
    dependencies: string[]; commit: string; context?: string;result?:AssignmentResult; ticketSource?:IssueReviewSource; ciChecks?:CiReceipt[]; narrowed?:NarrowedTicket }[];
}

export function goalReview(store: FactoryStore, job: Job): GoalReview | undefined {
  if (!job.goal || !job.candidate) return;
  const intake = store.intake(job.goal.intake), jobs = store.conversationJobs(intake);
  if (jobs.length < 2 || jobs.some(item => item.id !== job.id && item.phase !== 'Delivered'&&!verifiedResult(item))) return;
  const original = { outcome: intake.brief!.outcome, acceptance: intake.brief!.acceptance };
  const outcomes = jobs.map(item => ({ id: item.id, outcome: item.outcome, acceptance: item.acceptance,
    briefRevision: item.briefRevision ?? 1, covers: item.goal!.covers, dependencies: item.dependencies,
    commit: item.id === job.id ? job.candidate! : item.effect==='result'?item.result!.candidate:item.deliveredCommit!, context: item.context,
    ...(item.effect==='result'?{result:item.result}: {}) }));
  const fingerprint = createHash('sha256').update(JSON.stringify({ original, outcomes, policy: job.verificationPolicy })).digest('hex');
  return { intake: intake.id, fingerprint, original, outcomes };
}
