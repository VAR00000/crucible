import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test, {type TestContext} from 'node:test';
import {loadProject, parseProjectOptions, type Project} from '../src/project/project.ts';
import {projectGitEnvironment} from '../src/platform/project-git-environment.ts';
import {applyRemoteWriterReport, intakeRemoteWriter, prepareRemoteWriterRun, remoteWriterPatch, remoteWriterPatchFile, remoteWriterRunBranch,
  type RemoteWriterRequest, type RemoteWriterRunner} from '../src/agents/remote-writer.ts';
import {chatMessage} from '../src/superagent/superagent-chat.ts';
import {FactoryStore} from '../src/store.ts';
import {hashSuperagentToken,superagentDefaults} from '../src/superagent/superagent-queue.ts';
import {WatchDelivery} from '../src/superagent/watch-delivery.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {cliDouble,insideClaudeCode} from './superagent-fixture.ts';
import {randomUUID} from 'node:crypto';

const log = '.crucible-run/admitted-commands.jsonl';
const script = '.claude/crucible-guard.mjs';

async function fixture(t: TestContext, allowedPaths: string[] | null = null, baseSymlink = false, legacyLog = false,
  runner: RemoteWriterRunner = 'claude') {
  const root = mkdtempSync(join(tmpdir(), 'remote-writer-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const repo = join(root, 'repo'), remote = join(root, 'remote.git'), writer = join(root, 'writer');
  const path = join(root, 'ticket'), invocationDirectory = join(root, 'invocation');
  const globalConfig = join(root, 'empty.gitconfig');
  writeFileSync(globalConfig, '');
  const env = projectGitEnvironment(process.env, {GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1'});
  const git = (cwd: string, ...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args,
  ], {cwd, env, encoding: 'utf8', windowsHide: true}).trimEnd();
  function write(cwd: string, file: string, content: string) {
    mkdirSync(dirname(join(cwd, file)), {recursive: true});
    writeFileSync(join(cwd, file), content);
  }
  function commit(cwd: string, message: string) {
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-m', message);
    return git(cwd, 'rev-parse', 'HEAD');
  }
  function stageSymlink(cwd: string, target: string) {
    const targetFile = join(root, 'link-target.txt');
    writeFileSync(targetFile, target);
    const blob = git(cwd, 'hash-object', '-w', '--no-filters', '--', targetFile);
    git(cwd, 'update-index', '--add', '--cacheinfo', '120000,' + blob + ',link');
  }

  mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'core.autocrlf', 'false');
  write(repo, '.claude/settings.json', '{"original":true}\n');
  write(repo, 'src/base.txt', 'base\n');
  git(repo, 'add', '-A');
  if (baseSymlink) stageSymlink(repo, 'src/base.txt');
  git(repo, 'commit', '-m', 'Base');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'init', '--bare', remote);
  const workspace = {path, branch: 'factory/ticket', base};
  git(repo, 'worktree', 'add', '-b', workspace.branch, path, base);
  let run = await prepareRemoteWriterRun(workspace, 'WRK-7', 2, allowedPaths, undefined, ['npm run check','node -p 726','git push origin main'], ['config/'], runner);
  assert.equal(run.branch, 'crucible/run/WRK-7-2');
  const ref = 'refs/heads/' + run.branch;
  assert.equal(git(path, 'rev-parse', ref), run.guardCommit);
  assert.equal(git(path, 'rev-parse', 'HEAD'), base);
  assert.equal(git(path, 'status', '--porcelain'), '');
  if(legacyLog){
    git(repo,'worktree','add',writer,run.branch);
    write(writer,log,'');
    git(writer,'add','--',log);
    git(writer,'commit','--amend','-m','Set up the legacy remote writer guard');
    run={...run,guardCommit:git(writer,'rev-parse','HEAD')};
    git(repo,'worktree','remove',writer);
  }
  git(repo, 'push', remote, ref);
  git(root, 'clone', '--branch', run.branch, remote, writer);
  const push = () => git(writer, 'push', 'origin', 'HEAD:' + ref);
  const intake = (project?: Project, extra: Partial<Parameters<typeof intakeRemoteWriter>[0]> = {}) =>
    intakeRemoteWriter({workspace, run, remote, invocationDirectory, project, ...extra});
  const remoteRef = () => git(remote, 'for-each-ref', '--format=%(objectname)', ref);
  const unchanged = () => {
    assert.equal(git(path, 'rev-parse', 'HEAD'), base);
    assert.equal(git(path, 'status', '--porcelain'), '');
  };
  return {repo, path, base, run, ref, remote, writer, invocationDirectory, env, git, write, commit, stageSymlink, push, intake, remoteRef, unchanged,
    workspace};
}

test('prepares an isolated run branch with a standalone Claude hook', async t => {
  assert.equal(remoteWriterRunBranch('WRK-7', 2), 'crucible/run/WRK-7-2');
  assert.throws(() => remoteWriterRunBranch('../WRK-7', 2));
  assert.throws(() => remoteWriterRunBranch('WRK-7', 0));
  const f = await fixture(t, ['src/**']);
  const settings = JSON.parse(readFileSync(join(f.writer, '.claude/settings.json'), 'utf8'));
  assert.equal(settings.hooks.PreToolUse[0].matcher, '*');
  assert.match(settings.hooks.PreToolUse[0].hooks[0].command, /crucible-guard\.mjs/);
  const hook = (tool_name: string, tool_input: object) => {
    const result = spawnSync(process.execPath, [join(f.writer, script)], {
      cwd: f.writer, env: f.env, encoding: 'utf8',
      input: JSON.stringify({hook_event_name: 'PreToolUse', cwd: f.writer, tool_name, tool_input}),
    });
    return result;
  };
  const denial = (result: ReturnType<typeof hook>) => {
    assert.equal(result.status,2,result.stdout||result.stderr);
    assert.ok(result.stderr.trim());
  };
  assert.equal(hook('Bash', {command: 'git status --short'}).status, 0);
  assert.equal(f.git(f.writer, 'status', '--porcelain'), '');
  f.write(f.writer, 'package.json', '{"scripts":{"test":"node --test"}}');
  f.write(f.writer, 'e2e/example.test.js', '');
  for (const command of ['node --test e2e/', 'npm test', 'npm run check', 'git status && git log && ls && cat src/base.txt']) {
    const result = hook('Bash', {command});
    assert.equal(result.status, 0, result.stderr);
  }
  // The writer can end its own hung command: Claude Code loads the deferred TaskStop through ToolSearch.
  assert.equal(hook('ToolSearch', {query: 'select:TaskStop'}).status, 0);
  assert.equal(hook('TaskStop', {task_id: 'biqxqavvh'}).status, 0);
  const search = hook('Glob', {pattern: '**/*.txt'});
  assert.equal(search.status, 0, search.stderr);
  denial(hook('Glob', {pattern: '../*.txt'}));
  denial(hook('Bash', {command: 'node --test ../outside.js'}));
  denial(hook('Bash', {command: 'npm run unconfigured'}));
  denial(hook('Bash', {command: 'git status --short && git push'}));
  denial(hook('Bash', {command: 'git status --short && git add src/base.txt'}));
  assert.equal(hook('Write', {file_path: 'src/new.txt'}).status, 0);
  denial(hook('Write', {file_path: 'other.txt'}));
  denial(hook('Edit', {file_path: '../outside.txt'}));
  denial(hook('Edit', {file_path: '.claude/settings.json'}));
  denial(hook('Edit', {file_path: '.github/workflows/ci.yml'}));
  denial(hook('Edit', {file_path: 'config/settings.json'}));
  const entries = readFileSync(join(f.writer, '.git/crucible-admitted-commands.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(entries.map(row => row.command), ['git status --short', 'node --test e2e/', 'npm test', 'npm run check',
    'git status && git log && ls && cat src/base.txt']);
});

test('a Copilot run installs the guard as a cloud agent hook and takes the result from its pull request branch', async t => {
  const f = await fixture(t, ['src/**'], false, false, 'copilot');
  assert.equal(f.git(f.writer, 'show', 'HEAD:.claude/settings.json'), '{"original":true}');
  const hooks = JSON.parse(readFileSync(join(f.writer, '.github/hooks/crucible-guard.json'), 'utf8'));
  assert.equal(hooks.version, 1);
  assert.equal(hooks.hooks.preToolUse[0].bash, 'node .crucible-run/crucible-guard.mjs');
  const hook = (toolName: string, toolArgs: object, stringArgs = true) => spawnSync(process.execPath,
    [join(f.writer, '.crucible-run/crucible-guard.mjs')], {cwd: f.writer, env: f.env, encoding: 'utf8',
      input: JSON.stringify({sessionId: 's', timestamp: 1, cwd: f.writer, toolName, toolArgs: stringArgs ? JSON.stringify(toolArgs) : toolArgs})});
  const allowed = (result: ReturnType<typeof hook>) => assert.equal(result.status, 0, result.stderr);
  const denied = (result: ReturnType<typeof hook>) => {
    assert.equal(result.status, 2, result.stdout);
    assert.ok(result.stderr.trim());
  };
  allowed(hook('bash', {command: 'git status --short'}));
  allowed(hook('bash', {command: 'npm run check'}, false));
  denied(hook('bash', {command: 'npm run unconfigured'}));
  allowed(hook('create', {path: join(f.writer, 'src/new.txt'), file_text: 'x'}));
  allowed(hook('str_replace_editor', {command: 'view', path: join(f.writer, 'src/base.txt')}));
  allowed(hook('edit', {path: 'src/base.txt', old_str: 'base', new_str: 'next'}));
  denied(hook('edit', {path: '.github/hooks/crucible-guard.json', old_str: 'a', new_str: 'b'}));
  denied(hook('create', {path: '.crucible-run/crucible-guard.mjs', file_text: ''}));
  denied(hook('create', {path: 'other.txt', file_text: ''}));
  denied(hook('view', {path: '../outside.txt'}));
  const search = hook('bash', {command: 'rg needle'});
  denied(search);
  assert.match(search.stderr, /scoped search instead/);
  assert.equal(JSON.parse(search.stdout).permissionDecision, 'deny');
  allowed(hook('report_progress', {commitMessage: 'Progress', prDescription: '- [x] done'}));
  allowed(hook('read_bash', {shellId: '1', delay: 30}));
  allowed(hook('stop_bash', {shellId: '1'}));
  denied(hook('write_bash', {shellId: '1', input: 'npm run unconfigured{enter}'}));
  denied(hook('github-mcp-server-get_file_contents', {owner: 'o', repo: 'r', path: 'x'}));

  // Copilot branches from the run branch and pushes its own pull request branch.
  f.git(f.writer, 'switch', '-c', 'copilot/fix-wrk-7');
  f.write(f.writer, 'src/copilot.txt', 'Copilot result\n');
  const tip = f.commit(f.writer, 'Add the Copilot result');
  f.git(f.writer, 'push', 'origin', 'copilot/fix-wrk-7');
  await assert.rejects(f.intake(undefined, {resultBranch: 'main'}), /Invalid hosted Developer intake binding/);
  const result = await f.intake(undefined, {resultBranch: 'copilot/fix-wrk-7', expectedCommit: tip, requireResult: true});
  assert.equal(result.status, 'accepted', JSON.stringify(result));
  assert.equal(result.remoteBranchCleanup, 'succeeded');
  assert.equal(f.git(f.path, 'show', 'HEAD:src/copilot.txt'), 'Copilot result');
  assert.equal(f.git(f.path, 'ls-tree', '-r', '--name-only', 'HEAD', '--', '.crucible-run', '.github'), '');
  assert.equal(f.git(f.path, 'show', 'HEAD:.claude/settings.json'), '{"original":true}');
  assert.equal(f.git(f.remote, 'for-each-ref', '--format=%(refname)'), '');
});

test('a Copilot branch without this run\'s guard commit is rejected and left in place', async t => {
  const f = await fixture(t, null, false, false, 'copilot');
  f.git(f.writer, 'switch', '-c', 'copilot/unrelated', f.base);
  f.write(f.writer, 'src/other.txt', 'other\n');
  f.commit(f.writer, 'Unrelated work');
  f.git(f.writer, 'push', 'origin', 'copilot/unrelated');
  const result = await f.intake(undefined, {resultBranch: 'copilot/unrelated'});
  assert.equal(result.status, 'rejected');
  assert.match(result.status === 'rejected' ? result.reason : '', /guard commit/);
  assert.equal(f.git(f.remote, 'for-each-ref', '--format=%(refname)'), 'refs/heads/copilot/unrelated');
  f.unchanged();
});

test('a Codex run applies the returned diff on an empty guard commit and checks the write scope', async t => {
  const f = await fixture(t, ['src/**'], false, false, 'codex');
  assert.equal(f.git(f.path, 'rev-parse', f.run.guardCommit + '^{tree}'), f.git(f.path, 'rev-parse', f.base + '^{tree}'));
  const diff = (file: string, content: string) => {
    const scratch = join(dirname(f.writer), 'codex-' + randomUUID());
    f.git(f.repo, 'worktree', 'add', '--detach', scratch, f.base);
    f.write(scratch, file, content);
    f.git(scratch, 'add', '-A');
    const patch = f.git(scratch, 'diff', '--cached', '--binary', f.base) + '\n';
    f.git(f.repo, 'worktree', 'remove', '--force', scratch);
    return patch;
  };
  const outside = await f.intake(undefined, {patch: Buffer.from(diff('notes.txt', 'outside\n')), scope: ['src/**']});
  assert.equal(outside.status, 'rejected');
  assert.deepEqual(outside.status === 'rejected' ? outside.paths : [], ['notes.txt']);
  f.unchanged();
  const ci = await f.intake(undefined, {patch: Buffer.from(diff('.github/workflows/ci.yml', 'on: push\n')), scope: null});
  assert.deepEqual(ci.status === 'rejected' ? ci.paths : [], ['.github/workflows/ci.yml']);
  const broken = await f.intake(undefined, {patch: Buffer.from('diff --git a/src/base.txt b/src/base.txt\n--- a/src/base.txt\n+++ b/src/base.txt\n@@ -1 +1 @@\n-missing\n+next\n')});
  assert.match(broken.status === 'rejected' ? broken.reason : '', /does not apply/);
  f.git(f.repo, 'push', f.remote, f.run.guardCommit + ':' + f.ref);
  // CRLF bytes survive the round trip through a final message.
  const message = Buffer.concat([Buffer.from('Done.\r\n\r\n```diff\r\n'), Buffer.from(diff('src/codex.txt', 'Codex result\r\nnext\r\nend\n')),
    Buffer.from('```\r\n')]);
  const patchDate = new Date(0).toISOString();
  const accepted = await f.intake(undefined, {patch: remoteWriterPatch(message), patchDate, scope: ['src/**'], requireResult: true});
  assert.equal(accepted.status, 'accepted', JSON.stringify(accepted));
  assert.deepEqual(execFileSync('git', ['show', 'HEAD:src/codex.txt'], {cwd: f.path}), Buffer.from('Codex result\r\nnext\r\nend\n'));
  assert.equal(f.git(f.path, 'log', '-1', '--format=%an'), 'Codex cloud writer');
  assert.equal(f.remoteRef(), '');
});

test('Codex results take a raw diff or one diff block, and reports name the runner\'s result', () => {
  const raw = 'diff --git a/x b/x\nnew file mode 100644\n';
  const patch = (text: string) => remoteWriterPatch(Buffer.from(text)).toString();
  assert.equal(patch(raw), raw);
  assert.equal(patch(raw.replaceAll('\n', '\r\n')), raw.replaceAll('\n', '\r\n'));
  assert.equal(patch('Summary\n\n```diff\n' + raw + '```\n'), raw);
  assert.throws(() => patch('```diff\n' + raw + '```\n```diff\n' + raw + '```\n'), /more than one diff block/);
  assert.throws(() => patch('No changes were needed.'), /unified diff/);
  assert.throws(() => remoteWriterPatchFile('/state', '../x'), /Invalid/);
  const at = new Date(0).toISOString();
  const request = (runner?: RemoteWriterRunner): RemoteWriterRequest => ({id: randomUUID(), project: 'p', goal: 'g', ticket: 't', attempt: 1,
    superagent: 's', runBranch: 'crucible/run/t-1', repositoryUrl: 'https://example.invalid/r', brief: 'b', state: 'started', createdAt: at,
    sessionId: 'session', ...(runner ? {runner} : {})});
  const hash = 'a'.repeat(64);
  assert.throws(() => applyRemoteWriterReport(request('copilot'), {state: 'finished'}, at), /--branch/);
  assert.throws(() => applyRemoteWriterReport(request('copilot'), {state: 'finished', branch: 'main'}, at), /copilot\//);
  assert.equal(applyRemoteWriterReport(request('copilot'), {state: 'finished', branch: 'copilot/fix-1'}, at).branch, 'copilot/fix-1');
  assert.throws(() => applyRemoteWriterReport(request('codex'), {state: 'finished', commit: 'abcdef1'}, at), /--patch/);
  assert.equal(applyRemoteWriterReport(request('codex'), {state: 'finished', patchSha256: hash}, at).patchSha256, hash);
  assert.throws(() => applyRemoteWriterReport(request(), {state: 'finished', patchSha256: hash}, at), /Only a Codex request/);
  assert.throws(() => applyRemoteWriterReport(request(), {state: 'finished', branch: 'copilot/fix-1'}, at), /Only a Copilot request/);
  const text = chatMessage({name: 'chat', eventId: 'e', event: {id: 'e', kind: 'remote-writer-request', project: 'p', ticket: 't', reason: 'r',
    remoteWriter: {runBranch: 'crucible/run/t-1', repositoryUrl: 'https://example.invalid/r', brief: 'b', runner: 'codex', model: 'gpt-6.3-astra',
      codexEnvironment: 'env-1'}}} as never);
  for (const line of ['Runner: Codex cloud', 'Model: gpt-6.3-astra', 'Codex environment: env-1']) assert.ok(text.includes(line), text);
});

test('the remote guard logs Git status and a configured check in linked worktree metadata', async t => {
  const f = await fixture(t);
  const linked = join(dirname(f.writer), 'linked');
  f.git(f.writer, 'worktree', 'add', '--detach', linked, f.run.branch);
  const check = 'node -p 726';
  const commands = ['git status', check];
  for (const command of commands) {
    const result = spawnSync(process.execPath, [join(linked, script)], {
      cwd: linked, env: f.env, encoding: 'utf8',
      input: JSON.stringify({hook_event_name: 'PreToolUse', cwd: linked, tool_name: 'Bash', tool_input: {command}}),
    });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(execFileSync(process.execPath, ['-p', '726'], {cwd: linked, encoding: 'utf8'}).trim(), '726');
  assert.equal(f.git(linked, 'status', '--porcelain'), '');
  const piped = spawnSync(process.execPath, [join(linked, script)], {
    cwd: linked, env: f.env, encoding: 'utf8',
    input: JSON.stringify({hook_event_name: 'PreToolUse', cwd: linked, tool_name: 'Bash', tool_input: {command: check + ' 2>&1 | tail -3'}}),
  });
  assert.equal(piped.status, 2);
  assert.match(piped.stderr, /The required check itself is allowed\. Run it as a command of its own, without a pipe or a redirection: node -p 726/);
  const directory = f.git(linked, 'rev-parse', '--absolute-git-dir');
  const entries = readFileSync(join(directory, 'crucible-admitted-commands.jsonl'), 'utf8').trim().split('\n');
  assert.deepEqual(entries.map(line => JSON.parse(line).command), commands);
  assert.equal(existsSync(join(f.writer, '.git/crucible-admitted-commands.jsonl')), false);
});

test('the remote shell corpus covers scoped searches and pushes to the assigned branch', async t => {
  const f = await fixture(t, ['src/**']);
  const cases = JSON.parse(readFileSync(new URL('./fixtures/remote-writer-push.json', import.meta.url), 'utf8')) as
    {command:string;allowed:boolean;updated?:string}[];
  const check = (command:string,allowed:boolean,updated?:string) => {
    const result = spawnSync(process.execPath, [join(f.writer, script)], {
      cwd:f.writer,env:f.env,encoding:'utf8',
      input:JSON.stringify({hook_event_name:'PreToolUse',cwd:f.writer,tool_name:'Bash',tool_input:{command}}),
    });
    if(allowed) {
      assert.equal(result.status,0,`${command}\n${result.stderr}`);
      if(updated) assert.deepEqual(JSON.parse(result.stdout).hookSpecificOutput,{
        hookEventName:'PreToolUse',updatedInput:{command:updated},
      });
      else assert.equal(result.stdout.trim(),'',command);
    }else{
      assert.equal(result.status,2,command);
      assert.ok(result.stderr.trim(),command);
    }
  };
  for(const {command,allowed,updated} of cases)check(command.replaceAll('<run>',f.run.branch),allowed,updated);
  f.write(f.writer,'src/return.txt','Cloud result\n');
  const commit=f.commit(f.writer,'Return cloud result');
  check('git status',true);
  assert.equal(f.git(f.writer,'status','--porcelain'),'');
  f.git(f.writer,'push','origin',f.ref);
  assert.equal(f.remoteRef(),commit);
  for(const [key,value] of [['remote.origin.mirror','true'],['push.followTags','true'],['push.recurseSubmodules','on-demand'],
    ['remote.origin.push',f.ref+':refs/heads/main']] as const){
    f.git(f.writer,'config',key,value);
    check('git push origin '+f.ref,false);
    f.git(f.writer,'config','--unset',key);
  }
  f.git(f.writer,'config','--add','remote.origin.pushurl',f.remote);
  f.git(f.writer,'config','--add','remote.origin.pushurl',f.remote);
  check('git push origin '+f.ref,false);
  f.git(f.writer,'config','--unset-all','remote.origin.pushurl');
  f.git(f.writer,'switch','--detach');
  check('git push origin '+f.ref,false);
  const accepted=await f.intake();
  assert.equal(accepted.status,'accepted',JSON.stringify(accepted));
  assert.equal(existsSync(join(f.invocationDirectory,'admitted-commands.jsonl')),false);
});

test('the configured Claude hook blocks when its entry point throws at import', async t => {
  const f = await fixture(t);
  f.write(f.writer,'.claude/throw.mjs','throw Error("Fixture guard import failed");');
  const entry = join(f.writer,script);
  writeFileSync(entry,'import "./throw.mjs";\n'+readFileSync(entry,'utf8'));
  const settings = JSON.parse(readFileSync(join(f.writer,'.claude/settings.json'),'utf8'));
  const command = settings.hooks.PreToolUse[0].hooks[0].command;
  const result = spawnSync('git',['-c','alias.fixture-hook=!'+command,'fixture-hook'],{
    cwd:f.writer,env:{...f.env,CLAUDE_PROJECT_DIR:f.writer.replaceAll('\\','/')},encoding:'utf8',
  });
  assert.equal(result.status,2,result.stderr);
  assert.match(result.stderr,/Fixture guard import failed/);
});

test('intake extracts the appended log and excludes it from candidate commits', async t => {
  const f = await fixture(t,null,false,true);
  const recorded = JSON.stringify({command: 'git status --short'}) + '\n';
  const appended = JSON.stringify({command: 'git diff --stat'}) + '\n';
  f.write(f.writer, 'src/first.txt', 'first\n');
  appendFileSync(join(f.writer, log), recorded);
  f.commit(f.writer, 'First result');
  f.write(f.writer, 'src/second.txt', 'second\n');
  f.commit(f.writer, 'Second result');
  appendFileSync(join(f.writer, log), appended);
  f.commit(f.writer, 'Record command evidence');
  f.push();
  const result = await f.intake();
  assert.equal(result.status, 'accepted', JSON.stringify(result));
  if (result.status !== 'accepted') return;
  assert.equal(result.remoteBranchCleanup, 'succeeded');
  assert.equal(result.cleanupError, undefined);
  assert.equal(result.candidate, f.git(f.path, 'rev-parse', 'HEAD'));
  assert.deepEqual(result.commits, f.git(f.path, 'rev-list', '--reverse', f.base + '..HEAD').split('\n'));
  assert.equal(f.git(f.path, 'log', '--reverse', '--format=%s', f.base + '..HEAD'), 'First result\nSecond result');
  assert.equal(f.git(f.repo, 'rev-parse', 'main'), f.base);
  assert.equal(f.git(f.path, 'status', '--porcelain'), '');
  assert.equal(readFileSync(join(f.path, '.claude/settings.json'), 'utf8'), '{"original":true}\n');
  assert.equal(existsSync(join(f.path, script)), false);
  for (const commit of result.commits) {
    assert.equal(f.git(f.path, 'ls-tree', '-r', commit, '--', log), '');
  }
  assert.equal(readFileSync(join(f.invocationDirectory, 'admitted-commands.jsonl'), 'utf8'), recorded + appended);
  assert.equal(f.remoteRef(), '');
});

test('intake rejects a rewritten command log and reports other changed run files', async t => {
  const f = await fixture(t,null,false,true);
  const other = '.crucible-run/other.json';
  appendFileSync(join(f.writer, log), '{"command":"git status --short"}\n');
  f.commit(f.writer, 'Record command evidence');
  f.write(f.writer, log, '{"command":"git diff --stat"}\n');
  f.write(f.writer, other, '{}\n');
  f.commit(f.writer, 'Rewrite command evidence and change run metadata');
  f.push();
  const result = await f.intake();
  assert.equal(result.status, 'rejected');
  if (result.status === 'rejected') assert.deepEqual(result.paths, [log, other]);
  assert.equal(existsSync(join(f.invocationDirectory, 'admitted-commands.jsonl')), false);
  f.unchanged();
  assert.equal(f.remoteRef(), '');
});

test('intake rejects a forged first commit even with the original guard tree', async t => {
  const f = await fixture(t);
  f.git(f.writer, 'commit', '--amend', '-m', 'Forged guard');
  f.git(f.writer, 'push', '--force-with-lease', 'origin', 'HEAD:' + f.ref);
  const result = await f.intake();
  assert.equal(result.status, 'rejected');
  if (result.status === 'rejected') assert.match(result.reason, /guard commit/i);
  f.unchanged();
  assert.equal(f.remoteRef(), '');
});

test('intake rejects a later commit that does not descend from the guard commit (AGENTS-006)', async t => {
  const f = await fixture(t), run = f.git(f.writer, 'rev-parse', 'HEAD');
  f.write(f.writer, 'src/own.txt', 'own\n');
  f.commit(f.writer, 'Own work');
  f.git(f.writer, 'checkout', '-q', '--detach', run + '^');
  f.write(f.writer, 'src/other.txt', 'without the guard\n');
  const beside = f.commit(f.writer, 'Work beside the guard');
  f.git(f.writer, 'checkout', '-q', '-');
  f.git(f.writer, 'merge', '-q', '--no-ff', '-m', 'Take it in', beside);
  f.push();
  const result = await f.intake();
  assert.equal(result.status, 'rejected');
  if (result.status === 'rejected') assert.match(result.reason, /outside the expected guard commit|start with the expected guard commit/);
  f.unchanged();
});

for (const [label, file, content] of [
  ['Claude configuration', '.claude/other.json', '{}\n'],
  ['GitHub configuration', '.github/workflows/check.yml', 'name: check\n'],
  ['other CI configuration', '.gitlab-ci.yml', 'stages: []\n'],
  ['run metadata', '.crucible-run/other.json', '{}\n'],
  ['secret pattern', 'src/config.txt', ['api_key = ', 'a'.repeat(30)].join('') + '\n'],
] as const) {
  test('intake rejects ' + label + ' even when removed by a later commit', async t => {
    const f = await fixture(t);
    f.write(f.writer, file, content);
    f.commit(f.writer, 'Add file');
    f.git(f.writer, 'rm', '--', file);
    f.commit(f.writer, 'Remove file');
    f.push();
    const result = await f.intake();
    assert.equal(result.status, 'rejected');
    if (result.status === 'rejected') assert.deepEqual(result.paths, [file]);
    f.unchanged();
    assert.equal(f.remoteRef(), '');
  });
}

test('intake rejects a symlink outside the repository root', async t => {
  const f = await fixture(t);
  f.stageSymlink(f.writer, '../outside.txt');
  f.git(f.writer, 'commit', '-m', 'Add escaping link');
  f.push();
  const result = await f.intake();
  assert.equal(result.status, 'rejected');
  if (result.status === 'rejected') assert.deepEqual(result.paths, ['link']);
  f.unchanged();
  assert.equal(f.remoteRef(), '');
});

test('intake reports all changed default and project-protected paths', async t => {
  const f = await fixture(t);
  const project = loadProject(join(f.repo, 'crucible.json'), JSON.stringify({
    id: 'fixture', repo: '.', target: 'main', bootstrap: true, checks: [],
    remoteWriterProtectedPaths: ['infra/checks/'],
  }));
  const paths = [
    '.buildkite/pipeline.yml', '.builds/build.yml', '.circleci/config.yml', '.claude/other.json',
    '.crucible-run/other.json', '.github/workflows/check.yml', '.gitlab-ci.yml', '.gitlab/check.yml',
    'Jenkinsfile', 'azure-pipelines.yml', 'infra/checks/local.yml',
  ];
  for (const path of paths) f.write(f.writer, path, 'configuration\n');
  f.commit(f.writer, 'Change protected paths');
  f.push();
  const result = await f.intake(project);
  assert.equal(result.status, 'rejected');
  if (result.status === 'rejected') assert.deepEqual(result.paths, paths.sort());
  f.unchanged();
  assert.equal(f.remoteRef(), '');
});

for (const retarget of [false, true]) {
  test('intake rejects ' + (retarget ? 'retargeting' : 'adding') + ' a symlink with an internal target', async t => {
    const f = await fixture(t, null, retarget);
    f.stageSymlink(f.writer, retarget ? '.claude/settings.json' : 'src/base.txt');
    f.git(f.writer, 'commit', '-m', 'Change internal link');
    f.push();
    const result = await f.intake();
    assert.equal(result.status, 'rejected');
    if (result.status === 'rejected') assert.deepEqual(result.paths, ['link']);
    f.unchanged();
    assert.equal(f.remoteRef(), '');
  });
}

for (const denyDeletes of [false, true]) {
  test('intake reports branch cleanup after fetch fails before recording the tip, denyDeletes=' + denyDeletes, async t => {
    const f = await fixture(t);
    f.write(f.writer, 'src/result.txt', 'result\n');
    const tip = f.commit(f.writer, 'Result');
    f.push();
    // Block the fetch destination while leaving the remote available for cleanup.
    const intakeRef = 'refs/crucible/intake';
    f.git(f.path, 'update-ref', intakeRef, f.base);
    f.git(f.remote, 'config', 'receive.denyDeletes', String(denyDeletes));
    const result = await f.intake();
    assert.equal(result.status, 'rejected', JSON.stringify(result));
    assert.equal(result.remoteBranchCleanup, denyDeletes ? 'failed' : 'succeeded');
    f.unchanged();
    assert.equal(f.git(f.path, 'for-each-ref', '--format=%(objectname)', intakeRef), f.base);
    assert.equal(f.remoteRef(), denyDeletes ? tip : '');
  });
}

for (const accepted of [true, false]) {
  test('intake reports rejected branch deletion after ' + (accepted ? 'acceptance' : 'rejection'), async t => {
    const f = await fixture(t);
    f.write(f.writer, accepted ? 'src/result.txt' : '.claude/other.json', '{}\n');
    const tip = f.commit(f.writer, 'Result');
    f.push();
    f.git(f.remote, 'config', 'receive.denyDeletes', 'true');
    const result = await f.intake();
    assert.equal(result.status, accepted ? 'accepted' : 'rejected');
    assert.equal(result.remoteBranchCleanup, 'failed');
    assert.equal(f.remoteRef(), tip);
  });
}

test('a hosted Developer request reaches the connected chat once and accepts only matching reports',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-remote-writer-'));
  new FactoryStore(join(state,'factory.sqlite')).close();
  const queue=new WatchQueue(state,{autoOwnerWake:false,busyMs:750});
  const messages:{session:string;text:string}[]=[];
  t.mock.method(queue,'verifyHooks',async()=>true);
  const delivery=new WatchDelivery(queue,{lookupSessions:async()=>undefined,sendChat:async (session,text)=>{messages.push({session,text});return undefined;}});
  t.after(async()=>{
    try{await delivery.stop();}
    finally{queue.close();rmSync(state,{recursive:true,force:true});}
  });

  const token='sa_'+'a'.repeat(43),otherToken='sa_'+'b'.repeat(43);
  const modules={'./superagent-chat.ts':`
    export const claudeChatSessions=()=>async()=>undefined;
    export const claudeChatSender=()=>async (session,text)=>{
      if(!text.startsWith('Crucible: connection test.'))throw Error('Missing connection test');
      if(!['connected-chat','unrelated-chat'].includes(session))return 'Claude Code session not found.';
    };
  `};
  // The test may itself run inside Claude Code, so each chat connects from a stand-in Claude Code process with its own
  // session ID, and the owner acts from another Claude Code session. Otherwise the owner would be refused (#772).
  const chatEnv={CLAUDE_CODE_SESSION_ID:undefined};
  const cli=cliDouble(state,modules,token,state,chatEnv),other=cliDouble(state,modules,otherToken,state,chatEnv);
  const owner=cliDouble(state,modules,token,state,{CLAUDECODE:'1',CLAUDE_CODE_SESSION_ID:randomUUID()});
  queue.installSuperagent({...superagentDefaults,name:'writer-chat',credential:'fixture',tokenHash:hashSuperagentToken(token),tool:'claude'});
  queue.installSuperagent({...superagentDefaults,name:'other-chat',credential:'fixture',tokenHash:hashSuperagentToken(otherToken),tool:'claude'});
  const run=(args:string[],name?:string)=>name?cli(args,name):owner(args);
  const ok=(result:ReturnType<typeof run>)=>assert.equal(result.status,0,result.stderr);
  const refused=(result:ReturnType<typeof run>,pattern:RegExp)=>{
    assert.equal(result.status,1,result.stdout);
    assert.match(result.stderr,pattern);
  };
  for(const [chat,credential,name] of [['connected-chat',token,'writer-chat'],['unrelated-chat',otherToken,'other-chat']] as const)
    ok(insideClaudeCode(state,[cliDouble(state,modules,credential,state,{CLAUDE_CODE_SESSION_ID:randomUUID()}).command(['superagent','connect','--session',chat],name)])[0] as ReturnType<typeof run>);
  const input={project:'fixture',goal:'goal',ticket:'ticket-1',attempt:1,superagent:'writer-chat',runBranch:'runs/ticket-1',
    repositoryUrl:'file:///fixture/repository',brief:'Write the requested change.\nRun the captured checks.'};
  const request=queue.requestRemoteWriter(input);
  assert.equal(request.state,'requested');
  assert.deepEqual(queue.requestRemoteWriter(input),request);
  const list=(name:string,runCli=cli)=>runCli(['remote-run','list'],name);
  const pendingList=list('writer-chat');
  ok(pendingList);
  assert.deepEqual(JSON.parse(pendingList.stdout),[request]);
  const otherList=list('other-chat',other);
  ok(otherList);
  assert.deepEqual(JSON.parse(otherList.stdout),[]);
  const report=(action:string,...flags:string[])=>run(['remote-run',action,request.id,...flags],'writer-chat');
  refused(report('finished'),/requested/);
  refused(other(['remote-run','started',request.id,'--session','cloud-session'],'other-chat'),/no hosted Developer request/i);
  refused(run(['remote-run','started',request.id,'--session','cloud-session']),/--as is required/);

  queue.superagents.pause('writer-chat',true);
  await delivery.pump();
  assert.equal(messages.length,0);
  queue.superagents.pause('writer-chat',false);
  await delivery.pump();
  await delivery.pump();
  assert.equal(messages.length,1);
  assert.equal(messages[0]!.session,'connected-chat');
  assert.ok(messages[0]!.text.startsWith(`Crucible: remote-writer-request (event ${request.id})`));
  for(const text of [input.runBranch,input.repositoryUrl,`crucible remote-run brief ${request.id} --as writer-chat`])
    assert.ok(messages[0]!.text.includes(text),text);
  assert.ok(!messages[0]!.text.includes(input.brief),'The chat message leaves the brief to the brief command');
  const briefOutput=run(['remote-run','brief',request.id],'writer-chat');
  ok(briefOutput);
  assert.equal(briefOutput.stdout,input.brief+'\n');
  refused(other(['remote-run','brief',request.id],'other-chat'),/no hosted Developer request/i);
  refused(run(['remote-run','brief',request.id]),/--as is required/);

  const sessionUrl='https://192.0.2.1/session';
  const start=['--session','cloud-session','--url',sessionUrl];
  const startedReport=report('started',...start);
  ok(startedReport);
  assert.deepEqual(JSON.parse(startedReport.stdout),{id:request.id,state:'started',sessionId:'cloud-session'});
  const status=()=>{
    const result=run(['status','--json']);
    ok(result);
    return JSON.parse(result.stdout).remoteWriterRequests;
  };
  const [started]=status();
  assert.equal(started.state,'started');
  assert.equal(started.sessionId,'cloud-session');
  assert.equal(started.sessionUrl,sessionUrl);
  assert.ok(started.startedAt);
  ok(report('started',...start));
  assert.deepEqual(status(),[started]);
  refused(report('started','--session','different-session'),/started/);
  const commit='a'.repeat(40);
  const finishedReport=report('finished','--commit',commit);
  ok(finishedReport);
  assert.deepEqual(JSON.parse(finishedReport.stdout),{id:request.id,state:'finished',sessionId:'cloud-session'});
  assert.deepEqual(JSON.parse(list('writer-chat').stdout),[]);
  const [finished]=status();
  assert.equal(finished.state,'finished');
  assert.equal(finished.commit,commit);
  assert.ok(finished.finishedAt);
  ok(report('finished','--commit',commit));
  assert.deepEqual(status(),[finished]);
  assert.deepEqual(queue.requestRemoteWriter(input),finished);
  refused(report('finished'),/finished/);
  refused(report('started',...start),/finished/);
  refused(run(['remote-run','cancel-request',request.id]),/finished/);

  const cancelled=queue.requestRemoteWriter({...input,attempt:2});
  ok(run(['remote-run','started',cancelled.id,'--session','stop-this-session'],'writer-chat'));
  refused(run(['remote-run','cancel-request',cancelled.id],'writer-chat'),/owner/);
  ok(run(['remote-run','cancel-request',cancelled.id]));
  const cancelledRow=status().find((item:{id:string})=>item.id===cancelled.id);
  assert.equal(cancelledRow.state,'cancelled');
  assert.ok(cancelledRow.cancelledAt);
  ok(run(['remote-run','cancel-request',cancelled.id]));
  assert.deepEqual(status().find((item:{id:string})=>item.id===cancelled.id),cancelledRow);
  refused(run(['remote-run','started',cancelled.id,...start],'writer-chat'),/cancelled/);
  await delivery.pump();
  await delivery.pump();
  assert.equal(messages.length,2);
  assert.equal(messages[1]!.session,'connected-chat');
  assert.match(messages[1]!.text,/^Crucible: remote-writer-cancelled \(event [^)]+\)/);
  assert.ok(messages[1]!.text.includes(cancelled.id));
  assert.ok(messages[1]!.text.includes('stop-this-session'));

  const failed=queue.requestRemoteWriter({...input,attempt:3});
  ok(run(['remote-run','started',failed.id,'--session','failed-session'],'writer-chat'));
  const fail=(reason:string)=>run(['remote-run','failed',failed.id,'--reason',reason],'writer-chat');
  ok(fail('Fixture failure'));
  const failedRow=status().find((item:{id:string})=>item.id===failed.id);
  assert.equal(failedRow.state,'failed');
  assert.equal(failedRow.reason,'Fixture failure');
  assert.ok(failedRow.failedAt);
  ok(fail('Fixture failure'));
  assert.deepEqual(status().find((item:{id:string})=>item.id===failed.id),failedRow);
  refused(fail('Different failure'),/failed/);

  const pending=queue.requestRemoteWriter({...input,attempt:4});
  ok(run(['remote-run','failed',pending.id,'--reason','Session creation refused'],'writer-chat'));
  const failedBeforeStart=status().find((item:{id:string})=>item.id===pending.id);
  assert.equal(failedBeforeStart.state,'failed');
  assert.equal(failedBeforeStart.reason,'Session creation refused');
  assert.ok(failedBeforeStart.failedAt);
  assert.equal(failedBeforeStart.sessionId,undefined);

  // Copilot and Codex requests name their runner in the chat and return a branch or a patch (#782).
  const copilot=queue.requestRemoteWriter({...input,attempt:5,runner:'copilot',model:'claude-sonnet-5.5'});
  const codex=queue.requestRemoteWriter({...input,attempt:6,runner:'codex',codexEnvironment:'env-fixture'});
  await delivery.pump();
  await delivery.pump();
  const requestText=(id:string)=>messages.find(message=>message.text.includes(`(event ${id})`))?.text??'';
  assert.match(requestText(copilot.id),/Runner: Copilot coding agent\nModel: claude-sonnet-5\.5/);
  assert.match(requestText(codex.id),/Runner: Codex cloud\nCodex environment: env-fixture/);
  for(const id of [copilot.id,codex.id])ok(run(['remote-run','started',id,'--session','task-'+id],'writer-chat'));
  refused(run(['remote-run','finished',copilot.id],'writer-chat'),/--branch/);
  ok(run(['remote-run','finished',copilot.id,'--branch','copilot/fix-ticket-1'],'writer-chat'));
  assert.equal(status().find((item:{id:string})=>item.id===copilot.id).branch,'copilot/fix-ticket-1');
  const patchFile=join(state,'codex-final-message.md');
  writeFileSync(patchFile,'Done.\n\n```diff\ndiff --git a/src/x b/src/x\nnew file mode 100644\n```\n');
  refused(run(['remote-run','finished',copilot.id,'--patch',patchFile],'writer-chat'),/Only a Codex request/);
  refused(other(['remote-run','finished',codex.id,'--patch',patchFile],'other-chat'),/no hosted Developer request/i);
  ok(run(['remote-run','finished',codex.id,'--patch',patchFile],'writer-chat'));
  const stored=readFileSync(remoteWriterPatchFile(state,codex.id),'utf8');
  assert.equal(stored,'diff --git a/src/x b/src/x\nnew file mode 100644\n');
  assert.match(status().find((item:{id:string})=>item.id===codex.id).patchSha256,/^[0-9a-f]{64}$/);
  ok(run(['remote-run','finished',codex.id,'--patch',patchFile],'writer-chat'));
  writeFileSync(patchFile,'diff --git a/src/y b/src/y\nnew file mode 100644\n');
  refused(run(['remote-run','finished',codex.id,'--patch',patchFile],'writer-chat'),/different Codex cloud result/);
});

test('project settings choose a hosted Developer runner and a Codex environment', () => {
  const options = (remoteWriters: unknown) => parseProjectOptions({remoteWriters} as never).remoteWriters;
  assert.deepEqual(options({enabled: true, runner: 'copilot'}), {enabled: true, runner: 'copilot'});
  assert.deepEqual(options({enabled: true, runner: 'codex', codexEnvironment: 'env_123'}), {enabled: true, runner: 'codex', codexEnvironment: 'env_123'});
  for (const invalid of [{runner: 'gemini'}, {codexEnvironment: ''}, {codexEnvironment: 'a b'}, {codexEnvironment: 7}])
    assert.throws(() => options(invalid), /runner of claude, codex or copilot/);
});
