import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {DashboardData} from '../src/dashboard/dashboard-data.ts';
import {goalView} from '../src/dashboard/dashboard-model.ts';
import {GitDelivery} from '../src/project/git.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {FactoryStore,type Intake,type NativeFrontend} from '../src/store.ts';
import {captureGoalManifest} from '../src/temporal/goal-preparation.ts';
import {retireIntake} from '../src/work/intake-workflow.ts';
import {requestTemporalControl} from '../src/work/temporal-assignment-status.ts';

// Goals that the terminal planner chat of 1.5.0 and older left in a state directory (#1186).
async function fixture(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'hf-planner-chat-')),repo=join(root,'repo'),state=join(root,'state');mkdirSync(repo);mkdirSync(state);
  await new GitDelivery().command(repo,'init','-q','-b','main');
  const store=new FactoryStore(join(state,'factory.sqlite')),project={id:'sample',repo,target:'main',checks:[]};
  store.registerProject(project);ensureTemporalRoute(store,project);
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const chat=(changes:Partial<Intake>,native:Partial<NativeFrontend>={})=>{
    const intake=store.createIntake(project.id,'Add an export button');
    return store.updateIntake(intake.id,intake.revision,{...changes,native:{session:'chat',...native}});
  };
  return {state,store,chat};
}

test('a message the planner chat never answered can only be discarded or cancelled, and every place says so',async t=>{
  const {state,store,chat}=await fixture(t),intake=chat({pending:true}),other=chat({pending:true});
  await requestTemporalControl(store,other.id,'127.0.0.1:1',{kind:'cancel'} as Parameters<typeof requestTemporalControl>[3]);
  assert.ok(store.intake(other.id).withdrawn);
  const view=goalView(await new DashboardData(state,'').goalFacts(store,intake,'sample'),Date.now());
  assert.deepEqual([view.state,view.active,view.needsYou,view.actions],['question',false,false,['discard']]);
  assert.equal((await retireIntake(store,intake,'discard')).ok,true);
  const discarded=store.intake(intake.id);
  assert.equal(discarded.pending,false);assert.ok(discarded.dashboardDismissedAt);
});

test('a request that is still being planned cannot be discarded, and the refusal names the command that calls it off',async t=>{
  const {store}=await fixture(t),intake=store.createIntake('sample','Add an export button');
  const refused=await retireIntake(store,intake,'discard');
  assert.equal(refused.ok,false);
  assert.ok(refused.message.endsWith('crucible cancel --intake '+intake.id));
  assert.throws(()=>store.updateIntake(intake.id,intake.revision,{ready:false},{discard:true}),/can be discarded\. .*crucible cancel --intake /);
});

for(const hold of ['discussionOnly','codexGoalPaused'] as const)test(`a plan the planner chat held (${hold}) never starts delivery`,async t=>{
  const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href);
  const {state,store,chat}=await fixture(t);
  const intake=chat({pending:false,ready:true,brief:{outcome:'Export button',acceptance:['It exports'],dependencies:[]}},{[hold]:true});
  await assert.rejects(delegateTemporalIntake(store,state,intake.id,intake.revision,async()=>assert.fail('No worker may start')),
    /planner chat held this plan.*crucible intake/);
  await assert.rejects(captureGoalManifest(store,intake.id,intake.revision,join(state,'manifest')),/settled intake/);
  assert.match(store.automaticRecoverySourceHold(intake.id)??'',/foreground hold/);
  assert.equal(store.intake(intake.id).temporalAdmission,undefined);
});
