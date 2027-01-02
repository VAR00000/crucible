import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import {escapedDefectSuggestion} from '../../src/checks/check-resource-output.ts';
import {checkRuns,checkTiming} from '../../src/checks/check-budget.ts';
import {parseProjectChecks} from '../../src/project/project.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();

// A check that fails after a passed review is run again before anything else.
export function checkAfterReviewCase(mode){
test('check after review: '+mode,{skip:herdrCoreSkip},async t=>{
    const root=mkdtempSync(join(tmpdir(),'hf-after-review-')),repo=join(root,'repo'),git=new GitDelivery();
    mkdirSync(repo);
    const command=(...args)=>git.command(repo,...args);
    await command('init','-b','main');
    await command('config','user.name','Proof');
    await command('config','user.email','proof@example.invalid');
    writeFileSync(join(repo,'target.txt'),'original');
    await command('add','.');await command('commit','-m','baseline');
    const common="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
    const runs=join(root,'runs.jsonl'),freed=join(root,'environment-free'),failures=join(root,'failures');
    const reviewed=join(root,'reviewed-');
    // flaky: the first run fails; environmental: fails until the environment is free; source: fails until the source is fixed.
    const escaped=mode==='escaped defect after an environment check failure';
    const flaky=mode==='flaky full check'||mode==='two flaky full checks';
    const failure=name=>flaky?`!fs.existsSync(${JSON.stringify(failures+name)})&&(fs.writeFileSync(${JSON.stringify(failures+name)},'1'),true)`
      :mode==='source repair after a check failure'||escaped?"!fs.existsSync('change.txt')||fs.readFileSync('change.txt','utf8')!=='fixed'"
      :`!fs.existsSync(${JSON.stringify(freed)})&&fs.existsSync('change.txt')`;
    // These failures start at integration, after the candidate gates and the review have passed.
    const developerCheckout=mode==='environmental fast check in the Developer checkout';
    const goal=mode.startsWith('environmental')||mode==='unreachable environment in a goal';
    const tier=mode==='environmental fast check in a goal'||developerCheckout?'fast':'full';
    const checks=(mode==='two flaky full checks'?['system','journal']:['system']).map(name=>({name,kind:'test',tier,runOnIntegration:true,executable:process.execPath,
      args:['-e',common+`fs.appendFileSync(${JSON.stringify(runs)},JSON.stringify([${JSON.stringify(name)},git('rev-parse','HEAD')])+'\\n');`+
        `if(fs.existsSync(${JSON.stringify(reviewed)}+git('rev-parse','HEAD'))&&(${failure(name)})){console.error(${JSON.stringify(goal?'port 7233 is already in use':'AssertionError: expected 2 records, got 1')});process.exit(17);}`]}));
    // An environment check (#615) whose environment is unreachable until it is freed: the real wrapper probes it first.
    const unreachable=mode==='unreachable environment in a goal';
    if(unreachable){
      // The Runner launches checks through Herdr Core with a fixed environment, so a setting in this process never reaches the
      // wrapper. Hand it one probe attempt through an env file, or every unavailable round sleeps 20 s while it holds the
      // exclusive check slot (#950). checkEnvironment (src/checks/check-resource-output.ts) no longer finds the wrapper at args[0] then, which
      // only turns off the escaped-defect note this mode never reaches (the check exits 75 or passes).
      const probeSettings=join(root,'probe.env');
      writeFileSync(probeSettings,'CRUCIBLE_ENVIRONMENT_PROBE_ATTEMPTS=1\n');
      checks.splice(0,checks.length,...parseProjectChecks({checks:[
        {name:'unit',executable:process.execPath,args:['-e','process.exit(0)']},
        {name:'system',environment:'staging',runOnIntegration:true,executable:process.execPath,
          args:['-e',`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(runs)},JSON.stringify(['system',fs.existsSync('change.txt'),fs.existsSync(${JSON.stringify(freed)})])+'\\n')`]}],
        environments:[{name:'staging',purpose:'Shared staging tenant',level:'unattended',
          probe:{executable:process.execPath,args:['-e',`const fs=require('node:fs');process.exit(fs.existsSync('change.txt')&&!fs.existsSync(${JSON.stringify(freed)})?1:0)`]}}]}).checks
        .map(check=>check.environment?{...check,args:['--env-file='+probeSettings,...check.args]}:check));
    }
    if(escaped)checks.splice(0,checks.length,...parseProjectChecks({checks:[
      {name:'unit',executable:process.execPath,args:['-e','process.exit(0)']},
      {name:'system',environment:'staging',runOnIntegration:true,executable:process.execPath,
        args:['-e',common+`if(fs.existsSync(${JSON.stringify(reviewed)}+git('rev-parse','HEAD'))&&(${failure('system')})){console.error('staging rejected the save');process.exit(17);}`]}],
      environments:[{name:'staging',purpose:'Shared staging tenant',level:'unattended',probe:{executable:process.execPath,args:['-e','process.exit(0)']}}]}).checks);
    const project={id:'after-review',repo,target:'main',checks,maxRepairRounds:1,...(developerCheckout?{cleanChecks:false}:{})};
    const base=await git.target(project);
    const id=randomUUID();
    const outcome=async(name,script)=>{
      const workspace=await git.create(project,randomUUID(),join(root,name+'-workspace'));
      const role=(role,body)=>({id:id+'-'+name+'-'+role,directory:join(root,name+'-'+role),cwd:workspace.path,executable:process.execPath,args:['-e',common+body],timeoutMs:15000});
      // Every Developer reports its candidate, as a Codex or Claude role does; a team ticket reads that report.
      const author=role('developer',script+";console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),summary:'done',evidence:['ran']}));");
      const verifier=role('verifier',`fs.writeFileSync(${JSON.stringify(reviewed)}+git('rev-parse','HEAD'),'reviewed');`+
        "console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass:true,findings:[],evidence:['Read the committed change']}));");
      // The goal's re-check ticket uses a team assignment to verify that Re-check reads the correct artifact.
      const team=goal&&name==='first'?{team:{id:'first',outcome:'Refresh data',acceptance:['The data refreshes'],directory:join(root,'first-team'),project}}:{};
      // The ticket the check suggestions are recorded on; the activity below captures them instead of opening a store.
      return [author,[],{invocation:verifier,base,project,repair:true,deliver:true,concurrentDelivery:true,checkSuggestionTicket:{state:root,intake:'intake',key:'first'},...team}];
    };
    const inputs=join(root,'repair-inputs.jsonl');
    const first=await outcome('first',`if(fs.existsSync('change.txt')){
        fs.appendFileSync(${JSON.stringify(inputs)},JSON.stringify(fs.readFileSync(0,'utf8'))+'\\n');
        ${mode==='source repair after a check failure'||escaped?"fs.writeFileSync('change.txt','fixed');git('commit','-am','repair');":'/* Environmental: nothing to change. */'}
      }else{fs.writeFileSync('change.txt','submitted');git('add','change.txt');git('commit','-m','candidate');}`);
    const second=await outcome('second',"fs.writeFileSync('second.txt','second');git('add','second.txt');git('commit','-m','second outcome');");
    // An independent third outcome keeps the dependent from being the goal's final publisher.
    const third=await outcome('third',"fs.writeFileSync('third.txt','third');git('add','third.txt');git('commit','-m','third outcome');");
    const server=await startTemporal();
    const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
    const suggested=[];
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),activities:{...activities,
      recordTicketCheckSuggestions:async(location,suggestions)=>{suggested.push({location,suggestions});},
      readGoalPlan:async()=>[{key:'first',effect:'change',dependencies:[]},{key:'second',effect:'change',dependencies:['first']},{key:'third',effect:'change',dependencies:[]}],
      readGoalConcurrency:async()=>undefined,acquireGoalSlot:async()=>true,releaseGoalSlot:async()=>{},
      prepareGoalOutcome:async(_manifest,item)=>({first,second,third})[item.key],
      prepareAggregateGoalReview:async(_manifest,_outcomes,identity,unpublished,_retained,reviewId)=>{
        assert.equal(unpublished,undefined);
        const candidate=await git.target(project);
        return {candidate,target:candidate,fingerprint:identity,
          invocation:{id:reviewId,directory:join(root,identity,'verifier'),cwd:repo,executable:process.execPath,timeoutMs:15000,
            args:['-e',common+`require('node:assert/strict').equal(git('rev-parse','HEAD'),${JSON.stringify(candidate)});`]}};
      },
      readAggregateGoalReview:(_manifest,prepared,directory)=>({status:'passed',pass:true,candidate:prepared.candidate,
        fingerprint:prepared.fingerprint,directory,repairable:false,findings:[],evidence:['The delivered outcomes were reviewed.']})}});
    const client=new Client({connection:server.connection, namespace: server.namespace});
    const executed=()=>existsSync(runs)?readFileSync(runs,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line)):[];
    const result=await worker.runUntil(async()=>{
      if(!goal)return client.workflow.execute('invocationProof',{workflowId:id,taskQueue:id,args:first});
      const handle=await client.workflow.start('goalWorkflow',{workflowId:id,taskQueue:id,args:[{path:'fixture',sha256:'fixture'}]});
      const child=client.workflow.getHandle(id+'/outcome/first');
      let reports;
      const ended=handle.result().then(receipts=>({receipts}));
      for(let attempt=0;attempt<3000;attempt++){
        try{reports=await child.query('workflowReports');}catch{/* Not started yet. */}
        if(reports?.needs)break;
        const finished=await Promise.race([ended,delay(200).then(()=>undefined)]);
        if(finished)assert.fail('The goal ended without waiting for a re-check: '+JSON.stringify(finished.receipts).slice(0,2000));
      }
      assert.equal(reports?.needs?.kind,'recheck',JSON.stringify(reports?.events?.slice(-3)));
      if(unreachable){
        assert.match(reports.needs.reason,/system.*exit code 75/);
        assert.match(reports.needs.reason,/Last output: Crucible environment unavailable: staging\. The probe failed with exit code 1\./);
        assert.match(readFileSync(join(root,'first-developer','check-1','stdout.log'),'utf8'),/Probe attempt 1 of 1:/,'the wrapper reads the one-attempt setting');
        assert.ok(!executed().some(([,change,free])=>change&&!free),'the check command never runs while its environment is unreachable');
      }else{
        assert.match(reports.needs.reason,/system.*exit code 17/);
        assert.match(reports.needs.reason,/Last output: port 7233 is already in use/);
      }
      assert.doesNotMatch(reports.needs.reason,/unchanged/);
      assert.equal(reports.events.at(-1).stage,'NeedsOwner');
      // The dependent waits in the same goal; nothing of it has run.
      const control=await handle.query('controlState');
      assert.deepEqual(control.waitingFor?.map(item=>item.outcome),['second']);
      assert.equal(existsSync(join(root,'second-developer')),false);
      writeFileSync(freed,'1');
      await child.signal('recheck');
      return server.connection.withDeadline(Date.now()+180_000,()=>handle.result());
    });
    const patchMarkers=async workflowId=>{
      const history=await client.workflow.getHandle(workflowId).fetchHistory();
      return history.events.flatMap(event=>event.markerRecordedEventAttributes?.markerName==='core_patch'
        ?[Buffer.from(event.markerRecordedEventAttributes.details?.['patch-data']?.payloads?.[0]?.data??'').toString().match(/"id":"([^"]+)"/)?.[1]]:[]);
    };
    const repairInputs=existsSync(inputs)?readFileSync(inputs,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line)):[];
    if(mode==='flaky full check'){
      assert.equal(result.delivery?.status,'delivered',JSON.stringify(result.verification));
      assert.equal(result.repairs,0);assert.equal(repairInputs.length,0);
      assert.deepEqual(executed().map(([name])=>name),['system','system','system']);
      const receipt=result.integrationChecks.find(check=>check.name==='system');
      assert.ok(receipt.flakyRetryOf,'the receipt names the failed run');
      assert.match(receipt.execution.directory,/check-0-integration-recheck$/);
      const timing=checkTiming(checkRuns(root,4),checks,undefined,result.delivery.commit);
      assert.deepEqual(timing.flaky,['system']);
      return;
    }
    if(mode==='two flaky full checks'){
      // Each flaky check gets its own re-run; neither reaches the Developer.
      assert.equal(result.delivery?.status,'delivered',JSON.stringify(result.verification));
      assert.equal(repairInputs.length,0);
      assert.deepEqual(executed().map(([name])=>name),['system','journal','system','system','journal','journal']);
      assert.ok(result.integrationChecks.every(check=>check.flakyRetryOf));
      return;
    }
    if(escaped){
      // An environment check failed after every local check passed: the repair input names the passed checks and asks for the lesson.
      assert.equal(result.delivery?.status,'delivered',JSON.stringify(result.verification));
      assert.equal(repairInputs.length,1);
      assert.match(repairInputs[0],/staging rejected the save/);
      assert.match(repairInputs[0],/Escaped defect: environment check system \(staging\) failed although every local check passed on this candidate \(unit\)/);
      assert.match(repairInputs[0],/\.factory\/lessons\.md/);
      // The ticket's suggested checks hold the escaped-defect suggestion, and the history records the marker that guards it.
      assert.deepEqual(suggested.flatMap(item=>item.suggestions),[escapedDefectSuggestion('system','staging',['unit'])]);
      assert.ok((await patchMarkers(id)).includes('escaped-defect-suggestion'));
      return;
    }
    if(mode==='source repair after a check failure'){
      // The check failure itself cost nothing; the source change it led to used the single round, and that change passed.
      assert.equal(result.delivery?.status,'delivered',JSON.stringify(result.verification));
      assert.equal(repairInputs.length,1);
      assert.match(repairInputs[0],/Check failed after a passed review, and again on a re-run of the same candidate and base/);
      assert.match(repairInputs[0],/AssertionError: expected 2 records, got 1/);
      assert.deepEqual(result.repairKinds,{verifier:0,check:1,merge:0});
      return;
    }
    assert.equal(result.aggregate.pass,true);
    const [firstReceipt,secondReceipt]=result.outcomes;
    assert.equal(firstReceipt.status,'Delivered',JSON.stringify(firstReceipt));
    assert.equal(secondReceipt.status,'Delivered',JSON.stringify(secondReceipt));
    assert.deepEqual(repairInputs,[],'environmental failures never enter Developer repair');
    const firstResult=await client.workflow.getHandle(firstReceipt.workflowId).result();
    assert.equal(firstResult.repairKinds?.verifier??0,0);assert.equal(firstResult.repairKinds?.check??0,0);
    if(developerCheckout)assert.equal(firstResult.checks[0].checkWorkspace,'developer');
    if(unreachable){
      // An unreachable environment is not an escaped defect: no note, no suggested check and no marker for it.
      assert.deepEqual(suggested,[]);
      assert.ok(!(await patchMarkers(firstReceipt.workflowId)).includes('escaped-defect-suggestion'));
    }
    if(unreachable)assert.ok(executed().some(([,change,free])=>change&&free),'the environment check ran once its environment was reachable');
    assert.equal(readFileSync(join(repo,'second.txt'),'utf8'),'second');
    assert.equal(readFileSync(join(repo,'change.txt'),'utf8'),'submitted');
  });
}
