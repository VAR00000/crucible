import './require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from './fixture-prerequisites.ts';
import childProcess, { type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { GitDelivery } from '../src/git.ts';
import { HerdrAdapter } from '../src/herdr.ts';
import { projectCheckInvocations } from '../src/project.ts';
import { failedCheckInputs, checkInputFiles } from '../src/check-environment.ts';
import { hasPassingCheckReceipt } from '../src/check-receipt.ts';
import { temporalFixtureCli } from '../src/temporal-fixture-path.ts';
import { lockFixtureFile } from './fixture-file-lock.ts';

test('an unreadable Temporal fixture reports its configured path even through a Windows alias', async t => {
  if(process.platform!=='win32')return t.skip('Requires Windows file locking');
  const root=mkdtempSync(join(tmpdir(),'hf-check-lock-')),actual=join(root,'actual'),cwd=join(root,'alias');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(actual);
  symlinkSync(actual,cwd,'junction');
  const npm=join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
  const path='.factory/temporal-tools/cli/temporal.exe',tool=join(cwd,path);
  mkdirSync(dirname(tool),{recursive:true});
  writeFileSync(tool,'fixture');
  writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts:{test:'node test/run-tests.ts'},
    herdrFactoryCheckInputs:[{path,environment:'TEMPORAL_CLI',testPathPrefix:'experiments/temporal/test/',delivery:true}]}));
  const spec={cwd,executable:process.execPath,args:[npm,'test','--','experiments/temporal/test/fixture.test.mjs'],
    checkAdmission:{base:'a',candidate:'b'}};
  const execFileSync=childProcess.execFileSync;
  let npmConfigTimesOut=false;
  const probe=t.mock.method(childProcess,'execFileSync',(command:string,args:string[],options:ExecFileSyncOptionsWithStringEncoding)=>{
    if(basename(command).toLowerCase()==='where.exe'||(npmConfigTimesOut&&args[1]==='config'))
      throw Object.assign(new Error(`spawnSync ${command} ETIMEDOUT`),{code:'ETIMEDOUT'});
    return execFileSync(command,args,options);
  });
  syncBuiltinESMExports();
  const original=process.env.TEMPORAL_CLI;
  delete process.env.TEMPORAL_CLI;
  try{
    const unlock=await lockFixtureFile(join(actual,path));
    try{
      assert.throws(()=>readFileSync(tool),{code:/^(?:EBUSY|EACCES|EPERM)$/});
      const result=failedCheckInputs(spec);
      assert.equal(result?.ready,false);
      assert.ok(result?.inspectionFailure?.includes(tool),result?.inspectionFailure??'Missing fixture diagnostic');
    }finally{await unlock();}
    assert.equal(failedCheckInputs(spec)?.ready,true);
    npmConfigTimesOut=true;
    const timedOut=failedCheckInputs(spec);
    assert.equal(timedOut?.ready,false);
    assert.match(timedOut?.inspectionFailure??'',/could not inspect within \d+ s/i);
    assert.doesNotMatch(timedOut!.inspectionFailure!,/read access/i);
  }finally{
    if(original!==undefined)process.env.TEMPORAL_CLI=original;
    probe.mock.restore();
    syncBuiltinESMExports();
  }
});

test('worktree setup reports a project tool before authoring and sees its restoration',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-declared-tool-')),repo=join(root,'repo'),git=new GitDelivery();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  const npm=join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
  const check={executable:process.execPath,args:[npm,'test','--','test/parser.ts']};
  const project={repo,target:'main',checks:[check]};
  writeFileSync(join(repo,'package.json'),JSON.stringify({scripts:{test:'node test.js'},
    herdrFactoryCheckInputs:[{testPathPrefix:'test/parser',path:'.tools/parser.exe',required:true},
      {testPathPrefix:'test/browser',path:'.tools/browser.exe',required:true}]}));
  await git.command(repo,'init','-b','main');
  await git.command(repo,'add','package.json');
  await git.command(repo,'-c','user.name=Proof','-c','user.email=proof@example.invalid','commit','-m','tool contract');
  const work=join(root,'work'),tool=join(work,'.tools','parser.exe');
  const initial=await git.create(project,'parser',work);
  assert.deepEqual(initial.missingToolsAtSetup,[tool]);
  const spec={cwd:work,...check,checkAdmission:{base:initial.base,candidate:initial.base}};
  assert.deepEqual(failedCheckInputs(spec)?.fixturePrerequisites,[tool]);
  mkdirSync(dirname(tool));
  writeFileSync(tool,'restored executable');
  assert.equal((await git.create(project,'parser',work)).missingToolsAtSetup,undefined);
  assert.deepEqual(failedCheckInputs(spec)?.fixturePrerequisites,[]);
});

test('generic delivery only waits for explicitly declared delivery tools, including with lifecycle hooks',async t=>{
  const repo=mkdtempSync(join(tmpdir(),'hf-delivery-scope-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const npm=join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
  const tool=join(repo,'parser.exe');
  const spec={cwd:repo,executable:process.execPath,args:[npm,'run','test:delivery'],checkAdmission:{base:'a'.repeat(40),candidate:'b'.repeat(40)}};
  function manifest(hooks:boolean,delivery:boolean){
    writeFileSync(join(repo,'package.json'),JSON.stringify({
      scripts:{test:'node test.js','test:delivery':'node test.js',...(hooks?{pretest:'node prepare.js',posttest:'node finish.js'}:{})},
      herdrFactoryCheckInputs:[{testPathPrefix:'test/parser',path:'parser.exe',required:true,delivery}]
    }));
  }
  manifest(false,false);
  assert.deepEqual(failedCheckInputs(spec)?.fixturePrerequisites,[]);
  manifest(false,true);
  assert.deepEqual(failedCheckInputs(spec)?.fixturePrerequisites,[tool]);
  manifest(true,false);
  const suite={...spec,args:[npm,'test','--','test/parser.ts']};
  assert.deepEqual(failedCheckInputs(suite)?.fixturePrerequisites,[tool]);
  writeFileSync(tool,'restored');
  assert.equal(failedCheckInputs(suite)?.ready,true);
  assert.equal(checkInputFiles(suite),undefined);
});

test('admitted Windows fixture check waits for its Temporal CLI', {skip: herdrCoreSkip}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-check-tools-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo'), git = new GitDelivery();
  mkdirSync(repo);
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  await git.command(repo, 'commit', '--allow-empty', '-m', 'base');
  const project = { id: 'fixture', repo, target: 'main', checks: [] };
  const workspace = await git.create(project, 'tools', join(root, 'work'));
  const { path: cwd, base } = workspace;
  const testPath = 'experiments/temporal/test/tool.test.mjs';
  const tool = join(cwd, '.factory', 'temporal-tools', 'cli', 'temporal.exe');
  const entered = join(root, 'suite-entered');
  const npm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  mkdirSync(dirname(join(cwd, testPath)), { recursive: true });
  writeFileSync(join(cwd, '.gitignore'), '.factory/\n.tools/\nnode_modules/\n.npmrc\ntemporal.cmd\n');
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({
    scripts: { test: 'node ' + testPath },
    herdrFactoryCheckInputs: [{ path: '.factory/temporal-tools/cli/temporal.exe',
      testPathPrefix: 'experiments/temporal/test/', environment: 'TEMPORAL_CLI', delivery: true }],
  }));
  writeFileSync(join(cwd, testPath), `import {execFileSync} from 'node:child_process';
    import {writeFileSync} from 'node:fs';
    writeFileSync(${JSON.stringify(entered)}, 'entered');
    execFileSync(${JSON.stringify(tool)}, ['--version'], {windowsHide: true});`);
  await git.command(cwd, 'add', '.');
  await git.command(cwd, 'commit', '-m', 'fixture check');
  const candidate = await git.command(cwd, 'rev-parse', 'HEAD');
  const originalTemporal = process.env.TEMPORAL_CLI;
  const qualifiedTemporal = temporalFixtureCli(process.cwd());
  delete process.env.TEMPORAL_CLI;
  t.after(() => {
    if (originalTemporal === undefined) delete process.env.TEMPORAL_CLI;
    else process.env.TEMPORAL_CLI = originalTemporal;
  });
  const adapter = new HerdrAdapter();
  const run = async () => {
    const id = crypto.randomUUID();
    const [spec] = projectCheckInvocations({ id, directory: join(root, id), cwd },
      [{ name: 'fixture', kind: 'test', executable: process.execPath, args: [npm, 'test', '--', testPath] }],
      30_000, true, { candidate, base });
    const handle = await adapter.launch(spec!);
    try {
      const deadline = Date.now() + 35_000;
      while (Date.now() < deadline) {
        const result = await adapter.observe(handle);
        if (result.state !== 'running') return { result, spec: spec! };
        await setTimeout(50);
      }
      assert.fail('The required check did not settle');
    } finally {
      await adapter.stop(handle);
    }
  };
  const missing = await run();
  assert.equal(missing.result.state, 'completed');
  assert.equal(missing.result.failureCode, 'CHECK_FIXTURE_PREREQUISITE',
    readFileSync(join(missing.spec.directory, 'stderr.log'), 'utf8'));
  assert.ok(missing.result.failure?.includes(tool));
  assert.equal(existsSync(entered), false);
  assert.equal(existsSync(join(missing.spec.directory, 'verification-started.json')), false);
  const unchanged = await adapter.checkRetryInputs(missing.spec);
  assert.equal(unchanged, undefined);
  mkdirSync(dirname(tool), { recursive: true });
  copyFileSync(qualifiedTemporal, tool);
  const changed = await adapter.checkRetryInputs(missing.spec);
  assert.ok(changed);
  assert.notEqual(changed, unchanged);
  const restored = await run();
  assert.equal(restored.result.exitCode, 0);
  assert.equal(readFileSync(entered, 'utf8'), 'entered');
  assert.equal(hasPassingCheckReceipt(restored.spec), true);
  rmSync(tool);
  assert.equal(hasPassingCheckReceipt(restored.spec), false);
  assert.equal(await git.target(project), base);
});
