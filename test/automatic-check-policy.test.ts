import './require-harness.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {test,type TestContext} from 'node:test';
import {GitDelivery} from '../src/project/git.ts';
import type {Project} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';
import {prepareProject,delegateNativeIntake} from '../src/project/startup.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {captureGoalManifest} from '../src/temporal/goal-preparation.ts';
import {assignmentFingerprint} from '../src/temporal/assignment-client.ts';

const execute=promisify(execFile);

test('a worker exposes no activity for replacing recorded checks from project configuration during Re-check',async()=>{
  const module='../src/temporal/activities.mjs';
  const activities=await import(module);
  assert.equal(Object.hasOwn(activities,'reloadProjectChecks'),false);
});

async function fixture(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'hf-inferred-checks-')),repo=join(root,'repo');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Factory Test');await git.command(repo,'config','user.email','factory@example.invalid');
  const manifest={name:'check-policy-fixture',private:true,scripts:{check:'node check.cjs check',build:'node check.cjs build',test:'node check.cjs full'} as Record<string,string>};
  writeFileSync(join(repo,'check.cjs'),"require('node:fs').appendFileSync('commands.jsonl',JSON.stringify({command:process.argv[2],base:process.env.HERDR_CHECK_BASE,candidate:process.env.HERDR_CHECK_CANDIDATE})+'\\n')");
  writeFileSync(join(repo,'.gitignore'),'commands.jsonl\n');
  writeFileSync(join(repo,'package.json'),JSON.stringify(manifest));
  await git.command(repo,'add','package.json','check.cjs','.gitignore');await git.command(repo,'commit','-m','original broad script');
  const base=await git.command(repo,'rev-parse','HEAD'),store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const initial=await prepareProject(repo,store);store.registerProject(initial);
  const addAffected=async()=>{
    manifest.scripts['test:delivery']='node check.cjs affected';writeFileSync(join(repo,'package.json'),JSON.stringify(manifest));
    await git.command(repo,'add','package.json');await git.command(repo,'commit','-m','declare affected delivery');
    return git.command(repo,'rev-parse','HEAD');
  };
  return {root,repo,store,git,base,initial,addAffected};
}

function temporalGoal(f:Awaited<ReturnType<typeof fixture>>){
  assert.deepEqual(f.store.fenceDrainedRepository(f.repo,'fixture'),[]);
  assert.deepEqual(f.store.selectTemporalRoute(f.repo,'fixture'),[]);
  const intake=f.store.createIntake(f.initial.id,'Implement the next scoped change',{
    brief:{outcome:caseOutcome('Implement the next scoped change','The changed behavior works.'),acceptance:['The changed behavior works'],dependencies:[]},backend:null});
  return f.store.updateIntake(intake.id,intake.revision,{instructions:captureInstructions(f.root)});
}

test('saved automatic Node startup selects and executes newly declared affected checks',async t=>{
  const f=await fixture(t),candidate=await f.addAffected();
  const project=await prepareProject(f.repo,f.store);
  assert.deepEqual(project.checks.map(check=>check.args.at(-1)),['check','build','test:delivery']);
  for(const check of project.checks)await execute(check.executable,check.args,{cwd:f.repo,
    env:{...process.env,HERDR_CHECK_BASE:f.base,HERDR_CHECK_CANDIDATE:candidate},timeout:15000});
  const results=readFileSync(join(f.repo,'commands.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(results,[{command:'check',base:f.base,candidate},{command:'build',base:f.base,candidate},{command:'affected',base:f.base,candidate}]);
  assert.equal(await f.git.command(f.repo,'status','--porcelain'),'');
});

test('next ordinary assignment captures refreshed inferred checks through normal admission',async t=>{
  const f=await fixture(t);await f.addAffected();
  const intake=f.store.createIntake(f.initial.id,'Implement the scoped change');
  const ready=f.store.updateIntake(intake.id,intake.revision,{pending:false,ready:true,
    brief:{outcome:caseOutcome('Implement the scoped change','The changed behavior works.'),acceptance:['The changed behavior works'],dependencies:[]}});
  const job=await delegateNativeIntake(f.store,ready);
  assert.deepEqual(f.store.project(job.project).checks.map(check=>check.args.at(-1)),['check','build','test:delivery']);
  assert.equal(f.store.get(job.id).phase,'Queued');
});

test('explicit broad configuration and fresh-integration requirements remain authoritative',async t=>{
  const f=await fixture(t);await f.addAffected();
  const checks=f.initial.checks.map(check=>({...check,runOnIntegration:true}));
  writeFileSync(join(f.repo,'herdr-factory.json'),JSON.stringify({...f.initial,id:'explicit',repo:'.',checks}));
  const project=await prepareProject(f.repo,f.store);
  assert.equal(project.id,'explicit');assert.deepEqual(project.checks,checks);
});

test('editing saved inferred commands makes them explicit and preserves their broader obligations',async t=>{
  const f=await fixture(t);await f.addAffected();
  const configured={...f.initial,checks:f.initial.checks.map(check=>({...check,runOnIntegration:true,timeoutMs:12345}))};
  f.store.registerProject(configured);
  assert.deepEqual((await prepareProject(f.repo,f.store)).checks,configured.checks);
});

test('automatic refresh preserves paused Runner contracts and applies after the old assignment settles',async t=>{
  const f=await fixture(t),job=f.store.accept({project:f.initial.id,outcome:'Retained work',acceptance:['Original checks'],dependencies:[]});
  const paused=f.store.update(job.id,job.revision,'paused',{phase:'Paused'});await f.addAffected();
  assert.deepEqual((await prepareProject(f.repo,f.store)).checks,f.initial.checks);
  assert.deepEqual(f.store.get(job.id),paused);
  f.store.update(job.id,paused.revision,'cancelled',{phase:'Cancelled'});
  assert.deepEqual((await prepareProject(f.repo,f.store)).checks.map(check=>check.args.at(-1)),['check','build','test:delivery']);
});

test('canonical legacy automatic Node defaults gain affected checks without changing explicit saved projects',async t=>{
  const f=await fixture(t);await f.addAffected();
  // Older automatic setup recorded only this policy reason, without an inferred-check fingerprint.
  const reason='Node project commands are detected from package.json; advanced language metrics are unavailable without a configured collector';
  const legacy={...f.initial,qualityPolicy:{mode:'project-checks',reason}} as Project;delete legacy.inferredChecks;f.store.registerProject(legacy);
  assert.deepEqual((await prepareProject(f.repo,f.store)).checks.map(check=>check.args.at(-1)),['check','build','test:delivery']);
  f.store.registerProject({...legacy,qualityPolicy:{mode:'project-checks',reason:'Explicit full qualification selected by this project'}} as Project);
  assert.deepEqual((await prepareProject(f.repo,f.store)).checks,legacy.checks);
});

test('a new Temporal goal captures affected checks without restarting the already-open foreground',async t=>{
  const f=await fixture(t),intake=temporalGoal(f);await f.addAffected();
  const path=join(f.repo,'package.json'),packageManifest=JSON.parse(readFileSync(path,'utf8'));
  packageManifest.scripts.build='node --version';
  packageManifest.herdrFactoryCrossBaseInputs={build:{exclude:['logo.png']}};
  packageManifest.herdrFactoryShortChecks=['check','build'];
  writeFileSync(path,JSON.stringify(packageManifest));
  await f.git.command(f.repo,'add','package.json');await f.git.command(f.repo,'commit','-m','Declare build inputs');
  const manifest=await captureGoalManifest(f.store,intake.id,intake.revision,join(f.root,'new-goal'));
  const captured=JSON.parse(readFileSync(manifest.path,'utf8'));
  assert.deepEqual(captured.project.checks.map((check:{args:string[]})=>check.args.at(-1)),['check','build','test:delivery']);
  assert.deepEqual(captured.project.checks.map((check:{crossBaseInputs?:unknown})=>check.crossBaseInputs),
    [undefined,{exclude:['logo.png']},undefined]);
  assert.deepEqual(captured.project.checks.map((check:{verificationClass?:unknown})=>check.verificationClass),
    ['short','short',undefined]);
  assert.deepEqual(f.store.project(f.initial.id).checks,captured.project.checks);
});

test('a retained Temporal admission reuses its bound broad plan after future-job settings refresh',async t=>{
  const f=await fixture(t),intake=temporalGoal(f),directory=join(f.root,'retained-goal');
  const manifest=await captureGoalManifest(f.store,intake.id,intake.revision,directory);
  const bytes=readFileSync(manifest.path,'utf8');
  const admission=f.store.recordTemporalAdmission(intake.id,{revision:intake.revision,namespace:'default',taskQueue:'fixture',
    workflowType:'goalWorkflow',fingerprint:assignmentFingerprint([manifest])});
  await f.addAffected();f.store.registerProject(await prepareProject(f.repo,f.store));
  assert.deepEqual(await captureGoalManifest(f.store,intake.id,intake.revision,directory),manifest);
  assert.equal(readFileSync(manifest.path,'utf8'),bytes);assert.deepEqual(f.store.intake(intake.id).temporalAdmission,admission);
  const tampered=JSON.parse(bytes);tampered.project.checks=[];writeFileSync(manifest.path,JSON.stringify(tampered));
  await assert.rejects(()=>captureGoalManifest(f.store,intake.id,intake.revision,directory),/retained.*manifest/i);
  unlinkSync(manifest.path);
  await assert.rejects(()=>captureGoalManifest(f.store,intake.id,intake.revision,directory),/retained.*manifest/i);
});
