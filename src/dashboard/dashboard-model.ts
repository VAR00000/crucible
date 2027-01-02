import type {CaseOverride} from '../checks/case-dispatch.ts';
import {planningAnswers,takesPlanning,type OfferedReply,type PlanningAnswer,type PlanningQuestion} from '../state/planning-question.ts';
// The dashboard's view model: plain facts in, what the owner reads out. No I/O here; dashboard-data.ts gathers the facts.
import type {LiveWorkerModel} from '../agents/native-worker-model.ts';
import {blockedRoots,clip,plainLine,readableFinding,readableText,readFinding,ruleName,ruleOf,type Rule} from '../platform/outcome-text.ts';
import {inScopeReports,omittedInvariants,suppliedAssignment,type Invariant,type OmittedInvariant} from '../checks/invariant-verdict.ts';
import {capFollowUps,classifyCaseFindings,ledgerNotes,reviewNotes,verdictFindings,verdictLedger} from '../checks/findings-ledger.ts';
import {approvedMeasures,measureFindings} from '../checks/measure-verdict.ts';
import {briefCaseList,effectiveCaseList,type ClosedCase} from '../checks/closed-cases.ts';
import {MERGE_CONFLICT_STAGE,SENT_BACK_STAGE} from '../work/loop-controller.ts';
export {shortTitle} from '../work/ticket-status.ts';
import {attempts,BUDGET_WAIT_STAGE,checkLabel,currentStep,FINAL_REVIEW_STEP,leaf,oldVersionRun,rounds,shortTitle,SLOT_WAIT_STEP,type Round} from '../work/ticket-status.ts';
import {sumCodebaseMemoryUsage,type CodebaseMemoryUsage} from '../memory/codebase-memory-usage.ts';
import type {NarrowedTicket} from '../checks/orchestrator-triage.ts';
import type {Decided,OwnerAsk,OwnerRuleCard} from '../contracts/owner-ask.ts';
export type {Decided,OwnerAsk};
import type {Release} from '../platform/release.ts';
import {againAnswer,ownerQuestion,reviewCondition,unplannedRuleReason,type EarlierQuestion,type OpenQuestion,type OwnerQuestion} from '../contracts/owner-question.ts';
import type {ReleaseChannel} from '../contracts/release-version.ts';
import type {WhatsNew} from '../platform/release-notes.ts';
import {finalReviewCouldNotRun,undeliveredOutcomes} from '../work/final-review.ts';
import {conformanceNotes} from '../checks/review-obligations.ts';
import type {SuperagentAction,SuperagentSnapshot} from '../superagent/superagent-queue.ts';
import type {WorkerStart} from '../runtime/worker-supervision.ts';
import type {RemoteWriterRequest} from '../agents/remote-writer.ts';
import {calledOffBy} from '../contracts/ticket-binding.ts';
import {serviceUnreachable} from '../platform/unreachable-service.ts';
import {remoteWriterRunnerLabel} from '../agents/remote-writer-runner.ts';
import {cliSignIn,type CliBackend} from '../agents/backend-config.ts';
import type {WaitCause} from '../contracts/owner-wait.ts';
import type {SpendTotal} from '../checks/cost-budget.ts';
import type {GoalOutcomeReceipt} from '../work/assignment-result.ts';
import {CRUCIBLE_GUARD_DENIED} from '../contracts/temporal-evidence-signatures.ts';
import {addProjectCheckStep,missingProjectCheckStep} from '../checks/project-check-step.ts';
import {joinChoices,type Choice} from '../contracts/choices.ts';
import type {RemarkNews} from '../contracts/remarks.ts';
import {pullRequestWords,type PullRequestView,type PullRequestWords} from '../contracts/pull-request.ts';
import type {TicketNeedCheck} from '../contracts/ticket-need.ts';
import type {TicketIntegrationStep} from '../temporal/ticket-integration.ts';
import {deliveryNotStartedYet} from '../project/delivery-start.ts';
import {startedByItself,stopWords} from '../state/intake-question.ts';

export interface TicketLink {label:string; url:string; title:string; closed?:boolean; /** Delivered and open until the others have its work, by a pull request or a push. */ inReview?:'pull-request'|'push'; identity?:string; /** Why Crucible could not assign it to the owner. */ unassigned?:string; /** A link the owner named; Crucible never writes to it. */ external?:true;
  /** The item a request named that no ticket binding carries: shown, but neither a filed ticket nor one that can run again. */ requested?:true}
/** The goal's ticket bindings, without a requested item that only links. */
const boundTickets=(goal:Pick<GoalFacts,'tickets'>)=>goal.tickets.filter(ticket=>!ticket.requested);
/** One lifecycle event of an outcome, with times read from its invocation receipts where the event itself has none. */
export interface TimedEvent {
  stage:string; directory:string; at?:string; end?:string; detail?:string; candidate?:string; base?:string; policyHash?:string; resumeAt?:string; offline?:boolean;
  /** The CLI whose sign-in a waiting role misses. */ signedOut?:CliBackend;
  /** The CLI that a waiting role runs on. */ cli?:CliBackend;
  /** The tracker that a request waits for. */ service?:string;
  remoteWriterFallback?:string;
  /** The cloud that ran this Developer, and its session when the address is known. */
  hosted?:{runner:string;url?:string};
  /** Milliseconds this run waited for its provider before it went on. */
  waited?:number;
  observedGuardDenials?:number;
  codebaseMemoryUsage?:CodebaseMemoryUsage;
  codebaseMemoryRole?:'developer'|'verifier'|'triage'|'rulingReview';
  /** The Verifier's verdict, on a verdict event. */
  verdict?:Verdict;
  /** A completed Verifying invocation's own pass, before the workflow reports the round verdict. */
  reviewPassed?:true;
  ci?:import('../work/temporal-workflow-reports.ts').TemporalLifecycleEvent['ci'];
  github?:import('../checks/ci-check.ts').GitHubRunStatus;
  triage?:TriageTurnView;
  check?:{mutation?:true;property?:true;coverage?:true;phase:'candidate'|'integration';tier?:'fast'|'full';name?:string;position:number;total:number;startedAt?:string;checkWorkspace?:'clean'|'developer';runMs?:number;measured?:CheckMeasure;command?:string};
}
/** A Verifier verdict as a person reads it: one sentence, then points, follow-ups, and the method details last. */
export interface Verdict {pass:boolean; summary:string; points:string[]; followUps:string[]; droppedFollowUps?:number; details:string[];
  findings?:string[];
  rejectionClasses?:string[];
  /** Each acceptance criterion's result, in acceptance order, when the Verifier gave one. */
  met?:boolean[];
  /** Each recorded architecture invariant as the Verifier reported it. */
  invariants?:InvariantResult[];
  /** Scoped invariants this review was not given because no changed path is in their scope. */
  outOfScope?:OmittedInvariant[]}
/** One invariant as the Verifier reported it, named from the rule text that review received; number only when that text is unknown. */
export interface InvariantResult {index:number; status:'held'|'violated'|'changed'; evidence?:string;
  /** "Invariant 3: Availability controls every decision", the same name findings use. */
  name:string;
  /** The short title and full rule text the Verifier was given. */
  title?:string; rule?:string;
  /** The paths the rule applies to; absent for a global rule. */
  scope?:string[];
  /** The changed files that brought a scoped rule into this review, which then stand instead of the scope. */
  files?:string[]}
/** A delivery's check time per tier in seconds, its budget warnings, flaky checks, and the project's recent deliveries. */
export interface CheckTime {fast?:number; full?:number; over:string[]; flaky:string[]; at?:string; trend?:{fast?:number;full?:number}[]}
/** Submission: the Factory sent the attempt back before any review or check (uncommitted work, a broken report, a check-policy finding). */
export interface Repair {round:number; cause:'Verifier'|'Check'|'Merge'|'Submission'; at?:string; findings:string[];
  /** A merge conflict with the target: the target's commit then, and the files that both sides had changed. */
  target?:{commit:string;files:string[]}}
/** A ticket's repair rounds by cause, so a multi-ticket goal never reads as one ticket in round N. */
export interface RepairKinds {verifier:number; check:number; merge:number; submission?:number}
export interface Tail {role:string; text:string; at?:string; /** The raw shell command `text` describes, shown behind a details toggle. */ command?:string}
export interface WorkerOutput {role:string; text?:string; retained:boolean}
interface KnowledgeScope {paths:string[];base?:string;revision?:string}
export interface OutcomeFacts {
  knowledge?:KnowledgeScope;
  plannedSize?:import('../store.ts').TicketSize;
  /** How much the planned ticket asks for. */
  demand?:import('../work/ticket-demand.ts').TicketDemand;
  /** The ticket workflow's own status of a running ticket (#972). */
  status?:import('../work/ticket-status.ts').TicketStatus;
  mutation?:'not configured';
  property?:'not configured';
  coverage?:'not configured';
  checkSuggestions?:string[];
  caseList?:ClosedCase[]|null;
  /** The worker's recent activities, kept by the data layer across refreshes. */
  activity?:Tail[];
  key:string; title:string; ticket?:TicketLink; dependencies:string[];
  dependencyReasons?:Record<string,string>;
  integration?:TicketIntegrationStep;
  events:TimedEvent[]; started?:boolean; mergedCommit?:string; /** The target had everything already; nothing was merged. */unchanged?:true; deliveryMatch?:'exact'|'patch'|'squash'|'missing'; deliveredAt?:string;
  dispatchedAt?:string;
  manualLanding?:import('../store.ts').TicketLanding;
  stale?:true;
  cancelled?:true;
  /** Who cancelled it (`owner`, or the name of the superagent that did it) and when. */
  cancellation?:{by?:string;at?:string;why?:string};
  deliveryCi?:TimedEvent[];
  retainedCi?:TimedEvent[];
  earlierCi?:TimedEvent[];
  /** Invocation steps retained alongside the ticket's own lifecycle events. */
  relatedSteps?:StepView[];
  needChecks?:TicketNeedCheck[];
  trackerCloseFailure?:{reason:string;at:string;nextTry?:string};
  /** Why the ticket's acceptance boxes stayed open at delivery. */
  openBoxes?:{reason:string;at:string};
  /** Whether the live report has a worker for this ticket. */
  workerActive?:boolean;
  workerOutput?:WorkerOutput[];
  /** What the Developer of this delivered ticket chose without asking. */
  choices?:Choice[];
  receipt?:{status:string; narrowed?:NarrowedTicket; failureCode?:GoalOutcomeReceipt['failureCode']; waiting?:{reason:string; resumeCondition?:string; resumeAt?:string}; reason?:string;replacement?:string;followUps?:string[];
    /** Prerequisites that stopped, so this ticket never started. */
    blockedBy?:string[]};
  paused?:boolean; pausing?:boolean; activityWait?:string;
  /** The workflow's owner request. Null means the workflow reports no open hold. */
  needs?:EarlierQuestion|null;
  /** An owner hold confirmed by the latest parent read. */
  parentHold?:Pick<OpenQuestion,'kind'|'id'>;
  /** Ready to start but held by the machine's parallelism limit. */
  queued?:'machine limit';
  /** Nothing of this ticket runs, because its next step waits for a place on the machine. */
  slotWait?:{reason:string; since:string};
  /** Live contributors of a ticket with a team, besides its lead. */
  team?:{name:string;tail?:Tail}[];
  /** What the Orchestrator settled on this ticket without the owner, newest last. */
  decided?:Decided[];
  stop?:{findings?:string[]; failure?:string; status?:string; resumeCondition?:string};
  repairs:Repair[]; tail?:Tail; commit?:{sha:string; url?:string}; temporal?:string;
  /** The repository's main branch, and whether the delivered commit is in its remote; absent where that is not known. */
  landing?:{main?:string;pushed?:boolean};
  /** The Verifier's closing words on the last verdict. */
  verdict?:string;
  /** The ticket's acceptance criteria, in order. */
  acceptance?:string[];
  /** Indices of acceptance criteria the plan validator tagged as factory obligations. */
  factoryObligations?:number[];
  /** The whole-goal review the final ticket ran, when the goal has several tickets. */
  finalReview?:{at?:string;end?:string;verdict?:Verdict};
  checkTime?:CheckTime;
  /** A worker request only a person can answer: what it asks, why, and when the Factory declines it unanswered. */
  approval?:Approval;
  /** A prompt the worker terminal shows that no recorded request explains. */
  prompt?:{role:string;kind:string;at?:string};
}
export interface Approval {invocation:string; thread:string; requestId:string|number; method:string; role:string;
  command?:string; cwd?:string; scopes?:string; reason?:string; at?:string; until?:string; declineOnly?:boolean;
  /** Longer than the page shows: only Decline here, or answer it in the worker terminal. */
  truncated?:boolean;
  /** The owner answered; the worker has not applied it yet. */
  answered?:'accept'|'decline'}
export interface GoalFacts {
  id:string; project:string; projectName:string; title:string; target:string;
  /** What the plan of this request does, when it is one ticket. */
  asked?:string;
  release?:string;
  continuationOf?:string;
  /** The pull request its owner asked for, or the one that exists. */
  pullRequest?:PullRequestView;
  /** That other people commented on its tickets or its pull request, without their words. */
  remarks?:RemarkNews[];
  /** The plan came back because a teammate has a ticket of it (#1113). A submitted brief has no planning turn that would show it. */
  ticketsTaken?:boolean;
  dependentContinuation?:import('../work/dependent-tickets.ts').DependentOfferSummary;
  dependentContinuationProblem?:string;
  pending:boolean; planningClosed?:boolean;
  /** What the request asks its owner before or beside its work. */
  planningQuestion?:PlanningQuestion;
  /** The planner's last words. `settled`: they ended the conversation. */
  lastReply?:string; settled?:true; noWork:boolean;
  caseOverrideAllowed?:boolean;
  /** The work started with the reply to the request itself, without another word from the owner. */
  selfStarted?:true;
  caseOverrides?:CaseOverride[];
  turns:{at?:string; end?:string}[]; ticketsAt?:string; tickets:TicketLink[];
  ciChecks?:string[];
  admitted:boolean; status?:string; /** Why a failed run ended. */failure?:string; startedAt?:string; closedAt?:string; paused?:'user'|'pausing'|'paused';
  /** Who paused it and since when; `crucible`: by the pause of the whole installation. */
  pause?:{by:string;since?:string;crucible?:true};
  /** Accepted during an installation-wide pause: it is planned or started after `crucible resume`. */
  waitsForResume?:true;
  /** Nothing issued the planning turn of the last message yet, so no worker can take it up (#1344). */
  turnUnissued?:true;
  /** When the dashboard first saw this goal paused: a paused goal's timer counts from here. */
  pausedAt?:string;
  /** The planning agent of this turn has not started yet: it waits for a free place or for the budget. */
  plannerWaits?:true;
  /** Its agent waits for a free place on this machine. */
  plannerSlot?:{reason:string; since:string};
  /** The planning agent waits for its provider. */
  plannerWait?:TimedEvent;
  /** When the planning agent of this turn started, which can be long after the owner's words. */
  plannerStartedAt?:string;
  ended?:boolean; unavailable?:boolean; temporal?:string; planningTail?:Tail;
  /** Why the goal's workflow status could not be read: the endpoint, the run ID or the read error. */
  unavailableReason?:string;
  /** Temporal lists the run and its first report has not arrived yet (#1100). */
  unread?:true;
  outcomes:OutcomeFacts[];
  /** A later goal took over this goal's ticket, or repeated its request. */
  superseded?:boolean;
  /** The newest of those later goals. */
  supersededBy?:{id:string;title:string};
  /** The owner dismissed it: a draft is discarded, a stopped goal leaves Needs you. */
  dismissed?:boolean;
  /** Called off before any work began. */
  withdrawn?:{at:string;by?:string;why?:string};
  /** The Orchestrator settled the brief; the owner has not said go yet. */
  ready?:boolean; revision?:number;
  /** The owner asked for the settled plan to be built: delegation is under way. */
  starting?:boolean;
  deliveryStartUnissued?:boolean;
  /** Why the last try to start the settled plan failed. */
  startProblem?:string;
  /** The approved start waits for a goal the plan depends on; it starts by itself when that goal lands (public #58). */
  startWait?:{goal:string;title:string;since?:string};
  /** The settled plan depends on goals that have not landed, before any start was asked for. */
  planDependsOn?:string[];
  /** The route the Orchestrator took ("grill-with-docs, then architecture, ...") and the planning conversation. */
  route?:string; conversation?:{role:'user'|'assistant';text:string}[];
  /** What planning chose without asking. */
  choices?:Choice[];
  /** How the goal's workers run: yolo (full access, no prompts) or sandboxed (Codex asks before leaving its sandbox). */
  permission?:'yolo'|'sandboxed'|'mixed';
  workers?:LiveWorkerModel[];
  /** The final review of a split request while the goal runs: its Verifier's start, end, verdict, the ticket it sends back and its activity. */
  /** The parent ticket the request resolves, from its brief. */
  parent?:TicketLink;
  aggregateReview?:{directory:string; at:string; end?:string; pass?:boolean; summary?:string; sendsBack?:string; tail?:Tail;unavailable?:string;findings?:string[];
    /** The reviewer waits for its provider (#1137). */ wait?:TimedEvent};
  aggregatePassed?:boolean;
  aggregateUnavailable?:string;
  aggregateFindings?:string[];
  aggregateContractCoverage?:string;
  /** A passed stage's conformance findings with the follow-up ticket each became (#562). */
  aggregateConformance?:string[];
  aggregateHold?:EarlierQuestion&{id:string};
  historyMissing?:boolean;
  workerRecovery?:{reason:string;command:string};
}
export type StepState = 'done'|'current'|'failed'|'stopped'|'waiting'|'todo';
export interface CheckRunView {
  /** What a further run of the same check is, so that two lines with one name differ. */
  repeat?:'on the old version'|'in a fresh checkout'|'run again';
  name:string; /** A property test, a check of its own (#1173). */ property?:true; phase:'candidate'|'integration'; workspace?:'clean'|'developer';
  result:'queued'|'running'|'waiting'|'passed'|'failed'|'superseded'; runMs?:number;
  /** What a coverage or mutation check measured, read from its retained report (#989). */
  measured?:CheckMeasure;
  /** The fingerprint of the command that ran, when its record is still there (#1359). */
  command?:string;
}
/** A coverage check's line percentage (null when the report has no line data), minimum and report format; a mutation check's survivors. */
export interface CheckMeasure {coverage?:{lines:number|null;minimum?:number;format?:string};mutation?:{survivors:number}}
export interface TriageTurnView {
  status:'Completed'|'Ended without completing';
  decision?:string;
  reason?:string;
  direction?:string;
  keptAcceptance?:string[];
}
export interface StepView {name:string; state:StepState; at?:string; end?:string; note?:string;
  /** What the page calls the step where its name would mislead: a delivery to a branch other than the main one merged nothing into main. */
  label?:string;
  /** Milliseconds between `at` and the end in which nobody worked, such as the wait for the owner's reply between planning turns. */
  idle?:number;
  /** Since when a step that has not ended stands still, such as a Developer whose provider's limit is used up. */
  heldAt?:string;
  stopReason?:string;
  ciEnded?:{service:string;at?:string;url:string;noMachineTook?:{pool?:string}};
  /** The build waits because no agent of its pool is online. */
  noMachine?:{pool:string;labels?:true;since:string};
  /** Why the repository host refuses the push that starts this build. */
  pushRefused?:string;
  /** What comes next while no build has started, or no machine has taken it. */
  next?:string;
  /** The ruling whose arrival stopped this step while the ticket kept running. */
  stoppedBy?:string;
  /** An earlier step cut short while the ticket went on, not how the run ended. */
  interrupted?:true;
  /** Anchor for links to this step, its verdict, and what a failure handed to the Developer. */
  id?:string; verdict?:Verdict; findings?:string[];
  checkRuns?:CheckRunView[];
  triage?:TriageTurnView;
  runUrl?:string;
  /** A Developer step that worked in the cloud. */
  hosted?:TimedEvent['hosted'];
  earlierCiRuns?:{note:string;url:string}[];
  ciPassed?:true;
  /** The recorded rule a rejection cites, by number and short title. */
  rule?:string;
  /** The ticket waited for the owner here (a Re-check, re-planning or a decision). */
  owner?:true;
  neutral?:true;
  contribution?:string}

/** A ticket's phase: waits-for-ticket is its own state, never Blocked with a reason text. */
export type OutcomePhase = 'delivered'|'running'|'repairing'|'in-progress'|'blocked'|'needs-owner'|'waits-for-ticket'|'not-started'|'external-wait'|'paused'|'stopped';
/** held: never started because a prerequisite stopped; nothing is wrong with the ticket itself. */
export type OutcomeState = 'running'|'waiting'|'queued'|'held'|'blocked'|'delivered'|'stopped';
/** One review of a ticket: the attempt that led to it and the verdict, as one row. */
export interface ReviewRound {review:number; pass:boolean; by:'Verifier'|'Checks'; at?:string; end?:string; summary:string;
  evidence?:string; rule?:string; findings?:string[]; verdict?:Verdict; work?:{name:string;at?:string;end?:string}; anchor?:string; contribution?:string;
  rejectionClasses?:string[]}
/**
 * What a goal or ticket waits for when the wait ends without the owner's answer: a CLI's usage limit, its sign-in, a service that cannot
 * be reached, a free place on this computer, other tickets, or the end of a joint merge. The words for it stand in `step`.
 */
export interface Wait {on:'limit'|'sign-in'|'connection'|'place'|'tickets'|'merge';cli?:CliBackend;service?:string;since?:string;resumeAt?:string}
export interface OutcomeView {
  knowledge?:KnowledgeScope;
  /** What a person has to put right before the hosted build goes on, and since when: a run that ended without a result, or a refused push. */
  ciEnded?:string;
  plannedSize?:import('../store.ts').TicketSize;
  /** How much the planned ticket asks for. */
  demand?:import('../work/ticket-demand.ts').TicketDemand;
  mutation?:'not configured';
  property?:'not configured';
  coverage?:'not configured';
  caseList?:ClosedCase[];
  followUps?:string[];
  superagentAnswer?:SuperagentAction;
  /** Its checks passed: from here it waits for its siblings, the final review and the merge. */
  checked?:true;
  ciFailed?:true;
  /** Facts the watcher acts on, so no event depends on how `step` words them (#1011). */
  superseded?:true;
  /** It was delivered without a change, because the target had everything already. */
  unchanged?:true;
  cancelled?:true;
  /** Who cancelled it (`owner`, or a superagent's name) and when, as far as recorded. */
  cancelledBy?:string; cancelledAt?:string;
  /** The tracker whose signed-out CLI keeps this delivered ticket open. */
  closeSignIn?:string;
  terminalPrompt?:true;
  /** A pause holds it, or is about to. */
  paused?:true;
  /** Crucible itself refused an operation that the work needed. */
  fault?:true;
  /** Who is still at work while a pause takes hold: an agent's role, the Runner or Crucible itself. Absent once the ticket is paused. */
  pausing?:string;
  key:string; title:string; ticket?:TicketLink; state:OutcomeState; step:string; since?:string; rounds:number;
  deliveredAt?:string;
  dispatchedAt?:string;
  inProgressElsewhere?:true;
  handLandingNotice?:string;
  stale?:true;
  replacement?:string;
  /** Recorded agent spend of this ticket and of each repair round; dollars are estimated from tokens (#619). */
  spend?:TicketSpend;
  codebaseMemoryUsage?:CodebaseMemoryUsage;
  codebaseMemoryUsageByRole?:Record<string,CodebaseMemoryUsage>;
  observedGuardDenials?:number;
  pipeline:StepView[]; repairs:Repair[]; findings?:string[]; reason?:string; next?:string;
  /** Ruling events recorded alongside the delivery pipeline. */
  rulingSteps?:StepView[];
  recurringRepairCount?:number;
  repairKinds?:RepairKinds;
  reviewRounds?:number;
  narrowed?:NarrowedTicket;
  /** What the ticket asks its owner while it waits in its goal. */
  asks?:OwnerQuestion;
  canRetry?:true;
  parentHold?:OutcomeFacts['parentHold'];
  resumingAfterHold?:true;
  wait?:Wait;
  need?:Need;
  /** The later run that delivered this ticket after all. */
  runAgain?:{id:string;at?:string};
  /** Live contributors besides the lead, each with its own worker line. */
  team?:{name:string;tail?:Tail}[];
  /** The latest active decision, shown on the Now tab with Override; never a need by itself. */
  decided?:Decided;
  /** Every decision of the ticket, newest last, active and revoked, also once the ticket finished. */
  decisions?:Decided[];
  /** The open question's id, which the owner's answer names. */
  hold?:string;
  tail?:Tail; commit?:{sha:string; url?:string}; temporal?:string; verdict?:string;
  /** The worker's recent activities, oldest first (up to ten). */
  activity?:Tail[];
  workerOutput?:WorkerOutput[];
  /** What was chosen for the owner without asking, hard to undo first. */
  choices?:Choice[];
  /** Tickets this one waits for, by label, and its place in the order (1 runs first). */
  after?:string[]; order?:number;
  /** Acceptance criteria with the last verdict's result: met, not met, or not yet judged. */
  checklist?:{text:string;met?:boolean;byFactory?:true;deferred?:true}[];
  /** The recorded architecture invariants with the last verdict's result. */
  invariants?:InvariantResult[];
  /** Scoped invariants the last review left out because the ticket changes no path in their scope. */
  invariantsOutOfScope?:OmittedInvariant[];
  checkTime?:CheckTime;
  approval?:Approval;
  /** The outcome in plain words, first thing on the ticket: what happened, why, and the last finding. */
  headline?:string;
  /** Every review in order, one row each. */
  reviews?:ReviewRound[];
  /** The same rule rejected in consecutive reviews up to the last one: the sign a ticket needs re-planning. */
  repeated?:{rule:string;times:number};
  /** Full text of the rules the reviews cite, shown once on demand. */
  rules?:Rule[];
  /** When the last review ended: the checklists show its state. */
  reviewedAt?:string;
  /** Held tickets: the stopped tickets they wait for, by label. */
  waitsFor?:string[];
  cancelledPrerequisites?:string[];
  /** A stopped ticket in short: the cause a goal line names. */
  cause?:string;
  /** Keys of the tickets of the same request this one waits for. */
  dependsOn?:string[];
  /** One word for a graph: what the ticket is doing, without parsing text. */
  phase?:OutcomePhase;
}
export interface TicketSpend {spend:SpendTotal; repairs:{round:number;spend:SpendTotal}[]}
/** Recorded spend by goal id: the goal's total and, by outcome key, each ticket's. */
export type GoalSpendMap = Record<string,{spend:SpendTotal;tickets:({ticket:string}&TicketSpend)[]}>;
export type GoalState = 'planning'|'question'|'running'|'waiting'|'blocked'|'delivered'|'finished'|'stopped'|'unknown';
export type GoalResult = 'delivered'|'completed'|'superseded'|'blocked'|'cancelled'|'terminated'|'failed'|'timed-out';
export interface GoalView {
  /** The branch the work is delivered to. */
  target?:string;
  /** The pull request its owner asked for, or the one that exists, and the sentence that says how it stands (#1270). */
  pullRequest?:PullRequestView&PullRequestWords;
  /** That other people commented on its tickets or its pull request, without their words. */
  remarks?:RemarkNews[];
  superagentAnswer?:SuperagentAction;
  /** Recorded agent spend of the whole goal, planning turns included (#619). */
  spend?:SpendTotal;
  /** Goals the settled plan depends on, while it has not started (public #58). */
  planDependsOn?:string[];
  /** The goal this settled plan is parked on until it lands (#974). */
  waitsForGoal?:string;
  id:string; project:string; projectName:string; title:string; asked?:string; tickets:TicketLink[]; state:GoalState;
  release?:string;
  step:string; since?:string; rounds:number; pipeline:StepView[]; outcomes:OutcomeView[];
  codebaseMemoryUsage?:CodebaseMemoryUsage;
  codebaseMemoryUsageByRole?:Record<string,CodebaseMemoryUsage>;
  reason?:string; next?:string; question?:string; startedAt?:string; endedAt?:string; temporal?:string;
  /** What its planning or its final review waits for; a ticket names its own. */
  wait?:Wait;
  /** The run's result, even if Needs you displays its open planning question. */
  result?:GoalResult;
  /** Who cancelled the request before any work began; a ticket names its own. */
  cancelledBy?:string;
  historyMissing?:boolean;
  /** What the request asks its owner, before its work or while it runs. */
  planningQuestion?:PlanningQuestion;
  dependentContinuation?:GoalFacts['dependentContinuation'];
  active:boolean; needsYou:boolean; tail?:Tail; stale?:boolean;
  workerRecoveryNeedsOwner?:true;
  turnUnissued?:true;
  /** What it waits for now is a pause. */
  paused?:true;
  /** Its only ticket stopped because Crucible itself refused an operation. */
  fault?:true;
  /** Why it ended blocked, where no ticket of its own stopped. */
  stopped?:'final-review'|'prerequisite-cancelled';
  /** The outcome key a Re-check action addresses. */
  recheck?:string;
  aggregateHold?:OpenQuestion;
  /** A later request that asks for the same, for a page about one that was called off or taken over. */
  replacedBy?:{id:string;title:string};
  /** An unanswered planning conversation that never became work. */
  draft?:boolean; hidden?:boolean;
  /** What the owner can do (in the superagent chat or their own terminal). */
  actions:Action[]; revision?:number;
  /** A request split into several tickets: how many and by which route. */
  split?:{count:number;route?:string};
  conversation?:{role:'user'|'assistant';text:string}[];
  /** What planning and every delivered ticket chose without asking. */
  choices?:Choice[];
  permission?:'yolo'|'sandboxed'|'mixed';
  workers?:LiveWorkerModel[];
  /** The request the Approve and Decline buttons answer. */
  approval?:Approval;
  /** The goal's outcome in plain words. */
  headline?:string;
  /** Which run of its ticket(s) this is (2 for the first rerun) and the goal it repeats. */
  run?:number; reruns?:string;
  /** The later run that delivered what this one left open. */
  runAgain?:{id:string;at?:string};
  /** The parent ticket a request resolves (its brief's ticket when the request is split into its own tickets). */
  parent?:TicketLink;
  /** A split request's final review while it runs or once it decided. */
  finalReview?:{state:'running'|'passed'|'rejected'|'waiting'|'unavailable'; at:string; end?:string; summary?:string; sendsBack?:string};
  /** What the goal waits for and the ways the owner can resolve it; set for every goal that needs the owner or waits. */
  need?:Need;
  /** All needs carried by the dashboard snapshot, including concurrent needs on a ticket. */
  needs?:Need[];
}
export type Action = 'reply'|'start'|'discard'|'dismiss'|'pause'|'resume'|'cancel'|'open'|'retry'|'approve'|'decline'|'recheck'|'amend'|'revoke'|'continue-dependants'|'dispatch-as-is';
export type NeedKind = 'question'|'re-check'|'approval'|'owner-decision'|'re-planning'|'blocked-after-repairs'|'blocked'|'crucible-fault'|'external-wait'|'cost-budget'|'dependent-continuation';
/**
 * One way out, with a short verb label; `why` is the one line under it. The dashboard only lists them (it is read-only, #976):
 * the owner takes one in the superagent chat, which runs the matching CLI command. `answer` is a reply to the Orchestrator;
 * `compose` ("Ask the Orchestrator", "Re-plan", …) is a new request with `text` written out. Order: the one primary,
 * alternatives, Ask the Orchestrator, then the `rare` ones (Dismiss, Discard, Run again unchanged).
 */
export type SuggestionAction = Exclude<Action,'pause'|'resume'|'cancel'>|'answer'|'compose'|'review';
export interface Suggestion {label:string; action:SuggestionAction; why?:string; primary?:true; rare?:true; text?:string; outcome?:string;
  /** An answer to an open question: the question's id and the answer's id. */
  hold?:string; answer?:string;
  /** What a superagent sends as a request of its own when the owner chooses this way. */
  request?:string}
/** A superagent chat that holds a need: its identity, backend and the chat's session name. */
export interface NeedChat {superagent:string; tool?:import('../superagent/superagent-queue.ts').SuperagentTool; session:string;
  /** The last message to it failed. It can still take the answer. */
  unreachable?:true;
  /** The owner paused its listener, or the whole of Crucible, so an answer waits until that is resumed. */
  paused?:true;
  /** This chat may only choose a listed answer here: its identity has no owner authority for this project. */
  offeredOnly?:string}
export interface Need {
  kind:NeedKind;
  /** What waits, where it is no question of a ticket, a goal or a plan: its ways to answer are `waitAnswers`. */
  wait?:WaitCause;
  superagentHandling?:string;
  /** The connected superagent chats whose registration covers this need, from the superagent records (#977): where the owner answers. */
  chats?:NeedChat[];
  id?:string|number;
  answered?:boolean;
  /** This need belongs to the owner, including a submitted answer awaiting acknowledgement. */
  attention?:boolean;
  /** Settled somewhere else, such as a sign-in at the computer: no chat takes an answer to it. */
  noAnswer?:true;
  /** A superagent parked this plan behind another goal or a time (#46): the owner can still answer it, but it does not ask them. */
  deferred?:true;
  question?:string;
  /** What happened, in one plain sentence. */
  summary:string;
  /** The summary only repeats the beginning of the question, so a page that shows the question leaves it out. */
  asksOnly?:true;
  /** The ticket it concerns, when one ticket of the goal does. */
  ticket?:string;
  /** Stable outcome identity for controls and links. */
  outcome?:string;
  /** A whole answer the owner can give, in words to say after the request's name. */
  say?:string;
  /** The command that carries that answer out, for a cost budget. */
  command?:string;
  /** At most two lines from the latest findings, for re-planning. */
  findings?:string[];
  ruleCard?:OwnerRuleCard&{blocked:string};
  recheckReason?:string;
  /** The planner's own refused answers in Crucible's raw words: folded, since they ask the owner nothing. */
  plannerErrors?:string;
  /** Primary first; empty when nothing on the dashboard can help (a provider limit or a lost connection resumes by itself). */
  suggestions:Suggestion[];
}
export interface Health {temporal:'up'|'down'|'unknown'; temporalAddress?:string; worker:'up'|'down'|'unknown'; source?:string; longPathWarning?:string; watcherWarning?:string;
  workerRecovery?:string; workerStart?:WorkerStart; lastWorkerExit?:string; workerLogWarning?:string}
export interface DashboardView {
  superagent?:SuperagentSnapshot;
  remoteWriterRequests?:(RemoteWriterRequest&{provider:string})[];
  at:string; state:string; build:string; temporalUi:string; banners:string[];
  temporalDown?:true;
  /** No worker runs although work waits for one: why, and how it comes back. */
  workerDown?:WorkerStart;
  /** `crucible pause` is in force, or still stopping things (`pausing`). `working`: a worker runs all the same, so work can go on. */
  factoryPause?:{since:string;by:string;pausing?:true;working?:true};
  bannerEvents?: (string|null)[];
  bannerKeys?: string[];
  stalls?:{goal:string;outcome?:string;id:string}[];
  guardInfo?:string;
  release?:Release|null;
  versionLabel?:string;
  releaseChannel?:ReleaseChannel;
  updateAvailable?:string;
  whatsNew?:WhatsNew&{releaseId:string};
  running:GoalView[]; needsYou:GoalView[]; drafts:GoalView[]; recent:GoalView[]; history:GoalView[];
  /** Requests that no list shows, so an old link to one still says what became of it (the newest 200). */
  gone?:{id:string;title:string;project:string;replacedBy?:{id:string;title:string}}[];
  projects:{id:string;name:string;warnings?:string[];
    /** The project folder is gone, and `warnings` holds that one line. */
    missing?:true;
    /** The scheduler's latest line for the project ("Parallelism auto: 3 tickets running · 2 queued (CPU 88%)"). */
    parallelism?:string;archived?:true}[];
}

/** Older unanswered conversations are kept as drafts. */
const QUESTION_WINDOW = 2*3600_000;
const BLOCKED_WINDOW = 7*86400_000;
const valid = (value?:string):value is string => typeof value==='string' && Number.isFinite(Date.parse(value));
const questionAge = (at:string|undefined,now:number) => valid(at) ? now-Date.parse(at) : 0;

const cancelledBecause=(why?:string)=>why?` The reason given: ${why.replace(/[.\s]+$/,'')}.`:'';

/** When the same facts can next produce different owner attention or draft visibility. */
export function goalViewExpiry(goal:GoalFacts,now:number):number {
  const turn=goal.turns.at(-1),end=turn?.end;
  const next=(at:string|undefined,window:number)=>{
    const expires=valid(at)?Date.parse(at)+window:Infinity;
    return expires>now?expires:Infinity;
  };
  // A sentence that says only the hour of a cancel gets its day at midnight.
  const midnight=new Date(now).setHours(24,0,0,0),today=(at?:string)=>!!at&&new Date(at).toDateString()===new Date(now).toDateString();
  if([goal.withdrawn?.at,...goal.outcomes.map(outcome=>outcome.cancellation?.at)].some(today))return midnight;
  if(!goal.admitted&&(goal.planningQuestion?.cause.kind==='planner-question'||goal.planningQuestion?.cause.kind==='plan-settled'))
    return next(end,QUESTION_WINDOW);
  return goal.status==='COMPLETED'?next(goal.closedAt,BLOCKED_WINDOW):Infinity;
}

/** Mark an earlier goal when another run shares its project and title or ticket. One that was called off takes nothing over, nor does one without work from a goal that runs. */
export function markSuperseded(goals:GoalFacts[]):void {
  type Later={from?:string;admitted:boolean;goal:{id:string;title:string}};
  const later=new Map<string,Later[]>();
  for(let index=goals.length-1;index>=0;index--){
    const goal=goals[index]!,runs=goal.admitted&&!goal.ended&&(!goal.status||goal.status==='RUNNING');
    const keys=[JSON.stringify([goal.project,'title',goal.title.toLowerCase()]),
      ...goal.tickets.map(ticket=>JSON.stringify([goal.project,'ticket',ticket.url]))];
    const over=keys.flatMap(key=>later.get(key)??[]).find(item=>item.from!==goal.id&&(item.admitted||!runs));
    goal.superseded=!!over;
    if(over)goal.supersededBy=over.goal;
    if(goal.withdrawn||goal.dismissed&&!goal.admitted)continue;
    for(const key of keys){
      const sources=later.get(key),entry={from:goal.continuationOf,admitted:goal.admitted,goal:{id:goal.id,title:goal.title}};
      if(!sources)later.set(key,[entry]);
      else if(!sources.some(item=>item.from===entry.from&&item.admitted===entry.admitted))sources.push(entry);
    }
  }
}
const latest = (...values:(string|undefined)[]) => values.filter(valid).sort().at(-1);
const earliest = (...values:(string|undefined)[]) => values.filter(valid).sort()[0];

const strings = (value:unknown) => Array.isArray(value) ? value.filter((item):item is string=>typeof item==='string'&&!!item.trim()).map(item=>item.trim()) : [];
const METHOD = /^(method applied|i (read|did not run|ran no|reviewed the)|no checks|checks? (were|are|remain) (not run|pending)|npm (test|run)|the runner owns|no red\/green|no development transcripts)/i;
const FOLLOW = /^(non-blocking|follow-up|followup)[^:]*:\s*/i;
/**
 * A verdict from the Verifier's JSON: its own summary, criteria and follow-ups, or the same read from older prose evidence.
 * `supplied` is the invariant list that review received; it names each reported invariant, broken ones first.
 */
export function verdictView(raw:Record<string,unknown>|undefined, rejected=false, supplied:readonly Invariant[]=[],input?:string):Verdict|undefined {
  if (!raw || typeof raw.pass!=='boolean') return;
  const {verdict,notes}=classifyCaseFindings(raw,input);
  raw=verdict;
  const given = new Map(supplied.map(item=>[item.index,item.rule])), scopes = new Map(supplied.map(item=>[item.index,item.scope])), files = new Map(supplied.map(item=>[item.index,item.files]));
  const assignment = suppliedAssignment(input), outOfScope = omittedInvariants(assignment), reported = inScopeReports(raw.invariants,assignment);
  const invariants:InvariantResult[] = (Array.isArray(reported) ? reported as Record<string,unknown>[] : [])
    .filter(item=>!!item && Number.isSafeInteger(item.index) && ['held','violated','changed'].includes(item.status as string))
    .map(item=>{
      const index = item.index as number, text = given.get(index), rule = text ? ruleOf(index,text) : undefined;
      return {index,status:item.status as InvariantResult['status'],name:ruleName(rule ?? {index}),
        ...(rule?{title:rule.title,rule:rule.text}:{}),...(scopes.get(index)?{scope:scopes.get(index)}:{}),...(files.get(index)?{files:files.get(index)}:{}),
        ...(typeof item.evidence==='string'&&item.evidence.trim()?{evidence:item.evidence.trim()}:{})};
    })
    .sort((a,b)=>Number(a.status==='held')-Number(b.status==='held') || a.index-b.index);
  // The Factory enforces invariants itself: a Verifier pass it rejected reads as the rejection it was.
  if (rejected && raw.pass) {
    const broken = invariants.filter(item=>item.status!=='held'), weakened = measureFindings(raw);
    // With the rule text known, the finding takes the Factory's own form, so it reads by number and title like any other.
    const view = verdictView({...raw,pass:false,summary:undefined,invariants:reported,
      findings:[...broken.map(item=>given.has(item.index)
        ? `Architecture invariant ${item.index} ("${given.get(item.index)}") is ${item.status}.${item.evidence?' Evidence: '+item.evidence:''}`
        : `Architecture invariant ${item.index} ${item.status}${item.evidence?': '+item.evidence:''}`),...verdictFindings(raw.findings)]},false,supplied)!;
    return {...view,...(outOfScope.length?{outOfScope}:{}),followUps:[...view.followUps,...notes.map(note=>'Note: '+note)],summary:broken.length
      ? `Rejected by Crucible: architecture invariant ${broken.map(item=>item.index).join(', ')} ${broken.every(item=>item.status==='changed')?'changed without a recorded decision change':'violated'}`
      : weakened.length ? 'Rejected by Crucible: the candidate weakens what it is judged by'
      : 'Rejected by Crucible: the verdict did not account for every architecture invariant'};
  }
  // A cited rule reads by number and short title; its full text is shown once, beside the reviews.
  const findings = [...raw.pass?[]:measureFindings(raw),...verdictFindings(raw.findings)].map(readableFinding), evidence = strings(raw.evidence);
  const classes=[...new Set(ledgerNotes(verdictLedger(raw.ledger,raw.findings),findings.length).flatMap(note=>note.class?[note.class]:[]))];
  // A review's own findings, as far as they are well formed: a malformed list never stops the dashboard.
  const listedFindings = (raw.mvpReview && typeof raw.mvpReview==='object' ? (raw.mvpReview as {findings?:unknown}).findings : undefined);
  const review = (Array.isArray(listedFindings) ? listedFindings : []).filter((item):item is {classification?:unknown;summary:string}=>
    !!item && typeof item==='object' && typeof (item as {summary?:unknown}).summary==='string');
  // At most five of the Verifier's own notes are shown, with a count of the rest; conformance notes are the stage review's.
  const kept = capFollowUps([...notes.map(note=>'Note: '+note),...reviewNotes(raw.followUps).map(({note})=>note),...evidence.filter(item=>FOLLOW.test(item)).map(item=>item.replace(FOLLOW,'')),
    ...review.filter(item=>item.classification==='FOLLOW-UP'&&item.summary).map(item=>item.summary!)]);
  const followUps = [...kept.followUps,...conformanceNotes(raw.conformance)];
  const details = evidence.filter(item=>METHOD.test(item));
  const listed = Array.isArray(raw.criteria) ? raw.criteria as unknown[] : [];
  const structured = listed.length>0 && listed.every(item=>!!item && typeof item==='object' && typeof (item as {met?:unknown}).met==='boolean');
  const criteria = structured ? listed.map(item=>{const {met,note} = item as {met:boolean;note?:string};return (met?'Met':'Not met')+(note?': '+note:'');}) : strings(raw.criteria);
  const points = raw.pass ? [...(criteria.length ? criteria : evidence.filter(item=>!METHOD.test(item)&&!FOLLOW.test(item))),...approvedMeasures(raw)] : findings;
  const own = typeof raw.summary==='string' && raw.summary.trim() ? readableText(raw.summary.trim()) : undefined;
  const summary = own ?? (raw.pass ? 'Passed: the change meets its acceptance.' : 'Rejected: '+(findings[0] ? shortTitle(findings[0],160) : 'no reason given'));
  return {pass:raw.pass===true,summary,points:raw.pass?points:[...findings,...(structured?criteria.filter(item=>item.startsWith('Not met')):[])],followUps,...(kept.dropped?{droppedFollowUps:kept.dropped}:{}),
    details:raw.pass?details:[...(structured?[]:criteria),...evidence],
    ...(raw.pass===false&&classes.length?{rejectionClasses:classes}:{}),
    ...(structured?{met:listed.map(item=>(item as {met:boolean}).met)}:{}),...(invariants.length?{invariants}:{}),...(outOfScope.length?{outOfScope}:{}),...(findings.length?{findings}:{})};
}

/** "Both sides had changed the same place in src/cart.mjs (commit f036579)". */
const joined = ({commit,files}:NonNullable<Repair['target']>,lead:string) => lead+(files.length?' in '+files.join(', '):'')+` (commit ${commit.slice(0,7)})`;

/** Every attempt in order: each earlier attempt ends at the step that failed, with what the Developer then received. */
function attemptTimeline(all:TimedEvent[][], repairs:Repair[], ciSteps:StepView[], finished:'delivered'|'blocked'|undefined, stopFindings?:string[], rules:Rule[]=[], target='The target branch'):StepView[] {
  const steps:StepView[] = [];
  let decided = 0, attempt = -1;
  (all as Round<TimedEvent>[]).forEach((round,index)=>{
    const last = index===all.length-1;
    const [developer,verifier,checks,merged] = deliverySteps(round,last?finished:undefined);
    const ci=last?ciSteps:[], resultless=developer.state==='failed'&&developer.note===noResult;
    const ciStart=round.find(event=>event.ci)?.at;
    if(round.some(event=>event.ci)&&checks.state==='current')Object.assign(checks,{state:'done',end:ciStart,note:'local checks passed'});
    if (round.continued) {
      // Only what ran after the hold: its checks (and a review, should one run), then the merge.
      for (const step of [verifier,checks,merged]) step.id = 'a'+index+'-'+step.name.toLowerCase();
      const ran = (step:StepView,stages:string[]) => round.some(event=>stages.includes(event.stage)||(stages.includes('check')&&!!event.check));
      steps.push(...[ran(verifier,['Verifying','Verified','Rejected'])?verifier:undefined,ran(checks,['check'])?checks:undefined,
        ...ci,last||merged.state!=='todo'?merged:undefined].filter((step):step is StepView=>!!step));
      pushHold(round,index);
      return;
    }
    if (!round.resumed) attempt++;
    if (attempt) developer.name = 'Repair '+attempt;
    if (round.resumed) {
      const before = steps.findLast(step=>step.name===developer.name);
      if (before && before.state!=='failed' && !steps.at(-1)?.owner) before.note = 'its process ended without a result, so Crucible started it again';
    }
    // A repair after the owner's decision says so: "after your decision", "2nd after your decision".
    const held = steps.at(-1)?.owner;
    if (held) {decided++;developer.note = (decided===1?'':ordinal(decided)+' ')+'after your decision';}
    const hosted=round.findLast(event=>event.hosted)?.hosted;
    if(hosted)developer.hosted=hosted;
    const fallback=round.find(event=>event.remoteWriterFallback)?.remoteWriterFallback;
    if(fallback)developer.note=[developer.note,'Local fallback. '+fallback].filter(Boolean).join(' · ');
    for (const step of [developer,verifier,checks,merged]) step.id = 'a'+index+'-'+step.name.split(' ')[0]!.toLowerCase();
    const failing = [checks,...ci,verifier].find(step=>step.state==='failed');
    const repair = (all[index+1] as Round|undefined)?.resumed ? undefined : repairs.find(item=>item.round===attempt+1);
    const handed = repair?.findings ?? (last ? stopFindings : undefined);
    const sentBack = developer.state==='failed' && /^sent back before review/.test(developer.note??'');
    if (repair?.target) developer.findings = [`${target} had changed while this ticket was being built. ${joined(repair.target,'Both sides had changed the same place')}. The Developer joins the two in the next round. If something of that commit is missing, ask for it.`];
    if (!failing && handed?.length && (sentBack || !last && repair?.cause==='Submission')) {
      // The Factory sent this attempt back before any review or check ran: the Developer step ends it, with the reason.
      const next = all[index+1]?.find(event=>valid(event.at))?.at;
      Object.assign(developer,{state:'failed',neutral:undefined,end:developer.end??next,findings:handed.map(readableFinding),
        note:'sent back before review: '+clip(readableFinding(handed[0]!),90)});
    }
    if (failing && handed?.length) {
      // A rule is named by number and short title; what differs per round, the evidence, labels the step.
      const lead = handed.find(item=>!/^Stopped after/.test(item))??handed[0]!;
      const read = readFinding(lead);
      if (read.rule) {
        failing.rule = ruleName(read.rule);
        if (!rules.some(rule=>rule.index===read.rule!.index)) rules.push(read.rule);
      }
      failing.findings = handed.map(readableFinding);
      const own = failing.verdict && !/^Rejected:/.test(failing.verdict.summary) ? failing.verdict.summary : undefined;
      // A Verifier without a verdict rejected nothing; its own note says so.
      if (failing.note!==noVerdict) failing.note = (failing===verifier ? 'rejected: ' : failing.note+': ')+clip(own ?? (read.rule&&read.evidence || readableFinding(lead)),90);
    }
    if (last) steps.push(developer,verifier,checks,...ci,merged);
    else steps.push(developer,...[verifier,checks,...ci].filter(step=>step.state!=='todo'));
    // The case went to the owner instead of a verdict. Nothing broke, so no red cross (a Verifier that ended by itself keeps it).
    const asked = round.findLast(event=>event.stage==='NeedsOwner')?.detail;
    if (asked && verifier.state==='failed' && verifier.note===noVerdict && !verifier.verdict && !/Verifier|\b(?:ended|stopped|interrupted|vanished)\b/i.test(asked))
      Object.assign(verifier,{state:'stopped',note:undefined,findings:undefined,stopReason:'Not judged: a question for you came first.'});
    // It stopped with a question of its own, which is no failure of the work either.
    if (asked && resultless && !/\b(?:interrupted|ended|vanished)\b/i.test(asked))
      Object.assign(developer,{state:'stopped',note:undefined,stopReason:'It stopped with a question for you.'});
    pushHold(round,index);
  });
  /** The ticket waited for the owner: its own step, in sequence, from the hold to the first event the workflow resumed with. */
  function pushHold(round:TimedEvent[],index:number) {
    const hold = round.find(event=>event.stage==='NeedsOwner');
    if (!hold) return;
    const next = all[index+1]?.[0];
    const kind = /re-?plan/i.test(hold.detail??'') ? 're-planning' : /re-?check/i.test(hold.detail??'') ? 'Re-check' : 'a decision';
    steps.push({name:next?'Waited for you':'Waiting for you',state:next?'done':'waiting',owner:true,id:'a'+index+'-owner',at:hold.at,...(next?.at?{end:next.at}:{}),
      note:(next?'decided: ':'waits for ')+kind});
  }
  return [...steps.filter(step=>step.state!=='todo'),...steps.filter(step=>step.state==='todo')];
}
/**
 * Why an earlier step that never finished ended while the ticket went on: the ticket went to the owner, a ruling arrived
 * before the next attempt started, or that next attempt itself.
 */
function interruption(step:StepView, pipeline:StepView[], decided:Decided[]=[]):Pick<StepView,'stopReason'|'end'|'stoppedBy'>|undefined {
  // A contribution ends with its own result, never because the ticket moved on.
  if (step.contribution) return;
  const index = pipeline.indexOf(step);
  const next = pipeline.slice(index+1).find(other=>other.state!=='todo'&&(other.name==='Developer'||/^Repair \d+$/.test(other.name)));
  const hold = pipeline.slice(index+1,next?pipeline.indexOf(next):undefined).find(other=>other.owner&&other.at&&step.at&&other.at>=step.at);
  if (hold) return {stopReason:hold.state==='waiting'?'Stopped: the ticket waits for your decision':'Stopped: the ticket waited for your decision',...(hold.at?{end:hold.at}:{})};
  const ruling = step.at ? decided.find(item=>item.at>=step.at!&&(!next?.at||item.at<=next.at)) : undefined;
  if (ruling) {
    const who = ruling.superagent ? ruling.superagent+"'s" : ruling.by==='owner' ? 'your' : "the Orchestrator's";
    return {stopReason:'Stopped: '+who+' ruling arrived',end:ruling.at,stoppedBy:ruling.id};
  }
  if (next) return {stopReason:'Superseded by '+(next.name==='Developer'||next.name===step.name?'a new attempt':next.name.toLowerCase()),...(next.at?{end:next.at}:{})};
  return;
}
const ordinal = (value:number) => value+(['th','st','nd','rd'][value%100>10&&value%100<14?0:value%10]??'th');

export function currentEvidence(events:TimedEvent[]):TimedEvent[] {
  let start=0, candidate:string|undefined, base:string|undefined;
  for (const [index,event] of events.entries()) {
    if (event.stage==='Working'||event.stage==='Submitted'||
        (event.stage!=='Delivered'&&(event.candidate&&candidate&&event.candidate!==candidate||event.base&&base&&event.base!==base))) {
      start=index;
      candidate=base=undefined;
    }
    candidate=event.candidate??candidate;
    base=event.base??base;
  }
  return events.slice(start);
}

/** Azure Pipelines runs report their state in GitHub's words too, so only the address tells the services apart. */
const queuedLabel=(url?:string)=>'Queued on '+(url?.startsWith('https://dev.azure.com/')?'Azure Pipelines':'GitHub');

const noBuildMachine="No build machine has taken it yet. It starts by itself when one is free. If none is before the check's time limit, you are asked.";

/** Minutes without a build machine before the owner hears of it: a computer that restarts is back sooner. */
const machineGraceMs=5*60_000;
/** Azure DevOps groups machines in pools; a GitHub job names the labels that its runner must have. */
const ofMachines=({pool,labels}:{pool:string;labels?:true})=>labels?`with the ${pool.includes(', ')?'labels':'label'} ${pool}`:`of the pool ${pool}`;
const noMachineOnline=(machines:{pool:string;labels?:true})=>`No build machine ${ofMachines(machines)} is online, so nothing takes this build.`;

function ciLabel(status:string,conclusion?:string,url?:string):string {
  if (status==='queued'||status==='waiting') return queuedLabel(url);
  if (status==='in_progress') return 'CI running';
  if (status!=='completed') return 'CI starting';
  if (!conclusion) return status;
  if (conclusion==='success') return 'passed';
  if (conclusion==='failure'||conclusion==='timed_out') return 'failed';
  return conclusion;
}

/** Crucible stopped waiting while the run went on, so the service's last word is still "running" (#1242). */
const slowCi=(event:TimedEvent)=>event.stage!=='Waiting for CI'&&event.ci?.conclusion==='timed_out'&&
  (event.github?event.github.status!=='completed':event.stage==='CI unavailable');
const slowCiLabel='took longer than allowed';

/**
 * The service ended the run without a result, for example because somebody cancelled it. Crucible waits for a new attempt of that run,
 * which a person starts. A poll that got no answer changes nothing about it. `at` is when it ended, so each time asks anew.
 */
function endedCi(run:TimedEvent[]):StepView['ciEnded'] {
  const last=run.at(-1),url=run.findLast(event=>event.ci?.url)?.ci?.url,known=run.filter(event=>event.ci?.state);
  const ended=known[known.findLastIndex(event=>event.ci!.state!=='ended')+1];
  return url&&ended&&last?.stage==='Waiting for CI'?{service:url.startsWith('https://dev.azure.com/')?'Azure Pipelines':'GitHub Actions',at:ended.at,url,
    ...(last.github?.noMachineTook?{noMachineTook:last.github.noMachineTook}:{})}:undefined;
}

/** Before a build exists: whether the push arrived, was refused or can't reach the service (`pushProblem` writes these words). */
function beforeBuild(run:TimedEvent[]):Pick<StepView,'note'|'at'|'pushRefused'|'next'>|undefined {
  const last=run.at(-1)!,detail=last.detail??'';
  const refused=/^(GitHub|Azure DevOps) refuses the push: /.exec(detail);
  if(refused)return {note:refused[1]+' refuses the push',at:last.at,pushRefused:detail,
    next:"Crucible tries again by itself, so there is nothing to answer here once that is put right. At the check's time limit you are asked for a Re-check."};
  const failedPush=/^(?:Can't push to (GitHub|Azure DevOps),|Could not push\b|CI publication could not be confirmed)/;
  if(failedPush.test(detail)){
    const first=run.slice(run.findLastIndex(event=>!failedPush.test(event.detail??''))+1)[0]!;
    const service=run.map(event=>failedPush.exec(event.detail??'')?.[1]).findLast(Boolean), since=clock(first.at);
    return {note:"Can't push"+(service?' to '+service:'')+(since?' since '+since:'')+', trying again',at:first.at,
      next:(detail.startsWith("Can't push")?'':detail+' ')+"It goes on by itself when the push works. At the check's time limit you are asked."};
  }
  const pushed=run.find(event=>event.ci?.state==='pushed');
  if(pushed){
    const at=clock(pushed.at);
    return {note:(at?'Pushed at '+at:'Pushed')+', no build has started yet',at:pushed.at,
      next:last.ci?.state==='pushed'?"A build normally starts within a minute. If none comes, look at the build's trigger: it has to cover the branches that Crucible pushes. At the check's time limit you are asked.":detail};
  }
  // What the service answered instead of a build, and not only that Crucible waits for one.
  return !detail||last.ci?.state==='starting'?undefined:{note:'CI starting',at:run[0]!.at,next:detail};
}

function ciRunLink(event:TimedEvent) {
  return {url:event.ci!.url!,note:slowCi(event)?slowCiLabel:event.github?ciLabel(event.github.status,event.github.conclusion,event.ci!.url):
    event.ci!.conclusion?ciLabel('completed',event.ci!.conclusion):event.stage};
}

function remoteCiSteps(names:string[],events:TimedEvent[],running:boolean):StepView[] {
  const observations=new Map<string,TimedEvent[]>();
  const ordered=[...events].sort((a,b)=>(a.at??'').localeCompare(b.at??'')||
    Number(a.stage!=='Waiting for CI')-Number(b.stage!=='Waiting for CI'));
  for (const event of ordered) {
    if (!event.ci) continue;
    const run=observations.get(event.directory);
    if(run)run.push(event);
    else observations.set(event.directory,[event]);
  }
  const runs=new Map<number,TimedEvent[]>();
  const earlier=new Map<number,NonNullable<StepView['earlierCiRuns']>>();
  let position=-1;
  for(const run of observations.values()){
    const name=run[0]!.ci!.name;
    // Checks run in policy order. A reused run keeps its slot, and a retry replaces the failed run in that slot.
    const next=names.findIndex((check,index)=>check===name&&index>=position&&runs.get(index)?.at(-1)?.stage!=='CI passed');
    const slot=next<0?names.lastIndexOf(name):next;
    if(slot<0)continue;
    position=slot;
    const previous=runs.get(slot)?.findLast(event=>event.ci?.url);
    if(previous)earlier.set(slot,[...(earlier.get(slot)??[]),ciRunLink(previous)]);
    runs.set(slot,run);
  }
  return names.map((name,index)=>{
    const step:StepView={name:`CI · ${name}`,id:`ci-${index}`,state:'todo',note:'Not started'};
    if(earlier.has(index))step.earlierCiRuns=earlier.get(index);
    const run=runs.get(index);
    if (!run) return step;
    const first=run[0]!,last=run.at(-1)!;
    const url=run.findLast(event=>event.ci?.url)?.ci?.url;
    const pending=last.stage==='Waiting for CI';
    const github=last.github;
    const stopped=running?endedCi(run):undefined;
    if(stopped)return {...step,state:'current',neutral:true,at:stopped.at,note:`CI stopped on ${stopped.service}`,runUrl:url,ciEnded:stopped};
    const ciPassed=last.stage==='CI passed'?{ciPassed:true as const}:{};
    if(github){
      const note=slowCi(last)?slowCiLabel:ciLabel(github.status,github.conclusion,last.ci?.url);
      const completed=github.status==='completed';
      const state=completed&&note==='failed'?'failed':pending&&!completed&&running?'current':'done';
      const started=github.startedAt&&Number.isFinite(Date.parse(github.startedAt))?github.startedAt:undefined;
      return {...step,...ciPassed,state,note,runUrl:url,at:started??last.at,end:completed||!pending?last.at:undefined,
        ...(state==='current'&&github.status==='queued'&&github.noMachine?{noMachine:github.noMachine}:{}),
        ...(state==='current'&&note==='CI running'||completed&&note==='passed'||state==='failed'?{}:{neutral:true})};
    }
    const queued=pending&&!!last.ci?.url&&last.ci.state==='queued';
    const lockWait=pending&&last.ci?.state==='locked'?last.detail:undefined;
    const active=run.find(event=>event.ci?.url&&event.ci.state==='running');
    const unavailable=last.stage==='CI unavailable'||pending&&(!running||last.ci?.state==='unavailable');
    const waits=pending&&running&&!url&&!lockWait?beforeBuild(run):undefined;
    if(waits)return {...step,state:'current',neutral:true,...waits};
    const conclusion=last.ci?.conclusion;
    return {...step,...ciPassed,state:pending&&!unavailable?'current':last.stage==='CI failed'?'failed':'done',at:queued?last.at:active?.at??first.at,end:pending?undefined:last.at,...(pending&&!unavailable&&!active?{neutral:true as const}:{}),
      note:pending?(unavailable?'Result unavailable':lockWait??(queued?queuedLabel(last.ci?.url):active?'CI running':'CI starting')):
        [slowCi(last)?slowCiLabel:conclusion&&ciLabel('completed',conclusion),last.detail].filter(Boolean).join(' · ')||last.stage,
      runUrl:url,...(unavailable?{neutral:true}:{})};
  });
}

const checkResult:Partial<Record<string,CheckRunView['result']>> = {
  CheckPassed:'passed',CheckFailed:'failed',CheckSuperseded:'superseded',Waiting:'waiting',
};

/** The run of a check on the version before this change, which says nothing about this change's own result. */
const onOldVersion=(event:TimedEvent)=>/-old-[\da-f-]+$/.test(event.directory);

/** Once a pause is in force no check runs: the one it interrupted starts again after the resume. */
function haltChecks(step:StepView):void {
  if (step.state!=='waiting') return;
  for (const run of step.checkRuns??[]) if (run.result==='running'||run.result==='queued') run.result='waiting';
  if (step.checkRuns) step.note=step.note?.replace(/ (?:running|queued)$/,' waits');
}

/** A start and its eventual result describe one invocation, including a re-run of the same check in another directory. */
function checkExecutions(events:TimedEvent[]):CheckRunView[] {
  const executions = new Map<string,{startedAt?:string; last:TimedEvent; result:CheckRunView['result']}>();
  for (const event of events) {
    const check = event.check!;
    const checking = event.stage==='Checking';
    const result = checking ? (check.startedAt?'running':'queued') : checkResult[event.stage];
    if (!result) continue;
    const key = `${check.phase}:${check.position}:${event.directory}`;
    const startedAt = check.startedAt ?? (checking?event.at:executions.get(key)?.startedAt);
    executions.set(key,{startedAt,last:event,result});
  }
  const seen=new Set<string>();
  return [...executions.values()].map(({startedAt,last,result})=>{
    const check = last.check!;
    const name = check.name || (check.tier ? check.tier[0]!.toUpperCase()+check.tier.slice(1)+' check' : `Check ${check.position}`);
    const runMs = check.runMs ?? Date.parse(last.at??'')-Date.parse(startedAt??'');
    const place=check.phase+':'+name,again=seen.has(place);
    seen.add(place);
    const repeat=onOldVersion(last)?'on the old version':/-fresh-[\da-f-]+$/.test(last.directory)?'in a fresh checkout':again?'run again':undefined;
    return {name,...(check.property?{property:true as const}:{}),phase:check.phase,result,...(repeat?{repeat}:{}),...(check.checkWorkspace?{workspace:check.checkWorkspace}:{}),
      ...(['passed','failed','superseded'].includes(result)&&Number.isFinite(runMs)&&runMs>=0?{runMs}:{}),
      ...(check.measured&&['passed','failed'].includes(result)?{measured:check.measured}:{}),...(check.command?{command:check.command}:{})};
  });
}

function verifierStep(events:TimedEvent[]):StepView {
  const starts = events.filter(event=>event.stage==='Verifying');
  // The extra first-pass review can retry in a new directory without adding another reviewer.
  const verifiers = [...new Map(starts.map(event=>[event.directory.replace(/(-pass-\d+)-retry$/,'$1'),event])).values()];
  const at = starts.map(event=>event.at).filter(valid).sort()[0];
  const verdicts = new Map(events.filter(event=>['Verified','Rejected','Unavailable'].includes(event.stage)).map(event=>[event.directory,event]));
  const reported = [...verdicts.values()];
  const own = reported.filter(event=>!/^developer/.test(leaf(event.directory)));
  const results = own.length ? own : verifiers.length ? [] : reported;
  const verdict = results.findLast(event=>event.stage==='Rejected') ?? results.at(-1);
  if (verifiers.some(event=>!event.end&&!verdicts.has(event.directory)) || verifiers.length&&!verdict) {
    const passed = verifiers.filter(event=>{
      const result = verdicts.get(event.directory);
      return result ? result.stage==='Verified' : event.reviewPassed;
    }).length;
    return {name:'Verifier',state:'current',at,...(verifiers.length>1?{note:`${passed} of ${verifiers.length} passed`}:{})};
  }
  if (!verdict) return {name:'Verifier',state:'todo'};
  const end = latest(...results.map(event=>event.at),...verifiers.map(event=>event.end));
  return {name:'Verifier',state:verdict.stage==='Verified'?'done':'failed',at:at??verdict.at,end,
    note:verdict.stage==='Rejected'?'rejected':verdict.stage==='Unavailable'?noVerdict:'passed',
    ...(verdict.verdict?{verdict:verdict.verdict}:{})};
}

const noResult='ended without a result';
const sameBefore='The version before this change fails in the same way: ';
/** One line for a failure that the version before has too. The test that fails, as the usual runners print it, else the check. */
function failsBefore(output:string,check:string):string {
  const text=output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
  const names=[...new Set([...text.matchAll(/^[ \t]*(?:[✖✗×●] |not ok \d+ (?:- )?|FAILED |--- FAIL: )(.+)$/gm)]
    .map(match=>match[1]!.replace(/\s+[([][\d.]+ ?m?s[)\]]\s*$/,'').replace(/(::\S+) - .*$/,'$1').trim()).filter(name=>name&&!/^failing tests:?$/.test(name)))];
  const files=[...new Set([...text.matchAll(/(?<![\w@./\\-])(?:[\w@.-]+[\\/])*[\w@.-]+\.(?:test|spec)\.\w+\b/g)].map(match=>match[0]))];
  const tests=names.filter(name=>!files.includes(name)).map(name=>files.length&&!name.includes('::')?`'${clip(name,120)}'`:clip(name,120));
  const named=[...(files.length===1?files:[]),...tests.slice(0,2)].join(', ')+(tests.length>2?` and ${tests.length-2} more`:'');
  return `${sameBefore}${named||files.slice(0,2).join(', ')||`the check ${check}`}.`;
}
/** The four delivery steps of one outcome's current round. */
function deliverySteps(round:TimedEvent[], finished:'delivered'|'blocked'|undefined):[StepView,StepView,StepView,StepView] {
  const find = (...stages:string[]) => round.filter(event=>stages.includes(event.stage));
  const developer:StepView = {name:'Developer',state:'todo'};
  const checks:StepView = {name:'Checks',state:'todo'};
  const merged:StepView = {name:'Merged',state:'todo'};
  const working = find('Working')[0], submitted = find('Submitted').at(-1);
  if (working) Object.assign(developer,{state:working.end?'done':'current',at:working.at,end:working.end,neutral:working.end?true:undefined});
  if (working?.waited) developer.idle = working.waited;
  if (submitted) Object.assign(developer,{state:'done',neutral:undefined,at:developer.at??submitted.at,end:working?.end??submitted.end??submitted.at});
  // The run ended but left no submission the dashboard can read.
  const ended = find('Ended').at(-1);
  if (ended && !submitted) Object.assign(developer,{state:'failed',end:ended.at,note:noResult});
  // The attempt ended in a merge conflict with the moved target: no review ran, and the next repair resolves it. Its Developer had finished
  // the work, although a running ticket records no submission for it.
  const conflict = find(MERGE_CONFLICT_STAGE).at(-1);
  if (conflict && (developer.state==='done'||developer.state==='current')) Object.assign(developer,{state:'done',neutral:undefined,
    end:developer.end??conflict.at,note:'merge conflict with the target'});
  // A new submission within the same round can trigger a fresh review and checks against a new base.
  const submittedEvents = round.slice(submitted ? round.lastIndexOf(submitted)+1 : 0);
  // Sent back before any review. Workflows before #869 recorded a refused capture as a rejection in the Developer's own
  // directory with no submission; after a submission that rejection can be the Runner's (a rebuttal rejected again).
  const sentBack = submittedEvents.findLast(event=>event.stage===SENT_BACK_STAGE) ??
    (submitted ? undefined : round.findLast(event=>event.stage==='Rejected'&&/^developer/.test(leaf(event.directory))));
  if (sentBack) {
    Object.assign(developer,{state:'failed',neutral:undefined,end:developer.end??sentBack.at,
      note:'sent back before review'+(sentBack.detail?': '+clip(readableFinding(sentBack.detail),90):''),
      ...(sentBack.detail?{findings:[readableFinding(sentBack.detail)]}:{})});
    return [developer,{name:'Verifier',state:'todo'},checks,merged];
  }
  const verifier = verifierStep(submittedEvents);
  const integrating = submittedEvents.find(event=>event.stage==='Integrating'), delivered = find('Delivered')[0];
  const checkEvents = round.filter(event=>event.check);
  if (checkEvents.length) {
    // A retry replaces the same required check's current state even when it runs in another directory.
    const ended = new Set(submittedEvents.filter(event=>event.stage!=='Checking'&&checkResult[event.stage]).map(event=>event.directory));
    // Once the run on the old version has ended, the step says again what this change's own checks said.
    const currentChecks = submittedEvents.filter(event=>event.check&&(event.stage==='Checking'||checkResult[event.stage])&&
      !(onOldVersion(event)&&ended.has(event.directory)));
    const states = [...new Map(currentChecks.map(event=>[`${event.check!.phase}:${event.check!.position}`,event])).values()];
    const active = states.findLast(event=>event.stage==='Checking'||event.stage==='Waiting');
    const failed = !active && states.findLast(event=>event.stage==='CheckFailed');
    const last = active || failed || currentChecks.at(-1);
    const checkRuns = checkExecutions(checkEvents);
    checks.checkRuns = checkRuns;
    if (last) {
      const check = last.check!;
      const lastPositionPassed = states.every(event=>event.stage==='CheckPassed') &&
        states.some(event=>event.check!.phase===check.phase&&event.check!.position===event.check!.total);
      const reused = integrating && !currentChecks.some(event=>event.check!.phase==='integration'&&event.stage!=='CheckPassed');
      // Delivery and integration can reuse candidate receipts without emitting a new CheckPassed event.
      const allPassed = last.stage==='CheckPassed' && (finished==='delivered'||!!delivered||
        lastPositionPassed&&(!check.tier||check.phase==='integration'||reused)||
        // The review ended this attempt: the checks that ran have passed, and no more of them come.
        verifier.state==='failed'&&states.every(event=>event.stage==='CheckPassed'));
      Object.assign(checks,{state:failed?'failed':allPassed?'done':'current',at:earliest(...currentChecks.map(event=>event.check!.startedAt))??currentChecks[0]!.at,
        end:failed||allPassed?last.at:undefined,...(last.stage==='CheckPassed'&&!allPassed?{heldAt:last.at}:{}),
        note:failed?checkLabel(check)+' failed':allPassed?plural(checkRuns.filter(run=>run.result==='passed').length,'check')+' passed':
          last.stage==='Checking'?checkLabel(check)+(check.startedAt?' running':' queued'):last.stage==='Waiting'?'waiting on a prerequisite':
          checkLabel(check)+(last.stage==='CheckSuperseded'?' superseded':' passed')});
    }
  }
  if (integrating) Object.assign(merged,{state:'current',at:integrating.at});
  if (delivered) {
    Object.assign(merged,{state:'done',at:merged.at??delivered.at,end:delivered.at});
    for (const step of [developer,verifier,checks]) {
      if (step.state==='current'||step.state==='todo') Object.assign(step,{state:'done',neutral:true});
    }
    if (!checkEvents.length) checks.note='no check runs recorded';
  }
  if (finished==='blocked') {
    if (verifier.state==='current') verifier.note=noVerdict;
    for (const step of [developer,verifier,checks,merged]) if (step.state==='current') step.state='failed';
  }
  return [developer,verifier,checks,merged];
}

const SHARED_CHECK_STEP = 'Shared check resource';

/** The ticket runs the final review, or that review passed and nothing happened since: the merge comes next. */
const reachedFinalReview = (facts:OutcomeFacts, {aggregateReview:review}:Partial<Pick<GoalFacts,'aggregateReview'>>) =>
  facts.status?.step===FINAL_REVIEW_STEP || !!review?.pass && facts.events.every(event=>!event.at||Date.parse(event.at)<=Date.parse(review.at));

/**
 * After its checks, a ticket of a split request waits for the other tickets, then for the final review of the whole goal, then
 * merges: each a step of its own between Checks and Merged, and the ticket's current step in plain words.
 */
function afterChecks(facts:OutcomeFacts, goal:Partial<Pick<GoalFacts,'outcomes'|'aggregateReview'|'target'>>, pipeline:StepView[]):{step?:string;since?:string;tail?:Tail;wait?:TimedEvent}|undefined {
  const siblings = (goal.outcomes ?? []).filter(item=>item.key!==facts.key);
  if (!siblings.length) return;
  // An answered hold or a wait for a shared check can stand between the checks and the merge.
  const mergedAt = pipeline.findLastIndex(step=>step.name==='Merged'),
    checks = pipeline.slice(0,Math.max(0,mergedAt)).findLast(step=>!step.owner&&step.name!==SHARED_CHECK_STEP);
  // Every check passed before the final review. When all of them ran before the ticket's own review, no later event says so (#1137).
  const reviewing = facts.status?.step===FINAL_REVIEW_STEP;
  if (reachedFinalReview(facts,goal) && checks?.name==='Checks' && checks.state!=='done') checks.state = 'done';
  if (mergedAt<0 || !checks || checks.state!=='done' ||
    !(checks.name==='Checks'||checks.name.startsWith('CI · ')&&!checks.neutral)) return;
  const passedAll = (events:TimedEvent[]) => events.some(event=>event.stage==='CheckPassed'&&!!event.check&&event.check.position===event.check.total&&(!event.check.tier||event.check.phase==='integration'));
  const settled = (item:OutcomeFacts) => !!item.receipt || item.events.some(event=>['Integrating','Delivered','Completed','Contributed'].includes(event.stage)) ||
    (item.events.findLast(event=>event.ci)?.stage??(passedAll(item.events)?'CI passed':undefined))==='CI passed';
  const named = (item?:OutcomeFacts) => item ? item.ticket?.label ?? item.title : 'a ticket';
  const pending = siblings.filter(item=>!settled(item));
  // A project without checks has no time to compare.
  const review = goal.aggregateReview && !(Date.parse(goal.aggregateReview.at)<Date.parse(checks.end??checks.at??'')-60_000) ? goal.aggregateReview : undefined;
  const held = facts.events.findLast(event=>event.stage==='NeedsOwner');
  // After the owner's answer, a reviewer from before it is not the one that runs.
  const live = review && !review.end && !(reviewing && held && Date.parse(review.at)<Date.parse(held.at??'')) ? review : undefined;
  const waiting = pending.length>0 && !review && !reviewing;
  const wait:StepView = {name:'Waiting for sibling tickets',id:'after-siblings',state:waiting?'waiting':'done',at:checks.end,...(review?{end:review.at}:{}),
    note:waiting?'waits for '+pending.map(named).join(', '):'all tickets checked'};
  const sentBack = review?.sendsBack ? named(goal.outcomes!.find(item=>item.key===review.sendsBack)) : undefined;
  const final:StepView = live||reviewing ? {name:FINAL_REVIEW_STEP,id:'after-review',state:'current',at:live?.at,note:'the Verifier reviews all tickets together'}
    : !review ? {name:FINAL_REVIEW_STEP,id:'after-review',state:'todo',note:'after every ticket is checked'}
    : {name:FINAL_REVIEW_STEP,id:'after-review',state:review.pass===true?'done':review.pass===false?'failed':'waiting',at:review.at,end:review.end,
      note:review.pass ? 'passed'+(review.summary?': '+review.summary:'') : review.pass===false ? 'rejected'+(review.summary?': '+review.summary:'')+(sentBack?' · sends '+sentBack+' back':'') : noVerdict};
  pipeline.splice(mergedAt,0,wait,final);
  const merged = pipeline.at(-1)!;
  if (merged.name==='Merged' && merged.state==='current') {
    const moved = /moved|reconcil/i.test(facts.events.findLast(event=>event.stage==='Integrating')?.detail??'');
    Object.assign(merged,{name:'Merging into '+(goal.target??'the target branch'),note:moved?'target moved: reconciling':'publishing the candidate'});
    return {};
  }
  if (waiting) return {step:'Waiting for '+pending.map(named).join(', ')+' to be checked',since:checks.end};
  if (live?.wait) return {step:finalReviewWait(live.wait),since:live.wait.at,tail:live.tail,wait:live.wait};
  if (live||reviewing) return {step:FINAL_REVIEW_STEP,since:live?.at,tail:live?.tail};
  if (review?.pass) return {step:'Final review passed; merging next',since:review.end};
  if (review?.pass===false) return {step:'Final review rejected the goal'+(sentBack?'; '+sentBack+' goes back for repair':''),since:review.end};
  return {step:'Waiting for the final review',since:checks.end};
}

const clock = (value?:string) => valid(value)
  ? new Date(value).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'}) : undefined;
const settledPlan='The plan is settled and waits for your go.';
/** The same with its day, unless that is today: "at 08:09", "on 20 Dec at 08:09". */
const moment = (value:string|undefined,now:number) => !valid(value) ? ''
  : (new Date(value).toDateString()===new Date(now).toDateString()?'':' on '+new Date(value).toLocaleDateString('en-GB',{day:'numeric',month:'short'}))+' at '+clock(value);
/** What a paused goal says: who paused it, since when, that nothing is wrong or lost, and how to go on. */
function pausedNext(pause:GoalFacts['pause'],ticket?:string):string {
  const what=pause?.crucible?'Crucible':'this',time=clock(pause?.since);
  // A damaged record has the start of time.
  const since=time&&Date.parse(pause!.since!)>0?' at '+time:'';
  const who=!pause||pause.by==='unknown'?(pause?.crucible?'Crucible':'This')+' was paused':
    pause.by==='owner'?'You paused '+what:`The superagent ${pause.by} paused ${what}`;
  return `${who}${since}. This is no fault, and nothing is lost. To go on, `+
    (pause?.crucible?'run crucible resume.':`tell your superagent: resume ${ticket??'this goal'}.`);
}
/** A workflow writes a time for every time zone; the owner reads it on this computer's clock. */
const readableTimes = (text:string) => text.replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g,
  at=>new Date(at).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}));
const providerWaitStep = (wait:Pick<TimedEvent,'offline'|'resumeAt'|'signedOut'|'service'|'cli'>) => {
  if (wait.service) return `waiting for ${wait.service}`;
  if (wait.signedOut) return `waiting for the ${cliSignIn[wait.signedOut].name} sign-in`;
  const resumes = clock(wait.resumeAt), name = wait.cli&&cliSignIn[wait.cli].name;
  return wait.offline?`waiting for ${name??'the provider connection'}`+(resumes?`, next try ${resumes}`:''):`waiting for ${name?`the ${name}`:'provider'} limit`+(resumes?`, resumes ~${resumes}`:'');
};
const finalReviewWait = (wait:TimedEvent) => 'Final review '+providerWaitStep(wait);
const INTEGRATION_WAITS = {collecting:'Waiting for overlapping tickets',withdrawing:'Leaving joint integration'};
const resumesByItself = 'Nothing to do; Crucible resumes it automatically.';
const signInFix = (cli:CliBackend) => `Sign in on the computer that runs Crucible, with this command: ${cliSignIn[cli].command}`;
/** What a wait for the provider says besides its step. */
const providerWaitWords = ({detail,cli,service,offline,signedOut,at,resumeAt}:TimedEvent) => ({reason:detail,
  next:signedOut?signInFix(signedOut)+'. It then goes on by itself.':resumesByItself,
  wait:{on:signedOut?'sign-in':offline?'connection':'limit',cli:signedOut??cli,service,since:at,resumeAt} satisfies Wait});
const slotWaitWords = ({reason}:{reason:string}) => ({reason:capital(reason),next:'Nothing to do; it starts when a place is free.',wait:{on:'place'} satisfies Wait});
/** A path or a file name keeps its first letter: on Linux the other name is another file. `needLine` in view.js does the same. */
const capital = (text:string) => /^\S*(?:[\\/]|\.\w)/.test(text) ? text : text.charAt(0).toUpperCase()+text.slice(1);

/** One row per review: the attempt that led to it, the verdict, and what differs (the evidence) first. */
function reviewRounds(steps:StepView[]):ReviewRound[] {
  const reviews:ReviewRound[] = [];
  let work:StepView|undefined;
  for (const step of steps) {
    if (step.name==='Developer' || /^Repair \d+$/.test(step.name)) {work = step;continue;}
    const isCheck=step.name==='Checks'||step.name.startsWith('CI · ');
    const judged = (step.name==='Verifier'&&(step.verdict||step.note==='passed'||step.note?.startsWith('rejected'))||step.contribution&&step.verdict)
      && (step.state==='done'||step.state==='failed') || isCheck && step.state==='failed';
    if (!judged) continue;
    const pass = step.state==='done';
    const lead = step.findings?.find(item=>!/^Stopped after/.test(item)) ?? step.verdict?.points[0];
    const evidence = lead?.replace(/^(?:Invariant \d+ \([^)]*\)|Your rule \S+ is) [^:]+: /,'');
    const own = step.verdict && !/^Rejected:/.test(step.verdict.summary) ? step.verdict.summary : undefined;
    const summary = own ?? (isCheck ? (step.note??'Checks failed') : pass ? 'Passed' : evidence ? clip(evidence,160) : 'Rejected without findings');
    const classes=isCheck?step.checkRuns?.filter(check=>check.result==='failed'&&check.repeat!=='on the old version').map(check=>check.name):step.verdict?.rejectionClasses;
    reviews.push({review:reviews.filter(item=>item.by===(isCheck?'Checks':'Verifier')).length+1,pass,by:isCheck?'Checks':'Verifier',at:step.at,end:step.end,summary,
      ...(!pass&&classes?.length?{rejectionClasses:[...new Set(classes)]}:{}),
      ...(evidence&&!pass?{evidence}:{}),...(step.rule?{rule:step.rule}:{}),...(step.findings?.length?{findings:step.findings}:{}),
      ...(step.verdict?{verdict:step.verdict}:{}),...(step.contribution?{contribution:step.contribution}:work?{work:{name:work.name,at:work.at,end:work.end}}:{}),
      ...(step.id?{anchor:step.id}:{})});
  }
  return reviews;
}
const plural = (count:number,word:string) => count+' '+word+(count===1?'':'s');

function memoryByRole(records:(readonly [string,CodebaseMemoryUsage])[]):Record<string,CodebaseMemoryUsage>|undefined {
  const grouped = Map.groupBy(records,([role])=>role);
  if(grouped.size)return Object.fromEntries([...grouped].map(([role,entries])=>
    [role,sumCodebaseMemoryUsage(entries.map(([,usage])=>usage))!]));
}

/** The Verifier's run ended, but its answer could not be used: neither an approval nor a rejection. */
export const noVerdict='gave no verdict, so the work is neither approved nor rejected';

function ticketCheckStep(facts:OutcomeFacts):StepView|undefined{
  const check=facts.needChecks?.at(-1);
  if(!check)return;
  const label={'still-needed':'Still needed','already-done':'Already done','partly-done':'Partly done',superseded:'Superseded',unchecked:'Could not confirm'}[check.outcome];
  const detail=check.detail&&readableText(check.detail);
  if(check.outcome==='unchecked')return {id:'ticket-need',name:'Still needed?',state:'done',at:check.at,neutral:true,
    note:`Crucible could not check whether the target already has this, so the work goes on as planned.${detail?' '+detail:''}`};
  const evidence=check.covered.map(({index,path,reason})=>`${facts.acceptance?.[index]??`Criterion ${index+1}`} (${path}) — ${reason}`);
  const planning=facts.needChecks?.[0];
  const note=[`${label}${check.commit?` at ${check.commit.slice(0,8)}`:''}`,
    ...evidence,detail,check.replacement&&`${check.replacement.url} — ${check.replacement.quote}`,
    check.outcome==='partly-done'&&check.applied?`Acceptance at dispatch: ${check.remaining.join(' · ')}`:undefined,
    check.phase==='dispatch'&&planning?.phase==='planning'?`At planning: ${planning.detail&&readableText(planning.detail)||planning.outcome.replaceAll('-',' ')}`:undefined,
  ].filter(Boolean).join('\n');
  return {id:'ticket-need',name:'Still needed?',state:'done',at:check.at,note};
}

export function outcomeView(facts:OutcomeFacts, goal:Pick<GoalFacts,'status'|'ended'|'paused'|'pause'|'target'|'pausedAt'|'ciChecks'|'closedAt'>&Partial<Pick<GoalFacts,'outcomes'|'aggregateReview'|'unread'|'pullRequest'>>,
  titles:Map<string,string>, settled:Set<string>, readAt=Date.now()):OutcomeView {
  const contention = [...new Map(facts.events.flatMap(event=>event.stage==='CheckContention'&&event.detail?
    [[event.detail,event] as const]:[])).values()];
  const related:StepView[] = [...facts.relatedSteps??[],...contention.map(event=>({name:SHARED_CHECK_STEP,state:'done' as const,at:event.at,note:event.detail}))];
  const integration=facts.integration;
  const integrationName=integration&&(integration.state==='collecting'||integration.state==='withdrawing'?INTEGRATION_WAITS[integration.state]:
    integration.keys.length===1?'Joint integration':
      'Integrating '+integration.keys.map(key=>goal.outcomes?.find(item=>item.key===key)?.ticket?.label??key).join(', '));
  if(integration&&integrationName){
    const files=integration.conflicts?.length?['Conflicts in '+integration.conflicts.join(', ')]:
      integration.files.length?['Overlapping files '+integration.files.join(', ')]:[];
    const stopped=facts.receipt?.status==='Blocked'&&integration.state!=='delivered'&&integration.state!=='fallback';
    const deadline=!stopped&&!integration.finishedAt&&clock(integration.deadlineAt);
    const reason=integration.reason??(stopped?facts.receipt?.reason:undefined);
    related.push({name:integrationName,id:'ticket-integration',state:integration.state==='delivered'?'done':
      integration.state==='fallback'||stopped?'failed':'current',
      at:integration.startedAt,end:integration.finishedAt,note:[...files,reason,deadline&&'Until '+deadline].filter(Boolean).join(' · ')});
  }
  const hasContributionVerdict = related.some(step=>step.contribution&&step.verdict);
  const events = hasContributionVerdict ? facts.events.filter(event=>event.stage!=='Unavailable'||!/^developer/.test(leaf(event.directory))||
    facts.events.some(other=>other.stage==='Verifying'&&other.directory===event.directory)) : facts.events;
  const all = rounds(events);
  const last = facts.events.at(-1);
  const holdEvent = facts.events.findLast(event=>event.stage==='NeedsOwner');
  const answer = facts.decided?.findLast(decision=>decision.by==='owner'&&!!holdEvent?.at&&Date.parse(decision.at)>=Date.parse(holdEvent.at));
  const holdCleared = facts.needs===null || !facts.needs&&!!answer;
  const needs:OwnerQuestion|undefined = facts.needs ? ownerQuestion(facts.needs) : !holdCleared && last?.stage==='NeedsOwner' ? ownerQuestion({
    kind:/re-?plan/i.test(last.detail??'')?'replan' as const:'decision' as const,
    reason:last.detail??'The ticket is waiting for your decision.'
  }) : undefined;
  const receipt = facts.receipt?.status;
  const blocked = receipt==='Blocked'&&!facts.cancelled;
  const handLanding=facts.manualLanding?.commit?facts.manualLanding:undefined;
  const active = goal.status==='RUNNING' && !goal.ended;
  const pendingApproval = facts.approval?.answered ? undefined : facts.approval;
  const running = active && (!handLanding || !!(needs || pendingApproval));
  const evidence=currentEvidence(facts.events);
  const configured=goal.ciChecks??[...new Set(facts.events.flatMap(event=>event.ci?[event.ci.name]:[]))];
  const merge=evidence.findLast(event=>event.stage==='Delivered');
  const landedCandidate=merge?.candidate??facts.mergedCommit;
  const reportedCi=evidence.filter(event=>event.ci&&
    (!landedCandidate||!event.candidate||event.candidate===landedCandidate)&&(!merge?.base||!event.base||event.base===merge.base)&&
    (!merge?.policyHash||!event.policyHash||event.policyHash===merge.policyHash));
  const ciEvidence=[...(facts.retainedCi??[]).filter(event=>!reportedCi.some(observation=>
    observation.directory===event.directory&&observation.stage!=='Waiting for CI')),...reportedCi];
  const ciSteps=remoteCiSteps(configured,ciEvidence,running&&!blocked);
  const currentCiDirectories=new Set(ciEvidence.map(event=>event.directory));
  const history=[...(facts.earlierCi??[]),...facts.events.slice(0,facts.events.length-evidence.length)];
  const earlierRuns=new Map(history.filter(event=>event.ci?.url&&!currentCiDirectories.has(event.directory))
    .map(event=>[event.directory,event]));
  for (const [index,step] of ciSteps.entries()) {
    const earlierCiRuns=[...earlierRuns.values()].filter(event=>event.ci!.name===configured[index]).map(ciRunLink);
    if(earlierCiRuns.length)step.earlierCiRuns=[...earlierCiRuns,...(step.earlierCiRuns??[])];
  }
  const checks=new Map(evidence.filter(event=>event.check).map(event=>[`${event.check!.phase}:${event.check!.position}`,event]));
  const checksPassed=[...checks.values()].every(event=>event.stage==='CheckPassed');
  const allCiPassed=(steps:StepView[])=>steps.every(step=>step.ciPassed);
  const observedDelivery=!!(merge||facts.mergedCommit)&&checksPassed&&allCiPassed(ciSteps)&&
    (!facts.deliveryCi||allCiPassed(remoteCiSteps(configured,facts.deliveryCi,false)));
  // Old goal records without a captured policy or remote observations still carry the Runner's delivery receipt.
  const legacyDelivery=goal.ciChecks===undefined&&!configured.length&&receipt==='Delivered'&&checksPassed;
  const confirmed=(facts.deliveryMatch==='exact'||facts.deliveryMatch==='patch'||facts.deliveryMatch==='squash')&&(observedDelivery||legacyDelivery);
  const unverified=receipt==='Delivered'&&facts.deliveryMatch===undefined&&!landedCandidate;
  const unverifiedDelivered=unverified&&goal.status==='COMPLETED'&&(observedDelivery||!configured.length&&checksPassed);
  const usageEvents = [...new Map(facts.events.filter(event=>event.codebaseMemoryUsage)
    .map(event=>[event.directory,event])).values()];
  const usage = sumCodebaseMemoryUsage(usageEvents.map(event=>event.codebaseMemoryUsage!));
  const guardCounts=new Map(facts.events.flatMap(event=>event.observedGuardDenials?[[event.directory,event.observedGuardDenials] as const]:[]));
  const observedGuardDenials=[...guardCounts.values()].reduce((total,count)=>total+count,0);
  const usageByRole = memoryByRole(usageEvents.flatMap(event=>{
    const role=event.codebaseMemoryRole??(/^(developer|verifier)(?:-|$)/.exec(leaf(event.directory))?.[1]);
    return role?[[role,event.codebaseMemoryUsage!] as const]:[];
  }));
  const repairCount = Math.max(attempts(all)-1,facts.repairs.length);
  const submission = facts.repairs.filter(repair=>repair.cause==='Submission').length;
  const repairKinds:RepairKinds = {verifier:facts.repairs.filter(repair=>repair.cause==='Verifier').length,
    check:facts.repairs.filter(repair=>repair.cause==='Check').length,merge:facts.repairs.filter(repair=>repair.cause==='Merge').length,
    ...(submission?{submission}:{})};
  const rulingSteps = facts.events.flatMap((event,index):StepView[]=>{
    if (!['Triage','Reviewing ruling'].includes(event.stage)) return [];
    const following = facts.events[index+1];
    const current = running&&!following&&(event.stage!=='Triage'||!event.triage);
    const timing = {at:event.at,end:event.end??following?.at,id:'ruling-'+index};
    if (event.stage==='Triage')
      return [{...timing,name:'Orchestrator triage',state:current?'current':'done',neutral:true,
        ...(event.triage?{triage:event.triage}:{}),note:following?.stage==='Reviewing ruling'?'Prepared a proposal':undefined}];
    const review = following?.stage==='NeedsOwner'&&following===holdEvent ? needs?.ask?.review
      : following?.stage==='Decided' ? facts.decided?.find(item=>item.at>=(event.at??'')&&item.review)?.review : undefined;
    const rejected = review && (review.objection || review.verdict!=='no-conflict');
    return [{...timing,name:'Ruling review',state:current?'current':rejected?'failed':'done',
      neutral:!review&&!current?true:undefined,note:rejected ? review.objection ?? 'The reviewer could not clear the proposal.'
        : review ? 'The reviewer cleared the proposal.' : !current ? 'Review completed.' : undefined}];
  });
  const recurring = /rejected (\d+) rounds for one class of finding/.exec(facts.events.findLast(event=>event.stage==='Triage')?.detail??'');
  const check=facts.needChecks?.at(-1);
  const replacement=facts.receipt?.replacement??(check?.outcome==='superseded'?check.replacement?.url:undefined);
  const caseList=effectiveCaseList(facts.caseList===undefined?briefCaseList(facts):facts.caseList,
    facts.decided?.filter(item=>item.status==='active').map(item=>item.text)??[]);
  const base = {key:facts.key,...(facts.plannedSize?{plannedSize:facts.plannedSize}:{}),...(facts.demand?{demand:facts.demand}:{}),title:facts.title,ticket:facts.ticket,rounds:repairCount,repairs:facts.repairs,
    ...(facts.dispatchedAt?{dispatchedAt:facts.dispatchedAt}:{}),
    ...(caseList?{caseList}:{}),
    ...(facts.mutation?{mutation:facts.mutation}:{}),...(facts.property?{property:facts.property}:{}),
    ...(facts.coverage?{coverage:facts.coverage}:{}),
    ...(facts.choices?.length?{choices:facts.choices}:{}),
    ...(facts.checkSuggestions?.length||facts.receipt?.followUps?.length?
      {followUps:[...new Set([...facts.receipt?.followUps??[],...facts.checkSuggestions??[]])]}:{}),
    ...(facts.stale?{stale:facts.stale}:{}),
    ...(facts.parentHold?{parentHold:facts.parentHold}:{}),
    ...(replacement?{replacement}:{}),
    ...(rulingSteps.length?{rulingSteps}:{}),...(recurring?{recurringRepairCount:Number(recurring[1])}:{}),
    ...(facts.workerOutput?.length?{workerOutput:facts.workerOutput}:{}),
    ...(facts.activity?.length?{activity:facts.activity}:{}),...(facts.decided?.length?{decisions:facts.decided}:{}),...(facts.decided?.some(item=>item.status==='active')?{decided:facts.decided.filter(item=>item.status==='active').at(-1)!}:{}),...(facts.team?.length?{team:facts.team}:{}),
    ...(facts.repairs.length?{repairKinds}:{}),
    ...(facts.knowledge?{knowledge:facts.knowledge}:{}),
    commit:facts.commit,temporal:facts.temporal,...(facts.verdict?{verdict:facts.verdict}:{}),
    ...(usage?{codebaseMemoryUsage:usage}:{}),...(usageByRole?{codebaseMemoryUsageByRole:usageByRole}:{}),
    ...(observedGuardDenials?{observedGuardDenials}:{})};
  const rules:Rule[] = [];
  const verifiedTarget=check?.outcome==='already-done'&&check.applied;
  const nothingChanged=!!(facts.unchanged||merge?.base&&merge.base===merge.candidate)&&!verifiedTarget;
  const timeline = confirmed ? all : all.map(round=>Object.assign(round.filter(event=>event.stage!=='Delivered'),{continued:round.continued,resumed:round.resumed}));
  if (confirmed&&observedDelivery&&!merge) timeline.at(-1)?.push({stage:'Delivered',directory:'',at:goal.closedAt});
  const pipeline = (receipt==='Superseded'?ciSteps:attemptTimeline(timeline,facts.repairs,ciSteps,confirmed?'delivered':blocked?'blocked':undefined,facts.stop?.findings,rules,goal.target))
    .filter(step=>!verifiedTarget||step.name!=='Developer'&&step.name!=='Merged')
    .filter(step=>!(confirmed&&nothingChanged)||step.name!=='Merged');
  const branch=facts.landing?.main&&facts.landing.main!==goal.target?{label:'On '+goal.target,main:facts.landing.main}:undefined;
  if(branch)for(const step of pipeline)if(step.name==='Merged')Object.assign(step,{label:branch.label,...(step.state==='done'?{note:`${branch.main} is unchanged`}:{})});
  // A finished owner hold names what was decided: the first line of the decision taken during the hold (#677).
  for(const step of pipeline)if(step.owner&&step.note==='decided: a decision'){
    const at=(value?:string)=>Date.parse(value??'');
    const taken=facts.decided?.filter(item=>item.status==='active'&&at(item.at)>=at(step.at)&&(!step.end||at(item.at)<=at(step.end)))
      .sort((a,b)=>Number(b.by==='owner')-Number(a.by==='owner'))[0];
    const line=(taken?.title||taken?.text)?.split(/\r?\n/).find(text=>text.trim())?.trim();
    step.note=line?'decided: '+clip(line,90):'answered';
  }
  const scope=ticketCheckStep(facts);
  if(scope)pipeline.unshift(scope);
  if(facts.openBoxes)pipeline.push({name:'Acceptance boxes',state:'done',at:facts.openBoxes.at,note:facts.openBoxes.reason});
  const closeFailure=facts.trackerCloseFailure;
  // Plain words for the lists; the tracker's own words stay on the step, below them.
  const closeFailed=closeFailure&&trackerStillOpen(facts.ticket?.url,closeFailure.reason,closeFailure.nextTry);
  if(closeFailure&&closingSignedOut(closeFailure.reason))Object.assign(base,{closeSignIn:closingService(facts.ticket?.url,closeFailure.reason)});
  if(closeFailure)pipeline.push({name:'Closing the ticket',state:'waiting',at:closeFailure.at,note:`${closeFailed}\n${closeFailure.reason}`});
  for (const step of related) {
    const before = pipeline.findIndex(other=>other.state==='todo'||!!(step.at&&other.at&&other.at>step.at));
    pipeline.splice(before<0?pipeline.length:before,0,{...step});
  }
  // Verification and checks can run side by side. Only steps from the latest attempt can still be active.
  const newest = pipeline.findLast(step=>step.state!=='todo');
  const activeDelivery = 'a'+(all.length-1)+'-';
  const stopReason=facts.receipt?.reason??facts.stop?.failure??facts.stop?.findings?.[0]??
    (facts.cancelled||goal.status==='CANCELLED'?'The run was cancelled.':
      goal.status==='TERMINATED'?'The run was terminated.':goal.status==='TIMED_OUT'?'The run timed out.':
      goal.status==='FAILED'?'The run failed.':undefined);
  for (const step of pipeline) {
    if (step.state!=='current') continue;
    // Its checks had all passed when the attempt ended: the wait after the last one belongs to no check.
    if (step.name==='Checks'&&step.heldAt&&(needs||!running||step!==newest&&!step.id?.startsWith(activeDelivery))) {
      Object.assign(step,{state:'done',end:step.heldAt,note:plural(step.checkRuns?.filter(run=>run.result==='passed').length??0,'check')+' passed'});
      continue;
    }
    const active=step===newest||step.id?.startsWith('ci-')||step.id?.startsWith(activeDelivery)||related.some(item=>item.id===step.id&&item.name===step.name);
    if(active&&running&&!facts.cancelled&&!needs)continue;
    if(active&&!handLanding&&!confirmed&&!running&&(stopReason||receipt!=='Delivered')){
      Object.assign(step,{state:'stopped',end:goal.closedAt,stopReason:stopReason??'Stopped: the run ended before this step finished'});
      continue;
    }
    const interrupted=interruption(step,pipeline,facts.decided);
    if(interrupted)Object.assign(step,{state:'stopped',interrupted:true,...interrupted});
    else if(needs&&running)Object.assign(step,{state:'stopped',interrupted:true,stopReason:'Stopped: the ticket waits for your decision'});
    else Object.assign(step,{state:'done',neutral:true});
  }
  const lastFailure=pipeline.findLast(step=>step.state==='failed');
  if(lastFailure&&stopReason&&!lastFailure.verdict&&!lastFailure.findings?.length)lastFailure.stopReason=stopReason;
  const reviews = reviewRounds(pipeline);
  const reviewCount = reviews.filter(review=>review.by==='Verifier'&&!review.contribution).length;
  // The same rule rejected in every review up to the last one is the sign the ticket needs re-planning.
  const lastRule = reviews.at(-1)?.pass===false ? reviews.at(-1)!.rule : undefined;
  let times = 0;
  for (const review of [...reviews].reverse()) {if (!review.pass && review.rule===lastRule) times++; else break;}
  const repeated = lastRule && times>=2 ? {rule:lastRule,times} : undefined;
  const reviewedAt = [...reviews].reverse().find(review=>review.by==='Verifier')?.end;
  Object.assign(base,reviews.length?{reviews}:{},reviewCount?{reviewRounds:reviewCount}:{},repeated?{repeated}:{},rules.length?{rules}:{},reviewedAt?{reviewedAt}:{});
  // Repairs per cause count the reviews that rejected, not the number in a directory name: a resume after an amendment reuses it.
  if (repairCount || hasContributionVerdict) Object.assign(base,{repairKinds:{verifier:Math.max(repairKinds.verifier,reviews.filter(review=>!review.pass&&review.by==='Verifier'&&!review.contribution).length)
    + related.filter(step=>step.contribution&&step.verdict?.pass===false).length,
    check:Math.max(repairKinds.check,reviews.filter(review=>!review.pass&&review.by==='Checks').length),merge:repairKinds.merge,
    ...(repairKinds.submission?{submission:repairKinds.submission}:{})}});
  // The ticket's acceptance with the last verdict's result; a pass without per-criterion detail met every criterion.
  const lastVerdict = pipeline.findLast(step=>step.verdict&&!step.contribution)?.verdict;
  const narrowed = facts.receipt?.narrowed;
  // Delivery, merge, closing and ordering happen after the review; once delivered the factory has done them.
  const original = facts.acceptance??[];
  const criteria = narrowed ? [...new Set([...original,...narrowed.acceptance])] : original;
  // Per-criterion results apply only when the verdict reports exactly the reviewed criteria: a shorter or longer list is not aligned.
  const met = lastVerdict?.met?.length===(narrowed?narrowed.acceptance.length:original.length) ? lastVerdict.met : undefined;
  const checklist = criteria.map((text,index)=>{
    const reviewedIndex=narrowed?narrowed.acceptance.indexOf(text):index;
    if(reviewedIndex<0)return {text,deferred:true as const};
    if(confirmed&&facts.factoryObligations?.includes(index))return {text,met:true,byFactory:true as const};
    return {text,...(met?{met:met[reviewedIndex]===true}:lastVerdict?.pass||confirmed?{met:true}:{})};
  });
  Object.assign(base,checklist?.length?{checklist}:{},lastVerdict?.invariants?{invariants:lastVerdict.invariants}:{},lastVerdict?.outOfScope?{invariantsOutOfScope:lastVerdict.outOfScope}:{},facts.checkTime?{checkTime:facts.checkTime}:{});
  const hold = (since?:string) => {for (const step of pipeline) if (step.state==='current') Object.assign(step,{state:'waiting',...(since?{heldAt:since}:{})});};
  const approvalWait = (asked:Approval):OutcomeView => {
    const until = clock(asked.until);
    hold(asked.at);
    return {...base,state:'waiting',step:`${asked.role} waiting for your approval`,since:asked.at,pipeline,approval:asked,tail:facts.tail,
      reason:`${asked.role} asks: ${asked.command ?? 'approval'}`+(asked.reason?` (${asked.reason})`:''),
      next:asked.answered?`Your ${asked.answered==='accept'?'approval':'decline'} was sent; the worker applies it within seconds.`:
        (asked.truncated?'The request is too long to show here in full: answer it in the worker terminal, or decline it in your superagent chat':
         asked.declineOnly?'Decline it in your superagent chat, or answer it in the worker terminal':'Approve or decline it in your superagent chat')+
        (until?`; unanswered, Crucible declines it at ${until} and tells the worker why.`:'.')};
  };
  const decisionWait = (needs:OwnerQuestion):OutcomeView => {
    const {cause,failsBefore:alsoOld}=needs;
    const ci=needs.kind==='recheck'?all.at(-1)?.findLast(event=>event.ci):undefined;
    const repositoryWait=needs.kind==='recheck'&&(last?.stage==='Waiting for repository'||
      last?.stage==='NeedsOwner'&&facts.events.at(-2)?.stage==='Waiting for repository');
    const waitingForRunner=ci?.stage==='CI unavailable'&&ci.ci?.conclusion==='queued';
    const missingStep=cause.kind==='project-check-missing', publication=cause.kind==='joint-publication';
    const outside=needs.outside??needs.ask?.outside??(alsoOld?`Make ${alsoOld} pass on ${goal.target}, where it fails too.`
      :cause.kind==='check-failed'&&cause.setup?'Restore the missing tool or dependencies.':undefined);
    // The hold counts the limit it reached; the page counts every repair of the ticket.
    const counted=cause.kind==='repairs-spent'?needs.reason.replace(/^Stopped after \d+ repair rounds?/,'Stopped after '+plural(Math.max(repairCount,cause.rounds),'repair round')):needs.reason;
    // The failure is not this change's: one line says so and names it. Its output stands once, folded, under Findings.
    const reason=alsoOld?(cause.kind==='repairs-stalled'&&cause.unplannedRule?unplannedRuleReason+' ':'')+failsBefore([needs.reason,...needs.findings??[]].join('\n'),alsoOld):counted;
    const printed=(line:string)=>line.includes('Its output ends:'),output=alsoOld?needs.findings?.find(printed):undefined;
    const findings=alsoOld?needs.findings?.filter(line=>!needs.reason.includes(line)&&!printed(line)):needs.findings;
    // The Verifier judged nothing, because what it needs is not there: no failure of the work (#1244).
    const unjudged=cause.kind==='outside-missing'?pipeline.findLast(step=>step.name==='Verifier'&&step.state==='failed'&&!step.verdict):undefined;
    if(unjudged)Object.assign(unjudged,{state:'stopped',note:undefined,stopReason:'Not judged yet: something outside the code is missing.'});
    // Where triage named what to put right, that is what it asks for: a question beside it only asks for a yes (portal fault 309).
    return {...base,state:'waiting',step:missingStep?missingProjectCheckStep:publication||repositoryWait||ci?'Waiting for your Re-check':'Waiting for your decision',since:holdEvent?.at??last?.at,pipeline,
      reason,
      asks:{...needs,...(outside?{outside,...(needs.inRepository??needs.ask?.inRepository?{inRepository:true as const}:{})}:{}),...(needs.ask?{ask:{...needs.ask,question:readableTimes(needs.ask.outside??needs.ask.question)}}:{}),
        findings:findings?.length?findings:undefined},...(output?{findings:[readableFinding(output)]}:{}),
      next:missingStep?addProjectCheckStep(cause.step):replacement?'Choose whether to close this ticket or run its original acceptance.':waitingForRunner?'Choose Re-check when a CI runner is available.':
        publication?readableText(cause.resumeCondition):repositoryWait?'Once the request in the way has ended, choose Re-check to deliver again.':
        againAnswer(needs)?.way==='go-on'&&cause.kind==='outside-missing'?'Choose Go on once it is there. The same work then continues.':
        cause.kind==='final-review'?'Re-check runs the final review again on the same work.':needs.kind==='recheck'?'Re-check runs its checks again on the same work. The tickets that wait for it then go on.'
        :'Answer with what should change in the ticket, or let the Orchestrator split it or make it smaller. The work then goes on.'};
  };
  if(handLanding){
    const waiting=active&&(pendingApproval?approvalWait(pendingApproval):needs&&decisionWait(needs));
    if(waiting)return {...waiting,handLandingNotice:'Landed by hand, still waiting for you.'};
    const step='Delivered (landed by hand)';
    return {...base,state:'delivered',step,since:handLanding.at,deliveredAt:handLanding.at,
      headline:step+' on '+handLanding.branch+'.',pipeline:[...pipeline.filter(step=>step.state!=='todo'),
        {name:'Landed by hand',state:'done',at:handLanding.at,note:'Recorded by '+handLanding.by+' on '+handLanding.branch}]};
  }
  if(receipt==='Superseded')return {...base,state:'delivered',step:'Superseded',superseded:true,since:check?.at,pipeline,
    headline:`Superseded by ${replacement??'a linked ticket'}.`};
  if(unverified)return {...base,state:unverifiedDelivered?'delivered':'stopped',
    step:'Delivered (not verified)',since:latest(...facts.events.map(event=>event.at)),pipeline,
    headline:closeFailed?`Delivered (not verified). ${closeFailed}`:'Delivered (not verified).',
    ...(narrowed?{narrowed}:{})};
  if (confirmed) {
    const at = latest(...facts.events.map(event=>event.at));
    const deliveredAt=facts.deliveredAt??at??goal.closedAt;
    const clash = facts.repairs.findLast(repair=>repair.target)?.target;
    const headline = (facts.deliveryMatch==='patch'?'Delivered (landed by hand)':facts.deliveryMatch==='squash'?'Delivered to '+goal.target+' (squash-merged)':verifiedTarget||nothingChanged?'Already satisfied on '+goal.target:'Delivered to '+goal.target)
      +(repairCount&&!nothingChanged?' after '+plural(repairCount,'repair round'):'')+'.'+(nothingChanged?' Nothing had to change.':'')
      +(clash&&!nothingChanged?` ${goal.target} had changed meanwhile, ${joined(clash,'and both changes touched the same place')}.`:'')
      +(branch?` ${branch.main} is unchanged.`:'')
      +(nothingChanged||facts.landing?.pushed===undefined?'':facts.landing.pushed?' Pushed to origin.':' It is on this computer, not pushed yet.')
      +(closeFailed?' '+closeFailed:facts.ticket?.inReview?` ${facts.ticket.label} stays open${facts.ticket.inReview==='pull-request'?', in review, until the pull request is merged':` until the work is in origin/${branch?.main??goal.target}`}.`:'');
    return {...base,state:'delivered',step:verifiedTarget||nothingChanged?'Already satisfied':'Delivered',since:at,deliveredAt,pipeline,headline,...(verifiedTarget||nothingChanged?{unchanged:true}:{}),...(narrowed?{narrowed}:{})};
  }
  if(facts.cancelled){
    const {by,at,why}=facts.cancellation??{},change=facts.events.findLast(event=>event.candidate&&event.candidate!==event.base)?.candidate;
    const headline=`Cancelled${calledOffBy(by)}${moment(at,readAt)}. Nothing was merged.`+cancelledBecause(why)+
      (facts.ticket?` ${facts.ticket.label} is left open on ${trackerName(facts.ticket.url)}.`:'')+(change?` The unfinished change is commit ${change.slice(0,8)}.`:'');
    return {...base,state:'stopped',step:'Cancelled',cancelled:true,...(by?{cancelledBy:by}:{}),...(at?{cancelledAt:at}:{}),since:at??last?.at,pipeline,headline};
  }
  if (receipt==='Completed') return {...base,state:'stopped',step:'Report ready',since:last?.at,pipeline};
  // A ticket that never ran because a prerequisite stopped is not blocked itself; goalView names what it waits for.
  if (blocked && facts.receipt?.blockedBy?.length && !facts.events.length)
    return {...base,state:'held',step:'Not started',pipeline,waitsFor:facts.receipt.blockedBy};
  if (blocked && facts.receipt?.failureCode===CRUCIBLE_GUARD_DENIED) {
    const reason=facts.receipt.reason??facts.stop?.failure??'The Crucible worker guard denied a required operation.';
    return {...base,state:'blocked',fault:true,step:'Crucible fault',since:latest(...facts.events.map(event=>event.at)),
      pipeline,reason,headline:reason,cause:'Crucible fault',next:'Run it again after the guard is fixed.'};
  }
  if (blocked) {
    const waiting = facts.receipt?.waiting;
    const findings = facts.stop?.findings?.length ? facts.stop.findings : undefined;
    const rounds = /^Stopped after (\d+) repair rounds?/.exec(findings?.[0]??'')?.[1];
    const reason = waiting?.reason ?? (rounds ? `Still rejected after ${plural(Number(rounds),'repair round')}: ${findings![1] ?? 'see the findings'}` : facts.receipt?.reason ??
      (facts.stop?.status==='rejected'?'The Verifier rejected the change.':
      facts.stop?.failure ?? findings?.[0] ?? 'Stopped before delivery; no cause was recorded.'));
    const next = waiting?.resumeCondition ?? facts.stop?.resumeCondition ??
      (findings?'Read the findings, then amend the ticket or run it again.':'Run it again; the Orchestrator picks up the same ticket.');
    const rejections = reviews.filter(review=>!review.pass), last = reviews.at(-1);
    const sameRule = repeated && repeated.times===rejections.length && rejections.length>1;
    const lastFinding = last && !last.pass && last.evidence ? ' Last finding: '+clip(last.evidence,240) : '';
    const stated = Number(/Stopped after (\d+) repair rounds?/.exec((findings??[]).join(' ')+' '+(waiting?.reason??facts.receipt?.reason??''))?.[1]??0);
    const capped = repairCount && /Stopped after \d+ repair rounds?/.test((findings??[]).join(' ')+' '+(waiting?.reason??facts.receipt?.reason??''));
    const headline = sameRule
      ? 'Blocked after '+plural(Math.max(repairCount,stated),'repair round')+': '+(rejections.length===reviews.length?'all ':'')+rejections.length+' reviews found the same rule broken, '+repeated!.rule.replace(/^((?:Invariant|Rule) \S+): (.*)$/,'$1 ($2)')+'.'+lastFinding
      : repairCount && last && !last.pass ? 'Blocked after '+plural(Math.max(repairCount,stated),'repair round')+': the last review rejected it: '+clip(last.summary,200)+(last.summary===last.evidence?'':lastFinding)
      : 'Blocked: '+clip(readableText(reason),240);
    const cause = [capped?'no repairs left':undefined,repeated?.rule.replace(/:.*/,'')].filter(Boolean).join(', ') || clip(readableText(reason),60);
    const ci=facts.events.findLast(event=>event.ci);
    const ciFailed=ci?.stage==='CI failed'&&!facts.events.slice(facts.events.lastIndexOf(ci)+1).some(event=>
      event.stage==='Verified'||event.stage==='CheckFailed');
    return {...base,state:'blocked',step:'Blocked',since:latest(...facts.events.map(event=>event.at)),pipeline,reason:readableText(reason),next,
      ...(ciFailed?{ciFailed:true as const}:{}),
      findings:findings?.map(readableFinding),headline,cause};
  }
  if (goal.unread) return {...base,state:'queued',step:'Reading its status',pipeline};
  if (!running) {
    return {...base,state:'stopped',step:goal.status==='RUNNING'?'Run ended; refreshing':
      facts.deliveryMatch==='missing'||landedCandidate?'Delivery not confirmed':'Not delivered',pipeline};
  }
  const waitingToStart = !facts.events.length && !facts.started && !needs;
  if (facts.paused || (goal.paused && !waitingToStart)) {
    const step = pipeline.findLast(step=>step.state==='current'), view = {...base,state:'waiting' as const,paused:true as const,pipeline,...(goal.pausedAt?{since:goal.pausedAt}:{})};
    const next = pausedNext(goal.pause,facts.ticket?.label);
    if (!facts.pausing && goal.paused!=='pausing') return hold(goal.pausedAt), pipeline.forEach(haltChecks), {...view,step:'Paused',next};
    // A pause takes hold only once the agent or check at work has ended.
    const checking = step?.checkRuns?.some(run=>run.result==='running');
    const agent = !checking&&facts.workerActive ? step&&['Developer','Verifier'].includes(step.name) ? step.name : facts.tail?.role : undefined;
    const pausing = checking ? 'Runner' : agent ?? 'Crucible';
    if (!agent) hold(goal.pausedAt);
    // A pause of the request lets it finish. A pause of one ticket or of all of Crucible stops it.
    const ends = !facts.pausing&&!goal.pause?.crucible ? checking ? 'finishes' : 'finishes its step' : 'stops';
    return {...view,step:'Pausing',pausing,next:(agent||checking?`The ${agent??'running check'} ${ends}, then nothing more starts. `:'')+next};
  }
  if (facts.approval) return approvalWait(facts.approval);
  if (facts.prompt) {
    hold(facts.prompt.at);
    return {...base,state:'waiting',step:`${facts.prompt.role} waiting at a terminal prompt`,terminalPrompt:true,since:facts.prompt.at,pipeline,tail:facts.tail,
      reason:`The ${facts.prompt.role.toLowerCase()} terminal shows a ${facts.prompt.kind} prompt that Crucible cannot answer.`,
      next:'Open the worker terminal and answer it there.'};
  }
  const limit = facts.receipt?.waiting;
  const waitingLast = last?.stage==='Waiting' ? last : undefined;
  if (limit?.resumeAt || waitingLast?.resumeAt || waitingLast?.offline || waitingLast?.signedOut || waitingLast?.cli || /provider (usage )?limit/i.test(waitingLast?.detail??'')) {
    const step = providerWaitStep({offline:waitingLast?.offline,signedOut:waitingLast?.signedOut,cli:waitingLast?.cli,resumeAt:limit?.resumeAt ?? waitingLast?.resumeAt});
    hold(last?.at);
    return {...base,state:'waiting',step:capital(step),since:last?.at,pipeline,
      ...providerWaitWords({...last!,detail:limit?.reason ?? last?.detail})};
  }
  if (waitingToStart) {
    const waits = facts.dependencies.filter(key=>!settled.has(key));
    const overlap = waits.flatMap(key=>/^edits the same files:\s*(.+)/i.exec(facts.dependencyReasons?.[key]??'')?.[1]??[]);
    const step=waits.length?'Waiting for '+waits.map(key=>titles.get(key)??key).join(', '):
      facts.queued?'Queued: machine limit':'Waiting to start';
    return {...base,state:'queued',step:overlap.length?step+' · shared files '+overlap.join(', '):step,
      ...(facts.manualLanding?{inProgressElsewhere:true as const}:{}),pipeline};
  }
  // A running ticket's workflow states its own step (#972); events are read only for tickets of older workers.
  const reported = facts.status?.state==='running' ? facts.status : undefined;
  const observed = currentStep(last?.stage==='Delivered' ? undefined : last,all,goal.target);
  // The workflow stamps few of its events, so the time often comes from the receipts. Several Verifiers are one review, which began with the first.
  const since = observed.step==='Verifier reviewing' ? pipeline.findLast(step=>step.name==='Verifier'&&step.state==='current')?.at ?? observed.since : observed.since;
  // Workflows of older releases still say "round" for the repair number, and "Waiting: Waiting for". An answer starts a fresh allowance, but the page counts every repair.
  const now = {step:reported?.step.replace(/^Waiting: (?=Waiting\b)/,'').replace(/^Developer repairing \((?:round|repair) (\d+)/,(_all,count)=>'Developer repairing (repair '+Math.max(repairCount,Number(count))) ?? observed.step,since:reported?.step===observed.step ? latest(reported.since,since) : reported?.since ?? (reported?.step===FINAL_REVIEW_STEP ? undefined : since)};
  if (needs) return decisionWait(needs);
  const phaseAfterChecks = (after:ReturnType<typeof afterChecks>):OutcomeView|undefined => after?.step ? {...base,state:after.wait?'waiting':'running',step:after.step,since:after.since,
    pipeline,checked:true,tail:after.tail??facts.tail,...(after.wait?providerWaitWords(after.wait):{})} : undefined;
  if (holdCleared && holdEvent && last && (last.stage==='NeedsOwner'||last.stage==='Waiting'||last.stage==='Checking'&&!last.check?.startedAt) &&
    facts.events.slice(facts.events.lastIndexOf(holdEvent)+1).every(event=>event.stage==='Waiting'||event.stage==='Checking')) {
    hold();
    const ownerStep = pipeline.findLast(step=>step.owner);
    if (ownerStep?.state==='waiting') Object.assign(ownerStep,{name:'Waited for you',state:'done',note:answer?.title??'Hold cleared',end:answer?.at});
    // The answer started the final review again (#1137).
    const review = reachedFinalReview(facts,goal) ? phaseAfterChecks(afterChecks(facts,goal,pipeline)) : undefined;
    if (review) return review;
    const progress = last===holdEvent ? {step:'Waiting to resume',since:answer?.at??holdEvent.at} : now;
    return {...base,...progress,state:'waiting',resumingAfterHold:true,pipeline,next:'Crucible resumes it automatically.',tail:facts.tail};
  }
  const activeCi=ciSteps.find(step=>step.state==='current');
  if(activeCi?.ciEnded){
    const {service,at,url,noMachineTook:none}=activeCi.ciEnded;
    const again=service==='Azure Pipelines'?'Rerun failed jobs':'Re-run all jobs';
    return {...base,state:'waiting',step:activeCi.note!,since:at,pipeline,ciEnded:`${url}@${at}`,
      reason:none?`No build machine took it, so Azure DevOps gave up (${url}).`:`The run on ${service} was cancelled or lost before it had a result (${url}).`,
      next:`${none?`Start a build machine of ${none.pool?`the pool ${none.pool}`:'its pool'}, then run it again there`:`Open that run on ${service} and run it again there`} (${again}). Don't start a new one, because Crucible follows that run. It then goes on by itself. Without that the check stops at its time limit.`};
  }
  if(activeCi?.pushRefused)return {...base,state:'waiting',step:activeCi.note!,since:activeCi.at,pipeline,ciEnded:`push@${leaf(last!.directory)}`,
    reason:activeCi.pushRefused,next:activeCi.next};
  if (activeCi?.noMachine) {
    const {since}=activeCi.noMachine,says=noMachineOnline(activeCi.noMachine),next="It starts when one is on again. At the check's time limit you are asked.";
    if(readAt-Date.parse(since)>=machineGraceMs)return {...base,state:'waiting',step:activeCi.note!,since:activeCi.at,pipeline,
      ciEnded:`machine@${activeCi.runUrl}@${since}`,reason:says,next:'Switch one on. The build then starts by itself, and there is nothing to answer here.'};
    return {...base,state:'running',step:activeCi.note!,since:activeCi.at,pipeline,reason:says+' '+next,next:says+' '+next};
  }
  if (activeCi) {
    const next=activeCi.note===queuedLabel(activeCi.runUrl)?noBuildMachine:activeCi.next;
    return {...base,state:'running',step:activeCi.note!,since:activeCi.at,pipeline,reason:next??(last?.ci?last.detail:undefined),...(next?{next}:{})};
  }
  if(integration&&integrationName){
    if(integration.state==='integrating')return {...base,state:'running',step:integrationName,since:integration.startedAt,pipeline};
    if(integration.state==='collecting'||integration.state==='withdrawing')
      return {...base,state:'waiting',step:integrationName,since:integration.startedAt,pipeline,next:resumesByItself,
        wait:{on:integration.state==='collecting'?'tickets':'merge'}};
  }
  if (last?.stage==='Waiting for repository') return {...base,state:'waiting',...now,pipeline,reason:last.detail};
  // While the budget holds it, withCostHolds says so. Without a hold the owner released it already, and nothing is asked (portal fault 319).
  if (last?.stage===BUDGET_WAIT_STAGE) return {...base,state:'waiting',step:'Waiting to resume',since:now.since,resumingAfterHold:true,pipeline,next:resumesByItself};
  if (facts.slotWait) return {...base,state:'waiting',step:SLOT_WAIT_STEP,since:facts.slotWait.since,pipeline,...slotWaitWords(facts.slotWait)};
  if (facts.activityWait) return {...base,state:'running',step:now.step+' · waiting for the Temporal worker',since:facts.activityWait,pipeline,tail:facts.tail};
  // Crucible does this itself: nobody is asked. Older workers report it as a wait.
  if (last?.stage==='Waiting'&&oldVersionRun.test(last.detail??'')) return {...base,state:'running',step:observed.step,since:now.since,pipeline};
  if (last?.stage==='Waiting') return {...base,state:'waiting',...now,pipeline,reason:last.detail,
    next:'Crucible retries when the prerequisite changes.',tail:facts.tail};
  const after = afterChecks(facts,goal,pipeline), phase = phaseAfterChecks(after);
  if (phase) return phase;
  return {...base,state:'running',...now,pipeline,...(after?{checked:true as const}:{}),tail:facts.tail};
}

const plannerWaits='Starting the Orchestrator';
const trackerName=(url?:string)=>url?.startsWith('https://dev.azure.com/')?'Azure DevOps':url?.startsWith('https://github.com/')?'GitHub':'the tracker';

const closingService=(url:string|undefined,reason:string)=>!url&&/\baz boards\b/.test(reason)?'Azure DevOps':trackerName(url);
const closingSignedOut=(reason:string)=>!serviceUnreachable(reason)&&/is not signed in/.test(reason);
const trackerSignedOut=(service:string)=>`the ${service==='Azure DevOps'?'Azure':'GitHub'} CLI is not signed in on the computer that runs Crucible. Sign in there with ${service==='Azure DevOps'?'az login':'gh auth login'}.`;

/** Why a delivered ticket is still open in its tracker, without the command's own output. */
export function trackerStillOpen(url:string|undefined,reason:string,nextTry?:string):string {
  const again=valid(nextTry)?`Crucible tries again at ${clock(nextTry)}.`:'Crucible keeps trying.';
  const service=closingService(url,reason),azure=service==='Azure DevOps';
  const open=`The ${azure?'work item':'issue'} on ${service} is still open because `;
  if(serviceUnreachable(reason))return `${open}${service} can't be reached. ${again}`;
  if(closingSignedOut(reason))return `${open}${trackerSignedOut(service)} ${again}`;
  return `${open}${service} did not accept closing it. ${again}`;
}


function planningStep(goal:GoalFacts):StepView {
  const first = goal.turns[0]?.at, last = goal.turns.at(-1);
  const turns = goal.turns.length;
  const note = turns===1?'1 Orchestrator turn':turns+' Orchestrator turns';
  // Between two turns the planner waited for the owner.
  const waited = goal.turns.reduce((sum,turn,index)=>sum+Math.max(0,Date.parse(goal.turns[index+1]?.at??'')-Date.parse(turn.end??'')||0),0);
  const idle = waited?{idle:waited}:{};
  if (goal.pending && !goal.planningClosed) return goal.plannerWait?{name:'Planning',state:'waiting',at:goal.plannerWait.at,...idle,note:providerWaitStep(goal.plannerWait)}:goal.plannerSlot?{name:'Planning',state:'waiting',at:goal.plannerSlot.since,...idle,note:SLOT_WAIT_STEP}:goal.plannerWaits?{name:'Planning',state:'current',neutral:true,at:last?.at,note:plannerWaits}:{name:'Planning',state:'current',at:first,...idle,note};
  const cause = goal.admitted?undefined:goal.planningQuestion?.cause;
  if (cause?.kind==='acceptance'||cause?.kind==='planner-question'||cause?.kind==='plan-settled')
    return {name:'Planning',state:'waiting',at:first,end:last?.end,...idle,note:cause.kind==='plan-settled'?'waiting for your go':
      cause.kind==='acceptance'&&cause.exhausted?'waiting for your dispatch decision':'waiting for your reply'};
  const started = goal.selfStarted&&goal.admitted?startedByItself:undefined;
  return {name:'Planning',state:turns||goal.admitted?'done':'todo',at:first,end:last?.end??goal.startedAt,...idle,note:[turns?note+(started?'.':''):undefined,started].filter(Boolean).join(' ')||undefined};
}

function ticketStep(goal:GoalFacts):StepView {
  const tickets = boundTickets(goal);
  const name = tickets.length>1 ? 'Tickets filed' : 'Ticket filed';
  // The first line is what shows before the step is opened.
  const unassigned=tickets.filter(ticket=>ticket.unassigned);
  if (tickets.length) return {name,state:'done',at:goal.ticketsAt,note:[tickets.map(ticket=>ticket.label).join(' ')+
    (unassigned.length?' · not assigned to you: '+unassigned.map(ticket=>ticket.label).join(' '):''),
    ...unassigned.map(ticket=>`Crucible could not assign ${ticket.label} to you: ${ticket.unassigned}`)].join('\n')};
  // A request made from a ticket has that ticket since before it was made.
  const from=goal.tickets.find(ticket=>ticket.requested&&!ticket.external);
  if (from) return {name,state:'done',note:`${from.label}, which the request was made from`};
  if (goal.admitted) return {name,state:'done',note:'no tracker; brief kept local'};
  return {name,state:'todo'};
}

/**
 * A wish for a pull request shows while the work goes on and once something was delivered; work that ended without a change,
 * or that somebody landed by hand, has none to come.
 */
export function goalView(goal:GoalFacts, now=Date.now()):GoalView {
  const view={...viewOf(goal,now),...(goal.remarks?{remarks:goal.remarks}:{})},{pullRequest}=goal,byHand=new Set(goal.outcomes.filter(({manualLanding})=>manualLanding?.commit).map(({key})=>key));
  const delivered=view.outcomes.some(({key,state,unchanged,superseded})=>state==='delivered'&&!superseded&&!unchanged&&!byHand.has(key));
  const ended=!!view.result||!!view.endedAt;
  return pullRequest&&(pullRequest.url||!ended||delivered)?{...view,pullRequest:{...pullRequest,...pullRequestWords(pullRequest,ended)}}:view;
}

function viewOf(goal:GoalFacts, now:number):GoalView {
  const aggregateHold=goal.aggregateHold&&ownerQuestion(goal.aggregateHold);
  if(!goal.admitted){
    const landed=goal.outcomes.flatMap(outcome=>outcome.manualLanding?.commit?[outcome.manualLanding.at]:[]);
    if(landed.length)goal={...goal,admitted:true,status:'COMPLETED',closedAt:latest(...landed)};
  }
  const titles = new Map(goal.outcomes.map(outcome=>[outcome.key,outcome.ticket?.label?outcome.ticket.label+' '+outcome.title:outcome.title]));
  const settled = new Set(goal.outcomes.filter(outcome=>outcome.receipt||outcome.manualLanding?.commit).map(outcome=>outcome.key));
  const outcomes = goal.admitted ? goal.outcomes.map(outcome=>outcomeView(outcome,goal,titles,settled,now)) : [];
  const turnsAt = goal.turns[0]?.at;
  // Several tickets run in dependency order; each knows what it waits for and its place in that order.
  const order = new Map<string,number>();
  const place = (key:string,seen=new Set<string>()):number => {
    if (order.has(key)) return order.get(key)!;
    if (seen.has(key)) return 1;
    seen.add(key);
    const deps = goal.outcomes.find(item=>item.key===key)?.dependencies ?? [];
    const value = 1+Math.max(0,...deps.map(dep=>place(dep,seen)));
    order.set(key,value);return value;
  };
  if (outcomes.length>1) for (const outcome of outcomes) {
    const facts = goal.outcomes.find(item=>item.key===outcome.key)!;
    outcome.order = place(outcome.key);
    outcome.after = facts.dependencies.map(dep=>goal.outcomes.find(item=>item.key===dep)?.ticket?.label ?? titles.get(dep) ?? dep);
  }
  if (outcomes.length>1) outcomes.sort((a,b)=>(a.order??0)-(b.order??0));
  const overrides=(goal.caseOverrides??[]).map(override=>({
    key:override.key,step:{name:'Build as it is',state:'done' as const,at:override.at,note:'You chose to build it as it is described, without more examples.'},
  }));
  for (const outcome of outcomes) {
    outcome.pipeline.unshift(...overrides.filter(item=>item.key===outcome.key).map(item=>item.step));
    const facts = goal.outcomes.find(item=>item.key===outcome.key)!;
    if (facts.dependencies.length) outcome.dependsOn = [...facts.dependencies];
    if (outcome.fault&&outcome.ticket&&!goal.dismissed&&!goal.superseded) outcome.canRetry=true;
    outcome.phase = outcome.step==='Superseded' ? 'not-started' : outcome.state==='delivered' ? 'delivered' : outcome.state==='blocked' ? 'blocked' : outcome.state==='held' ? 'not-started'
      : outcome.state==='queued' ? (facts.dependencies.length ? 'waits-for-ticket' : 'not-started')
      // Running means an AI agent works; Orchestrator triage and ruling review run as activities, not tracked worker views.
      // A ticket waiting for the owner's Re-check or decision waits inside the Factory, on you, not outside it.
      : outcome.state==='waiting' ? (outcome.asks ? 'needs-owner' : outcome.paused ? 'paused' : 'external-wait')
      : outcome.state==='running' ? (facts.workerActive===false&&!/^(Orchestrator triage|Reviewing ruling)/.test(outcome.step) ? 'in-progress' : /^Developer repairing/.test(outcome.step) ? 'repairing' : 'running') : 'stopped';
  }
  // A held ticket names the ticket that actually stopped, through prerequisites that never started either.
  const label = (key:string) => goal.outcomes.find(item=>item.key===key)?.ticket?.label ?? goal.outcomes.find(item=>item.key===key)?.title ?? key;
  const receipts = goal.outcomes.map(item=>({key:item.key,...(item.receipt?.blockedBy?{blockedBy:item.receipt.blockedBy}:{})}));
  for (const outcome of outcomes.filter(item=>item.state==='held')) {
    const roots = blockedRoots(receipts,outcome.key);
    const cancelledPrerequisites=roots.filter(key=>goal.outcomes.find(item=>item.key===key)?.cancelled).map(label);
    // Only cancelled tickets hold it back: the owner chose that, so the owner also says what happens to this one (#1246).
    const onlyCancelled=cancelledPrerequisites.length>0&&cancelledPrerequisites.length===roots.length;
    const names = roots.map(label), cause = roots.map(key=>outcomes.find(item=>item.key===key)?.cause).filter(Boolean).join('; ');
    Object.assign(outcome,{waitsFor:names,step:'Not started: waits for '+names.join(' and '),
      ...(cancelledPrerequisites.length?{cancelledPrerequisites}:{}),
      reason:names.join(' and ')+(roots.length>1?' were':' was')+(onlyCancelled?' cancelled':' stopped')+(cause?' ('+cause+')':'')+', so this ticket never started. Nothing is wrong with it.',
      headline:'Not started: waits for '+names.join(' and ')+', which '+(onlyCancelled?(roots.length>1?'were':'was')+' cancelled':(roots.length>1?'are':'is')+' blocked')+'. Nothing is wrong with this ticket.',
      next:onlyCancelled?`Continue without ${names.join(' and ')}, or dismiss the goal to leave this ticket open.`:`After ${names.join(' and ')} ${names.length===1?'is':'are'} delivered, look for the continuation on the delivered rerun.`});
  }
  const usage = sumCodebaseMemoryUsage(outcomes.flatMap(outcome=>outcome.codebaseMemoryUsage?[outcome.codebaseMemoryUsage]:[]));
  const usageByRole = memoryByRole(outcomes.flatMap(outcome=>Object.entries(outcome.codebaseMemoryUsageByRole??{})));
  const choices = joinChoices(goal.choices,...goal.outcomes.map(outcome=>outcome.choices));
  const base = {...(goal.planDependsOn?.length?{planDependsOn:goal.planDependsOn}:{}),id:goal.id,project:goal.project,projectName:goal.projectName,title:goal.title,target:goal.target,...(goal.asked?{asked:goal.asked}:{}),tickets:goal.tickets,...(goal.supersededBy?{replacedBy:goal.supersededBy}:{}),...(goal.parent?{parent:goal.parent}:{}),
    ...(usage?{codebaseMemoryUsage:usage}:{}),...(usageByRole?{codebaseMemoryUsageByRole:usageByRole}:{}),
    ...(goal.release?{release:goal.release}:{}),
    startedAt:earliest(turnsAt,goal.startedAt),temporal:goal.temporal,outcomes,stale:goal.unavailable||undefined,
    ...(goal.historyMissing?{historyMissing:true}:{}),
    ...(choices.length?{choices}:{}),
    ...(goal.conversation?.length?{conversation:goal.conversation}:{}),...(goal.permission?{permission:goal.permission}:{}),
    ...(goal.workers?.length?{workers:goal.workers}:{}),
    ...(goal.outcomes.length>1?{split:{count:goal.outcomes.length,...(goal.route?{route:goal.route}:{})}}:{})};
  const front = [planningStep(goal),ticketStep(goal),...(outcomes.length===1?[]:overrides.map(item=>({
    ...item.step,note:`${titles.get(item.key)??item.key}. ${item.step.note}`,
  })))];
  if (!goal.admitted) front.push(...remoteCiSteps(goal.ciChecks??[],[],false));
  const rounds = outcomes.reduce((sum,outcome)=>sum+outcome.rounds,0);
  const turn = goal.turns.at(-1);
  const end = turn?.end;
  if(!goal.admitted&&goal.withdrawn){
    const {by,at,why}=goal.withdrawn;
    return {...base,state:'stopped',result:'cancelled',step:'Cancelled',cancelledBy:by,since:at,endedAt:at,rounds:0,
      pipeline:front.map((step,index)=>index===0&&step.state!=='done'||step.state==='current'||step.state==='waiting'?{...step,state:'stopped' as const,end:step.end??at,note:undefined}:step),
      active:false,needsYou:false,actions:[],headline:`Cancelled${calledOffBy(by)}${moment(at,now)}, before any work began. Nothing was built.`+cancelledBecause(why)+
        (goal.tickets.length?` ${goal.tickets.map(ticket=>ticket.label).join(' and ')} is left as it was.`:'')};
  }
  if(!goal.admitted&&goal.waitsForResume&&!goal.dismissed)return {...base,state:'waiting',step:'Waits for crucible resume',rounds:0,pipeline:front,
    active:true,needsYou:false,actions:[],next:'Crucible is paused. This is kept and starts by itself after crucible resume.'};
  const asks=goal.planningQuestion, ask=asks&&{...base,state:'question' as const,planningQuestion:asks,rounds:0,pipeline:front,active:false,actions:planningActions(asks,!!goal.caseOverrideAllowed),revision:goal.revision};
  if(!goal.admitted&&ask&&(asks.cause.kind==='start-failed'||asks.cause.kind==='start-cancelled'))
    return {...ask,step:asks.cause.step,reason:asks.text,needsYou:true};
  if(goal.workerRecovery&&!(goal.pending&&goal.planningClosed)&&(!goal.status||goal.status==='RUNNING'&&!goal.ended)){
    const {reason,command}=goal.workerRecovery;
    return {...base,state:'waiting',...(goal.paused?{paused:true}:{}),step:goal.paused?'Paused. Worker recovery needs attention.':'Worker recovery needs attention',
      since:goal.startedAt,rounds,pipeline:front,active:true,needsYou:true,workerRecoveryNeedsOwner:true,reason,
      next:`Resolve the problem, then run ${command}.`,actions:[],...(aggregateHold?{aggregateHold}:{})};
  }
  if (!goal.admitted) {
    if (ask&&asks.cause.kind==='planner-removed') return {...ask,step:'Left in the removed planner chat',needsYou:false,draft:true,question:asks.text};
    if (goal.pending && goal.planningClosed) return {...base,state:'waiting',step:'Waiting to recover the planning reply',
      endedAt:end,rounds:0,pipeline:front,active:false,needsYou:false,actions:[]};
    if (goal.pending) {
      if (goal.plannerWait) return {...base,state:'waiting',step:capital(providerWaitStep(goal.plannerWait)),since:goal.plannerWait.at,rounds:0,pipeline:front,
        active:true,needsYou:false,...providerWaitWords(goal.plannerWait),actions:[]};
      if (goal.plannerSlot) return {...base,state:'waiting',step:SLOT_WAIT_STEP,since:goal.plannerSlot.since,rounds:0,pipeline:front,active:true,needsYou:false,...slotWaitWords(goal.plannerSlot),actions:[]};
      // A worker could not take it up, so the page never advises to start one for it (#1344).
      if (goal.turnUnissued) return {...base,state:'planning',step:'Planning has not started yet',since:latest(turn?.at),rounds:0,pipeline:front,active:true,needsYou:false,
        turnUnissued:true,next:'Nothing to do. If it still has not started in about 5 minutes, Crucible asks you here to reply again or discard the request.',actions:[]};
      return {...base,state:'planning',step:goal.plannerWaits?plannerWaits:`Orchestrator planning${goal.turns.length>1?` (turn ${goal.turns.length})`:''}`,
        ...(goal.plannerWaits?{next:'Nothing to do; planning begins as soon as the agent has a free place.'}:{}),
        since:latest(turn?.at,goal.plannerStartedAt),rounds:0,pipeline:front,active:true,needsYou:false,tail:goal.planningTail,actions:[]};
    }
    if (ask&&asks.cause.kind==='acceptance'&&!goal.superseded) return {...ask,step:asks.cause.exhausted?'Acceptance needs your decision':'Acceptance needs your reply',
      since:end,needsYou:true,question:asks.text,...(asks.failedAnswers?{reason:`${ANSWER_FAILED} ${failedBecause(asks.failedAnswers.error,asks.failedAnswers.refusals)}`}:{})};
    if (goal.startWait&&!goal.dismissed) return {...base,state:'waiting',step:`Plan settled; waiting on goal ${goal.startWait.goal} to land`,waitsForGoal:goal.startWait.goal,
      since:goal.startWait.since,rounds:0,pipeline:[{...front[0]!,state:'done'},...front.slice(1)],active:false,needsYou:false,draft:true,
      question:`Waiting on goal ${goal.startWait.goal} (${goal.startWait.title}). The start is retried by itself when it is delivered, and the request returns to you if that goal is cancelled or fails.`,
      actions:['cancel'],revision:goal.revision};
    if (goal.ready && goal.starting) return {...base,state:'planning',
      step:goal.deliveryStartUnissued?deliveryNotStartedYet:'Starting delivery: creating tickets',since:end,
      ...(goal.startProblem?{reason:`The last try to start it failed: ${goal.startProblem}`,
        next:'Crucible tries again by itself every 5 minutes. If it still cannot start it, it asks you here.'}
        // A command that was killed leaves no note, so the page says what the wait is for.
        :goal.deliveryStartUnissued?{next:'The command that asked for the start has not finished it. If it stopped, Crucible starts the plan by itself, 5 minutes after it was asked.'}:{}),
      rounds:0,pipeline:[{...front[0]!,state:'done'},goal.deliveryStartUnissued?front[1]!:{...front[1]!,state:'current'},...front.slice(2)],
      active:true,needsYou:false,actions:['cancel']};
    if (ask) {
      const {kind} = asks.cause, hidden = goal.superseded||undefined;
      // It holds its tickets, so a later request for them does not replace it.
      if (kind==='continuation-ready') return {...ask,step:'Dependent tickets ready to start',needsYou:true};
      if (kind==='planning-failed') return {...ask,step:'Planning failed',since:end,pipeline:[{...front[0]!,state:'failed'},...front.slice(1)],needsYou:!hidden,hidden,question:asks.text};
      const live = !hidden && questionAge(end,now)<QUESTION_WINDOW;
      return {...ask,step:kind==='plan-settled'?'Plan settled; waiting for your go':'Waiting for your reply',since:end,needsYou:live,draft:!hidden&&!live||undefined,hidden,question:asks.text};
    }
    if (goal.noWork || goal.settled)
      return {...base,state:'finished',step:goal.noWork?'Closed without work':'Conversation settled',since:end,endedAt:end,rounds:0,pipeline:front,
        active:false,needsYou:false,question:goal.lastReply,actions:goal.settled?['discard']:[],hidden:goal.dismissed||undefined};
    return {...base,state:'unknown',step:'Not started',rounds:0,pipeline:front,active:false,needsYou:false,actions:[],hidden:true};
  }
  // The workflow gives no reason for a ticket that is only next in line: the goal works a few tickets at a time.
  const busy = outcomes.filter(outcome=>['running','waiting'].includes(outcome.state)).map(outcome=>outcome.ticket?.label??outcome.title);
  if (busy.length) for (const outcome of outcomes) if (outcome.state==='queued'&&outcome.step==='Waiting to start')
    outcome.step = `Waiting to start: ${busy.length>1?busy.length+' other tickets go':busy[0]+' goes'} first`;
  const single = outcomes.length===1 ? outcomes[0] : undefined;
  const superseded = outcomes.filter(outcome=>outcome.superseded).length;
  const delivered = outcomes.filter(outcome=>outcome.state==='delivered').length-superseded;
  const completed = delivered+superseded;
  const tally = superseded?`${delivered} delivered, ${superseded} superseded`:`${delivered} of ${outcomes.length} delivered`;
  const over = !!goal.ended || !!goal.status&&goal.status!=='RUNNING';
  const summaryStep:StepView = single ? undefined as never : {name:'Tickets',
    // Red is for a goal that failed; while it runs, one stopped ticket is progress, not a failure.
    state:completed===outcomes.length&&outcomes.length?'done':outcomes.some(outcome=>outcome.state==='blocked')&&!(goal.status==='RUNNING'&&!goal.ended)?'failed':over?'stopped':'current',
    at:goal.startedAt,end:goal.closedAt,note:tally};
  const review = goal.outcomes.map(item=>item.finalReview).find(Boolean);
  const live = !review && goal.aggregateReview ? goal.aggregateReview : undefined;
  const dropped=outcomes.filter(outcome=>outcome.cancelled).length,cancelled=dropped>0;
  // The owner cancelled every ticket that is not delivered: the goal ended as they chose.
  const endedByOwner=cancelled&&dropped+completed===outcomes.length;
  const unavailableReview = !goal.aggregateUnavailable ? undefined
    : endedByOwner&&goal.aggregateUnavailable.startsWith(undeliveredOutcomes) ? `No final review, because ${dropped===1?'a ticket was':dropped+' tickets were'} cancelled.`
    : finalReviewCouldNotRun(goal.aggregateUnavailable);
  // The review of what is left after a cancelled ticket counts too, once it says what is wrong.
  const aggregateRejected = (!cancelled||!!goal.aggregateContractCoverage||goal.aggregatePassed===false&&!!goal.aggregateFindings?.length)&&!unavailableReview&&goal.status==='COMPLETED'&&(goal.aggregatePassed??goal.aggregateReview?.pass)===false;
  const missingReview = !cancelled&&outcomes.length>1&&goal.status==='COMPLETED'&&goal.aggregatePassed!==true&&!aggregateRejected&&
    outcomes.every(outcome=>outcome.state!=='blocked')
    ? unavailableReview??finalReviewCouldNotRun('The final review returned no usable verdict.') : undefined;
  const aggregateWaiting = !!aggregateHold&&aggregateHold.cause.kind!=='joint-publication' || outcomes.some(outcome=>outcome.asks?.cause.kind==='final-review');
  const reviewFindings = missingReview ? [missingReview] : aggregateRejected ? goal.aggregateFindings : undefined;
  const rejection = aggregateRejected ? [reviewFindings?.[0],review?.verdict?.pass===false?review.verdict.points[0]:undefined,
    goal.aggregateReview?.summary].map(plain).find(Boolean) : undefined;
  const reviewFailure = missingReview??(aggregateRejected?rejection??'The final review rejected the goal.':undefined);
  const coverageNote = [reviewFailure,goal.aggregateContractCoverage].filter(Boolean).join(' · ');
  const reviewStep:StepView[] = single ? [] : [{name:'Final review',id:'final-review',
    state:reviewFailure?'failed':unavailableReview?'todo':aggregateWaiting?'waiting':review?.verdict ? (review.verdict.pass?'done':'failed') : review||live&&!live.end ? 'current'
      : live?.pass===false?'failed':goal.aggregatePassed===true||live?.pass===true?'done':summaryStep.state==='done'&&goal.status==='RUNNING'?'current':'todo',
    at:review?.at??live?.at,end:review?.end??live?.end??(reviewFailure||unavailableReview?goal.closedAt:undefined),
    note:unavailableReview??(coverageNote||(aggregateWaiting?goal.aggregateHold?.reason??'waiting for evidence':goal.aggregatePassed===true?'whole goal passed':
      review?.verdict ? (review.verdict.pass?'whole goal passed':'whole goal rejected')
      : live?.pass!==undefined?(live.pass?'whole goal passed':live.summary||'whole goal rejected'):live?'the Verifier reviews all tickets together':'whole goal, after the last ticket')),
    ...(reviewFindings?.length?{findings:reviewFindings}:{}),
    ...(review?.verdict?{verdict:goal.aggregateConformance?.length?{...review.verdict,
      followUps:[...review.verdict.followUps.filter(item=>!item.startsWith('Conformance (')),...goal.aggregateConformance]}:review.verdict}:{})}];
  // A run that ended took its unfinished final review with it.
  if(over&&reviewStep[0]?.state==='current')Object.assign(reviewStep[0],{state:'stopped',end:reviewStep[0].end??goal.closedAt});
  const finalReview:GoalView['finalReview'] = !single && goal.aggregateReview ? {
    state:aggregateWaiting?'waiting':!goal.aggregateReview.end?'running':goal.aggregateReview.pass===undefined?'unavailable':goal.aggregateReview.pass?'passed':'rejected',at:goal.aggregateReview.at,
    ...(goal.aggregateReview.end?{end:goal.aggregateReview.end}:{}),...(goal.aggregateReview.summary?{summary:goal.aggregateReview.summary}:{}),
    ...(goal.aggregateReview.sendsBack?{sendsBack:goal.outcomes.find(item=>item.key===goal.aggregateReview!.sendsBack)?.ticket?.label??goal.aggregateReview.sendsBack}:{})} : undefined;
  const pipeline = single ? [...front,...single.pipeline] : [...front,summaryStep,...reviewStep];
  const ended = goal.closedAt;
  if (goal.status==='RUNNING' && !goal.ended) {
    const live = outcomes.filter(outcome=>outcome.state==='running');
    const waiting = outcomes.filter(outcome=>outcome.state==='waiting');
    const blocked = outcomes.filter(outcome=>outcome.state==='blocked');
    const lead = single ?? live[0] ?? waiting[0] ?? outcomes.find(outcome=>outcome.state==='queued');
    const named = (outcome:OutcomeView) => (outcome.ticket?.label ?? outcome.title)+': '+outcome.step[0]!.toLowerCase()+outcome.step.slice(1);
    const owed = waiting.find(outcome=>outcome.phase==='needs-owner');
    // The review of a goal whose tickets are all delivered belongs to no ticket.
    const reviewWait = !lead && !goal.paused && finalReview?.state==='running' ? goal.aggregateReview?.wait : undefined, own = reviewWait&&providerWaitWords(reviewWait);
    const step = reviewWait ? finalReviewWait(reviewWait) : aggregateHold?.cause.kind==='joint-publication'?'Publication waiting for Re-check':
      goal.aggregateHold?'Final review waiting for Re-check':single ? single.step : owed ? owed.step : live.length ? live.map(named).join(' · ')
      : waiting[0]?.step ?? lead?.step ?? (outcomes.length>1&&completed>0&&completed+dropped===outcomes.length?FINAL_REVIEW_STEP:'Starting');
    const since = single?.since ?? latest(...live.map(outcome=>outcome.since)) ?? finalReview?.at ?? goal.startedAt;
    // Running only while a ticket is worked; queued or held tickets alone make the goal wait (#677).
    const idle = outcomes.some(outcome=>outcome.state==='queued'||outcome.state==='held');
    const state:GoalState = goal.aggregateHold||reviewWait||!live.length && (waiting.length||idle) ? 'waiting' : 'running';
    // A worker waiting on the owner needs them even while other tickets keep running.
    const asking = owed ?? waiting.find(outcome=>outcome.approval||outcome.ciEnded||outcome.terminalPrompt);
    const attention = blocked[0] ?? asking ?? (state==='waiting' ? waiting.find(outcome=>outcome.phase!=='paused'&&
      !outcome.resumingAfterHold&&!outcome.wait) : undefined);
    const explain = attention ?? (state==='waiting' ? waiting.find(outcome=>outcome.pausing&&outcome.pausing!=='Crucible') ?? waiting[0] : undefined);
    const approval = outcomes.find(outcome=>outcome.approval)?.approval;
    // Words to type stand here only while the request works: under a wait or a question they read like the answer that is wanted.
    const planning = pipeline[0]!;
    if (goal.selfStarted && state==='running' && !attention && !waiting.length && !goal.paused) pipeline[0] = {...planning,note:planning.note+' '+stopWords(goal.title)};
    const worker = [...live,...waiting].some(outcome=>/^(Developer|Verifier)/.test(outcome.step)) || !!approval?.declineOnly;
    const control:Action[] = goal.paused ? ['resume','cancel'] : [...(approval&&!approval.answered?approval.declineOnly?['decline' as const]:['approve' as const,'decline' as const]:[]),
      ...(againAnswer(owed?.asks)||againAnswer(aggregateHold)?['recheck' as const]:[]),'pause','cancel',...(worker?['open' as const]:[])];
    const asks = goal.superseded||goal.dismissed ? undefined : goal.planningQuestion;
    if(asks)control.push(...planningActions(asks));
    const said = goal.aggregateHold||reviewWait ? undefined : single ?? owed ?? (live.length ? undefined : waiting[0]);
    return {...base,state:goal.paused?'waiting':state,...(said?.paused?{paused:true as const}:{}),...(single?.fault?{fault:true as const}:{}),step,since,rounds,pipeline,active:true,needsYou:!!attention||!!goal.aggregateHold,...(finalReview?{finalReview}:{}),
      ...(aggregateHold?{aggregateHold}:{}),
      ...(owed&&againAnswer(owed.asks)?{recheck:owed.key}:{}),...(asks?{planningQuestion:asks}:{}),
      reason:explain?.reason??own?.reason,next:explain?.next??(goal.paused?pausedNext(goal.pause,single?.ticket?.label):own?.next),wait:own?.wait,tail:single?.tail,actions:control,...(approval&&!goal.paused?{approval}:{})};
  }
  if (goal.status==='RUNNING') return {...base,state:'unknown',step:'Run ended; refreshing',rounds,pipeline,active:false,needsYou:false,actions:[]};
  if (goal.status==='COMPLETED') {
    if(superseded&&superseded===outcomes.length)return {...base,state:'finished',result:'superseded',step:'Superseded',since:ended,endedAt:ended,
      rounds,pipeline:single?pipeline:[...front,summaryStep],active:false,needsYou:false,actions:[],headline:single?.headline??'The owner confirmed replacements for all tickets.'};
    const blocked = outcomes.filter(outcome=>outcome.state==='blocked');
    const inWindow = !valid(ended) || now-Date.parse(ended)<BLOCKED_WINDOW;
    const leftOut = goal.dependentContinuation?.without?.length&&goal.dependentContinuation.source.id===goal.id&&!goal.dismissed&&inWindow
      ?goal.dependentContinuation:undefined;
    // Once the blocked ticket runs again elsewhere, only the tickets that waited for a cancelled one are left to decide.
    if (blocked.length&&!(goal.superseded&&leftOut)) {
      const fresh = !goal.superseded && !goal.dismissed && inWindow;
      const first = blocked[0]!;
      // The goal names the ticket that stopped and, separately, the tickets that never started because of it.
      const at = blocked.map(item=>item.ticket?.label??item.title).join(' and ');
      const held = outcomes.filter(outcome=>outcome.state==='held').map(item=>item.ticket?.label??item.title);
      const line = single ? first.headline : 'Blocked at '+at+(blocked.length===1&&first.cause?' ('+first.cause+')':'')+'.'+
        (held.length?' '+held.join(' and ')+' did not start.':'');
      return {...base,state:'blocked',result:'blocked',...(single?.fault?{fault:true as const}:{}),step:single?first.step:'Blocked at '+at,since:ended,endedAt:ended,rounds,pipeline,
        active:false,needsYou:fresh,reason:single?first.reason:line,next:goal.superseded?'A later run took over this ticket.':first.next,headline:line,
        actions:fresh?[...(boundTickets(goal).length?['retry' as const]:[]),...(leftOut?['continue-dependants' as const]:[]),'dismiss']:[],
        ...(leftOut?{dependentContinuation:leftOut}:{})};
    }
    // Only a cancelled ticket holds these back. Nothing failed, but the owner has not said what happens to them (#1246).
    const stranded = outcomes.filter(outcome=>outcome.state==='held'&&outcome.cancelledPrerequisites?.length===outcome.waitsFor?.length);
    if (stranded.length) {
      const problem=goal.dependentContinuationProblem,fresh=!goal.dismissed&&inWindow&&(!!leftOut||!goal.superseded);
      const names=(items:string[])=>[...new Set(items)].join(' and '),waiting=stranded.map(item=>item.ticket?.label??item.title);
      const gone=stranded.flatMap(item=>item.cancelledPrerequisites!);
      const line=`${names(waiting)} did not start: ${waiting.length>1?'they wait':'it waits'} for ${names(gone)}, which ${new Set(gone).size>1?'were':'was'} cancelled.`+(problem?' '+problem:'');
      return {...base,state:'blocked',result:'blocked',stopped:'prerequisite-cancelled',step:'Waits for a cancelled ticket',since:ended,endedAt:ended,rounds,pipeline,
        active:false,needsYou:fresh,reason:line,headline:line,...(fresh?{next:stranded[0]!.next}:{}),
        actions:fresh?[...(leftOut?['continue-dependants' as const]:[]),'dismiss']:[],...(fresh&&leftOut?{dependentContinuation:leftOut}:{})};
    }
    if (reviewFailure) {
      const fresh = !goal.superseded && !goal.dismissed && inWindow;
      const deliveredLine = delivered>1&&delivered===outcomes.length ? `All ${delivered} tickets were delivered. ` : '';
      const line = deliveredLine+(aggregateRejected?'The final review of the whole goal did not pass: '+(rejection??'no reason was recorded'):reviewFailure);
      return {...base,state:'blocked',result:'blocked',stopped:'final-review',step:'Final review blocked',since:ended,endedAt:ended,rounds,
        pipeline:fresh?pipeline.map(step=>step===front[1]?{...step,note:undefined}:step):pipeline,
        active:false,needsYou:fresh,reason:line,headline:line,actions:fresh?['dismiss']:[]};
    }
    // What was not cancelled was delivered and passed the final review: finished, not stopped. The result stays `completed`: a plan that
    // waits for this goal may need the cancelled ticket, so it must not count as landed.
    if(endedByOwner&&completed&&!unavailableReview&&(goal.aggregatePassed===true||live?.pass===true||review?.verdict?.pass===true)){
      const gone=outcomes.filter(outcome=>outcome.cancelled),actors=new Set(gone.map(outcome=>outcome.cancelledBy));
      const [actor]=actors,time=moment(latest(...gone.map(outcome=>outcome.cancelledAt)),now);
      const counts=[`${delivered} delivered`,...(superseded?[`${superseded} superseded`]:[]),`${dropped} cancelled`].join(', ');
      const step=`Finished: ${counts}${actors.size===1?calledOffBy(actor):''}${time}`;
      Object.assign(summaryStep,{state:'done',note:counts});
      return {...base,state:'delivered',result:'completed',step,since:ended,endedAt:ended,rounds,pipeline,active:false,needsYou:false,actions:[],headline:step+'.',
        ...(goal.dependentContinuationProblem?{reason:goal.dependentContinuationProblem}:{})};
    }
    if(endedByOwner)return {...base,state:'stopped',result:completed?'completed':'cancelled',step:completed?`${tally}, ${dropped} cancelled`:'Cancelled',since:ended,endedAt:ended,rounds,pipeline,...(single?.headline?{headline:single.headline}:{}),
      active:false,needsYou:false,actions:[],...(goal.dependentContinuationProblem?{reason:goal.dependentContinuationProblem}:{})};
    const report = outcomes.length>0&&outcomes.every(outcome=>outcome.step==='Report ready');
    if (report||!outcomes.length||completed<outcomes.length) return {...base,state:report?'finished':'stopped',result:'completed',step:report?'Report ready':'Delivery not confirmed',since:ended,endedAt:ended,rounds,pipeline,
      active:false,needsYou:false,actions:[],...(goal.dependentContinuationProblem?{reason:goal.dependentContinuationProblem}:{})};
    const deliveryNote = [outcomes.length<=1?unavailableReview:undefined,goal.dependentContinuationProblem].filter(Boolean).join(' ');
    const continuation=goal.dependentContinuation;
    if(deliveryNote && single?.headline)single.headline += ' '+deliveryNote;
    return {...base,state:'delivered',result:'delivered',step:single?.step==='Delivered (not verified)'||single?.step==='Already satisfied'?single.step:'Delivered',since:ended,endedAt:ended,rounds,pipeline,active:false,
      needsYou:!!continuation,actions:continuation?['continue-dependants']:[],...(continuation?{dependentContinuation:continuation}:{}),
      ...(deliveryNote?{reason:deliveryNote}:{}),
      ...(single?.headline?{headline:single.headline}:outcomes.length>1?{headline:superseded?tally+'.':'Delivered: all '+outcomes.length+' tickets'+(rounds?' after '+plural(rounds,'repair round'):'')+'.'}:{})};
  }
  if (goal.status) {
    const stopped:Record<string,[GoalResult,string]> = {CANCELLED:['cancelled','Cancelled'],TERMINATED:['terminated','Terminated'],
      FAILED:['failed','Run failed'],TIMED_OUT:['timed-out','Run timed out']};
    const [result,step]=stopped[goal.status]??[undefined,goal.status];
    return {...base,state:'stopped',result,step,since:ended,endedAt:ended,rounds,pipeline,active:false,needsYou:false,actions:[],...(goal.failure?{reason:'The run failed: '+goal.failure}:{}),...(single?.cancelled&&single.headline?{headline:single.headline}:{})};
  }
  // An admitted goal with no readable workflow is unknown, never 'Starting', and says why it could not be read.
  const unreadable = goal.unavailable || goal.unavailableReason;
  return {...base,state:'unknown',step:goal.unread?'Reading its status':unreadable?'Status unavailable':'Starting',rounds,pipeline,active:!!goal.unread,needsYou:false,actions:[],
    ...(unreadable?{reason:goal.unavailableReason??'The workflow status could not be read.'}:{})};
}

/** Opens the reason of an acceptance question whose last answer ended in a failed planning turn; the whole error follows it. */
/** The planner's own answer missed its form each time it was corrected. */
const plannerIncomplete = ({count}:{count:number}) => `The planner's own answer was incomplete ${count===3?'three':count} times. That is no fault of yours.`;
const failedBecause = (error:string,refusals?:{count:number}) => refusals?plannerIncomplete(refusals):error;
const ANSWER_FAILED = 'The planning turn after the last answer failed, so the question is still open.';
const plain = (text:string|undefined) => plainLine(text??'');
/** The first sentence, without a leading "Blocked:" or "Blocked after N repair rounds:" the need's kind already says. */
function sentence(text:string|undefined, limit=200):string {
  const value = plain(text).replace(/^Blocked( after \d+ repair rounds?)?: /,'');
  // "1. Confirm the draft 2. Name the file": the number belongs to its sentence, which ends before the next one (#1197).
  const [,number='',rest=''] = /^(\d+[.)]\s+)?(.*)$/.exec(value)!;
  const body = number ? rest.split(new RegExp(`\\s+(?=${parseInt(number)+1}[.)]\\s+[A-Z])`))[0]! : rest;
  const first = number+(/^(.+?[.!?])(?=\s+[A-Z(#]|$)/.exec(body)?.[1] ?? body);
  const clipped = clip(capital(first),limit);
  return /[.!?…:]$/.test(clipped) || !clipped ? clipped : clipped+".";
}
/** The Orchestrator names its route by the method it runs; the owner reads what happens. Unknown names stay as they are. */
const ROUTES:Record<string,string>={'diagnosing-bugs':'reproduce it and find the cause','grill-with-docs':'settle the open questions with you',
  grilling:'settle the open questions with you',wayfinder:'list the decisions that are still open',research:'look up the missing facts',
  prototype:'try it in a throwaway prototype',investigation:'look at the environment where it happens','codebase-design':'design the module',
  'improve-codebase-architecture':'look through the code structure',architecture:'agree on the architecture'};
function plannerAsks(question:string|undefined):string {
  // What it found comes first, and what it asks can stand a few sentences later.
  // A question that stands alone needs no number.
  const whole=sentence(question,220),first=/(?:^|\s)2[.)]\s/.test(question??'')?whole:whole.replace(/^1[.)]\s+/,''),asked=/(?:^|[.!?]\s+)((?:[^.!?]|[.!?](?!\s))*\?)(?=\s|$)/.exec(plain(question))?.[1];
  return 'The Orchestrator asks: '+(!asked||first.includes(asked)||first.endsWith('…')?first:first.replace(/^\d+[.)]\s+/,'')+' '+clip(asked,220));
}
const discarding='Drops this request. Nothing is built.';
const REPLIES:Record<OfferedReply|'plan-again',{label:string;text:string;why:string}> = {
  proceed:{label:'Proceed',text:'proceed',why:'Does that first, then the work.'},
  'plan-again':{label:'Plan it again',text:'Plan it again.',why:'Plans the same request once more. Nothing you wrote is lost.'},
  'as-recommended':{label:'Accept all',text:'Yes to all questions, as recommended.',why:'Answers every question as the Orchestrator recommends.'},
  skip:{label:'Skip route',text:'skip',why:'Goes straight to the work, without that step.'}};
/** The primary first, then alternatives, then a question about it, then the rare ones behind More. */
/** A re-check repeats what stopped: the checks, a merge or a lost review (#1171). */
/** Also what `crucible recheck` does for such a hold. */
const goOnWhy = (condition?:string) => (condition?`Choose this once it is true: ${condition}${/[.!?]$/.test(condition)?'':'.'}`
  :'First put in place what is missing, for example install the program or start the service.')+' Then the same work continues, and what the ticket asks for stays the same.';
const recheckWhy = 'Repeats only the step that stopped, on the same work. Nothing is rebuilt.';
const ownWords = 'Or say in your own words what may change, or cancel the ticket.';
/** The file a change has to break to do what the ticket asks, as the recorded reason names it. */
const fileBeyond = (owed:OutcomeView) => [owed.reason,...(owed.asks?.findings??[])].flatMap(text=>/\b(?:also|would|necessarily) breaks?\s+`?([\w@./\\-]+\.\w+)/.exec(text??'')?.[1]??[])[0];
const ordered = (list:(Suggestion|false|undefined)[]):Suggestion[] => {
  const kept = list.filter((item):item is Suggestion=>!!item);
  const rank = (item:Suggestion) => item.primary ? 0 : item.rare ? 3 : /^Ask (?:the Orchestrator|about it)$/.test(item.label) ? 2 : 1;
  return kept.map((item,index)=>({item,index})).sort((a,b)=>rank(a.item)-rank(b.item)||a.index-b.index).map(entry=>entry.item);
};

const ended = (text:string) => /[.!?…]$/.test(text)?text:text+'.';

/** What a goal waits for and how the owner resolves it, derived from its state; undefined for work that needs nobody. */
export function needOf(goal:GoalView,selected?:OutcomeView):Need|undefined {
  const need = describeNeed(goal,selected);
  return need && {attention:goal.needsYou,...need};
}

/** The page's action for each way to answer a planning question. Not now is said to a superagent. */
const PLANNING_ACTIONS:Record<PlanningAnswer['way'],Action|undefined> = {words:'reply',start:'start','start-again':'retry','build-as-is':'dispatch-as-is','not-now':undefined,discard:'discard'};
function planningActions(asks:PlanningQuestion,buildAsIs=true):Action[] {
  return [...new Set(planningAnswers(asks).filter(({way})=>way!=='build-as-is'||buildAsIs).flatMap(({way})=>PLANNING_ACTIONS[way]??[]))];
}

/** What a request asks before or beside its work. Every way out comes from the list of answers that its record takes. */
function planningNeed(goal:GoalView,asks:PlanningQuestion,named:string):Need {
  const {cause,text}=asks, replies = cause.kind==='planner-question'&&cause.replies.length>0, asTicket = cause.kind==='acceptance'&&cause.ticket;
  const suggest = (answer:PlanningAnswer):Suggestion|false => {
    switch(answer.way) {
      case 'start': return {label:'Start delivery',action:'start',primary:true,why:'Files the tickets and starts the work as planned.'};
      case 'start-again': return {label:'Run again',action:'retry',primary:true,why:'Starts the same plan again.'};
      case 'build-as-is': return goal.actions.includes('dispatch-as-is')&&{label:asTicket?'Build it as the ticket says':'Build it as described',action:'dispatch-as-is',
        why:`Starts the work. What ${asTicket?'the ticket':'your request'} says decides when it is done.`,...(asTicket?{primary:true as const}:{})};
      case 'not-now': return {label:'Not now',action:'compose',answer:'not-now',why:'Say so, and your superagent keeps the plan under Drafts. Nothing starts until you order it.',text:`Not now: keep the plan for ${named} for later.`};
      case 'discard': return {label:'Discard',action:'discard',...(takesPlanning(asks,'start-again')?{}:{rare:true as const}),why:discarding};
      case 'words':
        if (answer.reply) return {...REPLIES[answer.reply],action:'reply',...(answer.reply==='plan-again'||cause.kind==='planner-question'&&answer.reply===cause.replies[0]?{primary:true as const}:{}),
          // Only a suggested route comes before the work.
          ...(answer.reply==='proceed'&&!(cause.kind==='planner-question'&&cause.route)?{why:'Starts the work as described.'}:{})};
        if (cause.kind==='acceptance'&&!cause.ambiguity) return {label:'Say what must be true when it is done',action:'answer',why:`For example: ${cause.example??'which result one input gives.'}`,...(asTicket?{}:{primary:true as const})};
        return {label:'Answer',action:'answer',...(cause.kind==='planner-question'&&!replies||cause.kind==='acceptance'&&!asTicket?{primary:true as const}:{}),
          why:cause.kind==='plan-settled'?'Change the plan before it starts.':cause.kind!=='planning-failed'?'Give your own reply.':
            cause.refusals?'Add something the planner should know, and it plans again.':'Give your own reply, and it plans again.'};
    }
  };
  const suggestions = ordered(planningAnswers(asks).map(suggest));
  switch(cause.kind) {
    case 'start-failed': case 'start-cancelled': return {kind:'crucible-fault',summary:`${cause.step}. ${text}`,suggestions};
    // Its start is offered like that of a delivery's dependants. Discard belongs to the planning question.
    case 'continuation-ready': return {kind:'dependent-continuation',wait:{kind:'dependants-ready'},summary:text,suggestions};
    case 'plan-settled': return {kind:'question',question:text,summary:settledPlan,suggestions};
    case 'planning-failed': {
      const summary = cause.refusals?`${plannerIncomplete(cause.refusals)} Say “plan it again”, or discard the request.`:'Planning failed.';
      return {kind:'question',question:cause.refusals?summary:text,summary,...(cause.refusals?.errors?{plannerErrors:cause.refusals.errors}:{}),suggestions};
    }
    case 'planner-removed': case 'planner-question': case 'acceptance': {
      const failed = asks.failedAnswers, route = cause.kind==='planner-question'?cause.route:undefined, does = route&&ROUTES[route.name];
      return {kind:'question',question:text,summary:(failed?`${ANSWER_FAILED} ${sentence(failedBecause(failed.error,failed.refusals))} `:'')+
        (does?`The Orchestrator suggests to ${does} first: ${sentence(route!.reason,220)}`:plannerAsks(text)),...(failed||does?{}:{asksOnly:true as const}),suggestions};
    }
  }
}

function describeNeed(goal:GoalView,selected?:OutcomeView):Need|undefined {
  const label = (outcome?:OutcomeView) => outcome?.ticket?.label;
  const named = (outcome?:OutcomeView) => [label(outcome),outcome?.title ?? goal.title].filter(Boolean).join(' ');
  // While the goal waits, the chat answers from the ticket's own evidence. A new request would start without it, and settle nothing here (portal fault 143).
  const ask = (text:string):Suggestion => goal.active
    ?{label:'Ask about it',action:'compose',why:'Your superagent chat reads the failures, findings and commits recorded here and answers you. The ticket goes on waiting until you decide.',text:`Question about ${text}`}
    :{label:'Ask the Orchestrator',action:'compose',why:'It looks into this case first, as a new request. Nothing is decided by that.',text};
  const over = goal.actions.includes('dismiss') ? {ended:true as const} : {};
  const dismiss = (why:string) => goal.actions.includes('dismiss')&&{label:'Dismiss',action:'dismiss' as const,rare:true as const,why};
  if(goal.planningQuestion&&(goal.state==='question'))return selected?undefined:planningNeed(goal,goal.planningQuestion,named());
  const leftOut=goal.dependentContinuation?.without&&goal.dependentContinuation.source.id===goal.id?goal.dependentContinuation:undefined;
  const runWithout:Suggestion|undefined=leftOut&&{label:`Continue without ${leftOut.without!.join(' and ')}`,action:'continue-dependants',
    why:`Starts ${leftOut.tickets.map(item=>item.label).join(' and ')} with the original ${leftOut.count===1?'brief':'briefs'}, built without the cancelled work.`};
  if (goal.stopped==='prerequisite-cancelled'&&(!selected||selected.state==='held')) {
    if(!goal.needsYou)return;
    const summary=goal.headline!;
    return {kind:'blocked',wait:{kind:'prerequisite-cancelled',...over,...(runWithout?{goOn:true}:{})},...(leftOut?{id:leftOut.id}:{}),summary,suggestions:ordered([runWithout&&{...runWithout,primary:true},
      runWithout?ask(summary):{...ask(summary),primary:true},
      dismiss('Leaves the tickets open and stops showing them here.')])};
  }
  if (!selected && goal.dependentContinuation && !leftOut) {
    const tickets=plural(goal.dependentContinuation.count,'dependent ticket');
    return {kind:'dependent-continuation',wait:{kind:'dependants-ready'},id:goal.dependentContinuation.id,summary:`${goal.tickets[0]?.label??goal.title} was delivered.`,
      suggestions:[{label:`Continue ${tickets}`,action:'continue-dependants',primary:true,why:'Starts delivery with the original briefs and order'+
        (goal.dependentContinuation.without?`, without ${goal.dependentContinuation.without.join(' and ')}, which was cancelled`:'')+'.'}]};
  }
  const owed = selected??goal.outcomes.find(outcome=>outcome.phase==='needs-owner');
  const wholeGoalReview = selected?undefined:goal.aggregateHold;
  const reviewOutcome = wholeGoalReview?undefined:owed;
  // What the ticket or the goal asks. Its wording is for the owner; every way out below comes from its fields.
  const asks = owed?.asks, cause = asks?.cause, again = againAnswer(asks);
  const review = wholeGoalReview??(asks&&cause?.kind==='final-review'?{...asks,reason:owed.reason??asks.reason}:undefined);
  const reviewWait = review&&{...review,resumeCondition:reviewCondition(review)!};
  // A reviewer pass that lacks only its evidence arrays offers its answer here, beside Re-check, with the whole reason: the fields and the run (#61).
  const accepts=reviewWait?.ask?.suggestions.filter(item=>item.acceptFinalReview)??[];
  const acceptAnswers=accepts.map(item=>({label:item.label,action:'amend' as const,...(reviewOutcome?{outcome:reviewOutcome.key}:{}),hold:reviewWait?.id,answer:item.id,text:item.amendment,
    why:item.consequence,...(item.recommended?{primary:true as const}:{})}));
  if (reviewWait) return {kind:'re-check',id:reviewWait.id,...(reviewOutcome?{ticket:label(reviewOutcome),outcome:reviewOutcome.key}:{}),
    summary:accepts.length?`${clip(plain(reviewWait.reason),650)} ${sentence(reviewWait.resumeCondition,300)}`
      :`${sentence(reviewWait.reason)} ${sentence(reviewWait.resumeCondition)}`,
    suggestions:ordered([...acceptAnswers,goal.actions.includes('recheck')&&!!againAnswer(reviewWait)&&{label:'Re-check',action:'recheck',outcome:reviewOutcome?.key,
      hold:reviewWait.id,primary:true as const,why:reviewWait.cause.kind==='joint-publication'?plain(reviewWait.resumeCondition):'Runs the final review again and collects new evidence for it.'},
      ask(`${named(reviewOutcome)}. ${plain(reviewWait.reason)} ${plain(reviewWait.resumeCondition)}`)])};
  const about = owed&&{...(asks?.id?{id:asks.id}:{}),ticket:label(owed),outcome:owed.key};
  const it = label(owed)??owed?.title;
  const decide = (why=ownWords,matter=owed?.reason):Suggestion => ({label:'Decide',action:'compose',why,text:`Decide for ${named(owed)}: ${plain(matter)}`});
  // The way that can work when no change in the ticket can: say who does what, and what brings the ticket on afterwards.
  const fixOutside = (afterwards:string) => ({label:`I repair it myself, then ${afterwards}`,outcome:owed?.key,hold:asks?.id,...(repair?{}:{primary:true as const}),
    why:`${asks?.outside} Choose this once it is done. More repairs of this ticket can't help before that.`});
  // Where the target branch itself fails, Crucible can repair it as a request of its own.
  const repair = asks?.outside&&asks.inRepository&&`Let Crucible repair ${goal.target} first`, say = repair?{say:repair.replace(/^L/,'l')}:{};
  const crucibleRepairs:Suggestion|false = !!repair&&{label:repair,action:'compose',primary:true,text:`${repair}, then go on with ${named(owed)}: ${asks!.outside}`,
    request:`Repair on ${goal.target}: ${asks!.outside}\n\nThis is a ticket of its own. ${named(owed)} waits for it, and its work is not part of this request.`,
    why:`${asks!.outside} Your superagent sends that as a request of its own. Once it is delivered, it lets this ticket go on.`};
  const askOwed = (what='',then='') => ask(`${named(owed)}${what}: ${plain(owed?.reason)}${then}`);
  const recheckHold = (why=recheckWhy) => ({label:'Re-check',action:'recheck' as const,outcome:owed?.key,hold:asks?.id,why});
  // A finding that asks something is what the owner has to answer, so it leads.
  const recorded = asks?.findings?.map(line=>plain(readableFinding(line))), posed = recorded?.find(line=>/\?(?:\s|$)/.test(line));
  const holdFindings = recorded&&[...new Set([...(posed?[posed]:[]),...recorded])].slice(0,2).map(line=>clip(line,600));
  const allowFile = (outcome:OutcomeView,file:string,primary?:boolean):Suggestion => ({label:'Allow the change of '+file,action:'compose',...(primary?{primary:true}:{}),
    why:'The work may then change that file where what the ticket asks for makes it necessary, and nothing else in it.',
    text:`Decide for ${named(outcome)}: ${file} may be changed too, only where what the ticket asks for makes it necessary. Everything else stays as agreed.`});
  const findingClass = asks?.class ? ` The Verifier's objection: ${clip(asks.class.replace(/^recorded invariant\b/,'project rule').replace(/\s*\(Verifier findings?[^)]*\)$/,''),140)}.` : '';
  const asked = selected ? selected.approval : goal.approval;
  if (asked) {
    // The line never shows a clipped command nor approves blind: Review opens the exact request, and Approve sits after it.
    const requester = selected??goal.outcomes.find(outcome=>outcome.approval?.invocation===asked.invocation &&
      outcome.approval.thread===asked.thread && outcome.approval.requestId===asked.requestId);
    const asking = requester && (label(requester) ?? requester.title);
    const what = asked.command ? 'to run a command' : asked.scopes ? 'for more permissions' : 'for approval';
    return {kind:'approval',wait:{kind:'worker-approval',...(asked.declineOnly||asked.truncated?{declineOnly:true}:{})},id:JSON.stringify([asked.invocation,asked.thread,asked.requestId]),answered:!!asked.answered,
      summary:asked.role+(asking?' on '+asking:'')+' asks '+what+'.',ticket:label(requester),outcome:requester?.key,
      suggestions:asked.answered?[]:ordered([{label:'Review',action:'review',primary:true,why:asked.declineOnly||asked.truncated
          ?'Shows the request; decline it in your superagent chat.':'Shows the exact command, its directory and permissions; then approve or decline it in your superagent chat.'},
        goal.actions.includes('open')&&{label:'Open terminal',action:'open',why:'Answer it in the worker terminal.'}])};
  }
  const prompted = (selected?[selected]:goal.outcomes).find(outcome=>outcome.terminalPrompt);
  if (prompted && goal.needsYou) return {kind:'approval',wait:{kind:'worker-prompt'},summary:sentence(prompted.reason),ticket:label(prompted),outcome:prompted.key,
    suggestions:ordered([goal.actions.includes('open')?{label:'Open terminal',action:'open',primary:true,why:'Answer the prompt where the worker shows it.'}
      :{...ask(`${named(prompted)} waits at a terminal prompt: ${plain(prompted.reason)}`),primary:true}])};
  const question = asks?.ask;
  if (owed && asks && question) {
    // The Orchestrator already looked: one question, and its answers as buttons; the chosen one is applied as the amendment.
    // Each button names the question and its answer; the line under it is the exact amendment it applies.
    const failure=question.failedAnswer;
    const failedDecision=failure&&question.suggestions.find(item=>item.id===failure.id)?.decision?.kind;
    const failedRuling=failedDecision==='rule',failedNarrowing=failedDecision==='narrow';
    const canRecheck=asks.kind==='recheck'&&!!again, outside=!failure&&!!asks.outside;
    const answers = question.suggestions.flatMap(item=>{
      // Going on with the repairs can't pass while the cause lies outside the ticket.
      const goesOn=outside&&!item.decision&&!item.revoke&&!item.acceptFinalReview&&!item.rerunReview;
      if(goesOn&&canRecheck)return [];
      if(goesOn)return [{...fixOutside('go on'),action:'amend' as const,answer:item.id,text:item.amendment}];
      const retry=item.id===failure?.id;
      const primary=failure?retry:item.recommended&&!outside;
      const label=retry?(failedRuling?'Retry ruling':failedNarrowing?'Retry filing follow-up':'Retry split'):item.label;
      const why=retry?(failedRuling?'Tries to record the ruling again.':'Tries to file the remainder ticket again.')
        :item.consequence+(primary&&item.why?' '+item.why:'');
      return [{label,action:'amend' as const,outcome:owed.key,hold:asks?.id,answer:item.id,
        text:item.revoke?`Revokes decision ${item.revoke}.`:item.amendment,
        why,
        ...(primary?{primary:true as const}:{})}];
    });
    const recheck=canRecheck&&(outside?{...fixOutside('Re-check'),action:'recheck' as const}
      :recheckHold());
    const kind=asks.kind==='recheck'?'re-check':asks.kind==='replan'?'re-planning':'owner-decision';
    const checkReason=owed.reason&&(recheck||owed.reason.includes(sameBefore))?{recheckReason:owed.reason}:{};
    if(failure){
      const reason=plain(failure.reason),detail=/[.!?]$/.test(reason)?reason:reason+'.';
      const summary=failedRuling?`The ruling could not be recorded. ${detail}`:failedNarrowing
        ?`The follow-up filing is unconfirmed. ${detail}`:`The split could not be filed: ${detail} Nothing was changed.`;
      return {kind,...about,...checkReason,summary,
        suggestions:ordered([...answers,recheck,ask(`${named(owed)}: ${summary}`)])};
    }
    if(question.ruleCard){
      const {ruleCard}=question;
      const waiting = new Set([owed.key]);
      for(let changed=true;changed;){
        const size=waiting.size;
        for(const candidate of goal.outcomes)
          if(candidate.phase==='waits-for-ticket'&&candidate.dependsOn?.some(key=>waiting.has(key)))waiting.add(candidate.key);
        changed=waiting.size!==size;
      }
      const dependents=goal.outcomes.filter(item=>item!==owed&&waiting.has(item.key)).map(item=>label(item)??item.title);
      const unfinished=goal.outcomes.filter(item=>item.phase!=='delivered');
      const blocked=dependents.length?`${dependents.join(' and ')} ${dependents.length===1?'waits':'wait'} for this decision.`
        :unfinished.length===1?'The last ticket in this run waits for your decision.':'Work on this ticket waits for your decision.';
      return {kind,...about,...checkReason,
        summary:ruleCard.summary.join('\n'),ruleCard:{...ruleCard,blocked},
        suggestions:ordered([...answers,recheck,ask(`${named(owed)}: ${ruleCard.summary.join(' ')}`)])};
    }
    const review=question.review;
    const reviewProblem=review?.objection??(review?.verdict==='no-conflict'?undefined:review?.verdict);
    const objection=reviewProblem?` The reviewer: ${reviewProblem.replace(/[.!?]$/,'')}.`:'';
    // A part of the ticket waits for something outside: the answer runs that part again, so the card says what has to be true first.
    const missing=cause?.kind==='outside-missing'&&cause.condition&&`Not there yet. Before you answer, this has to be true: ${plain(cause.condition)}`;
    // A final review hold that offers to integrate on the reviewer's pass is the review's own hold, not an Orchestrator question.
    const reviewHold=question.suggestions.some(item=>item.acceptFinalReview||item.rerunReview), file=outside?undefined:fileBeyond(owed);
    return {kind,...about,...checkReason,
      summary:reviewHold?(label(owed) ? label(owed)+': ' : '')+clip(plain(owed.reason),650)+' '+sentence(question.question,220)
        :(label(owed) ? label(owed)+': the' : 'The')+' Orchestrator asks: '+plain(question.question)+objection+findingClass,
      ...(missing||holdFindings?{findings:[...(missing?[missing]:[]),...(holdFindings??[]).filter(line=>!missing||!plain(owed.reason).includes(line))]}:{}),
      // One answer to a question with more sides than that: the owner's own words are an answer too.
      ...(outside?say:{}),
      suggestions:ordered([outside&&crucibleRepairs,...answers,recheck,!!file&&allowFile(owed,file),(outside||!!file||answers.length===1&&!recheck)&&!reviewHold&&decide(outside||file?ownWords:'Say in your own words what you want instead, for example to change the ticket or a project rule.',question.question),
        ask(`${named(owed)}: ${plain(question.question)} ${plain(owed.reason)}`)])};
  }
  if (owed && cause?.kind==='contradiction' && cause.passages.length>1) {
    // The ticket says two things that cannot both hold, so the real choice is which passage stays. What each way changes is written out:
    // an answer that names one number only leaves the other one in the ticket.
    const passages=cause.passages.map(plain), quoted=passages.map(line=>`“${line}”`), and=(lines:string[])=>lines.length>1?lines.slice(0,-1).join(', ')+' and '+lines.at(-1):lines[0]!;
    return {kind:'owner-decision',...about,
      summary:`${it} contradicts itself, so it cannot be built as it stands. ${ended(plain(owed.reason))}`+
        (cause.lastAnswer?` The last answer, “${clip(plain(cause.lastAnswer).replace(/^Owner: /,''),200)}”, left ${quoted.length>2?'all of them':'both'} in place.`:'')+' Which one is right?',
      suggestions:ordered([...quoted.map((line,index)=>{
        const others=quoted.filter((_,at)=>at!==index),all=and(others);
        // Only a line that names the project rule lets the ticket change it.
        const rules=[...new Set(cause.passages.flatMap((passage,at)=>at!==index&&cause.rules?.[passage]||[]))];
        return {label:`“${clip(passages[index]!,80)}” is right`,action:'compose' as const,
          why:`Then ${all} ${others.length>1?'are':'is'} changed to agree with it.${rules.length?` That changes the project rule ${rules.join(' and ')}.`:''}`,
          text:`Decide for ${named(owed)}: ${line} holds. ${all} no longer ${others.length>1?'hold as written: change them':'holds as written: change it'} to agree with it.`+
            rules.map(rule=>`\nChange the recorded invariant ${rule}: ${line} holds.`).join('')};
      }),!!again&&{...recheckHold('For a cause outside the ticket, such as a file, a program or a setting on the computer. Choose this once it is put right. The same work then goes on, and what the ticket asks for stays as written.'),
        label:'Neither has to change: I put right what is outside the ticket, then go on'},decide(),askOwed(' contradicts itself')])};
  }
  if (owed && cause?.kind==='contradiction') {
    // One passage alone stands against what Crucible itself does with a prototype. No answer changes that, so only the passage can give way.
    const line=`“${plain(cause.passages[0]!)}”`;
    return {kind:'owner-decision',...about,
      summary:`${it} asks for something that Crucible never does with a throwaway prototype, whose code stays out of the project: ${line}. ${ended(plain(owed.reason))}`+
        (cause.lastAnswer?` The last answer, “${clip(plain(cause.lastAnswer).replace(/^Owner: /,''),200)}”, left it in place.`:''),
      suggestions:ordered([{label:'Leave that out',action:'compose' as const,primary:true,why:'The prototype is still built and tried, and you get what it showed. To keep the code in the project, ask for it in a new request that is no prototype.',
        text:`Decide for ${named(owed)}: ${line} no longer holds as written. The prototype's code stays outside the repository; the rest of the ticket stays.`},decide(),askOwed(' asks for something that a prototype never does')])};
  }
  if (owed && cause?.kind==='outside-missing') {
    // Go on says what has to be true, whole: it is what the owner has to do.
    const {condition}=cause,more=holdFindings?.filter(line=>!plain(owed.reason).includes(line));
    return {kind:'re-check',...about,...(more?.length?{findings:more}:{}),
      summary:it+' waits for something outside the code: '+clip(plain(owed.reason),650),
      suggestions:ordered([!!again&&{...recheckHold(goOnWhy(condition&&plain(condition))),label:'Go on',primary:true},decide(),askOwed(' waits for something outside the code')])};
  }
  if (owed && asks?.kind==='recheck') return {kind:'re-check',...about,
    summary:it+' stopped: '+clip(plain(owed.reason),650).replace(/^Its /,'its ').replace(/\s*Re-check\?$/,''),
    ...say,suggestions:ordered([crucibleRepairs,!!again&&(asks.outside?{...fixOutside('Re-check'),action:'recheck' as const}:{...recheckHold(cause?.kind==='joint-publication'?owed.next:recheckWhy),primary:true}),
      !!asks.outside&&decide(),askOwed(' stopped',' Look into it before I re-check.')])};
  if (owed && asks?.outside) return {kind:'owner-decision',...about,...(holdFindings?{findings:holdFindings}:{}),
    summary:`${it} needs your decision. ${clip(plain(owed.reason),650)}`,
    ...say,suggestions:ordered([crucibleRepairs,{...fixOutside('say so'),action:'compose',text:`Decide for ${named(owed)}: this is put right outside the ticket: ${asks.outside} Keep the acceptance as written and go on.`},
      decide(),askOwed()])};
  if (owed && asks?.kind==='decision') {
    const finding = cause?.kind==='evidence-lost'?cause.finding:undefined, stopped = sentence(owed.reason,400);
    // The repairs are used up: what is still open is the question, not that they are.
    const reason = cause?.kind==='repairs-spent'&&holdFindings?.length
      ?`${stopped.replace(/; the last findings remain\.?$/,'.')} Still open: ${holdFindings[0]}`:stopped;
    const file = fileBeyond(owed);
    // A finding often is the reason itself, which the summary says already.
    const more = holdFindings?.filter(line=>!reason.includes(line.replace(/[.…]+$/,'')));
    return {kind:'owner-decision',...about,
      summary:cause?.kind!=='evidence-lost'||holdFindings?`${it} needs your decision. ${reason}${findingClass}`:
        it+' needs your decision: the work is done, but one proof is missing that no change to the code can give'+(finding?' ('+clip(finding,140)+')':'')+'.',
      ...(more?.length?{findings:more}:{}),
      suggestions:ordered([!!file&&allowFile(owed,file,true),{...(file?{}:{primary:true as const}),...decide(file?ownWords:holdFindings||cause?.kind!=='evidence-lost'
        ?'Say in your own words which way to go, for example change the ticket or the rule it breaks, or cancel the ticket.':'Say in your own words which other proof is enough, for example a different test, or cancel the ticket.')},askOwed(' waits for an owner decision')])};
  }
  const findingsOf = (outcome?:OutcomeView) => {
    const lastFailed = [...(outcome?.reviews??[])].reverse().find(review=>!review.pass);
    return lastFailed ? [lastFailed.summary,lastFailed.evidence&&lastFailed.evidence!==lastFailed.summary?lastFailed.evidence:lastFailed.findings?.[0]]
      .filter((line):line is string=>!!line).map(line=>clip(plain(line),160)).slice(0,2) : [];
  };
  if (owed && asks?.kind==='replan') {
    const cls = asks.class ?? owed.repeated?.rule ?? 'one class of finding', count = cause?.kind==='repeated-finding' ? String(cause.rounds) : String(owed.repeated?.times ?? '');
    const findings = holdFindings ?? findingsOf(owed), rounds = count ? count+' rounds' : 'repeatedly';
    // The acceptance leaves a term undefined: the card asks for that definition, not for a re-plan of a repeated class.
    if (cause?.kind==='undefined-term') return {kind:'re-planning',...about,findings,
      summary:`${label(owed) ?? 'The ticket'} needs a definition: ${sentence(owed.reason!,300)}`,
      suggestions:ordered([{label:'Define it',action:'compose',primary:true,why:'Say what it means. The ticket is changed to say so, and the work goes on.',
        text:`Define for ${named(owed)}: ${plain(owed.reason!)}${findings.length?' Latest findings: '+findings.join(' '):''}`},
        askOwed(' needs a definition')])};
    return {kind:'re-planning',...about,findings,
      summary:`${label(owed) ?? 'The ticket'} needs a new plan. The review found the same kind of problem ${count?count+' times':'again and again'}: ${clip(cls,140)}.`,
      suggestions:ordered([{label:'Re-plan',action:'compose',primary:true,why:'Settles first how it is to be built, or makes the ticket smaller. The work then goes on in this request.',
        text:`Re-plan ${named(owed)}: the Verifier rejected ${rounds} for the class "${cls}".${findings.length?' Latest findings: '+findings.join(' '):''} Add a design step or narrow the ticket, keeping every invariant.`},
        {label:'Split ticket',action:'compose',why:'Solves the problem that keeps coming back first, in a ticket of its own.',text:`Split ${named(owed)} so that "${cls}" is settled in its own ticket first.`},
        askOwed(' needs re-planning')])};
  }
  const blocked = (selected?[selected]:goal.outcomes).find(outcome=>outcome.state==='blocked');
  if(blocked?.fault&&goal.needsYou)
    return {kind:'crucible-fault',wait:{kind:'crucible-fault',...over,...(blocked.canRetry?{again:true}:{})},ticket:label(blocked),outcome:blocked.key,summary:blocked.reason??blocked.step,suggestions:ordered([
      blocked.canRetry&&{label:'Run again',action:'retry',outcome:blocked.key,primary:true,why:'Starts the work anew from the current version of the project.'},
      dismiss('Keeps the ticket open and stops showing it here.'),
    ])};
  if (!selected && goal.stopped==='final-review') {
    const findings=goal.pipeline.find(step=>step.id==='final-review')?.findings;
    const summary=goal.headline??goal.reason??goal.step;
    return {kind:'blocked',wait:{kind:'final-review-stopped',...over},summary,...(findings?.length?{findings}:{}),suggestions:ordered([
      {...ask(`${goal.title}: ${summary}`),primary:true},
      dismiss('Stops showing this goal under Needs you.'),
    ])};
  }
  if (blocked && goal.needsYou || !selected && goal.state==='blocked') {
    const stopped = blocked;
    const retry = !!stopped && goal.actions.includes('retry');
    const repeated = stopped?.repeated, rounds = stopped?.rounds ?? 0;
    const retryLabel=label(stopped)??'the ticket';
    const dependants=stopped&&goal.outcomes.some(item=>item.state==='held'&&item.dependsOn?.includes(stopped.key));
    const next=dependants?' Once it is delivered, the new request offers to go on with the tickets that wait for it.':'';
    const summary = stopped ? sentence(selected?.headline ?? goal.headline ?? stopped.headline ?? selected?.reason ?? goal.reason ?? goal.step,220)
      : goal.headline ?? goal.reason ?? goal.step;
    const story = stopped ? `${named(stopped)} is blocked: ${sentence(stopped.reason ?? goal.reason,300)}` : `${goal.title}: ${summary}`;
    const dismissal = dismiss(stopped?'Keeps the ticket open and stops showing it here.':'Stops showing this goal under Needs you.');
    const suggestions = repeated
      ? [{label:'Re-plan',action:'compose' as const,primary:true as const,why:`The same rule was broken ${repeated.times} times, so another run would likely end the same way. This changes or splits the ticket instead.`,
          text:`${story} The Verifier rejected it ${repeated.times} times for ${repeated.rule}. Re-plan it: add a design step, or narrow or split the ticket.`},
        ask(story),retry&&{label:'Run again unchanged',action:'retry' as const,rare:true as const,outcome:stopped?.key,
          why:`Runs ${retryLabel} again unchanged. The same rule was broken ${repeated.times} times in a row.${next}`},goal.actions.includes('continue-dependants')&&runWithout,dismissal]
      : [retry?{label:'Run again',action:'retry' as const,primary:true as const,outcome:stopped?.key,why:`Starts a new request for ${retryLabel}.${next}`}:undefined,
        retry?ask(story):{...ask(story),primary:true as const},goal.actions.includes('continue-dependants')&&runWithout,dismissal];
    return {kind:rounds||repeated?'blocked-after-repairs':'blocked',wait:{kind:'ticket-stopped',...over,...(retry?{again:true}:{}),...(runWithout&&goal.actions.includes('continue-dependants')?{goOn:true}:{}),...(repeated?{repeated:true}:{})},...(stopped?{ticket:label(stopped),outcome:stopped.key}:{}),
      ...(repeated?{findings:findingsOf(stopped)}:{}),summary,suggestions:ordered(suggestions)};
  }
  if (selected?.ciEnded || !selected && goal.active && goal.outcomes.some(outcome=>outcome.ciEnded)) {
    const stopped = (selected??goal.outcomes.find(outcome=>outcome.ciEnded))!;
    return {kind:'external-wait',wait:{kind:'build-ended'},id:stopped.ciEnded!,attention:true,ticket:label(stopped),outcome:stopped.key,summary:`${stopped.reason} ${stopped.next}`,suggestions:[]};
  }
  if (selected?.resumingAfterHold || !selected && goal.active && goal.state==='waiting') {
    const waiting = selected??goal.outcomes.find(outcome=>outcome.state==='waiting');
    const attention = goal.needsYou&&!waiting?.resumingAfterHold&&waiting?.phase!=='paused'&&!(waiting??goal).wait;
    // Who paused it, that this is no fault and how to go on stand at the top of its page.
    const paused = goal.actions.includes('resume')?waiting?.next??goal.next:undefined;
    const held = waiting??goal, signedOut = held.wait?.on==='sign-in'?held.wait.cli:undefined;
    return {kind:'external-wait',wait:signedOut?{kind:'signed-out',cli:signedOut}:{kind:goal.workerRecoveryNeedsOwner?'worker-missing':held.paused?'paused':'outside'},attention,ticket:label(waiting),outcome:waiting?.key,summary:sentence(waiting?.step ?? goal.step)+(paused?' '+paused:goal.next&&/Nothing to do/.test(goal.next)?' Nothing to do: it resumes by itself.':''),
      ...(waiting?.resumingAfterHold?{answered:true}:{}),
      suggestions:attention?[{...ask(`${named(waiting)} waits: ${plain(waiting?.reason ?? goal.reason ?? goal.step)}`),primary:true}]:[]};
  }
  return undefined;
}

/** What the owner is asked once for each CLI whose sign-in is missing, however much work waits for it. */
export const signInNeedId = (cli:CliBackend) => 'sign-in:'+cli;
function askForSignIns(goals:GoalView[]):void {
  for (const cli of Object.keys(cliSignIn) as CliBackend[]) {
    const waits = goals.filter(goal=>goal.active).flatMap(goal=>[...(goal.wait?.on==='sign-in'&&goal.wait.cli===cli?[{goal,outcome:undefined,since:goal.since}]:[]),
      ...goal.outcomes.filter(({wait})=>wait?.on==='sign-in'&&wait.cli===cli).map(outcome=>({goal,outcome,since:outcome.since}))])
      .sort((a,b)=>(Date.parse(a.since??'')||0)-(Date.parse(b.since??'')||0)||(a.goal.id<b.goal.id?-1:1));
    const first = waits[0], count = new Set(waits.map(item=>item.goal.id)).size;
    if (!first) continue;
    const {goal,outcome} = first;
    const need:Need = {kind:'external-wait',wait:{kind:'signed-out',cli},id:signInNeedId(cli),attention:true,noAnswer:true,...(outcome?{outcome:outcome.key,ticket:outcome.ticket?.label}:{}),
      summary:`${cliSignIn[cli].name} is signed out. ${signInFix(cli)}. ${count===1?'This request waits for it and goes on':count+' requests wait for it and go on'} by ${count===1?'itself':'themselves'} within about 5 minutes afterwards. No answer needed: sign in, and nothing is lost.`,suggestions:[]};
    goal.needs = [need,...(goal.needs??[]).filter(other=>!(other.kind==='external-wait'&&!other.attention&&other.outcome===need.outcome))];
    if (!goal.need?.attention) goal.need = need;
    if (outcome) outcome.need = need;
    goal.needsYou = true;
  }
}

/** The page: what runs now, what needs the owner, and finished work newest first. */
export function dashboardView(all:GoalView[], context:{at:string;state:string;build:string;release?:Release|null;versionLabel?:string;temporalUi:string;health:Health;
  projects:DashboardView['projects'];whatsNew?:DashboardView['whatsNew'];budgetBanners?:string[];
  remoteWriterRequests?:RemoteWriterRequest[];spend?:GoalSpendMap;factoryPause?:DashboardView['factoryPause']}):DashboardView {
  const goals = all.filter(goal=>!goal.hidden);
  for (const goal of goals) {
    const recorded = context.spend?.[goal.id];
    if (recorded) goal.spend = recorded.spend; else delete goal.spend;
    for (const outcome of goal.outcomes) {
      const ticket = recorded?.tickets.find(item=>item.ticket===outcome.key);
      if (ticket) outcome.spend = {spend:ticket.spend,repairs:ticket.repairs}; else delete outcome.spend;
    }
  }
  // A settled plan that depends on a goal still on its way waits for it; it is not something the owner decides now (public #58).
  for (const goal of goals) {
    const dependency = goal.planDependsOn?.map(id=>goals.find(other=>other.id===id&&other!==goal))
      .find(other=>other&&!other.result&&other.state!=='delivered'&&other.state!=='finished');
    if (!dependency||goal.state!=='question'||!goal.needsYou||goal.outcomes.length) continue;
    Object.assign(goal,{state:'waiting',step:`Plan settled; waiting on goal ${dependency.id} to land`,waitsForGoal:dependency.id,needsYou:false,draft:true,active:false,
      question:`This plan depends on goal ${dependency.id} (${dependency.title}). It returns to you when that goal ends.`});
    delete goal.need; delete goal.planningQuestion; goal.needs=[];
  }
  const banners:string[] = [...(context.budgetBanners??[])];
  const activity = all.find(goal=>goal.active&&!goal.turnUnissued);
  if (context.health.source) banners.push(context.health.source);
  if (context.health.longPathWarning) banners.push(context.health.longPathWarning);
  if (context.health.watcherWarning) banners.push(context.health.watcherWarning);
  if (context.health.temporal==='down') banners.push(`Temporal is not reachable at ${context.health.temporalAddress??'its configured address'}; progress shown is the last confirmed state. Nothing is lost, and work goes on by itself once it runs again. Start the Temporal server; crucible doctor says how.`);
  const {worker,workerRecovery,lastWorkerExit} = context.health;
  let workerDown:DashboardView['workerDown'];
  if (worker==='down' && (activity||workerRecovery)) {
    const command=`crucible run --intake ${activity?.id??'<id>'} --state "${context.state}"`,advice=workerRecovery??`To start it, run ${command}.`;
    workerDown=context.health.workerStart??(workerRecovery?{reason:workerRecovery}:{command});
    const explanation=lastWorkerExit && !advice.includes(lastWorkerExit) ? ' '+lastWorkerExit : '';
    banners.push('No Crucible worker is running for this state. '+advice+explanation);
  }
  // One line for each tracker, however many tickets wait, so that the warning stays the same one.
  for (const service of new Set(goals.flatMap(goal=>goal.outcomes.flatMap(outcome=>outcome.closeSignIn??[]))))
    banners.push(`${capital(trackerSignedOut(service))} Until then, delivered tickets stay open on ${service}. Crucible then closes them by itself.`);
  if (context.health.workerLogWarning) banners.push(context.health.workerLogWarning);
  const newest = (a:GoalView,b:GoalView) => (Date.parse(b.endedAt??b.since??b.startedAt??'')||0)-(Date.parse(a.endedAt??a.since??a.startedAt??'')||0);
  // Runs of the same ticket(s) in a project: each knows its run number and the run it repeats.
  const byStart = [...goals].sort((a,b)=>(Date.parse(a.startedAt??'')||0)-(Date.parse(b.startedAt??'')||0));
  const byTicket=new Map<string,number[]>();
  for (const [index,goal] of byStart.entries()) {
    const keys=new Set(goal.tickets.map(ticket=>JSON.stringify([goal.project,ticket.label])));
    const earlier=[...keys].flatMap(key=>byTicket.has(key)?[byTicket.get(key)!]:[]);
    let count=0,last=-1;
    if(earlier.length===1){
      count=earlier[0]!.length;
      last=earlier[0]!.at(-1)!;
    }else if(earlier.length>1){
      const matching=new Set<number>();
      for(const runs of earlier)for(const run of runs){matching.add(run);last=Math.max(last,run);}
      count=matching.size;
    }
    if(count)Object.assign(goal,{run:count+1,reruns:byStart[last]!.id});
    // More work on a delivered ticket is named by what was asked for now: the ticket's own title is already on the delivered row.
    const [only,...others]=goal.outcomes;
    if(count&&goal.asked&&only&&!others.length&&byStart[last]!.outcomes.some(item=>item.state==='delivered'&&item.ticket?.url===only.ticket?.url))
      goal.title=only.title=goal.asked;
    for(const key of keys){
      const runs=byTicket.get(key);
      if(runs)runs.push(index);
      else byTicket.set(key,[index]);
    }
  }
  // A blocked run whose tickets a later run delivered is history, not an open problem.
  const deliveredLater=new Map<string,{id:string;at?:string}>();
  for (const goal of [...byStart].reverse()) {
    const left=goal.outcomes.filter(outcome=>outcome.state!=='delivered'&&!outcome.cancelled);
    const identity=(outcome:OutcomeView)=>JSON.stringify([goal.project,outcome.ticket?.label]);
    delete goal.runAgain;
    for (const outcome of left) {
      const later=goal.result==='blocked'&&!goal.needsYou&&outcome.ticket?deliveredLater.get(identity(outcome)):undefined;
      if (later) outcome.runAgain=later; else delete outcome.runAgain;
    }
    if (left.length&&left.every(outcome=>!!outcome.runAgain)) goal.runAgain=left[0]!.runAgain;
    for (const outcome of goal.outcomes) if (outcome.state==='delivered'&&!outcome.superseded&&outcome.ticket) {
      const at=outcome.deliveredAt??goal.endedAt;
      deliveredLater.set(identity(outcome),{id:goal.id,...(at?{at}:{})});
    }
  }
  // The scheduler's own count says what the computer is busy with.
  for (const goal of goals) for (const outcome of goal.outcomes) if (outcome.state==='queued'&&outcome.step.startsWith('Queued: machine limit')) {
    const running=Number(/(\d+) tickets? running/.exec(context.projects.find(project=>project.id===goal.project)?.parallelism??'')?.[1]??0);
    outcome.next=(running?`${plural(running,'ticket')} ${running===1?'runs':'run'} already, as many as this computer takes at once.`:'This computer runs as many tickets as it takes at once.')+' It starts by itself when one is done.';
    if (goal.outcomes.length===1) goal.next=outcome.next;
  }
  for (const goal of goals) {
    const need = needOf(goal);
    if (need) goal.need = need;
    const needs = need?[need]:[];
    for (const outcome of goal.outcomes) {
      const own = needOf(goal,outcome);
      if (own?.outcome!==outcome.key) continue;
      outcome.need = own;
      if (!needs.some(item=>item.outcome===own.outcome&&item.kind===own.kind&&item.id===own.id)) needs.push(own);
    }
    if (goal.planningQuestion && goal.state!=='question') {
      const question = needOf({...goal,state:'question',needsYou:true})!;
      if (goal.outcomes.length===1) question.outcome = goal.outcomes[0]!.key;
      needs.push(question);
    }
    goal.needs = needs;
  }
  askForSignIns(goals);
  const running = goals.filter(goal=>goal.active).sort((a,b)=>(Date.parse(a.startedAt??'')||0)-(Date.parse(b.startedAt??'')||0));
  const needsYou = goals.flatMap(goal=>{
    if(!goal.active||!goal.planningQuestion)return goal.needsYou?[goal]:[];
    const question:GoalView={...goal,state:'question',step:'Waiting for your reply',needsYou:true,
      question:goal.planningQuestion.text};
    return [{...question,need:goal.needsYou&&goal.need?goal.need:goal.needs?.find(need=>need.kind==='question')}];
  }).sort(newest);
  const drafts = goals.filter(goal=>goal.draft).sort(newest);
  const history = goals.filter(goal=>!goal.active&&(!goal.needsYou||goal.state==='delivered')&&!goal.draft).sort(newest);
  const recent = history.slice(0,5);
  const gone = all.filter(goal=>goal.hidden).slice(-200).map(({id,title,project,replacedBy})=>({id,title,project,...(replacedBy?{replacedBy}:{})}));
  return {at:context.at,state:context.state,build:context.build,temporalUi:context.temporalUi,banners,...(context.health.temporal==='down'?{temporalDown:true as const}:{}),...(workerDown?{workerDown}:{}),...(context.factoryPause?{factoryPause:context.factoryPause}:{}),
    ...(context.release!==undefined?{release:context.release}:{}),...(context.versionLabel?{versionLabel:context.versionLabel}:{}),
    ...(context.remoteWriterRequests?{remoteWriterRequests:context.remoteWriterRequests.map(request=>({...request,provider:remoteWriterRunnerLabel[request.runner??'claude']}))}:{}),
    ...(context.whatsNew?{whatsNew:context.whatsNew}:{}),running,needsYou,drafts,recent,projects:context.projects,history,...(gone.length?{gone}:{})};
}
