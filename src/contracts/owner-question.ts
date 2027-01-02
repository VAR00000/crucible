// Every question that a ticket or a goal asks its owner is one of these records (#1357). Whoever stops the work writes it; every part of
// Crucible that shows, offers or answers the question reads its fields. `reason` and `findings` are for people: no code reads a fact from them.
import type {OwnerAsk} from './owner-ask.ts';
import {addedRules,changedRules} from '../contracts/changed-rules.ts';

/** Why the work waits, with the facts of that kind. A new kind has to be handled wherever the compiler or test/owner-question.test.ts says so. */
export type QuestionCause =
  /** A required check, build or hosted run failed, and the same work can be checked again. `setup`: its tool or dependencies are missing. */
  |{kind:'check-failed';setup?:true}
  /** Crucible's own merge could not start. */
  |{kind:'merge-not-started'}
  /** The project's checks lack a step that another check needs. */
  |{kind:'project-check-missing';step:string}
  /** Something outside the code is missing. `condition`: what has to be true before the work goes on (#1244). */
  |{kind:'outside-missing';condition?:string}
  /** Passages of the ticket that cannot all hold. `lastAnswer`: the answer before, which left them all in place. */
  |{kind:'contradiction';passages:string[];rules?:Record<string,string>;lastAnswer?:string}
  |{kind:'repairs-spent';rounds:number}
  /** Repairs stopped early, or wait because the work changes a recorded rule that the plan does not name (`unplannedRule`). */
  |{kind:'repairs-stalled';unplannedRule?:true}
  |{kind:'rejected'}
  |{kind:'repeated-finding';rounds:number}
  /** `term`: the words of the ticket that leave it open. `inputClass`: what it matters for. Questions before 1.8.5 may lack both. */
  |{kind:'undefined-term';term?:string;inputClass?:string}
  |{kind:'ruling-did-not-hold'}
  /** Only evidence is missing that no change of the code can give. `finding`: the finding that asks for it. */
  |{kind:'evidence-lost';finding?:string}
  |{kind:'decision-contradicted';decision:string}
  |{kind:'decision-revoked';decision:string}
  |{kind:'narrowing'}
  |{kind:'target-conflict'}
  |{kind:'nothing-to-deliver'}
  |{kind:'verifier-lost'}
  |{kind:'developer-lost'}
  /** The final review of a goal, or of the last ticket of it, has no usable verdict. */
  |{kind:'final-review';resumeCondition:string}
  /** The joint publication of several tickets could not finish. */
  |{kind:'joint-publication';resumeCondition:string}
  |{kind:'already-satisfied'}
  |{kind:'superseded'}
  /** The stop had no kind of its own: its reason says what happened. */
  |{kind:'other'};

export const unplannedRuleReason='Repairs wait, because the work changes a recorded rule and the plan does not name that change.';

export type QuestionKind=QuestionCause['kind'];

/** All kinds. The compiler refuses a kind that is missing here or that does not exist. */
export const questionKinds=Object.keys({'check-failed':0,'merge-not-started':0,'project-check-missing':0,'outside-missing':0,contradiction:0,
  'repairs-spent':0,'repairs-stalled':0,rejected:0,'repeated-finding':0,'undefined-term':0,'ruling-did-not-hold':0,'evidence-lost':0,
  'decision-contradicted':0,'decision-revoked':0,narrowing:0,'target-conflict':0,'nothing-to-deliver':0,'verifier-lost':0,'developer-lost':0,
  'final-review':0,'joint-publication':0,'already-satisfied':0,superseded:0,other:0} satisfies Record<QuestionKind,0>) as QuestionKind[];

export interface OwnerQuestion {
  /** Names this wait, so an answer can only settle the question it was given for. */
  id?:string;
  cause:QuestionCause;
  /** What is asked for: the same work once more, a decision, or a new plan. */
  kind:'recheck'|'decision'|'replan';
  reason:string;
  findings?:string[];
  /** The one question with its offered answers. */
  ask?:OwnerAsk;
  /** The finding class it is about, so that a ruling restarts its count. */
  class?:string;
  /** What somebody has to put right outside the ticket. `inRepository`: it is a file of this repository on the target branch. */
  outside?:string;
  inRepository?:true;
  /** The check that the version before this change fails in the same way. */
  failsBefore?:string;
  /** Re-check is not offered: it failed the same way twice with nothing changed (#906). */
  recheckWithheld?:true;
  /** The work itself goes on, with the same acceptance, once what lies outside it is put right (#1244). */
  goOn?:true;
  /** It is about all tickets of a goal together, so there is no one ticket that words of the owner's own could change. */
  wholeGoal?:true;
  /** A superagent without owner authority may give only an offered answer (public #45). */
  rulingRefused?:true;
}

/** A question that is open now. */
export type OpenQuestion=OwnerQuestion&{id:string};

/**
 * One way to answer. `by` says who may give it: `owner` is the owner or owner authority for the project; `ruling` is that or permission
 * `amend`; `answer` and `recheck` are the superagent permissions of that name.
 */
export type QuestionAnswer =
  |{way:'offered';id:string;by:'owner'|'answer'}
  |{way:'recheck'|'go-on';by:'recheck'|'ruling'}
  |{way:'ruling';by:'owner'|'ruling'};

type Offered=Pick<OwnerAsk['suggestions'][number],'acceptFinalReview'|'amendment'|'revoke'|'decision'>;
/** The goal asks whether a ticket still has to run. It takes one of its offered answers and nothing else, and only from the owner (#929). */
const beforeStart=(cause:QuestionCause|null|undefined)=>cause?.kind==='superseded'||cause?.kind==='already-satisfied';
/** The same from the name of the wait alone, where an answer arrives without its question. */
export const beforeStartHold=(hold:string|undefined)=>/^(?:supersession|satisfaction)-/.test(hold??'');

/**
 * What only the owner may answer: that, integrating on the final reviewer's pass without its evidence (#61), changing a recorded invariant (#1119),
 * revoking a decision, and moving a part of the ticket out of it.
 */
export const ownerOnlyAnswer=(answer:Partial<Offered>,cause?:QuestionCause|null):string|undefined=>
  beforeStart(cause)?'Whether a ticket that is already done still runs':answer.acceptFinalReview?'Integrating on the final reviewer\'s pass without its evidence':changedRules(answer.amendment??'').length?'Changing a recorded invariant':addedRules(answer.amendment??'').length?'Adding a recorded invariant':
  answer.revoke?'Revoking a decision':answer.decision&&answer.decision.kind!=='rule'?'Moving a part of the ticket out of it':undefined;

/** Every way to answer a question. The workflow accepts these, and the page, the brief, the commands and the ticket's comment offer no other. */
export function answersTo(question:OwnerQuestion):QuestionAnswer[]{
  const offered=(question.ask?.suggestions??[]).map(item=>({way:'offered' as const,id:item.id,
    by:ownerOnlyAnswer(item,question.cause)?'owner' as const:'answer' as const}));
  const again:QuestionAnswer[]=(question.kind==='recheck'||question.goOn)&&!question.recheckWithheld
    // Going on with a ticket that contradicts itself says that neither passage has to change.
    ?[question.goOn?{way:'go-on',by:question.cause.kind==='contradiction'?'ruling':'recheck'}:{way:'recheck',by:'recheck'}]:[];
  return [...offered,...again,...(beforeStart(question.cause)||question.wholeGoal?[]:[{way:'ruling' as const,by:question.rulingRefused?'owner' as const:'ruling' as const}])];
}

/** The Re-check or Go on of a question, when it has one. */
export const againAnswer=(question:OwnerQuestion|undefined)=>
  question&&answersTo(question).find((answer):answer is Extract<QuestionAnswer,{way:'recheck'|'go-on'}>=>answer.way==='recheck'||answer.way==='go-on');

/** What has to happen before the final review or the joint publication runs again. */
export const reviewCondition=(question:OwnerQuestion|undefined):string|undefined=>
  question&&'resumeCondition' in question.cause?question.cause.resumeCondition:undefined;

/** A question as releases before 1.6.0 recorded it: its facts stood in its sentences. */
export type EarlierQuestion=Omit<OwnerQuestion,'cause'>&{cause?:QuestionCause;resumeCondition?:string;publication?:true;checkSetup?:true;
  conflicts?:string[];conflictRules?:Record<string,string>;lastAnswer?:string};

/** The finding that the reason of a lost proof names. A workflow of an earlier release recorded it nowhere else. */
export const statedFinding=(reason:string|undefined)=>/\((F\d+: [^)]*)\)/.exec(reason??'')?.[1];

/**
 * The one place that reads a question of an earlier release, in a workflow that started before the update or still runs on its worker.
 * Remove the reading of sentences once no such workflow can be open (#990).
 */
export function ownerQuestion<T extends EarlierQuestion>(asked:T):Omit<T,'resumeCondition'|'publication'|'checkSetup'|'conflicts'|'conflictRules'|'lastAnswer'>&{cause:QuestionCause}{
  if(asked.cause)return asked as T&{cause:QuestionCause};
  const {resumeCondition,publication,checkSetup,conflicts,conflictRules,lastAnswer,cause:_cause,...question}=asked;
  const {reason,findings}=question,said=(pattern:RegExp)=>pattern.exec(reason)?.[1];
  const failsBefore=said(/[Tt]he (?:old version|version before) fails (.+?) (?:the same way,|in the same way\.)/);
  const condition=/^Not there yet\. Before you say Go on, this has to be true: ([\s\S]+)$/.exec(findings?.[0]??'')?.[1];
  const missingStep=said(/^Project checks are missing a step\. Add (.+) as a project check after Install/),stated=statedFinding(reason);
  const [,term,inputClass]=/The ticket does not define "([\s\S]+?)" for ([\s\S]+?)\.?$/.exec(reason)??[];
  const spent=said(/^Stopped after (\d+) repair rounds?/),repeated=/rejected (\d+) rounds for one class of finding(?: \((.+?)\)\. Source repair)?/.exec(reason);
  const cause:QuestionCause=conflicts?.length?{kind:'contradiction',passages:conflicts,...(conflictRules?{rules:conflictRules}:{}),...(lastAnswer?{lastAnswer}:{})}
    :publication?{kind:'joint-publication',resumeCondition:resumeCondition??''}
    :resumeCondition?{kind:'final-review',resumeCondition}
    :question.id?.startsWith('supersession-')?{kind:'superseded'}:question.id?.startsWith('satisfaction-')?{kind:'already-satisfied'}
    :question.goOn?{kind:'outside-missing',...(condition?{condition}:{})}
    :missingStep?{kind:'project-check-missing',step:missingStep}
    :spent?{kind:'repairs-spent',rounds:Number(spent)}
    :repeated?{kind:'repeated-finding',rounds:Number(repeated[1])}
    :reason.includes('The ticket does not define "')?{kind:'undefined-term',...(term&&inputClass?{term,inputClass}:{})}
    :/^Repairs (?:stopped|wait), because /.test(reason)?{kind:'repairs-stalled',...(reason.startsWith(unplannedRuleReason)?{unplannedRule:true}:{})}
    :reason.includes('evidence that no candidate change can produce')?{kind:'evidence-lost',...(stated?{finding:stated}:{})}
    :question.kind==='recheck'?{kind:'check-failed',...(checkSetup||/Restore the missing tool or dependencies/.test(reason)?{setup:true}:{})}
    :{kind:'other'};
  return {...question,...(condition?{findings:findings!.slice(1)}:{}),cause,...(failsBefore?{failsBefore}:{}),...(!question.class&&repeated?.[2]?{class:repeated[2]}:{})} as ReturnType<typeof ownerQuestion<T>>;
}
