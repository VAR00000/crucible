import {createHash} from 'node:crypto';
import {briefCaseList} from './closed-cases.ts';
import type {Project} from './project.ts';
import type {Intake} from './store.ts';
import type {IntakeReply} from './planning.ts';
import {boundTicketIdentity,existingOutcomeTicket,openTracker,projectTracker} from './tracker.ts';

/** New records use the tracker or goal outcome identity as their key. */
export interface CaseHold {key:string;question:string;exhausted?:true}
export interface CaseOverride {key:string;at:string;brief:string}
export interface CaseAnswer {identity:string;answer?:string}

type CasePolicy=Pick<Project,'planning'|'repo'|'tracker'>;
type CaseDraft=Pick<Intake,'id'|'brief'|'plan'|'caseOverrides'|'sources'|'messages'|'continuationOf'|'continuationMessageIndex'>;
type CaseHistory=Pick<Intake,'caseAnswers'>;
type CaseTicket=ReturnType<typeof caseTickets>[number];

export function caseTickets(project:CasePolicy|undefined,intake:CaseDraft) {
  const tickets=intake.plan??(intake.brief?[{...intake.brief,key:'outcome'}]:[]);
  if(!tickets.length)return [];
  const tracker=project&&openTracker(projectTracker(project),project.repo);
  return tickets.map(ticket=>{
    const ref=tracker&&existingOutcomeTicket(intake,ticket,tracker);
    const parsed=tracker&&ref?tracker.parseRef(ref):undefined;
    const identity=(parsed&&boundTicketIdentity(parsed))??JSON.stringify(['goal',intake.id,ticket.key]);
    return {...ticket,identity};
  });
}

/** Read the plan keys used by earlier records as well as current ticket identities. */
export function matchesCaseIdentity(ticket:CaseTicket,key:string):boolean {
  return ticket.identity===key||ticket.key===key;
}

export function caseWasOverridden(intake:Pick<Intake,'caseOverrides'>,ticket:CaseTicket):boolean {
  return intake.caseOverrides?.some(override=>override.key===ticket.identity
    ?override.brief===caseBriefIdentity(ticket)
    :override.key===ticket.key&&override.brief===caseBriefIdentity(ticket,ticket.ticket?.ref))??false;
}

export function missingCaseTicket(project:CasePolicy,intake:CaseDraft,identity?:string) {
  if(project.planning?.requireCaseBlock===false)return;
  return caseTickets(project,intake).find(ticket=>(identity===undefined||matchesCaseIdentity(ticket,identity))
    &&!briefCaseList(ticket)&&!caseWasOverridden(intake,ticket));
}

export function assertCaseDispatch(project:CasePolicy,intake:CaseDraft & CaseHistory):void {
  const missing=missingCaseTicket(project,intake);
  if(missing)throw new Error(caseQuestion(missing,intake).question);
}

export function caseBriefIdentity(ticket:{outcome:string;acceptance:string[]},legacyRef?:string):string {
  return createHash('sha256').update(JSON.stringify([ticket.outcome,ticket.acceptance,legacyRef])).digest('hex');
}

export function caseQuestion(ticket:CaseTicket,history:CaseHistory):CaseHold {
  const name=ticket.ticket?.title??ticket.ticket?.ref??ticket.outcome.split(/\r?\n/,1)[0]!;
  const label=name.slice(0,160);
  if(history.caseAnswers?.some(answer=>typeof answer==='string'
    ?matchesCaseIdentity(ticket,answer):answer.identity===ticket.identity))
    return {key:ticket.identity,exhausted:true,question:`The Orchestrator could not write a case list after your answer for “${label}”.`};
  return {key:ticket.identity,question:`What observable result should count as acceptance for “${label}”?`};
}

/** Retain the answer across planning turns so a missing block never causes a second question for the ticket. */
export function applyCasePlanning(project:CasePolicy,intake:CaseDraft & CaseHistory & Pick<Intake,'caseHold'|'native'>,reply:IntakeReply):
  IntakeReply & Pick<Intake,'caseHold'|'caseAnswers'> {
  const {caseHold:previous}=intake;
  if(project.planning?.requireCaseBlock===false)return reply;
  const priorTickets=previous||intake.caseAnswers?.some(entry=>typeof entry==='string')?caseTickets(project,intake):[];
  const priorIdentity=(key:string)=>priorTickets.find(ticket=>matchesCaseIdentity(ticket,key))?.identity;
  const previousIdentity=previous&&(priorIdentity(previous.key)??previous.key);
  const latest=intake.messages.at(-1),native=intake.native?.input;
  const answer=native?.kind==='message'&&!native.completed?native.prompt:latest?.role==='user'?latest.content:undefined;
  const answers=intake.caseAnswers?.flatMap(entry=>{
    if(typeof entry!=='string')return [entry];
    const identity=priorIdentity(entry);
    return identity?[{identity}]:[];
  })??[];
  if(previousIdentity&&answer!==undefined&&!answers.some(entry=>entry.identity===previousIdentity))
    answers.push({identity:previousIdentity,answer});
  const caseAnswers=answers.length||intake.caseAnswers?answers:undefined;
  const draft={...intake,...reply,...(previous&&!reply.brief?{brief:intake.brief,plan:intake.plan}:{})};
  const missing=previous||reply.ready||reply.caseQuestion?caseTickets(project,draft)
    .filter(ticket=>!briefCaseList(ticket)&&!caseWasOverridden(draft,ticket)):[];
  const held=previousIdentity&&missing.find(ticket=>ticket.identity===previousIdentity);
  const named=reply.caseQuestion&&missing.find(ticket=>ticket.key===reply.caseQuestion);
  const ticket=held||named||((reply.ready||reply.caseQuestion)&&missing[0]);
  if(!ticket){
    if(reply.caseQuestion)return {...reply,caseQuestion:undefined,ready:true,start:false,ownerPending:true,caseAnswers,
      message:'The acceptance is settled. Start delivery when you are ready.'};
    return {...reply,caseAnswers};
  }
  const hold=caseQuestion(ticket,{...intake,caseAnswers});
  const caseHold=hold.exhausted?hold:held&&previous?{...previous,key:ticket.identity}:named?{key:ticket.identity,question:reply.message.trim()}:hold;
  const repeatedDecision=previous?.exhausted&&previousIdentity===caseHold.key;
  return {...reply,brief:draft.brief,plan:draft.plan,ready:false,start:false,ownerPending:!repeatedDecision,
    message:caseHold.question,caseHold,caseAnswers};
}
