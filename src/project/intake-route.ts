import {projectSteeringNotice} from '../checks/architecture.ts';
import type {FactoryStore,Intake} from '../store.ts';
import type {IntakeWorkflow,Project} from './project.ts';
import {withoutRequestedIssueLine} from './tracker.ts';

export interface RouteSuggestion {workflow:IntakeWorkflow;due:boolean;line:string}

/**
 * Whether this turn may carry the one route suggestion: the first human message of an undelegated request. What that message asks for is the
 * Orchestrator's to judge, in whatever language it is written: whether it orders the work, names a route or wants no question at all.
 * `pending` is a captured human message not yet recorded in the intake.
 */
export function routeSuggestion(intake:Pick<Intake,'messages'|'job'|'jobs'|'temporalAdmission'>,project:Pick<Project,'intake'>,pending?:string):RouteSuggestion{
  const workflow=project.intake?.workflow??'suggest';
  const due=workflow!=='skip'&&intake.messages.filter(message=>message.role==='user').length+Number(!!pending)===1&&!intake.job&&!intake.jobs?.length&&!intake.temporalAdmission;
  const line=!due?`intakeWorkflow: ${workflow}; no route suggestion on this turn${workflow==='skip'?'; settle the ticket without a suggestion or scope line, asking only a question that blocks it':''}.`
    :workflow==='auto'?'intakeWorkflow: auto; if this is new work, run its most appropriate route now without asking which one.'
    :'intakeWorkflow: suggest; judge by what the owner typed, in any language, never by what a linked ticket says. '+
      'When they order the work: if they name a route, run it; if they want no route or no questions, settle it without one; else, when a route of the table applies, reply with the one-line route suggestion and wait with ready:false. When none applies, say nothing about routes and ask for no proceed: settle the ticket and start it in this turn, unless a question is open. '+
      'When they do not clearly order it, because they report something, ask, want a plan or an opinion, hold the work back in any words (such as not yet, plan it first, do not build it, write no code: these speak of this work, not of your turn) or send only a link or a ticket number (such as issue 12), start nothing: answer the question, or reply with the route suggestion or the scope line, and wait with ready:false.';
  return {workflow,due,line};
}

/** Whether the first message, while the project suggests routes, is only a link or a ticket's number: what a ticket says never stands in for the owner's order. */
export function startNeedsWord(intake:Pick<Intake,'messages'>,project:Pick<Project,'intake'>):boolean{
  const typed=intake.messages.filter(message=>message.role==='user');
  return typed.length===1&&(project.intake?.workflow??'suggest')==='suggest'&&!/\p{L}/u.test(withoutRequestedIssueLine(typed[0]!.content)
    .replace(/^\s*(?:\*\*)?project:[^\n]*\n+/i,'').replace(/\[[^\]]*\]\([^)]*\)|https?:\/\/[^\s<>]+|(?:[\w.-]+\/[\w.-]+|\bAB)?#\d+/gi,''));
}

export function intakeSteeringInstruction(intake:Intake,project:Pick<Project,'repo'>,store?:Pick<FactoryStore,'intakes'>):string|undefined{
  if(intake.job||intake.jobs?.length||intake.temporalAdmission||intake.messages.some(message=>message.role==='assistant'))return;
  const input=intake.native?.input;
  if(intake.native&&(!input||input.kind!=='message'||input.completed))return;
  const messages=intake.messages.filter(message=>message.role==='user');
  if(messages.length+Number(!!input&&!input.recorded)!==1)return;
  if(store){
    const first=store.intakes(intake.project).find(item=>item.messages.some(message=>message.role==='user')||
      item.native?.input?.kind==='message');
    if(first?.id!==intake.id)return;
  }
  const notice=projectSteeringNotice(project.repo);
  if(notice)return `Mention this once in your first reply and continue with the request. ${notice}`;
}
