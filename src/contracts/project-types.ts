import type {CiCheck} from './ci.ts';
import type {ArchitectureSettings,CoverageSpec,CheckTier,CheckBudget,GitProject,TrackerConfig} from './invocation.ts';
import type {HoldSettings} from './owner-hold.ts';
import type {CopilotRole,ModelChoice,Parallelism} from './record-types.ts';
export type {ParallelismCaps,Parallelism} from './record-types.ts';
import type {InvocationTimeouts} from '../platform/timeouts.ts';
export interface CheckCommand {
  name: string;
  executable: string;
  args: string[];
  kind: 'test' | 'affected';
  timeoutMs?: number;
  runOnIntegration?: boolean;
  runOnContribution?: boolean;
  crossBaseInputs?: { exclude: string[] };
  verificationClass?: 'short';
  /** Needs a fixed port, database or device: runs one at a time across all tickets and Developer runs of the project. */
  exclusive?: boolean;
  /** fast (default): unit tests, lints, architecture checks a Developer runs while working; full: slower integration tests. */
  tier?: CheckTier;
  mutation?: {maxSurvivors:number};
  /** A property test, declared with kind "property": an ordinary command that is shown as a check of its own kind (#1173). */
  property?: true;
  coverage?: CoverageSpec;
  /** The environment profile this check runs against, after the local checks pass (#615). */
  environment?: string;
  /** The running-app capture declared as top-level `appEvidence` (#897). */
  appEvidence?: AppEvidence;
}
export interface Project extends GitProject {
  /** Prefixes authorized for per-request local delivery, each ending in /*. */
  deliveryBranches?:string[];
  /** Who is asked to review a pull request of a delivery: GitHub logins or owner/team, or Azure DevOps addresses and groups. */
  reviewers?:string[];
  id: string;
  configFile?: string;
  targetSource?: 'checkout';
  checkSource?: 'configured';
  upstream?: { remote: string; branch: string };
  checks: CheckCommand[];
  ciChecks?: CiCheck[];
  /** Enabling hosted Developers authorizes exporting run branches to this project's private origin. */
  /** runner: Claude cloud (default), Codex cloud or the Copilot coding agent. */
  remoteWriters?: {enabled?:boolean;maxConcurrent?:number;runner?:import('./invocation.ts').RemoteWriterRunner;codexEnvironment?:string;
    /** Private GitHub repository through which the work goes when origin is elsewhere, as with Azure Repos. */
    repository?:string};
  remoteWriterProtectedPaths?: string[];
  stall?: StallSettings;
  /** Binds automatically detected commands so later explicit edits remain authoritative. */
  inferredChecks?: {source:'npm-scripts';fingerprint:string};
  concurrency?: number;
  timeouts?: Partial<InvocationTimeouts>;
  modelPreferences?:ModelPreferences;
  /** Defaults on for supported projects; false disables factory-managed graph sessions. */
  codebaseMemory?:boolean;
  /** Verifier-driven repair rounds per assignment before it stops for an owner decision (default 5). */
  maxRepairRounds?:number;
  /** A new repository without checks yet: its first delivery declares them in its own crucible.json. */
  bootstrap?:true;
  /** Where intake tickets go; absent means inferred from the origin remote. */
  tracker?:TrackerConfig;
  /** suggest (default): propose one Matt Pocock route per new request; skip: straight to the ticket; auto: run the route without asking. */
  intake?:{workflow:IntakeWorkflow};
  /** The project's architecture house-rules file (default .factory/architecture.md). */
  architecture?:ArchitectureSettings;
  planning?:{requireCaseBlock?:boolean};
  /** Per-tier time budget for a delivery's checks (default fast 120 s, full 600 s); going over is a warning, never a block. */
  checkBudget?:CheckBudget;
  /** Defaults on. Run required checks in a detached checkout of the candidate. */
  cleanChecks?:boolean;
  /** Days to retain finished Blocked or Cancelled worktrees. Defaults to 3. */
  cleanup?:{retainDays?:number};
  /** Worker permissions (yolo, network hosts, approval wait); resolved with the global file by permissions.ts. */
  permissions?:Permissions;
  /** firstPassVerifiers (default 1): independent Verifier passes on the first review, findings unioned. */
  review?:{firstPassVerifiers?:number;allowPartialVerifiers?:boolean};
  /** Ignored since #970 (the owner decides every triage proposal). Kept as loaded so start grants approved before keep their hash. */
  autonomy?:string;
  triage?:TriageSettings;
  holds?:HoldSettings;
  /** auto (default): the scheduler sizes itself from the machine; explicit caps bound it. */
  parallelism?:Parallelism;
  /** How to reach the project's real environments (#615): never credentials, only tools, account labels and a probe. */
  environments?:EnvironmentProfile[];
}
export const stallDefaults={ciMinutes:20,resourceMinutes:30,activityMinutes:45};
export type StallSettings=Partial<Record<keyof typeof stallDefaults,number>>;
export type IntakeWorkflow='suggest'|'skip'|'auto';
export interface AppEvidence {when:'matching'|'all';paths?:string[];maxImages:number}
export type ModelPreferences=Partial<Record<CopilotRole,ModelChoice>>;
/**
 * Worker permissions, set in the global config.json and per project (`permissions` in crucible.json); the project wins.
 * yolo: workers run with full access and no approval prompts (built-in default on, the owner's choice).
 * network: hosts a sandboxed (--no-yolo) worker may reach, mapped onto what each backend supports.
 * approvalWaitMinutes: how long a worker approval the Factory cannot decide waits for the owner before it is declined.
 */
export interface Permissions {yolo?:boolean;network?:string[];approvalWaitMinutes?:number}
/** autoApply is always false when present: only start grants made before #970 carry it. */
export interface TriageSettings {narrowingRounds?:number;autoApply?:false}
/**
 * Environment profiles (#615): how a project reaches its real environments (test tenant, staging, a shared database).
 * Crucible stores only HOW to connect. Sign-in stays with each tool's own signed-in session, so a profile never holds a
 * password, token or key, and Crucible knows nothing about what the environment is.
 */
export const environmentLevels=['unattended','ask-first','read-only'] as const;
export const environmentToolKinds=['mcp','cli','connector'] as const;
/** unattended: agents read and run checks without asking. ask-first: every run needs the owner's go. read-only: agents only read. */
export type EnvironmentLevel=typeof environmentLevels[number];
export interface EnvironmentTool {name:string;kind:typeof environmentToolKinds[number];access:'read'|'write';note?:string}
export interface EnvironmentCommand {executable:string;args:string[];timeoutMs?:number}
export interface EnvironmentProfile {
  name:string;
  purpose:string;
  level:EnvironmentLevel;
  /** Which tool holds the signed-in session and which account label to use. Labels only, never a credential. */
  signIn?:{tool:string;account:string};
  tools:EnvironmentTool[];
  /** A cheap read that proves the connection works, run from the repository root without a shell. */
  probe:EnvironmentCommand;
}
