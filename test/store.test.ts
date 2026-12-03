import './require-harness.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { FactoryStore } from '../src/store.ts';

test('reading a Temporal route survives a concurrent ownership commit', {timeout:10_000}, async t => {
  const directory=mkdtempSync(join(tmpdir(),'hf-store-route-')),repo=join(directory,'repo');
  mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,windowsHide:true,stdio:'ignore'});
  const store=new FactoryStore(join(directory,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  store.registerProject({id:'route',repo,target:'main',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const writer=new Worker(`
    const {parentPort,workerData}=require('node:worker_threads');
    const {DatabaseSync}=require('node:sqlite');
    const ownership=new DatabaseSync(workerData);
    ownership.exec('BEGIN EXCLUSIVE');
    parentPort.postMessage('locked');
    setTimeout(()=>{ownership.exec('COMMIT');ownership.close();},1000);
  `,{eval:true,workerData:join(repo,'.git','herdr-factory-owner.sqlite')});
  const exited=once(writer,'exit');
  const [locked]=await once(writer,'message');
  assert.equal(locked,'locked');
  try{assert.equal(store.temporalRouteForRepository(repo)?.attempt,'fixture');}
  finally{assert.deepEqual(await exited,[0]);}
});

test('an accepted assignment survives closing and reopening the factory', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-store-'));
  const filename = join(directory, 'factory.sqlite');
  const first = new FactoryStore(filename);
  const assignment = first.accept({
    project: 'sample-python',
    outcome: 'Export totals as JSON',
    acceptance: ['A caller receives valid JSON containing the computed total'],
    dependencies: [],
  });
  first.close();

  const reopened = new FactoryStore(filename);
  t.after(() => {
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  });
  assert.deepEqual(reopened.get(assignment.id), assignment);
  assert.equal(assignment.phase, 'Queued');
  assert.equal(reopened.history(assignment.id)[0]?.type, 'accepted');
});

test('a stale session cannot overwrite a newer persisted job revision', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-revision-'));
  const store = new FactoryStore(join(directory, 'factory.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const accepted = store.accept({ project: 'p', outcome: 'deliver', acceptance: ['observed'], dependencies: [] });
  const current = store.update(accepted.id, accepted.revision, 'dispatch-reserved', { phase: 'Working' });
  assert.throws(() => store.update(accepted.id, accepted.revision, 'late-result', { phase: 'Delivered' }), /Stale/);
  assert.deepEqual(store.get(accepted.id), current);
  assert.deepEqual(store.list('p'), [current]);
  assert.deepEqual(store.history(accepted.id).map(event => event.type), ['accepted', 'dispatch-reserved']);
  assert.equal(store.history(accepted.id)[1]?.details.phase, 'Working');
});

test('only one runner can own the store until its live owner releases it', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-owner-'));
  const first = new FactoryStore(join(directory, 'factory.sqlite'));
  const second = new FactoryStore(join(directory, 'factory.sqlite'));
  t.after(() => { first.close(); second.close(); rmSync(directory, { recursive: true, force: true }); });
  const release = first.claimRunner();
  assert.throws(() => second.claimRunner(), /already running/);
  release();
  const releaseSecond = second.claimRunner();
  releaseSecond();
});
