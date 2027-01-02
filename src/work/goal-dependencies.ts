import {existsSync} from 'node:fs';
import {join} from 'node:path';
import type {FactoryStore,Intake} from '../store.ts';
import {WatchQueue} from '../superagent/watch-queue.ts';
import {requestTitle} from './ticket-status.ts';
import {boundTicketIdentity,type TicketBinding} from '../contracts/ticket-binding.ts';

/**
 * A plan whose brief names other goals as dependencies cannot start before they land (public #58). `wait`: the goal is
 * admitted and has not ended, so the start waits for it. `never`: it ended without delivering, or is not a goal that can
 * land, so the plan returns to its owner. A goal that ended and was replaced by a later request for the same tickets counts as that one.
 */
export interface GoalDependency {id:string;title:string;kind:'wait'|'never';reason:string;/** A later request for the same ticket can take its place. */replaceable?:true}

const titleOf=(intake:Intake)=>(intake.brief?.outcome??(requestTitle(intake.messages.find(message=>message.role==='user')?.content)||intake.id))
  .split('\n')[0]!.trim().slice(0,100)||intake.id;

/**
 * The goals between `from` and `target` when `from` waits on `target` through other goals that have not started (their wait
 * or their brief dependencies), so none of them can land first. Undefined when the chain never comes back.
 */
function waitLoop(goals:Map<string,Intake>,from:Intake,target:string):string[]|undefined{
  const seen=new Set([from.id]);
  const walk=(goal:Intake,path:string[]):string[]|undefined=>{
    if(goal.temporalAdmission)return;
    for(const next of new Set([...goal.startWait?[goal.startWait.goal]:[],...goal.brief?.dependencies??[]])){
      if(next===target)return [...path,target];
      const other=goals.get(next);
      if(!other||seen.has(next))continue;
      seen.add(next);
      const found=walk(other,[...path,next]);
      if(found)return found;
    }
  };
  return walk(from,[from.id]);
}

/** The dependencies of a settled plan that have not delivered. Empty when it has none or all of them delivered. */
export function openGoalQueue(state:string){
  return existsSync(join(state,'watcher','queue.sqlite'))?new WatchQueue(state,{busyMs:750}):undefined;
}

/** Whether the store settled every ticket of a goal as delivered; the authority before the watcher's record (public #58). */
function storeDelivered(store:Pick<FactoryStore,'tickets'>,id:string){
  const tickets=store.tickets(id);
  return tickets.length>0&&tickets.every(({settlement})=>settlement?.outcome==='Delivered'&&!settlement.pending);
}

/** The later requests that work on a ticket of an ended goal, newest first: its Run again, or any other request for the same item. */
function laterWork(store:Pick<FactoryStore,'tickets'>,later:Intake[],from:string,ticket:TicketBinding):{goal:Intake;landed:boolean}[]{
  const identity=ticket.ticket&&boundTicketIdentity(ticket.ticket);
  return later.toReversed().flatMap(goal=>{
    const tickets=store.tickets(goal.id),same=tickets.find(item=>identity&&item.ticket&&boundTicketIdentity(item.ticket)===identity);
    const {requestedIssue:asked,retryFrom}=goal;
    return same||retryFrom?.intake===from&&retryFrom.outcome===ticket.outcome||
      identity&&asked?.id&&asked.tracker&&!tickets.length&&boundTicketIdentity({tracker:asked.tracker,id:asked.id,url:asked.url})===identity
      ?[{goal,landed:same?.settlement?.outcome==='Delivered'&&!same.settlement.pending}]:[];
  });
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
    /** What stands between this goal and its work on the target; nothing when it landed. */
    const known=new Map<string,GoalDependency[]>();
    const open=(goal:Intake):GoalDependency[]=>{
      const found=known.get(goal.id)??look(goal);
      known.set(goal.id,found);
      return found;
    };
    const look=(goal:Intake):GoalDependency[]=>{
      const {id}=goal;
      if(storeDelivered(store,id))return [];
      const ended=queue?.endedState(id);
      if(ended==='delivered')return [];
      const title=titleOf(goal),never=(reason:string):GoalDependency[]=>replaced(goal)??[{id,title,kind:'never',reason:`Goal ${id} (${title}) ${reason}`,
        ...(store.tickets(id).some(item=>item.ticket)?{replaceable:true as const}:{})}];
      if(ended)return never(`ended as ${ended} and never landed.`);
      if(!goal.temporalAdmission){
        // A goal still planning, or waiting for its own start, lands once its owner starts it; one nobody can start never lands.
        if(goal.dashboardDismissedAt||goal.deliveryStartFailure||goal.brief?.dependencies?.includes(intake.id))
          return never('has not started and cannot, so nothing will land.');
        const loop=waitLoop(goals,goal,intake.id);
        if(loop)return never(`has not started and depends on itself through ${loop.join(' -> ')}, so nothing will land.`);
        return [{id,title,kind:'wait',reason:`Goal ${id} (${title}) has not started yet.`}];
      }
      if(goal.temporalAdmission.cancelStartRequested&&!goal.temporalAdmission.runId)return never('was cancelled before it started.');
      return [{id,title,kind:'wait',reason:`Goal ${id} (${title}) has not landed.`}];
    };
    /** The open work of the later requests that took over every ticket which this goal did not deliver (#1467). Undefined when one has no such request. Only later requests count, so this ends. */
    const replaced=(goal:Intake):GoalDependency[]|undefined=>{
      const left=store.tickets(goal.id).filter(({settlement})=>settlement?.outcome!=='Delivered'||settlement.pending);
      if(!left.length)return;
      const all=[...goals.values()],later=all.slice(all.indexOf(goal)+1).filter(item=>item.id!==intake.id);
      const unresolved:GoalDependency[]=[];
      for(const ticket of left){
        const found=laterWork(store,later,goal.id,ticket);
        if(found.some(item=>item.landed))continue;
        // One that runs goes before a draft that nobody may start, and one that can no longer land counts only when no other is left.
        const choices=found.map(item=>({started:!!item.goal.temporalAdmission,open:open(item.goal)}));
        if(choices.some(item=>!item.open.length))continue;
        const waits=choices.filter(item=>item.open.every(entry=>entry.kind==='wait'));
        const chosen=waits.find(item=>item.started)??waits[0]??choices[0];
        if(!chosen)return;
        unresolved.push(...chosen.open);
      }
      return [...new Map(unresolved.map(item=>[item.id,item])).values()];
    };
    return named.flatMap((id):GoalDependency[]=>{
      const goal=goals.get(id);
      if(!goal||goal.id===intake.id)
        return [{id,title:id,kind:'never',reason:`"${id}" is not a goal of this project, so Crucible cannot wait for it. Name a goal ID or remove the dependency.`}];
      return open(goal);
    });
  }finally{if(!shared)queue?.close();}
}

/** A start that was refused and gave the settled plan back to its owner, who decides. Nothing retries it. */
export class PlanReturned extends Error {}

export class GoalDependencyRefused extends PlanReturned {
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

/** The plan names a ticket that another open request works on, so it stays with its owner until that request has ended (portal fault 142). */
export class TicketHeld extends PlanReturned {
  readonly holder:Intake;
  constructor(holder:Intake,ticket:string){
    super(`Plan settled, but it has not started: ${ticket} belongs to the request "${titleOf(holder)}", which is still open. Two requests never work on one ticket. `+
      `If this plan is other work, such as a repair that ${ticket} waits for, reply "Plan it as a ticket of its own". If it is the same work, go on with that request and discard this plan. `+
      `Or end that one first (crucible cancel --intake ${holder.id}) and then start this plan.`);
    this.name='TicketHeld';
    this.holder=holder;
  }
}

/** What a start returns while its plan waits on a goal: a success, since the plan starts by itself once that goal is delivered. */
export interface WaitingReceipt {engine:'temporal';status:'waiting';goal:string;title:string;message:string}
export const waitingReceipt=(dependency:GoalDependency):WaitingReceipt=>({engine:'temporal',status:'waiting',goal:dependency.id,title:dependency.title,
  message:`Starts by itself when goal ${dependency.id} (${dependency.title}) is delivered, and returns to the owner if that goal is cancelled or fails.`});
export const isWaitingReceipt=(value:unknown):value is WaitingReceipt=>!!value&&typeof value==='object'&&(value as {status?:unknown}).status==='waiting'&&
  typeof (value as {goal?:unknown}).goal==='string';

/** The question a plan returns with when a goal it depends on can no longer land. */
export const returnedPlanQuestion=(dependencies:GoalDependency[])=>
  `Plan settled, but it cannot start: ${dependencies.map(item=>item.reason).join(' ')} `+
  (dependencies.some(item=>item.replaceable)?'Run that work again, or send a new request for the same ticket, and then start this plan: it waits for the new one by itself. Or name another goal to wait for, remove the dependency and start, or discard the plan.'
    :'Name another goal to wait for, remove the dependency and start, or discard the plan.');

/** One goal of the project as the planning turn sees it, so "once X is delivered" names that goal's ID itself (live run). */
export interface ProjectGoal {id:string;title:string;status:'planning'|'waiting'|'running'|'delivered'|'ended'}

const finishedGoalLimit=8;

/**
 * The project's other goals for a planning turn: every open one, because the request may wait for any of them (#1050), then the
 * most recent finished ones, at most `finishedGoalLimit`. The request's own conversation (its continuations) is not another goal. Data only; never fails the turn.
 */
export function projectGoalsContext(store:Pick<FactoryStore,'intakes'|'tickets'>,state:string,intake:Intake):ProjectGoal[]|undefined{
  let queue:WatchQueue|undefined;
  try{
    queue=openGoalQueue(state);
    const all=store.intakes(intake.project),byId=new Map(all.map(item=>[item.id,item]));
    const rootOf=(item:Intake)=>{
      for(const seen=new Set([item.id]);item.continuationOf&&byId.has(item.continuationOf)&&!seen.has(item.continuationOf);seen.add(item.id))item=byId.get(item.continuationOf)!;
      return item.id;
    };
    const own=rootOf(intake);
    const goals=all.filter(item=>rootOf(item)!==own&&!item.dashboardDismissedAt&&(item.brief||item.messages.some(message=>message.role==='user')))
      .map((item,index):ProjectGoal&{open:boolean;index:number}=>{
        const ended=storeDelivered(store,item.id)?'delivered':queue?.endedState(item.id);
        const cancelled=!!item.temporalAdmission?.cancelStartRequested&&!item.temporalAdmission.runId;
        const status=ended==='delivered'?'delivered':ended||cancelled?'ended':item.deliveryStartFailure?'ended':item.startWait?'waiting':item.temporalAdmission?'running':'planning';
        return {id:item.id,title:titleOf(item),status,open:status!=='delivered'&&status!=='ended',index};
      });
    return [...goals.filter(goal=>goal.open),...goals.filter(goal=>!goal.open).reverse().slice(0,finishedGoalLimit)].map(({id,title,status})=>({id,title,status}));
  }catch{return;}
  finally{queue?.close();}
}
