import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {launchFixtureSync} from './fixture-process.ts';
import {CODEBASE_MEMORY_SERVER,codebaseMemoryProjectId} from '../src/memory/codebase-memory.ts';
import {readCodebaseMemoryUsage} from '../src/memory/codebase-memory-usage.ts';
import {readMvpHookPolicy} from '../src/guard/mvp-hook.ts';
import {evaluateMvpHook} from './read-guard-fixture.ts';
import {outwardCommand} from '../src/guard/outward-commands.ts';
import {policy,invocation,cli,call,nativeShells,diffReads,developerWorktree,observeCall,strictCall,compiledGuard} from './mvp-hook-cli-fixture.ts';

// Continued from mvp-hook-cli.test.ts, one of the longest files on Windows CI.

// Git for Windows ships the astextplain driver in its installation config; the guard's Git ignores GIT_CONFIG_SYSTEM.
test('worktree attributes cannot activate an installation diff helper',{skip:process.platform!=='win32'&&'Only Git for Windows ships an installation diff driver'},()=>{
 const {root,cwd,policy}=developerWorktree(),change=readMvpHookPolicy(policy);
 const system=process.env.GIT_CONFIG_SYSTEM;
 process.env.GIT_CONFIG_SYSTEM=join(root,'installation.gitconfig');
 try{
  writeFileSync(process.env.GIT_CONFIG_SYSTEM,'[diff "astextplain"]\n\ttextconv = astextplain\n');
  writeFileSync(join(cwd,'.gitattributes'),'*.md diff=astextplain\n');
  for(const [provider,tool,payload] of nativeShells){
   assert.equal(evaluateMvpHook(change,provider,payload(cwd,'git diff'),policy).allowed,false,tool);
   assert.equal(evaluateMvpHook(change,provider,payload(cwd,'git diff --no-ext-diff --no-textconv'),policy).allowed,true,tool);
  }
 }finally{
  if(system===undefined)delete process.env.GIT_CONFIG_SYSTEM;
  else process.env.GIT_CONFIG_SYSTEM=system;
 }
});

for(const level of ['local','worktree'] as const)test(`Git safety checks cover ${level} configuration`,()=>{
 const {repo,cwd,policy,git}=developerWorktree(),change=readMvpHookPolicy(policy);
 git(repo,'config','--local','extensions.worktreeConfig','true');
 for(const [key,value] of [['diff.astextplain.textconv','fixture-converter'],['diff.external','fixture-diff']] as const){
  git(cwd,'config',`--${level}`,key,value);
  for(const [provider,tool,payload] of nativeShells){
   for(const command of diffReads){
    const result=evaluateMvpHook(change,provider,payload(cwd,command),policy);
    assert.match(result.reason??'',/without external diff or text conversion programs/,`${tool} ${command} with ${key}`);
   }
   assert.equal(evaluateMvpHook(change,provider,payload(cwd,'git diff --no-ext-diff --no-textconv'),policy).allowed,true,tool);
  }
  git(cwd,'config',`--${level}`,'--unset',key);
 }
});

// Hooks defined in Git configuration need a Git that has `git hook list`.
const configHooks=spawnSync('git',['hook','list','pre-commit'],{encoding:'utf8'}).status!==129;
for(const level of ['local','worktree'] as const)test(`a commit refuses active hooks from ${level} Git configuration`,
 {skip:!configHooks&&'This Git has no hooks defined in configuration (git hook list)'},()=>{
 const {repo,cwd,policy,git}=developerWorktree(),change=readMvpHookPolicy(policy);
 git(repo,'config','--local','extensions.worktreeConfig','true');
 git(cwd,'config',`--${level}`,'hook.fixture-lint.command','exit 0');
 git(cwd,'config',`--${level}`,'hook.fixture-lint.event','pre-commit');
 assert.match(git(cwd,'hook','list','pre-commit'),/fixture-lint/);
 for(const [provider,tool,payload] of nativeShells){
  const result=evaluateMvpHook(change,provider,payload(cwd,'git commit -m "Candidate"'),policy);
  assert.equal(result.allowed,false,tool);
  assert.match(result.reason??'',/Git write without active hooks/,tool);
 }
 git(cwd,'config',`--${level}`,'hook.fixture-lint.enabled','false');
 for(const [provider,tool,payload] of nativeShells)
  assert.equal(evaluateMvpHook(change,provider,payload(cwd,'git commit -m "Candidate"'),policy).allowed,true,tool);
});

test('change-mode tools admit Developer, repair and worker skill commands in the assigned worktree',()=>{
 const {base,branch,cwd,policy,check,evidence,git}=developerWorktree();
 git(cwd,'commit','-m','candidate');
 const candidate=git(cwd,'rev-parse','HEAD');
 writeFileSync(join(cwd,'README.md'),'stashed fixture\n');git(cwd,'stash','push','-m','fixture');
 const change=readMvpHookPolicy(policy);
 for(const command of [
  // Developer and implement require a clean committed HEAD. Repair compares the base and candidate and reconciles the base.
  'git status --short','git status --porcelain=v1','git add .','git add -A','git add -- "new file.txt"',
  'git commit -m "Finish assignment"','git commit -q -m "Title" -m "Body"','git rev-parse HEAD','git rev-parse --verify HEAD',
  'git diff','git diff --stat','git diff --cached','git diff --cached --stat','git diff README.md','git diff HEAD -- README.md',
  `git diff ${base} ${candidate} -- README.md`, `git merge --ff-only ${base}`, `git rebase ${base}`,
  // Worker code-review, pinned code-review and architecture references use these exact inspection forms.
  `git --no-pager diff --no-ext-diff --no-textconv ${base} ${candidate}`, `git diff ${base}...HEAD`,
  `git log ${base}..HEAD --oneline`, `git rev-parse ${base}`, 'git log --oneline',
  'git show HEAD','git show --stat HEAD','git show HEAD:README.md','git log --format=%h','git log -p',
  'git restore --staged README.md','git restore --source=HEAD -- README.md',
  'git stash','git stash push -m "Save draft"','git stash list','git stash show --stat','git stash pop','git stash apply',
  'git branch','git branch -vv','git branch --show-current',`git switch ${branch}`,`git checkout ${branch}`,
  // Developer prompt names the supplied checkScheduler and recoveryReader, not raw test execution.
  check,evidence,
 ])for(const [provider,tool,payload] of nativeShells){
  const result=evaluateMvpHook(change,provider,payload(cwd,command),policy);
  assert.equal(result.allowed,true,`${tool} ${command}: ${result.reason??''}`);
 }
 for(const command of [
  `git --no-pager diff --no-ext-diff --no-textconv ${base} ${candidate}`,
  `git --no-pager --no-replace-objects diff --no-ext-diff --no-textconv --ignore-submodules=none ${base} ${candidate} --`,
  `git log ${base}..${candidate} --oneline`,'git status --porcelain','git rev-parse HEAD',
  'rg -n candidate README.md','rg --files','cat README.md','ls -l','Get-Content -LiteralPath README.md',evidence,
 ])for(const [provider,tool,payload] of nativeShells){
  const result=evaluateMvpHook({...change,mode:'review',codeOnlyReview:true},provider,payload(cwd,command),policy);
  assert.equal(result.allowed,true,`${tool} ${command}: ${result.reason??''}`);
 }
});

test('the guard reconciles only onto the assigned base or the current project target',t=>{
 const fixture=developerWorktree(),{root,repo,base,git}=fixture;
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 git(repo,'remote','add','origin','../remote-fixture');
 git(repo,'config','branch.main.remote','origin');
 git(repo,'config','branch.main.merge','refs/heads/main');
 git(repo,'commit','--allow-empty','-m','First target advance');
 const previous=git(repo,'rev-parse','HEAD');
 git(repo,'commit','--allow-empty','-m','Second target advance');
 const head=git(repo,'rev-parse','HEAD');
 git(repo,'update-ref','refs/remotes/origin/main',previous);
 git(repo,'branch','alias',head);
 const unrelated=git(repo,'commit-tree','HEAD^{tree}','-m','Unrelated commit');
 const run=(command:string)=>strictCall(fixture,'exec_command',{command});
 assert.match(run('git merge origin/main'),/deny/,'the tracking ref is behind the target');
 git(repo,'branch','origin/main',head);
 assert.match(run('git merge origin/main'),/deny/,'the short name resolves to a local branch while the tracking ref is stale');
 assert.match(run('git rebase refs/remotes/origin/main'),/deny/,'the qualified tracking ref is stale');
 git(repo,'update-ref','refs/remotes/origin/main',head);
 assert.match(run('git rebase origin/main'),/deny/,'the short name still resolves to a local branch at the same commit');
 assert.equal(run('git rebase refs/remotes/origin/main'),'','the qualified tracking ref resolves to the current target');
 git(repo,'symbolic-ref','refs/heads/origin/main','refs/remotes/origin/main');
 assert.match(run('git merge origin/main'),/deny/,'a symbolic local branch still shadows the tracking ref');
 git(repo,'symbolic-ref','--delete','refs/heads/origin/main');
 git(repo,'update-ref','refs/remotes/other/main',head);
 assert.match(run('git merge remotes/other/main'),/deny/,'another remote does not qualify at the same commit');
 git(repo,'tag','main',head);
 assert.match(run('git rebase main'),/deny/,'the short name resolves to a tag ahead of the local target branch');
 git(repo,'symbolic-ref','refs/tags/main','refs/heads/main');
 assert.match(run('git rebase main'),/deny/,'a symbolic tag still shadows the local target branch');
 git(repo,'symbolic-ref','--delete','refs/tags/main');
 for(const operation of ['merge','rebase']){
  for(const target of [base,head,'main','refs/heads/main','origin/main','refs/remotes/origin/main'])
   assert.equal(run(`git ${operation} ${target}`),'',`${operation} ${target}`);
  for(const target of [previous,unrelated,'alias','main~0',head.slice(0,12)])
   assert.match(run(`git ${operation} ${target}`),/deny/,`${operation} ${target}`);
 }
});

test('a repair reads the target it has to merge, and no commit outside it',t=>{
 const {root,repo,base,branch,cwd,policy,git}=developerWorktree();
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 git(cwd,'commit','-m','candidate');
 writeFileSync(join(repo,'README.md'),'delivered meanwhile\n');
 git(repo,'commit','-a','-m','Target advance');
 const head=git(repo,'rev-parse','HEAD');
 const unrelated=git(repo,'commit-tree','HEAD^{tree}','-p','HEAD','-m','Undelivered work');
 git(repo,'branch','other-ticket',unrelated);
 const change=readMvpHookPolicy(policy),bound={...change,git:{...change.git!,branch,base,target:'main'}};
 const evaluate=(command:string,[cli,,shape]:typeof nativeShells[number]=nativeShells[0])=>evaluateMvpHook(bound,cli,shape(cwd,command),policy);
 const take=(target:string)=>`git show ${target}:README.md > README.md`;
 for(const shell of nativeShells){
  const result=evaluate(take(head),shell);
  assert.equal(result.allowed,true,`${shell[1]}: ${result.reason??''}`);
  assert.equal(evaluate(take(unrelated),shell).allowed,false,shell[1]);
 }
 for(const command of [take('main'),take('refs/heads/main'),`git restore --source=${head} -- README.md`]){
  const result=evaluate(command);
  assert.equal(result.allowed,true,`${command}: ${result.reason??''}`);
 }
 assert.match(evaluate(take('other-ticket')).reason??'',/current target branch/);
 // The Runner merges a lead ticket's head into a contribution and leaves the conflict to the Developer.
 writeFileSync(join(repo,'README.md'),'lead ticket\n');git(repo,'commit','-a','-m','Lead ticket');
 const lead=git(repo,'rev-parse','HEAD');git(repo,'reset','--hard',head);
 const read=(target:string)=>evaluate(take(target)).allowed;
 assert.equal(read(lead),false,'the lead is no part of this ticket before the merge');
 assert.throws(()=>git(cwd,'merge',lead),/conflict|failed/i);
 assert.equal(read(lead),true,'the merge in conflict names it');
 assert.equal(read('MERGE_HEAD'),true);
 assert.equal(read(unrelated),false);
});

// #1465: a goal that delivers to a feature branch could not bring in main, and a later request could not use its earlier commit.
test('a ticket brings in the branch its delivery branch goes to and the earlier work on it, and nothing else',t=>{
 const {root,repo,base,branch,cwd,policy,git}=developerWorktree();
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 git(cwd,'commit','-m','candidate');
 git(repo,'branch','feature/export',base);
 const commit=(message:string)=>{git(repo,'commit','--allow-empty','-m',message);return git(repo,'rev-parse','HEAD');};
 const left=commit('Earlier try');git(repo,'branch','factory/earlier');git(repo,'reset','--hard',base);
 const other=commit('Another ticket');git(repo,'branch','factory/other');git(repo,'reset','--hard',base);
 const main=commit('Main advance');
 const change=readMvpHookPolicy(policy),feature={...change.git!,branch,base,target:'feature/export'};
 const evaluate=(binding:typeof feature,command:string,[cli,,shape]:typeof nativeShells[number]=nativeShells[0])=>
  evaluateMvpHook({...change,git:binding},cli,shape(cwd,command),policy);
 const bound={...feature,integration:'main',earlier:[left]};
 const uses=(commit:string)=>[`git merge --no-ff --no-commit ${commit}`,`git merge --no-ff -m "Bring it in" ${commit}`,`git diff --output=earlier.patch ${base} ${commit} -- .`];
 for(const shell of nativeShells)for(const command of [...uses('main'),...uses(main),...uses(left),...uses(left.slice(0,7)),...uses('feature/export')]){
  const result=evaluate(bound,command,shell);
  assert.equal(result.allowed,true,`${shell[1]} ${command}: ${result.reason??''}`);
 }
 for(const command of ['main',left,left.slice(0,7)].flatMap(uses)){
  const result=evaluate(feature,command);
  assert.equal(result.allowed,false,command);
  assert.equal(result.revision,true,'the refusal is about commits, so the owner can answer it: '+command);
 }
 for(const command of [other,other.slice(0,7),'factory/other'].flatMap(uses))assert.equal(evaluate(bound,command).allowed,false,command);
 // A rebase onto another commit than the target's would rewrite the delivery branch.
 for(const command of [left,main,'main'])assert.equal(evaluate(bound,`git rebase ${command}`).allowed,false,command);
 assert.equal(evaluate(bound,'git rebase feature/export').allowed,true);
 // A message takes one word, so a second option cannot hide a commit.
 for(const command of [`git merge -m -m ${other} ${base}`,'git merge --no-edit -m -m factory/other main','git merge -m --message factory/other main'])
  assert.equal(evaluate(bound,command).allowed,false,command);
 // A name that looks like the first digits is the commit that Git takes it for.
 git(repo,'branch',left.slice(0,8),other);
 assert.equal(evaluate(bound,`git merge ${left.slice(0,8)}`).allowed,false);
 assert.equal(evaluate(bound,'git push --force origin main').revision,undefined,'another refusal stays what it was');
});

test('change-mode Git keeps write and read boundaries for every command in a chain',()=>{
 const {root,repo,cwd,policy,git}=developerWorktree(),change=readMvpHookPolicy(policy);
 for(const command of [
  `git -C '${repo}' commit -m "outside"`, `git --git-dir='${join(repo,'.git')}' status`,
  'git -c core.hooksPath=../hooks commit -m "outside"','git hook run pre-commit',
  'git add .git','git add ../repo/README.md','git diff --no-index README.md ../repo/README.md',
  'git diff --output=../repo/output','git diff -- README.md ../repo/README.md','git diff ../repo/README.md','git show HEAD:../repo/README.md',
  'git commit -q -F ../repo/README.md','git commit -q -m "$(cat ../repo/README.md)"',
  'git commit -q -m "own"; cat ../repo/private.txt','git status --short && git add ../repo/README.md',
  'git restore --source=HEAD -- ../repo/README.md','git checkout main','git switch main','git branch -D main',
  // The optional upstream diagnosing-bugs examples launch arbitrary programs.
  'git bisect run node --test','bash hitl-loop.template.sh',
 ])for(const [provider,tool,payload] of nativeShells){
  const result=evaluateMvpHook(change,provider,payload(cwd,command),policy);
  assert.equal(result.allowed,false,`${tool} ${command}`);
 }
 for(const [provider,tool,payload] of nativeShells){
  for(const mode of ['review','answer'] as const)
   assert.equal(evaluateMvpHook({...change,mode},provider,payload(cwd,'git add README.md; git commit -m "own"'),policy).allowed,false,tool);
  const limited={...change,allowedPaths:['other.txt']};
  assert.equal(evaluateMvpHook(limited,provider,payload(cwd,'git add README.md'),policy).allowed,false,tool);
  assert.equal(evaluateMvpHook(limited,provider,payload(cwd,'git commit -m "own"'),policy).allowed,false,tool);
  assert.equal(evaluateMvpHook(change,provider,payload(cwd,'cat ../repo/README.md'),policy).allowed,true,tool);
  assert.equal(evaluateMvpHook(change,provider,payload(cwd,'git commit -q -m "own"; cat ../repo/README.md'),policy).allowed,true,tool);
  assert.equal(evaluateMvpHook(change,provider,payload(cwd,'cat ../repo/.git/config'),policy).allowed,false,tool);
 }
 writeFileSync(join(repo,'README.md'),'outside draft\n');git(repo,'stash','push','-m','outside fixture');
 for(const [provider,tool,payload] of nativeShells)
  assert.equal(evaluateMvpHook(change,provider,payload(cwd,'git stash pop'),policy).allowed,false,tool);
 const preCommit=join(repo,'.git','hooks','pre-commit');
 writeFileSync(preCommit,'#!/bin/sh\nexit 0\n');
 for(const [provider,tool,payload] of nativeShells)
  assert.equal(evaluateMvpHook(change,provider,payload(cwd,'git commit -m "own"'),policy).allowed,false,tool);
 unlinkSync(preCommit);
 const custom=join(root,'custom-hooks');mkdirSync(custom);writeFileSync(join(custom,'pre-commit'),'#!/bin/sh\nexit 0\n');
 git(repo,'config','core.hooksPath',custom);
 for(const [provider,tool,payload] of nativeShells)
  assert.equal(evaluateMvpHook(change,provider,payload(cwd,'git commit -m "own"'),policy).allowed,false,tool);
});

test('a worker cannot push, in any role or spelling (GLOBAL-009)',()=>{
 const {cwd,policy}=developerWorktree(),change=readMvpHookPolicy(policy);
 for(const mode of ['change','review','answer'] as const)for(const command of [
  'git push','git push origin HEAD:main','git push --force origin main',`git -C '${cwd}' push origin main`,'git status --short && git push origin main',
  'time git push origin main','(git push)','env A=b git push','if true; then git push; fi',"bash -c 'git push'",'nohup git push','xargs git push','git send-pack origin HEAD:main',
  'git update-ref refs/heads/main HEAD','git fetch . HEAD:main','gh api -X PUT repos/a/b/pulls/1/merge','gh api repos/a/b/issues -f title=x','gh repo delete a/b --yes',
  'az devops invoke --http-method DELETE','az repos pr update --id 1 --status completed','yarn npm publish','cargo publish','docker push a/b','env -u X git push','sudo -u bob git push','git subtree push --prefix a origin main',"bash <<'EOF'\ngit push\nEOF","# don't forget\ngit push origin main\necho 'done'",'xargs -I % git push','bash -lc "cd a && git push"',
 ])for(const [provider,tool,payload] of nativeShells)
  assert.equal(evaluateMvpHook({...change,mode},provider,payload(cwd,command),policy).allowed,false,`${mode} ${tool} ${command}`);
});

test('a worker cannot run Crucible as the owner, and what only names or reads such a command passes',()=>{
 const {cwd,policy}=developerWorktree(),change=readMvpHookPolicy(policy);
 const allowed=(mode:'change'|'review'|'answer',command:string)=>nativeShells.map(([provider,,payload])=>evaluateMvpHook({...change,mode},provider,payload(cwd,command),policy).allowed);
 for(const mode of ['change','review','answer'] as const){
  for(const command of ['crucible superagent permissions boss --grant owner','crucible land g1','crucible superagent answer 1 a.json','time crucible cancel g1','crucible dashboard --no-open','crucible setup budget --day 9',
   'herdr-factory land g1','npx crucible land g1','crucible env check test --yes','crucible doctor --fix','crucible setup status --verify-checks','crucible --state s land g1',
   'crucible setup checks add lint -- eslint --version','crucible superagent install b --tool claude --launcher auto -- -h'])
   assert.ok(allowed(mode,command).every(value=>!value),`${mode} ${command}`);
 }
 for(const command of ["grep -rn 'git push' docs",'rg "gh pr merge" src','git log --grep push','git fetch origin main:refs/remotes/origin/main','gh pr view 1','gh api repos/a/b/pulls','az repos pr list',
  'crucible status','crucible superagent list','ls push','git symbolic-ref HEAD',"git commit -m 'never git push here'","cat > a.md <<'EOF'\ngit push origin main\nEOF",'npm publish --dry-run',
  "grep -c 'git push' a.md",'rg -c "npm publish" .','git commit -m "Refuse \\`git push origin main\\` here"',"cat > a.md <<\\EOF\ngit push\nEOF","cat > a.md <<'END-DOC'\ngit push\nEND-DOC",
  "Set-Content a.md @'\nit's git push\n'@",'gh pr -R a/b view 1',"gh api graphql -f query='{viewer{login}}'",'gh repo clone a/b','gh project item-list 3',
  "bash -lc \"rg 'git push|gh pr merge' src\"",'crucible env check test','crucible doctor --json','crucible config --json','crucible watch list','crucible land --help','crucible --state s status'])
  assert.equal(outwardCommand(command),undefined,command);
 // A long text stays quick: a pattern that looks back over it takes minutes.
 const start=Date.now();
 for(const part of ['a << b;\n',"x @'\n",'"\\`','sh -a '])outwardCommand(part.repeat(200_000));
 assert.ok(Date.now()-start<30_000);
});

test('Codex entrypoint emits a native pre-tool denial for a forbidden patch',()=>{
 const run=call('codex',{hook_event_name:'PreToolUse',tool_name:'apply_patch',
  tool_input:{patch:'*** Begin Patch\n*** Add File: forbidden.txt\n+data\n*** End Patch'}});
 assert.equal(run.status,0,run.diagnostic);
 assert.equal(JSON.parse(run.stdout).hookSpecificOutput.permissionDecision,'deny');
});

test('usage receipt counts admitted graph calls and shell reads across native hook payloads',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-usage-')),hookPolicy=join(root,'policy.json'),project=codebaseMemoryProjectId(root);
 mkdirSync(join(root,'src'));writeFileSync(join(root,'src','example.ts'),'fixture');
 writeFileSync(hookPolicy,JSON.stringify({...invocation,cwd:root,codebaseMemory:{server:CODEBASE_MEMORY_SERVER,project,workspace:root,
  executable:join(root,'cbm.exe'),cache:join(root,'cache'),runtime:join(root,'runtime'),providerArgs:['--bound']}}));
 const send=(provider:string,payload:unknown)=>{
  const child=launchFixtureSync(process.execPath,[cli,provider,hookPolicy],{input:JSON.stringify(payload)});
  assert.equal(child.status,0,child.diagnostic);return child.stdout;
 };
 const graph={hook_event_name:'PreToolUse',tool_name:'mcp__'+CODEBASE_MEMORY_SERVER+'__search_graph'};
 assert.equal(send('codex',{...graph,tool_input:{project}}),'');
 assert.equal(send('codex',{...graph,tool_input:{project:'elsewhere'}}),'');
 assert.equal(send('codex',{hook_event_name:'PreToolUse',tool_name:'Bash',tool_input:{command:'rg Example src; cat src/example.ts'}}),'');
 assert.equal(send('copilot',{toolName:'powershell',toolArgs:JSON.stringify({command:'Get-Content src/example.ts'})}),'');
 assert.equal(send('claude',{hook_event_name:'PreToolUse',tool_name:'Read',tool_input:{file_path:'src/example.ts'}}),'');
 assert.equal(send('codex',{hook_event_name:'PreToolUse',tool_name:'Bash',tool_input:{command:'git status --short'}}),'');
 assert.deepEqual(readCodebaseMemoryUsage(root),{graphCalls:2,shellReads:2,nativeReads:1,graphToShellRatio:1,graphRejected:1},'a graph call outside its project is admitted and counted');
});

test('session hooks report the recorded index when upstream cannot supply context',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-session-graph-')),workspace=join(root,'work'),guard=join(root,'mvp-guard');
 mkdirSync(guard);mkdirSync(workspace);
 const hookPolicy=join(guard,'policy.json'),project=codebaseMemoryProjectId(workspace);
 writeFileSync(hookPolicy,JSON.stringify({...invocation,cwd:workspace,codebaseMemory:{server:CODEBASE_MEMORY_SERVER,project,workspace,
  executable:join(root,'missing-cbm.exe'),cache:join(root,'cache'),runtime:join(root,'runtime'),providerArgs:['--bound']}}));
 writeFileSync(join(root,'codebase-memory-index.json'),JSON.stringify({status:'indexed',project,workspace}));
 for(const provider of ['codex','claude','copilot']){
  const launch=(cwd:string)=>launchFixtureSync(process.execPath,[cli,provider,hookPolicy,...(provider==='copilot'?['SessionStart']:[])],
   {input:JSON.stringify({cwd,...(provider==='copilot'?{}:{hook_event_name:'SessionStart'})})});
  const started=launch(workspace);assert.equal(started.status,0,started.diagnostic);
  const context=JSON.parse(started.stdout);
  assert.match(provider==='copilot'?context.additionalContext:context.hookSpecificOutput.additionalContext,new RegExp(project));
  const wrongRoot=launch(root);assert.equal(wrongRoot.status,0,wrongRoot.diagnostic);assert.equal(wrongRoot.stdout,'');
 }
});

test('Copilot entrypoint emits a native pre-tool denial but permits reads',()=>{
 const denied=call('copilot',{toolName:'edit',toolArgs:JSON.stringify({path:'forbidden.txt'})});
 assert.equal(denied.status,0,denied.diagnostic);
 assert.equal(JSON.parse(denied.stdout).permissionDecision,'deny');
 const allowed=call('copilot',{toolName:'view',toolArgs:{path:'README.md'}});
 assert.equal(allowed.status,0,allowed.diagnostic);
 assert.equal(allowed.stdout.trim(),'');
});

test('missing and damaged input is denied rather than silently accepted',()=>{
 const run=launchFixtureSync(process.execPath,[cli,'codex',policy],{input:'not json'});
 assert.equal(run.status,0,run.diagnostic);
 assert.equal(JSON.parse(run.stdout).hookSpecificOutput.permissionDecision,'deny');
});

test('native raw patch CLI allows developer edits but denies review and locked paths',()=>{
 const patch='*** Begin Patch\n*** Add File: allowed.txt\n+data\n*** End Patch';
 try{
  for(const mode of ['change','review','answer'] as const){
   writeFileSync(policy,JSON.stringify({...invocation,mode}));
   const run=call('copilot',{toolName:'apply_patch',toolArgs:patch});
   assert.equal(run.status,0,run.diagnostic);
   if(mode==='change')assert.equal(run.stdout.trim(),'');
   else assert.equal(JSON.parse(run.stdout).permissionDecision,'deny');
  }
  writeFileSync(policy,JSON.stringify({...invocation,mode:'change',allowedPaths:['other.txt']}));
  assert.equal(JSON.parse(call('copilot',{toolName:'apply_patch',toolArgs:patch}).stdout).permissionDecision,'deny');
  writeFileSync(policy,JSON.stringify({...invocation,mode:'change'}));
  for(const toolArgs of ['not a patch','*** Begin Patch\n*** End Patch',{patch:42}]){
   assert.equal(JSON.parse(call('copilot',{toolName:'apply_patch',toolArgs}).stdout).permissionDecision,'deny');
  }
 }finally{writeFileSync(policy,JSON.stringify(invocation));}
});

test('native command patch envelopes preserve allowed writes and non-mutating role decisions through stdin',()=>{
 const patch='*** Begin Patch\n*** Add File: allowed.txt\n+probe\n*** End Patch';
 try{
  for(const mode of ['change','review','answer'] as const){
   writeFileSync(policy,JSON.stringify({...invocation,mode,allowedPaths:['allowed.txt']}));
   const run=call('codex',{hook_event_name:'PreToolUse',tool_name:'apply_patch',tool_input:{command:patch}});
   assert.equal(run.status,0,run.diagnostic);
   if(mode==='change')assert.equal(run.stdout.trim(),'');
   else{const denied=JSON.parse(run.stdout).hookSpecificOutput;assert.equal(denied.permissionDecision,'deny');assert.doesNotMatch(denied.permissionDecisionReason,/cannot be classified/);}
  }
 }finally{writeFileSync(policy,JSON.stringify(invocation));}
});

test('a denied file operation names the route that works (#922)',()=>{
 const fixture=developerWorktree();
 const denial=(command:string)=>{
  const output=strictCall(fixture,'exec_command',{cmd:command});
  return output.startsWith('would deny')?output:output&&String(JSON.parse(output).hookSpecificOutput?.permissionDecisionReason);
 };
 // The Developer deletes a scratch file it wrote: a plain worktree file is admitted, nothing else is.
 writeFileSync(join(fixture.cwd,'red-probe.test.mjs'),'// scratch');
 assert.equal(denial('rm red-probe.test.mjs'),'');
 // Windows paths need unambiguous quoting (backslashes); a quoted absolute worktree path is admitted on every platform.
 assert.equal(denial(`rm '${join(fixture.cwd,'red-probe.test.mjs')}'`),'');
 for(const command of ['rm ../repo/private.txt','rm *.mjs','rm -r .','rm .git/HEAD'])
  assert.match(denial(command),/Read target|Read scope|write target/i,command);
 const mv=denial("mv 'new file.txt' moved.txt");
 assert.match(mv,/file edit tool/);
 assert.doesNotMatch(mv,/Write or Edit tool|Grep or Glob/);
 assert.match(mv,/rm <file>/);
});

test('rm and Remove-Item admit only literal plain worktree files, not links, directories or option forms (#922)',()=>{
 const fixture=developerWorktree(),{cwd,root}=fixture;
 const denial=(command:string,tool='exec_command')=>{
  const output=tool==='exec_command'?strictCall(fixture,tool,{cmd:command}):strictCall(fixture,tool,{command},'claude');
  return output.startsWith('would deny')?output:output&&String(JSON.parse(output).hookSpecificOutput?.permissionDecisionReason);
 };
 const outside=join(root,'outside');
 mkdirSync(outside);writeFileSync(join(outside,'victim.txt'),'keep');
 mkdirSync(join(cwd,'real-dir'));writeFileSync(join(cwd,'real-dir','inner.txt'),'x');
 mkdirSync(join(cwd,'empty-dir'));
 symlinkSync(join(outside,'victim.txt'),join(cwd,'link-out.txt'));
 symlinkSync(outside,join(cwd,'link-outside-dir'),'dir');
 symlinkSync(join(cwd,'real-dir'),join(cwd,'link-in-dir'),'dir');
 for(const name of ['a.txt','b.txt','x','-x'])writeFileSync(join(cwd,name),'s');
 for(const command of ['rm link-out.txt','rm link-outside-dir/victim.txt','rm link-in-dir','rm link-outside-dir','rm empty-dir','rm real-dir','rm -d empty-dir'])
  assert.notEqual(denial(command),'',command);
 assert.ok(existsSync(join(outside,'victim.txt')));
 for(const command of ['rm -- x','rm -fr a.txt','rm -f -- x','rm --force a.txt'])assert.notEqual(denial(command),'',command);
 for(const command of ['Remove-Item -Path:x','Remove-Item -LiteralPath a.txt -LiteralPath b.txt','Remove-Item -Path a.txt -Path b.txt',
  'del /s a.txt','del /q a.txt','Remove-Item -Recurse empty-dir'])
  assert.notEqual(denial(command,'PowerShell'),'',command);
 // Several literal files are admitted together.
 assert.equal(denial('rm a.txt b.txt'),'');
});

test('an rm of package.json counts as a package-file write (#922)',()=>{
 const fixture=developerWorktree();
 writeFileSync(join(fixture.cwd,'package.json'),JSON.stringify({scripts:{test:'node --test'}}));
 const command='rm package.json; npm test';
 assert.equal(observeCall(fixture,'exec_command',{cmd:command}),'');
 assert.match(strictCall(fixture,'exec_command',{cmd:command}),/deny/);
 const events=readFileSync(join(fixture.directory,'mvp-guard','events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.ok(events.some(event=>event.observed&&event.reason.includes('earlier package file writes')));
});

// Agents are given the compiled guard whenever the build matches the source. A coverage run keeps everything else on the source.
test('the compiled guard decides like the source',{skip:existsSync(compiledGuard)?false:'npm run build has not run'},()=>{
 const fixture=developerWorktree();
 try{
  const decide=(program:string,command:string)=>{
   const run=launchFixtureSync(process.execPath,[program,'claude',fixture.policy],{cwd:fixture.cwd,
    input:JSON.stringify({cwd:fixture.cwd,hook_event_name:'PreToolUse',tool_name:'Bash',tool_input:{command}})});
   assert.ifError(run.error);assert.equal(run.status,0,run.diagnostic);
   return run.stdout.trim()?JSON.parse(run.stdout).hookSpecificOutput.permissionDecision as string:undefined;
  };
  for(const [command,decision] of [['git status',undefined],['git push origin main','deny'],[fixture.check,undefined]] as const)
   assert.deepEqual([cli,compiledGuard].map(program=>decide(program,command)),[decision,decision],command+'. If the guard changed, run npm run build first.');
 }finally{rmSync(fixture.root,{recursive:true,force:true});}
});
