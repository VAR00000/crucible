import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {devNull} from 'node:os';
import {join} from 'node:path';
import {GitDelivery, type Workspace} from './git.ts';
import {insidePath, samePath} from './path-identity.ts';
import {projectGitEnvironment} from './project-git-environment.ts';
import type {Project} from './project.ts';
import {remoteWriterLog} from './remote-writer-guard.ts';
import {remoteWriterGuardScript} from './remote-writer-guard-bundle.ts';
import {installedGit} from './windows-long-paths.ts';

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const runBranch = /^crucible\/run\/[A-Za-z0-9][A-Za-z0-9-]*-[1-9]\d*$/;
const guardFile = 'crucible-guard.mjs';
const logName = 'admitted-commands.jsonl';
const temporaryDirectories = ['.claude', '.crucible-run'];

export function remoteWriterRunBranch(ticket: string, attempt: number): string {
  const branch = `crucible/run/${ticket}-${attempt}`;
  if (!runBranch.test(branch) || !Number.isSafeInteger(attempt) || attempt < 1) {
    throw Error('Invalid remote writer ticket or attempt');
  }
  return branch;
}

export interface RemoteWriterRun {
  readonly branch: string;
  readonly guardCommit: string;
}

type IntakeResult =
  | {status: 'accepted'; candidate: string; commits: string[]; cleanupError?: string}
  | {status: 'rejected'; reason: string; paths: string[]; cleanupError?: string};

export type RemoteWriterIntake = IntakeResult & {remoteBranchCleanup: 'succeeded' | 'failed'};

function gitAt(cwd: string) {
  const executable = installedGit(cwd);
  const env = projectGitEnvironment(process.env, {GIT_GRAFT_FILE: devNull, GIT_TERMINAL_PROMPT: '0'});
  const flags = ['--no-replace-objects', '--no-lazy-fetch', '-c', 'core.commitGraph=false'];
  if (process.platform === 'win32') flags.push('-c', 'core.longpaths=true');
  return (args: string[], input?: Buffer | string) => new Promise<Buffer>((resolve, reject) => {
    const child = execFile(executable, [...flags, ...args], {
      cwd, env, encoding: 'buffer', timeout: 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin!.on('error', () => {}); // The Git exit supplies the error.
    child.stdin!.end(input);
  });
}
type RunGit = ReturnType<typeof gitAt>;
const text = (bytes: Buffer) => bytes.toString('utf8').trim();
const fields = (bytes: Buffer) => bytes.toString('latin1').split('\0').slice(0, -1);
const pathBytes = (path: string) => Buffer.from(path).toString('latin1');
const treeObject = (entry: string) => entry.slice(12, entry.indexOf('\t'));

async function treeEntries(git: RunGit, tree: string, {recursive = false, path}: {recursive?: boolean; path?: string} = {}) {
  const entries = fields(await git(['ls-tree', '-z', '--full-tree', ...(recursive ? ['-r'] : []), tree, ...(path ? ['--', path] : [])]));
  return new Map(entries.map(entry => [entry.slice(entry.indexOf('\t') + 1), entry]));
}

async function makeTree(git: RunGit, entries: Map<string, string>) {
  const rows = [...entries.values()].map(entry => entry + '\0').join('');
  return text(await git(['mktree', '-z'], Buffer.from(rows, 'latin1')));
}

export async function prepareRemoteWriterRun(
  workspace: Workspace, ticket: string, attempt: number, allowedPaths: string[] | null = null,
): Promise<RemoteWriterRun> {
  const branch = remoteWriterRunBranch(ticket, attempt);
  const scope = allowedPaths?.map(path => path.replace(/^\.\//, '').replace(/\/$/, '')) ?? null;
  if (!objectId.test(workspace.base) || scope?.some(path => !repositoryPath(path))) {
    throw Error('Invalid remote writer base or write scope');
  }

  const git = gitAt(workspace.path);
  const root = await treeEntries(git, workspace.base);
  const replaceFiles = async (directory: string, files: Record<string, string>, remove: string[] = []) => {
    const original = root.get(directory);
    const entries = original?.startsWith('040000 tree ') ?
      await treeEntries(git, treeObject(original)) : new Map<string, string>();
    for (const file of remove) entries.delete(file);
    for (const [file, contents] of Object.entries(files)) {
      const blob = text(await git(['hash-object', '-w', '--stdin'], contents));
      entries.set(file, `100644 blob ${blob}\t${file}`);
    }
    const tree = await makeTree(git, entries);
    root.set(directory, `040000 tree ${tree}\t${directory}`);
  };
  const settings = {hooks: {PreToolUse: [{matcher: '*', hooks: [{
    type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.claude/' + guardFile + '"',
  }]}]}};
  await replaceFiles('.claude', {
    'settings.json': JSON.stringify(settings, null, 2) + '\n',
    [guardFile]: remoteWriterGuardScript(branch, scope),
  }, ['settings.local.json']);
  await replaceFiles('.crucible-run', {[logName]: ''});
  const tree = await makeTree(git, root);
  const guardCommit = text(await git(['-c', 'user.name=Crucible', '-c', 'user.email=guard@example.invalid', '-c', 'commit.gpgSign=false',
    'commit-tree', tree, '-p', workspace.base, '-m', 'Set up the remote writer guard']));
  await git(['update-ref', 'refs/heads/' + branch, guardCommit, '0'.repeat(workspace.base.length)]);
  return {branch, guardCommit};
}

const defaultProtectedPaths = [
  '.github/', '.gitlab-ci.yml', '.gitlab/', '.builds/', '.circleci/', 'azure-pipelines.yml',
  '.buildkite/', 'Jenkinsfile', '.claude/', '.crucible-run/',
];

function repositoryPath(path: string) {
  return !/[\\:\0]/.test(path) && path.split('/').every(part =>
    part && !/[. ]$/.test(part) && !/^\.git$|^git~[1-9]$/i.test(part));
}

class IntakeRejection extends Error {
  readonly paths: string[];
  constructor(message: string, paths: string[]) {
    super(message + ': ' + JSON.stringify(paths));
    this.paths = paths;
  }
}

async function findBlockedPaths(git: RunGit, commit: string, parent: string, protectedPaths: string[], denylist: string[]) {
  const changes = new Map<string, [string, string]>();
  const blocked = new Set<string>();
  // Side branches are inspected at their own commits. The merge's first-parent
  // diff additionally checks every change introduced by the merge itself.
  const entries = fields(await git(['diff-tree', '--no-commit-id', '--no-renames',
    '--no-abbrev', '--raw', '-r', '-z', parent, commit, '--']));
  for (let index = 0; index < entries.length; index += 2) {
    const [beforeMode, mode, previous, blob] = entries[index]!.split(' ');
    const rawPath = entries[index + 1]!;
    const path = Buffer.from(rawPath, 'latin1').toString('utf8');
    if (path === remoteWriterLog) {
      if (beforeMode === ':100644' && mode === '100644') {
        const [before, after] = await Promise.all([git(['cat-file', 'blob', previous!]), git(['cat-file', 'blob', blob!])]);
        if (after.length > before.length && after.subarray(0, before.length).equals(before)) continue;
      }
      blocked.add(path);
      continue;
    }
    const lower = path.toLowerCase();
    if (mode === '120000' || pathBytes(path) !== rawPath || !repositoryPath(path) ||
      protectedPaths.some(protectedPath => lower === protectedPath || lower.startsWith(protectedPath + '/'))) blocked.add(path);
    else changes.set(path, [mode!, blob!]);
  }

  if (changes.size) {
    const scannerUrl = new URL(import.meta.url.endsWith('.ts') ?
      '../scripts/public-scan.mjs' : '../../scripts/public-scan.mjs', import.meta.url);
    const {createPublicScan} = await import(scannerUrl.href) as typeof import('../scripts/public-scan.mjs');
    let file: {bytes: Buffer} | undefined;
    const scanner = createPublicScan('', [], () => file, denylist, {allowlist: null, secretsOnly: true});
    for (const [path, [mode, blob]] of changes) {
      file = ['100644', '100755'].includes(mode) ? {bytes: await git(['cat-file', 'blob', blob])} : undefined;
      if (scanner.scanFiles([path]).length) blocked.add(path);
    }
  }
  return {blocked, logOnly: entries.length > 0 && !changes.size && !blocked.size};
}

async function rewriteCommit(git: RunGit, commit: string, tree: string, parents: string[]) {
  const raw = await git(['cat-file', 'commit', commit]);
  const end = raw.indexOf('\n\n');
  if (end < 0) throw Error('Invalid remote writer commit');
  // Keep author, committer and message bytes. Signatures and signed merge tags bind the original history.
  const headers = raw.subarray(0, end).toString('latin1').split(/\n(?! )/).filter(line =>
    !/^(?:tree|parent|gpgsig(?:-sha256)?|mergetag) /.test(line));
  const rewritten = [`tree ${tree}`, ...parents.map(parent => `parent ${parent}`), ...headers].join('\n');
  return text(await git(['hash-object', '-t', 'commit', '-w', '--stdin'],
    Buffer.concat([Buffer.from(rewritten, 'latin1'), raw.subarray(end)])));
}

export async function intakeRemoteWriter({workspace, run, remote, invocationDirectory, denylist = [], project}: {
  workspace: Workspace; run: RemoteWriterRun; remote: string; invocationDirectory: string; denylist?: string[];
  project?: Pick<Project, 'remoteWriterProtectedPaths'>;
}): Promise<RemoteWriterIntake> {
  if (!runBranch.test(run.branch) || !objectId.test(run.guardCommit) || !objectId.test(workspace.base) ||
    !remote.trim() || samePath(workspace.path, invocationDirectory) || insidePath(workspace.path, invocationDirectory)) {
    throw Error('Invalid remote writer intake binding');
  }

  const git = gitAt(workspace.path);
  const ref = 'refs/heads/' + run.branch;
  const scratch = 'refs/crucible/intake/' + randomUUID();
  const protectedPaths = [...defaultProtectedPaths, ...(project?.remoteWriterProtectedPaths ?? [])]
    .map(path => path.replace(/\/$/, '').toLowerCase());
  let tip: string | undefined;
  let result: IntakeResult;
  try {
    await git(['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-auto-maintenance',
      '--refmap=', '--', remote, `${ref}:${scratch}`]);
    tip = text(await git(['rev-parse', '--verify', scratch]));
    const history = text(await git(['rev-list', '--topo-order', '--reverse', '--parents', tip, '^' + workspace.base]))
      .split('\n').map(line => line.split(' '));
    if (history[0]?.join(' ') !== run.guardCommit + ' ' + workspace.base) {
      throw Error('Remote writer history does not start with the expected guard commit');
    }
    const descended = new Set([run.guardCommit]);
    for (const [commit, firstParent] of history.slice(1)) {
      // Validate each first parent before trusting the log or rewriting any commit.
      if (!firstParent || !descended.has(firstParent)) {
        throw Error('Remote writer history has commits outside the expected guard commit');
      }
      descended.add(commit!);
    }

    const baseRoot = await treeEntries(git, workspace.base);
    const rewritten = new Map([[run.guardCommit, workspace.base]]);
    const blocked = new Set<string>();
    const commits: string[] = [];
    for (const [commit, ...parents] of history.slice(1)) {
      const changes = await findBlockedPaths(git, commit!, parents[0]!, protectedPaths, denylist);
      for (const path of changes.blocked) blocked.add(path);
      if (blocked.size) continue;
      const rewrittenParents = [...new Set(parents.map(parent => rewritten.get(parent) ?? parent))];
      if (changes.logOnly && parents.length === 1) {
        rewritten.set(commit!, rewrittenParents[0]!);
        continue;
      }
      const root = await treeEntries(git, commit!);
      for (const directory of temporaryDirectories) {
        const original = baseRoot.get(directory);
        if (original) root.set(directory, original);
        else root.delete(directory);
      }
      const next = await rewriteCommit(git, commit!, await makeTree(git, root), rewrittenParents);
      rewritten.set(commit!, next);
      commits.push(next);
    }
    if (blocked.size) throw new IntakeRejection('Remote writer changed prohibited paths', [...blocked].sort());
    const candidate = rewritten.get(tip)!;

    const log = (await treeEntries(git, tip, {recursive: true, path: remoteWriterLog})).get(remoteWriterLog);
    if (log?.startsWith('100644 blob ')) {
      const bytes = await git(['cat-file', 'blob', treeObject(log)]);
      await mkdir(invocationDirectory, {recursive: true});
      await writeFile(join(invocationDirectory, logName), bytes);
    }

    const branch = text(await git(['symbolic-ref', '--quiet', 'HEAD']));
    if (branch !== 'refs/heads/' + workspace.branch) throw Error('Remote writer ticket branch is no longer checked out');
    await new GitDelivery().publish({repo: workspace.path, target: workspace.branch}, candidate, workspace.base);
    result = {status: 'accepted', candidate, commits};
  } catch (error) {
    result = {status: 'rejected', reason: (error as Error).message, paths: error instanceof IntakeRejection ? error.paths : []};
  }

  let remoteBranchCleanup: RemoteWriterIntake['remoteBranchCleanup'];
  try {
    let expected = tip;
    if (!expected) {
      const advertised = text(await git(['ls-remote', '--refs', '--', remote, ref]));
      const [id, name] = advertised.split('\t');
      if (advertised && (!id || !objectId.test(id) || name !== ref)) throw Error('Invalid remote run branch advertisement');
      expected = id ?? '';
    }
    await git(['-c', 'push.recurseSubmodules=no', 'push', '--no-verify', '--no-follow-tags',
      '--force-with-lease=' + ref + ':' + expected, '--', remote, ':' + ref]);
    remoteBranchCleanup = 'succeeded';
  } catch (error) {
    remoteBranchCleanup = 'failed';
    result.cleanupError = 'Could not delete remote run branch ' + run.branch + '. ' + (error as Error).message;
  }
  try {
    await git(['update-ref', '-d', scratch]);
  } catch (error) {
    result.cleanupError = [result.cleanupError, 'Could not remove intake ref ' + scratch + '. ' + (error as Error).message]
      .filter(Boolean).join('\n');
  }
  return {...result, remoteBranchCleanup};
}
