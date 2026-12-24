import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {goalOrchestrator} from '../src/work/goal-orchestrator.ts';
import {superagentBrief} from '../src/superagent/superagent-brief.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {cliDouble,fixture,fixtureGit,limits} from './superagent-fixture.ts';
import {requireHookFixtureRoot} from './watch-fixtures.ts';

// Public #63: a superagent learns from a goal alone how to ask its Orchestrator.
function setup(t:Parameters<typeof fixture>[0]){
  const {state,queue}=fixture(t,requireHookFixtureRoot()),token='sa_'+randomBytes(32).toString('base64url');
  const project={id:'sample',repo:fixtureGit(state).repo,target:'main',checks:[]};
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject(project);
  ensureTemporalRoute(store,project);
  const goal=store.createIntake(project.id,'Hold a ticket.',{project});
  store.close();
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  const run=cliDouble(state,{
    './temporal-assignment-status.ts':`export const activeWorkerIntake=async()=>undefined,inspectTemporalIntake=async()=>({status:'RUNNING'}),
      temporalConversationStatus=async()=>({status:'RUNNING'});`,
  },token,queue.state);
  return {state,queue,goal,run};
}

test('status names the route to the Orchestrator, with and without --intake',async t=>{
  const {run,goal}=setup(t);
  const all=JSON.parse(run(['status','--json'],'lookout').stdout);
  assert.deepEqual(all.goals.find((item:{intake:string})=>item.intake===goal.id).orchestrator,goalOrchestrator);
  assert.deepEqual(JSON.parse(run(['status','--intake',goal.id,'--json'],'lookout').stdout).orchestrator,goalOrchestrator);
  assert.match(goalOrchestrator.ask.note,/crucible intake <project\.json> <message\.txt>/);
});

test('the hold brief offers a ready crucible intake for an owner-authority holder only',async t=>{
  const {state,queue,goal}=setup(t);
  queue.observe({time:new Date().toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:[{key:'hold',stable:true,hold:'H1',holdType:'final-review',
    event:{kind:'needs-owner',project:'sample',goal:goal.id,ticket:null,reason:'Final review is held.'}}]});
  const event=queue.superagents.snapshot().events.find(item=>item.event.goal===goal.id)!.event.id;
  const actor={name:'lookout',run:randomUUID()};
  queue.superagents.enrolHold(event,actor);
  const brief=await superagentBrief(state,queue.superagents,event,actor);
  const ask=brief.commands.filter(command=>/^crucible intake /.test(command));
  assert.equal(ask.length,1,JSON.stringify(brief.commands));
  assert.match(ask[0]!,/^crucible intake ".*" message\.txt --as "lookout"/);
  assert.deepEqual(brief.orchestrator,goalOrchestrator);
  // Without owner authority the brief offers no Ask line.
  queue.superagents.permissions('lookout',[],['owner'],{project:'sample'});
  const plain=await superagentBrief(state,queue.superagents,event,actor);
  assert.equal(plain.commands.some(command=>/^crucible intake /.test(command)),false);
  assert.equal(plain.orchestrator,undefined);
});

test('the commands of the planner chat say what replaced them',async t=>{
  const {run,goal}=setup(t);
  for(const command of [['chat'],['send',goal.id,'message.txt']]){
    const done=run(command,'lookout');
    assert.notEqual(done.status,0);
    assert.match(done.stderr,/crucible intake/);
  }
});

// Round-3 review of #64: a superagent's `run --intake` restores the worker only, and says the start was not issued.
test('run --intake by a superagent on a settled plan whose start ended says the worker is restored but the start was not issued',async t=>{
  const {state,queue,goal}=setup(t);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.updateIntake(goal.id,store.intake(goal.id).revision,{ready:true,pending:false,start:true,deliveryStartFailure:'The admission has no record of an issued workflow start.',
    brief:{summary:'Do it.',requirements:['Do it.'],acceptance:['It is done.'],checks:[]} as never});
  store.close();
  const token='sa_'+randomBytes(32).toString('base64url');
  queue.installSuperagent({name:'plain',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  const run=cliDouble(state,{
    './temporal-delegation.ts':`export const restoreTemporalWorker=async()=>true;`,
    './temporal-assignment-status.ts':`export const activeWorkerIntake=async()=>undefined,inspectTemporalIntake=async()=>({status:'RUNNING'}),observeCleanupGoal=async()=>undefined;`,
  },token,queue.state);
  const done=run(['run','--intake',goal.id],'plain');
  assert.equal(done.status,0,done.stderr+done.stdout);
  const report=JSON.parse(done.stdout);
  assert.equal(report.worker,'ready');
  assert.match(report.note,/start was not issued.*crucible run --intake .*start answer/s);
});
