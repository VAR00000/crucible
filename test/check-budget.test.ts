import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {deliveryCheckNotes,checkRuns,checkTiming,checkTimingNotes,parseCheckBudget} from '../src/checks/check-budget.ts';

function run(directory:string,candidate:string,exitCode:number,runMs:number){
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'invocation.json'),JSON.stringify({checkAdmission:{candidate,base:'b0'}}));
  writeFileSync(join(directory,'result.json'),JSON.stringify({exitCode,verificationTiming:{runMs},completedAt:'2026-11-27T12:00:00Z'}));
}

test('a delivery over its tier budget is flagged; one within budget is not',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-check-budget-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  run(join(root,'developer','check-0'),'c1',0,150_000);
  run(join(root,'developer','check-1'),'c1',0,30_000);
  run(join(root,'developer','check-1-integration'),'c1',0,31_000);
  const checks=[{name:'unit',tier:'fast' as const},{name:'integration',tier:'full' as const}];
  const timing=checkTiming(checkRuns(root),checks,parseCheckBudget({fastSeconds:120}),'c1');
  assert.equal(timing.fast,150);assert.equal(timing.full,30,'the candidate-stage run counts, not the integration rerun');
  assert.deepEqual(timing.over,['over budget: fast checks 2 min 30 s (budget 2 min)']);
  assert.deepEqual(checkTimingNotes(timing),['Over budget: fast checks 2 min 30 s (budget 2 min).']);
  assert.deepEqual(checkTiming(checkRuns(root),checks,undefined,'c1').over,['over budget: fast checks 2 min 30 s (budget 2 min)'],'defaults: 2 and 10 minutes');
  assert.deepEqual(checkTiming(checkRuns(root),[{name:'unit'},{name:'integration'}],{fastSeconds:300,fullSeconds:600},'c1').over,[],'an untiered check is fast');
  assert.throws(()=>parseCheckBudget({fastSeconds:0}),/checkBudget/);assert.throws(()=>parseCheckBudget({slow:5}),/checkBudget/);
});

test('a check that fails and then passes on the identical candidate is recorded as flaky, a fixed one is not',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-check-flaky-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  run(join(root,'developer','check-0'),'c1',1,1000);
  run(join(root,'developer-repair-1','check-0'),'c1',0,1000);
  run(join(root,'developer','check-1'),'c1',1,1000);
  run(join(root,'developer-repair-1','check-1'),'c2',0,1000);
  const timing=checkTiming(checkRuns(root),[{name:'npm test'},{name:'lint'}],undefined,'c1');
  assert.deepEqual(timing.flaky,['npm test']);
  assert.match(checkTimingNotes(timing).join('\n'),/Flaky check: `npm test` failed and then passed on the identical candidate/);
});

test('a project declares check tiers and an optional budget; existing projects without them keep loading',async t=>{
  const {loadProject}=await import('../src/project/project.ts');
  const root=mkdtempSync(join(tmpdir(),'hf-check-tier-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'herdr-factory.json'),write=(value:object)=>writeFileSync(file,JSON.stringify({id:'p',repo:'.',target:'main',...value}));
  write({checks:[{name:'unit',executable:'npm',args:['test']}]});
  assert.equal(loadProject(file).checkBudget,undefined);
  write({checks:[{name:'unit',executable:'npm',args:['test'],tier:'fast'},{name:'e2e',executable:'npm',args:['run','e2e'],tier:'full'}],checkBudget:{fullSeconds:900}});
  const project=loadProject(file);
  assert.deepEqual(project.checks.map(check=>check.tier),['fast','full']);
  assert.deepEqual(project.checkBudget,{fastSeconds:120,fullSeconds:900});
  write({checks:[{name:'unit',executable:'npm',args:['test'],tier:'slow'}]});
  assert.throws(()=>loadProject(file),/Invalid project check command/);
});

test('selection keeps configured identities when full and fast checks are interleaved',async()=>{
  const {checksForStage}=await import('../src/checks/check-stages.ts');
  const checks=[{id:'full',checkTier:'full' as const},{id:'default'},{id:'fast',checkTier:'fast' as const}];
  assert.deepEqual(checksForStage(checks,'candidate'),checks.slice(1));
  assert.deepEqual(checksForStage(checks,'integration'),checks);
  assert.deepEqual(checksForStage(checks.slice(0,1),'candidate'),[]);
});

test('budget and flaky reporting include full checks executed only at integration',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-full-timing-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  run(join(root,'developer','check-0-integration'),'c1',1,1000);
  run(join(root,'developer-repair-1','check-0-integration'),'c1',0,700_000);
  const timing=checkTiming(checkRuns(root),[{name:'system',tier:'full'}],undefined,'c1');
  assert.equal(timing.full,700);
  assert.deepEqual(timing.flaky,['system']);
  assert.deepEqual(deliveryCheckNotes(root,{checks:[{name:'system',tier:'full'}]},'c1'),checkTimingNotes(timing));
});

test('a fixture prerequisite failure and its passing retry carry no ticket warnings',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-fixture-timing-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const directory=join(root,'check-0-integration');
  run(directory,'c1',-1,0);
  writeFileSync(join(directory,'result.json'),JSON.stringify({exitCode:-1,failureCode:'CHECK_FIXTURE_PREREQUISITE',
    failure:'Required check fixture prerequisite: missing test tool'}));
  run(directory+'-fixture-12345678-1234-4321-8765-123456789abc','c1',0,1500);
  const runs=checkRuns(root),checks=[{name:'test'}];
  assert.deepEqual(checkTiming(runs,checks).flaky,[]);
  assert.deepEqual(runs.map(run=>run.runMs),[1500]);
  assert.deepEqual(deliveryCheckNotes(root,{checks},'c1'),[]);
});
