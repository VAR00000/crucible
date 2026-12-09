import {appendFileSync, lstatSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {isAbsolute, relative, resolve} from 'node:path';
import {canonicalPath} from './path-identity.ts';
import {checkNativeFileRead, isNativeFileRead, ReadScope, writeTargetInside} from './mvp-read-scope.ts';
import {checkShellRead, shellReadInput} from './mvp-read-shell.ts';

export const remoteWriterLog = '.crucible-run/admitted-commands.jsonl';
const reserved = (file: string) => file.split(/[\\/]/).some(part => /^\.(?:claude|crucible-run)$/i.test(part));

export function runRemoteWriterGuard(root: string, branch: string, allowedPaths: string[] | null) {
  const {hook_event_name, tool_name, tool_input, cwd} = JSON.parse(readFileSync(0, 'utf8'));
  const scope = new ReadScope(root);
  if (hook_event_name !== 'PreToolUse' || typeof tool_name !== 'string' || !tool_input ||
    typeof tool_input !== 'object' || Array.isArray(tool_input) || typeof cwd !== 'string' || !isAbsolute(cwd) ||
    scope.target(root, cwd, 'workdir') !== scope.workspace) {
    throw Error('Expected a Claude tool call in the assigned run worktree');
  }

  const name = tool_name.toLowerCase();
  if (isNativeFileRead(name)) {
    checkNativeFileRead(scope, name, tool_input, cwd);
    return;
  }
  if (['Write', 'Edit', 'NotebookEdit'].includes(tool_name)) {
    const file = tool_name === 'NotebookEdit' ? tool_input.notebook_path : tool_input.file_path;
    if (typeof file !== 'string' || !writeTargetInside(root, cwd, file)) {
      throw Error('Write target is outside the assigned workspace or names protected Git metadata');
    }
    const target = canonicalPath(resolve(cwd, file));
    if (reserved(file) || reserved(relative(canonicalPath(root), target)) ||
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
  const write = checkShellRead(scope, shell.cwd, shell.command, false, true,
    {branch, writeOperations: ['add', 'commit'], allowRunBranchPush: true}) === 'write';
  if (write && allowedPaths !== null && !allowedPaths.includes('**')) {
    throw Error('Shell write has no proven targets inside the declared file boundary');
  }
  const log = resolve(root, remoteWriterLog);
  const directory = lstatSync(resolve(root, '.crucible-run'), {throwIfNoEntry: false});
  const entry = lstatSync(log, {throwIfNoEntry: false});
  if (!directory?.isDirectory() || !entry?.isFile() || entry.nlink !== 1 || !writeTargetInside(root, root, log)) {
    throw Error('Run command log is unavailable or linked');
  }
  appendFileSync(log, JSON.stringify({mode: 'change', tool: tool_name, cwd: '.', command: tool_input.command ?? shell.command}) + '\n');
}
