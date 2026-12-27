import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {briefCaseList,formatCaseBlock} from './closed-cases.ts';
import type {Project} from '../project/project.ts';
import type {Intake} from '../store.ts';
import type {IntakeReply} from '../state/intake-reply.ts';
import {boundTicketIdentity,existingOutcomeTicket,openTracker,projectTracker} from '../project/tracker.ts';
import {optionalProjectContract} from './contract-coverage.ts';
import {contractFile,openAmbiguities,parseProjectContract,type ProjectContract} from '../project/project-contract.ts';
import type {CaseHold} from '../contracts/review.ts';
import {numberedRules} from './architecture.ts';
export type {CaseHold,CaseAnswer,CaseOverride} from '../contracts/review.ts';

type CasePolicy=Pick<Project,'planning'|'repo'|'tracker'>;
type CaseDraft=Pick<Intake,'id'|'brief'|'plan'|'caseOverrides'|'sources'|'messages'|'continuationOf'|'continuationMessageIndex'|'requestedIssue'>;
type CaseHistory=Pick<Intake,'caseAnswers'>;
type CaseTicket=ReturnType<typeof caseTickets>[number];
/** A ticket that cannot dispatch yet: its case list is missing, or the contract leaves its input format or state model open. */
type PendingTicket=CaseTicket&{casesMissing?:boolean;ambiguity?:{question:string;about:'input-format'|'state-model'}};

export function caseTickets(project:CasePolicy|undefined,intake:CaseDraft) {
  const tickets=intake.plan??(intake.brief?[{...intake.brief,key:'outcome'}]:[]);
  if(!tickets.length)return [];
  const tracker=project&&openTracker(projectTracker(project),project.repo);
  return tickets.map(ticket=>{
    const ref=tracker&&existingOutcomeTicket(intake,ticket,tracker);
    const parsed=tracker&&ref?tracker.parseRef(ref):undefined;
    const identity=(parsed&&boundTicketIdentity(parsed))??JSON.stringify(['goal',intake.id,ticket.key]);
    // The ticket as it was read for this request, so a question about it can name it and say what it says.
    const source=ref?intake.sources?.findLast(({url})=>{
      const read=tracker?.parseRef(url);
      return url===ref||!!read&&boundTicketIdentity(read)===identity;
    }):undefined;
    const known=source?.title??(ref&&intake.requestedIssue?.url===ref?intake.requestedIssue.title:undefined);
    return {...ticket,identity,...(ref?{existing:true as const}:{}),...(known?{known}:{}),...(source?.file?{file:source.file}:{})};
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

/** The contract the draft agrees (its last `.factory/contract.yaml` document), otherwise the repository's own. */
function draftContract(project:CasePolicy,intake:Pick<Intake,'brief'|'plan'>):ProjectContract|undefined{
  const agreed=[...intake.brief?.documents??[],...(intake.plan??[]).flatMap(item=>item.documents??[])]
    .findLast(item=>item.path.replaceAll('\\','/').toLowerCase()===contractFile);
  // Planning validated agreed text; a repository contract that does not load is reported by contract check and coverage.
  try{return agreed?parseProjectContract(agreed.content):optionalProjectContract(project.repo);}catch{return;}
}

const ticketNames=(ticket:CaseTicket)=>{
  const ref=ticket.ticket?.ref?.trim();
  return new Set([ticket.key,ref,ref?.match(/(?:#|\/|^)(\d+)$/)?.[1],ticket.ticket?.title?.trim()]
    .filter((name):name is string=>!!name).map(name=>name.toLowerCase()));
};

/** Tickets that may not dispatch, in plan order, with what each still needs. An owner override releases a ticket. */
function pendingTickets(project:CasePolicy,intake:CaseDraft):PendingTicket[]{
  const tickets=caseTickets(project,intake);
  if(!tickets.length)return [];
  const open=openAmbiguities(draftContract(project,intake)??{api:[],invariants:[],ambiguities:[]});
  return tickets.flatMap(ticket=>{
    const cases=briefCaseList(ticket);
    // A damaged list (null) holds its ticket also where lists are optional: the owner wrote cases that nobody can read.
    const casesMissing=cases===null||project.planning?.requireCaseBlock!==false&&!cases;
    const names=ticketNames(ticket);
    const found=open.find(item=>names.has(String(item.ticket).trim().replace(/^#/,'').toLowerCase())||names.has(String(item.ticket).trim().toLowerCase()));
    if(!casesMissing&&!found||caseWasOverridden(intake,ticket))return [];
    return [{...ticket,casesMissing,...(found?{ambiguity:{question:found.question,about:found.about}}:{})}];
  });
}

export function missingCaseTicket(project:CasePolicy,intake:CaseDraft,identity?:string):PendingTicket|undefined {
  return pendingTickets(project,intake).find(ticket=>identity===undefined||matchesCaseIdentity(ticket,identity));
}

export function assertCaseDispatch(project:CasePolicy,intake:CaseDraft & CaseHistory):void {
  const missing=missingCaseTicket(project,intake);
  if(missing)throw new Error(caseQuestion(missing,intake).question);
}

export function caseBriefIdentity(ticket:{outcome:string;acceptance:string[]},legacyRef?:string):string {
  return createHash('sha256').update(JSON.stringify([ticket.outcome,ticket.acceptance,legacyRef])).digest('hex');
}

/** What an issue or work item says, as it was read for the request. */
function ticketText(file:string|undefined):string {
  try{return file?String(JSON.parse(readFileSync(file,'utf8')).body??'').replace(/\s+/g,' ').trim():'';}catch{return '';}
}

/**
 * A settled plan leaves no question open, so its own acceptance is the case list of every ticket whose list the planner left out: the
 * owner would only be asked for what the plan already says. A list that is there but damaged still holds its ticket.
 */
function withSettledCases(project:CasePolicy,reply:IntakeReply):IntakeReply {
  if(!reply.ready||!reply.brief||project.planning?.requireCaseBlock===false)return reply;
  const listed=<T extends {outcome:string;acceptance:string[]}>(item:T):T=>briefCaseList(item)!==undefined?item:{...item,
    outcome:item.outcome.trimEnd()+'\n\n'+formatCaseBlock(item.acceptance.map((text,index)=>({id:`acceptance-${index+1}`,text:text.replace(/\s+/g,' ').trim()})))};
  return {...reply,...(reply.plan?{plan:reply.plan.map(listed)}:{brief:listed(reply.brief)})};
}

export function caseQuestion(ticket:PendingTicket,history:CaseHistory):CaseHold {
  const name=ticket.ticket?.title??ticket.known??ticket.ticket?.ref??ticket.outcome.split(/\r?\n/,1)[0]!;
  const label=name.slice(0,160);
  const {ambiguity}=ticket,cases=ticket.casesMissing!==false;
  const topic=ambiguity?.about==='state-model'?'state model':'input format';
  const open=ambiguity&&`settle its ${topic}: ${ambiguity.question.trim().slice(0,400)}`;
  // An answer exhausts the case list it was asked for; an open ambiguity only once a question named it.
  if(history.caseAnswers?.some(answer=>(typeof answer==='string'
    ?matchesCaseIdentity(ticket,answer):answer.identity===ticket.identity)&&(cases||typeof answer!=='string'&&!!answer.ambiguity)))
    return {key:ticket.identity,exhausted:true,...(ambiguity?{ambiguity:true as const}:{}),question:cases
      ?`The Orchestrator could not turn your answer for “${label}” into results it can check.`
      :`The Orchestrator could not ${open} for “${label}” after your answer.`};
  const says=cases?ticketText(ticket.file):'',example=ticket.acceptance[0]?.replace(/\s+/g,' ').trim();
  return {key:ticket.identity,...(ambiguity?{ambiguity:true as const}:{}),...(ticket.existing?{ticket:true as const}:{}),
    ...(cases&&example?{example:example.slice(0,200)}:{}),question:cases
    ?`What must be true when “${label}” is done?${says?` The ticket says: “${says.length>400?says.slice(0,399)+'…':says}”`:''}${open?` Also ${open}`:''}`
    :`Before “${label}” can start, ${open}`};
}

/**
 * Keeps the numbered rules an approved `changesDecision` refers to with the brief. A later turn that repeats the same numbers,
 * such as the owner's go, repeats the earlier approval, so it keeps the rules of that time.
 */
function withNumberedRules(project:CasePolicy,intake:CaseDraft,reply:IntakeReply):IntakeReply {
  const approved=({brief,plan}:Pick<Intake,'brief'|'plan'>)=>JSON.stringify([brief,...plan??[]].map(item=>item?.changesDecision??[]));
  if(!reply.brief||![reply.brief,...reply.plan??[]].some(item=>item.changesDecision?.length))return reply;
  const earlier=approved(intake)===approved(reply)?intake.brief?.numberedRules:undefined;
  return {...reply,brief:{...reply.brief,numberedRules:earlier??numberedRules(project.repo)}};
}

/** Retain the answer across planning turns so a missing block never causes a second question for the ticket. */
export function applyCasePlanning(project:CasePolicy,intake:CaseDraft & CaseHistory & Pick<Intake,'caseHold'|'native'>,returned:IntakeReply):
  IntakeReply & Pick<Intake,'caseHold'|'caseAnswers'> {
  const reply=withSettledCases(project,withNumberedRules(project,intake,returned));
  const {caseHold:previous}=intake;
  const draft={...intake,...reply,...(previous&&!reply.brief?{brief:intake.brief,plan:intake.plan}:{})};
  // Without required case lists only an open contract ambiguity or a damaged list can hold a ticket.
  // Earlier answers stay recorded, and an answer to a held ambiguity is still recorded below.
  if(project.planning?.requireCaseBlock===false&&!previous&&!pendingTickets(project,draft).length)
    return intake.caseAnswers?{...reply,caseAnswers:intake.caseAnswers}:reply;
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
  if(previousIdentity&&answer!==undefined&&!answers.some(entry=>entry.identity===previousIdentity&&(!previous.ambiguity||entry.ambiguity)))
    answers.push({identity:previousIdentity,answer,...(previous.ambiguity?{ambiguity:true as const}:{})});
  const caseAnswers=answers.length||intake.caseAnswers?answers:undefined;
  const missing=previous||reply.ready||reply.caseQuestion?pendingTickets(project,draft):[];
  const held=previousIdentity&&missing.find(ticket=>ticket.identity===previousIdentity);
  const named=reply.caseQuestion&&missing.find(ticket=>ticket.key===reply.caseQuestion);
  const ticket=held||named||((reply.ready||reply.caseQuestion)&&missing[0]);
  if(!ticket){
    if(reply.caseQuestion)return {...reply,caseQuestion:undefined,ready:true,start:false,ownerPending:true,caseAnswers,
      message:'The acceptance is settled. Start delivery when you are ready.'};
    return {...reply,caseAnswers};
  }
  const hold=caseQuestion(ticket,{...intake,caseAnswers});
  const caseHold=hold.exhausted?hold:held&&previous?{...previous,key:ticket.identity}
    :named?{...hold,question:reply.message.trim()}:hold;
  // An exhausted hold stays open to a new answer, which issues another planning turn, so it always stays pending for its owner.
  return {...reply,brief:draft.brief,plan:draft.plan,ready:false,start:false,ownerPending:true,
    message:caseHold.question,caseHold,caseAnswers};
}
