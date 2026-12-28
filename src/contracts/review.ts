import type {RetainedIssue} from './record-types.ts';
export interface NarrowedTicket {title:string;loss:string;acceptance:string[];followUp:{outcome:string;url:string}}
/** Security signals the Orchestrator looks for while planning (#576). */
export const securitySignalKinds=['untrusted-input','secrets','outbound-network','outside-writes'] as const;
export type SecuritySignalKind=typeof securitySignalKinds[number];
export const deployments=['public','private','local'] as const;
/**
 * The planning security pass of a goal: what was detected, where it runs and whether its reviews need a security section.
 * `untrusted-input`: untrusted external input reaching a model or shell; `secrets`: secrets and tokens; `outbound-network`:
 * outbound network to arbitrary hosts; `outside-writes`: file writes outside the workspace.
 */
export interface SecurityReview {
  signals:{kind:SecuritySignalKind;where:string}[];
  deployment:typeof deployments[number];
  review:'required'|'not-required';
  reason:string;
}
/** New records use the tracker or goal outcome identity as their key. */
export interface CaseHold {key:string;question:string;exhausted?:true;
  /** The question asked about an open contract ambiguity, so only an answer to it exhausts that ambiguity. */
  ambiguity?:true;
  /** The work is a ticket that already exists, so its own text can stand for the answer. */
  ticket?:true;
  /** One result the plan already names, shown as an example of an answer. */
  example?:string}
export interface CaseAnswer {identity:string;answer?:string;ambiguity?:true}
export interface CaseOverride {key:string;at:string;brief:string}
export interface TaggedTestResult {
  tags: readonly string[];
  status: 'not-run' | 'passed' | 'failed';
}
export interface ContractCoverage {
  proven: string[];
  pending: string[];
  missing: string[];
}
export type CheckRun = {id: string; outcome?: string; runMs?: number} &
  ({exitCode: 0} | {conclusion: string; completedAt?: string});
export type Proof =
  | {kind: 'check'; name: string; receipt: string; run: CheckRun; test?: never}
  | {kind: 'test'; name: string; receipt: string; record: number; test: TaggedTestResult; run?: never};
export interface InvariantCoverage {
  /** Latest goal's retained results for the declared tag, separate from contract proof. */
  tagEvidence?:{tag:string;result?:'passed'|'failed'|'not-run'|'unavailable'};
  id: string;
  text: string;
  status: keyof ContractCoverage;
  detail?: string;
  proof?: Proof;
}
export type IssueReviewSource = Pick<RetainedIssue,'url'|'status'|'file'|'title'|'error'>;
