import type {CiCheckFields,CiExport,CiCheck} from '../contracts/ci.ts';
export type {CiExport,CiCheck} from '../contracts/ci.ts';
import type {CiRun,GitHubRunStatus,CiJobEvidence,CiReceipt} from '../contracts/ci.ts';
export type {CiRun,GitHubRunStatus,CiJobEvidence,CiRequest,CiDestination,CiReceipt,CiBranchCleanup,CiExportScope} from '../contracts/ci.ts';
import type {CiExportResult} from '../contracts/ci.ts';
export type {CiExportResult} from '../contracts/ci.ts';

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

const exportRepository={
  'github-actions':/^(?=[^/]{1,39}\/)[a-z\d]+(?:-[a-z\d]+)*\/[a-z\d_.-]{1,100}$/i,
  'azure-pipelines':/^[a-z\d][a-z\d-]{0,49}(?:\/(?:[\w.~()-]|%[\dA-F]{2}){1,192}){2}$/i,
};

function parseCiExport(value:CiExport,provider:CiCheck['provider']):CiExport {
  if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(key=>!exportKeys.has(key)) ||
    typeof value.repository!=='string' || !exportRepository[provider]?.test(value.repository) ||
    value.repository.trim()!==value.repository || /\/\.{1,2}(?:\/|$)/.test(value.repository) ||
    typeof value.base!=='string' || value.base.trim()!==value.base || !safeBranch(value.base) ||
    typeof value.author!=='string' || value.author.length>254 || !ciExportAuthor(value.author)) {
    throw Error('Invalid CI check export: supply '+(provider==='azure-pipelines'?
      'an Azure DevOps organization/project/repository':'a GitHub owner/repository')+', base branch and author in Name <email> format');
  }
  const {repository,base,author}=value;
  return {repository,base,author};
}

// An Azure pipeline's YAML file can sit in any folder. GitHub reads workflows from .github/workflows only.
const workflows={
  'github-actions':/^(?:[1-9]\d{0,15}|[\w][\w.-]{0,119}\.ya?ml)$/,
  'azure-pipelines':/^(?:[1-9]\d{0,15}|(?:\.?[\w][\w.-]*\/)*[\w][\w.-]{0,119}\.ya?ml)$/,
};

export function parseCiCheck(value: CiCheck): CiCheck {
  const {name, provider, remote, branchPrefix, workflow, timeoutMs} = value;
  const publication=value.export===undefined?undefined:parseCiExport(value.export,provider);
  if (Object.keys(value).some(key => !ciKeys.has(key)) || typeof name !== 'string' ||
    !name.trim() || name.length > 100 || /[\p{Cc}\p{Cf}]/u.test(name) || !Object.hasOwn(workflows,provider) ||
    ((remote!==undefined || !publication) && (typeof remote!=='string' || !/^[\w][\w.-]{0,79}$/.test(remote))) ||
    typeof branchPrefix !== 'string' || !safeBranch(branchPrefix) ||
    typeof workflow !== 'string' || !workflows[provider].test(workflow) || workflow.length>260 ||
    (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_CI_TIMEOUT_MS))) {
    throw Error('Invalid CI check: supply a name, github-actions or azure-pipelines provider, Git remote name, branchPrefix, workflow filename or ID (for Azure Pipelines the YAML file\'s path in the repository or the pipeline ID), and an optional positive timeoutMs up to 24 hours');
  }
  if(publication&&provider==='azure-pipelines'&&/^\d+$/.test(workflow))
    throw Error('An Azure Pipelines export names its workflow by the YAML file, so that Crucible can keep the reviewed version of that file');
  const check:CiCheckFields={kind:'ci',name,provider,branchPrefix,workflow,...(timeoutMs===undefined?{}:{timeoutMs})};
  if(publication?.base.toLowerCase().startsWith(branchPrefix.toLowerCase()+'/'))
    throw Error('The CI export branch prefix must reserve a namespace outside the public base branch');
  return publication?{...check,...(remote===undefined?{}:{remote}),export:publication}:
    {kind:'ci',name,provider,remote:remote!,branchPrefix,workflow,...(timeoutMs===undefined?{}:{timeoutMs})};
}

export type CiInspection = {status:'pending';run?:CiRun;queued?:true} |
  {status:'unavailable';reason:string;run?:CiRun;jobs?:CiJobEvidence[];conclusion?:'cancelled';completed?:true;
    /** No build can start before a person switches the workflow or pipeline on, so waiting is no use. */switchedOff?:true} |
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
  /** The run ended without a result, and Crucible waits for a new attempt of it. */
  ended?:true;
  at:string;
}

export type CiScanRefusal = {status:'failed';conclusion:'scan_refused';reason:string};

/** The YAML files of the Azure pipelines that these checks wait for. Unlike a GitHub workflow, such a file can have any path. */
export const azurePipelineFiles=(checks:unknown):string[]=>!Array.isArray(checks)?[]:checks.flatMap((check:Partial<CiCheck>|undefined)=>
  check?.kind==='ci'&&check.provider==='azure-pipelines'&&typeof check.workflow==='string'&&/\.ya?ml$/i.test(check.workflow)?[check.workflow]:[]);
/** Why a run that was still going at the wait deadline goes to the owner: no repair makes the pipeline itself faster (#1242). */
export function slowCiReason(check:CiCheck):string{
  const seconds=Math.round((check.timeoutMs??DEFAULT_CI_TIMEOUT_MS)/1000);
  const limit=seconds<120?`${seconds} seconds`:`${Math.round(seconds/60)} minutes`;
  return `The run took longer than the ${limit} this project allows and was still going when Crucible stopped waiting. `+
    'To allow more time, raise timeoutMs of this check in crucible.json, commit it, then cancel and start the request again.';
}
/** A passed run counts although its temporary branch stays behind: only the right to delete it is missing (#1239). */
export const keptCiBranch=(branches:string)=>`The temporary branch ${branches} could not be deleted. The account Crucible pushes with needs the right to delete `+
  'these branches: on GitHub a ruleset or branch protection can refuse it, in Azure Repos it is "Force push (rewrite history, delete branches)". `crucible doctor` lists what is left.';

/** The hosted build is switched off, so the push starts nothing. The address stands in brackets, which the lists leave out. */
export const switchedOffCi=(name:string,service:'GitHub'|'Azure DevOps',url:string,paused=false):Extract<CiInspection,{status:'unavailable'}>=>
  ({status:'unavailable',switchedOff:true,reason:`The build ${name} is ${paused?'paused':'switched off'} on ${service}. Switch it on (${url}), then choose Re-check.`});
export const SWITCHED_OFF_CI='switched off';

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

/** Keep these words: a goal's workflow puts them in the repair Developer's input, and a resume compares that input exactly, also after an update. */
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
