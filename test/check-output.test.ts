import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {Context} from '@temporalio/activity';
import {failedCheckOutput,hideLogCredentials} from '../src/checks/check-output.ts';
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

test('a failed check hands on what it said without its credentials (#1408)',t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-check-secret-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const said=(stdout:string,stderr='',limit?:number)=>{
    writeFileSync(join(directory,'stdout.log'),stdout);writeFileSync(join(directory,'stderr.log'),stderr);
    return failedCheckOutput(directory,limit)!;
  };
  const token='ghp_'+'a1B2c3'.repeat(6);
  assert.equal(said(`login with ${token}\nDB_PASSWORD=hunter2\npostgres://app:s3cret@db/shop refused`,'expected 3, got 4'),
    'login with [credential redacted]\nDB_PASSWORD=[credential redacted]\npostgres://app:[credential redacted]@db/shop refused\nexpected 3, got 4');
  // Cut first, the rest of the token would no longer look like one.
  const cut=said(`${token} was refused`,'',30);
  assert.match(cut,/was refused$/);assert.doesNotMatch(cut,/1B2c3/);
  const body='MIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n'.repeat(3),begin='-----BEGIN PRIVATE '+'KEY-----',end='-----END PRIVATE '+'KEY-----';
  for(const key of [`${begin}\n${body}${end}`,`${begin}\n${body}`,`${body}abc=\n${end}`,`${begin}\n${body}${end}`.replaceAll('\n','\\n')]){
    const shown=said(`before it\n${key}\nnot ok 3 - parses`);
    assert.doesNotMatch(shown,/MIIE|abc=/);assert.match(shown,/^before it\n[\s\S]*\nnot ok 3 - parses$/);
    // Docker compose and hosted builds put something before every line.
    for(const prefix of ['web-1  | ','2026-12-31T10:00:00.0000000Z ']){
      const logged=said(`before it\n${key}\nnot ok 3 - parses`.split('\n').map(line=>prefix+line).join('\n'));
      assert.doesNotMatch(logged,/MIIE|abc=/);assert.match(logged,/before it\n[\s\S]*\n.*not ok 3 - parses$/);
    }
  }
  // Every way to name a secret that a check is likely to print.
  for(const line of ['AWS_SECRET_ACCESS_KEY=hunter2/x','SECRET_KEY=hunter2','DB_PASS=hunter2','AccountKey=hunter2==','{\\"password\\":\\"hunter2\\"}','{"password": "hunter2 \\" x"}',
    'postgres://app:hunter2@'+'x!@h/db','postgres://app:p/hunter2@db','Server=db;Password=a hunter2 b;Timeout=3','passwd: hunter2','private_key=hunter2','login --password hunter2','SECRET_KEY_BASE=hunter2','STRIPE_KEY=hunter2','PASS=hunter2','Password=a hunter2 b;Timeout=3','password=string!hunter2','https://user:P@'+'hunter2!@'+'h/x',
    'Authorization: token hunter2','https://hunter2@'+'github.com/a/b','npm_'+'hunter2aB'.repeat(4),'https://h.test/a?code=hunter2','https://h.test/a?ghp_'+'a1B2c3'.repeat(6)+'&code=hunter2','Authorization: hunter2 ghp_'+'a1B2c3'.repeat(6)]){
    const shown=said(line);
    assert.doesNotMatch(shown,/hunter2/,line);assert.equal(said(shown),shown,'A second time changes nothing: '+line);
  }
  const before=process.env.CRUCIBLE_TEST_API_KEY;process.env.CRUCIBLE_TEST_API_KEY='plain words';
  t.after(()=>{if(before===undefined)delete process.env.CRUCIBLE_TEST_API_KEY;else process.env.CRUCIBLE_TEST_API_KEY=before;});
  assert.equal(said('sent plain words'),'sent [credential redacted]','A value the environment names as a secret needs no known shape');
  const started=performance.now();
  for(const piece of ['a-b.','{"url":"https://registry.test/a.tgz"},','-eyJ','token=a;','https://a','-----BEGIN PRIVATE '+'KEY-----','-----END PRIVATE '+'KEY-----'])said(`first line\n${piece.repeat(3_000_000/piece.length)}`);
  assert.ok(performance.now()-started<20_000,'A huge line takes no quadratic time');
  assert.doesNotMatch(said(`x token=${'hunter2'.repeat(60_000)}`),/hunter2/,'A value longer than what is read');
});

test('hiding credentials leaves the failure readable (#1408)',t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-check-kept-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const before=process.env.CRUCIBLE_TOKENIZERS;process.env.CRUCIBLE_TOKENIZERS='false';
  t.after(()=>{if(before===undefined)delete process.env.CRUCIBLE_TOKENIZERS;else process.env.CRUCIBLE_TOKENIZERS=before;});
  for(const line of ['expected true, got false','- token: undefined','if(token===undefined)throw x',"'{ token: string; }' is not assignable to '{ token: number; }'",
    'const token = await login(user);','const token = readToken();','# pass 12','primary_key: id','file://C:/a/node_modules/@'+'scope/pkg/x.js:3:4','docker://node:24@'+'sha256:abc','npm_config_update_notifier=x','tokens: 512','Basic usage of x','Bearer token missing','Error: --password is required','at http://localhost:5173/src/a.ts:12:3',
    'Error: key must start with -----BEGIN PRIVATE '+'KEY-----\nnot ok 3 - parses\nAssertionError: expected 3, got 4']){
    writeFileSync(join(directory,'stdout.log'),line);
    assert.equal(failedCheckOutput(directory),line.replace(/-----BEGIN.*-----/,'[credential redacted]'));
  }
  writeFileSync(join(directory,'stdout.log'),'at http://localhost:5173/src/a.ts?t=17:12:3');
  assert.equal(failedCheckOutput(directory),'at http://localhost:5173/src/a.ts?[credential redacted]:12:3');
});

test('the saved output of an ended check holds no credentials, and is untouched without any',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-check-log-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const out=join(directory,'stdout.log'),err=join(directory,'stderr.log'),token='ghp_'+'a1B2c3'.repeat(6);
  const plain=Buffer.concat([Buffer.from('\x1b[31mred\x1b[0m\r\nexpected 3, got 4\r'),Buffer.from([0xff,0xfe])]);
  writeFileSync(out,plain);
  writeFileSync(err,`login with ${token}\n\x1b[1mDB_PASSWORD\x1b[0m=hunter2\n{"password":"hunter2","failed":3}\n`);
  const before=statSync(out).mtimeMs;
  await hideLogCredentials(directory,{});
  assert.deepEqual(readFileSync(out),plain,'Not even bytes that are no text change');
  assert.equal(statSync(out).mtimeMs,before);
  const shown=readFileSync(err,'utf8');
  assert.equal(shown,'login with [credential redacted]\nDB_PASSWORD=[credential redacted]\n{"password":"[credential redacted]","failed":3}\n');
  await hideLogCredentials(directory,{});
  assert.equal(readFileSync(err,'utf8'),shown,'A second time changes nothing');
  assert.deepEqual(readdirSync(directory).sort(),['stderr.log','stdout.log'],'No copy stays behind');
  // The dashboard reads a mutation report back from its log.
  for(const report of [['src/auth.ts:12 password=input'],['src/auth.ts:12 token: next'],['a "token=value"','b --password x'],{password:'hunter2',list:[1]}])for(const indent of [undefined,2]){
    writeFileSync(out,JSON.stringify(report,null,indent)+'\n');
    await hideLogCredentials(directory,{});
    const kept=JSON.parse(readFileSync(out,'utf8'));
    assert.equal(Object.keys(kept).length,Object.keys(report).length);assert.match(JSON.stringify(kept),/credential redacted/);
  }
  // Where masking the text would break the report, a secret name still hides all that is under it.
  for(const report of [{password:'hunter2',token:123456},{password:'hunter2',credentials:{user:'bob'}},{password:'hunter2',secret:['a','b']},{db:{password:'hunter2'},credentials:[]},{secret:{deep:[{x:'hunter2'}]}},{password:72727272},{[token]:1,token:2}]){
    writeFileSync(out,JSON.stringify({...report,failed:3})+'\n');
    await hideLogCredentials(directory,{});
    const text=readFileSync(out,'utf8');
    assert.doesNotMatch(text,/hunter2|7272|ghp_/);assert.equal(JSON.parse(text).failed,3);assert.match(text,/\n$/);
  }
  // Thousands of names that are all hidden stay apart, and take no time.
  const many=Object.fromEntries(Array.from({length:4000},(_,index)=>['ghp_'+String(index).padStart(36,'a'),index]));
  writeFileSync(out,JSON.stringify({token:1,...many,x:72727272}));
  const started=performance.now();
  await hideLogCredentials(directory,{DB_PASSWORD:'72727272'});
  assert.ok(performance.now()-started<5000);
  assert.equal(Object.keys(JSON.parse(readFileSync(out,'utf8'))).length,4002);
  assert.doesNotMatch(readFileSync(out,'utf8'),/ghp_|7272/);
  writeFileSync(out,'x'.repeat(999_400)+'password= hunter2secret'+'y'.repeat(2000)+' end');
  await hideLogCredentials(directory,{});
  assert.doesNotMatch(readFileSync(out,'utf8'),/hunter2/,'A block without a safe end grows');
  for(const line of ['"password": "hunter2secret"','password = hunter2secret','"password" : "hunter2secret"','--password hunter2secret','Authorization: Bearer hunter2secret','password:  hunter2secret','Password=a hunter2secret b;'])
    for(let before=1_000_000-line.length-2;before<1_000_001;before+=3){
      writeFileSync(out,'x'.repeat(before)+' '+line+' the end');
      await hideLogCredentials(directory,{});
      assert.doesNotMatch(readFileSync(out,'utf8'),/hunter2/,`A name and its value stay in one block: ${line} at ${before}`);
    }
  // A log is read in blocks. Neither a token nor a key may be cut by one.
  const key='-----BEGIN PRIVATE '+'KEY-----\n'+('MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'.repeat(2)+'\n').repeat(20)+'abc\n-----END PRIVATE '+'KEY-----\n';
  for(const secret of [token+'\n',key])for(let before=1_000_000-secret.length-2;before<1_000_010;before+=Math.ceil(secret.length/7)){
    writeFileSync(out,'line of ten\n'.repeat(Math.floor(before/12))+'x'.repeat(before%12)+' '+secret+'the end\n');
    await hideLogCredentials(directory,{});
    assert.doesNotMatch(readFileSync(out,'utf8'),/a1B2c3|MIIE|abc/);
    assert.match(readFileSync(out,'utf8'),/the end\n$/);
  }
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

test('a finished check leaves no credential in its log files',async t=>{
  const token='ghp_'+'a1B2c3'.repeat(6);
  const {testCheck:check,build,executeInvocation}=await checkFixture(t,{build:'node build.cjs',test:`node -e "console.log('using ${token}')" && node test.cjs`},`refused ${token}`);
  const logs=()=>['stdout.log','stderr.log'].map(name=>readFileSync(join(check.directory,name),'utf8')).join('');
  const failed=await executeInvocation(check);
  assert.equal(failed.exitCode,1);
  assert.doesNotMatch(logs(),/ghp_/);assert.match(logs(),/refused \[credential redacted\]/);
  await executeInvocation(build);
  assert.equal((await executeInvocation(check)).exitCode,0);
  assert.doesNotMatch(logs(),/ghp_/);assert.match(logs(),/using \[credential redacted\]/,'A passed check too');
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

for(const [name,scripts,output] of [
  ['runs other scripts itself',{test:'npm run "lint" --silent && node test.cjs',lint:'node -e "0"',build:'node build.cjs'},'✖ adds two numbers: expected 4, got 5'],
  ['failed in a script it runs',{test:'npm run bundle && node test.cjs',bundle:'node test.cjs',compile:'node build.cjs'},'Bundle prerequisite failed'],
  ['builds itself and still misses the artefact',{test:'npm run build && node test.cjs',build:'node -e "0"'},'Missing build artefact dist/output.cjs'],
  ['names a script that repairs it',{test:'node test.cjs',format:'node build.cjs',build:'node build.cjs'},'Run npm run format to fix them'],
  ['names a script that adds what a file lacks',{test:'node test.cjs','license:fix':'node build.cjs',build:'node build.cjs'},'License header not found in src/a.ts. Run npm run license:fix'],
  ['gives advice for the next commit',{test:'node test.cjs',format:'node build.cjs',build:'node build.cjs'},'Run npm run format before you commit'],
  ['misses a source file below the root that the bundler reads',{test:'node test.cjs',build:'node build.cjs --outbase=src --outdir=dist'},"Cannot find module './src/range.js'"],
  ['has a broken link into a folder that another script fills',{test:'node test.cjs',docs:'typedoc --out docs',build:'node build.cjs'},'docs/setup.md: no such file'],
  ['misses a source file',{test:'node test.cjs',start:'node src/start.cjs',build:'node build.cjs'},"Cannot find module './src/build/start.cjs'"],
] as [string,Record<string,string>,string][])
  test(`a check that ${name} is an ordinary failure for the Developer (#1129)`,async t=>{
    const {testCheck,executeInvocation}=await checkFixture(t,scripts,output);
    const failed=await executeInvocation(testCheck);
    assert.equal(failed.exitCode,1);
    assert.ok(failed.output?.includes(output));
    assert.equal(failed.buildSteps,undefined);
  });

for(const [name,scripts,missing,step] of [
  ['a package of the workspace',{build:'node build.cjs'},'packages/core/dist/index.js','build'],
  ['a package that is itself named build',{build:'node build.cjs'},'packages/build/dist/index.js','build'],
  ['the output that the build names',{build:'node build.cjs --outfile=lib/index.js'},'lib/index.js','build'],
  ['the folder that the build names',{build:'node build.cjs --outDir ./lib'},'lib/main/index.js','build'],
  ['the folder that another build script names',{build:'node build.cjs',bundle:'node build.cjs --output-path lib'},'lib/main/index.js','bundle'],
  ['a build made of two parts',{'build:cjs':'node build.cjs --outDir dist/cjs',build:'npm run build:cjs && npm run build:esm','build:esm':'node build.cjs --outDir dist/esm'},'dist/cjs/index.js','build'],
  ['a program that another script starts',{start:'node dist/index.js',build:'node build.cjs'},'dist/index.js','build'],
  ['a generator that the output names',{build:'node build.cjs',codegen:'node build.cjs'},"generated/client.js'. Run npm run codegen. '",'codegen'],
] as [string,Record<string,string>,string,string][])
  test(`a missing file of ${name} asks for the build step (#1129)`,async t=>{
    const {install,testCheck,executeInvocation}=await checkFixture(t,{test:'node test.cjs',...scripts},`Error: Cannot find module '${missing}'`);
    for(const pack of ['core','build']){
      mkdirSync(join(testCheck.cwd,'packages',pack),{recursive:true});
      writeFileSync(join(testCheck.cwd,'packages',pack,'package.json'),JSON.stringify({name:pack}));
    }
    const failed=await executeInvocation(testCheck);
    assert.ok(missingBuildStepHold(failed.buildSteps!,testCheck,[install])?.reason.includes(`Add npm run ${step} as a project check`));
  });

// The change broke what the build writes: no further step can help (#1134).
for(const [name,scripts] of [
  ['a script that starts the program',{build:'node build.cjs',start:'node -r ./hook.cjs ./dist/index.js'}],
  ['a script that only runs the build',{build:'node build.cjs --outDir dist',prepare:'npm run build'}],
  ['a script that only runs a build without a named output',{build:'node build.cjs',prepare:'npm run build'}],
] as [string,Record<string,string>][])
  test(`a file that is missing after the build ran does not ask for ${name} (#1134)`,async t=>{
    const {install,build,testCheck,executeInvocation}=await checkFixture(t,{test:'node test.cjs',...scripts},"Error: Cannot find module 'dist/index.js'");
    const failed=await executeInvocation(testCheck);
    assert.ok(missingBuildStepHold(failed.buildSteps!,testCheck,[install]),'without the build it asks for it');
    assert.equal(missingBuildStepHold(failed.buildSteps!,testCheck,[install,build]),undefined);
  });

test('a script that adds to a part that ran is still asked for (#1134)',async t=>{
  const {install,compile,testCheck,executeInvocation}=await checkFixture(t,{test:'node test.cjs',compile:'node build.cjs --outDir dist',
    build:'npm run compile && node build.cjs'},"Error: Cannot find module 'dist/manifest.json'");
  const failed=await executeInvocation(testCheck);
  assert.match(missingBuildStepHold(failed.buildSteps!,testCheck,[install,compile])?.reason??'',/Add npm run build as/);
});

test('a generator that the output names for a missing file is asked for (#1134)',async t=>{
  const {install,testCheck,executeInvocation}=await checkFixture(t,{test:'node test.cjs',build:'node build.cjs',codegen:'node build.cjs'},
    'Error: generated/client.js not found. Run npm run codegen.');
  const failed=await executeInvocation(testCheck);
  assert.match(missingBuildStepHold(failed.buildSteps!,testCheck,[install])?.reason??'',/Add npm run codegen as/);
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
