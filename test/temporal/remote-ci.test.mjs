import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Context} from '@temporalio/activity';
import {Client} from '@temporalio/client';
import {Worker} from '@temporalio/worker';
import {GitDelivery} from '../../src/project/git.ts';
import {remoteCi} from '../../src/checks/remote-ci.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import {executeFixtureCommand,factoryWorkflows,sharedTemporalService} from './service.mjs';

const source=`const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();`;
const git=new GitDelivery(),cases=new Map();
const ciCheck={kind:'ci',name:'Build remotely',provider:'github-actions',remote:'origin',branchPrefix:'crucible/ci',workflow:'ci.yml',timeoutMs:60_000};
const pollingTimeoutMs=4_000;
const signal=()=>Context.current().cancellationSignal;

const startTemporal=sharedTemporalService({...activities,
  executeInvocation:executeFixtureCommand,
  stopInvocation:async()=>{},
  resolveRemoteCi:request=>cases.get(request.repo).driver.resolve(request),
  pushRemoteCi:async (request,destination)=>{
    const fixture=cases.get(request.repo);
    const stages=readFileSync(fixture.order,'utf8').trim().split(/\r?\n/);
    assert.equal(stages.at(-1),'local');
    assert.equal(stages.filter(stage=>stage==='reviewed').length,0);
    fixture.pushes.push(request.candidate);
    const failure=await fixture.driver.push(request,destination,signal());
    if(fixture.mode.endsWith('deadline')&&!failure){
      // Hold the successful publication response past the polling budget.
      await delay(pollingTimeoutMs+500,undefined,{signal:signal()});
    }
    return failure;
  },
  inspectRemoteCi:(request,destination,run)=>cases.get(request.repo).driver.inspect(request,destination,run,signal()),
  removeRemoteCi:(request,destination)=>cases.get(request.repo).mode==='kept branch'?'Could not confirm removal of the temporary CI branch.':
    cases.get(request.repo).driver.cleanup(request,destination,signal()),
  runRemoteCiExport:async request=>{
    const fixture=cases.get(request.repo);
    fixture.exports.push(request);
    if(fixture.exports.length===1)return {status:'failed',conclusion:'failure',setupFailure:true,
      run:{id:201,attempt:1,url:'https://github.com/fixture/public/actions/runs/201'},
      jobs:[{name:'Windows suite',steps:['Run actions/checkout@v6'],tail:'could not lock config'},
        {name:'ci',steps:['Require each CI job to succeed'],tail:'Required CI jobs did not succeed'}]};
    fixture.retryStarted.resolve();
    await fixture.releaseRetry.promise;
    const run={id:202,attempt:1,url:'https://github.com/fixture/public/actions/runs/202'};
    return fixture.mode==='export retry succeeds'?{status:'passed',conclusion:'success',run}:
      {status:'failed',conclusion:'failure',setupFailure:true,run,
        jobs:[{name:'Windows suite',steps:['Run actions/setup-node@v6'],tail:'registry unavailable'}]};
  },
  deliverCandidate:async (owner,review,outcome,policy,verifier,...rest)=>{
    assert.deepEqual(outcome.ciChecks?.map(item=>item.status),['passed']);
    const receipt=outcome.ciChecks[0];
    assert.equal(receipt.candidate,outcome.verification.candidate);
    assert.equal(readFileSync(join(receipt.directory,'ci-evidence.json'),'utf8'),readFileSync(join(verifier.directory,`ci-${receipt.identity}.json`),'utf8'));
    const missing=await activities.deliverCandidate(owner,review,{...outcome,ciChecks:[]},policy,verifier,...rest);
    assert.match(missing.finding??'',/Required hosted CI evidence is incomplete/);
    if(receipt.initialFailure){
      const afterCiGate=await activities.deliverCandidate(owner,review,{...outcome,integrationChecks:[]},policy,verifier,...rest);
      assert.match(afterCiGate.finding??'',/Required check evidence is incomplete/);
    }
    if(cases.get(review.project.repo).mode!=='kept branch')
      assert.equal(await git.command(cases.get(review.project.repo).bare,'show-ref'),`${review.base} refs/heads/main`);
    return {status:'delivered',commit:receipt.candidate,base:receipt.base,policyHash:policy.policyHash};
  },
});

for (const mode of ['local failure','red repair','service recovery','service deadline','pipeline deadline','queued deadline','switched off','kept branch','green acceptance','cancel',
  'export retry succeeds','export retry fails']) {
  test(`hosted CI ${mode}`,{timeout:80_000},async()=>{
    const server=await startTemporal(),client=new Client({connection:server.connection, namespace: server.namespace});
    await server.run(async()=>{
      const id=randomUUID(),root=mkdtempSync(join(tmpdir(),'hf-ci-workflow-')),repo=join(root,'repo'),bare=join(root,'remote.git');
      const order=join(root,'order.txt'),pushes=[];
      mkdirSync(repo);mkdirSync(bare);
      const command=(...args)=>git.command(repo,...args);
      await git.command(bare,'init','--bare','-b','main');
      await command('init','-b','main');
      await command('config','user.name','CI fixture');
      await command('config','user.email','ci@example.invalid');
      await command('commit','--allow-empty','-m','baseline');
      await command('remote','add','origin',bare);
      await command('push','origin','HEAD:refs/heads/main');
      const base=await command('rev-parse','HEAD');
      const workspace=await git.create({repo,target:'main'},id,join(root,'work'));
      const append=label=>`fs.appendFileSync(${JSON.stringify(order)},${JSON.stringify(label+'\n')});`;
      const spec=(name,body)=>({id:id+'-'+name,cwd:workspace.path,directory:join(root,name),executable:process.execPath,args:['-e',source+body]});
      const author=spec('developer',`
        const repair=fs.existsSync('change.txt');
        if(repair){
          const evidence=fs.readFileSync(0,'utf8'),assert=require('node:assert/strict');
          assert.match(evidence,/Run npm test/);
          assert.match(evidence,/AssertionError: remote fixture/);
        }
        fs.writeFileSync('change.txt',repair?'fixed':'first');git('add','change.txt');git('commit','-m',repair?'repair':'candidate');`);
      const verifier=spec('verifier',append('reviewed')+`
        const input=fs.readFileSync(0,'utf8');
        const context=JSON.parse(input.split('Verification candidate:\\n').at(-1));
        require('node:assert/strict').equal(context.ciChecks?.[0]?.name,'Build remotely');
        const needsGreen=input.includes('Acceptance: The candidate has an observed green CI run.');
        const pass=!needsGreen||context.ciChecks[0].conclusion==='success';
        console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass,findings:pass?[]:['No green run was observed'],evidence:['Read the change']}));`);
      if(mode==='green acceptance')verifier.stdin='Acceptance: The candidate has an observed green CI run.';
      const args=['-e',source+append('local')+(mode==='local failure'?'process.exit(1);':'')];
      const exportMode=mode.startsWith('export retry');
      const configured=exportMode?{...ciCheck,export:{repository:'fixture/public',base:'main',author:'CI <ci@example.invalid>'}}:
        mode.endsWith('deadline')?{...ciCheck,timeoutMs:pollingTimeoutMs}:ciCheck;
      const project={id:'ci-fixture',repo,target:'main',maxRepairRounds:['red repair','queued deadline','pipeline deadline','export retry fails'].includes(mode)?1:0,
        checks:[{name:'Integration',kind:'test',tier:'full',executable:process.execPath,args}],ciChecks:[configured]};
      let polls=0,notify;
      const firstPoll=new Promise(resolve=>{notify=resolve;});
      const driver=remoteCi({repository:url=>url===bare?'fixture/repo':undefined,inspect:async query=>{
        assert.equal(await git.command(bare,'rev-parse','refs/heads/'+query.branch),query.candidate);
        polls++;
        const run={id:100+pushes.length,attempt:1,url:`https://github.com/fixture/repo/actions/runs/${100+pushes.length}`};
        notify();
        if(mode==='service deadline'||mode==='service recovery'&&polls===1)return {status:'unavailable',run,reason:'CI fixture service is unavailable.'};
        if(mode==='queued deadline')return {status:'pending',run,queued:true};
        if(mode==='switched off')return {status:'unavailable',switchedOff:true,reason:'The build ci.yml is switched off on GitHub.'};
        if(mode==='pipeline deadline'||mode==='cancel')return {status:'pending',run};
        if(mode==='red repair'&&pushes.length===1)return {status:'failed',run,conclusion:'failure',
          jobs:[{name:'test',steps:['Run npm test'],tail:'AssertionError: remote fixture'}]};
        return {status:'passed',run,conclusion:'success'};
      }});
      const exports=[],retryStarted=Promise.withResolvers(),releaseRetry=Promise.withResolvers();
      cases.set(repo,{bare,order,pushes,driver,exports,mode,retryStarted,releaseRetry});
      const handle=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:server.taskQueue,
        args:[author,[],{project,base,invocation:verifier,repair:true,deliver:true,livePatches:livePatchIds}]});
      if(mode==='cancel'){
        await Promise.race([firstPoll,handle.result().then(()=>{throw Error('CI wait never began');})]);
        await handle.cancel();
        await assert.rejects(handle.result(),/cancel/i);
      }else if(exportMode){
        try{
          await Promise.race([retryStarted.promise,handle.result().then(()=>{throw Error('The checkout failure did not start an automatic retry');})]);
          const history=await handle.fetchHistory();
          const schedules=history.events.flatMap(event=>event.activityTaskScheduledEventAttributes??[])
            .filter(activity=>activity.activityType?.name==='runRemoteCiExport');
          assert.equal(schedules.length,2);
          assert.equal(schedules[1].retryPolicy.maximumAttempts,1);
          await Worker.runReplayHistory(await factoryWorkflows(),history,id);
        }finally{releaseRetry.resolve();}
        const result=await handle.result();
        assert.equal(exports.length,2);
        assert.notEqual(exports[0].identity,exports[1].identity);
        assert.notEqual(exports[0].directory,exports[1].directory);
        assert.deepEqual(exports[1],{...exports[0],identity:exports[1].identity,directory:exports[1].directory});
        const [receipt]=result.ciChecks;
        assert.equal(receipt.identity,exports[1].identity);
        assert.equal(receipt.directory,exports[1].directory);
        assert.equal(receipt.branch,`${ciCheck.branchPrefix}/${exports[1].identity}`);
        assert.equal(receipt.initialFailure.run.id,201);
        assert.equal(receipt.run.id,202);
        assert.deepEqual(JSON.parse(readFileSync(join(receipt.directory,'ci-evidence.json'),'utf8')),receipt);
        if(mode==='export retry succeeds')assert.equal(result.delivery?.status,'delivered');
        else{
          assert.equal(result.repairs,0);
          assert.equal(result.verification?.checkFailure?.kind,'ci');
          assert.match(result.verification.resumeCondition,/Re-check/);
          assert.match(result.verification.findings.join('\n'),/checkout@v6[\s\S]*could not lock config[\s\S]*Failed job: ci[\s\S]*setup-node@v6[\s\S]*registry unavailable/);
        }
      }else{
        const result=await handle.result();
        if(mode==='local failure'){
          assert.equal(pushes.length,0);
          assert.equal(result.ciChecks,undefined);
        }else if(mode==='service deadline'){
          assert.equal(result.ciChecks?.[0]?.status,'unavailable');
          assert.equal(result.repairs,0);
          assert.match(result.ciChecks[0].reason,/CI fixture service is unavailable/);
        }else if(mode==='pipeline deadline'){
          assert.equal(result.ciChecks?.[0]?.conclusion,'timed_out');
          // A slow pipeline is nothing the Developer can repair, so no round is spent on it (#1242).
          assert.equal(result.ciChecks[0].status,'unavailable');
          assert.equal(result.repairs,0);
          assert.equal(result.verification?.checkFailure?.kind,'ci');
          assert.match(result.verification?.findings[0]??'',/took too long.*actions\/runs\/101 The run took longer than the 4 seconds this project allows.*timeoutMs/);
          assert.match(result.verification?.resumeCondition??'',/Re-check/);
        }else if(mode==='switched off'){
          // No build can come, so the ticket asks at once and not at the deadline.
          assert.equal(polls,1);
          assert.deepEqual([result.ciChecks?.[0]?.status,result.ciChecks?.[0]?.conclusion,result.repairs],['unavailable','switched off',0]);
          assert.match(result.verification?.findings[0]??'',/^Required CI check Build remotely: switched off\. The build ci\.yml is switched off on GitHub\.$/);
          assert.equal(result.verification?.resumeCondition,'Switch the build on, then choose Re-check.');
        }else if(mode==='queued deadline'){
          assert.equal(result.ciChecks?.[0]?.status,'unavailable');
          assert.equal(result.ciChecks?.[0]?.conclusion,'queued');
          assert.equal(result.repairs,0);
          assert.match(result.verification?.findings[0]??'',/waiting for a runner/i);
          assert.match(result.verification?.resumeCondition??'',/Re-check/);
          assert.ok(result.ciChecks?.[0]?.run?.url);
        }else{
          assert.equal(result.delivery?.status,'delivered',JSON.stringify(result.verification));
          assert.equal(pushes.length,mode==='red repair'?2:1);
          assert.equal(result.repairs,mode==='red repair'?1:0);
          if(mode==='red repair')assert.ok(result.repairHistory.attempts.some(attempt=>attempt.ciChecks?.[0]?.conclusion==='failure'));
          if(mode==='service recovery')assert.ok(polls>1);
          if(mode==='kept branch')assert.match(result.ciChecks[0].reason,/temporary branch crucible\/ci\/\S+ could not be deleted.*right to delete/);
          assert.ok(existsSync(join(result.ciChecks[0].directory,'ci-evidence.json')));
        }
      }
      const expectedReviews=['red repair','service recovery','kept branch','green acceptance','export retry succeeds'].includes(mode)?1:0;
      assert.equal(readFileSync(order,'utf8').trim().split(/\r?\n/).filter(stage=>stage==='reviewed').length,expectedReviews);
      if(mode!=='kept branch')assert.equal(await git.command(bare,'show-ref'),`${base} refs/heads/main`,mode);
    });
  });
}
