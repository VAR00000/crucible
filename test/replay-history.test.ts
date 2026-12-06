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
const goalHistoryFixture=()=>[
  event(1,'WorkflowExecutionStarted',{workflowType:{name:'goalWorkflow'},taskQueue,
    originalExecutionRunId:runId,firstExecutionRunId:runId,workflowTaskTimeout:'10s',attempt:1}),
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
