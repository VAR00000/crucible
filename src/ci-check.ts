export interface CiExport {
  repository: string;
  base: string;
  author: string;
}

export interface CiExportScope {
  repository: string;
  branchPrefix: string;
}

interface CiCheckFields {
  kind: 'ci';
  name: string;
  provider: 'github-actions';
  branchPrefix: string;
  workflow: string;
  timeoutMs?: number;
}
export type CiCheck = CiCheckFields & ({remote:string;export?:undefined}|{remote?:string;export:CiExport});

export const DEFAULT_CI_TIMEOUT_MS = 60 * 60_000;
const MAX_CI_TIMEOUT_MS = 24 * DEFAULT_CI_TIMEOUT_MS;
const ciKeys = new Set(['kind', 'name', 'provider', 'remote', 'branchPrefix', 'workflow', 'timeoutMs', 'export']);
const exportKeys = new Set(['repository', 'base', 'author']);
const safeBranch = (value:string) => value.length <= 120 && !/^refs(?:\/|$)/i.test(value) &&
  value.split('/').every(part => /^[\w][\w.-]*$/.test(part) && !part.includes('..') && !/\.(?:lock)?$/i.test(part));

export function ciExportAuthor(author:string) {
  const identity = /^([^<>]+) <([\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)*)>$/i.exec(author);
  const name=identity?.[1],email=identity?.[2];
  if (!name || !email || name.trim()!==name || /[\p{Cc}\p{Cf}]/u.test(author) || /^[.,:;'"\\]|[.,:;'"\\]$/.test(name)) return;
  const [local,domain]=email.split('@') as [string,string];
  if (local.length>64 || local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
    domain.split('.').some(label=>label.length>63 || label.startsWith('-') || label.endsWith('-'))) return;
  return {name,email};
}

function parseCiExport(value:CiExport):CiExport {
  if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(key=>!exportKeys.has(key)) ||
    typeof value.repository!=='string' || !/^(?=[^/]{1,39}\/)[a-z\d]+(?:-[a-z\d]+)*\/[a-z\d_.-]{1,100}$/i.test(value.repository) ||
    value.repository.trim()!==value.repository || /\/\.{1,2}$/.test(value.repository) ||
    typeof value.base!=='string' || value.base.trim()!==value.base || !safeBranch(value.base) ||
    typeof value.author!=='string' || value.author.length>254 || !ciExportAuthor(value.author)) {
    throw Error('Invalid CI check export: supply a GitHub owner/repository, base branch and author in Name <email> format');
  }
  const {repository,base,author}=value;
  return {repository,base,author};
}

export function parseCiCheck(value: CiCheck): CiCheck {
  const {name, provider, remote, branchPrefix, workflow, timeoutMs} = value;
  const publication=value.export===undefined?undefined:parseCiExport(value.export);
  if (Object.keys(value).some(key => !ciKeys.has(key)) || typeof name !== 'string' ||
    !name.trim() || name.length > 100 || /[\p{Cc}\p{Cf}]/u.test(name) || provider !== 'github-actions' ||
    ((remote!==undefined || !publication) && (typeof remote!=='string' || !/^[\w][\w.-]{0,79}$/.test(remote))) ||
    typeof branchPrefix !== 'string' || !safeBranch(branchPrefix) ||
    typeof workflow !== 'string' || !/^(?:[1-9]\d{0,15}|[\w][\w.-]{0,119}\.ya?ml)$/.test(workflow) ||
    (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_CI_TIMEOUT_MS))) {
    throw Error('Invalid CI check: supply a name, github-actions provider, Git remote name, branchPrefix, workflow filename or ID, and an optional positive timeoutMs up to 24 hours');
  }
  const check:CiCheckFields={kind:'ci',name,provider,branchPrefix,workflow,...(timeoutMs===undefined?{}:{timeoutMs})};
  if(publication?.base.toLowerCase().startsWith(branchPrefix.toLowerCase()+'/'))
    throw Error('The CI export branch prefix must reserve a namespace outside the public base branch');
  return publication?{...check,...(remote===undefined?{}:{remote}),export:publication}:
    {kind:'ci',name,provider,remote:remote!,branchPrefix,workflow,...(timeoutMs===undefined?{}:{timeoutMs})};
}

export interface CiRun {
  id: number;
  attempt: number;
  url: string;
  github?: GitHubRunStatus;
}

/** GitHub's observation, separate from the Runner's check verdict. */
export interface GitHubRunStatus {status:string; conclusion?:string; startedAt?:string}

export interface CiJobEvidence {id?:number; name:string; steps?:string[]; tail?:string; logGap?:string}

export type CiInspection = {status:'pending';run?:CiRun;queued?:true} |
  {status:'unavailable';reason:string;run?:CiRun;jobs?:CiJobEvidence[];conclusion?:'cancelled';completed?:true} |
  {status:'passed'|'failed';conclusion:string;run:CiRun;jobs?:CiJobEvidence[];reason?:string;setupFailure?:true};

/** Display evidence from an export activity's provider poll. */
export interface CiRunProgress {
  identity:string;
  candidate:string;
  base:string;
  name:string;
  url?:string;
  state?:'queued'|'running'|'unavailable';
  lockWait?:string;
  github?:GitHubRunStatus;
  at:string;
}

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

export type CiScanRefusal = {status:'failed';conclusion:'scan_refused';reason:string};

export type CiExportResult = Pick<CiReceipt,'status'|'conclusion'|'reason'|'run'|'jobs'|'setupFailure'>;

export interface CiDestination {url:string; repository:string; candidate?:string}
export interface CiBranchCleanup {request:CiRequest;destination:CiDestination}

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

export const ciBranch = (check:CiCheck,identity:string) => `${check.branchPrefix}/${identity}`;

function ciAttemptEvidence(attempt:CiExportResult) {
  const {run,reason,jobs}=attempt;
  return [run?.url,reason,...(jobs??[]).map(job=>[
    `Failed job: ${job.name}`,
    job.steps?.length?`Failing steps: ${job.steps.join(', ')}`:'Failing step unavailable.',
    job.tail?job.tail.split('\n').map(line=>'    '+line).join('\n'):'Log tail unavailable.',
    job.logGap,
  ].filter(Boolean).join('\n'))].filter((line):line is string=>!!line);
}

export function ciEvidenceText(receipt:CiReceipt):string {
  const {check,candidate,branch,conclusion,initialFailure}=receipt;
  const status=conclusion==='queued'?'was still queued at the wait deadline':`concluded ${conclusion}`;
  return [
    ...(initialFailure?[`Remote CI check ${check.name} on ${candidate} (${initialFailure.branch}) failed during setup.`,
      ...ciAttemptEvidence(initialFailure)]:[]),
    `${initialFailure?'Automatic retry of remote CI check':'Remote CI check'} ${check.name} on ${candidate} (${branch}) ${status}.`,
    ...ciAttemptEvidence(receipt),
  ].join('\n\n');
}
