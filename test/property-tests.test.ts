import './require-harness.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {FactoryStore} from '../src/store.ts';
import {copilotCommand,copilotIntakeCommand} from '../src/agents/copilot.ts';
import {propertyTestGuidance} from '../src/checks/property-tests.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {checkKinds,loadProject,parseProjectChecks,type Project} from '../src/project/project.ts';
import {preparePolicy} from '../src/temporal/policy.mjs';
import {verificationPolicyHash} from '../src/checks/verification-policy.ts';
import {ruleChecks} from '../src/dashboard/dashboard-rules-data.ts';
import {rulesView} from '../src/dashboard/dashboard-rules.ts';
import {goalView} from '../src/dashboard/dashboard-model.ts';
import {NOW,event,goal,outcome} from './dashboard-facts.ts';
import {rulesFacts} from './dashboard-rules-fixture.ts';
import {recordAttempt} from '../src/temporal/ticket-decisions.ts';
import {terminalEvents} from '../src/work/temporal-workflow-reports.ts';
import {checkResults} from '../tools/dashboard/view.js';

test('planning, building and review get the property-test instructions only where they can matter',()=>{
  const root=mkdtempSync(join(tmpdir(),'property-roles-')),repo=join(root,'repo');
  mkdirSync(repo);
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,stdio:'ignore'});
  const commit=()=>{git('add','.');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','Change');};
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    git('init','-b','main');writeFileSync(join(repo,'README.md'),'Shop');commit();
    const instructions=captureInstructions(root);
    const project:Project={id:'shop',repo,target:'main',checks:[]};
    store.registerProject(project);
    const plan=(request:string)=>copilotIntakeCommand({...store.createIntake(project.id,request),instructions},project).stdin!;
    const planner=/amounts, permissions, states, retries.*"property test".*a check of its own.*Add no ticket and no criterion.*property-testing\/SKILL\.md/;
    const none=/property-testing skill/;
    assert.doesNotMatch(plan('Add a contact page'),none,'Every other plan stays as it was');
    assert.match(plan('Add an invariant: refunds never exceed the payment'),planner);
    assert.match(plan('Back refunds with a property-based test'),planner);
    for(const near of ['Show property testimonials on listings','Add a property tester role'])assert.doesNotMatch(plan(near),none,near);
    mkdirSync(join(repo,'docs/invariants'),{recursive:true});
    writeFileSync(join(repo,'docs/invariants/orders.md'),'# Orders\n\n## Refunds\n\nNo rule yet.\n');commit();
    assert.doesNotMatch(plan('Add a contact page'),none,'A document that only has warnings');
    writeFileSync(join(repo,'docs/invariants/orders.md'),'# Orders\n\n## REFUND-001\n\n**Refunds never add up to more than the payment.**\n');
    commit();
    assert.match(plan('Add a contact page'),planner,'A project with invariants');

    const job={id:'job',project:'shop',phase:'Working',revision:1,generation:1,outcome:'Fix the refund',acceptance:['It never exceeds the payment'],dependencies:[],
      workspace:{path:repo,branch:'factory/job',base:'base'},instructions} as unknown as Parameters<typeof copilotCommand>[1];
    for(const [role,text] of [['developer',/asks for a property test.*property-testing\/SKILL\.md/],['verifier',/asserts the claim itself.*property-testing\/SKILL\.md/]] as const){
      const input=(change={},checks:Project['checks']=[])=>copilotCommand(role,{...job,...change},{...project,checks}).stdin!;
      assert.doesNotMatch(input(),none,role);
      if(role==='developer'){
        assert.doesNotMatch(input(),/One exception/);
        assert.match(input({acceptance:['A property test of the refund']}),/Only the bootstrap ticket may edit project configuration\. One exception: add a check with `\\"kind\\": \\"property\\"`/,
          'It may declare the check that it is asked for');
      }
      assert.match(input({acceptance:['A property test shows that refunds never exceed the payment']}),text);
      assert.match(input({ownerRequest:['Back REFUND-001 with a property test']}),text,'The owner asked, acceptance left it out');
      assert.match(input({},[{name:'REFUND-001 property tests',kind:'test',executable:'node',args:['test.mjs']}]),text);
      assert.match(input({},[{name:'REFUND-001',kind:'test',property:true,executable:'node',args:['test.mjs']}]),text,'Its kind is enough');
    }
    const path=/property-testing skill first: (.*?SKILL\.md)/.exec(plan('Add a contact page'))![1]!;
    assert.match(readFileSync(path,'utf8'),/^name: property-testing$/m);
    // Work captured by a version without the skill keeps its original input.
    assert.equal(propertyTestGuidance('developer',[],['A property test'],join(root,'older')),'');
  }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

const command={executable:'node',args:['-e','0']};

test('the ticket that adds a property test runs it as a check of its own',async()=>{
  const root=mkdtempSync(join(tmpdir(),'property-policy-')),repo=join(root,'repo'),file=join(repo,'crucible.json');
  mkdirSync(repo);
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',...args],{cwd:repo,encoding:'utf8'}).trim();
  const commit=(checks:object[],more={})=>{
    writeFileSync(file,JSON.stringify({id:'shop',repo:'.',target:'main',checks,...more}));
    git('add','.');git('commit','-qm','Change');
    return git('rev-parse','HEAD');
  };
  const property={name:'REFUND-001 property test',kind:'property',...command},tests={name:'tests',...command};
  const evidence={appEvidence:{...command,when:'all'}};
  try{
    git('init','-q','-b','main');
    const base=commit([tests],evidence),project=loadProject(file);
    const names=async(candidate:string,captured:Project=project)=>{
      const policy=await preparePolicy({id:'author',directory:join(root,'author'),cwd:repo},candidate,base,captured,true,'workspace');
      assert.equal(policy.policyHash,verificationPolicyHash(captured),'Receipts bind the candidate, so tickets of one goal still integrate together');
      return policy.checks?.map(check=>check.property?check.checkName+'!':check.checkName);
    };
    assert.deepEqual(await names(base),['tests','app evidence']);
    // Only property tests are added; every other new check waits for the owner. The capture still runs last.
    const added=commit([tests,{name:'lint',...command},property],evidence);
    assert.deepEqual(await names(added),['tests','REFUND-001 property test!','app evidence']);
    assert.deepEqual(await names(added,{...project,configFile:join(root,'outside.json')}),['tests','app evidence'],'A project file outside the repository');
    // A captured check keeps its command, whatever the candidate declares under its name.
    const captured=loadProject(file);
    commit([{...property,name:'tests',args:['-e','1']},{...property,args:['-e','1']}]);
    const policy=await preparePolicy({id:'author',directory:join(root,'author'),cwd:repo},git('rev-parse','HEAD'),base,captured,true,'workspace');
    assert.deepEqual(policy.checks?.slice(0,3).map(check=>check.args),[command.args,command.args,command.args]);
    assert.equal(policy.checks?.length,captured.checks.length);
    // What an earlier ticket of the goal delivered stays as delivered, whatever a later one makes of it.
    const run=async(from:string,checks:object[],more={})=>{
      const head=commit(checks,more);
      return preparePolicy({id:'author',directory:join(root,'author'),cwd:repo},head,from,{...project,...more},true,'target');
    };
    for(const later of [[tests],[tests,{...property,kind:'test'}],[tests,{...property,args:['-e','process.exit(0)']}]])
      assert.deepEqual((await run(added,later)).checks?.filter(check=>check.property).map(check=>[check.checkName,check.args]),[[property.name,command.args]]);
    // The owner has not approved it yet: it can't take longer than the project allows, or claim a result of another base.
    const limits={timeouts:{check:60_000}};
    for(const [asked,kept] of [[0,60_000],[90_000,60_000],[5_000,5_000]] as const){
      const own=(await run(base,[tests,{...property,timeoutMs:asked,crossBaseInputs:{exclude:['a.md']}}],limits)).checks!.find(check=>check.property)!;
      assert.equal(own.timeoutMs,kept);
      assert.equal(own.crossBaseInputs,undefined);
    }
    assert.match((await run(base,[tests,property,{...property,args:['-e','1']}])).finding??'',/two property checks named "REFUND-001 property test"/);
    writeFileSync(file,'{');git('commit','-qam','Broken');
    assert.deepEqual(await names(git('rev-parse','HEAD')),['tests','app evidence'],'Capture reports a file that does not load');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('each kind of check has its own label and its own result',()=>{
  const lean={name:'proof',kind:'lean',proof:'Refund.lean',theorems:['safe'],conformance:'check.mjs',sha256:'0'.repeat(64)};
  const declared:Record<(typeof checkKinds)[number],object>={
    test:{name:'tests',...command},property:{name:'REFUND-001 property test',kind:'property',...command},lean,
    affected:{name:'affected',kind:'affected',components:[{paths:['src/'],...command}],default:[command]},
    ci:{name:'pipeline',kind:'ci',provider:'github-actions',remote:'origin',branchPrefix:'ci',workflow:'ci.yml'}};
  const measured={coverage:{...command,report:'lcov.info'},mutation:command,appEvidence:{...command,when:'all'}};
  const project=parseProjectChecks({checks:checkKinds.map(kind=>declared[kind]),...measured});
  const shown=ruleChecks(project),label=(name:string)=>shown.find(check=>check.name===name)?.kind;
  assert.deepEqual([label('tests'),label('REFUND-001 property test'),label('proof'),label('affected'),label('pipeline'),label('coverage'),label('mutation'),label('app evidence')],
    ['check','property test','Lean proof','affected check','hosted CI','coverage','mutation','app evidence']);
  assert.equal(shown.length,checkKinds.length+Object.keys(measured).length,'None is folded into another');
  assert.match(shown.find(check=>check.name==='proof')!.tool,/^Refund\.lean · safe · check\.mjs$/);

  // On the project page: its own row with its own runs and failures, linked to the invariant it proves.
  const now=Date.parse('2026-12-20T12:00:00Z'),facts=rulesFacts(now),append=facts.checks.find(check=>check.name==='LEDGER-001 append test')!;
  const before=rulesView(facts);
  assert.equal(before.deliveries[0]!.property,'not configured');
  append.kind='property test';
  try{
    const view=rulesView(facts),row=view.health.checks.find(check=>check.name===append.name)!;
    assert.deepEqual([row.kind,row.proves,row.runs,row.failures],['property test','LEDGER-001',9,1]);
    assert.equal(view.deliveries[0]!.property,'fixed','It failed in the first round, while the other checks passed');
  }finally{append.kind='check';}

  // On the ticket: its own line, also when its name does not say what it is.
  const run=(position:number,name:string,stage:string,property?:true)=>event(stage,10-position,'a/check-'+position,
    {check:{phase:'candidate',position,total:2,tier:'fast',name,...(property?{property}:{})}});
  const shownOn=goalView(goal({outcomes:[outcome({events:[event('Working',30),event('Submitted',20),
    run(1,'tests','CheckPassed'),run(2,'REFUND-001','CheckFailed',true)]})]}),NOW).outcomes[0]!;
  assert.deepEqual(checkResults(shownOn).lines,
    ['tests (candidate) · passed','REFUND-001, property test (candidate) · failed']);

  // A new one that passes has to fail on the old version. That is no failure of this ticket.
  const old=event('CheckFailed',5,'a/check-2-old-7f8f972a-44d9-4d97-9bd0-7766da191d8e',{check:{phase:'candidate',position:2,total:2,tier:'fast',name:'REFUND-001',property:true}});
  const proven=goalView(goal({outcomes:[outcome({events:[event('Working',30),event('Submitted',20),
    run(1,'tests','CheckPassed'),run(2,'REFUND-001','CheckPassed',true),old]})]}),NOW).outcomes[0]!;
  assert.deepEqual(checkResults(proven).lines,['tests (candidate) · passed','REFUND-001, property test (candidate) · passed',
    'REFUND-001, property test, on the old version (candidate) · failed, as it should']);
  assert.notEqual(proven.pipeline.find(step=>step.name==='Checks')!.state,'failed');

  // A round that was repaired since still says what kind of check failed in it.
  const failed={invocation:'a/check-2',name:'REFUND-001',property:true,candidate:'c',base:'b',state:'failed',exitCode:1,directory:'a/check-2',tier:'fast'};
  const run1={currentReview:{base:'b'},owner:{id:'a'},amendments:{applied:0},repairHistory:[],attemptSequence:0} as unknown as Parameters<typeof recordAttempt>[0];
  recordAttempt(run1,{checks:[failed]} as unknown as Parameters<typeof recordAttempt>[1]);
  const rebuilt=terminalEvents({checks:[],repairHistory:{attempts:run1.repairHistory}} as unknown as Parameters<typeof terminalEvents>[0]);
  assert.equal(rebuilt.find(item=>item.check?.name==='REFUND-001')?.check?.property,true);
});
