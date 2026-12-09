import {readFileSync, statSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {repositoryProjectFile} from './backend-config.ts';
import {projectFile} from './dashboard-actions.ts';
import {samePath} from './path-identity.ts';
import {localProjectGit} from './project-setup-findings.ts';
import type {Project} from './project.ts';

export function sameProject(a: Pick<Project, 'id' | 'repo' | 'target'>, b: Pick<Project, 'id' | 'repo' | 'target'>): boolean {
  return a.id === b.id && a.target === b.target && samePath(a.repo, b.repo);
}

export function selectProject(state: string, projects: Project[], argument?: string, registeredOnly = false) {
  const selected = projects.find(project => project.id === argument);
  if (selected) return {repo: selected.repo, file: projectFile(state, selected), registered: selected, found: true};
  if (registeredOnly) throw Error('Select a registered project by ID.');

  const path = resolve(argument ?? '.');
  const stat = statSync(path, {throwIfNoEntry: false});
  const explicitFile = stat?.isFile() || (argument && /\.json$/i.test(argument)) ? path : undefined;
  const start = explicitFile ? dirname(explicitFile) : path;
  const root = localProjectGit(start, 'rev-parse', '--show-toplevel');
  const repo = root ?? start;
  const file = explicitFile ?? repositoryProjectFile(repo);
  const found = !!root || !!stat?.isFile();
  if (file) {
    try {
      const config = JSON.parse(readFileSync(file, 'utf8'));
      if (typeof config?.id === 'string' && typeof config.target === 'string' && typeof config.repo === 'string') {
        const identity = {id: config.id, target: config.target, repo: resolve(dirname(file), config.repo)};
        return {repo: identity.repo, file, registered: projects.find(project => sameProject(project, identity)), found};
      }
    } catch {/* The report reading the file diagnoses malformed configuration. */}
    return {repo, file, found};
  }

  let matching = projects.filter(project => samePath(project.repo, repo));
  if (matching.length > 1) {
    const branch = localProjectGit(repo, 'symbolic-ref', '--quiet', '--short', 'HEAD');
    matching = matching.filter(project => project.target === branch);
    if (matching.length !== 1) throw Error('More than one registered project uses this repository. Provide a project ID.');
  }
  const [registered] = matching;
  return {repo, file: registered && projectFile(state, registered), registered, found};
}
