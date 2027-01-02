export interface CiCheckFields {
  kind: 'ci';
  name: string;
  provider: 'github-actions' | 'azure-pipelines';
  branchPrefix: string;
  workflow: string;
  timeoutMs?: number;
}
export interface CiExport {
  /** owner/repository on GitHub, organization/project/repository on Azure DevOps. */
  repository: string;
  base: string;
  author: string;
}
export type CiCheck = CiCheckFields & ({remote:string;export?:undefined}|{remote?:string;export:CiExport});
export interface CiRun {
  id: number;
  attempt: number;
  url: string;
  github?: GitHubRunStatus;
}
/** The CI service's observation in GitHub's words, separate from the Runner's check verdict. Azure Pipelines uses it too. */
export interface GitHubRunStatus {status:string; conclusion?:string; startedAt?:string;
  /** The agent pool of a queued build that has no agent online, and since when Crucible has seen it so. On GitHub the runner labels (`labels`) stand in its place. */
  noMachine?:{pool:string;labels?:true;since:string};
  /** The service gave the run up, and no build machine ever took one of its jobs. */noMachineTook?:{pool?:string}}
/** What Crucible knows of a CI wait: nothing pushed yet, pushed, how the build stands, or that a public export waits for its turn. */
export type CiWaitState='starting'|'locked'|'pushed'|'queued'|'running'|'ended'|'unavailable';
export interface CiJobEvidence {id?:number|string; name:string; steps?:string[]; tail?:string; logGap?:string}
export interface CiRequest {
  check: CiCheck;
  repo: string;
  target: string;
  cwd: string;
  candidate: string;
  base: string;
  policyHash: string;
  identity: string;
  directory: string;
  state?: string;
  ticket?: string;
  /** The message of a public export's commit, which is the title of its CI run. By default it names only the candidate. */
  title?: string;
}
export interface CiDestination {url:string; repository:string; candidate?:string}
export interface CiReceipt {
  check: CiCheck;
  candidate: string;
  base: string;
  policyHash: string;
  directory: string;
  identity: string;
  branch: string;
  status: 'passed' | 'failed' | 'unavailable';
  conclusion: string;
  run?: CiRun;
  jobs?: CiJobEvidence[];
  reason?: string;
  setupFailure?: true;
  initialFailure?: CiExportResult & {branch:string};
  startedAt: string;
  completedAt: string;
}
export interface CiBranchCleanup {request:CiRequest;destination:CiDestination}
export interface CiExportScope {
  repository: string;
  branchPrefix: string;
}
export type CiExportResult = Pick<CiReceipt,'status'|'conclusion'|'reason'|'run'|'jobs'|'setupFailure'>;
