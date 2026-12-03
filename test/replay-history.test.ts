import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const event=(id:number,type:string,attributes:object)=>({
  eventId:String(id),eventTime:'2026-01-01T00:00:00Z',eventType:type,
  [type[0]!.toLowerCase()+type.slice(1)+'EventAttributes']:attributes,
});
const runId='09f5b10a-8d86-4f20-9e10-afe430963607',taskQueue={name:'fixture'};
const payloads=(...values:unknown[])=>({payloads:values.map(value=>({metadata:{encoding:'anNvbi9wbGFpbg=='},
  data:Buffer.from(JSON.stringify(value)).toString('base64')}))});
const goalHistoryFixture=(input?:object)=>[
  event(1,'WorkflowExecutionStarted',{workflowType:{name:'goalWorkflow'},taskQueue,
    originalExecutionRunId:runId,firstExecutionRunId:runId,workflowTaskTimeout:'10s',attempt:1,...(input?{input:payloads(input)}:{})}),
  event(2,'WorkflowTaskScheduled',{taskQueue,startToCloseTimeout:'10s',attempt:1}),
  event(3,'WorkflowTaskStarted',{scheduledEventId:'2'}),
  event(4,'WorkflowTaskCompleted',{scheduledEventId:'2',startedEventId:'3'}),
];

test('the replay CLI checks an exported history and reports a nondeterministic one in the same batch',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-replay-history-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const events=goalHistoryFixture();
  const ok=join(root,'active.json'),bad=join(root,'nondeterministic.json');
  writeFileSync(ok,JSON.stringify({events:[...events,
    event(5,'ActivityTaskScheduled',{activityId:'1',activityType:{name:'readGoalPlan'},
      taskQueue:{name:'fixture'},workflowTaskCompletedEventId:'4'}),
  ]}));
  writeFileSync(bad,JSON.stringify({events:[...events,
    event(5,'WorkflowExecutionCompleted',{workflowTaskCompletedEventId:'4'}),
  ]}));
  const command=fileURLToPath(new URL('../scripts/replay-history.mjs',import.meta.url));
  const replay=(...paths:string[])=>spawnSync(process.execPath,[command,...paths],{encoding:'utf8',windowsHide:true,timeout:30_000});
  const passed=replay(ok);
  assert.equal(passed.status,0,passed.stderr);
  assert.match(passed.stdout,/active\.json.*goalWorkflow.*5 events.*replay ok/);
  const mixed=replay(bad,ok);
  assert.equal(mixed.status,1,mixed.stderr);
  assert.match(mixed.stderr,/nondeterministic\.json.*goalWorkflow.*5 events.*nondetermin/i);
  assert.match(mixed.stdout,/active\.json.*goalWorkflow.*5 events.*replay ok/);
});

test('the legacy goal history fixture replays through delivery and a final review without the patch marker',async()=>{
  const workerModule='@temporalio/worker';
  const {Worker}=await import(workerModule) as {Worker:{runReplayHistory:(options:unknown,history:unknown,id:string)=>Promise<void>}};
  const workflowId='legacy-goal',events=goalHistoryFixture({path:'goal.json',sha256:'fixture'});
  const append=(type:string,attributes:object)=>{
    const id=events.length+1;
    events.push(event(id,type,attributes));
    return String(id);
  };
  const task=()=>{
    const scheduledEventId=append('WorkflowTaskScheduled',{taskQueue,startToCloseTimeout:'10s',attempt:1});
    const startedEventId=append('WorkflowTaskStarted',{scheduledEventId});
    return append('WorkflowTaskCompleted',{scheduledEventId,startedEventId});
  };
  let activityId=0;
  const activity=(name:string,value:unknown,patchId?:string)=>{
    const workflowTaskCompletedEventId=activityId===0?'4':task();
    if(patchId)append('MarkerRecorded',{markerName:'core_patch',workflowTaskCompletedEventId,
      details:{'patch-data':payloads({id:patchId,deprecated:false})}});
    const scheduledEventId=append('ActivityTaskScheduled',{activityId:String(++activityId),activityType:{name},taskQueue,workflowTaskCompletedEventId});
    const startedEventId=append('ActivityTaskStarted',{scheduledEventId,attempt:1});
    append('ActivityTaskCompleted',{scheduledEventId,startedEventId,...(value===undefined?{}:{result:payloads(value)})});
  };
  const child=(suffix:string,value:object)=>{
    const workflowType={name:'invocationProof'},workflowExecution={workflowId:`${workflowId}/${suffix}`,runId};
    const initiatedEventId=append('StartChildWorkflowExecutionInitiated',{workflowId:workflowExecution.workflowId,workflowType,taskQueue,workflowTaskCompletedEventId:task()});
    const startedEventId=append('ChildWorkflowExecutionStarted',{initiatedEventId,workflowExecution,workflowType});
    append('ChildWorkflowExecutionCompleted',{initiatedEventId,startedEventId,workflowExecution,workflowType,result:payloads(value)});
  };
  const keys=['export','archive'],candidate='a'.repeat(40),base='b'.repeat(40);
  const spec=(directory:string)=>({id:directory,cwd:'fixture',directory,executable:'node',args:[]});
  activity('readGoalPlan',keys.map(key=>({key,effect:'change',dependencies:[]})));
  activity('readGoalConcurrency',1);
  for(const key of keys){
    activity('acquireGoalSlot',true,key===keys[0]?'fifo-goal-slot-admission':undefined);
    activity('prepareGoalOutcome',[spec(key),[]]);
    child('outcome/'+key,{state:'completed',directory:key,exitCode:0,
      verification:{pass:true,candidate,base,directory:key},delivery:{status:'delivered',commit:candidate,base,policyHash:'fixture'}});
    activity('releaseGoalSlot',undefined);
  }
  activity('prepareAggregateGoalReview',{invocation:spec('verifier'),candidate,target:candidate,fingerprint:'fixture'});
  child('aggregate-verifier',{state:'completed',exitCode:0,directory:'verifier'});
  const aggregate={candidate,fingerprint:'fixture',directory:'verifier',pass:false,repairable:false,evidence:[],
    findings:['Aggregate review needs a matching candidate and independent goal evidence']};
  activity('readAggregateGoalReview',aggregate);
  append('WorkflowExecutionCompleted',{workflowTaskCompletedEventId:task(),result:payloads({
    outcomes:keys.map(key=>({key,workflowId:`${workflowId}/outcome/${key}`,evidenceDirectory:key,status:'Delivered'})),aggregate})});
  await Worker.runReplayHistory({workflowsPath:fileURLToPath(new URL('../experiments/temporal/workflows.ts',import.meta.url))},{events},workflowId);
});
