import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadProject} from '../../src/project.ts';
import {scenario,withWorker} from './prod-harness.mjs';

// Production scenarios, continued from prod-scenarios-3.test.mjs.

// #929 (2026-12-17): a superagent scoped to project "compass" with owner authority for it was asked to deal with project "compass-dmf". It
// recommended removing the project and told the owner to widen its scope "on the Superagent page. That's another change only you can make."
// The owner wants parity: what the owner asks the superagent in the chat, it does. Under owner authority it widens its own scope and owner
// authority, discards the waiting request and removes the other project, and the owner sees a notice for each change it made as owner.
test('prod scenario: a superagent scoped to one project removes another project the owner asks about, widening its own scope and owner authority itself',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const otherRepo=join(s.state,'other-repo'),otherConfig=join(otherRepo,'crucible.json');
  mkdirSync(otherRepo,{recursive:true});
  git(otherRepo,'init','-q','-b','main');
  writeFileSync(otherConfig,JSON.stringify({id:'other',repo:'.',target:'main',checks:[{name:'check',executable:process.execPath,args:['-v']}]}));
  git(otherRepo,'add','crucible.json');
  git(otherRepo,'commit','-q','-m','Configure Crucible');
  s.store.registerProject(loadProject(otherConfig));
  // The production setup: the identity listens to one project and holds owner authority for it.
  await s.owner(['superagent','scope',s.name,'--project','sample']);
  await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
  await withWorker(s,async()=>{
    // The other project has a request still waiting for the owner.
    s.replies.push({message:'Which format?',notes:'',ready:false,ownerPending:true});
    await s.owner(['intake',otherConfig,s.request,'--json']);
    const draft=s.store.intakes().find(item=>item.project==='other');
    assert.ok(draft);
    await s.poll();

    // The owner asks the superagent to remove it. Outside its owner authority, the refusal names what the superagent runs itself.
    const refused=await s.run.async(['project','remove','other','--dry-run'],s.name);
    assert.equal(refused.status,1);
    assert.match(refused.stderr,/crucible superagent scope lookout --all-projects --as lookout.*crucible superagent permissions lookout --grant owner --as lookout/s);
    assert.doesNotMatch(refused.stderr,/only you|Superagent page/);
    await s.superagent(['superagent','scope',s.name,'--all-projects']);
    await s.superagent(['superagent','permissions',s.name,'--grant','owner','--project','other']);
    assert.deepEqual(s.queue.superagents.get(s.name).ownerProjects,['sample','other']);

    // The preview names the waiting request and the command that ends it; the superagent runs it, then removes the project.
    const preview=JSON.parse((await s.superagent(['project','remove','other','--dry-run','--json'])).stdout);
    assert.deepEqual(preview.blocking.map(item=>item.end),[`crucible discard ${draft.id}`]);
    await s.superagent(['discard',draft.id]);
    await s.superagent(['project','remove','other','--confirm','other']);
    assert.deepEqual(s.store.projects().map(item=>item.id),['sample']);
    const view=await s.poll();
    assert.ok(!(view.projects??[]).some(item=>item.id==='other'));
    assert.ok(![...view.needsYou,...view.running,...view.drafts,...view.history].some(item=>item.id===draft.id));

    // The owner sees each change the superagent made as owner on the dashboard, and the action log names the identity.
    const notices=s.queue.chatUnreachableLines().join('\n');
    assert.match(notices,/lookout used owner authority: crucible superagent scope lookout --all-projects\./);
    assert.match(notices,/lookout used owner authority: crucible superagent permissions lookout --grant owner --project other\./);
    assert.match(notices,/lookout used owner authority: crucible project remove other\./);
    const log=s.queue.superagents.log(s.name);
    assert.ok(log.some(row=>row.action==='discard'&&row.authority==='owner'));
    assert.ok(log.some(row=>row.action==='project remove'&&row.authority==='owner'&&row.result==='ok'));
  });
});
