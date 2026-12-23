import { createHash, randomUUID } from 'node:crypto';
export const RUNNER_PROTOCOL=81;
export const TEMPORAL_WORKER_PROTOCOL=106;
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, relative } from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {Workspace} from './contracts/record-types.ts';
import {canonicalPath,insidePath,samePath} from './platform/path-identity.ts';
import { processIdentity } from './platform/process-identity.ts';
import {inspectWorkerJob} from './platform/windows-job.ts';
import type {CopilotRole} from './contracts/record-types.ts';
import type {ModelChoice} from './contracts/record-types.ts';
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
import {validatePlan,isInformationalReply} from './state/plan-validation.ts';
import {assertProjectFolder} from './state/project-identity.ts';
import {deliveryState} from './state/delivery-state.ts';
import {isGoAhead,isStartWord,openIntakeQuestion} from './state/intake-question.ts';
import {goalReview,type GoalReview} from './state/goal-review.ts';
import {RepositoryOwnership} from './state/repository-ownership.ts';
import {verifiedResult,type AssignmentResult,type AssignmentWait} from './state/verified-result.ts';
import {clearGoalRequested,isClearGoalRequest,clearablePhase} from './state/native-goal-clear.ts';

export type TicketLanding = {goal:string;outcome:string;at:string;by:string}
  & ({base:string;commit:string;branch:string}|{commit?:undefined});
/** The landing key of a local outcome, one without a tracker ticket (a tracked one uses its ticket URL). */
export const localLandingKey=(goal:string,outcome:string)=>`local:${goal}/${outcome}`;

export interface Brief {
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
function continuedWorkflowReports(reports:NativeFrontend['workflowReports']):NativeFrontend['workflowReports']{
  if(!reports)return;
  const seen={...reports.seen},pending=reports.pending;
  if(pending&&!['processed','aborted','superseded'].includes(pending.status))for(const [key,signature] of Object.entries(pending.signatures)){
    if(seen[key]!==signature)continue;
    const previous=pending.previousSignatures?.[key];
    if(previous===undefined)delete seen[key];else seen[key]=previous;
  }
  return {seen};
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
}

/** A planning reply recorded from a superagent decision. `start` marks a reply under the start grant that admitted the request. */
export type SuperagentReply={key:string;start:boolean};
/** What a new message makes of a plan asked for without its execution (#1125). Only the owner's go-ahead on the settled plan starts it. */
function planOnlyAfter({planOnly,ready}:Intake,message:string,owner:boolean):Pick<Intake,'planOnly'>{
  if(planOnly===undefined)return {};
  // A planning turn that failed leaves the go-ahead it was given; a later message takes it back.
  if(!owner||!ready&&planOnly===true||!isGoAhead(message))return {planOnly:true};
  return {planOnly:isStartWord(message)?false:'answered'};
}
const superagentReplyFields=(reply:SuperagentReply|undefined)=>
  !reply?{}:reply.start?{superagentStart:reply.key}:{superagentDecision:reply.key};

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
  temporalBackend?: import('./contracts/backend-selection.ts').BackendSelection | null;
  temporalTurn?: TemporalAdmission;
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
    superagentStart?:string }[];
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
  /** The owner started this plan, with a command or in a reply to the planner, so the start needs no superagent's grant. */
  ownerStart?: 'command'|'reply';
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

export interface PlannedOutcome {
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
export interface JobControl { job: string; control: ControlRequest }
export interface ConversationResponse { message: string; notes: string; ownerPending?:boolean; action?: ControlRequest; actions?: JobControl[] }
export interface GoalStatus {
  phase: 'Intake' | 'Unfinished' | 'Delivered' | 'Completed';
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

export class FactoryStore {
  private readonly database: DatabaseSync;
  private readonly repositories: RepositoryOwnership;
  readonly filename: string;
  private readonly state: string;

  constructor(filename: string, {readOnly=false,copiedState=false,readTimeout=0} = {}) {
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

  queueGlassboxFeedback(intakeId:string,jobId:string,review:string,revision:number,feedback:string[]):{job:Job;queued:boolean;reason?:string}{
    if(!feedback.length||feedback.some(item=>typeof item!=='string'||!item.trim())||!review||!Number.isSafeInteger(revision)||revision<1)
      throw Error('Glassbox feedback needs a review revision and concrete comments');
    this.database.exec('BEGIN IMMEDIATE');
    try{
      const intake=this.intake(intakeId),job=this.get(jobId);
      if(intake.project!==job.project||!this.conversationAssignments(intake).some(item=>item.id===job.id))throw Error('Glassbox feedback target is outside the current conversation');
      if(intake.native?.discussionOnly||intake.native?.codexGoalPaused){
        this.database.exec('COMMIT');return {job,queued:false,reason:intake.native.discussionOnly
          ?'The originating conversation is discussion-only; feedback is retained until the human asks to proceed.'
          :'The originating Orchestrator goal is paused; feedback is retained until it resumes.'};
      }
      if(job.control||['Paused','Cancelled'].includes(job.phase)){
        this.database.exec('COMMIT');return {job,queued:false,reason:`The ${job.phase.toLowerCase()} assignment remains unchanged; feedback is retained until the human resumes it.`};
      }
      if(job.effect==='result')throw Error('Glassbox code fixes cannot be routed into a result-only assignment');
      const ref={review,revision},refs=job.glassboxFeedbackRefs??[];
      const duplicate=refs.some(item=>item.review===review&&item.revision===revision);
      const appended=duplicate?job.feedback??[]:[...(job.feedback??[]),...feedback];
      const glassboxFeedback=duplicate?job.glassboxFeedback??[]:[...(job.glassboxFeedback??[]),...feedback];
      const deferred=!!job.invocation||job.phase==='Waiting'&&['external','contributions','requirements'].includes(job.waitingFor??'');
      const reopen=!deferred&&job.phase!=='Working';
      const base=job.workspace&&job.deliveredCommit?{...job.workspace,base:job.deliveredCommit}:job.workspace;
      const next:Job={...job,revision:job.revision+1,feedback:appended,glassboxFeedback,
        glassboxFeedbackRefs:duplicate?refs:[...refs,ref],
        ...(reopen?{phase:'Working',generation:job.generation+1,candidate:undefined,
          verification:undefined,evidence:[],checkIndex:0,waiting:undefined,waitingFor:undefined,retryAfter:undefined,...(base?{workspace:base}:{})}:{}),
      };
      this.database.prepare('UPDATE jobs SET document=? WHERE id=?').run(JSON.stringify(next),jobId);
      this.database.prepare('INSERT INTO events (job_id,type,recorded_at,details) VALUES (?,?,?,?)')
        .run(jobId,'glassbox-feedback-queued',new Date().toISOString(),JSON.stringify({review,revision,comments:feedback.length,deferred}));
      this.database.exec('COMMIT');return {job:next,queued:true,...(deferred?{reason:'Feedback is queued behind the current owned operation or waiting boundary.'}:{})};
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  createGlassboxFollowup(project:string,originIntake:string,review:string,revision:number,acceptance:string[],context:string,feedback:string[]):
    {job:Job;held:false}|{held:true;reason:string}{
    if(!acceptance.length||!feedback.length||!review||!Number.isSafeInteger(revision)||revision<1)throw Error('Glassbox follow-up needs scoped acceptance and feedback');
    const intakeId=randomUUID(),outcome=`Address submitted Glassbox review feedback ${review} revision ${revision}`;
    const jobId=randomUUID(),job:Job={id:jobId,project,effect:'change',outcome,acceptance,dependencies:[],context,phase:'Queued',revision:0,generation:1,
      briefRevision:1,feedback,glassboxFeedbackRefs:[{review,revision}],goal:{intake:intakeId,key:`glassbox-${review}-${revision}`,
       outcome,acceptance,covers:acceptance.map((_,index)=>index)}};
    const intake:Intake={id:intakeId,project,revision:0,messages:[{role:'user',content:`Process explicitly submitted Glassbox review ${review} revision ${revision}.`}],
      notes:context,brief:{outcome,acceptance,dependencies:[]},plan:[{key:job.goal!.key,outcome,acceptance,covers:acceptance.map((_,index)=>index),dependencies:[]}],
      job:jobId,jobs:[jobId],delegatedRevision:0,pending:false,ready:false};
    using admission = this.legacyAdmission();
    this.database.exec('BEGIN IMMEDIATE');
    try{
      const origin=this.intake(originIntake);if(origin.project!==project)throw Error('Glassbox origin conversation belongs to another project');
      const controlled=this.conversationAssignments(origin).find(item=>item.control?.kind==='pause'||item.control?.kind==='cancel'
        ||['Paused','Cancelled'].includes(item.phase));
      if(origin.native?.discussionOnly||origin.native?.codexGoalPaused||controlled){
        this.database.exec('COMMIT');return {held:true,reason:origin.native?.discussionOnly?'The originating conversation is discussion-only; retain submitted feedback until the human asks to proceed.'
          :origin.native?.codexGoalPaused?'The originating Orchestrator goal is paused; retain submitted feedback until it resumes.'
          :`The originating ${controlled!.phase.toLowerCase()} assignment remains unchanged; retain submitted feedback until the human resumes it.`};
      }
      const raced=this.list(project).find(item=>item.glassboxFeedbackRefs?.some(ref=>ref.review===review&&ref.revision===revision));
      if(raced){this.database.exec('COMMIT');return {job:raced,held:false};}
      const link={review,revision,job:jobId};
      const updatedOrigin={...origin,glassboxFollowups:[...(origin.glassboxFollowups??[]).filter(item=>item.review!==review||item.revision!==revision),link]};
      admission.insert(job);
      this.database.prepare('INSERT INTO events (job_id,type,recorded_at,details) VALUES (?,?,?,?)')
        .run(job.id,'glassbox-feedback-accepted',new Date().toISOString(),JSON.stringify({review,revision,acceptance}));
      this.insertIntake(intake);
      this.database.prepare('UPDATE intakes SET document=? WHERE id=?').run(JSON.stringify(updatedOrigin),origin.id);
      this.database.exec('COMMIT');return {job,held:false};
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  createIntake(project: string, message: string, temporal?: { brief?: NonNullable<Intake['brief']>; backend?: Intake['temporalBackend'];
    project?: Project; projectConfigFile?: string; retryFrom?: Intake['retryFrom']; instructions?: InstructionSnapshot;
    planningArchitectureRules?: Intake['planningArchitectureRules']; superagent?: Intake['superagent']; requestedIssue?: Intake['requestedIssue'];
    continuation?:Pick<Intake,'plan'|'notes'|'sources'|'continuedDependantsOf'> },retainedDelivery?:Project['delivery']): Intake {
    if (typeof message !== 'string' || !message.trim()) throw new Error('Intake needs a user message');
    const explicit=temporal?.project;
    if(explicit){
      if(explicit.id!==project)throw Error('Submission project does not match its registered repository and target');
      if(!explicit.delivery)this.database.prepare('INSERT OR IGNORE INTO projects VALUES (?, ?)').run(project, JSON.stringify(explicit));
      this.assertTemporalProject(project, explicit, retainedDelivery);
    }else this.project(project);
    const foregrounds=temporal?.brief?this.nativeFrontends(project).filter(item=>item.native?.owner?.terminal&&!item.native.owner.retiring):[];
    const projectConfigFile=temporal?.projectConfigFile??explicit?.configFile;
    const intake: Intake = { id: randomUUID(), project, revision: 0, messages: [{ role: 'user', content: message }],
      notes: '', pending: !temporal?.brief, ready: !!temporal?.brief,
      ...(temporal?.retryFrom?{retryFrom:temporal.retryFrom}:{}),
      ...(temporal?.instructions?{instructions:temporal.instructions}:{}),
      ...(temporal?.planningArchitectureRules?{planningArchitectureRules:temporal.planningArchitectureRules}:{}),
      ...(temporal?.superagent?{superagent:temporal.superagent}:{}),
      ...(temporal?.requestedIssue?{requestedIssue:temporal.requestedIssue}:{}),
      ...(projectConfigFile?{projectConfigFile}:{}),
      ...(foregrounds.length===1?{temporalForeground:foregrounds[0]!.id}:{}),
      ...(temporal ? { brief: temporal.brief, temporalBackend: temporal.backend, ...(explicit?{temporalProject:explicit}:{}), ...temporal.continuation } : {}) };
    return this.insertIntake(intake);
  }

  private insertIntake(intake:Intake):Intake{
    const release=activeRelease(this.state)?.id;
    const record=release?{...intake,release}:intake;
    this.database.prepare('INSERT INTO intakes VALUES (?, ?)').run(record.id,JSON.stringify(record));
    return record;
  }

  /** Recheck the offer while claiming its tickets and inserting the delegated plan in the same transaction. */
  claimDependentIntake(rerun:Intake,prepare:()=>import('./state/retry-types.ts').DependentDraft|undefined):Intake|undefined{
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const draft=prepare();
      if(!draft){this.database.exec('COMMIT');return;}
      const {source,project,brief,plan,notes,sources,tickets}=draft;
      validatePlan(plan,brief.acceptance);
      const intake=this.createIntake(rerun.project,`Continue dependent tickets after ${rerun.id} delivered.`,{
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
      if(!message.trim()||!openIntakeQuestion(parent))throw Error('This goal has no unanswered planning question. Start separate work with crucible intake <project.json> <message.txt>.');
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
    const related=[source,...this.intakes(source.project).filter(item=>item.id!==id&&
      (item.id===source.temporalForeground||item.native?.owner&&this.temporalForegroundGoals(item).some(goal=>goal.id===id)))];
    if(related.some(item=>item.pending||item.native?.temporalControl||item.native?.input&&item.native.input.kind!=='bootstrap'&&!item.native.input.completed))
      return 'Retained human input or a control is pending';
    if(related.some(item=>item.native?.discussionOnly||item.native?.codexGoalPaused))return 'Explicit foreground hold is retained';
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

  createNativeIntake(project: string, native: NativeFrontend): Intake {
    const projectConfigFile=this.project(project).configFile;
    const intake: Intake = { id: randomUUID(), project, revision: 0, messages: [], notes: '', pending: false, ready: false, native,
      ...(projectConfigFile?{projectConfigFile}:{}) };
    return this.insertIntake(intake);
  }

  reserveNativeIntake(project:string,native:NativeFrontend,previous?:Pick<Intake,'id'|'revision'>,
    expected?:{backend:import('./contracts/backend-selection.ts').BackendSelection;revision:number}):Intake{
    if(!native.owner||typeof native.owner.identity!=='string'||!native.owner.identity
      ||processIdentity(native.owner.pid)!==native.owner.identity)throw Error('Native foreground owner identity is unavailable');
    this.database.exec('BEGIN IMMEDIATE');
    try{
      const selection=this.selection();
      if(expected&&(selection.requested||selection.active!==project||selection.revision!==expected.revision||!sameBackendSelection(selection.backend,expected.backend)))
        throw Error('A newer startup superseded the native foreground selection');
      if(!expected&&(selection.backend?.configuration||selection.requestedBackend?.configuration))throw Error('The native foreground requires its configured startup selection');
      if(this.intakes(project).some(intake=>intake.native?.owner?.retiring)||this.nativeFrontends(project).length)
        throw Error('An existing native foreground owner must finish handover first');
      let reserved:Intake;
      if(previous){
        const current=this.intake(previous.id);
        if(current.project!==project)throw Error('Conversation belongs to another project');
        if(current.revision!==previous.revision)throw Error('Stale intake revision');
        this.assertRetainedAssignmentRoute(current);
        const projectConfigFile=current.projectConfigFile??(!current.temporalAdmission?this.project(project).configFile:undefined);
        reserved={...current,native,revision:current.revision+1,...(projectConfigFile?{projectConfigFile}:{})};
        this.database.prepare('UPDATE intakes SET document=? WHERE id=?').run(JSON.stringify(reserved),reserved.id);
      }else reserved=this.createNativeIntake(project,native);
      this.database.exec('COMMIT');return reserved;
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  nativeFrontends(project: string, intakes=this.intakes(project)): Intake[] {
    return intakes.filter(item => item.project===project&&item.native?.owner
      && (processIdentity(item.native.owner.pid) === item.native.owner.identity
        || (item.native.owner.childPid!==undefined&&typeof item.native.owner.childIdentity==='string'&&processIdentity(item.native.owner.childPid)===item.native.owner.childIdentity)
        || (item.native.owner.job!==undefined&&inspectWorkerJob(item.native.owner.job)>0)));
  }

  temporalForegroundGoals(foreground: Intake): Intake[] {
    const intakes=this.intakes(foreground.project), byId=new Map(intakes.map(item=>[item.id,item]));
    const lineage=new Set([foreground.id]);
    for(let previous=foreground.native?.previousGoal;previous&&!lineage.has(previous);previous=byId.get(previous)?.native?.previousGoal){
      if(!byId.has(previous))break;
      lineage.add(previous);
    }
    for(const item of intakes)
      if(foreground.native&&item.native?.session===foreground.native.session&&!item.native.owner)lineage.add(item.id);
    return intakes.filter(item=>item.temporalAdmission?.workflowType==='goalWorkflow'&&item.temporalAdmission.runId&&
      (lineage.has(item.id)||item.temporalForeground&&lineage.has(item.temporalForeground)));
  }

  temporalWorkerForeground(id: string): Intake | undefined {
    const source=this.intake(id);
    const foregrounds=this.nativeFrontends(source.project).filter(item=>item.native?.owner?.terminal&&
      !item.native.owner.retiring&&!item.native.owner.waiting);
    const routed=foregrounds.filter(item=>item.id===id||this.temporalForegroundGoals(item).some(goal=>goal.id===id));
    if(routed.length===1)return routed[0];
    if(source.native||source.temporalForeground||!source.temporalAdmission?.runId||foregrounds.length!==1)return;
    const foreground=foregrounds[0]!;
    this.database.exec('BEGIN IMMEDIATE');
    try{
      const current=this.intake(id),owner=this.intake(foreground.id).native?.owner;
      const eligible=!current.native&&!current.temporalForeground&&current.temporalAdmission?.runId===source.temporalAdmission.runId&&
        owner?.token===foreground.native!.owner!.token&&!owner.retiring&&!owner.waiting;
      if(eligible)this.database.prepare('UPDATE intakes SET document=? WHERE id=?').run(
        JSON.stringify({...current,temporalForeground:foreground.id}),id);
      this.database.exec('COMMIT');
      if(eligible)return foreground;
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  nativeModelSlots(project:string):number {
    return this.nativeFrontends(project).reduce((count,item)=>count+1+Number(!!item.native!.owner!.helper)
      +(item.native!.delegations??[]).filter(task=>task.owner===item.native!.owner!.token&&task.kind!=='message'&&['requested','running'].includes(task.status)).length,0);
  }

  clearNativeGoal(id:string,revision:number,temporal?:{workflowId:string;runId:string}):Intake{
    return this.newNativeGoal(id,revision,{clear:true,temporal});
  }

  newNativeGoal(id: string, revision: number, options: {
    session?: string; clear?: boolean; temporal?: {workflowId:string;runId:string}; requestMessage?: number;
    sessionPrompt?: {session:string;prompt:string};
  } = {}): Intake {
    const {clear,temporal,requestMessage,sessionPrompt} = options;
    const session=sessionPrompt?.session??options.session;
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const current=this.intake(id);
      const input:NativeInput|undefined=sessionPrompt
        ?{id:randomUUID(),prompt:sessionPrompt.prompt,kind:'message',intentRevisions:{}}:current.native?.input;
      if(current.revision!==revision||!current.native?.owner||!input)throw new Error('Native context changed');
      if(clear&&(!clearGoalRequested(current)||current.invocation||current.coordination||current.native.response||this.conversationAssignments(current)
        .some(job=>!clearablePhase(job.phase)||job.invocation||job.control)))throw Error('Clear needs a captured human request and verified stopped assignments');
      if(clear&&current.temporalAdmission&&(!temporal||!current.temporalAdmission.runId||
          temporal.workflowId!==current.temporalAdmission.workflowId||temporal.runId!==current.temporalAdmission.runId||
          !this.temporalRouteForIntake(id)))throw Error('Clear needs verified quiescence on the retained Temporal run');
      if(clear&&current.temporalTurnIssue&&current.temporalTurn)throw Error('Reconcile the retained Temporal source read before clearing');
      const ownClear=clear&&isClearGoalRequest(input.prompt);
      const completed=clear?(ownClear||input.completed):false;
      const messages:Intake['messages']=[];
      if(requestMessage!==undefined){
        const latest=input.recorded?current.messages.findLastIndex(message=>message.role==='user'):current.messages.length;
        if(!Number.isSafeInteger(requestMessage)||requestMessage<0||requestMessage>=latest||current.messages[requestMessage]?.role!=='user')
          throw Error('The original request must be an earlier human message in this intake');
        messages.push(...current.messages.slice(requestMessage,latest));
      }
      messages.push({role:'user',content:input.prompt});
      const created: Intake={id:randomUUID(),project:current.project,revision:0,notes:'',pending:clear?!completed:true,ready:false,
          ...(current.projectConfigFile?{projectConfigFile:current.projectConfigFile}:{}),
          ...(clear?{cleared:{previous:current.id,input:input.id,historyThrough:1}}:{}),
          messages,native:{session:session??current.native.session,previousGoal:current.id,owner:current.native.owner,active:true,backend:current.native.backend,
            backendCommand:current.native.backendCommand,
            codexTemporalReports:!session||session===current.native.session?current.native.codexTemporalReports:undefined,
            codexReports:!session||session===current.native.session?current.native.codexReports:undefined,
            workflowReports:!session||session===current.native.session?continuedWorkflowReports(current.native.workflowReports):undefined,
            codexSession:!session||session===current.native.session?current.native.codexSession:undefined,
            codexJournal:!session||session===current.native.session?current.native.codexJournal:undefined,
            codexGoalJournal:!session||session===current.native.session?current.native.codexGoalJournal:undefined,
            journalCursor:!session||session===current.native.session?current.native.journalCursor:undefined,workerViews:current.native.workerViews,delegations:current.native.delegations,skills:current.native.skills,suppliedInstructions:current.native.suppliedInstructions,
            loadedInstructions:!session||session===current.native.session?current.native.loadedInstructions:undefined,
            input:{...input,kind:'message',completed,recorded:true,newGoal:false,...(clear?{}:{newGoalConsumed:true}),intentRevisions:{}}}};
      const report=current.native.workflowReports?.pending;
      const reports=report&&!['processed','aborted','superseded'].includes(report.status)
        ?{...current.native.workflowReports!,pending:{...report,status:'superseded' as const,error:'Foreground moved to another goal'}}:current.native.workflowReports;
      const previous={...current,...(clear?{ready:false}:{}),revision:current.revision+1,pending:!!(current.coordination||current.invocation),native:{...current.native,workflowReports:reports,owner:undefined,response:undefined,input:current.native.input&&{...current.native.input,completed:true}}};
      this.database.prepare('UPDATE intakes SET document=? WHERE id=?').run(JSON.stringify(previous),id);
      const record=this.insertIntake(created);
      this.database.exec('COMMIT');return record;
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  /** Tracker tickets bound to a goal's outcomes, in creation order. */
  tickets(intake: string): import('./contracts/ticket-binding.ts').TicketBinding[] {
    try {
      return this.database.prepare('SELECT document FROM tickets WHERE intake = ? ORDER BY rowid').all(intake)
        .map(row => JSON.parse(String(row.document)));
    } catch (error) { if (/no such table/.test(String(error))) return []; throw error; } // A read-only older store.
  }

  /** One dashboard read of bindings in the same order as tickets(). */
  dashboardTickets(): Map<string,import('./contracts/ticket-binding.ts').TicketBinding[]> {
    const groups=new Map<string,import('./contracts/ticket-binding.ts').TicketBinding[]>();
    try {
      for(const row of this.database.prepare('SELECT intake, document FROM tickets ORDER BY rowid').iterate()){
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
        (json_extract(document,'$.settlement.closeRetry') IS NOT NULL AND json_extract(document,'$.settlement.pending') IS NULL))`)
      .run(JSON.stringify(checks),intake,outcome).changes===1;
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

  /** Record an external comment attempt before sending it. A timeout can leave the comment posted. */
  claimBackfillComment(identity:string,canWrite:()=>boolean):'claimed'|'recorded'|'closed'{
    this.database.exec('BEGIN IMMEDIATE');
    try{
      if(!canWrite()){this.database.exec('ROLLBACK');return 'closed';}
      const claim=this.database.prepare('INSERT OR IGNORE INTO ticket_backfill_comments VALUES (?)').run(identity);
      this.database.exec('COMMIT');
      return claim.changes===1?'claimed':'recorded';
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  /** Replaces a binding; with `unsettled` only while it has no settlement, returning whether it changed. */
  saveTicket(binding: import('./contracts/ticket-binding.ts').TicketBinding, { unsettled = false } = {}): boolean {
    const document=JSON.stringify(binding);
    // An asynchronous settlement can hold a snapshot from before the CI comment posted.
    return Number(this.database.prepare(`UPDATE tickets SET document=CASE WHEN json_type(document,'$.ciEvidence')='object'
      THEN json_set(json(?),'$.ciEvidence',json_extract(document,'$.ciEvidence')) ELSE ? END
      WHERE intake = ? AND outcome = ?${unsettled ? " AND json_extract(document, '$.settlement') IS NULL" : ''}`)
      .run(document,document,binding.intake,binding.outcome).changes) === 1;
  }

  intake(id: string): Intake {
    const row = this.database.prepare('SELECT document FROM intakes WHERE id = ?').get(id);
    if (!row) throw new Error(`Unknown intake: ${id}`);
    return JSON.parse(String(row.document)) as Intake;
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
        current.pending||current.invocation||current.start))
        throw Error('Only an unanswered plan or a settled conversation can be discarded.');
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
      const next = { ...current, ...changes, revision: revision + 1,
        ...(changes.start === false && !Object.hasOwn(changes, 'startWait') ? { startWait: undefined } : {}),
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
    return this.replaceIntakeRecord(intake,{...intake,revision:intake.revision+1,start:false,
      deliveryStartAt:undefined,deliveryStartFailure:reason,
      deliveryStartWasIssued:state.kind==='queued'?undefined:true,
      temporalAdmission:undefined,temporalGoalManifest:undefined});
  }

  /** Gives a start back to the owner with a question. A request that changed meanwhile keeps its start: issuing one does not advance the revision. */
  returnStart(intake:Intake,question:string):boolean {
    return this.replaceIntakeRecord(intake,{...intake,revision:intake.revision+1,start:false,ownerStart:undefined,startWait:undefined,deliveryStartAt:undefined,
      // An admission that never issued its start names the old revision: the owner's own start makes a new one.
      temporalAdmission:undefined,temporalGoalManifest:undefined,messages:[...intake.messages,{role:'assistant',content:question,ownerPending:true}]});
  }

  /** Native observation changes activity only; concurrent human/control data stays authoritative. */
  observeCodexActivity(id:string,session:string,ownerToken:string,active:boolean):Intake {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const current=this.intake(id),native=current.native;
      if(native?.backend?.cli!=='codex'||native.session!==session||native.owner?.token!==ownerToken)
        throw Error('Native Codex activity ownership changed');
      const next=native.active===active?current:{...current,native:{...native,active},revision:current.revision+1};
      if(next!==current)this.database.prepare('UPDATE intakes SET document = ? WHERE id = ?').run(JSON.stringify(next),id);
      this.database.exec('COMMIT');return next;
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  requestIntakeMessage(id: string, message: string, temporal?: { revision: number; backend: Intake['temporalBackend']; project?: Project; superagent?:SuperagentReply }): Intake {
    const current = this.intake(id);
    if (temporal && current.revision !== temporal.revision) throw new Error('Stale intake revision');
    if(current.dashboardDismissedAt)throw Error('This conversation has been closed. Start a new intake.');
    if (typeof message !== 'string' || !message.trim()) throw new Error('Intake needs a user message');
    if (current.pending || current.invocation) throw new Error('Wait for the current intake turn before replying');
    return this.updateIntake(id, current.revision, { messages: [...current.messages, { role: 'user', content: message,
      ...superagentReplyFields(temporal?.superagent) }],
      ...(temporal ? { temporalBackend: temporal.backend, ...(temporal.project ? { temporalProject: temporal.project,
        projectConfigFile: current.projectConfigFile??temporal.project.configFile } : {}) } : {}),
      pending: true, ready: false, temporalTurn: undefined, temporalTurnInvocation: undefined, temporalTurnIssue: undefined, retryAfter: undefined, lastError: undefined,
      ...planOnlyAfter(current,message,!temporal?.superagent||temporal.superagent.start),
      start:false,ownerStart:undefined,startWait:undefined,deliveryStartAt:undefined,deliveryStartFailure:undefined,deliveryStartWasIssued:undefined,deliveryStartReissued:undefined,
      intentRevision: current.job ? (this.get(current.job).controlRevision ?? 0) : undefined,
      intentRevisions: Object.fromEntries(this.conversationAssignments(current).map(job => [job.id, job.controlRevision ?? 0])) });
  }

  conversationJobs(intake: Intake): Job[] {
    return [...new Set([...(intake.jobs ?? (intake.job ? [intake.job] : [])),...(intake.glassboxFollowups??[]).map(item=>item.job)])].map(id => this.get(id));
  }

  jobConversationActions(intake: Intake, response: ConversationResponse): JobControl[] {
    const jobs = this.conversationJobs(intake),assignments=this.conversationAssignments(intake);
    if(response.action!==undefined&&response.action!==null&&(typeof response.action!=='object'||Array.isArray(response.action)))
      throw Error('Factory control needs kind: pause, resume, cancel or amend');
    if(response.action)this.validateControlShape(response.action);
    if (response.action && response.actions !== undefined) throw new Error('Use either a shared action or targeted actions');
    if (response.actions !== undefined && !Array.isArray(response.actions)) throw new Error('Targeted actions must be a list');
    if (response.action?.kind === 'amend' && jobs.length > 1) throw new Error('A multi-outcome amendment must identify affected jobs');
    const targets = jobs.length === 1 ? jobs : jobs.filter(job => !['Delivered', 'Completed', 'Cancelled'].includes(job.phase)
      && (response.action?.kind !== 'resume' || ['Paused', 'Waiting'].includes(job.phase)));
    const actions = response.actions ?? (response.action ? targets.map(job => ({ job: job.id, control: response.action! })) : []);
    const seen = new Set<string>();
    for (const action of actions) {
      if (!action?.control || !assignments.some(job => job.id === action.job) || seen.has(action.job)) throw new Error('Actions must name distinct jobs in this delegated goal');
      seen.add(action.job);
      this.validateControlShape(action.control);
    }
    return actions;
  }

  goalStatus(id: string): GoalStatus {
    const jobs = this.conversationJobs(this.intake(id)), delivered = jobs.filter(job => job.phase === 'Delivered').length;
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

  supersededConversation(intake: Intake,source:'native'|'background'='background'): Job | undefined {
    const revisions=source==='native'?intake.native?.input?.intentRevisions
      :intake.invocation?.intentRevisions??intake.coordination?.intentRevisions??intake.intentRevisions;
    return this.conversationAssignments(intake).find(job =>
      (revisions?.[job.id] ?? intake.intentRevision ?? 0) !== (job.controlRevision ?? 0));
  }

  requestCoordination(id: string, revision: number, request: { reason: string; evidence: string[] }): void {
    if (!request || typeof request.reason !== 'string' || !request.reason.trim()
      || !Array.isArray(request.evidence) || !request.evidence.length
      || request.evidence.some(item => typeof item !== 'string' || !item.trim())) throw new Error('Coordination needs a substantive reason and observed evidence');
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const job = this.get(id);
      const intake=this.assignmentIntake(id);
      if (job.revision !== revision || !intake || (!job.coordinationRequest && job.invocation?.kind !== 'developer')) throw new Error('Coordination needs a current delegated owner');
      const deferred = !!(intake.pending || intake.invocation);
      const coordination = job.coordinationRequest ?? { job: id, reason: request.reason, evidence: request.evidence,
        invocation: job.invocation!.spec.id, directory: job.invocation!.spec.directory,
        intentRevisions:Object.fromEntries(this.conversationAssignments(intake).map(item=>[item.id,item.controlRevision??0])) };
      const next: Job = { ...job, revision: revision + 1, ...(job.coordinationRequest ? {} : { phase: 'Queued', invocation: undefined, generation: job.generation + 1,
        candidate: undefined, verification: undefined, evidence: [], checkIndex: 0, retryAfter: undefined,
        feedback: [request.reason] }), coordinationRequest: deferred ? coordination : undefined };
      this.database.prepare('UPDATE jobs SET document = ? WHERE id = ?').run(JSON.stringify(next), id);
      this.database.prepare('INSERT INTO events (job_id, type, recorded_at, details) VALUES (?, ?, ?, ?)')
        .run(id, job.coordinationRequest ? 'coordination-activated' : 'coordination-requested', new Date().toISOString(), JSON.stringify({ ...coordination, deferred }));
      if (!deferred) this.database.prepare('UPDATE intakes SET document = ? WHERE id = ?').run(JSON.stringify({ ...intake,
        revision: intake.revision + 1, pending: true, ready: false, coordination, retryAfter: undefined, lastError: undefined,
        intentRevisions: Object.fromEntries(this.conversationAssignments(intake).map(item => [item.id, item.controlRevision ?? 0])),
      }), intake.id);
      this.database.exec('COMMIT');
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
  }

  delegateIntake(id: string, revision: number, checkoutProject?: string,reviewedRevision=revision): Job {
    if(!Number.isSafeInteger(reviewedRevision)||reviewedRevision<0||reviewedRevision>revision)throw Error('Invalid reviewed intake revision');
    using admission = this.legacyAdmission();
    this.database.exec('BEGIN IMMEDIATE');
    try {
      let current = this.intake(id);
      if (current.job && current.delegatedRevision === reviewedRevision) {
        const existing = this.get(current.job);
        this.database.exec('COMMIT'); return existing;
      }
      if (current.revision !== revision || current.job) throw new Error('Stale intake revision');
      if (current.temporalAdmission) throw new Error('A retained Temporal assignment cannot be delegated to the legacy Runner');
      if(current.native?.owner?.retiring)throw Error('The native frontend is retiring for startup handover');
      if (!current.ready || current.pending || current.invocation || !current.brief) throw new Error('Delegate only a settled intake');
      const brief = current.brief;
      if(checkoutProject&&checkoutProject!==current.project){
        if(this.project(current.project).targetSource!=='checkout')throw Error('An explicit project target cannot follow a checkout change');
        this.project(checkoutProject);
        current={...current,project:checkoutProject};
      }
      if (typeof brief.outcome !== 'string' || !brief.outcome.trim() || !Array.isArray(brief.acceptance)
        || !brief.acceptance.length || brief.acceptance.some(item => typeof item !== 'string' || !item.trim())) {
        throw new Error('A brief needs an outcome and observable acceptance');
      }
      if (!Array.isArray(brief.dependencies) || brief.dependencies.some(dependency =>
        typeof dependency !== 'string' || this.get(dependency).project !== current.project)) throw new Error('Invalid project dependency');
      const plan = current.plan === undefined ? [{ key: 'outcome', outcome: brief.outcome, acceptance: brief.acceptance,
        covers: brief.acceptance.map((_, index) => index), dependencies: [] }] : current.plan;
      validatePlan(plan, brief.acceptance);
      const ids = new Map(plan.map(item => [item.key, randomUUID()]));
      const jobs: Job[] = plan.map(item => ({ project: current.project, outcome: item.outcome, acceptance: item.acceptance,
        effect:item.effect??brief.effect,
        dependencies: [...brief.dependencies, ...item.dependencies.map(key => ids.get(key)!)],
        context: current.notes, sources: current.sources,
        goal: { intake: id, key: item.key, outcome: brief.outcome, acceptance: brief.acceptance, covers: item.covers },
        id: ids.get(item.key)!, phase: 'Queued', revision: 0, generation: 1, briefRevision: 1 }));
      for (const job of jobs) {
        admission.insert(job);
        this.database.prepare('INSERT INTO events (job_id, type, recorded_at, details) VALUES (?, ?, ?, ?)')
          .run(job.id, 'accepted', new Date().toISOString(), JSON.stringify({ intake: id, intakeRevision: revision, goal: job.goal }));
      }
      this.database.prepare('UPDATE intakes SET document = ? WHERE id = ?')
        .run(JSON.stringify({ ...current, job: jobs[0]!.id, jobs: jobs.map(job => job.id), delegatedRevision: reviewedRevision, revision: revision + 1 }), id);
      this.database.exec('COMMIT'); return jobs[0]!;
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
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

  assignmentAncestors(id:string):Job[]{
    const ancestors:Job[]=[],seen=new Set([id]);let job=this.get(id);
    while(job.assignment){
      job=this.get(job.assignment.parent);if(seen.has(job.id))throw Error('Assignment ownership contains a cycle');
      seen.add(job.id);ancestors.push(job);
    }
    return ancestors;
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

  assignmentIntake(id:string):Intake|undefined{
    const goal=[this.get(id),...this.assignmentAncestors(id)].find(job=>job.goal)?.goal;
    return goal?this.intake(goal.intake):undefined;
  }

  requestControl(id: string, control: ControlRequest): Job {
    const job = this.get(id);
    const requested = control.kind;
    control = this.combineControl(job, control);
    this.validateControl(job, control);
    return this.update(id, job.revision, `${requested}-requested`, { control, controlRevision: (job.controlRevision ?? 0) + 1,
      ...(['pause','cancel'].includes(requested)||control.kind==='amend'&&control.execution==='pause'?{pausedBy:undefined}:{}),
      ...(control.kind === 'amend' && control.dependencies !== undefined ? { dependencies: control.dependencies } : {}) });
  }

  requestConversationControl(id: string, control: { kind: 'pause' | 'resume' | 'cancel' }): void {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const jobs = this.conversationJobs(this.intake(id)).filter(job => !['Delivered', 'Completed', 'Cancelled'].includes(job.phase)
        && (control.kind !== 'resume' || ['Paused', 'Waiting'].includes(job.phase) || job.control?.kind === 'amend'));
      for (const job of jobs) {
        const effective = this.combineControl(job, control);
        this.validateControl(job, effective);
        const next = { ...job, revision: job.revision + 1, control: effective, controlRevision: (job.controlRevision ?? 0) + 1 };
        this.database.prepare('UPDATE jobs SET document = ? WHERE id = ?').run(JSON.stringify(next), job.id);
        this.database.prepare('INSERT INTO events (job_id, type, recorded_at, details) VALUES (?, ?, ?, ?)')
          .run(job.id, `${control.kind}-requested`, new Date().toISOString(), JSON.stringify({ intake: id, control: effective, revision: next.revision }));
      }
      this.database.exec('COMMIT');
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
  }

  private combineControl(job: Job, control: ControlRequest): ControlRequest {
    return job.control?.kind === 'amend' && (control.kind === 'pause' || control.kind === 'resume')
      ? { ...job.control, execution: control.kind } : control;
  }

  private validateControl(job: Job, control: ControlRequest): void {
    if (['Cancelled', 'Delivered', 'Completed', 'Contributed'].includes(job.phase)) throw new Error(`${job.phase} job cannot ${control.kind}`);
    this.validateControlShape(control);
    if (control.kind === 'amend' && control.dependencies !== undefined && (!Array.isArray(control.dependencies)
      || control.dependencies.some(id => typeof id !== 'string' || this.get(id).project !== job.project))) {
      throw new Error('Amended dependencies must identify jobs in the same project');
    }
    if (control.kind === 'amend' && job.goal && control.dependencies?.some(id =>
      this.intake(job.goal!.intake).previousJobs?.includes(id))) {
      throw new Error('A superseded delivery cannot satisfy a current goal dependency; use its current replacement job ID');
    }
    if (control.kind === 'amend' && job.waiting?.kind === 'requirements' && control.outcome === job.outcome
      && JSON.stringify([...control.acceptance].sort()) === JSON.stringify([...job.acceptance].sort())) {
      throw new Error('The contradictory requirements are unchanged; amend the brief before reassessment');
    }
    if (control.kind === 'resume' && !['Paused', 'Waiting'].includes(job.phase)) throw new Error('Resume requires a Paused or Waiting job');
    if (control.kind === 'resume' && job.waiting?.kind === 'requirements') throw new Error('Amend the conflicting requirements before resuming');
  }

  private validateControlShape(control: ControlRequest): void {
    if (!['pause', 'resume', 'cancel', 'amend'].includes(control.kind)) throw new Error('Factory control needs kind: pause, resume, cancel or amend');
    if (control.kind === 'amend' && (typeof control.outcome !== 'string' || !control.outcome.trim()
      || !Array.isArray(control.acceptance) || !control.acceptance.length
      || control.acceptance.some(item => typeof item !== 'string' || !item.trim()))) throw new Error('Amendment needs an outcome and acceptance');
    if (control.kind === 'amend' && control.execution !== undefined && !['pause', 'resume'].includes(control.execution))
      throw Error('Amendment execution must be pause or resume when supplied');
    if(control.kind==='amend'&&control.dependencies!==undefined&&(!Array.isArray(control.dependencies)
      ||control.dependencies.some(id=>typeof id!=='string')))throw Error('Amended dependencies must be job IDs');
  }

  completeJobConversation(id: string, revision: number, response: ConversationResponse, source:'native'|'background'='background'): Intake {
    using admission = this.legacyAdmission();
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const intake = this.intake(id);
      const nativeAnswer=intake.native?.response?.input===intake.native?.input?.id&&!!intake.native?.response&&!intake.native.input?.completed;
      if(source==='native'&&intake.native?.owner?.retiring)throw Error('The native frontend is retiring for startup handover');
      if (intake.revision !== revision || !intake.job || (source==='native'?!nativeAnswer:!intake.invocation)) throw new Error('Stale active conversation');
      if(source==='background'&&intake.coordination&&intake.native?.input&&!intake.native.input.completed)
        throw new Error('Retain the background decision until the newer human turn is handled');
      const jobs = this.conversationAssignments(intake);
      const replacements = new Map<string, string>();
      const stale = this.supersededConversation(intake,source) ?? jobs.find(job => job.control);
      const informational=source==='native'&&isInformationalReply({...response,ready:false});
      if (stale) {
        response = { message: informational?response.message:this.supersededMessage(stale),
          notes: intake.notes, ownerPending:informational?response.ownerPending:undefined };
      } else {
        const actions = this.jobConversationActions(intake, response);
        if (source==='background' && intake.coordination && (!actions.some(action => action.job === intake.coordination!.job && action.control?.kind === 'amend')
          || actions.some(action => action.control?.kind !== 'amend' || action.control.execution !== undefined))) {
          throw new Error('Autonomous coordination must amend the requesting outcome within its goal and preserve explicit execution controls');
        }
        const applied = new Set<string>();
        for (const action of actions) {
          const job = jobs.find(item => item.id === action?.job);
          if (!job || applied.has(job.id) || !action.control) throw new Error('Actions must name distinct jobs in this delegated goal');
          applied.add(job.id);
          if (job.goal&&['Delivered','Completed'].includes(job.phase) && action.control.kind === 'amend') {
            if (!this.conversationJobs(intake).some(item => !['Delivered', 'Completed', 'Cancelled'].includes(item.phase))) {
              throw new Error('A completed goal needs a new intake and delegation');
            }
            this.validateControl({ ...job, phase: 'Queued' }, action.control);
            replacements.set(job.id, randomUUID());
          } else this.validateControl(job, action.control);
        }
        const remap = (dependencies: string[]) => dependencies.map(dependency => replacements.get(dependency) ?? dependency);
        for (const job of jobs) {
          if (job.phase !== 'Cancelled' && job.dependencies.some(dependency => replacements.has(dependency))
            && !actions.some(action => action.job === job.id && action.control.kind === 'amend')) {
            throw new Error(`Replacement requires an amendment for affected dependent ${job.id}; retain its unaffected acceptance and explicit pause`);
          }
        }
        for (const action of actions) {
          const job = jobs.find(item => item.id === action.job)!, replacement = replacements.get(job.id);
          const control = action.control.kind === 'amend'
            ? { ...action.control, dependencies: remap(action.control.dependencies ?? job.dependencies) } : action.control;
          if (replacement && control.kind === 'amend') {
            const nextJob: Job = { id: replacement, supersedes: job.id, project: job.project,
              effect:job.effect,
              outcome: control.outcome, acceptance: control.acceptance, dependencies: control.dependencies!,
              context: response.notes, sources: intake.sources ?? job.sources, goal: job.goal,
              phase: control.execution === 'pause' ? 'Paused' : 'Queued', revision: 0, generation: 1, briefRevision: 1,
              feedback: [`This assignment replaces delivered job ${job.id} at ${job.deliveredCommit}. Implement the current brief against the target and obtain fresh evidence.`] };
            admission.insert(nextJob);
            this.database.prepare('INSERT INTO events (job_id, type, recorded_at, details) VALUES (?, ?, ?, ?)')
              .run(nextJob.id, 'accepted', new Date().toISOString(), JSON.stringify({ intake: id, intakeRevision: revision,
                supersedes: job.id, previousCommit: job.deliveredCommit, goal: job.goal }));
            continue;
          }
          const nextJob = { ...job, revision: job.revision + 1, control, controlRevision: (job.controlRevision ?? 0) + 1,
            ...(['pause','cancel'].includes(control.kind)||control.kind==='amend'&&control.execution==='pause'?{pausedBy:undefined}:{}),
            ...(control.kind === 'amend' ? { dependencies: control.dependencies, context: response.notes, sources: intake.sources ?? job.sources } : {}) };
          this.database.prepare('UPDATE jobs SET document = ? WHERE id = ?').run(JSON.stringify(nextJob), job.id);
          this.database.prepare('INSERT INTO events (job_id, type, recorded_at, details) VALUES (?, ?, ?, ?)')
            .run(job.id, `${action.control.kind}-requested`, new Date().toISOString(), JSON.stringify({
              revision: nextJob.revision, phase: nextJob.phase, generation: nextJob.generation,
              intake: id, intakeRevision: revision, control,
            }));
        }
        if (actions.some(action => action.control.kind === 'amend')) this.validateDependencies(intake.project);
      }
      const keepBackground=source==='native',humanPending=!!intake.native?.input&&!intake.native.input.completed;
      const next: Intake = { ...intake, revision: revision + 1,
        pending:keepBackground?!!(intake.invocation||intake.coordination):humanPending,ready:false,
        invocation:keepBackground?intake.invocation:undefined,
        ...(replacements.size ? { jobs: this.conversationJobs(intake).map(job => replacements.get(job.id) ?? job.id),
          previousJobs: [...(intake.previousJobs ?? []), ...replacements.keys()] } : {}),
        coordination:keepBackground?intake.coordination:undefined,
        retryAfter:keepBackground?intake.retryAfter:undefined,lastError:undefined,
        notes:!keepBackground&&intake.invocation?.notes!==undefined&&intake.notes!==intake.invocation.notes?intake.notes:response.notes,
        messages: [...intake.messages, { role: 'assistant', content: (!stale||informational) && (keepBackground||!intake.coordination) && !response.action && !response.actions?.length && intake.snapshotAt
          ? `Snapshot at ${intake.snapshotAt}: ${response.message}` : response.message,
          ...(typeof response.ownerPending==='boolean'?{ownerPending:response.ownerPending}:{}) }] };
      this.database.prepare('UPDATE intakes SET document = ? WHERE id = ?').run(JSON.stringify(next), id);
      this.database.exec('COMMIT'); return next;
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
  }

  private supersededMessage(job: Job): string {
    return `A newer change superseded this conversation's requested action. Current job state: ${job.phase}${job.control ? `; pending ${job.control.kind}` : ''}. The older action was not applied.`;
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
   */
  moveProjects(project:Project):void{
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

  /** Whether any intake records this delivery branch of the repository. */
  deliveryBranchInUse(repo:string,branch:string):boolean{
    return this.database.prepare('SELECT document FROM intakes').all().some(row=>{
      const delivery=(JSON.parse(String(row.document)) as Intake).temporalProject;
      return delivery?.delivery?.branch===branch&&delivery.repo===repo;
    });
  }

  /**
   * Deletes every record of one project in a single transaction: its goals, assignments with their events, tickets, landings,
   * glassbox reviews, backfill claims and the registration itself, and clears a selection that names it. Records of other
   * projects, also those on the same repository, stay. Safe to run again.
   */
  removeProjectRecords(project:string,intakeIds:string[]):{intakes:number;jobs:number;events:number;tickets:number;landings:number}{
    const ids=JSON.stringify(intakeIds),exists=(table:string)=>!!this.database.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
    this.database.exec('BEGIN IMMEDIATE');
    try{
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

  setModelPreference(projectId:string,role:CopilotRole,choice:ModelChoice|undefined):void{
    const project=this.project(projectId),preferences={...project.modelPreferences};
    if(choice)preferences[role]=choice;else delete preferences[role];
    this.database.prepare('UPDATE projects SET document=? WHERE id=?').run(JSON.stringify({...project,modelPreferences:preferences}),projectId);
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
      if (current.revision !== revision || current.requested !== project) throw new Error('Selection request changed during reconciliation');
      this.database.prepare('UPDATE selection SET document = ? WHERE id = 1')
        .run(JSON.stringify({ active: project, revision: revision + 1,backend:current.requestedBackend??current.backend }));
      this.database.exec('COMMIT');
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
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

  matchesRetiredTemporalAssignment(intake: Intake): boolean {
    return this.retiredTemporalAssignmentState(intake) !== undefined;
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
  releaseRepositoryBinding(repo: string): boolean { return this.repositories.releaseBinding(repo); }
  repositoryBoundHere(repo: string): boolean { return this.repositories.boundHere(repo); }
  selectTemporalRoute(repo: string, attempt: string): string[] { return this.repositories.selectTemporalRoute(repo, attempt); }
  releaseRepositoryFence(repo: string, attempt: string): boolean { return this.repositories.releaseRepositoryFence(repo, attempt); }
  close(): void { this.database.close(); }
}
