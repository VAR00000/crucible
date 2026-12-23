import './require-harness.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {captureInstructions,engineeringGuidance,nativeAgentPrompt} from '../src/contracts/engineering-skills.ts';
import {validateIntakeReply,validatePlan} from '../src/work/planning.ts';

test('the Orchestrator roles and the Verifier profile receive the captured planning Stop Ladder alongside the full pinned skill',()=>{
  const snapshot=captureInstructions(mkdtempSync(join(tmpdir(),'hf-planning-sts-')));
  const policy=readFileSync(join(snapshot.directory,'roles/planning-scope.md'),'utf8');
  const skill=readFileSync(join(snapshot.directory,'vendor/stop-that-shit/skills/stop-that-shit/SKILL.md'),'utf8');
  for(const role of ['verifier'] as const){
    const prompt=engineeringGuidance(role,snapshot).prompt;
    assert.ok(prompt.includes(policy),role+' must apply planning policy before publishing a plan');
    assert.ok(prompt.includes(skill),role+' must have complete Stop That Shit guidance');
  }
  // The Orchestrator profiles receive the plan-time scope rules in the planning contract's own wording, once.
  const contract=readFileSync(join(snapshot.directory,'roles/planning.md'),'utf8');
  const scope=contract.slice(contract.indexOf('## Scope\n'),contract.indexOf('\n## Notes and communication')).trim();
  assert.match(scope,/Check the plan once:[\s\S]*traces to the request, an existing contract, an observed problem or a concrete material risk[\s\S]*Never drop a requested feature[\s\S]*Add no planning round, research, reviewer or approval to certify simplicity/);
  for(const prompt of [nativeAgentPrompt(snapshot),engineeringGuidance('intake',snapshot,{embed:[]}).prompt]){
    assert.equal(prompt.split(scope).length,2,'An Orchestrator profile carries the scope rules exactly once');
    assert.ok(!prompt.includes(policy)&&!prompt.includes(skill));
  }
  // The Developer does not plan tickets: its contract carries the adapted scope rules and the pinned skill is an exact reference.
  const developer=engineeringGuidance('developer',snapshot).prompt;
  assert.ok(!developer.includes(policy)&&!developer.includes(skill));
  assert.ok(developer.includes(join(snapshot.directory,'vendor/stop-that-shit/skills/stop-that-shit/SKILL.md').replaceAll('\\','/')));
  const developerContract=readFileSync(join(snapshot.directory,'roles/developer.md'),'utf8');
  assert.match(developerContract,/These rules adapt the pinned Stop That Shit skill/);
  assert.match(developerContract,/only for an acceptance criterion, a supported behaviour, an observed defect or a material security, data-loss or correctness risk/);
  assert.match(developerContract,/Inspect an existing protection before removing it/);
  // #768: a Developer does not decide how unnamed inputs behave; it reports them (an unrequested BOM rejection reached main).
  assert.match(developerContract,/When a recorded rule decides an input it does not name[^.]*follow the rule and add one FOLLOW-UP line/);
  assert.match(developerContract,/input no acceptance, brief or recorded rule covers, keep its current behaviour[^.]*FOLLOW-UP line instead of a new rejection or acceptance rule/);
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
  // Repeated rejections are the review loop's business: both Orchestrator paths receive its one description and no second procedure.
  const running=readFileSync(resolve('prompts/roles/engineering-intake.md'),'utf8');
  assert.match(running,/rejects only for a failed acceptance criterion, a regression, an ordinary-use defect, a broken recorded rule or a missed requirement in the owner's own messages/);
  assert.match(running,/repair, then focused repair[^\n]*one triage turn per ticket version[^\n]*a ruling, a narrowed ticket or a split[^\n]*waits for the owner[^\n]*two attempts before the next hold/);
  assert.match(running,/environmental reason is re-checked once automatically\. A second failure waits for the owner's Re-check/);
  assert.match(running,/The answer, a scope change and a Re-check are the owner's decisions, never yours/);
  assert.match(running,/Never bypass a failed required check, a real defect, the independent review, an explicit pause or preserved user work/);
  const snapshot=captureInstructions(mkdtempSync(join(tmpdir(),'hf-running-goal-')));
  for(const prompt of [nativeAgentPrompt(snapshot),engineeringGuidance('intake',snapshot,{embed:[]}).prompt]){
    assert.ok(prompt.includes(running.trim()));
    assert.doesNotMatch(prompt,/Stop Ladder diagnosis|BLOCKER|SPECULATIVE|narrowing triage|Still needed\?/);
  }
});

test('the controlled and native Orchestrators receive the plan JSON shapes up front',async()=>{
  const {planSchema}=await import('../src/frontend/native-tools.ts');
  const shapes=[
    'dependencies:[{on:"<key>",reason:"needs <key>\'s code: <what> | edits the same files: <paths>"}]',
    'inputs:[{input,accepted,otherwise}]',
    'team:[{slice,files:[…],acceptance:[…]}]',
  ];
  // One copy: the planning contract, whose sections the native Orchestrator receives.
  for(const [role,prompt] of [['controlled',readFileSync(resolve('prompts/roles/planning.md'),'utf8')],['native',engineeringGuidance('native').prompt]] as const){
    for(const shape of shapes)assert.equal(prompt.split(shape).length,2,role+' needs '+shape+' once');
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

test('a refused plan names every fault with its ticket and criterion (#1098)',()=>{
  const goal=['PUT stores an item','GET /stats returns the counters','SIGTERM lets open requests finish'];
  const plan=[
    {key:'store',outcome:'Store items',acceptance:['An item can be read back'],covers:[0,3],dependencies:[]},
    {key:'store',outcome:'Serve items',acceptance:[],covers:[0],dependencies:[]},
    {outcome:'Stop the server',acceptance:['It stops'],covers:[],dependencies:'store'},
  ] as unknown as Parameters<typeof validatePlan>[0];
  const faults=[/Ticket "store" covers 3; valid goal criterion indices are 0 to 2\./,/Ticket "store" appears twice/,/Ticket "store" needs acceptance/,
    /Ticket 3 needs a key/,/Ticket 3 needs dependencies/,/Ticket 3 needs covers/,
    /No ticket covers goal criterion 1: "GET \/stats returns the counters"/,/No ticket covers goal criterion 2: "SIGTERM/];
  const settled={message:'Plan ready',notes:'Three tasks',ready:true,brief:{outcome:'Build the service',acceptance:goal,dependencies:[]},plan};
  for(const refuse of [()=>validatePlan(plan,goal),()=>validateIntakeReply(settled,false,{security:true})])
    assert.throws(refuse,(error:Error)=>faults.every(fault=>fault.test(error.message)));
  assert.throws(()=>validateIntakeReply(settled,false,{security:true}),/needs brief\.security.*Plan refused\./);
  assert.throws(()=>validateIntakeReply({...settled,plan:undefined},false,{security:true}),/needs brief\.security/);
});

test('a refused plan names unknown and circular dependencies together with its other faults (#1098)',()=>{
  const ticket=(key:string,covers:number[],dependencies:string[])=>({key,outcome:`Build ${key}`,acceptance:[`${key} works`],covers,dependencies});
  const plan=[ticket('api',[0],['store','cache']),ticket('store',[0],['server']),ticket('server',[0],['api']),ticket('docs',[0],['docs'])];
  assert.throws(()=>validatePlan(plan,['It serves','It stops']),(error:Error)=>[/No ticket covers goal criterion 1/,
    /Ticket "api" depends on "cache", which is no ticket of this plan\./,/in a circle: "api" needs "store" needs "server" needs "api"\./,
    /in a circle: "docs" needs "docs"\./].every(fault=>fault.test(error.message)));
  assert.doesNotThrow(()=>validatePlan([ticket('api',[0],['store']),ticket('store',[0],[]),ticket('server',[0],['api','store'])],['It serves']));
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

test('a capture taken before the Orchestrator contracts keeps its original composition',()=>{
  const snapshot=captureInstructions(mkdtempSync(join(tmpdir(),'hf-legacy-orchestrator-')));
  const manifestPath=join(snapshot.directory,'instructions.json'),profilesPath=join(snapshot.directory,'profiles.json');
  const profiles=JSON.parse(readFileSync(profilesPath,'utf8'));
  for(const role of ['intake','native']){
    delete profiles[role].ownRules;delete profiles[role].planning;
    profiles[role].embedded=['grill-with-docs','grilling','domain-modeling','architecture'];
    profiles[role].references=profiles[role].references.filter((name:string)=>!profiles[role].embedded.includes(name));
  }
  const content=JSON.stringify(profiles);writeFileSync(profilesPath,content);
  const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
  const manifest=JSON.parse(readFileSync(manifestPath,'utf8')) as {files:{path:string;sha256:string}[]};
  manifest.files.find(file=>file.path==='profiles.json')!.sha256=sha(content);
  writeFileSync(manifestPath,JSON.stringify(manifest));
  const legacy={directory:snapshot.directory,revision:sha(JSON.stringify(manifest.files))};
  const read=(path:string)=>readFileSync(join(legacy.directory,path),'utf8');
  const native=nativeAgentPrompt(legacy),guidance=engineeringGuidance('intake',legacy,{embed:[]});
  assert.ok(native.startsWith('Bundled intake workflow:\n'));
  assert.ok(native.endsWith(read('roles/native-orchestrator.md')));
  for(const prompt of [native,guidance.prompt]){
    for(const path of ['roles/planning-scope.md','vendor/stop-that-shit/skills/stop-that-shit/SKILL.md','roles/engineering-intake.md','roles/execution-waits.md','roles/engineering-quality.md'])
      assert.ok(prompt.includes(read(path)),path);
    assert.match(prompt,/### grilling\nSource: /,'The methods stay embedded');
  }
  assert.ok(native.includes(read('roles/engineering-operations.md')));
  assert.equal(guidance.contractFirst,undefined);
});
