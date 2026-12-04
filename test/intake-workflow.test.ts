import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {intakeProject,openIntakeQuestion,routeSuggestion} from '../src/intake-workflow.ts';
import {copilotIntakeCommand} from '../src/copilot.ts';
import {backendIntakeCommand} from '../src/backend-command.ts';
import {captureInstructions,nativeAgentPrompt} from '../src/engineering-skills.ts';
import {validateIntakeReply} from '../src/planning.ts';
import {FactoryStore} from '../src/store.ts';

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

test('the shared intake guidance carries the route table once and reaches the native and file-based Orchestrator',async()=>{
  const guidance=readFileSync(resolve('roles/engineering-intake.md'),'utf8');
  assert.match(guidance,/Suggested route: <route> - <reason in a few words>\. Reply proceed, skip, or name another route\./);
  for(const route of ['diagnosing-bugs','grill-with-docs','to-spec','to-tickets','prototype','codebase-design','improve-codebase-architecture','writing-for-agents','architecture','grilling','research'])
    assert.match(guidance,new RegExp(`\\| [^\\n]*${route}`),route);
  assert.equal(guidance.match(/\| Bug or regression \|/g)?.length,1);
  assert.match(guidance,/Never suggest for follow-ups, status questions, pauses, resumes, amendments, repairs/);
  assert.match(guidance,/never a ticket per method step/);
  assert.match(guidance,/A first message that only asks a question, or a trivial fix whose exact change it states .* gets neither a suggestion nor a scope line/);
  assert.match(guidance,/never blocks local work/);
  for(const role of ['orchestrator','native-orchestrator'])
    assert.doesNotMatch(readFileSync(resolve(`roles/${role}.md`),'utf8'),/grill-with-docs/,`${role} defers to the shared intake guidance instead of repeating it`);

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
    const later=store.createIntake('p','Add CSV export');
    assert.doesNotMatch(command({...later,instructions:snapshot},project,undefined,undefined,store).stdin!,/Missing steering documents/);
    assert.match(prompt,/"ticket":\{"title"/);
    const skipped=copilotIntakeCommand({...intake,instructions:snapshot},{...project,intake:{workflow:'skip' as const}}).stdin!;
    assert.match(skipped,/intakeWorkflow: skip; no route suggestion/);
    assert.match(readFileSync(resolve('roles/engineering-intake.md'),'utf8'),/Under `skip`, make neither a suggestion nor a scope line/);
  }finally{store.close();}
});

test('intake designs state before tickets and binds architecture reconciliation to acceptance',()=>{
  const guidance=readFileSync(resolve('roles/engineering-intake.md'),'utf8');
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
