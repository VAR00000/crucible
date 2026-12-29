import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,cpSync,mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {namedInvariantIndex} from '../src/checks/architecture.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../src/checks/invariant-verdict.ts';
import {copilotCommand,copilotIntakeCommand} from '../src/agents/copilot.ts';
import {FactoryStore} from '../src/store.ts';
import {GitDelivery} from '../src/project/git.ts';
import {captureInstructions,engineeringGuidance,instructionRoot} from '../src/contracts/engineering-skills.ts';
import {measurePromptBudgets,promptBudgets} from '../src/install/prompt-budgets.ts';
import {copyBuiltWindowsJob} from './windows-job-fixture.ts';

test('the pinned Pocock bundle includes the approved skills, licences and every intake route',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-pocock-bundle-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const directory=resolve('skills/third-party/matt-pocock');
  const bundle=JSON.parse(readFileSync(join(directory,'bundle.json'),'utf8'));
  assert.equal(bundle.revision,'a4351dd7ce7ab86cc94a183efb05abaccbae2470');
  assert.deepEqual(Object.keys(bundle.skills).sort(),[
    'code-review','codebase-design','diagnosing-bugs','domain-modeling','grill-with-docs','grilling',
    'handoff','implement','improve-codebase-architecture','pr','prototype','research','retro',
    'setup-matt-pocock-skills','tdd','to-questionnaire','to-spec','to-tickets','triage','wayfinder','writing-for-agents',
  ]);
  const snapshot=captureInstructions(root);
  for(const vendor of ['matt-pocock','stop-that-shit']){
    const original=readFileSync(resolve('skills/third-party',vendor,'LICENSE'),'utf8').replaceAll('\r\n','\n');
    assert.match(original,/^MIT License/);
    assert.equal(readFileSync(join(snapshot.directory,'vendor',vendor,'LICENSE'),'utf8'),original);
  }
  for(const route of ['diagnosing-bugs','grill-with-docs','to-spec','to-tickets','prototype','codebase-design','improve-codebase-architecture','writing-for-agents','architecture','grilling','research','wayfinder']){
    if(route!=='architecture')assert.ok(bundle.skills[route]?.some((file:{path:string})=>file.path==='SKILL.md'),route);
    assert.match(readFileSync(join(snapshot.directory,'skills',route,'SKILL.md'),'utf8'),new RegExp(`^name: ${route}$`,'m'));
  }
});

test('Developer guidance repairs defect classes and reconstructs RED',()=>{
  const tdd=readFileSync(resolve('skills/worker/tdd/SKILL.md'),'utf8');
  for(const rule of [
    /Fix the class/,
    /second finding of the same kind on the same mechanism/,
    /remove the cause/,
    /generated or table-driven test over the shapes/,
    /RED evidence can be produced at any time/,
    /commit before the fix \(or with only the fix reverted\)/,
    /failing output with that commit[\s\S]*passing output on the candidate/,
    /If the test passes without its fix, fix the test/,
    // RED that cannot exist on the pre-fix commit (#767).
    /stub that has the public interface and fails on its assertion, not with a missing-module or import failure/,
    /invariant already holds before the change, show RED by deliberately breaking the finished code/,
    // Mock drift, from the upstream tdd method.
    /A mock or other stand-in may only return, raise or write what the real dependency can/,
  ])assert.match(tdd,rule);
  const implement=readFileSync(resolve('skills/worker/implement/SKILL.md'),'utf8');
  assert.match(implement,/report the defect class fixed/);
  const developer=readFileSync(resolve('prompts/roles/developer.md'),'utf8');
  assert.match(developer,/If the ticket leaves a term or format undefined, or a finding can only be met by a narrower ticket, preserve the draft and return a ruling request/);
  assert.match(developer,/You cannot narrow or amend the ticket yourself\. The Orchestrator's triage turn judges the request/);
  assert.match(developer,/Fix the class the Verifier named, not only its example/);
  assert.match(developer,/When a finding is wrong, do not comply silently: return the unchanged candidate and rebut the finding in `evidence`/);
  assert.match(developer,/compare behaviour with both parents at the affected public entry points/);
  assert.match(developer,/below its bar are notes[^\r\n]*need no action in this ticket/);
  assert.match(developer,/"rulingRequest":\{"class":"same mechanism as the finding","term":"undefined term","inputClass"/);
  assert.match(developer,/Compare every supplied prior finding[^\r\n]*identify the round compared/);
  const adaptation=readFileSync(resolve('prompts/roles/engineering-developer.md'),'utf8');
  assert.match(adaptation,/Every behaviour-changing ticket[\s\S]*reconciles `ARCHITECTURE\.md` and the affected ADR/);
  assert.match(adaptation,/implemented, a fixture assumption or future/);
});

test('Developer guidance reserves requirements Waiting for a demonstrated exact two-string contradiction',()=>{
  const developer=readFileSync(resolve('prompts/roles/developer.md'),'utf8');
  assert.match(developer,/Use requirements Waiting for a demonstrated contradiction\. In `conflicts`, quote verbatim from `outcome` or `acceptance` every passage that cannot hold together with the others, at least two different ones: name them all in the first report/);
  assert.match(developer,/For any other missing decision, deliver the candidate and name the missing decision with evidence in `summary`\./);
  assert.match(developer,/The Runner reads the next two shapes only on a repair attempt: after a Verifier rejection or a failed required check of the current brief\./);
  assert.match(developer,/The external wait further below is read on every attempt, and so is a contradiction with a recorded invariant/);
  const implement=readFileSync(resolve('skills/worker/implement/SKILL.md'),'utf8');
  assert.match(implement,/If blocked, follow the Developer's output contract\./);
});

test('Verifier guidance limits rejection to acceptance, regressions, ordinary-use defects, recorded rules and the owner\'s request',()=>{
  const verifier=readFileSync(resolve('prompts/roles/verifier.md'),'utf8');
  const bar=verifier.split(/## Rejection bar\r?\n/)[1]?.split(/\r?\n## /)[0];
  assert.ok(bar);
  // The bar is a gate a concern must clear, not a checklist to fill: the default is a pass and the grounds carry no count or number.
  assert.match(bar,/^\r?\nA candidate passes unless a finding clears this bar\. Most correct candidates have no blocking finding: there is no quota, none is expected and zero findings is a complete review\./);
  assert.match(bar,/Review the whole candidate; report every blocking finding found, one per class, holding none for a later round\. Do not seek one per ground or add one to look thorough\. A concern blocks only if it clears this bar by showing one of:\r?\n\r?\n- \*\*Acceptance\.\*\*/);
  for(const text of [verifier,readFileSync(resolve('prompts/roles/developer.md'),'utf8')])
    assert.doesNotMatch(text,/\breasons? \d|\bfour\b|^\d\. \*\*/im,'grounds are named, never counted or numbered');
  // An answer that names one test covers the others that expect the old behaviour (#1271).
  assert.match(readFileSync(resolve('prompts/roles/developer.md'),'utf8'),/takes every test that pins the old behaviour with it, even when only one is named[^\n]*Only an explicit ban makes that a contradiction\./);
  assert.match(readFileSync(resolve('prompts/roles/developer.md'),'utf8'),/The Verifier rejects only when a finding clears its rejection bar: a stated acceptance criterion is not met; behaviour that worked before is broken; the changed behaviour fails, loses data or is unsafe with ordinary input; a recorded architecture invariant or project decision is violated; or a requirement in `ownerRequest` is missed\./);
  assert.match(bar,/\*\*Acceptance\.\*\*[^\r\n]*stated acceptance criterion fails\. Quote it exactly\./);
  assert.match(bar,/\*\*Acceptance\.\*\*[^\r\n]*Quote it exactly\. A criterion that names a committed test is met only by that test in the committed candidate\./);
  assert.match(bar,/\*\*Regression\.\*\*[^\r\n]*demonstrably worked on the target or a merged parent[^\r\n]*whether documented or undocumented\. Say what worked and how it breaks\./);
  assert.match(bar,/\*\*Ordinary-use defect\.\*\*[^\r\n]*ordinary input or call and the wrong result/);
  assert.match(bar,/- \*\*Recorded invariant or decision\.\*\*[^\r\n]*supplied invariant[^\r\n]*project decision record[^\r\n]*this ticket adopts or that governs the changed behaviour[^\r\n]*exact text[^\r\n]*ordinary case/);
  assert.match(bar,/- \*\*Owner's request\.\*\*[^\r\n]*`ownerRequest`[^\r\n]*silent or looser does not settle it[^\r\n]*Quote the sentence exactly\./);
  assert.match(bar,/notes, including defects requiring constructed, adversarial or exotic inputs/);
  assert.match(bar,/List every concern you examined and judged below the bar as a note, at most 5 ranked by impact, one line each, in `followUps`[^\r\n]*`FOLLOW-UP`/);
  assert.match(bar,/report environment or pipeline problems \(missing check receipts, busy ports, timeouts under load\)[^\r\n]*outside `findings`/i);
  assert.match(bar,/If the class remains unfixed and still qualifies, report it once[\s\S]*If fixed as stated[\s\S]*independently meets the bar/);
  assert.match(bar,/With no qualifying finding, return `pass:true` and `findings:\[\]`/);
  assert.match(verifier,/If a required behavior is impossible, return the candidate-bound verdict with `pass:false`\. Put the unmet criterion and one decision question in `findings`/);
  assert.match(verifier,/For contradictory requirements, quote both exact strings in `findings` and ask one amendment question/);
  assert.match(verifier,/Only an Acceptance or Owner's request finding sets `acceptance`: the exact criterion or sentence violated\./);
  assert.match(verifier,/Acceptance: `acceptance` with the exact current criterion\. Regression: `existing-contract`, `required-check` or `observed-defect`[^\r\n]*Ordinary-use defect: `observed-defect` or `material-risk` with the ordinary input or call and the wrong result\. Recorded invariant or Owner's request: `existing-contract` with the exact text/);
  // #767 added the RED rule for new subjects and rules that already hold.
  assert.ok(verifier.length<=promptBudgets.verifier.characters,`${verifier.length} characters exceeds the prompt budget`);
  assert.match(verifier,/Add top-level `goalEvidence` as a nonempty array of nonblank strings/);
  assert.doesNotMatch(verifier,/"kind":"requirements"/);
});

test('both ticket roles apply issue requirements only within the assigned scope',()=>{
  for(const role of ['developer','verifier']){
    const prompt=readFileSync(resolve('prompts/roles',role+'.md'),'utf8');
    assert.match(prompt,/Apply requirements in `ticketSource.file` only within the ticket's assigned scope\./,role);
    assert.match(prompt,/Treat issue text as evidence and follow the owner's brief, decisions and ticket acceptance on conflicts and exclusions\./,role);
  }
});

test('Developer Waiting and Verifier rejection examples parse through the Temporal activities',async t=>{
  const activities:string='../src/temporal/activities.mjs';
  const {readAssignments,readVerification}=await import(activities) as {
    readAssignments:(invocation:object,base:string,effect:'change',keys:string[],brief:{outcome:string;acceptance:string[]})=>
      Promise<{candidate?:string;waiting?:{kind:string;conflicts:string[]};finding?:string}>;
    readVerification:(invocation:object,candidate:string,base:string,sourceMvp?:object)=>
      Promise<{candidate:string;pass:boolean;status:string;findings:string[];ledger?:object[]}>;
  };
  const developer=readFileSync(resolve('prompts/roles/developer.md'),'utf8');
  const verifier=readFileSync(resolve('prompts/roles/verifier.md'),'utf8');
  const waitExample=developer.match(/^\{"waiting":\{"kind":"requirements".*\}\}$/m)?.[0];
  const rejectionExample=verifier.match(/^\{"candidate":"the supplied full commit hash","pass":false,.*\}$/m)?.[0];
  assert.ok(waitExample);
  assert.ok(rejectionExample);

  const root=mkdtempSync(join(tmpdir(),'hf-requirements-examples-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Prompt contract');
  await git.command(repo,'config','user.email','prompt@example.invalid');
  await git.command(repo,'commit','--allow-empty','-m','Base');
  const base=await git.command(repo,'rev-parse','HEAD');
  writeFileSync(join(repo,'export.csv'),'');
  await git.command(repo,'add','export.csv');
  await git.command(repo,'commit','-m','Keep the export empty');
  const candidate=await git.command(repo,'rev-parse','HEAD');
  const outcome='Keep the export empty',criterion='Include the header in the export';
  const invocation=(id:string,content:string)=>{
    const directory=join(root,id);
    mkdirSync(directory);
    writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',data:{content}})+'\n');
    return {id,cwd:repo,directory};
  };

  const author=invocation('developer',waitExample);
  const assignment=await readAssignments(author,base,'change',[],{outcome,acceptance:[criterion]});
  assert.equal(assignment.candidate,candidate);
  assert.equal(assignment.waiting?.kind,'requirements');
  assert.deepEqual(assignment.waiting?.conflicts,[outcome,criterion]);
  const unbound=await readAssignments(author,base,'change',[],{outcome:'Create the export',acceptance:[criterion]});
  assert.match(unbound.finding??'',/two different passages in conflicts, each quoted exactly/);
  assert.match(unbound.finding??'',/The reported contradiction: A header makes the export nonempty\. It can go on when: Permit a header/);
  // Both sides can stand in one criterion (#1097); one passage said twice is not a contradiction.
  const one={outcome:'Create the export',acceptance:[`${outcome}; ${criterion}, with\n  one line per column`]};
  assert.deepEqual((await readAssignments(author,base,'change',[],one)).waiting?.conflicts,[outcome,criterion]);
  const twice=invocation('developer-twice',waitExample.replace(criterion,outcome));
  assert.match((await readAssignments(twice,base,'change',[],one)).finding??'',/two different passages/);
  // A part of the other passage, or a scrap of one, is no second side; a report without evidence still says what it found.
  const reported=(id:string,change:object)=>readAssignments(invocation(id,JSON.stringify({waiting:{...JSON.parse(waitExample).waiting,...change}})),base,'change',[],one);
  assert.match((await reported('developer-nested',{conflicts:[criterion,'the header in the export']})).finding??'',/two different passages/);
  assert.match((await reported('developer-scraps',{conflicts:[outcome,'column']})).finding??'',/two different passages/);
  const japanese={outcome:'Create the export',acceptance:['エクスポートは空でなければならないがヘッダーを含める必要がある']},sides=['エクスポートは空でなければならない','ヘッダーを含める必要がある'];
  assert.deepEqual((await readAssignments(invocation('developer-unspaced',JSON.stringify({waiting:{...JSON.parse(waitExample).waiting,conflicts:sides}})),base,'change',[],japanese)).waiting?.conflicts,sides);
  assert.match((await reported('developer-pieces',{conflicts:['p the expor','der in the exp']})).finding??'',/two different passages/);
  // Two whole requirements may contain each other, and a short passage of two words is enough.
  const pair={outcome,acceptance:['Every export has a header',`Every export has a header except on port 80 and port 443`]};
  for(const conflicts of [pair.acceptance,['port 80','port 443']]){
    const said=invocation('developer-pair-'+conflicts[0]!.length,JSON.stringify({waiting:{...JSON.parse(waitExample).waiting,conflicts}}));
    assert.deepEqual((await readAssignments(said,base,'change',[],pair)).waiting?.conflicts,conflicts);
  }
  // A recorded invariant can be the second side, quoted or by its ID, also in the first report. It is no contradiction once the ticket may change it (portal fault 409).
  mkdirSync(join(repo,'docs/invariants'),{recursive:true});
  writeFileSync(join(repo,'docs/invariants/price.md'),'# Prices\n\n## PRICE-001\nEvery price is a whole\nnumber of cents.\nscope: src/price.mjs\n');
  await git.command(repo,'add','docs');await git.command(repo,'commit','-m','Record the price rule');
  const ruled=await git.command(repo,'rev-parse','HEAD'),half={outcome:'Add exactHalf(cents)',acceptance:['exactHalf(101) returns 50.5.']};
  const broken=(id:string,conflicts:string[],brief:typeof half|undefined,task:object={})=>readAssignments({...invocation(id,JSON.stringify({waiting:{...JSON.parse(waitExample).waiting,conflicts}})),
    stdin:ROLE_ASSIGNMENT+JSON.stringify({...half,...task})+ROLE_EVIDENCE},ruled,'change',[],brief as typeof half) as Promise<{waiting?:{conflicts:string[];conflictRules?:Record<string,string>};finding?:string}>;
  for(const [at,rule] of ['Every price is a whole number of cents.','PRICE-001: Every price is a whole number of cents.','**PRICE-001** Every price is a whole number','PRICE-001',
    'PRICE-001: a whole number of cents.','Every price is a whole number of cents. (PRICE-001, docs/invariants/price.md)','"a whole number of cents" (PRICE-001)','PRICE-001 (docs/invariants/price.md:4): a whole number of cents','(PRICE-001) `a whole number of cents`.',
    'a whole number of cents (docs/invariants/price.md)','"a whole number of cents" — PRICE-001','a whole number of cents (invariant PRICE-001)','a whole number of cents (PRICE-001, line 4)',
    'a whole number of cents (PRICE-001 in docs\\invariants\\price.md)','a whole number of cents (docs/invariants/PRICE-001.md)','Invariant PRICE-001: a whole number of cents'].entries())for(const brief of [half,undefined]){
    const conflicts=[half.acceptance[0]!,rule],read=await broken(`developer-rule-${at}-${!!brief}`,conflicts,brief);
    assert.deepEqual([read.waiting?.conflicts,read.waiting?.conflictRules],[conflicts,{[rule]:'PRICE-001'}],read.finding);
  }
  for(const [at,rule] of ['PRICE-001: prices may be halved','Prices may be halved (PRICE-001)','a whole number of cents (PRICE-002)','a whole number of cents (OLD-PRICE-001)','a whole number of cents (OLD-PRICE-001, docs/invariants/price.md)','may be halved (docs/invariants/price.md)'].entries())
    assert.match((await broken(`developer-not-the-rule-${at}`,[half.acceptance[0]!,rule],half)).finding??'',/two different passages/,'words that the rule does not hold are no quotation of it');
  assert.match((await broken('developer-only-rule',['PRICE-001','Every price is a whole number'],half)).finding??'',/two different passages/);
  assert.match((await broken('developer-may-change',[half.acceptance[0]!,'PRICE-001'],half,{changesDecision:[namedInvariantIndex('PRICE-001')]})).finding??'',/two different passages/);
  assert.equal((await broken('developer-first-brief',[half.outcome,half.acceptance[0]!],undefined)).waiting,undefined,'a first attempt still reads the ticket the way that fits best');
  // With an uncommitted draft nothing can be delivered, so the contradiction is heard instead of "commit or discard" (506).
  writeFileSync(join(repo,'export.csv'),'draft\n');
  const draft=await broken('developer-first-draft',[half.outcome,half.acceptance[0]!],undefined) as {candidate?:string;waiting?:{conflicts:string[]}};
  assert.deepEqual([draft.waiting?.conflicts,draft.candidate],[[half.outcome,half.acceptance[0]],undefined]);
  assert.equal((await broken('developer-draft-unquoted',['one side','another side'],undefined)).waiting,undefined);
  await git.command(repo,'reset','--hard',candidate);
  assert.match((await reported('developer-bare',{evidence:[]})).finding??'',/observed evidence\. The report said: A header makes the export nonempty/);

  const verdict=await readVerification(invocation('verifier',rejectionExample.replace('the supplied full commit hash',candidate)),candidate,base);
  assert.equal(verdict.candidate,candidate);
  assert.equal(verdict.pass,false);
  assert.equal(verdict.status,'rejected');
  assert.deepEqual(verdict.findings,[`The criterion '${criterion}' is unmet. May the export contain a header?`]);

  const binding={candidate,base,briefRevision:1,policyHash:'policy'};
  for(const finding of [
    {basis:'observed-defect',summary:'The merge drops the trailing blank row',
      reference:'The merged parent retained the row, but the candidate drops it on export'},
    {basis:'observed-defect',summary:'Exporting a named column writes an empty file',
      reference:'Export the Name column from a one-row table and observe zero bytes'},
  ]){
    const ledger=[{finding:1,class:'boundary: CSV export',readingPoint:'writeExport'}];
    const content=JSON.stringify({candidate,pass:false,findings:[finding.reference],ledger,evidence:[finding.reference],
      mvpReview:{version:1,binding,findings:[{...finding,classification:'BLOCKER',location:'CSV export',evidence:[finding.reference]}]}});
    const rejected=await readVerification(invocation(finding.summary,content),candidate,base,{binding,acceptance:[criterion]});
    assert.equal(rejected.status,'rejected');
    assert.equal(rejected.pass,false);
    assert.deepEqual(rejected.findings,[finding.summary]);
    assert.deepEqual(rejected.ledger,ledger);
  }
});

test('Verifier guidance applies one rejection bar while reviewing recurring causes and real callers',()=>{
  const review=readFileSync(resolve('skills/worker/code-review/SKILL.md'),'utf8');
  for(const rule of [
    /RED on the pre-fix commit/,
    /stub with the public interface that fails on its assertion is valid RED/,
    /deliberate break of the finished code, shown failing and then passing, is valid RED/,
    /never reject a candidate for lacking a failing run that cannot exist/,
    /Apply the caller's rejection and output rules/,
    /compare every supplied prior finding[^\r\n]*identify the round compared/,
  ])assert.match(review,rule);
  assert.match(review,/For standalone review, read the applicable architecture document, `docs\/invariants\/\*\.md` and ADRs\./);
  assert.match(review,/A broken recorded invariant or decision or a removed, weakened or bypassed invariant check blocks the candidate in standalone review\./);
  assert.match(review,/A decision change requires explicit authorization and an updated record\./);
  const adaptation=readFileSync(resolve('prompts/roles/engineering-verifier.md'),'utf8');
  // The recorded-rule reason is stated once, in the Verifier's rejection bar; the method and the adaptation point to it.
  for(const mirror of [adaptation,review])assert.doesNotMatch(mirror,/\*\*Recorded invariant or decision\.\*\*/);
  assert.match(review,/For assigned review, apply the Verifier's rejection bar\./);
  assert.equal(readFileSync(resolve('prompts/roles/verifier.md'),'utf8').match(/\*\*Recorded invariant or decision\.\*\*[^\r\n]*supplied invariant[^\r\n]*project decision record[^\r\n]*exact text[^\r\n]*ordinary case/g)?.length,1);
  assert.doesNotMatch(adaptation,/P0|one priority/,'Nothing reads a priority or a P0 escalation from a verdict');
  // The method reads the architecture documents only for standalone review; ticket review needs them for the Recorded rule ground.
  assert.match(adaptation,/Don't read the invariants in `architecture` again in their files, unless its `warnings` name gaps or duplicates\.[^\n]* Read the ADRs that govern it\. For each supplied invariant, trace the real production caller/);
  assert.doesNotMatch(adaptation,/A candidate fails/);
  assert.match(adaptation,/real production caller[\s\S]*second path or a second operation against existing state/);
  assert.match(adaptation,/verify that `ARCHITECTURE\.md` and the affected ADR match what was built/);
  const verifier=readFileSync(resolve('prompts/roles/verifier.md'),'utf8');
  assert.match(verifier,/one-sentence outcome, then the changed evidence/);
  assert.match(verifier,/Cite observed evidence and the affected behavior or location/);
  assert.match(verifier,/On re-review, compare the ledger and retained `repairReview` verdict/);
  assert.match(verifier,/Inspect changed boundaries/);
  // The settled-point rule arrives with the ledger on re-review; the contract keeps the note's shape.
  assert.match(verifier,/Settled points follow the ledger rules supplied with the re-review; a contradiction note names the settled class and adds `"contradicts":\{"decision":"D-…","cites":"the verbatim line"\}`/);
  assert.match(verifier,/Judge inputs by the applied rule and honor its out-of-scope line/);
  assert.match(verifier,/For a finding on unchanged code, say why it was missed earlier/);
  assert.match(verifier,/"kind":"undefined-term","term":[^\r\n]+"inputClass"/);
  // Findings are sentences; an undefined term is an acceptance finding, and the class is never called a kind.
  assert.match(verifier,/put each qualifying finding in `findings` as one plain string/);
  assert.match(verifier,/undefined, report it under Acceptance with that criterion as `acceptance` and add `"kind":"undefined-term"/);
  assert.doesNotMatch(verifier,/Give the kind/);
  assert.match(verifier,/one `ledger` note per finding[^\r\n]*`class` gives the category \(criterion, boundary or consequence\) and the mechanism[^\r\n]*"class":"boundary: Feed pubDate parsing"[^\r\n]*"readingPoint":"publication_instant"[^\r\n]*`repeatOf` for an earlier finding with the same class and reading point or term[^\r\n]*`historicalUnavailable:true`/);
  assert.match(verifier,/Runner owns command execution for required checks[^\r\n]*separately authorized focused probes through the supplied `checkScheduler`[^\r\n]*wait and retry/);
  assert.match(readFileSync(resolve('src/temporal/ticket-decisions.ts'),'utf8'),/Do not re-raise a settled point \(settled-by-owner or settled-by-orchestrator\) unless it contradicts a cited acceptance line or invariant/);
  assert.match(verifier,/historicalUnavailable:true[^\r\n]*only blocker[^\r\n]*owner/);
  assert.match(verifier,/Accept reconstructed behavioral RED only on the pre-fix revision or with only the fix reverted\./);
  assert.match(verifier,/Where no pre-fix RED can exist \(a new subject, or an invariant that already held\), accept a stub failing on its assertion or a labelled break of the finished code; never demand impossible RED\./);
  assert.match(verifier,/Any other deliberate fault establishes check sensitivity only\. Confirm the fault was reverted\./);
});

for(const [path,budget] of Object.entries({
  'skills/architecture/SKILL.md':75,
  'skills/tdd/SKILL.md':42,
  'skills/code-review/SKILL.md':42,
  'engineering-verifier.md':13,
  'verifier.md':78,
  'engineering-developer.md':23,
  'developer.md':58,
  'engineering-intake.md':48,
  'orchestrator.md':35,
  'planning-scope.md':21,
}))test(`roles/${path} stays within its ${budget}-line budget`,()=>{
  const file=path.startsWith('skills/')?resolve('skills/worker',path.slice('skills/'.length)):resolve('prompts/roles',path);
  const lines=readFileSync(file,'utf8').replace(/\r?\n$/,'').split(/\r?\n/).length;
  assert.ok(lines<=budget,`${lines} lines exceeds the ${budget}-line budget`);
});

test('a collecting owner receives contribution identities, committed evidence and the durable delegation contract',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-contribution-handoff-')),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    execFileSync('git',['init','-b','main'],{cwd:root,stdio:'ignore',windowsHide:true});
    const project={id:'p',repo:root,target:'main',checks:[]};store.registerProject(project);
    let parent=store.accept({project:'p',outcome:'Assemble export',acceptance:['Both contributions work together'],dependencies:[]});
    parent=store.update(parent.id,parent.revision,'fixture-owner',{phase:'Working',workspace:{path:root,branch:'owner',base:'base'},
      invocation:{kind:'developer',spec:{id:'owner-invocation',cwd:root,directory:root,executable:'unused',args:[]}}});
    parent=store.assignContributions(parent.id,parent.revision,'draft',[{key:'backend',outcome:'Export API',acceptance:['Export matching orders']}]);
    let child=store.get(parent.contributions![0]!);child=store.update(child.id,child.revision,'fixture-return',{
      phase:'Contributed',candidate:'backend-commit',workspace:{path:join(root,'backend'),branch:'backend',base:'draft'},
      verification:{candidate:'backend-commit',base:'draft',invocation:'independent',directory:join(root,'verification'),evidence:['Checked filtering']}});
    const command=copilotCommand('developer',parent,project,[child]),prompt=command.stdin!;
    assert.match(prompt,/"contributions":/);assert.match(prompt,/backend-commit/);assert.match(prompt,/Checked filtering/);
    assert.match(prompt,/"assignments"/,'The worker needs a usable durable contribution request contract');
    assert.match(prompt,/Contributed/);assert.match(prompt,/assembled candidate/i);
    assert.doesNotMatch(prompt,/Run affected tests and required quality checks/,'A collecting Developer must hand delivery checks to the Runner');
    assert.match(prompt,/Write only in your own worktree/,'A collecting owner never writes into a contributor worktree');
    assert.doesNotMatch(prompt,/"collect":true|waitExample/,'No reader exists for a collect wait; the Runner resumes the owner');
    const allowed=command.args.flatMap((arg,index)=>arg==='--add-dir'?[command.args[index+1]!]:[]);
    assert.ok(allowed.includes(child.verification!.directory),'The owner can inspect the actual contribution verdict');
  }finally{store.close();}
});

test('intake can read pinned planning skills and their supporting files from a different project',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-skill-intake-')),repo=join(root,'project');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
    const intake=store.createIntake('p','Plan the export; keep this discussion-only');
    const command=copilotIntakeCommand(intake,project),prompt=command.stdin!;
    const path=/\[to-spec\]\(([^\n]+\/SKILL\.md)\)/.exec(prompt)?.[1];
    assert.ok(path,'A settled goal must have an explicit pinned specification skill, independent of personal skill discovery');
    const output=execFileSync(process.execPath,['-e',"process.stdout.write(require('node:fs').readFileSync(process.argv[1],'utf8'))",path],{cwd:repo,encoding:'utf8',windowsHide:true});
    assert.match(output,/Problem Statement/);
    const glossary=/\[domain-modeling\]\(([^\n]+)\/SKILL\.md\)/.exec(prompt)?.[1];assert.ok(glossary);
    assert.match(readFileSync(join(glossary,'GLOSSARY-FORMAT.md'),'utf8'),/Language/);
    const allowed=command.args.flatMap((arg,index)=>arg==='--add-dir'?[command.args[index+1]!]:[]);
    assert.ok(allowed.some(directory=>path.startsWith(directory.replaceAll('\\','/')+'/')),'The referenced bundle must be within a permitted directory');
    assert.deepEqual(store.intake(intake.id),intake);assert.deepEqual(store.list(),[]);
    assert.equal(await git.command(repo,'status','--porcelain'),'');
  }finally{store.close();}
});

test('developer handoffs provide adapted TDD guidance and verifier handoffs provide one code review',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-skill-worker-')),repo=join(root,'project');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
    const initial=store.accept({project:'p',outcome:'Fix fractional division',acceptance:['5 / 2 gives 2.5'],dependencies:[]});
    const job=store.update(initial.id,initial.revision,'prepared',{workspace:{path:repo,branch:'main',base:'base'}});
    const captured=captureInstructions(root);
    for(const assigned of [job,{...job,instructions:captured},{...job,instructions:captured,reviewFailures:1}]){
      const command=copilotCommand('developer',assigned,project),prompt=command.stdin!;
      const path=/\[tdd\]\(([^\n]+\/SKILL\.md)\)/.exec(prompt)?.[1];
      assert.ok(path,'the Developer receives adapted TDD guidance');
      const contents=execFileSync(process.execPath,['-e',"process.stdout.write(require('node:fs').readFileSync(process.argv[1],'utf8'))",path],{cwd:repo,encoding:'utf8',windowsHide:true});
      assert.match(contents,/Red before green/);
      assert.notEqual(contents,readFileSync(resolve('skills/third-party/matt-pocock/tdd/SKILL.md'),'utf8'));
      assert.doesNotMatch(contents,/confirm them with the user|No test is written at an unconfirmed seam|Refactoring is not part of the loop/);
      assert.doesNotMatch(prompt,/Pinned ub-mode|Required complete ub-mode/);
      const dirs=command.args.flatMap((arg,i)=>arg==='--add-dir'?[command.args[i+1]!]:[]);
      assert.ok(dirs.some(dir=>path.startsWith(dir.replaceAll('\\','/')+'/')));
      const implementation=/\[implement\]\(([^\n]+\/SKILL\.md)\)/.exec(prompt)?.[1];assert.ok(implementation);
      const method=readFileSync(implementation,'utf8');
      assert.doesNotMatch(method,/full test suite once at the end|call the Skill tool with "code-review"/i);
      assert.match(method,/focused evidence/i);
      assert.ok(dirs.some(dir=>implementation.startsWith(dir.replaceAll('\\','/')+'/')));
      if(assigned.instructions)assert.equal(implementation,join(captured.directory,'skills/implement/SKILL.md').replaceAll('\\','/'));
      if(assigned.reviewFailures)assert.match(prompt,/Required complete method: implement/);
      assert.ok(!command.args.includes('--available-tools'),'Role scope does not remove native delegation or command tools');
      assert.ok(command.args.includes('--yolo'),'Authorized workers inherit tool and path permissions without an unavailable interactive approval prompt');
      const reviewCommand=copilotCommand('verifier',assigned,project),review=reviewCommand.stdin!;
      const reviewPath=/\[code-review\]\(([^\n]+\/SKILL\.md)\)/.exec(review)?.[1];
      assert.ok(reviewPath,'The actual Verifier handoff must supply the adapted Pocock method');
      const reviewMethod=readFileSync(reviewPath,'utf8');
      assert.ok(review.includes(reviewMethod),'The Verifier receives the complete method, including on repair');
      assert.doesNotMatch(reviewMethod,/parallel sub-agents|Spawn both sub-agents|setup-matt-pocock-skills/);
      assert.match(reviewMethod,/Standards/);assert.match(reviewMethod,/Spec/);
      assert.match(reviewMethod,/one context/);
      assert.match(review,/The Runner owns (?:project commands|command execution)/);
      const reviewDirs=reviewCommand.args.flatMap((arg,i)=>arg==='--add-dir'?[reviewCommand.args[i+1]!]:[]);
      assert.ok(reviewDirs.some(dir=>reviewPath.startsWith(dir.replaceAll('\\','/')+'/')));
    }
    // An older valid capture can still select upstream review. The actual Verifier previously bypassed it.
    const file=join(captured.directory,'instructions.json'),manifest=JSON.parse(readFileSync(file,'utf8'));
    manifest.files=manifest.files.filter((entry:{path:string})=>!entry.path.startsWith('skills/')&&!entry.path.startsWith('roles/skills/'));
    writeFileSync(file,JSON.stringify(manifest));
    const legacy={...captured,revision:createHash('sha256').update(JSON.stringify(manifest.files)).digest('hex')};
    const legacyReview=copilotCommand('verifier',{...job,instructions:legacy},project).stdin!;
    assert.doesNotMatch(legacyReview,/parallel sub-agents|### code-review/);
    assert.match(legacyReview,/Review standards and requirements in one context/);
    assert.deepEqual(store.list(),[job]);assert.equal(await git.command(repo,'status','--porcelain'),'');
  }finally{store.close();}
});

test('missing or changed skill support is refused before any instructions are captured',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-skill-install-')),install=join(root,'factory');mkdirSync(install);
  try{
    for(const folder of ['src','scripts','prompts','skills'])cpSync(resolve(folder),join(install,folder),{recursive:true});
    symlinkSync(realpathSync(resolve('node_modules')),join(install,'node_modules'),'junction');
    const {captureInstructions:capture}=await import(pathToFileURL(join(install,'src/contracts/engineering-skills.ts')).href) as {captureInstructions:typeof captureInstructions};
    const state=join(root,'state'),refused=(pattern:RegExp)=>{assert.throws(()=>capture(state),pattern);assert.equal(existsSync(join(state,'instructions')),false);};
    for(const [path,name] of [['prototype/LOGIC.md',/LOGIC\.md/],['LICENSE',/LICENSE/]] as const){
      const file=join(install,'skills/third-party/matt-pocock',path),original=readFileSync(file);
      unlinkSync(file);refused(new RegExp('Required engineering skill file unavailable: .*'+name.source));
      writeFileSync(file,'Substituted personal skill');refused(new RegExp('differs from pinned revision .*'+name.source));
      writeFileSync(file,original);
    }
    capture(state);
    assert.equal(existsSync(join(state,'instructions')),true);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('fresh orchestration and worker handoffs use project quality policy without the retired UB bundle',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-pocock-handoff-')),repo=join(root,'project');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
    const intake=store.createIntake('p','Implement filtered export');
    const accepted=store.accept({project:'p',outcome:'Export matching orders',acceptance:['Preserve permissions'],dependencies:[]});
    const job=store.update(accepted.id,accepted.revision,'prepared',{workspace:{path:repo,branch:'main',base:'base'}});
    const commands=[copilotIntakeCommand(intake,project),copilotIntakeCommand(intake,project,job),copilotCommand('developer',job,project)];
    for(const [index,command] of commands.entries()){
      const prompt=command.stdin!;
      assert.doesNotMatch(prompt,/ub-mode|unclebob|Crapper|Dryer|Mutator/);
      // The planning turn, the follow-up on a running goal and the Developer each get their own contract; none embeds the shared quality file.
      assert.ok(prompt.includes(readFileSync(resolve('prompts/roles',['planning.md','orchestrator.md','developer.md'][index]!),'utf8').trim()));
      assert.ok(!prompt.includes(readFileSync(resolve('prompts/roles/engineering-quality.md'),'utf8').trim()));
    }
    const snapshot=captureInstructions(root),manifest=JSON.parse(readFileSync(join(snapshot.directory,'instructions.json'),'utf8'));
    assert.ok(manifest.files.some((file:{path:string})=>file.path==='roles/engineering-quality.md'));
    assert.ok(!manifest.files.some((file:{path:string})=>/ub-mode|unclebob/.test(file.path)));
    assert.equal(await git.command(repo,'status','--porcelain'),'');assert.deepEqual(store.get(job.id),job);
  }finally{store.close();}
});

test('fresh captures do not depend on retired UB files and require the shared project quality contract',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-pocock-install-')),install=join(root,'install');
  try{
    mkdirSync(join(install,'src'),{recursive:true});
    for(const module of ['contracts/engineering-skills.ts','platform/remove-owned-directory.ts','platform/path-identity.ts','platform/windows-job.ts','platform/project-git-environment.ts','platform/windows-long-paths.ts','platform/helper-executable.ts'])
      cpSync(resolve('src',module),join(install,'src',module),{recursive:true});
    copyBuiltWindowsJob(install);
    for(const folder of ['prompts','skills'])cpSync(resolve(folder),join(install,folder),{recursive:true});
    rmSync(join(install,'skills/third-party/unclebob'),{recursive:true,force:true});
    rmSync(join(install,'prompts/roles/ub-mode.md'),{force:true});
    const methods=await import(pathToFileURL(join(install,'src/contracts/engineering-skills.ts')).href);
    const snapshot=methods.captureInstructions(root);
    for(const profile of ['intake','developer','verifier'])
      assert.doesNotMatch(methods.engineeringGuidance(profile,snapshot).prompt,/ub-mode|unclebob/);
    unlinkSync(join(install,'prompts/roles/engineering-quality.md'));
    assert.throws(()=>methods.captureInstructions(root),/shared quality guidance|engineering-quality/);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('retained legacy guidance remains recoverable and an unmanifested quality file cannot replace it',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-legacy-guidance-'));
  try{
    const current=captureInstructions(root),directory=join(root,'legacy');cpSync(current.directory,directory,{recursive:true});
    const manifest=JSON.parse(readFileSync(join(directory,'instructions.json'),'utf8')) as {files:{path:string;sha256:string}[]};
    manifest.files=manifest.files.filter(file=>file.path!=='roles/engineering-quality.md'&&file.path!=='profiles.json');
    // A capture of that time has no ownRules key: its Developer keeps every shared file of its retained contract.
    const profiles=JSON.parse(readFileSync(join(directory,'profiles.json'),'utf8'));delete profiles.developer.ownRules;
    const retained=new Map<string,string>([['roles/ub-mode.md','Historical Factory quality contract.\n'],['profiles.json',JSON.stringify(profiles)]]);
    const upstream=[{path:'SKILL.md',content:'Historical UB engineering method.\n'},
      {path:'README.md',content:'Historical fixture source.\n'},{path:'LICENSE',content:'Historical fixture license.\n'}];
    for(const file of upstream)retained.set(`vendor/unclebob/ub-mode/${file.path}`,file.content);
    retained.set('vendor/unclebob/ub-mode/bundle.json',JSON.stringify({revision:'legacy-fixture',files:upstream.map(file=>{
      const bytes=Buffer.from(file.content);return {path:file.path,blob:createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')};
    })}));
    for(const [path,content] of retained){
      mkdirSync(join(directory,path,'..'),{recursive:true});writeFileSync(join(directory,path),content);
      manifest.files.push({path,sha256:createHash('sha256').update(content).digest('hex')});
    }
    writeFileSync(join(directory,'instructions.json'),JSON.stringify(manifest));
    const legacy={directory,revision:createHash('sha256').update(JSON.stringify(manifest.files)).digest('hex')};
    writeFileSync(join(directory,'roles/engineering-quality.md'),'Unmanifested replacement contract.\n');
    assert.equal(instructionRoot(legacy),directory);
    const prompt=engineeringGuidance('developer',legacy).prompt;
    assert.match(prompt,/Historical UB engineering method/);assert.match(prompt,/Historical Factory quality contract/);
    assert.doesNotMatch(prompt,/Unmanifested replacement contract/);
    assert.match(engineeringGuidance('developer',legacy,{referencesOnly:true}).prompt,/Required complete ub-mode: legacy-fixture/);
    assert.doesNotMatch(engineeringGuidance('developer',current).prompt,/ub-mode|unclebob/);
    writeFileSync(join(directory,'vendor/unclebob/ub-mode/SKILL.md'),'Changed historical contract');
    assert.throws(()=>engineeringGuidance('developer',legacy),/differs from its assigned revision/);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('the prompt budget report measures every capped prompt from the working tree (#940)',()=>{
  const rows=measurePromptBudgets();
  assert.deepEqual(rows.map(row=>row.name),Object.keys(promptBudgets));
  for(const row of rows){
    assert.equal(row.cap,promptBudgets[row.name].characters,row.name);
    assert.equal(row.room,row.cap-row.characters,row.name);
    assert.ok(row.characters>0&&row.room>=0,`${row.label}: ${row.characters} of ${row.cap} characters`);
  }
  assert.equal(rows.find(row=>row.name==='verifier')!.characters,readFileSync(resolve('prompts/roles/verifier.md'),'utf8').length);
});
