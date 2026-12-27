import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {Context} from '@temporalio/activity';
import {assignmentFingerprint} from '../../src/work/assignment-fingerprint.ts';
import {CostLedger,costLedgerFile,normalizedCostState} from '../../src/checks/cost-budget.ts';
import {invocationCost} from '../../src/runtime/invocation-cost.ts';
import {canonicalPath} from '../../src/platform/path-identity.ts';
import {FactoryStore} from '../../src/store.ts';
import {hashSuperagentToken,superagentDefaults} from '../../src/superagent/superagent-queue.ts';
import {costBudgetHold} from '../../src/contracts/temporal-evidence-signatures.ts';
import {watchObservation} from '../../src/superagent/watch-events.ts';
import {unissuedPlanningTurns} from '../../src/work/unissued-planning-turns.ts';
import {goAsk,brief,grantedRequest,assertDelivering,scenario,withWorker} from './prod-harness.mjs';

// Production scenarios, continued from prod-scenarios-5.test.mjs.

// Public #84 (2026-12-17, Windows, canary 1.4.2-canary.20261217.2): an identity scoped to its own project with owner authority for it
// needed to pause another identity. That took owner authority for all projects, which meant widening its listening scope too, and
// raised notices. To undo it, it ran `superagent permissions <self> --revoke owner --as <self>`, which removed owner authority for
// every project, its own included, and left a notice it could no longer close: only the owner could repair it.
test('prod scenario: a scoped identity pauses another identity, narrows back without losing its own project, and closes its own notices',{timeout:300_000},async t=>{
  const s=await scenario(t);
  s.store.registerProject({...s.store.project('sample'),id:'other'});
  // The owner set the identity up as in the report: listening to its project, owner authority for it.
  await s.owner(['superagent','scope',s.name,'--project','sample']);
  await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
  s.queue.installSuperagent({name:'scout',tool:'claude',credential:randomUUID(),tokenHash:hashSuperagentToken('sa_'+randomBytes(32).toString('base64url')),...superagentDefaults});
  const as=args=>s.run.async(args,s.name);
  const refused=async(args,reason)=>{const result=await as(args);assert.equal(result.status,1,args.join(' ')+'\n'+result.stdout);assert.match(result.stderr,reason);};
  const owned=()=>s.queue.superagents.get(s.name).ownerProjects??[];

  // The refusal names who may run it and the identity's own route, with no scope change.
  await refused(['superagent','pause','scout'],/Who may run crucible superagent pause --as: permission `manage`; owner authority for all projects/);
  await s.superagent(['superagent','permissions',s.name,'--grant','owner']);
  const registration=()=>s.queue.list().find(item=>item.name===s.name);
  assert.equal(registration().project,'sample','owner authority never widens the listening scope');
  await s.superagent(['superagent','pause','scout']);
  assert.equal(s.queue.superagents.paused('scout'),true);

  // The reported revoke no longer removes everything: it must name what it revokes.
  await refused(['superagent','permissions',s.name,'--revoke','owner'],/--project "\*" for all projects.*without --project a revoke would remove all of it/s);
  assert.deepEqual(owned(),['sample','*']);
  const narrowed=await s.superagent(['superagent','permissions',s.name,'--revoke','owner','--project','*']);
  assert.match(narrowed.stdout,/owner for sample/);
  assert.deepEqual(owned(),['sample']);
  assert.deepEqual(JSON.parse((await s.superagent(['superagent','list','--json'])).stdout)[0].ownerProjects,['sample']);
  // Its last owner authority goes only with --confirm.
  await refused(['superagent','permissions',s.name,'--revoke','owner','--project','sample'],/last owner authority.*--confirm lookout/s);
  assert.deepEqual(owned(),['sample']);

  // The owner's dashboard shows a notice for each change, as the dashboard's watcher observes them (dashboard.ts advanceWatch); the identity
  // closes the ones its own actions raised after narrowing back, with the owner authority it kept.
  const observe=async()=>{
    const view=await s.data.refresh();
    s.queue.observe(watchObservation({...view,banners:[...view.banners,...s.queue.chatUnreachableLines()]}));
  };
  await withWorker(s,async()=>{
    await observe();
    const notices=s.queue.superagents.selfApprovalNotices().filter(line=>/Superagent lookout used owner authority/.test(line));
    assert.ok(notices.length>=2,notices.join('\n'));
    const ids=s.queue.superagents.snapshot().events.filter(item=>item.event.kind==='banner'&&notices.includes(item.event.detail)&&item.status!=='handled').map(item=>item.event.id);
    assert.equal(ids.length,notices.length);
    for(const id of ids)await s.superagent(['notify','handled',id,'--reason','Narrowed back after pausing scout.']);
    assert.deepEqual(s.queue.superagents.selfApprovalNotices().filter(line=>/Superagent lookout/.test(line)),[]);
    await observe();
    assert.ok(!s.queue.superagents.snapshot().events.some(item=>item.event.kind==='banner'&&/Superagent lookout used owner authority/.test(item.event.detail??'')&&item.status!=='handled'));
  });
});

// #1014 (live run, 2026-12-21): a chat whose shell lacked one variable the worker was started with answered a planning question. The refusal
// left the reply stored, so the goal stayed in planning with nothing running, no Needs you, and an event nobody could claim again.
test('prod scenario: a planning answer from a shell the worker does not match changes nothing, and the same answer then works',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {request,route,current}=await grantedRequest(s),before=s.store.intake(request.id);
    // The worker runs with another default state than the CLI's shell.
    const own=process.env.CRUCIBLE_DEFAULT_STATE;
    process.env.CRUCIBLE_DEFAULT_STATE=s.state+'-other';
    let release;
    try{release=s.store.claimRunner({...s.binding,identity:'worker'});}
    finally{if(own===undefined)delete process.env.CRUCIBLE_DEFAULT_STATE;else process.env.CRUCIBLE_DEFAULT_STATE=own;}
    try{
      await assert.rejects(s.decide(route,'proceed'),/different native launch environment.*CRUCIBLE_DEFAULT_STATE/s);
      const reply=await s.run.async(['intake',s.config,s.request,request.id,'--json']);
      assert.equal(reply.status,1,reply.stdout);
      assert.match(reply.stderr,/different native launch environment/);
      assert.deepEqual(s.store.intake(request.id),before,'neither refusal stored a reply');
      const view=await s.poll();
      assert.ok(view.needsYou.some(goal=>goal.id===request.id),'the question still waits for its answer');
    }finally{release();}
    await s.superagent(['superagent','claim',route]);
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(route,'proceed');
    await assertDelivering(s,request,current);
  });
});

test('prod scenario: a reply whose planning turn never started returns to Needs you after 5 minutes and takes a new reply',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {request}=await grantedRequest(s),sweep=unissuedPlanningTurns(s.state),at=Date.now();
    // The command stopped between storing the reply and issuing its turn.
    const stored=s.store.intake(request.id);
    s.store.requestIntakeMessage(request.id,'proceed',{revision:stored.revision,backend:stored.temporalBackend});
    const running=async()=>(await s.poll()).running;
    assert.ok((await running()).some(goal=>goal.id===request.id&&goal.state==='planning'));
    assert.deepEqual(sweep(await running(),at),[]);
    assert.deepEqual(sweep(await running(),at+4*60_000),[]);
    assert.deepEqual(sweep(await running(),at+5*60_000),[request.id]);
    const held=(await s.poll()).needsYou.find(goal=>goal.id===request.id);
    assert.match(held?.question??'',/never started.*Reply again to go on, or discard/);
    assert.ok(s.planningEvent(request.id),'the owner and the superagent get an event');
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,request.id,'--json']);
    assert.equal(s.store.intake(request.id).ready,true);
  });
});

test('prod scenario: a planning turn whose command stopped while starting it is found again, or returns to Needs you when it never arrived',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const {recoverPlanningTurns}=await import('../../src/temporal/planning-recovery.ts');
  await withWorker(s,async()=>{
    const {request}=await grantedRequest(s),at=Date.now();
    const notifications={state:s.state,reported:new Map(),unacknowledged:new Map()};
    const recover=now=>recoverPlanningTurns(s.store,s.client,s.binding,new AbortController().signal,notifications,now);
    // The command recorded its start as issued and stopped before it recorded the run.
    const issue=()=>{
      const before=s.store.intake(request.id),stored=s.store.requestIntakeMessage(request.id,'proceed',{revision:before.revision,backend:before.temporalBackend});
      const id=randomUUID(),invocation={id,directory:join(s.state,'invocations',id),cwd:s.store.project('sample').repo,executable:process.execPath,args:[]};
      const fingerprint=assignmentFingerprint([invocation]);
      const turn=s.store.recordTemporalAdmission(request.id,{revision:stored.revision,...s.binding,workflowType:'intakeTurnWorkflow',fingerprint});
      assert.ok(s.store.claimTemporalStart(request.id,turn.workflowId));
      return {invocation,fingerprint,workflowId:turn.workflowId};
    };
    // Temporal never received this one.
    issue();
    await recover(at);
    await recover(at+4*60_000);
    assert.equal(s.store.intake(request.id).pending,true);
    await recover(at+5*60_000);
    const held=(await s.poll()).needsYou.find(goal=>goal.id===request.id);
    assert.match(held?.question??'',/never started.*Reply again to go on, or discard/);
    // Temporal received this one, and its reply is read like any other.
    const {invocation,fingerprint,workflowId}=issue();
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.client.start('intakeTurnWorkflow',{workflowId,taskQueue:s.binding.taskQueue,args:[invocation],memo:{assignmentFingerprint:fingerprint}});
    await s.waitFor('the planning reply',async()=>{await recover(at);return s.store.intake(request.id).ready;});
  });
});

/** No command waits for a planning turn that a budget holds, so the worker saves its result once it ran (watchPlanningTurns). */
async function savedByWorker(s,id){
  const {recoverPlanningTurns}=await import('../../src/temporal/planning-recovery.ts');
  await recoverPlanningTurns(s.store,s.client,s.binding,new AbortController().signal);
  return !s.store.intake(id).pending;
}

/** A budget of the scenario's project (`goal` or `projectDay`), and 12 tokens that a goal has spent. */
function budgeted(s,scopeName){
  const configured=JSON.parse(readFileSync(s.config,'utf8'));
  return {
    limit:tokens=>writeFileSync(s.config,JSON.stringify({...configured,costBudgets:{[scopeName]:{tokens}}})),
    /** The worker's own budget check at the start of a turn (activities.mjs executeInvocation): undefined when the turn may run. */
    admission(invocation){
      const store=new FactoryStore(join(s.state,'factory.sqlite'),{readOnly:true});
      try{
        const decision=invocationCost(store,Context.current().info.workflowExecution,invocation,'claude');
        return decision.admitted?undefined:{state:'unavailable',directory:invocation.directory,failure:decision.reason,failureCode:costBudgetHold};
      }finally{store.close();}
    },
    spent(goal){
      const ledger=new CostLedger(costLedgerFile(s.state)),policy={goal:{tokens:10}},id=randomUUID();
      const scope={state:normalizedCostState(s.state),project:'sample',repository:canonicalPath(dirname(s.config)),goal,role:'developer'};
      try{ledger.admit(id,scope,'claude',policy);ledger.observe(id,[{input:8,output:4,cached:0,cacheCreation:0}],policy);}finally{ledger.close();}
    },
  };
}

// #1015 (live run, 2026-12-21): a goal passed its token limit between the Developer and the Verifier. The Verifier's start was refused and the
// goal waited as "Verifier reviewing" with no Verifier running, nothing under Needs you and no event for the superagent.
// All three ways to Re-check it work (portal fault 418): the event's answer, the command that names the event, and the plain command.
for(const [stage,way] of [['planning','answer'],['planning','command'],['delivery','command with the event']])test(`prod scenario: a ${stage} turn over the cost budget waits under Needs you until the raised budget is re-checked (${way})`,{timeout:300_000},async t=>{
  const s=await scenario(t);
  const {limit,admission,spent}=budgeted(s,'goal');
  await withWorker(s,async()=>{
    const {request,route,current}=await grantedRequest(s),settled={message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true};
    limit(10);
    spent(request.id);
    if(stage==='planning')s.replies.push(admission,settled);
    else{s.replies.push(settled);s.deliver.push(admission,admission);}
    // The command that answers waits for the planning turn, but not for a budget that holds it (#1121).
    const answered=s.decide(route,'proceed');
    if(stage==='delivery')await answered;
    const held=await s.waitFor('the budget wait under Needs you',async()=>
      (await s.poll()).needsYou.find(goal=>goal.id===current().id&&goal.needs.some(need=>need.kind==='cost-budget')));
    assert.equal(held.step,'Cost budget reached');
    const need=held.needs.find(item=>item.kind==='cost-budget');
    assert.match(need.summary,/This goal's budget reached its limit\. Now: .* tokens used of /);
    assert.equal(need.suggestions[0].action,'recheck');
    assert.deepEqual(held.needs.filter(item=>item.attention).map(item=>item.kind),['cost-budget']);
    const event=s.planningEvent(held.id);
    assert.ok(event,'the superagent gets an event for the wait');
    const told=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
    assert.match(told.goal.reason,/reached its limit/);
    // The chat's command carries its identity and a reason: without them a connected chat is refused.
    assert.ok(told.commands.some(line=>line.startsWith(`crucible recheck --intake ${held.id} --reason "`)&&line.includes(` --as "${s.name}"`)),told.commands.join('\n'));
    const owner=JSON.parse((await s.owner(['superagent','brief',event,'--json'])).stdout);
    assert.ok(owner.commands.some(line=>line.startsWith('crucible recheck --intake '+held.id)),owner.commands.join('\n'));

    limit(100);
    assert.deepEqual(told.ways.map(way=>way.answer),['recheck']);
    const why='The owner raised the limit to 100 tokens.';
    if(way!=='command')await s.superagent(['superagent','claim',event]);
    await s.superagent(way==='answer'?['superagent','answer',event,s.wayFile('recheck',why)]
      :['recheck','--intake',held.id,...way==='command'?[]:['--event',event],'--reason',why]);
    await answered;
    if(stage==='planning')await s.waitFor('the plan to be saved',()=>savedByWorker(s,held.id));
    const clear=await s.waitFor('the wait to clear',async()=>{
      const view=await s.poll();
      return [...view.running,...view.needsYou].some(goal=>goal.id===current().id&&!goal.needs?.some(item=>item.kind==='cost-budget'))&&view;
    });
    assert.ok(!clear.needsYou.some(goal=>goal.needs?.some(item=>item.kind==='cost-budget')));
    assert.ok(!s.queue.superagents.snapshot().events.some(item=>item.event.id===event&&item.status!=='handled'),'the event closes with the wait');
    if(stage==='delivery'){
      await s.waitFor('the Developer to start again',()=>s.roles.length>1);
      // A Re-check of work that goes on succeeds and says so; one for an unknown goal still fails (portal fault 417).
      const again=JSON.parse((await s.superagent(['recheck','--intake',held.id,'--reason','Go on with both.'])).stdout);
      assert.deepEqual([again.status,again.message],['running','It goes on already, so there is nothing to re-check.']);
      await s.owner(['recheck','--intake',held.id]);
      assert.equal((await s.run.async(['recheck','--intake',randomUUID()])).status,1);
    }
    assert.ok(!s.queue.superagents.snapshot().events.some(item=>item.event.goal===held.id&&/waiting for your attention/.test(item.event.reason)));
  });
});

// #1121 (live run, 2026-12-23): `crucible intake` waited for minutes without a word while the daily budget was used up, and the turn that ran
// after the owner had raised the limit still told them to raise it.
test('prod scenario: a request over the daily budget is saved, its command says why nothing happens and ends, and it is planned after the re-check',{timeout:180_000},async t=>{
  const s=await scenario(t),{limit,admission,spent}=budgeted(s,'projectDay');
  await withWorker(s,async()=>{
    limit(10);
    spent('an earlier goal');
    s.replies.push(admission,{message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    const held=JSON.parse((await s.owner(['intake',s.config,s.request,'--json'])).stdout),[{id}]=s.store.intakes();
    assert.deepEqual([held.id,held.pending,held.need.kind],[id,true,'cost-budget']);
    assert.match(held.need.reason,/^Project sample daily budget reached its limit\. 12 tokens recorded, 0 tokens left/);
    assert.match(held.next,new RegExp(`^crucible recheck --intake ${id} `));
    // Sending the same request once more says it in words.
    const text=(await s.owner(['intake',s.config,s.request,id])).stdout;
    assert.match(text,/^Planning has not started\. Project sample daily budget reached its limit/);
    assert.ok(text.includes(`The request is saved as ${id}. Raise the limit (crucible setup budget --day 5100000 --project "sample" `),text);
    assert.ok(text.includes(`), then let it go on with: crucible recheck --intake ${id}`),text);

    limit(100);
    await s.owner(['recheck','--intake',id]);
    await s.waitFor('the plan without any command waiting for it',async()=>await savedByWorker(s,id)&&s.goalOf(await s.poll(),id)?.question===goAsk||undefined);
    assert.match(s.prompts.at(-1),/This project may spend 10 tokens per UTC day; 12 tokens used today\. These amounts are from when the request came in\..*do not report it as used up/);
  });
});
