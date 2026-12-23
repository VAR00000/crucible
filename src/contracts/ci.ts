export interface CiCheckFields {
  kind: 'ci';
  name: string;
  provider: 'github-actions';
  branchPrefix: string;
  workflow: string;
  timeoutMs?: number;
}
export interface CiExport {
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
/** GitHub's observation, separate from the Runner's check verdict. */
export interface GitHubRunStatus {status:string; conclusion?:string; startedAt?:string}
export interface CiJobEvidence {id?:number; name:string; steps?:string[]; tail?:string; logGap?:string}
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
