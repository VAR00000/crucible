import './require-harness.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { acquireSourceSlot, releaseSourceSlot, type SourceSlot } from '../src/temporal/source-slots.mjs';
import { readParallelism, ticketAdmission } from '../src/runtime/machine-probe.ts';
import { GB } from '../src/runtime/parallelism.ts';
import { goalView, type GoalFacts } from '../src/dashboard/dashboard-model.ts';
import { MachineLeases } from '../src/runtime/machine-leases.ts';

process.env.CRUCIBLE_MACHINE_LEASES='1';

test('by default the machine limit queues tickets in order without creating a lease store', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-machine-slots-')), repo = join(root, 'repo');
  const leaseDirectory = join(root, 'machine-leases');
  const previous = process.env;
  t.after(() => {process.env = previous;});
  process.env = {...previous,CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:leaseDirectory};
  delete process.env.CRUCIBLE_MACHINE_LEASES;
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore', windowsHide: true });
  const project = { id: 'p', repo, target: 'main', checks: [] };
  const machine = { cores: 2, totalMemory: 8 * GB, freeMemory: 4 * GB, cpu: 0.2, at: Date.now() };
  const decisions: number[] = [];
  const admission = (granted: SourceSlot[], queued: number) => {
    const decided = ticketAdmission('auto', { tickets: granted.length, agents: granted.length, local: 0 }, queued, { state: root, project: 'p' }, machine);
    decisions.push(decided.limit);
    return {...decided,held:0};
  };
  const acquire = (owner: string) => acquireSourceSlot(project, undefined, owner, admission,
    { execution: { workflowId: owner, runId: owner, address: '127.0.0.1:7233', namespace: 'default' }, isLive: async () => true });
  assert.equal(await acquire('a'), true);
  assert.equal(await acquire('b'), false, 'two cores run one ticket at a time');
  assert.equal(await acquire('c'), false);
  const record = readParallelism(root, 'p')!;
  assert.equal(record.queued, 2);
  assert.match(record.line, /^Parallelism auto: 1 agent, 0 checks running · 2 queued \(CPU 20%\)$/);
  assert.match(record.limits.reason, /^auto; 2 cores/);
  assert.equal(await acquire('c'), false, 'the queue keeps its order');
  await releaseSourceSlot(project, undefined, 'a');
  assert.equal(await acquire('b'), true);
  assert.ok(decisions.every(limit => limit === 1));
  assert.equal(existsSync(leaseDirectory), false, 'admission must leave the account lease directory absent');
});

test('a ticket held by the machine limit says so instead of "Waiting to start"', () => {
  const facts: GoalFacts = { id: 'g', project: 'p', projectName: 'p', title: 'Two fixes', target: 'main', pending: false, noWork: false, turns: [], tickets: [],
    admitted: true, status: 'RUNNING', startedAt: new Date().toISOString(),
    outcomes: [{ key: 'a', title: 'First', dependencies: [], events: [{ stage: 'Working', directory: 'a/developer', at: new Date().toISOString() }], started: true, repairs: [] },
      { key: 'b', title: 'Second', dependencies: [], events: [], repairs: [], queued: 'machine limit' }] };
  assert.equal(goalView(facts).outcomes[1]!.step, 'Queued: machine limit');
});

test('step-down keeps the first ticket running and the paused ticket claims a recovered slot', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'hf-step-down-'));
  execFileSync('git', ['init', '-b', 'main', repo], {stdio:'ignore',windowsHide:true});
  const project = {id:'sample',repo,target:'main',checks:[]};
  const now=Date.now();
  t.mock.timers.enable({apis:['Date'],now});
  let stepDown:'keep'|'pause'|'resume' = 'pause';
  let paused: {owner:string;at:string}[] = [];
  const acquire = (owner:string) => acquireSourceSlot(project, undefined, owner,
    () => Promise.resolve({limit:1,held:0,stepDown,report:(rows:typeof paused)=>{paused=rows;}}),
    {execution:{workflowId:owner,runId:owner,address:'127.0.0.1:7233',namespace:'default'},isLive:async()=>true});
  assert.equal(await acquire('running'), true,'sustained pressure must leave a ticket able to start');
  stepDown = 'keep';
  assert.equal(await acquire('older'), false);
  assert.equal(await acquire('newest'), false);
  stepDown = 'pause';
  assert.equal(await acquire('older'), false);
  assert.deepEqual(paused.map(row=>row.owner), ['newest']);
  const since = paused[0]!.at;
  assert.equal(await acquire('running'), true);
  await releaseSourceSlot(project,undefined,'running');
  stepDown = 'resume';
  assert.equal(await acquire('older'), false,'the recovering pause reserves this slot');
  assert.equal(await acquire('newest'), false);
  t.mock.timers.setTime(now+60_000);
  assert.equal(await acquire('older'), false);
  assert.equal(paused[0]?.at, since);
  assert.equal(await acquire('newest'), true);
  assert.deepEqual(paused, []);
  await releaseSourceSlot(project,undefined,'newest');
  assert.equal(await acquire('older'), true);
});

test('a ticket paused under sustained pressure resumes once both CPU and memory recover',async t=>{
  const repo=mkdtempSync(join(tmpdir(),'hf-step-down-resume-'));
  execFileSync('git',['init','-b','main',repo],{stdio:'ignore',windowsHide:true});
  const project={id:'resume',repo,target:'main',checks:[],concurrency:2};
  const parallelism={maxParallelTickets:2,stepDownAfterSeconds:1};
  const now=Date.now(),sample={cores:4,totalMemory:16*GB,freeMemory:3*GB,cpu:0.3,at:now};
  t.mock.timers.enable({apis:['Date'],now});
  const clock=(elapsed:number,cpu:number,freeGB:number)=>{
    sample.at=now+elapsed;sample.cpu=cpu;sample.freeMemory=freeGB*GB;
    t.mock.timers.setTime(sample.at);
  };
  const acquire=(owner:string)=>acquireSourceSlot(project,undefined,owner,(granted:SourceSlot[],queued:number)=>({held:0,
    ...ticketAdmission(parallelism,{tickets:granted.length,agents:granted.length,local:0},queued,{state:repo,project:project.id},sample)}),
  {execution:{workflowId:owner,runId:owner,address:'127.0.0.1:7233',namespace:'default'},isLive:async()=>true});
  assert.equal(await acquire('running'),true);
  assert.equal(await acquire('also-running'),true);
  clock(1_000,0.99,1.5);
  assert.equal(await acquire('waiting'),false);
  clock(62_000,0.99,1.5);
  assert.equal(await acquire('waiting'),false);
  const paused=readParallelism(repo,project.id)?.paused;
  assert.deepEqual(paused?.map(row=>row.owner),['waiting']);
  await releaseSourceSlot(project,undefined,'running');
  clock(140_000,0.6,1.5);
  assert.equal(await acquire('waiting'),false,'memory is still under pressure');
  clock(210_000,0.99,2.5);
  assert.equal(await acquire('waiting'),false,'CPU is still under pressure');
  clock(211_000,0.6,2.5);
  assert.equal(await acquire('waiting'),false,'one calm sample cannot unpause a ticket');
  clock(240_000,0.99,2.5);
  assert.equal(await acquire('waiting'),false,'renewed pressure restarts the recovery window');
  clock(241_000,0.6,2.5);
  assert.equal(await acquire('waiting'),false);
  clock(300_999,0.6,2.5);
  assert.equal(await acquire('waiting'),false);
  assert.deepEqual(readParallelism(repo,project.id)?.paused,paused);
  clock(301_000,0.6,2.5);
  assert.equal(await acquire('waiting'),true);
  assert.equal(readParallelism(repo,project.id)?.paused,undefined);
});

test('a ticket cannot commit a new slot during an exclusive lease even with an earlier positive capacity decision', async () => {
  const repo=mkdtempSync(join(tmpdir(),'hf-exclusive-source-'));
  execFileSync('git',['init','-b','main',repo],{stdio:'ignore',windowsHide:true});
  const project={id:'sample',repo,target:'main',checks:[]};
  const table=new MachineLeases();
  let lease:Awaited<ReturnType<MachineLeases['acquire']>>|undefined;
  const acquire=()=>acquireSourceSlot(project,undefined,'sample/outcome',async()=>{
    lease??=await table.acquire({kind:'suite',exclusive:true,waitMs:0});
    return 4;
  },{execution:{workflowId:'sample',runId:'sample',address:'127.0.0.1:7233',namespace:'default'},isLive:async()=>true});
  try{assert.equal(await acquire(),false);}
  finally{if(lease)table.release(lease.id,lease);}
  assert.equal(await acquire(),true);
});

test('with machine leases disabled, queued tickets stay eligible in order under sustained pressure', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-step-down-off-')), repo = join(root, 'repo');
  const previous = process.env;
  t.after(() => {process.env = previous;});
  process.env = {...previous,CRUCIBLE_MACHINE_LEASES:'0',CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:join(root,'machine-leases')};
  execFileSync('git', ['init', '-b', 'main', repo], {stdio:'ignore',windowsHide:true});
  const project = {id:'off',repo,target:'main',checks:[],concurrency:1};
  const parallelism = {maxParallelTickets:1,stepDownAfterSeconds:1};
  const now = Date.now(), sample = {cores:4,totalMemory:16*GB,freeMemory:1.5*GB,cpu:0.99,at:now};
  t.mock.timers.enable({apis:['Date'],now});
  const acquire = (owner:string) => acquireSourceSlot(project,undefined,owner,(granted,queued)=>({held:0,
    ...ticketAdmission(parallelism,{tickets:granted.length,agents:granted.length,local:0},queued,{state:root,project:project.id},sample)}),
  {execution:{workflowId:owner,runId:owner,address:'127.0.0.1:7233',namespace:'default'},isLive:async()=>true});
  assert.equal(await acquire('running'),true);
  assert.equal(await acquire('oldest'),false);
  sample.at += 62_000;
  t.mock.timers.setTime(sample.at);
  assert.equal(await acquire('newest'),false);
  const scheduled = readParallelism(root,project.id);
  assert.equal(scheduled?.limits.mode,'hold');
  assert.equal(scheduled?.paused,undefined);
  await releaseSourceSlot(project,undefined,'running');
  assert.equal(await acquire('newest'),false);
  assert.equal(await acquire('oldest'),true);
  await releaseSourceSlot(project,undefined,'oldest');
  assert.equal(await acquire('newest'),true,'the newest ticket stayed eligible');
});
