import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {hashSuperagentToken} from '../src/superagent-queue.ts';
import {cliDouble,fixture,fixtureGit,limits} from './superagent-fixture.ts';
import {requireHookFixtureRoot} from './watch-fixtures.ts';

// #929: a superagent with owner authority does what the owner can, when the owner asks it in the chat.
function setup(t:Parameters<typeof fixture>[0]){
  const {state,queue}=fixture(t,requireHookFixtureRoot()),token='sa_'+randomBytes(32).toString('base64url');
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  for(const id of ['sample','other'])store.registerProject({id,repo,target:'main',checks:[]});
  store.close();
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  queue.installSuperagent({name:'scout',tool:'claude',credential:randomUUID(),tokenHash:hashSuperagentToken('sa_'+randomBytes(32).toString('base64url')),...limits});
  // The production case: an identity scoped to one project, with owner authority for that project only.
  queue.changeSuperagentScope('lookout',{project:'sample'});
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  const run=cliDouble(state,{},token,queue.state);
  const projects=()=>{const open=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});try{return open.projects().map(item=>item.id);}finally{open.close();}};
  const ok=(args:string[])=>{const result=run(args,'lookout');assert.equal(result.status,0,args.join(' ')+'\n'+result.stderr);return result;};
  const refused=(args:string[],reason:RegExp)=>{const result=run(args,'lookout');assert.equal(result.status,1,args.join(' ')+'\n'+result.stdout);assert.match(result.stderr,reason);return result;};
  return {state,queue,run,projects,ok,refused};
}

test('a superagent with owner authority for one project widens its own scope and owner authority itself, then removes another project (#929)',async t=>{
  const {queue,projects,ok,refused}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  // Outside its owner authority the refusal names the commands the identity runs itself, not a dashboard step for the owner.
  refused(['project','remove','other','--dry-run'],/lookout holds owner authority for sample only.*crucible superagent scope lookout --all-projects --as lookout.*--grant owner --as lookout/s);
  // Owner authority must stay inside the scope, and the refusal says how to widen the scope first.
  refused(['superagent','permissions','lookout','--grant','owner','--project','other'],/stay inside this superagent’s scope.*crucible superagent scope lookout --all-projects/s);
  ok(['superagent','scope','lookout','--all-projects']);
  assert.equal(queue.list().find(item=>item.name==='lookout')!.project,undefined);
  // Owner authority for named projects changes owner authority on its own; global permissions such as manage keep the #67 rule.
  refused(['superagent','permissions','lookout','--grant','owner,manage','--project','other'],/Change owner authority on its own/);
  assert.ok(!queue.superagents.get('lookout').permissions.includes('manage'));
  assert.ok(queue.superagents.log('lookout').some(row=>row.action==='superagent scope'&&row.reason==='Project sample'),'the log names the authority it holds');
  ok(['superagent','permissions','lookout','--grant','owner','--project','other']);
  assert.deepEqual(queue.superagents.get('lookout').ownerProjects,['sample','other']);
  // Its owner authority now covers the other project: it previews and removes it, as the owner would.
  ok(['project','remove','other','--dry-run']);
  ok(['project','remove','other','--confirm','other']);
  assert.deepEqual(projects(),['sample']);
  // Every change is on the record under its name, and the owner sees a notice for each until marked handled.
  const notices=queue.superagents.selfApprovalNotices().join('\n');
  assert.match(notices,/lookout used owner authority: crucible superagent scope lookout --all-projects\./);
  assert.match(notices,/lookout used owner authority: crucible superagent permissions lookout --grant owner --project other\./);
  assert.match(notices,/lookout used owner authority: crucible project remove other\./);
  const log=queue.superagents.log('lookout');
  assert.ok(log.filter(row=>row.action==='act as owner').every(row=>row.authority==='owner'&&row.result==='ok'));
});

test('with owner authority for all projects a superagent changes other identities, grants owner authority and removes identities (#929)',async t=>{
  const {queue,run,ok,refused}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  // Another identity's settings need owner authority for all projects.
  refused(['superagent','permissions','scout','--grant','recheck'],/Missing permission 'owner' for all projects: another identity's settings need it/);
  refused(['superagent','scope','scout','--project','sample'],/another identity's settings need it/);
  refused(['superagent','remove','scout'],/Missing permission 'owner' for all projects/);
  ok(['superagent','scope','lookout','--all-projects']);
  ok(['superagent','permissions','lookout','--grant','owner']);
  assert.ok(queue.superagents.get('lookout').ownerProjects!.includes('*'));
  // Owner authority for all projects is the owner's: other identities' permissions, owner authority, scope, limits and removal.
  ok(['superagent','permissions','scout','--grant','recheck,owner']);
  assert.ok(queue.superagents.get('scout').permissions.includes('recheck'));
  assert.deepEqual(queue.superagents.get('scout').ownerProjects,['*']);
  ok(['superagent','permissions','scout','--revoke','owner']);
  assert.deepEqual(queue.superagents.get('scout').ownerProjects??[],[]);
  ok(['superagent','scope','scout','--project','sample']);
  assert.equal(queue.list().find(item=>item.name==='scout')!.project,'sample');
  ok(['superagent','pause','scout']);
  ok(['superagent','resume','scout']);
  ok(['superagent','remove','scout']);
  assert.equal(queue.superagents.isSuperagent('scout'),false);
  // It can also give up its own owner authority.
  ok(['superagent','permissions','lookout','--revoke','owner']);
  assert.deepEqual(queue.superagents.get('lookout').ownerProjects??[],[]);
  refused(['superagent','permissions','lookout','--grant','owner'],/Missing permission 'owner'/);
  const notices=queue.superagents.selfApprovalNotices().join('\n');
  assert.match(notices,/crucible superagent permissions scout --grant recheck,owner/);
  assert.match(notices,/crucible superagent remove scout/);
  assert.match(notices,/crucible superagent permissions lookout --revoke owner/);
  // The owner's own terminal (no --as) is unchanged.
  assert.equal(run(['superagent','permissions','lookout','--grant','owner']).status,0,'the owner\'s own terminal');
  // A listing changes nothing and leaves no notice.
  const before=queue.superagents.selfApprovalNotices().length;
  ok(['superagent','permissions','lookout']);
  assert.equal(queue.superagents.selfApprovalNotices().length,before);
});

test('installation-wide pause, resume and stop-only run under --as only with owner authority for all projects (#929)',async t=>{
  const {queue,ok,refused,run}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  for(const args of [['pause'],['resume'],['uninstall','--stop-only']])
    refused(args,/lookout holds owner authority for sample only.*--grant owner --as lookout/s);
  ok(['superagent','scope','lookout','--all-projects']);
  ok(['superagent','permissions','lookout','--grant','owner']);
  // Authorized, the command reaches the installer as the owner's; off Windows the installer itself stops there.
  if(process.platform!=='win32'){
    const paused=run(['pause'],'lookout');
    assert.doesNotMatch(paused.stderr+paused.stdout,/owner-only|Missing permission/);
    assert.match(paused.stdout+paused.stderr,/Windows/);
    assert.ok(queue.superagents.log('lookout').some(row=>row.action==='installation pause'&&row.authority==='owner'));
  }
});
