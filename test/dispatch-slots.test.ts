import './require-harness.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
// @ts-expect-error The slot store is plain JavaScript.
import { admitDispatch, releaseDispatch } from '../src/temporal/dispatch-slots.mjs';
// @ts-expect-error The activity is plain JavaScript.
import { acquireDispatchSlotWithSample, releaseDispatchSlot } from '../src/temporal/triage-activities.mjs';
import { GB } from '../src/parallelism.ts';
import { RepositoryOwnership } from '../src/repository-ownership.ts';
import { rememberState, repositoryState } from '../src/startup.ts';
import { FactoryStore } from '../src/store.ts';
import { MachineLeases, machineLeasePath } from '../src/machine-leases.ts';
import { checkMachineLeaseAccess } from '../src/machine-lease-access.ts';

test('project reservations and machine leases enforce independent local limits', async t => {
  const root=mkdtempSync(join(tmpdir(),'hf-dispatch-capacity-')),repo=join(root,'repo');
  const previous=process.env;
  process.env={...previous,CRUCIBLE_MACHINE_LEASES:'1',LOCALAPPDATA:root};
  delete process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY;
  t.after(()=>{process.env=previous;});
  checkMachineLeaseAccess(machineLeasePath(),true);
  const configure=(localHeavy:number)=>writeFileSync(join(root,'Crucible-Leases','machine-limits.json'),JSON.stringify({machineLimits:{localHeavy}}));
  configure(4);
  execFileSync('git',['init','-b','main',repo],{stdio:'ignore',windowsHide:true});
  const sample={cores:4,totalMemory:16*GB,freeMemory:10*GB,cpu:0.2,at:Date.now()};
  const start=(owner:string,parallelism:unknown)=>admitDispatch({repo,kind:'local',owner,ticket:'t',sample,parallelism});
  const table=new MachineLeases();
  const outside=await table.acquire({kind:'build',waitMs:0});
  assert.equal((await start('one',{maxLocalJobs:1})).admitted,true,'outside work does not occupy a project slot');
  const check=await table.acquire({kind:'build',work:'local',waitMs:0});
  assert.equal((await start('two',{maxLocalJobs:1})).admitted,false);
  table.release(outside.id,outside);
  configure(1);
  assert.equal((await start('two',{maxLocalJobs:4})).admitted,true,'project has room for a waiting worker');
  await assert.rejects(table.acquire({kind:'build',work:'local',waitMs:0}), /local checks 1\/1/);
  table.release(check.id,check);
  const next=await table.acquire({kind:'build',work:'local',waitMs:0});
  table.release(next.id,next);
});

test('managed dispatch applies project caps from an isolated linked worktree',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-dispatch-worktree-')), repo=join(root,'repo'), cwd=join(root,'work');
  execFileSync('git',['init','-b','main',repo],{stdio:'ignore',windowsHide:true});
  execFileSync('git',['-C',repo,'-c','user.name=Test','-c','user.email=test@example.invalid',
    'commit','--allow-empty','-m','Initial'],{stdio:'ignore',windowsHide:true});
  execFileSync('git',['-C',repo,'worktree','add','--detach',cwd],{stdio:'ignore',windowsHide:true});
  const state=join(root,'state');
  mkdirSync(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject({id:'limited',repo,target:'main',checks:[],parallelism:{maxLocalJobs:1}});}
  finally{store.close();}
  const previous=process.env;
  process.env={...previous,HERDR_TEMPORAL_FACTORY_STATE:state,CRUCIBLE_MACHINE_LEASES:'1'};
  t.after(()=>{process.env=previous;});
  const sample=()=>({cores:4,totalMemory:16*GB,freeMemory:10*GB,cpu:0.2,at:Date.now()});
  const spec={cwd,checkName:'build'};
  assert.equal((await acquireDispatchSlotWithSample(spec,'first','g/outcome/t',false,sample)).admitted,true);
  assert.equal((await acquireDispatchSlotWithSample(spec,'second','g/outcome/t',false,sample)).admitted,false);
  await releaseDispatchSlot(spec,'first');
  assert.equal((await acquireDispatchSlotWithSample(spec,'second','g/outcome/t',false,sample)).admitted,true);
});

test('a ticket probe and its independent review wait for the same project allowance as other turns',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-dispatch-probe-')),repo=join(root,'repo'),state=join(root,'state');
  execFileSync('git',['init','-b','main',repo],{stdio:'ignore',windowsHide:true});
  mkdirSync(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject({id:'limited',repo,target:'main',checks:[],parallelism:{maxAgentsPerTicket:1}});}
  finally{store.close();}
  const previous=process.env;
  process.env={...previous,HERDR_TEMPORAL_FACTORY_STATE:state,CRUCIBLE_MACHINE_LEASES:'1'};
  const workflowId='goal',ticket='goal/outcome/export',sample=()=>({cores:4,totalMemory:16*GB,freeMemory:10*GB,cpu:0.2,at:0});
  const spec={cwd:repo,id:'probe',directory:join(root,'probe')};
  const owner={...spec,id:'existing'},key='existing';
  const calls:string[]=[];
  const competition:boolean[]=[];
  assert.equal((await acquireDispatchSlotWithSample(owner,key,ticket,false,sample)).admitted,true);
  const mocks={
    async acquireDispatchSlot(invocation:typeof spec,slot:string,workflow:string,wait?:boolean,ticketKey?:string){
      calls.push(wait?'wait '+invocation.id:'queue '+invocation.id);
      if(wait)await releaseDispatchSlot(owner,key);
      return acquireDispatchSlotWithSample(invocation,slot,workflow,false,sample,ticketKey);
    },
    releaseDispatchSlot,
    prepareGoalTicketCheck:()=>({target:'commit',acceptance:['Export CSV'],invocation:spec,owner:spec,
      location:{},context:{autoApply:true,rulings:0}}),
    readGoalTicketCheck:()=>({phase:'dispatch',outcome:'partly-done',commit:'commit',
      covered:[{index:0,path:'src.ts',reason:'header exists'}],remaining:['Export CSV']}),
    prepareRulingReview:()=>({invocation:{...spec,id:'review'}}),
    readRulingReview:()=>({cleared:true}),
    async executeInvocation(invocation:typeof spec){
      calls.push('execute '+invocation.id);
      const competing=await acquireDispatchSlotWithSample(owner,key,ticket,false,sample);
      competition.push(competing.admitted);
      return {state:'completed',exitCode:0,directory:invocation.directory};
    },
  };
  const symbol=Symbol.for('fixture ticket probe activities');
  Object.assign(globalThis,{[symbol]:mocks});
  const source=`
    export const proxyActivities=()=>globalThis[Symbol.for('fixture ticket probe activities')];
    export const patched=()=>true, workflowInfo=()=>({workflowId:'goal',taskQueue:'fixture'});
    export const uuid4=()=> 'fixture', isCancellation=()=>false;
    export const CancellationScope={nonCancellable:fn=>fn(), current:()=>({})};
    export class ActivityFailure extends Error {}
    export class TimeoutFailure extends Error {}
  `;
  const hooks=registerHooks({resolve(id,context,next){
    if(id==='@temporalio/workflow'&&/\/(ticket-need-workflow|admission-activity-options)\.ts$/.test(context.parentURL??''))
      return {url:'data:text/javascript;base64,'+Buffer.from(source).toString('base64'),shortCircuit:true};
    return next(id,context);
  }});
  try{
    const {checkGoalTicket}=await import('../src/temporal/ticket-need-workflow.ts');
    const result=await checkGoalTicket({} as Parameters<typeof checkGoalTicket>[0],'export','dispatch',[]);
    assert.deepEqual(calls,['queue probe','wait probe','execute probe','queue review','execute review']);
    assert.deepEqual(competition,[false,false]);
    assert.ok(result.decision,result.check.detail??'Expected the independent review to clear the proposal');
    assert.equal((await acquireDispatchSlotWithSample(owner,key,ticket,false,sample)).admitted,true,'both probe reservations were released');
  }finally{
    hooks.deregister();
    Reflect.deleteProperty(globalThis,symbol);
    process.env=previous;
    rmSync(root,{recursive:true,force:true});
  }
});

// Agent and local-job caps hold at the moment an invocation starts, counting what really runs.
test('dispatch admits agents per ticket and local jobs up to their caps, and a release admits the next', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'hf-dispatch-'));
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore', windowsHide: true });
  const sample = { cores: 4, totalMemory: 16 * GB, freeMemory: 10 * GB, cpu: 0.2, at: Date.now() };
  const admit = (owner: string, kind: 'agent' | 'local', ticket: string, parallelism: unknown = { maxAgentsPerTicket: 1, maxLocalJobs: 1 }) =>
    admitDispatch({ repo, owner, kind, ticket, parallelism, sample });
  assert.equal((await admit('t1/verifier', 'agent', 't1')).admitted, true);
  const second = await admit('t1/pass-2', 'agent', 't1');
  assert.equal(second.admitted, false, 'one agent per ticket');
  assert.match(second.reason, /queued: machine limit/);
  assert.equal((await admit('t2/developer', 'agent', 't2')).admitted, true, 'another ticket has its own agent');
  assert.equal((await admit('t1/check-0', 'local', 't1')).admitted, true, 'a check is a local job, not an agent');
  assert.equal((await admit('t2/check-0', 'local', 't2')).admitted, false, 'one local job on this machine');
  assert.equal((await admit('t1/verifier', 'agent', 't1')).admitted, true, 'a retried admission keeps its slot');
  await releaseDispatch({ repo, owner: 't1/verifier' });
  assert.equal((await admit('t1/pass-2', 'agent', 't1')).admitted, true, 'the release admits the queued pass');
  await releaseDispatch({ repo, owner: 't1/check-0' });
  assert.equal((await admit('t2/check-0', 'local', 't2')).admitted, true);
  // Auto on four cores: two local jobs at most.
  assert.equal((await admit('t3/check-0', 'local', 't3', 'auto')).admitted, true);
  assert.equal((await admit('t4/check-0', 'local', 't4', 'auto')).admitted, false);
});

test('dispatch upgrades a slot-only database without inventing an ownership record', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'hf-dispatch-'));
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore', windowsHide: true });
  using database = new DatabaseSync(join(repo, '.git', 'herdr-factory-owner.sqlite'));
  database.exec('CREATE TABLE dispatch_slots (owner TEXT PRIMARY KEY, kind TEXT NOT NULL, ticket TEXT NOT NULL, at INTEGER NOT NULL)');
  database.prepare('INSERT INTO dispatch_slots VALUES (?, ?, ?, ?)').run('t1/agent', 'agent', 't1', 1);
  const ownership = new RepositoryOwnership(repo);
  assert.equal(ownership.selectedTemporalRoute(repo), undefined);
  const state = mkdtempSync(join(tmpdir(), 'hf-dispatch-state-'));
  const store = new FactoryStore(join(state, 'factory.sqlite'));
  try { store.registerProject({ id: 'legacy-dispatch', repo, target: 'main', checks: [] }); }
  finally { store.close(); }
  await rememberState(repo, state);
  assert.equal(await repositoryState(repo, join(state, 'fallback')), state);
  assert.deepEqual(await admitDispatch({
    repo, owner: 't1/agent', kind: 'agent', ticket: 't1',
    sample: { cores: 4, totalMemory: 16 * GB, freeMemory: 10 * GB, cpu: 0.2, at: Date.now() },
  }), { admitted: true });
  assert.equal(database.prepare('SELECT document FROM ownership').get(), undefined);
  assert.equal(database.prepare('SELECT at FROM dispatch_slots').get()?.at, 1);
});

test('dispatch in separate repositories sees the same exclusive lease and ordinary local load', async t => {
  const previous=process.env;
  process.env={...previous,CRUCIBLE_MACHINE_LEASES:'1'};
  t.after(()=>{process.env=previous;});
  const repos = ['first','second'].map(name=>{
    const repo=mkdtempSync(join(tmpdir(),`hf-dispatch-${name}-`));
    execFileSync('git',['init','-b','main',repo],{stdio:'ignore',windowsHide:true});
    return repo;
  });
  const sample={cores:4,totalMemory:16*GB,freeMemory:10*GB,cpu:0.2,at:Date.now()};
  const tryStart=(repo:string,kind:'agent'|'local')=>admitDispatch({repo,kind,owner:kind+'/work',ticket:'work',sample,parallelism:{maxLocalJobs:1}});
  const table=new MachineLeases();
  const suite=await table.acquire({kind:'suite',exclusive:true,waitMs:0});
  try{
    for(const repo of repos)for(const kind of ['agent','local'] as const){
      const decision=await tryStart(repo,kind);
      assert.equal(decision.admitted,kind==='agent');
      if(kind==='local')assert.match(decision.reason,/exclusive machine lease/);
    }
  }finally{table.release(suite.id,suite);}
  const build=await table.acquire({kind:'build',waitMs:0});
  try{
    for(const repo of repos)assert.equal((await tryStart(repo,'local')).admitted,true);
    assert.equal((await tryStart(repos[0]!,'agent')).admitted,true);
  }finally{table.release(build.id,build);}
  assert.equal((await tryStart(repos[1]!,'local')).admitted,true);
});
