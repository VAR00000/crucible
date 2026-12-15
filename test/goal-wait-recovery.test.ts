import './require-harness.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {WatchQueue} from '../src/watch-queue.ts';
import {deliveryState} from '../src/delivery-start.ts';
import {unresolvedGoalDependencies} from '../src/goal-dependencies.ts';
import {startGoalWaiters} from '../src/temporal/planning-recovery.ts';
import {fixtureGit} from './superagent-fixture.ts';

const binding={namespace:'fixture',taskQueue:'fixture',address:'127.0.0.1:7233'};

function setup(t:TestContext){
  const state=mkdtempSync(join(tmpdir(),'hf-goal-wait-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'fixture',repo,target:'main',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const planned=(text:string,dependencies:string[],start:boolean,extra:Record<string,unknown>={})=>{
    const intake=store.createIntake('fixture',text,extra as never);
    const request={...binding,revision:intake.revision,workflowType:'intakeTurnWorkflow' as const,fingerprint:'planning-'+text};
    const turn=store.recordTemporalAdmission(intake.id,request);
    assert.ok(store.claimTemporalStart(intake.id,turn.workflowId));
    const time=Date.now().toString(16).padStart(12,'0');
    store.recordTemporalAdmission(intake.id,request,time.slice(0,8)+'-'+time.slice(8)+'-7000-8000-'+randomBytes(6).toString('hex'));
    return store.updateIntake(intake.id,intake.revision,{ready:true,pending:false,start,
      messages:[...store.intake(intake.id).messages,{role:'assistant',content:'Plan settled.',ownerPending:!start}],
      temporalBackend:{commands:{},frozenPermissions:true},
      brief:{outcome:caseOutcome(text,'Verified'),acceptance:['Verified'],dependencies}});
  };
  const running=planned('Land the library',[],true);
  const admission=store.recordTemporalAdmission(running.id,{...binding,revision:running.revision,workflowType:'goalWorkflow',fingerprint:'delivery'});
  assert.ok(store.claimTemporalStart(running.id,admission.workflowId));
  const wait=(id:string)=>store.updateIntake(id,store.intake(id).revision,{startWait:{goal:running.id,title:'Land the library',since:new Date().toISOString()},start:true});
  const deliver=()=>{
    const queue=new WatchQueue(state);
    try{
      queue.observe({time:new Date().toISOString(),complete:false,active:[running.id],uncertain:[],candidates:[]});
      queue.observe({time:new Date().toISOString(),complete:false,active:[],uncertain:[],candidates:[{key:'ended-'+running.id,
        event:{kind:'goal-ended',goal:running.id,project:'fixture',ticket:null,reason:'Goal delivered.',state:'delivered'},stable:true,history:true}]});
    }finally{queue.close();}
  };
  return {state,repo,store,planned,running,wait,deliver};
}

test('a reply to a waiting plan ends the wait: it does not start by itself and logs no error loop (public #58)',async t=>{
  const {state,store,planned,wait,deliver}=setup(t);
  const plan=wait(planned('Use the library',[store.intakes()[0]!.id],true).id);
  assert.equal(deliveryState(plan).kind,'waiting');
  const replied=store.requestIntakeMessage(plan.id,'Actually, change the approach.');
  assert.equal(replied.startWait,undefined);
  assert.equal(replied.start,false);
  assert.notEqual(deliveryState(replied).kind,'waiting');
  deliver();
  const errors:unknown[]=[];
  // Re-planning (pending), then settled again without a start: neither starts nor errors once the goal is delivered.
  await startGoalWaiters(store,state,binding,new AbortController().signal,(_event,detail)=>errors.push(detail.detail!));
  store.updateIntake(plan.id,store.intake(plan.id).revision,{pending:false,ready:true,start:false,
    brief:{...store.intake(plan.id).brief!,dependencies:[]}});
  await startGoalWaiters(store,state,binding,new AbortController().signal,(_event,detail)=>errors.push(detail.detail!));
  assert.equal(store.intake(plan.id).temporalAdmission,undefined);
  assert.deepEqual([...errors],[]);
  // Defence in depth: leftover wait on a plan that is re-planning or not asked to start is skipped, not retried.
  store.updateIntake(plan.id,store.intake(plan.id).revision,{startWait:{goal:'x',title:'x',since:'now'},ready:false});
  await startGoalWaiters(store,state,binding,new AbortController().signal,(_event,detail)=>errors.push(detail.detail!));
  assert.deepEqual([...errors],[]);
  assert.notEqual(deliveryState(store.intake(plan.id)).kind,'waiting');
});

test('a plan waiting on a goal resolves it from the store ticket settlement when the watcher has no record (public #58)',async t=>{
  const {state,repo,store,planned,running}=setup(t);
  const plan=planned('Use the library',[running.id],true);
  // No watcher queue file at all: the goal has an admission and no end, so the plan waits.
  assert.deepEqual(unresolvedGoalDependencies(store,state,plan).map(item=>item.kind),['wait']);
  assert.equal(store.claimTicket({intake:running.id,outcome:'o1',title:'t',ticket:{url:'https://example.test/1',number:1} as never}),true);
  const binding=store.tickets(running.id)[0]!;
  store.saveTicket({...binding,settlement:{outcome:'Delivered',closed:true,commit:execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim(),at:new Date().toISOString()}});
  assert.deepEqual(unresolvedGoalDependencies(store,state,plan),[]);
});

test('the waiting-start retry returns a superagent-admitted plan to the owner when its start grant no longer holds (public #58)',async t=>{
  const {state,store,planned,running,wait,deliver}=setup(t);
  const admitted=planned('Use the library',[running.id],true,{superagent:{name:'lookout',credential:'c1',checksHash:'a',permissionsHash:'b'}});
  const plan=wait(admitted.id);
  deliver();
  await startGoalWaiters(store,state,binding,new AbortController().signal);
  const returned=store.intake(plan.id);
  assert.equal(returned.startWait,undefined);
  assert.equal(returned.start,false);
  assert.equal(returned.temporalAdmission,undefined);
  assert.match(returned.messages.at(-1)?.content??'',/start grant of superagent lookout that admitted it no longer holds/);
  assert.equal(returned.messages.at(-1)?.ownerPending,true);
});
