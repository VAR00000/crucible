export interface CiCheck {
  kind: 'ci';
  name: string;
  provider: 'github-actions';
  remote: string;
  branchPrefix: string;
  workflow: string;
  timeoutMs?: number;
}

export const DEFAULT_CI_TIMEOUT_MS = 60 * 60_000;
const MAX_CI_TIMEOUT_MS = 24 * DEFAULT_CI_TIMEOUT_MS;
const ciKeys = new Set(['kind', 'name', 'provider', 'remote', 'branchPrefix', 'workflow', 'timeoutMs']);

export function parseCiCheck(value: CiCheck): CiCheck {
  const {name, provider, remote, branchPrefix, workflow, timeoutMs} = value;
  if (Object.keys(value).some(key => !ciKeys.has(key)) || typeof name !== 'string' ||
    !name.trim() || name.length > 100 || /[\p{Cc}\p{Cf}]/u.test(name) || provider !== 'github-actions' ||
    typeof remote !== 'string' || !/^[\w][\w.-]{0,79}$/.test(remote) ||
    typeof branchPrefix !== 'string' || branchPrefix.length > 120 || /^refs(?:\/|$)/i.test(branchPrefix) ||
    !branchPrefix.split('/').every(part => /^[\w][\w.-]*$/.test(part) && !part.includes('..') && !/\.(?:lock)?$/i.test(part)) ||
    typeof workflow !== 'string' || !/^(?:[1-9]\d{0,15}|[\w][\w.-]{0,119}\.ya?ml)$/.test(workflow) ||
    (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_CI_TIMEOUT_MS))) {
    throw Error('Invalid CI check: supply a name, github-actions provider, Git remote name, branchPrefix, workflow filename or ID, and an optional positive timeoutMs up to 24 hours');
  }
  return {kind:'ci', name, provider, remote, branchPrefix, workflow, ...(timeoutMs === undefined ? {} : {timeoutMs})};
}

export interface CiRun {
  id: number;
  attempt: number;
  url: string;
}

export interface CiJobEvidence {name:string; tail?:string}

export type CiInspection = {status:'pending';run?:CiRun;queued?:true} |
  {status:'unavailable';reason:string;run?:CiRun} |
  {status:'passed'|'failed';conclusion:string;run:CiRun;jobs?:CiJobEvidence[];reason?:string};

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
}

export interface CiDestination {url:string; repository:string}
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
  startedAt: string;
  completedAt: string;
}

export const ciBranch = (check:CiCheck,identity:string) => `${check.branchPrefix}/${identity}`;
