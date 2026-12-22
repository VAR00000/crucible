import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {isNativeSessionUuid} from '../src/agents/native-model.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {FactoryStore,type NativeFrontend} from '../src/store.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {goalOrchestrator} from '../src/work/goal-orchestrator.ts';
import {superagentBrief} from '../src/superagent/superagent-brief.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {cliDouble,fixture,fixtureGit,limits} from './superagent-fixture.ts';
import {requireHookFixtureRoot} from './watch-fixtures.ts';

// Public #63: a superagent finds a goal's Orchestrator session, and Ask the Orchestrator works from the goal alone.
const liveOwner=()=>({pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID(),terminal:'pane',inputReady:true});
function setup(t:Parameters<typeof fixture>[0],foregrounds:number){
  const {state,queue}=fixture(t,requireHookFixtureRoot()),token='sa_'+randomBytes(32).toString('base64url');
  const project={id:'sample',repo:fixtureGit(state).repo,target:'main',checks:[]};
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject(project);
  ensureTemporalRoute(store,project);
  const goal=store.createIntake(project.id,'Hold a ticket.',{project});
  const sessions:string[]=[],owners:string[]=[];
  for(let index=0;index<foregrounds;index++){
    const native:NativeFrontend={session:randomUUID(),owner:liveOwner(),backend:{cli:'copilot',model:'model-free',reasoning:'low'}};
    const foreground=store.createNativeIntake(project.id,native);
    // The goal runs on the Temporal route and is routed through that foreground.
    if(!index)store.updateIntake(goal.id,store.intake(goal.id).revision,{temporalForeground:foreground.id});
    sessions.push(native.session);owners.push(foreground.id);
  }
  store.close();
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  const log=join(state,'sent.json');
  const run=cliDouble(state,{
    './temporal-assignment-status.ts':`export const activeWorkerIntake=async()=>undefined,inspectTemporalIntake=async()=>({status:'RUNNING'}),
      temporalConversationStatus=async()=>({status:'RUNNING'});`,
    './foreground-send.ts':`import {writeFileSync} from 'node:fs';
      export {deliveredSendCount} from ${JSON.stringify(new URL('../src/superagent/foreground-send.ts',import.meta.url).href)};
      export const sendForeground=async(_state,request)=>{writeFileSync(${JSON.stringify(log)},JSON.stringify(request));return {id:request.id,session:request.session,status:'accepted'};};`,
  },token,queue.state);
  return {state,queue,goal,run,sessions,owners,sent:()=>JSON.parse(readFileSync(log,'utf8')) as {intake:string;session:string;id:string;text:string}};
}

test('status shows the goal\'s Orchestrator session and whether it is live, with and without --intake',async t=>{
  const {run,goal,sessions,owners}=setup(t,1);
  const all=JSON.parse(run(['status','--json'],'lookout').stdout);
  const entry=all.goals.find((item:{intake:string})=>item.intake===goal.id);
  assert.deepEqual(entry.orchestrator.sessions,[{session:sessions[0],cli:'copilot',live:true,intake:owners[0]}]);
  const single=JSON.parse(run(['status','--intake',goal.id,'--json'],'lookout').stdout);
  assert.equal(single.orchestrator.sessions[0].session,sessions[0]);
  assert.equal(single.orchestrator.sessions[0].live,true);
  assert.equal(single.orchestrator.ask.via,'send');
});

test('a Temporal goal with no foreground says so in status and names the route that works',async t=>{
  const {run,goal}=setup(t,0);
  const single=JSON.parse(run(['status','--intake',goal.id,'--json'],'lookout').stdout);
  assert.equal(single.orchestrator.route,'temporal');
  assert.deepEqual(single.orchestrator.sessions,[]);
  assert.match(single.orchestrator.ask.note,/crucible send has nothing to message.*crucible intake <project\.json> <message\.txt>/s);
});

test('send with the goal alone picks its one live Orchestrator session; the long form still works',async t=>{
  const {state,run,goal,sessions,owners,sent}=setup(t,1);
  const message=join(state,'message.txt');
  writeFileSync(message,'Why is the evidence stale?');
  const done=run(['send',goal.id,message,'--reason','Final review has no answers.'],'lookout');
  assert.equal(done.status,0,done.stderr+done.stdout);
  assert.equal(sent().session,sessions[0]);
  assert.equal(sent().intake,owners[0],'a routed goal is addressed through its foreground');
  assert.ok(isNativeSessionUuid(sent().id),'the derived request ID passes the send validation: '+sent().id);
  const id=randomUUID();
  const long=run(['send',goal.id,sessions[0]!,id,message,'--reason','Same, long form.'],'lookout');
  assert.equal(long.status,0,long.stderr+long.stdout);
  assert.equal(sent().id,id);
  assert.equal(sent().intake,owners[0]);
});

test('a repeated message after an accepted send is a new request; a re-run after a pending answer is the same one',async t=>{
  const {state,run,goal,sessions,owners,sent}=setup(t,1);
  const message=join(state,'message.txt');
  writeFileSync(message,'continue');
  const send=()=>{const done=run(['send',goal.id,message,'--reason','Nudge.'],'lookout');assert.equal(done.status,0,done.stderr+done.stdout);return sent().id;};
  const first=send();
  assert.equal(send(),first,'nothing was delivered in between, so a re-run is the same request');
  // The foreground took the first one: the next "continue" is a new message.
  const directory=join(state,'native','send-attempts');
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,first+'.json'),JSON.stringify({intake:owners[0],session:sessions[0],sha256:'x',cli:'copilot',delivered:true}));
  const second=send();
  assert.notEqual(second,first);
  assert.equal(send(),second,'and it is stable until that one is delivered');
});

test('send with the goal alone names the choices when several Orchestrator sessions are live',async t=>{
  const {state,run,goal,sessions,owners}=setup(t,2);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  // The second foreground also serves this goal.
  store.updateIntake(owners[1]!,store.intake(owners[1]!).revision,{temporalForeground:undefined});
  const current=store.intake(goal.id);
  store.updateIntake(goal.id,current.revision,{native:{session:randomUUID(),owner:liveOwner(),backend:{cli:'copilot',model:'model-free',reasoning:'low'}}});
  store.close();
  const message=join(state,'message.txt');
  writeFileSync(message,'Question.');
  const refused=run(['send',goal.id,message,'--reason','Which one?'],'lookout');
  assert.equal(refused.status,3,refused.stdout+refused.stderr);
  const reply=JSON.parse(refused.stdout);
  assert.equal(reply.status,'ambiguous');
  assert.equal(reply.sessions.length,2);
  assert.ok(reply.sessions.some((item:{session:string})=>item.session===sessions[0]));
  assert.match(reply.reason,/Choose one: crucible send/);
});

test('send with the goal alone on a Temporal goal with no foreground says Ask the Orchestrator is unavailable and where to go',async t=>{
  const {state,run,goal}=setup(t,0);
  const message=join(state,'message.txt');
  writeFileSync(message,'Question.');
  const refused=run(['send',goal.id,message,'--reason','Final review has no answers.'],'lookout');
  assert.equal(refused.status,3,refused.stdout+refused.stderr);
  const reply=JSON.parse(refused.stdout);
  assert.equal(reply.status,'unavailable');
  assert.match(reply.reason,/no live Orchestrator session/);
  assert.match(reply.instead,/crucible intake <project\.json> <message\.txt>/);
});

test('send stays owner-only: an identity without owner authority is refused the short form too',async t=>{
  const {state,queue,run,goal}=setup(t,1);
  queue.superagents.permissions('lookout',[],['owner'],{project:'sample'});
  const message=join(state,'message.txt');
  writeFileSync(message,'Question.');
  const refused=run(['send',goal.id,message,'--reason','Try.'],'lookout');
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/Missing permission 'owner'/);
});

test('the hold brief offers a ready crucible send for an owner-authority holder, and the intake route when no session is live',async t=>{
  for(const foregrounds of [1,0]){
    const {state,queue,goal,sessions}=setup(t,foregrounds);
    queue.observe({time:new Date().toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:[{key:'hold',stable:true,hold:'H1',holdType:'final-review',
      event:{kind:'needs-owner',project:'sample',goal:goal.id,ticket:null,reason:'Final review is held.'}}]});
    const event=queue.superagents.snapshot().events.find(item=>item.event.goal===goal.id)!.event.id;
    const actor={name:'lookout',run:randomUUID()};
    queue.superagents.enrolHold(event,actor);
    const brief=await superagentBrief(state,queue.superagents,event,actor);
    const send=brief.commands.filter(command=>/^crucible (send|intake) /.test(command));
    assert.equal(send.length,1,JSON.stringify(brief.commands));
    if(foregrounds){
      assert.match(send[0]!,new RegExp(`^crucible send ${goal.id} message\\.txt --reason`));
      assert.equal(brief.orchestrator?.sessions[0]?.session,sessions[0]);
    }else{
      assert.match(send[0]!,/^crucible intake ".*" message\.txt --as "lookout"/);
      assert.equal(brief.orchestrator?.route,'temporal');
    }
    // Without owner authority the brief offers no Ask line.
    queue.superagents.permissions('lookout',[],['owner'],{project:'sample'});
    const plain=await superagentBrief(state,queue.superagents,event,actor);
    assert.equal(plain.commands.some(command=>/^crucible (send|intake) /.test(command)),false);
    assert.equal(plain.orchestrator,undefined);
  }
});

test('a re-run of the same short send after a pending answer reuses its request id; another message or session gets a new one',async t=>{
  const {state,run,goal,sent}=setup(t,1);
  const message=join(state,'message.txt'),other=join(state,'other.txt');
  writeFileSync(message,'Why is the evidence stale?');writeFileSync(other,'And the review?');
  assert.equal(run(['send',goal.id,message,'--reason','First.'],'lookout').status,0);
  const first=sent().id;
  assert.equal(run(['send',goal.id,message,'--reason','Re-run.'],'lookout').status,0);
  assert.equal(sent().id,first,'the same goal, session and message is one request');
  assert.equal(run(['send',goal.id,other,'--reason','Another.'],'lookout').status,0);
  assert.notEqual(sent().id,first);
  const explicit=randomUUID();
  const explicitRun=run(['send',goal.id,message,'--request',explicit,'--reason','Explicit.'],'lookout');assert.equal(explicitRun.status,0,explicitRun.stderr+explicitRun.stdout);
  assert.equal(sent().id,explicit,'--request still overrides');
});

test('an Orchestrator owner whose process identity cannot be read is reported not live',async t=>{
  const {state,goal,owners}=setup(t,1);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const native=store.intake(owners[0]!).native!;
    // Windows can throw while reading a process identity; Linux throws for a pid that is not valid.
    store.updateIntake(owners[0]!,store.intake(owners[0]!).revision,{native:{...native,owner:{...native.owner!,pid:-1}}});
    const result=goalOrchestrator(store,goal.id);
    assert.equal(result.sessions[0]!.live,false);
    assert.equal(result.route,'foreground');
    assert.equal(result.ask.via,'intake');
  }finally{store.close();}
});

// Round-3 review of #64: a superagent's `run --intake` restores the worker only, and says the start was not issued.
test('run --intake by a superagent on a settled plan whose start ended says the worker is restored but the start was not issued',async t=>{
  const {state,queue,goal,run:base}=setup(t,0);
  void base;
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.updateIntake(goal.id,store.intake(goal.id).revision,{ready:true,pending:false,start:true,deliveryStartFailure:'The admission has no record of an issued workflow start.',
    brief:{summary:'Do it.',requirements:['Do it.'],acceptance:['It is done.'],checks:[]} as never});
  store.close();
  const token='sa_'+randomBytes(32).toString('base64url');
  queue.installSuperagent({name:'plain',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  const run=cliDouble(state,{
    './temporal-delegation.ts':`export const restoreTemporalWorker=async()=>true;`,
    './temporal-assignment-status.ts':`export const activeWorkerIntake=async()=>undefined,inspectTemporalIntake=async()=>({status:'RUNNING'});`,
  },token,queue.state);
  const done=run(['run','--intake',goal.id],'plain');
  assert.equal(done.status,0,done.stderr+done.stdout);
  const report=JSON.parse(done.stdout);
  assert.equal(report.worker,'ready');
  assert.match(report.note,/start was not issued.*crucible run --intake .*start answer/s);
});
