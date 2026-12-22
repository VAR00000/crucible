/** Owner authority over every project. */
export const allProjects='*';

/** What a superagent may read: its listening scope, plus the projects it holds owner authority for. */
export interface SuperagentSight {scope:{project?:string;goal?:string};ownerProjects?:string[]}

export function superagentSees(context:SuperagentSight|undefined,intake:{project:string;id:string}){
  const scope=context?.scope,owned=context?.ownerProjects??[];
  if(owned.includes(allProjects)||owned.includes(intake.project))return true;
  return !scope||(!scope.project||intake.project===scope.project)&&(!scope.goal||intake.id===scope.goal);
}
