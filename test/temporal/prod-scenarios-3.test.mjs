import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Context} from '@temporalio/activity';
import * as activities from '../../src/temporal/activities.mjs';
import {suppliedAssignment} from '../../src/invariant-verdict.ts';
import {readInvocationInput} from '../../src/invocation-input.ts';
import {performAction} from '../../src/dashboard-actions.ts';
import {HerdrAdapter} from '../../src/herdr.ts';
import {brief,goAsk,scenario,withWorker} from './prod-harness.mjs';

// Production scenarios, continued from prod-scenarios-2.test.mjs, which reached the per-file time limit (15 min on Windows CI).

/** What a stuck goal waits on: its step and outcomes, the pending activities of its workflows, the check owner records and the runs seen. */
async function stuckNote(s,goalId,checks){
  const note=[];
  try{
    const view=await s.poll(),goal=s.goalOf(view,goalId);
    note.push('goal: '+JSON.stringify({step:goal?.step,state:goal?.state,outcomes:goal?.outcomes?.map(item=>({key:item.key,state:item.state,step:item.step,reason:item.reason,findings:item.findings,pipeline:item.pipeline?.map(step=>step.name+' '+step.state)}))}));
    const admission=s.store.intake(goalId).temporalAdmission;
    for(const {workflowId} of admission?.runId?[admission]:[]){
      for await(const execution of s.client.list({query:`WorkflowId STARTS_WITH "${workflowId}"`})){
        const description=await s.client.getHandle(execution.workflowId,execution.runId).describe();
        note.push(`workflow ${execution.workflowId} ${description.status.name}: pending `+JSON.stringify(description.raw.pendingActivities?.map(item=>[item.activityType?.name,item.state,item.attempt,item.lastFailure?.message])));
      }
    }
  }catch(error){note.push('workflow state unreadable: '+error);}
  try{
    const {checkRecordDirectory}=await import('../../src/check-records.ts');
    note.push('check owner records: '+JSON.stringify(readdirSync(checkRecordDirectory()).filter(name=>name.endsWith('.owner'))));
  }catch(error){note.push('check owner records unreadable: '+error);}
  note.push('roles: '+s.roles.map(item=>(item.agent?.role??'?')+' '+item.id).join(', '));
  note.push('checks: '+checks.map(item=>item.id).join(', '));
  note.push('responders left: '+s.deliver.length);
  return '\n'+note.join('\n');
}

// Live day-in-the-life run: the host lost power while goal "divide" was at "Checks starting". After the reboot the worker came up, but the
// goal stayed at "Checks starting" for good: the check's wrapper was gone with no result and its owner record named a dead process. The
// check whose process vanished now runs again as a new invocation, the dead owner record is pruned, and the goal delivers.
test('prod scenario: the host loses power while the checks start, reboots, and the check runs again and the goal delivers',{timeout:600_000},async t=>{
  // The delivery checks need the Runner's contained check owner, which this Linux container's sandbox refuses.
  if(process.platform!=='win32'&&!process.env.CRUCIBLE_PROD_CHECKS)return t.skip('The contained check owner needs Windows');
  const s=await scenario(t);
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const {checkRecordDirectory}=await import('../../src/check-records.ts');
  const {pruneDeadCheckOwners}=await import('../../src/check-owner-records.ts');
  const checks=[];
  const owner=join(checkRecordDirectory(),'f'.repeat(64)+'.owner');
  const respond=async invocation=>{
    const role=invocation.agent?.role;
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
    if(invocation.checkName&&!role){
      checks.push(invocation);
      if(checks.length===1){
        // The power-off: the check's process started, recorded its owner and is gone; the rebooted worker observes no result.
        const adapter=new HerdrAdapter();
        const handle=await adapter.launch({id:invocation.id,directory:invocation.directory,cwd:invocation.cwd,executable:process.execPath,
          args:['-e','setInterval(() => {}, 1000)']});
        await adapter.stop(handle);
        writeFileSync(owner,[randomUUID(),'2147483000','1'].join('\n')+'\n');
        return {state:'interrupted',directory:invocation.directory};
      }
      return activities.executeInvocation(invocation);
    }
    write('invocation.json',invocation);
    if(role==='developer'){
      writeFileSync(join(invocation.cwd,'divide-'+randomUUID().slice(0,8)+'.txt'),'divide');
      git(invocation.cwd,'add','-A');
      git(invocation.cwd,'commit','-m','Add divide');
      write('stdout.log',{message:'Done.'});
    }else if(role==='verifier'){
      const candidate=git(invocation.cwd,'rev-parse','HEAD');
      if(invocation.finalReviewAttempt==='single')
        write('stdout.log',{candidate,pass:true,findings:[],conformance:[],evidence:['Observed the change'],goalEvidence:['The change is on the candidate']});
      else{
        const task=suppliedAssignment(readInvocationInput(invocation));
        write('stdout.log',{candidate,pass:true,findings:[],evidence:['Source review observed the change'],
          criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))});
      }
    }else return activities.executeInvocation(invocation);
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  // Every role and check run is answered: a fixed supply that runs out parks the next role for good.
  const always=invocation=>{s.deliver.unshift(always);return respond(invocation);};
  s.deliver.push(always);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    await s.waitFor('the vanished check to run again',()=>checks.length>1,120_000);
    await s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined,240_000)
      .catch(async error=>assert.fail(error.message+await stuckNote(s,goal.id,checks)));
    assert.notEqual(checks[1].id,checks[0].id,'the vanished check invocation is fenced');
    assert.equal(checks[1].checkName,checks[0].checkName);
    // The next worker start prunes what the power-off left: the owner record names no live process or job.
    assert.deepEqual(pruneDeadCheckOwners().filter(name=>name==='f'.repeat(64)+'.owner'),['f'.repeat(64)+'.owner']);
    const view=await s.poll();
    assert.ok(!view.needsYou.some(item=>item.id===goal.id),'the owner has nothing to answer');
  });
});

// Day-in-the-life walk, Windows CI run 49701735227: a power-off killed the Verifier of a goal, and the owner paused the Factory and
// resumed it (each in a new worker) around it. The Verifier's process left no result, and the goal showed "Verifier reviewing" for ever:
// a vanished Verifier on a native backend resumed its own session without end instead of going back to its ticket, which runs the
// review once more and then holds with "Run the review again". The Copilot Verifier resumes in place once, then its ticket runs it again; when it is gone again the owner's answer runs it.
test('prod scenario: a power-off kills the Verifier, the Factory is paused and resumed in new workers, and the Verifier runs again and then holds for the owner',{timeout:600_000},async t=>{
  const s=await scenario(t);
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const reviews=[],released=Promise.withResolvers();
  let vanishes=0;
  const respond=async invocation=>{
    const role=invocation.agent?.role;
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
    if(role==='verifier'&&!invocation.finalReviewAttempt){
      reviews.push(invocation);
      assert.ok(invocation.nativeCopilot,'the default backend is a native Copilot Verifier, the one that used to resume in place');
      write('invocation.json',invocation);
      // The real wrapper writes started.json before the role runs, so a power-off of a running Verifier leaves it.
      write('started.json',{id:invocation.id,startedAt:new Date().toISOString()});
      // The first review waits for the power-off, which kills its process: it ends with no result and no failure.
      if(reviews.length===1){
        const signal=Context.current().cancellationSignal;
        await Promise.race([released.promise,new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason??Error('Cancelled'))))]);
      }
      if(vanishes<4){vanishes++;return {state:'interrupted',directory:invocation.directory};}
    }else write('invocation.json',invocation);
    if(role==='developer'){
      writeFileSync(join(invocation.cwd,'feature-'+invocation.id.slice(0,8)+'.txt'),'feature');
      git(invocation.cwd,'add','-A');
      git(invocation.cwd,'commit','-m','Add the feature');
      write('stdout.log',{message:'Done.'});
    }else if(role==='verifier'){
      const candidate=git(invocation.cwd,'rev-parse','HEAD');
      if(invocation.finalReviewAttempt==='single')
        write('stdout.log',{candidate,pass:true,findings:[],conformance:[],evidence:['Observed the change'],goalEvidence:['The change is on the candidate']});
      else{
        const task=suppliedAssignment(readInvocationInput(invocation));
        write('stdout.log',{candidate,pass:true,findings:[],evidence:['Source review observed the change'],
          criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))});
      }
    }else if(invocation.checkName!==undefined||invocation.checkTier){
      // The required check passes without the Runner's contained check owner (Windows only): it is not what this scenario is about.
      write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
      return {state:'completed',directory:invocation.directory,exitCode:0};
    }else return activities.executeInvocation(invocation);
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  // Every role takes this path, however many runs the pauses and restarts make.
  const always=invocation=>{s.deliver.unshift(always);return respond(invocation);};
  s.deliver.push(always);
  const {queueControls,runningGoalControls,setGoalPaused,onceOnlySteps}=await import('../../src/factory-pause-host.ts');
  const {pauseFactory,resumeFactory}=await import('../../src/factory-pause.ts');
  const host={state:s.state,actor:'owner',now:()=>new Date(),sleep:ms=>delay(ms),print:()=>{},
    goals:()=>runningGoalControls([s.state]),pauseGoal:(goal,id)=>setGoalPaused(goal,true,id),resumeGoal:(goal,id)=>setGoalPaused(goal,false,id),
    onceOnly:()=>onceOnlySteps([s.state]),...queueControls(s.state,'owner'),
    stopProcesses:async()=>['worker'],startProcesses:async()=>['worker'],setAutostart:async()=>[]};
  let goal;
  await s.worker.runUntil(async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    await s.waitFor('the Verifier to run',()=>reviews.length>0||undefined,120_000);
    // The power-off ends the Verifier's process while the Factory is being paused.
    released.resolve();
    await s.waitFor('the first Verifier to vanish',()=>vanishes>0||undefined,60_000);
  });
  // The pause and the resume each run in a new worker, as `crucible pause` and `crucible resume` stop and start the installed one.
  assert.equal(await (await s.newWorker()).runUntil(async()=>(await pauseFactory(host,{timeoutMs:60_000,pollMs:500})).status),'paused');
  await (await s.newWorker()).runUntil(async()=>{
    assert.equal((await resumeFactory(host)).status,'resumed');
    // The Verifier runs again; it is gone four times (it resumes in place once, goes to its ticket, whose rerun resumes in place once more, and the ticket then holds), and the owner is asked to run the review again.
    const need=await s.waitFor('the hold to run the review again',async()=>{
      const view=await s.poll();
      const found=s.goalOf(view,goal.id);
      return (found?.needs??(found?.need?[found.need]:[])).find(item=>!item.answered&&item.suggestions?.some(way=>way.label==='Run the review again'))&&found;
    },180_000);
    assert.ok(reviews.length>=2,'the Verifier ran again before the hold: '+reviews.length);
    const way=(need.needs??[need.need]).flatMap(item=>item.suggestions).find(item=>item.label==='Run the review again');
    const result=await performAction(s.state,{kind:'amend',intake:goal.id,outcome:way.outcome,hold:way.hold,answer:way.answer,revision:need.revision},{launch:args=>s.owner(args)});
    assert.ok(result.ok,result.message);
    // The answer runs the review again, and it passes.
    await s.waitFor('the review to pass after the answer',async()=>s.goalOf(await s.poll(),goal.id)?.outcomes?.some(outcome=>outcome.reviews?.some(review=>review.pass))||undefined,120_000);
    assert.equal(reviews.length,5,'the Verifier ran four times (all vanished) and once more on the owner\'s answer');
    // The publication after the review needs the Runner's contained owner, which this Linux container's sandbox refuses.
    if(process.platform==='win32'||process.env.CRUCIBLE_PROD_CHECKS)
      await s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined,240_000);
    for(const intake of s.store.intakes()){
      const admission=intake.temporalAdmission;
      if(admission?.runId)await s.client.getHandle(admission.workflowId,admission.runId).terminate('Scenario finished').catch(()=>{});
    }
    // The dashboard records the ended runs, as it does in production.
    await s.poll();
  });
});
