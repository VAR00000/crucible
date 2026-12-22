// Record shapes that modules below their owners read. Each owner re-exports its own, so most code imports from there.
export interface Workspace { path: string; branch: string; base: string; missingToolsAtSetup?: string[] }
export interface IssueRequest { url: string; message: number }
export interface RetainedIssue {
  url: string;
  status: 'read' | 'unavailable';
  observedAt: string;
  invocation: string;
  directory: string;
  file?: string;
  sha256?: string;
  title?: string;
  error?: string;
}
export interface IssueSource extends IssueRequest, RetainedIssue {}
export interface ModelChoice { modelId:string; reasoningEffort?:string }
export type CopilotRole='orchestrator'|'developer'|'verifier';
export type CliBackend='copilot'|'codex'|'claude';
export interface BackendBinding {cli:CliBackend;model:string;reasoning:string}
export interface PauseAcknowledgement { controlRevision: number; pausedByUser: boolean; phase: 'Running'|'Pausing'|'Paused' }
export interface TicketIntegrationStep {
  keys:string[];
  files:string[];
  conflicts?:string[];
  state:'collecting'|'integrating'|'withdrawing'|'delivered'|'fallback';
  workflowId?:string;
  directory:string;
  verificationDirectory?:string;
  startedAt:string;
  deadlineAt?:string;
  finishedAt?:string;
  reason?:string;
}
export type {OwnerRuleCard,OwnerAsk} from './owner-ask.ts';
export interface TaskAction {executable: string; arguments: string; directory: string}
export interface DashboardTask {name: string; action: TaskAction; boot: boolean; interval: 'PT5M'}
export interface ParallelismCaps {maxParallelTickets?:number;maxAgentsPerTicket?:number;maxLocalJobs?:number;stepDownAfterSeconds?:number}
export type Parallelism='auto'|ParallelismCaps;
/**
 * The part of a shared Azure DevOps project that is this repository's tracker queue (#79). Without one, the queue lists only the
 * work items Crucible filed or bound, never the whole project.
 */
export interface TrackerScope {kind:'parent'|'area'|'tag'|'query'; value:string; inferred?:true}
/** The project's ticket tracker (crucible.json `tracker`); absent means inferred from the origin remote. */
export type TrackerConfig =
  | {type:'github'; repo?:string}
  | {type:'azure-devops'; organization:string; project:string; workItemType?:string; areaPath?:string; closedState?:string; scope?:TrackerScope}
  | {type:'none'};
export type FactoryRole='orchestrator'|'developer'|'verifier';
/** Roles of one turn each: the Orchestrator's triage of a stopped ticket and the independent review of its ruling. */
export type DecisionRole='triage'|'rulingReview';
export type SuperagentTool='codex'|'claude'|'copilot';
export interface SharedCheckOwner {pid:number;identity:string;job?:string}
export interface CheckContention {peers?:SharedCheckOwner[];suggestExclusive?:true}
