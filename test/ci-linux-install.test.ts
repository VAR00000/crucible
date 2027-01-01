import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
// @ts-expect-error The fixtures are plain modules.
import {brokenTag, installsOnLinux, linuxShells, posixInvocation} from './fixtures/ci-linux-install.mjs';
// @ts-expect-error The fixtures are plain modules.
import {hostileText} from './fixtures/ci-windows-legs.mjs';
import {collectCodexCatalog} from '../src/agents/codex-catalog.ts';
import {testModel} from '../src/install/test-model.ts';
import {compareReleaseVersions} from '../src/contracts/release-version.ts';

/*
 * The linux-install CI job (#1059) runs on a disposable ubuntu-24.04 runner with Docker. Its driver is
 * test/fixtures/ci-linux-install.mjs; this file runs what needs no runner.
 */

const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = (name: string) => join(root, 'test', 'fixtures', name);

type Step = {uses?: string; run?: string; shell?: string; with?: Record<string, unknown>};
const workflow = parse(readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8')) as
  {jobs: Record<string, {needs?: string[]; 'runs-on': string; 'timeout-minutes'?: number; steps: Step[]}>};
const job = workflow.jobs['linux-install'];

test('the stand-in Codex answers the catalog setup and doctor read, signed in with the test model', async () => {
  const catalog = await collectCodexCatalog({executable: process.execPath, args: [fixture('ci-fake-codex.mjs')]}, 30_000);
  assert.equal(catalog.authenticated, true);
  const model = catalog.models.find(item => item.id === testModel.modelId);
  assert.ok(model?.reasoning.includes(testModel.reasoningEffort), JSON.stringify(catalog.models));
});

test('sh and bash hand a command every argument whole', {skip: process.platform === 'win32' && 'sh and bash are the Linux shells of this job'}, () => {
  assert.deepEqual(Object.keys(linuxShells), ['sh', 'bash']);
  const args = ['x y', hostileText, "a'b\"c & % \\", ''];
  for (const shell of Object.keys(linuxShells)) {
    const {program, args: argv} = posixInvocation(shell, process.execPath,
      ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--', ...args, {raw: 'needs-owner,stalled'}]);
    const run = spawnSync(program, argv, {encoding: 'utf8'});
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), [...args, 'needs-owner,stalled'], shell);
  }
  assert.throws(() => posixInvocation('pwsh', 'c', []), /Unknown shell/);
});

test('the job starts from a published release only when its installer accepts Linux', () => {
  assert.equal(installsOnLinux("if (platform !== 'win32') return 'Crucible runs on native Windows.';"), false);
  assert.equal(installsOnLinux(readFileSync(join(root, 'scripts', 'install-environment.mjs'), 'utf8')), true);
});

test('the release whose build fails sorts above the candidate', () => {
  for (const version of ['1.5.0-canary.20261222', '1.5.0-canary.20261222.3'])
    assert.ok(compareReleaseVersions(brokenTag(version).slice(1), version) > 0, brokenTag(version));
});

test('the Linux driver refuses an ordinary host', () => {
  const run = spawnSync(process.execPath, [fixture('ci-linux-install.mjs')], {encoding: 'utf8', env: {...process.env, GITHUB_ACTIONS: 'false'}});
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /disposable Linux Actions runner/);
});

// A CI export takes the workflow from its base, so scripts/cloud-ci-export.ts also runs this file on the candidate's own tree.
test('a merge waits for the full tests on Windows and on Linux (GLOBAL-011)', () => {
  const {ci, suite, linux} = workflow.jobs;
  assert.match(suite!['runs-on'], /^windows-/);
  assert.match(linux!['runs-on'], /^ubuntu-/);
  for (const name of ['suite', 'linux']) assert.ok(ci!.needs!.includes(name), `ci must wait for ${name}`);
  assert.ok(ci!.steps.some(step => step.run?.includes("else { 'success' }") && step.run.includes('Required CI jobs did not succeed')), 'ci fails when one of them did');
  assert.ok(suite!.steps.some(step => step.run?.startsWith('node scripts/coverage.mjs --out') && step.run.endsWith('--shard $env:SUITE_SHARD')));
  assert.ok(linux!.steps.some(step => step.run === 'node test/run-tests.ts --shard "$SUITE_SHARD"'));
});

// A CI export takes the workflow from its base, which lacks this job until it lands.
test('the linux-install job gates ci, has the release history and stays under 25 minutes', {skip: !job && 'the base of this export has no such job yet'}, () => {
  // The base of an export can have the job from before it moved to the oldest supported system (#1083).
  const starts = job!.steps.some(step => step.run === 'npm run update -- codebase-memory');
  assert.equal(job!['runs-on'], starts ? 'ubuntu-24.04' : 'ubuntu-latest');
  assert.ok(job!['timeout-minutes']! <= 25);
  assert.ok(workflow.jobs.ci!.needs!.includes('linux-install'));
  assert.equal(job!.steps.find(step => step.uses?.startsWith('actions/checkout@'))?.with?.['fetch-depth'], 0);
  const driver = job!.steps.find(step => step.run?.includes('node test/fixtures/ci-linux-install.mjs'));
  // Only `shell: bash` sets pipefail: the default shell would report tee's success for a failed driver.
  assert.equal(driver?.shell, 'bash');
  assert.ok(!JSON.stringify(job).includes('secrets.'), 'the job needs no secret');
});
