import type {FactoryStore} from '../../src/store.ts';
import type {GitDelivery} from '../../src/project/git.ts';

/** Live qualification only: target effects must follow the recorded Runner integration. */
export async function assertTargetBoundary(store:FactoryStore,git:GitDelivery,control:{project:string;job:string;base:string}){
 const target=await git.target(store.project(control.project));
 if(target!==control.base&&!store.history(control.job).some(event=>event.type==='integration-started'&&event.details.candidate===target))
  throw Error('Observed target update before its recorded Runner integration; stop qualification and retain the actual effects');
 return target;
}
