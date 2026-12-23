import {formatCaseBlock,omitCaseBlocks,withoutCaseBlocks} from '../checks/closed-cases.ts';
import type {FactoryStore,Intake,PlannedOutcome,TicketSpec} from '../store.ts';
import {goalProject} from './dependent-tickets.ts';
import {bootstrapAcceptance,type Project} from '../project/project.ts';
import {isDeepStrictEqual} from 'node:util';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {processIdentity} from '../platform/process-identity.ts';
import {GitDelivery} from '../project/git.ts';
import {blockedRoots,shortReason} from '../platform/outcome-text.ts';
import {prototypeDelivery} from '../project/prototype-delivery.ts';
import {expiredOwnerResponse} from '../contracts/owner-hold.ts';
import {narrowedTicket,type DecisionRecord,type NarrowedTicket,type Remainder} from '../checks/orchestrator-triage.ts';
import {acceptanceSection,backfillProjectClosed,checklist,existingOutcomeTicket,openTracker,projectTracker,rerunOutcomeRef,ticketAcceptanceRegistration,ticketIdentity,confirmedTicketRef,
  type AcceptanceItem,type TicketRef,type Tracker} from '../project/tracker.ts';
import {archivedProjects} from '../project/dashboard-archive.ts';
import {stateLocation} from '../platform/path-identity.ts';
import {decisionsAt,retainedTicketReports,retainedTicketVerdict,ticketCriteriaMatchCommit,ticketVerdictInGoal} from './ticket-verdict.ts';
import type {TicketCriterionEvidence} from '../contracts/ticket-need.ts';
import type {CiReceipt} from '../checks/ci-check.ts';
import {ciEvidenceText} from '../checks/remote-ci.ts';
import type {GoalOutcomeReceipt} from './assignment-result.ts';
import type {TicketOwner,TicketSettlement,TicketBinding} from '../contracts/ticket-binding.ts';
import {assertContinuationScope} from './continuation-scope.ts';
export type {TicketSettlement,TicketBinding} from '../contracts/ticket-binding.ts';

export function ticketCloseFailure(binding:TicketBinding|undefined):string|undefined{
  const settlement=binding?.settlement;
  if(settlement&&!settlement.pending&&!settlement.closed&&['Delivered','Superseded','CloseFailed'].includes(settlement.outcome))return settlement.error;
}
type DeliveredTicket={outcome:'Delivered';commit?:string;deliveredCommits?:string[];verifiedCandidate?:string;evidenceDirectory?:string;met?:boolean[];notes?:string[];acceptance?:string[];decisions?:DecisionRecord[];
  alreadySatisfied?:true;checks?:string[];criteria?:TicketCriterionEvidence[]};
/** `met` is the Verifier's per-criterion result in acceptance order. */
export type TicketResult=DeliveredTicket|{outcome:'Superseded';replacement:string;reason:string;met?:never}|{outcome:'Blocked'|'Cancelled';reason:string;met?:boolean[];
  /** A ticket that never started because these tickets (labels) were stopped: nothing is wrong with it. */
  waitsFor?:string[];ownerHoldExpired?:true};
interface Options {env?:NodeJS.ProcessEnv}
interface SettlementOptions extends Options {capturedProject?:Project;canSettle?:()=>boolean;satisfactionAction?:'observe'|'close';failedClose?:'retry'|'replace'}

/** What a ticket records when the goal's tracker binding failed: the full text and its fix are reported once in the goal notice and by crucible setup status. */
const bindingFailure='The tracker binding failed for this goal, so the ticket stays local. The notice on the goal and crucible setup status give the cause and the fix.';
const noTracker='No tracker is configured or inferable from the origin remote; the brief stays local.';
const project=(store:FactoryStore,intake:Intake):Project=>goalProject(store,intake);
function trackerFor(store:FactoryStore,intake:Intake,options:Options):Tracker|undefined{
  const selected=project(store,intake);
  return openTracker(projectTracker(selected),selected.repo,options.env??process.env);
}
const acceptsChecklist=(tracker:Tracker,binding:TicketBinding)=>tracker.config.type==='github'||!!(binding.created&&binding.acceptanceHash);
const writtenAcceptance=(binding:TicketBinding)=>binding.created?{writtenHash:binding.acceptanceHash,writtenOffset:binding.acceptanceOffset}:{};

const activeTicketWrites=new Set<string>();
let writerIdentity:string|undefined;
function ticketWriter(store:FactoryStore,id:string,key:string,previous?:TicketOwner){
  const path=resolve(store.filename);
  const identity=JSON.stringify([process.platform==='win32'?path.toLowerCase():path,id,key]);
  if(activeTicketWrites.has(identity)||previous&&previous.pid!==process.pid&&processIdentity(previous.pid)===previous.identity)return;
  writerIdentity??=processIdentity(process.pid);
  if(!writerIdentity)throw Error('Could not establish ticket writer identity.');
  activeTicketWrites.add(identity);
  return {owner:{pid:process.pid,identity:writerIdentity},[Symbol.dispose](){activeTicketWrites.delete(identity);}};
}

interface Outcome {key:string;outcome:string;acceptance:string[];dependencies:string[];ticket?:TicketSpec;changesDecision?:number[];prototype?:boolean}
/** Plan outcomes in dependency order (or the single `outcome` key the goal workflow uses), so prerequisites get tickets first. */
function outcomes(intake:Intake):Outcome[]{
  const brief=intake.brief!;
  if(!intake.plan){
    const rerun=brief.ticket?.ref?undefined:rerunOutcomeRef(intake);
    return [{key:'outcome',outcome:brief.outcome,acceptance:brief.acceptance,dependencies:[],
      ticket:rerun?{ref:rerun}:brief.ticket,changesDecision:brief.changesDecision,prototype:brief.prototype}];
  }
  const ordered:Outcome[]=[],seen=new Set<string>();
  const visit=(item:Outcome)=>{
    if(seen.has(item.key))return;seen.add(item.key);
    for(const key of item.dependencies){const dependency=intake.plan!.find(other=>other.key===key);if(dependency)visit(dependency);}
    ordered.push(item);
  };
  for(const item of intake.plan)visit(item);
  return ordered;
}

/** A rule's number with its name, because the number can belong to another rule by the time the ticket is read (#1048). */
function ruleLabel(intake:Intake,index:number):string{
  const name=intake.brief?.numberedRules?.find(rule=>rule.index===index)?.name;
  return index+(name?` (${name.replaceAll('**','')})`:'');
}

/** Give a new goal one setup ticket before its feature tickets are opened. */
export function addGateSetup(store:FactoryStore,intake:Intake,selected:Project):Intake{
  const {brief}=intake;
  if(!brief||selected.checks.some(check=>!check.mutation)||intake.plan?.some(item=>item.gateSetup)||intake.temporalGoalManifest||intake.temporalAdmission)return intake;
  const items=outcomes(intake);
  let key='gate-setup';
  while(items.some(item=>item.key===key))key+='-setup';
  const acceptance=bootstrapAcceptance({...selected,bootstrap:true},[]);
  const cases=formatCaseBlock(acceptance.map((text,index)=>({id:String(index+1),text})));
  const setup:PlannedOutcome={key,gateSetup:true,outcome:'Set up project checks\n\n'+cases,acceptance,
    covers:[brief.acceptance.length],dependencies:[]};
  const tracker=!intake.plan&&openTracker(projectTracker(selected),selected.repo);
  const source=tracker&&intake.sources?.find(item=>item.status==='read'&&item.message>=(intake.continuationMessageIndex??0)&&
    (!intake.continuationOf||intake.continuationMessageIndex!==undefined)&&tracker.parseRef(item.url));
  const plan:PlannedOutcome[]=intake.plan??items.map(item=>({...brief,...item,covers:brief.acceptance.map((_,index)=>index),
    ...(item.ticket?.ref||!source?{}:{ticket:{ref:source.url}})}));
  return store.updateIntake(intake.id,intake.revision,{brief:{...brief,acceptance:[...brief.acceptance,...acceptance]},
    plan:[setup,...plan.map(item=>({...item,dependencies:[key,...item.dependencies],
      dependencyReasons:{...item.dependencyReasons,[key]:'The project check commands in crucible.json provide the delivery checks for this ticket.'}}))]});
}

const firstSentence=(text:string)=>{
  const line=text.trim().split(/\r?\n/)[0]!.replace(/\s+/g,' ');
  return line.length<=100?line:line.slice(0,97).replace(/\s+\S*$/,'')+'...';
};

function ticketBody(intake:Intake,item:Outcome,dependencies:string[]){
  const description=item.ticket?.body?.trim()||[item.outcome,intake.plan||!intake.notes.trim()?'':`## Decisions\n${intake.notes.trim()}`].filter(Boolean).join('\n\n');
  const prefix=withoutCaseBlocks(description)+'\n\n';
  const marker=`_Crucible intake ${intake.id}, outcome \`${item.key}\`. The factory comments the delivering commit and closes this ticket when the outcome is delivered._`;
  return {marker,acceptanceOffset:prefix.length,body:prefix+[acceptanceSection(item.acceptance),'## Delivery',
    ...(item.changesDecision?.length?[`Changes recorded architecture decision: invariant ${item.changesDecision.map(index=>ruleLabel(intake,index)).join(', ')}. The delivery updates ARCHITECTURE.md or its decision record.`]:[]),
    ...(item.prototype?[prototypeDelivery]:[]),
    ...(dependencies.length?[dependencies.map(url=>`Depends on: ${url}`).join('\n')]:[]),
    marker].join('\n\n')};
}

/**
 * Binds each outcome of a settled goal to a ticket before dispatch: an existing ticket the human named, a read issue source,
 * or a new one. Never throws; an unavailable tracker is recorded and reported once in `notice`.
 */
export async function openTickets(store:FactoryStore,id:string,options:Options={}):Promise<{tickets:TicketBinding[];notice?:string}>{
  const failures:string[]=[],unassigned=new Map<string,string>();
  /** Set by a failure of the binding itself: the remaining tickets of the goal are not attempted and only point to the one report. */
  let bindingFailed=false;
  try{
    const intake=store.intake(id);
    if(!intake.brief)return {tickets:store.tickets(id)};
    assertContinuationScope(store,intake);
    let tracker:Tracker|undefined|null=null;
    for(const item of outcomes(intake)){
      const title=withoutCaseBlocks(item.ticket?.title??'').trim()||firstSentence(withoutCaseBlocks(item.outcome));
      const previous=store.tickets(id).find(ticket=>ticket.outcome===item.key);
      if(previous&&!previous.pending)continue;
      using writer=ticketWriter(store,id,item.key,previous?.owner);
      if(!writer)continue;
      const claimedAt=previous?.claimedAt??'1970-01-01T00:00:00Z';
      if(previous?!store.reclaimTicket(previous,writer.owner)
        :!store.claimTicket({intake:id,outcome:item.key,title,pending:true,owner:writer.owner,claimedAt:new Date().toISOString()}))continue;
      tracker??=trackerFor(store,intake,options);
      const binding:TicketBinding={intake:id,outcome:item.key,title};
      const existing=tracker&&existingOutcomeTicket(intake,item,tracker);
      if(!tracker)binding.reason=noTracker;
      else if(existing){
        const ref=tracker.parseRef(existing);
        if(ref){
          // An existing ticket keeps its own title; the outcome text is only the fallback when it cannot be read.
          const read=await tracker.read(ref).catch(()=>undefined);
          Object.assign(binding,{ticket:ref,created:false,...(read?.ok&&read.value.title.trim()?{title:read.value.title.trim()}:{})});
        }
        else binding.reason=`The named ticket ${JSON.stringify(existing)} is not a ${tracker.config.type} issue or work item.`;
      }else{
        const linked=item.dependencies.map(key=>store.tickets(id).find(other=>other.outcome===key)?.ticket?.url).filter((url):url is string=>!!url);
        const [outcome,...criteria]=omitCaseBlocks([item.outcome,...item.acceptance]);
        const acceptance=criteria.filter(text=>text.trim());
        const {body,marker,acceptanceOffset}=ticketBody(intake,{...item,outcome:outcome!,acceptance},linked);
        if(bindingFailed){binding.reason=bindingFailure;store.saveTicket(binding);continue;}
        const found=previous?await tracker.findByBodyMarker(marker,claimedAt):undefined;
        if(found&&!found.ok){failures.push(found.reason);continue;}
        const created=found?.value?{ok:true as const,value:{...found.value,...ticketAcceptanceRegistration(tracker,body,acceptance,acceptanceOffset)}}
          :await tracker.create({title,body,acceptanceOffset,acceptance});
        if(created.ok){
          const {acceptanceHash,acceptanceOffset,...ticket}=created.value;
          Object.assign(binding,{ticket,created:true,acceptanceHash,acceptanceOffset});
        }
        else if(created.binding){bindingFailed=true;binding.reason=bindingFailure;failures.push(created.reason);}
        else{binding.reason=created.reason;failures.push(created.reason);}
      }
      store.saveTicket(binding);
      if(binding.created&&binding.ticket){
        const claim=await tracker!.claim(binding.ticket);
        if(!claim.ok&&!unassigned.has(claim.reason))unassigned.set(claim.reason,unclaimed(binding.ticket,claim.reason));
      }
    }
  }catch(error){failures.push(String(error));}
  const reasons=[...new Set(failures)];
  const notices=[...(reasons.length?[`No ticket was created: ${reasons.join(' ')} The brief stays local and delivery continues.`]:[]),...unassigned.values()];
  return {tickets:store.tickets(id),...(notices.length?{notice:notices.join(' ')}:{})};
}

/** A ticket that other people have. */
interface TakenTicket {url:string;label:string;holders:string[]}
const unclaimed=(ref:TicketRef,reason:string)=>`Crucible could not assign ${ticketLabel(ref)} to you: ${reason} Delivery continues.`;
const ticketLabel=(ref:TicketRef)=>(ref.tracker==='github'?'#':'AB#')+ref.id;

/**
 * Assigns the existing tickets of a plan to the signed-in account before the plan starts, so a teammate's Crucible does not start
 * them too (#1113). When someone has one, `taken` names them and nothing is assigned; `known` are the people the owner was told
 * about before starting anyway. An issue the request named counts also when the plan only links it, and so do tickets an earlier goal handed on. A tracker failure is a notice.
 */
export async function claimPlanTickets(store:FactoryStore,intake:Intake,known:Record<string,string[]>={},options:Options={}):Promise<{taken:TakenTicket[];notice?:string}>{
  const taken:TakenTicket[]=[],failures=new Map<string,string>(),free:TicketRef[]=[];
  const failed=(ref:TicketRef,reason:string)=>{if(!failures.has(reason))failures.set(reason,unclaimed(ref,reason));};
  try{
    const tracker=intake.brief&&trackerFor(store,intake,options);
    if(!tracker)return {taken};
    const requested=intake.requestedIssue?.tracker===tracker.config.type?intake.requestedIssue.url:undefined;
    const refs=new Map<string,TicketRef>();
    for(const url of [...outcomes(intake).map(item=>existingOutcomeTicket(intake,item,tracker)),requested,...store.tickets(intake.id).map(item=>item.ticket?.url)]){
      const parsed=url?tracker.parseRef(url):undefined,ref=parsed&&await confirmedTicketRef(tracker,parsed);
      if(ref)refs.set(ref.url,ref);
    }
    const take=(ref:TicketRef,holders:string[])=>taken.push({url:ref.url,label:ticketLabel(ref),holders});
    for(const ref of refs.values()){
      const held=await tracker.holders(ref);
      if(!held.ok){failed(ref,held.reason);continue;}
      const {mine,others}=held.value;
      if(mine)continue;
      if(others.some(name=>!known[ref.url]?.includes(name)))take(ref,others);
      // A work item has one assignee: started anyway, it stays with the person who has it.
      else if(!others.length||ref.tracker==='github')free.push(ref);
    }
    if(!taken.length)for(const ref of free){
      const claim=await tracker.claim(ref,known[ref.url]);
      if(!claim.ok)failed(ref,claim.reason);
      else if(claim.value.takenBy)take(ref,claim.value.takenBy);
    }
  }catch(error){failures.set('',`Crucible could not assign the tickets of this plan to you: ${String(error)} Delivery continues.`);}
  return {taken,...(failures.size?{notice:[...failures.values()].join(' ')}:{})};
}

/** The question a plan returns with when other people have its tickets. */
export const takenTicketsQuestion=(taken:TakenTicket[])=>'Plan settled, but it has not started: '+
  taken.map(({label,holders})=>`${label} is assigned to ${holders.join(' and ')}`).join(', ')+
  ', who may already be working on it. Start it anyway, or discard the plan.';

/** What the human and the Orchestrator see of a binding. */
export const ticketView=(item:TicketBinding)=>({outcome:item.outcome,title:item.title,...(item.ticket?{url:item.ticket.url,created:item.created}:{local:item.reason}),
  ...(item.settlement?{settled:item.settlement.outcome,closed:item.settlement.closed,...(item.settlement.replacement?{replacement:item.settlement.replacement}:{}),
    ...(item.settlement.error?{error:item.settlement.error}:{})}:{})});

const repeatedNote=(items:string[])=>`Crucible skipped repeated acceptance items (${items.join(', ')}).`;

function acceptanceText(items:AcceptanceItem[],listed:boolean,changed:string[],notice?:string,repeated?:string[]):string{
  return (notice?'\n\n'+notice:'')+(repeated?.length?'\n\n'+repeatedNote(repeated):'')+
    (listed&&items.length?`\n\nAcceptance, as the independent review confirmed it:\n${checklist(items)}`:'')+
    (changed.length?`\n\nAcceptance affected by scope changes:\n${changed.map(note=>`- ${note}`).join('\n')}`:'');
}

function settlementText(result:TicketResult,target:string,items:AcceptanceItem[],listed:boolean,changed:string[],notice?:string,repeated?:string[]):string{
  if(result.outcome==='Superseded')return `The owner confirmed this ticket was superseded by ${result.replacement}.\n\n${result.reason}`;
  if(result.outcome==='Delivered'){
    const criteria=omitCaseBlocks(result.acceptance??[]);
    const narrowed=narrowedTicket(result.decisions?.findLast(decision=>decision.kind==='narrow'&&decision.status==='active'&&decision.narrowing));
    return `${result.alreadySatisfied?'Already satisfied and verified by Crucible':'Delivered by Crucible'}${result.commit?` in commit ${result.commit}`:''} on \`${target}\`.`+
    (narrowed?`\n\nNarrowed to ${narrowed.title}. ${narrowed.loss}\nFollow-up: ${narrowed.followUp.url}`:'')+
    acceptanceText(items,listed,changed,notice,repeated)+
    (result.criteria?.length?'\n\nIndependent evidence per criterion:\n'+result.criteria.flatMap(({path,note},index)=>criteria[index]?.trim()?[
      `- ${criteria[index]} (${path}) — ${note}`]:[]).join('\n'):'')+
    (result.checks?.length?`\n\nRequired checks passed:\n${result.checks.map(name=>`- ${name}`).join('\n')}`:'')+
    (result.notes?.length?`\n\nWarnings (not blocking):\n${result.notes.map(note=>`- ${note}`).join('\n')}`:'');
  }
  const unmet=result.met?items.filter(item=>!item.met).map(item=>item.text):[];
  const missing=unmet.length?`\n\nNot met in the last review:\n${unmet.map(text=>`- ${text}`).join('\n')}`:'';
  if(result.outcome==='Blocked'&&result.waitsFor?.length)
    return `Not started: this ticket waits for ${result.waitsFor.join(' and ')}, which Crucible stopped (${result.reason}). Nothing is wrong with this ticket; it stays open.`;
  return result.outcome==='Blocked'
    ?`Crucible stopped this outcome (Blocked): ${result.reason}. The ticket stays open.${missing}`+
      (result.ownerHoldExpired?'\n\nThis attempt expired waiting for the owner. Once the blocker is resolved, ask your superagent to run it again (`crucible retry`).':'')
    :`Crucible cancelled this outcome: ${result.reason}. The ticket stays open.`;
}
/** Map the verdict back to the original ticket acceptance, keeping changed criteria unchecked. */
function acceptanceItems(intake:Intake,key:string,result:TicketResult,selected:Project){
  const planned=intake.plan?.find(item=>item.key===key);
  const acceptance=planned?.acceptance??(key==='outcome'?intake.brief?.acceptance:undefined)??[];
  const changed=new Map<string,string>();
  const delivered=result.outcome==='Delivered'?result:undefined;
  const decisions=delivered?.decisions??[];
  let effective=acceptance;
  for(const decision of decisions){
    if(decision.status!=='active')continue;
    const reason=(decision.by==='owner'?'owner decision':'Orchestrator ruling')+' “'+decision.title+'”';
    if(decision.kind==='rule'){
      const touched=decision.impact?.acceptanceLinesTouched;
      const mapped=touched?.every(line=>effective.includes(line));
      for(const line of mapped?touched!:effective)changed.set(line,reason);
    }else{
      // Retained split decisions already record the exact lines the original ticket keeps.
      const kept=decision.text.split(/\r?\nThis ticket's acceptance is now:\r?\n/)[1]?.split(/\r?\nThe remainder is a separate ticket/)[0];
      const lines=kept?.split(/\r?\n/).filter(line=>line.startsWith('- ')).map(line=>line.slice(2));
      for(const line of effective.filter(line=>!lines?.includes(line)))changed.set(line,reason);
      effective=lines??[];
    }
  }
  const supplied=delivered?.acceptance;
  if(supplied){
    const recorded=new Set([...bootstrapAcceptance(selected,acceptance),...effective,...decisions.map(decision=>decision.text)]);
    const unscoped=supplied.some(line=>!recorded.has(line));
    if(unscoped)for(const line of acceptance)if(!changed.has(line))changed.set(line,'an owner amendment without a per-criterion mapping');
  }
  const positions=supplied&&delivered?.met?.length===supplied.length?supplied
    :(!supplied||supplied.every((line,index)=>index<acceptance.length?line===acceptance[index]:decisions.some(decision=>decision.text===line)))&&
      delivered?.met?.length===effective.length?effective:undefined;
  const aligned=positions?.length===acceptance.length&&positions.every((line,index)=>line===acceptance[index]);
  const reviewed=acceptance.map((text,index)=>{
    const position=aligned?index:positions?.indexOf(text)??-1;
    return {text,met:!changed.has(text)&&(delivered
      ?position>=0&&(aligned||position===positions!.lastIndexOf(text))&&result.met?.[position]===true:result.met?.[index]===true)};
  });
  const names=omitCaseBlocks(acceptance);
  const tagged=new Set(planned?.factoryObligations??[]);
  const published=reviewed.flatMap((item,index)=>names[index]?.trim()?[{
    review:{...item,text:names[index]!},
    checklist:delivered&&!changed.has(item.text)&&tagged.has(index)
      ?{text:names[index]!+' (done by Crucible at delivery)',met:true}:{...item,text:names[index]!},
  }]:[]);
  return {reviewed:published.map(item=>item.review),items:published.map(item=>item.checklist),verified:!!delivered?.met?.length&&!!positions,
    changed:acceptance.flatMap((text,index)=>changed.has(text)&&names[index]?.trim()?[
      `${names[index]} — changed or dropped by ${changed.get(text)}.`]:[])};
}

/** Record the outcome on its tracker ticket once. Delivered and superseded tickets can close. */
export async function settleTicket(store:FactoryStore,id:string,key:string,result:TicketResult,options:SettlementOptions={}):Promise<TicketBinding|undefined>{
  const before=store.tickets(id).find(item=>item.outcome===key)?.settlement;
  const settled=await settleTicketBinding(store,id,key,result,options);
  if(settled?.settlement?.outcome==='Delivered'&&!(before?.outcome==='Delivered'&&!before.pending))await recordDelivery(store,id,settled.settlement,options);
  return settled;
}

/** A delivery makes its passing checks count for setup status and tells a superagent whose start grant it made stale (#52). Never blocks. */
async function recordDelivery(store:FactoryStore,id:string,settlement:TicketSettlement,options:SettlementOptions){
  try{
    const intake=store.intake(id),captured=options.capturedProject??project(store,intake),state=stateLocation(store.filename);
    const {recordDeliveredCheckResults,noticeStaleStartGrants}=await import('../superagent/start-grant-notice.ts');
    recordDeliveredCheckResults(state,store.project(intake.project),captured);
    const commits=settlement.deliveredCommits?.length?settlement.deliveredCommits:settlement.commit?[settlement.commit]:[];
    await noticeStaleStartGrants(state,store,{goal:id,project:intake.project,commits});
  }catch{/* Setup feedback must never block or fail a delivery. */}
}

async function settleTicketBinding(store:FactoryStore,id:string,key:string,result:TicketResult,options:SettlementOptions={}):Promise<TicketBinding|undefined>{
  try{
    const binding=store.tickets(id).find(item=>item.outcome===key);
    if(!binding||binding.pending)return binding;
    const previous=binding.settlement;
    if(previous&&(previous.pending?previous.outcome!==result.outcome
      :!ticketCloseFailure(binding)||!options.failedClose&&result.outcome!=='Cancelled'))return binding;
    const retry=options.failedClose==='retry'||previous?.pending?previous?.closeRetry:undefined;
    if(options.failedClose==='retry'&&!retry)return binding;
    const at=new Date().toISOString();
    const reason=result.outcome==='Delivered'?undefined:result.reason;
    const {commit,deliveredCommits,verifiedCandidate,evidenceDirectory,alreadySatisfied,checks}=result.outcome==='Delivered'?result:{};
    const externalSatisfaction=alreadySatisfied&&binding.created!==true;
    if(externalSatisfaction&&!options.satisfactionAction&&!retry&&!previous?.pending)return;
    const intake=store.intake(id),selected=options.capturedProject??project(store,intake),tracker=binding.ticket&&trackerFor(store,intake,options);
    let settlementUnconfirmed=false;
    const verifyClosure=alreadySatisfied||result.outcome==='Superseded'||options.canSettle?async()=>{
      if(alreadySatisfied&&(!commit||await new GitDelivery().target(selected,{refOnly:true}).catch(()=>undefined)!==commit)){
        settlementUnconfirmed=true;
        return 'The target changed or could not be read before settlement.';
      }
      if(options.canSettle&&!options.canSettle()){
        settlementUnconfirmed=true;
        return 'The ticket settlement attempt expired.';
      }
    }:undefined;
    if(verifyClosure&&await verifyClosure())return;
    const ref=tracker&&binding.ticket&&await confirmedTicketRef(tracker,binding.ticket);
    if(result.outcome==='Superseded'){
      const replacement=tracker?.parseRef(result.replacement);
      if(!tracker||!ref||!replacement||!await confirmedTicketRef(tracker,replacement)||ticketIdentity(tracker,ref)===ticketIdentity(tracker,replacement))return;
    }
    const commentMarker=(previous?.pending||options.failedClose==='retry')&&previous?.commentMarker||`Crucible settlement ${randomUUID()}`;
    const settlement:TicketSettlement={outcome:result.outcome,closed:false,at,commentMarker,
      ...(commit?{commit}:{}),...(verifiedCandidate?{verifiedCandidate}:{}),...(evidenceDirectory?{evidenceDirectory}:{}),...(reason?{reason}:{}),
      ...(deliveredCommits?.length?{deliveredCommits}:{}),
      ...(alreadySatisfied?{alreadySatisfied}:{}),...(checks?.length?{checks}:{}),
      ...(result.outcome==='Superseded'?{replacement:result.replacement}:{})};
    const {reviewed,items,verified,changed}=acceptanceItems(intake,key,result,selected);
    const checkNotes=binding.checkSuggestions?.length?'\n\nSuggested checks:\n'+binding.checkSuggestions.map(note=>'- '+note).join('\n'):'';
    if(options.satisfactionAction==='observe'){
      if(!externalSatisfaction||!tracker||!ref)return;
      // Claim before posting. A lost acknowledgement must not cause another evidence comment.
      if(store.claimTicketNotice(id,key,`satisfaction:${commit}`)){
        const text=withoutCaseBlocks(settlementText(result,selected.target,items,verified,changed)+checkNotes);
        await tracker.comment(ref,text,()=>options.canSettle?.()===false?'The ticket check expired.':undefined).catch(()=>undefined);
      }
      return store.tickets(id).find(item=>item.outcome===key);
    }
    using writer=ticketWriter(store,id,key,previous?.owner);
    if(!writer||!store.claimTicketSettlement(id,key,{...settlement,owner:writer.owner,...(retry?{closeRetry:retry}:{})},previous))
      return store.tickets(id).find(item=>item.outcome===key);
    if(!binding.ticket){store.finishTicketSettlement(id,key,at,settlement);return {...binding,settlement};}
    const marked=!retry&&!alreadySatisfied&&tracker&&ref&&acceptsChecklist(tracker,binding)&&verified&&reviewed.some(item=>item.met)
      ?await tracker.markAcceptance(ref,reviewed,writtenAcceptance(binding)).catch(()=>undefined):undefined;
    const update=marked?.ok?marked.value:undefined;
    const notice=result.outcome==='Delivered'&&!verified?(result.met?.length
      ?"The final passing review's criteria could not be matched to the planned acceptance."
      :'The final passing review had no per-criterion results available.'):update?.conflict;
    const text=retry?retry.comment:externalSatisfaction?undefined:withoutCaseBlocks(settlementText(result,selected.target,items,verified&&!update?.complete,changed,notice,update?.repeated)+checkNotes);
    const closing=result.outcome==='Delivered'||result.outcome==='Superseded';
    const marker=tracker?.config.type==='github'?`<!-- ${commentMarker} -->`:commentMarker;
    let comment=text===undefined?undefined:`${text}\n\n${marker}`;
    if(tracker&&ref&&text!==undefined){
      if(previous?.pending||retry){
        const found=await tracker.findCommentByBodyMarker(ref,marker,previous?.commentMarker?undefined:text);
        if(!found.ok){store.finishTicketSettlement(id,key,at,previous);return;}
        if(found.value)comment=undefined;
      }
      // Retain the exact comment before the tracker can see it, including any review evidence.
      store.finishTicketSettlement(id,key,at,{...settlement,owner:writer.owner,pending:true,closeRetry:{comment:text}});
    }
    const done=!tracker?{ok:false as const,reason:noTracker}
      :!ref?{ok:false as const,reason:'The ticket binding no longer matches its tracker identity.'}
      :!closing&&comment===undefined?{ok:true as const,value:undefined}
      :await (closing?tracker.close(ref,comment,verifyClosure):tracker.comment(ref,comment!)).catch((error:unknown)=>({ok:false as const,
        reason:error instanceof Error?error.message:String(error)}));
    if(settlementUnconfirmed){store.finishTicketSettlement(id,key,at,previous);return;}
    const error=done.ok?('commentWarning' in done&&typeof done.commentWarning==='string'?done.commentWarning:undefined):done.reason||'The tracker did not confirm the requested update.';
    const failedClose=!done.ok&&closing;
    store.finishTicketSettlement(id,key,at,{...settlement,closed:done.ok&&closing,...(error?{error}:{}),
      ...(failedClose?{closeRetry:{comment:text}}:{}),
      ...(failedClose&&(alreadySatisfied||result.outcome==='Superseded')?{outcome:'CloseFailed'}:{})});
    return store.tickets(id).find(item=>item.outcome===key);
  }catch{return store.tickets(id).find(item=>item.outcome===key);}
}

/** A goal status the factory observed (CLI status, Orchestrator context); settles what the delivery activity did not. */
export interface ObservedGoal {status:string;outcomeReceipts?:(Omit<GoalOutcomeReceipt,'status'>&{status:string})[];aggregate?:{pass?:boolean;finding?:string;status?:string;reason?:string}}

function decisionsForDelivery(state:string,identity:string,at:string,narrowed:NarrowedTicket|undefined):DecisionRecord[]{
  return decisionsAt(state,identity,at).filter(decision=>decision.kind!=='narrow'||narrowed&&decision.remainder?.url===narrowed.followUp.url);
}

export async function settleObservedDelivery(store:FactoryStore,id:string,receipt:Pick<GoalOutcomeReceipt,'key'|'evidenceDirectory'|'satisfaction'|'narrowed'|'deliveredCommit'|'deliveredCommits'|'verifiedCandidate'|'followUps'>,
  options:SettlementOptions & {goalDirectory?:string}={}):Promise<TicketBinding|undefined>{
  const binding=store.tickets(id).find(item=>item.outcome===receipt.key);
  if(!binding||binding.settlement&&!binding.settlement.pending&&(!options.failedClose||!ticketCloseFailure(binding)))return binding;
  const intake=store.intake(id);
  const decisions=decisionsForDelivery(stateLocation(store.filename),binding.ticket?.url??id+'/'+receipt.key,new Date().toISOString(),receipt.narrowed);
  const location={directory:receipt.evidenceDirectory,commit:receipt.satisfaction?.commit??receipt.verifiedCandidate};
  const verdict=options.goalDirectory?ticketVerdictInGoal(options.goalDirectory,receipt.key,decisions,location)
    :retainedTicketVerdict(store.filename,intake,receipt.key,decisions,location);
  if(receipt.satisfaction){
    const {commit,checks,criteria}=receipt.satisfaction,selected=options.capturedProject??project(store,intake);
    const acceptance=intake.plan?.find(item=>item.key===receipt.key)?.acceptance??(!intake.plan&&receipt.key==='outcome'?intake.brief?.acceptance:undefined);
    if(!binding.ticket||!acceptance||!criteria||!verdict?.criteria||!isDeepStrictEqual(criteria,verdict.criteria)||
      !isDeepStrictEqual(verdict.acceptance,bootstrapAcceptance(selected,acceptance))||!selected.checks.length||
      !selected.checks.every(check=>checks.includes(check.name))||!await ticketCriteriaMatchCommit(selected.repo,commit,criteria))return;
    return settleTicket(store,id,receipt.key,{outcome:'Delivered',...verdict,criteria,checks,
      evidenceDirectory:receipt.evidenceDirectory,decisions,alreadySatisfied:true},options);
  }
  return settleTicket(store,id,receipt.key,{outcome:'Delivered',...verdict,...(receipt.deliveredCommit?{commit:receipt.deliveredCommit,verifiedCandidate:receipt.verifiedCandidate}:{}),
    deliveredCommits:receipt.deliveredCommits??binding.settlement?.deliveredCommits,
    ...(receipt.followUps?.length?{notes:receipt.followUps}:{}),criteria:undefined,evidenceDirectory:receipt.evidenceDirectory,decisions},options);
}

export async function settleObservedTickets(store:FactoryStore,id:string,goal:ObservedGoal|undefined,options:Options={}):Promise<TicketBinding[]>{
  try{
    if(!goal)return store.tickets(id);
    const finished=['COMPLETED','CANCELLED','FAILED','TERMINATED'].includes(goal.status);
    const open=store.tickets(id).filter(item=>!item.pending&&(item.settlement?.pending||finished&&(!item.settlement||ticketCloseFailure(item))));
    const receipts=goal.outcomeReceipts??[];
    const goalReason=goal.aggregate?.finding??goal.aggregate?.reason;
    for(const item of open)try{
      const receipt=receipts.find(entry=>entry.key===item.outcome);
      const previous=item.settlement;
      if(previous?.pending&&previous.outcome==='Delivered'&&!previous.alreadySatisfied){
        await settleObservedDelivery(store,id,receipt?.status==='Delivered'?receipt:{key:item.outcome,deliveredCommit:previous.commit,
          deliveredCommits:previous.deliveredCommits,verifiedCandidate:previous.verifiedCandidate,evidenceDirectory:previous.evidenceDirectory},options);
        continue;
      }
      if(previous&&(previous.pending&&(previous.outcome==='Delivered'||previous.outcome==='Superseded')||
        !previous.pending&&goal.status!=='CANCELLED'&&(previous.closeRetry||previous.outcome==='Superseded'))){
        const result:TicketResult=previous.replacement
          ?{outcome:'Superseded',replacement:previous.replacement,reason:previous.reason!}
          :{outcome:'Delivered',commit:previous.commit,deliveredCommits:previous.deliveredCommits,verifiedCandidate:previous.verifiedCandidate,
            evidenceDirectory:previous.evidenceDirectory,alreadySatisfied:previous.alreadySatisfied,checks:previous.checks};
        if(await settleTicket(store,id,item.outcome,result,{...options,failedClose:previous.pending?undefined:previous.closeRetry?'retry':'replace'}))continue;
      }
      const roots=receipt?.status==='Blocked'?blockedRoots(receipts,item.outcome):[];
      const label=(key:string)=>{const url=store.tickets(id).find(entry=>entry.outcome===key)?.ticket?.url;return /\/(\d+)$/.exec(url??'')?.[1]?'#'+/\/(\d+)$/.exec(url!)![1]:key;};
      if(receipt?.status==='Delivered'&&!previous?.pending){
        await settleObservedDelivery(store,id,receipt,{...options,failedClose:'replace'});
        continue;
      }
      if(!previous?.pending&&(receipt?.status==='Superseded'||previous&&goal.status!=='CANCELLED'))continue;
      const result:TicketResult=receipt?.status==='Cancelled'?{outcome:'Cancelled',reason:receipt.reason??'the human cancelled it'}
        :roots.length?{outcome:'Blocked',waitsFor:roots.map(label),reason:shortReason(roots.map(key=>{const root=receipts.find(entry=>entry.key===key)!;return root.waiting?.reason??root.reason??'';}).join('; '))}
        :receipt?.status==='Blocked'?{outcome:'Blocked',reason:receipt.waiting?.reason??receipt.reason??goalReason??`it did not pass verification or delivery; details: crucible status --intake ${id} ${item.outcome}`,
          ...(receipt.waiting?.resumeCondition===expiredOwnerResponse?{ownerHoldExpired:true}:{})}
        :goal.status==='COMPLETED'?{outcome:'Blocked',reason:goalReason??`the goal ended without delivering it; details: crucible status --intake ${id}`}
        :{outcome:'Cancelled',reason:goal.status==='CANCELLED'?'the goal was cancelled':`the goal workflow ended ${goal.status}`};
      const resumed=previous?.pending&&(previous.outcome==='Blocked'||previous.outcome==='Cancelled')
        ?{...(result.outcome===previous.outcome?result:{}),outcome:previous.outcome,reason:previous.reason!}:result;
      await settleTicket(store,id,item.outcome,resumed,options);
    }catch{/* A ticket settlement must leave the other tickets eligible. */}
  }catch{/* Ticket settlement never affects status reporting. */}
  return store.tickets(id);
}

interface BackfillResult {url:string;ticked?:string[];skipped?:string}

/** Revisit closed tracker tickets with retained delivery evidence, without settling the outcome again. */
export async function backfillTicketAcceptance(store:FactoryStore,{apply=false,env}:Options & {apply?:boolean}={}):Promise<BackfillResult[]>{
  const state=stateLocation(store.filename),archived=new Set(archivedProjects(state)),reports=retainedTicketReports(state);
  const open=new Set(store.projects().map(item=>item.id).filter(id=>!archived.has(id)));
  const latest=new Map<string,{intake:Intake;binding:TicketBinding;tracker:Tracker;ref:TicketRef}>();
  for(const intake of store.intakes()){
    if(!open.has(intake.project))continue;
    const bindings=store.tickets(intake.id).filter(binding=>binding.ticket);
    if(!bindings.length)continue;
    const tracker=trackerFor(store,intake,{env});
    if(!tracker)continue;
    for(const binding of bindings){
      const ref=await confirmedTicketRef(tracker,binding.ticket!);
      const identity=ref&&ticketIdentity(tracker,ref);
      if(ref&&identity)latest.set(identity,{intake,binding,tracker,ref});
    }
  }
  const results:BackfillResult[]=[];
  for(const [identity,{intake,binding,tracker,ref}] of latest){
    const {settlement}=binding,{url}=ref;
    if(settlement?.outcome!=='Delivered'||settlement.pending||!settlement.closed||!acceptsChecklist(tracker,binding))continue;
    const run=intake.temporalAdmission?.runId,report=run?reports[run]?.value:undefined;
    const receipt=report&&report.runId===run&&report.status!=='RUNNING'&&Array.isArray(report.receipts)
      ?report.receipts.find(item=>item?.key===binding.outcome&&item.status==='Delivered'):undefined;
    const decisions=decisionsForDelivery(state,binding.ticket!.url,settlement.at,receipt?.narrowed);
    const verdict=retainedTicketVerdict(store.filename,intake,binding.outcome,decisions,
      {directory:settlement.evidenceDirectory??receipt?.evidenceDirectory,commit:settlement.verifiedCandidate??settlement.commit});
    if(!verdict?.met){results.push({url,skipped:'No retained per-criterion delivery evidence.'});continue;}
    const {reviewed,changed,verified}=acceptanceItems(intake,binding.outcome,{outcome:'Delivered',...verdict,decisions},project(store,intake));
    if(!verified||!reviewed.some(item=>item.met)){results.push({url,skipped:'No unchanged criterion was verified.'});continue;}
    const canWrite=()=>!archivedProjects(state).includes(intake.project)&&store.projects().some(item=>item.id===intake.project);
    try{
      const update=await tracker.markAcceptance(ref,reviewed,{...writtenAcceptance(binding),apply,closed:true,canWrite});
      if(!update.ok){results.push({url,skipped:update.reason});continue;}
      const {ticked,complete,conflict,repeated}=update.value;
      if(conflict){
        const detail=[conflict,repeated?.length?repeatedNote(repeated):''].filter(Boolean).join(' ');
        if(!apply){results.push({url,skipped:detail});continue;}
        const commented=await tracker.comment(ref,'Crucible acceptance backfill for commit '+(settlement.commit??verdict.commit)+'.'+
          acceptanceText(reviewed,true,changed,conflict,repeated),()=>{
            const claim=store.claimBackfillComment(identity,canWrite);
            if(claim==='closed')return backfillProjectClosed;
            if(claim==='recorded')return 'A backfill comment has already been attempted.';
          });
        const skipped=commented.ok?detail+' Review results were posted as a comment.'
          :commented.reason===backfillProjectClosed?commented.reason:detail+' '+commented.reason;
        results.push({url,skipped});
      }else if(repeated?.length)results.push({url,ticked,skipped:repeatedNote(repeated)});
      else if(ticked.length)results.push({url,ticked});
      else if(!complete)results.push({url,skipped:'No uniquely matching unchecked acceptance item.'});
    }catch(error){results.push({url,skipped:String(error)});}
  }
  return results;
}

/** A resumed Activity may see its claim again after the tracker accepted the comment. */
export async function announceBlockedTicket(store:FactoryStore,id:string,key:string,notice:string,reason:string):Promise<void>{
  try{
    const binding=store.tickets(id).find(item=>item.outcome===key);
    if(!binding?.ticket)return;
    const tracker=trackerFor(store,store.intake(id),{});
    const ref=tracker&&await confirmedTicketRef(tracker,binding.ticket);
    if(!tracker||!ref)return;
    const first=shortReason(reason).split(/(?<=[.!?])\s+/u,1)[0]?.replace(/[.!?]+$/,'');
    if(!store.claimTicketNotice(id,key,notice))return;
    const posted=await tracker.comment(ref,`Crucible is blocked on this outcome${first?` (${first})`:''}. Re-check or a decision is needed.`).catch(()=>undefined);
    if(!posted?.ok)store.releaseTicketNotice(id,key,notice);
  }catch{/* Tracker notification does not control the outcome's hold. */}
}

const ciComments=new Map<string,Promise<boolean>>();

/** Retain the evidence locally, then acknowledge its tracker comment only after the tracker accepts it. */
export function recordTicketCi(store:FactoryStore,id:string,key:string,receipt:CiReceipt,options:Options={}):Promise<boolean>{
  const {identity,candidate,check,conclusion,directory,run}=receipt;
  const posting=JSON.stringify([store.filename,id,key,identity]);
  const prior=ciComments.get(posting);
  if(prior!==undefined)return prior;
  const post=async()=>{
    store.recordTicketCi(id,key,identity,{candidate,name:check.name,conclusion,directory,...(run?{url:run.url}:{})});
    const binding=store.tickets(id).find(item=>item.outcome===key);
    if(!binding?.ticket||binding.ciEvidence?.[identity]?.commented)return true;
    const tracker=trackerFor(store,store.intake(id),options);
    const ref=tracker&&await confirmedTicketRef(tracker,binding.ticket);
    if(!tracker||!ref)return true;
    const result=await tracker.comment(ref,ciEvidenceText(receipt));
    if(!result.ok)return false;
    store.markTicketCiCommented(id,key,identity);
    return true;
  };
  const pending=post().catch(()=>false).finally(()=>ciComments.delete(posting));
  ciComments.set(posting,pending);
  return pending;
}

/** Comments a decision applied to a stopped ticket on that ticket. Never throws. */
export async function commentTicketDecision(store:FactoryStore,id:string,key:string,text:string,options:Options={}):Promise<{commented:boolean;reason?:string}>{
  try{
    const intake=store.intake(id),binding=store.tickets(id).find(item=>item.outcome===key),tracker=trackerFor(store,intake,options);
    if(!tracker)return {commented:false,reason:noTracker};
    if(!binding?.ticket)return {commented:false,reason:'The outcome has no ticket'};
    const done=await tracker.comment(binding.ticket,text);
    return {commented:done.ok,...(done.ok?{}:{reason:done.reason})};
  }catch(error){return {commented:false,reason:String(error)};}
}

/** Recovers an existing remainder by its decision footer or files it if lookup finds none. Never throws. */
export async function createRemainderTicket(store:FactoryStore,id:string,key:string,decision:string,remainder:Remainder,
  recordedAt:string,options:Options&{requireBoundTicket?:true}={}):Promise<{url:string}|{local:true;reason:string}|{failed:string}>{
  try{
    const intake=store.intake(id),binding=store.tickets(id).find(item=>item.outcome===key),tracker=trackerFor(store,intake,options);
    if(options.requireBoundTicket&&(!tracker||!binding?.ticket||!await confirmedTicketRef(tracker,binding.ticket)))
      return {failed:'Narrowing needs an existing ticket in the intake tracker.'};
    if(!tracker)return {local:true,reason:noTracker};
    const marker=`_Split by decision ${decision} from ${binding?.ticket?.url??`outcome \`${key}\``} (Crucible intake ${id})._`;
    const found=await tracker.findByBodyMarker(marker,recordedAt);
    if(!found.ok)return {failed:found.reason};
    if(found.value)return {url:found.value.url};
    const findings=remainder.findings?.map(({id,summary,acceptance})=>`- ${id}: ${summary}\n  Acceptance: ${acceptance}`);
    const created=await tracker.create({title:firstSentence(remainder.outcome),acceptance:remainder.acceptance,body:[remainder.outcome,
      ...(findings?.length?['## Open review findings\n'+findings.join('\n')]:[]),
      acceptanceSection(remainder.acceptance),'## Delivery',marker].join('\n\n')});
    return created.ok?{url:created.value.url}:{failed:created.reason};
  }catch(error){return {failed:String(error)};}
}
