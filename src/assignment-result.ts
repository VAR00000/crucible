import {createHash} from 'node:crypto';
import type {Job} from './store.ts';
import type { CRUCIBLE_GUARD_DENIED, TEMPORAL_ISSUE_SOURCE_UNAVAILABLE } from './temporal-evidence-signatures.ts';
import type {TicketNeedCheck,TicketSatisfaction} from './ticket-need.ts';
import type {NarrowedTicket} from './orchestrator-triage.ts';

export interface AssignmentResult {
  summary:string;findings:string[];evidence:string[];
  candidate:string;briefRevision:number;fingerprint:string;
  invocation:string;directory:string;
  authorFeedback?:string[];
}

export type AssignmentResultReference = Pick<AssignmentResult, 'candidate' | 'briefRevision' | 'fingerprint' | 'invocation' | 'directory'> & {
  artifactSha256: string;
};

export interface GoalOutcomeReceipt {
  key: string;
  status: 'Delivered'|'Completed'|'Blocked'|'Superseded'|'Cancelled';
  cancelled?:true;
  narrowed?:NarrowedTicket;
  workflowId?: string;
  evidenceDirectory?: string;
  secondOpinion?:string;
  followUps?:string[];
  satisfaction?:TicketSatisfaction;
  replacement?:string;
  needChecks?:TicketNeedCheck[];
  /** Joint delivery retains the ticket’s original verdict alongside the commit that landed. */
  deliveredCommit?:string;
  /** The commits in the published range, retained independently of its base. */
  deliveredCommits?:string[];
  verifiedCandidate?:string;
  blockedBy?: string[];
  unconfirmedVerifierStop?: true;
  failureCode?: typeof TEMPORAL_ISSUE_SOURCE_UNAVAILABLE|typeof CRUCIBLE_GUARD_DENIED;
  waiting?:{reason:string;resumeCondition:string};
  /** Why the outcome stopped, with the first finding or failure for a blocked outcome. */
  reason?:string;
}

export function evidenceStrings(value:unknown):value is string[]{
  return Array.isArray(value)&&value.length>0&&value.every(item=>typeof item==='string'&&!!item.trim());
}

export interface AssignmentWait {
  kind:'requirements'|'external';
  reason:string;
  resumeCondition:string;
  conflicts:string[];
  evidence:string[];
}

export function assignmentWait(value:unknown,acceptance:readonly string[]):AssignmentWait {
  const wait=value as Partial<AssignmentWait>|undefined;
  if(!wait||!['requirements','external'].includes(wait.kind??'')||typeof wait.reason!=='string'||!wait.reason.trim()
    ||typeof wait.resumeCondition!=='string'||!wait.resumeCondition.trim()||!evidenceStrings(wait.evidence)){
    throw Error('Waiting needs its prerequisite kind, diagnosis, resume condition and observed evidence');
  }
  if(wait.kind==='requirements'){
    if(!Array.isArray(wait.conflicts)||new Set(wait.conflicts).size<2||!wait.conflicts.every(item=>acceptance.includes(item))){
      throw Error('Requirements waiting needs at least two conflicting requirements quoted exactly from the brief');
    }
    return {kind:wait.kind,reason:wait.reason,resumeCondition:wait.resumeCondition,conflicts:wait.conflicts,evidence:wait.evidence};
  }
  return {kind:'external',reason:wait.reason,resumeCondition:wait.resumeCondition,conflicts:[],evidence:wait.evidence};
}

function fingerprint(job:Job,content:Pick<AssignmentResult,'summary'|'findings'|'evidence'|'authorFeedback'>):string{
  return createHash('sha256').update(JSON.stringify({job:job.id,candidate:job.workspace!.base,briefRevision:job.briefRevision??1,
    outcome:job.outcome,acceptance:job.acceptance,instructions:job.instructions?.revision,...content})).digest('hex');
}

export function resultVerdictMatches(job:Job):boolean{
  const report=job.result,verification=job.verification;
  return !!report&&job.effect==='result'&&!!job.workspace&&report.candidate===job.workspace.base
    &&report.briefRevision===(job.briefRevision??1)&&verification?.candidate===report.candidate
    &&verification.base===job.workspace.base&&verification.briefRevision===(job.briefRevision??1)&&evidenceStrings(verification.evidence)
    &&verification.resultFingerprint===report.fingerprint&&verification.invocation!==report.invocation
    &&fingerprint(job,{summary:report.summary,findings:report.findings,evidence:report.evidence,authorFeedback:report.authorFeedback})===report.fingerprint;
}

export function verifiedResult(job:Job):boolean{return job.phase==='Completed'&&resultVerdictMatches(job);}

export function captureResult(value:unknown,job:Job):AssignmentResult{
  const report=value as Partial<AssignmentResult>|undefined;
  if(!report||typeof report.summary!=='string'||!report.summary.trim()||!Array.isArray(report.findings)
    ||report.findings.some(item=>typeof item!=='string'||!item.trim())||!evidenceStrings(report.evidence))
    throw Error('A result needs a summary, concrete findings and observed evidence');
  const content={summary:report.summary,findings:report.findings,evidence:report.evidence,authorFeedback:[...(job.feedback??[])]};
  const candidate=job.workspace!.base,briefRevision=job.briefRevision??1;
  return {...content,candidate,briefRevision,fingerprint:fingerprint(job,content),invocation:job.invocation!.spec.id,directory:job.invocation!.spec.directory};
}
