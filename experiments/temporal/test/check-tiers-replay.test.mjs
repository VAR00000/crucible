import {test} from 'node:test';
import {Worker} from '@temporalio/worker';
import {factoryWorkflows} from './service.mjs';

// The command/result sequence of a pre-tier concurrent delivery. Its recorded
// policy and check manifests had no tier fields or workflow patch marker.
test('replay a pre-tier goal outcome through integration and publication',async()=>{
  const workflowId='legacy',queue={name:'fixture'},runId='01234567-1234-4567-8234-123456789abc';
  const base='a'.repeat(40),candidate='b'.repeat(40);
  const spec=id=>({id,directory:'C:/fixture/'+id,cwd:'C:/workspace',executable:'node',args:[]});
  const author=spec('owner'),verifier=spec('verifier'),check=spec('owner-check-0');
  const success=spec=>({state:'completed',exitCode:0,directory:spec.directory});
  const review={base,invocation:verifier,concurrentDelivery:true,deliver:true,
    project:{checks:[{name:'system',tier:'full',runOnIntegration:true}]}};
  const payloads=(...values)=>({payloads:values.map(value=>({metadata:{encoding:'anNvbi9wbGFpbg=='},
    data:Buffer.from(JSON.stringify(value)).toString('base64')}))});
  const events=[];
  const event=(type,attributes)=>{
    const eventId=events.length+1;
    events.push({eventId:String(eventId),eventTime:'2026-01-01T00:00:00Z',eventType:type,
      [type[0].toLowerCase()+type.slice(1)+'EventAttributes']:attributes});
    return eventId;
  };
  event('WorkflowExecutionStarted',{workflowType:{name:'invocationProof'},taskQueue:queue,
    input:payloads(author,[],review,success(author)),originalExecutionRunId:runId,firstExecutionRunId:runId,
    workflowTaskTimeout:'10s',attempt:1});
  const task=()=>{
    const scheduledEventId=event('WorkflowTaskScheduled',{taskQueue:queue,startToCloseTimeout:'10s',attempt:1});
    const startedEventId=event('WorkflowTaskStarted',{scheduledEventId});
    return event('WorkflowTaskCompleted',{scheduledEventId,startedEventId});
  };
  let activityId=0;
  const activity=(name,value)=>{
    const workflowTaskCompletedEventId=task();
    const scheduledEventId=event('ActivityTaskScheduled',{activityId:String(++activityId),activityType:{name},taskQueue:queue,workflowTaskCompletedEventId});
    const startedEventId=event('ActivityTaskStarted',{scheduledEventId,attempt:1});
    event('ActivityTaskCompleted',{scheduledEventId,startedEventId,result:payloads(value)});
  };
  const child=(suffix,spec)=>{
    const workflowExecution={workflowId:workflowId+'/'+suffix,runId},workflowType={name:'invocationProof'};
    const initiatedEventId=event('StartChildWorkflowExecutionInitiated',{workflowId:workflowExecution.workflowId,
      workflowType,taskQueue:queue,workflowTaskCompletedEventId:task()});
    const startedEventId=event('ChildWorkflowExecutionStarted',{initiatedEventId,workflowExecution,workflowType});
    event('ChildWorkflowExecutionCompleted',{initiatedEventId,startedEventId,workflowExecution,workflowType,result:payloads(success(spec))});
  };
  activity('readDeliveryBase',base);
  activity('reviewCandidate',{candidate});
  activity('preparePolicy',{checks:[check],policyHash:'policy'});
  child('review/verifier',verifier);
  activity('readVerification',{candidate,base,pass:true,status:'passed',findings:[],evidence:[],directory:verifier.directory});
  for(const suffix of ['', '-integration']){
    activity('reviewCandidate',{candidate});
    child('check/'+check.id+suffix,{...check,directory:check.directory+suffix});
    activity('reviewCandidate',{candidate});
    activity('reviewCandidate',{candidate});
  }
  activity('deliverCandidate',{status:'busy'});
  const startedEventId=event('TimerStarted',{timerId:'1',startToFireTimeout:'1s',workflowTaskCompletedEventId:task()});
  event('TimerFired',{timerId:'1',startedEventId});
  activity('deliverCandidate',{status:'delivered',commit:candidate,base,policyHash:'policy'});
  event('WorkflowExecutionCompleted',{workflowTaskCompletedEventId:task()});
  await Worker.runReplayHistory(await factoryWorkflows(),{events},workflowId);
});
