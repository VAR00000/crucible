import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {parse} from 'yaml';

type Job = {
  name?: string; if: string; needs?: string[]; 'runs-on': string;
  steps: {run?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string>}[];
};
const workflow = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')) as {
  on: {push: {branches: string[]}}; jobs: Record<string, Job>;
};

test('public CI runs after merges to main and canary and guards every job', () => {
  assert.deepEqual(new Set(workflow.on.push.branches), new Set(['main', 'canary']));
  for (const [name, job] of Object.entries(workflow.jobs))
    assert.match(job.if, /github\.repository == 'VAR00000\/crucible'/, name);
});

test('ci runs after all required jobs and fails for every non-success result', () => {
  const ci = workflow.jobs.ci;
  assert.ok(ci, 'Expected one aggregate job with job ID ci');
  assert.equal(ci.name, 'ci');
  assert.match(ci.if, /always\(\)/);
  assert.deepEqual(new Set(ci.needs), new Set(['check', 'fast', 'suite', 'install', 'upgrade']));
  const step = ci.steps.find(step => step.env?.CI_NEEDS === '$'+'{{ toJSON(needs) }}');
  assert.ok(step?.run);
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const results = Object.fromEntries(ci.needs!.map(job => [job, {result: 'success'}]));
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
});

test('the upgrade job has the tested commit and public release history on its Windows runner', () => {
  const job = workflow.jobs.upgrade;
  assert.ok(job, 'Expected an upgrade job');
  assert.equal(job['runs-on'], 'windows-latest');
  const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout?.with?.['fetch-depth'], 0);
  assert.ok(job.steps.some(step => step.run?.includes('node test/fixtures/ci-release-upgrade.mjs')));
});
