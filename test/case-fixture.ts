import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../src/checks/invariant-verdict.ts';
import {formatCaseBlock} from '../src/checks/closed-cases.ts';

export const optionalCasePlanning={planning:{requireCaseBlock:false}};

export function caseOutcome(outcome:string,...criteria:string[]):string {
  return outcome+'\n\n'+formatCaseBlock(criteria.map((text,index)=>({id:String(index+1),text})));
}

export function caseAssignmentInput(brief:{outcome:string;acceptance:string[]}):string {
  return ROLE_ASSIGNMENT+JSON.stringify(brief)+ROLE_EVIDENCE;
}
