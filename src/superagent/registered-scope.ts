import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {unknownProject} from '../state/project-identity.ts';
import {FactoryStore} from '../store.ts';

/**
 * Refuses a listening scope that names nothing. The dashboard, a folder and a chat all suggest names, and a scope with a wrong one is
 * accepted in silence and then hears nothing (#1046).
 */
export function assertRegisteredScope(state:string,{project,goal}:{project?:string;goal?:string},hint=''):void{
  if(project===undefined&&goal===undefined)return;
  const file=join(state,'factory.sqlite'),store=existsSync(file)?new FactoryStore(file,{readOnly:true}):undefined;
  try{
    const projects=store?.projects()??[];
    if(project!==undefined&&!projects.some(item=>item.id===project))throw Error(unknownProject(project,projects));
    if(goal===undefined)return;
    const owner=store?.intakes().find(intake=>intake.id===goal)?.project;
    if(!owner)throw Error(`No goal has the ID ${goal}. crucible status lists the goals with their IDs.`);
    if(project!==undefined&&owner!==project)throw Error(`Goal ${goal} belongs to project ${owner}, not ${project}.${hint}`);
  }finally{store?.close();}
}
