import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,mkdtempSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {executeFixtureSync,launchFixtureSync} from './fixture-process.ts';
import {fileURLToPath} from 'node:url';
import {captureInstructions} from '../src/engineering-skills.ts';
import type {MvpHookPolicy} from '../src/mvp-hook.ts';
import {CODEBASE_MEMORY_SERVER,codebaseMemoryProjectId} from '../src/codebase-memory.ts';
import {readCodebaseMemoryUsage} from '../src/codebase-memory-usage.ts';
import {prepareMvpHooks} from '../src/mvp-native-hooks.ts';
import {evaluateMvpHook,readMvpHookPolicy} from '../src/mvp-hook.ts';
import {serializedCheckShell} from '../src/serialized-check.ts';
import {evidenceReadCommand,recoveryReaderBinding} from '../src/recovery-evidence.ts';
import {blockedByMvpGuard} from '../src/mvp-guard-denial.ts';
import {isGuardCommand} from '../src/guard-command-corpus.ts';

process.env.CRUCIBLE_READ_GUARD='enforce';

const directory=mkdtempSync(join(tmpdir(),'hf-hook-cli-')),snapshot=captureInstructions(directory),policy=join(directory,'policy.json');
const invocation:MvpHookPolicy={version:1,invocation:'cli-test',mode:'review',cwd:directory,snapshot,allowedPaths:null};
writeFileSync(policy,JSON.stringify(invocation));
writeFileSync(join(directory,'README.md'),'fixture');
const cli=fileURLToPath(new URL('../src/mvp-hook-cli.ts',import.meta.url));
const call=(provider:string,input:unknown)=>launchFixtureSync(process.execPath,[cli,provider,policy],{
 input:JSON.stringify(input)});

const nativeShells=[
 ['claude','PowerShell', (cwd:string,command:string)=>({cwd,hook_event_name:'PreToolUse',tool_name:'PowerShell',tool_input:{command}})],
 ['claude','Bash', (cwd:string,command:string)=>({cwd,hook_event_name:'PreToolUse',tool_name:'Bash',tool_input:{command}})],
 ['copilot','powershell', (cwd:string,command:string)=>({cwd,toolName:'powershell',toolArgs:JSON.stringify({command})})],
 ['codex','exec_command', (cwd:string,cmd:string)=>({cwd,hook_event_name:'PreToolUse',tool_name:'exec_command',tool_input:{cmd}})],
] as const;

test('the release corpus replays change, review and answer calls through the native hook CLI',()=>{
 const fixture=developerWorktree();
 const corpus=JSON.parse(readFileSync(new URL('./fixtures/guard-commands.json',import.meta.url),'utf8')) as
  {mode:MvpHookPolicy['mode'];command:string;cwd:string;tool?:string}[];
 assert.deepEqual(new Set(corpus.map(row=>row.mode)),new Set(['change','review','answer']));
 const privateCorpus=process.env.CRUCIBLE_GUARD_CORPUS;
 if(privateCorpus){
  const rows:unknown[]=JSON.parse(readFileSync(privateCorpus,'utf8'));
  assert.ok(rows.every(isGuardCommand));
  corpus.push(...rows);
 }
 const change=readMvpHookPolicy(fixture.policy);
 const refusals=[];
 for(const {mode,command,cwd,tool:only} of corpus){
  writeFileSync(fixture.policy,JSON.stringify({...change,mode,codeOnlyReview:mode==='review'}));
  for(const [provider,tool,payload] of nativeShells.filter(([,tool])=>!only||only===tool)){
   const run=launchFixtureSync(process.execPath,[cli,provider,fixture.policy],{cwd:fixture.cwd,
    input:JSON.stringify(payload(join(fixture.cwd,cwd),command))});
   assert.ifError(run.error);assert.equal(run.status,0,run.diagnostic);
   if(run.stdout.trim())refusals.push({mode,tool,command,decision:JSON.parse(run.stdout)});
  }
 }
 assert.deepEqual(refusals,[]);
});

test('extraction retains Git tool syntax and strips project literals from the private corpus',()=>{
 const fixture=developerWorktree();
 writeFileSync(join(fixture.cwd,'private customer.txt'),'fixture');
 const command='git add "private customer.txt"; git commit -q -m "Customer name; ticket #42"';
 assert.equal(observeCall(fixture,'exec_command',{cmd:command}), '');
 const output=join(fixture.root,'guard-corpus.json');
 executeFixtureSync(process.execPath,[fileURLToPath(new URL('../scripts/extract-guard-commands.mjs',import.meta.url)),
  fixture.directory,output]);
 assert.deepEqual(JSON.parse(readFileSync(output,'utf8')),[{mode:'change',cwd:'.',tool:'exec_command',
  command:'git add "new file.txt" ; git commit -q -m "Finish assignment; keep checks green"'}]);
});

const diffReads=['git diff','git diff --cached','git diff --stat','git diff --cached --stat','git show HEAD','git log -p','git log --patch'];

function developerWorktree(role:'developer'|'verifier'='developer'){
 const root=mkdtempSync(join(tmpdir(),'hf-change-hook-')),repo=join(root,'repo'),cwd=join(root,'worktree');
 const branch='factory/developer';
 mkdirSync(repo);
 const git=(cwd:string,...args:string[])=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true}).trim();
 git(repo,'init','-b','main');git(repo,'config','user.name','Fixture');git(repo,'config','user.email','fixture@example.invalid');
 writeFileSync(join(repo,'README.md'),'base\n');git(repo,'add','README.md');git(repo,'commit','-m','base');
 writeFileSync(join(repo,'private.txt'),'ungranted fixture\n');
 const base=git(repo,'rev-parse','HEAD');
 git(repo,'worktree','add','-b',branch,cwd,base);
 writeFileSync(join(cwd,'README.md'),'candidate\n');writeFileSync(join(cwd,'new file.txt'),'fixture\n');
 git(cwd,'add','README.md','new file.txt');
 const check=serializedCheckShell(cwd,{executable:process.execPath,args:['--test']});
 const reader=recoveryReaderBinding(join(root,'manifest.json'),'fixture');
 const directory=join(root,role),id=role+'-fixture',agent={role,name:role};
 const prepared=prepareMvpHooks({id,cwd,directory,executable:process.execPath,args:[],
  agent,nativeCopilot:role==='verifier',instructions:snapshot,mvpMode:'change',mvpGit:{branch,base},
  mvpChecks:[check],mvpEvidenceReader:reader,mvpReadSources:{files:[join(repo,'README.md')]}})!;
 return {root,repo,cwd,branch,base,policy:prepared.policy,git,check,evidence:evidenceReadCommand(reader,{id:'assignment'}),
  id,directory,agent,executable:process.execPath,args:[]};
}

function observeCall(fixture:ReturnType<typeof developerWorktree>,tool_name:string,tool_input:object,provider='codex',enforce=false){
 const {CRUCIBLE_READ_GUARD:_,...env}=process.env;
 if(enforce)env.CRUCIBLE_READ_GUARD='enforce';
 const run=launchFixtureSync(process.execPath,[cli,provider,fixture.policy],{cwd:fixture.cwd,
  input:JSON.stringify({cwd:fixture.cwd,hook_event_name:'PreToolUse',tool_name,tool_input}),env});
 assert.ifError(run.error);assert.equal(run.status,0,run.diagnostic);
 return run.stdout.trim();
}

for(const role of ['developer','verifier'] as const)test(`the ${role} CLI admits and records all seven incident calls by default`,()=>{
 const fixture=developerWorktree(role),{root,cwd,policy,directory}=fixture;
 for(const [folder,file] of [['bin','ledger.js'],['test','cli.test.js']] as const){
  mkdirSync(join(cwd,folder));writeFileSync(join(cwd,folder,file),'// fixture');
 }
 writeFileSync(join(cwd,'package.json'),'{}');
 writeFileSync(policy,JSON.stringify({...readMvpHookPolicy(policy),codebaseMemory:{server:CODEBASE_MEMORY_SERVER,
  project:codebaseMemoryProjectId(cwd),workspace:cwd,executable:join(root,'cbm.exe'),cache:join(root,'cache'),
  runtime:join(root,'runtime'),providerArgs:['--bound']}}));
 const scheduler=['C:\\Program Files\\nodejs\\node.exe',join(root,'install','src','serialized-check-cli.ts'),cwd,'npm','test'];
 const shellCommands=[
  "Get-Content 'bin/ledger.js' | Select-Object -First 260; Get-Content 'test/cli.test.js' | Select-Object -First 300; git status --short; Get-Content 'package.json'",
  "Get-Content 'test/cli.test.js' | Select-Object -Skip 375 -First 38; Get-Content 'package.json' -TotalCount 80",
  "$x = Get-Content 'test/cli.test.js'; $x[380..402]",
  'node --test test/cli.test.js',
  ...["'",'"'].map(quote=>'& '+scheduler.map(arg=>quote+arg+quote).join(' ')),
 ];
 const graph=`mcp__${CODEBASE_MEMORY_SERVER}__search_graph`;
 const commands=[graph,...shellCommands],tools=[graph,...shellCommands.map(()=>'exec_command')];
 const responses=[observeCall(fixture,graph,{name_pattern:'ledger'}),
  ...shellCommands.map(cmd=>observeCall(fixture,'exec_command',{cmd}))];
 assert.deepEqual(responses.filter(Boolean),[]);
 const events=readFileSync(join(directory,'mvp-guard','events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(events.map(event=>event.command),commands);
 assert.deepEqual(events.map(event=>event.tool),tools);
 for(const event of events){
  assert.equal(event.observed,true);assert.equal(event.role,role);
  assert.ok(Number.isFinite(Date.parse(event.at)));assert.ok(event.rule);assert.ok(event.reason);
  assert.equal(blockedByMvpGuard(fixture,{command:event.command,at:event.at}),undefined);
 }
 assert.deepEqual(events.map(event=>event.reason),[
  'codebase_memory_read_arguments_unbound',
  'Read scope requires a known pipeline reader',
  'Read scope requires a known pipeline reader',
  'Read scope requires literal shell arguments without expansion, redirection or multiline scripts',
  'Read scope requires an allow-listed read command. "node" has no proven file targets',
  'Read scope requires separate shell arguments with balanced quotes',
  'Read scope requires separate shell arguments with balanced quotes',
 ]);
});

test('observe mode still enforces a configured Git hook and protected write destinations',()=>{
 const fixture=developerWorktree(),{cwd,git,repo}=fixture;
 git(cwd,'config','hook.fixture-lint.command','exit 0');
 git(cwd,'config','hook.fixture-lint.event','pre-commit');
 assert.match(observeCall(fixture,'exec_command',{cmd:'git commit -m "Candidate"'}),/Git write without active hooks/);
 assert.match(observeCall(fixture,'exec_command',{cmd:'Set-Content ../repo/README.md changed'}),/deny/);
 assert.match(observeCall(fixture,'exec_command',{cmd:"[IO.File]::WriteAllText('../repo/README.md','changed')"}),/deny/);
 assert.match(observeCall(fixture,'exec_command',{cmd:'$x > ../repo/README.md'}),/deny/);
 assert.match(observeCall(fixture,'exec_command',{cmd:'cd ../repo; git add README.md'}),/deny/);
 assert.match(observeCall(fixture,'exec_command',{cmd:'Get-Content README.md | Select-Object -First 1; git add ../repo/README.md'}),/deny/);
 for(const tool of ['delete_project','index_repository']){
  assert.match(observeCall(fixture,`mcp__${CODEBASE_MEMORY_SERVER}__${tool}`,{}),/deny/);
 }
 const patch=`*** Begin Patch\n*** Add File: ${join(repo,'outside.txt')}\n+fixture\n*** End Patch`;
 assert.match(observeCall(fixture,'apply_patch',{command:patch}),/deny/);
});

test('native read tools observe scope refusals across providers',()=>{
 const fixture=developerWorktree('verifier');
 for(const [provider,tool,argument] of [['codex','read_file','path'],['copilot','view','path'],['claude','Read','file_path']] as const){
  assert.equal(observeCall(fixture,tool,{[argument]:join(fixture.root,'outside.txt')},provider),'');
 }
 const events=readFileSync(join(fixture.directory,'mvp-guard','events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(events.map(event=>[event.provider,event.tool,event.observed]),[
  ['codex','read_file',true],['copilot','view',true],['claude','Read',true],
 ]);
});

test('the same rule records the command in observe and enforce modes',()=>{
 const fixture=developerWorktree();
 const command='Get-Content ../repo/private.txt';
 assert.equal(observeCall(fixture,'exec_command',{cmd:command}), '');
 assert.match(observeCall(fixture,'exec_command',{cmd:command},'codex',true),/deny/);
 const rows=readFileSync(join(fixture.directory,'mvp-guard','events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(rows.map(row=>[row.command,row.observed]),[[command,true],[command,false]]);
 assert.ok(rows[0].rule);
 assert.equal(rows[1].rule,rows[0].rule);
});

test('a read observation before an authorized Git write leaves the call allowed',()=>{
 const fixture=developerWorktree();
 const command='Get-Content README.md | Select-Object -First 1; git add README.md';
 assert.equal(observeCall(fixture,'exec_command',{cmd:command}),'');
 const event=JSON.parse(readFileSync(join(fixture.directory,'mvp-guard','events.jsonl'),'utf8'));
 assert.equal(event.observed,true);
 assert.equal(event.command,command);
});

// The report redacts paths and message bodies. Keep its exact tool calls, flags and chain shape with literal operands.
for(const [provider,tool,payload] of nativeShells)test(`${tool} hook CLI admits the canary Developer commands`,()=>{
 const fixture=developerWorktree();
 const one='git commit -q -m "..."';
 const two='git commit -q -m "Fix canary #27" -m "Keep checks green; preserve tracked files"';
 const commands=['git add README.md "new file.txt"','git status --short',one,two,'git diff --cached --stat',
  `git add README.md "new file.txt"; ${two}; git rev-parse HEAD`,
  `git add README.md "new file.txt" && ${two} && git rev-parse HEAD`];
 const refusals=commands.flatMap(command=>{
  const run=launchFixtureSync(process.execPath,[cli,provider,fixture.policy],{cwd:fixture.cwd,input:JSON.stringify(payload(fixture.cwd,command))});
  assert.ifError(run.error);assert.equal(run.status,0,run.diagnostic);
  return run.stdout.trim()?[{command,decision:JSON.parse(run.stdout)}]:[];
 });
 assert.deepEqual(refusals,[]);
});

test('Git for Windows installation diff settings allow all ordinary Developer diff reads',()=>{
 const {root,cwd,policy,git}=developerWorktree(),change=readMvpHookPolicy(policy);
 const system=process.env.GIT_CONFIG_SYSTEM;
 process.env.GIT_CONFIG_SYSTEM=join(root,'installation.gitconfig');
 try{
  const refusals=[];
  for(const settings of ['[diff "astextplain"]\n\ttextconv = astextplain\n','[diff]\n\texternal = fixture-diff\n']){
   writeFileSync(process.env.GIT_CONFIG_SYSTEM,settings);
   const key=settings.includes('textconv')?'diff.astextplain.textconv':'diff.external';
   assert.match(git(cwd,'config','--show-scope','--get',key),/^system\s/);
   for(const command of diffReads)for(const [provider,tool,payload] of nativeShells){
    const result=evaluateMvpHook(change,provider,payload(cwd,command),policy);
    if(!result.allowed)refusals.push({key,tool,command,reason:result.reason});
   }
  }
  assert.deepEqual(refusals,[]);
 }finally{
  if(system===undefined)delete process.env.GIT_CONFIG_SYSTEM;
  else process.env.GIT_CONFIG_SYSTEM=system;
 }
});

test('worktree attributes cannot activate an installation diff helper',()=>{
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

for(const level of ['local','worktree'] as const)test(`a commit refuses active hooks from ${level} Git configuration`,()=>{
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
 assert.match(send('codex',{...graph,tool_input:{project:'elsewhere'}}),/deny/);
 assert.equal(send('codex',{hook_event_name:'PreToolUse',tool_name:'Bash',tool_input:{command:'rg Example src; cat src/example.ts'}}),'');
 assert.equal(send('copilot',{toolName:'powershell',toolArgs:JSON.stringify({command:'Get-Content src/example.ts'})}),'');
 assert.equal(send('claude',{hook_event_name:'PreToolUse',tool_name:'Read',tool_input:{file_path:'src/example.ts'}}),'');
 assert.equal(send('codex',{hook_event_name:'PreToolUse',tool_name:'Bash',tool_input:{command:'git status --short'}}),'');
 assert.deepEqual(readCodebaseMemoryUsage(root),{graphCalls:1,shellReads:2,nativeReads:1,graphToShellRatio:0.5});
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
