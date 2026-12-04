import '../require-harness.ts';
import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';
import {test} from 'node:test';
import {defaultPayloadConverter as codec} from '@temporalio/common';
import proto from '@temporalio/proto';

// Supply the same async scope primitive the Worker injects into its isolate.
globalThis.AsyncLocalStorage??=AsyncLocalStorage;
const {Activator}=await import('@temporalio/workflow/lib/internals');
const {setActivator}=await import('@temporalio/workflow/lib/global-attributes');
const sdk=await import('@temporalio/workflow/lib/worker-interface');
const {goalWorkflow}=await import('../../src/temporal/goal-workflow.ts');

const encode=value=>codec.toPayload(value),decode=payload=>codec.fromPayload(payload);
const completed=value=>({completed:{result:encode(value)}});
const manifest={path:'fixture',sha256:'fixture'};
const plan=(...keys)=>keys.map(key=>({key,effect:'change',dependencies:[]}));
const outcomeId=key=>'fixture-goal/outcome/'+key;
const outcome=key=>({state:'completed',exitCode:0,directory:key,
  verification:{pass:true,candidate:key,base:'base',directory:key},
  delivery:{status:'delivered',commit:key,base:'base',policyHash:'policy'}});
const resolveActivity=(seq,value)=>({resolveActivity:{seq,result:completed(value)}});
const failActivity=(seq,message)=>({resolveActivity:{seq,result:{failed:{failure:{
  message,applicationFailureInfo:{nonRetryable:true},
}}}}});
const signal=(signalName,value)=>({signalWorkflow:{signalName,input:[encode(value)]}});
const started=(seq,runId)=>({resolveChildWorkflowExecutionStart:{seq,succeeded:{runId}}});
const finished=(seq,value)=>({resolveChildWorkflowExecution:{seq,result:completed(value)}});
const initialize=(...args)=>({initializeWorkflow:{arguments:args.map(encode)}});

async function execution(t){
  const runId='first',workflow=goalWorkflow;
  const info={workflowType:workflow.name,workflowId:'fixture-goal',runId,firstExecutionRunId:'first',
    namespace:'default',taskQueue:'fixture',unsafe:{}};
  const activator=new Activator({info,randomnessSeed:[1],now:0,showStackTraceSources:false,
    registeredActivityNames:new Set(),getTimeOfDay:()=>0});
  activator.workflow=workflow;
  t.after(()=>{setActivator(activator);sdk.dispose();});
  let timestamp=1,historyBound=1;
  const activate=async(jobs,options={})=>{
    setActivator(activator);
    const activation=proto.coresdk.workflow_activation.WorkflowActivation.fromObject({
      runId,timestamp:{seconds:timestamp++},jobs,...options,
    });
    const queryOnly=jobs.every(job=>job.queryWorkflow);
    activator.checkConditions=!queryOnly;
    if(!queryOnly){
      activator.now=Number(activation.timestamp.seconds)*1000;
      activator.mutateWorkflowInfo(previous=>({...previous,historyLength:options.historyLength??historyBound,
        unsafe:{isReplaying:options.isReplaying??false}}));
    }
    const init=activation.jobs.find(job=>job.initializeWorkflow)?.initializeWorkflow;
    if(init)sdk.initialize(init);
    for(const job of activation.jobs.filter(job=>job.notifyHasPatch))activator.notifyHasPatch(job.notifyHasPatch);
    activation.jobs=activation.jobs.filter(job=>!job.notifyHasPatch);
    sdk.activate(activation);
    await new Promise(setImmediate);
    while(sdk.tryUnblockConditions())await new Promise(setImmediate);
    const commands=sdk.concludeActivation().successful.commands;
    // Charge a workflow task and the input/output events conservatively. Queries have no history cost.
    if(!queryOnly)historyBound+=3+3*(jobs.length+commands.length);
    return commands;
  };
  return {activate,historyBound:()=>historyBound,query:async queryType=>{
    const commands=await activate([{queryWorkflow:{queryId:queryType,queryType}}]);
    return decode(commands.find(command=>command.respondToQuery).respondToQuery.succeeded.response);
  }};
}

const scheduled=(commands,name)=>commands.find(command=>command.scheduleActivity?.activityType===name)?.scheduleActivity;
async function begin(workflow,keys,concurrency=3){
  const planRead=scheduled(await workflow.activate([initialize(manifest)]),'readGoalPlan');
  const concurrencyRead=scheduled(await workflow.activate([resolveActivity(planRead.seq,
    typeof keys[0]==='string'?plan(...keys):keys)]),'readGoalConcurrency');
  return workflow.activate([resolveActivity(concurrencyRead.seq,concurrency)]);
}

test('six simulated hours of machine pressure retain one admission activity and no workflow timer',async t=>{
  const workflow=await execution(t);
  const commands=await begin(workflow,['queued']);
  const admission=scheduled(commands,'acquireGoalSlot');
  assert.equal(admission.taskQueue,'fixture-waiting');
  assert.equal(decode(admission.arguments[2]),true);
  assert.ok(admission.heartbeatTimeout);
  assert.deepEqual((await workflow.query('controlState')).queued,['queued']);
  const wake=await workflow.activate([resolveActivity(admission.seq,true)],{timestamp:{seconds:6*60*60}});
  assert.ok(scheduled(wake,'prepareGoalOutcome'));
  assert.equal([...commands,...wake].filter(command=>command.startTimer).length,0);
  assert.equal([...commands,...wake].filter(command=>command.scheduleActivity?.activityType==='acquireGoalSlot').length,1);
  assert.ok(workflow.historyBound()<200);
});

test('a finished outcome frees a single slot for the next outcome even under history pressure',async t=>{
  const workflow=await execution(t);
  let commands=await begin(workflow,['first','second'],1);
  const acquire=scheduled(commands,'acquireGoalSlot');
  assert.equal(decode(acquire.arguments[1]),'fixture-goal/first/first');
  assert.equal(commands.filter(command=>command.scheduleActivity?.activityType==='acquireGoalSlot').length,1);
  const prepare=scheduled(await workflow.activate([resolveActivity(acquire.seq,true)]),'prepareGoalOutcome');
  const child=(await workflow.activate([resolveActivity(prepare.seq,[{id:'first'},[]])]))
    .find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
  await workflow.activate([started(child.seq,'first-child')]);
  const release=scheduled(await workflow.activate([finished(child.seq,outcome('first'))],{historyLength:20_010}),'releaseGoalSlot');
  assert.ok(release);
  commands=await workflow.activate([resolveActivity(release.seq,undefined)],{historyLength:20_020});
  const next=scheduled(commands,'acquireGoalSlot');
  assert.ok(next,'A completed outcome must free capacity for the next admission');
  assert.equal(decode(next.arguments[1]),'fixture-goal/first/second');
  assert.deepEqual((await workflow.query('outcomeReceipts')).map(receipt=>receipt.key),['first']);
});

test('an owner hold wakes the pending admission when it frees capacity',async t=>{
  const workflow=await execution(t);
  const first=scheduled(await begin(workflow,['first','second'],2),'acquireGoalSlot');
  const commands=await workflow.activate([resolveActivity(first.seq,true)]);
  const prepare=scheduled(commands,'prepareGoalOutcome');
  assert.equal(decode(scheduled(commands,'acquireGoalSlot').arguments[1]),'fixture-goal/first/second');
  const child=(await workflow.activate([resolveActivity(prepare.seq,[{id:'first'},[]])]))
    .find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
  await workflow.activate([started(child.seq,'first-child')]);
  const held=signal('outcomeHold',{workflowId:outcomeId('first'),held:true});
  const wake=scheduled(await workflow.activate([held]),'goalSlotYielded');
  assert.ok(wake);
  await workflow.activate([resolveActivity(wake.seq,undefined)]);
  assert.deepEqual(await workflow.activate([held]),[]);
});

test('replays the release goal admission commands and switches at the live frontier',async t=>{
  const workflow=await execution(t),replay={isReplaying:true};
  const planRead=scheduled(await workflow.activate([initialize(manifest)],replay),'readGoalPlan');
  const concurrencyRead=scheduled(await workflow.activate([resolveActivity(planRead.seq,plan('queued'))],replay),'readGoalConcurrency');
  let commands=await workflow.activate([{notifyHasPatch:{patchId:'fifo-goal-slot-admission'}},resolveActivity(concurrencyRead.seq,1)],replay);
  const first=scheduled(commands,'acquireGoalSlot');
  assert.equal(first.arguments.length,2);
  commands=await workflow.activate([resolveActivity(first.seq,false)],replay);
  const timer=commands.find(command=>command.startTimer).startTimer;
  assert.equal(Number(timer.startToFireTimeout.seconds),1);
  commands=await workflow.activate([{fireTimer:{seq:timer.seq}}],replay);
  const second=scheduled(commands,'acquireGoalSlot');
  assert.equal(second.arguments.length,2);
  commands=await workflow.activate([resolveActivity(second.seq,false)],replay);
  const existingTimer=commands.find(command=>command.startTimer).startTimer;
  commands=await workflow.activate([{fireTimer:{seq:existingTimer.seq}}]);
  assert.equal(decode(scheduled(commands,'acquireGoalSlot').arguments[2]),true);
});

const externalEvidence={kind:'external',reason:'The staging service is down.',resumeCondition:'Staging responds again.',evidence:['Connection refused']};

async function settleDeliveredGoal(workflow,items=plan('first','second')){
  let commands=await begin(workflow,items,1);
  for(const {key} of items){
    const admission=scheduled(commands,'acquireGoalSlot');
    const prepare=scheduled(await workflow.activate([resolveActivity(admission.seq,true)]),'prepareGoalOutcome');
    const child=(await workflow.activate([resolveActivity(prepare.seq,[{id:key},[]])]))
      .find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
    const startedCommands=await workflow.activate([started(child.seq,`${key}-child`)]);
    const prerequisites=startedCommands.find(command=>command.signalExternalWorkflowExecution)?.signalExternalWorkflowExecution;
    if(prerequisites)await workflow.activate([{resolveSignalExternalWorkflow:{seq:prerequisites.seq}}]);
    const unchanged=outcome(key);
    unchanged.delivery.unchanged=true;
    const release=scheduled(await workflow.activate([finished(child.seq,unchanged)]),'releaseGoalSlot');
    commands=await workflow.activate([resolveActivity(release.seq,undefined)]);
  }
  assert.deepEqual((await workflow.query('outcomeReceipts')).map(receipt=>receipt.status),['Delivered','Delivered']);
  return commands;
}
const deliveredGoal=async workflow=>scheduled(await settleDeliveredGoal(workflow),'prepareAggregateGoalReview');

test('a dependent last outcome delivered at its unchanged base still launches the goal review',async t=>{
  const workflow=await execution(t),items=plan('first','second');
  items[1].dependencies=['first'];
  const prepare=scheduled(await settleDeliveredGoal(workflow,items),'prepareAggregateGoalReview');
  assert.ok(prepare,'Every ticket is delivered, so the final review must run');
  assert.deepEqual(decode(prepare.arguments[1]).map(item=>item.status),['Delivered','Delivered']);
});

async function startReview(workflow,prepare,id){
  const directory=id,invocation={id,directory,cwd:'repo',executable:'node',args:[]};
  const child=(await workflow.activate([resolveActivity(prepare.seq,{invocation,candidate:'merged',target:'merged',fingerprint:id,ownerResponseTimeoutMs:30_000})]))
    .find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
  assert.equal(child.workflowId,`fixture-goal/aggregate-verifier/${id}`);
  await workflow.activate([started(child.seq,`${id}-run`)]);
  return child;
}

async function reviewedGoal(workflow,prepare,id){
  const child=await startReview(workflow,prepare,id);
  const read=scheduled(await workflow.activate([finished(child.seq,{state:'completed',exitCode:0,directory:id})]),'readAggregateGoalReview');
  assert.equal(decode(read.arguments[3]),'bounded');
  return read;
}

const recheck=(id,hold)=>({doUpdate:{id,protocolInstanceId:id,name:'recheck',input:[encode({hold})],runValidator:true}});
const completedGoal=commands=>decode(commands.find(command=>command.completeWorkflowExecution).completeWorkflowExecution.result);
const updateResult=commands=>decode(commands.find(command=>command.updateResponse?.completed).updateResponse.completed);

test('a final review refreshes evidence at the pinned target and refuses a delayed Re-check for the last hold',async t=>{
  const workflow=await execution(t),prepare=await deliveredGoal(workflow);
  assert.deepEqual(decode(prepare.arguments[6]),{delivered:true});
  const read=await reviewedGoal(workflow,prepare,'verifier-1');
  const commands=await workflow.activate([resolveActivity(read.seq,{waiting:externalEvidence})]);
  assert.ok(commands.some(command=>command.startTimer));
  assert.ok(!commands.some(command=>command.completeWorkflowExecution));
  assert.deepEqual((await workflow.query('controlState')).aggregateHold,{id:'H1',kind:'recheck',
    reason:'Final review could not run: '+externalEvidence.reason,resumeCondition:externalEvidence.resumeCondition});

  const retry=scheduled(await workflow.activate([recheck('retry','H1')]),'prepareAggregateGoalReview');
  assert.deepEqual(decode(retry.arguments[6]),{expectedTarget:'merged',delivered:true});
  assert.notEqual(decode(retry.arguments[2]),decode(prepare.arguments[2]));
  const again=await reviewedGoal(workflow,retry,'verifier-2');
  await workflow.activate([resolveActivity(again.seq,{waiting:externalEvidence})]);
  assert.equal((await workflow.query('controlState')).aggregateHold.id,'H2');
  const delayed=await workflow.activate([recheck('delayed','H1')]);
  assert.equal(scheduled(delayed,'prepareAggregateGoalReview'),undefined);
  assert.deepEqual(updateResult(delayed),{status:'not-applicable',reason:'That final review hold is no longer open.'});
  const current=scheduled(await workflow.activate([recheck('current','H2')]),'prepareAggregateGoalReview');
  assert.deepEqual(decode(current.arguments[6]),{expectedTarget:'merged',delivered:true});
  const last=await reviewedGoal(workflow,current,'verifier-3');
  const verdict={status:'passed',pass:true,findings:[],evidence:['Both outcomes present']};
  const done=await workflow.activate([resolveActivity(last.seq,verdict)]);
  assert.deepEqual(completedGoal(done).aggregate,verdict);
});

test('expiration blocks a goal whose reviewer ran and waited for evidence',async t=>{
  const workflow=await execution(t),prepare=await deliveredGoal(workflow);
  const read=await reviewedGoal(workflow,prepare,'verifier-1');
  const held=await workflow.activate([resolveActivity(read.seq,{waiting:externalEvidence})]);
  const timer=held.find(command=>command.startTimer).startTimer;
  assert.ok(Number(timer.startToFireTimeout.seconds)>=29&&Number(timer.startToFireTimeout.seconds)<=30);
  const commands=await workflow.activate([{fireTimer:{seq:timer.seq}}]);
  const result=completedGoal(commands);
  assert.deepEqual(result.outcomes.map(receipt=>receipt.status),['Delivered','Delivered']);
  assert.equal(result.aggregate.status,'blocked');
  assert.match(result.aggregate.reason,/owner response window expired.*staging service is down/i);
  assert.equal('pass' in result.aggregate,false);
});

test('two failed preparations hold a delivered split goal until the owner response window expires',async t=>{
  const workflow=await execution(t),prepare=await deliveredGoal(workflow);
  const failure='No space left for the final review worktree.';
  const first=await workflow.activate([failActivity(prepare.seq,failure)]);
  assert.ok(!first.some(command=>command.startChildWorkflowExecution));
  const retry=scheduled(first,'prepareAggregateGoalReview');
  assert.ok(retry);
  const held=await workflow.activate([failActivity(retry.seq,failure)]);
  assert.ok(!held.some(command=>command.startChildWorkflowExecution||command.completeWorkflowExecution));
  const reason='Final review could not run: '+failure;
  assert.equal((await workflow.query('controlState')).aggregateHold.reason,reason);
  const timer=held.find(command=>command.startTimer).startTimer;
  const result=completedGoal(await workflow.activate([{fireTimer:{seq:timer.seq}}]));
  assert.deepEqual(result.outcomes.map(receipt=>receipt.status),['Delivered','Delivered']);
  assert.equal(result.aggregate.status,'blocked');
  assert.ok(result.aggregate.reason.includes(reason));
});

test('a non-zero reviewer exit automatically retries and can still pass the final review',async t=>{
  const workflow=await execution(t),prepare=await deliveredGoal(workflow);
  const first=await startReview(workflow,prepare,'verifier-1');
  const commands=await workflow.activate([finished(first.seq,{state:'completed',exitCode:1,directory:'verifier-1'})]);
  assert.equal((await workflow.query('controlState')).aggregateHold,undefined);
  const retry=scheduled(commands,'prepareAggregateGoalReview');
  assert.ok(retry);
  assert.deepEqual(decode(retry.arguments[6]),{expectedTarget:'merged',delivered:true});
  const read=await reviewedGoal(workflow,retry,'verifier-2');
  const verdict={status:'passed',pass:true,findings:[],evidence:['Both outcomes present']};
  assert.deepEqual(completedGoal(await workflow.activate([resolveActivity(read.seq,verdict)])).aggregate,verdict);
});

test('an unusable verdict is retried once and then waits for the owner',async t=>{
  const workflow=await execution(t),prepare=await deliveredGoal(workflow);
  const first=await reviewedGoal(workflow,prepare,'verifier-1');
  const commands=await workflow.activate([resolveActivity(first.seq,{status:'invalid'})]);
  const retry=scheduled(commands,'prepareAggregateGoalReview');
  assert.ok(retry);
  assert.deepEqual(decode(retry.arguments[6]),{expectedTarget:'merged',delivered:true});
  const second=await reviewedGoal(workflow,retry,'verifier-2');
  const held=await workflow.activate([resolveActivity(second.seq,{status:'invalid'})]);
  assert.equal(scheduled(held,'prepareAggregateGoalReview'),undefined);
  assert.match((await workflow.query('controlState')).aggregateHold.reason,/^Final review could not run: .*no usable verdict/i);
  const timer=held.find(command=>command.startTimer).startTimer;
  assert.equal(completedGoal(await workflow.activate([{fireTimer:{seq:timer.seq}}])).aggregate.status,'blocked');
});

test('a review child has an overall deadline independent of activity retries',async t=>{
  const workflow=await execution(t);
  const commands=await settleDeliveredGoal(workflow);
  const timer=commands.find(command=>command.startTimer)?.startTimer;
  assert.ok(timer,'The final review must have a durable deadline');
  assert.ok(Number(timer.startToFireTimeout.seconds)<=30*60);
  const prepare=scheduled(commands,'prepareAggregateGoalReview'),invocation={id:'review',directory:'review',cwd:'repo',executable:'node',args:[]};
  const child=(await workflow.activate([resolveActivity(prepare.seq,{invocation,candidate:'merged',target:'merged',fingerprint:'review'})]))
    .find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
  await workflow.activate([started(child.seq,'review-run')]);
  const timedOut=await workflow.activate([{fireTimer:{seq:timer.seq}}]);
  assert.equal(timedOut.find(command=>command.cancelChildWorkflowExecution)?.cancelChildWorkflowExecution.childWorkflowSeq,child.seq);
  const cancelled={resolveChildWorkflowExecution:{seq:child.seq,result:{cancelled:{failure:{
    message:'Cancelled',canceledFailureInfo:{},
  }}}}};
  const stop=scheduled(await workflow.activate([cancelled]),'stopInvocation');
  assert.equal(decode(stop.arguments[0]).id,invocation.id);
  await workflow.activate([resolveActivity(stop.seq,'stopped')]);
  assert.match((await workflow.query('controlState')).aggregateHold.reason,/^Final review could not run: .*20.minute/i);
});
