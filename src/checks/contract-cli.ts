import {existsSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {contractPurpose, latestContractCoverage, noContract, optionalProjectContract} from './contract-coverage.ts';
import {loadProjectContract} from '../project/project-contract.ts';
import {sameProject, selectProject} from '../project/project-selection.ts';
import {loadProject} from '../project/project.ts';
import {assertNotFactoryRepository} from '../platform/self-target.ts';
import {repositoryState} from '../project/startup.ts';
import {FactoryStore} from '../store.ts';

export function projectContractStatus(state: string, argument?: string | ReturnType<typeof selectProject>, required = false) {
  const stateFile = join(state, 'factory.sqlite');
  const store = existsSync(stateFile) ? new FactoryStore(stateFile, {readOnly: true}) : undefined;
  try {
    const selection = typeof argument === 'object' ? argument : selectProject(state, store?.projects() ?? [], argument);
    const {repo, file, registered, found} = selection;
    if (!found) {
      if (typeof argument === 'string' && !existsSync(resolve(argument)))
        throw Error('Unknown project. Provide a registered ID, repository directory or project config.');
      throw Error('Provide a project or run this command inside its Git repository.');
    }
    const configured = file ? loadProject(file, undefined, state, {allowEmptyChecks: true}) : undefined;
    if (configured && registered && !sameProject(registered, configured))
      throw Error('The project config no longer matches the registered project.');
    if (!file) assertNotFactoryRepository(repo, undefined, false, state);
    const project = configured ?? registered ?? {repo, checks: []};
    const contract = required ? loadProjectContract(project.repo) : optionalProjectContract(project.repo);
    if (!contract) return {summary: noContract, detail: contractPurpose};
    return latestContractCoverage(contract, project, state, store, registered?.id);
  } finally {
    store?.close();
  }
}

export async function contractCheck(state: string, argument: string | undefined, json: boolean, discoverState: boolean): Promise<number> {
  try {
    if (discoverState) {
      const location = resolve(argument ?? '.');
      const stat = statSync(location, {throwIfNoEntry: false});
      if (stat?.isDirectory() || stat?.isFile())
        state = await repositoryState(stat.isDirectory() ? location : dirname(location), state);
    }
    const report = projectContractStatus(state, argument, true);
    if ('detail' in report) throw Error(report.detail);
    const {pending, pendingReasons, evidenceIssues} = report.coverage;
    const summary = [report.summary, ...pending.flatMap(id => (pendingReasons?.[id] ?? []).map(reason => `${id}: ${reason}`)),
      ...(evidenceIssues ?? [])];
    const jsonReport = {valid: true, goal: report.goal, coverage: report.coverage};
    writeFileSync(1, (json ? JSON.stringify(jsonReport, null, 2) : 'Contract is valid.\n' + summary.join('\n')) + '\n');
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (json) writeFileSync(1, JSON.stringify({valid: false, error: message}) + '\n');
    else writeFileSync(2, message + '\n');
    return 1;
  }
}
