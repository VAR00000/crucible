/** The parts of a collected result that identify it as an assignment and say what depends on it. */
export interface IdentifiedOutcome {contribution?:{key:string;dependencies:string[];base?:string};contributions?:IdentifiedOutcome[]}

/** Each result carries its assignment key, dependency edges and base, so collection and repair can tell what depends on it. */
export function identified<T extends IdentifiedOutcome>(child:{key?:string;dependencies?:string[];review?:{base?:string}},outcome:T):T{
  return child.key?{...outcome,contribution:{key:child.key,dependencies:child.dependencies??[],...(child.review?.base?{base:child.review.base}:{})}}:outcome;
}

/**
 * For every result in a collected tree: its key, and whether a sibling under the same owner depends on it.
 * A result without a recorded identity (collected by an older Factory) has no key and must keep blocking.
 */
export function contributionIdentities<T extends IdentifiedOutcome>(contributions:readonly T[]):Map<T,{key?:string;needed:boolean}>{
  const identities=new Map<T,{key?:string;needed:boolean}>();
  const visit=(siblings:readonly T[])=>{
    const needed=new Set(siblings.flatMap(item=>item.contribution?.dependencies??[]));
    for(const item of siblings){
      identities.set(item,{key:item.contribution?.key,needed:!!item.contribution&&needed.has(item.contribution.key)});
      visit((item.contributions??[]) as T[]);
    }
  };
  visit(contributions);
  return identities;
}
