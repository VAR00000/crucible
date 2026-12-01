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
const {goalWorkflow}=await import('../goal-workflow.ts');

const encode=value=>codec.toPayload(value),decode=payload=>codec.fromPayload(payload);
const completed=value=>({completed:{result:encode(value)}});
const manifest={path:'fixture',sha256:'fixture'};
const plan=(...keys)=>keys.map(key=>({key,effect:'change',dependencies:[]}));
const outcomeId=key=>'fixture-goal/outcome/'+key;
const outcome=key=>({state:'completed',exitCode:0,directory:key,
  verification:{pass:true,candidate:key,base:'base',directory:key},
  delivery:{status:'delivered',commit:key,base:'base',policyHash:'policy'}});
const resolveActivity=(seq,value)=>({resolveActivity:{seq,result:completed(value)}});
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
  const concurrencyRead=scheduled(await workflow.activate([resolveActivity(planRead.seq,plan(...keys))]),'readGoalConcurrency');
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
