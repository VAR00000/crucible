import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';

type Job = {
  name?: string; if: string; outputs?: Record<string, string>; needs?: string[]; 'runs-on': string;
  steps: {run?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string>}[];
};
const workflow = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')) as {
  on: {push: {branches: string[]}}; jobs: Record<string, Job>;
};

test('public CI runs on main, canary, next and crucible/ci/**, guards every job, and runs fast repetitions only on dispatch', () => {
  assert.deepEqual(new Set(workflow.on.push.branches), new Set(['main', 'canary', 'next', 'crucible/ci/**']));
  for (const [name, job] of Object.entries(workflow.jobs))
    assert.match(job.if, /github\.repository == 'VAR00000\/crucible'/, name);
  assert.match(workflow.jobs.fast!.if, /github\.event_name == 'workflow_dispatch'/);
});

test('ci runs after all required jobs and fails for every non-success result', {skip: process.platform !== 'win32' && 'Public CI steps run on Windows runners'}, () => {
  const ci = workflow.jobs.ci;
  assert.ok(ci, 'Expected one aggregate job with job ID ci');
  assert.equal(ci.name, 'ci');
  assert.match(ci.if, /always\(\)/);
  // Every job that runs on each push gates ci (the CI export runs public main's workflow, which may lack newer jobs).
  const gated = Object.entries(workflow.jobs).filter(([name, job]) => name !== 'ci' && !job.if?.includes('workflow_dispatch')).map(([name]) => name);
  assert.deepEqual(new Set(ci.needs), new Set(gated));
  for (const job of ['check', 'suite', 'upgrade']) assert.ok(ci.needs!.includes(job), job);
  const step = ci.steps.find(step => step.env?.CI_NEEDS === '$'+'{{ toJSON(needs) }}');
  assert.ok(step?.run);
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const results: Record<string, {result: string; outputs?: Record<string, string>}> = Object.fromEntries(ci.needs!.map(job => [job, {result: 'success'}]));
  const run = () => spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', step.run!], {
    encoding: 'utf8', windowsHide: true, env: {...process.env, CI_NEEDS: JSON.stringify(results)},
  });
  const green = run();
  assert.equal(green.status, 0, green.stderr);
  for (const result of ['failure', 'skipped', 'cancelled']) {
    results.suite = {result};
    const failed = run();
    assert.equal(failed.status, 1, failed.stderr);
    assert.ok(failed.stderr.includes('suite ('+result+')'), failed.stderr);
  }
  // The CI export runs the base's workflow, which may not look for an earlier pass yet.
  if (!workflow.jobs.reuse) return;
  for (const job of Object.keys(results)) results[job] = {result: 'skipped'};
  results.reuse = {result: 'success', outputs: {}};
  assert.equal(run().status, 1, 'skipped jobs without an earlier pass fail');
  results.reuse = {result: 'success', outputs: {run: '730'}};
  const reused = run();
  assert.equal(reused.status, 0, reused.stderr);
  // Only some jobs keep the result of an earlier run. The CI export runs the base's workflow, which may not do that yet.
  if (workflow.jobs.reuse.outputs?.kept) {
    results.reuse = {result: 'success', outputs: {from: '730', suite: '[2]', linux: '[1]', kept: '["upgrade","linux-install"]'}};
    assert.equal(run().status, 1, 'jobs that are not kept must run');
    for (const job of ['check', 'suite', 'linux']) results[job] = {result: 'success'};
    const partial = run();
    assert.equal(partial.status, 0, partial.stderr);
    results.reuse.outputs!.kept = '["linux-install"]';
    assert.equal(run().status, 1, 'the upgrade job was not kept');
    for (const job of ['check', 'suite', 'linux']) results[job] = {result: 'skipped'};
    results.reuse = {result: 'success', outputs: {run: '730'}};
  }
  results.suite = {result: 'failure'};
  assert.equal(run().status, 1, 'a failed job is never covered by an earlier pass');
  results.suite = {result: 'skipped'};
  results.reuse.result = 'failure';
  assert.equal(run().status, 1, 'the lookup itself must succeed');
});

test('the upgrade job has the tested commit and public release history on its Windows runner', () => {
  const job = workflow.jobs.upgrade;
  assert.ok(job, 'Expected an upgrade job');
  assert.equal(job['runs-on'], 'windows-latest');
  const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout?.with?.['fetch-depth'], 0);
  assert.ok(job.steps.some(step => step.with?.cache === 'npm'));
  assert.ok(!job.steps.some(step => step.run === 'npm ci'), 'the fixture installs the stable and candidate dependencies');
  assert.ok(job.steps.some(step => step.run?.includes('node test/fixtures/ci-release-upgrade.mjs')));
});

test('upgrade bootstrap runs without workspace dependencies and refuses an ordinary host', () => {
  const script = new URL('./fixtures/ci-release-upgrade.mjs', import.meta.url).href;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import {registerHooks, isBuiltin} from 'node:module';
    registerHooks({resolve(id, context, next) {
      if (!id.startsWith('.') && !id.startsWith('file:') && !isBuiltin(id))
        throw Error('Unexpected workspace dependency: ' + id);
      return next(id, context);
    }});
    const {fileURLToPath} = await import('node:url');
    const [fixture] = process.argv.slice(1);
    process.argv[1] = fileURLToPath(fixture);
    await (await import(fixture)).main();
  `, script], {encoding: 'utf8', env: {...process.env, GITHUB_ACTIONS: 'false'}});
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /disposable Windows Actions runner/);
});

test('upgrade command failures report both captured output streams', () => {
  const script = new URL('./fixtures/ci-release-upgrade.mjs', import.meta.url).href;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const {command} = await import(process.argv[1]);
    command(process.execPath, ['-e',
      "console.log('child stdout'); console.error('child stderr'); process.exitCode = 7;"]);
  `, script], {encoding: 'utf8'});
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stdout, /^child stdout\s*$/);
  assert.match(run.stderr, /^child stderr\s*$/m);
  assert.match(run.stderr, /Command failed \(7\)/);
});

test('upgrade fixture reuses setup dependencies and leaves the updater in charge of installs, builds and restore', {skip: process.platform !== 'win32' && 'Public CI steps run on Windows runners'}, () => {
  const checkout = mkdtempSync(join(tmpdir(), 'upgrade-double-'));
  const source = join(checkout, 'src'), built = join(checkout, 'dist', 'src');
  mkdirSync(source);
  mkdirSync(built, {recursive: true});
  writeFileSync(join(checkout, 'package.json'), '{"type":"module"}');
  const native = `
    export function createInstallerSystem(overrides) {
      if (typeof overrides.processes !== 'function') throw Error('Expected the CI process inventory');
      return {
        run(program, args) {
          if (program !== 'npm') throw Error('Unexpected command');
          console.log('NATIVE ' + args.join(' '));
          return {ok:true};
        },
        async startDashboard() { return {started:true}; },
      };
    }
  `;
  writeFileSync(join(source, 'installer-system.ts'), native);
  writeFileSync(join(built, 'installer-system.js'), native);
  writeFileSync(join(source, 'installer.ts'), `
    import assert from 'node:assert/strict';
    export async function installer(args, system) {
      assert.equal(typeof system.processes, 'function');
      assert.deepEqual(args.slice(0, -2), ['setup', '--use-existing', '--answers', 'answers.json']);
      const checkout = args.at(-1);
      assert.equal(system.run('npm', ['ci'], checkout).ok, true);
      assert.equal(system.run('npm', ['run', 'build'], checkout).ok, true);
      assert.equal((await system.startDashboard({})).started, true);
      return 0;
    }
  `);
  writeFileSync(join(built, 'installer.js'), `
    import assert from 'node:assert/strict';
    export async function installer(args, system) {
      assert.equal(typeof system.processes, 'function');
      assert.equal(args[0], 'update');
      assert.equal(system.run('npm', ['ci'], args.at(-1)).ok, true);
      assert.equal(system.run('npm', ['run', 'build'], args.at(-1)).ok, true);
      const answer = system.ask('Returning to stable requires restoring the upgrade backup.');
      if (args[2] === 'stable') assert.equal(await answer, 'yes');
      else await assert.rejects(answer);
      return 0;
    }
  `);
  const script = fileURLToPath(new URL('./fixtures/ci-release-upgrade.mjs', import.meta.url));
  const run = (action: string, ...args: string[]) => spawnSync(process.execPath,
    [script, '--installed', action, checkout, ...args], {encoding: 'utf8', windowsHide: true,
      env: {...process.env, GITHUB_ACTIONS: 'true', RUNNER_TEMP: tmpdir()}});
  const setup = run('setup', '--use-existing', '--answers', 'answers.json');
  assert.equal(setup.status, 0, setup.stderr);
  assert.deepEqual(setup.stdout.match(/^NATIVE .*$/gm), ['NATIVE run build']);
  assert.match(setup.stdout, /TIME \| dashboard listener readiness/);
  for (const args of [['--channel', 'stable'], ['v1.4.1-canary.20261204', '--channel', 'canary']]) {
    const update = run('update', ...args);
    assert.equal(update.status, 0, update.stderr);
    assert.deepEqual(update.stdout.match(/^NATIVE .*$/gm), ['NATIVE ci', 'NATIVE run build']);
  }
});
