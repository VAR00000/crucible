import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test, {type TestContext} from 'node:test';
import {loadProject, type Project} from '../src/project.ts';
import {projectGitEnvironment} from '../src/project-git-environment.ts';
import {intakeRemoteWriter, prepareRemoteWriterRun, remoteWriterRunBranch} from '../src/remote-writer.ts';
import {FactoryStore} from '../src/store.ts';
import {hashSuperagentToken,superagentDefaults} from '../src/superagent-queue.ts';
import {WatchDelivery} from '../src/watch-delivery.ts';
import {WatchQueue} from '../src/watch-queue.ts';
import {cliDouble,insideClaudeCode} from './superagent-fixture.ts';
import {randomUUID} from 'node:crypto';

const log = '.crucible-run/admitted-commands.jsonl';
const script = '.claude/crucible-guard.mjs';

async function fixture(t: TestContext, allowedPaths: string[] | null = null, baseSymlink = false, legacyLog = false) {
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
  let run = await prepareRemoteWriterRun(workspace, 'WRK-7', 2, allowedPaths, undefined, ['npm run check','node -p 726','git push origin main'], ['config/']);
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
  const intake = (project?: Project) => intakeRemoteWriter({workspace, run, remote, invocationDirectory, project});
  const remoteRef = () => git(remote, 'for-each-ref', '--format=%(objectname)', ref);
  const unchanged = () => {
    assert.equal(git(path, 'rev-parse', 'HEAD'), base);
    assert.equal(git(path, 'status', '--porcelain'), '');
  };
  return {repo, path, base, run, ref, remote, writer, invocationDirectory, env, git, write, commit, stageSymlink, push, intake, remoteRef, unchanged};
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

test('a remote writer request reaches the connected chat once and accepts only matching reports',async t=>{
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
      if(text!=='Crucible: connection test')throw Error('Missing connection test');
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
  for(const result of insideClaudeCode(state,[
    cliDouble(state,modules,token,state,{CLAUDE_CODE_SESSION_ID:randomUUID()}).command(['superagent','connect','--session','connected-chat'],'writer-chat'),
    cliDouble(state,modules,otherToken,state,{CLAUDE_CODE_SESSION_ID:randomUUID()}).command(['superagent','connect','--session','unrelated-chat'],'other-chat')]))
    ok(result as ReturnType<typeof run>);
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
  refused(other(['remote-run','started',request.id,'--session','cloud-session'],'other-chat'),/no remote writer request/i);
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
  refused(other(['remote-run','brief',request.id],'other-chat'),/no remote writer request/i);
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
});
