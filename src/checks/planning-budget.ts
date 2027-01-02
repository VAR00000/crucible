import {existsSync} from 'node:fs';
import {dirname} from 'node:path';
import {globalConfigFile} from '../platform/state-home.ts';
import {repositoryKey} from '../platform/repository-folder.ts';
import {projectFileCandidates} from '../contracts/project-files.ts';
import type {Project} from '../contracts/project-types.ts';
import type {FactoryStore,Intake} from '../store.ts';
import {hasCostLimits,normalizedCostState,plannedSpend,readCostLedger,readCostPolicy,type CostLedger,type CostScope} from './cost-budget.ts';

export const globalFile=()=>globalConfigFile(process.env.LOCALAPPDATA??'.');
export const policyFor=(projectFile?:string)=>readCostPolicy(projectFile,globalFile());
export const costProjectFile=(project:Project,intake?:Intake)=>intake?.projectConfigFile??project.configFile??projectFileCandidates(project.repo).find(existsSync);

export function invocationScope(store:Pick<FactoryStore,'project'|'filename'>,intake:Intake,role:CostScope['role'],ticket?:string,repair?:number):CostScope{
 const project=intake.temporalProject??store.project(intake.project);
 // Every worktree of a repository spends from one daily limit.
 const repository=repositoryKey(project.repo);
 return {state:normalizedCostState(dirname(store.filename)),project:project.id,repository,goal:intake.id,role,ticket,repair};
}

export const plainAmount=(unit:'tokens'|'usd',value:number)=>unit==='usd'?'USD '+Number(value.toFixed(2)):Math.round(value).toLocaleString('en-US')+' tokens';
const units=['tokens','usd'] as const;
const amounts=(limit:{tokens?:number;usd?:number})=>
 units.filter(unit=>limit[unit]!==undefined).map(unit=>plainAmount(unit,limit[unit]!)).join(' and ');

/** What the owner can answer to a budget stop, with the number in it, so that one message is enough (portal faults 306, 308 and 403). */
export interface BudgetRaise {say:string;why:string;/** What sets it. */command:string}
export function budgetRaise({goal,day,took,room,waiting=1}:ReturnType<CostLedger['suggestRaise']>,project:string):BudgetRaise|undefined{
 const say=[goal&&`the limit of each request to ${amounts(goal)}`,day&&`the daily limit to ${amounts(day)}`].filter(Boolean).join(' and ');
 const option=(name:string,limit?:{tokens?:number;usd?:number})=>limit?` --${name} ${limit.usd===undefined?limit.tokens:'usd:'+limit.usd}`:'';
 return say?{say:`raise ${say}, then go on`,command:`crucible setup budget${option('goal',goal)}${option('day',day)} --project "${project}"`,why:`This leaves at least ${amounts(room!)} more than is used now${waiting>1?` for each of the ${waiting} requests that wait`:''}. `+
  (took?`Requests like this took about ${amounts(took)} each in this project.`:'Nothing was built here in the last 30 days that shows what a request takes, so this is a guess with room to spare.')}:undefined;
}

/** The cost policy that applies to a goal: its project file over the global config. */
export function goalCostPolicy(store:Pick<FactoryStore,'project'>,intake:Intake){
 return policyFor(costProjectFile(intake.temporalProject??store.project(intake.project),intake));
}

/**
 * One line for the Orchestrator's planning turn when a cost budget applies: the limits, the spend so far and what to do when a
 * plan probably needs more (#619). Without a limit there is no line. A `queued` turn is written before its budget is checked and starts only
 * once there is room, so a limit that is used up now has been raised, or a new day has begun, by the time it is read (#1121).
 */
export function planningBudgetLine(store:Pick<FactoryStore,'project'|'filename'>,intake:Intake,at=new Date().toISOString(),queued=false):string|undefined{
 // The line informs planning; an unreadable budget file or a busy ledger never fails the planning turn.
 let policy:ReturnType<typeof policyFor>;
 try{policy=goalCostPolicy(store,intake);}catch{return;}
 if(!hasCostLimits(policy))return;
 const scope=invocationScope(store,intake,'orchestrator'),state=dirname(store.filename);
 let spent:ReturnType<typeof plannedSpend>|undefined;
 try{
  spent=readCostLedger(state,ledger=>plannedSpend(ledger,scope.state,intake.id,scope.repository,policy.prices,at))??
   plannedSpend(undefined,scope.state,intake.id,scope.repository,policy.prices,at);
 }catch{spent=undefined;}
 const used=(limit:{tokens?:number;usd?:number},total:NonNullable<typeof spent>['goal']|undefined)=>{
  if(!total)return 'an unavailable amount';
  return units.filter(unit=>limit[unit]!==undefined).map(unit=>{
   const status=unit==='usd'?total.costStatus:total.usageStatus;
   if(status==='unknown')return unit==='usd'?'unknown dollars':'unknown tokens';
   return (status==='partly unknown'?'at least ':'')+plainAmount(unit,total[unit]);
  }).join(' and ');
 };
 const full=(limit:{tokens?:number;usd?:number}|undefined,total:NonNullable<typeof spent>['goal']|undefined)=>
  !!limit&&!!total&&units.some(unit=>limit[unit]!==undefined&&total[unit]>=limit[unit]!);
 const lines=[
  ...(policy.goal?[`this goal may spend ${amounts(policy.goal)}; it has used ${used(policy.goal,spent?.goal)} so far.`]:[]),
  ...(policy.projectDay?[`This project may spend ${amounts(policy.projectDay)} per UTC day; ${used(policy.projectDay,spent?.projectDay)} used today.`]:[]),
  ...(policy.machineDay?[`This machine may spend ${amounts(policy.machineDay)} per UTC day; ${used(policy.machineDay,spent?.machineDay)} used today.`]:[]),
  ...(queued&&(full(policy.goal,spent?.goal)||full(policy.projectDay,spent?.projectDay)||full(policy.machineDay,spent?.machineDay))?
   ['These amounts are from when the request came in. A limit that reads as used up has made room since, or this turn would not run: do not report it as used up.']:[]),
  ...(policy.goal?.usd!==undefined||policy.projectDay?.usd!==undefined||policy.machineDay?.usd!==undefined?['Dollar amounts are estimated from tokens.']:[]),
 ];
 return 'Cost budget: '+lines.join(' ')+' Plan within what is left. When the plan probably needs more, say so in your reply with a rough '+
  'estimate and offer a smaller first ticket or a higher limit; at the limit Crucible holds the goal for the owner.';
}
