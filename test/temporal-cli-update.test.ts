import './require-harness.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

function runUpdate(t: TestContext, failure: 'none' | 'cleanup' | 'download-twice' | 'download-and-cleanup' = 'none', steps = ['temporal-cli']) {
  const root = mkdtempSync(join(tmpdir(), 'hf-cli-update-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scratch = join(root, 'scratch');
  const script = join(root, 'scripts', 'update.mjs');
  mkdirSync(scratch);
  mkdirSync(join(root, 'scripts'));
  copyFileSync(new URL('../scripts/update.mjs', import.meta.url), script);
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import child from 'node:child_process';
    import {mkdirSync, writeFileSync} from 'node:fs';
    import fs from 'node:fs/promises';
    import {registerHooks, syncBuiltinESMExports} from 'node:module';
    import {tmpdir} from 'node:os';
    import {join} from 'node:path';
    import {pathToFileURL} from 'node:url';
    const stale = join(tmpdir(), 'herdr-temporal-cli-' + process.pid);
    mkdirSync(stale);
    writeFileSync(join(stale, 'marker'), 'keep');
    const stubs = new Map([
      ['../deploy/temporal/compose-service.mjs', 'export const updateTemporalDeployment = () => { throw Error("Unexpected deployment"); }'],
      ['./previous-compose.mjs', 'export const previousCompose = () => { throw Error("Unexpected history"); }'],
      ['../src/platform/state-home.ts', 'export const factoryHome = () => { throw Error("Unexpected state access"); }'],
      ['../src/platform/installation-profile.ts', 'export const readInstallation = () => undefined;'],
      ['../src/platform/upstream-pins.ts', 'export const readUpstreamPins = () => ({temporalCli: {version: "1.10.0", sha256: {}}});'],
      ['../src/agents/herdr-core-fixture.ts', 'export const installHerdrCoreFixture = () => { throw Error("Unexpected Herdr Core install"); }'],
      ['../src/memory/codebase-memory.ts', 'export const windowsTar = () => "mock-tar", updateCodebaseMemory = () => { throw Error("Unexpected install"); }'],
      ['../src/project/github-release.ts', 'export const latestReleaseVersion = () => { throw Error("Unpinned download"); };' +
        'import {writeFileSync} from "node:fs"; let attempts = 0;' +
        // Like the real download, a file that is already there fails the attempt.
        'export function downloadVerifiedAsset(releases, version, asset, directory) { writeFileSync(directory + "/checksums.txt", "", {flag: "wx"}); attempts++;' +
        'if (process.env.HF_TEST_CLI_UPDATE_FAIL === "download-twice" && attempts < 3) throw Error("download failed (504)");' +
        'if (process.env.HF_TEST_CLI_UPDATE_FAIL === "download-and-cleanup") throw Error("fixture checksum failed");' +
        'return {path: "mock-archive", sha256: "test-sha256"}; }'],
      ['node:timers/promises', 'export const setTimeout = async ms => { console.log("waited " + ms); };'],
    ]);
    registerHooks({resolve(id, context, next) {
      const source = stubs.get(id);
      return source === undefined ? next(id, context) : {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source)};
    }});
    child.execFileSync = (command, args) => {
      // Windows extracts with its own bsdtar; Linux uses tar on PATH and ships the CLI without an extension.
      const cli = process.platform === 'win32' ? 'temporal.exe' : 'temporal';
      if (command === (process.platform === 'win32' ? 'mock-tar' : 'tar')) return writeFileSync(join(args[3], cli), 'fixture executable');
      assert.deepEqual(args, ['--version']);
      assert.equal(command.endsWith(cli), true);
      return 'temporal version 1.10.0';
    };
    const remove = fs.rm;
    fs.rm = async (path, options) => {
      assert.notEqual(path, stale);
      assert.ok(options.recursive && options.maxRetries > 0 && options.retryDelay > 0);
      if (process.env.HF_TEST_CLI_UPDATE_FAIL.includes('cleanup')) throw Error('EBUSY: fixture directory is locked: ' + path);
      await remove(path, options);
    };
    syncBuiltinESMExports();
    await import(pathToFileURL(process.argv[1]).href);
  `, script, ...steps], { encoding: 'utf8', windowsHide: true,
    env: { ...process.env, TEMP: scratch, TMP: scratch, TMPDIR: scratch,
      HF_TEST_CLI_UPDATE_FAIL: failure } });
  assert.ifError(run.error);
  return { run, root, scratch };
}

test('Temporal CLI update uses and removes its own staging directory', t => {
  const { run, root, scratch } = runUpdate(t);
  assert.equal(run.status, 0, run.stderr);
  const leftover = `herdr-temporal-cli-${run.pid}`;
  assert.deepEqual(readdirSync(scratch), [leftover]);
  assert.equal(readFileSync(join(scratch, leftover, 'marker'), 'utf8'), 'keep');
  const installed = join(root, '.factory', 'temporal-tools', 'cli');
  assert.equal(readFileSync(join(installed, 'temporal.exe'), 'utf8'), 'fixture executable');
});

test('Temporal CLI update tries a failed download again, twice at most', t => {
  const { run, root } = runUpdate(t, 'download-twice');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr.match(/download failed \(504\)/g)?.length, 2, 'each failed attempt is in the log');
  assert.deepEqual(run.stdout.match(/waited \d+/g), ['waited 10000', 'waited 30000']);
  assert.equal(readFileSync(join(root, '.factory', 'temporal-tools', 'cli', 'temporal.exe'), 'utf8'), 'fixture executable');
  const { run: failing } = runUpdate(t, 'download-and-cleanup');
  assert.equal(failing.status, 1, failing.stderr);
  assert.equal(failing.stdout.match(/waited \d+/g)?.length, 2);
});

test('Temporal CLI update fails when cleanup exhausts its retries', t => {
  const { run } = runUpdate(t, 'cleanup');
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /EBUSY: fixture directory is locked/);
});

test('Temporal CLI update reports the download error and exhausted cleanup error', t => {
  const { run } = runUpdate(t, 'download-and-cleanup');
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /fixture checksum failed/);
  assert.match(run.stderr, /EBUSY: fixture directory is locked/);
});

test('a plain npm run update runs no npm command, which would rewrite the lock file (#1136)', t => {
  const { run } = runUpdate(t, 'none', []);
  assert.match(run.stdout, /Update finished with failures: Temporal images and services, Codebase Memory, Herdr Core test fixture\n/,
    'the stand-ins of every step but the Temporal CLI refuse to run');
  assert.doesNotMatch(run.stdout + run.stderr, /npm/);
});

test('npm run update refuses a step it does not have', t => {
  const { run } = runUpdate(t, 'none', ['temporal-cli', 'npm']);
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /no step npm/);
});
