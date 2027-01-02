import './require-harness.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {CostLedger,costLedgerFile} from '../src/checks/cost-budget.ts';
import {withCiExportLock} from '../src/checks/ci-export-lock.ts';
import {auditConsistency,recoverRecordedResults} from '../src/install/consistency-audit.ts';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import type {WorkflowClient} from '@temporalio/client';
import {loadProject, requiredProjectChecks} from '../src/project/project.ts';
import {GitDelivery} from '../src/project/git.ts';
import {ciEvidenceText,pushProblem,remoteCi,type CiProvider,type CiRunQuery} from '../src/checks/remote-ci.ts';
import {githubActionsCi} from '../src/checks/github-actions-ci.ts';
import {hostedCi} from '../src/checks/hosted-ci.ts';
import {ciBranch,type CiCheck,type CiInspection,type CiReceipt,type CiRequest,type CiRun} from '../src/checks/ci-check.ts';
import {FactoryStore} from '../src/store.ts';
import {openTickets,recordTicketCi} from '../src/work/tickets.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {startRoutedGoal} from '../src/temporal/assignment-client.ts';
import {sourceVerificationInput} from '../src/temporal/contribution-context.ts';
import {factoryTaskQueue} from '../src/runtime/worker-queue.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

const local = {name:'unit', executable:'node', args:['--test']};
const ci:CiCheck = {kind:'ci', name:'Linux CI', provider:'github-actions', remote:'origin',
  branchPrefix:'crucible/ci', workflow:'ci.yml', timeoutMs:60_000};
const exportSettings={repository:'fixture/public',base:'main',author:'Public CI <ci@example.invalid>'};
const exportCheck={...ci,remote:undefined,export:exportSettings};

for(const mode of ['retry passes','retry fails','retry interrupted','retry deadline','test fails','local action fails',
  'retry after timeout','retry after timeout cancellation','intentional cancellation'] as const){
  test(`export workflow ${mode} retains actionable attempt evidence`,async t=>{
    const calls:CiRequest[]=[],receipts:CiReceipt[]=[],waits:string[]=[];
    const attemptLocations:({identity:string;directory:string}|undefined)[]=[];
    const run={id:1,attempt:1,url:'https://example.invalid/runs/1'};
    const request:CiRequest={check:exportCheck,repo:'repo',target:'main',cwd:'work',candidate:'a'.repeat(40),
      base:'b'.repeat(40),policyHash:'policy',identity:'00000000-0000-4000-8000-000000000001',directory:'evidence'};
    const globals=globalThis as WorkflowTestGlobal;
    globals[workflowActivities]={
      runRemoteCiExport:async (request:CiRequest)=>{
        calls.push(request);
        if(calls.length===1){
          const localAction=mode==='local action fails';
          const query={repository:'fixture/public',workflow:'ci.yml',candidate:request.candidate,branch:ciBranch(request.check,request.identity),
            readWorkflow:async()=>localAction?exportWorkflowFixture.replace('run: npm test','uses: ./.github/actions/test'):exportWorkflowFixture};
          const conclusion=mode==='retry after timeout'?'timed_out':
            mode==='retry after timeout cancellation'||mode==='intentional cancellation'?'cancelled':'failure';
          const firstStep=mode==='test fails'||localAction?failedStep('Run full suite shard',5):
            {...failedStep('Fetch source',2),conclusion:conclusion==='failure'?'failure':'cancelled'};
          return githubActionsCi(async input=>{
            const path=new URL(String(input)).pathname;
            if(path.endsWith('/runs'))return Response.json({workflow_runs:[{head_sha:query.candidate,head_branch:query.branch,
              event:'push',id:run.id,run_attempt:run.attempt,status:'completed',conclusion}]});
            if(path.endsWith('/jobs'))return Response.json({jobs:[{...failedSuite(firstStep),
              conclusion:mode==='retry after timeout cancellation'?'timed_out':conclusion},failedGate]});
            return path.endsWith('/jobs/7/logs')?new Response('could not lock config'):new Response(null,{status:404});
          },{}).inspect(query,undefined,new AbortController().signal);
        }
        if(mode==='retry interrupted')throw Error('Heartbeat timeout during retry');
        const retryRun={...run,id:2,url:'https://example.invalid/runs/2'};
        if(mode==='retry passes'||mode==='retry after timeout'||mode==='retry after timeout cancellation')
          return {status:'passed',conclusion:'success',run:retryRun};
        if(mode==='retry deadline')return {status:'unavailable',conclusion:'unavailable',run:retryRun,
          reason:'The public CI wait deadline expired while reading job evidence.',
          jobs:[{name:'Second suite',steps:['Fetch source'],tail:'could not lock config',
            logGap:'Log reading stopped before the end of the response.'}]};
        return {status:'failed',conclusion:'failure',run:retryRun,jobs:[{name:'Second suite',steps:['Run npm ci']}]};
      },
      recordRemoteCi:async (receipt:CiReceipt)=>{receipts.push(receipt);},
    };
    t.after(()=>{delete globals[workflowActivities];});
    const hook=registerHooks({resolve(specifier,context,next){
      if(specifier==='@temporalio/workflow'&&context.parentURL?.includes('/ci-workflow.ts?retry=')){
        return {url:'data:text/javascript,'+encodeURIComponent(`
          export const proxyActivities=options=>{
            if(options.retry.maximumAttempts!==1)throw Error('An interrupted export must not be relaunched');
            return globalThis[Symbol.for('fixture.remote-ci.activities')];
          };
          export const isCancellation=()=>false;
          export const uuid4=()=> '00000000-0000-4000-8000-000000000002';
          export const CancellationScope={}, condition=()=>true, sleep=()=>{};
        `),shortCircuit:true};
      }
      return next(specifier,context);
    }});
    let workflow:typeof import('../src/temporal/ci-workflow.ts');
    try {workflow=await import(`../src/temporal/ci-workflow.ts?retry=${encodeURIComponent(mode)}`);}
    finally {hook.deregister();}
    const receipt=await workflow.runRemoteCheck(request,'verifier',undefined,60_000,(reason,_run,attempt)=>{
      waits.push(reason);
      attemptLocations.push(attempt&&{identity:attempt.identity,directory:attempt.directory});
    });
    assert.deepEqual(receipts,[receipt]);
    const evidence=ciEvidenceText(receipt);
    // A resumed repair compares this text with what an earlier release retained, so its words stay.
    assert.match(evidence,/^(?:Automatic retry of remote|Remote) CI check /m);
    if(mode==='test fails'||mode==='local action fails'){
      assert.equal(calls.length,1);
      assert.equal(receipt.status,'failed');
      assert.match(evidence,/suite \(4\)[\s\S]*Run full suite shard[\s\S]*could not lock config/);
      return;
    }
    if(mode==='intentional cancellation'){
      assert.equal(calls.length,1);
      assert.equal(receipt.conclusion,'cancelled');
      assert.match(evidence,/concluded cancelled[\s\S]*Fetch source[\s\S]*could not lock config/);
      return;
    }
    assert.equal(calls.length,2);
    const identity='00000000-0000-4000-8000-000000000002';
    const directory=`evidence-ci-${identity}`;
    assert.deepEqual(calls[1],{...request,identity,directory});
    assert.deepEqual(attemptLocations,[undefined,{identity,directory}]);
    assert.deepEqual([receipt.identity,receipt.directory],[identity,directory]);
    assert.equal(receipt.status,mode==='retry fails'?'failed':
      mode==='retry interrupted'||mode==='retry deadline'?'unavailable':'passed');
    if(mode==='retry after timeout')assert.equal(receipt.initialFailure?.conclusion,'timed_out');
    if(mode==='retry after timeout cancellation')assert.match(receipt.initialFailure?.reason??'',/execution timeout/);
    assert.match(waits[1]??'',/retry/i);
    assert.match(evidence,/runs\/1[\s\S]*suite \(4\)[\s\S]*Fetch source[\s\S]*could not lock config/);
    if(mode==='retry fails')assert.match(evidence,/runs\/2[\s\S]*Second suite[\s\S]*Run npm ci[\s\S]*Log tail unavailable/);
    if(mode==='retry deadline')assert.match(evidence,/runs\/2[\s\S]*deadline expired[\s\S]*Second suite[\s\S]*could not lock config[\s\S]*Log reading stopped/);
  });
}

test('the spend ledger and the export lock share their folder, also one an earlier release made (#1187)',async t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-lease-folder-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const held=(env:NodeJS.ProcessEnv)=>withCiExportLock('owner/repository',env,AbortSignal.timeout(60_000),async()=>'held');
  const first=join(root,'first'),previous=process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY;
  process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY=first;
  try{new CostLedger(costLedgerFile(root)).close();}
  finally{process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY=previous;}
  assert.equal(await held({CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:first}),'held');
  const older=join(root,'older');
  mkdirSync(older,{mode:0o755});
  assert.equal(await held({CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:older}),'held');
});

test('an export CI check requires a complete, safe destination and author',()=>{
  assert.deepEqual(config([local,exportCheck]).ciChecks,[Object.fromEntries(Object.entries(exportCheck).filter(([,value])=>value!==undefined))]);
  for(const settings of [null,[],{}, {...exportSettings,extra:true}, {...exportSettings,repository:'https://github.com/fixture/public'},
    {...exportSettings,repository:'fixture/..'}, {...exportSettings,base:'main..hidden'}, {...exportSettings,base:'refs/heads/main'},
    {...exportSettings,author:'No email'}, {...exportSettings,author:'CI\nBot <ci@example.invalid>'}]) {
    assert.throws(()=>config([local,{...exportCheck,export:settings}]),/CI check/);
  }
});

async function exportFixture(t:TestContext,outcome:'passed'|'failed',contents='ready',factory=false,
  edit?: (repo:string)=>void,baseManifest=true,baseAllowlist?:string,editBase?: (repo:string)=>void,
  check:CiCheck=exportCheck){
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
  const request:CiRequest={check,repo,target:'main',cwd:repo,candidate,base,state,directory:join(root,'evidence'),
    policyHash:'policy',identity:'00000000-0000-4000-8000-000000000001'};
  const ref=`refs/heads/${ciBranch(request.check,request.identity)}`,signal=new AbortController().signal;
  const queries:string[]=[];
  const provider={repository:hostedCi().repository,inspect:async (query:CiRunQuery):Promise<CiInspection>=>{
    queries.push(query.candidate);
    return {status:outcome,conclusion:outcome==='passed'?'success':'failure',run:{id:1,attempt:1,url:'https://example.invalid'}};
  }};
  const createDriver=(inspect:CiProvider['inspect']=provider.inspect)=>remoteCi({...provider,inspect},{
    exportUrl:(url:string)=>{assert.equal(url,check.provider==='azure-pipelines'?'https://dev.azure.com/fixture/public/_git/copy':
      'https://github.com/'+exportSettings.repository+'.git');return bare;},denylist,
  });
  const driver=createDriver();
  return {request,driver,createDriver,bare,denylist,publicGit,source,publicBase,ref,queries,signal,stateDir,shutdown};
}

const workflowActivities=Symbol.for('fixture.remote-ci.activities');

test('worker restart releases a completed export stopped at its own lock release boundary',async t=>{
  const {request,driver,bare,denylist,publicBase,publicGit}=await exportFixture(t,'passed');
  const child=spawn(process.execPath,[fileURLToPath(new URL('./fixtures/ci-export-before-release.mjs',import.meta.url)),
    JSON.stringify(request),bare,denylist],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  const closed=once(child,'close');
  try{
    const observed=once(child.stdout,'data').then(([data])=>String(data).trim());
    assert.equal(await Promise.race([observed,closed]),'before-release');
    assert.equal(await publicGit('show-ref'),`${publicBase} refs/heads/main`);
  }finally{child.kill();await closed;}

  const key=createHash('sha256').update(exportSettings.repository).digest('base64url');
  const lock=new DatabaseSync(join(process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY!,`ci-export-${key}.sqlite`));
  try{lock.exec('ALTER TABLE ci_export_holder DROP COLUMN released');}
  finally{lock.close();}
  const store=new FactoryStore(request.state!);
  try{
    const findings=async()=>(await auditConsistency(store,{offline:true})).findings.map(({kind})=>kind);
    assert.deepEqual(await findings(),['lock-ended']);
    const restart=()=>recoverRecordedResults(store,{} as WorkflowClient,{address:'',namespace:'',taskQueue:''},
      AbortSignal.timeout(5_000),error=>{throw error;});
    await restart();
    await restart();
    assert.deepEqual(await findings(),[]);
  }finally{store.close();}
  assert.equal((await driver.runExport(request,Date.now()+15_000,AbortSignal.timeout(15_000))).status,'passed');
});

for(const end of ['stopped','finished'] as const)test(`a ${end} export releases its lock in the same worker`,async t=>{
  const {request,createDriver,driver,publicGit,publicBase}=await exportFixture(t,'passed');
  const controller=new AbortController();
  const entered=Promise.withResolvers<void>(), finish=Promise.withResolvers<CiInspection>();
  const first=createDriver(async ()=>{
    entered.resolve();
    return finish.promise;
  }).runExport({...request,ticket:'#30'},Date.now()+60_000,controller.signal);
  const completed=first.catch(error=>error);
  try{
    assert.equal(await Promise.race([entered.promise.then(()=>'inspecting'),completed]),'inspecting');
    if(end==='stopped')controller.abort(Error('Attempt stopped'));
    else finish.resolve({status:'passed',conclusion:'success',run:{id:1,attempt:1,url:'https://example.invalid'}});
    const key=createHash('sha256').update(exportSettings.repository).digest('base64url');
    const database=new DatabaseSync(join(process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY!,`ci-export-${key}.sqlite`),{timeout:0});
    try{
      if(end==='finished'){
        assert.equal((await completed).status,'passed');
        assert.equal(database.prepare('SELECT count(*) AS count FROM ci_export_holder').get()?.count,0);
      }
      const next=await driver.runExport({...request,identity:'00000000-0000-4000-8000-000000000002'},Date.now()+15_000,
        new AbortController().signal);
      assert.equal(next.status,'passed',next.reason??'The next export did not pass.');
      if(end==='stopped')assert.equal(await completed,controller.signal.reason);
    }finally{database.close();}
    assert.equal(await publicGit('show-ref'),`${publicBase} refs/heads/main`);
  }finally{
    finish.resolve({status:'pending'});
    controller.abort();
    await completed;
  }
});

test('a new export reclaims a holder after its monotonic lifetime and fences its finalizer',async ()=>{
  const env={CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY};
  const repository='fixture/expired', signal=AbortSignal.timeout(10_000);
  const held=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
  const first=withCiExportLock(repository,env,signal,async lock=>{
    lock.assertHeld();
    held.resolve();
    await release.promise;
    assert.throws(lock.finishAttempt,/expired or changed hands/);
  },true,undefined,{attempt:'old',ticket:'#30',lifetimeMs:1000});
  const completed=first.catch(error=>error);
  try{
    assert.equal(await Promise.race([held.promise.then(()=>'held'),completed]),'held');
    assert.equal(await withCiExportLock(repository,env,signal,async lock=>{
      release.resolve();
      await first;
      assert.equal(lock.assertHeld().attempt,'next');
      return 'acquired';
    },true,undefined,{attempt:'next',ticket:'#31',lifetimeMs:10_000}),'acquired');
  }finally{release.resolve();await completed;}
});

test('public export says when the run ended without a result and a new attempt has to start',async t=>{
  const {request,createDriver,signal}=await exportFixture(t,'passed');
  const run={id:1,attempt:1,url:'https://github.com/fixture/public/actions/runs/1'};
  const responses:CiInspection[]=[{status:'unavailable',reason:'Lost runners.',completed:true,run:{...run,github:{status:'completed',conclusion:'failure'}}},
    {status:'pending',run:{...run,attempt:2,github:{status:'in_progress'}}},{status:'passed',conclusion:'success',run:{...run,attempt:2,github:{status:'completed',conclusion:'success'}}}];
  const ended:unknown[]=[];
  const result=await createDriver(async()=>responses.shift()!).runExport(request,Date.now()+60_000,signal,(_run,stopped)=>ended.push(stopped));
  assert.equal(result.status,'passed');
  assert.deepEqual(ended,[true,false,false]);
});

test('public export forwards the provider queue and running observations',async t=>{
  const {request,createDriver,signal}=await exportFixture(t,'passed');
  const run={id:1,attempt:1,url:'https://github.com/fixture/public/actions/runs/1'};
  const statuses=[{status:'queued'},{status:'in_progress'},{status:'completed',conclusion:'success'}];
  const responses:CiInspection[]=[{status:'pending'}, {status:'pending',run:{...run,github:statuses[0]},queued:true},
    {status:'pending',run:{...run,github:statuses[1]}}, {status:'passed',conclusion:'success',run:{...run,github:statuses[2]}}];
  const driver=createDriver(async()=>responses.shift()!);
  const updates:CiRun[]=[];
  const result=await driver.runExport(request,Date.now()+60_000,signal,value=>updates.push(value));
  assert.equal(result.status,'passed');
  assert.deepEqual(updates,statuses.map(github=>({...run,github})));
});

for (const status of ['queued','in_progress']) test(`public export replaces ${status} telemetry after provider cancellation`,async t=>{
  const {request,createDriver,signal}=await exportFixture(t,'passed');
  const id=1,url='https://github.com/fixture/public/actions/runs/1';
  const responses=[{status,run_attempt:1},{status:'completed',conclusion:'cancelled',run_attempt:1}];
  const provider=githubActionsCi(async input=>{
    if(new URL(String(input)).pathname.endsWith('/jobs'))return Response.json({jobs:[]});
    const observation=responses.shift()!;
    const run={...observation,id,head_sha:exported,head_branch:ciBranch(request.check,request.identity),event:'push'};
    return Response.json(String(input).includes('/workflows/')?{workflow_runs:[run]}:run);
  },{});
  let exported:string;
  const driver=createDriver(async (query,known,cancel)=>{
    exported=query.candidate;
    return provider.inspect(query,known,cancel);
  });
  const updates:CiRun[]=[];
  const result=await driver.runExport(request,Date.now()+60_000,signal,value=>updates.push(value));
  assert.deepEqual([result.status,result.conclusion],['unavailable','cancelled']);
  assert.equal(updates[1]?.url,url);
  assert.deepEqual(updates.map(update=>[update.attempt,update.github]),[[1,{status}],[1,{status:'completed',conclusion:'cancelled'}]]);
});

type WorkflowTestGlobal=typeof globalThis & {[workflowActivities]?:Record<string,unknown>};

test('export polling retains job evidence through service errors and scopes it to the recorded attempt',async t=>{
  const {request,createDriver,signal}=await exportFixture(t,'failed');
  const run={id:10,attempt:1,url:'https://example.invalid/runs/10'};
  const firstJob={id:7,name:'suite (4)',steps:['Run npm ci'],tail:'registry unavailable'};
  const secondJob={id:8,name:'suite (5)',steps:['Run full suite shard']};
  for(const mode of ['unavailable at deadline','failed after partial job read','new attempt fails'] as const){
    const deadline=new AbortController(),timeout=AbortSignal.timeout;
    const timer=t.mock.method(AbortSignal,'timeout',(ms:number)=>ms>45_000&&ms<=60_000?deadline.signal:timeout(ms));
    try {
      let polls=0;
      const driver=createDriver(async()=>{
        switch(++polls){
          case 1:return {status:'unavailable',reason:'The run was cancelled.',run,jobs:[firstJob]};
          case 2:throw Error('Provider request failed');
          case 3:
            if(mode==='unavailable at deadline'){
              deadline.abort();
              return {status:'unavailable',reason:'GitHub Actions could not read the run (HTTP 503).',run};
            }
            if(mode==='new attempt fails')return {status:'failed',conclusion:'failure',run:{...run,attempt:2},jobs:[secondJob]};
            return {status:'failed',conclusion:'failure',reason:'GitHub Actions did not return the full job list.',
              run,jobs:[{id:firstJob.id,name:'Job 7 (name unavailable)'},secondJob]};
          default:deadline.abort();throw Error('Unexpected poll');
        }
      });
      const result=await driver.runExport(request,Date.now()+60_000,signal);
      assert.equal(polls,3);
      assert.equal(result.status,mode==='unavailable at deadline'?'unavailable':'failed');
      assert.equal(result.run?.attempt,mode==='new attempt fails'?2:1);
      assert.deepEqual(result.jobs,mode==='unavailable at deadline'?[firstJob]:
        mode==='new attempt fails'?[secondJob]:[firstJob,secondJob]);
      if(mode==='unavailable at deadline')assert.match(result.reason??'',/HTTP 503/);
    } finally {timer.mock.restore();}
  }
});

test('export CI retains a project test failure and partial logs when the deadline interrupts log downloads',async t=>{
  const {request,createDriver,signal}=await exportFixture(t,'failed','ready',false,undefined,true,undefined,repo=>{
    mkdirSync(join(repo,'.github','workflows'),{recursive:true});
    writeFileSync(join(repo,'.github','workflows','ci.yml'),exportWorkflowFixture);
  });
  const deadline=new AbortController(),timeout=AbortSignal.timeout;
  t.mock.method(AbortSignal,'timeout',(ms:number)=>ms>45_000&&ms<=60_000?deadline.signal:timeout(ms));
  const credential='fixture-deadline-secret';
  const firstLogRead=Promise.withResolvers<void>();
  const reads:string[]=[];
  const driver=createDriver(async (query,known,cancel)=>{
    const row={head_sha:query.candidate,head_branch:query.branch,event:'push',id:10,run_attempt:1,status:'completed',conclusion:'failure'};
    return githubActionsCi(async input=>{
      const url=new URL(String(input));
      if(url.pathname.endsWith('/runs'))return Response.json({workflow_runs:[row]});
      if(url.pathname.endsWith('/attempts/1/jobs'))return Response.json({jobs:[
        failedSuite(failedStep('Run full suite shard',5)),failedGate,
      ]});
      if(url.pathname.endsWith('/jobs/7/logs')){
        reads.push('logs');
        return new Response(new ReadableStream({
          start(controller){controller.enqueue(new TextEncoder().encode(`could not lock config\nBearer ${credential}`));},
          pull(controller){controller.close();firstLogRead.resolve();},
        }));
      }
      if(url.pathname.endsWith('/jobs/8/logs'))return new Response(new ReadableStream({
        start(controller){controller.enqueue(new TextEncoder().encode(
          `discard ${'x'.repeat(1600)}\nregistry unavailable\nTOKEN=${credential}\r\nincomplete ${credential.slice(0,-5)}`));},
        async pull(controller){
          await firstLogRead.promise;
          deadline.abort();
          controller.error(deadline.signal.reason);
        },
      },{highWaterMark:0}));
      throw Error('Unexpected request');
    },{GH_TOKEN:credential}).inspect({...query,readWorkflow:async (path,signal)=>{
      reads.push('exported workflow');
      return query.readWorkflow!(path,signal);
    }},known,cancel);
  });
  const result=await driver.runExport(request,Date.now()+60_000,signal);
  assert.deepEqual(reads,['exported workflow','logs']);
  assert.equal(result.status,'failed');
  assert.equal(result.conclusion,'failure');
  assert.match(result.reason??'',/deadline/i);
  assert.deepEqual(result.jobs,[
    {id:7,name:'suite (4)',steps:['Run full suite shard'],tail:'could not lock config\nBearer [credential redacted]'},
    {id:8,name:'ci',steps:['Check suite result'],tail:'registry unavailable\nTOKEN=[credential redacted]',
      logGap:'Log reading stopped before the end of the response.'},
  ]);
});

test('GitHub Actions follows a renamed repository to its address by ID and sends the token nowhere else (#1047)',async()=>{
  const candidate='b'.repeat(40),branch='ci/one',query={candidate,branch,repository:'fixture/old',workflow:'ci.yml'};
  const row={head_sha:candidate,head_branch:branch,event:'push',id:10,run_attempt:1,status:'completed',conclusion:'success'};
  const inspect=async(location:string)=>{
    const asked:string[]=[];
    const result=await githubActionsCi(async(input,options)=>{
      const url=new URL(String(input));
      asked.push(url.origin+url.pathname);
      assert.equal(new Headers(options?.headers).get('authorization'),'Bearer fixture-token');
      return url.pathname.startsWith('/repos/fixture/old/')?new Response(null,{status:301,headers:{location:location+url.search}})
        :Response.json({workflow_runs:[row]});
    },{GH_TOKEN:'fixture-token'}).inspect(query,undefined,new AbortController().signal);
    return {result,asked};
  };
  const moved=await inspect('https://api.github.com/repositories/7/actions/workflows/ci.yml/runs');
  assert.equal(moved.result.status,'passed');
  assert.deepEqual(moved.asked,['https://api.github.com/repos/fixture/old/actions/workflows/ci.yml/runs','https://api.github.com/repositories/7/actions/workflows/ci.yml/runs']);
  const elsewhere=await inspect('https://api.github.com.example.invalid/repositories/7/actions/workflows/ci.yml/runs');
  assert.equal(elsewhere.result.status,'unavailable');
  assert.equal(elsewhere.asked.length,1);
});

test('GitHub Actions retains a failed job without step details when the deadline interrupts its log request',async()=>{
  const candidate='b'.repeat(40),branch='ci/one',repository='fixture/repo';
  const deadline=new AbortController();
  const row={head_sha:candidate,head_branch:branch,event:'push',id:10,run_attempt:1,status:'completed',conclusion:'failure'};
  const result=await githubActionsCi(async input=>{
    const path=new URL(String(input)).pathname;
    if(path.endsWith('/runs'))return Response.json({workflow_runs:[row]});
    if(path.endsWith('/jobs'))return Response.json({jobs:[{id:7,name:'suite (4)',conclusion:'failure'}]});
    assert.ok(path.endsWith('/jobs/7/logs'));
    deadline.abort();
    throw deadline.signal.reason;
  },{}).inspect({candidate,branch,repository,workflow:'ci.yml',readWorkflow:async()=>exportWorkflowFixture},
    undefined,deadline.signal);
  assert.equal(result.status,'failed');
  assert.equal(result.conclusion,'failure');
  assert.match(result.reason??'',/deadline expired while reading job logs/);
  assert.deepEqual(result.jobs,[{id:7,name:'suite (4)',logGap:'Log reading stopped before a response was available.'}]);
});

test('export CI stops polling a cancelled run and retains its details',async t=>{
  const {request,createDriver,signal}=await exportFixture(t,'failed');
  const deadline=new AbortController(),timeout=AbortSignal.timeout;
  t.mock.method(AbortSignal,'timeout',(ms:number)=>ms>45_000&&ms<=60_000?deadline.signal:timeout(ms));
  let polls=0;
  const driver=createDriver(async (query,known,cancel)=>{
    if(++polls>1)deadline.abort();
    return githubActionsCi(async input=>{
      const path=new URL(String(input)).pathname;
      if(path.endsWith('/runs'))return Response.json({workflow_runs:[{head_sha:query.candidate,head_branch:query.branch,
        event:'push',id:10,run_attempt:1,status:'completed',conclusion:'cancelled'}]});
      if(path.endsWith('/jobs'))return Response.json({jobs:[failedSuite(failedStep('Fetch source',2))]});
      return new Response('actionable failure');
    },{}).inspect(query,known,cancel);
  });
  const result=await driver.runExport(request,Date.now()+60_000,signal);
  assert.equal(polls,1);
  assert.equal(result.conclusion,'cancelled');
  assert.equal(result.status,'unavailable');
  assert.deepEqual(result.jobs,[{id:7,name:'suite (4)',steps:['Fetch source'],tail:'actionable failure'}]);
});

test('export CI classifies a failure using the workflow in the actual exported tree',async t=>{
  const file=['.github','workflows','ci.yml'];
  const {request,createDriver,signal}=await exportFixture(t,'failed','ready',false,repo=>{
    writeFileSync(join(repo,...file),exportWorkflowFixture.replace('uses: actions/checkout@v6','run: npm test'));
  },true,undefined,repo=>{
    mkdirSync(join(repo,...file.slice(0,-1)),{recursive:true});
    writeFileSync(join(repo,...file),exportWorkflowFixture);
  });
  const driver=createDriver(async (query,known,cancel)=>githubActionsCi(async input=>{
    const path=new URL(String(input)).pathname;
    if(path.endsWith('/runs'))return Response.json({workflow_runs:[{head_sha:query.candidate,head_branch:query.branch,
      event:'push',id:10,run_attempt:1,status:'completed',conclusion:'failure'}]});
    if(path.endsWith('/jobs'))return Response.json({jobs:[failedSuite(failedStep('Fetch source',2)),failedGate]});
    return new Response('actionable failure');
  },{}).inspect(query,known,cancel));
  const result=await driver.runExport(request,Date.now()+60_000,signal);
  assert.equal(result.status,'failed');
  assert.equal(result.setupFailure,true);
  assert.match(result.reason??'',/Candidate \.github\/ changes were dropped/);
});

function exportWorker({request,bare,denylist,shutdown}:Awaited<ReturnType<typeof exportFixture>>,identity=request.identity){
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {remoteCi} from ${JSON.stringify(new URL('../src/checks/remote-ci.ts',import.meta.url).href)};
    import {githubActionsCi} from ${JSON.stringify(new URL('../src/checks/github-actions-ci.ts',import.meta.url).href)};
    const request=${JSON.stringify({...request,identity,ticket:identity===request.identity?'#30':'#31'})},signal=new AbortController().signal;
    const driver=remoteCi({...githubActionsCi(),inspect:async ()=>{
      process.send('inspecting');
      await new Promise(resolve=>process.once('message',resolve));
      return {status:'passed',conclusion:'success',run:{id:1,attempt:1,url:'https://example.invalid'}};
    }},{exportUrl:()=>${JSON.stringify(bare)},denylist:${JSON.stringify(denylist)}});
    process.send('started');
    let waiting;
    process.send(await driver.runExport(request,Date.now()+60_000,signal,undefined,reason=>{
      if(reason&&reason!==waiting)process.send(reason);
      waiting=reason;
    }));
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
  await t.test('a waiting export names the ticket holding the lock and when it acquired it',()=>{
    assert.equal(secondMessages.length,2,JSON.stringify(secondMessages));
    assert.match(String(secondMessages[1]),/^waiting for the export lock \(held by #30, since \d{4}-/);
  });
  await t.test('Doctor names the held lock, worker PID and age',async ()=>{
    const store=new FactoryStore(request.state!);
    try{
      assert.match((await fixture.driver.inspectExports(store,false,fixture.signal)).join(' '),
        /#30.*pid \d+.*since .*age \d+s/);
    }finally{store.close();}
  });
  assert.equal(await publicGit('for-each-ref','--format=%(refname)','refs/heads/'+request.check.branchPrefix),ref);
  const inspecting=once(second.child,'message');
  first.child.send('continue');
  assert.deepEqual(await first.exited,[0,null]);
  assert.equal((await inspecting)[0],'inspecting');
  const secondRef=`refs/heads/${ciBranch(request.check,'00000000-0000-4000-8000-000000000002')}`;
  assert.equal(await publicGit('for-each-ref','--format=%(refname)','refs/heads/'+request.check.branchPrefix),secondRef);
  second.child.send('continue');
  assert.deepEqual(await second.exited,[0,null]);
  assert.equal((secondMessages.at(-1) as {status:string}).status,'passed');
  assert.equal(await publicGit('show-ref'),`${publicBase} refs/heads/main`);
});

test('a forward wall-clock jump cannot reclaim a live export or sweep its branch',{timeout:45_000},async t=>{
  const fixture=await exportFixture(t,'passed');
  const {request,publicGit,publicBase,ref,signal}=fixture;
  const worker=exportWorker(fixture);
  assert.equal((await once(worker.child,'message'))[0],'started');
  assert.equal((await once(worker.child,'message'))[0],'inspecting');
  const store=new FactoryStore(request.state!);
  const now=Date.now;
  let notes:string[];
  let branch:string;
  try{
    Date.now=()=>now()+3_600_000;
    notes=await fixture.driver.inspectExports(store,true,signal);
    branch=await publicGit('for-each-ref','--format=%(refname)','refs/heads/'+request.check.branchPrefix);
  }finally{
    Date.now=now;
    store.close();
  }
  assert.deepEqual({held:notes.some(note=>note.includes('held by #30')),branch},{held:true,branch:ref});
  worker.child.send('continue');
  assert.deepEqual(await worker.exited,[0,null]);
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
    assert.match((await recovery.inspectExports(store,true,signal,process.env,false,{preserveEnded:true})).join(' '),
      /Public CI export lock .* held by #30/);
    assert.ok(await publicGit('rev-parse',ref),'inspection must preserve the ended holder and its branch');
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
  writeFileSync(join(bare,'hooks','post-receive'),'#!/bin/sh\ncat >> received-updates\n',{mode:0o755});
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

test('an Azure Pipelines export goes to its Azure repository with the reviewed pipeline files',async t=>{
  const check:CiCheck={...ci,provider:'azure-pipelines',workflow:'build/pipeline.yml',remote:undefined,
    export:{...exportSettings,repository:'fixture/public/copy'}};
  const {createDriver,request,publicGit,signal,ref}=await exportFixture(t,'passed','ready',false,repo=>{
    writeFileSync(join(repo,'build','pipeline.yml'),'candidate pipeline');
    writeFileSync(join(repo,'build','steps','test.yml'),'steps: []');
    writeFileSync(join(repo,'azure-pipelines-extra.yml'),'candidate addition');
    rmSync(join(repo,'.azuredevops'),{recursive:true});
  },true,undefined,repo=>{
    for(const folder of ['build','.azuredevops'])mkdirSync(join(repo,folder));
    mkdirSync(join(repo,'build','steps'));
    writeFileSync(join(repo,'build','pipeline.yml'),'steps:\n  - template: steps/test.yml # shared\n  - template: other.yml@elsewhere\n');
    writeFileSync(join(repo,'build','steps','test.yml'),"extends:\n  template: '/build/base.yml'\n");
    writeFileSync(join(repo,'build','base.yml'),'trusted base');
    writeFileSync(join(repo,'.azuredevops','steps.yml'),'trusted template');
  },check);
  const driver=createDriver(async()=>{
    assert.equal(await publicGit('ls-tree','-r','--name-only',ref),'.azuredevops/steps.yml\nbuild/base.yml\nbuild/pipeline.yml\nbuild/steps/test.yml\npublic.txt');
    assert.match(await publicGit('show',ref+':build/pipeline.yml'),/template: steps/);
    assert.match(await publicGit('show',ref+':build/steps/test.yml'),/extends/,'a template comes from the reviewed base like the file that names it');
    return {status:'passed',conclusion:'success',run:{id:1,attempt:1,url:'https://example.invalid'}};
  });
  const result=await driver.runExport(request,Date.now()+60_000,signal);
  assert.equal(result.status,'passed',result.reason??'');
  assert.match(result.reason??'',/Candidate pipeline file changes were dropped/);
});

test('an Azure export stops when the reviewed pipeline takes in a template nobody can name beforehand',async t=>{
  const check:CiCheck={...ci,provider:'azure-pipelines',workflow:'azure-pipelines.yml',remote:undefined,
    export:{...exportSettings,repository:'fixture/public/copy'}};
  const {createDriver,request,signal}=await exportFixture(t,'passed','ready',false,()=>{},true,undefined,repo=>{
    writeFileSync(join(repo,'azure-pipelines.yml'),'steps:\n  - template: ${{ parameters.steps }}\n');
  },check);
  const result=await createDriver(async()=>{throw Error('nothing may be published');}).runExport(request,Date.now()+60_000,signal);
  assert.equal(result.status,'unavailable');
  assert.match(result.reason??'',/cannot tell which template azure-pipelines\.yml takes in/);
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
          export const isCancellation=()=>false,condition=()=>true,uuid4=()=>{throw Error('Unexpected CI retry');},
            sleep=()=>{throw Error('Unexpected CI retry')};`;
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

test('a title names the public commit, and it is scanned like the files',async t=>{
  const {createDriver,request,publicGit,ref,signal}=await exportFixture(t,'passed');
  let message='';
  const driver=createDriver(async()=>{
    message=await publicGit('show','-s','--format=%B',ref);
    return {status:'passed',conclusion:'success',run:{id:1,attempt:1,url:'https://example.invalid'}};
  });
  assert.equal((await driver.runExport({...request,title:'Release 1.2.3'},Date.now()+60_000,signal)).status,'passed');
  assert.equal(message.trim(),'Release 1.2.3');
  assert.equal((await driver.runExport({...request,title:'Fix fixture-denied-phrase'},Date.now()+60_000,signal)).conclusion,'scan_refused');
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

test('a live 1.4.0 worker cannot admit a goal with hosted CI',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-ci-admission-')),repo=join(root,'repo'),state=join(root,'factory.sqlite');
  mkdirSync(repo);
  const git=new GitDelivery();
  await git.command(repo,'init','-b','main');
  const store=new FactoryStore(state);
  t.after(()=>store.close());
  store.registerProject({...config([local,ci]),repo});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const intake=store.createIntake('target','Export reports',{brief:{outcome:caseOutcome('Export reports','The candidate has a green CI run'),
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
  await assert.rejects(start,/hosted CI.*worker protocol/i);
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
  // The provider's own answer reaches the caller.
  writeFileSync(join(bare,'hooks','pre-receive'),'#!/bin/sh\necho "writes need a review" >&2\nexit 1\n',{mode:0o755});
  assert.match((await driver.push({...request,identity:'00000000-0000-4000-8000-000000000003'},destination,signal))!,
    /^GitHub refuses the push: a rule of the repository does not allow it\..*begin with crucible\/ci\/\. GitHub said: .*hook declined/);
  rmSync(join(bare,'hooks','pre-receive'));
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
    if(url.pathname.endsWith('/jobs'))return Response.json({jobs:[
      {id:7,name:'Windows build',conclusion:'failure',steps:[{name:`Run ${credential}`,number:1,conclusion:'failure'}]},
      {id:8,name:'Lint',conclusion:'success'},
      {id:9,conclusion:'failure'},
    ]});
    if(url.pathname.endsWith('/jobs/7/logs'))return new Response(null,{status:302,headers:{location:'https://logs.example.invalid/log?signature=temporary'}});
    if(url.pathname.endsWith('/jobs/9/logs'))return new Response(null,{status:404});
    throw Error('Unexpected fixture request');
  },{GH_TOKEN:credential});
  assert.equal(provider.repository(['git','github.com:fixture/repo.git'].join('@')),repository);
  assert.equal(provider.repository(`https://${credential}@github.com/fixture/repo.git`),undefined);
  const response=await provider.inspect({repository,workflow:'ci.yml',candidate,branch},undefined,new AbortController().signal);
  assert.equal(response.status,'failed');
  if(response.status!=='failed')return;
  assert.equal(response.run.url,'https://github.com/fixture/repo/actions/runs/10');
  assert.deepEqual(response.jobs?.map(job=>job.name),['Windows build','Job 9 (name unavailable)']);
  assert.deepEqual(response.jobs?.[0]?.steps,['Run [credential redacted]']);
  assert.deepEqual(response.jobs?.[1],{id:9,name:'Job 9 (name unavailable)'});
  assert.match(response.jobs?.[0]?.tail??'',/AssertionError: got x, expected y/);
  assert.ok((response.jobs?.[0]?.tail?.length??0)<=1400);
  assert.doesNotMatch(JSON.stringify(response),/fixture-ci-credential|unmasked-fixture|signature=|example\.invalid/);
  assert.ok(paths.some(path=>path.endsWith('/runs/10/attempts/2/jobs')));
});

test('GitHub Actions retains job evidence from readable pages when a later page is unavailable',async()=>{
  const candidate='b'.repeat(40),branch='ci/one',repository='fixture/repo';
  const row={head_sha:candidate,head_branch:branch,event:'push',id:10,run_attempt:1,status:'completed',conclusion:'failure'};
  const windowsJobs=Array.from({length:13},(_,index)=>({id:index+1,name:`Windows ${index+1}`,conclusion:'failure',
    steps:[{name:'Run actions/setup-node@v6',number:1,conclusion:'failure'}]}));
  const provider=githubActionsCi(async input=>{
    const url=new URL(String(input));
    if(url.pathname.endsWith('/runs'))return Response.json({workflow_runs:[row]});
    if(url.searchParams.get('page')==='1')return Response.json({jobs:[
      ...windowsJobs,...Array.from({length:87},(_,index)=>({id:index+14,conclusion:'success'})),
    ]});
    if(url.searchParams.get('page')==='2')return new Response(null,{status:503});
    return new Response('registry unavailable');
  },{});
  const result=await provider.inspect({candidate,branch,repository,workflow:'ci.yml'},undefined,new AbortController().signal);
  assert.equal(result.status,'failed');
  if(result.status!=='failed')return;
  assert.match(result.reason??'',/did not return the full job list/);
  assert.deepEqual(result.jobs,windowsJobs.map(({id,name})=>({id,name,steps:['Run actions/setup-node@v6'],tail:'registry unavailable'})));
  assert.equal('setupFailure' in result,false);
});

const exportWorkflowFixture=`jobs:
  suite:
    strategy:
      matrix:
        shard: [4, 5]
    steps:
      - name: Fetch source
        uses: actions/checkout@v6
      - uses: actions/setup-node@v6
      - run: npm ci
      - name: Run full suite shard
        run: npm test
      - uses: actions/upload-artifact@v4
      - name: Post misleading label
        run: exit 1
  ci:
    needs: [suite]
    steps:
      - name: Check suite result
        run: exit 1
`;
const failedStep=(name:string,number:number)=>({name,number,conclusion:'failure'});
const failedSuite=(...steps:ReturnType<typeof failedStep>[])=>({id:7,name:'suite (4)',conclusion:'failure',steps});
const failedGate={id:8,name:'ci',conclusion:'failure',steps:[failedStep('Check suite result',2)]};

test('GitHub Actions classifies the first failure in each non-aggregate job from workflow step kinds',async t=>{
  const candidate='b'.repeat(40),branch='ci/one',repository='fixture/repo';
  const row={head_sha:candidate,head_branch:branch,event:'push',id:10,run_attempt:1,status:'completed',conclusion:'failure',
    path:'.github/workflows/ci.yml'};
  const checkout=failedSuite(failedStep('Fetch source',2));
  for(const {name,jobs,retry,source=exportWorkflowFixture,gap=false} of [
    {name:'checkout and the derived gate',jobs:[checkout,failedGate],retry:true},
    {name:'runner setup',jobs:[failedSuite(failedStep('Set up job',1))],retry:true},
    {name:'unnamed action',jobs:[failedSuite(failedStep('Run actions/setup-node@v6',3))],retry:true},
    {name:'post action',jobs:[failedSuite(failedStep('Post Fetch source',11))],retry:true},
    {name:'artifact action',jobs:[failedSuite(failedStep('Run actions/upload-artifact@v4',6))],retry:true},
    {name:'external action with an explicit name',jobs:[checkout,failedGate],retry:true,
      source:exportWorkflowFixture.replace('uses: actions/checkout@v6','uses: fixture-org/setup@v1')},
    {name:'matrix-expanded action label',jobs:[failedSuite(failedStep('Upload shard 4',6))],retry:true,
      source:exportWorkflowFixture.replace('- uses: actions/upload-artifact','- name: Upload shard ${{ matrix.shard }}\n        uses: actions/upload-artifact')},
    {name:'first action failure before a later script failure',jobs:[failedSuite(failedStep('Run npm ci',4),failedStep('Fetch source',2))],retry:true},
    {name:'project install',jobs:[failedSuite(failedStep('Run npm ci',4)),failedGate],retry:false},
    {name:'script labelled Post',jobs:[failedSuite(failedStep('Post misleading label',7))],retry:false},
    {name:'same label declared as a script',jobs:[checkout,failedGate],retry:false,
      source:exportWorkflowFixture.replace('uses: actions/checkout@v6','run: npm test')},
    {name:'duplicate name shared by a successful action and a failed script',jobs:[failedSuite(
      {...failedStep('Fetch source',2),conclusion:'success'},failedStep('Fetch source',5))],retry:false,
      source:exportWorkflowFixture.replace('name: Run full suite shard','name: Fetch source')},
    {name:'mixed action and test jobs',jobs:[checkout,{...failedSuite(failedStep('Run full suite shard',5)),id:9,name:'suite (5)'},failedGate],retry:false},
    {name:'aggregate alone',jobs:[failedGate],retry:false},
    {name:'missing step details',jobs:[checkout,{id:9,name:'suite (5)',conclusion:'failure'}],retry:false,gap:true},
    {name:'unavailable workflow',jobs:[checkout,failedGate],retry:false,source:'not a workflow',gap:true},
  ]){
    await t.test(name,async()=>{
      const readWorkflow=async(path:string)=>{assert.equal(path,row.path);return source;};
      const result=await githubActionsCi(async input=>{
        const path=new URL(String(input)).pathname;
        if(path.endsWith('/runs'))return Response.json({workflow_runs:[row]});
        if(path.endsWith('/jobs'))return Response.json({jobs});
        return new Response('actionable failure');
      },{}).inspect({candidate,branch,repository,workflow:'12345',readWorkflow},undefined,new AbortController().signal);
      assert.equal(result.status,'failed');
      if(result.status!=='failed')return;
      assert.equal(result.setupFailure===true,retry);
      assert.equal(!!result.reason,gap);
      assert.deepEqual(result.jobs?.map(job=>job.name),jobs.map(job=>job.name));
      assert.ok(result.jobs?.every(job=>job.tail==='actionable failure'));
      const observed=jobs[0]?.steps?.filter(step=>step.conclusion==='failure').sort((a,b)=>a.number-b.number);
      assert.deepEqual(result.jobs?.[0]?.steps,observed?.map(step=>step.name));
    });
  }
});

test('GitHub Actions distinguishes export timeouts from intentional cancellations',async t=>{
  const candidate='b'.repeat(40),branch='ci/one',repository='fixture/repo';
  const readWorkflow=async()=>exportWorkflowFixture;
  for(const entry of [
    {name:'failed run with an interrupted checkout',conclusion:'failure',step:'Fetch source',retry:true},
    {name:'timed-out checkout',conclusion:'timed_out',step:'Fetch source',retry:true},
    {name:'timed-out project command',conclusion:'timed_out',step:'Run npm ci',retry:false},
    {name:'cancelled run with a timed-out job',conclusion:'cancelled',step:'Fetch source',timeout:'job',retry:true},
    {name:'cancelled checkout with a timed-out step',conclusion:'cancelled',step:'Fetch source',timeout:'step',retry:true},
    {name:'cancelled project command with a timed-out step',conclusion:'cancelled',step:'Run npm ci',timeout:'step',retry:false},
    {name:'cancelled checkout with timeout text outside jobs metadata',conclusion:'cancelled',step:'Fetch source',retry:false},
    {name:'intentional cancellation after a checkout failure',conclusion:'cancelled',step:'Fetch source',alreadyFailed:true,retry:false},
  ]){
    await t.test(entry.name,async()=>{
      const {conclusion,step,timeout,alreadyFailed,retry}=entry;
      const requests:string[]=[];
      const row={head_sha:candidate,head_branch:branch,event:'push',id:10,run_attempt:2,status:'completed',conclusion};
      const suite={...failedSuite({name:step,number:2,conclusion:alreadyFailed?'failure':timeout==='step'?'timed_out':'cancelled'}),
        conclusion:alreadyFailed?'failure':timeout==='job'?'timed_out':'cancelled',
        check_run_url:'https://api.github.com/repos/Fixture/Repo/check-runs/7'};
      const result=await githubActionsCi(async input=>{
        const path=new URL(String(input)).pathname;
        requests.push(path);
        if(path.endsWith('/runs'))return Response.json({workflow_runs:[row]});
        if(path.endsWith('/jobs'))return Response.json({jobs:[suite]});
        if(path.endsWith('/check-runs/7/annotations'))return Response.json([{
          path:'.github',annotation_level:'failure',
          message:'The job running on runner GitHub Actions 1 has exceeded the maximum execution time of 360 minutes.',
        }]);
        if(path.endsWith('/logs'))return new Response('The job exceeded the maximum execution time.\n');
        assert.fail(path);
      },{}).inspect({candidate,branch,repository,workflow:'ci.yml',readWorkflow},undefined,new AbortController().signal);
      assert.equal(result.status,conclusion!=='cancelled'||timeout?'failed':'unavailable');
      assert.ok('conclusion' in result);
      assert.equal(result.conclusion,conclusion);
      assert.equal('setupFailure' in result&&result.setupFailure===true,retry);
      assert.deepEqual(result.jobs?.[0],{id:7,name:'suite (4)',steps:[step],tail:'The job exceeded the maximum execution time.'});
      if(conclusion==='cancelled')assert.match(result.reason??'',timeout?/execution timeout/i:/cancelled/i);
      assert.equal(requests.some(path=>path.includes('/check-runs/')),false);
    });
  }
});

test('GitHub Actions includes readable failed jobs when the run was cancelled',async()=>{
  const candidate='b'.repeat(40),branch='ci/one',repository='fixture/repo',credential='fixture-ci-secret';
  const row={head_sha:candidate,head_branch:branch,event:'push',id:10,run_attempt:2,status:'completed',conclusion:'cancelled'};
  for(const jobsAvailable of [true,false]){
    const result=await githubActionsCi(async input=>{
      const path=new URL(String(input)).pathname;
      if(path.endsWith('/runs'))return Response.json({workflow_runs:[row]});
      if(path.endsWith('/attempts/2/jobs'))return jobsAvailable?Response.json({jobs:[
        {id:7,name:'suite (4)',conclusion:'failure',steps:[{name:'Run npm ci',number:3,conclusion:'failure'}]},
        {id:8,name:'suite (5)',conclusion:'cancelled',steps:[]},
      ]}):new Response(null,{status:503});
      if(path.endsWith('/jobs/7/logs'))return new Response(`registry unavailable\nBearer ${credential}`);
      return new Response(null,{status:404});
    },{GH_TOKEN:credential}).inspect({candidate,branch,repository,workflow:'ci.yml'},undefined,new AbortController().signal);
    assert.equal(result.status,'unavailable');
    assert.equal(result.run?.attempt,2);
    assert.ok(!('setupFailure' in result));
    if(result.status!=='unavailable')continue;
    if(jobsAvailable){
      assert.deepEqual(result.jobs?.map(({name,steps,tail})=>({name,steps,tail})),[
        {name:'suite (4)',steps:['Run npm ci'],tail:'registry unavailable\nBearer [credential redacted]'},
        {name:'suite (5)',steps:undefined,tail:undefined},
      ]);
    }else{
      assert.match(result.reason,/did not return the full job list/);
    }
  }
});

test('an unavailable CI service returns a wait without exposing its response body',async()=>{
  const provider=githubActionsCi(async()=>new Response('private response detail',{status:429}),{});
  const response=await provider.inspect({repository:'fixture/repo',workflow:'ci.yml',candidate:'b'.repeat(40),branch:'ci/one'},
    {url:'https://github.com/fixture/repo/actions/runs/10',id:10,attempt:1},new AbortController().signal);
  assert.equal(response.status,'unavailable');
  assert.equal(response.run?.id,10);
  assert.equal(response.status==='unavailable'&&response.completed,undefined);
  assert.doesNotMatch(JSON.stringify(response),/private response detail/);
});

test('a refused push says who refuses it, why and what to do, and an unreachable host is a wait',()=>{
  const github={repository:'acme/widgets'},azure={repository:'acme/My%20shop/web'},token='ghp_'+'a1B2'.repeat(9);
  const said=(stderr:string,destination=github)=>pushProblem(Object.assign(Error('Command failed: git push'),{stderr}),destination,'crucible/ci');
  assert.equal(said(`remote: Permission to acme/widgets.git denied to builder.\nfatal: unable to access 'https://builder:${token}@github.com/acme/widgets.git/': The requested URL returned error: 403\n`),
    'GitHub refuses the push: the account that Crucible pushes with may not write to acme/widgets. Give that account the right to write there. GitHub said: Permission to acme/widgets.git denied to builder.');
  const addressed=said(`fatal: unable to access 'https://builder:${token}@github.com/acme/widgets.git/': The requested URL returned error: 403\n`);
  assert.match(addressed,/^GitHub refuses the push: the account/);
  assert.ok(!addressed.includes(token),addressed);
  assert.match(said("remote: TF401027: You need the Git 'CreateBranch' permission to perform this action.\n",azure),
    /^Azure DevOps refuses the push: the account that Crucible pushes with may not write to acme\/My shop\/web\..* said: TF401027/);
  for(const [text,destination,service] of [["fatal: could not read Username for 'https://github.com': terminal prompts disabled",github,'GitHub'],
    ["fatal: Authentication failed for 'https://dev.azure.com/acme/My%20shop/_git/web/'",azure,'Azure DevOps'],[['git','github.com: Permission denied (publickey).'].join('@'),github,'GitHub']] as const)
    assert.match(said(text,destination),new RegExp('^'+service+' refuses the push: the Git sign-in on the computer that runs Crucible is missing or no longer valid\\. Sign in'));
  assert.match(said('remote: error: GH013: Repository rule violations found for refs/heads/crucible/ci/1.'),/^GitHub refuses the push: a rule of the repository does not allow it.*begin with crucible\/ci\//);
  for(const text of ["fatal: unable to access 'https://github.com/acme/widgets.git/': Could not resolve host: github.com",
    "fatal: unable to access 'https://github.com/acme/widgets.git/': Failed to connect to github.com port 443 after 21 ms: Couldn't connect to server",
    "fatal: unable to access 'https://github.com/acme/widgets.git/': Received HTTP code 403 from proxy after CONNECT",
    "fatal: unable to access 'https://github.com/acme/widgets.git/': The requested URL returned error: 503"])
    assert.equal(said(text),"Can't push to GitHub, because it can't be reached.",text);
  assert.equal(pushProblem({killed:true},azure,'ci'),"Can't push to Azure DevOps, because it can't be reached.");
  assert.match(pushProblem({stderr:'remote: Permission to acme/timeout.git denied to builder.'},{repository:'acme/timeout'},'ci'),/^GitHub refuses/);
  assert.match(said('error: something else'),/^Could not push .* Git said: something else$/);
});

test('GitHub Actions says that the workflow is switched off when the push starts no run',async()=>{
  const paths:string[]=[];
  const inspect=(state:string|undefined)=>githubActionsCi(async input=>{
    const path=new URL(String(input)).pathname;
    paths.push(path);
    if(path.endsWith('/runs'))return Response.json({total_count:0,workflow_runs:[]});
    return state?Response.json({name:'Build',path:'.github/workflows/build.yml',state}):new Response(null,{status:502});
  },{}).inspect({repository:'acme/widgets',workflow:'build.yml',candidate:'b'.repeat(40),branch:'ci/one'},undefined,new AbortController().signal);
  for(const state of ['disabled_manually','disabled_inactivity'])assert.deepEqual(await inspect(state),{status:'unavailable',switchedOff:true,
    reason:'The build build.yml is switched off on GitHub. Switch it on (https://github.com/acme/widgets/actions/workflows/build.yml), then choose Re-check.'});
  assert.equal(paths[1],'/repos/acme/widgets/actions/workflows/build.yml');
  for(const state of ['active',undefined])assert.deepEqual(await inspect(state),{status:'pending'},'the wait goes on');
});

test('GitHub Actions distinguishes a queued run from an executing run',async()=>{
  const candidate='b'.repeat(40),branch='ci/one',repository='fixture/repo';
  for(const status of ['queued','waiting','requested','in_progress']){
    const row={head_sha:candidate,head_branch:branch,event:'push',id:10,run_attempt:1,status};
    const provider=githubActionsCi(async()=>Response.json({workflow_runs:[row]}),{});
    const result=await provider.inspect({repository,workflow:'ci.yml',candidate,branch},undefined,new AbortController().signal);
    assert.equal(result.status,'pending');
    assert.deepEqual(result.run?.github,{status});
  }
});

test('a queued GitHub run names its labels when no runner with them is online, and says nothing it cannot know (#1272)',async()=>{
  const candidate='b'.repeat(40),branch='ci/one',repository='fixture/repo';
  const see=async(jobs:object[],runners:object[]|undefined,{owner='User',token='t',attempt=1,known}:{owner?:string;token?:string;attempt?:number;
    known?:Parameters<ReturnType<typeof githubActionsCi>['inspect']>[1]}={})=>{
    const paths:string[]=[],row={head_sha:candidate,head_branch:branch,event:'push',id:10,run_attempt:attempt,status:'queued',repository:{owner:{type:owner}}};
    const provider=githubActionsCi(async input=>{
      const path=new URL(String(input)).pathname;paths.push(path);
      if(path.endsWith('/jobs'))return Response.json({total_count:jobs.length,jobs});
      if(path.endsWith('/runners'))return runners?Response.json({total_count:runners.length,runners}):new Response(null,{status:403});
      return Response.json(known?row:{workflow_runs:[row]});
    },{GH_TOKEN:token});
    const inspect=()=>provider.inspect({repository,workflow:'ci.yml',candidate,branch},known,new AbortController().signal);
    return {found:await inspect(),inspect,paths};
  };
  const job={status:'queued',labels:['self-hosted','Build']},runner=(status:string,...labels:string[])=>({status,labels:labels.map(name=>({name}))});
  const off=[runner('offline','self-hosted','build'),runner('online','self-hosted','other')];
  const {found,inspect,paths}=await see([job],off),noMachine=found.run?.github?.noMachine;
  assert.deepEqual([noMachine?.pool,noMachine?.labels,Number.isFinite(Date.parse(noMachine?.since??''))],['self-hosted, Build',true,true]);
  const asked=paths.length;
  await inspect();
  assert.equal(paths.length,asked+1,'a long wait does not ask for the runners each time');
  const none=async(...args:Parameters<typeof see>)=>(await see(...args)).found.run?.github?.noMachine;
  assert.equal(await none([job],[...off,runner('online','self-hosted','build')]),undefined);
  assert.equal(await none([job],undefined),undefined,'the token may not read the runners');
  assert.equal(await none([job],[]),undefined,'nobody knows a runner with these labels');
  assert.equal(await none([job],off,{owner:'Organization'}),undefined,'the organization can have more runners');
  assert.equal(await none([{status:'queued',labels:['ubuntu-latest']}],off),undefined);
  const known={id:10,attempt:1,url:'u',github:{status:'queued',noMachine:{pool:'self-hosted, Build',labels:true as const,since:'2026-12-25T13:00:00.000Z'}}};
  assert.deepEqual(await none([job],off,{known}),known.github.noMachine,'it keeps since when');
  assert.deepEqual(await none([job],undefined,{known}),known.github.noMachine,'a missing answer changes nothing');
  assert.equal(await none([job],[],{known}),undefined,'the runner was removed');
  assert.equal(await none([job],undefined,{known,attempt:2}),undefined,'a new attempt starts anew');
  assert.equal((await see([job],off,{token:''})).paths.length,1,'without a token nothing more is asked');
});

test('a GitHub run counts as queued while every job of it still waits',async()=>{
  const candidate='b'.repeat(40),branch='ci/one',repository='fixture/repo';
  const row={head_sha:candidate,head_branch:branch,event:'push',id:10,run_attempt:1,status:'in_progress',run_started_at:'2026-12-25T13:17:28Z'};
  const see=async(jobs:object[]|undefined,known?:Parameters<ReturnType<typeof githubActionsCi>['inspect']>[1])=>{
    const paths:string[]=[];
    const found=await githubActionsCi(async input=>{
      const path=new URL(String(input)).pathname;paths.push(path);
      return path.endsWith('/jobs')?jobs?Response.json({total_count:jobs.length,jobs}):new Response(null,{status:502}):Response.json(known?row:{workflow_runs:[row]});
    },{}).inspect({repository,workflow:'ci.yml',candidate,branch},known,new AbortController().signal);
    return {found,paths};
  };
  const {found}=await see([{status:'completed',conclusion:'skipped'},{status:'queued'},{status:'waiting'}]);
  assert.ok(found.status==='pending'&&found.queued);
  assert.deepEqual(found.run?.github,{status:'queued'});
  for(const jobs of [[{status:'in_progress'},{status:'queued'}],[{status:'completed',conclusion:'success'},{status:'queued'}],[],undefined]){
    const {found:runs}=await see(jobs,found.run);
    assert.equal(runs.run?.github?.status,'in_progress');
    assert.equal((await see([{status:'queued'}],runs.run)).paths.length,1,'once it runs, its jobs are not asked for again');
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
    const jobs=[{name:'Windows',steps:['Run npm test'],tail:'assertion failed'}];
    const receipt:CiReceipt={check:ci,identity,branch:ciBranch(ci,identity),candidate:'a'.repeat(40),base:'b'.repeat(40),
      directory:join(root,'ci'),policyHash:'policy',status:'failed',conclusion:'failure',startedAt:at,completedAt:at,
      run:{url:'https://github.com/acme/widgets/actions/runs/10',id:10,attempt:1},jobs};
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
    assert.match(comments[1]!.stdin,/concluded failure[\s\S]*actions\/runs\/10[\s\S]*Failed job: Windows[\s\S]*Run npm test[\s\S]*assertion failed/);
    assert.ok(calls().every(call=>!['close','merge'].includes(call.args[1]??'')));
  }finally{store.close();}
});

test('a CI result that the tracker took is commented once, although Crucible could not note it (#1219)',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-ci-once-')),{env,calls}=fakeTrackerTools(root);
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  store.registerProject({id:'target',repo:root,target:'main',checks:[],tracker:{type:'github',repo:'acme/widgets'}});
  const intake=store.createIntake('target','Export reports',{brief:{outcome:'Export reports',acceptance:['A CSV exists'],dependencies:[]}});
  await openTickets(store,intake.id,{env});
  const receipt=(identity:string):CiReceipt=>({check:ci,identity,branch:ciBranch(ci,identity),candidate:'a'.repeat(40),base:'b'.repeat(40),
    directory:join(root,'ci'),policyHash:'policy',status:'passed',conclusion:'success',startedAt:new Date().toISOString(),completedAt:new Date().toISOString()});
  const mark=store.markTicketCiCommented.bind(store);
  const [first,second]=['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002'];
  store.markTicketCiCommented=()=>{throw Error('database is locked');};
  assert.equal(await recordTicketCi(store,intake.id,'outcome',receipt(first!),{env}),false);
  store.markTicketCiCommented=mark;
  assert.equal(await recordTicketCi(store,intake.id,'outcome',receipt(first!),{env}),true);
  const comments=()=>calls().filter(call=>call.args[1]==='comment').length;
  assert.equal(comments(),1);
  assert.equal(store.tickets(intake.id)[0]!.ciEvidence?.[first!]?.commented,true);
  // Another run of the same check is another result.
  assert.equal(await recordTicketCi(store,intake.id,'outcome',receipt(second!),{env}),true);
  assert.equal(comments(),2);
});

test('a CI check requires explicit safe publication settings and a local check', () => {
  for (const change of [{remote:undefined}, {remote:'https://example.invalid/repo'}, {remote:'--mirror'},
    {branchPrefix:undefined}, {branchPrefix:'refs/heads/main'}, {branchPrefix:'ci/../main'}, {workflow:'../ci.yml'},
    {timeoutMs:0}, {args:['push']}]) {
    assert.throws(() => config([local, {...ci, ...change}]), /CI check/);
  }
  assert.throws(() => config([ci]), /local check/);
});

test('a hosted check hands on what its build is doing as a state, beside the words',async t=>{
  const globals=globalThis as unknown as Record<symbol,unknown>,key=Symbol.for('fixture.remote-ci.activities');
  const run={id:1,attempt:1,url:'https://github.com/example/public/actions/runs/1'};
  const answers:CiInspection[]=[{status:'pending'},{status:'pending',run,queued:true},{status:'pending',run},
    {status:'unavailable',completed:true,reason:'The run was cancelled.',run},{status:'unavailable',reason:'The CI service did not respond.'},{status:'passed',conclusion:'success',run}];
  globals[key]={resolveRemoteCi:async()=>({url:'x',repository:'example/public'}),pushRemoteCi:async()=>undefined,
    inspectRemoteCi:async()=>answers.shift(),removeRemoteCi:async()=>undefined,recordRemoteCi:async()=>{}};
  t.after(()=>{delete globals[key];});
  const hook=registerHooks({resolve(specifier,context,next){
    if(!/workflow$|retired-patches/.test(specifier)||!context.parentURL?.includes('/ci-workflow.ts?states'))return next(specifier,context);
    return {url:'data:text/javascript,'+encodeURIComponent(`export const proxyActivities=()=>globalThis[Symbol.for('fixture.remote-ci.activities')];
      export const CancellationScope={nonCancellable:fn=>fn(),current:()=>({consideredCancelled:false})};
      export const isCancellation=()=>false,condition=()=>true,uuid4=()=>'',sleep=async()=>{},retiredPatch=()=>true;`),shortCircuit:true};
  }});
  let workflow:typeof import('../src/temporal/ci-workflow.ts');
  try{workflow=await import('../src/temporal/ci-workflow.ts?states' as string);}
  finally{hook.deregister();}
  const states:unknown[]=[];
  await workflow.runRemoteCheck({check:{kind:'ci',name:'full',provider:'github-actions',remote:'origin',branchPrefix:'ci',workflow:'ci.yml'},candidate:'a'.repeat(40),base:'b'.repeat(40),
    policyHash:'p',directory:'d',identity:'i',repo:'r',target:'main',cwd:'r'},'verifier',undefined,60_000,(_reason,_run,_attempt,state)=>states.push(state));
  assert.deepEqual(states,['starting','pushed','queued','running','ended',undefined]);
});
