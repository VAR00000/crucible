import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {asyncLocalStorage,type Context} from '@temporalio/activity';
import {captureGoalManifest,prepareAggregateGoalReview,readAggregateGoalReview,type AggregateOutcomeEvidence} from '../experiments/temporal/goal-preparation.ts';
import {captureInstructions} from '../src/engineering-skills.ts';
import {finalReviewReport} from '../src/final-review.ts';
import {GitDelivery} from '../src/git.ts';
import {assertTemporalIssueSources,captureGithubIssue,githubIssueArgs} from '../src/issues.ts';
import {readInvocationInput} from '../src/invocation-input.ts';
import {FactoryStore} from '../src/store.ts';

test('final review captures live bound issue bodies and comments and distinguishes waits, missing verdicts and findings',async t=>{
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
  const project={id:'fixture',repo,target:'main',checks:[],holds:{ownerTimeoutHours:1/60},tracker:{type:'github' as const,repo:'acme/widgets'}};
  const goal={outcome:'Deliver the export and archive',acceptance:['Export data','Archive the result'],dependencies:[],ticket:{ref:'#14'}};
  const intake=store.createIntake(project.id,goal.outcome,{project,brief:goal});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const ready=store.updateIntake(intake.id,intake.revision,{instructions:captureInstructions(root),plan:[
    {key:'export',outcome:'Export the data',acceptance:[goal.acceptance[0]!],covers:[0],dependencies:[]},
    {key:'archive',outcome:'Archive the result',acceptance:[goal.acceptance[1]!],covers:[1],dependencies:[]},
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
    if(edition=="fail") { Console.Error.WriteLine(${JSON.stringify(join(root,'private-diagnostic.txt'))}); return 1; }
    var body=edition=="large"?new String('x',400000):edition=="oversize"?new String('x',600000):edition+" body "+number;
    Console.Write(new JavaScriptSerializer {MaxJsonLength=2000000}.Serialize(new {url,number,title="Ticket "+number,body,
      comments=new[] {new {author=new {login="owner"},body=edition+" owner action "+number}}}));
    return 0;
  }
}`);
  execFileSync(join(process.env.WINDIR!,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
    ['/nologo','/r:System.Web.Extensions.dll','/out:'+executable,script],{windowsHide:true});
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
      const source=await captureGithubIssue('https://github.com/acme/widgets/issues/8',
        'working-directory',join(root,'working-directory'),repo);
      assert.equal(source.status,'unavailable');
    } finally {
      process.chdir(previous);
      process.env.GH_EXECUTABLE=executable;
    }
  });

  const first=await prepareAggregateGoalReview(manifest,outcomes,'first',undefined,true,undefined,{});
  assert.equal(first.ownerResponseTimeoutMs,60_000);
  const sources=first.invocation.temporalIssueSources!;
  assert.equal(sources.length,3);
  assert.deepEqual(sources.map(source=>source.status),['read','read','read']);
  assertTemporalIssueSources(sources,'fixture launch');
  const snapshot=(source:typeof sources[number])=>JSON.parse(readFileSync(source.file!,'utf8'));
  assert.deepEqual(sources.map(source=>snapshot(source).body),['first body 8','first body 9','first body 14']);
  assert.deepEqual(sources.map(source=>snapshot(source).comments[0]),[8,9,14].map(number=>({author:{login:'owner'},body:`first owner action ${number}`})));
  assert.match(readInvocationInput(first.invocation)!,/ticketSource.file for the issue body, comments and their authors/);
  for(const source of sources)assert.ok(readInvocationInput(first.invocation)!.includes(JSON.stringify(source.file)));
  await t.test('the installed reader uses a neutral cwd and a scoped environment',()=>{
    const launches=[8,9,14].flatMap(number=>readFileSync(log+number,'utf8').trim().split(/\r?\n/).map(line=>line.split('|')));
    for(const [cwd,disableLookup,secret] of launches){
      assert.notEqual(cwd?.toLowerCase(),repo.toLowerCase());
      assert.equal(disableLookup,'1');
      assert.equal(secret,'');
    }
  });
  await t.test('a retained intake command uses the same reader and preserves its issue receipt',async()=>{
    const activities=await import(new URL('../experiments/temporal/activities.mjs',import.meta.url).href);
    const issue={url:sources[0]!.url,message:0},directory=join(root,'intake-source');
    let heartbeats=0;
    const context={info:{workflowType:'intakeTurnWorkflow'},cancellationSignal:new AbortController().signal,heartbeat:()=>{heartbeats++;}} as Context;
    process.env.HERDR_TEMPORAL_FACTORY_STATE=root;
    process.env.HERDR_CORE_PATH=join(root,'no-core.exe');
    const outcome=await asyncLocalStorage.run(context,()=>activities.executeInvocation({
      executable:'gh.exe',args:githubIssueArgs(issue.url),id:'retained',directory,cwd:repo,
    }));
    const retained=activities.retainIntakeIssue(issue,'retained',directory,outcome);
    assert.ok(heartbeats>0);
    assert.equal(retained.status,'read');
    assertTemporalIssueSources([retained],'fixture intake');
    assert.equal(snapshot(retained).body,'first body 8');
    const forbidden=await captureGithubIssue(issue.url,'inside-project',join(root,'inside-project'),[repo,root]);
    assert.equal(forbidden.status,'unavailable');
  });

  writeFileSync(edition,'updated');
  assert.deepEqual(await prepareAggregateGoalReview(manifest,outcomes,'first',undefined,true,undefined,{}),first);
  const refreshed=await prepareAggregateGoalReview(manifest,outcomes,'retry',undefined,true,undefined,{expectedTarget:first.target});
  assert.equal(refreshed.candidate,first.candidate);
  assert.notEqual(refreshed.fingerprint,first.fingerprint);
  assert.deepEqual(refreshed.invocation.temporalIssueSources!.map(source=>snapshot(source).body),['updated body 8','updated body 9','updated body 14']);

  const directory=first.invocation.directory;
  mkdirSync(directory);
  const reply=(value:object)=>writeFileSync(join(directory,'stdout.log'),JSON.stringify(value));
  const read=()=>readAggregateGoalReview(manifest,first,directory,'bounded');
  const waiting={kind:'external',reason:'The staging service is down.',resumeCondition:'Staging responds again.',evidence:['Connection refused']};
  reply({waiting});
  const held=await read();
  assert.ok('waiting' in held);
  assert.deepEqual(held.waiting,{...waiting,conflicts:[]});
  reply({message:'I could not produce a verdict.'});
  const malformed=await read();
  assert.deepEqual(malformed,{status:'invalid',candidate,fingerprint:first.fingerprint,directory});
  reply({candidate,pass:false,findings:['The export is missing its header.'],waiting});
  const rejected=await read();
  assert.ok('pass' in rejected && !rejected.pass);
  assert.deepEqual(finalReviewReport(rejected),{aggregate:false,aggregateFindings:['The export is missing its header.']});
  reply({candidate,pass:true,findings:[],evidence:['Observed the export'],goalEvidence:['The archive contains that export'],waiting});
  assert.equal((await read() as {pass?:boolean}).pass,true);
  reply({candidate,pass:false,findings:[],waiting});
  assert.deepEqual(await read(),{status:'invalid',candidate,fingerprint:first.fingerprint,directory});

  writeFileSync(edition,'fail');
  const failed=await prepareAggregateGoalReview(manifest,outcomes,'failed',undefined,true,undefined,{});
  const prompt=readInvocationInput(failed.invocation)!;
  assert.match(prompt,/GitHub issue could not be read/);
  assert.ok(!prompt.includes('private-diagnostic.txt'));
  assert.ok(!prompt.includes(JSON.stringify(join(root,'goal','failed','ticket-0'))));

  writeFileSync(edition,'oversize');
  const over=await captureGithubIssue(sources[0]!.url,'over',join(root,'oversize'),repo);
  assert.equal(over.status,'unavailable');
  assert.match(over.error!,/limit/i);
  writeFileSync(edition,'large');
  const large=await prepareAggregateGoalReview(manifest,outcomes,'large',undefined,true,undefined,{});
  assert.equal(large.invocation.temporalIssueSources?.length,2);
  assert.match(readInvocationInput(large.invocation)!,/capture limit/i);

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
      candidate:delivered,pass:true,findings:[],evidence:['Observed the export'],goalEvidence:['The archive contains that export'],
    }));
    const verdict=await readAggregateGoalReview(manifest,prepared,prepared.invocation.directory,'bounded');
    assert.ok('pass' in verdict && verdict.pass);
    assert.equal(await git.target(project),next);
  });

  const replacement=join(root,'replacement-gh.exe');
  copyFileSync(executable,replacement);
  process.env.GH_EXECUTABLE=replacement;
  writeFileSync(edition,'rediscovered');
  await t.test('an installed reader that cannot start is rediscovered once',async()=>{
    writeFileSync(executable,'Invalid Windows executable');
    const recovered=await captureGithubIssue(sources[0]!.url,'recovered',join(root,'recovered'),repo);
    assert.equal(recovered.status,'read');
    assert.equal(snapshot(recovered).body,'rediscovered body 8');
  });
  await t.test('a cached executable that moved is rediscovered',async()=>{
    const moved=join(root,'moved-gh.exe');
    renameSync(replacement,moved);
    rmSync(executable);
    process.env.GH_EXECUTABLE=moved;
    const recovered=await captureGithubIssue(sources[0]!.url,'moved',join(root,'moved'),repo);
    assert.equal(recovered.status,'read');
    assert.equal(snapshot(recovered).body,'rediscovered body 8');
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
