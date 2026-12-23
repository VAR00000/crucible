/** The most stdout a mutation report may hold, in bytes. */
export const mutationReportLimit=64*1024;
/** What `HERDR_MUTATION_FILES` holds when a mutation command runs with no candidate: delivery and setup verification both send it. */
export const noMutationFiles='[]';

/** The mutation command reports one JSON array of surviving mutant descriptions on stdout. */
export function mutationFailure(report:string,maxSurvivors:number):string|undefined{
  const invalid='Mutation command must write a JSON array of surviving mutant descriptions to stdout.';
  let survivors:unknown;
  try{survivors=JSON.parse(report);}
  catch{return invalid;}
  if(!Array.isArray(survivors)||survivors.some(item=>typeof item!=='string'||!item.trim()))return invalid;
  if(survivors.length>maxSurvivors)
    return `Mutation check found ${survivors.length} surviving mutants (maximum ${maxSurvivors}):\n${survivors.map(item=>'- '+item).join('\n')}`;
}
