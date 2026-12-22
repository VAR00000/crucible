import {randomUUID} from 'node:crypto';
import {dirname} from 'node:path';
import type {FactoryStore} from '../store.ts';
import type {Project} from './project.ts';
import {assertNotFactoryRepository} from '../platform/self-target.ts';

/**
 * Temporal is the only execution route. A repository without a selected route is fenced and routed at
 * its first startup; existing ownership blockers (for example another state's live work) are reported.
 */
export function ensureTemporalRoute(store:FactoryStore,project:Project):void{
 const repo=project.repo;
 assertNotFactoryRepository(repo,undefined,false,dirname(store.filename));
 if(store.temporalRouteForRepository(repo))return;
 // Routing requires the repository to belong to this state. Callers with an inferred first registration pass it here.
 if(!store.projects().some(item=>item.id===project.id))store.registerProject(project);
 const attempt='automatic-temporal-'+randomUUID();
 const fenced=store.fenceDrainedRepository(repo,attempt);
 if(fenced.length)throw Error(`Cannot route ${repo} to Temporal: ${fenced.join('; ')}`);
 const blockers=store.selectTemporalRoute(repo,attempt);
 if(blockers.length){
  store.releaseRepositoryFence(repo,attempt);
  throw Error(`Cannot route ${repo} to Temporal: ${blockers.join('; ')}`);
 }
}
