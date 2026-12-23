import type {FactoryStore} from '../store.ts';
import type {GoalOutcomeReceipt} from './assignment-result.ts';
import {finalReviewCouldNotRun,type FinalReviewHold} from './final-review.ts';
import type {TicketNeedCheck,TicketSupersessionHold} from '../contracts/ticket-need.ts';
import {readPendingNativeApprovals} from '../guard/native-command-approvals.ts';
import {readScopedInvocationArtifact} from '../contracts/invocation-input.ts';
import {join} from 'node:path';
import type {CiReceipt} from '../checks/ci-check.ts';
import type {TicketIntegrationStep} from '../contracts/record-types.ts';
import {MERGE_CONFLICT_STAGE,SENT_BACK_STAGE,submissionRejection} from './loop-controller.ts';

export interface TemporalLifecycleEvent {
 sequence:number;revision:number;stage:string;invocation:string;directory:string;candidate?:string;base?:string;policyHash?:string;detail?:string;
 at?:string;check?:{mutation?:true;coverage?:true;position:number;total:number;phase:'candidate'|'integration';tier?:'fast'|'full';name?:string;startedAt?:string;checkWorkspace?:'clean'|'developer'};
 /** A provider usage limit's reset time, when the provider stated one. */
 resumeAt?:string;
 ci?:{name:string;url?:string;conclusion?:string};
}
export interface TemporalProgress {
 key:string;workflowId:string;runId:string;revision:number;controlRevision:number;paused:boolean;
 executionStatus?:string;
 events:TemporalLifecycleEvent[];invocation?:{id:string;directory:string};
 /** The workflow's own status of a running ticket (#972); absent from workflows of older workers and finished tickets. */
 status?:import('./ticket-status.ts').TicketStatus;
 ticketIntegration?:TicketIntegrationStep;
 pausing?:true;
 /** The outcome waits in its workflow for the owner: a re-check, a decision or re-planning. */
 needs?:{kind:'recheck'|'decision'|'replan';reason:string;id?:string;class?:string;findings?:string[];resumeCondition?:string;publication?:true;rulingRefused?:true;recheckWithheld?:true;
  ask?:import('../contracts/owner-ask.ts').OwnerAsk};
 /** Decisions the Orchestrator applied to the ticket without the owner. */
 decided?:import('../contracts/owner-ask.ts').Decided[];
 activityWait?:{name:string;at?:string};
 legacyCheck?:{id:string;directory:string;at:string};
 checkTimes?:{invocation:string;queuedAt:string;startedAt:string;queueMs:number;runMs?:number;
  result?:{status:'passed'|'failed'|'timed out'|'superseded';detail?:string}}[];
 stop?:{verification?:{status:string;findings?:string[];resumeCondition?:string;evidence?:string[]};aggregate?:{pass:boolean;directory?:string;findings?:string[]};failure?:string;
  checkFailure?:string;deliveryFailure?:string};
}
export interface TemporalReportSnapshot {
 runId:string;status:string;receipts:GoalOutcomeReceipt[];aggregate?:boolean;paused?:boolean;progress?:TemporalProgress[];
 /** Live shared integration reports, keyed to the lead ticket for watcher observations. */
 integrationProgress?:TemporalProgress[];
 aggregateFinding?:string;
 aggregateUnavailable?:string;aggregateFindings?:string[];aggregateContractCoverage?:string;aggregateConformance?:string[];aggregateHold?:FinalReviewHold;
 ticketChecks?:Record<string,TicketNeedCheck[]>;
 ticketHolds?:Record<string,TicketSupersessionHold>;
 progressUnavailable?:boolean;
 unavailableOutcomes?:string[];
 workPending?:true;
 invocations?:{id:string;directory:string}[];
 startedAt?:string;closedAt?:string;pausedByUser?:boolean;controlPhase?:string;
 /** Outcomes ready to run that wait for the machine's ticket limit. */
 queued?:string[];
}
export function finalReviewSummary(snapshot:Pick<TemporalReportSnapshot,'aggregate'|'aggregateUnavailable'|'aggregateContractCoverage'>):string{
 if(snapshot.aggregateUnavailable)return ' '+finalReviewCouldNotRun(snapshot.aggregateUnavailable);
 const verdict=snapshot.aggregate===undefined?'':snapshot.aggregate?' Independent aggregate review passed.':' Independent aggregate review did not pass.';
 return verdict+(snapshot.aggregateContractCoverage?' Contract coverage: '+snapshot.aggregateContractCoverage+'.':'');
}
export type TemporalReportReader=(store:FactoryStore,intake:string,address:string)=>Promise<TemporalReportSnapshot>;
export interface TemporalWorkflowReport {
 key:string;signature:string;event:'temporal-workflow'|'native-approval';payload:{intake:string;runId?:string;outcome?:string;stage:string;[key:string]:unknown};
 message:string;level:'info'|'warning';requiresContext?:boolean;
}

const clean=(text:string)=>text.replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,160);
const checkVerbs:Partial<Record<string,string>>={
 Checking:'queued',CheckPassed:'passed',CheckFailed:'failed',CheckSuperseded:'discarded superseded',
 Waiting:'waiting on a prerequisite for',
};
export const inspectTemporalReport:TemporalReportReader=async(...args)=>(await import('./temporal-assignment-status.ts')).inspectTemporalGoalReports(...args);

/** Augment the exact Workflow observation with the Windows slot receipt. */
export function observeTemporalCheckStarts<T extends Pick<TemporalProgress,'events'|'revision'|'paused'|'status'>>(progress:T):T {
 if(progress.paused)return progress;
 const events=progress.events.map(event=>{
  if(event.revision!==progress.revision||event.stage!=='Checking'||!event.check)return event;
  try{
   const read=(name:string)=>JSON.parse(readScopedInvocationArtifact(event.directory,join(event.directory,name),name,'Verification start').toString('utf8'));
   const {id,startedAt}=read('verification-started.json');
   const child=read('child.json');
   if(id===event.invocation&&child.id===id&&Number.isSafeInteger(child.childPid)&&child.childPid>0&&
    typeof startedAt==='string'&&Number.isFinite(Date.parse(startedAt)))
    return {...event,check:{...event.check,startedAt}};
  }catch{/* The native check can still be queued. */}
  return event;
 });
 // The workflow cannot see a native check start, so its record says queued; the observed start makes it running (#972).
 const last=events.at(-1),status=progress.status;
 const started=status?.state==='running'&&/ queued$/.test(status.step)&&last?.check?.startedAt&&last!==progress.events.at(-1)?last.check.startedAt:undefined;
 return {...progress,events,...(started?{status:{...status!,step:status!.step.replace(/ queued$/,' running'),since:started}}:{})};
}

interface TerminalCheck {invocation:string;directory:string;state?:string;exitCode?:number;failure?:string;reusedFrom?:string;carriedFrom?:unknown;stage?:string;tier?:'fast'|'full';name?:string;mutation?:true;coverage?:true;checkWorkspace?:'clean'|'developer';
 contentionSuggestion?:string;
 verificationTiming?:{queuedAt?:string;startedAt?:string;runMs?:number}}
interface TerminalVerification {status:string;directory?:string;gateRejected?:true;reviewedDirectory?:string;findings?:string[];checkFailure?:unknown;reconciliation?:true}
interface TerminalAttempt {invocation?:string;directory?:string;candidate?:string;kind?:string;gateFirst?:true;verification?:TerminalVerification;checks?:TerminalCheck[];
 ciChecks?:CiReceipt[];ciReview?:{status:'passed';directory:string};secondOpinion?:string}
interface TerminalContribution {
 directory:string;contribution?:{key:string};assignment?:{integrated?:true};contributionClosedAt?:string;
}
/**
 * The lifecycle of a finished outcome, rebuilt from its result: each attempt's Developer, Verifier verdict and
 * candidate and integration checks, then the delivery. Invocation IDs that the result does not keep are left empty.
 */
export function terminalEvents(result:{directory?:string;gateFirst?:true;verification?:(TerminalVerification&{candidate?:string});
 checks?:TerminalCheck[];integrationChecks?:TerminalCheck[];delivery?:{status?:string;commit?:string;base?:string;policyHash?:string};repairHistory?:{attempts?:TerminalAttempt[]};
 contributions?:TerminalContribution[];ciChecks?:CiReceipt[];ciReview?:TerminalAttempt['ciReview'];targetSatisfaction?:true;secondOpinion?:string}):TemporalLifecycleEvent[]{
 const attempts:TerminalAttempt[]=result.repairHistory?.attempts?.length?result.repairHistory.attempts
  :[{directory:result.directory,candidate:result.verification?.candidate,gateFirst:result.gateFirst,verification:result.verification,checks:result.checks,
    ciChecks:result.ciChecks,ciReview:result.ciReview,secondOpinion:result.secondOpinion}];
 const events:TemporalLifecycleEvent[]=[];
 const push=(stage:string,directory:string|undefined,extra:Partial<TemporalLifecycleEvent>={})=>{
  if(directory)events.push({sequence:events.length+1,revision:0,stage,invocation:'',directory,...extra});
 };
 const finalChecks=[...result.checks??[],...(result.integrationChecks??[]).map(check=>({...check,stage:'integration'}))];
 for(const [number,attempt] of attempts.entries()){
  if(!result.targetSatisfaction){
   push('Working',attempt.directory,{invocation:attempt.invocation??''});
   if(attempt.candidate||attempt.verification)push('Submitted',attempt.directory,{invocation:attempt.invocation??'',...(attempt.candidate?{candidate:attempt.candidate}:{})});
  }
  const reportVerdict=()=>{
   const verdict=attempt.ciReview??attempt.verification;
   const reviewed=attempt.verification?.reviewedDirectory;
   const detail=attempt.secondOpinion?{detail:attempt.secondOpinion}:{};
   // An attempt that ended in a merge conflict with the target was never reviewed.
   if(attempt.kind==='merge'&&verdict===attempt.verification)push(MERGE_CONFLICT_STAGE,attempt.directory);
   else if(reviewed){
    push('Verifying',reviewed);
    push('Verified',reviewed,detail);
   }
   else if(attempt.verification?.gateRejected)push('GateRejected',attempt.directory);
   else if(verdict===attempt.verification&&attempt.kind!=='check'&&submissionRejection(attempt.verification))
    push(SENT_BACK_STAGE,attempt.directory,attempt.verification?.findings?.[0]?{detail:attempt.verification.findings[0]}:{});
   else if(verdict){
    push('Verifying',verdict.directory);
    push(verdict.status==='passed'?'Verified':verdict.status==='rejected'?'Rejected':'Unavailable',verdict.directory,detail);
   }
  };
  if(!attempt.gateFirst)reportVerdict();
  // The result's own check list is complete for the final attempt; the attempt record may hold only part of it.
  const listed=number===attempts.length-1&&finalChecks.length?finalChecks:attempt.checks??[];
  const runs=listed.filter(check=>!check.reusedFrom&&!check.carriedFrom);
  const reportChecks=(phase:'candidate'|'integration')=>{
   const checks=runs.filter(check=>(check.stage??'candidate')===phase);
   for(const [index,check] of checks.entries()){
    const timing=check.verificationTiming,position={phase,tier:check.tier,name:check.name,position:index+1,total:checks.length,checkWorkspace:check.checkWorkspace,...(check.mutation?{mutation:check.mutation}:{}),...(check.coverage?{coverage:check.coverage}:{})};
    const end=timing?.startedAt&&Number.isFinite(timing.runMs)?new Date(Date.parse(timing.startedAt)+timing.runMs!).toISOString():undefined;
    push('Checking',check.directory,{invocation:check.invocation,...(timing?.queuedAt?{at:timing.queuedAt}:{}),
     check:{...position,...(timing?.startedAt?{startedAt:timing.startedAt}:{})}});
    if(check.contentionSuggestion)push('CheckContention',check.directory,{detail:check.contentionSuggestion,...(end?{at:end}:{})});
    const passed=check.state==='completed'&&check.exitCode===0&&!check.failure;
    push(passed?'CheckPassed':'CheckFailed',check.directory,{invocation:check.invocation,...(end?{at:end}:{}),check:position,
     ...(passed?{}:{detail:check.failure??`Exit code ${check.exitCode??'unavailable'}`})});
   }
  }
  const reportCi=()=>{
   for(const receipt of (number===attempts.length-1?result.ciChecks??attempt.ciChecks:attempt.ciChecks)??[]){
    const ci={name:receipt.check.name,url:receipt.run?.url};
    const scope={candidate:receipt.candidate,base:receipt.base,policyHash:receipt.policyHash};
    push('Waiting for CI',receipt.directory,{...scope,invocation:receipt.identity,at:receipt.startedAt,ci});
    push(receipt.status==='passed'?'CI passed':receipt.status==='failed'?'CI failed':'CI unavailable',receipt.directory,
     {...scope,invocation:receipt.identity,at:receipt.completedAt,detail:receipt.reason,ci:{...ci,conclusion:receipt.conclusion}});
   }
  };
  reportChecks('candidate');
  if(attempt.gateFirst){
   reportCi();
   reportVerdict();
  }
  reportChecks('integration');
  if(attempt.verification?.reviewedDirectory&&attempt.verification.gateRejected)push('GateRejected',attempt.directory);
  if(!attempt.gateFirst)reportCi();
 }
 const lastDirectory=attempts.at(-1)?.directory;
 // An owner that failed after the recorded attempts (a repair that never submitted) is the final round.
 if(result.directory&&lastDirectory&&result.directory!==lastDirectory&&result.delivery?.status!=='delivered')push('Working',result.directory);
 for(const item of result.contributions??[]){
  if(item.contribution&&item.assignment?.integrated)
   push('Contribution integrated',item.directory,{detail:item.contribution.key,at:item.contributionClosedAt});
 }
 if(result.delivery?.status==='delivered'){
  const {commit:candidate,base,policyHash}=result.delivery;
  push('Delivered',lastDirectory??result.directory,{...(candidate?{candidate}:{}),...(base?{base}:{}),...(policyHash?{policyHash}:{})});
 }
 return events;
}

function approvalReports(intake:string,invocations:{id:string;directory:string}[],seen:ReadonlyMap<string,string>,runId?:string):TemporalWorkflowReport[]{
 return invocations.flatMap(invocation=>readPendingNativeApprovals(invocation).flatMap(({observedAt,...approval})=>{
  const key=JSON.stringify(['native-approval',intake,runId,approval.invocation,approval.thread,approval.turn,approval.item,approval.requestId]);
  const signature=JSON.stringify(approval);
  if(seen.get(key)===signature)return [];
  return [{key,signature,event:'native-approval' as const,payload:{intake,runId,stage:approval.status,approval},
   message:`Goal ${intake}: native approval ${approval.status} for invocation ${clean(approval.invocation)}`+
    `${approval.command?' command '+JSON.stringify(clean(approval.command)):''}. `+
    (approval.status==='pending'?'The provider is waiting for its native approval decision.':'A scoped decision was issued; command completion remains unconfirmed.'),
   level:'warning' as const}];
 }));
}

/** Surface current Runner approvals from earlier goals in this same native conversation. */
export function collectRunnerApprovalReports(store:FactoryStore,id:string,seen:ReadonlyMap<string,string>):TemporalWorkflowReport[]{
 const current=store.intake(id),native=current.native;
 if(!native||native.owner?.retiring||native.codexGoalPaused||current.pending||native.input&&!native.input.completed)return [];
 const jobs=new Set<string>();
 return store.intakes(current.project).filter(origin=>origin.native?.session===native.session&&
  (!origin.native.owner||origin.native.owner.token===native.owner?.token)).flatMap(origin=>{
   const invocations=store.conversationAssignments(origin).flatMap(job=>{
    if(jobs.has(job.id)||!job.invocation||job.control||job.suspended||['Paused','Cancelled'].includes(job.phase))return [];
    jobs.add(job.id);return [job.invocation.spec];
   });
   return approvalReports(origin.id,invocations,seen);
  });
}

/** Read only the current native conversation's retained goals. No dispatch or model calls. */
export async function collectTemporalWorkflowReports(store:FactoryStore,id:string,seen:ReadonlyMap<string,string>,
 read:TemporalReportReader=inspectTemporalReport):Promise<TemporalWorkflowReport[]>{
 const current=store.intake(id),native=current.native;
 if(!native||native.owner?.retiring||native.codexGoalPaused||current.pending||native.input&&!native.input.completed)return [];
 const origins=new Map(store.temporalForegroundGoals(current)
  .filter(origin=>store.temporalRouteForIntake(origin.id)).map(origin=>[origin.id,origin]));
 for(const origin of store.intakes(current.project)){
  if(origin.native?.session===native.session&&(!origin.native.owner||origin.native.owner.token===native.owner?.token)&&
    origin.temporalAdmission?.workflowType==='goalWorkflow'&&origin.temporalAdmission.runId)origins.set(origin.id,origin);
 }
 const collected=await Promise.all([...origins.values()].map(async origin=>{
  const admission=origin.temporalAdmission!,prefix=JSON.stringify(['temporal',origin.id,admission.runId]);
  if(seen.has(prefix+':final'))return [];
  const reports:TemporalWorkflowReport[]=[];
  const add=(key:string,signature:string,stage:string,detail:string,extra:Record<string,unknown>={},
   severity:'info'|'warning'|'actionable'='info')=>{
   if(seen.get(key)===signature)return;
   reports.push({key,signature,event:'temporal-workflow',payload:{intake:origin.id,runId:admission.runId!,stage,...extra},
    message:`Temporal goal ${origin.id}: ${detail}`,level:severity==='info'?'info':'warning',
    ...(severity==='actionable'?{requiresContext:true}:{})});
  };
  let snapshot:TemporalReportSnapshot;
  try{
   snapshot=await read(store,origin.id,admission.address??process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233');
   if(snapshot.runId!==admission.runId)throw Error('Observed run does not match the retained goal');
  }catch{
   add(prefix+':availability','unavailable','Unavailable','status unavailable; the retained goal and its last evidence remain unchanged.',{},'warning');
   return reports;
  }
  if(snapshot.paused)return [];
  reports.push(...approvalReports(origin.id,snapshot.invocations??[],seen,admission.runId));
  if(snapshot.progressUnavailable)
   add(prefix+':availability','unavailable','Unavailable','child status unavailable; reporting outcome receipts from the retained goal.',{},'warning');
  else if(seen.get(prefix+':availability')==='unavailable')
   add(prefix+':availability','available','Available','status readback restored; following states come from the retained run.');
  for(const progress of snapshot.progress??[]){
   if(progress.paused)continue;
   const stream=prefix+JSON.stringify([progress.key,progress.runId]);
   const acknowledged=Number(seen.get(stream)??0);
   const checkStream=stream+JSON.stringify(['checks',progress.revision]);
   const runningStream=checkStream+':started';
   for(const event of progress.events.filter(event=>event.revision===progress.revision)){
    if(event.check){
     const {position,total,phase,startedAt}=event.check;
     const verb=checkVerbs[event.stage];
     const checkLabel=`${phase==='integration'?'integration':'required'} check ${position} of ${total}`;
     const extra={outcome:progress.key,workflowId:progress.workflowId,childRunId:progress.runId,...event};
     const runnerMessage=(action:string)=>`outcome ${clean(progress.key)} · Runner ${action} ${checkLabel}.`;
     if(verb&&event.sequence>Number(seen.get(checkStream)??0))
      add(checkStream,String(event.sequence),event.stage,runnerMessage(verb)+
       (event.detail?' '+event.detail.replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,1000):''),extra,
       event.stage==='CheckFailed'||event.stage==='Waiting'?'warning':'info');
     if(event.stage==='Checking'&&startedAt&&event.sequence>=Number(seen.get(checkStream)??0)&&
      event.sequence>Number(seen.get(runningStream)??0))
      add(runningStream,String(event.sequence),'CheckRunning',runnerMessage('started'),{...extra,stage:'CheckRunning',at:startedAt});
     continue;
    }
    if(event.sequence<=acknowledged)continue;
    if(snapshot.receipts.some(receipt=>receipt.key===progress.key&&receipt.status===event.stage))continue;
    add(stream,String(event.sequence),event.stage,
     `outcome ${clean(progress.key)} ${event.stage}${event.candidate?' at '+clean(event.candidate):''}.`+
      (event.detail?' '+event.detail.replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,1000):''),
     {outcome:progress.key,workflowId:progress.workflowId,childRunId:progress.runId,...event},
     ['Rejected',MERGE_CONFLICT_STAGE,SENT_BACK_STAGE,'Unavailable','Waiting','NeedsOwner','CheckContention'].includes(event.stage)?'warning':'info');
   }
  }
  for(const receipt of snapshot.receipts){
   add(prefix+JSON.stringify(['outcome',receipt.key]),JSON.stringify(receipt),receipt.status,
    `outcome ${clean(receipt.key)} ${receipt.status}.`,{outcome:receipt.key,workflowId:receipt.workflowId},
    receipt.status==='Blocked'?'actionable':'info');
  }
  if(snapshot.status!=='RUNNING'&&!snapshot.progressUnavailable){
   const summary=finalReviewSummary(snapshot);
   const failed=snapshot.status!=='COMPLETED'||snapshot.aggregate===false||snapshot.receipts.some(receipt=>receipt.status==='Blocked');
   add(prefix+':final',snapshot.status,snapshot.status,snapshot.status+'.'+summary,{},failed?'actionable':'info');
  }
  return reports;
 }));
 return collected.flat();
}
