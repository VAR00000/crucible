
import {captureDependants,goalProject} from './dependent-tickets.ts';
import {stateLocation} from '../platform/path-identity.ts';
import type {Project} from '../project/project.ts';
import {isKeptRequest,unansweredPlannerChat,type FactoryStore,type Intake} from '../store.ts';
import type {TemporalReportSnapshot} from './temporal-workflow-reports.ts';
import {retainedTicketReports} from './ticket-verdict.ts';
import {deliveryCancelledBeforeStart,deliveryState} from '../project/delivery-start.ts';
import {openIntakeQuestion} from '../state/intake-question.ts';
export {openIntakeQuestion} from '../state/intake-question.ts';

export {intakeSteeringInstruction,routeSuggestion,startNeedsWord,type RouteSuggestion} from '../project/intake-route.ts';

/** The project a planning turn runs for: the project file given to intake, else the registered project. */
export function intakeProject(store:{project(id:string):Project},intake:Pick<Intake,'project'|'temporalProject'>):Project{
  return intake.temporalProject??store.project(intake.project);
}

/**
 * A "start" given to a question that asked for the go of a plan whose delivery already started (a reply that said start while
 * still marking the owner pending, live run 3). Nothing is left to start, so the answer only closes that question; it must
 * not open another planning turn for a goal that is running.
 */
export function goAfterStart(intake:Pick<Intake,'temporalAdmission'|'messages'|'dashboardDismissedAt'|'ready'|'start'>,message:string|undefined):boolean{
  return !!openIntakeQuestion(intake)&&!!intake.ready&&!!intake.start&&/^\s*start( it| delivery)?[\s.!]*$/i.test(message??'');
}

/** The messages with the last question marked answered. */
export function answeredQuestion(messages:Intake['messages']):Intake['messages']{
  return messages.map((message,index)=>index===messages.length-1&&message.role==='assistant'?{...message,ownerPending:false}:message);
}

/** Skill routes whose rounds put decisions to the owner (public #77): the grilling family, the questionnaire's send and wayfinder's blockers. */
export const ownerRoutes=['grill-with-docs','grilling','to-questionnaire','wayfinder'];

/** A planning round of a human-facing skill route: its questions are the owner's to answer, in full (public #77). */
export interface OwnerRound{route:string;audience:'owner';questions:number[]}
export type OwnerDecision={question:number;decision:string};

// `Route: grilling.`, `**Route:** to-questionnaire.`, ``Route: `wayfinder`.``, `## Route: _grilling_`: the round's own announcement.
const announcedRoute=/^[\s>#*_-]*route[*_]*\s*:[\s*_`]*([a-z][a-z0-9-]*)/im;
// The grilling skill's round format: `❓ **Q1**`, `❓ **Q3 - Title**`.
const grillingQuestion=/^[\s>]*❓\s*\*\*Q(\d+)\b/gm;
const questionMarker=/^[\s>]*(?:❓\s*)?\*\*Q(\d+)\b/gm;
// `1. Which format?`, `**1.** Which format?`: a numbered line that asks something.
const numberedQuestion=/^[\s>]*(?:\*\*)?(\d+)[.)](?:\*\*)?\s[^\n]*\?/gm;

/** Whether a request still waits for a reply, a start or its own turn. One the owner cancelled, closed or settled without work does not. */
export function waitsUnstarted(intake:Intake){
  const last=intake.messages.at(-1);
  return !intake.dashboardDismissedAt&&!intake.job&&!intake.jobs?.length&&intake.deliveryStartFailure!==deliveryCancelledBeforeStart&&
    (intake.pending||intake.ready||!!intake.start||!!intake.caseHold||!!intake.lastError||last?.role==='assistant'&&last.ownerPending!==false);
}

type AskedIntake=Pick<Intake,'messages'>&Partial<Pick<Intake,'ready'|'lastError'|'pending'>>;

/** The last planning turn failed and left no question that is asked again by itself: a decision on its event plans the request again (#1197). */
export const planningFailed=(intake:Pick<Intake,'caseHold'|'ready'|'lastError'|'planningReadbackFailureRevision'|'revision'>):boolean=>
  !intake.caseHold&&!intake.ready&&!!intake.lastError&&intake.planningReadbackFailureRevision===intake.revision;

/** Where the message is that may still ask something: the last one, or the question before answers whose planning turn failed (#1196). */
export function askedMessageIndex(intake:AskedIntake):number{
  return !intake.ready&&intake.lastError&&!intake.pending?intake.messages.findLastIndex(message=>message.role==='assistant'):intake.messages.length-1;
}

/**
 * The owner round the open planning question asks, or undefined. Only the last Orchestrator message decides it: it announces one of the
 * owner routes (`Route: <route>.`), or it asks in the grilling skill's own format (❓ **Q1**). The request, a route suggestion and its reply,
 * and the routes of earlier rounds never make a round the owner's, so a later round on another route, or with neither marker, is not one.
 */
export function ownerRound(intake:AskedIntake&Pick<Intake,'ready'>&Partial<Pick<Intake,'temporalAdmission'>>):OwnerRound|undefined{
  const last=intake.messages[askedMessageIndex(intake)];
  // A settled plan asks for its go, not a round; a running goal's open question can still be one, by the same rule.
  if(intake.ready&&!intake.temporalAdmission?.runId||last?.role!=='assistant'||last.ownerPending===false)return;
  const announced=announcedRoute.exec(last.content)?.[1]?.toLowerCase();
  const grilling=[...last.content.matchAll(grillingQuestion)].length>0;
  const route=announced??(grilling?'grilling':undefined);
  if(!route||!ownerRoutes.includes(route))return;
  // Q markers number the round; otherwise count the numbered lines that ask, not facts or options.
  const marked=[...last.content.matchAll(questionMarker)].map(match=>Number(match[1]));
  const numbers=marked.length?marked:[...last.content.matchAll(numberedQuestion)].map(match=>Number(match[1]));
  const questions=[...new Set(numbers.filter(number=>number>0))].sort((a,b)=>a-b);
  return {route,audience:'owner',questions:questions.length?questions:[1]};
}

/** "questions 1-7", "questions 1, 3", "question 1". */
export function ownerRoundQuestions(questions:number[]):string{
  const consecutive=questions.every((number,index)=>index===0||number===questions[index-1]!+1);
  return questions.length===1?`question ${questions[0]}`:`questions ${consecutive?`${questions[0]}-${questions.at(-1)}`:questions.join(', ')}`;
}

/** How a superagent answers an owner round: the round goes to the owner in full, and their decisions come back in one answer. */
export function ownerRoundShape(round:OwnerRound):string{
  return `This planning hold is a ${round.route} round for the owner: it takes the owner's own decision for each question, never yours, even under owner authority. `+
    'Put every question to the owner in full in the chat, with its context, options and recommendation, in the round\'s own format; never condense or summarise them. '+
    `Explain or add facts if asked, then send all their decisions in one answer: {"ownerDecisions":[{"question":1,"decision":"<the owner's own words>"}],"reason":"<evidence>"}, `+
    `one entry for each of ${ownerRoundQuestions(round.questions)}.`;
}

/** Why a superagent's answer does not carry the owner's decision for each question of the round, or undefined when it does. */
export function ownerRoundRefusal(round:OwnerRound,decisions:OwnerDecision[]|undefined):string|undefined{
  if(!decisions)return ownerRoundShape(round);
  const seen=new Set<number>();
  for(const {question,decision} of decisions){
    if(!round.questions.includes(question))return `The round has no question ${question}: answer ${ownerRoundQuestions(round.questions)}, one entry each.`;
    if(seen.has(question))return `Question ${question} has two entries: give the owner's decision for each question once.`;
    if(!decision.trim())return `The owner's decision for question ${question} is empty: ask the owner, then answer with their words.`;
    seen.add(question);
  }
  const missing=round.questions.filter(question=>!seen.has(question));
  if(missing.length)return `Add the owner's own decision for ${ownerRoundQuestions(missing)}: put ${missing.length===1?'it':'them'} to the owner in full and answer once they decide.`;
}

/** The reply the Orchestrator receives for an owner round: the owner's decisions, question by question. */
export function ownerDecisionsReply(decisions:OwnerDecision[],relayedBy?:string):string{
  return `The owner's own decisions for this round${relayedBy?`, relayed by superagent ${relayedBy}`:''}:\n\n`+
    [...decisions].sort((a,b)=>a.question-b.question).map(item=>`Q${item.question}: ${item.decision.trim()}`).join('\n\n');
}

/** After this many identical answers, each followed by a planning question that leaves the plan unsettled, the question needs the owner (live run). */
export const repeatedAnswerLimit=3;

/**
 * How many of the latest rounds repeat the same answer while the plan stays unsettled and each reply asks the owner again.
 * The question's wording does not count: the live Orchestrator rewords it every round. Every round is a full Orchestrator
 * turn, so a superagent that keeps giving the same answer stops and escalates instead of repeating it.
 * An answer whose turn failed is no such round: nobody read it (#1199). `failedPlanningAnswers` counts those.
 */
export function repeatedPlanningRounds(intake:Pick<Intake,'messages'|'ready'>):number{
  const asked=intake.messages.findLastIndex(message=>message.role==='assistant'),question=intake.messages[asked];
  const answer=intake.messages.at(-1)?.role==='user'?intake.messages.at(-1):intake.messages[asked-1];
  if(intake.ready||question?.ownerPending===false||answer?.role!=='user'||
    !intake.messages.slice(asked+1).every(given=>sameAnswer(given.content,answer.content)))return 0;
  let rounds=0;
  for(let index=asked;index>=1;){
    const asked=intake.messages[index]!,given=intake.messages[index-1]!;
    if(asked.role!=='assistant'||given.role!=='user'||asked.ownerPending===false||!sameAnswer(given.content,answer.content))break;
    rounds++;
    // The answers before this one had a failed turn, so the question they were given to is further back.
    for(index--;intake.messages[index]?.role==='user';)index--;
  }
  return rounds;
}

const sameAnswer=(left:string,right:string)=>left.replace(/\s+/g,' ').trim().toLowerCase()===right.replace(/\s+/g,' ').trim().toLowerCase();

/**
 * How many of the latest planning turns failed on the same answer (#1196, #1197). At the limit a superagent stops sending that answer by
 * itself. Other words, such as the owner's, still plan the request again, and the owner's decisions for a round are never limited:
 * the turn may have failed only because the provider was away (#1199).
 */
export function failedPlanningAnswers(intake:Pick<Intake,'messages'|'ready'|'pending'|'lastError'>,answer=intake.messages.at(-1)?.content):number{
  if(intake.ready||intake.pending||!intake.lastError||answer===undefined)return 0;
  const failed=intake.messages.slice(intake.messages.findLastIndex(message=>message.role==='assistant')+1);
  return failed.length-1-failed.findLastIndex(given=>!sameAnswer(given.content,answer));
}

/**
 * A settled plan whose delivery start was asked for but never issued, or ended with no workflow behind it. The same plan
 * starts again with `crucible delegate`, `crucible run --intake` or a start answer to its planning event (public #64).
 */
export function unissuedStart(intake:Pick<Intake,'temporalAdmission'|'ready'|'pending'|'brief'|'dashboardDismissedAt'|'start'|'deliveryStartFailure'|'native'|'job'|'jobs'|'invocation'>):boolean{
  return !intake.temporalAdmission?.runId&&!!intake.ready&&!intake.pending&&!!intake.brief&&!intake.dashboardDismissedAt&&
    !intake.native&&!intake.job&&!intake.jobs?.length&&!intake.invocation&&(!!intake.start||!!intake.deliveryStartFailure&&intake.deliveryStartFailure!==deliveryCancelledBeforeStart);
}

/** Recognize the ticket named by the dashboard's Run again request. */
export function runAgainTicket(message:string):string|undefined{
  return /^Deliver the existing ticket (\S+) again \(ticket ref \1\)\.(?: Its previous run stopped: [\s\S]*)?$/.exec(message)?.[1];
}

export function retryOrigin(store:FactoryStore,value:string,project:Project,message:string,observed?:TemporalReportSnapshot):NonNullable<Intake['retryFrom']>{
  const [id,outcome]=/^([^/]+)\/(.+)$/.exec(value)?.slice(1)??[];
  if(!id||!outcome)throw Error('Run again needs the original goal and ticket.');
  // The retained manifest first: a chat goal without a captured project keeps the target it ran on.
  const original=store.intake(id),selected=goalProject(store,original);
  const bindings=store.tickets(id),binding=bindings.find(ticket=>ticket.outcome===outcome);
  if(original.temporalAdmission?.runId&&selected.id===project.id&&(selected.repo!==project.repo||selected.target!==project.target))
    throw Error(`The project moved to ${project.target} since this goal ran on ${selected.target}. Run again keeps a goal's target, so start a new request instead.`);
  if(!original.temporalAdmission?.runId||selected.id!==project.id||selected.repo!==project.repo||selected.target!==project.target||
    !binding?.ticket||binding.ticket.url!==runAgainTicket(message)||binding.settlement?.outcome==='Delivered')
    throw Error('Run again needs a stopped ticket from the same project and target.');
  const state=stateLocation(store.filename),runId=original.temporalAdmission.runId;
  const report=observed?.runId===runId?observed:retainedTicketReports(state)[runId]?.value;
  const child=report?.runId===runId?report.progress?.find(item=>item.key===outcome):undefined;
  const hold=child?.needs?.id?`${child.runId}/${child.needs.id}`:binding.answerableNotice;
  return {intake:id,outcome,ticket:binding.ticket.url,...(binding.title?{title:binding.title}:{}),hold,continuation:captureDependants(state,original,selected,binding,bindings,report)};
}

/** A planning turn kept during a pause that nothing has issued yet. */
const keptTurn=(intake:Intake)=>intake.pending&&isKeptRequest(intake);

/** Both the dashboard and CLI retire the same intake at its observed revision. */
export async function retireIntake(store:FactoryStore,intake:Intake,kind:'discard'|'dismiss',by?:string):Promise<{ok:boolean;message:string}>{
  intake=await recoverIntakeDeliveryStart(store,intake);
  if(kind==='discard'){
    const state=deliveryState(intake);
    if(!(state.kind==='ended'&&state.failure)&&intake.messages.at(-1)?.role!=='assistant'&&!intake.lastError&&!intake.continuedDependantsOf&&
      !unansweredPlannerChat(intake)&&!keptTurn(intake))
      return {ok:false,message:'Only an unanswered plan or a settled conversation can be discarded.'};
  }else if(!await finishedIntake(store,intake))return {ok:false,message:'Only finished work can be dismissed.'};
  const at=new Date().toISOString();
  store.updateIntake(intake.id,intake.revision,
    {dashboardDismissedAt:at,...(kind==='discard'?{withdrawn:{at,...by?{by}:{}},ready:false,...(keptTurn(intake)?{pending:false,temporalTurn:undefined,temporalTurnInvocation:undefined,temporalTurnIssue:undefined}:unansweredPlannerChat(intake)?{pending:false}:{})}:{})},{discard:kind==='discard'});
  return {ok:true,message:kind==='discard'?'Draft discarded.':'Dismissed.'};
}

export async function recoverIntakeDeliveryStart(store:FactoryStore,intake:Intake):Promise<Intake>{
  const state=deliveryState(intake,store.projects().find(project=>project.id===intake.project));
  if(state.kind!=='never-started'&&!(state.kind==='queued'&&state.stalled)&&!intake.temporalAdmission?.cancelStartRequested)return intake;
  const {reconcileDeliveryStart}=await import('./temporal-assignment-status.ts');
  await reconcileDeliveryStart(store,intake,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233');
  return store.intake(intake.id);
}

async function finishedIntake(store:FactoryStore,intake:Intake):Promise<boolean>{
  const state=deliveryState(intake);
  if(state.kind==='ended')return true;
  if(state.kind==='running'){
    const {temporalIntakeFinished}=await import('./temporal-assignment-status.ts');
    return temporalIntakeFinished(store,intake);
  }
  const assignments=store.conversationAssignments(intake);
  return assignments.length>0&&assignments.every(job=>['Delivered','Completed','Contributed','Cancelled'].includes(job.phase));
}
