import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/process-identity.ts';
import {openProjectOrchestrator,orchestratorButton,prerequisiteStatus,missingFor,type Herdr} from '../src/dashboard-orchestrator.ts';

test('the Open Orchestrator button shows a running one, explains a missing prerequisite, or opens one',()=>{
  assert.deepEqual(orchestratorButton('t7',['Docker is not running']),{state:'show',terminal:'t7'},'a running Orchestrator is always shown');
  assert.deepEqual(orchestratorButton(undefined,['The claude CLI is not signed in; run claude auth login.']),
    {state:'blocked',reason:'The claude CLI is not signed in; run claude auth login.'});
  assert.deepEqual(orchestratorButton(undefined,[]),{state:'open'});
});

/** A fake Herdr App and Core that records every call. */
function fakeHerdr(live:Set<string>,windowOpen=true){
  const calls:{command:string;args?:Record<string,unknown>}[] = [];
  let open = windowOpen;
  const herdr:Herdr = {
    async app(command,args) {
      calls.push({command,args});
      if (command==='status') {if (!open) throw Error('the window did not answer');return {focused_pane:'p1'};}
      if (command==='ls') return {spaces:[{tabs:[{terminals:[{pane:'p9',terminal:'t9'}]}]}]};
      return {ok:true};
    },
    async live(terminal) {return live.has(terminal);},
    async openWindow() {calls.push({command:'open-window'});open = true;},
  };
  return {herdr,calls};
}

test('opening the Orchestrator shows the running one, starts one in a new space only once, and stops on a missing prerequisite',async()=>{
  const root = mkdtempSync(join(tmpdir(),'hf-dashboard-orchestrator-')), repo = join(root,'testbed');
  mkdirSync(repo);
  const store = new FactoryStore(join(root,'factory.sqlite'));
  try {
    store.registerProject({id:'testbed',repo,target:'main',checks:[]});
    store.registerProject({id:'other',repo:join(root,'other'),target:'main',checks:[]});
    const intake = store.createIntake('testbed','hello');
    store.updateIntake(intake.id,intake.revision,{native:{session:'s',owner:{terminal:'t9',token:'k',pid:process.pid,identity:processIdentity(process.pid)!}} as never});
    store.close();

    const running = fakeHerdr(new Set(['t9']));
    const shown = await openProjectOrchestrator(root,'testbed',running.herdr,async()=>[]);
    assert.equal(shown.ok,true);
    assert.match(shown.message,/shown in Herdr/);
    assert.deepEqual(running.calls.map(call=>call.command),['status','ls','pane.focus']);
    assert.deepEqual(running.calls.at(-1)!.args,{pane:'p9'},'the existing pane is focused, nothing new starts');

    const closed = fakeHerdr(new Set(),false);
    const started = await openProjectOrchestrator(root,'other',closed.herdr,async()=>[]);
    assert.equal(started.started,true);
    assert.ok(closed.calls.some(call=>call.command==='open-window'),'the Herdr window opens when it was closed');
    const space = closed.calls.find(call=>call.command==='space.new')!;
    assert.equal(space.args!.name,'other');
    assert.equal(space.args!.folder,join(root,'other'));
    assert.deepEqual((space.args!.argv as string[]).slice(-4),['chat','--native','--state',root]);
    const again = await openProjectOrchestrator(root,'other',closed.herdr,async()=>[]);
    assert.match(again.message,/starting/);
    assert.equal(closed.calls.filter(call=>call.command==='space.new').length,1,'a second click never starts a second Orchestrator');

    const blocked = fakeHerdr(new Set());
    const store2 = new FactoryStore(join(root,'factory.sqlite'));
    store2.registerProject({id:'third',repo:join(root,'third'),target:'main',checks:[]});store2.close();
    const refused = await openProjectOrchestrator(root,'third',blocked.herdr,async()=>['Docker is not running; start Docker Desktop.']);
    assert.deepEqual([refused.ok,refused.message],[false,'Docker is not running; start Docker Desktop.']);
    assert.equal(blocked.calls.length,0,'nothing in Herdr changes when a prerequisite is missing');
    assert.match((await openProjectOrchestrator(root,'nope',blocked.herdr,async()=>[])).message,/registered project/);
    const store3 = new FactoryStore(join(root,'factory.sqlite'));
    store3.registerProject({id:'single',repo:join(root,'single'),target:'main',checks:[],concurrency:1});store3.close();
    const single = await openProjectOrchestrator(root,'single',blocked.herdr,async()=>[]);
    assert.deepEqual([single.ok,blocked.calls.length],[false,0]);
    assert.match(single.message,/concurrency in its project file\); an interactive Orchestrator needs 2/,'the CLI rule is told before anything starts');
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('dashboard polls share a pending prerequisite check and launch waits for the actual result',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-prerequisite-status-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'unavailable.json');
  assert.deepEqual(prerequisiteStatus(file),['Checking Orchestrator prerequisites.']);
  const pending=missingFor(file);
  assert.equal(missingFor(file),pending);
  const completed=await pending;
  assert.ok(completed.length);
  assert.deepEqual(prerequisiteStatus(file),completed);
  assert.notDeepEqual(completed,['Checking Orchestrator prerequisites.']);
  const now=Date.now;
  try{
    Date.now=()=>now()+61_000;
    const refreshed=missingFor(file);
    assert.notEqual(refreshed,pending,'a stale result starts a new check');
    assert.deepEqual(prerequisiteStatus(file),completed,'the button keeps the last result while the recheck runs');
    await refreshed;
  }finally{Date.now=now;}
});

// #843: a crashed or timed-out probe is not cached for a minute, and an explicit launch rechecks it at once.
test('a failed prerequisite probe is rechecked soon, and at once for an explicit launch',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-prerequisite-failure-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'broken.json');
  writeFileSync(file,'{not json');
  const first=missingFor(file);
  const failed=await first;
  assert.deepEqual(failed,['Could not check Orchestrator prerequisites. Run crucible doctor.']);
  assert.equal(missingFor(file),first,'polls within a few seconds share the failed result');
  const launch=missingFor(file,true);
  assert.notEqual(launch,first,'an explicit launch does not wait on a failed result');
  await launch;
  const now=Date.now;
  try{
    Date.now=()=>now()+6_000;
    assert.equal(missingFor(file),launch,'a second failure backs off to 10 s');
    Date.now=()=>now()+11_000;
    const later=missingFor(file);
    assert.notEqual(later,launch,'a failed result is rechecked after seconds, not a minute');
    await later;
  }finally{Date.now=now;}
});
