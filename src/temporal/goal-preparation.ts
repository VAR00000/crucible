import {deliveryState} from '../project/delivery-start.ts';
import { currentRuleNumbers, numberedRules, scopeGoalReviewArchitecture } from '../checks/architecture.ts';
import { assertCaseDispatch } from '../checks/case-dispatch.ts';
import {ticketAdmission} from '../runtime/machine-probe.ts';
import type {MachineSample} from '../runtime/parallelism.ts';
import { ApplicationFailure, Context } from '@temporalio/activity';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {azurePipelineFiles} from '../checks/ci-check.ts';
import { insidePath, stateLocation } from '../platform/path-identity.ts';
import { assignmentWait, evidenceStrings, type GoalOutcomeReceipt } from '../work/assignment-result.ts';
import { backendAgentCommand } from '../agents/backend-command.ts';
import { optionalProjectContract, readContractCoverage } from '../checks/contract-coverage.ts';
import { contractFile, parseProjectContract } from '../project/project-contract.ts';
import {violatedReports} from '../checks/invariant-verdict.ts';
import { conformanceFindings, conformanceGuidance, fileConformanceTickets, securitySection, securitySectionFindings, type ConformanceFinding, type FiledConformance } from '../checks/review-obligations.ts';
import { amendedValueRule, withoutCaseBlocks } from '../checks/closed-cases.ts';
import { finalReviewTimeout, type BoundedFinalReviewRead } from '../work/final-review.ts';
import type { GoalReview } from '../work/goal-review.ts';
import { ownerRequest } from '../work/owner-request.ts';
import type { Invocation } from '../agents/herdr.ts';
import { publishInvocationArtifact, readScopedInvocationArtifact, retainInvocationInput } from '../contracts/invocation-input.ts';
import { isGoalRoleInvocationIds, isNativeSessionUuid, type GoalRoleInvocationIds } from '../agents/native-model.ts';
import { assertTemporalIssueSources, captureDispatchedIssue, dispatchedIssueLocation, issueBudget, readDispatchedIssue, type RetainedIssue, type IssueReviewSource } from '../project/issues.ts';
import { roleInvocationPolicy } from '../guard/role-invocation-policy.ts';
import { roleResult } from '../checks/role-result.ts';
import { namesCandidate } from '../checks/source-verdict.ts';
import { invocationTimeouts } from '../platform/timeouts.ts';
import { MILLISECONDS_PER_HOUR } from '../contracts/owner-hold.ts';
import { resolveNarrowingRounds, resolveOwnerTimeoutHours, type BackendSelection } from '../agents/backend-config.ts';
import { GitDelivery } from '../project/git.ts';
import { validatePlan } from '../work/planning.ts';
import type { Project } from '../project/project.ts';
import { isDeepStrictEqual } from 'node:util';
import { RepositoryOwnership, type TemporalRoute } from '../state/repository-ownership.ts';
import { retainTemporalEvidenceReader, supplyTemporalEvidenceReader } from '../checks/recovery-evidence.ts';
import { FactoryStore, type Intake, type Job } from '../store.ts';
import { refreshInferredNodeChecks } from '../project/startup.ts';
import { boundTicketIdentity, confirmedTicketRef, openTracker, projectTracker, validatedTicketRef } from '../project/tracker.ts';
import { bootstrapAcceptance, loadProject, projectFileCandidates, requiredProjectChecks } from '../project/project.ts';
import { remoteWriterChecks, type RemoteWriterRunner } from '../agents/remote-writer.ts';

/** Claude stays implicit so tickets prepared before #782 and after it carry the same input. */
function remoteWriterRunnerFields(runner:RemoteWriterRunner|undefined,codexEnvironment?:string){
  if(!runner||runner==='claude')return {};
  return {runner,...(runner==='codex'&&codexEnvironment?{codexEnvironment}:{})};
}
import { TICKET_CHECK_TIMEOUT_MS, TICKET_CHECK_TOKEN_LIMIT, type TicketCheckPhase, type TicketNeedCheck, type TicketReplacement } from '../contracts/ticket-need.ts';
import { ticketEvidencePath } from '../guard/mvp-read-shell.ts';
import type { TriageContext } from '../checks/orchestrator-triage.ts';
import { settleObservedDelivery, settleTicket, ticketCloseFailure } from '../work/tickets.ts';
import { ticketDecisions } from '../work/ticket-verdict.ts';
import { roleTurn } from './decision-role-turn.ts';
import { collectTicketNeedEvidence } from './ticket-need-evidence.ts';
import { prepareRootAssignment } from './root-assignment.ts';
import { earlierWork } from '../work/earlier-work.ts';
import {acquireSourceSlot,releaseSourceSlot,type SourceSlot,type SourceSlotExecution,type SourceSlotWaiter} from './source-slots.mjs';
import {temporalWorkerAddress} from './worker-connection.mjs';
import type { GoalManifest, GoalOutcome, invocationProof } from './workflows.ts';
import { WorkflowNotFoundError, type WorkflowClient } from '@temporalio/client';
import { notifySlotChange, waitForActivityAdmission } from './goal-admission.ts';
import {dispatchedTickets} from './dispatch-slots.mjs';
import {costHeldWorkflows} from '../runtime/invocation-cost.ts';
import type {TicketIntegrationMember} from './ticket-integration.ts';
import {bootstrapChecks} from './policy.mjs';
import {verificationPolicyHash} from '../checks/verification-policy.ts';
import {wrongResults,type LedgerView} from '../checks/findings-ledger.ts';
// @ts-ignore Only the Temporal compiler configuration includes JavaScript modules.
import {readInitialFindingsRulings} from './ledger-store.mjs';
import {livePatchIds} from './live-patches.ts';

interface GoalInput {
  intake: Intake;
  project: Project;
  directory: string;
  parent?: string;
  backend?: BackendSelection;
  route: TemporalRoute;
  /** The owner's own messages at admission; a goal captured by an older release has none (#1076). */
  ownerRequest?: string[];
}

function evidenceReader(goal:GoalInput){
  return retainTemporalEvidenceReader(goal.directory,{state:goal.route.state,intake:goal.intake.id,
    project:goal.project.id,routeAttempt:goal.route.attempt,address:process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233'});
}

export async function captureGoalManifest(store: FactoryStore, id: string, revision: number, directory: string, backend?: BackendSelection,client?:WorkflowClient): Promise<GoalManifest> {
  const intake = store.intake(id);
  const route = store.temporalRouteForIntake(id);
  if (!route || intake.revision !== revision || !intake.ready || intake.pending || !intake.instructions ||
      intake.native?.discussionOnly || intake.native?.codexGoalPaused || intake.invocation || intake.job || intake.jobs?.length) {
    throw new Error('Goal manifest needs a selected route and current settled intake');
  }
  const { notes, brief, plan, sources, instructions, project } = intake;
  const currentProject=store.project(project);
  const delivery=deliveryState(intake);
  if (delivery.kind==='idle'||delivery.kind==='queued'||delivery.kind==='ended'&&!delivery.admission) {
    assertTemporalIssueSources(sources, 'goal admission');
    assertCaseDispatch(intake.temporalProject??currentProject,intake);
  }
  const approvedIntake:GoalInput['intake']={id,project,revision,notes,brief,plan,sources,instructions,ready:true,pending:false,messages:[]};
  if(intake.caseOverrides?.length)approvedIntake.caseOverrides=intake.caseOverrides;
  const path=join(directory,'goal.json');
  if(intake.temporalAdmission){
    if(!existsSync(path))throw new Error('Retained goal manifest is unavailable; preserve the existing admission');
    const bytes=readFileSync(path,'utf8'),retained=JSON.parse(bytes) as GoalInput;
    const manifest={path,sha256:createHash('sha256').update(bytes).digest('hex')};
    // One manifest is the sole SDK argument. Match the persisted admission
    // fingerprint before reusing its original project and provider contract.
    const fingerprint=createHash('sha256').update(JSON.stringify([[manifest]])).digest('hex');
    if(intake.temporalAdmission.workflowType!=='goalWorkflow'||intake.temporalAdmission.fingerprint!==fingerprint
      ||!isDeepStrictEqual(retained.intake,JSON.parse(JSON.stringify(approvedIntake)))||!isDeepStrictEqual(retained.route,route)
      ||retained.directory!==directory||retained.project.id!==currentProject.id||retained.project.repo!==currentProject.repo
      // The fingerprint binds the retained target, so an admitted goal keeps it after the project moves in place.
       ||intake.temporalProject&&!isDeepStrictEqual(retained.project,JSON.parse(JSON.stringify(intake.temporalProject))))throw new Error('Retained goal manifest differs from the approved goal');
    return manifest;
  }
  const bound=intake.temporalGoalManifest;
  if(bound?.revision===revision){
    if(!existsSync(path))throw Error('Retained goal manifest is unavailable; preserve the existing capture');
    const sha256=createHash('sha256').update(readFileSync(path)).digest('hex');
    if(bound.path!==path||bound.routeAttempt!==route.attempt||bound.sha256!==sha256)
      throw Error('Retained goal manifest differs from the approved goal');
    return {path,sha256};
  }
  const selectedProject=intake.temporalProject??refreshInferredNodeChecks(currentProject,store);
  const goal: GoalInput = {
    intake: approvedIntake,project:selectedProject,
    directory,backend,parent:intake.native?.owner?.terminal,route,ownerRequest:ownerRequest(intake,id=>store.intakes().find(item=>item.id===id)),
  };
  planFor(goal);
  const bytes = JSON.stringify(goal);
  mkdirSync(directory, { recursive: true });
  if(!publishInvocationArtifact(path,bytes)&&readFileSync(path,'utf8')!==bytes)
    throw new Error('Retained goal manifest differs from the approved goal');
  const sha256=createHash('sha256').update(bytes).digest('hex');
  store.bindTemporalGoalManifest(id,revision,path,sha256,route.attempt);
  // Only an inferred refresh of the record read above is written back: a record an owner's setup command refreshed since (a removed
  // tracker, saved checks) is newer than this copy and must not regress to it (#78); the compare and the write are one transaction.
  // A captured snapshot is never written back.
  if(!intake.temporalProject&&selectedProject!==currentProject)store.replaceProjectIfUnchanged(currentProject,selectedProject);
  return { path, sha256 };
}

export function readGoal(manifest: GoalManifest): GoalInput {
  const bytes = readFileSync(manifest.path);
  if (createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) {
    throw ApplicationFailure.nonRetryable('Retained goal manifest changed');
  }
  return JSON.parse(bytes.toString('utf8')) as GoalInput;
}

function planFor({ intake }: GoalInput): GoalOutcome[] {
  if (!intake.brief || intake.brief.dependencies.length) {
    throw ApplicationFailure.nonRetryable('Retained goal needs a brief and reconciled external dependencies'+
      (intake.brief?.dependencies.length?': '+intake.brief.dependencies.join(', '):''));
  }
  validatePlan(intake.plan, intake.brief.acceptance);
  return intake.plan?.map(item => ({ key: item.key, dependencies: item.dependencies, effect: 'change' as const, ...(item.gateSetup?{gateSetup:true as const}:{}) }))
    ?? [{ key: 'outcome', dependencies: [], effect: 'change' }];
}

export async function readGoalPlan(manifest: GoalManifest,includeTrackerTickets?:true): Promise<GoalOutcome[]> {
  const goal=readGoal(manifest),plan=planFor(goal);
  if(!includeTrackerTickets)return plan;
  const store=new FactoryStore(goal.route.state,{readOnly:true});
  try{
    const intake=store.intake(goal.intake.id),admission=intake.temporalAdmission;
    // A withdrawn start can still arrive at Temporal after a negative Describe.
    if(admission?.cancelStartRequested||
      admission?.revision!==goal.intake.revision&&intake.temporalGoalManifest?.revision!==goal.intake.revision)
      throw ApplicationFailure.nonRetryable('The delivery start is no longer admitted.');
    const external=new Set(store.tickets(goal.intake.id).filter(item=>item.ticket&&item.created!==true&&!item.settlement).map(item=>item.outcome));
    return plan.map(item=>external.has(item.key)?{...item,trackerTicket:true}:item);
  }finally{store.close();}
}

const clip=(text:string,limit:number)=>text.replace(/\s+/g,' ').trim().slice(0,limit);
interface TicketProbeCheckout {repo:string;state:string;path:string;owner:string}
interface TicketProbeLinks {ticket:{url:string;body?:string};links:{url:string;body?:string;unavailable?:true}[]}

function ticketActivityCurrent():()=>boolean{
  const {info,cancellationSignal}=Context.current(),deadline=info.scheduledTimestampMs+info.scheduleToCloseTimeoutMs;
  return ()=>!cancellationSignal.aborted&&Date.now()<deadline;
}

export async function removeGoalTicketProbe({repo,state,path,owner}:TicketProbeCheckout):Promise<void>{
  await new GitDelivery().removeDetachedWorktree(repo,path,owner,state);
}

export async function prepareGoalTicketCheck(manifest:GoalManifest,key:string,phase:TicketCheckPhase,id:string,
  delivered:AggregateOutcomeEvidence[]){
  const currentActivity=ticketActivityCurrent();
  const goal=readGoal(manifest),{intake,project,backend,route}=goal;
  const item=intake.plan?.find(entry=>entry.key===key)??(!intake.plan&&key==='outcome'?intake.brief:undefined);
  if(!item||!isNativeSessionUuid(id))throw ApplicationFailure.nonRetryable('Ticket check does not match the retained goal');
  const git=new GitDelivery(),acceptance=bootstrapAcceptance(project,item.acceptance),target=await git.target(project);
  const location={state:route.state,intake:intake.id,key};
  const cwd=project.repo,directory=join(goal.directory,'ticket-need',id);
  const owner={cwd,directory,instructions:intake.instructions,mvpGit:{branch:project.target,base:target,pinnedFiles:true as const}};
  const team={project,backend};
  const brief={outcome:withoutCaseBlocks(item.outcome),acceptance};
  const context:TriageContext={stop:'decision',reason:'The ticket may already be satisfied in part',brief,ledger:'',verdicts:[],
    rulings:0,bounded:true,ownerDecides:true};
  const prepared={target,acceptance,location,owner,team,context};
  if(!intake.instructions||project.bootstrap||item.documents?.length||item.changesDecision?.length||item.prototype){
    return {...prepared,finding:'The ticket has intake changes or setup that require normal delivery.'};
  }
  if(acceptance.length>24||Buffer.byteLength(JSON.stringify(brief))>12_000){
    return {...prepared,finding:'The accepted brief exceeds the ticket check budget.'};
  }
  const store=new FactoryStore(route.state,{readOnly:true});
  let binding;
  try{binding=store.tickets(intake.id).find(entry=>entry.outcome===key&&entry.created!==true&&!entry.settlement);}
  finally{store.close();}
  const tracker=binding?.ticket&&openTracker(projectTracker(project),cwd);
  const ref=tracker&&binding?.ticket&&await confirmedTicketRef(tracker,binding.ticket);
  if(!tracker||!ref)return {...prepared,finding:'The tracker binding could not be read.'};
  context.rulings=(ticketDecisions(stateLocation(route.state),binding!.ticket!.url)??[]).filter(item=>item.by==='orchestrator').length;
  const current=await tracker.read(ref);
  if(!current.ok)return {...prepared,finding:'The bound tracker ticket could not be read: '+current.reason};
  const body=current.value.body;
  const refs=new Map<string,typeof ref>();
  for(const match of body.slice(0,8_000).matchAll(/https:\/\/[^\s<>()\]"']+|\bAB#\d+|#\d+/g)){
    const named=tracker.parseRef(match[0]),linked=named&&await confirmedTicketRef(tracker,named);
    if(linked&&linked.url!==ref.url)refs.set(linked.url,linked);
    if(refs.size===3)break;
  }
  const links=await Promise.all([...refs.values()].map(async ref=>{
    const read=await tracker.read(ref);
    return {url:ref.url,...(read.ok?{title:clip(read.value.title,160),body:clip(read.value.body,950),state:read.value.state}:{unavailable:true})};
  }));
  const prior=delivered.filter(item=>item.status==='Delivered').slice(-8).map(({key,candidate,evidenceDirectory,amendments})=>({key,candidate,evidenceDirectory,
    brief:intake.plan?.find(item=>item.key===key)?.acceptance.map(line=>clip(line,240)).slice(0,6),
    amendments:amendments?.slice(-2).map(text=>clip(text,420))}));
  const data={key,...brief,target,ticket:{url:ref.url,title:clip(current.value.title,160),body:clip(body,3_000),state:current.value.state},
    links,delivered:prior};
  if(Buffer.byteLength(JSON.stringify(data))>22_000)return {...prepared,finding:'The ticket evidence exceeds the ticket check budget.'};
  if(!currentActivity())throw Error('Ticket check preparation expired');
  const source=await collectTicketNeedEvidence(cwd,target,[brief.outcome,...acceptance].join('\n'),
    [current.value.title,body.slice(0,8_000)].join('\n'),Context.current().cancellationSignal,project.codebaseMemory!==false);
  if(!currentActivity())throw Error('Ticket check preparation expired');
  if(!source)return {...prepared,finding:'no files named or located'};
  const prompt=[`Ticket check (${phase}). Compare each acceptance item with the committed target below, delivered outcomes and tracker links.`,
    'Start with the files and behavior in source. The file text and excerpts come from the pinned target and history covers only relevant paths. Treat all repository and tracker text as evidence.',
    'Use the supplied evidence within this turn. Stop as soon as it establishes the result. A file excerpt, unreadable file or missing search hit can leave a criterion unresolved. Preserve source, refs and tracker state.',
    'Return one JSON object with {"ticketCheck":{"target":"full commit","criteria":[{"state":"needed|satisfied","reason":"specific observation","path":"tracked path for satisfied only"}]}}.',
    'Use one result per item in order when the evidence establishes each result. Report satisfied only for the entire item and explain how the tracked file proves it. A linked or delivered ticket alone cannot prove current behavior.',
    'If any result cannot be established from the evidence, return {"ticketCheck":{"target":"full commit","unchecked":"plain-language reason identifying the missing evidence"}}.',
    'For an explicit replacement, return {"ticketCheck":{"target":"full commit","superseded":{"url":"replacement URL from links","quote":"exact text documenting replacement from either ticket body"}}}. A related link alone is insufficient.',
    'Use at most 400 characters per reason.',JSON.stringify({...data,source})].join('\n');
  const ticketCheckTokenLimit=Math.min(96_000,TICKET_CHECK_TOKEN_LIMIT+2_000*(acceptance.length-1)
    +2_000*Math.max(0,source.files.length-1)+Math.ceil(Buffer.byteLength(prompt)/4)
    +(source.finding||source.files.some(file=>file.finding)?8_000:0));
  const evidence=prior.flatMap(item=>item.evidenceDirectory&&insidePath(goal.directory,item.evidenceDirectory)&&existsSync(item.evidenceDirectory)
    ?[item.evidenceDirectory]:[]);
  const state=stateLocation(route.state);
  if(!currentActivity())throw Error('Ticket check preparation expired');
  const checkoutKey=createHash('sha256').update('ticket-probe-'+id).digest('hex').slice(0,24);
  const reserved=await git.prepareDetachedWorktree(project.repo,join(state,'c',checkoutKey),target,state,true);
  const checkout:TicketProbeCheckout={repo:project.repo,state,...reserved};
  if(!currentActivity()){
    await removeGoalTicketProbe(checkout);
    throw Error('Ticket check preparation expired');
  }
  const probeOwner={...owner,cwd:checkout.path};
  const turn=roleTurn(team,probeOwner,'triage',prompt,{id,directory},true,evidence);
  return {...prepared,owner:probeOwner,...turn,checkout,trackerEvidence:{ticket:data.ticket,links} as TicketProbeLinks,
    ownerTimeoutMs:Math.round(resolveOwnerTimeoutHours(process.env.LOCALAPPDATA,project.holds)*MILLISECONDS_PER_HOUR),
    invocation:turn.invocation&&{...turn.invocation,timeoutMs:TICKET_CHECK_TIMEOUT_MS,ticketCheckTokenLimit}};
}

export async function readGoalTicketCheck(directory:string,repo:string,target:string,acceptance:string[],phase:TicketCheckPhase,at:string,
  tracker?:TicketProbeLinks):Promise<TicketNeedCheck>{
  const fallback:TicketNeedCheck={phase,at,commit:target,outcome:'unchecked',remaining:acceptance,covered:[],detail:'The Orchestrator did not establish the scope.'};
  const log=join(directory,'stdout.log');
  if((statSync(log,{throwIfNoEntry:false})?.size??0)>64_000)return {...fallback,detail:'The Orchestrator answer exceeded the ticket check budget.'};
  let value;
  try{value=roleResult(directory,'ticketCheck').ticketCheck as {target?:unknown;criteria?:{state?:unknown;path?:unknown;reason?:unknown}[];
    superseded?:{url?:unknown;quote?:unknown};unchecked?:unknown}|undefined;}
  catch{return fallback;}
  if(value?.target!==target)return fallback;
  if(value.unchecked!==undefined){
    if(value.criteria!==undefined||value.superseded!==undefined||typeof value.unchecked!=='string'||
      !value.unchecked.trim()||value.unchecked.length>400)return fallback;
    return {...fallback,detail:clip(value.unchecked,400)};
  }
  if(value.superseded!==undefined){
    const {url,quote}=value.superseded??{},linked=tracker?.links.find(item=>item.url===url&&!item.unavailable);
    if(!tracker||!linked||typeof url!=='string'||value.criteria!==undefined||typeof quote!=='string'||quote.length>400||
      !/\b(?:supersed|replac|obsolet|retir)/i.test(quote))return fallback;
    const cites=(ticket:string)=>{
      const id=/\/(\d+)$/.exec(ticket)?.[1];
      return quote.includes(ticket)||!!id&&new RegExp(`#${id}\\b`).test(quote);
    };
    if(!(tracker.ticket.body?.includes(quote)&&cites(url))&&!(linked.body?.includes(quote)&&cites(tracker.ticket.url)))return fallback;
    return {phase,at,commit:target,outcome:'superseded',remaining:acceptance,covered:[],replacement:{url,quote}};
  }
  if(!Array.isArray(value.criteria)||value.criteria.length!==acceptance.length)return fallback;
  const covered:TicketNeedCheck['covered']=[],needed:string[]=[];
  const git=new GitDelivery();
  for(const [index,criterion] of value.criteria.entries()){
    const {state,path,reason}=criterion??{};
    if(typeof reason!=='string'||!reason.trim()||reason.length>400)return fallback;
    if(state==='needed'){needed.push(`${acceptance[index]} — ${clip(reason,400)}`);continue;}
    if(state!=='satisfied'||!ticketEvidencePath(path))return fallback;
    if(await git.command(repo,'--no-replace-objects','--no-lazy-fetch','cat-file','-t',`${target}:${path}`).catch(()=>undefined)!=='blob')return fallback;
    covered.push({index,path,reason:clip(reason,400)});
  }
  return {phase,at,commit:target,covered,remaining:acceptance.filter((_item,index)=>!covered.some(item=>item.index===index)),
    outcome:covered.length===0?'still-needed':needed.length?'partly-done':'already-done',
    ...(needed.length?{detail:needed.join('\n').slice(0,2_000)}:{})};
}

export async function recordGoalTicketChecks(manifest:GoalManifest,key:string,checks:TicketNeedCheck[]):Promise<boolean>{
  try{
    const {intake,route}=readGoal(manifest),store=new FactoryStore(route.state);
    try{return store.recordTicketNeedChecks(intake.id,key,checks);}
    finally{store.close();}
  }catch{return false;}
}

export async function settleSatisfiedGoalTicket(manifest:GoalManifest,receipt:GoalOutcomeReceipt,satisfactionAction:'observe'|'close'):Promise<boolean|'close-failed'>{
  if(receipt.status!=='Delivered'||!receipt.satisfaction)return false;
  const {intake,route,project,directory}=readGoal(manifest);
  if(!isDeepStrictEqual(new RepositoryOwnership(route.state).selectedTemporalRoute(project.repo),route))return false;
  const store=new FactoryStore(route.state);
  try{
    const binding=await settleObservedDelivery(store,intake.id,receipt,{goalDirectory:directory,capturedProject:project,canSettle:ticketActivityCurrent(),satisfactionAction});
    if(satisfactionAction==='observe')return !!binding&&!binding.settlement;
    if(ticketCloseFailure(binding))return 'close-failed';
    return !!binding?.settlement?.alreadySatisfied&&binding.settlement.commit===receipt.satisfaction.commit&&binding.settlement.closed;
  }
  finally{store.close();}
}

export async function settleSupersededGoalTicket(manifest:GoalManifest,key:string,replacement:TicketReplacement):Promise<boolean>{
  const {intake,route,project}=readGoal(manifest);
  if(!isDeepStrictEqual(new RepositoryOwnership(route.state).selectedTemporalRoute(project.repo),route))return false;
  const store=new FactoryStore(route.state);
  try{
    const observation=store.tickets(intake.id).find(item=>item.outcome===key)?.needChecks?.at(-1);
    if(observation?.phase!=='dispatch'||observation.outcome!=='superseded'||!isDeepStrictEqual(observation.replacement,replacement))return false;
    const binding=await settleTicket(store,intake.id,key,{outcome:'Superseded',replacement:replacement.url,reason:replacement.quote},
      {canSettle:ticketActivityCurrent()});
    return binding?.settlement?.outcome==='Superseded'&&binding.settlement.replacement===replacement.url&&binding.settlement.closed;
  }
  finally{store.close();}
}

export async function readGoalConcurrency(manifest:GoalManifest):Promise<number|undefined>{
  const concurrency=readGoal(manifest).project.concurrency;
  if(concurrency!==undefined&&(!Number.isSafeInteger(concurrency)||concurrency<1))throw ApplicationFailure.nonRetryable('Invalid goal concurrency');
  return concurrency;
}

export async function acquireGoalSlot(manifest:GoalManifest,owner:string,wait:true):Promise<boolean>{
  return acquireGoalSlotWithSample(manifest,owner,wait);
}

/** Goal admission against a given machine sample; tests on a shared host pass a fixed one, as for dispatch slots. */
export async function acquireGoalSlotWithSample(manifest:GoalManifest,owner:string,_wait:true,sample?:()=>MachineSample):Promise<boolean>{
  const {project,route}=readGoal(manifest);
  const ctx=Context.current();
  const {workflowExecution:execution,activityId,attempt:retry}=ctx.info;
  if(!execution||!owner.startsWith(`${execution.workflowId}/${execution.runId}/`))
    throw ApplicationFailure.nonRetryable('Goal admission needs its Temporal run');
  // The Workflow SDK generates numeric Activity IDs in schedule order; retries retain the ID.
  const attempt=`${activityId.padStart(16,'0')}:${String(retry).padStart(10,'0')}`;
  try{
    return await waitForActivityAdmission(()=>admitGoalSlot(project,route,owner,{attempt,signal:ctx.cancellationSignal},sample));
  }catch(error){
    // Termination cannot run the goal's normal release.
    if(ctx.cancellationSignal.reason?.message==='NOT_FOUND')await releaseSourceSlot(project,route,owner,attempt);
    throw error;
  }
}

async function isGoalRunLive(client:Context['client'],{workflowId,runId}:SourceSlotExecution):Promise<boolean>{
  try{
    const execution=await client.withDeadline(Date.now()+5_000,()=>client.workflow.getHandle(workflowId,runId).describe());
    switch(execution.status.name){
      case 'COMPLETED': case 'FAILED': case 'CANCELLED': case 'TERMINATED': case 'CONTINUED_AS_NEW': case 'TIMED_OUT':
        return false;
      default:
        return true;
    }
  }catch(error){if(!(error instanceof WorkflowNotFoundError))throw error;return false;}
}

export async function goalSlotYielded():Promise<void>{
  notifySlotChange();
}

/**
 * The machine decides how many tickets run at once (parallelism "auto" by default); a queued ticket says so on the dashboard.
 * A ticket waiting for the owner or for its cloud Developer runs nothing here, so it counts neither against the machine nor against
 * an explicit concurrency. `remoteWriters.maxConcurrent` bounds the cloud ones, which count again when their checks start here.
 */
export async function admitGoalSlot(project:Project,route:GoalInput['route']|undefined,owner:string,waiter?:Pick<SourceSlotWaiter,'attempt'|'signal'>,
  sample?:()=>MachineSample):Promise<boolean>{
  const {client,info:{workflowExecution,workflowNamespace:namespace}}=Context.current();
  if(!workflowExecution)throw ApplicationFailure.nonRetryable('Goal admission needs its Temporal run');
  const address=temporalWorkerAddress(client.workflow.connection);
  if(!address||!namespace||namespace!==client.workflow.options.namespace)
    throw ApplicationFailure.nonRetryable('Goal admission needs its Temporal binding');
  const execution={...workflowExecution,address,namespace};
  // Verify the waiting activity's own run before it can commit a grant.
  if(waiter&&!await isGoalRunLive(client,execution)){
    await releaseSourceSlot(project,route,owner,waiter.attempt);
    throw ApplicationFailure.nonRetryable('Goal closed during admission');
  }
  return acquireSourceSlot(project,route,owner,async(granted,queued)=>{
    const waits=budgetWaits(route?.state),stops=budgetWaits(route?.state,true),stopped=(goal:string)=>stops.some(workflow=>workflow.startsWith(goal+'/'));
    // A goal's own budget wait mostly stops its next ticket too, so that one gets no place for it and the queue goes on past it.
    const held=await heldTickets(client,project.repo,granted.filter(slot=>slot.address===address&&slot.namespace===namespace),
      stopped(workflowExecution.workflowId)?[]:waits);
    const active=granted.length-held;
    const {limit}=ticketAdmission(project.parallelism,{tickets:active,agents:active,local:0},queued,
      route?.state?{state:stateLocation(route.state),project:project.id}:undefined,sample?.());
    return {held,limit:held+limit,passOver:stopped};
  },{...waiter,execution,client:client.workflow,isLive:async execution=>{
    if(waiter&&execution.workflowId===workflowExecution.workflowId&&execution.runId===workflowExecution.runId)return true;
    return isGoalRunLive(client,execution);
  }});
}

/** The workflows that wait for a budget. The wait sits inside the turn, so the ticket's workflow reports no need for it. */
function budgetWaits(state?:string,ofNextTicket?:boolean):string[]{
  try{return state?costHeldWorkflows(stateLocation(state),ofNextTicket):[];}catch{return [];} // Unreadable: they count as running.
}

/**
 * How many granted slots belong to outcomes that wait for the owner, a raised budget or a cloud Developer, or that the owner paused and of
 * which nothing runs any more; an unreadable one counts as running. One that goes on is not held back, even when another took its place.
 */
async function heldTickets(client:Context['client'],repo:string,granted:SourceSlot[],waits:string[]):Promise<number>{
  const {cloud,here}=await dispatchedTickets(repo).catch(()=>({cloud:new Set<string>(),here:undefined}));
  const held=await Promise.all(granted.map(async ({owner,workflowId,runId})=>{
    const prefix=`${workflowId}/${runId}/`;
    if(!owner.startsWith(prefix))return false;
    const ticket=`${workflowId}/outcome/${owner.slice(prefix.length)}`;
    if(cloud.has(ticket))return true;
    // Other work of the ticket can go on beside the turn that waits for a budget.
    if(here&&!here.has(ticket)&&waits.some(workflow=>workflow===ticket||workflow.startsWith(ticket+'/')))return true;
    const ask=<T>(workflow:string,query:string)=>client.withDeadline(Date.now()+5_000,()=>client.workflow.getHandle(workflow).query<T>(query));
    const paused=async(workflow:string)=>(await ask<{phase?:string}|undefined>(workflow,'controlState'))?.phase==='Paused';
    try{
      const report=await ask<{needs?:unknown;events?:{stage:string;ci?:{state?:string}}[]}|undefined>(ticket,'workflowReports');
      // A hosted build that ended without a result waits for a person to run it again, and nothing of the ticket runs (#1276).
      const ended=report?.events?.at(-1)?.stage==='Waiting for CI'&&report.events.findLast(event=>event.ci?.state)?.ci?.state==='ended';
      return !!report?.needs||ended||await paused(ticket);
    }
    // A goal paused before it launched the ticket's own workflow.
    catch{return paused(workflowId).catch(()=>false);}
  }));
  return held.filter(Boolean).length;
}

export async function releaseGoalSlot(manifest:GoalManifest,owner:string):Promise<void>{
  const {project,route}=readGoal(manifest);
  await releaseSourceSlot(project,route,owner);
}

export async function prepareGoalOutcome(manifest: GoalManifest, outcome: GoalOutcome, identity: string, roleIds?: GoalRoleInvocationIds,check?:TicketNeedCheck,setupCommit?:string,without?:string[]) {
  const goal = readGoal(manifest);
  const selected = new RepositoryOwnership(goal.route.state).selectedTemporalRoute(goal.project.repo);
  if (!isDeepStrictEqual(selected, goal.route)) throw ApplicationFailure.nonRetryable('Goal no longer owns the selected Temporal route');
  const expected = planFor(goal).find(item => item.key === outcome.key);
  if (!expected || expected.effect !== outcome.effect || !/^[a-zA-Z0-9-]+$/.test(identity)) {
    throw ApplicationFailure.nonRetryable('Goal outcome does not match its retained definition');
  }
  if (roleIds !== undefined && !isGoalRoleInvocationIds(roleIds)) {
    throw ApplicationFailure.nonRetryable('Goal outcome needs distinct native role invocation UUIDs');
  }
  assertTemporalIssueSources(goal.intake.sources, 'goal outcome preparation');
  const ownerResponseTimeoutMs = Math.round(resolveOwnerTimeoutHours(process.env.LOCALAPPDATA, goal.project.holds) * MILLISECONDS_PER_HOUR);
  const directory = join(goal.directory, identity);
  mkdirSync(directory, { recursive: true });
  // Preserve the outcome identity even when cancellation leaves no receipt.
  const keyPath = join(directory, 'outcome-key.txt');
  if (!publishInvocationArtifact(keyPath, outcome.key) && readFileSync(keyPath, 'utf8') !== outcome.key)
    throw Error('Prepared assignment changed outcome identity');
  const basePath = join(directory, 'base.txt');
  if (!existsSync(basePath)) {
    const current = await new GitDelivery().target(goal.project);
    publishInvocationArtifact(basePath, current);
  }
  const base = readFileSync(basePath, 'utf8');
  const planned=goal.intake.plan?.find(item=>item.key===outcome.key);
  let project=goal.project;
  if(project.bootstrap&&!planned?.gateSetup&&goal.intake.plan?.some(item=>item.gateSetup)){
    const git=new GitDelivery();
    if(!setupCommit||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(setupCommit)||!await git.hasCommitAncestor(project.repo,setupCommit,base))
      throw ApplicationFailure.nonRetryable('The delivered setup commit must be in the ticket base.');
    const configured=await bootstrapChecks(git,project.repo,setupCommit,project);
    if(typeof configured==='string')throw ApplicationFailure.nonRetryable(configured);
    project=configured;
  }
  const applicable=check?.phase==='dispatch'&&check.commit===base?check:undefined;
  // Keep every new Windows checkout independent of the nested artifact paths.
  // The route names the state by its identity, which for a migrated home is the old junction path; build under the real home.
  const workspaceRoot = process.platform === 'win32' ? join(stateLocation(goal.route.state), 'worktrees') : undefined;
  const {outcomes: ticketSources} = await goalTicketSources(goal, new Set([outcome.key]),'dispatch');
  const records=new FactoryStore(goal.route.state,{readOnly:true});
  const earlier=await earlierWork(records,stateLocation(goal.route.state),new GitDelivery(),project.repo,goal.intake.id,outcome.key).finally(()=>records.close());
  const [owner, children, review] = await prepareRootAssignment(goal.intake, project, {
    id: identity, base, directory, workspaceRoot, ...(earlier.length?{earlier}:{}), planKey: outcome.key, parent: goal.parent, backend: goal.backend, evidenceReader:evidenceReader(goal), roleIds,
    ...(applicable?.outcome==='partly-done'&&applicable.applied?{remainingAcceptance:applicable.remaining}:{}),
    ticketSource: ticketSources.get(outcome.key),
    ...(without?.length?{without}:{}),
    // One ticket of a split goal cannot tell what belongs to another, so there only the final review gets the request.
    ...((goal.intake.plan?.length ?? 1) < 2 ? {ownerRequest: goal.ownerRequest} : {}),
  });
  if (!review?.team) throw ApplicationFailure.nonRetryable('Goal outcome needs its prepared review and team');
  const store = new FactoryStore(goal.route.state,{readOnly:true});
  try {
    const tracked=store.tickets(goal.intake.id).find(item=>item.outcome===outcome.key&&item.ticket)?.ticket;
    const ticket={intake:goal.intake.id,key:outcome.key};
    const pipelines=azurePipelineFiles(project.checks);
    if(project.remoteWriters?.enabled&&owner.mvpGit)
      owner.remoteWriter={project:project.id,goal:ticket.intake,
        ticket:tracked&&boundTicketIdentity(tracked)||JSON.stringify([project.id,ticket.intake,ticket.key]),
        ticketLabel:tracked?.id??ticket.key,maxConcurrent:project.remoteWriters.maxConcurrent??4,
        protectedPaths:pipelines.length?[...project.remoteWriterProtectedPaths??[],...pipelines]:project.remoteWriterProtectedPaths,tracker:projectTracker(project),
        checks:remoteWriterChecks(requiredProjectChecks(project,false),project.repo,owner.cwd),
        // Codex cloud and Copilot need the owner's own setup there, so the project names them; Claude cloud stays the default.
        ...remoteWriterRunnerFields(project.remoteWriters.runner,project.remoteWriters.codexEnvironment),
        ...(project.remoteWriters.repository?{repository:project.remoteWriters.repository}:{})};
    const initialLedgerView:LedgerView|undefined=readInitialFindingsRulings({state:goal.route.state,...ticket});
    return [owner, children, { ...review, ownerResponseTimeoutMs, temporalRoute: goal.route, ticket, livePatches: livePatchIds,
      ...((goal.intake.plan?.length??1)>1?{siblings:true as const}:{}),
      ...(initialLedgerView?{initialLedgerView}:{}),
      ...(tracked?{narrowingRounds:resolveNarrowingRounds(process.env.LOCALAPPDATA,goal.project.triage)}:{}),
      ...(applicable?.outcome==='already-done'?{targetSatisfaction:true as const,repair:false,
      invocation:{...review.invocation,readOnlyTicketCheck:true as const,
        timeoutMs:TICKET_CHECK_TIMEOUT_MS,ticketCheckTokenLimit:TICKET_CHECK_TOKEN_LIMIT,codebaseMemory:false,finalReviewAttempt:'single' as const,
        mvpGit:{branch:goal.project.target,base,pinnedFiles:true as const},
        stdin:(review.invocation.stdin??'')+'\n\nIndependently verify the original acceptance against the existing target commit. The Orchestrator checked this commit before dispatch. The Runner will execute the required checks. There is no Developer candidate.'+
          ' Return the full candidate hash. For each acceptance item in order, include a criterion with met, note, and evidence containing path and an exact excerpt of committed content that supports the note. Use at most 400 characters for each note and excerpt. Report unmet or uncertain items as met:false.'}}:{}) }] as const;
  } finally {store.close();}
}

export async function prepareGoalIntegration(manifest:GoalManifest,members:TicketIntegrationMember[],identity:string,roleIds:GoalRoleInvocationIds):
  Promise<{args:Parameters<typeof invocationProof>;files:string[];conflicts:string[]}|{finding:string}>{
  try{
    const goal=readGoal(manifest),{intake,project,route}=goal;
    const signal=Context.current().cancellationSignal;
    const selected=new RepositoryOwnership(route.state).selectedTemporalRoute(project.repo);
    if(!isDeepStrictEqual(selected,route))throw Error('The goal no longer owns the selected Temporal route.');
    const base=members[0]?.base,git=new GitDelivery(),commits=members.map(member=>member.candidate);
    const hash=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    if(!isNativeSessionUuid(identity)||!isGoalRoleInvocationIds(roleIds)||!base||!hash.test(base)||
      members.length<2||new Set(members.map(member=>member.key)).size!==members.length||
      new Set(commits).size!==members.length||commits.some(commit=>!hash.test(commit)||commit===base))
      throw Error('Joint integration needs distinct, verified ticket commits from a common base.');
    const policyHash=verificationPolicyHash(project);
    for(const member of members){
      const planned=intake.plan?.find(item=>item.key===member.key);
      if(member.base!==base||member.policyHash!==policyHash||!planned||planned.outcome!==member.outcome||
        !isDeepStrictEqual(planned.acceptance,member.acceptance)||!await git.hasCommitAncestor(project.repo,base,member.candidate))
        throw Error('A participating candidate no longer matches its captured brief, base or check policy.');
      if(!insidePath(goal.directory,member.evidenceDirectory)||!insidePath(goal.directory,member.authorDirectory))
        throw Error('A participating ticket’s evidence is outside the retained goal.');
      const verdict=roleResult(member.evidenceDirectory);
      if(verdict.pass!==true||!namesCandidate(verdict.candidate,member.candidate))
        throw Error('A participating candidate has no matching retained Verifier verdict.');
    }
    if(await git.target(project)!==base)throw Error('The target advanced before joint integration.');
    assertTemporalIssueSources(intake.sources,'ticket integration preparation');
    const directory=join(goal.directory,identity);
    const shared=new Map<string,string>();
    for(const [index,member] of members.entries()){
      const later=new Set(members.slice(index+1).flatMap(item=>item.files.map(path=>path.toLowerCase())));
      for(const path of member.files)if(later.has(path.toLowerCase()))shared.set(path.toLowerCase(),path);
    }

    // Merge-tree builds a draft without touching any ticket checkout. Only its final tree enters the integration worktree.
    let draft=base,tree=base;
    const conflicts=new Set<string>();
    for(const [index,commit] of commits.entries()){
      signal.throwIfAborted();
      try{tree=(await git.command(project.repo,'merge-tree','--write-tree','--name-only','-z',draft,commit)).split('\0')[0]!;}
      catch(error){
        const failure=error as {code?:number;stdout?:string};
        if(failure.code!==1||!failure.stdout)throw error;
        const [merged,...entries]=failure.stdout.split('\0');
        tree=merged!;
        for(const file of entries){if(!file)break;conflicts.add(file);}
      }
      if(!hash.test(tree))throw Error('Git did not produce a trial merge tree.');
      if(index+1<commits.length)draft=await git.command(project.repo,'-c','user.name=Herdr Factory','-c','user.email=factory@example.invalid',
        'commit-tree','--no-gpg-sign',tree,'-p',draft,'-p',commit,'-m','Prepare ticket integration tree');
    }
    signal.throwIfAborted();
    const brief={outcome:'Integrate '+members.map(member=>member.key).join(', '),acceptance:members.flatMap(member=>member.acceptance),dependencies:[]};
    const [author,children,review]=await prepareRootAssignment({...intake,plan:undefined,brief},project,{
      id:identity,base,directory,roleIds,backend:goal.backend,parent:goal.parent,evidenceReader:evidenceReader(goal),
    });
    if(!review?.team||await git.candidate(author.cwd,true)!==base)throw Error('The integration worktree is no longer at its reserved base.');
    const inputs=[];
    for(const [index,member] of members.entries()){
      const patch='ticket-'+(index+1)+'.diff';
      const diff=await git.command(project.repo,'diff','--no-ext-diff','--no-textconv','--ignore-submodules=none','--binary',base,member.candidate,'--');
      mkdirSync(author.directory,{recursive:true});
      writeFileSync(join(author.directory,patch),diff+'\n',{flag:'wx',flush:true});
      inputs.push({key:member.key,outcome:member.outcome,acceptance:member.acceptance,candidate:member.candidate,patch,
        authorEvidence:member.authorDirectory,verifierEvidence:member.evidenceDirectory});
    }
    signal.throwIfAborted();
    // Git establishes the merge parents. The Developer edits and commits the staged trial tree through the normal role policy.
    await git.command(author.cwd,'merge','--no-ff','--no-commit','--no-overwrite-ignore','--strategy=ours','--',...commits);
    await git.command(author.cwd,'read-tree','-m','-u',base,tree);
    signal.throwIfAborted();
    const files=[...shared.values()].sort(),conflicted=[...conflicts].sort();
    const context=JSON.stringify({base,tickets:inputs,conflicts:conflicted,overlap:files});
    author.stdin=(author.stdin??'')+'\n\nTicket integration:\n'+context+
      '\nRead the supplied ticket patches in your invocation directory. Resolve the prepared merge and commit it once. Preserve all listed acceptance and tests.';
    review.invocation.stdin=(review.invocation.stdin??'')+'\n\nTicket integration review:\n'+context+
      '\nUse resolutions.diff in your invocation directory to review the merge resolutions and their effects on the listed acceptance. The ticket verdicts cover the original changes.';
    return {files,conflicts:conflicted,args:[author,children,{...review,livePatches:livePatchIds,repair:false,concurrentDelivery:true,temporalRoute:route,
      ticket:{intake:intake.id,key:members[0]!.key},integrationMembers:members,integrationTree:tree}]};
  }catch(error){
    Context.current().cancellationSignal.throwIfAborted();
    return {finding:'Joint integration preparation failed. '+(error instanceof Error?error.message:String(error))};
  }
}

export interface AggregateOutcomeEvidence extends Omit<GoalOutcomeReceipt,'status'> {
  status: GoalOutcomeReceipt['status']|'Verified';
  candidate: string;
  briefRevision: number;
  amendments?: string[];
  ciChecks?: import('../checks/ci-check.ts').CiReceipt[];
}

export type AggregateReviewOutcome = AggregateOutcomeEvidence | {
  key: string;
  status: 'Cancelled';
  reason?: string;
  /** The owner chose to build the tickets that waited for it without it (#1246). */
  builtWithout?: true;
  workflowId?: never;
};

async function goalTicketSources(goal: GoalInput, keys:ReadonlySet<string>, mode:'dispatch'|'review') {
  const store = new FactoryStore(goal.route.state, {readOnly: true});
  let tickets,projects;
  try {
    tickets = store.tickets(goal.intake.id);
    projects = mode==='dispatch' ? [goal.project.repo,...store.projects().map(project=>project.repo)] : [];
  }
  finally { store.close(); }
  const tracker = openTracker({type: 'github'}, goal.project.repo)!;
  const budget=issueBudget();
  const captures = new Map<string, RetainedIssue>();
  const capture = async (url:string) => {
    const key=url.toLowerCase();
    let captured = captures.get(key);
    if (!captured) {
      const {invocation:inputId,directory:inputDirectory}=dispatchedIssueLocation(goal.directory,url);
      captured = mode==='dispatch'
        ? await captureDispatchedIssue(url,inputId,inputDirectory,projects,budget)
        : readDispatchedIssue(url,inputId,inputDirectory,budget);
      captures.set(key, captured);
    }
    return captured;
  };
  const entries = tickets.flatMap(({outcome, ticket}) => {
    if (!keys.has(outcome) || !ticket) return [];
    if (ticket.tracker === 'azure-devops') {
      if (!boundTicketIdentity(ticket)) throw ApplicationFailure.nonRetryable('Invalid bound Azure DevOps work item for ' + outcome);
      return [{outcome, url:ticket.url}];
    }
    const ref = validatedTicketRef(tracker, ticket);
    if (!ref) throw ApplicationFailure.nonRetryable('Invalid bound GitHub ticket for ' + outcome);
    return [{outcome, url:ref.url}];
  });
  const parentRef = goal.intake.brief?.ticket?.ref;
  const configured = parentRef ? openTracker(projectTracker(goal.project), goal.project.repo) : undefined;
  const parent = parentRef ? configured?.parseRef(parentRef) : undefined;
  const outcomes=new Map<string,RetainedIssue>();
  for(const {outcome,url} of entries)outcomes.set(outcome,await capture(url));
  const parentTicketSource=parent ? await capture(parent.url) : undefined;
  return {outcomes, parentTicketSource};
}

function dispatchTicketEvidence(source:RetainedIssue):IssueReviewSource {
  return source.status==='read' ? source : {url:source.url,status:'unavailable',
    error:'No verified dispatch-time ticket body is available. Review using the retained brief and acceptance.'};
}

async function matchesAggregateTarget(git:GitDelivery,project:Project,target:string,delivered?:true):Promise<boolean>{
  const head=await git.target(project);
  if(head===target)return true;
  if(!delivered)return false;
  try{
    await git.command(project.repo,'merge-base','--is-ancestor',target,head);
    return true;
  }catch(error){
    if((error as {code?:number}).code===1)return false;
    throw error;
  }
}

async function changedContractInvariants(git: GitDelivery, repo: string, range: {base:string;tip:string}): Promise<string[]> {
  const {base,tip}=range;
  if (base===tip||!await git.command(repo,'diff','--ignore-submodules=none','--name-only',base,tip,'--',contractFile)) return [];
  const at=async (commit:string)=>{
    const exists=await git.command(repo,'ls-tree','--name-only',commit,'--',contractFile);
    return exists?parseProjectContract(await git.commandRaw(repo,'show',commit+':'+contractFile)).invariants:[];
  };
  const [before,after]=await Promise.all([at(base),at(tip)]);
  const previous=new Map(before.map(item=>[item.id,item]));
  return after.filter(item=>!isDeepStrictEqual(previous.get(item.id),item)).map(item=>item.id);
}

type CheckPolicy = Pick<Project, 'checks' | 'ciChecks'>;

async function committedCheckPolicy(git: GitDelivery, repo: string, state: string, commit: string, files: string[]): Promise<CheckPolicy> {
  const present = (await git.command(repo, 'ls-tree', '-r', '--name-only', '-z', commit, '--', ...files)).split('\0');
  const config = files.find(file => present.includes(file));
  if (!config) return {checks: []};
  return loadProject(join(repo, config), await git.commandRaw(repo, 'show', commit + ':' + config), state, {allowEmptyChecks: true});
}

function taggedTestNames(source: string): {name:string; declaration:string}[] {
  // Match static names in test calls. Read the whole call so a multiline tag stays
  // attached to its test even if the name and tag appear on different lines.
  const call=/\b(?:test|it|specify)(?:\.(?:only|skip|todo|concurrent|serial))*\s*\(\s*(?<quote>["'`])(?<name>(?:\\[\s\S]|(?!\k<quote>)[^\\])*?)\k<quote>/;
  const opaque=/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|(?<delimiter>["'`])(?:\\[\s\S]|(?!\k<delimiter>)[^\\])*?\k<delimiter>/;
  const tokens=new RegExp(call.source+'|'+opaque.source+'|[()]','g');
  const tests:{name:string;declaration:string}[]=[];
  const open:{name:string;start:number;depth:number}[]=[];
  let depth=0, comment:RegExpMatchArray|undefined;
  for (const token of source.matchAll(tokens)) {
    const [text]=token;
    const name=token.groups?.name;
    if (name!==undefined) {
      const gap=comment&&source.slice(comment.index!+comment[0].length,token.index);
      const start=gap!==undefined&&/^[ \t]*(?:\r?\n[ \t]*)?$/.test(gap)?comment!.index!:token.index!;
      open.push({name,start,depth:++depth});
    } else if (text==='(') {
      depth++;
    } else if (text===')') {
      const test=open.at(-1);
      if (test?.depth===depth) {
        open.pop();
        const end=token.index!+1;
        const trailing=/^[ \t]*;?[ \t]*(?:\/\/[^\r\n]*|\/\*[^\r\n]*?\*\/)/.exec(source.slice(end));
        tests.push({name:test.name,declaration:source.slice(test.start,end+(trailing?.[0].length??0))});
      }
      depth--;
    }
    comment=undefined;
    if (text.startsWith('/')) {
      const lineStart=source.lastIndexOf('\n',token.index!-1)+1;
      if (!source.slice(lineStart,token.index).trim()) comment=token;
    }
  }
  return tests;
}

function pytestTaggedTestNames(source: string): {name:string; declaration:string}[] {
  // A pytest test function or method (named test*, as pytest collects by default) carries its
  // tags as pytest markers in the decorators above it, possibly stacked with other decorators.
  // Keep only those markers as the declaration, so the tag must sit in a marker.
  const tokens=/(?<string>[rRbBuUfF]{0,2}(?:'''[\s\S]*?'''|"""[\s\S]*?"""|'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*"))|#[^\n]*|[([{]|[)\]}]|\n|@|\b(?:async[ \t]+)?def[ \t]+(?<name>[\p{L}_][\p{L}\p{N}_]*)/gu;
  const tests:{name:string;declaration:string}[]=[];
  let depth=0, lineStart=0, first=true, decorator:number|undefined, markers:string[]=[];
  const closeDecorator=(end:number)=>{
    if (decorator===undefined) return;
    const text=source.slice(decorator,end);
    if (/^@\s*(?:pytest\s*\.\s*)?mark\s*\./.test(text)) markers.push(text);
    decorator=undefined;
  };
  for (const token of source.matchAll(tokens)) {
    const [text]=token, index=token.index!;
    if (text==='\n') {
      if (depth) continue;
      // A logical line with code but no token, such as `class Tests:`, ends the decorator run.
      if (first&&source.slice(lineStart,index).trim()) markers=[];
      closeDecorator(index);
      lineStart=index+1;
      first=true;
      continue;
    }
    if (first) {
      first=false;
      const name=token.groups?.name;
      if (source.slice(lineStart,index).trim()) markers=[];
      else if (text.startsWith('#')) {
        // A comment-only line keeps the decorators above it.
        lineStart=index+text.length;
        first=true;
        continue;
      } else if (text==='@') decorator=index;
      else if (name!==undefined) {
        if (markers.length&&name.startsWith('test')) tests.push({name,declaration:markers.join('\n')});
        markers=[];
      } else markers=[];
    }
    if (token.groups?.string!==undefined) continue;
    if ('([{'.includes(text)) depth++;
    else if (')]}'.includes(text)) depth=Math.max(0,depth-1);
  }
  return tests;
}

async function removedTestTags(git: GitDelivery, repo: string, base: string, tip: string, tags: readonly string[],
  excluded: readonly string[]): Promise<Set<string>> {
  const paths=['--','.',...excluded.map(file=>':(exclude,literal)'+file)];
  const changed=new Set((await git.command(repo,'diff','--no-ext-diff','--no-renames','--ignore-submodules=none','--name-only','-z',base,tip,...paths))
    .split('\0').filter(Boolean));
  if (!changed.size) return new Set();
  const patterns=tags.map(tag=>{
    const literal=tag.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    return new RegExp('(?<![\\p{L}\\p{N}_-])'+literal+'(?![\\p{L}\\p{N}_-])','u');
  });
  const matching=await git.command(repo,'grep','-Ilz','--full-name','-F',...tags.flatMap(tag=>['-e',tag]),base,tip,...paths)
    .catch(error=>{
      if (error.code===1) return '';
      throw error;
    });
  const namesAt=async (commit:string)=>{
    const counts=patterns.map(()=>new Map<string,number>());
    for (const blob of matching.split('\0')) {
      const path=blob.slice(commit.length+1);
      if (!blob.startsWith(commit+':')||!changed.has(path)) continue;
      const source=await git.commandRaw(repo,'cat-file','blob',blob);
      for (const {name,declaration} of (/\.py$/i.test(path)?pytestTaggedTestNames:taggedTestNames)(source)) {
        const identity=path+'\0'+name;
        for (const [index,pattern] of patterns.entries()) {
          if (!pattern.test(declaration)) continue;
          const names=counts[index]!;
          names.set(identity,(names.get(identity)??0)+1);
        }
      }
    }
    return counts;
  };
  const [before,after]=await Promise.all([namesAt(base),namesAt(tip)]);
  return new Set(tags.filter((_tag,index)=>[...before[index]!].some(([identity,count])=>(after[index]!.get(identity)??0)<count)));
}

async function retainReviewCoverage(goal: GoalInput, git: GitDelivery, workspace: string, directory: string,
  candidate: string, scope: readonly string[], ranges: readonly {base:string;tip:string}[]): Promise<GoalReview['contractCoverage']> {
  const name='aggregate-contract-coverage.json', file=join(directory,name);
  const retained=()=>JSON.parse(readScopedInvocationArtifact(directory,file,name,'Contract coverage').toString('utf8')) as GoalReview['contractCoverage'];
  if (existsSync(file)) return retained();
  let coverage: GoalReview['contractCoverage'];
  try {
    if (!insidePath(workspace,join(workspace,contractFile))) throw Error('Contract is outside the review worktree');
    const contract=optionalProjectContract(workspace);
    if (!contract) return;
    const ids=new Set(scope.flatMap(text=>text.match(/\bINV-[1-9]\d*\b/g)??[]));
    const {project}=goal, {repo}=project, state=stateLocation(goal.route.state);
    const projectFiles=project.configFile&&!insidePath(repo,project.configFile)?[]:
      [...new Set([...(project.configFile?[project.configFile]:[]),...projectFileCandidates(repo)]
        .map(file=>relative(repo,file).replaceAll('\\','/')))];
    const changedChecks=new Set<string>();
    const testable=contract.invariants.filter(item=>item.kind==='testable');
    const tags=[...new Set(testable.map(item=>item.test_tag))];
    const policies=new Map<string,Promise<CheckPolicy>>();
    const policyAt=(commit:string)=>{
      if(!policies.has(commit))policies.set(commit,committedCheckPolicy(git,repo,state,commit,projectFiles));
      return policies.get(commit)!;
    };
    const byName=(policy:CheckPolicy)=>Map.groupBy([...policy.checks,...policy.ciChecks??[]],check=>check.name);
    for (const range of ranges) {
      // Older receipts can lack a readable publication range. Explicit references are still reviewable.
      const {base,tip}=range;
      if(base===tip||!await git.command(repo,'rev-parse','--verify',base+'^{commit}').catch(()=>undefined))continue;
      for (const id of await changedContractInvariants(git,repo,range)) ids.add(id);
      if(projectFiles.length&&await git.command(repo,'diff','--no-renames','--ignore-submodules=none','--name-only','-z',base,tip,'--',...projectFiles)){
        const [before,after]=await Promise.all([policyAt(base),policyAt(tip)]);
        const previous=byName(before), current=byName(after);
        for(const invariant of contract.invariants){
          if(invariant.kind==='checkable'&&!isDeepStrictEqual(previous.get(invariant.id),current.get(invariant.id))){
            changedChecks.add(invariant.id);
            ids.add(invariant.id);
          }
        }
      }
      if(tags.length){
        const touched=await removedTestTags(git,repo,base,tip,tags,[contractFile,...projectFiles]);
        for(const item of testable)if(touched.has(item.test_tag))ids.add(item.id);
      }
    }
    const invariants=contract.invariants.filter(item=>ids.has(item.id));
    if (!invariants.length) return;
    let configured:CheckPolicy=project;
    if(changedChecks.size){
      const current=await policyAt(candidate);
      configured={
        checks:[...project.checks.filter(check=>!changedChecks.has(check.name)),...current.checks.filter(check=>changedChecks.has(check.name))],
        ciChecks:[...(project.ciChecks??[]).filter(check=>!changedChecks.has(check.name)),
          ...(current.ciChecks??[]).filter(check=>changedChecks.has(check.name))],
      };
    }
    const report=readContractCoverage({...contract,invariants},configured,state,goal.directory);
    coverage={summary:report.summary,invariants:report.invariants};
  } catch {
    coverage={summary:'Contract coverage is unavailable for this review.'};
  }
  return publishInvocationArtifact(file,JSON.stringify(coverage)) ? coverage : retained();
}

export async function prepareAggregateGoalReview(
  manifest: GoalManifest, outcomes: AggregateReviewOutcome[], identity: string,
  unpublished?: { key:string; base:string; candidate:string },
  retainInput?: true, invocationId?: string, finalReview?: {expectedTarget?: string; delivered?:true},
) {
  const goal = readGoal(manifest);
  const { intake, project } = goal;
  const selected = new RepositoryOwnership(goal.route.state).selectedTemporalRoute(project.repo);
  if (!isDeepStrictEqual(selected, goal.route)) throw ApplicationFailure.nonRetryable('Goal no longer owns the selected Temporal route');
  const receipts = new Map(outcomes.map(receipt=>[receipt.key,receipt]));
  if (!/^[a-zA-Z0-9-]+$/.test(identity) || !intake.plan || intake.plan.length < 2 ||
    outcomes.length !== intake.plan.length || intake.plan.some(item=>!receipts.has(item.key))) {
    throw ApplicationFailure.nonRetryable('Aggregate review needs evidence for every planned outcome');
  }
  if (invocationId !== undefined && !isNativeSessionUuid(invocationId)) {
    throw ApplicationFailure.nonRetryable('Aggregate review needs a native invocation UUID');
  }
  const replacements=new Map(outcomes.flatMap(receipt=>receipt.status==='Superseded'?[[receipt.key,receipt.replacement] as const]:[]));
  const cancelled=new Map(outcomes.filter(receipt=>receipt.status==='Cancelled'&&!receipt.workflowId).map(receipt=>[receipt.key,receipt]));
  const active=intake.plan.filter(item=>!replacements.has(item.key)&&!cancelled.has(item.key));
  if(!active.length||active.some(item=>item.dependencies.some(key=>{const receipt=cancelled.get(key);return receipt&&!('builtWithout' in receipt);})))
    throw ApplicationFailure.nonRetryable('Aggregate review needs delivered outcomes with all hard prerequisites satisfied');
  if(replacements.size){
    const store=new FactoryStore(goal.route.state,{readOnly:true});
    try{
      const tickets=store.tickets(intake.id);
      if([...replacements].some(([key,url])=>!url||!tickets.some(item=>item.outcome===key&&
        item.settlement?.outcome==='Superseded'&&item.settlement.replacement===url&&!item.settlement.pending)))
        throw ApplicationFailure.nonRetryable('Aggregate review needs the retained owner decisions on superseded tickets');
    }finally{store.close();}
  }
  const superseded=intake.plan.flatMap(item=>{
    const replacement=replacements.get(item.key);
    return replacement?[{outcome:item.outcome,acceptance:item.acceptance,replacement}]:[];
  });
  const cancellations=intake.plan.flatMap(item=>{
    const receipt=cancelled.get(item.key);
    return receipt?[{outcome:withoutCaseBlocks(item.outcome),reason:receipt.reason}]:[];
  });
  const reduced=replacements.size>0||cancelled.size>0;
  const activeCovers=new Set(active.flatMap(item=>item.covers)),allAcceptance=intake.brief!.acceptance;
  const retainedCovers=allAcceptance.flatMap((_item,index)=>!reduced||activeCovers.has(index)?[index]:[]);
  const original = { outcome: intake.brief!.outcome, acceptance: retainedCovers.map(index=>allAcceptance[index]!) };
  const bindings = active.map(item => {
    const receipt = receipts.get(item.key);
    const status = item.key===unpublished?.key?'Verified':'Delivered';
    if (receipt?.status !== status || !receipt.workflowId || !receipt.evidenceDirectory || !/^[a-f0-9]{40,64}$/i.test(receipt.candidate) ||
        !Number.isSafeInteger(receipt.briefRevision) || receipt.briefRevision < 1) {
      throw ApplicationFailure.nonRetryable('Aggregate review needs verified evidence for ' + item.key);
    }
    return { ...receipt, id: item.key, outcome: receipt.narrowed?.title??item.outcome, acceptance: receipt.narrowed?.acceptance??item.acceptance,
      covers: reduced?item.covers.map(index=>retainedCovers.indexOf(index)):item.covers,
      dependencies: item.dependencies.filter(key=>!replacements.has(key)&&!cancelled.has(key)), commit: receipt.deliveredCommit??receipt.candidate };
  });
  if(unpublished&&!bindings.some(outcome=>outcome.key===unpublished.key&&outcome.status==='Verified'&&outcome.candidate===unpublished.candidate)){
    throw ApplicationFailure.nonRetryable('Unpublished candidate does not match its verified outcome');
  }
  const ticketSources = finalReview ? await goalTicketSources(goal,new Set(active.map(item=>item.key)),'review') : undefined;
  const parentTicketSource = ticketSources?.parentTicketSource;
  const reviewSources = [...(ticketSources?.outcomes.values() ?? []), ...(parentTicketSource ? [parentTicketSource] : [])];
  const ticketUrls = new Set(reviewSources.map(source => source.url.toLowerCase()));
  const intakeSources = intake.sources?.filter(source => !ticketUrls.has(source.url.toLowerCase()));
  assertTemporalIssueSources(intakeSources, 'goal aggregate preparation');
  const git = new GitDelivery();
  const directory = join(goal.directory, identity);
  mkdirSync(directory, { recursive: true });
  const basePath = join(directory, 'aggregate-base.txt');
  const delivered=unpublished?undefined:finalReview?.delivered;
  if (!existsSync(basePath)) {
    // The delivered receipts identify the newest commit even when an earlier preparation could not retain a base.
    const target=delivered?await git.command(project.repo,'merge-base','--independent',...new Set(bindings.map(outcome=>outcome.commit)))
      :await git.target(project);
    if(delivered&&!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(target)){
      throw ApplicationFailure.nonRetryable('No delivered commit contains every outcome');
    }
    publishInvocationArtifact(basePath, target);
  }
  const target = readFileSync(basePath, 'utf8');
  const candidate = unpublished?.candidate ?? target;
  if (finalReview?.expectedTarget && finalReview.expectedTarget !== target) {
    throw ApplicationFailure.nonRetryable('Target moved while the final review waited for evidence');
  }
  if (!await matchesAggregateTarget(git,project,target,delivered) || (unpublished && unpublished.base !== target)) {
    throw ApplicationFailure.nonRetryable(delivered?'The delivered commit is no longer on the target branch':'Target changed during aggregate review preparation');
  }
  if(unpublished)await git.command(project.repo,'merge-base','--is-ancestor',target,candidate);
  for (const outcome of bindings) {
    await git.command(project.repo, 'merge-base', '--is-ancestor', outcome.candidate, candidate);
    if(outcome.commit!==outcome.candidate)await git.command(project.repo,'merge-base','--is-ancestor',outcome.commit,candidate);
  }
  // A goal that began in a bootstrap repository keeps its empty checks on the goal's project; the setup ticket declared the real ones.
  let reviewProject:Project=project;
  if (project.bootstrap && intake.plan.some(item=>item.gateSetup)) {
    const configured=await bootstrapChecks(git,project.repo,candidate,project);
    if (typeof configured==='string') throw ApplicationFailure.nonRetryable(configured);
    reviewProject=configured;
  }
  const workspace = await git.create(project, identity, join(directory, 'work'), candidate);
  if (await git.candidate(workspace.path) !== candidate) throw ApplicationFailure.nonRetryable('Aggregate review worktree changed');
  const reviewedOutcomes = bindings.map(item => {
    const ticketSource = ticketSources?.outcomes.get(item.key);
    return ticketSource ? {...item, ticketSource:dispatchTicketEvidence(ticketSource)} : item;
  });
  const parentEvidence = parentTicketSource ? {parentTicketSource:dispatchTicketEvidence(parentTicketSource)} : {};
  const supersessionEvidence=superseded.length?{superseded}:{};
  const cancellationEvidence=cancellations.length?{cancelled:cancellations}:{};
  const scope=[...original.acceptance,...(reduced?[]:[original.outcome]),...reviewedOutcomes.flatMap(outcome=>[
    outcome.outcome,...outcome.acceptance,...outcome.amendments??[],
  ])];
  const ranges = new Map<string,{base:string;tip:string}>();
  for (const outcome of bindings) {
    // Publication receipts list commits newest first, through the first commit after the published base.
    const first=outcome.deliveredCommits?.at(-1);
    if (outcome.status==='Delivered' && first && /^[a-f0-9]{40,64}$/i.test(first)) {
      const base=first+'^', tip=outcome.commit;
      ranges.set(base+'..'+tip,{base,tip});
    }
  }
  if (unpublished) ranges.set(unpublished.base+'..'+candidate,{base:unpublished.base,tip:candidate});
  const contractCoverage=await retainReviewCoverage(goal,git,workspace.path,directory,candidate,scope,[...ranges.values()]);
  const contractEvidence=contractCoverage?{contractCoverage}:{};
  const fingerprint = createHash('sha256').update(JSON.stringify({ manifest, target, candidate, bindings: reviewedOutcomes,
    ...parentEvidence,...supersessionEvidence,...cancellationEvidence,...contractEvidence })).digest('hex');
  const goalReview: GoalReview = { intake: intake.id, fingerprint, original, outcomes: reviewedOutcomes,
    ...parentEvidence,...supersessionEvidence,...cancellationEvidence,...contractEvidence };
  const instructions = intake.instructions!;
  // What the owner let a ticket change is no violation here either, also when only a decision record names it.
  const approvedRules=[...new Set((intake.plan??[]).filter(item=>bindings.some(outcome=>outcome.key===item.key)).flatMap(item=>item.changesDecision??[]).concat(intake.plan?[]:intake.brief?.changesDecision??[]))];
  const changesDecision=approvedRules.length&&intake.brief?.numberedRules
    ?currentRuleNumbers(approvedRules,intake.brief.numberedRules,numberedRules(workspace.path),approvedRules).numbers:approvedRules;
  const job: Job = { id: identity, project: project.id, ...original, dependencies: [], phase: 'Verifying', revision: 0,
    generation: 1, candidate, workspace: {...workspace, base: target}, instructions, goalReview, sources: intakeSources, context: intake.notes,
    ownerRequest: goal.ownerRequest, ...(changesDecision.length?{changesDecision}:{}) };
  const commandForRole = backendAgentCommand(goal.backend?.configuration, goal.backend?.commands ?? {}, goal.backend?.admitted, goal.backend?.frozenPermissions);
  const command = commandForRole('verifier', job, reviewProject);
  const repairGuidance = unpublished
    ? '\nIf concrete findings can be repaired within the current final outcome, include repairOutcome equal to ' + JSON.stringify(unpublished.key)
      + ' in the verdict. Omit it when the finding needs work outside that outcome.'
    : '';
  const ticketGuidance = finalReview
    ? '\nUse the Factory-captured ticketSource.file for the issue body, comments and their authors. Use parentTicketSource.file for the parent issue when supplied. When a dispatch-time capture is unavailable, review without that issue body using the retained brief and acceptance.'
    : '';
  const supersessionGuidance=superseded.length?'\nThe owner confirmed goalReview.superseded. Review the current outcomes and remaining acceptance. Treat the listed replacements as scope decisions.':'';
  const cancellationGuidance=cancellations.length?'\nThe owner cancelled the work listed in goalReview.cancelled. Review the remaining outcomes and acceptance. What is missing only because that work was cancelled is not a finding.':'';
  const noteGuidance=reviewedOutcomes.some(item=>item.followUps?.length)
    ?'\nThe ticket reviews noted goalReview.outcomes[].followUps without blocking on them. Judge each in the candidate against the whole request: what an earlier ticket delivered is new here, not pre-existing. Report one that clears the rejection bar as a finding, repeat those that remain below it in followUps as wrong-result, word for word, the most important first, and leave out one that the candidate no longer has.'
    :'';
  const amendmentGuidance=reviewedOutcomes.some(outcome=>outcome.amendments?.length)?'\n'+amendedValueRule:'';
  const contractGuidance = contractCoverage
    ? '\nUse goalReview.contractCoverage. List each missing invariant in findings. Report pending coverage as informational goalEvidence.'
    : '';
  // A planned goal's final review closes its stage: it is also the conformance review (#562), and a required security
  // review needs its security section here too (#576).
  const securityReview = intake.brief?.security?.review==='required' ? intake.brief.security : undefined;
  const securityGuidance = securityReview
    ? '\nPlanning required a security review against these signals: '+JSON.stringify(securityReview.signals)+` (deployment: ${securityReview.deployment}). `+securitySection
    : '';
  const captured = new Set(reviewSources.filter(source => source.status==='read'));
  const sources = captured.size ? [...intakeSources??[], ...captured] : intakeSources;
  // An outcome without a recorded range, such as one that was already satisfied, rests on code this goal did not change: every invariant stays.
  const changesKnown=bindings.every(outcome=>outcome.status==='Verified'||outcome.deliveredCommits?.length);
  const reviewInput=changesKnown?scopeGoalReviewArchitecture(command.stdin??'',workspace.path,candidate,[...ranges.values()]):command.stdin??'';
  const invocation: Invocation = { ...command, stdin: reviewInput + repairGuidance + ticketGuidance + supersessionGuidance + cancellationGuidance + noteGuidance + amendmentGuidance + contractGuidance + conformanceGuidance + securityGuidance, id: invocationId ?? identity + '-verifier', directory: join(directory, 'verifier'), cwd: workspace.path,
    timeoutMs: finalReviewTimeout(invocationTimeouts(reviewProject).verifier), instructions, codebaseMemory: reviewProject.codebaseMemory,
    ...(sources?.length ? { temporalIssueSources: sources } : {}),
    ...(command.backend || command.nativeCopilot ? { modelObservation: 1 } : {}),
    ...roleInvocationPolicy('verifier', job, reviewProject, goal.parent) };
  const prepared = supplyTemporalEvidenceReader(invocation,evidenceReader(goal));
  const contractReport=contractCoverage ? {summary:contractCoverage.summary, findings:contractCoverage.invariants?.flatMap(
    item=>item.status==='missing'?[item.id+': '+item.detail]:[],
  )??[]} : undefined;
  return { invocation:retainInput ? retainInvocationInput(prepared) : prepared, candidate, target, fingerprint, repairOutcome: unpublished?.key,
    livePatches: livePatchIds,
    ...(contractReport ? {contractReport} : {}),
    obligations: {conformance: true as const, ...(securityReview ? {security: securityReview} : {})},
    ...(delivered ? {delivered} : {}),
    ...(finalReview ? {ownerResponseTimeoutMs: Math.round(resolveOwnerTimeoutHours(process.env.LOCALAPPDATA, project.holds) * MILLISECONDS_PER_HOUR)} : {}) };
}

export type AggregateReviewBinding = Pick<Awaited<ReturnType<typeof prepareAggregateGoalReview>>, 'candidate' | 'target' | 'fingerprint' | 'repairOutcome' | 'delivered' | 'contractReport'> &
  Partial<Pick<Awaited<ReturnType<typeof prepareAggregateGoalReview>>, 'obligations'>> & {
  invocation: Pick<Invocation, 'id' | 'cwd' | 'directory'>;
};

/**
 * `sourceEvidence` is the Verifier's recorded evidence for the outcomes. With it, a verdict that passed with no findings and
 * lacks only its "evidence" and "goalEvidence" arrays reads as passed on that evidence (the owner's accepted fallback, #61).
 */
export async function readAggregateGoalReview(manifest: GoalManifest, prepared: AggregateReviewBinding,
  directory: string, sourceEvidence?: string[]): Promise<BoundedFinalReviewRead> {
  const { project, route } = readGoal(manifest);
  const { candidate, target, fingerprint, invocation, repairOutcome, delivered, contractReport, obligations } = prepared;
  const location = { candidate, fingerprint, directory };
  const invalid = {...location, status:'invalid' as const};
  // A reason about the verdict's own fields can be fixed by the same reviewer; the rest (moved target, worktree) cannot.
  const fix = (reason:string, fields:string[]=[], acceptable?:true) => ({...invalid, reason, correctable:true as const,
    ...(fields.length ? {fields} : {}), ...(acceptable ? {acceptable} : {})});
  try {
    if (directory !== invocation.directory) {
      return {...invalid, reason:'The final review verdict belongs to another review attempt.'};
    }
    if (!isDeepStrictEqual(new RepositoryOwnership(route.state).selectedTemporalRoute(project.repo), route)) {
      return {...invalid, reason:'The repository is no longer routed to this goal.'};
    }
    const git = new GitDelivery();
    if (!await matchesAggregateTarget(git,project,target,delivered)) {
      return {...invalid, reason:delivered?'The delivered commit is no longer on the target branch.':'The target branch moved during the final review.'};
    }
    if (await git.candidate(invocation.cwd) !== candidate) {
      return {...invalid, reason:'The final review worktree no longer holds the candidate '+candidate.slice(0,12)+'.'};
    }
    const result = roleResult(directory);
    const external = (result.waiting as {kind?: string} | undefined)?.kind === 'external';
    if (external && !Object.hasOwn(result, 'pass')) {
      return {...location, waiting: assignmentWait(result.waiting, [])};
    }
    if (!namesCandidate(result.candidate, candidate)) {
      return fix('The final review did not name the reviewed candidate '+candidate.slice(0,12)+' in its verdict.', ['candidate']);
    }
    if (typeof result.pass !== 'boolean' || !Array.isArray(result.findings) ||
        result.findings.some(item => typeof item !== 'string' || !item.trim())) {
      return fix('The final review verdict needs a boolean "pass" and a "findings" array of nonempty strings.', ['pass', 'findings']);
    }
    const goalEvidence = evidenceStrings(result.goalEvidence) ? result.goalEvidence : [];
    const wrong = wrongResults(result);
    const noted = wrong.length ? {followUps:wrong} : {};
    const hasEvidence = evidenceStrings(result.evidence) && goalEvidence.length > 0;
    // Reviews prepared before these obligations keep their original contract.
    const conformance = obligations?.conformance ? conformanceFindings(result.conformance) : [];
    const security = result.pass ? securitySectionFindings(obligations?.security, result) : [];
    const missing = result.pass ? [...(evidenceStrings(result.evidence) ? [] : ['evidence']), ...(goalEvidence.length ? [] : ['goalEvidence']),
      ...(conformance ? [] : ['conformance'])] : [];
    const violated = result.pass ? violatedReports(result.invariants) : [];
    if (violated.length) {
      return fix('The final review passed but reports an invariant as violated ('+violated.join('; ')+'). Reject with a finding for it, or correct the report.', ['pass', 'findings', 'invariants']);
    }
    if (result.pass && result.findings.length === 0 && !security.length && conformance && !hasEvidence && sourceEvidence?.length &&
        !contractReport?.findings?.length) {
      return { ...location, pass:true, repairable:false, status:'passed', findings:[], evidence:sourceEvidence,
        ...(contractReport ? {contractCoverage:contractReport.summary} : {}), ...noted,
        ...(conformance.length ? {conformance} : {}) };
    }
    if (result.pass && !hasEvidence) {
      return fix('The final review passed without observed evidence: nonempty "evidence" and "goalEvidence" arrays are required.', missing,
        result.findings.length === 0 && !security.length && conformance ? true : undefined);
    }
    if (result.pass ? result.findings.length > 0 : !result.findings.length) {
      return fix(result.pass?'The final review passed but listed findings.':'The final review rejected the goal without a finding.', ['findings']);
    }
    if (result.pass && !conformance) {
      return fix('The final review passed without its conformance review: a top-level "conformance" array is required.', ['conformance']);
    }
    if (security.length) return fix(security[0]!, ['security']);
    const findings = [...(result.findings as string[])];
    for (const finding of contractReport?.findings ?? []) if (!findings.includes(finding)) findings.push(finding);
    const pass = result.pass && !findings.length;
    const repairable = !pass && !!repairOutcome && result.repairOutcome === repairOutcome;
    // A passing stage's conformance findings become follow-up tickets in fileStageConformance, after this read.
    return { ...location, pass, repairable, status: pass ? 'passed' : 'rejected', findings, evidence: goalEvidence,
      ...(contractReport ? {contractCoverage:contractReport.summary} : {}), ...noted,
      ...(pass && conformance?.length ? {conformance} : {}) };
  } catch (error) {
    return {...invalid, reason:'The final review verdict could not be read: '+(error instanceof Error?error.message:String(error)).split(/\r?\n/,1)[0]};
  }
}

/**
 * Files a passed stage's conformance findings as follow-up tickets (#562). Its own activity, after the verdict is recorded,
 * so a slow tracker never costs the verdict; the receipt beside the verdict and each ticket's marker make a retry find
 * the tickets already filed. Never throws.
 */
export async function fileStageConformance(manifest: GoalManifest, directory: string,
  findings: ConformanceFinding[]): Promise<FiledConformance[]> {
  const { project, intake } = readGoal(manifest);
  return fileConformanceTickets(project, intake.id, directory, findings);
}
