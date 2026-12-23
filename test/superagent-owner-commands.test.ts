import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {cliDouble,fixture,fixtureGit,limits} from './superagent-fixture.ts';
import {requireHookFixtureRoot} from './watch-fixtures.ts';

// Public #56 and #54: a superagent acts on a held ticket by command, without an enrolled event.
function setup(t:Parameters<typeof fixture>[0],scope:{project?:string}={},decision='async()=>undefined'){
  const {state,queue}=fixture(t,requireHookFixtureRoot()),token='sa_'+randomBytes(32).toString('base64url');
  const project={id:'sample',repo:fixtureGit(state).repo,target:'main',checks:[]};
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject(project);
  ensureTemporalRoute(store,project);
  const goal=store.createIntake(project.id,'Hold a ticket.',{project});
  store.close();
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits,...scope});
  const run=cliDouble(state,{
    './temporal-assignment-status.ts':`
      export const requestTemporalRecheck=async()=>({status:'recheck-requested'});
      export const activeWorkerIntake=async()=>undefined;
      export const requestTemporalSuperagentDecision=${decision};
    `,
    './foreground-send.ts':`export const sendForeground=async(_state,request)=>({id:request.id,session:request.session,status:'accepted'});`,
  },token,queue.state);
  return {state,queue,goal,run};
}

test('a superagent holding recheck re-checks a held ticket with no enrolled event, recording actor and reason',async t=>{
  const {queue,goal,run}=setup(t);
  queue.superagents.permissions('lookout',[],['recheck']);
  await queue.requirePrivateSuperagentQueue();
  const refused=run(['recheck','--intake',goal.id,'capture','--reason','Evidence restored.'],'lookout');
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/Missing permission 'recheck'.*crucible superagent permissions lookout --grant recheck/s);
  queue.superagents.permissions('lookout',['recheck'],[]);
  const missingReason=run(['recheck','--intake',goal.id,'capture'],'lookout');
  assert.equal(missingReason.status,1);
  assert.match(missingReason.stderr,/reason/i);
  const done=run(['recheck','--intake',goal.id,'capture','--reason','Evidence restored.'],'lookout');
  assert.equal(done.status,0,done.stderr);
  assert.match(done.stdout,/recheck-requested/);
  const row=queue.superagents.log('lookout').find(item=>item.action==='recheck'&&item.result==='ok');
  assert.ok(row,JSON.stringify(queue.superagents.log('lookout')));
  assert.equal(row.reason,'Evidence restored.');
  assert.equal(row.goal,goal.id);
});

test('a project-scoped superagent is refused a re-check outside its scope, naming the scope and who changes it',async t=>{
  const {queue,goal,run}=setup(t,{project:'elsewhere'});
  queue.superagents.permissions('lookout',['recheck'],[]);
  await queue.requirePrivateSuperagentQueue();
  const refused=run(['recheck','--intake',goal.id,'capture','--reason','Try.'],'lookout');
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/scope.*elsewhere.*owner.*superagent scope/s);
});

test('owner authority lets a superagent send to the Orchestrator, owner-only otherwise',async t=>{
  const {state,queue,goal,run}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  const message=join(state,'message.txt');
  writeFileSync(message,'Please restore the reviewer.');
  const args=['send',goal.id,randomUUID(),randomUUID(),message,'--reason','Reviewer evidence is missing.'];
  const refused=run(args,'lookout');
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/Missing permission 'owner'.*from their own terminal/s);
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  const owned=run(args,'lookout');
  assert.equal(owned.status,0,owned.stderr+owned.stdout);
  const log=queue.superagents.log('lookout');
  assert.ok(log.some(row=>row.action==='send'&&row.authority==='owner'&&row.result==='ok'&&row.reason?.includes('Reviewer evidence is missing.')),JSON.stringify(log));
});

test('an identity releases its own claim made under an earlier run',async t=>{
  const {queue}=setup(t);
  queue.observe({time:new Date().toISOString(),complete:true,active:['t1'],uncertain:[],candidates:[{key:'hold',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
    event:{kind:'needs-owner',project:'sample',goal:'t1',ticket:'#42',reason:'A ticket needs an owner decision.'}}]});
  const event=queue.superagents.snapshot().events.find(item=>item.event.goal==='t1')!.event.id;
  queue.superagents.claim(event,{name:'lookout',run:randomUUID()});
  queue.superagents.release(event,{name:'lookout',run:randomUUID()});
  assert.equal(queue.superagents.event(event).work?.claim_name??null,null);
});

// A held ticket's event is settled through the fenced decision path, whether or not this identity enrolled it.
function hold(queue:ReturnType<typeof setup>['queue'],goal:string){
  queue.observe({time:new Date().toISOString(),complete:true,active:[goal],uncertain:[],candidates:[{key:'hold',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
    event:{kind:'needs-owner',project:'sample',goal,ticket:'#42',reason:'A ticket needs an owner decision.'}}]});
  return queue.superagents.snapshot().events.find(item=>item.event.goal===goal)!.event.id;
}

test('an event-free re-check is refused while another identity holds the claim, naming it',async t=>{
  const {state,queue,goal,run}=setup(t);
  queue.superagents.permissions('lookout',['recheck'],[]);
  queue.installSuperagent({name:'rival',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('sa_'+randomBytes(32).toString('base64url')),...limits});
  await queue.requirePrivateSuperagentQueue();
  const event=hold(queue,goal.id);
  queue.superagents.claim(event,{name:'rival',run:randomUUID()});
  const refused=run(['recheck','--intake',goal.id,'capture','--reason','Evidence restored.'],'lookout');
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/being handled by rival/);
  assert.equal(queue.superagents.event(event).work?.handled??null,null);
  assert.ok(state);
});

test('an event-free re-check enrols the caller and settles the open hold event',async t=>{
  const {queue,goal,run}=setup(t);
  queue.superagents.permissions('lookout',['recheck'],[]);
  await queue.requirePrivateSuperagentQueue();
  const event=hold(queue,goal.id);
  const done=run(['recheck','--intake',goal.id,'capture','--reason','Evidence restored.'],'lookout');
  assert.equal(done.status,0,done.stderr+done.stdout);
  assert.match(done.stdout,/handled/);
  const target=queue.superagents.event(event);
  assert.ok(target.work?.handled!=null,'the event is settled');
  assert.equal(target.resolution?.actor,'lookout');
  assert.ok(queue.superagents.log('lookout').some(row=>row.action==='recheck'&&row.event===event&&row.reason==='Evidence restored.'));
});

// Public #56 (review): an identity registered after the hold was raised can still re-check it without an enrolled event.
function lateIdentity(queue:ReturnType<typeof setup>['queue'],state:string,name:string){
  const token='sa_'+randomBytes(32).toString('base64url');
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits,events:['goal-ended']},Date.now()+60_000);
  // Registered after the hold, listening for other kinds: no delivery row exists, and admit() would refuse its age and kind.
  queue.superagents.permissions(name,['recheck'],[]);
  return cliDouble(state,{
    './temporal-assignment-status.ts':`
      export const requestTemporalRecheck=async()=>({status:'recheck-requested'});
      export const activeWorkerIntake=async()=>undefined;
      export const requestTemporalSuperagentDecision=async()=>undefined;
    `,
  },token,queue.state);
}

test('an identity with recheck registered after the hold was raised re-checks it event-free; another identity\'s live claim still refuses',async t=>{
  const {state,queue,goal}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  const event=hold(queue,goal.id);
  const late=lateIdentity(queue,state,'latecomer');
  assert.match(queue.superagents.admit('latecomer',1,queue.superagents.event(event).event,Date.now())??'',/does not listen|predates/);
  queue.installSuperagent({name:'rival',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('sa_'+randomBytes(32).toString('base64url')),...limits});
  queue.superagents.claim(event,{name:'rival',run:randomUUID()});
  const refused=late(['recheck','--intake',goal.id,'capture','--reason','Evidence restored.'],'latecomer');
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/being handled by rival/);
  assert.equal(queue.superagents.event(event).work?.handled??null,null);
  queue.superagents.release(event,{name:'rival',run:queue.superagents.event(event).work!.claim_run!});
  const done=late(['recheck','--intake',goal.id,'capture','--reason','Evidence restored.'],'latecomer');
  assert.equal(done.status,0,done.stderr+done.stdout);
  assert.equal(queue.superagents.event(event).resolution?.actor,'latecomer');
});

test('an event-free re-check whose decision failed while applying keeps its decision fence (review M1)',async t=>{
  const {queue,goal,run}=setup(t,{},"async()=>{throw Error('worker unreachable');}");
  queue.superagents.permissions('lookout',['recheck'],[]);
  await queue.requirePrivateSuperagentQueue();
  const event=hold(queue,goal.id);
  const failed=run(['recheck','--intake',goal.id,'capture','--reason','Evidence restored.'],'lookout');
  assert.equal(failed.status,1,failed.stdout);
  assert.match(failed.stderr,/worker unreachable/);
  // The recorded intent stays as the fence: no release abandons it while a workflow update may still be in flight.
  assert.ok(queue.superagents.event(event).work?.intent,'the decision intent is kept');
  assert.ok(!queue.superagents.log('lookout').some(row=>row.event===event&&row.result==='abandoned'),JSON.stringify(queue.superagents.log('lookout')));
});

test('a decision superseded after it applied is a recorded failure, not "nothing changed" (review M2)',async()=>{
  const {runSuperagentDecision,recordedDecisionFailures}=await import('../src/superagent/superagent-actions.ts');
  const actor={name:'lookout',run:randomUUID()};
  const decision={action:'recheck' as const,decision:'Re-check the same candidate.',reason:'r'};
  const stub=(resolver?:string)=>({
    beginDecision:()=>({target:{},decision,attempt:1}),
    assertAttempt:()=>undefined,
    finishDecision:()=>false,
    event:()=>({resolution:resolver?{actor:resolver,at:'t',decision:'d'}:undefined}),
    assertNotResolvedByAnother:(resolution:{actor:string;at:string;decision:string}|undefined)=>{
      if(resolution&&resolution.actor!==actor.name)throw Error(`Already resolved by ${resolution.actor}`);
    },
  }) as never;
  for(const resolver of [undefined,'someone-else']){
    const error=await runSuperagentDecision(stub(resolver),'evt',actor as never,decision as never,async()=>{}).then(()=>undefined,error=>error);
    assert.ok(error instanceof Error,String(resolver));
    assert.ok(recordedDecisionFailures.has(error),`${resolver}: ${error.message}`);
  }
});

// #973: every way out of a Needs you item is an answer on its event. Re-check keeps the recheck permission; the others are the owner's.
test('superagent answer takes a way out: recheck needs its permission, continue-dependants needs owner authority',async t=>{
  const {state,queue,goal,run}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  const event=hold(queue,goal.id);
  const way=(answer:string)=>{
    const file=join(state,randomUUID()+'.json');
    writeFileSync(file,JSON.stringify({answer,reason:'The person chose it in the chat.'}));
    return file;
  };
  queue.superagents.permissions('lookout',[],['recheck']);
  const noRecheck=run(['superagent','answer',event,way('recheck'),'--json'],'lookout');
  assert.equal(noRecheck.status,1,noRecheck.stdout);
  assert.match(noRecheck.stderr,/Missing permission 'recheck'/);
  const noOwner=run(['superagent','answer',event,way('continue-dependants'),'--json'],'lookout');
  assert.equal(noOwner.status,1,noOwner.stdout);
  assert.match(noOwner.stderr,/Continue is the owner's\. Missing owner authority for project sample/);
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  const unclaimed=run(['superagent','answer',event,way('continue-dependants'),'--json'],'lookout');
  assert.equal(unclaimed.status,1,unclaimed.stdout);
  assert.match(unclaimed.stderr,/Claim this event/);
  assert.equal(run(['superagent','claim',event,'--json'],'lookout').status,0);
  const unoffered=run(['superagent','answer',event,way('continue-dependants'),'--json'],'lookout');
  assert.equal(unoffered.status,1,unoffered.stdout);
  assert.match(unoffered.stderr,/Continue is not offered on this event\. Read a fresh brief/);
  queue.superagents.permissions('lookout',['recheck'],['owner'],{project:'sample'});
  const rechecked=run(['superagent','answer',event,way('recheck'),'--json'],'lookout');
  assert.equal(rechecked.status,0,rechecked.stderr);
  assert.match(rechecked.stdout,/"status":"handled"/);
});
