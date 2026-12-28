// Types of the ticket (assignment) workflow in invocation-workflow.ts (#971).
import type {Invocation,VerificationTiming} from '../agents/herdr.ts';
import type {CostAdmission} from '../runtime/invocation-cost.ts';
import type {TemporalLifecycleEvent} from '../work/temporal-workflow-reports.ts';
import type {MvpReviewBinding} from '../guard/mvp-verdict.ts';
import type {ClosedCase} from '../checks/closed-cases.ts';
import type {TEMPORAL_ISSUE_SOURCE_UNAVAILABLE,RECOVERED_VERIFIER_PAUSED} from '../contracts/temporal-evidence-signatures.ts';
import type {TicketCriterionEvidence} from '../contracts/ticket-need.ts';
import type {SourceVerdictReference} from '../checks/source-verdict.ts';
import type {LedgerNote,LedgerView,emptyLedger} from '../checks/findings-ledger.ts';
import type {invocationProof} from './invocation-workflow.ts';
import type {Suggestion as TriageSuggestion,RulingReview,OwnerRuleCard,NarrowingEvidence,NarrowingRequest,TriageStop,TriageContext,NarrowedTicket,DecisionRecord,Split} from '../checks/orchestrator-triage.ts';
import type {CiCheck,CiReceipt} from '../checks/ci-check.ts';
import type {ChangeImpact} from '../checks/change-impact.ts';
import type {Invariant} from '../checks/invariant-verdict.ts';
import type {SourceRejection} from '../checks/source-repair-review.ts';
import type {Project} from '../project/project.ts';
import type {BackendSelection} from '../agents/backend-config.ts';
import type {RecoveryReaderBinding} from '../checks/recovery-evidence.ts';
import type {Assignment} from '../state/assignments.ts';
import type {AggregateReviewOutcome} from './goal-preparation.ts';
import type {LivePatch} from './live-patches.ts';
import type {TicketIntegrationGroup,TicketIntegrationMember,TicketIntegrationStep,IntegrationUpdate} from './ticket-integration.ts';
import type {RepairKinds,LoopController} from '../work/loop-controller.ts';
import type {FailurePrint} from '../checks/failure-print.ts';
import type {CheckContention} from '../runtime/shared-check.ts';
import type {BuildStepEvidence} from '../checks/project-check-step.ts';
import type {FinalReviewResult} from '../work/final-review.ts';
import type {ModelChoice} from '../agents/native-model.ts';
import type {TicketState} from './ticket-state.ts';
import type {CancellationScope,ChildWorkflowHandle,workflowInfo} from '@temporalio/workflow';
import type {AssignmentWait} from '../work/assignment-result.ts';
export type {PauseAcknowledgement} from '../contracts/record-types.ts';

export interface InvocationActivities {
  executeInvocation(invocation:Invocation,cost?:CostAdmission):Promise<Pick<InvocationOutcome,
    'state'|'directory'|'exitCode'|'failure'|'failureCode'|'stopRequested'|'model'|'verificationTiming'|'execution'|'checkContention'|'buildSteps'|'remoteWriterFallback'|'launchFailure'|'projectProblem'>>;
  stopInvocation(invocation:Invocation,holdRecoveredVerifier?:true):Promise<void|'unstarted'|'stopped'>;
}

export type InvocationLocation = Pick<Invocation, 'id' | 'cwd' | 'directory'>;

export type ObserveStage=(stage:string,invocation:Invocation,candidate?:string,base?:string,detail?:string,check?:TemporalLifecycleEvent['check'],at?:string,ci?:TemporalLifecycleEvent['ci'])=>void;

export type SourceMvpReview = {binding:MvpReviewBinding;acceptance:string[]};

export type EffectiveBase={from:number;invocation:string;review?:string;outcome?:string;acceptance?:string[];caseList?:ClosedCase[]|null;briefRevision?:number;steps:number};

/** A contribution's amendments. `base` is its input before any amendment, kept across a resume; `revoked` names texts
 * its parent revoked after they were applied, and `rebuild` makes it rebuild its input without them (#816). */
export interface Amendments {instructions:string[];applied:number;base?:EffectiveBase;revoked?:string[];rebuild?:true;/** Texts among them that the Orchestrator ruled itself: they approve no rule change (#1156). */automatic?:string[]}

export interface LedgerLocation {state:string;intake:string;key:string;decisionRun?:string}

export interface Contribution {invocation:Invocation;children?:Contribution[];observation?:InvocationOutcome;paused?:boolean;amendments?:Amendments;review?:Review;key?:string;dependencies?:string[]}

export type TransportCause='Codex connection failed'|'Codex connection closed';

export interface VerifierTransportFailure {cause:TransportCause;invocation:string;directory:string;session?:string}

export interface Verification {correctable?:true;/** The answer was no readable JSON, also after the same session was asked again (#1236). */unstructured?:true;vanished?:true;/** No reviewer of this candidate ever started. */unstarted?:true;projectProblem?:InvocationOutcome['projectProblem'];candidate?:string;base:string;transportPolicyHash?:string;pass:boolean;status:'passed'|'rejected'|'unavailable';findings:string[];evidence:string[];followUps?:string[];directory:string;verdictSha256?:string;structuredBlockers?:boolean;resultFingerprint?:string;failureCode?:typeof TEMPORAL_ISSUE_SOURCE_UNAVAILABLE|typeof RECOVERED_VERIFIER_PAUSED;resumeCondition?:string;
  ticketCriteria?:TicketCriterionEvidence[];
  /** Compact rejecting verdicts in the order their findings and evidence appear. */
  verdictReferences?:SourceVerdictReference[];
  /** A required check, not the Verifier, rejected the candidate; afterReview: it failed after a passed review and again on a re-run. */
  checkFailure?:CheckFailure;
  gateRejected?:true;
  reviewedDirectory?:string;
  checkSuggestions?:string[];
  /** The Runner?s merge with the moved target needs repair. */
  reconciliation?:true;
  outsideContribution?:true;
  /** The candidate rewrites a recorded rule that neither the plan nor the owner named (#1252). Only the reading Activity sets it. */
  unplannedRule?:true;
  findingSummaries?:string[];
  /** The Developer reported that a program, service or access is missing (#1244). */
  externalWait?:true;
  /** The passages of the ticket that the Developer reported as contradicting each other. */
  conflicts?:string[];
  /** The recorded invariant, by ID or number, that a passage in `conflicts` comes from. */
  conflictRules?:Record<string,string>;
  /** The outcome waits in its workflow for the owner instead of ending. */
  ownerHold?:OwnerHold;
  /** The Verifier's class and repeat notes on its findings. */
  ledger?:LedgerNote[]}

export interface CheckFailure {name?:string;tier?:'fast'|'full';stage:'candidate'|'integration';afterReview?:true;kind?:'ci';
  /** It failed again on a second run of the same candidate, before any repair (#1181). */
  repeated?:true;
  /** What the check said, to compare with other runs of it (#1181). */
  print?:FailurePrint}

export interface OwnerHold {kind:'recheck'|'decision'|'replan';reason:string;
  ownerOnly?:true;
  resumeCondition?:string;
  publication?:true;
  /** Set when Re-check is not offered: the reviewer refused the same verdict again and nothing it reads has changed. */
  recheckWithheld?:true;
  /** The Developer stopped because something outside the code is missing: Re-check runs it again on its own work (#1244).
   * With `conflicts` the owner says by it that neither passage changes, because the cause lay outside the ticket. */
  goOn?:true;
  checkSetup?:true;
  /** What has to be put right outside the ticket: known since an earlier stop, and the check still fails that way on the base too. */
  outside?:string;
  /** It is a file of this repository on the target branch, as the Orchestrator said. */
  inRepository?:true;
  /** Names this wait, so an answer can only settle the question it was given for. */
  id?:string;
  /** The Orchestrator's one question with its suggested answers; the chosen answer is applied as the amendment. */
  ask?:{question:string;suggestions:TriageSuggestion[];why?:string;review?:RulingReview;ruleCard?:OwnerRuleCard;failedAnswer?:{id:string;reason:string};outside?:string;inRepository?:true};
  autoApply?:TriageAutoApplyDecision;
  /** The finding class the hold is about, so an owner ruling restarts its count. */
  class?:string;
  afterRuling?:true;
  ledger?:string;
  narrowing?:NarrowingEvidence;
  narrowingRequest?:NarrowingRequest;
  contradiction?:LedgerView['contradicted'];
  findings?:string[];
  /** The passages of the ticket that contradict each other. The owner says which one holds. */
  conflicts?:string[];conflictRules?:Record<string,string>;
  /** The answer to the same contradiction before, which left both passages in place. */
  lastAnswer?:string}

/** Only workflows started before 1.4.3 carry these (#970): the dry run of the removed triage.autoApply setting. */
export interface TriageAutoApplyDecision {wouldApply:boolean;reason:string}

export type TriageDryRunAnswer={kind:'proposal'|'other';by:'owner'|'superagent';answer:string;label:string}|{kind:'instruction';by:'owner'|'superagent'}|{kind:'recheck'|'expired'};

/** `approach`: how the Developer goes on under the unchanged acceptance (#1181). */
export type TriageSettlement='applied'|{finding:string}|{approach:string}|{ask:NonNullable<OwnerHold['ask']>;autoApply?:TriageAutoApplyDecision};

export interface TriageRequest {id:string;directory:string;owner:Invocation;team:Team;location:LedgerLocation;stop:TriageStop;reason:string;verdicts:string[];checkTail?:string;
  recurringClass?:string;autonomy?:'ask';bounded?:true;afterRuling?:true;ledger?:string;base?:string;checkSetup?:true;
  requireCaseList?:true;
  contradiction?:LedgerView['contradicted'];narrowing?:NarrowingEvidence;narrowingRequest?:NarrowingRequest;
  canNarrow?:boolean;approach?:true;context?:TriageContext;previousError?:string;previousAnswer?:string}

export interface Policy {checks?:Invocation[];ciChecks?:CiCheck[];reuseOnIntegration?:boolean[];impact?:ChangeImpact;lessonScopeExempt?:true;policyHash?:string;finding?:string;repairRequired?:boolean;resumeCondition?:string;verificationSlot?:true}

export interface SourceVerificationContext {/** The project has a REVIEW.md at the base commit; the Activity reads it. */reviewGuide?:true;candidate:string;base:string;author:string;checks?:CheckObservation[];plannedChecks?:Invocation[];rejectedReview?:SourceRejection;reconciledReview?:ReconciledReview;
  impact?:ChangeImpact;policyHash?:string;contributions:InvocationOutcome[];narrowedAcceptance?:string[];caseList?:ClosedCase[]|null}

export interface ResultBrief {id:string;outcome:string;acceptance:string[];briefRevision?:number;feedback?:string[];caseList?:ClosedCase[]|null}

export interface Team extends ResultBrief {directory:string;workspaceRoot?:string;project:Project;effect?:'change';prototype?:true;owner?:string;/** The ticket's findings ledger once the owner has ruled on it, as its roles read it. */ledger?:string;backend?:BackendSelection;rolePolicy?:1;evidenceReader?:RecoveryReaderBinding}

export interface AssignmentRequest {base:string;assignments:Assignment[]}

export type GoalPrerequisites={aggregate?:{manifest:GoalManifest;key:string;outcomes:AggregateReviewOutcome[]};blocked?:true};

export interface Review {/** Patch ids the preparing Activity decided: a late check of one reads this recorded input and never calls patched(), whose answer in a replaying activation is false (#920). */
  livePatches?:readonly LivePatch[];/** The Verifier's input supplies a scoped invariant, so verification narrows it to the candidate (#760). */
  scopedInvariants?:true;/** The project has a REVIEW.md at the base commit; the Verifier receives it at review time. */reviewGuide?:true;checkSuggestionTicket?:Pick<LedgerLocation,'state'|'intake'|'key'>;deterministicGate?:true;candidateChecksBase?:string;ticket?:{intake:string;key:string};validationOwner?:InvocationLocation;concurrentDelivery?:true;goalPublication?:boolean;goalPrerequisites?:GoalPrerequisites;aggregate?:{manifest:GoalManifest; key:string; outcomes:AggregateReviewOutcome[]};temporalRoute?:{state:string;admission:'temporal';attempt:string};ownerResponseTimeoutMs?:number;invocation:Invocation;base:string;checks?:Invocation[];project?:Project;repair?:boolean;deliver?:boolean;priorOwners?:Invocation[];sourceContribution?:boolean;contributionLead?:string;team?:Team;narrowingRounds?:number;narrowed?:NarrowedTicket;
  /** What the owner's answers and amendments add to the ticket, for the final review of its goal. */
  amendments?:string[];
  targetSatisfaction?:true;preflightDecision?:DecisionRecord;initialLedgerView?:LedgerView;
  /** Null represents a current ticket with no applied narrowing. Earlier histories omit the field. */
  narrowingDecision?:string|null;
  integrationTicket?:string;integrationGroup?:TicketIntegrationGroup;publicationRetry?:number;
  integrationMembers?:TicketIntegrationMember[];integrationTree?:string}

export interface Delivery {unchanged?:true;status:'delivered'|'unavailable'|'busy'|'moved'|'recheck'|'refresh'|'dirty-target';commit?:string;base?:string;commits?:string[];policyHash?:string;finding?:string;reconciliation?:string;index?:number;retryPublication?:true;retainedPublication?:true;blocker?:{goal?:string;ticket?:string;candidate?:string}}

export interface CheckObservation {mutation?:true;coverage?:true;flakyRetryOf?:string;name?:string;tier?:Invocation['checkTier'];invocation:string;candidate:string;base:string;state:string;exitCode?:number;directory:string;cwd?:string;checkWorkspace?:Invocation['checkWorkspace'];execution?:Invocation;failure?:string;failureCode?:string;missingCheckLauncher?:true;policyHash?:string;reusedFrom?:string;verificationTiming?:VerificationTiming;carriedFrom?:CheckReceiptOrigin;contentionSuggestion?:string;contentionExhausted?:true;contentionRetried?:true}

export interface CheckReceiptOrigin {spec:Invocation;receipt:Omit<CheckObservation,'carriedFrom'>}

export interface ReconciliationReviewOrigin extends PassedCheckReview {
  policyHash:string;sourceMvp?:SourceMvpReview;
}

export interface ReconciledReview {previous:Verification;current:{base:string;candidate:string};targetChanges:string;candidateChanges:string}

export type RepairCheck = Pick<CheckObservation,'invocation'|'candidate'|'base'|'state'|'exitCode'|'directory'|'failure'|'verificationTiming'|'tier'|'name'|'mutation'|'coverage'|'checkWorkspace'|'contentionSuggestion'> & {stage:'candidate'|'integration'};

export type ChangedFile = Pick<ChangeImpact['files'][number], 'status'|'path'|'previousPath'>;

export interface RepairAttempt {
  sequence:number;invocation:string;directory:string;briefRevision:number;candidate?:string;base:string;policyHash?:string;kind?:keyof RepairKinds;
  verification?:Pick<Verification,'status'|'directory'|'gateRejected'|'reviewedDirectory'>;
  secondOpinion?:string;
  verifierTransportFailures?:VerifierTransportFailure[];
  aggregate?:{pass:boolean;directory:string};
  gateFirst?:true;
  checks?:RepairCheck[];
  ciChecks?:CiReceipt[];
  ciReview?:{status:'passed';directory:string};
  remainingChecks?:number;
  changedFiles?:{files:ChangedFile[];omitted:number};
  errorSignatures?:string[];
}

export interface InvocationOutcome {
  /** Why a named work item could not be read. */
  issueError?:string;
  gateFirst?:true;
  stopRequested?:true;
  ciChecks?:CiReceipt[];
  ciReview?:RepairAttempt['ciReview'];
  targetSatisfaction?:true;
  narrowed?:NarrowedTicket;
  ticketIntegration?:TicketIntegrationStep;
  checkContention?:CheckContention;
  contributionClosedAt?:string;
  /** An extra first-review pass that failed twice, reported beside the signed verdict, never inside it. */
  secondOpinion?:string;
  followUps?:string[];
  missingCheckLauncher?:true;
  buildSteps?:BuildStepEvidence;
  remoteWriterFallback?:string;
  /** The scoped invariants that this Developer's change falls under, in full. A repair starts with them, since its assignment has only their titles. */
  appliedInvariants?:Invariant[];
  /** Why no try of this launch started its role; the state is then interrupted. */
  launchFailure?:string;
  /** That reason is something only the owner can repair (the project's folder or settings), so another try does not help: what has to be true first (an older worker says only that). */
  projectProblem?:true|string;
  authoredCandidate?:string;repairKinds?:RepairKinds;contribution?:{key:string;dependencies:string[];base?:string};contributionNotes?:string[];rebuttal?:true;output?:string;failurePrint?:FailurePrint;aggregate?:FinalReviewResult;state:string;exitCode?:number;directory:string;execution?:Invocation;model?:ModelChoice;verificationModel?:ModelChoice;verificationTiming?:VerificationTiming;failure?:string;failureCode?:string;contributions?:InvocationOutcome[];verification?:Verification;verifierTransportFailures?:VerifierTransportFailure[];unconfirmedVerifierStop?:true;checks?:CheckObservation[];repairs?:number;repairHistory?:{attempts:RepairAttempt[];omitted:number};delivery?:Delivery;integrationChecks?:CheckObservation[];amendment?:{source:string;revision:number;instructions:string[]};assignment?:{effect:'change';phase:'Contributed';candidate:string;base:string;integrated?:true};assignmentRequests?:AssignmentRequest;requiredVerification?:boolean}

export interface PassedCheckReview {verifier:Invocation;verification:Verification;model?:ModelChoice;followUps?:string[];secondOpinion?:string;firstPassVerifiersCompleted?:number}

// Internal provenance for the final verdict and the ledger's original finding indices.
export interface VerifierRejection {findings:string[];rebuttal:boolean}

export type InvocationAttemptOutcome=InvocationOutcome&{verifierRejection?:VerifierRejection;developerRulingRequest?:true};

export interface RejectedAttempt {outcome:InvocationOutcome;policyHash?:string;briefRevision:number;passedReview?:PassedCheckReview;checks?:Invocation[];rebuttalReviewed?:true;ownerRecheck?:true;
  ownerRecheckTriage?:TriageSettlement;
  /** Consecutive re-checks after the Developer found no source change for a check failure after a passed review. */
  verifierRejection?:VerifierRejection;
  sourceRejection?:SourceRejection&MvpReviewBinding}

export interface PauseRequest { paused: boolean; expectedRevision: number }

export type HoldAnswer={answer:string;superagent?:true;recording?:Promise<OwnerHold|undefined>}|
  {instruction:string;superagent?:never;recording?:never};

export interface TicketRun {
  invocation:Invocation;
  children:Contribution[];
  review:Review|undefined;
  observation:InvocationOutcome|undefined;
  amendments:Amendments;
  /** How many amendments there were when the owner was last asked which of two contradicting passages holds. */
  conflictAskedAt?:number;
  preserveRecoveryInput:boolean;
  goalManaged:boolean;
  ticketState:TicketState;
  repositoryWait?:string;
  narrowingRounds:number|undefined;
  scopedNarrowing:boolean;
  loop:LoopController | undefined;
  control:{phase:'Running'|'Pausing'|'Paused'};
  execution:CancellationScope;
  resumeRequested:boolean;
  resumes:number;
  /** Developer runs that ended with no result because their process was gone (a power-off or a Windows stop). */
  vanishedDevelopers:number;
  /** Verifier runs that ended with no result because their process was gone: the first resumes in place, the next goes back to the ticket. */
  vanishedVerifiers:number;
  /** What this ticket's reviews noted without blocking on it, in every round. Absent for a ticket prepared before #1146. */
  reviewNotes?:Set<string>;
  /** What a failing check said on the old version, so that it runs there once and not after every repair (#1181). */
  oldVersion?:{key:string;result?:{passed:true}|{passed:false;print?:FailurePrint}};
  /** What the last question said has to be put right outside the ticket, and the check that failed then with what it said. */
  outside?:{check:string;text:string;inRepository?:true;print?:FailurePrint};
  /** The check of this attempt fails the same way on the old version. */
  failsBefore?:boolean;
  explicitPause:boolean;
  controlRevision:number;
  pauseAfterOperation:boolean;
  awaitingInvocation:boolean;
  transportRecovery:TransportRecoveryControl|undefined;
  owner:Invocation;
  currentReview:Review | undefined;
  contributions:InvocationOutcome[]|undefined;
  repairs:number;
  costRepair?:number;
  teamRepairSequence:number;
  ownerRechecks:number;
  recheckRequests:number;
  recheckHandled:number;
  recheckingOutcome:boolean;
  ownerNeed:OwnerHold|undefined;
  finalReviewHold:boolean;
  decisions:DecisionRecord[];
  appliedNarrowing:DecisionRecord|undefined;
  rulingMeta:Map<string, { settles?: string; by: "owner" | "orchestrator"; decision?: string; }>;
  holdSequence:number;
  heldClass:string|undefined;
  pendingAnswer:HoldAnswer|undefined;
  /** Whether the latest amendment came from a superagent, for the triage dry-run record. */
  superagentAmendment?:boolean;
  revokedAsk:DecisionRecord|undefined;
  revokedHeld:DecisionRecord|undefined;
  splitDecisions:WeakMap<Split, string>;
  revokes:string[];
  revokedTexts:Set<string>;
  effectiveBase:EffectiveBase|undefined;
  ownerNarrowingRequested:boolean;
  ledgerMemory:ReturnType<typeof emptyLedger>;
  ledgerView:LedgerView|undefined;
  ledgerLocation:LedgerLocation|undefined;
  retainRepairHistory:boolean | undefined;
  rejectedAttempt:RejectedAttempt|undefined;
  repairHistory:RepairAttempt[];
  attemptSequence:number;
  /** An attempt of this ticket handed in a change. */
  changedWork?:true;
  interrupted:InvocationOutcome|undefined;
  activeView:Pick<Invocation,'id'|'directory'>|undefined;
  activeRecoveredVerifier:Invocation|undefined;
  recoveredVerifierPauseStop:ReturnType<InvocationActivities['stopInvocation']>|undefined;
  recoveredVerifierPauseFence:Invocation|undefined;
  lifecycle:TemporalLifecycleEvent[];
  ticketIntegration:TicketIntegrationStep|undefined;
  integrationPending:boolean;
  integrationPaused:boolean;
  activeIntegrationOffer:string|undefined;
  offeredIntegration:boolean;
  integrationUpdate:IntegrationUpdate|undefined;
  withdrawingOffer:string|undefined;
  lifecycleSequence:number;
  inherited:{ paused: boolean; revision: number; };
  acknowledgedRevision:number;
  inheritedAtBoundary:boolean;
  nestedChildren:Map<string,Promise<ChildWorkflowHandle<typeof invocationProof>>>;
  nestedHeld:Set<string>;
  unconfirmedNestedStop:boolean;
  goalParent:ReturnType<typeof workflowInfo>['parent'];
  goalOutcome:boolean;
  yieldedSlot:boolean;
  slotGranted:boolean;
  attemptPolicy:Policy|undefined;
  attemptChecks:Invocation[]|undefined;
  passedReview:PassedCheckReview|undefined;
  sourceRejection:SourceRejection|undefined;
  sourceApproved:boolean;
  recordedSupersededAttempt:boolean;
}

export type EscalationContext={
  outcome:InvocationOutcome;
  checkStop:RejectedAttempt|undefined;
  triage:(stop:TriageStop,reason:string,recurringClass?:string,hold?:OwnerHold,approach?:boolean)=>Promise<TriageSettlement|undefined>;
};

export type Deadline='owner-response'|number;

export type OutcomeEscalation={
  needs:'outcome';
  deadline:'owner-response';
  context:EscalationContext;
  holdKind:'provided'|'reviewed-check-or-decision';
  settlement?:TriageSettlement;
}&(
  {triage:false;bindCheck?:true}|{triage:TriageStop}
);

export type WaitEscalation={needs:'revoked-decision';deadline:'owner-response'}|{needs:'final-review';deadline?:number};

export type ContributionEscalation={needs:'contribution';outcome:InvocationOutcome};

export type AttemptPhase='checking'|'reviewing'|'integrating'|'final-review'|'waiting-repository';

export interface UnavailablePass {reason:string;invocation?:Invocation;unconfirmedStop?:true}

export type StartAssignmentChild=(workflowId:string,args:Parameters<typeof invocationProof>)=>Promise<InvocationOutcome>;

export interface CheckReuse {policyHash:string;previous?:CheckObservation[];eligible?:boolean[];origins?:Array<CheckReceiptOrigin|undefined>}

export interface CheckRetry {suffix:string;index?:number}

export interface TransportRecoveryControl {active:boolean;revision:()=>string;boundary:()=>Promise<void>;replacement?:CancellationScope;unresolvedStop?:boolean}

export interface GoalManifest {
  path: string;
  sha256: string;
}

export interface GoalOutcome {
  key: string;
  effect: 'change';
  dependencies: string[];
  trackerTicket?:true;
  gateSetup?:true;
}

/** `acceptPass` offers the answer that integrates on the reviewer's pass and the Verifier's recorded evidence (#61). */
export type ReviewWait=Pick<AssignmentWait,'reason'|'resumeCondition'>&{acceptPass?:true;recheckWithheld?:true};

export type AwaitDeliveryEvidence=(waiting:ReviewWait&{publication?:true},deadline?:number)=>Promise<'recheck'|'expired'|'accepted'>;

export type AwaitFinalReviewEvidence=(waiting:ReviewWait,deadline:number)=>Promise<'recheck'|'expired'|'accepted'>;
