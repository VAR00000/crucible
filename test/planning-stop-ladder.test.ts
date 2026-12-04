import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {captureInstructions,engineeringGuidance,nativeAgentPrompt} from '../src/engineering-skills.ts';
import {validateIntakeReply,validatePlan} from '../src/planning.ts';

test('all factory roles receive the same captured planning Stop Ladder alongside the full pinned skill',()=>{
  const snapshot=captureInstructions(mkdtempSync(join(tmpdir(),'hf-planning-sts-')));
  const policy=readFileSync(join(snapshot.directory,'roles/planning-scope.md'),'utf8');
  const skill=readFileSync(join(snapshot.directory,'vendor/stop-that-shit/skills/stop-that-shit/SKILL.md'),'utf8');
  for(const role of ['intake','native','developer','verifier'] as const){
    const prompt=engineeringGuidance(role,snapshot).prompt;
    assert.ok(prompt.includes(policy),role+' must apply planning policy before publishing a plan');
    assert.ok(prompt.includes(skill),role+' must have complete Stop That Shit guidance');
  }
  assert.ok(nativeAgentPrompt(snapshot).includes(policy),'Native foreground must receive planning policy');
  assert.match(policy,/any.*Matt Pocock.*planning/i);
  assert.match(policy,/before.*(?:publish|delegate|submit)/i);
  assert.match(policy,/same.*(?:context|agent)/i);
});

test('planning keeps acceptance light and diagnoses repeated rejections before dispatch',()=>{
  const planning=readFileSync(resolve('prompts/roles/planning-scope.md'),'utf8');
  for(const rule of [
    /handful of observable outcomes per ticket/,
    /Edge-case lists belong in design and tests/,
    /Many edge cases of one mechanism[\s\S]*model or a split/,
    /repeated rejections on the same rule or defect class/,
    /diagnose before dispatching again/,
    /Within delegated scope, revise the plan or add a design step/,
    /Route any acceptance deferred from a running ticket through narrowing triage/,
    /kept acceptance and tracker follow-up separate verifiable outcomes[\s\S]*preserve every invariant[\s\S]*tell the owner what ships later/,
  ])assert.match(planning,rule);
  for(const name of ['orchestrator','native-orchestrator'])
    assert.match(readFileSync(resolve(`prompts/roles/${name}.md`),'utf8'),/Stop Ladder diagnosis for repeated rejections/);
});

test('the controlled and native Orchestrators receive the plan JSON shapes up front',async()=>{
  const {planSchema}=await import('../src/native-tools.ts');
  const shapes=[
    'dependencies:[{on:"<key>",reason:"needs <key>\'s code: <what> | edits the same files: <paths>"}]',
    'inputs:[{input,accepted,otherwise}]',
    'team:[{slice,files:[…],acceptance:[…]}]',
  ];
  for(const role of ['intake','native'] as const){
    const prompt=engineeringGuidance(role).prompt;
    for(const shape of shapes)assert.ok(prompt.includes(shape),role+' needs '+shape);
    assert.match(prompt,/inputs.*only.*parses or validates external input/i);
  }
  for(const shape of shapes)assert.ok(JSON.stringify(planSchema).includes(JSON.stringify(shape).slice(1,-1)),shape);
});

test('a redundant duplicate outcome is rejected before intake can delegate its plan',()=>{
  const plan=[
    {key:'first',outcome:' Add vendor import ',acceptance:['Import vendor CSV'],covers:[0],dependencies:[]},
    {key:'second',outcome:'add  vendor  IMPORT',acceptance:['Import vendor CSV'],covers:[0],dependencies:['first']}
  ];
  assert.throws(()=>validatePlan(plan,['Vendor import works']),/duplicate.*outcome/i);
  assert.throws(()=>validateIntakeReply({message:'Plan ready',notes:'Two tasks',ready:true,
    brief:{outcome:'Vendor import',acceptance:['Vendor import works'],dependencies:[]},plan},false),/duplicate.*outcome/i);
});

test('legitimate separate outcomes are retained even if they share a goal acceptance criterion',()=>{
  const plan=[
    {key:'extract',outcome:'Extract vendors',acceptance:['Produce CSV'],covers:[0],dependencies:[]},
    {key:'import',outcome:'Import vendors',acceptance:['Read CSV'],covers:[0],dependencies:['extract'],dependencyReasons:{extract:'reads the CSV the extract code writes'}}
  ];
  assert.doesNotThrow(()=>validatePlan(plan,['Move vendors end to end']));
  const result=validateIntakeReply({message:'Agreed',notes:'One end-to-end goal',ready:true,
    brief:{outcome:'Move vendors',acceptance:['Move vendors end to end'],dependencies:[]},plan},false);
  assert.deepEqual(result.plan,plan);
  assert.doesNotThrow(()=>validatePlan(undefined,['Move vendors end to end']),
    'One cohesive assignment must remain valid without a ticket plan');
});

test('a settled brief starts by itself only when the human asked for the work to be done',()=>{
 const settled={message:'Settled.',notes:'n',ready:true,brief:{outcome:'Add --top N',acceptance:['--top 2 prints two rows'],dependencies:[]}};
 assert.equal(validateIntakeReply({...settled,start:true},false).start,true);
 assert.equal(validateIntakeReply(settled,false).start,false,'without start the human starts delivery explicitly');
 assert.equal(validateIntakeReply({...settled,ready:false,start:true},false).start,false,'an unsettled brief never starts');
});

test('ordering and delivery are plan order and factory work, never acceptance criteria',()=>{
  assert.match(readFileSync(resolve('prompts/roles/planning-scope.md'),'utf8'),
    /ordering such as "deliver first" or "nothing else starts before" is a dependency or plan order[\s\S]*never to acceptance/);
  const settled=(acceptance:string[])=>({message:'Settled.',notes:'n',ready:true,brief:{outcome:'Ship #18',acceptance,dependencies:[]}});
  for(const criterion of ['Deliver to main before starting another ticket.','Merged into main before other tickets start',
    'Nothing else may start before #18 is delivered','Close the ticket when done','Merge the PR once checks pass','Integrate into the target branch','Publish the change to main'])
    assert.throws(()=>validateIntakeReply(settled(['The report lists every fund',criterion]),false),
      (error:Error)=>error.message.includes(criterion)&&/only the factory does[\s\S]*dependency or plan order/.test(error.message),criterion);
  const plan=[{key:'a',outcome:'Report',acceptance:['Deliver to main before starting another ticket'],covers:[0],dependencies:[]}];
  assert.throws(()=>validateIntakeReply({...settled(['The report lists every fund']),plan},false),/only the factory does/);
  for(const criterion of ['The CLI merges duplicate rows before writing','Closing the dialog keeps the draft','Deliveries are listed by date',
    'Publish a report to the target directory','Flush the journal before starting another work item','Merge two datasets',
    'The client closes the issue dialog when Escape is pressed','Nothing else starts until the journal is flushed',
    'Deliver the report to the target directory','Integrate the parser into the main loop'])
    assert.doesNotThrow(()=>validateIntakeReply(settled([criterion]),false),criterion);
  assert.doesNotThrow(()=>validateIntakeReply({message:'Draft',notes:'n',ready:false},false));
});
