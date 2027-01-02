import {createHash} from 'node:crypto';
import type {GitDelivery} from './git.ts';

export interface MergeReviewRequest{
 candidate:string;base:string;policy:string;fingerprint:string;
 merges:{commit:string;common:string;parents:{commit:string;paths:string[]}[]}[];
}
export interface MergePreservation{
 fingerprint:string;
 comparisons:{merge:string;parent:string;paths:string[];evidence:string[];checks:string[]}[];
}
/** Review all new merges, including behavior absent from the net candidate/base diff. */
export async function mergeReviewRequirement(git:GitDelivery,workspace:string,base:string,candidate:string,policy:string):Promise<MergeReviewRequest|undefined>{
 const rows=(await git.command(workspace,'rev-list','--first-parent','--min-parents=2','--parents',`${base}..${candidate}`,'--')).split('\n').filter(Boolean);
 if(!rows.length)return;
 const merges:MergeReviewRequest['merges']=[];
 for(const row of rows){
  const [commit,...parents]=row.split(' '),common=await git.command(workspace,'merge-base','--octopus',...parents);
  const comparisons:MergeReviewRequest['merges'][number]['parents']=[];
  for(const parent of parents){
   const paths=(await git.command(workspace,'diff','--no-renames','--ignore-submodules=none','--name-only','-z',common,parent,'--')).split('\0').filter(Boolean).sort();
   comparisons.push({commit:parent,paths});
  }
  merges.push({commit:commit!,common,parents:comparisons});
 }
 const subject={candidate,base,policy,merges};
 return {...subject,fingerprint:createHash('sha256').update(JSON.stringify(subject)).digest('hex')};
}
const texts=(value:unknown):value is string[]=>Array.isArray(value)&&value.every(item=>typeof item==='string'&&!!item.trim());
export function validMergePreservation(value:unknown,request:MergeReviewRequest):value is MergePreservation{
 if(!value||typeof value!=='object')return false;
 const report=value as MergePreservation;
 if(report.fingerprint!==request.fingerprint||!Array.isArray(report.comparisons))return false;
 const required=request.merges.flatMap(merge=>merge.parents.map(parent=>({merge:merge.commit,parent:parent.commit,paths:parent.paths})));
 if(report.comparisons.length!==required.length)return false;
 return required.every(item=>{
  const matching=report.comparisons.filter(row=>row&&row.merge===item.merge&&row.parent===item.parent);
  if(matching.length!==1)return false;const row=matching[0]!;
  return texts(row.paths)&&new Set(row.paths).size===row.paths.length&&JSON.stringify([...row.paths].sort())===JSON.stringify(item.paths)
   &&texts(row.evidence)&&row.evidence.length>0&&texts(row.checks)&&row.checks.length>0;
 });
}
