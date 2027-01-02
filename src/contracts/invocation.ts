export interface Invocation {
  id: string;
  directory: string;
  cwd: string;
  executable: string;
  args: string[];
  stdin?: string;
  /** Immutable input before any inline amendment in stdin. */
  stdinArtifact?: { sha256: string };
  /** Approved Temporal issue receipts checked by the native worker before provider launch. */
  temporalIssueSources?: readonly import('./record-types.ts').RetainedIssue[];
  /** Approved architecture rules checked before a planning launch. */
  planningArchitectureRules?: { files:ArchitectureRuleSnapshot; settings?:ArchitectureSettings };
  /** What the owner's folder holds beside the target branch while a planning turn reads there; plans come from the commit. */
  planningSource?: {commit:string;target:string;/** The committed text of `files`. */directory:string;files:{path:string;absent?:true}[];more?:number};
  /** The files that this plan may not change, because its work goes to a delivery branch. */
  fixedPolicy?: {files:string[];target:string};
  timeoutMs?: number;
  /** Why the workflow started this run, for the usage report: a retry or correction, the number of a parallel review, or the final review of the goal. It names the run, so one built from this invocation later does not inherit it. */
  purpose?:{run:string;recovery?:true;pass?:number;goalReview?:true};
  /** Bounds Temporal recovery for a final goal reviewer. */
  finalReviewAttempt?:'single';
  /** A ticket scope or existing-target verification turn with scoped read tools. */
  readOnlyTicketCheck?:true;
  /** Stop this read-only turn when the provider reports this much token usage. */
  ticketCheckTokenLimit?:number;
  /** Queue a required command on the Windows host before starting its deadline. */
  verificationSlot?: true;
  verificationClass?: 'short';
  /** Serialises this check with every other run of the same exclusive project check (see exclusiveCheckKey). */
  exclusiveCheck?: string;
  sharedCheck?: {key:string};
  waitForExclusiveCheck?: true;
  checkName?:string;
  mutation?: {maxSurvivors:number;files:string[]};
  property?: true;
  coverage?: CoverageSpec&{files:string[]};
  checkTier?: CheckTier;
  checkAdmission?: {candidate:string;base:string;target?:GitProject};
  checkWorkspace?: 'clean' | 'developer';
  /** Stable check identity when cwd is a particular clean checkout. */
  checkLogicalCwd?: string;
  crossBaseInputs?: {exclude:string[];policyHash:string};
  /** Declarative component selection requires fresh integration execution. */
  affectedCheck?: true;
  agent?: {role:'developer'|'verifier';name:string;task?:string;parent?:string};
  remoteWriter?: {project:string;goal:string;ticket:string;ticketLabel:string;maxConcurrent:number;protectedPaths?:string[];
    tracker?:TrackerConfig;checks?:string[];
    /** Missing means Claude cloud, as before #782. */
    runner?:RemoteWriterRunner;codexEnvironment?:string;
    /** The project's `remoteWriters.repository`. Missing means origin. */
    repository?:string};
  decisionRole?:import('./backend-selection.ts').DecisionRole;
  nativeCopilot?: boolean;
  /** An attended Codex role can require its native viewer before its first turn. */
  codexViewerRequired?: true;
  /** Reserved runtime supports startup-bound native model read receipts. */
  modelObservation?:1;
  nativeResume?:{provider:'codex'|'copilot'|'claude';session:string;path:string;invocation:string;directory:string;required?:true;
    codexRollout?:{identity:string;bytes:number;sha256:string}};
  backend?: import('./record-types.ts').BackendBinding;
  backendCommand?:import('../platform/cli-runtime.ts').CliCommand;
  /** The dispatched goal owns this binding for the lifetime of its work. */
  backendAdmitted?:true;
  instructions?: import('./engineering-skills.ts').InstructionSnapshot;
  codebaseMemory?:boolean;
  codebaseMemoryStatus?:CodebaseMemoryStatus;
  codebaseMemoryLaunchArgs?:string[];
  /** Optional caller-bound startup expectation, checked before any native model launch. */
  expectedCodebaseMemory?:CodebaseMemoryExpectation;
  /** Bound at Runner reservation, never derived from model text. */
  mvpMode?: 'change'|'review'|'answer';
  mvpAllowedPaths?: string[];
  mvpChecks?: string[];
  mvpArtifactDirectory?:string;
  mvpGit?:GitReadBinding;
  mvpReadSources?:ReadSources;
  mvpEvidenceReader?:RecoveryReaderBinding;
  verifierTransportPredecessor?:{id:string;directory:string;
    revision?:{candidate:string;base:string;target?:GitProject};
    control?:{workflowId:string;runId:string;revision:string};
    fenceDispatch?:true};
  /** Exact historical candidates and isolated ownership supplied by the runtime. */
  routineApproval?:{job:string;generation:number;workspace:import('./record-types.ts').Workspace;repository:string;target:string;commits:string[];
    upstream?:{remote:string;branch:string}};
}
export interface Handle { id: string; address: string; directory: string }
export interface VerificationTiming {
  queuedAt: string;
  startedAt: string;
  queueMs: number;
  runMs?: number;
  slot: 'acquired' | 'inherited';
}
export type ArchitectureRuleSnapshot=readonly (readonly [path:string,sha256:string])[];
/**
 * crucible.json `architecture`: `rules` names the project's house-rules file instead of .factory/architecture.md; `words` is the
 * word budget of ARCHITECTURE.md that `crucible architecture check` enforces (default 500).
 */
export interface ArchitectureSettings {rules?:string;words?:number}
/** The top-level `coverage` setting, apart from its command: where the report is and what it must reach. */
export interface CoverageSpec {report:string;minLines?:number;minBranches?:number;baseline?:string}
/** A check's tier: `fast` (the default) is what a Developer runs while working; `full` holds slower integration tests. */
export type CheckTier='fast'|'full';
/** Per-tier time budget for one delivery's checks, in seconds. */
export interface CheckBudget {fastSeconds:number;fullSeconds:number}
export interface GitProject {
  repo:string; target:string;
  /** A request-scoped local branch, bound to its approved policy and original tip. */
  delivery?:{branch:string;integration:string;base:string;head:string;policyFiles:string[]};
}
import type {TrackerConfig} from './record-types.ts';
export type {TrackerScope,TrackerConfig} from './record-types.ts';
/** The hosted runner that writes a remote Developer turn: one per CLI (GLOBAL-012). */
export type RemoteWriterRunner = 'claude' | 'codex' | 'copilot';
export interface CodebaseMemoryStatus {status:'disabled'|'degraded'|'skipped'|'ready';reason?:string;version?:string;executable?:string;workspace?:string}
export interface CodebaseMemoryExpectation {executable:string;workspace:string;cache:string;runtime:string;project?:string;providerArgs?:string[]}
/**
 * The commits a worker may name. `integration`: the branch that a delivery branch goes to. `earlier`: the undelivered commits of
 * earlier requests for the same ticket, which Crucible found itself when this one started.
 */
export interface GitReadBinding {branch:string;base?:string;target?:string;integration?:string;earlier?:readonly string[];pinnedFiles?:true;writeOperations?:readonly string[];allowRunBranchPush?:true}
export interface ReadSources {
 directories?:string[];
 files?:string[];
}
export interface CodexGoalCursor {session:string;path:string;identity:string;offset:number}

/** The shape checks/recovery-evidence.ts declares. That file's bytes are part of the verification policy hash, so it keeps its own. */
export interface RecoveryReaderBinding{manifest:string;sha256:string;commandPrefix:string;kind?:'temporal'}
