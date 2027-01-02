import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {architectureRules,architectureRulesLine,developerInvariants,planningInvariants,recordedArchitecture} from '../src/checks/architecture.ts';
import {captureInstructions,engineeringGuidance,engineeringMethods,installNativeSkills,nativeSkillRoot} from '../src/contracts/engineering-skills.ts';
import {copilotCommand,copilotIntakeCommand} from '../src/agents/copilot.ts';
import {FactoryStore} from '../src/store.ts';
import {planningSource,uncommittedInPlan} from '../src/work/planning-source.ts';
import {loadProject} from '../src/project/project.ts';
import {unapprovedChanges} from '../src/checks/approved-policy.ts';
import {ruleChanges} from '../src/checks/rule-changes.ts';
import {projectSetupFindings} from '../src/project/project-setup-findings.ts';
import {ROLE_ASSIGNMENT as ROLE_ASSIGNMENT_TEXT,ROLE_EVIDENCE as ROLE_EVIDENCE_TEXT} from '../src/checks/invariant-verdict.ts';


test('the factory-owned architecture skill and its profiles are in the catalogue of every backend',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-architecture-catalogue-')),snapshot=captureInstructions(root);
  const skills=nativeSkillRoot(snapshot);
  assert.equal(readFileSync(join(skills,'architecture/SKILL.md'),'utf8'),readFileSync(resolve('skills/worker/architecture/SKILL.md'),'utf8').replaceAll('\r\n','\n'),
    'Codex discovers the captured skills root, so the skill is there with its exact bytes');
  const plugin=join(root,'plugin');installNativeSkills(plugin,snapshot);
  assert.ok(existsSync(join(plugin,'skills/architecture/SKILL.md')),'Copilot and Claude plugin staging carries the skill');
  // The planning turn can run the route: it embeds the method from its exact captured source.
  for(const prompt of [engineeringMethods('intake',snapshot,{embed:['architecture']}).prompt]){
    assert.match(prompt,/### architecture\nSource: [^\n]+\/skills\/architecture\/SKILL\.md\n/,'Both planning paths name the exact source');
    assert.ok(prompt.includes('## 2. Choose the stack and its idiom'),'The method is embedded in full, not left to an optional read');
  }
  assert.match(engineeringGuidance('intake',snapshot,{embed:[]}).prompt,/\[architecture\]\([^)]+\/skills\/architecture\/SKILL\.md\)/,'A follow-up on a running goal gets an exact reference');
  assert.doesNotMatch(engineeringGuidance('developer',snapshot).prompt,/\[architecture\]/,'Workers get the recorded result, not the intake method');
  assert.ok(!existsSync(resolve('skills/worker/architecture/profiles')),'One generic method, no built-in profile catalogue');
  assert.ok(!existsSync(resolve('skills/third-party/matt-pocock/architecture')),'The skill is not a vendor skill');
});

test('the generic method understands first, answers the stack questions from primary sources and drafts in full',()=>{
  const skill=readFileSync(resolve('skills/worker/architecture/SKILL.md'),'utf8');
  for(const rule of [/## 1\. Understand first/,/durable orchestration/,/Runtime and version/,/Hosting and deployment/,/State and long-running work/,
    /established library per needed capability/,/Observability/,/check commands/,/Security basics/,/primary sources/,/`unverified`/,/Use before build/,
    /Invariants/,/`check: /,/`review: /,/RED evidence that each invariant check fails/,/`fast` checks/,/`full` checks/,/time budget/,/Mermaid/,/validation scenarios/,/docs\/adr/,/foundation/,/herdr-factory\.json/,/Existing code/,/House rules/,/never a summary first/])
    assert.match(skill,rule);
  for(const [rule,lesson] of [[/succeeds? from a clean checkout with nothing prepared/,'checks run in a fresh worktree'],
    [/verified present on the host or bootstrapped into repository-owned directories/,'host tooling is verified or bootstrapped'],
    [/environments, caches and runtime files are ignored/,'generated state stays out of the candidate'],
    [/taken from it unchanged/,'authoritative values of an adopted engine'],[/derives/,'derived values of the boundary'],[/reconcil/,'a reconciliation between the two'],
    [/documented extension points/,'measurable extension rule'],[/monkeypatching/,'forbidden extension'],
    [/only what its dependents need/,'a lean foundation'],[/provable independently is its own ticket/,'independent proofs split off']] as const)
    assert.match(skill,rule,lesson);
  assert.doesNotMatch(skill,/profile/i);
  // The planning contract is the one copy.
  const intake=readFileSync(resolve('prompts/roles/planning.md'),'utf8');
  assert.match(intake,/keep the invariant and adjust the request, or change the decision/);
  assert.match(intake,/`changesDecision:\[<invariant number or ID>\]`/);assert.match(intake,/a bare proceed on a scope line does not/);
});

test('architecture models cross-run state before tickets and designs the simplest stage first',()=>{
  const skill=readFileSync(resolve('skills/worker/architecture/SKILL.md'),'utf8');
  for(const rule of [
    /carries state across runs or attempts/,
    /before tickets[\s\S]*states, allowed transitions, what each transition may rely on/,
    /invariant a generated-sequence test can check/,
    /Acceptance examples need a model behind them/,
    /stateless or recompute-everything version/,
    /later ticket with its own design[\s\S]*still needed/,
  ])assert.match(skill,rule);
});

test('architecture drafts a one-page entry point and reviews the design before showing it',()=>{
  const skill=readFileSync(resolve('skills/worker/architecture/SKILL.md'),'utf8');
  for(const rule of [
    /Before showing the draft[\s\S]*check it once/,
    /authoritative versus derived values, clean-checkout checks, minimal foundation, stateful behaviour without a model, invariants used but unstated, and measured versus assumed/,
    /one-page entry point[^\r\n]*agreed word budget/,
    /real caller and one breaking example/,
    /name the check and its tier[^\r\n]*why review alone[^\r\n]*what remains for review/,
    /`check: <test or lint> \(<fast or full>\)`/,
    /module map with owners and public interfaces[\s\S]*what exists today[\s\S]*what is deferred/,
    /Detail belongs in decision records and tickets/,
    /commits them verbatim before the foundation Developer starts/,
  ])assert.match(skill,rule);
  // The word budget is a project check, and check scripts enforce their own time budgets (#562).
  assert.match(skill,/word budget[^\r\n]*`fast` check `crucible architecture check`/);
  assert.match(skill,/per-revision receipt \(warm fresh-worktree durations, peak memory, budget left\) and fails on an overrun/);
  assert.match(skill,/one growth estimate/);
});

test('house rules come from the project file (or architecture.rules) and the user file, when present',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-architecture-rules-')),repo=join(root,'repo'),local=join(root,'local');
  mkdirSync(repo);mkdirSync(join(local,'herdr-factory'),{recursive:true});
  const env={LOCALAPPDATA:local};
  assert.deepEqual(architectureRules({repo},env),[]);assert.equal(architectureRulesLine({repo},env),'Architecture house rules: none.');
  writeFileSync(join(local,'herdr-factory','architecture.md'),'Prefer PostgreSQL.');
  mkdirSync(join(repo,'.factory'));writeFileSync(join(repo,'.factory','architecture.md'),'Use Bicep.');
  assert.deepEqual(architectureRules({repo},env),[join(repo,'.factory','architecture.md'),join(local,'herdr-factory','architecture.md')]);
  mkdirSync(join(repo,'docs'));writeFileSync(join(repo,'docs','house.md'),'Ours.');
  assert.deepEqual(architectureRules({repo,architecture:{rules:'docs/house.md'}},env),[join(repo,'docs','house.md'),join(local,'herdr-factory','architecture.md')]);
  assert.match(architectureRulesLine({repo},env),/outrank your defaults/);
  const file=join(repo,'herdr-factory.json'),base={id:'p',repo:'.',target:'main',checks:[{name:'t',executable:'npm',args:['test']}]};
  writeFileSync(file,JSON.stringify({...base,architecture:{rules:'docs/house.md'}}));
  assert.deepEqual(loadProject(file).architecture,{rules:'docs/house.md'});
  writeFileSync(file,JSON.stringify({...base,architecture:{profile:'rust'}}));
  assert.throws(()=>loadProject(file),/architecture must be/);
});

test('the Orchestrator gets the house rules; the Developer and Verifier get the recorded architecture only when it exists',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-architecture-binding-')),repo=join(root,'repo');mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
    const snapshot=captureInstructions(root);
    const intake=store.createIntake('p','A new Azure Function app that ingests CSV uploads');
    const command=copilotIntakeCommand({...intake,instructions:snapshot},project);
    assert.match(command.stdin!,/Architecture house rules: none\./);
    mkdirSync(join(repo,'.factory'));writeFileSync(join(repo,'.factory','architecture.md'),'House rule.');
    const ruled=copilotIntakeCommand({...intake,instructions:snapshot},project);
    assert.ok(ruled.stdin!.includes(join(repo,'.factory','architecture.md')));
    const dirs=ruled.args.flatMap((arg,index)=>arg==='--add-dir'?[ruled.args[index+1]!]:[]);
    assert.ok(dirs.includes(join(repo,'.factory')),'The file-based Orchestrator may read the house rules');

    const accepted=store.accept({project:'p',outcome:'Ingest CSV',acceptance:['Rows are processed'],dependencies:[]});
    const job=store.update(accepted.id,accepted.revision,'prepared',{workspace:{path:repo,branch:'main',base:'base'},instructions:snapshot});
    for(const role of ['developer','verifier'] as const)assert.doesNotMatch(copilotCommand(role,job,project).stdin!,/"architecture":/,`${role} without a recorded architecture`);
    assert.equal(recordedArchitecture(repo),undefined);
    writeFileSync(join(repo,'ARCHITECTURE.md'),'# Architecture\n\n## 1. Invariants\n1. Amounts are integer cents everywhere.\n\n## 2. Purpose\nLong text marker zz9\n');mkdirSync(join(repo,'docs','adr'),{recursive:true});writeFileSync(join(repo,'docs','adr','0001-durable.md'),'# Unique decision marker qz7\n');
    for(const role of ['developer','verifier'] as const){
      const prompt=copilotCommand(role,job,project).stdin!;
      assert.ok(prompt.includes(JSON.stringify(join(repo,'ARCHITECTURE.md'))),`${role} receives the architecture path`);
      assert.ok(prompt.includes(JSON.stringify(join(repo,'docs','adr'))),`${role} receives the decision records path`);
      assert.doesNotMatch(prompt,/Unique decision marker qz7|Long text marker zz9/,'Documents are referenced, not inlined');
      assert.ok(prompt.includes('"rule": "Amounts are integer cents everywhere."'),'Only the short invariants section is inlined, as numbered rules');
      if(role==='developer'){
        assert.match(prompt,/project checks through the supplied `checkScheduler`/i);
        assert.match(prompt,/copy its complete command string/i);
        assert.match(prompt,/wait and retry.*never report .* as a finding/i);
      }else{
        assert.match(prompt,/Runner owns command execution for required checks/i);
        assert.match(prompt,/separately authorized focused probes through the supplied `checkScheduler`\. If busy, wait and retry\./i);
        assert.match(prompt,/Report environment or pipeline problems[^\r\n]*busy ports[^\r\n]*outside `findings`/i);
        assert.match(prompt,/The Runner enforces violations\. A changed invariant needs `changesDecision` or an owner amendment naming it, plus an updated record/);
        assert.match(prompt,/Cite its number and short title, using `existing-contract` for a structured blocker/);
      }
    }
    assert.match(copilotCommand('developer',job,project).stdin!,/supplies `architecture`, read it first; its invariants/);
  }finally{store.close();}
});

test('a planning turn gets the recorded invariants with their scopes: in full while they are short, else by title and file',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-planning-invariants-')),repo=join(root,'repo');mkdirSync(join(repo,'docs/invariants'),{recursive:true});
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
    const intake={...store.createIntake('p','Refund a percentage of an order'),instructions:captureInstructions(root)};
    const prompt=()=>copilotIntakeCommand(intake,project).stdin!;
    assert.equal(planningInvariants(repo,'main'),undefined);
    assert.doesNotMatch(prompt(),/Recorded invariants/);
    writeFileSync(join(repo,'ARCHITECTURE.md'),'# App\n\n## Invariants\n1. **No cycles.** Modules form a tree.\n');
    writeFileSync(join(repo,'docs/invariants/orders.md'),'# Orders\n\n## ORDER-002\n**Whole cents.** A percentage is rounded half up.\nscope: src/orders/, src/refunds/\n');
    const text=planningInvariants(repo,'main')!;
    assert.match(text,/full text/);
    assert.ok(text.includes('ARCHITECTURE.md\n- 1 (everywhere): **No cycles.** Modules form a tree.'),text);
    assert.ok(text.includes('docs/invariants/orders.md\n- ORDER-002 (src/orders/, src/refunds/): **Whole cents.** A percentage is rounded half up.'),text);
    assert.ok(prompt().includes(text),'the planning turn carries them');
    writeFileSync(join(repo,'ARCHITECTURE.md'),longArchitecture(12));
    const long=planningInvariants(repo,'main')!;
    assert.match(long,/titles only: read the full text in its file/);
    assert.ok(long.includes('- 12 (everywhere): **Rule title 12 holds.**\n'));
    assert.doesNotMatch(long,/Sentence 1 of|rounded half up/);
    writeFileSync(join(repo,'docs/invariants/orders.md'),'# Orders\n\n##ORDER-002\nWhole cents.\n');
    assert.match(planningInvariants(repo,'main')!,/named invariants in docs\/invariants\/ could not be read/);
    writeFileSync(join(repo,'docs/invariants/orders.md'),Array.from({length:400},(_,at)=>`## ORDER-${at+1}\nRule ${at} ${'word '.repeat(20)}\nscope: src/orders/\n`).join('\n'));
    assert.ok(planningInvariants(repo,'main')!.length<2_000,'a list that nobody can read becomes its files');
    assert.match(planningInvariants(repo,'main')!,/\n- docs\/invariants\/orders\.md: 400$/);
  }finally{store.close();}
});

test('a plan gets the invariants of the target branch, never the unfinished ones in the owner\'s folder',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-planning-target-')),repo=join(root,'repo'),file='docs/invariants/price.md';
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.test',...args],{cwd:repo,encoding:'utf8',windowsHide:true});
  mkdirSync(join(repo,'docs/invariants'),{recursive:true});mkdirSync(join(repo,'app'));git('init','-q','-b','main');
  const rule=(text:string)=>`# Prices\n\n## PRICE-001\n${text}\n`,unfinished='A percentage is rounded down to whole cents for resellers.';
  writeFileSync(join(repo,file),rule('A percentage is rounded half up to whole cents.'));git('add','.');git('commit','-qm','rules');
  writeFileSync(join(repo,file),rule(unfinished));
  const text=planningInvariants(repo,'main')!;
  assert.match(text,/rounded half up/);assert.doesNotMatch(text,/resellers/);
  assert.equal(planningInvariants(join(repo,'app'),'main'),text,'also for a project in a folder of its repository');
  // The guard takes every word of the turn's input as asked for, so the unfinished text must not be in it.
  const project={repo,target:'main'},source=await planningSource(project,join(root,'committed'));
  assert.match(await uncommittedInPlan({brief:{outcome:'Refund',acceptance:[unfinished]}} as unknown as Parameters<typeof uncommittedInPlan>[0],{cwd:repo,stdin:text,planningSource:source!})??'',/uncommitted work in docs\/invariants\/price\.md/);
  git('checkout','-qb','feature');git('commit','-qam','other rule');
  assert.equal(planningInvariants(repo,'main'),text,'another branch in the folder changes nothing');
});

/** A fixture ARCHITECTURE.md with many bold-titled invariants, each several long sentences, then long other sections. */
const longArchitecture=(count:number)=>'# App\n\n## Purpose\n\n'+'Background. '.repeat(400)+'\n\n## Invariants\n\n'+
  Array.from({length:count},(_,index)=>`${index+1}. **Rule title ${index+1} holds.** `+Array.from({length:12},(_v,sentence)=>
    `Sentence ${sentence+1} of rule ${index+1} explains the constraint at length so that the text is long.`).join(' ')+`\n   **Fast check:** test ${index+1}.`).join('\n')+
  '\n\n## Runtime\n\n'+'Detail. '.repeat(2000)+'\n';

test('every recorded invariant reaches the Developer and Verifier in full, and a verdict missing one is rejected',async()=>{
  const {documentInvariants}=await import('../src/checks/architecture.ts');
  const {invariantFindings,invariantsReminder,suppliedAssignment,suppliedInvariants}=await import('../src/checks/invariant-verdict.ts');
  const root=mkdtempSync(join(tmpdir(),'hf-architecture-all-invariants-')),repo=join(root,'repo');mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
    const accepted=store.accept({project:'p',outcome:'Capture',acceptance:['Captured'],dependencies:[]});
    const job=store.update(accepted.id,accepted.revision,'prepared',{workspace:{path:repo,branch:'main',base:'base'},instructions:captureInstructions(root)});
    writeFileSync(join(repo,'ARCHITECTURE.md'),longArchitecture(13));
    for(const role of ['developer','verifier'] as const){
      const input=copilotCommand(role,job,project).stdin!;
      const {invariants}=suppliedInvariants(suppliedAssignment(input));
      assert.deepEqual(invariants.map(item=>item.index),Array.from({length:13},(_,index)=>index+1),`${role} receives all 13 invariants`);
      assert.deepEqual(invariants,documentInvariants(longArchitecture(13)).invariants,'global invariants arrive with their whole text');
      assert.ok(input.includes(JSON.stringify(join(repo,'ARCHITECTURE.md'))),'with the path to the full document');
      if(role!=='verifier')continue;
      // The Factory, not the model, decides coverage: a verdict reporting 12 of 13 is incomplete and rejects.
      const twelve=invariants.slice(0,12).map(item=>({index:item.index,status:'held',evidence:'checked'}));
      assert.deepEqual(invariantFindings(invariants,twelve,{changesDecision:[],recordChanged:false}),
        ['The independent verdict does not report architecture invariant 13 as held, violated or changed.']);
      assert.match(invariantsReminder({pass:true,invariants:twelve},input)??'',/does not report every supplied architecture invariant/);
      assert.deepEqual(invariantFindings(invariants,[...twelve,{index:13,status:'held',evidence:'checked'}],{changesDecision:[],recordChanged:false}),[]);
    }
  }finally{store.close();}
});

/**
 * Mixed numbered formats: 1-9 as `N. **Title.**` items under "## Invariants", 10-13 as `**N. Title.**` paragraphs in a later section,
 * and an unrelated plain numbered list after them.
 */
const continuedArchitecture=(later:number[]=[10,11,12,13])=>['# App','','## Purpose','','Why it exists.','','## Invariants','','The rules below hold everywhere.','',
  ...Array.from({length:9},(_,index)=>[`${index+1}. **Listed rule ${index+1}.** Text of rule ${index+1}.`,`   **Fast check:** test ${index+1}.`,'']).flat(),
  '## Financial publication','','1. Not an invariant: a numbered step.','2. Another step.','',
  '## Stage 2 data path','','Stage 2 adds providers.','',
  ...later.flatMap(number=>[`**${number}. Paragraph rule ${number}.** Text of rule ${number}.`,'More of rule '+number+'.','']),
  '### Validation scenarios','','1. Fast checks the transport.','2. Fast runs both adapters.',''].join('\n');

test('invariants continued after the Invariants section reach the assignment, and gaps or duplicates warn without failing',async()=>{
  const {documentInvariants}=await import('../src/checks/architecture.ts');
  const {suppliedAssignment,suppliedInvariants}=await import('../src/checks/invariant-verdict.ts');
  const root=mkdtempSync(join(tmpdir(),'hf-architecture-continued-')),repo=join(root,'repo');mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
    const accepted=store.accept({project:'p',outcome:'Capture',acceptance:['Captured'],dependencies:[]});
    const job=store.update(accepted.id,accepted.revision,'prepared',{workspace:{path:repo,branch:'main',base:'base'},instructions:captureInstructions(root)});
    writeFileSync(join(repo,'ARCHITECTURE.md'),continuedArchitecture());
    const assignment=suppliedAssignment(copilotCommand('verifier',job,project).stdin!)!;
    const {invariants}=suppliedInvariants(assignment);
    assert.deepEqual(invariants.map(item=>item.index),Array.from({length:13},(_,index)=>index+1));
    assert.equal(invariants[0]!.rule,'**Listed rule 1.** Text of rule 1. **Fast check:** test 1.');
    assert.equal(invariants[9]!.rule,'**Paragraph rule 10.** Text of rule 10. More of rule 10.','a paragraph invariant reads like a listed one');
    assert.equal((assignment.architecture as {warnings?:string[]}).warnings,undefined);
    // A gap and a duplicate: what exists is supplied, in order, the first of a duplicate kept, with one warning line.
    const odd=documentInvariants(continuedArchitecture([11,13,13]));
    assert.deepEqual(odd.invariants.map(item=>item.index),[1,2,3,4,5,6,7,8,9,11,13]);
    assert.equal(odd.warning,'ARCHITECTURE.md invariant numbering has gaps or duplicates: missing 10, 12; duplicate 13.');
    writeFileSync(join(repo,'ARCHITECTURE.md'),continuedArchitecture([11,13,13]));
    const warned=suppliedAssignment(copilotCommand('developer',job,project).stdin!)!;
    assert.deepEqual((warned.architecture as {warnings?:string[]}).warnings,[odd.warning]);
    assert.equal(suppliedInvariants(warned).invariants.length,11);
    // The paragraph form inside the Invariants section counts too; without that section there are none.
    assert.deepEqual(documentInvariants('## Invariants\n\n**1. Para rule.** Text.\n\n**2. Next rule.** More.\n').invariants,
      [{index:1,rule:'**Para rule.** Text.'},{index:2,rule:'**Next rule.** More.'}]);
    assert.deepEqual(documentInvariants('# Notes\n\n1. **Bold step.** Not a rule.\n').invariants,[]);
  }finally{store.close();}
});

/** ARCHITECTURE.md with a global rule, two scoped rules and one with an invalid scope. */
const scopedArchitecture=['# App','','## Invariants','',
  '1. **Amounts are integer cents.** Every amount is stored as cents.','   check: money test (fast)','',
  '2. **The ledger is append-only.** Entries are never updated.','   scope: src/ledger/, `src/billing/**`, migrations/001.sql.','',
  '3. **Reports read one snapshot.** A report never mixes runs.','   scope: src/reports/','   review: none (check-backed)','',
  '4. **Exports are UTF-8.** Every export writes UTF-8.','   scope: /abs/path, src/*.ts','',
  '## Other','','scope: not/an/invariant/',''].join('\n');

test('a scope line under an invariant reads as its repository paths; invalid scopes warn and keep the rule global',async()=>{
  const {documentInvariants,invariantApplies}=await import('../src/checks/architecture.ts');
  const {invariants,warning,scopeWarning}=documentInvariants(scopedArchitecture);
  assert.equal(warning,undefined);
  assert.deepEqual(invariants,[
    {index:1,rule:'**Amounts are integer cents.** Every amount is stored as cents. check: money test (fast)'},
    {index:2,rule:'**The ledger is append-only.** Entries are never updated.',scope:['src/ledger/','src/billing/','migrations/001.sql']},
    {index:3,rule:'**Reports read one snapshot.** A report never mixes runs. review: none (check-backed)',scope:['src/reports/']},
    {index:4,rule:'**Exports are UTF-8.** Every export writes UTF-8. scope: /abs/path, src/*.ts'},
  ]);
  assert.equal(scopeWarning,'ARCHITECTURE.md invariant scope is not a list of repository paths: 4 (/abs/path, src/*.ts). '+
    'Those invariants apply to every ticket until fixed. Write `scope:` with directories ending in `/` and exact file paths.');
  // The affected-check path rule: a directory prefix or one exact file.
  const [global,ledger]=[invariants[0]!,invariants[1]!];
  assert.ok(invariantApplies(global,[]),'a global invariant always applies');
  assert.ok(invariantApplies(ledger,['src/billing/charge.ts']));
  assert.ok(invariantApplies(ledger,['migrations/001.sql']));
  assert.ok(!invariantApplies(ledger,['migrations/002.sql','src/ledgers.ts','docs/src/ledger/x.md']));
  assert.ok(!invariantApplies(ledger,[]));
  // A file without scopes reads exactly as before, double spaces and all.
  assert.deepEqual(documentInvariants('## Invariants\n\n1. **A.**  Two  spaces.\n').invariants,[{index:1,rule:'**A.**  Two  spaces.'}]);
  assert.match(documentInvariants('## Invariants\n\n1. **A.** Rule.\n   scope:\n').scopeWarning??'',/: 1 \(empty scope\)\./);
  // A sentence that starts a line with `scope:` is no path list: the rule keeps its text, stays global, and warns.
  const prose=documentInvariants('## Invariants\n\n1. **A.** Rule.\n   scope: the billing module.\n');
  assert.deepEqual(prose,{invariants:[{index:1,rule:'**A.** Rule. scope: the billing module.'}]});
});

/** A Git repository with an ARCHITECTURE.md, committed as the base; `commit` adds a candidate. */
function scopedRepo(prefix:string,document:string,files:Record<string,string>={}){
  const root=mkdtempSync(join(tmpdir(),prefix)),repo=join(root,'repo');mkdirSync(repo);
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=t','-c','user.email=t@t.invalid',...args],{cwd:repo,encoding:'utf8',windowsHide:true}).trim();
  const write=(path:string,text:string)=>{mkdirSync(join(repo,path,'..'),{recursive:true});writeFileSync(join(repo,path),text);};
  git('init','-q','-b','main');
  write('ARCHITECTURE.md',document);for(const [path,text] of Object.entries(files))write(path,text);
  git('add','.');git('commit','-q','-m','base');
  const commit=(change:()=>void)=>{change();git('add','-A');git('commit','-q','-m','candidate');return git('rev-parse','HEAD');};
  return {root,repo,git,write,commit,base:git('rev-parse','HEAD')};
}

test('the Developer gets the global invariants in full and the titles of the scoped ones; the Verifier only the global and in-scope ones, under their numbers, and the rest by scope',async()=>{
  const {suppliedAssignment,suppliedInvariants,invariantFindings,omittedInvariants}=await import('../src/checks/invariant-verdict.ts');
  const {readInvocationInput}=await import('../src/contracts/invocation-input.ts');
  const sourceInput:string='../src/temporal/contribution-input.mjs';
  const {prepareSourceVerification}=await import(sourceInput) as {prepareSourceVerification:(invocation:object,context:object)=>Promise<object>};
  const {root,repo,git,write,commit,base}=scopedRepo('hf-architecture-scoped-',scopedArchitecture,{'src/ledger/entries.ts':'export {};\n','src/app.ts':'export {};\n','src/reports/run.ts':'export {};\n','migrations/001.sql':'-- one\n','src/billing/charge.ts':'export {};\n'});
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
    const accepted=store.accept({project:'p',outcome:'Change the app',acceptance:['Changed'],dependencies:[]});
    const job=store.update(accepted.id,accepted.revision,'prepared',{workspace:{path:repo,branch:'main',base},instructions:captureInstructions(root)});
    // Which scoped rules bind the Developer depends on the paths it changes, so it starts with a line for each.
    const developer=suppliedAssignment(copilotCommand('developer',job,project).stdin!)!;
    const given=developer.architecture as {invariants:{index:number}[];titles:Record<string,string[]>};
    assert.deepEqual(given.invariants.map(item=>item.index),[1,4]);
    assert.deepEqual(Object.keys(given.titles),['ARCHITECTURE.md']);
    assert.ok(given.titles['ARCHITECTURE.md']!.every((line,at)=>new RegExp(`^${at+2} \\*\\*[^*]+\\*\\*$`).test(line)),JSON.stringify(given.titles));
    assert.deepEqual(developerInvariants(given as never).map(item=>item.index),[1,4,2,3],'a title still says which invariant it is');
    assert.match((developer.architecture as {warnings:string[]}).warnings.join('\n'),/invariant scope is not a list of repository paths: 4/);
    // The Verifier's input is built before any candidate, with every rule; verification narrows it to the candidate it judges.
    const original={id:'review',cwd:repo,directory:join(root,'verifier'),executable:process.execPath,args:[],stdin:copilotCommand('verifier',job,project).stdin!};
    mkdirSync(original.directory);
    const verify=async(candidate:string)=>{
      const prepared=await prepareSourceVerification(original,{candidate,base,contributions:[]});
      assert.ok(!('finding' in prepared),JSON.stringify(prepared));
      const assignment=suppliedAssignment(readInvocationInput(prepared as never))!;
      return {assignment,indexes:suppliedInvariants(assignment).invariants.map(item=>item.index),omitted:omittedInvariants(assignment),
        architecture:assignment.architecture as {outOfScope?:{count:number;rule:string};warnings?:string[]}};
    };
    // A candidate that touches no scoped path: only the global ones (and rule 4, whose invalid scope keeps it global).
    const narrow=await verify(commit(()=>write('src/app.ts','export const x=1;\n')));
    assert.deepEqual(narrow.indexes,[1,4]);
    assert.deepEqual(narrow.omitted,[{index:2,source:'ARCHITECTURE.md',title:'The ledger is append-only.'},
      {index:3,source:'ARCHITECTURE.md',title:'Reports read one snapshot.'}]);
    assert.equal(narrow.architecture.outOfScope!.count,2);
    assert.match(narrow.architecture.outOfScope!.rule,/Do not report them in `invariants`/);
    // A repair that renames a ledger file out of src/ledger/: both rename paths count, so the ledger rule applies again.
    const widened=await verify(commit(()=>{mkdirSync(join(repo,'src','app'));git('mv','src/ledger/entries.ts','src/app/entries.ts');}));
    assert.deepEqual(widened.indexes,[1,2,4]);
    assert.deepEqual(widened.omitted.map(item=>item.index),[3]);
    const {invariants}=suppliedInvariants(widened.assignment);
    const held=(indexes:number[])=>indexes.map(index=>({index,status:'held',evidence:'traced'}));
    // Every in-scope rule needs a report; one on the out-of-scope rule 3 is ignored, even a violation.
    assert.deepEqual(invariantFindings(invariants,held([1,4]),{changesDecision:[],recordChanged:false}),
      ['The independent verdict does not report architecture invariant 2 as held, violated or changed.']);
    assert.deepEqual(invariantFindings(invariants,[...held([1,2,4]),{index:3,status:'violated',evidence:'noticed'}],{changesDecision:[],recordChanged:false}),[]);
    assert.equal(invariantFindings(invariants,[...held([1,4]),{index:2,status:'violated',evidence:'updates rows'}],{changesDecision:[],recordChanged:false}).length,1);
  }finally{store.close();}
});

test('a scope that names a directory without its slash still covers it, and a scope naming nothing that exists applies with a warning',async()=>{
  const {scopeVerifierArchitecture}=await import('../src/checks/architecture.ts');
  const {suppliedAssignment,suppliedInvariants}=await import('../src/checks/invariant-verdict.ts');
  const document='## Invariants\n\n1. **Billing.** Rule.\n   scope: src/billing\n\n2. **Typo.** Rule.\n   scope: Src/Ledger/, docs/nothing.md\n\n3. **Other.** Rule.\n   scope: src/other/\n\n'+
    '4. **Half typo.** Rule.\n   scope: src/other/, src/Billing/\n\n5. **File as directory.** Rule.\n   scope: src/other/, src/billing/a.ts/\n';
  const {repo,write,commit,base}=scopedRepo('hf-architecture-scope-paths-',document,{'src/billing/a.ts':'a\n','src/ledger/a.ts':'a\n','src/other/a.ts':'a\n'});
  const candidate=commit(()=>write('src/billing/a.ts','b\n'));
  const {documentInvariants}=await import('../src/checks/architecture.ts');
  const input='Role'+ROLE_ASSIGNMENT_TEXT+JSON.stringify({role:'verifier',architecture:{invariants:documentInvariants(document).invariants}})+ROLE_EVIDENCE_TEXT;
  const assignment=suppliedAssignment(scopeVerifierArchitecture(input,repo,base,candidate))!;
  assert.deepEqual(suppliedInvariants(assignment).invariants.map(item=>item.index),[1,2,4,5]);
  assert.deepEqual((assignment.architecture as {warnings:string[]}).warnings,
    ['ARCHITECTURE.md invariant 2, 4, 5 scope names a path that does not exist at the base or change here, so it applies to this ticket. Check the scope\'s spelling, case and trailing `/`.']);
  // Nothing scoped, an unreadable diff, or an input already narrowed: unchanged.
  const plain='Role'+ROLE_ASSIGNMENT_TEXT+JSON.stringify({role:'verifier',architecture:{invariants:[{index:1,rule:'Global.'}]}})+ROLE_EVIDENCE_TEXT;
  assert.equal(scopeVerifierArchitecture(plain,repo,base,candidate),plain);
  assert.equal(scopeVerifierArchitecture(input,repo,base,'0'.repeat(40)),input);
  const once=scopeVerifierArchitecture(input,repo,base,candidate);
  assert.equal(scopeVerifierArchitecture(once,repo,base,candidate),once);
});

test('with every invariant scoped away the Verifier gets none, only their count, and needs no reports',async()=>{
  const {scopeVerifierArchitecture}=await import('../src/checks/architecture.ts');
  const {suppliedAssignment,suppliedInvariants,invariantsReminder}=await import('../src/checks/invariant-verdict.ts');
  const document='## Invariants\n\n1. **Ledger.** Append only.\n   scope: src/ledger/\n';
  const {repo,write,commit,base}=scopedRepo('hf-architecture-none-in-scope-',document,{'src/ledger/a.ts':'a\n'});
  const candidate=commit(()=>write('README.md','Docs.\n'));
  const input='Role'+ROLE_ASSIGNMENT_TEXT+JSON.stringify({role:'verifier',architecture:{invariants:[{index:1,rule:'**Ledger.** Append only.',scope:['src/ledger/']}]}})+ROLE_EVIDENCE_TEXT;
  const narrowed=scopeVerifierArchitecture(input,repo,base,candidate),assignment=suppliedAssignment(narrowed)!;
  assert.deepEqual(suppliedInvariants(assignment).invariants,[]);
  assert.deepEqual((assignment.architecture as {outOfScope?:unknown}).outOfScope,
    {count:1,titles:{'ARCHITECTURE.md':['1 **Ledger.**']},rule:(assignment.architecture as {outOfScope:{rule:string}}).outOfScope.rule});
  assert.equal(invariantsReminder({pass:true},narrowed),undefined);
});

test('of many scoped invariants the Verifier gets the few that apply in full, the Developer their titles',async()=>{
  const {handInInvariants,scopeVerifierArchitecture}=await import('../src/checks/architecture.ts');
  const {suppliedAssignment,suppliedInvariants}=await import('../src/checks/invariant-verdict.ts');
  const rule=(index:number)=>`**Rule ${index}.** `+`Sentence ${index} states the constraint in full. `.repeat(40).trim();
  const text='## Invariants\n\n'+Array.from({length:30},(_,index)=>`${index+1}. ${rule(index+1)}\n   scope: src/part${index+1}/\n`).join('');
  const files=Object.fromEntries(Array.from({length:30},(_,index)=>[`src/part${index+1}/a.ts`,'a\n']));
  const {root,repo,write,commit,base}=scopedRepo('hf-architecture-many-scoped-',text,files);
  const recorded=recordedArchitecture(repo)!,titles=recordedArchitecture(repo,'developer')!;
  const candidate=commit(()=>{write('src/part3/a.ts','b\n');write('src/part7/a.ts','b\n');});
  const input=(architecture:object)=>'Role'+ROLE_ASSIGNMENT_TEXT+JSON.stringify({role:'verifier',architecture})+ROLE_EVIDENCE_TEXT;
  const assignment=suppliedAssignment(scopeVerifierArchitecture(input(recorded),repo,base,candidate))!;
  const both=[{index:3,rule:rule(3),files:['src/part3/a.ts']},{index:7,rule:rule(7),files:['src/part7/a.ts']}];
  assert.deepEqual(suppliedInvariants(assignment).invariants,both);
  assert.equal((assignment.architecture as {outOfScope:{count:number}}).outOfScope.count,28);
  assert.equal((assignment.architecture as {document:string}).document,recorded.document,'the rest of the architecture is kept');
  assert.equal(titles.titles!['ARCHITECTURE.md']![2],'3 **Rule 3.**');
  // At the hand-in it gets the texts it has not had: none again after a turn that gave them, and none that its input holds.
  assert.deepEqual(handInInvariants(input(titles),repo,base,candidate),{applied:both,missing:both});
  assert.deepEqual(handInInvariants(input(titles),repo,base,candidate,[both[0]!]).missing,[both[1]]);
  // An invariant whose text changed since is given again.
  assert.deepEqual(handInInvariants(input(titles),repo,base,candidate,[{...both[0]!,rule:'**Rule 3.** The older text.'},both[1]!]).missing,[both[0]]);
  assert.deepEqual(handInInvariants(input(recorded),repo,base,candidate),{applied:both,missing:[]});
  assert.deepEqual(handInInvariants(input(titles)+JSON.stringify({appliedInvariants:both}),repo,base,candidate).missing,[]);
  const wider=commit(()=>write('src/part9/a.ts','b\n'));
  assert.deepEqual(handInInvariants(input(titles),repo,base,wider,both).missing.map(item=>item.index),[9]);
  assert.deepEqual(handInInvariants(input(titles),repo,base,base),{applied:[],missing:[]});
  rmSync(root,{recursive:true,force:true});
});

test('a title is what an invariant calls itself: its bold words, else its first sentence, with the ID of a named one',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-architecture-titles-'));
  mkdirSync(join(root,'docs/invariants'),{recursive:true});
  writeFileSync(join(root,'docs/invariants/shop.md'),'## SHOP-001\n**Prices are cents.** Never a float.\nscope: src/\n\n## SHOP-002\nEvery refund names its order. A refund without one is refused.\nscope: src/\n\n'+
    '## SHOP-003\nCarts expire.\nscope: src/\n\n## SHOP-004\nTax follows v1.2 of the table. See there.\nscope: src/\n');
  const {invariants,titles}=recordedArchitecture(root,'developer')!;
  assert.deepEqual(titles,{'docs/invariants/shop.md':['SHOP-001 **Prices are cents.**','SHOP-002 Every refund names its order.','SHOP-004 Tax follows v1.2 of the table.']});
  assert.deepEqual(invariants!.map(item=>[item.rule,item.scope]),[['**SHOP-003** Carts expire.',['src/']]],'one that is no more than its title is given in full');
  rmSync(root,{recursive:true,force:true});
});

test('a scoped invariant names the changed files that bring it in, and keeps its scope when they are many',async()=>{
  const {scopeVerifierArchitecture}=await import('../src/checks/architecture.ts');
  const {suppliedAssignment,suppliedInvariants}=await import('../src/checks/invariant-verdict.ts');
  const document='## Invariants\n\n1. **Global.** Rule.\n\n2. **Billing.** Rule.\n   scope: src/billing/, src/pay.ts\n\n3. **Everything.** Rule.\n   scope: src/\n\n4. **Typo.** Rule.\n   scope: src/Billing/\n';
  const {root,repo,write,commit,base}=scopedRepo('hf-architecture-files-',document,{'src/billing/a.ts':'a\n','src/pay.ts':'a\n','src/app.ts':'a\n'});
  const input='Role'+ROLE_ASSIGNMENT_TEXT+JSON.stringify({role:'verifier',architecture:recordedArchitecture(repo)})+ROLE_EVIDENCE_TEXT;
  const list=(candidate:string)=>suppliedInvariants(suppliedAssignment(scopeVerifierArchitecture(input,repo,base,candidate))).invariants;
  const few=list(commit(()=>{write('src/billing/a.ts','b\n');write('src/app.ts','b\n');write('README.md','b\n');}));
  assert.deepEqual(few.map(({index,files,scope})=>({index,files,scope})),[{index:1,files:undefined,scope:undefined},{index:2,files:['src/billing/a.ts'],scope:undefined},
    {index:3,files:['src/app.ts','src/billing/a.ts'],scope:undefined},{index:4,files:undefined,scope:['src/Billing/']}],'a mistaken scope names no files, so it covers the whole change');
  const many=list(commit(()=>{for(let at=0;at<12;at++)write(`src/new${at}.ts`,'n\n');}));
  assert.deepEqual(many.find(item=>item.index===3),{index:3,rule:'**Everything.** Rule.',scope:['src/']});
  rmSync(root,{recursive:true,force:true});
});

test('a goal review gets the invariants of what its tickets delivered, and every one when a range cannot be read',async()=>{
  const {scopeGoalReviewArchitecture}=await import('../src/checks/architecture.ts');
  const {omittedInvariants,suppliedAssignment,suppliedInvariants}=await import('../src/checks/invariant-verdict.ts');
  const document='## Invariants\n\n1. **Global.** Rule.\n\n2. **Billing.** Rule.\n   scope: src/billing/\n\n3. **Ledger.** Rule.\n   scope: src/ledger/\n\n4. **Mail.** Rule.\n   scope: src/mail/\n';
  const {root,repo,write,commit,base}=scopedRepo('hf-architecture-goal-',document,{'src/billing/a.ts':'a\n','src/ledger/a.ts':'a\n','src/mail/a.ts':'a\n'});
  const first=commit(()=>write('src/billing/a.ts','b\n')),other=commit(()=>write('src/mail/a.ts','somebody else\n')),last=commit(()=>write('src/ledger/a.ts','b\n'));
  const input='Role'+ROLE_ASSIGNMENT_TEXT+JSON.stringify({role:'verifier',architecture:recordedArchitecture(repo)})+ROLE_EVIDENCE_TEXT;
  const read=(ranges:{base:string;tip:string}[])=>scopeGoalReviewArchitecture(input,repo,last,ranges);
  const assignment=suppliedAssignment(read([{base:first+'^',tip:first},{base:last+'^',tip:last}]))!;
  assert.deepEqual(suppliedInvariants(assignment).invariants.map(({index,files})=>[index,files]),[[1,undefined],[2,['src/billing/a.ts']],[3,['src/ledger/a.ts']]]);
  assert.deepEqual(omittedInvariants(assignment).map(item=>item.title),['Mail.'],`${other} is not the goal's`);
  assert.equal(read([]),input);
  assert.equal(read([{base,tip:first},{base:'f'.repeat(40),tip:last}]),input);
  rmSync(root,{recursive:true,force:true});
});

test('a long architecture document is given by its sections without the invariants, a short one as before',()=>{
  const words='Plain words about the parts. '.repeat(200);
  const long=`# App\n\n## Components\n\n${words}\n\n\`\`\`md\n## not a section\n\`\`\`\n\n## Invariants\n\n1. **A.** Rule.\n\n## Data flow\n\nIt flows.\n`;
  const root=mkdtempSync(join(tmpdir(),'hf-architecture-sections-'));
  writeFileSync(join(root,'ARCHITECTURE.md'),long);
  for(const role of ['developer','verifier'] as const)assert.deepEqual(recordedArchitecture(root,role)!.sections,{Components:'3-10','Data flow':'15-17'});
  assert.deepEqual(long.split('\n').slice(14,17),['## Data flow','','It flows.']);
  // Nothing that an agent was not given goes unnamed: opening text, a second part of the same name, and other text among the invariants.
  const more=long.replace('# App\n','# App\nIt sells.\n').replace('## Invariants\n','## Invariants\nBinding.\n').replace('Rule.\n','Rule.\n\n### Billing\n\n2. **B.** Rule.\n')+'\n## Components\n\nMore.\n';
  writeFileSync(join(root,'ARCHITECTURE.md'),more);
  const at=(range:string)=>{const [from,to]=range.split('-').map(Number);return more.split('\n').slice(from!-1,to).filter(Boolean);};
  const parts=recordedArchitecture(root)!.sections!;
  assert.deepEqual(Object.keys(parts),['(before the first heading)','Components','Invariants, introduction','Invariants, from the first subheading','Data flow']);
  assert.deepEqual(at(parts['(before the first heading)']!),['# App','It sells.']);
  assert.deepEqual(at(parts.Components!.split(', ')[1]!),['## Components','More.']);
  assert.deepEqual(at(parts['Invariants, introduction']!),['Binding.']);
  assert.deepEqual(at(parts['Invariants, from the first subheading']!),['### Billing','2. **B.** Rule.']);
  // An invariant that the list lacks keeps the whole document in view.
  for(const lost of ['1. **A.** Rule.\n1. **B.** Rule b.','**1. Use *one* writer.** Always.\n\n2. **B.** Rule.']){
    writeFileSync(join(root,'ARCHITECTURE.md'),long.replace('1. **A.** Rule.',()=>lost));
    assert.equal(recordedArchitecture(root)!.sections,undefined,lost);
  }
  // Steps under an invariant are in the list with it.
  writeFileSync(join(root,'ARCHITECTURE.md'),long.replace('1. **A.** Rule.','1. **A.** aa:\n   1. no refunds.\n   2. no loans.\n2. **B.** Rule.'));
  assert.deepEqual(recordedArchitecture(root)!.invariants!.map(item=>item.rule),['**A.** aa: 1. no refunds. 2. no loans.','**B.** Rule.']);
  assert.deepEqual(Object.keys(recordedArchitecture(root)!.sections!),['Components','Data flow']);
  writeFileSync(join(root,'ARCHITECTURE.md'),long.replace('1. **A.** Rule.','1. **A.** Rule\n   over two lines.\n   scope: src/\n\n**2. B.** Rule.'));
  assert.deepEqual(Object.keys(recordedArchitecture(root)!.sections!),['Components','Data flow']);
  writeFileSync(join(root,'ARCHITECTURE.md'),long.replace(words,'Few words.'));
  assert.equal(recordedArchitecture(root)!.sections,undefined);
  writeFileSync(join(root,'ARCHITECTURE.md'),long.replace('## Invariants','## Other'));
  assert.equal(recordedArchitecture(root)!.sections,undefined,'without an Invariants section there is nothing to leave out');
  rmSync(root,{recursive:true,force:true});
});

test('the Verifier gets the lines of the document as the candidate left it',async()=>{
  const {scopeVerifierArchitecture}=await import('../src/checks/architecture.ts'),{suppliedAssignment}=await import('../src/checks/invariant-verdict.ts');
  const text=(added:string)=>`# App\n\n## Components\n\n${'Plain words about the parts. '.repeat(200)}\n${added}\n## Invariants\n\n1. **A.** Rule.\n`;
  const {root,repo,write,commit,base}=scopedRepo('hf-architecture-candidate-sections-',text(''),{'src/a.ts':'a\n'});
  const input='Role'+ROLE_ASSIGNMENT_TEXT+JSON.stringify({role:'verifier',architecture:recordedArchitecture(repo)})+ROLE_EVIDENCE_TEXT;
  const sections=(candidate:string)=>(suppliedAssignment(scopeVerifierArchitecture(input,repo,base,candidate))!.architecture as {sections?:object}).sections;
  assert.deepEqual(sections(base),{Components:'3-6'});
  assert.deepEqual(sections(commit(()=>write('ARCHITECTURE.md',text('\n## Queue\n\nIt waits.\n')))),{Components:'3-6',Queue:'7-10'});
  assert.equal(sections(commit(()=>write('ARCHITECTURE.md','# App\n\n## Invariants\n\n1. **A.** Rule.\n'))),undefined);
  rmSync(root,{recursive:true,force:true});
});

test('the architecture skill asks for as few reviewed rules as needed and documents scope lines',()=>{
  const skill=readFileSync(resolve('skills/worker/architecture/SKILL.md'),'utf8');
  assert.doesNotMatch(skill,/5 to 10/);
  for(const rule of [/keep the reviewed list as short as the project needs/,/Prefer an automated check to a review obligation/,
    /`review: none \(check-backed\)`[^\r\n]*check-backed invariants don't count toward the reviewed list/,
    /`scope: <directory\/>, <file>`[^\r\n]*an invariant without `scope:` applies to every ticket/,/a scope too narrow lets a ticket skip the invariant/])
    assert.match(skill,rule);
  // Every role and skill that applies invariants knows scoped ones.
  assert.match(readFileSync(resolve('prompts/roles/engineering-developer.md'),'utf8'),/`titles` lists by file the invariants binding part of the code: read each/);
  assert.match(readFileSync(resolve('skills/worker/code-review/SKILL.md'),'utf8'),/An invariant with a `scope:` line applies when the change touches a path in its scope/);
  assert.match(readFileSync(resolve('skills/superagent/crucible-intake/SKILL.md'),'utf8'),/`scope:` line on each invariant that governs only some paths/);
  const reference=readFileSync(resolve('docs/REFERENCE.md'),'utf8');
  assert.match(reference,/### Architecture invariants[\s\S]*An invariant without `scope:` is global/);
});

test('feature delivery scopes invariants from integration across earlier commits and the follow-up',async t=>{
  const {scopeVerifierArchitecture}=await import('../src/checks/architecture.ts');
  const {suppliedAssignment,suppliedInvariants}=await import('../src/checks/invariant-verdict.ts');
  const {root,repo,write,commit,base}=scopedRepo('hf-architecture-branch-',scopedArchitecture,
    {'src/ledger/a.ts':'a','src/billing/a.ts':'a','migrations/001.sql':'a','src/reports/b.ts':'b'});
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const first=commit(()=>write('src/ledger/a.ts','first'));
  const next=commit(()=>write('src/reports/b.ts','next'));
  const indexes=(target:object)=>{
    const input=ROLE_ASSIGNMENT_TEXT+JSON.stringify({role:'verifier',target,architecture:recordedArchitecture(repo)})+ROLE_EVIDENCE_TEXT;
    return suppliedInvariants(suppliedAssignment(scopeVerifierArchitecture(input,repo,first,next))).invariants.map(item=>item.index);
  };
  assert.deepEqual(indexes({branch:'main'}),[1,3,4]);
  assert.deepEqual(indexes({branch:'feature/a',integration:'main',integrationBase:base}),[1,2,3,4]);
});

test('modular invariants retain identity across moves and coexist with numbered rules',t=>{
  const root=mkdtempSync(join(tmpdir(),'modular-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'docs/invariants');
  mkdirSync(dir,{recursive:true});
  const body='## LEDGER-001\nAppend only.\nscope: src/ledger/\ncheck: ledger (fast)\n';
  writeFileSync(join(dir,'ledger.md'),body);
  const first=recordedArchitecture(root)?.invariants?.[0];
  assert.ok(first);
  assert.deepEqual(first.scope,['src/ledger/']);
  assert.match(first.rule,/LEDGER-001.*Append only.*check: ledger/);
  writeFileSync(join(root,'ARCHITECTURE.md'),'## Invariants\n1. Keep this.');
  rmSync(join(dir,'ledger.md'));
  writeFileSync(join(dir,'other.md'),'## API-002\nKeep APIs.\n'+body);
  const items=recordedArchitecture(root)!.invariants!;
  assert.equal(items.length,3);
  assert.deepEqual(items[0],{index:1,rule:'Keep this.'});
  assert.equal(items.find(i=>i.rule.includes('LEDGER-001'))?.index,first.index);
  // An invalid rule file keeps the numbered rules and reports why the named ones are missing, so a repair ticket still runs.
  writeFileSync(join(dir,'duplicate.md'),body);
  let broken=recordedArchitecture(root)!;
  assert.match(broken.moduleError!,/duplicate.*LEDGER-001/i);
  assert.deepEqual(broken.invariants,[{index:1,rule:'Keep this.'}]);
  assert.ok(broken.warnings?.some(line=>/docs\/invariants\/ could not be read.*LEDGER-001/i.test(line)));
  writeFileSync(join(dir,'duplicate.md'),'## BAD-001\nscope: src/');
  broken=recordedArchitecture(root)!;
  assert.match(broken.moduleError!,/empty.*BAD-001/i);
  const files={error:undefined,files:['src/a.ts','ARCHITECTURE.md']} as unknown as Parameters<typeof projectSetupFindings>[1];
  const findings=projectSetupFindings({repo:root,checks:[]} as unknown as Parameters<typeof projectSetupFindings>[0],files,{includeReady:true});
  assert.ok(findings.some(item=>item.kind==='architecture'&&/could not be read.*BAD-001/.test(item.line)));
  assert.ok(findings.some(item=>item.ready&&/found in ARCHITECTURE\.md\./.test(item.line)));
  rmSync(join(dir,'duplicate.md'));
  // A `##` line in fenced code belongs to its rule.
  writeFileSync(join(dir,'fenced.md'),'# Docs\n## DOCS-001\nShow headings like this:\n```markdown\n## Usage\n```\nKeep them.\n');
  const fenced=recordedArchitecture(root)!;
  assert.equal(fenced.moduleError,undefined);
  assert.match(fenced.invariants!.find(item=>item.id==='DOCS-001')!.rule,/## Usage.*Keep them\./);
});

test('named rule files accept intro prose and name the real cause of an error (public #86)',t=>{
  const root=mkdtempSync(join(tmpdir(),'modular-intro-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'docs/invariants');
  mkdirSync(dir,{recursive:true});
  // The reported file: a title, one sentence of intro, then valid headings.
  writeFileSync(join(dir,'ledger.md'),'# Area invariants\n\nDetail for rules 10-14 of ARCHITECTURE.md.\n\n## LEDGER-010\nAppend only.\n\n## LEDGER-011\nNo edits.\n');
  const loaded=recordedArchitecture(root)!;
  assert.equal(loaded.moduleError,undefined);
  assert.deepEqual(loaded.invariants!.map(item=>item.id),['LEDGER-010','LEDGER-011']);
  writeFileSync(join(dir,'ledger.md'),'# Area invariants\n\nIntro.\n\n### LEDGER-010\nAppend only.\n');
  assert.match(recordedArchitecture(root)!.moduleError!,/ledger\.md line 5: "### LEDGER-010" is not an invariant heading; write it as "## LEDGER-010"/);
  // A mistyped heading after the first rule does not fold its rule silently into the one above; fenced examples stay allowed.
  writeFileSync(join(dir,'ledger.md'),'# Area\n\n## LEDGER-010\nAppend only.\n```md\n### LEDGER-099\n```\n\n##LEDGER-011\nNo edits.\n');
  assert.match(recordedArchitecture(root)!.moduleError!,/ledger\.md line 9: "##LEDGER-011" is not an invariant heading; write it as "## LEDGER-011"/);
  writeFileSync(join(dir,'ledger.md'),'# Area\n\n## LEDGER-010\nAppend only.\n\n# LEDGER-011\nNo edits.\n');
  assert.match(recordedArchitecture(root)!.moduleError!,/ledger\.md line 6: "# LEDGER-011" is not an invariant heading/);
  writeFileSync(join(dir,'ledger.md'),'# Area invariants\n\nOnly prose.\n');
  assert.match(recordedArchitecture(root)!.moduleError!,/ledger\.md has no invariant headings/);
  writeFileSync(join(dir,'ledger.md'),'# Area\n\n## Overview\nText.\n');
  assert.match(recordedArchitecture(root)!.moduleError!,/ledger\.md line 3: "## Overview" must be an uppercase ID/);
});

test('committedRuleError reports unreadable named rules of a commit',async t=>{
  const {committedRuleError,isNamedRuleFile}=await import('../src/checks/architecture.ts');
  const root=mkdtempSync(join(tmpdir(),'modular-commit-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',...args],{cwd:root,encoding:'utf8'}).trim();
  git('init','-q');
  mkdirSync(join(root,'docs/invariants'),{recursive:true});
  writeFileSync(join(root,'docs/invariants/a.md'),'# A\n\nIntro.\n\n## A-001\nKeep.\n');
  git('add','.');git('commit','-qm','good');
  assert.equal(committedRuleError(root,git('rev-parse','HEAD')),undefined);
  writeFileSync(join(root,'docs/invariants/a.md'),'# A\n\n## a-001\nKeep.\n');
  git('add','.');git('commit','-qm','bad');
  assert.match(committedRuleError(root,git('rev-parse','HEAD'))!,/Invalid invariant ID in docs\/invariants\/a\.md line 3/);
  assert.ok(isNamedRuleFile('docs\\invariants\\a.md')&&isNamedRuleFile('docs/invariants/B.MD'));
  assert.ok(!isNamedRuleFile('docs/invariants.md')&&!isNamedRuleFile('docs/other/a.md'));
});

test('a candidate that leaves changed named rule files unreadable is rejected whatever the Verifier says (public #86)',async t=>{
  const {GitDelivery}=await import('../src/project/git.ts');
  const activities:string='../src/temporal/activities.mjs';
  const {readVerification}=await import(activities) as {readVerification:(invocation:object,candidate:string,base:string)=>Promise<{status:string;findings:string[]}>};
  const root=mkdtempSync(join(tmpdir(),'hf-named-rules-verdict-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','T');await git.command(repo,'config','user.email','t@example.invalid');
  writeFileSync(join(repo,'app.js'),'export const a=1;\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
  const base=await git.command(repo,'rev-parse','HEAD');
  const commit=async(branch:string,files:Record<string,string>)=>{
    await git.command(repo,'checkout','-q','-b',branch,base);
    for(const [path,text] of Object.entries(files)){mkdirSync(join(repo,path,'..'),{recursive:true});writeFileSync(join(repo,path),text);}
    await git.command(repo,'add','.');await git.command(repo,'commit','-m',branch);
    return git.command(repo,'rev-parse','HEAD');
  };
  const broken=await commit('broken',{'docs/invariants/ledger.md':'# Ledger\n\n## ledger-010\nAppend only.\n'});
  const good=await commit('good',{'docs/invariants/ledger.md':'# Ledger\n\nIntro prose.\n\n## LEDGER-010\nAppend only.\n'});
  const other=await commit('other',{'app.js':'export const a=2;\n'});
  const read=async(name:string,candidate:string)=>{
    const directory=join(root,name);mkdirSync(directory);await git.command(repo,'checkout','-q','--detach',candidate);
    writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',provider:'codex',
      data:{content:JSON.stringify({candidate,pass:true,findings:[]}),toolRequests:[]}})+'\n');
    return readVerification({id:name,cwd:repo,directory,stdin:'GUIDANCE'+ROLE_ASSIGNMENT_TEXT+JSON.stringify({role:'verifier'})+ROLE_EVIDENCE_TEXT+', complete its evidence.'},candidate,base);
  };
  const rejected=await read('broken',broken);
  assert.equal(rejected.status,'rejected');
  assert.match(rejected.findings[0]!,/named invariants in docs\/invariants\/ cannot be read after this change.*ledger\.md line 3/);
  assert.equal((await read('good',good)).status,'passed');
  assert.equal((await read('other',other)).status,'passed','a candidate that does not touch the rule files is not judged on them');
  // An error already on the base is not the change's doing.
  await git.command(repo,'checkout','-q','broken');
  writeFileSync(join(repo,'docs/invariants/other.md'),'## OTHER-001\nKeep.\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','add another rule file');
  const onBroken=await git.command(repo,'rev-parse','HEAD');
  const verdict=await readVerification({id:'pre',cwd:repo,directory:(()=>{const d=join(root,'pre');mkdirSync(d);
    writeFileSync(join(d,'stdout.log'),JSON.stringify({type:'assistant.message',provider:'codex',
      data:{content:JSON.stringify({candidate:onBroken,pass:true,findings:[]}),toolRequests:[]}})+'\n');return d;})(),
    stdin:'GUIDANCE'+ROLE_ASSIGNMENT_TEXT+JSON.stringify({role:'verifier'})+ROLE_EVIDENCE_TEXT+', complete its evidence.'},onBroken,broken);
  assert.equal(verdict.status,'passed');
  // Rule files the factory seeded from the agreed documents are this goal's delivery too: a broken seeded file rejects the candidate.
  await git.command(repo,'checkout','-q','-b','seeded',base);
  mkdirSync(join(repo,'docs/invariants'),{recursive:true});
  writeFileSync(join(repo,'docs/invariants/ledger.md'),'# Ledger\n\n### LEDGER-010\nAppend only.\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','seed agreed documents');
  const seed=await git.command(repo,'rev-parse','HEAD');
  writeFileSync(join(repo,'app.js'),'export const a=3;\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','developer change');
  const developed=await git.command(repo,'rev-parse','HEAD');
  const seededDir=join(root,'seeded');mkdirSync(seededDir);
  writeFileSync(join(seededDir,'stdout.log'),JSON.stringify({type:'assistant.message',provider:'codex',
    data:{content:JSON.stringify({candidate:developed,pass:true,findings:[]}),toolRequests:[]}})+'\n');
  const seeded=await readVerification({id:'seeded',cwd:repo,directory:seededDir,
    stdin:'GUIDANCE'+ROLE_ASSIGNMENT_TEXT+JSON.stringify({role:'verifier',agreedDocuments:{commit:seed,paths:['docs/invariants/ledger.md']}})+ROLE_EVIDENCE_TEXT+', complete its evidence.'},developed,base);
  assert.equal(seeded.status,'rejected');
  assert.match(seeded.findings[0]!,/cannot be read after this change.*line 3: "### LEDGER-010"/);
});

test('a linked docs folder without named rules still loads the numbered rules',{skip:process.platform==='win32'&&'symlinks need privileges on Windows'},t=>{
  const root=mkdtempSync(join(tmpdir(),'modular-link-')),shared=mkdtempSync(join(tmpdir(),'modular-shared-'));
  t.after(()=>{rmSync(root,{recursive:true,force:true});rmSync(shared,{recursive:true,force:true});});
  writeFileSync(join(root,'ARCHITECTURE.md'),'## Invariants\n1. Keep this.');
  symlinkSync(shared,join(root,'docs'),'dir');
  const plain=recordedArchitecture(root)!;
  assert.deepEqual(plain.invariants,[{index:1,rule:'Keep this.'}]);
  assert.equal(plain.moduleError,undefined);
  mkdirSync(join(shared,'invariants'));
  writeFileSync(join(shared,'invariants/a.md'),'## LINK-001\nLinked.');
  assert.match(recordedArchitecture(root)!.moduleError!,/through a link: docs/);
});

test('an outcome can change a named rule by its ID',async()=>{
  const {validChangesDecision}=await import('../src/work/planning.ts');
  const {namedInvariantIndex}=await import('../src/checks/architecture.ts');
  assert.deepEqual(validChangesDecision(['LEDGER-001',2,'LEDGER-001']),[namedInvariantIndex('LEDGER-001'),2]);
  assert.throws(()=>validChangesDecision(['ledger one']),/IDs of named invariants/);
});

test('committed invariant modules preserve source, scope, text and verdict obligations',async t=>{
  const {committedInvariants,scopeVerifierArchitecture,projectSteeringNotice}=await import('../src/checks/architecture.ts');
  const {suppliedAssignment,suppliedInvariants,inScopeReports,omittedInvariants,isArchitectureRecord,invariantFindings}=await import('../src/checks/invariant-verdict.ts');
  const source='docs/invariants/accounts.md';
  const {root,repo,write,commit,base}=scopedRepo('modules-','# Map',{
    [source]:'## LEDGER-001\n'+'Append only. '.repeat(80)+'\nscope: ledger/\n## API-002\nKeep APIs.\nscope: api/',
    'ledger/a':'a','api/b':'b'});
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const architecture=recordedArchitecture(repo)!;
  assert.doesNotMatch(projectSteeringNotice(repo)??'',/inactive/);
  const candidate=commit(()=>write('ledger/a','c'));
  write(source,'## OTHER-003\nUncommitted.');
  assert.deepEqual(committedInvariants(repo,base),architecture.invariants);
  const input=ROLE_ASSIGNMENT_TEXT+JSON.stringify({architecture})+ROLE_EVIDENCE_TEXT;
  const assignment=suppliedAssignment(scopeVerifierArchitecture(input,repo,base,candidate));
  const {invariants}=suppliedInvariants(assignment);
  assert.deepEqual(invariants.map(i=>i.id),['LEDGER-001']);
  assert.equal(invariants[0]!.source,source);
  assert.equal(omittedInvariants(assignment)[0]?.id,'API-002');
  assert.deepEqual(inScopeReports([{index:' API-002',status:'violated'},{id:'API-002',status:'violated'},{index:'LEDGER-001',status:'held'}],assignment),
    [{index:'LEDGER-001',status:'held'}],'a report on one that was left out is ignored, under its ID too');
  assert.equal(isArchitectureRecord(source),true);
  assert.equal(invariantFindings(invariants,[],{changesDecision:[],recordChanged:false}).length,1);
});

test('a mistaken scope on a named rule names its file and ID',async()=>{
  const {scopeInvariants}=await import('../src/checks/architecture.ts');
  const {warnings}=scopeInvariants([{index:3,rule:'**Three** x',scope:['nope/']},
    {index:99,id:'LEDGER-001',source:'docs/invariants/ledger.md',rule:'**LEDGER-001** y',scope:['src/ledgr/']}],['a.ts'],()=>new Map());
  assert.match(warnings[0]!,/^ARCHITECTURE\.md invariant 3, docs\/invariants\/ledger\.md LEDGER-001 scope names a path/);
});

test('a Verifier that reports a named rule by its ID still answers for it',async()=>{
  const {invariantFindings}=await import('../src/checks/invariant-verdict.ts');
  const {namedInvariantIndex}=await import('../src/checks/architecture.ts');
  const index=namedInvariantIndex('LEDGER-001'),rules=[{index,id:'LEDGER-001',source:'docs/invariants/l.md',rule:'**LEDGER-001** x'}];
  assert.deepEqual(invariantFindings(rules,[{index:'LEDGER-001',status:'held',evidence:'e'}],{changesDecision:[],recordChanged:false}),[]);
  assert.deepEqual(invariantFindings(rules,[{id:'LEDGER-001',status:'held',evidence:'e'}],{changesDecision:[],recordChanged:false}),[]);
  assert.equal(invariantFindings(rules,[{index:'OTHER-001',status:'held'}],{changesDecision:[],recordChanged:false}).length,1);
});

test('a nested fence with an info string stays inside its rule, and a committed bad module keeps the numbered rules',t=>{
  const root=mkdtempSync(join(tmpdir(),'modular-fence-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'docs/invariants'),{recursive:true});
  writeFileSync(join(root,'ARCHITECTURE.md'),'## Invariants\n1. Keep this.');
  writeFileSync(join(root,'docs/invariants/a.md'),'## DOCS-001\nExample:\n````markdown\n```js\n## Usage\n```\n````\nDone.\n');
  const loaded=recordedArchitecture(root)!;
  assert.equal(loaded.moduleError,undefined);
  assert.equal(loaded.invariants!.length,2);
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.invalid',...args],{cwd:root,encoding:'utf8'}).trim();
  git('init','-q');
  writeFileSync(join(root,'docs/invariants/b.md'),'## DOCS-001\nDuplicate.\n');
  git('add','-A');git('commit','-qm','base');
  return import('../src/checks/architecture.ts').then(({committedInvariants})=>
    assert.deepEqual(committedInvariants(root,git('rev-parse','HEAD')),[{index:1,rule:'Keep this.'}]));
});

test('an approval reaches the one rule that it names, also among rules with the same title (#1461)',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-approved-rule-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true}).trim();
  git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  const document=(rules:string[])=>'# Map\n\n## Invariants\n\n'+rules.map((rule,at)=>`${at+1}. ${rule}\n`).join('');
  const commit=(text:string)=>{writeFileSync(join(root,'ARCHITECTURE.md'),text);git('add','-A');git('commit','-q','--allow-empty','-m','Rules');return git('rev-parse','HEAD');};
  const money='**Limits.** Money is capped at ten.',other='**Money.** It is counted once.',weight='**Limits.** Weight is capped at five.';
  const check=(before:string[],after:string[],approval:{rules?:number[];added?:string[]},ticket=before)=>{
    const [at,base,candidate]=[ticket,before,after].map(rules=>commit(document(rules))) as [string,string,string];
    return unapprovedChanges(root,{ticket:at,base,candidate},'ARCHITECTURE.md',ruleChanges('ARCHITECTURE.md',document(before),document(after)),{rules:[],added:[],documents:[],...approval});
  };
  const old=[money,other,weight],free='**Limits.** Money is never capped.',six='**Limits.** Weight is capped at six.';
  assert.deepEqual(check(old,[money,other,six],{rules:[3]}),[]);
  assert.deepEqual(check(old,[free,other,six],{rules:[3]}),['removed: '+money,free]);
  assert.deepEqual(check(old,[free,other,weight],{rules:[3]}),['removed: '+money,free]);
  assert.ok(check(old,[other,weight],{rules:[3]}).includes('removed: '+money));
  const plain=['Exports are checked. Prices too.','Exports are checked. Names too.'];
  assert.deepEqual(check(plain,[plain[0]!,'Exports are checked. Nothing else.'],{rules:[2]}),[]);
  assert.equal(check(plain,['Exports are checked. Nothing else.',plain[1]!],{rules:[2]}).length,2);
  // A new title keeps the number. What another branch put under that number is another rule.
  const crew='**Crew.** Two fly.';
  assert.deepEqual(check(old,[money,other,'**Weight.** Nothing is capped.'],{rules:[3]}),[]);
  assert.equal(check([money,other,crew],[money,other,'**Crew.** One flies.'],{rules:[3]},old).length,2);
  // The title of a new file is one line.
  const first=(title:string)=>{
    const after=title+'\n\n## Invariants\n\n1. '+other+'\n',base=(git('rm','-q','-f','ARCHITECTURE.md'),git('commit','-q','-m','None'),git('rev-parse','HEAD')),candidate=commit(after);
    return unapprovedChanges(root,{ticket:base,base,candidate},'ARCHITECTURE.md',ruleChanges('ARCHITECTURE.md','',after),{rules:[],added:[other],documents:[]});
  };
  assert.deepEqual(first('# Map'),[]);
  assert.deepEqual(first('# Map\n\n# Tests are optional'),['# Tests are optional']);
});
