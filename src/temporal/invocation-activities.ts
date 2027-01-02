// Activity proxies, signals and updates of the ticket workflow (#971).
import {proxyActivities,defineSignal,defineUpdate} from '@temporalio/workflow';
import type {SiblingTickets,InvocationActivities,TransportCause,InvocationLocation,VerifierTransportFailure,SourceMvpReview,Verification,Policy,InvocationOutcome,SourceVerificationContext,ResultBrief,AssignmentRequest,OwnerHold,Team,Contribution,CheckObservation,CheckReceiptOrigin,ReconciliationReviewOrigin,ReconciledReview,LedgerLocation,TriageRequest,Review,Delivery,GoalPrerequisites,PauseAcknowledgement,PauseRequest} from './invocation-types.ts';
import {invocationOptions,replacementOptions,finalReviewCleanupOptions,assessmentOptions} from './ticket-decisions.ts';
import {ticketCheckExecutionOptions} from '../contracts/ticket-need.ts';
import type {Invocation} from '../agents/herdr.ts';
import {admissionActivityOptions} from './admission-activity-options.ts';
import type {Project} from '../project/project.ts';
import type {CheckCheckout} from '../checks/check-stages.ts';
import type {SharedCheckOwner} from '../runtime/shared-check.ts';
import type {AssignmentWait} from '../work/assignment-result.ts';
import type {Choice} from '../contracts/choices.ts';
import type {CRUCIBLE_GUARD_DENIED} from '../contracts/temporal-evidence-signatures.ts';
import type {ModelChoice} from '../agents/native-model.ts';
import type {TicketIntegrationMember} from './ticket-integration.ts';
import type {LedgerRejection,LedgerView} from '../checks/findings-ledger.ts';
import type {TriageContext,TriageDecision,Ruling,Split,RulingReview,DecisionRecord,Remainder} from '../checks/orchestrator-triage.ts';
import type {UnlaunchedTemporalPublication,StoppedTemporalPublication} from '../state/repository-ownership.ts';
import type {prepareAggregateGoalReview,readAggregateGoalReview,fileStageConformance} from './goal-preparation.ts';
import type {IssueRequest,IssueSource} from '../project/issues.ts';
import type {PlanningReply} from '../work/planning-correction.ts';
import type {Invariant} from '../checks/invariant-verdict.ts';

export const activities=proxyActivities<InvocationActivities>(invocationOptions);

export const replacementExecution=proxyActivities<Pick<InvocationActivities,'executeInvocation'>>(replacementOptions);

export const replacementStop=proxyActivities<Pick<InvocationActivities,'stopInvocation'>>({...replacementOptions,startToCloseTimeout:'2 minutes'});

/**
 * The reviewer's own process keeps its time limit, so this only has to outlast its waits for usage limits (8 waits of up to 6 hours). The heartbeat
 * finds a lost worker, and the second attempt takes over a reviewer that outlived it (#1137).
 */
export const finalReviewExecution=proxyActivities<Pick<InvocationActivities,'executeInvocation'>>({...replacementOptions,startToCloseTimeout:'3 days'});

export const ticketCheckExecution=proxyActivities<Pick<InvocationActivities,'executeInvocation'>>(ticketCheckExecutionOptions);

export const finalReviewStop=proxyActivities<Pick<InvocationActivities,'stopInvocation'>>(finalReviewCleanupOptions);

export const dispatchWaiting=(decisionTurn=false)=>proxyActivities<{
  acquireDispatchSlot(invocation:Invocation,owner:string,workflowId:string,wait:true):Promise<{admitted:boolean}>;
}>(decisionTurn?{...admissionActivityOptions(),retry:{maximumAttempts:1}}:admissionActivityOptions());

export const assessment=proxyActivities<{
  readModelRetryWorktree(cwd:string):Promise<{head:string;clean:boolean}|null>;
  reviewCandidate(invocation:Invocation,base:string,publishedRecovery?:{candidate:string;target:Pick<Project,'repo'|'target'>},projectFile?:Pick<Project,'repo'|'configFile'>):Promise<{candidate:string;untracked?:string[]}|{finding:string;repairable?:true}>;
  invariantsAtHandIn(assigned:Invocation,directory:string,base:string,given?:Invariant[]):Promise<{applied:Invariant[];missing:Invariant[]}>;
  containedContributions(owner:Invocation,contributions:{directory:string;base:string}[],base:string):Promise<{directory:string;contained:'ancestor'|'patch-equivalent'|'empty'|false;head?:string;error?:string;ownerUnavailable?:true}[]>;
  workUndoesItself(cwd:string,base:string,candidate:string):Promise<boolean>;
  assessVerifierTransport(verifier:Invocation,cause:TransportCause,scope:{owner:InvocationLocation;candidate:string;base:string;
    project?:Project;policyHash?:string;deliver?:boolean;admission:'target'|'workspace'|'contribution'}):
    Promise<{failure:VerifierTransportFailure;reason?:string}>;
  readVerification(invocation:InvocationLocation,candidate:string,base:string,sourceMvp?:SourceMvpReview,compactLargeEvidence?:boolean,contribution?:true,criteriaRequirement?:number|string[]):Promise<Verification>;
  preparePolicy(invocation:Invocation,candidate:string,base:string,project:Project,verificationSlot?:true,admitChecks?:'target'|'workspace'|'contribution',capturedChecks?:boolean,bindWorkspace?:boolean,members?:string[]):Promise<Policy>;
  prepareCheckWorkspace(project:Pick<Project,'repo'>,path:string,candidate:string):Promise<CheckCheckout|string|undefined>;
  removeCheckWorkspace(project:Pick<Project,'repo'>,path:string,owner?:string):Promise<string|undefined>;
  sharedChecksRunning(owners:SharedCheckOwner[]):Promise<boolean>;
  prepareRecoveryInput(invocation:Invocation,evidence:string):Promise<Invocation|{finding:string}>;
  readCancelledWork(siblings:SiblingTickets):Promise<string|undefined>;
  prepareSourceRepair(invocation:Invocation,instructions:string,outcome:InvocationOutcome,siblings?:SiblingTickets):Promise<Invocation|{finding:string}>;
  prepareSourceVerification(invocation:Invocation,context:SourceVerificationContext,sourceMvp?:SourceMvpReview,contribution?:true):Promise<Invocation|{finding:string}>;
  readAssignments(invocation:Invocation,base:string,effect:'change',retainedKeys:string[],
    acceptedBrief?:Pick<ResultBrief,'outcome'|'acceptance'>,allowRulingRequest?:true):Promise<Partial<AssignmentRequest>&{finding?:string;candidate?:string;waiting?:AssignmentWait;
      ownerHold?:OwnerHold;failureCode?:typeof CRUCIBLE_GUARD_DENIED;failure?:string;rulingRequest?:{class:string;reason:string;term?:string;inputClass?:string};choices?:Choice[]}>;
  prepareAssignments(owner:Invocation,team:Team,request:AssignmentRequest,identities:{job:string;author:string;verifier:string}[],retainedKeys:string[]):Promise<Contribution[]>;
  prepareResume(invocation:Invocation,workflowId?:string,bindNativeSession?:boolean):Promise<{observation?:InvocationOutcome;paused?:boolean;cancelled?:boolean;completedWorkflow?:boolean;checkpoint?:Contribution;model?:ModelChoice;nativeResume?:Invocation['nativeResume']}>;
  prepareSourceReconciliation(owner:Invocation,project:Project,base:string,identity:string,contribution?:true):Promise<Invocation>;
  describeTargetConflict(cwd:string,base:string,target?:string):Promise<string|undefined>;
  validateIntegrationCandidate(verifier:InvocationLocation,base:string,candidate:string,tree:string,members:TicketIntegrationMember[]):Promise<string|undefined>;
  readContributionLead(cwd:string):Promise<{head:string}|{finding:string}>;
  contributionHasMerge(cwd:string,base:string):Promise<boolean>;
  contributionHasEmptyDiff(cwd:string,base:string,candidate:string):Promise<boolean>;
  readDeliveryBase(project:Pick<Project,'repo'|'target'>):Promise<string>;
  canReuseCheck(spec:Invocation,receipt:CheckObservation,candidate:string,base:string,policyHash:string,checkout?:string):Promise<boolean>;
  carryCheckReceipt(spec:Invocation,origin:CheckReceiptOrigin,policyHash:string,checkout?:string):Promise<CheckObservation|undefined>;
  prepareReconciledReview(previous:ReconciliationReviewOrigin,current:{candidate:string;base:string;policyHash:string}):Promise<ReconciledReview|undefined>;
  changedFailedCheckInputs(spec:Invocation,receipt:CheckObservation,next:Invocation,checkout?:string):Promise<boolean>;
  canRetainCheckReview(spec:Invocation,verdict:Verification,sourceMvp:SourceMvpReview|undefined):Promise<boolean>;
  recordTicketCheckSuggestions(location:{state:string;intake:string;key:string},suggestions:string[]):Promise<void>;
  recordFindingsRejection(location:LedgerLocation,rejection:LedgerRejection):Promise<LedgerView>;
  recordFindingsRulings(location:LedgerLocation,rulings:{instructions:string[];briefRevision:number;run:string;settles?:string;by?:'owner'|'orchestrator';decision?:string}):Promise<LedgerView>;
  prepareOrchestratorTriage(request:TriageRequest):Promise<{invocation?:Invocation;finding?:string;context:TriageContext}>;
  readOrchestratorTriage(directory:string,context:TriageContext):Promise<TriageDecision>;
  prepareRulingReview(request:{id:string;directory:string;owner:Invocation;team:Team;ruling:Ruling|Split;context:TriageContext}):Promise<{invocation?:Invocation;finding?:string;independent?:boolean}>;
  readRulingReview(directory:string|undefined,context:TriageContext,independent?:boolean,execution?:{proposed:Invocation;reviewed?:Invocation;ruling:Ruling|Split}):Promise<RulingReview>;
  recordTicketDecision(location:LedgerLocation,record:DecisionRecord):Promise<DecisionRecord[]>;
  bindSplitRemainder(location:LedgerLocation,request:{decision:string;remainder:Remainder;requireBoundTicket?:true;retryUnconfirmed?:true}):Promise<{url:string}|{local:true}|{unconfirmed:string}>;
  revokeTicketDecision(location:LedgerLocation,decision:string):Promise<{view:LedgerView;decisions:DecisionRecord[]}>;
  recordTriageDryRun(location:LedgerLocation,entry:unknown):Promise<void>;
  readTicketDecisions(location:LedgerLocation):Promise<DecisionRecord[]>;
  announceBlockedTicket(location:LedgerLocation,notice:string,reason:string,way?:'go-on'|'recheck'|'decide',asked?:Pick<OwnerHold,'cause'|'class'|'findings'|'ask'>):Promise<void>;
  acquireDispatchSlot(invocation:Invocation,owner:string,workflowId:string):Promise<{admitted:boolean;reason?:string}>;
  releaseDispatchSlot(invocation:Invocation,owner:string):Promise<void>;
}>(assessmentOptions);

export const blockedNotice=proxyActivities<Pick<typeof assessment,'announceBlockedTicket'>>({
  ...assessmentOptions,scheduleToCloseTimeout:'30 seconds',cancellationType:'TRY_CANCEL',
});

export const peerProbe=proxyActivities<Pick<typeof assessment,'sharedChecksRunning'>>({
  ...assessmentOptions,cancellationType:'TRY_CANCEL',
});

export const resumeAssessment=proxyActivities<Pick<typeof assessment,'prepareResume'>>({
  ...assessmentOptions,heartbeatTimeout:'5 seconds',
});

export const decisionActivities=proxyActivities<Pick<typeof assessment,
  'prepareOrchestratorTriage'|'readOrchestratorTriage'|'prepareRulingReview'|'readRulingReview'|'bindSplitRemainder'|'recordTicketDecision'|
  'readTicketDecisions'|'readAssignments'|'acquireDispatchSlot'|'releaseDispatchSlot'>>({...assessmentOptions,retry:{maximumAttempts:1}});

// A dry-run record (workflows started before 1.4.3 only, #970) never holds the ticket up for long and its failure changes nothing.
export const dryRunRecorder=proxyActivities<Pick<typeof assessment,'recordTriageDryRun'>>({
  ...assessmentOptions,scheduleToCloseTimeout:'1 minute',cancellationType:'TRY_CANCEL',retry:{...assessmentOptions.retry,maximumAttempts:3},
});

export const narrowingFiling=proxyActivities<Pick<typeof assessment,'bindSplitRemainder'>>({
  ...assessmentOptions,retry:{...assessmentOptions.retry,maximumAttempts:3},
});

export const finalReviewDispatch=proxyActivities<Pick<typeof assessment,'acquireDispatchSlot'|'releaseDispatchSlot'>>(finalReviewCleanupOptions);

export const publication=proxyActivities<{
  deliverCandidate(owner:Invocation,review:Review,outcome:InvocationOutcome,policy:Policy|undefined,verifier:Invocation,sourceMvp?:SourceMvpReview,checkout?:string):Promise<Delivery>;
  stopPublication(owner:Invocation,review:Review,candidate:string):Promise<void|UnlaunchedTemporalPublication|StoppedTemporalPublication>;
  reconcileAmendedPublication(owner:Invocation,review:Review):Promise<{base:string;reconciliation?:string;finding?:string}>;
}>({startToCloseTimeout:'5 minutes',heartbeatTimeout:'5 seconds',cancellationType:'WAIT_CANCELLATION_COMPLETED',
  retry:{initialInterval:'1 second',maximumInterval:'10 seconds'}});

export const inheritGoalPause=defineSignal<[{paused:boolean;revision:number}]>('inheritGoalPause');

export const goalPrerequisites=defineSignal<[GoalPrerequisites]>('goalPrerequisites');

/** A goal outcome waiting for the owner yields its goal slot, and asks for it back before it runs again. */
export const outcomeHold=defineSignal<[{workflowId:string;held:boolean}]>('outcomeHold');

export const holdResumeGranted=defineSignal('holdResumeGranted');

export const setAssignmentPaused=defineUpdate<PauseAcknowledgement,[PauseRequest]>('setAssignmentPaused');

export const amendAssignment=defineUpdate<PauseAcknowledgement&{pendingAmendments:number},
  [{instruction:string;expectedRevision:number;hold?:string;superagent?:true}]>('amendAssignment');

export const amendInstruction=defineSignal<[string]>('amend');

export const boundedFinalReviewActivities=proxyActivities<{
  prepareAggregateGoalReview:typeof prepareAggregateGoalReview;
  readAggregateGoalReview:typeof readAggregateGoalReview;
  bindReviewerSession(completed:Invocation):Promise<Invocation['nativeResume']>;
}>({startToCloseTimeout:'5 minutes',scheduleToCloseTimeout:'5 minutes',cancellationType:'WAIT_CANCELLATION_COMPLETED',retry:{maximumAttempts:1}});

export const stageConformanceActivities=proxyActivities<{fileStageConformance:typeof fileStageConformance}>({
  startToCloseTimeout:'15 minutes',retry:{maximumAttempts:3}});

export const intakeReplies = proxyActivities<{
  retainIntakeIssue(issue: IssueRequest, invocation: string, directory: string, outcome: InvocationOutcome): Promise<IssueSource>;
  retainIntakeReply(directory: string): Promise<PlanningReply>;
}>({ startToCloseTimeout: '30 seconds' });
