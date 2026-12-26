import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import * as activities from '../../src/temporal/activities.mjs';
import {formatCaseBlock} from '../../src/checks/closed-cases.ts';
import {suppliedAssignment} from '../../src/checks/invariant-verdict.ts';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {DatabaseSync} from 'node:sqlite';
import {startGoalWaiters} from '../../src/temporal/planning-recovery.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {assertDelivering,brief,goAsk,grantedRequest,routeQuestion,scenario,withWorker} from './prod-harness.mjs';

// Production scenarios, split from prod-scenarios-2.test.mjs, which reached the per-file time limit (15 min on Windows CI).

// Live run: a superagent's answer closed its own hold while the dashboard poll watched, and the command reported a failure
// ("Claim this event in the current session before acting.") although the answer had worked and the plan had moved on.
test('prod scenario: an answer that closes its own planning hold is reported as applied while the watcher sees it gone',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {request,route,current}=await grantedRequest(s);
    s.replies.push({message:'Should error responses be JSON too?',notes:'Use JSON.',ready:false,ownerPending:true});
    await s.decide(route,'proceed');
    await s.poll();
    const asked=s.planningEvent(current().id);
    assert.ok(asked,'the follow-up question reaches the superagent');
    await s.superagent(['superagent','claim',asked]);
    // The answer moves the question on: the watcher observes the goal without that hold while the planning turn runs, as its
    // continuous polling does in production, and closes the hold under the claimant before its decision finishes applying.
    const reply={message:goAsk,notes:'Use JSON, errors included.',brief,ready:true,start:true,ownerPending:true};
    s.replies.push({toJSON(){
      s.queue.observe({time:new Date().toISOString(),complete:true,active:[current().id],uncertain:[],candidates:[]});
      return reply;
    }});
    await s.decide(asked,'Yes, errors are JSON too.');
    const log=s.queue.superagents.log().filter(row=>row.event===asked);
    assert.ok(log.some(row=>row.action==='answer'&&row.result==='handled'),JSON.stringify(log));
    assert.ok(!log.some(row=>row.result==='failed'),JSON.stringify(log));
    const db=new DatabaseSync(join(s.state,'watcher','queue.sqlite'));
    try{
      const work=db.prepare(`SELECT w.applied,w.handled FROM watch_superagent_work w JOIN watch_events e USING(seq) WHERE e.id=?`).get(asked);
      assert.ok(work.applied!=null&&work.handled!=null,JSON.stringify(work));
    }finally{db.close();}
    assert.ok(current().ready,'the plan moved on');
    // Live run 3: the reply said start while still marking the owner pending. The answering superagent holds the start grant, so
    // the plan starts on its answer. The go question stays open as a planning event; the superagent's "start" closes it and
    // reaches no new planning turn (that turn left the goal "planning / Delivery not started yet").
    await s.waitFor('the delivery workflow to start',()=>current().temporalAdmission?.runId);
    const go=await s.waitFor('the go question to reach the superagent',async()=>{await s.poll();return s.planningEvent(current().id);});
    assert.notEqual(go,asked,'the go is a new event, not the closed one');
    await s.superagent(['superagent','claim',go]);
    await s.decide(go,'start');
    assert.ok(!s.queue.superagents.log().some(row=>row.event===go&&row.result==='failed'));
    await assertDelivering(s,request,current);
    assert.equal(s.store.intakes().filter(intake=>intake.continuationOf===request.id).length,0,'no second planning turn on the running goal');
  });
});

// Live run 3, the same flow when the reply does not start: the plan waits for the go, and the "start" answer reaches delivery.
test('prod scenario: a go answered after a settled plan that did not start reaches delivery',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {request,route,current}=await grantedRequest(s);
    s.replies.push({message:'Should error responses be JSON too?',notes:'Use JSON.',ready:false,ownerPending:true});
    await s.decide(route,'proceed');
    await s.poll();
    const asked=s.planningEvent(current().id);
    assert.ok(asked,'the follow-up question reaches the superagent');
    await s.superagent(['superagent','claim',asked]);
    s.replies.push({message:goAsk,notes:'Use JSON, errors included.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(asked,'Yes, errors are JSON too.');
    assert.ok(current().ready&&!current().start,'the plan waits for the go');
    const go=await s.waitFor('the go question to reach the superagent',async()=>{await s.poll();return s.planningEvent(current().id);});
    assert.notEqual(go,asked,'the go is a new event, not the closed one');
    await s.superagent(['superagent','claim',go]);
    s.replies.push({message:goAsk,notes:'Use JSON, errors included.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(go,'start');
    assert.ok(!s.queue.superagents.log().some(row=>row.event===go&&row.result==='failed'));
    await assertDelivering(s,request,current);
  });
});

// Live run: after the answer to "What observable result should count as acceptance...?" the hold became "The Orchestrator could
// not write a case list after your answer", and the owner's reply and the superagent's answer were both refused with that text.
test('prod scenario: a case-list hold the Orchestrator could not settle takes another answer from the owner and from a superagent',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const vague={outcome:'Add divide(a, b)',acceptance:['It works.'],dependencies:[]};
    const {route,current}=await grantedRequest(s);
    const holdEvent=async question=>{
      const view=await s.poll();
      assert.match(s.goalOf(view,current().id)?.question??'',question);
      const event=s.planningEvent(current().id);
      assert.ok(event,'the hold reaches the superagent');
      await s.superagent(['superagent','claim',event]);
      return event;
    };
    const planned={notes:'Add divide.',brief:vague,ready:true,start:true,ownerPending:true};
    s.replies.push({message:'Starting the change.',...planned});
    await s.decide(route,'proceed');
    const asked=await holdEvent(/What observable result should count as acceptance/);
    // The Orchestrator still writes no case list after the first answer: the hold is exhausted.
    s.replies.push({message:'Starting the change.',...planned});
    await s.decide(asked,'divide(a, b) returns the quotient.');
    const exhausted=await holdEvent(/could not write a case list after your answer/);
    const dashboard=s.goalOf(await s.poll(),current().id);
    assert.ok(dashboard.actions.includes('reply'),JSON.stringify(dashboard.actions));
    // The owner answers again from the dashboard's reply command: it issues a new planning turn, and fails the same way.
    const text=join(s.state,'again.txt');
    writeFileSync(text,'divide(6, 3) returns 2.');
    s.replies.push({message:'Starting the change.',...planned});
    await s.owner(['intake',s.config,text,current().id]);
    await s.waitFor('the retried planning turn',()=>!current().pending);
    const again=await holdEvent(/could not write a case list after your answer/);
    assert.notEqual(again,exhausted);
    // The superagent answers the same hold: the Orchestrator now writes the case list and the plan settles.
    s.replies.push({message:goAsk,notes:'Add divide.',brief:{outcome:'Add divide(a, b)\n\n'+formatCaseBlock(
      [{id:'quotient',text:'divide(6, 3) returns 2.'}]),acceptance:['divide(6, 3) returns 2.'],dependencies:[]},ready:true,start:false,ownerPending:true});
    await s.decide(again,'divide(6, 3) returns 2 and divide(1, 0) throws.');
    const settled=current();
    assert.equal(settled.caseHold,undefined);
    assert.equal(settled.ready,true);
    assert.equal(s.goalOf(await s.poll(),settled.id)?.step,'Plan settled; waiting for your go');
  });
});

// Live run (L2): "Once subtract(a, b) is delivered, add divide(a, b)" was sent while subtract was another goal of the same
// project, and the Orchestrator asked every turn for subtract's job ID because its context never listed the project's goals.
test('prod scenario: a request that waits for another goal of the project names it from the planning context and starts when it is delivered',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [first]=s.store.intakes();
    await s.owner(['delegate',first.id,String(s.store.intake(first.id).revision)]);
    await s.waitFor('the first goal to start',()=>s.roles.length>0);
    // The planner resolves the dependency from the goals its context lists, as the live Orchestrator now can.
    const planner={toJSON(){
      const listed=/"projectGoals":\s*\[[\s\S]*?"id":\s*"([^"]+)"[\s\S]*?"status":\s*"(\w+)"/.exec(s.prompts.at(-1)??'');
      if(!listed)return {message:'Has the first goal been delivered, and what is its job ID?',notes:'Waiting for the ID.',ready:false,ownerPending:true};
      return {message:'Settled. Starting once it is delivered.',notes:'Depends on '+listed[1],brief:{...brief,dependencies:[listed[1]]},ready:true,start:true,ownerPending:false};
    }};
    s.replies.push(planner);
    const text=join(s.state,'dependent.txt');
    writeFileSync(text,'Once the first goal is delivered, also return the status as JSON.');
    // The start is refused for the goal it depends on and the request waits for it.
    const asked=await s.run.async(['intake',s.config,text,'--json']);
    assert.equal(asked.status,0,'a plan that waits for another goal is a success: '+asked.stderr);
    assert.match(asked.stderr+asked.stdout,/"status": "waiting"/);
    assert.match(asked.stderr+asked.stdout,new RegExp(`Starts by itself when goal ${first.id} `));
    const second=s.store.intakes().find(item=>item.id!==first.id);
    const listed=s.prompts.at(-1);
    assert.match(listed,/"projectGoals"/);
    assert.ok(listed.includes(first.id),'the planning context lists the first goal');
    assert.match(listed,/"status":\s*"running"/);
    const current=()=>s.store.intakes().filter(item=>item.id===second.id||item.continuationOf===second.id).at(-1);
    await s.waitFor('the dependent request to wait for the first goal',()=>current().startWait?.goal===first.id);
    assert.equal(current().temporalAdmission?.runId,undefined,'it does not start before the first goal is delivered');
    assert.equal(s.roles.length,1);
    // The live run: a superagent with a start grant answers "proceed" on a planning hold whose plan depends on the running goal.
    // The plan waits and starts by itself: the answer exits 0 and says it is waiting, instead of reporting a failure.
    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
    const viaText=join(s.state,'dependent-superagent.txt');
    writeFileSync(viaText,'Once the first goal is delivered, also return the error status as JSON.');
    await s.superagent(['intake',s.config,viaText,'--json']);
    const third=s.store.intakes().find(item=>![first.id,second.id].includes(item.id)&&!item.continuationOf);
    await s.poll();
    const hold=s.planningEvent(third.id);
    assert.ok(hold,'the route question reaches the superagent');
    await s.superagent(['superagent','claim',hold]);
    s.replies.push(planner);
    const answered=await s.decide(hold,'proceed');
    assert.deepEqual([JSON.parse(answered.stdout).status,JSON.parse(answered.stdout).goal],['waiting',first.id],answered.stdout);
    const thirdNow=()=>s.store.intakes().filter(item=>item.id===third.id||item.continuationOf===third.id).at(-1);
    assert.equal(thirdNow().startWait?.goal,first.id);
    assert.equal(thirdNow().temporalAdmission?.runId,undefined);
    assert.equal(s.roles.length,1);
    s.queue.observe({time:new Date().toISOString(),complete:false,active:[first.id],uncertain:[],candidates:[]});
    s.queue.observe({time:new Date().toISOString(),complete:false,active:[],uncertain:[],candidates:[{key:'ended-'+first.id,
      event:{kind:'goal-ended',goal:first.id,project:'sample',ticket:null,reason:'Goal delivered.',state:'delivered'},stable:true,history:true}]});
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    await s.waitFor('the dependent goal to start',()=>current().temporalAdmission?.runId?current():undefined,30_000);
    await s.waitFor('the second Developer to start',()=>s.roles.length>1);
  });
});

// Live run (L3): a planning hold that got the same answer again and again re-asked the same question, each round a full
// Orchestrator turn. After three identical answers the superagent is not offered the answer and escalates it to the owner.
test('prod scenario: a planning question that comes back after three identical answers is no longer offered to the superagent and goes to the owner',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {route,current}=await grantedRequest(s);
    // The live planner rewords its question every round: only the answers repeat (round-3 review).
    let asked=0;
    const ask=()=>({message:['Has subtract(a, b) been delivered, and what is its job ID?','What is the job ID of the delivered subtract(a, b)?','Which job ID did subtract(a, b) land under?','Please give the job ID for subtract(a, b).'][asked++%4],notes:'Waiting for the ID.',ready:false,ownerPending:true});
    s.replies.push(ask());
    await s.decide(route,'proceed');
    const hold=async()=>{
      await s.poll();
      const event=s.planningEvent(current().id);
      assert.ok(event,'the question reaches the superagent');
      await s.run.async(['superagent','claim',event],s.name);
      return event;
    };
    let event=await hold();
    for(let round=0;round<3;round++){
      const read=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
      assert.ok(read.commands.some(command=>command.startsWith('crucible superagent answer '+event)),`round ${round}: the answer is offered: ${JSON.stringify(read.commands)}`);
      s.replies.push(ask());
      await s.decide(event,'It was delivered a minute ago.');
      event=await hold();
    }
    // Three identical answers have each brought the same question back: the hold goes to the owner.
    const read=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
    assert.ok(!read.commands.some(command=>command.startsWith('crucible superagent answer ')),JSON.stringify(read.commands));
    assert.match(read.ruling??'',/identical answers/);
    assert.match(read.ruling??'',/notify escalate/);
    const file=join(s.state,'again64.json');
    writeFileSync(file,JSON.stringify({decision:'It was delivered a minute ago.',reason:'The person asked.'}));
    const before=s.store.intakes().length;
    const refused=await s.run.async(['superagent','answer',event,file,'--json'],s.name);
    assert.notEqual(refused.status,0,refused.stdout);
    assert.match(refused.stderr+refused.stdout,/identical answers/);
    assert.equal(s.store.intakes().length,before,'no further planning turn was issued');
    assert.equal(s.replies.length,0);
    // The owner still answers it, from the dashboard's reply or the terminal: the cap binds the superagent, not the person.
    assert.ok(s.goalOf(await s.poll(),current().id)?.actions.includes('reply'));
    const ownerRead=JSON.parse((await s.owner(['superagent','brief',event,'--json'])).stdout);
    assert.ok(ownerRead.commands.some(command=>command.startsWith('crucible superagent answer '+event)),`the owner's brief offers the answer: ${JSON.stringify(ownerRead.commands)}`);
    assert.doesNotMatch(ownerRead.ruling??'',/identical answers/);
    s.replies.push(ask());
    const answered=await s.run.async(['superagent','answer',event,file,'--json']);
    assert.equal(answered.status,0,answered.stderr+answered.stdout);
    await s.waitFor('the owner answer to reach a planning turn',()=>s.replies.length===0||undefined);
  });
});

// Round-3 review of #61-64 (L2): the dependency was submitted seconds earlier and is still planning when the dependent is planned.
test('prod scenario: a request that depends on a goal that is still planning waits for it and starts after it is delivered',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [first]=s.store.intakes();
    assert.equal(s.store.intake(first.id).temporalAdmission,undefined,'the first goal has not started: it is still planning');
    const planner={toJSON(){
      const listed=/"projectGoals":\s*\[[\s\S]*?"id":\s*"([^"]+)"[\s\S]*?"status":\s*"(\w+)"/.exec(s.prompts.at(-1)??'');
      if(!listed)return {message:'What is the job ID of the first goal?',notes:'Waiting for the ID.',ready:false,ownerPending:true};
      return {message:'Settled. Starting once it is delivered.',notes:'Depends on '+listed[1],brief:{...brief,dependencies:[listed[1]]},ready:true,start:true,ownerPending:false};
    }};
    s.replies.push(planner);
    const text=join(s.state,'dependent-planning.txt');
    writeFileSync(text,'Once the first goal is delivered, also return the status as JSON.');
    const asked=await s.run.async(['intake',s.config,text,'--json']);
    assert.match(s.prompts.at(-1),/"status":\s*"planning"/,'the planning context lists the first goal as planning');
    assert.equal(asked.status,0,'the wait is a success: '+asked.stderr);
    assert.match(asked.stderr+asked.stdout,/Starts by itself when goal/,'the plan waits instead of returning to its owner');
    const second=s.store.intakes().find(item=>item.id!==first.id);
    const current=()=>s.store.intakes().filter(item=>item.id===second.id||item.continuationOf===second.id).at(-1);
    await s.waitFor('the dependent request to wait for the first goal',()=>current().startWait?.goal===first.id);
    assert.equal(current().temporalAdmission?.runId,undefined);
    assert.doesNotMatch(current().messages.at(-1)?.content??'',/cannot start/,'the plan did not return to its owner');
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    assert.equal(current().temporalAdmission?.runId,undefined,'it still waits while the first goal is only planning');
    assert.ok(current().startWait,'and keeps waiting');
    // The owner's own commands report the wait as a status, not a failure.
    const delegated=await s.owner(['delegate',current().id,String(current().revision)]);
    assert.deepEqual([JSON.parse(delegated.stdout).status,JSON.parse(delegated.stdout).goal],['waiting',first.id],delegated.stdout);
    const rerun=await s.owner(['run','--intake',current().id]);
    assert.equal(JSON.parse(rerun.stdout).started?.status,'waiting',rerun.stdout);
    assert.ok(current().startWait,'the wait is kept');
    // The first goal starts and is delivered; only then does the dependent start.
    await s.owner(['delegate',first.id,String(s.store.intake(first.id).revision)]);
    await s.waitFor('the first goal to start',()=>s.roles.length>0);
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    assert.equal(current().temporalAdmission?.runId,undefined,'it does not start while the first goal runs');
    assert.equal(s.roles.length,1);
    s.queue.observe({time:new Date().toISOString(),complete:false,active:[first.id],uncertain:[],candidates:[]});
    s.queue.observe({time:new Date().toISOString(),complete:false,active:[],uncertain:[],candidates:[{key:'ended-'+first.id,
      event:{kind:'goal-ended',goal:first.id,project:'sample',ticket:null,reason:'Goal delivered.',state:'delivered'},stable:true,history:true}]});
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    await s.waitFor('the dependent goal to start',()=>current().temporalAdmission?.runId?current():undefined,30_000);
    await s.waitFor('the second Developer to start',()=>s.roles.length>1);
  });
});

// Live day-in-the-life run: the host lost power while a goal's Developer was working (SIGKILL of the dashboard and the worker). After
// the reboot the worker found the Developer's process gone and reported it interrupted without a result. The ticket ended Blocked
// ("The Developer ended interrupted with exit code unavailable, without a result"), with no retry, no hold and no way out for the
// owner. The interrupted Developer now runs again in its retained worktree and the goal delivers.
test('prod scenario: the worker and the Developer are killed mid-turn, the host reboots, and the goal still delivers',{timeout:600_000},async t=>{
  const s=await scenario(t);
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const developers=[];
  const respond=async invocation=>{
    const role=invocation.agent?.role;
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
    if(role!=='developer'||developers.length)write('invocation.json',invocation);
    if(role==='developer'){
      developers.push(invocation);
      if(developers.length===1){
        // The power-off: the Developer's process started, wrote part of its work and is gone; the rebooted worker observes no result.
        const adapter=new HerdrAdapter();
        const handle=await adapter.launch({id:invocation.id,directory:invocation.directory,cwd:invocation.cwd,executable:process.execPath,
          args:['-e','setInterval(() => {}, 1000)']});
        await adapter.stop(handle);
        write('invocation.json',invocation);
        writeFileSync(join(invocation.cwd,'partial-work.txt'),'half done');
        return {state:'interrupted',directory:invocation.directory};
      }
      // The retry runs in the same worktree and keeps the work the first run left.
      assert.equal(readFileSync(join(invocation.cwd,'partial-work.txt'),'utf8'),'half done');
      git(invocation.cwd,'add','-A');
      if(git(invocation.cwd,'status','--porcelain'))git(invocation.cwd,'commit','-m','Add the feature');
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
  for(let n=0;n<8;n++)s.deliver.push(respond);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    await s.waitFor('the interrupted Developer to run again',()=>developers.length>1,60_000);
    await s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined,240_000);
    assert.equal(developers.length,2,'the interrupted Developer ran again once');
    assert.notEqual(developers[1].id,developers[0].id,'the interrupted invocation is fenced');
    assert.equal(developers[1].cwd,developers[0].cwd,'in its retained worktree');
    assert.match(readInvocationInput(developers[1])??developers[1].stdin??'',/Recover the interrupted native assignment/);
    const view=await s.poll();
    assert.ok(!view.needsYou.some(item=>item.id===goal.id),'the owner has nothing to answer');
    assert.equal(s.queue.superagents.snapshot().events.filter(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id).length,0);
  });
});

// Round-4 review of #61-64: only a direct two-goal cycle was caught. A plan that waits through goals that wait on one another and
// come back to it waited for ever; it now returns to its owner at once, naming the loop.
test('prod scenario: plans that wait on one another through three goals return the closing plan to its owner instead of waiting for ever',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [first]=s.store.intakes();
    const dependent=async(text,on)=>{
      s.replies.push({message:'Settled. Starting once it is delivered.',notes:'Depends on '+on,brief:{...brief,dependencies:[on]},ready:true,start:true,ownerPending:false});
      const file=join(s.state,'dependent-'+randomUUID()+'.txt');
      writeFileSync(file,text);
      const asked=await s.run.async(['intake',s.config,file,'--json']);
      assert.equal(asked.status,0,'the wait is a success: '+asked.stderr);
      return s.store.intakes().find(item=>!known.has(item.id)&&(known.add(item.id),true));
    };
    const known=new Set([first.id]);
    const second=await dependent('Once the first goal is delivered, also return the status as JSON.',first.id);
    const third=await dependent('Once the second goal is delivered, also print a summary.',second.id);
    const current=id=>s.store.intakes().filter(item=>item.id===id||item.continuationOf===id).at(-1);
    await s.waitFor('both dependents to wait',()=>current(second.id).startWait?.goal===first.id&&current(third.id).startWait?.goal===second.id);
    // The first goal's plan is revised to wait for the third: first -> third -> second -> first, with nobody able to start.
    const planned=current(first.id);
    s.store.updateIntake(planned.id,planned.revision,{brief:{...planned.brief,dependencies:[third.id]}});
    const delegated=await s.run.async(['delegate',first.id,String(current(first.id).revision)]);
    assert.notEqual(delegated.status,0,'the closing plan does not wait');
    assert.match(delegated.stderr+delegated.stdout,/depends on itself through/);
    assert.equal(current(first.id).startWait,undefined);
    assert.equal(current(first.id).temporalAdmission?.runId,undefined);
    assert.match(delegated.stderr+delegated.stdout,/The plan returns to its owner to decide/);
    assert.equal(s.roles.length,0,'nothing started');
  });
});
