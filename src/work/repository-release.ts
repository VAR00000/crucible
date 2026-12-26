import {dirname} from 'node:path';
import type {FactoryStore} from '../store.ts';
import type {Project} from '../project/project.ts';

/**
 * Frees a repository from this Factory state so another state can use it. Refuses while the binding belongs to
 * another state or this state still has unfinished work for the repository (a pending turn or a running goal).
 */
export async function releaseRepository(store:FactoryStore,project:Pick<Project,'repo'>,
  goalRunning:(intake:string)=>Promise<boolean|undefined>=temporalGoalRunning(store)):Promise<{released:boolean;reason:string}>{
  const bound=store.repositoryBoundState(project.repo);
  if(!bound)return {released:false,reason:`${project.repo} is not bound to any Crucible state.`};
  if(!store.repositoryBoundHere(project.repo))return {released:false,reason:`${project.repo} is bound to ${dirname(bound)}, not this state; release it there.`};
  const projects=new Set(store.projects().filter(item=>item.repo.toLowerCase()===project.repo.toLowerCase()).map(item=>item.id));
  for(const intake of store.intakes().filter(item=>projects.has(item.project))){
    const running=intake.pending||intake.invocation||intake.coordination?true:intake.temporalAdmission?await goalRunning(intake.id):false;
    if(running!==false)return {released:false,reason:`This state still has unfinished work for ${project.repo} (intake ${intake.id}${running===undefined?', status unavailable':''}); finish, cancel or wait for it, then release again.`};
  }
  for(const job of store.list().filter(item=>projects.has(item.project)))
    if(!['Delivered','Completed','Cancelled'].includes(job.phase))return {released:false,reason:`This state still has unfinished work for ${project.repo} (job ${job.id}, ${job.phase}).`};
  if(!store.releaseRepositoryBinding(project.repo))return {released:false,reason:`${project.repo} has an unreconciled publication or owner; resolve it before releasing.`};
  return {released:true,reason:`Released ${project.repo} from ${dirname(bound)}.`};
}

function temporalGoalRunning(store:FactoryStore){
  return async(intake:string)=>{
    const {temporalConversationStatus}=await import('./temporal-assignment-status.ts');
    const status=await temporalConversationStatus(store,intake,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233');
    if(!status||['COMPLETED','CANCELLED','FAILED','TERMINATED','TIMED_OUT','HISTORY_UNAVAILABLE'].includes(status.status))return false;
    return status.status==='UNAVAILABLE'?undefined:true;
  };
}
