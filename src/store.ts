import { createHash, randomUUID } from 'node:crypto';
export const RUNNER_PROTOCOL=81;
export const TEMPORAL_WORKER_PROTOCOL=106;
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, relative } from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {Workspace} from './contracts/record-types.ts';
import {canonicalPath,insidePath,samePath} from './platform/path-identity.ts';
import {repositoryFolder} from './platform/repository-folder.ts';
import { processIdentity } from './platform/process-identity.ts';
import {fileLocked,projectRemovalLock} from './platform/file-lock.ts';
import type {BackendBinding} from './contracts/record-types.ts';
import type {IssueRequest,IssueSource,RetainedIssue} from './contracts/record-types.ts';
import type {InstructionSnapshot} from './contracts/engineering-skills.ts';
import {validateAssignments,type AssignmentOrigin} from './state/assignments.ts';
import type {MergeReviewRequest,MergePreservation} from './project/merge-preservation.ts';
import {activeRelease} from './platform/release.ts';
import {openReadOnlyDatabase} from './platform/sqlite-read-only.ts';
import {initializeFactorySchema} from './state/factory-schema.ts';
import type {Invocation,Handle,VerificationTiming} from './contracts/invocation.ts';
import {nativeLaunchIdentity,type LaunchIdentity} from './platform/native-launch-environment.ts';
import {sameBackendSelection} from './contracts/backend-selection.ts';
import type {Project} from './contracts/project-types.ts';
import {boundTicketIdentity} from './contracts/ticket-binding.ts';
import type {CiBranchCleanup,CiExportScope} from './contracts/ci.ts';
import {validatePlan} from './state/plan-validation.ts';
import {assertProjectFolder} from './state/project-identity.ts';
import {deliveryState} from './state/delivery-state.ts';
import {isGoAhead,isStartWord} from './state/intake-question.ts';
import {runningQuestion} from './state/planning-question.ts';
import {goalReview,type GoalReview} from './state/goal-review.ts';
import {requestedOutcome} from './contracts/ticket-binding.ts';
import {RepositoryOwnership} from './state/repository-ownership.ts';
import {verifiedResult,type AssignmentResult,type AssignmentWait} from './state/verified-result.ts';

export type TicketLanding = {goal:string;outcome:string;at:string;by:string}
  & ({base:string;commit:string;branch:string}|{commit?:undefined});
/** The landing key of a local outcome, one without a tracker ticket (a tracked one uses its ticket URL). */
export const localLandingKey=(goal:string,outcome:string)=>`local:${goal}/${outcome}`;

export type TicketSize='XS'|'S'|'M'|'L'|'XL';
export interface Brief {
  size?:TicketSize;
  effect?:'change'|'result';
  project: string;
  outcome: string;
  acceptance: string[];
  dependencies: string[];
  /** Indexes of recorded architecture invariants this outcome explicitly changes (and records). */
  changesDecision?: number[];
  /** A throwaway prototype: its code stays in the assignment's artifact directory; the target gets at most a decision note. */
  prototype?: boolean;
  context?: string;
  sources?: IssueSource[];
}

export interface NativeInput {
  clarification?:{request:string;toolCall:string;question:string;replyTo:string};
  planningCorrection?:{refusals:string[];returned?:true};
  /** End-of-turn holds spent on this input; at three the hold gives up and `stopGaveUp` records it. */
  stopBlocks?:number; stopGaveUp?:true;
  id: string; prompt: string; kind: 'bootstrap' | 'delegate' | 'control' | 'message'; completed?: boolean;
  source?: 'hook' | 'journal' | 'retained'; recorded?: boolean; event?: string; newGoal?: boolean; newGoalConsumed?: true; human?:true;
  intentRevisions: Record<string, number>;
}
export interface NativeFrontend {
  codexTemporalReports?: Record<string,string>;
  codexReports?:{seen:Record<string,string>;lastAccepted?:string;pending?:{id:string;session:string;owner:string;intake:string;
    signatures:Record<string,string>;messages:string[];journal?:string;rollout?:import('./contracts/invocation.ts').CodexGoalCursor;status:'prepared'|'uncertain'}};
  previousGoal?: string;
  temporalControl?: {input:string;kind:'pause'|'resume'|'cancel'|'amend';expectedRevision?:number;outcome?:string;instruction?:string};
  workflowReports?:{seen:Record<string,string>;pending?:{
    id:string;intake:string;session:string;owner:string;prompt:string;signatures:Record<string,string>;
    workerJobs?:string[];previousSignatures?:Record<string,string>;workerHeads?:Record<string,string>;
    status:'prepared'|'accepted'|'processed'|'aborted'|'uncertain'|'superseded';message?:string;active?:boolean;answered?:boolean;finalTurn?:string;error?:string;
  }};
  backend?:BackendBinding;
  backendCommand?:import('./platform/cli-runtime.ts').CliCommand;
  codexSession?:{id:string;path:string};
  codexGoalJournal?:import('./contracts/invocation.ts').CodexGoalCursor;
  codexGoalPaused?:boolean;
  codexJournal?:{intake:string;session:string;owner:string;baseCursor?:string};
  suppliedInstructions?:InstructionSnapshot;
  loadedInstructions?:{revision?:string;session:string;owner:string;event:string;observed:NativeEventOrder;turn?:string;transport?:'developerInstructions'|'additionalContext'|'factoryInjection';
    source?:{path:string;offset:number;proofOffset:number;turn:string;sha256:string;checkpoint?:string;acknowledgedAfter?:number}};
  delegations?: NativeDelegation[];
  skills?: NativeSkillUse[];
  pendingSkillReads?: NativeSkillRead[];
  session: string;
  discussionOnly?: boolean;
  workerViews?: Record<string,string>;
  active?: boolean;
  journalCursor?: string;
  owner?: { pid: number; identity: string; token: string; space?: string; terminal?: string; waiting?: boolean; childPid?: number; childIdentity?: string;job?:string;
    helper?: {id:string;agent?:string};retiring?:boolean;origin?:string;inputReady?:boolean };
  input?: NativeInput;
  response?: { input: string; result: Record<string, unknown> };
  receipt?: { input: string; error?: string };
}

export interface NativeDelegation {
  id:string;
  owner:string;
  kind?:'task'|'message';
  toolCallId?:string;
  agent?:string;
  parent?:string;
  name?:string;
  description?:string;
  prompt?:string;
  status:'requested'|'running'|'completed'|'failed';
  result?:string;
  receipt?:string;
  error?:string;
  lifecycle?:NativeEventOrder;
  resultEvent?:NativeEventOrder;
  startedAt?:string;
  operations?:NativeOperation[];
}
export interface NativeOperation {id:string;tool:string;description?:string;status:'running'|'returned'|'failed';progress?:string;error?:string;observed:NativeEventOrder}
export interface NativeEventOrder {id?:string;timestamp?:string;sameTick?:string[]}
export interface NativeSkillUse {name:string;path:string;description?:string;owner:string;agent?:string;observed:NativeEventOrder;
  instructionRevision?:string;read?:{toolCallId:string;sha256:string;started:NativeEventOrder}}
export interface NativeSkillRead {name:string;path:string;description?:string;owner:string;agent?:string;toolCallId:string;
  sha256:string;instructionRevision?:string;started:NativeEventOrder;transport?:'factoryResource'}
export interface TemporalAdmission {
  workflowType?: 'invocationProof'|'goalWorkflow'|'intakeTurnWorkflow';
  routeAttempt?: string;
  revision: number;
  address?: string;
  namespace: string;
  taskQueue: string;
  fingerprint: string;
  workflowId: string;
  runId?: string;
  startIssued?: boolean;
  cancelStartRequested?: true;
  /** On a planning turn: why the last try to start its settled plan failed. No command comes back for it, so the worker starts it. */
  startProblem?: string;
}

/** A planning reply recorded from a superagent decision. `start` marks a reply under the start grant that admitted the request. */
export type SuperagentReply={key:string;start:boolean;reason?:string};
/** What a new message makes of a plan asked for without its execution (#1125). Only the owner's go-ahead on the settled plan starts it. */
function planOnlyAfter({planOnly,ready}:Intake,message:string,owner:boolean):Pick<Intake,'planOnly'>{
  if(planOnly===undefined)return {};
  // A planning turn that failed leaves the go-ahead it was given; a later message takes it back.
  if(!owner||!ready&&planOnly===true||!isGoAhead(message))return {planOnly:true};
  return {planOnly:isStartWord(message)?false:'answered'};
}
const superagentReplyFields=(reply:SuperagentReply|undefined)=>
  !reply?{}:{...reply.start?{superagentStart:reply.key}:{superagentDecision:reply.key},...reply.reason?.trim()?{superagentReason:reply.reason}:{}};

export interface Intake {
  release?: string;
  continuationOf?: string;
  continuationMessageIndex?: number;
  retryFrom?: import('./state/retry-types.ts').RetryFrom;
  continuedDependantsOf?: string;
  automaticRecovery?: { intake:string; sourceFingerprint:string; workflowId:string; runId:string; outcome:string; revision:string; blocked?:string };
  temporalAdmission?: TemporalAdmission;
  temporalGoalManifest?: {revision:number;path:string;sha256:string;routeAttempt:string};
  temporalProject?: Project;
  /** Where the project's folder went after this goal recorded it (`moveProject`); the goal's manifest keeps the old place. */
  movedTo?: Pick<Project,'repo'|'configFile'>;
  planningArchitectureRules?: import('./contracts/invocation.ts').ArchitectureRuleSnapshot;
  projectConfigFile?: string;
  temporalForeground?: string;
  /** The owner discarded this draft or dismissed this finished goal. */
  dashboardDismissedAt?: string;
  /** Called off before any work began: when, and by whom (`owner`, or the superagent that passed it on). */
  withdrawn?: {at:string;by?:string;why?:string};
  temporalBackend?: import('./contracts/backend-selection.ts').BackendSelection | null;
  temporalTurn?: TemporalAdmission;
  /** The route in the repository's Git directory when the request was accepted. It tells a moved folder from another repository before anything ran. */
  repositoryRoute?: string;
  temporalTurnHistory?: TemporalAdmission[];
  temporalTurnInvocation?: Invocation;
  temporalTurnIssue?: IssueRequest;
  /** An existing tracker item the request named (`--issue`): bound as the goal's ticket, or kept as a link when the project has no tracker. */
  requestedIssue?: import('./contracts/ticket-binding.ts').RequestedIssue;
  cleared?:{previous:string;input:string;historyThrough:number};
  instructions?:InstructionSnapshot;
  /** The superagent identity (name and credential generation) whose start grant admitted this request. */
  superagent?:{name:string;credential:string;checksHash:string;permissionsHash:string};
  native?: NativeFrontend;
  id: string;
  project: string;
  revision: number;
  messages: { role: 'user' | 'assistant'; content: string; ownerPending?:boolean;
    /** Key of a superagent reply without start authority: the planner asks the owner to start. */
    superagentDecision?:string;
    /** Key of a reply from the superagent whose start grant admitted the request: it may start the work like the owner. */
    superagentStart?:string;
    /** The reason given with that reply, often the owner's own words. It informs the plan; only `content` is the answer. */
    superagentReason?:string }[];
  notes: string;
  sources?: IssueSource[];
  brief?: Omit<Brief, 'project' | 'context'> & { ticket?: TicketSpec; documents?: AgreedDocument[]; inputs?: InputForm[];
    /** The numbered rules of ARCHITECTURE.md when a `changesDecision` of this brief or its plan was approved (#1048). */
    numberedRules?: {index:number;name:string}[];
    /** The planning security pass for the whole goal (#576). */
    security?: import('./contracts/review.ts').SecurityReview };
  plan?: PlannedOutcome[];
  jobs?: string[];
  glassboxFollowups?:{review:string;revision:number;job:string}[];
  previousJobs?: string[];
  pending: boolean;
  ready: boolean;
  /** The settled brief may start without a further human instruction. */
  start?: boolean;
  /**
   * The owner asked for a plan without its execution (#1125). While the planner reads the owner's go-ahead on the settled plan it is
   * false, or 'answered' after a bare "yes" or "skip", which may answer another question.
   */
  planOnly?: boolean|'answered';
  /** The work started with the reply to the request itself, without another word from anyone. */
  selfStarted?: true;
  /** The pull request the owner asked for, and the one that exists (#1270). */
  pullRequest?: import('./contracts/pull-request.ts').RequestedPullRequest;
  /** What other people wrote on its tickets and its pull request. */
  remarks?: import('./contracts/remarks.ts').GoalRemarks;
  /** What planning chose without asking, for the owner. */
  choices?: import('./contracts/choices.ts').Choice[];
  /** The owner started this plan, with a command or in a reply to the planner, so the start needs no superagent's grant. */
  ownerStart?: 'command'|'reply';
  /** Accepted during an installation-wide pause: the worker plans or starts it after `crucible resume`. */
  waitsForResume?: true;
  /** The worker permissions (`--yolo`, `--no-yolo`) named with a start that a pause kept: its later start uses them. */
  keptYolo?: boolean;
  /** When the worker took up a request kept during a pause: the normal waiting limits count from then. */
  resumedAt?: number;
  deliveryStartAt?: number;
  /** The approved start was refused because the plan depends on another goal that has not landed (public #58). */
  startWait?: {goal:string;title:string;since:string;ownerStart?:true;landed?:true};
  /** The question, by message index, that returned the plan because other people have its tickets, with their names by ticket URL. `startAnyway` once the owner started it all the same (#1113). */
  ticketsTaken?: {message:number;holders:Record<string,string[]>;startAnyway?:true};
  deliveryStartFailure?: string;
  /** Why the one automatic re-issue of a stalled start failed; the next stall ends the start (public #64). */
  deliveryStartReissued?: string;
  deliveryStartWasIssued?: true;
  snapshotAt?: string;
  invocation?: { spec: Invocation; handle?: Handle; jobRevision?: number; jobRevisions?: Record<string, number>; issue?: IssueRequest; slotJob?: string;
    intentRevisions?: Record<string,number>; notes?: string; input?: string };
  retryAfter?: number;
  lastError?: string;
  /** Binds a readback failure to one owner event across worker and dashboard refreshes. */
  planningReadbackFailureRevision?: number;
  caseHold?: import('./contracts/review.ts').CaseHold;
  caseAnswers?: (import('./contracts/review.ts').CaseAnswer|string)[];
  caseOverrides?: import('./contracts/review.ts').CaseOverride[];
  job?: string;
  delegatedRevision?: number;
  intentRevision?: number;
  intentRevisions?: Record<string, number>;
  coordination?: { job: string; reason: string; evidence: string[]; invocation: string; directory: string; intentRevisions?: Record<string,number> };
}

function nativePlanningBlocked(intake:Intake):boolean {
  const native=intake.native;
  return !!native&&(!!native.owner?.retiring||!intake.temporalTurnIssue&&!(intake.caseHold&&native.input?.completed));
}

/**
 * A message in the terminal planner chat of 1.5.0 and older that got no answer. That chat was removed, so nothing plans it any more:
 * its goal can only be discarded.
 */
export function unansweredPlannerChat(intake:Intake):boolean {
  return intake.pending&&nativePlanningBlocked(intake)&&!intake.temporalAdmission&&!intake.invocation&&
    !intake.temporalTurn?.startIssued&&!intake.temporalTurn?.runId;
}

/**
 * A request kept during an installation-wide pause that only the worker still starts: a planning turn that nothing issued, or an
 * approved start that has no admission yet. No command comes back for it.
 */
export function isKeptRequest(intake:Intake):boolean {
  if(!intake.waitsForResume&&!intake.resumedAt||intake.dashboardDismissedAt||intake.temporalAdmission)return false;
  return intake.pending?!intake.temporalTurn?.startIssued&&!intake.temporalTurn?.runId:intake.ready&&!!intake.start&&!intake.deliveryStartFailure;
}

export interface PlannedOutcome {
  size?:TicketSize;
  /** Factory-owned prerequisite for a goal admitted without configured checks. */
  gateSetup?:true;
  effect?:Brief['effect'];
  key: string;
  outcome: string;
  acceptance: string[];
  covers: number[];
  dependencies: string[];
  /** Indices of acceptance criteria the plan validator tagged as factory obligations; only these show as done at delivery. */
  factoryObligations?: number[];
  ticket?: TicketSpec;
  documents?: AgreedDocument[];
  changesDecision?: number[];
  prototype?: boolean;
  /** Why each dependency exists, by key: it needs that ticket's code or edits the same files. */
  dependencyReasons?: Record<string,string>;
  /** Each external input the ticket parses or validates: its accepted form and what happens to everything else. */
  inputs?: InputForm[];
  /** Separable slices with disjoint files that the lead Developer delegates as contributions in parallel and integrates. */
  team?: TeamSlice[];
}
export interface InputForm {input:string;accepted:string;otherwise:string}
export interface TeamSlice {key:string;files:string[];acceptance:string[]}
/** A document agreed at intake (ARCHITECTURE.md, an ADR): the factory commits it verbatim as the first commit of the outcome's candidate. */
export interface AgreedDocument { path: string; content: string }
/** Ticket text written by the Orchestrator, or `ref` to an existing issue/work item. */
export interface TicketSpec { title?: string; body?: string; ref?: string }

export type ControlRequest = { kind: 'pause' | 'resume' | 'cancel' }
  | { kind: 'amend'; outcome: string; acceptance: string[]; execution?: 'pause' | 'resume'; dependencies?: string[] };
export interface GoalStatus {
  phase: 'Intake' | 'Unfinished' | 'Delivered' | 'Completed' | 'Cancelled';
  delivered: number;
  completed:number;
  total: number;
  results?:{job:string;report:AssignmentResult;verification:NonNullable<Job['verification']>}[];
  delivery?: { candidate: string; job: string; invocation: string; directory: string; evidence: string[]; fingerprint?: string };
}
export interface Selection { active?: string; requested?: string; revision: number;
 backend?:import('./contracts/backend-selection.ts').BackendSelection;requestedBackend?:import('./contracts/backend-selection.ts').BackendSelection }
export interface Waiting extends AssignmentWait {
  factoryHook?:{toolCallId:string;checks?:number};
  candidateReview?: { candidate: string; base: string; policyHash: string; briefRevision: number; generation: number };
  verifierBriefRevision?:number;
  checkDeadline?:{index:number;timeoutMs:number;executable:string;args:string[];checkEnvironment?:string;checkInputs?:string};
  checkFixture?:{index:number;candidate:string;base:string;policyHash:string;briefRevision:number};
  checkLifecycle?: 'owned-processes';
  invocation: string;
  directory: string;
  attempts?: number;
}
export interface Diagnosis { cause: string; changedApproach: string; evidence: string[] }

interface CandidateRejection {
  candidate:string;base:string;policyHash:string;briefRevision:number;evidence:string;findings:string[];
}

export interface Job extends Brief {
  rejectedSourceReview?: CandidateRejection;
  rejectedCandidate?: CandidateRejection & {checkEnvironment?:string;
    checkIndex?:number;checkInputs?:string;checkInvocation?:string;reviewFeedbackSignature?:string;
    lifecycleRetry?:'admitted'|'awaiting-live'|'observed-live';checkFailure?:string };
  assignment?:AssignmentOrigin;
  contributions?:string[];
  pausedBy?:string;
  artifactDirectory?:string;
  result?:AssignmentResult;
  instructions?:InstructionSnapshot;
  coordinationRequest?: NonNullable<Intake['coordination']>;
  supersedes?: string;
  /** The agreed documents the factory committed before the Developer started. */
  seededDocuments?: { commit: string; paths: string[] };
  /** The goal's planning security pass; a required review needs a security section in the Verifier's pass. */
  securityReview?: import('./contracts/review.ts').SecurityReview;
  goalReview?: GoalReview;
  goal?: { intake: string; key: string; outcome: string; acceptance: string[] | {index: number; text: string}[]; covers: number[] };
  ticketSource?: RetainedIssue;
  /** The owner's own messages, for the roles whose work or verdict covers the whole goal (#1076). */
  ownerRequest?: string[];
  id: string;
  phase: string;
  revision: number;
  generation: number;
  workspace?: Workspace;
  candidate?: string;
  checkIndex?: number;
  verificationPolicy?: string;
  invocation?: { kind: 'developer' | 'verifier' | 'check'; spec: Invocation; handle?: Handle; goalReview?: GoalReview;feedbackSignature?:string;reviewFeedbackSignature?:string };
  production?: boolean;
  mergeReview?:MergeReviewRequest;
  mergePreservation?:MergePreservation;
  waitingFor?: 'requirements' | 'external' | 'contributions';
  waiting?: Waiting;
  evidence?: { invocation: string; directory: string; candidate: string; base: string; check: string;
    policyHash?: string; environment?:string; elapsedMs?:number; stage?: 'candidate' | 'integration'; checkIndex?: number; timing?: VerificationTiming;
    command?: { executable: string; args: string[]; cwd: string; timeoutMs?: number } }[];
  feedback?: string[];
  developerFeedbackSignature?:string;
  glassboxFeedback?:string[];
  developerGlassboxFeedbackSignature?:string;
  glassboxFeedbackRefs?:{review:string;revision:number}[];
  feedbackEvidence?: string[];
  development?: { candidate: string; invocation: string; directory: string; summary: string; evidence: string[]; assumptions: string[]; briefRevision?: number; diagnosis?: Diagnosis }[];
  recovery?: { attempts: number; lastEvent: string };
  reviewFailures?: number;
  measurementFailures?: number;
  deliveredCommit?: string;
  satisfaction?: { target: string; briefRevision: number; policyHash: string };
  verification?: { candidate: string; base: string; invocation: string; directory: string; evidence: string[]; policyHash?: string; briefRevision?: number;
    resultFingerprint?:string;
    goal?: { intake: string; fingerprint: string; evidence: string[] };
    merge?:MergePreservation };
  retryAfter?: number;
  control?: ControlRequest;
  controlRevision?: number;
  observationFailures?: number;
  lastError?: string;
  suspended?: boolean;
  briefRevision?: number;
}

export interface TemporalWorkerBinding {
  address: string;
  namespace: string;
  taskQueue: string;
  identity: string;
}

export interface RunnerOwner extends LaunchIdentity {
  pid:number; identity:string; protocol?:number; temporal?:TemporalWorkerBinding;
  installation?:string; terminal?:string; stopped?:boolean;
}

class SelectionChanged extends Error {
  constructor(){super('Another request came in at the same moment. Nothing was changed by this one. Try again.');}
}

/** Work came in for a project while it was being removed, from a process that does not know about the removal. */
export class ProjectWorkAdded extends Error{
  constructor(project:string,added:string[]){
    super(`New work came in for project ${project} during its removal: ${added.join(', ')}. That work and the project's records stay. End it, then run the removal again.`);
  }
}

/** The refusal names the command that does call the work off, because a request under way is cancelled, not discarded. */
export const notDiscarded=(id:string)=>`Only an unanswered plan or a settled conversation can be discarded. To call off a request that is being planned or built: crucible cancel --intake ${id}`;

export class FactoryStore {
  private readonly database: DatabaseSync;
  private readonly repositories: RepositoryOwnership;
  readonly filename: string;
  private readonly state: string;

  constructor(filename: string, {readOnly=false,copiedState=false,readTimeout=undefined as number|undefined} = {}) {
    this.filename = filename;
    this.state = dirname(filename);
    readOnly ||= copiedState;
    this.database = readOnly?openReadOnlyDatabase(filename,copiedState,readTimeout):new DatabaseSync(filename);
    this.repositories = new RepositoryOwnership(filename);
    if(readOnly)return;
    initializeFactorySchema(this.database);
  }

  claimRunner(temporal?: TemporalWorkerBinding, installation?: string,
    lifecycle?: Pick<RunnerOwner,'state'|'terminal'|'launchEnvironment'>): () => void {
    const owner = { pid: process.pid, identity: processIdentity(process.pid), token: randomUUID(),
      protocol: temporal ? TEMPORAL_WORKER_PROTOCOL : RUNNER_PROTOCOL, ...nativeLaunchIdentity(),
      ...(temporal ? { temporal } : {}), ...(installation ? { installation } : {}), ...lifecycle };
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const row = this.database.prepare('SELECT owner FROM runner_lock WHERE id = 1').get();
      if (row) {
        const previous = JSON.parse(String(row.owner));
        if (!previous.stopped && processIdentity(previous.pid) === previous.identity) throw new Error('A factory runner is already running');
      }
      this.database.prepare('INSERT OR REPLACE INTO runner_lock VALUES (1, ?)').run(JSON.stringify(owner));
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
    return () => {
      if (lifecycle) this.database.prepare('UPDATE runner_lock SET owner = ? WHERE id = 1 AND owner = ?')
        .run(JSON.stringify({...owner,stopped:true}),JSON.stringify(owner));
      else this.database.prepare('DELETE FROM runner_lock WHERE id = 1 AND owner = ?').run(JSON.stringify(owner));
    };
  }

  runnerIsAlive(): boolean {
    const row = this.database.prepare('SELECT owner FROM runner_lock WHERE id = 1').get();
    if (!row) return false;
    const owner = JSON.parse(String(row.owner));
    return !owner.stopped && processIdentity(owner.pid) === owner.identity;
  }

  runnerOwner(): RunnerOwner | undefined {
    const row=this.database.prepare('SELECT owner FROM runner_lock WHERE id=1').get();
    return row?JSON.parse(String(row.owner)):undefined;
  }

  private legacyAdmission() {
    const reservations = new Map<string, DatabaseSync | undefined>();
    return {
      insert: (job: Job): void => {
        const row = this.database.prepare('SELECT document FROM projects WHERE id=?').get(job.project);
        if (row) {
          const { repo } = JSON.parse(String(row.document)) as Project;
          if (!reservations.has(repo)) reservations.set(repo, this.repositories.reserveLegacyAdmission(repo));
        }
        this.database.prepare('INSERT INTO jobs VALUES (?, ?)').run(job.id, JSON.stringify(job));
      },
      [Symbol.dispose]: (): void => {
        for (const reservation of reservations.values()) reservation?.close();
      },
    };
  }

  accept(brief: Brief): Job {
    const job: Job = { ...brief, id: randomUUID(), phase: 'Queued', revision: 0, generation: 1, briefRevision: 1 };
    using admission = this.legacyAdmission();
    this.database.exec('BEGIN IMMEDIATE');
    try {
      this.assertNotRemoving(job.project);
      admission.insert(job);
      this.database.prepare('INSERT INTO events (job_id, type, recorded_at) VALUES (?, ?, ?)')
        .run(job.id, 'accepted', new Date().toISOString());
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
    return job;
  }

  /** Call inside the transaction that adds work: removal takes its lock first, then waits for the transactions that were under way. */
  private assertNotRemoving(project:string):void{
    if(fileLocked(projectRemovalLock(this.state,project)))
      throw Error(`Project ${project} is being removed right now, so it takes no new work. Wait until the removal ends. To keep using the project, register it again with crucible init.`);
  }

  /** The work recorded for a project: its goals and assignments. Waits for transactions that were under way. */
  projectWork(project:string):string[]{
    return this.atomically(()=>this.recordedWork(project));
  }
  private recordedWork(project:string):string[]{
    return [...this.intakes(project),...this.list(project)].map(item=>item.id).sort();
  }

  /** Reads and writes that no other process may come between. */
  private atomically<T>(run:()=>T):T{
    if(this.database.isTransaction)return run();
    this.database.exec('BEGIN IMMEDIATE');
    try{const value=run();this.database.exec('COMMIT');return value;}
    catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  createIntake(project: string, message: string, temporal?: { brief?: NonNullable<Intake['brief']>; backend?: Intake['temporalBackend'];
    project?: Project; projectConfigFile?: string; retryFrom?: Intake['retryFrom']; instructions?: InstructionSnapshot;
    planningArchitectureRules?: Intake['planningArchitectureRules']; superagent?: Intake['superagent']; requestedIssue?: Intake['requestedIssue'];
    continuation?:Pick<Intake,'plan'|'notes'|'sources'|'continuedDependantsOf'>;
    /** Throws when the same request was stored meanwhile; runs in the transaction that stores this one (#1359). */ stillNew?:()=>void },retainedDelivery?:Project['delivery']): Intake {
    if (typeof message !== 'string' || !message.trim()) throw new Error('Intake needs a user message');
    return this.atomically(()=>{
      this.assertNotRemoving(project);
      const explicit=temporal?.project;
      if(explicit){
        if(explicit.id!==project)throw Error('Submission project does not match its registered repository and target');
        if(!explicit.delivery)this.database.prepare('INSERT OR IGNORE INTO projects VALUES (?, ?)').run(project, JSON.stringify(explicit));
        this.assertTemporalProject(project, explicit, retainedDelivery);
      }else this.project(project);
      const projectConfigFile=temporal?.projectConfigFile??explicit?.configFile;
      const intake: Intake = { id: randomUUID(), project, revision: 0, messages: [{ role: 'user', content: message }],
        notes: '', pending: !temporal?.brief, ready: !!temporal?.brief,
        ...(temporal?.retryFrom?{retryFrom:temporal.retryFrom}:{}),
        ...(temporal?.instructions?{instructions:temporal.instructions}:{}),
        ...(temporal?.planningArchitectureRules?{planningArchitectureRules:temporal.planningArchitectureRules}:{}),
        ...(temporal?.superagent?{superagent:temporal.superagent}:{}),
        ...(temporal?.requestedIssue?{requestedIssue:temporal.requestedIssue}:{}),
        ...(projectConfigFile?{projectConfigFile}:{}),
        ...(temporal ? { brief: temporal.brief, temporalBackend: temporal.backend, ...(explicit?{temporalProject:explicit}:{}), ...temporal.continuation } : {}) };
      temporal?.stillNew?.();
      return this.insertIntake(intake);
    });
  }

  private insertIntake(intake:Intake):Intake{
    const release=activeRelease(this.state)?.id;
    // A goal that goes on with another one's request still owes the pull request that was asked for there.
    const source=intake.retryFrom?.intake??intake.continuedDependantsOf??intake.continuationOf;
    const wanted=source===undefined?undefined:this.pullRequest(source)?.wanted;
    const repositoryRoute=this.repositoryRoute(intake);
    const record={...intake,...(release?{release}:{}),...(wanted?{pullRequest:{wanted}}:{}),...(repositoryRoute?{repositoryRoute}:{})};
    this.database.prepare('INSERT INTO intakes VALUES (?, ?)').run(record.id,JSON.stringify(record));
    return record;
  }

  /** A repository that cannot be read has no route to record; the goal's start then says what is wrong with it. */
  private repositoryRoute(intake:Intake):string|undefined{
    try{return this.temporalRouteForRepository((intake.temporalProject??this.project(intake.project)).repo)?.attempt;}catch{return;}
  }

  /** Recheck the offer while claiming its tickets and inserting the delegated plan in the same transaction. */
  claimDependentIntake(rerun:Intake,prepare:()=>import('./state/retry-types.ts').DependentDraft|undefined):Intake|undefined{
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const draft=prepare();
      if(!draft){this.database.exec('COMMIT');return;}
      const {source,project,brief,plan,notes,sources,tickets}=draft;
      validatePlan(plan,brief.acceptance);
      const intake=this.createIntake(rerun.project,source===rerun.id?`Continue the tickets of ${rerun.id} without its cancelled ones.`:
        `Continue dependent tickets after ${rerun.id} delivered.`,{
        project,brief,backend:rerun.temporalBackend,projectConfigFile:rerun.projectConfigFile,
        continuation:{continuedDependantsOf:source,plan,notes,sources},
      },this.intake(source).temporalProject?.delivery);
      for(const binding of tickets){
        const {settlement:_settlement,answerableNotice:_notice,ciEvidence:_ci,...ticket}=binding;
        this.claimTicket({...ticket,intake:intake.id});
      }
      this.database.exec('COMMIT');
      return intake;
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  continueIntakePlanning(id:string,revision:number,message:string,project:Project,backend:Intake['temporalBackend'],superagent?:SuperagentReply):Intake {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const parent=this.intake(id);
      if(parent.revision!==revision)throw Error('Stale intake revision');
      this.assertTemporalProject(parent.project,project,parent.temporalProject?.delivery);
      if(!message.trim()||!runningQuestion(parent))throw Error('This goal has no unanswered planning question. Start separate work with crucible intake <project.json> <message.txt>.');
      const existing=this.intakes(parent.project).find(item=>item.continuationOf===id&&!item.dashboardDismissedAt);
      if(existing){
        if(existing.messages[existing.continuationMessageIndex??parent.messages.length]?.content!==message)
          throw Error(`Continue the open planning turn with crucible intake <project.json> <answers.txt> ${existing.id}.`);
        this.database.exec('COMMIT');
        return existing;
      }
      if(parent.startWait)this.database.prepare('UPDATE intakes SET document = ? WHERE id = ?')
        .run(JSON.stringify({...parent,startWait:undefined,start:false,revision:parent.revision+1}),id);
      const assigned=parent.plan??(parent.brief?[parent.brief]:[]);
      const tickets=this.tickets(id).flatMap(binding=>binding.ticket?[binding.ticket.url]:[]);
      const linked: Intake={id:randomUUID(),project:parent.project,revision:0,continuationOf:id,
        continuationMessageIndex:parent.messages.length,
        messages:[...parent.messages,{role:'user',content:message,...superagentReplyFields(superagent)}],pending:true,ready:false,
        notes:[parent.notes,`Planning continuation of ${id}. Work already assigned there: ${assigned.map(item=>item.outcome).concat(tickets).join(', ')}. Plan only the unanswered part of the request. Use the existing goal's controls for any change to assigned work.`].filter(Boolean).join('\n\n'),
        instructions:parent.instructions,temporalBackend:backend,temporalProject:project,
        projectConfigFile:parent.projectConfigFile??project.configFile};
      const record=this.insertIntake(linked);
      this.database.exec('COMMIT');
      return record;
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  automaticRecoverySourceHold(id:string):string|undefined {
    const source=this.intake(id);
    // An intake of the terminal planner chat (up to 1.5.0) keeps its hold; its unfinished input has nobody left to finish it.
    if(!source.native&&source.pending||source.native?.temporalControl)
      return 'Retained human input or a control is pending';
    if(source.native?.discussionOnly||source.native?.codexGoalPaused)return 'Explicit foreground hold is retained';
    if(this.temporalAdmissionControl(id).held)return 'New Temporal admission is held for this repository';
  }

  private automaticRecoverySourceFingerprint(source:Intake):string {
    const {project,brief,plan,notes,sources,temporalProject,temporalBackend,temporalAdmission}=source;
    // Activity, instruction and report observations advance the native intake's
    // revision without changing its accepted goal. Controls are checked live.
    return createHash('sha256').update(JSON.stringify({project,brief,plan,notes,sources,
      temporalProject,temporalBackend,temporalAdmission})).digest('hex');
  }

  private assertAutomaticRecoverySource(intake:Intake):void {
    const identity=intake.automaticRecovery;if(!identity)return;
    if(identity.blocked)throw Error('Automatic recovery capture remains blocked: '+identity.blocked);
    const source=this.intake(identity.intake),admission=source.temporalAdmission;
    if(source.project!==intake.project||this.automaticRecoverySourceFingerprint(source)!==identity.sourceFingerprint||
      admission?.workflowId!==identity.workflowId||admission.runId!==identity.runId)
      throw Error('Automatic recovery source changed before admission');
    const held=this.automaticRecoverySourceHold(source.id);if(held)throw Error(held);
  }

  /** A delivery branch must be allowed by the registered project, unless it is the one this intake already holds. */
  private assertTemporalProject(id: string, supplied: Project, retained?: Project['delivery']): void {
    const registered = this.project(id);
    const scope=supplied.delivery;
    const approved=!scope||retained&&isDeepStrictEqual(scope,retained)||
      registered.deliveryBranches?.some(pattern=>scope.branch.startsWith(pattern.slice(0,-1)));
    if (supplied.id !== id || supplied.repo !== registered.repo || (scope?.integration??supplied.target)!==registered.target||
        scope&&(scope.branch!==supplied.target||!approved)) {
      throw new Error('Submission project does not match its registered repository and target');
    }
  }

  /** The item the request named, kept when the goal's tickets work on it and none is bound to it (#1238). */
  requestedTicket(intake:string):import('./contracts/ticket-binding.ts').TicketBinding|undefined{
    try{
      const row=this.database.prepare('SELECT document FROM tickets WHERE intake = ? AND outcome = ?').get(intake,requestedOutcome);
      return row&&JSON.parse(String(row.document));
    }catch(error){if(/no such table/.test(String(error)))return;throw error;}
  }

  /** Tracker tickets bound to a goal's outcomes, in creation order. */
  tickets(intake: string): import('./contracts/ticket-binding.ts').TicketBinding[] {
    try {
      return this.database.prepare('SELECT document FROM tickets WHERE intake = ? AND outcome <> ? ORDER BY rowid').all(intake,requestedOutcome)
        .map(row => JSON.parse(String(row.document)));
    } catch (error) { if (/no such table/.test(String(error))) return []; throw error; } // A read-only older store.
  }

  /** One dashboard read of bindings in the same order as tickets(). */
  dashboardTickets(): Map<string,import('./contracts/ticket-binding.ts').TicketBinding[]> {
    const groups=new Map<string,import('./contracts/ticket-binding.ts').TicketBinding[]>();
    try {
      for(const row of this.database.prepare('SELECT intake, document FROM tickets WHERE outcome <> ? ORDER BY rowid').iterate(requestedOutcome)){
        const id=String(row.intake),binding=JSON.parse(String(row.document)) as import('./contracts/ticket-binding.ts').TicketBinding;
        const group=groups.get(id);
        if(group)group.push(binding);
        else groups.set(id,[binding]);
      }
    }catch(error){if(!/no such table/.test(String(error)))throw error;}
    return groups;
  }

  ticketLandings(project:string):Map<string,TicketLanding>{
    try {
      return new Map(this.database.prepare('SELECT ticket,document FROM ticket_landings WHERE project=?').all(project)
        .map(row=>[String(row.ticket),JSON.parse(String(row.document)) as TicketLanding]));
    }catch(error){if(/no such table/.test(String(error)))return new Map();throw error;}
  }

  recordTicketLanding(project:string,ticket:string,record:TicketLanding):boolean{
    return !!this.database.prepare(`INSERT INTO ticket_landings VALUES (?,?,?)
      ON CONFLICT(project,ticket) DO UPDATE SET document=excluded.document
      WHERE json_extract(ticket_landings.document,'$.commit') IS NULL OR
        json_extract(excluded.document,'$.commit') IS NOT NULL AND (
          json_extract(ticket_landings.document,'$.commit') IS NOT json_extract(excluded.document,'$.commit') OR
          json_extract(ticket_landings.document,'$.base') IS NOT json_extract(excluded.document,'$.base')
        )`).run(project,ticket,JSON.stringify(record)).changes;
  }

  /** Inserts a binding only if the outcome has none yet; returns whether this caller owns it. */
  claimTicket(binding: import('./contracts/ticket-binding.ts').TicketBinding): boolean {
    return Number(this.database.prepare('INSERT OR IGNORE INTO tickets VALUES (?, ?, ?)')
      .run(binding.intake, binding.outcome, JSON.stringify(binding)).changes) === 1;
  }

  /**
   * Notes the existing tickets a plan takes, unless another goal still works on one: the check and the claim are one transaction, so of
   * two plans that start at once only the first gets it (portal fault 142). Returns the ticket that is `taken`.
   */
  reserveTickets(bindings:import('./contracts/ticket-binding.ts').TicketBinding[],taken:(binding:import('./contracts/ticket-binding.ts').TicketBinding)=>boolean):import('./contracts/ticket-binding.ts').TicketBinding|undefined{
    this.database.exec('BEGIN IMMEDIATE');
    try{
      const held=this.database.prepare(`SELECT document FROM tickets WHERE json_extract(document,'$.ticket') IS NOT NULL
        AND json_extract(document,'$.settlement') IS NULL ORDER BY rowid`).all().map(row=>JSON.parse(String(row.document)) as import('./contracts/ticket-binding.ts').TicketBinding).find(taken);
      if(!held)for(const binding of bindings)this.claimTicket(binding);
      this.database.exec('COMMIT');
      return held;
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  reclaimTicket(binding:import('./contracts/ticket-binding.ts').TicketBinding,owner:NonNullable<import('./contracts/ticket-binding.ts').TicketBinding['owner']>):boolean{
    return this.database.prepare(`UPDATE tickets SET document=json_set(document,'$.owner',json(?))
      WHERE intake=? AND outcome=? AND json_extract(document,'$.pending')=1 AND json_extract(document,'$.owner') IS json(?)`)
      .run(JSON.stringify(owner),binding.intake,binding.outcome,binding.owner?JSON.stringify(binding.owner):null).changes===1;
  }

  /** Claim an owner-hold notice before calling the external tracker. */
  claimTicketNotice(intake:string,outcome:string,notice:string):boolean{
    return this.database.prepare(`UPDATE tickets SET document=json_set(document,'$.answerableNotice',?)
      WHERE intake=? AND outcome=? AND json_extract(document,'$.settlement') IS NULL
      AND json_extract(document,'$.answerableNotice') IS NOT ?`).run(notice,intake,outcome,notice).changes===1;
  }

  recordTicketCi(intake:string,outcome:string,identity:string,evidence:NonNullable<import('./contracts/ticket-binding.ts').TicketBinding['ciEvidence']>[string]):boolean{
    if(!/^[a-f0-9-]{36}$/.test(identity))throw Error('Invalid CI evidence identity');
    return this.database.prepare(`UPDATE tickets SET document=json_set(document,'$.ciEvidence',
      json_set(coalesce(json_extract(document,'$.ciEvidence'),'{}'),?,json(?)))
      WHERE intake=? AND outcome=? AND json_extract(document,?) IS NULL`).run('$.'+identity,JSON.stringify(evidence),
      intake,outcome,'$.ciEvidence.'+identity).changes===1;
  }

  markTicketCiCommented(intake:string,outcome:string,identity:string):void{
    if(!/^[a-f0-9-]{36}$/.test(identity))throw Error('Invalid CI evidence identity');
    const path='$.ciEvidence.'+identity;
    this.database.prepare(`UPDATE tickets SET document=json_set(document,?,json('true'))
      WHERE intake=? AND outcome=? AND json_type(document,?)='object'`)
      .run(path+'.commented',intake,outcome,path);
  }

  rememberCiBranch(cleanup:CiBranchCleanup):boolean{
    const {identity,repo}=cleanup.request;
    return this.database.prepare('INSERT OR IGNORE INTO ci_branch_cleanup VALUES (?,?,?)')
      .run(identity,repo,JSON.stringify(cleanup)).changes===1;
  }

  pendingCiBranches(repo?:string):CiBranchCleanup[]{
    try{
      return this.database.prepare('SELECT document FROM ci_branch_cleanup WHERE (? IS NULL OR repo=?) ORDER BY rowid')
        .all(repo??null,repo??null).map(row=>JSON.parse(String(row.document)) as CiBranchCleanup);
    }catch(error){if(/no such table/.test(String(error)))return [];throw error;}
  }

  forgetCiBranch(identity:string):void{
    this.database.prepare('DELETE FROM ci_branch_cleanup WHERE identity=?').run(identity);
  }

  rememberCiExportScope({repository,branchPrefix}:CiExportScope):void{
    this.database.prepare('INSERT OR IGNORE INTO ci_export_scopes VALUES (?,?)').run(repository,branchPrefix);
  }

  ciExportScopes():CiExportScope[]{
    try{
      return this.database.prepare('SELECT repository, branch_prefix FROM ci_export_scopes ORDER BY rowid').all()
        .map(row=>({repository:String(row.repository),branchPrefix:String(row.branch_prefix)}));
    }catch(error){if(/no such table/.test(String(error)))return [];throw error;}
  }

  forgetCiExportScope({repository,branchPrefix}:CiExportScope):void{
    this.database.prepare('DELETE FROM ci_export_scopes WHERE repository=? AND branch_prefix=?').run(repository,branchPrefix);
  }

  /** Give a failed post back to the next caller without clearing a newer claim. */
  releaseTicketNotice(intake:string,outcome:string,notice:string):void{
    this.database.prepare(`UPDATE tickets SET document=json_remove(document,'$.answerableNotice')
      WHERE intake=? AND outcome=? AND json_extract(document,'$.answerableNotice')=?`).run(intake,outcome,notice);
  }

  /** Publish the latest observations without overwriting notices or a concurrent settlement. */
  recordTicketNeedChecks(intake:string,outcome:string,checks:import('./contracts/ticket-need.ts').TicketNeedCheck[]):boolean{
    return this.database.prepare(`UPDATE tickets SET document=json_set(document,'$.needChecks',json(?))
      WHERE intake=? AND outcome=? AND (json_extract(document,'$.settlement') IS NULL OR
        (json_extract(document,'$.settlement.closeRetry') IS NOT NULL AND json_extract(document,'$.settlement.pending') IS NULL
          AND json_extract(document,'$.settlement.outcome') NOT IN ('Blocked','Cancelled')))`)
      .run(JSON.stringify(checks),intake,outcome).changes===1;
  }

  /** Tickets on a tracker, and goals that work for a requested item, without a recorded end, or with one the tracker did not confirm. */
  unsettledTickets():import('./contracts/ticket-binding.ts').TicketBinding[]{
    return this.database.prepare(`SELECT document FROM tickets WHERE (json_extract(document,'$.ticket') IS NOT NULL
      OR json_extract(document,'$.requestedBy') IS NOT NULL) AND json_extract(document,'$.pending') IS NULL AND (json_extract(document,'$.settlement') IS NULL
        OR json_extract(document,'$.settlement.pending')=1 OR json_extract(document,'$.settlement.error') IS NOT NULL) ORDER BY rowid`)
      .all().map(row=>JSON.parse(String(row.document)));
  }

  recordTicketCheckSuggestions(intake:string,outcome:string,suggestions:string[]):void{
    this.database.prepare(`UPDATE tickets SET document=json_set(document,'$.checkSuggestions',json(
      (SELECT json_group_array(value) FROM (
        SELECT value FROM json_each(document,'$.checkSuggestions')
        UNION SELECT value FROM json_each(?) ORDER BY value LIMIT 32))))
      WHERE intake=? AND outcome=?`).run(JSON.stringify(suggestions),intake,outcome);
  }

  claimTicketSettlement(intake:string,outcome:string,settlement:import('./contracts/ticket-binding.ts').TicketSettlement,previous?:import('./contracts/ticket-binding.ts').TicketSettlement):boolean{
    return this.database.prepare(`UPDATE tickets SET document=json_set(document,'$.settlement',json(?))
      WHERE intake=? AND outcome=? AND json_extract(document,'$.settlement') IS json(?)`)
      .run(JSON.stringify({...settlement,pending:true}),intake,outcome,previous?JSON.stringify(previous):null).changes===1;
  }

  finishTicketSettlement(intake:string,outcome:string,at:string,settlement?:import('./contracts/ticket-binding.ts').TicketSettlement):void{
    this.database.prepare(`UPDATE tickets SET document=${settlement?"json_set(document,'$.settlement',json(?))":"json_remove(document,'$.settlement')"}
      WHERE intake=? AND outcome=? AND json_extract(document,'$.settlement.pending')=1 AND json_extract(document,'$.settlement.at')=?`)
      .run(...(settlement?[JSON.stringify(settlement)]:[]),intake,outcome,at);
  }

  /** When a failed end is tried again; not while a try runs or after a newer one. */
  recordTicketRetry(intake:string,outcome:string,at:string,nextTry:string):void{
    this.database.prepare(`UPDATE tickets SET document=json_set(document,'$.settlement.nextTry',?)
      WHERE intake=? AND outcome=? AND json_extract(document,'$.settlement.pending') IS NULL AND json_extract(document,'$.settlement.at')=?`)
      .run(nextTry,intake,outcome,at);
  }

  /** Replaces a binding; with `unsettled` only while it has no settlement, returning whether it changed. */
  saveTicket(binding: import('./contracts/ticket-binding.ts').TicketBinding, { unsettled = false } = {}): boolean {
    const document=JSON.stringify(binding);
    // An asynchronous settlement can hold a snapshot from before the CI comment posted, or from before the board changed.
    const kept="CASE WHEN json_type(document,'$.ciEvidence')='object' THEN json_set(json(?1),'$.ciEvidence',json_extract(document,'$.ciEvidence')) ELSE json(?1) END";
    return Number(this.database.prepare(`UPDATE tickets SET document=CASE WHEN json_type(document,'$.board')='object'
      THEN json_set(${kept},'$.board',json_extract(document,'$.board')) ELSE json_remove(${kept},'$.board') END
      WHERE intake = ?2 AND outcome = ?3${unsettled ? " AND json_extract(document, '$.settlement') IS NULL" : ''}`)
      .run(document,binding.intake,binding.outcome).changes) === 1;
  }

  /** Tickets on a tracker that are at work or wait to reach the others, or whose board still shows a mark. */
  boardTickets():import('./contracts/ticket-binding.ts').TicketBinding[]{
    return this.database.prepare(`SELECT document FROM tickets WHERE json_extract(document,'$.ticket') IS NOT NULL AND json_extract(document,'$.pending') IS NULL
      AND (json_extract(document,'$.settlement') IS NULL OR json_extract(document,'$.board') IS NOT NULL OR (json_extract(document,'$.settlement.share') IS NOT NULL AND json_extract(document,'$.settlement.closed') IS NOT 1)) ORDER BY rowid`)
      .all().map(row=>JSON.parse(String(row.document)));
  }

  /** The tickets that are at work, or delivered and open until the team has their work. */
  openTickets():import('./contracts/ticket-binding.ts').TicketBinding[]{
    return this.database.prepare(`SELECT document FROM tickets WHERE json_extract(document,'$.ticket') IS NOT NULL AND (json_extract(document,'$.settlement') IS NULL
      OR json_extract(document,'$.settlement.pending')=1 OR (json_extract(document,'$.settlement.share') IS NOT NULL AND json_extract(document,'$.settlement.closed') IS NOT 1)) ORDER BY rowid`)
      .all().map(row=>JSON.parse(String(row.document)));
  }

  /** The tickets on a tracker that are not finished, or that ended after this time. */
  recentTickets(endedAfter:string):import('./contracts/ticket-binding.ts').TicketBinding[]{
    return this.database.prepare(`SELECT document FROM tickets WHERE json_extract(document,'$.ticket') IS NOT NULL AND (json_extract(document,'$.settlement') IS NULL
      OR json_extract(document,'$.settlement.pending')=1 OR (json_extract(document,'$.settlement.share') IS NOT NULL AND json_extract(document,'$.settlement.closed') IS NOT 1)
      OR unixepoch(coalesce(json_extract(document,'$.settlement.closedAt'),json_extract(document,'$.settlement.at')))>unixepoch(?)) ORDER BY rowid`)
      .all(endedAfter).map(row=>JSON.parse(String(row.document)));
  }

  /** The delivered tickets whose work the team does not have yet, also where the ticket itself is closed or on no tracker. */
  waitingShares():import('./contracts/ticket-binding.ts').TicketBinding[]{
    return this.database.prepare(`SELECT document FROM tickets WHERE json_extract(document,'$.settlement.share') IS NOT NULL
      AND json_extract(document,'$.settlement.share.ended') IS NULL AND json_extract(document,'$.settlement.pending') IS NULL ORDER BY rowid`)
      .all().map(row=>JSON.parse(String(row.document)));
  }

  /** Records what became of a delivered ticket, unless something else changed its settlement meanwhile. */
  replaceSettlement(intake:string,outcome:string,previous:import('./contracts/ticket-binding.ts').TicketSettlement,settlement:import('./contracts/ticket-binding.ts').TicketSettlement):boolean{
    return this.database.prepare(`UPDATE tickets SET document=json_set(document,'$.settlement',json(?))
      WHERE intake=? AND outcome=? AND json_extract(document,'$.settlement') IS json(?)`)
      .run(JSON.stringify(settlement),intake,outcome,JSON.stringify(previous)).changes===1;
  }

  /** Records what a ticket's board shows; without `board` nothing is left to take away. */
  recordTicketBoard(intake:string,outcome:string,board?:import('./contracts/ticket-binding.ts').TicketBoard):void{
    this.database.prepare(`UPDATE tickets SET document=${board?"json_set(document,'$.board',json(?))":"json_remove(document,'$.board')"} WHERE intake=? AND outcome=?`)
      .run(...(board?[JSON.stringify(board)]:[]),intake,outcome);
  }

  intake(id: string): Intake {
    const row = this.database.prepare('SELECT document FROM intakes WHERE id = ?').get(id);
    if (!row) throw new Error(`Unknown intake: ${id}`);
    return JSON.parse(String(row.document)) as Intake;
  }

  /** The pull request recorded for a goal; undefined also for a goal that is not there. */
  pullRequest(id:string):Intake['pullRequest']{
    const row=this.database.prepare("SELECT json_extract(document,'$.pullRequest') AS record FROM intakes WHERE id=?").get(id);
    return row?.record?JSON.parse(String(row.record)):undefined;
  }

  /**
   * Records a goal's pull request without advancing its revision, because the work itself does not change. With `seen` it writes only
   * while the record still says that, so what the worker read from the host never undoes what a person recorded meanwhile.
   */
  recordPullRequest(id:string,record:Intake['pullRequest'],seen?:{record:Intake['pullRequest']}):boolean{
    return this.atomically(()=>{
      if(seen&&!isDeepStrictEqual(this.pullRequest(id),seen.record))return false;
      return this.database.prepare(`UPDATE intakes SET document=${record?"json_set(document,'$.pullRequest',json(?))":"json_remove(document,'$.pullRequest')"} WHERE id=?`)
        .run(...(record?[JSON.stringify(record)]:[]),id).changes>0;
    });
  }

  /** Records what other people wrote about a goal's work, without advancing its revision: the work itself does not change. */
  recordRemarks(id:string,remarks:import('./contracts/remarks.ts').GoalRemarks):void{
    this.database.prepare("UPDATE intakes SET document=json_set(document,'$.remarks',json(?)) WHERE id=? AND json_extract(document,'$.remarks') IS NOT json(?)")
      .run(JSON.stringify(remarks),id,JSON.stringify(remarks));
  }

  /** How far each of these addresses was read, whichever goal it was read for. */
  remarksRead():Map<string,import('./contracts/remarks.ts').GoalRemarks['read'][string]>{
    const read=new Map<string,import('./contracts/remarks.ts').GoalRemarks['read'][string]>();
    for(const {url,value} of this.database.prepare("SELECT place.key AS url,place.value AS value FROM intakes,json_each(intakes.document,'$.remarks.read') AS place").all()){
      const next=JSON.parse(String(value)),known=read.get(String(url));
      if(!known||Date.parse(next.until)>=Date.parse(known.until))read.set(String(url),next);
    }
    return read;
  }

  /** The goals with a pull request that is asked for or known, and not merged yet. */
  awaitedPullRequests():Intake[]{
    return this.database.prepare(`SELECT document FROM intakes WHERE (json_extract(document,'$.pullRequest.wanted') IS NOT NULL OR json_extract(document,'$.pullRequest.url') IS NOT NULL)
      AND json_extract(document,'$.pullRequest.state') IS NOT 'merged' ORDER BY rowid`).all().map(row=>JSON.parse(String(row.document)));
  }

  /** The goals whose pull request is open, or was merged or closed after this time. */
  livePullRequests(endedAfter:string):Intake[]{
    return this.database.prepare(`SELECT document FROM intakes WHERE json_extract(document,'$.pullRequest.url') IS NOT NULL
      AND (json_extract(document,'$.pullRequest.state') IN ('open','draft') OR json_extract(document,'$.pullRequest.state') IN ('merged','closed')
      AND unixepoch(json_extract(document,'$.pullRequest.since'))>unixepoch(?)) ORDER BY rowid`).all(endedAfter).map(row=>JSON.parse(String(row.document)));
  }

  /** Every intake id, read without parsing a document. */
  intakeIds(): string[] {
    return this.database.prepare('SELECT id FROM intakes').all().map(row => String(row.id));
  }

  intakes(project?: string, decoded?:Map<string,Intake>): Intake[] {
    // The dashboard treats these records as immutable. Compare complete documents so
    // writes that preserve an intake revision are still visible on the next poll.
    const result:Intake[]=[];
    const stale=decoded&&new Set(decoded.keys());
    let remaining=16*1024*1024; // Bound retained JSON in code units, even with large transcripts.
    for(const row of this.database.prepare('SELECT document FROM intakes ORDER BY rowid').all()){
      const document=String(row.document);
      const item=decoded?.get(document)??JSON.parse(document) as Intake;
      if(project!==undefined&&item.project!==project)continue;
      result.push(item);
      if(decoded&&document.length<=remaining){
        stale!.delete(document);
        decoded.set(document,item);
        remaining-=document.length;
      }
    }
    if(stale)for(const document of stale)decoded!.delete(document);
    return result;
  }

  recentTemporalEvidenceIntakes(project:string){
    const rows=this.database.prepare(`
      SELECT document FROM (SELECT document,rowid FROM intakes ORDER BY rowid DESC LIMIT 128)
      WHERE json_extract(document,'$.project') = ?
        AND json_extract(document,'$.temporalAdmission.workflowType') = 'goalWorkflow'
        AND json_extract(document,'$.temporalAdmission.runId') IS NOT NULL
      ORDER BY rowid DESC LIMIT 7
    `).all(project);
    return {intakes:rows.slice(0,6).map(row=>JSON.parse(String(row.document)) as Intake),more:rows.length>6};
  }

  updateIntake(id: string, revision: number, changes: Partial<Omit<Intake, 'id' | 'project' | 'revision' | 'job' | 'jobs' | 'delegatedRevision' | 'temporalTurnHistory'>>,
    {discard=false}={}): Intake {
    this.database.exec('BEGIN IMMEDIATE');
    let reservation: DatabaseSync | undefined;
    try {
      const current = this.intake(id);
      if (current.revision !== revision) throw new Error('Stale intake revision');
      if(discard&&(current.temporalAdmission||current.job||current.jobs?.length||current.glassboxFollowups?.length||
        current.pending&&!unansweredPlannerChat(current)&&!isKeptRequest(current)||current.invocation||current.start))
        throw Error(notDiscarded(id));
      if (changes.temporalBackend?.admitted && current.temporalAdmission) throw new Error('The admitted Temporal backend is retained');
      if (changes.temporalProject) {
        if (current.temporalAdmission) throw new Error('The admitted Temporal project is retained');
        if(!isDeepStrictEqual(current.temporalProject?.delivery,changes.temporalProject.delivery))
          throw Error('An existing intake cannot change its delivery branch.');
        this.assertTemporalProject(current.project, changes.temporalProject, current.temporalProject?.delivery);
      }
      if (changes.pending && changes.messages?.at(-1)?.role === 'user') this.assertRetainedAssignmentRoute(current);
      if (current.job && (changes.brief !== undefined || changes.plan !== undefined || changes.ready === true)) {
        throw new Error('The delegated brief is retained; use a job amendment for corrections');
      }
      const response = changes.native?.response;
      if (response && JSON.stringify(response) !== JSON.stringify(current.native?.response)) {
        // A newly queued native reply needs the legacy Runner to apply it.
        reservation = this.repositories.reserveLegacyAdmission(this.project(current.project).repo);
      }
      const turn = current.temporalTurn;
      const archive = turn && (turn.startIssued || turn.runId) && Object.hasOwn(changes, 'temporalTurn') && !changes.temporalTurn;
      // Wherever a start is reset, the wait for a goal ends with it: a waiting plan never starts unapproved (public #58).
      const next = { ...current,
        // A planning turn that begins or ends is no longer the one kept during a pause.
        ...(changes.pending !== undefined && (current.waitsForResume || current.resumedAt) ? { waitsForResume: undefined, resumedAt: undefined } : {}),
        ...changes, revision: revision + 1,
        ...(changes.start === false && !Object.hasOwn(changes, 'startWait') ? { startWait: undefined } : {}),
        // A start that came back is no longer one that happened by itself, or that the owner gave.
        ...(changes.start === false ? { selfStarted: undefined, ownerStart: undefined, keptYolo: undefined } : {}),
        ...(archive ? { temporalTurnHistory: [...(current.temporalTurnHistory ?? []), turn] } : {}) };
      this.database.prepare('UPDATE intakes SET document = ? WHERE id = ?').run(JSON.stringify(next), id);
      this.database.exec('COMMIT'); return next;
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
    finally { reservation?.close(); }
  }

  private replaceIntakeRecord(intake:Intake,next:Intake):boolean {
    const document=this.database.prepare('SELECT document FROM intakes WHERE id=?').get(intake.id)?.document;
    if(typeof document!=='string'||!isDeepStrictEqual(JSON.parse(document),intake))return false;
    // Admission and its start claim can change without advancing the intake revision.
    return this.database.prepare('UPDATE intakes SET document=? WHERE id=? AND document=?')
      .run(JSON.stringify(next),intake.id,document).changes>0;
  }

  markDeliveryStartCancellation(intake:Intake):boolean {
    const state=deliveryState(intake);
    if(state.kind!=='starting'&&state.kind!=='never-started')return false;
    return this.replaceIntakeRecord(intake,{...intake,temporalAdmission:{...state.admission,cancelStartRequested:true}});
  }

  settleUnstartedDelivery(intake:Intake,attempt:string,reason:string):boolean {
    const route=this.temporalRouteForIntake(intake.id),state=deliveryState(intake);
    if(route?.attempt!==attempt||state.kind==='running'||state.kind==='ended'||state.kind==='idle'||state.kind==='waiting')return false;
    return this.replaceIntakeRecord(intake,{...intake,revision:intake.revision+1,start:false,selfStarted:undefined,
      deliveryStartAt:undefined,deliveryStartFailure:reason,
      deliveryStartWasIssued:state.kind==='queued'?undefined:true,
      temporalAdmission:undefined,temporalGoalManifest:undefined});
  }

  /** Notes on the planning turn why its plan could not be started, or clears it. It advances no revision, since the turn may still be read back. */
  noteStartProblem(id:string,startProblem?:string):void {
    const intake=this.intake(id),turn=intake.temporalTurn;
    if(turn&&turn.startProblem!==startProblem)this.replaceIntakeRecord(intake,{...intake,temporalTurn:{...turn,startProblem}});
  }

  /** Gives a start back to the owner with a question. A request that changed meanwhile keeps its start: issuing one does not advance the revision. */
  returnStart(intake:Intake,question:string):boolean {
    return this.replaceIntakeRecord(intake,{...intake,revision:intake.revision+1,start:false,ownerStart:undefined,selfStarted:undefined,startWait:undefined,deliveryStartAt:undefined,
      // An admission that never issued its start names the old revision: the owner's own start makes a new one.
      temporalAdmission:undefined,temporalGoalManifest:undefined,messages:[...intake.messages,{role:'assistant',content:question,ownerPending:true}]});
  }

  requestIntakeMessage(id: string, message: string, temporal?: { revision: number; backend: Intake['temporalBackend']; project?: Project; superagent?:SuperagentReply }): Intake {
    const current = this.intake(id);
    if (temporal && current.revision !== temporal.revision) throw new Error('Stale intake revision');
    if(current.dashboardDismissedAt)throw Error('This conversation has been closed. Start a new intake.');
    if (typeof message !== 'string' || !message.trim()) throw new Error('Intake needs a user message');
    if (current.pending || current.invocation) throw new Error('Wait for the current intake turn before replying');
    const next = this.updateIntake(id, current.revision, { messages: [...current.messages, { role: 'user', content: message,
      ...superagentReplyFields(temporal?.superagent) }],
      ...(temporal ? { temporalBackend: temporal.backend, ...(temporal.project ? { temporalProject: temporal.project,
        projectConfigFile: current.projectConfigFile??temporal.project.configFile } : {}) } : {}),
      pending: true, ready: false, temporalTurn: undefined, temporalTurnInvocation: undefined, temporalTurnIssue: undefined, retryAfter: undefined, lastError: undefined,
      ...planOnlyAfter(current,message,!temporal?.superagent||temporal.superagent.start),
      start:false,ownerStart:undefined,startWait:undefined,deliveryStartAt:undefined,deliveryStartFailure:undefined,deliveryStartWasIssued:undefined,deliveryStartReissued:undefined,
      intentRevision: current.job ? (this.get(current.job).controlRevision ?? 0) : undefined,
      intentRevisions: Object.fromEntries(this.conversationAssignments(current).map(job => [job.id, job.controlRevision ?? 0])) });
    // The plan is made again and may drop a ticket that was reserved for it. Its start reserves them anew.
    if (!next.temporalAdmission) this.database.prepare(`DELETE FROM tickets WHERE intake=? AND json_extract(document,'$.ticket') IS NOT NULL
      AND json_extract(document,'$.pending')=1`).run(id);
    return next;
  }

  conversationJobs(intake: Intake): Job[] {
    return [...new Set([...(intake.jobs ?? (intake.job ? [intake.job] : [])),...(intake.glassboxFollowups??[]).map(item=>item.job)])].map(id => this.get(id));
  }

  goalStatus(id: string): GoalStatus {
    const intake = this.intake(id);
    if (intake.withdrawn) return { phase: 'Cancelled', delivered: 0, completed: 0, total: 0 };
    const jobs = this.conversationJobs(intake), delivered = jobs.filter(job => job.phase === 'Delivered').length;
    const completed=jobs.filter(verifiedResult),results=completed.map(job=>({job:job.id,report:job.result!,verification:job.verification!}));
    const status: GoalStatus = { phase: jobs.length ? 'Unfinished' : 'Intake', delivered,completed:completed.length,total: jobs.length,...(results.length?{results}:{}) };
    if (!jobs.length || delivered+completed.length !== jobs.length) return status;
    const resultFinal=completed.find(job=>jobs.length===1||job.verification?.goal?.fingerprint===goalReview(this,job)?.fingerprint&&!!job.verification?.goal);
    if(resultFinal)return {...status,phase:'Completed'};
    const final = jobs.find(job => job.verification?.candidate === job.deliveredCommit
      && (jobs.length === 1 || (job.verification?.goal && job.verification.goal.fingerprint === goalReview(this, job)?.fingerprint)));
    if (!final?.verification) return status;
    return { ...status, phase: 'Delivered', delivery: { candidate: final.deliveredCommit!, job: final.id,
      invocation: final.verification.invocation, directory: final.verification.directory,
      evidence: final.verification.goal?.evidence ?? final.verification.evidence,
      fingerprint: final.verification.goal?.fingerprint } };
  }

  get(id: string): Job {
    const row = this.database.prepare('SELECT document FROM jobs WHERE id = ?').get(id);
    if (!row) throw new Error(`Unknown job: ${id}`);
    return JSON.parse(String(row.document)) as Job;
  }

  list(project?: string): Job[] {
    return this.database.prepare('SELECT document FROM jobs ORDER BY rowid').all()
      .map(row => JSON.parse(String(row.document)) as Job)
      .filter(job => project === undefined || job.project === project);
  }

  assignContributions(id:string,revision:number,base:string,requested:unknown):Job{
    using admission = this.legacyAdmission();
    this.database.exec('BEGIN IMMEDIATE');
    try{
      const parent=this.get(id);
      if(parent.revision!==revision||parent.control||parent.phase!=='Working'||parent.invocation?.kind!=='developer')
        throw Error('Only the current owning invocation can assign contributions');
      validateAssignments(requested,parent);
      const ids=new Map(requested.map(item=>[item.key,randomUUID()]));
      const children:Job[]=requested.map(item=>({id:ids.get(item.key)!,project:parent.project,
        effect:item.effect??parent.effect,outcome:item.outcome,acceptance:item.acceptance,
        dependencies:(item.dependencies??[]).map(key=>ids.get(key)!),context:parent.context,instructions:parent.instructions,sources:parent.sources,
        assignment:{parent:id,owner:parent.assignment?.owner??id,key:item.key,invocation:parent.invocation!.spec.id,base},
        phase:'Queued',revision:0,generation:1,briefRevision:1}));
      const next={...parent,phase:'Waiting',waitingFor:'contributions' as const,invocation:undefined,
        contributions:[...(parent.contributions??[]),...children.map(child=>child.id)],revision:parent.revision+1};
      for(const child of children){
        admission.insert(child);
        this.database.prepare('INSERT INTO events (job_id,type,recorded_at,details) VALUES (?,?,?,?)')
          .run(child.id,'assigned',new Date().toISOString(),JSON.stringify(child.assignment));
      }
      this.database.prepare('UPDATE jobs SET document=? WHERE id=?').run(JSON.stringify(next),id);
      this.database.prepare('INSERT INTO events (job_id,type,recorded_at,details) VALUES (?,?,?,?)')
        .run(id,'contributions-assigned',new Date().toISOString(),JSON.stringify({invocation:parent.invocation!.spec.id,children:children.map(child=>child.id),base}));
      this.database.exec('COMMIT');return next;
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  descendants(id:string):Job[]{
    const jobs=this.list(this.get(id).project),seen=new Set([id]),result:Job[]=[],pending=[id];
    while(pending.length){const parent=pending.shift()!;for(const child of jobs.filter(job=>job.assignment?.parent===parent)){
      if(seen.has(child.id))throw Error('Assignment ownership contains a cycle');
      seen.add(child.id);result.push(child);pending.push(child.id);
    }}
    return result;
  }

  conversationAssignments(intake:Intake):Job[]{
    return [...new Map(this.conversationJobs(intake).flatMap(job=>[job,...this.descendants(job.id)]).map(job=>[job.id,job])).values()];
  }

  private validateDependencies(project: string): void {
    const jobs = new Map(this.list(project).map(job => [job.id, job]));
    const visiting = new Set<string>(), visited = new Set<string>();
    const visit = (id: string): void => {
      const job = jobs.get(id);
      if (!job) throw new Error('Dependencies must identify jobs in the same project');
      if (visiting.has(id)) throw new Error('Dependency changes create a cycle');
      if (visited.has(id)) return;
      visiting.add(id);
      for (const dependency of [...job.dependencies,...(job.contributions??[])]) visit(dependency);
      visiting.delete(id); visited.add(id);
    };
    for (const id of jobs.keys()) visit(id);
  }

  /** Registers a project or refreshes its record. An ID stays with its repository (`moveProjects` is the one way to change it). */
  registerProject(project: Project,{ifAbsent=false}={}): void {
    const row = this.database.prepare('SELECT document FROM projects WHERE id = ?').get(project.id);
    if (row) {
      const previous = JSON.parse(String(row.document)) as Project;
      assertProjectFolder(previous,project);
      if(ifAbsent)return;
      project={...project,modelPreferences:previous.modelPreferences??project.modelPreferences};
      if ((previous.repo !== project.repo || previous.target !== project.target) && this.list(project.id).length) {
        throw new Error('Use a new project identity when changing an existing assignment repository or target');
      }
    }
    if(ifAbsent)this.database.prepare('INSERT OR IGNORE INTO projects VALUES (?, ?)').run(project.id,JSON.stringify(project));
    else this.database.prepare('INSERT OR REPLACE INTO projects VALUES (?, ?)').run(project.id, JSON.stringify(project));
  }

  /**
   * Moves a project whose folder was renamed or moved, with every other ID of that folder. Their goals follow: what they recorded about
   * the old folder names the new one. The caller has established that the old folder is gone and that no unfinished goal works there.
   * `along` moves what other files record about the folder; nothing moves when it fails.
   */
  moveProjects(project:Project,along?:(from:string)=>void):void{
    this.database.exec('BEGIN IMMEDIATE');
    try{
      const from=this.project(project.id).repo;
      const moved=<T extends string|undefined>(path:T):T=>(path!==undefined&&insidePath(from,path)?join(project.repo,relative(canonicalPath(from),canonicalPath(path))):path) as T;
      for(const registered of this.projects().filter(item=>samePath(item.repo,from))){
        const next=registered.id===project.id?project:{...registered,repo:project.repo,configFile:moved(registered.configFile)};
        if(this.list(next.id).length)throw Error(`Project ${next.id} has legacy Runner assignments, so it cannot move. Rename its folder back to ${from}.`);
        this.database.prepare('UPDATE projects SET document=? WHERE id=?').run(JSON.stringify(next),next.id);
        for(const intake of this.intakes(next.id)){
          const captured=intake.temporalProject,rules=intake.planningArchitectureRules;
          if(captured&&!samePath(captured.repo,from))continue;
          this.database.prepare('UPDATE intakes SET document=? WHERE id=?').run(JSON.stringify({...intake,movedTo:{repo:next.repo,configFile:next.configFile},
            ...(intake.projectConfigFile?{projectConfigFile:moved(intake.projectConfigFile)}:{}),
            ...(rules?{planningArchitectureRules:rules.map(([path,hash])=>[canonicalPath(moved(path)),hash])}:{}),
            ...(captured?{temporalProject:{...captured,repo:next.repo,configFile:moved(captured.configFile)}}:{})} satisfies Intake),intake.id);
        }
      }
      along?.(from);
      this.database.exec('COMMIT');
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  /**
   * Writes `next` only while the record still equals `expected`, read and written in one transaction, so a record a setup command
   * refreshed in between is never replaced by an older copy (#78). Returns whether it wrote.
   */
  replaceProjectIfUnchanged(expected:Project,next:Project):boolean{
    this.database.exec('BEGIN IMMEDIATE');
    try{
      const row=this.database.prepare('SELECT document FROM projects WHERE id = ?').get(expected.id);
      const unchanged=!!row&&isDeepStrictEqual(JSON.parse(String(row.document)),JSON.parse(JSON.stringify(expected)));
      if(unchanged)this.registerProject(next);
      this.database.exec('COMMIT');
      return unchanged;
    }catch(error){
      if(this.database.isTransaction)this.database.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * Records the delivery branch prefixes of an approved project file (the owner's file or a start grant's capture)
   * on the registered project. The submission guard trusts only this registered list.
   */
  approveDeliveryBranches(id:string,deliveryBranches:string[]):void{
    const registered=this.project(id);
    if(JSON.stringify(registered.deliveryBranches??[])===JSON.stringify(deliveryBranches))return;
    this.database.prepare('UPDATE projects SET document=? WHERE id=?').run(JSON.stringify({...registered,deliveryBranches}),id);
  }

  /**
   * The branches of this repository that projects deliver to, each with one of those projects: what is registered, also without any goal,
   * and what each goal was accepted with. A folder that nobody can place counts as this repository, because nobody can rule it out; it is
   * then named as `unread`. `except` leaves one project out.
   */
  deliveryTargets(repo:string,except?:string):Map<string,{project:string;unread?:string}>{
    const targets=new Map<string,{project:string;unread?:string}>(),folders=new Map<string,string|undefined>(),wanted=repositoryFolder(repo);
    const add=(id:string,project?:Project)=>{
      if(!project||id===except)return;
      if(!folders.has(project.repo))folders.set(project.repo,repositoryFolder(project.repo));
      const folder=folders.get(project.repo);
      if(folder&&wanted&&folder!==wanted)return;
      for(const branch of [project.target,project.delivery?.branch,project.delivery?.integration])
        if(branch&&(!targets.has(branch)||folder&&targets.get(branch)!.unread))targets.set(branch,{project:id,...(folder?{}:{unread:project.repo})});
    };
    for(const project of this.projects())add(project.id,project);
    for(const intake of this.intakes())add(intake.project,intake.temporalProject);
    return targets;
  }

  /**
   * Deletes every record of one project in a single transaction: its goals, assignments with their events, tickets, landings,
   * glassbox reviews, backfill claims and the registration itself, and clears a selection that names it. Records of other
   * projects, also those on the same repository, stay. Safe to run again. With `work`, nothing is deleted when other work than that was added.
   */
  removeProjectRecords(project:string,intakeIds:string[],work?:string[]):{intakes:number;jobs:number;events:number;tickets:number;landings:number}{
    const ids=JSON.stringify(intakeIds),exists=(table:string)=>!!this.database.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
    this.database.exec('BEGIN IMMEDIATE');
    try{
      if(work){const added=this.recordedWork(project).filter(id=>!work.includes(id));if(added.length)throw new ProjectWorkAdded(project,added);}
      const owned="SELECT id FROM jobs WHERE json_extract(document,'$.project')=? OR id IN (SELECT value FROM json_each(?))";
      const jobIds=this.database.prepare('SELECT jobs.id FROM jobs WHERE jobs.id IN ('+owned+')').all(project,
        JSON.stringify(this.intakes(project).flatMap(intake=>[intake.job,...intake.jobs??[],...intake.previousJobs??[]].filter((id):id is string=>!!id))));
      const jobList=JSON.stringify(jobIds.map(row=>String(row.id)));
      const count=(sql:string,...args:(string|number)[])=>Number(this.database.prepare(sql).run(...args).changes);
      const events=count('DELETE FROM events WHERE job_id IN (SELECT value FROM json_each(?))',jobList);
      const jobs=count('DELETE FROM jobs WHERE id IN (SELECT value FROM json_each(?))',jobList);
      if(exists('tickets')&&exists('ticket_backfill_comments')){
        // A backfill claim is keyed by its ticket's identity; claims for tickets another goal still binds stay.
        const identities=(sql:string)=>new Set(this.database.prepare(sql).all(ids)
          .map(row=>JSON.parse(String(row.document)) as {ticket?:import('./contracts/ticket-binding.ts').TicketRef})
          .flatMap(binding=>(binding.ticket&&boundTicketIdentity(binding.ticket))||[]));
        const kept=identities('SELECT document FROM tickets WHERE intake NOT IN (SELECT value FROM json_each(?))');
        for(const identity of identities('SELECT document FROM tickets WHERE intake IN (SELECT value FROM json_each(?))'))
          if(!kept.has(identity))count('DELETE FROM ticket_backfill_comments WHERE identity=?',identity);
      }
      const tickets=exists('tickets')?count('DELETE FROM tickets WHERE intake IN (SELECT value FROM json_each(?))',ids):0;
      const landings=exists('ticket_landings')?count('DELETE FROM ticket_landings WHERE project=?',project):0;
      if(exists('glassbox_reviews'))count("DELETE FROM glassbox_reviews WHERE json_extract(document,'$.project')=? OR json_extract(document,'$.intake') IN (SELECT value FROM json_each(?))",project,ids);
      const intakes=count('DELETE FROM intakes WHERE id IN (SELECT value FROM json_each(?)) OR json_extract(document,\'$.project\')=?',ids,project);
      const selection=this.selection();
      if(selection.active===project||selection.requested===project)
        this.database.prepare('UPDATE selection SET document = ? WHERE id = 1').run(JSON.stringify({revision:selection.revision+1}));
      count('DELETE FROM projects WHERE id=?',project);
      this.database.exec('COMMIT');
      return {intakes,jobs,events,tickets,landings};
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  projects(): Project[] {
    return this.database.prepare('SELECT document FROM projects ORDER BY rowid').all()
      .map(row => JSON.parse(String(row.document)) as Project);
  }

  project(id: string): Project {
    const row = this.database.prepare('SELECT document FROM projects WHERE id = ?').get(id);
    if (!row) throw new Error(`Project is not configured: ${id}`);
    return JSON.parse(String(row.document)) as Project;
  }

  selection(): Selection {
    return JSON.parse(String(this.database.prepare('SELECT document FROM selection WHERE id = 1').get()!.document));
  }

  requestSelection(project: Project,backend?:import('./contracts/backend-selection.ts').BackendSelection,retireNative=false): Selection {
    this.registerProject(project);
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const current = this.selection();
      const requestedBackend=backend??current.requestedBackend??current.backend;
      if(retireNative)for(const intake of this.intakes(project.id).filter(item=>item.native?.owner)){
        const next={...intake,revision:intake.revision+1,native:{...intake.native!,owner:{...intake.native!.owner!,retiring:true},response:undefined,receipt:undefined}};
        this.database.prepare('UPDATE intakes SET document=? WHERE id=?').run(JSON.stringify(next),intake.id);
      }
      if (!retireNative&&current.active === project.id && current.requested === undefined&&sameBackendSelection(current.backend,requestedBackend)) {
        this.database.exec('COMMIT'); return current;
      }
      const next = { ...current, requested: project.id,requestedBackend, revision: current.revision + 1 };
      this.database.prepare('UPDATE selection SET document = ? WHERE id = 1').run(JSON.stringify(next));
      this.database.exec('COMMIT'); return next;
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
  }

  completeSelection(revision: number, project: string): void {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const current = this.selection();
      if (current.revision !== revision || current.requested !== project) throw new SelectionChanged();
      this.database.prepare('UPDATE selection SET document = ? WHERE id = 1')
        .run(JSON.stringify({ active: project, revision: revision + 1,backend:current.requestedBackend??current.backend }));
      this.database.exec('COMMIT');
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
  }

  /** Requests and completes a selection. A request for another project at the same moment can come in between: then it starts over. */
  select(project: Project, backend: import('./contracts/backend-selection.ts').BackendSelection): void {
    for (let attempt = 1;; attempt++) {
      const request = this.requestSelection(project, backend);
      if (request.requested !== project.id) return;
      try { this.completeSelection(request.revision, project.id); return; }
      catch (error) { if (!(error instanceof SelectionChanged) || attempt >= 20) throw error; }
    }
  }

  update(id: string, revision: number, event: string, changes: Partial<Omit<Job, 'id' | 'revision'>>): Job {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const current = this.get(id);
      if (current.revision !== revision) throw new Error(`Stale job revision: ${id}`);
      const next = { ...current, ...changes, id, revision: revision + 1 };
      this.database.prepare('UPDATE jobs SET document = ? WHERE id = ?').run(JSON.stringify(next), id);
      if (changes.dependencies !== undefined) this.validateDependencies(current.project);
      const invocation = next.invocation ?? current.invocation;
      const details = {
        revision: next.revision, phase: next.phase, generation: next.generation,
        invocation: invocation?.spec.id, role: invocation?.kind, directory: invocation?.spec.directory,
        ...(event==='invocation-reserved'&&invocation?{backend:invocation.spec.backend,nativeCopilot:invocation.spec.nativeCopilot,cwd:invocation.spec.cwd,nativeResume:invocation.spec.nativeResume}:{}),
        candidate: next.candidate, base: next.workspace?.base, feedback: next.feedback,
        suspended: next.suspended,
        error: next.lastError, retryAfter: next.retryAfter,
        briefRevision: next.briefRevision,
        satisfaction: next.satisfaction,
        control: next.control,
        waiting: next.waiting,
        recovery: next.recovery,
        ...(event === 'amended' ? { outcome: next.outcome, acceptance: next.acceptance, dependencies: next.dependencies } : {}),
      };
      this.database.prepare('INSERT INTO events (job_id, type, recorded_at, details) VALUES (?, ?, ?, ?)')
        .run(id, event, new Date().toISOString(), JSON.stringify(details));
      this.database.exec('COMMIT');
      return next;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  history(id: string): { type: string; recordedAt: string; details: Record<string, unknown> }[] {
    return this.database.prepare('SELECT type, recorded_at, details FROM events WHERE job_id = ? ORDER BY sequence')
      .all(id).map(row => ({ type: String(row.type), recordedAt: String(row.recorded_at), details: JSON.parse(String(row.details)) }));
  }

  temporalRouteForRepository(repo: string) {
    return this.repositories.selectedTemporalRoute(repo);
  }

  temporalRouteForIntake(id: string) {
    return this.temporalRouteForRepository(this.project(this.intake(id).project).repo);
  }

  retiredTemporalAssignmentState(intake: Intake, field: 'temporalAdmission' | 'temporalTurn' = 'temporalAdmission'): string | undefined {
    const admission = intake[field];
    if (admission) return this.repositories.retiredTemporalClaimState(this.project(intake.project).repo, intake.id, admission);
  }

  private assertRetainedAssignmentRoute(intake: Intake): void {
    const retained = intake.temporalAdmission;
    if (!retained) return;
    const route = this.temporalRouteForRepository(this.project(intake.project).repo);
    if (!route || (retained.routeAttempt !== undefined && retained.routeAttempt !== route.attempt)) {
      throw new Error('A retained Temporal assignment requires its original route for follow-up');
    }
  }

  bindTemporalGoalManifest(id:string,revision:number,path:string,sha256:string,routeAttempt:string):void {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const intake=this.intake(id),route=this.temporalRouteForIntake(id);
      const retained=intake.temporalGoalManifest;
      if(intake.revision!==revision||route?.attempt!==routeAttempt||intake.temporalAdmission||
        retained?.revision===revision&&(retained.sha256!==sha256||retained.path!==path||retained.routeAttempt!==routeAttempt))
        throw Error('Temporal goal changed before manifest binding');
      if(retained?.revision!==revision)this.database.prepare('UPDATE intakes SET document=? WHERE id=?')
        .run(JSON.stringify({...intake,temporalGoalManifest:{revision,path,sha256,routeAttempt}}),id);
      this.database.exec('COMMIT');
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  recordTemporalAdmission(id: string, request: Omit<TemporalAdmission, 'workflowId'|'runId'|'startIssued'|'routeAttempt'|'cancelStartRequested'>, runId?: string, cancelledStart=false): TemporalAdmission {
    this.database.exec('BEGIN IMMEDIATE');
    let reservation:DatabaseSync|undefined;
    try {
      const intake = this.intake(id);
      const repo=this.project(intake.project).repo,route=this.temporalRouteForRepository(repo);
      if (!route) throw new Error('Intake needs a selected Temporal repository route');
      const planning = request.workflowType === 'intakeTurnWorkflow';
      const field = planning ? 'temporalTurn' : 'temporalAdmission';
      const retained = intake[field];
      if (retained && (retained.revision !== request.revision || retained.namespace !== request.namespace ||
          retained.taskQueue !== request.taskQueue || retained.fingerprint !== request.fingerprint ||
          (retained.routeAttempt !== undefined && retained.routeAttempt !== route.attempt) ||
          (!retained.runId && retained.address !== undefined && retained.address !== request.address) ||
          (retained.workflowType??'invocationProof') !== (request.workflowType??'invocationProof') ||
          (retained.runId && runId && retained.runId !== runId))) {
        throw new Error('Temporal admission does not match the retained intake assignment');
      }
      const blocked = runId || intake.revision !== request.revision || intake.invocation || intake.job || intake.jobs?.length;
      if (!retained && (blocked || (planning
        ? !intake.pending || nativePlanningBlocked(intake) || intake.temporalAdmission || intake.messages.at(-1)?.role !== 'user'
        : !intake.ready || !intake.brief || intake.pending || intake.native?.discussionOnly || intake.native?.codexGoalPaused))) {
        throw new Error(planning ? 'Temporal planning needs a current unassigned human turn' : 'Temporal admission needs a current settled and unassigned intake');
      }
      const prefix = planning ? 'factory-turn' : 'factory-intake';
      if(!retained)this.assertAutomaticRecoverySource(intake);
      if(!retained)reservation=this.repositories.reserveTemporalAdmission(repo,route);
      if (retained && runId) this.repositories.acknowledgeTemporalStart(repo, route, intake.id, retained, runId, request.address);
      const admission = { ...(retained ?? { ...request, routeAttempt: route.attempt, workflowId: `${prefix}-${id}-${request.revision}`, startIssued: false }),
        ...(runId ? { runId, ...(!retained?.address&&request.address?{address:request.address}:{}) } : {}),
        ...(cancelledStart?{cancelStartRequested:undefined}:{}) };
      const release=intake.release??(!retained?activeRelease(this.state)?.id:undefined);
      this.database.prepare('UPDATE intakes SET document=? WHERE id=?').run(JSON.stringify({ ...intake, release, [field]: admission }), id);
      this.database.exec('COMMIT');
      return admission;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }finally{reservation?.close();}
  }

  claimTemporalStart(id: string, workflowId: string): boolean {
    this.database.exec('BEGIN IMMEDIATE');
    let reservation:DatabaseSync|undefined;
    try {
      const intake = this.intake(id);
      const repo=this.project(intake.project).repo,route=this.temporalRouteForRepository(repo);
      const planning = intake.temporalTurn?.workflowId === workflowId;
      const field = planning ? 'temporalTurn' : 'temporalAdmission';
      const admission = intake[field];
      if (!route || admission?.workflowId !== workflowId ||
          (admission.routeAttempt !== undefined && admission.routeAttempt !== route.attempt) ||
          admission.startIssued !== false || admission.runId || intake.revision !== admission.revision ||
          (planning ? !intake.pending || nativePlanningBlocked(intake) || intake.temporalAdmission
            : intake.pending || intake.native?.discussionOnly || intake.native?.codexGoalPaused)) {
        this.database.exec('COMMIT');
        return false;
      }
      this.assertAutomaticRecoverySource(intake);
      reservation=this.repositories.reserveTemporalAdmission(repo,route);
      this.repositories.recordTemporalStart(reservation, route, intake.id, admission);
      this.database.prepare('UPDATE intakes SET document=? WHERE id=?').run(
        JSON.stringify({ ...intake,
          ...(admission.workflowType==='goalWorkflow'?{deliveryStartAt:Date.now()}:{}),
          [field]: { ...admission, startIssued: true } }), id,
      );
      // Once the intake claim is visible, the repository must already refuse unused rollback.
      reservation.exec('COMMIT');
      this.database.exec('COMMIT');
      return true;
    } catch (error) {
      if (this.database.isTransaction) this.database.exec('ROLLBACK');
      throw error;
    }finally{reservation?.close();}
  }

  temporalAdmissionControl(id:string){return this.repositories.temporalAdmissionControl(this.project(this.intake(id).project).repo);}

  /** Report the hold before worker startup. Reservation and claim still recheck it under the ownership lock. */
  assertTemporalDispatchOpen(id: string, field: 'temporalAdmission' | 'temporalTurn'): void {
    const intake = this.intake(id);
    const retained = intake[field];
    if (retained?.startIssued || retained?.runId) return;
    this.assertAutomaticRecoverySource(intake);
    if (this.repositories.temporalAdmissionControl(this.project(intake.project).repo).held) {
      throw new Error('New Temporal admission is held for this repository');
    }
  }

  setTemporalAdmissionControl(id:string,attempt:string,revision:number,held:boolean){
    return this.repositories.setTemporalAdmissionControl(this.project(this.intake(id).project).repo,attempt,revision,held);
  }
  fenceDrainedRepository(repo: string, attempt: string): string[] { return this.repositories.fenceDrainedRepository(repo, attempt); }
  repositoryBoundState(repo: string): string | undefined { return this.repositories.boundState(repo); }
  temporalRoutes(repo: string): Set<string> { return this.repositories.temporalRoutes(repo); }
  releaseRepositoryBinding(repo: string): boolean { return this.repositories.releaseBinding(repo); }
  repositoryBoundHere(repo: string): boolean { return this.repositories.boundHere(repo); }
  selectTemporalRoute(repo: string, attempt: string): string[] { return this.repositories.selectTemporalRoute(repo, attempt); }
  releaseRepositoryFence(repo: string, attempt: string): boolean { return this.repositories.releaseRepositoryFence(repo, attempt); }
  close(): void { this.database.close(); }
}
