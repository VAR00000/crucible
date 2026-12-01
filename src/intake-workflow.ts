import type {IntakeWorkflow,Project} from './project.ts';
import type {Intake} from './store.ts';

/** Route names a human can answer with; naming one opts out of the suggestion. */
export const intakeRoutes=['grill-with-docs','grilling','to-spec','to-tickets','architecture','research','prototype','diagnosing-bugs',
  'codebase-design','improve-codebase-architecture','writing-for-agents'];
const optOut=/\b(?:skip|just do it|no route)\b/i;

export interface RouteSuggestion {workflow:IntakeWorkflow;due:boolean;line:string}

/**
 * Whether this turn may carry the one route suggestion: the first human message of an undelegated request that neither
 * opts out nor names a route. `pending` is a captured human message not yet recorded in the intake.
 */
export function routeSuggestion(intake:Pick<Intake,'messages'|'job'|'jobs'|'temporalAdmission'>,project:Pick<Project,'intake'>,pending?:string):RouteSuggestion{
  const workflow=project.intake?.workflow??'suggest';
  const human=[...intake.messages.filter(message=>message.role==='user').map(message=>message.content),...(pending?[pending]:[])];
  const request=human[0]??'';
  const named=intakeRoutes.some(route=>new RegExp(`(?<![\\w-])${route}(?![\\w-])`,'i').test(request));
  const due=workflow!=='skip'&&human.length===1&&!intake.job&&!intake.jobs?.length&&!intake.temporalAdmission&&!optOut.test(request)&&!named;
  const line=!due?`intakeWorkflow: ${workflow}; no route suggestion on this turn${workflow==='skip'?'; the project skips routes, so settle the ticket without a suggestion or scope line':''}.`
    :workflow==='auto'?'intakeWorkflow: auto; if this is new work, run its most appropriate route now without asking which one.'
    :'intakeWorkflow: suggest; if this is new work beyond a question or a trivial stated fix, reply with the one-line route suggestion and wait with ready:false.';
  return {workflow,due,line};
}

/** The project a planning turn runs for: the project file given to intake, else the registered project. */
export function intakeProject(store:{project(id:string):Project},intake:Pick<Intake,'project'|'temporalProject'>):Project{
  return intake.temporalProject??store.project(intake.project);
}

/** Planning replies already in storage carry questions in their human-facing message. */
export function openIntakeQuestion(intake:Pick<Intake,'temporalAdmission'|'messages'|'dashboardDismissedAt'>):string|undefined{
  if(!intake.temporalAdmission?.runId||intake.dashboardDismissedAt)return;
  for(let index=intake.messages.length-1;index>=0;index--){
    const reply=intake.messages[index]!;
    if(reply.role==='user')return;
    if(/\?(?:[\s*`"')\]]|$)/.test(reply.content)||
      /^\s*(?:#+\s+|\*\*)?(?:open questions|questions for you|what i need from you)\b/im.test(reply.content))return reply.content;
  }
}
