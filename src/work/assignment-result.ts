export type {GoalOutcomeReceipt} from '../contracts/ticket-binding.ts';
import type {AssignmentResult,AssignmentWait} from '../state/verified-result.ts';
export type {AssignmentResult,AssignmentWait} from '../state/verified-result.ts';
import {evidenceStrings} from '../state/verified-result.ts';
export {evidenceStrings,resultVerdictMatches,verifiedResult} from '../state/verified-result.ts';

export type AssignmentResultReference = Pick<AssignmentResult, 'candidate' | 'briefRevision' | 'fingerprint' | 'invocation' | 'directory'> & {
  artifactSha256: string;
};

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
