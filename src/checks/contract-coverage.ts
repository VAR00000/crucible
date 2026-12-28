import {readdirSync, statSync} from 'node:fs';
import {basename, join, relative, sep} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {CiCheck, CiReceipt} from './ci-check.ts';
import {readInvocationResult} from '../agents/herdr.ts';
import {insidePath} from '../platform/path-identity.ts';
import {computeContractCoverage, contractFile, ContractFileReadError, loadProjectContract, readContractFile,
  type ContractCoverage, type ProjectContract, type TaggedTestResult} from '../project/project-contract.ts';
import type {Project} from '../project/project.ts';
import type {FactoryStore, Intake} from '../store.ts';
import type {CheckRun,InvariantCoverage} from '../contracts/review.ts';
export type {InvariantCoverage} from '../contracts/review.ts';

export const noContract = 'no contract';
export const contractPurpose = contractFile + ' records project invariants and how to verify them.';

type CheckPolicy = Pick<Project, 'checks' | 'ciChecks'>;

export function optionalProjectContract(repo: string): ProjectContract | undefined {
  try {
    return loadProjectContract(repo);
  } catch (error) {
    if (error instanceof ContractFileReadError && (error.cause as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    throw error;
  }
}

function retainedJson(file: string, optional = false): unknown {
  try {
    return readContractFile(file, JSON.parse, true);
  } catch (error) {
    if (optional && error instanceof ContractFileReadError && (error.cause as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    throw error;
  }
}

interface RetainedTest extends TaggedTestResult {record: number}

function taggedTestResults(root: string): {results: RetainedTest[]; issue?: string} {
  const file = join(root, 'test-results.json');
  try {
    const retained = retainedJson(file, true);
    if (retained === undefined) return {results: []};
    if (!Array.isArray(retained)) throw new ContractFileReadError(file, 'expected an array');
    const results = retained.flatMap((test, index) =>
      test && Array.isArray(test.tags) && test.tags.every((tag: unknown) => typeof tag === 'string') &&
      ['not-run', 'passed', 'failed'].includes(test.status)
        ? [{tags: test.tags, status: test.status, record: index + 1}] : []);
    return {results};
  } catch (error) {
    if (!(error instanceof ContractFileReadError)) throw error;
    return {results: [], issue: error.message};
  }
}

interface CheckEvidence {
  receipts: {name: string; exitCode: 0; file: string; run: CheckRun}[];
  issues: Map<string, Set<string>>;
}

function recordIssue(issues: CheckEvidence['issues'], message: string, names: readonly string[]) {
  const affected = issues.get(message) ?? new Set<string>();
  for (const name of names) affected.add(name);
  issues.set(message, affected);
}

function passingCheck(evidence: CheckEvidence, directory: string, localNames: readonly string[],
  scope?: {invocation?: string; check?: string; outcome?: string}): void {
  let names = scope?.check ? [scope.check] : localNames;
  try {
    const spec = retainedJson(join(directory, 'invocation.json')) as {id?: unknown; checkName?: unknown} | null;
    if (typeof spec?.id !== 'string' || typeof spec.checkName !== 'string' ||
        (scope?.invocation !== undefined && scope.invocation !== spec.id)) return;
    names = [spec.checkName];
    const result = readInvocationResult({directory, id: spec.id}, undefined,
      (file, optional) => retainedJson(file, optional && basename(file) !== 'result.json'));
    if (result.state === 'completed' && result.exitCode === 0 && !result.failure && !result.failureCode &&
        !result.checkContention?.peers?.length) {
      const runMs = result.verificationTiming?.runMs;
      evidence.receipts.push({name: spec.checkName, exitCode: 0, file: join(directory, 'result.json'),
        run: {id: spec.id, exitCode: 0, ...(scope?.outcome ? {outcome: scope.outcome} : {}),
          ...(Number.isFinite(runMs) ? {runMs} : {})}});
    }
  } catch (error) {
    if (error instanceof ContractFileReadError) recordIssue(evidence.issues, error.message, names);
  }
}

function passingGoalChecks(evidence: CheckEvidence, root: string, localNames: readonly string[], ciChecks: readonly CiCheck[]): void {
  const pending: {directory: string; outcome?: string}[] = [{directory: root}];
  const ciNames = ciChecks.map(check => check.name);
  while (pending.length) {
    const {directory, outcome: parentOutcome} = pending.pop()!;
    let entries;
    try {
      entries = readdirSync(directory, {withFileTypes: true});
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      recordIssue(evidence.issues, new ContractFileReadError(directory, error).message, [...localNames, ...ciNames]);
      continue;
    }
    if (entries.some(entry => entry.name === '.git')) continue;
    let outcome = parentOutcome;
    if (entries.some(entry => entry.name === 'outcome-key.txt' && entry.isFile())) {
      try {
        outcome = readContractFile(join(directory, 'outcome-key.txt'), text => text.trim(), true) || outcome;
      } catch {/* The check record can still be displayed on its own. */}
    }
    if (entries.some(entry => entry.name === 'invocation.json')) passingCheck(evidence, directory, localNames, {outcome});
    for (const entry of entries) {
      const file = join(directory, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) pending.push({directory: file, outcome});
      if (!ciChecks.length ||
          (entry.name !== 'ci-evidence.json' && !/^ci-[\da-f-]{36}\.json$/i.test(entry.name))) continue;
      try {
        const receipt = retainedJson(file) as CiReceipt;
        const check = ciChecks.find(check => isDeepStrictEqual(check, receipt?.check));
        if (check && receipt.status === 'passed') evidence.receipts.push({name: check.name, exitCode: 0, file,
          run: {id: receipt.identity, conclusion: receipt.conclusion, completedAt: receipt.completedAt, ...(outcome ? {outcome} : {})}});
      } catch (error) {
        if (!(error instanceof ContractFileReadError)) throw error;
        recordIssue(evidence.issues, error.message, ciNames);
      }
    }
  }
}

function goalArtifactRoot(state: string, goal: Intake): string {
  const root = join(state, 'native', goal.id, 'artifacts');
  return goal.temporalAdmission ? join(root, 'temporal-' + goal.temporalAdmission.revision) : root;
}

export function latestContractCoverage(contract: ProjectContract, project: CheckPolicy, state: string,
  store?: FactoryStore, projectId?: string) {
  const goal = projectId ? store?.intakes(projectId).at(-1) : undefined;
  const legacyChecks = goal && !goal.temporalAdmission ? store?.list(goal.project).flatMap(job =>
    job.goal?.intake === goal.id || job.id === goal.job || goal.jobs?.includes(job.id)
      ? (job.evidence ?? []).map(check => ({...check, outcome: job.goal?.key})) : []) : undefined;
  return {goal: goal?.id ?? null, ...readContractCoverage(contract, goal?.temporalProject ?? project, state,
    goal && goalArtifactRoot(state, goal), legacyChecks)};
}

export function readContractCoverage(contract: ProjectContract, configured: CheckPolicy, state: string, root?: string,
  legacyChecks: readonly {directory: string; invocation: string; check: string; outcome?: string}[] = []) {
  const hasArtifacts = root && insidePath(state, root) && statSync(root, {throwIfNoEntry: false})?.isDirectory();
  const ciChecks = configured.ciChecks ?? [];
  const localNames = configured.checks.map(check => check.name);
  const evidence: CheckEvidence = {receipts: [], issues: new Map()};
  if (hasArtifacts) passingGoalChecks(evidence, root, localNames, ciChecks);
  for (const check of legacyChecks) if (insidePath(state, check.directory))
    passingCheck(evidence, check.directory, localNames, check);

  const {results, issue} = hasArtifacts ? taggedTestResults(root) : {results: [], issue: undefined};
  const coverage = computeContractCoverage(contract, [...configured.checks, ...ciChecks], evidence.receipts, results, issue !== undefined);
  if (issue) recordIssue(evidence.issues, issue, contract.invariants.filter(item => item.kind === 'testable').map(item => item.id));
  const pendingReasons: Record<string, string[]> = {};
  const unassignedIssues: string[] = [];
  for (const [message, names] of evidence.issues) {
    const affected = coverage.pending.filter(id => names.has(id));
    if (!affected.length) unassignedIssues.push(message);
    for (const id of affected) (pendingReasons[id] ??= []).push(message);
  }
  const total = contract.invariants.length;
  const {proven, pending, missing} = coverage;
  const summary = `${proven.length} of ${total} invariants proven; pending: ${pending.join(', ') || 'none'}; missing: ${missing.join(', ') || 'none'}`;
  const statusById = new Map<string, keyof ContractCoverage>();
  for (const status of ['proven', 'pending', 'missing'] as const) {
    for (const id of coverage[status]) statusById.set(id, status);
  }
  const invariants: InvariantCoverage[] = contract.invariants.map(({id, text, ...invariant}) => {
    const status = statusById.get(id)!;
    const row:InvariantCoverage = {id, text, status};
    if (invariant.kind === 'checkable') {
      const check = status === 'proven' ? evidence.receipts.find(receipt => receipt.name === id) : undefined;
      if (check) return {...row, proof: {kind: 'check', name: id, run: check.run,
        receipt: relative(root && insidePath(root, check.file) ? root : state, check.file).split(sep).join('/')}};
      return {...row, detail: status === 'missing' ? `No configured check named ${id}.` : `No passing receipt for check ${id}.`};
    }
    const tag = invariant.test_tag;
    const matches=results.filter(item=>item.tags.includes(tag));
    // A passing example alone must not hide another failing or skipped example in the same file.
    const result=issue?'unavailable':matches.some(item=>item.status==='failed')?'failed':
      matches.some(item=>item.status==='not-run')?'not-run':matches.length?'passed':undefined;
    row.tagEvidence={tag,...(result?{result}:{})};
    const test = status === 'proven' ? results.find(test => test.status === 'passed' && test.tags.includes(tag)) : undefined;
    if (test) return {...row, proof: {kind: 'test', name: tag, receipt: 'test-results.json', record: test.record,
      test: {tags: test.tags, status: test.status}}};
    return {...row, detail: status === 'missing' ? `No recorded test tagged ${tag}.` :
      issue ? 'Tagged test results could not be read.' : `No passing result for test tag ${tag}.`};
  });
  return {summary, invariants, coverage: {
    total, ...coverage, ...(issue ? {testResultsIssue: issue} : {}),
    ...(Object.keys(pendingReasons).length ? {pendingReasons} : {}),
    ...(unassignedIssues.length ? {evidenceIssues: unassignedIssues} : {}),
  }};
}
