import {existsSync} from 'node:fs';
import {join} from 'node:path';
import type {InstructionSnapshot} from '../contracts/engineering-skills.ts';

export type MvpFindingClass='BLOCKER'|'FOLLOW-UP'|'SPECULATIVE';
export type MvpBasis='acceptance'|'existing-contract'|'required-check'|'observed-defect'|'material-risk';

export interface MvpReviewBinding {
 candidate:string; base:string; briefRevision:number; policyHash:string;
}
export interface MvpReviewFinding {
 classification:MvpFindingClass;
 summary:string;
 basis?:MvpBasis;
 reference?:string;
 location?:string;
 evidence?:string[];
}
export interface MvpReview {
 version:1;
 binding:MvpReviewBinding;
 findings:MvpReviewFinding[];
}
export interface MvpVerdict {
 valid:boolean;
 errors:string[];
 blockers:MvpReviewFinding[];
 observations:MvpReviewFinding[];
}

const nonblank=(value:unknown):value is string=>typeof value==='string'&&value.trim().length>0;
export function hasMvpReviewPolicy(snapshot?:InstructionSnapshot):boolean{
 return !!snapshot&&existsSync(join(snapshot.directory,'vendor/stop-that-shit/pin.json'));
}

/** The Runner validates binding and structure, not the truth of a reviewer's factual claims. */
export function validateMvpReview(input:unknown,binding:MvpReviewBinding,acceptance:readonly string[]):MvpVerdict{
 const invalid=(error:string):MvpVerdict=>({valid:false,errors:[error],blockers:[],observations:[]});
 if(!input||typeof input!=='object'||Array.isArray(input))return invalid('Versioned MVP review is missing');
 const review=input as Partial<MvpReview>;
 if(review.version!==1||!review.binding||typeof review.binding!=='object'||Array.isArray(review.binding))
  return invalid('Invalid MVP review version or binding');
 if(review.binding.candidate!==binding.candidate||review.binding.base!==binding.base
  ||review.binding.briefRevision!==binding.briefRevision||review.binding.policyHash!==binding.policyHash)
  return invalid('MVP review refers to a different candidate, base, brief or verification policy');
 if(!Array.isArray(review.findings))return invalid('MVP review findings must be an array');
 const errors:string[]=[],blockers:MvpReviewFinding[]=[],observations:MvpReviewFinding[]=[];
 for(const [index,finding] of review.findings.entries()){
  const prefix='finding '+(index+1);
  if(!finding||typeof finding!=='object'||Array.isArray(finding)
   ||!['BLOCKER','FOLLOW-UP','SPECULATIVE'].includes(finding.classification)
   ||!nonblank(finding.summary)){errors.push(prefix+' lacks a valid classification and summary');continue;}
  if(finding.classification!=='BLOCKER'){observations.push(finding);continue;}
  if(!['acceptance','existing-contract','required-check','observed-defect','material-risk'].includes(finding.basis??'')
   ||!nonblank(finding.reference)||!nonblank(finding.location)
   ||!Array.isArray(finding.evidence)||!finding.evidence.length||!finding.evidence.every(nonblank)){
   errors.push(prefix+' has no specific basis, reference, location and evidence');continue;
  }
  if(finding.basis==='acceptance'&&!acceptance.includes(finding.reference!))
   errors.push(prefix+' cites an acceptance criterion absent from the current brief');
  else blockers.push(finding);
 }
 return {valid:errors.length===0,errors,blockers,observations};
}
