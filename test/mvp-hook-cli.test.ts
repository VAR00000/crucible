import './require-harness.ts';
import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {executeFixtureSync,launchFixtureSync} from './fixture-process.ts';
import {fileURLToPath} from 'node:url';
import type {MvpHookPolicy} from '../src/guard/mvp-hook.ts';
import {CODEBASE_MEMORY_SERVER,codebaseMemoryProjectId} from '../src/memory/codebase-memory.ts';
import {readMvpHookPolicy} from '../src/guard/mvp-hook.ts';
import {evaluateMvpHook} from './read-guard-fixture.ts';
import {serializedCheckShell} from '../src/checks/serialized-check.ts';
import {blockedByMvpGuard} from '../src/guard/mvp-guard-denial.ts';
import {isGuardCommand} from '../src/guard/guard-command-corpus.ts';
import {cli,nativeShells,diffReads,developerWorktree,observeCall,strictCall} from './mvp-hook-cli-fixture.ts';

// Codex runs shell commands through PowerShell only on Windows, and the guard parses PowerShell with Windows PowerShell.
// Off Windows the guard refuses these forms, so tests that expect them admitted are Windows-only.
const powershellOnly={skip:process.platform!=='win32'&&'The guard recognizes PowerShell edit forms only on Windows'};
const psLiteral=(path:string)=>"'"+path.replace(/'/g,"''")+"'";

for(const [provider,tool,payload] of nativeShells)for(const separator of [';','&&'])
 test(`${tool} records the admitted multiline Git chain with ${separator}`,()=>{
  const fixture=developerWorktree();
  writeFileSync(join(fixture.cwd,'f'),'fixture');
  const admit=(command:string)=>{
   const run=launchFixtureSync(process.execPath,[cli,provider,fixture.policy],{cwd:fixture.cwd,
    input:JSON.stringify(payload(fixture.cwd,command))});
   assert.ifError(run.error);assert.equal(run.status,0,run.diagnostic);
   return run.stdout.trim();
  };
  const prior='git add -- README.md';
  assert.equal(admit(prior),'');
  if(separator==='&&'){
   assert.match(admit('git add -- f; git add -- ../repo/private.txt'),/deny/);
   assert.match(admit('git add -- .git'),/deny/);
  }
  const command=`git add -- f${separator==='&&'?' &&':';'} git commit -m "line1\nline2"`;
  assert.equal(admit(command),'');
  const rows=readFileSync(join(fixture.directory,'mvp-guard','admitted-commands.jsonl'),'utf8').trimEnd().split('\n');
  assert.deepEqual(rows.map(line=>JSON.parse(line).command),[prior,command]);
 });

test('the guard corpus declares decisions across native tool inputs',t=>{
 const fixture=developerWorktree();
 t.after(()=>rmSync(fixture.root,{recursive:true,force:true}));
 writeFileSync(join(fixture.cwd,'package.json'),JSON.stringify({scripts:{test:'node --test',check:'node --version','test:changed':'node --test'}}));
 fixture.git(fixture.repo,'commit','--allow-empty','-m','Later target');
 const later=fixture.git(fixture.repo,'rev-parse','HEAD');
 const rawCheck='cargo test --locked';
 const scheduled=serializedCheckShell(fixture.cwd,{executable:'cargo',args:['test','--locked']});
 type Decision='allow'|'observe'|'deny';
 const corpus=JSON.parse(readFileSync(new URL('./fixtures/guard-commands.json',import.meta.url),'utf8')) as
  {mode:MvpHookPolicy['mode']|'all';command:string;cwd:string;tool?:string;pinned?:true;windows?:true;decision:Decision}[];
 // A windows row holds a PowerShell form that Codex runs only on Windows.
 if(process.platform!=='win32')corpus.splice(0,corpus.length,...corpus.filter(row=>!row.windows));
 const privateCorpus=process.env.CRUCIBLE_GUARD_CORPUS;
 if(privateCorpus){
  const rows:unknown[]=JSON.parse(readFileSync(privateCorpus,'utf8'));
  assert.ok(rows.every(isGuardCommand));
  corpus.push(...rows.map(row=>({...row,decision:'allow' as const})));
 }
 const change=readMvpHookPolicy(fixture.policy);
 const mismatches=[];
 for(const row of corpus){
  assert.ok(['allow','observe','deny'].includes(row.decision),row.command);
  const command=row.command.replace('{base}',fixture.base).replace('{later}',later)
   .replace('{check}',scheduled).replace('{rawCheck}',rawCheck);
  const modes=row.mode==='all'?['change','review','answer'] as const:[row.mode];
  const shells=nativeShells.filter(([,tool])=>row.tool?row.tool===tool:row.mode!=='all'||tool==='exec_command');
  for(const mode of modes)for(const [provider,tool,payload] of shells){
   const policy={...change,mode,codeOnlyReview:mode==='review'?true as const:undefined,checks:[scheduled],
    git:row.pinned?{...change.git!,pinnedFiles:true as const}:change.git};
   const result=evaluateMvpHook(policy,provider,payload(join(fixture.cwd,row.cwd),command),fixture.policy);
   const actual=result.readDenial?'observe':result.allowed?'allow':'deny';
   if(actual!==row.decision)mismatches.push({mode,tool,command,expected:row.decision,actual,reason:result.reason});
  }
 }
 assert.equal(mismatches.length,0,JSON.stringify(mismatches.slice(0,20),null,2));
});

test('extraction retains Git tool syntax and strips project literals from the private corpus',()=>{
 const fixture=developerWorktree();
 writeFileSync(join(fixture.cwd,'private customer.txt'),'fixture');
 const command='git add "private customer.txt"; git commit -q -m "Customer name; ticket #42\nPrivate details"';
 assert.equal(observeCall(fixture,'exec_command',{cmd:command}), '');
 const output=join(fixture.root,'guard-corpus.json');
 executeFixtureSync(process.execPath,[fileURLToPath(new URL('../scripts/extract-guard-commands.mjs',import.meta.url)),
  fixture.directory,output]);
 assert.deepEqual(JSON.parse(readFileSync(output,'utf8')),[{mode:'change',cwd:'.',tool:'exec_command',
  command:'git add "new file.txt" ; git commit -q -m "Finish assignment; keep checks green\nKeep changes scoped"'}]);
});

for(const role of ['developer','verifier'] as const)test(`the ${role} CLI admits incident calls by default and records read scope observations`,()=>{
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
 const observed=(index:number)=>![1,2].includes(index)&&(index!==4||role==='verifier');
 assert.deepEqual(events.map(event=>event.command),commands.filter((_,index)=>observed(index)));
 assert.deepEqual(events.map(event=>event.tool),tools.filter((_,index)=>observed(index)));
 for(const event of events){
  assert.equal(event.observed,true);assert.equal(event.role,role);
  assert.ok(Number.isFinite(Date.parse(event.at)));assert.ok(event.rule);assert.ok(event.reason);
  assert.equal(blockedByMvpGuard(fixture,{command:event.command,at:event.at}),undefined);
 }
 assert.match(events[0].reason,/^codebase_memory_read_arguments_unbound: search_graph takes project "[^"]+" and only name_pattern, label, file_pattern, limit$/);
 assert.deepEqual(events.slice(1).map(event=>event.reason),[
  'Read scope requires literal shell arguments without expansion, redirection or multiline scripts',
  ...(role==='verifier'?['Project checks and tests may execute only in Developer change mode']:[]),
  'Read scope requires separate shell arguments with balanced quotes',
  'Read scope requires separate shell arguments with balanced quotes',
 ]);
});

test('the guard still enforces a configured Git hook and protected write destinations',()=>{
 const fixture=developerWorktree(),{cwd,git,repo,directory}=fixture;
 git(cwd,'config','hook.fixture-lint.command','exit 0');
 git(cwd,'config','hook.fixture-lint.event','pre-commit');
 assert.match(observeCall(fixture,'exec_command',{cmd:'git commit -m "Candidate"'}),/Git write without active hooks/);
 assert.match(observeCall(fixture,'exec_command',{cmd:'Set-Content ../repo/README.md changed'}),/deny/);
 assert.match(observeCall(fixture,'exec_command',{cmd:"[IO.File]::WriteAllText('../repo/README.md','changed')"}),/deny/);
 assert.match(observeCall(fixture,'exec_command',{cmd:'$x > ../repo/README.md'}),/deny/);
 const output='git stash show --output ../repo/output';
 assert.match(observeCall(fixture,'exec_command',{cmd:output}),/deny/);
 const events=readFileSync(join(directory,'mvp-guard','events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(events.filter(event=>event.command===output).map(event=>[event.type,event.rule,event.observed]),
  [['tool.guard_denied','WRITE_SCOPE',false]]);
 // #1465: the owner can answer a refusal that is about commits, so the record says which one it is.
 git(repo,'branch','factory/other');git(repo,'commit','--allow-empty','-m','Another ticket');
 const foreign='git merge '+git(repo,'rev-parse','HEAD');git(repo,'reset','--hard','factory/other');
 assert.match(observeCall(fixture,'exec_command',{cmd:foreign}),/deny/);
 const recorded=readFileSync(join(directory,'mvp-guard','events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual([output,foreign].map(command=>recorded.find(event=>event.command===command)?.revision),[undefined,true]);
 assert.match(observeCall(fixture,'exec_command',{cmd:'cd ../repo; git add README.md'}),/deny/);
 assert.match(observeCall(fixture,'exec_command',{cmd:'Get-Content README.md | Select-Object -First 1; git add ../repo/README.md'}),/deny/);
 for(const tool of ['delete_project','index_repository']){
  assert.match(observeCall(fixture,`mcp__${CODEBASE_MEMORY_SERVER}__${tool}`,{}),/deny/);
 }
 const patch=`*** Begin Patch\n*** Add File: ${join(repo,'outside.txt')}\n+fixture\n*** End Patch`;
 assert.match(observeCall(fixture,'apply_patch',{command:patch}),/deny/);
});

function writeLocalCheckFixtures(cwd:string){
 mkdirSync(join(cwd,'node_modules','.bin'),{recursive:true});
 mkdirSync(join(cwd,'node_modules','vitest'));
 mkdirSync(join(cwd,'node_modules','eslint','bin'),{recursive:true});
 writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts:{test:'node --test'}}));
 writeFileSync(join(cwd,'node_modules','vitest','package.json'),JSON.stringify({name:'vitest',bin:{vitest:'vitest.mjs'}}));
 writeFileSync(join(cwd,'node_modules','vitest','vitest.mjs'),'fixture');
 writeFileSync(join(cwd,'node_modules','.bin','vitest'),'fixture');
 writeFileSync(join(cwd,'node_modules','.bin','vitest.cmd'),'fixture');
 writeFileSync(join(cwd,'node_modules','eslint','bin','eslint.js'),'fixture');
 writeFileSync(join(cwd,'node_modules','.bin','prettier.cmd'),'fixture');
}

test('Developer shell recognition covers scoped check, Git, edit, patch and redirection forms',powershellOnly,()=>{
 const fixture=developerWorktree(),{cwd,policy,git}=fixture,change=readMvpHookPolicy(policy);
 const evaluate=(cmd:string)=>evaluateMvpHook(change,'codex',
  {cwd,hook_event_name:'PreToolUse',tool_name:'Bash',tool_input:{command:cmd}},policy);
 git(cwd,'commit','-m','candidate');
 writeLocalCheckFixtures(cwd);
 const patch="*** Begin Patch\n*** Add File: fixture.txt\n+fixture\n*** End Patch";
 const commands=[
  'npm test','npm.cmd test -- README.md -t "fixture case"','npm test -- --test-name-pattern="fixture case"',
  'npm run test','npm.cmd run test -- README.md -t "fixture case"','npm test README.md',
  'node --test README.md','node --test --test-name-pattern="fixture case" README.md','npx vitest','npx vitest run README.md',
  'node_modules/.bin/vitest.cmd run README.md',
  'git add README.md && git commit -m "Update fixture"',
  'git add -- README.md; git commit -m "Update fixture"; git status --short;',
  'git commit --amend -m "Update fixture" -m "Describe the update"',
  `git -C '${cwd}' commit -m "Update fixture"`,
  'Get-Content -LiteralPath README.md > copy.txt',
  'Get-Content -LiteralPath README.md 2>$null',
  'New-Item -ItemType Directory -Force -Path scratch',
  'Remove-Item -LiteralPath scratch.txt -Force',
  "$p='README.md'\n$s=Get-Content -Raw -LiteralPath $p\n$s=$s -replace 'fixture','sample'\nSet-Content -LiteralPath $p -Value $s -NoNewline",
  `@'\n${patch}\n'@ | apply_patch`,
  `$patch = @'\n${patch}\n'@; apply_patch $patch`,
  'git add -- README.md\nif ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\ngit commit -m "Update fixture"',
  "git diff --check; $lines=Get-Content README.md; $start=[Array]::IndexOf($lines,'fixture'); \"line=$($start + 1)\"; git add README.md; git commit -m 'Update fixture'",
  "git commit -m 'Update fixture'; git status --short --branch; git log -1 --format=%H%n%P%n%s; git diff --check HEAD^ HEAD; $lines=Get-Content README.md; 'paths={0}' -f ((git diff-tree --no-commit-id --name-only -r HEAD) -join ',')",
  "$p='README.md'; $s=Get-Content -Raw $p; $s=[regex]::Replace($s,'(fixture)',{ param($m) $left=$m.Groups[1].Value; if ($left -like 'fixture*') { $left.TrimEnd() } else { 'sample' } }); Set-Content -Path $p -Value $s -NoNewline; git add README.md",
  "$p='README.md'; $s=Get-Content -Raw $p; $s=$s.Replace('fixture','sample'); Set-Content -LiteralPath $p -Value $s -NoNewline; git diff --check",
  "(Get-Content README.md).Replace('fixture','sample') | Set-Content README.md",
  "((Get-Content README.md) -replace 'fixture','sample') | Set-Content README.md",
  "$p='README.md'; $s=Get-Content -Raw $p; $s=$s -replace 'fixture','sample'; Set-Content -Path $p -Value $s -NoNewline; git add README.md; git status --short; git diff --cached --check",
  "$p='README.md'; $s=Get-Content -Raw $p; $s=$s -replace 'fixture','sample'; Set-Content -Path $p -Value $s -NoNewline; Get-Content README.md | Select-Object -Skip 2 -First 5",
  `$p=${psLiteral(join(cwd,'README.md'))}; $s=[System.IO.File]::ReadAllText($p); if (-not $s.Contains('fixture')) { throw 'Missing fixture' }; $s=$s.Replace('fixture','sample'); [System.IO.File]::WriteAllText($p,$s,[System.Text.UTF8Encoding]::new($false)); git diff --check`,
  "$p='README.md'; $s=Get-Content -Raw $p; $insert=@'\nfixture\n'@; $s=$s.Replace('sample',$insert); Set-Content $p $s -NoNewline; npm test -- --test-name-pattern='fixture case'",
  "$p='README.md'\n$s=Get-Content -Raw $p\n$section=@'\nsample\n'@\nSet-Content -LiteralPath $p -Value $s.Replace('fixture',$section) -NoNewline\n$lines=Get-Content -LiteralPath $p\n$i=[Array]::FindIndex($lines,[Predicate[string]]{param($line) $line -eq 'sample'})\n(Get-Content -LiteralPath $p | Select-Object -Skip $i -First ($i + 1))",
  "Remove-Item -LiteralPath scratch.txt -ErrorAction SilentlyContinue; node --test --test-name-pattern='fixture case' README.md",
  `$p='README.md'; $s=Get-Content -Raw $p; $insert=@'\nsample\n'@; Set-Content $p $s.Replace('fixture',$insert) -NoNewline; & '${process.execPath}' --test README.md`,
  "node node_modules/eslint/bin/eslint.js README.md\nif ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\ngit add README.md\ngit commit -m 'Update fixture'",
  "@'\nfixture\n'@ | Set-Content -Encoding utf8 README.md\nnode --test README.md",
  'git add README.md; git diff --cached --check; node --test --test-name-pattern="fixture case" README.md',
  'node_modules/.bin/prettier.cmd --write README.md\nnpm.cmd test -- README.md -t "fixture case"',
  'npm test -- README.md; exit $LASTEXITCODE',
  "$p=Join-Path $env:TEMP 'fixture.txt'; Set-Content -LiteralPath $p -Value fixture; Remove-Item -LiteralPath $p",
 ];
 assert.deepEqual(commands.flatMap(cmd=>{
  const result=evaluate(cmd);
  return result.allowed?[]:[{cmd,reason:result.reason}];
 }),[]);
});

// #761: the POSIX rows of the PowerShell-only recognition test run on every platform.
test('Developer shell recognition covers scoped check and Git forms on every platform',()=>{
 const fixture=developerWorktree(),{cwd,git}=fixture;
 git(cwd,'commit','-m','candidate');
 writeLocalCheckFixtures(cwd);
 for(const command of [
  'npm test','npm run test','npm test README.md',
  'node --test README.md','npx vitest','npx vitest run README.md',
  'git add README.md && git commit -m "Update fixture"',
  'git add -- README.md; git commit -m "Update fixture"; git status --short;',
  'git commit --amend -m "Update fixture" -m "Describe the update"',
  `git -C '${cwd}' commit -m "Update fixture"`,
 ])assert.equal(strictCall(fixture,'exec_command',{command}),'',command);
});

test('a quoted option value joined to its option is one argument on every platform',()=>{
 const fixture=developerWorktree(),{cwd,git}=fixture;
 git(cwd,'commit','-m','candidate');
 writeLocalCheckFixtures(cwd);
 for(const command of ['npm test -- --test-name-pattern="fixture case"','node --test --test-name-pattern="fixture case" README.md'])
  assert.equal(strictCall(fixture,'exec_command',{command}),'',command);
});

test('a joined quoted option value admits nothing that its whole-quoted spelling does not',
 {skip:process.platform==='win32'&&'Windows reads these commands as PowerShell'},()=>{
 const fixture=developerWorktree(),{cwd,git}=fixture;
 git(cwd,'commit','-m','candidate');
 writeLocalCheckFixtures(cwd);
 const refused=(command:string)=>assert.match(strictCall(fixture,'exec_command',{command}),/deny/,command);
 for(const command of [
  'node --test --test-name-pattern="fixture case README.md',
  'node --test --test-name-pattern="fixture"case README.md',
  `node --test --test-name-pattern="fixture"' case' README.md`,
  'node --test --test-name-pattern="$(touch ../repo/out.txt)" README.md',
  'node --test --test-name-pattern="`touch ../repo/out.txt`" README.md',
  'node --test --test-name-pattern="$HOME" README.md',
  'node --test name="fixture case" README.md',
  'node --test --test-name-pattern="fixture case" > ../repo/out.txt',
  'node --test --test-name-pattern="fixture case"; rm ../repo/private.txt',
  'node --test --test-reporter-destination="../repo/output"',
  'npm test --prefix="../repo"',
  'npm test -- --test-name-pattern="fixture & touch ../repo/out.txt"',
  'git diff --output="../repo/out.txt"',
 ])refused(command);
});

test('Developer shell recognition preserves outside, state and ambiguous refusals',()=>{
 const fixture=developerWorktree(),{cwd,root,repo,policy}=fixture,change=readMvpHookPolicy(policy);
 const state=join(root,'state');
 mkdirSync(state);
 const evaluate=(cmd:string)=>evaluateMvpHook(change,'codex',
  {cwd,hook_event_name:'PreToolUse',tool_name:'Bash',tool_input:{command:cmd}},policy);
 const unboundProbe="$p = Join-Path $env:TEMP 'fixture.txt'; Set-Content -LiteralPath $p -Value fixture; node ./cli.js $p; Remove-Item -LiteralPath $p";
 for(const cmd of [
  "Get-Content README.md > ../repo/out.txt",
  'Get-Content ../repo/private.txt 2>$null',
  `git -C '${repo}' commit -m "outside"`,
  `$path = '${join(state,'report.json')}'; 'fixture' | Set-Content -LiteralPath $path`,
  'Set-Content -LiteralPath ../repo/README.md -Value fixture',
  'npm install','npx some-remote-package','npm run other-script','npm exec -- other-tool',
  'npm test --prefix ../repo','npm run test README.md --prefix=../repo','npm test -- --prefix ../repo',
  'node --test --test-reporter-destination=../repo/output','npx --package fixture vitest',
  "git config --global user.name fixture",
  "Get-Content README.md > $destination",
  "Get-Content README.md > .git",
  "Set-Content -Path 'scratch[12].txt' -Value fixture",
  "@'\n*** Begin Patch\n*** Add File: ../repo/out.txt\n+fixture\n*** End Patch\n'@ | apply_patch",
  "git merge --no-edit unbound",
  unboundProbe,
 ]){
  const result=evaluate(cmd);
  assert.equal(result.allowed,false,cmd);
 }
 // A redirection to a null device writes nothing, so an outside read with one is observed like any other read.
 assert.equal(observeCall(fixture,'Bash',{command:'Get-Content ../repo/private.txt 2>$null'}),'');
 for(const cmd of [
  "Get-Content README.md > ../repo/out.txt",
  `git -C '${repo}' commit -m "outside"`,
  `$path = '${join(state,'report.json')}'; 'fixture' | Set-Content -LiteralPath $path`,
  unboundProbe,
 ])assert.match(observeCall(fixture,'Bash',{command:cmd}),/deny/,cmd);
 const verifier=developerWorktree('verifier');
 assert.match(observeCall(verifier,'Bash',{command:unboundProbe}),/deny/);
});

test('every recognized PowerShell command checks outside redirections in an edit chain',powershellOnly,()=>{
 const {cwd,policy}=developerWorktree(),change=readMvpHookPolicy(policy);
 writeLocalCheckFixtures(cwd);
 const evaluate=(command:string)=>evaluateMvpHook(change,'codex',
  {cwd,hook_event_name:'PreToolUse',tool_name:'Bash',tool_input:{command}},policy).allowed;
 const commands=[
  "Join-Path $env:TEMP 'fixture.txt'", 'Set-Content scratch.txt fixture',
  'New-Item -ItemType Directory -Path scratch','Remove-Item -LiteralPath scratch.txt',
  "'fixture' | Out-Null",'Get-Content README.md | Select-Object -First 1',
  "@'\n*** Begin Patch\n*** Add File: scratch.txt\n+fixture\n*** End Patch\n'@ | apply_patch",
  'Get-Content README.md','Get-ChildItem .','Get-Item README.md','Test-Path README.md','Select-String fixture README.md',
  'cat README.md','type README.md','head README.md','tail README.md','wc README.md','ls .','dir .',
  'sort README.md','uniq README.md','grep fixture README.md','sed -n 1p README.md','rg --no-config fixture README.md',
  'cd .','pwd','echo fixture','git status --short','git add README.md',
  'npm test','node --test README.md','npx vitest run README.md','node_modules/.bin/vitest.cmd run README.md',
  'node_modules/.bin/prettier.cmd --write README.md','node node_modules/eslint/bin/eslint.js README.md',
 ];
 const refusals=commands.flatMap(command=>{
  const chain=`Set-Content README.md fixture; ${command}`;
  assert.ok(evaluate(chain),command);
  return evaluate(`${chain} > ../repo/out.txt`)?[command]:[];
 });
 assert.deepEqual(refusals,[]);
 assert.equal(evaluate("Set-Content README.md fixture; Join-Path $env:TEMP 'fixture.txt' > scratch.txt 2> ../repo/out.txt"),false);
});

test('PowerShell instance methods require a proven text receiver for Replace',()=>{
 const {cwd,policy}=developerWorktree(),change=readMvpHookPolicy(policy);
 const evaluate=(command:string)=>evaluateMvpHook(change,'codex',
  {cwd,hook_event_name:'PreToolUse',tool_name:'Bash',tool_input:{command}},policy).allowed;
 const edit='Set-Content README.md fixture';
 for(const method of [
  ".Replace('README.md','../repo/backup.txt')", ".Replace('README.md',$destination)",
  ".CopyTo('../repo/out.txt')", ".MoveTo('../repo/out.txt')", '.Delete()', '.Create()', '.OpenWrite()',
  ".IndexOf('fixture')", '.Substring(0)', ".Insert(0,'fixture')", '.Remove(0,1)',
 ]){
  assert.equal(evaluate(`$file=Get-Item README.md; $destination='scratch.txt'; $result=$file${method}; ${edit}`),false,method);
 }
});

test('relative .NET write destinations are recorded and admitted',powershellOnly,()=>{
 const fixture=developerWorktree();
 const commands=[
  "[IO.File]::WriteAllText('README.md','sample')",
  "$p='README.md'; [System.IO.File]::WriteAllText($p,'sample',[Text.UTF8Encoding]::new($false))",
 ];
 for(const command of commands){
  assert.match(strictCall(fixture,'exec_command',{command}),/^would deny/,command);
 }
 const events=readFileSync(join(fixture.directory,'mvp-guard','events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(events.filter(event=>event.observed).map(event=>[event.command,event.rule]),
  commands.map(command=>[command,'must use an absolute destination for a .NET file write']));
 assert.equal(strictCall(fixture,'exec_command',{command:'Set-Content README.md sample'}),'');
 const tempFile=join(tmpdir(),'scratch.txt');
 assert.equal(strictCall(fixture,'exec_command',{
  command:`[IO.File]::WriteAllText(${psLiteral(tempFile)},'sample')`,
 }),'');
 assert.match(observeCall(fixture,'exec_command',{
  command:`$p=Join-Path ${psLiteral(fixture.cwd)} '../repo/README.md'; [IO.File]::WriteAllText($p,'sample')`,
 }),/deny/);
});

test('Developer admits scoped PowerShell text edits and executes a static write',powershellOnly,()=>{
 const fixture=developerWorktree(),{cwd,root}=fixture,readme=join(cwd,'README.md');
 const initial='fixture\r\nstart\r\nkeep\r\nstart\r\ncandidate\r\nend\r\n';
 writeFileSync(readme,initial);
 writeLocalCheckFixtures(cwd);
 const staticEdit=`$p=Join-Path ${psLiteral(cwd)} 'README.md'; $s=Get-Content -Raw $p; $s=$s.Insert($s.IndexOf('candidate'),'sample'); $s=$s -replace 'fixture','sample'; [IO.File]::WriteAllText($p,$s)`;
 const commands=[
  "$s=Get-Content README.md -Raw; $s=$s.Replace(\"fixture`r`n\",''); $s=$s.Replace('candidate','sample'); Set-Content -NoNewline README.md $s",
  "$p='README.md'; $s=Get-Content $p -Raw; $a=$s.IndexOf('candidate'); $b=$s.IndexOf('end'); $insert=@'\nsample\n'@; $s=$s.Substring(0,$a)+$insert+$s.Substring($b); Set-Content $p $s; npm test -- --test-name-pattern='fixture case'",
  "$p='README.md'; $s=Get-Content $p -Raw; $i=$s.IndexOf('start',$s.IndexOf('start')+1); $j=$s.IndexOf('end',$i); $s=$s.Remove($i,$j-$i); Set-Content $p $s; npm test -- --test-name-pattern='fixture case'",
  "$p='README.md'; $s=Get-Content -LiteralPath $p -Raw; $s=[regex]::Replace($s,'(?s)start.*?(?=end)',''); $s=[regex]::Replace($s,'end','sample'); Set-Content -LiteralPath $p -Value $s -NoNewline; git diff --stat; rg -n 'sample|end' README.md",
  `[IO.File]::WriteAllText(${psLiteral(readme)},'sample'.Insert(0,'fixture'))`,
  staticEdit,
 ];
 for(const command of commands)assert.equal(strictCall(fixture,'exec_command',{command}),'',command);
 const script=`$ErrorActionPreference='Stop'\nSet-Location -LiteralPath ${psLiteral(cwd)}\n${staticEdit}`;
 const powershell=join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 executeFixtureSync(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{cwd:root});
 assert.equal(readFileSync(readme,'utf8'),initial.replace('fixture','sample').replace('candidate','samplecandidate'));
});

test('Developer npm test after an earlier package file edit is recorded and admitted',powershellOnly,()=>{
 const fixture=developerWorktree(),{cwd,git}=fixture;
 mkdirSync(join(cwd,'nested'));
 writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts:{test:'node --test'}}));
 writeFileSync(join(cwd,'nested','.npmrc'),'ignore-scripts=false');
 git(cwd,'add','package.json','nested/.npmrc');
 const commands=[
  'Set-Content package.json fixture; npm test',
  "Set-Content -LiteralPath 'nested/package-lock.json' -Value fixture; npm.cmd run test",
  "$p='nested/.npmrc'; Remove-Item -LiteralPath $p; npm test",
  'echo fixture > nested/.npmrc; npm test',
  'Rename-Item nested/.npmrc config.txt; npm test',
  'git mv nested/.npmrc nested/config.txt; npm test',
  'git restore -- package.json; npm test',
  'git restore -- nested; npm test',
 ];
 for(const command of commands){
  assert.match(strictCall(fixture,'exec_command',{command}),/^would deny/,command);
 }
 const events=readFileSync(join(fixture.directory,'mvp-guard','events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(events.filter(event=>event.observed&&event.reason.includes('earlier package file writes'))
  .map(event=>event.command),commands);
 for(const command of [
  'Get-Content package.json; npm test',
  'git restore --staged -- package.json; npm test',
  'Set-Content README.md package.json; npm test',
  'npm test; Set-Content package.json fixture',
 ])assert.equal(observeCall(fixture,'exec_command',{command}),'',command);
 assert.match(observeCall(fixture,'exec_command',{
  command:'Set-Content package.json fixture; npm test -- ../repo/README.md',
 }),/deny/);
});

test('Developer npm test admits existing pretest and posttest scripts',()=>{
 const fixture=developerWorktree();
 writeFileSync(join(fixture.cwd,'package.json'),JSON.stringify({
  scripts:{test:'node --test',pretest:'echo before',posttest:'echo after'},
 }));
 assert.equal(observeCall(fixture,'exec_command',{command:'npm test'}),'');
});

test('a quoted test name alternation reaches npm only without a cmd.exe shim',t=>{
 const fixture=developerWorktree();
 t.after(()=>rmSync(fixture.root,{recursive:true,force:true}));
 writeFileSync(join(fixture.cwd,'package.json'),JSON.stringify({scripts:{test:'node --test'}}));
 const change=readMvpHookPolicy(fixture.policy);
 const evaluate=(command:string)=>evaluateMvpHook(change,'codex',
  {cwd:fixture.cwd,hook_event_name:'PreToolUse',tool_name:'exec_command',tool_input:{command}},fixture.policy).allowed;
 const commands=["npm test -- README.md --test-name-pattern 'a|b'","npm test -- README.md '--test-name-pattern=a|b'"];
 if(process.platform!=='win32'){
  for(const command of commands)assert.equal(evaluate(command),true,command);
  return;
 }
 // PowerShell runs npm.ps1 and Bash runs npm, which start Node directly; npm.cmd alone would pass the | to cmd.exe.
 const path=process.env.PATH;
 t.after(()=>{process.env.PATH=path;});
 for(const [shims,allowed] of [[['npm','npm.cmd','npm.ps1'],true],[['npm.cmd'],false],[['npm','npm.cmd'],false]] as const){
  const bin=mkdtempSync(join(fixture.root,'npm-'));
  for(const shim of shims)writeFileSync(join(bin,shim),'fixture');
  process.env.PATH=bin+';'+path;
  for(const command of commands)assert.equal(evaluate(command),allowed,shims.join(',')+': '+command);
 }
});

test('a chain may read the worktree file that its earlier redirection creates',t=>{
 const fixture=developerWorktree();
 t.after(()=>rmSync(fixture.root,{recursive:true,force:true}));
 writeFileSync(join(fixture.cwd,'package.json'),JSON.stringify({scripts:{test:'node --test'}}));
 const change=readMvpHookPolicy(fixture.policy);
 const evaluate=(command:string)=>evaluateMvpHook(change,'codex',
  {cwd:fixture.cwd,hook_event_name:'PreToolUse',tool_name:'exec_command',tool_input:{command}},fixture.policy).allowed;
 assert.equal(evaluate('npm test -- README.md > red.log 2>&1; Get-Content red.log -Tail 20'),true);
 assert.equal(evaluate('npm test -- README.md > red.log 2>&1; tail -n 20 red.log'),true);
 // Only the redirection target becomes readable before it exists.
 assert.equal(evaluate('npm test -- README.md > red.log; Get-Content other.log -Tail 20'),false);
 assert.equal(evaluate('Get-Content red.log -Tail 20; npm test -- README.md > red.log'),false);
});

test('a project check does not require unrestricted source writes',t=>{
 const fixture=developerWorktree();
 t.after(()=>rmSync(fixture.root,{recursive:true,force:true}));
 writeLocalCheckFixtures(fixture.cwd);
 writeFileSync(join(fixture.cwd,'package.json'),JSON.stringify({
  scripts:{check:'node --version',test:'node --test',lint:'node --version'},
 }));
 const base=readMvpHookPolicy(fixture.policy);
 const configured=[['run','lint'],['install','--dry-run'],['ci','--dry-run'],['pack','--dry-run']];
 const policy={...base,allowedPaths:['README.md'],
  checks:configured.map(args=>serializedCheckShell(fixture.cwd,{executable:'npm',args}))};
 const evaluate=(command:string,invocation=policy)=>evaluateMvpHook(invocation,'codex',
  {cwd:fixture.cwd,hook_event_name:'PreToolUse',tool_name:'exec_command',tool_input:{command}},fixture.policy);
 const rawChecks=configured.map(args=>['npm',...args].join(' '));
 for(const command of ['npm run check','npm test','node --test README.md',...rawChecks,...policy.checks])
  assert.deepEqual(evaluate(command),{allowed:true},command);
 for(const mode of ['review','answer'] as const){
  const readOnly={...policy,mode};
  for(const command of policy.checks)assert.deepEqual(evaluate(command,readOnly),{allowed:true},command);
  for(const command of ['npm run check','npm test -- README.md','node --test README.md',...rawChecks]){
   const refusal=evaluate(command,readOnly);
   assert.equal(refusal.allowed,false,command);
   assert.equal(refusal.classification,'EXECUTE_SCOPE',command);
  }
 }
 assert.equal(evaluate('npm install').classification,'WRITE_SCOPE');
 assert.equal(evaluate('npm install --dry-run > ../repo/output').classification,'WRITE_SCOPE');
 assert.equal(evaluate('npm run check > ../repo/output').classification,'WRITE_SCOPE');
});

test('Developer test runners use the assigned package and newly guarded writes are recorded',()=>{
 const fixture=developerWorktree(),{cwd,repo,policy}=fixture,change=readMvpHookPolicy(policy);
 const evaluate=(command:string,workdir:string)=>evaluateMvpHook(change,'codex',
  {cwd,hook_event_name:'PreToolUse',tool_name:'exec_command',tool_input:{command,workdir}},policy).allowed;
 const manifest={scripts:{test:'node --test'}};
 mkdirSync(join(cwd,'test'));
 writeFileSync(join(repo,'package.json'),JSON.stringify(manifest));
 writeFileSync(join(cwd,'package.json'),JSON.stringify(manifest));
 assert.equal(evaluate('npm run test','test'),true);
 assert.equal(evaluate('node --test','test'),true);
 assert.equal(evaluate('npm test -- ../repo/README.md','test'),false);
 for(const command of ['npm test','node --test','npx vitest'])assert.equal(evaluate(command,repo),false,command);
 for(const command of ['npm install','npm run other-script','npm test --prefix ../repo'])
  assert.match(observeCall(fixture,'exec_command',{command}),/deny/,command);
 for(const input of [
  {command:'npm view fixture'}, {command:'npx some-remote-package'}, {command:'npx vitest',workdir:repo},
  {command:'vitest run'}, {command:'node --test',workdir:repo}, {command:'cd ../repo; node --test'},
  {command:"$file=Get-Item README.md; $file.Delete()"},
 ]){
  assert.match(strictCall(fixture,'exec_command',input),/^would deny/,input.command);
 }
 assert.match(observeCall(fixture,'exec_command',
  {command:'node --test --test-reporter-destination=../repo/output | Select-Object -First 1'}),/deny/);
 assert.equal(evaluate('npx vitest','.'),false);
 unlinkSync(join(cwd,'package.json'));
 assert.equal(evaluate('npm test','.'),false);
 assert.equal(evaluate('node --test','.'),false);
 writeLocalCheckFixtures(cwd);
 const path=process.env.PATH;
 try{
  writeFileSync(join(repo,'vitest.cmd'),'fixture');
  process.env.PATH=repo;
  assert.equal(evaluate('vitest run','.'),false);
  process.env.PATH=join(cwd,'node_modules','.bin');
  // A bare vitest resolves to its Windows command shim; off Windows see the bare vitest tests below.
  if(process.platform==='win32')assert.equal(evaluate('vitest run','.'),true);
 }finally{
  if(path===undefined)delete process.env.PATH;
  else process.env.PATH=path;
 }
});

// npm links node_modules/.bin/vitest to the package binary; Bash starts the first executable of that name on PATH.
const posixOnly={skip:process.platform==='win32'&&'Windows resolves vitest through its command shims'};
function bareVitest(t:TestContext){
 const fixture=developerWorktree(),{cwd,policy,root}=fixture,change=readMvpHookPolicy(policy);
 writeLocalCheckFixtures(cwd);
 const bin=join(cwd,'node_modules','.bin'),shim=join(bin,'vitest'),entry=join(cwd,'node_modules','vitest','vitest.mjs');
 chmodSync(entry,0o755);
 rmSync(shim);rmSync(join(bin,'vitest.cmd'));
 if(process.platform!=='win32')symlinkSync('../vitest/vitest.mjs',shim);
 const path=process.env.PATH;
 t.after(()=>{if(path===undefined)delete process.env.PATH;else process.env.PATH=path;});
 process.env.PATH=bin;
 const allowed=(command:string)=>evaluateMvpHook(change,'codex',
  {cwd,hook_event_name:'PreToolUse',tool_name:'exec_command',tool_input:{command,workdir:'.'}},policy).allowed;
 return {cwd,root,bin,shim,entry,allowed};
}
const executableFile=(path:string)=>{writeFileSync(path,'#!/bin/sh\n');chmodSync(path,0o755);};

test('off Windows a bare vitest resolves to the assigned package shim',posixOnly,t=>{
 const {shim,allowed}=bareVitest(t);
 assert.equal(allowed('vitest run'),true,'npm symlink shim');
 assert.equal(allowed('npx vitest run README.md'),true,'npx needs no Windows shim');
 assert.equal(allowed('./node_modules/.bin/vitest run README.md'),true,'the shim by its path');
 rmSync(shim);executableFile(shim);
 assert.equal(allowed('vitest run'),true,'shell script shim');
});

test('off Windows a bare vitest is refused unless PATH starts the assigned package shim',posixOnly,t=>{
 const {cwd,root,bin,shim,entry,allowed}=bareVitest(t),outside=join(root,'outside'),inside=join(cwd,'tools');
 mkdirSync(outside);mkdirSync(inside);
 executableFile(join(outside,'vitest'));
 process.env.PATH=[outside,bin].join(':');
 assert.equal(allowed('vitest run'),false,'a shim outside the project comes first');
 executableFile(join(inside,'vitest'));
 process.env.PATH=[inside,bin].join(':');
 assert.equal(allowed('vitest run'),false,'another project program comes first');
 executableFile(join(cwd,'vitest'));
 process.env.PATH=['',bin].join(':');
 assert.equal(allowed('vitest run'),false,'an empty PATH entry is the working directory');
 process.env.PATH=bin;
 assert.equal(allowed('vitest.cmd run'),false,'a Windows shim name');
 assert.equal(allowed('VITEST run'),false,'another program on a case-sensitive file system');
 chmodSync(entry,0o644);
 assert.equal(allowed('vitest run'),false,'Bash skips a file that is not executable');
 rmSync(shim);symlinkSync(join(outside,'vitest'),shim);
 assert.equal(allowed('vitest run'),false,'the shim links out of the project');
 assert.equal(allowed('npx vitest run'),false,'npx through a shim that links out of the project');
 assert.equal(allowed('node_modules/.bin/vitest run'),false,'the path of a shim that links out of the project');
 assert.equal(allowed('../outside/vitest run'),false,'a path outside the project');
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

test('a read outside the scope is recorded with its command and rule',()=>{
 const fixture=developerWorktree(),command='Get-Content ../repo/private.txt';
 assert.equal(observeCall(fixture,'exec_command',{cmd:command}), '');
 const rows=readFileSync(join(fixture.directory,'mvp-guard','events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(rows.map(row=>[row.command,row.observed]),[[command,true]]);
 assert.ok(rows[0].rule);
});

test('a read observation before an authorized Git write leaves the call allowed',()=>{
 const fixture=developerWorktree();
 writeFileSync(join(fixture.cwd,'package.json'),'{}');
 const commands=[
  'Get-Content README.md | Select-Object -Property Length; git add README.md',
  'node --test README.md | Select-Object -Property Length; git add README.md',
 ];
 for(const cmd of commands)assert.equal(observeCall(fixture,'exec_command',{cmd}),'',cmd);
 const events=readFileSync(join(fixture.directory,'mvp-guard','events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(events.map(event=>[event.command,event.observed]),commands.map(command=>[command,true]));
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
