import {execFileSync} from 'node:child_process';
import {appendFileSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {isAbsolute, relative, resolve} from 'node:path';
import {canonicalPath} from '../platform/path-identity.ts';
import {checkNativeFileRead, isNativeFileRead, ReadScope, writeTargetInside} from '../guard/mvp-read-scope.ts';
import {checkShellRead, shellReadInput} from '../guard/mvp-read-shell.ts';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {installedGit} from '../platform/windows-long-paths.ts';

export const defaultRemoteWriterProtectedPaths = [
  '.github/', '.gitlab-ci.yml', '.gitlab/', '.builds/', '.circleci/', 'azure-pipelines.yml', 'azure-pipelines.yaml', '.azuredevops/',
  '.buildkite/', 'Jenkinsfile', '.claude/', '.crucible-run/',
];
const reserved = (file: string) => file.split(/[\\/]/).some(part => /^\.(?:claude|crucible-run)$/i.test(part));

type ToolCall = {hook_event_name?: unknown; tool_name?: unknown; tool_input?: any; cwd?: unknown; copilot?: {args: Record<string, unknown>}};

/** Copilot coding agent tools, named in Claude's terms so one guard decides for both. */
const copilotTools: Record<string, string> = {
  bash: 'Bash', create: 'Write', edit: 'Edit', str_replace_editor: 'Edit', view: 'Read', glob: 'Glob', grep: 'Grep',
};
/** Copilot tools that only report, plan, or follow and stop its own command. report_progress commits and pushes to the agent's own pull request branch. */
const copilotReports = new Set(['report_progress', 'report_intent', 'think', 'update_todo', 'read_bash', 'stop_bash']);

/** Read Copilot's camelCase hook payload (toolName, toolArgs) as a Claude PreToolUse call. */
export function remoteWriterToolCall(input: any): ToolCall {
  if (!input || typeof input !== 'object' || input.hook_event_name !== undefined || typeof input.toolName !== 'string') return input;
  let args = input.toolArgs;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { args = undefined; }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
  const name = input.toolName as string;
  if (copilotReports.has(name)) return {hook_event_name: 'PreToolUse', tool_name: 'TodoWrite', tool_input: {}, cwd: input.cwd, copilot: {args}};
  // str_replace_editor views as well as edits; its command says which.
  const tool = name === 'str_replace_editor' && args.command === 'view' ? 'Read' : copilotTools[name] ?? name;
  const file = typeof args.path === 'string' ? {file_path: args.path} : {};
  return {hook_event_name: 'PreToolUse', tool_name: tool, cwd: input.cwd, copilot: {args},
    tool_input: tool === 'Bash' ? {command: args.command} : tool === 'Glob' || tool === 'Grep' ? args : tool === 'Read' ? file : {...args, ...file}};
}

export function runRemoteWriterGuard(root: string, branch: string, allowedPaths: string[] | null, checks: string[], protectedPaths: string[]) {
  const {hook_event_name, tool_name, tool_input, cwd, copilot} = remoteWriterToolCall(JSON.parse(readFileSync(0, 'utf8')));
  const scope = new ReadScope(root);
  if (hook_event_name !== 'PreToolUse' || typeof tool_name !== 'string' || !tool_input ||
    typeof tool_input !== 'object' || Array.isArray(tool_input) || typeof cwd !== 'string' || !isAbsolute(cwd) ||
    scope.target(root, cwd, 'workdir') !== scope.workspace) {
    throw Error('Expected a Claude or Copilot tool call in the assigned run worktree');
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
    const {decide} = createRequire(import.meta.url)('../policy/decision.cjs');
    const decision = decide({
      contract: {mode: 'change', level: 'guard', allowedPaths, hashPolicy: 'allow', dependencyPolicy: 'allow'},
      action: {mutability: 'write', affectedPaths: [file, target], cwd},
    });
    if (decision.outcome !== 'allow') throw Error(decision.explanation);
    return;
  }
  if (['TodoWrite', 'TaskUpdate', 'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop', 'ToolSearch'].includes(tool_name)) return;
  if (tool_name !== 'Bash') throw Error('Tool has no proven scope under the remote writer guard');

  const shell = shellReadInput(scope, tool_input, false, cwd);
  const configuredCheck=checks.includes(shell.command)&&!/^(?:\S*\/)?git(?:\.exe)?(?:\s|$)/i.test(shell.command);
  const searchRewrites: {start:number;end:number;command:string}[] = [];
  let write = false;
  try {
    write = !configuredCheck && checkShellRead(scope, shell.cwd, shell.command, false, true,
      {branch, writeOperations: ['add', 'commit'], allowRunBranchPush: true}, undefined, 'remote', searchRewrites) === 'write';
  } catch (error) {
    // "node has no proven file targets" read like a ban on the required check, so hosted Developers gave up without a commit (big run 154, fault 512).
    const wrapped = checks.find(check => shell.command.includes(check));
    if (!wrapped) throw error;
    throw Error(`${(error as Error).message}. The required check itself is allowed. Run it as a command of its own, without a pipe or a redirection: ${wrapped}`);
  }
  // Copilot's argument rewrite is not proven to apply, and the unscoped search would read Git metadata: ask for the scoped form instead.
  if (copilot && searchRewrites.length) {
    let command = shell.command;
    for (const edit of [...searchRewrites].reverse()) command = command.slice(0, edit.start) + edit.command + command.slice(edit.end);
    throw Error('Run the scoped search instead: ' + command);
  }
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
