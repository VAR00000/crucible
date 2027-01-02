import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadProject} from '../src/project/project.ts';
import {type Intake} from '../src/store.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {planningQuestionNotice} from '../src/superagent/watch-events.ts';
import {planningQuestion} from '../src/state/planning-question.ts';
import {recordedHold} from './planning-asks.ts';
import {startFixture} from './superagent-start-fixture.ts';

test('the start grant that admitted a request may answer its route question and start its settled plan',t=>{
  const f=startFixture(t);
  f.grant();
  const admitted=f.run(f.intake,f.name);
  assert.equal(admitted.status,0,admitted.stderr);
  const reply=(id:string,content:string,changes:Partial<Intake>={})=>{
    const intake=f.store.intake(id);
    return f.store.updateIntake(id,intake.revision,{pending:false,...changes,messages:[...intake.messages,{role:'assistant',content,ownerPending:true}]});
  };
  const observe=(intake:Intake,key:string)=>{
    const index=intake.messages.length-1;
    f.queue.observe({time:new Date().toISOString(),complete:true,active:[intake.id],uncertain:[],candidates:[{key,stable:true,holdType:'planning',
      hold:recordedHold(intake.id,index,intake.messages[index]!.content),
      event:{kind:'needs-owner',project:intake.project,goal:intake.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
    const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===intake.id)!.event.id;
    const claim=f.run(['superagent','claim',event],f.name);
    assert.equal(claim.status,0,claim.stderr);
    return event;
  };
  const decision=(value:Record<string,string>)=>{
    const file=join(f.state,randomUUID()+'.json');
    writeFileSync(file,JSON.stringify({reason:'The person asked for it.',...value}));
    return file;
  };
  const answer=(event:string,value:Record<string,string>)=>f.run(['superagent','answer',event,decision(value),'--json'],f.name);
  const request=f.store.intakes()[0]!;
  const route=reply(request.id,'Suggested route: none (direct ticket). Reply proceed, skip, or name another route.',
    {temporalAdmission:{...request.temporalAdmission,runId:'planning-run'} as Intake['temporalAdmission']});
  const said='The owner said: use JSON, with a test. Nothing else, build it.';
  const proceeded=answer(observe(route,'route'),{decision:'proceed',reason:said});
  assert.equal(proceeded.status,0,proceeded.stderr);
  const continuation=f.store.intakes().find(item=>item.continuationOf===request.id)!;
  // The planner and the turn reader treat this reply like the owner's, so a settled plan starts at once.
  assert.deepEqual([continuation.messages.at(-1)!.content,continuation.messages.at(-1)!.superagentDecision,typeof continuation.messages.at(-1)!.superagentStart],
    ['proceed',undefined,'string']);
  // Portal fault 220: the owner's words stood in the reason, and the planner asked again what they had answered.
  assert.equal(continuation.messages.at(-1)!.superagentReason,said);
  // A planner that still asks for the go-ahead gets it from the same grant.
  const settled=reply(continuation.id,'Plan settled. Reply "start" to start it.',{ready:true,start:false,
    brief:{outcome:'Use JSON.',acceptance:['The response is JSON.'],dependencies:[]}});
  const event=observe(settled,'settled');
  const brief=JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout);
  assert.ok(brief.commands.some((command:string)=>command.startsWith('crucible superagent answer '+event)),JSON.stringify(brief.commands));
  assert.match(brief.ruling,/no answer ids.*"decision"/);
  const guessed=answer(event,{answer:'proceed'});
  assert.equal(guessed.status,1);
  assert.match(guessed.stderr,/planning question offers no answer ids.*\{"decision"/);
  // A refusal that changed nothing keeps the claim, so the right answer follows at once.
  assert.equal(f.queue.superagents.snapshot().events.find(item=>item.event.id===event)!.claim?.name,f.name);
  const started=answer(event,{decision:'start'});
  assert.equal(started.status,0,started.stderr);
  const go=f.store.intake(continuation.id).messages.at(-1)!;
  assert.deepEqual([go.content,go.superagentDecision,typeof go.superagentStart],['start',undefined,'string']);
  // Without the admitting grant, a settled plan still waits for the owner.
  const owner=f.store.createIntake(request.project,'Use YAML.',{project:loadProject(f.config),backend:request.temporalBackend??null});
  f.store.updateIntake(owner.id,owner.revision,{pending:false});
  const ownerPlan=reply(owner.id,'Plan settled. Reply "start" to start it.',{ready:true,start:false,
    brief:{outcome:'Use YAML.',acceptance:['The response is YAML.'],dependencies:[]}});
  const refused=answer(observe(ownerPlan,'owner-plan'),{decision:'start'});
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/needs the owner’s approval/);
  assert.equal(f.store.intake(owner.id).messages.length,ownerPlan.messages.length);
});

// Live run: a case-list hold the Orchestrator could not settle after the answer refused every answer with its own text.
test('a superagent can answer a planning hold again after the Orchestrator could not write a case list',t=>{
  const f=startFixture(t);
  f.grant();
  assert.equal(f.run(f.intake,f.name).status,0);
  const draft=f.store.createIntake(f.original.id,'Add divide(a, b).',{project:loadProject(f.config),backend:null});
  const question='The Orchestrator could not turn your answer for “Add divide(a, b)” into results it can check.';
  const held=f.store.updateIntake(draft.id,draft.revision,{pending:false,ready:false,start:false,
    brief:{outcome:'Add divide(a, b).',acceptance:['divide works.'],dependencies:[]},
    caseHold:{key:'goal-hold',question,exhausted:true},caseAnswers:[{identity:'goal-hold',answer:'It returns a quotient.'}],
    messages:[...draft.messages,{role:'assistant',content:question,ownerPending:true}]});
  const index=held.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[held.id],uncertain:[],candidates:[{key:'case-hold',stable:true,holdType:'planning',
    hold:recordedHold(held.id,index,question),
    event:{kind:'needs-owner',project:held.project,goal:held.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===held.id)!.event.id;
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const file=join(f.state,'again.json');
  writeFileSync(file,JSON.stringify({decision:'divide(6, 3) returns 2 and divide(1, 0) throws.',reason:'The owner approved.'}));
  const answered=f.run(['superagent','answer',event,file,'--json'],f.name);
  assert.equal(answered.status,0,answered.stderr);
  assert.doesNotMatch(answered.stderr,/could not turn your answer/);
  // The answer reached the Orchestrator as a new planning turn (the fixture's turn reader has already consumed it).
  const sent=f.store.intakes().find(item=>item.id===held.id||item.continuationOf===held.id&&item.messages.some(message=>message.content===
    'divide(6, 3) returns 2 and divide(1, 0) throws.'));
  const given=sent?.messages.find(message=>message.role==='user'&&message.content==='divide(6, 3) returns 2 and divide(1, 0) throws.');
  // The reason goes along, but its "approved" gives no start: the planner still asks the owner to start (portal fault 220).
  assert.deepEqual([given?.superagentReason,typeof given?.superagentDecision,given?.superagentStart],['The owner approved.','string',undefined]);
});

// #1196: `crucible submit` keeps no backend, so the answer to its acceptance question chooses the configured CLI before it stores the reply.
test('an acceptance answer to a submitted request chooses the configured CLI first, also for an answer stored without one',async t=>{
  const f=startFixture(t);
  f.grant();
  const {globalConfigFile}=await import('../src/platform/state-home.ts'),settings=globalConfigFile(f.state);
  mkdirSync(join(settings,'..'),{recursive:true});
  ensureTemporalRoute(f.store,loadProject(f.config));
  const question='What must be true when “Use JSON.” is done?';
  const hold=(outcome:string)=>{
    const draft=f.store.createIntake(f.original.id,outcome,{project:loadProject(f.config),brief:{outcome,acceptance:['It works.'],dependencies:[]}});
    const held=f.store.updateIntake(draft.id,draft.revision,{ready:false,start:false,caseHold:{key:'goal-hold',question},
      messages:[...draft.messages,{role:'assistant',content:question,ownerPending:true}]});
    f.queue.observe({time:new Date().toISOString(),complete:true,active:[held.id],uncertain:[],candidates:[planningQuestionNotice(held,null,planningQuestion(held)!)]});
    const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===held.id)!.event.id;
    assert.equal(f.run(['superagent','claim',event],f.name).status,0);
    return {held:f.store.intake(held.id),event};
  };
  const file=join(f.state,'cases.json');
  writeFileSync(file,JSON.stringify({decision:'The response is JSON.',reason:'The owner said so.'}));
  const answer=(event:string)=>f.run(['superagent','answer',event,file,'--json'],f.name);

  // The configured CLI cannot be used: nothing is stored, and the question stays open for the next try.
  writeFileSync(settings,JSON.stringify({version:1,default:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'}}));
  const {held,event}=hold('Use JSON.');
  const refused=answer(event);
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/Unexpected provider probe/);
  assert.deepEqual(f.store.intake(held.id),held);
  unlinkSync(settings);
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const answered=answer(event);
  assert.equal(answered.status,0,answered.stderr);
  assert.ok(f.store.intake(held.id).temporalBackend?.commands.copilot,'without a configuration the built-in default is chosen by name');

  // An earlier version stored the answer without a CLI, and its turn never started. The same answer picks it up.
  const stored=hold('Use YAML.');
  const key=JSON.parse(answered.stdout).key.replace(event,stored.event);
  f.store.requestIntakeMessage(stored.held.id,'The response is JSON.',{revision:stored.held.revision,backend:undefined,superagent:{key,start:false}});
  const resumed=answer(stored.event);
  assert.equal(resumed.status,0,resumed.stderr);
  const after=f.store.intake(stored.held.id);
  assert.equal(after.pending,false);
  assert.ok(after.temporalBackend?.commands.copilot);
  assert.equal(after.messages.filter(message=>message.content==='The response is JSON.').length,1,'the answer is not stored twice');
});

// #1197: the house rules changed after the request was approved. Restored, the same request is planned again from its event.
test('a planning turn that the changed house rules stopped fails with an event that takes an answer',async t=>{
  const f=startFixture(t);
  ensureTemporalRoute(f.store,loadProject(f.config));
  const {processConsoleTurn}=await import('../src/temporal/console-turn.mjs' as string);
  const draft=f.store.createIntake(f.original.id,'Use JSON.',{project:loadProject(f.config),backend:null,planningArchitectureRules:[[join(f.repo,'gone.md'),'0']]});
  const stopped=await processConsoleTurn(f.store,f.state,draft.id,new AbortController().signal,()=>{throw Error('no worker is needed');});
  assert.match(stopped.lastError,/house rules differ/);
  assert.equal(planningQuestion(stopped)?.cause.kind,'planning-failed');
});

test('a request that is cancelled while its planning turn is being prepared ends without an error',async t=>{
  const f=startFixture(t);
  ensureTemporalRoute(f.store,loadProject(f.config));
  const {issueKeptTurn}=await import('../src/temporal/console-turn.mjs' as string);
  const draft=f.store.createIntake(f.original.id,'Use JSON.',{project:loadProject(f.config),backend:null});
  const issuing=issueKeptTurn(f.store,f.state,draft.id,new Proxy({},{get(){throw Error('nothing is issued');}}),'queue');
  f.store.updateIntake(draft.id,draft.revision,{pending:false,withdrawn:{at:new Date().toISOString(),by:'owner'},dashboardDismissedAt:new Date().toISOString()});
  const turn=await issuing;
  assert.deepEqual([turn.pending,turn.withdrawn?.by,turn.temporalTurnInvocation],[false,'owner',undefined]);
});

// #837: the start grant's go-ahead admits delivery itself; a failed admission is reported, and a retry admits it.
test('a start grant\'s go-ahead admits delivery, and a retry after a failed admission admits it',t=>{
  const f=startFixture(t);
  f.grant();
  const admitted=f.run(f.intake,f.name);
  assert.equal(admitted.status,0,admitted.stderr);
  const request=f.store.intakes()[0]!;
  const route=f.store.updateIntake(request.id,request.revision,{pending:false,
    temporalAdmission:{...request.temporalAdmission,runId:'planning-run'} as Intake['temporalAdmission'],
    messages:[...request.messages,{role:'assistant',content:'Suggested route: none (direct ticket). Reply proceed, skip, or name another route.',ownerPending:true}]});
  const index=route.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[route.id],uncertain:[],candidates:[{key:'route',stable:true,holdType:'planning',
    hold:recordedHold(route.id,index,route.messages[index]!.content),
    event:{kind:'needs-owner',project:route.project,goal:route.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===route.id)!.event.id;
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const file=join(f.state,'proceed.json');
  writeFileSync(file,JSON.stringify({decision:'proceed',reason:'The person asked for it.'}));
  const answer=()=>f.run(['superagent','answer',event,file,'--json'],f.name);
  const delegated=()=>existsSync(f.delegations)?readFileSync(f.delegations,'utf8').trim().split('\n').filter(Boolean):[];
  // The planning turn settles the plan with the go-ahead; admission then fails once.
  writeFileSync(f.turn,JSON.stringify({ready:true,start:true,deliveryStartAt:Date.now(),brief:{outcome:'Use JSON.',acceptance:['The response is JSON.'],dependencies:[]}}));
  writeFileSync(f.delegationFailure,'');
  const failed=answer();
  assert.equal(failed.status,1,failed.stdout);
  assert.match(failed.stderr,/worker is unreachable/);
  const plan=f.store.intakes().find(item=>item.continuationOf===request.id)!;
  assert.deepEqual(delegated(),[plan.id],'the answer admits the plan it started');
  // The failed answer leaves the plan queued and the event open, so the superagent can retry it.
  const after=f.store.intake(plan.id);
  assert.deepEqual([after.ready,after.start,after.temporalAdmission],[true,true,undefined]);
  assert.equal(f.queue.superagents.snapshot().events.find(item=>item.event.id===event)?.status,'pending');
  unlinkSync(f.delegationFailure);
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const retried=answer();
  assert.equal(retried.status,0,retried.stderr);
  assert.deepEqual(delegated(),[plan.id,plan.id]);
});

// #829 (public #38): the owner's start of a settled plan answers its planning hold for the superagent that claimed it.
test('the owner starting a settled plan resolves the planning event a superagent claimed',async t=>{
  const f=startFixture(t);
  const draft=f.store.createIntake(f.original.id,'Use YAML.',{project:loadProject(f.config),backend:null});
  const plan=f.store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,start:false,
    brief:{outcome:'Use YAML.',acceptance:['The response is YAML.'],dependencies:[]},
    messages:[...draft.messages,{role:'assistant',content:'Plan settled. Reply "start" to start it.',ownerPending:true}]});
  const index=plan.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[plan.id],uncertain:[],candidates:[{key:'settled',stable:true,
    holdType:'planning',hold:recordedHold(plan.id,index,plan.messages[index]!.content),
    event:{kind:'needs-owner',project:plan.project,goal:plan.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===plan.id)!.event.id;
  const claim=f.run(['superagent','claim',event],f.name);
  assert.equal(claim.status,0,claim.stderr);
  const brief=()=>JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout);
  assert.equal(brief().handled,false);
  // A start that is refused answers nothing, so the claim stays with the superagent.
  const {ownerStartsPlan}=await import('../src/superagent/superagent-actions.ts');
  await assert.rejects(ownerStartsPlan(f.state,f.store,plan.id,false,async()=>{throw Error('Temporal route changed during admission');}),/route changed/);
  assert.equal(brief().handled,false);
  assert.equal(f.queue.superagents.snapshot().events.find(item=>item.event.id===event)?.claim?.name,f.name);
  const started=f.run(['delegate',plan.id,String(plan.revision)]);
  assert.equal(started.status,0,started.stderr);
  const settled=brief();
  assert.equal(settled.handled,true);
  assert.equal(settled.resolution.actor,'owner');
  const resolved=f.queue.superagents.snapshot().events.find(item=>item.event.kind==='hold-resolved'&&item.event.relatedEvent===event);
  assert.ok(resolved,'the claimant is told the owner resolved the hold');
  const log=JSON.parse(f.run(['superagent','log','--json']).stdout) as {superagent:string;event?:string;action:string;result:string}[];
  assert.ok(log.some(entry=>entry.superagent==='owner'&&entry.event===event&&entry.action==='start'&&entry.result==='handled'),JSON.stringify(log));
});

// #828 item 6 (#824 review): only the admitting grant, unchanged, under its own credential and in scope, starts a plan.
test('planning start refuses a stale grant, another credential and a scoped watcher',async t=>{
  const f=startFixture(t);
  const grant=f.grant();
  const {holdsAdmittingStartGrant}=await import('../src/superagent/superagent-start.ts');
  const credential=f.queue.superagents.credential(f.name).credential;
  const actor={name:f.name,run:randomUUID(),credential};
  const root=f.store.createIntake(f.original.id,'Use JSON.',{project:loadProject(f.config),backend:null,
    superagent:{name:f.name,credential,checksHash:grant.checksHash,permissionsHash:grant.permissionsHash}});
  const asked=f.store.updateIntake(root.id,root.revision,{pending:false,
    temporalAdmission:{...root.temporalAdmission,runId:'planning-run'} as Intake['temporalAdmission'],
    messages:[...root.messages,{role:'assistant',content:'Suggested route: none. Reply proceed.',ownerPending:true}]});
  const plan=f.store.continueIntakePlanning(root.id,asked.revision,'proceed',loadProject(f.config),null);
  const starts=(grants=[grant],who:typeof actor=actor,scope?:{project?:string;goal?:string})=>
    holdsAdmittingStartGrant(f.store,grants,who,plan,scope);
  assert.equal(starts(),true,'the admitting grant starts its own continuation');
  assert.equal(starts([{...grant,permissionsHash:'0'.repeat(64)}]),false,'re-approved worker permissions');
  assert.equal(starts([{...grant,checksHash:'0'.repeat(64)}]),false,'re-approved checks');
  assert.equal(starts([]),false,'revoked grant');
  assert.equal(starts(undefined,{...actor,credential:randomUUID()}),false,'reinstalled identity');
  assert.equal(starts(undefined,{name:'other',run:actor.run,credential}),false,'another identity');
  assert.equal(starts(undefined,actor,{project:f.original.id}),true,'a watcher scoped to the project');
  assert.equal(starts(undefined,actor,{project:'elsewhere'}),false,'a watcher scoped to another project');
  assert.equal(starts(undefined,actor,{project:f.original.id,goal:plan.id}),false,'a watcher scoped to one goal');
  // The brief offers the start only when the answer would count, so it follows the listener's scope too.
  const settled=f.store.updateIntake(plan.id,f.store.intake(plan.id).revision,{pending:false,ready:true,start:false,
    brief:{outcome:'Use JSON.',acceptance:['The response is JSON.'],dependencies:[]},
    messages:[...f.store.intake(plan.id).messages,{role:'assistant',content:'Plan settled. Reply "start" to start it.',ownerPending:true}]});
  const index=settled.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[settled.id],uncertain:[],candidates:[{key:'settled',stable:true,
    holdType:'planning',hold:recordedHold(settled.id,index,settled.messages[index]!.content),
    event:{kind:'needs-owner',project:settled.project,goal:settled.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===settled.id)!.event.id;
  const {superagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const offers=async(scope?:{project?:string;goal?:string})=>(await superagentBrief(f.state,f.queue.superagents,event,actor,scope))
    .commands.some(command=>command.startsWith('crucible superagent answer '+event));
  assert.equal(await offers(),true);
  assert.equal(await offers({project:f.original.id}),true);
  assert.equal(await offers({project:f.original.id,goal:root.id}),false);
});

// #828 item 6: answering a planning event of a conversation the owner dismissed says so.
test('a superagent answer to a dismissed planning conversation says it was dismissed',t=>{
  const f=startFixture(t);
  f.grant();
  const admitted=f.run(f.intake,f.name);
  assert.equal(admitted.status,0,admitted.stderr);
  const request=f.store.intakes()[0]!;
  const route=f.store.updateIntake(request.id,request.revision,{pending:false,
    temporalAdmission:{...request.temporalAdmission,runId:'planning-run'} as Intake['temporalAdmission'],
    messages:[...request.messages,{role:'assistant',content:'Suggested route: none (direct ticket). Reply proceed, skip, or name another route.',ownerPending:true}]});
  const index=route.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[route.id],uncertain:[],candidates:[{key:'route',stable:true,holdType:'planning',
    hold:recordedHold(route.id,index,route.messages[index]!.content),
    event:{kind:'needs-owner',project:route.project,goal:route.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===route.id)!.event.id;
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  f.store.updateIntake(route.id,route.revision,{dashboardDismissedAt:new Date().toISOString()});
  const file=join(f.state,'proceed.json');
  writeFileSync(file,JSON.stringify({decision:'proceed',reason:'The person asked for it.'}));
  const answered=f.run(['superagent','answer',event,file,'--json'],f.name);
  assert.equal(answered.status,1,answered.stdout);
  assert.match(answered.stderr,/The owner dismissed this planning conversation/);
});

// #828 item 3: the owner's own `superagent answer`, without --as, starts a settled plan, as `crucible delegate` would.
test('the owner answering a settled plan\'s event without --as starts it',t=>{
  const f=startFixture(t);
  // The owner's first request opens the project's Temporal route.
  const opened=f.run(f.intake);
  assert.equal(opened.status,0,opened.stderr);
  const draft=f.store.createIntake(f.original.id,'Use YAML.',{project:loadProject(f.config),backend:null});
  const plan=f.store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,start:false,
    brief:{outcome:'Use YAML.',acceptance:['The response is YAML.'],dependencies:[]},
    messages:[...draft.messages,{role:'assistant',content:'Plan settled. Reply "start" to start it.',ownerPending:true}]});
  const index=plan.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[plan.id],uncertain:[],candidates:[{key:'settled',stable:true,
    holdType:'planning',hold:recordedHold(plan.id,index,plan.messages[index]!.content),
    event:{kind:'needs-owner',project:plan.project,goal:plan.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===plan.id)!.event.id;
  const file=join(f.state,'start.json');
  writeFileSync(file,JSON.stringify({decision:'start',reason:'Go.'}));
  writeFileSync(f.turn,JSON.stringify({ready:true,start:true,deliveryStartAt:Date.now(),brief:{outcome:'Use YAML.',acceptance:['The response is YAML.'],dependencies:[]}}));
  const answered=f.run(['superagent','answer',event,file,'--json']);
  assert.equal(answered.status,0,answered.stderr);
  const go=f.store.intake(plan.id).messages.at(-1)!;
  assert.deepEqual([go.content,go.superagentDecision,typeof go.superagentStart],['start',undefined,'string']);
  assert.deepEqual(readFileSync(f.delegations,'utf8').trim().split('\n').at(-1),plan.id,'the owner\'s answer admits the settled plan');
  const log=f.queue.superagents.log();
  assert.ok(log.some(row=>row.superagent==='owner'&&row.event===event&&row.result==='handled'),JSON.stringify(log.slice(0,5)));
});

// #828: an identity acting with delegated owner authority is named in the audit, not the owner.
test('a settled plan started with delegated owner authority is attributed to the identity',t=>{
  const f=startFixture(t);
  const granted=f.run(['superagent','permissions',f.name,'--grant','owner','--project','sample']);
  assert.equal(granted.status,0,granted.stderr);
  const draft=f.store.createIntake(f.original.id,'Use YAML.',{project:loadProject(f.config),backend:null});
  const plan=f.store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,start:false,
    brief:{outcome:'Use YAML.',acceptance:['The response is YAML.'],dependencies:[]},
    messages:[...draft.messages,{role:'assistant',content:'Plan settled. Reply "start" to start it.',ownerPending:true}]});
  const index=plan.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[plan.id],uncertain:[],candidates:[{key:'settled',stable:true,
    holdType:'planning',hold:recordedHold(plan.id,index,plan.messages[index]!.content),
    event:{kind:'needs-owner',project:plan.project,goal:plan.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===plan.id)!.event.id;
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const started=f.run(['delegate',plan.id,String(plan.revision)],f.name);
  assert.equal(started.status,0,started.stderr);
  const settled=JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout);
  assert.equal(settled.handled,true);
  assert.equal(settled.resolution.actor,f.name);
  const log=f.queue.superagents.log();
  assert.ok(log.some(row=>row.superagent===f.name&&row.authority==='owner'&&row.event===event&&row.action==='start'&&row.result==='handled'),
    JSON.stringify(log.slice(0,6)));
  assert.ok(log.some(row=>row.superagent===f.name&&row.authority==='owner'&&row.action==='delegate'&&row.result==='requested'));
  assert.ok(!log.some(row=>row.superagent==='owner'&&(row.action==='delegate'||row.event===event)),JSON.stringify(log.slice(0,6)));
  assert.match(f.run(['superagent','log']).stdout,new RegExp(`${f.name} as owner start \\(handled\\) ${event}`));
});

// Live run, day 6: "Only plan this, do not start it: I will start it myself" was started by the superagent once the plan had settled.
test('a plan the owner kept back is started only on the owner\'s word, which a superagent with owner authority passes on as its answer (#1125, portal fault 211)',t=>{
  const f=startFixture(t);
  const own=(...projects:string[])=>f.queue.superagents.setPermissionsAndOwnerProjects(f.name,['answer'],[],projects,Date.now());
  own('sample');
  ensureTemporalRoute(f.store,loadProject(f.config));
  const kept=()=>{
    const draft=f.store.createIntake(f.original.id,'Use YAML. Only plan this, do not start it.',{project:loadProject(f.config),backend:null});
    const plan=f.store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,start:false,planOnly:true,
      brief:{outcome:'Use YAML.',acceptance:['The response is YAML.'],dependencies:[]},
      messages:[...draft.messages,{role:'assistant',content:'Plan ready, not started.',ownerPending:true}]});
    const index=plan.messages.length-1;
    f.queue.observe({time:new Date().toISOString(),complete:true,active:[plan.id],uncertain:[],candidates:[{key:plan.id,stable:true,
      holdType:'planning',hold:recordedHold(plan.id,index,plan.messages[index]!.content),
      event:{kind:'needs-owner',project:plan.project,goal:plan.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
    const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===plan.id)!.event.id;
    assert.equal(f.run(['superagent','claim',event],f.name).status,0);
    return {plan,event};
  };
  const {plan,event}=kept();
  const brief=()=>JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout);
  const answers=()=>brief().commands.some((command:string)=>command.startsWith('crucible superagent answer '));
  assert.ok(answers());
  assert.match(brief().ruling,new RegExp(`kept its start.*"decision":"start".*crucible delegate ${plan.id} ${plan.revision} --as ${f.name}.*waits under Drafts`));
  const answer=(id:string,decision:string)=>{
    const file=join(f.state,'answer.json');
    writeFileSync(file,JSON.stringify({decision,reason:'The owner said: start the delivery as planned.'}));
    return f.run(['superagent','answer',id,file,'--json'],f.name);
  };
  const unchanged=()=>assert.deepEqual([f.store.intake(plan.id).messages.length,f.store.intake(plan.id).start],[plan.messages.length,false]);
  // Any other answer leaves the plan as it is, and so does a reply that is no answer to the hold.
  const other=answer(event,'Proceed with JSON instead.');
  assert.equal(other.status,1,other.stdout);
  assert.match(other.stderr,/The owner asked for this plan only and kept its start/);
  unchanged();
  const words=join(f.state,'start.txt');
  writeFileSync(words,'start');
  const replied=f.run(['intake',f.config,words,plan.id],f.name);
  assert.equal(replied.status,1,replied.stdout);
  assert.match(replied.stderr,/The owner asked for this plan only and kept its start/);
  // Without owner authority the answer starts nothing, and the refusal names the command.
  own();
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  assert.ok(!answers());
  const refused=answer(event,'start');
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,new RegExp(`An answer does not start it.*crucible delegate ${plan.id} ${plan.revision} --as ${f.name}`));
  unchanged();
  // With it, "start" starts the plan at once, as the command does, and the hold is answered.
  own('sample');
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const started=answer(event,'start');
  assert.equal(started.status,0,started.stderr);
  assert.equal(readFileSync(f.delegations,'utf8').trim(),plan.id);
  assert.equal(JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout).handled,true);
  assert.ok(f.queue.superagents.log().some(row=>row.superagent===f.name&&row.authority==='owner'&&row.event===event));
  // The command goes on working as well.
  const second=kept(),delegated=f.run(['delegate',second.plan.id,String(second.plan.revision)],f.name);
  assert.equal(delegated.status,0,delegated.stderr);
});

// #826 (public #37 comment): the owner can delegate owner authority to a named identity, per project or for every project.
test('owner authority delegated to a superagent runs goal commands under --as, inside its projects only',t=>{
  const f=startFixture(t);
  const permissions=(...args:string[])=>{
    const result=f.run(['superagent','permissions',f.name,...args,'--json']);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout) as string[];
  };
  f.refuse(['project','archive','sample'],/Missing permission 'owner'.*--grant owner \[--project <id>\]/s);
  const missing=f.run(['superagent','permissions',f.name,'--grant','owner','--project','missing']);
  assert.equal(missing.status,1);
  assert.match(missing.stderr,/No registered project has the ID missing/);
  assert.ok(permissions('--grant','owner','--project','sample').includes('owner'));
  assert.deepEqual(f.queue.superagents.get(f.name).ownerProjects,['sample']);
  // An id that also names a folder beside the command is still an id (#828).
  mkdirSync(join(f.state,'sample'),{recursive:true});
  const archived=f.run(['project','archive','sample'],f.name);
  assert.equal(archived.status,0,archived.stderr);
  assert.match(archived.stdout,/sample is archived/);
  f.refuse(['project','archive','elsewhere'],/Missing permission 'owner'/);
  // A project file that no longer names the registered project is outside the delegation.
  const edited=join(f.repo,'crucible.json'),approved=readFileSync(edited,'utf8');
  writeFileSync(edited,JSON.stringify({...JSON.parse(approved),id:'elsewhere'}));
  const moved=f.run(['submit',edited,f.brief],f.name);
  assert.equal(moved.status,1,moved.stdout);
  writeFileSync(edited,approved);
  assert.deepEqual(f.store.intakes(),[]);
  // Credentials are checked in the text the handlers read: an escaped token in a JSON brief and a retry report count too (#828).
  const escaped=join(f.state,'escaped-brief.json');
  writeFileSync(escaped,JSON.stringify({outcome:'Use JSON.',acceptance:['The response is JSON.']})
    .replace('Use JSON.','Use '+[...f.token].map(char=>'\\u'+char.charCodeAt(0).toString(16).padStart(4,'0')).join('')));
  f.refuse(['submit',edited,escaped],/Remove the credential/);
  const report=join(f.state,'retry-report.txt');
  writeFileSync(report,'Retry with '+f.token);
  f.refuse(['intake',edited,f.request,'--retry-report',report],/Remove the credential/);
  writeFileSync(report,Buffer.from('Retry with '+f.token,'utf16le'));
  f.refuse(['intake',edited,f.request,'--retry-report',report],/Remove the credential/);
  if(process.platform!=='win32'){
    const fifo=join(f.state,'brief.fifo');
    assert.equal(spawnSync('mkfifo',[fifo]).status,0);
    f.refuse(['submit',edited,fifo],/not a regular file/);
  }
  assert.deepEqual(f.store.intakes(),[]);
  permissions('--grant','owner');
  assert.deepEqual(f.queue.superagents.get(f.name).ownerProjects,['sample','*']);
  // Owner authority for every project acts as the owner for permissions too, its own owner authority included (#929).
  const own=f.run(['superagent','permissions',f.name,'--grant','cancel'],f.name);
  assert.equal(own.status,0,own.stderr);
  assert.ok(f.queue.superagents.get(f.name).permissions.includes('cancel'));
  const narrowed=f.run(['superagent','permissions',f.name,'--revoke','owner','--project','sample'],f.name);
  assert.equal(narrowed.status,0,narrowed.stderr);
  assert.deepEqual(f.queue.superagents.get(f.name).ownerProjects,['*']);
  const unarchived=f.run(['project','unarchive','sample'],f.name);
  assert.equal(unarchived.status,0,unarchived.stderr);
  const log=f.queue.superagents.log(f.name);
  assert.ok(log.some(row=>row.action==='project archive'&&row.decision==='As owner'&&row.reason==='Project sample'),JSON.stringify(log.slice(0,5)));
  assert.ok(log.some(row=>row.action==='project unarchive'&&row.reason==='Project (all projects)'));
  assert.ok(f.queue.superagents.log().some(row=>row.action==='grant owner'&&row.reason===`${f.name} · all projects`));
  assert.match(f.run(['superagent','list']).stdout,/owner for all projects/);
  assert.equal(permissions('--revoke','owner').includes('owner'),false);
  assert.equal(f.queue.superagents.get(f.name).ownerProjects,undefined);
  f.refuse(['project','archive','sample'],/Missing permission 'owner'/);
});

test('--pull-request records who passed on the wish for a pull request, on a fresh request only (#1270)',async t=>{
  const f=startFixture(t,{});
  f.grant();
  const start=(command:string[],as?:string)=>{
    const result=f.run(command,as);
    assert.equal(result.status,0,result.stderr);
    return f.store.intakes().at(-1)!;
  };
  const brief=(outcome:string)=>writeFileSync(f.brief,JSON.stringify({outcome,acceptance:[outcome]}));
  const asked=start([...f.intake,'--pull-request'],f.name);
  assert.equal(asked.pullRequest?.wanted?.by,f.name);
  assert.match(f.run([...f.intake,asked.id,'--pull-request']).stderr,/Ask for a pull request on a fresh request/);
  brief('Use YAML.');
  assert.equal(start([...f.submit,'--pull-request'],f.name).pullRequest?.wanted?.by,f.name);
  brief('Use TOML.');
  assert.equal(start([...f.submit,'--pull-request']).pullRequest?.wanted?.by,'owner');
  brief('Use INI.');
  assert.equal(start(f.submit).pullRequest,undefined);
});

test('feature delivery follows an approved branch across intake, submit and publication without moving main',async t=>{
  const f=startFixture(t,{deliveryBranches:['feature/*','VR/*']});
  f.git('add','crucible.json');
  f.git('commit','-m','Approve delivery namespaces');
  const grant=f.grant();
  const {GitDelivery}=await import('../src/project/git.ts');
  const git=new GitDelivery(),main=f.store.project('sample'),base=await git.target(main);
  const admit=(command:string[],branch:string)=>{
    const result=f.run([...command,'--delivery-branch',branch],f.name);
    assert.equal(result.status,0,result.stderr);
    return f.store.intakes().at(-1)!.temporalProject!;
  };
  const first=admit(f.intake,'feature/json');
  const id=f.store.intakes()[0]!.id;
  const redirect=f.run([...f.intake,id,'--delivery-branch','feature/swap']);
  assert.equal(redirect.status,1);
  assert.match(redirect.stderr,/only on a fresh request/);
  const reply=f.run([...f.intake,id]);
  assert.equal(reply.status,0,reply.stderr);
  assert.deepEqual(f.store.intake(id).temporalProject,first);
  assert.equal(first.target,'feature/json');
  assert.equal(await git.target(first),base);
  assert.deepEqual(first.checks,main.checks);
  assert.equal(await git.command(f.repo,'branch','--show-current'),'main');
  f.git('switch','-c','candidate');
  writeFileSync(join(f.repo,'result.txt'),'JSON');
  f.git('add','result.txt');
  f.git('commit','-m','First implementation');
  const candidate=await git.command(f.repo,'rev-parse','HEAD');
  f.git('switch','main');
  f.git('symbolic-ref','refs/heads/main','refs/heads/feature/json');
  await assert.rejects(git.target(first),/direct branch|symbolic/i);
  f.git('update-ref','--no-deref','refs/heads/main',base);
  await git.publish(first,candidate,base);
  // Each submit is other work: a repeat of a waiting request is refused.
  writeFileSync(f.brief,JSON.stringify({outcome:'Use YAML.',acceptance:['YAML is used.']}));
  const second=admit(f.submit,'feature/json');
  assert.equal(await git.target(second),candidate);
  assert.equal(f.store.project('sample').target,'main');
  assert.equal(await git.target(main),base);
  assert.deepEqual(f.queue.superagents.get(f.name).startGrants,[grant]);
  writeFileSync(f.brief,JSON.stringify({outcome:'Use TOML.',acceptance:['TOML is used.']}));
  const normal=f.run(f.submit,f.name);
  assert.equal(normal.status,0,normal.stderr);
  assert.equal(f.store.intakes().at(-1)!.temporalProject?.target,'main');
  f.git('branch','-f','feature/json','main');
  await assert.rejects(git.target(second),/rewritten|descend/);
});

test('feature delivery refuses unapproved, stale, redirected, divergent and policy-changing branches',t=>{
  const f=startFixture(t,{deliveryBranches:['feature/*']});
  f.git('branch','feature/old');
  f.git('add','crucible.json');
  f.git('commit','-m','Approval base');
  f.git('symbolic-ref','refs/heads/feature/alias','refs/heads/main');
  f.git('symbolic-ref','refs/heads/feature/dangling','refs/heads/missing');
  f.git('switch','-c','feature/policy');
  writeFileSync(join(f.repo,'ARCHITECTURE.md'),'Changed invariants');
  f.git('add','ARCHITECTURE.md');
  f.git('commit','-m','Different policy');
  f.git('switch','main');
  f.grant();
  const reject=(branch:string,reason:RegExp)=>f.refuse([...f.submit,'--delivery-branch',branch],reason);
  for(const branch of ['main','VR/x','feature/../main','feature/x.lock','feature/@{1}','feature/-x'])
    reject(branch,/delivery branch/i);
  reject('feature/alias',/symbolic|direct branch/i);
  reject('feature/dangling',/symbolic|direct branch/i);
  reject('feature/old',/main changed crucible\.json since feature\/old forked from it\. Merge main into feature\/old/);
  reject('feature/policy',/ARCHITECTURE.md/);
  // Without the setting the owner reads which line to add to which file, never a prefix that the setting refuses (day 6 live run).
  f.configure({deliveryBranches:undefined});
  f.grant();
  reject('feature/geometry',/delivers only to main\. To allow feature\/geometry, add "deliveryBranches": \["feature\/\*"\] to .*crucible\.json and commit it/);
  for(const branch of ['geometry','factory/geometry','feature/x.lock'])reject(branch,/^(?!.*"deliveryBranches").*Choose a delivery branch/s);
  f.configure({deliveryBranches:['feature/*','new/*']});
  reject('new/test',/worker permissions changed/i);
  assert.equal(existsSync(join(f.repo,'.git','refs','heads','new','test')),false);
  assert.deepEqual(f.store.intakes(),[]);
  for(const pattern of ['*','factory/*','refs/*','feature*','../*','feature/../*'])
    assert.throws(()=>loadProject(f.config,JSON.stringify({...f.original,deliveryBranches:[pattern]})),/deliveryBranches/);
});

// #843: a same-PR follow-up or Run again needs no merge of main when main changed no policy file since the fork.
test('feature delivery keeps a branch behind the integration tip at its fork point',async t=>{
  const f=startFixture(t,{deliveryBranches:['feature/*']});
  f.git('add','crucible.json');
  f.git('commit','-m','Approval base');
  f.git('branch','feature/behind');
  writeFileSync(join(f.repo,'other.txt'),'unrelated');
  f.git('add','other.txt');
  f.git('commit','-m','Main moves on');
  f.grant();
  const {GitDelivery}=await import('../src/project/git.ts');
  const git=new GitDelivery(),fork=(await git.command(f.repo,'rev-parse','feature/behind')).trim();
  const result=f.run([...f.submit,'--delivery-branch','feature/behind'],f.name);
  assert.equal(result.status,0,result.stderr);
  const admitted=f.store.intakes().at(-1)!.temporalProject!;
  assert.equal(admitted.target,'feature/behind');
  assert.equal(admitted.delivery?.base,fork,'the captured base is the fork point, not the moved integration tip');
  assert.equal(await git.target(admitted),fork);
  writeFileSync(join(f.repo,'ARCHITECTURE.md'),'New invariants');
  f.git('add','ARCHITECTURE.md');
  f.git('commit','-m','Main changes policy');
  writeFileSync(f.brief,JSON.stringify({outcome:'Use YAML.',acceptance:['YAML is used.']}));
  f.refuse([...f.submit,'--delivery-branch','feature/behind'],/main changed ARCHITECTURE\.md since feature\/behind forked from it\. Merge main into feature\/behind/);
});

// #1466: the owner did what the refusal asked, and Run again still compared with main as the first run had found it.
test('Run again takes the delivery branch and main as they are now',async t=>{
  const f=startFixture(t,{deliveryBranches:['feature/*']});
  f.git('add','crucible.json');
  f.git('commit','-m','Approval base');
  const {GitDelivery}=await import('../src/project/git.ts'),{deliveryProject}=await import('../src/project/delivery-branch.ts');
  const project=loadProject(f.config),first=await deliveryProject(f.store,project,'feature/again');
  writeFileSync(join(f.repo,'ARCHITECTURE.md'),'The approved sentence.');
  f.git('add','ARCHITECTURE.md');
  f.git('commit','-m','Approved on main');
  await assert.rejects(deliveryProject(f.store,project,undefined,first,true),/Merge main into feature\/again, then try again/);
  f.git('switch','feature/again');
  writeFileSync(join(f.repo,'ARCHITECTURE.md'),'The approved sentence, and one more.');
  f.git('add','ARCHITECTURE.md');
  f.git('commit','-m','Not approved');
  const git=new GitDelivery();
  await assert.rejects(git.target(first),/policy differs from main: ARCHITECTURE\.md/,'main has another text');
  f.git('reset','--hard','HEAD~1');
  f.git('merge','--no-edit','main');
  // A goal that is still running brought in main by itself (#1465): what main approved is no change of the branch.
  assert.equal(await git.target(first),await git.featureHead(f.repo,'feature/again'));
  writeFileSync(join(f.repo,'ARCHITECTURE.md'),'The approved sentence, and one more.');
  f.git('commit','-a','-m','Not approved');
  await assert.rejects(git.target(first),/policy differs from main: ARCHITECTURE\.md/,'the branch changed it itself');
  await assert.rejects(deliveryProject(f.store,project,undefined,first,true),/policy differs from main: ARCHITECTURE\.md/);
  f.git('reset','--hard','HEAD~1');
  f.git('switch','main');
  // Taking back what main approved is a change of the branch too, also when that is the text it started with.
  f.git('switch','feature/again');
  f.git('rm','ARCHITECTURE.md');
  f.git('commit','-m','The old text');
  await assert.rejects(git.target(first),/policy differs from main: ARCHITECTURE\.md/,'the branch took back what main approved');
  f.git('reset','--hard','HEAD~1');
  f.git('switch','main');
  // The owner may also have rebased the branch. Only the earlier request cannot go on then.
  const behind=await deliveryProject(f.store,project,'feature/rebased');
  f.git('switch','feature/rebased');
  f.git('commit','--allow-empty','-m','Work on the branch');
  const rebased=await deliveryProject(f.store,project,undefined,behind,true);
  f.git('commit','--amend','--allow-empty','-m','Work on the branch, rewritten');
  f.git('switch','main');
  await assert.rejects(deliveryProject(f.store,project,undefined,rebased),/rewritten/);
  assert.equal((await deliveryProject(f.store,project,undefined,rebased,true)).delivery?.head,await git.featureHead(f.repo,'feature/rebased'));
  const again=await deliveryProject(f.store,project,undefined,first,true);
  assert.equal(again.target,'feature/again');
  assert.equal(again.delivery?.base,await git.featureHead(f.repo,'main'));
  f.git('branch','-D','feature/again');
  await assert.rejects(deliveryProject(f.store,project,undefined,first,true),/delivery branch is missing/);
});

test('a refused request removes the delivery branch it created, and the store trusts only the registered prefixes',async t=>{
  const f=startFixture(t,{deliveryBranches:['feature/*']});
  f.git('add','crucible.json');
  f.git('commit','-m','Approval base');
  const {GitDelivery}=await import('../src/project/git.ts');
  const {deliveryProject,discardCreatedDelivery,retainCreatedDelivery}=await import('../src/project/delivery-branch.ts');
  const git=new GitDelivery(),project=loadProject(f.config);
  const created=await deliveryProject(f.store,project,'feature/refused');
  assert.ok(await git.featureHead(f.repo,'feature/refused'));
  await discardCreatedDelivery(f.store,created);
  assert.equal(await git.featureHead(f.repo,'feature/refused'),undefined,'an unused new branch is removed');
  const kept=await deliveryProject(f.store,project,'feature/kept');
  retainCreatedDelivery(kept);
  await discardCreatedDelivery(f.store,kept);
  assert.ok(await git.featureHead(f.repo,'feature/kept'),'a branch an intake retained stays');
  const moved=await deliveryProject(f.store,project,'feature/moved');
  f.git('switch','feature/moved');
  writeFileSync(join(f.repo,'work.txt'),'owner work');
  f.git('add','work.txt');
  f.git('commit','-m','Owner work');
  f.git('switch','main');
  await discardCreatedDelivery(f.store,moved);
  assert.ok(await git.featureHead(f.repo,'feature/moved'),'a branch that moved since it was created stays');
  const visited=await deliveryProject(f.store,project,'feature/visited');
  f.git('switch','feature/visited');
  await discardCreatedDelivery(f.store,visited);
  assert.ok(await git.featureHead(f.repo,'feature/visited'),'a branch the owner has checked out meanwhile stays (#1445)');
  f.git('switch','main');
  const existing=await deliveryProject(f.store,project,'feature/kept');
  await discardCreatedDelivery(f.store,existing);
  assert.ok(await git.featureHead(f.repo,'feature/kept'),'an existing branch is never removed');
  const forged={...kept,target:'other/x',deliveryBranches:['feature/*','other/*'],delivery:{...kept.delivery!,branch:'other/x'}};
  assert.throws(()=>f.store.createIntake('sample','Use JSON.',{project:forged}),/does not match its registered repository and target/);
  assert.equal(f.store.createIntake('sample','Use JSON.',{project:kept}).temporalProject?.target,'feature/kept');
  const shared=await deliveryProject(f.store,project,'feature/shared');
  f.store.createIntake('sample','Use JSON.',{project:shared});
  await discardCreatedDelivery(f.store,shared);
  assert.ok(await git.featureHead(f.repo,'feature/shared'),'a branch an intake records stays even if this request fails');
});

// Public #52: a delivered goal edited the project's checks, so the start grant went stale with only the word "checks".
