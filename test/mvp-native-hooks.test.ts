import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {prepareMvpHooks} from '../src/guard/mvp-native-hooks.ts';
import {evaluateMvpHook} from '../src/guard/mvp-hook.ts';
import type {Invocation} from '../src/agents/herdr.ts';
import {windowsMvpCommand} from '../src/guard/mvp-command.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {GitDelivery} from '../src/project/git.ts';
import {evidenceReadCommand,recoveryReaderBinding} from '../src/checks/recovery-evidence.ts';
import {codebaseMemoryCacheRoot,codebaseMemoryProjectId,codebaseMemoryRuntimeRoot,CODEBASE_MEMORY_SERVER} from '../src/memory/codebase-memory.ts';
import {useForeignPowerShellModules} from './fixture-foreign-powershell.ts';
import {runMvpHookFixture} from './mvp-hook-process-fixture.ts';
import {windowsPowerShellEnvironment} from '../src/platform/windows-powershell.ts';

test('a hook fixture launch failure reports elapsed time and the OS error',()=>{
 assert.throws(()=>runMvpHookFixture(join(tmpdir(),'missing-hook-fixture.exe'),[]),error=>{
  assert.ok(error instanceof Error);
  assert.match(error.message,/after \d+ ms.*ENOENT/);
  assert.equal((error.cause as NodeJS.ErrnoException).code,'ENOENT');
  return true;
 });
});

process.env.CRUCIBLE_READ_GUARD='enforce';

const home=mkdtempSync(join(tmpdir(),'hf-native-mvp-')),instructions=captureInstructions(home);
for(const directory of ['src/temporal','retained/author-run'])mkdirSync(join(home,directory),{recursive:true});
for(const file of ['src/app.ts','src/check-receipt.ts','src/mvp-hook.ts','src/role-result.ts','AGENTS.md','CONTEXT.md'])
 writeFileSync(join(home,file),'fixture');
const git=new GitDelivery();
await git.command(home,'init','-b','main');
const checkpoint=async(message:string)=>{
 await git.command(home,'-c','user.name=Fixture','-c','user.email=test@example.com','commit','--allow-empty','-m',message);
 return git.command(home,'rev-parse','HEAD');
};
const base=await checkpoint('base'),candidate=await checkpoint('candidate');
const shortBase=base.slice(0,12),shortCandidate=candidate.slice(0,12);
function invocation(id:string,mode:'review'|'change'):Invocation{
 return {id,directory:join(home,'invocations',id),cwd:home,executable:process.execPath,args:[],instructions,mvpGit:{branch:'main',base},
  mvpMode:mode,mvpChecks:['npm test'],agent:{role:mode==='review'?'verifier':'developer',name:'Agent'}};
}

test('native verifier guard admits source reads and denies configured checks and delegation',()=>{
 const spec=invocation('code-only','review');
 spec.nativeCopilot=true;
 const policy=JSON.parse(readFileSync(prepareMvpHooks(spec)!.policy,'utf8'));
 const tool=(toolName:string,toolArgs:object={})=>evaluateMvpHook(policy,'copilot',{toolName,toolArgs}).allowed;
 assert.equal(tool('view',{path:'src/app.ts'}),true);
 assert.equal(tool('powershell',{command:'npm test'}),false);
 assert.equal(tool('task'),false);
 const codex=(tool_name:string,tool_input:object={})=>evaluateMvpHook(policy,'codex',
  {hook_event_name:'PreToolUse',tool_name,tool_input}).allowed;
 assert.equal(codex('exec_command',{cmd:'git --no-pager diff --no-ext-diff --no-textconv HEAD~1 HEAD'}),true);
 assert.equal(codex('exec_command',{cmd:'npm test'}),false);
 assert.equal(codex('spawn_agent'),false);
});

test('native verifier admits Codex hook names for source and retained evidence reads',()=>{
 const spec=invocation('codex-review-read','review');
 spec.backend={cli:'codex',model:testModel.modelId,reasoning:'low'};
 spec.mvpEvidenceReader=recoveryReaderBinding(join(home,'retained.json'),'a'.repeat(64));
 const {policy}=prepareMvpHooks(spec)!;
 const retained=JSON.parse(readFileSync(policy,'utf8'));
 const call=(tool_name:string,tool_input:object={})=>evaluateMvpHook(retained,'codex',
  {hook_event_name:'PreToolUse',cwd:home,tool_name,tool_input}).allowed;
 for(const command of [
  `git --no-pager diff --no-ext-diff --no-textconv ${base} ${candidate} -- src/check-receipt.ts`,
  `git --no-pager diff --no-ext-diff --no-textconv ${shortBase} ${shortCandidate} --stat`,
  `git --no-pager --no-replace-objects diff --no-ext-diff --no-textconv --ignore-submodules=none ${shortBase} ${shortCandidate} --`,
  `git log --oneline ${shortBase}..${shortCandidate}`,
  `git --no-pager log --oneline ${shortBase}..${shortCandidate} -- src/check-receipt.ts`,
  "rg -n 'readVerification' src src/temporal",
  "rg --files -g '*.ts' src",
  'git rev-parse HEAD','git status --short',
  'Get-Content AGENTS.md',
  "Get-Content -LiteralPath 'CONTEXT.md' -TotalCount 100",
  "Get-Content -LiteralPath 'src/mvp-hook.ts','src/role-result.ts' -TotalCount 100",
  "Get-ChildItem -Name 'retained/author-run'",
  evidenceReadCommand(spec.mvpEvidenceReader,{id:'evidence-0',offset:0,limit:8192}),
 ]) assert.equal(call('Bash',{command}),true,command);
 assert.equal(call('mcp__herdr_factory__factory_read_instructions',{path:'roles/verifier.md'}),true);
 assert.equal(call('Bash',{command:'npm test'}),false);
 assert.equal(call('Bash',{command:'Get-Content AGENTS.md; npm test'}),false);
 for(const command of [
  'git --no-pager diff --no-ext-diff --no-textconv HEAD --output=review.txt',
  'git -c core.pager=malicious log --oneline HEAD',
  'git diff HEAD',
  'git log --oneline --ext-diff HEAD',
  "rg --pre 'node payload.js' source src",
  "rg --hostname-bin 'node payload.js' source src",
  'rg source src | npm test',
  'rg source $(node payload.js)',
  "Get-Content -LiteralPath 'src/mvp-hook.ts',$(node payload.js)",
 ]) assert.equal(call('Bash',{command}),false,command);
 assert.equal(call('spawn_agent'),false);
});

test('generated Windows Codex hook permits a retained transcript read and denies a build', {skip:process.platform!=='win32'},()=>{
 const spec=invocation('codex-review-transport','review');
 spec.backend={cli:'codex',model:testModel.modelId,reasoning:'low'};
 const handler=prepareMvpHooks(spec)!.codexHooks.PreToolUse[0]!.hooks[0]!;
 const observeEnv=Object.fromEntries(Object.entries(process.env).filter(([name])=>name.toUpperCase()!=='CRUCIBLE_READ_GUARD'));
 const system=join(process.env.SystemRoot!,'System32');
 const hook=(commandText:string,mode:'observe'|'enforce')=>{
  const input=JSON.stringify({hook_event_name:'PreToolUse',cwd:home,tool_name:'Bash',tool_input:{command:commandText}});
  const env=mode==='enforce'?{...observeEnv,CRUCIBLE_READ_GUARD:'enforce'}:observeEnv;
  const run=runMvpHookFixture(join(system,'cmd.exe'),['/d','/s','/c',handler.commandWindows!],
   {env,input,windowsVerbatimArguments:true});
  return run.stdout.trim();
 };
 const transcript=join(spec.directory,'stdout.log');
 writeFileSync(transcript,'retained author evidence');
 const read=`Get-Content -LiteralPath '${transcript}' -TotalCount 1`;
 assert.equal(hook(read,'enforce'),'');
 const content=runMvpHookFixture(join(system,'WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoProfile','-NonInteractive','-Command',read],
  {env:windowsPowerShellEnvironment()});
 assert.equal(content.stdout.trim(),'retained author evidence');
 const denied=(command:string,mode:'observe'|'enforce')=>{
  const response=hook(command,mode);
  assert.ok(response,`${mode} must deny ${command}`);
  const decision=JSON.parse(response).hookSpecificOutput;
  assert.equal(decision.permissionDecision,'deny');
  return decision.permissionDecisionReason;
 };
 const ungrantedRead=`Get-Content -LiteralPath '${join(home,'.git','HEAD')}'`;
 assert.match(denied(ungrantedRead,'enforce'),/names Git metadata/);
 assert.equal(hook(ungrantedRead,'observe'),'');
 assert.equal(hook(read,'observe'),'');
 assert.match(denied('npm run build','enforce'),/no proven file targets/);
 const builds=['npm run build','npm test','Get-Content AGENTS.md; npm.cmd run build'];
 for(const command of builds)assert.match(denied(command,'observe'),
  command==='npm test'?/execute only in Developer change mode/:/no proven file targets/);
 const events=readFileSync(join(spec.directory,'mvp-guard','events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.ok(events.some(event=>event.command===ungrantedRead&&event.type==='tool.read_denied'&&event.observed===true));
 assert.deepEqual(events.slice(-builds.length).map(({command,rule,observed})=>[command,rule,observed]),
  builds.map(command=>[command,command==='npm test'?'EXECUTE_SCOPE':'WRITE_SCOPE',false]));
});

test('Copilot and Codex guard definitions bind to one retained invocation',()=>{
 const spec=invocation('invocation-a','review'),result=prepareMvpHooks(spec)!;
 assert.ok(result.plugin);
 const plugin=JSON.parse(readFileSync(join(result.plugin,'plugin.json'),'utf8'));
 const hooks=JSON.parse(readFileSync(join(result.plugin,'hooks','hooks.json'),'utf8'));
 const policy=JSON.parse(readFileSync(result.policy,'utf8'));
 assert.equal(plugin.hooks,'hooks/hooks.json');
 assert.equal(hooks.hooks.preToolUse[0].type,'command');
 assert.deepEqual(hooks.hooks.preToolUse[0].args.slice(1),['copilot',result.policy]);
 assert.equal(policy.mode,'review');
 assert.equal(policy.snapshot.revision,instructions.revision);
 assert.equal(result.codexHooks.PreToolUse[0]!.hooks[0]![process.platform==='win32'?'commandWindows':'command'],result.command);
 const nativeCommand=process.platform==='win32'?Buffer.from(result.command.split(' -EncodedCommand ')[1]!,'base64').toString('utf16le'):result.command;
 if(process.platform==='win32'){
  const script=readFileSync(join(dirname(result.policy),'windows-transport.ps1'));
  assert.ok(nativeCommand.includes(createHash('sha256').update(script).digest('hex')),'The loader must bind the exact owned script bytes');
  assert.match(script.toString('utf8'),/mvp-hook-cli/);assert.ok(script.toString('utf8').includes(result.policy));
 }else assert.match(nativeCommand,/mvp-hook-cli/);
 assert.deepEqual(prepareMvpHooks(spec),result,'a retry must not create different guard authority');
});

test('a retained hook policy cannot be silently replaced by a different mode',()=>{
 const spec=invocation('invocation-b','review'),result=prepareMvpHooks(spec)!;
 assert.throws(()=>prepareMvpHooks({...spec,mvpMode:'change'}),/policy changed/i);
 writeFileSync(result.policy,'{}');
 assert.throws(()=>prepareMvpHooks(spec),/policy changed/i);
});

test('legacy captured workers are not silently converted into new policy jobs',()=>{
 const spec=invocation('legacy','review');
 assert.equal(prepareMvpHooks({...spec,instructions:undefined}),undefined);
});

test('production Codebase Memory setup derives the guard binding from the worker-resolved launch',()=>{
 const spec=invocation('production-cbm','change'),executable=join(home,'codebase-memory-mcp.exe'),providerArgs=['--additional-mcp-config=actual-worker-config'];
 spec.codebaseMemoryStatus={status:'ready',version:'0.12.1',executable,workspace:home};
 spec.codebaseMemoryLaunchArgs=providerArgs;
 const guard=prepareMvpHooks(spec)!,binding=JSON.parse(readFileSync(guard.policy,'utf8')).codebaseMemory;
 assert.deepEqual(binding,{executable,workspace:home,cache:codebaseMemoryCacheRoot(process.env),runtime:codebaseMemoryRuntimeRoot(process.env),
  project:codebaseMemoryProjectId(home),providerArgs,server:CODEBASE_MEMORY_SERVER});
 assert.equal(guard.codexHooks.SessionStart?.[0]?.matcher,'startup|resume|clear|compact');
 assert.equal(guard.claudeHooks.hooks.SessionStart?.[0]?.matcher,'startup|resume|clear|compact');
 assert.ok(JSON.parse(readFileSync(join(guard.plugin,'hooks','hooks.json'),'utf8')).hooks.sessionStart?.length);
 assert.match(guard.codexHooks.PostToolUse?.[0]?.matcher??'',/Bash/);
 assert.throws(()=>prepareMvpHooks({...spec,codebaseMemoryStatus:{...spec.codebaseMemoryStatus!,workspace:join(home,'other')}}),/root differs/i,
  'A ready setup for another workspace must not supply this invocation\'s guard binding');
});

test('a fresh fixture expecting Codebase Memory cannot launch after degraded worker setup',()=>{
 const spec=invocation('degraded-cbm','review');spec.expectedCodebaseMemory={executable:join(home,'codebase-memory-mcp.exe'),workspace:home,
  cache:codebaseMemoryCacheRoot(process.env),runtime:codebaseMemoryRuntimeRoot(process.env),project:codebaseMemoryProjectId(home),providerArgs:['--expected']};
 spec.codebaseMemoryStatus={status:'degraded',reason:'pinned-install-failed',workspace:home};spec.codebaseMemoryLaunchArgs=[];
 assert.throws(()=>prepareMvpHooks(spec),/setup is degraded/i);
});

test('ordinary degraded Codebase Memory setup keeps bounded source fallback without a synthetic expectation',()=>{
 const spec=invocation('production-degraded-cbm','change');spec.codebaseMemoryStatus={status:'degraded',reason:'pinned-install-failed',workspace:home};
 spec.codebaseMemoryLaunchArgs=[];
 const guard=prepareMvpHooks(spec)!;
 assert.equal(JSON.parse(readFileSync(guard.policy,'utf8')).codebaseMemory,undefined);
});

test('deep Windows invocation paths keep the exact Codex hook bounded and executable',{skip:process.platform!=='win32'},()=>{
 const spec=invocation('deep-codex','review');
 spec.directory=join(spec.directory,...Array.from({length:14},(_,i)=>`nested-guard-${i}`.padEnd(28,'x')));
 const guard=prepareMvpHooks(spec)!;let command:string|undefined;
 assert.doesNotThrow(()=>{command=guard.codexHooks.PreToolUse[0]!.hooks[0]!.commandWindows;});
 assert.ok(command!.length<8191);
 const input=JSON.stringify({hook_event_name:'PreToolUse',cwd:home,tool_name:'apply_patch',tool_input:{patch:'*** Begin Patch\n*** Add File: forbidden.txt\n+denied\n*** End Patch'}});
 const run=runMvpHookFixture('cmd.exe',['/d','/s','/c',command!],{input,windowsVerbatimArguments:true});
 assert.equal(JSON.parse(run.stdout).hookSpecificOutput.permissionDecision,'deny');
});

test('Copilot direct hook arguments do not depend on an unused Windows Codex transport',{skip:process.platform!=='win32'},()=>{
 const spec=invocation('long-copilot','review');spec.nativeCopilot=true;
 spec.directory=join(spec.directory,...Array.from({length:18},(_,i)=>`guard-segment-${i}`.padEnd(28,'x')));
 const guard=prepareMvpHooks(spec)!;
 const hooks=JSON.parse(readFileSync(join(guard.plugin,'hooks','hooks.json'),'utf8'));
 assert.equal(hooks.hooks.preToolUse[0].exec,process.execPath);
 assert.deepEqual(hooks.hooks.preToolUse[0].args.slice(1),['copilot',guard.policy]);
 assert.equal(JSON.parse(readFileSync(guard.policy,'utf8')).mode,'review');
 const previous=process.env.SystemRoot;
 try{
  process.env.SystemRoot=join(home,'unavailable-windows-shell');
  assert.throws(()=>guard.codexHooks,error=>(error as any).code==='CODEX_HOOK_PREREQUISITE');
 }finally{if(previous===undefined)delete process.env.SystemRoot;else process.env.SystemRoot=previous;}
});

test('the exact generated Windows hook runs with literal paths and keeps its blocking JSON', {skip:process.platform!=='win32'},()=>{
 const spec=invocation("windows space $'&` literal",'review'),guard=prepareMvpHooks(spec)!;
 const input=JSON.stringify({hook_event_name:'PreToolUse',cwd:home,tool_name:'apply_patch',tool_input:{patch:'*** Begin Patch\n*** Add File: forbidden.txt\n+denied\n*** End Patch'}});
 for(const shell of ['powershell.exe','cmd.exe']){
  const args=shell==='cmd.exe'?['/d','/s','/c',guard.codexHooks.PreToolUse[0]!.hooks[0]!.commandWindows!]:['-NoProfile','-NonInteractive','-Command',guard.codexHooks.PreToolUse[0]!.hooks[0]!.commandWindows!];
  const run=runMvpHookFixture(shell,args,{input,windowsVerbatimArguments:shell==='cmd.exe'});
  assert.equal(JSON.parse(run.stdout).hookSpecificOutput.permissionDecision,'deny');
 }
});

test('the generated Windows hook starts without the caller’s module path', {skip:process.platform!=='win32'},t=>{
 const foreign=useForeignPowerShellModules(t,home),stub=join(home,'check-module-path.cjs');
 const modules=foreign.split(';')[0];
 writeFileSync(stub,`if (process.env.PSModulePath?.includes(${JSON.stringify(modules)})) process.exit(1);`);
 const command=windowsMvpCommand(process.execPath,[stub],join(home,'check-module-path.ps1'));
 for(const shell of ['powershell.exe','cmd.exe']){
  const args=shell==='cmd.exe'?['/d','/s','/c',command]:['-NoProfile','-NonInteractive','-Command',command];
  const run=runMvpHookFixture(shell,args,{input:'{}',windowsVerbatimArguments:shell==='cmd.exe'});
  assert.equal(run.stdout,'',run.stderr);
 }
});

for(const mode of ['inline','owned'])test(`${mode} Windows hook preserves UTF-8 stdin and fails closed on process and malformed-result failures`, {skip:process.platform!=='win32'},()=>{
 const stub=join(home,"transport $'&` ü.cjs"),input=JSON.stringify({text:'Exact UTF-8 ä 🔧'});
 let sequence=0;
 const execute=(program:string,args:string[],allowContext=false)=>runMvpHookFixture('powershell.exe',['-NoProfile','-NonInteractive','-Command',windowsMvpCommand(program,args,
  mode==='owned'?join(home,`transport-${sequence++}.ps1`):undefined,allowContext)],
  {input});
 writeFileSync(stub,`let data='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>data+=c);process.stdin.on('end',()=>{if(data!==${JSON.stringify(input)})process.exitCode=1;});`);
 const allowed=execute(process.execPath,[stub]);assert.equal(allowed.stdout,'');
 for(const content of ['process.exit(1);','console.log("invalid JSON");','console.log("[]");','console.log("{}");',
  'console.log(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"allow",permissionDecisionReason:"unexpected"}}));']){
  writeFileSync(stub,content);const failed=execute(process.execPath,[stub]);
  assert.ok(failed.stderr.trim());assert.equal(JSON.parse(failed.stdout).hookSpecificOutput.permissionDecision,'deny');
 }
 const absent=execute(join(home,'missing-node.exe'),[]);assert.ok(absent.stderr.trim());
 assert.equal(JSON.parse(absent.stdout).hookSpecificOutput.permissionDecision,'deny');
 writeFileSync(stub,'console.log(JSON.stringify({hookspecificoutput:{hookeventname:"pretooluse",permissiondecision:"deny",permissiondecisionreason:"blocked"}}));');
 const canonical=execute(process.execPath,[stub]);
 assert.deepEqual(JSON.parse(canonical.stdout),{hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'blocked'}});
 if(mode==='owned'){
  const context={hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:'Indexed project'}};
  writeFileSync(stub,'console.log('+JSON.stringify(JSON.stringify(context))+');');
  const startup=execute(process.execPath,[stub],true);
  assert.deepEqual(JSON.parse(startup.stdout),context);
 }
 assert.throws(()=>windowsMvpCommand(process.execPath,['x'.repeat(4000)]),error=>(error as any).code==='CODEX_HOOK_PREREQUISITE');
});

test('owned Windows transport rejects changed or missing script bytes before starting its child',{skip:process.platform!=='win32'},()=>{
 const stub=join(home,'must-not-start.cjs'),marker=join(home,'unexpected-child'),script=join(home,"owned $'&% ü.ps1");
 writeFileSync(stub,`require('node:fs').writeFileSync(${JSON.stringify(marker)},'started');`);
 const command=windowsMvpCommand(process.execPath,[stub],script),original=readFileSync(script);
 for(const mutation of ['changed','missing']){
  if(mutation==='changed')writeFileSync(script,Buffer.concat([original,Buffer.from('\nWrite-Output "untrusted"')]));else unlinkSync(script);
  for(const shell of ['powershell.exe','cmd.exe']){
   const args=shell==='cmd.exe'?['/d','/s','/c',command]:['-NoProfile','-NonInteractive','-Command',command];
   const run=runMvpHookFixture(shell,args,{input:'{}',windowsVerbatimArguments:shell==='cmd.exe'});
   assert.match(run.stderr,/could not be verified/);
   assert.equal(JSON.parse(run.stdout).hookSpecificOutput.permissionDecision,'deny');
   assert.throws(()=>readFileSync(marker),/ENOENT/,'An unverified transport must never launch its child');
  }
  if(mutation==='changed')assert.throws(()=>windowsMvpCommand(process.execPath,[stub],script),error=>(error as any).code==='CODEX_HOOK_PREREQUISITE');
 }
});

test('an unresponsive owned guard is denied and physically stopped inside the native hook deadline', {skip:process.platform!=='win32'},()=>{
 const stub=join(home,'slow.cjs'),owner=join(home,'slow-owner.json');
 writeFileSync(stub,`import(${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)}).then(({processIdentity})=>{require('node:fs').writeFileSync(${JSON.stringify(owner)},JSON.stringify({pid:process.pid,identity:processIdentity(process.pid)}));setInterval(()=>{},1000);});`);
 const run=runMvpHookFixture('powershell.exe',['-NoProfile','-NonInteractive','-Command',windowsMvpCommand(process.execPath,[stub],join(home,'slow-transport.ps1'))],
  {input:'{}'});
 assert.match(run.stderr,/inner command deadline/);
 assert.equal(JSON.parse(run.stdout).hookSpecificOutput.permissionDecision,'deny');
 const recorded=JSON.parse(readFileSync(owner,'utf8'));assert.notEqual(processIdentity(recorded.pid),recorded.identity,'Owned child must actually exit; preserve any reused PID');
});

test('the post-commit graph refresh does not depend on the hook timeout: every CLI registers the same short PostToolUse hook whatever hookRefreshSeconds says (#71)',()=>{
 const spec=invocation('post-commit-cbm','change'),executable=join(home,'codebase-memory-mcp.exe');
 spec.codebaseMemoryStatus={status:'ready',version:'0.12.1',executable,workspace:home};
 spec.codebaseMemoryLaunchArgs=['--additional-mcp-config=bound'];
 const previous=process.env.CRUCIBLE_CONFIG,config=join(home,'refresh-config.json');
 try{
  const timeouts=(hookRefreshSeconds:number)=>{
   writeFileSync(config,JSON.stringify({codebaseMemoryLimits:{hookRefreshSeconds}}));
   process.env.CRUCIBLE_CONFIG=config;
   const guard=prepareMvpHooks({...spec,id:'post-commit-'+hookRefreshSeconds,directory:join(spec.directory,'p'+hookRefreshSeconds)})!;
   const copilot=JSON.parse(readFileSync(join(guard.plugin,'hooks','hooks.json'),'utf8')).hooks.postToolUse[0];
   return {claude:guard.claudeHooks.hooks.PostToolUse![0]!.hooks[0]!.timeout,codex:guard.codexHooks.PostToolUse![0]!.hooks[0]!.timeout,copilot:copilot.timeoutSec};
  };
  const short=timeouts(5.5),long=timeouts(300);
  assert.deepEqual(long,short,'a longer refresh budget changes no hook timeout: the refresh runs outside the hook');
  assert.deepEqual(short,{claude:15,codex:15,copilot:15});
 }finally{if(previous===undefined)delete process.env.CRUCIBLE_CONFIG;else process.env.CRUCIBLE_CONFIG=previous;}
});
