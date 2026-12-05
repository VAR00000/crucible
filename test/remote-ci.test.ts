import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, renameSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import type {WorkflowClient} from '@temporalio/client';
import {loadProject, requiredProjectChecks} from '../src/project.ts';
import {GitDelivery} from '../src/git.ts';
import {remoteCi} from '../src/remote-ci.ts';
import {githubActionsCi} from '../src/github-actions-ci.ts';
import {ciBranch,type CiCheck,type CiReceipt,type CiRequest} from '../src/ci-check.ts';
import {FactoryStore} from '../src/store.ts';
import {openTickets,recordTicketCi} from '../src/tickets.ts';
import {captureInstructions} from '../src/engineering-skills.ts';
import {startRoutedGoal} from '../src/temporal/assignment-client.ts';
import {sourceVerificationInput} from '../src/temporal/contribution-context.ts';
import {factoryTaskQueue} from '../src/worker-queue.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

const local = {name:'unit', executable:'node', args:['--test']};
const ci:CiCheck = {kind:'ci', name:'Linux CI', provider:'github-actions', remote:'origin',
  branchPrefix:'crucible/ci', workflow:'ci.yml', timeoutMs:60_000};

function config(checks: unknown[]) {
  const repo = mkdtempSync(join(tmpdir(), 'hf-ci-config-'));
  mkdirSync(join(repo, 'project'));
  return loadProject(join(repo, 'project', 'crucible.json'), JSON.stringify({id:'target', repo:'.', target:'main', checks}));
}

test('a configured CI check is retained for delivery and excluded from executable checks', () => {
  const project = config([ci, local]);
  assert.deepEqual(project.ciChecks, [ci]);
  assert.deepEqual(requiredProjectChecks(project, false), [{...local, kind:'test'}]);
  assert.deepEqual(requiredProjectChecks(project, true), requiredProjectChecks(project, false));
});

test('a source verdict can defer observed green-run acceptance to the planned CI check',()=>{
  const acceptance='The candidate has an observed green CI run.';
  const input=sourceVerificationInput(acceptance,[],{plannedCiChecks:[ci],ciEvidenceAfterVerdict:true});
  assert.match(input,/CI evidence arrives after this verdict/);
  assert.match(input,/The Runner uses a passing run to satisfy/);
  assert.match(input,/Base the source verdict on the candidate and the check plan/);
});

test('a live 1.4.0 worker cannot admit a goal with remote CI',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-ci-admission-')),repo=join(root,'repo'),state=join(root,'factory.sqlite');
  mkdirSync(repo);
  const git=new GitDelivery();
  await git.command(repo,'init','-b','main');
  const store=new FactoryStore(state);
  t.after(()=>store.close());
  store.registerProject({...config([local,ci]),repo});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const intake=store.createIntake('target','Export reports',{brief:{outcome:'Export reports',
    acceptance:['The candidate has a green CI run'],dependencies:[]}});
  const ready=store.updateIntake(intake.id,intake.revision,{instructions:captureInstructions(root)});
  const queue=factoryTaskQueue(store.temporalRouteForIntake(intake.id)!.state);
  const address='127.0.0.1:1',namespace='default';
  store.claimRunner({address,namespace,taskQueue:queue,identity:'fixture'});
  const current=store.runnerOwner()!;
  const database=new DatabaseSync(state);
  t.after(()=>database.close());
  const replace=(protocol:number|undefined)=>database.prepare('UPDATE runner_lock SET owner=? WHERE id=1')
    .run(JSON.stringify({...current,protocol}));
  replace(104);
  assert.equal(store.runnerIsAlive(),true);
  let starts=0;
  const client={connection:{options:{address}},options:{namespace},
    start:async()=>{starts++;throw Error('fixture start');}} as unknown as WorkflowClient;
  const start=()=>startRoutedGoal(client,store,intake.id,ready.revision,queue,join(root,'goal'));
  await assert.rejects(start,/remote CI.*worker protocol/i);
  assert.equal(starts,0);
  assert.equal(store.intake(intake.id).temporalAdmission,undefined);
  replace(current.protocol);
  await assert.rejects(start,/fixture start/);
  assert.equal(starts,1);
});

test('only the exact temporary ref is pushed and cleanup preserves a ref moved by someone else',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-ci-remote-')),repo=join(root,'repo'),bare=join(root,'remote.git');
  mkdirSync(repo);mkdirSync(bare);
  const git=new GitDelivery(),localGit=(...args:string[])=>git.command(repo,...args);
  await git.command(bare,'init','--bare','-b','main');
  await localGit('init','-b','main');
  await localGit('config','user.name','CI fixture');
  await localGit('config','user.email','ci@example.invalid');
  await localGit('commit','--allow-empty','-m','base');
  const base=await localGit('rev-parse','HEAD');
  await localGit('remote','add','origin',bare);
  await localGit('push','origin',`${base}:refs/heads/main`);
  writeFileSync(join(repo,'change.txt'),'verified');
  await localGit('add','change.txt');await localGit('commit','-m','candidate');
  await localGit('tag','-a','candidate-tag','-m','candidate');
  await localGit('config','push.followTags','true');
  await localGit('config','remote.origin.mirror','true');
  const candidate=await localGit('rev-parse','HEAD');
  const request:CiRequest={check:ci,repo,target:'main',cwd:repo,candidate,base,directory:join(root,'ci'),policyHash:'policy',
    identity:'00000000-0000-4000-8000-000000000001'};
  const ref='refs/heads/'+ciBranch(ci,request.identity),signal=new AbortController().signal;
  const driver=remoteCi({repository:url=>url===bare?'fixture/repo':undefined,inspect:async()=>({status:'pending'})});
  const destination=await driver.resolve(request);
  assert.ok('url' in destination,JSON.stringify(destination));
  assert.equal(await driver.push(request,destination,signal),undefined);
  assert.equal(await driver.push(request,destination,signal),undefined);
  assert.equal(await git.command(bare,'show-ref'),`${candidate} ${ref}\n${base} refs/heads/main`);
  await git.command(bare,'update-ref',ref,base,candidate);
  assert.match((await driver.cleanup(request,destination,signal))!,/another revision/);
  assert.equal(await git.command(bare,'rev-parse',ref),base);
  await git.command(bare,'update-ref',ref,candidate,base);
  assert.equal(await driver.cleanup(request,destination,signal),undefined);
  assert.equal(await driver.cleanup(request,destination,signal),undefined);
  assert.equal(await git.command(bare,'show-ref'),`${base} refs/heads/main`);
  const state=join(root,'factory.sqlite'),store=new FactoryStore(state);
  store.close();
  const first={...request,state};
  const pending=()=>{
    const readOnly=new FactoryStore(state,{readOnly:true});
    try{return readOnly.pendingCiBranches();}
    finally{readOnly.close();}
  };
  assert.equal(await driver.push(first,destination,signal),undefined);
  const offline=join(root,'offline.git');
  renameSync(bare,offline);
  try{
    assert.match((await driver.cleanup(first,destination,signal))!,/Could not confirm removal/);
    assert.match((await driver.cleanup(first,destination,signal))!,/Could not confirm removal/);
    assert.deepEqual(pending(),[{request:first,destination}]);
  }finally{renameSync(offline,bare);}
  const retry={...first,identity:'00000000-0000-4000-8000-000000000002'};
  assert.equal(await remoteCi({repository:url=>url===bare?'fixture/repo':undefined,inspect:async()=>({status:'pending'})})
    .push(retry,destination,signal),undefined);
  assert.equal(await git.command(bare,'for-each-ref','--format=%(refname)'),
    `refs/heads/${ciBranch(ci,retry.identity)}\nrefs/heads/main`);
  assert.equal(await driver.cleanup(retry,destination,signal),undefined);
  assert.deepEqual(pending(),[]);
  const second=join(root,'second.git');
  mkdirSync(second);
  await git.command(second,'init','--bare','-b','main');
  await localGit('config','remote.origin.pushurl',bare);
  await localGit('config',`url.${second}.pushInsteadOf`,bare);
  assert.deepEqual(await driver.resolve(request),destination);
  assert.match((await driver.push(request,destination,signal))!,/Could not push/);
  assert.equal(await git.command(second,'for-each-ref'),'');
  await localGit('config','--unset',`url.${second}.pushInsteadOf`);
  await localGit('remote','set-url','--add','--push','origin',bare);
  await localGit('remote','set-url','--add','--push','origin',second);
  assert.match(JSON.stringify(await driver.resolve(request)),/exactly one push URL/);
});

for (const changed of ['remote name','push URL','branch prefix']) {
  test(`pending CI cleanup preserves the branch when the ${changed} changes`,async t=>{
    const root=mkdtempSync(join(tmpdir(),'hf-ci-cleanup-')),repo=join(root,'repo');
    const former=join(root,'former.git'),replacement=join(root,'replacement.git'),state=join(root,'factory.sqlite');
    const git=new GitDelivery(),localGit=(...args:string[])=>git.command(repo,...args);
    for (const remote of [former,replacement]) {
      mkdirSync(remote);
      await git.command(remote,'init','--bare','-b','main');
    }
    mkdirSync(repo);
    await localGit('init','-b','main');
    await localGit('config','user.name','CI fixture');
    await localGit('config','user.email','ci@example.invalid');
    await localGit('commit','--allow-empty','-m','candidate');
    await localGit('remote','add',ci.remote,former);
    const candidate=await localGit('rev-parse','HEAD');
    const first:CiRequest={check:ci,repo,target:'main',cwd:repo,candidate,base:candidate,directory:join(root,'ci'),policyHash:'policy',
      state,identity:'00000000-0000-4000-8000-000000000001'};
    const signal=new AbortController().signal;
    const driver=remoteCi({repository:url=>[former,replacement].includes(url)?'fixture/repo':undefined,inspect:async()=>({status:'pending'})});
    const destination=await driver.resolve(first);
    assert.ok('url' in destination,JSON.stringify(destination));
    assert.equal(await driver.push(first,destination,signal),undefined);
    const store=new FactoryStore(state);
    t.after(()=>store.close());
    store.rememberCiBranch({request:first,destination});

    const check={...ci};
    if(changed==='remote name'){
      check.remote='secondary';
      await localGit('remote','add',check.remote,former);
    }else if(changed==='push URL'){
      await localGit('remote','set-url','--push',ci.remote,replacement);
    }else{
      check.branchPrefix='crucible';
    }
    const next={...first,check,identity:'00000000-0000-4000-8000-000000000002'};
    const current=await driver.resolve(next);
    assert.ok('url' in current,JSON.stringify(current));
    assert.equal(await driver.push(next,current,signal),undefined);
    assert.equal(await git.command(current.url,'rev-parse',`refs/heads/${ciBranch(check,next.identity)}`),candidate);
    assert.equal(await git.command(former,'for-each-ref','--format=%(objectname)',`refs/heads/${ciBranch(ci,first.identity)}`),candidate);
    assert.deepEqual(store.pendingCiBranches(),[{request:first,destination}]);
  });
}

test('GitHub Actions matches the exact push run and retains only redacted failed-job log tails',async()=>{
  const candidate='b'.repeat(40),branch='crucible/ci/example',repository='fixture/repo',credential='fixture-ci-credential';
  const paths:string[]=[];
  const row={head_sha:candidate,head_branch:branch,event:'push',id:10,run_attempt:2,status:'completed',conclusion:'failure',
    html_url:`https://example.invalid/?access_token=${credential}`};
  const provider=githubActionsCi(async (input,init)=>{
    const url=new URL(String(input));
    paths.push(url.pathname);
    if(url.hostname==='logs.example.invalid'){
      assert.equal(new Headers(init?.headers).get('authorization'),null);
      return new Response('old noise\n'.repeat(3800)+`\nAuthorization: Bearer ${credential}\npassword=unmasked-fixture\nAssertionError: got x, expected y\n`);
    }
    assert.equal(url.hostname,'api.github.com');
    assert.equal(new Headers(init?.headers).get('authorization'),`Bearer ${credential}`);
    if(url.pathname.endsWith('/runs')){
      assert.equal(url.searchParams.get('head_sha'),candidate);
      assert.equal(url.searchParams.get('branch'),branch);
      return Response.json({workflow_runs:[{...row,head_sha:'a'.repeat(40)},{...row,head_branch:'main'},{...row,event:'pull_request'},row]});
    }
    if(url.pathname.endsWith('/jobs'))return Response.json({jobs:[{id:7,name:'Windows build',conclusion:'failure'},{id:8,name:'Lint',conclusion:'success'}]});
    if(url.pathname.endsWith('/jobs/7/logs'))return new Response(null,{status:302,headers:{location:'https://logs.example.invalid/log?signature=temporary'}});
    throw Error('Unexpected fixture request');
  },{GH_TOKEN:credential});
  assert.equal(provider.repository(['git','github.com:fixture/repo.git'].join('@')),repository);
  assert.equal(provider.repository(`https://${credential}@github.com/fixture/repo.git`),undefined);
  const response=await provider.inspect({repository,workflow:'ci.yml',candidate,branch},undefined,new AbortController().signal);
  assert.equal(response.status,'failed');
  if(response.status!=='failed')return;
  assert.equal(response.run.url,'https://github.com/fixture/repo/actions/runs/10');
  assert.deepEqual(response.jobs?.map(job=>job.name),['Windows build']);
  assert.match(response.jobs?.[0]?.tail??'',/AssertionError: got x, expected y/);
  assert.doesNotMatch(JSON.stringify(response),/fixture-ci-credential|unmasked-fixture|signature=|example\.invalid/);
  assert.ok(paths.some(path=>path.endsWith('/runs/10/attempts/2/jobs')));
});

test('an unavailable CI service returns a wait without exposing its response body',async()=>{
  const provider=githubActionsCi(async()=>new Response('private response detail',{status:429}),{});
  const response=await provider.inspect({repository:'fixture/repo',workflow:'ci.yml',candidate:'b'.repeat(40),branch:'ci/one'},
    {url:'https://github.com/fixture/repo/actions/runs/10',id:10,attempt:1},new AbortController().signal);
  assert.equal(response.status,'unavailable');
  assert.equal(response.run?.id,10);
  assert.doesNotMatch(JSON.stringify(response),/private response detail/);
});

test('GitHub Actions distinguishes a queued run from an executing run',async()=>{
  const candidate='b'.repeat(40),branch='ci/one',repository='fixture/repo';
  for(const status of ['queued','waiting','in_progress']){
    const row={head_sha:candidate,head_branch:branch,event:'push',id:10,run_attempt:1,status};
    const provider=githubActionsCi(async()=>Response.json({workflow_runs:[row]}),{});
    const result=await provider.inspect({repository,workflow:'ci.yml',candidate,branch},undefined,new AbortController().signal);
    assert.equal(result.status,'pending');
    assert.equal(result.status==='pending'&&result.queued===true,status!=='in_progress');
  }
});

test('the bound ticket retries a failed CI comment and records it only after posting',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-ci-ticket-')),{env,calls}=fakeTrackerTools(root);
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    store.registerProject({id:'target',repo:root,target:'main',checks:[],tracker:{type:'github',repo:'acme/widgets'}});
    const intake=store.createIntake('target','Export reports',{brief:{outcome:'Export reports',acceptance:['A CSV exists'],dependencies:[]}});
    await openTickets(store,intake.id,{env});
    assert.equal(store.claimTicketNotice(intake.id,'outcome','hold-1'),true);
    const identity='00000000-0000-4000-8000-000000000001',at=new Date().toISOString();
    const receipt:CiReceipt={check:ci,identity,branch:ciBranch(ci,identity),candidate:'a'.repeat(40),base:'b'.repeat(40),
      directory:join(root,'ci'),policyHash:'policy',status:'failed',conclusion:'failure',startedAt:at,completedAt:at,
      run:{url:'https://github.com/acme/widgets/actions/runs/10',id:10,attempt:1},jobs:[{name:'Windows',tail:'assertion failed'}]};
    await recordTicketCi(store,intake.id,'outcome',receipt,{env:{...env,FAKE_TRACKER_FAIL:'Temporary tracker failure'}});
    const beforePosting=store.tickets(intake.id)[0]!;
    assert.equal(beforePosting.ciEvidence?.[identity]?.commented,undefined);
    await Promise.all([recordTicketCi(store,intake.id,'outcome',receipt,{env}),recordTicketCi(store,intake.id,'outcome',receipt,{env})]);
    store.saveTicket(beforePosting);
    await recordTicketCi(store,intake.id,'outcome',receipt,{env});
    const binding=store.tickets(intake.id)[0]!;
    assert.equal(binding.ciEvidence?.[identity]?.url,receipt.run?.url);
    assert.equal(binding.answerableNotice,'hold-1');
    const comments=calls().filter(call=>call.args[1]==='comment');
    assert.equal(comments.length,2);
    assert.equal(binding.ciEvidence?.[identity]?.commented,true);
    assert.match(comments[1]!.stdin,/concluded failure[\s\S]*actions\/runs\/10[\s\S]*Failed job: Windows[\s\S]*assertion failed/);
    assert.ok(calls().every(call=>!['close','merge'].includes(call.args[1]??'')));
  }finally{store.close();}
});

test('a CI check requires explicit safe publication settings and a local check', () => {
  for (const change of [{remote:undefined}, {remote:'https://example.invalid/repo'}, {remote:'--mirror'},
    {branchPrefix:undefined}, {branchPrefix:'refs/heads/main'}, {branchPrefix:'ci/../main'}, {workflow:'../ci.yml'},
    {timeoutMs:0}, {args:['push']}]) {
    assert.throws(() => config([local, {...ci, ...change}]), /CI check/);
  }
  assert.throws(() => config([ci]), /local check/);
});
