import {createHash} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {GitDelivery} from '../project/git.ts';
import {readScopedInvocationArtifact} from '../contracts/invocation-input.ts';
import {blockedRoots,plainText} from '../platform/outcome-text.ts';
import {insidePath,samePath,stateLocation} from '../platform/path-identity.ts';
import {builtWithoutText,validatePlan} from './planning.ts';
import type {Project} from '../project/project.ts';
import {namesCandidate} from '../checks/source-verdict.ts';
import type {FactoryStore,Intake,PlannedOutcome} from '../store.ts';
import type {TemporalProgress,TemporalReportSnapshot} from './temporal-workflow-reports.ts';
import {ticketDecisions} from './ticket-verdict.ts';
import type {TicketBinding} from './tickets.ts';
import type {ScopeChange,CapturedOutcome,CapturedContinuation,ContinuationProblem,RetryFrom,GoalName,Plan,DependentDraft} from '../state/retry-types.ts';
export type {RetryFrom,DependentDraft} from '../state/retry-types.ts';

export type GoalReport = (runId:string)=>TemporalReportSnapshot|undefined;
type RetainedPlan = Plan & {project?:Project};
type TicketName = {label:string;title:string};
export interface DependentOfferSummary {id:string;count:number;source:GoalName;tickets:TicketName[];
  /** The cancelled tickets these were planned to build on; they are built without them (#1246). */
  without?:string[]}
interface DependentOffer {summary:DependentOfferSummary;draft:DependentDraft;commits:string[]}

/** Old intake records can still recover the complete brief from their admitted goal capture. */
export function retainedPlan(state:string,intake:Intake):RetainedPlan|undefined{
  if(intake.plan?.length&&intake.brief)return {plan:intake.plan,brief:intake.brief,notes:intake.notes,sources:intake.sources,project:intake.temporalProject};
  if(!intake.temporalAdmission?.runId)return;
  const capture=retainedGoalCapture(state,intake);
  if(capture?.intake.brief&&capture.intake.plan?.length){
    const {plan,brief,notes,sources}=capture.intake;
    return {plan,brief,notes,sources,project:capture.project};
  }
}

/**
 * The project a goal was admitted with: its retained manifest, then its captured project, then the registered one.
 * After an in-place target move, only the last one shows the new target.
 */
export function goalProject(store:FactoryStore,intake:Intake,state=stateLocation(store.filename)):Project{
  return retainedGoalCapture(state,intake)?.project??intake.temporalProject??store.project(intake.project);
}

export function retainedGoalCapture(state:string,intake:Intake):{intake:Intake;project:Project}|undefined{
  const revision=intake.temporalAdmission?.revision??intake.temporalGoalManifest?.revision;
  if(revision===undefined||!Number.isSafeInteger(revision))return;
  const artifacts=join(state,'native',intake.id,'artifacts'),directory=join(artifacts,'temporal-'+revision);
  const path=join(directory,'goal.json'),binding=intake.temporalGoalManifest;
  try{
    if(!lstatSync(path,{throwIfNoEntry:false})?.isFile())return;
    if(!insidePath(state,artifacts)||!insidePath(artifacts,directory)||binding&&!samePath(binding.path,path))return;
    const bytes=readScopedInvocationArtifact(directory,path,'goal.json','Retained goal');
    if(binding&&createHash('sha256').update(bytes).digest('hex')!==binding.sha256)return;
    const {intake:approved,project}=JSON.parse(bytes.toString('utf8')) as {intake:Intake;project:Project};
    if(approved.id===intake.id&&approved.project===intake.project&&approved.revision===revision&&project.id===intake.project)
      return {intake:approved,project:intake.movedTo?{...project,...intake.movedTo}:project};
  }catch{/* The retained capture is unavailable. */}
}

const sameTarget=(a:Project,b:Project)=>a.id===b.id&&a.repo===b.repo&&a.target===b.target;
const isCommit=(value:unknown):value is string=>typeof value==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const problem=(reason:string):ContinuationProblem=>({reason:`${reason} Start a new request for the remaining tickets.`});

function deliveredCommit(binding?:TicketBinding,progress?:TemporalProgress):string|undefined{
  const settlement=binding?.settlement;
  const commits=new Set([...(progress?.events??[]).filter(event=>event.stage==='Delivered').map(event=>event.candidate),
    settlement?.outcome==='Delivered'?settlement.commit:undefined].filter(isCommit).map(commit=>commit.toLowerCase()));
  if(commits.size===1)return [...commits][0];
}

function ticketName(binding?:TicketBinding):TicketName|undefined{
  const title=binding?.title.replace(/\s+/g,' ').trim();
  if(!binding?.ticket||binding.pending||!title)return;
  const {id,tracker}=binding.ticket;
  return {label:(tracker==='github'?'#':'AB#')+id,title};
}

function scopeChange(state:string,intake:string,key:string,binding?:TicketBinding,progress?:TemporalProgress,startedAt?:string):ScopeChange|undefined{
  try{
    const records=[...progress?.decided??[],...ticketDecisions(state,binding?.ticket?.url??`${intake}/${key}`,{strict:true})??[]];
    return records.find(record=>record.status!=='revoked'||!(Date.parse(record.revokedAt??'')<Date.parse(startedAt??'')))?.kind;
  }catch{return 'unknown';}
}

/** Take the original plan and delivery evidence while the selected stopped goal can still be read. */
export function captureDependants(state:string,source:Intake,project:Project,binding:TicketBinding,bindings:TicketBinding[],
  report:TemporalReportSnapshot|undefined):RetryFrom['continuation']{
  const unavailable=()=>problem('The original goal’s stopped plan could not be verified.');
  if(!report||report.runId!==source.temporalAdmission?.runId||report.status!=='COMPLETED'||!Array.isArray(report.receipts)){
    if(bindings.length>1||(source.plan?.length??0)>1||source.retryFrom?.continuation)return unavailable();
    return;
  }
  const root=report.receipts.find(receipt=>receipt.key===binding.outcome);
  if(root?.status!=='Blocked'||root.blockedBy?.length)return;
  const inherited=source.retryFrom?.continuation;
  if(inherited&&report.receipts.length===1&&retryTicket(source,bindings)){
    if('reason' in inherited)return inherited;
    if(report.progressUnavailable)return unavailable();
    const progress=report.progress?.find(child=>child.key===root.key);
    return {...inherited,outcomes:inherited.outcomes.map(outcome=>({...outcome,change:outcome.change??scopeChange(state,
      inherited.source.id,outcome.key,outcome.binding,outcome.key===inherited.root?progress:undefined,inherited.startedAt)}))};
  }
  if(!report.receipts.some(receipt=>blockedRoots(report.receipts,receipt.key).includes(root.key)))return;
  const retained=retainedPlan(state,source);
  if(retained?.project&&!sameTarget(retained.project,project))return problem(`The project moved to ${project.target} since this goal ran on ${retained.project.target}.`);
  if(!retained||report.progressUnavailable)return unavailable();
  try{validatePlan(retained.plan,retained.brief.acceptance);}catch{return unavailable();}
  return capturedGoal(state,source,project,retained,root.key,bindings,report)??unavailable();
}

function capturedGoal(state:string,source:Intake,project:Project,retained:RetainedPlan,root:string,bindings:TicketBinding[],
  report:TemporalReportSnapshot):CapturedContinuation|undefined{
  const title=plainText(retained.brief.outcome).replace(/\s+/g,' ').trim();
  const keys=new Set(report.receipts.map(receipt=>receipt.key));
  const urls=bindings.flatMap(item=>item.ticket?[item.ticket.url]:[]);
  if(!title||keys.size!==report.receipts.length||keys.size!==retained.plan.length||!retained.plan.every(item=>keys.has(item.key))||
    new Set(urls).size!==urls.length)return;
  const outcomes=report.receipts.map(({key,status,workflowId,blockedBy,cancelled}):CapturedOutcome=>{
    const binding=bindings.find(ticket=>ticket.outcome===key),progress=report.progress?.find(child=>child.key===key);
    const candidates=[...new Set((progress?.events??[]).map(event=>event.candidate).filter(isCommit))];
    return {key,status,workflowId,blockedBy,binding,candidates,...(cancelled||status==='Cancelled'?{cancelled:true as const}:{}),
      commit:status==='Delivered'?deliveredCommit(binding,progress):undefined,
      change:scopeChange(state,source.id,key,binding,progress,report.startedAt)};
  });
  return {...retained,source:{id:source.id,title},root,project:retained.project??project,startedAt:report.startedAt,outcomes};
}

/** The tickets of an ended goal that never started only because of a cancelled one: what they waited for otherwise is delivered or among them. */
export function waitsForCancelled(receipts:TemporalReportSnapshot['receipts']):string[]{
  const gone=new Set(receipts.flatMap(receipt=>receipt.cancelled||receipt.status==='Cancelled'?[receipt.key]:[]));
  return gone.size?receipts.flatMap(receipt=>{
    const roots=receipt.status==='Blocked'&&!gone.has(receipt.key)?blockedRoots(receipts,receipt.key):[];
    return roots.length&&roots.every(key=>gone.has(key))?[receipt.key]:[];
  }):[];
}

/** Continue without the cancelled ticket: the retained plan of the tickets that waited for it, with that dependency dropped (#1246). */
function leftOutOffer(state:string,{intake,project,bindings,report}:Attempt,following:()=>Attempt[]):DependentOffer|ContinuationProblem|undefined{
  if(report?.status!=='COMPLETED'||!Array.isArray(report.receipts))return;
  const stranded=waitsForCancelled(report.receipts);
  if(!stranded.length)return;
  const urls=new Map(bindings.flatMap(item=>item.ticket?[[item.ticket.url,item.outcome] as const]:[]));
  const used=new Set(following().flatMap(attempt=>[...attempt.bindings.map(item=>item.ticket&&urls.get(item.ticket.url)),
    ...(attempt.intake.continuedDependantsOf===intake.id?(attempt.intake.plan??[]).map(item=>item.key):[])]));
  const keys=stranded.filter(key=>!used.has(key));
  if(!keys.length)return;
  const retained=retainedPlan(state,intake);
  const capture=retained&&!report.progressUnavailable?capturedGoal(state,intake,project,retained,keys[0]!,bindings,report):undefined;
  if(!capture)return problem('The original goal’s stopped plan could not be verified.');
  if(retained?.project&&!sameTarget(retained.project,project))return problem(`The project moved to ${project.target} since this goal ran on ${retained.project.target}.`);
  const {plan,outcomes}=capture,selected=new Set(keys),gone=cancelledKeys(outcomes);
  const items=plan.filter(item=>selected.has(item.key));
  const delivered:{key:string;commit:string}[]=[];
  for(const key of new Set(items.flatMap(item=>item.dependencies))){
    if(selected.has(key)||gone.has(key))continue;
    const outcome=outcomes.find(item=>item.key===key),commit=outcome?.commit;
    const change=outcome&&changedPlan(state,capture,outcome);
    if(change)return change;
    if(!commit)return missingDelivery(capture.project,key,outcome?.binding);
    delivered.push({key,commit});
  }
  return offerOf(intake.id,capture,items,delivered)??problem('The original plan’s dependent ticket numbers and titles could not be verified.');
}

const cancelledKeys=(outcomes:CapturedOutcome[])=>new Set(outcomes.flatMap(item=>item.cancelled||item.status==='Cancelled'?[item.key]:[]));

function offerOf(id:string,capture:CapturedContinuation,items:PlannedOutcome[],delivered:{key:string;commit:string}[]):DependentOffer|undefined{
  const {outcomes,source}=capture;
  const bindings=items.flatMap(item=>outcomes.find(outcome=>outcome.key===item.key)?.binding??[]);
  const tickets=bindings.flatMap(binding=>ticketName(binding)??[]);
  if(tickets.length!==items.length)return;
  const gone=cancelledKeys(outcomes);
  const without=[...new Set(items.flatMap(item=>item.dependencies))].filter(key=>gone.has(key));
  const draft=dependentDraft(capture,items,delivered,bindings,without);
  const commits=[...new Set(delivered.map(item=>item.commit))];
  const names=without.map(key=>{const name=ticketName(outcomes.find(item=>item.key===key)?.binding);return name?.label??key;});
  return {summary:{id:digest({retry:id,draft,commits,source,tickets}),count:items.length,source,tickets,...(names.length?{without:names}:{})},draft,commits};
}

function retryTicket(intake:Intake,bindings:TicketBinding[]):TicketBinding|undefined{
  const binding=bindings[0];
  if(bindings.length===1&&intake.retryFrom?.ticket&&binding?.ticket?.url===intake.retryFrom.ticket&&
    (!intake.plan||intake.plan.length===1&&intake.plan[0]?.key===binding.outcome))return binding;
}

/** A delivery activity's settlement outlives the dashboard cache and Temporal history. */
export function settledRetryReport(intake:Intake,bindings:TicketBinding[]):TemporalReportSnapshot|undefined{
  const runId=intake.temporalAdmission?.runId,binding=retryTicket(intake,bindings);
  if(runId&&binding?.settlement?.outcome==='Delivered'&&binding.settlement.commit)return {runId,status:'COMPLETED',closedAt:binding.settlement.at,
    receipts:[{key:binding.outcome,status:'Delivered'}]};
}

interface Attempt {intake:Intake;project:Project;bindings:TicketBinding[];report?:TemporalReportSnapshot}
interface Retry {attempt:Attempt;capture:CapturedContinuation;binding:TicketBinding;commit?:string}

/** Only explicitly attributed reruns can unblock held tickets. Group them by their captured original goal. */
export function dependentOffers(store:FactoryStore,intakes:Intake[],read:GoalReport,
  ticketBatch?:ReadonlyMap<string,TicketBinding[]>):Map<string,DependentOffer|ContinuationProblem>{
  const offers=new Map<string,DependentOffer|ContinuationProblem>();
  const projects=new Map(store.projects().map(project=>[project.id,project]));
  const attempts = intakes.flatMap((intake):Attempt[]=>{
    const project=intake.temporalProject??projects.get(intake.project);
    if(!project)return [];
    const bindings=ticketBatch?ticketBatch.get(intake.id)??[]:store.tickets(intake.id);
    const run=intake.temporalAdmission?.runId,report=run?read(run):undefined;
    return [{intake,project,bindings,report:report?.runId===run?report:settledRetryReport(intake,bindings)}];
  });
  const originRetries=new Map<string,Retry[]>();
  for(const attempt of attempts){
    const {intake,report,bindings,project}=attempt;
    const capture=intake.retryFrom?.continuation,binding=retryTicket(intake,bindings);
    const receipt=report?.status==='COMPLETED'&&report.receipts.length===1?report.receipts[0]:undefined;
    if(!capture||!binding||receipt?.key!==binding.outcome||receipt.status!=='Delivered')continue;
    if('reason' in capture){offers.set(intake.id,capture);continue;}
    if(!sameTarget(capture.project,project)){
      offers.set(intake.id,problem(`The rerun ran on ${project.target}, not on ${capture.project.target} where the original goal ran; the project may have moved target.`));continue;
    }
    const retries=originRetries.get(capture.source.id)??[];
    retries.push({attempt,capture,binding,commit:deliveredCommit(binding,report?.progress?.find(child=>child.key===receipt.key))});
    originRetries.set(capture.source.id,retries);
  }
  const state=stateLocation(store.filename);
  for(const [index,attempt] of attempts.entries()){
    // The dashboard offers nothing on a goal the owner put away.
    if(ticketBatch&&attempt.intake.dashboardDismissedAt)continue;
    const offer=leftOutOffer(state,attempt,()=>attempts.slice(index+1).filter(item=>sameTarget(item.project,attempt.project)));
    if(offer)offers.set(attempt.intake.id,offer);
  }
  for(const [source,retries] of originRetries){
    const index=attempts.findIndex(attempt=>attempt.intake.id===source);
    const sorted=retries.toSorted((a,b)=>(Date.parse(a.attempt.report?.closedAt??'')||0)-(Date.parse(b.attempt.report?.closedAt??'')||0));
    const capture=sorted.at(-1)!.capture;
    const later=attempts.slice(index+1).filter(attempt=>sameTarget(attempt.project,capture.project));
    availableDependants(state,capture,sorted,later,offers);
  }
  return offers;
}

function changedPlan(state:string,capture:CapturedContinuation,outcome:CapturedOutcome,progress?:TemporalProgress):ContinuationProblem|undefined{
  const change=outcome.change??scopeChange(state,capture.source.id,outcome.key,outcome.binding,progress,capture.startedAt);
  if(!change)return;
  const title=ticketName(outcome.binding);
  const ticket=title?`${title.label} ${title.title}`:outcome.key;
  if(change==='unknown')return problem(`The split and ruling records for ${ticket} could not be verified.`);
  return problem(`${change==='rule'?'A ruling':change==='narrow'?'A decision narrowing the ticket':'A split'} changed the original plan for ${ticket}.`);
}

function missingDelivery(project:Project,key:string,binding?:TicketBinding):ContinuationProblem{
  return problem(`The delivery commit for ${ticketName(binding)?.label??key} is missing or unclear on ${project.target}.`);
}

function availableDependants(state:string,capture:CapturedContinuation,retries:Retry[],later:Attempt[],offers:Map<string,DependentOffer|ContinuationProblem>){
  const {outcomes,source,project,plan}=capture;
  const keys=new Map(outcomes.flatMap(({binding,key})=>binding?.ticket?[[binding.ticket.url,key] as const]:[]));
  const done=new Map<string,{commit?:string}>(),used=new Set<string>(),waiting=new Map<string,string[]>();
  const gone=cancelledKeys(outcomes);
  const originalPlan=digest({plan,brief:capture.brief});
  const latest=new Map(retries.map(retry=>[retry.capture.root,retry]));
  const rootKeys=new Set<string>();
  for(const [key,retry] of latest){
    if(digest({plan:retry.capture.plan,brief:retry.capture.brief})!==originalPlan){
      offers.set(retry.attempt.intake.id,problem('The retained copies of the original plan disagree.'));continue;
    }
    // The original plan can name dependants that a ruling let start under a different scope.
    const affected=new Set([key]);
    for(const prerequisite of affected)
      for(const item of plan)if(item.dependencies.includes(prerequisite))affected.add(item.key);
    const related=retry.capture.outcomes.filter(outcome=>affected.has(outcome.key)||blockedRoots(retry.capture.outcomes,outcome.key).includes(key));
    const rerunProgress=retry.attempt.report?.progress?.find(child=>child.key===retry.binding.outcome);
    let change:ContinuationProblem|undefined;
    for(const outcome of related){
      change=changedPlan(state,retry.capture,outcome,outcome.key===key?rerunProgress:undefined);
      if(change)break;
    }
    if(change){offers.set(retry.attempt.intake.id,change);continue;}
    if(!retry.commit){offers.set(retry.attempt.intake.id,missingDelivery(project,key,retry.binding));continue;}
    rootKeys.add(key);
    done.set(key,{commit:retry.commit});
  }
  if(!rootKeys.size)return;
  for(const attempt of later){
    for(const binding of attempt.bindings){
      const key=binding.ticket&&keys.get(binding.ticket.url);
      if(key)used.add(key);
    }
    if(attempt.intake.continuedDependantsOf!==source.id)continue;
    for(const {key} of attempt.intake.plan??[]){
      used.add(key);
      const binding=attempt.bindings.find(item=>item.outcome===key),report=attempt.report;
      if(report?report.status==='COMPLETED'&&report.receipts.some(receipt=>receipt.key===key&&receipt.status==='Delivered')
        :attempt.intake.temporalAdmission?.runId&&binding?.settlement?.outcome==='Delivered')
        done.set(key,{commit:deliveredCommit(binding,report?.progress?.find(child=>child.key===key))});
    }
  }
  for(const item of plan){
    const receipt=outcomes.find(outcome=>outcome.key===item.key);
    if(receipt?.status==='Delivered')done.set(item.key,{commit:receipt.commit});
    if(used.has(item.key)||receipt?.status!=='Blocked'||receipt.workflowId||!receipt.blockedBy?.length)continue;
    if(blockedRoots(outcomes,item.key).some(key=>rootKeys.has(key)))waiting.set(item.key,[...new Set([...item.dependencies,...receipt.blockedBy])].filter(dep=>!gone.has(dep)));
  }
  // Follow the retained dependencies, including forward references and chains of tickets that never started.
  const selected=new Set<string>();
  for(let size=-1;selected.size!==size;){
    size=selected.size;
    for(const [key,deps] of waiting)if(deps.every(dep=>done.has(dep)||selected.has(dep)))selected.add(key);
  }
  if(!selected.size)return;
  const roots=new Set([...selected].flatMap(key=>blockedRoots(outcomes,key)));
  const retry=retries.filter(item=>roots.has(item.capture.root)&&rootKeys.has(item.capture.root)&&latest.get(item.capture.root)===item).at(-1)?.attempt.intake.id;
  if(!retry)return;
  const items=plan.filter(item=>selected.has(item.key));
  const prerequisites=new Set([...selected].flatMap(key=>waiting.get(key)!).filter(key=>!selected.has(key)));
  for(const key of roots)if(done.has(key))prerequisites.add(key);
  const deliveredPrerequisites:{key:string;commit:string}[]=[];
  for(const key of prerequisites){
    const outcome=outcomes.find(item=>item.key===key),change=outcome&&changedPlan(state,capture,outcome);
    if(change){offers.set(retry,change);return;}
    const commit=done.get(key)?.commit;
    if(!commit){offers.set(retry,missingDelivery(project,key,outcome?.binding));return;}
    deliveredPrerequisites.push({key,commit});
  }
  offers.set(retry,offerOf(retry,capture,items,deliveredPrerequisites)??problem('The original plan’s dependent ticket numbers and titles could not be verified.'));
}

/** Observe the target again on every confirmation, even when the offer was just shown. */
export async function verifyDependentOffer({draft:{project},commits}:DependentOffer):Promise<ContinuationProblem|undefined>{
  const git=new GitDelivery();
  try{
    const head=await git.target(project);
    for(const commit of commits)if(!await git.hasCommitAncestor(project.repo,commit,head))
      return problem(`The delivered commit ${commit} could not be verified on ${project.target}.`);
    if(await git.target(project)!==head)return problem(`The target branch ${project.target} changed while delivery was being verified.`);
  }catch{return problem(`The current target branch ${project.target} could not be read.`);}
}

function dependentDraft(retained:CapturedContinuation,items:PlannedOutcome[],prerequisites:{key:string;commit:string}[],tickets:TicketBinding[],
  without:string[]):DependentDraft{
  const selected=new Set(items.map(item=>item.key));
  const covered=[...new Set(items.flatMap(item=>item.covers))].sort((a,b)=>a-b);
  const replacements=prerequisites.flatMap(({key,commit})=>(retained.outcomes.find(item=>item.key===key)?.candidates??[])
    .map(candidate=>({candidate,commit})));
  const update=(text:string)=>text.replace(/\b[a-f0-9]{7,64}\b/gi,hash=>{
    const matches=new Set(replacements.filter(({candidate})=>namesCandidate(hash,candidate)).map(item=>item.commit));
    return matches.size===1?[...matches][0]!:hash;
  });
  const plan=items.map((item):PlannedOutcome=>{
    const dependencies=item.dependencies.filter(key=>selected.has(key));
    return {...item,outcome:update(item.outcome),acceptance:item.acceptance.map(update),covers:item.covers.map(index=>covered.indexOf(index)),dependencies,
      ...(item.dependencyReasons?{dependencyReasons:Object.fromEntries(dependencies.filter(key=>item.dependencyReasons?.[key])
        .map(key=>[key,update(item.dependencyReasons![key]!)]))}:{}),
      ...(item.documents?{documents:item.documents.map(doc=>({...doc,content:update(doc.content)}))}:{}),
      ...(item.inputs?{inputs:item.inputs.map(input=>({input:update(input.input),accepted:update(input.accepted),otherwise:update(input.otherwise)}))}:{}),
      ...(item.team?{team:item.team.map(slice=>({...slice,acceptance:slice.acceptance.map(update)}))}:{}),
    };
  });
  const project=retained.project;
  const notes=[update(retained.notes),...prerequisites.map(({key,commit})=>
    `Use the result of ${key} delivered on ${project.target} in ${commit} wherever the brief refers to that ticket's earlier candidate.`),
    builtWithoutText(without.flatMap(key=>retained.plan.find(item=>item.key===key)?.outcome??[]))].filter(Boolean).join('\n\n');
  return {source:retained.source.id,project,plan,notes,sources:retained.sources,
    brief:{outcome:`Continue dependent tickets for ${update(retained.brief.outcome)}`,dependencies:[],acceptance:covered.map(index=>update(retained.brief.acceptance[index]!))},
    tickets};
}
