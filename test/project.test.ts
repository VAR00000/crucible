import './require-harness.ts';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadProject, projectCheckInvocations, requiredProjectChecks } from '../src/project/project.ts';
import {exclusiveCheckKey} from '../src/contracts/exclusive-check-key.ts';
import { invocationTimeouts } from '../src/platform/timeouts.ts';
import { hasPassingCheckReceipt } from '../src/checks/check-receipt.ts';
import { checkEnvironment, checkInputFiles, failedCheckInputs } from '../src/checks/check-environment.ts';
import { serializedCheck } from '../src/checks/serialized-check.ts';
import { checkQueueInvocation } from '../src/checks/check-stages.ts';
import { busyCheckOutput } from '../src/runtime/shared-check.ts';
import {bundledNpmCli} from '../src/platform/npm-cli.ts';

test('project stall thresholds accept partial overrides and reject invalid settings', () => {
  const config = join(tmpdir(), 'crucible-stall-config-fixture', 'crucible.json');
  const project = {id:'stall-fixture',repo:'.',target:'main',checks:[{name:'test',executable:process.execPath,args:[]}]};
  const load = (stall?:unknown) => loadProject(config, JSON.stringify({...project,stall}));
  assert.equal(Reflect.get(load(), 'stall'), undefined);
  assert.deepEqual(Reflect.get(load({ciMinutes:1,activityMinutes:7}), 'stall'), {ciMinutes:1,activityMinutes:7});
  for (const stall of [null, [], 2, {unknown:1}, {ciMinutes:0}, {resourceMinutes:-1},
    {activityMinutes:1.5}, {ciMinutes:'20'}, {activityMinutes:Number.MAX_SAFE_INTEGER+1}]) {
    assert.throws(() => load(stall), /stall/i);
  }
});

test('named project checks share a machine key and only built-in output patterns indicate contention', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'hf-busy-policy-'));
  try {
    const config = join(cwd, 'crucible.json');
    const declaration = {id:'p',repo:cwd,target:'main',checks:[{name:'full',executable:process.execPath,args:[]}]};
    const project = loadProject(config, JSON.stringify(declaration));
    const first = projectCheckInvocations({id:'a',directory:cwd,cwd}, project.checks, 1000, true, undefined, undefined, cwd)[0]!;
    const second = projectCheckInvocations({id:'b',directory:cwd,cwd}, project.checks, 1000, true, undefined, undefined, cwd)[0]!;
    assert.match(first.sharedCheck!.key, /^[a-f0-9]{64}$/);
    assert.equal(first.sharedCheck!.key, second.sharedCheck?.key);
    const evidence = serializedCheck(cwd, {...project.checks[0]!,tier:'full'}, cwd);
    const queued = checkQueueInvocation({...first,checkTier:'full'},true);
    assert.equal(queued.exclusiveCheck,exclusiveCheckKey(cwd,'full'));
    assert.equal(queued.waitForExclusiveCheck,true);
    assert.ok(evidence.args.includes('--exclusive='+queued.exclusiveCheck));
    assert.equal(checkQueueInvocation(first,true).exclusiveCheck,undefined);
    for (const output of ['Error: address already in use', 'bind failed', 'resource lock already held', 'EADDRINUSE'])
      assert.equal(busyCheckOutput(output),true);
    assert.equal(busyCheckOutput('AssertionError: expected 10, got 20'),false);
    assert.equal(busyCheckOutput('✔ EADDRINUSE is handled (1ms)\nAssertionError: expected 10, got 20'),false);
    assert.equal(busyCheckOutput('PASS handles bind failed and resource lock held\nError: unrelated failure'),false);
  } finally { rmSync(cwd, {recursive:true,force:true}); }
});

test('the affected delivery check fingerprints the exact declared Temporal executable', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hf-delivery-input-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const npm = process.env.npm_execpath ?? bundledNpmCli();
  const tool = join(cwd, 'temporal.exe');
  const manifest = { herdrFactoryCheckInputs: [{ testPathPrefix: 'test/temporal/', path: 'default.exe',
    environment: 'FACTORY_TEST_TEMPORAL_CLI', delivery: true }] };
  writeFileSync(join(cwd, 'package.json'), JSON.stringify(manifest));
  process.env.FACTORY_TEST_TEMPORAL_CLI = tool;
  t.after(() => { delete process.env.FACTORY_TEST_TEMPORAL_CLI; });
  const command = (script: string) => ({ cwd, ...serializedCheck(cwd, { executable: process.execPath, args: [npm, 'run', script] }) });
  writeFileSync(tool, 'first Temporal executable');
  const delivery = checkInputFiles(command('test:delivery')), build = checkInputFiles(command('build'));
  assert.ok(delivery && build);
  writeFileSync(tool, 'replacement Temporal executable');
  assert.notEqual(checkInputFiles(command('test:delivery')), delivery);
  assert.equal(checkInputFiles(command('build')), build);
});

const windows = process.platform === 'win32', exe = windows ? '.exe' : '';
test('receipt reuse follows the Temporal executable launched through the npm lifecycle', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hf-npm-temporal-'));
  const bin = join(cwd, 'node_modules', '.bin'), host = join(cwd, 'host');
  mkdirSync(bin, { recursive: true });
  mkdirSync(host);
  const tool = join(bin, 'fixture-tool' + exe);
  copyFileSync(process.execPath, tool);
  copyFileSync(process.execPath, join(host, 'fixture-tool' + exe));
  const previousPath = process.env.PATH, previousTool = process.env.TEMPORAL_CLI;
  process.env.PATH = [host, previousPath].join(delimiter);
  process.env.TEMPORAL_CLI = 'fixture-tool';
  t.after(() => {
    process.env.PATH = previousPath;
    if (previousTool === undefined) delete process.env.TEMPORAL_CLI; else process.env.TEMPORAL_CLI = previousTool;
    rmSync(cwd, { recursive: true, force: true });
  });
  writeFileSync(join(cwd, 'check.mjs'), `
    import { execFileSync } from 'node:child_process';
    import { temporalFixtureCli } from ${JSON.stringify(new URL('../src/platform/temporal-fixture-path.ts', import.meta.url).href)};
    const executable = temporalFixtureCli(process.cwd());
    console.log(execFileSync(executable, ['-p', 'process.execPath'], { encoding: 'utf8', windowsHide: true }).trim());
  `);
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({
    scripts: { 'test:delivery': 'node check.mjs' },
    herdrFactoryCheckInputs: [{ testPathPrefix: 'test/temporal/', path: 'default.exe', environment: 'TEMPORAL_CLI', delivery: true }],
  }));
  const npm = process.env.npm_execpath ?? bundledNpmCli();
  const spec = { id: 'delivery', directory: cwd, cwd, executable: process.execPath, args: [npm, 'run', 'test:delivery'],
    checkAdmission: { base: 'base', candidate: 'candidate' } };
  const output = execFileSync(spec.executable, spec.args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.ok(output.includes(tool), output);
  writeFileSync(join(cwd, 'invocation.json'), JSON.stringify(spec));
  writeFileSync(join(cwd, 'result.json'), JSON.stringify({ id: spec.id, exitCode: 0, checkInputs: checkInputFiles(spec) }));
  assert.equal(hasPassingCheckReceipt(spec), true);
  appendFileSync(tool, 'replacement bytes');
  assert.equal(hasPassingCheckReceipt(spec), false);
});

test('affected delivery receipt follows the Node executable launched by npm', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hf-npm-node-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const bin = join(cwd, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  const node = join(bin, 'node' + exe);
  copyFileSync(process.execPath, node);
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { 'test:delivery': 'node check.cjs' } }));
  writeFileSync(join(cwd, 'check.cjs'), 'console.log(process.execPath);');
  const npm = process.env.npm_execpath ?? bundledNpmCli();
  const spec = { id: 'delivery', directory: cwd, cwd, executable: process.execPath, args: [npm, 'run', 'test:delivery'],
    checkAdmission: { base: 'base', candidate: 'candidate' } };
  const output = execFileSync(spec.executable, spec.args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.ok(output.split(/\r?\n/).includes(node), output);
  writeFileSync(join(cwd, 'invocation.json'), JSON.stringify(spec));
  writeFileSync(join(cwd, 'result.json'), JSON.stringify({ id: spec.id, exitCode: 0, checkInputs: checkInputFiles(spec) }));
  assert.equal(hasPassingCheckReceipt(spec), true, 'unchanged lifecycle Node reuses the passing receipt');
  appendFileSync(node, 'replacement lifecycle Node bytes');
  assert.equal(hasPassingCheckReceipt(spec), false, 'changed lifecycle Node requires a fresh check');
});

test('an npmrc lifecycle shell cannot authorize receipt reuse', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hf-npm-shell-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // npm's JSON config output redacts UUID-like paths.
  const shell = join(cwd, crypto.randomUUID(), windows ? 'cmd.exe' : 'sh');
  mkdirSync(dirname(shell));
  writeFileSync(join(cwd, '.npmrc'), `script-shell=${JSON.stringify(shell)}\n`);
  copyFileSync(windows ? join(process.env.WINDIR!, 'System32', 'cmd.exe') : '/bin/sh', shell);
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { 'test:delivery': 'node --version' } }));
  const npm = process.env.npm_execpath ?? bundledNpmCli();
  const spec = { id: 'delivery', directory: cwd, cwd, executable: process.execPath, args: [npm, 'run', 'test:delivery'],
    checkAdmission: { base: 'base', candidate: 'candidate' } };
  assert.ok(execFileSync(spec.executable, spec.args, { cwd, encoding: 'utf8', windowsHide: true }).includes(process.version));
  writeFileSync(join(cwd, 'invocation.json'), JSON.stringify(spec));
  writeFileSync(join(cwd, 'result.json'), JSON.stringify({ id: spec.id, exitCode: 0, checkInputs: checkInputFiles(spec) }));
  appendFileSync(shell, 'replacement shell bytes');
  assert.equal(hasPassingCheckReceipt(spec), false);
  assert.equal(failedCheckInputs(spec),undefined,'custom npm shells cannot prove that a failed launcher has been restored');
});

test('combined and explicit quality receipts follow the Python actually launched by npm', {
  skip: !windows && spawnSync('python', ['--version']).status !== 0 && 'No python command: the quality script names python',
}, t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hf-npm-python-'));
  const bin = join(cwd, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(cwd, 'test'));
  const info = execFileSync('python', ['-c', 'import sys; print(sys._base_executable); print(sys.base_prefix)'],
    { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/);
  const python = join(bin, 'python' + exe), previousPath = process.env.PATH, previousHome = process.env.PYTHONHOME;
  copyFileSync(info[0]!, python);
  process.env.PATH = [dirname(info[0]!), previousPath].join(delimiter);
  process.env.PYTHONHOME = info[1];
  t.after(() => {
    process.env.PATH = previousPath;
    if (previousHome === undefined) delete process.env.PYTHONHOME; else process.env.PYTHONHOME = previousHome;
    rmSync(cwd, { recursive: true, force: true });
  });
  writeFileSync(join(cwd, 'test', 'test_quality.py'),
    'import sys\nimport unittest\nclass Probe(unittest.TestCase):\n    def test_executable(self):\n        print(sys.executable)\n');
  const npm = process.env.npm_execpath ?? bundledNpmCli();
  writeFileSync(join(cwd, 'test/delivery.ts'), `
    import { execFileSync } from 'node:child_process';
    console.log(execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'test:quality'], { encoding: 'utf8', windowsHide: true }));
  `);
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: {
    'test:delivery': 'node test/delivery.ts', 'test:quality': 'python -m unittest discover -s test -p test_quality.py',
  } }));
  const spec = { id: 'quality', directory: cwd, cwd, executable: process.execPath, args: [npm, 'run', 'test:delivery', '--', '--quality'],
    checkAdmission: { base: 'base', candidate: 'candidate' } };
  const output = execFileSync(spec.executable, spec.args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.ok(output.includes(python), output);
  const explicit = { ...spec, args: [npm, 'run', 'test:quality'] };
  const inputs = [checkInputFiles(spec), checkInputFiles(explicit)];
  assert.ok(inputs.every(Boolean));
  writeFileSync(join(cwd, 'invocation.json'), JSON.stringify(spec));
  writeFileSync(join(cwd, 'result.json'), JSON.stringify({ id: spec.id, exitCode: 0, checkInputs: inputs[0] }));
  assert.equal(hasPassingCheckReceipt(spec), true);
  appendFileSync(python, 'replacement bytes');
  assert.equal(hasPassingCheckReceipt(spec), false);
  assert.notEqual(checkInputFiles(explicit), inputs[1]);
});

const posixOnly = { skip: windows && 'Windows covers this with its command shims' };
const script = (path: string, body: string) => { writeFileSync(path, '#!/bin/sh\n' + body + '\n'); chmodSync(path, 0o755); };
function npmFixture(t: TestContext, scripts: Record<string, string>, extra: object = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'hf-npm-posix-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const bin = join(cwd, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts, ...extra }));
  const npm = process.env.npm_execpath ?? bundledNpmCli();
  const spec = (name: string) => ({ cwd, executable: process.execPath, args: [npm, 'run', name], checkAdmission: { base: 'base', candidate: 'candidate' } });
  return { cwd, bin, spec };
}

test('a launcher script cannot stand in for the Node or Python that npm starts', posixOnly, t => {
  const { bin, spec } = npmFixture(t, { 'test:delivery': 'node check.js',
    'test:quality': 'python -m unittest discover -s test -p test_quality.py' });
  script(join(bin, 'node'), 'exec ' + process.execPath + ' "$@"');
  script(join(bin, 'python'), 'echo Python 3.0.0');
  for (const [name, tool] of [['test:delivery', 'node'], ['test:quality', 'python']] as const) {
    assert.equal(checkInputFiles(spec(name)), undefined, tool);
    writeFileSync(join(bin, tool), 'exec ' + process.execPath + ' "$@"\n');
    assert.equal(checkInputFiles(spec(name)), undefined, tool + ' without a first line that names its shell');
  }
  assert.match(failedCheckInputs(spec('test:quality'))!.fixturePrerequisites[0]!, /direct Python executable/);
  assert.doesNotMatch(failedCheckInputs(spec('test:quality'))!.fixturePrerequisites[0]!, /Windows|python\.exe/);
});

test('a check configured as npm binds what its Node script binds', posixOnly, t => {
  const { cwd, bin, spec } = npmFixture(t, { test: 'node check.js' });
  const tools = join(cwd, 'tools'), path = process.env.PATH;
  mkdirSync(tools);
  symlinkSync(spec('test').args[0]!, join(tools, 'npm'));
  symlinkSync(process.execPath, join(tools, 'node'));
  process.env.PATH = [tools, path].join(':');
  t.after(() => { process.env.PATH = path; });
  const run = { ...spec('test'), executable: 'npm', args: ['run', 'test'] };
  const before = checkInputFiles(run);
  assert.ok(before);
  copyFileSync('/bin/true', join(bin, 'node'));
  assert.notEqual(checkInputFiles(run), before, 'the project now starts another node');
});

test('a check script tool missing from the npm lifecycle PATH is bound once it is restored', posixOnly, t => {
  const { bin, spec } = npmFixture(t, { test: 'fixture-runner --all', build: 'exit 0' });
  const run = { ...spec('test'), args: [spec('test').args[0]!, 'test'] };
  assert.equal(failedCheckInputs(run)?.ready, false);
  writeFileSync(join(bin, 'fixture-runner'), '#!/bin/sh\n');
  assert.equal(failedCheckInputs(run)?.ready, false, 'sh cannot start a file without execute permission');
  script(join(bin, 'fixture-runner'), 'exit 0');
  const restored = failedCheckInputs(run);
  assert.equal(restored?.ready, true);
  script(join(bin, 'fixture-runner'), 'exit 1');
  assert.notEqual(failedCheckInputs(run)?.digest, restored!.digest);
  assert.equal(failedCheckInputs(spec('build'))?.ready, true, 'a shell built-in is not a missing tool');
});

test('admission probes a declared Temporal executable on Linux', posixOnly, t => {
  const { cwd, spec } = npmFixture(t, { 'test:delivery': 'node --version' },
    { herdrFactoryCheckInputs: [{ path: 'temporal', testPathPrefix: 'test/temporal/', delivery: true, environment: 'TEMPORAL_CLI' }] });
  const previous = process.env.TEMPORAL_CLI, tool = join(cwd, 'temporal');
  process.env.TEMPORAL_CLI = tool;
  t.after(() => { if (previous === undefined) delete process.env.TEMPORAL_CLI; else process.env.TEMPORAL_CLI = previous; });
  script(tool, 'echo not a Temporal CLI');
  assert.equal(failedCheckInputs(spec('test:delivery'), true)?.ready, false);
  script(tool, 'echo temporal version 1.2.3');
  assert.equal(failedCheckInputs(spec('test:delivery'), true)?.ready, true);
});

test('what a terminal gets of its own is not part of the check environment', () => {
  const environment = checkEnvironment({ PROXY: 'a' });
  for (const name of ['HC_TERMINAL_ID', 'OSC7577_TOKEN', 'TERM'])
    assert.equal(checkEnvironment({ PROXY: 'a', [name]: 'random' }), environment, name);
});

test('check environment names are case-sensitive on Linux', posixOnly, () => {
  assert.notEqual(checkEnvironment({ Proxy: 'a', PROXY: 'b' }), checkEnvironment({ Proxy: 'changed', PROXY: 'b' }));
  assert.notEqual(checkEnvironment({ proxy: 'a' }), checkEnvironment({ PROXY: 'a' }));
  assert.notEqual(checkEnvironment({ PROXY: 'b' }, { proxy: null }), checkEnvironment({ PROXY: 'b' }, { PROXY: null }));
});

test('an opaque Node preload cannot authorize reuse of a Temporal delivery check', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hf-preloaded-delivery-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const npm = process.env.npm_execpath ?? bundledNpmCli();
  const parent = join(cwd, 'parent.exe'), selected = join(cwd, 'selected.exe'), preload = join(cwd, 'tools.cjs');
  const previous = process.env.TEMPORAL_CLI;
  process.env.TEMPORAL_CLI = parent;
  t.after(() => { if (previous === undefined) delete process.env.TEMPORAL_CLI; else process.env.TEMPORAL_CLI = previous; });
  writeFileSync(parent, 'unchanged parent tool');
  writeFileSync(preload, `process.env.TEMPORAL_CLI = ${JSON.stringify(selected)};`);
  writeFileSync(join(cwd, 'check.cjs'), "console.log(require('node:fs').readFileSync(process.env.TEMPORAL_CLI, 'utf8'));");
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({
    scripts: { 'test:delivery': 'node check.cjs' },
    herdrFactoryCheckInputs: [{ testPathPrefix: 'test/temporal/', path: 'default.exe', environment: 'TEMPORAL_CLI', delivery: true }],
  }));
  const spec = { cwd, ...serializedCheck(cwd, { executable: process.execPath, args: ['--require', preload, npm, 'run', 'test:delivery'] }) };
  for (const contents of ['original child tool', 'replacement child tool']) {
    writeFileSync(selected, contents);
    const output = execFileSync(spec.executable, spec.args, { cwd, windowsHide: true, encoding: 'utf8' });
    assert.ok(output.includes(contents));
  }
  assert.equal(checkInputFiles(spec), undefined);
});

test('configured checks capture finite command, project, and default budgets in that order', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hf-check-policy-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = join(cwd, 'project.json');
  const check = { name: 'check', executable: process.execPath, args: ['--version'], kind: 'test' };
  const configuration = { id: 'project', repo: '.', target: 'main', checks: [check, {...check, timeoutMs: 4321}] };
  const budgets = (configuration: object) => {
    writeFileSync(path, JSON.stringify(configuration));
    const project = loadProject(path);
    return projectCheckInvocations({ id: 'author', cwd, directory: cwd }, project.checks, invocationTimeouts(project).check)
      .map(check => check.timeoutMs);
  };
  assert.deepEqual(budgets({...configuration, timeouts: { check: 1234 }}), [1234, 4321]);
  assert.deepEqual(budgets(configuration), [3600000, 4321]);
  assert.deepEqual(budgets({...configuration, checks: [{...check, timeoutMs: 0}]}), [0], 'Zero records no deadline');
  assert.throws(() => budgets({...configuration, checks: [{...check, timeoutMs: -1}]}), /timeoutMs/);
});

test('an internal contribution keeps configured checks and defers the assembled delivery checks',()=>{
  const check={name:'required',kind:'test' as const,executable:process.execPath,args:['--version']};
  const project={checks:[check,{...check,name:'assembled',runOnContribution:false}]};
  assert.deepEqual(requiredProjectChecks(project,true),[check]);
  assert.deepEqual(requiredProjectChecks(project,false),project.checks);
});

for (const mode of ['absolute','relative','serialized relative','relative after a flag','relative after an option value','preloaded'] as const) test(`a passing check receipt becomes stale when the ${mode} command file changes in place`,t=>{
  const cwd=mkdtempSync(join(tmpdir(),'hf-check-file-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const tool='node_modules/tool/check.cjs';
  mkdirSync(join(cwd,'node_modules','tool'),{recursive:true});
  writeFileSync(join(cwd,'node_modules','.package-lock.json'),'{}');
  const script=join(cwd,tool);
  writeFileSync(script,'process.exit(0)');
  const title='title.txt';
  writeFileSync(join(cwd,title),'This file is not the Node launcher');
  const args={
    absolute:[script],relative:[tool],'serialized relative':[tool],
    'relative after a flag':['--enable-source-maps',tool],
    'relative after an option value':['--title',title,tool],
    preloaded:['--require','./'+tool,'-e','void 0'],
  }[mode]!;
  const command={executable:process.execPath,args};
  const wrapped=mode==='serialized relative'?serializedCheck(cwd,serializedCheck(cwd,command)):command;
  const spec={id:'check',cwd,directory:cwd,...wrapped,checkAdmission:{base:'base',candidate:'candidate'}};
  writeFileSync(join(cwd,'invocation.json'),JSON.stringify(spec));
  writeFileSync(join(cwd,'result.json'),JSON.stringify({id:spec.id,exitCode:0,checkInputs:checkInputFiles(spec)}));
  assert.equal(hasPassingCheckReceipt(spec),true);
  writeFileSync(script,'process.exit(1)');
  assert.equal(hasPassingCheckReceipt(spec),false);
});

test('affected delivery receipts notice restored declared Temporal tool prerequisites',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'hf-affected-input-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const npm=process.env.npm_execpath??bundledNpmCli();
  writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts:{'test:delivery':'node --version'},
    herdrFactoryCheckInputs:[{testPathPrefix:'test/temporal/',path:'.factory/temporal-tools/cli/temporal.exe'}]}));
  const spec={id:'check',cwd,directory:cwd,executable:process.execPath,args:[npm,'run','test:delivery'],checkAdmission:{base:'base',candidate:'candidate'}};
  writeFileSync(join(cwd,'invocation.json'),JSON.stringify(spec));
  writeFileSync(join(cwd,'result.json'),JSON.stringify({id:spec.id,exitCode:0,checkInputs:checkInputFiles(spec)}));
  assert.equal(hasPassingCheckReceipt(spec),true);
  mkdirSync(join(cwd,'.factory/temporal-tools/cli'),{recursive:true});writeFileSync(join(cwd,'.factory/temporal-tools/cli/temporal.exe'),'restored tool bytes');
  assert.equal(hasPassingCheckReceipt(spec),false,'The affected wrapper must bind the same declared prerequisites as direct Temporal test commands');
});
