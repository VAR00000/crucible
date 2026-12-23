import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { copilotCommand, copilotIntakeCommand } from '../src/agents/copilot.ts';
import { copilotSessionArgs } from '../src/agents/copilot-session.ts';
import { captureInstructions } from '../src/contracts/engineering-skills.ts';
import { roleInvocationPolicy } from '../src/guard/role-invocation-policy.ts';
import { loadProject } from '../src/project/project.ts';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const suiteOwnership=/the Runner runs the configured CI suites after source review/i;

for(const role of ['developer','verifier'] as const){
 test(`${role} guidance reserves configured CI suites for the Runner after source review`,t=>{
  const repo=mkdtempSync(join(tmpdir(),'hf-suite-guidance-')),projectFile=join(repo,'crucible.json');
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const checks=[{name:'Type check',executable:'npm',args:['run','check']}];
  const ci={kind:'ci',name:'Suites',provider:'github-actions',remote:'origin',branchPrefix:'crucible/ci',workflow:'ci.yml'};
  const project=(checks:unknown[])=>loadProject(projectFile,JSON.stringify({id:'fixture',repo:'.',target:'main',checks}));
  const job={id:'job',project:'fixture',phase:role==='developer'?'Working' as const:'Verifying' as const,
   revision:1,generation:1,outcome:'Implement the ticket',acceptance:[],dependencies:[],
   workspace:{path:repo,branch:'factory/job',base:'base'}};
  const withCi=copilotCommand(role,job,project([...checks,ci])).stdin!;
  assert.match(withCi,suiteOwnership);
  assert.match(withCi,role==='developer'?/run only focused tests and relevant configured checks outside those suites locally/i
   :/give the source verdict without running those suites locally or requiring local suite receipts/i);
  const withoutCi=copilotCommand(role,job,project(checks)).stdin!;
  assert.doesNotMatch(withoutCi,suiteOwnership);
  assert.match(withoutCi,role==='developer'?/a configured project check only when your change affects what it covers/i
   :/The Runner owns command execution for required checks/i);
 });
}

test('Crucible agent instructions assign local focus and configured suite gates',()=>{
 const guidance=readFileSync(new URL('../AGENTS.md',import.meta.url),'utf8');
 assert.match(guidance,/Use `npm run test:changed` for focused development verification/);
 assert.match(guidance,/`npm test -- test\/example\.test\.ts`/);
 assert.doesNotMatch(guidance,/gates every change/);
 assert.match(guidance,/The Runner executes the fast and complete suite gates through configured checks/);
});

test('Crucible manual maintenance guidance carries suite timing through merge and activation',()=>{
 const guidance=readFileSync(new URL('../docs/ENGINEERING.md',import.meta.url),'utf8');
 const policy=guidance.split(/^## Manual suite gates\r?$/m)[1]?.split(/^## /m)[0]??'';
 assert.match(policy,/`npm run test:fast`.*gates every change/);
 assert.match(policy,/complete `npm test`.*before merging to `main`.*workflow or runtime paths/);
 assert.match(policy,/complete suite.*at least once before an activation that follows several merged changes/);
 assert.match(policy,/docs-, dashboard- or prompt-only change.*activated on `test:fast` plus its own focused or browser tests/);
});

test('Developer receives the exact commands admitted by the check policy',()=>{
 const repo=process.cwd(),project={id:'fixture',repo,target:'main',checks:[
  {name:'focused',kind:'test' as const,executable:'npm',args:['test','--','file with spaces.test.js']},
  {name:'suite',kind:'test' as const,tier:'full' as const,executable:'npm',args:['test']},
 ]};
 const job={id:'job',project:project.id,phase:'Working' as const,revision:1,generation:1,outcome:'Implement the ticket',
  acceptance:[],dependencies:[],workspace:{path:repo,branch:'factory/job',base:'base'},
  instructions:captureInstructions(mkdtempSync(join(tmpdir(),'hf-check-prompt-')))};
 const prompt=copilotCommand('developer',job,project).stdin!;
 const task=JSON.parse(prompt.split('\n\nAssignment:\n')[1]!.split('\n\nBefore returning')[0]!);
 const commands=task.checks.map((check:{command:string})=>check.command);
 assert.deepEqual(task.checkScheduler,commands);
 assert.deepEqual(roleInvocationPolicy('developer',job,project).mvpChecks,commands);
});

test('verifier authority identifies candidate readiness before Runner delivery without granting implementation',()=>{
 const project={id:'fixture',repo:process.cwd(),target:'main',checks:[]};
 const job={id:'job',project:project.id,phase:'Verifying',revision:1,generation:1,outcome:'Implement and deliver the arithmetic contract',
  acceptance:['Correct behavior and delivery to local main'],dependencies:[],candidate:'candidate',workspace:{path:process.cwd(),branch:'factory/job',base:'base'}};
 const task=(value:typeof job&{effect?:'result';satisfaction?:{target:string;briefRevision:number;policyHash:string}})=>{
  const prompt=copilotCommand('verifier',value,project).stdin!;
  return JSON.parse(prompt.split('\n\nAssignment:\n')[1]!.split('\n\nBefore returning')[0]!);
 };
 const candidate=task(job);assert.equal(candidate.reviewStage,'pre-integration-candidate');
 assert.equal(candidate.candidate,'candidate');assert.equal(candidate.target.branch,'main');
 assert.doesNotMatch(candidate.executionAuthority,/delegated for implementation/);
 assert.match(candidate.executionAuthority,/runner/i);assert.match(candidate.executionAuthority,/after.*pass/i);
 assert.equal(task({...job,satisfaction:{target:'candidate',briefRevision:1,policyHash:'policy'}}).reviewStage,'existing-target');
 const authorPrompt=copilotCommand('developer',{...job,phase:'Working'},project).stdin!;
 const author=JSON.parse(authorPrompt.split('\n\nAssignment:\n')[1]!.split('\n\nBefore returning')[0]!);
 assert.match(author.executionAuthority,/isolated worktree/i);
 assert.match(author.executionAuthority,/runner.*shared.target/i);
});

test('resuming a native conversation preserves its Copilot model and reasoning selection',()=>{
  const args=copilotSessionArgs(process.cwd(),'orchestrator',{resume:true,foreground:true});
  assert.ok(!args.includes('--model'),'Resume must not replace the model selected through Copilot');
  assert.ok(!args.includes('--reasoning-effort'),'Resume must not combine a forced model with retained incompatible reasoning');
  assert.ok(!args.includes('--disable-builtin-mcps'),'The foreground keeps native integrations');
  assert.ok(!args.includes('--disable-mcp-server'),'The foreground keeps user-configured integrations');
});

test('the default Copilot command is the one this platform installs',t=>{
  const previous=process.env.COPILOT_EXECUTABLE;
  delete process.env.COPILOT_EXECUTABLE;
  t.after(()=>{if(previous!==undefined)process.env.COPILOT_EXECUTABLE=previous;});
  const snapshot=captureInstructions(mkdtempSync(join(tmpdir(),'crucible-copilot-default-')));
  const job={id:'job',outcome:'Fixture',effect:'change' as const,instructions:snapshot,acceptance:['done'],
    workspace:{path:process.cwd(),branch:'factory/fixture',base:'a'.repeat(40)}};
  const launch=copilotCommand('developer',job as never,{id:'fixture',repo:process.cwd(),target:'main',checks:[]});
  assert.equal(launch.executable,process.platform==='win32'?'copilot.exe':'copilot');
});

test('role presets reach developer, verifier and both orchestrator launch paths',()=>{
  const saved={model:process.env.HERDR_FACTORY_MODEL,reasoning:process.env.HERDR_FACTORY_REASONING_EFFORT};
  delete process.env.HERDR_FACTORY_MODEL;delete process.env.HERDR_FACTORY_REASONING_EFFORT;
  try{
    const project={id:'fixture',repo:process.cwd(),target:'delivery',checks:[]};
    const job={id:'job',project:project.id,phase:'Working' as const,revision:1,generation:1,outcome:'Example',acceptance:['Example'],dependencies:[],workspace:{path:process.cwd(),branch:'factory/job',base:'base'}};
    const intake={id:'intake',project:project.id,revision:1,messages:[],notes:'',ready:false,pending:true};
    const selected=(args:string[])=>[args[args.indexOf('--model')+1],args[args.indexOf('--reasoning-effort')+1]];
    assert.deepEqual(selected(copilotCommand('developer',job,project).args),[testModel.modelId,'medium']);
    assert.deepEqual(selected(copilotCommand('verifier',job,project).args),['gpt-6.2-astra','medium']);
    assert.deepEqual(selected(copilotIntakeCommand(intake,project).args),['gpt-6.1-sol','medium']);
    assert.deepEqual(selected(copilotIntakeCommand(intake,project,job).args),['gpt-6.1-sol','medium']);
    assert.deepEqual(selected(copilotSessionArgs(project.repo,'orchestrator')),['gpt-6.1-sol','medium']);
    const configuredModel='configured-test-model';
    process.env.HERDR_FACTORY_MODEL=configuredModel;process.env.HERDR_FACTORY_REASONING_EFFORT='none';
    for(const role of ['orchestrator','developer','verifier'] as const)
      assert.deepEqual(selected(copilotSessionArgs(project.repo,role)),[configuredModel,'none'],'An explicit model override wins over every role preset');
  }finally{
    if(saved.model===undefined)delete process.env.HERDR_FACTORY_MODEL;else process.env.HERDR_FACTORY_MODEL=saved.model;
    if(saved.reasoning===undefined)delete process.env.HERDR_FACTORY_REASONING_EFFORT;else process.env.HERDR_FACTORY_REASONING_EFFORT=saved.reasoning;
  }
});

test('independent verification receives author transcripts and can use the configured test environment', () => {
  const previousModel=process.env.HERDR_FACTORY_MODEL,previousReasoning=process.env.HERDR_FACTORY_REASONING_EFFORT;
  process.env.HERDR_FACTORY_MODEL=testModel.modelId;process.env.HERDR_FACTORY_REASONING_EFFORT='none';
  const interpreter = resolve('.tools/python-quality/Scripts/python.exe');
  const transcript = resolve('.factory/example/developer');
  const checkScript = resolve('.factory/configured-checks/check.py');
  const command = copilotCommand('verifier', {
    id: 'job', project: 'fixture', phase: 'Verifying', revision: 1, generation: 1,
    outcome: 'Preserve existing behavior', acceptance: ['Existing calls unchanged'], dependencies: [],
    workspace: { path: resolve('.factory/work'), branch: 'factory/job', base: 'base' }, candidate: 'candidate',
    development: [{ candidate: 'candidate', invocation: 'dev', directory: transcript,
      summary: 'Behavior change', evidence: ['RED then GREEN'], assumptions: ['Return type changes'] }],
  }, { id: 'fixture', repo: resolve('.factory/repo'), target: 'delivery', checks: [{
    name: 'tests', kind: 'test', executable: interpreter, args: [checkScript],
  }] });
  const prompt = command.stdin!;
  assert.equal(command.nativeCopilot,true,'Workers use the native Copilot interface in their own execution terminal');
  assert.ok(!command.args.includes('--output-format'),'The native screen must not be replaced by a JSON stream');
  assert.ok(command.args.includes('--yolo'),'An autonomous native worker cannot stop at a path/URL permission dialog');
  assert.ok(prompt,'Retained assignment arrives through stdin, outside the Windows command-line limit');
  assert.ok(!command.args.includes('-p'));
  if(previousModel===undefined)delete process.env.HERDR_FACTORY_MODEL;else process.env.HERDR_FACTORY_MODEL=previousModel;
  if(previousReasoning===undefined)delete process.env.HERDR_FACTORY_REASONING_EFFORT;else process.env.HERDR_FACTORY_REASONING_EFFORT=previousReasoning;
  assert.equal(command.args[command.args.indexOf('--model')+1],testModel.modelId);
  assert.equal(command.args[command.args.indexOf('--reasoning-effort')+1],'none');
  assert.ok(!command.args.includes('--disable-builtin-mcps'),'The verifier inherits native integrations');
  assert.ok(prompt.includes('"executionAuthority"'),'The handoff distinguishes current delegation from historical intake holds');
  assert.ok(prompt.includes('Return type changes'), 'Verifier receives author assumptions');
  assert.ok(prompt.includes(transcript.replaceAll('\\', '\\\\')), 'Verifier receives retained transcript location');
  const allowed = command.args.flatMap((arg, index) => arg === '--add-dir' ? [command.args[index + 1]] : []);
  assert.ok(allowed.includes(transcript));
  assert.ok(allowed.includes(dirname(interpreter)));
  assert.ok(allowed.includes(dirname(checkScript)), 'A configured external check must be readable by the verifier');
  assert.ok(allowed.includes(join(resolve('.factory'), 'work')));
});

test('every background role inherits commands, delegation and configured integrations',()=>{
  const project={id:'fixture',repo:process.cwd(),target:'delivery',checks:[]};
  const job={id:'job',project:project.id,phase:'Working' as const,revision:1,generation:1,outcome:'Example',acceptance:['Example'],dependencies:[],workspace:{path:process.cwd(),branch:'factory/job',base:'base'}};
  const intake={id:'intake',project:project.id,revision:1,messages:[],notes:'',ready:false,pending:true};
  for(const command of [copilotCommand('developer',job,project),copilotCommand('verifier',job,project),
    copilotIntakeCommand(intake,project),copilotIntakeCommand(intake,project,job)]){
    for(const flag of ['--available-tools','--disable-builtin-mcps','--disable-mcp-server'])
      assert.ok(!command.args.includes(flag),`Assignment capabilities must not be narrowed by ${flag}`);
  }
});

test('product source, scripts and prompts omit the retired model ID',()=>{
  const retiredModel=['gpt-6','luna'].join('-');
  function check(directory:URL){
    for(const entry of readdirSync(directory,{withFileTypes:true})){
      const path=new URL(entry.name+(entry.isDirectory()?'/':''),directory);
      if(entry.isDirectory())check(path);
      if(entry.isFile())assert.ok(!readFileSync(path,'utf8').toLowerCase().includes(retiredModel),path.pathname);
    }
  }
  for(const directory of ['src','scripts','prompts'])check(new URL('../'+directory+'/',import.meta.url));
});
