// What a request asks its owner before and beside the work (#1357): the planner's question, its acceptance, a failed turn, a settled plan
// and a start that failed. Every part of Crucible that shows, offers or answers such a question reads this one record.
import {createHash} from 'node:crypto';
import type {CaseHold} from '../contracts/review.ts';
import type {Intake} from '../store.ts';
import type {Project} from '../contracts/project-types.ts';
import {deliveryCancelledBeforeStart,deliveryStartProblem,deliveryState} from './delivery-state.ts';

/** A planning round of a human-facing skill route: its questions are the owner's to answer, in full (public #77). */
export interface OwnerRound{route:string;audience:'owner';questions:number[]}
/** A quick reply that the planner's message offers. */
export type OfferedReply='proceed'|'skip'|'as-recommended';

/** What the request waits for, with the facts of that kind. A new kind has to be handled wherever the compiler or test/planning-question.test.ts says so. */
export type PlanningCause=
  /** The planner asks. `running`: the work goes on meanwhile; `started`: a plain "start" has nothing left to start and only closes the question. */
  |{kind:'planner-question';round?:OwnerRound;route?:{name:string;reason:string};replies:OfferedReply[];running?:true;started?:true}
  /** What must be true when the work is done is still open. `exhausted`: more answers did not settle it. */
  |{kind:'acceptance';exhausted?:true;ambiguity?:true;ticket?:true;example?:string;round?:OwnerRound}
  /** The planning turn failed and left no question that is asked again by itself. `refusals`: the planner's own answers missed their form. */
  |{kind:'planning-failed';refusals?:{count:number;errors:string};round?:OwnerRound}
  |{kind:'plan-settled'}
  /** The retained plan of the tickets that waited for another delivery. */
  |{kind:'continuation-ready'}
  /** The settled plan was started and no work came of it. */
  |{kind:'start-failed';step:string}
  /** The owner called the start off before it began. */
  |{kind:'start-cancelled';step:string}
  /** Its last message waits for the terminal planner chat that 1.5.1 removed. */
  |{kind:'planner-removed'};
export type PlanningKind=PlanningCause['kind'];

/** All kinds. The compiler refuses a kind that is missing here or that does not exist. */
export const planningKinds=Object.keys({'planner-question':0,acceptance:0,'planning-failed':0,'plan-settled':0,'continuation-ready':0,
  'start-failed':0,'start-cancelled':0,'planner-removed':0} satisfies Record<PlanningKind,0>) as PlanningKind[];

export interface PlanningQuestion {
  cause:PlanningCause;
  /** Names this question for a superagent's event, so an answer can only settle the question it was given for. */
  hold?:string;
  /** What is asked, or why the request came back. It is for people: no code reads a fact from it. */
  text:string;
  /** Names the event that announces it. The same question after another failed answer is announced again (#1196). */
  notice?:string;
  /** The planning turn after an answer failed, so the same question is still open: how often, and why. */
  failedAnswers?:{count:number;error:string;refusals?:{count:number;errors:string}};
}

/**
 * One way to settle the question. `by` says who may choose it: the owner, a superagent with the answer permission, or for `start` also
 * the superagent whose start grant admitted the request. An owner round takes `words` only as the owner's own decisions.
 */
export type PlanningAnswer={by:'answer'|'owner-round'|'start'|'owner'}&(
  {way:'words';reply?:OfferedReply|'plan-again'}|{way:'start'|'start-again'|'build-as-is'|'not-now'|'discard'});

/** The one list of ways to answer a planning question. The page, the brief, the CLI and the superagent all go by it. */
export function planningAnswers({cause}:PlanningQuestion):PlanningAnswer[]{
  const discard={way:'discard',by:'owner'} as const,words={way:'words',by:'round' in cause&&cause.round?'owner-round':'answer'} as const;
  switch(cause.kind){
    case 'planner-question':return [...cause.replies.map(reply=>({...words,reply})),words,...(cause.running?[]:[discard])];
    case 'acceptance':return [{way:'build-as-is',by:'owner'},words,discard];
    case 'planning-failed':return [{...words,reply:'plan-again'},words,discard];
    case 'plan-settled':return [{way:'start',by:'start'},{way:'words',by:'start'},{way:'not-now',by:'owner'},discard];
    case 'continuation-ready':return [{way:'start',by:'owner'},discard];
    case 'start-failed':return [{way:'start-again',by:'start'},discard];
    case 'start-cancelled':return [{way:'start-again',by:'owner'},discard];
    case 'planner-removed':return [discard];
  }
}
export const takesPlanning=(question:PlanningQuestion|undefined,way:PlanningAnswer['way']):boolean=>
  !!question&&planningAnswers(question).some(answer=>answer.way===way);

/** The owner round this question asks. */
export const ownerRoundOf=(question:PlanningQuestion|undefined)=>question&&'round' in question.cause?question.cause.round:undefined;

const identity=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
const shown=(text:string)=>text.trim().slice(0,6000);
// Events of earlier releases carry these ids, so what goes into them stays as it is.
const askedIn=(id:string,index:number,message:string,failed=0)=>({hold:identity(id,'planning',index,shown(message)),
  notice:identity(id,'question',index,shown(message),...failed?[failed]:[])});

/** The question a request asks its owner now, or undefined. This is the only place that decides it. `project` says how long a start may take. */
export function planningQuestion(intake:Intake,project?:Project,plannerRemoved=false):PlanningQuestion|undefined{
  if(intake.dashboardDismissedAt)return;
  const {id,messages}=intake,last=messages.at(-1),index=messages.findLastIndex(message=>message.role==='assistant'),message=messages[index];
  const asked=message&&askedIn(id,index,message.content);
  if(intake.temporalAdmission?.runId){
    const text=openQuestion(messages);
    return text===undefined?undefined:{...asked,text:shown(text),cause:{...plannerAsks(text),running:true,...(intake.ready&&intake.start?{started:true as const}:{})}};
  }
  const delivery=deliveryState(intake,project),start=deliveryStartProblem(delivery);
  // Its event keeps the name that it had in 1.5.8: made from the last reply, never from the reason, which can still change.
  if(start)return {...asked,notice:identity(id,'question',asked?index:undefined,message?.content.trim().replace(/^([^]{8000})[^]+$/,'$1…')),text:start.reason,cause:{kind:start.reason===deliveryCancelledBeforeStart?'start-cancelled':'start-failed',step:start.step}};
  if(plannerRemoved)return {text:'The terminal planner chat was removed before it answered this request. Discard it, and send the request again if you still want it.',
    cause:{kind:'planner-removed'}};
  if(intake.pending)return;
  const failed=!intake.ready&&intake.lastError,here=!!asked&&(!!failed||last===message),open=here&&message!.ownerPending!==false;
  const refusals=failed?plannerRefusals(failed):undefined,round=open&&!intake.ready?ownerRound(message!.content):undefined;
  if(intake.caseHold){
    const {exhausted,ambiguity,ticket,example,question}:CaseHold=intake.caseHold;
    const count=messages.length-1-index;
    return {...(here?askedIn(id,index,message!.content,failed?count:0):{}),text:shown(question),...(failed?{failedAnswers:{count,error:failed,...(refusals?{refusals}:{})}}:{}),
      cause:{kind:'acceptance',...(exhausted?{exhausted}:{}),...(ambiguity?{ambiguity}:{}),...(ticket?{ticket}:{}),...(example!==undefined?{example}:{}),...(round?{round}:{})}};
  }
  // An approved start runs or waits by itself.
  if(delivery.kind!=='idle')return;
  // A question about it, such as a ticket that a teammate has (#1113), is asked like any settled plan's.
  if(intake.ready&&intake.continuedDependantsOf&&!(last?.role==='assistant'&&last.ownerPending))return {text:'The retained plan is ready to start.',cause:{kind:'continuation-ready'}};
  // A request that never had a planning turn here was handed over long ago, unless it says that it waits.
  const planned=!!intake.temporalTurn?.runId||!!intake.temporalTurnHistory?.length,waits=!!message?.ownerPending;
  if(!planned&&(intake.native||intake.job||intake.jobs?.length)&&!(intake.ready&&waits))return;
  if(failed){
    const hold=identity(id,'planning-failed',intake.planningReadbackFailureRevision??intake.revision);
    return {hold,notice:hold,text:shown(failed),cause:{kind:'planning-failed',...(refusals?{refusals}:{}),...(round?{round}:{})}};
  }
  // A closed request records why in its outcome; a question can carry an empty placeholder brief.
  if(!open||!planned&&!waits||intake.brief?.outcome?.trim()&&!intake.brief.acceptance?.length)return;
  return {...asked,text:shown(message!.content),cause:intake.ready?{kind:'plan-settled'}:plannerAsks(message!.content)};
}

/** What the last message still asks of an owner whose work already runs. Older replies carry their question only in the message. */
export function openQuestion(messages:Intake['messages']):string|undefined{
  const reply=messages.at(-1);
  if(reply?.role!=='assistant'||reply.ownerPending===false)return;
  if(reply.ownerPending===true||/\?(?:[\s*`"')\]]|$)/.test(reply.content)||
    /^\s*(?:#+\s+|\*\*)?(?:open questions|questions for you|what i need from you)\b/im.test(reply.content))return reply.content;
}

/** The question a running goal still asks about the rest of its request. */
export const runningQuestion=(intake:Intake):PlanningQuestion|undefined=>
  intake.temporalAdmission?.runId?planningQuestion(intake):undefined;

// Below: what the planner's own words say. The planner writes them for the owner, so they are read here once and nowhere else.
const plannerAsks=(text:string)=>{
  const round=ownerRound(text),[,name,reason]=/^\s*Suggested route:\s*\**([a-z-]+)[^\n]*?\s-\s+([\s\S]+?)\s*(?:Reply proceed\b[\s\S]*)?$/.exec(shown(text))??[];
  return {kind:'planner-question' as const,replies:offeredReplies(shown(text)),...(round?{round}:{}),...(name&&reason?{route:{name,reason}}:{})};
};

/** The quick answers a planner's message offers ("Reply proceed, skip, or name another route."). */
export function offeredReplies(message:string):OfferedReply[]{
  const offer=/Reply ([^.\n]*)\.?\s*$/i.exec(message.trim())?.[1]?.toLowerCase()??'';
  const words=(['proceed','skip'] as const).filter(word=>new RegExp('\\b'+word+'\\b').test(offer));
  // Several numbered questions with recommendations can be accepted in one reply.
  const questions=new Set(message.match(/\bQ\d+\b/g)??[]).size;
  return /\bas recommended\b/i.test(message)||questions>1&&/recommend|➡️/i.test(message)?[...words,'as-recommended']:words;
}

/** Skill routes whose rounds put decisions to the owner (public #77): the grilling family, the questionnaire's send and wayfinder's blockers. */
const ownerRoutes=['grill-with-docs','grilling','to-questionnaire','wayfinder'];
// `Route: grilling.`, `**Route:** to-questionnaire.`, ``Route: `wayfinder`.``, `## Route: _grilling_`: the round's own announcement.
const announcedRoute=/^[\s>#*_-]*route[*_]*\s*:[\s*_`]*([a-z][a-z0-9-]*)/im;
// The grilling skill's round format: `❓ **Q1**`, `❓ **Q3 - Title**`.
const grillingQuestion=/^[\s>]*❓\s*\*\*Q(\d+)\b/gm;
const questionMarker=/^[\s>]*(?:❓\s*)?\*\*Q(\d+)\b/gm;
// `1. Which format?`, `**1.** Which format?`: a numbered line that asks something.
const numberedQuestion=/^[\s>]*(?:\*\*)?(\d+)[.)](?:\*\*)?\s[^\n]*\?/gm;

/**
 * The owner round a planner's message asks, or undefined. It announces one of the owner routes (`Route: <route>.`), or it asks in the
 * grilling skill's own format (❓ **Q1**). The request, a route suggestion and earlier rounds never make a round the owner's.
 */
function ownerRound(message:string):OwnerRound|undefined{
  const announced=announcedRoute.exec(message)?.[1]?.toLowerCase();
  const route=announced??(message.match(grillingQuestion)?'grilling':undefined);
  if(!route||!ownerRoutes.includes(route))return;
  // Q markers number the round; otherwise count the numbered lines that ask, not facts or options.
  const marked=[...message.matchAll(questionMarker)].map(match=>Number(match[1]));
  const numbers=marked.length?marked:[...message.matchAll(numberedQuestion)].map(match=>Number(match[1]));
  const questions=[...new Set(numbers.filter(number=>number>0))].sort((a,b)=>a-b);
  return {route,audience:'owner',questions:questions.length?questions:[1]};
}

/** Planning ended because the planner's own answer missed its form each time it was corrected (`planningFailure`). */
function plannerRefusals(error:string):{count:number;errors:string}|undefined{
  const [,count,errors]=/^Planning failed after (\d+) refusals\.\s*([\s\S]*)$/.exec(error)??[];
  return count===undefined?undefined:{count:Number(count),errors:errors!.trim()};
}
