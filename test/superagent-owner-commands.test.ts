import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {newInvariants} from '../src/superagent/new-invariants.ts';
import fs,{mkdirSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {factoryPauseFile} from '../src/work/factory-pause.ts';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {pageWords,statusTroubles,troubleRecorder} from '../src/dashboard/dashboard-troubles.ts';
import {CostLedger,costLedgerFile,normalizedCostState} from '../src/checks/cost-budget.ts';
import {recordedHold} from './planning-asks.ts';
import {waitReason} from '../src/superagent/watch-events.ts';
import {FactoryStore} from '../src/store.ts';
import {renderResume} from '../src/superagent/superagent-resume.ts';
import {nameDigest,type EventHold} from '../src/superagent/superagent-resume-sources.ts';
import {goOnWith} from '../src/superagent/superagent-start.ts';
import {deliveredResult} from '../src/work/assignment-result.ts';
import {readGoalPauses} from '../src/work/factory-pause.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {buildSuperagentBrief} from '../src/superagent/superagent-brief.ts';
import type {DashboardView,GoalView} from '../src/dashboard/dashboard-model.ts';
import {hashSuperagentToken,type SuperagentQueue} from '../src/superagent/superagent-queue.ts';
import {cliDouble,fixture,fixtureGit,limits as usualLimits} from './superagent-fixture.ts';
import {loadProject} from '../src/project/project.ts';
import {startFixture} from './superagent-start-fixture.ts';
import {requireHookFixtureRoot} from './watch-fixtures.ts';
import {exemptFixtureConsistency} from './suite-consistency.ts';

// Public #56 and #54: a superagent acts on a held ticket by command, without an enrolled event.

// No test here waits for a claim to lapse, and a slow Windows machine needs longer than the usual 5 seconds for two commands.
const limits={...usualLimits,leaseMs:50_000};
function setup(t:Parameters<typeof fixture>[0],scope:{project?:string}={},decision='async()=>undefined',real=false,control?:string){
  const {state,queue}=fixture(t,requireHookFixtureRoot()),token='sa_'+randomBytes(32).toString('base64url');
  const project={id:'sample',repo:fixtureGit(state).repo,target:'main',checks:[]};
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject(project);
  ensureTemporalRoute(store,project);
  const goal=store.createIntake(project.id,'Hold a ticket.',{project});
  store.close();
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits,...scope});
  const run=cliDouble(state,real?{}:{
    './temporal-assignment-status.ts':`
      export const requestTemporalRecheck=async()=>({status:'recheck-requested'});
      export const activeWorkerIntake=async()=>undefined;
      export const requestTemporalSuperagentDecision=${decision};${control?`
      export const requestTemporalControl=${control};`:''}
    `,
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

test('owner authority lets a superagent discard a draft, owner-only otherwise',async t=>{
  const {state,queue,goal,run}=setup(t);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.updateIntake(goal.id,goal.revision,{pending:false,
    messages:[...goal.messages,{role:'assistant',content:'Which format?'}]});
  store.close();
  await queue.requirePrivateSuperagentQueue();
  const args=['discard',goal.id];
  const refused=run(args,'lookout');
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/Missing permission 'discard'.*owner authority for its project/s);
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  const owned=run([...args,'--json'],'lookout');
  assert.equal(owned.status,0,owned.stderr+owned.stdout);
  assert.deepEqual(JSON.parse(owned.stdout),{message:'Draft discarded.'});
  const log=queue.superagents.log('lookout');
  assert.ok(log.some(row=>row.action==='discard'&&row.authority==='owner'&&row.result==='requested'),JSON.stringify(log));
  // Portal faults 137 and 138: what was discarded stays named in the log, and leaves the list of requests.
  assert.equal(log.find(row=>row.action==='discard'&&row.result==='ok')?.decision,'Discarded “Hold a ticket” before it started. Nothing was built.');
  assert.deepEqual(JSON.parse(run(['status','--json'],'lookout').stdout).goals,[]);
});

test('a cancel the owner gave in the chat says so in its output, and is logged as theirs (portal faults 305 and 307)',async t=>{
  const {state,queue,goal,run}=setup(t,{},undefined,true);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.updateIntake(goal.id,goal.revision,{pending:false,messages:[...goal.messages,{role:'assistant',content:'Which format?'}]});
  store.close();
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  await queue.requirePrivateSuperagentQueue();
  const done=run(['cancel','--intake',goal.id,'--reason','We buy it\ninstead','--json'],'lookout');
  assert.equal(done.status,0,done.stderr+done.stdout);
  assert.equal(JSON.parse(done.stdout).message,'Cancelled by you, passed on by lookout.');
  assert.equal(JSON.parse(run(['status','--intake',goal.id],'lookout').stdout).reason,'We buy it instead');
  assert.match(JSON.parse(run(['status','--intake',goal.id],'lookout').stdout).result,/^Cancelled by you, passed on by lookout at .*, before any work began\. Nothing was built\.$/);
  const calls=queue.superagents.log('lookout').filter(row=>row.action==='cancel'&&row.result==='ok');
  assert.deepEqual(calls.map(row=>[row.authority,row.goal,row.decision]),[['owner',goal.id,'Cancelled “Hold a ticket”.']]);
  // The internal name of an only ticket is no word for the owner; its number is (portal fault 314).
  const {recordCalledOff}=await import('../src/superagent/superagent-cli.ts');
  const context={actor:queue.superagents.get('lookout'),token:'',scope:{}} as unknown as Parameters<typeof recordCalledOff>[1];
  for(const label of ['AB#380',undefined])recordCalledOff(state,context,'cancel',goal.id,'Hold a ticket','outcome',label);
  assert.deepEqual(queue.superagents.log('lookout').filter(row=>row.outcome==='outcome').map(row=>row.decision).sort(),['Cancelled AB#380 of “Hold a ticket”.','Cancelled “Hold a ticket”.']);
});

// The command line marks what it did only when it did it.
test('a chat\'s own command counts only when it succeeded',async t=>{
  const {state,queue,goal,run}=setup(t,{},undefined,false,`async(_store,_intake,_address,control)=>{
    if(control.outcome!=='capture')throw Error('The goal refused.');
    return {status:'cancelled'};
  }`);
  queue.superagents.permissions('lookout',['cancel'],[]);
  await queue.requirePrivateSuperagentQueue();
  const actor={name:'lookout',run:randomUUID()};
  queue.superagents.heartbeat(actor);
  queue.connectSuperagentChat(actor,'chat');
  const candidates=['capture','other'].map(outcome=>({key:outcome,stable:true as const,hold:'H-'+outcome,outcome,holdType:'ticket' as const,
    event:{kind:'needs-owner' as const,project:'sample',goal:goal.id,ticket:'#'+outcome,reason:'A ticket needs an owner decision.'}}));
  const observe=(holds:typeof candidates)=>queue.observe({time:new Date().toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:holds});
  observe(candidates);
  const events=queue.superagents.snapshot().events.filter(item=>item.event.goal===goal.id);
  const id=(outcome:string)=>events.find(item=>item.event.ticket==='#'+outcome)!.event.id;
  queue.superagents.chatTold('lookout',[id('capture'),id('other')]);
  // Looking ends nothing, so it does not count either.
  (await import('../src/superagent/superagent-actions.ts')).noteChatCommand(state,'lookout','status',['status','--intake',goal.id],goal.id,'succeeded');
  const failed=run(['cancel','--intake',goal.id,'other'],'lookout');
  assert.equal(failed.status,1,failed.stdout);
  const done=run(['cancel','--intake',goal.id,'capture'],'lookout');
  assert.equal(done.status,0,done.stderr);
  observe([]);
  const over=queue.superagents.chatOver('lookout');
  assert.deepEqual([over.news.map(item=>item.event),over.own.map(item=>item.event)],[[id('other')],[id('capture')]]);
});

test('a goal paused with the ordinary pause permission names that superagent, not the owner',async t=>{
  const {state,queue,goal}=setup(t);
  queue.superagents.permissions('lookout',['pause'],[]);
  await queue.requirePrivateSuperagentQueue();
  const token='sa_'+randomBytes(32).toString('base64url');
  queue.installSuperagent({name:'pauser',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  queue.superagents.permissions('pauser',['pause'],[]);
  const run=cliDouble(state,{'./temporal-assignment-status.ts':`
    export const activeWorkerIntake=async()=>undefined,requestTemporalControl=async()=>({status:'applied'});`},token,queue.state);
  const done=run(['pause','--intake',goal.id,'0','pause-1'],'pauser');
  assert.equal(done.status,0,done.stderr+done.stdout);
  assert.equal(readGoalPauses(state)[goal.id]?.by,'pauser');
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

// Portal faults 322 and 418: a page, a brief or a refusal named a way that the next command refused. Here each brief is taken at its word.
test('every command that a brief offers is accepted for its kind of hold',async t=>{
  for(const kind of ['a question','a kept plan','a ticket','a cost budget'] as const)await t.test(kind,t=>followed(t,kind));
});
async function followed(t:Parameters<typeof fixture>[0],kind:'a question'|'a kept plan'|'a ticket'|'a cost budget'){
  const planning=kind==='a question'||kind==='a kept plan';
  const raise=async()=>{
    const f=planning?startFixture(t):undefined;
    if(f)ensureTemporalRoute(f.store,f.store.project('sample'));
    const {state,queue,goal,run}=f?{...f,goal:f.store.createIntake('sample','Export the cart.',{project:loadProject(f.config),backend:null})}
      :setup(t,{},undefined,false,"async()=>({status:'requested'})");
    const store=f?.store??new FactoryStore(join(state,'factory.sqlite')),content=kind==='a question'?'JSON or CSV?':'The plan is ready.';
    const held=store.updateIntake(goal.id,store.intake(goal.id).revision,{pending:false,...planning?{messages:[...goal.messages,{role:'assistant',content,ownerPending:true}]}
      :{temporalAdmission:{address:'127.0.0.1:1',namespace:'default',taskQueue:'q',workflowId:'w-'+goal.id,runId:randomUUID()}},
      ...kind==='a kept plan'?{ready:true,start:false,planOnly:true,brief:{outcome:'Export the cart.',acceptance:['It exports.'],dependencies:[]}}:{}} as never);
    if(!f)store.close();
    if(kind==='a cost budget'){
      const ledger=new CostLedger(costLedgerFile(state)),policy={goal:{tokens:10}},scope={state:normalizedCostState(state),project:'sample',repository:'sample',goal:goal.id,role:'orchestrator' as const};
      ledger.admit('first',scope,'claude',policy);
      ledger.observe('first',[{input:8000,output:200,cached:0,cacheCreation:0}],policy);
      ledger.admit('second',scope,'claude',policy);
      ledger.close();
    }
    await queue.requirePrivateSuperagentQueue();
    queue.superagents.setPermissionsAndOwnerProjects('lookout',[],[],['sample'],Date.now());
    queue.observe({time:new Date().toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:[{key:'hold',stable:true,
      ...planning?{holdType:'planning',hold:recordedHold(goal.id,held.messages.length-1,content)}:kind==='a ticket'?{holdType:'ticket',hold:'H2',outcome:'capture'}:{},
      event:{kind:'needs-owner',project:'sample',goal:goal.id,ticket:null,reason:kind==='a cost budget'?waitReason({kind:'budget'}):'It waits.'}} as never]});
    const event=queue.superagents.snapshot().events.find(item=>item.event.goal===goal.id)!.event.id;
    const shown=run(['superagent','brief',event,'--json'],'lookout');
    assert.equal(shown.status,0,shown.stderr);
    const brief=JSON.parse(shown.stdout) as {commands:string[];ways:{answer:string}[];cancel:{ticket?:string;request:string;note:string}|null};
    const answers=join(state,'decision.json');
    writeFileSync(answers,JSON.stringify({...kind==='a cost budget'?{answer:brief.ways[0]!.answer}:{decision:kind==='a kept plan'?'start':'JSON'},reason:'The owner said so.'}));
    /** The command as printed, with its placeholders filled in as the text around them says. */
    const accepted=(line:string)=>{
      const words=(line.match(/"[^"]*"|\S+/g)??[]).slice(1).map(word=>word.replace(/^"|"$/g,''));
      const own=words.filter((word,index)=>!['--as','--state'].includes(word)&&!['--as','--state'].includes(words[index-1]??''))
        .map(word=>word==='decision.json'?answers:word==='<time>'?new Date(Date.now()+3_600_000).toISOString():word.startsWith('<')?'Evidence.':word);
      const result=run(own,'lookout');
      assert.equal(result.status,0,`${line}\n${result.stderr}`);
      output=result.stdout;
    };
    let output='';
    return {said:()=>output,brief,accepted,state,queue,goal:goal.id,answers,run,event};
  };
  const {brief,accepted}=await raise(),claim=brief.commands.find(line=>line.includes(' claim '))!;
  // A new request and the end of another goal need a file and a goal that this fixture has not.
  const offered=brief.commands.filter(line=>line!==claim&&!line.includes(' intake ')&&!line.includes('--until-goal'));
  assert.ok(offered.some(line=>line.includes(' answer ')),JSON.stringify(brief.commands));
  for(const line of offered){accepted(claim);accepted(line);}
  if(kind==='a kept plan'){
    // "Not now" is an answer of its own: the plan waits under Drafts and nothing starts.
    const later=await raise();
    assert.deepEqual(later.brief.ways.map(way=>way.answer),['not-now']);
    writeFileSync(later.answers,JSON.stringify({answer:'not-now',reason:'The owner said: not now.'}));
    later.accepted(claim.replace(/claim \S+/,'claim '+later.event));
    later.accepted(later.brief.commands.find(line=>line.includes(' answer '))!);
    const store=new FactoryStore(join(later.state,'factory.sqlite'),{readOnly:true});
    try{assert.deepEqual([store.intake(later.goal).start,store.intake(later.goal).messages.length],[false,2]);}finally{store.close();}
    const left=Date.parse(later.queue.superagents.snapshot().events.find(item=>item.event.id===later.event)!.deferred!.until!)-Date.now();
    assert.ok(left>6*86_400_000&&left<=7*86_400_000,'it comes back in a week');
    // An escalation asked the owner, and this is their answer: it settles the escalation, and the next one is raised anew.
    for(const missed of [false,true]){
      const asked=await raise(),{superagents}=asked.queue,actor={name:'lookout',run:randomUUID()};
      superagents.claim(asked.event,actor);
      if(missed)superagents.settleEventDeadlines(asked.event,Date.now()+3*3_600_000);
      else asked.queue.escalateSuperagent(asked.event,actor,'The owner decides.');
      const view=(kind:string)=>superagents.snapshot().events.filter(item=>item.event.goal===asked.goal&&item.event.kind===kind);
      const [escalation]=view('escalation');
      assert.ok(escalation&&view('needs-owner')[0]!.escalatedAt);
      writeFileSync(asked.answers,JSON.stringify({answer:'not-now',reason:'The owner said: not now.'}));
      if(!missed){
        asked.accepted(claim.replace(/claim \S+/,'claim '+escalation.event.id));
        const wrong=asked.run(['superagent','answer',escalation.event.id,asked.answers],'lookout');
        assert.equal(wrong.status,1);
        assert.ok(wrong.stderr.includes(`Give it on the hold itself: ${asked.event}.`),wrong.stderr);
      }else superagents.release(asked.event,actor);
      asked.accepted(claim.replace(/claim \S+/,'claim '+asked.event));
      asked.accepted(asked.brief.commands.find(line=>line.includes(' answer '))!);
      assert.match(asked.said(),/Its escalation is closed with it/,'or the chat says that it is still open (#1276)');
      const parked=view('needs-owner')[0]!;
      assert.ok(parked.deferred&&!parked.escalatedAt);
      assert.deepEqual(view('escalation').filter(item=>item.status==='unhandled'),[]);
      assert.ok(superagents.log().some(item=>item.event===asked.event&&item.action==='defer'&&item.authority==='owner'&&item.decision?.startsWith('Not now.')));
      const week=Date.now()+8*86_400_000;
      superagents.settleEventDeadlines(asked.event,week);
      superagents.settleEventDeadlines(asked.event,week+86_400_000);
      assert.equal(view('escalation').filter(item=>item.status==='unhandled').length,1,'an unanswered return reaches the owner again');
    }
  }
  assert.match(brief.cancel!.note,/An answer to this hold never does/);
  assert.equal(!!brief.cancel!.ticket,kind==='a ticket');
  assert.match(brief.cancel!.request,/^crucible cancel --intake /,'one command calls work off, before and after the start');
  for(const way of ['ticket','request'] as const)if(brief.cancel![way]){
    const again=await raise();
    again.accepted(again.brief.cancel![way]!);
  }
}

test('the owner’s "later" defers a hold that was already escalated (#1273)',async t=>{
  const {queue,goal,run}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  const event=hold(queue,goal.id),actor={name:'lookout',run:randomUUID()};
  queue.superagents.claim(event,actor);
  queue.escalateSuperagent(event,actor,'The owner decides.');
  const later=['superagent','defer',event,'--reason','The owner said: later.','--until',new Date(Date.now()+86_400_000).toISOString()];
  assert.equal(run(['superagent','claim',event],'lookout').status,0);
  const refused=run(later,'lookout');
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/already escalated to the owner.*superagent permissions lookout --grant owner --project sample/s);
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  const done=run(later,'lookout');
  assert.equal(done.status,0,done.stderr);
  assert.match(done.stdout,/Its escalation is closed with it/);
  assert.deepEqual(queue.superagents.snapshot().events.filter(item=>item.event.kind==='escalation'&&item.status==='unhandled'),[]);
});

test('a ruling reaches the ticket with every word, and its reason is kept in the log (portal fault 220)',async t=>{
  const {state,queue,goal,run}=setup(t,{},`async(...args)=>{const {writeFileSync}=await import('node:fs');writeFileSync(process.env.LOCALAPPDATA+'/ruling.txt',JSON.stringify([args[3],args[4],args[6]]));}`);
  await queue.requirePrivateSuperagentQueue();
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  const event=hold(queue,goal.id),file=join(state,'ruling.json');
  const ruling={decision:'Round down.\nKeep "half" as it is,  and add a test for -0.5 €.',reason:'The owner typed it in the chat.'};
  writeFileSync(file,JSON.stringify(ruling));
  assert.equal(run(['superagent','claim',event],'lookout').status,0);
  const done=run(['superagent','answer',event,file],'lookout');
  assert.equal(done.status,0,done.stderr);
  const [outcome,held,decision]=JSON.parse(readFileSync(join(state,'ruling.txt'),'utf8'));
  assert.deepEqual([outcome,held,decision.decision],['capture','H2',ruling.decision]);
  const row=queue.superagents.log('lookout').find(item=>item.decision===ruling.decision);
  assert.deepEqual([row?.superagent,row?.reason],['lookout',ruling.reason]);
});

test('Run again on another kind of event, or on a handled one, names the command that does it',async t=>{
  const {queue}=setup(t),actor={name:'lookout',run:randomUUID()};
  queue.observe({time:new Date().toISOString(),complete:true,active:[],uncertain:[],candidates:[{key:'ended',stable:true,
    event:{kind:'goal-ended',project:'sample',goal:'t2',ticket:null,reason:'The goal is blocked.',state:'blocked'} as never}]});
  const ended=queue.superagents.snapshot().events.find(item=>item.event.goal==='t2')!.event.id;
  queue.superagents.claim(ended,actor);
  assert.equal(queue.superagents.beginOwnerWay(ended,actor).id,ended,'the end of a goal takes Run again');
  const now=Date.now(),source=hold(queue,'t3');
  queue.superagents.claim(source,actor);
  queue.escalateSuperagent(source,actor,'The owner decides.',now);
  const escalation=queue.superagents.snapshot().events.find(item=>item.event.kind==='escalation')!.event.id;
  assert.throws(()=>queue.superagents.beginOwnerWay(escalation,undefined),/Only an owner hold or the end of a goal takes this answer\. Run the command itself: crucible retry --intake t3 <ticket>\./);
});

test('the status of a delivered request leads with one plain result and leaves out what was read before the work',()=>{
  const needChecks=[{phase:'planning' as const,outcome:'still-needed' as const,at:'2026-01-15T12:00:00Z',commit:'d8382d7',remaining:['no count(cart)'],covered:[]}];
  const built=deliveredResult([{key:'count',status:'Delivered',needChecks}],[{outcome:'count',commit:'d22e311'}])!;
  assert.equal(built.result,'Delivered in d22e311. The checks passed and the Verifier passed.');
  assert.deepEqual(built.outcomeReceipts,[{key:'count',status:'Delivered'}]);
  const already=deliveredResult([{key:'count',status:'Delivered',needChecks,satisfaction:{commit:'d22e311',checks:[]}}])!;
  assert.equal(already.result,'Nothing had to change: d22e311 already had it.');
  assert.equal(already.outcomeReceipts[0]!.key,'count');
  assert.equal(deliveredResult([{key:'count',status:'Blocked',needChecks}]),undefined);
});

// Portal fault 96: the page said that only a Re-check was missing, and the chat that the budget was used up.
test('resume and brief say about a budget wait what the page says now',async t=>{
  const {state,queue,goal,run}=setup(t);
  queue.superagents.setPermissionsAndOwnerProjects('lookout',[],[],['sample'],Date.now());
  await queue.requirePrivateSuperagentQueue();
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.updateIntake(goal.id,goal.revision,{pending:true,temporalTurn:{address:'127.0.0.1:1',namespace:'default',taskQueue:'q',workflowId:'w',runId:randomUUID(),startIssued:true} as never});
  store.close();
  const ledger=new CostLedger(costLedgerFile(state)),policy={goal:{tokens:10}};
  const scope={state:normalizedCostState(state),project:'sample',repository:'sample',goal:goal.id,role:'orchestrator' as const};
  // Every state of the machine shares this ledger, so the IDs and the budget have to be this test's own.
  ledger.admit(goal.id+'-first',scope,'claude',policy);
  ledger.observe(goal.id+'-first',[{input:8000,output:200,cached:0,cacheCreation:0}],policy);
  assert.equal(ledger.admit(goal.id+'-second',scope,'claude',policy).admitted,false);
  ledger.close();
  queue.observe({time:new Date().toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:[{key:'budget',stable:true,
    event:{kind:'needs-owner',project:'sample',goal:goal.id,ticket:null,reason:waitReason({kind:'budget'})}}]});
  const event=queue.superagents.snapshot().events.find(item=>item.event.goal===goal.id)!.event.id;
  // No limit is set any more, as after the owner raised it.
  const now='A cost budget stopped this, and there is room in it again. Only your Re-check is missing.';
  const listed=JSON.parse(run(['superagent','resume','--json'],'lookout').stdout).decisions[0];
  assert.deepEqual([listed.reason,listed.wayOut],[now,'Re-check. Starts the turn that was held.']);
  assert.match(run(['superagent','resume'],'lookout').stdout,/Now: A cost budget stopped this, and there is room in it again\. Only your Re-check is missing\.\n  Way out: Re-check\./);
  const brief=run(['superagent','brief',event,'--json'],'lookout');
  assert.equal(brief.status,0,brief.stderr);
  assert.deepEqual([JSON.parse(brief.stdout).event.reason,JSON.parse(brief.stdout).wayOut],[now,'Re-check. Starts the turn that was held.']);
  assert.ok(!JSON.parse(brief.stdout).commands.some((command:string)=>command.includes('setup budget')),'there is room');
});

test('the brief of a budget wait holds the command that sets the suggested limit, and the re-check (portal fault 312)',()=>{
  const card={kind:'cost-budget',wait:{kind:'budget'},summary:'Full.',attention:true,command:'crucible setup budget --goal 710000 --project "sample"',suggestions:[{label:'Re-check',action:'recheck'}]};
  const goal={id:'g1',project:'sample',title:'T',outcomes:[],needs:[card]},view={state:'/s',history:[],drafts:[],recent:[],needsYou:[goal],running:[]} as unknown as DashboardView;
  const superagents={event:()=>({event:{id:'e',kind:'needs-owner',project:'sample',goal:'g1',reason:waitReason({kind:'budget'}),time:''}}),pendingDecision:()=>undefined} as unknown as SuperagentQueue;
  assert.deepEqual(buildSuperagentBrief(superagents,'e',undefined,view,[]).commands,
    ['crucible setup budget --goal 710000 --project "sample" --state "/s"','crucible superagent answer e decision.json --state "/s"','crucible recheck --intake g1 --state "/s"']);
  assert.deepEqual(buildSuperagentBrief(superagents,'e',undefined,view,[]).ways.map(way=>way.answer),['recheck']);
});

test('new invariants: commits of one ticket, a cancelled request, a merged branch and files that cannot be read',t=>{
  const {state}=setup(t);
  exemptFixtureConsistency(state,'The deliveries name commits without the receipts of a real one, on purpose.');
  const repo=join(state,'repo'),git=(...args:string[])=>spawnSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:repo,encoding:'utf8',windowsHide:true}).stdout.trim();
  const commit=(file:string,...ids:string[])=>{
    mkdirSync(join(repo,'docs/invariants'),{recursive:true});
    if(ids.length)writeFileSync(join(repo,`docs/invariants/${file}.md`),`# ${file}\n\n`+ids.map(id=>`## ${id}\n\n**${id.toLowerCase()} holds.** Always.\n`).join('\n'));
    git('add','.');git('commit','--allow-empty','-m','Change');
    return git('rev-parse','HEAD');
  };
  git('branch','-M','main');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const deliver=(...commits:string[])=>{
      const intake=store.createIntake('sample','Work');
      store.claimTicket({intake:intake.id,outcome:'work',title:'Work',created:false,settlement:{outcome:'Delivered',closed:true,commit:commits[0]!,deliveredCommits:commits,at:new Date().toISOString()}});
      return intake;
    };
    const ids=(intake:ReturnType<typeof deliver>)=>newInvariants(store,intake)?.map(item=>item.id);
    commit('a','OLD-001');
    const own=commit('a','OLD-001','OWN-001'),repaired=commit('a','OLD-001','OWN-001');
    assert.deepEqual(ids(deliver(repaired,own)),['OWN-001'],'The first delivery, in two commits');

    // By hand, then a request that was cancelled after one of its tickets: nobody heard of HAND-001 yet.
    commit('b','HAND-001');
    const cancelled=deliver(commit('c'));
    store.claimTicket({intake:cancelled.id,outcome:'rest',title:'Rest',created:false,settlement:{outcome:'Cancelled',closed:true,at:new Date().toISOString()}} as never);
    assert.deepEqual(ids(deliver(commit('c'))),['HAND-001']);

    // A branch from before MAIN-001, delivered to and merged later.
    git('branch','feature');
    deliver(commit('d','MAIN-001'));
    git('switch','-q','feature');deliver(commit('e','BRANCH-001'));
    git('switch','-q','main');git('merge','-q','--no-edit','feature');
    assert.deepEqual(ids(deliver(commit('f','LAST-001'))),['LAST-001']);

    deliver(commit('f','LAST-001','not an id'));
    assert.equal(ids(deliver(commit('f','LAST-001','NEXT-001'))),undefined,'The rules before it could not be read');
  }finally{store.close();}
});

test('the brief of a delivery names the new invariants without a property test, also those the owner wrote by hand',async t=>{
  const {state,queue,goal,run}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  const repo=join(state,'repo'),git=(...args:string[])=>spawnSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:repo,encoding:'utf8',windowsHide:true}).stdout.trim();
  const write=(rules:string[],numbered:string[]=[],checks:object[]=[])=>{
    mkdirSync(join(repo,'docs/invariants'),{recursive:true});
    writeFileSync(join(repo,'docs/invariants/orders.md'),'# Orders\n\n'+rules.map(rule=>`## ${rule}\n`).join('\n'));
    writeFileSync(join(repo,'ARCHITECTURE.md'),'# Shop\n\n## Invariants\n\n'+numbered.map((rule,at)=>`${at+1}. ${rule}\n`).join(''));
    writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'sample',repo:'.',target:'main',checks:[{name:'tests',executable:'node',args:['-e','0']},...checks]}));
    git('add','.');git('commit','-m','Change');
    return git('rev-parse','HEAD');
  };
  git('branch','-M','main');
  const old='ORDER-001\n\n**An order total is never negative.** Discounts stop at zero.',layout='**Only the API writes orders.** No page does.';
  const settle=(intake:string,commit:string,deliveredCommits?:string[])=>{
    const store=new FactoryStore(join(state,'factory.sqlite'));
    store.claimTicket({intake,outcome:'work',title:'Work',created:false,settlement:{outcome:'Delivered',closed:true,commit,at:new Date().toISOString(),...(deliveredCommits?{deliveredCommits}:{})}});
    store.close();
  };
  const brief=()=>{
    queue.observe({time:new Date().toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:[]});
    queue.observe({time:new Date().toISOString(),complete:true,active:[],uncertain:[],candidates:[{key:'end',stable:true,history:true,
      event:{kind:'goal-ended',project:'sample',goal:goal.id,ticket:null,reason:'Goal delivered.',state:'delivered'}}]});
    const ended=queue.superagents.snapshot().events.find(item=>item.event.kind==='goal-ended')!.event.id;
    const result=run(['superagent','brief',ended,'--json'],'lookout');
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout).delivery;
  };
  const first=write([old],[layout]);
  // By hand, between two deliveries; an edit that keeps the ID and a rule that moved to another number are not new.
  const byHand='REFUND-001\n\n**Refunds never add up to more than the payment.** Also not in parts.';
  write([old+' Gift cards too.',byHand],['**Every amount is in cents.** No fractions.',layout]);
  const refund={name:'STOCK-001 property test',kind:'property',executable:'node',args:['-e','0']};
  const last=write([old+' Gift cards too.',byHand,'STOCK-001\n\n**Stock is never below zero.**'],['**Every amount is in cents.** No fractions.',layout],[refund]);
  settle(goal.id,last);
  assert.equal(brief().newInvariants,undefined,'Nothing was delivered before, and its own invariant has a property test');
  const store=new FactoryStore(join(state,'factory.sqlite')),earlier=store.createIntake('sample','Earlier work');
  store.close();
  settle(earlier.id,first);
  const delivery=brief();
  assert.deepEqual(delivery.newInvariants,[{id:'Invariant 1',file:'ARCHITECTURE.md',title:'Every amount is in cents.'},
    {id:'REFUND-001',file:'docs/invariants/orders.md',title:'Refunds never add up to more than the payment.'}]);
  assert.match(delivery.note,/Recommend a property test in the delivery message only for one that needs it/);
});

// Portal faults 93 and 95: the chat answered about the present from old messages, and about a delivery from the goal's title.
test('status gives the delivered commit\'s subject and the troubles the page shows, and says when nobody has looked',async t=>{
  const {state,queue,goal,run}=setup(t);
  exemptFixtureConsistency(state,'The delivery "gone" names a commit that no repository holds, on purpose.');
  await queue.requirePrivateSuperagentQueue();
  const repo=join(state,'repo'),git=(...args:string[])=>spawnSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:repo,encoding:'utf8',windowsHide:true});
  git('branch','-M','main');
  git('commit','--allow-empty','-m','Speed up total(cart)\u202e with a\u0007 plain loop '+'x'.repeat(200));
  const commit=git('rev-parse','HEAD').stdout.trim();
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.claimTicket({intake:goal.id,outcome:'speed',title:'Diagnose the cost of total(cart)',created:false,
    settlement:{outcome:'Delivered',closed:true,commit,at:new Date().toISOString(),choices:[{chose:'Totals round up',undo:'easy'}]}});
  store.claimTicket({intake:goal.id,outcome:'gone',title:'Merged on the host',created:false,
    settlement:{outcome:'Delivered',closed:true,commit:'0'.repeat(40),at:new Date().toISOString()}});
  store.close();
  const status=(...args:string[])=>{
    const result=run(['status',...args,'--json'],'lookout');
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  const nobody=status();
  assert.deepEqual(nobody.troubles,[]);
  assert.match(nobody.troublesNote,/has not looked yet, so whether something is wrong is not known/);
  const [speed,gone]=nobody.goals[0].delivered;
  assert.equal(speed.commit,commit);
  assert.match(speed.subject,/^Speed up total\(cart\) with a plain loop x+…$/);
  assert.equal(speed.subject.length,120);
  assert.deepEqual(gone,{outcome:'gone',commit:'0'.repeat(40),folder:repo,branch:'main'},'a commit that cannot be read has no subject');
  // Portal fault 214: where the work is, so that a pull request needs no question. Without an origin nobody can say whether it is pushed.
  assert.deepEqual([speed.folder,speed.branch,speed.target,speed.pushed],[repo,'main',undefined,undefined]);
  git('update-ref','refs/remotes/origin/main','HEAD~1');
  assert.equal(status().goals[0].delivered[0].pushed,false);
  assert.equal(status().goals[0].delivered[1].pushed,undefined);
  git('update-ref','refs/remotes/origin/main','HEAD');
  assert.equal(status().goals[0].delivered[0].pushed,true);
  queue.observe({time:new Date().toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:[]});
  queue.observe({time:new Date().toISOString(),complete:true,active:[],uncertain:[],candidates:[{key:'end',stable:true,history:true,
    event:{kind:'goal-ended',project:'sample',goal:goal.id,ticket:null,reason:'Goal delivered.',state:'delivered',commit}}]});
  const ended=queue.superagents.snapshot().events.find(item=>item.event.kind==='goal-ended')!.event.id;
  const brief=run(['superagent','brief',ended,'--json'],'lookout');
  assert.equal(brief.status,0,brief.stderr);
  const {delivery}=JSON.parse(brief.stdout);
  assert.deepEqual([delivery.request,delivery.delivered[0].folder,delivery.delivered[0].branch,delivery.delivered[0].pushed],['Hold a ticket.',repo,'main',true]);
  assert.deepEqual(delivery.chosenForYou,[{chose:'Totals round up',undo:'easy'}],'the delivery message can name what nobody was asked about');
  assert.match(delivery.note,/Name every choice under chosenForYou/);
  // The dashboard shows the pull request only when its address is recorded, so the brief hands over the command (#1270).
  assert.match(delivery.recordPullRequest,new RegExp(`^crucible pull-request ${goal.id} <address> --as `));
  assert.equal(delivery.pullRequest,undefined);

  assert.equal(delivery.laterMessages,undefined);
  const talk=new FactoryStore(join(state,'factory.sqlite')),current=talk.intake(goal.id);
  talk.updateIntake(goal.id,current.revision,{messages:[...current.messages,{role:'assistant',content:'Anything else?'},{role:'user',content:'Open a pull request for it.'},
    {role:'user',content:'A superagent said this.',superagentDecision:'k'}]});
  talk.close();
  const later=run(['superagent','brief',ended,'--json'],'lookout');
  assert.equal(later.status,0,later.stderr);
  assert.deepEqual(JSON.parse(later.stdout).delivery.laterMessages,['Open a pull request for it.'],'what the owner added later is in the brief (#1359)');

  const since=new Date(Date.now()-60_000).toISOString();
  const waiting={banners:['Cost budget [day/x] Goal secret budget reached 80% of its limit.','Temporal is not reachable.'],
    drafts:[],needsYou:[],history:[],running:[{id:goal.id,project:'sample',active:true,state:'waiting',step:'Waiting for Azure DevOps',wait:{on:'connection',service:'Azure DevOps',since},since,pipeline:[],outcomes:[],needs:[]}]} as never;
  troubleRecorder(state)(waiting);
  const line={ticket:'AB#7',step:'Waiting for Azure DevOps',who:'Nobody: it waits',since};
  assert.equal(status().goals[0].page,undefined,'nothing is said without the page');
  troubleRecorder(state)(waiting,{},Date.now(),()=>({[goal.id]:[line],other:[line]}));
  const seen=status();
  // The page's lines are extra: when they can't be made, the troubles are kept all the same, and the caller hears of it.
  const broken={...waiting as object,banners:['Herdr is not reachable.'],running:[]} as never;
  assert.throws(()=>troubleRecorder(state)(broken,{},Date.now(),()=>{throw Error('no lines');}),/no lines/);
  assert.deepEqual([status().troubles,status().goals[0].page],[[{text:'Herdr is not reachable.'}],undefined]);
  // Portal fault 425: the page's own words about the request.
  assert.deepEqual(seen.goals[0].page,[line]);
  assert.deepEqual(pageWords(state,Date.now()+10*60_000),{},'an old reading is not the present');
  assert.deepEqual(seen.troubles,[{text:'Temporal is not reachable.'},{text:'Azure DevOps can\'t be reached. Crucible keeps trying.',since}]);
  assert.match(seen.troublesNote,/^As of .*only when its work needs them\.$/);
  assert.equal(statusTroubles(state,()=>true,Date.now()+10*60_000).troubles.length,0,'an old reading is not the present');
  troubleRecorder(state)({banners:[],drafts:[],needsYou:[],history:[],running:[]} as never,{notices:[{text:'About shop.',project:'shop'},{text:'About sample.',project:'sample'}]});
  assert.deepEqual(statusTroubles(state,project=>project==='sample').troubles,[{text:'About sample.'}],'a scoped identity sees its own project');
});

test('a status call over several hundred finished requests does not run one git process for each',async t=>{
  const {state,queue,run}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  const repo=join(state,'repo'),commit=spawnSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8',windowsHide:true}).stdout.trim();
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const goals=Array.from({length:300},(_,index)=>{
    const intake=store.createIntake('sample',`Request ${index}.`,{project:store.project('sample')});
    store.claimTicket({intake:intake.id,outcome:'o',title:'Done',created:false,
      settlement:{outcome:'Delivered',closed:true,commit,at:new Date().toISOString()}});
    return intake.id;
  });
  store.close();
  // Every program the status process starts is noted.
  const counter=join(state,'count-git.mjs'),started=join(state,'started.log');
  writeFileSync(counter,`import childProcess from 'node:child_process';
    import {appendFileSync} from 'node:fs';
    import {syncBuiltinESMExports} from 'node:module';
    for(const name of ['spawn','spawnSync','execFile','execFileSync','exec','execSync']){
      const real=childProcess[name];
      childProcess[name]=function(file,...rest){appendFileSync(${JSON.stringify(started)},String(file)+'\\n');return real.call(this,file,...rest);};
    }
    syncBuiltinESMExports();`);
  const options=process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS=`${options??''} --import ${pathToFileURL(counter).href}`;
  let status;
  // Restored here: the fixture's own hook, registered first, runs first, and its audit must not load the counter.
  try{status=run(['status','--json'],'lookout');}
  finally{if(options===undefined)delete process.env.NODE_OPTIONS;else process.env.NODE_OPTIONS=options;}
  assert.equal(status.status,0,status.stderr);
  const listed=JSON.parse(status.stdout).goals.filter((goal:{delivered?:{subject?:string}[]})=>goal.delivered?.[0]?.subject);
  assert.equal(listed.length,goals.length);
  const git=readFileSync(started,'utf8').split('\n').filter(line=>/git(\.exe)?$/.test(line));
  assert.ok(git.length>0&&git.length<20,`${git.length} git processes`);
});

test('status takes the pause from the record as it is now, and says that work can go on while a worker runs',async t=>{
  const {state}=setup(t);
  const record=(phase:'pausing'|'paused')=>writeFileSync(factoryPauseFile(state),JSON.stringify({version:1,since:'2026-12-20T08:00:00.000Z',by:'owner',phase,
    goals:[],schedules:[],listeners:[],stopped:[],autostart:[],states:[state]}));
  const said=()=>statusTroubles(state).troubles.map(item=>item.text);
  record('paused');
  // What the dashboard saw during the pause does not carry it.
  troubleRecorder(state)({banners:['No Crucible worker is running for this state. To start it, run crucible run.'],
    factoryPause:{since:'2026-12-20T08:00:00.000Z',by:'owner'},drafts:[],needsYou:[],history:[],running:[]} as never);
  assert.deepEqual(said(),['Crucible is paused by owner. Nothing runs until crucible resume.']);
  record('pausing');
  assert.match(said()[0]!,/Nothing runs until crucible resume\. The pause did not finish/);
  const store=new FactoryStore(join(state,'factory.sqlite')),release=store.claimRunner();
  // Closed here: Windows removes no folder with an open database, and the fixture's own hook, registered first, runs first.
  try{
    assert.equal(said()[0],'Crucible is pausing (by owner). Steps that run now finish first.');
    record('paused');
    assert.match(said()[0]!,/^Crucible is paused by owner, but a worker runs all the same, so work can go on\./);
  }finally{release();store.close();}
  rmSync(factoryPauseFile(state));
  assert.deepEqual(said().filter(text=>/paused|pausing/.test(text)),[]);
});

test('the status file is written over a file that is being read, and no temporary file stays behind',async t=>{
  const {state}=setup(t);
  const view={banners:['Fixture warning'],drafts:[],needsYou:[],history:[],running:[]} as never;
  const rename=fs.renameSync;
  let refused=2;
  // Windows refuses to replace a file for the moment another process reads it.
  t.mock.method(fs,'renameSync',(from:string,to:string)=>{
    if(to.endsWith('dashboard-troubles.json')&&refused-->0)throw Object.assign(Error('locked'),{code:'EPERM'});
    rename(from,to);
  });
  syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  troubleRecorder(state)(view);
  assert.deepEqual(statusTroubles(state).troubles,[{text:'Fixture warning'}]);
  assert.deepEqual(readdirSync(state).filter(name=>name.endsWith('.tmp')),[]);
});

// Portal faults 56, 66, 68, 79, 117, 125, 130, 182, 192: the owner names a request by its title or just answers, and the chat knew only ids.
test('one command lists what waits for the owner by title, question, choices, event and goal, and the message that wakes a chat carries none of it',async t=>{
  const {state,queue,goal,run}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  const store=new FactoryStore(join(state,'factory.sqlite')),question='Which format do you want: (a) JSON or (b) CSV?';
  store.updateIntake(goal.id,goal.revision,{pending:false,messages:[...goal.messages,{role:'assistant',content:question,ownerPending:true}],
    temporalTurn:{address:'127.0.0.1:1',namespace:'default',taskQueue:'q',workflowId:'w',runId:randomUUID(),startIssued:true} as never});
  store.close();
  // Needs you shows it before its event is there.
  const early=run(['superagent','resume'],'lookout');
  assert.equal(early.status,0,early.stderr);
  assert.match(early.stdout,/"Hold a ticket"\n {2}Question: Which format do you want: \(a\) JSON or \(b\) CSV\?\n(?: {2}Choices: .*\n)? {2}event not there yet/);
  queue.observe({time:new Date().toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:[{key:'q',stable:true,hold:recordedHold(goal.id,goal.messages.length,question),holdType:'planning',
    event:{kind:'needs-owner',project:'sample',goal:goal.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=queue.superagents.snapshot().events.find(item=>item.event.goal===goal.id)!.event.id;
  const listed=run(['superagent','resume'],'lookout').stdout;
  assert.match(listed,new RegExp(`Waits for an answer \\(1\\).*data that others wrote.*"Hold a ticket"\\n  Question: Which format.*event ${event}, goal ${goal.id}\\nAnything that is not listed waits for nothing any more\\.`,'s'));
  const json=JSON.parse(run(['superagent','resume','--json'],'lookout').stdout);
  assert.deepEqual([json.decisions[0].title,json.decisions[0].question,json.decisions[0].event,json.decisions[0].goal,json.soon],['Hold a ticket',question,event,goal.id,undefined]);
  // Portal fault 216: a wrong match shows at once.
  assert.match(run(['superagent','claim',event],'lookout').stdout,/Claimed [\s\S]*Title: Hold a ticket\n {2}Question: Which format/);
  // The rule against text from outside in a message that wakes a chat stays.
  assert.doesNotMatch(renderResume(queue.resumeDigest('lookout')),/Hold a ticket|Which format/);
});

test('with several questions open, a refusal names no single event but the list of them',async t=>{
  const {queue,goal}=setup(t);
  queue.superagents.permissions('lookout',['answer'],[]);
  const candidate=(outcome:string)=>({key:outcome,stable:true as const,hold:outcome,holdType:'ticket' as const,outcome,
    event:{kind:'needs-owner' as const,project:'sample',goal:goal.id,ticket:null,reason:'A ticket needs an owner decision.'}});
  const observe=(...outcomes:string[])=>queue.observe({time:new Date().toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:outcomes.map(candidate)});
  observe('first');
  assert.ok(queue.superagents.answerableHold('lookout',goal.id));
  observe('first','second');
  assert.equal(queue.superagents.answerableHold('lookout',goal.id),undefined);
  assert.match(goOnWith(queue.state,goal,'lookout'),/when it asks something, crucible superagent resume --as lookout names the event to answer/);
});

// Two stopped tickets and an open planning question of one goal: the planning event was listed with the first ticket's text.
test('each event shows its own question, and every open need that no event covers is listed too',()=>{
  const need=(kind:string,summary:string,outcome?:string,id?:string)=>({kind,summary,outcome,id,attention:true,suggestions:[{label:'Re-check',action:'recheck'}]});
  const goal={id:'g',project:'sample',title:'Cart',planningQuestion:{cause:{kind:'planner-question',replies:[]},hold:'q',text:'JSON or CSV?'},outcomes:[{key:'first',title:'Sum'},{key:'second',title:'Count'}],
    needs:[need('re-check','First stopped.','first','h1'),need('re-check','Second stopped.','second','h2'),{...need('question','The planner asks.'),question:'JSON or CSV?'}]} as unknown as GoalView;
  const holds:Record<string,EventHold>={planning:{type:'planning',id:'q'},first:{type:'ticket',id:'h1',outcome:'first'},second:{type:'ticket',id:'h2',outcome:'second'},old:{type:'ticket',id:'h0',outcome:'second'}};
  const list=(...events:string[])=>{
    const {decisions,soon}=nameDigest({waiting:[],decisions:events.map(event=>({event,goal:'g',project:'sample',ticket:null,reason:'A ticket needs a re-check decision.',time:'',claim:''}))},
      {goals:new Map([['g',goal]]),asking:[goal],recorded:new Map()},event=>holds[event]!,()=>true);
    return {listed:decisions.map(item=>[item.title,item.question,item.choices]),soon:(soon??[]).map(item=>item.question)};
  };
  assert.deepEqual(list('planning'),{listed:[['Cart','JSON or CSV?',['Re-check']]],soon:['First stopped.','Second stopped.']});
  assert.deepEqual(list('second'),{listed:[['Cart: Count','Second stopped.',['Re-check']]],soon:['First stopped.','JSON or CSV?']});
  assert.deepEqual(list('old'),{listed:[['Cart: Count',undefined,undefined]],soon:['First stopped.','Second stopped.','JSON or CSV?']});
  assert.deepEqual(list('planning','second').soon,['First stopped.']);
  // Whatever set of events is open, each open need stands in the list exactly once.
  const all=['First stopped.','JSON or CSV?','Second stopped.'],events=['planning','first','second'];
  for(let set=0;set<8;set++){
    const chosen=events.filter((_,index)=>set&1<<index),{listed,soon}=list(...chosen);
    assert.equal(listed.length,chosen.length);
    assert.deepEqual([...listed.map(item=>item[1]),...soon].sort(),all,chosen.join());
  }
  // Every choice of the page is listed, also one the owner only says, such as "Not now" (portal faults 325, 432 and 433).
  goal.needs![1]!.suggestions.unshift({label:'Let Crucible repair main first',action:'compose',request:'Repair it.'},{label:'Not now',action:'compose'},{label:'Answer',action:'answer'});
  assert.deepEqual(list('second').listed[0]![2],['Let Crucible repair main first','Not now','Re-check']);
  goal.needs![1]!.suggestions=[{label:'Answer',action:'answer'},{label:'Discard',action:'discard'}];
  assert.deepEqual(list('second').listed[0]![2],['An answer in the owner\'s own words','Discard'],'a question that only an answer solves does not offer Discard alone');
});
