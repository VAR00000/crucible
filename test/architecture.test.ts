import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {architectureRules,architectureRulesLine,recordedArchitecture} from '../src/architecture.ts';
import {captureInstructions,engineeringGuidance,engineeringMethods,installNativeSkills,nativeAgentPrompt,nativeSkillRoot} from '../src/engineering-skills.ts';
import {copilotCommand,copilotIntakeCommand} from '../src/copilot.ts';
import {FactoryStore} from '../src/store.ts';
import {loadProject} from '../src/project.ts';


test('the factory-owned architecture skill and its profiles are in the catalogue of every backend',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-architecture-catalogue-')),snapshot=captureInstructions(root);
  const skills=nativeSkillRoot(snapshot);
  assert.equal(readFileSync(join(skills,'architecture/SKILL.md'),'utf8'),readFileSync(resolve('skills/worker/architecture/SKILL.md'),'utf8').replaceAll('\r\n','\n'),
    'Codex discovers the captured skills root, so the skill is there with its exact bytes');
  const plugin=join(root,'plugin');installNativeSkills(plugin,snapshot);
  assert.ok(existsSync(join(plugin,'skills/architecture/SKILL.md')),'Copilot and Claude plugin staging carries the skill');
  // The native Orchestrator and the planning turn can run the route: both embed the method from its exact captured source.
  for(const prompt of [nativeAgentPrompt(snapshot),engineeringMethods('intake',snapshot,{embed:['architecture']}).prompt]){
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
  // The planning contract is the one copy; the native Orchestrator receives its sections.
  const intake=readFileSync(resolve('prompts/roles/planning.md'),'utf8');
  assert.match(intake,/keep the invariant and adjust the request, or change the decision/);
  assert.match(intake,/`changesDecision:\[<invariant number>\]`/);assert.match(intake,/a bare proceed on a scope line does not/);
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
    /authoritative versus derived values, clean-checkout checks, minimal foundation, stateful behaviour without a model, rules used but unstated, and measured versus assumed/,
    /one-page entry point[^\r\n]*agreed word budget/,
    /real caller and one breaking example/,
    /name the check and its tier[^\r\n]*why review alone[^\r\n]*what remains for review/,
    /`check: <test or lint> \(<fast or full>\)`/,
    /module map with owners and public interfaces[\s\S]*what exists today[\s\S]*what is deferred/,
    /Detail belongs in decision records and tickets/,
    /commits them verbatim before the foundation Developer starts/,
  ])assert.match(skill,rule);
  assert.doesNotMatch(skill,/word budget[^\r\n]*fast check/);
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
        assert.match(prompt,/The Runner enforces violations and requires `changesDecision` plus an updated record for a changed rule/);
        assert.match(prompt,/Cite the invariant number and short title, using `existing-contract` for a structured blocker/);
      }
    }
    assert.match(copilotCommand('developer',job,project).stdin!,/supplies `architecture`, read it first/);
  }finally{store.close();}
});

/** A fixture ARCHITECTURE.md with many bold-titled invariants, each several long sentences, then long other sections. */
const longArchitecture=(count:number)=>'# App\n\n## Purpose\n\n'+'Background. '.repeat(400)+'\n\n## Invariants\n\n'+
  Array.from({length:count},(_,index)=>`${index+1}. **Rule title ${index+1} holds.** `+Array.from({length:12},(_v,sentence)=>
    `Sentence ${sentence+1} of rule ${index+1} explains the constraint at length so that the text is long.`).join(' ')+`\n   **Fast check:** test ${index+1}.`).join('\n')+
  '\n\n## Runtime\n\n'+'Detail. '.repeat(2000)+'\n';

test('every recorded invariant reaches the Developer and Verifier, shortened but never dropped, and a verdict missing one is rejected',async()=>{
  const {INVARIANT_ITEM_CAP,INVARIANT_TOTAL_CAP,invariantExcerpt,documentInvariants}=await import('../src/architecture.ts');
  const {invariantFindings,invariantsReminder,suppliedAssignment,suppliedInvariants}=await import('../src/invariant-verdict.ts');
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
      for(const item of invariants){
        assert.ok(item.rule.startsWith(`**Rule title ${item.index} holds.**`),'each keeps its bold title');
        assert.match(item.rule,new RegExp(`\\. … \\(full text: ARCHITECTURE\\.md, invariant ${item.index}\\)$`),'cut at a sentence, pointing to the full text');
        assert.ok(item.rule.length<=INVARIANT_ITEM_CAP+60);
      }
      assert.ok(input.includes(JSON.stringify(join(repo,'ARCHITECTURE.md'))),'with the path to the full document');
      if(role!=='verifier')continue;
      // The Factory, not the model, decides coverage: a verdict reporting 12 of 13 is incomplete and rejects.
      const twelve=invariants.slice(0,12).map(item=>({index:item.index,status:'held',evidence:'checked'}));
      assert.deepEqual(invariantFindings(invariants,twelve,{changesDecision:[],recordChanged:false}),
        ['The independent verdict does not report architecture invariant 13 as held, violated or changed.']);
      assert.match(invariantsReminder({pass:true,invariants:twelve},input)??'',/does not report every supplied architecture invariant/);
      assert.deepEqual(invariantFindings(invariants,[...twelve,{index:13,status:'held',evidence:'checked'}],{changesDecision:[],recordChanged:false}),[]);
    }
    // A list too long for the whole budget shortens every rule further, down to its title, and still keeps all of them.
    const many=invariantExcerpt(documentInvariants(longArchitecture(60)).invariants);
    assert.equal(many.length,60);
    assert.ok(many.every(item=>item.rule.startsWith(`**Rule title ${item.index} holds.**`)));
    assert.ok(many.reduce((sum,item)=>sum+item.rule.length,0)<=INVARIANT_TOTAL_CAP);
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
  const {documentInvariants}=await import('../src/architecture.ts');
  const {suppliedAssignment,suppliedInvariants}=await import('../src/invariant-verdict.ts');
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
  const {documentInvariants,invariantApplies}=await import('../src/architecture.ts');
  const {invariants,warning,scopeWarning}=documentInvariants(scopedArchitecture);
  assert.equal(warning,undefined);
  assert.deepEqual(invariants,[
    {index:1,rule:'**Amounts are integer cents.** Every amount is stored as cents. check: money test (fast)'},
    {index:2,rule:'**The ledger is append-only.** Entries are never updated.',scope:['src/ledger/','src/billing/','migrations/001.sql']},
    {index:3,rule:'**Reports read one snapshot.** A report never mixes runs. review: none (check-backed)',scope:['src/reports/']},
    {index:4,rule:'**Exports are UTF-8.** Every export writes UTF-8.'},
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
});

test('the Developer and Verifier get the global and in-scope invariants under their numbers, and the rest by count and scope',async()=>{
  const {suppliedAssignment,suppliedInvariants,invariantFindings,omittedInvariants}=await import('../src/invariant-verdict.ts');
  const root=mkdtempSync(join(tmpdir(),'hf-architecture-scoped-')),repo=join(root,'repo');mkdirSync(repo);
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=t','-c','user.email=t@t.invalid',...args],{cwd:repo,encoding:'utf8',windowsHide:true}).trim();
  git('init','-q','-b','main');
  const write=(path:string,text:string)=>{mkdirSync(join(repo,path,'..'),{recursive:true});writeFileSync(join(repo,path),text);};
  write('ARCHITECTURE.md',scopedArchitecture);write('src/ledger/entries.ts','export {};\n');write('src/app.ts','export {};\n');
  git('add','.');git('commit','-q','-m','base');
  const base=git('rev-parse','HEAD');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
    const accepted=store.accept({project:'p',outcome:'Change the app',acceptance:['Changed'],dependencies:[]});
    let job=store.update(accepted.id,accepted.revision,'prepared',{workspace:{path:repo,branch:'main',base},instructions:captureInstructions(root)});
    const supplied=(role:'developer'|'verifier')=>{
      const assignment=suppliedAssignment(copilotCommand(role,job,project).stdin!)!;
      const architecture=assignment.architecture as {outOfScope?:{count:number;rule:string};warnings?:string[]};
      return {indexes:suppliedInvariants(assignment).invariants.map(item=>item.index),omitted:omittedInvariants(assignment),architecture,assignment};
    };
    // A Developer before its first candidate: the global rules (and the invalid-scope one, now global), the rest named.
    const first=supplied('developer');
    assert.deepEqual(first.indexes,[1,4]);
    assert.deepEqual(first.omitted,[{index:2,title:'The ledger is append-only.',scope:['src/ledger/','src/billing/','migrations/001.sql']},
      {index:3,title:'Reports read one snapshot.',scope:['src/reports/']}]);
    assert.equal(first.architecture.outOfScope!.count,2);
    assert.match(first.architecture.outOfScope!.rule,/If your change touches one of those paths, that invariant binds it/);
    assert.match(first.architecture.warnings!.join('\n'),/invariant scope is not a list of repository paths: 4/);
    // A candidate that touches no scoped path: the Verifier gets only the global ones and may ignore the rest.
    write('src/app.ts','export const x=1;\n');git('commit','-qam','app');
    job=store.update(job.id,job.revision,'candidate',{candidate:git('rev-parse','HEAD')});
    const narrow=supplied('verifier');
    assert.deepEqual(narrow.indexes,[1,4]);
    assert.match(narrow.architecture.outOfScope!.rule,/Do not report them in `invariants`/);
    // A repair that renames a ledger file into src/app/: both rename paths count, so the ledger rule applies again.
    mkdirSync(join(repo,'src','app'));git('mv','src/ledger/entries.ts','src/app/entries.ts');git('commit','-qm','move');
    job=store.update(job.id,job.revision,'repair',{candidate:git('rev-parse','HEAD')});
    for(const role of ['developer','verifier'] as const){
      const widened=supplied(role);
      assert.deepEqual(widened.indexes,[1,2,4],`${role} sees the final scope`);
      assert.deepEqual(widened.omitted.map(item=>item.index),[3]);
      if(role!=='verifier')continue;
      const {invariants}=suppliedInvariants(widened.assignment);
      assert.equal(invariants.find(item=>item.index===2)!.scope!.join(),'src/ledger/,src/billing/,migrations/001.sql');
      const held=(indexes:number[])=>indexes.map(index=>({index,status:'held',evidence:'traced'}));
      // Every in-scope rule needs a report; one on the out-of-scope rule 3 is ignored, even a violation.
      assert.deepEqual(invariantFindings(invariants,held([1,4]),{changesDecision:[],recordChanged:false}),
        ['The independent verdict does not report architecture invariant 2 as held, violated or changed.']);
      assert.deepEqual(invariantFindings(invariants,[...held([1,2,4]),{index:3,status:'violated',evidence:'noticed'}],{changesDecision:[],recordChanged:false}),[]);
      assert.equal(invariantFindings(invariants,[...held([1,4]),{index:2,status:'violated',evidence:'updates rows'}],{changesDecision:[],recordChanged:false}).length,1);
    }
    // An already-satisfied review has no ticket diff: every rule applies.
    job=store.update(job.id,job.revision,'satisfied',{satisfaction:{commit:base} as never});
    assert.deepEqual(supplied('verifier').indexes,[1,2,3,4]);
  }finally{store.close();}
});

test('with every invariant scoped away the ticket gets none, only their count, and the Verifier needs no reports',async()=>{
  const {suppliedAssignment,suppliedInvariants,invariantFindings,invariantsReminder}=await import('../src/invariant-verdict.ts');
  const root=mkdtempSync(join(tmpdir(),'hf-architecture-none-in-scope-')),repo=join(root,'repo');mkdirSync(repo);
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=t','-c','user.email=t@t.invalid',...args],{cwd:repo,encoding:'utf8',windowsHide:true}).trim();
  git('init','-q','-b','main');
  writeFileSync(join(repo,'ARCHITECTURE.md'),'## Invariants\n\n1. **Ledger.** Append only.\n   scope: src/ledger/\n');
  git('add','.');git('commit','-q','-m','base');
  const base=git('rev-parse','HEAD');
  writeFileSync(join(repo,'README.md'),'Docs.\n');git('add','.');git('commit','-q','-m','docs');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
    const accepted=store.accept({project:'p',outcome:'Docs',acceptance:['Documented'],dependencies:[]});
    const job=store.update(accepted.id,accepted.revision,'prepared',{workspace:{path:repo,branch:'main',base},candidate:git('rev-parse','HEAD'),instructions:captureInstructions(root)});
    const input=copilotCommand('verifier',job,project).stdin!;
    const assignment=suppliedAssignment(input)!;
    assert.deepEqual(suppliedInvariants(assignment).invariants,[]);
    assert.equal((assignment.architecture as {outOfScope?:{count:number}}).outOfScope!.count,1);
    assert.deepEqual(invariantFindings([],[],{changesDecision:[],recordChanged:false}),[]);
    assert.equal(invariantsReminder({pass:true},input),undefined);
  }finally{store.close();}
});

test('the excerpt budget applies to the in-scope list: a long list stays whole when scoping leaves a few',async()=>{
  const {INVARIANT_ITEM_CAP,INVARIANT_TOTAL_CAP,documentInvariants,invariantExcerpt,recordedArchitecture}=await import('../src/architecture.ts');
  const rule=(index:number)=>`**Rule ${index}.** `+`Sentence ${index} states the constraint in full. `.repeat(10).trim();
  const text='## Invariants\n\n'+Array.from({length:30},(_,index)=>`${index+1}. ${rule(index+1)}\n   scope: src/part${index+1}/\n`).join('');
  const all=documentInvariants(text).invariants;
  assert.ok(all.every(item=>item.rule.length<INVARIANT_ITEM_CAP)&&all.reduce((sum,item)=>sum+item.rule.length,0)>INVARIANT_TOTAL_CAP);
  assert.ok(invariantExcerpt(all).every(item=>item.rule.includes('… (full text')),'unscoped, the whole list is cut tighter');
  const repo=mkdtempSync(join(tmpdir(),'hf-architecture-scoped-budget-'));
  writeFileSync(join(repo,'ARCHITECTURE.md'),text);
  const recorded=recordedArchitecture(repo,{role:'verifier',changedPaths:()=>['src/part3/a.ts','src/part7/b.ts']})!;
  assert.deepEqual(recorded.invariants,[{index:3,rule:rule(3),scope:['src/part3/']},{index:7,rule:rule(7),scope:['src/part7/']}]);
  assert.equal(recorded.outOfScope!.count,28);
  // Without changed paths (no ticket diff), every invariant is supplied as before.
  assert.equal(recordedArchitecture(repo)!.invariants!.length,30);
});

test('the architecture skill asks for as few reviewed rules as needed and documents scope lines',()=>{
  const skill=readFileSync(resolve('skills/worker/architecture/SKILL.md'),'utf8');
  assert.doesNotMatch(skill,/5 to 10/);
  for(const rule of [/keep the reviewed list as short as the project needs/,/Prefer an automated check to a review obligation/,
    /`review: none \(check-backed\)`[^\r\n]*check-backed rules don't count toward the reviewed list/,
    /`scope: <directory\/>, <file>`[^\r\n]*a rule without `scope:` applies to every ticket/,/a scope too narrow lets a ticket skip the rule/])
    assert.match(skill,rule);
  const reference=readFileSync(resolve('docs/REFERENCE.md'),'utf8');
  assert.match(reference,/### Architecture invariants[\s\S]*An invariant without `scope:` is global/);
});
