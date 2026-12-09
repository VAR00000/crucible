import {execFileSync} from 'node:child_process';
import {appendFileSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {isAbsolute, relative, resolve} from 'node:path';
import {canonicalPath} from './path-identity.ts';
import {checkNativeFileRead, isNativeFileRead, ReadScope, writeTargetInside} from './mvp-read-scope.ts';
import {checkShellRead, shellReadInput} from './mvp-read-shell.ts';
import {projectGitEnvironment} from './project-git-environment.ts';
import {installedGit} from './windows-long-paths.ts';

export const defaultRemoteWriterProtectedPaths = [
  '.github/', '.gitlab-ci.yml', '.gitlab/', '.builds/', '.circleci/', 'azure-pipelines.yml',
  '.buildkite/', 'Jenkinsfile', '.claude/', '.crucible-run/',
];
const reserved = (file: string) => file.split(/[\\/]/).some(part => /^\.(?:claude|crucible-run)$/i.test(part));

export function runRemoteWriterGuard(root: string, branch: string, allowedPaths: string[] | null, checks: string[], protectedPaths: string[]) {
  const {hook_event_name, tool_name, tool_input, cwd} = JSON.parse(readFileSync(0, 'utf8'));
  const scope = new ReadScope(root);
  if (hook_event_name !== 'PreToolUse' || typeof tool_name !== 'string' || !tool_input ||
    typeof tool_input !== 'object' || Array.isArray(tool_input) || typeof cwd !== 'string' || !isAbsolute(cwd) ||
    scope.target(root, cwd, 'workdir') !== scope.workspace) {
    throw Error('Expected a Claude tool call in the assigned run worktree');
  }

  const name = tool_name.toLowerCase();
  if (isNativeFileRead(name)) {
    checkNativeFileRead(scope, name, tool_input, cwd, true);
    return;
  }
  if (['Write', 'Edit', 'NotebookEdit'].includes(tool_name)) {
    const file = tool_name === 'NotebookEdit' ? tool_input.notebook_path : tool_input.file_path;
    if (typeof file !== 'string' || !writeTargetInside(root, cwd, file)) {
      throw Error('Write target is outside the assigned workspace or names protected Git metadata');
    }
    const target = canonicalPath(resolve(cwd, file));
    const repositoryFile=relative(canonicalPath(root),target).replaceAll('\\','/').toLowerCase();
    if (reserved(file) || reserved(repositoryFile) || protectedPaths.some(path=>repositoryFile===path||repositoryFile.startsWith(path+'/')) ||
      (lstatSync(target, {throwIfNoEntry: false})?.nlink ?? 1) > 1) {
      throw Error('Write target names protected run files or a linked file');
    }
    const {decide} = createRequire(import.meta.url)('./policy/decision.cjs');
    const decision = decide({
      contract: {mode: 'change', level: 'guard', allowedPaths, hashPolicy: 'allow', dependencyPolicy: 'allow'},
      action: {mutability: 'write', affectedPaths: [file, target], cwd},
    });
    if (decision.outcome !== 'allow') throw Error(decision.explanation);
    return;
  }
  if (['TodoWrite', 'TaskUpdate', 'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop'].includes(tool_name)) return;
  if (tool_name !== 'Bash') throw Error('Tool has no proven scope under the remote writer guard');

  const shell = shellReadInput(scope, tool_input, false, cwd);
  const configuredCheck=checks.includes(shell.command)&&!/^(?:\S*\/)?git(?:\.exe)?(?:\s|$)/i.test(shell.command);
  const searchRewrites: {start:number;end:number;command:string}[] = [];
  const write = !configuredCheck && checkShellRead(scope, shell.cwd, shell.command, false, true,
    {branch, writeOperations: ['add', 'commit'], allowRunBranchPush: true}, undefined, 'remote', searchRewrites) === 'write';
  if (write && allowedPaths !== null && !allowedPaths.includes('**')) {
    throw Error('Shell write has no proven targets inside the declared file boundary');
  }
  const marker = lstatSync(resolve(root, '.git'), {throwIfNoEntry: false});
  if (!marker?.isFile() && !marker?.isDirectory()) throw Error('Run command log requires an assigned Git worktree');
  const directory = execFileSync(installedGit(root), ['rev-parse', '--absolute-git-dir'], {
    cwd: root, env: projectGitEnvironment(), encoding: 'utf8', windowsHide: true, timeout: 2500, maxBuffer: 64 * 1024,
  }).replace(/\r?\n$/, '');
  if (!isAbsolute(directory)) throw Error('Run command log requires an absolute Git directory');
  const log = resolve(directory, 'crucible-admitted-commands.jsonl');
  const entry = lstatSync(log, {throwIfNoEntry: false});
  if (!lstatSync(directory,{throwIfNoEntry:false})?.isDirectory() || entry&&(!entry.isFile()||entry.nlink!==1)) {
    throw Error('Run command log is unavailable or linked');
  }
  const file=openSync(log,constants.O_APPEND|constants.O_CREAT|constants.O_WRONLY|(constants.O_NOFOLLOW??0),0o600);
  try{
    const stat=fstatSync(file);
    if(!stat.isFile()||stat.nlink!==1)throw Error('Run command log is unavailable or linked');
    appendFileSync(file, JSON.stringify({mode: 'change', tool: tool_name, cwd: '.', command: shell.command}) + '\n');
  }finally{closeSync(file);}
  if (searchRewrites.length) {
    let command = shell.command;
    for (const edit of searchRewrites.reverse()) command = command.slice(0, edit.start) + edit.command + command.slice(edit.end);
    console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', updatedInput: {...tool_input, [shell.commandKey]: command}}}));
  }
}
