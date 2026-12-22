import './require-harness.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
// @ts-expect-error The slot store is plain JavaScript.
import { admitDispatch, dispatchKind, releaseDispatch } from '../src/temporal/dispatch-slots.mjs';
// @ts-expect-error The dispatch activity is plain JavaScript.
import { releaseDispatchSlot } from '../src/temporal/triage-activities.mjs';
import { GB } from '../src/runtime/parallelism.ts';
import { remoteWriterFallbackFile } from '../src/agents/remote-writer.ts';
import { RepositoryOwnership } from '../src/state/repository-ownership.ts';
import { rememberState, repositoryState } from '../src/project/startup.ts';
import { FactoryStore } from '../src/store.ts';
import { MachineLeases } from '../src/runtime/machine-leases.ts';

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

test('remote fallback releases its dispatch slot even when SQLite is busy', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'hf-dispatch-fallback-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore', windowsHide: true });
  const slot = { repo, owner: 't1/developer', ticket: 't1', kind: 'remote', maxRemote: 1 };
  assert.equal((await admitDispatch(slot)).admitted, true);
  writeFileSync(join(repo, remoteWriterFallbackFile), JSON.stringify('Remote setup failed'));

  const release = () => releaseDispatchSlot({ cwd: repo, directory: repo, agent: { role: 'developer' }, remoteWriter: {} }, slot.owner);
  using blocker = new DatabaseSync(join(repo, '.git', 'herdr-factory-owner.sqlite'));
  blocker.exec('BEGIN IMMEDIATE');
  try {
    await assert.rejects(release, { errcode: 5 }, 'the activity must fail so Temporal retries release before local admission');
  } finally {
    blocker.exec('ROLLBACK');
  }
  await release();
  assert.equal(await dispatchKind(repo, slot.owner), undefined);
  const sample = { cores: 4, totalMemory: 16 * GB, freeMemory: 10 * GB, cpu: 0.2, at: Date.now() };
  assert.equal((await admitDispatch({ ...slot, kind: 'agent', sample })).admitted, true);
  assert.equal(await dispatchKind(repo, slot.owner), 'agent');
  assert.equal((await admitDispatch({ ...slot, owner: 't2/developer', ticket: 't2' })).admitted, true);
});

// A delivery holds this lock across awaits in the same worker process, so a waiter that blocks the event loop keeps the
// holder from ever releasing it (#1010).
test('a dispatch waiting for the repository lock lets its holder in the same process finish', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'hf-dispatch-lock-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore', windowsHide: true });
  const sample = { cores: 4, totalMemory: 16 * GB, freeMemory: 10 * GB, cpu: 0.2, at: Date.now() };
  const slot = { repo, owner: 't1/developer', ticket: 't1', kind: 'agent', sample };
  await releaseDispatch(slot);
  using holder = new DatabaseSync(join(repo, '.git', 'herdr-factory-owner.sqlite'));
  const whileHeld = async (work: () => Promise<any>) => {
    holder.exec('BEGIN IMMEDIATE');
    const release = setTimeout(() => holder.exec('COMMIT'), 200);
    try { return await work(); }
    finally { clearTimeout(release); if (holder.isTransaction) holder.exec('ROLLBACK'); }
  };
  assert.equal((await whileHeld(() => admitDispatch(slot))).admitted, true);
  assert.equal(await dispatchKind(repo, slot.owner), 'agent');
  await whileHeld(() => releaseDispatch(slot));
  assert.equal(await dispatchKind(repo, slot.owner), undefined);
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
      assert.equal(decision.admitted,false);
      assert.match(decision.reason,/exclusive machine lease/);
    }
  }finally{table.release(suite.id,suite);}
  const build=await table.acquire({kind:'build',waitMs:0});
  try{
    for(const repo of repos)assert.equal((await tryStart(repo,'local')).admitted,false);
    assert.equal((await tryStart(repos[0]!,'agent')).admitted,true);
  }finally{table.release(build.id,build);}
  assert.equal((await tryStart(repos[1]!,'local')).admitted,true);
});

test('linked worktrees retain project caps and busy reservations never grant or silently release',async t=>{
  const root=mkdtempSync(join(tmpdir(),'dispatch-cap-')),repo=join(root,'repo'),work=join(root,'external');
  const previous=process.env;
  process.env={...previous,HERDR_TEMPORAL_FACTORY_STATE:root,CRUCIBLE_MACHINE_LEASES:'0'};
  t.after(()=>{process.env=previous;rmSync(root,{recursive:true,force:true});});
  const git=(...args:string[])=>execFileSync('git',args,{stdio:'ignore'});
  git('init','-b','main',repo);
  git('-C',repo,'-c','user.name=Test','-c','user.email=test@example.test','commit','--allow-empty','-m','base');
  git('-C',repo,'worktree','add','--detach',work,'HEAD');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[],parallelism:{maxAgentsPerTicket:1,maxLocalJobs:1}});
  store.close();
  // @ts-expect-error Activity module is JS.
  const {acquireDispatchSlotWithSample:acquire,releaseDispatchSlot:release}=await import('../src/temporal/triage-activities.mjs');
  const sample=()=>({cores:8,totalMemory:16*GB,freeMemory:9*GB,cpu:0.1,at:Date.now()});
  for(const spec of [{cwd:work},{cwd:work,checkName:'unit'}]){
    const request=(id:string)=>acquire(spec,'ticket/'+id,'ticket',false,sample);
    assert.ok((await request('a')).admitted);
    assert.equal((await request('b')).admitted,false);
    if(!spec.checkName){
      using db=new DatabaseSync(join(repo,'.git','herdr-factory-owner.sqlite'));
      db.exec('BEGIN IMMEDIATE');
      try{
        assert.equal((await request('b')).admitted,false);
        await assert.rejects(release(spec,'ticket/a'));
      }finally{db.exec('ROLLBACK');}
    }
    await release(spec,'ticket/a');
    assert.ok((await request('b')).admitted);
    await release(spec,'ticket/b');
  }
});

test('projects sharing a repository admit under the tightest of their caps',async t=>{
  const root=mkdtempSync(join(tmpdir(),'dispatch-shared-')),repo=join(root,'repo');
  const previous=process.env;
  process.env={...previous,HERDR_TEMPORAL_FACTORY_STATE:root,CRUCIBLE_MACHINE_LEASES:'0'};
  t.after(()=>{process.env=previous;rmSync(root,{recursive:true,force:true});});
  execFileSync('git',['init','-b','main',repo],{stdio:'ignore'});
  execFileSync('git',['-C',repo,'-c','user.name=Test','-c','user.email=test@example.test','commit','--allow-empty','-m','base'],{stdio:'ignore'});
  const store=new FactoryStore(join(root,'factory.sqlite'));
  // A new target needs a new project identity, so one repository can carry several projects.
  store.registerProject({id:'main',repo,target:'main',checks:[],parallelism:'auto'});
  store.registerProject({id:'release',repo,target:'release',checks:[],parallelism:{maxAgentsPerTicket:3,maxLocalJobs:1}});
  store.registerProject({id:'moved',repo:join(root,'gone'),target:'main',checks:[]});
  store.close();
  // @ts-expect-error Activity module is JS.
  const {acquireDispatchSlotWithSample:acquire,releaseDispatchSlot:release,strictestParallelism}=await import('../src/temporal/triage-activities.mjs');
  assert.deepEqual(strictestParallelism(['auto',{maxLocalJobs:2,maxAgentsPerTicket:4},{maxLocalJobs:1}]),{maxLocalJobs:1,maxAgentsPerTicket:4});
  assert.equal(strictestParallelism(['auto',undefined]),'auto');
  assert.equal(strictestParallelism([]),undefined);
  const sample=()=>({cores:8,totalMemory:16*GB,freeMemory:9*GB,cpu:0.1,at:Date.now()});
  const spec={cwd:repo,checkName:'unit'};
  assert.ok((await acquire(spec,'ticket/a','ticket',false,sample)).admitted);
  assert.equal((await acquire(spec,'ticket/b','ticket',false,sample)).admitted,false,'the release project caps local jobs at one');
  await release(spec,'ticket/a');
  assert.ok((await acquire(spec,'ticket/b','ticket',false,sample)).admitted);
  await release(spec,'ticket/b');
});
