import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {hashSuperagentToken,superagentDefaults} from '../../src/superagent-queue.ts';
import {watchObservation} from '../../src/watch-events.ts';
import {scenario,withWorker} from './prod-harness.mjs';

// Production scenarios, continued from prod-scenarios-5.test.mjs.

// Public #84 (2026-12-17, Windows, canary 1.4.2-canary.20261217.2): an identity scoped to its own project with owner authority for it
// needed to pause another identity. That took owner authority for all projects, which meant widening its listening scope too, and
// raised notices. To undo it, it ran `superagent permissions <self> --revoke owner --as <self>`, which removed owner authority for
// every project, its own included, and left a notice it could no longer close: only the owner could repair it.
test('prod scenario: a scoped identity pauses another identity, narrows back without losing its own project, and closes its own notices',{timeout:300_000},async t=>{
  const s=await scenario(t);
  s.store.registerProject({...s.store.project('sample'),id:'other'});
  // The owner set the identity up as in the report: listening to its project, owner authority for it.
  await s.owner(['superagent','scope',s.name,'--project','sample']);
  await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
  s.queue.installSuperagent({name:'scout',tool:'claude',credential:randomUUID(),tokenHash:hashSuperagentToken('sa_'+randomBytes(32).toString('base64url')),...superagentDefaults});
  const as=args=>s.run.async(args,s.name);
  const refused=async(args,reason)=>{const result=await as(args);assert.equal(result.status,1,args.join(' ')+'\n'+result.stdout);assert.match(result.stderr,reason);};
  const owned=()=>s.queue.superagents.get(s.name).ownerProjects??[];

  // The refusal names who may run it and the identity's own route, with no scope change.
  await refused(['superagent','pause','scout'],/Who may run crucible superagent pause --as: permission `manage`; owner authority for all projects/);
  await s.superagent(['superagent','permissions',s.name,'--grant','owner']);
  const registration=()=>s.queue.list().find(item=>item.name===s.name);
  assert.equal(registration().project,'sample','owner authority never widens the listening scope');
  await s.superagent(['superagent','pause','scout']);
  assert.equal(s.queue.superagents.paused('scout'),true);

  // The reported revoke no longer removes everything: it must name what it revokes.
  await refused(['superagent','permissions',s.name,'--revoke','owner'],/--project "\*" for all projects.*without --project a revoke would remove all of it/s);
  assert.deepEqual(owned(),['sample','*']);
  const narrowed=await s.superagent(['superagent','permissions',s.name,'--revoke','owner','--project','*']);
  assert.match(narrowed.stdout,/owner for sample/);
  assert.deepEqual(owned(),['sample']);
  assert.deepEqual(JSON.parse((await s.superagent(['superagent','list','--json'])).stdout)[0].ownerProjects,['sample']);
  // Its last owner authority goes only with --confirm.
  await refused(['superagent','permissions',s.name,'--revoke','owner','--project','sample'],/last owner authority.*--confirm lookout/s);
  assert.deepEqual(owned(),['sample']);

  // The owner's dashboard shows a notice for each change, as the dashboard's watcher observes them (dashboard.ts advanceWatch); the identity
  // closes the ones its own actions raised after narrowing back, with the owner authority it kept.
  const observe=async()=>{
    const view=await s.data.refresh();
    s.queue.observe(watchObservation({...view,banners:[...view.banners,...s.queue.chatUnreachableLines()]}));
  };
  await withWorker(s,async()=>{
    await observe();
    const notices=s.queue.superagents.selfApprovalNotices().filter(line=>/Superagent lookout used owner authority/.test(line));
    assert.ok(notices.length>=2,notices.join('\n'));
    const ids=s.queue.superagents.snapshot().events.filter(item=>item.event.kind==='banner'&&notices.includes(item.event.detail)&&item.status!=='handled').map(item=>item.event.id);
    assert.equal(ids.length,notices.length);
    for(const id of ids)await s.superagent(['notify','handled',id,'--reason','Narrowed back after pausing scout.']);
    assert.deepEqual(s.queue.superagents.selfApprovalNotices().filter(line=>/Superagent lookout/.test(line)),[]);
    await observe();
    assert.ok(!s.queue.superagents.snapshot().events.some(item=>item.event.kind==='banner'&&/Superagent lookout used owner authority/.test(item.event.detail??'')&&item.status!=='handled'));
  });
});
