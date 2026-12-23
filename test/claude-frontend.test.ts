import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assertClaudeParent,claudeForegroundLaunch,claudeHookCapture,CLAUDE_FACTORY_SERVER} from '../src/agents/claude-frontend.ts';
import {CODEBASE_MEMORY_SERVER} from '../src/memory/codebase-memory.ts';

function launch(extra:{args?:string[];resuming?:boolean;memory?:boolean}={}){
 const directory=mkdtempSync(join(tmpdir(),'hf-claude-frontend-')),session=randomUUID();
 const result=claudeForegroundLaunch({directory,bindingPath:join(directory,'binding.json'),session,resuming:extra.resuming??false,name:'Orchestrator · repo',
  backend:{cli:'claude',model:'claude-opus-5-5',reasoning:'medium'},command:{executable:'claude.exe',args:extra.args??[]},
  systemPrompt:'ROLE PROMPT',initialPrompt:'Load factory-context.',addDirectories:['C:/workflow'],...(extra.memory?{codebaseMemory:{executable:'C:/cbm.exe'}}:{})});
 return {directory,session,...result};
}

test('the Claude Orchestrator launches an attended native session with factory hooks, tools and its role prompt',()=>{
 const {directory,session,executable,args}=launch();
 assert.equal(executable,'claude.exe');
 const value=(flag:string)=>args[args.indexOf(flag)+1]!;
 assert.equal(value('--model'),'claude-opus-5-5');assert.equal(value('--effort'),'medium');
 assert.equal(value('--session-id'),session);assert.equal(value('--name'),'Orchestrator · repo');
 assert.equal(value('--permission-mode'),'default','a human attends the foreground; nothing is silently bypassed');
 assert.equal(readFileSync(value('--append-system-prompt-file'),'utf8'),'ROLE PROMPT');
 assert.deepEqual(args.slice(-2),['--','Load factory-context.'],'variadic flags cannot swallow the bootstrap prompt');
 const allowed=args.slice(args.indexOf('--allowedTools')+1,args.indexOf('--add-dir'));
 assert.deepEqual(allowed,[`mcp__${CLAUDE_FACTORY_SERVER}`,`mcp__${CODEBASE_MEMORY_SERVER}`,'Read','Glob','Grep']);
 const hooks=JSON.parse(readFileSync(join(value('--plugin-dir'),'hooks','hooks.json'),'utf8')).hooks;
 assert.match(hooks.UserPromptSubmit[0].hooks[0].command,/native-bridge\.(ts|js)" "claude-hook" ".*binding\.json"$/);
 assert.match(hooks.Stop[0].hooks[0].command,/native-bridge\.(ts|js)" "claude-stop" ".*binding\.json"$/);
 const mcp=JSON.parse(readFileSync(value('--mcp-config'),'utf8')).mcpServers;
 assert.ok(args.includes('--strict-mcp-config'),'only the factory MCP servers load, not personal connectors');
 assert.deepEqual(Object.keys(mcp),[CLAUDE_FACTORY_SERVER]);
 assert.match(mcp[CLAUDE_FACTORY_SERVER].args[0],/claude-mcp\.(ts|js)$/);
 assert.equal(mcp[CLAUDE_FACTORY_SERVER].args[1],join(directory,'binding.json'));
});

test('resume continues the retained session, --yolo maps to bypass, and Codebase Memory joins the MCP configuration',()=>{
 const {session,args}=launch({resuming:true,args:['--yolo'],memory:true});
 assert.equal(args[args.indexOf('--resume')+1],session);
 assert.ok(!args.includes('--session-id')&&!args.includes('--name')&&!args.includes('--yolo'));
 assert.equal(args[args.indexOf('--permission-mode')+1],'bypassPermissions');
 const mcp=JSON.parse(readFileSync(args[args.indexOf('--mcp-config')+1]!,'utf8')).mcpServers;
 assert.equal(mcp[CODEBASE_MEMORY_SERVER].command,'C:/cbm.exe');
});

test('the factory bridge serves only the bound Claude process and hook payloads map onto native capture',()=>{
 const owner={childPid:42,childIdentity:'id-42'};
 assert.doesNotThrow(()=>assertClaudeParent(owner,42,()=>'id-42'));
 assert.throws(()=>assertClaudeParent(owner,43,()=>'id-42'),/bound native parent/);
 assert.throws(()=>assertClaudeParent(owner,42,()=>'reused-pid'),/bound native parent/);
 assert.throws(()=>assertClaudeParent({},42,()=>'id-42'),/not yet bound/);
 assert.deepEqual(claudeHookCapture({hook_event_name:'UserPromptSubmit',session_id:'s',cwd:'C:/repo',prompt:'status?',transcript_path:'x'}),
  {sessionId:'s',cwd:'C:/repo',prompt:'status?'});
 assert.throws(()=>claudeHookCapture({hook_event_name:'Stop',session_id:'s',cwd:'c',prompt:'p'}),/UserPromptSubmit/);
});
