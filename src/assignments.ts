import type {Brief,Job} from './store.ts';

export interface Assignment {
  key:string;outcome:string;acceptance:string[];effect?:Brief['effect'];dependencies?:string[];
}
export interface AssignmentOrigin {parent:string;owner:string;key:string;invocation:string;base:string}

/** Agent-visible submission contract for the existing durable assignment boundary. */
export function contributionInterface(effect:Brief['effect']){
 const candidate='<actual full committed HEAD of your assigned workspace>';
 return {version:1,transport:'final-json',requiresTool:false,optional:true,
  submit:'When useful durable work fits your current outcome and acceptance, return the request envelope as your final role JSON. Otherwise perform your own assignment directly. The Runner creates requested children after accepting the reply and retains their owner. This yields work; it does not claim completed acceptance.',
  requestExample:{candidate,assignments:[{key:'unique-contribution-key',outcome:'One bounded independently checkable outcome',
   acceptance:['Observed evidence required from this contribution'],dependencies:[]}]},
  waitExample:{candidate,collect:true},
  collection:'Use waitExample only while contributors remain unfinished. On continuation, inspect contributions and relatedOutcomes, collect returned evidence, and submit the assembled candidate or report when ready. Preserve explicit pauses and cancellations; reuse existing children instead of duplicating them.',
  sourceOwnership:'Children use their isolated worktrees and return independently verified commits, possibly unchanged, for the owner to assemble.'};
}

export function verifiedContribution(job:Job):boolean{
  return job.phase==='Contributed'&&!!job.assignment&&job.effect!=='result'&&!!job.candidate
    &&job.verification?.candidate===job.candidate&&job.verification.base===job.workspace?.base
    &&job.verification.briefRevision===(job.briefRevision??1)&&job.verification.policyHash===job.verificationPolicy;
}

export function validateAssignments(value:unknown,parent:Job,retainedKeys:readonly string[]=[]):asserts value is Assignment[]{
  if(!Array.isArray(value)||!value.length)throw Error('Assignments require scoped contributions');
  const keys=new Set<string>();
  for(const item of value){
    if(!item||typeof item.key!=='string'||!item.key.trim()||keys.has(item.key)
      ||typeof item.outcome!=='string'||!item.outcome.trim()||!Array.isArray(item.acceptance)||!item.acceptance.length
      ||item.acceptance.some((text:unknown)=>typeof text!=='string'||!text.trim())
      ||(item.effect!==undefined&&item.effect!=='result'&&item.effect!=='change')
      ||(item.dependencies!==undefined&&(!Array.isArray(item.dependencies)||item.dependencies.some((key:unknown)=>typeof key!=='string'))))
      throw Error('Assignments need unique keys, outcomes, acceptance and dependency keys');
    keys.add(item.key);
  }
  const visited=new Set<string>(),visiting=new Set<string>();
  const visit=(key:string)=>{
    if(!keys.has(key)&&retainedKeys.includes(key))return;
    if(!keys.has(key))throw Error('Assignment dependency is unknown');
    if(visiting.has(key))throw Error('Assignment dependencies contain a cycle');
    if(visited.has(key))return;
    visiting.add(key);for(const dependency of value.find(item=>item.key===key).dependencies??[])visit(dependency);
    visiting.delete(key);visited.add(key);
  };
  for(const key of keys)visit(key);
}
