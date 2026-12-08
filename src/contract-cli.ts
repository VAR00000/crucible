import {existsSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {CiCheck, CiReceipt} from './ci-check.ts';
import {GitDelivery} from './git.ts';
import {readInvocationResult} from './herdr.ts';
import {insidePath, samePath} from './path-identity.ts';
import {computeContractCoverage, ContractFileReadError, loadProjectContract, readContractFile, type TaggedTestResult} from './project-contract.ts';
import {loadProject, projectFileCandidates, type Project} from './project.ts';
import {assertNotFactoryRepository} from './self-target.ts';
import {repositoryState} from './startup.ts';
import {FactoryStore, type Intake} from './store.ts';

async function resolveProject(
  stateFile: string, projects: Project[], argument?: string,
): Promise<Pick<Project, 'repo' | 'checks' | 'ciChecks'> & {id?: string; target?: string}> {
  const registered = projects.find(project => project.id === argument);
  const path = resolve(argument ?? '.');
  const stat = registered ? undefined : statSync(path, {throwIfNoEntry: false});
  const state = dirname(stateFile);
  if (stat?.isFile()) return loadProject(path, undefined, state, {allowEmptyChecks: true});
  if (!registered && !stat?.isDirectory()) throw Error('Unknown project. Provide a registered ID, repository directory or project config.');

  const repo = registered?.repo ?? await new GitDelivery().command(path, 'rev-parse', '--show-toplevel')
    .catch(() => { throw Error('Provide a project or run this command inside its Git repository.'); });
  const config = [registered?.configFile, ...projectFileCandidates(repo)].find(file => file && existsSync(file));
  if (config) {
    const current = loadProject(config, undefined, state, {allowEmptyChecks: true});
    if (registered && (current.id !== registered.id || current.target !== registered.target || !samePath(current.repo, repo)))
      throw Error('The project config no longer matches the registered project.');
    return current;
  }
  assertNotFactoryRepository(repo, undefined, false, state);
  if (registered) return registered;
  const matching = projects.filter(project => samePath(project.repo, repo));
  if (matching.length < 2) return matching[0] ?? {repo, checks: []};
  const branch = await new GitDelivery().command(repo, 'symbolic-ref', '--quiet', '--short', 'HEAD').catch(() => undefined);
  const current = matching.filter(project => project.target === branch);
  if (current.length === 1) return current[0]!;
  throw Error('More than one registered project uses this repository. Provide a project ID.');
}

function retainedJson(file: string, optional = false): unknown {
  try {
    return readContractFile(file, JSON.parse, true);
  } catch (error) {
    if (optional && error instanceof ContractFileReadError && (error.cause as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    throw error;
  }
}

function taggedTestResults(root: string): {results: TaggedTestResult[]; issue?: string} {
  const file = join(root, 'test-results.json');
  try {
    const retained = retainedJson(file, true);
    if (retained === undefined) return {results: []};
    if (!Array.isArray(retained)) throw new ContractFileReadError(file, 'expected an array');
    const results = retained.filter((test): test is TaggedTestResult =>
      test && Array.isArray(test.tags) && test.tags.every((tag: unknown) => typeof tag === 'string') &&
      ['not-run', 'passed', 'failed'].includes(test.status));
    return {results};
  } catch (error) {
    if (!(error instanceof ContractFileReadError)) throw error;
    return {results: [], issue: error.message};
  }
}

interface CheckEvidence {
  receipts: {name: string; exitCode: 0}[];
  issues: Map<string, Set<string>>;
}

function recordIssue(issues: CheckEvidence['issues'], message: string, names: readonly string[]) {
  const affected = issues.get(message) ?? new Set<string>();
  for (const name of names) affected.add(name);
  issues.set(message, affected);
}

function passingCheck(evidence: CheckEvidence, directory: string, localNames: readonly string[],
  expected?: {invocation: string; check: string}): void {
  let names = expected ? [expected.check] : localNames;
  try {
    const spec = retainedJson(join(directory, 'invocation.json')) as {id?: unknown; checkName?: unknown} | null;
    if (typeof spec?.id !== 'string' || typeof spec.checkName !== 'string' || (expected && expected.invocation !== spec.id)) return;
    names = [spec.checkName];
    const result = readInvocationResult({directory, id: spec.id}, undefined,
      (file, optional) => retainedJson(file, optional && basename(file) !== 'result.json'));
    if (result.state === 'completed' && result.exitCode === 0 && !result.failure && !result.failureCode &&
        !result.checkContention?.peers?.length) evidence.receipts.push({name: spec.checkName, exitCode: 0});
  } catch (error) {
    if (error instanceof ContractFileReadError) recordIssue(evidence.issues, error.message, names);
  }
}

function passingGoalChecks(evidence: CheckEvidence, root: string, localNames: readonly string[], ciChecks: readonly CiCheck[]): void {
  const pending = [root];
  const ciNames = ciChecks.map(check => check.name);
  while (pending.length) {
    const directory = pending.pop()!;
    let entries;
    try {
      entries = readdirSync(directory, {withFileTypes: true});
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      recordIssue(evidence.issues, new ContractFileReadError(directory, error).message, [...localNames, ...ciNames]);
      continue;
    }
    if (entries.some(entry => entry.name === '.git')) continue;
    if (entries.some(entry => entry.name === 'invocation.json')) passingCheck(evidence, directory, localNames);
    for (const entry of entries) {
      const file = join(directory, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) pending.push(file);
      if (!ciChecks.length ||
          (entry.name !== 'ci-evidence.json' && !/^ci-[\da-f-]{36}\.json$/i.test(entry.name))) continue;
      try {
        const receipt = retainedJson(file) as CiReceipt;
        const check = ciChecks.find(check => isDeepStrictEqual(check, receipt?.check));
        if (check && receipt.status === 'passed') evidence.receipts.push({name: check.name, exitCode: 0});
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

export async function contractCheck(state: string, argument: string | undefined, json: boolean, discoverState: boolean): Promise<number> {
  let store: FactoryStore | undefined;
  let report;
  try {
    if (discoverState) {
      const location = resolve(argument ?? '.');
      const stat = statSync(location, {throwIfNoEntry: false});
      if (stat?.isDirectory() || stat?.isFile())
        state = await repositoryState(stat.isDirectory() ? location : dirname(location), state);
    }
    const stateFile = join(state, 'factory.sqlite');
    store = existsSync(stateFile) ? new FactoryStore(stateFile, {readOnly: true}) : undefined;
    const projects = store?.projects() ?? [];
    const project = await resolveProject(stateFile, projects, argument);
    const contract = loadProjectContract(project.repo);
    const registered = projects.find(item => item.id === project.id && item.target === project.target && samePath(item.repo, project.repo));
    const goal = registered && store?.intakes(registered.id).at(-1);
    const root = goal && goalArtifactRoot(state, goal);
    const hasArtifacts = root && insidePath(state, root) && statSync(root, {throwIfNoEntry: false})?.isDirectory();
    const configured = goal?.temporalProject ?? project;
    const ciChecks = configured.ciChecks ?? [];
    const localNames = configured.checks.map(check => check.name);
    const evidence: CheckEvidence = {receipts: [], issues: new Map()};
    if (hasArtifacts) passingGoalChecks(evidence, root, localNames, ciChecks);
    if (goal && registered && store && !goal.temporalAdmission) {
      for (const job of store.list(registered.id)) {
        if (job.goal?.intake !== goal.id && job.id !== goal.job && !goal.jobs?.includes(job.id)) continue;
        for (const check of job.evidence ?? []) if (insidePath(state, check.directory))
          passingCheck(evidence, check.directory, localNames, check);
      }
    }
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
    report = {valid: true, goal: goal?.id ?? null, coverage: {
      total: contract.invariants.length, ...coverage, ...(issue ? {testResultsIssue: issue} : {}),
      ...(Object.keys(pendingReasons).length ? {pendingReasons} : {}),
      ...(unassignedIssues.length ? {evidenceIssues: unassignedIssues} : {}),
    }};
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (json) writeFileSync(1, JSON.stringify({valid: false, error: message}) + '\n');
    else writeFileSync(2, message + '\n');
    return 1;
  } finally {
    store?.close();
  }

  const {total, proven, pending, missing, pendingReasons, evidenceIssues} = report.coverage;
  const summary = [`${proven.length} of ${total} invariants proven; ` +
    `pending: ${pending.join(', ') || 'none'}; missing: ${missing.join(', ') || 'none'}`,
    ...pending.flatMap(id => (pendingReasons?.[id] ?? []).map(reason => `${id}: ${reason}`)),
    ...(evidenceIssues ?? []),
  ];
  writeFileSync(1, (json ? JSON.stringify(report, null, 2) : 'Contract is valid.\n' + summary.join('\n')) + '\n');
  return 0;
}
