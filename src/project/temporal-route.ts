import {randomUUID} from 'node:crypto';
import {dirname} from 'node:path';
import type {FactoryStore} from '../store.ts';
import type {Project} from './project.ts';
import {assertNotFactoryRepository} from '../platform/self-target.ts';
import {assertProjectFolder} from '../state/project-identity.ts';
import {routingHeld} from '../state/repository-ownership.ts';

const routingWaitMs=5000;

/**
 * Temporal is the only execution route. A repository without a selected route is fenced and routed at
 * its first startup; existing ownership blockers (for example another state's live work) are reported. The first requests of a
 * project can start together: the later one uses the route that the first one selects meanwhile (#1122).
 */
export function ensureTemporalRoute(store:FactoryStore,project:Project):void{
 const repo=project.repo;
 assertNotFactoryRepository(repo,undefined,false,dirname(store.filename));
 const registered=store.projects().find(item=>item.id===project.id);
 assertProjectFolder(registered,project);
 const routed=()=>!!store.temporalRouteForRepository(repo);
 if(routed())return;
 // Routing requires the repository to belong to this state. Callers with an inferred first registration pass it here.
 if(!registered)store.registerProject(project);
 const attempt='automatic-temporal-'+randomUUID(),deadline=Date.now()+routingWaitMs;
 let fenced=store.fenceDrainedRepository(repo,attempt);
 while(fenced.length&&!routed()&&fenced[0]!.startsWith(routingHeld)&&Date.now()<deadline){
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);
  fenced=store.fenceDrainedRepository(repo,attempt);
 }
 if(fenced.length&&routed())return;
 if(fenced.length)throw Error(`Cannot route ${repo} to Temporal: ${fenced.join('; ')}`);
 const blockers=store.selectTemporalRoute(repo,attempt);
 if(blockers.length){
  store.releaseRepositoryFence(repo,attempt);
  throw Error(`Cannot route ${repo} to Temporal: ${blockers.join('; ')}`);
 }
}
