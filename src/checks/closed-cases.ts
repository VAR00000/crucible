import {suppliedAssignment} from './invariant-verdict.ts';
import type {ClosedCase} from '../contracts/case-blocks.ts';
export type {ClosedCase} from '../contracts/case-blocks.ts';
import {closedCaseBlock,validatedClosedCases} from '../contracts/case-blocks.ts';
export {formatCaseBlock,closedCaseBlock,omitCaseBlocks,withoutCaseBlocks} from '../contracts/case-blocks.ts';

export function briefCaseList({outcome,acceptance}:{outcome?:unknown;acceptance?:unknown}):ClosedCase[]|null|undefined {
  return closedCaseBlock([outcome,...(Array.isArray(acceptance)?acceptance:[])].filter(item=>typeof item==='string').join('\n'));
}

/** What an amendment does to the examples of an older value: nobody wrote those separately, they follow from it (#1127). */
export const amendedValueRule='When an amendment changes a value, each acceptance example or listed case that only follows from the old value changes with it. '+
  'Judge it by the new value and name it as a follow-up. Ask only when an amendment conflicts with a separate requirement. A recorded rule changes only when an amendment names it.';

/** Accepted corrections supersede earlier case blocks, including the original brief's block. */
export function effectiveCaseList(original:ClosedCase[]|null|undefined,amendments:readonly string[]):ClosedCase[]|null|undefined {
  for(const text of amendments.toReversed()){
    const cases=closedCaseBlock(text);
    if(cases!==undefined)return cases;
  }
  return original;
}

export function verificationCaseList(input:string|undefined):ClosedCase[]|undefined {
  const marker='\n\nVerification candidate:\n',start=input?.lastIndexOf(marker)??-1;
  if(input&&start>=0)try{
    const binding=JSON.parse(input.slice(start+marker.length));
    if(Object.hasOwn(binding,'caseList'))return validatedClosedCases(binding.caseList);
  }catch{return;}
  return briefCaseList(suppliedAssignment(input)??{})??undefined;
}
