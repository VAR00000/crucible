import {readFileSync, statSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {repositoryProjectFile} from '../agents/backend-config.ts';
import {projectFile} from './project-file.ts';
import {samePath} from '../platform/path-identity.ts';
import {localProjectGit} from './project-setup-findings.ts';
import type {Project} from './project.ts';

export function sameProject(a: Pick<Project, 'id' | 'repo' | 'target'>, b: Pick<Project, 'id' | 'repo' | 'target'>): boolean {
  return a.id === b.id && a.target === b.target && samePath(a.repo, b.repo);
}

export interface ProjectSelection {
  repo: string;
  file?: string;
  registered?: Project;
  /** Whether the argument named a registered project, a repository or a project file. */
  found: boolean;
  /** A bare name that is neither an ID nor a directory. */
  unresolved?: string;
  /** The registered project that has the file's ID in another folder: a same-named project, a second copy, another worktree, or this folder before a rename (#1045). */
  taken?: Project;
}

export function selectProject(state: string, projects: Project[], argument?: string, registeredOnly = false): ProjectSelection {
  const selected = projects.find(project => project.id === argument);
  if (selected) return {repo: selected.repo, file: projectFile(state, selected), registered: selected, found: true};
  if (registeredOnly) throw Error('Select a registered project by ID.');

  let path = resolve(argument ?? '.');
  let stat = statSync(path, {throwIfNoEntry: false});
  // An ID that is not registered yet resolves to the current repository when its project file has that ID (#864).
  // Any other bare name keeps reading as a directory (init can create it), and the caller says it matched no project.
  let unresolved: string | undefined;
  if (argument && !stat && !/[\\/]|\.json$/i.test(argument)) {
    const here = localProjectGit(process.cwd(), 'rev-parse', '--show-toplevel') ?? process.cwd();
    const file = repositoryProjectFile(here);
    let id: unknown;
    try { id = file && JSON.parse(readFileSync(file, 'utf8'))?.id; } catch {/* An unreadable file names no project. */}
    if (id === argument) {
      path = here;
      stat = statSync(path, {throwIfNoEntry: false});
    } else unresolved = argument;
  }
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
        const registered = projects.find(project => sameProject(project, identity));
        const taken = registered ? undefined : projects.find(project => project.id === identity.id && !samePath(project.repo, identity.repo));
        return {repo: identity.repo, file, registered, found, ...(taken ? {taken} : {})};
      }
    } catch {/* The report reading the file diagnoses malformed configuration. */}
    return {repo, file, found, unresolved};
  }

  let matching = projects.filter(project => samePath(project.repo, repo));
  if (matching.length > 1) {
    const branch = localProjectGit(repo, 'symbolic-ref', '--quiet', '--short', 'HEAD');
    matching = matching.filter(project => project.target === branch);
    if (matching.length !== 1) throw Error('More than one registered project uses this repository. Provide a project ID.');
  }
  const [registered] = matching;
  return {repo, file: registered && projectFile(state, registered), registered, found, unresolved};
}
