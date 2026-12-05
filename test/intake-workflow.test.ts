import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {intakeProject,openIntakeQuestion,routeSuggestion} from '../src/intake-workflow.ts';
import {copilotIntakeCommand} from '../src/copilot.ts';
import {backendIntakeCommand} from '../src/backend-command.ts';
import {captureInstructions,nativeAgentPrompt} from '../src/engineering-skills.ts';
import {validateIntakeReply} from '../src/planning.ts';
import {FactoryStore} from '../src/store.ts';
import {evaluateMvpHook,readMvpHookPolicy} from '../src/mvp-hook.ts';
import {prepareMvpHooks} from '../src/mvp-native-hooks.ts';

process.env.CRUCIBLE_READ_GUARD='enforce';

const user=(content:string)=>({role:'user' as const,content}),assistant=(content:string)=>({role:'assistant' as const,content});

test('a delegated planning reply uses legacy question cues when ownerPending is absent',()=>{
  const temporalAdmission={revision:0,namespace:'p',taskQueue:'q',fingerprint:'f',workflowId:'g',runId:'g'};
  const question=(...messages:Parameters<typeof openIntakeQuestion>[0]['messages'])=>openIntakeQuestion({temporalAdmission,messages});
  assert.equal(question(assistant('Nothing is pending in this conversation.')),undefined);
  assert.equal(question(assistant('Which format?')), 'Which format?');
  assert.equal(question(assistant('Open questions\nSelect a format.')), 'Open questions\nSelect a format.');
  assert.equal(question({...assistant('Please select a format.'),ownerPending:true}), 'Please select a format.');
  assert.equal(question({...assistant('Which format?'),ownerPending:false}),undefined);
  assert.equal(question(assistant('Which format?'),user('JSON')),undefined);
});

test('the route suggestion is due once, on the first message of an undelegated request',()=>{
  const first={messages:[user('The month totals look wrong across years')]};
  assert.equal(routeSuggestion(first,{}).due,true,'suggest is the default');
  assert.equal(routeSuggestion(first,{}).workflow,'suggest');
  const answered={messages:[...first.messages,assistant('Suggested route: diagnosing-bugs - ...'),user('proceed')]};
  assert.equal(routeSuggestion(answered,{}).due,false,'The answer to the suggestion never gets another one');
  assert.equal(routeSuggestion({messages:[]},{},'Add CSV export').due,true,'A captured unrecorded native message counts');
  assert.equal(routeSuggestion({messages:[user('Add CSV export')]},{},'and make it fast').due,false);
  for(const message of ['Add CSV export, just do it','Skip the process and fix the typo','Use diagnosing-bugs on the crash','Run grill-with-docs first'])
    assert.equal(routeSuggestion({messages:[user(message)]},{}).due,false,message);
  assert.equal(routeSuggestion({messages:[user('Add CSV export')],temporalAdmission:{} as never},{}).due,false,'Delegated work only gets amendments and status');
  assert.equal(routeSuggestion({messages:[user('Add CSV export')],jobs:['j']},{}).due,false);
  const skip=routeSuggestion(first,{intake:{workflow:'skip'}});
  assert.equal(skip.due,false);assert.match(skip.line,/without a suggestion or scope line/);
  const auto=routeSuggestion(first,{intake:{workflow:'auto'}});
  assert.equal(auto.due,true);
  assert.match(auto.line,/without asking/);
});

test('an explicit no-confirmation instruction settles this turn like project skip',()=>{
  const project={};
  const first={messages:[user('Add CSV export')]};
  const skip=routeSuggestion(first,{intake:{workflow:'skip'}});
  for(const instruction of ['please start the work without further questions','Proceed without questions.',
    'GO AHEAD WITHOUT ASKING FOR CONFIRMATION!','No need to confirm.','No need to ask for confirmation.',
    'No confirmation needed.']){
    const message=`Add CSV export. ${instruction}`;
    assert.deepEqual(routeSuggestion({messages:[user(message)]},project),skip,message);
    assert.deepEqual(routeSuggestion({messages:[]},project,message),skip,message);
  }
  const waived='Add CSV export, then proceed without further questions.';
  const followup={messages:[...first.messages,assistant('Which format?')]};
  assert.deepEqual(routeSuggestion(followup,{intake:{workflow:'auto'}},waived),skip);
  assert.equal(routeSuggestion({messages:[user(waived)]},project,'Also include headers.').workflow,'suggest');
  for(const message of ['Add CSV export.','Add CSV export and proceed.',
    'Add CSV export. Do not proceed without further questions.',
    'Add a label that says "No confirmation needed."'])
    assert.equal(routeSuggestion({messages:[user(message)]},project).due,true,message);
  assert.match(skip.line,/asking only a question that blocks it/);
});

test('intake and coordination guard admit supplied sources without granting adjacent state',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-intake-guard-'));
  const repo=join(root,'repo'),issueDirectory=join(root,'issue'),coordinationDirectory=join(root,'coordination');
  const rulesDirectory=join(root,'rules'),checkout=join(root,'assignment');
  for(const path of [repo,issueDirectory,coordinationDirectory,rulesDirectory,checkout])mkdirSync(path);
  const source=join(issueDirectory,'issue.json'),projectFile=join(repo,'project.txt'),rules=join(rulesDirectory,'house.md');
  const evidence=join(coordinationDirectory,'stdout.log'),assignmentFile=join(checkout,'source.txt');
  const privateFile=join(root,'private.txt'),neighbor=join(issueDirectory,'unrelated.log'),otherRule=join(rulesDirectory,'unrelated.md');
  for(const path of [source,projectFile,rules,evidence,assignmentFile,privateFile,neighbor,otherRule])writeFileSync(path,'fixture');
  const instructions=captureInstructions(root),instruction=join(instructions.directory,'roles','orchestrator.md');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[],architecture:{rules}};
    store.registerProject(project);
    const job=store.accept({project:project.id,outcome:'Update export',acceptance:['Read contract'],dependencies:[]});
    const assigned={...job,instructions,workspace:{path:checkout,branch:'factory/fixture',base:'base'}};
    const intake={...store.createIntake(project.id,'Inspect export'),instructions,sources:[{message:0,url:'https://example.com/issues/1',
      invocation:'issue',status:'read' as const,observedAt:'fixture',directory:issueDirectory,file:source}]};
    const coordination={job:job.id,reason:'Read the check output',evidence:['output'],invocation:'author',directory:coordinationDirectory};
    for(const cli of ['copilot','codex','claude'] as const){
      const binding={cli,model:cli==='claude'?'claude-haiku-5-5':'gpt-6-luna',reasoning:'low'} as const;
      const commands={[cli]:{executable:process.execPath,args:[]}};
      const command=backendIntakeCommand({version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}},commands);
      for(const active of [false,true]){
        const id=`${cli}-${active}`;
        const invocation={id,cwd:repo,directory:join(root,id),...command(active?{...intake,coordination}:intake,project,active?assigned:undefined)};
        const guard=prepareMvpHooks(invocation);
        assert.ok(guard,cli+' needs its intake hook');
        const policy=readMvpHookPolicy(guard.policy);
        const call=(tool:string,args:object)=>evaluateMvpHook(policy,cli,cli==='copilot'?{toolName:tool,toolArgs:args,cwd:repo}
          :{hook_event_name:'PreToolUse',tool_name:tool,tool_input:args,cwd:repo});
        const read=(file:string)=>call(cli==='copilot'?'view':'Read',{file_path:file}).allowed;
        assert.equal(policy.mode,'answer');
        assert.equal(read(projectFile),true);
        assert.equal(read(source),true);
        assert.equal(read(instruction),true);
        assert.equal(read(evidence),active);
        assert.equal(read(assignmentFile),active);
        assert.equal(read(rules),!active);
        for(const file of [privateFile,neighbor,otherRule])assert.equal(read(file),false,file);
        assert.equal(call(cli==='copilot'?'powershell':'Bash',{command:'git add project.txt'}).allowed,false);
        assert.equal(call('Write',{file_path:projectFile,content:'changed'}).allowed,false);
      }
    }
  }finally{store.close();}
});

test('the shared intake guidance carries the route table once and reaches the native and file-based Orchestrator',async()=>{
  const guidance=readFileSync(resolve('prompts/roles/engineering-intake.md'),'utf8');
  assert.match(guidance,/latest message with `superagentDecision`.*`start:false`/);
  assert.match(guidance,/Suggested route: <route> - <reason in a few words>\. Reply proceed, skip, or name another route\./);
  for(const route of ['diagnosing-bugs','grill-with-docs','to-spec','to-tickets','prototype','codebase-design','improve-codebase-architecture','writing-for-agents','architecture','grilling','research'])
    assert.match(guidance,new RegExp(`\\| [^\\n]*${route}`),route);
  assert.equal(guidance.match(/\| Bug or regression \|/g)?.length,1);
  assert.match(guidance,/Never suggest for follow-ups, status questions, pauses, resumes, amendments, repairs/);
  assert.match(guidance,/never a ticket per method step/);
  assert.match(guidance,/A first message that only asks a question, or a trivial fix whose exact change it states .* gets neither a suggestion nor a scope line/);
  assert.match(guidance,/never blocks local work/);
  for(const role of ['orchestrator','native-orchestrator'])
    assert.doesNotMatch(readFileSync(resolve(`prompts/roles/${role}.md`),'utf8'),/grill-with-docs/,`${role} defers to the shared intake guidance instead of repeating it`);

  const root=mkdtempSync(join(tmpdir(),'hf-intake-workflow-')),repo=join(root,'repo');mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  const snapshot=captureInstructions(root);
  const native=nativeAgentPrompt(snapshot);
  assert.ok(native.includes('| Bug or regression | diagnosing-bugs'),'Native Copilot, Codex and Claude Orchestrators receive the table');
  assert.match(native,/\[diagnosing-bugs\]\([^)]+SKILL\.md\)/,'Every route skill is an exact bundled reference');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
    const intake=store.createIntake('p','The report month totals look wrong across years');
    const command=backendIntakeCommand(undefined,{});
    const prompt=command({...intake,instructions:snapshot},project,undefined,undefined,store).stdin!;
    assert.ok(prompt.includes('| Bug or regression | diagnosing-bugs'),'The file-based intake receives the same table');
    assert.match(prompt,/\[diagnosing-bugs\]\([^)]+SKILL\.md\)/);
    assert.match(prompt,/intakeWorkflow: suggest; if this is new work beyond a question or a trivial stated fix, reply with the one-line route suggestion/);
    assert.match(prompt,/first reply.*ARCHITECTURE\.md.*CONTEXT\.md.*GLOSSARY\.md.*docs\/adr\/.*\.factory\/lessons\.md/);
    const later=store.createIntake('p','Add CSV export. Please start the work without further questions.');
    const direct=command({...later,instructions:snapshot},project,undefined,undefined,store).stdin!;
    assert.doesNotMatch(direct,/Missing steering documents/);
    assert.match(direct,/intakeWorkflow: skip; no route suggestion on this turn; settle the ticket without a suggestion or scope line, asking only a question that blocks it/);
    assert.match(prompt,/"ticket":\{"title"/);
    const skipped=copilotIntakeCommand({...intake,instructions:snapshot},{...project,intake:{workflow:'skip' as const}}).stdin!;
    assert.match(skipped,/intakeWorkflow: skip; no route suggestion/);
    assert.match(readFileSync(resolve('prompts/roles/engineering-intake.md'),'utf8'),/Under `skip`, make neither a suggestion nor a scope line/);
  }finally{store.close();}
});

test('planning prompts describe the controlled hand-off once and leave open decisions with the owner',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-intake-handoff-'));
  const instructions=captureInstructions(root);
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo:root,target:'main',checks:[],intake:{workflow:'skip' as const}};
    store.registerProject(project);
    const intake={...store.createIntake('p','Implement CSV export'),instructions};
    const job=store.accept({project:'p',outcome:'Implement CSV export',acceptance:['Exports CSV'],dependencies:[]});
    const controlled=copilotIntakeCommand(intake,project).stdin!.split('\nContext:\n')[0]!;
    const active=copilotIntakeCommand(intake,project,job).stdin!.split('\nContext:\n')[0]!;
    const native=nativeAgentPrompt(instructions);
    const handoff=/returning ready:true and start:true/g;
    for(const prompt of [controlled,active,native]){
      assert.doesNotMatch(prompt,/explicit implementation (?:command|delegation)|explicit delegation|ask the owner for a go-ahead when the plan is ready|the human starts it explicitly/i);
      assert.match(prompt,/ownerPending:true.*open question/);
    }
    assert.equal([...controlled.matchAll(handoff)].length,1);
    const contract=controlled.split('Factory intake interface:\n')[1]!;
    assert.match(contract,/returning ready:true and start:true with a brief is the hand-off\. No tool or command is needed\. The runner files the ticket and starts the Developer\./);
    assert.match(contract,/ready and start in context show the previous turn's state/);
    assert.match(contract,/Ask the owner any unresolved material question in message/);
    assert.doesNotMatch(active,handoff);
    assert.doesNotMatch(native,handoff);
    assert.match(native,/The runner starts a settled goal automatically/);
    assert.match(native,/`discussionOnly:true`.*persists across turns/);
  }finally{store.close();}
});

test('intake designs state before tickets and binds architecture reconciliation to acceptance',()=>{
  const guidance=readFileSync(resolve('prompts/roles/engineering-intake.md'),'utf8');
  assert.match(guidance,/state model before writing tickets, even when intake skips a route/);
  assert.match(guidance,/For every behaviour-changing ticket, include reconciling `ARCHITECTURE\.md` and the affected ADR in acceptance/);
  assert.match(guidance,/complete text, unchanged, in `documents:[^\n]+commits these files verbatim as the first commit/);
});

test('a planning turn uses the project file given to intake, so its intake.workflow applies',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-intake-project-')),repo=join(root,'repo');mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const registered={id:'p',repo,target:'main',checks:[]};store.registerProject(registered);
    const intake=store.createIntake('p','Add CSV export',{backend:null,project:{...registered,intake:{workflow:'auto' as const}}});
    assert.equal(intakeProject(store,intake).intake?.workflow,'auto');
    assert.equal(intakeProject(store,store.createIntake('p','Other')).intake,undefined);
  }finally{store.close();}
});

test('intake replies keep validated ticket text or an existing ticket reference',()=>{
  const brief={outcome:'Fix totals',acceptance:['Totals per year and month'],dependencies:[]};
  assert.deepEqual(validateIntakeReply({message:'m',notes:'n',ready:true,brief:{...brief,ticket:{title:'T',body:'B'}}},false).brief?.ticket,{title:'T',body:'B'});
  assert.deepEqual(validateIntakeReply({message:'m',notes:'n',ready:true,brief:{...brief,ticket:{ref:'#4'}}},false).brief?.ticket,{ref:'#4'});
  assert.throws(()=>validateIntakeReply({message:'m',notes:'n',ready:true,brief:{...brief,ticket:{title:''}}},false),/ticket/);
  assert.throws(()=>validateIntakeReply({message:'m',notes:'n',ready:true,brief,plan:[{key:'a',outcome:'o',acceptance:['a'],covers:[0],dependencies:[],ticket:{labels:'x'}}]},false),/ticket/);
});

test('both planning and active replies retain the explicit owner-pending signal',()=>{
  for(const active of [false,true]){
    const reply={message:'CSV is supported.',notes:'CSV',ready:false};
    for (const ownerPending of [false,true])
      assert.equal(Reflect.get(validateIntakeReply({...reply,ownerPending},active),'ownerPending'),ownerPending);
    assert.equal(Reflect.get(validateIntakeReply(reply,active),'ownerPending'),undefined);
  }
});

test('a bare go-ahead on a settled brief starts the work; anything more is a conversation',async()=>{
  const {isGoAhead}=await import('../src/planning.ts');
  for(const message of ['proceed','Proceed.','skip','go ahead','yes','just do it'])assert.equal(isGoAhead(message),true,message);
  for(const message of ['proceed, but keep floats',"don't proceed",'what does skip mean?',undefined])assert.equal(isGoAhead(message),false,String(message));
});
