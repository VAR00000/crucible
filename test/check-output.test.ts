import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {Context} from '@temporalio/activity';
import {failedCheckOutput} from '../src/checks/check-output.ts';
import {GitDelivery} from '../src/project/git.ts';
import {HerdrAdapter,type Invocation} from '../src/agents/herdr.ts';
import {projectCheckInvocations} from '../src/project/project.ts';
import {missingBuildStepHold} from '../src/checks/project-check-step.ts';
import {launchFixtureSync} from './fixture-process.ts';
import {bundledNpmCli} from '../src/platform/npm-cli.ts';

test('a failed check hands the end of its own output to the repair',t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-check-output-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  assert.equal(failedCheckOutput(directory),undefined,'No logs, nothing to hand over');
  writeFileSync(join(directory,'stdout.log'),'line\n'.repeat(500)+'style check failed: tests/a.py:3: 67 characters\n');
  writeFileSync(join(directory,'stderr.log'),'Traceback: AssertionError\n');
  const output=failedCheckOutput(directory,200)!;
  assert.ok(output.length<=200+40);
  assert.match(output,/style check failed: tests\/a\.py:3/);
  assert.match(output,/AssertionError/);
  assert.match(output,/^…/,'A shortened output says so');
});

async function checkFixture(t:TestContext,scripts:Record<string,string>,output:string){
  const root=mkdtempSync(join(tmpdir(),'hf-missing-step-')),repo=join(root,'repo'),git=new GitDelivery();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  const npm=bundledNpmCli();
  const command=(name:string,...args:string[])=>({name,kind:'test' as const,executable:process.execPath,args:[npm,...args]});
  const project={id:'fixture',repo,target:'main',checks:[command('Install','ci','--offline','--ignore-scripts'),command('Tests','test')]};
  writeFileSync(join(repo,'package.json'),JSON.stringify({
    name:'fixture',version:'1.0.0',scripts,
  }));
  writeFileSync(join(repo,'package-lock.json'),JSON.stringify({name:'fixture',version:'1.0.0',lockfileVersion:3,packages:{'':{name:'fixture',version:'1.0.0'}}}));
  writeFileSync(join(repo,'build.cjs'),"require('node:fs').mkdirSync('dist',{recursive:true}); require('node:fs').writeFileSync('dist/output.cjs','');");
  writeFileSync(join(repo,'test.cjs'),`if(!require('node:fs').existsSync('dist/output.cjs')) { console.error(${JSON.stringify(output)}); process.exitCode=1; }`);
  await git.command(repo,'init','-b','main');
  await git.command(repo,'add','.');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','project');
  const workspace=await git.create(project,'fixture',join(root,'work'));
  const [install,testCheck,build,compile]=projectCheckInvocations({id:'fixture',directory:join(root,'checks'),cwd:workspace.path},
    [...project.checks,command('Build','run','build'),command('Compile','run','compile','--if-present')],90_000)
    .map(spec=>({...spec,checkWorkspace:'clean' as const})) as [Invocation,Invocation,Invocation,Invocation];
  const context={info:{workflowType:'invocationProof'},cancellationSignal:t.signal,heartbeat(){}};
  t.mock.method(Context,'current',()=>context);
  let exitCode:number|null;
  t.mock.method(HerdrAdapter.prototype,'launch',async(spec:Invocation)=>{
    mkdirSync(spec.directory,{recursive:true});
    // npm in a clean checkout can take over 15 s on a hosted Windows runner (#818); keep the check's own budget.
    const result=launchFixtureSync(spec.executable,spec.args,{
      cwd:spec.cwd,timeout:spec.timeoutMs,env:{...process.env,npm_config_cache:join(root,'npm-cache'),npm_config_userconfig:join(root,'user.npmrc'),
        npm_config_globalconfig:join(root,'global.npmrc'),npm_config_update_notifier:'false'},
    });
    exitCode=result.status;
    writeFileSync(join(spec.directory,'stdout.log'),result.stdout);
    writeFileSync(join(spec.directory,'stderr.log'),result.stderr+(result.status===null?result.diagnostic:''));
    return {id:spec.id,directory:spec.directory,address:'fixture'};
  });
  t.mock.method(HerdrAdapter.prototype,'observe',()=>({state:'completed',exitCode}));
  const {executeInvocation}=await import(new URL('../src/temporal/activities.mjs',import.meta.url).href);
  assert.equal((await executeInvocation(install)).exitCode,0);
  return {install,testCheck,build,compile,executeInvocation};
}

test('a configured check in a clean checkout reaches a missing build step hold',async t=>{
  const {install,testCheck:check,build,executeInvocation}=await checkFixture(t,
    {build:'node build.cjs',test:'node test.cjs'},'Missing build artefact dist/output.cjs');
  const failed=await executeInvocation(check);
  assert.equal(failed.exitCode,1);
  assert.match(failed.output,/Missing build artefact dist\/output\.cjs/);
  assert.ok(failed.buildSteps);
  const hold=missingBuildStepHold(failed.buildSteps,check,[install]);
  assert.equal(hold?.kind,'decision');
  assert.match(hold?.reason??'',/^Project checks are missing a step\. Add npm run build as a project check after Install/);
  assert.equal(missingBuildStepHold(failed.buildSteps,check,[install,build]),undefined);
  assert.equal((await executeInvocation(build)).exitCode,0);
  const passed=await executeInvocation(check);
  assert.equal(passed.exitCode,0);
  assert.equal(passed.buildSteps,undefined);
});

test('a failed build names the first prerequisite that has not run',async t=>{
  const {install,build,compile,executeInvocation}=await checkFixture(t,{
    build:'npm run setup && node test.cjs',setup:'node -e "0"',compile:'npm run bundle',bundle:'node build.cjs',
  },'Run compile first');
  const failed=await executeInvocation(build);
  assert.equal(failed.exitCode,1);
  assert.match(failed.output,/Run compile first/);
  assert.ok(failed.buildSteps);
  assert.match(missingBuildStepHold(failed.buildSteps,build,[install])?.reason??'',/Add npm run compile as a project check/);
  assert.equal((await executeInvocation(compile)).exitCode,0);
  assert.equal(missingBuildStepHold(failed.buildSteps,build,[install,compile]),undefined);
  assert.equal((await executeInvocation(build)).exitCode,0);
});

test('a failed build can identify its prerequisite from the package script body',async t=>{
  const {install,build,executeInvocation}=await checkFixture(t,{
    build:'npm run "bundle" --silent && node test.cjs',bundle:'node test.cjs',compile:'node build.cjs',
  },'Bundle prerequisite failed');
  const failed=await executeInvocation({...build,args:[...build.args,'--silent']});
  assert.equal(failed.exitCode,1);
  assert.equal(failed.output,'Bundle prerequisite failed');
  assert.ok(failed.buildSteps);
  assert.match(missingBuildStepHold(failed.buildSteps,build,[install])?.reason??'',/Add npm run bundle as a project check/);
});

for(const artefact of ['bundle.js','dist','bundle']){
  test(`a missing build artefact named ${artefact} gets a hold without a build script`,async t=>{
    const message=`Missing build artefact ${artefact}`;
    const {install,testCheck,executeInvocation}=await checkFixture(t,{test:'node test.cjs'},message);
    const failed=await executeInvocation(testCheck);
    assert.equal(failed.exitCode,1);
    assert.ok(failed.output?.includes(message));
    assert.ok(failed.buildSteps);
    assert.equal(missingBuildStepHold(failed.buildSteps,testCheck,[install])?.reason,
      `Project checks are missing a step. Add the build that produces ${artefact} as a project check after Install and before the check that needs it.`);
  });
}
