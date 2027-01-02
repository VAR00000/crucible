import {redactCredentials} from '../platform/report-output.ts';
import {acceptanceHash} from '../checks/acceptance-checklist.ts';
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
import {blockedComment,type BlockedQuestion,type BlockedWay} from './blocked-comment.ts';
import {runningQuestion} from '../state/planning-question.ts';
import {waitsUnstarted} from './intake-workflow.ts';
import {undeliveredOutcomes} from './final-review.ts';
import {prototypeDelivery} from '../project/prototype-delivery.ts';
import {expiredOwnerResponse} from '../contracts/owner-hold.ts';
import {narrowedTicket,type DecisionRecord,type NarrowedTicket,type Remainder} from '../checks/orchestrator-triage.ts';
import {acceptanceSection,checklist,existingOutcomeTicket,openTracker,projectTracker,rerunOutcomeRef,ticketAcceptanceRegistration,ticketIdentity,confirmedTicketRef,
  type AcceptanceItem,type TicketRef,type Tracker,type TrackerOptions} from '../project/tracker.ts';
import {stateLocation} from '../platform/path-identity.ts';
import {decisionsAt,retainedTicketVerdict,ticketCriteriaMatchCommit,ticketVerdictInGoal} from './ticket-verdict.ts';
import type {TicketCriterionEvidence} from '../contracts/ticket-need.ts';
import type {CiReceipt} from '../checks/ci-check.ts';
import {ciEvidenceText} from '../checks/remote-ci.ts';
import type {GoalOutcomeReceipt} from './assignment-result.ts';
import {pullRequestView} from '../contracts/pull-request.ts';
import {choiceText,joinChoices,type Choice} from '../contracts/choices.ts';
import {endsOf,shareAtDelivery,shareTickets,teamBranch,waitingFor,type Waits} from './shared-work.ts';
import {boundTicketIdentity,openUntilShared,requestedOutcome,waitsToBeShared,type TicketOwner,type TicketSettlement,type TicketBinding,type TicketBoard,type TicketMarkKind} from '../contracts/ticket-binding.ts';
import {assertContinuationScope} from './continuation-scope.ts';
export type {TicketSettlement,TicketBinding} from '../contracts/ticket-binding.ts';

export function ticketCloseFailure(binding:TicketBinding|undefined):string|undefined{
  const settlement=binding?.settlement;
  if(settlement&&!settlement.pending&&!settlement.closed&&['Delivered','Superseded','CloseFailed'].includes(settlement.outcome))return settlement.error;
}
/** The failure that a ticket still shows while Crucible tries to close it once more. */
export function shownCloseFailure(binding:TicketBinding|undefined):string|undefined{
  const settlement=binding?.settlement;
  return ticketCloseFailure(settlement?.pending&&settlement.closeRetry?{...binding!,settlement:{...settlement,pending:undefined}}:binding);
}
/** Delivered, and its tracker knows that it stays open until the team has the work. A close that failed then is tried again by itself. */
const toldToWait=(binding:TicketBinding):boolean=>openUntilShared(binding)&&!binding.settlement!.pending&&!binding.settlement!.closeRetry;
/** The tracker did not confirm the end of this ticket: a close or a comment that failed, or one that was interrupted. */
export function unconfirmedEnd(binding:TicketBinding):boolean{
  if(toldToWait(binding))return false;
  return !!(binding.settlement?.pending||binding.settlement?.closeRetry||ticketCloseFailure(binding));
}
type DeliveredTicket={outcome:'Delivered';commit?:string;deliveredCommits?:string[];verifiedCandidate?:string;evidenceDirectory?:string;met?:boolean[];notes?:string[];acceptance?:string[];decisions?:DecisionRecord[];
  /** What the Developer chose without asking. */choices?:Choice[];alreadySatisfied?:true;/** The target had it already when the work came to it. */unchanged?:true;checks?:string[];criteria?:TicketCriterionEvidence[];
  /** Positions (from 1) in `acceptance` that the Verifier says an amendment changed; absent when it was not asked. */amended?:number[];
  /** The tickets that did the work of the item a request named, one line each (#1238). */tickets?:string[]};
/** `met` is the Verifier's per-criterion result in acceptance order. */
export type TicketResult=DeliveredTicket|{outcome:'Superseded';replacement:string;reason:string;met?:never}|{outcome:'Blocked'|'Cancelled';reason:string;met?:boolean[];
  /** A ticket that never started because these tickets (labels) were stopped: nothing is wrong with it. */
  waitsFor?:string[];/** The owner cancelled every one of them (#1246). */waitsForCancelled?:true;ownerHoldExpired?:true;missing?:string[]};
interface Options {env?:NodeJS.ProcessEnv}
interface OpenOptions extends Options {/** Why `claimPlanTickets` could not assign a ticket, by URL. */ unassigned?:Record<string,string>}
interface SettlementOptions extends Options {capturedProject?:Project;canSettle?:()=>boolean;satisfactionAction?:'observe'|'close';failedClose?:'retry'|'replace';
  /** The goals that delivered a requested item, where that is not only its own. */
  goals?:string[];
  /** Hears why a settlement stopped halfway. The next status read tries it again, so nothing else reports it. */
  interrupted?:(reason:string)=>void}

/** What a ticket records when the goal's tracker binding failed: the full text and its fix are reported once in the goal notice and by crucible setup status. */
const bindingFailure='The tracker binding failed for this goal, so the ticket stays local. The notice on the goal and crucible setup status give the cause and the fix.';
const noTracker='No tracker is configured or inferable from the origin remote; the brief stays local.';
const project=(store:FactoryStore,intake:Intake):Project=>goalProject(store,intake);
export function trackerFor(store:FactoryStore,intake:Intake,options:Options,calls:TrackerOptions={}):Tracker|undefined{
  const selected=project(store,intake);
  return openTracker(projectTracker(selected),selected.repo,options.env??process.env,calls);
}
const acceptsChecklist=(tracker:Tracker,binding:TicketBinding)=>tracker.config.type==='github'||!!(binding.created&&binding.acceptanceHash);
const writtenAcceptance=(binding:TicketBinding)=>binding.created?{writtenHash:binding.acceptanceHash,writtenOffset:binding.acceptanceOffset}:{};

/** The text of a ticket without its ticks and line layout, which change without a change of what it asks. */
const descriptionHash=(body:string)=>acceptanceHash(body.replace(/^(\s*[-*] \[)[xX]\]/gm,'$1 ]').replace(/\s+/g,' ').trim());
const descriptionChanged='The description was changed after the work started. This delivery follows the earlier text.';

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

const bindingOf=(store:FactoryStore,id:string,key:string)=>key===requestedOutcome?store.requestedTicket(id):store.tickets(id).find(item=>item.outcome===key);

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
  const marked=(ends:string)=>`_Crucible intake ${intake.id}, outcome \`${item.key}\`. The factory comments the delivering commit and closes this ticket when the outcome is delivered${ends}._`;
  const marker=marked(', or once its pull request is merged where there is one');
  // Before 1.8.5 the line said nothing of a pull request.
  return {markers:[marker,marked('')],acceptanceOffset:prefix.length,body:prefix+[acceptanceSection(item.acceptance),'## Delivery',
    ...(item.changesDecision?.length?[`Changes recorded architecture decision: invariant ${item.changesDecision.map(index=>ruleLabel(intake,index)).join(', ')}. The delivery updates ARCHITECTURE.md or its decision record.`]:[]),
    ...(item.prototype?[prototypeDelivery]:[]),
    ...(dependencies.length?[dependencies.map(url=>`Depends on: ${url}`).join('\n')]:[]),
    marker].join('\n\n')};
}

/**
 * Binds each outcome of a settled goal to a ticket before dispatch: an existing ticket the human named, a read issue source,
 * or a new one. Never throws; an unavailable tracker is recorded and reported once in `notice`.
 */
export async function openTickets(store:FactoryStore,id:string,options:OpenOptions={}):Promise<{tickets:TicketBinding[];notice?:string}>{
  const failures:string[]=[],unassigned=new Map<string,string>();
  /** Set by a failure of the binding itself: the remaining tickets of the goal are not attempted and only point to the one report. */
  let bindingFailed=false;
  try{
    const intake=store.intake(id);
    if(!intake.brief)return {tickets:store.tickets(id)};
    assertContinuationScope(store,intake);
    let tracker:Tracker|undefined|null=null,parent:TicketRef|undefined|null=null;
    for(const item of outcomes(intake)){
      const title=withoutCaseBlocks(item.ticket?.title??'').trim()||firstSentence(withoutCaseBlocks(item.outcome));
      const previous=store.tickets(id).find(ticket=>ticket.outcome===item.key);
      if(previous&&!previous.pending)continue;
      using writer=ticketWriter(store,id,item.key,previous?.owner);
      if(!writer)continue;
      const claimedAt=previous?.claimedAt??'1970-01-01T00:00:00Z',since=previous?.claimedAt??new Date().toISOString();
      if(previous?!store.reclaimTicket(previous,writer.owner)
        :!store.claimTicket({intake:id,outcome:item.key,title,pending:true,owner:writer.owner,claimedAt:since}))continue;
      tracker??=trackerFor(store,intake,options);
      if(parent===null)parent=tracker&&await requestedParent(store,intake,tracker);
      const binding:TicketBinding={intake:id,outcome:item.key,title,claimedAt:since};
      const existing=tracker&&existingOutcomeTicket(intake,item,tracker);
      if(!tracker)binding.reason=noTracker;
      else if(existing){
        const ref=tracker.parseRef(existing);
        if(ref){
          // An existing ticket keeps its own title; the outcome text is only the fallback when it cannot be read.
          const read=await tracker.read(ref).catch(()=>undefined);
          Object.assign(binding,{ticket:ref,created:false,unassigned:options.unassigned?.[ref.url],...(read?.ok&&read.value.title.trim()?{title:read.value.title.trim()}:{}),
            ...(read?.ok?{descriptionHash:descriptionHash(read.value.body)}:{})});
          if(parent)await tracker.adopt(parent,ref);
        }
        else binding.reason=`The named ticket ${JSON.stringify(existing)} is not a ${tracker.config.type} issue or work item.`;
      }else{
        const linked=item.dependencies.map(key=>store.tickets(id).find(other=>other.outcome===key)?.ticket?.url).filter((url):url is string=>!!url);
        const [outcome,...criteria]=omitCaseBlocks([item.outcome,...item.acceptance]);
        const acceptance=criteria.filter(text=>text.trim());
        const {body,markers,acceptanceOffset}=ticketBody(intake,{...item,outcome:outcome!,acceptance},linked);
        if(bindingFailed){binding.reason=bindingFailure;store.saveTicket(binding);continue;}
        let found:Awaited<ReturnType<Tracker['findByBodyMarker']>>|undefined;
        for(const marker of previous?markers:[])if(!found||found.ok&&!found.value)found=await tracker.findByBodyMarker(marker,claimedAt);
        if(found&&!found.ok){failures.push(found.reason);continue;}
        const created=found?.value?{ok:true as const,value:{...found.value,...ticketAcceptanceRegistration(tracker,body,acceptance,acceptanceOffset)}}
          :await tracker.create({title,body,acceptanceOffset,acceptance,dependsOn:linked,...(parent?{parent}:{})});
        if(found?.value&&parent)await tracker.adopt(parent,found.value);
        if(created.ok){
          const {acceptanceHash,acceptanceOffset,body:filed,...ticket}=created.value;
          Object.assign(binding,{ticket,created:true,acceptanceHash,acceptanceOffset,...(filed===undefined?{}:{descriptionHash:descriptionHash(filed)})});
        }
        else if(created.binding){bindingFailed=true;binding.reason=bindingFailure;failures.push(created.reason);}
        else{binding.reason=created.reason;failures.push(created.reason);}
      }
      store.saveTicket(binding);
      if(binding.created&&binding.ticket){
        const claim=await tracker!.claim(binding.ticket);
        // GitHub leaves a ticket to whoever else was assigned to it in the same moment, such as by a repository's own automation.
        const why=!claim.ok?claim.reason:claim.value.takenBy&&`${claim.value.takenBy.join(' and ')} was assigned to it in the same moment, so Crucible left it to them.`;
        if(why){
          store.saveTicket({...binding,unassigned:why});
          if(!unassigned.has(why))unassigned.set(why,unclaimed(binding.ticket,why));
        }
      }
    }
    const unsaid=await announceRequestedItem(store,intake,options);
    if(unsaid)unassigned.set(unsaid,unsaid);
  }catch(error){failures.push(String(error));}
  const reasons=[...new Set(failures)];
  const notices=[...(reasons.length?[`No ticket was created: ${reasons.join(' ')} The brief stays local and delivery continues.`]:[]),...unassigned.values()];
  return {tickets:store.tickets(id),...(notices.length?{notice:notices.join(' ')}:{})};
}

/** The goal whose requested item this later goal works for: it goes on with that goal's planning, or runs one of its tickets again. */
function requestedOrigin(store:FactoryStore,intake:Intake):string|undefined{
  const parent=intake.continuationOf&&store.requestedTicket(intake.continuationOf);
  if(parent)return parent.requestedBy??parent.intake;
  const urls=new Set(store.tickets(intake.id).flatMap(item=>item.ticket?.url??[]));
  return store.intakes(intake.project).findLast(goal=>goal.id!==intake.id&&goal.requestedIssue&&store.requestedTicket(goal.id)?.settlement?.closed===false&&
    store.tickets(goal.id).some(item=>item.ticket&&urls.has(item.ticket.url)))?.id;
}

/** The item the request named, when no outcome of the goal is bound to it: the goal's tickets are its parts (#1238). */
async function requestedParent(store:FactoryStore,intake:Intake,tracker:Tracker):Promise<TicketRef|undefined>{
  const item=intake.requestedIssue??(intake.continuationOf?store.requestedTicket(requestedOrigin(store,intake)??'')?.ticket:undefined);
  if(item?.tracker!==tracker.config.type)return;
  const confirmed=async(value:string|undefined)=>{const ref=value?tracker.parseRef(value):undefined;return ref&&confirmedTicketRef(tracker,ref);};
  const requested=await confirmed(item.url);
  if(!requested)return;
  for(const item of outcomes(intake)){
    const bound=await confirmed(existingOutcomeTicket(intake,item,tracker));
    if(bound&&ticketIdentity(tracker,bound)===ticketIdentity(tracker,requested))return;
  }
  return requested;
}

const ticketLine=({ticket,title}:TicketBinding)=>'- '+(ticket?ticketLabel(ticket)+' ':'')+title;

/** Says once on the requested item which tickets work on it, and keeps the item to settle it with the goal. A failure is returned as a notice. */
async function announceRequestedItem(store:FactoryStore,intake:Intake,options:Options):Promise<string|undefined>{
  const {id}=intake,tickets=store.tickets(id);
  if(tickets.some(item=>item.pending)||store.requestedTicket(id)?.answerableNotice)return;
  const origin=intake.requestedIssue?undefined:requestedOrigin(store,intake);
  if(origin)store.claimTicket({intake:id,outcome:requestedOutcome,title:'Requested item',requestedBy:origin});
  if(!intake.requestedIssue?.tracker&&!(origin&&intake.continuationOf))return;
  const tracker=trackerFor(store,intake,options),ref=tracker&&await requestedParent(store,intake,tracker);
  if(!tracker||!ref)return;
  const read=origin?undefined:await tracker.read(ref).catch(()=>undefined);
  if(!origin){
    const item:TicketBinding={intake:id,outcome:requestedOutcome,title:read?.ok&&read.value.title.trim()||'Requested item',ticket:ref,created:false,claimedAt:new Date().toISOString(),
      ...(read?.ok?{descriptionHash:descriptionHash(read.value.body)}:{})};
    if(!store.claimTicket(item)&&store.requestedTicket(id)?.pending)store.saveTicket(item);
  }
  if(!store.claimTicketNotice(id,requestedOutcome,'started'))return;
  const posted=await tracker.comment(ref,`Crucible works on this with ${tickets.length===1?'this ticket':'these tickets'}:\n\n${tickets.map(ticketLine).join('\n')}\n\nCrucible closes this item when the whole request is delivered, or once its pull request is merged where there is one.`)
    .catch((error:unknown)=>({ok:false as const,reason:String(error)}));
  if(posted.ok)return;
  store.releaseTicketNotice(id,requestedOutcome,'started');
  return `Crucible could not comment on ${ticketLabel(ref)}: ${posted.reason} Delivery continues.`;
}

/** An open request that works on a ticket another one asks for. */
export interface TicketHolder {goal:Intake;ticket:TicketRef}
const boundIdentity=(tracker:Tracker,ref:TicketRef)=>ticketIdentity(tracker,ref)??boundTicketIdentity(ref);
/**
 * The open request, in any project of this Crucible, that still works on one of these tickets. `running` asks the workflow of a started
 * goal. `reserve` are the bindings to note in the same step when nobody has one.
 */
async function ticketHolder(store:FactoryStore,tracker:Tracker,refs:TicketRef[],running:(goal:string)=>Promise<boolean>,free:ReadonlySet<string>,
  reserve:TicketBinding[]=[]):Promise<TicketHolder|undefined>{
  const wanted=new Set(refs.flatMap(ref=>boundIdentity(tracker,ref)??[])),ended=new Set(free);
  if(!wanted.size)return;
  for(;;){
    const held=store.reserveTickets(reserve,item=>!ended.has(item.intake)&&wanted.has(boundIdentity(tracker,item.ticket!)??''));
    if(!held)return;
    const goal=store.intake(held.intake);
    // A goal whose end the ticket never heard of holds nothing.
    if(goal.temporalAdmission?await running(goal.id):waitsUnstarted(goal))return {goal,ticket:held.ticket!};
    ended.add(held.intake);
  }
}

/**
 * The other open request that works on a ticket of this plan. A plan never takes it over: two goals would build the same ticket and
 * meet on the target (portal fault 142). With `reserve` the plan's existing tickets are noted as its own in the same step. A request that
 * runs a stopped ticket again, or goes on with another goal's plan, may take that goal's tickets.
 */
export async function planTicketHolder(store:FactoryStore,intake:Intake,running:(goal:string)=>Promise<boolean>,{reserve=false,...options}:Options&{reserve?:boolean}={}):Promise<TicketHolder|undefined>{
  const tracker=intake.brief&&trackerFor(store,intake,options);
  if(!tracker)return;
  const free=new Set([intake.id,intake.retryFrom?.intake,intake.continuedDependantsOf,intake.automaticRecovery?.intake].filter(id=>id!==undefined));
  for(let parent=intake.continuationOf;parent&&!free.has(parent);parent=store.intake(parent).continuationOf)free.add(parent);
  const refs:TicketRef[]=[],own:TicketBinding[]=[],claimedAt=new Date().toISOString();
  const confirmed=async(url:string|undefined)=>{const ref=url?tracker.parseRef(url):undefined;return ref&&(await confirmedTicketRef(tracker,ref)??ref);};
  for(const item of outcomes(intake)){
    const ref=await confirmed(existingOutcomeTicket(intake,item,tracker));
    if(!ref)continue;
    refs.push(ref);
    own.push({intake:intake.id,outcome:item.key,title:item.ticket?.title?.trim()||firstSentence(withoutCaseBlocks(item.outcome)),pending:true,ticket:ref,claimedAt});
  }
  for(const item of store.tickets(intake.id))if(item.ticket)refs.push(item.ticket);
  const parent=await requestedParent(store,intake,tracker);
  if(parent){refs.push(parent);if(intake.requestedIssue)own.push({intake:intake.id,outcome:requestedOutcome,title:'Requested item',pending:true,ticket:parent});}
  return ticketHolder(store,tracker,refs,running,free,reserve?own:[]);
}

// The ticket a request opens with ("AB#12: ...", "Please build #12", a link). One named later in the text can be only a mention.
const opensWith=/^(?:please\s+|now\s+)*(?:(?:do|build|implement|deliver|fix|finish|continue|start|take|retry|work\s+on|go\s+on\s+with)\s+)?(?:the\s+)?(?:existing\s+)?(?:(?:ticket|issue|work\s+item)\s+(\d+)\b|(?:(?:ticket|issue|work\s+item|bug|task|story)\s+)?(https:\/\/[^\s<>"']+|(?:AB)?#\d+))/i;
/** The open request that already has the ticket a new one names: as its item (`--issue`), or as the first thing it says. */
export async function requestTicketHolder(store:FactoryStore,selected:Project,text:string,issue:string|undefined,running:(goal:string)=>Promise<boolean>,
  {env}:Options={}):Promise<TicketHolder|undefined>{
  const tracker=openTracker(projectTracker(selected),selected.repo,env??process.env);
  if(!tracker)return;
  const named=(words:string)=>{
    const match=opensWith.exec(words.trim().replace(/^project:[^\n]*\n\s*/i,''));
    const ref=match&&tracker.parseRef((match[1]??match[2]!).replace(/[\]),.:;!?]+$/,''));
    return ref?[ref]:[];
  };
  const parsed=(url:string|undefined)=>{const ref=url?tracker.parseRef(url):undefined;return ref?[ref]:[];};
  const refs=[...parsed(issue),...named(text)];
  const holder=refs.length?await ticketHolder(store,tracker,refs,running,new Set()):undefined;
  if(holder||!refs.length)return holder;
  // One that is still being planned has no ticket of its own yet, only the item it was asked for.
  const wanted=new Set(refs.map(ref=>boundIdentity(tracker,ref)));
  for(const goal of store.intakes().reverse()){
    if(goal.temporalAdmission||!waitsUnstarted(goal))continue;
    const own=goalProject(store,goal);
    if(!isDeepStrictEqual(projectTracker(own),tracker.config))continue;
    const planned=(goal.plan??(goal.brief?[goal.brief]:[])).flatMap(item=>parsed(item.ticket?.ref));
    const item=[...parsed(goal.requestedIssue?.url),...planned,...named(goal.messages.find(message=>message.role==='user')?.content??'')]
      .find(ref=>wanted.has(boundIdentity(tracker,ref)));
    if(item)return {goal,ticket:item};
  }
}

/** A ticket that other people have. */
interface TakenTicket {url:string;label:string;holders:string[]}
const unclaimed=(ref:TicketRef,reason:string)=>`Crucible could not assign ${ticketLabel(ref)} to you: ${reason} Delivery continues.`;
export const ticketLabel=(ref:TicketRef)=>(ref.tracker==='github'?'#':'AB#')+ref.id;

/**
 * Assigns the existing tickets of a plan to the signed-in account before the plan starts, so a teammate's Crucible does not start
 * them too (#1113). When someone has one, `taken` names them and nothing is assigned; `known` are the people the owner was told
 * about before starting anyway. An issue the request named counts also when the plan only links it, and so do tickets an earlier goal handed on. A tracker failure is a notice.
 */
export async function claimPlanTickets(store:FactoryStore,intake:Intake,known:Record<string,string[]>={},options:Options={}):Promise<{taken:TakenTicket[];notice?:string;unassigned?:Record<string,string>}>{
  const taken:TakenTicket[]=[],failures=new Map<string,string>(),free:TicketRef[]=[],unassigned:Record<string,string>={};
  /** Keeps with each binding of the ticket why it is not assigned, or forgets that. `openTickets` binds what has none yet. */
  const noted=(ref:TicketRef,reason?:string)=>{
    for(const binding of store.tickets(intake.id))if(binding.ticket?.url===ref.url&&!binding.pending&&binding.unassigned!==reason)
      store.saveTicket({...binding,unassigned:reason});
  };
  const failed=(ref:TicketRef,reason:string)=>{
    if(!failures.has(reason))failures.set(reason,unclaimed(ref,reason));
    unassigned[ref.url]=reason;noted(ref,reason);
  };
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
      if(mine){noted(ref);continue;}
      if(others.some(name=>!known[ref.url]?.includes(name)))take(ref,others);
      // A work item has one assignee: started anyway, it stays with the person who has it.
      else if(!others.length||ref.tracker==='github')free.push(ref);
    }
    if(!taken.length)for(const ref of free){
      const claim=await tracker.claim(ref,known[ref.url]);
      if(!claim.ok)failed(ref,claim.reason);
      else if(claim.value.takenBy)take(ref,claim.value.takenBy);
      else noted(ref);
    }
  }catch(error){failures.set('',`Crucible could not assign the tickets of this plan to you: ${String(error)} Delivery continues.`);}
  return {taken,...(failures.size?{notice:[...failures.values()].join(' ')}:{}),...(Object.keys(unassigned).length?{unassigned}:{})};
}

/** The question a plan returns with when other people have its tickets. */
export const takenTicketsQuestion=(taken:TakenTicket[])=>'Plan settled, but it has not started: '+
  taken.map(({label,holders})=>`${label} is assigned to ${holders.join(' and ')}`).join(', ')+
  ', who may already be working on it. Start it anyway, or discard the plan.';

/** What the human and the Orchestrator see of a binding. */
export const ticketView=(item:TicketBinding)=>({outcome:item.outcome,title:item.title,...(item.ticket?{url:item.ticket.url,created:item.created}:{local:item.reason}),
  ...(item.unassigned?{unassigned:item.unassigned}:{}),
  ...(item.settlement?{settled:item.settlement.outcome,closed:item.settlement.closed,...(item.settlement.descriptionChanged?{note:descriptionChanged}:{}),...(item.settlement.replacement?{replacement:item.settlement.replacement}:{}),
    ...(item.settlement.error?{error:item.settlement.error}:{})}:{}),
  ...(item.board?.error?{boardError:item.board.error}:{})});

const repeatedNote=(items:string[])=>`Crucible skipped repeated acceptance items (${items.join(', ')}).`;

function acceptanceText(items:AcceptanceItem[],listed:boolean,changed:string[],notice?:string,repeated?:string[]):string{
  return (notice?'\n\n'+notice:'')+(repeated?.length?'\n\n'+repeatedNote(repeated):'')+
    (listed&&items.length?`\n\nAcceptance, as the independent review confirmed it:\n${checklist(items)}`:'')+
    (changed.length?`\n\nAcceptance affected by scope changes:\n${changed.map(note=>`- ${note}`).join('\n')}`:'');
}

/** A reason that fits into a sentence of a comment, or nothing: a comment never ends inside a sentence, and the ticket itself says the rest. */
const wholeReason=(text:string)=>{const said=shortReason(text).replace(/\.$/,'');return said.endsWith('…')?'':said;};

function settlementText(result:TicketResult,target:string,items:AcceptanceItem[],listed:boolean,changed:string[],notice?:string,repeated?:string[],open=''):string{
  if(result.outcome==='Superseded')return `The owner confirmed this ticket was superseded by ${result.replacement}.\n\n${result.reason}`;
  if(result.outcome==='Delivered'){
    const criteria=omitCaseBlocks(result.acceptance??[]);
    const narrowed=narrowedTicket(result.decisions?.findLast(decision=>decision.kind==='narrow'&&decision.status==='active'&&decision.narrowing));
    const how=result.alreadySatisfied||result.unchanged?'Already satisfied and verified by Crucible':'Delivered by Crucible';
    return `${how}${result.commit?` in commit ${result.commit}`:''} on \`${target}\`.${result.unchanged?' Nothing had to change.':''}${open&&`\n\n${open}`}`+
    (result.tickets?.length?`\n\nThe tickets of this item:\n${result.tickets.join('\n')}`:'')+
    (narrowed?`\n\nNarrowed to ${narrowed.title}. ${narrowed.loss}\nFollow-up: ${narrowed.followUp.url}`:'')+
    // What somebody may want to act on comes first, and the record of the proof after it.
    (result.choices?.length?`\n\nChosen for you, without asking. Nothing to do if they are fine; a new request changes one:\n${result.choices.map(choice=>`- ${choiceText(choice)}`).join('\n')}`:'')+
    acceptanceText(items,listed,changed,notice,repeated)+
    (result.notes?.length?`\n\nWarnings (not blocking):\n${result.notes.map(note=>`- ${note}`).join('\n')}`:'')+
    (result.criteria?.length?'\n\nIndependent evidence per criterion:\n'+result.criteria.flatMap(({path,note},index)=>criteria[index]?.trim()?[
      `- ${criteria[index]} (${path}) — ${note}`]:[]).join('\n'):'')+
    (result.checks?.length?`\n\nRequired checks passed:\n${result.checks.map(name=>`- ${name}`).join('\n')}`:'');
  }
  const unmet=result.met?items.filter(item=>!item.met).map(item=>item.text):[];
  const missing=unmet.length?`\n\nNot met in the last review:\n${unmet.map(text=>`- ${text}`).join('\n')}`:'';
  if(result.outcome==='Blocked'&&result.waitsFor?.length&&result.waitsForCancelled)
    return `Not started: this ticket waits for ${result.waitsFor.join(' and ')}, which ${result.waitsFor.length>1?'were':'was'} cancelled. Nothing is wrong with this ticket; it stays open. The owner can have Crucible build it without ${result.waitsFor.join(' and ')}.`;
  if(result.outcome==='Blocked'&&result.waitsFor?.length)
    return `Not started: this ticket waits for ${result.waitsFor.join(' and ')}, which Crucible stopped${wholeReason(result.reason)?` (${wholeReason(result.reason)})`:''}. Nothing is wrong with this ticket; it stays open.`;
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
  let amended=false;
  if(supplied){
    const recorded=new Set([...bootstrapAcceptance(selected,acceptance),...effective,...decisions.map(decision=>decision.text)]);
    amended=supplied.some(line=>!recorded.has(line));
    // The review said which criteria the amendment changed: only those stay open (#1244).
    if(amended&&delivered?.amended&&delivered.met?.length===supplied.length){
      for(const position of delivered.amended)changed.set(supplied[position-1]!,'an owner amendment');
      amended=false;
    }
  }
  const positions=supplied&&delivered?.met?.length===supplied.length?supplied
    :(!supplied||supplied.every((line,index)=>index<acceptance.length?line===acceptance[index]:decisions.some(decision=>decision.text===line)))&&
      delivered?.met?.length===effective.length?effective:undefined;
  const aligned=positions?.length===acceptance.length&&positions.every((line,index)=>line===acceptance[index]);
  const reviewed=acceptance.map((text,index)=>{
    const position=aligned?index:positions?.indexOf(text)??-1;
    // Without the review's word on which criteria an owner's amendment changed, none is ticked and one sentence says why (#1249).
    return {text,met:!amended&&!changed.has(text)&&(delivered
      ?position>=0&&(aligned||position===positions!.lastIndexOf(text))&&result.met?.[position]===true:result.met?.[index]===true)};
  });
  const names=omitCaseBlocks(acceptance);
  const tagged=new Set(planned?.factoryObligations??[]);
  const published=reviewed.flatMap((item,index)=>names[index]?.trim()?[{
    review:{...item,text:names[index]!},
    checklist:delivered&&!amended&&!changed.has(item.text)&&tagged.has(index)
      ?{text:names[index]!+' (done by Crucible at delivery)',met:true}:{...item,text:names[index]!},
  }]:[]);
  return {reviewed:published.map(item=>item.review),items:published.map(item=>item.checklist),verified:!!delivered?.met?.length&&!!positions,amended,
    changed:acceptance.flatMap((text,index)=>changed.has(text)&&names[index]?.trim()?[
      `${names[index]} — changed or dropped by ${changed.get(text)}.`]:[])};
}

/** Record the outcome on its tracker ticket once. Delivered and superseded tickets can close. */
export async function settleTicket(store:FactoryStore,id:string,key:string,result:TicketResult,options:SettlementOptions={}):Promise<TicketBinding|undefined>{
  const before=bindingOf(store,id,key)?.settlement;
  const settled=await settleTicketBinding(store,id,key,result,options);
  if(key===requestedOutcome)return settled;
  if(settled?.settlement?.outcome==='Delivered'&&!(before?.outcome==='Delivered'&&!before.pending)){
    await recordDelivery(store,id,settled.settlement,options);
  }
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
    const binding=bindingOf(store,id,key),requested=key===requestedOutcome;
    if(!binding||binding.pending||toldToWait(binding))return binding;
    const previous=binding.settlement;
    // A later goal can deliver what this one left open, so the item a request named can still be closed (#1238).
    const completed=requested&&!previous?.pending&&!!previous&&['Blocked','Cancelled'].includes(previous.outcome)&&result.outcome==='Delivered';
    if(previous&&!completed&&(previous.pending?previous.outcome!==result.outcome
      :options.failedClose==='retry'?!previous.closeRetry||previous.outcome!==result.outcome&&previous.outcome!=='CloseFailed'
      // A cancelled goal never takes back a delivery whose close failed.
      :!ticketCloseFailure(binding)||!options.failedClose&&(result.outcome!=='Cancelled'||previous.outcome==='Delivered')))return binding;
    const retry=options.failedClose==='retry'||previous?.pending?previous?.closeRetry:undefined;
    const at=new Date().toISOString();
    const reason=result.outcome==='Delivered'?undefined:result.reason;
    const {commit,deliveredCommits,verifiedCandidate,evidenceDirectory,alreadySatisfied,unchanged,checks}=result.outcome==='Delivered'?result:{};
    // A settlement that a crash interrupted is finished from the receipts, which don't carry the choices.
    const choices=result.outcome==='Delivered'?result.choices??previous?.choices:undefined;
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
      ...(choices?.length?{choices}:{}),
      ...(retry&&previous?.openBoxes?{openBoxes:previous.openBoxes}:{}),
      // A later try to close the ticket keeps who cancelled it and why.
      ...(result.outcome==='Cancelled'&&previous?.by?{by:previous.by,...previous.why?{why:previous.why}:{}}:{}),
      ...(alreadySatisfied?{alreadySatisfied}:{}),...(unchanged?{unchanged}:{}),...(checks?.length?{checks}:{}),
      ...('missing' in result&&result.missing?{missing:result.missing}:{}),
      ...(result.outcome==='Superseded'?{replacement:result.replacement}:{})};
    if(result.outcome==='Delivered')Object.assign(settlement,await shareAtDelivery(store,binding,selected,settlement,{goals:options.goals,
      earlier:previous&&(retry||previous.pending)&&(previous.outcome==='Delivered'||previous.outcome==='CloseFailed')?previous:undefined}));
    const {reviewed,items,verified,amended,changed}=acceptanceItems(intake,key,result,selected);
    const checkNotes=binding.checkSuggestions?.length?'\n\nSuggested checks:\n'+binding.checkSuggestions.map(note=>'- '+note).join('\n'):'';
    if(options.satisfactionAction==='observe'){
      if(!externalSatisfaction||!tracker||!ref)return;
      // Claim before posting. A lost acknowledgement must not cause another evidence comment.
      if(store.claimTicketNotice(id,key,`satisfaction:${commit}`)){
        const text=withoutCaseBlocks(settlementText(result,selected.target,items,verified&&!amended,changed)+checkNotes);
        await tracker.comment(ref,text,()=>options.canSettle?.()===false?'The ticket check expired.':undefined).catch(()=>undefined);
      }
      return store.tickets(id).find(item=>item.outcome===key);
    }
    // Ticking the acceptance fails on a ticket that changes in the same moment.
    if(ref)await boardWrites.get(ref.url);
    using writer=ticketWriter(store,id,key,previous?.owner);
    // A new try keeps the last failure until it knows better, so the owner does not read "closed" for its duration.
    const lastFailure=retry&&previous?.error?{error:previous.error}:{};
    // Planning's choices are about the whole request: the first ticket that is delivered with a comment names them. Nothing may
    // wait between this look and the claim, because the tickets of a joint merge settle at the same time.
    const named=store.tickets(id).some(item=>item.outcome!==key&&item.ticket&&item.settlement?.outcome==='Delivered'&&!(item.settlement.alreadySatisfied&&item.created!==true));
    const planned=requested||named?undefined:intake.choices;
    if(!writer||!store.claimTicketSettlement(id,key,{...settlement,owner:writer.owner,...(retry?{closeRetry:retry,...lastFailure}:{})},previous))
      return bindingOf(store,id,key);
    if(!binding.ticket){store.finishTicketSettlement(id,key,at,settlement);return {...binding,settlement};}
    const marked=!retry&&!alreadySatisfied&&tracker&&ref&&acceptsChecklist(tracker,binding)&&verified&&reviewed.some(item=>item.met)
      ?await tracker.markAcceptance(ref,reviewed,writtenAcceptance(binding)).catch((error:unknown)=>({ok:false as const,
        reason:redactCredentials(error instanceof Error?error.message:String(error))})):undefined;
    if(!retry&&result.outcome==='Delivered'&&binding.descriptionHash&&tracker&&ref){
      const now=await tracker.read(ref).catch(()=>undefined);
      if(now?.ok&&descriptionHash(now.value.body)!==binding.descriptionHash)settlement.descriptionChanged=true;
    }
    const update=marked?.ok?marked.value:undefined;
    const notice=amended?'The owner changed this ticket during the work. The review confirmed the delivery against the change.'
      :result.outcome==='Delivered'&&!verified&&!requested?(result.met?.length
      ?"The final passing review's criteria could not be matched to the planned acceptance."
      :'The final passing review had no per-criterion results available.'):marked?.ok===false
      ?`Crucible could not tick the acceptance boxes: ${marked.reason}`:settlement.descriptionChanged?undefined:update?.conflict;
    // Only a list that Crucible wrote has boxes to explain.
    const unmet=verified&&!amended?items.filter(item=>!item.met&&!changed.some(line=>line.startsWith(item.text+' — '))&&!update?.repeated?.includes(item.text)).map(item=>item.text):[];
    if(result.outcome==='Delivered'&&!retry&&binding.acceptanceHash&&items.length&&(unmet.length||amended||!verified||marked?.ok===false||update?.conflict||update?.repeated?.length||changed.length))
      settlement.openBoxes=[settlement.descriptionChanged&&!notice?descriptionChanged:'',notice,update?.repeated?.length?repeatedNote(update.repeated):'',
        unmet.length?`The final review did not confirm: ${unmet.join('; ')}`:'',changed.length?`Acceptance affected by scope changes: ${changed.join(' ')}`:''].filter(Boolean).join(' ');
    const text=retry?retry.comment:externalSatisfaction?undefined:withoutCaseBlocks(settlementText(result.outcome==='Delivered'?{...result,choices:joinChoices(planned,choices)}:result,selected.target,items,verified&&!amended&&!update?.complete,changed,
      [settlement.descriptionChanged?descriptionChanged:'',notice].filter(Boolean).join('\n\n'),update?.repeated,!waitsToBeShared({settlement})?'':waitingFor(store,id,settlement.share!)==='pull-request'?staysOpen:untilPush(await teamBranch(selected.repo,selected,store.pullRequest(id))))+checkNotes);
    const closing=(result.outcome==='Delivered'||result.outcome==='Superseded')&&!settlement.share;
    const marker=`<!-- ${commentMarker} -->`;
    let comment=text===undefined?undefined:`${text}\n\n${marker}`;
    if(tracker&&ref&&text!==undefined){
      if(previous?.pending||retry){
        const found=await tracker.findCommentByBodyMarker(ref,marker,previous?.commentMarker?undefined:text);
        if(!found.ok){options.interrupted?.(found.reason);store.finishTicketSettlement(id,key,at,previous);return;}
        if(found.value)comment=undefined;
      }
      // Retain the exact comment before the tracker can see it, including any review evidence.
      store.finishTicketSettlement(id,key,at,{...settlement,owner:writer.owner,pending:true,closeRetry:{comment:text},...lastFailure});
    }
    const done=!tracker?{ok:false as const,reason:noTracker}
      :!ref?{ok:false as const,reason:'The ticket binding no longer matches its tracker identity.'}
      :!closing&&comment===undefined?{ok:true as const,value:undefined}
      :await (closing?tracker.close(ref,comment,verifyClosure):tracker.comment(ref,comment!)).catch((error:unknown)=>({ok:false as const,
        reason:error instanceof Error?error.message:String(error)}));
    if(settlementUnconfirmed){options.interrupted?.(done.ok?'The tracker could not confirm the closure.':done.reason);store.finishTicketSettlement(id,key,at,previous);return;}
    const error=done.ok?('commentWarning' in done&&typeof done.commentWarning==='string'?done.commentWarning:undefined):done.reason||'The tracker did not confirm the requested update.';
    const failedClose=!done.ok&&closing,unsaid=!done.ok&&!closing&&!!tracker;
    store.finishTicketSettlement(id,key,at,{...settlement,closed:done.ok&&closing,...(error?{error}:{}),
      ...(failedClose||unsaid?{closeRetry:{comment:text}}:{}),
      ...(failedClose&&(alreadySatisfied||result.outcome==='Superseded')?{outcome:'CloseFailed'}:{})});
    return bindingOf(store,id,key);
  }catch(error){options.interrupted?.(error instanceof Error?error.message:String(error));return bindingOf(store,id,key);}
}

/** Tells the item a request named how the goal of its tickets ended: delivered and closed as a whole, or stopped and left open (#1238). */
export async function settleRequestedItem(store:FactoryStore,id:string,goal:ObservedGoal,options:Options={}):Promise<void>{
  const item=store.requestedTicket(id),previous=item?.settlement;
  if(!item||(previous?!unconfirmedEnd(item):!finishedGoal(goal)))return;
  // Only a review that passed closes the item: one that is unavailable, blocked or out of time has no verdict at all. No review ran
  // when tickets were left over.
  const {aggregate}=goal,found=aggregate&&aggregate.pass!==true?[aggregate.finding,aggregate.reason,aggregate.findings?.[0]].find(text=>typeof text==='string')??'':undefined;
  const review=found?.startsWith(undeliveredOutcomes)?undefined:found;
  if(item.requestedBy){
    const passed=goal.status==='COMPLETED'&&review===undefined;
    store.saveTicket({...item,settlement:{outcome:passed?'Delivered':'Blocked',closed:false,at:new Date().toISOString()}},{unsettled:true});
    if(passed)await completeRequestedItems(store,item.requestedBy,options);
    return;
  }
  const receipts=goal.outcomeReceipts??[];
  const parts=store.tickets(id).map(binding=>({binding,receipt:receipts.find(entry=>entry.key===binding.outcome)}));
  const ended=({binding,receipt}:typeof parts[number])=>receipt?.status==='Delivered'||binding.settlement?.outcome==='Delivered'?'Delivered'
    :receipt?.status==='Superseded'||binding.settlement?.outcome==='Superseded'?'Superseded':undefined;
  const lines=parts.map(part=>ticketLine(part.binding)+(ended(part)==='Superseded'?` (replaced by ${part.receipt?.replacement??part.binding.settlement?.replacement})`
    :part.receipt?.narrowed?` (narrowed; the rest is ${part.receipt.narrowed.followUp.url})`:''));
  const open=parts.filter(part=>!ended(part)),left=open.map(part=>part.binding.outcome),missing=review===undefined?{missing:left}:{};
  const rest=previous?undefined:requestedRest(store,id).open;
  const name=({ticket,title}:TicketBinding)=>ticket?ticketLabel(ticket):title;
  const why=({binding,receipt}:typeof parts[number])=>receipt?.cancelled||receipt?.status==='Cancelled'||binding.settlement?.outcome==='Cancelled'?'cancelled'
    :wholeReason(binding.settlement?.reason??receipt?.waiting?.reason??receipt?.reason??'')||'not delivered';
  const result:TicketResult=previous?previous.outcome==='Blocked'||previous.outcome==='Cancelled'?{outcome:previous.outcome,reason:previous.reason!,missing:previous.missing}:{outcome:'Delivered',tickets:lines}
    :goal.status!=='COMPLETED'?{outcome:'Cancelled',reason:goal.status==='CANCELLED'?'the goal was cancelled':`the goal workflow ended ${goal.status}`,...(left.length?missing:{})}
    :open.length?{outcome:'Blocked',...missing,reason:`${open.length} of its ${parts.length} tickets ${open.length>1?'were':'was'} not delivered: ${open.map(part=>`${name(part.binding)} (${why(part)})`).join(', ')}`+(review===undefined?'':'. The review of the rest did not pass')}
    :review!==undefined?{outcome:'Blocked',reason:'the review of the whole goal did not pass'+(review&&wholeReason(review)?': '+wholeReason(review):'')}
    :rest?{outcome:'Blocked',...missing,reason:rest}
    :{outcome:'Delivered',tickets:lines};
  await settleTicket(store,id,requestedOutcome,result,{...options,...(previous&&!previous.pending?{failedClose:'retry' as const}:{})});
}

/** The linked goals that go on with a request's open planning question, and why that part is not finished yet. */
function requestedRest(store:FactoryStore,origin:string):{linked:Intake[];open?:string}{
  const source=store.intake(origin),goals=store.intakes(source.project).filter(goal=>!goal.dashboardDismissedAt);
  const linked:Intake[]=[],all=[source];
  let open:string|undefined;
  for(const goal of all){
    const next=goals.filter(item=>item.continuationOf===goal.id);
    linked.push(...next);all.push(...next);
    if(!next.length&&runningQuestion(goal))open??='its tickets are delivered, but a question about the rest of the request is still open';
  }
  if(linked.some(goal=>store.requestedTicket(goal.id)?.settlement?.outcome!=='Delivered'))open??='its tickets are delivered, but the rest of the request is not';
  return {linked,...(open?{open}:{})};
}

/**
 * Closes the items of stopped goals whose missing work later goals delivered. A goal counts once it ended and its own review passed.
 * The worker also asks at its start, because it can have died right after such an end. Never throws.
 */
export async function completeRequestedItems(store:FactoryStore,origin?:string,options:Options={}):Promise<void>{
  try{
    for(const {id,requestedIssue,project} of origin?[store.intake(origin)]:store.intakes()){
      const settlement=requestedIssue&&store.requestedTicket(id)?.settlement;
      if(!settlement?.missing||settlement.pending||settlement.outcome!=='Blocked'&&settlement.outcome!=='Cancelled')continue;
      const {missing}=settlement,{linked,open}=requestedRest(store,id);
      if(open)continue;
      const passed=store.intakes(project).filter(goal=>{const own=store.requestedTicket(goal.id);return own?.requestedBy===id&&own.settlement?.outcome==='Delivered';});
      const done=new Set(passed.flatMap(goal=>store.tickets(goal.id)).filter(item=>['Delivered','Superseded'].includes(item.settlement?.outcome??'')).map(item=>item.ticket?.url));
      const own=store.tickets(id),rest=linked.flatMap(goal=>store.tickets(goal.id));
      if([...own.filter(item=>missing.includes(item.outcome)),...rest].every(item=>item.ticket&&done.has(item.ticket.url)))
        await settleTicket(store,id,requestedOutcome,{outcome:'Delivered',tickets:[...own,...rest].map(ticketLine)},{...options,goals:[id,...passed.map(goal=>goal.id)]});
    }
  }catch{/* The item stays open; its tickets say what happened. */}
}

/** A goal status the factory observed (CLI status, Orchestrator context); settles what the delivery activity did not. */
export interface ObservedGoal {status:string;outcomeReceipts?:(Omit<GoalOutcomeReceipt,'status'>&{status:string})[];aggregate?:{pass?:boolean;finding?:string;status?:string;reason?:string;findings?:readonly unknown[]}}

function decisionsForDelivery(state:string,identity:string,at:string,narrowed:NarrowedTicket|undefined):DecisionRecord[]{
  return decisionsAt(state,identity,at).filter(decision=>decision.kind!=='narrow'||narrowed&&decision.remainder?.url===narrowed.followUp.url);
}

const finishedGoal=(goal:ObservedGoal)=>['COMPLETED','CANCELLED','FAILED','TERMINATED'].includes(goal.status);

export async function settleObservedDelivery(store:FactoryStore,id:string,receipt:Pick<GoalOutcomeReceipt,'key'|'evidenceDirectory'|'satisfaction'|'narrowed'|'deliveredCommit'|'deliveredCommits'|'verifiedCandidate'|'followUps'|'unchanged'>,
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
    ...(receipt.unchanged??binding.settlement?.unchanged?{unchanged:true as const}:{}),
    ...(receipt.followUps?.length?{notes:receipt.followUps}:{}),criteria:undefined,evidenceDirectory:receipt.evidenceDirectory,decisions},options);
}

export async function settleObservedTickets(store:FactoryStore,id:string,goal:ObservedGoal|undefined,options:Options={}):Promise<TicketBinding[]>{
  try{
    if(!goal)return store.tickets(id);
    const finished=finishedGoal(goal);
    // A ticket that ended is final, also while the goal works on others. One whose early close failed (CloseFailed) is still being built.
    const open=store.tickets(id).filter(item=>!item.pending&&(item.settlement?.pending||finished&&!item.settlement||
      unconfirmedEnd(item)&&(finished||item.settlement!.outcome!=='CloseFailed'&&!!item.settlement!.closeRetry)));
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
      if(previous&&!previous.pending&&previous.closeRetry&&(previous.outcome==='Blocked'||previous.outcome==='Cancelled')){
        await settleTicket(store,id,item.outcome,{outcome:previous.outcome,reason:previous.reason!},{...options,failedClose:'retry'});
        continue;
      }
      if(previous&&(previous.pending&&(previous.outcome==='Delivered'||previous.outcome==='Superseded')||
        !previous.pending&&(goal.status!=='CANCELLED'||previous.outcome==='Delivered')&&(previous.closeRetry||previous.outcome==='Superseded'))){
        const result:TicketResult=previous.replacement
          ?{outcome:'Superseded',replacement:previous.replacement,reason:previous.reason!}
          :{outcome:'Delivered',commit:previous.commit,deliveredCommits:previous.deliveredCommits,verifiedCandidate:previous.verifiedCandidate,
            evidenceDirectory:previous.evidenceDirectory,alreadySatisfied:previous.alreadySatisfied,unchanged:previous.unchanged,checks:previous.checks};
        if(await settleTicket(store,id,item.outcome,result,{...options,failedClose:previous.pending?undefined:previous.closeRetry?'retry':'replace'}))continue;
      }
      const roots=receipt?.status==='Blocked'?blockedRoots(receipts,item.outcome):[];
      const label=(key:string)=>{const ref=store.tickets(id).find(entry=>entry.outcome===key)?.ticket;return ref?ticketLabel(ref):key;};
      if(receipt?.status==='Delivered'&&!previous?.pending){
        await settleObservedDelivery(store,id,receipt,{...options,failedClose:'replace'});
        continue;
      }
      if(!previous?.pending&&(receipt?.status==='Superseded'||previous&&goal.status!=='CANCELLED'))continue;
      const result:TicketResult=receipt?.status==='Cancelled'||receipt?.cancelled?{outcome:'Cancelled',reason:receipt.reason??'the human cancelled it'}
        :roots.length?{outcome:'Blocked',waitsFor:roots.map(label),
          ...(roots.every(key=>receipts.some(entry=>entry.key===key&&(entry.cancelled||entry.status==='Cancelled')))?{waitsForCancelled:true as const}:{}),reason:shortReason(roots.map(key=>{const root=receipts.find(entry=>entry.key===key)!;return root.waiting?.reason??root.reason??'';}).join('; '))}
        :receipt?.status==='Blocked'?{outcome:'Blocked',reason:receipt.waiting?.reason??receipt.reason??goalReason??`it did not pass verification or delivery; details: crucible status --intake ${id} ${item.outcome}`,
          ...(receipt.waiting?.resumeCondition===expiredOwnerResponse?{ownerHoldExpired:true}:{})}
        :goal.status==='COMPLETED'?{outcome:'Blocked',reason:goalReason??`the goal ended without delivering it; details: crucible status --intake ${id}`}
        :{outcome:'Cancelled',reason:goal.status==='CANCELLED'?'the goal was cancelled':`the goal workflow ended ${goal.status}`};
      const resumed=previous?.pending&&(previous.outcome==='Blocked'||previous.outcome==='Cancelled')
        ?{...(result.outcome===previous.outcome?result:{}),outcome:previous.outcome,reason:previous.reason!}:result;
      await settleTicket(store,id,item.outcome,resumed,options);
    }catch{/* A ticket settlement must leave the other tickets eligible. */}
    await settleRequestedItem(store,id,goal,options);
  }catch{/* Ticket settlement never affects status reporting. */}
  return store.tickets(id);
}

/** A resumed Activity may see its claim again after the tracker accepted the comment. */
export async function announceBlockedTicket(store:FactoryStore,id:string,key:string,notice:string,reason:string,
  way?:BlockedWay,asked?:BlockedQuestion):Promise<void>{
  try{
    const binding=store.tickets(id).find(item=>item.outcome===key);
    if(!binding?.ticket)return;
    const tracker=trackerFor(store,store.intake(id),{});
    const ref=tracker&&await confirmedTicketRef(tracker,binding.ticket);
    if(!tracker||!ref)return;
    if(!store.claimTicketNotice(id,key,notice))return;
    const posted=await tracker.comment(ref,blockedComment(reason,way,asked)).catch(()=>undefined);
    if(!posted?.ok)store.releaseTicketNotice(id,key,notice);
  }catch{/* Tracker notification does not control the outcome's hold. */}
}

const untilPush=(branch:string)=>`This work is on one computer only. The ticket stays open until it is in origin/${branch}, by a push or a merged pull request. Crucible closes it then.`;
const staysOpen='This ticket stays open until the pull request is merged. Crucible closes it then.';

/** What a ticket hears when it closes because the team has its work. */
function sharedText(store:FactoryStore,binding:TicketBinding):string{
  const ends=endsOf(store,binding),merged=[...new Set(ends.flatMap(end=>end.by==='pull-request'?[end.url]:[]))];
  if(merged.length)return merged.map(url=>{const {number}=pullRequestView({url})!;return `Pull request ${number?'#'+number+' ':''}is merged: ${url}`;}).join('\n\n');
  return ends.some(({by})=>by==='push')?'The shared branch in origin has this work now.':'No pull request is expected for this any more.';
}

/**
 * Closes the delivered tickets whose work the team has by now, as each ticket itself says. This needs nothing of the goal's run, which can be
 * gone long before. A ticket that another goal works on, or whose later delivery the team still lacks, stays open. One that somebody closed
 * already hears nothing more. `running` says whether a started goal still runs: one whose end its ticket never heard of holds nothing.
 */
export async function closeMergedTickets(store:FactoryStore,{env,signal,waits,now=Date.now(),running=async()=>true}:Options&{signal?:AbortSignal;waits?:Waits;now?:number;running?:(goal:Intake)=>Promise<boolean>}={}):Promise<void>{
  await shareTickets(store,{env,signal,waits,now});
  const ready=new Map<string,TicketBinding[]>(),kept=new Set<string>(),atWork=new Map<string,Set<string>>();
  for(const binding of store.openTickets()){
    const url=binding.ticket!.url;
    if(!binding.settlement){atWork.set(url,(atWork.get(url)??new Set()).add(binding.intake));continue;}
    if(binding.settlement.pending||binding.settlement.closeRetry||waitsToBeShared(binding)){kept.add(url);continue;}
    // A later goal takes a ticket only from one that no longer works on it.
    atWork.delete(url);
    ready.set(url,[...ready.get(url)??[],binding]);
  }
  for(const [url,waiting] of ready){
    if(signal?.aborted)return;
    if(kept.has(url)||waiting.every(({settlement})=>Date.parse(settlement!.nextTry??'')>now))continue;
    const binding=waiting.at(-1)!;
    let held=false;
    for(const id of atWork.get(url)??[]){
      const goal=store.intake(id);
      // Temporal that does not answer says nothing about the goal.
      held||=goal.temporalAdmission?await running(goal).catch(()=>true):waitsUnstarted(goal);
    }
    if(held)continue;
    let error:string|undefined,warning:string|undefined;
    try{
      await boardWrites.get(url);
      const tracker=trackerFor(store,store.intake(binding.intake),{env}),ref=tracker&&await confirmedTicketRef(tracker,binding.ticket!);
      const closed=ref?await tracker!.isClosed(ref):{ok:false as const,reason:tracker?'The ticket binding no longer matches its tracker identity.':noTracker};
      if(!closed.ok)error=closed.reason;
      else if(!closed.value){
        const marker=`<!-- ${binding.settlement!.commentMarker} merged -->`,said=await tracker!.findCommentByBodyMarker(ref!,marker);
        const done=said.ok?await tracker!.close(ref!,said.value?undefined:`${sharedText(store,binding)}\n\n${marker}`):said;
        if(!done.ok)error=done.reason||'The tracker did not confirm the requested update.';
        else if('commentWarning' in done)warning=done.commentWarning;
      }
    }catch(failure){error=failure instanceof Error?failure.message:String(failure);}
    // A stop of the worker that cut the call short says nothing about the tracker.
    if(error&&signal?.aborted)return;
    for(const {intake,outcome,settlement} of waiting){
      const {error:_error,nextTry,tries=0,...ended}=settlement!;
      store.replaceSettlement(intake,outcome,settlement!,error?{...settlement!,error,tries:tries+1,nextTry:new Date(now+Math.min(60,2**(tries+1))*60_000).toISOString()}
        :{...ended,closed:true,closedAt:new Date(now).toISOString(),...(warning?{error:warning}:{})});
    }
  }
}

const boardWrites=new Map<string,Promise<boolean>>();

/**
 * Makes a ticket show whether its work has started and whether it is blocked, by setting or taking away only what differs from
 * what it was made to show before. What a person changed since is left alone. False when the tracker did not take it; never throws.
 */
export function showOnBoard(store:FactoryStore,{intake:id,outcome:key,ticket}:TicketBinding,wanted:Partial<Record<TicketMarkKind,boolean>>,options:Options={}):Promise<boolean>{
  const write=async()=>{
    let board:TicketBoard={};
    try{
      const binding=bindingOf(store,id,key);
      if(!binding?.ticket)return true;
      // Run again binds the ticket of a stopped goal, with the marks that goal left on it.
      const earlier=binding.board||!wanted.started&&!wanted.blocked&&!wanted.review&&!wanted.unpushed?undefined
        :store.boardTickets().findLast(item=>item.ticket!.url===binding.ticket!.url&&item.settlement&&(item.intake!==id||item.outcome!==key));
      board={...binding.board??earlier?.board};
      delete board.error;
      // The review comes first: the state it sets is then no longer the one that `started` would take back.
      const kinds=(['review','unpushed','started','blocked'] as const).filter(kind=>!!wanted[kind]!==kind in board||wanted[kind]&&board[kind]?.unsure);
      if(!kinds.length&&!earlier&&!binding.board?.error)return true;
      const tracker=kinds.length?trackerFor(store,store.intake(id),options):undefined;
      const ref=tracker&&await confirmedTicketRef(tracker,binding.ticket);
      const record=()=>{
        store.recordTicketBoard(id,key,Object.keys(board).length?board:undefined);
        if(earlier)store.recordTicketBoard(earlier.intake,earlier.outcome);
      };
      if(earlier)record();
      for(const kind of kinds){
        if(!tracker||!ref)throw Error('The ticket binding no longer matches its tracker identity.');
        const mark=board[kind];
        if(wanted[kind]){
          // Noted before the write: a mark whose answer was lost is found at the next look, and is still Crucible's to take away.
          const marked=await tracker.mark(ref,kind,planned=>{board[kind]={...planned,unsure:true};record();});
          if(!marked.ok)throw Error(marked.reason);
          board[kind]=marked.value??(mark?{to:mark.to,...(mark.from?{from:mark.from}:{})}:null);
        }else{
          if(mark){
            const unmarked=await tracker.unmark(ref,kind,mark);
            if(!unmarked.ok)throw Error(unmarked.reason);
          }
          delete board[kind];
        }
        record();
      }
      record();
      return true;
    }catch(error){
      try{store.recordTicketBoard(id,key,{...board,error:error instanceof Error?error.message:String(error)});}catch{/* The next look tries again. */}
      return false;
    }
  };
  const url=ticket?.url??'';
  const writing=write().finally(()=>{if(boardWrites.get(url)===writing)boardWrites.delete(url);});
  boardWrites.set(url,writing);
  return writing;
}

const ciComments=new Map<string,Promise<boolean>>();

/** Retain the evidence locally, then acknowledge its tracker comment only after the tracker accepts it. */
export function recordTicketCi(store:FactoryStore,id:string,key:string,receipt:CiReceipt,options:Options={}):Promise<boolean>{
  const {identity,candidate,check,conclusion,directory,run}=receipt;
  const posting=JSON.stringify([store.filename,id,key,identity]);
  const prior=ciComments.get(posting);
  if(prior!==undefined)return prior;
  const post=async()=>{
    const first=store.recordTicketCi(id,key,identity,{candidate,name:check.name,conclusion,directory,...(run?{url:run.url}:{})});
    const binding=store.tickets(id).find(item=>item.outcome===key);
    if(!binding?.ticket||binding.ciEvidence?.[identity]?.commented)return true;
    const tracker=trackerFor(store,store.intake(id),options);
    const ref=tracker&&await confirmedTicketRef(tracker,binding.ticket);
    if(!tracker||!ref)return true;
    const marker=`<!-- Crucible CI result ${identity} -->`;
    // An earlier try may have reached the tracker without Crucible noting it (#1219).
    const found=first?undefined:await tracker.findCommentByBodyMarker(ref,marker);
    if(found&&!found.ok)return false;
    if(!found?.value){
      const result=await tracker.comment(ref,`${ciEvidenceText(receipt).replace(/^Remote CI check/gm,'Hosted CI check').replace(/^Automatic retry of remote CI/gm,'Automatic retry of hosted CI')}\n\n${marker}`);
      if(!result.ok)return false;
    }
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
    const ref=await confirmedTicketRef(tracker,binding.ticket);
    if(!ref)return {commented:false,reason:'The ticket binding no longer matches its tracker identity.'};
    const done=await tracker.comment(ref,text);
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
      acceptanceSection(remainder.acceptance),'## Delivery',marker].join('\n\n'),related:binding?.ticket?[binding.ticket.url]:[]});
    return created.ok?{url:created.value.url}:{failed:created.reason};
  }catch(error){return {failed:String(error)};}
}
