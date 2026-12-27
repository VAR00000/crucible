import {createHash} from 'node:crypto';
import type {Job} from '../store.ts';
export interface AssignmentResult {
  summary:string;findings:string[];evidence:string[];
  candidate:string;briefRevision:number;fingerprint:string;
  invocation:string;directory:string;
  authorFeedback?:string[];
}
export function evidenceStrings(value:unknown):value is string[]{
  return Array.isArray(value)&&value.length>0&&value.every(item=>typeof item==='string'&&!!item.trim());
}
export interface AssignmentWait {
  kind:'requirements'|'external';
  reason:string;
  resumeCondition:string;
  conflicts:string[];
  /** The recorded invariant, by ID or number, that a passage in `conflicts` comes from. */
  conflictRules?:Record<string,string>;
  evidence:string[];
}
export function fingerprint(job:Job,content:Pick<AssignmentResult,'summary'|'findings'|'evidence'|'authorFeedback'>):string{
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
