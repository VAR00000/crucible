import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {GitDelivery} from '../src/project/git.ts';
import {evaluateMvpHook,mvpHookResponse,type MvpHookPolicy} from '../src/guard/mvp-hook.ts';

process.env.CRUCIBLE_READ_GUARD='enforce';

const state=mkdtempSync(join(tmpdir(),'hf-claude-guard-'));
const snapshot=captureInstructions(state);
for(const directory of ['src','test'])mkdirSync(join(state,directory));
for(const file of ['src/app.ts','src/csv.js','README.md','a.ts'])writeFileSync(join(state,file),'fixture');
const git=new GitDelivery();
await git.command(state,'init','-b','main');
for(const message of ['base','head'])
 await git.command(state,'-c','user.name=Fixture','-c','user.email=test@example.com','commit','--allow-empty','-m',message);
const policy=(mode:'review'|'change',extra:Partial<MvpHookPolicy>={}):MvpHookPolicy=>({version:1,mode,cwd:state,invocation:'invocation-1',snapshot,allowedPaths:null,git:{branch:'main'},...extra});
const pre=(tool_name:string,tool_input:Record<string,unknown>)=>({hook_event_name:'PreToolUse',session_id:'s',cwd:state,tool_name,tool_input,tool_use_id:'toolu_1'});

test('Claude file edits stay inside the owned workspace and are denied to a Verifier',()=>{
 for(const [tool,input] of [['Edit',{file_path:join(state,'src/app.ts'),old_string:'a',new_string:'b'}],['Write',{file_path:join(state,'src/new.ts'),content:'x'}],
  ['NotebookEdit',{notebook_path:join(state,'n.ipynb'),new_source:'x'}]] as const){
  assert.equal(evaluateMvpHook(policy('change'),'claude',pre(tool,input)).allowed,true,tool);
  assert.equal(evaluateMvpHook(policy('review',{codeOnlyReview:true}),'claude',pre(tool,input)).allowed,false,tool);
 }
 const outside=evaluateMvpHook(policy('change'),'claude',pre('Write',{file_path:join(tmpdir(),'elsewhere.ts'),content:'x'}));
 assert.equal(outside.allowed,false);assert.match(outside.reason!,/outside the assigned workspace/);
 assert.equal(evaluateMvpHook(policy('change',{allowedPaths:['src/app.ts']}),'claude',pre('Edit',{file_path:join(state,'src/other.ts'),old_string:'a',new_string:'b'})).allowed,false);
});

test('Claude read tools and static shell reads are permitted for independent review',()=>{
 const review=policy('review',{codeOnlyReview:true});
 for(const [tool,input] of [['Read',{file_path:join(state,'src/app.ts')}],['Glob',{path:'src',pattern:'**/*.ts'}],['Grep',{path:'src',pattern:'TODO'}],
  ['Bash',{command:'git diff --no-ext-diff --no-textconv HEAD~1'}],['PowerShell',{command:'git rev-parse HEAD'}]] as const)
  assert.equal(evaluateMvpHook(review,'claude',pre(tool,input)).allowed,true,tool);
 for(const [tool,input] of [['Bash',{command:'rm -rf src'}],['PowerShell',{command:'Remove-Item src -Recurse'}],['Agent',{prompt:'x',subagent_type:'general-purpose'}],
  ['WebFetch',{url:'https://example.com'}],['mcp__other__write',{}]] as const)
  assert.equal(evaluateMvpHook(review,'claude',pre(tool,input)).allowed,false,tool);
});

test('Claude guard rejects other events and malformed payloads, and denies with the Claude PreToolUse shape',()=>{
 assert.equal(evaluateMvpHook(policy('change'),'claude',{...pre('Read',{file_path:'x'}),hook_event_name:'UserPromptSubmit'}).allowed,false);
 assert.equal(evaluateMvpHook(policy('change'),'claude',{hook_event_name:'PreToolUse',tool_input:{}}).allowed,false);
 assert.equal(mvpHookResponse('claude',{allowed:true}),undefined);
 assert.deepEqual(mvpHookResponse('claude',{allowed:false,reason:'no'}),{hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'no'}});
});

test('the hook CLI accepts the claude host and fails closed',()=>{
 const policyPath=join(state,'policy.json');writeFileSync(policyPath,JSON.stringify(policy('review',{codeOnlyReview:true})));
 const cli=fileURLToPath(new URL('../src/mvp-hook-cli.ts',import.meta.url));
 const run=(input:string)=>spawnSync(process.execPath,[cli,'claude',policyPath],{input,encoding:'utf8',windowsHide:true});
 const denied=run(JSON.stringify(pre('Write',{file_path:join(state,'a.ts'),content:'x'})));
 assert.equal(denied.status,0,denied.stderr);
 assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision,'deny');
 assert.equal(run(JSON.stringify(pre('Read',{file_path:join(state,'a.ts')}))).stdout.trim(),'');
 assert.equal(JSON.parse(run('not json').stdout).hookSpecificOutput.permissionDecision,'deny');
 assert.equal(run(JSON.stringify({...pre('Read',{}),hook_event_name:'PostToolUse',tool_response:{}})).stdout.trim(),'');
});

test('a Verifier may compose read-only shell commands but no part may write or execute',()=>{
 const review=policy('review',{codeOnlyReview:true});
 const bash=(command:string)=>evaluateMvpHook(review,'claude',pre('Bash',{command})).allowed;
 for(const command of ['git diff --no-ext-diff --no-textconv HEAD~1; grep -n parseCsv src/csv.js',
  'git log --oneline -5 && cat README.md | head -40','grep -rn "top" src || echo none','sed -n 10,40p src/csv.js','rg --files -g "*.js" src',
  'git status --porcelain && git rev-parse --short HEAD','ls test | wc -l'])
  assert.equal(bash(command),true,command);
 for(const command of ['git diff --no-ext-diff --no-textconv HEAD; rm -rf src','cat README.md > copy.md','grep x src && npm test',
  'cat $(node payload.js)','find . -name x -delete','sed -i s/a/b/ src/csv.js','sort -o out.txt src/csv.js','ls & npm test','echo "unterminated'])
  assert.equal(bash(command),false,command);
 assert.match(evaluateMvpHook(review,'claude',pre('Bash',{command:'npm test'})).reason!,/execute only in Developer change mode/);
 // The Verifier often prefixes its own workspace; that is not a write.
 assert.equal(bash("cd '"+state+"' && git --no-pager diff --no-ext-diff --no-textconv HEAD~1 && cat src/csv.js"),true);
 assert.equal(bash("git -C '"+state+"' --no-pager diff --no-ext-diff --no-textconv HEAD~1"),true);
 assert.equal(bash(`cd ${tmpdir()} && cat x`),false,'another directory is not the workspace');
 assert.equal(bash(`git -C ${tmpdir()} log`),false);
});
