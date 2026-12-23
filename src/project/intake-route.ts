import {projectSteeringNotice} from '../checks/architecture.ts';
import type {FactoryStore,Intake} from '../store.ts';
import type {IntakeWorkflow,Project} from './project.ts';

/** Route names a human can answer with; naming one opts out of the suggestion. */
export const intakeRoutes=['grill-with-docs','grilling','to-spec','to-tickets','architecture','research','prototype','diagnosing-bugs',
  'codebase-design','improve-codebase-architecture','writing-for-agents','wayfinder'];
const optOut=/\b(?:skip|just do it|no route)\b/i;
// Match explicit instructions at clause boundaries. Keep the forms in docs/REFERENCE.md in sync.
const skipConfirmation=/(?:^|[.!?,;\n])\s*(?:then\s+)?(?:please\s+)?(?:(?:start(?: the work)?|proceed|go ahead) without (?:(?:any )?(?:further |more |additional )?questions|(?:asking for )?confirmation)|no need to (?:confirm|ask for confirmation)|no confirmation (?:is )?(?:needed|required|necessary))(?=\s*(?:[.!;\n]|$))/i;

export interface RouteSuggestion {workflow:IntakeWorkflow;due:boolean;line:string}

/**
 * Whether this turn may carry the one route suggestion: the first human message of an undelegated request that neither
 * opts out nor names a route. `pending` is a captured human message not yet recorded in the intake.
 */
export function routeSuggestion(intake:Pick<Intake,'messages'|'job'|'jobs'|'temporalAdmission'>,project:Pick<Project,'intake'|'environments'>,pending?:string):RouteSuggestion{
  const human=[...intake.messages.filter(message=>message.role==='user').map(message=>message.content),...(pending?[pending]:[])];
  const undelegated=!intake.job&&!intake.jobs?.length&&!intake.temporalAdmission;
  const workflow=undelegated&&skipConfirmation.test(human.at(-1)??'')?'skip':project.intake?.workflow??'suggest';
  const request=human[0]??'';
  // The investigation route exists only for a project with environment profiles (#615).
  const named=[...intakeRoutes,...(project.environments?.length?['investigation']:[])].some(route=>new RegExp(`(?<![\\w-])${route}(?![\\w-])`,'i').test(request));
  const due=workflow!=='skip'&&human.length===1&&undelegated&&!optOut.test(request)&&!named;
  const line=!due?`intakeWorkflow: ${workflow}; no route suggestion on this turn${workflow==='skip'?'; settle the ticket without a suggestion or scope line, asking only a question that blocks it':''}.`
    :workflow==='auto'?'intakeWorkflow: auto; if this is new work, run its most appropriate route now without asking which one.'
    :'intakeWorkflow: suggest; if this is new work beyond a question or a trivial stated fix, reply with the one-line route suggestion and wait with ready:false.';
  return {workflow,due,line};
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
