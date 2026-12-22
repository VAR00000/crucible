import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {startGrantFreshness} from '../../src/superagent/superagent-start.ts';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Context} from '@temporalio/activity';
import * as activities from '../../src/temporal/activities.mjs';
import {suppliedAssignment} from '../../src/checks/invariant-verdict.ts';
import {coverlet} from '../coverlet-report.ts';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {brief,goAsk,routeQuestion,scenario,withWorker} from './prod-harness.mjs';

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
    const {checkRecordDirectory}=await import('../../src/checks/check-records.ts');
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
  const {checkRecordDirectory}=await import('../../src/checks/check-records.ts');
  const {pruneDeadCheckOwners}=await import('../../src/checks/check-owner-records.ts');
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
  const {queueControls,runningGoalControls,setGoalPaused,onceOnlySteps}=await import('../../src/install/factory-pause-host.ts');
  const {pauseFactory,resumeFactory}=await import('../../src/work/factory-pause.ts');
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
    // The owner answers the hold in the superagent chat (the dashboard is read-only, #976): `crucible superagent answer` on its event.
    const event=s.queue.superagents.snapshot().events.find(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id&&item.status!=='handled');
    assert.ok(event,'the hold raised a superagent event');
    const file=join(s.state,'run-review-again.json');
    writeFileSync(file,JSON.stringify({answer:way.answer,reason:'Run the review again.'}));
    await s.owner(['superagent','answer',event.event.id,file,'--json']);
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

// Public #65 and #66: goals delivered without a tracker were squash-merged into the target by pull request, outside Crucible. `crucible
// doctor` reported the squash merges as missing (the audit used the ancestry check alone, while the dashboard confirmed squashes), and
// `crucible land` refused every one of the goals with "No ticket matches this goal and outcome" (a goal whose settled tickets row has no
// tracker ticket was not an outcome it knew). Real deliveries create the tickets rows; only the squash merges are made by hand.
test('prod scenario: delivered local goals squash-merged outside Crucible are confirmed or reported with a way out, and crucible land records them',{timeout:900_000},async t=>{
  // The delivery checks and the publication need the Runner's contained check owner, which this Linux container's sandbox refuses.
  if(process.platform!=='win32'&&!process.env.CRUCIBLE_PROD_CHECKS)return t.skip('The contained check owner needs Windows');
  const s=await scenario(t);
  const {auditConsistency}=await import('../../src/install/consistency-audit.ts');
  const repo=dirname(s.config);
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Owner','-c','user.email=owner@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const respond=async invocation=>{
    const role=invocation.agent?.role;
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
    if(invocation.checkName&&!role)return activities.executeInvocation(invocation);
    write('invocation.json',invocation);
    if(role==='developer'){
      writeFileSync(join(invocation.cwd,'feature-'+randomUUID().slice(0,8)+'.txt'),'feature');
      git(invocation.cwd,'add','-A');
      git(invocation.cwd,'commit','-m','Add a feature');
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
  const always=invocation=>{s.deliver.unshift(always);return respond(invocation);};
  s.deliver.push(always);
  const delivered=[];
  await withWorker(s,async()=>{
    const root=git(repo,'rev-parse','refs/heads/main');
    for(let index=0;index<5;index++){
      s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
      await s.owner(['intake',s.config,s.request,'--json']);
      const goal=s.store.intakes().at(-1);
      await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
      await s.waitFor(`goal ${index+1} to deliver`,async()=>(await s.poll()).history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined,240_000)
        .catch(async error=>assert.fail(error.message+await stuckNote(s,goal.id,[])));
      const [row]=s.store.tickets(goal.id);
      assert.equal(row.ticket,undefined,'no tracker: the brief stays local');
      assert.equal(row.settlement?.outcome,'Delivered');
      delivered.push({id:goal.id,commit:row.settlement.commit});
    }
    // The owner squash-merges outside Crucible, one commit for each of: goal 1; stacked goals 2 and 3 together; goal 4 with an extra
    // file; goal 5 with its own file rewritten. Every squash has another patch ID than the delivered commits, and main holds only squashes.
    const squash=(commit,parent,{add,rewrite}={})=>{
      const env={...process.env,GIT_INDEX_FILE:join(s.state,'squash-index-'+randomUUID().slice(0,8))};
      const plumbing=(input,...args)=>execFileSync('git',args,{cwd:repo,env,input,encoding:'utf8'}).trim();
      plumbing(undefined,'read-tree',commit);
      for(const path of [add,rewrite].filter(Boolean))
        plumbing(undefined,'update-index','--add','--cacheinfo',`100644,${plumbing('Edited while squashing\n','hash-object','-w','--stdin')},${path}`);
      return git(repo,'commit-tree',plumbing(undefined,'write-tree'),'-p',parent,'-m','Squash of the pull request');
    };
    const last=delivered.at(-1).commit,fifthFile=git(repo,'diff','--name-only',delivered[3].commit,last);
    const first=squash(delivered[0].commit,root);
    const stacked=squash(delivered[2].commit,first);
    const extra=squash(delivered[3].commit,stacked,{add:'review-notes.txt'});
    const rewritten=squash(last,extra,{rewrite:fifthFile});
    git(repo,'update-ref','refs/heads/main',rewritten,last);
    const ranges=[[root,first],[first,stacked],[first,stacked],[stacked,extra],[extra,rewritten]];
    const audit=async()=>(await auditConsistency(s.store,{offline:true})).findings.filter(finding=>finding.kind==='delivery-missing');
    const warned=async()=>(await s.poll()).history.concat((await s.poll()).needsYou).filter(goal=>goal.outcomes?.some(outcome=>outcome.step==='Delivery not confirmed'));
    // #66: the clean squashes (alone, stacked together, with an extra file) are no longer missing; the one whose lines were rewritten is
    // unconfirmed and names the way out. The dashboard says the same.
    const findings=await audit();
    assert.deepEqual(findings.map(finding=>finding.goal),[delivered[4].id],findings.map(finding=>finding.line).join('\n'));
    assert.match(findings[0].line,/unconfirmed/);
    assert.match(findings[0].line,/squash-merged together with other changes/);
    assert.ok(findings[0].line.includes(`crucible land ${delivered[4].id} <base>..<tip> --outcome outcome`),findings[0].line);
    assert.deepEqual((await warned()).map(goal=>goal.id),[delivered[4].id],'the dashboard and doctor warn about the same goal');
    // #65: crucible land accepts each goal, with and without --outcome, and clears the warning in both.
    for(const [index,[base,tip]] of ranges.entries()){
      const range=`${base}..${tip}`;
      await s.owner(['land',delivered[index].id,range,...index%2?['--outcome','outcome']:[]]);
    }
    assert.deepEqual(await audit(),[],'doctor reports nothing after the landings');
    assert.deepEqual(await warned(),[],'the dashboard warns about nothing after the landings');
    const view=await s.poll();
    for(const {id} of delivered)assert.equal(s.goalOf(view,id)?.state,'delivered');
    for(const intake of s.store.intakes()){
      const admission=intake.temporalAdmission;
      if(admission?.runId)await s.client.getHandle(admission.workflowId,admission.runId).terminate('Scenario finished').catch(()=>{});
    }
    await s.poll();
  });
});

// Public #67: the owner gave a superagent owner authority for one project and connected it to their chat. A delivered goal changed the
// project's checks, which made the superagent's start grant stale, and it could not re-approve the grant or change its own permissions, so
// the owner had to leave the chat. The owner decided owner authority for the project is enough: the superagent re-approves from the chat
// with --as, whether the delivered goal added checks or removed one; a removed check is named in the log entry and the owner's notice.
for(const removes of [false,true]){
  test(`prod scenario: a superagent with owner authority re-approves its start grant after a delivered goal ${removes?'removed a check, and the log names it':'added checks'} (#67)`,{timeout:600_000},async t=>{
    const s=await scenario(t);
    // The Runner's contained check owner, which a Linux container's sandbox refuses, publishes a delivery. Where it runs (Windows, or
    // CRUCIBLE_PROD_CHECKS=1 on a host that allows it) the goal delivers and its Developer changes the checks; elsewhere the scenario
    // starts the goal and lands the same project-file change on the target branch itself, which is what a delivery commits.
    const delivers=process.platform==='win32'||!!process.env.CRUCIBLE_PROD_CHECKS;
    const repo=dirname(s.config);
    const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
    const check=name=>({name,executable:process.execPath,args:['-e','0']});
    const writeConfig=(cwd,checks)=>writeFileSync(join(cwd,'crucible.json'),JSON.stringify({...JSON.parse(readFileSync(join(cwd,'crucible.json'),'utf8')),checks}));
    writeConfig(repo,[check('check'),check('extra')]);
    git(repo,'add','crucible.json');
    git(repo,'commit','-m','Two checks');
    const respond=async invocation=>{
      const role=invocation.agent?.role;
      const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
      write('invocation.json',invocation);
      if(role==='developer'){
        writeFileSync(join(invocation.cwd,'part-'+randomUUID().slice(0,8)+'.txt'),'part');
        // The first delivered goal changes the project's checks; the later ones leave them alone.
        if(!changed&&delivers){
          changed=true;
          writeConfig(invocation.cwd,removes?[check('check')]:[check('check'),check('extra'),check('lint'),check('types')]);
        }
        git(invocation.cwd,'add','-A');
        git(invocation.cwd,'commit','-m','Add the part');
        write('stdout.log',{message:'Done.'});
      }else if(role==='verifier'){
        const candidate=git(invocation.cwd,'rev-parse','HEAD'),task=suppliedAssignment(readInvocationInput(invocation));
        write('stdout.log',invocation.finalReviewAttempt==='single'?{candidate,pass:true,findings:[],conformance:[],evidence:['Observed the change'],goalEvidence:['The change is on the candidate']}:
          {candidate,pass:true,findings:[],evidence:['Observed the change'],criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))});
      }else if(invocation.checkName!==undefined||invocation.checkTier){
        write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
        return {state:'completed',directory:invocation.directory,exitCode:0};
      }else return activities.executeInvocation(invocation);
      write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
      return {state:'completed',directory:invocation.directory,exitCode:0};
    };
    let changed=false;
    const always=invocation=>{s.deliver.unshift(always);return respond(invocation);};
    s.deliver.push(always);
    const permissions=(...args)=>s.owner(['superagent','permissions',s.name,...args]);
    const freshness=async()=>startGrantFreshness(s.state,s.name,s.queue.superagents.get(s.name).startGrants.find(grant=>grant.project==='sample'));
    /** The superagent opens a request in its chat and answers the route question; the goal starts and delivers. */
    const goal=async(change=false)=>{
      const before=new Set(s.store.intakes().map(item=>item.id));
      s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
      await s.superagent(['intake',s.config,s.request,'--json']);
      const opened=s.store.intakes().find(item=>!before.has(item.id));
      const route=await s.waitFor('the route question',async()=>{await s.poll();return s.planningEvent(opened.id);});
      await s.superagent(['superagent','claim',route]);
      s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
      await s.decide(route,'proceed');
      const current=()=>s.store.intakes().filter(item=>item.id===opened.id||item.continuationOf===opened.id).at(-1);
      const started=await s.waitFor('the goal to start',()=>current().temporalAdmission?.runId?current():undefined,60_000);
      if(delivers)await s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===started.id&&item.state==='delivered')||undefined,240_000);
      else if(change){
        writeConfig(repo,removes?[check('check')]:[check('check'),check('extra'),check('lint'),check('types')]);
        git(repo,'add','crucible.json');
        git(repo,'commit','-m','The goal changed the checks');
      }
      return started.id;
    };
    await withWorker(s,async()=>{
      await permissions('--grant','start','--project','sample');
      assert.equal(await freshness(),undefined,'the grant holds before any goal');
      // The chat approves a goal; its delivery changes the checks and the start grant goes stale.
      await goal(true);
      const stale0=await freshness();
      assert.ok(stale0&&'changes' in stale0,'the delivered goal made the start grant stale');
      // Without owner authority the notice says the owner can grant it; with it the notice names the self-approval route.
      assert.match(stale0.fix,/owner can grant lookout owner authority for sample.*--grant owner --project 'sample'/s);
      await permissions('--grant','owner','--project','sample');
      const stale=await freshness();
      assert.match(stale.fix,/holds owner authority for sample.*can also approve it itself from its connected chat.*--grant start.*--reason.*--as lookout/s,'the stale-grant notice names the self-approval route');
      const status=JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout).superagent;
      assert.notEqual(status.registration.status,'done');
      assert.match(status.registration.reason,/--as lookout/,'setup status names the self-approval route');
      const done=await s.run.async(['superagent','permissions',s.name,'--grant','start','--project','sample','--reason','The delivered goal changed the checks.'],s.name);
      assert.equal(done.status,0,done.stderr);
      assert.equal(await freshness(),undefined,'the grant holds again');
      const row=s.queue.superagents.log().find(item=>item.action==='self-approve start');
      assert.equal(row.superagent,s.name);
      assert.match(row.decision,/Checks before: check: .* extra: .*\nChecks after: /s);
      if(!removes)assert.match(row.decision,/Checks after: .*lint: .*types: /s);
      else{
        assert.match(row.decision,/Weakened: extra removed/);
        assert.match(s.queue.superagents.selfApprovalNotices()[0],/Checks weakened: extra removed/);
      }
      assert.match(s.queue.superagents.selfApprovalNotices()[0],/lookout used owner authority: re-approved its own start grant for sample/);
      // Owner authority ends, so the next request starts under the fresh start grant alone.
      await permissions('--revoke','owner','--project','sample');
      const next=await goal();
      assert.ok(s.store.intake(next).superagent?.name===s.name,'the next request started under the start grant');
    });
  });
}

// Public #69: the owner retires a project. A draft still waiting refuses the removal and names the command that ends it; once it is
// discarded the preview lists what goes and what stays, the removal saves a backup and leaves no trace of the project's goals in the
// dashboard, status or watcher, the repository keeps the delivered commit, and the same ID registers again as a new project. A
// superagent with owner authority then previews and removes the new project with --as and the repeated ID.
test('prod scenario: the owner removes a retired project with delivered goals and registers the same ID again; a superagent with owner authority removes it after the preview',{timeout:900_000},async t=>{
  if(process.platform!=='win32'&&!process.env.CRUCIBLE_PROD_CHECKS)return t.skip('The contained check owner needs Windows');
  const s=await scenario(t);
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const write=(invocation,name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
  const respond=async invocation=>{
    const role=invocation.agent?.role;
    if(invocation.checkName&&!role){write(invocation,'invocation.json',invocation);}
    else write(invocation,'invocation.json',invocation);
    if(role==='developer'){
      writeFileSync(join(invocation.cwd,'feature-'+invocation.id.slice(0,8)+'.txt'),'feature');
      git(invocation.cwd,'add','-A');
      git(invocation.cwd,'commit','-m','Add the feature');
      write(invocation,'stdout.log',{message:'Done.'});
    }else if(role==='verifier'){
      const candidate=git(invocation.cwd,'rev-parse','HEAD');
      if(invocation.finalReviewAttempt==='single')
        write(invocation,'stdout.log',{candidate,pass:true,findings:[],conformance:[],evidence:['Observed the change'],goalEvidence:['The change is on the candidate']});
      else{
        const task=suppliedAssignment(readInvocationInput(invocation));
        write(invocation,'stdout.log',{candidate,pass:true,findings:[],evidence:['Source review observed the change'],
          criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))});
      }
    }else if(invocation.checkName!==undefined||invocation.checkTier){
      write(invocation,'result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
      return {state:'completed',directory:invocation.directory,exitCode:0};
    }else return activities.executeInvocation(invocation);
    write(invocation,'result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  const always=invocation=>{s.deliver.unshift(always);return respond(invocation);};
  s.deliver.push(always);
  const json=async(args,as)=>JSON.parse((await(as?s.superagent(args):s.owner(args))).stdout);
  let goal;
  await s.worker.runUntil(async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    // The goal's workflow ends: delivered where the Runner's contained publication runs (Windows); on a Linux sandbox that refuses it, the
    // goal ends blocked at publication. Either way it is finished work of a retired project.
    await s.waitFor('the goal to finish',async()=>{
      await s.poll();
      const admission=s.store.intake(goal.id).temporalAdmission;
      const status=admission?.runId&&(await s.client.getHandle(admission.workflowId,admission.runId).describe()).status.name;
      return status&&status!=='RUNNING'||undefined;
    },300_000).catch(async error=>assert.fail(error.message+await stuckNote(s,goal.id,[])));
    await s.poll();
  // The finished goal's work stays on main. Another request is still waiting for the owner.
  const delivered=git(s.state+'/repo','rev-parse','main');
  s.replies.push({message:'Which format?',notes:'',ready:false,ownerPending:true});
  await s.owner(['intake',s.config,s.request,'--json']);
  const draft=s.store.intakes().find(item=>item.id!==goal.id);
  assert.ok(draft,'a second request waits for the owner');

  // Refused while it waits, with the exact command that ends it.
  const refused=await s.run.async(['project','remove','sample','--confirm','sample']);
  assert.equal(refused.status,1);
  assert.match(refused.stderr,new RegExp(`crucible discard ${draft.id}`));
  await s.owner(['discard',draft.id]);

  // The preview lists what goes and what stays, and changes nothing.
  const preview=await json(['project','remove','sample','--dry-run','--json']);
  assert.deepEqual(preview.blocking,[]);
  assert.ok(preview.removes.goals>=2&&preview.removes.evidence.length>=1,JSON.stringify(preview.removes));
  assert.match(preview.keeps.text,/repository folder/);
  assert.ok(s.store.projects().some(item=>item.id==='sample'));
  const removal=['project','remove','sample','--confirm','sample','--json'];
  // A goal that ended without landing (a Linux sandbox that refuses publication) leaves commits only on its branch: the removal needs its own flag.
  if(preview.unlanded.length){
    const unconfirmed=await s.run.async(removal);
    assert.equal(unconfirmed.status,1);
    assert.match(unconfirmed.stderr,/--discard-unlanded/);
    removal.push('--discard-unlanded');
  }
  const gone=await json(removal);
  assert.ok(gone.backups.length>=1);
  // Nothing of the project is left: not in the dashboard, status, setup status or the watcher.
  const view=await s.poll();
  assert.ok(![...view.needsYou,...view.running,...view.drafts,...view.history].some(item=>item.project==='sample'||[goal.id,draft.id].includes(item.id)));
  assert.ok(!(view.projects??[]).some(item=>item.id==='sample'));
  assert.deepEqual((await json(['status'])).goals.filter(item=>item.project==='sample'),[]);
  const setup=await s.run.async(['setup','status','sample','--json']);
  assert.match(setup.stdout,/"registered":\s*false/,'setup status no longer lists the project as registered');
  assert.deepEqual(s.store.projects(),[]);
  assert.deepEqual(s.queue.superagents.snapshot().events.filter(item=>item.event.project==='sample'||[goal.id,draft.id].includes(item.event.goal)),[]);
  assert.equal(git(s.state+'/repo','rev-parse','main'),delivered,'the delivered commit stays on main');
  assert.ok(git(s.state+'/repo','branch','--list','factory/*')==='','Crucible\'s branches are gone');
  assert.ok(existsSync(s.config),'crucible.json stays');

  // The same ID registers again as a new project.
  s.replies.push({message:'Which format?',notes:'',ready:false,ownerPending:true});
  await s.owner(['intake',s.config,s.request,'--json']);
  const fresh=s.store.intakes();
  assert.equal(fresh.length,1);
  assert.equal(fresh[0].project,'sample');
  assert.ok(![goal.id,draft.id].includes(fresh[0].id));
  assert.deepEqual(s.store.list('sample'),[]);

  // A superagent with owner authority removes it after the preview.
  await s.owner(['discard',fresh[0].id]);
  const refusedAs=await s.run.async(['project','remove','sample','--dry-run'],s.name);
  assert.equal(refusedAs.status,1,'without owner authority the superagent is refused');
  await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
  const seen=await json(['project','remove','sample','--dry-run','--json'],true);
  assert.equal(seen.project.id,'sample');
  assert.equal((await s.run.async(['project','remove','sample'],s.name)).status,1,'the removal repeats the project ID');
  await s.superagent(['project','remove','sample','--confirm','sample']);
  assert.deepEqual(s.store.projects(),[]);
  assert.ok(s.queue.superagents.log(s.name).some(row=>row.action==='project remove'&&row.authority==='owner'&&row.result==='ok'));
  });
});

// Public #71 (Windows, 1.4.2-canary.20261216): a Developer's commit started a graph refresh inside the PostToolUse hook with the 5.5 s default
// budget, which also had to cover taking the lease and checking the existing graph. Verifiers' startup indexing of the same small repository took
// 4.3 s and 6.5 s, so both refreshes ended `Error: Codebase Memory budget exhausted` and overwrote codebase-memory-index.json, so a graph that was
// ready at startup read `failed`. The refresh now runs in a detached, lease-guarded process after the commit: the hook returns at once and tells the
// worker its graph is older than HEAD, an index that needs 7 s (more than the old budget) finishes, and the refresh has its own state beside the
// startup receipt. The Codebase Memory CLI is a double (the real binary is not installed here): a preloaded module answers `cli index_repository`
// after 7 s; every other part is production code, including the hook CLI, the detached runner, the lease and the worker's exit settle.
test('prod scenario: a Developer commits, the graph refresh takes longer than the old 5.5 s budget, and the worker is never held up by it',{timeout:600_000},async t=>{
  const s=await scenario(t);
  const {startGraph}=await import('./graph-refresh-sim.mjs');
  const {codebaseMemoryProjectId,CODEBASE_MEMORY_SERVER}=await import('../../src/memory/codebase-memory.ts');
  const {readRefreshState,settleBackgroundRefresh}=await import('../../src/memory/codebase-memory-refresh.ts');
  const {DEFAULT_CODEBASE_MEMORY_LIMITS}=await import('../../src/memory/codebase-memory-limits.ts');
  const {spawnSync}=await import('node:child_process');
  const {existsSync,mkdirSync,mkdtempSync,readFileSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {fileURLToPath}=await import('node:url');
  assert.ok(DEFAULT_CODEBASE_MEMORY_LIMITS.hookRefreshSeconds>5.5,'the default budget is longer than the one that ran out');
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const fake=join(s.state,'fake-codebase-memory.cjs');
  writeFileSync(fake,`const {basename}=require('node:path');
if(basename(process.argv[1]??'')==='cli'){
  const command=process.argv[4];
  const answer=data=>process.stdout.write(JSON.stringify({content:[{type:'text',text:JSON.stringify(data)}]}));
  const projects=JSON.parse(process.env.FAKE_CBM_PROJECTS??'[]');
  // Blocks the process, so the missing cli main module is never loaded; the index takes longer than the old 5.5 s budget.
  if(command==='index_repository')Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,7000);
  answer(command==='list_projects'?{projects}:{status:'indexed'});process.exit(0);
}`);
  const hookCli=fileURLToPath(new URL('../../src/mvp-hook-cli.ts',import.meta.url));
  const runs=[];
  const respond=async invocation=>{
    const role=invocation.agent?.role;
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
    write('invocation.json',invocation);
    if(role==='developer'){
      // The role works for longer than the activity's heartbeat window, as a real one does: it heartbeats, or the activity is retried.
      const activity=Context.current(),beat=setInterval(()=>activity.heartbeat({invocation:invocation.id,directory:invocation.directory}),1000);
      const before=git(invocation.cwd,'rev-parse','HEAD');
      startGraph(invocation.directory,invocation.cwd,before);
      const startup=readFileSync(join(invocation.directory,'codebase-memory-index.json'),'utf8');
      const project=codebaseMemoryProjectId(invocation.cwd),guard=join(invocation.directory,'mvp-guard');mkdirSync(guard,{recursive:true});
      // The account cache and runtime roots are short in production; under the deep invocation directory the lease database path passes Windows MAX_PATH.
      const short=mkdtempSync(join(tmpdir(),'cbm-')),cache=join(short,'cache'),runtime=join(short,'runtime');mkdirSync(cache,{recursive:true});mkdirSync(runtime,{recursive:true});
      const policy=join(guard,'policy.json');
      writeFileSync(policy,JSON.stringify({version:1,invocation:invocation.id,mode:'change',cwd:invocation.cwd,snapshot:{directory:invocation.directory},allowedPaths:null,
       refreshCodebaseMemory:true,codebaseMemory:{server:CODEBASE_MEMORY_SERVER,project,workspace:invocation.cwd,executable:process.execPath,cache,runtime,providerArgs:['--bound']}}));
      writeFileSync(join(invocation.cwd,'divide-'+randomUUID().slice(0,8)+'.txt'),'divide');
      git(invocation.cwd,'add','-A');
      git(invocation.cwd,'commit','-m','Add divide');
      const head=git(invocation.cwd,'rev-parse','HEAD');
      // The commit's PostToolUse hook, as Claude runs it (the Codex and Copilot payloads are covered by test/codebase-memory-refresh.test.ts).
      const started=Date.now();
      const hook=spawnSync(process.execPath,[hookCli,'claude',policy],{cwd:invocation.cwd,encoding:'utf8',windowsHide:true,timeout:60_000,
       input:JSON.stringify({hook_event_name:'PostToolUse',tool_name:'Bash',tool_input:{command:'git commit -m "Add divide"'},cwd:invocation.cwd}),
       env:{...process.env,CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:runtime,NODE_OPTIONS:`--require ${JSON.stringify(fake)}`,
        FAKE_CBM_PROJECTS:JSON.stringify([{name:project,root_path:invocation.cwd}])}});
      const hookMs=Date.now()-started;
      assert.equal(hook.status,0,hook.stderr);
      const context=JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
      const running=readRefreshState(invocation.directory);
      // The worker's own end: it waits for the running refresh (the exit settle), as the invocation worker does before it publishes the result.
      const settled=await settleBackgroundRefresh(invocation.directory,60_000);
      clearInterval(beat);
      runs.push({hookMs,context,running,settled,before,head,startup,after:readFileSync(join(invocation.directory,'codebase-memory-index.json'),'utf8'),
       lease:existsSync(join(invocation.directory,'codebase-memory-index-lease.json')),directory:invocation.directory});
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
      write('stdout.log',{message:'The check passes.'});
    }else return activities.executeInvocation(invocation);
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  const always=invocation=>{s.deliver.unshift(always);return respond(invocation);};
  s.deliver.push(always);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    await s.waitFor('the Developer\'s refresh to finish',()=>runs.length>0||undefined,180_000);
    const run=runs[0];
    assert.ok(run.hookMs<6500,`the hook returned in ${run.hookMs} ms, long before the 7 s index finished (it no longer waits for it)`);
    assert.equal(run.running.status,'running',JSON.stringify(run));assert.equal(run.running.graphCommit,run.before,JSON.stringify(run));
    assert.match(run.context,new RegExp(`older commit: graph ${run.before.slice(0,10)}, HEAD ${run.head.slice(0,10)}`));
    const refreshLog=(()=>{try{return readFileSync(join(run.directory,'codebase-memory-refresh.log'),'utf8');}catch{return '(no refresh log)';}})();
    assert.equal(run.settled.status,'refreshed',JSON.stringify(run.settled)+'\n'+refreshLog);assert.equal(run.settled.graphCommit,run.head);
    assert.equal(run.after,run.startup,'the startup receipt is as startup left it (the refresh has its own state)');
    assert.equal(run.lease,false,'no lease is left');
    // The goal continues: its Verifier passes the change.
    await s.waitFor('the review to pass',async()=>s.goalOf(await s.poll(),goal.id)?.outcomes?.some(outcome=>outcome.reviews?.some(review=>review.pass))||undefined,180_000);
    if(process.platform==='win32'||process.env.CRUCIBLE_PROD_CHECKS)
      await s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined,240_000);
    for(const intake of s.store.intakes()){
      const admission=intake.temporalAdmission;
      if(admission?.runId)await s.client.getHandle(admission.workflowId,admission.runId).terminate('Scenario finished').catch(()=>{});
    }
    await s.poll();
  });
});

// Public #73: the project's coverage check read a coverlet report (`branch="True"`) as having no branches at all, so a `minBranches`
// failed with "no branch data" and a ratchet never saw its branch total. The owner runs `crucible setup status --verify-checks` on
// the project (the same command and evaluator a delivery's coverage check uses); it now reads coverlet's totals. This needs no delivery.
test('prod scenario: a project whose coverage command writes a coverlet report is verified with its branch totals',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const writer=`require('node:fs').writeFileSync('coverage.cobertura.xml',${JSON.stringify(coverlet)})`;
  const configure=minBranches=>{
    writeFileSync(s.config,JSON.stringify({id:'sample',repo:'.',target:'main',parallelism:{maxParallelTickets:3},
      checks:[{name:'check',executable:process.execPath,args:['-v']}],
      coverage:{executable:process.execPath,args:['-e',writer],report:'coverage.cobertura.xml',minLines:80,minBranches}}));
    s.git('add','crucible.json');
    s.git('commit','-m','Configure coverage '+minBranches);
  };
  const verify=async()=>JSON.parse((await s.owner(['setup','status','sample','--verify-checks','--json'])).stdout).checks;
  // The scenario needs the worker only to close the harness cleanly: nothing is delivered.
  await withWorker(s,async()=>{
    // The report has 5 of 6 lines and 1 of 2 branches: a 40% minimum passes and a 60% minimum fails on the number, not on "no branch data".
    configure(40);
    const passing=await verify();
    assert.equal(passing.results.find(item=>item.name==='coverage')?.exitCode,0,JSON.stringify(passing));
    assert.equal(passing.results.find(item=>item.name==='coverage')?.failure,undefined,JSON.stringify(passing));
    configure(60);
    const failing=await verify();
    assert.equal(failing.status,'failing');
    assert.match(failing.reason,/coverage failed: branches coverage 50% is below the minimum 60%/);
    assert.doesNotMatch(failing.reason,/no branch/i);
  });
});

// Public #72: with one superagent registered and connected to a live chat, `crucible doctor --json` failed its only required row,
// "Superagent listeners" ("Goals are running. Resume a superagent listener or send a heartbeat."), while Crucible delivered messages to
// that chat and `setup status` said `chat: connected`. The row counted heartbeats alone, and a connected chat sends none. The doctor row
// now counts what the Superagent page counts. The scenario runs a goal (its Developer working, no delivery needed) and asks the same
// function `doctor` uses (superagentListenerRow) with the goals the dashboard shows running.
test('prod scenario: doctor does not fail the superagent listener row while the superagent chat is connected and a goal runs',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const {superagentListenerRow}=await import('../../src/install/installer.ts');
  const {DatabaseSync}=await import('node:sqlite');
  let goal;
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    await s.waitFor('the Developer to work',()=>s.roles.length>0||undefined,120_000);
    const view=await s.waitFor('the goal to show as running',async()=>{
      const polled=await s.poll();
      return polled.running.some(item=>item.id===goal.id)?polled:undefined;
    });
    const running=async()=>view.running.length>0;
    // Registered, no chat, no heartbeat: nothing reaches the superagent, and the row fails with the fix.
    const before=await superagentListenerRow(s.state,running);
    assert.equal(before.row.ok,false);
    assert.match(before.row.note,/Goals are running and no superagent is reachable.*lookout: no chat is connected/);
    // The chat connects; no heartbeat is sent. setup status reports it, and doctor passes the row and says how it is reached.
    s.queue.connectSuperagentChat({name:s.name},'owner-chat',Date.now());
    const agents=JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout).superagent.agents;
    assert.equal(agents.find(agent=>agent.name===s.name)?.chat,'connected');
    const connected=await superagentListenerRow(s.state,running);
    assert.equal(connected.row.ok,true,connected.row.note);
    assert.equal(connected.row.note,'1 of 1 reachable (chat connected).');
    assert.equal(connected.health.listening,0,'the chat sent no heartbeat');
    // A delivery to the chat fails: the page says "Chat unreachable", and the row fails again and says how to reconnect.
    const db=new DatabaseSync(join(s.state,'watcher','queue.sqlite'));
    try{db.prepare("UPDATE watch_superagent_chats SET failure='Message held by permission mode.' WHERE name=?").run(s.name);}finally{db.close();}
    const failed=await superagentListenerRow(s.state,running);
    assert.equal(failed.row.ok,false);
    assert.equal(failed.row.required,true);
    assert.match(failed.row.note,/lookout: its chat is unreachable\. Reconnect it from the chat with crucible superagent connect --session "<current name>" --as lookout/);
    // Reconnecting from the chat clears the failure and the row passes again.
    s.queue.connectSuperagentChat({name:s.name},'owner-chat',Date.now());
    assert.equal((await superagentListenerRow(s.state,running)).row.ok,true);
  });
});

// Public #74: `crucible setup status <project> --verify-checks` ran the project's top-level `mutation` check without HERDR_MUTATION_FILES
// (only the invocation worker set it), so a mutation command that exits non-zero without it was reported "failing, mutation exited with
// code 1" although a delivery passes it. The owner's command now runs it as a delivery does, with an empty list, and says so. No delivery needed.
test('prod scenario: setup status --verify-checks runs the mutation check with HERDR_MUTATION_FILES and reports it as verified with no changed files',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const command=survivors=>`if(process.env.HERDR_MUTATION_FILES===undefined){console.error('HERDR_MUTATION_FILES is required');process.exit(1);}`+
    `if(JSON.parse(process.env.HERDR_MUTATION_FILES).length!==0)process.exit(2);console.log(${JSON.stringify(JSON.stringify(survivors))})`;
  const configure=(survivors,maxSurvivors)=>{
    writeFileSync(s.config,JSON.stringify({id:'sample',repo:'.',target:'main',parallelism:{maxParallelTickets:3},
      checks:[{name:'check',executable:process.execPath,args:['-v']}],
      mutation:{executable:process.execPath,args:['-e',command(survivors)],maxSurvivors}}));
    s.git('add','crucible.json');
    s.git('commit','-m','Configure mutation '+survivors.length);
  };
  const verify=async()=>JSON.parse((await s.owner(['setup','status','sample','--verify-checks','--json'])).stdout).checks;
  await withWorker(s,async()=>{
    configure([],0);
    const passing=await verify();
    const mutation=passing.results.find(item=>item.name==='mutation');
    assert.equal(mutation?.exitCode,0,JSON.stringify(passing));
    assert.match(mutation.note,/Verified with no changed files, not as a full mutation run/);
    assert.notEqual(passing.status,'failing',passing.reason);
    // The report is validated as a delivery does: survivors above maxSurvivors fail it, up to maxSurvivors pass.
    configure(['a.js:3 flipped','b.js:9 removed'],1);
    const surviving=await verify();
    assert.equal(surviving.status,'failing');
    assert.match(surviving.reason,/mutation failed: Mutation check found 2 surviving mutants \(maximum 1\)/);
    configure(['a.js:3 flipped'],1);
    assert.notEqual((await verify()).status,'failing');
  });
});
