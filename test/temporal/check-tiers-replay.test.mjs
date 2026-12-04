import '../require-harness.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {Worker} from '@temporalio/worker';
import {factoryWorkflows} from './service.mjs';
import {readOrchestratorTriage} from '../../src/temporal/triage-activities.mjs';

test('replay a main history through its third rejection, ruling review and repair',async t=>{
  // Recorded with the deterministic triage scenario and an isolated Temporal server.
  const history=JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/temporal/main-triage-history.json.gz',import.meta.url))));
  const id=history.events[0].workflowExecutionStartedEventAttributes.taskQueue.name;
  await Worker.runReplayHistory(await factoryWorkflows(),history,id);
  const finished=name=>{
    const scheduled=history.events.find(event=>event.activityTaskScheduledEventAttributes?.activityType?.name===name);
    const completed=history.events.find(event=>event.activityTaskCompletedEventAttributes?.scheduledEventId===scheduled.eventId);
    return JSON.parse(Buffer.from(completed.activityTaskCompletedEventAttributes.result.payloads[0].data,'base64'));
  };
  const {context}=finished('prepareOrchestratorTriage');
  assert.equal(context.bounded,undefined);
  const dir=mkdtempSync(join(tmpdir(),'hf-legacy-triage-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {kind,...proposal}=finished('readOrchestratorTriage');
  writeFileSync(join(dir,'stdout.log'),JSON.stringify({decision:kind,...proposal,narrows:'Skip the approval requirement for imported reports.'}));
  const settled=await readOrchestratorTriage(dir,context);
  assert.equal(settled.kind,'ask-owner');
  assert.match(settled.why,/would weaken a requirement/);
});

// The command/result sequence of a pre-tier concurrent delivery. Its recorded
// policy and check manifests had no tier fields or workflow patch marker.
for(const exclusive of [false,true])test(`replay a pre-queue ${exclusive?'exclusive':'pre-tier'} check through integration and publication`,async()=>{
  const workflowId='legacy',queue={name:'fixture'},runId='01234567-1234-4567-8234-123456789abc';
  const base='a'.repeat(40),candidate='b'.repeat(40);
  const spec=id=>({id,directory:'C:/fixture/'+id,cwd:'C:/workspace',executable:'node',args:[]});
  const author=spec('owner'),verifier=spec('verifier'),check={...spec('owner-check-0'),...(exclusive?{exclusiveCheck:'c'.repeat(64)}:{})};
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
