import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {captureInstructions} from '../src/engineering-skills.ts';
import type {MvpHookPolicy} from '../src/mvp-hook.ts';
import {CODEBASE_MEMORY_SERVER,codebaseMemoryProjectId} from '../src/codebase-memory.ts';
import {readCodebaseMemoryUsage} from '../src/codebase-memory-usage.ts';

const directory=mkdtempSync(join(tmpdir(),'hf-hook-cli-')),snapshot=captureInstructions(directory),policy=join(directory,'policy.json');
const invocation:MvpHookPolicy={version:1,invocation:'cli-test',mode:'review',cwd:directory,snapshot,allowedPaths:null};
writeFileSync(policy,JSON.stringify(invocation));
writeFileSync(join(directory,'README.md'),'fixture');
const cli=fileURLToPath(new URL('../src/mvp-hook-cli.ts',import.meta.url));
const call=(provider:string,input:unknown)=>spawnSync(process.execPath,[cli,provider,policy],{
 input:JSON.stringify(input),encoding:'utf8',timeout:15000});

test('Codex entrypoint emits a native pre-tool denial for a forbidden patch',()=>{
 const run=call('codex',{hook_event_name:'PreToolUse',tool_name:'apply_patch',
  tool_input:{patch:'*** Begin Patch\n*** Add File: forbidden.txt\n+data\n*** End Patch'}});
 assert.equal(run.status,0,run.stderr);
 assert.equal(JSON.parse(run.stdout).hookSpecificOutput.permissionDecision,'deny');
});

test('usage receipt counts admitted graph calls and shell reads across native hook payloads',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-usage-')),hookPolicy=join(root,'policy.json'),project=codebaseMemoryProjectId(root);
 mkdirSync(join(root,'src'));writeFileSync(join(root,'src','example.ts'),'fixture');
 writeFileSync(hookPolicy,JSON.stringify({...invocation,cwd:root,codebaseMemory:{server:CODEBASE_MEMORY_SERVER,project,workspace:root,
  executable:join(root,'cbm.exe'),cache:join(root,'cache'),runtime:join(root,'runtime'),providerArgs:['--bound']}}));
 const send=(provider:string,payload:unknown)=>{
  const child=spawnSync(process.execPath,[cli,provider,hookPolicy],{input:JSON.stringify(payload),encoding:'utf8',timeout:15000});
  assert.equal(child.status,0,child.stderr);return child.stdout;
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
  const launch=(cwd:string)=>spawnSync(process.execPath,[cli,provider,hookPolicy,...(provider==='copilot'?['SessionStart']:[])],
   {input:JSON.stringify({cwd,...(provider==='copilot'?{}:{hook_event_name:'SessionStart'})}),encoding:'utf8',timeout:15000});
  const started=launch(workspace);assert.equal(started.status,0,started.stderr);
  const context=JSON.parse(started.stdout);
  assert.match(provider==='copilot'?context.additionalContext:context.hookSpecificOutput.additionalContext,new RegExp(project));
  const wrongRoot=launch(root);assert.equal(wrongRoot.status,0,wrongRoot.stderr);assert.equal(wrongRoot.stdout,'');
 }
});

test('Copilot entrypoint emits a native pre-tool denial but permits reads',()=>{
 const denied=call('copilot',{toolName:'edit',toolArgs:JSON.stringify({path:'forbidden.txt'})});
 assert.equal(denied.status,0,denied.stderr);
 assert.equal(JSON.parse(denied.stdout).permissionDecision,'deny');
 const allowed=call('copilot',{toolName:'view',toolArgs:{path:'README.md'}});
 assert.equal(allowed.status,0,allowed.stderr);
 assert.equal(allowed.stdout.trim(),'');
});

test('missing and damaged input is denied rather than silently accepted',()=>{
 const run=spawnSync(process.execPath,[cli,'codex',policy],{input:'not json',encoding:'utf8',timeout:15000});
 assert.equal(run.status,0,run.stderr);
 assert.equal(JSON.parse(run.stdout).hookSpecificOutput.permissionDecision,'deny');
});

test('native raw patch CLI allows developer edits but denies review and locked paths',()=>{
 const patch='*** Begin Patch\n*** Add File: allowed.txt\n+data\n*** End Patch';
 try{
  for(const mode of ['change','review','answer'] as const){
   writeFileSync(policy,JSON.stringify({...invocation,mode}));
   const run=call('copilot',{toolName:'apply_patch',toolArgs:patch});
   assert.equal(run.status,0,run.stderr);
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
   assert.equal(run.status,0,run.stderr);
   if(mode==='change')assert.equal(run.stdout.trim(),'');
   else{const denied=JSON.parse(run.stdout).hookSpecificOutput;assert.equal(denied.permissionDecision,'deny');assert.doesNotMatch(denied.permissionDecisionReason,/cannot be classified/);}
  }
 }finally{writeFileSync(policy,JSON.stringify(invocation));}
});
