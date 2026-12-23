export type {GoalOutcomeReceipt} from '../contracts/ticket-binding.ts';
import type {AssignmentResult,AssignmentWait} from '../state/verified-result.ts';
export type {AssignmentResult,AssignmentWait} from '../state/verified-result.ts';
import {evidenceStrings} from '../state/verified-result.ts';
export {evidenceStrings,resultVerdictMatches,verifiedResult} from '../state/verified-result.ts';

export type AssignmentResultReference = Pick<AssignmentResult, 'candidate' | 'briefRevision' | 'fingerprint' | 'invocation' | 'directory'> & {
  artifactSha256: string;
};

const plain=(text:string)=>text.replace(/\s+/g,' ').trim();
const sentence=(text:string)=>text.replace(/[^.!?…]$/,'$&.');
/** Whether the passage stands in the text as whole words: a piece of a word is no quotation. Only scripts that put spaces between words can tell. */
function holdsWords(text:string,item:string){
  const joined=/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{M}\p{N}_]{2}/u;
  for(let at=text.indexOf(item);at>=0;at=text.indexOf(item,at+1)){
    if(!joined.test((text[at-1]??' ')+item[0])&&!joined.test(item.at(-1)+(text[at+item.length]??' ')))return true;
  }
  return false;
}

/**
 * `requirements` are the brief's outcome and criteria. The two sides of a contradiction can stand in one criterion, so a conflict is any
 * passage quoted from them, not a whole criterion (#1097). A refusal repeats the reason: the owner may be the next one to read it.
 */
export function assignmentWait(value:unknown,requirements:readonly string[]):AssignmentWait {
  const wait=value as Partial<AssignmentWait>|undefined;
  if(!wait||!['requirements','external'].includes(wait.kind??'')||typeof wait.reason!=='string'||!wait.reason.trim()
    ||typeof wait.resumeCondition!=='string'||!wait.resumeCondition.trim()||!evidenceStrings(wait.evidence)){
    throw Error('Waiting needs its prerequisite kind, diagnosis, resume condition and observed evidence'+
      (typeof wait?.reason==='string'&&wait.reason.trim()?`. The report said: ${plain(wait.reason).slice(0,600)}`:''));
  }
  if(wait.kind==='requirements'){
    // A passage is a whole requirement or enough of one to mean something. A part of another passage is not a second side, unless it is a requirement itself.
    const brief=requirements.map(plain),quoted=(item:string)=>brief.includes(item)||(item.length>=10||item.includes(' '))&&brief.some(text=>holdsWords(text,item));
    const passages=Array.isArray(wait.conflicts)?[...new Set(wait.conflicts.map(item=>typeof item==='string'?plain(item):''))]:[];
    if(!Array.isArray(wait.conflicts)||passages.filter(item=>brief.includes(item)||!passages.some(other=>other!==item&&other.includes(item))).length<2||!passages.every(quoted)){
      throw Error('Requirements waiting needs at least two different passages in conflicts, each quoted exactly from the outcome or a criterion of the brief: a whole one, or two or more words of it. '+
        `The reported contradiction: ${sentence(plain(wait.reason).slice(0,600))} It can go on when: ${sentence(plain(wait.resumeCondition).slice(0,300))}`);
    }
    return {kind:wait.kind,reason:wait.reason,resumeCondition:wait.resumeCondition,conflicts:wait.conflicts,evidence:wait.evidence};
  }
  return {kind:'external',reason:wait.reason,resumeCondition:wait.resumeCondition,conflicts:[],evidence:wait.evidence};
}
