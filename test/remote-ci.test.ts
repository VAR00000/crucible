import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import type {WorkflowClient} from '@temporalio/client';
import {loadProject, requiredProjectChecks} from '../src/project.ts';
import {GitDelivery} from '../src/git.ts';
import {remoteCi} from '../src/remote-ci.ts';
import {githubActionsCi} from '../src/github-actions-ci.ts';
import {ciBranch,type CiCheck,type CiInspection,type CiReceipt,type CiRequest} from '../src/ci-check.ts';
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
const exportSettings={repository:'fixture/public',base:'main',author:'Public CI <ci@example.invalid>'};
const exportCheck={...ci,remote:undefined,export:exportSettings};

test('an export CI check requires a complete, safe destination and author',()=>{
  assert.deepEqual(config([local,exportCheck]).ciChecks,[Object.fromEntries(Object.entries(exportCheck).filter(([,value])=>value!==undefined))]);
  for(const settings of [null,[],{}, {...exportSettings,extra:true}, {...exportSettings,repository:'https://github.com/fixture/public'},
    {...exportSettings,repository:'fixture/..'}, {...exportSettings,base:'main..hidden'}, {...exportSettings,base:'refs/heads/main'},
    {...exportSettings,author:'No email'}, {...exportSettings,author:'CI\nBot <ci@example.invalid>'}]) {
    assert.throws(()=>config([local,{...exportCheck,export:settings}]),/CI check/);
  }
});

async function exportFixture(t:TestContext,outcome:'passed'|'failed',contents='ready',factory=false,
  edit?: (repo:string)=>void,baseManifest=true,baseAllowlist?:string,editBase?: (repo:string)=>void){
  const root=mkdtempSync(join(tmpdir(),'hf-ci-export-'));
  const shutdown:(()=>Promise<void>)[]=[];
  t.after(async()=>{for(const stop of shutdown)await stop();rmSync(root,{recursive:true,force:true});});
  const repo=join(root,'source'),bare=join(root,'public.git'),stateDir=join(root,'crucible');
  for(const directory of [repo,bare,stateDir])mkdirSync(directory);
  const git=new GitDelivery(),source=(...args:string[])=>git.command(repo,...args),publicGit=(...args:string[])=>git.command(bare,...args);
  await publicGit('init','--bare','-b','main');
  const tree=await publicGit('write-tree');
  const publicBase=await publicGit('-c','user.name=Public base','-c','user.email=base@example.invalid','commit-tree',tree,'-m','Public base');
  await publicGit('update-ref','refs/heads/main',publicBase);
  await source('init','-b','main');
  await source('config','user.name','Private author');
  await source('config','user.email','private@example.invalid');
  if(baseManifest)writeFileSync(join(repo,'.publish-exclude'),'# Private inputs\ninternal/\n');
  if(baseAllowlist)writeFileSync(join(repo,'public-scan-allowlist.json'),baseAllowlist);
  editBase?.(repo);
  await source('add','-A');
  await source('commit','--allow-empty','-m','Private base');
  const base=await source('rev-parse','HEAD');
  await source('remote','add','origin',bare);
  await source('remote','set-url','--push','origin','disabled://private');
  if(factory){
    mkdirSync(join(repo,'src'));
    writeFileSync(join(repo,'src','cli.ts'),'');
    writeFileSync(join(repo,'package.json'),' {"name":"crucible"}\n');
    writeFileSync(join(stateDir,'config.json'),JSON.stringify({version:1,selfTarget:repo}));
    const saved=process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA=root;
    t.after(()=>{if(saved===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=saved;});
  }
  const denylist=join(root,'denylist.txt');
  writeFileSync(denylist,'fixture-denied-phrase\n');
  mkdirSync(join(repo,'internal'));
  writeFileSync(join(repo,'internal','secret.txt'),'fixture-denied-phrase\n');
  writeFileSync(join(repo,'public.txt'),contents);
  edit?.(repo);
  await source('add','-A');
  await source('commit','-m','fixture-denied-phrase');
  const candidate=await source('rev-parse','HEAD'),state=join(stateDir,'factory.sqlite');
  new FactoryStore(state).close();
  const request:CiRequest={check:exportCheck,repo,target:'main',cwd:repo,candidate,base,state,directory:join(root,'evidence'),
    policyHash:'policy',identity:'00000000-0000-4000-8000-000000000001'};
  const ref=`refs/heads/${ciBranch(request.check,request.identity)}`,signal=new AbortController().signal;
  const queries:string[]=[];
  const provider={repository:githubActionsCi().repository,inspect:async (query:{candidate:string}):Promise<CiInspection>=>{
    queries.push(query.candidate);
    return {status:outcome,conclusion:outcome==='passed'?'success':'failure',run:{id:1,attempt:1,url:'https://example.invalid'}};
  }};
  const createDriver=(inspect=provider.inspect)=>remoteCi({...provider,inspect},{
    exportUrl:(url:string)=>{assert.equal(url,'https://github.com/'+exportSettings.repository+'.git');return bare;},denylist,
  });
  const driver=createDriver();
  return {request,driver,createDriver,bare,denylist,publicGit,source,publicBase,ref,queries,signal,stateDir,shutdown};
}

const workflowActivities=Symbol.for('fixture.remote-ci.activities');
type WorkflowTestGlobal=typeof globalThis & {[workflowActivities]?:Record<string,unknown>};

function exportWorker({request,bare,denylist,shutdown}:Awaited<ReturnType<typeof exportFixture>>,identity=request.identity){
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {remoteCi} from ${JSON.stringify(new URL('../src/remote-ci.ts',import.meta.url).href)};
    import {githubActionsCi} from ${JSON.stringify(new URL('../src/github-actions-ci.ts',import.meta.url).href)};
    const request=${JSON.stringify({...request,identity})},signal=new AbortController().signal;
    const driver=remoteCi({...githubActionsCi(),inspect:async ()=>{
      process.send('inspecting');
      await new Promise(resolve=>process.once('message',resolve));
      return {status:'passed',conclusion:'success',run:{id:1,attempt:1,url:'https://example.invalid'}};
    }},{exportUrl:()=>${JSON.stringify(bare)},denylist:${JSON.stringify(denylist)}});
    process.send('started');
    process.send(await driver.runExport(request,Date.now()+60_000,signal));
    process.disconnect();
  `],{stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
  const exited=once(child,'close');
  shutdown.push(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited;});
  return {child,exited};
}

test('separate workers serialize exports through the CI wait and both branches are removed',{timeout:45_000},async t=>{
  const fixture=await exportFixture(t,'passed');
  const {request,publicGit,publicBase,ref}=fixture;
  const first=exportWorker(fixture);
  assert.equal((await once(first.child,'message'))[0],'started');
  assert.equal((await once(first.child,'message'))[0],'inspecting');
  const secondState=join(fixture.stateDir,'second.sqlite');
  new FactoryStore(secondState).close();
  const second=exportWorker({...fixture,request:{...request,state:secondState}},'00000000-0000-4000-8000-000000000002');
  const secondMessages:unknown[]=[];
  second.child.on('message',message=>secondMessages.push(message));
  assert.equal((await once(second.child,'message'))[0],'started');
  await new Promise(resolve=>setTimeout(resolve,5000));
  assert.equal(secondMessages.length,1,JSON.stringify(secondMessages));
  assert.equal(await publicGit('for-each-ref','--format=%(refname)','refs/heads/'+request.check.branchPrefix),ref);
  const inspecting=once(second.child,'message');
  first.child.send('continue');
  assert.deepEqual(await first.exited,[0,null]);
  assert.equal((await inspecting)[0],'inspecting');
  second.child.send('continue');
  assert.deepEqual(await second.exited,[0,null]);
  assert.equal((secondMessages[2] as {status:string}).status,'passed');
  assert.equal(await publicGit('show-ref'),`${publicBase} refs/heads/main`);
});

test('startup recovery sweeps the former destination after a worker dies and configuration changes',{timeout:45_000},async t=>{
  const fixture=await exportFixture(t,'passed');
  const {request,publicGit,publicBase,ref,signal}=fixture;
  const project={...config([local,exportCheck]),repo:request.repo};
  const initialStore=new FactoryStore(request.state!);
  try{initialStore.registerProject(project);}
  finally{initialStore.close();}
  const worker=exportWorker(fixture);
  assert.equal((await once(worker.child,'message'))[0],'started');
  assert.equal((await once(worker.child,'message'))[0],'inspecting');
  worker.child.kill();
  await worker.exited;
  assert.ok(await publicGit('rev-parse',ref));
  const replacement=join(fixture.stateDir,'replacement.git');
  mkdirSync(replacement);
  await new GitDelivery().command(replacement,'init','--bare','-b','main');
  const current={...exportCheck,branchPrefix:'crucible/replacement',export:{...exportSettings,repository:'fixture/replacement'}};
  let oldDestinationAvailable=true;
  const recovery=remoteCi(githubActionsCi(),{exportUrl:url=>{
    if(url==='https://github.com/fixture/replacement.git')return replacement;
    assert.equal(url,'https://github.com/'+exportSettings.repository+'.git');
    if(!oldDestinationAvailable)throw Error('Former destination is offline');
    return fixture.bare;
  }});
  const store=new FactoryStore(request.state!);
  try{
    store.registerProject({...project,ciChecks:[current]});
    assert.deepEqual(await recovery.inspectExports(store,false,signal),[
      `Temporary branch ${ciBranch(request.check,request.identity)} on ${exportSettings.repository} is awaiting removal.`,
    ]);
    oldDestinationAvailable=false;
    assert.deepEqual(await recovery.inspectExports(store,true,signal),[
      `Could not sweep temporary CI branches on ${exportSettings.repository}.`,
    ]);
    oldDestinationAvailable=true;
    assert.equal(await recovery.recoverExports(store,signal),undefined);
    assert.deepEqual(store.ciExportScopes(),[]);
    assert.deepEqual(await recovery.inspectExports(store,false,signal),[]);
  }finally{store.close();}
  assert.equal(await publicGit('show-ref'),`${publicBase} refs/heads/main`);
});

test('a rejected export sweeps unrecorded branches under its configured prefix',async t=>{
  const {driver,request,publicGit,publicBase,ref,signal}=await exportFixture(t,'passed','fixture-denied-phrase');
  await publicGit('update-ref',ref,publicBase);
  await publicGit('update-ref','refs/heads/unrelated',publicBase);
  const result=await driver.runExport(request,Date.now()+60_000,signal);
  assert.equal(result.conclusion,'scan_refused');
  assert.equal(await publicGit('show-ref'),`${publicBase} refs/heads/main\n${publicBase} refs/heads/unrelated`);
});

function recordReceivedUpdates(bare:string){
  const log=join(bare,'received-updates');
  writeFileSync(log,'');
  writeFileSync(join(bare,'hooks','post-receive'),'#!/bin/sh\ncat >> received-updates\n');
  return ()=>readFileSync(log,'utf8');
}

test('the pre-push sweep clears recorded current and retired scopes',async t=>{
  const {request,bare,publicGit,publicBase,ref,signal,stateDir,denylist}=await exportFixture(t,'passed');
  const oldBare=join(stateDir,'former.git');
  await publicGit('clone','--bare',bare,oldBare);
  const oldGit=(...args:string[])=>new GitDelivery().command(oldBare,...args);
  const current={repository:exportSettings.repository,branchPrefix:request.check.branchPrefix};
  const retired=[{...current,branchPrefix:'crucible/retired'},{...current,repository:'fixture/former'}];
  const staleRefs=[current,...retired].map(scope=>'refs/heads/'+scope.branchPrefix+'/leftover');
  await publicGit('update-ref',staleRefs[0]!,publicBase);
  await publicGit('update-ref',staleRefs[1]!,publicBase);
  await oldGit('update-ref',staleRefs[2]!,publicBase);
  const store=new FactoryStore(request.state!);
  try{
    for(const scope of [current,...retired])store.rememberCiExportScope(scope);
    const received=recordReceivedUpdates(bare);
    let remaining:string[]|undefined;
    const driver=remoteCi({...githubActionsCi(),inspect:async ()=>{
      remaining=await Promise.all(staleRefs.map((stale,index)=>(index===2?oldGit:publicGit)(
        'for-each-ref','--format=%(refname)',stale)));
      return {status:'passed',conclusion:'success',run:{id:1,attempt:1,url:'https://example.invalid'}};
    }},{exportUrl:url=>{
      if(url==='https://github.com/'+current.repository+'.git')return bare;
      assert.equal(url,'https://github.com/'+retired[1]!.repository+'.git');
      return oldBare;
    },denylist});
    const result=await driver.runExport(request,Date.now()+60_000,signal);
    assert.equal(result.status,'passed',result.reason??'');
    assert.ok(received().split('\n').some(line=>line.endsWith(' '+ref)),received());
    assert.deepEqual(remaining,['','','']);
    assert.deepEqual(store.ciExportScopes(),[current]);
  }finally{store.close();}
});

test('candidate additions, changes and deletions under .github are dropped from the pushed tree',async t=>{
  const {createDriver,request,publicGit,signal,ref}=await exportFixture(t,'passed','ready',false,repo=>{
    writeFileSync(join(repo,'.github','workflows','ci.yml'),'candidate workflow');
    writeFileSync(join(repo,'.github','candidate.txt'),'candidate addition');
    rmSync(join(repo,'.github','trusted.txt'));
  },true,undefined,repo=>{
    mkdirSync(join(repo,'.github','workflows'),{recursive:true});
    writeFileSync(join(repo,'.github','workflows','ci.yml'),'trusted workflow');
    writeFileSync(join(repo,'.github','trusted.txt'),'trusted file');
  });
  const driver=createDriver(async()=>{
    assert.equal(await publicGit('ls-tree','-r','--name-only',ref),'.github/trusted.txt\n.github/workflows/ci.yml\npublic.txt');
    assert.equal(await publicGit('show',ref+':.github/workflows/ci.yml'),'trusted workflow');
    return {status:'passed',conclusion:'success',run:{id:1,attempt:1,url:'https://example.invalid'}};
  });
  const result=await driver.runExport(request,Date.now()+60_000,signal);
  assert.equal(result.status,'passed',result.reason??'');
  assert.match(result.reason??'',/Candidate \.github\/ changes were dropped/);

});

for(const outcome of ['passed','failed'] as const){
  test(`export CI publishes the scanned commit and cleans up after a ${outcome} run`,async t=>{
    const {createDriver,request,source,publicGit,publicBase,ref,queries,signal,stateDir}=await exportFixture(t,outcome);
    const stale='refs/heads/'+request.check.branchPrefix+'/leftover';
    await publicGit('update-ref',stale,publicBase);
    const globals=globalThis as WorkflowTestGlobal;
    let published:string|undefined;
    const driver=createDriver(async query=>{
      published=await publicGit('rev-parse',ref);
      assert.equal(await publicGit('for-each-ref','--format=%(refname)',stale),'');
      queries.push(query.candidate);
      return {status:outcome,conclusion:outcome==='passed'?'success':'failure',run:{id:1,attempt:1,url:'https://example.invalid'}};
    });
    globals[workflowActivities]={
      runRemoteCiExport:(request:CiRequest,deadline:number)=>driver.runExport(request,deadline,signal),
      recordRemoteCi:async ()=>{},
    };
    t.after(()=>{delete globals[workflowActivities];});
    // Run the real workflow control flow without a Temporal server.
    const hook=registerHooks({resolve(specifier,context,next){
      if(specifier==='@temporalio/workflow'&&context.parentURL?.includes('/ci-workflow.ts?fixture=')){
        const source=`export const proxyActivities=()=>globalThis[Symbol.for('fixture.remote-ci.activities')];
          export const CancellationScope={nonCancellable:fn=>fn(),current:()=>({consideredCancelled:false})};
          export const isCancellation=()=>false,condition=()=>true,sleep=()=>{throw Error('Unexpected CI retry')};`;
        return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
      }
      return next(specifier,context);
    }});
    let workflow:typeof import('../src/temporal/ci-workflow.ts');
    try {workflow=await import(`../src/temporal/ci-workflow.ts?fixture=${outcome}`);}
    finally {hook.deregister();}
    const receipt=await workflow.runRemoteCheck(request,request.directory,undefined,60_000,()=>{});
    assert.equal(receipt.status,outcome);
    assert.equal(receipt.reason,undefined);
    assert.ok(published);
    assert.deepEqual(queries,[published]);
    assert.equal(await publicGit('show','-s','--format=%P%n%an <%ae>%n%cn <%ce>%n%B',published),
      `${publicBase}\n${exportSettings.author}\n${exportSettings.author}\nCI candidate ${request.candidate.slice(0,12)}`);
    assert.equal(await publicGit('ls-tree','-r','--name-only',published),'public.txt');
    assert.equal(await publicGit('show',`${published}:public.txt`),'ready');
    assert.equal(await publicGit('for-each-ref','--format=%(objectname)','refs/heads/main'),publicBase);
    await assert.rejects(publicGit('cat-file','-t',request.candidate));
    await assert.rejects(publicGit('cat-file','-t',request.base));
    assert.equal(await source('remote','get-url','--push','origin'),'disabled://private');
    assert.equal(await publicGit('show-ref'),`${publicBase} refs/heads/main`);
    const store=new FactoryStore(request.state!,{readOnly:true});
    try {assert.deepEqual(store.pendingCiBranches(),[]);} finally {store.close();}
    assert.ok(readdirSync(stateDir).every(entry=>!entry.startsWith('ci-export-')));
  });
}

test('a public scan refusal fails with a count only and publishes nothing',async t=>{
  const {driver,request,bare,publicGit,publicBase,signal,stateDir}=await exportFixture(t,'passed',`fixture-denied-phrase\nowner${'@'}private.example.com\n`);
  const received=recordReceivedUpdates(bare);
  const {conclusion,status,reason}=await driver.runExport(request,Date.now()+60_000,signal);
  assert.deepEqual({conclusion,status,reason},
    {status:'failed',conclusion:'scan_refused',reason:'public scan refused the candidate (2 hits)'});
  assert.equal(await publicGit('show-ref'),`${publicBase} refs/heads/main`);
  assert.equal(received(),'');
  assert.ok(readdirSync(stateDir).every(entry=>!entry.startsWith('ci-export-')));
});

test('a candidate can add exclusions but cannot remove a trusted base exclusion',async t=>{
  const {createDriver,request,publicGit,ref,signal}=await exportFixture(t,'passed','ready',false,repo=>{
    writeFileSync(join(repo,'.publish-exclude'),'additional.txt\n');
    writeFileSync(join(repo,'additional.txt'),'excluded by candidate');
    writeFileSync(join(repo,'internal','secret.txt'),'would pass content scanning');
  });
  const driver=createDriver(async()=>{
    assert.equal(await publicGit('ls-tree','-r','--name-only',ref),'public.txt');
    return {status:'passed',conclusion:'success',run:{id:1,attempt:1,url:'https://example.invalid'}};
  });
  const result=await driver.runExport(request,Date.now()+60_000,signal);
  assert.equal(result.status,'passed',result.reason??'');
});

test('trusted .github files obey exclusions from either manifest',async t=>{
  const {createDriver,request,publicGit,ref,signal}=await exportFixture(t,'passed','ready',false,repo=>{
    writeFileSync(join(repo,'.publish-exclude'),'.github/both.txt\n.github/candidate-only.txt\n');
  },true,undefined,repo=>{
    writeFileSync(join(repo,'.publish-exclude'),'internal/\n.github/both.txt\n.github/base-only.txt\n');
    mkdirSync(join(repo,'.github'));
    for(const name of ['both','base-only','candidate-only','public'])
      writeFileSync(join(repo,'.github',name+'.txt'),'content that would pass scanning');
  });
  let publishedTree:string|undefined;
  const driver=createDriver(async()=>{
    publishedTree=await publicGit('ls-tree','-r','--name-only',ref);
    return {status:'passed',conclusion:'success',run:{id:1,attempt:1,url:'https://example.invalid'}};
  });
  const result=await driver.runExport(request,Date.now()+60_000,signal);
  assert.equal(result.status,'passed',result.reason??'');
  assert.equal(publishedTree,'.github/public.txt\npublic.txt');
});

test('export refuses a candidate when the trusted base has no exclusion file',async t=>{
  const {driver,request,signal}=await exportFixture(t,'passed','ready',false,repo=>{
    writeFileSync(join(repo,'.publish-exclude'),'internal/\n');
  },false);
  const destination=await driver.resolve(request);
  assert.ok('url' in destination);
  assert.match((await driver.runExport(request,Date.now()+60_000,signal)).reason??'',/Could not scan/);
});

const localPath=['C:', 'Users', 'fixture-private-owner', 'notes'].join('/');
const allowlist=JSON.stringify([{path:'public.txt',pattern:'fixture-private-owner',reason:'Fixture exception'}]);

for(const trusted of [false,true])test(`export ${trusted?'honours a trusted base':'ignores a candidate'} scan exception`,async t=>{
  const {createDriver,request,publicGit,ref,signal}=await exportFixture(t,'passed',localPath,false,repo=>{
    writeFileSync(join(repo,'public-scan-allowlist.json'),trusted?'[]':allowlist);
  },true,trusted?allowlist:undefined);
  const driver=createDriver(async()=>{
    assert.equal(await publicGit('show',`${ref}:public-scan-allowlist.json`),'[]');
    return {status:'passed',conclusion:'success',run:{id:1,attempt:1,url:'https://example.invalid'}};
  });
  const result=await driver.runExport(request,Date.now()+60_000,signal);
  if(trusted)assert.equal(result.status,'passed',result.reason??'');
  else assert.deepEqual(result,{status:'failed',conclusion:'scan_refused',reason:'public scan refused the candidate (1 hits)'});
});

for(const directory of ['vendor','skills/third-party'])test(`export checks local paths in ${directory}`,async t=>{
  const {driver,request,signal}=await exportFixture(t,'passed','ready',false,repo=>{
    mkdirSync(join(repo,directory),{recursive:true});
    writeFileSync(join(repo,directory,'fixture.txt'),localPath);
  });
  const {conclusion,status,reason}=await driver.runExport(request,Date.now()+60_000,signal);
  assert.deepEqual({conclusion,status,reason},
    {status:'failed',conclusion:'scan_refused',reason:'public scan refused the candidate (1 hits)'});
});

test('only export CI resolves for the configured Factory clone',async t=>{
  const {driver,request,source,bare}=await exportFixture(t,'passed','ready',true);
  assert.ok('url' in await driver.resolve(request));
  await source('remote','set-url','--push','origin',bare);
  const refusal=remoteCi({repository:url=>url===bare?'fixture/public':undefined,inspect:async()=>({status:'pending'})});
  assert.ok('reason' in await refusal.resolve({...request,check:ci}));
  assert.ok('reason' in await driver.resolve({...request,repo:process.cwd(),cwd:process.cwd()}));
});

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
  assert.match(String(await driver.push(request,destination,signal)),/Could not push/);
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
