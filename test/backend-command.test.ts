import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {FactoryStore} from '../src/store.ts';
import {copilotCommand,copilotIntakeCommand} from '../src/agents/copilot.ts';
import {backendAgentCommand,backendIntakeCommand} from '../src/agents/backend-command.ts';
import type {BackendConfiguration} from '../src/agents/backend-config.ts';
import {CODEBASE_MEMORY_TOOLS,codebaseMemoryCacheRoot,codebaseMemoryProviderArgs,codebaseMemoryRuntimeRoot} from '../src/memory/codebase-memory.ts';

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-backend-command-'));
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 writeFileSync(join(root,'README.md'),'fixture\n');
 const store=new FactoryStore(join(root,'factory.sqlite'));
 const project={id:'p',repo:root,target:'main',checks:[],modelPreferences:{developer:{modelId:'legacy-model',reasoningEffort:'invalid'}}};
 store.registerProject(project);const accepted=store.accept({project:'p',outcome:'Preserve acceptance',acceptance:['Observed behavior'],dependencies:[]});
 const job=store.update(accepted.id,accepted.revision,'workspace',{workspace:{path:root,branch:'factory/job',base:'baseline'}});
 const configuration:BackendConfiguration={version:1,roles:{orchestrator:{cli:'copilot',model:'root-model',reasoning:'low'},
  developer:{cli:'codex',model:'native-codex-model',reasoning:'low'},verifier:{cli:'copilot',model:'native-copilot-model',reasoning:'high'}}};
 const commands={codex:{executable:'qualified-codex.exe',args:['native-codex-prefix']},copilot:{executable:'qualified-copilot.exe',args:['native-copilot-prefix']},
  claude:{executable:'qualified-claude.exe',args:[] as string[]}};
 return {store,project,job,configuration,commands};
}

test('missing global configuration preserves the qualified legacy command factory',()=>{
 assert.equal(backendAgentCommand(undefined,{}),copilotCommand);
 assert.equal(backendIntakeCommand(undefined,{}),copilotIntakeCommand);
});

test('configured background intake and coordination use the Orchestrator backend and preserve their exact captured brief',()=>{
 const f=fixture();try{
  const intake=f.store.createIntake(f.project.id,'Discuss the export contract before implementation.');
  for(const cli of ['copilot','codex'] as const){
   const configuration={...f.configuration,roles:{...f.configuration.roles,orchestrator:{cli,model:'configured-root',reasoning:'low'}}};
   const command=backendIntakeCommand(configuration,f.commands);
   for(const job of [undefined,f.job]){
    const actual=command(intake,f.project,job),legacy=copilotIntakeCommand(intake,f.project,job);
    assert.equal(actual.stdin,legacy.stdin);
    assert.deepEqual(actual.backend,configuration.roles.orchestrator);
    assert.equal(actual.executable,f.commands[cli].executable);
    assert.deepEqual(actual.backendCommand,f.commands[cli]);
    if(cli==='codex')assert.deepEqual(actual.args,['native-codex-prefix']);
    else{
     assert.equal(actual.nativeCopilot,true);
     assert.equal(actual.args[0],'native-copilot-prefix');
     assert.equal(actual.args[actual.args.indexOf('--model')+1],'configured-root');
     assert.equal(actual.args[actual.args.indexOf('--reasoning-effort')+1],'low');
     assert.ok(!actual.args.includes('--output-format'),'Native TUI result comes from its observed root turn');
    }
   }
  }
 }finally{f.store.close();}
});

test('configured mixed roles retain the complete assignment and select exact native executable/model tuples',()=>{
 const f=fixture();try{
  const command=backendAgentCommand(f.configuration,f.commands);
  for(const role of ['developer','verifier'] as const){
   const result=command(role,f.job,f.project),legacy=copilotCommand(role,f.job,f.project),binding=f.configuration.roles[role];
   assert.equal(result.stdin,legacy.stdin,'Use the existing role brief and pinned methods');
   assert.deepEqual(result.backend,binding);
   assert.equal(result.executable,f.commands[binding.cli].executable);
   assert.deepEqual(result.backendCommand,f.commands[binding.cli]);
   if(binding.cli==='codex'){
    assert.ok(!result.nativeCopilot);assert.deepEqual(result.args,['native-codex-prefix']);
   }else{
    assert.equal(result.nativeCopilot,true);assert.equal(result.args[0],'native-copilot-prefix');
    assert.equal(result.args[result.args.indexOf('--model')+1],binding.model);
    assert.equal(result.args[result.args.indexOf('--reasoning-effort')+1],binding.reasoning);
    assert.ok(result.args.includes('--yolo'),'Preserve accepted legacy permission controls');
   }
  }
 }finally{f.store.close();}
});

test('a missing qualified executable fails instead of using an environment or provider fallback',()=>{
 const f=fixture();try{
  assert.throws(()=>backendAgentCommand(f.configuration,{})('developer',f.job,f.project),/qualified codex executable/);
  const {cli}=f.configuration.roles.orchestrator,intake=f.store.createIntake(f.project.id,'Plan a change.');
  assert.throws(()=>backendIntakeCommand(f.configuration,{})(intake,f.project,undefined,[],f.store),new RegExp(`No qualified ${cli} executable`));
 }finally{f.store.close();}
});

test('admitted commands bind the goal; only Codex follows the admitted yolo setting',()=>{
 const f=fixture();try{
  const {configuration,commands}=f;
  const claude={cli:'claude',model:'claude-haiku-5-5',reasoning:'low'} as const;
  const configured={...configuration,roles:{...configuration.roles,developer:claude}};
  const codex={...configuration,roles:{...configuration.roles,developer:{cli:'codex',model:'native-codex-model',reasoning:'low'}}} as BackendConfiguration;
  for(const yolo of [false,true]){
   const args=yolo?['--yolo']:[];
   const launch={copilot:{...commands.copilot,args},claude:{...commands.claude,args},codex:{...commands.codex,args}};
   const copilot=backendAgentCommand(undefined,launch,true)('developer',f.job,f.project);
   const review=backendAgentCommand(configured,launch,true)('verifier',f.job,f.project);
   const author=backendAgentCommand(configured,launch,true)('developer',f.job,f.project);
   const native=backendAgentCommand(codex,launch,true)('developer',f.job,f.project);
   // Print-mode Copilot and Claude workers cannot ask: they never stop for approvals and run under the Factory guard.
   assert.ok(copilot.args.includes('--yolo'));
   assert.ok(review.args.includes('--yolo'));
   assert.equal(author.args[author.args.indexOf('--permission-mode')+1],'bypassPermissions');
   assert.equal(native.args.includes('--yolo'),yolo);
   for(const command of [copilot,review,author,native])assert.equal(command.backendAdmitted,true);
  }
 }finally{f.store.close();}
});

test('a superagent grant pins the legacy Copilot command for planning and workers',()=>{
 const f=fixture();try{
  const intake=f.store.createIntake(f.project.id,'Describe the export contract.');
  const developer=backendAgentCommand(undefined,f.commands,true,true)('developer',f.job,f.project);
  const planner=backendIntakeCommand(undefined,f.commands,true)(intake,f.project);
  for(const command of [developer,planner]){
   assert.equal(command.executable,f.commands.copilot.executable);
   assert.equal(command.args[0],f.commands.copilot.args[0]);
   assert.ok(command.args.includes('--yolo'));
  }
 }finally{f.store.close();}
});

test('codebase memory provider arguments bind the MCP server to the requesting worktree without editing user config',()=>{
 const root='C:\\workers\\job-a',otherRoot='C:\\workers\\job-b';
 const executable='C:\\Users\\worker\\AppData\\Local\\Programs\\codebase-memory-mcp\\0.12.1\\codebase-memory-mcp.exe';
 const environment={...process.env,USERPROFILE:'C:\\private\\shared-account',LOCALAPPDATA:'C:\\private\\shared-account\\AppData\\Local',
  CBM_CACHE_DIR:'C:\\private\\shared-account\\.cache\\codebase-memory-mcp'},cache=codebaseMemoryCacheRoot(environment);
 assert.deepEqual(codebaseMemoryProviderArgs('codex',root,executable,true,environment),[
  '-c','mcp_servers.herdr_factory_codebase_memory_mcp.command='+JSON.stringify(executable),
  '-c','mcp_servers.herdr_factory_codebase_memory_mcp.args=[]',
  '-c','mcp_servers.herdr_factory_codebase_memory_mcp.cwd='+JSON.stringify(root),
  '-c','mcp_servers.herdr_factory_codebase_memory_mcp.startup_timeout_sec=60',
  '-c','mcp_servers.herdr_factory_codebase_memory_mcp.enabled_tools='+JSON.stringify(CODEBASE_MEMORY_TOOLS),
  '-c','mcp_servers.herdr_factory_codebase_memory_mcp.env.CBM_CACHE_DIR='+JSON.stringify(cache),
  '-c','mcp_servers.herdr_factory_codebase_memory_mcp.env.CBM_RUNTIME_DIR='+JSON.stringify(codebaseMemoryRuntimeRoot(environment))
 ]);
 assert.deepEqual(codebaseMemoryProviderArgs('copilot',root,executable,true,environment),[
  '--additional-mcp-config='+JSON.stringify({mcpServers:{herdr_factory_codebase_memory_mcp:{type:'local',command:executable,args:[],cwd:root,tools:CODEBASE_MEMORY_TOOLS,timeout:60000,env:{CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:codebaseMemoryRuntimeRoot(environment)}}}})
 ]);
 assert.equal(CODEBASE_MEMORY_TOOLS.includes('delete_project' as typeof CODEBASE_MEMORY_TOOLS[number]),false);
 const otherCodex=codebaseMemoryProviderArgs('codex',otherRoot,executable,true,environment);
 assert.ok(otherCodex.includes('-c'));assert.ok(otherCodex.includes('mcp_servers.herdr_factory_codebase_memory_mcp.cwd='+JSON.stringify(otherRoot)));
 assert.ok(otherCodex.includes('mcp_servers.herdr_factory_codebase_memory_mcp.env.CBM_CACHE_DIR='+JSON.stringify(cache)));
 assert.ok(otherCodex.includes('mcp_servers.herdr_factory_codebase_memory_mcp.env.CBM_RUNTIME_DIR='+JSON.stringify(codebaseMemoryRuntimeRoot(environment))));
 assert.deepEqual(codebaseMemoryProviderArgs('codex',root,executable,false,environment),[]);
 const sharedCache=process.platform==='win32'?'C:\\shared\\code graph':'/srv/shared/code graph';
 assert.equal(codebaseMemoryCacheRoot({...environment,CBM_CACHE_DIR:sharedCache}),sharedCache);
});

test('Claude worker roles keep the exact brief and directory scope with Claude model, effort and guarded bypass',()=>{
 const f=fixture();try{
  const configuration:BackendConfiguration={...f.configuration,roles:{...f.configuration.roles,
   developer:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'},verifier:{cli:'claude',model:'opus',reasoning:'max'}}};
  const commands={...f.commands,claude:{executable:'qualified-claude.exe',args:['--yolo']}};
  for(const role of ['developer','verifier'] as const){
   const actual=backendAgentCommand(configuration,commands)(role,f.job,f.project,[]),legacy=copilotCommand(role,f.job,f.project,[]);
   assert.equal(actual.stdin,legacy.stdin);
   assert.equal(actual.executable,'qualified-claude.exe');
   assert.deepEqual(actual.backend,configuration.roles[role]);
   assert.equal(actual.nativeCopilot,undefined);
   const scope=legacy.args.flatMap((arg,index,all)=>arg==='--add-dir'?['--add-dir',all[index+1]!]:[]);
   assert.deepEqual(actual.args,['--model',configuration.roles[role].model,'--effort',configuration.roles[role].reasoning,'--permission-mode','bypassPermissions',...scope]);
   assert.ok(scope.length>0);
  }
  const orchestrator={...configuration,roles:{...configuration.roles,orchestrator:{cli:'claude' as const,model:'opus',reasoning:'low'}}};
  const intake=f.store.createIntake(f.project.id,'x'),turn=backendIntakeCommand(orchestrator,commands)(intake,f.project),legacy=copilotIntakeCommand(intake,f.project);
  assert.equal(turn.stdin,legacy.stdin);assert.equal(turn.executable,'qualified-claude.exe');assert.equal(turn.nativeCopilot,undefined);
  assert.deepEqual(turn.args.slice(0,6),['--model','opus','--effort','low','--permission-mode','bypassPermissions']);
  assert.ok(!turn.args.includes('--output-format'),'the print-mode worker owns its stream format');
 }finally{f.store.close();}
});
