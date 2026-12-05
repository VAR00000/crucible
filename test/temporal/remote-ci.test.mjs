import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Context} from '@temporalio/activity';
import {Client} from '@temporalio/client';
import {GitDelivery} from '../../src/git.ts';
import {remoteCi} from '../../src/remote-ci.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {executeFixtureCommand,sharedTemporalService} from './service.mjs';

const source=`const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();`;
const git=new GitDelivery(),cases=new Map();
const ciCheck={kind:'ci',name:'Build remotely',provider:'github-actions',remote:'origin',branchPrefix:'crucible/ci',workflow:'ci.yml',timeoutMs:4000};
const signal=()=>Context.current().cancellationSignal;

const startTemporal=sharedTemporalService({...activities,
  executeInvocation:executeFixtureCommand,
  stopInvocation:async()=>{},
  resolveRemoteCi:request=>cases.get(request.repo).driver.resolve(request),
  pushRemoteCi:async (request,destination)=>{
    const fixture=cases.get(request.repo);
    assert.equal(readFileSync(fixture.order,'utf8').trim().split(/\r?\n/).at(-1),'local');
    assert.ok(readFileSync(fixture.order,'utf8').includes('reviewed'));
    fixture.pushes.push(request.candidate);
    return fixture.driver.push(request,destination,signal());
  },
  inspectRemoteCi:(request,destination,run)=>cases.get(request.repo).driver.inspect(request,destination,run,signal()),
  removeRemoteCi:(request,destination)=>cases.get(request.repo).driver.cleanup(request,destination,signal()),
  deliverCandidate:async (owner,review,outcome,policy,verifier,...rest)=>{
    assert.deepEqual(outcome.ciChecks?.map(item=>item.status),['passed']);
    const receipt=outcome.ciChecks[0];
    assert.equal(receipt.candidate,outcome.verification.candidate);
    assert.equal(readFileSync(join(receipt.directory,'ci-evidence.json'),'utf8'),readFileSync(join(verifier.directory,`ci-${receipt.identity}.json`),'utf8'));
    const missing=await activities.deliverCandidate(owner,review,{...outcome,ciChecks:[]},policy,verifier,...rest);
    assert.match(missing.finding??'',/Required remote CI evidence is incomplete/);
    assert.equal(await git.command(cases.get(review.project.repo).bare,'show-ref'),`${review.base} refs/heads/main`);
    return {status:'delivered',commit:receipt.candidate,base:receipt.base,policyHash:policy.policyHash};
  },
});

for (const mode of ['local failure','red repair','service recovery','service deadline','pipeline deadline','queued deadline','green acceptance','cancel']) {
  test(`remote CI ${mode}`,{timeout:80_000},async()=>{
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
        if(repair){const evidence=fs.readFileSync(0,'utf8');require('node:assert/strict').match(evidence,/AssertionError: remote fixture/);}
        fs.writeFileSync('change.txt',repair?'fixed':'first');git('add','change.txt');git('commit','-m',repair?'repair':'candidate');`);
      const verifier=spec('verifier',append('reviewed')+`
        const input=fs.readFileSync(0,'utf8');
        require('node:assert/strict').match(input,/"plannedCiChecks"/);
        const needsGreen=input.includes('Acceptance: The candidate has an observed green CI run.');
        const deferred=input.includes('CI evidence arrives after this verdict')&&input.includes('The Runner uses a passing run to satisfy');
        const pass=!needsGreen||deferred;
        console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass,findings:pass?[]:['No green run was observed'],evidence:['Read the change']}));`);
      if(mode==='green acceptance')verifier.stdin='Acceptance: The candidate has an observed green CI run.';
      const args=['-e',source+append('local')+(mode==='local failure'?'process.exit(1);':'')];
      const project={id:'ci-fixture',repo,target:'main',maxRepairRounds:['red repair','queued deadline'].includes(mode)?1:0,
        checks:[{name:'Integration',kind:'test',tier:'full',executable:process.execPath,args}],ciChecks:[ciCheck]};
      let polls=0,notify;
      const firstPoll=new Promise(resolve=>{notify=resolve;});
      const driver=remoteCi({repository:url=>url===bare?'fixture/repo':undefined,inspect:async query=>{
        assert.equal(await git.command(bare,'rev-parse','refs/heads/'+query.branch),query.candidate);
        polls++;
        const run={id:100+pushes.length,attempt:1,url:`https://github.com/fixture/repo/actions/runs/${100+pushes.length}`};
        notify();
        if(mode==='service deadline'||mode==='service recovery'&&polls===1)return {status:'unavailable',run,reason:'CI fixture service is unavailable.'};
        if(mode==='queued deadline')return {status:'pending',run,queued:true};
        if(mode==='pipeline deadline'||mode==='cancel')return {status:'pending',run};
        if(mode==='red repair'&&pushes.length===1)return {status:'failed',run,conclusion:'failure',jobs:[{name:'test',tail:'AssertionError: remote fixture'}]};
        return {status:'passed',run,conclusion:'success'};
      }});
      cases.set(repo,{bare,order,pushes,driver});
      const handle=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:server.taskQueue,
        args:[author,[],{project,base,invocation:verifier,repair:true,deliver:true}]});
      if(mode==='cancel'){
        await Promise.race([firstPoll,handle.result().then(()=>{throw Error('CI wait never began');})]);
        await handle.cancel();
        await assert.rejects(handle.result(),/cancel/i);
      }else{
        const result=await handle.result();
        if(mode==='local failure'){
          assert.equal(pushes.length,0);
          assert.equal(result.ciChecks,undefined);
        }else if(mode==='service deadline'){
          assert.equal(result.ciChecks?.[0]?.status,'unavailable');
          assert.equal(result.repairs,0);
          assert.ok(polls>1);
        }else if(mode==='pipeline deadline'){
          assert.equal(result.ciChecks?.[0]?.conclusion,'timed_out');
          assert.equal(result.verification?.checkFailure?.kind,'ci');
          assert.match(result.verification?.findings[0]??'',/Stopped after 0 repair rounds/);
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
          assert.ok(existsSync(join(result.ciChecks[0].directory,'ci-evidence.json')));
        }
      }
      assert.equal(await git.command(bare,'show-ref'),`${base} refs/heads/main`,mode);
    });
  });
}
