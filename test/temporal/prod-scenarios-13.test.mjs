import '../require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {startGoalWaiters} from '../../src/temporal/planning-recovery.ts';
import {brief,goAsk,routeQuestion,scenario,withWorker} from './prod-harness.mjs';

// Production scenarios, split from prod-scenarios-2.test.mjs: an update that is running refuses a start. They hold the update marker of this
// checkout, which refuses the starts of every other test too, so this file runs alone (SERIAL_FILES in test/full-suite.ts).

// Public #64, as the owner saw it: a settled plan named another goal as a dependency, the Factory was updated while it
// waited, the dependency was delivered, and the plan never started: "Delivery admission stalled", and neither the planning
// event nor `crucible run` could start it. The update (an activation in progress) refuses the start the worker makes when
// the dependency lands; that start is now retried until it is admitted, a start that ended is re-issued from the same
// settled plan by `crucible superagent answer` or `crucible run`, and the hold says so.
async function dependentPlan64(s){
  s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
  await s.owner(['intake',s.config,s.request,'--json']);
  const [running]=s.store.intakes();
  await s.owner(['delegate',running.id,String(s.store.intake(running.id).revision)]);
  await s.waitFor('the Developer to start',()=>s.roles.length>0);
  await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
  s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
  // The same words would be refused as a repeat of the running goal.
  writeFileSync(s.request,'Then use JSON in the export too.');
  await s.superagent(['intake',s.config,s.request,'--json']);
  const request=s.store.intakes().find(item=>item.id!==running.id);
  await s.poll();
  const route=s.planningEvent(request.id);
  await s.superagent(['superagent','claim',route]);
  s.replies.push({message:'Settled. Starting.',notes:'Use JSON.',brief:{...brief,dependencies:[running.id]},ready:true,start:true,ownerPending:false});
  const file=join(s.state,'proceed64.json');
  writeFileSync(file,JSON.stringify({decision:'proceed',reason:'The person asked for it in the chat.'}));
  // A plan that waits on a goal is a success: the answer exits 0 and says what it waits on.
  const waiting=await s.run.async(['superagent','answer',route,file,'--json'],s.name);
  assert.equal(waiting.status,0,waiting.stderr);
  assert.equal(JSON.parse(waiting.stdout).status,'waiting',waiting.stdout);
  const current=()=>s.store.intakes().filter(item=>item.id===request.id||item.continuationOf===request.id).at(-1);
  assert.equal(current().startWait?.goal,running.id);
  const delivered=()=>{
    s.queue.observe({time:new Date().toISOString(),complete:false,active:[running.id],uncertain:[],candidates:[]});
    s.queue.observe({time:new Date().toISOString(),complete:false,active:[],uncertain:[],candidates:[{key:'ended-'+running.id,
      event:{kind:'goal-ended',goal:running.id,project:'sample',ticket:null,reason:'Goal delivered.',state:'delivered'},stable:true,history:true}]});
  };
  // The activation marker of `crucible update`: every start of a goal is refused while it holds.
  const marker=join(dirname(fileURLToPath(import.meta.url)),'..','..','.factory','activate.lock');
  const updating={begin:()=>{mkdirSync(dirname(marker),{recursive:true});writeFileSync(marker,'update');},end:()=>rmSync(marker,{force:true})};
  return {running,request,current,delivered,updating};
}

test('prod scenario: a plan that waited on a goal starts when it is delivered even though an update refused the first start',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {current,delivered,updating}=await dependentPlan64(s);
    const errors=[];
    const pass=()=>startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,(_event,detail)=>errors.push(detail.detail));
    delivered();
    updating.begin();
    t.after(()=>updating.end());
    await pass();
    assert.match(errors.at(-1)??'',/activation is in progress/);
    assert.equal(current().temporalAdmission,undefined);
    assert.equal(current().start,true,'the start stays asked for');
    const view=await s.poll();
    assert.doesNotMatch(s.goalOf(view,current().id)?.step??'',/waiting on goal/,'the goal it waited for has landed');
    updating.end();
    await pass();
    const started=await s.waitFor('the dependent goal to start',()=>current().temporalAdmission?.runId?current():undefined,30_000);
    assert.equal(started.startWait,undefined);
    assert.equal(started.deliveryStartFailure,undefined);
    await s.waitFor('the second Developer to start',()=>s.roles.length>1);
  });
});

test('prod scenario: a settled plan whose start ended is started again by the planning event and by crucible run',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {request,current,delivered,updating}=await dependentPlan64(s);
    delivered();
    updating.begin();
    t.after(()=>updating.end());
    const {recoverPlanningTurns}=await import('../../src/temporal/planning-recovery.ts');
    const stall=()=>{
      const intake=current();
      s.store.updateIntake(intake.id,intake.revision,{deliveryStartAt:Date.now()-60*60_000});
    };
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    // The start stalls while the update runs: it is re-issued once, then ends.
    for(let attempt=0;attempt<2;attempt++){
      stall();
      await recoverPlanningTurns(s.store,s.client,s.binding,new AbortController().signal);
    }
    const ended=current();
    assert.match(ended.deliveryStartFailure??'',/no record of an issued workflow start/);
    assert.equal(ended.temporalAdmission,undefined);
    const status=JSON.parse((await s.owner(['status','--intake',ended.id])).stdout);
    assert.equal(status.status,'DELIVERY_START_ENDED');
    updating.end();

    // The planning event of the ended start offers the start that works, in the brief and in the answer.
    const view=await s.poll();
    assert.equal(s.goalOf(view,ended.id)?.step,'Delivery admission stalled');
    const event=s.planningEvent(ended.id);
    assert.ok(event,'the ended start raises a planning event');
    await s.superagent(['superagent','claim',event]);
    const read=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
    assert.ok(read.commands.some(command=>command.startsWith('crucible superagent answer '+event)),JSON.stringify(read.commands));
    assert.match(read.ruling??'',/start/i);
    await s.decide(event,'start');
    const started=await s.waitFor('the dependent goal to start',()=>current().temporalAdmission?.runId?current():undefined,30_000);
    assert.equal(started.deliveryStartFailure,undefined);
    assert.equal(s.planningEvent(request.id),undefined,'the plan event is handled');
    await s.waitFor('the second Developer to start',()=>s.roles.length>1);
  });
});

test('prod scenario: crucible run starts a settled plan whose start ended, or names the command that does',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {current,delivered,updating}=await dependentPlan64(s);
    delivered();
    updating.begin();
    t.after(()=>updating.end());
    const {recoverPlanningTurns}=await import('../../src/temporal/planning-recovery.ts');
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    for(let attempt=0;attempt<2;attempt++){
      const intake=current();
      s.store.updateIntake(intake.id,intake.revision,{deliveryStartAt:Date.now()-60*60_000});
      await recoverPlanningTurns(s.store,s.client,s.binding,new AbortController().signal);
    }
    const ended=current();
    assert.ok(ended.deliveryStartFailure);
    // While the update still runs the start is refused, and the refusal names the command to run afterwards.
    const refused=await s.run.async(['run','--intake',ended.id]);
    assert.notEqual(refused.status,0,refused.stdout);
    assert.match(refused.stderr,/activation is in progress/);
    assert.match(refused.stderr,new RegExp('crucible run --intake '+ended.id));
    updating.end();
    const rerun=await s.owner(['run','--intake',ended.id]);
    assert.match(rerun.stdout,/"worker": "ready"/);
    const started=await s.waitFor('the dependent goal to start',()=>current().temporalAdmission?.runId?current():undefined,30_000);
    assert.equal(started.deliveryStartFailure,undefined);
  });
});

// Round-2 review of #64: `crucible run --intake` started a settled plan whose start ended for any superagent holding the
// default `restart` permission, a restart answer started on any reply, and an owner-cancelled start could be restarted.
test('prod scenario: only the owner starts an ended plan with crucible run, and only a start answer restarts it from the planning event',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {request,current,delivered,updating}=await dependentPlan64(s);
    delivered();
    updating.begin();
    t.after(()=>updating.end());
    const {recoverPlanningTurns}=await import('../../src/temporal/planning-recovery.ts');
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    for(let attempt=0;attempt<2;attempt++){
      const intake=current();
      s.store.updateIntake(intake.id,intake.revision,{deliveryStartAt:Date.now()-60*60_000});
      await recoverPlanningTurns(s.store,s.client,s.binding,new AbortController().signal);
    }
    assert.ok(current().deliveryStartFailure);
    updating.end();
    // A superagent with only the default permissions (restart, no start grant) does not start the plan.
    await s.owner(['superagent','permissions',s.name,'--revoke','start','--project','sample']);
    const plain=await s.run.async(['run','--intake',current().id],s.name);
    assert.equal(current().temporalAdmission,undefined,plain.stdout+plain.stderr);
    assert.doesNotMatch(plain.stdout,/"started"/);
    // The start grant that admitted the request restarts it with a start answer, not with any reply.
    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    await s.poll();
    const event=s.planningEvent(request.id);
    assert.ok(event,'the ended start raises a planning event');
    await s.superagent(['superagent','claim',event]);
    const reply=join(s.state,'reply64.json');
    writeFileSync(reply,JSON.stringify({decision:'looks fine, thanks',reason:'The person asked.'}));
    const stray=await s.run.async(['superagent','answer',event,reply,'--json'],s.name);
    assert.notEqual(stray.status,0,stray.stdout);
    assert.match(stray.stderr+stray.stdout,/start/i);
    assert.equal(current().temporalAdmission,undefined);
    // An owner-cancelled start is not restarted by anyone but a new request: no start answer, no run, no restart offer.
    const cancelled=current();
    s.store.updateIntake(cancelled.id,cancelled.revision,{deliveryStartFailure:'Delivery was cancelled before it started.'});
    await s.poll();
    const again=s.planningEvent(request.id)??event;
    await s.run.async(['superagent','claim',again],s.name);
    const brief64=await s.run.async(['superagent','brief',again,'--json'],s.name);
    assert.doesNotMatch(brief64.stdout,/ended before any workflow was issued/);
    writeFileSync(reply,JSON.stringify({decision:'start',reason:'The person asked.'}));
    const refused=await s.run.async(['superagent','answer',again,reply,'--json'],s.name);
    assert.notEqual(refused.status,0,refused.stdout);
    assert.equal(current().temporalAdmission,undefined);
    const owner=await s.run.async(['run','--intake',current().id]);
    assert.equal(current().temporalAdmission,undefined,owner.stdout+owner.stderr);
  });
});
