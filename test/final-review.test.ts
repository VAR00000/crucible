import './require-harness.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {asyncLocalStorage,type Context} from '@temporalio/activity';
import {defaultPayloadConverter} from '@temporalio/client';
import {captureGoalManifest,fileStageConformance,prepareAggregateGoalReview,prepareGoalOutcome,readAggregateGoalReview,type AggregateOutcomeEvidence} from '../src/temporal/goal-preparation.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {finalReviewReport,finalReviewTimeout} from '../src/work/final-review.ts';
import type {ConformanceFinding} from '../src/checks/review-obligations.ts';
import {GitDelivery} from '../src/project/git.ts';
import {assertTemporalIssueSources,captureIssue,issueArgs,issueBudget} from '../src/project/issues.ts';
import {amendedValueRule} from '../src/checks/closed-cases.ts';
import {suppliedAssignment,suppliedInvariants} from '../src/checks/invariant-verdict.ts';
import {readInvocationInput} from '../src/contracts/invocation-input.ts';
import {FactoryStore} from '../src/store.ts';
import type {GoalReview} from '../src/work/goal-review.ts';
import {ownerRequest} from '../src/work/owner-request.ts';

test('aggregate preparation reviews the retained scope after pending cancellation',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-reduced-final-review-'));
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const repo=join(root,'repo');
  mkdirSync(repo);
  const git=new GitDelivery();
  await git.command(repo,'init','-b','main');
  mkdirSync(join(repo,'.factory'));
  const file=join(repo,'.factory','contract.yaml');
  const contract=`api: []
invariants:
  - {id: INV-1, text: Keep the first result, kind: testable, test_tag: first, stage: build, ticket: T-1}
  - {id: INV-2, text: Keep the last result, kind: testable, test_tag: last, stage: build, ticket: T-2}
  - {id: INV-3, text: Omit the cancelled result, kind: testable, test_tag: cancelled, stage: build, ticket: T-3}
ambiguities: []
`;
  writeFileSync(file,contract);
  writeFileSync(join(repo,'ARCHITECTURE.md'),'## Invariants\n\n1. Contracts keep their order.\n   scope: .factory/\n2. Reports read one snapshot.\n   scope: ARCHITECTURE.md\n');
  await git.command(repo,'add','ARCHITECTURE.md');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Record the invariants');
  await git.command(repo,'add','.factory/contract.yaml');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','Initial delivery');
  const project={id:'fixture',repo,target:'main',checks:[]};
  const base=await git.target(project);
  const acceptance=['Keep the first result (INV-1)','Omit the cancelled result (INV-3)','Keep the last result (INV-2)'];
  const brief={outcome:'Deliver the selected results',acceptance,dependencies:[]};
  const intake=store.createIntake(project.id,brief.outcome,{project,brief});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const keys=['first','removed','last'];
  const ready=store.updateIntake(intake.id,intake.revision,{instructions:captureInstructions(root),plan:keys.map((key,index)=>({
    key,outcome:caseOutcome(key,acceptance[index]!),acceptance:[acceptance[index]!],covers:[index],dependencies:[],
  }))});
  const artifacts=join(root,'native',intake.id,'artifacts','temporal-'+ready.revision);
  const manifest=await captureGoalManifest(store,ready.id,ready.revision,artifacts);
  const results=join(artifacts,'test-results.json');
  writeFileSync(results, JSON.stringify([{tags:['first'],status:'passed'},{tags:['last'],status:'not-run'}]));
  writeFileSync(file,contract.replace('ambiguities:',`  - {id: INV-4, text: Preserve result order, kind: testable, test_tag: ordered, stage: build, ticket: T-4}\nambiguities:`));
  await git.command(repo,'add','.factory/contract.yaml');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Record result ordering');
  const candidate=await git.target(project);
  const delivered=(key:string):AggregateOutcomeEvidence=>({
    key,status:'Delivered',workflowId:key,evidenceDirectory:join(root,key),candidate:key==='last'?candidate:base,briefRevision:1,
    ...(key==='last'?{deliveredCommits:[candidate],amendments:['Round to 2 decimals instead of 1.']}:{}),
  });
  const cancelled={key:'removed',status:'Cancelled' as const,reason:'the human cancelled it'};
  const prep=(receipts:Parameters<typeof prepareAggregateGoalReview>[1])=>
    prepareAggregateGoalReview(manifest,receipts,'reduced-review');
  const retained=[delivered('first'),delivered('last')];
  await assert.rejects(prep(retained),/every planned outcome/);
  const review=await prep([...retained,cancelled]);
  const scope=suppliedAssignment(review.invocation.stdin)?.goalReview as GoalReview|undefined;
  assert.deepEqual(scope?.original.acceptance,[acceptance[0],acceptance[2]]);
  assert.deepEqual(scope?.outcomes.map(({id,covers})=>({id,covers})),[
    {id:'first',covers:[0]},{id:'last',covers:[1]},
  ]);
  assert.deepEqual(scope?.cancelled,[{outcome:'removed',reason:cancelled.reason}]);
  assert.deepEqual(scope?.contractCoverage?.invariants?.map(({id,status})=>[id,status]),[
    ['INV-1','proven'],['INV-2','pending'],['INV-4','missing'],
  ]);
  assert.match(review.invocation.stdin!,/pending coverage as informational goalEvidence/);
  assert.ok(review.invocation.stdin!.includes(amendedValueRule),'an amended outcome is judged with its new value (#1127)');
  // The recorded invariants follow the delivered changes, and all stay while one outcome has no recorded change.
  const invariants=(prepared:typeof review)=>suppliedInvariants(suppliedAssignment(prepared.invocation.stdin)).invariants.map(({index,files})=>[index,files]);
  assert.deepEqual(invariants(review),[[1,undefined],[2,undefined]]);
  assert.deepEqual(invariants(await prepareAggregateGoalReview(manifest,[{...retained[0]!,deliveredCommits:[base]},retained[1]!,cancelled],'known-changes')),
    [[1,['.factory/contract.yaml']]]);
  const verdict=async (prepared:typeof review)=>{
    const directory=prepared.invocation.directory;
    mkdirSync(directory);
    writeFileSync(join(directory,'stdout.log'),JSON.stringify({
      candidate,pass:true,findings:[],evidence:['Observed the selected outcomes'],goalEvidence:['The selected outcomes work together'],conformance:[],
    }));
    const result=await readAggregateGoalReview(manifest,prepared,directory);
    assert.ok('pass' in result);
    return finalReviewReport(result);
  };
  assert.deepEqual(await verdict(review),{
    aggregate:false,aggregateFindings:['INV-4: No recorded test tagged ordered.'],
    aggregateContractCoverage:'1 of 3 invariants proven; pending: INV-2; missing: INV-4',
  });
  writeFileSync(results,JSON.stringify([{tags:['first'],status:'passed'},{tags:['last','ordered'],status:'not-run'}]));
  assert.deepEqual(await prep([...retained,cancelled]),review);
  const retry=await prepareAggregateGoalReview(manifest,[...retained,cancelled],'review-with-pending');
  assert.deepEqual(await verdict(retry),{aggregate:true,aggregateFindings:[],
    aggregateContractCoverage:'1 of 3 invariants proven; pending: INV-2, INV-4; missing: none'});
});

test('final review finds removed checks and selects renamed or removed tagged tests without brief references',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-final-review-coverage-')),repo=join(root,'repo');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  mkdirSync(join(repo,'.factory'),{recursive:true});
  const git=new GitDelivery();
  await git.command(repo,'init','-b','main');
  const commit=async (message:string)=>{
    await git.command(repo,'add','-A');
    await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m',message);
  };
  const config=join(repo,'crucible.json');
  const checks=[
    {name:'INV-1',kind:'test' as const,executable:'fixture-check',args:['order']},
    {name:'INV-2',kind:'test' as const,executable:'fixture-check',args:['header']},
  ];
  const configure=(current:typeof checks)=>writeFileSync(config,JSON.stringify({id:'fixture',repo:'.',target:'main',checks:current}));
  configure(checks);
  writeFileSync(join(repo,'.factory','contract.yaml'),`api: []
invariants:
  - {id: INV-1, text: Preserve order, kind: checkable, method: grep, stage: build, ticket: T-1}
  - {id: INV-2, text: Preserve the header, kind: checkable, method: grep, stage: build, ticket: T-1}
  - {id: INV-3, text: Test reading, kind: testable, test_tag: reads-ordered, stage: build, ticket: T-1}
  - {id: INV-4, text: Test writing, kind: testable, test_tag: writes-ordered, stage: build, ticket: T-1}
  - {id: INV-5, text: Test opening, kind: testable, test_tag: opens-ordered, stage: build, ticket: T-1}
ambiguities: []
`);
  const tests=join(repo,'records.test.js');
  const reading=(name:string)=>`test(
  '${name}',
  {tags: ['reads-ordered']},
  readRecords,
);
`;
  const fallback=reading('reads fallback records');
  const writingTag='// writes-ordered\n';
  writeFileSync(tests,reading('reads records')+fallback+writingTag+
    "test('writes records', writeRecords);\n\ntest('opens-ordered', openRecords);\n");
  await commit('Record delivery policy and tests');
  const project={id:'fixture',repo,target:'main',configFile:config,checks};
  const acceptance=['Establish the records baseline','Refresh the records'];
  const brief={outcome:'Refresh records',acceptance,dependencies:[]};
  const intake=store.createIntake(project.id,brief.outcome,{project,brief});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const ready=store.updateIntake(intake.id,intake.revision,{instructions:captureInstructions(root),plan:[{
    key:'baseline',outcome:caseOutcome('Establish the baseline',acceptance[0]!),
    acceptance:[acceptance[0]!],covers:[0],dependencies:[],
  },{
    key:'records',outcome:caseOutcome(brief.outcome,acceptance[1]!),acceptance:[acceptance[1]!],covers:[1],dependencies:['baseline'],
  }]});
  const artifacts=join(root,'native',intake.id,'artifacts','temporal-'+ready.revision);
  const manifest=await captureGoalManifest(store,ready.id,ready.revision,artifacts);
  const run=join(artifacts,'old-check');
  mkdirSync(run,{recursive:true});
  writeFileSync(join(run,'invocation.json'),JSON.stringify({id:'old-check',checkName:'INV-1'}));
  writeFileSync(join(run,'result.json'),JSON.stringify({id:'old-check',exitCode:0}));
  writeFileSync(join(artifacts,'test-results.json'),JSON.stringify([{tags:['reads-ordered'],status:'not-run'}]));
  configure([{...checks[1]!,args:['new-header']}]);
  const base=await git.target(project);
  writeFileSync(tests,reading('reads refreshed records')+fallback+writingTag+
    "\ntest('opens-ordered', openRefreshedRecords);\n");
  await commit('Update the check policy and records tests');
  const candidate=await git.target(project);
  const review=await prepareAggregateGoalReview(manifest,[
    {key:'baseline',status:'Delivered',workflowId:'baseline',evidenceDirectory:artifacts,candidate:base,briefRevision:1},
    {key:'records',status:'Delivered',workflowId:'records',evidenceDirectory:artifacts,candidate,briefRevision:1,
      deliveredCommits:[candidate]},
  ],'coverage-review');
  const scope=suppliedAssignment(review.invocation.stdin)?.goalReview as GoalReview|undefined;
  assert.deepEqual(scope?.contractCoverage?.invariants?.map(({id,status})=>[id,status]),[
    ['INV-1','missing'],['INV-2','pending'],['INV-3','pending'],['INV-4','missing'],
  ]);
  mkdirSync(review.invocation.directory,{recursive:true});
  writeFileSync(join(review.invocation.directory,'stdout.log'),JSON.stringify({
    candidate,pass:true,findings:[],evidence:['Observed the outcome'],goalEvidence:['Observed the goal'],conformance:[],
  }));
  const result=await readAggregateGoalReview(manifest,review,review.invocation.directory);
  assert.ok('pass' in result);
  assert.deepEqual(finalReviewReport(result).aggregateFindings,[
    'INV-1: No configured check named INV-1.','INV-4: No recorded test tagged writes-ordered.',
  ]);
});

test('final review selects pytest tests whose invariant marker stays when they are renamed or removed',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-final-review-pytest-')),repo=join(root,'repo');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  mkdirSync(join(repo,'.factory'),{recursive:true});
  mkdirSync(join(repo,'tests'));
  const git=new GitDelivery();
  await git.command(repo,'init','-b','main');
  const commit=async (message:string)=>{
    await git.command(repo,'add','-A');
    await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m',message);
  };
  const config=join(repo,'crucible.json');
  const checks=[{name:'pytest',kind:'test' as const,executable:'python',args:['-m','pytest']}];
  writeFileSync(config,JSON.stringify({id:'fixture',repo:'.',target:'main',checks}));
  const invariants=['reads_ordered','writes_ordered','opens_ordered','closes_ordered','skips_ordered','seeks_ordered'];
  writeFileSync(join(repo,'.factory','contract.yaml'),`api: []
invariants:
${invariants.map((tag,index)=>`  - {id: INV-${index+1}, text: Test ${tag}, kind: testable, test_tag: ${tag}, stage: build, ticket: T-1}`).join('\n')}
ambiguities: []
`);
  const tests=join(repo,'tests','test_records.py');
  const source=(reads:string,writes:string,opens:string)=>`import pytest


@pytest.mark.reads_ordered
def ${reads}():
    assert read_records() == "(not a decorator)"
${writes}
class TestRecords:
    @pytest.mark.opens_ordered
    # The parametrized cases share the marker.
    @pytest.mark.parametrize(
        "mode", ["r)", "rb"],
    )
    @pytest.mark.timeout(5)
    async def ${opens}(self, mode):
        assert open_records(mode)

    @pytest.mark.closes_ordered
    def test_closes(self):
        assert close_records()


# skips_ordered is mentioned only in a comment.
def test_skips():
    @pytest.mark.seeks_ordered
    def helper():
        pass
    assert skip_records()
`;
  const writing=`

@pytest.mark.writes_ordered(reason="the writer keeps order")
def test_writes():
    assert write_records()

`;
  writeFileSync(tests,source('test_reads',writing,'test_opens'));
  await commit('Record pytest invariants');
  const project={id:'fixture',repo,target:'main',configFile:config,checks};
  const acceptance=['Establish the records baseline','Refresh the records'];
  const brief={outcome:'Refresh records',acceptance,dependencies:[]};
  const intake=store.createIntake(project.id,brief.outcome,{project,brief});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const ready=store.updateIntake(intake.id,intake.revision,{instructions:captureInstructions(root),plan:[{
    key:'baseline',outcome:caseOutcome('Establish the baseline',acceptance[0]!),
    acceptance:[acceptance[0]!],covers:[0],dependencies:[],
  },{
    key:'records',outcome:caseOutcome(brief.outcome,acceptance[1]!),acceptance:[acceptance[1]!],covers:[1],dependencies:['baseline'],
  }]});
  const artifacts=join(root,'native',intake.id,'artifacts','temporal-'+ready.revision);
  const manifest=await captureGoalManifest(store,ready.id,ready.revision,artifacts);
  mkdirSync(artifacts,{recursive:true});
  writeFileSync(join(artifacts,'test-results.json'),JSON.stringify([]));
  const base=await git.target(project);
  // Rename the plain test and the stacked-decorator method, remove the parametrized-marker test,
  // and remove a marked helper pytest does not collect and a test tagged only in a comment.
  writeFileSync(tests,source('test_reads_new','\n','test_opens_new')
    .replace(/# skips_ordered[\s\S]*$/,'def test_skips():\n    assert skip_records()\n'));
  await commit('Rename and remove pytest tests');
  const candidate=await git.target(project);
  const review=await prepareAggregateGoalReview(manifest,[
    {key:'baseline',status:'Delivered',workflowId:'baseline',evidenceDirectory:artifacts,candidate:base,briefRevision:1},
    {key:'records',status:'Delivered',workflowId:'records',evidenceDirectory:artifacts,candidate,briefRevision:1,
      deliveredCommits:[candidate]},
  ],'pytest-coverage-review');
  const scope=suppliedAssignment(review.invocation.stdin)?.goalReview as GoalReview|undefined;
  assert.deepEqual(scope?.contractCoverage?.invariants?.map(({id})=>id),['INV-1','INV-2','INV-3']);
});

test('final review uses retained issue bodies and comments and distinguishes waits, missing verdicts and findings',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-final-review-')),repo=join(root,'repo');
  mkdirSync(repo);
  const store=new FactoryStore(join(root,'factory.sqlite'));
  const savedEnv={GH_EXECUTABLE:process.env.GH_EXECUTABLE,CRUCIBLE_ISSUE_TEST_SECRET:process.env.CRUCIBLE_ISSUE_TEST_SECRET,
    HERDR_TEMPORAL_FACTORY_STATE:process.env.HERDR_TEMPORAL_FACTORY_STATE,HERDR_CORE_PATH:process.env.HERDR_CORE_PATH};
  t.after(()=>{
    for(const [key,value] of Object.entries(savedEnv)){
      if(value===undefined)delete process.env[key];
      else process.env[key]=value;
    }
    store.close();
    rmSync(root,{recursive:true,force:true});
  });
  const git=new GitDelivery();
  await git.command(repo,'init','-b','main');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','Initial delivery');
  const project={id:'fixture',repo,target:'main',checks:[{name:'fixture check',kind:'test' as const,executable:process.execPath,args:['--version']}],
    holds:{ownerTimeoutHours:1/60},tracker:{type:'github' as const,repo:'acme/widgets'}};
  const acceptance=['Export data','Archive the result',...Array.from({length:58},(_,index)=>
    `For export field ${index+1}, preserve its source value when it is present, emit an empty cell when it is absent, and keep the column header on an empty export. Verify the same behavior when the input contains duplicate rows, Unicode values, quoted delimiters or embedded newlines.`)];
  const goal={outcome:'Deliver the export and archive',acceptance,dependencies:[],ticket:{ref:'#14'}};
  const intakeDirectory=join(root,'reference-issue'),intakeFile=join(intakeDirectory,'issue.json');
  const intakeUrl='https://github.com/acme/widgets/issues/15';
  const intakeBytes=JSON.stringify({url:intakeUrl,number:15,title:'Reference',body:'Intake reference',comments:[]});
  mkdirSync(intakeDirectory);
  writeFileSync(intakeFile,intakeBytes);
  const intake=store.createIntake(project.id,goal.outcome,{project,brief:goal});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const ready=store.updateIntake(intake.id,intake.revision,{instructions:captureInstructions(root),sources:[{
    url:intakeUrl,message:0,status:'read',observedAt:new Date().toISOString(),invocation:'reference-issue',
    directory:intakeDirectory,file:intakeFile,sha256:createHash('sha256').update(intakeBytes).digest('hex'),
  }],plan:[
    {key:'export',outcome:caseOutcome('Export the data',goal.acceptance[0]!),acceptance:[goal.acceptance[0]!],covers:acceptance.map((_,index)=>index).filter(index=>index!==1&&index!==59),dependencies:[]},
    {key:'archive',outcome:caseOutcome('Archive the result',goal.acceptance[1]!),acceptance:[goal.acceptance[1]!],covers:[1,59],dependencies:[]},
  ]});
  const manifest=await captureGoalManifest(store,ready.id,ready.revision,join(root,'goal'));
  const candidate=await git.target(project);
  const outcomes:AggregateOutcomeEvidence[]=['export','archive'].map((key,index)=>{
    const id=String(index+8),url=`https://github.com/acme/widgets/issues/${id}`;
    assert.ok(store.claimTicket({intake:intake.id,outcome:key,title:key,ticket:{tracker:'github',id,url}}));
    return {key,status:'Delivered',workflowId:key,evidenceDirectory:join(root,key),candidate,briefRevision:1};
  });
  const executable=join(root,'gh.exe'),script=join(root,'issue-fixture.cs'),edition=join(root,'edition.txt');
  const log=join(root,'launches.log');
  writeFileSync(script,`using System;
using System.IO;
using System.Web.Script.Serialization;
class IssueFixture {
  static int Main(string[] args) {
    if(args.Length!=5 || args[0]!="issue" || args[1]!="view" || args[3]!="--json" || !args[4].Contains("body,comments"))return 2;
    var url=args[2];
    var number=Int32.Parse(url.Substring(url.LastIndexOf('/')+1));
    File.AppendAllText(${JSON.stringify(log)}+number,String.Join("|",new[] { Environment.CurrentDirectory,
      Environment.GetEnvironmentVariable("NoDefaultCurrentDirectoryInExePath"),
      Environment.GetEnvironmentVariable("CRUCIBLE_ISSUE_TEST_SECRET") })+Environment.NewLine);
    var edition=File.ReadAllText(${JSON.stringify(edition)});
    if(edition=="renamed") url=url.Replace("acme/widgets","acme/store");
    if(edition=="transferred") url="https://github.com/acme/store/issues/1"+number;
    if(edition=="fail") { Console.Error.WriteLine(${JSON.stringify(join(root,'private-diagnostic.txt'))}); return 1; }
    if(edition=="away") { Console.Error.WriteLine("error connecting to api.github.com"); return 1; }
    var body=edition=="large"?new String('x',400000):edition=="oversize"?new String('x',600000):edition+" body "+number;
    if(edition=="first" && number==9) body+="\\n"+new String('x',500000);
    Console.Write(new JavaScriptSerializer {MaxJsonLength=2000000}.Serialize(new {url,number,title="Ticket "+number,body,
      comments=new[] {new {author=new {login="owner"},body=edition+" owner action "+number}}}));
    return 0;
  }
}`);
  if(process.platform==='win32')execFileSync(join(process.env.WINDIR!,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
    ['/nologo','/r:System.Web.Extensions.dll','/out:'+executable,script],{windowsHide:true});
  else{
    // The same fixture as a Node script behind an executable shell wrapper.
    const fake=join(root,'issue-fixture.mjs');
    writeFileSync(fake,`import {appendFileSync,readFileSync} from 'node:fs';
const args=process.argv.slice(2);
if(args.length!==5||args[0]!=='issue'||args[1]!=='view'||args[3]!=='--json'||!args[4].includes('body,comments'))process.exit(2);
const number=Number.parseInt(args[2].slice(args[2].lastIndexOf('/')+1),10);
appendFileSync(${JSON.stringify(log)}+number,[process.cwd(),process.env.NoDefaultCurrentDirectoryInExePath??'',process.env.CRUCIBLE_ISSUE_TEST_SECRET??''].join('|')+'\\n');
const edition=readFileSync(${JSON.stringify(edition)},'utf8');
const url=edition==='renamed'?args[2].replace('acme/widgets','acme/store'):edition==='transferred'?'https://github.com/acme/store/issues/1'+number:args[2];
if(edition==='fail'){console.error(${JSON.stringify(join(root,'private-diagnostic.txt'))});process.exit(1);}
if(edition==='away'){console.error('error connecting to api.github.com');process.exit(1);}
let body=edition==='large'?'x'.repeat(400000):edition==='oversize'?'x'.repeat(600000):edition+' body '+number;
if(edition==='first'&&number===9)body+='\\n'+'x'.repeat(500000);
process.stdout.write(JSON.stringify({url,number,title:'Ticket '+number,body,comments:[{author:{login:'owner'},body:edition+' owner action '+number}]}));
`);
    writeFileSync(executable,`#!/bin/sh\nexec '${process.execPath}' '${fake}' "$@"\n`,{mode:0o755});
  }
  process.env.GH_EXECUTABLE=executable;
  process.env.CRUCIBLE_ISSUE_TEST_SECRET='sentinel';
  writeFileSync(edition,'first');

  await t.test('the installed reader excludes tools under the working directory',async()=>{
    const working=join(root,'working'),local=join(working,'bin','gh.exe'),previous=process.cwd();
    mkdirSync(join(working,'bin'),{recursive:true});
    copyFileSync(executable,local);
    try {
      process.chdir(working);
      process.env.GH_EXECUTABLE=local;
      const source=await captureIssue('https://github.com/acme/widgets/issues/8',
        'working-directory',join(root,'working-directory'),repo);
      assert.equal(source.status,'unavailable');
    } finally {
      process.chdir(previous);
      process.env.GH_EXECUTABLE=executable;
    }
  });

  const archiveTicket={key:'archive',effect:'change' as const,dependencies:[]};
  const archived=await prepareGoalOutcome(manifest,archiveTicket,'archive-work');
  const first=await prepareAggregateGoalReview(manifest,outcomes,'first',undefined,true,undefined,{});
  assert.equal(first.ownerResponseTimeoutMs,60_000);
  // #920: the final review's late patch decisions travel in the prepared review the workflow records.
  assert.ok(first.livePatches.includes('retry-incomplete-model-turn'));
  assert.equal(first.invocation.timeoutMs,20*60_000,'the reviewer has its own time limit (#1137)');
  assert.deepEqual([0,60_000,90*60_000].map(finalReviewTimeout),[20*60_000,60_000,20*60_000],'a project gives its Verifiers less, never more');
  const sources=first.invocation.temporalIssueSources!.filter(source=>source.url!==intakeUrl);
  assert.equal(sources.length,2);
  assert.deepEqual(sources.map(source=>source.status),['read','read']);
  assertTemporalIssueSources(sources,'fixture launch');
  const snapshot=(source:typeof sources[number])=>JSON.parse(readFileSync(source.file!,'utf8'));
  assert.deepEqual(sources.map(source=>snapshot(source).body.split('\n')[0]),['first body 9','first body 14']);
  assert.deepEqual(sources.map(source=>snapshot(source).comments[0]),[9,14].map(number=>({author:{login:'owner'},body:`first owner action ${number}`})));
  assert.match(readInvocationInput(first.invocation)!,/ticketSource.file for the issue body, comments and their authors/);
  for(const source of sources)assert.ok(readInvocationInput(first.invocation)!.includes(JSON.stringify(source.file)));
  await t.test('each role can read every issue file named in its input',()=>{
    const [developer,,review]=archived;
    for(const [role,expected] of [
      [developer,[intakeFile,sources[0]!.file]],
      [review.invocation,[intakeFile,sources[0]!.file]],
      [first.invocation,[intakeFile,...sources.map(source=>source.file)]],
    ] as const){
      type NamedSource={file?:string};
      const input=suppliedAssignment(readInvocationInput(role)) as {
        sources?:NamedSource[];ticketSource?:NamedSource;
        goalReview?:{outcomes:{ticketSource?:NamedSource}[];parentTicketSource?:NamedSource};
      };
      const named=[...input.sources??[],input.ticketSource,
        ...input.goalReview?.outcomes.map(outcome=>outcome.ticketSource)??[],input.goalReview?.parentTicketSource]
        .flatMap(source=>source?.file?[source.file]:[]);
      assert.deepEqual(named,expected);
      assert.deepEqual(role.mvpReadSources?.files,named);
    }
  });
  await t.test('the installed reader uses a neutral cwd and a scoped environment',()=>{
    const launches=[9,14].flatMap(number=>readFileSync(log+number,'utf8').trim().split(/\r?\n/).map(line=>line.split('|')));
    for(const [cwd,disableLookup,secret] of launches){
      assert.notEqual(cwd?.toLowerCase(),repo.toLowerCase());
      assert.equal(disableLookup,'1');
      assert.equal(secret,'');
    }
  });
  await t.test('a retained intake command uses the same reader and preserves its issue receipt',async()=>{
    const activities=await import(new URL('../src/temporal/activities.mjs',import.meta.url).href);
    const issue={url:sources[0]!.url,message:0},directory=join(root,'intake-source');
    let heartbeats=0;
    const context={info:{workflowType:'intakeTurnWorkflow'},cancellationSignal:new AbortController().signal,heartbeat:()=>{heartbeats++;}} as Context;
    process.env.HERDR_TEMPORAL_FACTORY_STATE=root;
    process.env.HERDR_CORE_PATH=join(root,'no-core.exe');
    const outcome=await asyncLocalStorage.run(context,()=>activities.executeInvocation({
      executable:'gh.exe',args:issueArgs(issue.url),id:'retained',directory,cwd:repo,
    }));
    const retained=activities.retainIntakeIssue(issue,'retained',directory,outcome);
    assert.ok(heartbeats>0);
    assert.equal(retained.status,'read');
    assertTemporalIssueSources([retained],'fixture intake');
    assert.equal(snapshot(retained).body,snapshot(sources[0]!).body);
    const forbidden=await captureIssue(issue.url,'inside-project',join(root,'inside-project'),[repo,root]);
    assert.equal(forbidden.status,'unavailable');
  });

  await t.test('a request waits for a tracker that is away and reads its ticket when it is back (#195)',async t=>{
    const activities=await import(new URL('../src/temporal/activities.mjs',import.meta.url).href);
    const directory=join(root,'away-source'),waiting=join(directory,'tracker-wait.json');
    const context={info:{workflowType:'intakeTurnWorkflow'},cancellationSignal:new AbortController().signal,heartbeat:()=>{}} as unknown as Context;
    process.env.HERDR_TEMPORAL_FACTORY_STATE=root;
    writeFileSync(edition,'away');
    t.mock.timers.enable({apis:['setTimeout']});
    const reading=asyncLocalStorage.run(context,()=>activities.executeInvocation({
      executable:'gh.exe',args:issueArgs(sources[0]!.url),id:'away',directory,cwd:repo,
    }));
    const turn=()=>new Promise(resolve=>setImmediate(resolve));
    while(!existsSync(waiting))await turn();
    assert.equal(JSON.parse(readFileSync(waiting,'utf8')).service,'GitHub');
    writeFileSync(edition,'updated');
    t.mock.timers.tick(30_000);
    assert.equal((await reading).exitCode,0);
    // A second try of the same read goes on with its hour.
    writeFileSync(edition,'away');
    const late=join(root,'late-source');
    mkdirSync(late);
    writeFileSync(join(late,'tracker-wait.json'),JSON.stringify({service:'GitHub',since:new Date(Date.now()-3_700_000).toISOString()}));
    assert.equal((await asyncLocalStorage.run(context,()=>activities.executeInvocation({
      executable:'gh.exe',args:issueArgs(sources[0]!.url),id:'late',directory:late,cwd:repo,
    }))).exitCode,1);
  });

  writeFileSync(edition,'updated');
  assert.deepEqual(await prepareAggregateGoalReview(manifest,outcomes,'first',undefined,true,undefined,{}),first);
  const refreshed=await prepareAggregateGoalReview(manifest,outcomes,'retry',undefined,true,undefined,{expectedTarget:first.target});
  assert.equal(refreshed.candidate,first.candidate);
  assert.equal(refreshed.fingerprint,first.fingerprint);
  assert.deepEqual(refreshed.invocation.temporalIssueSources,first.invocation.temporalIssueSources);

  const directory=first.invocation.directory;
  mkdirSync(directory);
  const reply=(value:object)=>writeFileSync(join(directory,'stdout.log'),JSON.stringify(value));
  const read=()=>readAggregateGoalReview(manifest,first,directory);
  const waiting={kind:'external',reason:'The staging service is down.',resumeCondition:'Staging responds again.',evidence:['Connection refused']};
  reply({waiting});
  const held=await read();
  assert.ok('waiting' in held);
  assert.deepEqual(held.waiting,{...waiting,conflicts:[]});
  reply({message:'I could not produce a verdict.'});
  const malformed=await read();
  assert.deepEqual(malformed,{status:'invalid',candidate,fingerprint:first.fingerprint,directory,correctable:true,fields:['candidate'],
    reason:'The final review did not name the reviewed candidate '+candidate.slice(0,12)+' in its verdict.'});
  reply({candidate,pass:false,findings:['The export is missing its header.'],waiting});
  const rejected=await read();
  assert.ok('pass' in rejected && !rejected.pass);
  assert.deepEqual(finalReviewReport(rejected),{aggregate:false,aggregateFindings:['The export is missing its header.']});
  reply({candidate,pass:true,findings:[],evidence:['Observed the export'],goalEvidence:['The archive contains that export'],conformance:[],waiting});
  assert.equal((await read() as {pass?:boolean}).pass,true);
  reply({candidate,pass:false,findings:[],waiting});
  assert.deepEqual(await read(),{status:'invalid',candidate,fingerprint:first.fingerprint,directory,correctable:true,fields:['findings'],
    reason:'The final review rejected the goal without a finding.'});
  const passing={candidate,pass:true,findings:[],evidence:['Observed the export'],goalEvidence:['The archive contains that export'],conformance:[]};
  reply({...passing,invariants:[{index:1,status:'held',evidence:'x'},{index:4,status:'violated',evidence:'src/a.ts:3 writes a second copy.'}]});
  assert.deepEqual(await read(),{status:'invalid',candidate,fingerprint:first.fingerprint,directory,correctable:true,fields:['pass','findings','invariants'],
    reason:'The final review passed but reports an invariant as violated (4: src/a.ts:3 writes a second copy.). Reject with a finding for it, or correct the report.'});
  reply({...passing,invariants:[{index:4,status:'held',evidence:'x'}]});
  assert.equal((await read() as {pass?:boolean}).pass,true);
  reply({candidate,pass:true,findings:[],evidence:['Observed the export'],conformance:[]});
  assert.match((await read() as {reason?:string}).reason!,/passed without observed evidence/);
  // #61: the verdict's own fields are named so the same reviewer can resubmit; only a clean pass lacking just evidence is acceptable.
  const lacking=await read() as {correctable?:true;fields?:string[];acceptable?:true};
  assert.deepEqual([lacking.correctable,lacking.fields,lacking.acceptable],[true,['goalEvidence'],true]);
  const accepted=await readAggregateGoalReview(manifest,first,directory,['Source review observed the export']);
  assert.ok('pass' in accepted&&accepted.pass&&accepted.status==='passed');
  assert.deepEqual(accepted.evidence,['Source review observed the export']);
  reply({candidate,pass:true,findings:[],evidence:['Observed the export']});
  const noConformance=await read() as {fields?:string[];acceptable?:true};
  assert.deepEqual([noConformance.fields,noConformance.acceptable],[['goalEvidence','conformance'],undefined]);
  assert.equal((await readAggregateGoalReview(manifest,first,directory,['x']) as {status?:string}).status,'invalid','a missing conformance list is not accepted');
  reply({candidate,pass:false,findings:['It fails.'],conformance:[]});
  assert.equal((await readAggregateGoalReview(manifest,first,directory,['x']) as {pass?:boolean}).pass,false,'a rejection never reads as passed');
  reply({candidate,pass:true,findings:['Listed.'],conformance:[]});
  const listed=await read() as {correctable?:true;acceptable?:true};
  assert.deepEqual([listed.correctable,listed.acceptable],[true,undefined]);
  reply({candidate,pass:true,findings:[],evidence:['Observed the export'],conformance:[]});

  // GitHub answers an old repository name with the issue's current address (#1047).
  writeFileSync(edition,'renamed');
  const renamed=await captureIssue(sources[0]!.url,'renamed',join(root,'renamed'),repo);
  assert.equal(renamed.status,'read',renamed.error);
  assert.equal(renamed.url,sources[0]!.url);
  writeFileSync(edition,'transferred');
  assert.equal((await captureIssue(sources[0]!.url,'transferred',join(root,'transferred'),repo)).status,'unavailable','another number is another ticket');
  writeFileSync(edition,'fail');
  const failed=await captureIssue(sources[0]!.url,'failed',join(root,'failed'),repo);
  assert.equal(failed.status,'unavailable');
  assert.equal(failed.error,'GitHub issue could not be read.');

  writeFileSync(edition,'oversize');
  const over=await captureIssue(sources[0]!.url,'over',join(root,'oversize'),repo);
  assert.equal(over.status,'unavailable');
  assert.match(over.error!,/limit/i);
  writeFileSync(edition,'large');
  const budget=issueBudget();
  for(const name of ['large-first','large-second']){
    assert.equal((await captureIssue(sources[0]!.url,name,join(root,name),repo,budget)).status,'read');
  }
  const large=await captureIssue(sources[0]!.url,'large-third',join(root,'large-third'),repo,budget);
  assert.equal(large.status,'unavailable');
  assert.match(large.error!,/capture limit/i);

  await t.test('a published final review uses the delivered commit after the target advances',async()=>{
    const advance=async (message:string)=>{
      await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m',message);
      return git.target(project);
    };
    const delivered=await advance('Last ticket delivery');
    const receipts=[{...outcomes[0]!,candidate:delivered},outcomes[1]!];
    const next=await advance('Unrelated later delivery');
    const prepared=await prepareAggregateGoalReview(manifest,receipts,'delivered',undefined,true,undefined,{delivered:true});
    assert.equal(prepared.candidate,delivered);
    assert.equal(await git.candidate(prepared.invocation.cwd),delivered);
    mkdirSync(prepared.invocation.directory);
    writeFileSync(join(prepared.invocation.directory,'stdout.log'),JSON.stringify({
      candidate:delivered,pass:true,findings:[],evidence:['Observed the export'],goalEvidence:['The archive contains that export'],conformance:[],
    }));
    const verdict=await readAggregateGoalReview(manifest,prepared,prepared.invocation.directory);
    assert.ok('pass' in verdict && verdict.pass);
    assert.equal(await git.target(project),next);
  });

  await t.test('both ticket assignments get their covered goal lines and share the issue capture with final review',async t=>{
    const [developer,,review]=archived;
    for(const role of [developer,review.invocation]){
      const source=role.temporalIssueSources?.find(item=>item.url===sources[0]!.url);
      assert.ok(source?.file);
      assert.equal(Buffer.byteLength(snapshot(source).body),500_013);
      const assignment=suppliedAssignment(readInvocationInput(role));
      assert.deepEqual(assignment?.ticketSource,source);
      assert.deepEqual(assignment?.goal,{intake:intake.id,key:'archive',outcome:goal.outcome,covers:[1,59],
        acceptance:[1,59].map(index=>({index,text:acceptance[index]}))});
    }
    const payloadBytes=defaultPayloadConverter.toPayload(archived)?.data?.byteLength;
    assert.ok(payloadBytes && payloadBytes<2*1024*1024,`Temporal assignment result payload: ${payloadBytes} bytes`);
    t.diagnostic(`Temporal assignment result with both roles: ${payloadBytes} bytes of the 2 MiB limit`);
    writeFileSync(edition,'after dispatch');
    assert.deepEqual(await prepareGoalOutcome(manifest,archiveTicket,'archive-work'),archived);
    const aggregate=await prepareAggregateGoalReview(manifest,outcomes,'after-dispatch',undefined,true,undefined,{});
    const archive=aggregate.invocation.temporalIssueSources!.find(source=>source.url===sources[0]!.url);
    assert.deepEqual(archive,sources[0]);
    assert.equal(snapshot(archive!).body,snapshot(sources[0]!).body);
  });

  await t.test('final review requires the recorded dispatch digest for an otherwise valid capture',async()=>{
    const source=sources[0]!,original=readFileSync(source.file!);
    const checkUnavailable=async (identity:string)=>{
      const review=await prepareAggregateGoalReview(manifest,outcomes,identity,undefined,true,undefined,{});
      const input=readInvocationInput(review.invocation)!;
      const evidence=suppliedAssignment(input)?.goalReview as {outcomes:{id:string;ticketSource:{status:string;error?:string}}[]};
      const ticket=evidence.outcomes.find(item=>item.id==='archive')?.ticketSource;
      assert.equal(ticket?.status,'unavailable');
      assert.match(ticket?.error??'',/review using the retained brief and acceptance/i);
      assert.ok(!input.includes(JSON.stringify(source.file)));
      assert.ok(!review.invocation.mvpReadSources?.files?.includes(source.file!));
    };
    try {
      writeFileSync(source.file!,JSON.stringify({...snapshot(source),body:'Edited after dispatch'}));
      await checkUnavailable('edited-capture');
    } finally {
      const observedAt=new Date(source.observedAt);
      writeFileSync(source.file!,original);
      utimesSync(source.file!,observedAt,observedAt);
    }
    const digestPath=join(source.directory,'dispatch.sha256'),savedDigest=digestPath+'.saved';
    const digest=readFileSync(digestPath,'utf8');
    const [developer,,verifier]=archived;
    for(const role of [developer,verifier.invocation]){
      const dispatched=role.temporalIssueSources!.find(item=>item.url===source.url);
      assert.equal(digest,dispatched?.sha256);
    }
    renameSync(digestPath,savedDigest);
    try {
      await checkUnavailable('missing-dispatch-digest');
    } finally {
      renameSync(savedDigest,digestPath);
    }
  });

  await t.test('final review proceeds without a body when dispatch could not capture it',async()=>{
    const exportUrl='https://github.com/acme/widgets/issues/8';
    const checkMissing=(review:typeof first)=>{
      const input=readInvocationInput(review.invocation)!;
      const goalReview=suppliedAssignment(input)?.goalReview as {outcomes:{id:string;ticketSource:unknown}[]};
      assert.deepEqual(goalReview.outcomes.find(item=>item.id==='export')?.ticketSource,{url:exportUrl,status:'unavailable',
        error:'No verified dispatch-time ticket body is available. Review using the retained brief and acceptance.'});
      assert.ok(!review.invocation.temporalIssueSources?.some(item=>item.url===exportUrl));
    };
    checkMissing(first);
    writeFileSync(edition,'fail');
    const [developer,,review]=await prepareGoalOutcome(manifest,{key:'export',effect:'change',dependencies:[]},'export-work');
    const source=(role:typeof developer)=>suppliedAssignment(readInvocationInput(role))?.ticketSource as {url:string;status:string};
    for(const role of [developer,review.invocation]) assert.equal(source(role).status,'unavailable');
    writeFileSync(edition,'after dispatch');
    const before=readFileSync(log+8,'utf8');
    const aggregate=await prepareAggregateGoalReview(manifest,outcomes,'without-dispatch-body',undefined,true,undefined,{});
    assert.equal(readFileSync(log+8,'utf8'),before);
    checkMissing(aggregate);
  });

  const replacement=join(root,'replacement-gh.exe');
  copyFileSync(executable,replacement);
  process.env.GH_EXECUTABLE=replacement;
  writeFileSync(edition,'rediscovered');
  await t.test('an installed reader that cannot start is rediscovered once',async()=>{
    writeFileSync(executable,'Invalid Windows executable');
    const recovered=await captureIssue(sources[0]!.url,'recovered',join(root,'recovered'),repo);
    assert.equal(recovered.status,'read');
    assert.equal(snapshot(recovered).body,'rediscovered body 9');
  });
  await t.test('a cached executable that moved is rediscovered',async()=>{
    const moved=join(root,'moved-gh.exe');
    renameSync(replacement,moved);
    rmSync(executable);
    process.env.GH_EXECUTABLE=moved;
    const recovered=await captureIssue(sources[0]!.url,'moved',join(root,'moved'),repo);
    assert.equal(recovered.status,'read');
    assert.equal(snapshot(recovered).body,'rediscovered body 9');
  });
});

test('an old completed final review with a synthesized failure projects as unavailable',()=>{
  const finding='Aggregate review needs a matching candidate and independent goal evidence';
  const base={pass:false,repairable:false,candidate:'candidate',fingerprint:'fixture',directory:'review',findings:[finding]};
  assert.deepEqual(finalReviewReport({...base,evidence:[]}),{aggregateUnavailable:finding});
  assert.deepEqual(finalReviewReport({...base,evidence:['An observed check failed.']}),{aggregate:false,aggregateFindings:[finding]});
  assert.deepEqual(finalReviewReport({pass:false,finding:'Aggregate review needs every outcome delivered'}),
    {aggregateUnavailable:'Aggregate review needs every outcome delivered'});
});

test('the final review of a stage needs its conformance review and a required security section; conformance findings stay as follow-ups without a tracker',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-stage-conformance-'));
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const repo=join(root,'repo');
  mkdirSync(repo);
  const git=new GitDelivery();
  await git.command(repo,'init','-b','main');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','Stage delivered');
  const project={id:'fixture',repo,target:'main',checks:[],tracker:{type:'none' as const}};
  const candidate=await git.target(project);
  const acceptance=['Import the feed','Report totals'];
  const security={signals:[{kind:'untrusted-input' as const,where:'feed text reaches the summarising model'}],deployment:'private' as const,
    review:'required' as const,reason:'Feed text is untrusted'};
  const brief={outcome:'Import and report the feed',acceptance,dependencies:[],security};
  const intake=store.createIntake(project.id,brief.outcome,{project,brief});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const keys=['feed','report'];
  const ready=store.updateIntake(intake.id,intake.revision,{instructions:captureInstructions(root),plan:keys.map((key,index)=>({
    key,outcome:caseOutcome(key,acceptance[index]!),acceptance:[acceptance[index]!],covers:[index],dependencies:[],...(index?{}:{changesDecision:[4]}),
  }))});
  const manifest=await captureGoalManifest(store,ready.id,ready.revision,join(root,'native',intake.id,'artifacts','temporal-'+ready.revision));
  const receipts=keys.map((key):AggregateOutcomeEvidence=>({key,status:'Delivered',workflowId:key,evidenceDirectory:join(root,key),
    candidate,briefRevision:1,deliveredCommits:[candidate]}));
  const review=await prepareAggregateGoalReview(manifest,receipts,'stage-review');
  // #1146: this review judges what the ticket reviews noted without blocking on it.
  const wrong='An empty feed reports the last total (report.mjs:4)',judge=/Judge each in the candidate against the whole request/;
  assert.doesNotMatch(review.invocation.stdin!,judge);
  const noted=await prepareAggregateGoalReview(manifest,[{...receipts[0]!,followUps:[wrong]},receipts[1]!],'noted-review');
  assert.match(noted.invocation.stdin!,judge);
  assert.deepEqual((suppliedAssignment(noted.invocation.stdin)?.goalReview as GoalReview).outcomes.map(item=>item.followUps),[[wrong],undefined]);
  assert.deepEqual(suppliedAssignment(review.invocation.stdin)?.changesDecision,[4],'a change that a ticket was approved to make is known here too');
  assert.match(review.invocation.stdin!,/also its conformance review/);
  assert.match(review.invocation.stdin!,/security review against these signals: \[\{"kind":"untrusted-input"/);
  assert.deepEqual(review.obligations,{conformance:true,security});
  const directory=review.invocation.directory;
  mkdirSync(directory);
  const read=async (verdict:Record<string,unknown>)=>{
    writeFileSync(join(directory,'stdout.log'),JSON.stringify({candidate,pass:true,findings:[],evidence:['Observed both outcomes'],
      goalEvidence:['The feed is imported and reported'],...verdict}));
    return readAggregateGoalReview(manifest,review,directory);
  };
  const section={security:{summary:'Feed text reaches the model only as quoted data',
    signals:[{kind:'untrusted-input',evidence:'summarise.ts wraps feed text as data; no tool access'}]}};
  const invalid={candidate,fingerprint:review.fingerprint,directory,status:'invalid',correctable:true};
  const noSecurity='The independent Verifier passed without the required security section for untrusted-input.';
  assert.deepEqual(await read({...section}),{...invalid,fields:['conformance'],reason:'The final review passed without its conformance review: a top-level "conformance" array is required.'});
  assert.deepEqual(await read({conformance:[]}),{...invalid,fields:['security'],reason:noSecurity});
  assert.deepEqual(await read({conformance:[],security:{summary:'Checked',signals:[]}}),{...invalid,fields:['security'],reason:noSecurity});
  const drift={kind:'drift',summary:'ARCHITECTURE.md still names the retired CSV importer.',acceptance:'ARCHITECTURE.md names the feed importer'};
  const passed=await read({...section,conformance:[drift]});
  assert.ok('pass' in passed&&passed.pass);
  // The read only reports the findings; filing them is a separate activity, after the verdict.
  assert.deepEqual(passed.conformance,[drift]);
  assert.equal(passed.followUps,undefined);
  const followUps=[{kind:'wrong-result',note:wrong},{kind:'idea',note:'Rename the report'}];
  for(const extra of [{},{pass:false,findings:['The total is missing']}])
    assert.deepEqual((await read({...section,conformance:[drift],followUps,...extra}) as {followUps?:string[]}).followUps,[wrong]);
  await read({...section,conformance:[drift]});
  const filed=await fileStageConformance(manifest,directory,[drift as ConformanceFinding]);
  assert.deepEqual(filed,[{...drift,local:true}]);
  assert.deepEqual(await fileStageConformance(manifest,directory,[drift as ConformanceFinding]),filed);
  assert.deepEqual(finalReviewReport({...passed,conformance:filed} as never).aggregateConformance,
    ['Conformance (drift): ARCHITECTURE.md still names the retired CSV importer. Kept as a local follow-up: no tracker.']);
  // Older preparations kept their contract: no conformance or security section is needed.
  const {obligations:_,...legacy}=review;
  const old=await readAggregateGoalReview(manifest,legacy,directory);
  assert.ok('pass' in old&&old.pass);
  writeFileSync(join(directory,'stdout.log'),JSON.stringify({candidate,pass:true,findings:[],evidence:['Observed'],goalEvidence:['Observed']}));
  assert.ok('pass' in await readAggregateGoalReview(manifest,legacy,directory));
});

// Public #45: a goal that began in a bootstrap repository keeps its empty `checks` on the goal's project, so the final
// review's assignment carried an empty checks list and its Verifier could not name any check result.
test('the final review of a bootstrap goal carries the checks the setup ticket declared, against the target as its base',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-bootstrap-final-review-'));
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const repo=join(root,'repo');
  mkdirSync(repo);
  const git=new GitDelivery(),identity=['-c','user.name=Fixture','-c','user.email=fixture@example.invalid'];
  await git.command(repo,'init','-b','main');
  writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'fixture',repo:'.',target:'main',
    checks:[{name:'lint',executable:'node',args:['-v']},{name:'tests',executable:'node',args:['-v']}]}));
  await git.command(repo,'add','crucible.json');
  await git.command(repo,...identity,'commit','-m','Set up project checks');
  const project={id:'fixture',repo,target:'main',checks:[],bootstrap:true as const,tracker:{type:'none' as const}};
  const base=await git.target(project);
  writeFileSync(join(repo,'feature.txt'),'feature');
  await git.command(repo,'add','feature.txt');
  await git.command(repo,...identity,'commit','-m','Last ticket');
  const candidate=await git.command(repo,'rev-parse','HEAD');
  await git.command(repo,'reset','--hard',base);
  const acceptance=['Set up checks','Add the feature'];
  const brief={outcome:'Add the feature',acceptance,dependencies:[]};
  const intake=store.createIntake(project.id,brief.outcome,{project,brief});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const keys=['gate-setup','feature'];
  const ready=store.updateIntake(intake.id,intake.revision,{instructions:captureInstructions(root),plan:keys.map((key,index)=>({
    key,...(index===0?{gateSetup:true as const}:{}),outcome:caseOutcome(key,acceptance[index]!),acceptance:[acceptance[index]!],covers:[index],
    dependencies:index?[keys[0]!]:[],
  }))});
  const manifest=await captureGoalManifest(store,ready.id,ready.revision,join(root,'native',intake.id,'artifacts','temporal-'+ready.revision));
  const receipts:AggregateOutcomeEvidence[]=[
    {key:'gate-setup',status:'Delivered',workflowId:'gate-setup',evidenceDirectory:join(root,'gate-setup'),candidate:base,briefRevision:1,deliveredCommits:[base]},
    {key:'feature',status:'Verified',workflowId:'feature',evidenceDirectory:join(root,'feature'),candidate,briefRevision:1},
  ];
  const review=await prepareAggregateGoalReview(manifest,receipts,'bootstrap-review',{key:'feature',base,candidate},true,undefined,{});
  const task=suppliedAssignment(readInvocationInput(review.invocation)) as {checks?:{name:string}[];base?:string;candidate?:string}|undefined;
  assert.deepEqual(task?.checks?.map(check=>check.name),['lint','tests']);
  assert.equal(task?.candidate,candidate);
  assert.equal(task?.base,base,'the reviewer diffs the candidate against the target, not against itself');
  // Every unusable read names its cause, so a repeated hold says why.
  const directory=review.invocation.directory;
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'stdout.log'),JSON.stringify({candidate,pass:true,findings:[],evidence:['Observed'],goalEvidence:['Observed'],conformance:[]}));
  assert.match((await readAggregateGoalReview(manifest,review,join(root,'elsewhere')) as {reason?:string}).reason??'',/another review/);
  await git.command(review.invocation.cwd,...identity,'commit','--allow-empty','-m','Moved');
  assert.match((await readAggregateGoalReview(manifest,review,directory) as {reason?:string}).reason??'',/worktree no longer holds the candidate/);
});

// #1076: planning can leave a stated requirement out of the acceptance. Nobody after it could notice, because the
// owner's messages stayed in the intake.
test('the owner\'s own messages reach the review that decides on Delivered',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-owner-request-'));
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const repo=join(root,'repo');
  mkdirSync(repo);
  const git=new GitDelivery();
  await git.command(repo,'init','-b','main');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','Start');
  const project={id:'fixture',repo,target:'main',checks:[],bootstrap:true as const,tracker:{type:'none' as const}};
  const candidate=await git.target(project);
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const request='`src/table.mjs` exports `table(headings)`: an array of texts gives an array of `{text, id}`.\nRepeated ids get -2, -3.';
  const answer='Yes, keep the input order.';
  const acceptance=["returns ids 'a', 'a-2', 'a-3' in input order",'the README names table()'];
  const instructions=captureInstructions(root);
  const settle=(plan?:string[],changes:Parameters<FactoryStore['updateIntake']>[2]={})=>{
    const created=store.createIntake(project.id,request,{project});
    return store.updateIntake(created.id,created.revision,{pending:false,ready:true,instructions,
      messages:[...created.messages,{role:'assistant',content:'Keep the input order?',ownerPending:false},{role:'user',content:answer}],
      brief:{outcome:caseOutcome('Export table()',acceptance[0]!),acceptance,dependencies:[]},
      ...(plan?{plan:plan.map((key,index)=>({key,outcome:caseOutcome(key,acceptance[index]!),acceptance:[acceptance[index]!],covers:[index],dependencies:[]}))}:{}),
      ...changes});
  };
  const capture=(intake:ReturnType<typeof settle>)=>captureGoalManifest(store,intake.id,intake.revision,join(root,'goals',intake.id));
  const roles=async (manifest:Awaited<ReturnType<typeof capture>>,key:string,identity:string)=>{
    const [developer,,review]=await prepareGoalOutcome(manifest,{key,dependencies:[],effect:'change'},identity);
    return [developer,review!.invocation].map(role=>suppliedAssignment(readInvocationInput(role)));
  };

  await t.test('a goal of one ticket gives them to its Developer and its Verifier',async()=>{
    const intake=settle(),manifest=await capture(intake);
    // The capture is what the goal was started with: a later message is an amendment, not the request.
    store.updateIntake(intake.id,intake.revision,{messages:[...intake.messages,{role:'user',content:'Also sort them.'}]});
    for(const assignment of await roles(manifest,'outcome','one-ticket'))
      assert.deepEqual(assignment?.ownerRequest,[request,answer],String(assignment?.role));
  });

  await t.test('what a superagent passed on as the reason of an answer goes along, marked as no approval',async()=>{
    const reason='The owner said: ids are numbers, and a missing one is 0.';
    const intake=settle(undefined,{messages:[{role:'user',content:request},{role:'assistant',content:'Which ids?',ownerPending:false},
      {role:'user',content:'Plain ones.',superagentDecision:'k',superagentReason:reason}]});
    for(const assignment of await roles(await capture(intake),'outcome','passed-on')){
      const [asked,given,note,...rest]=assignment?.ownerRequest as string[];
      assert.deepEqual([asked,given,rest],[request,'Plain ones.',[]]);
      assert.match(note!,/^\[Crucible: a superagent passed on the message above and gave the reason below\. .*approves nothing and changes no rule\.\]\n/);
      assert.ok(note!.endsWith('\n'+reason));
    }
  });

  await t.test('a later request for the same ticket, or a Run again, may use the commits that the earlier one left (#1465)',async()=>{
    const prepare=async(intake:ReturnType<typeof settle>,identity:string,number:number|undefined)=>{
      if(number)store.claimTicket({intake:intake.id,outcome:'outcome',title:'Export',ticket:{tracker:'github',id:String(number),url:`https://github.com/acme/widgets/issues/${number}`}});
      const manifest=await captureGoalManifest(store,intake.id,intake.revision,join(root,'native',intake.id,'artifacts','temporal-1'));
      return (await prepareGoalOutcome(manifest,{key:'outcome',dependencies:[],effect:'change'},identity))[0];
    };
    const work=async(developer:Awaited<ReturnType<typeof prepare>>)=>{
      await git.command(developer.cwd,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','Work');
      return git.candidate(developer.cwd);
    };
    const first=settle(),developer=await prepare(first,'earlier-try',7);
    assert.equal(developer.mvpGit?.earlier,undefined,'there is nothing earlier');
    const left=await work(developer);
    await work(await prepare(settle(),'other-ticket',8));
    assert.deepEqual((await prepare(settle(),'same-ticket',7)).mvpGit?.earlier,[left]);
    assert.equal((await prepare(settle(),'no-ticket',undefined)).mvpGit?.earlier,undefined);
    const retried=store.createIntake(project.id,request,{project,retryFrom:{intake:first.id,outcome:'outcome'}});
    const again=store.updateIntake(retried.id,retried.revision,{pending:false,ready:true,instructions,
      brief:{outcome:caseOutcome('Export table()',acceptance[0]!),acceptance,dependencies:[]}});
    assert.deepEqual((await prepare(again,'run-again',undefined)).mvpGit?.earlier,[left]);
    await git.command(repo,'worktree','remove','--force',developer.cwd);
    await git.command(repo,'branch','-D','factory/earlier-try');
    assert.ok(!(await prepare(settle(),'after-removal',7)).mvpGit?.earlier?.includes(left),'a branch that is gone has nothing to continue from');
  });

  await t.test('a start by command is the owner\'s newest word, so a wish to only plan it forbids nothing',async()=>{
    const only='Add ids. Only plan this, do not start it: I will start it myself.';
    const intake=settle(undefined,{messages:[{role:'user',content:only},{role:'assistant',content:'Plan settled.',ownerPending:false}],
      ownerStart:'command',deliveryStartAt:Date.parse('2026-12-26T08:51:20Z')});
    for(const assignment of await roles(await capture(intake),'outcome','plan-then-start')){
      const [asked,note,...rest]=assignment?.ownerRequest as string[];
      assert.equal(asked,only);
      assert.match(note!,/^\[Crucible: the owner started this plan at 2026-12-26 08:51 UTC, after every message above\. That is their newest word: .*forbids nothing\.\]$/);
      assert.deepEqual(rest,[]);
    }
  });

  await t.test('a split goal gives them to its final review only: one ticket cannot tell what belongs to another',async()=>{
    const intake=settle(['ids','readme']),manifest=await capture(intake);
    for(const assignment of await roles(manifest,'ids','split-ticket'))
      assert.equal(assignment?.ownerRequest,undefined,String(assignment?.role));
    const receipts=['ids','readme'].map((key):AggregateOutcomeEvidence=>({key,status:'Delivered',workflowId:key,evidenceDirectory:join(root,key),
      candidate,briefRevision:1,deliveredCommits:[candidate]}));
    writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'fixture',repo:'.',target:'main',checks:[]}));
    const review=await prepareAggregateGoalReview(manifest,receipts,'split-review');
    assert.deepEqual(suppliedAssignment(review.invocation.stdin)?.ownerRequest,[request,answer]);
  });

  await t.test('work that waits for an open question belongs to the linked goal, and the parent\'s work stays with the parent',async()=>{
    const question='Capture is starting. Which export format should reporting support?';
    const opened=settle(undefined,{messages:[{role:'user',content:'Build capture and then reporting.'},{role:'assistant',content:question,ownerPending:true}]});
    const manifest=await capture(opened);
    for(const assignment of await roles(manifest,'outcome','open-question')){
      const [request,note,...rest]=assignment?.ownerRequest as string[];
      assert.equal(request,'Build capture and then reporting.');
      assert.match(note!,/^\[Crucible: this planning question was still open[^\]]*Each deliverable it asks about that acceptance does not cover is left out of this goal[^\]]*asks to start leaves nothing out\.\]\n/);
      assert.ok(note!.endsWith(question));
      assert.deepEqual(rest,[]);
    }
    const parent=store.updateIntake(opened.id,opened.revision,{temporalAdmission:{workflowId:'goal',runId:'run',taskQueue:'fixture',
      fingerprint:'fixture',namespace:'default',revision:opened.revision}});
    const linked=store.continueIntakePlanning(parent.id,parent.revision,'Use JSON.',project,null);
    const ready=store.updateIntake(linked.id,linked.revision,{pending:false,ready:true,instructions,brief:parent.brief!,
      messages:[...linked.messages,{role:'assistant',content:'Reporting starts.',ownerPending:false}]});
    for(const assignment of await roles(await capture(ready),'outcome','linked'))
      // What the first message said about reporting binds this goal, and the parent's own work is named as the parent's (#1079).
      assert.deepEqual(assignment?.ownerRequest,['Build capture and then reporting.',
        '[Crucible: the messages above opened an earlier goal, and the messages below continue it in this one. '+
        `The earlier goal delivers this, and it is not missing here: ${JSON.stringify(parent.brief!.outcome.split('\n')[0])}. `+
        "From the messages above, only what they say about this goal's own work counts.]",'Use JSON.'],String(assignment?.role));
  });

  await t.test('a goal linked to a linked goal keeps each message on its side of the notes (#1079)',()=>{
    const user=(content:string)=>({role:'user' as const,content}),asked=(content:string)=>({role:'assistant' as const,content,ownerPending:true});
    const brief=(outcome:string)=>({outcome,acceptance:[],dependencies:[]});
    const messages=[user('Build it.'),asked('Which format?'),user('JSON.'),asked('Which colour?'),user('Blue.')];
    const goals:Record<string,Parameters<typeof ownerRequest>[0]>={a:{messages:messages.slice(0,2),brief:brief('Part A')},
      b:{messages:messages.slice(0,4),brief:brief('Part B'),continuationOf:'a',continuationMessageIndex:2}};
    const request=ownerRequest({messages,continuationOf:'b',continuationMessageIndex:4},id=>goals[id])!;
    assert.deepEqual(request.map(text=>/"Part [AB]"/.exec(text)?.[0]??text),['Build it.','"Part A"','JSON.','"Part B"','Blue.']);
  });

  await t.test('Run again and continued dependent tickets are compared with the request they carry out (#1079)',async()=>{
    const first=settle(['ids','readme']);
    const again='Deliver the existing ticket https://example.test/1 again (ticket ref https://example.test/1).';
    const rerun=settle(undefined,{messages:[{role:'user',content:again}],retryFrom:{intake:first.id,outcome:'ids'}});
    const continued=settle(['readme'],{messages:[{role:'user',content:`Continue dependent tickets after ${rerun.id} delivered.`}],continuedDependantsOf:first.id,
      brief:{outcome:first.brief!.outcome,acceptance:[acceptance[0]!],dependencies:[]}});
    const twice=settle(undefined,{messages:[{role:'user',content:again}],retryFrom:{intake:continued.id,outcome:'readme'}});
    const others=(key:string)=>'[Crucible: this goal carries out only a part of the request above. Work that belongs to these other tickets of that request '+
      `is not missing here: ${JSON.stringify(first.plan!.find(item=>item.key===key)!.outcome.split('\n')[0])}.]`;
    for(const [intake,expected] of [[rerun,[request,answer,others('readme'),again]],[continued,[request,answer,others('ids')]],
      [twice,[request,answer,others('ids'),again]]] as const)
      for(const assignment of await roles(await capture(intake),intake.plan?.[0]?.key??'outcome','carried-'+intake.id))
        assert.deepEqual(assignment?.ownerRequest,expected,String(assignment?.role));
  });

  await t.test('a pasted log is cut and says so, and never hides a later correction',()=>{
    const user=(content:string)=>({role:'user' as const,content});
    const [log,last]=ownerRequest({messages:[user('x'.repeat(70_000)),user('Drop the ids.')]})!;
    assert.match(log!,/^x{64000}\n\[Crucible: the last 6000 characters of this message are left out\.\]$/);
    assert.equal(last,'Drop the ids.');
    const brief='x'.repeat(20_000)+' It also reports the line number.',replies=Array.from({length:9},()=>user('Yes, use that.'));
    assert.equal(ownerRequest({messages:[user(brief),...replies]})![0],brief,'short replies never cut a long brief');
    assert.equal(ownerRequest({messages:[user(brief),...replies,...Array.from({length:3},()=>user('x'.repeat(70_000)))]})![0],brief,'only the pasted logs are cut');
    // Both roles' inputs travel in one Temporal payload of at most 2 MiB; a Japanese character takes 3 bytes in it.
    const many=ownerRequest({messages:Array.from({length:30},()=>user('\u3042'.repeat(70_000)))})!;
    assert.equal(many.length,30);
    assert.ok(2*Buffer.byteLength(JSON.stringify(many))<1024*1024);
  });

  await t.test('a goal captured before the update, and one whose earlier goal is gone, run without them',async()=>{
    const manifest=await capture(settle());
    const {ownerRequest:_,...older}=JSON.parse(readFileSync(manifest.path,'utf8'));
    const bytes=JSON.stringify(older),path=join(root,'older-goal.json');
    writeFileSync(path,bytes);
    const dependants=await capture(settle(undefined,{continuedDependantsOf:'an-earlier-goal'}));
    for(const [index,goal] of [{path,sha256:createHash('sha256').update(bytes).digest('hex')},dependants].entries())
      for(const assignment of await roles(goal,'outcome','without-'+index))
        assert.equal(Object.hasOwn(assignment!,'ownerRequest'),false,String(assignment?.role));
  });
});
