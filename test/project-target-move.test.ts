import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GitDelivery} from '../src/project/git.ts';
import {goalProject} from '../src/work/dependent-tickets.ts';
import {retryOrigin} from '../src/work/intake-workflow.ts';
import type {Project} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';

// #814: views, cleanup and refusals after an in-place project target move (#808).
async function moved(t:import('node:test').TestContext){
  const root=mkdtempSync(join(tmpdir(),'hf-target-move-')),repo=join(root,'repo');
  mkdirSync(repo);
  const git=new GitDelivery();
  await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Fixture');
  await git.command(repo,'config','user.email','fixture@example.invalid');
  writeFileSync(join(repo,'app.txt'),'base');
  await git.command(repo,'add','.');
  await git.command(repo,'commit','-m','base');
  await git.command(repo,'branch','dev');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const main:Project={id:'p',repo,target:'main',checks:[{name:'check',executable:process.execPath,args:['-v'],kind:'test'}]};
  store.registerProject(main);
  assert.deepEqual(store.fenceDrainedRepository(repo,'move-fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'move-fixture'),[]);
  const brief={outcome:'Use JSON.',acceptance:['The response is JSON.'],dependencies:[]};
  const before=store.createIntake('p','Use JSON.',{brief,project:main});
  // The owner's re-grant moves the registered project in place.
  store.registerProject({...main,target:'dev'});
  return {root,repo,store,main,before,brief};
}

test('a goal keeps the target it was admitted with after the project moves',async t=>{
  const f=await moved(t);
  assert.equal(goalProject(f.store,f.before).target,'main','the captured project wins over the registered one');
  const native=f.store.createIntake('p','Use YAML.');
  assert.equal(goalProject(f.store,native).target,'dev','without a capture the registered project is all there is');
  // A goal admitted without temporalProject (console chat, native foreground) keeps its retained manifest target.
  const admitted={...native,temporalAdmission:{revision:native.revision} as never};
  const directory=join(f.root,'native',native.id,'artifacts','temporal-'+native.revision);
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'goal.json'),JSON.stringify({intake:{...native},project:f.main}));
  assert.equal(goalProject(f.store,admitted).target,'main');
});

test('a plan approved before the move is planned again instead of starting on either target',async t=>{
  const f=await moved(t);
  const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href);
  await assert.rejects(delegateTemporalIntake(f.store,f.root,f.before.id,f.before.revision,async()=>{
    throw Error('Fixture reached goal worker startup');
  }),/The project moved to dev after this plan was approved for main\. Start a new request to plan it on the new target\./);
  // An admission recorded before the move keeps its target: the refusal is only for plans not admitted yet.
  const admitted=f.store.updateIntake(f.before.id,f.before.revision,{temporalAdmission:{revision:f.before.revision,cancelStartRequested:true} as never});
  await assert.rejects(delegateTemporalIntake(f.store,f.root,admitted.id,admitted.revision,async()=>{
    throw Error('Fixture reached goal worker startup');
  }),error=>!/The project moved/.test(String(error)));
});

test('Run again on a goal from before the move says the project moved',async t=>{
  const f=await moved(t);
  // A chat goal has no captured project; its retained manifest still names the target it ran on.
  const chat=f.store.updateIntake(f.store.createIntake('p','Use YAML.').id,0,{temporalAdmission:{runId:'run-2',revision:0} as never});
  const directory=join(f.root,'native',chat.id,'artifacts','temporal-0');
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'goal.json'),JSON.stringify({intake:{...chat,revision:0},project:f.main}));
  assert.throws(()=>retryOrigin(f.store,`${chat.id}/outcome`,{...f.main,target:'dev'},'Run again'),/The project moved to dev since this goal ran on main/);
  const ran=f.store.updateIntake(f.before.id,f.before.revision,{temporalAdmission:{runId:'run-1',revision:0} as never});
  assert.throws(()=>retryOrigin(f.store,`${ran.id}/outcome`,{...f.main,target:'dev'},'Run again'),
    /The project moved to dev since this goal ran on main\. Run again keeps a goal's target, so start a new request instead\./);
});
