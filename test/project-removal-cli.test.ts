import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {hashSuperagentToken} from '../src/superagent-queue.ts';
import {cliDouble,fixture,fixtureGit,limits} from './superagent-fixture.ts';
import {requireHookFixtureRoot} from './watch-fixtures.ts';

// Public #69: crucible project remove, for the owner and for a superagent with owner authority.
function setup(t:Parameters<typeof fixture>[0]){
  const {state,queue}=fixture(t,requireHookFixtureRoot()),token='sa_'+randomBytes(32).toString('base64url');
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  for(const id of ['sample','other'])store.registerProject({id,repo,target:'main',checks:[]});
  const draft=store.createIntake('sample','Plan the export.',{project:store.project('sample'),backend:null});
  const goal=store.updateIntake(draft.id,draft.revision,{pending:false,messages:[...draft.messages,{role:'assistant',content:'Which format?',ownerPending:true}]});
  store.close();
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  const run=cliDouble(state,{},token,queue.state);
  const projects=()=>{const open=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});try{return open.projects().map(item=>item.id);}finally{open.close();}};
  const dismiss=()=>{const open=new FactoryStore(join(state,'factory.sqlite'));try{const current=open.intake(goal.id);open.updateIntake(current.id,current.revision,{dashboardDismissedAt:new Date().toISOString()});}finally{open.close();}};
  return {state,queue,goal,run,projects,dismiss,token};
}

test('project remove previews with --dry-run, needs the typed ID, and refuses while a goal is not finished',async t=>{
  const {state,goal,run,projects,dismiss}=setup(t);
  const dry=run(['project','remove','sample','--dry-run','--json']);
  assert.equal(dry.status,0,dry.stderr);
  const preview=JSON.parse(dry.stdout);
  assert.equal(preview.project.id,'sample');
  assert.equal(preview.removes.goals,1);
  assert.deepEqual(preview.blocking.map((item:{end:string})=>item.end),[`crucible discard ${goal.id}`]);
  assert.deepEqual(projects(),['sample','other'],'a dry run changes nothing');
  const unconfirmed=run(['project','remove','sample']);
  assert.equal(unconfirmed.status,1);
  assert.match(unconfirmed.stderr,/--confirm sample/);
  const blocked=run(['project','remove','sample','--confirm','sample']);
  assert.equal(blocked.status,1);
  assert.match(blocked.stderr,new RegExp(`crucible discard ${goal.id}`));
  dismiss();
  const wrong=run(['project','remove','sample','--confirm','other']);
  assert.equal(wrong.status,1);
  const done=run(['project','remove','sample','--confirm','sample','--json']);
  assert.equal(done.status,0,done.stderr);
  const result=JSON.parse(done.stdout);
  assert.equal(result.goals,1);
  assert.ok(result.backups.every((path:string)=>existsSync(path)));
  assert.deepEqual(projects(),['other']);
  assert.equal(run(['project','remove','sample','--confirm','sample']).status,1,'removing it again says it is gone');
  assert.ok(state);
});

test('a superagent with owner authority previews and removes its project with --as and the repeated ID, and the action log keeps the entry',async t=>{
  const {queue,run,projects,dismiss,token}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  const refused=run(['project','remove','sample','--dry-run'],'lookout');
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/Missing permission 'owner'/);
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  assert.equal(run(['project','remove','sample','--dry-run','--json'],'lookout').status,0);
  const outside=run(['project','remove','other','--dry-run'],'lookout');
  assert.equal(outside.status,1,'a project outside its ownerProjects is refused');
  assert.match(outside.stderr,/Missing permission 'owner'/);
  dismiss();
  const unconfirmed=run(['project','remove','sample'],'lookout');
  assert.equal(unconfirmed.status,1);
  assert.match(unconfirmed.stderr,/--confirm sample/);
  const identity=run(['project','remove','sample','--confirm','sample','--remove-identity','lookout'],'lookout');
  assert.equal(identity.status,1);
  assert.match(identity.stderr,/Removing superagent identities needs owner authority for all projects/);
  assert.deepEqual(projects(),['sample','other']);
  const done=run(['project','remove','sample','--confirm','sample'],'lookout');
  assert.equal(done.status,0,done.stderr);
  assert.deepEqual(projects(),['other']);
  const log=queue.superagents.log('lookout');
  assert.ok(log.some(row=>row.action==='project remove'&&row.authority==='owner'&&row.result==='ok'),JSON.stringify(log));
  assert.equal(queue.superagents.get('lookout').ownerProjects,undefined,'its owner authority for the removed project is gone');
  // A connected chat without --as cannot remove a project.
  const chat=cliDouble(queue.state,{},token,queue.state,{CRUCIBLE_SUPERAGENT_SESSION:'chat'});
  const bare=chat(['project','remove','other','--confirm','other']);
  assert.equal(bare.status,1);
  assert.match(bare.stderr,/--as/);
  assert.deepEqual(projects(),['other']);
});
