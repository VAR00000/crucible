import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {devNull} from 'node:os';
import {isAbsolute,join,relative,resolve} from 'node:path';
import {GitDelivery, type Workspace} from './git.ts';
import {insidePath, samePath} from './path-identity.ts';
import {projectGitEnvironment} from './project-git-environment.ts';
import type {Project} from './project.ts';
import {defaultRemoteWriterProtectedPaths} from './remote-writer-guard.ts';
import {remoteWriterGuardScript} from './remote-writer-guard-bundle.ts';
import {installedGit} from './windows-long-paths.ts';

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const runBranch = /^crucible\/run\/[A-Za-z0-9][A-Za-z0-9-]*-[1-9]\d*$/;
const guardFile = 'crucible-guard.mjs';
const logName = 'admitted-commands.jsonl';
const legacyRemoteWriterLog = '.crucible-run/' + logName;
const temporaryDirectories = ['.claude', '.crucible-run'];
export const remoteWriterFallbackFile='remote-writer-fallback.json';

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

const shellWord=(word:string)=>/^[a-zA-Z0-9_./:=,+@%~-]+$/.test(word)&&!word.startsWith('~')?
  word:"'"+word.replaceAll("'","'\"'\"'")+"'";

/** Render the captured project contract for a Bash checkout. Host-only commands stay with the Runner. */
export function remoteWriterChecks(checks:readonly Pick<Project['checks'][number],'executable'|'args'>[], repo:string, cwd:string):string[] {
  const portable=(word:string)=>{
    if(isAbsolute(word)){
      if(samePath(word,process.execPath))return 'node';
      for(const root of [cwd,repo]){
        if(samePath(root,word))return '.';
        if(insidePath(root,word))return './'+relative(resolve(root),resolve(word)).replaceAll('\\','/');
      }
      return;
    }
    if(/^(?:[a-z]:|\\)|[\r\n\0]/i.test(word))return;
    return word;
  };
  return checks.flatMap(({executable,args})=>{
    const words=[executable,...args].map(portable);
    if(!words[0]||words.some(word=>word===undefined))return [];
    return [(words as string[]).map(shellWord).join(' ')];
  });
}

function gitAt(cwd: string, commitDate?:string) {
  const executable = installedGit(cwd);
  const env = projectGitEnvironment(process.env, {GIT_GRAFT_FILE: devNull, GIT_TERMINAL_PROMPT: '0'});
  if(commitDate)env.GIT_AUTHOR_DATE=env.GIT_COMMITTER_DATE=commitDate;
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
  workspace: Workspace, ticket: string, attempt: number, allowedPaths: string[] | null = null, commitDate?:string,
  checks:string[]=[], protectedPaths:string[]=[],
): Promise<RemoteWriterRun> {
  const branch = remoteWriterRunBranch(ticket, attempt);
  const scope = allowedPaths?.map(path => path.replace(/^\.\//, '').replace(/\/$/, '')) ?? null;
  if (!objectId.test(workspace.base) || scope?.some(path => !repositoryPath(path))) {
    throw Error('Invalid remote writer base or write scope');
  }

  const git = gitAt(workspace.path,commitDate);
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
    type: 'command', command: `node "$CLAUDE_PROJECT_DIR/.claude/${guardFile}" || { echo "Crucible remote writer guard blocked the tool." >&2; exit 2; }`,
  }]}]}};
  await replaceFiles('.claude', {
    'settings.json': JSON.stringify(settings, null, 2) + '\n',
    [guardFile]: remoteWriterGuardScript(branch, scope, checks, normalizeProtectedPaths(protectedPaths)),
  }, ['settings.local.json']);
  const tree = await makeTree(git, root);
  const guardCommit = text(await git(['-c', 'user.name=Crucible', '-c', 'user.email=guard@example.invalid', '-c', 'commit.gpgSign=false',
    'commit-tree', tree, '-p', workspace.base, '-m', 'Set up the remote writer guard']));
  const ref='refs/heads/' + branch;
  try{await git(['update-ref', ref, guardCommit, '0'.repeat(workspace.base.length)]);}
  catch(error){
    if(!commitDate||text(await git(['rev-parse','--verify',ref]).catch(()=>Buffer.alloc(0)))!==guardCommit)throw error;
  }
  return {branch, guardCommit};
}

export async function pushRemoteWriterRun(workspace:Workspace,run:RemoteWriterRun,remote:string){
  const ref='refs/heads/'+run.branch;
  await pushRunRef(gitAt(workspace.path),remote,run.guardCommit+':'+ref,'--force-with-lease='+ref+':');
}

async function pushRunRef(git:RunGit,remote:string,refspec:string,lease:string){
  // An explicit push URL ignores pushInsteadOf. Refuse a second insteadOf rewrite of the checked destination.
  const name='crucible-run-'+randomUUID();
  const config=['-c',`remote.${name}.url=${remote}`,'-c',`remote.${name}.pushurl=${remote}`];
  if(text(await git([...config,'ls-remote','--get-url',name]))!==remote)
    throw Error('Git rewrote the remote writer push URL');
  await git([...config,'-c','push.recurseSubmodules=no','push','--no-verify','--no-follow-tags',lease,'--',name,refspec]);
}

async function removeRemoteRun(git:RunGit,ref:string,remote:string,expected?:string){
  if(!expected){
    const advertised=text(await git(['ls-remote','--refs','--',remote,ref]));
    if(!advertised)return;
    const [id,name]=advertised.split('\t');
    if(!id||!objectId.test(id)||name!==ref)throw Error('Invalid remote run branch advertisement');
    expected=id;
  }
  await pushRunRef(git,remote,':'+ref,'--force-with-lease='+ref+':'+expected);
}

export async function discardRemoteWriterRun(workspace:Workspace,run:RemoteWriterRun,remote?:string,expected?:string){
  const git=gitAt(workspace.path),ref='refs/heads/'+run.branch;
  try{if(remote)await removeRemoteRun(git,ref,remote,expected);}
  finally{await git(['update-ref','-d',ref,run.guardCommit]);}
}

const normalizeProtectedPaths=(paths:string[])=>[...defaultRemoteWriterProtectedPaths,...paths]
  .map(path=>path.replace(/\/$/,'').toLowerCase());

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
    if (path === legacyRemoteWriterLog) {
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

export async function intakeRemoteWriter({workspace, run, remote, invocationDirectory, denylist = [], project,
  expectedCommit, requireResult, beforeApply, retainResult}: {
  workspace: Workspace; run: RemoteWriterRun; remote: string; invocationDirectory: string; denylist?: string[];
  project?: Pick<Project, 'remoteWriterProtectedPaths'>;
  expectedCommit?:string;requireResult?:boolean;beforeApply?:()=>void;retainResult?:(result:IntakeResult,tip?:string)=>void;
}): Promise<RemoteWriterIntake> {
  if (!runBranch.test(run.branch) || !objectId.test(run.guardCommit) || !objectId.test(workspace.base) ||
    !remote.trim() || samePath(workspace.path, invocationDirectory) || insidePath(workspace.path, invocationDirectory)) {
    throw Error('Invalid remote writer intake binding');
  }

  const git = gitAt(workspace.path);
  const ref = 'refs/heads/' + run.branch;
  const scratch = 'refs/crucible/intake/' + randomUUID();
  const protectedPaths = normalizeProtectedPaths(project?.remoteWriterProtectedPaths??[]);
  let tip: string | undefined;
  let result: IntakeResult;
  try {
    await git(['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-auto-maintenance',
      '--refmap=', '--', remote, `${ref}:${scratch}`]);
    tip = text(await git(['rev-parse', '--verify', scratch]));
    if(requireResult&&tip===run.guardCommit)throw Error('The finished remote writer left only the guard commit');
    if(expectedCommit&&!tip.startsWith(expectedCommit.toLowerCase()))throw Error('The run branch differs from the reported remote writer commit');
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

    const log = (await treeEntries(git, tip, {recursive: true, path: legacyRemoteWriterLog})).get(legacyRemoteWriterLog);
    if (log?.startsWith('100644 blob ')) {
      const bytes = await git(['cat-file', 'blob', treeObject(log)]);
      await mkdir(invocationDirectory, {recursive: true});
      await writeFile(join(invocationDirectory, logName), bytes);
    }

    const branch = text(await git(['symbolic-ref', '--quiet', 'HEAD']));
    if (branch !== 'refs/heads/' + workspace.branch) throw Error('Remote writer ticket branch is no longer checked out');
    beforeApply?.();
    await new GitDelivery().publish({repo: workspace.path, target: workspace.branch}, candidate, workspace.base);
    result = {status: 'accepted', candidate, commits};
  } catch (error) {
    try { beforeApply?.(); }
    catch (interrupted) {
      await git(['update-ref','-d',scratch]).catch(()=>{});
      throw interrupted;
    }
    result = {status: 'rejected', reason: (error as Error).message, paths: error instanceof IntakeRejection ? error.paths : []};
  }

  let remoteBranchCleanup: RemoteWriterIntake['remoteBranchCleanup'];
  try {
    retainResult?.(result,tip);
  } catch(error) {
    await git(['update-ref','-d',scratch]).catch(()=>{});
    throw error;
  }
  try {
    await removeRemoteRun(git,ref,remote,tip);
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

export interface RemoteWriterInput {
  project:string;
  goal:string;
  /** Canonical tracker ticket identity. */
  ticket:string;
  attempt:number;
  superagent:string;
  runBranch:string;
  repositoryUrl:string;
  brief:string;
  invocation?:string;
}

export type RemoteWriterReport=
  | {state:'started';sessionId:string;sessionUrl?:string}
  | {state:'finished';commit?:string}
  | {state:'failed';reason:string}
  | {state:'cancelled';reason?:string};

export interface RemoteWriterRequest extends RemoteWriterInput {
  id:string;
  state:'requested'|RemoteWriterReport['state'];
  createdAt:string;
  startedAt?:string;
  finishedAt?:string;
  failedAt?:string;
  cancelledAt?:string;
  sessionId?:string;
  sessionUrl?:string;
  commit?:string;
  reason?:string;
}

export function applyRemoteWriterReport(request:RemoteWriterRequest,report:RemoteWriterReport,at:string,
  allowFinishedCancellation=false):RemoteWriterRequest {
  if(request.state===report.state){
    switch(report.state){
      case 'started': if(request.sessionId===report.sessionId&&request.sessionUrl===report.sessionUrl)return request;break;
      case 'finished': if(request.commit===report.commit)return request;break;
      case 'failed': if(request.reason===report.reason)return request;break;
      case 'cancelled': return request;
    }
  }
  const allowed=(request.state==='requested'
    ? report.state!=='finished'
    : request.state==='started'&&report.state!=='started')||
    (allowFinishedCancellation&&request.state==='finished'&&report.state==='cancelled');
  if(!allowed)throw Error(`Cannot report ${report.state} for a ${request.state} remote writer request.`);

  switch(report.state){
    case 'started': {
      if(!report.sessionId.trim()||/[\x00-\x1f\x7f]/.test(report.sessionId))throw Error('Provide a session ID on one line.');
      if(report.sessionUrl!==undefined){
        const url=URL.parse(report.sessionUrl);
        if(!url||!['https:','http:'].includes(url.protocol))throw Error('Provide an HTTP or HTTPS session URL.');
      }
      return {...request,...report,startedAt:at};
    }
    case 'finished': {
      if(report.commit!==undefined&&!/^[0-9a-f]{7,64}$/i.test(report.commit))throw Error('Provide a commit SHA.');
      return {...request,...report,finishedAt:at};
    }
    case 'failed': {
      if(!report.reason.trim())throw Error('Provide a reason for the failed remote writer request.');
      return {...request,...report,failedAt:at};
    }
    case 'cancelled': return {...request,...report,cancelledAt:at};
  }
}
