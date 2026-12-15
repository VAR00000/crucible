import {existsSync} from 'node:fs';
import {join} from 'node:path';
import type {FactoryStore,Intake} from './store.ts';
import {WatchQueue} from './watch-queue.ts';

/**
 * A plan whose brief names other goals as dependencies cannot start before they land (public #58). `wait`: the goal is
 * admitted and has not ended, so the start waits for it. `never`: it ended without delivering, or is not a goal that can
 * land, so the plan returns to its owner.
 */
export interface GoalDependency {id:string;title:string;kind:'wait'|'never';reason:string}

const titleOf=(intake:Intake)=>(intake.brief?.outcome??intake.messages.find(message=>message.role==='user')?.content??intake.id)
  .split('\n')[0]!.trim().slice(0,100)||intake.id;

/** The dependencies of a settled plan that have not delivered. Empty when it has none or all of them delivered. */
export function openGoalQueue(state:string){
  return existsSync(join(state,'watcher','queue.sqlite'))?new WatchQueue(state,{busyMs:750}):undefined;
}

/** Whether the store settled every ticket of a goal as delivered; the authority before the watcher's record (public #58). */
function storeDelivered(store:FactoryStore,id:string){
  const tickets=store.tickets(id);
  return tickets.length>0&&tickets.every(({settlement})=>settlement?.outcome==='Delivered'&&!settlement.pending);
}

/**
 * A caller that checks many plans passes one watcher queue (`shared`) and closes it itself, instead of opening one per plan.
 */
export function unresolvedGoalDependencies(store:FactoryStore,state:string,intake:Intake,shared?:{queue:WatchQueue|undefined}):GoalDependency[] {
  const named=[...new Set(intake.brief?.dependencies??[])];
  if(!named.length)return [];
  const queue=shared?shared.queue:openGoalQueue(state);
  try{
    const goals=new Map(store.intakes(intake.project).map(item=>[item.id,item]));
    return named.flatMap((id):GoalDependency[]=>{
      const goal=goals.get(id);
      if(!goal||goal.id===intake.id)
        return [{id,title:id,kind:'never',reason:`"${id}" is not a goal of this project, so Crucible cannot wait for it. Name a goal ID or remove the dependency.`}];
      if(storeDelivered(store,id))return [];
      const ended=queue?.endedState(id);
      if(ended==='delivered')return [];
      const title=titleOf(goal);
      if(ended)return [{id,title,kind:'never',reason:`Goal ${id} (${title}) ended as ${ended} and never landed.`}];
      if(!goal.temporalAdmission)
        return [{id,title,kind:'never',reason:`Goal ${id} (${title}) has not started, so nothing will land.`}];
      return [{id,title,kind:'wait',reason:`Goal ${id} (${title}) has not landed.`}];
    });
  }finally{if(!shared)queue?.close();}
}

export class GoalDependencyRefused extends Error {
  readonly dependencies:GoalDependency[];
  constructor(dependencies:GoalDependency[],waiting:boolean){
    super(`This plan depends on ${dependencies.map(item=>`goal ${item.id} (${item.title})`).join(', ')}. `+
      dependencies.map(item=>item.reason).join(' ')+
      (waiting?` The request now waits on goal ${dependencies.find(item=>item.kind==='wait')!.id}: it starts by itself when that goal is delivered, and returns to you if that goal is cancelled or fails.`
        :' The plan returns to its owner to decide.'));
    this.name='GoalDependencyRefused';
    this.dependencies=dependencies;
  }
}

/** The question a plan returns with when a goal it depends on can no longer land. */
export const returnedPlanQuestion=(dependencies:GoalDependency[])=>
  `Plan settled, but it cannot start: ${dependencies.map(item=>item.reason).join(' ')} `+
  'Remove the dependency and start, or discard the plan.';
