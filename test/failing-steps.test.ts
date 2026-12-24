import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {failingSteps} from '../src/work/failing-steps.ts';
import {failingSamples} from '../src/dashboard/dashboard-stall-data.ts';

const now=Date.UTC(2026,0,15,12);
const time=(minutesAgo:number)=>({seconds:(now-minutesAgo*60_000)/1000,nanos:0});
type Raw=Parameters<typeof failingSteps>[2];
const read=(activity:object,task?:object)=>failingSteps('goal/outcome/first','run',{pendingActivities:[{activityId:'7',activityType:{name:'prepareResume'},...activity}],
  ...(task?{pendingWorkflowTask:task}:{})} as unknown as Raw,now);
const failure=(message:string,category=0)=>({message:'Activity task failed',cause:{message},applicationFailureInfo:{category}});

test('a step that failed ten times in a row is named with its ticket, its count and its last failure (#1171)',()=>{
  assert.deepEqual(read({state:1,attempt:11,lastFailure:failure('ENOTDIR:\n not a directory'),lastAttemptCompleteTime:time(1)}),
    [{id:'run/7',outcome:'first',step:'Resuming an agent',kind:'failing',attempts:10,since:new Date(now-60_000).toISOString(),detail:'ENOTDIR: not a directory'}]);
  assert.equal(read({state:2,attempt:12,lastFailure:failure('x'),lastStartedTime:time(1)}).length,1,'the next try has just begun');
});

test('a normal wait, a passing failure and a long run after restarts are no failing step',()=>{
  assert.deepEqual(read({state:2,attempt:400,lastFailure:failure('Waiting for admission',1),lastStartedTime:time(1)}),[],'the wait for a free slot');
  assert.deepEqual(read({state:1,attempt:10,lastFailure:failure('x')}),[],'its tenth try still runs or waits, and ends a launch by itself');
  assert.deepEqual(read({state:2,attempt:12,lastFailure:failure('worker restarted'),lastStartedTime:time(30)}),[],'it runs again since half an hour');
  for(const lost of [{message:'activity Heartbeat timeout',timeoutFailureInfo:{timeoutType:4}},{message:'Worker is shutting down',applicationFailureInfo:{type:'WorkerShutdown'}}]){
    const steps=read({state:1,attempt:40,lastFailure:lost,lastAttemptCompleteTime:time(1),scheduledTime:time(1)});
    assert.deepEqual(failingSamples(steps).map(({since})=>since),[undefined],'the worker is away: no new notice, and an open one stays');
    assert.deepEqual(failingSamples(steps,now-30_000).map(({since})=>since),[undefined],'the worker came back');
    assert.ok(failingSamples(steps,now-60*60_000)[0]?.since,'the worker is up all the time, and the step still ends like that');
  }
  const [slot]=failingSamples(read({state:1,activityType:{name:'acquireDispatchSlot'},attempt:47,lastFailure:failure('UNAVAILABLE'),lastAttemptCompleteTime:time(0)}));
  assert.equal(slot?.waitsFor,'Its last try failed. Crucible keeps trying.','its tries before were turns of a normal wait');
  assert.deepEqual(read({state:2,attempt:1,scheduledTime:time(90),lastStartedTime:time(90)}),[]);
});

test('a paused step, a step nobody takes and a failing workflow are told too',()=>{
  const [paused]=read({state:4,attempt:2,lastFailure:failure('x'),pauseInfo:{pauseTime:time(3),manual:{reason:'Install a mapping, then unpause.'}}});
  assert.deepEqual([paused?.kind,paused?.detail,paused?.since],['paused','Install a mapping, then unpause.',new Date(now-180_000).toISOString()]);
  const [unclaimed]=read({state:1,attempt:1,scheduledTime:time(40)});
  assert.equal(unclaimed?.kind,'unclaimed');
  assert.equal(read({state:1,attempt:3,lastFailure:failure('x'),scheduledTime:time(40)})[0]?.kind,'unclaimed','its worker went away while it ran');
  assert.equal(failingSamples([unclaimed!])[0]?.since,undefined,'a stopped worker has its own warning, and an open notice stays');
  const [sample]=failingSamples([unclaimed!],now-5*60_000);
  assert.deepEqual([sample?.case,sample?.since],['resource',new Date(now-5*60_000).toISOString()],'counted from when the worker was up');
  assert.deepEqual(read({state:2},{attempt:6,originalScheduledTime:time(2)}).map(({id,kind,attempts})=>[id,kind,attempts]),[['run/workflow','failing',5]]);
  assert.deepEqual(read({state:2},{state:1,attempt:1,originalScheduledTime:time(40)}).map(({kind})=>kind),['unclaimed']);
  assert.deepEqual(read({state:2},{attempt:2,originalScheduledTime:time(2)}),[]);
});
