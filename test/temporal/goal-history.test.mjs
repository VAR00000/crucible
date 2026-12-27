import '../require-harness.ts';
import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';
import {test} from 'node:test';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import {defaultPayloadConverter as codec} from '@temporalio/common';
import proto from '@temporalio/proto';

// Supply the same async scope primitive the Worker injects into its isolate.
globalThis.AsyncLocalStorage??=AsyncLocalStorage;
const {Activator}=await import('@temporalio/workflow/lib/internals');
const {setActivator}=await import('@temporalio/workflow/lib/global-attributes');
const sdk=await import('@temporalio/workflow/lib/worker-interface');
const {goalWorkflow}=await import('../../src/temporal/goal-workflow.ts');
const {invocationProof}=await import('../../src/temporal/invocation-workflow.ts');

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

async function execution(t,workflow=goalWorkflow,identity={}){
  const runId='first';
  const info={workflowType:workflow.name,workflowId:'fixture-goal',runId,firstExecutionRunId:'first',
    namespace:'default',taskQueue:'fixture',unsafe:{},...identity};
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
  return {activate,historyBound:()=>historyBound,query:async (queryType,...args)=>{
    const commands=await activate([{queryWorkflow:{queryId:queryType,queryType,arguments:args.map(encode)}}]);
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

const activitiesNamed=(commands,name)=>commands.flatMap(({scheduleActivity:activity})=>activity?.activityType===name?[activity]:[]);
const integrationOffer=(key,offerId=key)=>({key,offerId,workflowId:outcomeId(key),base:'base',candidate:key,
  files:['shared.txt'],policyHash:'policy',outcome:key,acceptance:[key],authorDirectory:key,evidenceDirectory:key});

async function admitIntegrationOutcomes(workflow,commands){
  const children=[];
  for(;;){
    const starts=commands.flatMap(({startChildWorkflowExecution:child})=>child?[child]:[]);
    children.push(...starts);
    const jobs=[...activitiesNamed(commands,'acquireGoalSlot').map(({seq})=>resolveActivity(seq,true)),
      ...activitiesNamed(commands,'prepareGoalOutcome').map(({seq,arguments:[,payload]})=>{
        const {key}=decode(payload);
        return resolveActivity(seq,[{id:key,directory:key},[],{ticket:{intake:'fixture',key},team:{},deliver:true,project:{repo:'fixture'}}]);
      }),...starts.map(child=>started(child.seq,child.workflowId+'-run'))];
    if(!jobs.length)break;
    commands=await workflow.activate(jobs);
  }
  return children;
}

test('a resumed offer is admitted again after its earlier withdrawal',async t=>{
  const workflow=await execution(t);
  const commands=await begin(workflow,['alpha','beta']);
  await admitIntegrationOutcomes(workflow,commands);
  await workflow.activate([signal('offerTicketIntegration',integrationOffer('alpha','original'))]);
  await workflow.activate([signal('withdrawTicketIntegration',{key:'alpha',workflowId:outcomeId('alpha'),offerId:'original',reason:'Ticket paused.'})]);
  const response=await workflow.activate([signal('offerTicketIntegration',integrationOffer('alpha','resumed')),
    signal('offerTicketIntegration',integrationOffer('beta'))]);
  const preparation=scheduled(response,'prepareGoalIntegration');
  assert.ok(preparation,'the resumed offer participates in the next group');
  assert.deepEqual(decode(preparation.arguments[1]).map(member=>member.offerId),['resumed','beta']);
});

async function offerVerifiedTicket(t,offerIntegration=true){
  const workflow=await execution(t,invocationProof,{workflowId:outcomeId('alpha'),parent:{workflowId:'fixture-goal',runId:'parent'}});
  const invocation={id:'author',directory:'author',cwd:'fixture',executable:'node',args:[]};
  const verifier={...invocation,id:'verifier',directory:'verifier'};
  const review={invocation:verifier,base:'base',...(offerIntegration?{integrationTicket:'alpha'}:{}),deliver:true,
    team:{outcome:'Alpha',acceptance:['alpha']},project:{repo:'fixture',checks:[]}};
  const responses={readAssignments:{},reviewCandidate:{candidate:'alpha'},
    preparePolicy:{checks:[],policyHash:'policy',impact:{files:[{path:'shared.txt'}]}},
    readVerification:outcome('alpha').verification};
  let commands=await workflow.activate([initialize(invocation,[],review,{state:'completed',directory:'author',exitCode:0},false,undefined,false,true)]);
  let offer;
  for(let step=0;step<12&&!offer;step++){
    const delivery=scheduled(commands,'deliverCandidate');
    if(!offerIntegration&&delivery)return {workflow,delivery};
    const activity=commands.find(command=>command.scheduleActivity)?.scheduleActivity;
    const child=commands.find(command=>command.startChildWorkflowExecution)?.startChildWorkflowExecution;
    if(activity){
      assert.ok(activity.activityType in responses,activity.activityType);
      commands=await workflow.activate([resolveActivity(activity.seq,responses[activity.activityType])]);
    }else if(child){
      await workflow.activate([started(child.seq,'verifier-run')]);
      commands=await workflow.activate([finished(child.seq,{state:'completed',directory:'verifier',exitCode:0})]);
    }
    offer=commands.find(command=>command.signalExternalWorkflowExecution?.signalName==='offerTicketIntegration')?.signalExternalWorkflowExecution;
  }
  assert.ok(offer,'the verified ticket offered its candidate');
  return {workflow,waiting:await workflow.activate([{resolveSignalExternalWorkflow:{seq:offer.seq}}])};
}

test('a dirty target opens a publication hold and Re-check retries the same reviewed candidate',async t=>{
  const {workflow,delivery}=await offerVerifiedTicket(t,false);
  const finding='Commit or stash "crucible.json".';
  const dirty={status:'dirty-target',finding};
  const held=await workflow.activate([resolveActivity(delivery.seq,dirty)]);
  assert.ok(!held.some(command=>command.completeWorkflowExecution));
  const {needs}=await workflow.query('workflowReports');
  assert.equal(needs?.reason,finding);
  assert.equal(needs.publication,true);
  const release=held.find(command=>command.signalExternalWorkflowExecution?.signalName==='outcomeHold').signalExternalWorkflowExecution;
  assert.equal(decode(release.args[0]).held,true);
  await workflow.activate([{resolveSignalExternalWorkflow:{seq:release.seq}}]);
  const resumed=await workflow.activate([recheck('clean-target','H1')]);
  const reclaim=resumed.find(command=>command.signalExternalWorkflowExecution?.signalName==='outcomeHold').signalExternalWorkflowExecution;
  assert.equal(decode(reclaim.args[0]).held,false);
  const retry=scheduled(await workflow.activate([{resolveSignalExternalWorkflow:{seq:reclaim.seq}},
    signal('holdResumeGranted')]),'deliverCandidate');
  assert.ok(retry);
  assert.deepEqual(retry.arguments,delivery.arguments);
  const done=await workflow.activate([resolveActivity(retry.seq,outcome('alpha').delivery)]);
  assert.equal(completedGoal(done).delivery.status,'delivered');
});

test('a dashboard pause withdraws an offered candidate before the integration worker starts',async t=>{
  const {workflow}=await offerVerifiedTicket(t);
  const commands=await workflow.activate([{doUpdate:{id:'pause',protocolInstanceId:'pause',name:'setAssignmentPaused',
    input:[encode({paused:true,expectedRevision:0})],runValidator:true}}]);
  const withdrawal=commands.find(command=>command.signalExternalWorkflowExecution?.signalName==='withdrawTicketIntegration');
  assert.ok(withdrawal,'the offered candidate is withdrawn by the dashboard pause');
});

test('a joint reply timeout waits for withdrawal settlement before individual delivery',async t=>{
  const {workflow,waiting}=await offerVerifiedTicket(t);
  const timer=waiting.find(command=>command.startTimer)?.startTimer;
  assert.ok(timer,'the offer has a reply deadline');
  assert.equal((await workflow.query('workflowReports')).ticketIntegration.state,'collecting');
  const timedOut=await workflow.activate([{fireTimer:{seq:timer.seq}}]);
  const withdrawal=timedOut.find(command=>command.signalExternalWorkflowExecution?.signalName==='withdrawTicketIntegration')?.signalExternalWorkflowExecution;
  assert.ok(withdrawal);
  const settling=await workflow.activate([{resolveSignalExternalWorkflow:{seq:withdrawal.seq}}]);
  const settleTimer=settling.find(command=>command.startTimer)?.startTimer;
  assert.ok(settleTimer,'withdrawal has a settlement deadline');
  assert.equal((await workflow.query('workflowReports')).ticketIntegration.state,'withdrawing');
  const retry=await workflow.activate([{fireTimer:{seq:settleTimer.seq}}]);
  assert.equal(scheduled(retry,'deliverCandidate'),undefined);
  const resend=retry.find(command=>command.signalExternalWorkflowExecution?.signalName==='withdrawTicketIntegration')?.signalExternalWorkflowExecution;
  assert.ok(resend,'the ticket retries an unconfirmed withdrawal');
  const {offerId,candidate}=decode(resend.args[0]);
  assert.equal(candidate,'alpha');
  const fallback=await workflow.activate([{resolveSignalExternalWorkflow:{seq:resend.seq}},
    signal('ticketIntegrationUpdate',{offerId,finished:true,step:{keys:['alpha'],state:'fallback',reason:'The joint integration reply timed out.'}})]);
  assert.ok(scheduled(fallback,'deliverCandidate'));
  assert.match((await workflow.query('workflowReports')).ticketIntegration.reason,/reply timed out/);
});

test('a later wave is eligible for joint integration after an earlier group settles',async t=>{
  const workflow=await execution(t);
  const planWithWaves=[...plan('alpha','beta'),...plan('delta','epsilon').map(item=>({...item,dependencies:['alpha','beta']}))];
  const children=await admitIntegrationOutcomes(workflow,await begin(workflow,planWithWaves,2));
  const firstGroup=await workflow.activate(['alpha','beta'].map(key=>signal('offerTicketIntegration',integrationOffer(key))));
  const preparation=scheduled(firstGroup,'prepareGoalIntegration');
  assert.ok(preparation);
  const fallback=await workflow.activate([resolveActivity(preparation.seq,{finding:'The first joint merge fell back.'})]);
  const settlement=scheduled(fallback,'settleIntegrationPublication');
  assert.ok(settlement,'the Runner confirms publication before releasing the first group');
  await workflow.activate([resolveActivity(settlement.seq,undefined)]);
  const settled=await workflow.activate(children.map(child=>finished(child.seq,outcome(child.workflowId.split('/').at(-1)))));
  const next=await workflow.activate(activitiesNamed(settled,'releaseGoalSlot').map(({seq})=>resolveActivity(seq,undefined)));
  const later=await admitIntegrationOutcomes(workflow,next);
  assert.deepEqual(later.map(child=>decode(child.input[2]).integrationTicket),['delta','epsilon']);
  const secondGroup=await workflow.activate(['delta','epsilon'].map(key=>signal('offerTicketIntegration',{
    ...integrationOffer(key),base:'delivered-base',
  })));
  const nextPreparation=scheduled(secondGroup,'prepareGoalIntegration');
  assert.ok(nextPreparation,'the later offers form their own group');
  assert.deepEqual(decode(nextPreparation.arguments[1]).map(({key,base})=>[key,base]),
    [['delta','delivered-base'],['epsilon','delivered-base']]);
});

test('a joint settlement that keeps failing becomes one steady activity and releases nobody (#1201)',async t=>{
  const workflow=await execution(t);
  const told=commands=>commands.filter(command=>command.signalExternalWorkflowExecution?.signalName==='ticketIntegrationUpdate').length;
  await admitIntegrationOutcomes(workflow,await begin(workflow,plan('alpha','beta'),2));
  const group=await workflow.activate(['alpha','beta'].map(key=>signal('offerTicketIntegration',integrationOffer(key))));
  const fallback=await workflow.activate([resolveActivity(scheduled(group,'prepareGoalIntegration').seq,{finding:'The joint merge fell back.'})]);
  const bounded=scheduled(fallback,'settleIntegrationPublication');
  assert.ok(Number(bounded.scheduleToCloseTimeout?.seconds)>0);
  const retried=await workflow.activate([{resolveActivity:{seq:bounded.seq,result:{failed:{failure:{message:'Activity task timed out',
    activityFailureInfo:{activityType:{name:'settleIntegrationPublication'},activityId:'1'},cause:{message:'The owner database is locked',applicationFailureInfo:{}}}}}}}]);
  const steady=scheduled(retried,'settleIntegrationPublication');
  assert.ok(steady,'the next try follows at once');
  assert.equal(Number(steady.scheduleToCloseTimeout?.seconds??0),0,'Temporal repeats it without a new event');
  assert.equal(told(retried),0,'no ticket is released while the publication is uncertain');
  const final=await workflow.activate([{resolveActivity:{seq:steady.seq,result:{failed:{failure:{message:'Activity task failed',
    activityFailureInfo:{activityType:{name:'settleIntegrationPublication'},activityId:'2'},cause:{message:'final',applicationFailureInfo:{nonRetryable:true}}}}}}}]);
  assert.equal(scheduled(final,'settleIntegrationPublication'),undefined,'a final failure is not repeated without a pause');
  const again=scheduled(await workflow.activate([{fireTimer:{seq:final.find(command=>command.startTimer).startTimer.seq}}]),'settleIntegrationPublication');
  const settled=await workflow.activate([resolveActivity(again.seq,undefined)]);
  assert.equal(told(settled),2);
});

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

const externalEvidence={kind:'external',reason:'The staging service is down.',resumeCondition:'Staging responds again.',evidence:['Connection refused']};

async function settleDeliveredGoal(workflow,items=plan('first','second'),cancelKey,review,stopKey){
  let commands=await begin(workflow,items,1);
  if(cancelKey){
    const cancelled=await workflow.activate([controlOutcome('cancel-before-review',{key:cancelKey,kind:'cancel'})]);
    assert.equal(updateResult(cancelled).status,'cancellation-requested');
  }
  for(const {key} of items.filter(item=>item.key!==cancelKey)){
    const admission=scheduled(commands,'acquireGoalSlot');
    const prepare=scheduled(await workflow.activate([resolveActivity(admission.seq,true)]),'prepareGoalOutcome');
    const child=(await workflow.activate([resolveActivity(prepare.seq,[{id:key},[],...(review?[review]:[])])]))
      .find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
    const startedCommands=await workflow.activate([started(child.seq,`${key}-child`)]);
    const prerequisites=startedCommands.find(command=>command.signalExternalWorkflowExecution)?.signalExternalWorkflowExecution;
    if(prerequisites)await workflow.activate([{resolveSignalExternalWorkflow:{seq:prerequisites.seq}}]);
    const unchanged=outcome(key);
    unchanged.delivery.unchanged=true;
    const release=scheduled(await workflow.activate([key!==stopKey?finished(child.seq,unchanged)
      :{resolveChildWorkflowExecution:{seq:child.seq,result:{cancelled:{failure:{message:'Child workflow cancelled',
        childWorkflowExecutionFailureInfo:{namespace:'default',workflowType:{name:'invocationProof'},workflowExecution:{workflowId:child.workflowId,runId:key},retryState:0},cause:{message:'Cancelled',canceledFailureInfo:{}}}}}}}]),'releaseGoalSlot');
    commands=await workflow.activate([resolveActivity(release.seq,undefined)]);
  }
  const receipts=await workflow.query('outcomeReceipts');
  assert.deepEqual(receipts.map(({key,status})=>[key,status]),[
    ...(cancelKey?[[cancelKey,'Cancelled']]:[]),
    ...items.filter(item=>item.key!==cancelKey).map(({key})=>[key,key===stopKey?'Blocked':'Delivered']),
  ]);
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
  assert.equal(read.arguments.length,3);
  return read;
}

const recheck=(id,hold)=>({doUpdate:{id,protocolInstanceId:id,name:'recheck',input:[encode({hold})],runValidator:true}});
const completedGoal=commands=>decode(commands.find(command=>command.completeWorkflowExecution).completeWorkflowExecution.result);
const updateResult=commands=>{
  const completed=commands.find(command=>command.updateResponse?.completed)?.updateResponse.completed;
  assert.ok(completed,'The workflow update must return an acknowledgement');
  return decode(completed);
};

const update=(name,id,request)=>({doUpdate:{id,protocolInstanceId:id,name,input:[encode(request)],runValidator:true}});
const controlOutcome=(id,request)=>update('controlOutcome',id,request);
const goalPause=(paused,expectedRevision)=>update('setAssignmentPaused','goal-'+expectedRevision,{paused,expectedRevision});

for(const [name,retained,replaying] of [
  ['an ordinary blocked outcome closes without a publication activity',false,false],
  ['a retained publication records the goal outcome before closure',true,false],
  ['an ordinary blocked outcome replays without a publication activity',false,true],
])test(name,async t=>{
  const workflow=await execution(t),key='alpha';
  const admission=scheduled(await begin(workflow,[key]),'acquireGoalSlot');
  const prepare=scheduled(await workflow.activate([resolveActivity(admission.seq,true)]),'prepareGoalOutcome');
  const child=(await workflow.activate([resolveActivity(prepare.seq,[{id:key},[],{deliver:true}])]))
    .find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
  await workflow.activate([started(child.seq,'child')]);
  const reason='Target worktree is dirty';
  const blocked={...outcome(key),delivery:{status:'unavailable',finding:reason,...(retained?{retainedPublication:true}:{})}};
  const release=scheduled(await workflow.activate([finished(child.seq,blocked)]),'releaseGoalSlot');
  const jobs=[resolveActivity(release.seq,undefined)];
  const ending=await workflow.activate(jobs,{isReplaying:replaying});
  const expected={key,workflowId:outcomeId(key),evidenceDirectory:key,status:'Blocked',reason};
  if(!retained){
    assert.deepEqual(completedGoal(ending),[expected]);
    assert.ok(!ending.some(command=>command.setPatchMarker||command.scheduleActivity));
    return;
  }
  assert.ok(!ending.some(command=>command.completeWorkflowExecution));
  const record=scheduled(ending,'recordGoalPublicationOutcome');
  const [captured,closed]=record.arguments.map(decode);
  assert.deepEqual(captured,manifest);
  assert.equal(closed.status,'COMPLETED');
  assert.deepEqual(closed.result,[expected]);
  assert.deepEqual(completedGoal(await workflow.activate([resolveActivity(record.seq,undefined)])),closed.result);
});

test('aggregate review receives a pending cancellation alongside remaining delivery evidence',async t=>{
  const workflow=await execution(t);
  const commands=await settleDeliveredGoal(workflow,plan('first','second','removed'),'removed');
  const prepare=scheduled(commands,'prepareAggregateGoalReview');
  assert.deepEqual(decode(prepare.arguments[1]).map(({key,status})=>[key,status]),[
    ['first','Delivered'],['second','Delivered'],['removed','Cancelled'],
  ]);
});

test('the last ticket left after a cancellation still gets the goal review; a goal prepared by an older release ends as before (#1079)',async t=>{
  const older=await execution(t);
  const ended=await settleDeliveredGoal(older,plan('kept','removed'),'removed',{livePatches:['late-goal-prerequisites']});
  assert.equal(scheduled(ended,'prepareAggregateGoalReview'),undefined);
  assert.deepEqual(completedGoal(ended).map(({key,status})=>[key,status]),[['kept','Delivered'],['removed','Cancelled']]);
  const current=await execution(t);
  const commands=await settleDeliveredGoal(current,plan('kept','removed'),'removed',{livePatches:livePatchIds});
  const prepare=scheduled(commands,'prepareAggregateGoalReview');
  assert.ok(prepare,'The remaining ticket is compared with the owner\'s request');
  assert.deepEqual(decode(prepare.arguments[1]).map(({key,status})=>[key,status]),[['kept','Delivered'],['removed','Cancelled']]);
});

test('a ticket cancelled while it ran does not keep the rest of the goal from its review (#1079)',async t=>{
  for(const [items,livePatches,expected] of [
    [plan('removed','kept'),livePatchIds,[['removed','Cancelled'],['kept','Delivered']]],
    [plan('removed','kept','also'),livePatchIds,[['removed','Cancelled'],['kept','Delivered'],['also','Delivered']]],
    [plan('removed','kept'),['late-goal-prerequisites'],undefined],
  ]){
    const commands=await settleDeliveredGoal(await execution(t),items,undefined,{livePatches},'removed');
    const prepare=scheduled(commands,'prepareAggregateGoalReview');
    if(expected)assert.deepEqual(decode(prepare.arguments[1]).map(({key,status,workflowId})=>[key,status,...(status==='Cancelled'&&workflowId?[workflowId]:[])]),expected);
    else{
      assert.equal(prepare,undefined);
      assert.equal(completedGoal(commands).aggregate.pass,false,'an older release ends as before');
    }
  }
});

test('cancelling a pending hard prerequisite still prevents its dependent from starting',async t=>{
  const workflow=await execution(t),items=plan('prerequisite','dependent');
  items[1].dependencies=['prerequisite'];
  const planRead=scheduled(await workflow.activate([initialize(manifest)]),'readGoalPlan');
  const concurrencyRead=scheduled(await workflow.activate([resolveActivity(planRead.seq,items)]),'readGoalConcurrency');
  await workflow.activate([controlOutcome('cancel-prerequisite',{key:'prerequisite',kind:'cancel'})]);
  const commands=await workflow.activate([resolveActivity(concurrencyRead.seq,1)]);
  assert.equal(commands.some(command=>command.scheduleActivity||command.startChildWorkflowExecution),false);
  const [prerequisite,dependent]=completedGoal(commands).outcomes;
  assert.equal(prerequisite.status,'Cancelled');
  assert.equal(dependent.status,'Blocked');
  assert.deepEqual(dependent.blockedBy,['prerequisite']);
});

test('the owner chooses what happens to the tickets that wait for a cancelled one (#1246)',async t=>{
  const chain=()=>{
    const items=plan('first','removed','dependent','later','other');
    items[1].dependencies=['first'];items[2].dependencies=['removed'];items[3].dependencies=['dependent'];
    return items;
  };
  const open=async()=>{
    const workflow=await execution(t);
    const commands=await begin(workflow,chain(),5);
    assert.deepEqual(await workflow.query('outcomeDependents','removed'),{keys:['dependent','later'],setup:false});
    assert.deepEqual((await workflow.query('outcomeDependents','other')).keys,[]);
    return {workflow,commands};
  };
  const cancelled=await open();
  assert.equal(updateResult(await cancelled.workflow.activate([controlOutcome('cancel-both',{key:'removed',kind:'cancel',dependents:'cancel'})])).status,'cancellation-requested');
  assert.deepEqual((await cancelled.workflow.query('outcomeReceipts')).map(({key,status})=>[key,status]).sort(),
    [['dependent','Cancelled'],['later','Cancelled'],['removed','Cancelled']]);

  const {workflow,commands}=await open();
  await workflow.activate([controlOutcome('cancel-one',{key:'removed',kind:'cancel',dependents:'build'})]);
  assert.deepEqual((await workflow.query('outcomeReceipts')).map(({key})=>key),['removed'],'what waited for it stays wanted');
  assert.deepEqual((await workflow.query('controlState')).waitingFor.find(item=>item.outcome==='dependent').prerequisites.map(item=>item.key),['first'],
    'the ticket still waits for what the cancelled one waited for');
  await workflow.activate([controlOutcome('cancel-other',{key:'other',kind:'cancel'})]);
  // The first ticket is delivered: the dependent starts without the cancelled one, and its preparation says so.
  const run=async(from,key)=>{
    const admission=scheduled(from,'acquireGoalSlot');
    assert.equal(decode(admission.arguments[1]),`fixture-goal/first/${key}`);
    const prepare=scheduled(await workflow.activate([resolveActivity(admission.seq,true)]),'prepareGoalOutcome');
    const child=(await workflow.activate([resolveActivity(prepare.seq,[{id:key},[],{livePatches:livePatchIds}])]))
      .find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
    await workflow.activate([started(child.seq,`${key}-child`)]);
    const result=outcome(key);result.delivery.unchanged=true;
    const settled=await workflow.activate([finished(child.seq,result)]),release=scheduled(settled,'releaseGoalSlot');
    return {prepare,commands:[...settled,...await workflow.activate([resolveActivity(release.seq,undefined)])]};
  };
  const first=await run(commands,'first');
  const dependent=await run(first.commands,'dependent');
  assert.deepEqual(decode(dependent.prepare.arguments[6]),['removed']);
});

test('the review of a goal accepts a ticket that was built without its cancelled prerequisite (#1246)',async t=>{
  const items=plan('removed','dependent');items[1].dependencies=['removed'];
  const workflow=await execution(t);
  const admission=scheduled(await begin(workflow,items,1),'acquireGoalSlot');
  const prepare=scheduled(await workflow.activate([resolveActivity(admission.seq,true)]),'prepareGoalOutcome');
  const child=(await workflow.activate([resolveActivity(prepare.seq,[{id:'removed'},[],{livePatches:livePatchIds}])]))
    .find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
  await workflow.activate([started(child.seq,'removed-child')]);
  // It already runs: the choice is kept here, and the command cancels the run itself.
  assert.equal(updateResult(await workflow.activate([controlOutcome('cancel-running',{key:'removed',kind:'cancel',dependents:'build'})])).state,'dispatched');
  const release=scheduled(await workflow.activate([{resolveChildWorkflowExecution:{seq:child.seq,result:{cancelled:{failure:{message:'Child workflow cancelled',
    childWorkflowExecutionFailureInfo:{namespace:'default',workflowType:{name:'invocationProof'},workflowExecution:{workflowId:child.workflowId,runId:'removed'},retryState:0},
    cause:{message:'Cancelled',canceledFailureInfo:{}}}}}}}]),'releaseGoalSlot');
  const next=scheduled(await workflow.activate([resolveActivity(release.seq,undefined)]),'acquireGoalSlot');
  assert.equal(decode(next.arguments[1]),'fixture-goal/first/dependent');
  const prepared=scheduled(await workflow.activate([resolveActivity(next.seq,true)]),'prepareGoalOutcome');
  assert.deepEqual(decode(prepared.arguments[6]),['removed']);
  const last=(await workflow.activate([resolveActivity(prepared.seq,[{id:'dependent'},[],{livePatches:livePatchIds}])]))
    .find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
  const signalled=(await workflow.activate([started(last.seq,'dependent-child')])).find(command=>command.signalExternalWorkflowExecution).signalExternalWorkflowExecution;
  const [{aggregate}]=signalled.args.map(decode);
  assert.deepEqual(aggregate.outcomes,[{key:'removed',status:'Cancelled',reason:'the human cancelled it',builtWithout:true}]);
});

test('pending controls fence the already-satisfied shortcut',async t=>{
  for(const [kind,stage] of [
    ['amend','preparation'],['pause','preparation'],['resume','preparation'],['cancel','preparation'],
    ['amend','verification'],['pause','verification'],['cancel','verification'],['amend','owner hold'],
  ])await t.test(kind+' during '+stage,async t=>{
    const workflow=await execution(t);
    const item={...plan('alpha')[0],trackerTicket:true};
    let commands=await begin(workflow,[item],1);
    const resolve=async(name,value)=>{
      const activity=scheduled(commands,name);
      assert.ok(activity,name);
      commands=await workflow.activate([resolveActivity(activity.seq,value)]);
    };
    const spec={id:'probe',directory:'probe',cwd:'fixture',executable:'node',args:[]};
    const criteria=['Use the corrected acceptance.'];
    await resolve('prepareGoalTicketCheck',{acceptance:criteria,target:'base'});
    await resolve('recordGoalTicketChecks',true);
    await resolve('prepareGoalTicketCheck',{invocation:spec,owner:spec,acceptance:criteria,target:'base',ownerTimeoutMs:30_000});
    await resolve('executeInvocation',{state:'completed',exitCode:0,directory:'probe'});
    await resolve('readGoalTicketCheck',{phase:'dispatch',outcome:'already-done',commit:'base',covered:[],remaining:[]});
    await resolve('recordGoalTicketChecks',true);
    let preflight;
    if(stage!=='preparation'){
      await resolve('prepareGoalOutcome',[spec,[],{targetSatisfaction:true}]);
      preflight=commands.find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
      assert.equal(preflight.workflowId,'fixture-goal/ticket-satisfaction/alpha');
      await workflow.activate([started(preflight.seq,'satisfaction-run')]);
      if(stage==='owner hold'){
        commands=await workflow.activate([finished(preflight.seq,{state:'completed',exitCode:0,
          verification:{status:'passed',pass:true,candidate:'base',directory:'review',ticketCriteria:[{path:'example',note:'Checked'}]},
          delivery:{status:'delivered',commit:'base',base:'base',policyHash:'policy'},
        })]);
        await resolve('recordGoalTicketChecks',true);
        await resolve('settleSatisfiedGoalTicket',true);
        assert.ok((await workflow.query('controlState')).ticketHolds?.alpha);
      }
    }
    const expectedRevision=kind==='resume'?1:0;
    if(kind==='resume')await workflow.activate([controlOutcome('pause-first',{key:'alpha',kind:'pause',expectedRevision:0})]);
    const preparationCommands=commands;
    const accepted=commands=await workflow.activate([controlOutcome('control-before-shortcut',{
      key:'alpha',kind,expectedRevision,instruction:'Apply the corrected brief.',
    })]);
    assert.equal(updateResult(accepted)[kind==='cancel'?'status':'controlRevision'],
      kind==='cancel'?'cancellation-requested':expectedRevision+1);
    if(stage==='preparation'){
      // The update does not resolve the in-flight preparation activity.
      commands=preparationCommands;
      await resolve('prepareGoalOutcome',[spec,[],{targetSatisfaction:true}]);
    }else if(stage==='verification'){
      assert.equal(commands.find(command=>command.cancelChildWorkflowExecution)?.cancelChildWorkflowExecution.childWorkflowSeq,preflight.seq);
      commands=await workflow.activate([{resolveChildWorkflowExecution:{seq:preflight.seq,result:{cancelled:{failure:{
        message:'Cancelled',canceledFailureInfo:{},
      }}}}}]);
    }else{
      assert.equal((await workflow.query('controlState')).ticketHolds?.alpha,undefined);
    }
    assert.equal(commands.some(command=>command.startChildWorkflowExecution),false);
    if(kind==='cancel'){
      assert.equal(completedGoal(commands)[0].status,'Cancelled');
      return;
    }
    await resolve('acquireGoalSlot',true);
    await resolve('prepareGoalOutcome',[spec]);
    const child=commands.find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
    assert.equal(child.workflowId,outcomeId('alpha'));
    assert.equal(decode(child.input[8]),expectedRevision+1);
    if(kind==='amend')assert.deepEqual(decode(child.input[5]).instructions,['Apply the corrected brief.']);
    else assert.equal(decode(child.input[4]),kind==='pause');
  });
});

test('pending controls initialize the exact child before work and leave stale state unchanged',async t=>{
  const workflow=await execution(t);
  const commands=await begin(workflow,['alpha']);
  const acquire=scheduled(commands,'acquireGoalSlot');
  const change=(id,kind,expectedRevision,instruction,runValidator=true)=>workflow.activate([
    {doUpdate:{...controlOutcome(id,{key:'alpha',kind,expectedRevision,instruction}).doUpdate,runValidator}},
  ]);
  const amended=await change('amend','amend',0,'Honor the pending amendment.');
  assert.equal(updateResult(amended).controlRevision,1);
  const pending=await workflow.query('outcomeControl','alpha');
  assert.deepEqual(pending,{state:'pending',control:updateResult(amended)});
  for(const kind of ['amend','pause','resume']){
    const stale=await change('stale-'+kind,kind,0,'Discard this stale instruction.');
    assert.match(stale.find(command=>command.updateResponse?.rejected)?.updateResponse.rejected.message??'',
      /stale revision: current is 1/);
  }
  assert.deepEqual(await workflow.query('outcomeControl','alpha'),pending);
  assert.equal(updateResult(await change('pause','pause',1)).pausedByUser,true);
  assert.equal(updateResult(await change('resume','resume',2)).pausedByUser,false);
  const preparing=scheduled(await workflow.activate([resolveActivity(acquire.seq,true)]),'prepareGoalOutcome');
  assert.equal(updateResult(await change('last-pause','pause',3)).controlRevision,4);
  const invocation={id:'author',directory:'author',cwd:'fixture',executable:'node',args:[]};
  const dispatch=await workflow.activate([resolveActivity(preparing.seq,[invocation])]);
  const child=dispatch.find(command=>command.startChildWorkflowExecution).startChildWorkflowExecution;
  assert.equal(child.workflowId,outcomeId('alpha'));
  const inFlight=await change('first-child-command','resume',4);
  assert.equal(inFlight.some(command=>command.updateResponse?.completed),false);
  assert.deepEqual(updateResult(await workflow.activate([started(child.seq,'exact-child-run')])),{
    state:'dispatched',workflowId:child.workflowId,runId:'exact-child-run',
  });
  const outcomeWorkflow=await execution(t,invocationProof,{workflowId:child.workflowId,
    parent:{workflowId:'fixture-goal',runId:'first'}});
  const childStart=await outcomeWorkflow.activate([initialize(...child.input.map(decode))]);
  assert.equal(childStart.some(command=>command.scheduleActivity||command.startChildWorkflowExecution),false);
  const control=await outcomeWorkflow.query('controlState');
  assert.equal(control.phase,'Paused');
  assert.equal(control.controlRevision,4);
  assert.equal(control.pendingAmendments,1);
  assert.deepEqual((await outcomeWorkflow.query('resumeCheckpoint')).amendments,{instructions:['Honor the pending amendment.'],applied:0});
  const staleChild=await outcomeWorkflow.activate([update('setAssignmentPaused','stale-child-resume',{paused:false,expectedRevision:0})]);
  assert.match(staleChild.find(command=>command.updateResponse?.rejected)?.updateResponse.rejected.message??'',
    /stale revision: current is 4/);
  assert.deepEqual(await outcomeWorkflow.query('controlState'),control);
  assert.equal(updateResult(await outcomeWorkflow.activate([
    update('setAssignmentPaused','first-child-command',{paused:false,expectedRevision:4}),
  ])).controlRevision,5);
  const resumed=await outcomeWorkflow.query('controlState');
  assert.equal(resumed.pausedByUser,false);
  assert.equal(resumed.pendingAmendments,0);
  assert.equal(resumed.revision,1);
});

test('cancelling while dispatch is paused removes the outcome even after resume',async t=>{
  const workflow=await execution(t);
  const planRead=scheduled(await workflow.activate([initialize(manifest)]),'readGoalPlan');
  const concurrencyRead=scheduled(await workflow.activate([resolveActivity(planRead.seq,plan('alpha'))]),'readGoalConcurrency');
  await workflow.activate([goalPause(true,0)]);
  await workflow.activate([resolveActivity(concurrencyRead.seq,1)]);
  const cancelled=await workflow.activate([controlOutcome('cancel-alpha',{key:'alpha',kind:'cancel'})]);
  assert.equal(updateResult(cancelled).status,'cancellation-requested');
  assert.deepEqual(await workflow.query('outcomeExecutions'),[]);
  const resumed=await workflow.activate([goalPause(false,1)]);
  assert.equal(resumed.some(command=>command.scheduleActivity||command.startChildWorkflowExecution),false);
  assert.deepEqual(completedGoal(resumed),[{key:'alpha',status:'Cancelled',reason:'the human cancelled it'}]);
});

// The wait for a place ends its own turn every minute. When a cancel or pause meets that, Temporal reports the wait's failure (portal fault 437).
test('a queued ticket that is cancelled as its wait ends its turn leaves the other tickets to go on',async t=>{
  const workflow=await execution(t),items=plan('removed','dependent');
  items[1].dependencies=['removed'];
  const waiting=scheduled(await begin(workflow,items),'acquireGoalSlot');
  await workflow.activate([controlOutcome('cancel',{key:'removed',kind:'cancel',dependents:'build'})]);
  const release=scheduled(await workflow.activate([failActivity(waiting.seq,'Waiting for admission')]),'releaseGoalSlot');
  const next=scheduled(await workflow.activate([resolveActivity(release.seq,undefined)]),'acquireGoalSlot');
  assert.equal(decode(next.arguments[1]),'fixture-goal/first/dependent');
  assert.deepEqual((await workflow.query('outcomeReceipts')).map(({key,status})=>[key,status]),[['removed','Cancelled']]);
});

test('a goal paused or cancelled as its queued ticket ends its turn is paused or cancelled, not failed',async t=>{
  const paused=await execution(t),waiting=scheduled(await begin(paused,['alpha']),'acquireGoalSlot');
  await paused.activate([goalPause(true,0)]);
  const release=scheduled(await paused.activate([failActivity(waiting.seq,'Waiting for admission')]),'releaseGoalSlot');
  await paused.activate([resolveActivity(release.seq,undefined)]);
  assert.ok(scheduled(await paused.activate([goalPause(false,1)]),'acquireGoalSlot'),'it queues again after the pause');

  const cancelled=await execution(t),queued=scheduled(await begin(cancelled,['alpha']),'acquireGoalSlot');
  await cancelled.activate([{cancelWorkflow:{}}]);
  const last=scheduled(await cancelled.activate([failActivity(queued.seq,'Waiting for admission')]),'releaseGoalSlot');
  assert.ok((await cancelled.activate([resolveActivity(last.seq,undefined)])).some(command=>command.cancelWorkflowExecution));
});

test('a goal that recorded the failure of a stopped wait replays it',async t=>{
  const workflow=await execution(t),waiting=scheduled(await begin(workflow,['alpha']),'acquireGoalSlot');
  await workflow.activate([controlOutcome('cancel',{key:'alpha',kind:'cancel'})]);
  const release=scheduled(await workflow.activate([failActivity(waiting.seq,'Waiting for admission')],{isReplaying:true}),'releaseGoalSlot');
  assert.ok((await workflow.activate([resolveActivity(release.seq,undefined)],{isReplaying:true})).some(command=>command.failWorkflowExecution));
});

test('a ticket cancelled as its queued agent ends its turn is cancelled, not failed',async t=>{
  const workflow=await execution(t,invocationProof,{workflowId:outcomeId('alpha'),parent:{workflowId:'fixture-goal',runId:'parent'}});
  const invocation={id:'author',directory:'author',cwd:'fixture',executable:'node',args:[]};
  const first=scheduled(await workflow.activate([initialize(invocation,[])]),'acquireDispatchSlot');
  const waiting=scheduled(await workflow.activate([resolveActivity(first.seq,{admitted:false,reason:'queued: machine limit'})]),'acquireDispatchSlot');
  await workflow.activate([{cancelWorkflow:{}}]);
  const release=scheduled(await workflow.activate([failActivity(waiting.seq,'Waiting for admission')]),'releaseDispatchSlot');
  const stop=scheduled(await workflow.activate([resolveActivity(release.seq,undefined)]),'stopInvocation');
  assert.ok((await workflow.activate([resolveActivity(stop.seq,undefined)])).some(command=>command.cancelWorkflowExecution));
});

test('cancellation fences a preparation result and releases the reserved slot',async t=>{
  const workflow=await execution(t),commands=await begin(workflow,['alpha']);
  const acquire=scheduled(commands,'acquireGoalSlot');
  const preparing=scheduled(await workflow.activate([resolveActivity(acquire.seq,true)]),'prepareGoalOutcome');
  const cancelled=await workflow.activate([controlOutcome('cancel-alpha',{key:'alpha',kind:'cancel'})]);
  assert.equal(updateResult(cancelled).status,'cancellation-requested');
  const prepared=await workflow.activate([resolveActivity(preparing.seq,[{id:'alpha',directory:'alpha'}])]);
  assert.equal(prepared.some(command=>command.startChildWorkflowExecution),false);
  const release=scheduled(prepared,'releaseGoalSlot');
  assert.equal(decode(release.arguments[1]),'fixture-goal/first/alpha');
  assert.deepEqual(completedGoal(await workflow.activate([resolveActivity(release.seq,undefined)])),[
    {key:'alpha',status:'Cancelled',reason:'the human cancelled it'},
  ]);
});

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

const seconds=duration=>Number(duration.seconds);

test('a final review has no clock around it, because every step of it has its own limit',async t=>{
  const workflow=await execution(t);
  const commands=await settleDeliveredGoal(workflow);
  assert.ok(!commands.some(command=>command.startTimer),'waiting for a provider or a machine must not use up the review (#1137)');
  const prepare=scheduled(commands,'prepareAggregateGoalReview');
  assert.deepEqual([seconds(prepare.scheduleToCloseTimeout),prepare.retryPolicy.maximumAttempts],[5*60,1]);
  const child=await startReview(workflow,prepare,'verifier-1');
  // The reviewer's own process keeps the 20 minutes and reports when they are over.
  const stop=scheduled(await workflow.activate([finished(child.seq,{state:'interrupted',directory:'verifier-1',
    failureCode:'INVOCATION_DEADLINE',failure:'Invocation deadline exceeded'})]),'stopInvocation');
  assert.equal(seconds(stop.scheduleToCloseTimeout),30);
  const held=await workflow.activate([resolveActivity(stop.seq,'stopped')]);
  assert.equal(scheduled(held,'prepareAggregateGoalReview'),undefined,'a review that used its time is not started again');
  assert.match((await workflow.query('controlState')).aggregateHold.reason,/^Final review could not run: .*20.minute/i);
  const again=scheduled(await workflow.activate([recheck('again','H1')]),'prepareAggregateGoalReview');
  const read=await reviewedGoal(workflow,again,'verifier-2');
  assert.deepEqual([seconds(read.scheduleToCloseTimeout),read.retryPolicy.maximumAttempts],[5*60,1]);
});

test('the child that runs a final reviewer notices a lost worker within seconds and gives it one more attempt',async t=>{
  const workflow=await execution(t,invocationProof,{workflowId:'fixture-goal/aggregate-verifier/verifier-1',parent:{workflowId:'fixture-goal',runId:'parent'}});
  const invocation={id:'verifier-1',directory:'verifier-1',cwd:'repo',executable:'node',args:[],finalReviewAttempt:'single'};
  const slot=scheduled(await workflow.activate([initialize(invocation,[])]),'acquireDispatchSlot');
  assert.equal(seconds(slot.scheduleToCloseTimeout),30);
  const run=scheduled(await workflow.activate([resolveActivity(slot.seq,{admitted:true})]),'executeInvocation');
  assert.deepEqual([seconds(run.heartbeatTimeout),run.retryPolicy.maximumAttempts],[5,2]);
  assert.ok(seconds(run.startToCloseTimeout)>=24*60*60,'a usage limit that resets days later is waited for');
});

test('a final review that started before its working time was counted keeps the clock around it',async t=>{
  const workflow=await execution(t);
  // The history up to here comes from a release without the marker, so it is replayed.
  const commands=await settleDeliveredGoal({...workflow,activate:jobs=>workflow.activate(jobs,{isReplaying:true})});
  const timer=commands.find(command=>command.startTimer)?.startTimer;
  assert.ok(timer,'the timer of the recorded history must start again');
  assert.equal(seconds(timer.startToFireTimeout),20*60);
  const child=await startReview(workflow,scheduled(commands,'prepareAggregateGoalReview'),'verifier-1');
  const timedOut=await workflow.activate([{fireTimer:{seq:timer.seq}}]);
  assert.equal(timedOut.find(command=>command.cancelChildWorkflowExecution)?.cancelChildWorkflowExecution.childWorkflowSeq,child.seq);
  const cancelled={resolveChildWorkflowExecution:{seq:child.seq,result:{cancelled:{failure:{
    message:'Cancelled',canceledFailureInfo:{},
  }}}}};
  const stop=scheduled(await workflow.activate([cancelled]),'stopInvocation');
  assert.equal(decode(stop.arguments[0]).id,'verifier-1');
  await workflow.activate([resolveActivity(stop.seq,'stopped')]);
  assert.match((await workflow.query('controlState')).aggregateHold.reason,/^Final review could not run: .*20.minute/i);
});

test('a refused prototype preparation blocks its outcome once with the refusal instead of retrying',async t=>{
  const workflow=await execution(t);
  const acquire=scheduled(await begin(workflow,['spike'],1),'acquireGoalSlot');
  const prepare=scheduled(await workflow.activate([resolveActivity(acquire.seq,true)]),'prepareGoalOutcome');
  assert.equal(prepare.retryPolicy?.maximumAttempts??0,0,'the refusal, not the policy, ends the attempts');
  const refusal='A prototype ticket cannot set up project checks; deliver the check setup first';
  const commands=await workflow.activate([{resolveActivity:{seq:prepare.seq,result:{failed:{failure:{
    message:'Activity task failed',activityFailureInfo:{activityType:{name:'prepareGoalOutcome'},activityId:String(prepare.seq)},
    cause:{message:refusal,applicationFailureInfo:{type:'PROTOTYPE_BOOTSTRAP_REFUSED',nonRetryable:true}},
  }}}}}]);
  assert.equal(scheduled(commands,'prepareGoalOutcome'),undefined,'no second preparation');
  const release=scheduled(commands,'releaseGoalSlot');
  assert.ok(release);
  const done=await workflow.activate([resolveActivity(release.seq,undefined)]);
  assert.ok(!done.some(command=>command.failWorkflowExecution),'the goal reports the refusal instead of failing');
  const [receipt]=(await workflow.query('outcomeReceipts'));
  assert.equal(receipt.status,'Blocked');
  assert.equal(receipt.reason,refusal);
});
