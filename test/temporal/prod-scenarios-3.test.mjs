import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {startGrantFreshness} from '../../src/superagent/superagent-start.ts';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Context} from '@temporalio/activity';
import * as activities from '../../src/temporal/activities.mjs';
import {suppliedAssignment} from '../../src/checks/invariant-verdict.ts';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {brief,goAsk,neededMeasures,routeQuestion,scenario,withWorker} from './prod-harness.mjs';
import {stuckNote} from './prod-stuck-note.mjs';

// Live day-in-the-life run: the host lost power while goal "divide" was at "Checks starting". After the reboot the worker came up, but the
// goal stayed at "Checks starting" for good: the check's wrapper was gone with no result and its owner record named a dead process. The
// check whose process vanished now runs again as a new invocation, the dead owner record is pruned, and the goal delivers.
test('prod scenario: the host loses power while the checks start, reboots, and the check runs again and the goal delivers',{timeout:600_000},async t=>{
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
    // The next worker start prunes what the power-off left: the owner record names no live process or job. The records are shared by
    // the whole machine, so a worker of another test file may have pruned it already.
    pruneDeadCheckOwners();
    assert.equal(existsSync(owner),false);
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
      // The required check passes without running: it is not what this scenario is about.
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
        if(!changed){
          changed=true;
          writeConfig(invocation.cwd,removes?[check('check')]:[check('check'),check('extra'),check('lint'),check('types')]);
        }
        git(invocation.cwd,'add','-A');
        git(invocation.cwd,'commit','-m','Add the part');
        write('stdout.log',{message:'Done.'});
      }else if(role==='verifier'){
        const candidate=git(invocation.cwd,'rev-parse','HEAD'),task=suppliedAssignment(readInvocationInput(invocation));
        write('stdout.log',invocation.finalReviewAttempt==='single'?{candidate,pass:true,findings:[],conformance:[],evidence:['Observed the change'],goalEvidence:['The change is on the candidate']}:
          {candidate,pass:true,findings:[],...neededMeasures(readInvocationInput(invocation)),evidence:['Observed the change'],criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))});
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
    const goal=async()=>{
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
      await s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===started.id&&item.state==='delivered')||undefined,240_000);
      return started.id;
    };
    await withWorker(s,async()=>{
      await permissions('--grant','start','--project','sample');
      assert.equal(await freshness(),undefined,'the grant holds before any goal');
      // The chat approves a goal; its delivery changes the checks and the start grant goes stale.
      await goal();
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
